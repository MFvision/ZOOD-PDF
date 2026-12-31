//! Striped tables: every other row shaded cell by cell. Each shaded row
//! draws a little grid of its own, and the rows between draw nothing.
use super::ink::Stretch;
use super::ruled::{band, parted};
use super::{find, regions, union, Grid, MAX_GRID, SNAP};

/// A row between two shaded ones is at most this many times their height:
/// one of its cells may hold a few lines.
const TALLER: f32 = 4.0;

/// For each column edge of the finer of two grids, side by side with the
/// other's: whether all of the coarser one's edges are among them, and both
/// reach equally far.
fn edges_among(coarse: &[f32], fine: &[f32]) -> bool {
    let same = |a: f32, b: f32| (a - b).abs() <= SNAP;
    same(coarse[0], fine[0])
        && same(coarse[coarse.len() - 1], fine[fine.len() - 1])
        && coarse.iter().all(|x| fine.iter().any(|f| same(*x, *f)))
}

/// How many columns between `xs` the text at heights `top` to `bottom`
/// stands in; `None` when a column's edge runs through it.
fn columns_filled(xs: &[f32], top: f32, bottom: f32, by_height: &[&Stretch]) -> Option<usize> {
    let from = by_height.partition_point(|s| s.height() <= top);
    let mut filled = vec![false; xs.len() - 1];
    for s in by_height[from..].iter().take_while(|s| s.height() < bottom) {
        if s.x1 <= xs[0] || s.x0 >= xs[xs.len() - 1] {
            continue;
        }
        for part in parted(s, xs.iter().copied()) {
            if xs.iter().any(|x| part.cut_at(*x)) {
                return None;
            }
            if let Some(c) = band(xs, part.middle()) {
                filled[c] = true;
            }
        }
    }
    Some(filled.iter().filter(|f| **f).count())
}

/// The cells of `grid` on the columns `xs`, `rows_above` rows down.
fn owners_on(grid: &Grid, xs: &[f32], rows_above: usize, owner: &mut Vec<usize>) {
    let (own, cols) = (grid.xs.len() - 1, xs.len() - 1);
    // Where each of its columns begins among `xs`.
    let begins: Vec<usize> = grid.xs[..own]
        .iter()
        .map(|x| xs.iter().position(|f| (f - x).abs() <= SNAP).unwrap_or(0))
        .collect();
    for r in 0..grid.ys.len() - 1 {
        for c in 0..cols {
            let mine = begins.iter().rposition(|b| *b <= c).unwrap_or(0);
            let o = grid.owner[r * own + mine];
            owner.push((rows_above + o / own) * cols + begins[o % own]);
        }
    }
}

/// `lower` made part of `upper`, the room between them a row (or, where
/// they touch, none).
fn join(upper: &mut Grid, lower: Grid) {
    let xs = if lower.xs.len() > upper.xs.len() {
        lower.xs.clone()
    } else {
        upper.xs.clone()
    };
    let cols = xs.len() - 1;
    let mut owner = Vec::with_capacity(upper.owner.len() + lower.owner.len() + cols);
    owners_on(upper, &xs, 0, &mut owner);
    let mut ys = std::mem::take(&mut upper.ys);
    let mut from = 0;
    if lower.ys[0] - ys[ys.len() - 1] > SNAP {
        owner.extend(owner.len()..owner.len() + cols);
    } else {
        from = 1;
    }
    owners_on(&lower, &xs, owner.len() / cols, &mut owner);
    ys.extend_from_slice(&lower.ys[from..]);
    let mut parent = owner;
    for k in 0..parent.len() {
        let o = parent[k];
        union(&mut parent, k, o);
    }
    upper.owner = (0..parent.len()).map(|k| find(&mut parent, k)).collect();
    upper.spans = regions(&upper.owner, cols)
        .into_iter()
        .map(|(o, [_, r0, r1, c0, c1])| (o, (r1 - r0 + 1, c1 - c0 + 1)))
        .collect();
    (upper.xs, upper.ys, upper.below) = (xs, ys, lower.below);
}

/// Grids one under another on the same columns, with a row of text on those
/// columns between each and the next, made one; and the row after the last
/// stripe with them.
pub(super) fn joined(grids: Vec<Grid>, stretches: &[Stretch]) -> Vec<Grid> {
    if grids.len() < 2 {
        return grids;
    }
    let mut by_height: Vec<&Stretch> = stretches.iter().collect();
    by_height.sort_by(|a, b| a.height().total_cmp(&b.height()));
    let mut order = grids;
    order.sort_by(|a, b| a.ys[0].total_cmp(&b.ys[0]));
    // Each with the height of a plain row, once one was found between two.
    let mut out: Vec<(Grid, Option<f32>)> = Vec::new();
    for grid in order {
        let (top, tall) = (grid.ys[0], tallest(&grid));
        let upper = out.iter_mut().rev().take(8).find(|(above, _)| {
            let foot = above.ys[above.ys.len() - 1];
            let gap = top - foot;
            let xs = if grid.xs.len() > above.xs.len() {
                &grid.xs
            } else {
                &above.xs
            };
            !above.open
                && !grid.open
                && !above.irregular
                && !grid.irregular
                && above.ys.len() + grid.ys.len() < MAX_GRID.1
                && gap > SNAP
                && gap <= TALLER * tall.max(tallest(above))
                && (edges_among(&grid.xs, &above.xs) || edges_among(&above.xs, &grid.xs))
                && columns_filled(xs, foot, top, &by_height).is_some_and(|n| n >= 2)
        });
        match upper {
            Some((above, plain)) => {
                let gap = top - above.ys[above.ys.len() - 1];
                *plain = Some(plain.map_or(gap, |p| p.min(gap)));
                join(above, grid);
            }
            None => out.push((grid, None)),
        }
    }
    out.into_iter()
        .map(|(mut grid, plain)| {
            let (top, foot) = (grid.ys[0], grid.ys[grid.ys.len() - 1]);
            let cols = grid.xs.len() - 1;
            // A plain heading over the first stripe.
            let first = plain.filter(|gap| {
                columns_filled(&grid.xs, top - gap, top, &by_height)
                    .is_some_and(|n| n >= 2.max(cols.div_ceil(2)))
            });
            if let (Some(gap), true) = (first, grid.ys.len() < MAX_GRID.1) {
                grid.owner = (0..cols)
                    .chain(grid.owner.iter().map(|o| o + cols))
                    .collect();
                grid.spans = (0..cols)
                    .map(|k| (k, (1, 1)))
                    .chain(grid.spans.iter().map(|(o, s)| (o + cols, *s)))
                    .collect();
                grid.ys.insert(0, top - gap);
            }
            let last = plain.filter(|gap| {
                columns_filled(&grid.xs, foot, foot + gap, &by_height)
                    .is_some_and(|n| n >= 2.max(cols.div_ceil(2)))
            });
            if let (Some(gap), true) = (last, grid.ys.len() < MAX_GRID.1) {
                let from = grid.owner.len();
                grid.owner.extend(from..from + cols);
                grid.spans.extend((from..from + cols).map(|k| (k, (1, 1))));
                grid.ys.push(foot + gap);
            }
            grid
        })
        .collect()
}

fn tallest(grid: &Grid) -> f32 {
    grid.ys.windows(2).map(|w| w[1] - w[0]).fold(0.0, f32::max)
}
