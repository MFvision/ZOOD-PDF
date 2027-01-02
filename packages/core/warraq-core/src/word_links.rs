//! The links on a paragraph's words, when it is moved, changed or taken off.
//!
//! A link is no part of the text: it is a place on the page that one presses,
//! and stayed where it was when its words went along, over whatever came to
//! stand there (row L83). Words that are changed keep their link as they keep
//! the line under them (`word_lines`): each new letter has the one that was on
//! the letter it stands for, and the place is where those letters stand now.
//! Only, a word that is typed beside them is no part of the link, and a text
//! that is written wholly anew has none (`carried_on_words`).
//!
//! Only a place that lies close round words is theirs. A button, or a card one
//! can press anywhere, is drawn by the page and stays with its drawing.
use warraq_pdf::Matrix;
use warraq_render::LookLine;
use warraq_text::TextLine;

use crate::carry::{carried_on_words, Has, Word};
use crate::edit_view::{turned_box, HeldText, Rect};
use crate::word_lines::{carried_to, set, stretches, words_of};
use crate::{CoreError, Document};

/// Links of one paragraph at most, a bit of `Has` each.
const MAX_LINKS: usize = Has::BITS as usize;
/// How far a link's place may reach past its words to either side, over their
/// baseline and under it, in the size of the letters: as far as the lines of a
/// font that stands tall, which is what programs give it.
const BESIDE: f32 = 0.5;
const ABOVE: std::ops::RangeInclusive<f32> = 0.4..=2.0;
const BELOW: std::ops::RangeInclusive<f32> = -0.1..=1.2;

/// A link, and how its place lies round its words, in their size.
struct Link {
    id: String,
    left: f32,
    right: f32,
    above: f32,
    below: f32,
}

/// The links that are a paragraph's own.
#[derive(Default)]
pub(crate) struct OwnLinks {
    links: Vec<Link>,
    words: Vec<Word>,
}

/// Whether what is level before this is level, or upright, after it.
fn squared(m: Matrix) -> bool {
    let none = |v: f32| v.abs() < 1.0e-3;
    (none(m.0[1]) && none(m.0[2])) || (none(m.0[0]) && none(m.0[3]))
}

/// The line of a paragraph a place lies close round words of, and how.
fn round_words(lines: &[TextLine], (x, y, w, h): Rect) -> Option<(usize, Link)> {
    lines.iter().enumerate().find_map(|(at, line)| {
        let (size, baseline) = set(line);
        let (above, below) = ((baseline - y) / size, (y + h - baseline) / size);
        if line.turned.is_some() || !ABOVE.contains(&above) || !BELOW.contains(&below) {
            return None;
        }
        let letters = line.text.chars().zip(&line.spans);
        let (from, to) = letters
            .filter(|(c, (x0, x1))| !c.is_whitespace() && (x..=x + w).contains(&((x0 + x1) / 2.0)))
            .fold((f32::MAX, f32::MIN), |(from, to), (_, (x0, x1))| {
                (from.min(*x0), to.max(*x1))
            });
        let (left, right) = ((from - x) / size, (x + w - to) / size);
        (left.abs() <= BESIDE && right.abs() <= BESIDE).then(|| {
            let id = String::new();
            let link = Link {
                id,
                left,
                right,
                above,
                below,
            };
            (at, link)
        })
    })
}

impl OwnLinks {
    fn of(how: &HeldText, links: Vec<(String, Vec<[f32; 4]>)>) -> OwnLinks {
        let mut own = OwnLinks::default();
        let Some(back) = how.upright.invert().filter(|back| squared(*back)) else {
            return own;
        };
        let mut here: Vec<Vec<(LookLine, Has)>> = vec![vec![]; how.lines.len()];
        for (id, places) in links {
            if own.links.len() >= MAX_LINKS {
                break;
            }
            let places: Vec<Rect> = (places.into_iter())
                .map(|[x, y, w, h]| turned_box(back, (x, y, w, h)))
                .collect();
            // One that is on other words too stays as it is.
            let round: Option<Vec<(usize, Link)>> = (places.iter())
                .map(|place| round_words(&how.lines, *place))
                .collect();
            let Some(round) = round.filter(|round| !round.is_empty()) else {
                continue;
            };
            let bit = 1 << own.links.len();
            for ((line, _), (x, y, w, _)) in round.iter().zip(places) {
                let look = LookLine {
                    from: x,
                    to: x + w,
                    y,
                    thick: 0.0,
                    color: None,
                };
                here[*line].push((look, bit));
            }
            let one = round.into_iter().next();
            own.links.extend(one.map(|(_, link)| Link { id, ..link }));
        }
        if !own.links.is_empty() {
            let lines = how.lines.iter().zip(&here);
            own.words = lines
                .flat_map(|(line, here)| words_of(line, here))
                .collect();
        }
        own
    }

    /// Where each of them is, now that its words stand in the lines of `how`;
    /// nowhere when none of them is left.
    fn places(&self, how: Option<&HeldText>) -> Vec<(String, Vec<[f32; 4]>)> {
        let mut out: Vec<(String, Vec<[f32; 4]>)> = (self.links.iter())
            .map(|link| (link.id.clone(), vec![]))
            .collect();
        let Some(how) = how else {
            return out;
        };
        let has = carried_to(&self.words, &how.lines, carried_on_words);
        for (line, (chars, has)) in how.lines.iter().zip(has) {
            let (size, baseline) = set(line);
            for (k, (link, (_, places))) in self.links.iter().zip(&mut out).enumerate() {
                for (from, to) in stretches(line, &chars, &has, 1 << k) {
                    let (x, y) = (from - link.left * size, baseline - link.above * size);
                    let (w, h) = (to + link.right * size - x, baseline + link.below * size - y);
                    let (x, y, w, h) = turned_box(how.upright, (x, y, w, h));
                    places.push([x, y, w, h]);
                }
            }
        }
        out
    }
}

impl Document {
    /// The links on a paragraph's words, before it is changed.
    pub(crate) fn own_links(&self, index: usize, how: &HeldText) -> Result<OwnLinks, CoreError> {
        let links = self.pdf.link_places(index)?;
        if links.is_empty() {
            return Ok(OwnLinks::default());
        }
        Ok(OwnLinks::of(how, links))
    }

    /// Puts them where their words are now: in the paragraph `at` of the page,
    /// or nowhere.
    pub(crate) fn put_links(
        &mut self,
        index: usize,
        links: &OwnLinks,
        at: Option<usize>,
    ) -> Result<(), CoreError> {
        if links.links.is_empty() {
            return Ok(());
        }
        let places = match at {
            Some(at) => links.places(self.edit_text(index)?.held.get(at)),
            None => links.places(None),
        };
        if self.pdf_mut().place_links(index, places)? {
            self.refresh_after_edit()?;
        }
        Ok(())
    }
}
