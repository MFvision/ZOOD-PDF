//! Correcting a word of a page that was saved from a website: bold that the
//! browser made itself, a new word's own colour, a typewriter face, and links
//! that go where their words go (rows L80 to L83).
//!
//! A browser draws the letters of a web font in fonts of its own, many to one
//! family, and none of them can write new words: they come in a font the host
//! gives. `tests/fixtures/edit/web-page.pdf` is such a page.
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};

const CAIRO: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Cairo-Variable.ttf");
const INTER: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Inter-Variable.ttf");

const ENGLISH: usize = 0;
const ARABIC: usize = 1;

fn page() -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    open(std::fs::read(format!("{root}/edit/web-page.pdf")).unwrap())
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

fn ask(doc: &mut Document, op: &str, args: Value) -> Value {
    let reply = doc.call(op, &args.to_string(), vec![]).unwrap();
    serde_json::from_str(&reply.json).unwrap()
}

/// Which of the page's texts has `said` in it, and what it says.
fn text_with(doc: &Document, page: usize, said: &str) -> (usize, String) {
    let texts = doc.paragraphs(page).unwrap();
    let at = texts.iter().position(|t| t.text.contains(said)).unwrap();
    (at, texts[at].text.clone())
}

/// Writes `new` in place of `old` in the text that has it, as the app does:
/// in the page's own fonts, or in the one it carries.
fn correct(doc: &mut Document, page: usize, old: &str, new: &str) {
    let (text, said) = text_with(doc, page, old);
    assert_eq!(said.matches(old).count(), 1, "{old:?} once in {said:?}");
    let args = json!({"page": page, "para": text, "text": said.replace(old, new)}).to_string();
    let font = if page == ARABIC { CAIRO } else { INTER };
    match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![font.to_vec()]),
        reply => reply,
    }
    .unwrap();
}

/// How a word is drawn.
#[derive(Debug, Clone, PartialEq)]
struct Look {
    family: String,
    bold: bool,
    color: String,
}

/// The look of the first letter of each word that is in `words`, found in the
/// lines of the page.
fn looks(doc: &mut Document, page: usize, words: &str) -> Vec<(String, Look)> {
    let said = ask(doc, "export.lines", json!({"page": page}));
    let of = |word: &str| -> Look {
        for line in said["lines"].as_array().unwrap() {
            let text: Vec<u16> = line["text"].as_str().unwrap().encode_utf16().collect();
            let word: Vec<u16> = word.encode_utf16().collect();
            let Some(at) = text.windows(word.len()).position(|w| w == word) else {
                continue;
            };
            let holds = |run: &&Value| {
                let (from, to) = (run["from"].as_u64().unwrap(), run["to"].as_u64().unwrap());
                (from..to).contains(&(at as u64))
            };
            let run = line["runs"].as_array().unwrap().iter().find(holds).unwrap();
            return Look {
                family: run["font"]["family"].as_str().unwrap_or_default().into(),
                bold: run["font"]["weight"].as_u64().unwrap_or_default() >= 600,
                color: run["color"].as_str().unwrap_or_default().into(),
            };
        }
        panic!("no {word:?} on the page: {said}");
    };
    let words = words.split(' ');
    words.map(|word| (word.to_string(), of(word))).collect()
}

fn colours(doc: &mut Document, words: &str) -> Vec<String> {
    let looks = looks(doc, ENGLISH, words);
    looks.into_iter().map(|(_, look)| look.color).collect()
}

fn bold(doc: &mut Document, words: &str) -> Vec<String> {
    let looks = looks(doc, ARABIC, words).into_iter();
    looks.filter(|(_, l)| l.bold).map(|(w, _)| w).collect()
}

#[test]
fn words_the_browser_made_bold_stay_bold() {
    let mut doc = page();
    correct(&mut doc, ARABIC, "docx", "docs");
    let title = "تحويل PDF إلى docs أو xlsx pptx";
    assert_eq!(bold(&mut doc, title).join(" "), title);
    correct(&mut doc, ARABIC, "نهاية", "بداية");
    let (_, text) = text_with(&doc, ARABIC, "بداية");
    assert_eq!(text, "يرسل الطلب إلى مدير المكتب قبل بداية الشهر");
    assert_eq!(
        bold(&mut doc, "يرسل الطلب مدير المكتب قبل بداية الشهر"),
        ["مدير", "المكتب"]
    );
    // And nothing of a text that has no bold word.
    correct(&mut doc, ARABIC, "الموقعة", "الأولى");
    assert!(bold(&mut doc, "تكتب النسخة الأولى نموذج ترسل").is_empty());
}

#[test]
fn a_new_word_has_the_colour_of_the_one_it_stands_for() {
    const BLACK: &str = "000000";
    const RED: &str = "C00000";
    const BLUE: &str = "0000EE";
    let mut doc = page();
    assert_eq!(
        colours(&mut doc, "due: 12,750.00 riyals before"),
        [BLACK, RED, BLACK, BLACK],
        "the sample"
    );
    correct(&mut doc, ENGLISH, "riyals", "dollars");
    assert_eq!(
        colours(&mut doc, "due: 12,750.00 dollars before"),
        [BLACK, RED, BLACK, BLACK]
    );
    correct(&mut doc, ENGLISH, "Warning:", "Note:");
    assert_eq!(
        looks(&mut doc, ENGLISH, "Note: closed"),
        [("Note:", true, RED), ("closed", false, BLACK)].map(|(word, bold, color)| {
            let family = "Inter".into();
            let color = color.into();
            let look = Look {
                family,
                bold,
                color,
            };
            (word.to_string(), look)
        })
    );
    correct(&mut doc, ENGLISH, "regional", "local");
    assert_eq!(
        colours(&mut doc, "copy the local office today"),
        [BLACK, BLACK, BLUE, BLUE, BLACK]
    );
}

#[test]
fn a_typewriter_word_stays_in_its_face() {
    let mut doc = page();
    let families = |doc: &mut Document, words: &str| -> Vec<String> {
        let looks = looks(doc, ENGLISH, words);
        looks.into_iter().map(|(_, look)| look.family).collect()
    };
    correct(&mut doc, ENGLISH, "reference", "number");
    let want = ["Inter", "Liberation Mono", "Inter"];
    assert_eq!(families(&mut doc, "number INV-2041 page"), want);
    // Corrected itself, by letters its font has.
    correct(&mut doc, ENGLISH, "INV-2041", "INV-2014");
    assert_eq!(families(&mut doc, "number INV-2014 page"), want);
}

type Rect = [f64; 4];

/// Where the links of a page are that go to `to`.
fn links(doc: &mut Document, page: usize, to: &str) -> Vec<Rect> {
    let said = ask(doc, "links.list", json!({"page": page}));
    let all = said["links"].as_array().unwrap().iter();
    let to = format!("https://example.org/{to}");
    all.filter(|link| link["to"]["uri"] == to)
        .map(|link| [0, 1, 2, 3].map(|k| link["rect"][k].as_f64().unwrap()))
        .collect()
}

/// From where to where `words` stand in the line that has them, and its
/// middle.
fn place(doc: &Document, page: usize, words: &str) -> (f64, f64, f64) {
    for line in doc.text_lines(page).unwrap() {
        let Some(at) = line.text.find(words) else {
            continue;
        };
        let from = line.text[..at].chars().count();
        let spans = &line.spans[from..from + words.chars().count()];
        let left = spans.iter().map(|s| s.0).fold(f32::MAX, f32::min);
        let right = spans.iter().map(|s| s.1).fold(f32::MIN, f32::max);
        let middle = line.y + line.height / 2.0;
        return (left.into(), right.into(), middle.into());
    }
    panic!("no {words:?} on the page");
}

/// The link lies over these words, and over no others.
#[track_caller]
fn assert_over(doc: &Document, page: usize, [x, y, w, h]: Rect, words: &str) {
    let (left, right, middle) = place(doc, page, words);
    assert!(
        (x - left).abs() < 1.5 && (x + w - right).abs() < 1.5 && y < middle && middle < y + h,
        "{words:?} from {left} to {right} at {middle}, the link {:?}",
        [x, y, w, h]
    );
}

#[test]
fn a_link_goes_where_its_words_go() {
    let mut doc = page();
    let was = links(&mut doc, ENGLISH, "region");
    assert_over(&doc, ENGLISH, was[0], "regional office");
    correct(&mut doc, ENGLISH, "signed", "stamped and dated");
    let is = links(&mut doc, ENGLISH, "region");
    assert_eq!(is.len(), 1);
    assert_over(&doc, ENGLISH, is[0], "regional office");
    assert!((is[0][3] - was[0][3]).abs() < 0.3, "{is:?}, {was:?}");
    // Its own word is another one, and it is saved.
    correct(&mut doc, ENGLISH, "regional", "main");
    doc = open(doc.save().unwrap());
    let is = links(&mut doc, ENGLISH, "region");
    assert_eq!(is.len(), 1);
    assert_over(&doc, ENGLISH, is[0], "main office");
    // The words are moved.
    let (text, _) = text_with(&doc, ENGLISH, "main office");
    doc.move_text(ENGLISH, text, (20.0, 7.0)).unwrap();
    let moved = links(&mut doc, ENGLISH, "region");
    assert!((moved[0][0] - is[0][0] - 20.0).abs() < 0.1);
    assert!((moved[0][1] - is[0][1] - 7.0).abs() < 0.1);
    // And taken off.
    let (text, _) = text_with(&doc, ENGLISH, "main office");
    doc.delete_text(ENGLISH, text).unwrap();
    assert!(links(&mut doc, ENGLISH, "region").is_empty());
}

#[test]
fn an_arabic_link_goes_where_its_words_go() {
    let mut doc = page();
    assert_over(
        &doc,
        ARABIC,
        links(&mut page(), ARABIC, "ar")[0],
        "نموذج الطلب",
    );
    correct(&mut doc, ARABIC, "الموقعة", "الأولى الجديدة");
    let is = links(&mut doc, ARABIC, "ar");
    assert_eq!(is.len(), 1);
    assert_over(&doc, ARABIC, is[0], "نموذج الطلب");
}

#[test]
fn a_link_of_two_lines_has_a_place_on_each() {
    let mut doc = page();
    let was = links(&mut doc, ENGLISH, "desk");
    assert_eq!(was.len(), 2);
    assert_over(&doc, ENGLISH, was[0], "front desk of");
    assert_over(&doc, ENGLISH, was[1], "the main hall");
    // All of it goes further along, and some of it to the next line.
    correct(&mut doc, ENGLISH, "writes to", "writes a few words to");
    let is = links(&mut doc, ENGLISH, "desk");
    for word in ["front", "desk", "main"] {
        let (left, right, middle) = place(&doc, ENGLISH, word);
        let over = |[x, y, w, h]: &Rect| {
            *x < left + 1.0 && right - 1.0 < x + w && *y < middle && middle < y + h
        };
        assert!(is.iter().any(over), "{word:?} is under none of {is:?}");
    }
    for word in ["writes", "before"] {
        let (left, right, middle) = place(&doc, ENGLISH, word);
        let on = |[x, y, w, h]: &Rect| {
            (x..=&(x + w)).contains(&&((left + right) / 2.0)) && *y < middle && middle < y + h
        };
        assert!(!is.iter().any(on), "{word:?} is no part of the link {is:?}");
    }
}

#[test]
fn a_link_goes_with_the_word_it_was_on_and_no_neighbour_gets_it() {
    let mut doc = page();
    correct(&mut doc, ENGLISH, " the regional office", "");
    assert!(links(&mut doc, ENGLISH, "region").is_empty());
    // The others are where they were.
    assert_eq!(
        links(&mut doc, ENGLISH, "desk"),
        links(&mut page(), ENGLISH, "desk")
    );
}

/// All a text says is the link: a word typed before it or after it is no part
/// of it, and nothing is once it says something else (row L131).
#[test]
fn a_word_typed_beside_a_link_is_no_part_of_it() {
    for (page_no, to, before, after, words, new) in [
        (
            ENGLISH,
            "region",
            "Send a signed copy to the ",
            " today",
            "regional office",
            "Lunch is served at noon",
        ),
        (
            ARABIC,
            "ar",
            "تكتب النسخة الموقعة على ",
            " ثم ترسل",
            "نموذج الطلب",
            "يغلق المكتب يوم الجمعة",
        ),
    ] {
        let (first, last) = if page_no == ARABIC {
            ("افتح", "فورا")
        } else {
            ("Open", "soon")
        };
        let mut doc = page();
        let all = format!("{before}{words}{after}");
        correct(&mut doc, page_no, &all, words);
        for said in [format!("{words} {last}"), format!("{first} {words}")] {
            let mut doc = open(doc.save().unwrap());
            correct(&mut doc, page_no, words, &said);
            let is = links(&mut doc, page_no, to);
            assert_eq!(is.len(), 1, "{said}");
            assert_over(&doc, page_no, is[0], words);
        }
        correct(&mut doc, page_no, words, new);
        assert!(links(&mut doc, page_no, to).is_empty(), "{new}");
    }
}

#[test]
fn a_button_stays_what_one_presses() {
    let mut doc = page();
    let was = links(&mut doc, ENGLISH, "pay");
    correct(&mut doc, ENGLISH, "Pay the bill", "Pay this");
    assert_eq!(links(&mut doc, ENGLISH, "pay"), was);
}
