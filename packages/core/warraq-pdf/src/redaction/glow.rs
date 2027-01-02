//! The glow of letters that were redacted, taken out past the mark.
//!
//! A web page's title with a soft shadow or a glow is printed as the letters
//! and, behind them, a colour seen through a picture of the letters blurred:
//! one picture for a word, or for the whole line. A mark is fitted to letters,
//! and a blur reaches further than they do. With the mark alone cleared a
//! faint rim of the word stayed round the empty place, strongest where a tail
//! had hung below the line (bug L161, 2027-01-01).
//!
//! What is round a mark may as well be the glow of the next word, which stays.
//! The picture is taken as a landscape, its bright points as hills. Each point
//! near the mark belongs to the hill it stands on, and goes when nearly all of
//! that hill is under the mark: the cut runs along the valley between two
//! words, and the shadow of the line above, which hangs into the mark, stays. A
//! shape that merely lies behind the word (a button, a fading ground) is no
//! glow of it and is left as it is.
use super::samples::Samples;
use super::walk::Rect;
use crate::text_walk::Matrix;

/// How far past a mark a glow is followed, in points, and at most half as far
/// as the mark is tall (or wide, where it stands upright): what is further out
/// belongs to something larger than the word.
const REACH: f32 = 24.0;

/// Points of pictures looked at for one picture's glows. A page's titles have
/// a few hundred thousand; what a file made to be slow has past this keeps its
/// rim.
const MAX_POINTS: usize = 8_000_000;

/// Marks looked at for one picture, for the same reason.
const MAX_LOOKED: usize = 2_000;

/// A hill lower than this over the saddle beside it, of 255, is the grain of a
/// JPEG and not the next word.
const GRAIN: u8 = 10;

/// A point darker than this is not seen.
const UNSEEN: u8 = 20;

/// Who a point belongs to: the hill, by the point its top is.
struct Hills {
    /// Each point's next one on the way to its top; `NONE` before its turn.
    up: Vec<u32>,
}

const NONE: u32 = u32::MAX;

impl Hills {
    fn top(&mut self, mut p: u32) -> u32 {
        while self.up[p as usize] != p {
            let next = self.up[p as usize];
            self.up[p as usize] = self.up[next as usize];
            p = self.up[p as usize];
        }
        p
    }

    /// The hills of `field`, `wide` points to a row.
    fn of(field: &[u8], wide: usize) -> Hills {
        // From the highest down, by counting: there are 256 heights.
        let mut from = [0usize; 257];
        for v in field {
            from[256 - *v as usize] += 1;
        }
        for k in 1..257 {
            from[k] += from[k - 1];
        }
        let mut order = vec![0u32; field.len()];
        for (p, v) in field.iter().enumerate() {
            let slot = &mut from[255 - *v as usize];
            order[*slot] = p as u32;
            *slot += 1;
        }
        let mut hills = Hills {
            up: vec![NONE; field.len()],
        };
        for p in order {
            let at = p as usize;
            let (x, y) = (at % wide, at / wide);
            let beside = [
                (x > 0).then(|| at - 1),
                (x + 1 < wide).then(|| at + 1),
                (y > 0).then(|| at - wide),
                (at + wide < field.len()).then(|| at + wide),
            ];
            let mut mine = p;
            hills.up[at] = p;
            for q in beside.into_iter().flatten() {
                if hills.up[q] == NONE {
                    continue;
                }
                let other = hills.top(q as u32);
                if other == mine {
                    continue;
                }
                let (high, low) = if field[other as usize] >= field[mine as usize] {
                    (other, mine)
                } else {
                    (mine, other)
                };
                // The first hill it meets is its own; two that are told apart
                // by next to nothing are one.
                if mine == p || field[low as usize] - field[at] < GRAIN {
                    hills.up[low as usize] = high;
                    mine = high;
                }
            }
        }
        hills
    }
}

/// The glows round `marks` (boxes in the picture's columns and rows) cleared,
/// in a picture drawn under `ctm` that says how much of a colour shows. Asked
/// before what is under the marks is blank: that tells whose glow it is.
pub(super) fn clear(samples: &mut Samples, ctm: Matrix, marks: &[Rect]) {
    if samples.comps != 1 || samples.bits != 8 {
        return;
    }
    let (w, h) = (samples.width, samples.height);
    let Matrix([a, b, c, d, ..]) = ctm;
    // Columns and rows to a point of the page.
    let (across, down) = (w as f32 / a.hypot(b), h as f32 / c.hypot(d));
    if !(across.is_finite() && down.is_finite()) {
        return;
    }
    let mut left = MAX_POINTS;
    let mut gone: Vec<usize> = vec![];
    for m in marks.iter().take(MAX_LOOKED) {
        let reach = REACH.min(((m[2] - m[0]) / across).min((m[3] - m[1]) / down) / 2.0);
        let (rx, ry) = (reach * across, reach * down);
        let (c0, c1) = (
            (m[0] - rx).floor().max(0.0) as usize,
            ((m[2] + rx).ceil() as usize).min(w),
        );
        let (r0, r1) = (
            (m[1] - ry).floor().max(0.0) as usize,
            ((m[3] + ry).ceil() as usize).min(h),
        );
        if c1 <= c0 || r1 <= r0 {
            continue;
        }
        let wide = c1 - c0;
        let Some(rest) = wide.checked_mul(r1 - r0).and_then(|n| left.checked_sub(n)) else {
            break;
        };
        left = rest;
        let inside = |p: usize| {
            let (x, y) = ((c0 + p % wide) as f32 + 0.5, (r0 + p / wide) as f32 + 0.5);
            m[0] <= x && x <= m[2] && m[1] <= y && y <= m[3]
        };
        let field = smooth(samples, (c0, c1), (r0, r1));
        if is_ground(&field, inside) {
            continue;
        }
        let mut hills = Hills::of(&field, wide);
        // How much there is of each hill, and how much of it under the mark.
        let mut mass = vec![(0u64, 0u64); field.len()];
        for (p, v) in field.iter().enumerate() {
            let hill = &mut mass[hills.top(p as u32) as usize];
            hill.0 += u64::from(*v);
            hill.1 += if inside(p) { u64::from(*v) } else { 0 };
        }
        let goes = (0..field.len())
            .filter(|p| !inside(*p) && field[*p] > 0)
            .filter(|p| {
                let (all, under) = mass[hills.top(*p as u32) as usize];
                under * 4 >= all * 3
            });
        gone.extend(goes.map(|p| (r0 + p / wide) * w + c0 + p % wide));
    }
    for p in gone {
        if let Some(v) = samples.rows.get_mut(p) {
            *v = 0;
        }
    }
}

/// Whether what is under a mark is a shape behind the word and not its glow:
/// most of it is about as strong as it gets. Letters leave most of a mark to
/// the space round them.
fn is_ground(field: &[u8], inside: impl Fn(usize) -> bool) -> bool {
    let under = || (0..field.len()).filter(|p| inside(*p)).map(|p| field[p]);
    let most = under().max().unwrap_or(0);
    if most <= UNSEEN {
        return true;
    }
    let strong = under().filter(|v| *v as u16 * 4 >= most as u16 * 3).count();
    strong * 2 > under().count()
}

/// The points of a part of the picture, each the mean of the nine round it:
/// without the grain a JPEG has.
fn smooth(samples: &Samples, (c0, c1): (usize, usize), (r0, r1): (usize, usize)) -> Vec<u8> {
    let at = |x: usize, y: usize| {
        let (x, y) = (x.clamp(c0, c1 - 1), y.clamp(r0, r1 - 1));
        let v = samples.rows.get(y * samples.width + x).copied();
        u16::from(v.unwrap_or(0))
    };
    let mut out = Vec::with_capacity((c1 - c0) * (r1 - r0));
    for y in r0..r1 {
        for x in c0..c1 {
            let rows = [y.saturating_sub(1), y, y + 1];
            let sum: u16 = rows
                .iter()
                .map(|y| at(x.saturating_sub(1), *y) + at(x, *y) + at(x + 1, *y))
                .sum();
            out.push((sum / 9) as u8);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::samples::decode;
    use super::*;
    use lopdf::{dictionary, Document, Stream};

    const SIDE: usize = 200;
    /// The picture is drawn a point to a point.
    const PAGE: Matrix = Matrix([200.0, 0.0, 0.0, 200.0, 0.0, 0.0]);
    /// Under it, in the picture's columns and rows.
    const MARK: Rect = [60.0, 60.0, 120.0, 100.0];

    /// What is left of a picture with these heights, round `MARK`.
    fn cleared(height: impl Fn(f32, f32) -> f32) -> (Vec<u8>, Vec<u8>) {
        let before: Vec<u8> = (0..SIDE * SIDE)
            .map(|p| height((p % SIDE) as f32, (p / SIDE) as f32) as u8)
            .collect();
        let picture = Stream::new(
            dictionary! { "Width" => SIDE as i64, "Height" => SIDE as i64,
            "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            before.clone(),
        );
        let mut samples = decode(&Document::with_version("1.7"), &picture).unwrap();
        clear(&mut samples, PAGE, &[MARK]);
        (before, samples.rows)
    }

    /// A word's glow: as high as `top` over a box, falling off round it.
    fn word(b: Rect, top: f32, fall: f32) -> impl Fn(f32, f32) -> f32 {
        move |x, y| {
            let dx = (b[0] - x).max(x - b[2]).max(0.0);
            let dy = (b[1] - y).max(y - b[3]).max(0.0);
            top * (-(dx * dx + dy * dy) / (2.0 * fall * fall)).exp()
        }
    }

    /// The strongest point beside the mark where `part` holds.
    fn strongest(rows: &[u8], part: impl Fn(f32, f32) -> bool) -> u8 {
        let points = rows.iter().enumerate().filter(|(p, _)| {
            let (x, y) = ((p % SIDE) as f32, (p / SIDE) as f32);
            let under = (MARK[0]..MARK[2]).contains(&x) && (MARK[1]..MARK[3]).contains(&y);
            !under && part(x, y)
        });
        points.map(|(_, v)| *v).max().unwrap()
    }

    #[test]
    fn a_glow_is_cut_along_the_valley_to_the_next_word() {
        // The word stands low in its mark, and the next one close beside it.
        let (own, next) = (
            word([70.0, 88.0, 110.0, 96.0], 220.0, 5.0),
            word([134.0, 88.0, 170.0, 96.0], 220.0, 5.0),
        );
        let (before, after) = cleared(|x, y| own(x, y).max(next(x, y)));
        assert!(strongest(&before, |x, _| x < 120.0) > 120);
        assert!(strongest(&after, |x, _| x < 120.0) < 2);
        // The next word's is there to the point, but for the valley's floor.
        for p in 0..before.len() {
            if p % SIDE > 123 {
                assert_eq!(after[p], before[p], "at {}", p % SIDE);
            }
        }
    }

    #[test]
    fn a_shape_behind_the_word_stays() {
        // A button hardly larger than the mark, and one larger still.
        for (out, fall) in [(1.0, 1.0), (8.0, 3.0)] {
            let button = [60.0 - out, 60.0 - out, 120.0 + out, 100.0 + out];
            let (before, after) = cleared(word(button, 230.0, fall));
            assert_eq!(before, after, "{out}");
        }
        // A light spot, brightest under the mark.
        let spot = word([90.0, 80.0, 90.0, 80.0], 230.0, 30.0);
        let (before, after) = cleared(spot);
        assert_eq!(before, after);
    }

    #[test]
    fn the_shadow_of_the_line_above_stays_where_it_hangs_into_the_mark() {
        let hangs = word([40.0, 50.0, 100.0, 62.0], 200.0, 3.0);
        let own = word([70.0, 80.0, 110.0, 90.0], 220.0, 3.0);
        let (before, after) = cleared(|x, y| {
            // Brightest just inside the mark.
            let more = if x > 60.0 && y > 60.0 { 30.0 } else { 0.0 };
            own(x, y).max(hangs(x, y) * (1.0 + more / 200.0))
        });
        let above = |x: f32, y: f32| x < 105.0 && y < 66.0;
        assert_eq!(strongest(&after, above), strongest(&before, above));
    }

    #[test]
    fn a_picture_in_colour_or_of_no_size_is_left_alone() {
        let doc = Document::with_version("1.7");
        let colour = Stream::new(
            dictionary! { "Width" => 2, "Height" => 2, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 },
            vec![9; 12],
        );
        let mut samples = decode(&doc, &colour).unwrap();
        clear(&mut samples, PAGE, &[MARK]);
        assert_eq!(samples.rows, [9; 12]);
        for flat in [Matrix([0.0; 6]), Matrix([f32::NAN; 6]), Matrix([1e-30; 6])] {
            let mut samples = decode(&doc, &colour).unwrap();
            samples.comps = 1;
            samples.width = 6;
            clear(&mut samples, flat, &[MARK, [0.0, 0.0, 6.0, 2.0]]);
        }
    }
}
