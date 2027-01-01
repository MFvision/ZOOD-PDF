//! Words that the picture under a page's text has too.
//!
//! On a page that is one image, with its words again as text on top, taking
//! the text off leaves the words standing in the picture, and what replaces
//! them would be drawn over them. They are painted over, in the colour they
//! stand on, and no further than that reaches.
use warraq_pdf::blocks::Cover;
use warraq_render::Bitmap;

use crate::edit_view::Rect;
use crate::ground::{apart, Colour, Ground, INK};
use crate::Document;

/// Whether a picture under a paragraph draws its words too.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum PictureWords {
    None,
    /// It does, on one colour: the box to paint in it.
    Under(Cover),
    /// It does, on something no one colour can cover.
    Uncoverable,
}

/// How far past their box letters may reach, in their size and in points at
/// least; and how much of a line's box, over its letters and under them, is
/// asked for none.
const PAST: (f32, f32) = (0.3, 2.0);
const SPARE: f32 = 0.2;
/// The middle of a line's letters, in its size, from the top of its box and
/// from its foot.
const MIDDLE: f32 = 0.6;
/// Less ink than this many pixels, or than one in so many, is no word.
const LEAST: (usize, usize) = (12, 50);
/// A row that is this full of something else is a rule under the words, or
/// lies past the end of what they stand on: nine tenths.
const FULL: (usize, usize) = (9, 10);

/// The page as it is drawn: the colour of a pixel, over white as it is shown.
struct Drawn<'a>(&'a Bitmap);

impl Drawn<'_> {
    fn colour(&self, x: i64, y: i64) -> Colour {
        let (width, height) = (i64::from(self.0.width), i64::from(self.0.height));
        let at = y.clamp(0, height - 1) * width + x.clamp(0, width - 1);
        let Some(p) = self.0.rgba.get(4 * at as usize..4 * at as usize + 4) else {
            return [255.0; 3];
        };
        let a = f32::from(p[3]) / 255.0;
        [0, 1, 2].map(|c| f32::from(p[c]) * a + 255.0 * (1.0 - a))
    }
}

/// What is seen between the lines of a box, against what it stands on: how
/// much ink, and how often it begins and ends along its rows. A coloured label
/// begins and ends once, words do at every letter.
#[derive(Default)]
struct Ink {
    pixels: usize,
    turns: usize,
}

impl Ink {
    fn of(
        drawn: &Drawn,
        ground: Colour,
        across: std::ops::RangeInclusive<i64>,
        down: std::ops::RangeInclusive<i64>,
    ) -> Ink {
        let mut ink = Ink::default();
        for y in down {
            let mut on = false;
            for x in across.clone() {
                let now = apart(drawn.colour(x, y), ground) > INK;
                ink.pixels += usize::from(now);
                ink.turns += usize::from(now != on);
                on = now;
            }
            ink.turns += usize::from(on);
        }
        ink
    }
}

impl Document {
    /// The colour of the words in a box of the page, set at `size`, as the
    /// page without its text shows them: each part from 0 to 1.
    pub(crate) fn colour_in_picture(
        &self,
        index: usize,
        (x, y, w, h): Rect,
        size: f32,
    ) -> Option<[f32; 3]> {
        let page = self.page_seen(index, false).ok()??;
        let (width, _) = self.page_size(index).ok()?;
        if page.width == 0 || page.height == 0 || !(width > 0.0 && w > 0.0 && h > 0.0) {
            return None;
        }
        let px = page.width as f32 / width;
        let picture = Drawn(&page);
        let at = |x: f32, y: f32| Some(picture.colour((x * px) as i64, (y * px) as i64));
        let pad = (PAST.0 * size).max(PAST.1);
        let ground = Ground::of(at, (x, y, w, h), pad, 2.0 / px)?;
        let words = ground.words(at, (x, y, w, h), 1.0 / px)?;
        Some(words.map(|v| v / 255.0))
    }

    /// Whether the words in a box of the page, set at `size`, are in the
    /// picture under them as well, and what to paint over them there. Over a
    /// photo nothing is covered, rather than paint a box on it.
    pub(crate) fn picture_words(
        &self,
        index: usize,
        (x, y, w, h): Rect,
        size: f32,
    ) -> Option<PictureWords> {
        let (page_width, page_height) = self.page_size(index).ok()?;
        if !(page_width > 0.0 && page_height > 0.0 && w > 0.0 && h > 0.0) {
            return None;
        }
        let without = self.page_seen(index, false).ok()??;
        let shown = self.page_seen(index, true).ok()??;
        let (width, height) = (i64::from(without.width), i64::from(without.height));
        let same_size = (shown.width, shown.height) == (without.width, without.height);
        if width == 0 || height == 0 || !same_size {
            return None;
        }
        let px = width as f32 / page_width;
        // Kept on the picture: a box from a hostile file can be 10^30 points
        // wide, and walking its edge pixel by pixel filled gigabytes.
        let across = |v: f32| (v * px).clamp(0.0, (width - 1) as f32) as i64;
        let down = |v: f32| (v * px).clamp(0.0, (height - 1) as f32) as i64;
        let pad = (PAST.0 * size).max(PAST.1);
        let (left, right) = (across(x - pad), across(x + w + pad));
        let (top, foot) = (down(y - pad), down(y + h + pad));
        let all = (left, top, right, foot);
        if right - left < 4 || foot - top < 4 {
            return None;
        }
        let picture = Drawn(&without);
        let at = |x: f32, y: f32| Some(picture.colour(across(x), down(y)));
        let ground = Ground::of(at, (x, y, w, h), pad, 2.0 / px)?;

        // Most of what the page shows there must be in the picture too: a rule
        // or a label under ordinary text is not taken for words.
        let columns = across(x)..=across(x + w);
        let spare = (SPARE * size).min(0.25 * h);
        let rows = down(y + spare)..=down(y + h - spare);
        let ink = Ink::of(&picture, ground.colour, columns.clone(), rows.clone());
        let seen = Ink::of(&Drawn(&shown), ground.colour, columns.clone(), rows.clone());
        let looked = columns.count() * rows.count();
        if ink.pixels < LEAST.0
            || ink.pixels * LEAST.1 < looked
            || ink.pixels * 2 < seen.pixels
            || ink.turns * 2 < seen.turns
        {
            return None;
        }
        if !ground.even {
            return Some(PictureWords::Uncoverable);
        }

        // From the middle of the words outwards, up to where something else
        // is: the rule they stand on, or the paper round a dark band.
        let other = |x: i64, y: i64| apart(picture.colour(x, y), ground.colour) > INK;
        let is_full = |ink: usize, of: i64| ink * FULL.1 >= FULL.0 * (of + 1) as usize;
        let row_ends = |y: &i64| {
            is_full(
                (left..=right).filter(|x| other(*x, *y)).count(),
                right - left,
            )
        };
        let middle = (MIDDLE * size).min(0.5 * h);
        let (first, last) = (down(y + middle), down(y + h - middle));
        let top = (top..first).rev().take_while(|y| !row_ends(y)).last();
        let top = top.unwrap_or(first);
        let foot = (last + 1..=foot).take_while(|y| !row_ends(y)).last();
        let foot = foot.unwrap_or(last);
        let column_ends =
            |x: &i64| is_full((top..=foot).filter(|y| other(*x, *y)).count(), foot - top);
        let (first, last) = (across(x), across(x + w));
        let left = (left..first).rev().take_while(|x| !column_ends(x)).last();
        let left = left.unwrap_or(first);
        let right = (last + 1..=right).take_while(|x| !column_ends(x)).last();
        let right = right.unwrap_or(last);
        // Where nothing was met, past the box by all that letters may reach.
        let start =
            |at: i64, all: i64, wanted: f32| if at == all { wanted } else { at as f32 / px };
        let end = |at: i64, all: i64, wanted: f32| {
            if at == all {
                wanted
            } else {
                (at + 1) as f32 / px
            }
        };
        let (x0, y0) = (start(left, all.0, x - pad), start(top, all.1, y - pad));
        let (x1, y1) = (
            end(right, all.2, x + w + pad),
            end(foot, all.3, y + h + pad),
        );
        Some(PictureWords::Under(Cover {
            area: (x0, y0, x1 - x0, y1 - y0),
            rgb: ground.colour.map(|v| v / 255.0),
        }))
    }
}
