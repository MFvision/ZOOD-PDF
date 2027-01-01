//! A form's fields are often rows of underlined spaces, and what is filled in
//! is drawn on top of them. It was read letter by letter with the blanks
//! between, and a phone number from its other end, so that neither search nor
//! Redact found it (2027-01-01). Lines of underscores, dots or dashes did the
//! same ("__S_a__ra_"). `make_filled_blanks.cjs` makes both files.
use serde_json::{json, Value};
use warraq_core::Document;

const FILLED: [&str; 4] = [
    "Sara Al Ali",
    "Site engineer",
    "سارة محمد العلي",
    "0551234567",
];

fn form(name: &str) -> Document {
    let folder = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/search"
    );
    open(std::fs::read(format!("{folder}/{name}.pdf")).unwrap())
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
    assert_eq!(lines(&form("filled-blanks")), [one, one].concat());
}

/// What is left of the line shows on both sides of the words.
#[test]
fn what_is_written_on_a_ruled_line_reads_as_it_was_written() {
    let fields = [
        ("Name:", FILLED[0]),
        ("Job:", FILLED[1]),
        ("الاسم:", FILLED[2]),
        ("الجوال:", FILLED[3]),
    ];
    let read = lines(&form("filled-lines"));
    for (at, sign) in ['_', '.', '_', '-'].into_iter().enumerate() {
        let form = &read[at * 5..at * 5 + 5];
        for (line, (label, words)) in form.iter().zip(fields) {
            let plain = line.replace([sign, ' '], "");
            assert_eq!(plain, format!("{label}{words}").replace(' ', ""), "{line}");
            assert!(line.contains(words) && line.ends_with(sign), "{line}");
        }
        // Signs with nothing written on them are words like any other.
        assert_eq!(form[4], "Wait... a_b_c, 1.2.3 -- and ___ or ... alone");
    }
}

#[test]
fn what_is_written_over_blanks_is_found_and_redacted() {
    for (name, times) in [("filled-blanks", 2), ("filled-lines", 4)] {
        for words in FILLED {
            let mut doc = form(name);
            let before = lines(&doc).concat();
            let found = doc
                .call(
                    "redact.find",
                    &json!({ "query": words }).to_string(),
                    vec![],
                )
                .unwrap();
            let found: Value = serde_json::from_str(&found.json).unwrap();
            assert_eq!(found["total"], times, "{name}: {words}");
            let marks: Vec<Value> = found["matches"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
                .collect();
            let bytes = doc.save().unwrap();
            let args = json!({ "marks": marks }).to_string();
            let mut done =
                warraq_core::tools::call_static("redact.apply", &args, vec![bytes]).unwrap();
            let after = lines(&open(done.blobs.remove(0))).concat();
            // The words are gone, and of the rest only the line under them.
            let letters = |t: &str| t.replace(['_', '.', '-', ' '], "");
            let rest = letters(&before).replace(&letters(words), "");
            assert_eq!(letters(&after), rest, "{name}: {words}");
        }
    }
}
