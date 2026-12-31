//! `file.annotate`: marks another engine drew are laid on a file and nothing
//! else of it is written. After one highlight on the iPhone a page's printed
//! Arabic could no longer be searched or copied (2026-12-31): the mark came
//! with PDFKit's rewrite of the whole file.
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

fn read(path: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../../{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

const FORM: &str = "tests/corpus/arabic/generated/acroform-pdflib-arabic-fields.pdf";
const MARKED: &str = "tests/corpus/arabic/generated/variant-arabic-metadata-outlines-annots.pdf";
const AES: &str = "tests/corpus/arabic/generated/variant-encrypted-aes256.pdf";
/// Three pages, a square drawn on the first.
const SQUARE: &str = "tests/fixtures/rewrites/three-square.pdf";

fn lines(bytes: &[u8], password: Option<&str>) -> Vec<String> {
    let doc = Document::open(bytes.to_vec(), password).unwrap();
    doc.text_lines(0)
        .unwrap()
        .into_iter()
        .map(|l| l.text)
        .collect()
}

/// A file of one blank page with `objects` from number 4 on, and `annots`.
fn carrier(annots: &str, objects: &[&str]) -> Vec<u8> {
    let mut all = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots {annots} >>"),
    ];
    all.extend(objects.iter().map(|o| o.to_string()));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = vec![];
    for (n, body) in all.iter().enumerate() {
        at.push(out.len());
        out.extend(format!("{} 0 obj\n{body}\nendobj\n", n + 1).bytes());
    }
    let xref = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", all.len() + 1).bytes());
    for offset in at {
        out.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    out.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            all.len() + 1
        )
        .bytes(),
    );
    out
}

#[test]
fn a_mark_is_added_and_the_file_is_otherwise_as_it_was() {
    let file = read(FORM);
    let reply = call_static(
        "file.annotate",
        r#"{"pages":[0]}"#,
        vec![file.clone(), read(SQUARE)],
    )
    .unwrap();
    let said: Value = serde_json::from_str(&reply.json).unwrap();
    assert_eq!(said, json!({ "added": 1, "removed": 0 }));
    let marked = &reply.blobs[0];
    assert!(marked.starts_with(&file), "an update of the file");
    assert!(marked.len() - file.len() < 6_000, "the mark alone");
    assert_eq!(lines(marked, None), lines(&file, None));
    let new = String::from_utf8_lossy(&marked[file.len()..]).into_owned();
    assert!(new.contains("/Square"));
    assert!(!new.contains("/FontFile"));

    // And off again, by its kind and its box.
    let at = new.find("/Square").unwrap();
    let body = &new[new[..at].rfind(" obj").unwrap()..];
    let rect = &body[body.find("/Rect").unwrap()..];
    let rect: Vec<f32> = rect[rect.find('[').unwrap() + 1..rect.find(']').unwrap()]
        .split_whitespace()
        .map(|n| n.parse().unwrap())
        .collect();
    let gone = json!({ "remove": [{ "page": 0, "subtype": "Square", "rect": rect }] });
    let reply = call_static("file.annotate", &gone.to_string(), vec![marked.clone()]).unwrap();
    assert!(reply.blobs[0].starts_with(marked));
    assert_eq!(lines(&reply.blobs[0], None), lines(&file, None));
    let again = call_static(
        "file.annotate",
        &gone.to_string(),
        vec![reply.blobs[0].clone()],
    );
    assert!(again.unwrap_err().to_string().contains("E_MARK"), "gone");
}

#[test]
fn a_mark_and_its_popup_come_and_go_together() {
    let marks = carrier(
        "[4 0 R 5 0 R]",
        &[
            "<< /Type /Annot /Subtype /Text /Rect [100 700 122 722] /Contents (a) /P 3 0 R /Popup 5 0 R >>",
            "<< /Type /Annot /Subtype /Popup /Rect [130 600 300 700] /P 3 0 R /Parent 4 0 R >>",
        ],
    );
    let file = read(MARKED);
    let kinds = |bytes: &[u8]| {
        let pdf = lopdf::Document::load_mem(bytes).unwrap();
        let page = pdf.get_dictionary(pdf.get_pages()[&1]).unwrap();
        let (_, annots) = pdf.dereference(page.get(b"Annots").unwrap()).unwrap();
        annots.as_array().unwrap().len()
    };
    let before = kinds(&file);
    let reply = call_static("file.annotate", r#"{"pages":[0]}"#, vec![file, marks]).unwrap();
    let marked = reply.blobs[0].clone();
    assert_eq!(kinds(&marked), before + 2);
    let gone = r#"{"remove":[{"page":0,"subtype":"Text","rect":[100,700,122,722]}]}"#;
    let reply = call_static("file.annotate", gone, vec![marked]).unwrap();
    assert_eq!(kinds(&reply.blobs[0]), before);
}

#[test]
fn a_protected_file_is_marked_and_stays_protected() {
    let file = read(AES);
    let reply = call_static(
        "file.annotate",
        r#"{"password":"warraq","pages":[0]}"#,
        vec![file.clone(), read(SQUARE)],
    )
    .unwrap();
    let marked = &reply.blobs[0];
    assert!(marked.starts_with(&file));
    assert!(Document::open(marked.clone(), None).is_err());
    assert_eq!(lines(marked, Some("warraq")), lines(&file, Some("warraq")));
}

#[test]
fn marks_made_to_harm_are_refused_or_harmless() {
    let file = read(FORM);
    let deep = format!("{}1{}", "[".repeat(90), "]".repeat(90));
    let nested = format!("<< /Subtype /Ink /Rect [0 0 9 9] /InkList {deep} >>");
    for marks in [
        // Refers to itself, to nothing, and to the page tree.
        carrier(
            "[4 0 R 99 0 R 7 null 2 0 R]",
            &["<< /Subtype /Ink /Rect [0 0 9 9] /Self 4 0 R /None 98 0 R /P 3 0 R /Up 1 0 R >>"],
        ),
        carrier("[4 0 R]", &[&nested]),
        carrier("4 0 R", &["[4 0 R]"]),
        carrier("(words)", &[]),
    ] {
        if let Ok(reply) = call_static(
            "file.annotate",
            r#"{"pages":[0]}"#,
            vec![file.clone(), marks],
        ) {
            assert_eq!(lines(&reply.blobs[0], None), lines(&file, None));
        }
    }
    for args in [
        r#"{"pages":[0,1]}"#,
        r#"{"pages":[900]}"#,
        r#"{"remove":[{"page":900,"subtype":"Ink","rect":[0,0,1,1]}]}"#,
    ] {
        assert!(call_static(
            "file.annotate",
            args,
            vec![file.clone(), carrier("[]", &[])]
        )
        .is_err());
    }
}
