//! Boxes and tables drawn with dots or dashes.
//!
//! A row of dots is a line to write on, unless dots run down the page from
//! its ends to the next row of dots under it: then the two are the top and
//! the foot of a box. The few dashes of a box's side are too short a row to
//! be found as one (`strokes`), so they are looked for where they have to be.
use super::paper::Ink;
use super::strokes::{runs, Kind, Stroke};
use super::DENSITY;

/// Pairs of dotted lines looked between at most, and boxes kept.
const MAX_PAIRS: usize = 300;
const MAX_BOXES: usize = 600;
/// How high a box is, and how wide at least, in pixels.
const HIGH: std::ops::RangeInclusive<f32> = 11.0 * DENSITY..=140.0 * DENSITY;
const LEAST: f32 = 9.0 * DENSITY;
/// How far the ends of its lines may be from a side, in pixels: a dash that
/// did not come through, and the gaps beside it.
const GAP: f32 = 14.0;

/// The boxes, in pixels, and their sides down the page, as lines of the
/// picture turned over.
pub(super) fn boxes(ink: &Ink, level: u8, across: &[Stroke]) -> (Vec<[f32; 4]>, Vec<Stroke>) {
    let mut rows: Vec<&Stroke> = across.iter().filter(|s| s.kind == Kind::Dotted).collect();
    rows.sort_by(|a, b| a.at.total_cmp(&b.at));
    let (mut out, mut sides) = (Vec::new(), Vec::new());
    let mut pairs = 0;
    for (i, top) in rows.iter().enumerate() {
        let foot = rows.iter().skip(i + 1).find(|b| {
            HIGH.contains(&(b.at - top.at))
                && (b.from - top.from).abs() <= GAP
                && (b.to - top.to).abs() <= GAP
        });
        let Some(foot) = foot else { continue };
        pairs += 1;
        if pairs > MAX_PAIRS || out.len() > MAX_BOXES {
            break;
        }
        let columns = columns(ink, level, top, foot);
        let near = |end: f32| columns.iter().any(|x| (x - end).abs() <= GAP);
        let (from, to) = (top.from.min(foot.from), top.to.max(foot.to));
        if !near(from) || !near(to) {
            continue;
        }
        let (y0, y1) = (top.at, foot.at);
        sides.extend(columns.iter().map(|x| Stroke {
            kind: Kind::Dotted,
            at: *x,
            from: y0,
            to: y1,
            lean: -top.lean,
            thick: 2.0,
            tied: [false; 2],
            nicked: false,
        }));
        let wide = columns.windows(2).filter(|x| x[1] - x[0] >= LEAST);
        out.extend(wide.map(|x| [x[0] + 0.5, y0 + 0.5, x[1] + 0.5, y1 + 0.5]));
    }
    (out, sides)
}

/// The columns in which dots or dashes run from one dotted line to the next,
/// with bare paper beside them.
fn columns(ink: &Ink, level: u8, top: &Stroke, foot: &Stroke) -> Vec<f32> {
    let from = (top.from.min(foot.from) - GAP) as i32;
    let to = (top.to.max(foot.to) + GAP) as i32;
    // How much of a column has ink, and whether that is all along it.
    let inked = |x: i32, half: i32| {
        let (y0, y1) = (top.row(x as f32) as i32 + 3, foot.row(x as f32) as i32 - 3);
        let mut rows = (0, None, 0);
        for y in y0..y1 {
            let x = x - (top.lean * (y - y0) as f32).round() as i32;
            if (-half..=half).any(|by| ink.at(x + by, y) >= level) {
                rows = (rows.0 + 1, rows.1.or(Some(y)), y);
            }
        }
        let high = (y1 - y0).max(1);
        let all_along = rows
            .1
            .is_some_and(|first| (first - y0) * 4 <= high && (y1 - rows.2) * 4 <= high);
        (rows.0 as f32 / high as f32, all_along)
    };
    let on: Vec<bool> = (from..=to)
        .map(|x| {
            let (share, all_along) = inked(x, 1);
            share >= 0.35 && all_along
        })
        .collect();
    runs(&on)
        .into_iter()
        .filter(|(a, b)| b - a <= 7)
        .map(|(a, b)| (from + a as i32, from + b as i32 - 1))
        .filter(|(a, b)| inked(a - 4, 1).0 <= 0.12 && inked(b + 4, 1).0 <= 0.12)
        .map(|(a, b)| (a + b) as f32 / 2.0)
        .collect()
}
