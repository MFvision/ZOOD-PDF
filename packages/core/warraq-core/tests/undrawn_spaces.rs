//! A space that a page leaves out is still read.
//!
//! A browser that prints in a variable font draws the letters itself, and
//! leaves out a space that stands alone: between two numbers in an Arabic
//! line, and beside a bold word. "011 555 0199" in such a line was read as one
//! number, and from its wrong end ("0199555011"): found, exported and read
//! aloud so, and written so into the page when any other word of the line was
//! corrected. Two bold words were read as one.
//!
//! `tests/fixtures/edit/variable-fonts.pdf` holds such lines in Arabic and in
//! English, and `variable-fonts.txt` what was typed on each page.
use serde_json::json;
use warraq_core::Document;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn fixture(name: &str) -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/edit");
    std::fs::read(format!("{root}/{name}")).unwrap()
}

fn open() -> Document {
    Document::open(fixture("variable-fonts.pdf"), None).unwrap()
}

fn lines(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap().into_iter();
    lines.map(|line| line.text).collect()
}

#[test]
fn a_space_that_was_left_out_is_read() {
    let doc = open();
    let typed = String::from_utf8(fixture("variable-fonts.txt")).unwrap();
    let mut wrong = vec![];
    for (page, typed) in typed.trim_end().split("\n---\n").enumerate() {
        let read = lines(&doc, page);
        // A small 2 under or over its line is as good on a line of its own.
        let wanted = typed.lines().filter(|line| !line.contains("H2O"));
        for line in wanted.filter(|line| !read.iter().any(|own| own == line)) {
            wrong.push(format!("page {}: {line:?} is none of {read:?}", page + 1));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// What a person sees of the numbers of a line, from left to right: its
/// digits, and a blank where one stands further from the next than the digits
/// of a number do, which all take the same room.
fn digits_seen(doc: &Document, page: usize, word: &str) -> String {
    let lines = doc.text_lines(page).unwrap().into_iter();
    let line = lines.into_iter().find(|l| l.text.contains(word)).unwrap();
    let digits = doc.glyphs(page).unwrap().into_iter().filter_map(|g| {
        let digit = g.text?.parse::<u8>().ok()?;
        (line.y..line.y + line.height)
            .contains(&g.y)
            .then_some((g.x, digit))
    });
    let mut digits: Vec<(f32, u8)> = digits.collect();
    digits.sort_by(|a, b| a.0.total_cmp(&b.0));
    let steps = || digits.windows(2).map(|pair| pair[1].0 - pair[0].0);
    let step = steps().fold(f32::MAX, f32::min);
    let mut seen = digits[0].1.to_string();
    for (between, (_, digit)) in steps().zip(&digits[1..]) {
        if between > 1.25 * step {
            seen.push(' ');
        }
        seen.push_str(&digit.to_string());
    }
    seen
}

#[test]
fn a_corrected_word_leaves_the_number_beside_it_as_it_was() {
    for page in [0, 1] {
        let mut doc = open();
        assert_eq!(digits_seen(&doc, page, "هاتف"), "0199 555 011");
        let texts = doc.paragraphs(page).unwrap();
        let (para, text) = texts
            .iter()
            .enumerate()
            .find(|(_, text)| text.text.contains("هاتف"))
            .unwrap();
        let text = text.text.replace("تحويلة", "مباشر");
        let args = json!({"page": page, "para": para, "text": text}).to_string();
        doc.call("text.replace", &args, vec![AMIRI.to_vec()])
            .unwrap();
        let saved = Document::open(doc.save().unwrap(), None).unwrap();
        assert_eq!(digits_seen(&saved, page, "هاتف"), "0199 555 011");
        let read = lines(&saved, page);
        assert!(
            read.iter().any(|line| line == "هاتف 011 555 0199 مباشر"),
            "{read:?}"
        );
    }
}
