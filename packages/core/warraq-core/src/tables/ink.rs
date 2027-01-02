//! The page's text as it was drawn, for telling which cell of a table each
//! piece belongs to: stretches of glyphs the pen set down one after another.
//!
//! A line of text (`TextLine`) says what a whole row of a table reads, and
//! two cells whose texts stand close on either side of a rule come out of it
//! as neighbours: "12" at the end of its narrow cell and "عبدالله" at the
//! start of the next are four points apart, less than a word space. The file
//! still draws each on its own, so what belongs together is read from there.
use warraq_text::normalize::is_mark_or_control;
use warraq_text::{base_direction, reconstruct_lines, Direction, PositionedGlyph, TextLine};

/// Room between two texts, in ems, that is as much as a space.
pub(super) const NARROW: f32 = 0.15;
/// Words stand at most this far apart, in ems, in a line set close.
pub(super) const WORDS: f32 = 0.45;

/// Texts set against the same edge begin, or end, within this many points.
const ALIGNED: f32 = 0.35;

/// Whether `x` is one of the edges columns' texts are set against.
pub(super) fn on_edge(edges: &[f32], x: f32) -> bool {
    edges.iter().any(|e| (e - x).abs() <= ALIGNED)
}

/// How many of `sorted` are within a hair of `x`.
pub(super) fn near(sorted: &[f32], x: f32) -> usize {
    sorted.partition_point(|v| *v <= x + ALIGNED) - sorted.partition_point(|v| *v < x - ALIGNED)
}

/// Where most of the texts that begin (or end) at `at` do so together: the
/// edges a column's texts are set against.
pub(super) fn shared_edge(mut at: Vec<f32>) -> Option<f32> {
    at.sort_by(f32::total_cmp);
    let (mut best, mut from) = ((0usize, 0.0f32), 0);
    for (k, x) in at.iter().enumerate() {
        while x - at[from] > ALIGNED {
            from += 1;
        }
        if k + 1 - from > best.0 {
            best = (k + 1 - from, (x + at[from]) / 2.0);
        }
    }
    (best.0 >= 2 && best.0 * 5 >= at.len() * 2).then_some(best.1)
}

/// A glyph's box along its line.
#[derive(Debug, Clone, Copy)]
pub(super) struct Mark {
    /// Its place in the page's glyphs, which is the order it was drawn in.
    pub index: usize,
    pub x0: f32,
    pub x1: f32,
    pub space: bool,
    digit: bool,
    /// Whether it is a small letter, which a cell's text seldom begins with.
    pub small: bool,
    kind: Kind,
}

impl Mark {
    /// Whether it is no letter: a digit, or a sign as figures have.
    pub fn is_of_figure(&self) -> bool {
        matches!(self.kind, Kind::Digit | Kind::Other)
    }

    /// Whether two letters side by side may be of one word.
    fn goes_with(&self, other: &Mark) -> bool {
        (self.kind == Kind::Rtl) == (other.kind == Kind::Rtl)
            || self.kind == Kind::Other
            || other.kind == Kind::Other
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    /// A letter of a script written right to left.
    Rtl,
    /// A letter of any other script.
    Ltr,
    Digit,
    Other,
}

/// Glyphs drawn one after another along one baseline, each touching the last.
#[derive(Debug, Clone)]
pub(super) struct Stretch {
    pub marks: Vec<Mark>,
    /// Combining marks set on its letters; they take no room of their own.
    pub on: Vec<usize>,
    /// Its letters' extent, spaces at its ends left out.
    pub x0: f32,
    pub x1: f32,
    pub baseline: f32,
    pub size: f32,
    /// Whether a digit is among its letters.
    pub digits: bool,
    /// Whether its letters' widths are not to be trusted: the room between
    /// two of them says nothing (see `loose`).
    loose: bool,
}

impl Stretch {
    /// Whether it has a letter of a script written right to left.
    pub fn is_arabic(&self) -> bool {
        self.marks.iter().any(|m| m.kind == Kind::Rtl)
    }

    pub fn middle(&self) -> f32 {
        (self.x0 + self.x1) / 2.0
    }

    /// The height its letters are judged to stand at: that of a line's middle.
    pub fn height(&self) -> f32 {
        self.baseline - 0.4 * self.size
    }

    pub fn bounds(&self) -> [f32; 4] {
        [
            self.x0,
            self.baseline - self.size,
            self.x1,
            self.baseline + 0.2 * self.size,
        ]
    }

    /// Where its last letter to the right begins.
    pub fn last(&self) -> f32 {
        let letters = self.marks.iter().filter(|m| !m.space);
        letters.map(|m| m.x0).fold(f32::MIN, f32::max)
    }

    pub fn rtl(&self) -> bool {
        let count = |kind| self.marks.iter().filter(|m| m.kind == kind).count();
        count(Kind::Rtl) > count(Kind::Ltr) + count(Kind::Digit)
    }

    pub fn glyphs(&self) -> impl Iterator<Item = usize> + '_ {
        self.marks
            .iter()
            .map(|m| m.index)
            .chain(self.on.iter().copied())
    }

    /// `other`, the next words of the same text, made part of it.
    pub fn take(&mut self, other: &Stretch) {
        self.marks.extend_from_slice(&other.marks);
        self.on.extend_from_slice(&other.on);
        self.x0 = self.x0.min(other.x0);
        self.x1 = self.x1.max(other.x1);
        self.digits |= other.digits;
    }

    /// Its extent from its letters; `None` when it is nothing but spaces.
    fn measured(mut self) -> Option<Stretch> {
        let letters = || self.marks.iter().filter(|m| !m.space);
        let x0 = letters().map(|m| m.x0).fold(f32::MAX, f32::min);
        let x1 = letters().map(|m| m.x1).fold(f32::MIN, f32::max);
        if x1 <= x0 {
            return None;
        }
        self.digits = letters().any(|m| m.digit);
        (self.x0, self.x1) = (x0, x1);
        Some(self)
    }

    /// Whether a rule down the page at `x` runs through its text, rather
    /// than between two texts that only stand close to each other.
    pub fn cut_at(&self, x: f32) -> bool {
        let edge = 0.1 * self.size;
        if x <= self.x0 + edge || x >= self.x1 - edge {
            return false;
        }
        let mut before: Option<&Mark> = None;
        let mut after: Option<&Mark> = None;
        for m in &self.marks {
            if m.x0 < x - edge && m.x1 > x + edge {
                return true;
            }
            if (m.x0 + m.x1) / 2.0 <= x {
                if before.is_none_or(|b| m.x1 > b.x1) {
                    before = Some(m);
                }
            } else if after.is_none_or(|a| m.x0 < a.x0) {
                after = Some(m);
            }
        }
        match (before, after) {
            // A space drawn between them: they are words of one text.
            (Some(a), Some(b)) if a.space || b.space => true,
            // Two letters of one text with no room between them: one word.
            (Some(a), Some(b)) => {
                let room = if self.loose { WORDS } else { 0.05 };
                b.x0 - a.x1 < room * self.size && a.goes_with(b)
            }
            _ => false,
        }
    }

    /// Where one text drawn right after another meets it, their letters not
    /// following on as one text's do: the right edge of the letter before
    /// the seam and the left edge of the one after it, left to right.
    fn seams(&self) -> Vec<(Mark, Mark)> {
        let mut marks: Vec<Mark> = self.marks.iter().copied().filter(|m| m.x1 > m.x0).collect();
        marks.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        // Letters of one kind that do not follow on: where most do not, it
        // is the font's widths that are off, and none is a seam.
        let mut off = 0usize;
        let seams: Vec<(Mark, Mark)> = marks
            .windows(2)
            .filter(|w| {
                let (a, b) = (&w[0], &w[1]);
                let follows = (b.x0 - a.x1).abs() < 0.01 * self.size;
                let same = a.kind == b.kind || a.kind == Kind::Other || b.kind == Kind::Other;
                off += usize::from(!follows && same && !a.space && !b.space);
                !(b.space || follows && same)
            })
            .map(|w| (w[0], w[1]))
            .collect();
        if self.loose || off * 3 > marks.len() {
            // Only where the kind of letter changes can one still be told.
            return seams
                .into_iter()
                .filter(|(a, b)| a.kind != b.kind && ![a.kind, b.kind].contains(&Kind::Other))
                .collect();
        }
        seams
    }

    /// Its seams near `x`: where a text ends and where the next begins.
    pub fn seams_near(&self, x: f32, reach: f32) -> Vec<(f32, f32)> {
        self.seams()
            .into_iter()
            .map(|(a, b)| (a.x1, b.x0))
            .filter(|(a, b)| (a - x).abs() <= reach || (b - x).abs() <= reach)
            .collect()
    }

    /// The parts of it, where the end of one column's text and the start of
    /// the next touch: a text too wide for its column reaches the next one's.
    /// `starts` and `ends` are where the columns' other texts begin and end;
    /// where a rule runs through it (`ruled`), a change of script without a
    /// space is enough.
    pub fn split_at_columns(self, starts: &[f32], ends: &[f32], ruled: bool) -> Vec<Stretch> {
        let mut parts = Vec::new();
        let mut rest = self;
        for (a, b) in rest.seams() {
            let turns = ruled && !a.space && !a.goes_with(&b);
            if !(turns || on_edge(starts, b.x0) || on_edge(ends, a.x1)) {
                continue;
            }
            let at = (a.x0 + a.x1 + b.x0 + b.x1) / 4.0;
            let mut two = rest.clone().split_at(at);
            if let (2, Some(right)) = (two.len(), two.pop()) {
                parts.append(&mut two);
                rest = right;
            }
        }
        parts.push(rest);
        parts
    }

    /// The parts of it left and right of `x`.
    pub fn split_at(self, x: f32) -> Vec<Stretch> {
        let (left, right): (Vec<Mark>, Vec<Mark>) =
            self.marks.iter().partition(|m| (m.x0 + m.x1) / 2.0 <= x);
        // A combining mark goes with the letter it was drawn beside.
        let beside = |m: &usize| {
            left.iter()
                .map(|l| l.index.abs_diff(*m))
                .min()
                .unwrap_or(usize::MAX)
                <= right
                    .iter()
                    .map(|r| r.index.abs_diff(*m))
                    .min()
                    .unwrap_or(usize::MAX)
        };
        let (on_left, on_right): (Vec<usize>, Vec<usize>) = self.on.iter().partition(|m| beside(m));
        [(left, on_left), (right, on_right)]
            .into_iter()
            .filter_map(|(marks, on)| Stretch { marks, on, ..self }.measured())
            .collect()
    }
}

/// Whether text at `angle` counts as level: the sector `reconstruct_lines`
/// reads level lines from.
pub(super) fn is_level(angle: f32) -> bool {
    angle.abs() < std::f32::consts::TAU / 32.0
}

fn kind_of(text: &str) -> Kind {
    match text.chars().find(|c| c.is_alphanumeric()) {
        Some(c) if c.is_numeric() => Kind::Digit,
        Some(_) if base_direction(text) == Direction::Rtl => Kind::Rtl,
        Some(_) => Kind::Ltr,
        None => Kind::Other,
    }
}

/// Whether the page draws the spaces of its text, so that a gap without one
/// parts two texts. A writer may draw them in one script and not in another:
/// LibreOffice moves the pen between Arabic words.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Spaces {
    rtl: bool,
    other: bool,
    any: bool,
}

impl Spaces {
    pub fn of(glyphs: &[PositionedGlyph]) -> Spaces {
        let level = |g: &&PositionedGlyph| g.size > 0.0 && is_level(g.angle);
        let kind = |g: &PositionedGlyph| g.text.as_deref().map_or(Kind::Other, kind_of);
        // In each script: spaces drawn between two letters, and gaps as wide
        // as one between two letters drawn one after the other.
        let (mut drawn, mut left) = ([0usize; 2], [0usize; 2]);
        let mut any = false;
        let mut last: Option<(&PositionedGlyph, bool)> = None;
        for g in glyphs.iter().filter(level) {
            let text = g.text.as_deref().unwrap_or("");
            if !text.is_empty() && text.trim().is_empty() {
                any = true;
                last = last.map(|(before, _)| (before, true));
                continue;
            }
            if text.chars().next().is_some_and(is_mark_or_control) {
                continue;
            }
            if let Some((before, spaced)) = last {
                let script = match (kind(before), kind(g)) {
                    (Kind::Rtl, Kind::Rtl) => Some(0),
                    (Kind::Ltr, Kind::Ltr) => Some(1),
                    _ => None,
                };
                let room = if g.x >= before.x {
                    g.x - (before.x + before.advance)
                } else {
                    before.x - (g.x + g.advance)
                } / g.size;
                let on_line = (g.y - before.y).abs() <= 0.1 * g.size;
                if let (Some(script), true) = (script, on_line && (NARROW..=WORDS).contains(&room))
                {
                    if spaced {
                        drawn[script] += 1;
                    } else {
                        left[script] += 1;
                    }
                }
            }
            last = Some((g, false));
        }
        // Cells set close to the next one leave gaps as well.
        Spaces {
            rtl: drawn[0] > 0 && drawn[0] >= 4 * left[0],
            other: any && drawn[1] >= left[1],
            any,
        }
    }

    /// Whether a gap between `left` and `right` with no space drawn in it
    /// says they are two texts.
    pub fn tell(&self, left: &Stretch, right: &Stretch) -> bool {
        let last = left
            .marks
            .iter()
            .filter(|m| !m.space)
            .max_by(|a, b| a.x1.total_cmp(&b.x1));
        let first = right
            .marks
            .iter()
            .filter(|m| !m.space)
            .min_by(|a, b| a.x0.total_cmp(&b.x0));
        match (last.map(|m| m.kind), first.map(|m| m.kind)) {
            (Some(Kind::Rtl), Some(Kind::Rtl)) => self.rtl,
            (Some(Kind::Rtl), _) | (_, Some(Kind::Rtl)) => self.any,
            _ => self.other,
        }
    }

    pub fn any(&self) -> bool {
        self.any
    }
}

/// The room two letters of one text may stand apart, in ems, and whether the
/// page's letters do so for no reason: a font drawn as pictures (Chrome's
/// for a variable font) gives a letter's ink for its width, and then every
/// "1" has room beside it.
pub(super) fn apart(glyphs: &[PositionedGlyph]) -> (f32, bool) {
    if !Spaces::of(glyphs).any() {
        // Where spaces are not drawn, words stand apart by about this much.
        return (WORDS, false);
    }
    let (mut close, mut wide) = (0usize, 0usize);
    for w in glyphs.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let spaces = [a, b]
            .iter()
            .any(|g| g.text.as_deref().is_none_or(|t| t.trim().is_empty()) || !is_level(g.angle));
        if spaces || a.size <= 0.0 || (a.y - b.y).abs() > 0.1 * a.size {
            continue;
        }
        // Drawn either way along the line.
        let ahead = if b.x >= a.x {
            b.x - (a.x + a.advance)
        } else {
            a.x - (b.x + b.advance)
        } / a.size;
        if ahead > -1.0 && ahead <= WORDS {
            if ahead.abs() <= 0.05 {
                close += 1;
            } else {
                wide += 1;
            }
        }
    }
    if wide * 2 > close {
        (WORDS, true)
    } else {
        (0.1, false)
    }
}

/// The level text of a page in stretches, in the order it was drawn.
pub(super) fn stretches(glyphs: &[PositionedGlyph]) -> Vec<Stretch> {
    let (apart, loose) = apart(glyphs);
    // The room between two boxes side by side, in ems: how far the second
    // goes on from the first, however wide the first is said to be.
    let room = |a: (f32, f32), b: (f32, f32), size: f32| {
        if b.0 >= a.0 {
            (b.0 - a.1) / size
        } else {
            (a.0 - b.1) / size
        }
    };
    let touches = |room: f32| room <= apart && (loose || room > -0.35);
    // Whether the middle of `b` is well inside `a`: drawn over it.
    let within = |a: (f32, f32), b: (f32, f32), size: f32| {
        let middle = (b.0 + b.1) / 2.0;
        middle > a.0 + 0.25 * size && middle < a.1 - 0.25 * size
    };
    let mut out: Vec<Stretch> = Vec::new();
    // Combining marks drawn since the last letter, not yet given to one.
    let mut waiting: Vec<(usize, f32, f32)> = Vec::new();
    // The room before the last letter: letters set apart evenly are one text.
    let mut even: Option<f32> = None;
    // Where the first and last letters of the stretch being drawn begin.
    let mut extent = (0.0f32, 0.0f32);
    // Which way it goes: 1 to the right, -1 to the left, 0 not yet known.
    let mut way = 0.0f32;
    for (index, g) in glyphs.iter().enumerate() {
        if !(g.size > 0.0 && g.x.is_finite() && g.y.is_finite() && is_level(g.angle)) {
            continue;
        }
        let text = g.text.as_deref().unwrap_or("");
        if text.chars().next().is_some_and(is_mark_or_control) {
            waiting.push((index, g.x, g.y));
            continue;
        }
        let advance = if g.advance > 0.0 {
            g.advance
        } else {
            0.5 * g.size
        };
        let mark = Mark {
            index,
            x0: g.x,
            x1: g.x + advance,
            space: !text.is_empty() && text.trim().is_empty(),
            digit: text.chars().any(char::is_numeric),
            small: text.chars().next().is_some_and(char::is_lowercase),
            kind: kind_of(text),
        };
        let joins = match out.last().and_then(|s| Some((s, s.marks.last()?))) {
            Some((s, last)) if (g.y - s.baseline).abs() <= 0.4 * s.size.max(g.size) => {
                let room = room((last.x0, last.x1), (mark.x0, mark.x1), s.size.max(g.size));
                let spaced = room > 0.0
                    && room <= WORDS
                    && even.is_some_and(|before| (room - before).abs() < 0.03);
                even = Some(room);
                // A stretch goes on the way it began: a step back is another
                // text's beginning (a kern is a small one).
                let step = mark.x0 - last.x0;
                let back = step * way < -0.2 * s.size.max(g.size);
                if way == 0.0 {
                    way = step.signum();
                }
                // A letter in among those before it is another text's, drawn over this.
                let deep = 0.5 * s.size.max(g.size);
                let over = mark.x0 > extent.0 + deep && mark.x0 < extent.1 - deep;
                !over && !back && (spaced || touches(room))
            }
            _ => {
                even = None;
                false
            }
        };
        // A mark is the letter's it is nearer to, the one before it or this
        // one, and never a space's.
        let mut own = Vec::new();
        for (m, x, y) in waiting.drain(..) {
            let away = |x0: f32, x1: f32, baseline: f32| {
                (x0 - x).max(x - x1).max(0.0) + (baseline - y).abs()
            };
            let here = if mark.space {
                f32::MAX
            } else {
                away(mark.x0, mark.x1, g.y)
            };
            match out.last_mut() {
                Some(s)
                    if s.marks
                        .iter()
                        .rfind(|l| !l.space)
                        .is_some_and(|l| away(l.x0, l.x1, s.baseline) < here) =>
                {
                    s.on.push(m)
                }
                _ => own.push(m),
            }
        }
        if !joins {
            way = 0.0;
        }
        extent = if joins {
            (extent.0.min(mark.x0), extent.1.max(mark.x0))
        } else {
            (mark.x0, mark.x0)
        };
        match out.last_mut() {
            Some(s) if joins => {
                s.marks.push(mark);
                s.on.extend(own);
                s.size = s.size.max(g.size);
            }
            _ => out.push(Stretch {
                marks: vec![mark],
                on: own,
                x0: mark.x0,
                x1: mark.x1,
                baseline: g.y,
                size: g.size,
                digits: mark.digit,
                loose,
            }),
        }
    }
    if let Some(s) = out.last_mut() {
        s.on.extend(waiting.into_iter().map(|(m, ..)| m));
    }
    // A number set forwards in a line set backwards jumps, and so do words
    // drawn in the order they are read: what was drawn next to each other,
    // one after the other, is one stretch.
    let mut merged: Vec<(Stretch, (f32, f32))> = Vec::new();
    for s in out {
        let whole = |s: &Stretch| {
            s.marks
                .iter()
                .fold((f32::MAX, f32::MIN), |(a, b), m| (a.min(m.x0), b.max(m.x1)))
        };
        let mut next = (whole(&s), s);
        while let Some((top, extent)) = merged.last() {
            let size = top.size.max(next.1.size);
            if (top.baseline - next.1.baseline).abs() > 0.4 * size
                || !touches(room(*extent, next.0, size))
                || within(*extent, next.0, size)
                || within(next.0, *extent, size)
            {
                break;
            }
            let Some((mut top, extent)) = merged.pop() else {
                break;
            };
            top.marks.append(&mut next.1.marks);
            top.on.append(&mut next.1.on);
            top.size = size;
            next = ((extent.0.min(next.0 .0), extent.1.max(next.0 .1)), top);
        }
        merged.push((next.1, next.0));
    }
    merged
        .into_iter()
        .filter_map(|(s, _)| s.measured())
        .collect()
}

/// The text of some of the page's glyphs, read on their own.
pub(super) fn read(
    glyphs: &[PositionedGlyph],
    wanted: impl Iterator<Item = usize>,
) -> Vec<TextLine> {
    let mut wanted: Vec<usize> = wanted.collect();
    wanted.sort_unstable();
    wanted.dedup();
    let own: Vec<PositionedGlyph> = wanted
        .into_iter()
        .filter_map(|k| glyphs.get(k).cloned())
        .collect();
    reconstruct_lines(&own)
}

/// The level line each of `points` stands on, if one: its place along the
/// line, its baseline and its size.
pub(super) fn homes(
    lines: &[TextLine],
    points: impl Iterator<Item = (f32, f32, f32)>,
) -> Vec<Option<usize>> {
    // Lines by their baselines (a line's box is 1.2 times its size, its
    // baseline a size down).
    let mut by_baseline: Vec<(f32, usize)> = lines
        .iter()
        .enumerate()
        .filter(|(_, l)| l.turned.is_none())
        .map(|(k, l)| (l.y + l.height / 1.2, k))
        .collect();
    by_baseline.sort_by(|a, b| a.0.total_cmp(&b.0));
    points
        .map(|(x, y, size)| {
            let reach = size.max(1.0);
            let from = by_baseline.partition_point(|(b, _)| *b < y - reach);
            by_baseline[from..]
                .iter()
                .take_while(|(b, _)| *b <= y + reach)
                .filter(|(_, k)| {
                    let l = &lines[*k];
                    x >= l.x - 1.0 && x <= l.x + l.width + 1.0
                })
                .min_by(|a, b| (a.0 - y).abs().total_cmp(&(b.0 - y).abs()))
                .map(|(_, k)| *k)
        })
        .collect()
}

/// The line each glyph was read in; `None` for one set at a turn.
pub(super) fn lines_of(lines: &[TextLine], glyphs: &[PositionedGlyph]) -> Vec<Option<usize>> {
    let level = |g: &PositionedGlyph| g.size > 0.0 && is_level(g.angle);
    homes(
        lines,
        glyphs.iter().map(|g| {
            if level(g) {
                (g.x + g.advance.max(0.0) / 2.0, g.y, g.size)
            } else {
                (f32::NAN, f32::NAN, 0.0)
            }
        }),
    )
}
