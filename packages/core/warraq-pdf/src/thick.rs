//! How thick the letters of a font are, measured on their outlines.
//!
//! LibreOffice draws every weight of a variable font but its usual one as
//! letters of its own (a Type 3 font), calls them by the name of the regular
//! weight, and says nowhere how bold they are: a bold word of Cairo turned
//! plain when its line was corrected (row L130, 2027-01-01). What is left to
//! tell is the letters themselves.
//!
//! The measure is twice the area of a letter over the length of its outline,
//! which is the width of its strokes, in ems. Plain letters have 0.06 to
//! 0.08, bold ones 0.08 to 0.13: too near each other between one family and
//! the next, so the plain font of the same family is asked first.
use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object};
use skrifa::instance::{LocationRef, Size};
use skrifa::outline::{DrawSettings, OutlinePen};
use skrifa::{GlyphId, MetadataProvider};

/// Letters measured at most: a text's look shows in far fewer.
const MAX_LETTERS: usize = 64;
/// Glyphs looked at for those at most; in a font's subset many are empty.
const MAX_GLYPHS: usize = 2048;
/// The drawing of one letter is read up to this many bytes.
const MAX_LETTER: usize = 64 << 10;
/// A font program is read up to this many bytes.
const MAX_PROGRAM: usize = 32 << 20;
/// A `/ToUnicode` stream is read up to this many bytes.
const MAX_TOUNICODE: usize = 1 << 20;
/// Bytes of drawn letters read for one page at most, and of everything else
/// (font programs, text maps), unpacked. A page of every weight of a few
/// families has under a megabyte of letters; a made-up one can name thousands
/// of fonts that share their letters, and each was measured anew. What is over
/// is not taken for bold.
const MAX_DRAWN: usize = 8 << 20;
const MAX_READ: usize = 64 << 20;
/// An outline shorter than this, in ems, is a dot or a comma: as thick as it
/// is long, in any weight.
const A_LETTER: f32 = 1.1;
/// Fewer letters than this say nothing certain.
const FEWEST: usize = 2;
/// Straight pieces a curve is measured in.
const PIECES: usize = 6;

/// How many times as thick as the plain letters of its family bold ones are,
/// at the least: semi-bold has 1.2 to 1.35, bold 1.37 to 1.65.
const BOLDER: f32 = 1.22;
/// What bold letters have where there are no plain ones to compare with:
/// Arabic letters are thinner than others.
const BOLD_ARABIC: f32 = 0.082;
const BOLD: f32 = 0.092;

/// The outline of one letter.
#[derive(Default)]
struct Outline {
    at: (f32, f32),
    from: (f32, f32),
    area: f32,
    length: f32,
}

impl Outline {
    fn line(&mut self, to: (f32, f32)) {
        self.area += (self.at.0 * to.1 - to.0 * self.at.1) / 2.0;
        self.length += (to.0 - self.at.0).hypot(to.1 - self.at.1);
        self.at = to;
    }

    fn curve(&mut self, a: (f32, f32), b: (f32, f32), to: (f32, f32)) {
        let from = self.at;
        for k in 1..=PIECES {
            let t = k as f32 / PIECES as f32;
            let u = 1.0 - t;
            let of = |p: f32, a: f32, b: f32, q: f32| {
                u * u * u * p + 3.0 * u * u * t * a + 3.0 * u * t * t * b + t * t * t * q
            };
            self.line((of(from.0, a.0, b.0, to.0), of(from.1, a.1, b.1, to.1)));
        }
    }
}

impl OutlinePen for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.at = (x, y);
        self.from = self.at;
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.line((x, y));
    }
    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        let near = |p: (f32, f32)| (p.0 + (cx - p.0) * 2.0 / 3.0, p.1 + (cy - p.1) * 2.0 / 3.0);
        self.curve(near(self.at), near((x, y)), (x, y));
    }
    fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
        self.curve((ax, ay), (bx, by), (x, y));
    }
    fn close(&mut self) {
        self.line(self.from);
    }
}

/// The letters of one font taken together.
#[derive(Default)]
struct Letters {
    area: f32,
    length: f32,
    count: usize,
}

impl Letters {
    /// Adds a letter, whose outline is in units of `em` ems.
    fn add(&mut self, letter: &Outline, em: f32) {
        let (area, length) = (letter.area.abs() * em * em, letter.length * em);
        if length >= A_LETTER && length.is_finite() && area.is_finite() {
            self.area += area;
            self.length += length;
            self.count += 1;
        }
    }

    fn thickness(&self) -> Option<f32> {
        (self.count >= FEWEST).then(|| 2.0 * self.area / self.length)
    }
}

fn resolve<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        other => other,
    }
}

/// What `key` of a dictionary is, looked up.
fn of<'a>(doc: &'a Document, dict: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    Some(resolve(doc, dict.get(key).ok()?))
}

fn bytes(stream: &lopdf::Stream, most: usize) -> Option<Vec<u8>> {
    if stream.dict.has(b"Filter") {
        return stream.decompressed_content_with_limit(most).ok()?.into();
    }
    (stream.content.len() <= most).then(|| stream.content.clone())
}

/// How much a matrix enlarges.
fn scale(m: &[f32]) -> Option<f32> {
    let [a, b, c, d, ..] = m else { return None };
    let scale = (a * d - b * c).abs().sqrt();
    (scale.is_finite() && scale > 0.0).then_some(scale)
}

/// A letter a page draws itself; `None` for one that is more than outlines.
/// Its enlargement is the last it sets, as LibreOffice sets one for all.
fn drawn_letter(drawing: &[u8]) -> Option<(Outline, f32)> {
    let (mut letter, mut large) = (Outline::default(), 1.0);
    for op in Content::decode(drawing).ok()?.operations {
        let n: Vec<f32> = op
            .operands
            .iter()
            .filter_map(|o| o.as_float().ok())
            .collect();
        match (op.operator.as_str(), n.as_slice()) {
            ("cm", m) if letter.length == 0.0 => large *= scale(m)?,
            ("cm" | "Do" | "BI" | "sh" | "S" | "s", _) => return None,
            ("m", [x, y]) => letter.move_to(*x, *y),
            ("l", [x, y]) => letter.line((*x, *y)),
            ("c", [a, b, c, d, x, y]) => letter.curve((*a, *b), (*c, *d), (*x, *y)),
            ("v", [c, d, x, y]) => letter.curve(letter.at, (*c, *d), (*x, *y)),
            ("y", [a, b, x, y]) => letter.curve((*a, *b), (*x, *y), (*x, *y)),
            ("h", _) => letter.close(),
            _ => {}
        }
    }
    Some((letter, large))
}

/// The fonts of one page measured: what is left to be read for it, and what
/// its plain fonts came to, which every drawn font of a family is held against.
pub(crate) struct Measured {
    drawn: Cell<usize>,
    left: Cell<usize>,
    plain: RefCell<HashMap<*const Dictionary, Option<f32>>>,
}

/// What a stream holds, unpacked, out of what is `left` to be read.
fn share(left: &Cell<usize>, stream: &lopdf::Stream, most: usize) -> Option<Vec<u8>> {
    let read = bytes(stream, most.min(left.get()));
    // One too long to be read has cost as much.
    let cost = read.as_ref().map_or(most, Vec::len).max(1);
    left.set(left.get().saturating_sub(cost));
    read
}

impl Default for Measured {
    fn default() -> Self {
        Self {
            drawn: Cell::new(MAX_DRAWN),
            left: Cell::new(MAX_READ),
            plain: RefCell::default(),
        }
    }
}

impl Measured {
    /// How thick the letters are that a page draws itself (a Type 3 font).
    fn of_drawn(&self, doc: &Document, font: &Dictionary) -> Option<f32> {
        let matrix = of(doc, font, b"FontMatrix")?.as_array().ok()?;
        let matrix = matrix.iter().take(6);
        let matrix: Vec<f32> = matrix
            .filter_map(|n| resolve(doc, n).as_float().ok())
            .collect();
        let em = scale(&matrix)?;
        let mut letters = Letters::default();
        for (_, letter) in of(doc, font, b"CharProcs")?
            .as_dict()
            .ok()?
            .iter()
            .take(MAX_GLYPHS)
        {
            let Ok(stream) = resolve(doc, letter).as_stream() else {
                continue;
            };
            let (letter, large) = drawn_letter(&share(&self.drawn, stream, MAX_LETTER)?)?;
            letters.add(&letter, large * em);
            if letters.count == MAX_LETTERS {
                break;
            }
        }
        letters.thickness()
    }

    /// How thick the letters of a font are whose outlines are in the file.
    fn of_program(&self, doc: &Document, font: &Dictionary) -> Option<f32> {
        let under = (of(doc, font, b"DescendantFonts").and_then(|d| d.as_array().ok()))
            .and_then(|d| resolve(doc, d.first()?).as_dict().ok());
        let descriptor = of(doc, under.unwrap_or(font), b"FontDescriptor")?;
        let descriptor = descriptor.as_dict().ok()?;
        let program =
            of(doc, descriptor, b"FontFile2").or_else(|| of(doc, descriptor, b"FontFile3"))?;
        let program = share(&self.left, program.as_stream().ok()?, MAX_PROGRAM)?;
        let face = skrifa::FontRef::new(&program).ok()?;
        let units = f32::from(
            face.metrics(Size::unscaled(), LocationRef::default())
                .units_per_em,
        );
        let outlines = face.outline_glyphs();
        let mut letters = Letters::default();
        for id in 1..MAX_GLYPHS as u32 {
            let Some(glyph) = outlines.get(GlyphId::new(id)) else {
                break;
            };
            let mut letter = Outline::default();
            let plain = DrawSettings::unhinted(Size::unscaled(), LocationRef::default());
            if glyph.draw(plain, &mut letter).is_ok() {
                letters.add(&letter, 1.0 / units.max(1.0));
            }
            if letters.count == MAX_LETTERS {
                break;
            }
        }
        letters.thickness()
    }

    /// Whether the letters a page draws itself of `font` are bold, by how
    /// thick they are beside those of `plain`, the same font with its letters
    /// in the file, where the page has it.
    pub(crate) fn drawn_bold(
        &self,
        doc: &Document,
        font: &Dictionary,
        plain: Option<&Dictionary>,
    ) -> bool {
        let Some(thick) = self.of_drawn(doc, font) else {
            return false;
        };
        let plain = plain.and_then(|plain| {
            let mut known = self.plain.borrow_mut();
            *known
                .entry(std::ptr::from_ref(plain))
                .or_insert_with(|| self.of_program(doc, plain))
        });
        match plain {
            Some(plain) => thick >= BOLDER * plain,
            None if self.is_arabic(doc, font) => thick >= BOLD_ARABIC,
            None => thick >= BOLD,
        }
    }

    /// Whether most of a font's letters are Arabic, as its text map says.
    fn is_arabic(&self, doc: &Document, font: &Dictionary) -> bool {
        let map = of(doc, font, b"ToUnicode").and_then(|m| m.as_stream().ok());
        let Some(map) = map.and_then(|m| share(&self.left, m, MAX_TOUNICODE)) else {
            return false;
        };
        let arabic = |c: char| matches!(c as u32, 0x600..=0x6FF | 0x750..=0x77F | 0xFB50..=0xFDFF | 0xFE70..=0xFEFC);
        let (mut its, mut others) = (0, 0);
        for c in crate::tounicode::parse(&map)
            .values()
            .flat_map(|t| t.chars())
        {
            its += usize::from(arabic(c));
            others += usize::from(c.is_alphanumeric() && !arabic(c));
        }
        its > others
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Stream};

    /// A font the page draws itself: upright strokes of a letter's height.
    fn strokes(doc: &mut Document, wide: f32, extra: &str) -> Dictionary {
        let mut letters = Dictionary::new();
        for (name, tall) in [("a", 700.0), ("b", 720.0), ("c", 680.0)] {
            let drawing =
                format!("500 0 d0 q {wide} 0 m {wide} {tall} l 0 {tall} l 0 0 l h f {extra} Q");
            let id = doc.add_object(Stream::new(Dictionary::new(), drawing.into_bytes()));
            letters.set(name, id);
        }
        dictionary! {
            "Type" => "Font", "Subtype" => "Type3", "CharProcs" => letters,
            "FontMatrix" => vec![0.001.into(), 0.into(), 0.into(), 0.001.into(), 0.into(), 0.into()],
        }
    }

    #[test]
    fn drawn_letters_are_bold_by_their_strokes() {
        let mut doc = Document::new();
        for (wide, bold) in [(70.0, false), (90.0, false), (115.0, true), (150.0, true)] {
            let font = strokes(&mut doc, wide, "");
            assert_eq!(
                Measured::default().drawn_bold(&doc, &font, None),
                bold,
                "{wide}"
            );
        }
    }

    #[test]
    fn letters_that_are_more_than_outlines_are_not_measured() {
        let mut doc = Document::new();
        for extra in ["/Im0 Do", "0 0 m 9 9 l S", "0.1 0 0 0.1 0 0 cm"] {
            let font = strokes(&mut doc, 150.0, extra);
            assert!(
                !Measured::default().drawn_bold(&doc, &font, None),
                "{extra}"
            );
        }
        // Nor what is no font at all.
        assert!(!Measured::default().drawn_bold(&doc, &Dictionary::new(), None));
    }
}
