//! A redaction says what goes on saying its words outside the pages.
use crate::call_static;

/// A page with a heading, a name and a number, and a file with these
/// `bookmarks`, `info` entries and XMP packet.
fn file(bookmarks: &[&str], info: &str, xmp: &str, page: &str) -> Vec<u8> {
    let text = |t: &str| {
        let hex: String = t.encode_utf16().map(|u| format!("{u:04X}")).collect();
        format!("<FEFF{hex}>")
    };
    let content = "BT /F1 12 Tf 60 700 Td (Salary of Omar Saleh) Tj 0 -40 Td \
                   (Annual report 2026) Tj 0 -40 Td (Keep this line) Tj ET";
    let widths = vec!["500"; 95].join(" ");
    let stream = |dict: &str, body: &str| {
        format!(
            "<< {dict} /Length {} >>\nstream\n{body}\nendstream",
            body.len()
        )
    };
    let n = bookmarks.len();
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R /Metadata 8 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R {page} \
             /Resources << /Font << /F1 5 0 R >> >> >>"
        ),
        stream("", content),
        format!(
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding \
             /FirstChar 32 /LastChar 126 /Widths [{widths}] >>"
        ),
        format!("<< {info} >>"),
        match n {
            0 => "<< /Type /Outlines >>".into(),
            _ => format!(
                "<< /Type /Outlines /First 9 0 R /Last {} 0 R /Count {n} >>",
                8 + n
            ),
        },
        stream("/Type /Metadata /Subtype /XML", xmp),
    ];
    for (i, title) in bookmarks.iter().enumerate() {
        let next = match i + 1 < n {
            true => format!("/Next {} 0 R", 10 + i),
            false => String::new(),
        };
        let title = text(title);
        objects.push(format!("<< /Title {title} /Parent 7 0 R {next} >>"));
    }
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = vec![];
    for (i, o) in objects.iter().enumerate() {
        at.push(out.len());
        out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).bytes());
    }
    let start = out.len();
    let size = objects.len() + 1;
    out.extend(format!("xref\n0 {size}\n0000000000 65535 f \n").bytes());
    for a in at {
        out.extend(format!("{a:010} 00000 n \n").bytes());
    }
    out.extend(
        format!("trailer\n<< /Size {size} /Root 1 0 R /Info 6 0 R >>\nstartxref\n{start}\n%%EOF")
            .bytes(),
    );
    out
}

/// The bookmarks and properties `redact.apply` tells of, with a mark over each
/// place `redact.find` has one of `words` in.
fn told(bytes: Vec<u8>, words: &[&str]) -> (u64, u64) {
    let mut marks = vec![];
    let mut doc = crate::Document::open(bytes.clone(), None).unwrap();
    for query in words {
        let args = serde_json::json!({ "query": query }).to_string();
        let found = doc.call("redact.find", &args, vec![]).unwrap();
        let found: serde_json::Value = serde_json::from_str(&found.json).unwrap();
        let found = found["matches"].as_array().unwrap();
        assert!(!found.is_empty(), "{query}");
        marks.extend(
            (found.iter()).map(|m| serde_json::json!({ "page": m["page"], "rects": m["rects"] })),
        );
    }
    let args = serde_json::json!({ "marks": marks }).to_string();
    let reply = call_static("redact.apply", &args, vec![bytes]).unwrap();
    let answer: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
    let count = |key: &str| answer[key].as_u64().unwrap_or(0);
    (count("bookmarksSaying"), count("propertiesSaying"))
}

#[test]
fn a_bookmark_with_the_redacted_words_is_told_of() {
    let titles = [
        "Salary of Omar Saleh",
        "1. SALARY of Omar  Saleh (draft)",
        "Annual report 2026",
        "Omar",
    ];
    let bytes = || file(&titles, "", "", "");
    // The whole heading: what says all of it, or a part of it and no more.
    assert_eq!(told(bytes(), &["Salary of Omar Saleh"]), (3, 0));
    // A word of it, and a part of a word.
    assert_eq!(told(bytes(), &["Omar"]), (3, 0));
    assert_eq!(told(bytes(), &["Sal"]), (2, 0));
    assert_eq!(told(bytes(), &["Keep"]), (0, 0));
    // A page kept on its side.
    let turned = file(&titles, "", "", "/Rotate 90");
    assert_eq!(told(turned, &["Annual report"]), (1, 0));
}

#[test]
fn a_property_with_the_redacted_words_is_told_of() {
    let info = "/Title (Salary of Omar Saleh) /Author (Omar Saleh) /Producer (Annual Writer) \
                /Keywords (pay, line)";
    assert_eq!(told(file(&[], info, "", ""), &["Omar Saleh"]), (0, 2));
    assert_eq!(
        told(file(&[], info, "", ""), &["Annual"]),
        (0, 0),
        "a program's name"
    );
    let xmp =
        "<x:xmpmeta><dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Salary of Omar</rdf:li>\
               </rdf:Alt></dc:title><xmp:CreatorTool>Annual</xmp:CreatorTool></x:xmpmeta>";
    assert_eq!(told(file(&[], "", xmp, ""), &["Omar"]), (0, 1));
    assert_eq!(told(file(&[], "", xmp, ""), &["Annual"]), (0, 0));
}

#[test]
fn one_letter_alone_is_not_looked_for() {
    assert_eq!(told(file(&["Part 2", "t"], "", "", ""), &["t"]), (0, 0));
}

/// Marks and bookmarks that all begin alike: each could be held against each.
#[test]
fn a_made_up_file_of_bookmarks_that_begin_alike_ends() {
    let words = |i: usize| format!("{} {i}", "Keep this ".repeat(40));
    let titles: Vec<String> = (0..5_000).map(words).collect();
    let titles: Vec<&str> = titles.iter().map(String::as_str).collect();
    let started = std::time::Instant::now();
    assert!(
        told(
            file(&titles, "", "", ""),
            &["Keep this", "Keep", "this line"]
        )
        .0 > 0
    );
    let took = started.elapsed();
    assert!(took.as_secs() < 10, "took {took:?}");
}
