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
use warraq_pdf::word_lines::{DrawnLine, NewLine};
use warraq_render::LookLine;
use warraq_text::TextLine;

use crate::carry::{carried, words, Has, Word};
use crate::edit_view::Rect;
use crate::line_looks::{strands, PageLooks, GAP};

/// How closely a line the file draws and the same one read off the page have
/// to agree, in points.
const SAME_PLACE: f32 = 0.35;
/// Kinds of lines one paragraph has at most, a bit of `Under` each.
const MAX_KINDS: usize = Under::BITS as usize;

/// Which kinds of lines a letter has under it or through it, a bit each.
type Under = Has;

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
pub(crate) fn set(line: &TextLine) -> (f32, f32) {
    let size = line.height / 1.2;
    (size, line.y + size)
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
        let mut out = vec![];
        for (line, (chars, under)) in lines.iter().zip(carried_to(&self.words, lines, carried)) {
            let (size, baseline) = set(line);
            for (k, kind) in self.kinds.iter().enumerate() {
                let stretches = stretches(line, &chars, &under, 1 << k).into_iter();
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

/// The characters of each of these lines, and what each has of what the words
/// had that they stand in the place of, as `carried` has it.
pub(crate) fn carried_to(
    old: &[Word],
    lines: &[TextLine],
    carried: impl Fn(&[Word], &[&[char]]) -> Vec<(Vec<Has>, Has)>,
) -> Vec<(Vec<char>, Vec<Has>)> {
    let texts: Vec<Vec<char>> = lines.iter().map(|l| l.text.chars().collect()).collect();
    let new: Vec<&[char]> = texts
        .iter()
        .flat_map(|chars| words(chars).into_iter().map(|word| &chars[word]))
        .collect();
    let mut carried = carried(old, &new).into_iter();
    let mut out = vec![];
    for chars in &texts {
        let mut has: Vec<Has> = vec![0; chars.len()];
        let mut blank: Option<(usize, Has)> = None;
        for word in words(chars) {
            let Some((letters, after)) = carried.next() else {
                break;
            };
            if let Some((from, held)) = blank.replace((word.end, after)) {
                has[from..word.start].fill(held);
            }
            has[word].copy_from_slice(&letters);
        }
        out.push(has);
    }
    texts.into_iter().zip(out).collect()
}

/// Which of the lines the page draws make `look`, when together they cover
/// it from end to end.
fn made_of(look: &LookLine, drawn: &[DrawnLine]) -> Option<Vec<usize>> {
    let level = drawn.iter().filter(|d| (d.y - look.y).abs() <= SAME_PLACE);
    let mut level: Vec<&DrawnLine> = level.collect();
    level.sort_by(|a, b| a.from.total_cmp(&b.from));
    let within = |d: &DrawnLine| d.from >= look.from - SAME_PLACE && d.to <= look.to + SAME_PLACE;
    // A piece of a line that goes on past it is that one's, though it lies all
    // in it: words were set down on a line that was there.
    let strands = strands(level.iter().map(|d| (d.from, d.to)));
    let mut past: Vec<bool> = vec![false; level.len()];
    for (d, strand) in level.iter().zip(&strands) {
        past[*strand] |= !within(d);
    }
    let whole = level.iter().zip(&strands).filter(|(_, s)| !past[**s]);
    let any = level.iter().filter(|d| within(d));
    covering(look, whole.map(|(d, _)| *d).collect())
        .or_else(|| covering(look, any.copied().collect()))
}

/// The numbers of `on`, in the order they begin, when they cover `look`.
fn covering(look: &LookLine, on: Vec<&DrawnLine>) -> Option<Vec<usize>> {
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
pub(crate) fn words_of(line: &TextLine, here: &[(LookLine, Under)]) -> Vec<Word> {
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

/// From where to where a line of text has `kind` under it, as it is seen.
pub(crate) fn stretches(
    line: &TextLine,
    chars: &[char],
    under: &[Under],
    kind: Under,
) -> Vec<(f32, f32)> {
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
