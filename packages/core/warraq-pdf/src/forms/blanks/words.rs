//! The words of a reading, set on the ink they were read from.
//!
//! A reader hands over a box for each word, and each box has its own top and
//! bottom: "now" is half as high as "highly", some readers give every word
//! its whole line's height, and `Name:________` comes as one word as long as
//! its line. `super::detect` looks for labels on one row and at one distance,
//! as on a page that is typed. So each word is brought to its own ink, and
//! the words of a row are given one baseline and one size. A word with no ink
//! under it was a line or a box to tick, read as letters: it names nothing.
use warraq_text::{base_direction, Direction, PositionedGlyph};

use super::Sheet;
use crate::forms::detect::Mark;

/// Rows still open to the next word at most.
const MAX_OPEN: usize = 400;
/// Pieces of print compared with words at most, on the whole page: past it
/// the words stay where the reader put them.
const MAX_VISITS: usize = 3_000_000;
/// The height of the rows print is looked up in, in points.
const ROW: f32 = 8.0;
/// The tallest word, in points: larger is a poster's.
const TALLEST: f32 = 72.0;

/// A word: its letters among the glyphs, or a text of its own, and its box.
struct Word {
    letters: Vec<PositionedGlyph>,
    rect: [f32; 4],
    /// Whether it is one glyph that a reader gave as a word.
    whole: bool,
}

/// `words` with each row on one baseline, a space between two words.
pub(super) fn on_the_ink(words: &[PositionedGlyph], sheet: &Sheet) -> Vec<PositionedGlyph> {
    let mut ink = Ink::new(sheet);
    let mut found: Vec<Word> = Vec::new();
    for w in gathered(words) {
        ink.settle(w, &mut found);
    }
    found.sort_by(|a, b| a.rect[0].total_cmp(&b.rect[0]));

    // From the left, each word goes on from the row it stands on.
    let mut rows: Vec<Vec<usize>> = Vec::new();
    let mut open: Vec<usize> = Vec::new();
    for (i, w) in found.iter().enumerate() {
        let last = |row: usize| rows[row].last().map(|&k| &found[k]);
        let reach = |a: &Word| 2.5 * (a.rect[3] - a.rect[1]).max(0.8 * sheet.seen.body);
        open.retain(|&row| last(row).is_some_and(|a| w.rect[0] - a.rect[2] <= reach(a)));
        let on = open
            .iter()
            .rev()
            .take(MAX_OPEN)
            .copied()
            .filter(|&row| {
                last(row).is_some_and(|a| {
                    let shared = a.rect[3].min(w.rect[3]) - a.rect[1].max(w.rect[1]);
                    let least = (a.rect[3] - a.rect[1]).min(w.rect[3] - w.rect[1]);
                    shared >= 0.5 * least && w.rect[0] >= a.rect[0] - 1.0
                })
            })
            .min_by(|&a, &b| {
                let gap = |row| last(row).map_or(f32::MAX, |a| (w.rect[0] - a.rect[2]).abs());
                gap(a).total_cmp(&gap(b))
            });
        match on {
            Some(row) => rows[row].push(i),
            None => {
                open.push(rows.len());
                rows.push(vec![i]);
            }
        }
    }

    let mut out = Vec::with_capacity(words.len() + found.len());
    for row in rows {
        let share = |side: usize, share: f32| {
            let mut v: Vec<f32> = row.iter().map(|&i| found[i].rect[side]).collect();
            v.sort_by(f32::total_cmp);
            v.get(((v.len() - 1) as f32 * share).round() as usize)
                .copied()
        };
        let (Some(top), Some(bottom)) = (share(1, 0.1), share(3, 0.9)) else {
            continue;
        };
        // As `marks_of` turns a baseline and a size back into a box.
        let size = ((bottom - top) / 1.02).max(0.75 * sheet.seen.body);
        let y = bottom - 0.22 * size;
        for (k, &i) in row.iter().enumerate() {
            let w = &found[i];
            out.extend(w.letters.iter().map(|g| PositionedGlyph {
                y,
                size,
                angle: 0.0,
                ..g.clone()
            }));
            let Some(next) = row.get(k + 1).and_then(|&n| found.get(n)) else {
                continue;
            };
            let gap = next.rect[0] - w.rect[2];
            if w.whole || next.whole || gap > 0.15 * size {
                out.push(PositionedGlyph {
                    x: w.rect[2],
                    y,
                    angle: 0.0,
                    size,
                    advance: gap.max(0.1),
                    text: Some(" ".into()),
                    gid: 0,
                    font: 0,
                });
            }
        }
    }
    out
}

/// Where a glyph's box is, as Scan & OCR sets a word's text in it
/// (`crate::ocr`): the baseline a little under a quarter of it up.
fn box_of(g: &PositionedGlyph) -> [f32; 4] {
    let h = g.size / 0.9;
    let bottom = g.y + 0.22 * h;
    [g.x, bottom - h, g.x + g.advance.max(0.1), bottom]
}

/// The glyphs as words: a text of several letters is one already, letters go
/// together while they stand close.
fn gathered(glyphs: &[PositionedGlyph]) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::new();
    let mut last: Option<&PositionedGlyph> = None;
    for g in glyphs {
        let text = g.text.as_deref().unwrap_or("");
        let good = g.angle.abs() < 0.05
            && (1.0..=TALLEST).contains(&g.size)
            && [g.x, g.y, g.advance].iter().all(|v| v.is_finite());
        if text.trim().is_empty() || !good {
            last = None;
            continue;
        }
        let rect = box_of(g);
        let whole = text.trim().chars().take(3).count() > 2;
        let close = last.is_some_and(|l| {
            let gap = (g.x - (l.x + l.advance)).min((l.x - (g.x + g.advance)).abs());
            (g.y - l.y).abs() <= 0.3 * g.size && gap.abs() <= 0.3 * g.size
        });
        match out.last_mut() {
            Some(w) if close && !whole && !w.whole => {
                w.letters.push(g.clone());
                w.rect = [
                    w.rect[0].min(rect[0]),
                    w.rect[1].min(rect[1]),
                    w.rect[2].max(rect[2]),
                    w.rect[3].max(rect[3]),
                ];
            }
            _ => out.push(Word {
                letters: vec![g.clone()],
                rect,
                whole,
            }),
        }
        last = Some(g);
    }
    out
}

/// The page's print, looked up by place.
struct Ink<'a> {
    print: &'a [Mark],
    /// By row, from the left.
    rows: Vec<Vec<u32>>,
    visits: usize,
}

impl<'a> Ink<'a> {
    fn new(sheet: &'a Sheet) -> Self {
        let mut rows: Vec<Vec<u32>> = vec![Vec::new(); (sheet.height / ROW) as usize + 2];
        for (i, m) in sheet.print.iter().enumerate() {
            if let Some(row) = rows.get_mut((m.cy() / ROW).max(0.0) as usize) {
                row.push(i as u32);
            }
        }
        let cx = |i: &u32| sheet.print.get(*i as usize).map_or(0.0, Mark::cx);
        for row in &mut rows {
            row.sort_by(|a, b| cx(a).total_cmp(&cx(b)));
        }
        Self {
            print: &sheet.print,
            rows,
            visits: 0,
        }
    }

    /// The pieces of print whose middles are in `r`, from the left.
    fn inside(&mut self, r: [f32; 4]) -> Vec<&'a Mark> {
        let print = self.print;
        let mark = |i: &u32| print.get(*i as usize);
        let first = (r[1] / ROW).max(0.0) as usize;
        let last = (r[3] / ROW).max(0.0) as usize;
        let mut out: Vec<&Mark> = Vec::new();
        for row in self
            .rows
            .iter()
            .skip(first)
            .take(last.saturating_sub(first) + 1)
        {
            let start = row.partition_point(|i| mark(i).is_some_and(|m| m.cx() < r[0]));
            for m in row.iter().skip(start).filter_map(mark) {
                self.visits += 1;
                if m.cx() > r[2] {
                    break;
                }
                if m.cy() >= r[1] && m.cy() <= r[3] {
                    out.push(m);
                }
            }
        }
        out.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        out
    }

    /// Puts a word on its ink, or on the pieces of it a line of words covers.
    fn settle(&mut self, w: Word, out: &mut Vec<Word>) {
        if self.visits > MAX_VISITS {
            out.push(w);
            return;
        }
        let [x0, top, x1, bottom] = w.rect;
        let marks = self.inside([x0 - 1.0, top, x1 + 1.0, bottom]);
        if marks
            .iter()
            .all(|m| m.x1 - m.x0 < 2.4 && m.bottom - m.top < 2.4)
        {
            // White letters on a dark bar are its holes, not ink.
            let (cx, cy) = ((x0 + x1) / 2.0, (top + bottom) / 2.0);
            let on_dark = self.print.iter().any(|m| {
                m.x0 <= cx
                    && m.x1 >= cx
                    && m.top <= cy
                    && m.bottom >= cy
                    && m.x1 - m.x0 >= 0.8 * (x1 - x0)
                    && m.bottom - m.top >= 0.8 * (bottom - top)
            });
            self.visits += self.print.len() / 8;
            if on_dark {
                out.push(w);
            }
            return;
        }
        let of = |marks: &[&Mark]| {
            marks.iter().fold(
                [f32::MAX, f32::MAX, f32::MIN, f32::MIN],
                |[a, b, c, d], m| [a.min(m.x0), b.min(m.top), c.max(m.x1), d.max(m.bottom)],
            )
        };
        let mut rect = of(&marks);
        rect[1] = rect[1].max(top - 2.0);
        rect[3] = rect[3].min(bottom + 2.0);
        if !w.whole {
            // Its letters keep their places along the row.
            out.push(Word {
                rect: [x0, rect[1], x1, rect[3]],
                ..w
            });
            return;
        }
        let Some(glyph) = w.letters.into_iter().next() else {
            return;
        };
        let text = glyph.text.clone().unwrap_or_default();
        let parts: Vec<&str> = text.split_whitespace().filter_map(unlined).collect();
        for (part, from, to) in placed(&parts, &marks, rect) {
            out.push(Word {
                rect: [from, rect[1], to, rect[3]],
                letters: vec![PositionedGlyph {
                    x: from,
                    advance: (to - from).max(0.1),
                    text: Some(part.to_string()),
                    ..glyph.clone()
                }],
                whole: true,
            });
        }
    }
}

/// A word without the line or the dots a reader took for its letters.
fn unlined(word: &str) -> Option<&str> {
    let drawn = |c: char| matches!(c, '_' | '.' | '…' | '-' | '–' | '—' | 'ـ' | '=' | '~');
    let mut word = word;
    let start = word.chars().take_while(|c| drawn(*c)).count();
    if start >= 2 || start == word.chars().count() {
        word = word.trim_start_matches(drawn);
    }
    let end = word.chars().rev().take_while(|c| drawn(*c)).count();
    if end >= 2 {
        word = word.trim_end_matches(drawn);
    }
    (!word.is_empty()).then_some(word)
}

/// The words of one box, each over its own share of the ink in it: a reader
/// can hand a whole line over as one. As many gaps as words tell them apart;
/// else each takes as much ink as it has letters.
fn placed<'t>(parts: &[&'t str], marks: &[&Mark], rect: [f32; 4]) -> Vec<(&'t str, f32, f32)> {
    match parts {
        [] => return Vec::new(),
        [one] => return vec![(one, rect[0], rect[2])],
        _ => {}
    }
    let wide = (0.16 * (rect[3] - rect[1])).max(1.0);
    let mut pieces: Vec<(f32, f32)> = Vec::new();
    for m in marks {
        match pieces.last_mut() {
            Some(last) if m.x0 - last.1 <= wide => last.1 = last.1.max(m.x1),
            _ => pieces.push((m.x0, m.x1)),
        }
    }
    let rtl = base_direction(&parts.join(" ")) == Direction::Rtl;
    if pieces.len() == parts.len() {
        if rtl {
            pieces.reverse();
        }
        return parts
            .iter()
            .zip(pieces)
            .map(|(part, (from, to))| (*part, from, to))
            .collect();
    }
    // Along the ink alone, the gaps left out.
    let length: f32 = pieces.iter().map(|(a, b)| b - a).sum();
    let place = |along: f32, end: bool| {
        let mut left = along.clamp(0.0, length);
        for (i, (a, b)) in pieces.iter().enumerate() {
            let last = i + 1 == pieces.len();
            if left < b - a || (end && left <= b - a) || last {
                return a + left.min(b - a);
            }
            left -= b - a;
        }
        rect[2]
    };
    let letters: Vec<f32> = parts.iter().map(|p| p.chars().count() as f32).collect();
    let all: f32 = letters.iter().sum::<f32>().max(1.0);
    let mut before = 0.0;
    parts
        .iter()
        .zip(letters)
        .map(|(part, n)| {
            let (a, b) = (before / all * length, (before + n) / all * length);
            before += n;
            let (from, to) = if rtl {
                (place(length - b, false), place(length - a, true))
            } else {
                (place(a, false), place(b, true))
            };
            (*part, from, to.max(from))
        })
        .collect()
}
