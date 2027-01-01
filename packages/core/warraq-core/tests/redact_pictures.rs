//! What a redaction does to a photo under its mark: a black box where the
//! mark is, and the rest of the photo as it was. On the iPhone and in the
//! batch tool a photo saved in printing inks, as InDesign saves them, was
//! written back as black, so one redaction turned a whole brochure page black
//! (2027-01-01). Photos whose values mean anything but plain grey or red,
//! green and blue lost their colours the same way.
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

/// `file` with the box `[x, y, width, height]` of its first page redacted
/// (from the page's lower left corner).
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
    let [x0, w, h] = [mark[0], mark[2], mark[3]];
    let y0 = after.height - mark[1] - h;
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

#[test]
fn a_brochure_page_is_not_turned_black() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/corpus/arabic/realworld/",
        "B_baytalhekma_covid_workplace_guide_indesign_cc2015.pdf"
    );
    let file = std::fs::read(path).expect("the file is there");
    let mark = [100, 200, 120, 40];
    let after = drawn(&redacted(&file, mark));
    // A letter standing half under the mark goes whole.
    let (black, elsewhere) = told_apart(&drawn(&file), &after, mark, 40);
    assert!(black > 0.99, "{black:.2} of the box is black");
    assert_eq!(elsewhere, 0, "points that changed away from the mark");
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
    dict.extend(&picture);
    more(&mut doc, &mut dict);
    let picture = doc.add_object(Stream::new(dict, jpeg).with_compression(false));
    let content = doc.add_object(Stream::new(
        dictionary! {},
        b"q 160 0 0 160 20 20 cm /P Do Q".to_vec(),
    ));
    let pages = doc.new_object_id();
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        "Resources" => dictionary! { "XObject" => dictionary! { "P" => picture } },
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
    let mut wrong = vec![];
    for (name, file) in pages {
        let before = drawn(&file);
        let quarters = [(40, 40), (160, 40), (40, 160), (160, 160)].map(|(x, y)| at(&before, x, y));
        assert!(
            quarters
                .iter()
                .enumerate()
                .all(|(i, a)| !quarters[..i].contains(a)),
            "{name}: the picture is on the page to begin with: {quarters:?}"
        );
        let mark = [80, 80, 40, 40];
        let after = drawn(&redacted(&file, mark));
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
