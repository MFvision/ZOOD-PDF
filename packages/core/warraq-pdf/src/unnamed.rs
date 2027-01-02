//! Letters a PDF shows and does not name: codes of its fonts that are missing
//! from the font's ToUnicode map, and the map completed.
//!
//! Apple's PDF writer (iOS and macOS) leaves out the glyphs it finds no
//! character for, which in Arabic are the joined ones: "الموقع" looks right
//! and reads "ا6وقع" (row P33, seen on GitHub's iPhone simulator 2026-12-31).
//! What each stands for is worked out by `warraq-core/src/tools/mend.rs`.
//!
//! And signs it drew as an empty box, because their font has none: a page
//! break of a Word file, a small bullet of a slide (`boxes`).
use std::collections::BTreeMap;

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Object, ObjectId, Stream, StringFormat};

use crate::document::decoded;
use crate::lex::{lex, Operand};
use crate::{PdfDocument, Result};

/// Codes without a name that are looked at in one file: more is not a
/// writer's slip but a file with no text at all.
const MAX_GAPS: usize = 4096;
/// The longest run of codes one entry of a font's widths may cover.
const MAX_RUN: i64 = 65_535;

/// A code of a font that its map does not name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Gap {
    pub font: ObjectId,
    pub code: u32,
}

impl PdfDocument {
    /// Every code a font has a width for and its ToUnicode map no letter.
    /// A font with an encoding of its own is read by that, and is left.
    pub fn unnamed_codes(&self) -> Vec<Gap> {
        let mut out = Vec::new();
        for (id, object) in &self.doc.objects {
            let Ok(font) = object.as_dict() else { continue };
            if !font.has_type(b"Font") || font.get(b"ToUnicode").is_err() {
                continue;
            }
            let Some((_, map)) = self.map_of(font) else {
                continue;
            };
            let codes = match font.get(b"DescendantFonts") {
                Ok(o) => self.wide_codes(o),
                Err(_) if font.get(b"Encoding").is_err() => self.simple_codes(font),
                Err(_) => continue,
            };
            for code in codes {
                if out.len() >= MAX_GAPS {
                    return out;
                }
                if map
                    .get(&code)
                    .is_none_or(|s| s.trim_matches('\0').is_empty())
                {
                    out.push(Gap { font: *id, code });
                }
            }
        }
        out
    }

    /// Gives codes their letters, in the maps of their fonts.
    pub fn name_codes(&mut self, names: &BTreeMap<Gap, String>) -> Result<()> {
        let mut fonts: BTreeMap<ObjectId, Vec<(u32, &str)>> = BTreeMap::new();
        for (gap, name) in names {
            fonts.entry(gap.font).or_default().push((gap.code, name));
        }
        for (id, codes) in fonts {
            let Ok(font) = self.doc.get_dictionary(id) else {
                continue;
            };
            let wide = font.get(b"DescendantFonts").is_ok();
            let Some((stream, _)) = self.map_of(font) else {
                continue;
            };
            let Some(Ok(cmap)) = self
                .doc
                .get_object(stream)
                .ok()
                .and_then(|o| o.as_stream().ok())
                .map(decoded)
            else {
                continue;
            };
            let end = cmap
                .windows(7)
                .rposition(|w| w == b"endcmap")
                .unwrap_or(cmap.len());
            let mut more = String::new();
            // A map may name a hundred codes in one go.
            for part in codes.chunks(100) {
                more.push_str(&format!("{} beginbfchar\n", part.len()));
                for (code, name) in part {
                    let to: String = name.encode_utf16().map(|u| format!("{u:04x}")).collect();
                    let from = if wide {
                        format!("{code:04x}")
                    } else {
                        format!("{code:02x}")
                    };
                    more.push_str(&format!("<{from}> <{to}>\n"));
                }
                more.push_str("endbfchar\n");
            }
            let mut mended = cmap[..end].to_vec();
            if !mended.ends_with(b"\n") {
                mended.push(b'\n');
            }
            mended.extend_from_slice(more.as_bytes());
            mended.extend_from_slice(&cmap[end..]);
            self.doc.objects.insert(
                stream,
                Object::Stream(Stream::new(Dictionary::new(), mended)),
            );
            self.mark_touched(stream);
        }
        Ok(())
    }

    /// The pages on which a font's empty box is drawn, each with its content
    /// without them: nothing stands there, and what follows stays in its place.
    ///
    /// Only what Apple's writer does: code 0 of a font read by Mac's letters,
    /// which have none there, so the font draws what it draws for no letter.
    pub fn without_boxes(&self) -> Result<Vec<(ObjectId, Vec<u8>)>> {
        let mut out = Vec::new();
        for page in &self.pages {
            let fonts = self.fonts_with_a_box(*page);
            if fonts.is_empty() {
                continue;
            }
            let content = self.page_content(*page)?;
            if let Some(clean) = boxes_cut(&content, &fonts)? {
                out.push((*page, clean));
            }
        }
        Ok(out)
    }

    /// Puts in what `without_boxes` gave.
    pub fn cut_boxes(&mut self, pages: Vec<(ObjectId, Vec<u8>)>) -> Result<()> {
        for (page, content) in pages {
            self.replace_page_content(page, content)?;
        }
        Ok(())
    }

    /// The page's fonts whose code 0 is no letter, with that code's width.
    fn fonts_with_a_box(&self, page: ObjectId) -> BTreeMap<Vec<u8>, f32> {
        let mut out = BTreeMap::new();
        let fonts = self
            .doc
            .get_dictionary(page)
            .ok()
            .and_then(|page| self.inherited(page, b"Resources"))
            .and_then(|o| self.resolved(o).as_dict().ok())
            .and_then(|r| r.get(b"Font").ok())
            .and_then(|o| self.resolved(o).as_dict().ok());
        for (name, font) in fonts.into_iter().flat_map(Dictionary::iter) {
            let Ok(font) = self.resolved(font).as_dict() else {
                continue;
            };
            let is = |key: &[u8], name: &[u8]| {
                font.get(key)
                    .and_then(Object::as_name)
                    .is_ok_and(|n| n == name)
            };
            if !is(b"Subtype", b"TrueType")
                || !is(b"Encoding", b"MacRomanEncoding")
                || font.get(b"ToUnicode").is_ok()
                || font.get(b"FirstChar").and_then(Object::as_i64).ok() != Some(0)
            {
                continue;
            }
            let width = font
                .get(b"Widths")
                .ok()
                .and_then(|o| self.resolved(o).as_array().ok())
                .and_then(|w| w.first())
                .and_then(|o| self.resolved(o).as_float().ok())
                .filter(|w| w.is_finite());
            if let Some(width) = width {
                out.insert(name.clone(), width);
            }
        }
        out
    }

    fn map_of(&self, font: &Dictionary) -> Option<(ObjectId, BTreeMap<u32, String>)> {
        let id = font.get(b"ToUnicode").ok()?.as_reference().ok()?;
        let stream = self.doc.get_object(id).ok()?.as_stream().ok()?;
        Some((id, crate::tounicode::parse(&decoded(stream).ok()?)))
    }

    fn simple_codes(&self, font: &Dictionary) -> Vec<u32> {
        let first = font.get(b"FirstChar").and_then(Object::as_i64).unwrap_or(0);
        let count = font
            .get(b"Widths")
            .ok()
            .map(|o| self.resolved(o))
            .and_then(|o| o.as_array().ok())
            .map_or(0, Vec::len);
        (0..=255u32)
            .filter(|c| {
                let at = i64::from(*c).saturating_sub(first);
                at >= 0 && (at as usize) < count
            })
            .collect()
    }

    /// The codes a composite font's `W` gives widths to.
    fn wide_codes(&self, descendants: &Object) -> Vec<u32> {
        let widths = self
            .resolved(descendants)
            .as_array()
            .ok()
            .and_then(|a| a.first())
            .map(|o| self.resolved(o))
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(b"W").ok())
            .map(|o| self.resolved(o))
            .and_then(|o| o.as_array().ok());
        let Some(w) = widths else { return Vec::new() };
        let mut out = std::collections::BTreeSet::new();
        let mut k = 0;
        while let (Some(first), Some(next)) = (w.get(k), w.get(k + 1)) {
            let Ok(first) = first.as_i64() else { break };
            let last = match self.resolved(next) {
                Object::Array(list) => {
                    k += 2;
                    first.saturating_add(list.len() as i64 - 1)
                }
                o => {
                    k += 3;
                    o.as_i64().unwrap_or(first)
                }
            };
            let from = first.clamp(0, MAX_RUN);
            for code in from..=last.min(MAX_RUN) {
                out.insert(code as u32);
                if out.len() > 2 * MAX_RUN as usize {
                    break;
                }
            }
        }
        out.into_iter().collect()
    }
}

/// The content with code 0 of these fonts left out of what is shown, its width
/// kept; none where it is not shown. Every other byte stays.
fn boxes_cut(content: &[u8], fonts: &BTreeMap<Vec<u8>, f32>) -> Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    let mut at = 0;
    // The width of the box in the font set, kept over `q` and `Q`.
    let mut now: Option<f32> = None;
    let mut kept = Vec::new();
    for op in lex(content)? {
        match op.operator.as_slice() {
            b"q" => kept.push(now),
            b"Q" => now = kept.pop().unwrap_or(now),
            b"Tf" => {
                now = match op.operands.first() {
                    Some((Operand::Name(name), _)) => fonts.get(name).copied(),
                    _ => None,
                }
            }
            b"Tj" | b"TJ" => {
                let Some(width) = now else { continue };
                let Some(shown) = content.get(op.range.clone()).and_then(shown_in) else {
                    continue;
                };
                let Some(rest) = without_zeros(shown, width) else {
                    continue;
                };
                let written = Content {
                    operations: vec![Operation::new("TJ", vec![Object::Array(rest)])],
                }
                .encode()
                .map_err(|e| crate::Error::Edit(e.to_string()))?;
                out.extend_from_slice(&content[at..op.range.start]);
                out.extend_from_slice(&written);
                at = op.range.end;
            }
            _ => {}
        }
    }
    if at == 0 {
        return Ok(None);
    }
    out.extend_from_slice(&content[at..]);
    Ok(Some(out))
}

/// What one `Tj` or `TJ` shows, as `TJ` has it.
fn shown_in(bytes: &[u8]) -> Option<Vec<Object>> {
    let op = Content::decode(bytes).ok()?.operations.into_iter().next()?;
    match op.operands.into_iter().next()? {
        Object::Array(parts) => Some(parts),
        one @ Object::String(..) => Some(vec![one]),
        _ => None,
    }
}

/// The same with room in the place of each code 0; none where there is none.
fn without_zeros(shown: Vec<Object>, width: f32) -> Option<Vec<Object>> {
    let has = |o: &Object| matches!(o, Object::String(s, _) if s.contains(&0));
    if !shown.iter().any(has) {
        return None;
    }
    let mut out = Vec::new();
    for part in shown {
        let Object::String(codes, _) = part else {
            out.push(part);
            continue;
        };
        for run in codes.chunk_by(|a, b| (*a == 0) == (*b == 0)) {
            out.push(if run.first() == Some(&0) {
                Object::Real(-width * run.len() as f32)
            } else {
                Object::String(run.to_vec(), StringFormat::Hexadecimal)
            });
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_box_goes_and_what_follows_it_stays_in_its_place() {
        let fonts = BTreeMap::from([(b"F1".to_vec(), 750.0)]);
        let cut = |s: &str| {
            boxes_cut(s.as_bytes(), &fonts)
                .unwrap()
                .map(|b| String::from_utf8_lossy(&b).into_owned())
        };
        assert_eq!(
            cut("BT /F1 1 Tf (\\000) Tj (a) Tj ET").as_deref(),
            Some("BT /F1 1 Tf [-750] TJ (a) Tj ET")
        );
        assert_eq!(
            cut("/F1 1 Tf [(a\\000\\000b) 20 (c)] TJ").as_deref(),
            Some("/F1 1 Tf [<61> -1500<62> 20<63>] TJ")
        );
        // Another font's code 0, and a font set inside `q` and `Q` alone, are left.
        assert_eq!(cut("/F2 1 Tf (\\000) Tj"), None);
        assert_eq!(cut("q /F1 1 Tf Q (\\000) Tj"), None);
        assert_eq!(cut("/F1 1 Tf (abc) Tj"), None);
    }
}
