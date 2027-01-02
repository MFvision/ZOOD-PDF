//! The pixels of a picture under a mark, blanked.
//!
//! A picture is drawn into the unit square, which the transform in force
//! takes onto the page; each mark is taken back through that transform into
//! the picture's own rows and columns, and every sample there is set to
//! zero. The copy is packed without loss, with the picture's own colour
//! space, depth and decode array; only a photo that was a JPEG or JPEG 2000
//! is saved as a JPEG again, when that is much smaller. Its samples are kept
//! as the file means them, in printing inks where it has those: turned into
//! red, green and blue they came back black, and a whole brochure page with
//! them (2027-01-01). A soft mask is blanked in the same place, or the shape
//! of what was under the mark would still be in it.
//!
//! What cannot be decoded (`samples`) — a damaged picture, one larger than
//! any scan, a colour space whose components are not known — is answered
//! `None`, and the walker does not draw that picture at all: a picture that
//! cannot be read cannot be shown to be clear.
use std::io::Write;

use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Dictionary, Document, Object, Stream};

use super::samples::{decode, resolve, Samples};
use super::walk::Rect;
use crate::lex::Op;
use crate::text_walk::Matrix;

fn deflate(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    e.write_all(bytes).ok()?;
    e.finish().ok()
}

/// How near a photo saved again stays to what it was: a hundred is the most.
/// At this, no point of a scanned page moved by more than a few of 255.
const PHOTO_QUALITY: u8 = 95;

/// Bytes of a photo's samples past which it is not packed both ways to see
/// which is smaller: both would be held at once, and a phone ends an app that
/// holds too much. An A4 page in colour at 600 dots an inch has 104 million.
const MAX_EXACT: usize = 110_000_000;

/// Grey, or three colours, as a JPEG. The samples under the marks are blank
/// already, so nothing of them is in it.
fn photo(samples: &Samples) -> Option<Vec<u8>> {
    let colours = match (samples.photo, samples.comps) {
        (true, 1) => image::ExtendedColorType::L8,
        (true, 3) => image::ExtendedColorType::Rgb8,
        _ => return None,
    };
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, PHOTO_QUALITY)
        .encode(
            &samples.rows,
            samples.width as u32,
            samples.height as u32,
            colours,
        )
        .ok()?;
    Some(out)
}

/// The colour space of samples whose own is not used.
fn plain_space(samples: &Samples) -> &'static str {
    match samples.comps {
        1 => "DeviceGray",
        3 => "DeviceRGB",
        _ => "DeviceCMYK",
    }
}

/// The picture with its samples written back, Flate-compressed.
fn rewritten(original: &Dictionary, samples: &Samples) -> Option<Stream> {
    let mut dict = original.clone();
    for key in [
        b"Filter".as_slice(),
        b"DecodeParms",
        b"Length",
        b"SMask",
        b"Metadata",
        // Other pictures to show in this one's place, and where the picture
        // was placed from: both are the picture as it was.
        b"Alternates",
        b"OPI",
        b"SMaskInData",
    ] {
        dict.remove(key);
    }
    dict.set("Width", samples.width as i64);
    dict.set("Height", samples.height as i64);
    dict.set("BitsPerComponent", samples.bits as i64);
    if samples.plain {
        dict.set("ColorSpace", plain_space(samples));
    }
    if !samples.mapped {
        dict.remove(b"Decode");
    }
    // Exact where that costs little, as it does for a drawing. A scan's paper
    // is never flat, and exact it came out eight times as large (1.7 MB
    // became 13 MB, 2027-01-01).
    let photo = photo(samples);
    let exact = match &photo {
        Some(_) if samples.rows.len() > MAX_EXACT => None,
        _ => Some(deflate(&samples.rows)?),
    };
    let (filter, data) = match (photo, exact) {
        (Some(photo), Some(exact)) if photo.len() >= exact.len() / 2 => ("FlateDecode", exact),
        (Some(photo), _) => ("DCTDecode", photo),
        (None, exact) => ("FlateDecode", exact?),
    };
    dict.set("Filter", filter);
    Some(Stream::new(dict, data))
}

/// A picture blanked under the marks: the copy, and copies of its soft mask
/// and its stencil mask when it has them (objects of their own, for the
/// walker to add and point the copy at).
pub(super) struct Painted {
    pub image: Stream,
    pub soft_mask: Option<Stream>,
    pub stencil: Option<Stream>,
}

/// A copy of `image` with what the marks cover blanked, and of its masks;
/// `None` when any of them cannot be read. `veil` says that the picture is
/// drawn in a soft mask, to say how much of a colour shows, as a picture's own
/// soft mask does: a glow of redacted letters goes from it past the marks
/// (`glow`), unless it reads its numbers in a way of its own (`/Decode`).
pub(super) fn paint_image(
    doc: &Document,
    image: &Stream,
    ctm: Matrix,
    marks: &[Rect],
    seen: &Rect,
    veil: bool,
) -> Option<Painted> {
    let mut samples = decode(doc, image)?;
    if veil && !image.dict.has(b"Decode") {
        samples.blank_marks_and_glow(ctm, marks, seen);
    } else {
        samples.blank_marks(ctm, marks, seen);
    }
    // Colours given by number to be left out must stay those numbers.
    let held = image.dict.get(b"Mask").ok().map(|m| resolve(doc, m));
    samples.photo &= !matches!(held, Some(Object::Array(_)));
    let mut copy = rewritten(&image.dict, &samples)?;
    copy.dict.remove(b"Mask");
    let soft_mask = match image.dict.get(b"SMask").ok().map(|m| resolve(doc, m)) {
        Some(Object::Stream(soft)) => {
            let mut alpha = decode(doc, soft)?;
            if soft.dict.has(b"Decode") {
                alpha.blank_marks(ctm, marks, seen);
            } else {
                alpha.blank_marks_and_glow(ctm, marks, seen);
            }
            Some(rewritten(&soft.dict, &alpha)?)
        }
        _ => match samples.alpha.take() {
            Some(rows) => {
                let mut alpha = Samples {
                    rows,
                    comps: 1,
                    plain: true,
                    alpha: None,
                    ..samples
                };
                alpha.blank_marks_and_glow(ctm, marks, seen);
                let soft = dictionary! { "Type" => "XObject", "Subtype" => "Image" };
                Some(rewritten(&soft, &alpha)?)
            }
            None => None,
        },
    };
    // `/Mask` is a stencil (a picture of its own, blanked like the rest) or
    // colour-key ranges, kept as they are.
    let stencil = match image.dict.get(b"Mask").ok() {
        Some(held) => match resolve(doc, held) {
            Object::Stream(stencil) => {
                let mut bits = decode(doc, stencil)?;
                bits.blank_marks(ctm, marks, seen);
                Some(rewritten(&stencil.dict, &bits)?)
            }
            ranges => {
                copy.dict.set("Mask", ranges.clone());
                None
            }
        },
        None => None,
    };
    Some(Painted {
        image: copy,
        soft_mask,
        stencil,
    })
}

/// An inline image (`BI … ID … EI`, `op` with its ranges relative to the
/// stream, `bytes` the operation's own) with what the marks cover blanked,
/// written back unpacked; `None` when it cannot be read.
pub(super) fn paint_inline(
    doc: &Document,
    resources: &Dictionary,
    bytes: &[u8],
    op: &Op,
    start: usize,
    ctm: Matrix,
    (marks, seen): (&[Rect], &Rect),
) -> Option<Vec<u8>> {
    let from = op.operands.first()?.1.start.checked_sub(start)?;
    let to = op.operands.last()?.1.end.checked_sub(start)?;
    let entries = [b"<<", bytes.get(from..to)?, b">>"].concat();
    let mut written = crate::lex::dictionary(&entries)?;
    // The data: one white-space byte after `ID`, then the samples, then
    // white space and `EI`.
    let id_at = to + bytes.get(to..)?.windows(2).position(|w| w == b"ID")?;
    let data = bytes.get(id_at + 3..)?;
    let data = data.strip_suffix(b"EI").unwrap_or(data);
    let data = match data.split_last() {
        Some((last, rest)) if last.is_ascii_whitespace() => rest,
        _ => data,
    };

    // As a picture of its own would be written, for the same reader.
    let mut picture = Dictionary::new();
    for (short, long) in [
        ("W", "Width"),
        ("H", "Height"),
        ("BPC", "BitsPerComponent"),
        ("CS", "ColorSpace"),
        ("IM", "ImageMask"),
        ("F", "Filter"),
        ("DP", "DecodeParms"),
    ] {
        if let Ok(value) = written
            .get(long.as_bytes())
            .or(written.get(short.as_bytes()))
        {
            picture.set(long, value.clone());
        }
    }
    // A colour space may be named here and written in the page's resources.
    let named = picture
        .get(b"ColorSpace")
        .and_then(Object::as_name)
        .ok()
        .and_then(|name| {
            let spaces = resolve(doc, resources.get(b"ColorSpace").ok()?);
            spaces.as_dict().ok()?.get(name).ok()
        });
    if let Some(space) = named {
        picture.set("ColorSpace", space.clone());
    }
    let mut samples = decode(doc, &Stream::new(picture, data.to_vec()))?;
    samples.blank_marks(ctm, marks, seen);

    let (mut gone, mut now) = (
        vec!["F", "Filter", "DP", "DecodeParms", "L", "Length"],
        vec![
            ("W", Object::from(samples.width as i64)),
            ("H", Object::from(samples.height as i64)),
            ("BPC", Object::from(samples.bits as i64)),
        ],
    );
    if samples.plain {
        now.push(("CS", plain_space(&samples).into()));
        gone.extend(["CS", "ColorSpace"]);
    }
    if !samples.mapped {
        gone.extend(["D", "Decode"]);
    }
    gone.extend(["W", "Width", "H", "Height", "BPC", "BitsPerComponent"]);
    for key in gone {
        written.remove(key.as_bytes());
    }
    for (key, value) in now {
        written.set(key, value);
    }
    let mut out = b"BI".to_vec();
    for (key, value) in written {
        // Written as the operands of an operation with no name.
        let operands = vec![Object::Name(key), value];
        let pair = Content {
            operations: vec![Operation::new("", operands)],
        };
        out.push(b' ');
        out.extend(pair.encode().ok()?);
    }
    out.extend_from_slice(b"\nID ");
    out.extend_from_slice(&samples.rows);
    out.extend_from_slice(b"\nEI");
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::super::samples::NOWHERE;
    use super::*;
    use lopdf::dictionary;

    const ALL: Rect = [-1e6, -1e6, 1e6, 1e6];

    fn gray(width: i64, height: i64, value: u8) -> Stream {
        Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => width, "Height" => height,
            "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            vec![value; (width * height) as usize],
        )
    }

    #[test]
    fn the_pixels_under_a_mark_are_zero_and_the_rest_as_they_were() {
        let doc = Document::with_version("1.7");
        // 10 × 10 pixels drawn over (100, 100)–(200, 200).
        let ctm = Matrix([100.0, 0.0, 0.0, 100.0, 100.0, 100.0]);
        // The mark covers the picture's top-left quarter.
        let painted = paint_image(
            &doc,
            &gray(10, 10, 200),
            ctm,
            &[[100.0, 150.0, 150.0, 200.0]],
            &ALL,
            false,
        )
        .unwrap();
        assert!(painted.soft_mask.is_none());
        let rows = painted.image.decompressed_content().unwrap();
        for r in 0..10 {
            for c in 0..10 {
                let want = if r < 5 && c < 5 { 0 } else { 200 };
                assert_eq!(rows[r * 10 + c], want, "row {r} column {c}");
            }
        }
    }

    #[test]
    fn one_bit_pixels_are_cleared_bit_by_bit() {
        let doc = Document::with_version("1.7");
        let image = Stream::new(
            dictionary! { "Subtype" => "Image", "Width" => 16, "Height" => 1, "ImageMask" => true },
            vec![0xFF, 0xFF],
        );
        let ctm = Matrix([16.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let painted = paint_image(&doc, &image, ctm, &[[4.0, 0.0, 8.0, 1.0]], &ALL, false).unwrap();
        assert_eq!(
            painted.image.decompressed_content().unwrap(),
            vec![0xF0, 0xFF]
        );
    }

    /// Scanning programs pack a page so: its ink as a picture of a point or a
    /// few, and the letters as a fine mask over it. One word redacted turned
    /// the whole page black (bug L92, 2027-01-01).
    #[test]
    fn a_coarse_picture_under_a_fine_mask_keeps_its_colours_round_the_mark() {
        let ctm = Matrix([100.0, 0.0, 0.0, 100.0, 0.0, 0.0]);
        for key in ["SMask", "Mask"] {
            let mut doc = Document::with_version("1.7");
            let mut fine = gray(100, 100, 255);
            if key == "Mask" {
                fine.dict.remove(b"ColorSpace");
                fine.dict.set("BitsPerComponent", 1);
                fine.dict.set("ImageMask", true);
                fine.content = vec![0xFF; 13 * 100];
            }
            let mask = doc.add_object(fine);
            for (side, mark, want) in [
                // One point: what the mark covers is seen beside it too.
                (1, [0.0, 0.0, 30.0, 30.0], vec![200]),
                // Two by two, the first wholly under the mark, one in part.
                (2, [0.0, 50.0, 70.0, 100.0], vec![0, 200, 200, 200]),
            ] {
                let mut picture = gray(side, side, 200);
                picture.dict.set(key, Object::Reference(mask));
                let painted = paint_image(&doc, &picture, ctm, &[mark], &ALL, false).unwrap();
                assert_eq!(painted.image.decompressed_content().unwrap(), want, "{key}");
                // The letters go with the mask whatever becomes of the ink.
                let mask = painted.soft_mask.or(painted.stencil).unwrap();
                let rows = mask.decompressed_content().unwrap();
                let gone = rows.iter().filter(|b| **b == 0).count();
                assert!(gone > 0 && gone < rows.len(), "{key}");
            }
        }
    }

    /// A large point that goes on past the mark only where the page cuts the
    /// picture off is seen nowhere, and stayed in the file (2027-01-01).
    #[test]
    fn a_large_point_that_is_cut_off_beside_the_mark_goes() {
        let doc = Document::with_version("1.7");
        // Ten points of 30, seen through a strip that shows one row of them.
        let ctm = Matrix([300.0, 0.0, 0.0, 300.0, 0.0, 0.0]);
        let left = |mark: Rect, seen: Rect| {
            let painted =
                paint_image(&doc, &gray(10, 10, 200), ctm, &[mark], &seen, false).unwrap();
            let rows = painted.image.decompressed_content().unwrap();
            let row = |r: usize| rows[r * 10..][..10].iter().filter(|v| **v != 0).count();
            (row(4), row(3) + row(5))
        };
        let strip = [0.0, 152.0, 300.0, 178.0];
        assert_eq!(left([0.0, 151.0, 300.0, 179.0], strip), (0, 20));
        assert_eq!(left([0.0, 152.0, 300.0, 178.0], strip), (0, 20));
        // Seen beside the mark: above it, and at its end.
        assert_eq!(left([0.0, 152.0, 300.0, 178.0], ALL), (10, 20));
        assert_eq!(left([0.0, 151.0, 295.0, 179.0], strip), (1, 20));
        // Nothing is known of what is seen.
        assert_eq!(left([0.0, 152.0, 295.0, 178.0], NOWHERE), (0, 20));
    }

    #[test]
    fn a_soft_mask_is_blanked_too_and_an_unreadable_picture_is_refused() {
        let mut doc = Document::with_version("1.7");
        let alpha = doc.add_object(gray(4, 4, 255));
        let mut picture = gray(4, 4, 9);
        picture.dict.set("SMask", Object::Reference(alpha));
        let ctm = Matrix([4.0, 0.0, 0.0, 4.0, 0.0, 0.0]);
        let painted =
            paint_image(&doc, &picture, ctm, &[[0.0, 0.0, 4.0, 4.0]], &ALL, false).unwrap();
        assert!(painted
            .soft_mask
            .unwrap()
            .decompressed_content()
            .unwrap()
            .iter()
            .all(|a| *a == 0));
        let mut unknown = gray(4, 4, 9);
        unknown
            .dict
            .set("Filter", Object::Name(b"Unheard".to_vec()));
        assert!(paint_image(&doc, &unknown, ctm, &[[0.0, 0.0, 4.0, 4.0]], &ALL, false).is_none());
    }
}
