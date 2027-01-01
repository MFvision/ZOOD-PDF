//! Which way a number was set that stands by itself: in a cell of a table, on a
//! line, before the words of an item.
//!
//! "055 555 1234" in a cell of an Arabic table is seen as "1234 555 055", for
//! its groups follow one another from the right there (UAX #9). A program that
//! sets its numbers from the left, as those for sheets do, shows the same cell
//! as "055 555 1234". The number tells the two apart, or nothing does, and then
//! it runs as its row does.

use crate::bidi::Direction;
use crate::guests::is_arabic_digit;
use std::ops::RangeInclusive;

/// How many digits a telephone number has.
const TELEPHONE: RangeInclusive<usize> = 9..=15;
/// What is longer than this is no number, and is not looked at.
const LONGEST: usize = 80;

fn is_digit(c: char) -> bool {
    c.is_ascii_digit() || is_arabic_digit(c)
}

/// Which way the number is set that is seen as `seen` from the left, where it
/// tells that itself.
pub(crate) fn way_of(seen: &str) -> Option<Direction> {
    let seen: Vec<char> = seen.trim().chars().take(LONGEST + 1).collect();
    if seen.len() > LONGEST {
        return None;
    }
    let digits = seen.iter().filter(|c| is_digit(**c)).count();
    let telephone = TELEPHONE.contains(&digits);
    if let Some(way) = country(&seen).filter(|_| telephone) {
        return Some(way);
    }
    // Groups of the digits of Arabic follow one another from the right in any
    // text.
    if seen.iter().any(|c| is_arabic_digit(*c)) {
        return None;
    }
    let seen: String = seen.into_iter().collect();
    let groups: Vec<&str> = seen.split_whitespace().collect();
    let (&left, &right) = groups.first().zip(groups.last())?;
    match groups[..] {
        [_] => None,
        [one, "-" | "–" | "—", other] => range(one, other),
        _ => telephone
            .then(|| one_end(begins_a_telephone(left), begins_a_telephone(right)))
            .flatten()
            .or_else(|| {
                let (one, other) = (groups.iter(), groups.iter().rev());
                one_end(is_in_thousands(one), is_in_thousands(other))
            }),
    }
}

/// Whether what is seen begins with a minus: "-5". In a text from the right
/// that is how "5-" is seen.
pub(crate) fn begins_with_a_minus(seen: &str) -> bool {
    let mut seen = seen.trim().chars();
    matches!(seen.next(), Some('-' | '\u{2212}')) && seen.next().is_some_and(is_digit)
}

/// The end at which a number begins, where only one of the two can be it.
fn one_end(left: bool, right: bool) -> Option<Direction> {
    match (left, right) {
        (true, false) => Some(Direction::Ltr),
        (false, true) => Some(Direction::Rtl),
        _ => None,
    }
}

/// The + of a country stands before its digits.
fn country(seen: &[char]) -> Option<Direction> {
    let digit = |k: Option<usize>| k.and_then(|k| seen.get(k)).is_some_and(|c| is_digit(*c));
    let plus = seen.iter().position(|c| *c == '+')?;
    one_end(digit(Some(plus + 1)), digit(plus.checked_sub(1)))
}

/// A telephone number begins with one 0 or two: "055", "(011)", "00966". Its
/// last group may be "0000".
fn begins_a_telephone(group: &str) -> bool {
    let group = group.trim_start_matches('(');
    let after = group.trim_start_matches('0');
    matches!(group.len() - after.len(), 1 | 2) && after.starts_with(|c: char| c.is_ascii_digit())
}

/// "1 250 000.50": groups of three after the first, which begins with no 0.
fn is_in_thousands<'a>(groups: impl Iterator<Item = &'a &'a str>) -> bool {
    let all = |group: &str| !group.is_empty() && group.chars().all(|c| c.is_ascii_digit());
    let mut groups = groups.peekable();
    let first = groups
        .next()
        .is_some_and(|first| all(first) && first.len() <= 3 && !first.starts_with('0'));
    first && groups.peek().is_some() && {
        let mut whole = true;
        while let Some(group) = groups.next() {
            let (thousand, rest) = group.split_at_checked(3).unwrap_or((group, ""));
            let cents = rest.strip_prefix(['.', ',']).is_some_and(all);
            let last = groups.peek().is_none();
            whole &= thousand.len() == 3 && all(thousand) && (rest.is_empty() || last && cents);
        }
        whole
    }
}

/// "10 - 20" goes up, and so do hours and days.
fn range(one: &str, other: &str) -> Option<Direction> {
    let (one, other) = (value(one)?, value(other)?);
    if one.len() != other.len() {
        return None;
    }
    one_end(one < other, one > other)
}

/// What a number comes to, its greatest part first: an hour and its minutes, the
/// year, the month and the day.
fn value(text: &str) -> Option<Vec<u32>> {
    if text.contains([':', '/']) {
        let parts = text.split([':', '/']).map(|part| part.parse().ok());
        let mut parts: Vec<u32> = parts.collect::<Option<_>>()?;
        if parts.len() == 3 && parts.last().is_some_and(|year| *year > 31) {
            parts.reverse();
        }
        return Some(parts);
    }
    let text = text.replace(',', "");
    let (whole, cents) = text.split_once('.').unwrap_or((&text, "0"));
    let cents = format!("{cents:0<4}");
    Some(vec![whole.parse().ok()?, cents.get(..4)?.parse().ok()?])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Direction::{Ltr, Rtl};

    /// How groups of Western digits are seen in a text from the right.
    fn from_right(text: &str) -> String {
        let seen = |group: &str| match group.strip_prefix('+') {
            Some(rest) => format!("{rest}+"),
            None => group.to_string(),
        };
        let groups: Vec<String> = text.split(' ').rev().map(seen).collect();
        groups.join(" ")
    }

    #[test]
    fn a_number_tells_at_which_end_it_begins() {
        for number in [
            "055 555 1234",
            "(011) 465 0000",
            "011 465-0000",
            "00966 55 123 4567",
            "+966 55 123 4567",
            "1 000 000",
            "1 250 000.50",
            "100 050",
            "10 - 20",
            "1,000 – 1,500.75",
            "9:30 - 14:00",
            "25/2/2027 - 3/3/2027",
            "2026 - 2027",
        ] {
            assert_eq!(way_of(number), Some(Ltr), "{number}");
            let seen = from_right(number);
            assert_eq!(way_of(&seen), Some(Rtl), "{number}, seen {seen}");
        }
    }

    #[test]
    fn a_number_that_is_one_from_either_end_says_nothing() {
        for number in [
            "",
            "12",
            "055-555-1234",
            "1010 2020 3030",
            "8000 123 456",
            "055 555 0123",
            "123 456",
            "120 / 80",
            "3 × 4",
            "2 + 3 = 5",
            "15 / 3 / 2027",
            "10 - 10",
            "9 - 1/2/2027",
            "a - b",
            "- - -",
            "1 - 99999999999",
            "٠٥٥ ٥٥٥ ١٢٣٤",
            "٥ - ٧",
            "+3",
            "1.2.3 - 1.2.4",
        ] {
            assert_eq!(way_of(number), None, "{number}");
        }
        assert_eq!(way_of(&"1 000 ".repeat(40)), None);
    }

    #[test]
    fn the_sign_of_a_country_and_a_minus_stand_before_their_digits() {
        assert_eq!(way_of("+٤٥٦٧ ١٢٣ ٥٥ ٩٦٦"), Some(Ltr));
        assert_eq!(way_of("٤٥٦٧ ١٢٣ ٥٥ ٩٦٦+"), Some(Rtl));
        for (seen, is) in [
            ("-5", true),
            (" -1,250.75", true),
            ("−٥", true),
            ("5-", false),
            ("- 5", false),
            ("-", false),
            ("", false),
        ] {
            assert_eq!(begins_with_a_minus(seen), is, "{seen}");
        }
    }
}
