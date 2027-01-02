//! Tables drawn with rules: which text stands in which cell of a grid, and
//! whether the grid is a table at all.
//!
//! The rules say where the columns are; the text only says whether they are
//! a table's rules. A text wider than its cell runs over the rule beside it
//! (a sheet lets it, when the next cell is empty) and stays its own cell's.
use warraq_text::{PositionedGlyph, TextLine};

use super::ink::{self, Stretch};
use super::wraps::{broken_number, ends_in_hyphen, mended, starts_by_spacing};
use super::{direction_of_all, find, grow, regions, union, FoundTable, Grid, TableCell};

/// Text set this near a rule, in points, is set against it.
const PADDING: f32 = 7.0;
/// Parts of one drawn row this far apart, in ems, are cells of their own.
const APART: f32 = 0.5;

/// A stretch of text, or a part of one, in a cell.
pub(super) struct Piece {
    pub stretch: Stretch,
    /// The cell, by the one that owns it.
    pub cell: usize,
    /// Whether a rule runs through it.
    cut: bool,
    /// Whether one does, and it is set against no edge of its cell.
    adrift: bool,
}

/// What stands inside a grid.
#[derive(Default)]
pub(super) struct Inside {
    pub pieces: Vec<Piece>,
    /// Lines set at a turn (a heading climbing its cell), each whole in the
    /// cell its middle is in: the line's place in the page's lines, the cell.
    pub turned: Vec<(usize, usize)>,
}

/// Where `v` falls between `edges`: the index of the band, if inside.
pub(super) fn band(edges: &[f32], v: f32) -> Option<usize> {
    if edges.len() < 2 || v < edges[0] || v > edges[edges.len() - 1] {
        return None;
    }
    Some(
        edges
            .windows(2)
            .position(|w| v >= w[0] && v <= w[1])
            .unwrap_or(0),
    )
}

impl Grid {
    fn columns(&self) -> usize {
        self.xs.len() - 1
    }

    fn rows(&self) -> usize {
        self.ys.len() - 1
    }

    /// The cells along row `r`: each one's owner, and its left and right edges.
    fn along(&self, r: usize) -> Vec<(usize, f32, f32)> {
        let cols = self.columns();
        let mut out: Vec<(usize, f32, f32)> = Vec::new();
        for c in 0..cols {
            let owner = self.owner[r * cols + c];
            match out.last_mut() {
                Some(last) if last.0 == owner => last.2 = self.xs[c + 1],
                _ => out.push((owner, self.xs[c], self.xs[c + 1])),
            }
        }
        out
    }

    /// Its cells' sizes again, after its owners changed.
    fn measure(&mut self) {
        self.spans = regions(&self.owner, self.columns())
            .into_iter()
            .map(|(o, [_, r0, r1, c0, c1])| (o, (r1 - r0 + 1, c1 - c0 + 1)))
            .collect();
    }

    /// Row `r` cut across at each of `at` (inside it, going down).
    fn cut_row(&mut self, r: usize, at: &[f32]) {
        let (cols, rows, more) = (self.columns(), self.rows(), at.len());
        // Row `k` of the old grid begins at this row of the new one.
        let moved = |k: usize| if k > r { k + more } else { k };
        let mut parent: Vec<usize> = (0..(rows + more) * cols).collect();
        for (k, o) in self.owner.iter().enumerate() {
            let (o, row, col) = (*o, k / cols, k % cols);
            if row != r {
                union(
                    &mut parent,
                    moved(row) * cols + col,
                    moved(o / cols) * cols + o % cols,
                );
            } else {
                for part in r..=r + more {
                    union(&mut parent, part * cols + col, part * cols + o % cols);
                }
            }
        }
        self.owner = (0..parent.len()).map(|k| find(&mut parent, k)).collect();
        self.ys.splice(r + 1..r + 1, at.iter().copied());
        self.measure();
    }
}

/// The parts of `stretch` that the rules at `edges` pass between.
pub(super) fn parted(stretch: &Stretch, edges: impl Iterator<Item = f32>) -> Vec<Stretch> {
    let mut parts = vec![stretch.clone()];
    for x in edges {
        let Some(last) = parts.pop() else { break };
        if x > last.x0 && x < last.x1 && !last.cut_at(x) {
            parts.extend(last.split_at(x));
        } else {
            parts.push(last);
        }
    }
    parts
}

/// The cell among `cells` whose column's texts begin or end where `part` does.
fn aligned(
    grid: &Grid,
    part: &Stretch,
    cells: &[(usize, f32, f32)],
    edges: &Edges,
) -> Option<usize> {
    let cols = grid.columns();
    let of = |ends: bool| {
        cells
            .iter()
            .filter(|(_, left, right)| part.x1 > *left && part.x0 < *right)
            .find(|(cell, _, _)| {
                let first = cell % cols;
                let last = first + grid.spans.get(cell).map_or(1, |s| s.1) - 1;
                if ends {
                    ink::on_edge(&edges.ends[last..=last], part.x1)
                } else {
                    ink::on_edge(&edges.starts[first..=first], part.x0)
                }
            })
            .map(|c| c.0)
    };
    // A text starts at the edge it is set against.
    of(part.rtl()).or_else(|| of(!part.rtl()))
}

/// The cell a text that a rule runs through belongs to: the one it is set
/// against the edge of, else the one its middle is in.
fn home(part: &Stretch, cells: &[(usize, f32, f32)]) -> Option<usize> {
    let mut best: Option<(f32, usize)> = None;
    for (cell, left, right) in cells {
        if part.x1 <= *left || part.x0 >= *right {
            continue;
        }
        // Against both a left edge and a right one, its direction tells: a
        // text starts at the edge it is set against and runs over the other.
        let start = (part.x0 - left).abs() + if part.rtl() { 2.0 } else { 0.0 };
        let end = (part.x1 - right).abs() + if part.rtl() { 0.0 } else { 2.0 };
        let centred = 2.0 * (part.middle() - (left + right) / 2.0).abs();
        for d in [start, end, centred] {
            if d <= PADDING && best.is_none_or(|(b, _)| d < b) {
                best = Some((d, *cell));
            }
        }
    }
    best.map(|(_, cell)| cell).or_else(|| {
        let middle = part.middle();
        cells
            .iter()
            .find(|(_, left, right)| middle >= *left && middle <= *right)
            .map(|(cell, _, _)| *cell)
    })
}

/// Whether `part` is set against an edge of `cell`, or centred in it.
fn set_against(part: &Stretch, cell: usize, cells: &[(usize, f32, f32)]) -> bool {
    cells
        .iter()
        .filter(|c| c.0 == cell)
        .any(|(_, left, right)| {
            (part.x0 - left).abs() <= PADDING
                || (part.x1 - right).abs() <= PADDING
                || (part.middle() - (left + right) / 2.0).abs() <= 1.5
        })
}

/// `placed`, a text that runs into the next column's parted from it.
fn placed(grid: &Grid, stretches: &[&Stretch], lines: &[TextLine]) -> Inside {
    let first = placed_as_drawn(grid, stretches, lines, None);
    if !first.pieces.iter().any(|p| p.cut) {
        return first;
    }
    let cols = grid.columns();
    let (mut starts, mut ends): (Vec<Vec<f32>>, Vec<Vec<f32>>) =
        (vec![Vec::new(); cols], vec![Vec::new(); cols]);
    for p in &first.pieces {
        let first = p.cell % cols;
        let last = first + grid.spans.get(&p.cell).map_or(1, |s| s.1) - 1;
        if !p.cut {
            starts[first].push(p.stretch.x0);
            ends[last].push(p.stretch.x1);
            continue;
        }
        // One that runs over is set against one edge, whichever it is.
        for k in 0..cols {
            if (p.stretch.x0 - grid.xs[k]).abs() <= PADDING {
                starts[k].push(p.stretch.x0);
            }
            if (p.stretch.x1 - grid.xs[k + 1]).abs() <= PADDING {
                ends[k].push(p.stretch.x1);
            }
        }
    }
    // Where every row's texts touch, the seams between them line up.
    for p in first.pieces.iter().filter(|p| p.cut) {
        for (k, x) in grid.xs.iter().enumerate() {
            if !p.stretch.cut_at(*x) {
                continue;
            }
            for (end, start) in p.stretch.seams_near(*x, PADDING) {
                if k > 0 {
                    ends[k - 1].push(end);
                }
                if k < cols {
                    starts[k].push(start);
                }
            }
        }
    }
    let shared = |of: Vec<Vec<f32>>| -> Vec<f32> {
        // A column no text shows an edge of has none.
        of.into_iter()
            .map(|at| ink::shared_edge(at).unwrap_or(f32::NAN))
            .collect()
    };
    let edges = Edges {
        starts: shared(starts),
        ends: shared(ends),
    };
    let parts: Vec<Stretch> = stretches
        .iter()
        .flat_map(|s| {
            if grid.xs.iter().any(|x| s.cut_at(*x)) {
                (*s).clone()
                    .split_at_columns(&edges.starts, &edges.ends, true)
            } else {
                vec![(*s).clone()]
            }
        })
        .collect();
    let parts: Vec<&Stretch> = parts.iter().collect();
    placed_as_drawn(grid, &parts, lines, Some(&edges))
}

/// Where each column's texts begin and end, when most of them share it.
struct Edges {
    starts: Vec<f32>,
    ends: Vec<f32>,
}

/// Where the page's text falls in `grid`.
fn placed_as_drawn(
    grid: &Grid,
    stretches: &[&Stretch],
    lines: &[TextLine],
    edges: Option<&Edges>,
) -> Inside {
    let mut inside = Inside::default();
    let (left, right) = (grid.xs[0], grid.xs[grid.columns()]);
    let along: Vec<Vec<(usize, f32, f32)>> = (0..grid.rows()).map(|r| grid.along(r)).collect();
    for stretch in stretches {
        let Some(r) = band(&grid.ys, stretch.height()) else {
            continue;
        };
        if stretch.x1 <= left || stretch.x0 >= right {
            continue;
        }
        let cells = &along[r];
        let sides = || cells.iter().map(|c| c.1).chain([right]);
        for part in parted(stretch, sides()) {
            let cut = sides().any(|x| part.cut_at(x));
            let cell = if cut {
                edges
                    .and_then(|e| aligned(grid, &part, cells, e))
                    .or_else(|| home(&part, cells))
            } else {
                let middle = part.middle();
                cells
                    .iter()
                    .find(|(_, l, r)| middle >= *l && middle <= *r)
                    .map(|c| c.0)
            };
            if let Some(cell) = cell {
                let adrift = cut && !set_against(&part, cell, cells);
                inside.pieces.push(Piece {
                    stretch: part,
                    cell,
                    cut,
                    adrift,
                });
            }
        }
    }
    for (k, line) in lines.iter().enumerate() {
        if line.turned.is_none() {
            continue;
        }
        let place = band(&grid.xs, line.x + line.width / 2.0)
            .zip(band(&grid.ys, line.y + line.height / 2.0));
        if let Some((c, r)) = place {
            inside.turned.push((k, grid.owner[r * grid.columns() + c]));
        }
    }
    inside
}

/// Cells of one row that a missing border would make one, but whose texts
/// stand apart in the grid's columns, are cells of their own: a table ruled
/// across only, whose shaded heading alone shows its columns.
fn unmerge(grid: &mut Grid, stretches: &[&Stretch]) {
    let cols = grid.columns();
    let mut apart: Vec<usize> = Vec::new();
    let mut parts: std::collections::HashMap<usize, Vec<Stretch>> = Default::default();
    for stretch in stretches {
        let Some(r) = band(&grid.ys, stretch.height()) else {
            continue;
        };
        for part in parted(stretch, grid.xs.iter().copied()) {
            if let Some(c) = band(&grid.xs, part.middle()) {
                parts
                    .entry(grid.owner[r * cols + c])
                    .or_default()
                    .push(part);
            }
        }
    }
    for (owner, mut own) in parts {
        let Some((1, columns)) = grid.spans.get(&owner).copied() else {
            continue;
        };
        if columns < 2 || own.len() < 2 {
            continue;
        }
        let first = owner % cols;
        let inner = &grid.xs[first + 1..first + columns];
        // One text in many may run over into the next column.
        let cut = own.iter().filter(|p| inner.iter().any(|x| p.cut_at(*x)));
        if cut.count() * 10 > own.len() {
            continue;
        }
        // Line by line, and along each from the left.
        own.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
        for line in own.chunk_by_mut(|a, b| b.baseline - a.baseline <= 0.2 * a.size) {
            line.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        }
        let shown = own.windows(2).any(|w| {
            (w[0].baseline - w[1].baseline).abs() <= 0.4 * w[0].size
                && w[1].x0 - w[0].x1 >= APART * w[0].size
                && band(&grid.xs, w[0].middle()) != band(&grid.xs, w[1].middle())
        });
        if shown {
            apart.push(owner);
        }
    }
    if apart.is_empty() {
        return;
    }
    for owner in apart {
        let (_, columns) = grid.spans.get(&owner).copied().unwrap_or((1, 1));
        for (k, own) in grid.owner.iter_mut().enumerate().skip(owner).take(columns) {
            *own = k;
        }
    }
    grid.measure();
}

/// Rows drawn without rules between them — only the columns are ruled, or
/// only the heading is parted from the rest — cut apart where each begins.
/// A row of a column of figures begins a row; text that merely wraps in its
/// cell has no such column.
fn part_rows(grid: &mut Grid, stretches: &[&Stretch]) -> bool {
    let mut parted_any = false;
    let mut r = 0;
    // Rows added are not looked at again.
    let mut left = grid.rows();
    while left > 0 {
        left -= 1;
        let mut at = row_starts(grid, r, stretches);
        if at.is_empty() {
            at = even_rows(grid, r, stretches);
        }
        if !at.is_empty() && grid.rows() + at.len() <= super::MAX_GRID.1 {
            grid.cut_row(r, &at);
            r += at.len();
            parted_any = true;
        }
        r += 1;
    }
    parted_any
}

fn row_starts(grid: &Grid, r: usize, stretches: &[&Stretch]) -> Vec<f32> {
    let cols = grid.columns();
    // Every cell of the row is one row high.
    let single = (0..cols).all(|c| {
        let owner = grid.owner[r * cols + c];
        owner / cols == r && grid.spans.get(&owner).is_none_or(|s| s.0 == 1)
    });
    if !single {
        return Vec::new();
    }
    let mut own: Vec<Stretch> = stretches
        .iter()
        .filter(|s| band(&grid.ys, s.height()) == Some(r))
        .filter(|s| s.x1 > grid.xs[0] && s.x0 < grid.xs[cols])
        .flat_map(|s| parted(s, grid.xs.iter().copied()))
        .collect();
    own.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
    // Its lines: baseline, size, and for each column what it holds there —
    // how many characters, and whether a digit is among them.
    type Held = Vec<Option<(usize, bool)>>;
    let mut rows: Vec<(f32, f32, Held)> = Vec::new();
    for s in own {
        let Some(c) = band(&grid.xs, s.middle()) else {
            continue;
        };
        let new = rows
            .last()
            .is_none_or(|(y, size, _)| s.baseline - y > 0.5 * size.max(s.size));
        if new {
            rows.push((s.baseline, s.size, vec![None; cols]));
        }
        if let Some((_, _, cells)) = rows.last_mut() {
            let cell = cells[c].get_or_insert((0, false));
            cell.0 += s.marks.iter().filter(|m| !m.space).count();
            cell.1 |= s.digits;
        }
    }
    if rows.len() < 3 {
        return Vec::new();
    }
    let part = |begins: &[usize]| -> Vec<f32> {
        begins
            .iter()
            .skip(1)
            .filter_map(|k| {
                let (above, below) = (&rows[k - 1], &rows[*k]);
                let at = (above.0 + 0.2 * above.1 + below.0 - 0.8 * below.1) / 2.0;
                (at > grid.ys[r] && at < grid.ys[r + 1]).then_some(at)
            })
            .collect()
    };
    let steps: Vec<f32> = rows
        .windows(2)
        .map(|w| (w[1].0 - w[0].0) / w[0].1.max(w[1].1).max(0.1))
        .collect();
    let texts: Vec<Vec<bool>> = rows
        .iter()
        .map(|r| r.2.iter().map(Option::is_some).collect())
        .collect();
    if let Some(begins) = starts_by_spacing(&steps, &texts) {
        return part(&begins);
    }
    let figures = |c: usize| {
        let filled: Vec<(usize, bool)> = rows.iter().filter_map(|(_, _, cells)| cells[c]).collect();
        let with = filled
            .iter()
            .filter(|(n, digit)| *digit && *n <= 20)
            .count();
        // All but a heading over it. The end of a number broken in its cell,
        // on a line of few texts, begins no row.
        let held = |(_, _, cells): &(f32, f32, Held)| cells.iter().flatten().count();
        let most = rows.iter().map(held).max().unwrap_or(0);
        let ends = rows.windows(2).filter(|w| {
            let pair = w[0].2[c].zip(w[1].2[c]);
            pair.is_some_and(|((n, _), (rest, _))| n >= 6 && rest <= 3) && held(&w[1]) * 2 <= most
        });
        (with >= 2 && with + 1 >= filled.len()).then_some(filled.len() - ends.count())
    };
    let Some(key) = (0..cols)
        .filter_map(|c| Some((figures(c)?, c)))
        .max_by_key(|(n, c)| (*n, cols - c))
        .map(|(_, c)| c)
    else {
        return Vec::new();
    };
    let begins: Vec<usize> = (0..rows.len())
        .filter(|k| rows[*k].2[key].is_some())
        .collect();
    // Most rows have something beside the figure, and most lines begin one.
    let beside = begins
        .iter()
        .filter(|k| rows[**k].2.iter().flatten().count() >= 2)
        .count();
    // Or those that begin one fill most columns, which wrapped lines do not.
    let full = begins
        .iter()
        .filter(|k| rows[**k].2.iter().flatten().count() * 3 >= cols * 2)
        .count();
    let most = begins.len() * 2 >= rows.len() || full * 5 >= begins.len() * 4;
    if begins.len() < 3 || beside * 5 < begins.len() * 4 || !most {
        return Vec::new();
    }
    // A row with no figure in that column: whole figures under those of the
    // row above it, in two columns or more.
    let mut all = Vec::with_capacity(begins.len());
    for k in 0..rows.len() {
        let begin = begins.binary_search(&k).is_ok();
        let from = all.last().copied().unwrap_or(k);
        let under = |c: &usize| {
            let whole = |r: usize| rows[r].2[*c].is_some_and(|(n, digit)| digit && n > 2);
            whole(k) && (from..k).any(whole)
        };
        if begin || !all.is_empty() && (0..cols).filter(under).count() >= 2 {
            all.push(k);
        }
    }
    part(&all)
}

/// Where each line of row `r` begins when each is a row: under a heading two
/// rows, or rows of words alone, have no column of figures to say so. Every
/// line fills every column, all stand as far from each other, and together
/// they take up the row from end to end: a cell of several lines mostly has
/// its room over and under all of them. Some have none, and a cell broken by
/// hand looks the same as rows; what tells them apart is the order they were
/// drawn in, as programs write a table cell by cell. All of a cell's lines
/// before the next cell's are one row. Rows go line by line, and then hold
/// unless a text goes on with a small letter. Where the order says neither, a
/// column has a figure on each line, or the lines stand well apart, or a third
/// of the columns had room for more where a line ends.
fn even_rows(grid: &Grid, r: usize, stretches: &[&Stretch]) -> Vec<f32> {
    let cols = grid.columns();
    let single = (0..cols).all(|c| {
        let owner = grid.owner[r * cols + c];
        owner == r * cols + c && grid.spans.get(&owner).is_none_or(|s| *s == (1, 1))
    });
    if r == 0 || cols < 2 || !single {
        return Vec::new();
    }
    let own = stretches
        .iter()
        .filter(|s| band(&grid.ys, s.height()) == Some(r))
        .filter(|s| s.x1 > grid.xs[0] && s.x0 < grid.xs[cols])
        .flat_map(|s| parted(s, grid.xs.iter().copied()));
    let mut own: Vec<Stretch> = own.filter(|s| s.x1 > s.x0).collect();
    own.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
    // Each line's baseline and size, and what it has in each column.
    let mut lines: Vec<(f32, f32, Vec<Option<Text>>)> = Vec::new();
    for s in &own {
        let Some(c) = band(&grid.xs, s.middle()) else {
            return Vec::new();
        };
        let near = |(y, size, _): &(f32, f32, _)| s.baseline - y <= 0.5 * size.max(s.size);
        if !lines.last().is_some_and(near) {
            lines.push((s.baseline, s.size, vec![None; cols]));
        }
        if let Some((_, _, cells)) = lines.last_mut() {
            let text = Text::of(s);
            cells[c] = Some(cells[c].map_or(text, |t| t.with(text)));
        }
    }
    let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
        return Vec::new();
    };
    let count = lines.len() as f32;
    let step = (last.0 - first.0) / (count - 1.0).max(1.0);
    let even = lines
        .windows(2)
        .all(|w| (w[1].0 - w[0].0 - step).abs() <= 0.05 * step);
    let tall = grid.ys[r + 1] - grid.ys[r];
    let full = lines.iter().all(|l| l.2.iter().all(Option::is_some));
    if lines.len() < 2 || !even || !full || (tall - count * step).abs() > 0.08 * step {
        return Vec::new();
    }
    let column = |c: usize| lines.iter().filter_map(move |l| l.2[c]);
    if in_turn((0..cols).map(|c| column(c).collect())) {
        return Vec::new();
    }
    let by_line = in_turn(
        lines
            .iter()
            .map(|l| l.2.iter().flatten().copied().collect()),
    );
    let figures = (0..cols).any(|c| column(c).all(|t| t.figure));
    let roomy = |c: &usize| {
        let (from, to) = (grid.xs[*c], grid.xs[c + 1]);
        let edge = |t: Text| (t.x0 - from).min(to - t.x1).max(0.0);
        let edge = column(*c).map(edge).fold(f32::MAX, f32::min);
        let room = to - from - 2.0 * edge;
        let texts: Vec<Text> = column(*c).collect();
        texts
            .windows(2)
            .all(|w| w[0].x1 - w[0].x0 + 0.25 * first.1 + w[1].word < room)
    };
    // A text that begins with a capital and goes on with a small letter is one.
    let goes_on = (0..cols).any(|c| {
        let small: Vec<bool> = column(c).map(|t| t.small).collect();
        small.first() == Some(&false) && small.contains(&true)
    });
    let loose = step > 1.25 * first.1 && !own.iter().any(Stretch::is_arabic);
    let roomy = by_line || loose || (0..cols).filter(roomy).count() * 3 >= cols;
    if !figures && (goes_on || !roomy) {
        return Vec::new();
    }
    lines
        .windows(2)
        .map(|w| (w[0].0 + 0.2 * w[0].1 + w[1].0 - 0.8 * w[1].1) / 2.0)
        .filter(|at| *at > grid.ys[r] && *at < grid.ys[r + 1])
        .collect()
}

/// Whether each of `groups` was drawn as a whole before or after every other.
fn in_turn(groups: impl Iterator<Item = Vec<Text>>) -> bool {
    let mut drawn: Vec<(usize, usize)> = groups
        .filter_map(|g| {
            let from = g.iter().map(|t| t.drawn.0).min()?;
            Some((from, g.iter().map(|t| t.drawn.1).max()?))
        })
        .collect();
    drawn.sort_unstable();
    drawn.windows(2).all(|w| w[0].1 < w[1].0)
}

/// A line's text in one column, as `even_rows` asks of it.
#[derive(Clone, Copy)]
struct Text {
    x0: f32,
    x1: f32,
    /// How wide the word at its beginning is, or the one at its end: which of
    /// them comes first is not asked, the wider one is taken.
    word: f32,
    /// Whether it is a figure, with no letter in it.
    figure: bool,
    /// Whether it begins with a small letter, as a text that goes on does.
    small: bool,
    /// The places of its first and last letters in the order of drawing.
    drawn: (usize, usize),
}

impl Text {
    fn of(s: &Stretch) -> Text {
        let mut letters = s.marks.iter().filter(|m| !m.space);
        let spaces = || {
            s.marks
                .iter()
                .filter(|m| m.space && m.x0 > s.x0 && m.x1 < s.x1)
        };
        let first = spaces().map(|m| m.x0).fold(s.x1, f32::min) - s.x0;
        let last = s.x1 - spaces().map(|m| m.x1).fold(s.x0, f32::max);
        let drawn = || s.marks.iter().filter(|m| !m.space).map(|m| m.index);
        Text {
            drawn: (drawn().min().unwrap_or(0), drawn().max().unwrap_or(0)),
            x0: s.x0,
            x1: s.x1,
            word: first.max(last),
            small: s.marks.iter().find(|m| !m.space).is_some_and(|m| m.small),
            figure: s.digits && letters.all(|m| m.is_of_figure()),
        }
    }

    fn with(self, other: Text) -> Text {
        Text {
            drawn: (
                self.drawn.0.min(other.drawn.0),
                self.drawn.1.max(other.drawn.1),
            ),
            x0: self.x0.min(other.x0),
            x1: self.x1.max(other.x1),
            word: self.word.max(other.word),
            figure: self.figure && other.figure,
            small: if other.x0 < self.x0 {
                other.small
            } else {
                self.small
            },
        }
    }
}

/// The rows of `grid` its rules down do not reach, as far as their text
/// keeps to its columns: each row has texts apart, and none across a column.
fn grow_down(grid: &mut Grid, stretches: &[Stretch], taken: &[bool]) {
    let below = std::mem::take(&mut grid.below);
    let cols = grid.columns();
    let foot = grid.ys[grid.rows()];
    let Some(last) = below.last().copied() else {
        return;
    };
    let mut ys = vec![foot];
    ys.extend(below);
    // The parts of each row under the grid, and whether the columns cut one.
    let mut rows: Vec<(Vec<usize>, bool)> = vec![(Vec::new(), false); ys.len() - 1];
    for s in stretches {
        if s.height() <= foot || s.height() >= last {
            continue;
        }
        if s.x1 <= grid.xs[0] || s.x0 >= grid.xs[cols] || s.marks.iter().any(|m| taken[m.index]) {
            continue;
        }
        let Some(r) = band(&ys, s.height()) else {
            continue;
        };
        for part in parted(s, grid.xs.iter().copied()) {
            rows[r].1 |= grid.xs.iter().any(|x| part.cut_at(*x));
            rows[r].0.extend(band(&grid.xs, part.middle()));
        }
    }
    // Rows down to the first a column cuts, or that is empty; and of those,
    // down to the last with texts side by side.
    let mut filled: Vec<usize> = Vec::new();
    for (mut own, cut) in rows {
        own.sort_unstable();
        own.dedup();
        if cut || own.is_empty() {
            break;
        }
        filled.push(own.len());
    }
    let last = filled.iter().rposition(|n| *n >= 2).map_or(0, |k| k + 1);
    for y in ys[1..].iter().take(last) {
        if grid.rows() >= super::MAX_GRID.1 {
            break;
        }
        let from = grid.owner.len();
        grid.owner.extend(from..from + cols);
        grid.ys.push(*y);
    }
    grid.measure();
}

/// `grid`, a heading boxed or shaded cell by cell with nothing drawn under
/// it, and the text below that keeps to its columns; `None` when there is
/// none, or when it does not show its rows.
pub(super) fn hung(grid: &Grid, stretches: &[Stretch], taken: &[bool], end: f32) -> Option<Grid> {
    let cols = grid.columns();
    if cols < 3 || grid.rows() > 2 || grid.irregular || grid.open || !grid.below.is_empty() {
        return None;
    }
    let foot = grid.ys[grid.rows()];
    let mut under: Vec<&Stretch> = stretches
        .iter()
        .filter(|s| s.height() > foot && s.height() < end)
        .filter(|s| s.x1 > grid.xs[0] && s.x0 < grid.xs[cols])
        .filter(|s| !s.marks.iter().any(|m| taken[m.index]))
        .collect();
    under.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
    // Line by line, down to a wide gap or a text that keeps to no column.
    let mut lines: Vec<Line> = Vec::new();
    let mut before = foot;
    for line in under.chunk_by(|a, b| b.baseline - a.baseline <= 0.2 * a.size) {
        let size = line.iter().map(|s| s.size).fold(0.0, f32::max);
        let baseline = line[0].baseline;
        if baseline - before > 3.5 * size || lines.len() >= super::MAX_GRID.1 {
            break;
        }
        let mut parts = Vec::new();
        for part in line.iter().flat_map(|s| parted(s, grid.xs.iter().copied())) {
            let whole = !grid.xs.iter().any(|x| part.cut_at(*x));
            let place = band(&grid.xs, part.middle()).filter(|_| whole);
            parts.push(place.map(|c| (c, part)));
        }
        let Some(parts) = parts.into_iter().collect::<Option<Vec<_>>>() else {
            break;
        };
        lines.push((baseline, size, parts));
        before = baseline;
    }
    // A line of its own under the table stands against none of its columns.
    while let Some((_, size, parts)) = lines.last() {
        let alike = |s: &Stretch| (s.size - size).abs() <= 0.1 * size;
        let set = |(c, part): &(usize, Stretch)| {
            lines[..lines.len() - 1].iter().any(|(_, _, above)| {
                above.iter().any(|(k, a)| {
                    k == c
                        && alike(a)
                        && ((a.x0 - part.x0).abs() <= 1.0
                            || (a.x1 - part.x1).abs() <= 1.0
                            || (a.middle() - part.middle()).abs() <= 1.0)
                })
            })
        };
        if parts.len() > 1 || parts.iter().all(set) {
            break;
        }
        lines.pop();
    }
    let found = hung_on(grid, &under, &lines)?;
    // One text alone in the last row is a note under the table.
    let alone = lines.len() > 3 && lines[lines.len() - 1].2.len() == 1;
    let above = lines
        .get(lines.len().saturating_sub(2))
        .map_or(0.0, |l| l.0);
    if alone && found.ys[found.rows() - 1] > above {
        lines.pop();
        return hung_on(grid, &under, &lines);
    }
    Some(found)
}

/// A line of text: its baseline, its size, and its parts by column.
type Line = (f32, f32, Vec<(usize, Stretch)>);

/// `grid` with the rows that `lines`, of the text `under` it, show.
fn hung_on(grid: &Grid, under: &[&Stretch], lines: &[Line]) -> Option<Grid> {
    let cols = grid.columns();
    let (baseline, size, _) = lines.last()?;
    let mut grid = grid.clone();
    let row = grid.rows();
    let from = grid.owner.len();
    grid.owner.extend(from..from + cols);
    grid.ys.push(baseline + 0.4 * size);
    grid.measure();
    let under: Vec<&Stretch> = under
        .iter()
        .copied()
        .filter(|s| s.baseline <= *baseline + 0.1 * size)
        .collect();
    let at = row_starts(&grid, row, &under);
    if at.is_empty() || grid.rows() + at.len() > super::MAX_GRID.1 {
        return None;
    }
    grid.cut_row(row, &at);
    Some(grid)
}

/// `grid` as the page's text shows it, with the text in it; `None` when it
/// is no table: a frame, boxes drawn over words, lines boxed one by one.
pub(super) fn fitted(
    mut grid: Grid,
    stretches: &[Stretch],
    taken: &[bool],
    lines: &[TextLine],
) -> Option<(Grid, Inside)> {
    grow_down(&mut grid, stretches, taken);
    let [x0, y0, x1, y1] = grid.bounds();
    let near: Vec<&Stretch> = stretches
        .iter()
        .filter(|s| s.x1 > x0 && s.x0 < x1 && s.height() >= y0 && s.height() <= y1)
        .filter(|s| !s.marks.iter().any(|m| taken[m.index]))
        .collect();
    unmerge(&mut grid, &near);
    if !part_rows(&mut grid, &near) && grid.open {
        return None;
    }
    let inside = placed(&grid, &near, lines);
    // A few texts run over a rule, or stand a little out of their cells;
    // when many do, or any that is set against no edge of a column, the
    // rules were not drawn for this text.
    let all = inside.pieces.len() + inside.turned.len();
    let over = inside.pieces.iter().filter(|p| p.cut).count();
    let adrift = inside.pieces.iter().filter(|p| p.adrift).count();
    let out = inside
        .pieces
        .iter()
        .filter(|p| !p.cut && !fits(&grid, p.cell, p.stretch.bounds()))
        .count()
        + inside
            .turned
            .iter()
            .filter(|(k, cell)| {
                let l = &lines[*k];
                !fits(&grid, *cell, [l.x, l.y, l.x + l.width, l.y + l.height])
            })
            .count();
    let table = if grid.irregular {
        over + out == 0
    } else {
        (over + out) * 3 <= all && adrift * 8 <= all
    };
    (table && side_by_side(&grid, &inside) && !flows_out(&grid, stretches))
        .then_some((grid, inside))
}

/// Whether lines run on past the sides of a grid, a word inside and the next
/// one outside: shading or boxes behind words of a paragraph.
fn flows_out(grid: &Grid, stretches: &[Stretch]) -> bool {
    let [x0, y0, x1, y1] = grid.bounds();
    let level: Vec<&Stretch> = stretches
        .iter()
        .filter(|s| s.height() >= y0 && s.height() <= y1)
        .collect();
    let close =
        |edge: f32, of: fn(&Stretch) -> f32, s: &Stretch| (of(s) - edge).abs() <= APART * s.size;
    let runs_on = |left: &Stretch, right: &Stretch| {
        (left.baseline - right.baseline).abs() <= 0.4 * left.size
            && right.x0 - left.x1 <= 0.45 * left.size.min(right.size)
    };
    let mut flows = 0usize;
    for edge in [x0, x1] {
        let before: Vec<&&Stretch> = level.iter().filter(|s| close(edge, |s| s.x1, s)).collect();
        let after: Vec<&&Stretch> = level.iter().filter(|s| close(edge, |s| s.x0, s)).collect();
        flows += before
            .iter()
            .filter(|b| after.iter().any(|a| b.x0 < a.x0 && runs_on(b, a)))
            .count();
    }
    flows > 0 && flows * 5 >= grid.rows()
}

/// Whether some row of a grid has text in two cells side by side. A grid
/// with one piece of text to a row — lines underlined or boxed one by one,
/// a question over its answer — is lines, however its rules divide it.
fn side_by_side(grid: &Grid, inside: &Inside) -> bool {
    let mut cells: Vec<usize> = inside
        .pieces
        .iter()
        .map(|p| p.cell)
        .chain(inside.turned.iter().map(|t| t.1))
        .collect();
    cells.sort_unstable();
    cells.dedup();
    cells
        .windows(2)
        .any(|w| w[0] / grid.columns() == w[1] / grid.columns())
}

/// Whether a text keeps inside its cell, give or take a little: type a hair
/// wider than its cell, or set over its rule.
fn fits(grid: &Grid, cell: usize, [x0, y0, x1, y1]: [f32; 4]) -> bool {
    let cols = grid.columns();
    let (rows, columns) = grid.spans.get(&cell).copied().unwrap_or((1, 1));
    let (r, c) = (cell / cols, cell % cols);
    let (left, right) = (grid.xs[c], grid.xs[(c + columns).min(cols)]);
    let (top, bottom) = (grid.ys[r], grid.ys[(r + rows).min(grid.rows())]);
    let slack = 2.0f32.max(0.15 * (right - left));
    x0 >= left - slack && x1 <= right + slack && y0 >= top - slack && y1 <= bottom + slack
}

/// What each cell of `grid` reads in the page's own lines: a line cut where
/// it passes from cell to cell.
fn read_in_lines(grid: &Grid, lines: &[TextLine]) -> Vec<Vec<String>> {
    let cols = grid.columns();
    let mut texts: Vec<Vec<String>> = vec![Vec::new(); cols * grid.rows()];
    for line in lines {
        let Some(r) = band(&grid.ys, line.y + line.height / 2.0) else {
            continue;
        };
        if line.x > grid.xs[cols] || line.x + line.width < grid.xs[0] {
            continue;
        }
        let whole = line.spans.is_empty() || line.spans.len() != line.text.chars().count();
        let mut last: Option<(Option<usize>, String)> = None;
        let mut put = |piece: Option<(Option<usize>, String)>| {
            if let Some((Some(cell), text)) = piece {
                if !text.trim().is_empty() {
                    texts[cell].push(text.trim().to_string());
                }
            }
        };
        for (k, c) in line.text.chars().enumerate() {
            let x = if whole {
                line.x + line.width / 2.0
            } else {
                (line.spans[k].0 + line.spans[k].1) / 2.0
            };
            let cell = band(&grid.xs, x).map(|c| grid.owner[r * cols + c]);
            match &mut last {
                Some((at, text)) if *at == cell => text.push(c),
                _ => put(last.replace((cell, c.to_string()))),
            }
        }
        put(last);
    }
    texts
}

/// Of two readings of a cell, the one to keep. Its glyphs read on their own
/// tell its letters and, by them, its direction. Where the page's line says
/// the same it says it with the line's word spaces; and a cell of figures
/// alone ("-5", "12 - 15") has no direction of its own, only its line's.
fn better(own: String, in_line: String) -> String {
    let letters = |s: &str| -> Vec<char> {
        // Letters written alike, restored or not by what else is on the line.
        s.chars()
            .filter(|c| !c.is_whitespace())
            .map(|c| match c {
                '\u{06CC}' => '\u{064A}',
                '\u{06A9}' => '\u{0643}',
                c => c,
            })
            .collect()
    };
    let (mut a, mut b) = (letters(&own), letters(&in_line));
    if a == b {
        return in_line;
    }
    if !own.chars().any(char::is_alphabetic) {
        // Brackets are mirrored by the direction they are read in.
        let facing = |c: &mut char| match *c {
            ')' => *c = '(',
            ']' => *c = '[',
            '}' => *c = '{',
            _ => {}
        };
        a.iter_mut().for_each(facing);
        b.iter_mut().for_each(facing);
        a.sort_unstable();
        b.sort_unstable();
        if a == b {
            return in_line;
        }
    }
    own
}

/// A ruled grid's cells filled with the text inside them.
pub(super) fn fill(
    grid: &Grid,
    inside: &Inside,
    glyphs: &[PositionedGlyph],
    lines: &[TextLine],
) -> FoundTable {
    let (cols, rows) = (grid.columns(), grid.rows());
    let mut own: Vec<Vec<usize>> = vec![Vec::new(); cols * rows];
    let mut bounds: Vec<Option<[f32; 4]>> = vec![None; cols * rows];
    for p in &inside.pieces {
        own[p.cell].extend(p.stretch.glyphs());
        bounds[p.cell] = grow(bounds[p.cell], p.stretch.bounds());
    }
    let mut in_lines = read_in_lines(grid, lines);
    let mut texts: Vec<String> = own
        .into_iter()
        .enumerate()
        .map(|(cell, own)| {
            if own.is_empty() {
                return String::new();
            }
            let read = ink::read(glyphs, own.into_iter());
            let columns = grid.spans.get(&cell).map_or(1, |s| s.1);
            let first = cell % cols;
            let room = grid.xs[(first + columns).min(cols)] - grid.xs[first];
            // Broken where its cell ended: not a letter more had room.
            let broken: Vec<[String; 3]> = read
                .windows(2)
                .filter_map(|w| {
                    let last = w[0].text.split_whitespace().next_back().unwrap_or("");
                    let next = w[1].text.split_whitespace().next().unwrap_or("");
                    if ends_in_hyphen(last, next) {
                        return Some([last.into(), next.into(), format!("{last}{next}")]);
                    }
                    let full = room - w[0].width <= 2.0 * PADDING + 0.6 * w[0].height;
                    let whole = broken_number(&w[0].text, &w[1].text, full)?;
                    let [upper, lower] = [&w[0], &w[1]].map(|l| l.text.trim().to_string());
                    Some([upper, lower, whole])
                })
                .collect();
            let text: Vec<String> = read.into_iter().map(|l| l.text).collect();
            let text = better(
                text.join(" "),
                std::mem::take(&mut in_lines[cell]).join(" "),
            );
            mended(text, &broken)
        })
        .collect();
    for (k, cell) in &inside.turned {
        let line = &lines[*k];
        let text = &mut texts[*cell];
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(line.text.trim());
        bounds[*cell] = grow(
            bounds[*cell],
            [line.x, line.y, line.x + line.width, line.y + line.height],
        );
    }
    let direction = direction_of_all(texts.iter().map(String::as_str));
    let mut texts = texts.into_iter();
    let table: Vec<Vec<Option<TableCell>>> = (0..rows)
        .map(|r| {
            (0..cols)
                .map(|c| {
                    let k = r * cols + c;
                    let text = texts.next().unwrap_or_default();
                    // A cell merged into another is left empty.
                    (grid.owner[k] == k).then(|| {
                        let (rows, columns) = grid.spans.get(&k).copied().unwrap_or((1, 1));
                        TableCell {
                            text,
                            rows,
                            columns,
                            bounds: bounds[k],
                        }
                    })
                })
                .collect()
        })
        .collect();
    FoundTable {
        top: grid.ys[0],
        left: grid.xs[0],
        widths: grid.xs.windows(2).map(|w| w[1] - w[0]).collect(),
        heights: grid.ys.windows(2).map(|w| w[1] - w[0]).collect(),
        grid: table,
        direction,
        ruled: true,
        placed: true,
    }
}

/// The lines, or what is left of them, outside every table: `taken` glyphs
/// and `turned` lines are in one.
pub(super) fn outside(
    lines: &[TextLine],
    glyphs: &[PositionedGlyph],
    taken: &[bool],
    turned: &[usize],
) -> Vec<TextLine> {
    let homes = ink::lines_of(lines, glyphs);
    let mut mixed = vec![false; lines.len()];
    for (k, home) in homes.iter().enumerate() {
        if let (true, Some(line)) = (taken[k], home) {
            mixed[*line] = true;
        }
    }
    let mut rest: Vec<Vec<usize>> = vec![Vec::new(); lines.len()];
    for (k, home) in homes.iter().enumerate() {
        if let (false, Some(line)) = (taken[k], home) {
            if mixed[*line] {
                rest[*line].push(k);
            }
        }
    }
    let mut out = Vec::with_capacity(lines.len());
    for (k, line) in lines.iter().enumerate() {
        if turned.contains(&k) {
            continue;
        }
        if mixed[k] {
            out.extend(ink::read(glyphs, rest[k].iter().copied()));
        } else {
            out.push(line.clone());
        }
    }
    out
}
