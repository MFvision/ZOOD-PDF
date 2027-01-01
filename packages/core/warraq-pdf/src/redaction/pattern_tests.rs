//! Redaction of what is painted with a pattern: a picture used as the colour
//! of a shape, as a browser prints a picture with round corners and a page's
//! background. The black box covered it and the whole picture stayed in the
//! file (bug L91, 2027-01-01).
use super::*;
use crate::hidden::tests::file_of;

/// Ten rows of ten points; the fifth row from the top is the one redacted.
const ROWS: &str = "AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDDDDDDDDSECRETWORDFFFFFFFFFFGGGGGGGGGGHHHHHHHHHHIIIIIIIIIIJJJJJJJJJJ";

fn stream(dict: &str, body: &str) -> String {
    format!(
        "<< {dict} /Length {} >>\nstream\n{body}\nendstream",
        body.len()
    )
}

fn picture() -> String {
    stream(
        "/Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceGray /BitsPerComponent 8",
        ROWS,
    )
}

/// A pattern whose cell is `side` points square, its first one with its
/// corner at `at`, drawing `cell`.
fn pattern(at: (f32, f32), side: f32, cell: &str) -> String {
    stream(
        &format!(
            "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 {side} {side}] \
             /XStep {side} /YStep {side} /Matrix [1 0 0 1 {} {}] \
             /Resources << /XObject << /Im1 6 0 R >> /Pattern << /P2 8 0 R >> >>",
            at.0, at.1
        ),
        cell,
    )
}

const PICTURE_300: &str = "300 0 0 300 0 0 cm /Im1 Do";

/// Two pages that share their resources, as many programs write them: the
/// first draws `content`, the second a line of its own.
fn page(content: &str, pattern: String, more: &[(u32, String)]) -> Vec<u8> {
    let mut objects = vec![
        (1, "<< /Type /Catalog /Pages 2 0 R >>".into()),
        (
            2,
            "<< /Type /Pages /Kids [3 0 R 9 0 R] /Count 2 /MediaBox [0 0 612 792] \
             /Resources << /XObject << /Im1 6 0 R /Fm1 7 0 R >> /Pattern << /P1 5 0 R >> \
             /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>"
                .into(),
        ),
        (
            3,
            "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>".to_string(),
        ),
        (4, stream("", content)),
        (5, pattern),
        (6, picture()),
        (
            9,
            "<< /Type /Page /Parent 2 0 R /Contents 10 0 R >>".to_string(),
        ),
        (10, stream("", "0 0 1 RG 10 10 m 100 10 l S")),
    ];
    objects.extend(more.iter().cloned());
    file_of(&objects)
}

/// The mark over the whole fifth row of a picture 300 points high whose top is
/// `top` points from the top of the page, but for half a point. So large a point
/// stays where more than that of it is seen beside the mark.
fn row_mark(x: f32, top: f32, width: f32) -> RedactMark {
    RedactMark {
        page: 0,
        rect: [x, top + 120.5, width, 29.0],
    }
}

/// Every stream of a saved file, unpacked, one after the other.
fn streams(bytes: &[u8]) -> String {
    let doc = PdfDocument::open(bytes.to_vec(), None).unwrap();
    let mut out = Vec::new();
    for object in doc.doc.objects.values() {
        if let Object::Stream(s) = object {
            out.extend(
                s.decompressed_content()
                    .unwrap_or_else(|_| s.content.clone()),
            );
            out.push(b'\n');
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn redact(bytes: Vec<u8>, marks: &[RedactMark]) -> (String, RedactReport) {
    let doc = PdfDocument::open(bytes, None).unwrap();
    let (saved, report) = doc.redacted(marks, Some([0.0; 3])).unwrap();
    (streams(&saved), report)
}

#[track_caller]
fn word_gone_picture_kept(left: &str) {
    for part in ["SEC", "RET", "WOR"] {
        assert!(!left.contains(part), "{part} is still in the file");
    }
    for row in ["AAAAAAAAAA", "DDDDDDDDDD", "FFFFFFFFFF", "JJJJJJJJJJ"] {
        assert!(left.contains(row), "{row}, clear of the mark, is gone");
    }
}

#[test]
fn a_picture_painted_as_a_colour_is_blanked_under_the_mark() {
    for paint in [
        // Filled, as Chrome prints a picture with square corners and a background.
        "/Pattern cs /P1 scn 100 400 300 300 re f",
        // Round corners, inside a clip.
        "q 90 390 320 320 re W n /Pattern cs /P1 scn 130 400 m 370 400 l 400 400 400 400 400 430 c \
         400 670 l 400 700 400 700 370 700 c 130 700 l 100 700 100 700 100 670 c 100 430 l \
         100 400 100 400 130 400 c h f Q",
        // The colour chosen before the state is kept, and painted after.
        "/Pattern cs /P1 scn q 1 0 0 1 0 0 cm 100 400 300 300 re f* Q",
        // As the colour of a thick line, and of the letters of a word.
        "/Pattern CS /P1 SCN 300 w 100 550 m 400 550 l S",
        "/Pattern cs /P1 scn BT /F1 400 Tf 90 420 Td (HH) Tj ET",
        // In two parts of one picture, one of them clear of the mark.
        "/Pattern cs /P1 scn 100 400 300 200 re f 0 g 10 10 5 5 re f /Pattern cs /P1 scn 100 600 300 100 re f",
    ] {
        let file = page(paint, pattern((100.0, 400.0), 300.0, PICTURE_300), &[]);
        assert!(streams(&file).contains("SECRETWORD"));
        let (left, report) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
        word_gone_picture_kept(&left);
        assert_eq!(report.images, 1, "{paint}");
        assert_eq!(report.images_removed, 0, "{paint}");
    }
}

#[test]
fn a_mark_beside_what_a_pattern_paints_takes_nothing_of_it() {
    // The cell's fifth row is not painted here: only its foot is.
    let file = page(
        "/Pattern cs /P1 scn 100 400 300 100 re f",
        pattern((100.0, 400.0), 300.0, PICTURE_300),
        &[],
    );
    let (left, report) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
    assert!(left.contains("SECRETWORD"));
    assert_eq!(report.images, 0);
}

#[test]
fn a_background_shown_whole_elsewhere_keeps_its_pattern() {
    // Thirty points square, over the whole page, or a card with cut corners:
    // what the mark covers stands beside it for all to see, and holes in the
    // pattern would be holes all over the page.
    for paint in [
        "/Pattern cs /P1 scn 0 0 612 792 re f",
        "q 100 100 400 600 re W n /Pattern cs /P1 scn 0 0 612 792 re f Q",
        "/Pattern cs /P1 scn 130 100 m 470 100 l 500 130 l 500 670 l 470 700 l 130 700 l 100 670 l 100 130 l f",
    ] {
        let file = page(
            paint,
            pattern((0.0, 0.0), 30.0, "30 0 0 30 0 0 cm /Im1 Do"),
            &[],
        );
        let (left, report) = redact(
            file,
            &[RedactMark {
                page: 0,
                rect: [200.0, 300.0, 120.0, 14.0],
            }],
        );
        assert!(left.contains(ROWS), "{paint}");
        assert!(left.contains("/P1 scn"), "{paint}");
        assert_eq!((report.images, report.images_removed), (0, 0), "{paint}");
    }
}

#[test]
fn a_repeated_picture_never_shown_whole_is_blanked_in_every_place() {
    // A strip one row high: no cell of it is seen whole, so what the mark
    // covers is not known to be seen elsewhere.
    let file = page(
        "/Pattern cs /P1 scn 0 550 612 28 re f",
        pattern((0.0, 400.0), 300.0, PICTURE_300),
        &[],
    );
    let (left, report) = redact(file, &[row_mark(0.0, 92.0, 290.0)]);
    word_gone_picture_kept(&left);
    assert_eq!(report.images, 1);
}

#[test]
fn a_pattern_is_looked_at_in_a_form_in_a_pattern_and_for_its_words() {
    let form = |body: &str| {
        (
            7,
            stream(
                "/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Matrix [1 0 0 1 100 0] \
                 /Resources << /Pattern << /P1 5 0 R >> >>",
                body,
            ),
        )
    };
    // In a form the pattern stands where the form does.
    let file = page(
        "/Fm1 Do",
        pattern((0.0, 400.0), 300.0, PICTURE_300),
        &[form("/Pattern cs /P1 scn 0 400 300 300 re f")],
    );
    word_gone_picture_kept(&redact(file, &[row_mark(110.0, 92.0, 285.0)]).0);

    // A cell painted with another pattern.
    let file = page(
        "/Pattern cs /P1 scn 100 400 300 300 re f",
        pattern(
            (100.0, 400.0),
            300.0,
            "/Pattern cs /P2 scn 0 0 300 300 re f",
        ),
        &[(8, pattern((0.0, 0.0), 300.0, PICTURE_300))],
    );
    word_gone_picture_kept(&redact(file, &[row_mark(110.0, 92.0, 285.0)]).0);

    // Words in the cell.
    let words = pattern(
        (100.0, 400.0),
        300.0,
        "BT /F1 20 Tf 20 160 Td (Nadia) Tj 0 -100 Td (Kept) Tj ET",
    )
    .replace(
        "/Resources <<",
        "/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>",
    );
    let file = page("/Pattern cs /P1 scn 100 400 300 300 re f", words, &[]);
    let (left, report) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
    assert!(!left.contains("Nadia"), "{left}");
    assert!(left.contains("Kept"));
    assert_eq!(report.glyphs, 5);
}

#[test]
fn a_picture_listed_by_a_page_that_does_not_draw_it_is_not_kept_by_it() {
    // Both pages name their pictures in one list. The second never draws
    // this one, and its list kept the whole of it in the file.
    let file = page(
        "q 300 0 0 300 100 400 cm /Im1 Do Q",
        pattern((0.0, 0.0), 30.0, ""),
        &[],
    );
    word_gone_picture_kept(&redact(file, &[row_mark(110.0, 92.0, 285.0)]).0);
}

#[test]
fn what_an_unread_form_drew_is_not_kept_by_a_list() {
    // The form cannot be unpacked, so it goes whole from under the mark. The
    // picture it names is in the list of both pages too, and the second page
    // draws nothing of it.
    let form = stream(
        "/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Filter /DCTDecode \
         /Resources << /XObject << /Im1 6 0 R >> /ExtGState << /G << /SMask << /G 11 0 R >> >> >> >>",
        "q 300 0 0 300 100 400 cm /Im1 Do Q",
    );
    let mask = stream(
        "/Type /XObject /Subtype /Form /BBox [0 0 612 792]",
        "MASKWORD",
    );
    let file = page(
        "/Fm1 Do",
        pattern((0.0, 0.0), 30.0, ""),
        &[(7, form), (11, mask)],
    );
    let (left, report) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
    assert_eq!(report.images_removed, 1);
    for word in ["SECRETWORD", "AAAAAAAAAA", "MASKWORD"] {
        assert!(!left.contains(word), "{word}");
    }
}

#[test]
fn a_shape_all_under_the_mark_takes_what_it_showed_along() {
    // Painted once under the mark and once clear of it, where only the
    // pattern's top rows show: the row that only the first showed goes.
    let small = "/Pattern cs /P1 scn 120 560 50 10 re f";
    for (paint, kept) in [
        (small.to_string(), false),
        (format!("{small} 100 640 300 60 re f"), true),
    ] {
        let file = page(&paint, pattern((100.0, 400.0), 300.0, PICTURE_300), &[]);
        let (left, report) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
        assert!(!left.contains("SECRETWORD"), "{paint}");
        assert!(!left.contains("120 560 50 10 re"), "{paint}");
        assert_eq!(left.contains("AAAAAAAAAA"), kept, "{paint}");
        assert_eq!(report.paths, 1);
    }
}

#[test]
fn a_repeat_that_may_not_be_shown_does_not_keep_the_pattern() {
    // Whole and clear of the mark, but in a layer that may be hidden, or
    // through a soft mask.
    for paint in [
        "/Pattern cs /P1 scn /OC /L BDC 100 100 300 600 re f EMC",
        "/GS gs /Pattern cs /P1 scn 100 100 300 600 re f",
    ] {
        let paint = paint.replace("/GS gs", "/Fm1 Do /GS gs");
        let form = stream(
            "/Type /XObject /Subtype /Form /BBox [0 0 1 1]",
            "0 0 1 1 re n",
        );
        let file = page(
            &paint,
            pattern((100.0, 400.0), 300.0, PICTURE_300),
            &[(7, form)],
        );
        let file = String::from_utf8(file).unwrap();
        // Not one byte longer: the file's index still holds.
        let (from, to) = (
            "/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>",
            "/ExtGState << /GS << /SMask << /S /Alpha /G 7 0 R >> >> >>",
        );
        let to = format!("{to:<width$}", width = from.len());
        let file = file.replace(from, &to).into_bytes();
        word_gone_picture_kept(&redact(file, &[row_mark(110.0, 92.0, 285.0)]).0);
    }
}

#[test]
fn a_pattern_that_cannot_be_read_paints_nothing_and_ends() {
    let good = pattern((100.0, 400.0), 300.0, PICTURE_300);
    let one = |from: &str, to: &str| good.replace(from, to);
    for bad in [
        one("/XStep 300", "/XStep 0"),
        one("/YStep 300", "/YStep 0.00001"),
        one("/XStep 300", "/XStep -300"),
        one("/Matrix [1 0 0 1 100 400]", "/Matrix [0 0 0 0 0 0]"),
        one("/BBox [0 0 300 300]", "/BBox [0 0]"),
        one(
            "/BBox [0 0 300 300]",
            "/BBox [-99999999999 -99999999999 99999999999 99999999999]",
        ),
        one("/Length", "/Filter /DCTDecode /Length"),
        // A pattern that paints with itself.
        pattern(
            (100.0, 400.0),
            300.0,
            "300 0 0 300 0 0 cm /Im1 Do /Pattern cs /P2 scn 0 0 1 1 re f",
        )
        .replace("/P2 8 0 R", "/P2 5 0 R"),
    ] {
        let file = page("/Pattern cs /P1 scn 100 400 300 300 re f", bad.clone(), &[]);
        let (left, _) = redact(file, &[row_mark(110.0, 92.0, 285.0)]);
        assert!(!left.contains("SECRETWORD"), "{bad}");
    }
}
