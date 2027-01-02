//! The numbers of a text that may be set again, in the order in which they are
//! seen then as they are now.
//!
//! "14-05-2026" in an Arabic sentence is read from the left, as a person reads
//! it. A text that runs from the right has the parts of such a number from the
//! right (UAX #9: no hyphen joins digits that follow an Arabic letter), so the
//! box of Edit showed it as "2026-05-14", and so did the page when another word
//! of the text was corrected (L129, 2027-01-01). For Edit it is the number that
//! is seen as the page has it, whatever its signs are.
//!
//! What stands before a number says from which end its parts run. So the same
//! number turned round when the word before it was taken out or gave way to an
//! English one, and nobody had touched it. Edit knows for each how it is typed
//! after every kind of letter ([`seen_numbers`]), and keeps those as they are
//! seen that nobody touches.

use crate::bidi::{Direction, Levels, Signs};
use crate::extract::TextLine;
use crate::normalize::{is_mark_or_control, mirror_bracket};
use std::ops::Range;
use unicode_bidi::{bidi_class, BidiClass};

/// Numbers that run on for longer than this, with no letter between them, are
/// left as they are read.
const LONGEST: usize = 1000;
/// How many of the signs at either side of a number are tried as a part of it:
/// a bracket, a minus, the full stop of its sentence.
const SIGNS_BESIDE: usize = 3;
/// How far to the left of the one before it, in points, a sign may stand that
/// is seen after it: letters are set that close.
const SLACK: f32 = 0.01;

fn is_letter(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::L | BidiClass::R | BidiClass::AL)
}

fn is_digit(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::EN | BidiClass::AN)
}

/// How a line was read whose characters are in another order now: for each of
/// them its place then, and the sign it was.
pub type AsRead = Vec<(usize, char)>;

/// A number of a text, and what to type for it to be seen as it is wherever it
/// stands: after an Arabic letter, after another one, and with none before it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenNumber {
    /// The line it is in, and where it is among the characters of that.
    pub line: usize,
    pub at: Range<usize>,
    pub after_arabic: String,
    pub after_latin: String,
    pub first: String,
}

impl SeenNumber {
    /// What to type for it after this much of its text, which runs `way`.
    pub fn typed_after(&self, before: &[char], way: Direction) -> &str {
        let line = before.iter().rev().take_while(|c| **c != '\n');
        let letter = line.copied().find(|c| is_letter(*c));
        match letter.map(bidi_class) {
            Some(BidiClass::AL) => &self.after_arabic,
            None if way == Direction::Rtl => &self.first,
            Some(BidiClass::L) | None => &self.after_latin,
            Some(_) => &self.first,
        }
    }
}

/// The order that the characters of a number have when its parts run from its
/// other end: "14-05-2026" for "2026-05-14", each bracket and full stop at its
/// ends where it is. None of a word that is no number, or has one part.
pub fn from_its_other_end(word: &[char]) -> Option<Vec<usize>> {
    let first = word.iter().position(|c| is_digit(*c))?;
    let last = word.iter().rposition(|c| is_digit(*c))?;
    if word.iter().any(|c| is_letter(*c)) {
        return None;
    }
    let joined = |k: usize| is_digit(word[k]) || bidi_class(word[k]) == BidiClass::CS;
    let places: Vec<usize> = (first..=last).collect();
    let parts = places.chunk_by(|a, b| joined(*a) && joined(*b));
    let turned: Vec<usize> = parts.rev().flatten().copied().collect();
    (turned != places).then(|| {
        let ends = (0..first).chain(turned).chain(last + 1..word.len());
        ends.collect()
    })
}

/// A character of a line.
#[derive(Clone, Copy)]
struct Placed {
    c: char,
    /// What is seen of it: a bracket faces the other way in a text from the
    /// right.
    seen: char,
    span: (f32, f32),
    /// Its place in the line as it was read, and the sign it was there.
    read: (usize, char),
}

impl Placed {
    fn middle(&self) -> f32 {
        (self.span.0 + self.span.1) / 2.0
    }

    fn inked(&self) -> bool {
        !self.c.is_whitespace()
    }
}

/// A letter beside a number: it says which way the number is set. Where it
/// stands is known when it is in the same line.
#[derive(Clone, Copy)]
struct Letter {
    c: char,
    middle: Option<f32>,
}

/// The letters before and after a number.
type Beside = (Option<Letter>, Option<Letter>);

/// How the lines of a text are set again.
struct Set {
    way: Direction,
    signs: Signs,
}

/// Puts the numbers of a text in the order in which they are seen as they are
/// when its lines are set again, running `way`. `ends` says whether the text
/// ends after a line, or it only ran out of room there. Answers for each line
/// how it was read, where that was in another order.
pub fn keep_as_seen(
    lines: &mut [TextLine],
    way: Direction,
    ends: impl Fn(usize) -> bool,
) -> Vec<Option<AsRead>> {
    let signs = TextLine::signs(lines);
    let set = Set { way, signs };
    // The letter that follows the end of each line, and the one before it.
    let mut after: Vec<Option<char>> = vec![None; lines.len()];
    for k in (1..lines.len()).rev() {
        if !ends(k - 1) {
            after[k - 1] = lines[k].text.chars().find(|c| is_letter(*c)).or(after[k]);
        }
    }
    let mut before = None;
    let mut read = vec![];
    for (k, line) in lines.iter_mut().enumerate() {
        if k > 0 && ends(k - 1) {
            before = None;
        }
        read.push(set.line(line, before, after[k]));
        before = line.text.chars().rfind(|c| is_letter(*c)).or(before);
    }
    read
}

/// The numbers of a text that turn round when something else stands before
/// them, in the lines that [`keep_as_seen`] has put in order; `read` is what it
/// answered. The text runs `way`, and ends after the lines that `ends` names.
/// One of several groups is followed by those of its groups that turn round by
/// themselves: they are all that is left of it when another is taken out.
pub fn seen_numbers(
    lines: &[TextLine],
    read: &[Option<AsRead>],
    way: Direction,
    ends: impl Fn(usize) -> bool,
) -> Vec<SeenNumber> {
    let signs = TextLine::signs(lines);
    let set = Set { way, signs };
    let mut before = None;
    let mut out = vec![];
    for (k, line) in lines.iter().enumerate() {
        if k > 0 && ends(k - 1) {
            before = None;
        }
        let chars: Vec<char> = line.text.chars().collect();
        if chars.len() != line.spans.len() {
            before = chars.into_iter().rfind(|c| is_letter(*c)).or(before);
            continue;
        }
        let read = read.get(k).and_then(Option::as_ref);
        let mut at = 0;
        while let Some(c) = chars.get(at) {
            if is_letter(*c) {
                before = Some(*c);
                at += 1;
                continue;
            }
            let of_it = chars[at..].iter().take_while(|c| !is_letter(**c)).count();
            let part = &chars[at..at + of_it];
            let numbers = (of_it <= LONGEST).then(|| numbers_in(part));
            for number in numbers.into_iter().flatten() {
                let number = at + number.start..at + number.end;
                let its: Vec<Placed> = (number.clone())
                    .map(|k| Placed {
                        read: read
                            .and_then(|read| read.get(k))
                            .copied()
                            .unwrap_or((k, chars[k])),
                        ..placed(&chars, &line.spans, k)
                    })
                    .collect();
                // Arabic figures run one way after every letter.
                if its.iter().all(|one| bidi_class(one.c) != BidiClass::EN) {
                    continue;
                }
                let groups = its.chunk_by(|a, b| a.inked() && b.inked());
                let mut from = number.start;
                let mut its_groups = vec![];
                for group in groups {
                    let group_at = from..from + group.len();
                    from = group_at.end;
                    if group_at != number {
                        its_groups.push((group_at, group));
                    }
                }
                let whole = [(number, &its[..])].into_iter();
                for (at, its) in whole.chain(its_groups) {
                    let [after_arabic, after_latin, first] = set.wherever(its, before);
                    if after_arabic != after_latin || after_latin != first {
                        out.push(SeenNumber {
                            line: k,
                            at,
                            after_arabic,
                            after_latin,
                            first,
                        });
                    }
                }
            }
            at += of_it;
        }
    }
    out
}

impl Set {
    fn line(
        &self,
        line: &mut TextLine,
        before: Option<char>,
        after: Option<char>,
    ) -> Option<AsRead> {
        let chars: Vec<char> = line.text.chars().collect();
        if chars.len() != line.spans.len() {
            return None;
        }
        let elsewhere = |c: char| Letter { c, middle: None };
        let (mut before, after) = (before.map(elsewhere), after.map(elsewhere));
        let here = |k: usize| Letter {
            c: chars[k],
            middle: Some(placed(&chars, &line.spans, k).middle()),
        };
        // Where its letters stand, from the left.
        let mut letters: Vec<f32> = (line.spans.iter().zip(&chars))
            .filter(|(_, c)| is_letter(**c) && !is_mark_or_control(**c))
            .map(|(span, _)| (span.0 + span.1) / 2.0)
            .collect();
        letters.sort_by(f32::total_cmp);
        let mut out: Option<Vec<Placed>> = None;
        let mut at = 0;
        while at < chars.len() {
            if is_letter(chars[at]) {
                before = Some(here(at));
                at += 1;
                continue;
            }
            let of_it = chars[at..].iter().take_while(|c| !is_letter(**c)).count();
            let to = at + of_it;
            let digits = chars[at..to].iter().any(|c| is_digit(*c));
            if digits && (2..=LONGEST).contains(&of_it) {
                let part: Vec<Placed> = (at..to).map(|k| placed(&chars, &line.spans, k)).collect();
                let after = (to < chars.len()).then(|| here(to)).or(after);
                if let Some(new) = self.kept(&part, (before, after), &letters) {
                    let all = || (0..chars.len()).map(|k| placed(&chars, &line.spans, k));
                    let out = out.get_or_insert_with(|| all().collect());
                    out[at..to].copy_from_slice(&new);
                }
            }
            at = to;
        }
        let out = out?;
        line.text = out.iter().map(|placed| placed.c).collect();
        line.spans = out.iter().map(|placed| placed.span).collect();
        Some(out.iter().map(|placed| placed.read).collect())
    }

    /// What to type for a number to be seen as it is after an Arabic letter,
    /// after another one, and with none before it. `before` is the one it
    /// follows now, and there it is typed as it is.
    fn wherever(&self, number: &[Placed], before: Option<char>) -> [String; 3] {
        let after = |letter: Option<char>| {
            let letter = letter.map(|c| Letter { c, middle: None });
            (self.kept(number, (letter, None), &[])).unwrap_or_else(|| number.to_vec())
        };
        // From the left a date stands as it is seen. But «0134 555 050» is seen
        // with its last group first only because its text runs from the right,
        // and is shown as it was typed once "Tel" takes the place of «هاتف»:
        // what blanks part follows in the order in which it is read.
        let from_the_left = number.iter().map(|one| Placed {
            c: one.seen,
            ..*one
        });
        let mut read: Vec<Placed> = from_the_left.collect();
        read.sort_by_key(|one| one.read.0);
        for group in read.chunk_by_mut(|a, b| a.inked() && b.inked()) {
            group.sort_by(|a, b| a.middle().total_cmp(&b.middle()));
        }
        let first = match self.way {
            Direction::Rtl => after(None),
            Direction::Ltr => read.clone(),
        };
        let mut all = [after(Some('\u{627}')), read, first];
        all[match before.map(bidi_class) {
            Some(BidiClass::AL) => 0,
            Some(BidiClass::L) => 1,
            _ => 2,
        }] = number.to_vec();
        all.map(|typed| typed.iter().map(|one| one.c).collect())
    }

    /// What stands between two letters, or a letter and an end, in the order in
    /// which it is seen as it is; nothing when it is in that order, or when
    /// there is none. `letters` is where those of its line stand, from the left.
    fn kept(&self, part: &[Placed], beside: Beside, letters: &[f32]) -> Option<Vec<Placed>> {
        // What reaches over a letter does not stand between two. A line that was
        // read in another order than it was typed in has such signs, "501(c)3"
        // among Arabic words, from its 3; what was made of them was worse.
        let reaches_over_one = |range: &Range<usize>| {
            let inked = part[range.clone()].iter().filter(|one| one.inked());
            let (from, to) = (inked.map(Placed::middle))
                .fold((f32::MAX, f32::MIN), |(from, to), at| {
                    (from.min(at), to.max(at))
                });
            letters.partition_point(|at| *at <= from) < letters.partition_point(|at| *at < to)
        };
        // First beside its letters; then by itself, for a line whose words are
        // not where they are expected.
        let alone = |letter: Option<Letter>| letter.map(|of| Letter { middle: None, ..of });
        for beside in [beside, (alone(beside.0), alone(beside.1))] {
            if self.is_seen(part, beside) {
                return None;
            }
            let ranges = (ranges(part).into_iter()).filter(|range| !reaches_over_one(range));
            let mut tries = ranges.flat_map(|range| {
                self.orders(&part[range.clone()]).map(|order| {
                    let mut all = part.to_vec();
                    all[range.clone()].copy_from_slice(&order);
                    all
                })
            });
            if let Some(found) = tries.find(|order| self.is_seen(order, beside)) {
                return Some(found);
            }
        }
        None
    }

    /// The orders that numbers which are seen so can have been typed in.
    fn orders(&self, part: &[Placed]) -> [Vec<Placed>; 3] {
        let mut seen = part.to_vec();
        seen.sort_by(|a, b| a.middle().total_cmp(&b.middle()));
        // The numbers in it, each with the signs that join its digits: by
        // the rules a hyphen does so only where no Arabic letter is before it.
        let joins = |c: char, hyphens: bool| match bidi_class(c) {
            BidiClass::CS => true,
            BidiClass::ES => hyphens,
            _ => false,
        };
        let digit = |k: usize| seen.get(k).is_some_and(|placed| is_digit(placed.c));
        let from_the_right = |hyphens: bool| {
            let one = |k: usize| {
                let c = seen[k].c;
                let signed = self.signs == Signs::Right && bidi_class(c) == BidiClass::ET;
                digit(k) || k > 0 && digit(k - 1) && (signed || joins(c, hyphens) && digit(k + 1))
            };
            let places: Vec<usize> = (0..seen.len()).collect();
            let units = places.chunk_by(|a, b| one(*a) && one(*b));
            let turned = units.rev().flatten().map(|k| Placed {
                c: match one(*k) {
                    true => seen[*k].c,
                    false => mirror_bracket(seen[*k].seen),
                },
                ..seen[*k]
            });
            turned.collect::<Vec<Placed>>()
        };
        let as_seen = |placed: &Placed| Placed {
            c: placed.seen,
            ..*placed
        };
        let from_the_left = seen.iter().map(as_seen).collect();
        [from_the_right(false), from_the_right(true), from_the_left]
    }

    /// Whether what stands between two letters is seen as it is when it is set
    /// in this order.
    fn is_seen(&self, part: &[Placed], (before, after): Beside) -> bool {
        let letter = |of: Letter| {
            let middle = of.middle;
            (of.c, of.c, middle)
        };
        // What is set, what is seen of it, and where, when that matters.
        let all: Vec<(char, char, Option<f32>)> = (before.into_iter().map(letter))
            .chain((part.iter()).map(|one| (one.c, one.seen, one.inked().then(|| one.middle()))))
            .chain(after.into_iter().map(letter))
            .collect();
        let text: String = all.iter().map(|(c, ..)| c).collect();
        let places: Vec<usize> = text.char_indices().map(|(at, _)| at).collect();
        let mut last = f32::MIN;
        let levels = Levels::of(&text, Some(self.way), self.signs);
        levels.runs(0..text.len()).into_iter().all(|run| {
            let rtl = run.direction == Direction::Rtl;
            let from = places.partition_point(|place| *place < run.range.start);
            let to = places.partition_point(|place| *place < run.range.end);
            let mut those: Vec<&(char, char, Option<f32>)> = all[from..to].iter().collect();
            if rtl {
                those.reverse();
            }
            those.into_iter().all(|(c, seen, middle)| {
                let Some(middle) = *middle else {
                    return true;
                };
                let shown = match rtl {
                    true => mirror_bracket(*c),
                    false => *c,
                };
                let follows = middle >= last - SLACK;
                last = middle;
                follows && shown == *seen
            })
        })
    }
}

/// What of a part may be in another order: its digits with what is between
/// them, then with more and more of the signs at either side. Blanks at its
/// ends stay where they are.
fn ranges(part: &[Placed]) -> Vec<Range<usize>> {
    let Some(from) = part.iter().position(|one| is_digit(one.c)) else {
        return vec![];
    };
    let to = part.iter().rposition(|one| is_digit(one.c)).unwrap_or(from);
    let inked = |k: &usize| part[*k].inked();
    let starts = [from].into_iter().chain((0..from).rev().filter(inked));
    let starts: Vec<usize> = starts.take(1 + SIGNS_BESIDE).collect();
    let ends = [to].into_iter().chain((to + 1..part.len()).filter(inked));
    let ends: Vec<usize> = ends.take(1 + SIGNS_BESIDE).collect();
    let mut ranges: Vec<(usize, Range<usize>)> = (starts.iter().enumerate())
        .flat_map(|(i, from)| (ends.iter().enumerate()).map(move |(j, to)| (i + j, *from..to + 1)))
        .collect();
    ranges.sort_by_key(|(signs, _)| *signs);
    ranges.into_iter().map(|(_, range)| range).collect()
}

/// The numbers that stand between two letters. Groups of digits with one blank
/// between two are one number, as those of a telephone number are; what a comma,
/// a full stop or a sign by itself parts is not. One with a percent sign or a
/// sign of money is left as every program sets it: the side of that sign hangs
/// on the letters beside it too.
fn numbers_in(part: &[char]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = vec![];
    // Where a word has to begin that goes on with the last number.
    let mut goes_on = None;
    let mut from = 0;
    for word in part.chunk_by(|a, b| a.is_whitespace() == b.is_whitespace()) {
        let at = from;
        from += word.len();
        if word[0].is_whitespace() {
            continue;
        }
        let first = word.iter().position(|c| is_digit(*c));
        let last = word.iter().rposition(|c| is_digit(*c));
        let signed = word.iter().any(|c| bidi_class(*c) == BidiClass::ET);
        let (Some(first), Some(last), false) = (first, last, signed) else {
            goes_on = None;
            continue;
        };
        let more = goes_on == Some(at) && word[..first].iter().all(|c| opens(*c));
        match out.last_mut().filter(|_| more) {
            Some(number) => number.end = at + last + 1,
            None => out.push(at + first..at + last + 1),
        }
        goes_on = (word[last + 1..].iter().all(|c| closes(*c))).then_some(from + 1);
    }
    // With the bracket whose other half is in it, and a plus or a minus.
    for number in &mut out {
        let (mut open, mut lacks) = (0usize, false);
        for c in &part[number.clone()] {
            open += usize::from(opens(*c));
            if closes(*c) {
                lacks |= open == 0;
                open = open.saturating_sub(1);
            }
        }
        let sign = |c: char| bidi_class(c) == BidiClass::ES;
        let before = |number: &Range<usize>| number.start.checked_sub(1).map(|k| part[k]);
        if lacks && before(number).is_some_and(opens) {
            number.start -= 1;
        }
        if before(number).is_some_and(sign) {
            number.start -= 1;
        }
        let after = |number: &Range<usize>| part.get(number.end).copied();
        if open > 0 && after(number).is_some_and(closes) {
            number.end += 1;
        }
        if after(number).is_some_and(sign) {
            number.end += 1;
        }
    }
    out
}

/// A character of a line, with what is seen of it. A bracket stands beside what
/// it holds: where that is tells which way it faces.
fn placed(chars: &[char], spans: &[(f32, f32)], k: usize) -> Placed {
    let c = chars[k];
    let mut out = Placed {
        c,
        seen: c,
        span: spans[k],
        read: (k, c),
    };
    if mirror_bracket(c) != c {
        let of = |k: Option<usize>| -> Option<f32> {
            let k = k.filter(|k| chars.get(*k).is_some_and(|c| !c.is_whitespace()))?;
            spans.get(k).map(|span| (span.0 + span.1) / 2.0)
        };
        let next = of(Some(k + 1)).map(|next| next < out.middle());
        let last = of(k.checked_sub(1)).map(|last| last > out.middle());
        let from_the_right = match opens(c) {
            true => next.or(last),
            false => last.or(next),
        };
        if from_the_right == Some(true) {
            out.seen = mirror_bracket(c);
        }
    }
    out
}

fn opens(c: char) -> bool {
    matches!(c, '(' | '[' | '{' | '<' | '«' | '‹' | '⟨')
}

fn closes(c: char) -> bool {
    mirror_bracket(c) != c && !opens(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line that is read as `read`, and seen as `seen` from the left. No
    /// digit is in it twice: each character is the one of its kind that is
    /// nearest to the one before it.
    fn line(read: &str, seen: &str) -> TextLine {
        let mut places: Vec<(usize, char)> = seen.chars().enumerate().collect();
        let mut last = match is_letter(places[0].1) && places[0].1.is_ascii() {
            true => 0,
            false => places.len(),
        };
        let mut place = |c: char| {
            let near = |at: &usize| places[*at].0.abs_diff(last);
            let of_it = (0..places.len()).filter(|at| {
                let seen = places[*at].1;
                seen == c || seen == mirror_bracket(c)
            });
            last = places.remove(of_it.min_by_key(near).unwrap()).0;
            (10.0 * last as f32, 10.0 * last as f32 + 10.0)
        };
        TextLine {
            text: read.to_string(),
            x: 0.0,
            y: 0.0,
            width: 10.0 * seen.chars().count() as f32,
            height: 10.0,
            direction: Direction::Rtl,
            spans: read.chars().map(&mut place).collect(),
            turned: None,
        }
    }

    /// What Edit takes for the text of some lines, and whether it is another
    /// than they are read as.
    fn kept(mut lines: Vec<TextLine>, way: Direction, ends: bool) -> (Vec<String>, bool) {
        let read = keep_as_seen(&mut lines, way, |_| ends);
        let turned = read.iter().any(Option::is_some);
        (lines.into_iter().map(|line| line.text).collect(), turned)
    }

    #[test]
    fn a_number_is_taken_in_the_order_that_is_seen_as_it_is() {
        // As it is read, as it is seen from the left, as Edit takes it.
        for (read, seen, taken) in [
            (
                "من 12-34-5678 هنا",
                "انه 12-34-5678 نم",
                "من 5678-34-12 هنا",
            ),
            ("من 12 - 34 هنا", "انه 12 - 34 نم", "من 34 - 12 هنا"),
            ("من (3-7) هنا", "انه (3-7) نم", "من (7-3) هنا"),
            ("من 5- هنا", "انه 5- نم", "من -5 هنا"),
            ("من ١٢-٣٤ هنا", "انه ١٢-٣٤ نم", "من ٣٤-١٢ هنا"),
            // These are seen as they are already.
            (
                "من 5678-34-12 هنا",
                "انه 12-34-5678 نم",
                "من 5678-34-12 هنا",
            ),
            (
                "من 12/34/5678 هنا",
                "انه 12/34/5678 نم",
                "من 12/34/5678 هنا",
            ),
            ("من 12:34 هنا", "انه 12:34 نم", "من 12:34 هنا"),
            ("من 1,234.56 هنا", "انه 1,234.56 نم", "من 1,234.56 هنا"),
            ("من AB-12 هنا", "انه AB-12 نم", "من AB-12 هنا"),
            // No Arabic letter is before this one.
            ("12-34-5678 هنا", "انه 12-34-5678", "12-34-5678 هنا"),
        ] {
            let (now, turned) = kept(vec![line(read, seen)], Direction::Rtl, false);
            assert_eq!((now[0].as_str(), turned), (taken, read != taken), "{read}");
        }
        for (read, seen, taken) in [
            (
                "Ask خالد 5678-34-12 now",
                "Ask 5678-34-12 دلاخ now",
                "Ask خالد 12-34-5678 now",
            ),
            (
                "Ask خالد 5678-34-12, now",
                "Ask 5678-34-12 دلاخ, now",
                "Ask خالد 12-34-5678, now",
            ),
            (
                "Ask خالد (5678-34-12) now",
                "Ask (5678-34-12) دلاخ now",
                "Ask خالد (12-34-5678) now",
            ),
            (
                "Ask me 12-34-5678 now",
                "Ask me 12-34-5678 now",
                "Ask me 12-34-5678 now",
            ),
        ] {
            let (now, turned) = kept(vec![line(read, seen)], Direction::Ltr, false);
            assert_eq!((now[0].as_str(), turned), (taken, read != taken), "{read}");
        }
    }

    /// A line that was read in another order than it was typed in has signs that
    /// are not where their neighbours are. What is made of those is worse.
    #[test]
    fn what_reaches_over_a_letter_stays_as_it_is_read() {
        let read = "من 3)501(c هنا";
        let (now, turned) = kept(vec![line(read, "انه 501(c)3 نم")], Direction::Rtl, false);
        assert_eq!((now[0].as_str(), turned), (read, false));
    }

    /// The numbers of a line that is read and seen so, as Edit has them: each
    /// as it is typed, and after an Arabic letter, after another one and with
    /// none before it.
    fn numbers(read: &str, seen: &str, way: Direction) -> Vec<[String; 4]> {
        let mut lines = vec![line(read, seen)];
        let was = keep_as_seen(&mut lines, way, |_| false);
        let text: Vec<char> = lines[0].text.chars().collect();
        (seen_numbers(&lines, &was, way, |_| false).into_iter())
            .map(|number| {
                let typed = text[number.at].iter().collect();
                [typed, number.after_arabic, number.after_latin, number.first]
            })
            .collect()
    }

    #[test]
    fn a_number_is_typed_to_be_seen_as_it_is_after_every_letter() {
        let (rtl, ltr) = (Direction::Rtl, Direction::Ltr);
        for (read, seen, way, all) in [
            // As it is read; as it is seen from the left; each of its numbers.
            (
                "من 12-34-5678 هنا",
                "انه 12-34-5678 نم",
                rtl,
                vec![["5678-34-12", "5678-34-12", "12-34-5678", "12-34-5678"]],
            ),
            (
                "من 5678-34-12 هنا",
                "انه 12-34-5678 نم",
                rtl,
                vec![["5678-34-12", "5678-34-12", "12-34-5678", "12-34-5678"]],
            ),
            (
                "Ask خالد 5678-34-12 now",
                "Ask 5678-34-12 دلاخ now",
                ltr,
                vec![["12-34-5678", "12-34-5678", "5678-34-12", "5678-34-12"]],
            ),
            (
                "of 12-34 خالد",
                "of 12-34 دلاخ",
                ltr,
                vec![["12-34", "34-12", "12-34", "12-34"]],
            ),
            // With its brackets and its plus.
            (
                "من (3-7) هنا",
                "انه (3-7) نم",
                rtl,
                vec![["7-3", "7-3", "3-7", "3-7"]],
            ),
            (
                "من +96-5 هنا",
                "انه 5-96+ نم",
                rtl,
                vec![["+96-5", "+96-5", "5-96+", "+5-96"]],
            ),
            // Groups of it that turn round by themselves come after it. From the
            // left they follow each other as they are read.
            (
                "من 12 345-678 هنا",
                "انه 678-345 12 نم",
                rtl,
                vec![
                    ["12 345-678", "12 345-678", "12 678-345", "12 678-345"],
                    ["345-678", "345-678", "678-345", "678-345"],
                ],
            ),
            // Two numbers, and a sign between them that is of neither.
            (
                "من 12-34 - 56-78 هنا",
                "انه 78-56 - 34-12 نم",
                rtl,
                vec![
                    ["12-34", "12-34", "34-12", "34-12"],
                    ["56-78", "56-78", "78-56", "78-56"],
                ],
            ),
            // These are seen the same wherever they stand, or as every program
            // has them: a sign that joins, a blank, the figures of Arabic, %.
            ("من 12/34/5678 هنا", "انه 12/34/5678 نم", rtl, vec![]),
            ("من 12 345 678 هنا", "انه 678 345 12 نم", rtl, vec![]),
            ("من ١٢-٣٤ هنا", "انه ٣٤-١٢ نم", rtl, vec![]),
            ("من 12%-34% هنا", "انه %34-%12 نم", rtl, vec![]),
            ("من 12 هنا", "انه 12 نم", rtl, vec![]),
        ] {
            assert_eq!(numbers(read, seen, way), all, "{read}");
        }
    }

    #[test]
    fn what_is_typed_for_a_number_hangs_on_the_letter_before_it() {
        let number = SeenNumber {
            line: 0,
            at: 0..1,
            after_arabic: "arabic".into(),
            after_latin: "latin".into(),
            first: "first".into(),
        };
        for (before, way, typed) in [
            ("بتاريخ ", Direction::Rtl, "arabic"),
            ("Date of بتاريخ (", Direction::Ltr, "arabic"),
            ("بتاريخ Date: ", Direction::Rtl, "latin"),
            ("שלום ", Direction::Rtl, "first"),
            ("", Direction::Rtl, "first"),
            ("", Direction::Ltr, "latin"),
            // Only in its own line.
            ("بتاريخ\n12 ", Direction::Rtl, "first"),
        ] {
            let before: Vec<char> = before.chars().collect();
            assert_eq!(number.typed_after(&before, way), typed, "{before:?}");
        }
    }

    #[test]
    fn the_other_end_of_a_number() {
        for (word, turned) in [
            ("2026-05-14", Some("14-05-2026")),
            ("(011-456),", Some("(456-011),")),
            ("10:30–11:45", Some("11:45–10:30")),
            ("10:30", None),
            ("2026", None),
            ("A4-12", None),
            ("-", None),
        ] {
            let word: Vec<char> = word.chars().collect();
            let order = from_its_other_end(&word);
            let order = order.map(|order| order.iter().map(|k| word[*k]).collect::<String>());
            assert_eq!(order.as_deref(), turned, "{word:?}");
        }
    }

    /// Where each of its characters stands goes with it.
    #[test]
    fn a_number_in_another_order_stands_where_it_stood() {
        let mut lines = vec![line("من 12-34-5678 هنا", "انه 12-34-5678 نم")];
        keep_as_seen(&mut lines, Direction::Rtl, |_| false);
        let again = line("من 5678-34-12 هنا", "انه 12-34-5678 نم");
        assert_eq!(lines[0].spans, again.spans);
    }

    /// A number at the beginning of a line follows the letters before it, when
    /// the line goes on with their sentence.
    #[test]
    fn a_line_that_goes_on_has_the_letters_before_it() {
        let lines = || vec![line("حتى", "ىتح"), line("12-34-5678 هنا", "انه 12-34-5678")];
        let goes_on = kept(lines(), Direction::Rtl, false);
        assert_eq!(goes_on, (vec!["حتى".into(), "5678-34-12 هنا".into()], true));
        let begins = kept(lines(), Direction::Rtl, true);
        assert_eq!(begins, (vec!["حتى".into(), "12-34-5678 هنا".into()], false));
    }

    /// Where nobody knows where its characters stand, and in a run of figures
    /// without an end, a line is left as it is read.
    #[test]
    fn what_is_not_known_or_has_no_end_stays() {
        let mut unknown = line("من 12-34-5678 هنا", "انه 12-34-5678 نم");
        unknown.spans.clear();
        assert!(!kept(vec![unknown], Direction::Rtl, false).1);
        let figures = "1-".repeat(LONGEST);
        let read = format!("من {figures}");
        let long = TextLine {
            spans: vec![(0.0, 1.0); read.chars().count()],
            text: read,
            ..line("من", "نم")
        };
        assert!(!kept(vec![long], Direction::Rtl, false).1);
    }
}
