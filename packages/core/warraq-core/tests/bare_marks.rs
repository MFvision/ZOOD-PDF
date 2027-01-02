//! A comment or a filled field may hold no picture of its own (`/AP`), only
//! what it says: many programs write them so, and readers draw them from that.
//! Our own drawing left them out, so that a page made into a picture in a
//! browser or on the iPhone lacked them, and "Flatten form" took the answers
//! of such a form away for good (2027-01-01).
use warraq_core::Document;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

/// A page of 200 by 200 points with `annots` on it, and a form of them all.
fn page(annots: &[&str]) -> Vec<u8> {
    page_asking(annots, true)
}

/// The same, asking its reader for the pictures of its fields or not.
fn page_asking(annots: &[&str], asks: bool) -> Vec<u8> {
    // A list or a whole dictionary is no mark, and is there for the others to name.
    let other = |a: &str| a.starts_with(['[', '<']);
    let marks = annots.iter().enumerate().filter(|(_, a)| !other(a));
    let refs: Vec<String> = marks.map(|(i, _)| format!("{} 0 R", i + 6)).collect();
    let refs = refs.join(" ");
    let mut objects = vec![
        format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [{refs}] /NeedAppearances {asks} /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [{refs}] /Contents 4 0 R /Resources << >> >>"),
        "<< /Length 0 >>\nstream\n\nendstream".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
    ];
    objects.extend(annots.iter().map(|a| match other(a) {
        true => a.to_string(),
        false => format!("<< /Type /Annot {a} >>"),
    }));
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = pdf.len();
    let size = objects.len() + 1;
    pdf.extend(format!("xref\n0 {size}\n0000000000 65535 f \n").bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    pdf.extend(
        format!("trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").bytes(),
    );
    pdf
}

/// Dots that are not white inside `[x0, y0, x1, y1]` (points, y up) and outside it.
fn ink(pdf: Vec<u8>, inside: [usize; 4]) -> (usize, usize) {
    let doc = Document::open(pdf, None).unwrap();
    let picture = doc.render_page(0, 1.0).unwrap();
    let (mut within, mut without) = (0, 0);
    for (i, dot) in picture.rgba.chunks(4).enumerate() {
        let (x, y) = (i % 200, 199 - i / 200);
        if dot[0].min(dot[1]).min(dot[2]) > 245 {
            continue;
        }
        if (inside[0]..inside[2]).contains(&x) && (inside[1]..inside[3]).contains(&y) {
            within += 1;
        } else {
            without += 1;
        }
    }
    (within, without)
}

const BOX: [usize; 4] = [38, 78, 162, 122];

/// Each kind, as a program writes it that leaves the drawing to the reader,
/// and the least it must put on the page.
const MARKS: &[(&str, usize, &str)] = &[
    ("highlight", 3500, "/Subtype /Highlight /C [1 1 0] /Rect [40 80 160 120] /QuadPoints [40 120 160 120 40 80 160 80]"),
    ("highlight without corners", 3500, "/Subtype /Highlight /C [1 1 0] /Rect [40 80 160 120]"),
    ("underline", 100, "/Subtype /Underline /C [1 0 0] /Rect [40 80 160 120] /QuadPoints [40 120 160 120 40 80 160 80]"),
    ("struck out", 100, "/Subtype /StrikeOut /C [1 0 0] /Rect [40 80 160 120] /QuadPoints [40 120 160 120 40 80 160 80]"),
    ("wavy line", 100, "/Subtype /Squiggly /C [1 0 0] /Rect [40 80 160 120] /QuadPoints [40 120 160 120 40 80 160 80]"),
    ("square", 250, "/Subtype /Square /C [1 0 0] /Rect [40 80 160 120]"),
    ("filled square", 4000, "/Subtype /Square /C [1 0 0] /IC [0 1 0] /Rect [40 80 160 120]"),
    ("circle", 200, "/Subtype /Circle /C [1 0 0] /BS << /W 2 >> /Rect [40 80 160 120]"),
    ("ink", 100, "/Subtype /Ink /C [0 0 1] /Rect [40 80 160 120] /InkList [[45 85 80 110 120 90 155 115]]"),
    ("line", 100, "/Subtype /Line /C [0 0 1] /Rect [40 80 160 120] /L [45 85 155 115]"),
    ("polygon", 150, "/Subtype /Polygon /C [0 0 1] /Rect [40 80 160 120] /Vertices [45 85 155 85 100 115]"),
    ("open polygon", 100, "/Subtype /PolyLine /C [0 0 1] /Rect [40 80 160 120] /Vertices [45 85 155 85 100 115]"),
    ("note", 60, "/Subtype /Text /C [1 1 0] /Contents (See me) /Rect [60 90 80 110]"),
    ("text box", 80, "/Subtype /FreeText /DA (/Helv 12 Tf 1 0 0 rg) /Contents (Please check) /Rect [40 80 160 120]"),
    ("text box, Arabic", 80, "/Subtype /FreeText /DA (/Helv 12 Tf 1 0 0 rg) /Contents <FEFF06270644064506440643> /Rect [40 80 160 120]"),
    ("filled field", 80, "/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [40 80 160 120]"),
    ("filled field, Arabic", 60, "/Subtype /Widget /FT /Tx /T (a) /V <FEFF062E06270644062F0020063506270644062D> /Rect [40 80 160 120]"),
    ("password, as stars", 20, "/Subtype /Widget /FT /Tx /Ff 8192 /T (a) /V (secret) /Rect [40 80 160 120]"),
    ("field of several lines", 80, "/Subtype /Widget /FT /Tx /Ff 4096 /T (a) /V (First\\nSecond) /Rect [40 80 160 120]"),
    ("drop-down", 60, "/Subtype /Widget /FT /Ch /Ff 131072 /T (a) /V (Riyadh) /Opt [(Riyadh) (Jeddah)] /Rect [40 80 160 120]"),
    ("list", 60, "/Subtype /Widget /FT /Ch /T (a) /V (Riyadh) /Opt [(Riyadh) (Jeddah)] /Rect [40 80 160 120]"),
    ("ticked box", 40, "/Subtype /Widget /FT /Btn /T (a) /V /Yes /AS /Yes /Rect [60 90 80 110]"),
    ("chosen circle", 20, "/Subtype /Widget /FT /Btn /Ff 32768 /T (a) /V /Yes /AS /Yes /Rect [60 90 80 110]"),
    ("button", 60, "/Subtype /Widget /FT /Btn /Ff 65536 /T (a) /MK << /CA (Send) /BG [0.8 0.8 0.8] >> /Rect [40 80 160 120]"),
    ("empty field with a frame", 250, "/Subtype /Widget /FT /Tx /T (a) /MK << /BC [0 0 0] >> /Rect [40 80 160 120]"),
];

#[test]
fn a_mark_with_no_picture_of_its_own_is_on_the_page() {
    let mut wrong = Vec::new();
    for (name, least, mark) in MARKS {
        for asks in [true, false] {
            let (within, without) = ink(page_asking(&[mark], asks), BOX);
            if within < *least || without > 0 {
                wrong.push(format!(
                    "{name}, {asks}: {within} of {least}, {without} elsewhere"
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn what_is_hidden_empty_or_not_ticked_stays_off_the_page() {
    for mark in [
        "/Subtype /Highlight /F 2 /C [1 1 0] /Rect [40 80 160 120]",
        "/Subtype /Highlight /F 32 /C [1 1 0] /Rect [40 80 160 120]",
        "/Subtype /Widget /FT /Tx /F 2 /T (a) /V (Khalid) /Rect [40 80 160 120]",
        "/Subtype /Widget /FT /Tx /T (a) /Rect [40 80 160 120]",
        "/Subtype /Widget /FT /Btn /T (a) /V /Off /AS /Off /Rect [60 90 80 110]",
        "/Subtype /Widget /FT /Sig /T (a) /Rect [40 80 160 120]",
        "/Subtype /Link /Rect [40 80 160 120]",
        "/Subtype /Popup /Open true /Contents (Hello) /Rect [40 80 160 120]",
        "/Subtype /Highlight /C [1 1 0] /Rect [40 80 40 80]",
    ] {
        assert_eq!(ink(page(&[mark]), BOX), (0, 0), "{mark}");
    }
}

/// A program that fills in a form may leave the picture of the empty field, or
/// of the answer before, and ask for new ones.
#[test]
fn a_picture_left_behind_gives_way_to_the_answer() {
    let field = "/Subtype /Widget /FT /Tx /T (a) /Rect [40 80 160 120]";
    let looks = |drawn: &str| {
        let content = format!("1 1 0 rg 0 0 120 40 re f /Tx BMC {drawn} EMC");
        format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 120 40] \
             /Resources << /Font << /Helv 5 0 R >> >> /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        )
    };
    let before = looks("q BT 0 g /Helv 12 Tf 2 15 Td (Someone Else) Tj ET Q");
    let empty = looks("");
    for (left, asks, says) in [
        (&empty, true, "Khalid Saleh"),
        (&before, true, "Khalid Saleh"),
        // Nobody asked: the picture is the field's own.
        (&before, false, "Someone Else"),
    ] {
        let field = format!("{field} /V (Khalid Saleh) /AP << /N 7 0 R >>");
        let file = page_asking(&[&field, left], asks);
        let doc = Document::open(file.clone(), None).unwrap();
        let lines = doc.text_lines(0).unwrap();
        let text: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(text, [says]);
        assert!(ink(file.clone(), BOX).0 > 4000, "its ground is kept");
        let scrub = r#"{"remove": ["forms"]}"#;
        for (op, args, blobs) in [
            ("forms.flatten", "{}", vec![file.clone(), AMIRI.to_vec()]),
            ("redact.scrub", scrub, vec![file]),
        ] {
            let reply = warraq_core::call_static(op, args, blobs).unwrap();
            let flat = Document::open(reply.blobs[0].clone(), None).unwrap();
            let lines = flat.text_lines(0).unwrap();
            let text: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
            assert_eq!(text, [says], "{op}");
        }
    }
}

/// The computer app paints with PDFium, which would set such an answer again in
/// a font of its own, Arabic letter by letter.
#[test]
fn an_answer_looks_the_same_whatever_paints_it() {
    for mark in [
        "/Subtype /Widget /FT /Tx /T (a) /V <FEFF062E06270644062F0020063506270644062D> /Rect [40 80 160 120]",
        "/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [40 80 160 120]",
        "/Subtype /Widget /FT /Ch /Ff 131072 /T (a) /V (Riyadh) /Opt [(Riyadh) (Jeddah)] /Rect [40 80 160 120]",
        // A list: PDFium set its Arabic choices backwards (L174).
        "/Subtype /Widget /FT /Ch /T (a) /Opt [<FEFF0627064406310020064A06270636> <FEFF062C062F0629>] /Rect [40 80 160 120]",
    ] {
        let doc = Document::open(page(&[mark]), None).unwrap();
        // The box round its dark dots.
        let reach = |picture: warraq_render::Bitmap| {
            let dark = picture.rgba.chunks(4).enumerate().filter(|(_, dot)| dot[0] < 128);
            dark.fold([999i32, 999, 0, 0], |[x0, y0, x1, y1], (i, _)| {
                let (x, y) = ((i % 800) as i32, (i / 800) as i32);
                [x0.min(x), y0.min(y), x1.max(x), y1.max(y)]
            })
        };
        let shown = reach(doc.render_page(0, 4.0).unwrap());
        let ours = reach(doc.look_at_page(0, 4.0).unwrap());
        let off = shown.iter().zip(ours).map(|(a, b)| (a - b).abs()).max();
        assert!(off <= Some(4), "{shown:?} {ours:?}");
    }
}

/// Search, "Ask AI", Word and Excel read the page as it is shown.
#[test]
fn what_such_a_mark_says_is_read_with_the_page() {
    for (mark, says) in [
        ("/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [40 80 160 120]", "Khalid Saleh"),
        ("/Subtype /Widget /FT /Tx /T (a) /V <FEFF062E06270644062F> /Rect [40 80 160 120]", "خالد"),
        ("/Subtype /FreeText /DA (/Helv 12 Tf 0 g) /Contents (Please check) /Rect [40 80 160 120]", "Please check"),
    ] {
        let doc = Document::open(page(&[mark]), None).unwrap();
        let lines = doc.text_lines(0).unwrap();
        let text: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(text, [says]);
    }
}

#[test]
fn flattening_a_form_keeps_an_answer_with_no_picture() {
    let form = page(&[
        "/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [10 150 190 170]",
        "/Subtype /Widget /FT /Tx /T (b) /V <FEFF062E06270644062F> /Rect [10 120 190 140]",
        "/Subtype /Widget /FT /Ch /Ff 131072 /T (c) /V (Riyadh) /Opt [(Riyadh) (Jeddah)] /Rect [10 90 190 110]",
        "/Subtype /Widget /FT /Btn /T (d) /V /Yes /AS /Yes /Rect [10 60 30 80]",
    ]);
    // Redact's "remove hidden information" takes the form away the same way.
    let scrub = r#"{"remove": ["forms"]}"#;
    for (op, args, blobs) in [
        ("forms.flatten", "{}", vec![form.clone(), AMIRI.to_vec()]),
        ("redact.scrub", scrub, vec![form.clone()]),
    ] {
        let reply = warraq_core::call_static(op, args, blobs).unwrap();
        let flat = reply.blobs.into_iter().next().unwrap();
        let doc = Document::open(flat.clone(), None).unwrap();
        let lines = doc.text_lines(0).unwrap();
        for answer in ["Khalid Saleh", "خالد", "Riyadh"] {
            assert!(lines.iter().any(|l| l.text == answer), "{op}: {answer}");
        }
        assert!(ink(flat, [10, 60, 30, 80]).0 > 40, "{op}: the tick");
    }
}

/// The answers of a form in an archive copy and a print copy, which hold
/// every field and comment as a picture.
#[test]
fn an_archive_copy_and_a_print_copy_keep_what_such_marks_say() {
    let file = page(&[
        "/Subtype /Widget /F 4 /FT /Tx /T (a) /V (Khalid Saleh) /Rect [10 150 190 170]",
        "/Subtype /Widget /F 4 /FT /Tx /T (b) /V <FEFF062E06270644062F> /Rect [10 120 190 140]",
        "/Subtype /FreeText /F 4 /DA (/Helv 12 Tf 0 g) /Contents (Please check) /Rect [10 90 190 110]",
        "/Subtype /Widget /F 4 /FT /Btn /T (d) /V /Yes /AS /Yes /Rect [10 60 30 80]",
        "/Subtype /Square /F 4 /C [1 0 0] /Rect [50 60 190 80]",
        r#"/Subtype /Widget /F 4 /FT /Tx /T (e) /V (1500) /Rect [10 30 190 50] /AA << /F << /S /JavaScript /JS (AFNumber_Format\(2, 0, 0, 0, "", true\);) >> >>"#,
    ]);
    let press = include_bytes!("../../../../tests/fixtures/icc/test-press-cmyk.icc").to_vec();
    let faces = r#""now": "2027-01-01T10:00:00Z", "faces": [{"name": "Amiri", "serif": true}]"#;
    for (op, args, mut blobs) in [
        ("standards.pdfa", r#""level": "2b""#, vec![file.clone()]),
        ("standards.pdfa", r#""level": "1b""#, vec![file.clone()]),
        (
            "standards.pdfx",
            r#""condition": "Test""#,
            vec![file.clone(), press],
        ),
    ] {
        blobs.push(AMIRI.to_vec());
        let reply = warraq_core::call_static(op, &format!("{{{args}, {faces}}}"), blobs).unwrap();
        let said: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
        assert_eq!(said["findings"]["passed"], true, "{op} {args}: {said}");
        let copy = reply.blobs.into_iter().next().unwrap();
        let doc = Document::open(copy.clone(), None).unwrap();
        let lines = doc.text_lines(0).unwrap();
        for answer in ["Khalid Saleh", "خالد", "Please check", "1,500.00"] {
            assert!(
                lines.iter().any(|l| l.text == answer),
                "{op} {args}: {answer}"
            );
        }
        assert!(
            ink(copy.clone(), [10, 60, 30, 80]).0 > 40,
            "{op} {args}: the tick"
        );
        assert!(
            ink(copy, [50, 60, 190, 80]).0 > 250,
            "{op} {args}: the square"
        );
    }
}

/// Reading what such a mark says must not let it past a redaction.
#[test]
fn an_answer_with_no_picture_is_found_and_taken_out_by_redact() {
    let form = page(&["/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [40 80 160 120]"]);
    let marks =
        r#"{"marks": [{"page": 0, "rects": [{"x": 40, "y": 80, "width": 120, "height": 40}]}]}"#;
    let out = warraq_core::call_static("redact.apply", marks, vec![form]).unwrap();
    let out = out.blobs.into_iter().next().unwrap();
    assert!(!out.windows(6).any(|w| w == b"Khalid"));
    let doc = Document::open(out, None).unwrap();
    assert!(doc.text_lines(0).unwrap().is_empty());
}

/// An answer kept in the PDF's own one-byte letters (PDFDocEncoding) says ’ – “ ” • €
/// where Latin-1 has nothing: read as Latin-1, a right picture was taken for an old one
/// and drawn again with an empty box for each sign, for good once flattened (2027-01-02).
#[test]
fn a_right_picture_stays_whatever_letters_the_answer_is_kept_in() {
    const PLACE: &str = "/Rect [40 80 160 120]";
    // The value's bytes, and the font's for the same words.
    for (value, drawn) in [
        (r"O\220Brien", r"O\222Brien"),
        (r"2024 \205 2025", r"2024 \226 2025"),
        (r"\215Main\216 office", r"\223Main\224 office"),
        (r"\2401,500", r"\2001,500"),
        (r"\200 first", r"\225 first"),
        (r"Caf\351", r"Caf\351"),
        (r"Plain", r"Plain"),
    ] {
        let field =
            |more: &str| format!("/Subtype /Widget /FT /Tx /T (a) /V ({value}) {PLACE} {more}");
        let looks = looks(drawn);
        let held = page(&[&field("/AP << /N 7 0 R >>"), &looks]);
        let before = Document::open(held.clone(), None).unwrap();
        let shown = before.render_page(0, 2.0).unwrap().rgba;
        let asked_nothing = page_asking(&[&field("/AP << /N 7 0 R >>"), &looks], false);
        let right = Document::open(asked_nothing, None).unwrap();
        assert!(
            shown == right.render_page(0, 2.0).unwrap().rgba,
            "{value}: the right picture was drawn again"
        );
        // With none of its own, the same words are drawn: no sign is an empty box.
        let bare = Document::open(page(&[&field("")]), None).unwrap();
        let lines = bare.text_lines(0).unwrap();
        let said: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(said, [value_of(value)], "{value}");
    }
}

/// The words of a PDF string as written in these tests.
fn value_of(written: &str) -> String {
    let signs = [
        (r"\220", "’"),
        (r"\205", "–"),
        (r"\215", "“"),
        (r"\216", "”"),
        (r"\240", "€"),
        (r"\200", "•"),
        (r"\351", "é"),
    ];
    signs.iter().fold(written.to_string(), |words, (from, to)| {
        words.replace(from, to)
    })
}

/// A field's picture that says `words`, as Acrobat writes it.
fn looks(words: &str) -> String {
    let content = format!("/Tx BMC q BT 0 g /Helv 12 Tf 4 14 Td ({words}) Tj ET Q EMC");
    format!("<< /Type /XObject /Subtype /Form /BBox [0 0 120 40] /Resources << /Font << /Helv 5 0 R >> >> /Length {} >>\nstream\n{content}\nendstream", content.len())
}

/// A barcode's bars, and a value shown by a script ZOOD does not run, are
/// nothing it could draw itself: the picture the file came with stays.
#[test]
fn a_barcode_and_a_value_shown_by_an_unknown_script_keep_their_picture() {
    let bars = "0 g 5 2 3 36 re f 11 2 2 36 re f 16 2 5 36 re f";
    let bars = format!("<< /Type /XObject /Subtype /Form /BBox [0 0 120 40] /Resources << >> /Length {} >>\nstream\n{bars}\nendstream", bars.len());
    let script = r#"event.value = util.printf\("%,1.0f SAR", event.value\);"#;
    for (name, more, looks) in [
        (
            "barcode",
            "/V (1234567890) /PMD << /Type /PaperMetaData /Symbology /QRCode >>".to_string(),
            bars,
        ),
        (
            "script",
            format!("/V (1500) /AA << /F << /S /JavaScript /JS ({script}) >> >>"),
            looks("1 500 SAR"),
        ),
    ] {
        let field = format!(
            "/Subtype /Widget /FT /Tx /T (a) /Rect [40 80 160 120] /AP << /N 7 0 R >> {more}"
        );
        let drawn = |asks| {
            let pdf = page_asking(&[&field, &looks], asks);
            Document::open(pdf, None)
                .unwrap()
                .render_page(0, 2.0)
                .unwrap()
                .rgba
        };
        assert!(drawn(true) == drawn(false), "{name}: drawn over");
    }
    // The picture of the empty form is none of a value: that one is drawn.
    let field = format!("/Subtype /Widget /FT /Tx /T (a) /Rect [40 80 160 120] /AP << /N 7 0 R >> /V (1500) /AA << /F << /S /JavaScript /JS ({script}) >> >>");
    let empty = looks("").replace("() Tj", "");
    let (within, _) = ink(page(&[&field, &empty]), BOX);
    assert!(within > 40, "{within}");
}

/// A value its format shows another way, and whose picture shows it so, was
/// drawn again at every Save and Flatten, smaller and in an Arabic face.
#[test]
fn a_formatted_value_shown_right_keeps_its_picture() {
    let format =
        r#"/AA << /F << /S /JavaScript /JS (AFNumber_Format\(2, 0, 0, 0, "SAR ", true\);) >> >>"#;
    let field = format!("/Subtype /Widget /FT /Tx /T (a) /V (1500) {format} /Rect [40 80 160 120] /AP << /N 7 0 R >>");
    let drawn = |pdf: Vec<u8>| {
        let doc = Document::open(pdf, None).unwrap();
        doc.render_page(0, 2.0).unwrap().rgba
    };
    let after = |op: &str, words: &str| {
        let pdf = page_asking(&[&field, &looks(words)], false);
        let reply = warraq_core::call_static(op, "{}", vec![pdf, AMIRI.to_vec()]).unwrap();
        drawn(reply.blobs.into_iter().next().unwrap())
    };
    let right = drawn(page_asking(&[&field, &looks("SAR 1,500.00")], false));
    for op in ["forms.fix_appearances", "forms.flatten"] {
        assert!(after(op, "SAR 1,500.00") == right, "{op}: drawn again");
        // The bare number is not what the format shows.
        assert!(
            after(op, "1500") != drawn(page_asking(&[&field, &looks("1500")], false)),
            "{op}"
        );
    }
}

/// An Arabic answer, or one its field's format shows another way, had a
/// picture made for it before its frame was drawn: saved or flattened, it
/// lost its frame and ground, and lay on its side in a turned field.
#[test]
fn an_arabic_answer_with_no_picture_keeps_its_frame_when_saved_and_flattened() {
    let format =
        r#"/AA << /F << /S /JavaScript /JS (AFNumber_Format\(2, 0, 0, 0, "", true\);) >> >>"#;
    for (name, says) in [
        ("arabic", "/V <FEFF062E06270644062F>".to_string()),
        ("formatted", format!("/V (1500) {format}")),
    ] {
        for turn in [0, 90] {
            let field = format!("/Subtype /Widget /FT /Tx /T (a) /MK << /BC [1 0 0] /R {turn} >> {says} /Rect [40 80 160 120]");
            let doc = Document::open(page_asking(&[&field], false), None).unwrap();
            let (words, frame, upright) = ink_of(&doc);
            assert!(
                words > 60 && frame > 250,
                "{name}, {turn}: {words}, {frame}"
            );
            assert_eq!(upright, turn == 0, "{name}, {turn}: the way it lies");
            // Only the face is another one (Amiri): the frame is the same to
            // the dot, and the words are there and lie the same way.
            let same = |doc: &Document, when: &str| {
                let after = ink_of(doc);
                assert!(
                    after.0 > words / 2,
                    "{name}, {turn}, {when}: the words, {after:?}"
                );
                assert_eq!(
                    (after.1, after.2),
                    (frame, upright),
                    "{name}, {turn}, {when}"
                );
            };
            let after = |op: &str, args: &str| {
                let blobs = vec![page_asking(&[&field], false), AMIRI.to_vec()];
                let reply = warraq_core::call_static(op, args, blobs).unwrap();
                Document::open(reply.blobs.into_iter().next().unwrap(), None).unwrap()
            };
            let flat = after("forms.flatten", "{}");
            same(&flat, "flattened");
            let saved = after("forms.fix_appearances", "{}");
            same(&saved, "saved");
        }
    }
}

/// Dark dots (the words) and red ones (the frame) of the page, and whether
/// the words are wider than they are tall.
fn ink_of(doc: &Document) -> (usize, usize, bool) {
    let picture = doc.render_page(0, 2.0).unwrap();
    let (mut dark, mut red) = (0, 0);
    let (mut left, mut right, mut top, mut foot) = (400, 0, 400, 0);
    for (i, dot) in picture.rgba.chunks(4).enumerate() {
        match (dot[0], dot[1]) {
            (0..=99, _) => {
                dark += 1;
                (left, right) = (left.min(i % 400), right.max(i % 400));
                (top, foot) = (top.min(i / 400), foot.max(i / 400));
            }
            (200..=255, 0..=99) => red += 1,
            _ => {}
        }
    }
    (
        dark,
        red,
        right.saturating_sub(left) > foot.saturating_sub(top),
    )
}
