//! The page as ink on paper: how dark each point is against the paper round
//! it, how far the page was turned on the scanner, and the page set straight.
use super::Grey;

/// The paper's level is read in squares of this many pixels.
const TILE: usize = 16;
/// How far the page may be turned and still be set straight, in degrees. A
/// sheet lies within this on a scanner's glass or under a phone; a page lying
/// on its side is turned by the person first.
const MAX_TURN: f32 = 12.0;
/// Points a turn is measured from at most: past this every second, third …
/// one is taken, and the answer does not change.
const MAX_POINTS: usize = 90_000;

/// How dark each point of the page is: 0 is bare paper, 255 is black.
pub(super) struct Ink {
    pub w: usize,
    pub h: usize,
    pub dark: Vec<u8>,
    /// How much bare paper wavers, in the same measure (a standard deviation).
    pub noise: f32,
    pub ground: Ground,
}

/// What lies under the ink, of the page as it came: a wide shaded area reads
/// as paper, and this says that it is shaded, and where it has white on it.
#[derive(Default)]
pub(super) struct Ground {
    w: usize,
    h: usize,
    /// How light the ground is against the page's paper (255), by `TILE`.
    shade: Vec<u8>,
    /// How much lighter than the ground it is, by `BLOCK`.
    white: Vec<u8>,
}

/// The side of the squares `Ground::white` is kept in, in pixels.
const BLOCK: usize = 4;

impl Ground {
    /// The shade of the ground at a point of the page as it came, and how
    /// much lighter than it the page is there.
    pub fn at(&self, x: f32, y: f32) -> (u8, u8) {
        if !(x >= 0.0 && y >= 0.0 && x < self.w as f32 && y < self.h as f32) {
            return (255, 0);
        }
        let (x, y) = (x as usize, y as usize);
        let of = |plane: &[u8], side: usize| {
            plane
                .get(y / side * self.w.div_ceil(side) + x / side)
                .copied()
        };
        (
            of(&self.shade, TILE).unwrap_or(255),
            of(&self.white, BLOCK).unwrap_or(0),
        )
    }
}

impl Ink {
    /// The darkness at a point; outside the page there is paper.
    pub fn at(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x as usize >= self.w || y as usize >= self.h {
            return 0;
        }
        self.dark
            .get(y as usize * self.w + x as usize)
            .copied()
            .unwrap_or(0)
    }

    /// The same page with its rows and columns changed over, so that what
    /// finds lines across finds the ones down the page too.
    pub fn turned_over(&self) -> Ink {
        let (w, h) = (self.w, self.h);
        let mut dark = vec![0u8; w * h];
        // In pieces, or each step down a column leaves the cache.
        const PIECE: usize = 32;
        for top in (0..h).step_by(PIECE) {
            for left in (0..w).step_by(PIECE) {
                for y in top..(top + PIECE).min(h) {
                    let row = &self.dark[y * w..(y + 1) * w];
                    for x in left..(left + PIECE).min(w) {
                        dark[x * h + y] = row[x];
                    }
                }
            }
        }
        Ink {
            w: h,
            h: w,
            dark,
            noise: self.noise,
            ground: Ground::default(),
        }
    }
}

/// The value below which `share` of the counted ones lie.
fn quantile(counts: &[u32; 256], total: u32, share: f32) -> u8 {
    let wanted = (total as f32 * share) as u32;
    let mut seen = 0;
    for (value, n) in counts.iter().enumerate() {
        seen += n;
        if seen > wanted {
            return value as u8;
        }
    }
    255
}

/// The largest (or smallest) level within two squares each way.
fn widen(level: &[u8], cols: usize, rows: usize, pick: fn(u8, u8) -> u8) -> Vec<u8> {
    let mut across = level.to_vec();
    for (row, from) in across.chunks_mut(cols).zip(level.chunks(cols)) {
        for (c, v) in row.iter_mut().enumerate() {
            for n in &from[c.saturating_sub(2)..(c + 3).min(cols)] {
                *v = pick(*v, *n);
            }
        }
    }
    let mut out = across.clone();
    for r in 0..rows {
        for near in r.saturating_sub(2)..(r + 3).min(rows) {
            for c in 0..cols {
                let v = &mut out[r * cols + c];
                *v = pick(*v, across[near * cols + c]);
            }
        }
    }
    out
}

/// How dark the page is against its own paper. The paper's level is taken
/// from the light part of each small square, and from the squares round it
/// where a square is mostly ink, so a shadow at a book's spine or a yellowed
/// sheet reads as paper. `None` when there is no light ground to speak of.
pub(super) fn ink(grey: &Grey) -> Option<Ink> {
    let (w, h) = (grey.width, grey.height);
    if w < TILE || h < TILE || grey.pixels.len() < w * h {
        return None;
    }
    let (cols, rows) = (w.div_ceil(TILE), h.div_ceil(TILE));
    let mut level = Vec::with_capacity(cols * rows);
    let mut spread = [0u32; 256];
    for r in 0..rows {
        for c in 0..cols {
            let mut counts = [0u32; 256];
            let mut total = 0;
            for y in r * TILE..((r + 1) * TILE).min(h) {
                for &v in &grey.pixels[y * w + c * TILE..y * w + ((c + 1) * TILE).min(w)] {
                    counts[v as usize] += 1;
                    total += 1;
                }
            }
            let light = quantile(&counts, total, 0.65);
            spread[(light - quantile(&counts, total, 0.25)) as usize] += 1;
            level.push(light);
        }
    }
    let mut counts = [0u32; 256];
    for v in &level {
        counts[*v as usize] += 1;
    }
    let tiles = level.len() as u32;
    let paper = quantile(&counts, tiles, 0.5);
    if paper < 70 {
        return None;
    }
    // A square full of ink takes its paper from its neighbours; a page's
    // black surround stays black, however far it goes.
    let floor = (0.45 * f32::from(paper)) as u8;
    let level = widen(&widen(&level, cols, rows, u8::max), cols, rows, u8::min);
    let shade = level
        .iter()
        .map(|v| (u32::from(*v) * 255 / u32::from(paper)).min(255) as u8)
        .collect();
    let level: Vec<u32> = level.iter().map(|v| u32::from((*v).max(floor))).collect();
    // Half the squares waver less than this between their 25th and 65th
    // hundredth: 1.06 standard deviations of an even grain.
    let noise = f32::from(quantile(&spread, tiles, 0.5)) / 1.06 * 255.0 / f32::from(paper);

    // Between the middles of the squares the level runs evenly.
    let between = |i: usize, n: usize| -> (usize, usize, u32) {
        let at = (i as f32 + 0.5) / TILE as f32 - 0.5;
        let low = at.max(0.0) as usize;
        let share = (at - low as f32).clamp(0.0, 1.0);
        (low.min(n - 1), (low + 1).min(n - 1), (share * 256.0) as u32)
    };
    let columns: Vec<(usize, usize, u32)> = (0..w).map(|x| between(x, cols)).collect();
    let mut parts = [0u32; 256];
    for (v, part) in parts.iter_mut().enumerate().skip(1) {
        *part = (255 << 16) / v as u32;
    }
    let mut dark = vec![0u8; w * h];
    let across = w.div_ceil(BLOCK);
    let mut over = vec![0u32; across * h.div_ceil(BLOCK)];
    let mut band = vec![0u32; cols];
    for (y, (row, out)) in grey
        .pixels
        .chunks_exact(w)
        .zip(dark.chunks_exact_mut(w))
        .enumerate()
    {
        let (up, down, share) = between(y, rows);
        for (c, b) in band.iter_mut().enumerate() {
            *b = level[up * cols + c] * (256 - share) + level[down * cols + c] * share;
        }
        let over = &mut over[y / BLOCK * across..];
        for (x, ((v, out), (left, right, share))) in row.iter().zip(out).zip(&columns).enumerate() {
            let paper = (band[*left] * (256 - share) + band[*right] * share) >> 16;
            let v = u32::from(*v);
            let part = parts[(paper & 255) as usize];
            *out = ((paper.saturating_sub(v) * part) >> 16).min(255) as u8;
            over[x / BLOCK] += (v.saturating_sub(paper) * part) >> 16;
        }
    }
    let white = over
        .iter()
        .map(|sum| (sum / (BLOCK * BLOCK) as u32).min(255) as u8)
        .collect();
    Some(Ink {
        w,
        h,
        dark,
        noise,
        ground: Ground { w, h, shade, white },
    })
}

/// How dark a point must be to count as ink: half of what the page's print
/// usually is, and well clear of the paper's grain.
pub(super) fn ink_level(ink: &Ink) -> u8 {
    let mut counts = [0u32; 256];
    for v in ink.dark.iter().step_by(3) {
        counts[*v as usize] += 1;
    }
    let from = (6.0 * ink.noise).max(46.0) as usize;
    for n in counts.iter_mut().take(from.min(250)) {
        *n = 0;
    }
    let total: u32 = counts.iter().sum();
    if total == 0 {
        return 110;
    }
    let usual = f32::from(quantile(&counts, total, 0.5));
    (0.5 * usual).clamp((5.0 * ink.noise).clamp(30.0, 110.0), 110.0) as u8
}

/// How far the page was turned, in degrees counter-clockwise: the turn at
/// which the tops of its letters and lines fall together in the fewest rows.
pub(super) fn turn(ink: &Ink, level: u8) -> f32 {
    let (w, h) = (ink.w, ink.h);
    let mut points: Vec<(f32, f32)> = Vec::new();
    for y in 2..h {
        let above = &ink.dark[(y - 2) * w..(y - 1) * w];
        let row = &ink.dark[y * w..(y + 1) * w];
        for x in (0..w).step_by(3) {
            if row[x] >= level && above[x] < level / 2 {
                points.push((x as f32 - w as f32 / 2.0, y as f32 - h as f32 / 2.0));
            }
        }
    }
    if points.len() < 60 {
        return 0.0;
    }
    let reach = (w + h) as f32 / 2.0 + 4.0;
    // How sharply the points gather when the page is turned back by `angle`:
    // the sum of the squares of the rows' counts, rows `fine` pixels high.
    let gathered = |angle: f32, fine: f32, step: usize| -> f64 {
        let (sin, cos) = angle.to_radians().sin_cos();
        let mut rows = vec![0u32; (2.0 * reach / fine) as usize + 2];
        for (x, y) in points.iter().step_by(step) {
            let at = (y * cos + x * sin + reach) / fine;
            if let Some(n) = rows.get_mut(at as usize) {
                *n += 1;
            }
        }
        rows.iter().map(|n| f64::from(*n) * f64::from(*n)).sum()
    };
    let best = |around: f32, reach: f32, by: f32, fine: f32, limit: usize| -> (f32, f64, f64) {
        let step = points.len().div_ceil(limit).max(1);
        let n = (reach / by).round() as i32;
        let scores: Vec<(f32, f64)> = (-n..=n)
            .map(|k| around + k as f32 * by)
            .map(|angle| (angle, gathered(angle, fine, step)))
            .collect();
        let mut sorted: Vec<f64> = scores.iter().map(|s| s.1).collect();
        sorted.sort_by(f64::total_cmp);
        let usual = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
        let mut top = (0.0, f64::MIN);
        for (angle, score) in scores {
            // Of two as good, the straighter page.
            if score > top.1 || (score == top.1 && angle.abs() < f32::abs(top.0)) {
                top = (angle, score);
            }
        }
        (top.0, top.1, usual)
    };
    let (rough, score, usual) = best(0.0, MAX_TURN, 0.25, 2.0, MAX_POINTS / 4);
    // Nothing gathers: dust, a photograph, a drawing.
    if score < 1.12 * usual {
        return 0.0;
    }
    let (finer, _, _) = best(rough, 0.3, 0.05, 1.0, MAX_POINTS);
    let (finest, _, _) = best(finer, 0.04, 0.02, 1.0, MAX_POINTS);
    finest
}

/// The page turned back by `angle` degrees about its middle, on a sheet large
/// enough to keep its corners. The middle stays the middle.
pub(super) fn straightened(ink: &Ink, angle: f32) -> Ink {
    let (sin, cos) = angle.to_radians().sin_cos();
    let (w, h) = (ink.w as f32, ink.h as f32);
    let (nw, nh) = (
        (w * cos + h * sin.abs()).ceil() as usize,
        (h * cos + w * sin.abs()).ceil() as usize,
    );
    // In 65 536ths of a pixel, stepping along the turned page's own row.
    let fixed = |v: f32| (f64::from(v) * 65536.0) as i64;
    let (step_x, step_y) = (fixed(cos), fixed(-sin));
    let mut dark = vec![0u8; nw * nh];
    for (y, row) in dark.chunks_exact_mut(nw).enumerate() {
        let (dx, dy) = (0.5 - nw as f32 / 2.0, y as f32 + 0.5 - nh as f32 / 2.0);
        let mut sx = fixed(dx * cos + dy * sin + w / 2.0 - 0.5);
        let mut sy = fixed(-dx * sin + dy * cos + h / 2.0 - 0.5);
        for out in row.iter_mut() {
            let (x, y) = ((sx >> 16) as i32, (sy >> 16) as i32);
            let (fx, fy) = (((sx >> 8) & 255) as u32, ((sy >> 8) & 255) as u32);
            sx += step_x;
            sy += step_y;
            let inside = x >= 0 && y >= 0 && (x as usize + 1) < ink.w && (y as usize + 1) < ink.h;
            let (a, b, c, d) = if inside {
                let i = y as usize * ink.w + x as usize;
                let (up, down) = (&ink.dark[i..i + 2], &ink.dark[i + ink.w..i + ink.w + 2]);
                (up[0], up[1], down[0], down[1])
            } else if x < -1 || y < -1 || x > ink.w as i32 || y > ink.h as i32 {
                continue;
            } else {
                (
                    ink.at(x, y),
                    ink.at(x + 1, y),
                    ink.at(x, y + 1),
                    ink.at(x + 1, y + 1),
                )
            };
            let up = u32::from(a) * (256 - fx) + u32::from(b) * fx;
            let down = u32::from(c) * (256 - fx) + u32::from(d) * fx;
            *out = ((up * (256 - fy) + down * fy) >> 16) as u8;
        }
    }
    Ink {
        w: nw,
        h: nh,
        dark,
        noise: ink.noise,
        ground: Ground::default(),
    }
}
