//! The small shapes on the page: boxes and circles to tick, and what is left
//! when they and the lines are taken away: print.
use super::paper::Ink;
use super::strokes::Stroke;

/// Pieces of ink told apart on one page at most: past it the picture is dust
/// or a weave, not a form.
const MAX_BLOBS: usize = 400_000;
/// Places a tick box is looked for at most.
const MAX_TRIES: usize = 60_000;
/// Boxes to tick on one page at most, and slashes: an answer sheet has some
/// thousand circles, and a page with more of either is a pattern.
const MAX_TICKS: usize = 1500;
const MAX_SLASHES: usize = 600;

/// Ink that holds together: its box in pixels (`x1`, `y1` just past it) and
/// how many pixels it has.
#[derive(Debug, Clone, Copy)]
pub(super) struct Blob {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
    pub area: u32,
}

impl Blob {
    pub fn w(&self) -> i32 {
        self.x1 - self.x0
    }
    pub fn h(&self) -> i32 {
        self.y1 - self.y0
    }
}

/// The pieces of ink on the page, `level` dark or darker, touching by a side
/// or a corner. `None` when there are more than a page can have.
pub(super) fn blobs(ink: &Ink, level: u8) -> Option<Vec<Blob>> {
    fn root(parent: &mut [u32], mut i: u32) -> u32 {
        while parent[i as usize] != i {
            let up = parent[parent[i as usize] as usize];
            parent[i as usize] = up;
            i = up;
        }
        i
    }
    let mut parent: Vec<u32> = Vec::new();
    let mut found: Vec<Blob> = Vec::new();
    // Runs of ink on the row before and on this one: start, end, piece.
    let mut before: Vec<(i32, i32, u32)> = Vec::new();
    let mut now: Vec<(i32, i32, u32)> = Vec::new();
    for (y, row) in ink.dark.chunks_exact(ink.w).enumerate() {
        now.clear();
        let mut k = 0;
        let mut x = 0;
        while x < row.len() {
            // Most of a page is bare: whole stretches of it are passed over.
            if row[x] < level {
                x += 1;
                continue;
            }
            let start = x;
            while x < row.len() && row[x] >= level {
                x += 1;
            }
            let (a, b) = (start as i32, x as i32);
            while k < before.len() && before[k].1 < a {
                k += 1;
            }
            let mut piece = u32::MAX;
            let mut j = k;
            while j < before.len() && before[j].0 <= b {
                let other = root(&mut parent, before[j].2);
                if piece == u32::MAX {
                    piece = other;
                } else if other != piece {
                    let (keep, drop) = (piece.min(other), piece.max(other));
                    parent[drop as usize] = keep;
                    piece = keep;
                }
                j += 1;
            }
            let (y, area) = (y as i32, (b - a) as u32);
            if piece == u32::MAX {
                if parent.len() >= MAX_BLOBS {
                    return None;
                }
                piece = parent.len() as u32;
                parent.push(piece);
                found.push(Blob {
                    x0: a,
                    y0: y,
                    x1: b,
                    y1: y + 1,
                    area,
                });
            } else {
                let f = &mut found[piece as usize];
                f.x0 = f.x0.min(a);
                f.x1 = f.x1.max(b);
                f.y1 = f.y1.max(y + 1);
                f.area += area;
            }
            now.push((a, b, piece));
        }
        std::mem::swap(&mut before, &mut now);
    }
    // Pieces that met later than they began.
    for i in (0..found.len() as u32).rev() {
        let r = root(&mut parent, i);
        if r != i {
            let f = found[i as usize];
            let into = &mut found[r as usize];
            into.x0 = into.x0.min(f.x0);
            into.y0 = into.y0.min(f.y0);
            into.x1 = into.x1.max(f.x1);
            into.y1 = into.y1.max(f.y1);
            into.area += f.area;
            found[i as usize].area = 0;
        }
    }
    found.retain(|b| b.area > 0);
    Some(found)
}

/// A small box or circle with nothing in it, in pixels.
#[derive(Debug, Clone, Copy)]
pub(super) struct Tick {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
    pub round: bool,
}

impl Tick {
    /// Whether the two lie over one another, or touch.
    pub fn meets(&self, o: &Tick) -> bool {
        self.x0 < o.x1 + 2 && self.x1 + 2 > o.x0 && self.y0 < o.y1 + 2 && self.y1 + 2 > o.y0
    }
}

/// How a place looks as a small box: how much of each side is there, how
/// many corners, and how much ink is inside: in a box, and in a circle, whose
/// rim cuts the corners of a square.
struct Look {
    sides: [f32; 4],
    corners: usize,
    round: f32,
    inside: f32,
    inside_round: f32,
}

fn look(ink: &Ink, level: u8, r: [i32; 4]) -> Look {
    let [x0, y0, x1, y1] = r;
    let (w, h) = ((x1 - x0).max(1), (y1 - y0).max(1));
    // A side may waver by a pixel, or be two or three thick.
    const BAND: i32 = 3;
    let any = |mut dark: std::ops::Range<i32>, at: &dyn Fn(i32) -> u8| dark.any(|i| at(i) >= level);
    let share = |n: i32, on: &dyn Fn(i32) -> bool| {
        (0..n).filter(|i| on(*i)).count() as f32 / n.max(1) as f32
    };
    let sides = [
        share(w, &|i| any(-1..BAND, &|k| ink.at(x0 + i, y0 + k))),
        share(w, &|i| any(-1..BAND, &|k| ink.at(x0 + i, y1 - 1 - k))),
        share(h, &|i| any(-1..BAND, &|k| ink.at(x0 + k, y0 + i))),
        share(h, &|i| any(-1..BAND, &|k| ink.at(x1 - 1 - k, y0 + i))),
    ];
    // The very corners: a box has ink there, a circle has none.
    let reach = ((0.1 * w.min(h) as f32).round() as i32).max(1);
    let corner = |x: i32, y: i32, dx: i32, dy: i32| {
        (0..=reach).any(|i| (0..=reach).any(|j| ink.at(x + i * dx, y + j * dy) >= level))
    };
    let corners = [
        corner(x0, y0, 1, 1),
        corner(x1 - 1, y0, -1, 1),
        corner(x0, y1 - 1, 1, -1),
        corner(x1 - 1, y1 - 1, -1, -1),
    ]
    .iter()
    .filter(|c| **c)
    .count();
    // Round about: ink near the rim in how many of 32 directions.
    let (cx, cy) = ((x0 + x1 - 1) as f32 / 2.0, (y0 + y1 - 1) as f32 / 2.0);
    let (rx, ry) = (w as f32 / 2.0, h as f32 / 2.0);
    const WAYS: usize = 32;
    let round = (0..WAYS)
        .filter(|k| {
            let (sin, cos) = (*k as f32 * std::f32::consts::TAU / WAYS as f32).sin_cos();
            (-1..=3).any(|inward| {
                let (px, py) = (
                    cx + cos * (rx - 0.5 - inward as f32),
                    cy + sin * (ry - 0.5 - inward as f32),
                );
                ink.at(px.round() as i32, py.round() as i32) >= level
            })
        })
        .count() as f32
        / WAYS as f32;
    // The room to tick in: well inside the sides, or inside the rim.
    let inset = (0.2 * w.min(h) as f32).round().max(4.0) as i32;
    let (mut room, mut inked) = ([0; 2], [0; 2]);
    for y in y0 + inset..y1 - inset {
        for x in x0 + inset..x1 - inset {
            let (dx, dy) = ((x as f32 - cx) / rx, (y as f32 - cy) / ry);
            let on = i32::from(ink.at(x, y) >= level);
            room[0] += 1;
            inked[0] += on;
            if dx * dx + dy * dy <= 0.36 {
                room[1] += 1;
                inked[1] += on;
            }
        }
    }
    let share = |i: usize| {
        if room[i] == 0 {
            1.0
        } else {
            inked[i] as f32 / room[i] as f32
        }
    };
    Look {
        sides,
        corners,
        round,
        inside: share(0),
        inside_round: share(1),
    }
}

/// How far from a small box print has to keep, for its width. A circle's
/// keeps further off, because an o of a heading looks like one; and further
/// still from a box put together from pieces: the r and the t of `birth` make
/// one between them.
const NEAR_BOX: f32 = 0.15;
const NEAR_CIRCLE: f32 = 0.3;
const NEAR_PIECES: f32 = 0.4;

/// Whether nothing stands close on either side of a small box: a letter in a
/// word has its neighbour a point away, a box to tick keeps its distance. A
/// little over it, too: the arms of a T hang over the o beside it.
fn alone(ink: &Ink, level: u8, r: [i32; 4], share: f32) -> bool {
    let [x0, y0, x1, y1] = r;
    let clear = (((x1 - x0) as f32 * share).round() as i32).max(4);
    let (from, to) = (y0 - (y1 - y0) * 2 / 5, y1 - (y1 - y0) / 6);
    let mut inked = 0;
    for y in from..to {
        for k in 1..clear {
            inked += i32::from(ink.at(x0 - 1 - k, y) >= level);
            inked += i32::from(ink.at(x1 + k, y) >= level);
        }
    }
    inked <= 2
}

/// Whether letters stand on both sides of a small box, as near as those of a
/// word: looked at twice as faint, an o and an n of a title are closed boxes.
/// The sides of a cell it stands in are no letters.
pub(super) fn in_a_word(ink: &Ink, level: u8, t: &Tick) -> bool {
    let (w, h) = (t.x1 - t.x0, t.y1 - t.y0);
    let inked = |x: i32, from: i32, to: i32| {
        let column = (from..to).filter(|y| ink.at(x, *y) >= level);
        column.count() as i32
    };
    let near = |way: i32, share: f32| {
        let edge = if way < 0 { t.x0 } else { t.x1 - 1 };
        let reach = (w as f32 * share).round() as i32;
        let first = (2..=reach)
            .map(|k| edge + way * k)
            .find(|x| inked(*x, t.y0, t.y1) > 2);
        let rule = |x: i32| inked(x, t.y0 - h, t.y1 + h) * 10 >= 3 * h * 7;
        first.is_some_and(|x| !rule(x) && !rule(x + way))
    };
    (near(-1, 0.4) && near(1, 0.75)) || (near(1, 0.4) && near(-1, 0.75))
}

/// Sides of a tick box, in pixels: 6 to 26 points.
const SMALLEST: i32 = 12;
const LARGEST: i32 = 55;

fn tick_sized(w: i32, h: i32) -> bool {
    let sides = SMALLEST..=LARGEST;
    sides.contains(&w) && sides.contains(&h) && w.max(h) * 100 <= w.min(h) * 137
}

/// The empty boxes and circles to tick, whole ones and those that lost a
/// piece on the scan.
pub(super) fn ticks(ink: &Ink, level: u8, blobs: &[Blob]) -> Vec<Tick> {
    let mut found: Vec<Tick> = Vec::new();
    let mut broken: Vec<Blob> = Vec::new();
    let mut tries = 0;
    for b in blobs {
        if b.w() > LARGEST || b.h() > LARGEST || b.w().max(b.h()) < 5 {
            continue;
        }
        tries += 1;
        if tries > MAX_TRIES {
            break;
        }
        if found.len() > MAX_TICKS {
            return Vec::new();
        }
        if tick_sized(b.w(), b.h()) {
            let l = look(ink, level, [b.x0, b.y0, b.x1, b.y1]);
            let least = l.sides.iter().copied().fold(1.0f32, f32::min);
            let mean = l.sides.iter().sum::<f32>() / 4.0;
            let side = b.w().min(b.h()) as f32;
            let alone = |share| alone(ink, level, [b.x0, b.y0, b.x1, b.y1], share);
            if l.inside.min(l.inside_round) <= 0.05 && alone(NEAR_BOX) {
                if l.inside <= 0.05 && least >= 0.8 && mean >= 0.85 && l.corners >= 3 {
                    found.push(Tick {
                        x0: b.x0,
                        y0: b.y0,
                        x1: b.x1,
                        y1: b.y1,
                        round: false,
                    });
                    continue;
                }
                // A circle's rim is thin for its size; a letter O's is not.
                let rim = b.area as f32 / (std::f32::consts::PI * side);
                if l.round >= 0.85
                    && l.inside_round <= 0.05
                    && (l.corners <= 1 || (l.corners == 2 && l.round >= 0.95 && mean < 0.8))
                    && side >= 14.0
                    && rim <= 0.15 * side + 0.4
                    && b.w().max(b.h()) as f32 <= 1.2 * side
                    && alone(NEAR_CIRCLE)
                {
                    found.push(Tick {
                        x0: b.x0,
                        y0: b.y0,
                        x1: b.x1,
                        y1: b.y1,
                        round: true,
                    });
                    continue;
                }
            }
        }
        // A piece of a side is thin, and so is a corner with two of them.
        if b.area as i32 <= (b.w() + b.h()) * 4 {
            broken.push(*b);
        }
    }
    // Boxes the scan broke into pieces: two pieces side by side are tried as
    // a box of their own, and then one of each size the page has is tried at
    // every piece's corners.
    let mut more: Vec<(f32, Tick)> = Vec::new();
    for (i, b) in broken.iter().enumerate() {
        for other in broken.iter().skip(i + 1).take(60) {
            tries += 1;
            let r = [
                b.x0.min(other.x0),
                b.y0.min(other.y0),
                b.x1.max(other.x1),
                b.y1.max(other.y1),
            ];
            if tick_sized(r[2] - r[0], r[3] - r[1]) {
                more.extend(mended(ink, level, r, false, false));
            }
        }
        if tries > MAX_TRIES {
            break;
        }
    }
    let mut sizes: Vec<(i32, i32, bool)> = Vec::new();
    for t in found.iter().chain(more.iter().map(|(_, t)| t)) {
        let (w, h) = (t.x1 - t.x0, t.y1 - t.y0);
        let alike = |(a, b, round): &(i32, i32, bool)| {
            (a - w).abs() <= 1 && (b - h).abs() <= 1 && *round == t.round
        };
        if sizes.len() < 8 && !sizes.iter().any(alike) {
            sizes.push((w, h, t.round));
        }
    }
    for b in &broken {
        for &(w, h, round) in &sizes {
            tries += 1;
            if b.w() > w + 2 || b.h() > h + 2 {
                continue;
            }
            for (x0, y0) in [
                (b.x0, b.y0),
                (b.x1 - w, b.y0),
                (b.x0, b.y1 - h),
                (b.x1 - w, b.y1 - h),
            ] {
                more.extend(mended(ink, level, [x0, y0, x0 + w, y0 + h], round, true));
            }
        }
        if tries > 2 * MAX_TRIES {
            break;
        }
    }
    more.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (_, t) in more {
        if found.len() > MAX_TICKS {
            return Vec::new();
        }
        if !found.iter().any(|f| f.meets(&t)) {
            found.push(t);
        }
    }
    found
}

/// A box or a circle that lost some of its outline, and how much is there.
/// Of a size the page is known to have, less will do.
fn mended(ink: &Ink, level: u8, r: [i32; 4], round: bool, known: bool) -> Option<(f32, Tick)> {
    /// At the size of letters, two of them side by side close nearly a box: a
    /// 1 and a 2 do. More of it has to be there than of a larger one.
    const LETTERS: i32 = 18;
    let l = look(ink, level, r);
    let inside = if round { l.inside_round } else { l.inside };
    if inside > 0.05 || !alone(ink, level, r, NEAR_PIECES) {
        return None;
    }
    let least = l.sides.iter().copied().fold(1.0f32, f32::min);
    let mean = l.sides.iter().sum::<f32>() / 4.0;
    let (enough, score) = if round {
        (l.round >= 0.7 && l.corners <= 1, l.round)
    } else if known {
        (least >= 0.35 && mean >= 0.66 && l.corners >= 2, mean)
    } else {
        let small = (r[2] - r[0]).min(r[3] - r[1]) < LETTERS;
        let most = if small { 0.84 } else { 0.78 };
        (least >= 0.6 && mean >= most && l.corners >= 2, mean)
    };
    enough.then_some((
        score,
        Tick {
            x0: r[0],
            y0: r[1],
            x1: r[2],
            y1: r[3],
            round,
        },
    ))
}

/// Height of a slash, in pixels: 5 to 17 points; and of the piece of a worn
/// one that it is known by.
const SLASH: std::ops::RangeInclusive<i32> = 10..=35;
const PIECE: std::ops::RangeInclusive<i32> = 6..=35;

/// Whether a line down the page is a slash, which leans a good deal more than
/// a side of a box does on a page set straight.
pub(super) fn is_slash(down: &Stroke) -> bool {
    down.lean <= -0.1 && down.len() <= *SLASH.end() as f32 + 3.0
}

/// The slashes among the pieces of print: a thin straight stroke that leans
/// to the right going up. Told by its shape, because a J or a 1 fills as
/// narrow a box; and followed past the piece's own ends, because a worn one
/// comes in two.
pub(super) fn slashes(ink: &Ink, level: u8, blobs: &[Blob]) -> Vec<Blob> {
    let faint = (u32::from(level) * 3 / 5).max(1) as u8;
    let mut out: Vec<Blob> = Vec::new();
    let mut tries = 0;
    for b in blobs {
        if !PIECE.contains(&b.h()) || !(2..=20).contains(&b.w()) || b.w() > b.h() {
            continue;
        }
        tries += 1;
        if tries > MAX_TRIES {
            break;
        }
        // The middle and the width of the ink on a row, between two columns.
        let row = |y: i32, from: i32, to: i32, least: u8| -> Option<(f32, i32)> {
            let mut on = (from..to).filter(|x| ink.at(*x, y) >= least);
            let first = on.next()?;
            let last = on.next_back().unwrap_or(first);
            Some(((first + last) as f32 / 2.0, last - first + 1))
        };
        let rows: Vec<(f32, f32, i32)> = (b.y0..b.y1)
            .filter_map(|y| row(y, b.x0, b.x1, level).map(|(x, w)| (y as f32, x, w)))
            .collect();
        let n = rows.len() as f32;
        if n < 0.9 * b.h() as f32 {
            continue;
        }
        let my = rows.iter().map(|r| r.0).sum::<f32>() / n;
        let mx = rows.iter().map(|r| r.1).sum::<f32>() / n;
        let syy: f32 = rows.iter().map(|r| (r.0 - my) * (r.0 - my)).sum();
        let sxy: f32 = rows.iter().map(|r| (r.0 - my) * (r.1 - mx)).sum();
        let lean = sxy / syy.max(1.0);
        let off = rows
            .iter()
            .map(|r| (r.1 - mx - lean * (r.0 - my)).abs())
            .fold(0.0f32, f32::max);
        let wide = rows.iter().map(|r| r.2).max().unwrap_or(0) as f32;
        if !(-1.0..=-0.16).contains(&lean) || off > 1.6 || wide > (0.4 * n).clamp(3.0, 8.0) {
            continue;
        }
        // The rest of it, over a gap of a pixel or two.
        let mut whole = *b;
        for (way, end) in [(-1, b.y0), (1, b.y1 - 1)] {
            let mut lost = 0;
            for step in 1..=12 {
                let y = end + way * step;
                let x = mx + lean * (y as f32 - my);
                let near = (x.round() as i32 - 2, x.round() as i32 + 3);
                match row(y, near.0, near.1, faint) {
                    Some((at, w)) if (at - x).abs() <= 1.6 && w <= 5 => {
                        lost = 0;
                        whole.y0 = whole.y0.min(y);
                        whole.y1 = whole.y1.max(y + 1);
                        whole.x0 = whole.x0.min(at.floor() as i32);
                        whole.x1 = whole.x1.max(at.ceil() as i32 + 1);
                    }
                    _ => lost += 1,
                }
                if lost > 2 {
                    break;
                }
            }
        }
        if SLASH.contains(&whole.h()) {
            if out.len() >= MAX_SLASHES {
                return Vec::new();
            }
            out.push(whole);
        }
    }
    out
}

/// Takes the lines (`down` ones run down the page) off it, a pixel wider
/// than they are.
pub(super) fn wipe_strokes(ink: &mut Ink, strokes: &[Stroke], down: bool) {
    let (w, h) = (ink.w as i32, ink.h as i32);
    for s in strokes {
        let reach = (s.thick / 2.0 + 1.0).ceil() as i32;
        let (from, to) = (s.from as i32 - 1, s.to as i32 + 1);
        for along in from..=to {
            let at = s.row(along as f32).round() as i32;
            for across in at - reach..=at + reach {
                let (x, y) = if down {
                    (across, along)
                } else {
                    (along, across)
                };
                if x >= 0 && y >= 0 && x < w && y < h {
                    if let Some(v) = ink.dark.get_mut((y * w + x) as usize) {
                        *v = 0;
                    }
                }
            }
        }
    }
}

/// Takes the tick boxes off the page.
pub(super) fn wipe_ticks(ink: &mut Ink, ticks: &[Tick]) {
    let (w, h) = (ink.w as i32, ink.h as i32);
    for t in ticks {
        for y in (t.y0 - 1).max(0)..(t.y1 + 1).min(h) {
            for x in (t.x0 - 1).max(0)..(t.x1 + 1).min(w) {
                if let Some(v) = ink.dark.get_mut((y * w + x) as usize) {
                    *v = 0;
                }
            }
        }
    }
}
