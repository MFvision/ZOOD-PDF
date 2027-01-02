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
/// LibreOffice has a place in a later row of a text begin where the row above
/// it ends, however far apart they stand (row L166): so far up it may reach
/// there, unless it is over words of that row. Put elsewhere it reaches no
/// further up than a font's own lines do.
const ABOVE_LATER: f32 = 4.0;
const ABOVE_PUT: f32 = 1.3;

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

/// From where to where the letters stand whose middle is between two places.
fn letters_in(line: &TextLine, from: f32, to: f32) -> Option<(f32, f32)> {
    let letters = line.text.chars().zip(&line.spans);
    letters
        .filter(|(c, (x0, x1))| !c.is_whitespace() && (from..=to).contains(&((x0 + x1) / 2.0)))
        .map(|(_, span)| *span)
        .reduce(|all, one| (all.0.min(one.0), all.1.max(one.1)))
}

/// How wide the first word of a line is.
fn first_word(line: &TextLine) -> f32 {
    let letters = line.text.chars().zip(&line.spans);
    letters
        .skip_while(|(c, _)| c.is_whitespace())
        .take_while(|(c, _)| !c.is_whitespace())
        .map(|(_, span)| *span)
        .reduce(|all, one| (all.0.min(one.0), all.1.max(one.1)))
        .map_or(0.0, |(from, to)| to - from)
}

/// The line of a paragraph a place lies close round words of, and how.
fn round_words(lines: &[TextLine], (x, y, w, h): Rect) -> Option<(usize, Link)> {
    lines.iter().enumerate().find_map(|(at, line)| {
        let (size, baseline) = set(line);
        let (above, below) = ((baseline - y) / size, (y + h - baseline) / size);
        let before = at.checked_sub(1).and_then(|k| lines.get(k));
        // Not when the row above has words in it.
        let later = || {
            let free = |before: &TextLine| {
                let (_, over) = set(before);
                over < y || letters_in(before, x, x + w).is_none()
            };
            (0.0..=ABOVE_LATER).contains(&above) && before.is_some_and(free)
        };
        if line.turned.is_some()
            || !BELOW.contains(&below)
            || !(ABOVE.contains(&above) || above > *ABOVE.end() && later())
        {
            return None;
        }
        let (from, to) = letters_in(line, x, x + w)?;
        let (mut left, mut right) = ((from - x) / size, (x + w - to) / size);
        // LibreOffice takes a link that goes on in the next row over the white
        // its own row ends in, to the edge of the text (row L166). That is no
        // wider than the word, and the blank before it, that had no room there.
        let white = lines
            .get(at + 1)
            .map_or(0.0, |next| first_word(next) / size + BESIDE);
        if right > BESIDE && right <= white && letters_in(line, to, f32::MAX).is_none() {
            right = left.max(0.0);
        } else if left > BESIDE && left <= white && letters_in(line, f32::MIN, from).is_none() {
            left = right.max(0.0);
        }
        (left.abs() <= BESIDE && right.abs() <= BESIDE).then(|| {
            let id = String::new();
            let link = Link {
                id,
                left,
                right,
                above: if before.is_some() {
                    above.min(ABOVE_PUT)
                } else {
                    above
                },
                below,
            };
            (at, link)
        })
    })
}

/// A blank is a link's only between two words that are. The place of a link
/// begins a little before its words, in the blank after a list's bullet: a
/// word typed there was made part of it.
fn only_between(words: &mut [Word]) {
    for k in 0..words.len() {
        let next = words.get(k + 1).and_then(|next| next.letters.first());
        let next = next.map_or(0, |(_, has)| *has);
        let own = words[k].letters.last().map_or(0, |(_, has)| *has);
        if let Some(after) = &mut words[k].after {
            *after &= own & next;
        }
    }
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
            // Of a link of more rows, as the place that reaches up the least.
            let all = round.into_iter().map(|(_, link)| link);
            let one = all.reduce(|a, b| if b.above < a.above { b } else { a });
            own.links.extend(one.map(|link| Link { id, ..link }));
        }
        if !own.links.is_empty() {
            let lines = how.lines.iter().zip(&here);
            own.words = lines
                .flat_map(|(line, here)| words_of(line, here))
                .collect();
            only_between(&mut own.words);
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
