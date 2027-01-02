//! Signs people type (a tick, a box, the riyal's own sign of 2025) in every
//! face the app writes words with, and by every way it writes them: drawn as
//! the sign, never as a font's empty box, and read back as typed. Text put on
//! a page, edited text and page marks are written in one face, which has to
//! have the sign itself (`scripts/fonts/add-signs.py`; 2026-12-31).
use lopdf::content::Content;
use lopdf::Object;
use serde_json::json;
use warraq_core::{call_static, Document};

const FACES: [&str; 3] = ["Amiri-Regular", "Cairo-Variable", "Inter-Variable"];
const WORDS: &str = "Total \u{20C1} 500 \u{2713} Yes \u{2610} No \u{2605} \u{2192} done";

fn repo(path: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../../{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

/// Whether anything the file draws in a font of two-byte codes is glyph 0, the empty box.
fn has_empty_box(pdf: &[u8]) -> bool {
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let is_box = |o: &Object| matches!(o, Object::String(s, lopdf::StringFormat::Hexadecimal) if s.len() % 2 == 0 && s.chunks(2).any(|c| c == [0, 0]));
    doc.objects.values().any(|object| {
        let Ok(stream) = object.as_stream() else {
            return false;
        };
        let bytes = stream
            .decompressed_content()
            .unwrap_or_else(|_| stream.content.clone());
        if !bytes.windows(3).any(|w| w == b" Tf") {
            return false;
        }
        Content::decode(&bytes).is_ok_and(|content| {
            content
                .operations
                .iter()
                .any(|op| match op.operator.as_str() {
                    "Tj" => op.operands.iter().any(is_box),
                    "TJ" => op.operands[0]
                        .as_array()
                        .is_ok_and(|a| a.iter().any(is_box)),
                    _ => false,
                })
        })
    })
}

#[test]
fn a_typed_sign_is_drawn_as_itself_wherever_it_is_put() {
    let page = repo("tests/corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf");
    assert!(!has_empty_box(&page));
    for face in FACES {
        let font = repo(&format!("packages/ui/public/fonts/{face}.ttf"));
        let mut added = Document::open(page.clone(), None).unwrap();
        let args = json!({ "page": 0, "x": 90, "y": 20, "size": 12, "text": WORDS });
        added
            .call("text.add", &args.to_string(), vec![font.clone()])
            .unwrap();
        let mut edited = Document::open(page.clone(), None).unwrap();
        edited.replace_paragraph(1, 0, WORDS, &font).unwrap();
        let mark = json!({ "kind": "header", "slots": ["", WORDS, ""], "size": 12 });
        let marked = call_static(
            "marks.add",
            &json!({ "mark": mark, "fontBlob": 1 }).to_string(),
            vec![page.clone(), font.clone()],
        )
        .unwrap();
        for (how, on, pdf) in [
            ("added", 0, added.save().unwrap()),
            ("edited", 1, edited.save().unwrap()),
            ("a header", 0, marked.blobs[0].clone()),
        ] {
            assert!(
                !has_empty_box(&pdf),
                "{face}, {how}: {WORDS:?} has an empty box"
            );
            let doc = Document::open(pdf, None).unwrap();
            let mut lines = doc.text_lines(on).unwrap();
            lines.extend(doc.mark_lines(on).unwrap());
            assert!(
                lines.iter().any(|l| l.text.contains(WORDS)),
                "{face}, {how}: {WORDS:?} is not read back"
            );
        }
    }
}

/// The iPhone app and the other tests take their faces from `tests/fonts`.
#[test]
fn the_faces_are_the_same_file_in_both_places() {
    for face in FACES {
        let (shipped, copy) = (
            repo(&format!("packages/ui/public/fonts/{face}.ttf")),
            repo(&format!("tests/fonts/{face}.ttf")),
        );
        assert!(shipped == copy, "{face}: run scripts/fonts/add-signs.py");
    }
}
