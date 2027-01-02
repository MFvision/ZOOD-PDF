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
use std::collections::{HashMap, HashSet};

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
/// it ends, however far apart they stand (row L166). So far up it may reach
/// where there is such a row, whose line ends no further under its baseline
/// than `UNDER`. Put elsewhere it reaches no further up than a font's own
/// lines do.
const ABOVE_LATER: f32 = 4.0;
const UNDER: f32 = 1.0;
const ABOVE_PUT: f32 = 1.3;
/// How far letters reach under their baseline and over it: where rows stand
/// close, the place of a link in one stays off those of the next.
const TAILS: f32 = 0.25;
const TOPS: f32 = 0.75;

/// A link, and how its place lies round its words, in their size. Programs
/// make one of each row of a link, and of each piece in another font: those
/// that stand side by side and do the same are one, by all their names.
struct Link {
    ids: Vec<String>,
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

/// Where a row of letters stands on the page.
struct Row {
    from: f32,
    to: f32,
    size: f32,
    baseline: f32,
}

impl Row {
    fn of(line: &TextLine) -> Row {
        let (size, baseline) = set(line);
        Row {
            from: line.x,
            to: line.x + line.width,
            size,
            baseline,
        }
    }

    fn is_over(&self, from: f32, to: f32) -> bool {
        self.from < to && from < self.to
    }
}

/// Whether a place that reaches from `top` to letters on `baseline` begins
/// where a row above them ends, and has no letters between.
fn is_under_a_row(page: &[Row], (from, to): (f32, f32), top: f32, baseline: f32) -> bool {
    let mut over = page.iter().filter(|row| row.is_over(from, to));
    let between = |row: &Row| row.baseline > top && row.baseline < baseline - 0.1 * row.size;
    !over.clone().any(between)
        && over.any(|row| (0.0..=UNDER * row.size).contains(&(top - row.baseline)))
}

/// The words a place lies round: their line of a paragraph, and how.
struct Round {
    line: usize,
    link: Link,
    /// Whether it lies over the white before its words too, which it may only
    /// where the link began in the row above.
    goes_on: bool,
}

/// The words of a paragraph a place lies close round; `page` are all the rows
/// of its page.
fn round_words(lines: &[TextLine], page: &[Row], (x, y, w, h): Rect) -> Option<Round> {
    lines.iter().enumerate().find_map(|(at, line)| {
        let (size, baseline) = set(line);
        let (above, below) = ((baseline - y) / size, (y + h - baseline) / size);
        let is_high = above > ABOVE_PUT && above <= ABOVE_LATER;
        let is_later = is_high && is_under_a_row(page, (x, x + w), y, baseline);
        if line.turned.is_some() || !BELOW.contains(&below) || !(ABOVE.contains(&above) || is_later)
        {
            return None;
        }
        let (from, to) = letters_in(line, x, x + w)?;
        let (mut left, mut right) = ((from - x) / size, (x + w - to) / size);
        // LibreOffice takes a link that goes on in the next row over the white
        // its own row ends in, to the edge of the text (row L166). That is no
        // wider than the word, and the blank before it, that had no room there.
        let next = lines.get(at + 1);
        let white = next.map_or(0.0, |next| first_word(next) / size + BESIDE);
        let ends = [
            letters_in(line, f32::MIN, from).is_none(),
            letters_in(line, to, f32::MAX).is_none(),
        ];
        let is_after = [left, right].map(|side| side > BESIDE && side <= white);
        let is_after = [is_after[0] && ends[0], is_after[1] && ends[1]];
        // And has it begin in the next row at the other edge, over the white
        // before the words where a text is set in the middle, or Arabic to the
        // left (row L225). The row above shows where that edge is, but for the
        // first word of this one, that had no room there.
        let above_it = at.checked_sub(1).and_then(|at| lines.get(at)).map(Row::of);
        let room = first_word(line) + BESIDE * size;
        let is_before = above_it.map_or([false; 2], |row| {
            [
                left > BESIDE && ends[0] && x >= row.from - room,
                right > BESIDE && ends[1] && x + w <= row.to + room,
            ]
        });
        let is_white = [is_after[0] || is_before[0], is_after[1] || is_before[1]];
        // Without the row above it would be a button as often as not.
        let goes_on = is_white == [true; 2] || (is_white != [false; 2] && is_after == [false; 2]);
        let close = |side: f32| if side > BESIDE { 0.0 } else { side.max(0.0) };
        let (was_left, was_right) = (left, right);
        if is_white[0] {
            left = close(was_right);
        }
        if is_white[1] {
            right = close(was_left);
        }
        (left.abs() <= BESIDE && right.abs() <= BESIDE).then(|| Round {
            line: at,
            link: Link {
                ids: vec![],
                left,
                right,
                above: if is_later { ABOVE_PUT } else { above },
                below,
            },
            goes_on,
        })
    })
}

/// A link of the page that lies close round words of a paragraph.
struct Found {
    id: String,
    round: Vec<Round>,
    places: Vec<Rect>,
}

/// Those of them whose words say they are links: one that lies over the white
/// before its words does where a link that does the same is in the row above.
fn that_go_on(mut found: Vec<Found>, acts: &HashMap<String, usize>) -> Vec<Found> {
    // One that falls away can be what the next row's leaned on.
    loop {
        let rows: HashSet<(usize, usize)> = (found.iter())
            .filter_map(|link| Some((*acts.get(&link.id)?, link)))
            .flat_map(|(act, link)| link.round.iter().map(move |round| (act, round.line)))
            .collect();
        let many = found.len();
        found.retain(|link| {
            let act = acts.get(&link.id);
            let above = |line: usize| Some((*act?, line.checked_sub(1)?));
            (link.round.iter().filter(|round| round.goes_on))
                .all(|round| above(round.line).is_some_and(|above| rows.contains(&above)))
        });
        if found.len() == many {
            return found;
        }
    }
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
    /// The links close round words of a text, as many as can be its own.
    fn found(how: &HeldText, page: &[Row], links: Vec<(String, Vec<[f32; 4]>)>) -> Vec<Found> {
        let mut found = vec![];
        let Some(back) = how.upright.invert().filter(|back| squared(*back)) else {
            return found;
        };
        for (id, places) in links {
            if found.len() >= MAX_LINKS {
                break;
            }
            let places: Vec<Rect> = (places.into_iter())
                .map(|[x, y, w, h]| turned_box(back, (x, y, w, h)))
                .collect();
            // One that is on other words too stays as it is.
            let round: Option<Vec<Round>> = (places.iter())
                .map(|place| round_words(&how.lines, page, *place))
                .collect();
            if let Some(round) = round.filter(|round| !round.is_empty()) {
                found.push(Found { id, round, places });
            }
        }
        found
    }

    fn of(how: &HeldText, found: Vec<Found>) -> OwnLinks {
        let mut own = OwnLinks::default();
        let mut here: Vec<Vec<(LookLine, Has)>> = vec![vec![]; how.lines.len()];
        for Found { id, round, places } in found {
            let bit = 1 << own.links.len();
            for (Round { line, .. }, (x, y, w, _)) in round.iter().zip(places) {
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
            let all = round.into_iter().map(|round| round.link);
            let one = all.reduce(|a, b| if b.above < a.above { b } else { a });
            own.links.extend(one.map(|link| Link {
                ids: vec![id],
                ..link
            }));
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

    /// Makes one link of those that stand side by side and do the same: links
    /// of one number in `acts` do. Else a word typed between two rows of a
    /// link, or the blank there once both are in one row, was no part of it.
    fn join(&mut self, acts: &HashMap<String, usize>) {
        let mut before = 0;
        for k in 0..self.words.len() {
            for at in 0..self.words[k].letters.len() {
                let has = self.words[k].letters[at].1;
                if before != has && self.do_the_same(before, has, acts) {
                    self.make_one(before, has);
                } else {
                    before = has;
                }
            }
        }
    }

    /// Whether letters that have `a` and those that have `b` have a link each,
    /// and the two do the same.
    fn do_the_same(&self, a: Has, b: Has, acts: &HashMap<String, usize>) -> bool {
        let act = |has: Has| {
            let link = (has.count_ones() == 1).then(|| has.trailing_zeros() as usize);
            let link = link.and_then(|link| self.links.get(link));
            link.and_then(|link| acts.get(link.ids.first()?))
        };
        act(a).is_some() && act(a) == act(b)
    }

    /// Makes the link `b` a part of the link `a`, the blanks between them too.
    fn make_one(&mut self, a: Has, b: Has) {
        let (own, other) = (a.trailing_zeros() as usize, b.trailing_zeros() as usize);
        let more = &mut self.links[other];
        let ids = std::mem::take(&mut more.ids);
        let (left, right, above) = (more.left, more.right, more.above);
        let link = &mut self.links[own];
        link.ids.extend(ids);
        // No further than either: the one ended close where the other began.
        link.left = link.left.min(left);
        link.right = link.right.min(right);
        link.above = link.above.min(above);
        let firsts: Vec<Has> = (self.words.iter().skip(1))
            .map(|word| word.letters.first().map_or(0, |(_, has)| *has))
            .collect();
        for (word, next) in self.words.iter_mut().zip(firsts) {
            let last = word.letters.last().map_or(0, |(_, has)| *has);
            if last != next && last | next == a | b {
                word.after.iter_mut().for_each(|after| *after |= a);
            }
        }
        for word in &mut self.words {
            let letters = word.letters.iter_mut().map(|(_, has)| has);
            for has in letters.chain(&mut word.after) {
                if *has & b != 0 {
                    *has = *has & !b | a;
                }
            }
        }
    }

    /// Where each of them is, now that its words stand in the lines of `how`;
    /// nowhere when none of them is left.
    fn places(&self, how: Option<&HeldText>) -> Vec<(String, Vec<[f32; 4]>)> {
        let mut all: Vec<Vec<[f32; 4]>> = vec![vec![]; self.links.len()];
        if let Some(how) = how {
            let has = carried_to(&self.words, &how.lines, carried_on_words);
            for (at, (line, (chars, has))) in how.lines.iter().zip(has).enumerate() {
                let (size, baseline) = set(line);
                let row = |at: Option<usize>| at.and_then(|at| how.lines.get(at)).map(Row::of);
                let top = (row(at.checked_sub(1))
                    .filter(|row| row.baseline < baseline - 0.1 * size))
                .map_or(f32::MIN, |row| row.baseline + TAILS * row.size);
                let foot = (row(Some(at + 1)).filter(|row| row.baseline > baseline + 0.1 * size))
                    .map_or(f32::MAX, |row| row.baseline - TOPS * row.size);
                // Never off its own letters.
                let top = top.min(baseline - TOPS * size);
                let foot = foot.max(baseline + TAILS * size);
                for (k, (link, places)) in self.links.iter().zip(&mut all).enumerate() {
                    for (from, to) in stretches(line, &chars, &has, 1 << k) {
                        let x = from - link.left * size;
                        let w = to + link.right * size - x;
                        let y = (baseline - link.above * size).max(top);
                        let h = (baseline + link.below * size).min(foot) - y;
                        let (x, y, w, h) = turned_box(how.upright, (x, y, w, h));
                        places.push([x, y, w, h]);
                    }
                }
            }
        }
        // One place for each of its names, and the rest for the last of them.
        let mut out = vec![];
        for (link, places) in self.links.iter().zip(all) {
            let mut places = places.into_iter();
            for (k, id) in link.ids.iter().enumerate() {
                let many = if k + 1 == link.ids.len() {
                    usize::MAX
                } else {
                    1
                };
                out.push((id.clone(), places.by_ref().take(many).collect()));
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
        let page = self.edit_text(index)?;
        let page = page.held.iter().filter(|text| text.upright == how.upright);
        let page: Vec<Row> = page.flat_map(|text| &text.lines).map(Row::of).collect();
        let found = OwnLinks::found(how, &page, links);
        let ids: Vec<&str> = found.iter().map(|link| link.id.as_str()).collect();
        let acts = self.pdf.link_acts(index, &ids)?;
        let mut own = OwnLinks::of(how, that_go_on(found, &acts));
        own.join(&acts);
        Ok(own)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Words of links, a digit the link each of its letters has.
    fn own(words: &[&str]) -> OwnLinks {
        let letter = |c: char| (c, c.to_digit(10).map_or(0, |link| 1 << link));
        let link = |k: usize| Link {
            ids: vec![k.to_string()],
            left: 0.0,
            right: 0.0,
            above: 1.0,
            below: 0.3,
        };
        OwnLinks {
            links: (0..4).map(link).collect(),
            words: (words.iter())
                .map(|word| Word {
                    letters: word.chars().map(letter).collect(),
                    after: Some(0),
                })
                .collect(),
        }
    }

    /// Only links side by side that do the same are made one: a press would
    /// go elsewhere than the word under it says.
    #[test]
    fn links_side_by_side_are_one_when_they_do_the_same() {
        let acts = |acts: [usize; 4]| {
            let each = acts.into_iter().enumerate();
            each.map(|(k, act)| (k.to_string(), act)).collect()
        };
        for (words, does, want, names) in [
            (["00", "11", "x"], [7, 7, 7, 7], [1, 1, 0], [2, 0]),
            (["0011", "x", "x"], [7, 7, 7, 7], [1, 0, 0], [2, 0]),
            (["00", "11", "x"], [7, 8, 7, 7], [1, 2, 0], [1, 1]),
            (["00", "x", "11"], [7, 7, 7, 7], [1, 0, 2], [1, 1]),
        ] {
            let mut links = own(&words);
            links.join(&acts(does));
            let has = links.words.iter().map(|word| word.letters[0].1);
            assert_eq!(has.collect::<Vec<_>>(), want, "{words:?}");
            let ids = links.links.iter().take(2).map(|link| link.ids.len());
            assert_eq!(ids.collect::<Vec<_>>(), names, "{words:?}");
            let joined = want[0] == want[1];
            assert_eq!(links.words[0].after, Some(Has::from(joined)), "{words:?}");
        }
    }
}
