//! Ways a word could stay in the file under the black box: what is shared
//! between two things that are drawn, and what stands beside the word and says
//! it again. Each case is a page with "Secret" under the mark and "Kept" clear
//! of it (2027-01-01, after L126).
use super::*;
use crate::hidden::tests::{file_of, readable};

fn stream(dict: &str, body: &str) -> String {
    format!(
        "<< {dict} /Length {} >>\nstream\n{body}\nendstream",
        body.len()
    )
}

fn form(rest: &str, body: &str) -> String {
    stream(
        &format!("/Type /XObject /Subtype /Form /BBox [0 0 612 792] {rest}"),
        body,
    )
}

const FONTS: &str = "/Font << /F1 5 0 R >>";

/// A page of `content`, its `resources` beside the font, and `more` objects
/// from number 6 on. `page` and `catalog` are added to those dictionaries.
fn file(
    content: &str,
    resources: &str,
    (page, catalog): (&str, &str),
    more: &[(u32, String)],
) -> Vec<u8> {
    let widths = vec!["500"; 95].join(" ");
    let mut objects = vec![
        (1, format!("<< /Type /Catalog /Pages 2 0 R {catalog} >>")),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into()),
        (
            3,
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
                 /Resources << {FONTS} {resources} >> {page} >>"
            ),
        ),
        (4, stream("", content)),
        (
            5,
            format!(
                "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 \
                 /LastChar 126 /Widths [{widths}] >>"
            ),
        ),
    ];
    objects.extend(more.iter().cloned());
    file_of(&objects)
}

/// "Secret" is set at 60, 698 in letters of 20 points, each 10 wide.
const WORD: &str = "BT /F1 20 Tf 60 698 Td (Secret) Tj ET";
const KEPT: &str = "BT /F1 20 Tf 60 498 Td (Kept) Tj ET";

fn redacted(bytes: Vec<u8>) -> (Vec<u8>, RedactReport) {
    let marks = [RedactMark {
        page: 0,
        rect: [56.0, 792.0 - 720.0, 68.0, 30.0],
    }];
    let doc = PdfDocument::open(bytes, None).unwrap();
    doc.redacted(&marks, None).unwrap()
}

fn left_of(bytes: Vec<u8>) -> String {
    readable(&redacted(bytes).0)
}

#[track_caller]
fn gone(bytes: Vec<u8>) {
    let left = left_of(bytes);
    assert!(!left.contains("Secret"), "{left}");
    assert!(left.contains("Kept"), "{left}");
}

#[test]
fn what_a_named_list_says_of_the_word_goes() {
    let said = format!("/Span /MC0 BDC {WORD} EMC {KEPT}");
    gone(file(
        &said,
        "/Properties << /MC0 << /ActualText (Secret) >> >>",
        ("", ""),
        &[],
    ));
}

#[test]
fn what_a_named_list_apart_says_of_the_word_goes() {
    let said = format!("/Span /MC0 BDC {WORD} EMC {KEPT}");
    gone(file(
        &said,
        "/Properties << /MC0 6 0 R >>",
        ("", ""),
        &[(6, "<< /ActualText (Secret) >>".into())],
    ));
}

#[test]
fn what_is_said_of_a_box_shown_through_the_word_goes() {
    gone(file(
        &format!(
            "/Span << /ActualText (Secret) >> BDC q /GM gs 0 g 0 600 612 192 re f Q EMC {KEPT}"
        ),
        "/ExtGState << /GM 6 0 R >>",
        ("", ""),
        &[
            (6, "<< /SMask << /S /Alpha /G 7 0 R >> >>".into()),
            (
                7,
                form(
                    &format!("/Resources << {FONTS} >>"),
                    "BT /F1 20 Tf 60 698 Td (Hidden) Tj ET",
                ),
            ),
        ],
    ));
}

#[test]
fn what_is_said_of_a_box_painted_with_the_word_goes() {
    gone(file(
        &format!("/Span << /ActualText (Secret) >> BDC q /Pattern cs /PT scn 0 600 612 192 re f Q EMC {KEPT}"),
        "/Pattern << /PT 6 0 R >>",
        ("", ""),
        &[(
            6,
            stream(
                &format!("/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 612 792] /XStep 612 /YStep 792 /Resources << {FONTS} >>"),
                "BT /F1 20 Tf 60 698 Td (Hidden) Tj ET",
            ),
        )],
    ));
}

#[test]
fn what_is_said_of_a_picture_in_the_content_goes() {
    gone(file(
        &format!("/Span << /ActualText (Secret) >> BDC q 60 0 0 20 60 696 cm BI /W 1 /H 1 /CS /G /BPC 8 ID z EI Q EMC {KEPT}"),
        "",
        ("", ""),
        &[],
    ));
}

#[test]
fn what_is_said_of_a_word_drawn_as_shapes_goes() {
    gone(file(
        &format!(
            "/Span << /ActualText (Secret) >> BDC 0 g 60 698 m 120 698 l 90 712 l h f EMC {KEPT}"
        ),
        "",
        ("", ""),
        &[],
    ));
}

/// The settings of the text that hold when a form is drawn hold in it.
#[test]
fn a_form_that_takes_its_font_or_its_spacing_from_the_page_is_cut() {
    let mut left = vec![];
    // Each sets the word so that it ends where its mark does.
    for (before, within) in [
        ("BT /F1 20 Tf ET", "BT 60 698 Td (Secret) Tj ET"),
        ("50 Tz", "BT /F1 40 Tf 60 698 Td (Secret) Tj ET"),
        ("5 Tc", "BT /F1 10 Tf 60 698 Td (Secret) Tj ET"),
        ("600 Ts", "BT /F1 20 Tf 60 98 Td (Secret) Tj ET"),
        ("-600 TL", "BT /F1 20 Tf 60 98 Td (Secret) ' ET"),
    ] {
        let bytes = file(
            &format!("q {before} /Fm Do Q {KEPT}"),
            "/XObject << /Fm 6 0 R >>",
            ("", ""),
            &[(6, form(&format!("/Resources << {FONTS} >>"), within))],
        );
        let report = redacted(bytes).1;
        if (report.glyphs, report.runs) != (6, 0) {
            left.push((before, report.glyphs, report.runs));
        }
    }
    assert!(left.is_empty(), "{left:?}");
}

#[test]
fn a_form_whose_kind_is_kept_apart_is_cut() {
    let plain = form(&format!("/Resources << {FONTS} >>"), WORD);
    gone(file(
        &format!("/Fm Do {KEPT}"),
        "/XObject << /Fm 6 0 R >>",
        ("", ""),
        &[
            (6, plain.replace("/Subtype /Form", "/Subtype 7 0 R")),
            (7, "/Form".into()),
        ],
    ));
}

#[test]
fn a_form_whose_place_is_kept_apart_is_cut() {
    gone(file(
        &format!("/Fm Do {KEPT}"),
        "/XObject << /Fm 6 0 R >>",
        ("", ""),
        &[
            (
                6,
                form(
                    &format!("/Matrix [1 0 0 1 0 7 0 R] /Resources << {FONTS} >>"),
                    "BT /F1 20 Tf 60 98 Td (Secret) Tj ET",
                ),
            ),
            (7, "600".into()),
        ],
    ));
}

/// A mask with no list of its own draws by the names of whatever sets it. Here
/// the page still sets it, and might draw by the form's names for all the file
/// tells, so what is asked is that the word is not drawn.
#[test]
fn a_mask_that_draws_by_others_names_is_looked_at_for_each() {
    let (_, report) = redacted(file(
        &format!("/GM gs 0 g 0 600 612 192 re f /Fm Do {KEPT}"),
        "/ExtGState << /GM 6 0 R >> /XObject << /Fx 8 0 R /Fm 9 0 R >>",
        ("", ""),
        &[
            (6, "<< /SMask << /S /Alpha /G 7 0 R >> >>".into()),
            (7, form("", "/Fx Do")),
            (8, form("", "0 0 1 1 re f")),
            (
                9,
                form(
                    "/Resources << /ExtGState << /GM 6 0 R >> /XObject << /Fx 10 0 R >> >>",
                    "/GM gs 0 g 0 600 612 192 re f",
                ),
            ),
            (10, form(&format!("/Resources << {FONTS} >>"), WORD)),
        ],
    ));
    assert_eq!(report.glyphs, 6, "{report:?}");
}

/// A form with no list of its own draws by the page's names, and the page's
/// list still had the word it drew.
#[test]
fn a_form_that_draws_by_the_pages_names_leaves_none_of_it() {
    gone(file(
        &format!("/Fm Do {KEPT}"),
        "/XObject << /Fm 6 0 R /Fx 7 0 R >>",
        ("", ""),
        &[
            (6, form("", "/Fx Do")),
            (7, form(&format!("/Resources << {FONTS} >>"), WORD)),
        ],
    ));
}

const TREE: &str = "/MarkInfo << /Marked true >> /StructTreeRoot 20 0 R";

#[test]
fn what_the_structure_says_of_the_word_goes() {
    let content = format!("/P << /MCID 0 >> BDC {WORD} EMC /P << /MCID 1 >> BDC {KEPT} EMC");
    // Each element an object of its own, and then within the one above it.
    gone(file(
        &content,
        "",
        ("", TREE),
        &[
            (20, "<< /Type /StructTreeRoot /K 21 0 R >>".into()),
            (
                21,
                "<< /S /P /P 20 0 R /Pg 3 0 R /ActualText (Secret) /K 0 >>".into(),
            ),
        ],
    ));
}

#[test]
fn what_a_structure_written_in_one_piece_says_of_the_word_goes() {
    let content = format!("/P << /MCID 0 >> BDC {WORD} EMC /P << /MCID 1 >> BDC {KEPT} EMC");
    gone(file(
        &content,
        "",
        ("", TREE),
        &[
            (20, "<< /Type /StructTreeRoot /K 21 0 R >>".into()),
            (
                21,
                "<< /S /Document /P 20 0 R /K [<< /S /P /P 21 0 R /Pg 3 0 R /ActualText (Secret) /K 0 >>] >>".into(),
            ),
        ],
    ));
}

#[test]
fn what_else_the_structure_says_of_the_word_goes() {
    for said in [
        "/ID (Secret)",
        "/A << /O /UserProperties /P [<< /N (n) /V (Secret) >>] >>",
        "/A [<< /O /Table /Summary (Secret) /RowSpan 2 >> 0]",
        "/A 23 0 R",
    ] {
        let left = left_of(file(
            &format!("/P << /MCID 0 >> BDC {WORD} EMC /P << /MCID 1 >> BDC {KEPT} EMC"),
            "",
            ("", TREE),
            &[
                (
                    20,
                    "<< /Type /StructTreeRoot /K [21 0 R 22 0 R] \
                     /IDTree << /Kids [<< /Limits [(Secret) (other)] /Names [(Secret) 21 0 R (other) 22 0 R] >>] >> >>"
                        .into(),
                ),
                (21, format!("<< /S /TH /P 20 0 R /Pg 3 0 R {said} /K 0 >>")),
                (
                    22,
                    "<< /S /TD /P 20 0 R /Pg 3 0 R /ID (other) /A << /O /Table /Headers [(Secret)] >> /K 1 >>".into(),
                ),
                (23, "<< /O /Table /Summary (Secret) >>".into()),
            ],
        ));
        assert_eq!(left.matches("Secret").count(), 0, "{said}: {left}");
        assert!(left.contains("/ID(other)"), "{said}: {left}");
        assert_eq!(left.contains("/RowSpan 2"), said.contains("RowSpan"));
    }
}

/// Not under the mark, but of the page, as its thumbnail is: nothing shows it.
#[test]
fn what_the_page_keeps_and_does_not_show_goes() {
    for (resources, page) in [
        ("/XObject << /Fm 6 0 R >>", ""),
        ("/Pattern << /PT 7 0 R >>", ""),
        ("", "/Metadata 8 0 R"),
        ("", "/AA << /O << /S /JavaScript /JS (Secret) >> >>"),
    ] {
        gone(file(
            KEPT,
            resources,
            (page, ""),
            &[
                (6, form(&format!("/Resources << {FONTS} >>"), WORD)),
                (
                    7,
                    stream(
                        &format!("/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << {FONTS} >>"),
                        WORD,
                    ),
                ),
                (8, stream("/Type /Metadata /Subtype /XML", "<x>Secret</x>")),
            ],
        ));
    }
}

/// A form that nothing but another form draws, by the page's names, stays.
#[test]
fn a_form_drawn_by_another_ones_names_is_kept() {
    let left = left_of(file(
        "/Fm Do",
        "/XObject << /Fm 6 0 R /Fx 7 0 R >>",
        ("", ""),
        &[
            (6, form("", "/Fx Do")),
            (7, form(&format!("/Resources << {FONTS} >>"), KEPT)),
        ],
    ));
    assert!(left.contains("Kept"), "{left}");
}

#[test]
fn what_the_structure_says_of_a_comment_or_a_field_goes_with_it() {
    gone(file(
        KEPT,
        "",
        ("/Annots [6 0 R]", TREE),
        &[
            (
                6,
                "<< /Type /Annot /Subtype /Link /Rect [60 692 120 716] >>".into(),
            ),
            (20, "<< /Type /StructTreeRoot /K 21 0 R >>".into()),
            (
                21,
                "<< /S /Link /P 20 0 R /Pg 3 0 R /Alt (Secret) /K << /Type /OBJR /Obj 6 0 R >> >>"
                    .into(),
            ),
        ],
    ));
}

/// A form can keep what was filled in twice: in its fields, and in the data of
/// an XFA form beside them.
#[test]
fn what_was_filled_in_goes_from_the_forms_second_copy() {
    gone(file(
        KEPT,
        "",
        (
            "/Annots [6 0 R]",
            "/AcroForm << /Fields [6 0 R] /XFA [(datasets) 7 0 R] >>",
        ),
        &[
            (6, "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Secret) /Rect [60 692 120 716] >>".into()),
            (7, stream("", "<xfa:data><name>Secret</name></xfa:data>")),
        ],
    ));
}

/// The same form on two pages, redacted on both.
#[test]
fn a_form_on_two_pages_goes_when_both_are_redacted() {
    let bytes = file(
        &format!("/Fm Do {KEPT}"),
        "/XObject << /Fm 6 0 R >>",
        ("", ""),
        &[
            (2, "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>".into()),
            (6, form(&format!("/Resources << {FONTS} >>"), WORD)),
            (8, format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << {FONTS} /XObject << /Fm 6 0 R >> >> >>")),
        ],
    );
    let marks = [0, 1].map(|page| RedactMark {
        page,
        rect: [56.0, 72.0, 68.0, 30.0],
    });
    let doc = PdfDocument::open(bytes, None).unwrap();
    let left = readable(&doc.redacted(&marks, None).unwrap().0);
    assert!(!left.contains("Secret"), "{left}");
}

/// The rarer ways a tag says its words again (the judge's second twenty pages,
/// 2027-01-01): how they are spoken, a formula written out in a file beside it,
/// what a class of tags says, and what only the program that wrote it knows.
#[test]
fn what_a_tag_says_in_rarer_ways_goes() {
    for said in [
        "/Phoneme (Secret) /PhoneticAlphabet /ipa",
        "/AF [24 0 R]",
        "/XX_Words (Secret)",
        "/C /about",
        "/C [/mine 0]",
        "/A 26 0 R",
        "/A [<< /O /Layout /Width 9 >> 26 0 R]",
        "/A << /O /HTML-4.01 /title (Secret) /width 9 >>",
        "/A << /O /HTML-4.01 /alt 27 0 R /words [(Secret)] /width 9 >>",
    ] {
        let left = left_of(file(
            &format!("/P << /MCID 0 >> BDC {WORD} EMC /P << /MCID 1 >> BDC {KEPT} EMC"),
            "",
            ("", TREE),
            &[
                (
                    20,
                    "<< /Type /StructTreeRoot /K 21 0 R /ClassMap << /about << /O /Table /Summary (Secret) /RowSpan 2 >> \
                     /mine [<< /O /UserProperties /P [<< /N (n) /V (Secret) >>] >>] /other << /O /Table /Summary (Another) >> >> >>"
                        .into(),
                ),
                (21, "<< /S /Document /P 20 0 R /K [22 0 R 23 0 R] >>".into()),
                (22, format!("<< /S /Formula /P 21 0 R /Pg 3 0 R {said} /K 0 >>")),
                (23, "<< /S /P /P 21 0 R /Pg 3 0 R /C /other /XX_Words (Mine) /K 1 >>".into()),
                (24, "<< /Type /Filespec /F (a.xml) /AFRelationship /Alternative /EF << /F 25 0 R >> >>".into()),
                (25, stream("/Type /EmbeddedFile", "<math>Secret</math>")),
                (26, stream("/O /UserProperties", "Secret")),
                (27, "(Secret)".into()),
            ],
        ));
        // A class that no tag here has is as it was.
        let classes = match said {
            s if s.starts_with("/C /about") => 1,
            s if s.starts_with("/C [") => 1,
            _ => 2,
        };
        assert_eq!(left.matches("Secret").count(), classes, "{said}: {left}");
        for kept in ["Kept", "Another", "(Mine)", "/RowSpan 2"] {
            assert!(left.contains(kept), "{said}: {kept}: {left}");
        }
        assert_eq!(left.contains("idth 9"), said.contains("idth 9"), "{said}");
    }
}

/// And the page: its lists of settings, letters and properties that nothing on
/// it uses, and what it keeps beside them.
#[test]
fn what_the_page_lists_and_does_not_use_goes() {
    let other = form(&format!("/Resources << {FONTS} >>"), WORD);
    let letters = "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] \
                   /Encoding << /Differences [65 /a] >> /FirstChar 65 /LastChar 65 /Widths [9] \
                   /CharProcs << /a 8 0 R >> /Resources << /Font << /F1 5 0 R >> >> >>";
    for (resources, page) in [
        ("/ExtGState << /GS 7 0 R >>", ""),
        (
            "/ExtGState << /GS << /SMask << /S /Alpha /G 6 0 R >> >> >>",
            "",
        ),
        ("/Font << /F1 5 0 R /T3 9 0 R >>", ""),
        ("/Properties << /MC 10 0 R >>", ""),
        ("/Properties << /MC << /ActualText (Secret) >> >>", ""),
        (
            "",
            "/VP [<< /Type /Viewport /BBox [0 0 9 9] /Name (Secret) >> 11 0 R]",
        ),
        ("", "/AF [12 0 R]"),
        ("", "/XX_Words (Secret)"),
        (
            "",
            "/SeparationInfo << /Pages [3 0 R] /DeviceColorant (Secret) >>",
        ),
    ] {
        let left = left_of(file(
            KEPT,
            resources,
            (&format!("{page} /Rotate 0 /UserUnit 1.5 /Tabs /S"), ""),
            &[
                (6, other.clone()),
                (7, "<< /SMask << /S /Alpha /G 6 0 R >> >>".into()),
                (8, stream("", &format!("9 0 d0 {WORD}"))),
                (9, letters.into()),
                (10, "<< /ActualText (Secret) >>".into()),
                (
                    11,
                    "<< /Type /Viewport /BBox [0 0 8 8] /Name (Secret) >>".into(),
                ),
                (12, "<< /Type /Filespec /F (Secret) >>".into()),
            ],
        ));
        assert!(!left.contains("Secret"), "{resources} {page}: {left}");
        for kept in ["Kept", "/UserUnit 1.5", "/Tabs/S"] {
            assert!(left.contains(kept), "{resources} {page}: {kept}: {left}");
        }
        assert_eq!(left.contains("/BBox[0 0 8 8]"), page.contains("/VP"));
    }
}

/// What a form that is cut lists and does not draw, as the page's.
#[test]
fn what_a_form_lists_and_does_not_draw_goes() {
    gone(file(
        "/Fm Do",
        "/XObject << /Fm 6 0 R >>",
        ("", ""),
        &[
            (
                6,
                form(
                    &format!("/Resources << {FONTS} /XObject << /Fx 7 0 R >> >>"),
                    &format!("{WORD} {KEPT}"),
                ),
            ),
            (7, form(&format!("/Resources << {FONTS} >>"), WORD)),
        ],
    ));
}

/// What is used stays, by whatever uses it: letters that are drawings, set by
/// the page, by a setting, or by a form that has no list of its own.
#[test]
fn what_something_uses_stays_in_the_lists() {
    let letters = "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] \
                   /Encoding << /Differences [65 /a] >> /FirstChar 65 /LastChar 65 /Widths [9] \
                   /CharProcs << /a 8 0 R >> /Resources << /Font << /F1 5 0 R >> >> >>";
    for content in [
        "BT /T3 1 Tf 60 300 Td (A) Tj ET",
        "/GS gs BT 60 300 Td (A) Tj ET",
        "/Fm Do",
        "/Span /MC BDC /Fm Do EMC",
    ] {
        let left = left_of(file(
            &format!("{WORD} {content}"),
            "/Font << /F1 5 0 R /T3 9 0 R >> /ExtGState << /GS 7 0 R >> /XObject << /Fm 6 0 R >> \
             /Properties << /MC << /ActualText (Said) >> >>",
            ("", ""),
            &[
                (6, form("", "BT /T3 1 Tf 60 300 Td (A) Tj ET")),
                (7, "<< /Font [9 0 R 1] >>".into()),
                (8, stream("", &format!("9 0 d0 {KEPT}"))),
                (9, letters.into()),
            ],
        ));
        assert!(left.contains("Kept"), "{content}: {left}");
        assert_eq!(left.contains("Said"), content.contains("/MC"), "{content}");
    }
}
