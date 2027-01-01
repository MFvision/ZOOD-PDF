//! A page reads the same whichever way it is turned, and its words are where
//! they are drawn. `/Rotate` changes nothing of what is on the page, so the
//! page upright says what the turned one must answer (2027-01-01: on a page
//! turned by a quarter, letters standing for an `/ActualText` were placed as
//! if the line were level. Words were cut in two and not found, and Find and
//! redact marked up to 14 points beside the word).
use serde_json::{json, Value};
use std::collections::BTreeSet;
use warraq_core::{call_static, Document};

/// Pages whose letters carry `/ActualText`, a letter or a word at a time.
const PAGES: [&str; 6] = [
    "chrome-notonaskh-justified-3pages.pdf",
    "chrome-cairo-mixed-invoice.pdf",
    "chrome-variablefont-type3-notonaskh-justified.pdf",
    "chrome-notosansarabic-form-layout.pdf",
    "chrome-amiri-tashkeel-ligatures.pdf",
    "acroform-pdflib-arabic-fields.pdf",
];

fn corpus(name: &str) -> Vec<u8> {
    let path = format!(
        "{}/../../../tests/corpus/arabic/generated/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// `file` with its first page turned by `quarters`, saved and opened again.
fn turned(file: &[u8], quarters: i32) -> Document {
    let mut doc = Document::open(file.to_vec(), None).unwrap();
    if quarters != 0 {
        doc.call(
            "pages.rotate",
            &json!({ "pages": [0], "quarterTurns": quarters }).to_string(),
            vec![],
        )
        .unwrap();
    }
    Document::open(doc.save().unwrap(), None).unwrap()
}

/// The page's lines, in no order: which comes first is the page's turn's.
fn lines(doc: &Document) -> Vec<String> {
    let text = doc.extract_text(0).unwrap();
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    lines.sort();
    lines
}

fn ask(doc: &mut Document, op: &str, word: &str) -> Value {
    let reply = doc
        .call(
            op,
            &json!({ "query": word, "pages": [0] }).to_string(),
            vec![],
        )
        .unwrap();
    serde_json::from_str(&reply.json).unwrap()
}

/// The boxes of every match on the first page, left, top, right, bottom.
fn boxes(found: &Value) -> Vec<[f64; 4]> {
    found["matches"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["page"] == 0)
        .flat_map(|m| m["rects"].as_array().unwrap())
        .map(|r| {
            let n = |key: &str| r[key].as_f64().unwrap();
            [n("x"), n("y"), n("x") + n("width"), n("y") + n("height")]
        })
        .collect()
}

fn apart(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0, f64::max)
}

#[test]
fn a_turned_page_reads_as_it_does_upright() {
    let mut wrong = vec![];
    for name in PAGES {
        let file = corpus(name);
        let upright = lines(&turned(&file, 0));
        for quarters in 1..4 {
            let read = lines(&turned(&file, quarters));
            for line in upright.iter().filter(|l| !read.contains(l)) {
                wrong.push(format!("{name} turned {quarters}: no line «{line}»"));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_word_on_a_turned_page_is_marked_where_it_is_drawn() {
    let mut wrong = vec![];
    for name in PAGES {
        let file = corpus(name);
        let mut upright = turned(&file, 0);
        let text = upright.extract_text(0).unwrap();
        let words: BTreeSet<&str> = text
            .split_whitespace()
            .filter(|w| w.chars().count() >= 3)
            .collect();
        // Every search reads the page again: nine words of it are enough.
        let apart_by = words.len().div_ceil(9).max(1);
        let words: Vec<&str> = words.into_iter().step_by(apart_by).collect();
        let want: Vec<Vec<[f64; 4]>> = words
            .iter()
            .map(|word| boxes(&ask(&mut upright, "redact.find", word)))
            .collect();
        for quarters in 1..4 {
            let mut page = turned(&file, quarters);
            for (k, (word, want)) in words.iter().zip(&want).enumerate() {
                // The Find panel places its hits by the same reading.
                for op in ["redact.find", "view.search"]
                    .iter()
                    .take(1 + (k == 0) as usize)
                {
                    let got = boxes(&ask(&mut page, op, word));
                    let lost = want
                        .iter()
                        .filter(|w| !got.iter().any(|g| apart(w, g) < 1.0))
                        .count();
                    if lost > 0 || want.len() != got.len() {
                        wrong.push(format!(
                            "{name} turned {quarters}, {op} «{word}»: {lost} of {} elsewhere, {} found",
                            want.len(),
                            got.len()
                        ));
                    }
                }
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// What it is for: the word found is the word taken out, and only that one.
#[test]
fn redacting_a_word_on_a_turned_page_takes_out_that_word() {
    let file = corpus("chrome-variablefont-type3-notonaskh-justified.pdf");
    let without = |quarters: i32, word: &str| -> Vec<String> {
        let mut doc = turned(&file, quarters);
        let found = ask(&mut doc, "redact.find", word);
        let marks: Vec<Value> = found["matches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
            .collect();
        assert!(!marks.is_empty(), "«{word}» not found, turned {quarters}");
        let reply = call_static(
            "redact.apply",
            &json!({ "marks": marks }).to_string(),
            vec![doc.save().unwrap()],
        )
        .unwrap();
        lines(&Document::open(reply.blobs[0].clone(), None).unwrap())
    };
    let text = turned(&file, 0).extract_text(0).unwrap();
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|w| w.chars().count() >= 5 && w.chars().all(char::is_alphabetic))
        .take(3)
        .collect();
    assert_eq!(words.len(), 3);
    let mut wrong = vec![];
    for word in words {
        let want = without(0, word);
        for quarters in 1..4 {
            let got = without(quarters, word);
            for line in want.iter().filter(|l| !got.contains(l)) {
                wrong.push(format!("«{word}» turned {quarters}: not left «{line}»"));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
