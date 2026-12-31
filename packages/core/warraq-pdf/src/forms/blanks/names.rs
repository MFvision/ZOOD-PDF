//! What the blanks of a page's picture are called.
//!
//! `super::super::detect` finds the words that name a place on a page that
//! draws its own lines, and what is found here is typed and cleaned there. A
//! scan's form is less even, and nobody checked its places against words, so
//! more is asked of where the words stand:
//!
//! * a label at the top of its own cell comes first;
//! * in a table with headings a place is its row's and its column's: `السبت`
//!   under `الغرض` is `السبت/الغرض`;
//! * the label is on the side its script reads from. English words at the
//!   right of a box are the next box's label, and its own is looked for
//!   further off before they are taken;
//! * ticks in rows and columns take their question from their row and their
//!   answer from over their column, lines or no lines.
use std::cell::RefCell;
use std::collections::HashMap;

use warraq_text::PositionedGlyph;

use super::captioned;
use crate::forms::detect::{
    above, along, arabic, below, beside, cell_above, either_side, further, further_within,
    has_letters, inside, neighbour, text_of, within, word_count, Found, Mark, Origin, Proposal,
};

/// Cells looked at along a row or up a column at most.
const MAX_CELLS_ALONG: usize = 80;
/// Rows of ticks that are looked at for headings at most.
const MAX_TICKS: usize = 600;

/// The words of a page, and the places that are to be named.
pub(in crate::forms) struct Page<'a> {
    pub marks: &'a [Mark],
    pub glyphs: &'a [PositionedGlyph],
    pub regions: &'a [[f32; 4]],
    pub cells: &'a [[f32; 4]],
    /// The words of the cells that were asked for: every blank of a table
    /// looks along its row and up its column.
    read: RefCell<HashMap<[u32; 4], Option<String>>>,
}

/// The words a place is named after.
#[derive(Debug, Default)]
pub(in crate::forms) struct Called {
    /// As found, and whether the words nearest the place are its last.
    pub label: String,
    pub nearest_at_end: bool,
    pub origin: Origin,
    /// Which row under its column's heading it is, when that names it.
    pub row: Option<usize>,
    /// The name, where it is made of two labels.
    pub name: Option<String>,
}

impl Called {
    fn after(label: String, nearest_at_end: bool, origin: Origin) -> Called {
        Called {
            label,
            nearest_at_end,
            origin,
            ..Called::default()
        }
    }
}

/// A row's words and a column's heading, as one name and as its label.
fn of_both(row: &str, heading: &str) -> (String, String) {
    let (row, heading) = (plain(row), plain(heading));
    (format!("{row}/{heading}"), format!("{row}: {heading}"))
}

/// A label without its colon and without its number in the form.
fn plain(label: &str) -> String {
    let drawn = |c: char| c.is_whitespace() || matches!(c, ':' | '：' | '*' | '•' | '-' | '،');
    let label = unnumbered(label.trim_matches(drawn));
    let words: Vec<&str> = label.split_whitespace().take(7).collect();
    words.join(" ").chars().take(60).collect()
}

/// `3 Name of the boat`, `(b) Born` and `4- العنوان` without what counts them.
pub(in crate::forms) fn unnumbered(label: &str) -> &str {
    let mut rest = label.trim_start();
    let open = |c: char| matches!(c, '(' | '[' | ')' | '.' | '-' | '/');
    let mut counted = rest.trim_start_matches(|c: char| open(c) || c.is_whitespace());
    let digits = counted.chars().take_while(|c| c.is_numeric()).count();
    if (1..=3).contains(&digits) {
        counted = counted.trim_start_matches(char::is_numeric);
    } else if counted.len() < rest.len() {
        // One letter in brackets.
        let mut letters = counted.chars();
        letters.next();
        let after = letters.as_str().trim_start();
        if !after.starts_with([')', ']']) {
            return rest;
        }
        counted = after;
    } else {
        return rest;
    }
    let after = counted.trim_start_matches(|c: char| open(c) || c.is_whitespace());
    // Only what stands apart from the words counts them: not `2nd name`.
    if after.len() < counted.len() && has_letters(after) {
        rest = after;
    }
    rest
}

impl<'a> Page<'a> {
    pub fn new(
        marks: &'a [Mark],
        glyphs: &'a [PositionedGlyph],
        regions: &'a [[f32; 4]],
        cells: &'a [[f32; 4]],
    ) -> Self {
        Self {
            marks,
            glyphs,
            regions,
            cells,
            read: RefCell::default(),
        }
    }

    fn text(&self, marks: &[&Mark]) -> Option<String> {
        Some(text_of(self.glyphs, marks)).filter(|t| has_letters(t))
    }

    fn words_in(&self, cell: [f32; 4]) -> Option<String> {
        let mut read = self.read.borrow_mut();
        read.entry(cell.map(f32::to_bits))
            .or_insert_with(|| self.text(&within(cell, self.marks)))
            .clone()
    }

    /// The words of the nearest cell on one side of a cell that has some.
    fn row_words(&self, cell: [f32; 4], right: bool) -> String {
        let mut at = cell;
        for _ in 0..MAX_CELLS_ALONG {
            let Some(next) = neighbour(at, self.cells, right) else {
                break;
            };
            if let Some(words) = self.words_in(next) {
                return words;
            }
            at = next;
        }
        String::new()
    }

    /// The words over a cell in its column, and how many cells under them it
    /// is. The cells of a dark heading often have no lines a scan shows: then
    /// they are the words right over the column's first cell.
    fn heading(&self, cell: [f32; 4]) -> Option<(String, usize)> {
        let mut at = cell;
        for n in 1..=MAX_CELLS_ALONG {
            let Some(up) = cell_above(at, self.cells) else {
                return self.over_columns(at).map(|words| (words, n));
            };
            if let Some(words) = self.words_in(up) {
                return Some((words, n));
            }
            at = up;
        }
        None
    }

    /// The words over a cell of a table's first row, when most of the row has
    /// such words, each over its own column: a title runs on over several.
    fn over_columns(&self, cell: [f32; 4]) -> Option<String> {
        let row = self.row_of(cell);
        if row.len() < 3 {
            return None;
        }
        let heads: Vec<Vec<&Mark>> = row
            .iter()
            .map(|c| {
                let mut head = above(*c, self.marks, 40.0);
                head.retain(|m| !m.is_blank());
                head.sort_by(|a, b| a.x0.total_cmp(&b.x0));
                head
            })
            .collect();
        let apart = |p: &[Vec<&Mark>]| match (p[0].last(), p[1].first()) {
            (Some(a), Some(b)) => b.x0 - a.x1 >= 0.8 * a.size.min(b.size),
            _ => true,
        };
        let some = heads.iter().filter(|h| !h.is_empty()).count();
        if some * 5 < row.len() * 3 || !heads.windows(2).all(apart) {
            return None;
        }
        let own = row.iter().position(|c| *c == cell)?;
        self.text(heads.get(own)?)
    }

    /// The cells of a cell's row, itself too, from the left.
    fn row_of(&self, cell: [f32; 4]) -> Vec<[f32; 4]> {
        let mut row: Vec<[f32; 4]> = self
            .cells
            .iter()
            .copied()
            .filter(|c| (c[1] - cell[1]).abs() <= 2.5 && (c[3] - cell[3]).abs() <= 2.5)
            .collect();
        row.sort_by(|a, b| a[0].total_cmp(&b[0]));
        row
    }

    /// Whether a cell is one of a table with headings: three or more in its
    /// row, the written ones at its ends. Where labels and blanks take turns
    /// what stands over a blank is another answer.
    fn headed(&self, cell: [f32; 4]) -> bool {
        let row = self.row_of(cell);
        let written: Vec<bool> = row.iter().map(|c| self.words_in(*c).is_some()).collect();
        let first = written.iter().position(|w| !w).unwrap_or(0);
        let last = written.iter().rposition(|w| !w).unwrap_or(0);
        row.len() >= 3 && !written.iter().take(last).skip(first).any(|w| *w)
    }

    fn in_a_table(&self, cell: [f32; 4]) -> Option<Called> {
        let row = either_side(self.row_words(cell, true), self.row_words(cell, false));
        match (row, self.heading(cell)) {
            (Some((row, _)), Some((heading, _))) if self.headed(cell) => {
                let (name, label) = of_both(&row, &heading);
                Some(Called {
                    name: Some(name),
                    ..Called::after(label, false, Origin::Table)
                })
            }
            (Some((label, at_end)), _) => Some(Called::after(label, at_end, Origin::Table)),
            (None, Some((heading, n))) => Some(Called {
                row: Some(n),
                ..Called::after(heading, false, Origin::Table)
            }),
            (None, None) => None,
        }
    }

    fn near(&self, rect: [f32; 4], right: bool) -> String {
        text_of(self.glyphs, &beside(rect, right, self.marks, self.regions))
    }

    /// The words on a place's row further off, when they are a label's few.
    fn far(&self, rect: [f32; 4], right: bool) -> String {
        further(rect, right, self.marks, self.regions, self.cells)
            .map(|nearer| self.near(nearer, right))
            .filter(|t| word_count(t) <= 7)
            .unwrap_or_default()
    }

    /// The question a row of ticks answers: as long as it is, and as far off
    /// as the page is wide.
    fn question(&self, rect: [f32; 4], right: bool) -> String {
        const WIDTH: f32 = 600.0;
        further_within(WIDTH, rect, right, self.marks, self.regions, self.cells)
            .map(|nearer| self.near(nearer, right))
            .unwrap_or_default()
    }

    fn over(&self, rect: [f32; 4], reach: f32) -> Option<String> {
        self.text(&along(above(rect, self.marks, reach), self.marks))
    }

    fn under(&self, rect: [f32; 4]) -> Option<String> {
        // The line one writes on, and not the room over it.
        captioned([rect[0], rect[3] - 1.0, rect[2], rect[3]], self.marks)?;
        self.text(&below(rect, self.marks, 14.0))
    }
}

/// Whether one of two labels is on the side its script reads from.
fn reads_towards(right: &str, left: &str) -> bool {
    arabic(right) || (!left.is_empty() && !arabic(left))
}

/// The words a place to write in is named after.
pub(in crate::forms) fn called(f: &Found, page: &Page) -> Called {
    if let Some(cell) = f.cell {
        // The room under a label that stands in the same cell, or beside it.
        let r = f.rect;
        let own = if r[1] > cell[1] + 3.0 {
            Some(([cell[0], cell[1], cell[2], r[1] + 1.0], false))
        } else if r[0] > cell[0] + 8.0 {
            Some(([cell[0], cell[1], r[0], cell[3]], true))
        } else if r[2] < cell[2] - 8.0 {
            Some(([r[2], cell[1], cell[2], cell[3]], true))
        } else {
            None
        };
        if let Some((own, at_end)) = own {
            if let Some(label) = page.words_in(own) {
                return Called::after(label, at_end, Origin::Table);
            }
        }
        if let Some(called) = page.in_a_table(cell) {
            return called;
        }
    }
    let (right, left) = (page.near(f.rect, true), page.near(f.rect, false));
    let own_side = reads_towards(&right, &left);
    let close = either_side(right, left);
    let beside = |(label, at_end)| Called::after(label, at_end, Origin::Beside);
    if own_side {
        return close.map(beside).unwrap_or_default();
    }
    // A scan's form says where its labels are by how close they stand: a
    // caption centred under a line, words right over a box, words further
    // along the row.
    let to_write_on = matches!(f.source, "line" | "dots");
    if to_write_on && close.is_none() {
        if let Some(label) = page.under(f.rect) {
            return Called::after(label, false, Origin::Below);
        }
    }
    if !to_write_on {
        if let Some(label) = page.over(f.rect, 12.0) {
            return Called::after(label, false, Origin::Above);
        }
    }
    let (right, left) = (page.far(f.rect, true), page.far(f.rect, false));
    if close.is_none() || reads_towards(&right, &left) {
        if let Some(label) = either_side(right, left) {
            return beside(label);
        }
    }
    if let Some(close) = close {
        return beside(close);
    }
    if let Some(label) = page.over(f.rect, 36.0) {
        return Called::after(label, false, Origin::Above);
    }
    match page.under(f.rect) {
        Some(label) => Called::after(label, false, Origin::Below),
        None => Called::default(),
    }
}

/// Names the ticks that stand in rows and columns with no words between them
/// and no lines round them: `The quay was clean`, under `Always`, `Often`.
pub(in crate::forms) fn in_columns(proposals: &mut [Proposal], page: &Page) {
    let middle = |r: [f32; 4]| ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
    let mut left: Vec<(usize, [f32; 4])> = proposals
        .iter()
        .enumerate()
        .filter(|(_, p)| p.kind == "checkbox" && p.name.is_empty())
        .map(|(i, p)| (i, p.rect))
        .take(MAX_TICKS)
        .collect();
    let mut rows: Vec<Vec<(usize, [f32; 4])>> = Vec::new();
    while let Some(first) = left.first().copied() {
        let y = middle(first.1).1;
        let (mut row, others): (Vec<_>, Vec<_>) = left
            .into_iter()
            .partition(|(_, r)| (middle(*r).1 - y).abs() <= 4.0);
        left = others;
        row.sort_by(|a, b| a.1[0].total_cmp(&b.1[0]));
        let bare = row.windows(2).all(|p| {
            let (a, b) = (p[0].1, p[1].1);
            let between = [a[2], a[1].min(b[1]) - 2.0, b[0], a[3].max(b[3]) + 2.0];
            !self::within(between, page.marks)
                .iter()
                .any(|m| m.x1 - m.x0 > 0.5 && !m.is_blank())
        });
        if row.len() >= 2 && bare {
            rows.push(row);
        }
    }
    let all: Vec<[f32; 4]> = rows.iter().flatten().map(|(_, r)| *r).collect();
    for row in &rows {
        let pitch = row
            .windows(2)
            .map(|p| middle(p[1].1).0 - middle(p[0].1).0)
            .fold(f32::MAX, f32::min);
        // Up its column to the top one, and the words over that.
        let heading = |rect: [f32; 4]| {
            let mut top = rect;
            for _ in 0..MAX_CELLS_ALONG {
                let next = all
                    .iter()
                    .filter(|o| {
                        o[3] <= top[1]
                            && top[1] - o[3] <= 60.0
                            && (middle(**o).0 - middle(top).0).abs() <= 0.2 * pitch
                    })
                    .max_by(|a, b| a[3].total_cmp(&b[3]));
                match next {
                    Some(o) => top = *o,
                    None => break,
                }
            }
            let (x, half) = (middle(top).0, 0.5 * pitch - 2.0);
            page.text(&above(
                [x - half, top[1], x + half, top[3]],
                page.marks,
                36.0,
            ))
        };
        let headings: Vec<Option<String>> = row.iter().map(|(_, r)| heading(*r)).collect();
        if headings.iter().flatten().count() * 2 < row.len() {
            continue;
        }
        let end = |right: bool| {
            let rect = if right { row.last() } else { row.first() };
            let Some((_, rect)) = rect else {
                return String::new();
            };
            let near = page.near(*rect, right);
            if near.is_empty() {
                page.question(*rect, right)
            } else {
                near
            }
        };
        let question = either_side(end(true), end(false)).map(|(q, _)| q);
        for ((i, _), heading) in row.iter().zip(headings) {
            let (name, label) = match (&question, heading) {
                (Some(q), Some(h)) => of_both(q, &h),
                (Some(q), None) => (plain(q), plain(q)),
                (None, Some(h)) => (plain(&h), plain(&h)),
                (None, None) => continue,
            };
            if let Some(p) = proposals.get_mut(*i) {
                p.rtl = arabic(&name);
                p.name = name;
                p.tooltip = label;
            }
        }
    }
}

/// One answer in several boxes, `[   ] - [   ] - [    ]`: the label is beside
/// or over the first, and names them all.
pub(in crate::forms) fn in_parts(proposals: &mut [Proposal], page: &Page) {
    let parts: Vec<usize> = proposals
        .iter()
        .enumerate()
        .filter(|(_, p)| matches!(p.source, "comb" | "cell") && p.kind != "checkbox")
        .map(|(i, _)| i)
        .take(MAX_TICKS)
        .collect();
    // Side by side, a dash or a slash apart at most.
    let next = |a: [f32; 4], b: [f32; 4]| {
        let gap = b[0] - a[2];
        (a[1] - b[1]).abs() <= 3.0
            && (a[3] - b[3]).abs() <= 3.0
            && (2.0..=20.0).contains(&gap)
            && page
                .text(&within([a[2], a[1], b[0], a[3]], page.marks))
                .is_none()
            && !page
                .cells
                .iter()
                .any(|c| inside(*c, (a[2] + b[0]) / 2.0, (a[1] + a[3]) / 2.0))
    };
    // Each part passes the name on, from the side it was read from.
    for _ in 0..parts.len().min(6) {
        let mut given: Vec<(usize, Proposal)> = Vec::new();
        for &i in &parts {
            let Some(p) = proposals.get(i).filter(|p| p.name.is_empty()) else {
                continue;
            };
            let from = parts
                .iter()
                .filter_map(|&j| proposals.get(j))
                .find(|o| !o.name.is_empty() && (next(o.rect, p.rect) || next(p.rect, o.rect)));
            if let Some(from) = from {
                given.push((
                    i,
                    Proposal {
                        name: from.name.clone(),
                        tooltip: from.tooltip.clone(),
                        rtl: from.rtl,
                        ..p.clone()
                    },
                ));
            }
        }
        if given.is_empty() {
            break;
        }
        for (i, p) in given {
            if let Some(old) = proposals.get_mut(i) {
                *old = p;
            }
        }
    }
}
