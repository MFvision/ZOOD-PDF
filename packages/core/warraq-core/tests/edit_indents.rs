//! A corrected item of a list stands as it did: its words at the same distance
//! from its number, and where it goes on under its words.
//!
//! Edit set a text again with one space between two words and every line from
//! its edge. One letter corrected in an item of a Word list moved its words
//! against the number and the rest of them under it, and in Arabic its bullet,
//! a letter of a symbol font, to the wrong end of the line. A paragraph lost
//! the room its first line begins with, and if that was justified, its even
//! edge too.
//!
//! `tests/fixtures/edit/indents.pdf` holds lists, such paragraphs and labels
//! in English and in Arabic, and `indents.txt` what was typed on each page.
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};
use warraq_text::{Direction, TextLine};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn open(name: &str) -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests");
    let bytes = std::fs::read(format!("{root}/{name}")).unwrap();
    Document::open(bytes, None).unwrap()
}

fn sample() -> Document {
    open("fixtures/edit/indents.pdf")
}

/// What was typed on each page of the sample.
fn typed() -> Vec<Vec<String>> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests");
    let said = std::fs::read_to_string(format!("{root}/fixtures/edit/indents.txt")).unwrap();
    let pages = said.trim_end().split("\n---\n");
    pages
        .map(|page| page.lines().map(String::from).collect())
        .collect()
}

/// The text of a page that holds `words`.
fn find(doc: &Document, page: usize, words: &str) -> usize {
    let texts = doc.paragraphs(page).unwrap();
    let at = texts.iter().position(|text| text.text.contains(words));
    at.unwrap_or_else(|| panic!("{words:?} is not on page {page}"))
}

/// Writes a text anew the way the screen does it: in its own font, or in
/// another where that one cannot. Returns where it is among the texts now.
fn write(doc: &mut Document, page: usize, text: usize, new: &str, width: Option<f32>) -> usize {
    let mut args = json!({"page": page, "para": text, "text": new});
    if let Some(width) = width {
        args["width"] = json!(width);
    }
    let args = args.to_string();
    let reply = match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![AMIRI.to_vec()]),
        reply => reply,
    };
    let said: Value = serde_json::from_str(&reply.unwrap().json).unwrap();
    said["para"].as_u64().unwrap() as usize
}

/// Writes `new` in place of `old` in the text that holds it.
fn correct(doc: &mut Document, page: usize, old: &str, new: &str) -> usize {
    let text = find(doc, page, old);
    let said = doc.paragraphs(page).unwrap()[text].text.replace(old, new);
    write(doc, page, text, &said, None)
}

/// A word of a row, and where it starts: its left end, and in Arabic its
/// right one.
type Placed = (String, f32);

/// The rows of a text: where each stands, its words, and where it ends.
fn rows(doc: &Document, page: usize, text: usize) -> Vec<(f32, Vec<Placed>, f32)> {
    let text = doc.paragraphs(page).unwrap().swap_remove(text);
    let (x, y, w, h) = text.bbox;
    let rtl = text.direction == Direction::Rtl;
    let inside = |line: &TextLine| {
        let (across, down) = (line.x + line.width / 2.0, line.y + line.height / 2.0);
        (x - 1.0..=x + w + 1.0).contains(&across) && (y..=y + h).contains(&down)
    };
    let lines = doc.text_lines(page).unwrap().into_iter().filter(inside);
    lines
        .map(|line| {
            let mut words: Vec<Placed> = vec![];
            let mut fresh = true;
            for (c, (x0, x1)) in line.text.chars().zip(&line.spans) {
                if c.is_whitespace() {
                    fresh = true;
                    continue;
                }
                let at = if rtl { *x1 } else { *x0 };
                match words.last_mut().filter(|_| !fresh) {
                    Some((word, from)) => {
                        word.push(c);
                        *from = if rtl { from.max(at) } else { from.min(at) };
                    }
                    None => words.push((c.to_string(), at)),
                }
                fresh = false;
            }
            let inked = line.text.chars().zip(&line.spans);
            let inked = inked
                .filter(|(c, _)| !c.is_whitespace())
                .map(|(_, span)| span);
            let end = if rtl {
                inked.map(|span| span.0).fold(f32::MAX, f32::min)
            } else {
                inked.map(|span| span.1).fold(f32::MIN, f32::max)
            };
            (line.y + line.height / 1.2, words, end)
        })
        .collect()
}

/// What stands elsewhere in `now` than in `was`, but for the last word. How a
/// row begins is seen at once: its first word and the one after a number. The
/// blanks after them may be a hair wider or narrower, as programs measure them.
fn moved(was: &[(f32, Vec<Placed>, f32)], now: &[(f32, Vec<Placed>, f32)]) -> Vec<String> {
    let mut out = vec![];
    if was.len() != now.len() {
        out.push(format!("{} rows, now {}", was.len(), now.len()));
    }
    for (k, (a, b)) in was.iter().zip(now).enumerate() {
        if (a.0 - b.0).abs() > 1.0 {
            out.push(format!("row {k} from {} to {}", a.0, b.0));
        }
        if a.1.len() != b.1.len() {
            out.push(format!("row {k}: {} words, now {}", a.1.len(), b.1.len()));
        }
        let last = k + 1 == was.len();
        for (at, (a, b)) in a.1.iter().zip(&b.1).enumerate() {
            let changed = last && at + 1 == was[k].1.len();
            let off = if at < 2 { 0.5 } else { 5.0 };
            if (!changed && a.0 != b.0) || (a.1 - b.1).abs() > off {
                out.push(format!("row {k}: {a:?} is {b:?}"));
            }
        }
    }
    out
}

/// A text with its last letter another one, as wide or nearly so.
fn corrected(text: &str) -> String {
    let end = text.trim_end_matches('.').len();
    let (said, stop) = text.split_at(end);
    let last = said.chars().next_back().unwrap();
    let new = match last {
        '0'..='8' => '9',
        'n' => 'u',
        'e' => 'a',
        c if c.is_ascii() => 'e',
        'ن' => 'ب',
        _ => 'ن',
    };
    format!("{}{new}{stop}", &said[..end - last.len_utf8()])
}

#[test]
fn the_texts_of_the_sample_are_read_as_they_were_typed() {
    let doc = sample();
    // The gap after a number is narrow in the larger Arabic, and Word's
    // bullet is a letter of a symbol font.
    let bare = |text: &str| -> String {
        let text = text.replace('\u{F0B7}', "•");
        text.chars().filter(|c| !c.is_whitespace()).collect()
    };
    for (page, typed) in typed().into_iter().enumerate() {
        let texts = doc.paragraphs(page).unwrap().into_iter();
        let lines: Vec<String> = texts
            .flat_map(|text| text.text.split('\n').map(bare).collect::<Vec<_>>())
            .collect();
        let typed: Vec<String> = typed.iter().map(|text| bare(text)).collect();
        assert_eq!(lines, typed, "page {page}");
    }
}

/// Every text of the sample, its last letter corrected: each other word is
/// where it was, and each row where it was.
#[test]
fn a_corrected_text_begins_its_rows_where_it_did() {
    let mut wrong = vec![];
    for page in 0..2 {
        for text in 0..sample().paragraphs(page).unwrap().len() {
            let mut doc = sample();
            let said = doc.paragraphs(page).unwrap().swap_remove(text).text;
            let was = rows(&doc, page, text);
            let at = write(&mut doc, page, text, &corrected(&said), None);
            let now = rows(&doc, page, at);
            for what in moved(&was, &now) {
                wrong.push(format!("page {page}, {:.24}: {what}", said));
            }
            // And once more.
            let said = doc.paragraphs(page).unwrap().swap_remove(at).text;
            let at = write(&mut doc, page, at, &format!("{said}."), None);
            let again: Vec<String> = moved(&now, &rows(&doc, page, at));
            wrong.extend(
                again
                    .iter()
                    .map(|what| format!("again, {page} {text}: {what}")),
            );
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// An item that begins with words of the other language ("1. Outlook لا يعمل",
/// "3. شركة نور signs"): the first letter read after the number is the far
/// end of them. Taken for the place the words begin at, it moved them away
/// from the number by as much as they are wide (2027-01-02). The same after
/// a label with room behind it. `first-words.pdf` was printed by Chrome.
#[test]
fn words_of_the_other_language_stay_beside_their_number() {
    let sample = || open("fixtures/edit/first-words.pdf");
    let mut wrong = vec![];
    for page in 0..2 {
        let texts = sample().paragraphs(page).unwrap();
        for (text, said) in texts.iter().map(|text| &text.text).enumerate() {
            let mut doc = sample();
            let was = rows(&doc, page, text);
            let at = write(&mut doc, page, text, &corrected(said), None);
            let what = moved(&was, &rows(&doc, page, at));
            wrong.extend(what.iter().map(|what| format!("{said:.30}: {what}")));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The rows of a justified text that are full end where they did.
#[test]
fn a_justified_text_keeps_both_its_edges() {
    for words in ["Whoever comes late", "In the winter"] {
        let mut doc = sample();
        let text = find(&doc, 0, words);
        let said = doc.paragraphs(0).unwrap().swap_remove(text).text;
        let was = rows(&doc, 0, text);
        let at = write(&mut doc, 0, text, &corrected(&said), None);
        let now = rows(&doc, 0, at);
        for (k, (a, b)) in was.iter().zip(&now).enumerate().take(was.len() - 1) {
            assert!((a.2 - b.2).abs() < 1.0, "{words}, row {k}: {} {}", a.2, b.2);
        }
    }
}

/// An item of one row that is made longer goes on under its words, as the
/// longer ones of its list do.
#[test]
fn an_item_goes_on_under_its_words() {
    let more = "before the first of the visitors has come up the stairs, and write down how many there are";
    let more_arabic =
        "قبل أن يصعد أول الزوار إلى القاعة واكتب عددها في الورقة التي على المكتب بجانب الباب";
    for (page, item, longer, more) in [
        (0, "Count the chairs", "Put a glass", more),
        (0, "Lunch is at noon", "Put a glass", more),
        (1, "عد الكراسي", "ضع كأسا", more_arabic),
        (1, "الغداء عند الظهر", "ضع كأسا", more_arabic),
    ] {
        let mut doc = sample();
        let under = rows(&doc, page, find(&doc, page, longer));
        let under = under.last().unwrap().1[0].1;
        let was = rows(&doc, page, find(&doc, page, item));
        let at = correct(&mut doc, page, item, &format!("{item} {more}"));
        let now = rows(&doc, page, at);
        // The next item stands close under the shorter two: there is no room
        // for another row there, and the letters are made smaller for it.
        let room = item.contains("Lunch") || item.contains("الغداء");
        assert!(now.len() >= 2 || !room, "{item}: {now:?}");
        for (was, now) in was[0].1.iter().zip(&now[0].1).take(2 - page) {
            assert!((was.1 - now.1).abs() < 0.5, "{item}: {was:?} {now:?}");
        }
        for row in &now[1..] {
            let from = row.1[0].1;
            assert!((from - under).abs() < 1.0, "{item}: {row:?} under {under}");
        }
    }
}

/// One that is made narrower goes on under its words too, and one that is
/// typed below another stands as that one does.
#[test]
fn an_item_typed_below_another_stands_like_it() {
    let mut doc = sample();
    let text = find(&doc, 0, "Count the chairs");
    let was = rows(&doc, 0, text);
    let at = write(
        &mut doc,
        0,
        text,
        "2. Count the chairs\n3. Count the tables",
        None,
    );
    let now = rows(&doc, 0, at);
    assert_eq!(now.len(), 2, "{now:?}");
    for row in &now {
        for (word, was) in row.1.iter().zip(&was[0].1).take(2) {
            assert!((word.1 - was.1).abs() < 0.5, "{row:?} {was:?}");
        }
    }

    let mut doc = sample();
    let text = find(&doc, 0, "The lift stays");
    let said = doc.paragraphs(0).unwrap()[text].text.clone();
    let was = rows(&doc, 0, text);
    let at = write(&mut doc, 0, text, &said, Some(200.0));
    let now = rows(&doc, 0, at);
    assert!(now.len() > 2, "{now:?}");
    // Those under it run down over the next item, whose words are read with
    // theirs.
    assert!((now[1].1[0].1 - was[1].1[0].1).abs() < 0.5, "{now:?}");
}

/// The bullet of an Arabic list that Word made is a letter of a symbol font,
/// which Unicode says is read from left to right.
#[test]
fn a_bullet_of_word_stays_at_the_right_of_an_arabic_item() {
    let name = "corpus/arabic/realworld/A_arwikibooks_mediawiki_guide_word2007.pdf";
    let mut doc = open(name);
    let text = find(&doc, 2, "ويك اموس");
    let was = rows(&doc, 2, text);
    let at = correct(&mut doc, 2, "ويك اموس", "وين اموس");
    let now = rows(&doc, 2, at);
    assert_eq!(now.len(), 1, "{now:?}");
    let (was, now) = (&was[0].1, &now[0].1);
    assert_eq!(
        (was[0].0.as_str(), now[0].0.as_str()),
        ("\u{F0B7}", "\u{F0B7}")
    );
    for (was, now) in was.iter().zip(now).take(2) {
        assert!((was.1 - now.1).abs() < 0.5, "{was:?} {now:?}");
    }
}

/// A bullet has nothing to correct: it is drawn as it was, though the words
/// beside it take another font, whose own is larger or smaller.
#[test]
fn a_bullet_is_the_one_it_was() {
    let google = "corpus/arabic/realworld/D_gdocs_digital_safety_guide_ar_skia_m130.pdf";
    let bullet = |doc: &Document, text: usize| {
        let (x, y, w, h) = doc.paragraphs(7).unwrap()[text].bbox;
        let lines = doc.text_lines(7).unwrap();
        let mut signs = lines.iter().flat_map(|line| {
            let here = line.y + line.height / 2.0;
            let inside = (y..=y + h).contains(&here) && line.x < x + w;
            let signs = line.text.chars().zip(&line.spans);
            signs.filter(move |(c, _)| inside && *c == '●')
        });
        signs.next().map(|(_, span)| *span).unwrap()
    };
    let mut doc = open(google);
    let texts = doc.paragraphs(7).unwrap();
    let text = texts
        .iter()
        .position(|text| text.text.starts_with('●'))
        .unwrap();
    let (said, was) = (texts[text].text.clone(), bullet(&doc, text));
    let at = write(&mut doc, 7, text, &corrected(&said), None);
    let now = bullet(&doc, at);
    assert!(
        (was.0 - now.0).abs() < 0.1 && (was.1 - now.1).abs() < 0.1,
        "{was:?} {now:?}"
    );
}

/// A label made longer pushes its answer only when there is no room left
/// before it.
#[test]
fn an_answer_stays_in_its_column_as_long_as_there_is_room() {
    let mut doc = sample();
    let text = find(&doc, 0, "From:");
    let was = rows(&doc, 0, text);
    let at = correct(&mut doc, 0, "Until:", "Up to:");
    let now = rows(&doc, 0, at);
    let of = |rows: &[(f32, Vec<Placed>, f32)], row: usize, word: &str| {
        rows[row].1.iter().find(|(w, _)| w == word).unwrap().1
    };
    assert!((of(&was, 1, "North") - of(&now, 1, "North")).abs() < 0.5);
    assert!((of(&was, 0, "Jeddah") - of(&now, 0, "Jeddah")).abs() < 0.5);
    let at = correct(&mut doc, 0, "Up to:", "Up to and with:");
    let now = rows(&doc, 0, at);
    assert!(
        of(&now, 1, "North") > of(&now, 1, "with:") + 20.0,
        "{now:?}"
    );
    assert!((of(&was, 0, "Jeddah") - of(&now, 0, "Jeddah")).abs() < 0.5);
}
