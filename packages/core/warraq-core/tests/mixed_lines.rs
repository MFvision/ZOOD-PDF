//! Lines that mix Arabic and Latin words are read in the order they were typed.
//!
//! «استخدام Microsoft Teams» looks the same in a text that runs from right to
//! left and in one that runs from left to right, and a page does not say which
//! it is. ZOOD took the way of the letter that stands first, so an Arabic line
//! that begins with the name of a program was read from its end, and so was an
//! English line that ends in an Arabic word: copied, searched, spoken, in Word
//! and in Edit, the words came in an order nobody had typed (2027-01-01).
//!
//! A contract in two languages has its English beside its Arabic: each half of
//! a row runs its own way, and is changed in Edit as a text that does.
use serde_json::{json, Value};
use warraq_core::Document;
use warraq_text::Direction;

/// What the papers are set in, but for two sheets of the second.
const PLEX: &[u8] = include_bytes!("../../../../tests/fonts/IBMPlexSansArabic-Regular.ttf");
/// A face without an Arabic letter.
const INTER: &[u8] = include_bytes!("../../../../tests/fonts/Inter-Variable.ttf");
const FOLDER: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../tests/fixtures/mixed-lines"
);
const PAPERS: &str = "office-papers";
const TWO_LANGUAGES: &str = "two-languages";
const NUMBERS: &str = "numbers";
const SET_FROM_THE_LEFT: &str = "set-from-the-left";
const ARABIC_SIGNS: &str = "arabic-signs";

/// What was typed on the page: what it is, which way it runs, its words.
struct Typed {
    page: usize,
    what: String,
    way: String,
    text: String,
}

fn typed(name: &str) -> Vec<Typed> {
    let text = std::fs::read_to_string(format!("{FOLDER}/{name}.txt")).unwrap();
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
    let texts = match name {
        PAPERS => 227,
        NUMBERS => 192,
        SET_FROM_THE_LEFT => 105,
        ARABIC_SIGNS => 27,
        _ => 146,
    };
    assert_eq!(typed.len(), texts);
    typed
}

fn open(name: &str) -> Document {
    Document::open(std::fs::read(format!("{FOLDER}/{name}.pdf")).unwrap(), None).unwrap()
}

/// Every text that is not among those read from its page.
fn missing(typed: &[Typed], read: impl Fn(&Typed) -> bool) -> Vec<String> {
    (typed.iter().filter(|typed| !read(typed)))
        .map(|t| format!("page {}, {}, {}: {}", t.page, t.what, t.way, t.text))
        .collect()
}

/// The lines of each page.
fn lines_of(doc: &Document) -> Vec<Vec<String>> {
    (0..doc.page_count())
        .map(|page| {
            let lines = doc.text_lines(page).unwrap().into_iter();
            lines.map(|line| line.text.trim().to_string()).collect()
        })
        .collect()
}

#[test]
fn every_line_of_an_office_paper_is_read_as_it_was_typed() {
    let (doc, typed) = (open(PAPERS), typed(PAPERS));
    let pages = lines_of(&doc);
    let wrong = missing(&typed, |typed| {
        let lines = &pages[typed.page];
        if typed.what == "text" {
            return lines.join(" ").contains(&typed.text);
        }
        lines.contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

/// «16 GB» in the cell of an Arabic table is seen as "GB 16". What stands over
/// and under it tells which way the cell runs, or it is known for what it is.
#[test]
fn what_is_measured_in_a_table_is_read_as_it_was_typed() {
    let pages = lines_of(&open(TWO_LANGUAGES));
    let wrong = missing(&typed(TWO_LANGUAGES), |typed| {
        typed.what == "half" || pages[typed.page].contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

/// "055 555 1234" alone in a cell of an Arabic table is seen as "1234 555 055",
/// and the "1-" of an item, apart from its words, as "-1". A sheet sets its
/// numbers from the left there, and most of them tell that.
#[test]
fn a_number_that_stands_by_itself_is_read_as_it_was_typed() {
    let pages = lines_of(&open(NUMBERS));
    let wrong = missing(&typed(NUMBERS), |typed| {
        let blanks = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        let lines = &pages[typed.page];
        lines.iter().any(|line| blanks(line) == typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

/// A careful writer sets "050 555 0134" from the left in an Arabic page, and the
/// foot of a letter has its addresses at the left edge. They were read from
/// their other end for a day: the number because its last group begins with a 0
/// as well, the addresses for the edge they begin at.
#[test]
fn what_an_arabic_page_has_set_from_the_left_is_read_as_it_was_typed() {
    let pages = lines_of(&open(SET_FROM_THE_LEFT));
    let wrong = missing(&typed(SET_FROM_THE_LEFT), |typed| {
        pages[typed.page].contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}

/// "Word؛ Excel؛ PowerPoint" in an Arabic line was read from its other end:
/// «؛» and «؟» were taken for signs that go with the names on both sides, as
/// «،» does. A word corrected in such a line leaves the names where they are.
#[test]
fn latin_names_with_an_arabic_sign_between_them_keep_their_order() {
    let pages = lines_of(&open(ARABIC_SIGNS));
    let wrong = missing(&typed(ARABIC_SIGNS), |typed| {
        pages[typed.page].contains(&typed.text)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
    let texts = |page| 0..open(ARABIC_SIGNS).paragraphs(page).unwrap().len();
    let all: Vec<(usize, usize)> = (0..2)
        .flat_map(|page| texts(page).map(move |para| (page, para)))
        .collect();
    let moved = by_threads(&all, |&(page, para)| {
        changed(&mut open(ARABIC_SIGNS), page, para)
    });
    assert!(moved.is_empty(), "{} texts: {moved:#?}", moved.len());
}

/// Word and a browser would show such a number from its other end after an Arabic
/// word, so an export is told which stand from the left (L129), and that no other
/// does.
#[test]
fn an_export_is_told_which_numbers_stand_from_the_left() {
    let mut doc = open(SET_FROM_THE_LEFT);
    let args = json!({"page": 0}).to_string();
    let reply = doc.call("export.lines", &args, vec![]).unwrap();
    let reply: Value = serde_json::from_str(&reply.json).unwrap();
    let told: Vec<String> = (reply["lines"].as_array().unwrap().iter())
        .flat_map(|line| {
            let text: Vec<u16> = line["text"].as_str().unwrap().encode_utf16().collect();
            let numbers = line["numbers"].as_array().cloned().unwrap_or_default();
            let at = |n: &Value| n.as_u64().unwrap() as usize;
            let number = move |n: Value| String::from_utf16(&text[at(&n[0])..at(&n[1])]).unwrap();
            numbers.into_iter().map(number)
        })
        .collect();
    for number in ["050 555 0134", "+966 50 555 0134", "(011) 465-0134"] {
        assert!(told.iter().any(|t| t == number), "{number}: {told:?}");
    }
    let plain = |t: &&String| t.chars().all(|c| c.is_ascii_digit() || "/:.,".contains(c));
    assert_eq!(told.iter().find(plain), None, "needs telling nothing");
}

/// The date at the head of an Arabic speech stands at its right edge, as the
/// lines over and under it do. It is drawn in one go in any text, which says
/// nothing of its side: in Word it came out at the left.
#[test]
fn a_date_alone_on_its_line_runs_as_the_lines_about_it_do() {
    let name = "../../corpus/arabic/realworld/A_worldbank_malpass_g7_briefing_AR_word2016_pdftools";
    let lines = open(name).text_lines(0).unwrap();
    let date = lines.iter().find(|line| line.text == "06/13/2021").unwrap();
    assert_eq!(date.direction, Direction::Rtl);
}

/// The English of a contract beside its Arabic, and the two labels of a form:
/// each is one text, and runs its own way, whichever way the row is read.
#[test]
fn each_half_of_a_row_in_two_languages_runs_its_own_way_in_edit() {
    let doc = open(TWO_LANGUAGES);
    let pages: Vec<Vec<(String, &str)>> = (0..doc.page_count())
        .map(|page| {
            let way = |way| if way == Direction::Rtl { "rtl" } else { "ltr" };
            let texts = doc.paragraphs(page).unwrap().into_iter();
            texts
                .map(|text| (text.text.replace('\n', " "), way(text.direction)))
                .collect()
        })
        .collect();
    let wrong = missing(&typed(TWO_LANGUAGES), |typed| {
        let is_it = |(text, way): &(String, &str)| {
            *text == typed.text && (typed.way == "any" || typed.way == *way)
        };
        typed.what != "half" || pages[typed.page].iter().any(is_it)
    });
    assert!(wrong.is_empty(), "{} do not: {wrong:#?}", wrong.len());
}

/// The same in Edit, which shows a paragraph to be changed, and writes it again
/// from what it read.
#[test]
fn every_text_of_an_office_paper_is_opened_in_edit_as_it_was_typed() {
    let (doc, typed) = (open(PAPERS), typed(PAPERS));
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

/// What is not as it was when a text is written again as it was read.
fn changed(doc: &mut Document, page: usize, para: usize) -> Vec<String> {
    let before = seen(doc, page);
    let text = doc.paragraphs(page).unwrap()[para].text.clone();
    let args = json!({"page": page, "para": para, "text": text});
    call(doc, "text.replace", args, true);
    let after = seen(doc, page);
    let gone = (before.iter()).filter(|was| !after.iter().any(|is| was.stayed(is)));
    let gone: Vec<&str> = gone.map(|was| was.letters.as_str()).collect();
    let mut changed = vec![];
    if !gone.is_empty() || before.len() != after.len() {
        changed.push(format!("page {page}, {text}: {gone:?} moved"));
    }
    let again = doc.paragraphs(page).unwrap();
    if !again.iter().any(|now| now.text == text) {
        changed.push(format!("page {page}, {text}: is not read so again"));
    }
    changed
}

/// A text written again as it was read looks as it did: whatever word of it is
/// corrected, the others stay where they are. A row that begins with a Latin
/// word is a row of an Arabic paragraph all the same, and the `%` of `72.5%`
/// stands on the left of it after an Arabic word, as the browser set it.
#[test]
fn a_text_that_is_written_again_stays_as_it_was() {
    // Every so many of a page, each on a page of its own.
    const SOME: usize = 3;
    // Not the page of tables: a column of one is a text here, whose rows may
    // come closer.
    const TABLES: usize = 8;
    let papers = (0..open(PAPERS).page_count()).filter(|page| *page != TABLES);
    let mut all: Vec<(&str, usize)> = papers.map(|page| (PAPERS, page)).collect();
    // A contract, a form, and what is measured in tables and alone. Not the
    // other contract, whose texts of two lines are set out to both their edges,
    // and not the form in letters that are drawings.
    all.extend([0, 2, 4, 5, 6].map(|page| (TWO_LANGUAGES, page)));
    let moved = by_threads(&all, |&(name, page)| {
        let texts = open(name).paragraphs(page).unwrap().len();
        let some = (page % SOME..texts).step_by(SOME);
        some.flat_map(|para| changed(&mut open(name), page, para))
            .collect()
    });
    assert!(moved.is_empty(), "{} texts: {moved:#?}", moved.len());
}

/// Words in one language in the place of words in the other start where those
/// did, run their own way, and are read so: a contract that is translated.
#[test]
fn a_sentence_in_the_place_of_one_in_the_other_language_runs_its_own_way() {
    const ENGLISH: &str = "The visitor signs here, in both copies. A third one is not needed.";
    const ARABIC: &str = "يوقع الزائر هنا، في النسختين. ولا حاجة إلى نسخة ثالثة.";
    let text_at = |doc: &Document, text: &str| {
        let texts = doc.paragraphs(0).unwrap();
        texts
            .iter()
            .position(|now| now.text.replace('\n', " ") == text)
    };
    for (was, now) in [("يدفع الطرف الأول", ENGLISH), ("The First Party", ARABIC)] {
        let mut doc = open(TWO_LANGUAGES);
        let texts = doc.paragraphs(0).unwrap();
        let para = texts.iter().position(|text| text.text.starts_with(was));
        let args = json!({"page": 0, "para": para.unwrap(), "text": now});
        call(&mut doc, "text.replace", args, true);
        let para = text_at(&doc, now).expect("it is read as it was typed");
        // And after it was moved, and written again.
        let args = json!({"page": 0, "para": para, "by": [0.0, 90.0]});
        call(&mut doc, "text.move", args, false);
        let para = text_at(&doc, now).expect("it is read as it was typed after a move");
        assert_eq!(changed(&mut doc, 0, para), [""; 0]);
    }
}

/// «32 GB» in the place of «16 GB» in the cell of an Arabic table is seen as
/// "GB 32": as the others of its column are.
#[test]
fn a_size_in_the_place_of_another_runs_as_that_did() {
    let mut doc = open(TWO_LANGUAGES);
    const PAGE: usize = 4;
    for (was, now) in [("16 GB", "32 GB"), ("12 March 2026", "3 May 2027")] {
        let texts = doc.paragraphs(PAGE).unwrap();
        let para = texts.iter().position(|text| text.text == was).unwrap();
        let args = json!({"page": PAGE, "para": para, "text": now});
        call(&mut doc, "text.replace", args, true);
        let texts = doc.paragraphs(PAGE).unwrap();
        assert!(texts.iter().any(|text| text.text == now), "{now}");
        let lines = doc.text_lines(PAGE).unwrap().into_iter();
        let line = lines
            .into_iter()
            .find(|line| line.text.ends_with(now))
            .unwrap();
        let first = line.text.chars().count() - now.chars().count();
        let (number, letter) = (line.spans[first].0, line.spans[line.spans.len() - 1].0);
        assert!(number > letter, "{now}: {number} {letter}");
    }
}

/// What the box needs to know that a person types in over the page: an English
/// sentence that takes the place of a text has its full stop where `text.room`
/// says it will have it, after its last word or, as in a cell of an Arabic
/// table, before the first.
#[test]
fn which_way_a_new_sentence_will_run_is_told_before_it_is_written() {
    const NOW: &str = "It ends here.";
    let (mut own, mut as_set) = (0, 0);
    for (file, page) in [(PAPERS, 0), (TWO_LANGUAGES, 4)] {
        for para in (0..open(file).paragraphs(page).unwrap().len()).step_by(3) {
            let mut doc = open(file);
            let direction = doc.paragraphs(page).unwrap()[para].direction;
            let which = json!({"page": page, "para": para});
            let said = doc.call("text.room", &which.to_string(), vec![]).unwrap();
            let said: Value = serde_json::from_str(&said.json).unwrap();
            let told = said["runsAsSet"] == true;
            let args = json!({"page": page, "para": para, "text": NOW});
            call(&mut doc, "text.replace", args, true);
            let lines = doc.text_lines(page).unwrap();
            let Some((line, at)) =
                (lines.iter()).find_map(|line| Some((line, line.text.find("It ends here")?)))
            else {
                continue;
            };
            let first = line.text[..at].chars().count();
            let stop = line.text.chars().position(|c| c == '.');
            let Some(stop) = stop.filter(|_| line.text.matches('.').count() == 1) else {
                continue;
            };
            let after = line.spans[stop].0 > line.spans[first].0;
            let way = match told {
                true => direction,
                false => Direction::Ltr,
            };
            assert_eq!(after, way == Direction::Ltr, "{file} {page} {para} {told}");
            if direction == Direction::Rtl {
                *(if told { &mut as_set } else { &mut own }) += 1;
            }
        }
    }
    assert!(own > 5 && as_set > 2, "{own} {as_set}");
}

/// An English sentence that takes the place of an Arabic one in a face that has
/// no Arabic letter is as large as that was: the empty boxes such a face has for
/// them say nothing of its width, and it was set at three quarters of its size.
#[test]
fn a_sentence_in_another_script_is_as_large_as_the_one_it_replaces() {
    let sizes = |line: &str, font: &[u8]| {
        let mut doc = open(PAPERS);
        let texts = doc.paragraphs(0).unwrap();
        let para = texts.iter().position(|text| text.text == line).unwrap();
        let had = texts[para].font_size;
        let args = json!({"page": 0, "para": para, "text": "It ends here."});
        let args = args.to_string();
        doc.call("text.replace", &args, vec![font.to_vec()])
            .unwrap();
        let texts = doc.paragraphs(0).unwrap();
        let now = texts.iter().find(|text| text.text == "It ends here.");
        (had, now.unwrap().font_size)
    };
    for line in [
        "نسبة إنجاز المشروع 72.5% في نهاية Q3.",
        "اسم المستخدم (User name)",
    ] {
        let (had, now) = sizes(line, INTER);
        assert!((had - now).abs() < 0.05, "{line}: {had} {now}");
    }
    // One that has all but a name of it is matched as before.
    let (had, now) = sizes("هل يدعم النظام PDF؟", PLEX);
    assert!((had - now).abs() < 0.05, "{had} {now}");
}

/// The number of an item that is corrected is read as it was typed, its bracket
/// too. And where the words are corrected beside which it stands apart, it is
/// the number of an Arabic item still, not "-1".
#[test]
fn an_item_whose_number_stands_apart_stays_one_when_it_is_corrected() {
    const PAGE: usize = 4;
    let texts_of = |doc: &Document| -> Vec<String> {
        let texts = doc.paragraphs(PAGE).unwrap().into_iter();
        texts.map(|text| text.text).collect()
    };
    // What is corrected is the first such text from the one before on.
    let wrong = by_threads(
        &[
            ("1)", "1)", "4)"),
            ("1)", "2)", "2)"),
            ("1-", "1-", "5-"),
            ("1-", "القتل العمد؛", "القتل؛"),
        ],
        |(from, was, now)| {
            let mut doc = open(NUMBERS);
            let before = texts_of(&doc);
            let from = before.iter().position(|text| text == from).unwrap();
            let after = before[from..].iter().position(|text| text == was);
            let para = from + after.unwrap();
            let args = json!({"page": PAGE, "para": para, "text": now});
            call(&mut doc, "text.replace", args, true);
            let texts = texts_of(&doc);
            let gone = before
                .iter()
                .filter(|text| text != was && !texts.contains(text));
            let mut wrong: Vec<String> = gone.cloned().collect();
            if !texts.iter().any(|text| text == now) {
                wrong.push(now.to_string());
            }
            wrong
                .iter()
                .map(|text| format!("{now} for {was}: {text} is not read"))
                .collect()
        },
    );
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// Chrome and Edge put a line of Arabic in the order it is read and turn every
/// sign of it round, as they have to with what Word writes: a sign is named in
/// the file as it is seen, not as it was typed.
#[test]
fn the_signs_of_a_written_text_are_named_as_they_are_seen() {
    let mut doc = open(NUMBERS);
    let text = "(نص) «قول» 1)";
    let args = json!({"page": 0, "x": 300.0, "y": 20.0, "size": 12.0, "text": text});
    call(&mut doc, "text.add", args, true);
    let letters = doc.glyphs(0).unwrap().into_iter();
    let mut signs: Vec<(f32, String)> = letters
        .filter(|letter| letter.told.is_some())
        .filter_map(|letter| Some((letter.x, letter.text?)))
        .filter(|(_, sign)| "()«»".contains(sign.as_str()))
        .collect();
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let named: String = signs.into_iter().map(|(_, sign)| sign).collect();
    assert_eq!(named, "(«»()", "from left to right");
    let texts = doc.paragraphs(0).unwrap();
    assert!(texts.iter().any(|read| read.text == text));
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
        let mut doc = open(PAPERS);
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
    let lines: Vec<Typed> = (typed(PAPERS).into_iter())
        .filter(|typed| typed.what == "line" && typed.text != LOOKS_LIKE_ANOTHER)
        .collect();
    let wrong = by_threads(&lines.chunks(A_PAGE).collect::<Vec<_>>(), |some| {
        wrong(some)
    });
    assert!(wrong.is_empty(), "{} are not: {wrong:#?}", wrong.len());
}
