//! Shaded areas: a dark heading, a tinted box to write in, white boxes on a
//! tinted panel. Many forms draw no line round what they shade, and a person
//! sees a box all the same, so where the shade begins and ends is a side of
//! it as a ruled line is.
//!
//! `paper::ink` takes a wide shaded area for paper, to read what is written
//! on it. Here the page keeps its shades, at half its size: a shaded area is
//! never small, and four pixels in one have half the grain.
use super::paper::{straightened, turned_over};
use super::strokes::{course, followed, middle, runs, smeared, Kind, Point, Stroke, NONE};
use super::{Grey, Line, DENSITY};

/// How dark the page's paper is here, of 255: what is lighter has room under
/// it.
pub(super) const PAPER: u8 = 30;
/// Pixels averaged on either side of a point, along an edge.
const REACH: usize = 5;
/// How many pixels deep a shaded area is at least: the two sides of boxes that
/// nearly touch are a dark band too.
const DEEP: usize = 7;
/// Points on edges read at most, and edges kept: past it the picture is a
/// photograph or a pattern, and its shades close nothing.
const MAX_POINTS: usize = 400_000;
const MAX_EDGES: usize = 2000;
/// About a word's length, in pixels.
const WORD: usize = 24;
/// The least step from light to dark that is an edge.
const LEAST: f32 = 8.0;

/// The page at half its size, in pixels of two by two: how dark it is against
/// the paper most of it is.
pub(super) struct Shades {
    page: Plane,
    /// The same with its rows and columns changed over.
    over: Plane,
}

struct Plane {
    w: usize,
    h: usize,
    dark: Vec<u8>,
}

/// Where a shaded area begins or ends, in points from the page's middle.
pub(super) struct Edge {
    horizontal: bool,
    at: f32,
    from: f32,
    to: f32,
    lean: f32,
}

impl Edge {
    /// As a line of a page whose middle is at `middle`.
    pub fn moved(&self, middle: [f32; 2]) -> Line {
        let [x, y] = middle;
        let (along, over) = if self.horizontal { (x, y) } else { (y, x) };
        Line {
            horizontal: self.horizontal,
            at: self.at + over,
            from: self.from + along,
            to: self.to + along,
            lean: self.lean,
            thick: 0.0,
            edge: true,
            tied: [false; 2],
        }
    }
}

impl Shades {
    /// The page turned back by `angle` degrees; `paper` is how light most of
    /// it is.
    pub fn of(grey: &Grey, paper: u8, angle: f32) -> Shades {
        let (w, h) = (grey.width / 2, grey.height / 2);
        // The darkness for each sum of four pixels.
        let part = f32::from(255 - PAPER) / (4.0 * f32::from(paper.max(1)));
        let darkness: Vec<u8> = (0..=4 * 255)
            .map(|sum| (255.0 - (sum as f32 * part).min(255.0)).round() as u8)
            .collect();
        let mut dark = Vec::with_capacity(w * h);
        for rows in grey.pixels.chunks_exact(grey.width * 2).take(h) {
            let (up, down) = rows.split_at(grey.width);
            let pairs = up.as_chunks::<2>().0.iter().zip(down.as_chunks::<2>().0);
            dark.extend(pairs.map(|(a, b)| {
                let sum: usize = a.iter().chain(b).map(|v| usize::from(*v)).sum();
                darkness.get(sum).copied().unwrap_or(0)
            }));
        }
        let (w, h, dark) = if angle == 0.0 {
            (w, h, dark)
        } else {
            straightened(w, h, &dark, angle, PAPER)
        };
        let over = Plane {
            w: h,
            h: w,
            dark: turned_over(w, h, &dark),
        };
        Shades {
            page: Plane { w, h, dark },
            over,
        }
    }

    /// How dark each square of `side` pixels of the page in full is, and how
    /// far that varies within it: `count` squares, `columns` in a row, of a
    /// page of this size with the same middle.
    pub fn squares(
        &self,
        size: [usize; 2],
        side: usize,
        columns: usize,
        count: usize,
    ) -> (Vec<u8>, Vec<u8>) {
        let half = side as i32 / 2;
        let [left, top] = self.page.off(size).map(|off| off.round() as i32);
        let square = |i: usize| {
            let (x, y) = (
                left + (i % columns.max(1)) as i32 * half,
                top + (i / columns.max(1)) as i32 * half,
            );
            let (mut sum, mut least, mut most) = (0u32, 255u8, 0u8);
            for (dx, dy) in (0..half * half).map(|k| (k % half, k / half)) {
                let v = self.page.at(x + dx, y + dy);
                sum += u32::from(v);
                (least, most) = (least.min(v), most.max(v));
            }
            ((sum / (half * half).max(1) as u32) as u8, most - least)
        };
        (0..count).map(square).unzip()
    }

    /// Whether a line found in the page in full is drawn. Along the side of a
    /// shaded area the paper's level changes from one to the other, and what
    /// that leaves looks like a faint line. `size` is of the picture it was
    /// found in, `noise` how much its paper wavers; `down` lines are found in
    /// the page turned over.
    pub fn drawn(&self, line: &Stroke, size: [usize; 2], noise: f32, down: bool) -> bool {
        let plane = if down { &self.over } else { &self.page };
        line.kind == Kind::Dotted || plane.stands_out(line, size, noise)
    }

    /// Where shaded areas begin and end, across the page and down it, that
    /// are so many points long or more. `noise` is how much bare paper wavers
    /// on the page in full.
    pub fn edges(&self, noise: f32, across: f32, down: f32) -> Vec<Edge> {
        let mut out = self.page.along_rows(noise, across, true);
        out.extend(self.over.along_rows(noise, down, false));
        if out.len() > MAX_EDGES {
            out.clear();
        }
        out
    }
}

impl Plane {
    fn at(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x as usize >= self.w || y as usize >= self.h {
            return PAPER;
        }
        self.dark
            .get(y as usize * self.w + x as usize)
            .copied()
            .unwrap_or(PAPER)
    }

    /// Pixels here from the left edge and the top of a page in full, `size`
    /// pixels large with the same middle.
    fn off(&self, size: [usize; 2]) -> [f32; 2] {
        let off = |own: usize, full: usize| ((2 * own) as f32 - full as f32) / 4.0;
        [off(self.w, size[0]), off(self.h, size[1])]
    }

    /// Whether a line is darker than what is on either side of it.
    fn stands_out(&self, line: &Stroke, size: [usize; 2], noise: f32) -> bool {
        let [left, top] = self.off(size);
        let (from, to) = ((line.from / 2.0) as i32, (line.to / 2.0) as i32);
        // The darkness along the line, so many rows off it.
        let along = |by: i32| {
            (from..to).map(move |x| {
                let row = (line.row(2.0 * x as f32 + 0.5) + 0.5) / 2.0 - 0.5 + top;
                self.at(x + left.round() as i32, row.round() as i32 + by)
            })
        };
        // A worn line can be all gaps. A short piece is whole, or it is a
        // speck on a tinted ground.
        let short = to - from < 2 * WORD as i32;
        let dark = |by: i32| {
            let mut v: Vec<f32> = along(by).map(f32::from).collect();
            if short {
                middle(&mut v)
            } else {
                v.iter().sum::<f32>() / v.len().max(1) as f32
            }
        };
        // Letters stand over a line, but not over most of it; and past the
        // other line of a double one there is paper again.
        let next = (line.thick / 4.0 + 1.5).round() as i32;
        let beside = |way: i32| {
            let ground = |by: i32| {
                let mut v: Vec<f32> = along(way * by)
                    .zip(along(way * (by + 1)))
                    .map(|(a, b)| (f32::from(a) + f32::from(b)) / 2.0)
                    .collect();
                middle(&mut v)
            };
            ground(next).min(ground(next + 3))
        };
        let (over, under) = (beside(-1), beside(1));
        let own = [-1, 0, 1].map(dark).into_iter().fold(0.0f32, f32::max);
        // What grain alone makes of so many points, three times over.
        let grain = 1.5 * noise / ((to - from).max(1) as f32).sqrt();
        own - over.max(under) >= 1.5 + grain + 0.1 * (over - under).abs()
    }

    fn along_rows(&self, noise: f32, shortest: f32, horizontal: bool) -> Vec<Edge> {
        let (w, h) = (self.w, self.h);
        let shortest = shortest * DENSITY / 2.0;
        if w < 4 * REACH || h < 3 * DEEP {
            return Vec::new();
        }
        let soft = smeared(w, &self.dark, REACH);
        let least = (2.0 * LEAST.max(1.2 * noise)) as i32;
        // Those that are darker under the edge, and over it.
        let mut found: [Vec<Point>; 2] = Default::default();
        for y in DEEP..h - DEEP {
            let row = |y: usize| &soft[y * w..(y + 1) * w];
            let near = [y - 3, y - 2, y - 1, y, y + 1, y + 2].map(row);
            let far = [y - DEEP, y + DEEP - 1].map(row);
            for x in 0..w {
                let [a, b, c, d, e, f] = near.map(|row| i32::from(row[x]));
                let step = d + e - b - c;
                if step.abs() < least {
                    continue;
                }
                // Where it is steepest, with even ground on the light side,
                // and nearly as dark a one on the other for more than the
                // thickness of a line. A label can stand there, darker still.
                let (before, after) = (c + d - a - b, e + f - c - d);
                let [up, down] = far.map(|row| i32::from(row[x]));
                let (light, next, dark, deep) = if step > 0 {
                    (b, a, e, down)
                } else {
                    (e, f, b, up)
                };
                let ground = (light - next).abs() * 5 <= step.abs()
                    && (deep - light) * 5 >= (dark - light) * 3;
                if before.abs() > step.abs() || after.abs() >= step.abs() || !ground {
                    continue;
                }
                let lean = (after.abs() - before.abs()) as f32 / (2 * step.abs()) as f32;
                found[usize::from(step < 0)].push(Point {
                    x: x as u32,
                    y: y as f32 - 0.5 + lean.clamp(-0.5, 0.5),
                    thick: 0.0,
                    before: NONE,
                });
            }
            if found.iter().any(|f| f.len() > MAX_POINTS) {
                return Vec::new();
            }
        }
        let mut out = Vec::new();
        for (points, darker_below) in found.into_iter().zip([true, false]) {
            for line in followed(points, w, h, shortest, 1) {
                out.extend(self.edge(noise, &line, shortest, darker_below, horizontal));
            }
        }
        out
    }

    /// An edge, when that is what a followed line is: the page steps from
    /// light to dark along nearly all of it. The rounded tops of a row of
    /// letters do not.
    fn edge(
        &self,
        noise: f32,
        line: &[Point],
        shortest: f32,
        darker_below: bool,
        horizontal: bool,
    ) -> Option<Edge> {
        let course = course(line)?;
        // The shade on either side, a pixel off the edge.
        let sides: Vec<(f32, f32)> = (course.from..)
            .zip(&course.rows)
            .map(|(x, row)| {
                let y = row.floor() as i32;
                let two = |a: i32, b: i32| f32::from(self.at(x, a)) + f32::from(self.at(x, b));
                (two(y - 2, y - 1) / 2.0, two(y + 2, y + 3) / 2.0)
            })
            .collect();
        let way = if darker_below { 1.0 } else { -1.0 };
        let steps: Vec<f32> = sides.iter().map(|(a, b)| way * (b - a)).collect();
        let usual = middle(&mut steps.clone());
        if usual < LEAST.max(1.5 * noise) {
            return None;
        }
        let on: Vec<bool> = steps.iter().map(|s| *s >= 0.5 * usual).collect();
        let mut stretches: Vec<(usize, usize)> = Vec::new();
        for (a, b) in runs(&on) {
            match stretches.last_mut() {
                Some(last) if a - last.1 <= 2 => last.1 = b,
                _ => stretches.push((a, b)),
            }
        }
        let (a, b) = stretches.into_iter().max_by_key(|(a, b)| b - a)?;
        let length = (b - a) as f32;
        let stepped = on.get(a..b)?.iter().filter(|v| **v).count() as f32;
        // Letters come and go along their row; a shade and paper do not, or
        // slowly, where a shadow lies over them.
        let along = sides.get(a..b)?;
        let spread = |of: &dyn Fn(&(f32, f32)) -> f32| {
            let of_piece = |piece: &[(f32, f32)]| {
                let mut v: Vec<f32> = piece.iter().map(of).collect();
                v.sort_by(f32::total_cmp);
                let at = |share: usize| v.get(v.len() * share / 10).copied().unwrap_or(0.0);
                at(9) - at(1)
            };
            middle(&mut along.chunks(WORD).map(of_piece).collect::<Vec<_>>())
        };
        let most = (0.6 * usual).max(1.4 * noise);
        if spread(&|s| s.0) > most || spread(&|s| s.1) > most {
            return None;
        }
        // Both planes have the same middle. A pixel's middle is half a pixel
        // from its start.
        let (along, over) = (self.w as f32 / 2.0, self.h as f32 / 2.0);
        let points = |px: f32| 2.0 * px / DENSITY;
        (length >= shortest && stepped >= 0.9 * length).then(|| Edge {
            horizontal,
            at: points(course.rows.get((a + b) / 2).copied().unwrap_or(0.0) + 0.5 - over),
            from: points((course.from + a as i32) as f32 - along),
            to: points((course.from + b as i32) as f32 - along),
            lean: course.lean,
        })
    }
}
