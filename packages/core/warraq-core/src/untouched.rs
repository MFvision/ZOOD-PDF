//! The numbers of a text that nobody touched, where other words take the place
//! of those round them.
//!
//! Which way the parts of "2026-05-14" run hangs on the letter before it, so a
//! number turned round when the word before it was deleted or translated (L129,
//! 2027-01-01). The box a person types in knows which of its letters they
//! touched, and hands over its text as it is to be set. Whoever hands over
//! nothing but a new text is asked nothing: what is the same in both has stayed.
use warraq_text::{Direction, SeenNumber};

use crate::carry::longest_common;

/// What a text is compared by, as places among its characters: a word, a number
/// with the signs in it, any other sign.
fn parts_of(text: &[char]) -> Vec<std::ops::Range<usize>> {
    let blank = |c: &char| c.is_whitespace();
    let digit = |c: &char| c.is_numeric();
    let letter = |c: &char| !blank(c) && !digit(c) && !c.is_ascii_punctuation() && !is_sign(*c);
    let mut out = vec![];
    let mut at = 0;
    while let Some(c) = text.get(at) {
        let rest = &text[at..];
        let long = if blank(c) {
            at += 1;
            continue;
        } else if digit(c) {
            let whole = rest.iter().take_while(|c| !blank(c) && !letter(c)).count();
            rest[..whole].iter().rposition(digit).map_or(1, |k| k + 1)
        } else if letter(c) {
            rest.iter().take_while(|c| letter(c)).count()
        } else {
            1
        };
        out.push(at..at + long);
        at += long;
    }
    out
}

/// Whether a character is neither a letter nor a mark on one, nor a digit.
fn is_sign(c: char) -> bool {
    !c.is_alphanumeric() && !warraq_text::is_mark_or_control(c)
}

/// `new` in the place of `old`, with each of these numbers of `old` that nobody
/// touched typed so that it is seen as it was. `new` runs `way`.
pub(crate) fn with_its_numbers(
    old: &str,
    numbers: &[(usize, SeenNumber)],
    new: &str,
    way: Direction,
) -> String {
    let (was, mut now): (Vec<char>, Vec<char>) = (old.chars().collect(), new.chars().collect());
    let (before, after) = (parts_of(&was), parts_of(&now));
    let stayed = longest_common(before.len(), after.len(), |o, n| {
        was[before[o].clone()] == now[after[n].clone()]
    });
    // Another text altogether was typed with its numbers: as they are meant.
    let words = |text: &[char], parts: &[std::ops::Range<usize>]| {
        let letters = |part: &&std::ops::Range<usize>| text[part.start].is_alphabetic();
        parts.iter().filter(letters).count()
    };
    let kept = stayed
        .iter()
        .any(|(o, _)| was[before[*o].start].is_alphabetic());
    if !kept && words(&now, &after) > 1 && words(&was, &before) > 1 {
        return new.to_string();
    }
    let mut to: Vec<Option<usize>> = vec![None; was.len()];
    for (o, n) in stayed {
        for (from, at) in before[o].clone().zip(after[n].clone()) {
            to[from] = Some(at);
        }
    }
    let mut done = 0;
    for (from, number) in numbers {
        let its = *from..*from + number.at.len();
        // A group of a number that stayed whole.
        if its.start < done {
            continue;
        }
        let Some(at) = to.get(*from).copied().flatten() else {
            continue;
        };
        let whole = its.clone().zip(at..).all(|(from, at)| match was.get(from) {
            Some(c) if c.is_whitespace() => now.get(at).is_some_and(|c| c.is_whitespace()),
            _ => to.get(from) == Some(&Some(at)),
        });
        if whole {
            let typed = number.typed_after(&now[..at], way).to_string();
            for (place, c) in now[at..].iter_mut().zip(typed.chars()) {
                *place = c;
            }
            done = its.end;
        }
    }
    now.into_iter().collect()
}
