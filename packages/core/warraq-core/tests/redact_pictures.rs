//! What a redaction does to a photo under its mark: a black box where the
//! mark is, and the rest of the photo as it was. On the iPhone and in the
//! batch tool a photo saved in printing inks, as InDesign saves them, was
//! written back as black, so one redaction turned a whole brochure page black
//! (2027-01-01). Photos whose values mean anything but plain grey or red,
//! green and blue lost their colours the same way, and a page scanned by an
//! office machine (fax, JBIG2, JPEG 2000) lost its whole scan to one mark.
use lopdf::{dictionary, Dictionary, Document as Lopdf, Object, Stream};
use serde_json::json;
use warraq_core::{call_static, Document};
use warraq_render::Bitmap;

/// One pixel a point.
fn drawn(file: &[u8]) -> Bitmap {
    Document::open(file.to_vec(), None)
        .unwrap()
        .render_page(0, 1.0)
        .unwrap()
}

/// The same as the engine's own reader draws it on every system. What paints
/// the page in the computer app (PDFium) has some rare pictures otherwise than
/// they are, so what a redaction did to one is asked of the reader.
fn seen(file: &[u8]) -> Bitmap {
    Document::open(file.to_vec(), None)
        .unwrap()
        .look_at_page(0, 1.0)
        .unwrap()
}

/// `file` with the box `[x, y, width, height]` of its first page redacted
/// (from the page's upper left corner).
fn redacted(file: &[u8], [x, y, width, height]: [u32; 4]) -> Vec<u8> {
    let marks = json!({ "marks": [{ "page": 0, "rects": [
        { "x": x, "y": y, "width": width, "height": height }
    ] }] });
    call_static("redact.apply", &marks.to_string(), vec![file.to_vec()])
        .unwrap()
        .blobs
        .remove(0)
}

fn at(page: &Bitmap, x: u32, y: u32) -> [i32; 3] {
    let i = ((y * page.width + x) * 4) as usize;
    [0, 1, 2].map(|c| i32::from(page.rgba[i + c]))
}

/// How much of the mark is black, and how many points became another colour
/// further than `margin` from it.
fn told_apart(before: &Bitmap, after: &Bitmap, mark: [u32; 4], margin: u32) -> (f32, usize) {
    assert_eq!(
        (before.width, before.height),
        (after.width, after.height),
        "the page keeps its size"
    );
    let [x0, y0, w, h] = mark;
    let (mut black, mut elsewhere) = (0, 0);
    for y in 0..after.height {
        for x in 0..after.width {
            let inside = |by: i64| {
                let (x, y) = (i64::from(x), i64::from(y));
                x >= i64::from(x0) - by
                    && x < i64::from(x0 + w) + by
                    && y >= i64::from(y0) - by
                    && y < i64::from(y0 + h) + by
            };
            let now = at(after, x, y);
            if inside(-2) {
                black += usize::from(now.iter().all(|c| *c < 20));
            } else if !inside(i64::from(margin)) {
                let was = at(before, x, y);
                elsewhere += usize::from((0..3).any(|c| (was[c] - now[c]).abs() > 40));
            }
        }
    }
    (black as f32 / ((w - 4) * (h - 4)) as f32, elsewhere)
}

/// A page of 200 by 200 points with one picture over the middle of it.
fn page_with(
    picture: Dictionary,
    jpeg: Vec<u8>,
    more: impl FnOnce(&mut Lopdf, &mut Dictionary),
) -> Vec<u8> {
    let mut doc = Lopdf::with_version("1.7");
    let mut dict = dictionary! {
        "Type" => "XObject", "Subtype" => "Image", "BitsPerComponent" => 8,
        "Filter" => "DCTDecode",
    };
    for (key, value) in picture.iter() {
        dict.set(key.clone(), value.clone());
    }
    more(&mut doc, &mut dict);
    let picture = doc.add_object(Stream::new(dict, jpeg).with_compression(false));
    finished(
        doc,
        b"q 160 0 0 160 20 20 cm /P Do Q".to_vec(),
        dictionary! { "XObject" => dictionary! { "P" => picture } },
    )
}

/// The same page with the picture written in the page's own content.
fn page_with_inline(entries: &str, data: &[u8]) -> Vec<u8> {
    let mut content = format!("q 160 0 0 160 20 20 cm\nBI /W 64 /H 64 {entries}\nID ").into_bytes();
    content.extend_from_slice(data);
    content.extend_from_slice(b"\nEI Q");
    let mut doc = Lopdf::with_version("1.7");
    let four = doc.add_object(four_colours());
    finished(
        doc,
        content,
        dictionary! { "ColorSpace" => dictionary! { "Four" => four } },
    )
}

fn finished(mut doc: Lopdf, content: Vec<u8>, resources: Dictionary) -> Vec<u8> {
    let content = doc.add_object(Stream::new(dictionary! {}, content));
    let pages = doc.new_object_id();
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        "Resources" => resources,
    });
    doc.objects.insert(
        pages,
        dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page.into()] }.into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    let mut out = vec![];
    doc.save_to(&mut out).unwrap();
    out
}

fn jpeg(image: image::DynamicImage) -> Vec<u8> {
    let mut out = vec![];
    image
        .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(
            &mut out, 95,
        ))
        .unwrap();
    out
}

/// Four flat quarters.
fn grey() -> Vec<u8> {
    jpeg(image::DynamicImage::ImageLuma8(image::GrayImage::from_fn(
        64,
        64,
        |x, y| image::Luma([[[30u8, 100], [170, 240]][(y / 32) as usize][(x / 32) as usize]]),
    )))
}

fn coloured() -> Vec<u8> {
    jpeg(image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(
        64,
        64,
        |x, y| {
            image::Rgb(
                [
                    [[200u8, 40, 40], [40, 200, 40]],
                    [[40, 40, 200], [230, 220, 90]],
                ][(y / 32) as usize][(x / 32) as usize],
            )
        },
    )))
}

fn sized(space: impl Into<Object>) -> Dictionary {
    dictionary! { "Width" => 64, "Height" => 64, "ColorSpace" => space.into() }
}

fn backwards(mut picture: Dictionary, parts: usize) -> Dictionary {
    picture.set(
        "Decode",
        Object::Array(
            (0..parts * 2)
                .map(|i| ((i as i64 + 1) % 2).into())
                .collect(),
        ),
    );
    picture
}

#[test]
fn a_photo_keeps_its_colours_beside_the_mark() {
    let inks = include_bytes!("redacted_pictures/inks.jpg").to_vec();
    let adobe = inks.windows(5).position(|w| w == b"Adobe").unwrap();
    let mut mixed = inks.clone();
    mixed[adobe + 11] = 2;
    let nothing = |_: &mut Lopdf, _: &mut Dictionary| {};
    let pages = [
        ("grey", page_with(sized("DeviceGray"), grey(), nothing)),
        (
            "colours",
            page_with(sized("DeviceRGB"), coloured(), nothing),
        ),
        (
            "inks",
            page_with(sized("DeviceCMYK"), inks.clone(), nothing),
        ),
        // The three colours saved as brightness and two differences, which the
        // JPEG says of itself: how InDesign saves them.
        (
            "inks as InDesign saves them",
            page_with(sized("DeviceCMYK"), mixed, nothing),
        ),
        // As Photoshop saves them: every value the other way round.
        (
            "inks, backwards",
            page_with(backwards(sized("DeviceCMYK"), 4), inks, nothing),
        ),
        (
            "grey, backwards",
            page_with(backwards(sized("DeviceGray"), 1), grey(), nothing),
        ),
        (
            "colours, backwards",
            page_with(backwards(sized("DeviceRGB"), 3), coloured(), nothing),
        ),
        // One ink of its own: a high value is more ink, so darker.
        (
            "one ink",
            page_with(sized("DeviceGray"), grey(), |doc, picture| {
                let tint = doc.add_object(dictionary! {
                    "FunctionType" => 2, "N" => 1, "Domain" => vec![0.into(), 1.into()],
                    "C0" => vec![1.into(), 1.into(), 1.into()],
                    "C1" => vec![0.into(), 0.into(), Object::Real(0.5)],
                });
                picture.set(
                    "ColorSpace",
                    vec![
                        Object::Name(b"Separation".to_vec()),
                        Object::Name(b"Navy".to_vec()),
                        Object::Name(b"DeviceRGB".to_vec()),
                        tint.into(),
                    ],
                );
            }),
        ),
        // See-through by a mask that is itself a photo, and backwards.
        (
            "see-through, backwards",
            page_with(sized("DeviceRGB"), coloured(), |doc, picture| {
                let mut mask = backwards(sized("DeviceGray"), 1);
                mask.extend(&dictionary! {
                    "Type" => "XObject", "Subtype" => "Image",
                    "BitsPerComponent" => 8, "Filter" => "DCTDecode",
                });
                let mask = doc.add_object(Stream::new(mask, grey()).with_compression(false));
                picture.set("SMask", mask);
            }),
        ),
    ];
    assert_kept(pages);
}

/// How many colours the page has where `mark` is once the black box is taken
/// off it, as anyone can with the saved file: one, the flat colour the picture
/// was given there. More is what was redacted.
fn under_the_box(file: &[u8], mark: [u32; 4]) -> usize {
    let mut doc = Lopdf::load_mem(file).unwrap();
    let page = *doc.get_pages().values().next().unwrap();
    let [x, y, w, h] = mark;
    let drawn_box = format!("{x} {} {w} {h} re f", 200 - y - h).into_bytes();
    let mut content = doc.get_page_content(page);
    let at = content
        .windows(drawn_box.len())
        .rposition(|w| w == drawn_box)
        .expect("the black box is on the page");
    content.drain(at..at + drawn_box.len());
    doc.change_page_content(page, content).unwrap();
    let mut out = vec![];
    doc.save_to(&mut out).unwrap();
    let bare = drawn(&out);
    let mut colours: Vec<[i32; 3]> = (y + 4..y + h - 4)
        .flat_map(|y| (x + 4..x + w - 4).map(move |x| (x, y)))
        .map(|(x, y)| self::at(&bare, x, y))
        .collect();
    colours.sort_unstable();
    colours.dedup();
    colours.len()
}

/// Each page, one mark in the middle of its picture: the mark is black, nothing
/// is left under it, and everything else is as it was.
fn assert_kept(pages: impl IntoIterator<Item = (&'static str, Vec<u8>)>) {
    let mut wrong = vec![];
    for (name, file) in pages {
        let before = seen(&file);
        let quarters = [(40, 60), (160, 60), (40, 160), (160, 160)].map(|(x, y)| at(&before, x, y));
        assert!(
            quarters[0] != quarters[1] && quarters[0] != quarters[2],
            "{name}: the picture is on the page to begin with: {quarters:?}"
        );
        let mark = [80, 80, 40, 40];
        let out = redacted(&file, mark);
        let under = under_the_box(&out, mark);
        if under != 1 {
            wrong.push(format!("{name}: {under} colours are left under the box"));
        }
        let after = seen(&out);
        // And a person is shown that page, edges of the picture apart.
        let (shown, otherwise) = told_apart(&after, &drawn(&out), mark, 3);
        assert!(
            shown > 0.99 && otherwise < 1000,
            "{name}: {shown:.2}, {otherwise}"
        );
        let (black, elsewhere) = told_apart(&before, &after, mark, 3);
        if black < 0.99 || elsewhere > 0 {
            wrong.push(format!(
                "{name}: {black:.2} of the box is black, {elsewhere} points changed elsewhere"
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// A picture may name others to use in its place (for printing, say). They
/// show what was redacted, so they go.
#[test]
fn a_pictures_stand_in_goes_with_what_was_redacted() {
    let other = coloured();
    let file = page_with(sized("DeviceRGB"), coloured(), |doc, picture| {
        let mut dict = sized("DeviceRGB");
        dict.extend(&dictionary! {
            "Type" => "XObject", "Subtype" => "Image",
            "BitsPerComponent" => 8, "Filter" => "DCTDecode",
        });
        let stand_in = doc.add_object(Stream::new(dict, other.clone()).with_compression(false));
        picture.set(
            "Alternates",
            vec![dictionary! { "Image" => stand_in, "DefaultForPrinting" => true }.into()],
        );
    });
    let out = redacted(&file, [80, 80, 40, 40]);
    assert!(
        !out.windows(other.len()).any(|w| w == other),
        "the whole picture is still in the file"
    );
}

/// Numbers 0 to 3, each a colour.
fn four_colours() -> Vec<Object> {
    vec![
        Object::Name(b"Indexed".to_vec()),
        Object::Name(b"DeviceRGB".to_vec()),
        3.into(),
        Object::string_literal(vec![200u8, 40, 40, 40, 200, 40, 40, 40, 200, 230, 220, 90]),
    ]
}

fn deflated(bytes: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut e = flate2::write::ZlibEncoder::new(vec![], flate2::Compression::default());
    e.write_all(bytes).unwrap();
    e.finish().unwrap()
}

/// A fax, as JBIG2 may hold one: the page's size, then its one region.
fn jbig2(fax: &[u8]) -> Vec<u8> {
    let size = [0, 0, 0, 64, 0, 0, 0, 64];
    let mut out = vec![0, 0, 0, 0, 48, 0, 1, 0, 0, 0, 19];
    out.extend(size);
    out.extend([0; 11]);
    out.extend([0, 0, 0, 1, 38, 0, 1]);
    out.extend((18 + fax.len() as u32).to_be_bytes());
    out.extend(size);
    out.extend([0; 9]);
    out.push(1);
    out.extend(fax);
    out
}

const G4: &[u8] = include_bytes!("redacted_pictures/lines.g4");
const G3: &[u8] = include_bytes!("redacted_pictures/lines.g3");

fn scan(filter: &str, parms: Option<Dictionary>) -> Dictionary {
    let mut out = sized("DeviceGray");
    out.set("BitsPerComponent", 1);
    out.set("Filter", filter);
    if let Some(parms) = parms {
        out.set("DecodeParms", parms);
    }
    out
}

fn group4() -> Dictionary {
    dictionary! { "K" => -1, "Columns" => 64, "Rows" => 64 }
}

/// Office machines save a scanned page in these ways. One redacted word took
/// the whole scan off the page.
#[test]
fn a_scan_stays_on_the_page_beside_the_mark() {
    let nothing = |_: &mut Lopdf, _: &mut Dictionary| {};
    let fax = "CCITTFaxDecode";
    let with = |key: &str, value: Object| {
        let mut parms = group4();
        parms.set(key, value);
        parms
    };
    assert_kept([
        (
            "fax",
            page_with(scan(fax, Some(group4())), G4.to_vec(), nothing),
        ),
        (
            "fax, black as 1",
            page_with(
                scan(fax, Some(with("BlackIs1", true.into()))),
                G4.to_vec(),
                nothing,
            ),
        ),
        (
            "older fax",
            page_with(
                scan(fax, Some(dictionary! { "K" => 0, "Columns" => 64 })),
                G3.to_vec(),
                nothing,
            ),
        ),
        // Painted through, in the colour in force.
        (
            "fax as a stencil",
            page_with(scan(fax, Some(group4())), G4.to_vec(), |_, picture| {
                picture.remove(b"ColorSpace");
                picture.set("ImageMask", true);
            }),
        ),
        (
            "fax, its settings in a list",
            page_with(scan(fax, None), deflated(G4), |_, picture| {
                picture.set(
                    "Filter",
                    vec![
                        Object::Name(b"FlateDecode".to_vec()),
                        Object::Name(b"CCITTFaxDecode".to_vec()),
                    ],
                );
                picture.set("DecodeParms", vec![Object::Null, group4().into()]);
            }),
        ),
        (
            "JBIG2",
            page_with(scan("JBIG2Decode", None), jbig2(G4), nothing),
        ),
        // What the pages of one file share is kept apart.
        (
            "JBIG2 in two parts",
            page_with(
                scan("JBIG2Decode", None),
                jbig2(G4)[30..].to_vec(),
                |doc, picture| {
                    let shared =
                        doc.add_object(Stream::new(dictionary! {}, jbig2(G4)[..30].to_vec()));
                    picture.set("DecodeParms", dictionary! { "JBIG2Globals" => shared });
                },
            ),
        ),
    ]);
}

#[test]
fn a_jpeg_2000_picture_stays_on_the_page_beside_the_mark() {
    let nothing = |_: &mut Lopdf, _: &mut Dictionary| {};
    let colours = include_bytes!("redacted_pictures/colours.jp2").to_vec();
    let see_through = include_bytes!("redacted_pictures/see-through.jp2").to_vec();
    let numbers = include_bytes!("redacted_pictures/four-numbers.jp2").to_vec();
    let jpx = |mut picture: Dictionary| {
        picture.set("Filter", "JPXDecode");
        picture
    };
    assert_kept([
        (
            "colours",
            page_with(jpx(sized("DeviceRGB")), colours.clone(), nothing),
        ),
        // It may leave all this to the picture itself.
        (
            "nothing said of its colours",
            page_with(jpx(sized("DeviceRGB")), colours, |_, picture| {
                picture.remove(b"ColorSpace");
                picture.remove(b"BitsPerComponent");
            }),
        ),
        (
            "see-through",
            page_with(jpx(sized("DeviceRGB")), see_through, |_, picture| {
                picture.set("SMaskInData", 1);
            }),
        ),
        (
            "numbered colours",
            page_with(jpx(sized(four_colours())), numbers, nothing),
        ),
    ]);
}

/// Ways to pack a picture that were unpacked wrongly, or not at all.
#[test]
fn a_picture_packed_twice_or_by_differences_stays_as_it_was() {
    let hex = |bytes: &[u8]| -> Vec<u8> {
        let mut out: Vec<u8> = bytes
            .iter()
            .flat_map(|b| format!("{b:02x}").into_bytes())
            .collect();
        out.push(b'>');
        out
    };
    // Every row written as the difference from the one above, as PNG does.
    let rows = |height: usize| -> Vec<u8> {
        let value = |y: usize, x: usize| [[30u8, 100], [170, 240]][y * 2 / height][x / 32];
        let mut out = vec![];
        for y in 0..height {
            out.push(2);
            for x in 0..64 {
                let above = if y == 0 { 0 } else { value(y - 1, x) };
                out.push(value(y, x).wrapping_sub(above));
            }
        }
        deflated(&out)
    };
    let differences = || dictionary! { "Predictor" => 15, "Columns" => 64 };
    assert_kept([
        (
            "a photo written as letters",
            page_with(sized("DeviceRGB"), hex(&coloured()), |_, picture| {
                picture.set(
                    "Filter",
                    vec![
                        Object::Name(b"ASCIIHexDecode".to_vec()),
                        Object::Name(b"DCTDecode".to_vec()),
                    ],
                );
            }),
        ),
        (
            "differences, said in a list",
            page_with(sized("DeviceGray"), rows(64), |_, picture| {
                picture.set("Filter", vec![Object::Name(b"FlateDecode".to_vec())]);
                picture.set("DecodeParms", vec![differences().into()]);
            }),
        ),
        (
            "differences, said elsewhere",
            page_with(sized("DeviceGray"), rows(64), |doc, picture| {
                let elsewhere = doc.add_object(differences());
                picture.set("Filter", "FlateDecode");
                picture.set("DecodeParms", elsewhere);
            }),
        ),
        // As tall as a screenshot.
        (
            "differences, a tall picture",
            page_with(sized("DeviceGray"), rows(3000), |_, picture| {
                picture.set("Height", 3000);
                picture.set("Filter", "FlateDecode");
                picture.set("DecodeParms", differences());
            }),
        ),
    ]);
}

/// A small picture is often written in the page's own content, packed.
#[test]
fn a_packed_picture_in_the_content_stays_on_the_page_beside_the_mark() {
    let numbers: Vec<u8> = (0..64 * 64)
        .map(|i| (i / 2048 * 2 + i % 64 / 32) as u8)
        .collect();
    assert_kept([
        (
            "fax",
            page_with_inline("/CS /G /BPC 1 /F /CCF /DP <</K -1 /Columns 64>>", G4),
        ),
        (
            "fax as a stencil",
            page_with_inline("/IM true /F [/CCF] /DP [<</K -1 /Columns 64>>]", G4),
        ),
        (
            "photo",
            page_with_inline("/CS /RGB /BPC 8 /F /DCT", &coloured()),
        ),
        (
            "packed",
            page_with_inline("/CS /Four /BPC 8 /F /Fl", &deflated(&numbers)),
        ),
        (
            "packed, its colours in the content",
            page_with_inline(
                "/CS [/I /RGB 3 <C82828 28C828 2828C8 E6DC5A>] /BPC 8 /F [/AHx /Fl]",
                &[
                    deflated(&numbers)
                        .iter()
                        .flat_map(|b| format!("{b:02X}").into_bytes())
                        .collect::<Vec<u8>>(),
                    b">".to_vec(),
                ]
                .concat(),
            ),
        ),
        ("not packed", page_with_inline("/CS /Four /BPC 8", &numbers)),
    ]);
}

/// Printing houses' own inks, by number, by name and mixed; and the exact
/// samples of a scanner.
#[test]
fn a_picture_in_named_inks_stays_as_it_was() {
    let name = |name: &str| Object::Name(name.as_bytes().to_vec());
    // Red, green and blue of each amount of `inks` inks, from none to all.
    let tint = |doc: &mut Lopdf, inks: i64| {
        let mut dict = dictionary! {
            "FunctionType" => 4,
            "Range" => Object::Array([0, 1, 0, 1, 0, 1].map(Object::from).to_vec()),
        };
        dict.set(
            "Domain",
            Object::Array((0..inks * 2).map(|i| (i % 2).into()).collect()),
        );
        let code: &[u8] = match inks {
            1 => b"{ 1 exch sub dup 0.5 }",
            _ => b"{ 1 exch sub exch 1 exch sub 0.7 }",
        };
        doc.add_object(Stream::new(dict, code.to_vec()))
    };
    let quarter = |i: usize, across: usize| i / across / 32 * 2 + i % across / 32;
    let one: Vec<u8> = (0..64 * 64)
        .map(|i| [20, 90, 160, 250][quarter(i, 64)])
        .collect();
    let two: Vec<u8> = (0..64 * 64)
        .flat_map(|i| [[20u8, 200], [90, 10], [160, 250], [250, 90]][quarter(i, 64)])
        .collect();
    let numbers: Vec<u8> = (0..64 * 64).map(|i| quarter(i, 64) as u8).collect();
    let deep: Vec<u8> = one.iter().flat_map(|v| [*v, 7]).collect();
    let pages = [
        (
            "one ink",
            page_with(sized("DeviceGray"), deflated(&one), |doc, picture| {
                let tint = tint(doc, 1);
                picture.set("Filter", "FlateDecode");
                picture.set(
                    "ColorSpace",
                    vec![
                        name("Separation"),
                        name("Gold"),
                        name("DeviceRGB"),
                        tint.into(),
                    ],
                );
            }),
        ),
        (
            "two inks",
            page_with(sized("DeviceGray"), deflated(&two), |doc, picture| {
                let tint = tint(doc, 2);
                picture.set("Filter", "FlateDecode");
                picture.set(
                    "ColorSpace",
                    vec![
                        name("DeviceN"),
                        vec![name("Gold"), name("Navy")].into(),
                        name("DeviceRGB"),
                        tint.into(),
                    ],
                );
            }),
        ),
        (
            "numbers of one ink",
            page_with(sized("DeviceGray"), deflated(&numbers), |doc, picture| {
                let tint = tint(doc, 1);
                let ink = doc.add_object(vec![
                    name("Separation"),
                    name("Gold"),
                    name("DeviceRGB"),
                    tint.into(),
                ]);
                picture.set("Filter", "FlateDecode");
                picture.set(
                    "ColorSpace",
                    vec![
                        name("Indexed"),
                        ink.into(),
                        3.into(),
                        Object::string_literal(vec![20u8, 90, 160, 250]),
                    ],
                );
            }),
        ),
        (
            "two bytes a sample",
            page_with(sized("DeviceGray"), deflated(&deep), |_, picture| {
                picture.set("BitsPerComponent", 16);
                picture.set("Filter", "FlateDecode");
            }),
        ),
    ];
    assert_kept(pages);
}

/// A scan's paper is never flat, and written back without loss it came out
/// eight times as large: 1.7 MB became 13 MB.
#[test]
fn a_photo_stays_near_its_size_and_looks_the_same() {
    let mut seed = 7u32;
    let mut grain = || {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        (seed >> 16) % 24
    };
    let scanned = image::RgbImage::from_fn(600, 600, |x, y| {
        let ink = if x / 30 % 4 == 1 && y / 20 % 3 == 1 {
            60
        } else {
            210
        };
        image::Rgb([ink, ink - 10, ink - 30].map(|c| (c + grain()) as u8))
    });
    let mut packed = vec![];
    image::DynamicImage::ImageRgb8(scanned)
        .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(
            &mut packed,
            75,
        ))
        .unwrap();
    let size = packed.len();
    let mut picture = sized("DeviceRGB");
    picture.set("Width", 600);
    picture.set("Height", 600);
    let file = page_with(picture, packed, |_, _| {});
    let out = redacted(&file, [80, 80, 40, 40]);
    assert!(
        out.len() < size * 5 / 2,
        "{size} bytes of photo became {}",
        out.len()
    );
    let (before, after) = (drawn(&file), drawn(&out));
    let most = (0..200 * 200)
        .map(|i| (i % 200, i / 200))
        .filter(|(x, y)| !((76..124).contains(x) && (76..124).contains(y)))
        .flat_map(|(x, y)| {
            let (was, now) = (at(&before, x, y), at(&after, x, y));
            [0, 1, 2].map(|c| (was[c] - now[c]).abs())
        })
        .max();
    assert!(most <= Some(6), "a point changed by {most:?} of 255");
}

/// A building's plan, as long as a table: an A0 sheet at 400 dots an inch has
/// 248 million of them. Past 72 million the whole plan left the page.
#[test]
fn a_large_plan_stays_on_the_page() {
    let (width, height) = (13_200i64, 18_700i64);
    // In a fax, a row that is as the one above it is one bit: blank paper.
    let fax = vec![0xFF; height as usize / 8 + 1];
    let plan = |filter: &str, data: Vec<u8>, parms: Option<Dictionary>| {
        let mut picture = scan(filter, parms);
        picture.set("Width", width);
        picture.set("Height", height);
        page_with(picture, data, |_, _| {})
    };
    let blank = vec![0xA5; (width as usize).div_ceil(8) * height as usize];
    let pages = [
        (
            "fax",
            plan(
                "CCITTFaxDecode",
                fax,
                Some(dictionary! { "K" => -1, "Columns" => width }),
            ),
        ),
        ("packed", plan("FlateDecode", deflated(&blank), None)),
    ];
    for (name, file) in pages {
        let marks = r#"{"marks":[{"page":0,"rects":[{"x":80,"y":80,"width":40,"height":40}]}]}"#;
        let reply = call_static("redact.apply", marks, vec![file]).unwrap();
        let said: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
        assert_eq!(
            (&said["images"], &said["imagesRemoved"]),
            (&json!(1), &json!(0)),
            "{name}"
        );
    }
}

/// `rows` as a picture of its own, 8 bits a sample.
fn exact(space: &str, width: i64, rows: &[u8]) -> Dictionary {
    let parts = if space == "DeviceRGB" { 3 } else { 1 };
    dictionary! {
        "Type" => "XObject", "Subtype" => "Image", "Filter" => "FlateDecode",
        "Width" => width, "Height" => rows.len() as i64 / parts / width,
        "ColorSpace" => space, "BitsPerComponent" => 8,
    }
}

/// A picture, and the soft mask it is seen through.
fn masked(space: &str, width: i64, rows: &[u8], mask: (i64, &[u8])) -> Vec<u8> {
    page_with(exact(space, width, rows), deflated(rows), |doc, picture| {
        let soft = exact("DeviceGray", mask.0, mask.1);
        let soft = Stream::new(soft, deflated(mask.1)).with_compression(false);
        let soft = doc.add_object(soft);
        picture.set("SMask", soft);
    })
}

/// A browser writes a coloured word, a shadow or an icon as one point of
/// colour seen through a mask, and a background that fades as a strip one
/// point wide. A mark on any part of it blanked that point, and everything
/// else it paints turned black (the judge's pages, 2027-01-01).
#[test]
fn one_point_that_paints_a_large_piece_of_the_page_keeps_its_colour() {
    // Stripes and a hole, 64 points a side.
    let shape: Vec<u8> = (0..64 * 64)
        .map(|i| {
            if i / 64 % 16 < 10 && i % 64 != 9 {
                255
            } else {
                0
            }
        })
        .collect();
    let fading: Vec<u8> = (0..64u8).flat_map(|i| [60 + 2 * i, 120, 220 - i]).collect();
    let blue = [40, 90, 200];
    let stencil = dictionary! {
        "Width" => 1, "Height" => 1, "ImageMask" => true, "BitsPerComponent" => 1,
        "Filter" => "FlateDecode", "Decode" => vec![1.into(), 0.into()],
    };
    let plain =
        |width, rows: &[u8]| page_with(exact("DeviceRGB", width, rows), deflated(rows), |_, _| {});
    let mut wrong = vec![];
    for (name, file) in [
        ("one colour", plain(1, &blue)),
        ("fading down", plain(1, &fading)),
        ("fading across", plain(64, &fading)),
        (
            "a shape in one colour",
            masked("DeviceRGB", 1, &blue, (64, &shape)),
        ),
        (
            "a shape that fades",
            masked("DeviceRGB", 1, &fading, (64, &shape)),
        ),
        (
            "a picture half seen through",
            masked("DeviceGray", 64, &shape, (1, &[190])),
        ),
        (
            "a stencil of one point",
            page_with(stencil, deflated(&[0x80]), |_, _| {}),
        ),
    ] {
        let before = drawn(&file);
        for mark in [[80, 80, 40, 40], [30, 90, 50, 12], [10, 150, 60, 40]] {
            let after = drawn(&redacted(&file, mark));
            let (black, elsewhere) = told_apart(&before, &after, mark, 3);
            if black < 0.99 || elsewhere > 0 {
                wrong.push(format!(
                    "{name}, {mark:?}: {black:.2} of the box is black, {elsewhere} points changed elsewhere"
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The colour of a large point stays only where it can be seen beside the
/// marks: under one mark, or two that meet over it, it is gone.
#[test]
fn a_large_point_no_one_can_see_any_more_is_gone_from_the_file() {
    // Eight points of 20 on a side, each its own grey.
    let rows: Vec<u8> = (0..64).map(|i| 100 + i).collect();
    let file = page_with(exact("DeviceGray", 8, &rows), deflated(&rows), |_, _| {});
    // The second row of points lies from 40 to 60 on the page. The two boxes
    // meet in the middle of it and take it whole, from the left to the right.
    let marks = json!({ "marks": [{ "page": 0, "rects": [
        { "x": 20, "y": 38, "width": 160, "height": 12 },
        { "x": 20, "y": 50, "width": 160, "height": 13 },
    ] }] });
    let out = call_static("redact.apply", &marks.to_string(), vec![file])
        .unwrap()
        .blobs
        .remove(0);
    let out = Lopdf::load_mem(&out).unwrap();
    let left = out
        .objects
        .values()
        .filter_map(|o| o.as_stream().ok())
        .find(|s| s.dict.has(b"Width"))
        .expect("the picture stays on the page")
        .decompressed_content()
        .unwrap();
    let want: Vec<u8> = (0..64)
        .map(|i| if i / 8 == 1 { 0 } else { 100 + i })
        .collect();
    assert_eq!(left, want);
}

/// The same point of colour, its letters in a mask that the page sets for
/// whatever is drawn next, not one of the picture's own (L119, 2027-01-01).
#[test]
fn one_point_seen_through_a_mask_of_the_page_keeps_its_colour() {
    let mut doc = Lopdf::with_version("1.7");
    let shape: Vec<u8> = (0..64 * 64u32)
        .map(|i| if i % 64 / 8 % 2 == 0 { 255 } else { 90 })
        .collect();
    let picture = |doc: &mut Lopdf, space: &str, width: i64, rows: &[u8]| {
        let picture = Stream::new(exact(space, width, rows), deflated(rows));
        doc.add_object(picture.with_compression(false))
    };
    let letters = picture(&mut doc, "DeviceGray", 64, &shape);
    let colour = picture(&mut doc, "DeviceRGB", 1, &[30, 60, 200]);
    let form = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()],
            "Group" => dictionary! { "S" => "Transparency", "CS" => "DeviceGray" },
            "Resources" => dictionary! { "XObject" => dictionary! { "L" => letters } },
        },
        b"/L Do".to_vec(),
    ));
    let mask = dictionary! { "S" => "Luminosity", "G" => form };
    let file = finished(
        doc,
        b"q 160 0 0 160 20 20 cm /M gs /P Do Q".to_vec(),
        dictionary! {
            "XObject" => dictionary! { "P" => colour },
            "ExtGState" => dictionary! { "M" => dictionary! { "SMask" => mask } },
        },
    );
    let before = drawn(&file);
    assert_eq!(at(&before, 24, 30), [30, 60, 200], "the page to begin with");
    for mark in [[80, 80, 40, 40], [20, 20, 60, 30]] {
        let after = drawn(&redacted(&file, mark));
        let (black, elsewhere) = told_apart(&before, &after, mark, 3);
        assert!(
            black > 0.99 && elsewhere == 0,
            "{mark:?}: {black:.2} of the box is black, {elsewhere} points changed elsewhere"
        );
    }
}
