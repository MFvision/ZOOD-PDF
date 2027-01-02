//! What ZOOD writes in Arabic is read right by other programs, not only by
//! its own reader.
//!
//! The fourth judge opened a PDF made in Cairo with Poppler and read "الرشكة"
//! where it says "الشركة"; Chrome's reader (PDFium) said the same, and both
//! read "السالم" for "السلام" in nearly every font. Warraq's own reader had it
//! right, so every test that asked only Warraq passed.
//!
//! The reader here is the plain one those programs have in common, with
//! Poppler's limits: characters are taken in the order they are drawn, a gap,
//! an overlap or a step off the line starts a new word, a letter drawn again
//! in its own place is dropped, `/ActualText` stands
//! where its first glyph began, and a right-to-left word is turned around
//! character by character. `tests/readers/score.py` asks the real programs:
//! run these tests with `WARRAQ_READERS_OUT` naming a folder, then it on the
//! files they leave there.
use lopdf::content::Content;
use lopdf::{Dictionary, Document as Pdf, Object};
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

const FONTS: [&str; 10] = [
    "Amiri-Regular",
    "Amiri-Bold",
    "Cairo-Variable",
    "IBMPlexSansArabic-Regular",
    "NotoNaskhArabic-Variable",
    "NotoNastaliqUrdu-Variable",
    "NotoSansArabic-Variable",
    "ScheherazadeNew-Regular",
    "Tajawal-Regular",
    "Vazirmatn-Variable",
];

/// The judge's word, the ligatures every letter pair of which was turned
/// round, letters whose dots are glyphs of their own, kerned rā' and wāw,
/// and words with harakat.
const WORDS: &str = "الشركة السلام ثلاثة لا الأحد لإدارة الآن علاقة إملاء خلال للأسف \
    شريك زيارة سر صر ضر نشر تقرير الرشد مشروع وزارة أوراق في لكن بني الخير \
    محمد لمحة نجم يحيى مُحَمَّد السَّلامُ عَلَيْكُمْ إلَّا اللّٰه بِسْمِ جداً شكراً مثلاً";

fn repo(path: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../../{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn font(name: &str) -> Vec<u8> {
    repo(&format!("tests/fonts/{name}.ttf"))
}

fn made(op: &str, args: &Value, blobs: Vec<Vec<u8>>) -> Vec<u8> {
    let reply = call_static(op, &args.to_string(), blobs).unwrap_or_else(|e| panic!("{op}: {e:?}"));
    reply.blobs.into_iter().next().unwrap()
}

fn is_rtl(c: char) -> bool {
    matches!(u32::from(c), 0x590..=0x8FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF)
        && !matches!(u32::from(c), 0x660..=0x669 | 0x6F0..=0x6F9)
}

#[derive(Debug)]
struct Shown {
    x: f32,
    y: f32,
    end: f32,
    size: f32,
    text: String,
}

fn number(o: &Object) -> f32 {
    o.as_float().unwrap_or(0.0)
}

struct Font {
    texts: std::collections::BTreeMap<u32, String>,
    widths: Vec<f32>,
}

fn dict<'a>(doc: &'a Pdf, d: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    let o = doc.dereference(d.get(key).ok()?).ok()?.1;
    o.as_dict().ok()
}

/// A font as ZOOD embeds one; `None` for any other.
fn font_of(doc: &Pdf, d: &Dictionary) -> Option<Font> {
    if !d
        .get(b"BaseFont")
        .ok()?
        .as_name()
        .ok()?
        .starts_with(b"WARRAQ+")
    {
        return None;
    }
    let map = doc.dereference(d.get(b"ToUnicode").ok()?).ok()?.1;
    let map = map.as_stream().ok()?.decompressed_content().ok()?;
    let below = doc.dereference(d.get(b"DescendantFonts").ok()?).ok()?.1;
    let below = doc.dereference(below.as_array().ok()?.first()?).ok()?.1;
    let widths = doc
        .dereference(below.as_dict().ok()?.get(b"W").ok()?)
        .ok()?
        .1;
    let widths = widths.as_array().ok()?.get(1)?.as_array().ok()?;
    Some(Font {
        texts: warraq_pdf::tounicode::parse(&map),
        widths: widths.iter().map(number).collect(),
    })
}

/// The glyphs a stream shows in ZOOD's fonts, in the order they are drawn.
/// The page's own scale and turn do not matter to the words, so only the
/// text matrix is followed.
fn shown(doc: &Pdf, content: &[u8], fonts: &Dictionary) -> Vec<Shown> {
    let mut out: Vec<Shown> = Vec::new();
    let (mut m, mut size) = ([1.0f32, 0.0, 0.0, 1.0, 0.0, 0.0], 12.0f32);
    let mut face: Option<Font> = None;
    // The marked text that is open, and the glyphs shown since.
    let mut marked: Vec<Option<(String, usize)>> = Vec::new();
    for op in Content::decode(content).unwrap().operations {
        match op.operator.as_str() {
            "BT" => m = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "Tm" => (0..6).for_each(|i| m[i] = number(&op.operands[i])),
            "Td" => m[4] += number(&op.operands[0]) * m[0],
            "Tf" => {
                size = number(&op.operands[1]);
                let name = op.operands[0].as_name().unwrap();
                face = dict(doc, fonts, name).and_then(|d| font_of(doc, d));
            }
            "BMC" => marked.push(None),
            "BDC" => marked.push(
                op.operands
                    .get(1)
                    .and_then(|p| p.as_dict().ok())
                    .and_then(|p| p.get(b"ActualText").ok()?.as_str().ok())
                    .map(|t| {
                        let units: Vec<u16> = t[2..]
                            .chunks(2)
                            .map(|b| u16::from_be_bytes([b[0], b[1]]))
                            .collect();
                        (String::from_utf16_lossy(&units), out.len())
                    }),
            ),
            "EMC" => {
                if let Some(Some((text, from))) = marked.pop() {
                    let inside: Vec<Shown> = out.drain(from..).collect();
                    if let (Some(a), Some(b)) = (inside.first(), inside.last()) {
                        out.push(Shown {
                            x: a.x,
                            y: a.y,
                            end: b.end,
                            size: a.size,
                            text,
                        });
                    }
                }
            }
            "TJ" => {
                let Some(face) = &face else { continue };
                for item in op.operands[0].as_array().unwrap() {
                    let moved = match item {
                        Object::String(codes, _) => {
                            for code in codes.chunks(2) {
                                let code = u32::from(u16::from_be_bytes([code[0], code[1]]));
                                let width = face.widths[code as usize] / 1000.0 * size * m[0];
                                out.push(Shown {
                                    x: m[4],
                                    y: m[5],
                                    end: m[4] + width,
                                    size: size * m[0],
                                    text: face.texts.get(&code).cloned().unwrap_or_default(),
                                });
                                m[4] += width;
                            }
                            continue;
                        }
                        by => number(by),
                    };
                    m[4] -= moved / 1000.0 * size * m[0];
                }
            }
            _ => {}
        }
    }
    out
}

/// What ZOOD wrote in the file, each page's and each form's by itself.
fn written(pdf: &[u8]) -> Vec<Vec<Shown>> {
    let doc = Pdf::load_mem(pdf).unwrap();
    let mut streams: Vec<(Vec<u8>, Dictionary)> = Vec::new();
    for id in doc.get_pages().into_values() {
        let page = doc.get_object(id).unwrap().as_dict().unwrap();
        let resources = dict(&doc, page, b"Resources").unwrap();
        if let Some(fonts) = dict(&doc, resources, b"Font") {
            streams.push((doc.get_page_content(id), fonts.clone()));
        }
    }
    for object in doc.objects.values() {
        let Ok(stream) = object.as_stream() else {
            continue;
        };
        let form = stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Form");
        let fonts = dict(&doc, &stream.dict, b"Resources").and_then(|r| dict(&doc, r, b"Font"));
        if let (true, Some(fonts)) = (form, fonts) {
            streams.push((stream.get_plain_content().unwrap(), fonts.clone()));
        }
    }
    let shown = |(content, fonts): &(Vec<u8>, Dictionary)| shown(&doc, content, fonts);
    streams.iter().map(shown).collect()
}

/// The signs of a pair ZOOD wrote in the file, from left to right, as they are
/// named there.
fn signs(pdf: &[u8]) -> String {
    let mut all: Vec<Shown> = written(pdf).into_iter().flatten().collect();
    all.sort_by(|a, b| a.x.total_cmp(&b.x));
    let all = all.iter().flat_map(|g| g.text.chars());
    all.filter(|c| "()[]«»".contains(*c)).collect()
}

/// Every word ZOOD wrote in the file, as another reader takes it.
fn words(pdf: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    for glyphs in written(pdf) {
        let mut word = String::new();
        let mut last: Option<(f32, f32)> = None;
        let mut before: Option<(f32, String)> = None;
        for g in glyphs {
            // A letter drawn twice in one place is taken for bold; MuPDF calls
            // a tenth of an em one place, and read Amiri's "ججه" as "جه".
            let again = before
                .as_ref()
                .is_some_and(|(x, text)| (g.x - x).abs() < 0.1 * g.size && *text == g.text);
            before = Some((g.x, g.text.clone()));
            if again {
                continue;
            }
            let broken = last.is_some_and(|(end, y)| {
                let gap = g.x - end;
                (g.y - y).abs() > 0.5 || gap > 0.1 * g.size || gap < -0.2 * g.size
            });
            if broken || g.text.trim().is_empty() {
                out.push(std::mem::take(&mut word));
            }
            word.push_str(g.text.trim());
            last = Some((g.end, g.y));
        }
        out.push(word);
    }
    out.retain(|w| !w.is_empty());
    out.iter()
        .map(|w| {
            if w.chars().any(is_rtl) {
                w.chars().rev().collect()
            } else {
                w.clone()
            }
        })
        .collect()
}

/// `expected`'s words that another reader does not find in `pdf`.
fn missed(pdf: &[u8], expected: &str) -> Vec<String> {
    let read = words(pdf);
    expected
        .split_whitespace()
        .filter(|w| !read.iter().any(|r| r == w))
        .map(str::to_string)
        .collect()
}

/// A page made by ZOOD, one word to a line and then all of them in a
/// paragraph.
fn page(text: &str, face: &str) -> Vec<u8> {
    let mut blocks: Vec<Value> = text
        .split_whitespace()
        .map(|w| json!({ "type": "text", "text": w, "size": 14, "dir": "rtl" }))
        .collect();
    blocks.push(json!({ "type": "text", "text": text, "size": 14, "dir": "rtl" }));
    let args = json!({
        "page": { "width": 595, "height": 842, "margins": [40, 40, 40, 40] },
        "blocks": blocks, "fonts": [0], "fontNames": [face],
    });
    made("create.document", &args, vec![font(face)])
}

/// Each font's missed words, for the fonts that have any.
fn in_every_font(
    place: &str,
    write: impl Fn(&str) -> Vec<u8>,
    text: &str,
) -> Vec<(String, Vec<String>)> {
    let keep = |face: &str, pdf: &[u8]| {
        if let Ok(folder) = std::env::var("WARRAQ_READERS_OUT") {
            std::fs::write(format!("{folder}/{place}-{face}.pdf"), pdf).unwrap();
            std::fs::write(format!("{folder}/{place}-{face}.txt"), text).unwrap();
        }
    };
    FONTS
        .iter()
        .map(|face| {
            let pdf = write(face);
            keep(face, &pdf);
            let mut wrong = missed(&pdf, text);
            // ZOOD's own reader, which had these right all along.
            let own = Document::open(pdf, None).unwrap();
            let own: String = (0..own.page_count())
                .flat_map(|page| own.all_lines(page).unwrap())
                .map(|l| l.text + " ")
                .collect();
            let own: Vec<&str> = own.split_whitespace().collect();
            let missing = text.split_whitespace().filter(|w| !own.contains(w));
            if !["form", "signature"].contains(&place) {
                wrong.extend(missing.map(|w| format!("ZOOD: {w}")));
            }
            (face.to_string(), wrong)
        })
        .filter(|(_, missed)| !missed.is_empty())
        .collect()
}

#[test]
fn a_page_made_in_any_font_is_read_by_others() {
    let wrong = in_every_font("made", |face| page(WORDS, face), WORDS);
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// Which pairs a font pulls together is its own affair: Amiri's rā' stands
/// wholly under a kāf, and "يتركّز" was read "يرتكّز" by ZOOD itself.
#[test]
fn every_pair_of_letters_is_read_in_its_order() {
    let letters = "ابتثجحخدذرزسشصضطظعغفقكلمنهويةىأإآؤئء";
    let mut text = String::new();
    for a in letters.chars() {
        for b in letters.chars() {
            text.push_str(&format!("ت{a}{b}ن "));
        }
        // With a haraka on the second, as in the word above.
        text.push_str(&format!("ت{a}\u{64e}ر\u{651}ن "));
        text.push_str(&format!("تر{a}\u{651}ن "));
    }
    let wrong = in_every_font(
        "pairs",
        |face| {
            let args = json!({
                "page": { "width": 595, "height": 842, "margins": [40, 40, 40, 40] },
                "blocks": [{ "type": "text", "text": text, "size": 14, "dir": "rtl" }],
                "fonts": [0], "fontNames": [face],
            });
            made("create.document", &args, vec![font(face)])
        },
        &text,
    );
    let short: Vec<_> = wrong
        .iter()
        .map(|(f, w)| (f, w.len(), &w[..w.len().min(12)]))
        .collect();
    assert!(wrong.is_empty(), "{short:?}");
}

#[test]
fn added_and_edited_text_is_read_by_others() {
    let text = "الشركة السلام ثلاثة الأحد شريك مُحَمَّد";
    let added = in_every_font(
        "added",
        |face| {
            let mut doc = Document::open(page("Page", "Inter-Variable"), None).unwrap();
            doc.add_text(0, 550.0, 300.0, 16.0, text, &font(face))
                .unwrap();
            doc.save().unwrap()
        },
        text,
    );
    assert!(added.is_empty(), "added: {added:#?}");
    let edited = in_every_font(
        "edited",
        |face| {
            let mut doc = Document::open(page("كلمة", "Amiri-Regular"), None).unwrap();
            doc.replace_paragraph(0, 0, text, &font(face)).unwrap();
            doc.save().unwrap()
        },
        text,
    );
    assert!(edited.is_empty(), "edited: {edited:#?}");
    // Edit's own way: words put on the page, changed there, and moved.
    let block = in_every_font(
        "block",
        |face| {
            let mut doc = Document::open(page("Page", "Inter-Variable"), None).unwrap();
            let mut ask = |op: &str, args: Value, blobs: Vec<Vec<u8>>| {
                let reply = doc.call(op, &args.to_string(), blobs);
                let reply = reply.unwrap_or_else(|e| panic!("{op}: {e:?}"));
                serde_json::from_str::<Value>(&reply.json).unwrap()["para"].clone()
            };
            let add = json!({ "page": 0, "x": 550.0, "y": 300.0, "size": 16.0, "text": "كلمة" });
            let para = ask("text.add", add, vec![font(face)]);
            let new = json!({ "page": 0, "para": para, "text": text });
            let para = ask("text.replace", new, vec![font(face)]);
            ask(
                "text.move",
                json!({ "page": 0, "para": para, "by": [-20.0, 60.0] }),
                vec![],
            );
            doc.save().unwrap()
        },
        text,
    );
    assert!(block.is_empty(), "block: {block:#?}");
}

#[test]
fn headers_and_stamps_are_read_by_others() {
    for mark in [
        json!({ "kind": "header", "slots": ["", "الشركة السلام ثلاثة", ""], "size": 11 }),
        json!({ "kind": "watermark", "text": "الشركة السلام ثلاثة", "size": 40, "rotation": 0 }),
    ] {
        let wrong = in_every_font(
            mark["kind"].as_str().unwrap(),
            |face| {
                let args = json!({ "mark": mark, "pages": [], "fontBlob": 1 });
                let blank = page("Page", "Inter-Variable");
                made("marks.add", &args, vec![blank, font(face)])
            },
            "الشركة السلام ثلاثة",
        );
        assert!(wrong.is_empty(), "{mark}: {wrong:#?}");
    }
}

#[test]
fn a_filled_form_is_read_by_others() {
    let text = "الشركة السلام ثلاثة الأحد شريك";
    let form = made(
        "forms.create",
        &json!({ "fields": [{
            "page": 0, "kind": "text", "name": "a", "tooltip": "a",
            "rect": [60.0, 400.0, 500.0, 430.0], "rtl": true,
        }]}),
        vec![page("Page", "Inter-Variable")],
    );
    let wrong = in_every_font(
        "form",
        |face| {
            let args = json!({ "values": [{ "name": "a", "value": text }] });
            made("forms.fill", &args, vec![form.clone(), font(face)])
        },
        text,
    );
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_scans_text_layer_and_a_signature_are_read_by_others() {
    let text = "الشركة السلام ثلاثة الأحد شريك";
    let layer = in_every_font(
        "scan",
        |face| {
            let words: Vec<Value> = text
                .split_whitespace()
                .enumerate()
                .map(|(i, w)| {
                    let x = 480.0 - i as f32 * 90.0;
                    json!({ "text": w, "bbox": [x, 300.0, x + 70.0, 320.0] })
                })
                .collect();
            let args = json!({ "pages": [{ "index": 0, "words": words }] });
            let blank = page("Page", "Inter-Variable");
            made("ocr.add_text_layer", &args, vec![blank, font(face)])
        },
        text,
    );
    assert!(layer.is_empty(), "scan: {layer:#?}");
    let signed = in_every_font(
        "signature",
        |face| {
            let args = json!({
                "p12Password": "warraq-test", "page": 0,
                "rect": [60.0, 400.0, 500.0, 480.0], "lines": [text],
                "time": 1_789_837_200, "offsetMinutes": 180,
            });
            made(
                "signatures.sign",
                &args,
                vec![
                    page("Page", "Inter-Variable"),
                    repo("tests/fixtures/signatures/signer-rsa-legacy.p12"),
                    font(face),
                ],
            )
        },
        text,
    );
    assert!(signed.is_empty(), "signature: {signed:#?}");
}

/// Chrome and Edge put a line of Arabic in the order it is read and turn every
/// sign of it round: a sign is named in the file as it is seen. (Firefox and
/// Poppler turn none, and have these turned.) Named as it was typed, "(نص)" in a header was found
/// and copied as ")نص(".
#[test]
fn signs_are_named_as_they_are_seen() {
    let text = "(نص) «قول» [بند] 1)";
    let (blank, amiri) = (page("Page", "Inter-Variable"), font("Amiri-Regular"));
    let mark = |mark: Value| {
        let args = json!({ "mark": mark, "pages": [], "fontBlob": 1 });
        made("marks.add", &args, vec![blank.clone(), amiri.clone()])
    };
    let field = json!({ "fields": [{
        "page": 0, "kind": "text", "name": "a", "tooltip": "a",
        "rect": [60.0, 400.0, 500.0, 430.0], "rtl": true,
    }]});
    let form = made("forms.create", &field, vec![blank.clone()]);
    let filled = json!({ "values": [{ "name": "a", "value": text }] });
    let signed = json!({
        "p12Password": "warraq-test", "page": 0,
        "rect": [60.0, 400.0, 500.0, 480.0], "lines": [text],
        "time": 1_789_837_200, "offsetMinutes": 180,
    });
    let signer = repo("tests/fixtures/signatures/signer-rsa-legacy.p12");
    let wrong: Vec<String> = [
        (
            "a header",
            mark(json!({ "kind": "header", "slots": ["", text, ""], "size": 11 })),
        ),
        (
            "a watermark",
            mark(json!({ "kind": "watermark", "text": text, "size": 40, "rotation": 0 })),
        ),
        (
            "a filled field",
            made("forms.fill", &filled, vec![form, amiri.clone()]),
        ),
        (
            "a signature",
            made(
                "signatures.sign",
                &signed,
                vec![blank.clone(), signer, amiri.clone()],
            ),
        ),
    ]
    .into_iter()
    .map(|(place, pdf)| (place, signs(&pdf)))
    .filter(|(_, named)| !named.contains("([]«»()"))
    .map(|(place, named)| format!("{place}: {named}"))
    .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}
