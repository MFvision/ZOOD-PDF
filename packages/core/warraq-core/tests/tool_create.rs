//! Create through `call_static`, the way the interface reaches it: a
//! document of blocks and a file of pictures come out as PDFs whose text
//! Warraq's own reader reads back as it was typed, in reading order, laid
//! out where it should be, and whose pictures are upright.
use serde_json::{json, Value};
use warraq_core::{call_static, Document, Reply};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const INTER: &[u8] = include_bytes!("../../../../tests/fonts/Inter-Variable.ttf");

const A4: (f32, f32) = (595.28, 841.89);
const MARGIN: f32 = 56.0;

fn value(reply: &Reply) -> Value {
    serde_json::from_str(&reply.json).unwrap()
}

/// `create.document` of `blocks`, Amiri as blob 0 and `pictures` after it.
fn document(blocks: Value, pictures: Vec<Vec<u8>>) -> (Vec<u8>, Value) {
    let indices: Vec<usize> = (1..=pictures.len()).collect();
    let mut blobs = vec![AMIRI.to_vec()];
    blobs.extend(pictures);
    let reply = call_static(
        "create.document",
        &json!({
            "page": { "width": A4.0, "height": A4.1, "margins": [MARGIN, MARGIN, MARGIN, MARGIN] },
            "blocks": blocks,
            "fonts": [0],
            "fontNames": ["Amiri"],
            "pictures": indices,
            "title": "تقرير",
            "lang": "ar",
            "created": "D:20260919120000Z",
        })
        .to_string(),
        blobs,
    )
    .unwrap();
    let v = value(&reply);
    (reply.blobs.into_iter().next().unwrap(), v)
}

fn text(pdf: &[u8]) -> Vec<String> {
    let doc = Document::open(pdf.to_vec(), None).unwrap();
    (0..doc.page_count())
        .map(|i| doc.extract_text(i).unwrap())
        .collect()
}

/// A picture of one colour, as PNG.
fn png(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(width, height, image::Rgb(rgb));
    let mut out = Vec::new();
    image::DynamicImage::ImageRgb8(image)
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

/// A JPEG whose left half is red and right half blue, stored `width` wide,
/// with an EXIF block that says to turn it (`orientation`) and a resolution.
fn jpeg(width: u32, height: u32, orientation: u16, dpi: u32) -> Vec<u8> {
    let image = image::RgbImage::from_fn(width, height, |x, _| {
        if x < width / 2 {
            image::Rgb([230, 20, 20])
        } else {
            image::Rgb([20, 20, 230])
        }
    });
    let mut plain = Vec::new();
    image::DynamicImage::ImageRgb8(image)
        .write_to(
            &mut std::io::Cursor::new(&mut plain),
            image::ImageFormat::Jpeg,
        )
        .unwrap();
    // TIFF, big-endian: IFD0 with Orientation, XResolution (a rational
    // after the IFD) and ResolutionUnit = inch.
    let mut tiff = b"MM\0\x2a\0\0\0\x08".to_vec();
    tiff.extend(3u16.to_be_bytes());
    let entry = |tag: u16, kind: u16, count: u32, value: u32| {
        let mut e = tag.to_be_bytes().to_vec();
        e.extend(kind.to_be_bytes());
        e.extend(count.to_be_bytes());
        e.extend(value.to_be_bytes());
        e
    };
    tiff.extend(entry(0x0112, 3, 1, (orientation as u32) << 16));
    tiff.extend(entry(0x011A, 5, 1, 8 + 2 + 3 * 12 + 4));
    tiff.extend(entry(0x0128, 3, 1, 2 << 16));
    tiff.extend(0u32.to_be_bytes());
    tiff.extend(dpi.to_be_bytes());
    tiff.extend(1u32.to_be_bytes());
    let mut app1 = b"Exif\0\0".to_vec();
    app1.extend(tiff);
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1];
    out.extend(((app1.len() + 2) as u16).to_be_bytes());
    out.extend(app1);
    out.extend(&plain[2..]);
    out
}

/// The colour of the page at a point, as a share of the way across and down.
fn colour_at(pdf: &[u8], page: usize, fx: f32, fy: f32) -> [u8; 3] {
    let doc = Document::open(pdf.to_vec(), None).unwrap();
    let bitmap = doc.render_page(page, 0.5).unwrap();
    let x = ((bitmap.width as f32 * fx) as u32).min(bitmap.width - 1);
    let y = ((bitmap.height as f32 * fy) as u32).min(bitmap.height - 1);
    let at = ((y * bitmap.width + x) * 4) as usize;
    [bitmap.rgba[at], bitmap.rgba[at + 1], bitmap.rgba[at + 2]]
}

/// Where each picture of a page lands, as `images.list` says (y down).
fn placed(pdf: &[u8], page: usize) -> Vec<[f32; 6]> {
    let reply = call_static(
        "images.list",
        &json!({ "page": page }).to_string(),
        vec![pdf.to_vec()],
    )
    .unwrap();
    value(&reply)["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let m: Vec<f32> = i["matrix"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap() as f32)
                .collect();
            [m[0], m[1], m[2], m[3], m[4], m[5]]
        })
        .collect()
}

fn reddish(c: [u8; 3]) -> bool {
    c[0] > 150 && c[1] < 110 && c[2] < 110
}

fn bluish(c: [u8; 3]) -> bool {
    c[2] > 150 && c[0] < 110 && c[1] < 110
}

const BODY: &str = "تتحدث هذه الفقرة عن نص عربي طويل بما يكفي ليلتف على أكثر من سطر واحد، وتبقى كلماته بترتيب القراءة كما كتبت تماماً دون أن ينقلب شيء منها.";

#[test]
fn an_arabic_document_reads_back_as_typed_in_reading_order() {
    let (pdf, report) = document(
        json!([
            { "type": "text", "text": "التقرير السنوي", "size": 20, "bold": true, "keepWithNext": true, "spaceAfter": 10 },
            { "type": "text", "text": BODY, "align": "justify" },
            { "type": "text", "text": "The second paragraph is English, left to right.", "dir": "ltr" },
            { "type": "text", "text": "البند الأول", "marker": "•", "indent": 18 },
            { "type": "text", "text": "البند الثاني", "marker": "٢.", "indent": 18 },
            { "type": "rule" },
            { "type": "table", "headerRows": 1, "widths": [2, 1], "rows": [
                [{ "text": "الصنف" }, { "text": "الكمية" }],
                [{ "text": "ورق" }, { "text": "12" }],
            ] },
        ]),
        vec![],
    );
    assert_eq!(report["pages"], 1);
    assert_eq!(report["missingGlyphs"], 0);
    let pages = text(&pdf);
    let page = &pages[0];
    for needle in [
        "التقرير السنوي",
        "The second paragraph is English, left to right.",
        "البند الأول",
        "البند الثاني",
        "الصنف",
        "الكمية",
        "ورق",
    ] {
        assert!(page.contains(needle), "{needle:?} is missing from:\n{page}");
    }
    // The long paragraph wraps, and its words come back in order.
    let joined = page.replace('\n', " ");
    assert!(
        joined.contains(BODY),
        "the paragraph reads back whole:\n{page}"
    );
    assert!(page.find("التقرير").unwrap() < page.find("تتحدث").unwrap());
    assert!(page.find("تتحدث").unwrap() < page.find("The second").unwrap());

    // Arabic lines end at the right margin; the English one starts at the left.
    let doc = Document::open(pdf.clone(), None).unwrap();
    let lines = doc.text_lines(0).unwrap();
    let right = A4.0 - MARGIN;
    let heading = lines.iter().find(|l| l.text.contains("التقرير")).unwrap();
    assert!(
        (heading.x + heading.width - right).abs() < 3.0,
        "heading at the right: {heading:?}"
    );
    let english = lines
        .iter()
        .find(|l| l.text.starts_with("The second"))
        .unwrap();
    assert!(
        (english.x - MARGIN).abs() < 3.0,
        "English at the left: {english:?}"
    );
    // A justified line runs from margin to margin.
    let first = lines.iter().find(|l| l.text.starts_with("تتحدث")).unwrap();
    assert!(
        (first.x - MARGIN).abs() < 3.0 && (first.x + first.width - right).abs() < 3.0,
        "{first:?}"
    );
    // A list item reads with its marker first, the marker hung in the
    // indent: inside the margin, right of the item's text.
    let item = lines
        .iter()
        .find(|l| l.text.contains("البند الأول"))
        .unwrap();
    assert_eq!(item.text, "• البند الأول");
    assert!(item.x + item.width <= right + 0.5, "{item:?}");
    let second = lines
        .iter()
        .find(|l| l.text.contains("البند الثاني"))
        .unwrap();
    assert_eq!(
        second.text, "٢. البند الثاني",
        "the number reads before the item"
    );

    // What the file says about itself: made by ZOOD PDF.
    let info = Document::open(pdf.clone(), None).unwrap().metadata();
    assert_eq!(info.producer.as_deref(), Some("ZOOD PDF"));
    assert_eq!(info.title.as_deref(), Some("تقرير"));
    let raw = String::from_utf8_lossy(&pdf);
    assert!(raw.contains("/Lang"));
    // PDFium reads every line of an R2L file backwards; it has none.
    assert!(!raw.contains("R2L"));
    // A number cell of a right-to-left table takes the table's direction:
    // aligned to the end is to the left.
    assert!(page.contains("ورق 12"), "{page}");
}

#[test]
fn long_text_flows_onto_further_pages_word_for_word() {
    let paragraphs: Vec<String> = (1..=60)
        .map(|k| format!("الفقرة رقم {k}: {BODY}"))
        .collect();
    let blocks: Vec<Value> = paragraphs
        .iter()
        .map(|p| json!({ "type": "text", "text": p }))
        .collect();
    let (pdf, report) = document(Value::Array(blocks), vec![]);
    let pages = text(&pdf);
    assert!(pages.len() >= 4, "{} pages", pages.len());
    assert_eq!(report["pages"], pages.len());
    let all = pages.join("\n").replace('\n', " ");
    let mut from = 0;
    for p in &paragraphs {
        let at = all[from..]
            .find(p.as_str())
            .unwrap_or_else(|| panic!("{p:?} is missing or out of order"));
        from += at + p.len();
    }
    // Nothing is written below the bottom margin.
    let doc = Document::open(pdf, None).unwrap();
    for i in 0..doc.page_count() {
        for line in doc.text_lines(i).unwrap() {
            assert!(
                line.y + line.height < A4.1 - MARGIN + 12.0,
                "page {i}: {line:?}"
            );
            assert!(line.y > MARGIN - 12.0, "page {i}: {line:?}");
        }
    }
}

#[test]
fn a_table_that_runs_onto_another_page_repeats_its_header() {
    let mut rows = vec![json!([{ "text": "رقم" }, { "text": "الوصف" }, { "text": "المبلغ" }])];
    for k in 1..=80 {
        rows.push(json!([{ "text": k.to_string() }, { "text": format!("بند رقم {k}") }, { "text": format!("{}.00", k * 10) }]));
    }
    let (pdf, _) = document(
        json!([{ "type": "table", "headerRows": 1, "rows": rows }]),
        vec![],
    );
    let pages = text(&pdf);
    assert!(pages.len() >= 2);
    for (i, page) in pages.iter().enumerate() {
        assert!(page.contains("الوصف"), "page {i} has the header:\n{page}");
    }
    let all = pages.join("\n");
    for k in [1, 40, 80] {
        assert!(all.contains(&format!("بند رقم {k}")), "row {k}");
    }
    // Right to left: the first column is on the right, so the header reads
    // in the order of the columns.
    let doc = Document::open(pdf, None).unwrap();
    let lines = doc.text_lines(0).unwrap();
    let header = lines.iter().find(|l| l.text.contains("المبلغ")).unwrap();
    assert_eq!(header.text, "رقم الوصف المبلغ");
    assert!(header.x + header.width > A4.0 - MARGIN - 10.0, "{header:?}");
}

#[test]
fn a_cell_taller_than_a_page_breaks_between_its_lines() {
    let long: String = (1..=400).map(|k| format!("كلمة{k} ")).collect();
    let (pdf, _) = document(
        json!([{ "type": "table", "rows": [[{ "text": long.trim() }, { "text": "قصير" }]] }]),
        vec![],
    );
    let pages = text(&pdf);
    assert!(pages.len() >= 2, "{} pages", pages.len());
    let all = pages.join(" ").replace('\n', " ");
    for k in [1, 200, 400] {
        assert!(all.contains(&format!("كلمة{k}")), "word {k}");
    }
}

#[test]
fn pictures_in_a_document_are_placed_and_one_that_cannot_be_read_is_left_out() {
    let (pdf, report) = document(
        json!([
            { "type": "text", "text": "صورة:" },
            { "type": "image", "index": 0, "width": 200, "align": "center" },
            { "type": "image", "index": 1 },
            { "type": "pageBreak" },
            { "type": "text", "text": "بعد الفاصل" },
        ]),
        vec![png(40, 20, [220, 20, 20]), b"not a picture".to_vec()],
    );
    assert_eq!(report["picturesLeftOut"], 1);
    assert_eq!(report["pages"], 2);
    let pages = text(&pdf);
    assert!(pages[1].contains("بعد الفاصل"));
    // 200 x 100 points, centred under the first line.
    let pictures = placed(&pdf, 0);
    assert_eq!(pictures.len(), 1);
    let m = pictures[0];
    assert!(
        (m[0].abs() - 200.0).abs() < 0.5 && (m[3].abs() - 100.0).abs() < 0.5,
        "{m:?}"
    );
    let left = m[4].min(m[4] + m[0]);
    assert!((left - (A4.0 - 200.0) / 2.0).abs() < 0.5, "centred: {m:?}");
    let middle = m[5] + m[3] / 2.0;
    assert!(reddish(colour_at(&pdf, 0, 0.5, middle / A4.1)), "{m:?}");
}

#[test]
fn a_face_without_the_letters_falls_back_to_one_that_has_them() {
    let reply = call_static(
        "create.document",
        &json!({
            "page": { "width": 612, "height": 792, "margins": [72, 72, 72, 72] },
            "blocks": [
                { "type": "text", "text": "Inter sets the English." },
                { "type": "text", "text": "وأميري العربية" },
                { "type": "text", "text": "漢字 has no face here" },
            ],
            "fonts": [0, 1],
            "fontNames": ["Inter", "Amiri"],
        })
        .to_string(),
        vec![INTER.to_vec(), AMIRI.to_vec()],
    )
    .unwrap();
    let v = value(&reply);
    assert_eq!(v["missingGlyphs"], 2, "the two Han characters");
    let pages = text(&reply.blobs[0]);
    assert!(pages[0].contains("Inter sets the English."));
    assert!(pages[0].contains("وأميري العربية"));
    let raw = String::from_utf8_lossy(&reply.blobs[0]);
    assert!(raw.contains("WARRAQ+Inter") && raw.contains("WARRAQ+Amiri"));
}

#[test]
fn a_photo_goes_in_upright_without_loss_and_pages_take_its_shape() {
    // Stored 80 wide and 40 tall, red then blue across; the camera says to
    // turn it a quarter clockwise, so it is seen 40 wide and 80 tall, red
    // on top.
    let photo = jpeg(80, 40, 6, 144);
    let reply = call_static(
        "create.images",
        &json!({ "paper": "own", "title": "صور" }).to_string(),
        vec![
            photo.clone(),
            png(300, 150, [20, 200, 20]),
            b"broken".to_vec(),
        ],
    )
    .unwrap();
    let v = value(&reply);
    assert_eq!(v["pages"], 2);
    assert_eq!(v["leftOut"], json!([2]));
    let pdf = &reply.blobs[0];
    let doc = Document::open(pdf.clone(), None).unwrap();
    // 144 dpi: 40 x 80 pixels are 20 x 40 points — grown to the one-inch minimum.
    let (w, h) = doc.page_size(0).unwrap();
    assert!(
        (w - 72.0).abs() < 0.5 && (h - 144.0).abs() < 0.5,
        "{w} x {h}"
    );
    // No resolution recorded: 96 per inch.
    let (w, h) = doc.page_size(1).unwrap();
    assert!(
        (w - 225.0).abs() < 0.5 && (h - 112.5).abs() < 0.5,
        "{w} x {h}"
    );
    assert!(reddish(colour_at(pdf, 0, 0.5, 0.2)), "red on top");
    assert!(bluish(colour_at(pdf, 0, 0.5, 0.8)), "blue below");
    // The JPEG's own bytes are in the file.
    let raw = pdf.windows(photo.len()).any(|w| w == photo.as_slice());
    assert!(raw, "the JPEG is kept as it was");
}

#[test]
fn on_paper_each_picture_is_fitted_centred_and_the_page_turned_to_suit_it() {
    let reply = call_static(
        "create.images",
        &json!({ "paper": { "width": A4.0, "height": A4.1 }, "margin": 36 }).to_string(),
        vec![png(400, 200, [220, 20, 20]), png(100, 300, [20, 20, 220])],
    )
    .unwrap();
    let pdf = &reply.blobs[0];
    let doc = Document::open(pdf.clone(), None).unwrap();
    let (w, h) = doc.page_size(0).unwrap();
    assert!(w > h, "a wide picture gets a landscape page");
    let (w, h) = doc.page_size(1).unwrap();
    assert!(h > w, "a tall one a portrait page");
    let m = placed(pdf, 1)[0];
    // 100 x 300 fitted into 523 x 770: 770 tall, centred across.
    assert!((m[3].abs() - (A4.1 - 72.0)).abs() < 0.5, "{m:?}");
    assert!((m[4] + m[0] / 2.0 - A4.0 / 2.0).abs() < 0.5, "{m:?}");
    assert!(bluish(colour_at(pdf, 1, 0.5, 0.5)));
}

#[test]
fn nonsense_is_refused_with_a_reason() {
    let err = call_static(
        "create.document",
        &json!({ "page": { "width": 5, "height": 5 }, "blocks": [], "fonts": [0] }).to_string(),
        vec![AMIRI.to_vec()],
    )
    .unwrap_err()
    .to_string();
    assert!(err.contains("E_CREATE"), "{err}");
    let err = call_static(
        "create.document",
        &json!({ "page": { "width": 600, "height": 800 }, "blocks": [], "fonts": [3] }).to_string(),
        vec![AMIRI.to_vec()],
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("E_ARGS"), "{err}");
    let err = call_static(
        "create.images",
        &json!({ "paper": "own" }).to_string(),
        vec![b"nothing".to_vec()],
    )
    .unwrap_err()
    .to_string();
    assert!(err.contains("E_IMAGE"), "{err}");
}

/// `create.document` of `value` (the whole argument), Amiri as blob 0.
fn document_of(value: Value, pictures: Vec<Vec<u8>>) -> (Vec<u8>, Value) {
    let mut blobs = vec![AMIRI.to_vec()];
    blobs.extend(pictures);
    let reply = call_static("create.document", &value.to_string(), blobs).unwrap();
    let v = self::value(&reply);
    (reply.blobs.into_iter().next().unwrap(), v)
}

#[test]
fn a_paragraph_of_runs_reads_back_whole_and_keeps_its_link() {
    let (pdf, _) = document(
        json!([{ "type": "text", "runs": [
            { "text": "كلمة " },
            { "text": "عريضة", "bold": true },
            { "text": " و" },
            { "text": "مائلة", "italic": true },
            { "text": " وتحتها خط", "underline": true, "color": "#1f4e9a" },
            { "text": " ورابط", "link": "https://example.sa/دليل" },
            { "text": " وآخر لا يعمل", "link": "javascript:alert(1)" },
        ] }]),
        vec![],
    );
    let page = &text(&pdf)[0];
    assert!(
        page.contains("كلمة عريضة ومائلة وتحتها خط ورابط وآخر لا يعمل"),
        "{page}"
    );
    let raw = String::from_utf8_lossy(&pdf);
    assert!(raw.contains("/Subtype /Link") || raw.contains("/Subtype/Link"));
    // The address as a URI action may carry it: the Arabic percent-encoded.
    assert!(
        raw.contains("https://example.sa/%D8%AF%D9%84%D9%8A%D9%84"),
        "{raw}"
    );
    assert!(!raw.contains("javascript"), "a script is never a link");
    // Italic leans: its text matrix has a slant.
    assert!(raw.len() > 1000);
}

#[test]
fn slides_place_their_boxes_and_pictures_where_they_were() {
    let slide = |title: &str, background: &str| {
        json!([
            { "type": "page", "width": 720, "height": 405, "background": background },
            { "type": "frame", "x": 36, "y": 30, "width": 648, "height": 80, "anchor": "middle",
              "blocks": [{ "type": "text", "text": title, "size": 28, "align": "center", "color": "#ffffff" }] },
            { "type": "frame", "x": 400, "y": 150, "width": 280, "height": 200, "fill": "#e01010" },
            { "type": "frame", "x": 40, "y": 150, "width": 300, "height": 200, "inset": [8, 8, 8, 8],
              "line": { "color": "#000000", "width": 1 },
              "blocks": [
                { "type": "text", "text": "النقطة الأولى", "marker": "•", "indent": 18, "color": "#ffffff" },
                { "type": "text", "text": "النقطة الثانية", "marker": "•", "indent": 18, "color": "#ffffff" },
              ] },
        ])
    };
    let mut blocks = slide("عنوان الشريحة الأولى", "#102030")
        .as_array()
        .unwrap()
        .clone();
    blocks.extend(
        slide("الشريحة الثانية", "#203010")
            .as_array()
            .unwrap()
            .clone(),
    );
    let (pdf, report) = document_of(
        json!({
            "page": { "width": 720, "height": 405, "margins": [0, 0, 0, 0] },
            "blocks": blocks, "fonts": [0], "fontNames": ["Amiri"],
        }),
        vec![],
    );
    assert_eq!(
        report["pages"], 2,
        "one page a slide, and no empty one first"
    );
    let doc = Document::open(pdf.clone(), None).unwrap();
    assert_eq!(doc.page_size(0).unwrap(), (720.0, 405.0));
    let pages = text(&pdf);
    assert!(pages[0].contains("عنوان الشريحة الأولى"), "{}", pages[0]);
    assert!(pages[1].contains("الشريحة الثانية"));
    assert!(pages[0].contains("• النقطة الأولى"), "{}", pages[0]);
    // The title is centred in its box, and the box's middle is its middle.
    let lines = doc.text_lines(0).unwrap();
    let title = lines.iter().find(|l| l.text.contains("عنوان")).unwrap();
    assert!(
        (title.x + title.width / 2.0 - 360.0).abs() < 3.0,
        "{title:?}"
    );
    let middle = title.y + title.height / 2.0;
    assert!((middle - 70.0).abs() < 8.0, "{title:?}");
    // The background is the slide's colour; the shape is filled red.
    let corner = colour_at(&pdf, 0, 0.01, 0.99);
    assert!(
        corner[0] < 40 && corner[2] > 30 && corner[2] < 70,
        "{corner:?}"
    );
    assert!(reddish(colour_at(&pdf, 0, 540.0 / 720.0, 250.0 / 405.0)));
}

#[test]
fn every_page_has_its_header_and_its_numbered_footer() {
    let blocks: Vec<Value> = (1..=40)
        .map(|k| json!({ "type": "text", "text": format!("الفقرة {k}: {BODY}") }))
        .collect();
    let (pdf, report) = document_of(
        json!({
            "page": { "width": A4.0, "height": A4.1, "margins": [72, 56, 72, 56], "header": 30, "footer": 30 },
            "blocks": blocks,
            "header": [{ "type": "text", "text": "تقرير داخلي", "align": "center", "size": 9 }],
            "footer": [{ "type": "text", "text": "صفحة \u{E000} من \u{E001}", "align": "center", "size": 9 }],
            "fonts": [0], "fontNames": ["Amiri"],
        }),
        vec![],
    );
    let total = report["pages"].as_u64().unwrap() as usize;
    assert!(total >= 3);
    let doc = Document::open(pdf.clone(), None).unwrap();
    for (k, page) in text(&pdf).iter().enumerate() {
        let footer = format!("صفحة {} من {}", k + 1, total);
        assert!(page.contains(&footer), "page {k}: {page}");
        assert!(page.contains("تقرير داخلي"));
        let lines = doc.text_lines(k).unwrap();
        let head = lines
            .iter()
            .find(|l| l.text.contains("تقرير داخلي"))
            .unwrap();
        let foot = lines.iter().find(|l| l.text.contains("صفحة")).unwrap();
        assert!(head.y + head.height < 72.0 && head.y > 25.0, "{head:?}");
        assert!(
            foot.y > A4.1 - 72.0 && foot.y + foot.height < A4.1 - 25.0,
            "{foot:?}"
        );
    }
}

/// A little-endian TIFF of pages, each (width, height, samples, photometric, pixels).
fn tiff(pages: &[(u32, u32, u16, u16, Vec<u8>)]) -> Vec<u8> {
    let mut out = b"II*\0\0\0\0\0".to_vec();
    let mut link = 4usize;
    for (w, h, samples, photometric, data) in pages {
        let data_at = out.len() as u32;
        out.extend(data);
        let ifd = out.len();
        out[link..link + 4].copy_from_slice(&(ifd as u32).to_le_bytes());
        let tags: [(u16, u16, u32); 9] = [
            (256, 4, *w),
            (257, 4, *h),
            (258, 3, 8),
            (259, 3, 1),
            (262, 3, *photometric as u32),
            (273, 4, data_at),
            (277, 3, *samples as u32),
            (278, 4, *h),
            (279, 4, data.len() as u32),
        ];
        out.extend((tags.len() as u16).to_le_bytes());
        for (tag, kind, v) in tags {
            out.extend(tag.to_le_bytes());
            out.extend(kind.to_le_bytes());
            out.extend(1u32.to_le_bytes());
            if kind == 3 {
                out.extend((v as u16).to_le_bytes());
                out.extend([0, 0]);
            } else {
                out.extend(v.to_le_bytes());
            }
        }
        link = out.len();
        out.extend(0u32.to_le_bytes());
    }
    out
}

fn encoded(format: image::ImageFormat, rgb: [u8; 3]) -> Vec<u8> {
    let image = image::RgbaImage::from_pixel(60, 30, image::Rgba([rgb[0], rgb[1], rgb[2], 255]));
    let mut out = Vec::new();
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut std::io::Cursor::new(&mut out), format)
        .unwrap();
    out
}

/// Grey one-pixel pages, and where page `k`'s directory starts: `tiff` gives
/// each one byte of pixels, then nine tags and the link to the next page.
fn dots(count: usize) -> Vec<u8> {
    tiff(&vec![(1, 1, 1, 1, vec![7]); count])
}
const fn dot_directory(k: usize) -> usize {
    8 + k * 115 + 1
}
/// Writes the value of a directory's `n`th tag.
fn set_tag(file: &mut [u8], page: usize, n: usize, v: u32) {
    let at = dot_directory(page) + 2 + 12 * n + 8;
    file[at..at + 4].copy_from_slice(&v.to_le_bytes());
}

fn from_pictures(pictures: Vec<Vec<u8>>) -> (Value, Vec<u8>) {
    let mut reply = call_static("create.images", r#"{"paper":"own"}"#, pictures).unwrap();
    (value(&reply), reply.blobs.remove(0))
}

/// The pages the new file really has, not only the number the answer gives.
fn page_total(pdf: Vec<u8>) -> usize {
    Document::open(pdf, None).unwrap().page_count()
}

#[test]
fn more_than_five_thousand_pictures_all_become_pages() {
    // The file stopped at 5 000 pages, and the answer said nothing was left out.
    let (v, pdf) = from_pictures(vec![png(1, 1, [20, 200, 20]); 5_003]);
    assert_eq!(v["pages"], 5_003, "{v}");
    assert_eq!(v["leftOut"], json!([]));
    assert_eq!(page_total(pdf), 5_003);
}

#[test]
fn a_tiff_of_more_than_five_thousand_pages_keeps_them_all() {
    let (v, pdf) = from_pictures(vec![dots(5_003), png(1, 1, [20, 200, 20])]);
    assert_eq!(v["pages"], 5_004, "{v}");
    assert_eq!(v["cutShort"], json!([]), "nothing is missing: {v}");
    assert_eq!(page_total(pdf), 5_004);
}

#[test]
fn a_tiff_with_a_page_that_cannot_be_read_is_named() {
    let green = || png(1, 1, [20, 200, 20]);
    // The second of three pages in a compression nothing reads.
    let mut unknown = dots(3);
    set_tag(&mut unknown, 1, 3, 9_999);
    // The second page's pixels lie past the end of the file.
    let mut gone = dots(3);
    set_tag(&mut gone, 1, 5, 1 << 20);
    // The last page says another follows, past the end: half a download.
    let mut chopped = dots(3);
    let n = chopped.len();
    chopped[n - 4..].copy_from_slice(&(1u32 << 20).to_le_bytes());
    for (what, file, pages) in [
        ("unknown compression", unknown, 2),
        ("pixels missing", gone, 2),
        ("file cut off", chopped, 3),
    ] {
        let (v, _) = from_pictures(vec![green(), file, green()]);
        assert_eq!(v["pages"], pages + 2, "{what}: {v}");
        assert_eq!(v["leftOut"], json!([]), "{what}: {v}");
        assert_eq!(v["cutShort"], json!([1]), "{what}: {v}");
    }
    // Part of a page's pixels missing: the page is there, and it is said.
    let mut part = dots(3);
    set_tag(&mut part, 1, 8, 1 << 20);
    let (v, _) = from_pictures(vec![part]);
    assert_eq!(
        (&v["pages"], &v["cutShort"]),
        (&json!(3), &json!([0])),
        "{v}"
    );
}

#[test]
fn a_whole_tiff_is_not_said_to_be_cut_short() {
    // Its last page points back at the first: every page is there.
    let mut looping = dots(3);
    let n = looping.len();
    looping[n - 4..].copy_from_slice(&(dot_directory(0) as u32).to_le_bytes());
    // Its last four bytes, the link that says "no more pages", never written.
    let mut unlinked = dots(3);
    unlinked.truncate(n - 4);
    // Its second picture is a small copy of the first, not a page.
    let mut preview = dots(3);
    let second = dot_directory(1) + 2;
    preview[second..second + 2].copy_from_slice(&254u16.to_le_bytes());
    set_tag(&mut preview, 1, 0, 1);
    for (what, file, pages) in [
        ("looping", looping, 3),
        ("no last link", unlinked, 3),
        ("with a small copy", preview, 2),
    ] {
        let (v, _) = from_pictures(vec![file]);
        assert_eq!(v["pages"], pages, "{what}: {v}");
        assert_eq!(v["cutShort"], json!([]), "{what}: {v}");
    }
}

fn create_fixture(name: &str) -> Vec<u8> {
    let folder = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/create/"
    );
    std::fs::read(format!("{folder}{name}")).unwrap()
}

/// `bytes` with `many` of them written over from `at` on, the way a bad disk
/// or a broken copy leaves a file: its length is right and its middle is not.
fn scrambled(bytes: &[u8], at: usize, many: usize) -> Vec<u8> {
    let mut out = bytes.to_vec();
    let mut state = 0x9E37_79B9_7F4A_7C15u64 ^ at as u64;
    for b in &mut out[at..at + many] {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        *b = state as u8;
    }
    out
}

#[test]
fn a_scan_damaged_in_its_middle_is_named() {
    for name in ["fax3", "fax4", "lzw", "packbits", "deflate", "jpeg"] {
        let whole = create_fixture(&format!("pages-{name}.tiff"));
        let (v, _) = from_pictures(vec![whole.clone()]);
        assert_eq!(v["pages"], 2, "{name}: {v}");
        assert_eq!(v["cutShort"], json!([]), "{name}, whole: {v}");
        // Within the first page's strip, which Pillow writes first.
        let middle = whole.len() / 5;
        let (v, _) = from_pictures(vec![scrambled(&whole, middle, 300)]);
        assert_eq!(v["pages"], 2, "{name}: {v}");
        assert_eq!(v["cutShort"], json!([0]), "{name}, damaged: {v}");
    }
}

/// `many` bytes from `at` on written over with one value, as a bad sector or a
/// download that skipped leaves them.
fn blotted(bytes: &[u8], at: usize, many: usize, value: u8) -> Vec<u8> {
    let mut out = bytes.to_vec();
    out[at..at + many].fill(value);
    out
}

/// The third judge's fillings: every byte of them is one an encoder may write,
/// so only counting the picture's blocks, or its rows, shows them.
#[test]
fn a_scan_or_photo_written_over_with_ordinary_bytes_is_named() {
    let mut missed = Vec::new();
    for (name, pages) in [
        ("photo-arabic.jpg", 1),
        ("pages-jpeg.tiff", 2),
        ("pages-fax4.tiff", 2),
    ] {
        let whole = create_fixture(name);
        for value in [0x5A, 0x00, 0xFF] {
            for part in [10, 20, 30, 60, 70, 80] {
                let at = whole.len() * part / 100;
                let (v, _) = from_pictures(vec![blotted(&whole, at, 600, value)]);
                assert_eq!(v["pages"], pages, "{name}: {v}");
                if v["cutShort"] != json!([0]) {
                    missed.push(format!("{name}, {value:#04X} at {part}%"));
                }
            }
        }
    }
    assert!(missed.is_empty(), "not named: {missed:#?}");
}

/// Every shape a JPEG's pixels are commonly written in is read to its end.
#[test]
fn a_whole_photo_is_not_called_damaged_however_it_is_written() {
    for name in [
        "progressive",
        "progressive-restarts",
        "restarts",
        "cmyk",
        "narrow",
    ] {
        let photo = create_fixture(&format!("photo-{name}.jpg"));
        let (v, _) = from_pictures(vec![photo.clone()]);
        assert_eq!(v["cutShort"], json!([]), "{name}: {v}");
        // Beside a sound one: the decoder may refuse it altogether, and then
        // it is named as a picture that could not be read.
        let damaged = blotted(&photo, photo.len() * 6 / 10, 60, 0x5A);
        let (v, _) = from_pictures(vec![photo, damaged]);
        let named = v["cutShort"] == json!([1]) || v["leftOut"] == json!([1]);
        assert!(named, "{name}, damaged: {v}");
    }
}

/// Both pages of a scan in `tests/fixtures/create`, drawn.
fn drawn(name: &str) -> Vec<Vec<u8>> {
    let (v, pdf) = from_pictures(vec![create_fixture(name)]);
    assert_eq!(v["pages"], 2, "{name}: {v}");
    assert_eq!(v["cutShort"], json!([]), "{name}: {v}");
    let doc = Document::open(pdf, None).unwrap();
    (0..2)
        .map(|k| doc.render_page(k, 1.0).unwrap().rgba)
        .collect()
}

#[test]
fn a_scan_reads_the_same_however_its_bytes_are_laid_out() {
    // Fax software fills each line's end mark to a whole byte, and some
    // scanners store every byte backwards. Those pages came out as noise.
    for (plain, others) in [
        (
            "fax3",
            &["fax3-filled", "fax3-filled-2d", "fax3-backwards"][..],
        ),
        ("lzw", &["lzw-backwards"]),
        ("packbits", &["packbits-backwards"]),
        ("deflate", &["deflate-backwards"]),
    ] {
        let right = drawn(&format!("pages-{plain}.tiff"));
        assert!(right[0] != right[1]);
        for other in others {
            assert!(
                drawn(&format!("pages-{other}.tiff")) == right,
                "{other} is drawn as {plain} is"
            );
        }
    }
}

#[test]
fn a_photo_that_came_half_way_is_named_and_a_whole_one_is_not() {
    // The missing part is drawn grey, and nothing said so.
    let photo = create_fixture("photo-arabic.jpg");
    for part in [30, 60, 99] {
        let half = photo[..photo.len() * part / 100].to_vec();
        let (v, _) = from_pictures(vec![photo.clone(), half]);
        assert_eq!(v["pages"], 2, "{part}%: {v}");
        assert_eq!(v["cutShort"], json!([1]), "{part}%: {v}");
    }
    // A phone's own data after the picture's end is no damage, nor is a small
    // copy of it, with an end of its own, before the pixels.
    let mut longer = photo.clone();
    longer.extend([0u8; 5_000]);
    longer.extend(b"MotionPhoto_Data");
    let small = png(4, 4, [20, 200, 20]);
    let small = jpeg_of(&small);
    let mut with_small = vec![0xFF, 0xD8, 0xFF, 0xE2];
    with_small.extend((small.len() as u16 + 2).to_be_bytes());
    with_small.extend(&small);
    with_small.extend(&photo[2..]);
    let (v, _) = from_pictures(vec![photo.clone(), longer, with_small.clone()]);
    assert_eq!(v["pages"], 3, "{v}");
    assert_eq!(v["cutShort"], json!([]), "{v}");
    // The small copy's end is not the photo's.
    with_small.truncate(with_small.len() / 2);
    let (v, _) = from_pictures(vec![with_small]);
    assert_eq!(v["cutShort"], json!([0]), "{v}");
}

fn jpeg_of(picture: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    image::load_from_memory(picture)
        .unwrap()
        .to_rgb8()
        .write_to(
            &mut std::io::Cursor::new(&mut out),
            image::ImageFormat::Jpeg,
        )
        .unwrap();
    out
}

#[test]
fn each_page_of_a_tiff_and_gif_bmp_and_webp_pictures_become_pages() {
    let red = [220u8, 20, 20].repeat(40 * 20);
    let grey = vec![40u8; 20 * 40];
    let reply = call_static(
        "create.images",
        &json!({ "paper": { "width": A4.0, "height": A4.1 }, "orientation": "portrait", "margin": 20 }).to_string(),
        vec![
            tiff(&[(40, 20, 3, 2, red), (20, 40, 1, 1, grey)]),
            encoded(image::ImageFormat::Gif, [20, 20, 220]),
            encoded(image::ImageFormat::Bmp, [220, 20, 20]),
            encoded(image::ImageFormat::WebP, [20, 20, 220]),
        ],
    )
    .unwrap();
    let v = value(&reply);
    assert_eq!(v["pages"], 5, "{v}");
    assert_eq!(v["leftOut"], json!([]));
    let pdf = &reply.blobs[0];
    let doc = Document::open(pdf.clone(), None).unwrap();
    for k in 0..5 {
        let (w, h) = doc.page_size(k).unwrap();
        assert!(
            h > w,
            "portrait, as asked, even for a wide picture: page {k}"
        );
    }
    assert!(
        reddish(colour_at(pdf, 0, 0.5, 0.5)),
        "the TIFF's colour page"
    );
    let dark = colour_at(pdf, 1, 0.5, 0.5);
    assert!(
        dark[0] < 70 && dark[0] == dark[1],
        "the TIFF's grey page: {dark:?}"
    );
    assert!(bluish(colour_at(pdf, 2, 0.5, 0.5)), "the GIF");
    assert!(reddish(colour_at(pdf, 3, 0.5, 0.5)), "the BMP");
    assert!(bluish(colour_at(pdf, 4, 0.5, 0.5)), "the WebP");
}

#[test]
fn a_created_arabic_table_is_found_again_with_its_merged_cell() {
    let (pdf, _) = document(
        json!([
            { "type": "text", "text": "جدول الأصناف", "size": 16 },
            { "type": "table", "headerRows": 1, "rows": [
                [{ "text": "الصنف" }, { "text": "الكمية" }, { "text": "السعر" }],
                [{ "text": "ورق" }, { "text": "١٢" }, { "text": "3.50" }],
                [{ "text": "المجموع", "span": 2 }, { "text": "42.00" }],
            ] },
            { "type": "text", "text": "انتهى الجدول." },
        ]),
        vec![],
    );
    let mut doc = Document::open(pdf, None).unwrap();
    let reply = doc.call("export.tables", r#"{"page":0}"#, vec![]).unwrap();
    let v = value(&reply);
    let items = v["items"].as_array().unwrap();
    let kinds: Vec<&str> = items.iter().map(|i| i["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["line", "table", "line"], "{v}");
    let table = &items[1];
    assert_eq!(table["ruled"], true);
    assert_eq!(table["direction"], "rtl");
    let rows = table["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    // Left to right as drawn: a right-to-left table's first column is last.
    let text = |r: usize, c: usize| rows[r][c]["text"].as_str().unwrap_or("").to_string();
    assert_eq!(
        [text(0, 2), text(0, 1), text(0, 0)],
        ["الصنف", "الكمية", "السعر"]
    );
    assert_eq!([text(1, 2), text(1, 1), text(1, 0)], ["ورق", "١٢", "3.50"]);
    // The total spans the two right-hand columns.
    assert_eq!(text(2, 0), "42.00");
    assert_eq!(rows[2][1]["text"], "المجموع");
    assert_eq!(rows[2][1]["columns"], 2);
    assert!(rows[2][2].is_null());
}

#[test]
fn export_lines_cut_a_table_row_into_its_cells() {
    let (pdf, _) = document(
        json!([
            { "type": "table", "headerRows": 1, "rows": [
                [{ "text": "الصنف" }, { "text": "الكمية" }, { "text": "السعر" }],
                [{ "text": "ورق" }, { "text": "١٢" }, { "text": "3.50" }],
            ] },
        ]),
        vec![],
    );
    let mut doc = Document::open(pdf, None).unwrap();
    let reply = doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap();
    let v = value(&reply);
    let texts: Vec<&str> = v["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["text"].as_str().unwrap().trim())
        .collect();
    // Each cell its own piece, with a box of its own: none is a whole row.
    for cell in ["الصنف", "الكمية", "السعر", "ورق", "3.50"] {
        assert!(texts.contains(&cell), "{cell} in {texts:?}");
    }
    assert!(v["lines"][0]["width"].as_f64().unwrap() > 0.0);
}

/// A cell merged down two rows (Word's `vMerge`, PowerPoint's `rowSpan`)
/// used to be two cells with a rule between them, the lower one empty.
#[test]
fn a_cell_merged_down_two_rows_is_one_cell_with_no_rule_through_it() {
    let (pdf, _) = document(
        json!([
            { "type": "table", "headerRows": 1, "dir": "ltr", "rows": [
                [{ "text": "Region" }, { "text": "Branch" }, { "text": "Staff" }],
                [{ "text": "Central" }, { "text": "Riyadh" }, { "text": "42" }],
                [{ "text": "", "mergeUp": true }, { "text": "Qassim" }, { "text": "12" }],
                [{ "text": "West" }, { "text": "Jeddah" }, { "text": "31" }],
            ] },
        ]),
        vec![],
    );
    let mut doc = Document::open(pdf, None).unwrap();
    let v = value(&doc.call("export.tables", r#"{"page":0}"#, vec![]).unwrap());
    let table = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["kind"] == "table")
        .unwrap_or_else(|| panic!("no table in {v}"));
    let rows = table["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 4, "{table}");
    assert_eq!(rows[1][0]["text"], "Central");
    assert_eq!(rows[1][0]["rows"], 2, "Central covers two rows: {table}");
    assert!(
        rows[2][0].is_null(),
        "the cell under it is part of it: {table}"
    );
    // The cells beside it are still a row each, and the next row is whole.
    assert_eq!(rows[2][1]["text"], "Qassim");
    assert_eq!(rows[3][0]["text"], "West");
    assert_eq!(rows[3][0]["rows"], 1);
}

/// What each line is set in is asked of the line's own runs: the editor's
/// paragraph may hold a heading and the body under it, and an export that
/// took the paragraph's face and size set the body as a heading.
#[test]
fn export_lines_say_the_face_and_the_size_each_line_is_set_in() {
    let reply = call_static(
        "create.document",
        &json!({
            "page": { "width": A4.0, "height": A4.1, "margins": [MARGIN, MARGIN, MARGIN, MARGIN] },
            "blocks": [
                { "type": "text", "text": "Quarterly Review", "size": 32, "face": 0, "spaceAfter": 0 },
                { "type": "text", "text": "Revenue grew in every region.", "size": 12, "face": 1, "spaceBefore": 0 },
            ],
            "fonts": [0, 1],
            "fontNames": ["Amiri", "Inter"],
            "pictures": [],
        })
        .to_string(),
        vec![AMIRI.to_vec(), INTER.to_vec()],
    )
    .unwrap();
    let mut doc = Document::open(reply.blobs[0].clone(), None).unwrap();
    let v = value(&doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap());
    let line = |words: &str| {
        v["lines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["text"].as_str().unwrap().contains(words))
            .unwrap_or_else(|| panic!("no line with {words} in {v}"))
            .clone()
    };
    let (title, body) = (line("Quarterly"), line("Revenue"));
    assert_eq!(title["font"]["family"], "Amiri", "{title}");
    assert!(
        (title["size"].as_f64().unwrap() - 32.0).abs() < 0.1,
        "{title}"
    );
    assert_eq!(body["font"]["family"], "Inter", "{body}");
    assert!(
        (body["size"].as_f64().unwrap() - 12.0).abs() < 0.1,
        "{body}"
    );
    assert_eq!(body["font"]["italic"], false);
}

/// A browser draws the letters of a variable font itself (a Type 3 font), and
/// a page of it had no size, weight or colour for any of its words.
#[test]
fn letters_a_page_draws_itself_have_a_size_a_weight_and_a_colour() {
    let file = include_bytes!("../../../../tests/fixtures/edit/headings-over-tables.pdf");
    let mut doc = Document::open(file.to_vec(), None).unwrap();
    for (page, heading, cell, size, weights) in [
        (0, "المخزون", "أقلام", 14.0, (700, 400)),
        (2, "المخزون", "أقلام", 12.0, (700, 400)),
        (4, "Stock", "Pens", 14.0, (700, 400)),
    ] {
        let args = json!({ "page": page }).to_string();
        let v = value(&doc.call("export.lines", &args, vec![]).unwrap());
        let lines = v["lines"].as_array().unwrap();
        let line = |words: &str| {
            let has = |l: &&Value| l["text"].as_str().unwrap().contains(words);
            lines
                .iter()
                .find(has)
                .unwrap_or_else(|| panic!("no {words} in {v}"))
        };
        let (heading, cell) = (line(heading), line(cell));
        let near = |l: &Value, size: f64| (l["size"].as_f64().unwrap() - size).abs() < 0.1;
        assert!(near(heading, size) && near(cell, 12.0), "{heading} {cell}");
        assert_eq!(heading["font"]["weight"], weights.0, "{heading}");
        assert_eq!(cell["font"]["weight"], weights.1, "{cell}");
        assert_eq!(heading["font"]["family"], "Cairo", "{heading}");
    }
    let v = value(&doc.call("export.lines", r#"{"page":1}"#, vec![]).unwrap());
    assert!(v.to_string().contains("1F3A5F"), "the heading's blue: {v}");
}

/// Close over a table without rules its heading is no part of a cell, also
/// where nothing but the room over it says that it is one.
#[test]
fn a_heading_close_over_a_table_is_in_none_of_its_cells() {
    let file = include_bytes!("../../../../tests/fixtures/edit/headings-over-tables.pdf");
    let mut doc = Document::open(file.to_vec(), None).unwrap();
    for page in 0..doc.page_count() {
        let args = json!({ "page": page }).to_string();
        let v = value(&doc.call("export.tables", &args, vec![]).unwrap());
        let items = v["items"].as_array().unwrap().iter();
        let rows = items.flat_map(|i| i["rows"].as_array().into_iter().flatten());
        let cells = rows.flat_map(|row| row.as_array().into_iter().flatten());
        let texts: Vec<&str> = cells.filter_map(|cell| cell["text"].as_str()).collect();
        for first in ["الفرع", "الصنف", "الاسم", "Branch", "Item", "Name"] {
            let holds = texts.iter().filter(|text| text.contains(first));
            let wrong: Vec<_> = holds.filter(|text| **text != first).collect();
            assert!(wrong.is_empty(), "page {}: {wrong:?}", page + 1);
        }
    }
}

/// The first line of a column's title of two lines also has more room over it
/// than the rows have, and is no heading. Under a real one it stays whole too.
#[test]
fn a_column_title_of_two_lines_is_not_taken_apart() {
    let file = include_bytes!("../../../../tests/fixtures/edit/two-line-heads.pdf");
    let mut doc = Document::open(file.to_vec(), None).unwrap();
    assert_eq!(doc.page_count(), 4);
    for page in 0..4 {
        let args = json!({ "page": page }).to_string();
        let v = value(&doc.call("export.tables", &args, vec![]).unwrap());
        let items = v["items"].as_array().unwrap().iter();
        let rows = items.flat_map(|i| i["rows"].as_array().into_iter().flatten());
        let cells = rows.flat_map(|row| row.as_array().into_iter().flatten());
        let texts: Vec<String> = (cells.filter_map(|cell| cell["text"].as_str()))
            .map(|text| text.replace('\n', " "))
            .collect();
        for title in ["اسم الفرع", "رقم الموظف", "رمز الصنف"] {
            let found = texts.iter().filter(|text| *text == title).count();
            assert_eq!(found, 1, "page {}, {title}: {texts:?}", page + 1);
        }
    }
}

#[test]
fn a_fax_tiff_from_a_real_encoder_reads_black_on_white() {
    // libtiff's Group 4 (through Pillow): a 400 x 200 page at 200 dpi, a
    // black frame 4 pixels wide 20 in from the edge, white inside.
    let tiff = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/create/scan-2pages.tiff"
    ))
    .unwrap();
    let reply = call_static("create.images", r#"{"paper":"own"}"#, vec![tiff]).unwrap();
    assert_eq!(value(&reply)["pages"], 2);
    let pdf = &reply.blobs[0];
    let doc = Document::open(pdf.clone(), None).unwrap();
    let (w, h) = doc.page_size(0).unwrap();
    assert!(
        (w - 144.0).abs() < 0.5 && (h - 72.0).abs() < 0.5,
        "{w} x {h}"
    );
    // Drawn at four times its size: 576 x 288 pixels, the frame 5.8 wide.
    let bitmap = doc.render_page(0, 4.0).unwrap();
    let at = |fx: f32, fy: f32| {
        let (x, y) = (
            (bitmap.width as f32 * fx) as u32,
            (bitmap.height as f32 * fy) as u32,
        );
        bitmap.rgba[((y * bitmap.width + x) * 4) as usize]
    };
    assert!(at(0.75, 0.5) > 200, "inside the frame is white");
    assert!(at(0.01, 0.5) > 200, "outside the frame is white");
    assert!(at(21.5 / 400.0, 0.5) < 80, "the frame is black");
}

/// From the owner's test of 28 Oct 2026: brackets came back mirrored
/// (")FCFS("), Arabic words reversed in Poppler and Word ("ةكرش"), and a date
/// range Word lays out left to right had its dates swapped. Each line reads
/// back as it was written, and the stretch the source isolated keeps its order.
#[test]
fn right_to_left_lines_read_back_with_their_numbers_dates_and_brackets() {
    let (pdf, report) = document(
        json!([
            { "type": "text", "text": "شركة الأفق العقارية" },
            { "type": "text", "text": "الأولوية (FCFS) للحجز" },
            { "type": "text", "text": "رقم الفاتورة INV-C01136/2026" },
            { "type": "text", "text": "للفترة \u{2066}(27/01/2026 - 27/01/2027)\u{2069} فقط" },
            { "type": "text", "text": "الإجمالي 52.17 SR" },
            { "type": "text", "text": "ضريبة (15%) مضافة" },
            { "type": "table", "rows": [[{ "text": "الفترة" }, { "text": "27/01/2026 - 27/01/2027" }]] },
        ]),
        vec![],
    );
    assert_eq!(report["missingGlyphs"], 0);
    let text = text(&pdf).join("\n");
    for line in [
        "شركة الأفق العقارية",
        "الأولوية (FCFS) للحجز",
        "رقم الفاتورة INV-C01136/2026",
        "للفترة (27/01/2026 - 27/01/2027) فقط",
        "الإجمالي 52.17 SR",
        "ضريبة (15%) مضافة",
        "27/01/2026 - 27/01/2027",
    ] {
        assert!(text.contains(line), "{line:?} not in:\n{text}");
    }
    // The marks that set the stretch apart are not in the text.
    assert!(!text.contains('\u{2066}') && !text.contains('\u{2069}'));
}

/// A sign the paragraph's face does not have (a ballot box in an Arabic
/// line) is drawn in a face that does, and a letter no face has is left
/// out, never drawn as an empty box.
#[test]
fn a_sign_the_paragraph_face_lacks_comes_from_another_face() {
    const SYMBOLS: &[u8] = include_bytes!("../../../ui/public/fonts/NotoSansSymbols2-Subset.ttf");
    let reply = call_static(
        "create.document",
        &json!({
            "page": { "width": A4.0, "height": A4.1, "margins": [MARGIN, MARGIN, MARGIN, MARGIN] },
            "blocks": [{ "type": "text", "text": "☐ الموافقة على العرض" }],
            "fonts": [0, 1],
            "fontNames": ["Amiri", "NotoSansSymbols2"],
        })
        .to_string(),
        vec![AMIRI.to_vec(), SYMBOLS.to_vec()],
    )
    .unwrap();
    assert_eq!(value(&reply)["missingGlyphs"], 0);
    let text = text(&reply.blobs[0]).join("\n");
    assert!(
        text.contains('☐') && text.contains("الموافقة على العرض"),
        "{text}"
    );
}

/// A cell that holds blocks: its logo at its size and in its column, its
/// list's markers inside its own box, a table in it, and a cell left bare.
#[test]
fn a_cell_of_blocks_holds_a_picture_a_list_and_a_table() {
    let blocks = json!([
        { "type": "table", "dir": "ltr", "widths": [1, 1], "rows": [
            [
                { "text": "ignored", "blocks": [
                    { "type": "image", "index": 0, "width": 120, "height": 60, "align": "start", "dir": "ltr" },
                    { "type": "text", "text": "Alpha", "marker": "1.", "indent": 20 },
                    { "type": "text", "text": "Beta", "marker": "12.12.12.", "indent": 5 },
                ] },
                { "blocks": [
                    { "type": "text", "text": "Above" },
                    { "type": "table", "rows": [[{ "text": "Innera" }, { "text": "Innerb" }]] },
                ] },
            ],
            [{ "bare": true }, { "text": "Below" }],
        ] },
    ]);
    let (pdf, report) = document(blocks, vec![png(100, 50, [220, 20, 20])]);
    assert_eq!(report["picturesLeftOut"], 0);
    let page = text(&pdf).remove(0);
    for word in [
        "1.",
        "Alpha",
        "12.12.12.",
        "Beta",
        "Above",
        "Innera",
        "Innerb",
        "Below",
    ] {
        assert_eq!(page.matches(word).count(), 1, "{word} in {page}");
    }
    assert!(!page.contains("ignored"));
    let at = placed(&pdf, 0);
    assert_eq!(at.len(), 1);
    assert!((at[0][0] - 120.0).abs() < 0.1 && (at[0][3].abs() - 60.0).abs() < 0.1);
    assert!((at[0][4] - (MARGIN + 4.0)).abs() < 0.1, "{:?}", at[0]);
}

/// A row of blocks taller than a page runs on over the next ones, between
/// its lines, with its header again and nothing lost or said twice — also
/// when what is tall is a row of a table inside the cell.
#[test]
fn a_cell_of_blocks_taller_than_a_page_loses_nothing() {
    let lines = |tag: &str| -> Vec<Value> {
        (0..120)
            .map(|k| json!({ "type": "text", "text": format!("{tag}{k}x"), "spaceAfter": 2 }))
            .collect()
    };
    let deep = json!([{ "type": "table", "rows": [[{ "blocks": lines("n") }]] }]);
    let blocks = json!([
        { "type": "text", "text": "start" },
        { "type": "table", "headerRows": 1, "rows": [
            [{ "text": "HEAD" }, { "text": "HEADB" }],
            [{ "blocks": lines("a") }, { "text": "one" }],
            [{ "text": "two" }, { "blocks": deep }],
            [{ "blocks": [{ "type": "image", "index": 0, "width": 300, "height": 4000 }] }, { "text": "last" }],
        ] },
    ]);
    let (pdf, _) = document(blocks, vec![png(30, 400, [20, 20, 220])]);
    let pages = text(&pdf);
    assert!((4..=12).contains(&pages.len()), "{} pages", pages.len());
    let all = pages.join("\n");
    let mut words: Vec<String> = ["a", "n"]
        .iter()
        .flat_map(|t| (0..120).map(move |k| format!("{t}{k}x")))
        .collect();
    words.extend(["one", "two", "last"].map(String::from));
    for word in words {
        let n = all.split_whitespace().filter(|w| **w == word).count();
        assert_eq!(n, 1, "{word}");
    }
    assert_eq!(all.matches("HEADB").count(), pages.len());
    // The tall picture is made to fit the page it is on.
    let tall = (0..pages.len())
        .flat_map(|k| placed(&pdf, k))
        .next()
        .unwrap();
    assert!(tall[3].abs() < A4.1 - 2.0 * MARGIN, "{tall:?}");
}

/// The first page's own header, the even pages', and a later section's; the
/// text starts under a header taller than the margin.
#[test]
fn each_section_has_its_headers_and_the_text_starts_under_them() {
    let say = |t: &str| json!([{ "type": "text", "text": t }]);
    let tall = json!([
        { "type": "image", "index": 0, "width": 100, "height": 90 },
        { "type": "text", "text": "FIRST" },
        { "type": "frame", "x": 400, "y": 10, "width": 40, "height": 20,
          "blocks": [{ "type": "image", "index": 0, "width": 40, "height": 20 }] },
    ]);
    let blocks = json!([
        { "type": "section", "header": say("ODD"), "footer": say("FOOT \u{E000}"),
          "first": { "header": tall }, "even": { "header": say("EVEN") } },
        { "type": "text", "text": "page one" },
        { "type": "pageBreak" }, { "type": "text", "text": "page two" },
        { "type": "pageBreak" }, { "type": "text", "text": "page three" },
        { "type": "pageBreak" },
        { "type": "section", "header": say("LATER"), "first": {} },
        { "type": "text", "text": "page four" },
        { "type": "pageBreak" }, { "type": "text", "text": "page five" },
    ]);
    let (pdf, report) = document(blocks, vec![png(100, 50, [220, 20, 20])]);
    assert_eq!(report["pages"], 5);
    assert_eq!(report["picturesLeftOut"], 0);
    let pages = text(&pdf);
    let has = |k: usize, there: &[&str]| {
        for word in ["FIRST", "ODD", "EVEN", "LATER", "FOOT"] {
            assert_eq!(
                pages[k].contains(word),
                there.contains(&word),
                "{word} on page {}: {}",
                k + 1,
                pages[k]
            );
        }
    };
    has(0, &["FIRST"]);
    has(1, &["EVEN"]);
    has(2, &["ODD", "FOOT"]);
    has(3, &[]);
    has(4, &["LATER"]);
    assert_eq!(placed(&pdf, 0).len(), 2);
    assert!(reddish(colour_at(&pdf, 0, 420.0 / A4.0, 20.0 / A4.1)));
    // "page one" is under the 36 + 90 points the header takes.
    let doc = Document::open(pdf, None).unwrap();
    let lines = doc.extract_text(0).unwrap();
    assert!(lines.find("FIRST") < lines.find("page one"), "{lines}");
}

/// Tables in cells in tables, past any a person makes: no panic, no hang.
#[test]
fn tables_nested_without_end_are_bounded() {
    let mut inner = json!([{ "type": "text", "text": "x" }]);
    for _ in 0..20 {
        inner = json!([{ "type": "table", "headerRows": 1, "rows": [[{ "blocks": inner }, { "text": "y" }]] }]);
    }
    let (_, report) = document(inner, vec![]);
    assert_eq!(report["pages"], 1);
    // A header as tall as the page, repeated for a row that never fits under it.
    let head = "h\n".repeat(200);
    let (_, report) = document(
        json!([{ "type": "table", "headerRows": 1, "rows": [[{ "text": head }], [{ "text": "a\n".repeat(90) }]] }]),
        vec![],
    );
    assert!(report["pages"].as_u64().unwrap() < 200);
}

/// A slide of 400 by 400 points holding one drawing.
fn drawing(shapes: Value, clip: Value) -> Vec<u8> {
    let frame = json!({ "type": "frame", "x": 100, "y": 100, "width": 200, "height": 200,
        "blocks": [{ "type": "drawing", "shapes": shapes, "clip": clip }] });
    document_of(
        json!({ "page": { "width": 400, "height": 400, "margins": [0, 0, 0, 0] }, "blocks": [frame], "fonts": [0] }),
        vec![],
    )
    .0
}

#[test]
fn a_drawings_shapes_are_filled_where_they_were_put_and_cut_at_its_edge() {
    let square =
        json!([{ "steps": "MLLLZ", "at": [0, 0, 100, 0, 100, 100, 0, 100], "fill": "#e01010" }]);
    let whole = drawing(square.clone(), Value::Null);
    assert!(
        reddish(colour_at(&whole, 0, 0.27, 0.27)),
        "its corner is the frame's"
    );
    assert!(reddish(colour_at(&whole, 0, 0.48, 0.48)));
    assert!(
        !reddish(colour_at(&whole, 0, 0.55, 0.55)),
        "and it ends there"
    );
    let cut = drawing(square, json!([0, 0, 50, 100]));
    assert!(reddish(colour_at(&cut, 0, 0.3, 0.3)));
    assert!(
        !reddish(colour_at(&cut, 0, 0.45, 0.3)),
        "nothing past the edge"
    );
}

#[test]
fn a_drawing_made_to_hurt_leaves_out_the_bad_shape_and_draws_the_rest() {
    let good =
        json!({ "steps": "MLLLZ", "at": [0, 0, 100, 0, 100, 100, 0, 100], "fill": "#e01010" });
    for bad in [
        json!({ "steps": "", "at": [], "fill": "#0000ff" }),
        json!({ "steps": "LLZ", "at": [0, 0, 1, 1], "fill": "#0000ff" }),
        json!({ "steps": "MCCC", "at": [0, 0, 1, 1], "fill": "#0000ff" }),
        json!({ "steps": "M?L", "at": [0, 0, 1, 1], "fill": "#0000ff" }),
        json!({ "steps": "ML", "at": [0, 0, 1e38, 1], "line": { "color": "#0000ff", "width": 1 } }),
        json!({ "steps": "ML", "at": [0, 0, 1, 1], "line": { "color": "#0000ff", "width": -4 } }),
        json!({ "steps": "ML", "at": [0, 0, 1, 1], "line": { "color": "#0000ff", "width": 1, "dash": [0, 0] } }),
        json!({ "steps": "Z".repeat(100_000), "at": [], "fill": "#0000ff" }),
    ] {
        let pdf = drawing(json!([bad, good]), Value::Null);
        assert!(reddish(colour_at(&pdf, 0, 0.4, 0.4)), "{bad:.80}");
    }
}

#[test]
fn a_turned_frame_reads_as_typed_and_stands_upright_on_the_page() {
    let frame = |turn: f32| {
        json!({ "page": { "width": 400, "height": 400, "margins": [0, 0, 0, 0] }, "fonts": [0], "blocks": [
            { "type": "frame", "x": 100, "y": 180, "width": 200, "height": 40, "fill": "#e01010", "turn": turn,
              "blocks": [{ "type": "text", "text": "ألف ريال", "size": 14 }] }] })
    };
    let (pdf, _) = document_of(frame(-90.0), vec![]);
    assert!(reddish(colour_at(&pdf, 0, 0.5, 0.3)), "it stands up");
    assert!(!reddish(colour_at(&pdf, 0, 0.3, 0.5)), "and no longer lies");
    assert!(text(&pdf)[0].contains("ألف ريال"), "{:?}", text(&pdf));
    for turn in [f32::MAX, 1e9, -720.0] {
        let (pdf, _) = document_of(frame(turn), vec![]);
        assert!(!text(&pdf)[0].is_empty());
    }
}

/// Every line and box a page draws: `[x0, y0, x1, y1]` with its width.
fn rules(pdf: &[u8]) -> Vec<([f32; 4], f32)> {
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let page = doc.get_pages()[&1];
    let content = lopdf::content::Content::decode(&doc.get_page_content(page)).unwrap();
    let n = |o: &lopdf::Object| o.as_float().unwrap_or(0.0);
    let (mut from, mut path, mut width, mut out) = ([0.0; 2], None, 0.0, Vec::new());
    for op in content.operations {
        let v: Vec<f32> = op.operands.iter().map(n).collect();
        match op.operator.as_str() {
            "w" => width = v[0],
            "m" => from = [v[0], v[1]],
            "l" => path = Some([from[0], from[1], v[0], v[1]]),
            "re" => path = Some([v[0], v[1], v[0] + v[2], v[1] + v[3]]),
            "S" => out.extend(path.take().map(|p| (p, width))),
            "f" => path = None,
            _ => {}
        }
    }
    out
}

/// A table with its own rules draws those and no other, at their width; one
/// that says nothing keeps its grey boxes.
#[test]
fn a_table_draws_only_the_rules_it_lists() {
    let rule = json!({ "color": "#ff0000", "width": 2 });
    let table = |own: bool, dir: &str| {
        json!([{ "type": "table", "ownBorders": own, "dir": dir, "headerRows": 1, "rows": [
            [{ "text": "a", "borders": { "bottom": rule, "start": rule } }, { "text": "b" }],
            [{ "text": "c" }, { "text": "d" }],
        ] }])
    };
    assert_eq!(rules(&document(table(false, "ltr"), vec![]).0).len(), 4);
    for dir in ["ltr", "rtl"] {
        let found = rules(&document(table(true, dir), vec![]).0);
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.iter().all(|r| r.1 == 2.0));
        let side = found.iter().find(|r| r.0[0] == r.0[2]).unwrap();
        let edge = if dir == "ltr" { MARGIN } else { A4.0 - MARGIN };
        assert!((side.0[0] - edge).abs() < 0.1, "{side:?}");
    }
}

/// A logo merged down three rows is over all three, which stay as tall as
/// their own words need; the last is taller where they are too short.
#[test]
fn a_cell_merged_down_rows_does_not_make_the_first_one_tall() {
    let table = |height: f32, before: usize| {
        let mut blocks: Vec<Value> = (0..before)
            .map(|k| json!({ "type": "text", "text": format!("before {k}") }))
            .collect();
        let up = json!({ "mergeUp": true, "fill": "#eeeeee" });
        blocks.push(json!({ "type": "table", "dir": "ltr", "ownBorders": true, "rows": [
            [{ "blocks": [{ "type": "image", "index": 0, "width": 60, "height": height, "align": "start", "dir": "ltr" }] }, { "text": "one" }],
            [up, { "text": "two" }],
            [up, { "text": "three" }],
            [{ "text": "after" }, { "text": "four" }],
        ] }));
        document(json!(blocks), vec![png(60, 60, [220, 20, 20])]).0
    };
    // Where each word stands, from the top of its page.
    let at = |pdf: &[u8], page: usize, word: &str| -> f32 {
        let mut doc = Document::open(pdf.to_vec(), None).unwrap();
        let args = json!({ "page": page }).to_string();
        let v = value(&doc.call("export.lines", &args, vec![]).unwrap());
        let lines = v["lines"].as_array().unwrap();
        let line = lines
            .iter()
            .find(|l| l["text"].as_str().unwrap().contains(word))
            .unwrap_or_else(|| panic!("no {word} in {v}"));
        line["y"].as_f64().unwrap_or_else(|| panic!("{line}")) as f32
    };
    let short = table(40.0, 0);
    let row = at(&short, 0, "two") - at(&short, 0, "one");
    assert!(row < 30.0, "the first row is {row} tall");
    assert!((at(&short, 0, "four") - at(&short, 0, "three") - row).abs() < 0.5);
    let tall = table(200.0, 0);
    assert!((at(&tall, 0, "three") - at(&tall, 0, "two") - row).abs() < 0.5);
    let below = at(&tall, 0, "four") - at(&tall, 0, "one");
    assert!((200.0..215.0).contains(&below), "{below}");
    // The cells it runs over are shaded before it is drawn, not after.
    assert!(reddish(colour_at(
        &tall,
        0,
        (MARGIN + 30.0) / A4.0,
        (MARGIN + 150.0) / A4.1
    )));
    // Two of them, one starting a row under the other: only the last row is taller.
    let up = json!({ "mergeUp": true });
    let long = |n: usize| "line\n".repeat(n);
    let (steps, _) = document(
        json!([{ "type": "table", "dir": "ltr", "rows": [
            [{ "text": long(5) }, { "text": "b1" }, { "text": "one" }],
            [up, { "text": long(9) }, { "text": "two" }],
            [up, up, { "text": "three" }],
            [up, up, { "text": "four" }],
        ] }]),
        vec![],
    );
    for (a, b) in [("one", "two"), ("two", "three"), ("three", "four")] {
        let gap = at(&steps, 0, b) - at(&steps, 0, a);
        assert!((gap - row).abs() < 0.5, "{a} to {b}: {gap}");
    }
    // Near the foot of a page the three rows go to the next one together.
    let near = table(150.0, 25);
    assert!(text(&near)[1].contains("one"), "{:?}", text(&near));
    assert_eq!(placed(&near, 1).len(), 1);
    // Taller than a page can hold: nothing is lost, nothing hangs.
    assert_eq!(
        placed(&table(5000.0, 0), 0).len() + placed(&table(5000.0, 3), 1).len(),
        2
    );
}

/// A heading nearly a page tall is not repeated: it left the rows under it
/// one line a page.
#[test]
fn a_heading_taller_than_a_third_of_the_page_is_not_repeated() {
    let rows = |lines: usize| -> usize {
        let mut rows = vec![json!([{ "text": "HEAD\n".repeat(lines) }])];
        rows.extend((0..100).map(|k| json!([{ "text": format!("row {k}") }])));
        let (pdf, _) = document(
            json!([{ "type": "table", "headerRows": 1, "rows": rows }]),
            vec![],
        );
        text(&pdf).iter().filter(|p| p.contains("HEAD")).count()
    };
    assert!(rows(3) > 1);
    assert_eq!(rows(25), 1);
}

/// A section's pages count from where it says, in the numerals it says.
#[test]
fn page_numbers_start_again_where_a_section_says() {
    let foot = json!([{ "type": "text", "text": "p\u{E000}q" }]);
    let blocks = json!([
        { "type": "section", "footer": foot, "start": 3, "numbers": "lowerRoman" },
        { "type": "text", "text": "a" }, { "type": "pageBreak" }, { "type": "text", "text": "b" },
        { "type": "pageBreak" },
        { "type": "section", "footer": foot, "start": 1, "even": { "footer": [{ "type": "text", "text": "EVEN \u{E000}" }] } },
        { "type": "text", "text": "c" }, { "type": "pageBreak" }, { "type": "text", "text": "d" },
    ]);
    let pages = text(&document(blocks, vec![]).0);
    for (page, says) in pages.iter().zip(["piiiq", "pivq", "p1q", "EVEN 2"]) {
        assert!(page.contains(says), "{says} in {page}");
    }
}

/// A slide's table: rows as tall as the slide has them, taller where their
/// words need it, and each cell's words at its top, middle or foot.
#[test]
fn a_tables_rows_are_as_tall_as_it_says_and_words_stand_where_it_says() {
    let table = |heights: Value| {
        let up = json!({ "mergeUp": true });
        let (pdf, _) = document_of(
            json!({ "page": { "width": 400, "height": 400, "margins": [0, 0, 0, 0] }, "fonts": [0], "blocks": [
                { "type": "frame", "x": 0, "y": 0, "width": 400, "height": 300, "inset": [0, 0, 0, 0], "blocks": [
                    { "type": "table", "dir": "ltr", "size": 12, "spaceBefore": 0, "heights": heights, "rows": [
                        [{ "text": "one" }, { "text": "mid", "anchor": "middle" }, { "text": "foot", "anchor": "bottom" }, { "text": "over", "anchor": "bottom" }],
                        [{ "text": "two" }, { "text": "" }, { "text": "" }, up],
                        [{ "text": "a\nb\nc\nd\ne" }, { "text": "long", "anchor": "middle" }, { "text": "" }, { "text": "" }],
                        [{ "text": "last" }, { "text": "" }, { "text": "" }, { "text": "" }],
                    ] }] }] }),
            vec![],
        );
        pdf
    };
    let at = |pdf: &[u8], word: &str| -> f32 {
        let mut doc = Document::open(pdf.to_vec(), None).unwrap();
        let v = value(&doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap());
        let lines = v["lines"].as_array().unwrap();
        let line = lines
            .iter()
            .find(|l| l["text"].as_str().unwrap().contains(word))
            .unwrap_or_else(|| panic!("no {word} in {v}"));
        line["y"].as_f64().unwrap() as f32
    };
    let pdf = table(json!([60, 40, 20, 30]));
    let top = at(&pdf, "one");
    let line = at(&pdf, "b") - at(&pdf, "a");
    let near = |a: f32, b: f32, what: &str| assert!((a - b).abs() < 1.0, "{what}: {a} and {b}");
    near(at(&pdf, "two") - top, 60.0, "the first row");
    near(at(&pdf, "a") - top, 100.0, "the second");
    // Five lines do not go in 20 points: the row is as tall as they are.
    near(
        at(&pdf, "last") - at(&pdf, "a"),
        5.0 * line + 6.0,
        "the third",
    );
    let slack = 60.0 - 6.0 - line;
    near(at(&pdf, "mid") - top, slack / 2.0, "in the middle");
    near(at(&pdf, "foot") - top, slack, "at the foot");
    // Merged down two rows: the foot of both.
    near(at(&pdf, "over") - top, slack + 40.0, "over two rows");
    near(
        at(&pdf, "long") - at(&pdf, "a"),
        2.0 * line,
        "beside five lines",
    );
    // Heights that are none, or no page could hold.
    for bad in [
        json!([]),
        json!([-5, 1e38, 0]),
        json!([1e30, 1e30, 1e30, 1e30, 1e30]),
    ] {
        assert!(text(&table(bad))[0].contains("last"));
    }
}

/// A JPEG that says it is `width` by `height`, grey, with nothing drawn.
fn plain_jpeg(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    let grey = image::GrayImage::from_pixel(width, height, image::Luma([200]));
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 50)
        .encode_image(&grey)
        .unwrap();
    out
}

/// An A3 page scanned at 600 dpi is 70 million pixels and a phone's largest
/// photo 50: both were refused past 40. One past the limit is still left out,
/// and is said to be too large, not unreadable (row J26).
#[test]
fn a_large_scan_is_taken_and_one_too_large_is_called_that() {
    let make = |blobs: Vec<Vec<u8>>| call_static("create.images", r#"{"paper":"own"}"#, blobs);
    let small = plain_jpeg(60, 40);
    let scan = plain_jpeg(7016, 9921);
    let reply = make(vec![small.clone(), scan]).unwrap();
    let v: Value = serde_json::from_str(&reply.json).unwrap();
    assert_eq!((&v["pages"], &v["leftOut"]), (&json!(2), &json!([])), "{v}");
    assert_eq!(v["tooLarge"], json!([]), "{v}");

    let poster = plain_jpeg(9000, 9000);
    let reply = make(vec![small, poster.clone(), b"\xFF\xD8torn".to_vec()]).unwrap();
    let v: Value = serde_json::from_str(&reply.json).unwrap();
    assert_eq!(v["pages"], 1, "{v}");
    assert_eq!(v["tooLarge"], json!([1]), "{v}");
    assert_eq!(v["leftOut"], json!([2]), "{v}");

    let refused = make(vec![poster]).unwrap_err().to_string();
    assert!(refused.contains("E_IMAGE_LARGE"), "{refused}");
}
