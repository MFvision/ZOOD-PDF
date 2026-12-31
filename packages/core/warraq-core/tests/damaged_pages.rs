//! Files another program wrote badly, or that were damaged on the way: a page
//! whose content has no length written, a page holding a number no computer
//! word can hold, a page that does not say it is one. The person sees every
//! page on the screen, so every tool must work on those same pages, by the same
//! numbers. Before this, OCR, Redact, Flatten, Combine and Extract handed back a
//! blank page (bug list, L1), and Delete took page 3 away when asked for page 2
//! (L2).
use warraq_core::{call_static, Document};

/// The words of page `n`, counted from 1. No page's words are inside another's.
fn words(n: usize) -> String {
    format!("Sheet{n} words")
}

/// A stream object with its length written as `length` says.
fn stream(length: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!("<< {length} >>\nstream\n").into_bytes();
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    out
}

/// A file of these objects, numbered from 1 (the catalogue), an empty one left
/// out of the file altogether.
fn file(objects: &[Vec<u8>]) -> Vec<u8> {
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut table = String::from("0000000000 65535 f \n");
    for (i, object) in objects.iter().enumerate() {
        if object.is_empty() {
            table.push_str("0000000000 00000 f \n");
            continue;
        }
        table.push_str(&format!("{:010} 00000 n \n", out.len()));
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(object);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    out.extend_from_slice(
        format!(
            "xref\n0 {0}\n{table}trailer\n<< /Size {0} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    out
}

const PAGES: usize = 4;
/// The page every case damages, counted from 1.
const HURT: usize = 2;

/// Object numbers: 1 catalogue, 2 page tree, 3 font, then a page and its
/// content for each page.
fn page_object(n: usize) -> usize {
    2 + 2 * n
}

/// The page objects of a sound file, to be damaged by the case.
fn objects() -> Vec<Vec<u8>> {
    let kids: String = (1..=PAGES)
        .map(|n| format!("{} 0 R ", page_object(n)))
        .collect();
    let mut objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        format!("<< /Type /Pages /Count {PAGES} /Kids [{kids}] >>").into_bytes(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_vec(),
    ];
    for n in 1..=PAGES {
        objects.push(page("/Type /Page", n, "").into_bytes());
        let content = format!("BT /F1 24 Tf 60 700 Td ({}) Tj ET", words(n));
        objects.push(stream(
            &format!("/Length {}", content.len()),
            content.as_bytes(),
        ));
    }
    objects
}

fn page(kind: &str, n: usize, more: &str) -> String {
    format!(
        "<< {kind} /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {} 0 R /Resources << /Font << /F1 3 0 R >> >> {more} >>",
        page_object(n) + 1
    )
}

fn content(n: usize) -> Vec<u8> {
    format!("BT /F1 24 Tf 60 700 Td ({}) Tj ET", words(n)).into_bytes()
}

/// A file whose hurt page's content is written with this in place of a length.
fn with_length(length: &str) -> Vec<u8> {
    let mut o = objects();
    o[page_object(HURT)] = stream(length, &content(HURT));
    file(&o)
}

/// A file whose hurt page is this object.
fn with_page(object: String) -> Vec<u8> {
    let mut o = objects();
    o[page_object(HURT) - 1] = object.into_bytes();
    file(&o)
}

fn no_length() -> Vec<(&'static str, Vec<u8>)> {
    let mut two_ends = objects();
    let mut data = content(HURT);
    data.extend_from_slice(b"\nendstream\nendobj\n%");
    two_ends[page_object(HURT)] = stream("/Length 7", &data);
    vec![
        ("no length", with_length("")),
        ("length below nothing", with_length("/Length -1")),
        (
            "length of an object that is not there",
            with_length("/Length 99 0 R"),
        ),
        ("length that is a word", with_length("/Length /None")),
        (
            "length too long for a computer word",
            with_length("/Length 99999999999999999999999"),
        ),
        ("length far past the end", with_length("/Length 900000")),
        ("a wrong length and two ends", file(&two_ends)),
    ]
}

fn dropped_page() -> Vec<(&'static str, Vec<u8>)> {
    let more = |more: &str| with_page(page("/Type /Page", HURT, more));
    let mut lost_kids = objects();
    lost_kids[1] = String::from_utf8(lost_kids[1].clone())
        .unwrap()
        .replace("/Kids", "/Zood 99999999999999999999999 /Kids")
        .into_bytes();
    vec![
        (
            "a number too long for a computer word",
            more("/StructParents 99999999999999999999999"),
        ),
        (
            "the same, below nothing",
            more("/StructParents -99999999999999999999999"),
        ),
        ("a number with two signs", more("/UserUnit --1")),
        ("a number with two points", more("/UserUnit 1.0.0")),
        ("a word that means nothing", more("/Zood undefined")),
        ("no kind", with_page(page("", HURT, ""))),
        ("a kind misspelt", with_page(page("/Type /Pgae", HURT, ""))),
        ("the page tree itself", file(&lost_kids)),
        ("page in a compressed container", in_a_container("/Length")),
        ("a container with no length", in_a_container("/Lengtx")),
        (
            "a page calling itself a branch",
            with_page(page("/Type /Pages", HURT, "")),
        ),
        ("a branch with no kind", branch("")),
        ("a branch calling itself a page", branch("/Type /Page")),
        ("a page written inside the page tree", {
            let mut o = objects();
            let tree = String::from_utf8(o[1].clone()).unwrap();
            let kid = format!("{} 0 R", page_object(HURT));
            o[1] = tree
                .replace(&kid, &page("/Type /Page", HURT, ""))
                .into_bytes();
            file(&o)
        }),
        ("the page tree written inside the catalogue", {
            let mut o = objects();
            let tree = String::from_utf8(o[1].clone()).unwrap();
            o[0] = format!("<< /Type /Catalog /Pages {tree} >>").into_bytes();
            file(&o)
        }),
        ("a string that is never closed", {
            with_page(page("/Type /Page", HURT, "/Zood (never closed"))
        }),
        ("another object standing where one should", {
            // An object nothing needs says it is the hurt page.
            let mut o = objects();
            o.push(b"<< >>".to_vec());
            let (spare, hurt) = (o.len(), page_object(HURT));
            let sound = String::from_utf8(file(&o)).unwrap();
            sound
                .replace(&format!("\n{spare} 0 obj"), &format!("\n{hurt}  0 obj"))
                .into_bytes()
        }),
        ("a page named by the wrong generation", {
            let sound = String::from_utf8(file(&objects())).unwrap();
            let n = page_object(HURT);
            sound
                .replace(&format!("{n} 0 R"), &format!("{n} 3 R"))
                .into_bytes()
        }),
        ("a content that says the wrong generation", {
            let sound = String::from_utf8(file(&objects())).unwrap();
            let n = page_object(HURT) + 1;
            sound
                .replace(&format!("\n{n} 0 obj"), &format!("\n{n} 3 obj"))
                .into_bytes()
        }),
        ("a table with another generation than the page", {
            let sound = String::from_utf8(file(&objects())).unwrap();
            let n = page_object(HURT);
            let at = sound.find(&format!("\n{n} 0 obj")).unwrap() + 1;
            sound
                .replace(&format!("{at:010} 00000"), &format!("{at:010} 00004"))
                .into_bytes()
        }),
        ("a value with no key and a key with no value", {
            with_page(page("/Type /Page", HURT, "/Zood 1 2 /Last"))
        }),
    ]
}

/// The middle pages under a branch of their own, which says this of its kind.
fn branch(kind: &str) -> Vec<u8> {
    let mut o = objects();
    let number = o.len() + 1;
    o[1] = format!(
        "<< /Type /Pages /Count {PAGES} /Kids [{} 0 R {number} 0 R {} 0 R] >>",
        page_object(1),
        page_object(4)
    )
    .into_bytes();
    o.push(
        format!(
            "<< {kind} /Parent 2 0 R /Count 2 /Kids [{} 0 R {} 0 R] >>",
            page_object(2),
            page_object(3)
        )
        .into_bytes(),
    );
    file(&o)
}

/// The pages kept in an object stream, the way most programs write them today;
/// its length goes by the key `length`.
fn in_a_container(length: &str) -> Vec<u8> {
    let mut o = objects();
    let (mut index, mut body) = (String::new(), String::new());
    for n in 1..=PAGES {
        let more = if n == HURT {
            "/StructParents 99999999999999999999999"
        } else {
            ""
        };
        index.push_str(&format!("{} {} ", page_object(n), body.len()));
        body.push_str(&page("/Type /Page", n, more));
        body.push('\n');
        o[page_object(n) - 1] = Vec::new();
    }
    let first = index.len();
    let data = index + &body;
    let container = o.len() + 1;
    o.push(stream(
        &format!(
            "/Type /ObjStm /N {PAGES} /First {first} {length} {}",
            data.len()
        ),
        data.as_bytes(),
    ));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut table = vec![0u8, 0, 0, 0, 0, 255];
    for (i, object) in o.iter().enumerate() {
        let number = i + 1;
        if object.is_empty() {
            let place = (number - page_object(1)) / 2;
            table.push(2);
            table.extend_from_slice(&(container as u32).to_be_bytes());
            table.push(place as u8);
            continue;
        }
        table.push(1);
        table.extend_from_slice(&(out.len() as u32).to_be_bytes());
        table.push(0);
        out.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        out.extend_from_slice(object);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    let number = o.len() + 1;
    table.push(1);
    table.extend_from_slice(&(xref as u32).to_be_bytes());
    table.push(0);
    out.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
    out.extend_from_slice(&stream(
        &format!(
            "/Type /XRef /Size {} /W [1 4 1] /Root 1 0 R /Length {}",
            number + 1,
            table.len()
        ),
        &table,
    ));
    out.extend_from_slice(format!("\nendobj\nstartxref\n{xref}\n%%EOF\n").as_bytes());
    out
}

fn every_case() -> Vec<(&'static str, Vec<u8>)> {
    let mut all = no_length();
    all.extend(dropped_page());
    all
}

/// Which pages a file holds, in order, by the words on them (0: none).
fn sheets(bytes: Vec<u8>) -> Result<Vec<usize>, String> {
    let doc = Document::open(bytes, None).map_err(|e| e.to_string())?;
    Ok((0..doc.page_count())
        .map(|i| {
            let text = doc.extract_text(i).unwrap_or_default();
            (1..=PAGES).find(|&n| text.contains(&words(n))).unwrap_or(0)
        })
        .collect())
}

/// Runs `tool` over every case and names each that gave other pages than
/// `expected`.
fn each(expected: &[usize], tool: impl Fn(Vec<u8>) -> Result<Vec<u8>, String>) {
    let wrong: Vec<String> = every_case()
        .into_iter()
        .filter_map(|(name, bytes)| {
            let got = tool(bytes).and_then(sheets);
            (got.as_deref() != Ok(expected))
                .then(|| format!("{name}: pages {got:?}, not {expected:?}"))
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

fn font() -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../../tests/fonts/NotoNaskhArabic-Variable.ttf",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// The file a tool that is handed the whole file gives back.
fn made(op: &str, args: &str, blobs: Vec<Vec<u8>>) -> Result<Vec<u8>, String> {
    let mut reply = call_static(op, args, blobs).map_err(|e| e.to_string())?;
    Ok(reply.blobs.swap_remove(0))
}

/// The file after a tool that changes the open one, and a save.
fn changed(op: &str, args: &str, bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut doc = Document::open(bytes, None).map_err(|e| e.to_string())?;
    doc.call(op, args, vec![]).map_err(|e| e.to_string())?;
    doc.save().map_err(|e| e.to_string())
}

#[test]
fn every_page_is_read() {
    each(&[1, 2, 3, 4], Ok);
}

#[test]
fn delete_takes_away_the_page_asked_for() {
    each(&[1, 2, 4], |bytes| {
        changed("pages.delete", r#"{"pages":[2]}"#, bytes)
    });
}

#[test]
fn extract_gives_the_pages_asked_for() {
    each(&[2, 3], |bytes| {
        let mut doc = Document::open(bytes, None).map_err(|e| e.to_string())?;
        let mut reply = doc
            .call("pages.extract", r#"{"pages":[1,2]}"#, vec![])
            .map_err(|e| e.to_string())?;
        Ok(reply.blobs.swap_remove(0))
    });
}

#[test]
fn combine_keeps_every_page() {
    each(&[1, 2, 3, 4, 1, 2, 3, 4], |bytes| {
        made("pages.combine", "{}", vec![bytes, file(&objects())])
    });
}

#[test]
fn redact_leaves_the_words_outside_the_box() {
    // A box at the foot of the hurt page, where there is nothing.
    each(&[1, 2, 3, 4], |bytes| {
        made(
            "redact.apply",
            r#"{"marks":[{"page":1,"rects":[{"x":10,"y":800,"width":20,"height":20}]}]}"#,
            vec![bytes],
        )
    });
}

#[test]
fn redact_takes_the_words_under_the_box() {
    each(&[1, 0, 3, 4], |bytes| {
        made(
            "redact.apply",
            r#"{"marks":[{"page":1,"rects":[{"x":40,"y":100,"width":400,"height":60}]}]}"#,
            vec![bytes],
        )
    });
}

#[test]
fn flatten_keeps_every_page() {
    each(&[1, 2, 3, 4], |bytes| {
        made("forms.flatten", "{}", vec![bytes, font()])
    });
}

#[test]
fn a_text_layer_goes_on_the_page_that_was_read() {
    let layer = |bytes| {
        made(
            "ocr.add_text_layer",
            r#"{"pages":[{"index":2,"words":[{"text":"Scanned","bbox":[60,300,200,330]}]}]}"#,
            vec![bytes, font()],
        )
    };
    each(&[1, 2, 3, 4], layer);
    for (name, bytes) in every_case() {
        let doc = Document::open(layer(bytes).unwrap(), None).unwrap();
        let on: Vec<usize> = (0..doc.page_count())
            .filter(|&i| doc.extract_text(i).unwrap().contains("Scanned"))
            .collect();
        assert_eq!(on, [2], "{name}: the page the words were put on");
    }
}

#[test]
fn a_change_saved_to_the_file_keeps_every_page() {
    each(&[1, 2, 3, 4], |bytes| {
        let saved = changed(
            "pages.rotate",
            r#"{"pages":[1],"quarterTurns":1}"#,
            bytes.clone(),
        )?;
        assert!(saved.starts_with(&bytes), "the opened bytes are kept");
        Ok(saved)
    });
}

/// The same faults in a file with a password, whose objects are read twice:
/// once as they stand, once decrypted.
#[test]
fn a_protected_file_is_no_different() {
    let mut o = objects();
    o[page_object(HURT) - 1] =
        page("/Type /Page", HURT, "/Zood /AAAAAAAAAAAAAAAAAAAAAAAA").into_bytes();
    let locked = made(
        "protect.set",
        r#"{"openPassword":"zood","ownerPassword":"owner"}"#,
        vec![file(&o)],
    )
    .unwrap();
    // Same number of bytes each time, so the file's table stays right.
    let swap = |from: &[u8], to: &[u8]| {
        assert_eq!(from.len(), to.len());
        let mut out = locked.clone();
        let mut found = 0;
        for at in 0..out.len() - from.len() {
            if out[at..].starts_with(from) {
                out[at..at + to.len()].copy_from_slice(to);
                found += 1;
            }
        }
        assert!(found > 0, "nothing to damage in the protected file");
        out
    };
    for (name, bytes) in [
        ("no length", swap(b"/Length ", b"/Lengtx ")),
        (
            "a long number",
            swap(b"/AAAAAAAAAAAAAAAAAAAAAAAA", b" 999999999999999999999999"),
        ),
    ] {
        // Extract hands back what the tools see, page by page.
        let mut doc = Document::open(bytes, Some("zood")).unwrap();
        let mut reply = doc
            .call("pages.extract", r#"{"pages":[0,1,2,3]}"#, vec![])
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let got = sheets(reply.blobs.swap_remove(0));
        assert_eq!(got, Ok(vec![1, 2, 3, 4]), "{name}");
    }
}
