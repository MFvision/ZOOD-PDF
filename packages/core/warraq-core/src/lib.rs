//! Warraq core façade: the one API every host uses (native and WASM).
use std::collections::HashMap;
use std::rc::Rc;

use serde::Serialize;
use std::sync::Arc;
use warraq_pdf::blocks::{BlockInfo, Layout};
use warraq_pdf::PdfDocument;
use warraq_render::{Bitmap, RenderDoc};
use warraq_text::{
    find_in_lines, reconstruct_lines, second_copies, with_actual_text_and_homes, Direction,
    PositionedGlyph, SearchNormalization, TextLine, Told,
};

pub mod blanks;
mod carry;
mod edit_view;
#[cfg(feature = "ffi")]
pub mod ffi;
mod filled_in;
mod ground;
mod in_picture;
mod indents;
mod line_ends;
mod line_looks;
mod room;
pub mod tables;
mod text;
pub mod tools;
mod untouched;
#[cfg(target_arch = "wasm32")]
pub mod wasm;
mod word_lines;
mod word_links;
mod word_looks;

pub use text::{ParagraphFont, ParagraphReplacement};
pub use tools::{call_static, Reply};
/// Whether an address is one a link may open (`http`, `https`, `mailto`).
pub use warraq_pdf::{allowed_uri, safe_uri};

pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("{0}")]
    Pdf(#[from] warraq_pdf::Error),
    #[error("{0}")]
    Render(#[from] warraq_render::RenderError),
    #[error("E_ARGS: {0}")]
    Args(String),
    #[error("E_UNKNOWN_OP: no tool operation called {0}")]
    UnknownOp(String),
    /// A Library index that cannot be read: damaged, cut short, written by
    /// another version, or never an index at all (`tools::library::format`).
    #[error("E_INDEX: {0}")]
    Index(String),
    /// A paragraph asked to be redrawn in its own font, which cannot draw
    /// the new text (`Document::replace_paragraph` with no font given).
    #[error("E_OWN_FONT: the paragraph's own font cannot draw this text")]
    OwnFont,
    /// Words that are part of a picture — a scan's, with its text in an
    /// invisible layer over it — asked to go somewhere else, or to go where
    /// nothing can be painted over them.
    #[error("E_PICTURE: these words are part of a picture")]
    Picture,
    /// Signing and verifying (`warraq_sign`), with their own codes:
    /// `E_P12_PASSWORD`, `E_P12`, `E_TSA`, `E_SIGN`, …
    #[error("{0}")]
    Sign(String),
}

#[derive(Debug, Clone, Serialize)]
pub struct Metadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub producer: Option<String>,
    pub creator: Option<String>,
    pub pages: usize,
    pub encrypted: bool,
    pub engine: &'static str,
}

/// Which of a page's text a reading takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Reading {
    /// All of it: for search, and for finding what to redact.
    Everything,
    /// All but Warraq's own page marks: the page's text for Edit, Export,
    /// Compare and AI.
    Content,
    /// Warraq's page marks only.
    Marks,
    /// The page's own text, as Edit takes it: `Content` without what its
    /// annotations draw. A form field's value is drawn by the field, and read
    /// as page text it was merged with the labels beside it into one
    /// paragraph, so a click on a drop-down opened the paragraph editor on
    /// "Manager score 5 Category …" (the owner's HR form, 2026-12-21).
    Page,
    /// `Page` without the blocks of text of its own (`warraq_pdf::blocks`):
    /// words that were added, changed or moved are each held on their own,
    /// not as part of the line they stand beside.
    Own,
}

/// What one letter of a line paints, and where it stands.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LetterInk {
    /// The box of its ink, in page space, `[x0, top, x1, bottom]`.
    pub ink: [f32; 4],
    /// The middle of the room the line gives it, on the baseline; for a dot or
    /// a vowel sign, which is given no room of its own, that of its letter,
    /// and none where that cannot be told. In some fonts
    /// a letter's ink lies well beside it: Amiri draws the ح of «الحداد»
    /// under the ل before it.
    pub place: Option<(f32, f32)>,
    /// How wide that room is; nothing where there is none.
    pub wide: f32,
}

/// The glyphs a reading takes.
#[derive(Default)]
struct GlyphSet {
    glyphs: Vec<PositionedGlyph>,
    /// Each glyph of the page it was made from, by its place among all the
    /// page draws, and which of `glyphs` says what it says: a run marked with
    /// `/ActualText` is one.
    from: Vec<(usize, Option<usize>)>,
}

/// How much nearer, in ems, a sign stands to its own letter than to another.
const NEARER: f32 = 0.05;

/// For each dot or vowel sign the letter it is drawn for: the nearest of the
/// two that were drawn before and after it, and whether it stands over that one
/// and clear of the other. One that stands as near to both has none.
///
/// Told by its own ink, the tanween at the end of «كِتَابٍ» hangs out of the
/// word by a thirtieth of its size in Amiri: taken for the next word's, it was
/// left out of the mark, and how a compiler rounds could decide it (L114,
/// 2027-01-01).
fn letters_of_signs(
    glyphs: &[warraq_text::PositionedGlyph],
    inks: &[Option<[f32; 4]>],
) -> Vec<Option<(usize, bool)>> {
    let blank = |k: usize| {
        glyphs[k]
            .text
            .as_deref()
            .is_some_and(|t| t.trim().is_empty())
    };
    let letters: Vec<usize> = (0..glyphs.len())
        .filter(|k| moves_the_pen(&glyphs[*k]) && !blank(*k))
        .collect();
    let mut out = vec![None; glyphs.len()];
    for k in 0..glyphs.len() {
        let (false, Some(Some(ink))) = (moves_the_pen(&glyphs[k]), inks.get(k)) else {
            continue;
        };
        let sign = ((ink[0] + ink[2]) / 2.0, (ink[1] + ink[3]) / 2.0);
        let next = letters.partition_point(|l| *l < k);
        let near = [next.checked_sub(1), Some(next)];
        let near = near.into_iter().flatten().filter_map(|n| letters.get(n));
        // How far outside the letter's room the sign stands, along its line.
        let mut near: Vec<(f32, usize)> = near
            .filter_map(|l| {
                let g = &glyphs[*l];
                let (s, c) = g.angle.sin_cos();
                let (dx, dy) = (sign.0 - g.x, sign.1 - g.y);
                let (along, across) = (dx * c - dy * s, dx * s + dy * c);
                let (from, to) = (g.advance.min(0.0), g.advance.max(0.0));
                let away = (from - along).max(along - to).max(0.0) / g.size;
                (away <= 1.0 && across.abs() <= 1.5 * g.size).then_some((away, *l))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        out[k] = match near[..] {
            [(_, l)] => Some((l, false)),
            [(a, l), (b, _)] if b - a > NEARER => Some((l, a <= 0.0)),
            _ => None,
        };
    }
    out
}

/// Whether a glyph has a place of its own in the line, however narrow: Amiri
/// gives the ح of «الحميد» a thirtieth of its size.
fn moves_the_pen(g: &warraq_text::PositionedGlyph) -> bool {
    let half = g.advance / 2.0;
    half.is_finite() && half.abs() > 1e-3 * g.size.abs()
}

/// One reading of a page's glyphs.
#[derive(Default)]
struct PageGlyphs {
    /// What each reading asked for takes.
    sets: Vec<GlyphSet>,
    /// Whether any is in one of Warraq's marks.
    marked: bool,
    /// Each block of text of its own, by its number, in the page's order.
    blocks: Vec<(u32, GlyphSet)>,
    /// The operator that drew each glyph of the page's content, and where
    /// the pen stood as each operator began.
    drawn_by: Vec<u32>,
    shows: Vec<(f32, f32)>,
    /// Each glyph of the page's content, as `drawn_by` lists them.
    starts: Vec<Start>,
    /// Glyphs left out as second copies of others (`second_copies`): where
    /// the middle of the one that is read is, and the copy.
    copies: Vec<((f32, f32), PositionedGlyph)>,
}

/// Where a glyph is drawn from.
struct Start {
    /// The block it is in.
    block: Option<u32>,
    /// Where the pen stood; none for a space.
    at: Option<(f32, f32)>,
}

/// The corners of the box a letter stands in: as far as it moves the pen, and
/// as high as `reconstruct_lines` gives a line.
pub(crate) fn glyph_corners(g: &PositionedGlyph) -> [(f32, f32); 4] {
    let (s, c) = g.angle.sin_cos();
    let at = |on: f32, down: f32| (g.x + on * c + down * s, g.y + down * c - on * s);
    let (end, top, foot) = (g.advance.max(0.0), -g.size, 0.2 * g.size);
    [at(0.0, top), at(end, top), at(end, foot), at(0.0, foot)]
}

pub(crate) fn glyph_middle(g: &PositionedGlyph) -> (f32, f32) {
    let [(ax, ay), _, (bx, by), _] = glyph_corners(g);
    ((ax + bx) / 2.0, (ay + by) / 2.0)
}

/// The document drawn without its text (`export.picture`), made once when
/// asked for; with, for each page, whether all its text was invisible.
type Textless = (Box<dyn RenderDoc>, Vec<bool>);

/// A page as it was drawn: its index, whether with its text, and the picture.
type Seen = ((usize, bool), Rc<Bitmap>);

/// The rasterizer for `bytes`, which are `pdf` as written (or a copy of it
/// with the same objects): given a tamed copy when the file has a shape that
/// would make it overflow the stack or allocate without bound
/// (`PdfDocument::for_rasterizer`).
pub(crate) fn open_renderer(
    pdf: &PdfDocument,
    bytes: impl Into<Arc<Vec<u8>>>,
    password: Option<&str>,
) -> Result<Box<dyn RenderDoc>, CoreError> {
    let bytes = bytes.into();
    let Some(safe) = pdf.for_rasterizer()? else {
        return Ok(warraq_render::open(bytes, password)?);
    };
    // `bytes` can differ from `pdf` (a copy with its text taken out), and are
    // what is to be drawn: as they are when written whole made them safe, as
    // it does a file with a wrong index, else tamed themselves. Only bytes
    // that do not open are drawn from `pdf`: with its text in, a page turned
    // into Word had its words in the picture behind the words (2027-01-01).
    Ok(match PdfDocument::open(bytes.clone(), password) {
        Ok(copy) => match copy.for_rasterizer()? {
            Some(tamed) => warraq_render::open(tamed, None)?,
            None => warraq_render::open(bytes, password)?,
        },
        Err(_) => warraq_render::open(safe, None)?,
    })
}

pub struct Document {
    pdf: PdfDocument,
    render: Box<dyn RenderDoc>,
    /// The document with a picture for each comment and answer that holds
    /// none, which `render` leaves out; made when such a page is asked for.
    drawn: std::cell::OnceCell<(PdfDocument, Box<dyn RenderDoc>)>,
    lines_cache: std::cell::RefCell<HashMap<(usize, Reading), Vec<TextLine>>>,
    /// Where the letters stand that a page read so far draws twice, and a
    /// reading has once (`second_copies`); nothing for a page with none.
    twice: std::cell::RefCell<HashMap<usize, Vec<(f32, f32)>>>,
    edit_cache: edit_view::Cache,
    /// The page last looked at for tables, and what was found on it.
    tables: std::cell::RefCell<Option<(usize, std::rc::Rc<tables::PageTables>)>>,
    textless: std::cell::RefCell<Option<Textless>>,
    /// The page last looked at for an edit, as it is drawn (`page_seen`),
    /// with its text and without.
    seen: std::cell::RefCell<Vec<Seen>>,
    /// That page, and the scale it is drawn at for that; none for one that
    /// takes too long to draw.
    seen_at: std::cell::Cell<Option<(usize, Option<f32>)>>,
}

/// How long one look at a page may take (`Document::page_seen`), in seconds,
/// before it is drawn smaller for that: an edit takes two.
const LONG_LOOK: f64 = 1.5;
/// And how long at most. Past it the page is not looked at, and words that are
/// in a picture too, as on a scan, come to stand over the old ones: a plan
/// scanned in tiles and a page of photos take two to five seconds, and are
/// worth them (the judge of L85, 2027-01-01).
const LONGEST_LOOK: f64 = 10.0;

impl Document {
    pub fn open(bytes: Vec<u8>, password: Option<&str>) -> Result<Self, CoreError> {
        // Our object layer owns encryption: it implements the standard security
        // handler, the rasterizers do not. So decrypt first and hand the renderer
        // plaintext, otherwise every encrypted file would fail to render even
        // though we can read it perfectly well.
        // One copy of the file, read by both.
        let pdf = PdfDocument::open(bytes, password)?;
        let (render_bytes, render_password) = if pdf.was_encrypted() {
            let mut plain = PdfDocument::open(pdf.shared_bytes(), password)?;
            (Arc::new(plain.save_to_vec()?), None)
        } else {
            (pdf.shared_bytes(), password)
        };
        let render = open_renderer(&pdf, render_bytes, render_password)?;
        Ok(Self {
            pdf,
            render,
            drawn: Default::default(),
            lines_cache: Default::default(),
            twice: Default::default(),
            edit_cache: Default::default(),
            tables: Default::default(),
            textless: Default::default(),
            seen: Default::default(),
            seen_at: Default::default(),
        })
    }

    pub fn page_count(&self) -> usize {
        self.pdf.page_count().max(self.render.page_count())
    }

    pub fn page_size(&self, index: usize) -> Result<(f32, f32), CoreError> {
        Ok(self
            .render
            .page_size(index)
            .or_else(|_| self.pdf.page_size(index))?)
    }

    pub fn render_page(
        &self,
        index: usize,
        scale: f32,
    ) -> Result<warraq_render::Bitmap, CoreError> {
        Ok(self.shown(index)?.1.render(index, scale.clamp(0.05, 8.0))?)
    }

    /// The document page `index` is drawn and read from as a person sees it,
    /// with its renderer: this one, unless a mark on the page leaves the
    /// drawing to its reader (`PdfDocument::has_bare_marks`).
    fn shown(&self, index: usize) -> Result<(&PdfDocument, &dyn RenderDoc), CoreError> {
        if !self.pdf.has_bare_marks(index) {
            return Ok((&self.pdf, self.render.as_ref()));
        }
        if self.drawn.get().is_none() {
            let mut copy = self.pdf.with_marks_drawn()?;
            let render = open_renderer(&self.pdf, copy.save_to_vec()?, None)?;
            let _ = self.drawn.set((copy, render));
        }
        Ok(match self.drawn.get() {
            Some((copy, render)) => (copy, render.as_ref()),
            None => (&self.pdf, self.render.as_ref()),
        })
    }

    /// A page drawn by the engine that reads it, whatever paints it for a
    /// person (`warraq_render::RenderDoc::look`): the same dot for dot on every
    /// system. What counts a page's dots asks for this one. PDFium draws thin
    /// lines and small letters to whole dots, so that the same words moved by a
    /// few points are not painted in the same ones.
    pub fn look_at_page(
        &self,
        index: usize,
        scale: f32,
    ) -> Result<warraq_render::Bitmap, CoreError> {
        Ok(self.shown(index)?.1.look(index, scale.clamp(0.05, 8.0))?)
    }

    /// A page as it is drawn, for an edit that looks at what is round the
    /// words: two pixels to a point, or fewer on a large page. An edit looks
    /// for the room there is and for what a picture under the words shows,
    /// and the interface asks for the room before that: the page is drawn
    /// once for all of them, with its `text` and without.
    ///
    /// None for a page that is too much work to draw for that: fifteen hundred
    /// pictures painted over each other through masks took two minutes each
    /// time a word was put right (2027-01-01).
    pub(crate) fn page_seen(
        &self,
        index: usize,
        text: bool,
    ) -> Result<Option<Rc<Bitmap>>, CoreError> {
        let key = (index, text);
        if let Some((_, bitmap)) = self.seen.borrow().iter().find(|(k, _)| *k == key) {
            return Ok(Some(bitmap.clone()));
        }
        let Some(scale) = self.scale_to_look(index)? else {
            return Ok(None);
        };
        let bitmap = Rc::new(if text {
            self.look_at_page(index, scale)?
        } else {
            self.textless(|render, _| render.look(index, scale))??
        });
        let mut seen = self.seen.borrow_mut();
        seen.retain(|((page, _), _)| *page == index);
        seen.push((key, bitmap.clone()));
        Ok(Some(bitmap))
    }

    /// How large a page is drawn for that.
    fn scale_to_look(&self, index: usize) -> Result<Option<f32>, CoreError> {
        if let Some((page, scale)) = self.seen_at.get() {
            if page == index {
                return Ok(scale);
            }
        }
        let (width, height) = self.page_size(index)?;
        let scale = (2400.0 / width.max(height)).clamp(0.5, 2.0);
        let work = self.render.work(index)?;
        let least = work.seconds(scale.min(1.0));
        // Smaller only where that is quicker: a photo is unpacked whole.
        let enough = LONG_LOOK.max(1.1 * least);
        let scale = [scale, scale.min(1.5), scale.min(1.0)]
            .into_iter()
            .find(|scale| least <= LONGEST_LOOK && work.seconds(*scale) <= enough);
        self.seen_at.set(Some((index, scale)));
        Ok(scale)
    }

    /// The page's text, without Warraq's own page marks: what Edit,
    /// Export, Compare and AI read (see `Reading::Content`).
    pub fn text_lines(&self, index: usize) -> Result<Vec<TextLine>, CoreError> {
        self.cached_lines(index, Reading::Content)
    }

    /// Everything the page says, Warraq's page marks too: what search and
    /// Find and redact read, so no text on the page escapes them.
    pub fn all_lines(&self, index: usize) -> Result<Vec<TextLine>, CoreError> {
        self.cached_lines(index, Reading::Everything)
    }

    /// A page's glyphs as the reader takes them — positioned, with their
    /// text, a run marked with `/ActualText` as that text — Warraq's page
    /// marks left out, as `text_lines` leaves them out.
    pub fn glyphs(&self, index: usize) -> Result<Vec<warraq_text::PositionedGlyph>, CoreError> {
        self.read_glyphs(index, Reading::Content)
    }

    /// `text_lines` and the glyphs they were read from, from one reading of
    /// the page when its lines are not kept yet.
    #[allow(clippy::type_complexity)]
    pub fn lines_and_glyphs(
        &self,
        index: usize,
    ) -> Result<(Vec<TextLine>, Vec<warraq_text::PositionedGlyph>), CoreError> {
        let kept = self
            .lines_cache
            .borrow()
            .get(&(index, Reading::Content))
            .cloned();
        match kept {
            Some(lines) => Ok((lines, self.glyphs(index)?)),
            None => self.read_lines(index, Reading::Content),
        }
    }

    /// `mark_lines`, and the glyphs of the page that no reading takes, as
    /// they are second copies of others (a title's shadow), from one reading
    /// of the page. Each comes with the middle of the one that is read, from
    /// the top of the page down by those: what is found in the text is there
    /// as well.
    #[allow(clippy::type_complexity)]
    pub(crate) fn mark_lines_and_copies(
        &self,
        index: usize,
    ) -> Result<(Vec<TextLine>, Vec<((f32, f32), PositionedGlyph)>), CoreError> {
        let mut page = self.read_glyph_sets(index, &[Reading::Marks])?;
        let marks = page.sets.pop().unwrap_or_default();
        page.copies
            .sort_by(|((_, a), _), ((_, b), _)| a.total_cmp(b));
        Ok((reconstruct_lines(&marks.glyphs), page.copies))
    }

    /// What the page draws besides text: its lines along the axes (table
    /// rules, form boxes) and its pictures, in the same space as `text_lines`.
    pub fn drawing(&self, index: usize) -> Result<warraq_render::Drawing, CoreError> {
        Ok(self.render.drawing(index)?)
    }

    /// What each glyph of the page is set in, in the same space as `text_lines`.
    pub(crate) fn looks(&self, index: usize) -> Result<warraq_render::Looks, CoreError> {
        Ok(self.shown(index)?.1.looks(index)?)
    }

    /// The text of Warraq's page marks on the page only, which
    /// `text_lines` leaves out.
    pub fn mark_lines(&self, index: usize) -> Result<Vec<TextLine>, CoreError> {
        Ok(reconstruct_lines(&self.read_glyphs(index, Reading::Marks)?))
    }

    /// What the page's letters paint, line by line: for each of `text_lines`
    /// and then each of `mark_lines`, the boxes of its letters' ink, in page
    /// space, `[x0, top, x1, bottom]`. None at all where the renderer cannot
    /// say. Two letters drawn for one text (`/ActualText`) are two boxes.
    pub fn line_inks(&self, index: usize) -> Result<Vec<Vec<LetterInk>>, CoreError> {
        let (pdf, render) = self.shown(index)?;
        let (glyphs, marked, inks) = render.inked_glyphs(index)?;
        if inks.is_empty() {
            return Ok(vec![]);
        }
        let wide: Vec<f32> = glyphs.iter().map(|g| g.advance.max(0.0)).collect();
        let middle = |g: &warraq_text::PositionedGlyph| {
            let half = g.advance / 2.0;
            (g.x + half * g.angle.cos(), g.y - half * g.angle.sin())
        };
        let places: Vec<Option<(f32, f32)>> = glyphs
            .iter()
            .zip(letters_of_signs(&glyphs, &inks))
            .map(|(g, own)| match own {
                Some((letter, _)) => Some(middle(&glyphs[letter])),
                None => moves_the_pen(g).then(|| middle(g)),
            })
            .collect();
        let page = self.glyph_sets(
            index,
            pdf,
            (glyphs, marked),
            &[Reading::Content, Reading::Marks],
        )?;
        let mut out = vec![];
        for set in page.sets {
            // Each glyph's line, by its place in the set.
            let mut line_of: Vec<Option<usize>> = vec![None; set.glyphs.len()];
            let lines = warraq_text::lines_and_glyphs(&set.glyphs);
            for (k, (_, members)) in lines.iter().enumerate() {
                for g in members {
                    line_of[*g] = Some(out.len() + k);
                }
            }
            out.resize(out.len() + lines.len(), vec![]);
            for (drawn, home) in set.from {
                let line = home.and_then(|h| line_of.get(h).copied().flatten());
                if let (Some(line), Some(Some(ink))) = (line, inks.get(drawn)) {
                    out[line].push(LetterInk {
                        ink: *ink,
                        place: places.get(drawn).copied().flatten(),
                        wide: wide.get(drawn).copied().unwrap_or(0.0),
                    });
                }
            }
        }
        Ok(out)
    }

    /// The dots and vowel signs of a page that stand near two letters, over
    /// one and clear of the other: where the pen stood before the sign, and before its
    /// letter, in the same space as `text_lines`.
    pub(crate) fn signs_of(&self, index: usize) -> Result<Vec<[(f32, f32); 2]>, CoreError> {
        let (glyphs, _, inks) = self.shown(index)?.1.inked_glyphs(index)?;
        let pen = |k: usize| (glyphs[k].x, glyphs[k].y);
        let own = letters_of_signs(&glyphs, &inks);
        let told = own.iter().enumerate().filter_map(|(k, own)| match own {
            Some((letter, true)) => Some([pen(k), pen(*letter)]),
            _ => None,
        });
        Ok(told.collect())
    }

    fn cached_lines(&self, index: usize, reading: Reading) -> Result<Vec<TextLine>, CoreError> {
        if let Some(l) = self.lines_cache.borrow().get(&(index, reading)) {
            return Ok(l.clone());
        }
        Ok(self.read_lines(index, reading)?.0)
    }

    /// Reads the page's lines, keeps them, and gives those `reading` takes
    /// with their glyphs.
    #[allow(clippy::type_complexity)]
    fn read_lines(
        &self,
        index: usize,
        reading: Reading,
    ) -> Result<(Vec<TextLine>, Vec<warraq_text::PositionedGlyph>), CoreError> {
        // The page's text and all of it come from one reading of the page,
        // and are kept together: search after Export or Compare reads no page
        // twice. On a page without Warraq's marks they are the same lines.
        let readings: &[Reading] = match reading {
            Reading::Content | Reading::Everything => &[Reading::Content, Reading::Everything],
            _ => std::slice::from_ref(&reading),
        };
        let page = self.read_glyph_sets(index, readings)?;
        if !page.copies.is_empty() {
            let places = page.copies.iter().map(|(place, _)| *place).collect();
            self.twice.borrow_mut().insert(index, places);
        }
        let mut wanted = None;
        let mut first: Option<Vec<TextLine>> = None;
        for (r, set) in readings.iter().zip(page.sets) {
            let lines = match &first {
                Some(lines) if !page.marked => lines.clone(),
                _ => reconstruct_lines(&set.glyphs),
            };
            if *r == reading {
                wanted = Some((lines.clone(), set.glyphs));
            }
            first.get_or_insert_with(|| lines.clone());
            self.lines_cache.borrow_mut().insert((index, *r), lines);
        }
        Ok(wanted.unwrap_or_default())
    }

    /// The glyphs of the page a reading takes.
    fn read_glyphs(
        &self,
        index: usize,
        reading: Reading,
    ) -> Result<Vec<warraq_text::PositionedGlyph>, CoreError> {
        Ok(self
            .read_glyph_sets(index, &[reading])?
            .sets
            .into_iter()
            .next()
            .unwrap_or_default()
            .glyphs)
    }

    /// The glyphs each of `readings` takes, from one reading of the page, and
    /// those of its blocks.
    ///
    /// Warraq's page marks are `/Artifact` sequences carrying `/WarraqMark`
    /// (PDF 2.0 §14.8.2.2): mixed into the page's text, a diagonal DRAFT
    /// would split every line it crosses and a header would read as the
    /// first sentence of each page. Which sequences are Warraq's is known
    /// when the document's own list of the page's sequences pairs, tag for
    /// tag, with the one the renderer met; when it does not, on a page that
    /// carries Warraq's marks every artifact is taken for one, and on any
    /// other page none is. Other programs' artifacts — Word's running heads
    /// and footers, say — are the page's text like the rest.
    fn read_glyph_sets(&self, index: usize, readings: &[Reading]) -> Result<PageGlyphs, CoreError> {
        let (pdf, render) = self.shown(index)?;
        self.glyph_sets(index, pdf, render.marked_glyphs(index)?, readings)
    }

    /// `read_glyph_sets`, of a page already read from `pdf`.
    fn glyph_sets(
        &self,
        index: usize,
        pdf: &PdfDocument,
        (mut glyphs, marked): (Vec<PositionedGlyph>, warraq_render::MarkedGlyphs),
        readings: &[Reading],
    ) -> Result<PageGlyphs, CoreError> {
        let object = |by: &u32| marked.objects.get(*by as usize).copied();
        let drawn_in: Option<Vec<u32>> = marked.drawn_by.iter().map(object).collect();
        warraq_text::tell_those_drawn_in_one_go(&mut glyphs, &drawn_in.unwrap_or_default());
        let sequences = pdf.marked_content(index).filter(|sequences| {
            sequences.len() == marked.tags.len()
                && sequences.iter().zip(&marked.tags).all(|(s, t)| &s.tag == t)
        });
        let ours: Vec<bool> = match &sequences {
            Some(sequences) => sequences.iter().map(|s| s.warraq_mark).collect(),
            None if self.pdf.has_marks(index) => {
                marked.tags.iter().map(|t| t == b"Artifact").collect()
            }
            None => vec![],
        };
        // Which sequences are blocks, by the same pairing; where the page's
        // sequences do not pair (layers it may not show), by the order of the
        // blocks alone, and failing that no text is taken for a block's.
        let block_of: Vec<Option<u32>> = match &sequences {
            Some(sequences) => sequences.iter().map(|s| s.block).collect(),
            None => self.blocks_by_order(index, &marked.tags),
        };
        let inside: Vec<Vec<u32>> = marked
            .inside
            .iter()
            .cloned()
            .chain(std::iter::repeat(vec![]))
            .take(glyphs.len())
            .collect();
        let is_mark: Vec<bool> = inside
            .iter()
            .map(|seqs| {
                seqs.iter()
                    .any(|k| ours.get(*k as usize).copied().unwrap_or(false))
            })
            .collect();
        let any_mark = is_mark.iter().any(|m| *m);
        let held: Vec<Option<u32>> = inside
            .iter()
            .map(|seqs| {
                seqs.iter()
                    .find_map(|k| block_of.get(*k as usize).copied().flatten())
            })
            .collect();
        // Which way the words of each run: what it says is read so, not guessed.
        let ways: HashMap<u32, Direction> = if held.iter().any(Option::is_some) {
            let (_, blocks) = self.pdf.text_runs(index).unwrap_or_default();
            let way = |b: &Layout| b.words.or(b.direction);
            let way = |b: &BlockInfo| Some((b.id, way(&b.layout)?));
            blocks.iter().filter_map(way).collect()
        } else {
            HashMap::new()
        };
        let told = |n: usize| {
            let text = held[n]?;
            let direction = *ways.get(&text)?;
            Some(Told { text, direction })
        };
        let page_glyphs = marked.page_glyphs.min(glyphs.len());
        // Words drawn twice, for a shadow or to look bold, are read once.
        let copies = second_copies(&glyphs, &marked.unseen, |n| {
            let block = held[n].map_or(0, |id| u64::from(id) + 1);
            block << 2 | u64::from(is_mark[n]) << 1 | u64::from(n < page_glyphs)
        });
        // Glyphs inside `/ActualText` read as that text — when the sequences
        // pair; otherwise as they are.
        let texts: Option<Vec<Option<String>>> =
            sequences.map(|s| s.into_iter().map(|s| s.actual_text).collect());
        let take = |wanted: &mut dyn Iterator<Item = usize>| {
            let members: Vec<usize> = wanted.filter(|&n| copies[n].is_none()).collect();
            let (glyphs, inside): (Vec<_>, Vec<_>) = members
                .iter()
                .map(|&n| {
                    let glyph = PositionedGlyph {
                        told: told(n).or(glyphs[n].told),
                        ..glyphs[n].clone()
                    };
                    (glyph, inside[n].clone())
                })
                .unzip();
            let (glyphs, homes) = match &texts {
                Some(texts) => with_actual_text_and_homes(glyphs, &inside, texts),
                None => {
                    let each = (0..glyphs.len()).map(Some).collect();
                    (glyphs, each)
                }
            };
            GlyphSet {
                glyphs,
                from: members.into_iter().zip(homes).collect(),
            }
        };
        let sets = readings
            .iter()
            .map(|reading| {
                take(&mut (0..glyphs.len()).filter(|&n| match reading {
                    Reading::Everything => true,
                    Reading::Content => !is_mark[n],
                    Reading::Marks => is_mark[n],
                    Reading::Page => !is_mark[n] && n < page_glyphs,
                    Reading::Own => !is_mark[n] && n < page_glyphs && held[n].is_none(),
                }))
            })
            .collect();
        // Each block's glyphs, the blocks in the order they are met.
        let mut members: Vec<(u32, Vec<usize>)> = vec![];
        let mut at: HashMap<u32, usize> = Default::default();
        for (n, id) in held.iter().enumerate() {
            let Some(id) = id.filter(|_| !is_mark[n]) else {
                continue;
            };
            let k = *at.entry(id).or_insert_with(|| {
                members.push((id, vec![]));
                members.len() - 1
            });
            members[k].1.push(n);
        }
        let blocks = members
            .into_iter()
            .map(|(id, members)| (id, take(&mut members.into_iter())))
            .collect();
        // Where the pen stood, not where a glyph is read: the dots of a letter
        // can be a glyph of their own, with no text but the `/ActualText`
        // round it and its letter. A space says nothing (the one after the
        // last word of a line may hang over the edge), nor does a glyph with
        // no text at all.
        let says = |n: usize| {
            let round = texts.iter().flat_map(|texts| {
                (inside[n].iter()).find_map(|k| texts.get(*k as usize)?.as_ref())
            });
            (round.chain(&glyphs[n].text).next()).is_some_and(|text| !text.trim().is_empty())
        };
        let starts = (marked.pens.iter().zip(&held).take(page_glyphs))
            .enumerate()
            .map(|(n, (pen, block))| Start {
                block: *block,
                at: says(n).then_some(*pen),
            })
            .collect();
        let copies = (copies.iter().enumerate())
            .filter_map(|(n, twin)| Some((glyph_middle(&glyphs[(*twin)?]), glyphs[n].clone())))
            .filter(|(_, copy)| copy.text.as_ref().is_none_or(|t| !t.trim().is_empty()))
            .collect();
        let (mut drawn_by, mut shows) = (marked.drawn_by, marked.shows);
        drawn_by.truncate(page_glyphs);
        shows.truncate(marked.page_shows);
        Ok(PageGlyphs {
            sets,
            marked: any_mark,
            blocks,
            drawn_by,
            shows,
            starts,
            copies,
        })
    }

    /// The block each of a page's sequences is, told by their order: the
    /// blocks of its content and the sequences tagged as one the renderer
    /// met, when there are as many of each.
    fn blocks_by_order(&self, index: usize, tags: &[Vec<u8>]) -> Vec<Option<u32>> {
        let tagged = tags.iter().filter(|t| *t == b"WarraqText").count();
        if tagged == 0 {
            return vec![];
        }
        let (_, blocks) = self.pdf.text_runs(index).unwrap_or_default();
        if blocks.len() != tagged {
            return vec![];
        }
        let mut next = blocks.iter().map(|b| b.id);
        tags.iter()
            .map(|t| (t == b"WarraqText").then(|| next.next()).flatten())
            .collect()
    }

    /// Prepare form's proposals for the pages asked (every page when none):
    /// where the page expects input, found from its text and its lines, or in
    /// its picture when it is a scan, and never over a field it already has.
    /// See `blanks` and `warraq_pdf::forms::detect`.
    pub fn detect_fields(
        &self,
        pages: &[usize],
    ) -> Result<Vec<(usize, Vec<warraq_pdf::forms::Proposal>)>, CoreError> {
        let all: Vec<usize> = (0..self.page_count()).collect();
        let pages = if pages.is_empty() { &all } else { pages };
        let places = self.field_places();
        let one = |index: usize| {
            let asked = blanks::Asked {
                pictures: true,
                read: None,
                existing: places.get(&index).map_or(&[], Vec::as_slice),
            };
            Ok((index, self.detect_page(index, &asked)?.fields))
        };
        pages.iter().map(|&index| one(index)).collect()
    }

    /// The form as `warraq_pdf` reads it.
    pub fn form(&self) -> warraq_pdf::forms::FormReport {
        self.pdf.form()
    }

    pub fn extract_text(&self, index: usize) -> Result<String, CoreError> {
        Ok(self
            .text_lines(index)?
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n"))
    }

    /// Page indices containing `query` (Arabic-aware normalization).
    pub fn search(&self, query: &str) -> Vec<usize> {
        let opts = SearchNormalization::default();
        (0..self.page_count())
            .filter(|i| {
                let lines: Vec<String> = self
                    .all_lines(*i)
                    .map(|l| l.into_iter().map(|t| t.text).collect())
                    .unwrap_or_default();
                !find_in_lines(&lines, query, &opts).is_empty()
            })
            .collect()
    }

    pub fn metadata(&self) -> Metadata {
        let m = self.pdf.metadata();
        Metadata {
            title: m.title,
            author: m.author,
            producer: m.producer,
            creator: m.creator,
            pages: self.page_count(),
            encrypted: m.encrypted,
            engine: if cfg!(feature = "pdfium") {
                "pdfium+hayro"
            } else {
                "hayro"
            },
        }
    }

    /// One entry point for tool operations; see [`tools`].
    pub fn call(&mut self, op: &str, args: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
        tools::call(self, op, args, blobs)
    }

    /// Save the edited document.
    ///
    /// Prefers an incremental update, which keeps the bytes handed to `open` as
    /// the literal prefix of the result, so anything we did not fully understand
    /// survives and an older reader can still open the previous revision. Falls
    /// back to a full rewrite when that is impossible (encrypted documents, or a
    /// file with no usable cross-reference section).
    pub fn save(&mut self) -> Result<Vec<u8>, CoreError> {
        match self.pdf.save_incremental() {
            Ok(bytes) => Ok(bytes),
            Err(_) => Ok(self.pdf.save_to_vec()?),
        }
    }

    /// Save by rewriting the whole file (smaller output, no revision history).
    pub fn save_rewritten(&mut self) -> Result<Vec<u8>, CoreError> {
        Ok(self.pdf.save_to_vec()?)
    }

    /// The document, to change it. Everything read or prepared from it so far
    /// is forgotten, so what only reads uses `self.pdf` (row J28).
    pub fn pdf_mut(&mut self) -> &mut PdfDocument {
        self.lines_cache.borrow_mut().clear();
        self.twice.borrow_mut().clear();
        self.edit_cache.borrow_mut().clear();
        self.tables.borrow_mut().take();
        self.textless.borrow_mut().take();
        self.seen.borrow_mut().clear();
        self.seen_at.take();
        &mut self.pdf
    }

    /// Page `index` drawn with no text on it — pictures, lines, fills and
    /// shading only — and whether all the page's text was invisible to begin
    /// with (a scan's text layer), when the picture is the page as it is.
    pub fn render_without_text(
        &self,
        index: usize,
        scale: f32,
    ) -> Result<(warraq_render::Bitmap, bool), CoreError> {
        let scale = scale.clamp(0.05, 8.0);
        self.textless(|render, hidden| {
            let hidden = hidden.get(index).copied().unwrap_or(false);
            Ok((render.render(index, scale)?, hidden))
        })?
    }

    /// Asks something of the document without its text: see `Textless`.
    fn textless<T>(&self, ask: impl FnOnce(&dyn RenderDoc, &[bool]) -> T) -> Result<T, CoreError> {
        if self.textless.borrow().is_none() {
            let (bytes, shown) = self.pdf.without_text()?;
            let render = open_renderer(&self.pdf, bytes, None)?;
            let hidden = shown.iter().map(|s| s.only_invisible()).collect();
            *self.textless.borrow_mut() = Some((render, hidden));
        }
        let cached = self.textless.borrow();
        let (render, hidden) = cached.as_ref().expect("made above");
        Ok(ask(render.as_ref(), hidden))
    }

    /// Rebuild the rasterizer from the edited document.
    ///
    /// The renderer is built from bytes, so after an edit it still describes the
    /// document as it was opened. Every mutating operation must call this, or the
    /// user would edit a page and see no change until they saved and reopened.
    pub fn refresh_after_edit(&mut self) -> Result<(), CoreError> {
        self.show_anew().map(drop)
    }

    /// The same, giving back the renderer there was, which shows the document
    /// as it was before.
    pub(crate) fn show_anew(&mut self) -> Result<Box<dyn RenderDoc>, CoreError> {
        let bytes = self.pdf.save_to_vec()?;
        let render = open_renderer(&self.pdf, bytes, None)?;
        self.drawn.take();
        self.lines_cache.borrow_mut().clear();
        self.twice.borrow_mut().clear();
        self.edit_cache.borrow_mut().clear();
        self.tables.borrow_mut().take();
        self.textless.borrow_mut().take();
        self.seen.borrow_mut().clear();
        self.seen_at.take();
        Ok(std::mem::replace(&mut self.render, render))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::size_matching_width;
    use warraq_pdf::said::{Face, Outline, Said};

    fn cairo() -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/fonts/Cairo-Variable.ttf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn a_substitute_face_takes_the_width_the_paragraph_took() {
        let font = cairo();
        let text = "نطمح أن يكون الدليل مفيد ويساعدكم على التفكير بشكل مختلف";
        let shaper = warraq_text::Shaper::new(&font).unwrap();
        let natural: f32 = shaper
            .shape_run(text, warraq_text::Direction::Rtl)
            .iter()
            .map(|g| g.x_advance)
            .sum::<f32>()
            / 1000.0
            * 10.0;
        let said = Said::plain(text, Face::given(&font).unwrap(), Outline::None);
        let matched = |width: f32| size_matching_width(&[width], &said, 10.0);
        // The original face set the words in 85% of Cairo's width: Cairo comes down to match.
        let size = matched(natural * 0.85);
        assert!((size - 8.5).abs() < 0.05, "{size}");
        // Never larger than the original size, never below three quarters of it.
        assert_eq!(matched(natural * 1.3), 10.0);
        assert_eq!(matched(natural * 0.3), 7.5);
        // Nothing to measure: the size as it was.
        assert_eq!(size_matching_width(&[], &said, 10.0), 10.0);
        assert!(Face::given(b"not a font").is_err());
    }

    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/generated/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn extracts_logical_order_text_from_the_ideal_corpus_file() {
        let d = Document::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let text = d.extract_text(0).unwrap();
        let truth = std::fs::read_to_string(format!(
            "{}/../../../tests/corpus/arabic/truth/raw-amiri-cid-identity-tounicode.txt",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        for line in truth.lines().take(4) {
            assert!(text.contains(line), "missing {line:?} in:\n{text}");
        }
        assert_eq!(d.search("الفاتورة"), vec![0]);
        assert_eq!(d.search("فاتوره"), vec![0], "taa marbuta / haa unified");
        assert!(d.search("لا يوجد").is_empty());
    }

    /// A subset font with no ToUnicode, no usable cmap and no GSUB is the hardest
    /// case in the corpus: the only evidence left is the shape of each glyph.
    #[test]
    fn a_file_with_no_tounicode_is_still_partly_readable_from_glyph_shapes() {
        let d = Document::open(corpus("raw-amiri-cid-no-tounicode.pdf"), None).unwrap();
        let text = d.extract_text(0).unwrap();
        for word in ["فاتورة", "الفاتورة", "العميل"] {
            assert!(
                text.contains(word),
                "expected {word:?} to be recovered from glyph shapes, got:\n{text}"
            );
        }
        // recovery is deliberately conservative: unknown glyphs stay as placeholders
        // rather than being guessed at, so some are expected to remain
        assert!(
            text.contains('\u{FFFD}'),
            "placeholders should remain for glyphs we cannot identify"
        );
    }

    /// Regression: the rasterizer is built from bytes, so an edit used to leave it
    /// describing the document as opened — the user saw nothing change until they
    /// saved and reopened. Found by the editing UI.
    #[test]
    fn an_edit_is_visible_in_the_very_next_render_and_paragraph_read() {
        const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
        let mut d = Document::open(corpus("chrome-notonaskh-justified-3pages.pdf"), None).unwrap();
        let before: u64 = d
            .render_page(0, 0.4)
            .unwrap()
            .rgba
            .iter()
            .map(|b| *b as u64)
            .sum();
        let new_text = "نص بديل قصير";
        d.replace_paragraph(0, 1, new_text, AMIRI).unwrap();
        let after: u64 = d
            .render_page(0, 0.4)
            .unwrap()
            .rgba
            .iter()
            .map(|b| *b as u64)
            .sum();
        assert_ne!(
            before, after,
            "the page must look different immediately after an edit"
        );
        assert!(
            d.extract_text(0).unwrap().contains(new_text),
            "the new text must be readable without saving first"
        );
        assert!(
            d.paragraphs(0)
                .unwrap()
                .iter()
                .any(|p| p.text.contains(new_text)),
            "paragraph boxes must be refreshed too"
        );
    }

    /// Adding text is the first Edit capability beyond replacing a paragraph.
    /// The engine already shapes, subsets and embeds; the core only has to place
    /// the line, and an Arabic run has to grow leftwards from the chosen point.
    ///
    /// The margin matters. Text dropped within a few points of an existing
    /// baseline is read back as part of *that* line, because it is one — which
    /// is right for a word in another font mid-sentence, and is why this places
    /// the note in the bottom margin like a person would.
    #[test]
    fn text_added_in_the_margin_is_readable_and_shows_up_immediately() {
        const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
        let ink = |d: &Document| -> u64 {
            d.render_page(0, 0.4)
                .unwrap()
                .rgba
                .iter()
                .map(|b| *b as u64)
                .sum()
        };
        let added = "ملاحظة مضافة";
        for name in [
            "raw-amiri-cid-identity-tounicode.pdf",
            "chrome-notonaskh-justified-3pages.pdf",
        ] {
            let mut d = Document::open(corpus(name), None).unwrap();
            let (width, height) = d.page_size(0).unwrap();
            let before = ink(&d);
            d.add_text(0, width * 0.7, height - 48.0, 14.0, added, AMIRI)
                .unwrap();
            assert_ne!(
                before,
                ink(&d),
                "{name}: the page must change straight away"
            );
            assert!(
                d.extract_text(0).unwrap().contains(added),
                "{name}: added text must be readable without saving first"
            );
            let reopened = Document::open(d.save().unwrap(), None).unwrap();
            assert!(
                reopened.extract_text(0).unwrap().contains(added),
                "{name}: and it must survive the save"
            );
        }

        let mut d = Document::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        assert!(
            d.add_text(0, 10.0, 10.0, 12.0, "   ", AMIRI).is_err(),
            "blank text is a mistake, not an empty edit"
        );
        assert!(
            d.add_text(99, 10.0, 10.0, 12.0, "x", AMIRI).is_err(),
            "a page that does not exist must fail, not panic"
        );
    }

    /// A colour asked for is a colour drawn, and it stays inside the line's
    /// own graphics state: the red is in the page's stream, the text still
    /// reads back, and the page's own words are still black afterwards (a
    /// fill colour that leaked would repaint everything drawn after it).
    #[test]
    fn added_text_takes_the_colour_it_was_given_and_leaves_the_page_alone() {
        const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
        let added = "ملاحظة حمراء";
        let mut d = Document::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let (width, height) = d.page_size(0).unwrap();
        d.add_text_in_color(
            0,
            width * 0.7,
            height - 48.0,
            14.0,
            added,
            AMIRI,
            Some([1.0, 0.0, 0.0]),
        )
        .unwrap();
        let reopened = Document::open(d.save().unwrap(), None).unwrap();
        assert!(
            reopened.extract_text(0).unwrap().contains(added),
            "the coloured line must read back like any other"
        );
        // The red pixels are the added line's; the page's own text is dark.
        let page = d.render_page(0, 1.0).unwrap();
        let red = page
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| p[0] > 180 && p[1] < 90 && p[2] < 90)
            .count();
        assert!(red > 0, "the line must be drawn in red");
        assert!(
            red * 40 < page.width as usize * page.height as usize,
            "only the line may be red, not the page"
        );
    }

    /// Every face the interface offers has to survive shaping, subsetting and
    /// embedding — including the variable ones, which carry tables a subsetter
    /// can trip over. The panel may only offer what this proves.
    #[test]
    fn each_bundled_face_can_draw_and_be_read_back() {
        let added = "ملاحظة بخط مختلف";
        for face in [
            "Amiri-Regular.ttf",
            "Cairo-Variable.ttf",
            "Inter-Variable.ttf",
        ] {
            let font = std::fs::read(format!(
                "{}/../../../tests/fonts/{face}",
                env!("CARGO_MANIFEST_DIR")
            ))
            .unwrap();
            let mut d =
                Document::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
            let (width, height) = d.page_size(0).unwrap();
            let text = if face.starts_with("Inter") {
                "Added note"
            } else {
                added
            };
            d.add_text(0, width * 0.7, height - 48.0, 14.0, text, &font)
                .unwrap_or_else(|e| panic!("{face}: {e}"));
            assert!(
                d.extract_text(0).unwrap().contains(text),
                "{face}: text drawn with this face must be readable"
            );
        }
    }

    /// Regression, on the document where it was found: the World Bank Word
    /// export carries "Public Disclosure Authorized" up its margin, and every
    /// rotated run used to come back mirrored ("cilbuP…"). Found by the
    /// end-to-end suite, in the label of an edit box.
    #[test]
    fn the_rotated_margin_note_of_a_real_word_export_reads_forwards() {
        let bytes = std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/realworld/A_worldbank_malpass_g7_briefing_AR_word2016_pdftools.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let d = Document::open(bytes, None).unwrap();
        let text = d.extract_text(0).unwrap();
        assert!(
            text.contains("Public Disclosure Authorized"),
            "the margin note should read forwards, got:\n{text}"
        );
        assert!(!text.contains("cilbuP"), "no mirrored runs:\n{text}");
    }

    #[test]
    fn every_encrypted_corpus_variant_opens_with_its_password_and_reports_itself_encrypted() {
        for (name, password) in [
            ("variant-encrypted-rc4-40.pdf", "warraq"),
            ("variant-encrypted-rc4-128.pdf", "warraq"),
            ("variant-encrypted-aes128.pdf", "warraq"),
            ("variant-encrypted-aes256.pdf", "warraq"),
            ("variant-encrypted-aes256-owner-only.pdf", ""),
        ] {
            let d = Document::open(corpus(name), Some(password))
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            assert!(d.page_count() >= 1, "{name}");
            assert!(
                d.metadata().encrypted,
                "{name}: metadata must still say the file was encrypted"
            );
            let text = d.extract_text(0).unwrap();
            // the variants derive from two source documents: the invoice and the prose page
            assert!(
                text.contains("فاتورة") || text.contains("وراق"),
                "{name}: decrypted text looks wrong:\n{text}"
            );
            assert!(
                Document::open(corpus(name), Some("wrong-password")).is_err()
                    || password.is_empty(),
                "{name}: a wrong password must fail"
            );
        }
    }

    #[test]
    fn paragraphs_are_detected_and_one_can_be_reflowed_and_saved() {
        const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
        let mut d = Document::open(corpus("chrome-notonaskh-justified-3pages.pdf"), None).unwrap();
        let paras = d.paragraphs(0).unwrap();
        assert!(
            paras.len() >= 2,
            "expected a heading and body paragraphs, got {}",
            paras.len()
        );
        assert!(
            paras.iter().any(|p| p.lines.len() > 1),
            "at least one multi-line paragraph"
        );
        let target = paras.iter().position(|p| p.lines.len() > 1).unwrap();
        let (_, before_h) = (paras[target].bbox.2, paras[target].bbox.3);
        let new = "فقرة أعاد محرر وراق توزيعها بالكامل مع الحفاظ على عرض الإطار الأصلي وتشكيل الحروف العربية بشكل صحيح.";
        let r = d.replace_paragraph(0, target, new, AMIRI).unwrap();
        assert!(r.lines_drawn >= 1);
        let bytes = d.save().unwrap();
        // the saved file must reopen and the new text must come back in logical order
        let d2 = Document::open(bytes, None).unwrap();
        let text = d2.extract_text(0).unwrap();
        assert!(
            text.contains("محرر وراق"),
            "reflowed text missing from:\n{text}"
        );
        assert!(before_h > 0.0);
    }

    /// Regression: a shadda came back one letter late (`حررّها` for `حرّرها`)
    /// because marks were attached to a base by geometry alone. Found by editing
    /// a page through the WASM core in a browser and reading it back.
    #[test]
    fn text_we_write_comes_back_character_for_character_including_marks() {
        const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
        for wanted in [
            "فقرة حرّرها المتصفح عبر نواة وراق",
            "الْعِلْمُ نُورٌ وَالْجَهْلُ ظَلَامٌ",
            "محرّر وراق: إعادة توزيع الأسطر",
            // Amiri draws kha, and lam before kaf, with two glyphs; the second
            // has no text. These came back as ال�خير and للكن (found by Compare).
            "صباح الخير لكن الكثير يتركَّز هنا",
        ] {
            let mut d =
                Document::open(corpus("chrome-notonaskh-justified-3pages.pdf"), None).unwrap();
            d.replace_paragraph(0, 1, wanted, AMIRI).unwrap();
            let reopened = Document::open(d.save().unwrap(), None).unwrap();
            let extracted = reopened.extract_text(0).unwrap();
            let got = extracted
                .lines()
                .map(str::to_string)
                .find(|l| l.contains(wanted.split(' ').next().unwrap()))
                .unwrap_or_default();
            assert_eq!(got, wanted, "round trip changed the text");
        }
    }

    #[test]
    fn chrome_skia_file_with_presentation_form_tounicode_reads_logically() {
        let d = Document::open(corpus("chrome-cairo-mixed-invoice.pdf"), None).unwrap();
        let text = d.extract_text(0).unwrap();
        assert!(text.contains("فاتورة ضريبية مبسطة"), "{text}");
        assert!(text.contains("رقم الفاتورة: INV-2026-0042"), "{text}");
        let m = d.metadata();
        assert_eq!(m.pages, 1);
    }

    /// A page of one line of words, over `count` pictures as large as itself,
    /// each painted through a mask of its own.
    fn through_masks(count: usize) -> Document {
        let form = |dict: &str, content: &str| {
            format!(
                "<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] {dict} /Length {} >>\n\
                 stream\n{content}\nendstream",
                content.len()
            )
        };
        let (mut states, mut painted, mut masks) = (String::new(), String::new(), vec![]);
        for k in 0..count {
            states += &format!("/M{k} {} 0 R ", 7 + 2 * k);
            painted += &format!("q /M{k} gs 1 1 .9 rg 0 0 595 842 re f Q\n");
            masks.push(form(
                "/Group << /S /Transparency /CS /DeviceGray >>",
                "1 g 20 20 300 300 re f",
            ));
            masks.push(format!(
                "<< /Type /ExtGState /SMask << /S /Luminosity /G {} 0 R >> >>",
                6 + 2 * k
            ));
        }
        let content = format!("{painted}0 g BT /F1 12 Tf 72 700 Td (a few words) Tj ET");
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R \
                 /Resources << /Font << /F1 5 0 R >> /ExtGState << {states} >> >> >>"
            ),
            format!(
                "<< /Length {} >>\nstream\n{content}\nendstream",
                content.len()
            ),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];
        objects.extend(masks);
        file_of(&objects)
    }

    /// A file of these objects, each of their letters a byte.
    fn file_of(objects: &[String]) -> Document {
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut places = String::new();
        for (k, object) in objects.iter().enumerate() {
            places += &format!("{:010} 00000 n \n", out.len());
            out.extend(format!("{} 0 obj\n", k + 1).into_bytes());
            out.extend(object.chars().map(|c| u8::try_from(c).unwrap()));
            out.extend(b"\nendobj\n");
        }
        let xref = out.len();
        let size = objects.len() + 1;
        let end = format!(
            "xref\n0 {size}\n0000000000 65535 f \n{places}trailer\n\
             << /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        );
        out.extend(end.into_bytes());
        Document::open(out, None).unwrap()
    }

    /// A page of `count` pictures, `kind` being how wide they are and what of.
    fn photos_of(count: usize, kind: &str, data: &str) -> Document {
        let (mut names, mut painted) = (String::new(), String::new());
        for k in 0..count {
            names += &format!("/P{k} {} 0 R ", 4 + k);
            painted += &format!(
                "q 40 0 0 30 {} {} cm /P{k} Do Q\n",
                20 + k % 10 * 50,
                20 + k / 10 * 40
            );
        }
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            format!(
                "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595 842] \
                 /Resources << /XObject << {names} >> >> >>"
            ),
            format!(
                "<< /Type /Page /Parent 2 0 R /Contents {} 0 R >>",
                4 + count
            ),
        ];
        let photo = format!(
            "<< /Type /XObject /Subtype /Image {kind} /BitsPerComponent 8 \
             /Length {} >>\nstream\n{data}\nendstream",
            data.chars().count()
        );
        objects.extend(std::iter::repeat_n(photo, count));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{painted}\nendstream",
            painted.len()
        ));
        file_of(&objects)
    }

    /// An edit looks at the page round the words, which is drawn for that:
    /// two minutes for a page of fifteen hundred pictures through masks (L85).
    #[test]
    fn a_page_that_takes_long_to_draw_is_looked_at_smaller_or_not_at_all() {
        let scale = |count: usize| through_masks(count).scale_to_look(0).unwrap();
        assert_eq!(scale(0), Some(2.0));
        assert_eq!(scale(8), Some(2.0));
        assert_eq!(scale(50), Some(1.5));
        assert_eq!(scale(90), Some(1.0));
        assert_eq!(scale(1500), None);

        // Photos, which are unpacked whole however small the page is drawn.
        let scale = |photos: usize, points: usize| {
            let photo = format!("/Width {points} /Height 1000 /ColorSpace /DeviceGray");
            let doc = photos_of(photos, &photo, "");
            doc.scale_to_look(0).unwrap()
        };
        assert_eq!(scale(13, 12_000), Some(2.0));
        assert_eq!(scale(4, 48_000), Some(2.0));
        assert_eq!(scale(100, 48_000), None);

        // A plan scanned in grey, in tiles: a grey photo is unpacked in less
        // than half the time of one in colour. Four such plans, of 1,120 to
        // 2,232 million points, were not looked at (the judge, 2027-01-02).
        let scale = |tiles: usize, (width, height): (u16, u16), kind: u8, colours: u8| {
            let says = format!(
                "/Width {width} /Height {height} /ColorSpace /DeviceGray /Filter /DCTDecode"
            );
            // What it is, a comment before it and nothing after it.
            let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xFE, 0, 4, 1, 1, 0xFF, kind, 0, 11, 8];
            jpeg.extend([height.to_be_bytes(), width.to_be_bytes()].concat());
            jpeg.push(colours);
            let jpeg: String = jpeg.into_iter().map(char::from).collect();
            photos_of(tiles, &says, &jpeg).scale_to_look(0).unwrap()
        };
        for (tiles, size) in [
            (40, (5629, 4974)),
            (48, (5398, 5906)),
            (48, (5519, 5851)),
            (64, (4967, 7021)),
        ] {
            assert_eq!(scale(tiles, size, 0xC0, 1), Some(2.0), "{size:?}");
            // In colour, whatever the page says of it.
            assert_eq!(scale(tiles, size, 0xC0, 3), None, "{size:?}");
            // In grey, and finer with each round through it.
            assert_eq!(scale(tiles, size, 0xC2, 1), None, "{size:?}");
        }

        // Its words are put right all the same.
        let mut doc = through_masks(1500);
        assert!(doc.page_seen(0, true).unwrap().is_none());
        let args = r#"{"page":0,"para":0,"text":"few words"}"#;
        doc.call("text.replace", args, vec![]).unwrap();
        assert_eq!(doc.paragraphs(0).unwrap()[0].text, "few words");
        let room = doc.text_room(0, 0).unwrap();
        assert!(room.width > 0.0 && room.height > 0.0);
    }
}
