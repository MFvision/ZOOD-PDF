//! Second copies of words, drawn to look like a shadow or like bold.
//!
//! Chrome writes a title with a soft shadow (CSS `text-shadow`) as a blurred
//! picture, then the whole title in no strength, moved by the shadow's
//! distance, then the title itself; a hard shadow as a second copy one can
//! see, in the shadow's colour; two shadows as two. Other programs draw words
//! twice, a hair apart, for bold. Read as they come, the letters of both
//! copies stood side by side on one line: "AAnnnnuuaall rreeppoorrtt".
//!
//! A copy is told by its letters, all of them moved the same way and less
//! than the words are long: words that are there twice because they were
//! typed twice stand beside one another or a line apart.
use std::collections::HashMap;

use crate::extract::PositionedGlyph;
use crate::normalize::is_mark_or_control;

/// How far a copy's letters may stand from where the others' say, as a part
/// of the letters' size.
const ASTRAY: f32 = 0.03;
/// How far a copy is moved at most, as a part of the letters' size: two
/// copies one can see, or two that nobody does; and one that nobody sees of
/// one that is seen. The same words a line down are at least a size away.
const MOVED: f32 = 0.6;
const MOVED_UNSEEN: f32 = 0.9;
/// The same for a single letter that is drawn twice. Two of a letter in a row
/// stand further apart, pulled together as they may be ("جج").
const MOVED_ONE: f32 = 0.1;
/// And for a mark: the dots of a letter can be marks of their own.
const MOVED_MARK: f32 = 0.03;
/// Letters compared for each letter of a page, and for a page at most: one
/// made of a million letters in one place is not read for ever. Past it, the
/// copies found so far are left out and the rest is read as it is drawn.
const COMPARED_FOR_EACH: usize = 400;
const MAX_COMPARED: usize = 40_000_000;
/// Copies looked at, before and after a space, for how far it may be moved:
/// of two shadows each has its own.
const NEAREST: usize = 8;
/// How many glyphs before and after a space its own copy is looked for.
const BESIDE: usize = 400;

/// For each glyph, in the order they are drawn, the one it is a second copy
/// of: never a copy itself, so that one of each is always left.
///
/// `unseen` says which are drawn so that nobody sees them (in no strength, or
/// invisible): of two copies it is the one left out, and otherwise the one
/// drawn first, which is under the other. Only glyphs of the same `part` of
/// the page are copies of one another: a form field's value is none of the
/// page's words.
pub fn second_copies(
    glyphs: &[PositionedGlyph],
    unseen: &[bool],
    part: impl Fn(usize) -> u64,
) -> Vec<Option<usize>> {
    let mut of: Vec<Option<usize>> = vec![None; glyphs.len()];
    let hidden = |i: usize| unseen.get(i).copied().unwrap_or(false);
    let said = |i: usize| glyphs[i].text.as_deref().unwrap_or_default();
    // Glyphs that say the same, from the top of the page down.
    let mut same: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, g) in glyphs.iter().enumerate() {
        let placed = [g.x, g.y, g.size, g.angle].iter().all(|v| v.is_finite());
        if placed && g.size > 0.0 {
            same.entry(said(i)).or_default().push(i);
        }
    }
    for group in same.values_mut() {
        group.sort_by(|a, b| glyphs[*a].y.total_cmp(&glyphs[*b].y));
    }
    let mut left = (glyphs.len().saturating_mul(COMPARED_FOR_EACH)).min(MAX_COMPARED);
    let mut first = 0;
    while first < glyphs.len() && left > 0 {
        let g = &glyphs[first];
        let reach = MOVED_UNSEEN * g.size * std::f32::consts::SQRT_2;
        let group = match same.get(said(first)) {
            Some(group) if of[first].is_none() && g.size > 0.0 => group.as_slice(),
            _ => &[],
        };
        let from = group.partition_point(|i| glyphs[*i].y < g.y - reach);
        let near = group[from..]
            .iter()
            .take_while(|i| glyphs[**i].y <= g.y + reach);
        let mut longest: Option<(usize, usize)> = None;
        for &second in near {
            left = left.saturating_sub(1);
            if second <= first || of[second].is_some() || (glyphs[second].x - g.x).abs() > reach {
                continue;
            }
            let length = copied(glyphs, first, second, &part, &of, &mut left);
            if longest.is_none_or(|(most, _)| length > most)
                && is_copy(glyphs, first, second, length, hidden(first), hidden(second))
            {
                longest = Some((length, second));
            }
            if left == 0 {
                break;
            }
        }
        let Some((length, second)) = longest else {
            first += 1;
            continue;
        };
        for k in 0..length {
            let (under, over) = (first + k, second + k);
            if hidden(over) && !hidden(under) {
                of[over] = Some(under);
            } else {
                of[under] = Some(over);
            }
        }
        // Where these are the ones kept, there may be a third copy of them:
        // they are looked at again.
        if of[first].is_some() {
            first += length;
        }
    }
    to_the_kept(&mut of);
    left_behind(glyphs, &mut of, &part);
    to_the_kept(&mut of);
    // A space that nobody sees is one of the unseen words' beside it. Left
    // alone where those are copies, or have been redacted, it parted the
    // words that are seen.
    let unseen_word =
        |i: usize, of: &[Option<usize>]| hidden(i) && of[i].is_none() && !said(i).trim().is_empty();
    for i in 0..glyphs.len() {
        if !hidden(i) || of[i].is_some() || said(i).is_empty() || !said(i).trim().is_empty() {
            continue;
        }
        let beside = [i.checked_sub(1), (i + 1 < glyphs.len()).then_some(i + 1)];
        let beside = || beside.iter().flatten().copied();
        // One on the line of the words beside it parts those: some programs
        // draw every space so.
        let on_their_line = |k: usize| {
            let (a, b) = (&glyphs[i], &glyphs[k]);
            let (s, c) = a.angle.sin_cos();
            of[k].is_none() && ((b.x - a.x) * s + (b.y - a.y) * c).abs() <= ASTRAY * a.size
        };
        if !beside().any(|k| unseen_word(k, &of) || on_their_line(k)) {
            of[i] = beside()
                .map(|k| of[k].unwrap_or(k))
                .find(|k| *k != i && of[*k].is_none() && !hidden(*k));
        }
    }
    of
}

/// Of three copies one is a copy of another that is one itself: each is made
/// one of the copy that is kept.
fn to_the_kept(of: &mut [Option<usize>]) {
    for i in 0..of.len() {
        let mut kept = of[i];
        while let Some(next) = kept.and_then(|k| of[k]) {
            kept = Some(next);
        }
        // So that a long row of copies is walked once.
        let mut at = i;
        while let Some(next) = of[at] {
            of[at] = kept;
            at = next;
        }
    }
}

/// Leaves out what is moved just as the copies drawn beside it are. Chrome
/// draws the words and numbers of an Arabic line, and each space between two
/// numbers, one after the other, each with its own shadow. Alone, a space or a
/// single figure does not say that it is a copy: "055 555 5555" kept two of
/// each space, and a search, and a redaction, missed the number.
fn left_behind(glyphs: &[PositionedGlyph], of: &mut [Option<usize>], part: &impl Fn(usize) -> u64) {
    let placed = |g: &PositionedGlyph| {
        g.size > 0.0 && [g.x, g.y, g.size, g.angle].iter().all(|v| v.is_finite())
    };
    // The copies found by their own letters: how far they are moved is sure.
    let sure: Vec<usize> = (0..of.len()).filter(|i| of[*i].is_some()).collect();
    let mut left = MAX_COMPARED;
    for i in 0..glyphs.len() {
        if of[i].is_some() {
            continue;
        }
        let g = &glyphs[i];
        if !placed(g) {
            continue;
        }
        // The dots drawn before a letter that is a copy, and those before the
        // one it is a copy of.
        if let Some(letter) = of.get(i + 1).copied().flatten() {
            let (copy, kept) = (&glyphs[i + 1], &glyphs[letter]);
            let moved = (kept.x - copy.x, kept.y - copy.y);
            let twin = letter.checked_sub(1).filter(|&j| {
                j != i
                    && of[j].is_none()
                    && marks_of_one(g, &glyphs[j], moved)
                    && part(j) == part(i)
            });
            if twin.is_some() {
                of[i] = twin;
                continue;
            }
        }
        if !known(g) || left == 0 {
            continue;
        }
        let stroke = g.text.as_deref().unwrap_or_default().chars().all(is_stroke);
        let place = sure.partition_point(|k| *k < i);
        let before = sure[..place].iter().rev().take(NEAREST);
        let after = sure[place..].iter().take(NEAREST);
        let mut tried: Vec<(f32, f32)> = vec![];
        let twin = before.chain(after).find_map(|&k| {
            let (copy, kept) = (&glyphs[k], &glyphs[of[k]?]);
            let (s, c) = g.angle.sin_cos();
            let (dx, dy) = (kept.x - copy.x, kept.y - copy.y);
            let other_size = (copy.size - g.size).abs() > 0.02 * g.size;
            let again = |(x, y): &(f32, f32)| (x - dx).hypot(y - dy) <= ASTRAY * g.size / 2.0;
            if other_size || tried.iter().any(again) {
                return None;
            }
            // Moved along the line, one may be the next of two that are both
            // meant; moved off it as the copies nearest are, it is none.
            if (dx * s + dy * c).abs() <= MOVED_MARK * g.size {
                let (x, y) = (copy.x - g.x, copy.y - g.y);
                let on_their_line = (x * s + y * c).abs() <= ASTRAY * g.size;
                let itself = stroke || dx.hypot(dy) <= g.advance.max(0.0) / 2.0;
                if !on_their_line || !itself {
                    return None;
                }
            }
            tried.push((dx, dy));
            let (x, y) = (g.x + dx, g.y + dy);
            left = left.saturating_sub(2 * BESIDE);
            (i.saturating_sub(BESIDE)..(i + BESIDE).min(glyphs.len())).find(|&j| {
                let other = &glyphs[j];
                j != i
                    && of[j].is_none()
                    && other.text == g.text
                    && (other.size - g.size).abs() <= 0.02 * g.size
                    && (other.x - x).abs() <= ASTRAY * g.size
                    && (other.y - y).abs() <= ASTRAY * g.size
                    && part(j) == part(i)
            })
        });
        of[i] = twin;
    }
}

/// Whether it is known what a glyph says.
fn known(g: &PositionedGlyph) -> bool {
    g.text
        .as_deref()
        .is_some_and(|t| !t.is_empty() && !t.contains('\u{FFFD}'))
}

/// What a line is drawn of, or stretched with: one stands on part of the
/// next, as the kashidas of a justified line do ("علــى").
fn is_stroke(c: char) -> bool {
    c.is_whitespace() || "\u{0640}_-\u{2013}\u{2014}.\u{2026}\u{00B7}=|".contains(c)
}

/// Whether two glyphs can be the same dots or vowel of a letter, one in each
/// copy of it that is moved so: marks both, or not known what they say.
fn marks_of_one(a: &PositionedGlyph, b: &PositionedGlyph, (dx, dy): (f32, f32)) -> bool {
    let mark = |g: &PositionedGlyph| {
        let said = g.text.as_deref().unwrap_or_default();
        !known(g) || said.chars().all(is_mark_or_control)
    };
    let near = (b.x - a.x - dx).hypot(b.y - a.y - dy) <= a.size;
    mark(a) && mark(b) && near && (a.size - b.size).abs() <= 0.02 * a.size
}

/// How many glyphs from `first` on are drawn again from `second` on, each
/// moved as the first of them is.
fn copied(
    glyphs: &[PositionedGlyph],
    first: usize,
    second: usize,
    part: &impl Fn(usize) -> u64,
    of: &[Option<usize>],
    left: &mut usize,
) -> usize {
    let (a, b) = (&glyphs[first], &glyphs[second]);
    let (dx, dy, slack) = (b.x - a.x, b.y - a.y, ASTRAY * a.size);
    let again = |k: usize| -> bool {
        let (i, j) = (first + k, second + k);
        let (Some(a), Some(b)) = (glyphs.get(i), glyphs.get(j)) else {
            return false;
        };
        i < second
            && of[i].is_none()
            && of[j].is_none()
            && a.text == b.text
            && (known(a) || (a.font, a.gid) == (b.font, b.gid))
            && (a.size - b.size).abs() <= 0.02 * a.size
            && (a.angle - b.angle).abs() <= 0.01
            && (b.x - a.x - dx).abs() <= slack
            && (b.y - a.y - dy).abs() <= slack
            && part(i) == part(j)
    };
    // Chrome draws a letter's dots and vowels from one font in one copy and as
    // pictures in the other, and then they say something else, or nothing, and
    // may start elsewhere. Between letters that are copies they are the same.
    let same_mark = |k: usize| {
        let (i, j) = (first + k, second + k);
        k > 0
            && known(&glyphs[first])
            && i < second
            && of[i].is_none()
            && of.get(j).is_some_and(Option::is_none)
            && marks_of_one(&glyphs[i], &glyphs[j], (dx, dy))
            && part(i) == part(j)
    };
    let length = (0..)
        .take_while(|&k| again(k) || (same_mark(k) && again(k + 1)))
        .count();
    *left = left.saturating_sub(length);
    length
}

/// Whether `length` glyphs drawn again are a second copy, and not the same
/// words typed twice.
fn is_copy(
    glyphs: &[PositionedGlyph],
    first: usize,
    second: usize,
    length: usize,
    under_unseen: bool,
    over_unseen: bool,
) -> bool {
    let own = &glyphs[first..first + length];
    let stroke = |g: &PositionedGlyph| g.text.as_ref().is_none_or(|t| t.chars().all(is_stroke));
    let mark = |g: &PositionedGlyph| {
        let text = g.text.as_deref().unwrap_or_default();
        text.chars().all(is_mark_or_control)
    };
    if own.iter().all(stroke) {
        return false;
    }
    let (a, b) = (&glyphs[first], &glyphs[second]);
    let (s, c) = a.angle.sin_cos();
    let along = |x: f32, y: f32| x * c - y * s;
    let across = |x: f32, y: f32| x * s + y * c;
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let (on, down) = (along(dx, dy).abs() / a.size, across(dx, dy).abs() / a.size);
    // How long the words are along their line.
    let start = own.iter().map(|g| along(g.x, g.y)).fold(f32::MAX, f32::min);
    let end = own
        .iter()
        .map(|g| along(g.x, g.y) + g.advance.max(0.0))
        .fold(f32::MIN, f32::max);
    let half = (end - start) / a.size / 2.0;
    let of_one_seen = under_unseen != over_unseen;
    let most = if of_one_seen { MOVED_UNSEEN } else { MOVED };
    if own.iter().all(mark) {
        return on <= MOVED_MARK && down <= MOVED_MARK;
    }
    if length == 1 && !of_one_seen {
        // Two lines written over one another have letters in the same place.
        if a.font == b.font && a.gid != b.gid {
            return false;
        }
        return on <= MOVED_ONE.min(half.max(MOVED_MARK)) && down <= MOVED_ONE;
    }
    on <= most.min(half.max(MOVED_MARK)) && down <= most
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Letters half their size wide, from `x` on.
    fn word(text: &str, x: f32, y: f32) -> Vec<PositionedGlyph> {
        text.chars()
            .enumerate()
            .map(|(k, c)| PositionedGlyph {
                x: x + 5.0 * k as f32,
                y,
                angle: 0.0,
                size: 10.0,
                advance: 5.0,
                text: Some(c.to_string()),
                gid: c as u32,
                font: 0,
                typed: false,
                told: None,
            })
            .collect()
    }

    fn left(glyphs: &[PositionedGlyph], unseen: &[bool]) -> Vec<usize> {
        let of = second_copies(glyphs, unseen, |_| 0);
        let kept = |i: &usize| of[*i].is_none();
        for twin in of.iter().flatten() {
            assert!(of[*twin].is_none(), "a copy of a copy");
        }
        (0..glyphs.len()).filter(kept).collect()
    }

    #[test]
    fn the_copy_that_is_seen_or_on_top_is_kept() {
        let twice = [word("total", 0.0, 0.0), word("total", 1.0, 1.0)].concat();
        assert_eq!(left(&twice, &[]), [5, 6, 7, 8, 9]);
        let mut unseen = vec![true; 5];
        unseen.resize(10, false);
        assert_eq!(left(&twice, &unseen), [5, 6, 7, 8, 9]);
        unseen.reverse();
        assert_eq!(left(&twice, &unseen), [0, 1, 2, 3, 4]);
    }

    #[test]
    fn of_three_copies_one_is_kept() {
        let thrice = [
            word("a11b", 3.0, 3.0),
            word("a11b", 1.0, 1.0),
            word("a11b", 0.0, 0.0),
        ]
        .concat();
        assert_eq!(left(&thrice, &[]), [8, 9, 10, 11]);
        let first_seen: Vec<bool> = (0..12).map(|i| i >= 4).collect();
        assert_eq!(left(&thrice, &first_seen), [0, 1, 2, 3]);
    }

    #[test]
    fn a_space_nobody_sees_goes_with_the_words_beside_it() {
        // Left of a title's copy when its words were redacted.
        let page = [word(" ", 3.0, 3.0), word("2026", 5.0, 0.0)].concat();
        assert_eq!(left(&page, &[true]), [1, 2, 3, 4]);
        // A scan's words, and a space that is seen.
        let scan = word("a b", 0.0, 0.0);
        assert_eq!(left(&scan, &[true; 3]), [0, 1, 2]);
        assert_eq!(left(&page, &[]), [0, 1, 2, 3, 4]);
        let between = [
            word("a", 0.0, 0.0),
            word(" ", 5.0, 0.0),
            word("b", 10.0, 0.0),
        ]
        .concat();
        assert_eq!(left(&between, &[false, true]), [0, 1, 2]);
    }

    #[test]
    fn typed_twice_is_no_copy() {
        for text in ["1111", "....", "haha", "ll"] {
            let all: Vec<usize> = (0..text.len()).collect();
            assert_eq!(left(&word(text, 0.0, 0.0), &[]), all, "{text}");
        }
        // A kashida over part of the next.
        let mut stretched = word("عـــى", 0.0, 0.0);
        for (k, x) in [0.0, 5.0, 5.9, 6.8, 11.8].into_iter().enumerate() {
            stretched[k].x = x;
        }
        assert_eq!(left(&stretched, &[]), [0, 1, 2, 3, 4]);
        let lines = [word("0.00", 0.0, 0.0), word("0.00", 0.0, 10.0)].concat();
        assert_eq!(left(&lines, &[]).len(), 8);
        assert_eq!(left(&lines, &[true; 8]).len(), 8);
        assert_eq!(left(&lines, &[true, true, true, true]).len(), 8);
    }

    #[test]
    fn words_of_another_part_of_the_page_are_no_copies() {
        let twice = [word("total", 0.0, 0.0), word("total", 1.0, 1.0)].concat();
        let of = second_copies(&twice, &[], |i| u64::from(i >= 5));
        assert!(of.iter().all(Option::is_none));
    }

    /// Letters all in one place, and rows of one letter closer than the
    /// letters are wide, are told apart in good time.
    #[test]
    fn a_page_of_one_letter_is_read_in_good_time() {
        let started = std::time::Instant::now();
        let heap: Vec<_> = (0..200_000).flat_map(|_| word("x", 0.0, 0.0)).collect();
        assert!(!left(&heap, &[]).is_empty());
        let row: Vec<_> = (0..200_000)
            .flat_map(|k| word("x", k as f32 * 0.02, 0.0))
            .collect();
        assert!(!left(&row, &[]).is_empty());
        assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    }

    /// Glyphs moved by `dx`, `dy`.
    fn moved(glyphs: &[PositionedGlyph], dx: f32, dy: f32) -> Vec<PositionedGlyph> {
        let mut glyphs = glyphs.to_vec();
        for g in &mut glyphs {
            g.x += dx;
            g.y += dy;
        }
        glyphs
    }

    fn said(glyphs: &[PositionedGlyph]) -> String {
        let of = second_copies(glyphs, &[], |_| 0);
        assert!(of.iter().flatten().all(|k| of[*k].is_none()), "{of:?}");
        let kept = glyphs.iter().zip(&of).filter(|(_, of)| of.is_none());
        kept.map(|(g, _)| g.text.as_deref().unwrap_or("?"))
            .collect()
    }

    #[test]
    fn a_space_or_a_figure_goes_with_the_copies_beside_it() {
        let parts = [
            word("055", 0.0, 50.0),
            word(" ", 15.0, 50.0),
            word("7", 20.0, 50.0),
            word(" ", 25.0, 50.0),
            word("555", 30.0, 50.0),
        ];
        // One shadow, and three, each part with its own before it.
        for shadows in [1, 3] {
            let drawn: Vec<_> = (parts.iter())
                .flat_map(|part| {
                    (0..=shadows)
                        .rev()
                        .flat_map(|k| moved(part, 1.5 * k as f32, 1.5 * k as f32))
                })
                .collect();
            assert_eq!(said(&drawn), "055 7 555", "{shadows}");
        }
    }

    #[test]
    fn two_of_a_letter_beside_copies_moved_along_the_line_stay() {
        // Bold by a copy a little further on, and then "ll" as far apart.
        let bold = word("Total", 0.0, 50.0);
        let mut drawn = bold.clone();
        drawn.extend(moved(&bold, 2.0, 0.0));
        let mut thin = word("l", 30.0, 50.0);
        thin[0].advance = 2.0;
        drawn.extend(thin.clone());
        drawn.extend(moved(&thin, 2.0, 0.0));
        assert_eq!(said(&drawn), "Totalll");
    }

    #[test]
    fn the_dots_of_a_copy_may_say_something_else() {
        let mut over = word("\u{0641}\u{0307}\u{0645}", 0.0, 50.0);
        let under = moved(&over, 1.0, 1.0);
        over[1].text = None;
        over[1].x += 3.0;
        let drawn: Vec<_> = under.into_iter().chain(over).collect();
        assert_eq!(said(&drawn), "\u{0641}?\u{0645}");
        // Before the first letter too.
        let mut over = word("\u{0307}\u{0641}\u{0645}", 0.0, 50.0);
        let under = moved(&over, 1.0, 1.0);
        over[0].text = Some("\u{20db}".into());
        let drawn: Vec<_> = under.into_iter().chain(over).collect();
        assert_eq!(said(&drawn), "\u{20db}\u{0641}\u{0645}");
    }
}
