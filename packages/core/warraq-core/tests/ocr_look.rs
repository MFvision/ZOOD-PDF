//! A scan is read from the same picture on every system. In the computer app
//! the page on screen is painted by PDFium, and OCR was given that picture:
//! on six of the corpus's scanned pages it found other words there than in a
//! browser, now more and now fewer (2027-01-01).
use serde_json::{json, Value};
use warraq_core::Document;
use warraq_render::{hayro_backend::HayroDoc, RenderDoc};

#[test]
fn a_scan_is_read_from_the_picture_our_own_reader_draws() {
    let file = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/corpus/arabic/generated/scan-notonaskh-300dpi-skewed-jpeg.pdf"
    );
    let bytes = std::fs::read(file).unwrap();
    let own = HayroDoc::open(bytes.clone(), None).unwrap();
    let own = own.render(1, 1.5).unwrap();
    let mut doc = Document::open(bytes, None).unwrap();
    let args = json!({ "page": 1, "scale": 1.5 }).to_string();
    let reply = doc.call("ocr.look", &args, vec![]).unwrap();
    let size: Value = serde_json::from_str(&reply.json).unwrap();
    assert_eq!(size, json!({ "width": own.width, "height": own.height }));
    assert!(reply.blobs[0] == own.rgba, "another picture");
    assert!(own.rgba.iter().any(|value| *value < 100), "nothing on it");
    let past = json!({ "page": 9, "scale": 1.5 }).to_string();
    assert!(doc.call("ocr.look", &past, vec![]).is_err());
}
