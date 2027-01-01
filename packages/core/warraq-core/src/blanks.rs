//! Prepare form's proposals for a page: where it expects to be written on,
//! from what the page draws itself (`warraq_pdf::forms::detect`) and, on a
//! scan, from what its picture shows (`warraq_pdf::forms::blanks`).
use warraq_pdf::forms::scan::{self, Grey};
use warraq_pdf::forms::{detect, detect_in_picture, PageInput, PicturePage, Proposal, Rule};
use warraq_pdf::OcrWord;
use warraq_text::PositionedGlyph;

use crate::{CoreError, Document};

/// A page's pictures are looked into when they cover this much of it: a
/// quarter, which a logo or a photograph beside text does not reach and a
/// scanned form does.
const COVERED: f32 = 0.25;
/// How many times over the pictures of a scan cover its page at most: a
/// scanner that parts print from paper lays two or three over one another. A
/// page that lays thousands is no scan, and takes minutes to draw.
const MAX_LAYERS: f32 = 8.0;
/// Letters one can see over the pictures at most: a page set on a background
/// picture has its own text and lines, and its picture is a decoration.
const MAX_LETTERS_OVER: usize = 800;
/// Words of a reading taken for one page at most, and letters of each: a label
/// is some words long, and one without end would be read again for every
/// blank under it.
const MAX_WORDS: usize = 20_000;
const MAX_WORD: usize = 200;

/// What a host has read off a page, for a page with no text of its own.
pub struct ReadPage {
    /// Degrees counter-clockwise the page is turned: the words' boxes are in
    /// the page straightened by it, as Scan & OCR writes them.
    pub angle: f32,
    pub words: Vec<OcrWord>,
}

/// Whose words named the blanks a picture showed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordsFrom {
    /// The page's own text, over its picture.
    Page,
    /// The host's reading.
    Given,
    None,
}

/// What looking into a page's picture found out.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Looked {
    /// Degrees counter-clockwise the scan is turned.
    pub angle: f32,
    pub words: WordsFrom,
}

/// A page's proposals, in reading order.
pub struct PageBlanks {
    pub width: f32,
    pub height: f32,
    /// `None` when there was no picture to look into, or none that could be.
    pub picture: Option<Looked>,
    pub fields: Vec<Proposal>,
}

/// Between the page as shown and the page set straight at the size `scan`
/// reads: the picture turned back about its middle, and a page measured in a
/// photograph's pixels brought to the size of paper.
struct Frame {
    width: f32,
    height: f32,
    sin: f32,
    cos: f32,
    scale: f32,
}

impl Frame {
    fn new(width: f32, height: f32, angle: f32, scale: f32) -> Self {
        let (sin, cos) = angle.to_radians().sin_cos();
        Self {
            width,
            height,
            sin,
            cos,
            scale,
        }
    }

    /// A place on the page as shown, in the straight one.
    fn straight(&self, x: f32, y: f32) -> (f32, f32) {
        let (cx, cy) = (self.width / 2.0, self.height / 2.0);
        let (dx, dy) = (x - cx, y - cy);
        (
            (cx + dx * self.cos - dy * self.sin) * self.scale,
            (cy + dx * self.sin + dy * self.cos) * self.scale,
        )
    }

    /// A place in the straight page, on the page as shown.
    fn shown(&self, x: f32, y: f32) -> (f32, f32) {
        let (cx, cy) = (self.width / 2.0, self.height / 2.0);
        let (dx, dy) = (x / self.scale - cx, y / self.scale - cy);
        (
            cx + dx * self.cos + dy * self.sin,
            cy - dx * self.sin + dy * self.cos,
        )
    }

    /// A box moved with its middle, its sides kept along the page's.
    fn moved(&self, r: [f32; 4], size: f32, to: impl Fn(f32, f32) -> (f32, f32)) -> [f32; 4] {
        let (x, y) = to((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
        let (w, h) = ((r[2] - r[0]) * size / 2.0, (r[3] - r[1]) * size / 2.0);
        [x - w, y - h, x + w, y + h]
    }

    fn box_straight(&self, r: [f32; 4]) -> [f32; 4] {
        self.moved(r, self.scale, |x, y| self.straight(x, y))
    }

    fn box_shown(&self, r: [f32; 4]) -> [f32; 4] {
        self.moved(r, 1.0 / self.scale, |x, y| self.shown(x, y))
    }
}

/// How much larger than its own size a page is read: sheets from a small
/// notebook's to a wall plan's half are read as they are, and a page whose
/// points are a photograph's pixels, or a card's, as if it were A4.
fn paper_scale(width: f32, height: f32) -> f32 {
    let short = width.min(height);
    if (280.0..=900.0).contains(&short) {
        1.0
    } else {
        595.0 / short.max(1.0)
    }
}

/// Whether pictures make a scan: they cover the page, or a good part of it,
/// once or a few times over.
fn is_a_scan(pictures: &[[f32; 4]], width: f32, height: f32) -> bool {
    let on_page = |r: &[f32; 4]| {
        let w = r[2].min(width) - r[0].max(0.0);
        let h = r[3].min(height) - r[1].max(0.0);
        w.max(0.0) * h.max(0.0)
    };
    let all: f32 = pictures.iter().map(on_page).sum();
    pictures.len() < warraq_render::MAX_PICTURES
        && all <= MAX_LAYERS * width * height
        && covered(pictures, width, height) >= COVERED
}

/// The share of the page its pictures cover together. Scanners hand a page
/// over in strips, too.
fn covered(pictures: &[[f32; 4]], width: f32, height: f32) -> f32 {
    const N: usize = 24;
    let mut hit = 0;
    for i in 0..N * N {
        let x = (i % N) as f32 + 0.5;
        let y = (i / N) as f32 + 0.5;
        let (x, y) = (x * width / N as f32, y * height / N as f32);
        hit += usize::from(pictures.iter().any(|p| within(*p, x, y)));
    }
    hit as f32 / (N * N) as f32
}

fn within(r: [f32; 4], x: f32, y: f32) -> bool {
    x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]
}

/// Shades of grey, a coloured line or stamp as dark as its strongest colour
/// makes it look.
fn grey(bitmap: &warraq_render::Bitmap) -> Vec<u8> {
    bitmap
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|[r, g, b, _]| {
            let (r, g, b) = (u32::from(*r), u32::from(*g), u32::from(*b));
            let light = (77 * r + 151 * g + 28 * b) >> 8;
            ((light + r.min(g).min(b)) / 2) as u8
        })
        .collect()
}

/// As much of a word as a label can have. A letter can stand for a text of any
/// length (`/ActualText`), and a host can say it read one.
fn short(text: &str) -> String {
    text.chars().take(MAX_WORD).collect()
}

/// What a page's proposals are asked with.
#[derive(Default)]
pub struct Asked<'a> {
    /// Look into a scan's picture too.
    pub pictures: bool,
    /// The words a host has read off the page: they name what is found where
    /// the page has no text.
    pub read: Option<&'a ReadPage>,
    /// Where the page's fields are (`Document::field_places`): nothing is
    /// proposed over them.
    pub existing: &'a [[f32; 4]],
}

impl Document {
    /// Where the file's fields lie, page by page.
    pub fn field_places(&self) -> std::collections::BTreeMap<usize, Vec<[f32; 4]>> {
        let mut out: std::collections::BTreeMap<usize, Vec<[f32; 4]>> = Default::default();
        for w in self.pdf.form().fields.iter().flat_map(|f| &f.widgets) {
            out.entry(w.page).or_default().push(w.rect);
        }
        out
    }

    /// Prepare form's proposals for one page.
    pub fn detect_page(&self, index: usize, asked: &Asked) -> Result<PageBlanks, CoreError> {
        if index >= self.page_count() {
            return Err(warraq_pdf::Error::Page(index).into());
        }
        let (width, height) = self.page_size(index)?;
        let mut glyphs = self.glyphs(index)?;
        for g in &mut glyphs {
            if let Some(text) = g.text.as_mut().filter(|t| t.len() > MAX_WORD) {
                *text = short(text);
            }
        }
        let drawing = self.render.drawing(index)?;
        let rules: Vec<Rule> = drawing
            .rules
            .iter()
            .map(|r| Rule {
                horizontal: r.horizontal,
                at: r.at,
                from: r.from,
                to: r.to,
            })
            .collect();
        let over = |x: f32, y: f32| drawing.pictures.iter().any(|p| within(*p, x, y));
        let seen_over = drawing.letters.iter().filter(|(x, y)| over(*x, *y)).count();
        let look = asked.pictures
            && seen_over <= MAX_LETTERS_OVER
            && is_a_scan(&drawing.pictures, width, height);

        // A scan's text layer is not drawn: an underscore in it is a line in
        // the picture, read there and not twice.
        let drawn: Vec<PositionedGlyph> = if look {
            let place = |x: f32, y: f32| ((x * 8.0).round() as i64, (y * 8.0).round() as i64);
            let shown: std::collections::HashSet<(i64, i64)> =
                drawing.letters.iter().map(|(x, y)| place(*x, *y)).collect();
            glyphs
                .iter()
                .filter(|g| shown.contains(&place(g.x, g.y)))
                .cloned()
                .collect()
        } else {
            glyphs.clone()
        };
        let mut fields = detect(&PageInput {
            width,
            height,
            glyphs: &drawn,
            rules: &rules,
            pictures: &drawing.pictures,
            existing: asked.existing,
        });
        let picture = if look {
            self.look_into(index, (width, height), &glyphs, &drawing.pictures, asked)
        } else {
            None
        };
        let picture = picture.map(|(looked, found)| {
            let own = fields.len();
            for p in found {
                let same = fields[..own]
                    .iter()
                    .any(|f| warraq_pdf::forms::detect::same_place(f.rect, p.rect));
                if !same {
                    fields.push(p);
                }
            }
            if own > 0 && fields.len() > own {
                let arabic = fields.iter().filter(|f| f.rtl).count() * 2 >= fields.len();
                warraq_pdf::forms::detect::in_reading_order(&mut fields, arabic);
            }
            looked
        });
        Ok(PageBlanks {
            width,
            height,
            picture,
            fields,
        })
    }

    /// What the page's picture shows to write on, on the page as shown.
    fn look_into(
        &self,
        index: usize,
        (width, height): (f32, f32),
        glyphs: &[PositionedGlyph],
        pictures: &[[f32; 4]],
        asked: &Asked,
    ) -> Option<(Looked, Vec<Proposal>)> {
        let scale = paper_scale(width, height);
        // A strip or a sheet too large to be read is not drawn either.
        let across = scale * scan::DENSITY;
        let pixels = f64::from(width * across).ceil() * f64::from(height * across).ceil();
        let fits = pixels <= scan::MAX_PIXELS as f64;
        if !fits {
            return None;
        }
        let bitmap = self.render.render(index, across).ok()?;
        let pixels = grey(&bitmap);
        let seen = scan::look(&Grey {
            width: bitmap.width as usize,
            height: bitmap.height as usize,
            pixels: &pixels,
        })?;
        let frame = Frame::new(width, height, seen.angle, scale);
        let over = |x: f32, y: f32| pictures.iter().any(|p| within(*p, x, y));

        // The page's own words first, and a host's where the page has none.
        let mut words: Vec<PositionedGlyph> = Vec::new();
        let mut from = WordsFrom::None;
        let mut taken: std::collections::HashSet<(i32, i32)> = Default::default();
        for g in glyphs.iter().take(MAX_WORDS) {
            let blank = g.text.as_deref().is_none_or(|t| t.trim().is_empty());
            if !blank && over(g.x, g.y) {
                from = WordsFrom::Page;
            }
            let (x, y) = frame.straight(g.x, g.y);
            taken.insert(((x / 12.0) as i32, (y / 9.0) as i32));
            words.push(PositionedGlyph {
                x,
                y,
                angle: g.angle - seen.angle.to_radians(),
                size: g.size * scale,
                advance: g.advance * scale,
                ..g.clone()
            });
        }
        if let Some(read) = asked.read {
            // Theirs were read on the page straightened by their own angle.
            let theirs = Frame::new(width, height, read.angle, 1.0);
            for w in read.words.iter().take(MAX_WORDS) {
                let [x0, y0, x1, y1] = frame.box_straight(theirs.box_shown(w.bbox));
                let (w0, h0) = (x1 - x0, y1 - y0);
                if w.text.trim().is_empty()
                    || !(w0 > 0.0 && h0 > 0.0 && x0.is_finite() && y0.is_finite())
                {
                    continue;
                }
                let y = y1 - 0.22 * h0;
                let near = (x0 / 12.0) as i32..=(x1 / 12.0) as i32;
                let row = (y / 9.0) as i32;
                if from == WordsFrom::Page
                    && near
                        .take(200)
                        .any(|c| (row - 1..=row + 1).any(|r| taken.contains(&(c, r))))
                {
                    continue;
                }
                if from == WordsFrom::None {
                    from = WordsFrom::Given;
                }
                words.push(PositionedGlyph {
                    x: x0,
                    y,
                    angle: 0.0,
                    size: 0.9 * h0,
                    advance: w0,
                    text: Some(short(w.text.trim())),
                    gid: 0,
                    font: 0,
                    typed: false,
                    told: None,
                });
            }
        }
        let boxes = |list: &[[f32; 4]]| -> Vec<[f32; 4]> {
            list.iter().map(|r| frame.box_straight(*r)).collect()
        };
        let mut found = detect_in_picture(&PicturePage {
            width: width * scale,
            height: height * scale,
            seen: &seen,
            words: &words,
            pictures: &boxes(pictures),
            existing: &boxes(asked.existing),
        });
        for p in &mut found {
            p.rect = frame.box_shown(p.rect);
        }
        Some((
            Looked {
                angle: seen.angle,
                words: from,
            },
            found,
        ))
    }
}
