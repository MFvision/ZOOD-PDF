//! Lines to write on, on a page's picture: ruled, dotted and dashed ones,
//! rows of short dashes for a letter each, and dates in three parts, with or
//! without a line under them. And not the lines that are something else: the
//! side of a cell, the rule under a heading, a line that is written on.
use super::{
    at_level, captioned, closes, ends_in_a_colon, middle, Label, Sheet, Side, Votes, MAX_CANDIDATES,
};
use crate::forms::detect::{above, inside, Found, Mark, Rule};
use crate::forms::scan::Line;

/// The shortest line worth writing on, and the shortest date, in points.
const SHORTEST: f32 = 26.0;
const SHORTEST_DATE: f32 = 40.0;
/// A line shorter than this holds a word or a number at most, and strokes of
/// large print come as long.
const SHORT_ANSWER: f32 = 80.0;
/// Room over a line that one can still write in.
const LEAST_ROOM: f32 = 7.5;
/// How far apart lines for one long answer stand.
const PITCH: std::ops::RangeInclusive<f32> = 13.0..=46.0;

/// Whether a line is one a letter could have: a short stroke down the page,
/// or one across that is too short to write on or goes on into letters at
/// both its ends, as Arabic does where its joins are drawn out.
pub(super) fn is_a_letters(l: &Line) -> bool {
    let length = l.to - l.from;
    if l.horizontal {
        length < SHORTEST || l.tied == [true, true]
    } else {
        length <= 30.0
    }
}

/// A line to write on, perhaps.
#[derive(Debug, Clone)]
struct Candidate {
    from: f32,
    to: f32,
    /// Its row at `middle`, and how far it moves down for each point on.
    y: f32,
    middle: f32,
    lean: f32,
    thick: f32,
    dotted: bool,
    /// Made of three parts with slashes between them.
    date: bool,
    /// How high one may write on it.
    room: f32,
    /// Its label stands on the line itself, at this end of it.
    on_line: Option<Side>,
    /// Whether ink goes on from its two ends.
    tied: [bool; 2],
}

impl Candidate {
    fn new(l: &Line, dotted: bool) -> Self {
        Self {
            from: l.from,
            to: l.to,
            y: l.at,
            middle: (l.from + l.to) / 2.0,
            lean: l.lean,
            thick: l.thick,
            dotted,
            date: false,
            room: 0.0,
            on_line: None,
            tied: l.tied,
        }
    }

    fn length(&self) -> f32 {
        self.to - self.from
    }

    /// Whether it is as thick as the rule of a heading. A row of dots is as
    /// thick as its dots.
    fn is_a_bar(&self) -> bool {
        self.thick >= 1.9 && !self.dotted
    }

    fn row(&self, x: f32) -> f32 {
        self.y + self.lean * (x - self.middle)
    }

    /// Where one writes on it.
    fn rect(&self) -> [f32; 4] {
        let y = self.row((self.from + self.to) / 2.0);
        [self.from + 1.0, y - self.room, self.to - 1.0, y - 0.8]
    }

    /// The two as one line, from the start of this to the end of `other`.
    fn with(&mut self, other: &Candidate) {
        let (first, last) = (self.row(self.from), other.row(other.to));
        self.thick = self.thick.max(other.thick);
        self.to = self.to.max(other.to);
        self.middle = (self.from + self.to) / 2.0;
        self.y = (first + last) / 2.0;
        self.lean = (last - first) / self.length().max(1.0);
        self.tied[1] = other.tied[1];
    }
}

/// The lines of a page that are no side of a cell.
pub(super) struct Lines {
    lines: Vec<Candidate>,
    /// Every line across that closes a cell: a ceiling to what is under it.
    sides: Vec<Rule>,
}

impl Lines {
    /// Rows of short dashes, one for each letter, go to `rows` instead.
    pub(super) fn of(sheet: &Sheet, closing: &[Rule], rows: &mut Vec<([f32; 4], usize)>) -> Self {
        let seen = sheet.seen;
        let ruled = seen.rules.iter().filter(|l| l.horizontal && !l.edge);
        let short = seen.dashes.iter().filter(|l| l.horizontal);
        let mut lines: Vec<Candidate> = ruled
            .chain(short)
            .map(|l| (l, false))
            .chain(seen.leaders.iter().map(|l| (l, true)))
            .filter(|(l, _)| !closes(l, &sheet.cells) && !borders(l, &seen.rules))
            .map(|(l, dotted)| Candidate::new(l, dotted))
            .take(MAX_CANDIDATES + 1)
            .collect();
        if lines.len() > MAX_CANDIDATES {
            lines.clear();
        }
        lines.retain(|l| {
            !closing.iter().any(|r| {
                !r.horizontal
                    && ((r.at - l.from).abs() <= 3.0 || (r.at - l.to).abs() <= 3.0)
                    && r.from <= l.y + 2.0
                    && r.to >= l.y - 2.0
                    && r.to - r.from > 9.0
            })
        });
        by_row(&mut lines);
        let print = &sheet.print;
        let lines = letter_dashes(lines, sheet, rows);
        let mut lines = dates(whole(lines, print), print);
        lines.retain(|l| {
            l.length() >= if l.date { SHORTEST_DATE } else { SHORTEST }
                && l.thick < if l.dotted { 3.2 } else { 2.4 }
                && (l.dotted || l.date || !joins_letters(l, print))
        });
        for l in &mut lines {
            trim(l, print);
        }
        Self {
            lines,
            sides: closing.iter().filter(|r| r.horizontal).copied().collect(),
        }
    }

    pub(super) fn to_write_on(
        &self,
        sheet: &Sheet,
        votes: &mut Votes,
        in_a_row: &dyn Fn([f32; 4]) -> bool,
    ) -> Vec<Found> {
        let (mut lines, sides) = (self.lines.clone(), &self.sides);
        // The room over each, and whether something is written on it already.
        let usual = (1.5 * sheet.seen.body).clamp(14.0, 22.0);
        let all = lines.clone();
        lines.retain_mut(|l| {
            !in_a_row([l.from, l.y - 6.0, l.to, l.y - 1.0]) && free(l, &all, sides, sheet, usual)
        });
        lines.retain(|l| {
            let bare = [l.from + 2.0, l.y - l.room, l.to - 2.0, l.y - 2.0];
            // Paper over it, and paper under it: the last line of a sheet on
            // a dark table is its own edge.
            let under = [l.from + 2.0, l.y + 3.0, l.to - 2.0, l.y + 14.0];
            l.y > 12.0
                && l.y < sheet.height - 8.0
                && sheet.seen.even(bare)
                && !sheet.seen.dark(under)
        });

        let regions: Vec<[f32; 4]> = lines.iter().map(Candidate::rect).collect();
        let labels: Vec<Labels> = lines
            .iter()
            .map(|l| Labels::of(l, sheet, &regions))
            .collect();
        let widest = text_width(sheet);
        let mut kept: Vec<bool> = Vec::with_capacity(lines.len());
        for (l, label) in lines.iter().zip(&labels) {
            let short = l.length() <= 0.6 * sheet.width && l.length() >= 45.0;
            let under = [l.from, l.y - 1.0, l.to, l.y + 0.5];
            let good = l.on_line.is_none()
                && !l.is_a_bar()
                && (label.side().is_some()
                    || (short
                        && captioned(under, &sheet.print).is_some()
                        && !underlined(l, sheet))
                    || l.date
                    || (l.dotted && l.length() < 0.85 * widest));
            if good {
                if let Some(side) = label.clear_side() {
                    votes.label(side);
                }
            }
            kept.push(good);
        }
        // A label in a column of its own, when another line has one too and
        // begins or ends where this one does.
        let further: Vec<Option<Side>> = lines
            .iter()
            .zip(&kept)
            .map(|(l, kept)| {
                let side = |side| {
                    sheet
                        .label_further(l.rect(), side, &regions)
                        .filter(|b| b.stands_on(l.row(b.from)) && !in_a_block(b, sheet))
                        .map(|_| side)
                };
                (!kept && l.on_line.is_none() && !l.is_a_bar())
                    .then(|| side(Side::Left).or_else(|| side(Side::Right)))
                    .flatten()
            })
            .collect();
        for i in 0..lines.len() {
            if further[i].is_some() {
                let like = |j: usize| {
                    let (a, b) = (&lines[i], &lines[j]);
                    j != i
                        && (further[j].is_some() || labels[j].side().is_some())
                        && ((a.from - b.from).abs() <= 3.0 || (a.to - b.to).abs() <= 3.0)
                };
                kept[i] = (0..lines.len()).any(like);
            }
        }
        // A label over the line, at one end of it, when it ends in a colon or
        // another line has one that stands as far over it.
        let over: Vec<Option<Over>> = lines
            .iter()
            .map(|l| {
                let good = l.on_line.is_none() && !l.is_a_bar();
                good.then(|| over_it(l, &lines, sheet)).flatten()
            })
            .collect();
        for i in 0..lines.len() {
            let Some(own) = over[i] else { continue };
            let alike = |(j, o): (usize, &Option<Over>)| {
                j != i && o.is_some_and(|o| o.side == own.side && (o.gap - own.gap).abs() <= 3.5)
            };
            if !kept[i] && (own.asks || over.iter().enumerate().any(alike)) {
                kept[i] = true;
                votes.label(own.side);
            }
        }
        // Lines under one another, alike and with nothing between them, are
        // for a longer answer: two or more of a kind, or going on from a kept
        // one.
        for i in 0..lines.len() {
            if kept[i] || lines[i].on_line.is_some() {
                continue;
            }
            let before = (0..i)
                .rev()
                .find(|&j| lines[j].on_line.is_none() && follows(&lines[j], &lines[i], sheet));
            let after = (i + 1..lines.len()).find(|&j| follows(&lines[i], &lines[j], sheet));
            kept[i] = match (before, after) {
                (Some(j), _) if kept[j] => true,
                (_, Some(j)) => {
                    let (a, b) = (&lines[i], &lines[j]);
                    !a.is_a_bar()
                        && (a.from - b.from).abs() <= 6.0
                        && (a.to - b.to).abs() <= 6.0
                        && !above([a.from, a.y - 2.0, a.to, a.y], &sheet.print, 60.0).is_empty()
                }
                _ => false,
            };
        }
        // Labels that stand on their own lines: a heading over a rule looks
        // the same, so only where several do it one under another.
        for i in 0..lines.len() {
            if let Some(side) = lines[i].on_line {
                kept[i] = lines.iter().enumerate().any(|(j, o)| {
                    j != i && o.on_line == Some(side) && PITCH.contains(&(o.y - lines[i].y).abs())
                });
            }
        }
        for i in contents(&lines, &labels) {
            kept[i] = false;
        }
        for i in scales(&lines, &labels, sheet.seen.body) {
            kept[i] = false;
        }
        let mut out: Vec<Found> = lines
            .iter()
            .zip(kept)
            .filter(|(_, k)| *k)
            .map(|(l, _)| Found {
                kind: if l.date { "date" } else { "text" },
                rect: l.rect(),
                source: if l.dotted { "dots" } else { "line" },
                pattern: l.date.then(|| "dd/mm/yyyy".to_string()),
                rank: if l.dotted { 1 } else { 3 },
                cell: None,
                comb: None,
            })
            .collect();
        out.extend(bare_dates(sheet, usual));
        out
    }
}

/// Whether a line is a piece of the border of something shaded: an edge a
/// good deal longer runs along it.
fn borders(l: &Line, rules: &[Line]) -> bool {
    rules.iter().any(|e| {
        e.edge
            && e.horizontal
            && (e.at - l.at).abs() <= 3.0
            && e.from <= l.from + 3.0
            && e.to >= l.to - 3.0
            && e.to - e.from >= 1.6 * (l.to - l.from)
    })
}

/// Whether a line is the drawn-out join of two letters: Arabic is set wide
/// that way. It goes on into letters at both its ends; a short one at one of
/// them, or with a letter's dot or hamza over its very end.
fn joins_letters(l: &Candidate, print: &[Mark]) -> bool {
    if l.length() >= SHORT_ANSWER {
        return l.tied == [true, true];
    }
    let hangs = |m: &Mark| {
        let (x, y) = (m.cx(), l.row(m.cx()));
        let at_an_end = (0.0..4.0).contains(&(x - l.from)) || (0.0..4.0).contains(&(l.to - x));
        at_an_end
            && m.bottom > y - LEAST_ROOM
            && m.bottom < y + 1.0
            && m.bottom - m.top > 1.8
            && m.x1 - m.x0 > 1.8
    };
    l.tied != [false, false] || print.iter().any(hangs)
}

/// Puts lines row by row from the top, each row from its left.
fn by_row(lines: &mut [Candidate]) {
    lines.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut start = 0;
    while let Some(first) = lines.get(start).map(|l| l.y) {
        let same = lines[start..].iter().take_while(|l| l.y - first <= 2.0);
        let end = start + same.count().max(1);
        lines[start..end].sort_by(|a, b| a.from.total_cmp(&b.from));
        start = end;
    }
}

/// The labels at a line's two ends.
#[derive(Debug, Clone, Copy)]
struct Labels {
    left: Option<Label>,
    right: Option<Label>,
}

impl Labels {
    fn of(l: &Candidate, sheet: &Sheet, regions: &[[f32; 4]]) -> Self {
        let label = |side, end: f32| {
            sheet.label_beside(l.rect(), side, regions).filter(|b| {
                // It stands on the line's own level, and is a label, not the
                // next column's text.
                b.stands_on(l.row(end)) && (b.gap <= 14.0 || b.to - b.from <= 160.0)
            })
        };
        Self {
            left: label(Side::Left, l.from),
            right: label(Side::Right, l.to),
        }
    }

    /// The side the nearer one is on.
    fn side(&self) -> Option<Side> {
        match (self.left, self.right) {
            (Some(a), Some(b)) if a.gap <= b.gap => Some(Side::Left),
            (_, Some(_)) => Some(Side::Right),
            (Some(_), None) => Some(Side::Left),
            (None, None) => None,
        }
    }

    /// The side of the only one, or of one a good deal nearer than the other.
    fn clear_side(&self) -> Option<Side> {
        let near = match (self.left, self.right) {
            (Some(a), Some(b)) => a.gap.max(b.gap) > 1.6 * a.gap.min(b.gap),
            _ => true,
        };
        self.side().filter(|_| near)
    }
}

/// A label that stands over a line: at which end of it, how far over it, and
/// whether it ends in a colon with nothing but room under it.
#[derive(Debug, Clone, Copy)]
struct Over {
    side: Side,
    gap: f32,
    asks: bool,
}

/// The label that stands over a line, at the end one begins to write from,
/// with room to write between the two. A heading stands close over its rule,
/// the last line of a paragraph has the others over it, and an entry of a
/// list stands midway between two rules.
fn over_it(l: &Candidate, all: &[Candidate], sheet: &Sheet) -> Option<Over> {
    /// How far over its line a label stands, and one with a colon.
    const HIGHEST: f32 = 46.0;
    const HIGHEST_ASKING: f32 = 64.0;
    let body = sheet.seen.body;
    let near = |m: &&Mark| {
        m.x1 > l.from - 9.0 && m.x0 < l.to + 9.0 && m.bottom < l.row(m.cx()) - LEAST_ROOM
    };
    let foot = sheet
        .solid()
        .iter()
        .filter(near)
        .map(|m| m.bottom)
        .fold(f32::MIN, f32::max);
    let gap = l.y - foot;
    if !((1.05 * body).max(12.0)..=HIGHEST_ASKING).contains(&gap) {
        return None;
    }
    // Its row, and what stands right over that.
    let on_row = |m: &&Mark| m.bottom > foot - 0.9 * body && m.top < foot;
    let mut row: Vec<&Mark> = sheet
        .solid()
        .iter()
        .filter(on_row)
        .filter(|m| m.x1 > l.from - 30.0 && m.x0 < l.to + 30.0)
        .collect();
    row.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let (from, first) = (row.first()?.x0, row.first()?.x1);
    let head = row.iter().map(|m| m.top).fold(f32::MAX, f32::min);
    let mut to = first;
    for m in &row {
        if m.x0 - to > 1.6 * body {
            return None;
        }
        to = to.max(m.x1);
    }
    let side = if (to - l.to).abs() <= 9.0 {
        Side::Right
    } else if (from - l.from).abs() <= 9.0 {
        Side::Left
    } else {
        return None;
    };
    let most = if l.length() < 170.0 { 0.95 } else { 0.6 };
    let tall = middle(row.iter().map(|m| m.bottom - m.top))?;
    let stacked = sheet
        .solid()
        .iter()
        .any(|m| m.x1 > from && m.x0 < to && m.cy() < head && m.bottom > head - 0.8 * body);
    let ceiling = all
        .iter()
        .filter(|o| o.y < head && o.from < to && o.to > from)
        .map(|o| head - o.y)
        .fold(f32::MAX, f32::min);
    let listed = ceiling < 46.0 && gap < 1.15 * ceiling;
    // The heading of an open table can end in a colon too: its rule has the
    // table's own heading right under it.
    let own = sheet.print.iter().filter(|m| {
        m.cy() > head - 1.0 && m.cy() < foot + 1.0 && m.x1 > from - 6.0 && m.x0 < to + 6.0
    });
    let under = [l.from, l.y + 1.5, l.to, l.y + 1.3 * body];
    let asks = gap >= 1.6 * body
        && ends_in_a_colon(own, side == Side::Left, body)
        && !sheet
            .solid()
            .iter()
            .any(|m| m.x1 > under[0] && m.x0 < under[2] && m.bottom > under[1] && m.top < under[3]);
    (to - from <= most * l.length()
        && tall <= body
        && !stacked
        && !listed
        && (asks || gap <= HIGHEST))
        .then_some(Over { side, gap, asks })
}

/// Whether a line like this one follows right under what is printed under
/// it: the two are the frame of a title.
fn underlined(l: &Candidate, sheet: &Sheet) -> bool {
    let reach = 3.0 * sheet.seen.body;
    sheet.seen.rules.iter().any(|r| {
        r.horizontal
            && r.at > l.y + 4.0
            && r.at < l.y + reach
            && (r.from - l.from).abs() <= 6.0
            && (r.to - l.to).abs() <= 6.0
    })
}

/// Whether a label is a line of a block of text: another line of print goes
/// on right under it, closer than two blanks would be.
fn in_a_block(label: &Label, sheet: &Sheet) -> bool {
    let reach = 0.75 * sheet.seen.body;
    let under: f32 = sheet
        .solid()
        .iter()
        .filter(|m| {
            m.top > label.foot - 1.0
                && m.top < label.foot + reach
                && m.x1 > label.from
                && m.x0 < label.to
        })
        .map(|m| m.x1.min(label.to) - m.x0.max(label.from))
        .sum();
    under >= 0.4 * (label.to - label.from)
}

/// Whether `b` goes on under `a`, with nothing between the two.
fn follows(a: &Candidate, b: &Candidate, sheet: &Sheet) -> bool {
    let ends = u8::from((a.from - b.from).abs() <= 6.0) + u8::from((a.to - b.to).abs() <= 6.0);
    PITCH.contains(&(b.y - a.y))
        && ends >= 1
        && b.from <= a.from + 6.0
        && b.to >= a.to - 6.0
        && !sheet.solid().iter().any(|m| {
            m.cy() > a.row(m.cx()) + 1.5
                && m.cy() < b.row(m.cx()) - 1.0
                && m.x1 > b.from
                && m.x0 < b.to
                && m.bottom - m.top > 3.0
        })
}

/// The leaders of a table of contents: a page's worth of them, each running
/// from its words to a short number in one column.
fn contents(lines: &[Candidate], labels: &[Labels]) -> Vec<usize> {
    let mut out = Vec::new();
    for at_right in [true, false] {
        let numbered: Vec<usize> = (0..lines.len())
            .filter(|&i| {
                let (from, to) = if at_right {
                    (labels[i].left, labels[i].right)
                } else {
                    (labels[i].right, labels[i].left)
                };
                lines[i].dotted
                    && from.is_some_and(|l| l.to - l.from > 26.0)
                    && to.is_some_and(|l| l.to - l.from <= 26.0 && l.gap <= 14.0)
            })
            .collect();
        let edge = |i: usize| {
            let label = if at_right {
                labels[i].right
            } else {
                labels[i].left
            };
            label.map_or(0.0, |l| if at_right { l.to } else { l.from })
        };
        for &i in &numbered {
            let alike = numbered
                .iter()
                .filter(|&&j| (edge(j) - edge(i)).abs() <= 3.0)
                .count();
            if alike >= 5 {
                out.push(i);
            }
        }
    }
    out
}

/// The lines of a chart: three or more, one under another, each with a short
/// figure at its end, half over it and half under. A label stands on its line.
fn scales(lines: &[Candidate], labels: &[Labels], body: f32) -> Vec<usize> {
    let mut out = Vec::new();
    for left in [true, false] {
        let figured: Vec<usize> = (0..lines.len())
            .filter(|&i| {
                let label = if left {
                    labels[i].left
                } else {
                    labels[i].right
                };
                label.is_some_and(|l| {
                    let y = lines[i].row(if left { lines[i].from } else { lines[i].to });
                    l.to - l.from <= 2.5 * body && at_level([l.head, l.foot], y)
                })
            })
            .collect();
        for &i in &figured {
            let alike = |j: &&usize| {
                let (a, b) = (&lines[i], &lines[**j]);
                (a.from - b.from).abs() <= 3.0 && (a.to - b.to).abs() <= 3.0
            };
            if figured.iter().filter(alike).count() >= 3 {
                out.push(i);
            }
        }
    }
    out
}

/// How wide the page's print runs, from its left edge to its right one.
fn text_width(sheet: &Sheet) -> f32 {
    let mut left: Vec<f32> = sheet.solid().iter().map(|m| m.x0).collect();
    let mut right: Vec<f32> = sheet.solid().iter().map(|m| m.x1).collect();
    left.sort_by(f32::total_cmp);
    right.sort_by(f32::total_cmp);
    let n = left.len();
    match (
        left.get(n / 50),
        right.get((n * 49 / 50).min(n.saturating_sub(1))),
    ) {
        (Some(a), Some(b)) if b - a > 100.0 => b - a,
        _ => 0.8 * sheet.width,
    }
}

/// Whether nothing is printed on a row between two places on it.
fn bare(print: &[Mark], from: f32, to: f32, y: f32) -> bool {
    !print
        .iter()
        .any(|m| m.x1 > from && m.x0 < to && m.bottom > y - 9.0 && m.top < y + 3.0)
}

/// Takes rows of dashes that are a letter's width each and evenly apart out
/// of the lines, and puts them with the letter boxes.
fn letter_dashes(
    lines: Vec<Candidate>,
    sheet: &Sheet,
    rows: &mut Vec<([f32; 4], usize)>,
) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    let mut run: Vec<Candidate> = Vec::new();
    let mut close = |run: &mut Vec<Candidate>, out: &mut Vec<Candidate>| {
        if let (true, Some(first), Some(last)) = (run.len() >= 4, run.first(), run.last()) {
            let step = (last.from - first.from) / (run.len() - 1) as f32;
            let height = (1.1 * step).clamp(14.0, 24.0);
            let y = (first.y + last.y) / 2.0;
            let rect = [first.from, y - height, last.to, y];
            let empty = !sheet.solid().iter().any(|m| {
                inside(
                    [rect[0], rect[1] + 0.4 * height, rect[2], y - 1.0],
                    m.cx(),
                    m.cy(),
                )
            });
            if empty && rows.len() < 200 {
                rows.push((rect, run.len()));
                run.clear();
                return;
            }
        }
        out.append(run);
    };
    for l in lines {
        let goes_on = match (run.first(), run.last()) {
            (Some(first), Some(last)) => {
                let (length, gap) = (first.length(), l.from - last.to);
                let even = run
                    .get(1)
                    .is_none_or(|second| (gap - (second.from - first.to)).abs() <= 1.6);
                !l.dotted
                    && (7.0..=30.0).contains(&length)
                    && (l.length() - length).abs() <= 0.15 * length + 0.8
                    && (l.y - last.y).abs() <= 1.5
                    && (1.5..=0.8 * length + 2.0).contains(&gap)
                    && even
            }
            _ => false,
        };
        if !goes_on {
            close(&mut run, &mut out);
        }
        run.push(l);
    }
    close(&mut run, &mut out);
    out
}

/// Lines the scan broke, made whole again: over a small gap always, over a
/// wider one when it is small for the line. Two columns of lines side by side
/// are not one broken line: their gap comes again on the next row.
fn whole(lines: Vec<Candidate>, print: &[Mark]) -> Vec<Candidate> {
    const SMALL: f32 = 7.5;
    const WIDEST: f32 = 14.0;
    let ends: Vec<(f32, f32)> = lines.iter().map(|l| (l.from, l.to)).collect();
    let gaps: Vec<(f32, f32, f32)> = lines
        .windows(2)
        .filter(|p| (p[0].y - p[1].y).abs() <= 1.5)
        .map(|p| (p[0].to, p[1].from, p[0].y))
        .filter(|(a, b, _)| b - a > 0.0 && b - a <= WIDEST)
        .collect();
    let mut out: Vec<Candidate> = Vec::new();
    for l in lines {
        if let Some(last) = out.last_mut() {
            let gap = l.from - last.to;
            let length = l.to - last.from;
            let again = || {
                gaps.iter().any(|(a, b, y)| {
                    (a - last.to).abs() <= 2.5 && (b - l.from).abs() <= 2.5 && (y - l.y).abs() > 6.0
                })
            };
            let fits = || {
                ends.iter()
                    .any(|(a, b)| (a - last.from).abs() <= 4.0 && (b - l.to).abs() <= 4.0)
            };
            if last.dotted == l.dotted
                && (last.row(last.to) - l.row(l.from)).abs() <= 1.8
                && gap > -2.0
                && gap <= WIDEST
                && !again()
                && (gap <= SMALL || gap <= 0.04 * length || fits())
                && bare(print, last.to, l.from, l.y)
            {
                last.with(&l);
                continue;
            }
        }
        out.push(l);
    }
    out
}

/// Takes what stands at a line's very end off it: the foot of its label, a
/// colon whose lower dot kept step with a row of dots.
fn trim(l: &mut Candidate, print: &[Mark]) {
    const MOST: f32 = 8.0;
    let (from, to) = (l.from, l.to);
    for m in print {
        let y = l.row(m.cx());
        if m.bottom < y - LEAST_ROOM || m.top > y - 1.0 {
            continue;
        }
        if m.x0 < from + MOST && m.x1 > from && m.x1 <= from + MOST {
            l.from = l.from.max(m.x1 + 1.0);
        }
        if m.x1 > to - MOST && m.x0 < to && m.x0 >= to - MOST {
            l.to = l.to.min(m.x0 - 1.0);
        }
    }
    if l.length() < SHORTEST {
        (l.from, l.to) = (from, to);
    }
}

/// Lines on one row with nothing but a slash between them are one date.
fn dates(lines: Vec<Candidate>, print: &[Mark]) -> Vec<Candidate> {
    let parted = |a: &Candidate, b: &Candidate| {
        let gap = b.from - a.to;
        if (a.y - b.y).abs() > 2.5 || !(1.0..=20.0).contains(&gap) || a.length() > 90.0 {
            return false;
        }
        let mut between = print.iter().filter(|m| {
            m.cx() > a.to - 1.0
                && m.cx() < b.from + 1.0
                && m.bottom > a.y - 12.0
                && m.top < a.y + 3.0
        });
        let dash = |m: &Mark| m.bottom - m.top <= 2.5 && m.x1 - m.x0 <= 7.0;
        matches!((between.next(), between.next()), (Some(m), None) if m.is_slash() || dash(m))
    };
    let mut out: Vec<Candidate> = Vec::new();
    let mut parts: Vec<(usize, f32)> = Vec::new(); // how many, and where the last begins
    for l in lines {
        let goes_on = out.last().zip(parts.last()).is_some_and(|(last, part)| {
            let part = Candidate {
                from: part.1,
                ..last.clone()
            };
            parted(&part, &l)
        });
        match (out.last_mut(), parts.last_mut()) {
            (Some(last), Some(part)) if goes_on => {
                *part = (part.0 + 1, l.from);
                last.with(&l);
                last.dotted |= l.dotted;
                last.date = part.0 == 3;
            }
            _ => {
                parts.push((1, l.from));
                out.push(l);
            }
        }
    }
    out
}

/// Dates with no line of their own: two slashes on a row with bare paper
/// about them, after a label. `التاريخ:    /    /    14هـ`.
fn bare_dates(sheet: &Sheet, usual: f32) -> Vec<Found> {
    let slim: Vec<&Mark> = sheet
        .solid()
        .iter()
        .filter(|m| m.is_slash())
        .take(MAX_CANDIDATES)
        .collect();
    let mut out = Vec::new();
    for a in &slim {
        let tall = a.bottom - a.top;
        // How far it is bare on the row from a place on, either way.
        let on_row = |m: &&Mark| m.bottom > a.top + 0.1 * tall && m.top < a.bottom - 0.1 * tall;
        let row = || sheet.print.iter().filter(on_row);
        let Some(b) = row()
            .filter(|m| m.x0 > a.x1)
            .min_by(|m, n| m.x0.total_cmp(&n.x0))
        else {
            continue;
        };
        let apart = b.x0 - a.x1;
        let alike = b.is_slash()
            && (b.bottom - b.top - tall).abs() <= 0.2 * tall
            && (a.cy() - b.cy()).abs() <= 1.5
            && ((b.x1 - b.x0) - (a.x1 - a.x0)).abs() <= 0.35 * (a.x1 - a.x0) + 0.5;
        if !alike
            || !(8.0..=50.0).contains(&apart)
            || row().any(|m| m.x0 <= a.x1 && m.x1 > a.x1 + 0.5)
        {
            continue;
        }
        // The dots of letters lie on a row of their own too, a little over
        // their letters: under a slash there is bare paper.
        let under = |s: &Mark| {
            sheet.print.iter().any(|m| {
                m.x1 > s.x0 - 1.0
                    && m.x0 < s.x1 + 1.0
                    && m.bottom > s.bottom + 1.0
                    && m.top < s.bottom + 0.4 * tall
            })
        };
        if under(a) || under(b) {
            continue;
        }
        let before = row()
            .filter(|m| m.x0 < a.x0 - 0.2)
            .map(|m| m.x1)
            .fold(f32::MIN, f32::max);
        let after = row()
            .filter(|m| m.x1 > b.x1 + 0.2)
            .map(|m| m.x0)
            .fold(f32::MAX, f32::min);
        let (left, right) = (a.x0 - before, after - b.x1);
        if left < 2.5 || right < 2.5 {
            continue;
        }
        // Its label is on one side with room for a day or a year before it;
        // on the other there may be a printed century. A slash is as tall as
        // the label's letters, and what is a good deal lower is their dots.
        let labelled = |gap: f32, near: &dyn Fn(&Mark) -> bool| {
            let tallest = row()
                .filter(|m| near(m))
                .map(|m| m.bottom - m.top)
                .fold(0.0f32, f32::max);
            (8.0..=1.6 * apart + 20.0).contains(&gap) && tall >= 0.6 * tallest.min(24.0)
        };
        if !(labelled(left, &|m| m.x1 <= before && m.x1 > before - 24.0)
            || labelled(right, &|m| m.x0 >= after && m.x0 < after + 24.0))
        {
            continue;
        }
        let part = apart + 4.0;
        let y = a.bottom.max(b.bottom);
        out.push(Found {
            kind: "date",
            rect: [
                a.x0 - part.min((left - 3.0).max(0.0)),
                (y - usual).min(a.top - 1.0),
                b.x1 + part.min((right - 3.0).max(0.0)),
                y,
            ],
            source: "date",
            pattern: Some("dd/mm/yyyy".into()),
            rank: 4,
            cell: None,
            comb: None,
        });
    }
    out
}

/// Whether there is a letter's dot right under a line, and no row of print
/// it could belong to there.
fn dotted_under(l: &Candidate, sheet: &Sheet) -> bool {
    let under = |m: &&Mark| {
        let y = l.row(m.cx());
        m.cx() > l.from && m.cx() < l.to && m.top > y + 0.4 && m.top < y + 4.5
    };
    let dot = |m: &Mark| m.bottom - m.top <= 3.2 && m.x1 - m.x0 <= 6.0;
    // What a slash of a date leaves under the line it crosses is no dot.
    let tail = |m: &&Mark| {
        sheet.print.iter().any(|s| {
            s.is_slash()
                && (-3.0..=2.0).contains(&(m.cx() - s.x0))
                && (-0.5..=4.0).contains(&(m.top - s.bottom))
        })
    };
    let marks: Vec<&Mark> = sheet
        .print
        .iter()
        .filter(under)
        .filter(|m| !tail(m))
        .collect();
    marks.iter().any(|m| dot(m)) && marks.iter().filter(|m| !dot(m)).count() < 2
}

/// Finds how high one can write on a line, and whether one still can.
fn free(l: &mut Candidate, all: &[Candidate], sides: &[Rule], sheet: &Sheet, usual: f32) -> bool {
    if l.dotted && sheet.seen.dusty([l.from, l.y - 13.0, l.to, l.y - 3.0]) {
        return false;
    }
    // What stands on it, and what hangs over it.
    let mut standing: Vec<&Mark> = Vec::new();
    let mut over: Vec<(f32, f32)> = Vec::new(); // how far up, how wide
    for m in &sheet.print {
        let y = l.row(m.cx());
        if m.x1 <= l.from + 1.0 || m.x0 >= l.to - 1.0 || m.top >= y - 1.0 {
            continue;
        }
        if m.bottom < y - 4.5 {
            if m.bottom > y - usual {
                over.push((y - m.bottom, m.x1.min(l.to) - m.x0.max(l.from)));
            }
        } else if m.top < y - 2.4 || m.bottom > y + 2.4 {
            standing.push(m);
        }
    }
    // The tail of a letter or two reaches lower than the rest of its row,
    // and leaves room to write on a line of some length. A short one with a
    // dot right over it, or right under it, is a stroke of the word the dots
    // are of.
    let long = l.length() >= SHORT_ANSWER;
    if !long && dotted_under(l, sheet) {
        return false;
    }
    over.sort_by(|a, b| a.0.total_cmp(&b.0));
    let little = (0.06 * l.length()).max(if long { 6.0 } else { 0.0 });
    let mut width = 0.0;
    let mut ceiling = over
        .iter()
        .find(|(_, w)| {
            width += w;
            width > little
        })
        .map_or(f32::MAX, |(gap, _)| *gap);
    // One speck on a long line is dust.
    if let ([m], true) = (standing.as_slice(), long) {
        if m.x1 - m.x0 <= 3.5 && m.bottom - m.top <= 4.0 {
            standing.clear();
        }
    }
    let slashes = standing.iter().filter(|m| m.is_slash()).count();
    if slashes == 2 && standing.len() == 2 && (SHORTEST_DATE..=220.0).contains(&l.length()) {
        // One line under all three parts of a date.
        l.date = true;
    }
    if l.date {
        standing.retain(|m| !m.is_slash());
    }
    let others = all.iter().map(|o| (o.y, o.from, o.to));
    for (y, from, to) in others.chain(sides.iter().map(|r| (r.at, r.from, r.to))) {
        if y < l.y - 3.0 && to > l.from + 2.0 && from < l.to - 2.0 {
            ceiling = ceiling.min(l.y - y);
        }
    }
    l.room = usual.min(ceiling.min(l.y) - 0.5);
    if l.room < LEAST_ROOM {
        return false;
    }
    if standing.is_empty() {
        return true;
    }
    standing.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let from = standing.first().map_or(l.from, |m| m.x0.max(l.from));
    let to = standing
        .iter()
        .map(|m| m.x1.min(l.to))
        .fold(f32::MIN, f32::max);
    let mut reached = from;
    let mut widest = 0.0f32;
    for m in &standing {
        widest = widest.max(m.x0 - reached);
        reached = reached.max(m.x1);
    }
    // One short label at its start, and the rest of the line is free.
    let left = from - l.from <= 6.0;
    let right = l.to - to <= 6.0;
    let rest = l.length() - (to - from);
    if left == right
        || widest > 1.6 * sheet.seen.body
        || to - from > 0.5 * l.length()
        || rest < 50.0
    {
        return false;
    }
    if left {
        l.from = to + 3.0;
        l.on_line = Some(Side::Left);
    } else {
        l.to = from - 3.0;
        l.on_line = Some(Side::Right);
    }
    true
}
