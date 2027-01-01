//! PDFium backend (native). Rendering only; glyphs come from the hayro device so
//! that text behaves identically on every target.
use crate::{Bitmap, RenderDoc, RenderError};
use pdfium_render::prelude::*;
use std::sync::{Arc, OnceLock};
use warraq_text::PositionedGlyph;

static PDFIUM: OnceLock<Option<Pdfium>> = OnceLock::new();

fn pdfium() -> Option<&'static Pdfium> {
    PDFIUM
        .get_or_init(|| {
            let dir = std::env::var("PDFIUM_LIB_DIR").unwrap_or_else(|_| ".".into());
            Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(&dir))
                .or_else(|_| Pdfium::bind_to_system_library())
                .ok()
                .map(Pdfium::new)
        })
        .as_ref()
}

pub struct PdfiumDoc {
    /// The file, shared with the reader below and with whoever opened it.
    bytes: Arc<Vec<u8>>,
    password: Option<String>,
    /// Every page's size as PDFium gives it, `None` for one it cannot tell.
    /// Read once, as the file opens: PDFium was started on the whole file
    /// again for each page asked about, and the app asks about every page of
    /// a file it opens, and again after each page change. A 2,000-page file
    /// spent 11 seconds there each time (2026-12-31).
    sizes: Vec<Option<(f32, f32)>>,
    text: crate::hayro_backend::HayroDoc,
}

impl PdfiumDoc {
    pub fn open(
        bytes: impl Into<Arc<Vec<u8>>>,
        password: Option<&str>,
    ) -> Result<Self, RenderError> {
        let bytes = bytes.into();
        let p = pdfium().ok_or_else(|| {
            RenderError::Render("PDFium library not found (set PDFIUM_LIB_DIR)".into())
        })?;
        let loaded = p
            .load_pdf_from_byte_slice(&bytes, password)
            .map_err(|e| match e {
                PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => {
                    RenderError::Password
                }
                e => RenderError::Parse(format!("{e:?}")),
            })?;
        let pages = loaded.pages();
        let sizes = pages
            .as_range()
            .map(|index| {
                let size = pages.page_size(index).ok()?;
                Some((size.width().value, size.height().value))
            })
            .collect();
        drop(loaded);
        let text = crate::hayro_backend::HayroDoc::open(bytes.clone(), password)?;
        Ok(Self {
            bytes,
            password: password.map(String::from),
            sizes,
            text,
        })
    }
    fn doc(&self) -> Result<PdfDocument<'_>, RenderError> {
        pdfium()
            .unwrap()
            .load_pdf_from_byte_slice(&self.bytes, self.password.as_deref())
            .map_err(|e| RenderError::Parse(format!("{e:?}")))
    }
}

impl RenderDoc for PdfiumDoc {
    fn page_count(&self) -> usize {
        self.sizes.len()
    }
    fn page_size(&self, index: usize) -> Result<(f32, f32), RenderError> {
        self.sizes
            .get(index)
            .copied()
            .flatten()
            .ok_or(RenderError::Page(index))
    }
    fn render(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        let d = self.doc()?;
        let p = d
            .pages()
            .get(index as i32)
            .map_err(|_| RenderError::Page(index))?;
        // Refused before PDFium allocates anything (`MAX_PIXELS`).
        crate::bitmap_size(p.width().value, p.height().value, scale)?;
        let w = (p.width().value * scale).floor().max(1.0) as i32;
        let img = p
            .render_with_config(&PdfRenderConfig::new().set_target_width(w))
            .map_err(|e| RenderError::Render(format!("{e:?}")))?
            .as_image()
            .map_err(|e| RenderError::Render(format!("{e:?}")))?
            .to_rgba8();
        Ok(Bitmap {
            width: img.width(),
            height: img.height(),
            rgba: img.into_raw(),
        })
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

    /// The sizes read once as the file opens are the ones PDFium gives for
    /// each page opened by itself, which is how they were read before: turned
    /// pages, cropped ones and all. Needs the library (`PDFIUM_LIB_DIR`);
    /// the desktop's own test (`apps/desktop/src-tauri/tests/core_bridge.rs`)
    /// has it on every build.
    #[test]
    fn the_sizes_read_at_opening_are_each_page_s_own() {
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
                let own = (page.width().value, page.height().value);
                assert_eq!(doc.page_size(index).unwrap(), own, "{path:?} page {index}");
                pages += 1;
            }
        }
        assert!(pages > 0 || pdfium().is_none(), "no file was compared");
    }
}
