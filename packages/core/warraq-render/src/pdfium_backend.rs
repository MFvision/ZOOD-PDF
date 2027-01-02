//! PDFium paints (native, the computer app), and nothing more: whatever is
//! asked about a page, and every picture of it the engine itself looks at,
//! comes from the reader a browser has too, so that a file is read, searched,
//! edited and redacted the same way on every system.
use crate::{Bitmap, RenderDoc, RenderError};
use pdfium_render::prelude::*;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use warraq_text::PositionedGlyph;

static PDFIUM: OnceLock<Option<Pdfium>> = OnceLock::new();

/// PDFium draws one page at a time in the whole app, whatever document it is
/// of: it is not made for two threads. The binding has a lock of its own, but
/// around each single call, and it leaves it out of a good third of them
/// (filling the sheet, reading a page's box). The app asks from one thread
/// (`core_bridge.rs`), so this changes nothing there; it holds for whoever asks
/// from a second one tomorrow, and for the tests, which do (2027-01-01).
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// The library, in the folder `PDFIUM_LIB_DIR` names (the app sets it to its
/// own), and from nowhere else. It used to be looked for in the folder the app
/// was started in, and then by its name: a PDF opened by a double click starts
/// ZOOD in the PDF's folder, and a library lying beside it was run as ZOOD's
/// (2027-01-01). A folder that is not named in full is one of those.
fn library() -> Option<PathBuf> {
    let folder = PathBuf::from(std::env::var_os("PDFIUM_LIB_DIR")?);
    let library = Pdfium::pdfium_platform_library_name_at_path(&folder);
    (folder.is_absolute() && library.is_file()).then_some(library)
}

fn pdfium() -> Option<&'static Pdfium> {
    PDFIUM
        .get_or_init(|| Pdfium::bind_to_library(library()?).ok().map(Pdfium::new))
        .as_ref()
}

pub struct PdfiumDoc {
    /// The file, shared with the reader below and with whoever opened it.
    bytes: Arc<Vec<u8>>,
    password: Option<String>,
    /// Reads the file, and paints what PDFium cannot.
    text: crate::hayro_backend::HayroDoc,
}

impl PdfiumDoc {
    pub fn open(
        bytes: impl Into<Arc<Vec<u8>>>,
        password: Option<&str>,
    ) -> Result<Self, RenderError> {
        let bytes = bytes.into();
        if pdfium().is_none() {
            return Err(RenderError::Render(
                "PDFium library not found (set PDFIUM_LIB_DIR)".into(),
            ));
        }
        Ok(Self {
            text: crate::hayro_backend::HayroDoc::open(bytes.clone(), password)?,
            bytes,
            password: password.map(String::from),
        })
    }
    fn doc(&self) -> Result<PdfDocument<'_>, RenderError> {
        pdfium()
            .unwrap()
            .load_pdf_from_byte_slice(&self.bytes, self.password.as_deref())
            .map_err(|e| RenderError::Parse(format!("{e:?}")))
    }

    /// The page as PDFium paints it. An error where it has another page there
    /// than the reader has: in a damaged file the two can count differently,
    /// and words would be looked for on the picture of another page.
    fn paint(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        let (width, height) = self.text.page_size(index)?;
        // Refused before PDFium allocates anything (`MAX_PIXELS`).
        let (across, down) = crate::bitmap_size(width, height, scale)?;
        // Held until the document is closed again. A panic while drawing
        // leaves nothing of ours half done: the next page is drawn.
        let _alone = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|broken| broken.into_inner());
        let d = self.doc()?;
        if d.pages().len() as usize != self.text.page_count() {
            return Err(RenderError::Page(index));
        }
        let p = d
            .pages()
            .get(index as i32)
            .map_err(|_| RenderError::Page(index))?;
        let (w, h) = (p.width().value, p.height().value);
        if (w - width).abs() > 1.0 || (h - height).abs() > 1.0 {
            return Err(RenderError::Page(index));
        }
        // Both sides, or the page is a row shorter than the same one drawn by
        // the reader, whose boxes are laid on it below.
        let (across, down) = (across.max(1), down.max(1));
        let size = PdfRenderConfig::new().set_target_size(across as i32, down as i32);
        let img = p
            .render_with_config(&size)
            .map_err(|e| RenderError::Render(format!("{e:?}")))?
            .as_image()
            .map_err(|e| RenderError::Render(format!("{e:?}")))?
            .to_rgba8();
        let mut page = Bitmap {
            width: img.width(),
            height: img.height(),
            rgba: img.into_raw(),
        };
        let boxes = crate::fields::left_to_us(&self.text.pdf, index);
        if !boxes.is_empty() {
            let ours = self.text.render(index, scale)?;
            crate::fields::lay(&mut page, &ours, &boxes, scale);
        }
        Ok(page)
    }
}

impl RenderDoc for PdfiumDoc {
    fn page_count(&self) -> usize {
        self.text.page_count()
    }
    fn page_size(&self, index: usize) -> Result<(f32, f32), RenderError> {
        self.text.page_size(index)
    }
    fn render(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        self.paint(index, scale)
            .or_else(|_| self.text.render(index, scale))
    }
    fn look(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        self.text.look(index, scale)
    }
    fn glyphs(&self, index: usize) -> Result<Vec<PositionedGlyph>, RenderError> {
        self.text.glyphs(index)
    }
    fn marked_glyphs(
        &self,
        index: usize,
    ) -> Result<(Vec<PositionedGlyph>, crate::MarkedGlyphs), RenderError> {
        self.text.marked_glyphs(index)
    }
    fn drawing(&self, index: usize) -> Result<crate::Drawing, RenderError> {
        self.text.drawing(index)
    }
    fn inked_glyphs(&self, index: usize) -> Result<crate::InkedGlyphs, RenderError> {
        self.text.inked_glyphs(index)
    }
    fn looks(&self, index: usize) -> Result<crate::Looks, RenderError> {
        self.text.looks(index)
    }
    fn work(&self, index: usize) -> Result<crate::Work, RenderError> {
        self.text.work(index)
    }
    fn content(&self, index: usize) -> Option<&[u8]> {
        self.text.content(index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PDFium draws; what a page says, what its words are set in, what they
    /// paint and its content are read by the one reader, as in a browser. The
    /// last three were not passed on, and the computer app was told nothing
    /// was there: Edit and Word lost bold, colour and size, and a mark to
    /// redact was not fitted to its word (2027-01-01). Needs the library.
    #[test]
    fn a_page_is_read_the_same_with_either_engine_drawing_it() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/");
        for name in [
            "corpus/arabic/generated/chrome-notosansarabic-form-layout.pdf",
            "corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf",
            "fixtures/redact/gradient-titles.pdf",
        ] {
            let bytes = std::fs::read(format!("{dir}{name}")).unwrap();
            let Ok(doc) = PdfiumDoc::open(bytes.clone(), None) else {
                continue;
            };
            let reader = crate::hayro_backend::HayroDoc::open(bytes, None).unwrap();
            let (looks, inked) = (doc.looks(0).unwrap(), doc.inked_glyphs(0).unwrap());
            assert!(!looks.glyphs.is_empty(), "{name}");
            assert_eq!(looks, reader.looks(0).unwrap(), "{name}");
            assert!(!inked.2.is_empty(), "{name}");
            assert_eq!(inked, reader.inked_glyphs(0).unwrap(), "{name}");
            assert!(doc.content(0).is_some(), "{name}");
            assert_eq!(doc.content(0), reader.content(0), "{name}");
            assert_eq!(
                doc.marked_glyphs(0).unwrap(),
                reader.marked_glyphs(0).unwrap(),
                "{name}"
            );
            assert_eq!(
                doc.drawing(0).unwrap(),
                reader.drawing(0).unwrap(),
                "{name}"
            );
        }
    }

    /// PDFium has each page as large as the reader says it is, so it is the
    /// one that paints: turned pages, cropped ones and all. Needs the library
    /// (`PDFIUM_LIB_DIR`); the desktop's own test
    /// (`apps/desktop/src-tauri/tests/core_bridge.rs`) has it on every build.
    #[test]
    fn pdfium_paints_every_page_of_the_corpus() {
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../tests/corpus/arabic/generated"
        );
        let mut pages = 0;
        for file in std::fs::read_dir(dir).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|e| e != "pdf") {
                continue;
            }
            let Ok(doc) = PdfiumDoc::open(std::fs::read(&path).unwrap(), None) else {
                continue;
            };
            let loaded = doc.doc().unwrap();
            assert_eq!(doc.page_count(), loaded.pages().len() as usize, "{path:?}");
            for (index, page) in loaded.pages().iter().enumerate() {
                let (w, h) = doc.page_size(index).unwrap();
                let same =
                    (page.width().value - w).abs() < 0.01 && (page.height().value - h).abs() < 0.01;
                assert!(same, "{path:?} page {index}");
                pages += 1;
            }
            assert!(doc.paint(0, 0.2).is_ok(), "{path:?}");
        }
        assert!(pages > 0 || pdfium().is_none(), "no file was compared");
    }
}
