//! Where a scanned form expects to be written on.
//!
//! `super::scan` says what a page's picture shows: lines, dots, small boxes,
//! print. This says which of them are places to write on, the way a person
//! sees it before reading a word: a line with a label at its start, an empty
//! cell beside a written one, a box with words next to it. The rest (the rule
//! under a heading, the sides of a table of figures, a frame) is not.
//!
//! Cells, labels, names and kinds are worked out by `super::detect`, from the
//! picture's lines and the page's words as from any other page's. Whether
//! something is written in a place is always read from the ink, never from
//! the words: reading the page first gives the blanks their names, and leaves
//! them where they were.
//!
//! * `boxes`: cells of tables, boxes, letter boxes, boxes to tick.
//! * `lines`: ruled and dotted lines, and dates in three parts.
//! * `words`: the words of a reading, set on the ink they were read from.
//! * `names`: which of them each place is named after.
mod boxes;
mod lines;
pub(super) mod names;
mod words;

use std::collections::HashSet;

use warraq_text::PositionedGlyph;

use super::detect::{
    beside, further, inside, marks_of, reads_from_right, same_place, settled, Found, Mark,
    Proposal, Rule,
};
use super::scan::{Line, Seen};

/// Candidates of a kind judged on one page at most, and places proposed; a
/// form has some tens of them, and one full of boxes some hundreds. A page
/// with more is a pattern, and gets none.
const MAX_CANDIDATES: usize = 1500;

/// A page's picture, with what the page has besides. Everything is in points
/// of the page set straight (`Seen`).
pub struct PicturePage<'a> {
    pub width: f32,
    pub height: f32,
    pub seen: &'a Seen,
    /// The words read off the picture, a glyph for each letter or each word:
    /// they name, no more.
    pub words: &'a [PositionedGlyph],
    /// Where the page's pictures lie: nothing outside them is proposed.
    pub pictures: &'a [[f32; 4]],
    /// Fields the page already has.
    pub existing: &'a [[f32; 4]],
}

/// Proposes fields for a page's picture.
pub fn detect_in_picture(page: &PicturePage) -> Vec<Proposal> {
    let groups = boxes::closing(page.seen);
    let mut cells = boxes::closed(&groups, page.seen, page.width, page.height);
    cells.extend(&page.seen.dashed);
    let sheet = Sheet::new(page, cells);
    let mut votes = Votes::default();

    let mut found: Vec<Found> = Vec::new();
    let mut rows = boxes::letter_boxes(&sheet);
    let sides: Vec<Rule> = groups.concat().iter().map(|(rule, _)| *rule).collect();
    let lines = lines::Lines::of(&sheet, &sides, &mut rows);
    let in_a_row = |r: [f32; 4]| {
        rows.iter()
            .any(|(row, _)| inside(*row, (r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0))
    };
    found.extend(rows.iter().map(|(rect, n)| Found {
        kind: "text",
        rect: *rect,
        source: "comb",
        pattern: None,
        rank: 0,
        cell: boxes::holder(*rect, &sheet.cells),
        comb: Some(*n),
    }));
    found.extend(boxes::to_tick(&sheet, &mut votes, &in_a_row));
    found.extend(boxes::to_fill(&sheet, &mut votes, &in_a_row));
    found.extend(boxes::under_captions(&sheet));
    found.extend(boxes::after_colons(&sheet, &mut votes));
    found.extend(lines.to_write_on(&sheet, &mut votes, &in_a_row));
    if found.len() > MAX_CANDIDATES {
        return Vec::new();
    }
    found.retain(|f| {
        let (x, y) = ((f.rect[0] + f.rect[2]) / 2.0, (f.rect[1] + f.rect[3]) / 2.0);
        page.pictures.iter().any(|p| inside(*p, x, y))
            && !page.existing.iter().any(|e| same_place(*e, f.rect))
    });
    let words = words::on_the_ink(page.words, &sheet);
    let marks = marks_of(&words);
    let rtl_page = reads_from_right(&marks).unwrap_or(votes.arabic());
    settled(
        found,
        &marks,
        &words,
        &sheet.cells,
        rtl_page,
        true,
        |_, _, _| true,
    )
}

/// The page as it is judged: what its picture shows, and what that makes.
struct Sheet<'a> {
    seen: &'a Seen,
    width: f32,
    height: f32,
    /// What is written or printed on it, as marks nobody has read: solid
    /// pieces first, then the dots of letters.
    print: Vec<Mark>,
    solid: usize,
    cells: Vec<[f32; 4]>,
    /// Those of the cells that something is written in.
    written: HashSet<[u32; 4]>,
}

impl<'a> Sheet<'a> {
    fn new(page: &PicturePage<'a>, cells: Vec<[f32; 4]>) -> Self {
        let seen = page.seen;
        let mark = |r: &[f32; 4]| Mark::unread(*r, seen.body);
        let (solid, dots) = seen.print.split_at(seen.solid.min(seen.print.len()));
        // An alef is as straight as the side of a box, and the foot of a word
        // as a line: those that turned out to be neither are print again.
        let letters = seen
            .rules
            .iter()
            .filter(|l| !l.edge && lines::is_a_letters(l) && !closes(l, &cells))
            .map(|l| {
                let half = (l.thick / 2.0).max(0.4);
                if l.horizontal {
                    [l.from, l.at - half, l.to, l.at + half]
                } else {
                    [l.at - half, l.from, l.at + half, l.to]
                }
            })
            // The dividers of a row of letter boxes stay its own.
            .filter(|r| {
                let (x, y) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
                !seen
                    .combs
                    .iter()
                    .any(|(c, _)| inside([c[0] - 2.0, c[1], c[2] + 2.0, c[3] + 1.0], x, y))
            });
        let (slashes, solid) = solid.split_at(seen.slashes.min(solid.len()));
        // A speck that ran into the side of a cell is a clot of that side, and
        // writes nothing in it.
        let clot = |r: &&[f32; 4]| {
            let (x, y) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
            let on = |at: f32, a: f32, b: f32| (at - a).abs().min((at - b).abs()) <= 1.6;
            r[2] - r[0] <= 5.0
                && r[3] - r[1] <= 4.0
                && cells.iter().any(|c| {
                    (on(y, c[1], c[3]) && x > c[0] - 1.0 && x < c[2] + 1.0)
                        || (on(x, c[0], c[2]) && y > c[1] - 1.0 && y < c[3] + 1.0)
                })
        };
        let (clots, solid): (Vec<&[f32; 4]>, Vec<&[f32; 4]>) = solid.iter().partition(clot);
        let mut print: Vec<Mark> = solid.into_iter().map(mark).collect();
        print.extend(slashes.iter().map(|r| Mark::slash(*r, seen.body)));
        print.extend(letters.map(|r| mark(&r)));
        let solid = print.len();
        print.extend(clots.into_iter().chain(dots).map(mark));
        // Something is written in a cell when it holds letters: a cell that is
        // only filled with colour, as a bar of a chart is, holds none.
        let fills = |c: &[f32; 4], m: &Mark| {
            m.x1 - m.x0 >= 0.85 * (c[2] - c[0]) && m.bottom - m.top >= 0.8 * (c[3] - c[1])
        };
        let written = cells
            .iter()
            .filter(|c| {
                print[..solid]
                    .iter()
                    .any(|m| inside(**c, m.cx(), m.cy()) && !fills(c, m))
                    || seen.light_letters([c[0] + 2.0, c[1] + 2.0, c[2] - 2.0, c[3] - 2.0])
            })
            .map(|c| c.map(f32::to_bits))
            .collect();
        Self {
            seen,
            width: page.width,
            height: page.height,
            print,
            solid,
            cells,
            written,
        }
    }

    /// The print that is more than a dot: a speck does not fill a cell.
    fn solid(&self) -> &[Mark] {
        self.print.get(..self.solid).unwrap_or(&self.print)
    }

    fn is_written(&self, cell: [f32; 4]) -> bool {
        self.written.contains(&cell.map(f32::to_bits))
    }

    /// The label right beside a place, on one side of it.
    fn label_beside(&self, rect: [f32; 4], side: Side, others: &[[f32; 4]]) -> Option<Label> {
        let marks = beside(rect, side == Side::Right, &self.print, others);
        let first = marks.first()?;
        let from = marks.iter().map(|m| m.x0).fold(f32::MAX, f32::min);
        let to = marks.iter().map(|m| m.x1).fold(f32::MIN, f32::max);
        // Specks in the shadow at a page's edge are no label: nothing prints
        // that near it.
        if to < 18.0 || from > self.width - 18.0 {
            return None;
        }
        let tall = marks
            .iter()
            .map(|m| m.bottom - m.top)
            .fold(0.0f32, f32::max);
        // Letters, and not what is left of the line itself.
        if tall < 0.4 * self.seen.body || tall > 3.2 * self.seen.body {
            return None;
        }
        // Where its nearest letters stand.
        let near = || marks.iter().take(4);
        let foot = near().map(|m| m.bottom).fold(f32::MIN, f32::max);
        let head = near().map(|m| m.top).fold(f32::MAX, f32::min);
        let base = middle(near().map(|m| m.bottom))?;
        Some(Label {
            gap: match side {
                Side::Right => first.x0 - rect[2],
                Side::Left => rect[0] - first.x1,
            }
            .max(0.0),
            from,
            to,
            head,
            foot,
            base,
        })
    }

    /// The label on a place's row further off, with nothing in between.
    fn label_further(&self, rect: [f32; 4], side: Side, others: &[[f32; 4]]) -> Option<Label> {
        let rightwards = side == Side::Right;
        let nearer = further(rect, rightwards, self.solid(), others, &self.cells)?;
        // A column of print beside it is no label: a label is short.
        self.label_beside(nearer, side, others)
            .filter(|label| label.to - label.from <= 170.0)
    }
}

/// The middle one of some values.
fn middle(values: impl Iterator<Item = f32>) -> Option<f32> {
    let mut v: Vec<f32> = values.collect();
    v.sort_by(f32::total_cmp);
    v.get(v.len() / 2).copied()
}

/// Whether print between two heights is set at a line's own level, half over
/// it and half under: the figures of a chart's scale are.
fn at_level([head, foot]: [f32; 2], y: f32) -> bool {
    ((head + foot) / 2.0 - y).abs() <= 0.2 * (foot - head) + 0.3
}

/// Whether a line is a side of one of the cells.
fn closes(l: &Line, cells: &[[f32; 4]]) -> bool {
    cells.iter().any(|c| {
        let (sides, from, to) = if l.horizontal {
            ([c[1], c[3]], c[0], c[2])
        } else {
            ([c[0], c[2]], c[1], c[3])
        };
        sides.iter().any(|s| (s - l.at).abs() <= 2.0) && from <= l.to && to >= l.from
    })
}

/// On which side of their blanks the labels are: the right in Arabic, the
/// left in English. A tick box's words come after it, on the other side.
#[derive(Default)]
struct Votes {
    arabic: usize,
    english: usize,
}

impl Votes {
    fn label(&mut self, side: Side) {
        match side {
            Side::Right => self.arabic += 1,
            Side::Left => self.english += 1,
        }
    }

    fn arabic(&self) -> bool {
        self.arabic >= self.english
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    Left,
    Right,
}

/// A label found beside a place: how far it is, where it begins and ends,
/// and between which rows its nearest letters stand.
#[derive(Debug, Clone, Copy)]
struct Label {
    gap: f32,
    from: f32,
    to: f32,
    head: f32,
    foot: f32,
    /// Where most of those letters end: one tail can hang a good deal lower.
    base: f32,
}

impl Label {
    /// Whether it stands on a line's own level.
    fn stands_on(&self, y: f32) -> bool {
        (self.foot - y).abs() <= 6.5 || (self.base - y).abs() <= 6.5
    }
}

/// The words right under a line or a box that say what goes on it, no wider
/// than it: `Signature` centred under it, or at the start of a line with room
/// over it to sign. More print right under those words is a paragraph.
pub(super) fn captioned(rect: [f32; 4], print: &[Mark]) -> Option<[f32; 2]> {
    /// Room over a line for a name to be signed, in points.
    const TO_SIGN: f32 = 22.0;
    // Dust, and the dots of letters, are no words.
    let small = |m: &Mark| m.bottom - m.top <= 2.0 && m.x1 - m.x0 <= 2.0;
    let mut under = row_under(rect, print);
    under.retain(|m| !small(m));
    if under.is_empty() {
        return None;
    }
    let foot = under.iter().map(|m| m.bottom).fold(f32::MIN, f32::max);
    let head = under.iter().map(|m| m.top).fold(f32::MAX, f32::min);
    let from = under.iter().map(|m| m.x0).fold(f32::MAX, f32::min);
    let to = under.iter().map(|m| m.x1).fold(f32::MIN, f32::max);
    // The same row of print past the ends of the line: a paragraph that
    // happens to run under it.
    let runs_on = print.iter().filter(|m| !small(m)).any(|m| {
        m.cy() > head - 1.0
            && m.cy() < foot + 1.0
            && ((m.x1 > rect[2] + 3.0 && m.x0 < to + 2.0 * m.size && m.x0 > rect[0])
                || (m.x0 < rect[0] - 3.0 && m.x1 > from - 2.0 * m.size && m.x1 < rect[2]))
    });
    let length = rect[2] - rect[0];
    let off = ((from + to) / 2.0 - (rect[0] + rect[2]) / 2.0).abs();
    let centred = to - from <= 1.02 * length && off <= 0.2 * length + 3.0;
    let at_an_end = || {
        let over = [rect[0] + 2.0, rect[1] - TO_SIGN, rect[2] - 2.0, rect[1]];
        ((from - rect[0]).abs() <= 4.0 || (rect[2] - to).abs() <= 4.0)
            && to - from <= 0.6 * length
            && !print.iter().filter(|m| !small(m)).any(|m| {
                let (more, near) = (foot + 1.3 * m.size, m.x1 > from && m.x0 < to);
                (near && m.top > foot && m.top < more)
                    || (m.x1 > over[0] && m.x0 < over[2] && m.bottom > over[1] && m.top < over[3])
            })
    };
    (!runs_on && (centred || at_an_end())).then_some([from, to])
}

/// The row of print right under a place. Ink has no line it stands on, as
/// words have: the row is told by its letters, not by the dot of an i.
fn row_under(rect: [f32; 4], print: &[Mark]) -> Vec<&Mark> {
    let near: Vec<&Mark> = print
        .iter()
        .filter(|m| {
            (rect[3] - 1.0..=rect[3] + 14.0).contains(&m.top)
                && (rect[0] - 2.0..=rect[2] + 2.0).contains(&m.cx())
                && !m.is_blank()
        })
        .collect();
    let tall = |m: &Mark| m.bottom - m.top;
    let tallest = near.iter().map(|m| tall(m)).fold(0.0f32, f32::max);
    let first = near
        .iter()
        .filter(|m| tall(m) >= 0.6 * tallest)
        .min_by(|a, b| a.top.total_cmp(&b.top))
        .copied();
    let Some(first) = first else {
        return Vec::new();
    };
    near.into_iter()
        .filter(|m| m.bottom > first.top - 1.0 && m.top < first.bottom)
        .collect()
}

/// Whether a label ends in a colon, on the side its words do: two dots, one
/// over the other, and nothing past them. `marks` are its own.
fn ends_in_a_colon<'m>(
    marks: impl Iterator<Item = &'m Mark> + Clone,
    at_right: bool,
    body: f32,
) -> bool {
    let end = if at_right {
        marks.clone().max_by(|a, b| a.x1.total_cmp(&b.x1))
    } else {
        marks.clone().min_by(|a, b| a.x0.total_cmp(&b.x0))
    };
    let Some(end) = end else {
        return false;
    };
    let mut last = marks.filter(|m| (m.cx() - end.cx()).abs() <= 1.3);
    let (Some(a), Some(b), None) = (last.next(), last.next(), last.next()) else {
        return false;
    };
    // Two specks can lie so by chance: a dot of print is larger than a speck
    // of dust, and its fellow right under it.
    let small = 0.32 * body.max(9.0);
    let dot = |m: &Mark| {
        let (w, h) = (m.x1 - m.x0, m.bottom - m.top);
        w <= small && h <= small && w + h >= 0.145 * body
    };
    dot(a)
        && dot(b)
        && (a.cx() - b.cx()).abs() <= 0.8
        && (0.2 * body..=0.75 * body).contains(&(a.cy() - b.cy()).abs())
}
