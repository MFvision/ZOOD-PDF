//! What is painted with a pattern, for the walker: where a shape lets a
//! pattern be seen, and which places of the pattern's cell a mark covers.
//!
//! A tiling pattern is a small drawing of its own, its cell, repeated as the
//! colour of a shape. A browser prints a picture with round corners, and a
//! page's background, as one. The black box covered it and the picture stayed
//! whole in the file (bug L91, 2027-01-01). A cell is one drawing for all the
//! places it is repeated in: a part taken out of it goes in all of them. So
//! when some repeat of it is seen whole, clear of every mark, the pattern is
//! left as it is: what the mark covers stands beside it for all to see, and
//! a page's background would otherwise be full of holes. Anything else has
//! every place a mark covers taken out of a copy of the cell.
//!
//! Limits: what is painted over a background later (a white panel) is not
//! known here, and counts as seen.
use std::collections::BTreeSet;
use std::ops::Range;
use std::rc::Rc;

use lopdf::{Dictionary, Document, Object};

use super::samples::resolve;
use super::walk::{bounds, Marks, Rect};
use crate::text_walk::Matrix;

/// Corners of one outline kept at most; past it only its box is known.
const MAX_CORNERS: usize = 4_096;
/// Straight lines a curve is followed in.
const CURVE_STEPS: usize = 8;
/// Clips inside one another followed one by one; past it only their box is.
const MAX_CLIPS: usize = 64;
/// Lines looked at for one page to find a repeat that is seen whole.
pub(super) const MAX_LOOKS: usize = 20_000_000;
/// Places of a cell under marks told apart; past it the whole cell goes.
const MAX_PLACES: i64 = 2_000;
/// Two places nearer than this, in points, are one.
const NEAR: f32 = 0.05;

/// A path as it is drawn on the page: closed outlines, curves as lines.
#[derive(Clone, Default)]
pub(super) struct Outline {
    rings: Vec<Vec<(f32, f32)>>,
    corners: usize,
    /// It has more corners than are kept, or is not a path at all.
    unknown: bool,
}

impl Outline {
    /// One path operator with its `numbers`, drawn under `ctm`.
    pub fn add(&mut self, operator: &[u8], numbers: &[f32], ctm: Matrix) {
        let p = |k: usize| ctm.apply(numbers[2 * k], numbers[2 * k + 1]);
        let last = self.rings.last().and_then(|r| r.last()).copied();
        match (operator, numbers.len()) {
            (b"m", 2) => self.rings.push(vec![p(0)]),
            (b"l", 2) => self.to(p(0)),
            (b"c", 6) => self.curve(last.unwrap_or(p(0)), p(0), p(1), p(2)),
            (b"v", 4) => {
                let from = last.unwrap_or(p(0));
                self.curve(from, from, p(0), p(1));
            }
            (b"y", 4) => self.curve(last.unwrap_or(p(0)), p(0), p(1), p(1)),
            (b"re", 4) => {
                let [x, y, w, h] = [numbers[0], numbers[1], numbers[2], numbers[3]];
                self.rings.push(
                    [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
                        .map(|(x, y)| ctm.apply(x, y))
                        .into(),
                );
                self.corners += 4;
            }
            (b"h", _) => {
                // What follows without a new start goes on from this one's.
                if let Some(start) = self.rings.last().and_then(|r| r.first()).copied() {
                    self.rings.push(vec![start]);
                }
            }
            _ => self.unknown = true,
        }
        self.corners += 1;
        if self.corners > MAX_CORNERS {
            self.unknown = true;
            self.rings.clear();
        }
    }

    fn to(&mut self, at: (f32, f32)) {
        match self.rings.last_mut() {
            Some(ring) => ring.push(at),
            None => self.rings.push(vec![at]),
        }
    }

    fn curve(&mut self, a: (f32, f32), b: (f32, f32), c: (f32, f32), d: (f32, f32)) {
        for k in 1..=CURVE_STEPS {
            let t = k as f32 / CURVE_STEPS as f32;
            let u = 1.0 - t;
            let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
            let mix = |a: f32, b: f32, c: f32, d: f32| w[0] * a + w[1] * b + w[2] * c + w[3] * d;
            self.to((mix(a.0, b.0, c.0, d.0), mix(a.1, b.1, c.1, d.1)));
        }
        self.corners += CURVE_STEPS;
    }

    /// All of `r` lies inside: no line of it crosses `r`, and its middle is
    /// inside by both of the rules a path can be filled by.
    fn holds(&self, r: &Rect) -> bool {
        if self.unknown {
            return false;
        }
        let r = [r[0] + NEAR, r[1] + NEAR, r[2] - NEAR, r[3] - NEAR];
        let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
        let (mut crossings, mut winding) = (0usize, 0i32);
        for ring in self.rings.iter().filter(|ring| ring.len() > 2) {
            for (k, a) in ring.iter().enumerate() {
                let b = &ring[(k + 1) % ring.len()];
                if crosses(*a, *b, &r) {
                    return false;
                }
                if (a.1 <= cy) != (b.1 <= cy) && a.0 + (cy - a.1) / (b.1 - a.1) * (b.0 - a.0) > cx {
                    crossings += 1;
                    winding += if b.1 > a.1 { 1 } else { -1 };
                }
            }
        }
        crossings % 2 == 1 && winding != 0
    }
}

/// Some of the line from `a` to `b` is in `r`.
fn crosses(a: (f32, f32), b: (f32, f32), r: &Rect) -> bool {
    let (mut from, mut to) = (0.0f32, 1.0f32);
    for (start, step, lo, hi) in [(a.0, b.0 - a.0, r[0], r[2]), (a.1, b.1 - a.1, r[1], r[3])] {
        if step.abs() < 1e-9 {
            if start < lo || start > hi {
                return false;
            }
            continue;
        }
        let (t0, t1) = ((lo - start) / step, (hi - start) / step);
        from = from.max(t0.min(t1));
        to = to.min(t0.max(t1));
    }
    from <= to
}

/// What a shape is cut to: clips inside one another.
pub(super) struct Clip {
    outline: Outline,
    under: Option<Rc<Clip>>,
    /// The box of them all together.
    pub seen: Rect,
    depth: usize,
}

impl Clip {
    /// `outline`, whose box is `within`, inside the clip in force.
    pub fn inside(under: Option<Rc<Clip>>, outline: Outline, within: Rect) -> Rc<Clip> {
        let seen = under.as_ref().map_or(within, |c| both(&c.seen, &within));
        let depth = under.as_ref().map_or(0, |c| c.depth + 1);
        // Never one in another without end: letting go of them would not end either.
        if depth >= MAX_CLIPS {
            return Rc::new(Clip {
                outline: Outline {
                    unknown: true,
                    ..Outline::default()
                },
                under: None,
                seen,
                depth: 0,
            });
        }
        Rc::new(Clip {
            outline,
            under,
            seen,
            depth,
        })
    }

    pub fn rect(under: Option<Rc<Clip>>, r: Rect) -> Rc<Clip> {
        let mut outline = Outline::default();
        outline.add(
            b"re",
            &[r[0], r[1], r[2] - r[0], r[3] - r[1]],
            Matrix::IDENTITY,
        );
        Self::inside(under, outline, r)
    }

    fn corners(&self) -> usize {
        self.outline.corners + self.under.as_ref().map_or(0, |c| c.corners())
    }

    fn holds(&self, r: &Rect) -> bool {
        self.outline.holds(r) && self.under.as_ref().is_none_or(|c| c.holds(r))
    }
}

/// What two boxes share; upside down when that is nothing.
pub(super) fn both(a: &Rect, b: &Rect) -> Rect {
    [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ]
}

/// How a pattern's cell stands on the page.
struct Cell {
    /// The first cell's box on the page.
    at: Rect,
    /// The same in the pattern's own space.
    own: Rect,
    matrix: Matrix,
    back: Matrix,
    step: (f32, f32),
}

impl Cell {
    /// The shift on the page of the repeat `i` across and `j` up.
    fn shift(&self, i: i64, j: i64) -> (f32, f32) {
        self.matrix
            .apply_vector(i as f32 * self.step.0, j as f32 * self.step.1)
    }

    /// The repeat `i` across and `j` up is all in `area`, a box on the page.
    fn is_in(&self, area: &Rect, i: i64, j: i64) -> bool {
        let (dx, dy) = self.shift(i, j);
        self.at[0] + dx >= area[0] - NEAR
            && self.at[1] + dy >= area[1] - NEAR
            && self.at[2] + dx <= area[2] + NEAR
            && self.at[3] + dy <= area[3] + NEAR
    }

    /// Every repeat that reaches into `r` is all in `area`.
    fn whole_under(&self, r: &Rect, area: &Rect) -> bool {
        let reaches = |i: i64, j: i64| {
            let (dx, dy) = self.shift(i, j);
            self.at[0] + dx < r[2] - NEAR
                && self.at[2] + dx > r[0] + NEAR
                && self.at[1] + dy < r[3] - NEAR
                && self.at[3] + dy > r[1] + NEAR
        };
        let (across, up) = self.repeats(r);
        let count = (across.end - across.start).saturating_mul(up.end - up.start);
        count <= MAX_PLACES
            && up
                .flat_map(|j| across.clone().map(move |i| (i, j)))
                .all(|(i, j)| !reaches(i, j) || self.is_in(area, i, j))
    }

    /// The repeats that may reach into `r`, a box on the page.
    fn repeats(&self, r: &Rect) -> (Range<i64>, Range<i64>) {
        let b = bounds(
            &[(r[0], r[1]), (r[2], r[1]), (r[2], r[3]), (r[0], r[3])]
                .map(|(x, y)| self.back.apply(x, y)),
        );
        let range = |lo: f32, hi: f32, from: f32, to: f32, step: f32| {
            let first = ((lo - to) / step).floor().max(-1e9) as i64;
            let last = ((hi - from) / step).ceil().min(1e9) as i64;
            first..last.max(first) + 1
        };
        (
            range(b[0], b[2], self.own[0], self.own[2], self.step.0),
            range(b[1], b[3], self.own[1], self.own[3], self.step.1),
        )
    }
}

/// A tiling pattern a stream paints with, and what is known of it so far.
pub(super) struct Tiling {
    /// The object it is, if it is one of its own.
    pub id: Option<lopdf::ObjectId>,
    pub stream: lopdf::Stream,
    cell: Option<Cell>,
    pub matrix: Matrix,
    /// The operators that choose it: each whole, and the name in it.
    pub chosen: Vec<(Range<usize>, Range<usize>)>,
    /// The sequences of marked content that a part of it under a mark is
    /// painted in.
    pub inside: BTreeSet<usize>,
    /// What of it marks cover, on the page.
    under: Vec<Rect>,
    /// There are more of them than are kept.
    lost: bool,
    /// A place of it that a mark covers is in a repeat that the shape painted
    /// with it cuts off, or may: what lies beside the mark there is not seen.
    pub cut: bool,
    /// A repeat of it is seen whole, clear of every mark.
    open: bool,
    /// Something is painted with it, and something was that is taken out.
    pub painted: bool,
    pub taken_out: bool,
}

impl Tiling {
    /// The pattern `held` by the resources of a stream drawn under `base`,
    /// if it is a tiling one.
    pub fn read(doc: &Document, held: &Object, base: Matrix) -> Option<Tiling> {
        let Object::Stream(stream) = resolve(doc, held) else {
            return None;
        };
        let numbers = |key: &[u8]| numbers(doc, &stream.dict, key);
        let own = match numbers(b"Matrix").as_deref() {
            Some(&[a, b, c, d, e, f]) => Matrix([a, b, c, d, e, f]),
            _ => Matrix::IDENTITY,
        };
        let matrix = own.then(base);
        let step = |key: &[u8]| {
            let v = resolve(doc, stream.dict.get(key).ok()?);
            super::num(v).map(f32::abs).filter(|v| *v > 0.0)
        };
        let cell = (|| {
            let b = numbers(b"BBox").filter(|b| b.len() == 4)?;
            let own = bounds(&[(b[0], b[1]), (b[2], b[3])]);
            let at = bounds(
                &[(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])]
                    .map(|(x, y)| matrix.apply(x, y)),
            );
            at.iter().all(|v| v.is_finite()).then_some(())?;
            Some(Cell {
                at,
                own,
                matrix,
                back: matrix.invert()?,
                step: (step(b"XStep")?, step(b"YStep")?),
            })
        })();
        Some(Tiling {
            id: held.as_reference().ok(),
            stream: stream.clone(),
            cell,
            matrix,
            chosen: Vec::new(),
            inside: BTreeSet::new(),
            under: Vec::new(),
            lost: false,
            cut: false,
            open: false,
            painted: false,
            taken_out: false,
        })
    }

    /// Something whose box is `area` is painted with it, cut to `clip`. Its
    /// `outline` is given when all inside it is painted and seen.
    pub fn paint(
        &mut self,
        area: &Rect,
        outline: Option<&Outline>,
        clip: Option<&Rc<Clip>>,
        marks: &Marks,
        looks: &mut usize,
    ) {
        let area = clip.map_or(*area, |c| both(&c.seen, area));
        for m in marks.boxes.iter() {
            let r = both(m, &area);
            if r[2] > r[0] && r[3] > r[1] && !self.under.contains(&r) {
                if self.under.len() as i64 >= MAX_PLACES {
                    self.lost = true;
                    break;
                }
                self.under.push(r);
                let whole = |cell: &Cell| cell.whole_under(&r, &area);
                self.cut |= outline.is_none() || !self.cell.as_ref().is_some_and(whole);
            }
        }
        let (Some(outline), Some(cell)) = (outline, &self.cell) else {
            return;
        };
        if self.open {
            return;
        }
        let cost = 1 + outline.corners + clip.map_or(0, |c| c.corners());
        let (across, up) = cell.repeats(&area);
        for j in up {
            for i in across.clone() {
                if *looks < cost {
                    return;
                }
                *looks -= cost;
                let (dx, dy) = cell.shift(i, j);
                let at = [
                    cell.at[0] + dx,
                    cell.at[1] + dy,
                    cell.at[2] + dx,
                    cell.at[3] + dy,
                ];
                let inside = at[0] >= area[0] - NEAR
                    && at[1] >= area[1] - NEAR
                    && at[2] <= area[2] + NEAR
                    && at[3] <= area[3] + NEAR;
                if inside
                    && !marks.touch(&at)
                    && outline.holds(&at)
                    && clip.is_none_or(|c| c.holds(&at))
                {
                    self.open = true;
                    return;
                }
            }
        }
    }

    /// The marks over its first cell, every repeat's moved onto it: what is
    /// to be taken out of it. `None` when nothing is.
    pub fn places(&self) -> Option<Places> {
        if self.open || self.under.is_empty() {
            return None;
        }
        let Some(cell) = self.cell.as_ref().filter(|_| !self.lost) else {
            return Some(Places::Unknown);
        };
        let mut places: Vec<Rect> = Vec::new();
        let mut left = MAX_PLACES;
        for r in &self.under {
            let (across, up) = cell.repeats(r);
            let count = (across.end - across.start).saturating_mul(up.end - up.start);
            if count > left {
                return Some(Places::Unknown);
            }
            left -= count;
            for j in up {
                for i in across.clone() {
                    let (dx, dy) = cell.shift(i, j);
                    let moved = [r[0] - dx, r[1] - dy, r[2] - dx, r[3] - dy];
                    let over = both(&moved, &cell.at);
                    if over[2] <= over[0] || over[3] <= over[1] {
                        continue;
                    }
                    let near = |p: &Rect| p.iter().zip(&moved).all(|(a, b)| (a - b).abs() < NEAR);
                    if !places.iter().any(near) {
                        places.push(moved);
                    }
                }
            }
        }
        (!places.is_empty()).then_some(Places::At(places))
    }
}

/// What the marks cover of a pattern's cell.
pub(super) enum Places {
    /// These boxes, on the page, over the first cell.
    At(Vec<Rect>),
    /// Not to be told: nothing of the cell can be shown to be clear.
    Unknown,
}

pub(super) fn numbers(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<Vec<f32>> {
    let held = resolve(doc, d.get(key).ok()?).as_array().ok()?;
    Some(
        held.iter()
            .filter_map(|v| super::num(resolve(doc, v)))
            .collect(),
    )
}
