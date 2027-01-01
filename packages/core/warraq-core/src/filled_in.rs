//! What is filled in on a form's ruled line, told from the line.
//!
//! "Name: ____________" is words and signs like any other, and what is filled
//! in is drawn over the signs. Read, the two are one line; edited, they were
//! one text: correcting a name set the whole line again, its label in another
//! font, with no line under the name and an end that came too soon, and the
//! field below it too (L93, 2027-01-01). Here the filled-in words are found
//! by what draws them, so that the editor holds them as a text of their own.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use warraq_text::{is_rule, PositionedGlyph, TextLine};

use crate::edit_view::Rect;

/// As many signs in a row are a line to write on; "..." alone may end words.
const ROW: usize = 4;
/// Words of one answer stand no further apart than this much of their size:
/// two answers on one line do.
const ONE_ANSWER: f32 = 1.5;
/// How close to what is over the row's end a word past it is of the same
/// answer, in parts of the size.
const NEXT_WORD: f32 = 0.5;

/// Glyphs on a line that is taken apart, at most: each of its rows is held
/// against each of its words. A page is not a tenth as wide.
const MAX_ON_LINE: usize = 4000;
/// Answers told apart on one page, at most: each is put in its place among
/// the page's other texts.
const MAX_ANSWERS: usize = 1000;
/// Rows of signs known of one page, at most: each text is held against them.
const MAX_ROWS: usize = 2000;

/// A row of one sign, drawn one after another.
struct Row {
    /// The first and the last of them, in the order of the content.
    drawn: (usize, usize),
    /// Each sign's left and right.
    signs: Vec<(f32, f32)>,
}

impl Row {
    fn span(&self) -> (f32, f32) {
        let left = self.signs.iter().map(|s| s.0).fold(f32::MAX, f32::min);
        let right = self.signs.iter().map(|s| s.1).fold(f32::MIN, f32::max);
        (left, right)
    }
}

/// What one run draws on a line.
struct Drawn {
    glyphs: Vec<usize>,
    from: f32,
    to: f32,
    size: f32,
}

fn says(glyph: &PositionedGlyph) -> &str {
    glyph.text.as_deref().unwrap_or("\u{FFFD}")
}

fn is_blank(glyph: &PositionedGlyph) -> bool {
    says(glyph).trim().is_empty()
}

/// The rows of signs among a line's glyphs, which are in the order of the
/// content. Spaces between the signs are of the row.
fn rows(glyphs: &[PositionedGlyph], line: &[usize]) -> Vec<Row> {
    let mut out = vec![];
    let mut row: Option<(char, usize, Row)> = None;
    let keep = |row: Option<(char, usize, Row)>, out: &mut Vec<Row>| {
        out.extend(row.filter(|(_, count, _)| *count >= ROW).map(|(.., r)| r));
    };
    for &at in line {
        let glyph = &glyphs[at];
        if is_blank(glyph) {
            continue;
        }
        let text = says(glyph);
        let Some(sign) = text.chars().next().filter(|_| is_rule(text)) else {
            keep(row.take(), &mut out);
            continue;
        };
        let (count, place) = (text.chars().count(), (glyph.x, glyph.x + glyph.advance));
        match &mut row {
            Some((of, n, row)) if *of == sign => {
                *n += count;
                row.drawn.1 = at;
                row.signs.push(place);
            }
            _ => {
                let (drawn, signs) = ((at, at), vec![place]);
                let next = Some((sign, count, Row { drawn, signs }));
                keep(std::mem::replace(&mut row, next), &mut out);
            }
        }
    }
    keep(row, &mut out);
    out
}

/// A row of signs to write on, and where its ink is.
pub(crate) struct Ruled {
    pub baseline: f32,
    pub ink: Rect,
}

/// The rows of signs of a page: words written on one may run on over the rest
/// of it, as over a line that is drawn. Amiri's dots are large enough to be
/// taken for words in the way, and a longer name came back in small print.
pub(crate) fn ruled(glyphs: &[PositionedGlyph], lines: &[(TextLine, Vec<usize>)]) -> Vec<Ruled> {
    let mut out = vec![];
    for (line, members) in lines {
        if out.len() >= MAX_ROWS {
            break;
        }
        if line.turned.is_some() || !members.iter().any(|g| is_rule(says(&glyphs[*g]))) {
            continue;
        }
        let mut members = members.clone();
        members.sort_unstable();
        for row in rows(glyphs, &members) {
            let ((left, right), sign) = (row.span(), &glyphs[row.drawn.0]);
            // Over the baseline and under it, in parts of the size: dots and
            // underscores stand on it, dashes half way up a letter.
            let (over, under) = match says(sign).chars().next() {
                Some('_' | '＿') => (0.0, 0.25),
                Some('.' | '…') => (0.22, 0.08),
                _ => (0.5, -0.15),
            };
            let (top, foot) = (sign.y - over * sign.size, sign.y + under * sign.size);
            out.push(Ruled {
                baseline: sign.y,
                ink: (left, top, right - left, foot - top),
            });
        }
    }
    out.truncate(MAX_ROWS);
    out
}

/// The glyphs of each answer written over a row of signs: for each the line
/// it stands on, and its glyphs in the order of the content. `run_of` says
/// which run draws a glyph, when it is one alone.
///
/// Only what can be changed on its own is told apart: an answer whose runs
/// draw the label too, or part of the row, stays in the line.
pub(crate) fn filled_in(
    glyphs: &[PositionedGlyph],
    lines: &[(TextLine, Vec<usize>)],
    run_of: impl Fn(usize) -> Option<usize>,
) -> Vec<(usize, Vec<usize>)> {
    let mut found = vec![];
    // The one line each run is on; none for a run that is on several.
    let mut home: Option<HashMap<usize, Option<usize>>> = None;
    for (at, (line, members)) in lines.iter().enumerate() {
        if line.turned.is_some() || !members.iter().any(|g| is_rule(says(&glyphs[*g]))) {
            continue;
        }
        let mut members = members.clone();
        members.sort_unstable();
        members.dedup();
        let rows = rows(glyphs, &members);
        if rows.is_empty() || members.len() > MAX_ON_LINE {
            continue;
        }
        let home = home.get_or_insert_with(|| {
            let mut home: HashMap<usize, Option<usize>> = HashMap::new();
            for (at, (_, members)) in lines.iter().enumerate() {
                for run in members.iter().filter_map(|g| run_of(*g)) {
                    let of = home.entry(run).or_insert(Some(at));
                    *of = of.filter(|of| *of == at);
                }
            }
            home
        });
        // What each run draws here. One that draws what has no run known, or
        // words of another line, is not taken apart.
        let mut runs: BTreeMap<usize, Drawn> = BTreeMap::new();
        for &g in &members {
            let Some(run) = run_of(g).filter(|run| home.get(run) == Some(&Some(at))) else {
                continue;
            };
            let glyph = &glyphs[g];
            let drawn = runs.entry(run).or_insert(Drawn {
                glyphs: vec![],
                from: f32::MAX,
                to: f32::MIN,
                size: 0.0,
            });
            drawn.glyphs.push(g);
            if !is_blank(glyph) && glyph.advance > 0.0 {
                drawn.from = drawn.from.min(glyph.x);
                drawn.to = drawn.to.max(glyph.x + glyph.advance);
                drawn.size = drawn.size.max(glyph.size);
            }
        }
        for row in &rows {
            answers(glyphs, row, &mut runs, |glyphs| found.push((at, glyphs)));
        }
    }
    found.truncate(MAX_ANSWERS);
    found
}

/// Takes the answers written over one row out of the runs of its line.
fn answers(
    glyphs: &[PositionedGlyph],
    row: &Row,
    runs: &mut BTreeMap<usize, Drawn>,
    mut found: impl FnMut(Vec<usize>),
) {
    let (left, right) = row.span();
    // Drawn before the row, or after it.
    let after = |drawn: &Drawn| -> Option<bool> {
        let (first, last) = (drawn.glyphs.first()?, drawn.glyphs.last()?);
        let (before, after) = (*last < row.drawn.0, *first > row.drawn.1);
        (before || after).then_some(after)
    };
    let letters = |drawn: &Drawn| -> Vec<(f32, f32)> {
        let seen = drawn.glyphs.iter().map(|g| &glyphs[*g]);
        seen.filter(|g| !is_blank(g) && g.advance > 0.0)
            .map(|g| (g.x, g.x + g.advance))
            .collect()
    };
    // Over the row: most of its letters are. One of an answer's must hide a
    // sign; one between two dots hides none.
    let over = |drawn: &Drawn| -> bool {
        let own = letters(drawn);
        let within = |(from, to): &&(f32, f32)| (left..=right).contains(&((from + to) / 2.0));
        2 * own.iter().filter(within).count() > own.len()
    };
    let hides = |drawn: &Drawn| -> bool {
        letters(drawn).iter().any(|(from, to)| {
            // A "…" is wider than a letter, which may stand within one.
            let sign =
                |(l, r): &(f32, f32)| to.min(*r) - from.max(*l) > 0.5 * (r - l).min(to - from);
            row.signs.iter().any(sign)
        })
    };
    let blank = |drawn: &Drawn| drawn.from >= drawn.to;
    let mut written: Vec<(usize, bool)> = (runs.iter())
        .filter(|(_, drawn)| !blank(drawn) && over(drawn))
        .filter_map(|(run, drawn)| Some((*run, after(drawn)?)))
        .collect();
    written.sort_by(|(a, _), (b, _)| runs[a].from.total_cmp(&runs[b].from));
    while !written.is_empty() {
        let (first, side) = written.remove(0);
        let mut own = BTreeSet::from([first]);
        let (mut from, mut to, mut size) = (runs[&first].from, runs[&first].to, runs[&first].size);
        while let Some(&(next, its_side)) = written.first() {
            let drawn = &runs[&next];
            if its_side != side || drawn.from - to > ONE_ANSWER * size.max(drawn.size) {
                break;
            }
            (to, size) = (to.max(drawn.to), size.max(drawn.size));
            own.insert(next);
            written.remove(0);
        }
        if !own.iter().any(|run| hides(&runs[run])) {
            continue;
        }
        // An answer longer than its line goes on past the end of it, in
        // runs of its own where each word is one.
        while let Some((&next, drawn)) = runs.iter().find(|(run, drawn)| {
            let close = NEXT_WORD * size;
            let goes_on = |rightwards: bool| {
                let written = own.iter().filter_map(|run| runs.get(run));
                next_word(glyphs, written, drawn, rightwards)
            };
            let past_right = drawn.to > right
                && drawn.from >= left
                && (drawn.from < right || to > right || to + close > right && goes_on(true))
                && drawn.from - to <= close;
            let past_left = drawn.from < left
                && drawn.to <= right
                && (drawn.to > left || from < left || from - close < left && goes_on(false))
                && from - drawn.to <= close;
            !blank(drawn)
                && !own.contains(run)
                && (past_right || past_left)
                && after(drawn) == Some(side)
        }) {
            (from, to) = (from.min(drawn.from), to.max(drawn.to));
            own.insert(next);
        }
        // And the spaces between its words, where those are runs too.
        let between = |drawn: &Drawn| {
            let mut middles =
                (drawn.glyphs.iter()).map(|g| glyphs[*g].x + glyphs[*g].advance / 2.0);
            blank(drawn) && after(drawn) == Some(side) && middles.all(|x| (from..=to).contains(&x))
        };
        own.extend(runs.iter().filter(|(_, d)| between(d)).map(|(run, _)| *run));
        let mut answer: Vec<usize> = (own.iter())
            .filter_map(|run| runs.remove(run))
            .flat_map(|drawn| drawn.glyphs)
            .collect();
        answer.sort_unstable();
        found(answer);
    }
}

/// Whether a word that stands wholly past the end of a line, beside an answer
/// that ends on it, goes on with the answer: it is in the same font, and
/// nothing is drawn between the two. What a form prints after the line is not
/// ("____ (in full)"): to the right, the next word is drawn after the answer.
fn next_word<'a>(
    glyphs: &[PositionedGlyph],
    written: impl Iterator<Item = &'a Drawn>,
    drawn: &Drawn,
    rightwards: bool,
) -> bool {
    let ends = |of: &Drawn| Some((*of.glyphs.first()?, *of.glyphs.last()?));
    let Some((first, last)) = ends(drawn) else {
        return false;
    };
    let (mut from, mut to) = (usize::MAX, 0);
    let mut same_font = false;
    for run in written {
        if let Some((a, b)) = ends(run) {
            (from, to) = (from.min(a), to.max(b));
            same_font |= glyphs[a].font == glyphs[first].font;
        }
    }
    let nothing = |between: &[PositionedGlyph]| between.iter().all(is_blank);
    let after = to < first && nothing(&glyphs[to + 1..first]);
    let before = last < from && nothing(&glyphs[last + 1..from]);
    same_font && (after || before && !rightwards)
}
