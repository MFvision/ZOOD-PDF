//! Tables on a page, for the Excel export (`export.tables`).
//!
//! Two ways a table shows itself. Most are drawn with rules: the lines
//! across and down (`warraq-render`'s drawing, the rules Prepare form reads
//! too) that meet make a grid, and a
//! border missing between two cells merges them. Some have no rules at all,
//! only columns of text that line up: lines that the core's own reading
//! parts at wide gaps (`line_cells`), one under another, whose pieces stand
//! in the same bands across the page. The text of each cell is Warraq's
//! reading of it — Arabic in reading order — and a table whose text is
//! mostly right to left says so, so the sheet can put its first column on
//! the right.
use std::rc::Rc;

use warraq_render::Rule as Drawn;
use warraq_text::{base_direction, Direction, PositionedGlyph, TextLine};

use crate::{CoreError, Document};

mod columns;
mod headed;
mod ink;
mod prose;
mod ruled;
mod stacked;
mod stripes;
mod titled;
mod wraps;

/// One cell of a line: its text in reading order and where it was drawn,
/// left to right on the page.
#[derive(Debug, Clone, PartialEq)]
pub struct LineCell {
    pub text: String,
    pub x0: f32,
    pub x1: f32,
    pub direction: Direction,
}

/// How much wider than a word space a gap must be to part two cells, and
/// the least it can be, in ems of the line's type: justified text in a
/// narrow column stretches its spaces towards an em, a table's columns
/// stand further apart than that.
const CELL_GAP: (f32, f32) = (2.5, 1.5);
/// Gaps up to this many ems count as word spaces.
const WORD_GAP: f32 = 1.0;

fn direction_of(text: &str, line: Direction) -> Direction {
    if text.chars().any(char::is_alphabetic) {
        base_direction(text)
    } else {
        line
    }
}

/// `line` cut into cells at its wide gaps; the whole line when its chars'
/// places are not known (a turned line).
pub fn line_cells(line: &TextLine) -> Vec<LineCell> {
    let chars: Vec<char> = line.text.chars().collect();
    let whole = || {
        vec![LineCell {
            text: line.text.trim().to_string(),
            x0: line.x,
            x1: line.x + line.width,
            direction: line.direction,
        }]
    };
    if chars.is_empty() || line.spans.len() != chars.len() {
        return whole();
    }
    let size = (line.height / 1.2).max(1.0);
    // The drawn chars, left to right.
    let mut drawn: Vec<usize> = (0..chars.len())
        .filter(|&k| !chars[k].is_whitespace())
        .collect();
    if drawn.is_empty() {
        return whole();
    }
    drawn.sort_by(|a, b| {
        let (sa, sb) = (line.spans[*a], line.spans[*b]);
        sa.0.total_cmp(&sb.0).then(sa.1.total_cmp(&sb.1))
    });
    let gaps: Vec<f32> = drawn
        .windows(2)
        .map(|w| (line.spans[w[1]].0 - line.spans[w[0]].1).max(0.0))
        .collect();
    let mut words: Vec<f32> = gaps
        .iter()
        .copied()
        .filter(|g| *g > 0.1 * size && *g <= WORD_GAP * size)
        .collect();
    words.sort_by(f32::total_cmp);
    let word = words.get(words.len() / 2).copied().unwrap_or(0.3 * size);
    let threshold = (CELL_GAP.0 * word).max(CELL_GAP.1 * size);
    // Runs of drawn chars, left to right, parted at the wide gaps.
    let mut runs: Vec<(f32, f32)> = Vec::new();
    let first = line.spans[drawn[0]];
    let mut current = first;
    for (k, gap) in gaps.iter().enumerate() {
        let next = line.spans[drawn[k + 1]];
        if *gap > threshold {
            runs.push(current);
            current = next;
        } else {
            current.0 = current.0.min(next.0);
            current.1 = current.1.max(next.1);
        }
    }
    runs.push(current);
    if runs.len() == 1 {
        return whole();
    }
    cut_line(line, &runs)
}

/// The parts of `line` that stand in `runs` across the page, left to right.
fn cut_line(line: &TextLine, runs: &[(f32, f32)]) -> Vec<LineCell> {
    runs.iter()
        .filter_map(|&(x0, x1)| {
            // The chars inside the run, spaces included, in reading order.
            let text: String = line
                .text
                .chars()
                .zip(&line.spans)
                .filter(|(_, (a, b))| {
                    let middle = (a + b) / 2.0;
                    middle >= x0 - 0.01 && middle <= x1 + 0.01
                })
                .map(|(c, _)| c)
                .collect();
            let text = text.trim().to_string();
            (!text.is_empty()).then(|| LineCell {
                direction: direction_of(&text, line.direction),
                text,
                x0,
                x1,
            })
        })
        .collect()
}

/// Rulings closer than this, in points, are the same line.
const SNAP: f32 = 2.0;
/// A border is there when rulings cover this share of it.
const COVERED: f32 = 0.6;
/// A grid larger than this is not a table (a hatched drawing, graph paper).
const MAX_GRID: (usize, usize) = (200, 2_000);

/// A cell of a table: its text in reading order, and how many rows and
/// columns of the grid it covers.
#[derive(Debug, Clone, PartialEq)]
pub struct TableCell {
    pub text: String,
    pub rows: usize,
    pub columns: usize,
    /// Where its text is, `[x0, y0, x1, y1]` in page space; `None` when it
    /// has none.
    pub bounds: Option<[f32; 4]>,
}

/// Two boxes' union.
fn grow(a: Option<[f32; 4]>, b: [f32; 4]) -> Option<[f32; 4]> {
    Some(match a {
        Some(a) => [
            a[0].min(b[0]),
            a[1].min(b[1]),
            a[2].max(b[2]),
            a[3].max(b[3]),
        ],
        None => b,
    })
}

/// `lines` with each that runs across cells of a table cut into a piece a
/// cell. The reader makes one line of a row; a word set in bold or underlined
/// in its last cell is that cell's, and was lost when the row was asked for.
/// A line outside a table is cut at its wide gaps, where a form leaves room
/// to write: set as one text, its words closed up over the blanks. So is one
/// that is a whole cell of a table without rules: such a table is a guess,
/// and two lines of a form, one under the other, are often taken for one.
pub fn cut_at_cells(lines: Vec<TextLine>, tables: &[&FoundTable]) -> Vec<TextLine> {
    let boxes: Vec<CellBox> = tables
        .iter()
        .filter(|t| t.placed && t.widths.len() > 1)
        .flat_map(|t| {
            let cells = t.grid.iter().flatten().flatten();
            cells.filter_map(|cell| Some((cell.bounds?, t.ruled)))
        })
        .collect();
    lines
        .into_iter()
        .flat_map(|line| pieces_of(line, &boxes))
        .collect()
}

/// Where a cell stands, and whether rules are drawn round it.
type CellBox = ([f32; 4], bool);

/// Whether a line's first piece is what counts or marks an item of a list.
fn marks_an_item(text: &str) -> bool {
    let long = text.chars().count() > 5;
    let word = text.chars().any(char::is_alphabetic);
    !long && (!word || text.ends_with(['.', ')', '-', 'ـ']))
}

/// The boxes a line's wide gaps part it into, or none.
fn gap_boxes(line: &TextLine) -> Vec<[f32; 4]> {
    let cells = line_cells(line);
    let first = match line.direction {
        Direction::Ltr => cells.first(),
        Direction::Rtl => cells.last(),
    };
    if cells.len() < 2 || first.is_some_and(|c| marks_an_item(&c.text)) {
        return vec![];
    }
    cells
        .iter()
        .map(|c| [c.x0, line.y, c.x1, line.y + line.height])
        .collect()
}

/// Whether the words of a line run through a cell's.
fn runs_through(line: &TextLine, b: &[f32; 4]) -> bool {
    let middle = line.y + line.height / 2.0;
    let (x0, x1) = (line.x, line.x + line.width);
    (b[1]..=b[3]).contains(&middle) && b[0] < x1 && b[2] > x0
}

/// A line as `cut_at_cells` has it.
fn pieces_of(line: TextLine, boxes: &[CellBox]) -> Vec<TextLine> {
    let over = |(b, _): &&CellBox| runs_through(&line, b);
    let cells: Vec<&CellBox> = boxes.iter().filter(over).collect();
    let row: Vec<[f32; 4]> = match cells.as_slice() {
        _ if line.turned.is_some() || line.spans.len() != line.text.chars().count() => vec![],
        [] | [(_, false)] => gap_boxes(&line),
        cells => cells.iter().map(|(b, _)| *b).collect(),
    };
    cut_at(line, &row)
}

/// A line cut into a piece for each of these cells it has words in, `boxes`
/// being where the cells' text is.
pub(crate) fn cell_pieces(line: TextLine, boxes: &[[f32; 4]]) -> Vec<TextLine> {
    let over = |b: &&[f32; 4]| runs_through(&line, b);
    let row: Vec<[f32; 4]> = boxes.iter().filter(over).copied().collect();
    cut_at(line, &row)
}

/// A line cut into a piece for each of the boxes of its `row`.
fn cut_at(line: TextLine, row: &[[f32; 4]]) -> Vec<TextLine> {
    let known = line.turned.is_none() && line.spans.len() == line.text.chars().count();
    if row.len() < 2 || !known {
        return vec![line];
    }
    // Each letter with the cell it stands in, in the order they are read; one
    // in none stays with the letters before it.
    type Letters = Vec<(char, (f32, f32))>;
    let mut pieces: Vec<(usize, Letters)> = vec![];
    for (c, &span) in line.text.chars().zip(&line.spans) {
        let at = (span.0 + span.1) / 2.0;
        let cell = row.iter().position(|b| (b[0]..=b[2]).contains(&at));
        let last = pieces.last().map(|(cell, _)| *cell);
        let cell = match cell {
            Some(cell) if !c.is_whitespace() => cell,
            _ => last.unwrap_or(0),
        };
        match pieces.iter_mut().find(|(own, _)| *own == cell) {
            Some((_, letters)) => letters.push((c, span)),
            None => pieces.push((cell, vec![(c, span)])),
        }
    }
    let pieces = pieces.into_iter().filter_map(|(_, letters)| {
        let first = letters.iter().position(|(c, _)| !c.is_whitespace())?;
        let last = letters.iter().rposition(|(c, _)| !c.is_whitespace())?;
        let letters = letters.get(first..=last)?;
        let x0 = letters.iter().map(|(_, s)| s.0).fold(f32::MAX, f32::min);
        let x1 = letters.iter().map(|(_, s)| s.1).fold(f32::MIN, f32::max);
        Some(TextLine {
            text: letters.iter().map(|(c, _)| *c).collect(),
            x: x0,
            width: x1 - x0,
            spans: letters.iter().map(|(_, span)| *span).collect(),
            ..line.clone()
        })
    });
    pieces.collect()
}

/// A table found on a page. Its grid runs left to right and top to bottom as
/// drawn; a cell covered by a merged one is `None`.
#[derive(Debug, Clone, PartialEq)]
pub struct FoundTable {
    /// The top of the table, in page space (y down).
    pub top: f32,
    /// Its left edge, in page space.
    pub left: f32,
    /// Its columns' widths, left to right, in points.
    pub widths: Vec<f32>,
    /// Its rows' heights, top to bottom, in points: from rule to rule, or
    /// from one line of text to the next.
    pub heights: Vec<f32>,
    pub grid: Vec<Vec<Option<TableCell>>>,
    /// The direction most of its text reads in: a right-to-left table's
    /// first column is its rightmost.
    pub direction: Direction,
    /// Drawn with rules, rather than found by the alignment of its text.
    pub ruled: bool,
    /// Whether `top`, `left` and the cells' `bounds` are places on the page
    /// as shown; not so for a table read off a page set sideways.
    pub placed: bool,
}

/// What is on a page, top to bottom: tables, and the lines of text around them.
#[derive(Debug, Clone, PartialEq)]
pub enum PageItem {
    Table(FoundTable),
    /// A line of text outside every table, with the cells its wide gaps
    /// part it into (one when it has none).
    Line {
        y: f32,
        text: String,
        direction: Direction,
        cells: Vec<LineCell>,
    },
}

impl PageItem {
    fn top(&self) -> f32 {
        match self {
            PageItem::Table(t) => t.top,
            PageItem::Line { y, .. } => *y,
        }
    }
}

/// One line across (`at` is its y) or down (`at` is its x), from `from` to `to`.
#[derive(Debug, Clone, Copy)]
struct Rule {
    at: f32,
    from: f32,
    to: f32,
}

/// Collinear rules that touch or overlap, made one. Two that stand a hair
/// aside of each other come in the order of where they stand, not of where
/// they begin: each is asked for both its ends.
fn merge_rules(mut rules: Vec<Rule>) -> Vec<Rule> {
    rules.sort_by(|a, b| a.at.total_cmp(&b.at).then(a.from.total_cmp(&b.from)));
    let mut out: Vec<Rule> = Vec::with_capacity(rules.len());
    for r in rules {
        let beside = out
            .iter()
            .rev()
            .take_while(|l| (l.at - r.at).abs() <= SNAP)
            .count();
        let meets = |l: &Rule| r.from <= l.to + SNAP && r.to >= l.from - SNAP;
        let mut met: Option<usize> = None;
        for k in (out.len() - beside..out.len()).rev() {
            if !meets(&out[k]) {
                continue;
            }
            // One that fills the room between two makes them one.
            let of = match met {
                Some(into) => {
                    let other = out.remove(k);
                    met = Some(into - 1);
                    other
                }
                None => {
                    met = Some(k);
                    r
                }
            };
            if let Some(into) = met.and_then(|k| out.get_mut(k)) {
                into.from = into.from.min(of.from);
                into.to = into.to.max(of.to);
            }
        }
        if met.is_none() {
            out.push(r);
        }
    }
    out
}

/// Values closer than `SNAP` made one (their mean), sorted.
fn cluster(mut values: Vec<f32>) -> Vec<f32> {
    values.sort_by(f32::total_cmp);
    let mut out: Vec<(f32, usize)> = Vec::new();
    for v in values {
        match out.last_mut() {
            Some((sum, n)) if v - *sum / *n as f32 <= SNAP => {
                *sum += v;
                *n += 1;
            }
            _ => out.push((v, 1)),
        }
    }
    out.into_iter().map(|(sum, n)| sum / n as f32).collect()
}

fn find(parent: &mut [usize], mut k: usize) -> usize {
    while parent[k] != k {
        parent[k] = parent[parent[k]];
        k = parent[k];
    }
    k
}

fn union(parent: &mut [usize], a: usize, b: usize) {
    let (ra, rb) = (find(parent, a), find(parent, b));
    if ra != rb {
        parent[ra.max(rb)] = ra.min(rb);
    }
}

/// How much of `[a, b]` the rules at `at` cover.
fn coverage(rules: &[Rule], at: f32, a: f32, b: f32) -> f32 {
    let mut spans: Vec<(f32, f32)> = rules
        .iter()
        .filter(|r| (r.at - at).abs() <= SNAP)
        .map(|r| (r.from.max(a), r.to.min(b)))
        .filter(|(x, y)| y > x)
        .collect();
    spans.sort_by(|x, y| x.0.total_cmp(&y.0));
    let (mut covered, mut end) = (0.0f32, a);
    for (x, y) in spans {
        let x = x.max(end);
        if y > x {
            covered += y - x;
            end = y;
        }
    }
    covered / (b - a).max(0.001)
}

/// A ruled grid: its column and row boundaries, and which cells are one.
#[derive(Clone)]
struct Grid {
    xs: Vec<f32>,
    ys: Vec<f32>,
    /// For each cell (row-major), the cell it is part of.
    owner: Vec<usize>,
    /// For each cell that owns others, how many rows and columns it covers.
    spans: std::collections::HashMap<usize, (usize, usize)>,
    /// Drawn with rules down the page only: its top and bottom are where
    /// they end, and its rows are for its text to show.
    open: bool,
    /// Rules under it, as wide as it is, that none of its rules down reach:
    /// a table with a shaded or boxed heading and rows ruled across only.
    below: Vec<f32>,
    /// Its missing borders leave cells that are no rectangles: boxes that
    /// happen to touch, as shading behind words does, more often than a table.
    irregular: bool,
}

impl Grid {
    fn bounds(&self) -> [f32; 4] {
        [
            self.xs[0],
            self.ys[0],
            self.xs[self.xs.len() - 1],
            self.ys[self.ys.len() - 1],
        ]
    }
}

/// For each owning cell: how many cells it has, and its first and last row
/// and column.
fn regions(owner: &[usize], cols: usize) -> std::collections::HashMap<usize, [usize; 5]> {
    let mut out: std::collections::HashMap<usize, [usize; 5]> = Default::default();
    for (k, o) in owner.iter().enumerate() {
        let (r, c) = (k / cols, k % cols);
        let e = out.entry(*o).or_insert([0, r, r, c, c]);
        e[0] += 1;
        e[1] = e[1].min(r);
        e[2] = e[2].max(r);
        e[3] = e[3].min(c);
        e[4] = e[4].max(c);
    }
    out
}

/// The grids that rules across and down draw: groups of rules that meet,
/// with at least two cells between them.
fn grids(drawn: &[Drawn]) -> Vec<Grid> {
    let along = |horizontal: bool| {
        merge_rules(
            drawn
                .iter()
                .filter(|r| r.horizontal == horizontal)
                .map(|r| Rule {
                    at: r.at,
                    from: r.from,
                    to: r.to,
                })
                .collect(),
        )
    };
    let (across, down) = (along(true), along(false));
    let (na, nd) = (across.len(), down.len());
    if nd < 2 || na > 5_000 || nd > 5_000 {
        return Vec::new();
    }
    // Rules that meet belong to the same grid.
    let mut parent: Vec<usize> = (0..na + nd).collect();
    for (i, h) in across.iter().enumerate() {
        for (j, v) in down.iter().enumerate() {
            if v.at >= h.from - SNAP
                && v.at <= h.to + SNAP
                && h.at >= v.from - SNAP
                && h.at <= v.to + SNAP
            {
                union(&mut parent, i, na + j);
            }
        }
    }
    let mut groups: std::collections::BTreeMap<usize, (Vec<Rule>, Vec<Rule>)> = Default::default();
    for k in 0..na + nd {
        let root = find(&mut parent, k);
        let entry = groups.entry(root).or_default();
        if k < na {
            entry.0.push(across[k]);
        } else {
            entry.1.push(down[k - na]);
        }
    }
    let mut out = Vec::new();
    let mut groups: Vec<(Vec<Rule>, Vec<Rule>, bool)> =
        groups.into_values().map(|(h, v)| (h, v, false)).collect();
    let alone = columns_alone(&mut groups);
    groups.extend(alone);
    let below = rows_below(&mut groups);
    for ((mut h, v, open), below) in groups.into_iter().zip(below) {
        close_ends(&mut h, &v);
        if h.len() < 2 || v.len() < 2 {
            continue;
        }
        let ys = cluster(h.iter().map(|r| r.at).collect());
        let xs = cluster(v.iter().map(|r| r.at).collect());
        let (cols, rows) = (xs.len().saturating_sub(1), ys.len().saturating_sub(1));
        // One column is a box or a shaded paragraph (Word shades each line), not a table.
        if cols < 2 || rows == 0 || cols > MAX_GRID.0 || rows > MAX_GRID.1 {
            continue;
        }
        // A missing border between two cells makes them one.
        let mut owner: Vec<usize> = (0..rows * cols).collect();
        for r in 0..rows {
            for c in 0..cols {
                if c + 1 < cols && coverage(&v, xs[c + 1], ys[r], ys[r + 1]) < COVERED {
                    union(&mut owner, r * cols + c, r * cols + c + 1);
                }
                if r + 1 < rows && coverage(&h, ys[r + 1], xs[c], xs[c + 1]) < COVERED {
                    union(&mut owner, r * cols + c, (r + 1) * cols + c);
                }
            }
        }
        for k in 0..owner.len() {
            owner[k] = find(&mut owner, k);
        }
        // A merged cell that is not a rectangle is no merge a sheet can hold:
        // then every cell of the grid stands alone. The cell that owns a
        // region is its first (union keeps the smaller index).
        let mut found = regions(&owner, cols);
        let rectangular = found.iter().all(|(o, [n, r0, r1, c0, c1])| {
            *n == (r1 - r0 + 1) * (c1 - c0 + 1) && *o == r0 * cols + c0
        });
        if !rectangular {
            owner = (0..rows * cols).collect();
            found = regions(&owner, cols);
        }
        // One box with everything in it is a frame, not a table.
        if found.len() < 2 {
            continue;
        }
        let spans = found
            .into_iter()
            .map(|(o, [_, r0, r1, c0, c1])| (o, (r1 - r0 + 1, c1 - c0 + 1)))
            .collect();
        out.push(Grid {
            xs,
            ys,
            owner,
            spans,
            open,
            below,
            irregular: !rectangular,
        });
    }
    out
}

/// Rules down that run on together past the last rule across, as under a
/// shaded heading, reach the table's end there: closes it.
fn close_ends(h: &mut Vec<Rule>, v: &[Rule]) {
    if h.is_empty() || v.len() < 3 {
        return;
    }
    let left = v.iter().map(|r| r.at).fold(f32::MAX, f32::min);
    let right = v.iter().map(|r| r.at).fold(f32::MIN, f32::max);
    let first = h.iter().map(|r| r.at).fold(f32::MAX, f32::min);
    let last = h.iter().map(|r| r.at).fold(f32::MIN, f32::max);
    let top = v.iter().map(|r| r.from).fold(f32::MAX, f32::min);
    let foot = v.iter().map(|r| r.to).fold(f32::MIN, f32::max);
    let mut close = |at: f32, reach: &dyn Fn(&Rule) -> bool| {
        let xs = cluster(v.iter().filter(|r| reach(r)).map(|r| r.at).collect());
        if xs.len() >= 3 {
            h.push(Rule {
                at,
                from: left,
                to: right,
            });
        }
    };
    if top < first - 2.0 * SNAP {
        close(top, &|r| r.from <= top + 2.0 * SNAP);
    }
    if foot > last + 2.0 * SNAP {
        close(foot, &|r| r.to >= foot - 2.0 * SNAP);
    }
}

/// For each group with rules both ways, the rules across under it that stand
/// alone and are as wide as it.
#[allow(clippy::type_complexity)]
fn rows_below(groups: &mut Vec<(Vec<Rule>, Vec<Rule>, bool)>) -> Vec<Vec<f32>> {
    let mut alone: Vec<Rule> = Vec::new();
    groups.retain(|(h, v, _)| {
        if v.is_empty() {
            alone.extend(h);
        }
        !v.is_empty()
    });
    alone.sort_by(|a, b| a.at.total_cmp(&b.at));
    let mut out: Vec<Vec<f32>> = groups
        .iter()
        .map(|(_, v, _)| {
            let left = v.iter().map(|r| r.at).fold(f32::MAX, f32::min);
            let right = v.iter().map(|r| r.at).fold(f32::MIN, f32::max);
            let foot = v.iter().map(|r| r.to).fold(f32::MIN, f32::max);
            let mut below: Vec<f32> = alone
                .iter()
                .filter(|r| r.at > foot + SNAP)
                .filter(|r| {
                    (r.from - left).abs() <= 2.0 * SNAP && (r.to - right).abs() <= 2.0 * SNAP
                })
                .map(|r| r.at)
                .take(MAX_GRID.1)
                .collect();
            below.dedup_by(|b, a| *b - *a <= SNAP);
            below
        })
        .collect();
    // A rule under two tables is the nearest one's.
    let feet: Vec<f32> = groups
        .iter()
        .map(|(_, v, _)| v.iter().map(|r| r.to).fold(f32::MIN, f32::max))
        .collect();
    for (k, below) in out.iter_mut().enumerate() {
        let next = feet
            .iter()
            .copied()
            .filter(|f| *f > feet[k] + SNAP)
            .fold(f32::MAX, f32::min);
        below.retain(|y| *y < next);
    }
    out
}

/// Rules down the page that no rule crosses, side by side between the same
/// heights, as a table ruled between its columns only: closed at their ends.
/// One may be shorter than the rest, or in pieces: where a heading or a total
/// spans columns, the rules between those stop.
#[allow(clippy::type_complexity)]
fn columns_alone(
    groups: &mut Vec<(Vec<Rule>, Vec<Rule>, bool)>,
) -> Vec<(Vec<Rule>, Vec<Rule>, bool)> {
    let mut alone: Vec<Rule> = Vec::new();
    groups.retain(|(h, v, _)| {
        let single = h.is_empty() && v.len() == 1;
        if single {
            alone.extend(v);
        }
        !single
    });
    // The longest first: the others stand between its ends.
    alone.sort_by(|a, b| (b.to - b.from).total_cmp(&(a.to - a.from)));
    let mut sets: Vec<Vec<Rule>> = Vec::new();
    for rule in alone {
        let within = |r: &Rule| rule.from >= r.from - 2.0 * SNAP && rule.to <= r.to + 2.0 * SNAP;
        match sets.iter().position(|v| within(&v[0])) {
            Some(k) => sets[k].push(rule),
            None if sets.len() < MOST_SETS => sets.push(vec![rule]),
            None => {}
        }
    }
    let mut out = Vec::new();
    for mut v in sets {
        let (top, foot) = (v[0].from, v[0].to);
        // A column's edge runs down most of the table.
        let all = v.clone();
        v.retain(|r| coverage(&all, r.at, top, foot) >= COVERED);
        if cluster(v.iter().map(|r| r.at).collect()).len() < 3 {
            continue;
        }
        let left = v.iter().map(|r| r.at).fold(f32::MAX, f32::min);
        let right = v.iter().map(|r| r.at).fold(f32::MIN, f32::max);
        let across = |at: f32| Rule {
            at,
            from: left,
            to: right,
        };
        let mut h = vec![across(top), across(foot)];
        // Where a rule stops short a row begins or ends.
        h.extend(
            v.iter()
                .flat_map(|r| [r.from, r.to])
                .filter(|y| *y > top + 2.0 * SNAP && *y < foot - 2.0 * SNAP)
                .map(across),
        );
        out.push((h, v, true));
    }
    out
}

/// More sets of rules down a page than this are a drawing.
const MOST_SETS: usize = 100;

/// Rules across the page alone, equally long and one under another, as
/// between the rows of a table: from where to where, and their heights.
struct Ladder {
    from: f32,
    to: f32,
    ys: Vec<f32>,
}

fn ladders(drawn: &[Drawn]) -> Vec<Ladder> {
    let across: Vec<Rule> = drawn
        .iter()
        .filter(|r| r.horizontal)
        .map(|r| Rule {
            at: r.at,
            from: r.from,
            to: r.to,
        })
        .collect();
    let mut out: Vec<Ladder> = Vec::new();
    for r in merge_rules(across) {
        let same =
            |l: &Ladder| (l.from - r.from).abs() <= 2.0 * SNAP && (l.to - r.to).abs() <= 2.0 * SNAP;
        match out.iter().position(same) {
            Some(k) => {
                let l = &mut out[k];
                if l.ys.last().is_none_or(|y| r.at - y > SNAP) {
                    l.ys.push(r.at);
                }
            }
            None if out.len() < MOST_SETS => out.push(Ladder {
                from: r.from,
                to: r.to,
                ys: vec![r.at],
            }),
            None => {}
        }
    }
    out.retain(|l| l.ys.len() >= 4);
    out
}

/// The direction most of `texts`' letters read in.
fn direction_of_all<'a>(texts: impl Iterator<Item = &'a str>) -> Direction {
    let (mut rtl, mut ltr) = (0usize, 0usize);
    for text in texts {
        let letters = text.chars().filter(|c| c.is_alphabetic()).count();
        if letters == 0 {
            continue;
        }
        match base_direction(text) {
            Direction::Rtl => rtl += letters,
            Direction::Ltr => ltr += letters,
        }
    }
    if rtl > ltr {
        Direction::Rtl
    } else {
        Direction::Ltr
    }
}

/// What is on a page, in order from its top: the tables its rules draw,
/// then tables whose columns line up without rules, and every other line.
/// Rules that cross words draw no table.
///
/// `lines` is the page's reading and `glyphs` what it was read from
/// (`Document::text_lines`, `Document::glyphs`).
pub fn page_items(
    lines: &[TextLine],
    glyphs: &[PositionedGlyph],
    drawn: &[Drawn],
) -> Vec<PageItem> {
    // A page set sideways is read as it is read: turned level first. Its
    // tables then have no place on the page as shown.
    if let Some(turn) = Turn::of(glyphs, drawn) {
        let glyphs: Vec<PositionedGlyph> = glyphs.iter().map(|g| turn.glyph(g)).collect();
        let drawn: Vec<Drawn> = drawn.iter().map(|r| turn.rule(r)).collect();
        let lines = warraq_text::reconstruct_lines(&glyphs);
        let mut items = level_items(&lines, &glyphs, &drawn);
        let mut tables = 0usize;
        for item in &mut items {
            if let PageItem::Table(table) = item {
                table.placed = false;
                tables += 1;
            }
        }
        // Without one, its lines stay as the page's own reading has them.
        if tables > 0 {
            return items;
        }
    }
    level_items(lines, glyphs, drawn)
}

/// What is on a page: its items, and what they were found by.
pub(crate) struct PageTables {
    pub drawing: warraq_render::Drawing,
    pub items: Vec<PageItem>,
    /// Of each item, whether it is a table of rows of text: neither columns
    /// of running text nor two texts side by side.
    rows: Vec<bool>,
}

impl PageTables {
    fn of(document: &Document, index: usize) -> Result<PageTables, CoreError> {
        let (lines, glyphs) = document.lines_and_glyphs(index)?;
        let drawing = document.drawing(index)?;
        let items = page_items(&lines, &glyphs, &drawing.rules);
        let letters = std::cell::OnceCell::new();
        let in_rows = |item: &PageItem| match item {
            PageItem::Table(table) => {
                let level = || table.is_level(letters.get_or_init(|| prose::Letters::of(&glyphs)));
                table.ruled || (!table.is_prose() && table.has_rows() && level())
            }
            PageItem::Line { .. } => false,
        };
        Ok(PageTables {
            rows: items.iter().map(in_rows).collect(),
            drawing,
            items,
        })
    }

    /// Its tables, each with whether it is one of rows of text.
    pub fn tables(&self) -> impl Iterator<Item = (&FoundTable, bool)> {
        let items = self.items.iter().zip(&self.rows);
        items.filter_map(|(item, in_rows)| match item {
            PageItem::Table(table) => Some((table, *in_rows)),
            PageItem::Line { .. } => None,
        })
    }
}

impl Document {
    /// The tables of the page last asked for.
    pub(crate) fn known_tables(&self, index: usize) -> Option<Rc<PageTables>> {
        let known = self.tables.borrow();
        let (page, found) = known.as_ref()?;
        (*page == index).then(|| found.clone())
    }

    /// The tables of a page. Kept for the page last asked for: the export
    /// asks twice, and so does who corrects one word after another.
    pub(crate) fn page_tables(&self, index: usize) -> Result<Rc<PageTables>, CoreError> {
        if let Some(known) = self.known_tables(index) {
            return Ok(known);
        }
        let found = Rc::new(PageTables::of(self, index)?);
        *self.tables.borrow_mut() = Some((index, found.clone()));
        Ok(found)
    }
}

/// How a page whose text runs sideways or upside down is turned level.
#[derive(Clone, Copy)]
struct Turn {
    /// In quarters, as `PositionedGlyph::angle` counts them.
    quarters: i32,
    width: f32,
    height: f32,
}

impl Turn {
    /// The turn most of a page's text is set at; `None` when it is level.
    fn of(glyphs: &[PositionedGlyph], drawn: &[Drawn]) -> Option<Turn> {
        let mut counts = [0usize; 4];
        let mut all = 0usize;
        for g in glyphs
            .iter()
            .filter(|g| g.size > 0.0 && g.angle.is_finite())
        {
            all += 1;
            let quarters = g.angle / std::f32::consts::FRAC_PI_2;
            if (quarters - quarters.round()).abs() < 0.01 {
                counts[(quarters.round() as i32).rem_euclid(4) as usize] += 1;
            }
        }
        let quarters = (1..4).find(|q| counts[*q] * 10 > all * 9)?;
        let far = |values: &mut dyn Iterator<Item = f32>| {
            values.filter(|v| v.is_finite()).fold(0.0f32, f32::max)
        };
        let ends = |across: bool| {
            drawn
                .iter()
                .map(move |r| if r.horizontal == across { r.to } else { r.at })
        };
        Some(Turn {
            quarters: quarters as i32,
            width: far(&mut glyphs.iter().map(|g| g.x).chain(ends(true))),
            height: far(&mut glyphs.iter().map(|g| g.y).chain(ends(false))),
        })
    }

    fn point(&self, x: f32, y: f32) -> (f32, f32) {
        match self.quarters {
            // Text climbing the page: its left end is at the foot.
            1 => (self.height - y, x),
            2 => (self.width - x, self.height - y),
            _ => (y, self.width - x),
        }
    }

    fn glyph(&self, g: &PositionedGlyph) -> PositionedGlyph {
        let (x, y) = self.point(g.x, g.y);
        let own = self.quarters as f32 * std::f32::consts::FRAC_PI_2;
        let turned = (g.angle - own).rem_euclid(std::f32::consts::TAU);
        PositionedGlyph {
            x,
            y,
            angle: if turned > std::f32::consts::PI {
                turned - std::f32::consts::TAU
            } else {
                turned
            },
            ..g.clone()
        }
    }

    fn rule(&self, r: &Drawn) -> Drawn {
        let (a, b) = if r.horizontal {
            (self.point(r.from, r.at), self.point(r.to, r.at))
        } else {
            (self.point(r.at, r.from), self.point(r.at, r.to))
        };
        let horizontal = r.horizontal == (self.quarters == 2);
        let (at, p, q) = if horizontal {
            (a.1, a.0, b.0)
        } else {
            (a.0, a.1, b.1)
        };
        Drawn {
            horizontal,
            at,
            from: p.min(q),
            to: p.max(q),
        }
    }
}

fn level_items(lines: &[TextLine], glyphs: &[PositionedGlyph], drawn: &[Drawn]) -> Vec<PageItem> {
    // Text a little off level (a crooked scan's) has no places of its own
    // on the page: its lines are taken whole.
    let crooked = lines
        .iter()
        .any(|l| l.turned.as_ref().is_some_and(|t| ink::is_level(t.angle)));
    let stretches = if crooked {
        Vec::new()
    } else {
        ink::stretches(glyphs)
    };
    let mut items: Vec<PageItem> = Vec::new();
    // What is in a table's cells: glyphs, and lines set at a turn.
    let mut taken = vec![false; glyphs.len()];
    let mut turned: Vec<usize> = Vec::new();
    let grids = stripes::joined(grids(drawn), &stretches);
    let tops: Vec<f32> = grids.iter().map(|g| g.ys[0]).collect();
    for grid in grids {
        // Down to the next grid at most.
        let foot = grid.ys[grid.ys.len() - 1];
        let end = tops.iter().copied().filter(|y| *y >= foot);
        let end = end.fold(f32::MAX, f32::min);
        let found = ruled::hung(&grid, &stretches, &taken, end)
            .and_then(|grid| ruled::fitted(grid, &stretches, &taken, lines))
            .or_else(|| ruled::fitted(grid, &stretches, &taken, lines));
        let Some((grid, inside)) = found else {
            continue;
        };
        items.push(PageItem::Table(ruled::fill(&grid, &inside, glyphs, lines)));
        for k in inside.pieces.iter().flat_map(|p| p.stretch.glyphs()) {
            taken[k] = true;
        }
        turned.extend(inside.turned.iter().map(|t| t.0));
    }
    let free: Vec<&ink::Stretch> = stretches
        .iter()
        .filter(|s| !s.marks.iter().any(|m| taken[m.index]))
        .collect();
    let outside = ruled::outside(lines, glyphs, &taken, &turned);
    items.extend(columns::items(outside, &free, glyphs, &ladders(drawn)));
    items.sort_by(|a, b| a.top().total_cmp(&b.top()));
    items
}

#[cfg(test)]
mod drawn;

#[cfg(test)]
mod tests {
    use super::*;

    /// `page_items` for lines made here, each char its own glyph.
    fn page_items(lines: &[TextLine], drawn: &[Drawn]) -> Vec<PageItem> {
        let glyphs: Vec<PositionedGlyph> = lines
            .iter()
            .flat_map(|l| {
                l.text
                    .chars()
                    .zip(&l.spans)
                    .map(|(c, (x0, x1))| PositionedGlyph {
                        x: *x0,
                        y: l.y + l.height / 1.2,
                        angle: 0.0,
                        size: l.height / 1.2,
                        advance: x1 - x0,
                        text: Some(c.to_string()),
                        gid: 0,
                        font: 0,
                        typed: false,
                        told: None,
                    })
            })
            .collect();
        super::page_items(lines, &glyphs, drawn)
    }

    /// A left-to-right line of `text`, each char 5 points wide, with `gaps`
    /// extra points before the chars at those positions.
    fn line(text: &str, direction: Direction, gaps: &[(usize, f32)]) -> TextLine {
        let mut x = 100.0;
        let mut spans = Vec::new();
        for k in 0..text.chars().count() {
            if let Some((_, g)) = gaps.iter().find(|(at, _)| *at == k) {
                x += g;
            }
            spans.push((x, x + 5.0));
            x += 5.0;
        }
        TextLine {
            text: text.into(),
            x: 100.0,
            y: 50.0,
            width: x - 100.0,
            height: 12.0,
            direction,
            spans,
            turned: None,
        }
    }

    fn texts(cells: &[LineCell]) -> Vec<&str> {
        cells.iter().map(|c| c.text.as_str()).collect()
    }

    #[test]
    fn a_row_read_as_one_line_is_cut_at_its_cells() {
        // "Desk 450 new" with narrow gaps, and a table whose cells hold its words.
        let l = line("Desk 450 new", Direction::Ltr, &[]);
        let cell = |x0: f32, x1: f32| {
            Some(TableCell {
                text: String::new(),
                rows: 1,
                columns: 1,
                bounds: Some([x0, 50.0, x1, 62.0]),
            })
        };
        let mut table = FoundTable {
            top: 48.0,
            left: 98.0,
            widths: vec![24.0, 20.0, 20.0],
            heights: vec![16.0],
            grid: vec![vec![
                cell(100.0, 120.0),
                cell(125.0, 140.0),
                cell(145.0, 160.0),
            ]],
            direction: Direction::Ltr,
            ruled: true,
            placed: true,
        };
        let cut = |table: &FoundTable, l: &TextLine| -> Vec<(String, f32, f32)> {
            let pieces = cut_at_cells(vec![l.clone()], &[table]);
            let said = pieces.into_iter().map(|p| {
                assert_eq!(p.spans.len(), p.text.chars().count());
                (p.text, p.x, p.width)
            });
            said.collect()
        };
        let pieces = [
            ("Desk", 100.0, 20.0),
            ("450", 125.0, 15.0),
            ("new", 145.0, 15.0),
        ];
        assert_eq!(
            cut(&table, &l),
            pieces.map(|(text, x, width)| (text.to_string(), x, width))
        );
        // Another line of the page, a line of unknown letters, a table with no place.
        let mut far = l.clone();
        far.y = 90.0;
        assert_eq!(cut(&table, &far).len(), 1);
        let mut unknown = l.clone();
        unknown.spans.clear();
        assert_eq!(cut_at_cells(vec![unknown], &[&table]).len(), 1);
        table.placed = false;
        assert_eq!(cut(&table, &l).len(), 1);
    }

    #[test]
    fn a_form_line_is_cut_at_its_blanks_and_a_list_line_is_not() {
        let pieces = |l: TextLine| -> Vec<(String, f32)> {
            let cut = cut_at_cells(vec![l], &[]);
            cut.into_iter().map(|p| (p.text, p.x)).collect()
        };
        // "Date: ____ Place: ____", the blanks drawn, not typed: as one text
        // "Place:" was set right after "Date:", on top of the first blank.
        assert_eq!(
            pieces(line("Date: Place: x", Direction::Ltr, &[(6, 49.0)])),
            [
                ("Date:".to_string(), 100.0),
                ("Place: x".to_string(), 179.0)
            ]
        );
        // A number or a sign with its item is one text, however far apart.
        for item in [
            "12. First item",
            "12 First",
            "a) First item",
            "• First item",
        ] {
            let at = item.find(' ').unwrap();
            let at = item[..at].chars().count() + 1;
            assert_eq!(pieces(line(item, Direction::Ltr, &[(at, 40.0)])).len(), 1);
        }
        // Words with nothing between them but spaces.
        assert_eq!(pieces(line("one two", Direction::Ltr, &[])).len(), 1);
    }

    #[test]
    fn two_form_lines_that_line_up_in_nothing_are_no_table() {
        // "Employee name: ____ ID:" over "Date: ____ Place:": one came out
        // as two cells and the other as one, its blank closed up.
        let upper = line("Employee name: ID:", Direction::Ltr, &[(15, 80.0)]);
        let mut lower = line("Date: Place:", Direction::Ltr, &[(6, 30.0)]);
        lower.y = 74.0;
        let items = page_items(&[upper, lower], &[]);
        assert!(
            items
                .iter()
                .all(|item| matches!(item, PageItem::Line { .. })),
            "{items:?}"
        );
    }

    #[test]
    fn wide_gaps_part_cells_and_word_spaces_do_not() {
        // "Paper A4" | "12" | "3.50": word spaces are one char wide.
        let l = line("Paper A4 12 3.50", Direction::Ltr, &[(9, 40.0), (12, 40.0)]);
        assert_eq!(texts(&line_cells(&l)), ["Paper A4", "12", "3.50"]);
    }

    #[test]
    fn a_justified_line_with_wide_spaces_stays_one_cell() {
        // Every space stretched to 14 points: none is much wider than the rest.
        let gaps: Vec<(usize, f32)> = [3, 7, 11].iter().map(|k| (*k, 9.0)).collect();
        let l = line("one two six ten", Direction::Ltr, &gaps);
        assert_eq!(line_cells(&l).len(), 1);
    }

    #[test]
    fn an_arabic_row_keeps_each_cell_in_reading_order() {
        // Logically "الوصف" then "12", drawn right to left: the word at the
        // right (x 200–225, its first letter rightmost), the number far to
        // the left (x 100–110). Spans are per logical char.
        let text = "الوصف 12";
        let mut spans: Vec<(f32, f32)> = (0..5)
            .map(|k| (220.0 - k as f32 * 5.0, 225.0 - k as f32 * 5.0))
            .collect();
        spans.push((180.0, 200.0));
        spans.push((100.0, 105.0));
        spans.push((105.0, 110.0));
        let l = TextLine {
            text: text.into(),
            x: 100.0,
            y: 0.0,
            width: 125.0,
            height: 12.0,
            direction: Direction::Rtl,
            spans,
            turned: None,
        };
        let cells = line_cells(&l);
        assert_eq!(texts(&cells), ["12", "الوصف"]);
        assert_eq!(cells[1].direction, Direction::Rtl);
        assert_eq!(
            cells[0].direction,
            Direction::Rtl,
            "a number takes its line's direction"
        );
    }

    #[test]
    fn a_line_whose_places_are_unknown_is_one_cell() {
        let mut l = line("a b", Direction::Ltr, &[]);
        l.spans.clear();
        assert_eq!(texts(&line_cells(&l)), ["a b"]);
    }

    fn rule(x0: f32, y0: f32, x1: f32, y1: f32) -> Drawn {
        let horizontal = y0 == y1;
        let (at, from, to) = if horizontal {
            (y0, x0, x1)
        } else {
            (x0, y0, y1)
        };
        Drawn {
            horizontal,
            at,
            from: from.min(to),
            to: from.max(to),
        }
    }

    /// The rules of a grid with columns at `xs` and rows at `ys`, every border drawn.
    fn grid_rules(xs: &[f32], ys: &[f32]) -> Vec<Drawn> {
        let mut out = Vec::new();
        for y in ys {
            out.push(rule(xs[0], *y, xs[xs.len() - 1], *y));
        }
        for x in xs {
            out.push(rule(*x, ys[0], *x, ys[ys.len() - 1]));
        }
        out
    }

    /// A line of `text` at `y`, its chars laid left to right from `x`, 5 points each.
    fn placed(text: &str, x: f32, y: f32) -> TextLine {
        let spans: Vec<(f32, f32)> = (0..text.chars().count())
            .map(|k| (x + 5.0 * k as f32, x + 5.0 * (k + 1) as f32))
            .collect();
        TextLine {
            text: text.into(),
            x,
            y,
            width: 5.0 * spans.len() as f32,
            height: 10.0,
            direction: Direction::Ltr,
            spans,
            turned: None,
        }
    }

    fn cell_texts(t: &FoundTable) -> Vec<Vec<Option<String>>> {
        t.grid
            .iter()
            .map(|row| {
                row.iter()
                    .map(|c| c.as_ref().map(|c| c.text.clone()))
                    .collect()
            })
            .collect()
    }

    #[test]
    fn rules_in_one_line_are_one_where_they_meet_and_only_there() {
        let merged = |rules: &[(f32, f32, f32)]| -> Vec<(f32, f32)> {
            let rules = rules.iter().map(|(at, from, to)| Rule {
                at: *at,
                from: *from,
                to: *to,
            });
            let rules = merge_rules(rules.collect());
            rules.iter().map(|r| (r.from, r.to)).collect()
        };
        // The third stands a hair aside and meets the first alone.
        let sides = [(5.0, 0.0, 15.0), (5.0, 90.0, 105.0), (5.1, 0.5, 70.0)];
        assert_eq!(merged(&sides), [(0.0, 70.0), (90.0, 105.0)]);
        // Here it fills the room between them.
        let filled = [(5.0, 0.0, 15.0), (5.0, 90.0, 105.0), (5.1, 14.0, 91.0)];
        assert_eq!(merged(&filled), [(0.0, 105.0)]);
        let aside = [(5.0, 0.0, 15.0), (9.0, 0.0, 15.0)];
        assert_eq!(merged(&aside), [(0.0, 15.0), (0.0, 15.0)]);
    }

    #[test]
    fn a_ruled_grid_is_a_table_with_its_text_in_its_cells() {
        let rules = grid_rules(&[100.0, 200.0, 300.0], &[100.0, 120.0, 140.0]);
        let lines = vec![
            placed("Title above", 100.0, 60.0),
            placed("Item", 110.0, 105.0),
            placed("Qty", 210.0, 105.0),
            placed("Paper", 110.0, 125.0),
            placed("12", 210.0, 125.0),
        ];
        let items = page_items(&lines, &rules);
        assert_eq!(items.len(), 2, "{items:?}");
        assert!(matches!(&items[0], PageItem::Line { text, .. } if text == "Title above"));
        let PageItem::Table(t) = &items[1] else {
            panic!("{items:?}")
        };
        assert!(t.ruled);
        assert_eq!(t.widths, vec![100.0, 100.0]);
        assert_eq!(
            cell_texts(t),
            vec![
                vec![Some("Item".into()), Some("Qty".into())],
                vec![Some("Paper".into()), Some("12".into())],
            ]
        );
    }

    #[test]
    fn a_table_knows_where_it_is_and_where_its_cells_text_is() {
        let rules = grid_rules(&[100.0, 200.0, 300.0], &[100.0, 120.0, 150.0]);
        let lines = vec![
            placed("Item", 110.0, 105.0),
            placed("Qty", 210.0, 105.0),
            placed("Paper", 110.0, 130.0),
            placed("12", 210.0, 130.0),
        ];
        let PageItem::Table(t) = &page_items(&lines, &rules)[0] else {
            panic!()
        };
        assert_eq!((t.left, t.top), (100.0, 100.0));
        assert_eq!(t.heights, vec![20.0, 30.0]);
        assert_eq!(
            t.grid[1][0].as_ref().unwrap().bounds,
            Some([110.0, 130.0, 135.0, 140.0])
        );
    }

    #[test]
    fn lines_boxed_one_by_one_are_no_table() {
        // A question and its answer, each in a box of its own: one text to a row.
        let mut rules = grid_rules(&[100.0, 150.0, 300.0], &[100.0, 120.0, 140.0]);
        rules.retain(|r| r.horizontal || r.at != 150.0);
        rules.push(rule(150.0, 120.0, 150.0, 140.0));
        let lines = vec![
            placed("Your project", 100.0, 105.0),
            placed("Answer", 160.0, 125.0),
        ];
        let items = page_items(&lines, &rules);
        assert!(
            items
                .iter()
                .all(|item| matches!(item, PageItem::Line { .. })),
            "{items:?}"
        );
    }

    #[test]
    fn boxes_smaller_than_the_text_beside_them_are_no_table() {
        // Two tick boxes, 4 points wide, each with a letter twice its width over it.
        let rules = grid_rules(&[100.0, 104.0, 108.0], &[100.0, 112.0, 124.0]);
        let letter = |text: &str, x: f32, y: f32| TextLine {
            spans: vec![(x, x + 10.0)],
            width: 10.0,
            ..placed(text, x, y)
        };
        let lines = vec![letter("Y", 97.0, 101.0), letter("N", 101.0, 113.0)];
        let items = page_items(&lines, &rules);
        assert!(
            items
                .iter()
                .all(|item| matches!(item, PageItem::Line { .. })),
            "{items:?}"
        );
    }

    #[test]
    fn rules_that_cut_through_words_are_no_table() {
        // A form's boxes drawn across a sentence: "Name" and "here" are cut in two.
        let rules = grid_rules(&[100.0, 112.0, 300.0], &[100.0, 120.0, 140.0]);
        let lines = vec![
            placed("Name of the applicant", 100.0, 105.0),
            placed("Write it here", 100.0, 125.0),
        ];
        let items = page_items(&lines, &rules);
        assert!(
            items
                .iter()
                .all(|item| matches!(item, PageItem::Line { .. })),
            "{items:?}"
        );
    }

    #[test]
    fn a_missing_border_merges_two_cells() {
        // A header across both columns: no rule between them in the first row.
        let mut rules = grid_rules(&[100.0, 300.0], &[100.0, 120.0, 140.0]);
        rules.push(rule(200.0, 120.0, 200.0, 140.0));
        let lines = vec![
            placed("Both", 150.0, 105.0),
            placed("a", 110.0, 125.0),
            placed("b", 210.0, 125.0),
        ];
        let PageItem::Table(t) = &page_items(&lines, &rules)[0] else {
            panic!()
        };
        let first = t.grid[0][0].as_ref().unwrap();
        assert_eq!(
            (first.rows, first.columns, first.text.as_str()),
            (1, 2, "Both")
        );
        assert!(t.grid[0][1].is_none());
        assert_eq!(t.grid[1][1].as_ref().unwrap().text, "b");
    }

    #[test]
    fn a_box_around_text_or_shaded_lines_are_not_a_table() {
        let rules = grid_rules(&[100.0, 300.0], &[100.0, 140.0]);
        let items = page_items(&[placed("Note", 110.0, 110.0)], &rules);
        assert!(matches!(&items[..], [PageItem::Line { .. }]), "{items:?}");
        // Word shades a paragraph line by line: one column, many rows.
        let rules = grid_rules(&[100.0, 300.0], &[100.0, 112.0, 124.0, 136.0]);
        let lines = [
            placed("one", 110.0, 101.0),
            placed("two", 110.0, 113.0),
            placed("three", 110.0, 125.0),
        ];
        let items = page_items(&lines, &rules);
        assert!(
            items.iter().all(|i| matches!(i, PageItem::Line { .. })),
            "{items:?}"
        );
        // A frame of several boxes with text in only one of them.
        let rules = grid_rules(&[100.0, 110.0, 290.0, 300.0], &[100.0, 110.0, 130.0, 140.0]);
        let items = page_items(&[placed("Heading", 150.0, 115.0)], &rules);
        assert!(matches!(&items[..], [PageItem::Line { .. }]), "{items:?}");
    }

    #[test]
    fn columns_that_line_up_without_rules_are_a_table() {
        let row = |a: &str, b: &str, c: &str, y: f32| {
            let mut l = placed(&format!("{a} {b} {c}"), 100.0, y);
            // Wide gaps before the second and third columns.
            let n1 = a.chars().count();
            let n2 = n1 + 1 + b.chars().count();
            for (k, s) in l.spans.iter_mut().enumerate() {
                let shift = if k > n2 {
                    160.0
                } else if k > n1 {
                    80.0
                } else {
                    0.0
                };
                s.0 += shift;
                s.1 += shift;
            }
            l
        };
        let lines = vec![
            placed("Invoice", 100.0, 40.0),
            row("Item", "Qty", "Price", 100.0),
            row("Paper", "12", "3.50", 115.0),
            row("Ink", "1", "20.00", 130.0),
        ];
        let items = page_items(&lines, &[]);
        let PageItem::Table(t) = &items[1] else {
            panic!("{items:?}")
        };
        assert!(!t.ruled);
        assert_eq!(t.grid.len(), 3);
        assert_eq!(t.grid[2][2].as_ref().unwrap().text, "20.00");
        assert_eq!(t.grid[0][1].as_ref().unwrap().text, "Qty");
    }

    #[test]
    fn an_arabic_table_says_it_reads_right_to_left() {
        let rules = grid_rules(&[100.0, 200.0, 300.0], &[100.0, 120.0]);
        let lines = vec![
            placed("الكمية", 110.0, 105.0),
            placed("الصنف", 210.0, 105.0),
        ];
        let PageItem::Table(t) = &page_items(&lines, &rules)[0] else {
            panic!()
        };
        assert_eq!(t.direction, Direction::Rtl);
    }
}
