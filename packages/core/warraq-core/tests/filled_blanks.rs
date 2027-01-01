//! A form's fields are often rows of underlined spaces, and what is filled in
//! is drawn on top of them. It was read letter by letter with the blanks
//! between, and a phone number from its other end, so that neither search nor
//! Redact found it (2027-01-01). Lines of underscores, dots or dashes did the
//! same ("__S_a__ra_"). `make_filled_blanks.cjs` makes both files.
use serde_json::{json, Value};
use warraq_core::Document;

const FILLED: [&str; 4] = [
    "Sara Al Ali",
    "Site engineer",
    "سارة محمد العلي",
    "0551234567",
];

fn form(name: &str) -> Document {
    let folder = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/search"
    );
    open(std::fs::read(format!("{folder}/{name}.pdf")).unwrap())
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

/// Every line of the form, its blanks as one space.
fn lines(doc: &Document) -> Vec<String> {
    let pages = 0..doc.page_count();
    let lines = pages.flat_map(|page| doc.text_lines(page).unwrap());
    lines
        .map(|l| l.text.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect()
}

#[test]
fn what_is_written_over_blanks_reads_as_it_was_written() {
    let one = [
        "Name: Sara Al Ali",
        "Job: Site engineer",
        "الاسم: سارة محمد العلي",
        "الجوال: 0551234567",
        "Blanks with nothing on them",
    ];
    assert_eq!(lines(&form("filled-blanks")), [one, one].concat());
}

/// What is left of the line shows on both sides of the words.
#[test]
fn what_is_written_on_a_ruled_line_reads_as_it_was_written() {
    let fields = [
        ("Name:", FILLED[0]),
        ("Job:", FILLED[1]),
        ("الاسم:", FILLED[2]),
        ("الجوال:", FILLED[3]),
    ];
    let read = lines(&form("filled-lines"));
    for (at, sign) in ['_', '.', '_', '-'].into_iter().enumerate() {
        let form = &read[at * 5..at * 5 + 5];
        for (line, (label, words)) in form.iter().zip(fields) {
            let plain = line.replace([sign, ' '], "");
            assert_eq!(plain, format!("{label}{words}").replace(' ', ""), "{line}");
            assert!(line.contains(words) && line.ends_with(sign), "{line}");
        }
        // Signs with nothing written on them are words like any other.
        assert_eq!(form[4], "Wait... a_b_c, 1.2.3 -- and ___ or ... alone");
    }
}

#[test]
fn what_is_written_over_blanks_is_found_and_redacted() {
    for (name, times) in [("filled-blanks", 2), ("filled-lines", 4)] {
        for words in FILLED {
            let mut doc = form(name);
            let before = lines(&doc).concat();
            let found = doc
                .call(
                    "redact.find",
                    &json!({ "query": words }).to_string(),
                    vec![],
                )
                .unwrap();
            let found: Value = serde_json::from_str(&found.json).unwrap();
            assert_eq!(found["total"], times, "{name}: {words}");
            let marks: Vec<Value> = found["matches"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
                .collect();
            let bytes = doc.save().unwrap();
            let args = json!({ "marks": marks }).to_string();
            let mut done =
                warraq_core::tools::call_static("redact.apply", &args, vec![bytes]).unwrap();
            let after = lines(&open(done.blobs.remove(0))).concat();
            // The words are gone, and of the rest only the line under them.
            let letters = |t: &str| t.replace(['_', '.', '-', ' '], "");
            let rest = letters(&before).replace(&letters(words), "");
            assert_eq!(letters(&after), rest, "{name}: {words}");
        }
    }
}

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

/// What Edit holds, each text with its left edge and its width.
fn texts(doc: &Document, page: usize) -> Vec<(String, f32, f32)> {
    let texts = doc.paragraphs(page).unwrap().into_iter();
    texts.map(|p| (p.text, p.bbox.0, p.bbox.2)).collect()
}

/// A name corrected on a form's line of signs took its label, the line and the
/// field under it along: all were set again in the font of the correction,
/// with no line under the name and an end that came too soon.
#[test]
fn in_edit_what_is_written_on_a_ruled_line_is_a_text_of_its_own() {
    let files = [("filled-lines", 4), ("filled-dots", 1)];
    for (name, page) in files
        .iter()
        .flat_map(|(n, c)| (0..*c).map(move |p| (*n, p)))
    {
        let first = texts(&form(name), page);
        for words in FILLED {
            let at = |doc: &Document| texts(doc, page).iter().position(|t| t.0 == words);
            let mut doc = form(name);
            let own = at(&doc).unwrap_or_else(|| panic!("{name} {page} {words}: {first:?}"));
            // After the line it stands on: under it, it could not be pressed.
            let label = |t: &str| t.contains(':') && !t.contains(words);
            assert!(first[..own].iter().any(|t| label(&t.0)), "{first:?}");
            // Longer each time, in the size it had, over the rest of the line.
            let mut said = words.to_string();
            // A number runs on towards its label, and has less room.
            let number = words.starts_with('0');
            let longer = if number {
                ["8", "9", "0"]
            } else {
                [" 12", " 345", " 6789"]
            };
            for more in longer {
                said += more;
                let done = doc.replace_paragraph(page, own, &said, AMIRI).unwrap();
                assert_eq!((done.lines_drawn, done.shrunk), (1, false), "{name} {said}");
                // The form is set in twelve points.
                let off = (done.font_size - 12.0).abs();
                assert!(off < 0.01, "{name} {said}: {}", done.font_size);
                doc = open(doc.save().unwrap());
                let now = texts(&doc, page);
                assert_eq!(now[own].0, said);
                for (k, (was, is)) in first.iter().zip(&now).enumerate() {
                    let same = was.0 == is.0 && (was.1 - is.1).abs() + (was.2 - is.2).abs() < 0.1;
                    assert!(k == own || same, "{name} {said}: {was:?} {is:?}");
                }
            }
            // And taken off, it leaves the line as it was before anyone wrote.
            let mut doc = form(name);
            doc.delete_text(page, own).unwrap();
            let mut rest = first.clone();
            rest.remove(own);
            assert_eq!(texts(&doc, page), rest, "{name} {words}");
        }
    }
}

/// A page of Helvetica, 400 by 200 points.
fn page(content: &str) -> Document {
    let objects = [
        "<</Type/Catalog/Pages 2 0 R>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>".into(),
        format!("<</Length {}>>stream\n{content}\nendstream", content.len()),
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>".into(),
    ];
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut places = vec![];
    for (k, object) in objects.iter().enumerate() {
        places.push(out.len());
        out.extend(format!("{} 0 obj\n{object}\nendobj\n", k + 1).bytes());
    }
    let table = out.len();
    out.extend(b"xref\n0 6\n0000000000 65535 f \n");
    for place in places {
        out.extend(format!("{place:010} 00000 n \n").bytes());
    }
    out.extend(format!("trailer<</Size 6/Root 1 0 R>>\nstartxref\n{table}\n%%EOF").bytes());
    open(out)
}

/// Words drawn at places along one line, each in a run of its own.
fn drawn(words: &[(f32, &str)]) -> String {
    let show = |(x, t): &(f32, &str)| format!("BT /F 12 Tf {x} 100 Td ({t}) Tj ET ");
    words.iter().map(show).collect()
}

#[test]
fn only_what_is_written_over_the_signs_is_told_from_the_line() {
    // Twenty underscores from 60: to 193.
    let line = "____________________";
    let all = |words: &[(f32, &str)]| -> Vec<String> {
        let doc = page(&drawn(words));
        texts(&doc, 0).into_iter().map(|t| t.0).collect()
    };
    let form = format!("Name: {line}");
    // Word by word, and a thin letter that hides no sign.
    let words = [
        (20.0, "Name:"),
        (60.0, line),
        (70.0, "Sara"),
        (98.0, "l"),
        (104.0, "Ali"),
    ];
    assert_eq!(all(&words), [form.as_str(), "Sara l Ali"]);
    // Drawn before the line it stands on.
    let before = [(20.0, "Name:"), (70.0, "Sara"), (60.0, line)];
    assert_eq!(all(&before), [form.as_str(), "Sara"]);
    // Longer than the line: what goes past its end is of it.
    let long = [
        (20.0, "Name:"),
        (60.0, line),
        (150.0, "Sara"),
        (178.0, "Ahmad"),
        (220.0, "Ali"),
    ];
    assert_eq!(all(&long), [form.as_str(), "Sara Ahmad Ali"]);
    // Two answers far from each other are two.
    let two = [
        (20.0, "Name:"),
        (60.0, line),
        (65.0, "Sara"),
        (150.0, "Ali"),
    ];
    assert_eq!(all(&two), [form.as_str(), "Sara", "Ali"]);
    // Two fields beside each other, both filled in.
    let fields = [
        (20.0, "From:"),
        (60.0, "__________"),
        (140.0, "To:"),
        (160.0, "__________"),
        (70.0, "May"),
        (170.0, "June"),
    ];
    let told = all(&fields);
    assert!(
        told.contains(&"May".into()) && told.contains(&"June".into()),
        "{told:?}"
    );
    // Beside the line and not on it, or on three dots that end a word.
    for beside in [
        vec![(20.0, "Name:"), (60.0, line), (200.0, "required")],
        vec![
            (20.0, "Chapter"),
            (64.0, "...................."),
            (136.0, "12"),
        ],
        vec![(20.0, "Wait"), (44.0, "..."), (46.0, "no")],
    ] {
        assert_eq!(all(&beside).len(), 1, "{:?}", all(&beside));
    }
    // One run with the label cannot be changed without it.
    let whole = [(60.0, line), (20.0, "Name:     Sara")];
    assert_eq!(all(&whole).len(), 1, "{:?}", all(&whole));
}

/// A name longer than its line goes on past the end of it, in words that are
/// over no sign: its last one stayed with the form. What is printed after the
/// line is the form's all the same. And a "…" is wider than most letters, so
/// none of them hid one as they hide a dot (L121, 2027-01-01).
#[test]
fn a_name_longer_than_its_line_is_one_text() {
    let doc = form("filled-past");
    let texts: Vec<String> = texts(&doc, 0).into_iter().map(|t| t.0).collect();
    for words in [
        "Mohammed Abdulrahman Alotaibi",
        "Mohammed Abdulrahma",
        "first",
        "سارة محمد العلي",
        "عبدالرحمن محمد عبدالعزيز العتيبي",
    ] {
        assert!(texts.iter().any(|t| t == words), "{words}: {texts:#?}");
    }
    assert!(
        texts.iter().any(|t| t.contains("_ (in full)")),
        "{texts:#?}"
    );
}
