//! Replacing a paragraph in the font it is already set in, by that font's
//! own character codes — nothing embedded, nothing substituted.
//!
//! A PDF carries a subset of each font: only the glyphs its text uses. New
//! text can still be drawn with it whenever every character it needs is one
//! the document already used. The font's `/ToUnicode` (or, for a simple font
//! without one, its named encoding) says which code draws which character;
//! `/Widths` or the CID `/W` say how far each moves the pen. With those the
//! lines are laid out in the paragraph's box and shown with the SAME font
//! resource, at the same size: the result is the original face exactly,
//! because it is the original face.
//!
//! This holds only for scripts that need no shaping — Latin, Greek,
//! Cyrillic, digits, punctuation. An Arabic subset maps several joining
//! forms to one letter and cannot say which goes where, so Arabic never
//! takes this path: it is shaped by `warraq_text` and embedded as before.
//! One character without a code and the whole paragraph is left to the
//! caller's own font — two faces are never mixed in one paragraph.
//!
//! Everything read from the file is bounded.
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::rc::Rc;

use crate::blocks::{Area, Held};
use crate::face::{face_of, OriginalFace};
use crate::frame::Frame;
use crate::page_text::{PageText, Run, MAX_LOOKED_AT};
use crate::redaction::fonts::Font;
use crate::{PdfDocument, Result};
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Object, ObjectId, StringFormat};
use warraq_text::{typed_lines, Alignment};

/// A `/ToUnicode` stream is read up to this many bytes.
const MAX_TOUNICODE: usize = 4 << 20;
/// Fonts of one page read at most; runs in others have no face.
const MAX_PAGE_FONTS: usize = 512;
/// The gap drawn for a space when the font has no code for one, in ems.
const SPACE_WITHOUT_CODE: f32 = 0.27;

/// Whether `c` belongs to a script drawn letter by letter, with no shaping:
/// Latin, Greek, Cyrillic, digits, punctuation and common symbols.
/// Combining marks are left out — placing them is shaping too.
pub fn needs_no_shaping(c: char) -> bool {
    matches!(c as u32,
        0x20..=0x7E
        | 0xA0..=0xFF
        | 0x100..=0x24F
        | 0x370..=0x3FF
        | 0x400..=0x52F
        | 0x1E00..=0x1EFF
        | 0x2010..=0x2027
        | 0x2030..=0x205E
        | 0x20A0..=0x20BF
        | 0x2100..=0x214F
        | 0x2190..=0x21FF
        | 0x2200..=0x22FF
        | 0x25A0..=0x25FF)
        && c != '\u{AD}'
}

/// One font of a page as new text can use it.
#[derive(Debug, Clone)]
struct Codec {
    /// Bytes a code takes: 1 or 2.
    code_len: usize,
    /// Each character the font can draw: its code and its advance for a
    /// size of 1.
    chars: Rc<HashMap<char, (u32, f32)>>,
    /// The codes that draw a character others draw too: which character, how
    /// many of them the font has before this one, and its advance.
    others: HashMap<u32, (char, usize, f32)>,
}

/// A paragraph's own font, ready to draw new text.
#[derive(Debug, Clone)]
pub struct OwnFont {
    /// The font's name in the resources of the stream that names it: the
    /// page's own content is 0, a form's another.
    pub(crate) resource: Vec<u8>,
    pub(crate) from: usize,
    /// The size the paragraph is set in, in page units.
    pub size: f32,
    code_len: usize,
    chars: Rc<HashMap<char, (u32, f32)>>,
    /// Those the paragraph itself draws by another of the font's codes.
    instead: HashMap<char, (u32, f32)>,
}

impl OwnFont {
    fn code(&self, c: char) -> Option<(u32, f32)> {
        self.instead.get(&c).or_else(|| self.chars.get(&c)).copied()
    }

    /// Whether every character of `text` can be drawn with this font.
    /// White space needs no code: a gap is left for it.
    pub fn covers(&self, text: &str) -> bool {
        text.chars()
            .all(|c| c.is_whitespace() || (needs_no_shaping(c) && self.chars.contains_key(&c)))
    }

    /// The code and the width of a space; none when the font has no code
    /// for one, and a gap is left instead.
    fn space(&self) -> (Option<u32>, f32) {
        match self.code(' ') {
            Some((code, width)) => (Some(code), width),
            None => (None, SPACE_WITHOUT_CODE),
        }
    }

    fn word(&self, word: &str) -> Word {
        let mut bytes = Vec::with_capacity(word.len() * self.code_len);
        let mut width = 0.0;
        for c in word.chars() {
            // `covers` saw every one of them.
            if let Some((code, advance)) = self.code(c) {
                bytes.extend(code_bytes(code, self.code_len));
                width += advance;
            }
        }
        Word { bytes, width }
    }

    /// How wide `text` is on one line, for a size of 1: the widest of its
    /// lines when it has breaks of its own.
    pub(crate) fn width(&self, text: &str) -> f32 {
        let (_, space) = self.space();
        typed_lines(text)
            .into_iter()
            .map(|line| {
                let words: Vec<f32> = line
                    .split_whitespace()
                    .map(|word| self.word(word).width)
                    .collect();
                words.iter().sum::<f32>() + space * words.len().saturating_sub(1) as f32
            })
            .fold(0.0, f32::max)
    }

    /// The lines `text` takes, no wider than `width` for a size of 1: broken
    /// at spaces, and where the text itself starts a new line.
    pub(crate) fn lines(&self, text: &str, width: f32) -> Vec<Line> {
        let (_, space) = self.space();
        let mut out = vec![];
        let mut row = 0;
        for line in typed_lines(text) {
            let mut words: Vec<Word> = line
                .split_whitespace()
                .map(|word| self.word(word))
                .collect();
            let ranges = wrap(&words, space, width);
            let last = ranges.len().saturating_sub(1);
            for (k, range) in ranges.iter().enumerate() {
                let rest = words.split_off(range.len());
                out.push(Line {
                    words: std::mem::replace(&mut words, rest),
                    row: row + k,
                    ends: k == last,
                });
            }
            // A blank line has no words, and keeps its row.
            row += ranges.len().max(1);
        }
        out
    }

    /// The show operators of `lines`, set between `edges` from `baseline`
    /// down, inside a text object whose font and size are set already.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn write(
        &self,
        lines: &[Line],
        (left, right): (f32, f32),
        size: f32,
        baseline: f32,
        leading: f32,
        alignment: Alignment,
    ) -> Vec<Operation> {
        let (space, space_width) = self.space();
        let mut ops = vec![];
        for line in lines {
            let gaps = line.words.len().saturating_sub(1) as f32;
            let natural: f32 = line.words.iter().map(|w| w.width).sum::<f32>() + gaps * space_width;
            let slack = ((right - left) / size - natural).max(0.0);
            // A justified line is stretched at its spaces; the last line, and
            // a line of one word, are not.
            let stretch = if alignment == Alignment::Justify && !line.ends && gaps > 0.0 {
                slack / gaps
            } else {
                0.0
            };
            let x = left
                + size
                    * match alignment {
                        Alignment::End => slack,
                        Alignment::Center => slack / 2.0,
                        Alignment::Start | Alignment::Justify => 0.0,
                    };
            let y = baseline - line.row as f32 * leading;
            ops.push(Operation::new(
                "Tm",
                vec![
                    Object::Integer(1),
                    Object::Integer(0),
                    Object::Integer(0),
                    Object::Integer(1),
                    Object::Real(x),
                    Object::Real(y),
                ],
            ));
            let mut items: Vec<Object> = vec![];
            let mut pending: Vec<u8> = vec![];
            for (i, word) in line.words.iter().enumerate() {
                if i > 0 {
                    // A space is its code when the font has one, and a move of
                    // the pen when it has not — or when the line is stretched.
                    let mut gap = stretch;
                    match space {
                        Some(code) => pending.extend(code_bytes(code, self.code_len)),
                        None => gap += space_width,
                    }
                    if gap > 0.0 {
                        items.push(Object::String(
                            std::mem::take(&mut pending),
                            StringFormat::Hexadecimal,
                        ));
                        items.push(Object::Real(-gap * 1000.0));
                    }
                }
                pending.extend(&word.bytes);
            }
            items.push(Object::String(pending, StringFormat::Hexadecimal));
            ops.push(Operation::new("TJ", vec![Object::Array(items)]));
        }
        ops
    }
}

/// A line of words, the row it stands in, and whether it is the last of what
/// it was broken from.
pub(crate) struct Line {
    words: Vec<Word>,
    pub row: usize,
    pub ends: bool,
}

fn resolve<'a>(doc: &'a lopdf::Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        other => other,
    }
}

/// What `WinAnsiEncoding` draws at 0x80–0x9F, where it differs from Latin 1.
const WINDOWS_1252_HIGH: [(u8, char); 27] = [
    (0x80, '€'),
    (0x82, '‚'),
    (0x83, 'ƒ'),
    (0x84, '„'),
    (0x85, '…'),
    (0x86, '†'),
    (0x87, '‡'),
    (0x88, 'ˆ'),
    (0x89, '‰'),
    (0x8A, 'Š'),
    (0x8B, '‹'),
    (0x8C, 'Œ'),
    (0x8E, 'Ž'),
    (0x91, '‘'),
    (0x92, '’'),
    (0x93, '“'),
    (0x94, '”'),
    (0x95, '•'),
    (0x96, '–'),
    (0x97, '—'),
    (0x98, '˜'),
    (0x99, '™'),
    (0x9A, 'š'),
    (0x9B, '›'),
    (0x9C, 'œ'),
    (0x9E, 'ž'),
    (0x9F, 'Ÿ'),
];

/// The characters a simple font without `/ToUnicode` draws, by code: only
/// what its named encoding leaves in no doubt. `None` when the encoding
/// cannot be trusted (a symbolic font, a TrueType font with none).
fn encoding_chars(doc: &lopdf::Document, font: &Dictionary) -> Option<Vec<(u32, char)>> {
    let subtype = font.get(b"Subtype").and_then(Object::as_name).ok()?;
    let symbolic = font
        .get(b"FontDescriptor")
        .ok()
        .map(|d| resolve(doc, d))
        .and_then(|d| d.as_dict().ok())
        .and_then(|d| d.get(b"Flags").ok())
        .and_then(|f| f.as_i64().ok())
        .is_some_and(|f| f & 4 != 0 && f & 32 == 0);
    if symbolic {
        return None;
    }
    let encoding = font.get(b"Encoding").ok().map(|e| resolve(doc, e));
    let (base, differences): (Option<&[u8]>, Option<&Vec<Object>>) = match encoding {
        Some(Object::Name(n)) => (Some(n.as_slice()), None),
        Some(Object::Dictionary(e)) => (
            e.get(b"BaseEncoding").ok().and_then(|b| b.as_name().ok()),
            e.get(b"Differences")
                .ok()
                .map(|d| resolve(doc, d))
                .and_then(|d| d.as_array().ok()),
        ),
        _ => (None, None),
    };
    // Codes the file renamed are left out: what they draw is told by glyph
    // names, which this does not read.
    let mut renamed = [false; 256];
    if let Some(differences) = differences {
        let mut code = 0usize;
        for item in differences.iter().take(512) {
            match item {
                Object::Integer(c) => code = (*c).clamp(0, 255) as usize,
                Object::Name(_) if code < 256 => {
                    renamed[code] = true;
                    code += 1;
                }
                _ => {}
            }
        }
    }
    let latin1 = match base {
        Some(b"WinAnsiEncoding") => true,
        Some(b"MacRomanEncoding") => false,
        // The standard encoding, which a Type 1 font has when it names
        // none; a TrueType font's own is not known from here.
        Some(b"StandardEncoding") => false,
        None if subtype == b"Type1" || subtype == b"MMType1" => false,
        _ => return None,
    };
    let standard = !matches!(base, Some(b"WinAnsiEncoding") | Some(b"MacRomanEncoding"));
    let mut out = vec![];
    for code in 0x20u32..=0xFF {
        if renamed[code as usize] {
            continue;
        }
        let c = match code {
            // The standard encoding draws curly quotes at these two.
            0x27 | 0x60 if standard => None,
            0x20..=0x7E => char::from_u32(code),
            // Windows' own between the two halves of Latin 1: the dashes
            // and curly quotes a writer types without thinking.
            0x80..=0x9F if latin1 => WINDOWS_1252_HIGH
                .iter()
                .find(|(at, _)| *at as u32 == code)
                .map(|(_, c)| *c),
            // Windows' Latin 1 above the controls is Unicode's.
            0xA1..=0xFF if latin1 && code != 0xAD => char::from_u32(code),
            _ => None,
        };
        if let Some(c) = c {
            out.push((code, c));
        }
    }
    Some(out)
}

impl Codec {
    /// Reads a font dictionary; `None` when new text cannot be set in it
    /// with certainty: a Type 3 font, vertical writing, a CMap of the
    /// file's own, guessed widths, no way to tell what its codes draw.
    fn read(doc: &lopdf::Document, font: &Object) -> Option<Codec> {
        let d = resolve(doc, font).as_dict().ok()?;
        let subtype = d.get(b"Subtype").and_then(Object::as_name).ok()?;
        if subtype == b"Type3" {
            return None;
        }
        let metrics = Font::read(doc, font);
        if metrics.unsure || metrics.vertical {
            return None;
        }
        let code_len = metrics.code_len()?;
        let pairs: Vec<(u32, char)> = match d.get(b"ToUnicode").ok().map(|t| resolve(doc, t)) {
            Some(Object::Stream(s)) => {
                let bytes = if s.dict.get(b"Filter").is_err() {
                    s.content.clone()
                } else {
                    s.decompressed_content_with_limit(MAX_TOUNICODE).ok()?
                };
                if bytes.len() > MAX_TOUNICODE {
                    return None;
                }
                crate::tounicode::parse(&bytes)
                    .into_iter()
                    // One code, one character: a ligature's code is no
                    // use for either of its letters.
                    .filter_map(|(code, text)| {
                        let mut chars = text.chars();
                        match (chars.next(), chars.next()) {
                            (Some(c), None) => Some((code, c)),
                            _ => None,
                        }
                    })
                    .collect()
            }
            _ if code_len == 1 => encoding_chars(doc, d)?,
            _ => return None,
        };
        let mut chars: HashMap<char, (u32, f32)> = HashMap::new();
        let mut known: HashMap<char, usize> = HashMap::new();
        let mut others = HashMap::new();
        for (code, c) in pairs {
            if (code_len == 1 && code > 0xFF) || code > 0xFFFF {
                continue;
            }
            let bytes = code_bytes(code, code_len);
            let advance = match metrics.codes(&bytes).as_slice() {
                [one] => one.advance,
                _ => continue,
            };
            // No advance: the font has no glyph there, whatever the map says.
            if !(advance > 0.0 && advance < 10.0) {
                continue;
            }
            let before = known.entry(c).or_default();
            others.entry(code).or_insert((c, *before, advance));
            *before += 1;
            chars.entry(c).or_insert((code, advance));
        }
        others.retain(|_, (c, ..)| known.get(c).is_some_and(|n| *n > 1));
        Some(Codec {
            code_len,
            chars: Rc::new(chars),
            others,
        })
    }
}

fn code_bytes(code: u32, code_len: usize) -> Vec<u8> {
    if code_len == 1 {
        vec![code as u8]
    } else {
        vec![(code >> 8) as u8, code as u8]
    }
}

/// Which font a run is set in: an object of the file, or a name a stream's
/// resources define in place.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum FontKey {
    Object(ObjectId),
    Named(usize, Rc<[u8]>),
}

/// A page's text-showing operators and its fonts, read once: what each
/// paragraph of the page asks about is answered from here.
pub struct PageFonts<'a> {
    pdf: &'a PdfDocument,
    page: PageText,
    frame: Frame,
    /// The fonts the page itself names.
    fonts: Option<&'a Dictionary>,
    faces: HashMap<FontKey, Option<OriginalFace>>,
    codecs: HashMap<FontKey, Option<Codec>>,
}

/// What each kind of `keys` weighs in all, and the first of the heaviest: a
/// paragraph is nearly always one font.
fn heaviest<K: Eq + Hash>(keys: impl Iterator<Item = (K, usize)>) -> Option<K> {
    let mut counts: HashMap<K, (usize, usize)> = HashMap::new();
    for (n, (key, weight)) in keys.enumerate() {
        counts.entry(key).or_insert((0, n)).0 += weight;
    }
    counts
        .into_iter()
        .max_by_key(|(_, (weight, first))| (*weight, Reverse(*first)))
        .map(|(key, _)| key)
}

impl<'a> PageFonts<'a> {
    pub fn read(pdf: &'a PdfDocument, page_index: usize) -> Result<Self> {
        let fonts = pdf
            .page_resources(pdf.page_id(page_index)?)
            .and_then(|r| r.get(b"Font").ok())
            .map(|f| resolve(&pdf.doc, f))
            .and_then(|f| f.as_dict().ok());
        Ok(Self {
            pdf,
            page: PageText::read(pdf, page_index)?,
            frame: pdf.display_frame(page_index)?,
            fonts,
            faces: HashMap::new(),
            codecs: HashMap::new(),
        })
    }

    /// The runs of a paragraph.
    fn runs_of(&self, held: &Held) -> Vec<&Run> {
        (self.page.looked_at(&self.pdf.doc, &self.frame, held))
            .into_iter()
            .map(|k| &self.page.runs[k])
            .collect()
    }

    /// The runs that start in a box of the page as shown, blocks' too.
    fn runs_in(&self, area: Area) -> Vec<&Run> {
        (self.page.starting_in(&self.frame, area, MAX_LOOKED_AT))
            .into_iter()
            .map(|k| &self.page.runs[k])
            .collect()
    }

    fn font_object(&self, run: &Run) -> Option<&Object> {
        self.page
            .find(&self.pdf.doc, run.ink.font_from, b"Font", &run.ink.font)
    }

    fn key(&self, run: &Run) -> FontKey {
        match self.font_object(run) {
            Some(Object::Reference(id)) => FontKey::Object(*id),
            _ => FontKey::Named(run.ink.font_from, run.ink.font.clone()),
        }
    }

    /// The strings a run shows.
    fn strings(&self, run: &Run) -> Vec<Vec<u8>> {
        let Some(op) = Content::decode(self.page.bytes(run.at))
            .ok()
            .and_then(|c| c.operations.into_iter().next())
        else {
            return vec![];
        };
        let mut out = vec![];
        for operand in op.operands {
            match operand {
                Object::String(bytes, _) => out.push(bytes),
                Object::Array(items) => out.extend(items.into_iter().filter_map(|item| {
                    if let Object::String(bytes, _) = item {
                        Some(bytes)
                    } else {
                        None
                    }
                })),
                _ => {}
            }
        }
        out
    }

    /// How many bytes of text a run shows: what it weighs in a line.
    fn shown(&self, run: &Run) -> usize {
        self.strings(run).iter().map(Vec::len).sum::<usize>().max(1)
    }

    /// Whether what a paragraph's text says is not what is seen: its every
    /// run is invisible, the text layer a scan carries over its picture.
    pub fn hidden(&self, held: &Held) -> bool {
        let runs = self.runs_of(held);
        !runs.is_empty() && runs.iter().all(|run| run.ink.hidden())
    }

    /// Whether a picture is drawn where all of a paragraph's runs start,
    /// after them. Some scanners put the words they read there: whether they
    /// are seen, only the drawn page tells.
    pub fn under_a_picture(&self, held: &Held) -> bool {
        let runs = self.page.looked_at(&self.pdf.doc, &self.frame, held);
        self.page.under_a_picture(&runs)
    }

    /// The face a paragraph is set in, as the file names it: that of the
    /// font most of its runs use.
    pub fn face_of(&mut self, held: &Held) -> Option<OriginalFace> {
        let runs: Vec<Run> = self.runs_of(held).into_iter().cloned().collect();
        let key = heaviest(runs.iter().map(|run| (self.key(run), 1)))?;
        let run = runs.iter().find(|run| self.key(run) == key)?;
        self.face(key, run)
    }

    /// The font most of the text of the line in a box of the page as shown
    /// is set in. By the bytes shown, not the runs: a list's bullet is a run
    /// of its own in the plain face, and a bold line after it was said to be
    /// plain.
    fn line_font(&self, area: Area) -> Option<(FontKey, Vec<Run>)> {
        let runs: Vec<Run> = self.runs_in(area).into_iter().cloned().collect();
        let key = heaviest(runs.iter().map(|run| (self.key(run), self.shown(run))))?;
        let runs = runs
            .into_iter()
            .filter(|run| self.key(run) == key)
            .collect();
        Some((key, runs))
    }

    /// The face most of the text of the line in a box is set in, as the file
    /// names it (`export.lines`).
    pub fn line_face_in(&mut self, area: Area) -> Option<OriginalFace> {
        let (key, runs) = self.line_font(area)?;
        self.face(key, runs.first()?)
    }

    fn face(&mut self, key: FontKey, run: &Run) -> Option<OriginalFace> {
        if let Some(face) = self.faces.get(&key) {
            return face.clone();
        }
        if self.faces.len() >= MAX_PAGE_FONTS {
            return None;
        }
        let face = self.font_object(run).and_then(|f| {
            let font = resolve(&self.pdf.doc, f).as_dict().ok()?;
            face_of(&self.pdf.doc, font)
        });
        self.faces.insert(key, face.clone());
        face
    }

    /// The face of the page's font whose `/BaseFont` is `base` (a subset's
    /// tag aside); from the name alone when the page itself has no such font,
    /// as for one only a form it draws uses.
    pub fn face_called(&self, base: &str) -> Option<OriginalFace> {
        let bare = |name: &str| match name.split_once('+') {
            Some((tag, rest)) if tag.len() == 6 => rest.to_string(),
            _ => name.to_string(),
        };
        self.fonts
            .iter()
            .flat_map(|fonts| fonts.iter())
            .take(MAX_PAGE_FONTS)
            .filter_map(|(_, f)| resolve(&self.pdf.doc, f).as_dict().ok())
            .find(|f| {
                f.get(b"BaseFont")
                    .ok()
                    .and_then(|b| resolve(&self.pdf.doc, b).as_name().ok())
                    .is_some_and(|b| bare(&String::from_utf8_lossy(b)) == base)
            })
            .and_then(|f| face_of(&self.pdf.doc, f))
            .or_else(|| crate::face::face_of_name(base))
    }

    /// The size most of the text of the line in a box is set at, among the
    /// runs of the font most of it uses: what a line of mixed sizes is
    /// mostly set in.
    pub fn line_size_in(&self, area: Area) -> Option<f32> {
        let (_, runs) = self.line_font(area)?;
        let mut counts: Vec<(f32, usize)> = vec![];
        for run in &runs {
            if !(run.size.is_finite() && run.size > 0.5 && run.size < 2000.0) {
                continue;
            }
            let weight = self.shown(run);
            match counts
                .iter_mut()
                .find(|(size, _)| (*size - run.size).abs() < 0.05)
            {
                Some((_, n)) => *n += weight,
                None => counts.push((run.size, weight)),
            }
        }
        let most = counts.iter().map(|(_, n)| *n).max()?;
        counts
            .iter()
            .find(|(_, n)| *n == most)
            .map(|(size, _)| *size)
    }

    /// A paragraph's font, when new text can be set in it. Where several
    /// codes draw one character, the one the paragraph's own text used is
    /// taken.
    pub fn own_font(&mut self, held: &Held) -> Option<OwnFont> {
        let all: Vec<Run> = self.runs_of(held).into_iter().cloned().collect();
        let key = heaviest(all.iter().map(|run| (self.key(run), 1)))?;
        let runs: Vec<Run> = all.into_iter().filter(|run| self.key(run) == key).collect();
        // The first line is the highest; its first run gives the size.
        let first = runs.iter().min_by(|a, b| {
            let top = |run: &Run| self.frame.shown(run.x, run.y).1;
            top(a).total_cmp(&top(b))
        })?;
        let object = self.font_object(first)?.clone();
        if !self.codecs.contains_key(&key) {
            if self.codecs.len() >= MAX_PAGE_FONTS {
                return None;
            }
            let codec = Codec::read(&self.pdf.doc, &object);
            self.codecs.insert(key.clone(), codec);
        }
        let codec = self.codecs.get(&key)?.as_ref()?;
        if !(first.size.is_finite() && first.size > 0.5 && first.size < 2000.0) {
            return None;
        }
        // Of the codes its own text uses for a character, the font's first.
        let mut used: HashMap<char, (usize, u32, f32)> = HashMap::new();
        if !codec.others.is_empty() {
            for code in self.codes_used(&runs, codec.code_len) {
                let Some((c, before, advance)) = codec.others.get(&code) else {
                    continue;
                };
                let entry = used.entry(*c).or_insert((*before, code, *advance));
                if *before < entry.0 {
                    *entry = (*before, code, *advance);
                }
            }
        }
        let instead = (used.into_iter())
            .map(|(c, (_, code, advance))| (c, (code, advance)))
            .collect();
        Some(OwnFont {
            resource: first.ink.font.to_vec(),
            from: first.ink.font_from,
            size: first.size,
            code_len: codec.code_len,
            chars: codec.chars.clone(),
            instead,
        })
    }

    /// The codes the given runs show.
    fn codes_used(&self, runs: &[Run], code_len: usize) -> HashSet<u32> {
        let mut used = HashSet::new();
        for run in runs {
            for bytes in self.strings(run) {
                for chunk in bytes.chunks_exact(code_len) {
                    used.insert(chunk.iter().fold(0u32, |a, b| (a << 8) | *b as u32));
                }
            }
        }
        used
    }
}

/// A word of a line: its codes and its width for a size of 1.
struct Word {
    bytes: Vec<u8>,
    width: f32,
}

/// Lines of words no wider than `width` (for a size of 1), broken at spaces.
fn wrap(words: &[Word], space: f32, width: f32) -> Vec<std::ops::Range<usize>> {
    let mut lines = vec![];
    let mut start = 0;
    let mut used = 0.0f32;
    for (i, word) in words.iter().enumerate() {
        if i > start && used + space + word.width > width {
            lines.push(start..i);
            start = i;
            used = word.width;
        } else {
            used += if i > start { space } else { 0.0 } + word.width;
        }
    }
    if start < words.len() {
        lines.push(start..words.len());
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_scripts_that_need_no_shaping_pass() {
        for c in "Az09 .,;:!?-–—’“”€£éßÿŁΩωЖя".chars() {
            assert!(needs_no_shaping(c), "{c:?}");
        }
        for c in "عربيאहค\u{301}\u{200F}\u{202E}\u{AD}\n".chars() {
            assert!(!needs_no_shaping(c), "{c:?}");
        }
    }

    #[test]
    fn words_wrap_at_the_width_and_a_long_word_stands_alone() {
        let word = |w: f32| Word {
            bytes: vec![],
            width: w,
        };
        let words = [word(3.0), word(3.0), word(9.0), word(1.0), word(1.0)];
        assert_eq!(wrap(&words, 1.0, 7.0), vec![0..2, 2..3, 3..5]);
        assert_eq!(wrap(&[], 1.0, 7.0), Vec::<std::ops::Range<usize>>::new());
    }
}
