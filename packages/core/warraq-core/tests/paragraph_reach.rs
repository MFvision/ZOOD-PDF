//! Row D9 (2027-01-01): a text set down against the edge of the page keeps
//! every letter for every reader. A vowel mark, or the dots of a letter, can
//! be drawn from a point beside or under the letters, outside the box Edit
//! keeps on the page; a reader that leaves out what starts off the page
//! (poppler) then read the words without them.
//!
//! The samples are the files of the corpus that lost letters this way, as
//! poppler 24 reads them. What is asked here is what poppler asks: that each
//! glyph's own starting point is on the page.

use serde_json::json;
use std::path::PathBuf;
use warraq_core::Document;

/// What the interface leaves between a text and the edge (`HAIR`,
/// `packages/ui/src/edit/blockGeometry.ts`).
const HAIR: f32 = 0.01;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn sample(name: &str) -> Vec<u8> {
    let path = root().join("tests/corpus/arabic/generated").join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The glyphs of the first page that start off it, but for a space: the one
/// after the last word of a line is nothing a reader misses. Read from the saved file,
/// not through what is being tested.
fn off_the_page(bytes: Vec<u8>) -> Vec<String> {
    let page = warraq_render::open(bytes, None).unwrap();
    let (width, height) = page.page_size(0).unwrap();
    let (glyphs, marked) = page.marked_glyphs(0).unwrap();
    assert_eq!(glyphs.len(), marked.pens.len());
    (glyphs.iter().zip(&marked.pens).take(marked.page_glyphs))
        .filter(|(g, _)| g.text.as_deref() != Some(" "))
        .filter(|(_, (x, y))| *x < 0.0 || *x > width || *y < 0.0 || *y > height)
        .map(|(g, (x, y))| format!("{:?} at {x}, {y} of {width} by {height}", g.text))
        .collect()
}

/// The first page with one text taken to one of its edges (left, top, right,
/// bottom), as far as a drag takes it: until what it reaches, `reach` past
/// its box, is a hair from the edge.
fn taken_to(edge: usize, bytes: &[u8], para: usize, reach: f32) -> Vec<u8> {
    let mut doc = Document::open(bytes.to_vec(), None).unwrap();
    let (width, height) = doc.page_size(0).unwrap();
    let (x, y, w, h) = doc.paragraphs(0).unwrap()[para].bbox;
    let by = match edge {
        0 => [HAIR + reach - x, 0.0],
        1 => [0.0, HAIR + reach - y],
        2 => [width - HAIR - reach - x - w, 0.0],
        _ => [0.0, height - HAIR - reach - y - h],
    };
    let args = json!({"page": 0, "para": para, "by": by}).to_string();
    doc.call("text.move", &args, vec![]).unwrap();
    doc.save().unwrap()
}

#[test]
fn a_text_kept_on_the_page_with_its_reach_has_no_letter_starting_off_it() {
    for name in [
        "chrome-nastaliq-urdu-prose.pdf",
        "chrome-notonaskh-justified-3pages.pdf",
        "coretext-geezapro-paragraphs.pdf",
    ] {
        let bytes = sample(name);
        assert!(off_the_page(bytes.clone()).is_empty(), "{name} as it is");
        let reach = Document::open(bytes.clone(), None)
            .unwrap()
            .paragraph_reach(0)
            .unwrap();
        let mut told = 0;
        // Two texts of each file, at each edge they reach past: a page is
        // opened, changed and read for every one of them.
        let reaching = reach
            .iter()
            .enumerate()
            .filter(|(_, r)| r.iter().any(|by| *by > 0.1));
        for (para, reach) in reaching.take(2) {
            for (edge, by) in reach.iter().enumerate().filter(|(_, by)| **by > 0.1) {
                told += 1;
                // The box by itself is not enough: that is what these show.
                let by_box = off_the_page(taken_to(edge, &bytes, para, 0.0));
                assert!(!by_box.is_empty(), "{name}, text {para}, edge {edge}");
                let off = off_the_page(taken_to(edge, &bytes, para, *by));
                assert!(off.is_empty(), "{name}, text {para}, edge {edge}: {off:?}");
            }
        }
        assert!(told > 0, "{name}: nothing starts outside its box");
    }
}

/// Words typed here with every vowel mark written, in the fonts the app
/// carries, on a page as it is and on one stored turned.
#[test]
fn nor_has_a_vowelled_text_that_was_added_here() {
    let words = "\u{628}\u{650}\u{633}\u{652}\u{645}\u{650} \u{627}\u{644}\u{644}\u{651}\u{64e}\u{647}\u{650} \u{642}\u{64e}\u{644}\u{64d}";
    for (font, quarters) in [
        ("Amiri-Regular.ttf", 0),
        ("NotoNaskhArabic-Variable.ttf", 1),
        ("Cairo-Variable.ttf", 0),
    ] {
        let face = std::fs::read(root().join("tests/fonts").join(font)).unwrap();
        let mut doc = Document::open(sample("chrome-nastaliq-urdu-prose.pdf"), None).unwrap();
        let turn = json!({"pages": [0], "quarterTurns": quarters}).to_string();
        doc.call("pages.rotate", &turn, vec![]).unwrap();
        let add = json!({"page": 0, "x": 300.0, "y": 400.0, "size": 18.0, "text": words});
        let added = doc.call("text.add", &add.to_string(), vec![face]).unwrap();
        let added: serde_json::Value = serde_json::from_str(&added.json).unwrap();
        let para = added["para"].as_u64().unwrap() as usize;
        let reach = doc.paragraph_reach(0).unwrap()[para];
        let bytes = doc.save().unwrap();
        for (edge, by) in reach.iter().enumerate() {
            let off = off_the_page(taken_to(edge, &bytes, para, *by));
            assert!(
                off.is_empty(),
                "{font}, turned {quarters}, edge {edge}: {off:?}"
            );
        }
        eprintln!("{font} {reach:?}");
    }
}

/// Word 2007 wrote the last letter of this title down as a vowel mark. The
/// box leaves it out, as it leaves out marks, but it is a letter 20 points
/// wide that everybody sees: taken to the edge, it stays on the page.
#[test]
fn a_letter_the_file_calls_a_mark_stays_on_the_page() {
    let path = "tests/corpus/arabic/realworld/A_arwikibooks_mediawiki_guide_word2007.pdf";
    let bytes = std::fs::read(root().join(path)).unwrap();
    let doc = Document::open(bytes.clone(), None).unwrap();
    let title = (doc.paragraphs(0).unwrap().iter())
        .position(|p| p.font_size > 30.0)
        .unwrap();
    let left = doc.paragraph_reach(0).unwrap()[title][0];
    assert!((20.0..21.0).contains(&left), "{left}");
    assert!(!off_the_page(taken_to(0, &bytes, title, 0.0)).is_empty());
    assert_eq!(off_the_page(taken_to(0, &bytes, title, left)), [""; 0]);
}
