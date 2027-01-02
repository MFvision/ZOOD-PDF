//! An invisible direction mark beside a price, a code or a name is no part of
//! it: each is read whole, and is seen as it was when another word of its text
//! is corrected (L244, 2027-01-02).
//!
//! Arabic web pages put U+200F after "4,500.00" so that it stands where it
//! should, and a browser keeps it in the PDF it prints, at the edge of the
//! letter it was drawn at. It was read as a mark of that letter, inside the
//! number: one other word was corrected, and the page said "500.00,4".
use serde_json::json;
use warraq_core::Document;
use warraq_text::{is_rtl_char, mirror_bracket, TextLine};

const PAGES: &[u8] = include_bytes!("../../../../tests/fixtures/mixed-lines/direction-marks.pdf");
const PLEX: &[u8] = include_bytes!("../../../../tests/fonts/IBMPlexSansArabic-Regular.ttf");

fn open() -> Document {
    Document::open(PAGES.to_vec(), None).unwrap()
}

fn is_direction_mark(c: char) -> bool {
    matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// The signs of a line as they are seen, from the left; a bracket is one
/// whichever way it faces.
fn seen(line: &TextLine) -> String {
    assert_eq!(line.text.chars().count(), line.spans.len());
    let mut signs: Vec<(f32, char)> = (line.spans.iter().map(|(from, to)| (from + to) / 2.0))
        .zip(line.text.chars())
        .filter(|(_, c)| !is_direction_mark(*c))
        .collect();
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let sign = |c: char| if mirror_bracket(c) != c { '|' } else { c };
    signs.into_iter().map(|(_, c)| sign(c)).collect()
}

/// What is seen between the Arabic words of a page's lines: its numbers, codes
/// and names.
fn guests(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap();
    let mut found: Vec<String> = (lines.iter())
        .flat_map(|line| {
            let seen = seen(line);
            let parts = seen.split(is_rtl_char).map(|part| part.trim().to_string());
            parts.collect::<Vec<_>>()
        })
        .filter(|part| part.contains(char::is_alphanumeric))
        .collect();
    found.sort();
    found
}

#[test]
fn what_stands_beside_a_direction_mark_is_read_whole() {
    let doc = open();
    for page in 0..doc.page_count() {
        for line in doc.text_lines(page).unwrap() {
            assert!(!line.text.contains(is_direction_mark), "{:?}", line.text);
        }
    }
    let all = doc.text_lines(0).unwrap();
    for whole in [
        "السعر 4,500.00 ريال",
        "الفاتورة INV-2041 بتاريخ",
        "الفاتورة INV-2042 بتاريخ",
        "النسبة 15% من",
        "شركة ZOOD في",
        "الموقع (zood.sa) للتفاصيل",
        "البند 1- التسليم",
        "نظام Windows 11 Pro على",
        "المبلغ 1,250.50 ريال",
        "كتاب جديد عن Excel، للمبتدئين.",
        "٤٬٥٠٠٫٠٠ ريال",
    ] {
        let found = all.iter().any(|line| line.text.contains(whole));
        assert!(found, "{whole}: {all:#?}");
    }
}

/// Every plain word of every text is corrected once, and one is typed before
/// it: nothing else on the page is seen otherwise.
#[test]
fn what_stands_beside_a_direction_mark_stays_when_another_word_is_corrected() {
    let doc = open();
    let (mut tried, mut wrong) = (0, vec![]);
    for page in 0..doc.page_count() {
        let before = guests(&doc, page);
        for (para, text) in doc.paragraphs(page).unwrap().iter().enumerate() {
            let words: Vec<&str> = text.text.split(' ').collect();
            for (k, word) in words.iter().enumerate() {
                let arabic = word.starts_with(is_rtl_char);
                // A Latin word is one of those that are to stay.
                if !arabic || word.chars().count() < 2 || !word.chars().all(char::is_alphabetic) {
                    continue;
                }
                let mut words = words.clone();
                words[k] = "كلمة";
                let args = json!({"page": page, "para": para, "text": words.join(" ")});
                let mut doc = open();
                doc.call("text.replace", &args.to_string(), vec![PLEX.to_vec()])
                    .unwrap();
                tried += 1;
                let after = guests(&doc, page);
                if after != before {
                    let lost: Vec<_> = before.iter().filter(|g| !after.contains(g)).collect();
                    let new: Vec<_> = after.iter().filter(|g| !before.contains(g)).collect();
                    wrong.push(format!("page {page}, {word}: {lost:?} became {new:?}"));
                }
            }
        }
    }
    assert!(tried > 100, "{tried}");
    assert!(
        wrong.is_empty(),
        "{} of {tried}:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}
