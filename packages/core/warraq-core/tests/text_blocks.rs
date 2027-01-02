//! Text on a page as blocks a person can hold: added, moved, scaled,
//! replaced and deleted, on ordinary pages, on pages that are turned or
//! cropped, and where the text sits in a form or behind a clip.
//!
//! Every place here is in points from the top-left corner of the page as it
//! is shown, y down, as `Document::paragraphs` reports it.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};
use warraq_core::Document;

const CAIRO: &[u8] = include_bytes!("../../../../tests/fonts/Cairo-Variable.ttf");
const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn corpus(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../../tests/corpus/arabic/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// A PDF of these objects, numbered from 1; the first is the catalog.
fn file(objects: &[String]) -> Vec<u8> {
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = vec![];
    for (i, object) in objects.iter().enumerate() {
        at.push(out.len());
        out.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for a in at {
        out.extend(format!("{a:010} 00000 n \n").bytes());
    }
    out.extend(
        format!(
            "trailer<</Size {}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF",
            objects.len() + 1
        )
        .bytes(),
    );
    out
}

fn stream(dict: &str, body: &str) -> String {
    format!("<<{dict}/Length {}>>stream\n{body}\nendstream", body.len())
}

const HELVETICA: &str = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>";

/// One page of 600 by 800 with `content`, Helvetica as `/F1`, and `extra`
/// written into its dictionary.
fn page_with(content: &str, extra: &str) -> Vec<u8> {
    file(&[
        "<</Type/Catalog/Pages 2 0 R>>".into(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
        format!(
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]{extra}\
             /Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>"
        ),
        stream("", content),
        HELVETICA.into(),
    ])
}

fn page(content: &str) -> Vec<u8> {
    page_with(content, "")
}

fn open(bytes: Vec<u8>) -> Document {
    Document::open(bytes, None).unwrap()
}

fn call(doc: &mut Document, op: &str, args: Value, blobs: &[&[u8]]) -> Result<Value, String> {
    let blobs = blobs.iter().map(|b| b.to_vec()).collect();
    let reply = doc
        .call(op, &args.to_string(), blobs)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&reply.json).unwrap())
}

/// The operation, which must succeed; `para` of its answer.
fn done(doc: &mut Document, op: &str, args: Value, blobs: &[&[u8]]) -> usize {
    let answer = call(doc, op, args.clone(), blobs).unwrap_or_else(|e| panic!("{op} {args}: {e}"));
    answer["para"].as_u64().unwrap_or(0) as usize
}

/// The page's lines: what each says and where it starts, left and top.
fn lines(doc: &Document) -> Vec<(String, f32, f32)> {
    doc.text_lines(0)
        .unwrap()
        .iter()
        .map(|l| (l.text.clone(), l.x, l.y))
        .collect()
}

/// The paragraph that says `text`: its index and its box.
fn paragraph(doc: &Document, text: &str) -> (usize, (f32, f32, f32, f32)) {
    let all = doc.paragraphs(0).unwrap();
    all.iter()
        .position(|p| p.text == text)
        .map(|i| (i, all[i].bbox))
        .unwrap_or_else(|| {
            panic!(
                "no paragraph {text:?} among {:?}",
                all.iter().map(|p| p.text.as_str()).collect::<Vec<_>>()
            )
        })
}

fn close(a: f32, b: f32, within: f32) -> bool {
    (a - b).abs() <= within
}

/// The page over white, a grey value a pixel.
struct Picture {
    width: usize,
    height: usize,
    grey: Vec<f32>,
}

impl Picture {
    fn of(doc: &Document, scale: f32) -> Picture {
        let bitmap = doc.look_at_page(0, scale).unwrap();
        Picture {
            width: bitmap.width as usize,
            height: bitmap.height as usize,
            grey: bitmap
                .rgba
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| {
                    let sum: f32 = p[..3].iter().map(|v| f32::from(*v)).sum();
                    sum / 3.0 + 255.0 - f32::from(p[3])
                })
                .collect(),
        }
    }

    fn at(&self, x: i64, y: i64) -> f32 {
        if x < 0 || y < 0 || x >= self.width as i64 || y >= self.height as i64 {
            return 255.0;
        }
        self.grey[y as usize * self.width + x as usize]
    }

    /// Dark pixels in a box given in points.
    fn ink(&self, scale: f32, (x, y, w, h): (f32, f32, f32, f32)) -> usize {
        let px = |v: f32| (v * scale).round() as i64;
        let mut n = 0;
        for cy in px(y)..px(y + h) {
            for cx in px(x)..px(x + w) {
                n += usize::from(self.at(cx, cy) < 128.0);
            }
        }
        n
    }
}

/// What moving ink by (`dx`, `dy`) pixels should have given, against `after`:
/// how many pixels came out lighter, how wide the strip is that came out
/// darker, and how many were dark. `without` is the page with that ink taken
/// off; only pixels where both the old place and the new one are plain paper
/// are looked at.
fn astray(
    before: &Picture,
    without: &Picture,
    after: &Picture,
    (dx, dy): (i64, i64),
) -> (usize, usize, usize) {
    let (mut lost, mut moved) = (0, 0);
    let (mut columns, mut rows) = (BTreeSet::new(), BTreeSet::new());
    for y in 0..before.height as i64 {
        for x in 0..before.width as i64 {
            let paper = without.at(x, y) > 254.0 && without.at(x - dx, y - dy) > 254.0;
            if !paper {
                continue;
            }
            let want = before.at(x - dx, y - dy);
            moved += usize::from(want < 128.0);
            lost += usize::from(after.at(x, y) > want + 6.0);
            if after.at(x, y) < want - 6.0 {
                columns.insert(x);
                rows.insert(y);
            }
        }
    }
    (lost, columns.len().min(rows.len()), moved)
}

const TWO_LINES: &str =
    "BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hello world) Tj 0 -60 Td (Second line) Tj ET";

/// The same page seen four other ways: turned, and cropped off its corner.
const SEEN: [(&str, &str); 5] = [
    ("plain", ""),
    ("turned 90", "/Rotate 90"),
    ("turned 180", "/Rotate 180"),
    ("turned 270", "/Rotate 270"),
    ("cropped", "/CropBox[50 60 550 740]"),
];

/// `TWO_LINES` as a reader of each of those pages sees it upright: the
/// content turned against the page's own turn, and moved into its crop box.
fn seen_upright(extra: &str) -> Vec<u8> {
    let cm = match extra {
        "/Rotate 90" => "0 1 -1 0 800 0 cm",
        "/Rotate 180" => "-1 0 0 -1 600 800 cm",
        "/Rotate 270" => "0 -1 1 0 -200 800 cm",
        _ => "1 0 0 1 0 0 cm",
    };
    page_with(&format!("q {cm} {TWO_LINES} Q"), extra)
}

#[test]
fn a_paragraph_is_moved_and_the_rest_stays() {
    let mut doc = open(page(TWO_LINES));
    let (para, (x, y, w, h)) = paragraph(&doc, "Hello world");
    let (_, second) = paragraph(&doc, "Second line");
    let before = Picture::of(&doc, 2.0);

    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [60.0, 200.0] }),
        &[],
    );
    let (at, moved) = paragraph(&doc, "Hello world");
    assert_eq!(para, at, "the answer says where the block is now");
    assert!(
        close(moved.0, x + 60.0, 0.1) && close(moved.1, y + 200.0, 0.1),
        "{moved:?} from {:?}",
        (x, y)
    );
    assert!(close(moved.2, w, 0.1) && close(moved.3, h, 0.1));
    assert_eq!(paragraph(&doc, "Second line").1, second);
    let after = Picture::of(&doc, 2.0);
    assert_eq!(after.ink(2.0, (x, y, w, h)), 0, "nothing is left behind");
    assert_eq!(
        after.ink(2.0, moved),
        before.ink(2.0, (x, y, w, h)),
        "the same ink in the new place"
    );
}

#[test]
fn a_moved_paragraph_is_still_one_block_after_saving_and_moves_again() {
    let mut doc = open(page(TWO_LINES));
    let (para, (x, y, ..)) = paragraph(&doc, "Hello world");
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [20.0, 30.0] }),
        &[],
    );
    let mut doc = open(doc.save().unwrap());
    let (para, _) = paragraph(&doc, "Hello world");
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [5.0, -10.0] }),
        &[],
    );
    let (_, moved) = paragraph(&doc, "Hello world");
    assert!(
        close(moved.0, x + 25.0, 0.1) && close(moved.1, y + 20.0, 0.1),
        "{moved:?}"
    );
    assert_eq!(
        lines(&doc).len(),
        2,
        "moved twice, drawn once: {:?}",
        lines(&doc)
    );
}

#[test]
fn added_text_is_a_block_of_its_own_that_moves_and_goes() {
    let mut doc = open(page(TWO_LINES));
    let own: Vec<String> = doc
        .paragraphs(0)
        .unwrap()
        .into_iter()
        .map(|p| p.text)
        .collect();
    // On the same line as the page's own words, close beside them: read as
    // text it would be one sentence with them.
    let para = done(
        &mut doc,
        "text.add",
        json!({ "page": 0, "x": 172.0, "y": 88.0, "size": 12.0, "text": "Sara" }),
        &[CAIRO],
    );
    let mut all = doc.paragraphs(0).unwrap();
    assert_eq!(all[para].text, "Sara");
    let now: Vec<&str> = all.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(
        now,
        ["Hello world", "Sara", "Second line"],
        "met where it stands, and the page's own are as they were: {own:?}"
    );
    let added = all.remove(para);
    let (x, y) = (added.bbox.0, added.bbox.1);
    assert!(close(x, 172.0, 1.0) && close(y, 88.0, 1.0), "{x} {y}");

    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [100.0, 50.0] }),
        &[],
    );
    let moved = doc.paragraphs(0).unwrap()[para].bbox;
    assert!(
        close(moved.0, x + 100.0, 0.1) && close(moved.1, y + 50.0, 0.1),
        "{moved:?}"
    );

    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    let left: Vec<String> = doc
        .paragraphs(0)
        .unwrap()
        .into_iter()
        .map(|p| p.text)
        .collect();
    assert_eq!(left, own);
    let saved = open(doc.save().unwrap());
    assert!(!saved.extract_text(0).unwrap().contains("Sara"));
}

#[test]
fn a_paragraph_of_the_page_is_deleted() {
    let mut doc = open(page(TWO_LINES));
    let (para, bbox) = paragraph(&doc, "Hello world");
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    assert_eq!(Picture::of(&doc, 2.0).ink(2.0, bbox), 0);
    let saved = open(doc.save().unwrap());
    assert_eq!(saved.extract_text(0).unwrap(), "Second line");
}

#[test]
fn a_paragraph_is_made_larger_about_its_start_and_top() {
    let mut doc = open(page(TWO_LINES));
    let (para, (x, y, w, h)) = paragraph(&doc, "Hello world");
    let answer = call(
        &mut doc,
        "text.scale",
        json!({ "page": 0, "para": para, "factor": 1.5 }),
        &[],
    )
    .unwrap();
    assert!(
        close(answer["fontSize"].as_f64().unwrap() as f32, 18.0, 0.1),
        "{answer}"
    );
    let (_, larger) = paragraph(&doc, "Hello world");
    assert!(
        close(larger.0, x, 0.1) && close(larger.1, y, 0.1),
        "{larger:?}"
    );
    assert!(
        close(larger.2, w * 1.5, 0.2) && close(larger.3, h * 1.5, 0.2),
        "{larger:?} from {:?}",
        (w, h)
    );
}

#[test]
fn a_longer_correction_runs_on_instead_of_shrinking() {
    let mut doc = open(page(TWO_LINES));
    let para = done(
        &mut doc,
        "text.add",
        json!({ "page": 0, "x": 100.0, "y": 300.0, "size": 14.0, "text": "Sara" }),
        &[CAIRO],
    );
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "Sara Al Example and her team" }),
        &[CAIRO],
    )
    .unwrap();
    assert_eq!(answer["linesDrawn"], 1, "{answer}");
    assert_eq!(answer["shrunk"], false, "{answer}");
    assert!(
        close(answer["fontSize"].as_f64().unwrap() as f32, 14.0, 0.01),
        "{answer}"
    );
    let (at, bbox) = paragraph(&doc, "Sara Al Example and her team");
    assert_eq!(answer["para"], at);
    assert!(close(bbox.0, 100.0, 1.0) && bbox.2 > 100.0, "{bbox:?}");
}

/// A line had the size and the baseline of the letter in it that stands
/// highest or comes first, which may be the heading of the next column, or a
/// raised number: what replaced ten-point print came back in the heading's
/// size, and a sentence as small as the number of its note.
#[test]
fn words_are_replaced_in_the_size_that_most_of_them_have() {
    for (content, text, size, baseline) in [
        (
            "BT /F1 24 Tf 1 0 0 1 60 700 Tm (Heading) Tj ET \
             BT /F1 10 Tf 1 0 0 1 350 698 Tm (Small print) Tj ET",
            "Small print",
            10.0,
            102.0,
        ),
        (
            "BT /F1 12 Tf 1 0 0 1 60 700 Tm (The first note) Tj \
             /F1 7 Tf 1 0 0 1 130.5 705 Tm (1) Tj ET",
            "The first note1",
            12.0,
            100.0,
        ),
    ] {
        let mut doc = open(page(content));
        let (para, bbox) = paragraph(&doc, text);
        assert!(close(bbox.1, baseline - size, 0.1), "{text}: {bbox:?}");
        let was = doc.paragraphs(0).unwrap()[para].font_size;
        assert!(close(was, size, 0.1), "{text}: {was}");
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": "Changed" }),
            &[CAIRO],
        )
        .unwrap();
        // A face that is wider than the page's is drawn a little smaller.
        let now = answer["fontSize"].as_f64().unwrap() as f32;
        assert!(now > 0.74 * size && now < size + 0.1, "{text}: {answer}");
        let (_, at) = paragraph(&doc, "Changed");
        assert!(close(at.1 + now, baseline, 0.1), "{text}: {at:?}");
    }
}

/// A cell of a Word table, and a paragraph of Chrome's: each drawn behind a
/// clip of its own, which moved words must not stay behind.
#[test]
fn text_behind_a_clip_moves_out_of_it() {
    let mut doc = open(page(
        "q 90 690 200 24 re W* n BT /F1 12 Tf 1 0 0 1 100 700 Tm (Cell one) Tj ET Q \
         q 300 690 200 24 re W* n BT /F1 12 Tf 1 0 0 1 310 700 Tm (Cell two) Tj ET Q",
    ));
    let before = Picture::of(&doc, 2.0);
    let (para, bbox) = paragraph(&doc, "Cell one");
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [40.0, 300.0] }),
        &[],
    );
    let (_, moved) = paragraph(&doc, "Cell one");
    assert_eq!(
        Picture::of(&doc, 2.0).ink(2.0, moved),
        before.ink(2.0, bbox),
        "every letter is seen in the new place"
    );
    paragraph(&doc, "Cell two");
}

/// Two pages that draw the same form, the first of them twice.
fn pages_with_a_form() -> Vec<u8> {
    file(&[
        "<</Type/Catalog/Pages 2 0 R>>".into(),
        "<</Type/Pages/Kids[3 0 R 7 0 R]/Count 2/MediaBox[0 0 600 800]>>".into(),
        "<</Type/Page/Parent 2 0 R/Resources<</XObject<</Fm 6 0 R>>>>/Contents 4 0 R>>".into(),
        stream("", "q /Fm Do Q q 1 0 0 1 0 -300 cm /Fm Do Q"),
        HELVETICA.into(),
        stream(
            "/Type/XObject/Subtype/Form/BBox[80 600 400 760]\
             /Resources<</Font<</F1 5 0 R>>>>",
            TWO_LINES,
        ),
        "<</Type/Page/Parent 2 0 R/Resources<</XObject<</Fm 6 0 R>>>>/Contents 8 0 R>>".into(),
        stream("", "/Fm Do"),
    ])
}

/// Text inside a form was not found, so nothing was taken off the page and
/// the new words were drawn over the old: they read "HCheanllgoe…".
#[test]
fn text_inside_a_form_is_replaced_not_drawn_over() {
    let mut doc = open(pages_with_a_form());
    let (para, bbox) = paragraph(&doc, "Hello world");
    doc.replace_paragraph(0, para, "Changed", CAIRO).unwrap();
    let said: Vec<String> = lines(&doc).into_iter().map(|l| l.0).collect();
    assert_eq!(
        said,
        ["Changed", "Second line", "Hello world", "Second line"],
        "only the one that was changed is changed"
    );
    let (_, at) = paragraph(&doc, "Changed");
    assert!(
        close(at.0, bbox.0, 1.0) && close(at.1, bbox.1, 1.5),
        "{at:?}"
    );
    assert_eq!(
        doc.extract_text(1).unwrap(),
        "Hello world\nSecond line",
        "the other page draws the form as it was"
    );
}

#[test]
fn text_inside_a_form_is_moved_out_of_its_box_and_deleted() {
    let mut doc = open(pages_with_a_form());
    let before = Picture::of(&doc, 2.0);
    let (para, bbox) = paragraph(&doc, "Hello world");
    // Past the edge of the form's /BBox, which clips what the form draws.
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [330.0, 20.0] }),
        &[],
    );
    let moved = doc.paragraphs(0).unwrap()[para].bbox;
    assert!(
        close(moved.0, bbox.0 + 330.0, 0.1) && close(moved.1, bbox.1 + 20.0, 0.1),
        "{moved:?}"
    );
    assert_eq!(
        Picture::of(&doc, 2.0).ink(2.0, moved),
        before.ink(2.0, bbox)
    );
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    let said: Vec<String> = lines(&doc).into_iter().map(|l| l.0).collect();
    assert_eq!(said, ["Second line", "Hello world", "Second line"]);
    assert_eq!(doc.extract_text(1).unwrap(), "Hello world\nSecond line");
}

#[test]
fn text_is_added_where_the_reader_pointed_on_any_page() {
    for (seen, extra) in SEEN {
        let mut doc = open(page_with(TWO_LINES, extra));
        doc.add_text(0, 200.0, 300.0, 14.0, "Sara", CAIRO).unwrap();
        let (_, at) = paragraph(&doc, "Sara");
        assert!(
            close(at.0, 200.0, 1.0) && close(at.1, 300.0, 1.0) && at.2 > at.3,
            "{seen}: {at:?}"
        );
    }
}

#[test]
fn a_paragraph_is_replaced_in_its_place_on_any_page() {
    for (seen, extra) in SEEN {
        let mut doc = open(seen_upright(extra));
        let (para, bbox) = paragraph(&doc, "Hello world");
        doc.replace_paragraph(0, para, "Changed", CAIRO).unwrap();
        let said: Vec<String> = lines(&doc).into_iter().map(|l| l.0).collect();
        assert_eq!(said, ["Changed", "Second line"], "{seen}");
        let (_, at) = paragraph(&doc, "Changed");
        assert!(
            close(at.0, bbox.0, 1.0) && close(at.1, bbox.1, 1.5),
            "{seen}: {at:?} for {bbox:?}"
        );
        // And in its own font, by its own codes.
        let mut doc = open(seen_upright(extra));
        doc.replace_paragraph(0, para, "Held words", &[]).unwrap();
        let (_, at) = paragraph(&doc, "Held words");
        assert!(
            close(at.0, bbox.0, 1.0) && close(at.1, bbox.1, 1.5),
            "{seen}, own font: {at:?} for {bbox:?}"
        );
    }
}

#[test]
fn a_paragraph_is_moved_scaled_and_deleted_as_shown_on_any_page() {
    for (seen, extra) in SEEN {
        let mut doc = open(seen_upright(extra));
        let (para, (x, y, w, h)) = paragraph(&doc, "Hello world");
        let para = done(
            &mut doc,
            "text.move",
            json!({ "page": 0, "para": para, "by": [30.0, 40.0] }),
            &[],
        );
        let at = doc.paragraphs(0).unwrap()[para].bbox;
        assert!(
            close(at.0, x + 30.0, 0.2) && close(at.1, y + 40.0, 0.2) && close(at.2, w, 0.2),
            "{seen}: moved to {at:?}"
        );
        let para = done(
            &mut doc,
            "text.scale",
            json!({ "page": 0, "para": para, "factor": 2.0 }),
            &[],
        );
        let at = doc.paragraphs(0).unwrap()[para].bbox;
        assert!(
            close(at.0, x + 30.0, 0.2)
                && close(at.1, y + 40.0, 0.2)
                && close(at.2, w * 2.0, 0.4)
                && close(at.3, h * 2.0, 0.4),
            "{seen}: scaled to {at:?}"
        );
        done(
            &mut doc,
            "text.delete",
            json!({ "page": 0, "para": para }),
            &[],
        );
        let said: Vec<String> = lines(&doc).into_iter().map(|l| l.0).collect();
        assert_eq!(said, ["Second line"], "{seen}");
    }
}

/// Every letter of these texts and how often it comes, spaces aside.
fn letters<'a>(texts: impl Iterator<Item = &'a str>) -> BTreeMap<char, usize> {
    let mut out = BTreeMap::new();
    for c in texts.flat_map(str::chars).filter(|c| !c.is_whitespace()) {
        *out.entry(c).or_default() += 1;
    }
    out
}

/// Documents people have. Word starts a line with spaces nobody sees, draws
/// a heading's number on its own and sets lines close under one another;
/// InDesign and Google Docs place every few letters. Taken up by where its
/// operators start, a paragraph left some of its words behind, or took a
/// neighbour's with it.
#[test]
fn exactly_the_paragraph_that_was_meant_is_taken_off_or_moved_in_real_documents() {
    let real: [(&str, usize, &[usize]); 5] = [
        ("A_arwikibooks_mediawiki_guide_word2007.pdf", 1, &[0, 10]),
        (
            "A_un_rome_statute_A-CONF.183-9-AR_word_pdfmaker6.pdf",
            1,
            &[0, 3],
        ),
        (
            "A_worldbank_malpass_g7_briefing_AR_word2016_pdftools.pdf",
            0,
            &[0, 9],
        ),
        (
            "B_wmf_welcome_to_wikipedia_arabic_indesign_cs5_p1-5.pdf",
            1,
            &[4],
        ),
        ("D_gdocs_digital_safety_guide_ar_skia_m130.pdf", 0, &[4]),
    ];
    for (name, page, paras) in real {
        let bytes = corpus(&format!("realworld/{name}"));
        let first = open(bytes.clone());
        let all = first.paragraphs(page).unwrap();
        let others = |doc: &Document, but: Option<usize>| {
            let now = doc.paragraphs(page).unwrap();
            letters(
                now.iter()
                    .enumerate()
                    .filter(|(i, _)| Some(*i) != but)
                    .map(|(_, p)| p.text.as_str()),
            )
        };
        for &para in paras {
            let text = &all[para].text;
            let own = letters([text.as_str()].into_iter());
            let rest = others(&first, Some(para));
            let mut doc = open(bytes.clone());
            done(
                &mut doc,
                "text.delete",
                json!({ "page": page, "para": para }),
                &[],
            );
            assert_eq!(others(&doc, None), rest, "{name} {para} {text:?}: deleted");

            let mut doc = open(bytes.clone());
            let now = done(
                &mut doc,
                "text.move",
                json!({ "page": page, "para": para, "by": [6.0, 10.0] }),
                &[],
            );
            let moved = doc.paragraphs(page).unwrap()[now].text.clone();
            assert_eq!(
                letters([moved.as_str()].into_iter()),
                own,
                "{name} {para} {text:?}: moved, it reads {moved:?}"
            );
            assert_eq!(
                others(&doc, Some(now)),
                rest,
                "{name} {para} {text:?}: moved"
            );
        }
    }
}

/// Real pages: every paragraph that has plain paper to go to is moved, and
/// what is drawn and what is read must be exactly what it was, elsewhere.
#[test]
fn a_moved_paragraph_looks_and_reads_as_it_did_on_real_pages() {
    for name in [
        "raw-amiri-cid-identity-tounicode.pdf",
        "chrome-cairo-mixed-invoice.pdf",
        "chrome-amiri-tashkeel-ligatures.pdf",
        "chrome-notonaskh-justified-3pages.pdf",
        "chrome-windows-arial-tahoma-times.pdf",
        "coretext-geezapro-paragraphs.pdf",
        "reportlab-visual-presentation-forms.pdf",
    ] {
        let scale = 1.0;
        let by = (7.0f32, 11.0f32);
        let bytes = corpus(&format!("generated/{name}"));
        let first = open(bytes.clone());
        let count = first.paragraphs(0).unwrap().len();
        assert!(count > 0, "{name}");
        let before = Picture::of(&first, scale);
        let mut tried = 0;
        for para in (0..count).step_by((count / 2).max(1)) {
            let text = first.paragraphs(0).unwrap()[para].text.clone();
            let bbox = first.paragraphs(0).unwrap()[para].bbox;
            let mut gone = open(bytes.clone());
            done(
                &mut gone,
                "text.delete",
                json!({ "page": 0, "para": para }),
                &[],
            );
            let without = Picture::of(&gone, scale);
            let mut doc = open(bytes.clone());
            let now = done(
                &mut doc,
                "text.move",
                json!({ "page": 0, "para": para, "by": [by.0, by.1] }),
                &[],
            );
            let moved = doc.paragraphs(0).unwrap()[now].clone();
            assert_eq!(moved.text, text, "{name} {para}");
            assert!(
                close(moved.bbox.0, bbox.0 + by.0, 0.2)
                    && close(moved.bbox.1, bbox.1 + by.1, 0.2)
                    && close(moved.bbox.2, bbox.2, 0.2),
                "{name} {para}: {:?} from {bbox:?}",
                moved.bbox
            );
            let after = Picture::of(&doc, scale);
            let shift = ((by.0 * scale) as i64, (by.1 * scale) as i64);
            let (lost, gained, ink) = astray(&before, &without, &after, shift);
            // Nothing is lost. The last half a point of a letter that stood
            // against the edge of its clip, as the first and last of a line
            // Chrome wrote may, was cut off by it, and is whole where there
            // is none.
            assert!(
                lost * 1000 <= ink && gained <= 2,
                "{name} {para} {text:?}: {lost} pixels lost of {ink}, {gained} columns gained"
            );
            tried += 1;
        }
        assert!(tried > 0, "{name}");
    }
}

#[test]
fn arabic_that_was_added_grows_to_the_left_and_moves_whole() {
    let mut doc = open(page(TWO_LINES));
    let para = done(
        &mut doc,
        "text.add",
        json!({ "page": 0, "x": 500.0, "y": 300.0, "size": 14.0, "text": "سارة" }),
        &[AMIRI],
    );
    let before = doc.paragraphs(0).unwrap()[para].bbox;
    assert!(close(before.0 + before.2, 500.0, 1.0), "{before:?}");
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "سارة ومن معها في الفريق" }),
        &[AMIRI],
    )
    .unwrap();
    assert_eq!(answer["linesDrawn"], 1, "{answer}");
    assert_eq!(answer["shrunk"], false, "{answer}");
    let (para, after) = paragraph(&doc, "سارة ومن معها في الفريق");
    assert!(close(after.0 + after.2, 500.0, 1.0), "{after:?}");
    assert!(after.2 > before.2 * 2.0);
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [-50.0, 25.0] }),
        &[],
    );
    let (_, moved) = paragraph(&doc, "سارة ومن معها في الفريق");
    assert!(
        close(moved.0, after.0 - 50.0, 0.1) && close(moved.1, after.1 + 25.0, 0.1),
        "{moved:?}"
    );
}

/// What the engine says of each paragraph: its words, whether it can be
/// moved, whether it is a block of its own, and how wide its lines run.
fn said(doc: &Document) -> Vec<(String, bool, bool, Option<f32>)> {
    let paragraphs = doc.paragraphs(0).unwrap();
    let about = doc.paragraph_fonts(0).unwrap();
    assert_eq!(paragraphs.len(), about.len());
    paragraphs
        .into_iter()
        .zip(about)
        .map(|(p, a)| (p.text, a.movable, a.added, a.run))
        .collect()
}

/// Three lines wrapped at some 170 points, far from everything else.
const THREE_LINES: &str =
    "BT /F1 12 Tf 14 TL 1 0 0 1 100 700 Tm (The first line of three that) Tj \
     T* (were wrapped where the room) Tj T* (ended) Tj ET";

#[test]
fn each_paragraph_says_what_can_be_done_with_it() {
    let mut doc = open(page(TWO_LINES));
    assert_eq!(
        said(&doc),
        [
            ("Hello world".into(), true, false, None),
            ("Second line".into(), true, false, None)
        ]
    );
    let para = done(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": "Changed" }),
        &[CAIRO],
    );
    assert_eq!(said(&doc)[para], ("Changed".into(), true, true, None));

    // Several lines of the page's own wrap where they did, and a block that
    // was set to a width is kept to it.
    let mut doc = open(page(THREE_LINES));
    let (text, movable, added, run) = said(&doc).remove(0);
    assert_eq!((movable, added), (true, false), "{text}");
    let width = doc.paragraphs(0).unwrap()[0].bbox.2;
    assert!(run.is_some_and(|run| close(run, width, 0.1)), "{run:?}");
    let para = done(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": text, "width": 90.0 }),
        &[],
    );
    let kept = &said(&open(doc.save().unwrap()))[para];
    assert_eq!((kept.0.as_str(), kept.2), (text.as_str(), true));
    assert!(kept.3.is_some_and(|run| close(run, 90.0, 0.1)), "{kept:?}");
}

/// New words of several lines, or longer than the page is wide, are added in
/// one go: as large as they were asked for, whatever is printed under them.
#[test]
fn several_lines_are_added_at_once_and_never_made_smaller() {
    let set_at = |doc: &Document, para: usize| {
        let p = doc.paragraphs(0).unwrap()[para].clone();
        (p.text, p.font_size, p.bbox)
    };
    let run = |doc: &Document, para: usize| doc.paragraph_fonts(0).unwrap()[para].run;

    // Right above the page's own line, and over it.
    let mut doc = open(page(TWO_LINES));
    let text = "First line\nSecond\n\nFourth";
    let para = done(
        &mut doc,
        "text.add",
        json!({ "page": 0, "x": 100.0, "y": 70.0, "size": 14.0, "text": text }),
        &[CAIRO],
    );
    let doc = open(doc.save().unwrap());
    let (said, size, (x, y, _, h)) = set_at(&doc, para);
    assert_eq!(said, text);
    assert!(close(size, 14.0, 0.05), "{size}");
    assert!(close(x, 100.0, 1.5) && close(y, 70.0, 1.5), "{x} {y}");
    // Three rows down from the first, 1.2 of the size each.
    assert!(close(h, 3.0 * 16.8 + 16.8, 1.0), "{h}");
    assert_eq!(run(&doc, para), None, "each line was ended by the person");
    assert!(paragraph(&doc, "Hello world").0 < 4);

    // Kept to a width: to the right of where it starts, or, Arabic, to the left.
    for (text, font, edge) in [
        ("one two three four five six seven eight", CAIRO, 0.0),
        ("واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية", AMIRI, -90.0),
    ] {
        let mut doc = open(page(TWO_LINES));
        let para = done(
            &mut doc,
            "text.add",
            json!({ "page": 0, "x": 300.0, "y": 60.0, "size": 14.0, "text": text, "width": 90.0 }),
            &[font],
        );
        let doc = open(doc.save().unwrap());
        let (said, size, (x, y, w, h)) = set_at(&doc, para);
        assert_eq!(said, text);
        assert!(close(size, 14.0, 0.05), "{text}: {size}");
        assert!(
            x >= 300.0 + edge - 1.0 && x + w <= 390.0 + edge + 1.0 && w > 45.0,
            "{text}: {x} {w}"
        );
        assert!(close(y, 60.0, 1.5) && h > 2.0 * 16.8, "{text}: {y} {h}");
        let kept = run(&doc, para).unwrap();
        assert!(close(kept, 90.0, 0.1), "{text}: {kept}");
    }

    let bytes = page(TWO_LINES);
    let mut doc = open(bytes.clone());
    for width in [0.0, -5.0] {
        let args =
            json!({ "page": 0, "x": 9.0, "y": 9.0, "size": 9.0, "text": "a", "width": width });
        let refused = call(&mut doc, "text.add", args, &[CAIRO]).unwrap_err();
        assert!(refused.starts_with("E_ARGS"), "{refused}");
    }
    assert!(doc.save().unwrap() == bytes, "a refusal changes nothing");
}

/// What was typed as lines of their own stays so when a letter of it is
/// corrected later, a blank line between them too.
#[test]
fn the_breaks_a_person_typed_stay_when_the_text_is_corrected() {
    let typed = "Example Company\nKing Road\n\nRiyadh";
    for font in [vec![CAIRO], vec![]] {
        let mut doc = open(page(TWO_LINES));
        let para = done(
            &mut doc,
            "text.add",
            json!({ "page": 0, "x": 300.0, "y": 200.0, "size": 12.0, "text": "Example" }),
            &[CAIRO],
        );
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": typed }),
            &[CAIRO],
        )
        .unwrap();
        assert_eq!(answer["linesDrawn"], 3, "{answer}");
        let mut doc = open(doc.save().unwrap());
        let para = answer["para"].as_u64().unwrap() as usize;
        let was = doc.paragraphs(0).unwrap()[para].clone();
        assert_eq!(was.text, typed);
        assert_eq!(was.lines.len(), 3);
        assert!(close(was.bbox.0, 300.0, 1.0) && close(was.bbox.1, 200.0, 1.0));
        // Four rows of it, one of them blank.
        assert!(close(was.bbox.3, 3.0 * was.leading + 14.4, 0.5), "{was:?}");

        // The longest of them is made longer still: it runs on.
        let corrected = "Example Company and Riyadh\nKing Road\n\nRiyadh";
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": corrected }),
            &font,
        )
        .unwrap();
        assert_eq!(answer["linesDrawn"], 3, "{answer}");
        assert_eq!(answer["shrunk"], false, "{answer}");
        let para = answer["para"].as_u64().unwrap() as usize;
        let now = &doc.paragraphs(0).unwrap()[para];
        assert_eq!(now.text, corrected);
        assert!(
            now.bbox.2 > was.bbox.2,
            "{:?} from {:?}",
            now.bbox,
            was.bbox
        );
        assert_eq!(said(&doc)[para].3, None, "nobody set it to a width");
    }
}

/// A picture of a page with bars where the words of `TWO_LINES` are, four
/// points to a pixel; `paper` is how light it is at a pixel beside them.
fn picture_of_words(paper: impl Fn(usize, usize) -> u8) -> String {
    let (width, height) = (150, 200);
    let mut picture = String::new();
    for y in 0..height {
        for x in 0..width {
            let inked = [(22, 16), (37, 16)].iter().any(|(top, long)| {
                (*top..top + 3).contains(&y) && (25..25 + long).contains(&x) && x % 4 != 0
            });
            let v = if inked { 0 } else { paper(x, y) };
            picture.push_str(&format!("{v:02x}"));
        }
    }
    picture.push('>');
    stream(
        &format!(
            "/Type/XObject/Subtype/Image/Width {width}/Height {height}\
             /ColorSpace/DeviceGray/BitsPerComponent 8/Filter/ASCIIHexDecode"
        ),
        &picture,
    )
}

/// A scanned page: that picture, and the same words again as invisible text
/// over it.
fn scanned(paper: impl Fn(usize, usize) -> u8) -> Vec<u8> {
    page_of(
        &format!("q 600 0 0 800 0 0 cm /Im Do Q 3 Tr {TWO_LINES}"),
        "/XObject<</Im 6 0 R>>",
        "",
        &[picture_of_words(paper)],
    )
}

#[test]
fn words_over_a_scans_picture_are_covered_and_not_said_to_move() {
    let bytes = scanned(|_, _| 250);
    let mut doc = open(bytes.clone());
    assert_eq!(
        said(&doc),
        [
            ("Hello world".into(), false, false, None),
            ("Second line".into(), false, false, None)
        ]
    );
    for (op, args) in [
        (
            "text.move",
            json!({ "page": 0, "para": 0, "by": [10.0, 10.0] }),
        ),
        ("text.scale", json!({ "page": 0, "para": 0, "factor": 2.0 })),
        (
            "text.replace",
            json!({ "page": 0, "para": 0, "text": "Changed", "by": [10.0, 10.0] }),
        ),
    ] {
        let refused = call(&mut doc, op, args, &[CAIRO]).unwrap_err();
        assert!(refused.starts_with("E_PICTURE"), "{op}: {refused}");
    }
    assert!(doc.save().unwrap() == bytes, "a refusal changes nothing");
    let room = call(&mut doc, "text.room", json!({ "page": 0, "para": 0 }), &[]).unwrap();
    assert!(room["width"].as_f64().unwrap() > 60.0, "{room}");

    let (_, first) = paragraph(&doc, "Hello world");
    let (_, second) = paragraph(&doc, "Second line");
    let before = Picture::of(&doc, 1.0);
    assert!(before.ink(1.0, first) > 100 && before.ink(1.0, second) > 100);
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": 0 }),
        &[],
    );
    let after = Picture::of(&doc, 1.0);
    assert_eq!(after.ink(1.0, first), 0, "the picture's words are covered");
    assert_eq!(after.ink(1.0, second), before.ink(1.0, second));
    assert_eq!(doc.extract_text(0).unwrap(), "Second line");

    // Words that took the place of a scan's are seen, and can be moved.
    let mut doc = open(bytes);
    let para = done(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": "Changed" }),
        &[CAIRO],
    );
    assert_eq!(said(&doc)[para], ("Changed".into(), true, true, None));
    let (_, at) = paragraph(&doc, "Changed");
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [200.0, 200.0] }),
        &[],
    );
    let after = Picture::of(&doc, 1.0);
    assert_eq!(after.ink(1.0, first), 0, "nothing is left where they were");
    assert!(after.ink(1.0, (at.0 + 200.0, at.1 + 200.0, at.2, at.3)) > 20);
}

/// Some scanners put the words they read under the picture instead of over it
/// unseen: ordinary text, and the picture drawn on top of it. Moving it would
/// put a second copy of the words on the page.
#[test]
fn words_under_a_scans_picture_are_like_those_unseen_over_it() {
    let under = |clip: &str| {
        page_of(
            &format!("{TWO_LINES} q {clip} 600 0 0 800 0 0 cm /Im Do Q"),
            "/XObject<</Im 6 0 R>>",
            "",
            &[picture_of_words(|_, _| 250)],
        )
    };
    let bytes = under("");
    let mut doc = open(bytes.clone());
    assert_eq!(
        said(&doc),
        [
            ("Hello world".into(), false, false, None),
            ("Second line".into(), false, false, None)
        ]
    );
    for (op, more) in [
        ("text.move", json!({ "by": [10.0, 10.0] })),
        ("text.scale", json!({ "factor": 2.0 })),
        (
            "text.replace",
            json!({ "text": "Changed", "by": [10.0, 10.0] }),
        ),
    ] {
        let mut args = json!({ "page": 0, "para": 0 });
        for (key, value) in more.as_object().unwrap() {
            args[key] = value.clone();
        }
        let refused = call(&mut doc, op, args, &[CAIRO]).expect_err(op);
        assert!(refused.starts_with("E_PICTURE"), "{op}: {refused}");
    }
    assert!(doc.save().unwrap() == bytes, "a refusal changes nothing");

    // Corrected and deleted they can be: the picture's words are covered.
    let (_, first) = paragraph(&doc, "Hello world");
    let (_, second) = paragraph(&doc, "Second line");
    let para = done(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": "Hi" }),
        &[CAIRO],
    );
    assert_eq!(said(&doc)[para], ("Hi".into(), true, true, None));
    let beside = (first.0 + 20.0, first.1, first.2 - 20.0, first.3);
    assert_eq!(Picture::of(&doc, 1.0).ink(1.0, beside), 0);
    let (para, _) = paragraph(&doc, "Second line");
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    assert_eq!(Picture::of(&doc, 1.0).ink(1.0, second), 0);

    // Page layout programs cut a picture by a clip: these words are beside
    // what is seen of it, and are seen themselves.
    let mut doc = open(under("300 0 300 800 re W n"));
    assert!(said(&doc).iter().all(|(_, movable, ..)| *movable));
    let (_, was) = paragraph(&doc, "Hello world");
    done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": 0, "by": [0.0, 200.0] }),
        &[],
    );
    let after = Picture::of(&doc, 1.0);
    assert_eq!(after.ink(1.0, was), 0);
    assert!(after.ink(1.0, (was.0, was.1 + 200.0, was.2, was.3)) > 100);
}

/// A form that draws itself is a broken file. A copy of it for the words
/// that change would no longer be the same loop, and draw them once more
/// with every edit: they stay as they are, and so does the picture under
/// them, which is not left painted over.
#[test]
fn words_in_a_form_that_draws_itself_are_left_alone() {
    let bytes = page_of(
        "q 600 0 0 800 0 0 cm /Im Do Q /Fm Do",
        "/XObject<</Im 6 0 R/Fm 7 0 R>>",
        "",
        &[
            picture_of_words(|_, _| 250),
            stream(
                "/Type/XObject/Subtype/Form/BBox[0 0 600 800]\
                 /Resources<</Font<</F1 5 0 R>>/XObject<</Fm 7 0 R>>>>",
                &format!("{TWO_LINES} 1 0 0 1 9 9 cm /Fm Do"),
            ),
        ],
    );
    let mut doc = open(bytes.clone());
    let (para, _) = paragraph(&doc, "Hello world");
    for (op, more) in [
        ("text.move", json!({ "by": [10.0, 10.0] })),
        ("text.scale", json!({ "factor": 2.0 })),
        ("text.replace", json!({ "text": "Changed" })),
        ("text.delete", json!({})),
    ] {
        let mut args = json!({ "page": 0, "para": para });
        for (key, value) in more.as_object().unwrap() {
            args[key] = value.clone();
        }
        let refused = call(&mut doc, op, args, &[CAIRO]).expect_err(op);
        assert!(refused.starts_with("E_EDIT"), "{op}: {refused}");
    }
    assert!(doc.save().unwrap() == bytes, "a refusal changes nothing");
}

/// Over something no one colour can cover, a delete would leave the words in
/// sight: it is refused rather than said to be done.
#[test]
fn words_in_a_picture_that_nothing_covers_are_not_said_to_be_deleted() {
    let bytes = scanned(|x, y| if (x + y) % 2 == 0 { 255 } else { 120 });
    let mut doc = open(bytes.clone());
    let refused = call(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": 0 }),
        &[],
    )
    .unwrap_err();
    assert!(refused.starts_with("E_PICTURE"), "{refused}");
    assert!(doc.save().unwrap() == bytes);
}

/// How far a line of "Hello world" may run, with something beside it.
fn room_with(beside: &str) -> (Document, f32, f32) {
    let mut doc = open(page(&format!("{TWO_LINES} {beside}")));
    let (para, _) = paragraph(&doc, "Hello world");
    let room = call(
        &mut doc,
        "text.room",
        json!({ "page": 0, "para": para }),
        &[],
    )
    .unwrap();
    let side = |k: &str| room[k].as_f64().unwrap() as f32;
    let (width, height) = (side("width"), side("height"));
    (doc, width, height)
}

#[test]
fn a_line_runs_on_until_it_meets_words_a_rule_a_picture_or_the_margin() {
    let long = "Hello world and everyone in it who reads this one line to its very end and on";
    for (beside, meets, at) in [
        (
            "BT /F1 12 Tf 1 0 0 1 300 700 Tm (Beside) Tj ET",
            "words",
            300.0,
        ),
        ("0 0 0 RG 1 w 250 640 m 250 760 l S", "a rule", 250.0),
        (
            "q 0.2 0.4 0.6 rg 280 650 150 90 re f Q",
            "a picture's edge",
            280.0,
        ),
        ("", "the page's margin", 600.0),
    ] {
        let (mut doc, width, _) = room_with(beside);
        let end = 100.0 + width;
        assert!(
            end < at && end > at - 30.0 || meets == "the page's margin",
            "{meets}: {end}"
        );
        assert!(end > 230.0 && end < 600.0 - 15.0, "{meets}: {end}");
        let (para, _) = paragraph(&doc, "Hello world");
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": long }),
            &[CAIRO],
        )
        .unwrap();
        let para = answer["para"].as_u64().unwrap() as usize;
        let now = &doc.paragraphs(0).unwrap()[para];
        assert_eq!(now.text, long, "{meets}");
        assert!(
            now.bbox.0 + now.bbox.2 <= end + 0.5,
            "{meets}: {:?}",
            now.bbox
        );
        assert_eq!(answer["shrunk"], false, "{meets}: {answer}");
        // It wrapped only because the room was used up, and at that width.
        if answer["linesDrawn"] != 1 {
            assert!(
                now.bbox.2 > 0.6 * width,
                "{meets}: {:?} of {width}",
                now.bbox
            );
            assert!(said(&doc)[para].3.is_some_and(|run| close(run, width, 0.5)));
        }
        // The second line, 60 points down, is as it was.
        assert!(now.bbox.1 + now.bbox.3 < 150.0, "{meets}: {:?}", now.bbox);
    }
}

/// A form's line to write on, under the words or beside them, does not stop
/// them: that is where they are meant to go.
#[test]
fn a_line_to_write_on_does_not_stop_the_words() {
    let (_, width, _) = room_with("0 0 0 RG 0.7 w 95 697 m 500 697 l S");
    assert!(width > 380.0, "{width}");
    let (_, width, _) =
        room_with("BT /F1 12 Tf 1 0 0 1 190 700 Tm (..............................) Tj ET");
    assert!(width > 200.0, "{width}");
}

/// Hemmed in on every side the letters are made smaller, and it is said.
#[test]
fn words_are_made_smaller_only_where_there_is_no_room_at_all() {
    // In the next column, and in larger letters under it.
    let words = "BT /F1 12 Tf 1 0 0 1 185 700 Tm (Beside) Tj \
         /F1 20 Tf 1 0 0 1 100 679 Tm (Close under it) Tj ET";
    let (mut doc, ..) = room_with(words);
    let (para, _) = paragraph(&doc, "Hello world");
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "Hello world, twice" }),
        &[CAIRO],
    )
    .unwrap();
    assert_eq!(answer["shrunk"], true, "{answer}");
}

#[test]
fn several_lines_keep_their_width_and_grow_down() {
    let mut doc = open(page(THREE_LINES));
    let was = doc.paragraphs(0).unwrap()[0].clone();
    assert_eq!(was.lines.len(), 3);
    let longer = format!("{} and then went on for a good while after that", was.text);
    for font in [vec![], vec![CAIRO]] {
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": 0, "text": longer }),
            &font,
        )
        .unwrap();
        assert_eq!(answer["shrunk"], false, "{answer}");
        assert!(answer["linesDrawn"].as_u64().unwrap() > 3, "{answer}");
        let now = &doc.paragraphs(0).unwrap()[0];
        assert_eq!(now.text, longer);
        assert!(
            now.bbox.2 <= was.bbox.2 + 1.0,
            "{:?} of {:?}",
            now.bbox,
            was.bbox
        );
        assert!(close(now.bbox.0, was.bbox.0, 1.0));
    }
}

/// Dragging the edge of a block sends the words it has with another width.
#[test]
fn the_same_words_are_set_to_another_width_and_moved_in_one_change() {
    let mut doc = open(page(THREE_LINES));
    let was = doc.paragraphs(0).unwrap()[0].clone();
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": was.text, "width": 400.0, "by": [20.0, 35.0] }),
        &[],
    )
    .unwrap();
    assert_eq!(answer["linesDrawn"], 1, "{answer}");
    assert_eq!(answer["fontSubstituted"], false, "{answer}");
    assert_eq!(answer["fontSize"], 12.0, "{answer}");
    let now = doc.paragraphs(0).unwrap()[0].clone();
    assert_eq!(now.text, was.text);
    assert!(
        close(now.bbox.0, was.bbox.0 + 20.0, 0.5) && close(now.bbox.1, was.bbox.1 + 35.0, 0.5),
        "{:?} from {:?}",
        now.bbox,
        was.bbox
    );
    // And it stays that wide for whatever is written in it next.
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": 0, "text": format!("{} {}", was.text, was.text) }),
        &[],
    )
    .unwrap();
    assert_eq!(answer["linesDrawn"], 2, "{answer}");
}

/// A width the person sets is one they saw the lines at: the words keep their
/// size and run down over whatever is there, at the foot of the page too.
#[test]
fn a_width_that_is_given_never_makes_the_letters_smaller() {
    let words = "Name: someone with a longer name than that";
    // Words added in the empty foot of the page, and the page's own line with
    // another close under it.
    let foot = |doc: &mut Document| {
        done(
            doc,
            "text.add",
            json!({ "page": 0, "x": 100.0, "y": 745.0, "size": 14.0, "text": "Name:" }),
            &[CAIRO],
        )
    };
    let own = |doc: &mut Document| paragraph(doc, "Hello world").0;
    type Place<'a> = &'a dyn Fn(&mut Document) -> usize;
    for (place, size) in [(&foot as Place<'_>, 14.0), (&own, 12.0)] {
        for font in [vec![CAIRO], vec![]] {
            let mut doc = open(page(TWO_LINES));
            let para = place(&mut doc);
            let was = doc.paragraphs(0).unwrap()[para].bbox;
            // Its own font has only the letters that were typed.
            let text = if font.is_empty() && size == 14.0 {
                "Name: Name: Name: Name: Name: Name:"
            } else {
                words
            };
            // What the size is without anything to fit it into.
            let args = json!({ "page": 0, "para": para, "text": "Name:" });
            let free = call(&mut open(doc.save().unwrap()), "text.replace", args, &font);
            let free = free.unwrap()["fontSize"].as_f64().unwrap() as f32;
            assert!(free > 0.7 * size, "{free}");

            let answer = call(
                &mut doc,
                "text.replace",
                json!({ "page": 0, "para": para, "text": text, "width": 91.0 }),
                &font,
            )
            .unwrap();
            assert_eq!(answer["shrunk"], false, "{answer}");
            assert!(
                close(answer["fontSize"].as_f64().unwrap() as f32, free, 0.01),
                "{answer} for {free}"
            );
            assert!(answer["linesDrawn"].as_u64().unwrap() >= 3, "{answer}");
            let doc = open(doc.save().unwrap());
            let (now, box_now) = paragraph(&doc, text);
            let size_now = doc.paragraphs(0).unwrap()[now].font_size;
            assert!(close(size_now, free, 0.05), "{size_now} for {free}");
            assert!(
                close(box_now.0, was.0, 1.5) && close(box_now.1, was.1, 1.5),
                "{box_now:?} from {was:?}"
            );
            assert!(box_now.2 <= 91.5 && box_now.3 > 2.5 * free, "{box_now:?}");
        }
    }
}

/// Words added to the page, `but` with this of them.
fn added_at(but: Value) -> (&'static str, Value) {
    let mut args = json!({ "page": 0, "x": 72.0, "y": 100.0, "size": 12.0, "text": "Hello" });
    for (key, value) in but.as_object().unwrap() {
        args[key] = value.clone();
    }
    ("text.add", args)
}

#[test]
fn a_width_that_no_page_has_is_none_at_all() {
    for (op, args) in [
        added_at(json!({ "width": 1.0e20 })),
        added_at(json!({ "width": 1.0e20, "text": "مرحبا" })),
        (
            "text.replace",
            json!({ "page": 0, "para": 0, "text": "Hello again", "width": 3.0e38 }),
        ),
    ] {
        let mut doc = open(page(TWO_LINES));
        let words = args["text"].as_str().unwrap().to_owned();
        done(&mut doc, op, args, &[CAIRO]);
        let doc = open(doc.save().unwrap());
        let (at, box_now) = paragraph(&doc, &words);
        assert!(box_now.0 >= 0.0 && box_now.2 < 100.0, "{box_now:?}");
        let run = doc.paragraph_fonts(0).unwrap()[at].run;
        assert!(run.is_some_and(|run| run > 1.0e4), "{run:?}");
    }
}

#[test]
fn a_page_full_of_blocks_takes_no_more_and_stays_as_it_was() {
    let mut content = String::new();
    for n in 0..1_000 {
        let (x, y) = (20 + n % 40 * 14, 800 - n / 40 * 30);
        content.push_str(&format!(
            "/WarraqText <</Id {}>> BDC q 1 0 0 1 {x} {y} cm BT /F1 9 Tf (a) Tj ET Q EMC\n",
            n + 1
        ));
    }
    let mut doc = open(page(&content));
    // Its content and a font are this session's own by now: the refused
    // change lets go of the first, and must bring it back.
    let args = json!({ "page": 0, "para": 0, "text": "b" });
    done(&mut doc, "text.replace", args, &[CAIRO]);
    let (before, looks) = (doc.save().unwrap(), Picture::of(&doc, 1.0));
    let (op, args) = added_at(json!({ "y": 20.0 }));
    let refused = call(&mut doc, op, args, &[CAIRO]).expect_err("there is no room for it");
    assert!(refused.starts_with("E_EDIT"), "{refused}");
    assert!(
        doc.save().unwrap() == before,
        "a refusal changes nothing in the file"
    );
    assert!(Picture::of(&doc, 1.0).grey == looks.grey, "nor on the page");
}

/// Two pages: `TWO_LINES`, then a page that says "Hello world", its content
/// written as `packed` has it.
fn second_page_packed(packed: String) -> Vec<u8> {
    let page = |content: u32| {
        format!(
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]\
             /Resources<</Font<</F1 5 0 R>>>>/Contents {content} 0 R>>"
        )
    };
    file(&[
        "<</Type/Catalog/Pages 2 0 R>>".into(),
        "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2>>".into(),
        page(4),
        stream("", TWO_LINES),
        HELVETICA.into(),
        page(7),
        packed,
        "/ASCIIHexDecode".into(),
    ])
}

const HELLO: &str = "BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hello world) Tj ET";

fn hex(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

/// A page is written again from what was read of it. What a damaged or an
/// unusual file keeps from the side that writes, while the page is drawn
/// well, would be gone: one word was added, and the rest of the page went.
#[test]
fn a_page_that_was_not_read_whole_is_left_as_it_is() {
    let packed = hex(HELLO);
    for (what, content) in [
        ("a short name", stream("/Filter/AHx", &packed)),
        ("a name by reference", stream("/Filter 8 0 R", &packed)),
        ("a list with a reference", stream("/Filter[8 0 R]", &packed)),
        ("an empty list", stream("/Filter[]", HELLO)),
        ("a name nobody knows", stream("/Filter/Hidden", HELLO)),
    ] {
        for changed_before in [false, true] {
            let mut doc = open(second_page_packed(content.clone()));
            if changed_before {
                let (op, args) = added_at(json!({}));
                done(&mut doc, op, args, &[CAIRO]);
            }
            let before = doc.save().unwrap();
            for (op, args) in [
                added_at(json!({ "page": 1 })),
                (
                    "text.move",
                    json!({ "page": 1, "para": 0, "by": [9.0, 9.0] }),
                ),
                ("text.scale", json!({ "page": 1, "para": 0, "factor": 1.5 })),
                (
                    "text.replace",
                    json!({ "page": 1, "para": 0, "text": "Hello again" }),
                ),
                ("text.delete", json!({ "page": 1, "para": 0 })),
            ] {
                let refused = call(&mut doc, op, args, &[CAIRO]);
                assert!(
                    refused.as_ref().is_err_and(|e| e.starts_with("E_EDIT")),
                    "{what}, {op}: {refused:?}"
                );
                assert!(doc.save().unwrap() == before, "{what}, {op}");
            }
        }
    }
}

/// Content with no usable length used to be among those above. It is put back
/// when the file is opened, so the page is read whole: it may be changed, and
/// then holds just what the same change leaves of a sound page.
#[test]
fn a_page_whose_content_lost_its_length_is_edited_and_keeps_every_word() {
    let unread = |dict: &str| format!("<<{dict}>>stream\n{HELLO}\nendstream");
    let texts = |doc: &mut Document| -> Vec<String> {
        // What a save leaves in the file, not what is held in memory.
        let saved = open(doc.save().unwrap());
        let lines = saved.text_lines(1).unwrap();
        lines.iter().map(|l| l.text.clone()).collect()
    };
    for (what, content) in [
        ("no length", unread("")),
        ("a length that is nowhere", unread("/Length 99 0 R")),
    ] {
        for changed_before in [false, true] {
            for (op, args) in [
                added_at(json!({ "page": 1 })),
                (
                    "text.move",
                    json!({ "page": 1, "para": 0, "by": [9.0, 9.0] }),
                ),
                ("text.scale", json!({ "page": 1, "para": 0, "factor": 1.5 })),
                (
                    "text.replace",
                    json!({ "page": 1, "para": 0, "text": "Hello again" }),
                ),
                ("text.delete", json!({ "page": 1, "para": 0 })),
            ] {
                let mut left = vec![];
                for packed in [content.clone(), stream("", HELLO)] {
                    let mut doc = open(second_page_packed(packed));
                    if changed_before {
                        let (op, args) = added_at(json!({}));
                        done(&mut doc, op, args, &[CAIRO]);
                    }
                    assert_eq!(texts(&mut doc), ["Hello world"], "{what}");
                    done(&mut doc, op, args.clone(), &[CAIRO]);
                    left.push(texts(&mut doc));
                }
                assert_eq!(left[0], left[1], "{what}, {op}");
                let kept = left[0].iter().any(|t| t == "Hello world");
                let stays = !matches!(op, "text.replace" | "text.delete");
                assert_eq!(kept, stays, "{what}, {op}: {:?}", left[0]);
            }
        }
    }
}

/// A page may name a list of fonts and pictures that the file does not have:
/// the one above it in the page tree is drawn with, and an edit gives the page
/// a list of its own that has it all.
#[test]
fn a_page_whose_own_list_is_nowhere_keeps_what_the_one_above_it_has() {
    let mut doc = open(file(&[
        "<</Type/Catalog/Pages 2 0 R>>".into(),
        "<</Type/Pages/Kids[3 0 R]/Count 1/Resources<</Font<</F1 5 0 R>>>>>>".into(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources 9 0 R/Contents 4 0 R>>".into(),
        stream("", TWO_LINES),
        HELVETICA.into(),
    ]));
    let (op, args) = added_at(json!({}));
    done(&mut doc, op, args, &[CAIRO]);
    let saved = lopdf::Document::load_mem(&doc.save().unwrap()).unwrap();
    let page = saved.get_dictionary(saved.get_pages()[&1]).unwrap();
    let fonts = page
        .get(b"Resources")
        .and_then(lopdf::Object::as_dict)
        .and_then(|own| own.get(b"Font"))
        .and_then(lopdf::Object::as_dict)
        .unwrap();
    assert!(fonts.has(b"F1") && fonts.has(b"FW1"), "{fonts:?}");
}

#[test]
fn a_page_that_is_packed_in_an_unusual_way_is_changed_like_any_other() {
    let packed = hex(HELLO);
    let wrong = |length: usize| format!("<</Length {length}>>stream\n{HELLO}\nendstream");
    for (what, content) in [
        ("packed", stream("/Filter/ASCIIHexDecode", &packed)),
        ("a list", stream("/Filter[/ASCIIHexDecode]", &packed)),
        (
            "packed twice",
            stream("/Filter[/ASCIIHexDecode/ASCIIHexDecode]", &hex(&packed)),
        ),
        ("nothing", stream("/Filter null", HELLO)),
        ("a length too short", wrong(20)),
        ("a length too long", wrong(2_000)),
        (
            "parameters that are none",
            stream("/Filter[/ASCIIHexDecode]/DecodeParms[null]", &packed),
        ),
    ] {
        for op in ["text.add", "text.move"] {
            let mut doc = open(second_page_packed(content.clone()));
            let args = match op {
                "text.add" => added_at(json!({ "page": 1 })).1,
                _ => json!({ "page": 1, "para": 0, "by": [9.0, 9.0] }),
            };
            done(&mut doc, op, args, &[CAIRO]);
            let words = open(doc.save().unwrap()).extract_text(1).unwrap();
            assert!(words.contains("Hello world"), "{what}, {op}: {words:?}");
        }
    }
}

#[test]
fn a_move_off_the_page_and_numbers_that_are_none_are_refused() {
    let bytes = page(TWO_LINES);
    let mut doc = open(bytes.clone());
    for (op, args) in [
        (
            "text.move",
            json!({ "page": 0, "para": 0, "by": [-300.0, 0.0] }),
        ),
        (
            "text.move",
            json!({ "page": 0, "para": 0, "by": [0.0, 1.0e30] }),
        ),
        ("text.move", json!({ "page": 0, "para": 0, "by": [0.0] })),
        (
            "text.move",
            json!({ "page": 0, "para": 9, "by": [1.0, 1.0] }),
        ),
        (
            "text.move",
            json!({ "page": 7, "para": 0, "by": [1.0, 1.0] }),
        ),
        ("text.scale", json!({ "page": 0, "para": 0, "factor": 0.0 })),
        ("text.scale", json!({ "page": 0, "para": 0, "factor": 5.1 })),
        (
            "text.scale",
            json!({ "page": 0, "para": 0, "factor": -1.0 }),
        ),
        ("text.delete", json!({ "page": 0, "para": 2 })),
        ("text.room", json!({ "page": 0, "para": 2 })),
        (
            "text.add",
            json!({ "page": 0, "x": 1.0, "y": 1.0, "size": 0.0, "text": "a" }),
        ),
        (
            "text.add",
            json!({ "page": 0, "x": 1.0, "y": 1.0, "size": 9.0, "text": " " }),
        ),
        (
            "text.replace",
            json!({ "page": 0, "para": 0, "text": "a", "width": -4.0 }),
        ),
        (
            "text.replace",
            json!({ "page": 0, "para": 0, "text": "a", "by": [9.0e9, 0.0] }),
        ),
        // Where nobody could see it.
        added_at(json!({ "x": 700.0 })),
        added_at(json!({ "x": -90.0 })),
        added_at(json!({ "y": 1.0e4 })),
        added_at(json!({ "y": -1.0e30 })),
        // And in a size nobody could read, or that no page has room for.
        added_at(json!({ "size": 1.0e-30 })),
        added_at(json!({ "size": 1.0e20 })),
    ] {
        let said = format!("{op} {args}");
        let blobs: &[&[u8]] = if op == "text.add" || op == "text.replace" {
            &[CAIRO]
        } else {
            &[]
        };
        let refused = call(&mut doc, op, args, blobs).expect_err(&said);
        assert!(refused.starts_with("E_"), "{said}: {refused}");
    }
    assert!(doc.save().unwrap() == bytes, "a refusal changes nothing");
}

/// A page of 600 by 800 with `content`; `/F1` is Helvetica, `resources` more
/// of its resources, and `objects` numbered from 6.
fn page_of(content: &str, resources: &str, catalog: &str, objects: &[String]) -> Vec<u8> {
    let mut all = vec![
        format!("<</Type/Catalog/Pages 2 0 R{catalog}>>"),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
        format!(
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]\
             /Resources<</Font<</F1 5 0 R>>{resources}>>/Contents 4 0 R>>"
        ),
        stream("", content),
        HELVETICA.into(),
    ];
    all.extend(objects.iter().cloned());
    file(&all)
}

/// The paragraph that says `text` is moved, moved again and made larger, and
/// looks each time as it did where it was, a shade for a shade.
fn moves_as_it_looks(bytes: &[u8], text: &str) {
    let mut gone = open(bytes.to_vec());
    let (para, _) = paragraph(&gone, text);
    let before = Picture::of(&gone, 2.0);
    done(
        &mut gone,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    let without = Picture::of(&gone, 2.0);
    let mut doc = open(bytes.to_vec());
    let mut para = para;
    for (step, by, so_far) in [
        ("moved", [200.0, 150.0], (200, 150)),
        ("moved again", [-60.0, 90.0], (140, 240)),
    ] {
        para = done(
            &mut doc,
            "text.move",
            json!({ "page": 0, "para": para, "by": by }),
            &[],
        );
        doc = open(doc.save().unwrap());
        let after = Picture::of(&doc, 2.0);
        let (lost, gained, ink) = astray(&before, &without, &after, (so_far.0 * 2, so_far.1 * 2));
        let seen = before.grey.iter().filter(|v| **v < 200.0).count();
        assert!(seen > 200, "{text}: there is something to see, {seen}");
        assert!(
            lost == 0 && gained == 0,
            "{step}: {lost} lost, {gained} gained of {ink}"
        );
    }
    // Twice as large: four times the shade, all in all.
    let shade = |p: &Picture| p.grey.iter().map(|v| f64::from(255.0 - v)).sum::<f64>();
    done(
        &mut doc,
        "text.scale",
        json!({ "page": 0, "para": para, "factor": 2.0 }),
        &[],
    );
    let (was, rest) = (shade(&before), shade(&without));
    let larger = shade(&Picture::of(&doc, 2.0)) - rest;
    let times = larger / (was - rest);
    assert!(
        (3.8..4.2).contains(&times),
        "made larger: {times} times the shade"
    );
}

/// A web page's faded words: Chrome draws them in a transparency group that
/// is painted at half strength, and full strength again inside it.
#[test]
fn faded_words_stay_faded_when_they_are_moved() {
    let bytes = page_of(
        "/Half gs /Fm Do",
        "/ExtGState<</Half<</ca .5/CA 1>>>>/XObject<</Fm 6 0 R>>",
        "",
        &[stream(
            "/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Group<</S/Transparency>>\
             /Resources<</Font<</F1 5 0 R>>/ExtGState<</Full<</ca 1/CA 1/BM/Normal>>>>>>",
            &format!("/Full gs {TWO_LINES}"),
        )],
    );
    moves_as_it_looks(&bytes, "Hello world");
    // The strength is a number of its own in the file, as some write it.
    let bytes = page_of(
        "/Half gs /Fm Do",
        "/ExtGState<</Half<</ca 7 0 R/CA 1>>>>/XObject<</Fm 6 0 R>>",
        "",
        &[
            stream(
                "/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Group<</S/Transparency>>\
                 /Resources<</Font<</F1 5 0 R>>/ExtGState<</Full<</ca 1/CA 1/BM/Normal>>>>>>",
                &format!("/Full gs {TWO_LINES}"),
            ),
            ".5".into(),
        ],
    );
    moves_as_it_looks(&bytes, "Hello world");
}

/// Words filled with a run of colour: that is laid on the page, not on the
/// words, and stayed where it was when they left it.
#[test]
fn a_run_of_colour_goes_with_the_words_it_fills() {
    let shading = "<</PatternType 2/Shading<</ShadingType 2/ColorSpace/DeviceGray\
         /Coords[100 0 165 0]/Extend[false false]\
         /Function<</FunctionType 2/Domain[0 1]/C0[0]/C1[.7]/N 1>>>>";
    // On the page itself, and in a form that is drawn lower.
    let bytes = page_of(
        &format!("/Pattern cs /P1 scn {TWO_LINES}"),
        "/Pattern<</P1 6 0 R>>",
        "",
        &[format!("{shading}>>")],
    );
    moves_as_it_looks(&bytes, "Hello world");
    let bytes = page_of(
        "q 1 0 0 1 30 -50 cm /Fm Do Q",
        "/XObject<</Fm 7 0 R>>",
        "",
        &[
            format!("{shading}/Matrix[1 0 0 1 0 0]>>"),
            stream(
                "/Type/XObject/Subtype/Form/BBox[0 0 600 800]\
                 /Resources<</Font<</F1 5 0 R>>/Pattern<</P1 6 0 R>>>>",
                &format!("/Pattern cs /P1 scn {TWO_LINES}"),
            ),
        ],
    );
    moves_as_it_looks(&bytes, "Hello world");
}

/// Words seen through a mask: it stands where it was put, before the words
/// were placed.
#[test]
fn a_mask_goes_with_the_words_seen_through_it() {
    let bytes = page_of(
        "q /Mask gs 1 0 0 1 40 0 cm BT /F1 12 Tf 1 0 0 1 60 700 Tm (Hello world) Tj ET Q",
        "/ExtGState<</Mask<</SMask<</S/Luminosity/G 6 0 R>>>>>>",
        "",
        &[stream(
            "/Type/XObject/Subtype/Form/BBox[0 0 600 800]\
             /Group<</S/Transparency/CS/DeviceGray>>",
            "1 g 100 680 30 40 re f .5 g 130 680 60 40 re f",
        )],
    );
    moves_as_it_looks(&bytes, "Hello world");
}

/// A mask round a whole group, as drawing programs put one on: the state in
/// the group says that it has none of its own, and the one round it stays.
#[test]
fn a_mask_round_a_group_stays_on_words_that_have_none_of_their_own() {
    let bytes = page_of(
        "q /Mask gs /Fm Do Q",
        "/ExtGState<</Mask<</SMask<</S/Luminosity/G 6 0 R>>>>>>/XObject<</Fm 7 0 R>>",
        "",
        &[
            stream(
                "/Type/XObject/Subtype/Form/BBox[0 0 600 800]\
                 /Group<</S/Transparency/CS/DeviceGray>>",
                "1 g 100 680 30 40 re f .5 g 130 680 60 40 re f",
            ),
            stream(
                "/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Group<</S/Transparency>>\
                 /Resources<</Font<</F1 5 0 R>>\
                 /ExtGState<</Own<</SMask/None/ca 1/CA 1/BM/Normal>>>>>>",
                &format!("/Own gs {TWO_LINES}"),
            ),
        ],
    );
    moves_as_it_looks(&bytes, "Hello world");
}

/// The content of page 0 of a saved file, decoded.
fn content_of(saved: &[u8]) -> String {
    let doc = lopdf::Document::load_mem(saved).unwrap();
    let page = doc.get_pages()[&1];
    String::from_utf8_lossy(&doc.get_page_content(page)).into_owned()
}

/// What a file says of its words for a screen reader, or for whoever copies
/// them, goes with them; what stays behind says nothing.
#[test]
fn what_a_file_says_of_its_words_goes_with_them() {
    let mut doc = open(page(
        "/P <</MCID 0>> BDC BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hel) Tj \
         /Span <</ActualText(lo wor)>> BDC (l0 w0r) Tj EMC (ld) Tj ET EMC \
         /P <</MCID 1>> BDC BT /F1 12 Tf 1 0 0 1 100 640 Tm (Second line) Tj ET EMC",
    ));
    let (para, _) = paragraph(&doc, "Hello world");
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [40.0, 200.0] }),
        &[],
    );
    assert_eq!(doc.paragraphs(0).unwrap()[para].text, "Hello world");
    let content = content_of(&doc.save().unwrap());
    let block = content.find("/WarraqText").expect("a block");
    let (left, moved) = content.split_at(block);
    assert!(
        !left.contains("/MCID 0") && !left.contains("ActualText"),
        "{left}"
    );
    assert!(left.contains("/MCID 1"), "{left}");
    assert_eq!(moved.matches("/MCID 0").count(), 1, "{moved}");
    assert_eq!(moved.matches("/ActualText").count(), 1, "{moved}");
    // Deleted, it takes them with it.
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    let content = content_of(&doc.save().unwrap());
    assert!(
        !content.contains("/MCID 0") && !content.contains("ActualText"),
        "{content}"
    );
}

/// A whole drawing may be said to stand for some words: those go with the
/// letters in it too.
#[test]
fn what_a_file_says_of_a_whole_form_goes_with_the_words_in_it() {
    let mut doc = open(page_of(
        "/Span <</ActualText(Fifty riyals)>> BDC /Fm Do EMC",
        "/XObject<</Fm 6 0 R>>",
        "",
        &[stream(
            "/Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>>>",
            "BT /F1 12 Tf 1 0 0 1 100 700 Tm (5o SAR) Tj ET",
        )],
    ));
    let (para, _) = paragraph(&doc, "Fifty riyals");
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [40.0, 200.0] }),
        &[],
    );
    let doc = open(doc.save().unwrap());
    let all = doc.paragraphs(0).unwrap();
    assert_eq!((all.len(), all[para].text.as_str()), (1, "Fifty riyals"));
}

/// A page that is turned after words were added to it: they turn with it,
/// and are still one block that moves as the reader sees it.
#[test]
fn a_block_on_a_page_that_was_turned_later_is_still_moved_and_changed() {
    for quarters in [1, 2, 3] {
        let mut doc = open(page(TWO_LINES));
        done(
            &mut doc,
            "text.add",
            json!({ "page": 0, "x": 200.0, "y": 300.0, "size": 12.0, "text": "Sara" }),
            &[CAIRO],
        );
        doc.call(
            "pages.rotate",
            &json!({ "pages": [0], "quarterTurns": quarters }).to_string(),
            vec![],
        )
        .unwrap();
        let mut doc = open(doc.save().unwrap());
        let (para, was) = paragraph(&doc, "Sara");
        let para = done(
            &mut doc,
            "text.move",
            json!({ "page": 0, "para": para, "by": [15.0, 25.0] }),
            &[],
        );
        let now = doc.paragraphs(0).unwrap()[para].bbox;
        assert!(
            close(now.0, was.0 + 15.0, 0.2)
                && close(now.1, was.1 + 25.0, 0.2)
                && close(now.2, was.2, 0.2)
                && close(now.3, was.3, 0.2),
            "{quarters}: {now:?} from {was:?}"
        );
        let para = done(
            &mut doc,
            "text.scale",
            json!({ "page": 0, "para": para, "factor": 2.0 }),
            &[],
        );
        let now = doc.paragraphs(0).unwrap()[para].bbox;
        assert!(
            close(now.2, was.2 * 2.0, 0.4) && close(now.3, was.3 * 2.0, 0.4),
            "{quarters}: {now:?} from {was:?}"
        );
        // Changed, it still runs the way it ran.
        let answer = call(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": "Sara and all of her team" }),
            &[CAIRO],
        )
        .unwrap();
        assert_eq!(answer["linesDrawn"], 1, "{quarters}: {answer}");
        assert!(
            close(answer["fontSize"].as_f64().unwrap() as f32, 24.0, 0.1),
            "{answer}"
        );
        let (_, longer) = paragraph(&doc, "Sara and all of her team");
        let along = |b: (f32, f32, f32, f32)| if quarters == 2 { b.2 } else { b.3 };
        let across = |b: (f32, f32, f32, f32)| if quarters == 2 { b.3 } else { b.2 };
        assert!(
            along(longer) > 2.0 * along(now),
            "{quarters}: {longer:?} from {now:?}"
        );
        assert!(
            close(across(longer), across(now), 0.5),
            "{quarters}: {longer:?} from {now:?}"
        );
    }
}

/// Words that run up the page's margin.
#[test]
fn sideways_words_are_moved_scaled_and_changed_as_they_run() {
    let mut doc = open(page(&format!(
        "{TWO_LINES} BT /F1 12 Tf 0 1 -1 0 60 300 Tm (Up the margin) Tj ET"
    )));
    let (para, was) = paragraph(&doc, "Up the margin");
    // It ends at 60 from the left with its feet, 12 points tall, and starts
    // 500 points down.
    assert!(
        close(was.0, 48.0, 0.5) && close(was.1 + was.3, 500.0, 0.5),
        "{was:?}"
    );
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [100.0, -20.0] }),
        &[],
    );
    let now = doc.paragraphs(0).unwrap()[para].bbox;
    assert!(
        close(now.0, was.0 + 100.0, 0.3)
            && close(now.1, was.1 - 20.0, 0.3)
            && close(now.3, was.3, 0.3),
        "{now:?} from {was:?}"
    );
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "Up the margin it goes" }),
        &[CAIRO],
    )
    .unwrap();
    assert_eq!(answer["linesDrawn"], 1, "{answer}");
    let (_, longer) = paragraph(&doc, "Up the margin it goes");
    assert!(
        longer.3 > was.3 && close(longer.1 + longer.3, 480.0, 1.0),
        "{longer:?}"
    );
}

/// Another program may write a block its own way, or the same number twice:
/// it is one block all the same, and changing it again and again leaves
/// nothing behind.
#[test]
fn a_block_that_another_program_wrote_again_is_whole_after_one_change() {
    // The words in two parts, each with a place of its own; and the block
    // written twice under one number.
    let part = |x: i32, text: &str| format!("q 1 0 0 1 {x} 700 cm BT /F1 14 Tf ({text}) Tj ET Q");
    let (hello, world) = (part(72, "Hello"), part(110, "world"));
    let tag = "/WarraqText <</Id 7/L 17>> BDC";
    for content in [
        format!("{tag} q {hello} {world} Q EMC"),
        format!("{tag} {hello} EMC {tag} {world} EMC"),
    ] {
        for (op, font) in [("text.move", None), ("text.replace", Some(CAIRO))] {
            let mut doc = open(page(&content));
            let blobs: Vec<&[u8]> = font.into_iter().collect();
            let mut long = vec![];
            for _ in 0..4 {
                let (at, _) = paragraph(&doc, "Hello world");
                let args = json!({ "page": 0, "para": at, "text": "Hello world", "by": [1, 1] });
                done(&mut doc, op, args, &blobs);
                let content = content_of(&doc.save().unwrap());
                assert_eq!(content.matches("/Id 7").count(), 1, "{content}");
                long.push(content.len());
            }
            assert!(long.iter().all(|n| *n == long[0]), "{op}: {long:?}");
        }
    }
}

/// A layer that is not shown is not read: what is counted on the page and
/// what is drawn of it are not the same, and a block is found all the same.
#[test]
fn a_block_is_a_block_on_a_page_with_a_layer_that_is_not_shown() {
    let mut doc = open(page_of(
        "/OC /L1 BDC BT /F1 12 Tf 1 0 0 1 100 720 Tm (Not shown) Tj ET EMC \
         BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hello world) Tj ET \
         /OC /L1 BDC /Span <<>> BDC EMC BT /F1 12 Tf 1 0 0 1 100 680 Tm (Nor this) Tj ET EMC \
         BT /F1 12 Tf 1 0 0 1 100 640 Tm (Second line) Tj ET",
        "/Properties<</L1 6 0 R>>",
        "/OCProperties<</OCGs[6 0 R]/D<</OFF[6 0 R]>>>>",
        &["<</Type/OCG/Name(Draft)>>".into()],
    ));
    let words = |doc: &Document| -> Vec<(String, bool)> {
        said(doc)
            .into_iter()
            .map(|(text, _, added, _)| (text, added))
            .collect()
    };
    assert_eq!(
        words(&doc),
        [("Hello world".into(), false), ("Second line".into(), false)]
    );
    let (para, was) = paragraph(&doc, "Hello world");
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": para, "by": [40.0, 200.0] }),
        &[],
    );
    let mut doc = open(doc.save().unwrap());
    assert_eq!(
        words(&doc),
        [("Second line".into(), false), ("Hello world".into(), true)]
    );
    let now = doc.paragraphs(0).unwrap()[para].bbox;
    assert!(
        close(now.0, was.0 + 40.0, 0.1) && close(now.1, was.1 + 200.0, 0.1),
        "{now:?}"
    );
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    assert_eq!(words(&doc), [("Second line".into(), false)]);
    assert!(content_of(&doc.save().unwrap()).contains("(Not shown)"));
}

/// A picture written into the page's own content, which a library that
/// writes the content out again can lose.
#[test]
fn a_picture_written_in_the_content_is_there_after_every_edit() {
    let mut doc = open(page(&format!(
        "q 100 0 0 100 400 300 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /AHx ID 00 ff ff 00 > EI Q {TWO_LINES}"
    )));
    let picture = (400.0, 400.0, 100.0, 100.0);
    let was = Picture::of(&doc, 1.0).ink(1.0, picture);
    assert!(was > 3000, "{was}");
    let para = done(
        &mut doc,
        "text.move",
        json!({ "page": 0, "para": 0, "by": [10.0, 10.0] }),
        &[],
    );
    for (op, args) in [
        (
            "text.scale",
            json!({ "page": 0, "para": para, "factor": 1.2 }),
        ),
        (
            "text.replace",
            json!({ "page": 0, "para": para, "text": "Changed" }),
        ),
        ("text.delete", json!({ "page": 0, "para": para })),
        (
            "text.replace",
            json!({ "page": 0, "para": 0, "text": "Changed too" }),
        ),
    ] {
        let blobs: &[&[u8]] = if op == "text.replace" { &[CAIRO] } else { &[] };
        done(&mut doc, op, args, blobs);
        assert_eq!(Picture::of(&doc, 1.0).ink(1.0, picture), was, "{op}");
    }
}

/// Nothing piles up in the file: words that are gone take the font that was
/// embedded for them along, and one page's content is written once.
#[test]
fn a_font_that_no_word_uses_any_more_leaves_the_file() {
    let bytes = page(TWO_LINES);
    let fonts = |saved: &[u8]| {
        let doc = lopdf::Document::load_mem(saved).unwrap();
        let held = doc.objects.values().filter(|o| {
            o.as_stream().is_ok_and(|s| s.dict.has(b"Length1"))
                || o.as_dict().is_ok_and(|d| d.has(b"FontFile2"))
        });
        held.count()
    };
    let mut doc = open(bytes.clone());
    let para = done(
        &mut doc,
        "text.add",
        json!({ "page": 0, "x": 200.0, "y": 300.0, "size": 12.0, "text": "Sara" }),
        &[CAIRO],
    );
    let added = doc.save().unwrap();
    let one = fonts(&added);
    assert!(one > 0);
    for text in ["Sara and", "Sara and others", "Sara and many others"] {
        done(
            &mut doc,
            "text.replace",
            json!({ "page": 0, "para": para, "text": text }),
            &[CAIRO],
        );
    }
    let changed = doc.save().unwrap();
    assert_eq!(
        fonts(&changed),
        one,
        "only the last one's font is in the file"
    );
    done(
        &mut doc,
        "text.delete",
        json!({ "page": 0, "para": para }),
        &[],
    );
    let gone = doc.save().unwrap();
    assert_eq!(fonts(&gone), 0);
    assert!(
        gone.len() < bytes.len() + 2000,
        "{} from {}",
        gone.len(),
        bytes.len()
    );
}

/// Words in a form changed in their own font, which only the form names.
#[test]
fn words_in_a_form_are_changed_in_their_own_font() {
    let mut doc = open(pages_with_a_form());
    let (para, bbox) = paragraph(&doc, "Hello world");
    let answer = call(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "Held words" }),
        &[],
    )
    .unwrap();
    assert_eq!(answer["fontSubstituted"], false, "{answer}");
    let mut doc = open(doc.save().unwrap());
    let (para, at) = paragraph(&doc, "Held words");
    assert!(
        close(at.0, bbox.0, 0.5) && close(at.1, bbox.1, 0.5),
        "{at:?} for {bbox:?}"
    );
    assert!(Picture::of(&doc, 2.0).ink(2.0, at) > 100);
    // And again, now that it is a block of the page.
    done(
        &mut doc,
        "text.replace",
        json!({ "page": 0, "para": para, "text": "Hello world" }),
        &[],
    );
    let said: Vec<String> = lines(&doc).into_iter().map(|l| l.0).collect();
    assert_eq!(
        said,
        ["Hello world", "Second line", "Hello world", "Second line"]
    );
    assert_eq!(doc.extract_text(1).unwrap(), "Hello world\nSecond line");
}

/// Lines under words and through them. A page draws them beside its text, as
/// it draws a table's rules, and nothing in the file says whose they are;
/// taken for nobody's, one stayed behind when its words were moved, changed
/// or deleted.
mod word_lines {
    use super::*;

    const VISIT: &str = "BT /F1 12 Tf 1 0 0 1 100 700 Tm (Terms of the visit) Tj \
                         0 -60 Td (Second line) Tj ET";
    const COME: &str =
        "BT /F1 12 Tf 1 0 0 1 60 700 Tm (Please come by Thursday noon and not on Friday) Tj ET";

    /// Where `words` stand on a page of `content`: their left and right ends
    /// and their baseline, up from the page's foot.
    fn at(content: &str, words: &str) -> [f32; 3] {
        let doc = open(page(content));
        let lines = doc.text_lines(0).unwrap();
        let line = lines.iter().find(|l| l.text.contains(words)).expect(words);
        let before = line.text[..line.text.find(words).unwrap()].chars().count();
        let own = &line.spans[before..before + words.chars().count()];
        let left = own.iter().map(|s| s.0).fold(f32::MAX, f32::min);
        let right = own.iter().map(|s| s.1).fold(f32::MIN, f32::max);
        [left, right, 800.0 - line.y - line.height / 1.2]
    }

    /// A line as Word draws it, `down` under a baseline.
    fn boxed([left, right, y]: [f32; 3], down: f32) -> String {
        format!("{left} {} {} 0.6 re f*", y - down - 0.3, right - left)
    }

    /// The words of page 0 that have a line under them, or through them.
    fn lined(doc: &mut Document) -> Vec<(String, &'static str)> {
        let answer = call(doc, "export.lines", json!({ "page": 0 }), &[]).unwrap();
        let mut out: Vec<(String, &'static str)> = vec![];
        for line in answer["lines"].as_array().unwrap() {
            let units: Vec<u16> = line["text"].as_str().unwrap().encode_utf16().collect();
            let mut last = None;
            for run in line["runs"].as_array().into_iter().flatten() {
                let has = |key: &str| run[key].as_bool() == Some(true);
                let how = match (has("underline"), has("strike")) {
                    (false, false) => continue,
                    (true, false) => "under",
                    (false, true) => "through",
                    (true, true) => "both",
                };
                let place = |key: &str| run[key].as_u64().unwrap() as usize;
                let words = String::from_utf16(&units[place("from")..place("to")]).unwrap();
                match out.last_mut() {
                    Some(before) if last == Some((place("from"), how)) => before.0 += &words,
                    _ => out.push((words, how)),
                }
                last = Some((place("to"), how));
            }
        }
        for (words, _) in &mut out {
            *words = words.trim().to_string();
        }
        out
    }

    /// The same, of the file as it is saved and opened again.
    fn lined_when_opened(doc: &mut Document) -> Vec<(String, &'static str)> {
        lined(&mut open(doc.save().unwrap()))
    }

    fn under(words: &str) -> Vec<(String, &'static str)> {
        vec![(words.into(), "under")]
    }

    /// How many boxes and strokes a page paints, those of its blocks too.
    fn painted(doc: &mut Document) -> usize {
        let content = content_of(&doc.save().unwrap());
        let paints = |word: &&str| matches!(*word, "f" | "f*" | "F" | "S" | "s" | "B" | "B*");
        content.split_ascii_whitespace().filter(paints).count()
    }

    /// How many dark pixels the page has outside these boxes.
    fn ink_outside(doc: &Document, boxes: &[(f32, f32, f32, f32)]) -> usize {
        let picture = Picture::of(doc, 2.0);
        let within = boxes.iter().map(|area| picture.ink(2.0, *area));
        picture.ink(2.0, (0.0, 0.0, 600.0, 800.0)) - within.sum::<usize>()
    }

    #[test]
    fn a_line_goes_with_its_words_however_it_was_drawn() {
        type Draw = fn([f32; 3]) -> String;
        let ways: [(&str, Draw); 7] = [
            ("Word", |at| boxed(at, 1.6)),
            ("a web page", |[a, b, y]| {
                let (top, foot) = (y - 1.2, y - 1.8);
                format!("{a} {top} m {b} {top} l {b} {foot} l {a} {foot} l h f")
            }),
            ("LibreOffice", |[a, b, y]| {
                let [a, b, y] = [a, b, y - 1.5].map(|v| v * 10.0);
                format!("q 0.1 0 0 0.1 0 0 cm 6 w 0 0 0 RG {a} {y} m {b} {y} l S Q")
            }),
            ("TeX", |[a, b, y]| {
                let (y, w) = (y - 1.5, b - a);
                format!("q 1 0 0 1 {a} {y} cm []0 d 0 J 0.6 w 0 0 m {w} 0 l S Q")
            }),
            ("there and back", |[a, b, y]| {
                // Thinner, the renderer draws one that is closed too thick.
                let y = y - 1.8;
                format!("1.6 w {a} {y} m {b} {y} l s")
            }),
            ("in pieces", |[a, b, y]| {
                let middle = (a + b) / 2.0;
                let (one, two) = (boxed([a, middle, y], 1.6), boxed([middle, b, y], 1.6));
                format!("{one} {two}")
            }),
            ("through them", |[a, b, y]| boxed([a, b, y], -3.4)),
        ];
        let words = "Terms of the visit";
        for (n, (who, draw)) in ways.into_iter().enumerate() {
            let line = draw(at(VISIT, words));
            // Drawn after its words, or before them.
            let content = match n % 2 {
                0 => format!("{VISIT} {line}"),
                _ => format!("{line} {VISIT}"),
            };
            println!("{who}: {content}");
            let bytes = page(&content);
            let how = match who {
                "through them" => "through",
                _ => "under",
            };
            let mut doc = open(bytes.clone());
            assert_eq!(lined(&mut doc), [(words.to_string(), how)]);

            let (para, _) = paragraph(&doc, words);
            let (_, second) = paragraph(&doc, "Second line");
            let args = json!({ "page": 0, "para": para });
            done(&mut doc, "text.delete", args, &[]);
            assert_eq!(ink_outside(&doc, &[second]), 0, "nothing of it is left");
            assert_eq!(painted(&mut doc), 0);

            moves_as_it_looks(&bytes, words);
            let mut doc = open(bytes);
            let args = json!({ "page": 0, "para": para, "by": [150.0, 200.0] });
            done(&mut doc, "text.move", args, &[]);
            assert_eq!(lined_when_opened(&mut doc), [(words.to_string(), how)]);
        }
    }

    /// One path may paint the lines of several texts, and only what is under
    /// the words that go may go.
    #[test]
    fn a_line_painted_together_with_anothers_leaves_it() {
        let [first, second] = ["Terms of the visit", "Second line"].map(|w| at(VISIT, w));
        let both = [first, second].map(|at| boxed(at, 1.6).replace(" f*", ""));
        let bytes = page(&format!("{VISIT} {} f*", both.join(" ")));
        let mut doc = open(bytes.clone());
        assert_eq!(lined(&mut doc).len(), 2);
        let (para, _) = paragraph(&doc, "Terms of the visit");
        done(
            &mut doc,
            "text.delete",
            json!({ "page": 0, "para": para }),
            &[],
        );
        assert_eq!(lined_when_opened(&mut doc), under("Second line"));
        let second = paragraph(&doc, "Second line").1;
        assert_eq!(ink_outside(&doc, &[second]), 0);
        moves_as_it_looks(&bytes, "Terms of the visit");
        moves_as_it_looks(&bytes, "Second line");
    }

    /// What only looks like one: a table's rule, a line to write on, another
    /// word's, the sides of a box.
    #[test]
    fn a_line_that_is_not_the_words_own_stays_where_it_is() {
        let words = "Terms of the visit";
        let [left, right, y] = at(VISIT, words);
        let other = at(VISIT, "Second line");
        let beside = [
            ("a rule", boxed([60.0, 540.0, y], 2.0)),
            ("a line to write on", boxed([right + 4.0, 400.0, y], 2.0)),
            ("another's", boxed(other, 1.6)),
            (
                "a box",
                format!("0.6 w {left} {} {} 16 re S", y - 3.0, right - left),
            ),
            (
                "a bar under a heading",
                format!("{left} {} {} 5 re f", y - 8.0, right - left),
            ),
        ];
        for (what, line) in beside {
            println!("{what}: {line}");
            let bare = Picture::of(&open(page(&line)), 2.0);
            let there = bare.ink(2.0, (0.0, 0.0, 600.0, 800.0));
            assert!(there > 50, "{there}");
            for (op, more) in [
                ("text.delete", json!({})),
                ("text.move", json!({ "by": [0.0, 300.0] })),
                ("text.replace", json!({ "text": "Terms" })),
            ] {
                let mut doc = open(page(&format!("{VISIT} {line}")));
                let mut args = json!({ "page": 0, "para": paragraph(&doc, words).0 });
                let more = more.as_object().unwrap().clone();
                args.as_object_mut().unwrap().extend(more);
                done(&mut doc, op, args, &[]);
                let after = Picture::of(&doc, 2.0);
                let gone = bare.grey.iter().zip(&after.grey);
                let gone = gone.filter(|(was, is)| **was < 128.0 && **is > 160.0);
                assert_eq!(gone.count(), 0, "{op}");
                assert_eq!(painted(&mut doc), 1, "{op}");
            }
        }
    }

    /// Underlined words set down on a line that is there already, a form's or
    /// a rule's: the two lines lie over each other, and were taken for one
    /// that is nobody's. Corrected, the words lost theirs (L84, 2027-01-01).
    #[test]
    fn a_line_stays_with_words_that_are_set_down_on_another() {
        let words = "Terms of the visit";
        let [left, right, y] = at(VISIT, words);
        let in_pieces = |[a, b, y]: [f32; 3]| {
            let middle = (a + b) / 2.0;
            let pieces = [[a, middle, y], [middle, b, y]];
            pieces.map(|at| boxed(at, 1.6)).join(" ")
        };
        let whole = |at: [f32; 3]| boxed(at, 1.6);
        type Draw<'a> = &'a dyn Fn([f32; 3]) -> String;
        for (own, other) in [
            (&whole as Draw<'_>, &whole as Draw<'_>),
            (&in_pieces, &whole),
            (&whole, &in_pieces),
        ] {
            // Where the other line starts and ends beside the words: on both
            // sides of them, on one, and under a part of them.
            for (from, to) in [(-60.0, 90.0), (-60.0, -30.0), (20.0, 90.0), (0.0, 90.0)] {
                for down in [-0.2, 0.0, 0.2] {
                    let there = [left + from, right + to, y - 200.0];
                    let content = format!("{VISIT} {} {}", own([left, right, y]), other(there));
                    let mut doc = open(page(&content));
                    let before = painted(&mut doc);
                    let args = json!({
                        "page": 0, "para": paragraph(&doc, words).0, "by": [0.0, 200.0 + down]
                    });
                    done(&mut doc, "text.move", args, &[]);
                    let case = format!("{from} to {to}, {down} down: {content}");
                    let mut doc = open(doc.save().unwrap());
                    assert_eq!(lined(&mut doc), under(words), "{case}");

                    let args = json!({
                        "page": 0, "para": paragraph(&doc, words).0, "text": "Terms of it"
                    });
                    done(&mut doc, "text.replace", args, &[]);
                    assert_eq!(lined_when_opened(&mut doc), under("Terms of it"), "{case}");
                    // Theirs goes with them from there, and the other stays.
                    let args = json!({
                        "page": 0, "para": paragraph(&doc, "Terms of it").0, "by": [0.0, 100.0]
                    });
                    done(&mut doc, "text.move", args, &[]);
                    assert_eq!(lined_when_opened(&mut doc), under("Terms of it"), "{case}");
                    let [a, b, y] = there;
                    let over = (a, 800.0 - y, b - a, 4.0);
                    let ink = Picture::of(&doc, 2.0).ink(2.0, over) as f32;
                    assert!(
                        ink >= 2.0 * (b - a) - 4.0,
                        "the other is whole: {ink}, {case}"
                    );
                    let args = json!({ "page": 0, "para": paragraph(&doc, "Terms of it").0 });
                    done(&mut doc, "text.delete", args, &[]);
                    let left_over = before - own([left, right, y]).matches("f*").count();
                    assert_eq!(painted(&mut doc), left_over, "{case}");
                }
            }
        }
    }

    /// Words typed on a form's line, just as long as it is: the line is the
    /// form's.
    #[test]
    fn a_line_that_words_were_typed_on_is_not_theirs() {
        let typed = |bytes: Vec<u8>| {
            let mut doc = open(bytes);
            let args =
                json!({ "page": 0, "x": 200.0, "y": 300.0, "size": 12.0, "text": "Sara Ali" });
            let para = done(&mut doc, "text.add", args, &[CAIRO]);
            (doc, para)
        };
        let (doc, para) = typed(page(""));
        let (x, y, w, h) = doc.paragraphs(0).unwrap()[para].bbox;
        let baseline = 800.0 - y - h / 1.2;
        let line = boxed([x, x + w, baseline], 1.6);
        for (op, more) in [
            ("text.delete", json!({})),
            ("text.move", json!({ "by": [0.0, 100.0] })),
            ("text.replace", json!({ "text": "Sara" })),
        ] {
            let (mut doc, para) = typed(page(&line));
            assert_eq!(lined(&mut doc), under("Sara Ali"), "it does look like one");
            let mut args = json!({ "page": 0, "para": para });
            let more = more.as_object().unwrap().clone();
            args.as_object_mut().unwrap().extend(more);
            let blobs: &[&[u8]] = if op == "text.replace" { &[CAIRO] } else { &[] };
            done(&mut doc, op, args, blobs);
            let there = Picture::of(&doc, 4.0).ink(4.0, (x + 1.0, 800.0 - baseline, w - 2.0, 3.0));
            assert!(there as f32 > 4.0 * (w - 2.0), "{op}: {there}");
        }
    }

    /// A heading that is changed is still underlined, as far as its new words
    /// go: in its own font and in another, longer and shorter.
    #[test]
    fn a_heading_that_is_changed_is_underlined_as_far_as_it_goes() {
        let line = boxed(at(VISIT, "Terms of the visit"), 1.6);
        for blobs in [&[] as &[&[u8]], &[CAIRO]] {
            let mut doc = open(page(&format!("{VISIT} {line}")));
            let mut para = paragraph(&doc, "Terms of the visit").0;
            for text in [
                "Terms",
                "Terms of the next visit to the yard",
                "Conditions",
                "Conditions",
            ] {
                let args = json!({ "page": 0, "para": para, "text": text });
                para = done(&mut doc, "text.replace", args, blobs);
                assert_eq!(lined_when_opened(&mut doc), under(text));
                assert_eq!(
                    painted(&mut doc),
                    1,
                    "{text}: one line, and the old one is gone"
                );
                let (_, (x, y, w, h)) = paragraph(&doc, text);
                let (_, second) = paragraph(&doc, "Second line");
                let round = (x - 1.0, y - 1.0, w + 2.0, h + 2.0);
                let outside = ink_outside(&doc, &[round, second]);
                assert_eq!(outside, 0, "{text}: it goes no further than its words");
            }
            // Moved and changed in one, then deleted: it is where they are.
            let args =
                json!({ "page": 0, "para": para, "text": "Terms again", "by": [50.0, 200.0] });
            let para = done(&mut doc, "text.replace", args, blobs);
            assert_eq!(lined_when_opened(&mut doc), under("Terms again"));
            done(
                &mut doc,
                "text.delete",
                json!({ "page": 0, "para": para }),
                &[],
            );
            assert_eq!(painted(&mut doc), 0);
        }
    }

    /// Words moved to the height of other underlined ones, or a hair off it, and
    /// changed then: the two lines were read as one long one, which was
    /// nobody's, and the line of the words was gone.
    #[test]
    fn a_line_keeps_to_its_words_at_the_height_of_another() {
        const TWO: &str = "BT /F1 12 Tf 1 0 0 1 330 700 Tm (Quantity) Tj \
                           -180 -60 Td (Twelve) Tj ET";
        let lines = ["Quantity", "Twelve"].map(|words| boxed(at(TWO, words), 1.6));
        let bytes = page(&format!("{TWO} {}", lines.join(" ")));
        for across in [90.0, 260.0] {
            for hair in -4..=4 {
                let down = -60.0 + hair as f32 / 10.0;
                let mut doc = open(bytes.clone());
                let para = paragraph(&doc, "Twelve").0;
                let args = json!({ "page": 0, "para": para, "by": [across, down] });
                done(&mut doc, "text.move", args, &[]);
                let moved = doc.save().unwrap();
                for (old, new) in [("Twelve", "Twelve boxes"), ("Quantity", "How many")] {
                    let mut doc = open(moved.clone());
                    let para = paragraph(&doc, old).0;
                    let args = json!({ "page": 0, "para": para, "text": new });
                    done(&mut doc, "text.replace", args, &[CAIRO]);
                    let mut is: Vec<String> = (lined_when_opened(&mut doc).into_iter())
                        .map(|(words, how)| format!("{words} {how}"))
                        .collect();
                    is.sort();
                    let mut should = [old, "Quantity", "Twelve"].map(|words| {
                        let words = if words == old { new } else { words };
                        format!("{words} under")
                    });
                    should.sort();
                    let mut should = should.to_vec();
                    should.dedup();
                    assert_eq!(is, should, "{new:?}, {across} across, {down} down");
                }
            }
        }
    }

    /// A line under some of a paragraph's words stays under those, whatever
    /// is changed beside them, and goes when they do.
    #[test]
    fn a_line_under_some_words_stays_under_those() {
        let (noon, friday) = (at(COME, "Thursday noon"), at(COME, "Friday"));
        let lines = format!("{} {}", boxed(noon, 1.6), boxed(friday, -3.4));
        let through = |words: &str| (words.to_string(), "through");
        let mut doc = open(page(&format!("{COME} {lines}")));
        assert_eq!(
            lined(&mut doc),
            [under("Thursday noon")[0].clone(), through("Friday")]
        );
        let mut para = 0;
        for (text, lined, lines) in [
            // Beside them.
            (
                "Please arrive early by Thursday noon and not on Friday",
                vec![under("Thursday noon")[0].clone(), through("Friday")],
                2,
            ),
            // The words themselves.
            (
                "Please arrive early by Sunday evening and not on Friday",
                vec![under("Sunday evening")[0].clone(), through("Friday")],
                2,
            ),
            // One letter of them, and the other ones.
            (
                "Please arrive early by Sunday evenings and not on Monday",
                vec![under("Sunday evenings")[0].clone(), through("Monday")],
                2,
            ),
            (
                "Please arrive early by Sunday evenings",
                under("Sunday evenings"),
                1,
            ),
            ("Please arrive early", vec![], 0),
        ] {
            let args = json!({ "page": 0, "para": para, "text": text });
            para = done(&mut doc, "text.replace", args, &[]);
            assert_eq!(paragraph(&doc, text).0, para);
            assert_eq!(lined_when_opened(&mut doc), lined, "{text}");
            assert_eq!(painted(&mut doc), lines, "{text}");
        }
    }

    fn real_page() -> Document {
        let path = "../../../tests/fixtures/convert-quality/lined-words.pdf";
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        open(std::fs::read(path).unwrap())
    }

    /// A page LibreOffice made: Arabic, and a line broken over two rows.
    #[test]
    fn a_page_of_a_word_processor_keeps_every_line_with_its_words() {
        let mut doc = real_page();
        let all = lined(&mut doc);
        let rest = |but: &[&str]| -> Vec<(String, &'static str)> {
            let mut rest = all.clone();
            rest.retain(|(words, _)| !but.contains(&words.as_str()));
            rest
        };
        let words_of = |doc: &Document, start: &str| -> (usize, String) {
            let all = doc.paragraphs(0).unwrap();
            let k = all.iter().position(|p| p.text.contains(start));
            let k = k.unwrap_or_else(|| panic!("{start}: {all:?}"));
            (k, all[k].text.clone())
        };

        // Arabic: another day, and what is crossed out stays crossed out.
        let (para, text) = words_of(&doc, "الخميس");
        assert!(all.contains(&("الخميس ظهرا".into(), "under")), "{all:?}");
        assert!(all.contains(&("الجمعة".into(), "through")), "{all:?}");
        let args =
            json!({ "page": 0, "para": para, "text": text.replace("الخميس", "الأحد القادم") });
        done(&mut doc, "text.replace", args, &[AMIRI]);
        let now = lined_when_opened(&mut doc);
        let mut want = rest(&["الخميس ظهرا", "الجمعة"]);
        want.push(("الأحد القادم ظهرا".into(), "under"));
        want.push(("الجمعة".into(), "through"));
        let sorted = |mut lines: Vec<(String, &'static str)>| {
            lines.sort();
            lines
        };
        assert_eq!(sorted(now), sorted(want));

        // English: more words before them, so that the line breaks elsewhere.
        let mut doc = real_page();
        let (para, text) = words_of(&doc, "Please come by");
        let longer = text.replace("Please come by", "Please come to the office by");
        let args = json!({ "page": 0, "para": para, "text": longer });
        done(&mut doc, "text.replace", args, &[CAIRO]);
        let joined = |lines: Vec<(String, &'static str)>, how: &str| -> String {
            let of = lines.into_iter().filter(|(_, h)| *h == how);
            of.map(|(words, _)| words).collect::<Vec<_>>().join(" ")
        };
        let now = lined_when_opened(&mut doc);
        for how in ["under", "through"] {
            assert_eq!(joined(now.clone(), how), joined(all.clone(), how));
        }
    }

    /// The pixels of a colour in a row of the page, as stretches: a dashed
    /// line has many.
    fn stretches(doc: &Document, y: f32, is: impl Fn(&[u8]) -> bool) -> Vec<usize> {
        let bitmap = doc.look_at_page(0, 4.0).unwrap();
        let width = bitmap.width as usize;
        let row = (y * 4.0).round() as usize * width * 4;
        let (dots, _) = bitmap.rgba[row..row + width * 4].as_chunks::<4>();
        let mut out = vec![];
        let mut on = false;
        for dot in dots {
            let is = is(dot);
            match (is, on) {
                (true, false) => out.push(1),
                (true, true) => *out.last_mut().unwrap() += 1,
                _ => {}
            }
            on = is;
        }
        out
    }

    /// A line keeps the colour it has, and its dashes, which are not those of
    /// the words.
    #[test]
    fn a_line_keeps_its_own_colour_and_its_dashes() {
        let [left, right, y] = at(VISIT, "Terms of the visit");
        let red = |dot: &[u8]| dot[0] > 180 && dot[1] < 90 && dot[2] < 90;
        for (what, line, at_least) in [
            (
                "a box",
                format!("q 1 0 0 rg {left} {} {} 1 re f Q", y - 2.0, right - left),
                1,
            ),
            (
                "dashes",
                format!(
                    "q 2 0 0 2 0 0 cm 1 0 0 RG 0.5 w [1.5 1] 0 d {} {} m {} {} l S Q",
                    left / 2.0,
                    (y - 1.5) / 2.0,
                    right / 2.0,
                    (y - 1.5) / 2.0
                ),
                15,
            ),
        ] {
            let mut doc = open(page(&format!("0 0 1 rg {VISIT} {line}")));
            let was = stretches(&doc, 100.0 + 1.5, red);
            assert!(was.len() >= at_least, "{what}: {was:?}");
            let para = paragraph(&doc, "Terms of the visit").0;
            // The same number of words, one of them other letters as wide.
            let args = json!({ "page": 0, "para": para, "text": "Terms of the tisiv" });
            let para = done(&mut doc, "text.replace", args, &[]);
            assert_eq!(stretches(&doc, 100.0 + 1.5, red), was, "{what}, changed");
            let args = json!({ "page": 0, "para": para, "by": [0.0, 100.0] });
            let para = done(&mut doc, "text.move", args, &[]);
            assert_eq!(stretches(&doc, 200.0 + 1.5, red), was, "{what}, moved");
            assert_eq!(stretches(&doc, 100.0 + 1.5, red), [] as [usize; 0]);
            let args = json!({ "page": 0, "para": para, "text": "Terms" });
            done(&mut doc, "text.replace", args, &[]);
            let shorter = stretches(&doc, 200.0 + 1.5, red);
            let sum = |of: &[usize]| of.iter().sum::<usize>() as f32;
            let share = sum(&shorter) / sum(&was);
            assert!((0.3..0.45).contains(&share), "{what}, shorter: {share}");
            assert!(shorter.len() * 4 >= was.len(), "{what}: {shorter:?}");
        }
    }

    /// Words and their line in a form that a page draws twice: the use that
    /// was changed loses both, the other keeps both.
    #[test]
    fn a_line_in_a_form_goes_with_its_words_in_the_use_that_changed() {
        let line = boxed(at(VISIT, "Terms of the visit"), 1.6);
        let bytes = page_of(
            "q /Fm Do Q q 1 0 0 1 0 -300 cm /Fm Do Q",
            "/XObject<</Fm 6 0 R>>",
            "",
            &[stream(
                "/Type/XObject/Subtype/Form/BBox[80 600 400 760]\
                 /Resources<</Font<</F1 5 0 R>>>>",
                &format!("{VISIT} {line}"),
            )],
        );
        let twice = |words: &str| [under(words), under("Terms of the visit")].concat();
        let mut doc = open(bytes);
        assert_eq!(lined(&mut doc), twice("Terms of the visit"));
        let (para, _) = paragraph(&doc, "Terms of the visit");
        let args = json!({ "page": 0, "para": para, "by": [150.0, 50.0] });
        let para = done(&mut doc, "text.move", args, &[]);
        assert_eq!(lined_when_opened(&mut doc), twice("Terms of the visit"));
        let args = json!({ "page": 0, "para": para, "text": "Terms" });
        let para = done(&mut doc, "text.replace", args, &[]);
        assert_eq!(lined_when_opened(&mut doc), twice("Terms"));
        done(
            &mut doc,
            "text.delete",
            json!({ "page": 0, "para": para }),
            &[],
        );
        assert_eq!(lined_when_opened(&mut doc), under("Terms of the visit"));
        // Of the first use only its other words are left.
        let (x, y, w, h) = paragraph(&doc, "Second line").1;
        let first = Picture::of(&doc, 2.0);
        let above = (0.0, 0.0, 600.0, 390.0);
        assert_eq!(first.ink(2.0, above), first.ink(2.0, (x, y, w, h)));
    }

    /// A line far under its words, as under Arabic, is not in their way when
    /// they need a second row.
    #[test]
    fn a_line_of_its_own_takes_no_room_from_a_text() {
        let [left, right, y] = at(VISIT, "Terms of the visit");
        let text = "Terms of the visit that everyone has to read before the gate is opened \
                    to them, and once more after it, with whoever comes along";
        let mut rows = vec![];
        for line in [String::new(), boxed([left, right, y], 7.5)] {
            let mut doc = open(page(&format!("{VISIT} {line}")));
            let para = paragraph(&doc, "Terms of the visit").0;
            let args = json!({ "page": 0, "para": para, "text": text });
            let answer = call(&mut doc, "text.replace", args, &[]).unwrap();
            rows.push((
                answer["fontSize"].clone(),
                answer["linesDrawn"].clone(),
                answer["shrunk"].clone(),
            ));
        }
        assert!(rows[0].1.as_u64() >= Some(2), "{rows:?}");
        assert_eq!(rows[0], rows[1]);
    }

    /// A drawing of tens of thousands of boxes, and paths that make no sense:
    /// the words are changed as ever, and what is no line of theirs stays.
    #[test]
    fn drawings_and_broken_paths_are_left_as_they_are() {
        let line = boxed(at(VISIT, "Terms of the visit"), 1.6);
        let mut boxes = String::new();
        for k in 0..60_000 {
            let (x, y) = (k % 500, 100 + k / 500);
            boxes.push_str(&format!("{x} {y} 0.8 0.4 re f\n"));
        }
        let odd = [
            "100 698 m 200 698 l h 50 50 l f",
            "100 698.1 97 0.6 re W n",
            "100 698.1 97 0.6 re q f Q",
            "99999999999999999999 698 m -99999999999999999999 698 l S",
            "100 698 m 100 698 200 698 200 698 c S",
        ]
        .join("\n");
        for (what, content) in [
            ("a drawing", format!("{VISIT} {line}\n{boxes}")),
            ("broken paths", format!("{VISIT} {line}\n{odd}")),
        ] {
            let mut doc = open(page(&content));
            let (para, _) = paragraph(&doc, "Terms of the visit");
            let args = json!({ "page": 0, "para": para, "by": [0.0, 200.0] });
            let para = done(&mut doc, "text.move", args, &[]);
            let args = json!({ "page": 0, "para": para, "text": "Terms" });
            let para = done(&mut doc, "text.replace", args, &[]);
            done(
                &mut doc,
                "text.delete",
                json!({ "page": 0, "para": para }),
                &[],
            );
            let content = content_of(&doc.save().unwrap());
            if what == "a drawing" {
                assert_eq!(content.matches("0.8 0.4 re").count(), 60_000);
            } else {
                assert!(content.contains(&odd), "{content}");
            }
        }
    }
}
