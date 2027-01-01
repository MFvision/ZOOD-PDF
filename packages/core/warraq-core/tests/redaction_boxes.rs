//! The box of a redaction is painted over what was redacted.
//!
//! Chrome begins a page by scaling it and never takes that back. The box was
//! painted under whatever the page left in force: small, and over other
//! words. So were the clip, and a strength in which nothing is seen.
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

const SCALE: f32 = 2.0;

fn fixture(name: &str) -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    std::fs::read(format!("{root}/{name}")).unwrap()
}

/// A page whose content is `content`, with a line of Helvetica in it.
fn drawn(content: &str) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut at = vec![];
    let objects = [
        "<</Type/Catalog/Pages 2 0 R>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".to_string(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources\
         <</Font<</F 5 0 R>>/ExtGState<</None<</ca 0>>>>>>>>"
            .to_string(),
        format!(
            "<</Length {}>>stream\n{content}\nendstream",
            content.len() + 1
        ),
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>".to_string(),
    ];
    for (k, object) in objects.iter().enumerate() {
        at.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", k + 1).bytes());
    }
    let xref = pdf.len();
    pdf.extend(b"xref\n0 6\n0000000000 65535 f \n");
    for place in at {
        pdf.extend(format!("{place:010} 00000 n \n").bytes());
    }
    pdf.extend(format!("trailer<</Size 6/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").bytes());
    pdf
}

/// Redacts `word` on a page and looks at the page: its box is black all over,
/// and outside it nothing was drawn that was not there before.
fn boxed(name: &str, bytes: &[u8], page: usize, word: &str) {
    let mut doc = Document::open(bytes.to_vec(), None).unwrap();
    let args = json!({ "query": word, "pages": [page] }).to_string();
    let found = doc.call("redact.find", &args, vec![]).unwrap();
    let found: Value = serde_json::from_str(&found.json).unwrap();
    let matches = found["matches"].as_array().unwrap();
    assert!(!matches.is_empty(), "{name}: {word} is found");
    let marks: Vec<Value> = (matches.iter())
        .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
        .collect();
    let args = json!({ "marks": marks }).to_string();
    let out = call_static("redact.apply", &args, vec![bytes.to_vec()]).unwrap();
    let before = doc.render_page(page, SCALE).unwrap();
    let after = Document::open(out.blobs[0].clone(), None).unwrap();
    let left = after.all_lines(page).unwrap();
    assert!(
        !left.iter().any(|l| l.text.contains(word)),
        "{name}: {word} is cut"
    );
    let after = after.render_page(page, SCALE).unwrap();
    let boxes: Vec<[f32; 4]> = (matches.iter())
        .flat_map(|m| m["rects"].as_array().unwrap())
        .map(|r| {
            let side = |key: &str| r[key].as_f64().unwrap() as f32 * SCALE;
            let (x, y) = (side("x"), side("y"));
            [x, y, x + side("width"), y + side("height")]
        })
        .collect();
    let (mut light, mut darker) = (0, 0);
    for y in 0..after.height {
        for x in 0..after.width {
            let at = ((y * after.width + x) * 4) as usize;
            let (px, py) = (x as f32, y as f32);
            let within = |by: f32| {
                let inside = |b: &[f32; 4]| {
                    px >= b[0] - by
                        && px + 1.0 <= b[2] + by
                        && py >= b[1] - by
                        && py + 1.0 <= b[3] + by
                };
                boxes.iter().any(inside)
            };
            let (was, is) = (before.rgba[at], after.rgba[at]);
            light += usize::from(within(-1.0) && is > 20);
            darker += usize::from(!within(2.0) && u16::from(is) + 20 < u16::from(was));
        }
    }
    assert_eq!((light, darker), (0, 0), "{name}, page {}: {word}", page + 1);
}

#[test]
fn a_page_printed_by_chrome_has_its_box_on_the_word() {
    let shadows = fixture("shadows/shadowed-titles.pdf");
    for (page, word) in [
        (0, "words"),
        (0, "report"),
        (1, "السطر"),
        (8, "222"),
        (8, "haha"),
    ] {
        boxed("shadowed-titles", &shadows, page, word);
    }
}

#[test]
fn whatever_state_a_page_leaves_the_box_is_on_the_word() {
    let text = "BT /F 20 Tf 50 100 Td (Keep this word) Tj ET";
    for (name, content) in [
        ("plain", text.to_string()),
        (
            "scaled",
            "2 0 0 2 0 0 cm BT /F 10 Tf 25 50 Td (Keep this word) Tj ET".to_string(),
        ),
        ("clipped", format!("{text} 0 0 40 40 re W n")),
        ("in no strength", format!("{text} /None gs")),
        ("left open", format!("q {text} q 3 0 0 3 9 9 cm")),
        ("closed too often", format!("{text} Q Q 2 0 0 2 5 5 cm Q")),
        (
            "closed too often first",
            format!("1 0 0 1 20 20 cm Q Q {text}"),
        ),
    ] {
        boxed(name, &drawn(&content), 0, "this");
    }
}
