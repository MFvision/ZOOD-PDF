//! Document handle over `lopdf`. The original bytes are kept untouched.
use crate::crypt::{self, CryptError};
use crate::{mend, Error, Result};
use lopdf::{Document, LoadOptions, Object, ObjectId};
use std::sync::Arc;

pub struct PdfDocument {
    pub(crate) doc: Document,
    /// Shared with the rasterizer (`shared_bytes`), which reads the same file.
    original: Arc<Vec<u8>>,
    pub(crate) pages: Vec<ObjectId>,
    /// Highest object id present when the document was opened: everything above
    /// it was added by us and must go into an incremental update.
    base_max_id: u32,
    /// Objects that existed already and that we changed.
    pub(crate) touched: std::collections::BTreeSet<u32>,
    /// The file was damaged and its pages or objects were put right as it was
    /// read (`crate::mend`): the rasterizer is given them as they are here, so
    /// that it draws the pages the tools work on.
    pub(crate) mended: bool,
    /// Objects that are not where the file's index has them: an update says
    /// where they are, or a reader that trusts its index would lose them.
    pub(crate) lost: Vec<mend::Place>,
    pub(crate) was_encrypted: bool,
    /// How the file was protected, read from `/Encrypt` before it was removed;
    /// `None` for a plaintext file or a handler we do not implement.
    protection: Option<crypt::Description>,
    /// Writes updates to an encrypted file that stay encrypted; `None` for a
    /// plaintext file, or one only `lopdf`'s own handler could open.
    pub(crate) sealer: Option<crypt::Sealer>,
    /// The file numbered its objects past what PDF allows, so they were
    /// numbered again from 1 when it was read: the original's numbers no
    /// longer match, and it can only be saved as a full rewrite.
    pub(crate) renumbered: bool,
    /// What a change of a page let go of, while it may still be taken back
    /// (`page_before`).
    pub(crate) let_go: Option<Vec<(ObjectId, Object)>>,
}

/// The highest object number PDF allows (ISO 32000-1, Annex C). Every save
/// writes one cross-reference entry per number up to the highest, so a file
/// of five objects numbered from 2147483647 would take minutes and gigabytes
/// to save.
pub(crate) const MAX_OBJECT_NUMBER: u32 = 8_388_607;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Metadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub producer: Option<String>,
    pub creator: Option<String>,
    pub pages: usize,
    pub encrypted: bool,
}

/// The most a page's content (all its streams together) may decode to when
/// the engine reads or edits it: a hostile file can make a few kilobytes
/// inflate to gigabytes, which in WebAssembly ends the engine.
pub(crate) const MAX_PAGE_CONTENT: usize = 64 << 20;

/// The most any other stream (a form's appearance, a script, a picture's
/// pixels) may decode to; as the rasterizer's limit.
pub(crate) const MAX_STREAM: usize = 128 << 20;

/// A page's content, decoded within `MAX_PAGE_CONTENT`. Past it the page is
/// refused rather than cut short: an edit written back from a truncated
/// content would lose the rest of the page.
pub(crate) fn page_content_of(doc: &Document, page_id: ObjectId) -> Result<Vec<u8>> {
    doc.get_page_content_with_limit(page_id, MAX_PAGE_CONTENT)
        .map_err(|e| Error::Parse(format!("the page's content is too large to read: {e}")))
}

/// A stream, decoded within `MAX_STREAM`.
pub(crate) fn decoded(stream: &lopdf::Stream) -> lopdf::Result<Vec<u8>> {
    stream.decompressed_content_with_limit(MAX_STREAM)
}

/// PDFDocEncoding where it is not Latin-1 (ISO 32000-2, table D.2): from 0x18,
/// from 0x80, and the euro in the place of Latin-1's fixed space.
const PDF_DOC_ACCENTS: [char; 8] = ['˘', 'ˇ', 'ˆ', '˙', '˝', '˛', '˚', '˜'];
const PDF_DOC_SIGNS: [char; 31] = [
    '•', '†', '‡', '…', '—', '–', 'ƒ', '⁄', '‹', '›', '−', '‰', '„', '“', '”', '‘', '’', '‚', '™',
    'ﬁ', 'ﬂ', 'Ł', 'Œ', 'Š', 'Ÿ', 'Ž', 'ı', 'ł', 'œ', 'š', 'ž',
];

/// A byte of PDFDocEncoding as the letter it stands for.
pub(crate) fn pdf_doc_letter(byte: u8) -> char {
    let of = |signs: &[char], from: u8| {
        let at = byte.checked_sub(from).map(usize::from);
        at.and_then(|at| signs.get(at).copied())
    };
    match byte {
        0xA0 => '€',
        _ => of(&PDF_DOC_ACCENTS, 0x18)
            .or_else(|| of(&PDF_DOC_SIGNS, 0x80))
            .unwrap_or(byte as char),
    }
}

/// Decode a PDF text string (UTF-16BE with BOM, UTF-8 BOM, or PDFDocEncoding).
pub fn decode_text_string(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u: Vec<u16> = bytes[2..]
            .chunks(2)
            .map(|c| u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)]))
            .collect();
        String::from_utf16_lossy(&u)
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).into_owned()
    } else {
        bytes.iter().map(|b| pdf_doc_letter(*b)).collect()
    }
}

impl PdfDocument {
    pub fn open(bytes: impl Into<Arc<Vec<u8>>>, password: Option<&str>) -> Result<Self> {
        let bytes = bytes.into();
        let password = password.unwrap_or("");
        // lopdf 0.45 authenticates while it parses and keeps a single object of
        // any file it cannot open there and then, so encrypted files are loaded
        // with their ciphertext intact and decrypted by our own standard
        // security handler; lopdf's stays as the fallback. See `crate::crypt`.
        let crypt::Loaded {
            mut doc,
            mut mended,
            lost,
        } = crypt::load_mended(&bytes).map_err(|e| Error::Parse(e.to_string()))?;
        let encrypted = crypt::is_encrypted(&doc);
        // Read while /Encrypt is still there; it is dropped as we decrypt.
        let protection = if encrypted {
            crypt::describe(&bytes)
        } else {
            None
        };
        let mut sealer = None;
        if encrypted {
            match crypt::decrypt_document(&mut doc, password) {
                Ok(found) => {
                    sealer = Some(found);
                    mended |= mend::mend_members(&mut doc, false);
                }
                Err(CryptError::WrongPassword) => return Err(Error::Password),
                Err(e) => {
                    log::warn!("warraq-pdf: {e}; falling back to lopdf's security handler");
                    doc = Self::load_with_lopdf(&bytes, password)?;
                }
            }
            if mend::page_list(&mut doc).pages.is_empty() {
                doc = Self::load_with_lopdf(&bytes, password)?;
                sealer = None;
            }
        }
        mended |= mend::mend_references(&mut doc);
        // Numbered again only after decryption, whose keys are per number.
        let renumbered = doc.max_id > MAX_OBJECT_NUMBER;
        if renumbered {
            doc.renumber_objects();
        }
        let as_lopdf: Vec<ObjectId> = doc.page_iter().collect();
        // Before the pages, so that one written inside its parent counts as an
        // addition, and is saved together with the parent that now names it.
        let base_max_id = doc.max_id;
        let mend::PageList { pages, changed } = mend::page_list(&mut doc);
        mended |= mend::mend_pages(&mut doc, &pages);
        mended = !pages.is_empty() && (mended || pages != as_lopdf);
        Ok(Self {
            doc,
            original: bytes,
            pages,
            base_max_id,
            touched: changed
                .into_iter()
                .map(|id| id.0)
                .filter(|n| *n <= base_max_id)
                .collect(),
            mended,
            lost,
            was_encrypted: encrypted,
            protection,
            sealer,
            renumbered,
            let_go: None,
        })
    }

    /// A document assembled in memory, to be written as a new file (see
    /// `pages.rs`): no original bytes, and nothing recorded as changed.
    pub(crate) fn from_parts(doc: Document, pages: Vec<ObjectId>) -> Self {
        let base_max_id = doc.max_id;
        Self {
            doc,
            original: Arc::default(),
            pages,
            base_max_id,
            touched: Default::default(),
            mended: false,
            lost: Vec::new(),
            was_encrypted: false,
            protection: None,
            sealer: None,
            renumbered: false,
            let_go: None,
        }
    }

    /// Record that an object that already existed in the file was modified.
    pub fn mark_touched(&mut self, id: ObjectId) {
        if id.0 <= self.base_max_id {
            self.touched.insert(id.0);
        }
    }

    /// Whether `id` was added since the file was opened, rather than read from it.
    pub(crate) fn is_addition(&self, id: ObjectId) -> bool {
        id.0 > self.base_max_id
    }

    /// Ids that an incremental update must carry: everything we added plus
    /// everything we modified.
    pub fn dirty_ids(&self) -> std::collections::BTreeSet<u32> {
        let mut ids = self.touched.clone();
        ids.extend(
            self.doc
                .objects
                .keys()
                .map(|(n, _)| *n)
                .filter(|n| *n > self.base_max_id),
        );
        ids
    }

    /// `/Root`, `/Info` and `/ID` of the current trailer, rendered for a new trailer.
    pub(crate) fn trailer_refs(&self) -> String {
        let mut s = String::new();
        if let Ok(Object::Reference(id)) = self.doc.trailer.get(b"Root") {
            s.push_str(&format!(" /Root {} {} R", id.0, id.1));
        }
        if let Ok(Object::Reference(id)) = self.doc.trailer.get(b"Info") {
            s.push_str(&format!(" /Info {} {} R", id.0, id.1));
        }
        if let Ok(Object::Array(a)) = self.doc.trailer.get(b"ID") {
            let hex: Vec<String> = a
                .iter()
                .filter_map(|o| o.as_str().ok())
                .map(|b| {
                    format!(
                        "<{}>",
                        b.iter().map(|x| format!("{x:02X}")).collect::<String>()
                    )
                })
                .collect();
            if hex.len() == 2 {
                s.push_str(&format!(" /ID [{}]", hex.join(" ")));
            }
        }
        s
    }

    /// Read-only access to the underlying object model (diagnostics and tests).
    pub fn doc_ref(&self) -> &Document {
        &self.doc
    }

    /// The object model, to change directly — tests that play another
    /// program editing a signed file. Whatever existed and is changed must
    /// be passed to [`Self::mark_touched`] to be saved.
    pub fn doc_mut(&mut self) -> &mut Document {
        &mut self.doc
    }

    /// Last resort for a file our own handler cannot decrypt: let `lopdf`
    /// authenticate and decrypt while it loads.
    fn load_with_lopdf(bytes: &[u8], password: &str) -> Result<Document> {
        let doc = Document::load_mem_with_options(bytes, LoadOptions::with_password(password))
            .map_err(|_| Error::Password)?;
        if doc.get_pages().is_empty() {
            return Err(Error::Password);
        }
        Ok(doc)
    }

    /// True when the file we opened was encrypted, which stays true after the
    /// objects have been decrypted in memory (unlike `lopdf`'s own flag).
    pub fn was_encrypted(&self) -> bool {
        self.was_encrypted
    }

    /// How the file we opened was protected, or `None` when it was not.
    pub fn protection(&self) -> Option<&crypt::Description> {
        self.protection.as_ref()
    }

    /// The whole document written out encrypted with AES-256 (`protection`),
    /// whatever protection the file we opened had.
    ///
    /// Protection can only be written as a full rewrite: it covers every
    /// object in the file, and an update appended to the old bytes would leave
    /// those objects as they were. The objects in memory are left plaintext, so
    /// the open document goes on working; only the answer is encrypted.
    pub fn save_protected(&mut self, protection: &crypt::Protection) -> Result<Vec<u8>> {
        let mut copy = self.doc.clone();
        crypt::encrypt_document(&mut copy, protection).map_err(|e| Error::Edit(e.to_string()))?;
        let mut out = Vec::with_capacity(self.original.len() + 4096);
        copy.save_to(&mut out)
            .map_err(|e| Error::Io(e.to_string()))?;
        Ok(out)
    }

    pub fn original_bytes(&self) -> &[u8] {
        &self.original
    }

    /// The file as it was opened, to be read by someone else as well: the same
    /// bytes, not a copy of them.
    pub fn shared_bytes(&self) -> Arc<Vec<u8>> {
        Arc::clone(&self.original)
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    /// A page's content, decoded within `MAX_PAGE_CONTENT` (see `page_content_of`).
    pub(crate) fn page_content(&self, page_id: ObjectId) -> Result<Vec<u8>> {
        page_content_of(&self.doc, page_id)
    }

    pub fn page_id(&self, index: usize) -> Result<ObjectId> {
        self.pages.get(index).copied().ok_or(Error::Page(index))
    }

    pub(crate) fn inherited<'a>(
        &'a self,
        mut dict: &'a lopdf::Dictionary,
        key: &[u8],
    ) -> Option<&'a Object> {
        // Bounded: a hostile file can make its `/Parent` chain a loop.
        for _ in 0..64 {
            // A key given as `null` is a key not given (ISO 32000 §7.3.9).
            if let Some(v) = dict.get(key).ok().filter(|v| !v.is_null()) {
                return Some(v);
            }
            let parent = dict.get(b"Parent").ok()?.as_reference().ok()?;
            dict = self.doc.get_dictionary(parent).ok()?;
        }
        None
    }

    pub(crate) fn rect(&self, obj: Option<&Object>) -> Option<[f32; 4]> {
        let arr = match obj? {
            Object::Reference(id) => self.doc.get_object(*id).ok()?.as_array().ok()?.clone(),
            o => o.as_array().ok()?.clone(),
        };
        if arr.len() != 4 {
            return None;
        }
        let mut r = [0f32; 4];
        for (i, v) in arr.iter().enumerate() {
            r[i] = match v {
                Object::Integer(n) => *n as f32,
                Object::Real(f) => *f,
                _ => return None,
            };
        }
        Some([
            r[0].min(r[2]),
            r[1].min(r[3]),
            r[0].max(r[2]),
            r[1].max(r[3]),
        ])
    }

    /// Page size in points after /Rotate, from the CropBox intersected with the MediaBox.
    pub fn page_size(&self, index: usize) -> Result<(f32, f32)> {
        let id = self.page_id(index)?;
        let dict = self
            .doc
            .get_dictionary(id)
            .map_err(|e| Error::Parse(e.to_string()))?;
        let media = self
            .rect(self.inherited(dict, b"MediaBox"))
            .unwrap_or([0.0, 0.0, 612.0, 792.0]);
        let crop = self.rect(self.inherited(dict, b"CropBox")).unwrap_or(media);
        let x0 = crop[0].max(media[0]);
        let y0 = crop[1].max(media[1]);
        let x1 = crop[2].min(media[2]);
        let y1 = crop[3].min(media[3]);
        let (w, h) = ((x1 - x0).max(1.0), (y1 - y0).max(1.0));
        let rotate = match self.inherited(dict, b"Rotate") {
            Some(Object::Integer(r)) => ((*r % 360) + 360) % 360,
            _ => 0,
        };
        Ok(if rotate == 90 || rotate == 270 {
            (h, w)
        } else {
            (w, h)
        })
    }

    pub fn metadata(&self) -> Metadata {
        let mut m = Metadata {
            pages: self.page_count(),
            encrypted: self.was_encrypted,
            ..Default::default()
        };
        if let Ok(info) = self
            .doc
            .trailer
            .get(b"Info")
            .and_then(|o| o.as_reference())
            .and_then(|id| self.doc.get_dictionary(id))
        {
            let get = |k: &[u8]| {
                info.get(k)
                    .ok()
                    .and_then(|o| o.as_str().ok())
                    .map(decode_text_string)
            };
            m.title = get(b"Title");
            m.author = get(b"Author");
            m.producer = get(b"Producer");
            m.creator = get(b"Creator");
        }
        m
    }

    /// Full rewrite of the document (incremental updates come with the edit log in Phase 2).
    pub fn save_to_vec(&mut self) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(self.original.len() + 4096);
        // The file is written whole, with one cross-reference section: a
        // `/Prev` kept from the file as it was opened would point readers
        // at an offset that holds something else now.
        let stale: Vec<(&[u8], Object)> = [b"Prev".as_slice(), b"XRefStm"]
            .into_iter()
            .filter_map(|key| Some((key, self.doc.trailer.remove(key)?)))
            .collect();
        let written = self.doc.save_to(&mut out);
        // An update appended later still chains onto the original.
        for (key, value) in stale {
            self.doc.trailer.set(key, value);
        }
        written.map_err(|e| Error::Io(e.to_string()))?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Three objects numbered from 2147483647 (a cross-reference section that
    /// starts there): saving wrote one entry per number up to 2^31, minutes of
    /// work and gigabytes of output for a 300-byte file.
    fn numbered_past_the_limit() -> Vec<u8> {
        let first = 2_147_483_645u32;
        let bodies = [
            format!("<< /Type /Catalog /Pages {} 0 R >>", first + 1),
            format!("<< /Type /Pages /Kids [{} 0 R] /Count 1 >>", first + 2),
            format!(
                "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 595 842] >>",
                first + 1
            ),
        ];
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut offsets = vec![];
        for (i, body) in bodies.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(
                format!("{} 0 obj\n{body}\nendobj\n", first + i as u32).as_bytes(),
            );
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 1\n0000000000 65535 f \n{first} 3\n").as_bytes());
        for o in offsets {
            out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {first} 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                first + 3
            )
            .as_bytes(),
        );
        out
    }

    #[test]
    fn a_file_numbering_objects_past_the_limit_saves_quickly() {
        let mut doc = PdfDocument::open(numbered_past_the_limit(), None).unwrap();
        assert_eq!(doc.page_count(), 1);
        let started = std::time::Instant::now();
        let saved = doc.save_to_vec().unwrap();
        assert!(
            started.elapsed().as_secs() < 2,
            "took {:?}",
            started.elapsed()
        );
        assert!(saved.len() < 4096, "{} bytes", saved.len());
        assert_eq!(PdfDocument::open(saved, None).unwrap().page_count(), 1);
        // The original's numbers no longer match ours: no incremental update.
        assert!(doc.save_incremental().is_err());
    }
    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/generated/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn opens_pages_sizes_and_metadata_of_corpus_files() {
        let d = PdfDocument::open(corpus("chrome-notonaskh-justified-3pages.pdf"), None).unwrap();
        assert_eq!(d.page_count(), 3);
        let (w, h) = d.page_size(0).unwrap();
        assert!(
            (w - 595.0).abs() < 1.5 && (h - 842.0).abs() < 1.5,
            "A4 expected, got {w}x{h}"
        );
        assert_eq!(
            d.page_size(5).err().map(|e| e.to_string()),
            Some("E_PAGE: page index 5 out of range".into())
        );
        let m = PdfDocument::open(corpus("variant-arabic-metadata-outlines-annots.pdf"), None)
            .unwrap()
            .metadata();
        assert_eq!(m.title.as_deref(), Some("دليل وراق: النسخة التجريبية"));
        assert_eq!(m.author.as_deref(), Some("فريق وراق"));
    }

    #[test]
    fn encrypted_file_needs_the_password() {
        assert!(matches!(
            PdfDocument::open(corpus("variant-encrypted-aes256.pdf"), None),
            Err(Error::Password)
        ));
        let d = PdfDocument::open(corpus("variant-encrypted-aes256.pdf"), Some("warraq")).unwrap();
        assert_eq!(d.page_count(), 3);
    }

    /// Every revision and cipher of the standard security handler in the
    /// corpus: RC4 40-bit (R2), RC4 128-bit (R3), AES-128 with
    /// `/EncryptMetadata false` (R4) and AES-256 (R6), the last of them with an
    /// empty user password and its objects inside an object stream.
    #[test]
    fn every_encrypted_variant_opens_with_its_password() {
        let variants = [
            ("variant-encrypted-rc4-40.pdf", "warraq", 1),
            ("variant-encrypted-rc4-128.pdf", "warraq", 1),
            ("variant-encrypted-aes128.pdf", "warraq", 1),
            ("variant-encrypted-aes256-owner-only.pdf", "", 1),
            ("variant-encrypted-aes256.pdf", "warraq", 3),
        ];
        for (name, password, pages) in variants {
            let d = PdfDocument::open(corpus(name), Some(password)).unwrap_or_else(|e| {
                panic!("{name} did not open with its user password: {e}");
            });
            assert_eq!(d.page_count(), pages, "{name}");
            // The owner password opens every one of them as well.
            let d = PdfDocument::open(corpus(name), Some("warraq-owner"))
                .unwrap_or_else(|e| panic!("{name} did not open with the owner password: {e}"));
            assert_eq!(d.page_count(), pages, "{name} (owner password)");
            // The page tree is readable, i.e. the objects really were decrypted.
            let (w, h) = d.page_size(0).unwrap();
            assert!(w > 100.0 && h > 100.0, "{name}: page is {w}x{h}");

            // A full rewrite of a decrypted document is plaintext: it reopens
            // with no password at all.
            let mut d = d;
            let saved = d.save_to_vec().unwrap();
            let reopened = PdfDocument::open(saved, None)
                .unwrap_or_else(|e| panic!("{name} did not survive a rewrite: {e}"));
            assert_eq!(reopened.page_count(), pages, "{name} (rewritten)");
            assert!(!reopened.metadata().encrypted, "{name} (rewritten)");

            let wrong = PdfDocument::open(corpus(name), Some("not-the-password"));
            assert!(
                matches!(wrong, Err(Error::Password)),
                "{name}: a wrong password gave {:?}",
                wrong.err().map(|e| e.to_string())
            );
        }
        // No password at all is the same as an empty one: it opens only the
        // file whose user password is empty.
        assert!(PdfDocument::open(corpus("variant-encrypted-aes256-owner-only.pdf"), None).is_ok());
        assert!(matches!(
            PdfDocument::open(corpus("variant-encrypted-rc4-128.pdf"), None),
            Err(Error::Password)
        ));
    }

    #[test]
    fn perf_500_pages_opens_fast() {
        let t = std::time::Instant::now();
        let d = PdfDocument::open(corpus("perf-text-500-pages.pdf"), None).unwrap();
        assert_eq!(d.page_count(), 500);
        assert!(t.elapsed().as_millis() < 1000, "took {:?}", t.elapsed());
    }
}
