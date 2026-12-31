//! The small shapes on the page: boxes and circles to tick, and what is left
//! when they and the lines are taken away: print.
use super::paper::Ink;
use super::strokes::Stroke;

/// Pieces of ink told apart on one page at most: past it the picture is dust
/// or a weave, not a form.
const MAX_BLOBS: usize = 400_000;
/// Places a tick box is looked for at most.
const MAX_TRIES: usize = 60_000;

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

/// How a place looks as a small box: how much of each side is there, how
/// many corners, and how much ink is inside.
struct Look {
    sides: [f32; 4],
    corners: usize,
    round: f32,
    inside: f32,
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
    let mut room = 0;
    let mut inked = 0;
    for y in y0 + inset..y1 - inset {
        for x in x0 + inset..x1 - inset {
            room += 1;
            inked += i32::from(ink.at(x, y) >= level);
        }
    }
    Look {
        sides,
        corners,
        round,
        inside: if room == 0 {
            1.0
        } else {
            inked as f32 / room as f32
        },
    }
}

/// Whether nothing stands close on either side of a small box: a letter in a
/// word has its neighbour a point away, a box to tick keeps its distance. A
/// little over it, too: the arms of a T hang over the o beside it.
fn alone(ink: &Ink, level: u8, r: [i32; 4]) -> bool {
    let [x0, y0, x1, y1] = r;
    let clear = (((x1 - x0) as f32 * 0.15).round() as i32).max(4);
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
        if tick_sized(b.w(), b.h()) {
            let l = look(ink, level, [b.x0, b.y0, b.x1, b.y1]);
            let least = l.sides.iter().copied().fold(1.0f32, f32::min);
            let mean = l.sides.iter().sum::<f32>() / 4.0;
            let side = b.w().min(b.h()) as f32;
            if l.inside <= 0.05 && alone(ink, level, [b.x0, b.y0, b.x1, b.y1]) {
                if least >= 0.7 && mean >= 0.85 && l.corners >= 3 {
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
                    && l.corners <= 1
                    && side >= 14.0
                    && rim <= 0.15 * side + 1.0
                    && b.w().max(b.h()) as f32 <= 1.2 * side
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
        if !found
            .iter()
            .any(|f| f.x0 < t.x1 + 2 && f.x1 + 2 > t.x0 && f.y0 < t.y1 + 2 && f.y1 + 2 > t.y0)
        {
            found.push(t);
        }
    }
    found
}

/// A box or a circle that lost some of its outline, and how much is there.
/// Of a size the page is known to have, less will do.
fn mended(ink: &Ink, level: u8, r: [i32; 4], round: bool, known: bool) -> Option<(f32, Tick)> {
    let l = look(ink, level, r);
    if l.inside > 0.05 || !alone(ink, level, r) {
        return None;
    }
    let least = l.sides.iter().copied().fold(1.0f32, f32::min);
    let mean = l.sides.iter().sum::<f32>() / 4.0;
    let (enough, score) = if round {
        (l.round >= 0.7 && l.corners <= 1, l.round)
    } else if known {
        (least >= 0.35 && mean >= 0.66 && l.corners >= 2, mean)
    } else {
        (least >= 0.6 && mean >= 0.78 && l.corners >= 2, mean)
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
