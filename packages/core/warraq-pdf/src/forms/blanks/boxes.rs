//! Boxes to write in or to tick, on a page's picture: which of its lines
//! close cells, which cells are a row of letter boxes, and which of the empty
//! ones a form means to be filled in.
use super::{
    at_level, captioned, ends_in_a_colon, middle, Label, Sheet, Side, Votes, MAX_CANDIDATES,
};
use crate::forms::detect::{
    above, area, cell_above, cells, empty_cells, inside, merge_rules, neighbour, same_place, Found,
    Mark, Rule,
};
use crate::forms::scan::{Line, Seen, SHORTEST_ACROSS, SHORTEST_DOWN};

/// Lines across times lines down that are matched for corners at most.
const MAX_CROSSINGS: usize = 3_000_000;
/// Steps of the search for cells over the whole page at most.
const MAX_STEPS: usize = 4_000_000;
/// Cells of one page at most: a sheet of squared paper has more, and nobody
/// wants a field in each of its squares.
const MAX_CELLS: usize = 2000;
/// Edges of shaded areas that are looked at for a side that was lost at most,
/// and the longest such side, in points.
const MAX_EDGES: usize = 600;
const LONGEST_LOST: f32 = 160.0;
/// Lines of one table that are looked at for a chart's figures at most.
const MAX_LEVELS: usize = 60;

/// How far a line may stop short of the one it should meet, in points: a
/// corner that did not come through, or a rounded one. The side of a long
/// table may stop a little further off, and more so the edge of a pale area
/// that runs into a shadow.
fn reach(l: &Line) -> f32 {
    let furthest = if l.edge { 20.0 } else { 14.0 };
    (0.12 * (l.to - l.from)).clamp(8.0, furthest)
}
/// How long a side of a box may be lost for.
const BROKEN: f32 = 12.0;
const BROKEN_EDGE: f32 = 30.0;
/// How exactly two lines meet.
const MEET: f32 = 1.5;

/// The picture's lines as the sides of cells, a group for each table, box
/// and row of boxes: lines that meet one another. A side the scan broke is
/// made whole, an end that stops short of the line it should meet is carried
/// to it, and a line that meets no two others is no side of anything. With
/// each, whether it is ruled, and not the edge of something shaded.
pub(super) fn closing(seen: &Seen) -> Vec<Vec<(Rule, bool)>> {
    let (across, down): (Vec<Line>, Vec<Line>) = seen
        .rules
        .iter()
        .chain(&seen.dashes)
        .partition(|r| r.horizontal);
    if across.len() * down.len() > MAX_CROSSINGS {
        return Vec::new();
    }
    let (mut across, mut down) = (mended(&across, &down), mended(&down, &across));
    // A dash that no line claimed is a dash: in a narrow cell it would reach
    // from side to side.
    across.retain(|l| l.to - l.from >= SHORTEST_ACROSS);
    down.retain(|l| l.to - l.from >= SHORTEST_DOWN);
    let (more_down, more_across) = (lost_sides(&across, &down), lost_sides(&down, &across));
    across.extend(more_across);
    down.extend(more_down);
    for _ in 0..3 {
        carried(&mut across, &down);
        carried(&mut down, &across);
    }
    // Lines that meet are of one table; positions are only evened out within
    // it, so a box a point to the side of another keeps its own place.
    let n = across.len();
    let mut group: Vec<usize> = (0..n + down.len()).collect();
    fn root(group: &mut [usize], mut i: usize) -> usize {
        while group[i] != i {
            group[i] = group[group[i]];
            i = group[i];
        }
        i
    }
    for (i, a) in across.iter().enumerate() {
        for (j, d) in down.iter().enumerate() {
            if spans(a, d.at, MEET) && spans(d, a.at, MEET) {
                let (a, d) = (root(&mut group, i), root(&mut group, n + j));
                group[a.max(d)] = a.min(d);
            }
        }
    }
    let mut out: std::collections::BTreeMap<usize, Vec<(Rule, bool)>> = Default::default();
    for (i, l) in across.iter().chain(&down).enumerate() {
        let of = root(&mut group, i);
        let rule = Rule {
            horizontal: l.horizontal,
            at: l.at,
            from: l.from,
            to: l.to,
        };
        out.entry(of).or_default().push((rule, !l.edge));
    }
    out.into_values()
        .map(|mut group| {
            let ends = open_ends(&group);
            group.extend(ends);
            group
        })
        .filter(|g| g.len() >= 4)
        .collect()
}

/// The fourth sides of shaded areas that show three: two edges that begin and
/// end together, with a side at one end of them. A pale area is lost first
/// where a shadow lies over it. The two may stop a little apart, and the
/// longer one is right: nothing makes an edge longer than it is.
fn lost_sides(lines: &[Line], others: &[Line]) -> Vec<Line> {
    let mut edges: Vec<&Line> = lines.iter().filter(|l| l.edge).take(MAX_EDGES).collect();
    edges.sort_by(|a, b| a.at.total_cmp(&b.at));
    let mut out = Vec::new();
    for (i, a) in edges.iter().enumerate() {
        let near = edges.iter().skip(i + 1);
        for b in near.filter(|b| (12.0..=LONGEST_LOST).contains(&(b.at - a.at))) {
            let apart = (0.08 * (a.to - a.from)).clamp(3.0, 18.0);
            if (a.from - b.from).abs() > apart || (a.to - b.to).abs() > apart {
                continue;
            }
            let closed = |end: f32| {
                others.iter().any(|o| {
                    (o.at - end).abs() <= apart
                        && spans(o, a.at, reach(o))
                        && spans(o, b.at, reach(o))
                })
            };
            let (from, to) = (a.from.min(b.from), a.to.max(b.to));
            let at = match (closed(from), closed(to)) {
                (true, false) => to,
                (false, true) => from,
                _ => continue,
            };
            out.push(Line {
                horizontal: !a.horizontal,
                at,
                from: a.at,
                to: b.at,
                ..**a
            });
            break;
        }
    }
    out
}

/// The sides a table leaves open at its left and right: its rows' lines end
/// one under another, where no line runs down. A person sees them closed.
fn open_ends(group: &[(Rule, bool)]) -> Vec<(Rule, bool)> {
    let (across, down): (Vec<&Rule>, Vec<&Rule>) =
        group.iter().map(|(r, _)| r).partition(|r| r.horizontal);
    let mut out: Vec<(Rule, bool)> = Vec::new();
    if down.is_empty() {
        return out;
    }
    for side in [|r: &Rule| r.from, |r: &Rule| r.to] {
        let mut left: Vec<&Rule> = across
            .iter()
            .copied()
            .filter(|r| !down.iter().any(|d| (d.at - side(r)).abs() <= 4.0))
            .collect();
        while let Some(first) = left.first().copied() {
            let (same, others): (Vec<&Rule>, Vec<&Rule>) = left
                .iter()
                .partition(|r| (side(r) - side(first)).abs() <= 3.0);
            left = others;
            if same.len() >= 2 {
                let at = same.iter().map(|r| side(r)).sum::<f32>() / same.len() as f32;
                let end = Rule {
                    horizontal: false,
                    at,
                    from: same.iter().map(|r| r.at).fold(f32::MAX, f32::min),
                    to: same.iter().map(|r| r.at).fold(f32::MIN, f32::max),
                };
                out.push((end, false));
            }
        }
    }
    out
}

/// Whether a line passes `at` along itself, give or take `by`.
fn spans(l: &Line, at: f32, by: f32) -> bool {
    at >= l.from - by && at <= l.to + by
}

/// Lines with their lost pieces put back. The space between two boxes side by
/// side is no lost piece: a corner stands at either end of it. On a page that
/// was photographed a line is not level, and its pieces are each at their own
/// height: they meet where one ends and the next begins.
fn mended(lines: &[Line], others: &[Line]) -> Vec<Line> {
    let mut lines = lines.to_vec();
    lines.sort_by(|a, b| a.from.total_cmp(&b.from));
    let corner = |at: f32, along: f32| {
        others
            .iter()
            .any(|o| (o.at - along).abs() <= 2.0 && spans(o, at, 2.0))
    };
    let row = |l: &Line, along: f32| l.at + l.lean * (along - (l.from + l.to) / 2.0);
    let mut out: Vec<Line> = Vec::new();
    for l in lines {
        let before = out.iter_mut().rev().take(300).find(|w| {
            ((w.at - l.at).abs() <= 1.2 || (row(w, l.from) - row(&l, l.from)).abs() <= 1.0)
                && l.from - w.to
                    <= if l.edge && w.edge {
                        BROKEN_EDGE
                    } else {
                        BROKEN
                    }
                && (l.from - w.to <= MEET || !(corner(w.at, w.to) && corner(l.at, l.from)))
        });
        match before {
            Some(w) => {
                if l.to > w.to {
                    let (first, last) = (row(w, w.from), row(&l, l.to));
                    w.to = l.to;
                    w.at = (first + last) / 2.0;
                    w.lean = (last - first) / (w.to - w.from).max(1.0);
                }
                w.edge &= l.edge;
            }
            None => out.push(l),
        }
    }
    out
}

/// Carries each end that meets nothing to the nearest of the `others` it
/// stops short of, and leaves out the lines that meet fewer than two.
fn carried(lines: &mut Vec<Line>, others: &[Line]) {
    lines.retain_mut(|l| {
        // Where each passes, and how far this one may be carried to it.
        let crossing: Vec<(f32, f32)> = others
            .iter()
            .filter(|o| spans(o, l.at, reach(o)))
            .map(|o| (o.at, reach_to(l, o)))
            .collect();
        // Those it meets already, a hair off: of two at nearly one place the
        // further, or its cell would stay open by that hair.
        let met = |end: f32| {
            let near = crossing.iter().map(|(at, _)| *at);
            near.filter(move |at| (at - end).abs() <= MEET)
        };
        if let Some(at) = met(l.from).min_by(f32::total_cmp) {
            l.from = l.from.min(at);
        } else {
            let before = crossing.iter().filter(|(at, _)| *at < l.from);
            if let Some((at, reach)) = before.max_by(|a, b| a.0.total_cmp(&b.0)) {
                if l.from - at <= *reach {
                    l.from = *at;
                }
            }
        }
        if let Some(at) = met(l.to).max_by(f32::total_cmp) {
            l.to = l.to.max(at);
        } else {
            let after = crossing.iter().filter(|(at, _)| *at > l.to);
            if let Some((at, reach)) = after.min_by(|a, b| a.0.total_cmp(&b.0)) {
                if at - l.to <= *reach {
                    l.to = *at;
                }
            }
        }
        crossing
            .iter()
            .filter(|(at, _)| spans(l, *at, MEET))
            .count()
            >= 2
    });
}

/// How far `l` may be carried to meet `o`. A line that parts a box in two
/// goes most of the way by itself: a scratch or a letter's stem in the middle
/// of one does not. And the edge of a pale area can be lost for long, when
/// the side it should meet begins or ends at its very level.
fn reach_to(l: &Line, o: &Line) -> f32 {
    let length = l.to - l.from;
    if l.edge && o.edge && (o.from - l.at).abs().min((o.to - l.at).abs()) <= 2.0 {
        return (2.0 * length).min(LONGEST_LOST);
    }
    let corner = (l.at - o.from).min(o.to - l.at) <= reach(l);
    if corner {
        reach(l)
    } else {
        reach(l).min(0.5 * length)
    }
}

/// The cells each group of lines closes.
pub(super) fn closed(
    groups: &[Vec<(Rule, bool)>],
    seen: &Seen,
    width: f32,
    height: f32,
) -> Vec<[f32; 4]> {
    let mut steps = MAX_STEPS;
    let mut out: Vec<[f32; 4]> = Vec::new();
    for group in groups.iter().filter(|g| !is_a_chart(g, seen)) {
        let rules: Vec<Rule> = group.iter().map(|(rule, _)| *rule).collect();
        out.extend(cells(&merge_rules(&rules), width, height, &mut steps));
        if steps == 0 || out.len() > MAX_CELLS {
            return Vec::new();
        }
    }
    out
}

/// Whether the lines of a group are a chart's: most of them have a figure at
/// their end, at their own level. A table's words stand between its lines.
fn is_a_chart(group: &[(Rule, bool)], seen: &Seen) -> bool {
    let body = seen.body;
    let print = seen.print.get(..seen.solid).unwrap_or(&seen.print);
    // The heights lines run at, and whether one has its figure there.
    let mut levels: Vec<(f32, bool)> = Vec::new();
    let ruled = |(l, ruled): &&(Rule, bool)| *ruled && l.horizontal && l.to - l.from > 3.0 * body;
    for (l, _) in group.iter().filter(ruled).take(MAX_LEVELS) {
        let figured = print.iter().any(|p| {
            let apart = (l.from - p[2]).max(p[0] - l.to);
            (0.0..=1.5 * body).contains(&apart)
                && (0.3 * body..=1.2 * body).contains(&(p[3] - p[1]))
                && at_level([p[1], p[3]], l.at)
        });
        match levels.iter_mut().find(|(y, _)| (y - l.at).abs() <= 3.0) {
            Some((_, before)) => *before |= figured,
            None => levels.push((l.at, figured)),
        }
    }
    let figured = levels.iter().filter(|l| l.1).count();
    figured >= 3 && figured * 5 >= levels.len() * 3
}

/// The smallest cell a place lies in, of those a good deal larger than it.
pub(super) fn holder(rect: [f32; 4], cells: &[[f32; 4]]) -> Option<[f32; 4]> {
    let (cx, cy) = ((rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0);
    cells
        .iter()
        .copied()
        .filter(|c| inside(*c, cx, cy) && area(*c) > 1.2 * area(rect))
        .min_by(|a, b| area(*a).total_cmp(&area(*b)))
}

/// Rows of letter boxes: some alike, side by side or a little apart, all
/// empty; or a line with short dividers standing on it. With how many letters
/// each takes.
pub(super) fn letter_boxes(sheet: &Sheet) -> Vec<([f32; 4], usize)> {
    let empty = |r: [f32; 4]| !sheet.solid().iter().any(|m| inside(r, m.cx(), m.cy()));
    let mut out: Vec<([f32; 4], usize)> = Vec::new();
    let mut small: Vec<[f32; 4]> = Vec::new();
    let ticks = sheet.seen.ticks.iter().filter(|t| !t.1).map(|t| &t.0);
    for c in sheet.cells.iter().chain(ticks) {
        let (w, h) = (c[2] - c[0], c[3] - c[1]);
        let sized = (7.0..=30.0).contains(&w) && (9.0..=40.0).contains(&h) && h <= 2.4 * w;
        if sized && small.len() < MAX_CANDIDATES && !small.iter().any(|s| same_place(*s, *c)) {
            small.push(*c);
        }
    }
    // From the left, so that a row is met at its first box.
    small.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut used = vec![false; small.len()];
    for i in 0..small.len() {
        if used[i] || out.len() >= 200 {
            continue;
        }
        let first = small[i];
        let w = first[2] - first[0];
        let mut row = vec![i];
        let mut last = first;
        let mut gap: Option<f32> = None;
        // The next box starts where this one ends, or the same step on.
        for (j, c) in small.iter().enumerate().skip(i + 1) {
            let apart = c[0] - last[2];
            if apart > 0.6 * w {
                break;
            }
            if !used[j]
                && (c[1] - first[1]).abs() <= 2.0
                && (c[3] - first[3]).abs() <= 2.0
                && ((c[2] - c[0]) - w).abs() <= 0.14 * w + 0.6
                && apart >= -1.5
                && gap.is_none_or(|g| (g - apart).abs() <= 1.6)
            {
                gap = gap.or(Some(apart));
                last = *c;
                row.push(j);
            }
        }
        // Two or three boxes are a row of letters when they touch and nothing
        // else touches them: tick boxes keep apart, and a table goes on.
        let touching = gap.is_some_and(|g| g <= 1.5);
        let on_its_own = || {
            !sheet.cells.iter().any(|c| {
                let beside = (c[2] - first[0]).abs() <= 2.0 || (c[0] - last[2]).abs() <= 2.0;
                beside && c[1] < first[3] - 2.0 && c[3] > first[1] + 2.0
            })
        };
        if row.len() > 60 || (row.len() < 4 && !(row.len() >= 2 && touching && on_its_own())) {
            continue;
        }
        let whole = [first[0], first[1], last[2], last[3]];
        // Rows of such boxes right under one another are a grid: a calendar,
        // a register. Its boxes are not one word's letters.
        let stacked = |down: bool| {
            let over = row.iter().filter(|&&k| {
                let c = small[k];
                sheet.cells.iter().any(|o| {
                    (o[0] - c[0]).abs() <= 2.0
                        && (o[2] - c[2]).abs() <= 2.0
                        && if down {
                            (o[1] - c[3]).abs() <= 2.0
                        } else {
                            (o[3] - c[1]).abs() <= 2.0
                        }
                })
            });
            over.count() * 2 > row.len()
        };
        if empty(whole) && !stacked(true) && !stacked(false) {
            for k in &row {
                used[*k] = true;
            }
            out.push((whole, row.len()));
        }
    }
    // A line with dividers, unless it is the foot of a row found already.
    for (r, n) in &sheet.seen.combs {
        if empty(*r) && !out.iter().any(|(o, _)| same_place(*o, *r)) {
            out.push((*r, *n));
        }
    }
    out
}

/// Boxes and circles to tick: with words beside them, in a cell of a table,
/// or in line with another.
pub(super) fn to_tick(
    sheet: &Sheet,
    votes: &mut Votes,
    in_a_row: &dyn Fn([f32; 4]) -> bool,
) -> Vec<Found> {
    let ticks: Vec<([f32; 4], bool)> = sheet
        .seen
        .ticks
        .iter()
        .take(MAX_CANDIDATES)
        .copied()
        .filter(|(r, _)| !in_a_row(*r))
        .collect();
    let all: Vec<[f32; 4]> = ticks.iter().map(|t| t.0).collect();
    let mut out = Vec::new();
    for (rect, round) in &ticks {
        let left = sheet.label_beside(*rect, Side::Left, &all);
        let right = sheet.label_beside(*rect, Side::Right, &all);
        // A tick box's words come after it: in Arabic they are at its left.
        match (left, right) {
            (Some(l), Some(r)) if l.gap < 0.6 * r.gap => votes.label(Side::Right),
            (Some(l), Some(r)) if r.gap < 0.6 * l.gap => votes.label(Side::Left),
            (Some(_), None) => votes.label(Side::Right),
            (None, Some(_)) => votes.label(Side::Left),
            _ => {}
        }
        let aligned = || {
            all.iter().any(|o| {
                o != rect
                    && ((o[2] - o[0]) - (rect[2] - rect[0])).abs() <= 1.5
                    && ((o[0] - rect[0]).abs() <= 2.0 || (o[1] - rect[1]).abs() <= 2.0)
            })
        };
        if left.is_none() && right.is_none() && holder(*rect, &sheet.cells).is_none() && !aligned()
        {
            continue;
        }
        out.push(Found {
            kind: "checkbox",
            rect: *rect,
            source: if *round { "circle" } else { "box" },
            pattern: None,
            rank: 0,
            cell: Some(*rect),
            comb: None,
        });
    }
    out
}

/// Empty cells of tables, and boxes drawn to write in.
pub(super) fn to_fill(
    sheet: &Sheet,
    votes: &mut Votes,
    in_a_row: &dyn Fn([f32; 4]) -> bool,
) -> Vec<Found> {
    let cells = &sheet.cells;
    let print = sheet.solid();
    let mut out = Vec::new();
    let empty = empty_cells(cells, print);
    let regions: Vec<[f32; 4]> = empty.iter().filter_map(|f| f.cell).collect();
    if empty.len() > MAX_CANDIDATES {
        return out;
    }
    for f in empty {
        let Some(cell) = f.cell else { continue };
        if in_a_row(cell) || !sheet.seen.even(f.rect) {
            continue;
        }
        // A frame round the page, or against its edge.
        if cell[0] < 6.0
            || cell[1] < 6.0
            || cell[2] > sheet.width - 6.0
            || cell[3] > sheet.height - 6.0
        {
            continue;
        }
        let row = Written::of(sheet, |c| {
            *c != cell && (c[1] - cell[1]).abs() <= 2.5 && (c[3] - cell[3]).abs() <= 2.5
        });
        let column = Written::of(sheet, |c| {
            *c != cell && (c[0] - cell[0]).abs() <= 3.0 && (c[2] - cell[2]).abs() <= 3.0
        });
        // A gap in a table of figures: most of its row and of its column
        // have their figures.
        if row.cells.len() >= 3
            && row.written * 3 >= row.cells.len() * 2
            && column.cells.len() >= 3
            && column.written * 10 >= column.cells.len() * 6
        {
            continue;
        }
        // The empty corner between a table's headings and its labels.
        let first_row = !column.cells.iter().any(|c| c[1] < cell[1] - 2.0);
        let at_an_end =
            !row.cells.iter().any(|c| c[0] < cell[0]) || !row.cells.iter().any(|c| c[0] > cell[0]);
        if first_row
            && at_an_end
            && row.cells.len() >= 2
            && row.written == row.cells.len()
            && column.cells.len() >= 2
            && column.written == column.cells.len()
        {
            continue;
        }
        // What says it is to be filled in: a written cell in its row, a
        // heading over its column, or words beside, over or under it.
        let next = |right: bool| {
            let mut at = cell;
            for _ in 0..40 {
                match neighbour(at, cells, right) {
                    Some(c) if sheet.is_written(c) => return true,
                    Some(c) => at = c,
                    None => break,
                }
            }
            false
        };
        let (right, left) = (next(true), next(false));
        match (right, left) {
            (true, false) => votes.label(Side::Right),
            (false, true) => votes.label(Side::Left),
            _ => {}
        }
        let heading = || {
            let mut at = cell;
            for _ in 0..80 {
                match cell_above(at, cells) {
                    Some(c) if sheet.is_written(c) => return true,
                    Some(c) => at = c,
                    None => break,
                }
            }
            // One bar over all the columns, or words with no cells of their
            // own over the first row.
            let x = (at[0] + at[2]) / 2.0;
            let bar = |c: &&[f32; 4]| (c[3] - at[1]).abs() <= 3.0 && c[0] < x && c[2] > x;
            at != cell
                && (cells.iter().filter(bar).any(|c| sheet.is_written(*c))
                    || !above(at, print, 26.0).is_empty())
        };
        let nearby = || {
            // At the box's height: the figures of a chart's axis stand at its
            // lines.
            let level = |label: Option<Label>| {
                let inset = (0.15 * (cell[3] - cell[1])).min(3.0);
                label.is_some_and(|l| {
                    let y = (l.head + l.foot) / 2.0;
                    y >= cell[1] + inset && y <= cell[3] - inset
                })
            };
            let words = |side| {
                level(sheet.label_beside(cell, side, &regions))
                    || level(sheet.label_further(cell, side, &regions))
            };
            words(Side::Right)
                || words(Side::Left)
                || !above(cell, print, 26.0).is_empty()
                || captioned(cell, print).is_some()
        };
        if right || left || heading() || nearby() || column.written > 0 || row.written > 0 {
            out.push(f);
        }
    }
    out
}

/// What is written in a cell that has its label small at the top and room to
/// write under it: `Last name`, and nothing else in the box.
struct Caption {
    cell: [f32; 4],
    /// Where the label ends and the room begins.
    foot: f32,
    /// How high its letters are.
    tall: f32,
}

impl Caption {
    /// The least room worth writing in, in points, and its share of the cell.
    const ROOM: f32 = 10.5;
    const SHARE: f32 = 0.42;

    fn of(cell: [f32; 4], print: &[Mark]) -> Option<Caption> {
        let (w, h) = (cell[2] - cell[0], cell[3] - cell[1]);
        if w < 30.0 || !(20.0..=200.0).contains(&h) {
            return None;
        }
        let marks: Vec<&Mark> = print
            .iter()
            .filter(|m| inside(cell, m.cx(), m.cy()))
            .collect();
        let head = marks.iter().map(|m| m.top).fold(f32::MAX, f32::min);
        let foot = marks.iter().map(|m| m.bottom).fold(f32::MIN, f32::max);
        let tall = middle(marks.iter().map(|m| m.bottom - m.top))?;
        (head - cell[1] <= 0.3 * h
            && foot - head <= 24.0
            && cell[3] - foot >= Self::ROOM.max(Self::SHARE * h))
        .then_some(Caption { cell, foot, tall })
    }
}

/// The room under the labels of cells that have their label inside them. In a
/// table of data the text can stand at the top of its cell too, with room
/// under it: but there another cell of the row is full, or the column has a
/// heading, or the cell is one itself.
pub(super) fn under_captions(sheet: &Sheet) -> Vec<Found> {
    let cells = &sheet.cells;
    let print = sheet.solid();
    let captions: Vec<Caption> = cells
        .iter()
        .filter(|c| sheet.is_written(**c))
        .filter_map(|c| Caption::of(*c, print))
        .take(MAX_CANDIDATES)
        .collect();
    let caption = |cell: &[f32; 4]| captions.iter().find(|c| c.cell == *cell);
    let mut out = Vec::new();
    for own in &captions {
        let cell = own.cell;
        let row: Vec<&[f32; 4]> = cells
            .iter()
            .filter(|c| {
                **c != cell && (c[1] - cell[1]).abs() <= 2.5 && (c[3] - cell[3]).abs() <= 2.5
            })
            .collect();
        // A full cell in the row makes it a table of data, unless its letters
        // are larger: `Sign here`, before the boxes for it.
        let full = row.iter().any(|c| {
            sheet.is_written(**c)
                && caption(c).is_none()
                && middle(
                    print
                        .iter()
                        .filter(|m| inside(**c, m.cx(), m.cy()))
                        .map(|m| m.bottom - m.top),
                )
                .is_none_or(|tall| tall < 1.25 * own.tall)
        });
        let below = |c: &&[f32; 4]| {
            (c[1] - cell[3]).abs() <= 3.0
                && (c[0] - cell[0]).abs() <= 3.0
                && (c[2] - cell[2]).abs() <= 3.0
        };
        let headed = !row.is_empty()
            && cell_above(cell, cells)
                .is_some_and(|c| sheet.is_written(c) && caption(&c).is_none());
        let heads = !row.is_empty() && cells.iter().filter(below).any(|c| !sheet.is_written(*c));
        // A box on its own with its label over it: what is in it is an answer,
        // unless it is written a good deal smaller than what is over it. Then
        // that is a heading, and this the label.
        let answered = || {
            let beside = |right| neighbour(cell, cells, right);
            let over = above(cell, print, 12.0);
            beside(true).or(beside(false)).is_none()
                && !cells.iter().any(|c| below(&c))
                && cell_above(cell, cells).is_none()
                && middle(over.iter().map(|m| m.bottom - m.top))
                    .is_some_and(|tall| own.tall >= 0.8 * tall)
        };
        let rect = [cell[0] + 1.5, own.foot + 1.0, cell[2] - 1.5, cell[3] - 1.5];
        if full || headed || heads || answered() || !sheet.seen.even(rect) {
            continue;
        }
        out.push(Found {
            kind: "text",
            rect,
            source: "cell",
            pattern: None,
            rank: 2,
            cell: Some(cell),
            comb: None,
        });
    }
    out
}

/// A cell with one label in it that ends in a colon, and the free room the
/// label leaves beside it.
struct Asked {
    cell: [f32; 4],
    room: [f32; 4],
    /// The side of the room its label is on.
    label: Side,
}

impl Asked {
    /// The least room worth writing in beside a label, in points, and its
    /// share of the cell.
    const ROOM: f32 = 42.0;
    const SHARE: f32 = 0.3;

    fn of(cell: [f32; 4], sheet: &Sheet) -> Option<Asked> {
        let body = sheet.seen.body;
        let (w, h) = (cell[2] - cell[0], cell[3] - cell[1]);
        if !(12.0..=60.0).contains(&h) {
            return None;
        }
        let within = [cell[0] + 1.0, cell[1] + 1.0, cell[2] - 1.0, cell[3] - 1.0];
        let marks: Vec<&Mark> = sheet
            .print
            .iter()
            .filter(|m| inside(within, m.cx(), m.cy()))
            .collect();
        let from = marks.iter().map(|m| m.x0).fold(f32::MAX, f32::min);
        let to = marks.iter().map(|m| m.x1).fold(f32::MIN, f32::max);
        let head = marks.iter().map(|m| m.top).fold(f32::MAX, f32::min);
        let foot = marks.iter().map(|m| m.bottom).fold(f32::MIN, f32::max);
        let (left, right) = (from - cell[0], cell[2] - to);
        let label = if right > left {
            Side::Left
        } else {
            Side::Right
        };
        let room = left.max(right) - 3.0;
        if foot - head > 1.9 * body || room < Self::ROOM.max(Self::SHARE * w) {
            return None;
        }
        if !ends_in_a_colon(marks.iter().copied(), label == Side::Left, body) {
            return None;
        }
        let (top, bottom) = (cell[1] + 1.5, cell[3] - 1.5);
        let room = match label {
            Side::Left => [to + 3.0, top, cell[2] - 1.5, bottom],
            Side::Right => [cell[0] + 1.5, top, from - 3.0, bottom],
        };
        Some(Asked { cell, room, label })
    }
}

/// The room beside the label in cells that say `Name:` and no more. Where the
/// next cell is empty that one is the blank, and where it is written its
/// words are the answer.
pub(super) fn after_colons(sheet: &Sheet, votes: &mut Votes) -> Vec<Found> {
    let asked: Vec<Asked> = sheet
        .cells
        .iter()
        .filter(|c| sheet.is_written(**c))
        .filter_map(|c| Asked::of(*c, sheet))
        .take(MAX_CANDIDATES)
        .collect();
    let mut out = Vec::new();
    for own in &asked {
        let next = neighbour(own.cell, &sheet.cells, own.label == Side::Left);
        let taken = next.is_some_and(|next| !asked.iter().any(|a| a.cell == next));
        if taken || !sheet.seen.even(own.room) {
            continue;
        }
        votes.label(own.label);
        out.push(Found {
            kind: "text",
            rect: own.room,
            source: "cell",
            pattern: None,
            rank: 2,
            cell: Some(own.cell),
            comb: None,
        });
    }
    out
}

/// The other cells of a cell's row, or of its column, and how many of them
/// have something written in them.
struct Written {
    cells: Vec<[f32; 4]>,
    written: usize,
}

impl Written {
    fn of(sheet: &Sheet, with: impl Fn(&[f32; 4]) -> bool) -> Self {
        let cells: Vec<[f32; 4]> = sheet.cells.iter().copied().filter(|c| with(c)).collect();
        let written = cells.iter().filter(|c| sheet.is_written(**c)).count();
        Self { cells, written }
    }
}
