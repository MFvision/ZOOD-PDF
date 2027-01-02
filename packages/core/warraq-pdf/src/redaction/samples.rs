//! A picture's samples as the file means them, whatever they are packed in,
//! for the pixels under a mark to be blanked and the rest written back.
//!
//! The ways office machines save a scan are all read here: fax, JBIG2 and
//! JPEG 2000. They were not, and one redacted word took the whole scan off
//! the page (2027-01-01). Every picture is hostile input: its size is looked
//! at before it is unpacked, and nothing is unpacked past it.
use std::borrow::Cow;
use std::num::NonZeroU32;

use lopdf::{Dictionary, Document, Object, Stream};
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::zune_core::colorspace::ColorSpace;
use zune_jpeg::zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;

use super::walk::Rect;
use crate::text_walk::Matrix;
use crate::tiff::Bits;

/// Points of a JPEG 2000 picture (as `tiff`'s limit): each takes four bytes a
/// colour while it is read, and some again.
const MAX_PIXELS: u64 = 72_000_000;
/// Points of a picture of one bit each, which are 75 MB: an A0 plan at 600
/// dots an inch has 558 million.
const MAX_BITS: u64 = 600_000_000;
const MAX_SIDE: i64 = 30_000;
/// Bytes a packed picture may unpack to before it is unpacked again: a photo
/// written as letters, a fax inside Flate. No scan of a page comes near it.
const MAX_PACKED: usize = 128 << 20;
/// Bytes of samples one picture may have: a phone's largest photo (108
/// million points) in three colours, or an A3 page in four inks at 600 dots an
/// inch. A file of a few bytes can claim as much, and is given no more.
const MAX_SAMPLES: usize = 330_000_000;
/// Filters one picture may pass through; two are common, three are seen.
const MAX_FILTERS: usize = 8;

pub(super) fn resolve<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        _ => o,
    }
}

/// How many components a colour space has, or `None` if it is not known.
fn components(doc: &Document, space: &Object, depth: usize) -> Option<usize> {
    if depth > 8 {
        return None;
    }
    match resolve(doc, space) {
        Object::Name(n) => match n.as_slice() {
            b"DeviceGray" | b"CalGray" | b"G" | b"Indexed" | b"I" | b"Separation" => Some(1),
            b"DeviceRGB" | b"CalRGB" | b"RGB" | b"Lab" => Some(3),
            b"DeviceCMYK" | b"CMYK" => Some(4),
            _ => None,
        },
        Object::Array(a) => {
            let family = a.first().and_then(|f| f.as_name().ok())?;
            match family {
                b"ICCBased" => {
                    let profile = resolve(doc, a.get(1)?).as_stream().ok()?;
                    profile
                        .dict
                        .get(b"N")
                        .ok()
                        .and_then(|n| n.as_i64().ok())
                        .filter(|n| matches!(n, 1 | 3 | 4))
                        .map(|n| n as usize)
                }
                b"Indexed" | b"I" | b"Separation" | b"CalGray" | b"DeviceGray" => Some(1),
                b"CalRGB" | b"Lab" | b"DeviceRGB" => Some(3),
                b"DeviceCMYK" => Some(4),
                b"DeviceN" => resolve(doc, a.get(1)?)
                    .as_array()
                    .ok()
                    .map(Vec::len)
                    .filter(|n| (1..=32).contains(n)),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Its samples are numbers of colours in a list.
fn is_numbered(doc: &Document, space: &Object) -> bool {
    resolve(doc, space)
        .as_array()
        .ok()
        .and_then(|a| a.first())
        .is_some_and(|family| matches!(family.as_name(), Ok(b"Indexed" | b"I")))
}

fn int(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<i64> {
    d.get(key)
        .ok()
        .map(|v| resolve(doc, v))
        .and_then(|v| v.as_i64().ok())
}

/// What a stream is packed in, outermost first: each filter by its full name,
/// and its settings, which the file may give alone, in a list beside the
/// filters', or somewhere else altogether.
fn filters(doc: &Document, d: &Dictionary) -> Option<Vec<(&'static str, Dictionary)>> {
    let list = |key: &[u8]| -> Vec<&Object> {
        match d.get(key).ok().map(|f| resolve(doc, f)) {
            Some(Object::Array(all)) => all.iter().map(|o| resolve(doc, o)).collect(),
            Some(Object::Null) | None => vec![],
            Some(one) => vec![one],
        }
    };
    let (names, settings) = (list(b"Filter"), list(b"DecodeParms"));
    if names.len() > MAX_FILTERS {
        return None;
    }
    names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let name = match name.as_name().ok()? {
                b"FlateDecode" | b"Fl" => "FlateDecode",
                b"LZWDecode" | b"LZW" => "LZWDecode",
                b"ASCII85Decode" | b"A85" => "ASCII85Decode",
                b"ASCIIHexDecode" | b"AHx" => "ASCIIHexDecode",
                b"RunLengthDecode" | b"RL" => "RunLengthDecode",
                b"DCTDecode" | b"DCT" => "DCTDecode",
                b"CCITTFaxDecode" | b"CCF" => "CCITTFaxDecode",
                b"JBIG2Decode" => "JBIG2Decode",
                b"JPXDecode" => "JPXDecode",
                _ => return None,
            };
            let mut own = Dictionary::new();
            if let Some(Object::Dictionary(given)) = settings.get(i) {
                for (key, value) in given.iter() {
                    own.set(key.clone(), resolve(doc, value).clone());
                }
            }
            Some((name, own))
        })
        .collect()
}

/// `content` out of each of `filters`, none of them a picture's own way.
fn unpacked<'a>(
    content: &'a [u8],
    filters: &[(&'static str, Dictionary)],
    limit: usize,
) -> Option<Cow<'a, [u8]>> {
    let mut out = Cow::Borrowed(content);
    for (i, (name, settings)) in filters.iter().enumerate() {
        if matches!(
            *name,
            "DCTDecode" | "CCITTFaxDecode" | "JBIG2Decode" | "JPXDecode"
        ) {
            return None;
        }
        let limit = if i + 1 == filters.len() {
            limit
        } else {
            MAX_PACKED
        };
        let mut step = Dictionary::new();
        step.set("Filter", *name);
        step.set("DecodeParms", settings.clone());
        out = Cow::Owned(
            Stream::new(step, out.into_owned())
                .decompressed_content_with_limit(limit)
                .ok()?,
        );
    }
    Some(out)
}

/// A picture's samples: width, height, components, bits, and the rows, each
/// padded to a byte.
pub(super) struct Samples {
    pub width: usize,
    pub height: usize,
    pub comps: usize,
    pub bits: usize,
    pub rows: Vec<u8>,
    /// The dictionary's colour space is not one of `comps` components: the
    /// samples are then plain grey, RGB or CMYK.
    pub plain: bool,
    /// The dictionary's `/Decode` is for these samples.
    pub mapped: bool,
    /// How much of each pixel shows, where the picture itself says so and the
    /// file leaves it to (JPEG 2000, `/SMaskInData 1`).
    pub alpha: Option<Vec<u8>>,
    /// It was saved as a photo is, near enough and much smaller, and may be
    /// saved so again.
    pub photo: bool,
}

impl Samples {
    fn row_bytes(&self) -> usize {
        (self.width * self.comps * self.bits).div_ceil(8)
    }

    /// Every sample of the pixels in columns `c0..c1` and rows `r0..r1` set
    /// to zero.
    fn blank(&mut self, (c0, c1): (usize, usize), (r0, r1): (usize, usize)) {
        let row_bytes = self.row_bytes();
        let bits_per_pixel = self.comps * self.bits;
        for r in r0..r1.min(self.height) {
            let row = &mut self.rows[r * row_bytes..(r + 1) * row_bytes];
            if bits_per_pixel.is_multiple_of(8) {
                let p = bits_per_pixel / 8;
                let len = row.len();
                let (a, b) = ((c0 * p).min(len), (c1.min(self.width) * p).min(len));
                if a < b {
                    row[a..b].fill(0);
                }
            } else {
                for c in c0..c1.min(self.width) {
                    for bit in c * bits_per_pixel..(c + 1) * bits_per_pixel {
                        row[bit / 8] &= !(0x80 >> (bit % 8));
                    }
                }
            }
        }
    }

    /// A box of the page in the picture's own columns and rows, the picture
    /// drawn from the page by `inverse`; `None` beside it.
    fn own(&self, inverse: &Matrix, m: &Rect) -> Option<Rect> {
        let (w, h) = (self.width as f32, self.height as f32);
        // Row 0 is the top of the picture, where v is 1.
        let corners = [(m[0], m[1]), (m[2], m[1]), (m[2], m[3]), (m[0], m[3])].map(|(x, y)| {
            let (u, v) = inverse.apply(x, y);
            (u * w, (1.0 - v) * h)
        });
        let least = |of: fn(&(f32, f32)) -> f32| corners.iter().map(of).fold(f32::MAX, f32::min);
        let most = |of: fn(&(f32, f32)) -> f32| corners.iter().map(of).fold(f32::MIN, f32::max);
        let (c0, c1) = (least(|p| p.0), most(|p| p.0));
        let (r0, r1) = (least(|p| p.1), most(|p| p.1));
        (c1 > 0.0 && c0 < w && r1 > 0.0 && r0 < h)
            .then(|| [c0.max(0.0), r0.max(0.0), c1.min(w), r1.min(h)])
    }

    /// Blanks what the marks cover and, of a picture that says how much of a
    /// colour shows, the glow of the letters there, which reaches out.
    pub fn blank_marks_and_glow(&mut self, ctm: Matrix, marks: &[Rect], seen: &Rect) {
        if let Some(inverse) = ctm.invert() {
            let own: Vec<Rect> = (marks.iter().filter_map(|m| self.own(&inverse, m))).collect();
            super::glow::clear(self, ctm, &own);
        }
        self.blank_marks(ctm, marks, seen);
    }

    /// Blanks what the marks cover, the picture drawn under `ctm`.
    ///
    /// A point that lies partly under a mark goes too, except one so large
    /// that it is seen beside the marks as well: its one colour is no secret,
    /// and blanked it took everything else it paints with it. Browsers write
    /// a coloured shape as one point behind a mask and a fading background as
    /// a strip one point wide, and one mark turned the whole of it black
    /// (2027-01-01). Only what is `seen` of the picture on the page counts: a
    /// point that goes on behind a cut shows its colour to nobody there.
    pub fn blank_marks(&mut self, ctm: Matrix, marks: &[Rect], seen: &Rect) {
        let Some(inverse) = ctm.invert() else {
            return;
        };
        let (w, h) = (self.width as f32, self.height as f32);
        let own = |m: &Rect| self.own(&inverse, m);
        let marks: Vec<Rect> = marks.iter().filter_map(own).collect();
        let window = (seen[0] < seen[2] && seen[1] < seen[3])
            .then(|| own(seen))
            .flatten()
            .unwrap_or(NOWHERE);
        // How much of a column, and of a row, has to show beside a mark.
        let Matrix([a, b, c, d, ..]) = ctm;
        let seen = (SEEN * w / a.hypot(b), SEEN * h / c.hypot(d));
        let mut looks = MAX_LOOKS;
        for m in &marks {
            let (cols, whole_cols) = reach((m[0], m[2]), (window[0], window[2]), seen.0);
            let (rows, whole_rows) = reach((m[1], m[3]), (window[1], window[3]), seen.1);
            self.blank(whole_cols, whole_rows);
            for r in rows.0..rows.1 {
                // What the mark takes whole is blank already.
                let whole = if (whole_rows.0..whole_rows.1).contains(&r) {
                    whole_cols
                } else {
                    (cols.1, cols.1)
                };
                for c in (cols.0..whole.0).chain(whole.1..cols.1) {
                    if !shows(&marks, (c as f32, r as f32), &window, seen, &mut looks) {
                        self.blank((c, c + 1), (r, r + 1));
                    }
                }
            }
        }
    }
}

/// Points of the page a large picture point has to reach out from under the
/// marks to be left as it is. A scan's points are smaller, so there every
/// point a mark touches goes.
const SEEN: f32 = 1.0;

/// Steps spent on finding out which large points show. A page has a few
/// hundred marks; a file made to keep this busy has its points blanked.
const MAX_LOOKS: usize = 50_000_000;

/// What is seen of a picture of which nothing is known to be.
pub(super) const NOWHERE: Rect = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];

/// The columns (or rows) a mark touches, and those it takes whole or leaves
/// less than `seen` of in the `window` the picture is seen through.
fn reach(mark: (f32, f32), window: (f32, f32), seen: f32) -> ((usize, usize), (usize, usize)) {
    let (first, last) = (mark.0.floor(), mark.1.ceil());
    let whole_first = first + f32::from(mark.0 - first.max(window.0) >= seen);
    let whole_last = (last - f32::from(last.min(window.1) - mark.1 >= seen)).max(whole_first);
    (
        (first as usize, last as usize),
        (whole_first as usize, whole_last as usize),
    )
}

/// Whether a piece of the picture point at `(x, y)`, at least `seen` wide and
/// tall, lies in the `window` under none of the marks.
fn shows(
    marks: &[Rect],
    (x, y): (f32, f32),
    window: &Rect,
    seen: (f32, f32),
    looks: &mut usize,
) -> bool {
    let mut spend = |steps: usize| {
        *looks = looks.saturating_sub(steps);
        *looks > 0
    };
    if !spend(marks.len()) {
        return false;
    }
    let (left, right) = (x.max(window[0]), (x + 1.0).min(window[2]));
    let (top, foot) = (y.max(window[1]), (y + 1.0).min(window[3]));
    if right - left < seen.0 || foot - top < seen.1 {
        return false;
    }
    let mut over: Vec<&Rect> = marks
        .iter()
        .filter(|m| m[0] < right && m[2] > left && m[1] < foot && m[3] > top)
        .collect();
    over.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut edges: Vec<f32> = over
        .iter()
        .flat_map(|m| [m[1], m[3]])
        .map(|e| e.clamp(top, foot))
        .chain([top, foot])
        .collect();
    edges.sort_by(f32::total_cmp);
    // Between two edges the same marks lie across the point all the way.
    edges.windows(2).any(|strip| {
        if strip[1] - strip[0] < seen.1 || !spend(over.len()) {
            return false;
        }
        let middle = (strip[0] + strip[1]) / 2.0;
        let mut free = left;
        for m in over.iter().filter(|m| m[1] < middle && m[3] > middle) {
            if m[0] - free >= seen.0 {
                return true;
            }
            free = free.max(m[2]);
        }
        right - free >= seen.0
    })
}

/// A way a picture is saved of its own.
struct Packed<'a> {
    data: &'a [u8],
    settings: &'a Dictionary,
    /// Components of the colour space the file gives it, if it gives one.
    own: Option<usize>,
    /// Its samples are numbers that stand for colours.
    numbered: bool,
    width: usize,
    height: usize,
}

impl Packed<'_> {
    fn int(&self, key: &[u8]) -> Option<i64> {
        self.settings.get(key).ok().and_then(|v| v.as_i64().ok())
    }

    fn flag(&self, key: &[u8]) -> Option<bool> {
        self.settings.get(key).ok().and_then(|v| v.as_bool().ok())
    }

    /// Rows of one bit a pixel.
    fn bits(&self, rows: Vec<u8>) -> Samples {
        Samples {
            width: self.width,
            height: self.height,
            comps: 1,
            bits: 1,
            rows,
            plain: self.own != Some(1),
            mapped: true,
            alpha: None,
            photo: false,
        }
    }
}

/// The samples of a JPEG, in the components it was saved with.
fn jpeg(picture: &Packed) -> Option<Samples> {
    let (width, height) = (picture.width, picture.height);
    // A decoder that writes too little or too much is not believed below.
    let options = DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(MAX_SIDE as usize)
        .set_max_height(MAX_SIDE as usize);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(picture.data), options);
    decoder.decode_headers().ok()?;
    // Before the pixels are decoded: the size the JPEG itself claims is what
    // is taken for them.
    if decoder.dimensions()? != (width, height) {
        return None;
    }
    let comps = usize::from(decoder.info()?.components);
    if width * height > MAX_SAMPLES / comps.max(1) {
        return None;
    }
    let saved = decoder.input_colorspace()?;
    // Red, green and blue saved as they are say so in the file's dictionary,
    // unless the JPEG itself says how it was saved.
    let untouched =
        picture.int(b"ColorTransform") == Some(0) && !says_how_it_was_saved(picture.data);
    let wanted = match (comps, saved) {
        (1, _) => ColorSpace::Luma,
        (3, ColorSpace::YCbCr) if untouched => ColorSpace::YCbCr,
        (3, _) => ColorSpace::RGB,
        (4, ColorSpace::YCCK) => ColorSpace::YCCK,
        (4, _) => ColorSpace::CMYK,
        (n, _) => ColorSpace::MultiBand(NonZeroU32::new(n as u32)?),
    };
    decoder.set_options(options.jpeg_set_out_colorspace(wanted));
    let mut rows = decoder.decode().ok()?;
    if rows.len() != width * height * comps {
        return None;
    }
    if wanted == ColorSpace::YCCK {
        // Three of the inks are saved as brightness and two differences, the
        // way red, green and blue are, and an ink is what its light leaves
        // over; black is saved as it is.
        for pixel in rows.as_chunks_mut::<4>().0 {
            let [y, cb, cr] = [pixel[0], pixel[1], pixel[2]].map(f32::from);
            let (cb, cr) = (cb - 128.0, cr - 128.0);
            let light = [
                y + 1.402 * cr,
                y - 0.344_136 * cb - 0.714_136 * cr,
                y + 1.772 * cb,
            ];
            for (ink, light) in pixel.iter_mut().zip(light) {
                *ink = 255 - light.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    let plain = picture.own != Some(comps);
    if plain && !matches!(comps, 1 | 3 | 4) {
        return None;
    }
    Some(Samples {
        width,
        height,
        comps,
        bits: 8,
        rows,
        plain,
        mapped: !plain,
        alpha: None,
        photo: !picture.numbered,
    })
}

/// A JPEG with Adobe's own segment in it, which tells how the colours were
/// saved and is believed before the file round it.
fn says_how_it_was_saved(jpeg: &[u8]) -> bool {
    let mut at = 2;
    // Every segment moves `at` on by at least two bytes, so this ends.
    while let Some(&[0xFF, marker, high, low]) = jpeg.get(at..at + 4) {
        match marker {
            0xEE if jpeg[at + 4..].starts_with(b"Adobe") => return true,
            // The picture itself.
            0xDA => return false,
            _ => at += 2 + usize::from(u16::from_be_bytes([high, low])),
        }
    }
    false
}

/// A fax (CCITT Group 3 or 4), 1 for white unless the file says otherwise.
fn fax(picture: &Packed) -> Option<Samples> {
    let (width, height) = (picture.width, picture.height);
    let columns = picture.int(b"Columns").unwrap_or(1728);
    // Wider than the picture, its first columns are the picture.
    if !(width as i64..=MAX_SIDE).contains(&columns) || columns as u64 * height as u64 > MAX_BITS {
        return None;
    }
    let rows = picture
        .int(b"Rows")
        .filter(|rows| (1..height as i64).contains(rows))
        .unwrap_or(height as i64);
    let inverted = picture.flag(b"BlackIs1").unwrap_or(false);
    let mut out = Bits::new(width as u32, height);
    let mut context = hayro_ccitt::DecoderContext::new(hayro_ccitt::DecodeSettings {
        columns: columns as u32,
        rows: rows as u32,
        end_of_block: picture.flag(b"EndOfBlock").unwrap_or(true),
        end_of_line: picture.flag(b"EndOfLine").unwrap_or(false),
        rows_are_byte_aligned: picture.flag(b"EncodedByteAlign").unwrap_or(false),
        encoding: match picture.int(b"K").unwrap_or(0) {
            k if k < 0 => hayro_ccitt::EncodingMode::Group4,
            0 => hayro_ccitt::EncodingMode::Group3_1D,
            k => hayro_ccitt::EncodingMode::Group3_2D {
                k: u32::try_from(k).ok()?,
            },
        },
        invert_black: inverted,
    });
    let read = hayro_ccitt::decode(picture.data, &mut out, &mut context);
    // A damaged fax is drawn down to its damage, and paper below it.
    if read.is_err() && out.is_empty() {
        return None;
    }
    Some(picture.bits(out.filled(!inverted)))
}

/// A JBIG2 scan. What the pages of a file share is kept apart from each.
fn jbig2(picture: &Packed) -> Option<Samples> {
    let shared = match picture.settings.get(b"JBIG2Globals").ok() {
        Some(Object::Stream(shared)) => Some(unpacked_whole(shared)?),
        Some(Object::Null) | None => None,
        Some(_) => return None,
    };
    let image = hayro_jbig2::Image::new_embedded(picture.data, shared.as_deref()).ok()?;
    if (image.width() as usize) < picture.width
        || u64::from(image.width()) * u64::from(image.height()) > MAX_BITS
    {
        return None;
    }
    let mut out = Bits::new(picture.width as u32, picture.height);
    image.decode(&mut out).ok()?;
    Some(picture.bits(out.filled(true)))
}

fn unpacked_whole(stream: &Stream) -> Option<Vec<u8>> {
    if !stream.dict.has(b"Filter") {
        return Some(stream.content.clone());
    }
    stream.decompressed_content_with_limit(MAX_PACKED).ok()
}

/// A JPEG 2000 picture, which knows its own size and colours; what the file
/// says of its colours goes before.
fn jpeg_2000(picture: &Packed, see_through: bool) -> Option<Samples> {
    let settings = hayro_jpeg2000::DecodeSettings {
        // The file gives the colours its numbers stand for.
        resolve_palette_indices: !picture.numbered,
        strict: false,
        target_resolution: None,
    };
    let image = hayro_jpeg2000::Image::new(picture.data, &settings).ok()?;
    let (width, height) = (image.width() as usize, image.height() as usize);
    if !(1..=MAX_SIDE as usize).contains(&width)
        || !(1..=MAX_SIDE as usize).contains(&height)
        || (width as u64) * (height as u64) > MAX_PIXELS
    {
        return None;
    }
    let comps = usize::from(image.color_space().num_channels());
    let depth = image.original_bit_depth();
    let plain = picture.own != Some(comps);
    if plain && !matches!(comps, 1 | 3 | 4) {
        return None;
    }
    let (mut rows, mut alpha) = (image.decode().ok()?, None);
    if image.has_alpha() {
        alpha = Some(
            rows.iter()
                .skip(comps)
                .step_by(comps + 1)
                .copied()
                .collect(),
        );
        let mut at = 0;
        rows.retain(|_| {
            at += 1;
            at % (comps + 1) != 0
        });
    }
    if rows.len() != width * height * comps {
        return None;
    }
    // Unpacked to the whole of a byte; a number that stands for a colour must
    // stay the number it was.
    if picture.numbered && depth < 8 {
        let most = (1u32 << depth) - 1;
        for number in &mut rows {
            *number = ((u32::from(*number) * most + 127) / 255) as u8;
        }
    }
    Some(Samples {
        width,
        height,
        comps,
        bits: 8,
        rows,
        plain,
        mapped: false,
        alpha: alpha.filter(|_| see_through),
        photo: !picture.numbered,
    })
}

/// The samples of `stream`, or `None` when they cannot be read for certain.
pub(super) fn decode(doc: &Document, stream: &Stream) -> Option<Samples> {
    let d = &stream.dict;
    let side = |key: &[u8]| int(doc, d, key).filter(|s| (1..=MAX_SIDE).contains(s));
    let (width, height) = (side(b"Width")? as usize, side(b"Height")? as usize);
    let mask = d
        .get(b"ImageMask")
        .ok()
        .and_then(|m| resolve(doc, m).as_bool().ok())
        .unwrap_or(false);
    let space = d.get(b"ColorSpace").ok().filter(|_| !mask);
    let own = match space {
        _ if mask => Some(1),
        Some(space) => components(doc, space, 0),
        None => None,
    };
    let filters = filters(doc, d)?;
    if let Some(((last, settings), before)) = filters.split_last() {
        let way: Option<fn(&Packed) -> Option<Samples>> = match *last {
            "DCTDecode" if !mask => Some(jpeg),
            "CCITTFaxDecode" => Some(fax),
            "JBIG2Decode" => Some(jbig2),
            "JPXDecode" if !mask => None,
            "DCTDecode" | "JPXDecode" => return None,
            _ => None,
        };
        if way.is_some() || *last == "JPXDecode" {
            let data = unpacked(&stream.content, before, MAX_PACKED)?;
            let picture = Packed {
                data: &data,
                settings,
                own,
                numbered: space.is_some_and(|space| is_numbered(doc, space)),
                width,
                height,
            };
            return match way {
                Some(read) => read(&picture),
                None => {
                    let see_through = int(doc, d, b"SMaskInData") == Some(1);
                    jpeg_2000(&picture, see_through)
                }
            };
        }
    }
    let (comps, bits) = if mask {
        (1, 1)
    } else {
        let bits =
            int(doc, d, b"BitsPerComponent").filter(|b| matches!(b, 1 | 2 | 4 | 8 | 16))? as usize;
        (own?, bits)
    };
    let row_bytes = (width * comps * bits).div_ceil(8);
    let expected = row_bytes
        .checked_mul(height)
        .filter(|all| *all <= MAX_SAMPLES)?;
    // A picture packed by differences has a byte more a row, and some have a
    // little after their end.
    let limit = expected + 2 * height + 1024;
    let mut rows = unpacked(&stream.content, &filters, limit)?.into_owned();
    // A short stream is drawn padded; a long one, cut.
    rows.resize(expected, 0);
    Some(Samples {
        width,
        height,
        comps,
        bits,
        rows,
        plain: false,
        mapped: true,
        alpha: None,
        photo: false,
    })
}
