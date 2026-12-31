//! The lines on the page: ruled, dotted and dashed ones.
//!
//! A ruled line on a scan is a pixel or two of grey, broken in places, with
//! grain over it. What gives it away is its length: averaged along nine
//! points of its own direction the grain is gone, the gaps are bridged, and
//! the line stands out from the rows above and under it. The places where it
//! does are followed from column to column; then each find is measured on the
//! page itself: where it has ink, how even it is, what touches it.
use super::paper::Ink;

/// Pixels averaged on either side of a point, along the line.
const REACH: usize = 9;
/// The thickest line, in pixels: thicker is a bar, which has edges instead.
const THICKEST: usize = 7;
/// From where on a line has to be ink all through, in pixels.
const THICK: f32 = 4.0;
/// The largest dot of a line to write on, in pixels: the letters of small
/// print are larger, and in step too.
const THICKEST_DOT: f32 = 5.5;
/// Points on lines read on one page at most, and lines followed. A page of
/// print has a twentieth of this; past it the picture is a hatching or a
/// weave, and nobody fills those in.
const MAX_POINTS: usize = 500_000;
const MAX_STROKES: usize = 4000;
/// Columns a line may be lost for and still be followed.
const LOST: u32 = 10;
/// The shortest piece kept, in pixels: a part of a broken line, or a dash
/// that stands for one letter.
const SHORTEST: f32 = 13.0;
pub(super) const NONE: u32 = u32::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Ruled,
    /// A ruled piece too short for a line.
    Short,
    /// Dots or dashes, evenly apart.
    Dotted,
}

/// A line along the rows of the picture it was found in, in pixels.
#[derive(Debug, Clone, Copy)]
pub(super) struct Stroke {
    pub kind: Kind,
    /// Its row at the middle of its length.
    pub at: f32,
    pub from: f32,
    pub to: f32,
    /// Rows it moves down for each column.
    pub lean: f32,
    pub thick: f32,
    /// Whether ink goes on right from its start, and from its end.
    pub tied: [bool; 2],
    /// A dotted one that could be a ruled one full of nicks: a hair line that
    /// a copier made black and white can keep step like dashes.
    pub nicked: bool,
}

impl Stroke {
    pub fn len(&self) -> f32 {
        self.to - self.from
    }

    pub fn row(&self, x: f32) -> f32 {
        self.at + self.lean * (x - (self.from + self.to) / 2.0)
    }
}

/// A place where some line passes a column.
#[derive(Clone, Copy)]
pub(super) struct Point {
    pub x: u32,
    pub y: f32,
    pub thick: f32,
    /// The one before it on its line, once that is known.
    pub before: u32,
}

/// Every row of a page `w` wide averaged along itself, `reach` points either
/// way.
pub(super) fn smeared(w: usize, dark: &[u8], reach: usize) -> Vec<u8> {
    let mut out = vec![0u8; dark.len()];
    let share = (65536 / (2 * reach + 1)) as u32;
    for (row, out) in dark.chunks_exact(w).zip(out.chunks_exact_mut(w)) {
        let mut sum: u32 = row.iter().take(reach).map(|v| u32::from(*v)).sum();
        for (x, out) in out.iter_mut().enumerate() {
            sum += u32::from(row.get(x + reach).copied().unwrap_or(0));
            *out = ((sum * share) >> 16) as u8;
            if x >= reach {
                sum -= u32::from(row[x - reach]);
            }
        }
    }
    out
}

/// Where lines pass every second column. `None` when there are too many to be
/// a form's.
fn points(ink: &Ink, soft: &[u8]) -> Option<Vec<Point>> {
    let (w, h) = (ink.w, ink.h);
    let faint = (0.9 * ink.noise).max(16.0) as u8;
    let mut found: Vec<Point> = Vec::new();
    if h < 2 * THICKEST + 4 {
        return Some(found);
    }
    let margin = THICKEST + 2;
    // The last row of the line each column passed: over a thick one the
    // darkness wavers, and it would be met twice.
    let mut passed = vec![0usize; w / 2 + 1];
    for y in margin..h - margin {
        let row = &soft[y * w..(y + 1) * w];
        let up = &soft[(y - 1) * w..y * w];
        let down = &soft[(y + 1) * w..(y + 2) * w];
        for x in (0..w).step_by(2) {
            let v = row[x];
            if v < faint {
                continue;
            }
            let at = |y: usize| soft[y * w + x];
            if up[x] < v && down[x] <= v {
                // A ridge: how far it stays above half its height either way.
                let half = v / 2;
                let (mut top, mut bottom) = (y, y);
                while y - top < margin && at(top - 1) > half {
                    top -= 1;
                }
                while bottom - y < margin && at(bottom + 1) > half {
                    bottom += 1;
                }
                let before = passed.get_mut(x / 2).filter(|row| **row < top);
                if let (true, Some(row)) = (bottom - top < THICKEST, before) {
                    *row = bottom;
                    // Its middle and thickness to a part of a pixel, from
                    // where it crosses that half between two rows.
                    let part = |inner: u8, outer: u8| {
                        let (inner, outer) = (f32::from(inner), f32::from(outer));
                        ((inner - f32::from(half)) / (inner - outer).max(1.0)).clamp(0.0, 1.0)
                    };
                    let a = top as f32 - part(at(top), at(top - 1));
                    let b = bottom as f32 + part(at(bottom), at(bottom + 1));
                    found.push(Point {
                        x: x as u32,
                        y: (a + b) / 2.0,
                        thick: b - a,
                        before: NONE,
                    });
                }
            }
        }
        if found.len() > MAX_POINTS {
            return None;
        }
    }
    Some(found)
}

/// Points followed from column to column: each list is one line's, from its
/// start to its end, at least `shortest` columns long. They were looked for
/// every `step` columns.
pub(super) fn followed(
    points: Vec<Point>,
    w: usize,
    h: usize,
    shortest: f32,
    step: usize,
) -> Vec<Vec<Point>> {
    // By column, and down each column: they were found row by row.
    let mut starts = vec![0u32; w / step + 2];
    for p in &points {
        if let Some(n) = starts.get_mut(p.x as usize / step + 1) {
            *n += 1;
        }
    }
    for i in 1..starts.len() {
        starts[i] += starts[i - 1];
    }
    let mut order = vec![0u32; points.len()];
    for (i, p) in points.iter().enumerate() {
        let place = &mut starts[p.x as usize / step];
        order[*place as usize] = i as u32;
        *place += 1;
    }
    let mut points = points;
    // For each row, the line whose last point is there.
    let mut tips = vec![NONE; h + 2];
    let mut ends: Vec<(u32, u32)> = Vec::new(); // first column, last point
    for i in order {
        let p = points[i as usize];
        let y = p.y.round().max(0.0) as usize;
        let mut best: Option<(f32, u32)> = None;
        let near = tips.iter().enumerate().take(y.min(h) + 2);
        for (row, &line) in near.skip(y.saturating_sub(1)) {
            if line == NONE {
                continue;
            }
            let last = points[ends[line as usize].1 as usize];
            let gone = p.x.saturating_sub(last.x);
            if gone == 0 || gone > LOST || last.y.round() as usize != row {
                continue;
            }
            let off = (last.y - p.y).abs();
            if off <= 1.3 && best.is_none_or(|(o, _)| off < o) {
                best = Some((off, line));
            }
        }
        let line = match best {
            Some((_, line)) => {
                let end = &mut ends[line as usize];
                points[i as usize].before = end.1;
                end.1 = i;
                line
            }
            None => {
                ends.push((p.x, i));
                ends.len() as u32 - 1
            }
        };
        tips[y.min(h)] = line;
    }
    let mut out = Vec::new();
    for (first, last) in ends {
        if ((points[last as usize].x - first) as f32) < shortest {
            continue;
        }
        let mut line = Vec::new();
        let mut at = last;
        while at != NONE {
            let p = points[at as usize];
            line.push(p);
            at = p.before;
        }
        line.reverse();
        out.push(line);
    }
    out
}

/// The row a line passes each column of `from..to` at: straight, or, where a
/// sheet was not flat, along its own middle.
pub(super) struct Course {
    pub from: i32,
    pub rows: Vec<f32>,
    pub lean: f32,
    /// How far its points are from a straight line, in the mean.
    pub off: f32,
}

impl Course {
    /// Whether a piece of the line, as (start, end) from its first column, is
    /// a part of a stroke found on it.
    fn lies_in(&self, piece: &(usize, usize), s: &Stroke) -> bool {
        let at = |i: usize| (self.from + i as i32) as f32;
        at(piece.0) >= s.from - 0.5 && at(piece.1) <= s.to + 0.5
    }
}

pub(super) fn course(line: &[Point]) -> Option<Course> {
    let n = line.len() as f32;
    let (first, last) = (line.first()?, line.last()?);
    let mx = line.iter().map(|p| p.x as f32).sum::<f32>() / n;
    let my = line.iter().map(|p| p.y).sum::<f32>() / n;
    let (mut sxx, mut sxy) = (0.0f32, 0.0f32);
    for p in line {
        let dx = p.x as f32 - mx;
        sxx += dx * dx;
        sxy += dx * (p.y - my);
    }
    let lean = if sxx > 0.0 { sxy / sxx } else { 0.0 };
    let off = |p: &Point| p.y - my - lean * (p.x as f32 - mx);
    let from = first.x as i32 - 4;
    let to = last.x as i32 + 4;
    let mut rows: Vec<f32> = (from..=to).map(|x| my + lean * (x as f32 - mx)).collect();
    let worst = line.iter().map(|p| off(p).abs()).fold(0.0f32, f32::max);
    let mean = (line.iter().map(|p| off(p) * off(p)).sum::<f32>() / n).sqrt();
    if worst > 1.5 {
        // Not straight: its own course, evened out over some 25 points.
        const NEAR: usize = 12;
        let mut before = 0.0;
        let mut k = 0;
        for (row, x) in rows.iter_mut().zip(from..=to) {
            while k + 1 < line.len() && (line[k + 1].x as i32) <= x {
                k += 1;
            }
            let near = &line[k.saturating_sub(NEAR)..(k + NEAR + 1).min(line.len())];
            if k % 4 == 0 || x == from {
                before = near.iter().map(off).sum::<f32>() / near.len().max(1) as f32;
            }
            *row += before;
        }
    }
    Some(Course {
        from,
        rows,
        lean,
        off: mean,
    })
}

/// Stretches of `true`, as (start, end).
pub(super) fn runs(on: &[bool]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, v) in on.iter().chain(std::iter::once(&false)).enumerate() {
        match (v, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                out.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    out
}

pub(super) fn middle(values: &mut [f32]) -> f32 {
    values.sort_by(f32::total_cmp);
    values.get(values.len() / 2).copied().unwrap_or(0.0)
}

/// What a followed line is on the page itself: one ruled line or more, a row
/// of dots, or nothing (the foot of a line of print, most often).
fn measured(ink: &Ink, level: u8, line: &[Point], shortest: f32, dashes: bool) -> Vec<Stroke> {
    let Some(course) = course(line) else {
        return Vec::new();
    };
    let thick = middle(&mut line.iter().map(|p| p.thick).collect::<Vec<_>>());
    let half = thick / 2.0;
    let n = course.rows.len();
    let mut dark = Vec::with_capacity(n);
    let mut touched = Vec::with_capacity(n);
    for (x, row) in (course.from..).zip(&course.rows) {
        let y = row.round() as i32;
        dark.push(ink.at(x, y - 1).max(ink.at(x, y)).max(ink.at(x, y + 1)));
        // Ink just off the line, above or under it: a letter that stands on
        // it, or that it is a part of.
        let up = (row - half - 2.0).round() as i32;
        let down = (row + half + 2.0).round() as i32;
        touched.push(
            ink.at(x, up).max(ink.at(x, up - 1)) >= level
                || ink.at(x, down).max(ink.at(x, down + 1)) >= level,
        );
    }
    let stroke = |kind: Kind, a: usize, b: usize, tied: [bool; 2]| {
        let row = |i: usize| course.rows.get(i).copied().unwrap_or(0.0);
        Stroke {
            kind,
            at: row((a + b) / 2),
            from: (course.from + a as i32) as f32,
            to: (course.from + b as i32) as f32,
            lean: course.lean,
            thick,
            tied,
            nicked: false,
        }
    };
    // A hair line that a copier made black and white is a row of specks, and
    // some of them keep step: it is dotted only when most of it does.
    let worn = worn(ink, &course, half, &dark);
    let most_of = |covered: usize| worn.is_none_or(|(a, b)| covered * 5 >= (b - a) * 3);
    let whole = || worn.map(|(a, b)| stroke(Kind::Ruled, a, b, [false; 2]));

    let mut sorted = dark.clone();
    sorted.sort_unstable();
    let usual = sorted.get(n * 7 / 10).copied().unwrap_or(0);
    if f32::from(usual) < (4.0 * ink.noise).max(20.0) {
        return whole().into_iter().collect();
    }
    let enough = (0.45 * f32::from(usual)).max(3.0 * ink.noise).max(12.0) as u8;
    let on: Vec<bool> = dark.iter().map(|v| *v >= enough).collect();
    let mut pieces = runs(&on);
    let dots = if dashes && thick <= THICKEST_DOT {
        dotted(&pieces, &touched)
    } else {
        Vec::new()
    };
    let mut out: Vec<Stroke> = Vec::new();
    if dots.iter().any(|(a, b)| (b - a) as f32 >= shortest) {
        if !most_of(dots.iter().map(|(a, b)| b - a).sum()) {
            return whole().into_iter().collect();
        }
        for (a, b) in dots {
            let (a, b) = run_together((a, b), &pieces, &touched);
            if (b - a) as f32 >= shortest {
                out.push(Stroke {
                    nicked: nicked(&pieces, a, b),
                    ..stroke(Kind::Dotted, a, b, [false; 2])
                });
            }
        }
        // The rest of its row: of `____/____` one part can have come through
        // whole, and another as dashes.
        pieces.retain(|p| !out.iter().any(|s| course.lies_in(p, s)));
    }
    // Pieces with a small, clean gap between them are one line, broken on
    // the scan; a slash or a word in the gap, or a wide one, parts two.
    let mut joined: Vec<(usize, usize)> = Vec::new();
    for (a, b) in pieces {
        match joined.last_mut() {
            Some(last)
                if a - last.1 <= 10
                    && (a - last.1 <= 2 || !between(ink, level, &course, last.1, a)) =>
            {
                last.1 = b
            }
            _ => joined.push((a, b)),
        }
    }
    let least = SHORTEST.max(4.0 * thick);
    // A thick line is ink all through; a word in small print, seen as one, is
    // letters with paper between them.
    let solid = |a: usize, b: usize| {
        let reach = (half - 1.0).max(0.0) as i32;
        let (mut inked, mut all) = (0, 0);
        for (x, row) in (course.from..).zip(&course.rows).take(b).skip(a) {
            let y = row.round() as i32;
            inked += (-reach..=reach)
                .filter(|by| ink.at(x, y + by) >= enough)
                .count();
            all += 2 * reach as usize + 1;
        }
        inked * 5 >= all * 4
    };
    for (a, b) in joined {
        let length = (b - a) as f32;
        if length < least || (thick >= THICK && !solid(a, b)) {
            continue;
        }
        // Something beside it all along is no letter: the other line of a
        // double one, or the shaded area it is the border of.
        let count = |on: &[bool]| on.iter().filter(|v| **v).count() as f32;
        if length >= shortest
            && count(&touched[a..b]) >= 0.85 * length
            && count(&on[a..b]) >= 0.72 * length
        {
            out.push(stroke(Kind::Ruled, a, b, [false; 2]));
            continue;
        }
        // Letters at its ends are not the line's: it begins where it runs
        // on by itself.
        let alone = |i: &usize| on[*i] && !touched[*i];
        const RUN: usize = 8;
        let clear = |from: usize| (from..(from + RUN).min(b)).filter(alone).count() + 2 >= RUN;
        let clear_back =
            |to: usize| (to.saturating_sub(RUN).max(a)..to).filter(alone).count() + 2 >= RUN;
        let Some(start) = (a..b).find(|i| alone(i) && clear(*i)) else {
            continue;
        };
        let Some(end) = (start..b).rev().find(|i| alone(i) && clear_back(i + 1)) else {
            continue;
        };
        let (start, end) = without_feet(&on, &touched, start, end + 1);
        let length = end.saturating_sub(start) as f32;
        if length < least {
            continue;
        }
        let inked = count(&on[start..end]) / length;
        let loose = count(&touched[start..end]) / length;
        // Under a line of Arabic print the letters' feet make a line of
        // their own, but something stands on every tenth point of it at
        // least. A short piece is a line's only when it is no part of a
        // letter.
        let most = if length < shortest {
            0.0
        } else if length < 7.0 * shortest {
            0.1
        } else {
            0.15
        };
        let by_itself = length >= shortest || (start <= a + 2 && end + 2 >= b);
        if inked >= 0.72 && loose <= most && by_itself {
            // The ink runs on from where the line is by itself, into a
            // letter. A label close to a line ends over it, with a gap.
            let tied = [
                start >= a + 2 && touched[start.saturating_sub(3)..start].iter().any(|t| *t),
                end + 2 <= b && touched[end..(end + 3).min(n)].iter().any(|t| *t),
            ];
            out.push(stroke(Kind::Ruled, start, end, tied));
        }
    }
    if !most_of(out.iter().map(|s| s.len() as usize).sum()) {
        return whole().into_iter().collect();
    }
    out
}

/// A line without the feet of its label. The last letter of an Arabic word can
/// have a long flat foot at the line's own height, a small gap after it: past
/// a gap near an end, what letters stand on is theirs, when nothing stands on
/// the rest. A row of letter boxes has gaps too, and sides all along it.
fn without_feet(on: &[bool], touched: &[bool], start: usize, end: usize) -> (usize, usize) {
    /// Such a gap, in pixels: narrower ones are the scan's.
    const GAP: usize = 3;
    let third = end.saturating_sub(start) / 3;
    let count = |a: usize, b: usize| {
        let part = touched.get(a..b).unwrap_or(&[]);
        part.iter().filter(|t| **t).count()
    };
    let written = |a: usize, b: usize| count(a, b) * 8 >= b.saturating_sub(a).max(1);
    let bare = |a: usize, b: usize| count(a, b) * 32 <= b.saturating_sub(a);
    let gap = |(a, b): &(usize, usize)| b - a >= GAP;
    let off: Vec<bool> = on
        .get(start..end)
        .unwrap_or(&[])
        .iter()
        .map(|v| !*v)
        .collect();
    let gaps: Vec<(usize, usize)> = runs(&off)
        .into_iter()
        .filter(gap)
        .map(|(a, b)| (start + a, start + b))
        .collect();
    let (mut from, mut to) = (start, end);
    let first = gaps
        .iter()
        .rev()
        .find(|(a, b)| *a < start + third && written(start, *a) && bare(*b, end));
    if let Some((_, b)) = first {
        from = *b;
    }
    let last = gaps
        .iter()
        .find(|(a, b)| *b > end - third && written(*b, end) && bare(from, *a));
    if let Some((a, _)) = last {
        to = *a;
    }
    (from, to)
}

/// Whether all that a row of pieces lacks for a line are nicks: gaps of a
/// pixel or three, with most of the line there.
fn nicked(pieces: &[(usize, usize)], from: usize, to: usize) -> bool {
    let within: Vec<_> = pieces.iter().filter(|p| p.0 >= from && p.1 <= to).collect();
    let mut gaps: Vec<f32> = within
        .windows(2)
        .map(|p| (p[1].0 - p[0].1) as f32)
        .collect();
    let inked: usize = within.iter().map(|p| p.1 - p.0).sum();
    middle(&mut gaps) <= 3.0 && inked * 10 >= to.saturating_sub(from) * 6
}

/// Where a line begins and ends that is long, dead straight and has nothing
/// beside it, however little of it came through: specks with small gaps.
/// Print is never so clean, and dashes keep a wider distance.
fn worn(ink: &Ink, course: &Course, half: f32, dark: &[u8]) -> Option<(usize, usize)> {
    /// The shortest such line, in pixels: four words' length.
    const LONG: usize = 110;
    let n = course.rows.len();
    if n < LONG || course.off > 0.45 {
        return None;
    }
    let least = (4.0 * ink.noise).max(20.0) as u8;
    let on: Vec<bool> = dark.iter().map(|v| *v >= least).collect();
    let pieces = runs(&on);
    let (from, to) = (pieces.first()?.0, pieces.last()?.1);
    let mut gaps: Vec<f32> = pieces
        .windows(2)
        .map(|p| (p[1].0 - p[0].1) as f32)
        .collect();
    let widest = gaps.iter().copied().fold(0.0f32, f32::max);
    let length = to - from;
    let inked = on[from..to].iter().filter(|v| **v).count();
    if length < LONG || inked * 5 < length * 2 || widest > 30.0 || middle(&mut gaps) > 4.0 {
        return None;
    }
    let beside = (course.from..)
        .zip(&course.rows)
        .filter(|(x, row)| {
            [2.5, 3.5].iter().any(|by| {
                let (up, down) = (*row - half - by, *row + half + by);
                ink.at(*x, up.round() as i32)
                    .max(ink.at(*x, down.round() as i32))
                    >= least
            })
        })
        .count();
    (beside * 8 <= n).then_some((from, to))
}

/// Whether something stands in the gap of a line: the foot of a slash, or of
/// a word. A label higher up is no part of it.
fn between(ink: &Ink, level: u8, course: &Course, a: usize, b: usize) -> bool {
    let mut inked = 0;
    for i in a + 1..b.saturating_sub(1) {
        let Some(row) = course.rows.get(i) else {
            continue;
        };
        let y = row.round() as i32;
        for up in 2..=5 {
            inked += usize::from(ink.at(course.from + i as i32, y - up) >= level);
        }
    }
    inked >= 3
}

/// Where a stretch of dashes really begins and ends. It goes on over the ones
/// beside it that ran together: a line typed as `________` is a row of dashes
/// with a pixel between them, and on a scan some of those gaps are there and
/// some are not. And it ends before the feet of its label, which can be as
/// long as a dash and as far apart.
fn run_together(
    (mut a, mut b): (usize, usize),
    pieces: &[(usize, usize)],
    touched: &[bool],
) -> (usize, usize) {
    /// The widest gap between two dashes of such a line, in pixels.
    const GAP: usize = 6;
    let clear =
        |p: &(usize, usize)| touched[p.0..p.1].iter().filter(|t| **t).count() * 4 <= p.1 - p.0;
    for p in pieces.iter().rev() {
        if p.1 <= a {
            if a - p.1 > GAP || !clear(p) {
                break;
            }
            a = p.0;
        }
    }
    for p in pieces {
        if p.0 >= b {
            if p.0 - b > GAP || !clear(p) {
                break;
            }
            b = p.1;
        }
    }
    // By itself from a piece on when it is, and most of the next four are.
    let within: Vec<_> = pieces.iter().filter(|p| p.0 >= a && p.1 <= b).collect();
    let bare: Vec<bool> = within.iter().map(|p| clear(p)).collect();
    let from = bare
        .windows(4)
        .position(|w| w[0] && w.iter().filter(|c| **c).count() >= 3);
    let to = bare
        .windows(4)
        .rposition(|w| w[3] && w.iter().filter(|c| **c).count() >= 3);
    match (
        from.and_then(|i| within.get(i)),
        to.and_then(|i| within.get(i + 3)),
    ) {
        (Some(first), Some(last)) if first.0 < last.1 => (first.0, last.1),
        _ => (a, b),
    }
}

/// The stretches of a line that are dots or dashes: `from ........ to ......`
/// has two, with the feet of the words between them.
fn dotted(pieces: &[(usize, usize)], touched: &[bool]) -> Vec<(usize, usize)> {
    /// Stretches on one line at most.
    const MOST: usize = 12;
    let mut out = Vec::new();
    let mut left = vec![pieces];
    while let Some(part) = left.pop() {
        if out.len() >= MOST {
            break;
        }
        if let Some((a, b)) = in_step(part, touched) {
            out.extend(part.get(a).zip(part.get(b)).map(|(a, b)| (a.0, b.1)));
            left.extend([&part[..a], &part[b + 1..]]);
        }
    }
    out
}

/// The longest run of pieces that are short, alike and evenly apart, from
/// which to which.
fn in_step(pieces: &[(usize, usize)], touched: &[bool]) -> Option<(usize, usize)> {
    if pieces.len() < 6 {
        return None;
    }
    let long = middle(
        &mut pieces
            .iter()
            .map(|p| (p.1 - p.0) as f32)
            .collect::<Vec<_>>(),
    );
    let centre = |p: &(usize, usize)| (p.0 + p.1) as f32 / 2.0;
    let mut steps: Vec<f32> = pieces
        .windows(2)
        .map(|p| centre(&p[1]) - centre(&p[0]))
        .collect();
    let step = middle(&mut steps);
    if !(2.5..=26.0).contains(&step) || long > 14.0 || step - long < 1.0 {
        return None;
    }
    let dot = |p: &(usize, usize)| {
        let length = (p.1 - p.0) as f32;
        length <= 1.7 * long + 1.5
            && length >= 0.4 * long - 0.5
            && touched[p.0..p.1].iter().filter(|t| **t).count() * 2 <= p.1 - p.0
    };
    // One dot may be lost, two may have run together.
    let even = |a: &(usize, usize), b: &(usize, usize)| {
        let apart = centre(b) - centre(a);
        let times = (apart / step).round();
        (1.0..=3.0).contains(&times) && (apart - times * step).abs() <= 0.3 * step + 0.5
    };
    let good: Vec<bool> = pieces
        .windows(2)
        .map(|p| dot(&p[0]) && dot(&p[1]) && even(&p[0], &p[1]))
        .collect();
    // The longest stretch in which hardly any step is out of time.
    let mut best: Option<(usize, usize)> = None;
    let mut start = 0;
    let mut close = |a: usize, b: usize| {
        // Trimmed to steps that are in time.
        let a = (a..b).find(|i| good[*i]);
        let b = a.and_then(|a| (a..b).rev().find(|i| good[*i]));
        if let (Some(a), Some(b)) = (a, b) {
            if best.is_none_or(|(x, y)| b - a > y - x) {
                best = Some((a, b));
            }
        }
    };
    let mut last_miss = None;
    for (i, ok) in good.iter().enumerate() {
        if *ok {
            continue;
        }
        // Two misses close together end a stretch.
        if last_miss.is_some_and(|m| i - m <= 3) {
            close(start, i);
            start = i + 1;
        }
        last_miss = Some(i);
    }
    close(start, good.len());
    let (a, b) = best?;
    let in_time = good[a..=b].iter().filter(|g| **g).count();
    // The stems of a word can be as evenly apart as dots, but they go on
    // above or under the row.
    let stems = pieces[a..=b + 1]
        .iter()
        .filter(|p| touched[p.0..p.1].iter().any(|t| *t))
        .count();
    (b - a >= 4 && in_time * 10 >= (b - a + 1) * 7 && stems * 4 <= b - a + 2).then_some((a, b + 1))
}

/// Lines found in pieces put together, and those found twice made one.
fn joined(ink: &Ink, level: u8, mut strokes: Vec<Stroke>) -> Vec<Stroke> {
    strokes.sort_by(|a, b| a.from.total_cmp(&b.from));
    let mut out: Vec<Stroke> = Vec::new();
    for s in strokes {
        let near = out.iter_mut().rev().take(400).find(|o| {
            o.kind == s.kind
                && (o.row(s.from) - s.row(s.from)).abs() <= 1.8
                && s.from - o.to <= 10.0
                && (o.lean - s.lean).abs() < 0.06
        });
        let Some(o) = near else {
            out.push(s);
            continue;
        };
        if s.to <= o.to {
            continue;
        }
        if s.from > o.to + 2.0 {
            let gap = Course {
                from: o.to as i32,
                rows: vec![o.row(o.to); (s.from - o.to) as usize + 1],
                lean: 0.0,
                off: 0.0,
            };
            if between(ink, level, &gap, 0, gap.rows.len()) {
                out.push(s);
                continue;
            }
        }
        // The two in one, straight from the start of the first to the end of
        // the second.
        let (first, last) = (o.row(o.from), s.row(s.to));
        let (a, b) = (o.len(), s.len());
        o.thick = (o.thick * a + s.thick * b) / (a + b).max(1.0);
        o.to = s.to;
        o.tied[1] = s.tied[1];
        o.lean = (last - first) / o.len().max(1.0);
        o.at = (first + last) / 2.0;
    }
    out
}

/// The lines along the picture's rows, `shortest` pixels long or more, and
/// with `dashes` the rows of dots and dashes too: nobody writes on those that
/// run down a page, and a hair line that a copier left in pieces looks like
/// them. `None` when it has more lines than any form.
pub(super) fn across(ink: &Ink, level: u8, shortest: f32, dashes: bool) -> Option<Vec<Stroke>> {
    if ink.w < 4 * REACH || ink.h < 4 * THICKEST {
        return Some(Vec::new());
    }
    let soft = smeared(ink.w, &ink.dark, REACH);
    let points = points(ink, &soft)?;
    let mut out = Vec::new();
    for line in followed(points, ink.w, ink.h, SHORTEST, 2) {
        out.extend(measured(ink, level, &line, shortest, dashes));
    }
    // A page of print has loose pieces by the hundred, and they are the first
    // to go; lines past the limit are a hatching.
    let short = |s: &Stroke| s.kind == Kind::Ruled && s.len() < shortest;
    if out.iter().filter(|s| short(s)).count() > MAX_STROKES {
        out.retain(|s| !short(s));
    }
    if out.iter().filter(|s| !short(s)).count() > MAX_STROKES {
        return None;
    }
    let mut out = joined(ink, level, out);
    for s in &mut out {
        if short(s) {
            s.kind = Kind::Short;
        }
    }
    Some(out)
}
