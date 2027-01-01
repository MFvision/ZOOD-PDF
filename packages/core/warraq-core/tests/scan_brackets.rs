//! Brackets on a scanned Arabic page are read as they are printed (L144).
//!
//! The third judge had Scan & OCR read "الجنس: ( )ذكر ( )أنثى" and was given
//! the line from its other end, with its tick boxes turned. What was recognised
//! was right: a word of signs or figures alone was laid out as one that runs
//! from the left, and each of its brackets named as its other half.
use serde_json::json;
use warraq_core::{call_static, Document};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const ARABIC: [&str; 2] = [
    "إيجار المكتب (شامل الضريبة) (450)",
    "عقد «زود» العقارية (45)",
];

enum Runs {
    Left,
    Right,
}

/// A page whose scan was recognised as `lines`, each word in a box of its own
/// from the side its line begins on.
fn scanned(lines: &[&str], runs: &Runs) -> Document {
    let mut words = vec![];
    for (k, line) in lines.iter().enumerate() {
        let top = 60.0 + 30.0 * k as f32;
        let mut gone = 60.0;
        for word in line.split_whitespace() {
            let wide = 8.0 * word.chars().count() as f32;
            let x = match runs {
                Runs::Left => gone,
                Runs::Right => 595.0 - gone - wide,
            };
            words.push(json!({"text": word, "bbox": [x, top, x + wide, top + 16.0]}));
            gone += wide + 6.0;
        }
    }
    let words = json!({"pages": [{"index": 0, "words": words}]}).to_string();
    let files = vec![blank(), AMIRI.to_vec()];
    let made = call_static("ocr.add_text_layer", &words, files).unwrap();
    Document::open(made.blobs[0].clone(), None).unwrap()
}

/// A page with nothing on it.
fn blank() -> Vec<u8> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/corpus/arabic/generated/chrome-ibmplex-bidi-stress.pdf"
    );
    let mut doc = Document::open(std::fs::read(path).unwrap(), None).unwrap();
    let page = json!({"at": 0, "like": 0}).to_string();
    doc.call("pages.insert_blank", &page, vec![]).unwrap();
    doc.save().unwrap()
}

/// What is read of a page with `line` alone, and with it under two others.
fn read(line: &str) -> [String; 2] {
    let last = |lines: &[&str]| {
        let text = scanned(lines, &Runs::Right).extract_text(0).unwrap();
        let mut lines = text.lines().filter(|line| !line.trim().is_empty());
        lines.next_back().unwrap_or_default().to_string()
    };
    [last(&[line]), last(&[ARABIC[0], ARABIC[1], line])]
}

/// Those of `lines` that are not read as `typed` says.
fn misread(lines: &[(&str, &str)]) -> Vec<String> {
    let mut out = vec![];
    for (found, typed) in lines {
        for read in read(found) {
            if read != *typed {
                out.push(format!("{typed} was read as {read}"));
            }
        }
    }
    out
}

#[test]
fn tick_boxes_and_blanks_to_fill_in_are_read_as_printed() {
    let lines = [
        "الجنس: ( )ذكر ( )أنثى",
        "( )نعم ( )لا",
        "[ ]نعم [ ]لا",
        "( )نعم( )لا",
        "أعزب ( ) متزوج ( )",
        "يوم (...) الموافق (...)/(...)/(....)هـ",
        "(1)،(2)،(3) فقط",
        "المبلغ (1,250.00) و(450) ريال",
        "انظر [[الملحق]] رقم (٢)",
        "هاتف: (011)4561234",
        "أ)نعم ب)لا ج)ربما",
    ];
    assert_eq!(misread(&lines.map(|l| (l, l))), [""; 0]);
}

#[test]
fn brackets_that_were_recognised_turned_are_put_right() {
    let lines = [
        ("الموافق )...( هـ", "الموافق (...) هـ"),
        ("المبلغ )1,100( ريال", "المبلغ (1,100) ريال"),
        ("البنود )1(،)2( فقط", "البنود (1)،(2) فقط"),
        ("رقم ]3[ فقط", "رقم [3] فقط"),
    ];
    assert_eq!(misread(&lines), [""; 0]);
}

#[test]
fn a_line_of_figures_alone_is_read_as_printed() {
    let lines = [
        "(011)4561234",
        "(+966)501234567",
        "(1)(2)",
        "(1,250.00)",
        "(٥٠)",
    ];
    assert_eq!(misread(&lines.map(|l| (l, l))), [""; 0]);
}

#[test]
fn brackets_of_an_english_scan_stay_as_they_are() {
    let lines = [
        "Call save() and then open() once",
        "Total (SAR) (1,250.00)",
        "(a) Scope (1)",
        "[ ] Yes [ ] No",
        "(011) 4561234",
    ];
    let doc = scanned(&lines, &Runs::Left);
    let text = doc.extract_text(0).unwrap();
    let read: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    assert_eq!(read, lines);
}

/// Chrome turns every sign of an Arabic line round, as it has to with what Word
/// writes: a sign is named in the file as it is seen.
#[test]
fn the_brackets_are_named_as_they_are_seen() {
    let line = "رسوم (الصيانة) ( )نعم (...) فقط";
    let letters = scanned(&[line], &Runs::Right).glyphs(0).unwrap();
    let mut signs: Vec<(f32, String)> = (letters.into_iter())
        .filter_map(|letter| Some((letter.x, letter.text?)))
        .filter(|(_, sign)| "()".contains(sign.as_str()))
        .collect();
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let named: String = signs.into_iter().map(|(_, sign)| sign).collect();
    assert_eq!(named, "()()()", "from left to right");
}
