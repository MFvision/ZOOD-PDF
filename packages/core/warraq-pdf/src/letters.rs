//! Letters drawn with several glyphs, moved glyphs or a ligature, each given
//! one glyph of its own in the embedded font.
//!
//! What every reader does with right-to-left text, ZOOD's own aside, is take
//! the characters as they stand on the page and turn the run around. That
//! goes wrong for a glyph that says two letters: "لا" (one glyph in nearly
//! every Arabic font) came out as "ال", so "السلام" was found in Chrome and
//! in Poppler only as "السالم", and Cairo's joined "شر" as "رش". `/ActualText`
//! does not help: they turn its letters round as well. A glyph moved off the
//! line (a dot, a haraka, a joined letter) or pulled under its neighbour
//! broke the word in two.
//!
//! So a letter that is not one plain glyph is made one: a new glyph in the
//! subset, built of the font's own, carries the whole drawing and stands on
//! the line. A glyph of several characters is followed by blank glyphs, one
//! for each character left, so that every character has its own place in the
//! order a reader expects. The letters among them share the width between
//! them (Poppler takes two of a letter in one place for a letter drawn twice
//! to look bold, and drops one: "للأسف" lost a lam); a haraka has none. No
//! drawing changes: the same outlines land in the same places. The glyphs of
//! one letter are shown as one string, so that whatever cuts one of them out
//! cuts them all (redaction/walk.rs).
use std::collections::HashMap;
use std::ops::Range;

use warraq_text::{clusters, ShapedGlyph};

/// Glyphs the embedded font may hold: ids are 16 bits, and the last is kept.
const MAX_GLYPHS: usize = 65_534;
/// Glyphs one letter is built of. More is no letter; it is left as it is.
const MAX_PARTS: usize = 64;
/// Characters one letter says.
const MAX_CHARS: usize = 32;
/// A letter pulled further than this under its neighbour (thousandths of an
/// em) is given its own advance: readers break a word where letters overlap.
const MOST_PULLED: f32 = 50.0;
/// The least width a letter that says something is given (thousandths of an
/// em). One with none, or that steps the pen back, stands where its
/// neighbour does, and readers put the two in either order: Amiri's rāʾ
/// under a kāf made "يتركّز" read "يرتكّز". More than a tenth, because MuPDF
/// takes the same letter twice within that for bold, and drops one ("ججه").
const LEAST_WIDE: f32 = 105.0;
/// The furthest a letter's start is moved out over its neighbour for that.
const MOST_LEAD: f32 = 155.0;

/// One letter as it is drawn: the glyphs and where they stand from the
/// letter's start, how far it moves the pen (font units), and its text.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Letter {
    parts: Vec<(u16, i16, i16)>,
    advance: u16,
    /// How far before the pen it starts, its drawing moved on by as much.
    lead: u16,
    text: String,
}

impl Letter {
    pub(crate) fn lead(&self) -> u16 {
        self.lead
    }
}

fn says_only_marks(g: &ShapedGlyph) -> bool {
    g.text
        .chars()
        .all(warraq_text::normalize::is_mark_or_control)
}

/// A line's clusters gathered into letters: laid out right to left, a mark's
/// cluster comes before its letter's.
pub(crate) fn letters_of(glyphs: &[ShapedGlyph]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    // Where the marks waiting for their letter start, and the last one's
    // place in the text.
    let mut waiting: Option<(usize, usize)> = None;
    for cluster in clusters(glyphs) {
        let g = &glyphs[cluster.start];
        let only_marks = glyphs[cluster.clone()].iter().all(says_only_marks);
        if let Some((_, last)) = waiting {
            if g.offset >= last {
                // Not a letter these marks belong to: they stand alone.
                let (start, _) = waiting.take().unwrap_or_default();
                out.push(start..cluster.start);
            }
        }
        if only_marks {
            let start = waiting.map_or(cluster.start, |(start, _)| start);
            waiting = Some((start, g.offset));
        } else {
            let start = waiting.take().map_or(cluster.start, |(start, _)| start);
            out.push(start..cluster.end);
        }
    }
    if let Some((start, _)) = waiting {
        out.push(start..glyphs.len());
    }
    out
}

/// What a letter's glyphs say, as it was typed.
pub(crate) fn typed(letter: &[ShapedGlyph]) -> String {
    let mut typed: Vec<&ShapedGlyph> = letter.iter().collect();
    typed.sort_by_key(|g| g.offset);
    typed.iter().map(|g| g.text.as_str()).collect()
}

fn is_right_to_left(text: &str) -> bool {
    text.chars().any(warraq_text::is_rtl_char)
}

/// The letter these glyphs draw, when they need a glyph of their own to be
/// read; `plain` says that a glyph alone reads as its own text.
pub(crate) fn needs_own_glyph(
    letter: &[ShapedGlyph],
    units_per_em: f32,
    own_advance: impl Fn(u16) -> f32,
    plain: impl Fn(&ShapedGlyph) -> bool,
) -> Option<Letter> {
    let text = typed(letter);
    let chars = text.chars().count();
    if !is_right_to_left(&text) || letter.len() > MAX_PARTS || chars > MAX_CHARS {
        return None;
    }
    if let [g] = letter {
        let pulled = own_advance(g.gid) - g.x_advance;
        if chars == 1
            && g.x_offset == 0.0
            && g.y_offset == 0.0
            && pulled.abs() <= MOST_PULLED
            && (g.x_advance >= LEAST_WIDE || says_only_marks(g))
            && plain(g)
        {
            return None;
        }
    }
    let units = |v: f32| (v * units_per_em / 1000.0).round();
    let whole = |v: f32| -> Option<i16> {
        let v = units(v);
        (v.abs() < 32_000.0).then_some(v as i16)
    };
    let moved: f32 = letter.iter().map(|g| g.x_advance).sum();
    let lead = match LEAST_WIDE - moved {
        lead if lead > 0.0 && lead <= MOST_LEAD && !letter.iter().all(says_only_marks) => lead,
        _ => 0.0,
    };
    let mut pen = lead;
    let mut parts = Vec::with_capacity(letter.len());
    for g in letter {
        parts.push((g.gid, whole(pen + g.x_offset)?, whole(g.y_offset)?));
        pen += g.x_advance;
    }
    // One that steps further back than that stands still, and the step is
    // made up where it is shown.
    let advance = units(pen).max(0.0);
    if advance >= 65_000.0 {
        return None;
    }
    Some(Letter {
        parts,
        advance: advance as u16,
        lead: units(lead) as u16,
        text,
    })
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?))
}

fn i16_at(data: &[u8], at: usize) -> Option<i16> {
    u16_at(data, at).map(|v| v as i16)
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

/// The embedded font with glyphs added to it.
pub(crate) struct Added {
    pub data: Vec<u8>,
    /// Each letter's glyphs, left to right: its drawing, then a blank for
    /// each character it has left.
    pub cids: HashMap<Letter, Vec<u16>>,
    /// The text of each new glyph.
    pub texts: Vec<(u16, String)>,
    /// Every glyph's advance, in font units.
    pub advances: Vec<u16>,
}

/// Adds a glyph for each of `letters` to `font`, a TrueType subset; `gid` is
/// a glyph's id in it. `None` when the font is not laid out as TrueType is.
pub(crate) fn add_letters(
    font: &[u8],
    letters: &[Letter],
    gid: impl Fn(u16) -> Option<u16>,
) -> Option<Added> {
    let count = usize::from(u16_at(font, 4)?);
    let mut tables: Vec<([u8; 4], Vec<u8>)> = Vec::with_capacity(count);
    for i in 0..count {
        let record = font.get(12 + i * 16..28 + i * 16)?;
        let start = u32_at(record, 8)? as usize;
        let len = u32_at(record, 12)? as usize;
        tables.push((
            record[..4].try_into().ok()?,
            font.get(start..start.checked_add(len)?)?.to_vec(),
        ));
    }
    let table = |tag: &[u8; 4]| tables.iter().find(|(t, _)| t == tag).map(|(_, d)| d);
    let (head, hhea, maxp) = (table(b"head")?, table(b"hhea")?, table(b"maxp")?);
    let (hmtx, loca) = (table(b"hmtx")?, table(b"loca")?);
    let mut glyf = table(b"glyf")?.clone();
    let glyphs = usize::from(u16_at(maxp, 4)?);
    let long_loca = i16_at(head, 50)? != 0;
    let mut offsets: Vec<u32> = (0..=glyphs)
        .map(|i| {
            if long_loca {
                u32_at(loca, i * 4)
            } else {
                u16_at(loca, i * 2).map(|v| u32::from(v) * 2)
            }
        })
        .collect::<Option<_>>()?;
    let long_metrics = usize::from(u16_at(hhea, 34)?);
    let mut metrics: Vec<(u16, i16)> = (0..glyphs)
        .map(|i| {
            if i < long_metrics {
                Some((u16_at(hmtx, i * 4)?, i16_at(hmtx, i * 4 + 2)?))
            } else {
                let last = u16_at(hmtx, long_metrics.checked_sub(1)? * 4)?;
                let at = long_metrics * 4 + (i - long_metrics) * 2;
                Some((last, i16_at(hmtx, at)?))
            }
        })
        .collect::<Option<_>>()?;
    // A glyph's box, `None` when it draws nothing.
    let boxes: Vec<Option<[i16; 4]>> = (0..glyphs)
        .map(|i| {
            let at = offsets[i] as usize;
            if offsets[i + 1] <= offsets[i] {
                return None;
            }
            Some([
                i16_at(&glyf, at + 2)?,
                i16_at(&glyf, at + 4)?,
                i16_at(&glyf, at + 6)?,
                i16_at(&glyf, at + 8)?,
            ])
        })
        .collect();

    let mut cids: HashMap<Letter, Vec<u16>> = HashMap::new();
    let mut texts: Vec<(u16, String)> = Vec::new();
    let mut blanks: HashMap<(char, u16), u16> = HashMap::new();
    let mut most_parts = 1u16;
    glyf.resize(*offsets.last()? as usize, 0);
    let mut add = |glyf: &mut Vec<u8>, drawing: &[u8], metric: (u16, i16), text: String| {
        let id = metrics.len();
        glyf.extend_from_slice(drawing);
        while !glyf.len().is_multiple_of(4) {
            glyf.push(0);
        }
        offsets.push(glyf.len() as u32);
        metrics.push(metric);
        texts.push((id as u16, text));
        id as u16
    };
    let thousandth = u32::from(u16_at(head, 18)? / 1000).max(1);
    let mut made = glyphs;
    for letter in letters {
        if cids.contains_key(letter) {
            continue;
        }
        if made + letter.text.chars().count() > MAX_GLYPHS {
            break;
        }
        let mut drawn: Vec<(u16, i16, i16)> = Vec::new();
        let mut around: Option<[i16; 4]> = None;
        let mut whole = true;
        for &(old, dx, dy) in &letter.parts {
            let Some(id) = gid(old).filter(|id| usize::from(*id) < glyphs) else {
                whole = false;
                break;
            };
            let Some(b) = boxes[usize::from(id)] else {
                continue;
            };
            // Alone, a glyph is drawn from its side bearing; as a part of
            // another, from its own coordinates.
            let own = metrics_shift(b[0], glyph_bearing(hmtx, long_metrics, id)?);
            let (Some(dx), Some(b)) = (dx.checked_add(own), moved(b, dx, own, dy)) else {
                whole = false;
                break;
            };
            around = Some(match around {
                None => b,
                Some(a) => [
                    a[0].min(b[0]),
                    a[1].min(b[1]),
                    a[2].max(b[2]),
                    a[3].max(b[3]),
                ],
            });
            drawn.push((id, dx, dy));
        }
        if !whole {
            continue;
        }
        let mut drawing: Vec<u8> = Vec::new();
        if let Some(b) = around {
            drawing.extend((-1i16).to_be_bytes());
            b.iter().for_each(|v| drawing.extend(v.to_be_bytes()));
            for (i, (id, dx, dy)) in drawn.iter().enumerate() {
                // Words, and offsets rather than points; one more to come.
                let more = if i + 1 < drawn.len() { 0x0020u16 } else { 0 };
                drawing.extend((0x0003 | more).to_be_bytes());
                drawing.extend(id.to_be_bytes());
                drawing.extend(dx.to_be_bytes());
                drawing.extend(dy.to_be_bytes());
            }
            most_parts = most_parts.max(drawn.len() as u16);
        }
        // Left to right is the last character first.
        let said: Vec<char> = letter.text.chars().rev().collect();
        let is_mark = |c: char| warraq_text::normalize::is_mark_or_control(c);
        let wide = said.iter().filter(|c| !is_mark(**c)).count().max(1) as u32;
        // A mark has a hair of a width: pdfminer lost the order of some with none.
        let marks = (said.len() as u32).saturating_sub(wide);
        let hair = thousandth.min(u32::from(letter.advance) / (2 * marks.max(1)));
        let room = u32::from(letter.advance) - hair * marks;
        let share = |k: u32| room * k / wide;
        let mut placed = 0u32;
        let mut ids = Vec::with_capacity(said.len());
        for (i, &c) in said.iter().enumerate() {
            let last = i + 1 == said.len();
            let width = if is_mark(c) && !(last && placed == 0) {
                hair as u16
            } else {
                placed += 1;
                (share(placed) - share(placed - 1)) as u16
            };
            ids.push(if i == 0 {
                made += 1;
                let bearing = around.map_or(0, |b| b[0]);
                add(&mut glyf, &drawing, (width, bearing), c.to_string())
            } else {
                *blanks.entry((c, width)).or_insert_with(|| {
                    made += 1;
                    add(&mut glyf, &[], (width, 0), c.to_string())
                })
            });
        }
        cids.insert(letter.clone(), ids);
    }

    let advances = metrics.iter().map(|m| m.0).collect();
    let total = metrics.len() as u16;
    for (tag, data) in &mut tables {
        match &tag[..] {
            b"glyf" => *data = std::mem::take(&mut glyf),
            b"loca" => *data = offsets.iter().flat_map(|o| o.to_be_bytes()).collect(),
            b"hmtx" => {
                *data = metrics
                    .iter()
                    .flat_map(|(a, b)| [a.to_be_bytes(), b.to_be_bytes()].concat())
                    .collect()
            }
            b"head" => {
                data.get_mut(8..12)?.fill(0);
                data.get_mut(50..52)?.copy_from_slice(&1i16.to_be_bytes());
            }
            b"hhea" => data.get_mut(34..36)?.copy_from_slice(&total.to_be_bytes()),
            b"maxp" => {
                data.get_mut(4..6)?.copy_from_slice(&total.to_be_bytes());
                // Version 1.0 says how much a reader must set aside.
                if data.len() >= 32 {
                    let field = |d: &[u8], at| u16_at(d, at).unwrap_or(0);
                    let points = field(data, 6).max(field(data, 10));
                    let contours = field(data, 8).max(field(data, 12));
                    let elements = field(data, 28).max(most_parts);
                    let depth = field(data, 30).saturating_add(1);
                    for (at, value) in [
                        (10, points.saturating_mul(most_parts)),
                        (12, contours.saturating_mul(most_parts)),
                        (28, elements),
                        (30, depth),
                    ] {
                        data[at..at + 2].copy_from_slice(&value.to_be_bytes());
                    }
                }
            }
            _ => {}
        }
    }
    Some(Added {
        data: font_of(font.get(..12)?, &tables),
        cids,
        texts,
        advances,
    })
}

fn glyph_bearing(hmtx: &[u8], long_metrics: usize, id: u16) -> Option<i16> {
    let id = usize::from(id);
    if id < long_metrics {
        i16_at(hmtx, id * 4 + 2)
    } else {
        i16_at(hmtx, long_metrics * 4 + (id - long_metrics) * 2)
    }
}

fn metrics_shift(x_min: i16, bearing: i16) -> i16 {
    bearing.saturating_sub(x_min)
}

fn moved(b: [i16; 4], dx: i16, own: i16, dy: i16) -> Option<[i16; 4]> {
    let dx = dx.checked_add(own)?;
    Some([
        b[0].checked_add(dx)?,
        b[1].checked_add(dy)?,
        b[2].checked_add(dx)?,
        b[3].checked_add(dy)?,
    ])
}

fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0u8; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

/// A font file of `tables`, under the header of the one they came from.
fn font_of(header: &[u8], tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
    let mut out = header.to_vec();
    let mut at = 12 + tables.len() * 16;
    for (tag, data) in tables {
        out.extend(tag);
        out.extend(checksum(data).to_be_bytes());
        out.extend((at as u32).to_be_bytes());
        out.extend((data.len() as u32).to_be_bytes());
        at += data.len().next_multiple_of(4);
    }
    let mut head = None;
    for (tag, data) in tables {
        if tag == b"head" {
            head = Some(out.len());
        }
        out.extend(data);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    if let Some(head) = head {
        let whole = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
        out[head + 8..head + 12].copy_from_slice(&whole.to_be_bytes());
    }
    out
}
