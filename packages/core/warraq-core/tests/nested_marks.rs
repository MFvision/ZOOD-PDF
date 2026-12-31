//! A page whose marked content lies one inside the other, a hundred thousand
//! deep, took Standards and Accessibility about six seconds (row L3 of the bug
//! list): for each thing drawn they went through every mark around it. The
//! same page with its marks side by side is the measure, so that a slow
//! machine does not decide: nested or not, it is the same amount of reading.

use std::time::{Duration, Instant};

/// Fewer without optimisation, where the same walk is many times slower.
const MARKS: usize = if cfg!(debug_assertions) {
    20_000
} else {
    100_000
};

fn file(content: &[u8]) -> Vec<u8> {
    let mut objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R \
          /Resources << /XObject << /X 5 0 R >> /Font << /F1 6 0 R >> >> >>"
            .to_vec(),
    ];
    for (dict, data) in [
        ("", content),
        (
            "/Type /XObject /Subtype /Form /BBox [0 0 9 9]",
            b"0 0 5 5 re f".as_slice(),
        ),
    ] {
        let mut stream = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        stream.extend_from_slice(data);
        stream.extend_from_slice(b"\nendstream");
        objects.push(stream);
    }
    objects.push(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec());
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(object);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    out.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).as_bytes(),
    );
    for offset in &offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len() + 1
        )
        .as_bytes(),
    );
    out
}

/// `(nested, side by side)`: the same marks and the same things drawn. Few of
/// them are forms, which a page draws a limited number of times.
fn pages(open: &str, drawn: &str) -> (Vec<u8>, Vec<u8>) {
    let mut nested = String::new();
    let mut flat = String::new();
    for i in 0..MARKS {
        let what = match i % 50 {
            0 => "/X Do",
            _ => drawn,
        };
        nested += &format!("{open}\n{what}\n");
        flat += &format!("{open}\n{what}\nEMC\n");
    }
    nested += &"EMC\n".repeat(MARKS);
    (file(nested.as_bytes()), file(flat.as_bytes()))
}

fn took(op: &str, args: &str, pdf: &[u8]) -> Duration {
    let start = Instant::now();
    let answer = warraq_core::tools::call_static(op, args, vec![pdf.to_vec()]);
    let took = start.elapsed();
    if let Err(e) = answer {
        panic!("{op}: {e}");
    }
    took
}

#[test]
fn marks_one_inside_the_other_are_read_as_fast_as_marks_side_by_side() {
    let mut slow = vec![];
    for (kind, open, drawn) in [
        ("text", "/Span BMC", "BT /F1 9 Tf 9 9 Td (a) Tj ET"),
        ("artifact marks", "/Artifact BMC", "1 1 5 5 re f"),
    ] {
        let (nested, flat) = pages(open, drawn);
        let plan = r#"{"plan":{"lang":"en","title":"T","pages":[{"width":595,"height":842,"blocks":[{"role":"P","rect":[0,0,300,842]}]}]}}"#;
        for (op, args) in [
            ("standards.pdfa_validate", "{}"),
            ("standards.pdfx_validate", "{}"),
            ("standards.preflight", "{}"),
            ("standards.pdfa", r#"{"now":"2026-12-31T12:00:00Z"}"#),
            ("accessibility.check", "{}"),
            ("accessibility.plan", "{}"),
            ("accessibility.figures", "{}"),
            ("accessibility.tag", plan),
        ] {
            let side_by_side = took(op, args, &flat);
            let inside = took(op, args, &nested);
            if inside > side_by_side * 3 + Duration::from_millis(300) {
                slow.push(format!(
                    "{kind}, {op}: {inside:?} nested, {side_by_side:?} side by side"
                ));
            }
        }
    }
    assert!(slow.is_empty(), "{}", slow.join("\n"));
}

#[test]
fn text_deep_inside_marks_still_reads_as_the_outermost_one_says() {
    let depth = 200;
    let content = format!(
        "/Span <</ActualText (said)>> BDC\n{}BT /F1 9 Tf 9 9 Td (drawn) Tj ET\n{}EMC\n",
        "/Span BMC\n".repeat(depth),
        "EMC\n".repeat(depth)
    );
    let doc = warraq_core::Document::open(file(content.as_bytes()), None).unwrap();
    assert_eq!(doc.extract_text(0).unwrap(), "said");
}
