//! A page's pictures and fonts can be listed in four places: on the page, in a
//! list of its own, in a list the font list shares, or on the page tree above
//! it. Whatever ZOOD writes on a page must survive the save, and what was
//! there must stay, in all of them. On 2026-12-31 recognized scans of one kind
//! came out blank and edits in another vanished on Save.

use warraq_core::Document;

const FONT: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const KINDS: [&str; 6] = [
    "written on the page",
    "font list shared",
    "list of its own",
    "on the parent",
    "list named by the parent",
    "on the grandparent",
];

/// Two pages, each a picture and two lines of text.
fn file(kind: &str) -> Vec<u8> {
    let list = "<< /Font 7 0 R /XObject << /Im1 6 0 R >> >>";
    let (page, parent, top) = match kind {
        "written on the page" => (
            "/Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >>".to_string(),
            String::new(),
            String::new(),
        ),
        "font list shared" => (format!("/Resources {list}"), String::new(), String::new()),
        "list of its own" => ("/Resources 8 0 R".into(), String::new(), String::new()),
        "on the parent" => (String::new(), format!("/Resources {list}"), String::new()),
        "list named by the parent" => (String::new(), "/Resources 8 0 R".into(), String::new()),
        _ => (
            String::new(),
            String::new(),
            "/Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >>".into(),
        ),
    };
    let content = "q 300 0 0 200 100 500 cm /Im1 Do Q \
        BT /F1 24 Tf 100 400 Td (Contract value 12750 riyals) Tj ET \
        BT /F1 24 Tf 100 200 Td (Second paragraph stays) Tj ET";
    let page =
        format!("<< /Type /Page /Parent 10 0 R /MediaBox [0 0 595 842] /Contents 4 0 R {page} >>");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!("<< /Type /Pages /Kids [10 0 R] /Count 2 {top} >>"),
        page.clone(),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
        "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 \
         /ColorSpace /DeviceRGB /Length 3 >>\nstream\nA@@\nendstream"
            .into(),
        "<< /F1 5 0 R >>".into(),
        list.into(),
        page,
        format!("<< /Type /Pages /Parent 2 0 R /Kids [3 0 R 9 0 R] /Count 2 {parent} >>"),
    ];
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = Vec::new();
    for (k, body) in objects.iter().enumerate() {
        at.push(out.len());
        out.extend(format!("{} 0 obj\n{body}\nendobj\n", k + 1).bytes());
    }
    let start = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1).bytes());
    for offset in &at {
        out.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    out.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n",
            at.len() + 1
        )
        .bytes(),
    );
    out
}

/// The saved file read afresh: the page's words, and that its picture is drawn
/// (the middle of the picture is not paper).
fn check(what: &str, kind: &str, page: usize, saved: &[u8], has: &[&str], not: &[&str]) {
    let doc = Document::open(saved.to_vec(), None).unwrap();
    let text = doc.extract_text(page).unwrap();
    for word in has {
        assert!(
            text.contains(word),
            "{what}, resources {kind}, page {page}: {word:?} not in {text:?}"
        );
    }
    for word in not {
        assert!(
            !text.contains(word),
            "{what}, resources {kind}, page {page}: {word:?} left in {text:?}"
        );
    }
    let drawn = doc.render_page(page, 1.0).unwrap();
    let at = (242 * drawn.width as usize + 250) * 4;
    let middle = &drawn.rgba[at..at + 3];
    assert!(
        middle.iter().any(|v| *v < 200),
        "{what}, resources {kind}, page {page}: the picture is gone"
    );
    // The text is drawn too, not only listed: ink where the second paragraph is.
    let ink = (620..645)
        .any(|y| (100..300).any(|x| drawn.rgba[(y * drawn.width as usize + x) * 4] < 100));
    assert!(
        ink,
        "{what}, resources {kind}, page {page}: the text that was there is not drawn"
    );
}

const KEPT: &str = "Second paragraph stays";

#[test]
fn text_added_to_a_page_is_saved_and_the_page_keeps_what_it_had() {
    for kind in KINDS {
        let mut doc = Document::open(file(kind), None).unwrap();
        doc.add_text(0, 300.0, 100.0, 20.0, "ADDED NOTE", FONT)
            .unwrap();
        doc.add_text(1, 300.0, 100.0, 20.0, "OTHER NOTE", FONT)
            .unwrap();
        let saved = doc.save().unwrap();
        let old = "Contract value 12750 riyals";
        check(
            "text added",
            kind,
            0,
            &saved,
            &["ADDED NOTE", KEPT, old],
            &["OTHER"],
        );
        check(
            "text added",
            kind,
            1,
            &saved,
            &["OTHER NOTE", KEPT, old],
            &["ADDED"],
        );
    }
}

#[test]
fn an_edited_line_is_saved_and_the_page_keeps_what_it_had() {
    for kind in KINDS {
        let mut doc = Document::open(file(kind), None).unwrap();
        let at = doc
            .paragraphs(0)
            .unwrap()
            .iter()
            .position(|p| p.text.contains("Contract"))
            .unwrap();
        doc.replace_paragraph(0, at, "Contract value 99999 riyals", FONT)
            .unwrap();
        let saved = doc.save().unwrap();
        check(
            "line edited",
            kind,
            0,
            &saved,
            &["Contract value 99999 riyals", KEPT],
            &["12750"],
        );
        check(
            "line edited",
            kind,
            1,
            &saved,
            &["Contract value 12750 riyals", KEPT],
            &["99999"],
        );
    }
}

#[test]
fn recognized_text_is_saved_and_the_scan_stays_in_sight() {
    for kind in KINDS {
        let words = r#"[{"text":"recognized","bbox":[100,700,200,720]}]"#;
        let args =
            format!(r#"{{"pages":[{{"index":0,"words":{words}}},{{"index":1,"words":{words}}}]}}"#);
        let reply =
            warraq_core::call_static("ocr.add_text_layer", &args, vec![file(kind), FONT.to_vec()])
                .unwrap();
        for page in 0..2 {
            check(
                "recognized",
                kind,
                page,
                &reply.blobs[0],
                &["recognized", KEPT],
                &[],
            );
        }
    }
}

#[test]
fn a_page_whose_parents_go_round_in_a_loop_is_an_error_or_an_edit_never_a_hang() {
    let looped = String::from_utf8(file("on the grandparent"))
        .unwrap()
        .replace("/Parent 2 0 R /Kids", "/Parent 10 0 R/Kids")
        .replace(
            "/Kids [10 0 R] /Count 2 /Resources",
            "/Kids [10 0 R] /Count 2 /Resourcez",
        );
    if let Ok(mut doc) = Document::open(looped.into_bytes(), None) {
        let _ = doc.add_text(0, 300.0, 100.0, 20.0, "ADDED", FONT);
        let _ = doc.save();
    }
}
