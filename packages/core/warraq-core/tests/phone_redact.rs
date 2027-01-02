//! Redact as the iPhone asks for it (`RedactModel.swift`): boxes laid on the
//! pages, `redact.apply` on the file, its answer opened in the file's place,
//! marked up afterwards and saved. What was under the mark is then looked for
//! in the saved file the hard way, in every object and every stream of it.
//!
//! `tests/fixtures/redact/hidden-words` has a page for each place where a word
//! was found to stay behind its box (`warraq-pdf/src/redaction/leak_tests.rs`
//! makes them): "Secret" is under the mark and "Kept" is clear of it. The
//! app's own test walks the same pages (`RedactLeftoversTests.swift`).
use std::path::{Path, PathBuf};

use lopdf::Object;
use warraq_core::{call_static, Document};

fn fixtures(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tests/fixtures")
        .join(name)
}

/// Everything the file says: each string, name and stream of it, the streams
/// unpacked, words in two bytes a letter as well.
fn says(bytes: &[u8]) -> String {
    fn add(object: &Object, out: &mut String) {
        let mut text = |bytes: &[u8]| {
            out.push_str(&String::from_utf8_lossy(bytes));
            out.push('\n');
            let (pairs, _) = bytes.as_chunks::<2>();
            let two: Vec<u16> = pairs.iter().map(|pair| u16::from_be_bytes(*pair)).collect();
            out.push_str(&String::from_utf16_lossy(&two));
            out.push('\n');
        };
        match object {
            Object::String(s, _) => text(s),
            Object::Name(n) => text(n),
            Object::Array(items) => items.iter().for_each(|item| add(item, out)),
            Object::Dictionary(d) => d.iter().for_each(|(key, value)| {
                out.push_str(&String::from_utf8_lossy(key));
                out.push('\n');
                add(value, out);
            }),
            Object::Stream(s) => {
                let plain = s.decompressed_content().unwrap_or(s.content.clone());
                out.push_str(&String::from_utf8_lossy(&plain));
                out.push('\n');
                s.dict.iter().for_each(|(_, value)| add(value, out));
            }
            _ => {}
        }
    }
    let mut out = String::from_utf8_lossy(bytes).into_owned();
    let doc = lopdf::Document::load_mem(bytes).expect("the file opens");
    for object in doc.objects.values() {
        add(object, &mut out);
    }
    out
}

/// The mark the iPhone sends for the box round "Secret".
const MARK: &str =
    r##"{"marks":[{"page":0,"rects":[{"x":56,"y":72,"width":68,"height":30}]}],"fill":"#000000"}"##;

/// Known, and made up: a mask that the page sets as well as a form, and that
/// draws by the names of whichever set it. The word is drawn nowhere after the
/// redaction, and its drawing stays in the file, because the page might still
/// name it. No program is known to write such a file (`leak_tests.rs`).
const STAYS: [&str; 1] = ["a_mask_that_draws_by_others_names_is_looked_at_for_each-9"];

#[test]
fn nothing_of_a_word_stays_in_the_file_the_phone_saves() {
    let mut pages: Vec<_> = std::fs::read_dir(fixtures("redact/hidden-words"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "pdf"))
        .collect();
    pages.sort();
    assert_eq!(pages.len(), 27);
    let mut left = Vec::new();
    for path in pages {
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let bytes = std::fs::read(&path).unwrap();
        assert!(says(&bytes).contains("Secret"), "{name} has the word");
        let reply = call_static("redact.apply", MARK, vec![bytes]).unwrap();
        let cut = reply.blobs.into_iter().next().unwrap();
        // The phone opens it in the file's place, and the person goes on.
        let mut doc = Document::open(cut.clone(), None).unwrap();
        doc.call("pages.rotate", r#"{"pages":[0],"quarterTurns":1}"#, vec![])
            .unwrap();
        let saved = doc.save().unwrap();
        assert!(saved.starts_with(&cut), "{name}: an update of the cut file");
        let text = says(&saved);
        assert!(text.contains("Kept"), "{name} keeps the rest");
        if text.contains("Secret") {
            left.push(name);
        }
    }
    assert_eq!(left, STAYS, "the word is still in these");
}
