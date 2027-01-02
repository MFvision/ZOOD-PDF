//! `create.mendText`: letters Apple's PDF writer left without a name are
//! named by the text of the file (row P33). The files are real ones of that
//! writer (`gen_coretext.swift`), with names taken out of their fonts' maps
//! the way it leaves them out on the iPhone.
use std::path::PathBuf;

use lopdf::{Dictionary, Object, Stream};
use serde_json::{json, Value};
use warraq_core::{call_static, Document};
use warraq_pdf::PdfDocument;

fn corpus(part: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tests/corpus/arabic")
        .join(part)
}

fn file(name: &str) -> Vec<u8> {
    std::fs::read(corpus(&format!("generated/{name}.pdf"))).unwrap()
}

fn truth(name: &str) -> String {
    std::fs::read_to_string(corpus(&format!("truth/{name}.txt"))).unwrap()
}

fn text(pdf: &[u8]) -> String {
    let doc = Document::open(pdf.to_vec(), None).unwrap();
    (0..doc.page_count())
        .map(|i| doc.extract_text(i).unwrap() + "\n")
        .collect()
}

/// The file without the names of every glyph `gone` says yes to.
fn without(pdf: &[u8], gone: impl Fn(&str) -> bool) -> (Vec<u8>, usize) {
    let mut doc = PdfDocument::open(pdf.to_vec(), None).unwrap();
    let maps: Vec<_> = doc
        .doc_ref()
        .objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter_map(|d| d.get(b"ToUnicode").ok()?.as_reference().ok())
        .collect();
    let mut taken = 0;
    for id in maps {
        let stream = doc.doc_ref().get_object(id).unwrap().as_stream().unwrap();
        let map = warraq_pdf::tounicode::parse(&stream.decompressed_content().unwrap());
        let mut cmap =
            String::from("begincmap\n1 begincodespacerange\n<00><FF>\nendcodespacerange\n");
        for (code, name) in map {
            if gone(&name) {
                taken += 1;
                continue;
            }
            let to: String = name.encode_utf16().map(|u| format!("{u:04x}")).collect();
            cmap.push_str(&format!("1 beginbfchar\n<{code:02x}> <{to}>\nendbfchar\n"));
        }
        cmap.push_str("endcmap\n");
        doc.doc_mut().objects.insert(
            id,
            Object::Stream(Stream::new(Dictionary::new(), cmap.into_bytes())),
        );
        doc.mark_touched(id);
    }
    (doc.save_to_vec().unwrap(), taken)
}

fn mend(pdf: Vec<u8>, text: &str) -> (Vec<u8>, Value) {
    let reply = call_static(
        "create.mendText",
        &json!({ "text": text }).to_string(),
        vec![pdf],
    )
    .unwrap();
    (
        reply.blobs.into_iter().next().unwrap(),
        serde_json::from_str(&reply.json).unwrap(),
    )
}

#[test]
fn joined_letters_are_named_by_the_files_own_words() {
    for name in [
        "coretext-geezapro-paragraphs",
        "coretext-sfarabic-mixed-invoice",
    ] {
        let whole = file(name);
        let (broken, taken) = without(&whole, |s| s.chars().count() > 1);
        assert!(taken >= 2, "{name}: {taken}");
        assert_ne!(
            text(&broken),
            text(&whole),
            "{name}: the words are broken first"
        );
        let (mended, said) = mend(broken, &truth(name));
        assert_eq!(text(&mended), text(&whole), "{name}: {said}");
        assert_eq!(said, json!({ "named": taken, "unread": 0 }), "{name}");
    }
}

#[test]
fn single_letters_too() {
    let name = "coretext-geezapro-paragraphs";
    let whole = file(name);
    let (broken, taken) = without(&whole, |s| matches!(s, "م" | "ل" | "ك" | "لا" | "لم"));
    let (mended, said) = mend(broken, &truth(name));
    assert_eq!(text(&mended), text(&whole), "{taken} taken, {said}");
}

/// A page break or a picture's place is drawn as a sign of no name, beside
/// words that are whole without it: it is no letter, and reads as a space. A
/// comma stands in for one here. It was named "ة" at first: "العربي،" could be
/// "العربية", and every other word with it ("حساب،") was not asked.
#[test]
fn a_sign_beside_whole_words_is_a_space_and_not_an_unreadable_one() {
    for name in [
        "coretext-geezapro-paragraphs",
        "coretext-baghdad-persian-urdu",
    ] {
        let whole = file(name);
        let sign = |c: char| ".،:؛".contains(c);
        let (broken, taken) = without(&whole, |s| !s.is_empty() && s.chars().all(sign));
        assert!(taken > 0, "{name}");
        let (mended, said) = mend(broken, &truth(name));
        let words = |t: String| -> Vec<String> {
            t.replace(sign, " ")
                .split_whitespace()
                .map(str::to_string)
                .collect()
        };
        assert_eq!(words(text(&mended)), words(text(&whole)), "{name}: {said}");
        assert_eq!(said["unread"], 0, "{name}");
    }
}

/// Inside a word it is not: a space there would make two words of it.
#[test]
fn a_sign_inside_a_word_is_left() {
    let name = "coretext-albayan-tashkeel";
    let (broken, taken) = without(&file(name), |s| s == "ـ");
    assert!(taken > 0);
    let parts = |pdf: &[u8]| text(pdf).split_whitespace().count();
    let before = parts(&broken);
    let (mended, said) = mend(broken, &truth(name).replace('ـ', ""));
    assert_eq!(parts(&mended), before, "{said}");
}

#[test]
fn what_the_words_do_not_settle_is_left_and_counted() {
    let whole = file("coretext-geezapro-paragraphs");
    let (broken, _) = without(&whole, |s| s.chars().count() > 1);
    let before = text(&broken);
    // The text of another file: nothing in it says what these letters are.
    let (mended, said) = mend(broken, "Nothing here is a word of that file");
    assert_eq!(said["named"], 0);
    assert!(said["unread"].as_u64().unwrap() > 5, "{said}");
    assert_eq!(text(&mended), before, "and nothing is made up");
}

#[test]
fn a_file_with_every_letter_named_is_handed_back_as_it_was() {
    let whole = file("coretext-geezapro-paragraphs");
    let (mended, said) = mend(whole.clone(), "أي نص");
    assert_eq!(said, json!({ "named": 0, "unread": 0 }));
    assert_eq!(mended, whole);
}

#[test]
fn a_damaged_file_and_no_file_are_errors() {
    assert!(call_static("create.mendText", r#"{"text":""}"#, vec![]).is_err());
    assert!(call_static(
        "create.mendText",
        r#"{"text":"x"}"#,
        vec![b"%PDF-1.4 no".to_vec()]
    )
    .is_err());
    assert!(call_static(
        "create.mendText",
        "{}",
        vec![file("coretext-geezapro-paragraphs")]
    )
    .is_err());
}

/// Every page's content drawn twice, the second time `beside` points off.
fn twice(pdf: &[u8], beside: f32) -> Vec<u8> {
    let mut doc = PdfDocument::open(pdf.to_vec(), None).unwrap();
    let pages: Vec<_> = doc.doc_ref().get_pages().into_values().collect();
    for page in pages {
        let content = doc.doc_ref().get_page_content(page);
        let mut both = b"q\n".to_vec();
        both.extend_from_slice(&content);
        both.extend_from_slice(format!("\nQ\nq 1 0 0 1 {beside} 0 cm\n").as_bytes());
        both.extend_from_slice(&content);
        both.extend_from_slice(b"\nQ\n");
        let id = doc
            .doc_mut()
            .add_object(Stream::new(Dictionary::new(), both));
        doc.doc_mut()
            .get_dictionary_mut(page)
            .unwrap()
            .set("Contents", id);
        doc.mark_touched(id);
        doc.mark_touched(page);
    }
    doc.save_to_vec().unwrap()
}

#[test]
fn a_word_drawn_a_second_time_on_itself_is_read_once() {
    let whole = file("coretext-geezapro-paragraphs");
    for beside in [0.0, 0.3] {
        assert_eq!(text(&twice(&whole, beside)), text(&whole), "{beside}");
    }
}

/// Words made to be tried in every way there is: the work has an end.
#[test]
fn a_text_made_to_be_slow_is_not() {
    let (broken, _) = without(&file("coretext-geezapro-paragraphs"), |_| true);
    let mut words = String::new();
    for n in 0..60_000u32 {
        for k in 0..20 {
            words.push(char::from_u32(0x628 + (n >> (k % 16)) % 2).unwrap());
        }
        words.push(' ');
    }
    let start = std::time::Instant::now();
    let (_, said) = mend(broken, &words);
    let took = start.elapsed().as_secs();
    assert!(took < 90, "{took} seconds, unoptimised: {said}");
}

/// Word stretches a line with strokes that lie on each other: each is a
/// letter of the file, and none is the one before it drawn again. (Of two
/// letters as close as this the second is the first drawn bold: L65. And the
/// letters beside them stand clear: strokes under letters are a form's line: L93.)
#[test]
fn strokes_in_a_row_that_overlap_are_all_read() {
    let mut doc = PdfDocument::open(file("coretext-geezapro-paragraphs"), None).unwrap();
    let page = *doc.doc_ref().get_pages().values().next().unwrap();
    let content = Stream::new(
        Dictionary::new(),
        b"BT /Plain 12 Tf 100 500 Td (Bi) Tj -3.7 Tc (---) Tj 0 Tc (  l) Tj ET".to_vec(),
    );
    let font =
        lopdf::dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" };
    let model = doc.doc_mut();
    let (content, font) = (model.add_object(content), model.add_object(font));
    let dict = model.get_dictionary_mut(page).unwrap();
    dict.set("Contents", content);
    dict.set(
        "Resources",
        lopdf::dictionary! { "Font" => lopdf::dictionary! { "Plain" => font } },
    );
    for id in [content, font, page] {
        doc.mark_touched(id);
    }
    let read = Document::open(doc.save_to_vec().unwrap(), None)
        .unwrap()
        .extract_text(0)
        .unwrap();
    assert_eq!(read.matches('-').count(), 3, "{read}");
}

/// The iPhone's own PDFs of an old Word and PowerPoint file, as GitHub's
/// simulator made them (run 53087769517): an empty box stood where the page
/// breaks and where a slide has a small bullet, and read as an unreadable sign.
fn iphone(name: &str) -> Vec<u8> {
    let at =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/legacy/iphone");
    std::fs::read(at.join(format!("{name}.pdf"))).unwrap()
}

#[test]
fn an_empty_box_beside_whole_words_is_neither_seen_nor_read() {
    for name in ["report-ar.doc", "slides-ar.ppt"] {
        let made = iphone(name);
        let shown = text(&made);
        assert_eq!(shown.matches('\u{FFFD}').count(), 1, "{name}: {shown}");
        let words = shown.replace('\u{FFFD}', "");
        let (mended, said) = mend(made.clone(), &words);
        assert_eq!(said, json!({ "named": 0, "unread": 0 }), "{name}");
        let lines = |t: &str| t.lines().map(|l| l.trim().to_string()).collect::<Vec<_>>();
        assert_eq!(
            lines(&text(&mended)),
            lines(&words),
            "{name}: every word stays"
        );
        // And off the page: nothing else of the picture changes.
        let picture = |pdf: &[u8]| {
            let doc = Document::open(pdf.to_vec(), None).unwrap();
            doc.render_page(0, 2.0).unwrap()
        };
        let (before, after) = (picture(&made), picture(&mended));
        let changed = before
            .rgba
            .chunks(4)
            .zip(after.rgba.chunks(4))
            .filter(|(a, b)| a != b)
            .count();
        assert!((20..1200).contains(&changed), "{name}: {changed} dots");
    }
}

/// Inside a word the box may be a letter the font has not: it stays to be
/// seen, and the word is counted as one that cannot be searched.
#[test]
fn an_empty_box_in_a_word_of_the_file_stays() {
    let made = iphone("report-ar.doc");
    // The word before it is another one in the file, longer by what the box may be.
    let words = text(&made).replace('\u{FFFD}', "").replace("الأول", "الأولى");
    let (mended, said) = mend(made.clone(), &words);
    assert_eq!(said, json!({ "named": 0, "unread": 1 }));
    assert_eq!(text(&mended), text(&made));
}
