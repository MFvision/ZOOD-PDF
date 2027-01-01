//! The fonts a page's text is set in, and new words drawn in them by their
//! own character codes — nothing embedded, nothing substituted.
//!
//! A PDF carries a subset of each font: only the glyphs its text uses. New
//! text can still be drawn with it whenever every character it needs is one
//! the document already used. The font's `/ToUnicode` (or, for a simple font
//! without one, its named encoding) says which code draws which character;
//! `/Widths` or the CID `/W` say how far each moves the pen. With those the
//! words are measured and shown with the SAME font resource, at the same
//! size: the result is the original face exactly, because it is the original
//! face.
//!
//! This holds only for scripts that need no shaping — Latin, Greek,
//! Cyrillic, digits, punctuation. An Arabic subset maps several joining
//! forms to one letter and cannot say which goes where, so Arabic never
//! takes this path: it is shaped by `warraq_text` and embedded as before.
//! Which of a text's fonts a word takes, and what becomes of one that none of
//! them can draw, is `word_looks`'.
//!
//! Everything read from the file is bounded.
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::rc::Rc;

use crate::blocks::{Area, Held};
use crate::face::{drawn_name, face_of, OriginalFace};
use crate::frame::Frame;
use crate::page_text::{PageText, Run, MAX_LOOKED_AT};
use crate::redaction::fonts::Font;
use crate::thick::Measured;
use crate::{PdfDocument, Result};
use lopdf::content::Content;
use lopdf::{Dictionary, Object, ObjectId};

/// A `/ToUnicode` stream is read up to this many bytes.
const MAX_TOUNICODE: usize = 4 << 20;
/// Fonts of one page read at most; runs in others have no face.
const MAX_PAGE_FONTS: usize = 512;
/// The weight of letters a browser made bold.
pub const MADE_BOLD: u16 = 700;
/// Signs that are narrow in every face but a typewriter's.
const NARROW: &str = " .,:;'!|-()iIjl";
/// The gap drawn for a space when the font has no code for one, in ems.
const SPACE_WITHOUT_CODE: f32 = 0.27;

/// Whether `c` belongs to a script drawn letter by letter, with no shaping:
/// Latin, Greek, Cyrillic, digits, punctuation and common symbols, those of
/// a symbol font that Unicode has no place for among them: a list's bullet.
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
        | 0x25A0..=0x25FF
        | 0xE000..=0xF8FF)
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

/// A font of a text, ready to draw new words of it.
#[derive(Debug, Clone)]
pub struct OwnFont {
    /// The font's name in the resources of the stream that names it: the
    /// page's own content is 0, a form's another.
    pub(crate) resource: Vec<u8>,
    pub(crate) from: usize,
    code_len: usize,
    chars: Rc<HashMap<char, (u32, f32)>>,
    /// Those the text itself draws by another of the font's codes.
    instead: HashMap<char, (u32, f32)>,
}

impl OwnFont {
    /// A character's code and its advance. A space of any other kind is the
    /// font's plain one where it has none of that kind.
    fn known(&self, c: char) -> Option<(u32, f32)> {
        let known = |c: char| self.instead.get(&c).or_else(|| self.chars.get(&c)).copied();
        known(c).or_else(|| known(' ').filter(|_| c.is_whitespace()))
    }

    /// The bytes that draw a character, where the font has a code for it.
    pub(crate) fn code(&self, c: char) -> Option<Vec<u8>> {
        let (code, _) = self.known(c)?;
        Some(code_bytes(code, self.code_len))
    }

    /// What is left for a character there is no code for, in the size of the
    /// letters: a space's room, and nothing for a letter (`covers`).
    pub(crate) fn gap(c: char) -> f32 {
        if c.is_whitespace() {
            SPACE_WITHOUT_CODE
        } else {
            0.0
        }
    }

    /// Whether every character of `text` can be drawn with this font.
    /// White space needs no code: a gap is left for it.
    pub fn covers(&self, text: &str) -> bool {
        text.chars()
            .all(|c| c.is_whitespace() || (needs_no_shaping(c) && self.chars.contains_key(&c)))
    }

    /// Whether it is a typewriter's: an `i` and a comma take the room of any
    /// other letter.
    pub(crate) fn even(&self) -> bool {
        let of = |narrow: bool| {
            let those = move |(c, _): &(&char, &(u32, f32))| {
                NARROW.contains(**c) == narrow && (narrow || c.is_ascii_alphanumeric())
            };
            self.chars
                .iter()
                .filter(those)
                .map(|(_, (_, width))| *width)
        };
        let Some(one) = of(false).next().filter(|_| of(true).next().is_some()) else {
            return false;
        };
        of(true).chain(of(false)).all(|w| (w - one).abs() < 0.002)
    }

    /// How wide `text` is on one line, for a size of 1.
    pub(crate) fn width(&self, text: &str) -> f32 {
        text.chars()
            .map(|c| {
                self.known(c)
                    .map_or_else(|| OwnFont::gap(c), |(_, width)| width)
            })
            .sum()
    }
}

fn resolve<'a>(doc: &'a lopdf::Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        other => other,
    }
}

/// What `WinAnsiEncoding` draws at 0x80–0x9F, where it differs from Latin 1.
pub(crate) const WINDOWS_1252_HIGH: [(u8, char); 27] = [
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

/// The characters a font of the file can draw, by what it says of itself;
/// `None` when it does not say.
pub(crate) fn letters_of(doc: &lopdf::Document, font: &Object) -> Option<HashSet<char>> {
    Some(Codec::read(doc, font)?.chars.keys().copied().collect())
}

/// A font's name without the tag of a subset.
fn bare(name: &str) -> &str {
    match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 => rest,
        _ => name,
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
pub(crate) enum FontKey {
    Object(ObjectId),
    Named(usize, Rc<[u8]>),
}

/// A page's text-showing operators and its fonts, read once: what each
/// paragraph of the page asks about is answered from here.
pub struct PageFonts<'a> {
    pub(crate) pdf: &'a PdfDocument,
    pub(crate) page: PageText,
    frame: Frame,
    /// The fonts the page itself names.
    fonts: Option<&'a Dictionary>,
    faces: HashMap<FontKey, Option<OriginalFace>>,
    codecs: HashMap<FontKey, Option<Codec>>,
    /// What the fonts are called that the page names and the file holds.
    embedded: OnceCell<HashSet<&'a [u8]>>,
    /// How thick their letters are.
    measured: Measured,
}

/// What each kind of `keys` weighs in all, and the first of the heaviest: a
/// paragraph is nearly always one font.
pub(crate) fn heaviest<K: Eq + Hash>(keys: impl Iterator<Item = (K, usize)>) -> Option<K> {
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
            embedded: OnceCell::new(),
            measured: Measured::default(),
        })
    }

    /// The runs of a paragraph, by their numbers on the page.
    pub(crate) fn runs_of(&self, held: &Held) -> Vec<usize> {
        self.page.looked_at(&self.pdf.doc, &self.frame, held)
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

    pub(crate) fn key(&self, run: &Run) -> FontKey {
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
    /// run is unseen, as in the text layer a scan carries over its picture, or
    /// what is seen in their place is not theirs alone.
    pub fn hidden(&self, held: &Held) -> bool {
        let runs = self.runs_of(held);
        let its = self.page.shapes_of(&runs);
        let shape = |k: &usize| self.page.runs[*k].shape;
        let unseen = |k: &usize| shape(k).is_none() && self.page.hidden(&self.page.runs[*k].ink);
        runs.iter().filter_map(shape).any(|of| !its.contains(&of))
            || (!runs.is_empty() && runs.iter().all(unseen))
    }

    /// Whether all that is unseen of a paragraph is drawn as shapes of its
    /// own, which go where its words go (`word_shapes`).
    pub fn in_shapes(&self, held: &Held) -> bool {
        let runs = self.runs_of(held);
        let its = self.page.shapes_of(&runs);
        let seen = |k: &usize| {
            let run = &self.page.runs[*k];
            match run.shape {
                Some(shape) => its.contains(&shape),
                None => !self.page.hidden(&run.ink),
            }
        };
        !its.is_empty() && runs.iter().all(seen)
    }

    /// Whether only the drawn page tells what colour some of a paragraph's
    /// words are.
    pub fn colourless(&self, held: &Held) -> bool {
        let runs = self.runs_of(held);
        let of = |k: &usize| self.page.colourless(&self.page.runs[*k]);
        runs.iter().any(of)
    }

    /// Whether a picture is drawn where all of a paragraph's runs start,
    /// after them. Some scanners put the words they read there: whether they
    /// are seen, only the drawn page tells.
    pub fn under_a_picture(&self, held: &Held) -> bool {
        self.page.under_a_picture(&self.runs_of(held))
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

    /// The face of the font a run is set in, as the file names it.
    pub(crate) fn face(&mut self, key: FontKey, run: &Run) -> Option<OriginalFace> {
        if let Some(face) = self.faces.get(&key) {
            return face.clone();
        }
        if self.faces.len() >= MAX_PAGE_FONTS {
            return None;
        }
        let face = self.font_object(run).and_then(|f| {
            let font = resolve(&self.pdf.doc, f).as_dict().ok()?;
            let mut face = face_of(&self.pdf.doc, font)?;
            if drawn_name(&self.pdf.doc, font).is_some_and(|name| self.drawn_bold(font, name)) {
                face.weight = face.weight.max(MADE_BOLD);
            }
            Some(face)
        });
        self.faces.insert(key, face.clone());
        face
    }

    /// Whether the page has a font of this very name, tag and all, whose
    /// letters are in the file. A browser that draws letters of it itself
    /// beside that one does so for one reason: the family has no bold, and it
    /// made one. It says nowhere that it did (row L80). A font drawn by the
    /// page itself is no such font, though it may have the name there too, as
    /// one of matplotlib does: it was then found beside itself (row L165).
    fn holds(&self, name: &[u8]) -> bool {
        let tagged = name.get(6) == Some(&b'+');
        let names = || {
            (self.fonts.iter().flat_map(|fonts| fonts.iter()))
                .take(MAX_PAGE_FONTS)
                .filter_map(|(_, f)| resolve(&self.pdf.doc, f).as_dict().ok())
                .filter(|f| !is_drawn(f))
                .filter_map(|f| f.get(b"BaseFont").ok()?.as_name().ok())
                .collect()
        };
        tagged && self.embedded.get_or_init(names).contains(name)
    }

    /// Whether the letters the page draws itself of the font called `base`
    /// are bold that the file calls plain (`drawn_bold`). `object` is the font
    /// they are in: LibreOffice draws every weight in a font of its own and
    /// calls them all by one name, and light words on a page made its bold
    /// ones plain (row L167). Where it is not known, all the fonts of that
    /// name have to be.
    pub fn made_bold(&self, base: &str, object: Option<(u32, u16)>) -> bool {
        let of_base = |font: &Dictionary| {
            let name = drawn_name(&self.pdf.doc, font)?;
            (bare(&String::from_utf8_lossy(name)) == base).then(|| self.drawn_bold(font, name))
        };
        let this = object.and_then(|id| self.pdf.doc.get_dictionary(id).ok());
        if let Some(bold) = this.and_then(of_base) {
            return bold;
        }
        let fonts = self.fonts.iter().flat_map(|fonts| fonts.iter());
        let mut all = fonts
            .take(MAX_PAGE_FONTS)
            .filter_map(|(_, f)| resolve(&self.pdf.doc, f).as_dict().ok())
            .filter_map(of_base)
            .peekable();
        all.peek().is_some() && all.all(|bold| bold)
    }

    /// Whether the letters the page draws itself of `font`, called `name`, are
    /// bold though the file does not say so: a browser made them so (`holds`),
    /// or nothing at all says how bold they are and they are as thick as bold
    /// ones, as LibreOffice writes them (`thick`). One that gives the name of
    /// its own face where other fonts do is what that name says.
    fn drawn_bold(&self, font: &Dictionary, name: &[u8]) -> bool {
        let doc = &self.pdf.doc;
        let says = || {
            let descriptor = resolve(doc, font.get(b"FontDescriptor").ok()?);
            descriptor.as_dict().ok()?.get(b"FontWeight").ok()
        };
        if self.holds(name) || says().is_some() {
            return self.holds(name);
        }
        if font.has(b"BaseFont") {
            return false;
        }
        let called = |name: &[u8]| bare(&String::from_utf8_lossy(name)).to_owned();
        let own = called(name);
        let plain = (self.fonts.iter().flat_map(|fonts| fonts.iter()))
            .take(MAX_PAGE_FONTS)
            .filter_map(|(_, f)| resolve(doc, f).as_dict().ok())
            .filter(|f| !is_drawn(f))
            .find(|f| {
                let base = f.get(b"BaseFont").and_then(Object::as_name);
                base.is_ok_and(|base| called(base) == own)
            });
        self.measured.drawn_bold(doc, font, plain)
    }

    /// The name of the font whose letters the page draws itself in this run,
    /// and how bold it says they are. One family takes many such fonts, each
    /// with some of its letters, and a word goes from one to the other.
    pub(crate) fn drawn_font(&self, run: &Run) -> Option<(&[u8], Option<i64>)> {
        let font = resolve(&self.pdf.doc, self.font_object(run)?);
        let font = font.as_dict().ok()?;
        let name = drawn_name(&self.pdf.doc, font)?;
        let descriptor = resolve(&self.pdf.doc, font.get(b"FontDescriptor").ok()?);
        let weight = descriptor.as_dict().ok()?.get(b"FontWeight");
        Some((name, weight.and_then(Object::as_i64).ok()))
    }

    /// The face of the page's font whose `/BaseFont` is `base` (a subset's
    /// tag aside); from the name alone when the page itself has no such font,
    /// as for one only a form it draws uses.
    pub fn face_called(&self, base: &str) -> Option<OriginalFace> {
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

    /// The font `key` that these runs of one text are set in, when new words
    /// can be. Where several codes draw one character, the one the text
    /// itself used is taken.
    pub(crate) fn own_font(&mut self, key: &FontKey, runs: &[usize]) -> Option<OwnFont> {
        let first = self.page.runs.get(*runs.first()?)?;
        let (resource, from) = (first.ink.font.to_vec(), first.ink.font_from);
        if !self.codecs.contains_key(key) {
            if self.codecs.len() >= MAX_PAGE_FONTS {
                return None;
            }
            let object = self.font_object(first)?.clone();
            let codec = Codec::read(&self.pdf.doc, &object);
            self.codecs.insert(key.clone(), codec);
        }
        let codec = self.codecs.get(key)?.as_ref()?;
        // Of the codes its own text uses for a character, the font's first.
        let mut used: HashMap<char, (usize, u32, f32)> = HashMap::new();
        if !codec.others.is_empty() {
            for code in self.codes_used(runs, codec.code_len) {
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
            resource,
            from,
            code_len: codec.code_len,
            chars: codec.chars.clone(),
            instead,
        })
    }

    /// The codes the given runs show.
    fn codes_used(&self, runs: &[usize], code_len: usize) -> HashSet<u32> {
        let mut used = HashSet::new();
        for run in runs.iter().filter_map(|k| self.page.runs.get(*k)) {
            for bytes in self.strings(run) {
                for chunk in bytes.chunks_exact(code_len) {
                    used.insert(chunk.iter().fold(0u32, |a, b| (a << 8) | *b as u32));
                }
            }
        }
        used
    }
}

/// Whether the letters of a font are drawn by the page itself (Type 3).
fn is_drawn(font: &Dictionary) -> bool {
    (font.get(b"Subtype").and_then(Object::as_name)).is_ok_and(|kind| kind == b"Type3")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_scripts_that_need_no_shaping_pass() {
        for c in "Az09 .,;:!?-–—’“”€£éßÿŁΩωЖя\u{F0B7}".chars() {
            assert!(needs_no_shaping(c), "{c:?}");
        }
        for c in "عربيאहค\u{301}\u{200F}\u{202E}\u{AD}\n".chars() {
            assert!(!needs_no_shaping(c), "{c:?}");
        }
    }
}
