//! The numbers of a line that stand from the left on the page, where a program
//! that is given the line's text would have them from the right.
//!
//! No hyphen and no blank joins digits that follow an Arabic letter (UAX #9), so
//! "14-05-2026" in an Arabic sentence is shown as "2026-05-14" by whoever sets the
//! words again, as Word does with a file made from the page (row L129,
//! 2027-01-01). What is set again has to say which numbers run from the left.
use crate::bidi::{Direction, Levels, Signs};
use crate::extract::TextLine;
use std::ops::Range;
use unicode_bidi::{bidi_class, BidiClass};

/// A number with its signs and blanks is no longer than this.
const LONGEST: usize = 200;
/// Signs before the first digit that are taken for its own: "(+".
const MOST_BEFORE: usize = 3;
/// How far to the left of the one before it, in points, a sign may stand that
/// is seen after it: letters are set that close.
const SLACK: f32 = 0.01;

fn is_digit(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::EN | BidiClass::AN)
}

/// A plus, a minus, a percent or a currency sign.
fn is_sign(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::ES | BidiClass::ET)
}

fn is_letter(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::L | BidiClass::R | BidiClass::AL)
}

/// Those numbers, each by its characters in the line's text.
pub fn numbers_from_the_left(line: &TextLine) -> Vec<Range<usize>> {
    let chars: Vec<char> = line.text.chars().collect();
    let arabic = |c: &char| matches!(bidi_class(*c), BidiClass::R | BidiClass::AL);
    // Numbers alone may be the cell of an Arabic table.
    let plain = chars.iter().any(|c| is_letter(*c)) && !chars.iter().any(arabic);
    let plain = plain && line.direction == Direction::Ltr;
    if plain || chars.len() != line.spans.len() {
        return vec![];
    }
    let at = |k: usize| (line.spans[k].0 + line.spans[k].1) / 2.0;
    let mut out = vec![];
    let mut k = 0;
    while k < chars.len() {
        if !is_digit(chars[k]) {
            k += 1;
            continue;
        }
        // As far as it goes on to the right, up to a digit, a sign close
        // after one, or the end of a bracket that began in it.
        let (mut last, mut to, mut open) = (at(k), k + 1, 0);
        for (j, &c) in chars.iter().enumerate().take(k + LONGEST).skip(k + 1) {
            if c.is_whitespace() {
                continue;
            }
            if is_letter(c) || at(j) < last - SLACK {
                break;
            }
            last = at(j);
            let close = to == j;
            match c {
                '(' => open += 1,
                ')' if open > 0 => {
                    open -= 1;
                    to = if close { j + 1 } else { to };
                }
                c if is_digit(c) || is_sign(c) && close => to = j + 1,
                _ => {}
            }
        }
        let from = begin(&chars, &at, k, to);
        if turns(&chars[from..to], line.direction) {
            out.push(from..to);
        }
        k = to;
    }
    out
}

/// Where the number whose first digit is the `k`th begins: with the signs that
/// stand close on its left, and the bracket that ends in it.
fn begin(chars: &[char], at: &impl Fn(usize) -> f32, k: usize, to: usize) -> usize {
    let ends = chars[k..to].iter().filter(|c| **c == ')').count();
    let begins = chars[k..to].iter().filter(|c| **c == '(').count();
    let mut from = k;
    while from > 0 && k - from < MOST_BEFORE && at(from - 1) <= at(from) + SLACK {
        let c = chars[from - 1];
        // What is between two numbers belongs to neither.
        let after_one = from > 1 && is_digit(chars[from - 2]);
        if is_sign(c) && !after_one || c == '(' && ends > begins {
            from -= 1;
        } else {
            break;
        }
    }
    from
}

/// Whether a number is seen in another order where it stands after an Arabic
/// word. That word may be in the line before, so it is always asked.
fn turns(number: &[char], way: Direction) -> bool {
    let text: String = ['ا', ' '].iter().chain(number).collect();
    let before = text.len() - number.iter().map(|c| c.len_utf8()).sum::<usize>();
    let levels = Levels::of(&text, Some(way), Signs::Left);
    let mut next = before;
    for run in levels.runs(before..text.len()) {
        let one = text[run.range.clone()].chars().count() == 1;
        if run.range.start != next || run.direction == Direction::Rtl && !one {
            return true;
        }
        next = run.range.end;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The numbers found in a line that is read as `read`, each character as
    /// wide as the next and seen where it is in `seen`, from the left. A
    /// character that is there twice is the nearest to the one before it.
    fn found(read: &str, seen: &str) -> Vec<String> {
        let seen: Vec<char> = seen.chars().collect();
        let mut taken = vec![false; seen.len()];
        let mut last = 0i64;
        let spans = read.chars().map(|c| {
            let free = (0..seen.len()).filter(|k| seen[*k] == c && !taken[*k]);
            let k = free.min_by_key(|k| (*k as i64 - last).abs()).expect("seen");
            (taken[k], last) = (true, k as i64);
            (k as f32, k as f32 + 1.0)
        });
        let line = TextLine {
            text: read.into(),
            x: 0.0,
            y: 0.0,
            width: seen.len() as f32,
            height: 12.0,
            direction: Direction::Rtl,
            spans: spans.collect(),
            turned: None,
        };
        let chars: Vec<char> = read.chars().collect();
        let numbers = numbers_from_the_left(&line).into_iter();
        numbers.map(|r| chars[r].iter().collect()).collect()
    }

    #[test]
    fn a_number_that_stands_from_the_left_is_found() {
        assert_eq!(found("يوم 14-05-2026", "14-05-2026 موي"), ["14-05-2026"]);
        assert_eq!(
            found("جوال +966 50 123", "+966 50 123 لاوج"),
            ["+966 50 123"]
        );
        assert_eq!(found("جوال (011) 465", "(011) 465 لاوج"), ["(011) 465"]);
        assert_eq!(found("بلغ 15%", "15% غلب"), ["15%"]);
    }

    #[test]
    fn one_that_is_seen_so_anyway_is_left_alone() {
        for (read, seen) in [
            ("يوم 14/05/2026", "14/05/2026 موي"),
            ("بلغ 1,250.50", "1,250.50 غلب"),
            ("يوم 2026-05-14", "14-05-2026 موي"),
            ("بلغ 15%", "%15 غلب"),
            ("جوال 050 123", "123 050 لاوج"),
        ] {
            assert_eq!(found(read, seen), Vec::<String>::new(), "{read}");
        }
    }
}
