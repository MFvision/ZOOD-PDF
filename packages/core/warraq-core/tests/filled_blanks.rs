//! A form's fields are often rows of underlined spaces, and what is filled in
//! is drawn on top of them. It was read letter by letter with the blanks
//! between, and a phone number from its other end, so that neither search nor
//! Redact found it (2027-01-01). `make_filled_blanks.cjs` makes the page.
use serde_json::{json, Value};
use warraq_core::Document;

const FILLED: [&str; 4] = [
    "Sara Al Ali",
    "Site engineer",
    "سارة محمد العلي",
    "0551234567",
];

fn form() -> Document {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/search/filled-blanks.pdf"
    );
    open(std::fs::read(path).unwrap())
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

/// Every line of the form, its blanks as one space.
fn lines(doc: &Document) -> Vec<String> {
    let pages = 0..doc.page_count();
    let lines = pages.flat_map(|page| doc.text_lines(page).unwrap());
    lines
        .map(|l| l.text.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect()
}

#[test]
fn what_is_written_over_blanks_reads_as_it_was_written() {
    let one = [
        "Name: Sara Al Ali",
        "Job: Site engineer",
        "الاسم: سارة محمد العلي",
        "الجوال: 0551234567",
        "Blanks with nothing on them",
    ];
    assert_eq!(lines(&form()), [one, one].concat());
}

#[test]
fn what_is_written_over_blanks_is_found_and_redacted() {
    for words in FILLED {
        let mut doc = form();
        let found = doc
            .call(
                "redact.find",
                &json!({ "query": words }).to_string(),
                vec![],
            )
            .unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        assert_eq!(found["total"], 2, "{words}");
        let matches = found["matches"].as_array().unwrap();
        let marks: Vec<Value> = matches
            .iter()
            .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
            .collect();
        let bytes = doc.save().unwrap();
        let args = json!({ "marks": marks }).to_string();
        let mut done = warraq_core::tools::call_static("redact.apply", &args, vec![bytes]).unwrap();
        let after = lines(&open(done.blobs.remove(0)));
        let mut kept = lines(&form());
        for line in &mut kept {
            *line = line.replace(&format!(" {words}"), "");
        }
        assert_eq!(after, kept, "{words}");
    }
}
