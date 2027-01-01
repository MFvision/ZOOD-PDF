//! What the letters of a text have — a line under them, a look — carried to
//! the words that are put in its place.
//!
//! Nobody says which of the new words stand for which of the old ones, so
//! they are compared: the words that stayed keep what they had, and each that
//! was changed has what the one it stands for did.
use std::ops::Range;

/// Pairs of an old word and a new one compared at most: a thousand words
/// changed at both ends. Of more, those between are taken for new ones.
const MAX_COMPARED: usize = 1 << 20;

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
    let same = |o: usize, n: usize| old[o].letters.iter().map(|(c, _)| c).eq(new[n]);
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
    let from = stands_for(old, new);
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
            between(old, o)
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
/// last ones stay raised.
fn changed(old: &[(char, Has)], new: &[char]) -> Vec<Has> {
    let start = old.iter().zip(new).take_while(|(a, b)| a.0 == **b).count();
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
fn longest_common(a: usize, b: usize, same: impl Fn(usize, usize) -> bool) -> Vec<(usize, usize)> {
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

    /// `new` in the place of `old`, written the same way.
    fn put(old: &str, new: &str) -> String {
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
