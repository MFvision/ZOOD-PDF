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
        let bitmap = doc.render_page(0, scale).unwrap();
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
