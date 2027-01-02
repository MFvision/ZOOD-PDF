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

/// A page's list of contents that names more than its contents (row L35).
/// PDFium passes over what is not there and draws the rest.
fn contents_lists() -> Vec<(&'static str, Vec<u8>)> {
    let content = page_object(HURT) + 1;
    let sound = page("/Type /Page", HURT, "");
    let one = format!("/Contents {content} 0 R");
    assert!(sound.contains(&one));
    let with = |list: &str| with_page(sound.replace(&one, &format!("/Contents {list}")));
    let mut apart = objects();
    apart[page_object(HURT) - 1] = sound
        .replace(&one, &format!("/Contents {} 0 R", apart.len() + 1))
        .into_bytes();
    apart.push(format!("[99 0 R {content} 0 R null]").into_bytes());
    vec![
        (
            "contents naming an object that is not there",
            with(&format!("[99 0 R {content} 0 R]")),
        ),
        (
            "contents with null and a number",
            with(&format!("[null 5 {content} 0 R]")),
        ),
        (
            "contents naming what is no content",
            with(&format!("[1 0 R {content} 0 R]")),
        ),
        ("a list of contents kept apart", file(&apart)),
    ]
}

/// The file's own index saying the wrong place for objects: bytes put in or
/// taken out by hand, or by a program that rewrote the line ends (row L34).
/// PDFium shows all four pages of every one of them.
fn wrong_index() -> Vec<(&'static str, Vec<u8>)> {
    let sound = file(&objects());
    let page = page_object(HURT);
    let contained = in_a_container("/Length");
    vec![
        ("every place 1 too far", misplaced(&sound, |_, at| at + 1)),
        ("every place 7 too far", misplaced(&sound, |_, at| at + 7)),
        (
            "every place past the end",
            misplaced(&sound, |_, at| at + 100_000),
        ),
        ("every place 0", misplaced(&sound, |_, _| 0)),
        (
            "the catalogue's place",
            misplaced(&sound, |n, at| at + 7 * usize::from(n == 1)),
        ),
        (
            "the page tree's place",
            misplaced(&sound, |n, at| at + 7 * usize::from(n == 2)),
        ),
        (
            "one page's place, which PDFium leaves blank",
            misplaced(&sound, |n, at| at + 7 * usize::from(n == page)),
        ),
        (
            "every object said to be free",
            replaced(&sound, " n \n", " f \n"),
        ),
        ("a table that is not where it is said", nowhere(&sound)),
        (
            "every place in a compressed index",
            in_a_container_at("/Length", 7),
        ),
        ("a compressed index that is not found", nowhere(&contained)),
    ]
}

/// A file kept inside this one, or words that look like one: an older page
/// with other words, and another catalogue. None of it is this file's, so with
/// the index wrong it must not be taken for it (row L40: the tools wrote page
/// 2 with the words kept inside, and said done). PDFium shows the four pages
/// of every one of these, as they are.
fn a_file_inside() -> Vec<(&'static str, Vec<u8>)> {
    let (page_of, content_of) = (page_object(HURT), page_object(HURT) + 1);
    let mut inner = format!("{content_of} 0 obj\n").into_bytes();
    let other = b"BT /F1 24 Tf 60 700 Td (Another) Tj ET";
    inner.extend_from_slice(&stream(&format!("/Length {}", other.len()), other));
    inner.extend_from_slice(
        format!(
            "\nendobj\n{page_of} 0 obj\n{}\nendobj\n1 0 obj\n<< /Type /Catalog /Pages 99 0 R >>\nendobj\n\
             trailer\n<< /Root 1 0 R /Size 2 >>\n",
            page("/Type /Page", PAGES, "")
        )
        .as_bytes(),
    );
    let long = format!("/Length {}", inner.len());
    let around = |before: &str, after: &str| {
        let mut out = before.as_bytes().to_vec();
        out.extend_from_slice(&inner);
        out.extend_from_slice(after.as_bytes());
        out
    };
    let with = |kept: Vec<u8>| {
        let mut o = objects();
        o.push(kept);
        file(&o)
    };
    let in_stream = with(stream(&long, &inner));
    let in_string = with(around("(", ")"));
    let padded = with(around(
        &format!("<< {long} >>\nstream\n"),
        &format!("{}\nendstream", " ".repeat(300)),
    ));
    let far = |file: &[u8]| misplaced(file, |_, at| at + 7);
    let mut all = vec![];
    for (name, before, after) in contained(inner.len()) {
        let kept = with(around(&before, after));
        all.push((name, far(&kept)));
        all.push((name, nowhere(&kept)));
    }
    all.extend([
        ("in a stream", far(&in_stream)),
        ("in a stream, no index", nowhere(&in_stream)),
        ("in a stream with blanks at its end", far(&padded)),
        ("in a string", far(&in_string)),
        ("in a string, no index", nowhere(&in_string)),
        (
            "in a string in a dictionary",
            far(&with(around("<< /A [ 1 (", ") ] >>"))),
        ),
        (
            "in a string between objects",
            far(&before_the_table(&file(&objects()), &around("(", ")\n"))),
        ),
        ("the catalogue's place wrong, and a page's an older one", {
            // An update gave the page's content anew; the table was not told.
            let mut o = objects();
            o[content_of - 1] = stream(&format!("/Length {}", other.len()), other);
            let words = content(HURT);
            let mut newer = format!("{content_of} 0 obj\n").into_bytes();
            newer.extend_from_slice(&stream(&format!("/Length {}", words.len()), &words));
            newer.extend_from_slice(b"\nendobj\n");
            misplaced(&before_the_table(&file(&o), &newer), |n, at| {
                at + 7 * usize::from(n == 1)
            })
        }),
    ]);
    all
}

/// What can stand around objects kept inside this file when their own container
/// is badly made (row L47): the words before them and after them.
type Around = (&'static str, String, &'static str);

fn stream_of(dict: &str, length: usize) -> String {
    format!(
        "{}\nstream\n",
        dict.replace("LONG", &format!("/Length {length}"))
    )
}

/// The containers PDFium still reads as one thing: what is in them is not this
/// file's.
fn contained(length: usize) -> Vec<Around> {
    let of = |dict: &str| stream_of(dict, length);
    let end = "\nendstream";
    vec![
        ("a stray word", of("<< /A 1 junk LONG >>"), end),
        (
            "a string closed too early",
            of("<< /Note (a ) stream of words) LONG >>"),
            end,
        ),
        ("a number for a key", of("<< 12 LONG >>"), end),
        (
            "two lengths, the first too short",
            of("<< /Length 5 LONG >>"),
            end,
        ),
        (
            "a remark before the end",
            of("<< LONG >>"),
            "\n% a remark\nendstream",
        ),
        (
            "a dictionary in a list",
            of("[ << LONG >>"),
            "\nendstream ]",
        ),
        ("a string, then a stray word", "<< /A (".into(), ") junk >>"),
        ("a string in a list never closed", "[ 1 (".into(), ") "),
        ("a string after a stray bracket", ") (".into(), ")"),
        (
            "a string in a dictionary never closed",
            "<< /A (".into(),
            ")",
        ),
        ("a name, then a string", "/A (".into(), ")"),
        ("a hex string, then a string", "<4142> (".into(), ")"),
    ]
}

/// The containers PDFium gives up on: it takes the objects in them for this
/// file's, and the tools must take what the screen shows.
fn not_contained(length: usize) -> Vec<Around> {
    let of = |dict: &str| stream_of(dict, length);
    let end = "\nendstream";
    vec![
        ("a dictionary never closed", of("<< LONG"), end),
        ("a dictionary closed with one bracket", of("<< LONG >"), end),
        ("a key with no value", of("<< LONG /B >>"), end),
        ("a list never closed", of("<< /K [ 1 2 LONG >>"), end),
        ("a hex string never closed", of("<< /H <41 LONG >>"), end),
        (
            "two lengths, the second too short",
            of("<< LONG /Length 5 >>"),
            end,
        ),
        (
            "words before the dictionary",
            of("junk words << LONG >>"),
            end,
        ),
        ("a null before the dictionary", of("null << LONG >>"), end),
        ("no end at all", of("<< LONG >>"), ""),
        ("a name with nothing in it", of("<< / [ LONG >>"), end),
        (
            "a hex string never closed, then a string",
            "<< /H <41 >> (".into(),
            ")",
        ),
    ]
}

/// `file` with `more` put in before its table, which is still found.
fn before_the_table(file: &[u8], more: &[u8]) -> Vec<u8> {
    let at = file.windows(6).rposition(|w| w == b"\nxref\n").unwrap() + 1;
    let out = [&file[..at], more, &file[at..]].concat();
    let said = |at: usize| format!("startxref\n{at}\n");
    replaced(&out, &said(at), &said(at + more.len()))
}

/// `file` saying that its index is where there is none.
fn nowhere(file: &[u8]) -> Vec<u8> {
    let at = file.windows(10).rposition(|w| w == b"startxref\n").unwrap();
    let mut out = file[..at].to_vec();
    out.extend_from_slice(b"startxref\n33\n%%EOF\n");
    out
}

/// `file` with the places in its table changed: an object's number and place.
fn misplaced(file: &[u8], to: impl Fn(usize, usize) -> usize) -> Vec<u8> {
    let text = std::str::from_utf8(file).unwrap();
    let table = text.rfind("\nxref\n").unwrap();
    let mut number = 0;
    let mut out = text[..table].to_string();
    for line in text[table..].split_inclusive('\n') {
        if line.ends_with(" n \n") || line.ends_with(" f \n") {
            if number > 0 {
                let at = to(number, line[..10].parse().unwrap());
                out.push_str(&format!("{at:010}{}", &line[10..]));
            } else {
                out.push_str(line);
            }
            number += 1;
        } else {
            out.push_str(line);
        }
    }
    out.into_bytes()
}

fn replaced(file: &[u8], from: &str, to: &str) -> Vec<u8> {
    let text = std::str::from_utf8(file).unwrap();
    text.replace(from, to).into_bytes()
}

/// The pages kept in an object stream, the way most programs write them today;
/// its length goes by the key `length`.
fn in_a_container(length: &str) -> Vec<u8> {
    in_a_container_at(length, 0)
}

/// The same, with every place in its index `off` too far.
fn in_a_container_at(length: &str, off: usize) -> Vec<u8> {
    packed(length, off, 0)
}

/// The same, with the first `also` objects packed after the pages: the
/// catalogue, the page tree, the font.
fn packed(length: &str, off: usize, also: usize) -> Vec<u8> {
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
    for n in 1..=also {
        index.push_str(&format!("{n} {} ", body.len()));
        body.push_str(&String::from_utf8(std::mem::take(&mut o[n - 1])).unwrap());
        body.push('\n');
    }
    let first = index.len();
    let data = index + &body;
    let container = o.len() + 1;
    o.push(stream(
        &format!(
            "/Type /ObjStm /N {} /First {first} {length} {}",
            PAGES + also,
            data.len()
        ),
        data.as_bytes(),
    ));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut table = vec![0u8, 0, 0, 0, 0, 255];
    for (i, object) in o.iter().enumerate() {
        let number = i + 1;
        if object.is_empty() {
            let place = match number < page_object(1) {
                true => PAGES + number - 1,
                false => (number - page_object(1)) / 2,
            };
            table.push(2);
            table.extend_from_slice(&(container as u32).to_be_bytes());
            table.push(place as u8);
            continue;
        }
        table.push(1);
        table.extend_from_slice(&((out.len() + off) as u32).to_be_bytes());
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
    all.extend(contents_lists());
    all.extend(wrong_index());
    all.extend(a_file_inside());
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

/// In a file with a wrong index, a stream whose end is not said took in the
/// object after it, page 3: the tools had no such page, and deleting page 2
/// took both (L67). PDFium ends it at `endobj`, also where `endstream` has
/// other letters beside it, and shows all four pages of every one of these.
#[test]
fn a_stream_with_no_end_of_its_own_stops_at_the_end_of_its_object() {
    let hurt = |length: &str, end: &str| {
        let mut o = objects();
        let own = content(HURT);
        o[page_object(HURT)] = [
            format!("<< {length} >>\nstream\n").as_bytes(),
            &own,
            end.as_bytes(),
        ]
        .concat();
        file(&o)
    };
    let right = format!("/Length {}", content(HURT).len());
    for length in [right.as_str(), "", "/Length 7", "/Length 900000"] {
        for end in ["", "\nendstreams", "\n.endstream", "\nendobj", "endstream"] {
            let sound = hurt(length, end);
            for bytes in [misplaced(&sound, |_, at| at + 7), sound] {
                let pages = sheets(bytes.clone()).unwrap();
                assert_eq!(pages, [1, 2, 3, 4], "{length:?} {end:?}");
                let left = changed("pages.delete", r#"{"pages":[1]}"#, bytes).unwrap();
                assert_eq!(sheets(left).unwrap(), [1, 3, 4], "{length:?} {end:?}");
            }
        }
    }
}

/// A stream whose length is wrong and whose data holds the word `endobj` or
/// `endstream` itself: PDFium ends it at the first of them, so the screen
/// shows the page without what comes after. The text read and the tools went
/// on to the last one, and saved words the person had never seen (L125).
#[test]
fn a_wrong_length_ends_the_page_where_the_screen_ends_it() {
    let inside = [
        "\n% the word endobj is here\n",
        "\n% the word endstream is here\n",
        " BT /F1 12 Tf 60 600 Td (a endobj b) Tj ET ",
        " BT /F1 12 Tf 60 600 Td (a endstream b) Tj ET ",
        "\n%Xendstream endobj\n",
    ];
    let after = b" BT /F1 24 Tf 60 500 Td (Afterwards) Tj ET";
    let mut wrong = Vec::new();
    for middle in inside {
        let data = [&content(HURT), middle.as_bytes(), after].concat();
        let n = data.len();
        for (length, all) in [(n, true), (9, false), (n + 10, false), (900_000, false)] {
            let mut o = objects();
            o[page_object(HURT)] = stream(&format!("/Length {length}"), &data);
            let none = stream("", &data);
            let sound = file(&o);
            o[page_object(HURT)] = none;
            let mut files = vec![
                (sound.clone(), all),
                (misplaced(&sound, |_, at| at + 7), all),
            ];
            files.push((file(&o), false));
            for (k, (bytes, all)) in files.into_iter().enumerate() {
                let read = |bytes: Vec<u8>, page: usize| {
                    let doc = Document::open(bytes, None).unwrap();
                    let text = doc.extract_text(page).unwrap_or_default();
                    (text.contains(&words(HURT)), text.contains("Afterwards"))
                };
                let got = [
                    read(bytes.clone(), HURT - 1),
                    read(
                        made("forms.flatten", "{}", vec![bytes.clone(), font()]).unwrap(),
                        HURT - 1,
                    ),
                    read(extracted(bytes).unwrap(), 0),
                ];
                if got != [(true, all); 3] {
                    wrong.push(format!(
                        "{middle:?}, length {length} of {n}, file {k}: {got:?}"
                    ));
                }
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// A file whose index is wrong is saved with one that stands alone. It led
/// back to the wrong one, which the screen's engine checks first: it then went
/// through the whole file instead, and a string left open in there took in
/// all that had been appended, so the change was not on the screen (L66).
#[test]
fn a_file_with_a_wrong_index_is_saved_with_a_whole_one() {
    let mut open = objects();
    open.push(b"(a text left open".to_vec());
    let open = misplaced(&file(&open), |n, at| at + 7 * usize::from(n == 1));
    let cases = wrong_index()
        .into_iter()
        .chain([("a text left open", open)]);
    for (name, bytes) in cases {
        let length = bytes.len();
        let saved = changed("pages.rotate", r#"{"pages":[1],"quarterTurns":1}"#, bytes).unwrap();
        assert_eq!(sheets(saved.clone()).unwrap(), [1, 2, 3, 4], "{name}");
        let update = String::from_utf8_lossy(&saved[length.min(saved.len())..]).into_owned();
        assert!(!update.contains("/Prev"), "{name}: {update}");
        let Some((_, table)) = update.split_once("\nxref\n") else {
            continue;
        };
        let mut number = 0;
        let mut told = 0;
        for line in table.lines().take_while(|line| *line != "trailer") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            match parts[..] {
                [first, _] => number = first.parse().unwrap(),
                [at, _, kind] => {
                    let at: usize = at.parse().unwrap();
                    let header = format!("{number} 0 obj");
                    let stands = saved[at..].starts_with(header.as_bytes());
                    assert!(kind == "f" || stands, "{name}: object {number} at {at}");
                    told += 1;
                    number += 1;
                }
                _ => panic!("{name}: {line}"),
            }
        }
        assert!(told > 2 * PAGES, "{name}: {told} objects");
    }
}

/// The same for a file that keeps its pages in an object stream, which is how
/// most are written. Where the index cannot be read at all, its own length
/// being wrong, the one saved with a change told of none of them, and other
/// programs refused a file they had opened before (L187).
#[test]
fn a_file_of_packed_objects_with_a_wrong_index_is_saved_with_a_whole_one() {
    let cases = [(7, 0), (100_000, 0), (7, 1), (7, 3), (100_000, 2)];
    let cases = cases
        .into_iter()
        .flat_map(|case| [(case, true), (case, false)]);
    for ((off, also), readable) in cases {
        let mut bytes = packed("/Length", off, also);
        if !readable {
            let at = bytes.windows(8).rposition(|w| w == b"/Length ").unwrap() + 8;
            bytes[at] += 1;
        }
        let length = bytes.len();
        let saved = changed("pages.rotate", r#"{"pages":[0],"quarterTurns":1}"#, bytes).unwrap();
        assert_eq!(sheets(saved.clone()).unwrap(), [1, 2, 3, 4]);
        let update = &saved[length..];
        let text = String::from_utf8_lossy(update);
        assert!(!text.contains("/Prev"), "{text}");
        let index = text.split_once("/Index [").unwrap().1;
        let index = index.split_once(']').unwrap().0;
        let index: Vec<usize> = index.split(' ').map(|n| n.parse().unwrap()).collect();
        let numbers = index.as_chunks::<2>().0.iter();
        let numbers = numbers.flat_map(|&[first, count]| first..first + count);
        let xref = update.windows(5).rposition(|w| w == b"/XRef").unwrap();
        let rows = update[xref..].windows(8).position(|w| w == b"\nstream\n");
        let rows = update[xref + rows.unwrap() + 8..].as_chunks::<7>().0;
        let mut told = Vec::new();
        for (number, row) in numbers.zip(rows) {
            let place = u32::from_be_bytes([row[1], row[2], row[3], row[4]]) as usize;
            let more = usize::from(u16::from_be_bytes([row[5], row[6]]));
            match row[0] {
                0 => assert_eq!(number, 0),
                1 => assert!(saved[place..].starts_with(format!("{number} 0 obj").as_bytes())),
                // In the order they are packed in.
                _ => {
                    let packed = match more < PAGES {
                        true => page_object(more + 1),
                        false => more - PAGES + 1,
                    };
                    assert_eq!((packed, place), (number, 2 * PAGES + 4));
                }
            }
            told.push(number);
        }
        let all: Vec<usize> = (0..2 * PAGES + 4).collect();
        assert_eq!(told[..all.len()], all, "{off}, {also}, {readable}");
    }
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

/// Pages 2 and 3 of a file, taken out of it.
fn extracted(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut doc = Document::open(bytes, None).map_err(|e| e.to_string())?;
    let mut reply = doc
        .call("pages.extract", r#"{"pages":[1,2]}"#, vec![])
        .map_err(|e| e.to_string())?;
    Ok(reply.blobs.swap_remove(0))
}

#[test]
fn extract_gives_the_pages_asked_for() {
    each(&[2, 3], extracted);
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
        // An index that is nowhere cannot be added to: the file is written whole.
        let nowhere = bytes.ends_with(b"startxref\n33\n%%EOF\n");
        assert!(
            nowhere || saved.starts_with(&bytes),
            "the opened bytes are kept"
        );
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

/// The last byte of what is protected is any byte. One that looks like half a
/// line end was taken for one, and its page came out blank: 1 run in 75 of the
/// test above (L69). Of so many pieces some always have such a byte.
#[test]
fn what_is_protected_is_whole_whatever_byte_it_ends_in() {
    const PIECES: usize = 2000;
    let mut o = objects();
    let first = o.len() + 1;
    let pieces: String = (0..PIECES).map(|n| format!("{} 0 R ", first + n)).collect();
    o[page_object(HURT) - 1] = page("/Type /Page", HURT, &format!("/Zood [{pieces}]")).into_bytes();
    for n in 0..PIECES {
        let data = format!("piece {n:04}");
        o.push(stream(&format!("/Length {}", data.len()), data.as_bytes()));
    }
    let asked = r#"{"openPassword":"zood","ownerPassword":"owner"}"#;
    let locked = made("protect.set", asked, vec![file(&o)]).unwrap();
    // No length, and a wrong one, which was mended elsewhere.
    for (from, to) in [
        (b"/Length 32", b"/Lengtx 32"),
        (b"/Length 32", b"/Length 12"),
    ] {
        let mut hurt = locked.clone();
        for at in 0..hurt.len() - from.len() {
            if hurt[at..].starts_with(from) {
                hurt[at..at + to.len()].copy_from_slice(to);
            }
        }
        let doc = warraq_pdf::PdfDocument::open(hurt, Some("zood")).unwrap();
        let whole = doc
            .doc_ref()
            .objects
            .values()
            .filter_map(|o| o.as_stream().ok())
            .filter_map(|s| s.decompressed_content().ok())
            .filter(|data| data.starts_with(b"piece ") && data.len() == 10)
            .count();
        assert_eq!(whole, PIECES, "{}", String::from_utf8_lossy(to));
    }
}

#[test]
fn hidden_information_is_removed_and_every_page_kept() {
    each(&[1, 2, 3, 4], |bytes| {
        made("redact.scrub", r#"{"remove":["metadata"]}"#, vec![bytes])
    });
}

#[test]
fn a_password_goes_on_and_every_page_stays() {
    for (name, bytes) in every_case() {
        let locked = made("protect.set", r#"{"openPassword":"zood"}"#, vec![bytes])
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let doc = Document::open(locked, Some("zood")).unwrap();
        assert_eq!(doc.page_count(), PAGES, "{name}");
        let text = doc.extract_text(HURT).unwrap();
        assert!(text.contains(&words(HURT + 1)), "{name}: {text}");
    }
}

/// A file with a password whose index is wrong: read, changed and saved, it
/// still wants its password, and still has every page.
#[test]
fn a_protected_file_with_a_wrong_index_stays_protected() {
    let locked = made(
        "protect.set",
        r#"{"openPassword":"zood","ownerPassword":"owner"}"#,
        vec![file(&objects())],
    )
    .unwrap();
    // The table is text, the objects are not: each place is changed where it is.
    let table = locked
        .windows(6)
        .rposition(|w| w == b"\nxref\n")
        .expect("a table");
    let mut hurt = locked.clone();
    let mut at = table;
    while at + 20 <= hurt.len() {
        if hurt[at + 10..].starts_with(b" 00000 n") {
            let place = std::str::from_utf8(&hurt[at..at + 10]).unwrap();
            let place = format!("{:010}", place.parse::<usize>().unwrap() + 7);
            hurt[at..at + 10].copy_from_slice(place.as_bytes());
            at += 18;
        } else {
            at += 1;
        }
    }
    assert_ne!(hurt, locked);
    let mut doc = Document::open(hurt.clone(), Some("zood")).unwrap();
    doc.call("pages.delete", r#"{"pages":[2]}"#, vec![])
        .unwrap();
    let saved = doc.save().unwrap();
    assert!(saved.starts_with(&hurt), "the opened bytes are kept");
    assert!(Document::open(saved.clone(), None).is_err(), "no password");
    let doc = Document::open(saved, Some("zood")).unwrap();
    let on: Vec<String> = (0..doc.page_count())
        .map(|i| doc.extract_text(i).unwrap().trim().to_string())
        .collect();
    assert_eq!(on, [words(1), words(2), words(4)]);
}

/// Where no page can be found at all, the tools that write a file whole say
/// so. They wrote a file of 94 bytes that nothing opens, and called it done.
#[test]
fn a_file_with_no_pages_is_never_written() {
    let lost = replaced(&file(&objects()), "/Root 1 0 R", "/Root 99 0 R");
    for (op, args, blobs) in [
        ("forms.flatten", "{}", vec![lost.clone(), font()]),
        (
            "redact.scrub",
            r#"{"remove":["metadata"]}"#,
            vec![lost.clone()],
        ),
    ] {
        let got = made(op, args, blobs);
        assert!(
            got.as_ref().is_err_and(|e| e.starts_with("E_EDIT")),
            "{op}: {got:?}"
        );
    }
}

/// A page whose size cannot be used is shown 612 by 792 points, as PDFium
/// shows it. The engine took the number for one of millions of points, and a
/// box drawn over the words blacked out nothing (row L35).
#[test]
fn a_page_with_no_usable_size_has_the_usual_one() {
    let wrong: Vec<String> = [
        "[0 0 612 79200000000000000000000000]",
        "[0 0 -79200000000000000000000000 792]",
        "[0 0 0 0]",
        "[0 0 612]",
        "[0 0 612 /Tall]",
        "99 0 R",
    ]
    .into_iter()
    .filter_map(|size| {
        let sound = page("/Type /Page", HURT, "");
        let at = sound.find("/MediaBox").unwrap();
        let end = at + sound[at..].find(']').unwrap() + 1;
        let hurt = format!("{}/MediaBox {size}{}", &sound[..at], &sound[end..]);
        let bytes = with_page(hurt);
        let got = Document::open(bytes.clone(), None)
            .unwrap()
            .page_size(HURT - 1)
            .unwrap();
        // The words stand 700 points up: 92 from the top of 792.
        let redacted = made(
            "redact.apply",
            r#"{"marks":[{"page":1,"rects":[{"x":40,"y":60,"width":400,"height":50}]}]}"#,
            vec![bytes],
        )
        .and_then(sheets);
        (got != (612.0, 792.0) || redacted != Ok(vec![1, 0, 3, 4]))
            .then(|| format!("{size}: {got:?}, redacted {redacted:?}"))
    })
    .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Files that the screen shows with another page 2 than the one first written:
/// a tool that kept the first would work on a page nobody saw (row L47).
fn shown_with_another_page() -> Vec<(&'static str, Vec<u8>)> {
    let content_of = page_object(HURT) + 1;
    let other = b"BT /F1 24 Tf 60 700 Td (Another) Tj ET";
    let object = |number: &str| {
        let mut out = format!("{number} 0 obj\n").into_bytes();
        out.extend_from_slice(&stream(&format!("/Length {}", other.len()), other));
        out.extend_from_slice(b"\nendobj\n");
        out
    };
    // PDFium goes on past the first object, where it gave the container up.
    let inner = [object("90"), object(&content_of.to_string())].concat();
    let far = |file: &[u8]| misplaced(file, |_, at| at + 7);
    let mut all = vec![];
    for (name, before, after) in not_contained(inner.len()) {
        let mut o = objects();
        o.push([before.as_bytes(), &inner, after.as_bytes()].concat());
        let kept = file(&o);
        all.push((name, far(&kept)));
        all.push((name, nowhere(&kept)));
    }
    // A page whose content is no stream: the next page's words were read there.
    for (name, content) in [
        ("content that is a number", "12"),
        ("content that is a dictionary", "<< /A 1 >>"),
        ("content that is a string", "(Sheet)"),
    ] {
        let mut o = objects();
        o[content_of - 1] = content.into();
        all.push((name, file(&o)));
    }
    all
}

#[test]
fn a_tool_works_on_the_page_the_screen_shows() {
    let wrong: Vec<String> = shown_with_another_page()
        .into_iter()
        .filter_map(|(name, bytes)| {
            let read = sheets(bytes.clone());
            let taken = extracted(bytes).and_then(sheets);
            (read != Ok(vec![1, 0, 3, 4]) || taken != Ok(vec![0, 3]))
                .then(|| format!("{name}: read {read:?}, extracted {taken:?}"))
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Word with its layout, and PowerPoint, lay the words over a picture of the
/// page drawn without them. From a file with a wrong index the picture had the
/// words in it, and the live ones were hidden over it (bug list, L75).
#[test]
fn the_picture_behind_the_words_has_no_words_in_it() {
    let ink = |rgba: &[u8]| rgba.iter().step_by(4).filter(|red| **red < 128).count();
    let wrong: Vec<String> = every_case()
        .into_iter()
        .flat_map(|(name, bytes)| {
            let mut doc = Document::open(bytes, None).unwrap();
            (0..PAGES)
                .filter_map(|page| {
                    let whole = ink(&doc.render_page(page, 1.0).unwrap().rgba);
                    let asked = format!(r#"{{"page":{page},"scale":1}}"#);
                    let bare = doc.call("export.picture", &asked, vec![]).unwrap();
                    let left = ink(&bare.blobs[0]);
                    (whole == 0 || left > 0)
                        .then(|| format!("{name}, page {}: {left} dark dots of {whole}", page + 1))
                })
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
