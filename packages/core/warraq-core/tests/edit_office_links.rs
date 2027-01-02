//! Correcting a text with a link in it on a page LibreOffice printed (row
//! L166). Its places to press do not lie close round the words as a browser's
//! do: that of a link's first row goes on to the edge of the text, and that of
//! a later row begins where the row above it ends.
//!
//! `tests/fixtures/edit/office-links.pdf` is such a page, and
//! `office-links-centred.pdf` one with its texts in the middle, or Arabic to
//! the left, where a later row's place begins at the edge of the text, far
//! before its words (row L225).
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};

const AMIRI: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Amiri-Regular.ttf");
const INTER: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Inter-Variable.ttf");

type Rect = [f64; 4];

fn page() -> Document {
    sample("office-links")
}

fn sample(name: &str) -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    open(std::fs::read(format!("{root}/edit/{name}.pdf")).unwrap())
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

/// The page once `new` stands in place of `old` in the text that has it,
/// saved and opened again.
#[track_caller]
fn corrected(old: &str, new: &str) -> Document {
    corrected_in(page(), old, new)
}

#[track_caller]
fn corrected_in(mut doc: Document, old: &str, new: &str) -> Document {
    let texts = doc.paragraphs(0).unwrap();
    let text = texts.iter().position(|t| t.text.contains(old)).unwrap();
    let said = texts[text].text.replacen(old, new, 1);
    let args = json!({"page": 0, "para": text, "text": said}).to_string();
    let font = if old.is_ascii() { INTER } else { AMIRI };
    match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![font.to_vec()]),
        reply => reply,
    }
    .unwrap();
    open(doc.save().unwrap())
}

fn links(doc: &mut Document, to: &str) -> Vec<Rect> {
    let said = doc.call("links.list", r#"{"page": 0}"#, vec![]).unwrap();
    let said: Value = serde_json::from_str(&said.json).unwrap();
    let to = format!("https://example.com/{to}");
    let all = said["links"].as_array().unwrap().iter();
    all.filter(|link| link["to"]["uri"] == to)
        .map(|link| [0, 1, 2, 3].map(|k| link["rect"][k].as_f64().unwrap()))
        .collect()
}

/// The words the places of a link lie over, letter by letter, row by row.
fn pressed(doc: &mut Document, to: &str) -> String {
    let places = links(doc, to);
    let mut out: Vec<String> = vec![];
    for line in doc.text_lines(0).unwrap() {
        let middle = f64::from(line.y + line.height / 2.0);
        let letters = line.text.chars().zip(&line.spans);
        let on: String = letters
            .filter(|(_, (x0, x1))| {
                let at = f64::from(x0 + x1) / 2.0;
                let mut rows = places.iter();
                rows.any(|[x, y, w, h]| (*x..x + w).contains(&at) && (*y..y + h).contains(&middle))
            })
            .map(|(c, _)| c)
            .collect();
        out.extend((!on.trim().is_empty()).then(|| on.trim().to_string()));
    }
    out.join(" ")
}

const ROWS: &str = "the revised schedule of quarterly safety inspections for warehouses";

#[test]
fn a_link_over_two_rows_goes_with_its_words() {
    assert_eq!(pressed(&mut page(), "rows"), ROWS, "the sample");
    for (old, new, want) in [
        ("every branch", "every single branch of ours", ROWS.into()),
        ("asks every branch", "asks all", ROWS.into()),
        ("ten days", "twelve days", ROWS.into()),
        ("revised", "final", ROWS.replace("revised", "final")),
        (
            "safety inspections",
            "fire drills",
            ROWS.replace("safety inspections", "fire drills"),
        ),
    ] {
        let mut doc = corrected(old, new);
        assert_eq!(pressed(&mut doc, "rows"), want, "{new:?} for {old:?}");
        // No row's place goes on over the white beside its words.
        for [x, y, w, h] in links(&mut doc, "rows") {
            let lines = doc.text_lines(0).unwrap();
            let row = lines.iter().find(|line| {
                let middle = f64::from(line.y + line.height / 2.0);
                (y..y + h).contains(&middle) && f64::from(line.x) < x + w
            });
            let end = row.map_or(0.0, |line| f64::from(line.x + line.width));
            assert!(x + w < end + 6.0, "to {} of {end}", x + w);
        }
    }
}

#[test]
fn an_arabic_link_over_two_rows_goes_with_its_words() {
    let all = "الجدول المعدل لجولات فحص السلامة الفصلية في المستودعات";
    assert_eq!(pressed(&mut page(), "ar-rows"), all, "the sample");
    for (old, new, want) in [
        ("كل فرع", "فروعها", all.to_string()),
        ("المعدل", "النهائي", all.replace("المعدل", "النهائي")),
    ] {
        let mut doc = corrected(old, new);
        assert_eq!(pressed(&mut doc, "ar-rows"), want, "{new:?} for {old:?}");
    }
}

/// The place of a word in a later row begins where the row above it ends.
#[test]
fn a_link_in_a_later_row_goes_with_its_word() {
    assert_eq!(pressed(&mut page(), "cell"), "الملاحظات", "the sample");
    let mut doc = corrected("الملاحظات", "الملاحظة");
    assert_eq!(pressed(&mut doc, "cell"), "الملاحظة");
}

/// A word typed beside a link is no part of it, in a list either, where the
/// blank after the bullet lies under the link's edge.
#[test]
fn a_word_typed_before_a_link_of_a_list_is_no_part_of_it() {
    for (old, new, to, want) in [
        (
            "Opening hours",
            "New opening hours",
            "hours",
            "opening hours",
        ),
        ("Opening", "See Opening", "hours", "Opening hours"),
        (
            "Opening hours",
            "Opening hours today",
            "hours",
            "Opening hours",
        ),
        ("Branch", "Our Branch", "branches", "Branch addresses"),
    ] {
        let mut doc = corrected(old, new);
        assert_eq!(pressed(&mut doc, to), want, "{new:?} for {old:?}");
    }
}

/// A link that is all its text says keeps it when a sign and a word come
/// after it, and a note's mark when a word comes between it and its own.
#[test]
fn a_link_of_one_word_or_less_is_not_lost() {
    for (old, new, to, want) in [
        ("handbook", "handbook, indeed", "alone", "handbook,"),
        ("report[7]", "report quickly [7]", "note", "[7]"),
        ("report[7]", "report [7] quickly", "note", "[7]"),
        ("report[7]", "reports[7]", "note", "[7]"),
        ("March", "May", "note", "[7]"),
    ] {
        let mut doc = corrected(old, new);
        assert_eq!(pressed(&mut doc, to), want, "{new:?} for {old:?}");
    }
}

/// A row that is a little too full takes it off all its blanks. The blanks of
/// words in the page's own font were left as they were, and the next word of
/// another colour stood on the last of them, up to close on the word before.
#[test]
fn the_blanks_of_a_full_row_stay_alike() {
    for (new, is_full) in [
        ("Guides", false),
        ("Guidelines,", false),
        ("Guideliness", true),
    ] {
        let doc = corrected("Guidelines", new);
        let lines = doc.text_lines(0).unwrap();
        let line = lines.iter().find(|line| line.text.contains(new)).unwrap();
        assert!(line.text.ends_with("in our handbook"), "{:?}", line.text);
        let letters: Vec<(char, (f32, f32))> =
            line.text.chars().zip(line.spans.iter().copied()).collect();
        let blanks: Vec<f32> = (letters.windows(3))
            .filter(|three| three[1].0 == ' ')
            .map(|three| three[2].1 .0 - three[0].1 .1)
            .collect();
        let (least, most) = (blanks.iter()).fold((f32::MAX, f32::MIN), |(least, most), blank| {
            (least.min(*blank), most.max(*blank))
        });
        assert!(most - least < 0.3, "{new:?}: {blanks:?}");
        assert_eq!(most < 3.0, is_full, "{new:?}: {blanks:?}");
    }
}

/// Where a text is set in the middle, or Arabic to the left, the place of each
/// later row begins at the edge of the text. Such a link stayed where it was,
/// and the words typed before it opened it (row L225).
#[test]
fn a_link_over_rows_in_the_middle_goes_with_its_words() {
    let rows = "the complete list of equipment kept in its rooms";
    let three = "the rules about entering the workshops, the stores and the yard, \
                 which the safety team wrote together with all of the branch managers";
    let arabic = "القائمة الكاملة للأجهزة الموجودة في جميع غرفه ومستودعاته";
    let middle = "قواعد الدخول إلى الورش والمستودعات والساحة الخارجية";
    for (to, want) in [
        ("rows", rows),
        ("three", three),
        ("ar-rows", arabic),
        ("ar-middle", middle),
    ] {
        let doc = &mut sample("office-links-centred");
        assert_eq!(pressed(doc, to), want, "the sample");
    }
    for (old, new, to, want) in [
        (
            "Every office",
            "Every single office of ours",
            "rows",
            rows.into(),
        ),
        ("Every office", "All", "rows", rows.into()),
        ("before the summer", "before", "rows", rows.into()),
        (
            "complete",
            "final",
            "rows",
            rows.replace("complete", "final"),
        ),
        (
            "its rooms",
            "all its large rooms",
            "rows",
            rows.replace("its rooms", "all its large rooms"),
        ),
        (
            "Visitors read",
            "New visitors of ours always read",
            "three",
            three.into(),
        ),
        ("stores", "shops", "three", three.replace("stores", "shops")),
        ("first.", "before they come in.", "three", three.into()),
        ("كل مكتب", "كل مكتب من مكاتبنا", "ar-rows", arabic.into()),
        (
            "الكاملة",
            "النهائية",
            "ar-rows",
            arabic.replace("الكاملة", "النهائية"),
        ),
        ("الزوار", "كل الزوار الجدد", "ar-middle", middle.into()),
    ] {
        let mut doc = corrected_in(sample("office-links-centred"), old, new);
        assert_eq!(pressed(&mut doc, to), want, "{new:?} for {old:?}");
        // None lies over the white beside the words any more.
        let lines = doc.text_lines(0).unwrap();
        for [x, y, w, h] in links(&mut doc, to) {
            let row = lines.iter().filter(|line| {
                let middle = f64::from(line.y + line.height / 2.0);
                (y..y + h).contains(&middle)
            });
            let (from, end) = row.fold((f64::MAX, 0.0_f64), |(from, end), line| {
                let (x, width) = (f64::from(line.x), f64::from(line.width));
                (from.min(x), end.max(x + width))
            });
            assert!(
                x > from - 7.0 && x + w < end + 7.0,
                "{new:?}: {x} to {}",
                x + w
            );
        }
    }
}

/// A button round the last row of a text in the middle has as much white
/// beside its words as such a link, but begins with no row above it: it is
/// drawn by the page and stays.
#[test]
fn a_button_round_a_row_in_the_middle_stays() {
    let mut doc = sample("office-links-centred");
    let button =
        r#"{"page": 0, "rect": [150, 162, 120, 20], "to": {"uri": "https://example.com/button"}}"#;
    doc.call("links.add", button, vec![]).unwrap();
    let were = links(&mut doc, "button");
    let mut doc = corrected_in(doc, "the last day of this month", "Monday");
    assert_eq!(links(&mut doc, "button"), were);
    assert_eq!(pressed(&mut doc, "card"), "call us");
}
