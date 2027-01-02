//! What words stand on is theirs to keep: a dark heading stays dark.
//!
//! A table's heading row is often a dark band no taller than its words. Edit
//! took the paper round the band for what the words stand on. So the band was
//! ink: ink in a picture, to be painted over in white before the new words
//! were put there, in white; and ink in the way, which left a longer word no
//! room. The same went for a coloured label behind one word of a line.
use serde_json::json;
use warraq_core::{CoreError, Document};
use warraq_render::Bitmap;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
/// Pixels to a point.
const PX: f32 = 2.0;

type Colour = [u8; 3];
const WHITE: Colour = [255, 255, 255];

fn fixture(name: &str) -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    std::fs::read(format!("{root}/{name}")).unwrap()
}

/// A page of 300 by 200 points drawing `content` in Helvetica (F1), with a
/// picture (Im0) of a pixel to each point, `at(x, y)` from its top left, and a
/// state (G0) of no strength.
fn page(content: &str, at: Option<fn(usize, usize) -> Colour>) -> Document {
    let picture: Vec<u8> = at.map_or(vec![], |at| {
        let places = (0..200).flat_map(|y| (0..300).map(move |x| (x, y)));
        places.flat_map(|(x, y)| at(x, y)).collect()
    });
    let (width, height) = if at.is_some() { (300, 200) } else { (0, 0) };
    let mut objects: Vec<Vec<u8>> = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources \
         << /Font << /F1 5 0 R >> /XObject << /Im0 6 0 R >> \
         /ExtGState << /G0 << /ca 0 >> >> >> >>",
    ]
    .map(|s| s.as_bytes().to_vec())
    .to_vec();
    let stream = |dict: String, data: &[u8]| {
        let head = format!("<< {dict} /Length {} >>\nstream\n", data.len());
        [head.as_bytes(), data, b"\nendstream"].concat()
    };
    objects.push(stream(String::new(), content.as_bytes()));
    objects.push(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_vec(),
    );
    objects.push(stream(
        format!(
            "/Type /XObject /Subtype /Image /Width {width} /Height {height} \
             /ColorSpace /DeviceRGB /BitsPerComponent 8"
        ),
        &picture,
    ));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut offsets = vec![];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend(format!("{} 0 obj\n", i + 1).bytes());
        out.extend(body);
        out.extend(b"\nendobj\n");
    }
    let xref = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for offset in offsets {
        out.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    let size = objects.len() + 1;
    out.extend(
        format!("trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").bytes(),
    );
    Document::open(out, None).unwrap()
}

/// Writes `new` in place of the text that reads `old`, in its own font where
/// that can; the box of what is there then.
fn correct(doc: &mut Document, page: usize, old: &str, new: &str) -> [f32; 4] {
    let texts = doc.paragraphs(page).unwrap();
    let at = texts.iter().position(|t| t.text == old);
    let at = at.unwrap_or_else(|| panic!("{old:?} is not among {texts:#?}"));
    let args = json!({"page": page, "para": at, "text": new}).to_string();
    match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![AMIRI.to_vec()]),
        reply => reply,
    }
    .unwrap();
    let texts = doc.paragraphs(page).unwrap();
    let found = texts.iter().find(|t| t.text.replace('\n', " ") == new);
    let (x, y, w, h) = found.unwrap_or_else(|| panic!("{texts:#?}")).bbox;
    [x, y, x + w, y + h]
}

fn colour(picture: &Bitmap, x: f32, y: f32) -> Colour {
    let at = (y * PX) as usize * picture.width as usize + (x * PX) as usize;
    [0, 1, 2].map(|c| picture.rgba[4 * at + c])
}

fn near(a: Colour, b: Colour) -> bool {
    (0..3).map(|c| i32::from(a[c].abs_diff(b[c]))).sum::<i32>() < 60
}

/// How much of a box of the page is one colour, of 0 to 1.
fn share(doc: &Document, page: usize, [x0, y0, x1, y1]: [f32; 4], of: Colour) -> f32 {
    let picture = doc.look_at_page(page, PX).unwrap();
    let steps = |from: f32, to: f32| ((to - from) * PX) as usize;
    let (across, down) = (steps(x0, x1), steps(y0, y1));
    let places = (0..down).flat_map(|j| (0..across).map(move |i| (i, j)));
    let like = places.filter(|(i, j)| {
        let (x, y) = (x0 + *i as f32 / PX, y0 + *j as f32 / PX);
        near(colour(&picture, x, y), of)
    });
    like.count() as f32 / (across * down).max(1) as f32
}

/// The words of a dark heading row, no taller than they are, corrected one by
/// one: the band is dark behind the new ones, which are as large as the old
/// ones were, and on one line.
#[test]
fn a_dark_heading_stays_dark_and_has_room_for_a_longer_word() {
    let bytes = fixture("edit/line-ends.pdf");
    let said = String::from_utf8(fixture("edit/line-ends.txt")).unwrap();
    let pages: Vec<&str> = said.split("\n---\n").collect();
    for page in [1, 3] {
        for old in pages[page].lines().take(4) {
            let mut doc = Document::open(bytes.clone(), None).unwrap();
            let was = doc.paragraphs(page).unwrap().into_iter();
            let was = was
                .filter(|t| t.text == *old)
                .min_by(|a, b| a.bbox.1.total_cmp(&b.bbox.1));
            let (x, y, w, h) = was.expect("a cell of the heading").bbox;
            let picture = doc.look_at_page(page, PX).unwrap();
            let band = colour(&picture, x - 1.5, y + h / 2.0);
            assert!(!near(band, WHITE), "{old:?} stands on a band");

            let new = format!("{old} {old}");
            let [x0, y0, x1, y1] = correct(&mut doc, page, old, &new);
            assert!(
                (y1 - y0 - h).abs() < 0.2 * h,
                "{new:?} on one line, {} tall",
                y1 - y0
            );
            assert!(
                x1 - x0 > 1.8 * w,
                "{new:?} as large as it was: {} of {w}",
                x1 - x0
            );
            // Between the letters and round them.
            let middle = [x0 - 3.0, y0 + 0.2 * h, x1 + 3.0, y1 - 0.2 * h];
            let dark = share(&doc, page, middle, band);
            assert!(dark > 0.5, "{new:?}: {dark} of what it stands on is dark");
        }
    }
}

/// A label behind one word of a line is no word in a picture: nothing is
/// painted over it.
#[test]
fn a_coloured_label_behind_a_word_stays() {
    let blue = [40, 90, 200];
    let mut doc = page(
        "0.157 0.353 0.784 rg 28 94 44 16 re f\n\
         BT /F1 12 Tf 1 g 32 98 Td (Urgent) Tj 0 g 46 0 Td (reply by Monday) Tj ET",
        None,
    );
    let label = [28.0, 90.0, 72.0, 106.0];
    let before = share(&doc, 0, label, blue);
    assert!(before > 0.6, "{before}");
    correct(
        &mut doc,
        0,
        "Urgent reply by Monday",
        "Urgent reply by Sunday",
    );
    let after = share(&doc, 0, label, blue);
    assert!(after > before - 0.1, "{after} of {before} is left of it");
}

/// Black words on a yellow mark no wider than they are may go on over the
/// paper beside it; white ones on a dark band may not.
#[test]
fn words_go_on_where_they_can_be_read() {
    let mut doc = page(
        "1 1 0 rg 28 94 62 14 re f BT /F1 12 Tf 0 g 30 98 Td (Two hinges) Tj ET",
        None,
    );
    let [x0, _, x1, _] = correct(&mut doc, 0, "Two hinges", "Two hinges and four pins");
    assert!(x1 - x0 > 110.0, "{} wide", x1 - x0);

    let mut doc = page(
        "0.1 0.1 0.3 rg 28 94 66 14 re f BT /F1 12 Tf 1 g 30 98 Td (Two hinges) Tj ET",
        None,
    );
    let [_, _, x1, _] = correct(&mut doc, 0, "Two hinges", "Two hinges and four pins");
    assert!(x1 < 95.0, "white words end at {x1}, on white paper");
}

/// The picture of a dark heading with its words in it, light bars where the
/// letters are, and a rule close under the band.
fn heading_in_a_picture(x: usize, y: usize) -> Colour {
    let letters = (30..110).contains(&x) && (93..102).contains(&y) && (x / 3).is_multiple_of(2);
    match y {
        _ if letters => [240, 240, 240],
        91..104 if (20..200).contains(&x) => [30, 50, 90],
        106 | 107 if (20..200).contains(&x) => [10, 10, 10],
        _ => WHITE,
    }
}

/// Words that are in the picture too are painted over in the colour they
/// stand on there, and what is beside them is not.
#[test]
fn words_in_a_picture_are_covered_in_what_they_stand_on() {
    let mut doc = page(
        "q 300 0 0 200 0 0 cm /Im0 Do Q BT /F1 12 Tf 1 g 30 98 Td (Item and number) Tj ET",
        Some(heading_in_a_picture),
    );
    let (band, rule) = ([30, 50, 90], [10, 10, 10]);
    let under = [20.0, 106.0, 200.0, 108.0];
    assert!(
        share(&doc, 0, under, rule) > 0.9,
        "the stand-in has its rule"
    );
    correct(&mut doc, 0, "Item and number", "Item");
    // The far end of the words, where the new one does not reach.
    let tail = [70.0, 92.5, 112.0, 102.5];
    let dark = share(&doc, 0, tail, band);
    assert!(dark > 0.95, "{dark} of what the old words stood on is dark");
    let left = share(&doc, 0, under, rule);
    assert!(left > 0.9, "{left} of the rule under the band is left");
    let over = [30.0, 85.0, 110.0, 90.0];
    let paper = share(&doc, 0, over, WHITE);
    assert!(paper > 0.95, "{paper} of the paper over it is white");
}

/// The words of a scan, and those of a picture, are unseen over it: nothing in
/// the file says what colour they have. New ones are written in the colour
/// that is seen there, light on a dark band, and not in black.
#[test]
fn new_words_over_a_picture_have_the_colour_of_those_in_it() {
    for unseen in ["3 Tr", "/G0 gs"] {
        let content = format!(
            "q 300 0 0 200 0 0 cm /Im0 Do Q {unseen} BT /F1 12 Tf 0 g 30 98 Td (Item and number) Tj ET"
        );
        let mut doc = page(&content, Some(heading_in_a_picture));
        let (band, light) = ([30, 50, 90], [240, 240, 240]);
        let [x0, y0, x1, y1] = correct(&mut doc, 0, "Item and number", "Item or name");
        let words = [x0, y0 + 1.0, x1, y1 - 2.0];
        let (said, dark) = (share(&doc, 0, words, light), share(&doc, 0, words, band));
        assert!(
            said > 0.1,
            "{unseen}: {said} of it is as light as the words"
        );
        assert!(dark > 0.5, "{unseen}: {dark} of it is the band");
        let black = share(&doc, 0, words, [0, 0, 0]);
        assert!(black < 0.01, "{unseen}: {black} of it is black");
    }
}
