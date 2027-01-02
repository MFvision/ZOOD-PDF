//! Another engine's changes to a document, kept as an update of it.
//!
//! EmbedPDF saves through PDFium, which writes a document whole: the file's
//! own bytes — and any signature over them — are gone, whatever changed.
//! PDFium keeps every object's number when it does, so the objects it wrote
//! differently are the changes, and the ones it added are new: `rebase`
//! appends just those to the file's own bytes, an incremental update, the
//! way Warraq saves its own edits.
use std::collections::HashMap;

use lopdf::{Dictionary, Object, ObjectId};

use crate::hidden::collect_refs;
use crate::{PdfDocument, Result};

/// A stream of how the file is stored — an object stream, a cross-reference
/// stream — not of what it says.
fn storage_only(object: &Object) -> bool {
    matches!(
        object
            .as_stream()
            .ok()
            .and_then(|s| s.dict.get(b"Type").ok())
            .and_then(|t| t.as_name().ok()),
        Some(b"XRef" | b"ObjStm")
    )
}

/// The most a stream is decoded to, to compare it: past this, two streams
/// stored differently count as different (and the update keeps a copy).
const MAX_COMPARED: usize = 128 << 20;

/// A stream's bytes as they read: decoded, when it is stored encoded, up to
/// `limit`.
fn decoded(stream: &lopdf::Stream, limit: usize) -> Option<Vec<u8>> {
    if stream.dict.has(b"Filter") {
        stream.decompressed_content_with_limit(limit).ok()
    } else {
        Some(stream.content.clone())
    }
}

/// Whether two objects say the same thing. A stream is compared by its
/// dictionary, bar how it is stored, and its bytes — as stored when they
/// are stored alike, and decoded when not: PDFium compresses a stream it
/// finds uncompressed.
pub(crate) fn same(a: &Object, b: &Object) -> bool {
    let mut unbounded = usize::MAX;
    same_within(a, b, &mut unbounded)
}

/// `same`, decoding no more than `budget` bytes in all (what is decoded is
/// taken off it): a hostile file's streams can inflate without end, and a
/// signature check runs on every file that opens.
pub(crate) fn same_within(a: &Object, b: &Object, budget: &mut usize) -> bool {
    match (a, b) {
        (Object::Stream(x), Object::Stream(y)) => {
            let bare = |d: &Dictionary| {
                let mut d = d.clone();
                for key in [b"Length".as_slice(), b"Filter", b"DecodeParms", b"DL"] {
                    d.remove(key);
                }
                d
            };
            if bare(&x.dict) != bare(&y.dict) {
                return false;
            }
            let stored_alike = x.dict.get(b"Filter").ok() == y.dict.get(b"Filter").ok()
                && x.dict.get(b"DecodeParms").ok() == y.dict.get(b"DecodeParms").ok();
            if stored_alike && x.content == y.content {
                return true;
            }
            let limit = MAX_COMPARED.min(*budget);
            let Some(p) = decoded(x, limit) else {
                return false;
            };
            *budget = budget.saturating_sub(p.len());
            let Some(q) = decoded(y, limit.min(*budget)) else {
                return false;
            };
            *budget = budget.saturating_sub(q.len());
            p == q
        }
        _ => a == b,
    }
}

/// `same`, but blind to an annotation name (`/NM`) the other engine made
/// up: EmbedPDF gives every annotation that has none a fresh one when it
/// opens a file, and writes it back on save. Kept, that name alone was an
/// update after a signature on every save of a signed file — a signature
/// widget "modified" by nothing the person did. A name the file already had
/// and that was changed is still a change.
fn same_but_made_up_names(ours: &Object, theirs: &Object) -> bool {
    if same(ours, theirs) {
        return true;
    }
    match (ours, theirs) {
        (Object::Dictionary(x), Object::Dictionary(y)) if !x.has(b"NM") && y.has(b"NM") => {
            let mut y = y.clone();
            y.remove(b"NM");
            *x == y
        }
        _ => false,
    }
}

/// Whether all `theirs` adds to the mark `ours` is a picture the other engine
/// made up for it: PDFium gives a comment that holds none one as it draws it,
/// and marks the two. The small pages at the side draw every page, so a save
/// after any change held a picture for every such comment in the file, a change
/// after its signature too (2027-01-02). Every reader draws it without.
fn same_but_a_made_up_picture(ours: &Object, theirs: &Object) -> bool {
    let (Object::Dictionary(x), Object::Dictionary(y)) = (ours, theirs) else {
        return false;
    };
    if x.has(b"AP") || !y.has(b"AP") || !y.has(b"PDFIUM_HasGeneratedAP") {
        return false;
    }
    let mut y = y.clone();
    y.remove(b"AP");
    y.remove(b"PDFIUM_HasGeneratedAP");
    same_but_made_up_names(ours, &Object::Dictionary(y))
}

/// A form field the other engine named, with the name as every reader knows
/// it. EmbedPDF is made to write a name that is not plain ASCII as UTF-8 with
/// its mark (`packages/ui/vite/embedPatches.ts`), the only right way its
/// PDFium has; that is PDF 2.0, and older readers show it garbled, so the
/// file gets UTF-16. `None` when there is nothing to change: a name that was
/// in the file like that is the file's own.
fn name_for_every_reader(ours: Option<&Object>, theirs: &Object) -> Option<Object> {
    fn name(object: &Object) -> Option<&[u8]> {
        object.as_dict().ok()?.get(b"T").ok()?.as_str().ok()
    }
    let written = name(theirs)?;
    // A name set aside and given back (`forms/settle.rs`) is written the
    // other engine's way: said the file's way again, it is no change.
    let held = ours.and_then(|o| o.as_dict().ok()?.get(b"T").ok());
    if let Some(held) =
        held.filter(|h| Some(*h) != theirs.as_dict().ok().and_then(|d| d.get(b"T").ok()))
    {
        let same = held.as_str().is_ok_and(|h| {
            crate::document::decode_text_string(h) == crate::document::decode_text_string(written)
        });
        if same {
            let mut field = theirs.as_dict().ok()?.clone();
            field.set("T", held.clone());
            return Some(Object::Dictionary(field));
        }
    }
    if !written.starts_with(&[0xEF, 0xBB, 0xBF]) || ours.and_then(name) == Some(written) {
        return None;
    }
    let mut field = theirs.as_dict().ok()?.clone();
    let readable = crate::forms::fields::text_string(&crate::document::decode_text_string(written));
    // Said the way the file says it already, when it is the same name.
    let same = ours
        .and_then(|o| o.as_dict().ok()?.get(b"T").ok())
        .filter(|held| held.as_str().ok() == readable.as_str().ok());
    field.set("T", same.cloned().unwrap_or(readable));
    Some(Object::Dictionary(field))
}

/// The options of a drop-down or a list with what each stands for, as the
/// file had them (`[(S) (Small)]`). The other engine writes options that were
/// changed by their words alone, and the answer with them: the form then
/// answered "Small" where whoever reads it waits for "S" (2026-12-31). An
/// option whose words are not the file's stands for itself.
fn stored_values_back(ours: Option<&Object>, theirs: &Object) -> Option<Object> {
    let said = |object: &Object| {
        object
            .as_str()
            .ok()
            .map(crate::document::decode_text_string)
    };
    let had = ours?.as_dict().ok()?.get(b"Opt").ok()?.as_array().ok()?;
    let field = theirs.as_dict().ok()?;
    let written = field.get(b"Opt").ok()?.as_array().ok()?;
    let mut stored: HashMap<String, &Vec<Object>> = HashMap::new();
    for pair in had.iter().filter_map(|o| o.as_array().ok()) {
        if let Some(words) = pair.get(1).and_then(said) {
            stored.entry(words).or_insert(pair);
        }
    }
    let known = |object: &Object| said(object).and_then(|words| stored.get(&words).copied());
    if !written.iter().any(|option| known(option).is_some()) {
        return None;
    }
    let options: Vec<Object> = written
        .iter()
        .map(|option| {
            known(option).map_or_else(|| option.clone(), |pair| Object::Array(pair.clone()))
        })
        .collect();
    let answer = |object: &Object| known(object).and_then(|pair| pair.first().cloned());
    let mut field = field.clone();
    field.set("Opt", options);
    let value = match field.get(b"V") {
        Ok(Object::Array(several)) => Some(Object::Array(
            several
                .iter()
                .map(|v| answer(v).unwrap_or_else(|| v.clone()))
                .collect(),
        )),
        Ok(one) => answer(one),
        Err(_) => None,
    };
    if let Some(value) = value {
        field.set("V", value);
    }
    Some(Object::Dictionary(field))
}

impl PdfDocument {
    /// Whether `other` is protected the same way: neither is, or both are
    /// sealed with the same key.
    fn same_protection(&self, other: &PdfDocument) -> bool {
        match (&self.sealer, &other.sealer) {
            (None, None) => !self.was_encrypted && !other.was_encrypted,
            (Some(ours), Some(theirs)) => ours.same_key(theirs),
            _ => false,
        }
    }

    /// Gives a form the other engine wrote the list of fields every form has.
    ///
    /// Words typed on a page name their font in the form's `/DR`, so PDFium
    /// makes an `/AcroForm` for them in a file that has none, and leaves out
    /// `/Fields`, which is required (ISO 32000-1, table 218): strict readers
    /// and checkers call the file damaged (the break-tests of 2026-12-31). A
    /// form the file came with, and that nothing changed, is left as it is.
    fn complete_their_form(&mut self) {
        let root = self.doc.trailer.get(b"Root").and_then(Object::as_reference);
        let Ok(root) = root else { return };
        let held = self
            .doc
            .get_dictionary(root)
            .and_then(|catalog| catalog.get(b"AcroForm"));
        let owner = match held {
            Ok(Object::Dictionary(_)) => root,
            Ok(Object::Reference(id)) => *id,
            _ => return,
        };
        if !self.is_addition(owner) && !self.touched.contains(&owner.0) {
            return;
        }
        let Ok(mut form) = self.doc.get_dictionary_mut(owner) else {
            return;
        };
        if owner == root {
            let Ok(Object::Dictionary(inline)) = form.get_mut(b"AcroForm") else {
                return;
            };
            form = inline;
        }
        if !form.has(b"Fields") {
            form.set("Fields", Vec::<Object>::new());
        }
    }

    /// `rewritten` — this document as another engine wrote it whole — as an
    /// update of this file's own bytes: the objects it says differently, and
    /// the ones it adds. The file itself when nothing differs. `None` when
    /// it cannot be: it is protected differently (a password added, changed
    /// or taken off, which an update cannot do), or it does not open.
    pub fn rebase(
        &mut self,
        rewritten: Vec<u8>,
        password: Option<&str>,
    ) -> Result<Option<Vec<u8>>> {
        let Ok(mut theirs) = PdfDocument::open(rewritten, password) else {
            return Ok(None);
        };
        if !self.same_protection(&theirs) {
            return Ok(None);
        }
        // An object made here takes a number neither of the two has used.
        theirs.doc.max_id = theirs.doc.max_id.max(self.doc.max_id);
        theirs.settle_fields(Some(self));
        let mut added: HashMap<ObjectId, Object> = HashMap::new();
        let mut wanted: Vec<ObjectId> = Vec::new();
        for (id, object) in &theirs.doc.objects {
            if storage_only(object) {
                continue;
            }
            let ours = self.doc.objects.get(id);
            let renamed = name_for_every_reader(ours, object);
            let object = renamed.as_ref().unwrap_or(object);
            let restored = stored_values_back(ours, object);
            let object = restored.as_ref().unwrap_or(object);
            let Some(ours) = ours else {
                added.insert(*id, object.clone());
                continue;
            };
            if same_but_made_up_names(ours, object) || same_but_a_made_up_picture(ours, object) {
                continue;
            }
            collect_refs(object, &mut wanted, 0);
            self.doc.objects.insert(*id, object.clone());
            self.mark_touched(*id);
        }
        for key in [b"Root".as_slice(), b"Info"] {
            let held = theirs.doc.trailer.get(key);
            wanted.extend(held.ok().and_then(|held| held.as_reference().ok()));
        }
        // What is new, where something leads to it: a made-up picture that was
        // left out leaves its parts behind, and PDFium fonts nobody uses.
        while let Some(id) = wanted.pop() {
            let Some(object) = added.remove(&id) else {
                continue;
            };
            collect_refs(&object, &mut wanted, 0);
            self.doc.objects.insert(id, object);
            self.mark_touched(id);
        }
        // Their catalog and information are the document's from now on.
        for key in [b"Root".as_slice(), b"Info"] {
            if let Ok(value @ Object::Reference(_)) = theirs.doc.trailer.get(key) {
                self.doc.trailer.set(key, value.clone());
            }
        }
        self.doc.max_id = self.doc.max_id.max(theirs.doc.max_id);
        self.complete_their_form();
        self.save_incremental().map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    fn read(path: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../../../{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }
    const THREE: &str = "tests/corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf";
    const AES: &str = "tests/corpus/arabic/generated/variant-encrypted-aes256.pdf";
    const REWRITES: &str = "tests/fixtures/rewrites";

    fn squares(doc: &PdfDocument) -> usize {
        let page = doc.doc.get_dictionary(doc.page_id(0).unwrap()).unwrap();
        let annots = match page.get(b"Annots") {
            Ok(Object::Reference(id)) => {
                doc.doc.get_object(*id).unwrap().as_array().unwrap().clone()
            }
            Ok(Object::Array(a)) => a.clone(),
            _ => vec![],
        };
        // An annotation is referred to, or written in place (PDFium does).
        annots
            .iter()
            .filter_map(|a| match a {
                Object::Reference(id) => doc.doc.get_dictionary(*id).ok(),
                Object::Dictionary(d) => Some(d),
                _ => None,
            })
            .filter(|d| d.get(b"Subtype").and_then(|s| s.as_name()).ok() == Some(b"Square"))
            .count()
    }

    #[test]
    fn a_rewrite_that_changed_nothing_is_the_file_itself() {
        let original = read(THREE);
        let mut doc = PdfDocument::open(original.clone(), None).unwrap();
        let rewritten = read(&format!("{REWRITES}/three-unchanged.pdf"));
        assert_ne!(rewritten, original, "PDFium wrote it differently");
        assert_eq!(doc.rebase(rewritten, None).unwrap(), Some(original));
    }

    /// The form with fields of its own, changed as `change` does and written
    /// whole, as the page view writes it.
    fn own_fields_after(change: impl FnOnce(&mut lopdf::Document)) -> (Vec<u8>, Vec<u8>) {
        let original = read("tests/fixtures/forms/own-fields.pdf");
        let mut doc = lopdf::Document::load_mem(&original).unwrap();
        change(&mut doc);
        let mut rewritten = Vec::new();
        doc.save_to(&mut rewritten).unwrap();
        let saved = PdfDocument::open(original.clone(), None)
            .unwrap()
            .rebase(rewritten, None)
            .unwrap()
            .expect("rebased");
        (original, saved)
    }
    fn field_named<'a>(doc: &'a mut lopdf::Document, name: &str) -> &'a mut Dictionary {
        let has = |o: &Object| {
            o.as_dict().is_ok_and(|d| {
                d.get(b"T")
                    .and_then(Object::as_str)
                    .is_ok_and(|t| crate::document::decode_text_string(t) == name)
            })
        };
        let object = doc.objects.values_mut().find(|o| has(o)).unwrap();
        object.as_dict_mut().unwrap()
    }

    #[test]
    fn options_written_by_their_words_get_back_what_they_stand_for() {
        let (original, saved) = own_fields_after(|doc| {
            let size = field_named(doc, "Size");
            let words = ["Small", "Large", "Huge"].map(Object::string_literal);
            size.set("Opt", words.to_vec());
            size.set("V", Object::string_literal("Large"));
        });
        assert!(saved.starts_with(&original) && saved.len() > original.len());
        let mut back = lopdf::Document::load_mem(&saved).unwrap();
        let size = field_named(&mut back, "Size");
        assert_eq!(size.get(b"V").unwrap().as_str().unwrap(), b"L");
        let options = size.get(b"Opt").unwrap().as_array().unwrap();
        let first = |o: &Object| {
            o.as_array()
                .ok()
                .and_then(|p| p.first()?.as_str().ok().map(<[u8]>::to_vec))
        };
        let stored: Vec<_> = options.iter().map(first).collect();
        assert_eq!(stored, [Some(b"S".to_vec()), Some(b"L".to_vec()), None]);
    }

    #[test]
    fn a_field_set_aside_and_given_back_is_no_change() {
        let (original, saved) = own_fields_after(|doc| {
            // Its name written the other engine's way, and the mark it leaves.
            let field = field_named(doc, "القسم");
            let mut name = field.get(b"T").unwrap().clone();
            if let Object::String(_, format) = &mut name {
                *format = match format {
                    lopdf::StringFormat::Literal => lopdf::StringFormat::Hexadecimal,
                    lopdf::StringFormat::Hexadecimal => lopdf::StringFormat::Literal,
                };
            }
            field.set("T", name);
            field.set("ZoodField", Object::string_literal("back"));
        });
        assert_eq!(saved, original);
    }

    #[test]
    fn a_field_made_by_linking_takes_a_number_of_its_own() {
        let (original, saved) = own_fields_after(|doc| {
            let city = field_named(doc, "City");
            city.set("T", Object::string_literal("Town"));
            city.set("ZoodField", Object::string_literal("one"));
        });
        let before = PdfDocument::open(original, None).unwrap();
        let after = PdfDocument::open(saved, None).unwrap();
        let new: Vec<_> = after
            .doc
            .objects
            .keys()
            .filter(|id| !before.doc.objects.contains_key(id))
            .collect();
        assert!(
            !new.is_empty() && new.iter().all(|id| id.0 > before.doc.max_id),
            "{new:?}"
        );
    }

    #[test]
    fn an_annotation_added_elsewhere_becomes_an_update_of_the_file() {
        let original = read(THREE);
        let mut doc = PdfDocument::open(original.clone(), None).unwrap();
        let saved = doc
            .rebase(read(&format!("{REWRITES}/three-square.pdf")), None)
            .unwrap()
            .expect("rebased");
        assert!(
            saved.starts_with(&original),
            "the file's own bytes come first"
        );
        assert!(
            saved.len() - original.len() < 4_000,
            "only what changed is appended: {} bytes",
            saved.len() - original.len()
        );
        let back = PdfDocument::open(saved, None).unwrap();
        assert_eq!(back.page_count(), 3);
        assert_eq!(squares(&back), 1);
    }

    /// The three pages as another engine writes them after giving them `form`.
    fn with_form(form: Dictionary) -> Vec<u8> {
        let mut doc = lopdf::Document::load_mem(&read(THREE)).unwrap();
        let id = doc.add_object(form);
        doc.catalog_mut().unwrap().set("AcroForm", id);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    fn fields(bytes: Vec<u8>) -> Option<usize> {
        let doc = PdfDocument::open(bytes, None).unwrap().doc;
        let id = doc.catalog().unwrap().get(b"AcroForm").unwrap();
        let form = doc.get_dictionary(id.as_reference().unwrap()).unwrap();
        Some(form.get(b"Fields").ok()?.as_array().unwrap().len())
    }

    #[test]
    fn a_form_made_for_a_font_gets_its_list_of_fields() {
        let mut doc = PdfDocument::open(read(THREE), None).unwrap();
        let saved = doc
            .rebase(
                with_form(dictionary! { "DA" => Object::string_literal("/Helv 12 Tf") }),
                None,
            )
            .unwrap()
            .expect("rebased");
        assert_eq!(fields(saved), Some(0));
        // A list that is there is kept.
        let mut doc = PdfDocument::open(read(THREE), None).unwrap();
        let one = dictionary! { "Fields" => vec![Object::Reference((1, 0))] };
        let saved = doc.rebase(with_form(one), None).unwrap().expect("rebased");
        assert_eq!(fields(saved), Some(1));
    }

    #[test]
    fn a_name_written_as_utf8_is_saved_for_every_reader() {
        let utf8 = Object::string_literal("\u{FEFF}المدينة");
        let field = |name: Object| Object::Dictionary(dictionary! { "FT" => "Tx", "T" => name });
        let name = |object: &Object| object.as_dict().unwrap().get(b"T").unwrap().clone();
        let saved = name_for_every_reader(None, &field(utf8.clone())).expect("changed");
        let bytes = name(&saved).as_str().unwrap().to_vec();
        assert_eq!(bytes[..2], [0xFE, 0xFF], "UTF-16");
        assert_eq!(crate::document::decode_text_string(&bytes), "المدينة");
        // The same name, held another way: the field is not changed by it.
        let held = field(Object::String(bytes, lopdf::StringFormat::Literal));
        let again = name_for_every_reader(Some(&held), &field(utf8.clone())).unwrap();
        assert!(same(&held, &again));
        // The file's own, and names that need nothing.
        let own = field(utf8);
        assert_eq!(name_for_every_reader(Some(&own), &own), None);
        let plain = field(Object::string_literal("City"));
        assert_eq!(name_for_every_reader(None, &plain), None);
    }

    #[test]
    fn a_form_the_file_came_with_is_not_a_change() {
        let original = with_form(dictionary! { "NeedAppearances" => false });
        let mut doc = PdfDocument::open(original.clone(), None).unwrap();
        assert_eq!(doc.rebase(original.clone(), None).unwrap(), Some(original));
    }

    /// Drawn, a comment without a picture gets one from PDFium, and the file
    /// a font: neither is a change, and neither goes with a true one.
    #[test]
    fn a_picture_the_page_view_made_up_is_not_saved() {
        let write = |doc: &mut lopdf::Document| {
            let mut bytes = Vec::new();
            doc.save_to(&mut bytes).unwrap();
            bytes
        };
        let mut doc = lopdf::Document::load_mem(&read(THREE)).unwrap();
        let page = doc.get_pages()[&1];
        let rect: Vec<Object> = [10, 10, 90, 30].map(Object::Integer).to_vec();
        let mark = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Highlight", "Rect" => rect,
        });
        let page = doc.get_dictionary_mut(page).unwrap();
        page.set("Annots", vec![Object::Reference(mark)]);
        let original = write(&mut doc);

        let font = doc.add_object(dictionary! { "Type" => "Font" });
        let held =
            dictionary! { "Resources" => dictionary! { "Font" => dictionary! { "F" => font } } };
        let picture = doc.add_object(lopdf::Stream::new(held, b"0 0 9 9 re f".to_vec()));
        let drawn = doc.get_dictionary_mut(mark).unwrap();
        drawn.set("AP", dictionary! { "N" => picture });
        drawn.set("PDFIUM_HasGeneratedAP", true);
        let rebased = |bytes: Vec<u8>| {
            let mut doc = PdfDocument::open(original.clone(), None).unwrap();
            doc.rebase(bytes, None).unwrap().expect("rebased")
        };
        assert_eq!(rebased(write(&mut doc)), original);

        // Changed by the person, its picture goes with it, and that one's font.
        let mut changed = doc.clone();
        let mark_now = changed.get_dictionary_mut(mark).unwrap();
        mark_now.set("Contents", Object::string_literal("seen"));
        let saved = lopdf::Document::load_mem(&rebased(write(&mut changed))).unwrap();
        for id in [picture, font] {
            assert!(saved.objects.contains_key(&id));
        }
        // Another thing changed: this one's picture stays out.
        let info = doc.add_object(dictionary! { "Title" => Object::string_literal("New") });
        doc.trailer.set("Info", info);
        let saved = lopdf::Document::load_mem(&rebased(write(&mut doc))).unwrap();
        assert!(saved.objects.contains_key(&info));
        for id in [picture, font] {
            assert!(!saved.objects.contains_key(&id));
        }
        assert!(!saved.get_dictionary(mark).unwrap().has(b"AP"));
    }

    #[test]
    fn a_protected_file_stays_protected_under_its_own_bytes() {
        let original = read(AES);
        let mut doc = PdfDocument::open(original.clone(), Some("warraq")).unwrap();
        let saved = doc
            .rebase(
                read(&format!("{REWRITES}/aes256-square.pdf")),
                Some("warraq"),
            )
            .unwrap()
            .expect("rebased");
        assert!(saved.starts_with(&original));
        assert!(
            PdfDocument::open(saved.clone(), None).is_err(),
            "still protected"
        );
        assert_eq!(
            squares(&PdfDocument::open(saved, Some("warraq")).unwrap()),
            1
        );
    }

    #[test]
    fn a_name_made_up_for_an_annotation_is_not_a_change_but_a_changed_one_is() {
        let ours = Object::Dictionary(dictionary! { "Subtype" => "Widget", "FT" => "Sig" });
        let named = Object::Dictionary(dictionary! {
            "Subtype" => "Widget", "FT" => "Sig", "NM" => Object::string_literal("1ffdae9e"),
        });
        assert!(same_but_made_up_names(&ours, &named));
        assert!(!same(&ours, &named), "the verifier still sees it");
        let renamed = Object::Dictionary(dictionary! {
            "Subtype" => "Widget", "FT" => "Sig", "NM" => Object::string_literal("other"),
        });
        assert!(!same_but_made_up_names(&named, &renamed));
        let moved = Object::Dictionary(dictionary! {
            "Subtype" => "Widget", "FT" => "Tx", "NM" => Object::string_literal("1ffdae9e"),
        });
        assert!(!same_but_made_up_names(&ours, &moved));
    }

    #[test]
    fn a_rewrite_protected_differently_is_left_whole() {
        let mut doc = PdfDocument::open(read(AES), Some("warraq")).unwrap();
        assert_eq!(
            doc.rebase(
                read(&format!("{REWRITES}/aes256-unprotected.pdf")),
                Some("warraq")
            )
            .unwrap(),
            None,
            "a password taken off"
        );
        let mut plain = PdfDocument::open(read(THREE), None).unwrap();
        assert_eq!(
            plain
                .rebase(
                    read(&format!("{REWRITES}/aes256-square.pdf")),
                    Some("warraq")
                )
                .unwrap(),
            None,
            "a password put on"
        );
    }
}
