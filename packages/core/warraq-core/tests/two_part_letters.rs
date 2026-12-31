//! A file can store ؤ, ئ, أ, إ and آ as the bare letter and a hamza or madda
//! after it. The page looks the same, so every search finds the same.
use serde_json::{json, Value};
use warraq_core::Document;

fn open() -> Document {
    let path = format!(
        "{}/../../../tests/fixtures/search/two-part-letters.pdf",
        env!("CARGO_MANIFEST_DIR")
    );
    Document::open(std::fs::read(path).unwrap(), None).unwrap()
}

/// Each word, and how many times the page shows it.
const WORDS: [(&str, u64); 9] = [
    ("شؤون", 2),
    ("رئيس", 2),
    ("شاطئ", 2),
    ("مبادئ", 1),
    ("المسؤول", 1),
    ("أحمد", 1),
    ("إدارة", 1),
    ("آخر", 1),
    // a word without a hamza stays another word
    ("سوال", 1),
];

fn found(op: &str) -> Vec<(String, u64)> {
    let mut doc = open();
    WORDS
        .iter()
        .map(|(word, _)| {
            let reply = doc
                .call(op, &json!({ "query": word }).to_string(), vec![])
                .unwrap();
            let answer: Value = serde_json::from_str(&reply.json).unwrap();
            (word.to_string(), answer["total"].as_u64().unwrap())
        })
        .collect()
}

fn expected() -> Vec<(String, u64)> {
    WORDS.iter().map(|(w, n)| (w.to_string(), *n)).collect()
}

#[test]
fn the_find_panel_finds_them() {
    assert_eq!(found("view.search"), expected());
}

#[test]
fn redact_by_word_finds_them() {
    assert_eq!(found("redact.find"), expected());
}

#[test]
fn a_word_typed_in_two_parts_is_found_too() {
    let mut doc = open();
    for (typed, count) in [
        ("شو\u{0654}ون", 2),
        ("شاطى\u{0654}", 2),
        ("ا\u{0654}حمد", 1),
    ] {
        for op in ["view.search", "redact.find"] {
            let reply = doc
                .call(op, &json!({ "query": typed }).to_string(), vec![])
                .unwrap();
            let answer: Value = serde_json::from_str(&reply.json).unwrap();
            assert_eq!(answer["total"], count, "{op} {typed:?}");
        }
    }
}

fn call(op: &str, args: Value, blobs: Vec<Vec<u8>>) -> Value {
    let reply = warraq_core::call_static(op, &args.to_string(), blobs).expect("an answer");
    serde_json::from_str(&reply.json).unwrap()
}

/// What each word finds in a library of one document, by its key.
fn in_a_library(add: Value, blobs: Vec<Vec<u8>>, words: &[&str]) -> Vec<(String, u64)> {
    let handle = call("library.open", json!({}), vec![])["handle"].clone();
    let mut args = json!({ "handle": handle, "key": "one", "modified": 1, "now": 2 });
    for (key, value) in add.as_object().unwrap() {
        args[key] = value.clone();
    }
    assert_eq!(call("library.add", args, blobs)["added"], true);
    let found = words
        .iter()
        .map(|word| {
            let answer = call(
                "library.search",
                json!({ "handle": handle, "query": word, "limit": 200 }),
                vec![],
            );
            (word.to_string(), answer["total"].as_u64().unwrap().min(1))
        })
        .collect();
    call("library.close", json!({ "handle": handle }), vec![]);
    found
}

#[test]
fn the_library_finds_them_in_a_pdf() {
    let path = format!(
        "{}/../../../tests/fixtures/search/two-part-letters.pdf",
        env!("CARGO_MANIFEST_DIR")
    );
    let words: Vec<&str> = WORDS.iter().map(|(w, _)| *w).collect();
    let every: Vec<(String, u64)> = words.iter().map(|w| (w.to_string(), 1)).collect();
    let add = json!({ "name": "two.pdf", "kind": "pdf" });
    assert_eq!(
        in_a_library(add, vec![std::fs::read(path).unwrap()], &words),
        every
    );
}

/// A Word file's text reaches the index as the file stores it.
#[test]
fn the_library_finds_them_in_text_handed_to_it() {
    let text = "شو\u{0654}ون الموظفين\nري\u{0654}يس القسم\nا\u{0654}حمد وا\u{0655}دارة";
    let add = json!({ "name": "two.docx", "kind": "word", "text": [{ "page": 0, "text": text }] });
    let words = ["شؤون", "رئيس", "أحمد", "شو\u{0654}ون"];
    let every: Vec<(String, u64)> = words.iter().map(|w| (w.to_string(), 1)).collect();
    assert_eq!(in_a_library(add, vec![], &words), every);
}
