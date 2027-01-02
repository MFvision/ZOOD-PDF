//! Edit text and lines that their writer ended, with no bullet before them:
//! sentences one under another, and verses (row L143).
//!
//! Each of them about as long as the next, they were taken for one paragraph:
//! one word corrected, and words moved up from one line to another.
//! `tests/fixtures/edit/separate-lines.pdf` has such lines, and two paragraphs
//! that are none.
use serde_json::json;
use warraq_core::Document;

const AMIRI: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Amiri-Regular.ttf");
const INTER: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Inter-Variable.ttf");
const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/edit");

fn open() -> Document {
    let bytes = std::fs::read(format!("{FOLDER}/separate-lines.pdf")).unwrap();
    Document::open(bytes, None).unwrap()
}

/// What was typed on each page, and whether each text of it is a line.
fn typed() -> Vec<(bool, Vec<String>)> {
    let text = std::fs::read_to_string(format!("{FOLDER}/separate-lines.txt")).unwrap();
    let typed: Vec<(bool, Vec<String>)> = (text.lines())
        .map(|page| {
            let (what, texts) = page.split_once('\t').unwrap();
            let texts = texts.split('\t').map(str::to_string);
            (what == "lines", texts.collect())
        })
        .collect();
    assert_eq!(typed.len(), 11);
    typed
}

#[test]
fn lines_that_were_ended_are_lines_and_a_paragraph_runs_on() {
    let doc = open();
    for (page, (_, texts)) in typed().iter().enumerate() {
        let read = doc.paragraphs(page).unwrap();
        let read: Vec<&str> = read.iter().flat_map(|text| text.text.split('\n')).collect();
        assert_eq!(&read, texts, "page {page}");
    }
}

#[test]
fn a_corrected_word_leaves_the_other_lines_where_they_were() {
    for (page, (_, texts)) in typed().iter().enumerate().filter(|(_, (lines, _))| *lines) {
        let mut doc = open();
        let first = texts[0].split(' ').next().unwrap();
        let held = doc.paragraphs(page).unwrap();
        let para = held.iter().position(|text| text.text.contains(first));
        let text = held[para.unwrap()]
            .text
            .replacen(first, &format!("{first} {first}"), 1);
        let args = json!({"page": page, "para": para, "text": text}).to_string();
        let font = if first.is_ascii() { INTER } else { AMIRI };
        doc.call("text.replace", &args, vec![font.to_vec()])
            .unwrap();
        let lines = doc.text_lines(page).unwrap();
        let lines: Vec<&str> = lines.iter().map(|line| line.text.trim()).collect();
        assert_eq!(&lines[1..], &texts[1..], "page {page}");
    }
}
