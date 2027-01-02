//! Correcting a word leaves every other word looking as it did: bold, leaning,
//! red, larger, in another face, raised off its line.
//!
//! Edit wrote a text again in what most of it is set in, all of it: one digit
//! corrected in "Date: 1 May 2027" and the bold "Date:" came back plain, and a
//! red figure came back black.
//!
//! `tests/fixtures/convert-quality/mixed-looks.pdf` has a paragraph with words
//! of each look, one with a raised 2, and a line of Arabic with a bold word
//! and a red one; `tests/fixtures/edit/line-ends.pdf` a letter with bold
//! labels; `tests/fixtures/mixed-lines/bold-numbers.pdf` Arabic lines with a
//! bold date, one with a bold day, and a telephone number with a line under it.
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn fixture(name: &str) -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    open(std::fs::read(format!("{root}/{name}")).unwrap())
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

fn mixed() -> Document {
    fixture("convert-quality/mixed-looks.pdf")
}

/// How a letter is drawn, as the exports say it.
#[derive(Debug, Clone, PartialEq)]
struct Look {
    family: String,
    bold: bool,
    leaning: bool,
    size: f64,
    color: String,
    raised: i64,
}

/// A word, and how each of its letters is drawn.
type Word = (String, Vec<Look>);

/// Which of the page's texts has `said` in it.
fn text_with(doc: &Document, page: usize, said: &str) -> usize {
    let texts = doc.paragraphs(page).unwrap();
    texts.iter().position(|t| t.text.contains(said)).unwrap()
}

/// The words of a text, as the page draws them.
fn words(doc: &mut Document, page: usize, text: usize) -> Vec<Word> {
    let (x, y, w, h) = doc.paragraphs(page).unwrap()[text].bbox;
    let args = json!({"page": page}).to_string();
    let reply = doc.call("export.lines", &args, vec![]).unwrap();
    let said: Value = serde_json::from_str(&reply.json).unwrap();
    let mut out = vec![];
    for line in said["lines"].as_array().unwrap() {
        let of = |key: &str| line[key].as_f64().unwrap() as f32;
        let middle = (of("x") + of("width") / 2.0, of("y") + of("height") / 2.0);
        if !(x..=x + w).contains(&middle.0) || !(y..=y + h).contains(&middle.1) {
            continue;
        }
        let mut word: Word = Default::default();
        let mut at = 0;
        for c in line["text"].as_str().unwrap().chars() {
            let from = at;
            at += c.len_utf16() as u64;
            if c.is_whitespace() {
                out.push(std::mem::take(&mut word));
                continue;
            }
            let holds = |run: &&Value| {
                let (start, end) = (run["from"].as_u64().unwrap(), run["to"].as_u64().unwrap());
                (start..end).contains(&from)
            };
            let run = line["runs"].as_array().unwrap().iter().find(holds).unwrap();
            word.0.push(c);
            word.1.push(Look {
                family: run["font"]["family"].as_str().unwrap_or_default().into(),
                bold: run["font"]["weight"].as_u64().unwrap_or_default() >= 600,
                leaning: run["font"]["italic"] == true,
                size: (run["size"].as_f64().unwrap() * 10.0).round() / 10.0,
                color: run["color"].as_str().unwrap_or_default().into(),
                raised: run["raised"].as_i64().unwrap_or_default(),
            });
        }
        out.push(word);
    }
    out.retain(|(word, _)| !word.is_empty());
    out
}

/// What the reply to a correction says of the font.
#[derive(Debug, PartialEq)]
enum Drawn {
    InItsOwn,
    InAnother,
}

/// Writes `new` in place of `old` in the page's text that has it, the way the
/// screen does it: in the text's own fonts, or in another where those cannot.
/// Says which text it is, and which it was.
fn correct(doc: &mut Document, page: usize, old: &str, new: &str) -> (usize, Drawn) {
    let text = text_with(doc, page, old);
    let said = doc.paragraphs(page).unwrap()[text].text.clone();
    assert_eq!(said.matches(old).count(), 1, "{old:?} once in {said:?}");
    let args = json!({"page": page, "para": text, "text": said.replace(old, new)}).to_string();
    let (reply, drawn) = match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => (
            doc.call("text.replace", &args, vec![AMIRI.to_vec()]),
            Drawn::InAnother,
        ),
        reply => (reply, Drawn::InItsOwn),
    };
    let said: Value = serde_json::from_str(&reply.unwrap().json).unwrap();
    assert_eq!(said["fontSubstituted"], drawn == Drawn::InAnother);
    (text_with(doc, page, new), drawn)
}

/// The words with `old` among them written `new`, each letter as the first of
/// the old one's.
fn rewritten(words: &[Word], old: &str, new: &str) -> Vec<Word> {
    let mut words = words.to_vec();
    let (word, looks) = words.iter_mut().find(|(word, _)| word == old).unwrap();
    *looks = vec![looks[0].clone(); new.chars().count()];
    *word = new.into();
    words
}

/// The words, of the family they are in once all of them are drawn in another
/// font. A typewriter's stay in their own: no other looks like it (row L82).
fn in_amiri(words: Vec<Word>) -> Vec<Word> {
    let mut words = words;
    let looks = words.iter_mut().flat_map(|(_, looks)| looks);
    for look in looks.filter(|look| look.family != "Liberation Mono") {
        look.family = "Amiri".into();
    }
    words
}

/// The words that are not as they should be.
fn differ(is: &[Word], should: &[Word]) -> Vec<String> {
    let texts = |words: &[Word]| words.iter().map(|(w, _)| w.clone()).collect::<Vec<_>>();
    assert_eq!(texts(is), texts(should));
    let pairs = is.iter().zip(should).filter(|(is, should)| is != should);
    pairs
        .map(|((word, is), (_, should))| format!("{word}: {is:?}, not {should:?}"))
        .collect()
}

#[track_caller]
fn assert_as(is: &[Word], should: &[Word]) {
    let wrong = differ(is, should);
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// How many fonts the file holds.
fn fonts(doc: &mut Document) -> usize {
    let raw = lopdf::Document::load_mem(&doc.save().unwrap()).unwrap();
    let is_font = |o: &lopdf::Object| {
        let dict = o.as_dict().ok();
        dict.and_then(|d| d.get(b"Type").ok()?.as_name().ok()) == Some(b"Font")
    };
    raw.objects.values().filter(|o| is_font(o)).count()
}

#[test]
fn the_sample_has_words_of_every_look() {
    let mut doc = mixed();
    let text = text_with(&doc, 0, "The plain words");
    let words = words(&mut doc, 0, text);
    let look = |said: &str| {
        let (_, looks) = words.iter().find(|(word, _)| word == said).unwrap();
        looks[0].clone()
    };
    let plain = look("plain");
    assert_eq!((plain.bold, plain.leaning, plain.raised), (false, false, 0));
    assert_eq!((plain.size, plain.color.as_str()), (12.0, "000000"));
    assert!(look("heavy").bold && !look("heavy").leaning);
    assert!(look("leaning").leaning && !look("leaning").bold);
    assert_eq!(look("crimson").color, "C00000");
    assert_eq!(look("larger").size, 16.0);
    assert_ne!(look("typewriter").family, plain.family);
}

#[test]
fn the_other_words_keep_their_look() {
    let mut doc = mixed();
    let text = text_with(&doc, 0, "The plain words");
    let was = words(&mut doc, 0, text);
    let had = fonts(&mut doc);
    let (text, drawn) = correct(&mut doc, 0, "first,", "last,");
    assert_eq!(drawn, Drawn::InItsOwn);
    assert_as(
        &words(&mut doc, 0, text),
        &rewritten(&was, "first,", "last,"),
    );
    assert_eq!(fonts(&mut doc), had, "nothing is embedded for it");
}

#[test]
fn they_keep_it_in_another_font() {
    // No font of the file has a ž.
    let mut doc = mixed();
    let text = text_with(&doc, 0, "The plain words");
    let was = words(&mut doc, 0, text);
    let (text, drawn) = correct(&mut doc, 0, "first,", "žirst,");
    assert_eq!(drawn, Drawn::InAnother);
    let should = in_amiri(rewritten(&was, "first,", "žirst,"));
    // Amiri is narrower, and nothing says by how much each word shrinks: the
    // sizes are to be in the proportion they were.
    let scaled = |words: Vec<Word>| -> Vec<Word> {
        let plain = words[0].1[0].size;
        let mut words = words;
        for look in words.iter_mut().flat_map(|(_, looks)| looks) {
            look.size = (look.size / plain * 20.0).round() / 20.0;
        }
        words
    };
    assert_as(&scaled(words(&mut doc, 0, text)), &scaled(should));
}

#[test]
fn a_corrected_word_keeps_its_own_look() {
    for (old, new) in [
        // The bold font of the file has these letters.
        ("heavy", "heady"),
        ("words, then lea", "swords, then lea"),
        // Nobody wrote a bold i in it, nor a leaning m; and no font of it has
        // all the letters of "heavier".
        ("heavy", "heavier"),
        ("leaning", "meaning"),
        ("crimson", "crimsons"),
        ("larger", "largest"),
        ("typewriter", "typewriters"),
    ] {
        let mut doc = mixed();
        let text = text_with(&doc, 0, "The plain words");
        let was = words(&mut doc, 0, text);
        let had = fonts(&mut doc);
        let (text, drawn) = correct(&mut doc, 0, old, new);
        assert_eq!(drawn, Drawn::InItsOwn, "{new:?}");
        assert_eq!(fonts(&mut doc), had, "{new:?}: nothing is embedded for it");
        let (old, new) = match old.split_once(' ') {
            Some((old, _)) => (old, new.split(' ').next().unwrap()),
            None => (old, new),
        };
        let mut should = was.clone();
        let (word, looks) = should.iter_mut().find(|(word, _)| word == old).unwrap();
        // The comma after a bold word is not bold.
        let last = looks.last().unwrap().clone();
        let letters = new.chars().filter(|c| c.is_alphabetic()).count();
        *looks = vec![looks[0].clone(); letters];
        looks.resize(new.chars().count(), last);
        *word = new.into();
        let is = words(&mut doc, 0, text);
        assert_as(&is, &should);
    }
}

#[test]
fn a_word_put_in_looks_like_those_beside_it() {
    let mut doc = mixed();
    let text = text_with(&doc, 0, "The plain words");
    let was = words(&mut doc, 0, text);
    // Between two bold words, and between two plain ones.
    let (_, drawn) = correct(&mut doc, 0, "heavy words", "heavy heady words");
    assert_eq!(drawn, Drawn::InItsOwn);
    let (text, drawn) = correct(&mut doc, 0, "the plain end", "the same plain end");
    assert_eq!(drawn, Drawn::InItsOwn);
    let mut should = was;
    let heavy = should.iter().position(|(word, _)| word == "heavy").unwrap();
    let bold = should[heavy].1[0].clone();
    should.insert(heavy + 1, ("heady".into(), vec![bold; 5]));
    let the = should
        .iter()
        .rposition(|(word, _)| word == "plain")
        .unwrap();
    let plain = should[the].1[0].clone();
    should.insert(the, ("same".into(), vec![plain; 4]));
    assert_as(&words(&mut doc, 0, text), &should);
}

#[test]
fn a_raised_figure_stays_raised() {
    for (new, drawn_in) in [("halls", Drawn::InItsOwn), ("hañl", Drawn::InAnother)] {
        let mut doc = mixed();
        let text = text_with(&doc, 0, "The hall is");
        let was = words(&mut doc, 0, text);
        let area = was.iter().find(|(word, _)| word == "m2").unwrap();
        assert_eq!((area.1[0].raised, area.1[1].raised), (0, 1), "the sample");
        let (text, drawn) = correct(&mut doc, 0, "hall", new);
        assert_eq!(drawn, drawn_in);
        let is = words(&mut doc, 0, text);
        let now = is.iter().find(|(word, _)| word == "m2").unwrap();
        assert_eq!((now.1[0].raised, now.1[1].raised), (0, 1), "{new}");
        let share = |word: &Word| (word.1[1].size / word.1[0].size * 20.0).round();
        assert_eq!(share(now), share(area), "{new}");
    }
}

#[test]
fn arabic_words_keep_their_look() {
    let mut doc = mixed();
    let text = text_with(&doc, 0, "يبدأ السطر");
    let was = words(&mut doc, 0, text);
    let (text, _) = correct(&mut doc, 0, "عادي", "واضح");
    let should = rewritten(&was, "عادي", "واضح");
    assert!(should.iter().any(|(_, looks)| looks[0].bold), "the sample");
    assert!(
        should.iter().any(|(_, looks)| looks[0].color == "C00000"),
        "the sample"
    );
    assert_as(&words(&mut doc, 0, text), &should);

    // The bold word, and the red one.
    let (text, _) = correct(&mut doc, 0, "عريض", "عريضة");
    let should = rewritten(&should, "عريض", "عريضة");
    assert_as(&words(&mut doc, 0, text), &should);
    let (text, _) = correct(&mut doc, 0, "أحمر", "حمراء");
    let should = rewritten(&should, "أحمر", "حمراء");
    assert_as(&words(&mut doc, 0, text), &should);
}

/// The words before a date are deleted. It is typed from its other end then, for
/// it to be seen as it was, and each part of it looks as it did (L129).
#[test]
fn a_number_typed_from_its_other_end_keeps_its_look() {
    // What is deleted, what is left, and what of the number is bold or has a
    // line under it, as it is typed then.
    for (gone, old, new, marked) in [
        ("موعد التسليم ", "14-05-2026", "2026-05-14", 0..10),
        ("يبدأ العمل يوم ", "21-06-2027", "2027-06-21", 8..10),
        ("هاتف المكتب ", "011-456-7890", "7890-456-011", 0..12),
    ] {
        let mut doc = fixture("mixed-lines/bold-numbers.pdf");
        let text = text_with(&doc, 0, old);
        let said = doc.paragraphs(0).unwrap()[text].text.clone();
        let left = said.strip_prefix(gone).unwrap();
        let args = json!({"page": 0, "para": text, "text": left}).to_string();
        doc.call("text.replace", &args, vec![AMIRI.to_vec()])
            .unwrap();
        let args = json!({"page": 0}).to_string();
        let reply = doc.call("export.lines", &args, vec![]).unwrap();
        let lines: Value = serde_json::from_str(&reply.json).unwrap();
        let line = (lines["lines"].as_array().unwrap().iter())
            .find(|line| line["text"].as_str().unwrap().contains(new))
            .unwrap_or_else(|| panic!("{new} in {lines}"));
        let at = line["text"].as_str().unwrap().find(new).unwrap() as u64;
        let mut has = vec![];
        for run in line["runs"].as_array().unwrap() {
            let bold = run["font"]["weight"].as_u64().unwrap_or_default() >= 600;
            if bold || run["underline"] == true {
                has.push(run["from"].as_u64().unwrap() - at..run["to"].as_u64().unwrap() - at);
            }
        }
        assert_eq!(has, [marked], "{new}: {line}");
    }
}

#[test]
fn they_keep_it_through_one_correction_after_another() {
    let mut doc = mixed();
    let text = text_with(&doc, 0, "The plain words");
    let mut should = words(&mut doc, 0, text);
    for (old, new) in [
        ("first,", "last,"),
        ("heavy", "heavier"),
        ("crimson", "scarlet"),
        ("typewriter", "typewriters"),
        ("paragraph.", "chapter."),
    ] {
        let (text, drawn) = correct(&mut doc, 0, old, new);
        assert_eq!(drawn, Drawn::InItsOwn, "{new:?}");
        should = rewritten(&should, old, new);
        let is = words(&mut doc, 0, text);
        assert_as(&is, &should);
        // The file is saved and opened again.
        doc = open(doc.save().unwrap());
        assert_as(&words(&mut doc, 0, text), &should);
    }
}

#[test]
fn the_labels_of_a_letter_stay_bold() {
    let mut doc = fixture("edit/line-ends.pdf");
    let text = text_with(&doc, 0, "Date: 1 May 2027");
    let was = words(&mut doc, 0, text);
    let bold = |words: &[Word]| -> Vec<String> {
        let all = |(_, looks): &&Word| looks.iter().all(|look| look.bold);
        words.iter().filter(all).map(|(w, _)| w.clone()).collect()
    };
    assert_eq!(bold(&was), ["Date:", "Ref:", "Subject:"], "the sample");
    let (text, drawn) = correct(&mut doc, 0, "Date: 1 May", "Date: 12 May");
    assert_eq!(drawn, Drawn::InItsOwn);
    assert_as(&words(&mut doc, 0, text), &rewritten(&was, "1", "12"));
}

/// A one-page A4 file in Helvetica drawing `content`.
fn pdf(content: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /ExtGState << /Faint << /ca 0.4 >> >> >> >>".to_string(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
    ];
    let mut out = String::from("%PDF-1.7\n");
    let mut offsets = vec![];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

#[test]
fn a_figure_over_another_keeps_its_own_side() {
    fn sides(doc: &mut Document, text: usize) -> Vec<i64> {
        let words = words(doc, 0, text);
        let (_, looks) = words.iter().find(|(word, _)| word == "SO42-").unwrap();
        looks.iter().map(|look| look.raised).collect()
    }
    // SO₄²⁻ with the 2 right over the 4, whichever is drawn first.
    for figures in [
        "697 Td (4) Tj 0 8 Td (2-) Tj",
        "705 Td (2-) Tj 0 -8 Td (4) Tj",
    ] {
        let mut doc = open(pdf(&format!(
            "BT /F1 12 Tf 72 700 Td (The sulfate SO) Tj ET \
             BT /F1 8 Tf 152.04 {figures} ET \
             BT /F1 12 Tf 159.15 700 Td ( in the hall) Tj ET"
        )));
        assert_eq!(sides(&mut doc, 0), [0, 0, -1, 1, 1], "the sample");
        let (text, drawn) = correct(&mut doc, 0, "hall", "well");
        assert_eq!(drawn, Drawn::InItsOwn);
        assert_eq!(sides(&mut doc, text), [0, 0, -1, 1, 1], "{figures}");
    }
}

#[test]
fn a_red_first_word_does_not_paint_the_rest() {
    // Each word painted by an operator of its own, as many programs write it:
    // no two were taken for the same colour, and the first was everyone's.
    let content = "BT /F1 12 Tf 72 700 Td 0.8 0 0 rg (Overdue) Tj 0 g ( since the) Tj \
                   0 g ( end of) Tj 0 g ( March) Tj ET";
    let mut doc = open(pdf(content));
    let was = words(&mut doc, 0, 0);
    let (text, drawn) = correct(&mut doc, 0, "March", "May");
    assert_eq!(drawn, Drawn::InItsOwn);
    assert_as(&words(&mut doc, 0, text), &rewritten(&was, "March", "May"));
}

/// How dark the page is where a word of a text stands: the darkest of its
/// dots, from 0 to 255.
fn darkest(doc: &mut Document, word: &str) -> u8 {
    let lines = doc.text_lines(0).unwrap();
    let (line, from) = (lines.iter())
        .find_map(|l| Some((l, l.text.find(word)?)))
        .unwrap();
    let first = line.text[..from].chars().count();
    let spans = &line.spans[first..first + word.chars().count()];
    let (x0, x1) = (spans[0].0, spans[spans.len() - 1].1);
    let scale = 4.0;
    let shown = doc.render_page(0, scale).unwrap();
    let mut least = u8::MAX;
    for y in (line.y * scale) as usize..((line.y + line.height) * scale) as usize {
        for x in (x0 * scale) as usize..(x1 * scale) as usize {
            least = least.min(shown.rgba[(y * shown.width as usize + x) * 4]);
        }
    }
    least
}

#[test]
fn faint_words_stay_faint_and_the_others_do_not_fade() {
    let content = "BT /F1 12 Tf 72 700 Td (Total of the order) Tj ET \
                   q /Faint gs BT /F1 12 Tf 176 700 Td (not paid) Tj ET Q \
                   BT /F1 12 Tf 226 700 Td (in this month) Tj ET";
    let mut doc = open(pdf(content));
    assert!(darkest(&mut doc, "Total") < 40, "the sample");
    assert!(darkest(&mut doc, "paid") > 120, "the sample");
    let (_, drawn) = correct(&mut doc, 0, "order", "offer");
    assert_eq!(drawn, Drawn::InItsOwn);
    for word in ["Total", "offer", "month"] {
        assert!(darkest(&mut doc, word) < 40, "{word}");
    }
    assert!(darkest(&mut doc, "paid") > 120);
}
