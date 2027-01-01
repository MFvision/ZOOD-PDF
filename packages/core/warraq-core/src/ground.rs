//! What words stand on, on the page as it is drawn.
//!
//! Most often that is the paper round them. But a table's heading row may be a
//! dark band no taller than its words, and a marker's stroke is often as long
//! as they are and no longer. The paper round these is not what the words
//! stand on: taken for it, the band was something in their way, and painted
//! over where a picture had words.
use std::collections::HashMap;

use crate::edit_view::Rect;

/// Red, green and blue, each from 0 to 255.
pub(crate) type Colour = [f32; 3];

/// How far a colour is from another (0 to 765) before it is something else,
/// and how near it is as long as it is the same, on paper that was scanned.
pub(crate) const INK: f32 = 96.0;
pub(crate) const SAME: f32 = 48.0;

/// Places asked for along each side of a box, across it and down it, at most.
const MOST_ROUND: f32 = 4000.0;
const MOST_ACROSS: f32 = 160.0;
const MOST_DOWN: f32 = 80.0;
/// Of a line's height, from here to there is where its letters are; and what
/// is close beside a box is asked for in so many steps.
const LETTERS: (f32, f32) = (0.25, 0.85);
const BESIDE: usize = 4;
/// What is round words shows between their letters where they stand on it: at
/// least this much of as often as what is there most. Heavy letters may take
/// more of a box than they leave, light ones on a band a quarter of it.
const SHOWS: f32 = 0.45;

pub(crate) fn apart(a: Colour, b: Colour) -> f32 {
    (0..3).map(|k| (a[k] - b[k]).abs()).sum()
}

/// The colour that is there most often, of sixteen steps of each of its
/// parts: the middle of all that fall into its step.
fn most(colours: impl IntoIterator<Item = Colour>) -> Option<Colour> {
    let mut kinds: HashMap<[u8; 3], (usize, Colour)> = HashMap::new();
    for colour in colours {
        let kind = kinds
            .entry(colour.map(|v| (v as u8) >> 4))
            .or_insert((0, [0.0; 3]));
        kind.0 += 1;
        for (sum, v) in kind.1.iter_mut().zip(colour) {
            *sum += v;
        }
    }
    let (_, (n, sum)) = kinds.iter().max_by_key(|(kind, (n, _))| (*n, **kind))?;
    Some(sum.map(|v| v / *n as f32))
}

/// Places from one end of a way to the other, about a step apart.
fn along(from: f32, way: f32, step: f32, at_most: f32) -> impl Iterator<Item = f32> + Clone {
    let steps = (way / step).clamp(1.0, at_most) as usize;
    (0..=steps).map(move |k| from + way * k as f32 / steps as f32)
}

/// What a box of words stands on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Ground {
    pub colour: Colour,
    /// What most of the ring round the box is.
    pub round: Colour,
    /// Whether it is one colour: over a photo none is.
    pub even: bool,
}

impl Ground {
    /// Looks at a box and round it, `pad` away, where `colour` tells what is
    /// at a place of the page.
    pub fn of(
        colour: impl Fn(f32, f32) -> Option<Colour>,
        (x, y, w, h): Rect,
        pad: f32,
        step: f32,
    ) -> Option<Ground> {
        let seen = |(x, y): (f32, f32)| colour(x, y);
        let sides = along(x - pad, w + 2.0 * pad, step, MOST_ROUND)
            .flat_map(|x| [(x, y - pad), (x, y + h + pad)]);
        let ends = along(y - pad, h + 2.0 * pad, step, MOST_ROUND)
            .flat_map(|y| [(x - pad, y), (x + w + pad, y)]);
        let ring: Vec<Colour> = sides.chain(ends).filter_map(seen).collect();
        let round = most(ring.iter().copied())?;
        let like = |of: &[Colour], colour: Colour| -> usize {
            of.iter().filter(|c| apart(**c, colour) <= SAME).count()
        };
        let paper = Ground {
            colour: round,
            round,
            even: 4 * like(&ring, round) >= 3 * ring.len(),
        };

        let inside = inside(&seen, (x, y, w, h), step);
        let Some(within) = most(inside.iter().copied()).filter(|c| apart(*c, round) > SAME) else {
            return Some(paper);
        };
        // A band goes on beside its words, heavy letters do not.
        let level = along(
            y + LETTERS.0 * h,
            (LETTERS.1 - LETTERS.0) * h,
            step,
            MOST_DOWN,
        );
        let close = (1..=BESIDE).flat_map(|k| {
            let off = pad * k as f32 / BESIDE as f32;
            let ends = move |y| [(x - off, y), (x + w + off, y)];
            level.clone().flat_map(ends)
        });
        let goes_on = most(close.filter_map(seen)).is_some_and(|c| apart(c, within) <= SAME);
        let (paper_shows, shows) = (like(&inside, round), like(&inside, within));
        // Of paper with a pattern no one colour says how much shows.
        let shows_through = !paper.even || paper_shows as f32 >= SHOWS * shows as f32;
        if !goes_on && shows_through {
            return Some(paper);
        }
        Some(Ground {
            colour: within,
            round,
            even: 2 * shows >= inside.len(),
        })
    }

    /// The colour of the words in a box that stand on this, as their strokes
    /// have it at their fullest.
    pub fn words(
        &self,
        colour: impl Fn(f32, f32) -> Option<Colour>,
        at: Rect,
        step: f32,
    ) -> Option<Colour> {
        let mut ink = inside(&|(x, y)| colour(x, y), at, step);
        ink.retain(|c| apart(*c, self.colour) > INK);
        ink.sort_by(|a, b| apart(*b, self.colour).total_cmp(&apart(*a, self.colour)));
        ink.truncate(ink.len().div_ceil(10));
        most(ink)
    }
}

/// What is at places all over a box.
fn inside(
    seen: &impl Fn((f32, f32)) -> Option<Colour>,
    (x, y, w, h): Rect,
    step: f32,
) -> Vec<Colour> {
    let across = along(x, w, step, MOST_ACROSS);
    along(y, h, step, MOST_DOWN)
        .flat_map(|y| across.clone().map(move |x| (x, y)))
        .filter_map(seen)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: Colour = [255.0; 3];
    const BLACK: Colour = [0.0; 3];
    const NAVY: Colour = [30.0, 50.0, 90.0];
    const YELLOW: Colour = [255.0, 255.0, 0.0];
    /// The box of words of size 10 that begin at 100, 100.
    const WORDS: Rect = (100.0, 100.0, 80.0, 12.0);

    /// Letters whose strokes take `strokes` of every 5 points across, from
    /// the top of the capitals to the baseline.
    fn letter(x: f32, y: f32, strokes: f32) -> bool {
        (100.0..180.0).contains(&x) && (103.0..110.0).contains(&y) && x % 5.0 < strokes
    }

    fn within(x: f32, y: f32, (x0, y0, w, h): Rect) -> bool {
        (x0..x0 + w).contains(&x) && (y0..y0 + h).contains(&y)
    }

    fn ground(colour: impl Fn(f32, f32) -> Colour) -> Ground {
        Ground::of(|x, y| Some(colour(x, y)), WORDS, 3.0, 0.5).unwrap()
    }

    #[test]
    fn words_stand_on_the_paper_round_them() {
        for strokes in [0.0, 1.0, 4.0] {
            let found = ground(|x, y| if letter(x, y, strokes) { BLACK } else { WHITE });
            assert_eq!((found.colour, found.even), (WHITE, true), "{strokes} of 5");
        }
        // As the page's other ink does: a rule, the next column's words.
        let found = ground(|x, y| match (x, y) {
            _ if letter(x, y, 1.5) || (112.0..113.0).contains(&y) => BLACK,
            _ if letter(x - 90.0, y, 1.5) => BLACK,
            _ => WHITE,
        });
        assert_eq!(found.colour, WHITE);
    }

    #[test]
    fn a_band_no_taller_than_its_words_is_what_they_stand_on() {
        let band = (60.0, 101.0, 300.0, 10.5);
        let found = ground(|x, y| match (x, y) {
            _ if letter(x, y, 1.5) => WHITE,
            _ if within(x, y, band) => NAVY,
            _ => WHITE,
        });
        assert_eq!((found.colour, found.round, found.even), (NAVY, WHITE, true));
        // Without its words, and as long as they are.
        let found = ground(|x, y| if within(x, y, band) { NAVY } else { WHITE });
        assert_eq!(found.colour, NAVY);
        let found = ground(|x, y| match (x, y) {
            _ if letter(x, y, 1.5) => BLACK,
            _ if within(x, y, WORDS) => YELLOW,
            _ => WHITE,
        });
        assert_eq!((found.colour, found.round), (YELLOW, WHITE));
    }

    #[test]
    fn a_label_behind_part_of_a_line_is_not() {
        let found = ground(|x, y| match (x, y) {
            _ if letter(x, y, 1.5) => BLACK,
            _ if within(x, y, (98.0, 99.0, 34.0, 14.0)) => YELLOW,
            _ => WHITE,
        });
        assert_eq!(found.colour, WHITE);
    }

    #[test]
    fn words_on_a_pattern_are_not_what_they_stand_on() {
        let found = ground(|x, y| match (x, y) {
            _ if letter(x, y, 4.0) => BLACK,
            _ if ((x + 500.0).floor() + (y + 500.0).floor()) % 2.0 == 0.0 => WHITE,
            _ => [120.0; 3],
        });
        assert!(found.colour != BLACK && !found.even, "{found:?}");
    }

    #[test]
    fn a_photo_is_no_one_colour() {
        let photo = |x: f32, y: f32| [(x * 7.0) % 256.0, (y * 31.0) % 256.0, (x * y) % 256.0];
        assert!(!ground(photo).even);
    }

    #[test]
    fn the_words_colour_is_that_of_full_strokes() {
        // Thin strokes, each with a paler edge.
        let look = |x: f32, y: f32| match x % 5.0 {
            _ if !letter(x, y, 1.5) => Some(NAVY),
            part if part < 0.5 => Some(WHITE),
            _ => Some([140.0, 150.0, 170.0]),
        };
        let ground = Ground {
            colour: NAVY,
            round: WHITE,
            even: true,
        };
        assert_eq!(ground.words(look, WORDS, 0.5), Some(WHITE));
        assert_eq!(ground.words(|_, _| Some(NAVY), WORDS, 0.5), None);
    }

    #[test]
    fn places_no_page_has_do_no_harm() {
        let huge = (-1.0e30, 5.0, 2.0e30, f32::MAX);
        assert!(Ground::of(|_, _| Some(WHITE), huge, 3.0, 0.5).is_some());
        assert_eq!(Ground::of(|_, _| None, WORDS, 3.0, 0.5), None);
        let nowhere = (f32::NAN, 0.0, f32::NAN, 0.0);
        assert!(Ground::of(|_, _| Some(WHITE), nowhere, 3.0, 0.5).is_some());
    }
}
