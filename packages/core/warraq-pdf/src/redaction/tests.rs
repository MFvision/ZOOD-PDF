//! Redaction at the object level: what each kind of content leaves in the
//! written file. The reader's view of the result (text read back, glyphs
//! of the neighbours where they were) is tested in warraq-core, where the
//! reader is.
use lopdf::content::Content;
use lopdf::Object;

use super::*;
use crate::hidden::tests::{file_of, readable};

fn stream(body: &str) -> String {
    format!("<< /Length {} >>\nstream\n{body}\nendstream", body.len())
}

/// A font every byte of which is half an em wide: its boxes are certain.
const FONT: &str = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 /Widths [95*500] >>";

fn widths() -> String {
    let w = vec!["500"; 95].join(" ");
    FONT.replace("95*500", &w)
}

/// A page with a line of text, a replacement-text span, a picture, a
/// drawing, a background, a form drawing text, and two comments.
fn fixture() -> Vec<u8> {
    let page = "q 0.95 g 0 0 612 792 re f Q\n\
        BT /F1 12 Tf 72 700 Td (Name: Nadia Haddad here) Tj ET\n\
        /Span <</ActualText (Haddad)>> BDC BT /F1 12 Tf 72 650 Td (Haddad) Tj ET EMC\n\
        q 100 0 0 100 300 400 cm /Im1 Do Q\n\
        q 0 0 1 RG 310 410 m 340 450 l 380 420 l S Q\n\
        /Fm1 Do";
    let pixels = "z".repeat(100);
    file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R /Fm1 7 0 R >> >> \
             /Annots [8 0 R 9 0 R] /PieceInfo << /Warraq << /Private (Haddad) >> >> >>"
                .into(),
        ),
        (4, stream(page)),
        (5, widths()),
        (
            6,
            format!(
                "<< /Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 100 >>\nstream\n{pixels}\nendstream"
            ),
        ),
        (
            7,
            stream("BT /F1 12 Tf 72 500 Td (Secret ABC) Tj ET")
                .replace("<< /Length", "<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Length"),
        ),
        (
            8,
            "<< /Type /Annot /Subtype /FreeText /Rect [60 640 120 670] /Contents (Haddad again) /DA (/Helv 12 Tf) >>".into(),
        ),
        (
            9,
            "<< /Type /Annot /Subtype /Text /Rect [20 20 40 40] /Contents (kept note) >>".into(),
        ),
    ])
}

/// A box in points from the top-left of a 792-point page.
fn mark(x: f32, top: f32, w: f32, h: f32) -> RedactMark {
    RedactMark {
        page: 0,
        rect: [x, top, w, h],
    }
}

/// Every string a page's content shows, in order, joined.
fn shown(doc: &PdfDocument, content: &[u8]) -> String {
    let _ = doc;
    let ops = Content::decode(content).unwrap().operations;
    let mut out = String::new();
    for op in ops {
        for o in op.operands {
            match o {
                Object::String(b, _) => out.push_str(&String::from_utf8_lossy(&b)),
                Object::Array(a) => {
                    for i in a {
                        if let Object::String(b, _) = i {
                            out.push_str(&String::from_utf8_lossy(&b));
                        }
                    }
                }
                _ => {}
            }
        }
        out.push('|');
    }
    out
}

fn page_content(doc: &PdfDocument) -> Vec<u8> {
    let page = doc.page_id(0).unwrap();
    doc.doc.get_page_content(page)
}

#[test]
fn a_word_under_a_mark_is_cut_and_its_neighbours_keep_their_places() {
    let doc = PdfDocument::open(fixture(), None).unwrap();
    // "Haddad" on the first line: 12 characters of 6 pt after x = 72.
    let (bytes, report) = doc
        .redacted(&[mark(144.0, 78.0, 36.0, 16.0)], Some([0.0, 0.0, 0.0]))
        .unwrap();
    assert_eq!(report.glyphs, 6, "{report:?}");
    let after = PdfDocument::open(bytes.clone(), None).unwrap();
    let content = page_content(&after);
    let text = shown(&after, &content);
    assert!(
        text.contains("Name: Nadia | here|") || text.contains("Name: Nadia  here"),
        "{text}"
    );
    // The cut is replaced by its width: six half-em glyphs, -3000.
    let ops = Content::decode(&content).unwrap().operations;
    let tj = ops.iter().find(|o| o.operator == "TJ").unwrap();
    let items = tj.operands[0].as_array().unwrap();
    assert_eq!(items.len(), 3, "{items:?}");
    assert_eq!(items[1].as_float().unwrap(), -3000.0);
    // Nothing of the word in the file, anywhere but the line it was not cut
    // from (the second line, the comment and the private data were not
    // under this mark, but the line on the page is).
    let readable = readable(&bytes);
    assert_eq!(readable.matches("Haddad").count(), 3, "{readable}");
    // A box over the mark.
    assert!(readable.contains("144 698 36 16 re f Q"), "{readable}");
    // Written whole: one revision.
    assert_eq!(crate::hidden::earlier_revisions(&bytes), 0);
}

#[test]
fn replacement_text_annotations_and_private_data_go_with_what_they_held() {
    let doc = PdfDocument::open(fixture(), None).unwrap();
    // "Haddad" on the second line, under its /ActualText, and the comment
    // over it.
    let (bytes, report) = doc
        .redacted(
            &[mark(72.0, 128.0, 36.0, 16.0), mark(144.0, 78.0, 36.0, 16.0)],
            None,
        )
        .unwrap();
    assert_eq!(report.glyphs, 12, "{report:?}");
    assert_eq!(report.annotations, 1, "{report:?}");
    let readable = readable(&bytes);
    assert!(!readable.contains("Haddad"), "{readable}");
    assert!(!readable.contains("ActualText"), "{readable}");
    assert!(readable.contains("kept note"));
    assert!(!readable.contains("PieceInfo"));
}

#[test]
fn pixels_under_a_mark_are_blanked_and_a_drawing_inside_it_goes() {
    let doc = PdfDocument::open(fixture(), None).unwrap();
    // The picture covers (300, 400)–(400, 500); the mark its left half
    // (stored y: 792 - 500 = 292 from the top).
    let (bytes, report) = doc
        .redacted(&[mark(300.0, 292.0, 50.0, 100.0)], None)
        .unwrap();
    assert_eq!(report.images, 1, "{report:?}");
    assert_eq!(
        report.paths, 1,
        "the drawing is mostly under the mark: {report:?}"
    );
    let after = PdfDocument::open(bytes, None).unwrap();
    let page = after.page_id(0).unwrap();
    let resources = after.page_resources(page).unwrap().clone();
    let xobjects = match resources.get(b"XObject").unwrap() {
        Object::Dictionary(d) => d.clone(),
        Object::Reference(r) => after.doc.get_dictionary(*r).unwrap().clone(),
        _ => panic!(),
    };
    // The copy the page draws now: left half zero, right half as it was.
    let content = String::from_utf8_lossy(&page_content(&after)).into_owned();
    let drawn = content.split_whitespace().collect::<Vec<_>>();
    let at = drawn.iter().position(|w| *w == "Do").unwrap();
    let name = drawn[at - 1].trim_start_matches('/');
    let image = after
        .doc
        .get_object(
            xobjects
                .get(name.as_bytes())
                .unwrap()
                .as_reference()
                .unwrap(),
        )
        .unwrap()
        .as_stream()
        .unwrap()
        .decompressed_content()
        .unwrap();
    for (i, v) in image.iter().enumerate() {
        let want = if i % 10 < 5 { 0 } else { b'z' };
        assert_eq!(*v, want, "pixel {i}");
    }
    // The background crosses the mark and stays.
    assert!(content.contains("0 0 612 792 re"));
    assert!(!content.contains("340 450 l"));
}

#[test]
fn text_in_a_form_is_cut_from_a_copy_drawn_in_its_place() {
    let doc = PdfDocument::open(fixture(), None).unwrap();
    // "Secret" at x 72–108, baseline 500.
    let (bytes, report) = doc
        .redacted(&[mark(72.0, 278.0, 36.0, 16.0)], None)
        .unwrap();
    assert_eq!(report.glyphs, 6, "{report:?}");
    let readable = readable(&bytes);
    assert!(!readable.contains("Secret"), "{readable}");
    // What was beside it, kept: " ABC", written back as hex.
    assert!(readable.contains("<20414243>"), "{readable}");
}

#[test]
fn a_protected_file_and_a_mark_off_the_document_are_refused() {
    let doc = PdfDocument::open(fixture(), None).unwrap();
    assert!(matches!(
        doc.redacted(
            &[RedactMark {
                page: 3,
                rect: [0.0, 0.0, 10.0, 10.0]
            }],
            None
        ),
        Err(Error::Page(3))
    ));
    assert!(doc.redacted(&[mark(0.0, 0.0, 0.0, 10.0)], None).is_err());
    let locked = std::fs::read(format!(
        "{}/../../../tests/corpus/arabic/generated/variant-encrypted-aes256.pdf",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    // Its password is in the corpus manifest.
    let doc = PdfDocument::open(locked, Some("warraq")).unwrap();
    assert!(doc.redacted(&[mark(10.0, 10.0, 10.0, 10.0)], None).is_err());
}

#[test]
fn hostile_content_is_redacted_without_a_panic() {
    // Unbalanced and truncated operators, a string never closed, a TJ of
    // junk, a form that draws itself.
    let page = "q q q BT /F1 12 Tf 72 700 Td (abc Tj [ (x) 1e99 <zz> ] TJ ET ) ' Q Q Q Q /Fm1 Do BI /W 4 /H 4 ID xx";
    let bytes = file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /Resources << /Font << /F1 5 0 R >> /XObject << /Fm1 6 0 R >> >> >>"
                .into(),
        ),
        (4, stream(page)),
        (5, widths()),
        (
            6,
            stream("/Fm1 Do")
                .replace("<< /Length", "<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /XObject << /Fm1 6 0 R >> >> /Length"),
        ),
    ]);
    let doc = PdfDocument::open(bytes, None).unwrap();
    let _ = doc.redacted(&[mark(0.0, 0.0, 612.0, 792.0)], Some([0.0, 0.0, 0.0]));
}

/// A font whose letters are half an em wide and whose `.` and `:` move the
/// pen nowhere: dots drawn apart from their letter.
fn with_dots() -> String {
    let w: Vec<&str> = (32..127)
        .map(|c| match c as u8 {
            b'.' | b':' => "0",
            _ => "500",
        })
        .collect();
    FONT.replace("95*500", &w.join(" "))
}

/// A dot goes with the letter it is drawn for and stays with it, drawn
/// before the letter or after it, in a string of its own or in one with
/// others, and whatever says what it stands for goes with it.
#[test]
fn a_dot_goes_with_its_letter_and_stays_with_it() {
    let page = |body: &str| {
        file_of(&[
            (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
            (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
            (
                3,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
                 /Resources << /Font << /F1 5 0 R >> >> >>"
                    .into(),
            ),
            (4, stream(body)),
            (5, with_dots()),
        ])
    };
    // Letters of 10 points, 5 wide: A at 100, B at 105, C at 110. The mark
    // is over B, its box from 105 to 110, 690 to 702 up the page.
    let marks = [mark(105.0, 90.0, 5.0, 12.0)];
    let cases: [(&str, &str, &str); 8] = [
        (
            "before its letter, far under the line",
            "BT /F1 10 Tf 100 692 Td (A) Tj 7 -9 Td (.) Tj -2 9 Td (B) Tj 5 0 Td (C) Tj ET",
            "AC",
        ),
        (
            "after its letter",
            "BT /F1 10 Tf 100 692 Td (A) Tj 5 0 Td (B) Tj 2 -9 Td (.) Tj 3 9 Td (C) Tj ET",
            "AC",
        ),
        (
            "of the letter before the mark",
            "BT /F1 10 Tf 100 692 Td (A) Tj 4 0 Td (.) Tj 1 0 Td (B) Tj 5 0 Td (C) Tj ET",
            "A.C",
        ),
        (
            "of the letter behind the mark",
            "BT /F1 10 Tf 100 692 Td (A) Tj 5 0 Td (B) Tj 6 0 Td (.) Tj -1 0 Td (C) Tj ET",
            "A.C",
        ),
        (
            "in one string with them",
            "BT /F1 10 Tf 100 692 Td [(A) 0 (.B) 0 (C)] TJ ET",
            "AC",
        ),
        (
            "of the line above, hanging into the mark",
            "BT /F1 10 Tf 100 702 Td (D) Tj 5 0 Td (E) Tj 2 -6 Td (:) Tj -7 -4 Td (A) Tj 5 0 Td (B) Tj ET",
            "DE:A",
        ),
        (
            "at the very edge, with its letter in one sequence",
            "BT /F1 10 Tf 100 692 Td (A) Tj /Span <</ActualText (b)>> BDC 5 0 Td (.) Tj (B) Tj EMC 5 0 Td (C) Tj ET",
            "AC",
        ),
        (
            "alone in a sequence that says what it is",
            "BT /F1 10 Tf 100 692 Td (A) Tj /Span <</ActualText (secret)>> BDC 7 0 Td (.) Tj EMC -2 0 Td (B) Tj 5 0 Td (C) Tj ET",
            "AC",
        ),
    ];
    for (what, body, want) in cases {
        let (out, _) = PdfDocument::open(page(body), None)
            .unwrap()
            .redacted(&marks, None)
            .unwrap();
        let after = PdfDocument::open(out, None).unwrap();
        let content = page_content(&after);
        assert_eq!(shown(&after, &content).replace('|', ""), want, "{what}");
        let text = String::from_utf8_lossy(&content);
        assert!(!text.contains("secret"), "{what}: {text}");
    }
}

/// What a page draws through, or with, and never draws itself: a soft mask
/// set under a transform on the page, one inside a form (as Chrome writes a
/// title with running colours) with its letters a form deeper, and a tiling
/// pattern. Each holds a word over one of two lines, and a word beside it.
fn behind() -> Vec<u8> {
    let page = "q .5 0 0 .5 60 690 cm /GM gs 0 0 1 rg 0 0 400 60 re f Q\n\
        q 1 0 0 1 60 600 cm /Fm1 Do Q\n\
        q /Pattern cs /PT scn 60 500 200 30 re f Q";
    let fonts = "/Resources << /Font << /F1 5 0 R >> >>";
    let form = |rest: &str, body: &str| {
        stream(body).replace(
            "<< /Length",
            &format!("<< /Type /XObject /Subtype /Form {rest} /Length"),
        )
    };
    file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /PieceInfo << /Zz << /Private (Private) >> >> \
             /Resources << /Font << /F1 5 0 R >> /ExtGState << /GM 6 0 R >> \
             /XObject << /Fm1 8 0 R >> /Pattern << /PT 12 0 R >> >> >>"
                .into(),
        ),
        (4, stream(page)),
        (5, widths()),
        (
            6,
            "<< /Type /ExtGState /SMask << /Type /Mask /S /Alpha /G 7 0 R >> >>".into(),
        ),
        // Twice as large, drawn at half: each letter is 10 points wide.
        (
            7,
            form(
                &format!("/BBox [0 0 400 60] {fonts}"),
                "BT /F1 40 Tf 0 10 Td (Mist Beside) Tj ET",
            ),
        ),
        (
            8,
            form(
                "/BBox [0 0 300 30] /Resources << /ExtGState << /GM 9 0 R >> >>",
                "/GM gs 1 0 0 rg 0 0 300 30 re f",
            ),
        ),
        (
            9,
            "<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 10 0 R >> >>".into(),
        ),
        (
            10,
            form(
                "/BBox [0 0 300 30] /Resources << /XObject << /Fx 11 0 R >> >>",
                "/Fx Do",
            ),
        ),
        (
            11,
            form(
                &format!("/BBox [0 0 300 30] {fonts}"),
                "1 g BT /F1 20 Tf 0 8 Td (Deep Beside) Tj ET",
            ),
        ),
        (
            12,
            stream("BT /F1 20 Tf 0 8 Td (Tile Beside) Tj ET").replace(
                "<< /Length",
                &format!(
                    "<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 \
                     /BBox [0 0 200 30] /XStep 200 /YStep 30 /Matrix [1 0 0 1 60 500] {fonts} /Length"
                ),
            ),
        ),
    ])
}

/// The marks over the first word of each line of `behind`.
fn first_words() -> Vec<RedactMark> {
    [690.0, 600.0, 500.0]
        .iter()
        .map(|y| mark(58.0, 792.0 - (y + 28.0), 44.0, 28.0))
        .collect()
}

/// A title with running colours is a box of colour painted through a soft
/// mask that holds the letters. They stayed in the file after Redact (L68).
#[test]
fn words_drawn_through_or_painted_with_are_cut_and_those_beside_them_stay() {
    let doc = PdfDocument::open(behind(), None).unwrap();
    let (bytes, report) = doc.redacted(&first_words(), None).unwrap();
    assert_eq!(report.glyphs, 12, "{report:?}");
    assert_eq!(
        report.paths, 0,
        "the colours go on past the word: {report:?}"
    );
    let readable = readable(&bytes);
    for word in ["Mist", "Deep", "Tile", "Private"] {
        assert!(!readable.contains(word), "{word}: {readable}");
    }
    // " Beside", written back as hex, in each of the three.
    assert_eq!(
        readable.matches("<20426573696465>").count(),
        3,
        "{readable}"
    );
    assert!(readable.contains("0 0 400 60 re"), "{readable}");
    assert!(readable.contains("/Matrix[1 0 0 1 60 500]"), "{readable}");
}

/// The same mask set in the page, clear of the mark, and in a pattern whose
/// second place the mark covers: what was found out about it in the page was
/// taken for the pattern too, and its word stayed under the black box.
#[test]
fn a_mask_looked_at_in_the_page_is_looked_at_again_in_a_pattern() {
    let page = "q /GM gs 0 g 0 600 100 30 re f Q\n\
        q /Pattern cs /PT scn 100 600 100 30 re f Q";
    let state = "/Resources << /ExtGState << /GM 6 0 R >> >>";
    let typed =
        |kind: &str, body: &str| stream(body).replace("<< /Length", &format!("<< {kind} /Length"));
    let bytes = file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /Resources << /ExtGState << /GM 6 0 R >> /Pattern << /PT 8 0 R >> >> >>"
                .into(),
        ),
        (4, stream(page)),
        (5, widths()),
        (
            6,
            "<< /Type /ExtGState /SMask << /Type /Mask /S /Alpha /G 7 0 R >> >>".into(),
        ),
        (
            7,
            typed(
                "/Type /XObject /Subtype /Form /BBox [0 0 612 792] \
                 /Resources << /Font << /F1 5 0 R >> >>",
                "BT /F1 20 Tf 0 608 Td (Mist) Tj ET",
            ),
        ),
        (
            8,
            typed(
                &format!(
                    "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 \
                     /BBox [0 600 100 630] /XStep 100 /YStep 30 {state}"
                ),
                "/GM gs 0 g 0 600 100 30 re f",
            ),
        ),
    ]);
    let doc = PdfDocument::open(bytes, None).unwrap();
    let marks = [mark(98.0, 792.0 - 628.0, 44.0, 28.0)];
    let (_, report) = doc.redacted(&marks, None).unwrap();
    assert_eq!(report.glyphs, 4, "{report:?}");
}

fn content_text(doc: &PdfDocument) -> String {
    String::from_utf8_lossy(&page_content(doc)).into_owned()
}

/// Three lines, and a redaction waiting over the first word of each: one of
/// chosen words with an overlay of its own, one drawn by hand that only
/// reaches the feet of its letters, and one that is left to wait. The page
/// begins with a transform it never undoes, and its box not at nothing.
fn waiting() -> Vec<u8> {
    let page = ".5 0 0 .5 0 0 cm BT /F1 20 Tf 120 1400 Td (Alpha Keep) Tj \
                0 -100 Td (Bravo Keep) Tj 0 -100 Td (Gamma Keep) Tj ET";
    let overlay = stream("1 0 0 rg 0 0 50 10 re f BT (Overlaid) Tj ET").replace(
        "<< /Length",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 50 10] /Length",
    );
    file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [20 30 612 792] /Contents 4 0 R \
             /Resources << /Font << /F1 5 0 R >> >> \
             /Annots [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R] >>"
                .into(),
        ),
        (4, stream(page)),
        (5, widths()),
        (
            6,
            "<< /Subtype /Redact /NM (one) /Rect [58 698 87 710] /IC [0 0 0] /RO 11 0 R \
             /QuadPoints [60 710 85 710 60 700 85 700] /Contents (Why Alpha) >>"
                .into(),
        ),
        (
            7,
            "<< /Subtype /Redact /NM <FEFF00740077006F> /Rect [60 644 85 649] /IC [0 0 1] >>"
                .into(),
        ),
        (
            8,
            "<< /Subtype /Redact /NM (three) /Rect [60 598 85 612] /IC [0 1 0] >>".into(),
        ),
        // An answer to the first, away from it, and its window.
        (
            9,
            "<< /Subtype /Text /Rect [400 100 420 120] /IRT 6 0 R /Contents (Yes Alpha) >>".into(),
        ),
        (
            10,
            "<< /Subtype /Popup /Rect [400 200 420 220] /Parent 9 0 R >>".into(),
        ),
        (11, overlay),
    ])
}

/// A mark the page view keeps in the file is applied from there: what it
/// covers goes, it is drawn as it says itself, and the others still wait.
#[test]
fn redactions_that_wait_in_the_file_are_applied_and_the_rest_left_waiting() {
    let doc = PdfDocument::open(waiting(), None).unwrap();
    let all = doc.waiting_redactions().unwrap();
    let said: Vec<(&str, bool)> = all
        .iter()
        .map(|w| (w.name.as_deref().unwrap_or(""), w.area))
        .collect();
    assert_eq!(said, [("one", false), ("two", true), ("three", true)]);
    assert_eq!(all[0].boxes, [[40.0, 82.0, 25.0, 10.0]]);

    // The feet of "Bravo" alone are under its mark: without a point in each
    // letter they stay.
    let (bytes, report) = doc.waiting_applied(&all[..2], &[], &[]).unwrap();
    assert_eq!((report.glyphs, report.annotations), (5, 2), "{report:?}");
    assert!(readable(&bytes).contains("Bravo Keep"));

    let letters: Vec<(usize, (f32, f32))> = (0..5)
        .map(|i| (0, (42.5 + 5.0 * i as f32, 792.0 - 654.0)))
        .collect();
    let (bytes, report) = doc.waiting_applied(&all[..2], &letters, &[]).unwrap();
    assert_eq!(report.glyphs, 10, "{report:?}");
    let text = readable(&bytes);
    for word in ["Alpha", "Bravo", "/NM(one)", "Popup"] {
        assert!(!text.contains(word), "{word}: {text}");
    }
    assert!(
        text.contains("Gamma Keep") && text.contains("(three)"),
        "{text}"
    );
    // Drawn on the page's own space, the overlay on its annotation's box.
    let page = content_text(&PdfDocument::open(bytes, None).unwrap());
    let drawn = page.rsplit("Q\nq").take(2).collect::<Vec<_>>();
    assert!(
        drawn[1].contains("0.58 0 0 1.2 58 698 cm /WqRedacted1 Do"),
        "{page}"
    );
    assert!(drawn[0].contains("0 0 1 rg 60 644 25 5 re f Q"), "{page}");
    assert!(page.starts_with("q\n"), "{page}");
}

/// Written whole with its own protection: the same password opens it.
#[test]
fn a_protected_file_keeps_its_protection_when_a_redaction_is_applied() {
    for name in ["aes256", "aes128", "rc4-128"] {
        let Ok(locked) = std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/generated/variant-encrypted-{name}.pdf",
            env!("CARGO_MANIFEST_DIR")
        )) else {
            continue;
        };
        let mut doc = PdfDocument::open(locked, Some("warraq")).unwrap();
        let before = content_text(&doc);
        let page = doc.page_id(0).unwrap();
        let mut mark = Dictionary::new();
        mark.set("Subtype", Object::Name(b"Redact".to_vec()));
        mark.set("Rect", vec![1.into(), 1.into(), 5.into(), 5.into()]);
        mark.set("IC", vec![Object::Integer(0)]);
        let held = doc.doc.get_dictionary_mut(page).unwrap();
        held.set("Annots", vec![Object::Dictionary(mark)]);
        let all = doc.waiting_redactions().unwrap();
        assert_eq!(all.len(), 1, "{name}");
        let (bytes, _) = doc.waiting_applied(&all, &[], &[]).unwrap();
        assert!(PdfDocument::open(bytes.clone(), Some("another")).is_err());
        let again = PdfDocument::open(bytes, Some("warraq")).unwrap();
        assert!(again.was_encrypted());
        assert!(content_text(&again).contains(before.trim()), "{name}");
        assert!(again.waiting_redactions().unwrap().is_empty(), "{name}");
    }
}

/// A mask that masks itself, a pattern of a million tiles, steps of nothing
/// and numbers that are none: refused or redacted, in no time.
#[test]
fn hostile_masks_and_patterns_end() {
    let page = "/GM gs /Pattern cs /PT scn 0 0 612 792 re f /PN SCN 0 0 9 9 re S /GX gs /scn scn";
    let fonts = "/Resources << /ExtGState << /GM 5 0 R >> /Pattern << /PT 7 0 R >> >>";
    let tile = |rest: &str| {
        stream("/GM gs /Pattern cs /PT scn 0 0 9 9 re f").replace(
            "<< /Length",
            &format!("<< /PatternType 1 {rest} {fonts} /Length"),
        )
    };
    let bytes = file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /Resources << /ExtGState << /GM 5 0 R /GX << /Font [9 9] /SMask /None >> >> \
             /Pattern << /PT 7 0 R /PN 8 0 R >> >> >>"
                .into(),
        ),
        (4, stream(page)),
        (5, "<< /SMask << /S /Alpha /G 6 0 R >> >>".into()),
        (
            6,
            stream("/GM gs 0 0 9 9 re f").replace(
                "<< /Length",
                &format!("<< /Subtype /Form /BBox [0 0 612 792] {fonts} /Length"),
            ),
        ),
        (7, tile("/BBox [0 0 1 1] /XStep 0.002 /YStep 0")),
        (
            8,
            tile("/BBox [0 0 1e38 -1e38] /XStep -1e-30 /YStep (x) /Matrix [0 0 0 0 0 0]"),
        ),
    ]);
    let doc = PdfDocument::open(bytes, None).unwrap();
    let over = [mark(0.0, 0.0, 612.0, 792.0)];
    let _ = doc.redacted(&over, None);
}

/// Two words drawn in a form of their own, as Chrome writes see-through
/// words in a tagged file: the structure points at the form (`/Stm`), from a
/// kid written in place, in a list, and as an object of its own. With `both`,
/// a second page draws the same form.
fn tagged_form(both: bool) -> Vec<u8> {
    let page = |contents: u32| {
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {contents} 0 R \
             /Resources << /Font << /F1 5 0 R >> /XObject << /Fm1 7 0 R >> >> >>"
        )
    };
    let form = "/P <</MCID 0>> BDC BT /F1 12 Tf 72 500 Td (Secret ABC) Tj ET EMC \
                /P <</MCID 1>> BDC BT /F1 12 Tf 72 300 Td (Beside) Tj ET EMC";
    let kids = if both { "3 0 R 10 0 R" } else { "3 0 R" };
    let mut objects = vec![
        (1, "<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot 20 0 R >>".into()),
        (2, format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", kids.len() / 5)),
        (3, page(4)),
        (4, stream("/Span <</ActualText (Secret ABC)>> BDC /Fm1 Do EMC")),
        (5, widths()),
        (
            7,
            stream(form).replace(
                "<< /Length",
                "<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /StructParents 1 \
                 /Resources << /Font << /F1 5 0 R >> >> /Length",
            ),
        ),
        (20, "<< /Type /StructTreeRoot /K [21 0 R 22 0 R 23 0 R 24 0 R] >>".into()),
        (21, "<< /S /P /P 20 0 R /Pg 3 0 R /Alt (Secret one) /K << /Type /MCR /Stm 7 0 R /MCID 0 >> >>".into()),
        (22, "<< /S /P /P 20 0 R /Alt (Beside it) /K [<< /Type /MCR /Pg 3 0 R /Stm 7 0 R /MCID 1 >>] >>".into()),
        (23, "<< /S /P /P 20 0 R /Pg 3 0 R /ActualText (Secret two) /K 25 0 R >>".into()),
        (24, "<< /S /P /P 20 0 R /Pg 3 0 R /K 26 0 R >>".into()),
        (25, "<< /Type /MCR /Stm 7 0 R /MCID 0 >>".into()),
        (26, "[25 0 R << /Type /OBJR /Obj 7 0 R >>]".into()),
    ];
    if both {
        objects.push((10, page(11)));
        objects.push((11, stream("/Fm1 Do")));
        objects.push((27, "<< /S /P /P 20 0 R /Pg 10 0 R /Alt (Secret three) /K << /Type /MCR /Stm 7 0 R /MCID 0 >> >>".into()));
        objects[6].1 = "<< /Type /StructTreeRoot /K [21 0 R 22 0 R 23 0 R 24 0 R 27 0 R] >>".into();
    }
    file_of(&objects)
}

#[test]
fn a_form_the_structure_points_at_is_not_kept_with_the_words() {
    let doc = PdfDocument::open(tagged_form(false), None).unwrap();
    let (bytes, report) = doc
        .redacted(&[mark(72.0, 278.0, 36.0, 16.0)], None)
        .unwrap();
    assert_eq!(report.glyphs, 6, "{report:?}");
    let all = readable(&bytes);
    assert!(!all.contains("Secret"), "{all}");
    assert!(
        all.contains("Beside it"),
        "what is said of the other words stays"
    );
    // The structure points at the form that is drawn now.
    let after = PdfDocument::open(bytes, None).unwrap();
    let forms: Vec<ObjectId> = (after.doc.objects.iter())
        .filter(|(_, o)| o.as_stream().is_ok_and(|s| subtype(&s.dict) == b"Form"))
        .map(|(id, _)| *id)
        .collect();
    assert_eq!(forms.len(), 1);
    let pointed = (after.doc.objects.values())
        .map(|o| {
            format!("{o:?}")
                .matches(&format!("/Stm {} {} R", forms[0].0, forms[0].1))
                .count()
        })
        .sum::<usize>();
    assert_eq!(pointed, 3, "{:?}", after.doc.objects);
}

#[test]
fn a_form_another_page_still_draws_stays_there() {
    let doc = PdfDocument::open(tagged_form(true), None).unwrap();
    let (bytes, _) = doc
        .redacted(&[mark(72.0, 278.0, 36.0, 16.0)], None)
        .unwrap();
    let all = readable(&bytes);
    assert!(all.contains("(Secret ABC) Tj"), "page 2 was not marked");
    assert!(all.contains("Secret three"), "{all}");
    assert!(
        !all.contains("Secret one") && !all.contains("Secret two"),
        "{all}"
    );
    let after = PdfDocument::open(bytes, None).unwrap();
    let drawn = |page: usize| {
        let held = after.page_resources(after.page_id(page).unwrap()).unwrap();
        let drawings = held.get(b"XObject").unwrap().as_dict().unwrap();
        let form = drawings.iter().next().unwrap().1.as_reference().unwrap();
        after
            .doc
            .get_object(form)
            .unwrap()
            .as_stream()
            .unwrap()
            .decompressed_content()
            .unwrap()
    };
    assert!(!String::from_utf8_lossy(&drawn(0)).contains("Secret"));
    assert!(String::from_utf8_lossy(&drawn(1)).contains("Secret"));
}

/// Words at x 72, baseline 500, 6 points a letter, and one annotation.
fn annotated(annotation: &str) -> Vec<u8> {
    file_of(&[
        (
            1,
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>".into(),
        ),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
             /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R 7 0 R] >>"
                .into(),
        ),
        (4, stream("BT /F1 12 Tf 72 500 Td (Secret name here) Tj ET")),
        (5, widths()),
        (
            6,
            format!("<< /Type /Annot {annotation} /Contents (its note) >>"),
        ),
        (
            7,
            "<< /Type /Annot /Subtype /Popup /Parent 6 0 R /Rect [70 490 300 600] >>".into(),
        ),
    ])
}

#[test]
fn a_comment_or_a_field_goes_when_it_lies_under_a_mark_not_when_it_is_touched() {
    // The mark is over "Secret": x 72 to 108, y 498 to 514.
    let kept_and_gone = [
        // On the line below, reaching into the mark by a third of its height.
        ("/Subtype /Highlight /Rect [70 484 300 503.3] /QuadPoints [70 503.3 300 503.3 70 484 300 484]", None),
        // The box round its two lines is over the mark, the lines are not.
        ("/Subtype /Highlight /Rect [70 484 300 530] /QuadPoints [70 530 300 530 70 516 300 516 70 497 300 497 70 484 300 484]", None),
        // Over the whole line: the word is in what it marks.
        ("/Subtype /Highlight /Rect [70 496 300 514] /QuadPoints [70 514 300 514 70 496 300 496]", Some((1, 0))),
        ("/Subtype /Widget /FT /Tx /T (rate) /V (5) /Rect [107 498 140 514]", None),
        ("/Subtype /Widget /FT /Tx /T (rate) /V (5) /Rect [80 490 140 520]", Some((0, 1))),
        // A ring and a box drawn round a table, and a line under the word.
        ("/Subtype /Square /Rect [20 300 500 700]", None),
        ("/Subtype /Circle /Rect [20 300 500 700]", None),
        ("/Subtype /Square /IC [1 1 0] /Rect [20 300 500 700]", Some((1, 0))),
        ("/Subtype /Line /L [60 495 300 400] /Rect [60 400 300 600]", None),
        ("/Subtype /Line /L [60 490 120 520] /Rect [60 400 300 600]", Some((1, 0))),
        ("/Subtype /Ink /InkList [[20 300 20 700 500 700]] /Rect [20 300 500 700]", None),
        ("/Subtype /Ink /InkList [[20 300 20 700] [60 505 120 505]] /Rect [20 300 500 700]", Some((1, 0))),
        ("/Subtype /FreeText /Rect [60 480 300 520]", Some((1, 0))),
    ];
    for (annotation, gone) in kept_and_gone {
        let doc = PdfDocument::open(annotated(annotation), None).unwrap();
        let (bytes, report) = doc
            .redacted(&[mark(72.0, 278.0, 36.0, 16.0)], None)
            .unwrap();
        assert_eq!(report.glyphs, 6, "{annotation}");
        assert_eq!(
            (report.comments, report.fields),
            gone.unwrap_or((0, 0)),
            "{annotation}"
        );
        let all = readable(&bytes);
        assert_eq!(all.contains("its note"), gone.is_none(), "{annotation}");
        // Its popup stays with it and goes with it.
        assert_eq!(all.contains("/Popup"), gone.is_none(), "{annotation}");
    }
}

/// A page that draws `content`, and what the page draws after a redaction of
/// the box 100 to 150 across and 700 to 712 up.
fn drawn_after(content: &str) -> String {
    let file = file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>".into(),
        ),
        (4, stream(content)),
    ]);
    let doc = PdfDocument::open(file, None).unwrap();
    let (bytes, _) = doc
        .redacted(&[mark(100.0, 80.0, 50.0, 12.0)], None)
        .unwrap();
    let after = PdfDocument::open(bytes, None).unwrap();
    let content = page_content(&after);
    let text = String::from_utf8_lossy(&content).into_owned();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A word taken out of a dark heading took the cell's colour with it, and the
/// white word beside it stood white on white (2027-01-01).
#[test]
fn a_plain_shape_that_reaches_out_from_under_a_mark_stays_or_is_cut_off_at_it() {
    let pill = "70 698 m 154 698 l 157 698 160 701 160 704 c 160 708 l 160 711 157 714 154 714 c \
                70 714 l 67 714 64 711 64 708 c 64 704 l 64 701 67 698 70 698 c f";
    let heading = "60 695 95 25 re f";
    let turned = "q 0 1 -1 0 200 0 cm 695 45 25 95 re f Q";
    let border = "90 699 70 14 re";
    for (what, drawn, left) in [
        ("a cell's colour round the mark", heading, heading),
        ("the same, its page turned", turned, turned),
        ("a button with round ends", pill, pill),
        (
            "a rule past both its ends",
            "90 701 m 155 701 l S",
            "90 701 m 155 701 l S",
        ),
        (
            "a bar that ends under the mark",
            "60 701 80 10 re f*",
            "100 711 m 60 711 l 60 701 l 100 701 l h f*",
        ),
        (
            "a bar that ends there, its page turned",
            "q 0 1 -1 0 200 0 cm 701 60 10 80 re f Q",
            "q 0 1 -1 0 200 0 cm 711 100 m 711 140 l 701 140 l 701 100 l h f Q",
        ),
        (
            "a rule under the last word",
            "60 701 m 150 701 l S",
            "60 701 m 100 701 l S",
        ),
        (
            "a border that ends under the mark",
            "60 701 80 10 re s",
            "100 711 m 60 711 l 60 701 l 100 701 l S",
        ),
        (
            "a border round it",
            &format!("{border} S"),
            &format!("{border} S"),
        ),
        (
            "three cells in one path, the middle one under the mark",
            "60 700 30 10 re 101 701 48 10 re 160 700 30 10 re f",
            "60 700 30 10 re 160 700 30 10 re f",
        ),
        ("a shape under the mark", "101 701 48 10 re f", ""),
        ("writing", "90 702 m 110 711 l 120 703 l 140 710 l S", ""),
        (
            "two letters drawn as one path, one under the mark",
            "60 701 m 75 701 l 75 704 l 64 704 l 64 711 l 60 711 l h \
             105 701 m 120 701 l 120 704 l 109 704 l 109 711 l 105 711 l h f",
            "60 701 m 75 701 l 75 704 l 64 704 l 64 711 l 60 711 l h f",
        ),
    ] {
        assert_eq!(drawn_after(drawn), left, "{what}");
    }
    // A button whose end is hidden is cut, its other end still round.
    let after = drawn_after(
        "70 701 m 134 701 l 137 701 140 703 140 706 c 140 709 137 711 134 711 c \
         70 711 l 67 711 64 709 64 706 c 64 703 67 701 70 701 c f",
    );
    let numbers: Vec<f32> = after.split(' ').filter_map(|n| n.parse().ok()).collect();
    let points: Vec<[f32; 2]> = numbers.as_chunks::<2>().0.to_vec();
    assert!(points.len() > 15, "{after}");
    assert!(
        points.iter().all(|p| p[0] <= 100.0 && p[0] >= 63.9),
        "{after}"
    );
}

/// The inside of a frame with notched corners went with the word in it, and
/// the frame was filled over the words round it; an arrow or a ribbon behind a
/// word went with it, and the white words beside it stood white on white (the
/// judge of row L68, 2027-01-01).
#[test]
fn a_frame_or_an_arrow_behind_a_word_looks_as_it_did_all_round_the_mark() {
    let notched = "90 694 m 90 718 l 94 718 l 94 722 l 180 722 l 180 690 l 94 690 l 94 694 l h";
    let same = |drawn: &str| (drawn.to_string(), drawn.to_string());
    let goes = |drawn: &str| (drawn.to_string(), String::new());
    for (what, (drawn, left)) in [
        ("a frame with notched corners", same(&format!("80 680 110 52 re {notched} f*"))),
        (
            "the same, its hole turned the other way",
            same(&format!("80 680 m 190 680 l 190 732 l 80 732 l h {notched} f")),
        ),
        (
            "a ribbon",
            same("60 696 m 200 696 l 190 706 l 200 716 l 60 716 l 70 706 l h f"),
        ),
        (
            "a line of a chart that only passes",
            same("90 690 m 160 720 l 200 690 l S"),
        ),
        (
            "an edge that turns under the mark goes straight there",
            (
                "90 698 m 110 698 l 110 704 l 140 704 l 140 698 l 170 698 l 170 716 l 90 716 l h f"
                    .into(),
                "90 698 m 110 698 l 110 700 l 140 700 l 140 698 l 170 698 l 170 716 l 90 716 l h f"
                    .into(),
            ),
        ),
        (
            "a line of a chart that turns under it is open there",
            (
                "50 690 m 120 706 l 190 690 l 240 720 l S".into(),
                "50 690 m 100 701.4286 l 146.25 700 m 190 690 l 240 720 l S".into(),
            ),
        ),
        ("writing with a hole in it", goes("102 698 m 106 698 l 106 702 l 114 702 l 114 698 l 118 698 l 110 713 l h 108 704 m 112 704 l 110 708 l h f")),
        (
            "a letter whose hole is hardly under the mark",
            goes("96 690 m 112 690 l 112 712 l 104 706 l 96 712 l h 99 692 m 99 701 l 106 701 l 103 696 l h f*"),
        ),
        (
            "a letter cut out of a plate",
            (
                "60 690 120 32 re 110 702 m 118 702 l 114 711 l 114 704 l h f*".into(),
                "60 690 120 32 re f*".into(),
            ),
        ),
    ] {
        assert_eq!(drawn_after(&drawn), left, "{what}");
    }
}

/// Three pages with one list of two pictures, each picture of one grey. Page
/// one draws the first, page two the second, and page three the first in a
/// form that leaves it to the page's list, when `again`.
fn shared_list(again: bool) -> Vec<u8> {
    let picture = |grey: &str| {
        format!(
            "<< /Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceGray \
             /BitsPerComponent 8 /Length 100 >>\nstream\n{}\nendstream",
            grey.repeat(100)
        )
    };
    let page = |content: usize| {
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources 9 0 R \
             /Contents {content} 0 R >>"
        )
    };
    file_of(&[
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (
            2,
            "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".into(),
        ),
        (3, page(6)),
        (4, page(7)),
        (5, page(8)),
        (6, stream("q 100 0 0 100 300 400 cm /A Do Q")),
        (7, stream("q 100 0 0 100 300 400 cm /B Do Q")),
        (8, stream(if again { "/F Do" } else { "0 0 9 9 re f" })),
        (9, "<< /XObject 10 0 R >>".into()),
        (10, "<< /A 11 0 R /B 12 0 R /F 13 0 R >>".into()),
        (11, picture("a")),
        (12, picture("b")),
        (
            13,
            stream("q 50 0 0 50 300 400 cm /A Do Q").replace(
                "<< /Length",
                "<< /Type /XObject /Subtype /Form /BBox [0 0 612 792] /Length",
            ),
        ),
    ])
}

/// The picture of the redacted page stayed in the file whole, as the other
/// pages named it in their list (2027-01-01).
#[test]
fn a_picture_that_other_pages_only_name_does_not_stay() {
    let marks = [mark(300.0, 292.0, 50.0, 100.0)];
    for (again, whole) in [(false, false), (true, true)] {
        let doc = PdfDocument::open(shared_list(again), None).unwrap();
        let (bytes, report) = doc.redacted(&marks, None).unwrap();
        assert_eq!(report.images, 1, "{report:?}");
        let all = readable(&bytes);
        assert_eq!(
            all.contains(&"a".repeat(100)),
            whole,
            "drawn again on page three: {again}"
        );
        assert!(all.contains(&"b".repeat(100)), "the picture of page two");
    }
}
