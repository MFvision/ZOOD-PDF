//! Which way a number was set that stands by itself: in a cell of a table, on a
//! line, before the words of an item.
//!
//! "055 555 1234" in a cell of an Arabic table is seen as "1234 555 055", for
//! its groups follow one another from the right there (UAX #9). A program that
//! sets its numbers from the left, as those for sheets do, shows the same cell
//! as "055 555 1234". The number tells the two apart, or nothing does, and then
//! it runs as its row does.

use crate::bidi::Direction;
use crate::extract::{classify, Class, PositionedGlyph, Told};
use crate::guests::is_arabic_digit;
use std::cmp::Ordering;
use std::ops::{Range, RangeInclusive};
use unicode_bidi::{bidi_class, BidiClass};

/// How many digits a telephone number has.
const TELEPHONE: RangeInclusive<usize> = 9..=15;
/// What is longer than this is no number, and is not looked at.
const LONGEST: usize = 80;

fn is_digit(c: char) -> bool {
    c.is_ascii_digit() || is_arabic_digit(c)
}

/// Whether a sign makes one number of the digits on both sides of it, where no
/// Arabic letter is before them (UAX #9, W4).
fn joins(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::CS | BidiClass::ES)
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
    match groups[..] {
        [_] => None,
        [one, "-" | "–" | "—", other] => range(one, other),
        _ => telephone_from(&groups).or_else(|| {
            let (one, other) = (groups.iter(), groups.iter().rev());
            one_end(is_in_thousands(one), is_in_thousands(other))
        }),
    }
}

/// Says of the numbers of a page that are drawn in one go, the blanks and the
/// signs between their groups with them, that they run from the left: in a text
/// from the right a program that knows which way text runs draws each group by
/// itself. `drawn_in` is the text object that each letter is drawn in. A page
/// where one holds Arabic words and numbers was laid out as it is seen, and says
/// nothing.
pub fn tell_those_drawn_in_one_go(glyphs: &mut [PositionedGlyph], drawn_in: &[u32]) {
    if glyphs.len() != drawn_in.len() {
        return;
    }
    let mut found: Vec<Range<usize>> = vec![];
    let mut from = 0;
    for object in drawn_in.chunk_by(|a, b| a == b) {
        let range = from..from + object.len();
        from = range.end;
        let of_it = &glyphs[range.clone()];
        let texts = || of_it.iter().filter_map(|glyph| glyph.text.as_deref());
        let has = |class| texts().any(|text| text.chars().any(|c| classify(c) == class));
        let (arabic, latin, number) = (has(Class::Rtl), has(Class::Ltr), has(Class::Num));
        if arabic && (latin || number) {
            return;
        }
        if arabic || latin || !number || of_it.len() > LONGEST {
            continue;
        }
        let level = (of_it.windows(2)).all(|two| two[0].x <= two[1].x && two[0].y == two[1].y);
        let seen: String = texts().collect();
        // What a sign joins is one number in any text, and is drawn in one go in
        // any: "06/13/2021" says nothing.
        let parted = seen.split(|c: char| !is_digit(c) && !joins(c));
        let groups = parted.filter(|group| group.contains(is_digit));
        // One that tells that it begins at its right end was laid out as it is
        // seen.
        if level && groups.count() > 1 && way_of(&seen) != Some(Direction::Rtl) {
            found.push(range);
        }
    }
    for (range, text) in found.into_iter().zip(Told::A_NUMBER..) {
        for glyph in &mut glyphs[range] {
            let direction = Direction::Ltr;
            glyph.told.get_or_insert(Told { text, direction });
        }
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

/// At which end of these groups of digits, as they are seen from the left, a
/// telephone number begins, where the one is more of a beginning than the other.
/// Its last group may begin with a 0 too, or be "0000".
pub(crate) fn telephone_from(groups: &[&str]) -> Option<Direction> {
    let digits = groups.iter().flat_map(|group| group.chars());
    let digits = digits.filter(char::is_ascii_digit).count();
    if !TELEPHONE.contains(&digits) {
        return None;
    }
    let (left, right) = (
        begins_a_telephone(groups.iter().copied(), digits),
        begins_a_telephone(groups.iter().rev().copied(), digits),
    );
    match left.0.cmp(&right.0) {
        Ordering::Greater => Some(Direction::Ltr),
        Ordering::Less => Some(Direction::Rtl),
        Ordering::Equal if left.0 == 0 => None,
        // The first group is the shorter one: "050 555 0555".
        Ordering::Equal => one_end(left.1 < right.1, left.1 > right.1),
    }
}

/// How much a telephone number of so many digits can begin with these groups,
/// and how many digits the first of them has. 2: as those of the countries
/// around do ("050", "011", "0100", "9200", "800"), or with a country's own
/// ("00966", "966"). 1: with another 0. 0: it does not.
fn begins_a_telephone<'a>(mut groups: impl Iterator<Item = &'a str>, digits: usize) -> (u8, usize) {
    let mut next = || groups.next().unwrap_or_default().trim_start_matches('(');
    let first = next();
    let end = first.find(|c: char| !c.is_ascii_digit());
    let first = &first[..end.unwrap_or(first.len())];
    let one_of = |all: &[&str]| all.iter().any(|of| first.starts_with(of));
    let known = match digits {
        9 => first == "9200" || first == "920" && next().starts_with('0'),
        10 => one_of(&["05", "07"]) || first == "800" || first.len() == 3 && one_of(&["01"]),
        11 => one_of(&["010", "011", "012", "015", "07"]),
        12 => one_of(&["966", "971"]),
        _ => false,
    };
    let zeros = first.len() - first.trim_start_matches('0').len();
    let sure = match zeros {
        _ if known => 2,
        1 | 2 if first.len() > zeros => zeros as u8,
        _ => 0,
    };
    (sure, first.len())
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
            // The last group of these begins with a 0 as well.
            "055 555 0123",
            "011 465 0555",
            "(011) 465 0134",
            "00966 50 555 0134",
            "020 7946 0134",
            "0100 555 0134",
            "9200 01234",
            "920 012 345",
            "800 244 0134",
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
            "0300 555 0400",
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

    /// What the numbers of a page come out as with each of `texts` drawn in an
    /// object of its own, one after the other: a letter for each that says it
    /// runs from the left.
    fn told(texts: &[&str]) -> Vec<String> {
        let mut glyphs = vec![];
        let mut drawn_in = vec![];
        for (k, text) in texts.iter().enumerate() {
            for c in text.chars() {
                drawn_in.push(k as u32);
                glyphs.push(PositionedGlyph {
                    x: 5.0 * glyphs.len() as f32,
                    y: 50.0,
                    angle: 0.0,
                    size: 10.0,
                    advance: 5.0,
                    text: Some(c.to_string()),
                    gid: 0,
                    font: 0,
                    typed: false,
                    told: None,
                });
            }
        }
        tell_those_drawn_in_one_go(&mut glyphs, &drawn_in);
        let of = |k: usize| {
            let of_it = glyphs.iter().zip(&drawn_in);
            let of_it = of_it.filter(|(glyph, by)| **by == k as u32 && glyph.told.is_some());
            of_it.filter_map(|(glyph, _)| glyph.text.clone()).collect()
        };
        (0..texts.len()).map(of).collect()
    }

    #[test]
    fn a_number_drawn_in_one_go_with_its_blanks_runs_from_the_left() {
        let card = "1234 5678 9012 3456";
        assert_eq!(told(&["رقم البطاقة", card]), ["", card]);
        // Each group by itself, as they are drawn in a text from the right.
        assert_eq!(told(&["050", " ", "555", " ", "0134"]), [""; 5]);
        // One that tells that it begins at its right end, and no groups.
        assert_eq!(told(&["1234 555 055", "12500", "- -"]), [""; 3]);
        // A date alone on its line is one number in a text from the right too, and so
        // is a telephone number with hyphens: they stand as the lines about them do.
        let joined = ["06/13/2021", "2026-05-14", "14:30", "050-555-0134"];
        assert_eq!(told(&joined), [""; 4]);
        let parted = ["(011) 465-0134", "3 - 5"];
        assert_eq!(told(&parted), parted);
        // Not where a page is drawn as it is seen, its Arabic with its numbers.
        assert_eq!(told(&[card, "2026 ماع"]), ["", ""]);
        // Nor beside a Latin word, which says which way they run.
        assert_eq!(told(&["PO 4500 012"]), [""]);
        tell_those_drawn_in_one_go(&mut [], &[1]);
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
