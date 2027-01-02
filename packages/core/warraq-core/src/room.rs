//! The free room beside a paragraph and under it, measured on the page as it
//! is drawn: how far words may run on before they meet something.
//!
//! The page is looked at, not reasoned about: what is in the way may be
//! text, a table's rule, the edge of a coloured cell or a picture, and on a
//! scan it is all one picture. Ink is whatever is not the colour the
//! paragraph sits on (`ground`).
use std::rc::Rc;

use serde::Serialize;
use warraq_pdf::Matrix;
use warraq_render::Bitmap;

use crate::edit_view::{turned_box, Rect};
use crate::ground::{apart, Colour, Ground, INK};
use crate::{CoreError, Document};

/// The page's margin as its other text shows it is taken to be no less than
/// the first and no more than the second, in points: a page of one short
/// line says nothing about where its margin is.
const MARGIN: std::ops::RangeInclusive<f32> = 18.0..=72.0;
/// Text already in the margin may run this close to the page's edge.
const EDGE: f32 = 9.0;
/// What is left free before the next thing on the line, in the size of the
/// letters. With no more than a blank between them, a cell made longer and the
/// next one were read as one text from then on.
const BESIDE: f32 = 0.7;
/// A horizontal rule is thinner than this, in points.
const RULE: f32 = 3.0;

/// The free room of a paragraph, in points.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Room {
    /// From its start edge along the line.
    pub width: f32,
    /// From its top down.
    pub height: f32,
}

/// The paragraph asked about, in the frame `upright` takes to the page.
pub(crate) struct Asked {
    pub upright: Matrix,
    /// The left and right edges it is set between, and its box.
    pub edges: (f32, f32),
    pub bbox: Rect,
    pub size: f32,
    pub rtl: bool,
    /// Whether its box is a guess, as a scan's text layer is: the ink of its
    /// own letters may reach past it.
    pub loose: bool,
    /// The lines under its words and through them, which are in nobody's way.
    pub lines: Vec<Rect>,
    /// Where it is about to be moved, across and down the page.
    pub by: (f32, f32),
    /// How wide it is about to be.
    pub across: f32,
    /// The box round the page's level text, this paragraph's too.
    pub text: Option<Rect>,
    /// Where the letters of the text close under it begin: what is drawn from
    /// there down is not a tail of its own.
    pub under: Option<f32>,
}

/// The page as drawn, looked at in the paragraph's frame.
struct Seen {
    page: Rc<Bitmap>,
    width: i64,
    height: i64,
    /// Pixels to a point.
    px: f32,
    upright: Matrix,
    /// The colours its words can run on over.
    free: Vec<Colour>,
    /// The paragraph's own letters and lines where they are now: not in the
    /// way.
    own: Vec<Rect>,
}

impl Seen {
    fn colour(&self, x: f32, y: f32) -> Option<Colour> {
        let (x, y) = self.upright.apply(x, y);
        let (cx, cy) = ((x * self.px).floor() as i64, (y * self.px).floor() as i64);
        if cx < 0 || cy < 0 || cx >= self.width || cy >= self.height {
            return None;
        }
        let i = ((cy * self.width + cx) * 4) as usize;
        let p = self.page.rgba.get(i..i + 4)?;
        let a = f32::from(p[3]) / 255.0;
        Some([0, 1, 2].map(|c| f32::from(p[c]) * a + 255.0 * (1.0 - a)))
    }

    fn ink(&self, x: f32, y: f32) -> bool {
        let on = |(ox, oy, ow, oh): &Rect| x >= *ox && x <= ox + ow && y >= *oy && y <= oy + oh;
        !self.own.iter().any(on) && self.drawn(x, y)
    }

    /// Whether anything is drawn there, its own letters too.
    fn drawn(&self, x: f32, y: f32) -> bool {
        self.colour(x, y)
            .is_some_and(|c| self.free.iter().all(|free| apart(c, *free) > INK))
    }

    /// Where a line begins that is drawn under it, above `to`: one that goes
    /// on past its words on both sides, as the foot of a table's cell does,
    /// whole or in dashes. A line under the words alone is their own.
    fn line_under(&self, (x, y, w, h): Rect, to: f32, size: f32, step: f32) -> Option<f32> {
        let past = (0.1 * size).max(1.0);
        let gap = 0.35 * size;
        let met = |from: f32, y: f32| {
            (0..=steps(gap, step)).any(|k| self.drawn(from + k as f32 * step, y))
        };
        // No way between two dashes is longer than `gap`.
        let whole = |y: f32| {
            let mut since = 0.0;
            (0..=steps(w + 2.0 * past, step)).all(|k| {
                let on = self.drawn(x - past + k as f32 * step, y);
                since = if on { 0.0 } else { since + step };
                since <= gap
            })
        };
        (0..steps(to - (y + h), step))
            .map(|down| y + h + (down as f32 + 0.5) * step)
            .find(|y| met(x - past - gap, *y) && met(x + w + past, *y) && whole(*y))
    }

    /// What its words can run on over: what they stand on where they are
    /// about to be, and the paper round that, when they can be read on it.
    fn runs_over(&self, now: Rect, then: Rect, pad: f32) -> Vec<Colour> {
        let step = 2.0 / self.px;
        let at = |x: f32, y: f32| self.colour(x, y);
        let ground = |on: Rect| Ground::of(at, on, pad, step);
        let Some(then) = ground(then) else {
            return vec![[255.0; 3]];
        };
        let mut free = vec![then.colour];
        if then.round != then.colour {
            let words = ground(now).and_then(|ground| ground.words(at, now, step));
            if words.is_none_or(|words| apart(words, then.round) > INK) {
                free.push(then.round);
            }
        }
        free
    }
}

/// Measures the room of the paragraph `asked` on page `index`.
pub(crate) fn measure(doc: &Document, index: usize, asked: &Asked) -> Result<Room, CoreError> {
    let (page_width, page_height) = doc.page_size(index)?;
    let (x, y, w, h) = asked.bbox;
    let size = asked.size.clamp(1.0, 2000.0);
    let nothing_more = Room {
        width: asked.edges.1 - asked.edges.0,
        height: h,
    };
    let back = asked.upright.invert();
    let (Some(back), true) = (back, page_width > 1.0 && page_height > 1.0) else {
        return Ok(nothing_more);
    };
    let (dx, dy) = back.apply_vector(asked.by.0, asked.by.1);
    let (left, right) = (asked.edges.0 + dx, asked.edges.1 + dx);
    let top = y + dy;
    if ![left, right, top, w, h].iter().all(|v| v.is_finite()) {
        return Ok(nothing_more);
    }
    // The page in the paragraph's frame. Words off its edge have no room on
    // it: a file may put them anywhere, and the way from there to the page
    // is not one to look along.
    let page = turned_box(back, (0.0, 0.0, page_width, page_height));
    let (page_right, page_foot) = (page.0 + page.2, page.1 + page.3);
    let start = if asked.rtl { right } else { left };
    let slack = size * if asked.loose { 0.35 } else { 0.15 };
    let on_page = start >= page.0 - slack
        && start <= page_right + slack
        && top + h > page.1
        && top < page_foot;
    if !on_page {
        return Ok(nothing_more);
    }

    // Round its own letters and their tails. In a list set close the letters
    // of the next item begin there too, and taken for its own they were no
    // limit: a longer item was set over them.
    let tails = h + 0.35 * size;
    let tails = asked.under.map_or(tails, |under| tails.min(under - y));
    let foot = tails.max(0.0) + 0.35 * size;

    let Some(bitmap) = doc.page_seen(index, true)? else {
        return Ok(nothing_more);
    };
    let mut seen = Seen {
        px: bitmap.width as f32 / page_width,
        width: i64::from(bitmap.width),
        height: i64::from(bitmap.height),
        page: bitmap,
        upright: asked.upright,
        free: vec![],
        own: vec![(x - slack, y - 0.35 * size, w + 2.0 * slack, foot)],
    };
    // As they are drawn, with the shade at their edges.
    let drawn = asked.lines.iter();
    seen.own
        .extend(drawn.map(|(x, y, w, h)| (x - 1.0, y - 1.0, w + 2.0, h + 2.0)));
    if !(seen.px.is_finite() && seen.px > 0.0) {
        return Ok(nothing_more);
    }
    seen.free = seen.runs_over(asked.bbox, (x + dx, top, w, h), 0.35 * size);
    let step = 1.0 / seen.px;
    // The line at the foot of its cell, drawn close under the words, is no
    // tail of theirs: taken for one, a cell made longer was set over it.
    let tails = y - 0.35 * size + foot;
    if let Some(line) = seen.line_under(asked.bbox, tails, size, step) {
        seen.own[0].3 = line - 0.5 * step - seen.own[0].1;
    }

    // The page's edges, less its margins.
    let (mut limit_left, mut limit_right) = (page.0 + MARGIN.start(), page_right - MARGIN.start());
    let mut limit_down = page_foot - MARGIN.start();
    if let Some((x, y, w, h)) = asked.text.filter(|_| asked.upright == Matrix::IDENTITY) {
        let within = |margin: f32| margin.clamp(*MARGIN.start(), *MARGIN.end());
        limit_left = within(x);
        limit_right = page_width - within(page_width - (x + w));
        limit_down = page_height - within(page_height - (y + h));
    }
    if left <= limit_left + 1.0 {
        limit_left = page.0 + EDGE;
    }
    if right >= limit_right - 1.0 {
        limit_right = page_right - EDGE;
    }
    if top + h >= limit_down - 1.0 {
        limit_down = page_foot - EDGE;
    }

    let width = across(
        &seen,
        asked.rtl,
        (left, right),
        (limit_left, limit_right),
        (top, h),
        size,
    );
    // Under it, as wide as it is about to be: what stands past the end of
    // its line's own room is beside it, not under it.
    let run = asked.across.min(width).max(right - left);
    let (from, to) = if asked.rtl {
        (right - run, right)
    } else {
        (left, left + run)
    };
    let (from, to) = (from.max(page.0), to.min(page_right));
    let least = if asked.loose { 4 } else { 2 };
    let bottom = top + h;
    // In whole steps: added up, a step is lost beside a large enough number.
    let columns = steps(to - from, step).saturating_sub(1);
    let met = (0..steps(limit_down - bottom, step)).find(|down| {
        let y = bottom + (*down as f32 + 0.5) * step;
        (1..=columns)
            .filter(|k| seen.ink(from + *k as f32 * step, y))
            .take(least)
            .count()
            >= least
    });
    let bottom = match met {
        Some(down) => bottom + down as f32 * step - 0.1 * size,
        None => limit_down,
    };
    Ok(Room {
        width,
        height: (bottom - top).max(h),
    })
}

/// How many steps a way is, `MOST` at most: more than the page is drawn with.
fn steps(way: f32, step: f32) -> usize {
    const MOST: f32 = 16_000.0;
    (way / step).ceil().clamp(0.0, MOST) as usize
}

/// How far a line may run from its start edge before it meets something.
fn across(
    seen: &Seen,
    rtl: bool,
    (left, right): (f32, f32),
    (limit_left, limit_right): (f32, f32),
    (top, h): (f32, f32),
    size: f32,
) -> f32 {
    let step = 1.0 / seen.px;
    // From above its letters to under their tails, no taller than the page
    // is on its longer side.
    let band = (h - 0.05 * size).max(2.0 * step);
    let rows = steps(band, step).clamp(2, seen.width.max(seen.height) as usize + 2);
    let start = if rtl { right } else { left };
    let far = if rtl {
        (start - limit_left).max(0.0)
    } else {
        (limit_right - start).max(0.0)
    };
    let columns = steps(far, step);
    let place = |k: usize| {
        let along = (k as f32 + 0.5) * step;
        if rtl {
            start - along
        } else {
            start + along
        }
    };
    let row = |r: usize| top + 0.05 * size + (r as f32 + 0.5) * step;
    // A rule under the words is there to be written on, and so is a row of
    // dots: neither stops a line. A rule's row is one long run of ink; dots
    // are too low to count below.
    let long = ((4.0 * size).max(36.0) / step) as usize;
    let mut is_rule: Vec<bool> = (0..rows)
        .map(|r| {
            let (mut run, mut longest) = (0, 0);
            for k in 0..columns {
                run = if seen.ink(place(k), row(r)) {
                    run + 1
                } else {
                    0
                };
                longest = longest.max(run);
            }
            longest >= long.min(columns.max(1))
        })
        .collect();
    let thick = (RULE / step).ceil() as usize;
    let mut r = 0;
    while r < rows {
        let end = (r..rows).find(|&k| !is_rule[k]).unwrap_or(rows);
        if end - r > thick {
            is_rule[r..end].fill(false);
        }
        r = end + 1;
    }
    let open: Vec<usize> = (0..rows).filter(|&r| !is_rule[r]).collect();
    let enough = ((0.18 * open.len() as f32).ceil() as usize).max(3);
    let mut before = false;
    for k in 0..columns {
        let inked = open.iter().filter(|&&r| seen.ink(place(k), row(r))).count();
        if inked * 10 >= open.len() * 6 || (before && inked >= enough) {
            let at = (k as f32 - f32::from(u8::from(before))) * step;
            return (at - BESIDE * size).max(0.0);
        }
        before = inked >= enough;
    }
    far
}
