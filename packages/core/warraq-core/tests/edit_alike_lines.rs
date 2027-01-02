//! Edit text and lines that are as long as each other because of what they
//! say: telephone numbers under one another, rooms, codes (row L219).
//!
//! Ending all at one place, they were taken for the lines of a text set out to
//! both edges, which its writer did not end: one number corrected, and the
//! numbers moved between the lines. `tests/fixtures/edit/alike-lines.pdf` has
//! such lines, and paragraphs that are none.
use serde_json::json;
use warraq_core::Document;

const AMIRI: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Amiri-Regular.ttf");
const INTER: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Inter-Variable.ttf");
const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/edit");

fn open() -> Document {
    let bytes = std::fs::read(format!("{FOLDER}/alike-lines.pdf")).unwrap();
    Document::open(bytes, None).unwrap()
}

/// What was typed on each page, and whether each text of it is a line.
fn typed() -> Vec<(bool, Vec<String>)> {
    let text = std::fs::read_to_string(format!("{FOLDER}/alike-lines.txt")).unwrap();
    let typed: Vec<(bool, Vec<String>)> = (text.lines())
        .map(|page| {
            let (what, texts) = page.split_once('\t').unwrap();
            let texts = texts.split('\t').map(str::to_string);
            (what == "lines", texts.collect())
        })
        .collect();
    assert_eq!(typed.len(), 19);
    typed
}

#[test]
fn lines_alike_by_what_they_say_are_lines_and_a_filled_paragraph_runs_on() {
    let doc = open();
    let mut wrong = vec![];
    for (page, (_, texts)) in typed().iter().enumerate() {
        let read = doc.paragraphs(page).unwrap();
        let read: Vec<&str> = read.iter().flat_map(|text| text.text.split('\n')).collect();
        if &read != texts {
            wrong.push(format!("page {page}: {read:?}"));
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A digit of one line changed, and one more put into it: the others stay. In
/// a cell as narrow as its numbers the longer one takes a second line.
#[test]
fn a_corrected_number_leaves_the_others_on_their_lines() {
    for (page, (_, texts)) in typed().iter().enumerate().filter(|(_, (lines, _))| *lines) {
        let second = &texts[texts.len() - 2];
        let cut = second.trim_end_matches(|c: char| c.is_ascii_digit());
        for new in [format!("{second}7"), format!("{cut}7")] {
            let mut doc = open();
            let held = doc.paragraphs(page).unwrap();
            let para = held
                .iter()
                .position(|text| text.text.contains(second))
                .unwrap();
            let text = held[para].text.replacen(second.as_str(), &new, 1);
            let args = json!({"page": page, "para": para, "text": text}).to_string();
            let font = if new.starts_with('غ') { AMIRI } else { INTER };
            doc.call("text.replace", &args, vec![font.to_vec()])
                .unwrap();
            let lines = doc.text_lines(page).unwrap();
            let lines: Vec<&str> = lines.iter().map(|line| line.text.trim()).collect();
            let mut wanted: Vec<&str> = texts.iter().map(String::as_str).collect();
            wanted[texts.len() - 2] = &new;
            if matches!(page, 4 | 5 | 16) && new.len() > second.len() {
                assert_eq!(
                    lines.join(" ").replace(' ', ""),
                    wanted.concat().replace(' ', "")
                );
                let wrapped = lines.len() - 1;
                assert_eq!(lines[..texts.len() - 2], wanted[..texts.len() - 2]);
                assert_eq!(lines[wrapped], wanted[texts.len() - 1]);
                continue;
            }
            assert_eq!(lines, wanted, "page {page}");
        }
    }
}
