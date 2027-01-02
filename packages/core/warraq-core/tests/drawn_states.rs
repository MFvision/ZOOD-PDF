//! A check box or radio button has one picture for each state; the page is
//! drawn with the one it is in. Ticks were missing from every page our own
//! engine draws: exported pictures, Present, Compare (2026-12-31).

use std::fmt::Display;

use warraq_core::Document;

/// One page with one box, `widget` saying which of its two pictures it shows:
/// `Yes` paints it black, `Off` leaves it empty.
fn page_with(widget: &str) -> Vec<u8> {
    page_flagged(4, widget)
}

/// The same with the box's annotation flags (ISO 32000-2, table 167).
fn page_flagged(flags: impl Display, widget: &str) -> Vec<u8> {
    page_saying(flags, widget, "", "0 g 0 0 20 20 re f")
}

/// The same on a page with `content` of its own, the box ticked as `tick` draws it.
fn page_saying(flags: impl Display, widget: &str, content: &str, tick: &str) -> Vec<u8> {
    file_of(&objects_saying(flags, widget, content, tick))
}

fn objects_saying(flags: impl Display, widget: &str, content: &str, tick: &str) -> Vec<String> {
    let stream = |content: &str| {
        format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        )
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [4 0 R] \
         /Contents 8 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 \
         /BaseFont /Helvetica >> >> >> >>"
            .to_string(),
        format!(
            "<< /Type /Annot /Subtype /Widget /FT /Btn /F {flags} /Rect [40 40 60 60] \
             /AP << /N << /Yes 5 0 R /Off 6 0 R >> >> {widget} >>"
        ),
        stream(tick),
        stream("q Q"),
        "<< /V /Yes >>".to_string(),
        stream(content),
        "32".to_string(),
        "36".to_string(),
        "9 0 R".to_string(),
        "12 0 R".to_string(),
        "<< /N << /Yes 5 0 R /Off 6 0 R >> >>".to_string(),
        "/Yes".to_string(),
        "14 0 R".to_string(),
        "13 0 R".to_string(),
    ];
    // Flags behind two references and three, where the number of the object
    // named next would itself hide the box, taken for the flags: 34 holds the
    // bits for hidden and for paper only, 10 the one, 36 the other.
    let filler = std::iter::repeat_n("null", 17);
    let deep = ["4", "34 0 R", "10 0 R", "36 0 R"];
    let objects = objects
        .into_iter()
        .chain(filler.chain(deep).map(String::from));
    objects.collect()
}

/// A file of `objects`, numbered from 1, the first its catalogue.
fn file_of(objects: &[String]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    pdf.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .bytes(),
    );
    pdf
}

fn ink(widget: &str) -> usize {
    ink_of(page_with(widget))
}

fn ink_of(pdf: Vec<u8>) -> usize {
    let doc = Document::open(pdf, None).unwrap();
    let page = doc.render_page(0, 1.0).unwrap();
    page.rgba.chunks(4).filter(|dot| dot[0] < 100).count()
}

#[test]
fn a_box_is_drawn_in_the_state_it_is_in() {
    assert!(ink("/AS /Yes") > 300, "ticked");
    assert_eq!(ink("/AS /Off"), 0, "not ticked");
    assert_eq!(ink("/AS /Off /V /Yes"), 0, "/AS decides");
}

#[test]
fn a_box_that_names_no_state_shows_its_value_or_is_off() {
    assert!(ink("/V /Yes") > 300, "its own value");
    assert!(ink("/Parent 7 0 R") > 300, "its question's value");
    assert_eq!(ink(""), 0, "no value");
    assert_eq!(ink("/V /Unknown"), 0, "a value with no picture");
    assert_eq!(ink("/AS 5"), 0, "nonsense");
}

/// Row J24 of the bug list (2026-12-31): a box a form keeps off the screen
/// (NoView, 32) was drawn. Other readers, PDFium among them, draw nothing.
#[test]
fn a_box_kept_off_the_screen_is_not_drawn() {
    assert!(
        ink_of(page_flagged(4, "/AS /Yes")) > 300,
        "printed and shown"
    );
    assert!(
        ink_of(page_flagged(0, "/AS /Yes")) > 300,
        "shown, not printed"
    );
    for (flags, said) in [
        (2, "hidden"),
        (32, "not on screen"),
        (32 | 4, "on paper only"),
    ] {
        assert_eq!(ink_of(page_flagged(flags, "/AS /Yes")), 0, "{said}");
    }
}

/// The words a page says its letters stand for are kept whatever box is on
/// it. They are paired with what was drawn by counting marks, those in the
/// boxes' pictures too: once a tick was drawn and its marks were not counted,
/// the whole page fell back to the letters alone (2026-12-31).
#[test]
fn a_box_with_marks_in_its_picture_leaves_the_page_its_words() {
    let content = "/Span << /ActualText (Total) >> BDC BT /F1 9 Tf 9 80 Td (xyz) Tj ET EMC";
    let tick = "/Tx BMC 0 g 0 0 20 20 re f EMC";
    for (flags, widget, said) in [
        (4, "/AS /Yes", "ticked"),
        (4, "/AS /Off", "not ticked"),
        (4, "/V /Yes", "ticked by its value"),
        (4, "/Parent 7 0 R", "ticked by its field's value"),
        (4, "/AS /Gone", "a state it has no picture for"),
        (2, "/AS /Yes", "hidden"),
        (32, "/AS /Yes", "not on screen"),
    ] {
        let doc = Document::open(page_saying(flags, widget, content, tick), None).unwrap();
        let text = doc.extract_text(0).unwrap();
        assert_eq!(text.trim(), "Total", "{said}");
    }
}

/// A box for paper only (NoView with Print) is drawn once the page is made
/// ready for paper, and one that is hidden from both stays hidden.
#[test]
fn a_box_for_paper_only_is_drawn_for_paper() {
    for (flags, printed) in [(32 | 4, true), (32, false), (2 | 32 | 4, false), (4, true)] {
        let mut doc = Document::open(page_flagged(flags, "/AS /Yes"), None).unwrap();
        doc.call("pages.for_paper", "{}", vec![]).unwrap();
        let page = doc.render_page(0, 1.0).unwrap();
        let ink = page.rgba.chunks(4).filter(|dot| dot[0] < 100).count();
        assert_eq!(ink > 300, printed, "flags {flags}");
    }
}

/// However a file writes its flags, the drawn page, its words and its paper
/// copy read them the same: as a number of its own beside the box (`9 0 R` is
/// 32, `10 0 R` is 36), as a real, as a negative one. What is shown is what
/// PDFium shows for each. A paper-only box whose flags stood elsewhere was
/// printed nowhere, and a page with a flag written oddly lost its words (row
/// L28 of the bug list, 2026-12-31).
#[test]
fn flags_are_read_the_same_however_they_are_written() {
    let content = "/Span << /ActualText (Total) >> BDC BT /F1 9 Tf 9 80 Td (xyz) Tj ET EMC";
    let tick = "/Tx BMC 0 g 0 0 20 20 re f EMC";
    // The flags as written, whether a screen shows the box, whether paper does.
    for (flags, screen, paper) in [
        ("9 0 R", false, false),
        ("10 0 R", false, true),
        ("32.0", false, false),
        ("36.0", false, true),
        ("4.0", true, true),
        ("-1", false, false),
        ("-31", false, false),
        ("-3", false, true),
        ("4294967295", false, false),
        ("2147483680", false, false),
        ("2147483684", false, true),
        ("4294967328", true, true),
        ("/NoView", true, true),
        // Row L37: past what 31 bits hold, a real is the most they hold; a
        // reference to a reference, or to itself, and what is no number say
        // nothing.
        ("4294967332.0", false, false),
        ("16777250.0", false, false),
        ("11 0 R", true, true),
        ("12 0 R", true, true),
        ("35 0 R", true, true),
        ("36 0 R", true, true),
        ("37 0 R", true, true),
        ("(36)", true, true),
        ("[36]", true, true),
    ] {
        let file = page_saying(flags, "/AS /Yes", content, tick);
        let mut doc = Document::open(file, None).unwrap();
        let ink = |doc: &Document| {
            let page = doc.render_page(0, 1.0).unwrap();
            let lines = page.rgba.chunks(400).skip(40).take(20);
            let black = |line: &[u8]| line.chunks(4).filter(|dot| dot[0] < 100).count();
            lines.map(black).sum::<usize>()
        };
        assert_eq!(ink(&doc) > 300, screen, "/F {flags} on screen");
        assert_eq!(doc.extract_text(0).unwrap().trim(), "Total", "/F {flags}");
        doc.call("pages.for_paper", "{}", vec![]).unwrap();
        assert_eq!(ink(&doc) > 300, paper, "/F {flags} on paper");
        assert_eq!(doc.extract_text(0).unwrap().trim(), "Total", "/F {flags}");
    }
}

/// A reference to a reference says nothing for the picture of a box either:
/// the page is drawn without it, as PDFium draws it, and its words must be
/// read that way too. The words followed both, met marks the drawing had not,
/// and were lost (found beside row L37, 2027-01-01).
#[test]
fn a_picture_behind_two_references_does_not_cost_the_page_its_words() {
    let content = "/Span << /ActualText (Total) >> BDC BT /F1 9 Tf 9 80 Td (xyz) Tj ET EMC";
    let tick = "/Tx BMC 0 g 0 0 20 20 re f EMC";
    let own = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    for (widget, picture, said) in [
        ("/AS 14 0 R", own, "its state by one reference"),
        ("/AS 15 0 R", own, "its state by two"),
        ("/V 15 0 R", own, "its value by two"),
        ("/AS /Yes", "/AP 13 0 R", "its pictures by one"),
        ("/AS /Yes", "/AP 16 0 R", "its pictures by two"),
    ] {
        let mut file = page_saying(4, widget, content, tick);
        let at = file
            .windows(own.len())
            .position(|w| w == own.as_bytes())
            .unwrap();
        file[at..at + own.len()]
            .copy_from_slice(format!("{picture:<width$}", width = own.len()).as_bytes());
        let doc = Document::open(file, None).unwrap();
        assert_eq!(doc.extract_text(0).unwrap().trim(), "Total", "{said}");
    }
}

/// The two pictures can be listed in an object of their own, before the
/// pictures or after them. The list was read as a picture itself wherever any
/// picture came later in the file, and the box was drawn without its tick
/// (row L57, 2027-01-01).
#[test]
fn a_box_whose_pictures_are_listed_in_an_object_of_their_own_is_drawn() {
    let own = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    let list = "<< /Yes 5 0 R /Off 6 0 R >>".to_string();
    let plain = objects_saying(4, "/AS /Yes", "", "0 g 0 0 20 20 re f");
    let listed_in = |number: usize| {
        let mut objects = plain.clone();
        objects[3] = objects[3].replace(own, &format!("/AP << /N {number} 0 R >>"));
        objects
    };
    // Object 7 stands before the page's own content, a stream.
    let mut before = listed_in(7);
    before[6] = list.clone();
    let mut last = listed_in(plain.len() + 1);
    last.push(list);
    assert!(ink_of(file_of(&before)) > 300, "before a stream");
    assert!(ink_of(file_of(&last)) > 300, "last in the file");
}

/// The one thing read through two references: a box's pictures (`/AP`). The
/// page view draws such a box, and its paper lacked the tick (row L58,
/// 2027-01-01). Through three it draws nothing, and its state and the list of
/// its pictures are read through one: measured in the app, 18 boxes, as
/// stamps and as form boxes.
#[test]
fn a_box_whose_pictures_stand_behind_two_references_is_drawn() {
    let own = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    let plain = objects_saying(4, "/AS /Yes", "", "0 g 0 0 20 20 re f");
    let first = plain.len() + 1;
    let boxed = |ap: usize| {
        let mut objects = plain.clone();
        objects[3] = objects[3].replace(own, &format!("/AP {ap} 0 R"));
        // Each names the one before it; the last names itself.
        objects.push("<< /N << /Yes 5 0 R /Off 6 0 R >> >>".to_string());
        objects.push(format!("{first} 0 R"));
        objects.push(format!("{} 0 R", first + 1));
        objects.push(format!("{} 0 R", first + 3));
        // One picture for every state, behind two.
        objects.push("<< /N 5 0 R >>".to_string());
        objects.push(format!("{} 0 R", first + 4));
        // The list of the pictures behind two.
        objects.push("<< /Yes 5 0 R /Off 6 0 R >>".to_string());
        objects.push(format!("{} 0 R", first + 6));
        objects.push(format!("<< /N {} 0 R >>", first + 7));
        file_of(&objects)
    };
    for (ap, shown, said) in [
        (first, true, "behind one"),
        (first + 1, true, "behind two"),
        (first + 2, false, "behind three"),
        (first + 3, false, "behind itself"),
        (first + 5, true, "one picture behind two"),
        (first + 8, false, "the list behind two"),
    ] {
        let file = boxed(ap);
        let mut packed = Vec::new();
        lopdf::Document::load_mem(&file)
            .unwrap()
            .save_modern(&mut packed)
            .unwrap();
        assert_eq!(ink_of(file) > 300, shown, "{said}");
        assert_eq!(ink_of(packed) > 300, shown, "{said}, packed");
    }
}

/// And a tick with marks of its own there leaves the page its words: what is
/// drawn and what is read follow the same references.
#[test]
fn marks_in_a_picture_behind_two_references_are_met_by_both() {
    let content = "/Span << /ActualText (Total) >> BDC BT /F1 9 Tf 9 80 Td (xyz) Tj ET EMC";
    let own = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    let tick = "/Span << /ActualText (Ticked) >> BDC BT /F1 9 Tf 2 2 Td (v) Tj ET EMC";
    for (ap, words) in [("13 0 R", "one"), ("16 0 R", "two")] {
        let mut objects = objects_saying(4, "/AS /Yes", content, tick);
        objects[3] = objects[3].replace(own, &format!("/AP {ap}"));
        objects[4] = objects[4].replace(
            "/BBox",
            "/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /BBox",
        );
        let doc = Document::open(file_of(&objects), None).unwrap();
        let said = doc.extract_text(0).unwrap();
        assert!(
            said.contains("Total") && said.contains("Ticked"),
            "{words}: {said:?}"
        );
    }
}

/// The same where the file packs its objects together, as Word and Acrobat do.
#[test]
fn flags_behind_two_references_say_nothing_in_a_packed_file_either() {
    for (flags, shown) in [("10 0 R", false), ("35 0 R", true), ("36 0 R", true)] {
        let mut plain = lopdf::Document::load_mem(&page_flagged(flags, "/AS /Yes")).unwrap();
        let mut packed = Vec::new();
        plain.save_modern(&mut packed).unwrap();
        assert!(
            packed.windows(6).any(|w| w == b"ObjStm"),
            "the file is packed"
        );
        assert_eq!(ink_of(packed) > 300, shown, "/F {flags}");
    }
}

/// The same where the file has a form and the box is one of its fields, as
/// nearly every box is. Painted by PDFium, in the computer app, only such a
/// box was there at all, and one that names no state was not (2027-01-01).
#[test]
fn a_box_is_drawn_the_same_in_a_form_and_in_none() {
    let one = "/AP << /N 5 0 R >>";
    let states = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    for (flags, widget, shown, said) in [
        ("4", "/AS /Yes", true, "ticked"),
        ("0", "/AS /Yes", true, "shown, not printed"),
        ("4", "/AS /Off /V /Yes", false, "/AS decides"),
        ("4", "/V /Yes", true, "its own value"),
        ("4", "/Parent 7 0 R", true, "its question's value"),
        ("4", "/V /Unknown", false, "a value with no picture"),
        ("4", "/AS 5", false, "nonsense"),
        ("2", "/AS /Yes", false, "hidden"),
        ("36", "/AS /Yes", false, "on paper only"),
        ("-4", "/AS /Yes", false, "every bit but two"),
        ("10 0 R", "/AS /Yes", false, "said elsewhere"),
        ("35 0 R", "/AS /Yes", true, "behind two references"),
        ("4", "/V (Sara)", true, "a text field"),
        ("4", "ONE", true, "one picture, no state"),
    ] {
        let mut objects = objects_saying(flags, widget, "", "0 g 0 0 20 20 re f");
        if widget == "ONE" || widget.contains("Sara") {
            objects[3] = objects[3].replace(states, one).replace("ONE", "");
        }
        if widget.contains("Sara") {
            objects[3] = objects[3].replace("/FT /Btn", "/FT /Tx");
        }
        let loose = objects.clone();
        objects[0] = "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into();
        let nameless = objects.clone();
        objects[3] = objects[3].replace("/FT", "/T (agreed) /FT");
        for (objects, place) in [
            (loose, "no form"),
            (nameless, "a form, no name"),
            (objects, "a form"),
        ] {
            assert_eq!(ink_of(file_of(&objects)) > 300, shown, "{said}, {place}");
        }
    }
}

/// A drop-down nothing was chosen in, with no picture of its own, is empty on
/// the page: PDFium puts a grey arrow there, and the computer app printed it.
#[test]
fn an_empty_drop_down_has_no_arrow_on_the_page() {
    let states = "/AP << /N << /Yes 5 0 R /Off 6 0 R >> >>";
    let mut objects = objects_saying(4, "/T (city) /Ff 131072 /Opt [(Riyadh) (Jeddah)]", "", "");
    objects[0] = "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into();
    objects[3] = objects[3].replace(states, "").replace("/Btn", "/Ch");
    let doc = Document::open(file_of(&objects), None).unwrap();
    let page = doc.render_page(0, 2.0).unwrap();
    assert!(page.rgba.iter().all(|value| *value == 255));
}
