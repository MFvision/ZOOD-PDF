//! A word redacted on a line that slants goes alone. A mark is square to the
//! page, and round letters on a slant it reached over the ones beside them: at
//! 7 degrees «هم» went with the «كتاب» of «كتابهم», and at 45 no word went
//! without letters of its neighbours (2027-01-01).
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

/// A word, or a part of one, of each page of `slanted.pdf`.
const WORDS: [&str; 7] = [
    "كِتَابُ",
    "هُمْ",
    "الرياض",
    "1234567890",
    "Haddad",
    "Donald",
    "illi",
];

fn fixture(name: &str) -> Vec<u8> {
    let root = env!("CARGO_MANIFEST_DIR");
    std::fs::read(format!("{root}/../../../tests/fixtures/redact/{name}")).unwrap()
}

fn slanted() -> Vec<u8> {
    fixture("slanted.pdf")
}

fn letters(text: &str) -> String {
    let mut letters: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
    letters.sort();
    letters.into_iter().collect()
}

/// The letters of each line of a page, in no order: with a number gone, the
/// sign beside it may be read on its other side.
fn lines(bytes: &[u8], page: usize) -> Vec<String> {
    let doc = Document::open(bytes.to_vec(), None).unwrap();
    let read = doc.text_lines(page).unwrap().into_iter();
    let mut lines: Vec<String> = read.map(|l| letters(&l.text)).collect();
    lines.sort();
    lines
}

fn redacted(bytes: &[u8], word: &str, page: usize) -> (Vec<Value>, Vec<u8>) {
    let mut doc = Document::open(bytes.to_vec(), None).unwrap();
    let asked = json!({ "query": word, "pages": [page] }).to_string();
    let found = doc.call("redact.find", &asked, vec![]).unwrap().json;
    let found: Value = serde_json::from_str(&found).unwrap();
    assert_eq!(found["total"], 1, "{word} on page {page}");
    let rects = found["matches"][0]["rects"].as_array().unwrap().clone();
    let marks = json!({ "marks": [{ "page": page, "rects": rects }], "fill": null }).to_string();
    let mut made = call_static("redact.apply", &marks, vec![bytes.to_vec()]).unwrap();
    (rects, made.blobs.remove(0))
}

/// What went wrong on `page`.
fn faults(bytes: &[u8], page: usize) -> Vec<String> {
    let doc = Document::open(bytes.to_vec(), None).unwrap();
    let before = doc.text_lines(page).unwrap();
    let mut wrong = vec![];
    for word in WORDS {
        let without = before
            .iter()
            .map(|l| letters(&l.text.replacen(word, "", 1)));
        let mut wanted: Vec<String> = without.collect();
        wanted.sort();
        let left = lines(&redacted(bytes, word, page).1, page);
        if left != wanted {
            let odd: Vec<&String> = left.iter().filter(|l| !wanted.contains(l)).collect();
            wrong.push(format!("page {page}, {word}: {odd:?}"));
        }
    }
    wrong
}

#[test]
fn a_word_on_a_slant_goes_without_the_letters_beside_it() {
    let bytes = slanted();
    let wrong: Vec<String> = std::thread::scope(|s| {
        let pages: Vec<_> = (0..6)
            .map(|page| {
                let bytes = &bytes;
                s.spawn(move || faults(bytes, page))
            })
            .collect();
        pages.into_iter().flat_map(|p| p.join().unwrap()).collect()
    });
    assert!(
        wrong.is_empty(),
        "{} of 42:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// The boxes are the black ones a person sees: a word of a stamp is under
/// them, not a few specks.
#[test]
fn the_boxes_of_a_slanted_word_cover_it() {
    let bytes = slanted();
    for page in 0..6 {
        for word in ["Haddad", "1234567890"] {
            let (rects, _) = redacted(&bytes, word, page);
            let side = |r: &Value, k: &str| r[k].as_f64().unwrap();
            let black: f64 = (rects.iter())
                .map(|r| side(r, "width") * side(r, "height"))
                .sum();
            // 16.5 points high, and about half as wide a letter.
            let letters = word.len() as f64 * 16.5 * 8.0;
            assert!(
                black > 0.6 * letters,
                "page {page}, {word}: {black} of {letters}"
            );
        }
    }
}

/// Boxes drawn close round the letters left the edge of their soft shadow,
/// which gives the word away: it is filled through a mask, and was not known
/// for a picture (2027-01-02).
#[test]
fn nothing_of_a_soft_shadow_stays() {
    let bytes = fixture("soft-shadow.pdf");
    let drawn = |bytes: Vec<u8>, page| {
        let doc = Document::open(bytes, None).unwrap();
        doc.render_page(page, 2.0).unwrap().rgba
    };
    // The second page is the first without the word.
    let without = drawn(bytes.clone(), 1);
    let darker = |page: Vec<u8>| {
        let both = page
            .as_chunks::<4>()
            .0
            .iter()
            .zip(without.as_chunks::<4>().0.iter());
        both.filter(|(a, b)| a[1].saturating_add(60) < b[1]).count()
    };
    assert!(darker(drawn(bytes.clone(), 0)) > 1000);
    assert_eq!(darker(drawn(redacted(&bytes, "Confidential", 0).1, 0)), 0);
}
