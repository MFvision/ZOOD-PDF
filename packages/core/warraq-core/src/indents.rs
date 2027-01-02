//! Where the lines of a text begin, for the words that are put in its place.
//!
//! An item of a list stands away from its number and goes on under its words,
//! a paragraph begins a little further in, and an answer stands in the column
//! of its label. All a page says of that is where each word is, and words set
//! again with one blank between them, each row from the edge, lost it.
//!
//! What a text shows is read line by line, those its writer ended
//! (`HeldText::breaks`), and each line of the new one is set like the one its
//! words come from (`carry`).
use std::collections::{BTreeMap, HashMap, HashSet};

use warraq_text::{
    base_direction, marker_and_words, Alignment, Direction, Paragraph, Ruled, TextLine,
};

use crate::carry::{stands_for, words, Word};
use crate::edit_view::HeldText;
use crate::line_ends::baseline;

/// Places that are this near to each other are one, in the size of the text.
const ONE_PLACE: f32 = 0.25;
/// A gap is no blank when it is wider than this, in the size of the text, and
/// in a row that runs on than this many of the gaps beside it.
const WIDE: f32 = 0.75;
const WIDER_THAN_OTHERS: f32 = 1.8;
/// Gaps of a row that differ by no more than this share are even: its words
/// were drawn out to fill it, or its letters were set apart.
const EVEN: f32 = 1.15;
/// Blanks of a row that was drawn out are wider than another's, by this much at
/// least for one of a text's rows.
const DRAWN_OUT: f32 = 1.08;
/// How wide a blank is where no row shows one, in the size of the text.
const BLANK: f32 = 0.25;

/// A row of a text: how far from the edge the text starts at it does, and how
/// far from the other one it ends.
struct Row {
    start: f32,
    short: f32,
    /// What is between most of its words.
    blank: Option<f32>,
    /// Its words that stand away from those before them, by their number in
    /// the text, and where.
    stops: Vec<(usize, f32)>,
    /// The direction it is read in, where its first letter says otherwise.
    base: Option<Direction>,
}

/// A line of the text that its writer ended, with the rows it takes.
struct Line {
    first: f32,
    rest: f32,
    /// Where the words after its number or bullet begin, when it has one.
    marked: Option<f32>,
    /// The direction it is read in, where its first letter says otherwise.
    base: Option<Direction>,
}

/// How the lines of a text are set.
pub(crate) struct Indents {
    lines: Vec<Line>,
    /// Its words, the line each is in, and the place of those that have one.
    words: Vec<Word>,
    of: Vec<usize>,
    stops: HashMap<usize, f32>,
    /// The first word of each of its rows and the last.
    rows: Vec<(usize, usize)>,
    /// How its rows are aligned, where their places tell more than their box.
    pub alignment: Alignment,
    /// How much wider each line of the page is than its words with one blank
    /// between two.
    loose: Vec<f32>,
}

/// Where the letters of a row stand, as far from the edge as its text starts
/// at: where each begins and ends.
type Places = Vec<(f32, f32)>;

/// What is between the words of a row.
#[derive(Default)]
struct Gaps {
    /// The words with more than a blank before them, by their numbers in it,
    /// and where what comes after that begins.
    wide: Vec<(usize, f32)>,
    /// How much wider that makes it than blanks would.
    loose: f32,
    /// What is between most of its words.
    usual: Option<f32>,
}

/// The places that are not those of words with a blank between them.
///
/// `words` are where the words of a row begin and end, in the order they are
/// read, and `runs_on` says that the text goes on in the row after it.
fn apart(words: &[(f32, f32)], size: f32, runs_on: bool) -> Gaps {
    let mut across: Vec<usize> = (0..words.len()).collect();
    across.sort_by(|a, b| words[*a].0.total_cmp(&words[*b].0));
    // Each gap with the word after it, where that is the next to be read too:
    // words of the other direction stand the other way round. Where all that
    // was read so far stands before the gap, the word after it is the next one,
    // at whichever end of such words it stands.
    let mut furthest = 0;
    let gaps: Vec<(f32, Option<usize>)> = (across.windows(2).enumerate())
        .map(|(n, pair)| {
            furthest = pair[0].max(furthest);
            let next = (pair[1] == pair[0] + 1).then_some(pair[1]);
            let next = next.or_else(|| (furthest == n).then_some(n + 1));
            (words[pair[1]].0 - words[pair[0]].1, next)
        })
        .collect();
    let mut sizes: Vec<f32> = gaps.iter().map(|(gap, _)| *gap).collect();
    sizes.sort_by(f32::total_cmp);
    let (Some(least), Some(most)) = (sizes.first(), sizes.last()) else {
        return Gaps::default();
    };
    let usual = sizes[(sizes.len() - 1) / 2];
    let even = sizes.len() > 1 && *most <= EVEN * least;
    let wide = |gap: f32| {
        gap > WIDE * size
            && !even
            && (!runs_on || (sizes.len() > 1 && gap > WIDER_THAN_OTHERS * usual))
    };
    let wide: Vec<(f32, usize, f32)> = (gaps.iter().zip(&across[1..]))
        .filter_map(|((gap, next), at)| Some((*gap, (*next)?, words[*at].0)))
        .filter(|(gap, ..)| wide(*gap))
        .collect();
    let blank = if usual > WIDE * size {
        BLANK * size
    } else {
        usual.max(0.0)
    };
    let loose = wide.iter().map(|(gap, ..)| (gap - blank).max(0.0)).sum();
    Gaps {
        wide: wide.into_iter().map(|(_, word, at)| (word, at)).collect(),
        loose,
        usual: Some(usual),
    }
}

/// Whether the rows of a text were drawn out to end at one edge: those that ran
/// out of room do, and not all blanks of the text are alike. Words that are
/// not drawn out may end there too, by chance.
fn drawn_out(full: &[(f32, Option<f32>)], ends: &[f32], near: f32) -> bool {
    let even = !full.is_empty() && full.iter().all(|(short, _)| short.abs() <= near);
    let blanks = || (full.iter().filter_map(|(_, blank)| *blank)).chain(ends.iter().copied());
    let least = blanks().fold(f32::MAX, f32::min);
    even && blanks().any(|blank| blank > DRAWN_OUT * least)
}

/// The place that more than half of these share.
fn shared(places: impl Iterator<Item = f32> + Clone, near: f32) -> Option<f32> {
    let all = places.clone().count();
    let with = |place: f32| places.clone().filter(move |p| (p - place).abs() <= near);
    (places.clone()).find(|place| 2 * with(*place).count() > all)
}

/// How many of the lines from the one numbered `from` on stand in one row,
/// each after the one before it: what stands far away from the rest, like the
/// words after a number, is read as a line of its own.
fn one_row(lines: &[TextLine], from: usize, size: f32, goes_on: impl Fn(usize) -> bool) -> usize {
    let near = ONE_PLACE * size;
    let after = |k: usize| {
        let (Some(a), Some(b)) = (lines.get(k), lines.get(k + 1)) else {
            return false;
        };
        let beside = b.x + near >= a.x + a.width || a.x + near >= b.x + b.width;
        goes_on(k) && beside && (baseline(a) - baseline(b)).abs() <= near
    };
    1 + (from..lines.len()).take_while(|k| after(*k)).count()
}

impl Indents {
    pub fn read(how: &HeldText, para: &Paragraph, size: f32) -> Indents {
        let (left, right) = how.edges();
        let rtl = para.direction == Direction::Rtl;
        let near = ONE_PLACE * size;
        let known = how.breaks.len() + 1 == how.lines.len();
        let ended = |k: usize| k + 1 == how.lines.len() || (known && how.breaks[k] > 0);
        let from_edge = |(x0, x1): (f32, f32)| {
            if rtl {
                (right - x1, right - x0)
            } else {
                (x0 - left, x1 - left)
            }
        };
        let mut out = Indents {
            lines: vec![],
            words: vec![],
            of: vec![],
            stops: HashMap::new(),
            rows: vec![],
            alignment: para.alignment,
            loose: vec![],
        };
        // The rows of the line that is being read, and whether the rows of
        // each after its first begin where the words after its number do.
        let mut rows: Vec<Row> = vec![];
        let (mut marked, mut item) = (None, false);
        // The rows that ran out of room: how far from the edge each ends, and
        // its blanks; and those of the rows that end a line.
        let (mut full, mut ends) = (vec![], vec![]);
        let mut at = 0;
        while at < how.lines.len() {
            let pieces = one_row(&how.lines, at, size, |k| !ended(k));
            let last = at + pieces - 1;
            let row = &how.lines[at..=last];
            at += pieces;
            let runs_on = !ended(last);
            let first_word = out.words.len();
            // What the row says, and where its letters are and its words.
            let (mut text, mut places) = (String::new(), Some(vec![]));
            let mut stops: Vec<(usize, f32)> = vec![];
            let (mut start, mut end) = (f32::MAX, f32::MIN);
            let (mut most_words, mut blank) = (0, None);
            for line in row {
                let chars: Vec<char> = line.text.chars().collect();
                let its: Places = if line.spans.len() == chars.len() {
                    line.spans.iter().map(|span| from_edge(*span)).collect()
                } else {
                    vec![]
                };
                let (from, to) = from_edge((line.x, line.x + line.width));
                let mut placed: Vec<(f32, f32)> = vec![];
                let before = out.words.len();
                for word in words(&chars) {
                    let its = its.get(word.clone()).unwrap_or(&[]);
                    let from = its.iter().map(|p| p.0).fold(f32::MAX, f32::min);
                    let to = its.iter().map(|p| p.1).fold(f32::MIN, f32::max);
                    placed.push((from, to));
                    out.of.push(out.lines.len());
                    out.words.push(Word {
                        letters: chars[word].iter().map(|c| (*c, 0)).collect(),
                        after: None,
                    });
                }
                let mut gaps = Gaps::default();
                if !its.is_empty() {
                    gaps = apart(&placed, size, runs_on);
                }
                out.loose.push(gaps.loose);
                if placed.len() > most_words {
                    (most_words, blank) = (placed.len(), gaps.usual);
                }
                // A piece of its own stands away from the one before it.
                if before > first_word {
                    stops.push((before, from));
                }
                stops.extend(gaps.wide.into_iter().map(|(n, at)| (before + n, at)));
                if !text.is_empty() {
                    text.push(' ');
                    places = places.map(|mut all: Places| {
                        all.push((end, from));
                        all
                    });
                }
                text.push_str(&line.text);
                places = places.filter(|_| !its.is_empty()).map(|mut all| {
                    all.extend(its);
                    all
                });
                (start, end) = (start.min(from), end.max(to));
            }
            if out.words.len() > first_word {
                out.rows.push((first_word, out.words.len() - 1));
            }
            if rows.is_empty() {
                // Where the words begin that come after the number. Of words of
                // the other direction the first letter stands at the far end.
                marked = marker_and_words(&text).and_then(|(_, at)| {
                    let letter = text.get(..at)?.chars().count();
                    let words = places.as_ref()?.get(letter..)?.iter();
                    let from = words.map(|place| place.0).fold(f32::MAX, f32::min);
                    Some(from).filter(|from| *from > start && *from < f32::MAX)
                });
            }
            // The direction is that of the most of it: a number has none.
            let most = row.iter().max_by_key(|line| line.text.len());
            let direction = most.map_or(para.direction, |line| line.direction);
            rows.push(Row {
                start,
                short: (right - left) - end,
                blank,
                stops,
                base: (base_direction(&text) != direction).then_some(direction),
            });
            if runs_on {
                continue;
            }
            let (head, later) = (&rows[0], &rows[1..]);
            let rest = shared(later.iter().map(|row| row.start), near);
            item |= marked
                .zip(rest)
                .is_some_and(|(at, rest)| (at - rest).abs() <= near);
            out.lines.push(Line {
                first: head.start,
                // Not known yet of one that has no more rows.
                rest: rest.unwrap_or(f32::NAN),
                marked,
                base: head.base,
            });
            full.extend(rows[..later.len()].iter().map(|row| (row.short, row.blank)));
            ends.extend(rows.last().and_then(|row| row.blank));
            out.stops.extend(rows.drain(..).flat_map(|row| row.stops));
        }
        let from_start = matches!(out.alignment, Alignment::Start | Alignment::Justify);
        if !from_start && !item {
            out.lines.clear();
            return out;
        }
        if drawn_out(&full, &ends, near) {
            out.alignment = Alignment::Justify;
        } else if !from_start {
            out.alignment = Alignment::Start;
        }
        out.settle(near);
        out
    }

    /// Says where the lines go on that have one row: as others of the text
    /// that begin where they do, or under the words after their number.
    fn settle(&mut self, near: f32) {
        let told: Vec<(f32, bool, f32)> = (self.lines.iter())
            .filter(|line| !line.rest.is_nan())
            .map(|line| (line.first, line.marked.is_some(), line.rest))
            .collect();
        for line in self.lines.iter_mut().filter(|line| line.rest.is_nan()) {
            let like = told.iter().find(|(first, marked, _)| {
                (first - line.first).abs() <= near && *marked == line.marked.is_some()
            });
            line.rest = like.map_or(line.marked.unwrap_or(line.first), |(_, _, rest)| *rest);
        }
        // What is as good as at the edge is there.
        for line in &mut self.lines {
            for place in [&mut line.first, &mut line.rest] {
                if *place <= near {
                    *place = 0.0;
                }
            }
        }
    }

    /// How wide the line number `line` of the page would be with one blank
    /// between two words.
    pub fn tight(&self, line: usize, width: f32) -> f32 {
        width - self.loose.get(line).copied().unwrap_or(0.0)
    }

    /// How each line of `text` is set that is put in the place of this one.
    /// None when there is
    /// nothing to say: all begin at the edge, a blank between two words.
    pub fn of(&self, text: &str) -> Vec<Ruled> {
        let mut out = vec![];
        if self.lines.is_empty() {
            return out;
        }
        // The words of each line, and where each begins there.
        let lines: Vec<(&str, Vec<char>)> = (text.split('\n'))
            .map(|line| (line, line.chars().collect()))
            .collect();
        let of_line: Vec<Vec<std::ops::Range<usize>>> =
            lines.iter().map(|(_, chars)| words(chars)).collect();
        let new: Vec<&[char]> = (lines.iter().zip(&of_line))
            .flat_map(|((_, chars), words)| words.iter().map(|word| &chars[word.clone()]))
            .collect();
        let from = stands_for(&self.words, &new);
        // Where each old word is now: in which line, and which of its words.
        let places = (of_line.iter().enumerate())
            .flat_map(|(line, words)| (0..words.len()).map(move |word| (line, word)));
        let now: HashMap<usize, (usize, usize)> = (from.iter().zip(places))
            .filter_map(|(old, place)| Some(((*old)?, place)))
            .collect();
        let mut rows: Vec<Vec<(usize, usize)>> = vec![vec![]; lines.len()];
        for (first, last) in &self.rows {
            let (Some(a), Some(b)) = (now.get(first), now.get(last)) else {
                continue;
            };
            if a.0 == b.0 && a.1 <= b.1 && b.1 - a.1 == last - first {
                rows[a.0].push((a.1, b.1));
            }
        }
        let mut taken: HashSet<usize> = HashSet::new();
        let (mut at, mut last) = (0, 0);
        for (((line, chars), words), rows) in lines.iter().zip(&of_line).zip(rows) {
            let from = &from[at..at + words.len()];
            at += words.len();
            if words.is_empty() {
                out.push(Ruled::default());
                continue;
            }
            last = from.iter().flatten().next().map_or(last, |o| self.of[*o]);
            let like = &self.lines[last];
            let marker = marker_and_words(line).map(|(_, at)| at);
            // What is put under the words of an item is a part of it.
            let more = !taken.insert(last) && like.marked.is_some() && marker.is_none();
            let mut stops: BTreeMap<usize, f32> = BTreeMap::new();
            let mut starts = line.char_indices().map(|(at, _)| at).collect::<Vec<_>>();
            starts.push(line.len());
            debug_assert_eq!(starts.len(), chars.len() + 1);
            for (word, from) in words.iter().zip(from) {
                let place = from.and_then(|o| self.stops.get(&o));
                stops.extend(place.map(|place| (starts[word.start], *place)));
            }
            stops.extend(marker.zip(like.marked));
            stops.remove(&0);
            out.push(Ruled {
                first: if more { like.rest } else { like.first },
                rest: like.rest,
                stops: stops.into_iter().collect(),
                rows: (rows.into_iter())
                    .map(|(a, b)| (starts[words[a].start], starts[words[b].end]))
                    .collect(),
                base: like.base,
            });
        }
        if out.iter().all(|line| *line == Ruled::default()) {
            out.clear();
        }
        out
    }
}
