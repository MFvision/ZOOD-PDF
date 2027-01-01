//! What a path keeps when marks lie over it, outline by outline.
//!
//! Words and signatures are also drawn as paths, and such an outline goes
//! with a quarter of it under a mark. A plain shape is no writing but what
//! words stand on or beside: the colour of a table's cell, a rounded button,
//! a rule, a border. Taken out for one word on it, a heading's dark colour
//! left the white words beside it white on white (2027-01-01). So it stays,
//! as what is seen of it round the mark tells all there is to tell; unless a
//! mark hides where it ends, as the end of a bar in a chart: then it is cut
//! off at the mark.
//!
//! Any other outline bigger than a mark on it, such as an arrow or a ribbon
//! behind words, stays too, but for its edges under the mark: there it is
//! drawn straight from where it goes under to where it comes out. All that is
//! seen of it round the mark is as it was, and nothing tells what was under.
use super::walk::{area, bounds, smallest, Rect};

pub(super) type Point = (f32, f32);

/// Outlines told apart in one path, and points kept of all of them; past
/// these a path goes or stays as a whole.
const MAX_OUTLINES: usize = 100_000;
const MAX_POINTS: usize = 400_000;
/// Corners of a plain shape at most, its curves made of short lines.
const MAX_CORNERS: usize = 400;
/// A rest narrower than this, in points, goes with what was cut off it; and
/// a mark that stops this close to an edge covers it all the same.
const LEAST: f32 = 1.0;
const CLOSE: f32 = 0.5;
/// Pairs of outlines looked at to tell a hole from what it is a hole in; past
/// it each has its own fate.
const MAX_PAIRS: usize = 20_000_000;
/// Edges this close to upright or level are: what numbers are rounded to.
const LEVEL: f32 = 0.02;

/// A quarter of `b` is under one of `marks`. A line, which has no area, is
/// given a point of thickness.
pub(super) fn covered(b: &Rect, marks: &[Rect]) -> bool {
    let mut b = *b;
    for (lo, hi) in [(0, 2), (1, 3)] {
        if b[hi] - b[lo] < 1.0 {
            let mid = (b[lo] + b[hi]) / 2.0;
            b[lo] = mid - 0.5;
            b[hi] = mid + 0.5;
        }
    }
    let least = 0.25 * area(&b);
    (marks.iter().filter_map(|m| smallest(m, &b))).any(|o| area(&o) >= least)
}

/// One outline of a path, in the page's space.
struct Outline {
    /// Its first operator among the path's.
    first: usize,
    /// The box round its points, those that bend its curves too.
    around: Rect,
    points: Vec<Point>,
    closed: bool,
}

/// What becomes of one outline.
#[derive(Debug, PartialEq)]
pub(super) enum Fate {
    Stays,
    Goes,
    /// Drawn anew: each line, and whether it is closed.
    Cut(Vec<(Vec<Point>, bool)>),
}

/// The path being built.
#[derive(Default)]
pub(super) struct Sketch {
    outlines: Vec<Outline>,
    /// Operators seen, and points kept.
    operators: usize,
    points: usize,
    /// It cannot be told apart into outlines.
    whole: bool,
}

impl Sketch {
    /// A path operator with its `points` on the page.
    pub fn add(&mut self, operator: &[u8], points: &[Point]) {
        let at = self.operators;
        self.operators += 1;
        if self.whole {
            return;
        }
        if matches!(operator, b"m" | b"re") {
            self.outlines.push(Outline {
                first: at,
                around: [f32::MAX, f32::MAX, f32::MIN, f32::MIN],
                points: Vec::new(),
                closed: operator == b"re",
            });
        }
        let many = self.outlines.len() > MAX_OUTLINES || self.points > MAX_POINTS;
        let Some(last) = self.outlines.last_mut().filter(|_| !many) else {
            self.whole = true;
            return;
        };
        let b = bounds(points);
        let a = last.around;
        last.around = [
            a[0].min(b[0]),
            a[1].min(b[1]),
            a[2].max(b[2]),
            a[3].max(b[3]),
        ];
        let before = last.points.len();
        let from = last.points.last().copied();
        match (operator, points) {
            (b"h", _) => last.closed = true,
            // A line that goes on after `h` starts where the last one did.
            (b"m" | b"re", _) | (b"l", [_]) if !last.closed || operator == b"re" => {
                last.points.extend(points);
            }
            (b"c" | b"v" | b"y", _) if !last.closed => {
                let (a, b, end) = match (operator, points, from) {
                    (b"c", [a, b, end], _) => (*a, *b, *end),
                    (b"v", [b, end], Some(from)) => (from, *b, *end),
                    (b"y", [a, end], _) => (*a, *end, *end),
                    _ => return self.whole = true,
                };
                curve(&mut last.points, from.unwrap_or(a), a, b, end);
            }
            _ => self.whole = true,
        }
        self.points += last.points.len() - before;
    }

    /// Each outline's operators and its fate under `marks`, in a path painted
    /// by drawing along it only (`drawn`) or by filling it; `None` when the
    /// path is to go or stay as a whole.
    pub fn fates(
        &self,
        drawn: bool,
        marks: &[Rect],
    ) -> Option<Vec<(std::ops::Range<usize>, Fate)>> {
        if self.whole {
            return None;
        }
        let ends = (self.outlines.iter().skip(1).map(|o| o.first)).chain([self.operators]);
        let mut fates: Vec<Fate> = (self.outlines.iter())
            .map(|o| o.fate(drawn, marks))
            .collect();
        if !drawn {
            self.holes(&mut fates, marks);
        }
        let parts = self.outlines.iter().zip(ends).map(|(o, end)| o.first..end);
        Some(parts.zip(fates).collect())
    }

    /// A hole goes with what it is a hole in, and never alone: the inside of
    /// a frame with notched corners went, and the frame was filled over the
    /// words in it (the judge of row L68, 2027-01-01).
    fn holes(&self, fates: &mut [Fate], marks: &[Rect]) {
        let goes: Vec<usize> = (0..fates.len())
            .filter(|k| fates[*k] == Fate::Goes)
            .collect();
        let mut left = MAX_PAIRS;
        // What the outline `k` lies in.
        let round = |k: usize, left: &mut usize| -> Option<Vec<usize>> {
            *left = left.checked_sub(self.outlines.len())?;
            let mut found = Vec::new();
            for (i, o) in self.outlines.iter().enumerate() {
                if i != k && o.boxed(&self.outlines[k]) {
                    *left = left.checked_sub(o.points.len())?;
                    if o.holds(&self.outlines[k]) {
                        found.push(i);
                    }
                }
            }
            Some(found)
        };
        for k in goes {
            let Some(within) = round(k, &mut left) else {
                return;
            };
            if within.len() % 2 == 1 {
                // A letter cut out of a plate is a hole that goes, and the
                // plate is whole there.
                let o = &self.outlines[k];
                let under = |m: &Rect| smallest(m, &o.around).map_or(0.0, |r| area(&r));
                let most = marks.iter().map(under).fold(0.0, f32::max);
                let stays = within.iter().any(|i| fates[*i] != Fate::Goes);
                if stays && most < 0.75 * area(&o.around) {
                    fates[k] = o.straightened(false, marks);
                }
                continue;
            }
            let Some(rest) = left.checked_sub(self.outlines.len()) else {
                return;
            };
            left = rest;
            for i in 0..self.outlines.len() {
                let (hole, o) = (&self.outlines[i], &self.outlines[k]);
                if i == k || !o.boxed(hole) || !o.holds(hole) {
                    continue;
                }
                let Some(held) = round(i, &mut left) else {
                    return;
                };
                if held.len() == within.len() + 1 {
                    fates[i] = Fate::Goes;
                }
            }
        }
    }
}

/// The curve from `from` to `end`, as lines short enough that the eye sees a
/// curve: a corner of ten points has a dozen.
fn curve(out: &mut Vec<Point>, from: Point, a: Point, b: Point, end: Point) {
    let long = |p: Point, q: Point| (p.0 - q.0).hypot(p.1 - q.1);
    let length = long(from, a) + long(a, b) + long(b, end);
    let parts = (length.max(0.0).sqrt() * 3.0).clamp(4.0, 64.0) as usize;
    for k in 1..=parts {
        let t = k as f32 / parts as f32;
        let u = 1.0 - t;
        let (i, j, m, n) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
        out.push((
            i * from.0 + j * a.0 + m * b.0 + n * end.0,
            i * from.1 + j * a.1 + m * b.1 + n * end.1,
        ));
    }
}

/// The edges of a closed outline.
fn edges(points: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    let back = points.last().zip(points.first());
    (points.array_windows().map(|[a, b]| (*a, *b))).chain(back.map(|(a, b)| (*a, *b)))
}

impl Outline {
    fn fate(&self, drawn: bool, marks: &[Rect]) -> Fate {
        let much = covered(&self.around, marks);
        if !much && !marks.iter().any(|m| smallest(m, &self.around).is_some()) {
            return Fate::Stays;
        }
        if !self.plain() {
            return if much && !self.stands_out(marks) {
                Fate::Goes
            } else {
                self.straightened(drawn, marks)
            };
        }
        if !much {
            return Fate::Stays;
        }
        let mut lines = vec![(self.points.clone(), self.closed || !drawn)];
        let mut b = bounds(&self.points);
        let mut cut = false;
        for m in marks {
            // The ends of the shape that the mark hides: it lies over all of
            // it from side to side there.
            let over = |k: usize| m[k] <= b[k] + CLOSE && m[k + 2] >= b[k + 2] - CLOSE;
            for (k, across) in [(0, over(1)), (1, over(0))] {
                let apart = m[k] >= b[k + 2] || m[k + 2] <= b[k];
                if !across || apart || b[k] > b[k + 2] {
                    continue;
                }
                let (low, high) = (m[k] <= b[k] + CLOSE, m[k + 2] >= b[k + 2] - CLOSE);
                let (at, above) = match (low, high) {
                    (true, true) => return Fate::Goes,
                    (true, false) => (m[k + 2], true),
                    (false, true) => (m[k], false),
                    _ => continue,
                };
                let rest = if above { b[k + 2] - at } else { at - b[k] };
                if rest < LEAST {
                    return Fate::Goes;
                }
                cut = true;
                b[if above { k } else { k + 2 }] = at;
                lines = (lines.into_iter())
                    .flat_map(|(line, closed)| beside(line, closed, drawn, k, at, above))
                    .collect();
            }
        }
        if cut {
            Fate::Cut(lines)
        } else {
            Fate::Stays
        }
    }

    /// It is no letter under a mark: each mark that covers much of it, it
    /// leaves on every side, or far out on two; or no edge of it is under one.
    fn stands_out(&self, marks: &[Rect]) -> bool {
        let b = &self.around;
        (marks.iter().filter(|m| covered(b, &[**m]))).all(|m| {
            let out = |k: usize| m[k] > b[k] + CLOSE && m[k + 2] < b[k + 2] - CLOSE;
            let far = |k: usize| out(k) && b[k + 2] - b[k] >= 2.0 * (m[k + 2] - m[k]);
            out(0) && out(1) || far(0) || far(1) || !self.runs_under(m)
        })
    }

    /// An edge of it is under `mark`, not only along its rim.
    fn runs_under(&self, mark: &Rect) -> bool {
        let m = [
            mark[0] + CLOSE,
            mark[1] + CLOSE,
            mark[2] - CLOSE,
            mark[3] - CLOSE,
        ];
        let last = self
            .closed
            .then(|| self.points.last().zip(self.points.first()))
            .flatten();
        (self.points.array_windows().map(|[a, b]| (*a, *b)))
            .chain(last.map(|(a, b)| (*a, *b)))
            .any(|(a, b)| under(a, b, &m).is_some())
    }

    /// It turns or ends under `mark`: an edge that only passes, seen on both
    /// sides of it, tells nothing more there.
    fn turns_under(&self, m: &Rect) -> bool {
        self.points.iter().any(|p| {
            p.0 > m[0] + CLOSE && p.0 < m[2] - CLOSE && p.1 > m[1] + CLOSE && p.1 < m[3] - CLOSE
        })
    }

    /// With its edges under the marks drawn straight, or not at all when it
    /// is only `drawn` along.
    fn straightened(&self, drawn: bool, marks: &[Rect]) -> Fate {
        let mut lines = vec![(self.points.clone(), self.closed || !drawn)];
        let mut cut = false;
        for m in marks {
            if smallest(m, &self.around).is_some() && self.turns_under(m) {
                cut = true;
                lines = (lines.into_iter())
                    .flat_map(|(line, closed)| round_mark(line, closed, drawn, m))
                    .collect();
            }
        }
        match (cut, lines.is_empty()) {
            (false, _) => Fate::Stays,
            (true, true) => Fate::Goes,
            _ => Fate::Cut(lines),
        }
    }

    /// The box of `o` is in its own.
    fn boxed(&self, o: &Outline) -> bool {
        let (a, b) = (&self.around, &o.around);
        a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3] && a != b
    }

    /// It lies round the start of `o`.
    fn holds(&self, o: &Outline) -> bool {
        let Some(&(x, y)) = o.points.first() else {
            return false;
        };
        let over = |(a, b): &(Point, Point)| {
            (a.1 <= y) != (b.1 <= y) && a.0 + (y - a.1) / (b.1 - a.1) * (b.0 - a.0) > x
        };
        edges(&self.points).filter(over).count() % 2 == 1
    }

    /// A line or a box along the page, or one outline without a dent.
    fn plain(&self) -> bool {
        if self.points.len() > MAX_CORNERS {
            return false;
        }
        let level = |(a, b): (Point, Point)| (a.0 - b.0).abs() < LEVEL || (a.1 - b.1).abs() < LEVEL;
        let along = self.points.len() < 6 && edges(&self.points).all(level);
        along || self.without_a_dent()
    }

    /// Closed, and turning one way all round: once, so it does not cross
    /// itself either.
    fn without_a_dent(&self) -> bool {
        let ends = self.points.first().zip(self.points.last());
        let meets = ends.is_some_and(|(a, b)| (a.0 - b.0).hypot(a.1 - b.1) < LEVEL);
        if !(self.closed || meets) {
            return false;
        }
        let ways: Vec<Point> = edges(&self.points)
            .map(|(a, b)| (b.0 - a.0, b.1 - a.1))
            .filter(|w| w.0.hypot(w.1) >= LEVEL)
            .collect();
        let mut turned = 0.0f32;
        let (mut left, mut right) = (false, false);
        for (k, w) in ways.iter().enumerate() {
            let next = ways[(k + 1) % ways.len()];
            let turn = (w.0 * next.1 - w.1 * next.0).atan2(w.0 * next.0 + w.1 * next.1);
            turned += turn;
            left |= turn > 0.03;
            right |= turn < -0.03;
        }
        ways.len() > 2 && left != right && turned.abs() < 1.5 * std::f32::consts::TAU
    }
}

/// The part of the line from `a` to `b` that is in `r`, by how far along it is.
fn under(a: Point, b: Point, r: &Rect) -> Option<(f32, f32)> {
    let (mut from, mut to) = (0.0f32, 1.0f32);
    for (start, step, low, high) in [(a.0, b.0 - a.0, r[0], r[2]), (a.1, b.1 - a.1, r[1], r[3])] {
        if step.abs() < 1e-6 {
            if start <= low || start >= high {
                return None;
            }
            continue;
        }
        let (s, e) = ((low - start) / step, (high - start) / step);
        from = from.max(s.min(e));
        to = to.min(s.max(e));
    }
    (to - from > 1e-6).then_some((from, to))
}

/// A line without what the mark `m` lies over. A closed one that is filled
/// goes straight from where it went under to where it came out: that way is
/// under the mark too, so the same is filled all round it as before. One that
/// is `drawn` is open there.
fn round_mark(line: Vec<Point>, closed: bool, drawn: bool, m: &Rect) -> Vec<(Vec<Point>, bool)> {
    let hidden = |p: &Point| p.0 > m[0] && p.0 < m[2] && p.1 > m[1] && p.1 < m[3];
    let mut line = line;
    if closed {
        let out = line.iter().position(|p| !hidden(p)).unwrap_or(0);
        line.rotate_left(out);
        line.extend(line.first().copied());
    }
    let mut parts: Vec<Vec<Point>> = Vec::new();
    let mut part: Vec<Point> = (line.first().copied().filter(|p| !hidden(p)))
        .into_iter()
        .collect();
    let mut met = false;
    for [a, b] in line.array_windows() {
        let passes = !hidden(a) && !hidden(b);
        if let Some((from, to)) = under(*a, *b, m).filter(|_| !passes) {
            let at = |t: f32| (a.0 + t * (b.0 - a.0), a.1 + t * (b.1 - a.1));
            met = true;
            if from > 0.0 {
                part.push(at(from));
            }
            if drawn && !part.is_empty() {
                parts.push(std::mem::take(&mut part));
            }
            if to < 1.0 {
                part.push(at(to));
            }
        }
        if !hidden(b) {
            part.push(*b);
        }
    }
    if !met {
        // Closed as it was.
        line.truncate(line.len() - usize::from(closed));
        return vec![(line, closed)];
    }
    if closed && !drawn && part.len() > 1 && part.first() == part.last() {
        part.pop();
    }
    parts.push(part);
    (parts.into_iter().filter(|p| p.len() > 1))
        .map(|p| (p, closed && !drawn))
        .collect()
}

/// What of a line is on one side of `at` on the `axis`: above it or below. A
/// closed one that is filled stays closed; one that is `drawn` is open where
/// it was cut.
fn beside(
    line: Vec<Point>,
    closed: bool,
    drawn: bool,
    axis: usize,
    at: f32,
    above: bool,
) -> Vec<(Vec<Point>, bool)> {
    let of = |p: &Point| if axis == 0 { p.0 } else { p.1 };
    let inside = |p: &Point| if above { of(p) >= at } else { of(p) <= at };
    if line.iter().all(inside) {
        return vec![(line, closed)];
    }
    let crossing = |a: &Point, b: &Point| -> Point {
        let t = (at - of(a)) / (of(b) - of(a));
        if axis == 0 {
            (at, a.1 + t * (b.1 - a.1))
        } else {
            (a.0 + t * (b.0 - a.0), at)
        }
    };
    // A closed line is walked from a point that is cut off, so that no part
    // of it is met in two halves.
    let mut line = line;
    if closed {
        let out = line.iter().position(|p| !inside(p)).unwrap_or(0);
        line.rotate_left(out);
        line.extend(line.first().copied());
    }
    let mut parts: Vec<Vec<Point>> = Vec::new();
    let mut part: Vec<Point> = line.first().copied().filter(inside).into_iter().collect();
    for [a, b] in line.array_windows() {
        if inside(a) != inside(b) {
            part.push(crossing(a, b));
        }
        if inside(b) {
            part.push(*b);
        } else if drawn || !closed {
            parts.push(std::mem::take(&mut part));
        }
    }
    parts.push(part);
    (parts.into_iter().filter(|p| p.len() > 1))
        .map(|p| (p, closed && !drawn))
        .collect()
}
