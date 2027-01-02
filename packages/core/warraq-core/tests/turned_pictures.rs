//! A picture is as sharp however it is turned. Archives and scanners pack
//! pages as JPEG 2000, which can be read small where it is drawn small, and
//! how small was told from where the picture's corners fall on the page. On
//! a page turned by a quarter a corner falls on the page's own: the picture
//! was wanted no points wide, and the whole document answered nothing any
//! more, not even Save (bug L98, 2027-01-01).
use lopdf::{dictionary, Document as Pdf, Object, Stream};
use serde_json::json;
use std::sync::OnceLock;
use warraq_core::Document;

const WIDE: i64 = 456;
const HIGH: i64 = 676;

/// A page of the Internet Archive's, 1216 by 1800 points of JPEG 2000.
fn archive() -> Vec<u8> {
    let path = format!(
        "{}/../../../tests/corpus/arabic/realworld/\
         E_ia_bv056_arabic_manuscript_1924_ocr_text_layer.pdf",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// The picture of its first page.
fn scan() -> &'static Stream {
    static SCAN: OnceLock<Stream> = OnceLock::new();
    SCAN.get_or_init(|| {
        let pdf = Pdf::load_mem(&archive()).unwrap();
        let packed = |s: &&Stream| {
            let filter = s.dict.get(b"Filter").and_then(|f| f.as_name());
            matches!(filter, Ok(b"JPXDecode")) && !s.dict.has(b"SMask")
        };
        let mut streams = pdf.objects.values().filter_map(|o| o.as_stream().ok());
        streams.find(packed).unwrap().clone()
    })
}

/// That picture, drawn by `cm` on a page turned to `rotate`.
fn drawn_by(cm: &str, rotate: i64) -> Document {
    drawn_in([0, 0, WIDE, HIGH], cm, rotate)
}

/// The same on a page whose box is `media`.
fn drawn_in(media: [i64; 4], cm: &str, rotate: i64) -> Document {
    page_of(scan().clone(), media, cm, rotate)
}

fn page_of(scan: Stream, media: [i64; 4], cm: &str, rotate: i64) -> Document {
    let mut pdf = Pdf::with_version("1.7");
    let scan = pdf.add_object(scan);
    let content = pdf.add_object(Stream::new(
        dictionary! {},
        format!("q {cm} cm /S Do Q").into_bytes(),
    ));
    let pages = pdf.new_object_id();
    let page = pdf.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages, "Rotate" => rotate, "Contents" => content,
        "MediaBox" => media.map(Object::Integer).to_vec(),
        "Resources" => dictionary! { "XObject" => dictionary! { "S" => scan } },
    });
    pdf.objects.insert(
        pages,
        Object::Dictionary(
            dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page.into()] },
        ),
    );
    let root = pdf.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    pdf.trailer.set("Root", root);
    let mut out = vec![];
    pdf.save_to(&mut out).unwrap();
    Document::open(out, None).unwrap()
}

/// The first page in grey, half as large, its rows from the top.
fn grey(doc: &Document) -> (usize, usize, Vec<i32>) {
    grey_of(doc.render_page(0, 0.5).unwrap())
}

fn grey_of(page: warraq_render::Bitmap) -> (usize, usize, Vec<i32>) {
    let grey = page.rgba.chunks(4).map(|p| i32::from(p[1])).collect();
    (page.width as usize, page.height as usize, grey)
}

/// The same turned a quarter clockwise, `quarters` times.
fn turn((w, h, px): (usize, usize, Vec<i32>), quarters: usize) -> (usize, usize, Vec<i32>) {
    (0..quarters).fold((w, h, px), |(w, h, px), _| {
        let turned = (0..w * h).map(|i| px[(h - 1 - i % h) * w + i / h]);
        (h, w, turned.collect())
    })
}

/// How far two pictures are from one another, of 255, a point.
fn apart(a: &(usize, usize, Vec<i32>), b: &(usize, usize, Vec<i32>)) -> f64 {
    assert_eq!((a.0, a.1), (b.0, b.1));
    let sum: i32 = a.2.iter().zip(&b.2).map(|(a, b)| (a - b).abs()).sum();
    f64::from(sum) / a.2.len() as f64
}

#[test]
fn a_scan_in_jpeg_2000_is_as_sharp_however_it_is_turned() {
    let upright = format!("{WIDE} 0 0 {HIGH} 0 0");
    let want = grey(&drawn_by(&upright, 0));
    for quarters in 1..4 {
        let got = grey(&drawn_by(&upright, 90 * quarters as i64));
        let off = apart(&got, &turn(want.clone(), quarters));
        assert!(off < 2.0, "page turned {quarters} quarters: {off}");
    }
    // The picture turned on an upright page, as scanning programs write it.
    for (quarters, cm) in [
        (1, format!("0 -{HIGH} {WIDE} 0 0 {HIGH}")),
        (2, format!("-{WIDE} 0 0 -{HIGH} {WIDE} {HIGH}")),
        (3, format!("0 {HIGH} -{WIDE} 0 {WIDE} 0")),
    ] {
        let got = grey(&drawn_by(&cm, 0));
        // Stretched to the page's shape when turned by a quarter, so only
        // its sharpness is asked: as much of it is ink.
        let ink = |p: &(usize, usize, Vec<i32>)| p.2.iter().filter(|v| **v < 110).count() as f64;
        let share = ink(&got) / ink(&want);
        assert!((0.8..1.25).contains(&share), "{cm}: {share}");
        if quarters == 2 {
            assert!(apart(&got, &turn(want.clone(), 2)) < 2.0, "{cm}");
        }
    }
}

/// Half of it past the page's corner, as a page cut out of a scan draws it:
/// measured from that corner it seemed small, and was read blurred.
#[test]
fn a_scan_cut_by_the_pages_corner_is_as_sharp_as_one_shown_whole() {
    let cm = "1600 0 0 1600 -800 -124";
    // As the reader draws it, whose sharpness is asked, not what PDFium paints
    // in the computer app.
    let seen = |doc: &Document| grey_of(doc.look_at_page(0, 0.5).unwrap());
    let (w, h, px) = seen(&drawn_in([-800, 0, WIDE, 1476], cm, 0));
    let (left, top) = (w - WIDE as usize / 2, h - HIGH as usize / 2);
    let rows = px.chunks(w).skip(top).flat_map(|row| &row[left..]);
    let want = (w - left, h - top, rows.copied().collect());
    let off = apart(&seen(&drawn_by(cm, 0)), &want);
    assert!(off < 0.25, "{off}");
}

#[test]
fn a_picture_drawn_no_points_wide_ends_nothing() {
    for cm in [
        "0 0 0 0 0 0",
        "0 0 0 676 0 0",
        "456 0 0 0 0 676",
        "0 0 0 0.00001 456 0",
        "1e-9 0 0 1e-9 0 676",
    ] {
        for rotate in [0, 90] {
            drawn_by(cm, rotate).render_page(0, 1.0).unwrap();
        }
    }
}

#[test]
fn the_archives_own_page_turned_in_zood_is_drawn_and_saved() {
    let mut doc = Document::open(archive(), None).unwrap();
    let want = grey(&doc);
    for quarters in 1..4 {
        doc.call(
            "pages.rotate",
            &json!({ "pages": [0], "quarterTurns": 1 }).to_string(),
            vec![],
        )
        .unwrap();
        let off = apart(&grey(&doc), &turn(want.clone(), quarters));
        assert!(off < 2.0, "{quarters}: {off}");
        let saved = Document::open(doc.save().unwrap(), None).unwrap();
        assert!(apart(&grey(&saved), &turn(want.clone(), quarters)) < 2.0);
    }
}

/// One wrong byte where the picture says how it is laid out in tiles put its
/// pieces outside it, and the reader ended the engine: about one damaged scan
/// in eight hundred did (2027-01-01).
#[test]
fn a_damaged_scan_in_jpeg_2000_ends_nothing() {
    for (at, byte) in [
        (129, 1),
        (129, 2),
        (130, 92),
        (130, 128),
        (130, 255),
        (138, 191),
    ] {
        let mut scan = scan().clone();
        scan.content[at] = byte;
        let cm = format!("{WIDE} 0 0 {HIGH} 0 0");
        let doc = page_of(scan, [0, 0, WIDE, HIGH], &cm, 0);
        doc.render_page(0, 0.1).unwrap();
    }
}
