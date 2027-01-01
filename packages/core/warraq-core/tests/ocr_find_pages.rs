//! `ocr.find_pages`: a scan is read for minutes while the person goes on
//! working. The pages it was read on are found again in the file as it is by
//! then, and one that shows something else is told apart (2026-12-31: a page
//! deleted meanwhile threw away the whole reading).
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

fn scans() -> Vec<u8> {
    let path = format!(
        "{}/../../../tests/fixtures/ocr/turned.pdf",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(path).unwrap()
}

/// The file after `op` in an open document, saved as an update.
fn after(op: &str, args: Value) -> Vec<u8> {
    let mut doc = Document::open(scans(), None).unwrap();
    doc.call(op, &args.to_string(), vec![]).unwrap();
    doc.save().unwrap()
}

fn find(now: Vec<u8>) -> Value {
    let reply = call_static("ocr.find_pages", "{}", vec![scans(), now]).unwrap();
    serde_json::from_str(&reply.json).unwrap()
}

#[test]
fn pages_are_found_after_others_were_deleted_or_moved() {
    assert_eq!(
        find(scans()),
        json!({ "found": [[0, 0], [1, 1], [2, 2]], "changed": [], "gone": [] })
    );
    assert_eq!(
        find(after("pages.delete", json!({ "pages": [0] }))),
        json!({ "found": [[1, 0], [2, 1]], "changed": [], "gone": [0] })
    );
    assert_eq!(
        find(after("pages.reorder", json!({ "order": [2, 0, 1] }))),
        json!({ "found": [[0, 1], [1, 2], [2, 0]], "changed": [], "gone": [] })
    );
}

#[test]
fn a_page_turned_cropped_or_redacted_is_changed_and_a_link_on_it_is_not() {
    let turned = find(after(
        "pages.rotate",
        json!({ "pages": [1], "quarterTurns": 1 }),
    ));
    assert_eq!(turned["changed"], json!([1]));
    assert_eq!(turned["found"], json!([[0, 0], [2, 2]]));
    let cropped = find(after(
        "pages.crop",
        json!({ "pages": [2], "margins": { "top": 20, "right": 20, "bottom": 20, "left": 20 } }),
    ));
    assert_eq!(cropped["changed"], json!([2]));
    let linked = find(after(
        "links.add",
        json!({ "page": 0, "rect": [50, 50, 80, 20], "to": { "uri": "https://zood.sa" } }),
    ));
    assert_eq!(linked["changed"], json!([]));
    // What was blacked out must never come back as words read before it was.
    let marks = json!({ "marks": [{ "page": 0, "rects": [{ "x": 100, "y": 100, "width": 300, "height": 90 }] }] });
    let redacted = call_static("redact.apply", &marks.to_string(), vec![scans()]).unwrap();
    let redacted = find(redacted.blobs[0].clone());
    let found = redacted["found"].as_array().unwrap();
    assert!(found.iter().all(|pair| pair[0] != 0), "{redacted}");
}
