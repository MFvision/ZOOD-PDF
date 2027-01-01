//! Letters a PDF shows and does not name: codes of its fonts that are missing
//! from the font's ToUnicode map, and the map completed.
//!
//! Apple's PDF writer (iOS and macOS) leaves out the glyphs it finds no
//! character for, which in Arabic are the joined ones: "الموقع" looks right
//! and reads "ا6وقع" (row P33, seen on GitHub's iPhone simulator 2026-12-31).
//! What each stands for is worked out by `warraq-core/src/tools/mend.rs`.
use std::collections::BTreeMap;

use lopdf::{Dictionary, Object, ObjectId, Stream};

use crate::document::decoded;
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
