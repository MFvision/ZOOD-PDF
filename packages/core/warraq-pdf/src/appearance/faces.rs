//! The faces a redrawn appearance is set in, and which one has each letter.
//!
//! Arabic goes in the first face given. The others are for what PDFium's
//! field fonts do not have either: a tick, an arrow, Turkish, Greek or
//! Cyrillic letters. All of those were stored in the field and drawn as
//! nothing in the saved file (the break-test of 2026-12-31).
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use lopdf::{Object, ObjectId};
use warraq_text::mirror_bracket;
use warraq_text::normalize::is_mark_or_control;

use crate::show::as_seen;

use super::{visual_runs_in, Direction, Error, Result, ShapedGlyph, Shaper};

/// Faces read of one call; the rest are ignored.
const MAX_FACES: usize = 4;
/// Fonts of the form's own looked into; no form has more.
const MAX_OWN_FONTS: usize = 64;
/// What each embedded face is called in the file.
const NAMES: [&str; MAX_FACES] = ["WarraqArabic", "WarraqText", "WarraqSigns", "WarraqMore"];

/// What Windows' Western encoding, which PDFium's field fonts are set in,
/// has beyond Latin-1.
const WESTERN: &str = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

/// Whether `text` has a letter or sign, not Arabic, that PDFium's standard
/// fonts cannot draw.
pub(super) fn beyond_standard(text: &str) -> bool {
    text.chars().any(is_beyond)
}

/// Marks, and the invisible letter that asks for a sign as a picture (`✔️`).
fn is_quiet(c: char) -> bool {
    is_mark_or_control(c) || ('\u{FE00}'..='\u{FE0F}').contains(&c)
}

fn is_beyond(c: char) -> bool {
    c as u32 > 0xFF
        && !WESTERN.contains(c)
        && !c.is_whitespace()
        && !is_quiet(c)
        && !super::needs_shaping(c.encode_utf8(&mut [0; 4]))
}

pub(super) struct Face<'a> {
    pub data: &'a [u8],
    pub shaper: Shaper<'a>,
    pub name: &'static str,
}

pub(super) struct Faces<'a> {
    list: Vec<Face<'a>>,
    /// The letters of the form's own fonts, each font read once.
    own: RefCell<HashMap<ObjectId, Option<HashSet<char>>>>,
}

/// Glyphs in visual order, each with the face it is in.
#[derive(Default)]
pub(super) struct Shaped {
    pub glyphs: Vec<ShapedGlyph>,
    faces: Vec<usize>,
}

impl Shaped {
    /// The glyphs of one face.
    pub fn of_face(&self, face: usize) -> impl Iterator<Item = ShapedGlyph> + '_ {
        self.glyphs
            .iter()
            .zip(&self.faces)
            .filter(move |(_, f)| **f == face)
            .map(|(g, _)| g.clone())
    }

    /// The stretches set in one face, in visual order.
    pub fn pieces(&self) -> impl Iterator<Item = (usize, &[ShapedGlyph])> {
        let mut at = 0;
        self.faces.chunk_by(|a, b| a == b).map(move |same| {
            let from = at;
            at += same.len();
            (
                same.first().copied().unwrap_or(0),
                self.glyphs.get(from..at).unwrap_or(&[]),
            )
        })
    }
}

impl<'a> Faces<'a> {
    /// The first face must be good; another that cannot be read is left out,
    /// so Arabic is still drawn.
    pub fn new(data: &[&'a [u8]]) -> Result<Self> {
        let mut list = Vec::new();
        for (i, (data, name)) in data.iter().copied().zip(NAMES).enumerate() {
            match Shaper::new(data) {
                Ok(shaper) => list.push(Face { data, shaper, name }),
                Err(e) if i == 0 => return Err(Error::Font(e.to_string())),
                Err(_) => {}
            }
        }
        if list.is_empty() {
            return Err(Error::Font("no face to draw with".into()));
        }
        Ok(Self {
            list,
            own: RefCell::default(),
        })
    }

    pub fn iter(&self) -> impl Iterator<Item = &Face<'a>> {
        self.list.iter()
    }

    pub fn get(&self, face: usize) -> Option<&Face<'a>> {
        self.list.get(face)
    }

    /// Whether there are faces for more than Arabic.
    pub fn has_more(&self) -> bool {
        self.list.len() > 1
    }

    /// The order to look for a letter in. Text with no Arabic starts from the
    /// second face, a sans like the Helvetica it takes the place of.
    pub fn order(&self, arabic: bool) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.list.len()).collect();
        if !arabic && self.has_more() {
            order.rotate_left(1);
        }
        order
    }

    /// The shaper of the first face in `order`, whose height sets the lines.
    pub fn first(&self, order: &[usize]) -> &Shaper<'a> {
        let face = order.first().and_then(|i| self.list.get(*i));
        &face.unwrap_or(&self.list[0]).shaper
    }

    /// Whether some face has each letter of `text`.
    pub fn cover(&self, text: &str) -> bool {
        text.chars().all(|c| {
            let mut one = [0; 4];
            let one: &str = c.encode_utf8(&mut one);
            is_quiet(c) || self.list.iter().any(|face| face.shaper.covers(one))
        })
    }

    /// Whether the form's own font `id` has no drawing of some letter of
    /// `text`. Not known is no.
    pub fn own_font_lacks(&self, doc: &lopdf::Document, id: ObjectId, text: &str) -> bool {
        let mut own = self.own.borrow_mut();
        if own.len() >= MAX_OWN_FONTS && !own.contains_key(&id) {
            return false;
        }
        own.entry(id)
            .or_insert_with(|| crate::ownfont::letters_of(doc, &Object::Reference(id)))
            .as_ref()
            .is_some_and(|has| {
                text.chars()
                    .any(|c| !c.is_whitespace() && !is_quiet(c) && !has.contains(&c))
            })
    }

    fn face_for(&self, c: char, order: &[usize]) -> usize {
        let mut one = [0; 4];
        let one: &str = c.encode_utf8(&mut one);
        order
            .iter()
            .copied()
            .find(|i| self.list.get(*i).is_some_and(|f| f.shaper.covers(one)))
            .or_else(|| order.first().copied())
            .unwrap_or(0)
    }

    /// `Shaper::shape_line`, each letter in the first face of `order` that
    /// has it. A mark stays with the letter before it.
    pub fn shape_line(&self, line: &str, order: &[usize]) -> Shaped {
        let mut out = Shaped::default();
        for run in visual_runs_in(line, None) {
            let Some(text) = line.get(run.range.clone()) else {
                continue;
            };
            // Stretches of the run in one face, in reading order.
            let mut stretches: Vec<(usize, usize, usize)> = Vec::new();
            for (at, c) in text.char_indices() {
                let end = at + c.len_utf8();
                let face = match stretches.last() {
                    Some(last) if is_quiet(c) => last.0,
                    // The face of signs has no space of its own.
                    _ if c.is_whitespace() => order.first().copied().unwrap_or(0),
                    _ => self.face_for(c, order),
                };
                match stretches.last_mut() {
                    Some(last) if last.0 == face => last.2 = end,
                    _ => stretches.push((face, at, end)),
                }
            }
            if run.direction == Direction::Rtl {
                stretches.reverse();
            }
            for (face, from, to) in stretches {
                let (Some(f), Some(part)) = (self.list.get(face), text.get(from..to)) else {
                    continue;
                };
                for g in as_seen(&f.shaper, f.shaper.shape_run(part, run.direction)) {
                    out.glyphs.push(ShapedGlyph {
                        offset: g.offset + from + run.range.start,
                        ..g
                    });
                    out.faces.push(face);
                }
            }
        }
        out
    }
}

/// The letters of `text` as a field with one box for each shows them, from
/// left to right: a letter with its marks is one.
pub(super) fn comb_units(text: &str) -> Vec<String> {
    let mut units = Vec::new();
    for run in visual_runs_in(text, None) {
        let mut own: Vec<String> = Vec::new();
        for c in text.get(run.range).unwrap_or_default().chars() {
            match own.last_mut() {
                Some(last) if is_quiet(c) => last.push(c),
                _ => own.push(c.to_string()),
            }
        }
        if run.direction == Direction::Rtl {
            own.reverse();
            // Each is drawn by itself, so a "(" has to be the ")" it is seen as.
            for unit in &mut own {
                *unit = unit.chars().map(mirror_bracket).collect();
            }
        }
        units.extend(own);
    }
    units
}
