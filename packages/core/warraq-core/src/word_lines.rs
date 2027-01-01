//! The lines under a paragraph's words and through them, when it is moved,
//! changed or taken off.
//!
//! A page draws such a line beside its text. Which of its lines are the
//! words' own is read off the page as drawn (`line_looks`), and which
//! operators draw them is asked of the file (`warraq_pdf::word_lines`).
//! Words that are changed keep the line that was under them: each new letter
//! has what the one it stands for had, and where the letters stand is read
//! off the page again once they are on it, whatever font they are set in and
//! wherever their lines break.
use std::ops::Range;

use warraq_pdf::word_lines::{DrawnLine, NewLine};
use warraq_render::LookLine;
use warraq_text::TextLine;

use crate::edit_view::Rect;
use crate::line_looks::PageLooks;

/// How closely a line the file draws and the same one read off the page have
/// to agree, in points; and the gap that may be between two pieces of one,
/// which is the reader's own measure (`line_looks`).
const SAME_PLACE: f32 = 0.35;
const GAP: f32 = 0.6;
/// Kinds of lines one paragraph has at most, a bit of `Under` each.
const MAX_KINDS: usize = Under::BITS as usize;
/// Pairs of an old word and a new one compared at most: a thousand words
/// changed at both ends. Of more, those between are taken for new ones.
const MAX_COMPARED: usize = 1 << 20;

/// Which kinds of lines a letter has under it or through it, a bit each.
type Under = u64;

/// Lines that lie alike to their words, in one colour.
struct Kind {
    /// The one of the page's that new ones are drawn like.
    like: usize,
    through: bool,
    /// How far under the baseline, and how thick, in the size of the words.
    down: f32,
    thick: f32,
    size: f32,
    color: Option<[u8; 3]>,
}

/// A word, and what is under the blank after it: `None` where its line ends.
struct Word {
    letters: Vec<(char, Under)>,
    after: Option<Under>,
}

/// The lines that are a paragraph's own.
#[derive(Default)]
pub(crate) struct OwnLines {
    /// Those the page draws that make them.
    pub drawn: Vec<usize>,
    /// The boxes they are in.
    pub boxes: Vec<Rect>,
    kinds: Vec<Kind>,
    words: Vec<Word>,
}

/// The size a line is set in, and its baseline.
fn set(line: &TextLine) -> (f32, f32) {
    let size = line.height / 1.2;
    (size, line.y + size)
}

/// Where the words of a line are among its characters.
fn words(chars: &[char]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = vec![];
    for (k, _) in chars.iter().enumerate().filter(|(_, c)| !c.is_whitespace()) {
        match out.last_mut().filter(|word| word.end == k) {
            Some(word) => word.end += 1,
            None => out.push(k..k + 1),
        }
    }
    out
}

impl OwnLines {
    /// The own lines of a paragraph of `lines`, made of `drawn`.
    pub fn of(lines: &[TextLine], looks: &PageLooks, drawn: &[DrawnLine]) -> OwnLines {
        let mut own = OwnLines::default();
        for line in lines {
            let (size, baseline) = set(line);
            let mut here: Vec<(LookLine, Under)> = vec![];
            for (look, through) in looks.own_lines(line) {
                let Some(made_of) = made_of(&look, drawn) else {
                    continue;
                };
                let kind = own.kind(Kind {
                    like: made_of[0],
                    through,
                    down: (look.y - baseline) / size,
                    thick: look.thick / size,
                    size,
                    color: look.color,
                });
                // As many as that are a drawing's, not a text's.
                let Some(kind) = kind else {
                    return OwnLines::default();
                };
                own.drawn.extend(made_of);
                own.boxes.push((
                    look.from,
                    look.y - look.thick / 2.0,
                    look.to - look.from,
                    look.thick,
                ));
                here.push((look, 1 << kind));
            }
            own.words.extend(words_of(line, &here));
        }
        own.drawn.sort_unstable();
        own.drawn.dedup();
        own
    }

    pub fn is_empty(&self) -> bool {
        self.drawn.is_empty()
    }

    /// The number of a kind: a new one, or one there is that is like it.
    fn kind(&mut self, kind: Kind) -> Option<usize> {
        let alike = |k: &Kind| {
            (k.through, k.color) == (kind.through, kind.color)
                && (k.down - kind.down).abs() < 0.06
                && (k.thick - kind.thick).abs() < 0.03
        };
        if let Some(known) = self.kinds.iter().position(alike) {
            return Some(known);
        }
        if self.kinds.len() >= MAX_KINDS {
            return None;
        }
        self.kinds.push(kind);
        Some(self.kinds.len() - 1)
    }

    /// The lines to draw with the words that are set in the paragraph now,
    /// which stand on the page in `lines`.
    pub fn under(&self, lines: &[TextLine]) -> Vec<NewLine> {
        let texts: Vec<Vec<char>> = lines.iter().map(|l| l.text.chars().collect()).collect();
        let new: Vec<&[char]> = texts
            .iter()
            .flat_map(|chars| words(chars).into_iter().map(|word| &chars[word]))
            .collect();
        let mut carried = carried(&self.words, &new).into_iter();
        let mut out = vec![];
        for (line, chars) in lines.iter().zip(&texts) {
            let mut under: Vec<Under> = vec![0; chars.len()];
            let mut blank: Option<(usize, Under)> = None;
            for word in words(chars) {
                let Some((letters, after)) = carried.next() else {
                    break;
                };
                if let Some((from, held)) = blank.replace((word.end, after)) {
                    under[from..word.start].fill(held);
                }
                under[word].copy_from_slice(&letters);
            }
            let (size, baseline) = set(line);
            for (k, kind) in self.kinds.iter().enumerate() {
                let stretches = stretches(line, chars, &under, 1 << k).into_iter();
                out.extend(stretches.map(|(from, to)| NewLine {
                    like: kind.like,
                    from,
                    to,
                    y: baseline + kind.down * size,
                    times: size / kind.size,
                }));
            }
        }
        out
    }
}

/// Which of the lines the page draws make `look`, when together they cover
/// it from end to end.
fn made_of(look: &LookLine, drawn: &[DrawnLine]) -> Option<Vec<usize>> {
    let mut on: Vec<&DrawnLine> = drawn
        .iter()
        .filter(|d| (d.y - look.y).abs() <= SAME_PLACE)
        .filter(|d| d.from >= look.from - SAME_PLACE && d.to <= look.to + SAME_PLACE)
        .collect();
    on.sort_by(|a, b| a.from.total_cmp(&b.from));
    let mut reach = look.from;
    for d in &on {
        if d.from - reach > GAP {
            return None;
        }
        reach = reach.max(d.to);
    }
    let whole = !on.is_empty() && look.to - reach <= SAME_PLACE;
    whole.then(|| on.iter().map(|d| d.number).collect())
}

/// The words of a line and what is under each of their letters.
fn words_of(line: &TextLine, here: &[(LookLine, Under)]) -> Vec<Word> {
    let chars: Vec<char> = line.text.chars().collect();
    let under = |k: usize| -> Under {
        let Some((x0, x1)) = line.spans.get(k) else {
            return 0;
        };
        let middle = (x0 + x1) / 2.0;
        here.iter()
            .filter(|(look, _)| (look.from..=look.to).contains(&middle))
            .fold(0, |all, (_, kind)| all | kind)
    };
    let words = words(&chars);
    words
        .iter()
        .enumerate()
        .map(|(n, word)| Word {
            letters: word.clone().map(|k| (chars[k], under(k))).collect(),
            after: words
                .get(n + 1)
                .map(|next| (word.end..next.start).fold(Under::MAX, |all, k| all & under(k))),
        })
        .collect()
}

/// What the first letter of a word has under it, and the last.
fn first(word: &[(char, Under)]) -> Under {
    word.first().map_or(0, |(_, under)| *under)
}

fn last(word: &[(char, Under)]) -> Under {
    word.last().map_or(0, |(_, under)| *under)
}

/// What most of these letters have.
fn most<'a>(letters: impl Iterator<Item = &'a (char, Under)>) -> Under {
    let mut counts = [0usize; MAX_KINDS];
    let mut all = 0;
    for (_, under) in letters {
        all += 1;
        for (k, count) in counts.iter_mut().enumerate() {
            *count += usize::from(under & (1 << k) != 0);
        }
    }
    let kinds = counts.iter().enumerate().filter(|(_, n)| **n * 2 > all);
    kinds.fold(0, |most, (k, _)| most | (1 << k))
}

/// For each new word, what its letters have under them and what the blank
/// after it has. Words that stayed keep theirs; as many words in the place of
/// others have what those had, each what its own had; and words that were put
/// in have what was there between the two they stand between.
fn carried(old: &[Word], new: &[&[char]]) -> Vec<(Vec<Under>, Under)> {
    let mut out: Vec<Vec<Under>> = vec![vec![]; new.len()];
    let mut from: Vec<Option<usize>> = vec![None; new.len()];
    let same = |o: usize, n: usize| old[o].letters.iter().map(|(c, _)| c).eq(new[n]);
    let stayed = longest_common(old.len(), new.len(), same);
    let (mut o, mut n) = (0, 0);
    for (next_o, next_n) in stayed.into_iter().chain([(old.len(), new.len())]) {
        let (gone, come) = (o..next_o, n..next_n);
        if gone.len() == come.len() {
            for (o, n) in gone.zip(come) {
                out[n] = changed(&old[o].letters, new[n]);
                from[n] = Some(o);
            }
        } else {
            let under = if gone.is_empty() {
                between(old, o)
            } else {
                most(old[gone].iter().flat_map(|word| &word.letters))
            };
            for n in come {
                out[n] = vec![under; new[n].len()];
            }
        }
        if let (Some(word), Some(out)) = (old.get(next_o), out.get_mut(next_n)) {
            *out = word.letters.iter().map(|(_, under)| *under).collect();
            from[next_n] = Some(next_o);
        }
        (o, n) = (next_o + 1, next_n + 1);
    }
    let blanks: Vec<Under> = (0..new.len())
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

/// What is under the place before the word `o`, where another is put in.
fn between(words: &[Word], o: usize) -> Under {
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

/// What the letters of a word have that another stands in the place of: the
/// letters both begin and end with keep what they had.
fn changed(old: &[(char, Under)], new: &[char]) -> Vec<Under> {
    let start = old.iter().zip(new).take_while(|(a, b)| a.0 == **b).count();
    let rest = old[start..].iter().rev().zip(new[start..].iter().rev());
    let end = rest.take_while(|(a, b)| a.0 == **b).count();
    let middle = &old[start..old.len() - end];
    let under = if !middle.is_empty() {
        most(middle.iter())
    } else if start > 0 {
        last(&old[..start])
    } else {
        first(old)
    };
    let had = |letters: &[(char, Under)]| -> Vec<Under> {
        letters.iter().map(|(_, under)| *under).collect()
    };
    let mut out = had(&old[..start]);
    out.resize(new.len() - end, under);
    out.extend(had(&old[old.len() - end..]));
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

/// From where to where a line of text has `kind` under it, as it is seen.
fn stretches(line: &TextLine, chars: &[char], under: &[Under], kind: Under) -> Vec<(f32, f32)> {
    let has = |k: &usize| under[*k] & kind != 0;
    let mut order: Vec<usize> = (0..chars.len()).collect();
    if line.spans.len() != chars.len() {
        // Where its letters stand is not known: under all of it, or not.
        let mut letters = order.iter().filter(|k| !chars[**k].is_whitespace());
        let all = letters.all(has) && !order.is_empty();
        return if all {
            vec![(line.x, line.x + line.width)]
        } else {
            vec![]
        };
    }
    let middle = |k: &usize| line.spans[*k].0 + line.spans[*k].1;
    order.sort_by(|a, b| middle(a).total_cmp(&middle(b)));
    order
        .chunk_by(|a, b| has(a) == has(b))
        .filter(|run| run.first().is_some_and(has))
        .map(|run| {
            let spans = || run.iter().map(|k| line.spans[*k]);
            let from = spans().map(|s| s.0).fold(f32::MAX, f32::min);
            (from, spans().map(|s| s.1).fold(f32::MIN, f32::max))
        })
        .filter(|(from, to)| to > from)
        .collect()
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
                    letters.push((small, Under::from(small != c)));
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
            out.extend(word.iter().zip(letters).map(|(c, under)| match under {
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

    fn line(text: &str, rtl: bool) -> TextLine {
        let n = text.chars().count();
        let span = |k: usize| (10.0 * k as f32, 10.0 * (k + 1) as f32);
        TextLine {
            text: text.into(),
            x: 0.0,
            y: 90.0,
            width: 10.0 * n as f32,
            height: 12.0,
            direction: warraq_text::Direction::Ltr,
            spans: (0..n)
                .map(|k| span(if rtl { n - 1 - k } else { k }))
                .collect(),
            turned: None,
        }
    }

    #[test]
    fn a_line_is_drawn_as_far_as_what_is_over_it() {
        let of = |line: &TextLine, under: &[Under]| {
            let chars: Vec<char> = line.text.chars().collect();
            stretches(line, &chars, under, 1)
        };
        assert_eq!(
            of(&line("ab cd", false), &[1, 1, 0, 1, 1]),
            [(0.0, 20.0), (30.0, 50.0)]
        );
        assert_eq!(of(&line("ab cd", false), &[1, 1, 1, 1, 3]), [(0.0, 50.0)]);
        assert_eq!(of(&line("ab cd", false), &[2, 2, 2, 2, 2]), []);
        // From the right, the first letters stand last.
        assert_eq!(of(&line("ab cd", true), &[1, 1, 0, 0, 0]), [(30.0, 50.0)]);
        // Where the letters are is not known.
        let mut odd = line("ab cd", false);
        odd.spans.pop();
        assert_eq!(of(&odd, &[1, 1, 0, 1, 1]), [(0.0, 50.0)]);
        assert_eq!(of(&odd, &[1, 1, 0, 1, 0]), []);
        assert_eq!(of(&line("", false), &[]), []);
    }

    #[test]
    fn a_line_is_made_of_what_covers_it_and_of_nothing_else() {
        let look = LookLine {
            from: 100.0,
            to: 200.0,
            y: 50.0,
            thick: 0.6,
            color: None,
        };
        let made = |drawn: &[(f32, f32, f32)]| {
            let drawn: Vec<DrawnLine> = drawn
                .iter()
                .enumerate()
                .map(|(number, &(from, to, y))| DrawnLine {
                    number,
                    from,
                    to,
                    y,
                })
                .collect();
            made_of(&look, &drawn)
        };
        assert_eq!(made(&[(100.0, 200.0, 50.0)]), Some(vec![0]));
        // Piece by piece, in any order, and drawn twice.
        let pieces = [
            (150.2, 200.0, 50.1),
            (100.0, 150.0, 50.0),
            (100.0, 150.0, 50.0),
        ];
        assert_eq!(made(&pieces), Some(vec![1, 2, 0]));
        // Beside another, which is not on it.
        let two = [
            (60.0, 300.0, 50.0),
            (100.0, 200.0, 50.0),
            (100.0, 200.0, 53.0),
        ];
        assert_eq!(made(&two), Some(vec![1]));
        // Not all of it is there: whatever draws the rest is not known.
        assert_eq!(made(&[(100.0, 140.0, 50.0), (160.0, 200.0, 50.0)]), None);
        assert_eq!(made(&[(100.0, 180.0, 50.0)]), None);
        assert_eq!(made(&[(120.0, 200.0, 50.0)]), None);
        assert_eq!(made(&[(60.0, 300.0, 50.0)]), None);
        assert_eq!(made(&[]), None);
    }
}
