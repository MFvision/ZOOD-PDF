//! What the letters of a text have — a line under them, a look — carried to
//! the words that are put in its place.
//!
//! Nobody says which of the new words stand for which of the old ones, so
//! they are compared: the words that stayed keep what they had, and each that
//! was changed has what the one it stands for did.
use std::ops::Range;

use warraq_text::from_its_other_end;

/// Pairs of an old word and a new one compared at most: a thousand words
/// changed at both ends. Of more, those between are taken for new ones.
const MAX_COMPARED: usize = 1 << 20;
/// Of a text, and of one put in its place, the part that has to have stayed
/// for it to be that text changed, one in so many letters: a wholly new one
/// has a "the" or a "من" in common with it too.
const STAYED_OF: usize = 4;

/// What a letter has of the kinds that are told apart, a bit each.
pub(crate) type Has = u64;
/// As many kinds as can be.
const MAX_KINDS: usize = Has::BITS as usize;

/// A word, and what the blank after it has: `None` where its line ends, or
/// nothing is known of it.
pub(crate) struct Word {
    pub letters: Vec<(char, Has)>,
    pub after: Option<Has>,
}

/// Where the words of a line are among its characters.
pub(crate) fn words(chars: &[char]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = vec![];
    for (k, _) in chars.iter().enumerate().filter(|(_, c)| !c.is_whitespace()) {
        match out.last_mut().filter(|word| word.end == k) {
            Some(word) => word.end += 1,
            None => out.push(k..k + 1),
        }
    }
    out
}

/// What the first letter of a word has, and the last.
fn first(word: &[(char, Has)]) -> Has {
    word.first().map_or(0, |(_, has)| *has)
}

fn last(word: &[(char, Has)]) -> Has {
    word.last().map_or(0, |(_, has)| *has)
}

fn each(letters: &[(char, Has)]) -> Vec<Has> {
    letters.iter().map(|(_, has)| *has).collect()
}

/// The letters of a word in their order from its other end, if it is a number
/// that can be typed so.
fn other_end(word: &[(char, Has)]) -> Option<Vec<usize>> {
    from_its_other_end(&word.iter().map(|(c, _)| *c).collect::<Vec<_>>())
}

/// What most of these letters have.
fn most<'a>(letters: impl Iterator<Item = &'a (char, Has)>) -> Has {
    let mut counts = [0usize; MAX_KINDS];
    let mut all = 0;
    for (_, has) in letters {
        all += 1;
        for (k, count) in counts.iter_mut().enumerate() {
            *count += usize::from(has & (1 << k) != 0);
        }
    }
    let kinds = counts.iter().enumerate().filter(|(_, n)| **n * 2 > all);
    kinds.fold(0, |most, (k, _)| most | (1 << k))
}

/// For each new word the old one it stands for, by its number: words that
/// stayed for themselves, and as many words in the place of others each for
/// its own. Of words that were put in, or came for more or fewer, none.
pub(crate) fn stands_for(old: &[Word], new: &[&[char]]) -> Vec<Option<usize>> {
    let mut from: Vec<Option<usize>> = vec![None; new.len()];
    // A number whose parts are typed from its other end is the same one: that is
    // how it is seen as it was beside another word.
    let turned: Vec<Option<Vec<usize>>> = old.iter().map(|word| other_end(&word.letters)).collect();
    let same = |o: usize, n: usize| {
        let letters = &old[o].letters;
        let there = letters.iter().map(|(c, _)| c);
        there.eq(new[n])
            || (turned[o].as_ref())
                .is_some_and(|order| order.iter().map(|k| &letters[*k].0).eq(new[n]))
    };
    let stayed = longest_common(old.len(), new.len(), same);
    let (mut o, mut n) = (0, 0);
    for (next_o, next_n) in stayed.into_iter().chain([(old.len(), new.len())]) {
        if next_o - o == next_n - n {
            for (o, n) in (o..next_o).zip(n..next_n) {
                from[n] = Some(o);
            }
        }
        if let Some(from) = from.get_mut(next_n) {
            *from = Some(next_o);
        }
        (o, n) = (next_o + 1, next_n + 1);
    }
    from
}

/// For each new word, what its letters have and what the blank after it has.
/// Words that stayed keep theirs; as many words in the place of others have
/// what those had, each what its own had; and words that were put in have
/// what was there between the two they stand between.
pub(crate) fn carried(old: &[Word], new: &[&[char]]) -> Vec<(Vec<Has>, Has)> {
    carry(old, new, &stands_for(old, new), between)
}

/// The same of what was put on certain words, as a link is, and is not how
/// the text is written: a word that is put in beside them has none of it, at
/// the end of a text either, and a wholly new text has nothing of it (row
/// L131).
pub(crate) fn carried_on_words(old: &[Word], new: &[&[char]]) -> Vec<(Vec<Has>, Has)> {
    let mut from = stands_for(old, new);
    // Before it is asked whether the text is a new one: a text of one word
    // that had a sign and another word come after it was taken for one.
    pair_alike(old, new, &mut from, nearly);
    if is_new(old, new, &from) {
        return new.iter().map(|word| (vec![0; word.len()], 0)).collect();
    }
    pair_alike(old, new, &mut from, alike);
    let mut out = carry(old, new, &from, |old, o| {
        if o == 0 || o >= old.len() {
            0
        } else {
            between(old, o)
        }
    });
    find_parts(old, new, &from, &mut out);
    out
}

/// What was on a part of a word, as the link of a note's mark is, and is on
/// nothing now: that part is looked for among the words put in beside it, for
/// it was only taken off its word ("report[7]" made "report quickly [7]").
fn find_parts(old: &[Word], new: &[&[char]], from: &[Option<usize>], out: &mut [(Vec<Has>, Has)]) {
    let all = |letters: &mut dyn Iterator<Item = Has>| letters.fold(0, |all, has| all | has);
    let was = all(&mut old
        .iter()
        .flat_map(|word| &word.letters)
        .map(|(_, has)| *has));
    let is = all(&mut out.iter().flat_map(|(has, _)| has).copied());
    let lost = was & !is;
    for bit in (0..MAX_KINDS).map(|k| 1 << k).filter(|bit| lost & bit != 0) {
        let mut with = (old.iter().enumerate()).filter(|(_, word)| {
            let on = |(_, has): &(char, Has)| has & bit != 0;
            word.letters.iter().any(on)
        });
        let (Some((o, word)), None) = (with.next(), with.next()) else {
            continue;
        };
        let part = word.letters.iter().filter(|(_, has)| has & bit != 0);
        let part: Vec<char> = part.map(|(c, _)| *c).collect();
        if part.len() == word.letters.len() {
            continue;
        }
        // The words between those that stand for the ones beside its own.
        let start = from
            .iter()
            .rposition(|from| from.is_some_and(|from| from < o));
        let end = from
            .iter()
            .position(|from| from.is_some_and(|from| from > o));
        let (start, end) = (start.map_or(0, |n| n + 1), end.unwrap_or(new.len()));
        for n in start..end {
            let at = new[n]
                .windows(part.len())
                .position(|letters| letters == part);
            if let Some(at) = at {
                // What is typed right after it is more of it, as elsewhere.
                let end = if at == 0 {
                    new[n].len()
                } else {
                    at + part.len()
                };
                for has in &mut out[n].0[at..end] {
                    *has |= bit;
                }
                break;
            }
        }
    }
}

/// How many letters a word and another have in common at their two ends, or
/// all when they are the same letters in another order.
fn in_common(old: &[(char, Has)], new: &[char]) -> usize {
    let start = old.iter().zip(new).take_while(|(a, b)| a.0 == **b).count();
    let rest = old[start..].iter().rev().zip(new[start..].iter().rev());
    let ends = start + rest.take_while(|(a, b)| a.0 == **b).count();
    if ends == new.len() || old.len() != new.len() {
        return ends;
    }
    let mut a: Vec<char> = old.iter().map(|(c, _)| *c).collect();
    let mut b = new.to_vec();
    a.sort_unstable();
    b.sort_unstable();
    if a == b {
        new.len()
    } else {
        ends
    }
}

/// Whether one word is the other written a little differently.
fn alike(old: &[(char, Has)], new: &[char]) -> bool {
    in_common(old, new) * 2 >= old.len().max(new.len())
}

/// Whether it is the same word, with other signs about it or one letter in six
/// another. Two that are only alike say nothing of the text they are in:
/// "المكتب" and "الطلب" have half their letters in common, "the" and "they" more.
fn nearly(old: &[(char, Has)], new: &[char]) -> bool {
    let a = old.iter().map(|(c, _)| *c).filter(|c| c.is_alphanumeric());
    let b = new.iter().copied().filter(|c| c.is_alphanumeric());
    a.clone().next().is_some() && a.eq(b) || in_common(old, new) * 6 >= old.len().max(new.len()) * 5
}

/// Whether next to nothing of the old text stayed in the new one.
fn is_new(old: &[Word], new: &[&[char]], from: &[Option<usize>]) -> bool {
    let stayed: usize = (new.iter().zip(from))
        .filter_map(|(word, from)| Some((&old[(*from)?].letters, *word)))
        .filter(|(was, word)| alike(was, word))
        .map(|(was, word)| in_common(was, word))
        .sum();
    let was: usize = old.iter().map(|word| word.letters.len()).sum();
    let is: usize = new.iter().map(|word| word.len()).sum();
    stayed * STAYED_OF < was.min(is)
}

/// Where other words came for more or fewer, those that are an old one written
/// a little differently, which `is_like` tells, stand for it: "portal, today"
/// for "portal".
fn pair_alike(
    old: &[Word],
    new: &[&[char]],
    from: &mut [Option<usize>],
    is_like: impl Fn(&[(char, Has)], &[char]) -> bool,
) {
    let (mut o, mut n) = (0, 0);
    while n < new.len() {
        if let Some(own) = from[n] {
            (o, n) = (own + 1, n + 1);
            continue;
        }
        let come = from[n..].iter().take_while(|from| from.is_none()).count();
        let next = from.get(n + come).copied().flatten().unwrap_or(old.len());
        let like = |a: usize, b: usize| is_like(&old[o + a].letters, new[n + b]);
        for (a, b) in longest_common(next - o, come, like) {
            from[n + b] = Some(o + a);
        }
        n += come;
    }
}

/// What each new word has of the old ones, `from` the ones they stand for;
/// `put_in` says what the place before an old word has.
fn carry(
    old: &[Word],
    new: &[&[char]],
    from: &[Option<usize>],
    put_in: impl Fn(&[Word], usize) -> Has,
) -> Vec<(Vec<Has>, Has)> {
    let mut out: Vec<Vec<Has>> = Vec::with_capacity(new.len());
    // The old word after the last that one of them stands for.
    let mut o = 0;
    while out.len() < new.len() {
        let n = out.len();
        if let Some(own) = from[n] {
            out.push(changed(&old[own].letters, new[n]));
            o = own + 1;
            continue;
        }
        // Those that stand for none of their own, up to the next that does.
        let come = from[n..].iter().take_while(|from| from.is_none()).count();
        let next = from.get(n + come).copied().flatten().unwrap_or(old.len());
        let has = if o == next {
            put_in(old, o)
        } else {
            most(old[o..next].iter().flat_map(|word| &word.letters))
        };
        out.extend(new[n..n + come].iter().map(|word| vec![has; word.len()]));
    }
    let blanks: Vec<Has> = (0..new.len())
        .map(|n| {
            let Some(next) = out.get(n + 1) else {
                return 0;
            };
            let both = out[n].last().unwrap_or(&0) & next.first().unwrap_or(&0);
            match (from[n], from[n + 1]) {
                (Some(a), Some(b)) if b == a + 1 => old[a].after.unwrap_or(both),
                _ => both,
            }
        })
        .collect();
    out.into_iter().zip(blanks).collect()
}

/// What the place before the word `o` has, where another is put in.
fn between(words: &[Word], o: usize) -> Has {
    let before = o.checked_sub(1).and_then(|o| words.get(o));
    match (before, words.get(o)) {
        (Some(before), Some(next)) => before
            .after
            .unwrap_or(last(&before.letters) & first(&next.letters)),
        (Some(before), None) => last(&before.letters),
        (None, Some(next)) => first(&next.letters),
        (None, None) => 0,
    }
}

/// What the letters of a word have that stands in the place of another: the
/// letters both begin and end with keep what they had. Of those between, as
/// many as there were have each what its own had: of "1st" made "2nd" the two
/// last ones stay raised. Those of a number typed from its other end keep what
/// they had wherever they stand now.
fn changed(old: &[(char, Has)], new: &[char]) -> Vec<Has> {
    let start = old.iter().zip(new).take_while(|(a, b)| a.0 == **b).count();
    if start < new.len() && old.len() == new.len() {
        let turned = other_end(old).filter(|order| order.iter().map(|k| &old[*k].0).eq(new));
        if let Some(order) = turned {
            return order.iter().map(|k| old[*k].1).collect();
        }
    }
    let rest = old[start..].iter().rev().zip(new[start..].iter().rev());
    let end = rest.take_while(|(a, b)| a.0 == **b).count();
    let (kept, middle) = old[..old.len() - end].split_at(start);
    let come = new.len() - end - start;
    let mut out = each(kept);
    if middle.len() == come {
        out.extend(each(middle));
    } else {
        let has = match (middle, kept) {
            ([], []) => first(old),
            ([], kept) => last(kept),
            (middle, _) => most(middle.iter()),
        };
        out.resize(start + come, has);
    }
    out.extend(each(&old[old.len() - end..]));
    out
}

/// The pairs of the longest common subsequence of two rows of `a` and `b`
/// things, in order.
pub(crate) fn longest_common(
    a: usize,
    b: usize,
    same: impl Fn(usize, usize) -> bool,
) -> Vec<(usize, usize)> {
    let start = (0..a.min(b)).take_while(|&k| same(k, k)).count();
    let end = (0..a.min(b) - start)
        .take_while(|k| same(a - 1 - k, b - 1 - k))
        .count();
    let (rows, columns) = (a - start - end, b - start - end);
    let mut out: Vec<(usize, usize)> = (0..start).map(|k| (k, k)).collect();
    if rows * columns <= MAX_COMPARED {
        // How long the longest is from here on.
        let mut long = vec![0u32; (rows + 1) * (columns + 1)];
        let at = |r: usize, c: usize| r * (columns + 1) + c;
        for r in (0..rows).rev() {
            for c in (0..columns).rev() {
                long[at(r, c)] = if same(start + r, start + c) {
                    long[at(r + 1, c + 1)] + 1
                } else {
                    long[at(r + 1, c)].max(long[at(r, c + 1)])
                };
            }
        }
        let (mut r, mut c) = (0, 0);
        while r < rows && c < columns {
            if same(start + r, start + c) {
                out.push((start + r, start + c));
                (r, c) = (r + 1, c + 1);
            } else if long[at(r + 1, c)] >= long[at(r, c + 1)] {
                r += 1;
            } else {
                c += 1;
            }
        }
    }
    out.extend((0..end).rev().map(|k| (a - 1 - k, b - 1 - k)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Words of a line of text, a letter with a line under it written in
    /// capitals and a blank with one as `_`; `|` ends a line.
    fn lined(text: &str) -> Vec<Word> {
        let mut out: Vec<Word> = vec![];
        let mut fresh = true;
        for c in text.chars() {
            match c {
                ' ' | '_' | '|' => {
                    let after = [(' ', Some(0)), ('_', Some(1)), ('|', None)];
                    let after = after.iter().find(|(s, _)| *s == c).unwrap().1;
                    out.last_mut().unwrap().after = after;
                    fresh = true;
                }
                c => {
                    if std::mem::take(&mut fresh) {
                        out.push(Word {
                            letters: vec![],
                            after: None,
                        });
                    }
                    let small = c.to_ascii_lowercase();
                    let letters = &mut out.last_mut().unwrap().letters;
                    letters.push((small, Has::from(small != c)));
                }
            }
        }
        out
    }

    type Carried = fn(&[Word], &[&[char]]) -> Vec<(Vec<Has>, Has)>;

    /// `new` in the place of `old`, written the same way.
    fn put(old: &str, new: &str) -> String {
        put_by(carried, old, new)
    }

    fn put_by(carried: Carried, old: &str, new: &str) -> String {
        let words: Vec<Vec<char>> = new.split(' ').map(|w| w.chars().collect()).collect();
        let words: Vec<&[char]> = words.iter().map(Vec::as_slice).collect();
        let mut out = String::new();
        for (word, (letters, after)) in words.iter().zip(carried(&lined(old), &words)) {
            assert_eq!(word.len(), letters.len());
            out.extend(word.iter().zip(letters).map(|(c, has)| match has {
                0 => *c,
                _ => c.to_ascii_uppercase(),
            }));
            out.push(if after == 0 { ' ' } else { '_' });
        }
        out.pop();
        out
    }

    #[test]
    fn new_words_have_what_was_under_the_ones_they_stand_for() {
        for (old, new, want) in [
            // Nothing changed, and all of it.
            (
                "come THURSDAY_NOON and",
                "come thursday noon and",
                "come THURSDAY_NOON and",
            ),
            ("TERMS_OF_THE_VISIT", "rules", "RULES"),
            (
                "TERMS_OF_THE_VISIT",
                "rules of the next long visit",
                "RULES_OF_THE_NEXT_LONG_VISIT",
            ),
            // Beside them.
            (
                "come THURSDAY_NOON and",
                "please do come thursday noon or so",
                "please do come THURSDAY_NOON or so",
            ),
            // Each in the place of its own.
            (
                "come THURSDAY_NOON and",
                "come sunday morning but",
                "come SUNDAY_MORNING but",
            ),
            (
                "NOTE: bring it",
                "reminder: come early",
                "REMINDER: come early",
            ),
            // More words or fewer: what most of the letters had.
            (
                "come THURSDAY_NOON and",
                "come sunday and",
                "come SUNDAY and",
            ),
            (
                "come THURSDAY_NOON and",
                "come next sunday morning and",
                "come NEXT_SUNDAY_MORNING and",
            ),
            // Gone, and with it the line.
            ("come THURSDAY_NOON and go", "come and go", "come and go"),
            ("THURSDAY", "", ""),
            // Put in: in the middle of a line, beside one, at either end.
            (
                "come THURSDAY_NOON and",
                "come thursday after noon and",
                "come THURSDAY_AFTER_NOON and",
            ),
            (
                "come THURSDAY_NOON and",
                "come thursday noon sharp and",
                "come THURSDAY_NOON sharp and",
            ),
            (
                "come THURSDAY_NOON",
                "come thursday noon sharp",
                "come THURSDAY_NOON_SHARP",
            ),
            (
                "THURSDAY_NOON is it",
                "on thursday noon is it",
                "ON_THURSDAY_NOON is it",
            ),
            // Letters of one.
            ("come NOON, and", "come noons, and", "come NOONS, and"),
            ("come NOON, and", "come noon and", "come NOON and"),
            ("come NOon and", "come nooon and", "come NOoon and"),
            ("the 1ST of", "the 2nd of", "the 2ND of"),
            ("the 21ST of", "the 3rd of", "the 3rd of"),
            // Two lines side by side stay two.
            ("HOME ABOUT", "home about", "HOME ABOUT"),
            ("HOME ABOUT", "house about", "HOUSE ABOUT"),
            // Over the end of a row the blank is under what both sides have.
            (
                "signed AND|STAMPED now",
                "signed and stamped now",
                "signed AND_STAMPED now",
            ),
            (
                "signed AND|stamped now",
                "signed and stamped now",
                "signed AND stamped now",
            ),
        ] {
            assert_eq!(put(old, new), want, "{new:?} for {old:?}");
        }
    }

    /// So typed it is seen as it was beside another word (L129).
    #[test]
    fn a_number_typed_from_its_other_end_is_the_same_one() {
        let word = |text: &str, has: &[Has]| Word {
            letters: text.chars().zip(has.iter().copied()).collect(),
            after: Some(0),
        };
        let year = [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
        let old = [
            word("due", &[0; 3]),
            word("2026-05-14,", &year),
            word("noon", &[2; 4]),
        ];
        let has = |new: &[&str]| -> Vec<Vec<Has>> {
            let new: Vec<Vec<char>> = new.iter().map(|w| w.chars().collect()).collect();
            let new: Vec<&[char]> = new.iter().map(Vec::as_slice).collect();
            carried(&old, &new)
                .into_iter()
                .map(|(has, _)| has)
                .collect()
        };
        let turned = vec![0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0];
        assert_eq!(has(&["14-05-2026,", "noon"]), [turned, vec![2; 4]]);
        assert_eq!(
            has(&["due", "2026-05-14,"]),
            [vec![0; 3], year.to_vec()],
            "as it was"
        );
    }

    #[test]
    fn a_link_stays_on_its_own_words() {
        for (old, new, want) in [
            // Put in beside it, at the ends of the text and inside it.
            ("OPEN_IT", "now open it", "now OPEN_IT"),
            ("OPEN_IT", "open it now", "OPEN_IT now"),
            ("OPEN_IT", "open now it", "OPEN_NOW_IT"),
            ("see THE_DESK", "see the desk now", "see THE_DESK now"),
            ("THE_DESK is it", "so the desk is it", "so THE_DESK is it"),
            (
                "see THE_DESK or",
                "see the desk, now or",
                "see THE_DESK, now or",
            ),
            (
                "see THE_DESK or",
                "see at the desk or",
                "see at THE_DESK or",
            ),
            // Two of them, side by side.
            ("HOME ABOUT", "home and about", "HOME and ABOUT"),
            // Another word in its place, and its own written differently.
            ("see THE_DESK or", "see the hall or", "see THE_HALL or"),
            (
                "see NOON or so",
                "see monday morning or so",
                "see MONDAY_MORNING or so",
            ),
            ("PORTAL", "portals", "PORTALS"),
            ("PORTAL", "oprtal", "OPRTAL"),
            ("OPEN", "poen", "POEN"),
            ("ID", "di", "DI"),
            // One word, and another sign and word after it (row L166).
            ("HANDBOOK", "handbook, indeed", "HANDBOOK, indeed"),
            // A part of a word, as a note's mark is, that is taken off it.
            (
                "the reportSEVEN says",
                "the report quickly seven says",
                "the report quickly SEVEN says",
            ),
            (
                "the reportSEVEN says",
                "the report seven quickly says",
                "the report SEVEN quickly says",
            ),
            (
                "the reportSEVEN says",
                "the report sevens says",
                "the report SEVENS says",
            ),
            ("the reportSEVEN says", "the report says", "the report says"),
            (
                "see seven in reportSEVEN",
                "see seven in the report",
                "see seven in the report",
            ),
            // Cut short to what it is on, and made much longer.
            (
                "please read all of THE_RULES today",
                "the rules",
                "THE_RULES",
            ),
            (
                "THE_RULES",
                "please read the rules before you come along on monday",
                "please read THE_RULES before you come along on monday",
            ),
            // A wholly new text, a word of it there by chance, and as many.
            (
                "OPEN_THE_STAFF_PORTAL",
                "lunch is at noon",
                "lunch is at noon",
            ),
            (
                "send it to THE_REGIONAL_OFFICE today",
                "nobody comes to work on sunday in the afternoon",
                "nobody comes to work on sunday in the afternoon",
            ),
        ] {
            let got = put_by(carried_on_words, old, new);
            assert_eq!(got, want, "{new:?} for {old:?}");
        }
    }

    #[test]
    fn as_many_as_there_are_words_are_compared() {
        let long = |n: usize| {
            (0..n)
                .map(|k| format!("w{k}"))
                .collect::<Vec<_>>()
                .join(" ")
        };
        let old = format!("{} THE_END", long(3000));
        assert_eq!(
            put(&old, &format!("x {} the end", long(3000))),
            format!("x {old}")
        );
        // Too many to compare: those at both ends are still told.
        let new = format!("w0 {} the end", long(3000).replace('w', "v"));
        let put = put(&old, &new);
        assert!(
            put.starts_with("w0 v0 ") && put.ends_with("v2999 THE_END"),
            "{}",
            &put[put.len() - 40..]
        );
    }
}
