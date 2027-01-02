//! Numbers and brackets beside words of the other script.
//!
//! Latin words and numbers run from left to right within an Arabic line, and a
//! number typed before such words is seen on the other side of them: "25 GB" as
//! "GB 25", "2026, Apple" as "Apple ,2026" (UAX #9: after an Arabic letter a
//! number goes with what was typed before it, after a Latin one with that). A
//! number that was typed after them is seen there too, "Windows 11" for one, so
//! the line alone does not tell which it was. What stands between the two and
//! beside them does, and where it does not, the Latin words are read first.

use crate::bidi::Direction;
use crate::extract::{units_from_clusters, Class, Unit};
use crate::numbers;
use std::ops::Range;

/// Parts of a line looked at beside a number or for the end of a bracket, at
/// most.
const MAX_LOOK: usize = 200;

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/// What sizes are given in, and hours: always after their number.
const MEASURES: [&str; 58] = [
    "KB", "MB", "GB", "TB", "PB", "kb", "mb", "gb", "tb", "Kb", "Mb", "Gb", "Tb", "kB", "Kbps",
    "Mbps", "Gbps", "bit", "bits", "byte", "bytes", "Hz", "kHz", "MHz", "GHz", "kg", "KG", "Kg",
    "mg", "km", "KM", "Km", "cm", "CM", "mm", "MM", "ml", "kW", "kWh", "mAh", "MP", "px", "dpi",
    "fps", "rpm", "pcs", "inch", "inches", "seconds", "mins", "minutes", "hrs", "hours", "days",
    "weeks", "months", "years", "users",
];
const HALVES_OF_DAY: [&str; 4] = ["AM", "PM", "am", "pm"];

/// The sign that a part of a line is, if it is one.
fn sign(unit: &Unit) -> Option<char> {
    let alone = unit.class == Class::Neutral && unit.chars.len() == 1;
    unit.chars
        .first()
        .copied()
        .filter(|c| alone && !c.is_whitespace())
}

pub(crate) fn blank(unit: &Unit) -> bool {
    unit.chars.iter().all(|c| c.is_whitespace())
}

/// The numbers of a right-to-left line that stand after an Arabic letter, and
/// so are read from there whatever signs they have beside them.
pub(crate) fn after_arabic(units: &[Unit]) -> Vec<bool> {
    let mut arabic = false;
    let mut out = vec![false; units.len()];
    for (k, unit) in units.iter().enumerate().rev() {
        match unit.class {
            Class::Rtl => {
                let of = |c: &char| unicode_bidi::bidi_class(*c) == unicode_bidi::BidiClass::AL;
                arabic = unit.chars.iter().any(of);
            }
            Class::Ltr => arabic = false,
            Class::Num => out[k] = arabic,
            Class::Neutral => {}
        }
    }
    out
}

/// Whether it is one of the digits of Arabic itself (UAX #9 class AN). They go
/// with Arabic words, never with Latin ones.
pub(crate) fn is_arabic_digit(c: char) -> bool {
    ('\u{0660}'..='\u{0669}').contains(&c)
}

pub(crate) fn has_arabic_digit(unit: &Unit) -> bool {
    unit.chars.iter().any(|c| is_arabic_digit(*c))
}

/// Whether the part `k` is a sign that is written after its number, and the
/// number on its right stands `after` an Arabic letter, or is in the digits of
/// Arabic: "15%" is seen as "%15" there.
pub(crate) fn ends_its_number(units: &[Unit], k: usize, after: bool) -> bool {
    let after = after || units.get(k + 1).is_some_and(has_arabic_digit);
    after && sign(&units[k]).is_some_and(|c| "%٪‰°".contains(c))
}

/// Whether the number after a gap in a right-to-left line is read before what
/// is in Latin letters on the left of the gap.
pub(crate) fn number_goes_first(units: &[Unit], gap: &Range<usize>) -> bool {
    units[gap.end].class == Class::Num
        && (is_a_day(units, gap)
            || is_a_size(units, gap)
            || is_a_heat(units, gap)
            || is_closed_by_a_sign(units, gap)
            || is_beside_an_arabic_word(units, gap))
}

/// The letters or digits right before `end`, as they are seen.
fn word_before(units: &[Unit], end: usize, class: Class) -> (usize, String) {
    let of = units[..end].iter().rev().take(MAX_LOOK);
    let from = end - of.take_while(|unit| unit.class == class).count();
    let word = units[from..end].iter().flat_map(|unit| &unit.chars);
    (from, word.collect())
}

fn number_after(units: &[Unit], from: usize) -> (usize, String) {
    let of = units[from..].iter().take(MAX_LOOK);
    let to = from + of.take_while(|unit| unit.class == Class::Num).count();
    let word = units[from..to].iter().flat_map(|unit| &unit.chars);
    (to, word.collect())
}

/// "12 March 2026" is seen as "March 2026 12": nobody writes a date so.
fn is_a_day(units: &[Unit], gap: &Range<usize>) -> bool {
    let (from, year) = word_before(units, gap.start, Class::Num);
    let (_, month) = word_before(units, from.saturating_sub(1), Class::Ltr);
    let (_, day) = number_after(units, gap.end);
    let month = month.to_lowercase();
    let among = |text: &str, all: std::ops::RangeInclusive<u32>| {
        text.parse().is_ok_and(|number| all.contains(&number))
    };
    among(&year, 1900..=2199)
        && among(&day, 1..=31)
        && MONTHS.iter().any(|of| month.starts_with(of))
}

/// "512 GB SSD" is seen as "GB SSD 512", and "9:30 AM" as "AM 9:30".
fn is_a_size(units: &[Unit], gap: &Range<usize>) -> bool {
    if !units[gap.clone()].iter().all(blank) {
        return false;
    }
    // The first of the Latin words.
    let of = units[..gap.start].iter().rev().take(MAX_LOOK);
    let mut from = gap.start
        - of.take_while(|unit| unit.class == Class::Ltr || blank(unit))
            .count();
    while blank(&units[from]) {
        from += 1;
    }
    let first = units[from..]
        .iter()
        .take_while(|unit| unit.class == Class::Ltr);
    let first: String = first.flat_map(|unit| &unit.chars).collect();
    let before = units[..from].iter().rev().find(|unit| !blank(unit));
    // Not "PM 2.5", what is in the air.
    let (to, hour) = number_after(units, gap.end);
    let whole = units.get(to).and_then(sign) != Some('.');
    let hour = whole && hour.parse().is_ok_and(|hour: u32| hour <= 12);
    let measures = MEASURES.contains(&first.as_str());
    (measures || hour && HALVES_OF_DAY.contains(&first.as_str()))
        && before.is_none_or(|unit| unit.class != Class::Num)
}

/// Whether a few Latin words with a number at their right end are seen from
/// their other end, as in the cell of an Arabic table: nobody writes "GB 16",
/// "AM 9:30" or "March 2026 12". How many signs of that it is: a road has its
/// "KM 12".
pub(crate) fn ends_in_its_first_number(visual: &[String]) -> i32 {
    let units = units_from_clusters(&visual[visual.len().saturating_sub(MAX_LOOK)..]);
    let number = |k: usize| units.get(k).is_some_and(|unit| unit.class == Class::Num);
    let blanks = units.iter().rev().take_while(|unit| blank(unit)).count();
    let end = units.len() - blanks;
    // "9:30" and "1,200.50" are one.
    let mut from = end;
    while from > 0 {
        let joins = from < end && sign(&units[from - 1]).is_some_and(|c| ".,:".contains(c));
        if number(from - 1) || joins && from > 1 && number(from - 2) {
            from -= 1;
        } else {
            break;
        }
    }
    let gap = units[..from]
        .iter()
        .rev()
        .take_while(|unit| blank(unit))
        .count();
    let gap = from - gap..from;
    if from == end || gap.is_empty() || gap.start == 0 {
        return 0;
    }
    let road = word_before(&units, gap.start, Class::Ltr).1;
    match is_a_day(&units, &gap) || is_a_size(&units, &gap) {
        true if matches!(road.as_str(), "KM" | "Km") => 1,
        true => 2,
        false => 0,
    }
}

/// "25°C" is seen as "C°25".
fn is_a_heat(units: &[Unit], gap: &Range<usize>) -> bool {
    let mut signs = units[gap.clone()].iter().filter(|unit| !blank(unit));
    let (_, scale) = word_before(units, gap.start, Class::Ltr);
    signs.next().and_then(sign) == Some('°')
        && signs.next().is_none()
        && matches!(scale.as_str(), "C" | "F")
}

/// "2026, Apple" is seen as "Apple ,2026": the sign is right beside the number,
/// and a space beside the word. So is the number of an item in a list, and that
/// has signs which elsewhere belong to what comes after them ("2- Outlook").
fn is_closed_by_a_sign(units: &[Unit], gap: &Range<usize>) -> bool {
    let [.., space, closing] = &units[gap.clone()] else {
        return false;
    };
    let first = || {
        let (to, _) = number_after(units, gap.end);
        units[to..].iter().all(blank)
    };
    blank(space)
        && sign(closing).is_some_and(|c| ".,:;!?،؛؟%٪‰".contains(c) || "-–/".contains(c) && first())
}

/// "صفحة 12 | ZOOD": a sign that stands free parts the number from the Latin
/// word, and no more than a space from the Arabic one. The last of several
/// numbers in a row goes with those before it.
fn is_beside_an_arabic_word(units: &[Unit], gap: &Range<usize>) -> bool {
    let within = &units[gap.clone()];
    let word = gap
        .start
        .checked_sub(1)
        .is_some_and(|k| units[k].class == Class::Ltr);
    let free = match within {
        [first, .., last] => blank(first) && blank(last),
        _ => false,
    };
    let parts = |c: char| "|–—-/•·:".contains(c);
    if !word || !free || !within.iter().filter_map(sign).any(parts) {
        return false;
    }
    let (mut to, _) = number_after(units, gap.end);
    while let [one, other, ..] = &units[to..] {
        // "1,200"
        if sign(one).is_none() || other.class != Class::Num {
            break;
        }
        (to, _) = number_after(units, to + 1);
    }
    let after = units[to..].iter().take(MAX_LOOK);
    let after = after.take_while(|unit| blank(unit)).count();
    let word = units.get(to + after);
    after > 0 && word.is_some_and(|unit| unit.class == Class::Rtl)
}

/// Whether the hyphen at `k` parts two numbers, so that the one on its right is
/// read first. It always does in the digits of Arabic: "٠١١-٢٢٢-٣٣٤٤" is seen as
/// "٣٣٤٤-٢٢٢-٠١١". Others are drawn so `after` an Arabic letter, where many a
/// writer has turned them to be seen the right way round. What they are tells.
/// And one in the digits of Arabic may be drawn by a program that knows no
/// directions (`begins_on_the_left`).
pub(crate) fn parts_its_numbers(units: &[Unit], k: usize, after: bool) -> bool {
    let hyphen = |c| unicode_bidi::bidi_class(c) == unicode_bidi::BidiClass::ES;
    let arabic = |k: Option<usize>| k.and_then(|k| units.get(k)).is_some_and(has_arabic_digit);
    if !sign(&units[k]).is_some_and(hyphen) {
        return false;
    }
    let (round, text) = joined(units, k);
    if arabic(k.checked_sub(1)) || arabic(Some(k + 1)) {
        return !begins_on_the_left(&text);
    }
    after && is_turned(units, &round, &text)
}

/// The numbers joined by signs round the one at `k`, and what they say from the
/// left.
fn joined(units: &[Unit], k: usize) -> (Range<usize>, String) {
    let of_it =
        |unit: &&Unit| unit.class == Class::Num || sign(unit).is_some_and(|c| ".,:/-".contains(c));
    let before = units[..k].iter().rev().take(MAX_LOOK).take_while(of_it);
    let after = units[k + 1..].iter().take(MAX_LOOK).take_while(of_it);
    let round = k - before.count()..k + 1 + after.count();
    let text = units[round.clone()].iter().flat_map(|unit| &unit.chars);
    let text = text.collect();
    (round, text)
}

/// Whether groups of Arabic digits joined by hyphens, as they are seen from
/// the left, begin there. By the rules the first stands on the right, but some
/// programs, and the text under a scan, set "٠٥٠-١٢٣٤٥٦٧" from the left. A
/// telephone number tells, by the ٠ it begins with and no later group has, and
/// by its length: an account may end in "-٠٥٠" too. Not a date: "٠١-٠٢-٢٠٢٧" is
/// how one typed from its year is seen.
pub fn begins_on_the_left(seen: &str) -> bool {
    let groups: Vec<&str> = seen.split('-').collect();
    let digits = |group: &str| group.chars().filter(|c| is_arabic_digit(*c)).count();
    let all: usize = groups.iter().map(|group| digits(group)).sum();
    let telephone = (9..=14).contains(&all) && all + groups.len() == seen.chars().count() + 1;
    let zero = |group: &&str| group.starts_with('\u{0660}');
    telephone
        && groups.len() > 1
        && groups.first().is_some_and(zero)
        && !groups.last().is_some_and(zero)
}

/// Whether the numbers at `round`, `text`, are seen the wrong way round: a
/// range that goes down, "12-15" as "15-12", and a telephone number that ends
/// as one begins, with a 0 or the + of a country. Not a date: it is one from
/// either end, and "2027-01-01" is no telephone number for its last 0.
fn is_turned(units: &[Unit], round: &Range<usize>, text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    let is = |k: Option<usize>, signs: &str| {
        let sign = k.and_then(|k| units.get(k)).and_then(sign);
        sign.is_some_and(|c| signs.contains(c))
    };
    let country = is(Some(round.end), "+") && units.get(round.end + 1).is_none_or(blank);
    match parts[..] {
        _ if parts.contains(&"") => false,
        _ if country => true,
        [one, other] => {
            let value = |of: &str| -> Option<Vec<u32>> {
                let parts = of.split(['.', ',', ':', '/']);
                parts.map(|part| part.parse().ok()).collect()
            };
            let alone = !is(round.start.checked_sub(1), "–+") && !is(Some(round.end), "–+");
            let down = value(one).zip(value(other));
            alone && down.is_some_and(|(one, other)| one > other)
        }
        _ => numbers::telephone_from(&parts) == Some(Direction::Rtl),
    }
}

/// What goes with the Arabic words of a line that runs from left to right, but
/// for the spaces and signs between two of them: the brackets, and the numbers
/// that are in the digits of Arabic (UAX #9 class AN), that stand between two
/// Arabic words, or that come after one and its comma ("سارة, 2027" is seen as
/// "2027 ,سارة": the comma is on the left of its word, where the space is not).
pub(crate) fn with_arabic(units: &[Unit]) -> Vec<bool> {
    let mut with = brackets_of(units, Class::Rtl);
    let known: Vec<usize> = (units.iter().enumerate())
        .filter(|(_, unit)| unit.class != Class::Neutral)
        .map(|(k, _)| k)
        .collect();
    let rtl = |k: usize| units[k].class == Class::Rtl;
    for numbers in
        known.chunk_by(|a, b| (units[*a].class == Class::Num) == (units[*b].class == Class::Num))
    {
        let (from, to) = (numbers[0], numbers[numbers.len() - 1]);
        if units[from].class != Class::Num {
            continue;
        }
        let between = units[..from]
            .iter()
            .rev()
            .find(|unit| unit.class != Class::Neutral);
        let after = units[to + 1..]
            .iter()
            .position(|unit| unit.class != Class::Neutral);
        let after = after.map(|by| to + 1 + by).filter(|k| rtl(*k));
        let between = between.is_some_and(|unit| unit.class == Class::Rtl) && after.is_some();
        for &k in numbers {
            with[k] |= between || has_arabic_digit(&units[k]);
        }
        // The one right beside the word's sign.
        let Some(after) = after else { continue };
        if let [.., space, closing] = &units[to + 1..after] {
            if blank(space) && sign(closing).is_some_and(|c| ".,:;!?،؛؟".contains(c)) {
                let (first, _) = word_before(units, to + 1, Class::Num);
                with[first..after].fill(true);
            }
        }
    }
    with
}

/// The brackets that go with the words of the other script right before them,
/// with all that is in them and up to those words: "Enterprise Resource Planning
/// (ERP)" in an Arabic line. They hold words of that script, or numbers, and none
/// of the line's own (UAX #9 N0). `guest` is the other script: Latin words are
/// before a bracket on its left, Arabic ones on its right.
pub(crate) fn brackets_of(units: &[Unit], guest: Class) -> Vec<bool> {
    const PAIRS: [(char, char); 3] = [('(', ')'), ('[', ']'), ('{', '}')];
    let host = if guest == Class::Ltr {
        Class::Rtl
    } else {
        Class::Ltr
    };
    let mut with = vec![false; units.len()];
    let mut k = 0;
    while k < units.len() {
        let from = k;
        k += 1;
        let pair = sign(&units[from]).and_then(|c| {
            // In a part that runs from right to left they can be named as they
            // were typed.
            let swapped = |(open, close)| guest == Class::Rtl && close == c && open != c;
            let found = PAIRS
                .into_iter()
                .find(|pair| pair.0 == c || swapped(*pair))?;
            Some(if found.0 == c {
                found
            } else {
                (found.1, found.0)
            })
        });
        let Some((open, close)) = pair else { continue };
        let mut depth = 0;
        let to = units[from..].iter().take(MAX_LOOK).position(|unit| {
            match sign(unit) {
                Some(c) if c == open => depth += 1,
                Some(c) if c == close => depth -= 1,
                _ => {}
            }
            depth == 0
        });
        let Some(to) = to.map(|to| from + to) else {
            continue;
        };
        let holds = |class: Class| units[from..to].iter().any(|unit| unit.class == class);
        let held = holds(guest) || guest == Class::Ltr && holds(Class::Num);
        if !held || holds(host) {
            continue;
        }
        let reach = if guest == Class::Ltr {
            let blanks = units[..from]
                .iter()
                .rev()
                .take_while(|unit| blank(unit))
                .count();
            let at = from - blanks;
            // Over a number that goes with the words before it: "Windows 11 (Pro)".
            let over =
                |unit: &&Unit| unit.class == Class::Num || blank(unit) || sign(unit) == Some('.');
            let mut before = units[..at].iter().rev().take(MAX_LOOK).skip_while(over);
            let word = before.next();
            word.is_some_and(|unit| unit.class == guest)
                .then_some(at..to + 1)
        } else {
            let after = units[to + 1..]
                .iter()
                .take_while(|unit| blank(unit))
                .count();
            let word = units.get(to + 1 + after);
            word.is_some_and(|unit| unit.class == guest)
                .then_some(from..to + 1 + after)
        };
        if let Some(reach) = reach {
            with[reach].fill(true);
            k = to + 1;
        }
    }
    with
}

#[cfg(test)]
mod tests {
    use crate::extract::{read_in, seen_of};
    use crate::ways::{Stretch, Way};
    use crate::Direction::{self, Ltr, Rtl};

    /// Each is read from what is seen of it in a text that runs this way.
    fn come_back(lines: &[&str], direction: Direction) {
        let again = |line: &str| {
            let seen = seen_of(line, direction);
            let range = 0..seen.len();
            let way = Way {
                stretches: vec![Stretch { range, direction }],
                direction,
            };
            read_in(&seen, &way)
        };
        let wrong: Vec<(&str, String)> = (lines.iter())
            .map(|line| (*line, again(line)))
            .filter(|(line, again)| line != again)
            .collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn a_number_before_latin_words_in_an_arabic_line_is_read_before_them() {
        come_back(
            &[
                "سعة القرص 256 GB والذاكرة 16 GB RAM",
                "القرص 512 GB SSD سريع",
                "الساعة 9:30 AM بتوقيت الرياض",
                "الحرارة 25°C اليوم",
                "في عام 2026، Microsoft أعلنت عن نسخة",
                "رقم 2. Outlook للبريد",
                "ينتهي في 30 June 2027 مساء",
                "صفحة 3 من 12 | ZOOD PDF",
                "الدرس 3 – Excel للمبتدئين",
                "أكثر من 1,500 | Example",
            ],
            Rtl,
        );
    }

    #[test]
    fn a_number_after_latin_words_stays_after_them() {
        come_back(
            &[
                "نظام Windows 11 Pro الجديد",
                "معيار ISO 27001 لأمن المعلومات",
                "سعر iPhone 15 هو 4,999 ريال",
                "خدمة Warraq Pro | 1 | 1,200.00 | 1,200.00",
                "جزيئات PM 2.5 في الهواء",
                "لغة Python 3.12 سهلة",
                "الشهادة CCNA 200-301 مطلوبة",
                "في March 12, 2026 كان الاجتماع",
            ],
            Rtl,
        );
    }

    /// "GB 16" alone, as in a table's cell, is «16 GB» in an Arabic text. What
    /// stands before its number in English too is not.
    #[test]
    fn a_size_that_is_seen_from_its_other_end_is_known_for_one() {
        let ends =
            |text: &str, direction| super::ends_in_its_first_number(&seen_of(text, direction));
        for size in [
            "16 GB",
            "1.4 kg",
            "9:30 AM",
            "12 March 2026",
            "27 inch ",
            "1,500 users",
        ] {
            assert_eq!(ends(size, Rtl), 2, "{size}");
            assert_eq!(ends(size, Ltr), 0, "{size}");
        }
        assert_eq!(ends("KM 12", Ltr), 1, "on a road");
        for name in [
            "ISO 27001",
            "Windows 11",
            "PM 2.5",
            "Galaxy S24",
            "March 2026",
            "16",
            "GB",
            "",
        ] {
            assert_eq!(ends(name, Rtl), 0, "{name}");
            assert_eq!(ends(name, Ltr), 0, "{name}");
        }
    }

    #[test]
    fn a_hyphen_parts_the_digits_of_arabic() {
        let lines = [
            "الهاتف ٠١١-٢٢٢-٣٣٤٤ أو الجوال",
            "حساب رقم ٦٠٨-٠١٠١-٦٧٥١٩",
            "من ٨-١٠ صباحا",
            "بتاريخ ٠١-٠٢-٢٠٢٧",
            "بتاريخ ٢٠٢٧-٠٢-٠١",
            "نسبة ٥-٧٪ فقط",
            "الهاتف 011-222-3344",
            "الجوال +966-55-123-4567",
            "العام 2026-2027",
            "٠١١-٢٢٢-٣٣٤٤",
        ];
        come_back(&lines, Rtl);
        come_back(
            &["Call ٠١١-٢٢٢-٣٣٤٤ today", "From ٨-١٠ am", "٠١١-٢٢٢-٣٣٤٤"],
            Ltr,
        );
    }

    #[test]
    fn a_telephone_number_drawn_from_the_left_is_read_from_there() {
        let read = |seen: &str| {
            let seen: Vec<String> = seen.chars().map(String::from).collect();
            let direction = Rtl;
            let range = 0..seen.len();
            let stretches = vec![Stretch { range, direction }];
            read_in(
                &seen,
                &Way {
                    stretches,
                    direction,
                },
            )
        };
        assert_eq!(read("٠٥٠-١٢٣٤٥٦٧ لاوج"), "جوال ٠٥٠-١٢٣٤٥٦٧");
        assert_eq!(read("١٢٣٤٥٦٧-٠٥٠ لاوج"), "جوال ٠٥٠-١٢٣٤٥٦٧");
        assert_eq!(read("٠-٧ لاوج"), "جوال ٧-٠");
        assert_eq!(read("-٠٥٠ لاوج"), "جوال ٠٥٠-");
    }

    #[test]
    fn what_is_written_after_a_number_in_arabic_is_read_after_it() {
        come_back(
            &[
                "نمت المبيعات بنسبة 18% هذا العام",
                "الضريبة (15%): 450.00 ريال",
                "خصم 50% على Adobe Photoshop",
                "الصفحات 12-15 من الدليل",
                "الدوام 8:00-16:00 يومياً",
            ],
            Rtl,
        );
        // More than two are no range: a telephone number is set to be seen the
        // way it is dialled, and read so.
        let seen = ["966", "-", "50", "-", "1234567", " ", "ف", "ت", "ا", "ه"];
        let (read, _) = crate::extract::clusters_to_logical(&seen.map(String::from));
        assert_eq!(read, "هاتف 966-50-1234567");
    }

    #[test]
    fn brackets_go_with_the_words_before_them_when_they_hold_some_of_their_script() {
        come_back(
            &[
                "نظام Enterprise Resource Planning (ERP) موحد",
                "نسخة Windows 11 (Pro) الجديدة",
                "هاتف Galaxy S24 (256 GB) متوفر",
                "اللغات: العربية (اللغة الأم)، English (IELTS 7.5)",
                "شركة Example (الرياض) المحدودة",
                "اسم المستخدم (User name) وكلمة المرور",
                "المادة (5) من العقد",
            ],
            Rtl,
        );
        come_back(
            &[
                "Ask for قهوة عربية (سعودية) at the desk",
                "The name (اسم المستخدم) is on the card",
                "Mr. خالد (CEO) is here",
            ],
            Ltr,
        );
    }

    #[test]
    fn a_number_goes_with_the_arabic_words_of_an_english_line_that_it_follows() {
        come_back(
            &[
                "Written by سارة الحربي, 2027",
                "Form نموذج ١٢ is out of date",
                "The unit رقم 12 في المبنى is empty",
                "In 2027, سارة left",
                "Pay 250 ريال per night",
            ],
            Ltr,
        );
    }
}
