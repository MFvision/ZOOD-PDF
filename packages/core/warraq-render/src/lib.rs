//! Rasterization behind one trait, plus a glyph device for text extraction.
//!
//! Backends: `hayro` (pure Rust, default, compiles to wasm32) and `pdfium`
//! (feature `pdfium`, native; the reference rasterizer per ADR-0003).
pub mod hayro_backend;
mod looks;
mod work;
pub use looks::{GlyphLook, LookLine, Looks};
pub use work::Work;
#[cfg(feature = "pdfium")]
mod fields;
#[cfg(feature = "pdfium")]
pub mod pdfium_backend;

use std::sync::Arc;
use warraq_text::PositionedGlyph;

#[derive(Debug, thiserror::Error)]
pub enum RenderError {
    #[error("E_PARSE: {0}")]
    Parse(String),
    #[error("E_PASSWORD: the document is encrypted; password missing or wrong")]
    Password,
    #[error("E_PAGE: page index {0} out of range")]
    Page(usize),
    #[error("E_RENDER: {0}")]
    Render(String),
}

/// RGBA8 bitmap, row-major, alpha premultiplied over an opaque white background.
#[derive(Debug, Clone)]
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// The most pixels a page is ever drawn with: 64 million, 256 MB of RGBA —
/// an A4 page at 8×, the largest scale the core draws at, is half of it.
///
/// A page's size is read from the file, so without a limit a `/MediaBox` of a
/// million points asks for gigabytes the moment the page is drawn (a trap that
/// aborts the WebAssembly core, and the home screen draws page 1 of every file
/// opened). Past it the render is refused before anything is allocated; the
/// app draws a large page at a smaller scale instead.
pub const MAX_PIXELS: u64 = 64_000_000;

/// The pixels a page of `width` × `height` points is drawn with at `scale`,
/// as both backends size it, or `E_RENDER` past [`MAX_PIXELS`] or past the
/// 65 535 pixels a side hayro can address.
pub fn bitmap_size(width: f32, height: f32, scale: f32) -> Result<(u32, u32), RenderError> {
    let side = |points: f32| {
        let pixels = (f64::from(points) * f64::from(scale)).floor();
        (pixels.is_finite() && (0.0..=f64::from(u16::MAX)).contains(&pixels))
            .then_some(pixels as u64)
    };
    match (side(width), side(height)) {
        (Some(w), Some(h)) if w * h <= MAX_PIXELS => Ok((w as u32, h as u32)),
        _ => Err(RenderError::Render(format!(
            "a page of {width} × {height} pt is too large to draw at {scale}×"
        ))),
    }
}

/// How many of the sequences round a glyph are kept, the outermost first: a
/// made-up page of a hundred thousand of them, one inside the other, each
/// with a letter in it, is five thousand million places to keep.
pub const MAX_NESTED: usize = 64;

/// The marked-content sequences glyphs were drawn in (`BMC`/`BDC` … `EMC`):
/// each sequence's tag, in the order they began, and for each glyph the
/// sequences it is inside, outermost first (the middle ones left out when
/// there are more than a page ever has). The sequences' properties —
/// `/ActualText` among them — are the document's to read (`warraq-pdf`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MarkedGlyphs {
    pub tags: Vec<Vec<u8>>,
    pub inside: Vec<Vec<u32>>,
    /// How many of the glyphs the page's own content drew: the rest come
    /// after them, from its annotations' appearances (a filled form field's
    /// value among them), which are not the page's text to edit.
    pub page_glyphs: usize,
    /// The operator that drew each glyph: its place in `shows`.
    pub drawn_by: Vec<u32>,
    /// Whether each glyph is drawn so that nobody sees it: invisible, as a
    /// scan's text is, or in no strength at all.
    pub unseen: Vec<bool>,
    /// The operators that show text, in the order they are met, those that
    /// draw nothing too: where the pen stands as each begins, in page space.
    pub shows: Vec<(f32, f32)>,
    /// The text object (`BT` … `ET`) each of those is in, counted from 1.
    pub objects: Vec<u32>,
    /// How many of those are the page's own content's.
    pub page_shows: usize,
    /// Where the pen stood for each glyph, in page space. That is not always
    /// the glyph's own place: a letter's dots that are drawn by themselves are
    /// placed by their ink, to be read with the letter they are over.
    pub pens: Vec<(f32, f32)>,
}

/// A straight line the page draws along one axis — a stroke, or a filled
/// rectangle thin enough to be one — in page space (y down, points, as shown).
/// Forms are drawn with these: boxes, table cells, lines to write on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rule {
    pub horizontal: bool,
    /// y of a horizontal rule, x of a vertical one.
    pub at: f32,
    /// Where it starts and ends along its axis; `from <= to`.
    pub from: f32,
    pub to: f32,
}

/// What a page draws that is not text: its lines (`Rule`), and the boxes of
/// its pictures — a box drawn around a picture is a frame, not a field.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Drawing {
    pub rules: Vec<Rule>,
    /// `[x0, top, x1, bottom]`, page space; the first `MAX_PICTURES` of them.
    pub pictures: Vec<[f32; 4]>,
    /// The boxes of what it fills through a mask, as `pictures`. Chrome draws
    /// a word's soft shadow so: a picture in all but name.
    pub masked: Vec<[f32; 4]>,
    /// Where the letters one can see stand, the first `MAX_LETTERS` of them:
    /// not a scan's invisible text layer, nor text under a picture.
    pub letters: Vec<(f32, f32)>,
}

/// No page yields more rules than this: past it the page is a drawing (a map,
/// a chart), not a form, and its rules are not read at all.
pub const MAX_RULES: usize = 4000;

/// Pictures of one page that are kept at most. A scan handed over in strips of
/// a few rows each has some hundreds.
pub const MAX_PICTURES: usize = 1000;

/// Letters whose places a `Drawing` keeps at most: some ten pages' worth of
/// print, and only to tell a page of text from a scan.
pub const MAX_LETTERS: usize = 20_000;

/// A page's glyphs, the marked content they stand in, and what each paints.
pub type InkedGlyphs = (Vec<PositionedGlyph>, MarkedGlyphs, Vec<Option<[f32; 4]>>);

/// What an engine that draws pages answers. Each says all of it: one that
/// answered "nothing known" by leaving a question out took bold, colour and
/// size from Edit and Word in the computer app, and in no browser.
pub trait RenderDoc {
    fn page_count(&self) -> usize;
    /// Page size in points after rotation.
    fn page_size(&self, index: usize) -> Result<(f32, f32), RenderError>;
    /// The page as it is shown, for a person.
    fn render(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError>;
    /// The page drawn for the engine to look at: what is round some words,
    /// what a picture under them shows, where a scanned form has its blanks.
    /// The engine that reads the page draws it, whatever paints it for a
    /// person, or the answer would depend on the system: painted by PDFium, a
    /// scan had other blanks on a computer than in a browser.
    fn look(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError>;
    /// Positioned glyphs of a page in content order (page space, y down, points).
    fn glyphs(&self, index: usize) -> Result<Vec<PositionedGlyph>, RenderError>;
    /// `glyphs`, with the marked-content sequences each was drawn in.
    fn marked_glyphs(
        &self,
        index: usize,
    ) -> Result<(Vec<PositionedGlyph>, MarkedGlyphs), RenderError>;
    /// The page's content as it was read to be drawn, white space between
    /// its streams; `None` when there is none, or it is not known.
    fn content(&self, index: usize) -> Option<&[u8]>;
    /// The page's own axis-aligned lines, visible ones only (annotations
    /// excluded; none when there are more than `MAX_RULES`), and its pictures.
    fn drawing(&self, index: usize) -> Result<Drawing, RenderError>;
    /// `marked_glyphs`, and the box round what each of them paints, in page
    /// space: `[x0, top, x1, bottom]`. `None` for one that paints nothing, a
    /// space or a letter of a scan's invisible text; no boxes at all where the
    /// backend cannot say.
    fn inked_glyphs(&self, index: usize) -> Result<InkedGlyphs, RenderError>;
    /// What each glyph of the page is set in; none where the backend cannot say.
    fn looks(&self, index: usize) -> Result<Looks, RenderError>;
    /// How much work the page is to draw.
    fn work(&self, index: usize) -> Result<Work, RenderError>;
}

/// `bytes` are shared, not copied: a 268 MB file was held once by the object
/// model and once or twice more by the rasterizers.
pub fn open(
    bytes: impl Into<Arc<Vec<u8>>>,
    password: Option<&str>,
) -> Result<Box<dyn RenderDoc>, RenderError> {
    let bytes = bytes.into();
    #[cfg(feature = "pdfium")]
    {
        if let Ok(d) = pdfium_backend::PdfiumDoc::open(bytes.clone(), password) {
            return Ok(Box::new(d));
        }
    }
    Ok(Box::new(hayro_backend::HayroDoc::open(bytes, password)?))
}
