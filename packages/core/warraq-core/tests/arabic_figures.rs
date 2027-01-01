//! Numbers in the digits of Arabic. Groups of them, and groups joined by
//! hyphens, are drawn from the right, each group from the left (UAX #9): a
//! telephone number was read from its last group, so Find, and Find and redact,
//! passed over it (2027-01-01).

use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;
use warraq_core::{call_static, Document};

const FIXTURES: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../tests/fixtures/arabic-figures/"
);

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{FIXTURES}{name}")).unwrap()
}

fn open(name: &str) -> Document {
    Document::open(fixture(name), None).unwrap()
}

/// Without vowels, which are no part of this.
fn plain(text: &str) -> String {
    let vowel = |c: &char| ('\u{064B}'..='\u{065F}').contains(c);
    text.nfkc().filter(|c| !vowel(c)).collect()
}

fn typed() -> Vec<String> {
    let lines: Vec<(String, String)> =
        serde_json::from_slice(&fixture("arabic-figures.json")).unwrap();
    assert_eq!(lines.len(), 38);
    lines.iter().map(|(_, line)| plain(line)).collect()
}

fn read(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap();
    lines.iter().map(|line| plain(&line.text)).collect()
}

#[test]
fn numbers_in_arabic_digits_are_read_as_they_were_typed() {
    let (typed, doc) = (typed(), open("arabic-figures.pdf"));
    let mut wrong = vec![];
    for page in 0..3 {
        let lines = read(&doc, page);
        assert_eq!(lines.len(), typed.len());
        wrong.extend(
            typed
                .iter()
                .zip(lines)
                .filter(|(typed, read)| *typed != read)
                .map(|(t, r)| format!("page {page}: {t} => {r}")),
        );
    }
    assert!(wrong.is_empty(), "{} {wrong:#?}", wrong.len());
}

#[test]
fn and_so_they_are_alone_on_a_page() {
    let doc = open("alone.pdf");
    let wrong: Vec<String> = (typed().iter().enumerate())
        .map(|(page, typed)| (typed.clone(), read(&doc, page).join(" ")))
        .filter(|(typed, read)| typed != read)
        .map(|(typed, read)| format!("{typed} => {read}"))
        .collect();
    assert!(wrong.is_empty(), "{} {wrong:#?}", wrong.len());
}

#[test]
fn a_telephone_number_in_arabic_digits_is_found_and_redacted() {
    for (file, number) in [
        ("arabic-figures.pdf", "٠١١-٢٢٢-٣٣٤٤"),
        ("from-word.pdf", "٠١١-٢٢٢-٣٣٤٤"),
        ("from-word.pdf", "٠٥٥ ٥٥٥ ١٢٣٤"),
        ("from-word.pdf", "٤٤ ٢٠٠٠ ٠٠٠١ ٢٣٤٥"),
    ] {
        let bytes = fixture(file);
        let mut doc = open(file);
        assert!(!doc.search(number).is_empty(), "{file}: {number}");
        let asked = json!({ "query": number }).to_string();
        let found = doc.call("redact.find", &asked, vec![]).unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        let marks: Vec<Value> = (found["matches"].as_array().unwrap().iter())
            .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
            .collect();
        let marks = json!({ "marks": marks }).to_string();
        let out = call_static("redact.apply", &marks, vec![bytes]).unwrap();
        let after = Document::open(out.blobs[0].clone(), None).unwrap();
        // No group of it is left where the number stood, whichever way it is read.
        let (group, left) = (
            number.split(['-', ' ']).next_back().unwrap(),
            read(&after, 0),
        );
        let before = read(&open(file), 0)
            .iter()
            .filter(|l| l.contains(group))
            .count();
        let after = left.iter().filter(|l| l.contains(group)).count();
        assert!(before > 0 && after < before, "{file}: {number}, {left:#?}");
    }
}

/// The layer under a scan is written as its numbers stand on the page where
/// this reader tells, and is read back as it was given. But for a number of the
/// length of a telephone's that ends in a group with a ٠ before it: seen, it is
/// one that begins there.
#[test]
fn numbers_on_a_scan_are_read_back_as_they_were_given() {
    let root = env!("CARGO_MANIFEST_DIR");
    let file = |name: &str| std::fs::read(format!("{root}/../../../tests/{name}")).unwrap();
    let font = file("fonts/Amiri-Regular.ttf");
    let scan = file("corpus/arabic/generated/scan-arial-200dpi-bilevel.pdf");
    let mut wrong = vec![];
    for number in [
        "٥-٧",
        "٧-٥",
        "٠١١-٢٢٢-٣٣٤٤",
        "٠٥٠-١٢٣٤٥٦٧",
        "٦٧٨-٠٥٠",
        "٦٠٨-٠١٠١-٦٧٥١٩",
        "٠١-٠٢-٢٠٢٧",
        "٢٠٢٧-٠٢-٠١",
        "٢٠٢٦-٢٠٢٧",
        "٠١١-٠٢٢",
        "١٢/٣/٢٠٢٧",
        "٢٥٪",
        "+٩٦٦٥٠",
        "050-1234567",
    ] {
        for beside in [None, Some("الهاتف")] {
            let mut words = vec![json!({ "text": number, "bbox": [200.0, 100.0, 290.0, 120.0] })];
            words.extend(
                beside.map(|word| json!({ "text": word, "bbox": [300.0, 100.0, 350.0, 120.0] })),
            );
            words.reverse();
            let args = json!({ "pages": [{ "index": 0, "words": words }] }).to_string();
            let out = call_static(
                "ocr.add_text_layer",
                &args,
                vec![scan.clone(), font.clone()],
            );
            let doc = Document::open(out.unwrap().blobs[0].clone(), None).unwrap();
            let want = beside.map_or(number.to_string(), |word| format!("{word} {number}"));
            let read = read(&doc, 0).join(" ");
            if read != want {
                wrong.push(format!("{want} => {read}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}
