//! Lines that mix Arabic and Latin words are read in the order they were typed.
//!
//! «استخدام Microsoft Teams» looks the same in a text that runs from right to
//! left and in one that runs from left to right, and a page does not say which
//! it is. ZOOD took the way of the letter that stands first, so an Arabic line
//! that begins with the name of a program was read from its end, and so was an
//! English line that ends in an Arabic word: copied, searched, spoken, in Word
//! and in Edit, the words came in an order nobody had typed (2027-01-01).
use serde_json::{json, Value};
use warraq_core::Document;

/// What the office papers are set in.
const PLEX: &[u8] = include_bytes!("../../../../tests/fonts/IBMPlexSansArabic-Regular.ttf");
const PAPERS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../tests/fixtures/mixed-lines/office-papers"
);

/// What was typed on the page: what it is, which way it runs, its words.
struct Typed {
    page: usize,
    what: String,
    way: String,
    text: String,
}

fn typed() -> Vec<Typed> {
    let text = std::fs::read_to_string(format!("{PAPERS}.txt")).unwrap();
    let typed: Vec<Typed> = (text.lines())
        .map(|line| {
            let mut parts = line.split('\t');
            let mut next = || parts.next().unwrap().to_string();
            let (page, what, way) = (next().parse().unwrap(), next(), next());
            let text = parts.collect::<Vec<_>>().join(" ");
            Typed {
                page,
                what,
                way,
                text,
            }
        })
        .collect();
    assert_eq!(typed.len(), 227);
    typed
}

fn papers() -> Document {
    Document::open(std::fs::read(format!("{PAPERS}.pdf")).unwrap(), None).unwrap()
}

/// Every text that is not among those read from its page.
fn missing(typed: &[Typed], read: impl Fn(&Typed) -> bool) -> Vec<String> {
    (typed.iter().filter(|typed| !read(typed)))
        .map(|t| format!("page {}, {}, {}: {}", t.page, t.what, t.way, t.text))
        .collect()
}

#[test]
fn every_line_of_an_office_paper_is_read_as_it_was_typed() {
    let (doc, typed) = (papers(), typed());
    let pages: Vec<Vec<String>> = (0..doc.page_count())
        .map(|page| {
            let lines = doc.text_lines(page).unwrap().into_iter();
            lines.map(|line| line.text.trim().to_string()).collect()
        })
        .collect();
    let wrong = missing(&typed, |typed| {
        let lines = &pages[typed.page];
        if typed.what == "text" {
            return lines.join(" ").contains(&typed.text);
        }
        lines.contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

/// The same in Edit, which shows a paragraph to be changed, and writes it again
/// from what it read.
#[test]
fn every_text_of_an_office_paper_is_opened_in_edit_as_it_was_typed() {
    let (doc, typed) = (papers(), typed());
    let pages: Vec<Vec<String>> = (0..doc.page_count())
        .map(|page| {
            let texts = doc.paragraphs(page).unwrap().into_iter();
            texts.map(|text| text.text.replace('\n', " ")).collect()
        })
        .collect();
    let wrong = missing(&typed, |typed| {
        typed.what == "row" || pages[typed.page].contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

fn call(doc: &mut Document, op: &str, args: Value, font: bool) {
    let font = font.then(|| PLEX.to_vec()).into_iter().collect();
    doc.call(op, &args.to_string(), font).unwrap();
}

/// What is found in each of them, four at once.
fn by_threads<T: Sync>(all: &[T], find: impl Fn(&T) -> Vec<String> + Sync) -> Vec<String> {
    let find = &find;
    std::thread::scope(|scope| {
        let threads: Vec<_> = (0..4)
            .map(|k| scope.spawn(move || all.iter().skip(k).step_by(4).flat_map(find).collect()))
            .collect();
        let found = threads.into_iter().map(|thread| thread.join().unwrap());
        found.collect::<Vec<Vec<String>>>().concat()
    })
}

/// Letters of one kind that stand together, a number or one sign; where their
/// line stands, and from where to where on it they are.
#[derive(Debug, Clone)]
struct Seen {
    letters: String,
    down: f32,
    from: f32,
    to: f32,
}

impl Seen {
    /// Whether these are the same, at the same place.
    fn stayed(&self, now: &Seen) -> bool {
        let close = |a: f32, b: f32| (a - b).abs() <= 1.0;
        self.letters == now.letters
            && close(self.down, now.down)
            && close(self.from, now.from)
            && close(self.to, now.to)
    }
}

/// What kind of letter it is: Arabic, Latin, a digit; none for a sign.
fn kind(c: char) -> Option<u8> {
    match c {
        '\u{064B}'..='\u{0652}' => Some(0),
        '0'..='9' | '٠'..='٩' => Some(2),
        _ if !c.is_alphabetic() => None,
        _ if warraq_text::is_rtl_char(c) => Some(0),
        _ => Some(1),
    }
}

/// What is seen on a page, and where.
fn seen(doc: &Document, page: usize) -> Vec<Seen> {
    let mut seen: Vec<Seen> = vec![];
    for line in doc.text_lines(page).unwrap() {
        assert_eq!(line.text.chars().count(), line.spans.len());
        let mut last = None;
        for (c, (from, to)) in line.text.chars().zip(line.spans) {
            let of = kind(c);
            match seen.last_mut().filter(|_| of.is_some() && last == of) {
                Some(group) => {
                    group.letters.push(c);
                    (group.from, group.to) = (group.from.min(from), group.to.max(to));
                }
                None if c == ' ' => {}
                None => seen.push(Seen {
                    letters: c.to_string(),
                    down: line.y + line.height,
                    from,
                    to,
                }),
            }
            last = of;
        }
    }
    seen
}

/// A text written again as it was read looks as it did: whatever word of it is
/// corrected, the others stay where they are. A row that begins with a Latin
/// word is a row of an Arabic paragraph all the same, and the `%` of `72.5%`
/// stands on the left of it after an Arabic word, as the browser set it.
#[test]
fn a_text_that_is_written_again_stays_as_it_was() {
    // Every third text of a page, each on a page of its own. Not the page of
    // tables: a column of one is a text here, whose rows may come closer.
    const TABLES: usize = 8;
    const SOME: usize = 3;
    let moved = |page: usize| -> Vec<String> {
        let doc = papers();
        let before = seen(&doc, page);
        let texts = doc.paragraphs(page).unwrap();
        let some = texts.iter().enumerate().skip(page % SOME).step_by(SOME);
        let mut moved = vec![];
        for (para, text) in some {
            let mut doc = papers();
            let args = json!({"page": page, "para": para, "text": text.text});
            call(&mut doc, "text.replace", args, true);
            let after = seen(&doc, page);
            let gone = before
                .iter()
                .filter(|was| !after.iter().any(|is| was.stayed(is)));
            let gone: Vec<&str> = gone.map(|was| was.letters.as_str()).collect();
            if !gone.is_empty() || before.len() != after.len() {
                moved.push(format!("page {page}, {}: {gone:?} moved", text.text));
            }
            let again = doc.paragraphs(page).unwrap();
            if !again.iter().any(|now| now.text == text.text) {
                moved.push(format!("page {page}, {}: is not read so again", text.text));
            }
        }
        moved
    };
    let pages: Vec<usize> = (0..papers().page_count()).collect();
    let moved = by_threads(&pages, |page| match *page {
        TABLES => vec![],
        page => moved(page),
    });
    assert!(moved.is_empty(), "{} texts: {moved:#?}", moved.len());
}

/// Words typed on a page run the way of their first letter, as they did in the
/// box they were typed in, and are read so: in Edit, and by everything that
/// reads the page.
#[test]
fn words_typed_on_a_page_are_read_as_they_were_typed() {
    // In an English text «2021 عام» looks the same, and that is what is read.
    const LOOKS_LIKE_ANOTHER: &str = "AWS Certified Solutions Architect عام 2021";
    const A_PAGE: usize = 25;
    let wrong = |some: &[Typed]| -> Vec<String> {
        let mut doc = papers();
        let page = json!({"at": 0, "like": 0});
        call(&mut doc, "pages.insert_blank", page, false);
        for (k, typed) in some.iter().enumerate() {
            let first = typed.text.chars().find(|c| c.is_alphabetic());
            let from_right = first.is_some_and(warraq_text::is_rtl_char);
            let args = json!({
                "page": 0, "x": if from_right { 440.0 } else { 25.0 },
                "y": 20.0 + 24.0 * k as f32, "size": 9.0, "text": typed.text,
            });
            call(&mut doc, "text.add", args, true);
        }
        let texts = doc.paragraphs(0).unwrap().into_iter().map(|text| text.text);
        let (lines, texts) = (doc.text_lines(0).unwrap(), texts.collect::<Vec<_>>());
        let mut wrong = vec![];
        for Typed { text, .. } in some {
            let in_edit = texts.contains(text);
            let on_page = lines.iter().any(|line| line.text == *text);
            if !(in_edit && on_page) {
                wrong.push(format!("{text}: in Edit {in_edit}, on the page {on_page}"));
            }
        }
        wrong
    };
    let lines: Vec<Typed> = (typed().into_iter())
        .filter(|typed| typed.what == "line" && typed.text != LOOKS_LIKE_ANOTHER)
        .collect();
    let wrong = by_threads(&lines.chunks(A_PAGE).collect::<Vec<_>>(), |some| {
        wrong(some)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}
