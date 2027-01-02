//! The boxes of a match on a line that slants, as in a stamp or a skewed title.
//!
//! A mark is square to the page. Round letters on a slant it reaches over the
//! ones beside them, and the redaction takes a letter whose middle is under a
//! mark: «كتابهم» on a slant of 7 degrees lost its «هم» with «كتاب», and at 45
//! degrees no word went alone (2027-01-01). So the boxes here are made the
//! other way round: each holds the middle of letters of the match, and is then
//! as large as the letters beside them let it be. One that no single box can
//! take is cut in two, down to a letter at a time.
//!
//! Every letter of the match has its middle in a box, whatever that costs the
//! letters beside it: nothing of a redacted word may stay.
use std::cell::Cell;

use warraq_pdf::share_of_letter;
use warraq_text::{PositionedGlyph, TextLine};

use super::redact::{axes, bounds, char_places, Quad, Rect, INSIDE};
use crate::LetterInk;

type Box4 = [f32; 4];

/// Where the middle of a letter can be, in ems over its line: between that of
/// the lowest and the tallest letter a font can have (`warraq_pdf`'s
/// `redaction::fonts`), and a little more.
const MIDDLES: (f32, f32) = (0.12, 0.45);
/// How much of a letter beside may lie under a box, as a part of it: the
/// redaction takes two fifths, of a letter as tall as its font says.
const TOUCHED: f32 = 0.12;
/// How far outside a box the middle of a letter beside stays, in points.
const OFF: f32 = 0.1;
/// Halvings in looking for how large a box may be: to a thousandth.
const STEPS: usize = 10;
/// How many letters may be looked at for the boxes of one page. A page of small
/// print, every word of it asked for, needs some millions; one with hundreds
/// of lines on the same spot took eight seconds without a limit.
const MAX_LOOKS: usize = 30_000_000;

/// A letter as it stands on the page.
#[derive(Clone)]
struct Standing {
    quad: Quad,
    /// From the lowest its middle can be to the highest.
    middle: [(f32, f32); 2],
    around: Box4,
}

impl Standing {
    /// The letter with its middle at `at` on its line, `wide` along it.
    fn new(at: (f32, f32), wide: f32, angle: f32, size: f32) -> Standing {
        let (s, c) = angle.sin_cos();
        let p = |on: f32, up: f32| (at.0 + on * c - up * s, at.1 - up * c - on * s);
        let half = wide / 2.0;
        let (top, foot) = (size, -0.2 * size);
        let quad = [p(-half, top), p(half, top), p(half, foot), p(-half, foot)];
        Standing {
            quad,
            middle: [p(0.0, MIDDLES.0 * size), p(0.0, MIDDLES.1 * size)],
            around: corners(&bounds(&[quad])),
        }
    }

    /// Would a redaction of `b` take this letter?
    fn goes(&self, b: &Box4) -> bool {
        meet(&self.around, b)
            && (crosses(self.middle, b) || share_of_letter(&self.quad, b) > TOUCHED)
    }
}

/// Whose a letter is.
#[derive(Clone, Copy)]
enum Of {
    /// Of a line, and where its middle stands on it.
    Line(usize, (f32, f32)),
    /// The shadow of such a letter.
    Shadow(usize, (f32, f32)),
    /// The shadow of one that stands here and is in no line.
    Lone((f32, f32)),
}

/// Every letter of a page as it stands, from the left.
pub(super) struct Letters {
    all: Vec<(Of, Standing)>,
    widest: f32,
    /// What is left of `MAX_LOOKS`.
    looks: Cell<usize>,
}

impl Letters {
    /// Those of `lines`, whose letters paint `inks`, and the second copies.
    pub fn of(
        lines: &[TextLine],
        inks: &[Vec<LetterInk>],
        copies: &[((f32, f32), PositionedGlyph)],
    ) -> Letters {
        let mut all = vec![];
        for (li, (line, own)) in lines.iter().zip(inks).enumerate() {
            let (angle, size) = match &line.turned {
                Some(turned) => (turned.angle, turned.size),
                None => (0.0, line.height / 1.2),
            };
            // A dot or a vowel sign has no room of its own: it goes with its
            // letter, and stays with it.
            for i in own.iter().filter(|i| i.wide > 0.01 * size) {
                if let Some(at) = i.place {
                    all.push((Of::Line(li, at), Standing::new(at, i.wide, angle, size)));
                }
            }
        }
        // A shadow is its letter's: known by where the letter stands, and not
        // by how high over the line, for words in Nastaliq climb.
        let mut letters: Vec<((f32, f32), Of)> = vec![];
        if !copies.is_empty() {
            letters = all
                .iter()
                .map(|(of, l)| (middle_of(&l.quad), *of))
                .collect();
            letters.sort_by(|a, b| a.0 .0.total_cmp(&b.0 .0));
        }
        let letter_at = |at: (f32, f32), near: f32| {
            let first = letters.partition_point(|l| l.0 .0 < at.0 - near);
            let here = letters[first..]
                .iter()
                .take_while(|l| l.0 .0 <= at.0 + near);
            let mut here = here.filter(|l| (l.0 .1 - at.1).abs() <= near);
            match here.next() {
                Some((_, Of::Line(li, place))) => Of::Shadow(*li, *place),
                _ => Of::Lone(at),
            }
        };
        for (at, copy) in copies {
            if copy.advance > 0.01 * copy.size {
                let half = copy.advance / 2.0;
                let (s, c) = copy.angle.sin_cos();
                let middle = (copy.x + half * c, copy.y - half * s);
                let stands = Standing::new(middle, copy.advance, copy.angle, copy.size);
                all.push((letter_at(*at, 0.05 * copy.size), stands));
            }
        }
        all.retain(|(_, l)| l.around.iter().all(|v| v.is_finite()));
        all.sort_by(|a, b| a.1.around[0].total_cmp(&b.1.around[0]));
        let widest = (all.iter().map(|(_, l)| l.around[2] - l.around[0])).fold(0.0, f32::max);
        Letters {
            all,
            widest,
            looks: Cell::new(MAX_LOOKS),
        }
    }

    /// Takes `n` looks; none where the page has had all it may.
    fn look(&self, n: usize) -> Option<()> {
        self.looks.set(self.looks.get().checked_sub(n)?);
        Some(())
    }

    /// The boxes of the chars `start..end` of `line`, the `li`th, which slants;
    /// none where they cannot be made so, past `MAX_LOOKS` too.
    pub fn boxes(&self, line: &TextLine, li: usize, start: usize, end: usize) -> Option<Vec<Rect>> {
        let turned = line.turned.as_ref().filter(|_| axes(line).is_none())?;
        self.look(turned.spans.len())?;
        let (s, c) = turned.angle.sin_cos();
        // A point of the page in the line's own frame: along it, across it.
        let frame = |(x, y): (f32, f32)| (x * c - y * s, x * s + y * c);
        // The stretches of the line that hold only chars of the match.
        let mut chars: Vec<(f32, f32, bool)> = (char_places(line).into_iter().enumerate())
            .filter(|(_, (a, b, _))| b > a)
            .map(|(i, (a, b, _))| (a, b, (start..end).contains(&i)))
            .collect();
        chars.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut stretches: Vec<(f32, f32)> = vec![];
        let mut open = false;
        for (a, b, matched) in &chars {
            match stretches.last_mut() {
                Some(last) if open && *matched => last.1 = last.1.max(*b),
                _ if *matched => stretches.push((*a, *b)),
                _ => {}
            }
            open = *matched;
        }
        let (first, last) = (stretches.first()?.0, stretches.last()?.1);
        let of_match = |along: f32| stretches.iter().any(|(a, b)| (*a..=*b).contains(&along));
        // The letters about the match, in reach of it and of its shadow.
        let reach = 3.0 * turned.size;
        let (top, foot) = (turned.baseline - reach, turned.baseline + reach);
        let (from, to) = (first - reach, last + reach);
        let about = corners(&bounds(&[[
            turned.on_page(from, top),
            turned.on_page(to, top),
            turned.on_page(to, foot),
            turned.on_page(from, foot),
        ]]));
        let mut own: Vec<(f32, f32, Standing)> = vec![];
        let mut beside: Vec<&Standing> = vec![];
        // Where letters of this line stand along it, to tell a space.
        let mut drawn: Vec<f32> = vec![];
        for (of, letter) in self.standing_from(about[0], about[2]) {
            self.look(1)?;
            if !meet(&letter.around, &about) {
                continue;
            }
            let mine = match of {
                Of::Line(k, at) if *k == li => {
                    let along = frame(*at).0;
                    drawn.push(along);
                    of_match(along)
                }
                Of::Shadow(k, at) => *k == li && of_match(frame(*at).0),
                Of::Line(..) => false,
                Of::Lone(at) => {
                    let (along, across) = frame(*at);
                    if (turned.baseline - across).abs() > 2.0 * turned.size || !of_match(along) {
                        continue;
                    }
                    true
                }
            };
            if mine {
                let ends = [letter.quad[0], letter.quad[1]].map(|p| frame(p).0);
                own.push((ends[0], ends[1], letter.clone()));
            } else {
                beside.push(letter);
            }
        }
        // A char nothing is painted for, a space, goes and stays as a letter.
        drawn.sort_by(f32::total_cmp);
        let mut spaces: Vec<Standing> = vec![];
        for (a, b, matched) in &chars {
            let next = drawn.partition_point(|d| d < a);
            if drawn.get(next).is_some_and(|d| d <= b) || *b < from || *a > to {
                continue;
            }
            let middle = turned.on_page((a + b) / 2.0, turned.baseline);
            let space = Standing::new(middle, b - a, turned.angle, turned.size);
            match matched {
                true => own.push((*a, *b, space)),
                false => spaces.push(space),
            }
        }
        beside.extend(&spaces);
        beside.sort_by(|a, b| a.around[0].total_cmp(&b.around[0]));
        own.sort_by(|a, b| a.0.total_cmp(&b.0));
        // A box reaches past the letters by no more than a quarter of their
        // height, never over the next line: see `match_boxes`.
        let steep = s.abs().min(c.abs()).max(1e-3);
        let longest = 0.3 * turned.size / steep;
        let mut out = vec![];
        let mut rest = &own[..];
        while let Some((from, _, _)) = rest.first() {
            let more = rest[1..].iter().take_while(|l| l.1 - from <= longest);
            let (piece, after) = rest.split_at(1 + more.count());
            let letters: Vec<&Standing> = piece.iter().map(|l| &l.2).collect();
            self.cut(&letters, &beside, &mut out)?;
            rest = after;
        }
        Some(out)
    }

    /// Boxes that take `letters` and none of `beside`, which is from the left.
    /// None past `MAX_LOOKS`.
    fn cut(&self, letters: &[&Standing], beside: &[&Standing], out: &mut Vec<Rect>) -> Option<()> {
        let quads: Vec<Quad> = letters.iter().map(|l| l.quad).collect();
        let whole = corners(&bounds(&quads));
        let mut least = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        for (x, y) in letters.iter().flat_map(|l| l.middle) {
            least = [
                least[0].min(x - INSIDE),
                least[1].min(y - INSIDE),
                least[2].max(x + INSIDE),
                least[3].max(y + INSIDE),
            ];
        }
        let first = beside.partition_point(|l| l.around[0] < whole[0] - self.widest);
        let near: Vec<&Standing> = (beside[first..].iter())
            .take_while(|l| l.around[0] <= whole[2])
            .filter(|l| l.goes(&whole))
            .copied()
            .collect();
        // Four sides of a box are tried for each.
        self.look(beside.len() - first + 4 * STEPS * near.len())?;
        if let Some(b) = drawn_in(whole, &least, &near) {
            out.push(rect(&b));
            return Some(());
        }
        if letters.len() > 1 {
            let (a, b) = letters.split_at(letters.len() / 2);
            self.cut(a, beside, out)?;
            return self.cut(b, beside, out);
        }
        // One letter: from every side at once, as far as it must.
        let b = largest(
            |t| std::array::from_fn(|i| least[i] + (whole[i] - least[i]) * t),
            |b| near.iter().all(|l| !l.goes(b)),
        );
        out.push(rect(&b.unwrap_or(least)));
        Some(())
    }

    fn standing_from(&self, from: f32, to: f32) -> impl Iterator<Item = &(Of, Standing)> {
        let first = (self.all).partition_point(|(_, l)| l.around[0] < from - self.widest);
        self.all[first..]
            .iter()
            .take_while(move |(_, l)| l.around[0] <= to)
    }
}

/// `b` with a side brought in for each of `near` it would take, the one that
/// costs least, and never past `least`; none where that does not do.
fn drawn_in(mut b: Box4, least: &Box4, near: &[&Standing]) -> Option<Box4> {
    let area = |b: &Box4| (b[2] - b[0]) * (b[3] - b[1]);
    for l in near {
        if !l.goes(&b) {
            continue;
        }
        let ways = (0..4).filter_map(|side| {
            let at = |t: f32| {
                let mut moved = b;
                moved[side] = least[side] + (b[side] - least[side]) * t;
                moved
            };
            largest(at, |b| !l.goes(b))
        });
        b = ways.max_by(|a, b| area(a).total_cmp(&area(b)))?;
    }
    Some(b)
}

/// The box `at` the largest part, from nothing to one, that is `well`; none
/// where none is. What is well is so for every smaller part.
fn largest(at: impl Fn(f32) -> Box4, well: impl Fn(&Box4) -> bool) -> Option<Box4> {
    if !well(&at(0.0)) {
        return None;
    }
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..STEPS {
        let middle = (low + high) / 2.0;
        match well(&at(middle)) {
            true => low = middle,
            false => high = middle,
        }
    }
    Some(at(low))
}

/// Does the line between two points come within `OFF` of `b`?
fn crosses([a, z]: [(f32, f32); 2], b: &Box4) -> bool {
    let (mut from, mut to) = (0.0f32, 1.0f32);
    for (start, step, low, high) in [
        (a.0, z.0 - a.0, b[0] - OFF, b[2] + OFF),
        (a.1, z.1 - a.1, b[1] - OFF, b[3] + OFF),
    ] {
        if step.abs() < 1e-6 {
            if start < low || start > high {
                return false;
            }
            continue;
        }
        let (s, e) = ((low - start) / step, (high - start) / step);
        from = from.max(s.min(e));
        to = to.min(s.max(e));
    }
    from <= to
}

fn middle_of(quad: &Quad) -> (f32, f32) {
    let sum = quad.iter().fold((0.0, 0.0), |s, p| (s.0 + p.0, s.1 + p.1));
    (sum.0 / 4.0, sum.1 / 4.0)
}

fn meet(a: &Box4, b: &Box4) -> bool {
    a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

fn corners(r: &Rect) -> Box4 {
    [r.x, r.y, r.x + r.width, r.y + r.height]
}

fn rect(b: &Box4) -> Rect {
    Rect {
        x: b[0],
        y: b[1],
        width: b[2] - b[0],
        height: b[3] - b[1],
    }
}
