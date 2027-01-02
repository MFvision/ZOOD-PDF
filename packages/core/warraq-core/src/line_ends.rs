//! Whose the end of a line is.
//!
//! The lines of a paragraph end where the room did: with other words in it
//! they end elsewhere. The lines of an address or of a letter's head end where
//! their writer ended them, and each row of a table's column is a text of its
//! own. On a page all of these are lines close under one another. Taken for
//! one paragraph, they ran into each other as soon as one letter was
//! corrected: "Gate 4" and "Riyadh" on one line, and a column's numbers slid
//! up into each other's rows.
//!
//! The file does not say which is which, the page shows it. A line that stops
//! though the next word had room after it was ended there; one that reaches
//! as far as anything could was not. Between the two is a line as long as the
//! longest of its text with free paper beside it — two lines of an address, or
//! of a narrow paragraph — and there the words are asked: how long the lines
//! are, how the next one begins, and what the others of the text do.
use std::cell::Cell;
use std::collections::BTreeSet;
use std::rc::Rc;

use warraq_text::{
    list_marker, whole_paragraph, Alignment, Direction, Marker, Paragraph, TextLine,
};

use crate::line_looks::{LineRun, PageLooks};

/// What is between a line of a text and the next one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum End {
    /// The line ran out of room.
    Full,
    /// Its writer ended it there.
    Ended,
    /// What follows is a text of its own.
    Apart,
}

/// How much further apart than a text's lines two of its lines are when
/// something ends between them; and that in their size, at least.
const FURTHER: (f32, f32) = (1.25, 0.2);
/// Lines of one text whose writer ended them stand no further apart than this
/// many times their size.
const LOOSE: f32 = 2.2;
/// A space between two words, and what a measure may be off, in their size.
const SPACE: f32 = 0.25;
/// More room than this beyond what the next word takes, in their size, was
/// left free by a writer, not by what sets the lines: that may leave a short
/// word for the next line to make the edge smoother.
const SURE: f32 = 1.5;
/// How much less room than a next word takes may have been left for it and
/// still be enough, in the size of the letters: its space is measured wide.
const NEARLY: f32 = 0.1;
/// The space of a face whose letters are all as wide as each other; and what
/// the letters of a line take each, more than most faces need.
const WIDEST_SPACE: f32 = 0.6;
const WIDEST_LETTER: f32 = 0.8;
const SLACK: f32 = 0.12;
/// How much wider one space of a text is than another where its lines were
/// filled, at least, in their size: less is how a page's numbers are rounded.
const FILLED: f32 = 0.03;
/// Things beside a line that are told apart, at most, and how many of one kind
/// are looked through for them, over a whole page: a hostile page may set all
/// it has on one line.
const MAX_BESIDE: usize = 400;
const MAX_LOOKED: usize = 100_000_000;
/// Distances between the lines of a text that are tried for its usual one: a
/// page of so many lines says no more than its first ones do.
const MAX_PITCHES: usize = 2_000;
/// Cells of a table one line runs through, at most.
const MAX_CELLS: usize = 32;
/// Lines one after another that all end where the room does, for a text to
/// show where that is; how far in from its column's edge an item begins, in
/// its size; and the columns kept of a page, at most.
const RUNNING: usize = 4;
const INDENT: f32 = 6.0;
const MAX_COLUMNS: usize = 200;
/// The smallest and the largest bullet that is a shape, and how far before its
/// item's words it stands at most, in their size.
const BULLET: (f32, f32) = (0.1, 1.2);
const BEFORE: f32 = 2.5;
/// Shapes whose middles are this close to one another are pieces of one thing,
/// such as an icon and the tile it is on: the lines of a text are further
/// apart, and so are the bullets of its items. And how large that thing is at
/// most; the dots of a frame go on past it.
const PIECES: f32 = 0.6;
const WHOLE: f32 = 2.0;
/// How much the bullets of a list differ at most, each item of which may have
/// an icon of its own: how far before the words and how high over their line
/// they stand, in the size of the line, and how many times as large as another
/// one of them is. Two that are the same are as large as each other, nearly.
const ALIKE: (f32, f32, f32) = (0.3, 0.12, 1.6);
const SAME: f32 = 1.05;
/// What stands beside two rows of a table is no further from their height than
/// this, and as far from the one as from the other but for so much, in the size
/// of their letters.
const LEVEL: (f32, f32) = (0.3, 0.06);
/// Letters of a line as long as a paragraph's, and as short as a name's.
const LONG: usize = 40;
const SHORT: usize = 24;
/// Weights from here on are bold.
const BOLD: u16 = 600;

/// Left, top, right and bottom, in points.
pub(crate) type Bounds = [f32; 4];

/// Boxes of a page from the top down, for those level with a line to be found
/// without looking at all of them.
pub(crate) struct Shelf<T> {
    boxes: Vec<(Bounds, T)>,
    tallest: f32,
    /// How many have been looked at.
    looked: Cell<usize>,
}

impl<T> Default for Shelf<T> {
    fn default() -> Self {
        Shelf::new([])
    }
}

/// Counts what is about to be looked at: whether that is still within what a
/// page may ask for.
fn may_look(looked: &Cell<usize>, at: usize) -> bool {
    looked.set(looked.get().saturating_add(at));
    looked.get() <= MAX_LOOKED
}

impl<T> Shelf<T> {
    pub fn new(boxes: impl IntoIterator<Item = (Bounds, T)>) -> Shelf<T> {
        let mut boxes: Vec<(Bounds, T)> = (boxes.into_iter())
            .filter(|(b, _)| b.iter().all(|at| at.is_finite()))
            .collect();
        boxes.sort_by(|(a, _), (b, _)| a[1].total_cmp(&b[1]));
        let tall = boxes.iter().map(|(b, _)| b[3] - b[1]);
        Shelf {
            tallest: tall.fold(0.0, f32::max),
            boxes,
            looked: Cell::new(0),
        }
    }

    /// Those that reach into a stretch down the page, each with its number.
    fn between(&self, top: f32, foot: f32) -> impl Iterator<Item = (usize, &(Bounds, T))> {
        let above = |(b, _): &(Bounds, T)| b[1] + self.tallest < top;
        let first = self.boxes.partition_point(above);
        let near = self.boxes[first..].partition_point(|(b, _)| b[1] <= foot);
        let near = if may_look(&self.looked, near) {
            near
        } else {
            0
        };
        (self.boxes[first..first + near].iter().enumerate())
            .map(move |(k, own)| (first + k, own))
            .filter(move |(_, (b, _))| b[3] >= top)
            .take(MAX_BESIDE)
    }

    /// Those the middle of a line runs through.
    pub fn beside(&self, line: &TextLine) -> impl Iterator<Item = (usize, &(Bounds, T))> {
        let middle = line.y + line.height / 2.0;
        self.between(middle, middle)
    }
}

/// Where the tables of a page have their text.
#[derive(Default)]
pub(crate) struct Cells {
    /// Where that of each cell is, and the row of a table the cell is in. A
    /// row that only goes on with the one over it, in a table with no lines
    /// of its own, has that one's.
    pub of_rows: Shelf<(usize, usize)>,
    /// The tables whose rows are drawn apart, by rules or by shades.
    pub drawn: BTreeSet<usize>,
    /// Likewise for all that lines up as a table's cells do.
    pub lined_up: Shelf<()>,
}

impl Cells {
    /// The cells of tables a line has text in, by their numbers.
    pub fn of(&self, line: &TextLine) -> impl Iterator<Item = usize> + '_ {
        let (x0, x1) = (line.x + 0.5, line.x + line.width - 0.5);
        let within = move |(_, (cell, _)): &(usize, &(Bounds, _))| cell[0] < x1 && cell[2] > x0;
        self.of_rows.beside(line).filter(within).map(|(k, _)| k)
    }

    /// The rows these cells are in: a line that runs through more than a few
    /// cells is one row's.
    fn rows_of(&self, line: &TextLine) -> Vec<(usize, usize)> {
        let rows = self.of(line).map(|k| self.of_rows.boxes[k].1);
        rows.take(MAX_CELLS).collect()
    }
}

/// A shape or a picture close before the words of a line.
#[derive(Clone, Copy)]
struct Mark {
    at: Bounds,
    /// From its far side to the words.
    off: f32,
    /// In the size of the line: from its near side to the words, how high its
    /// middle is over the line the letters stand on, and how large it is.
    gap: f32,
    over: f32,
    large: f32,
}

impl Mark {
    fn is_like(&self, other: &Mark) -> bool {
        (self.gap - other.gap).abs() <= ALIKE.0
            && (self.over - other.over).abs() <= ALIKE.1
            && self.large.max(other.large) <= ALIKE.2 * self.large.min(other.large)
    }

    /// Whether something stands over or under it, or is a piece of it.
    fn is_in_line_with(&self, other: &Bounds) -> bool {
        self.at[0] < other[2] && self.at[2] > other[0]
    }
}

/// What of a page tells where its texts end.
pub(crate) struct Sheet {
    pub width: f32,
    /// Its upright rules, and its pictures.
    pub uprights: Shelf<()>,
    pub pictures: Shelf<()>,
    /// Its small shapes and its pictures: a browser draws the bullets of a
    /// list as these, and the boxes to tick.
    pub marks: Shelf<()>,
    pub cells: Rc<Cells>,
    pub looks: PageLooks,
    /// How many letters have been looked at for how a line is set.
    pub looked: Cell<usize>,
}

/// The lines of a page that others are measured against.
pub(crate) struct Beside {
    lines: Shelf<()>,
    /// Where the page's text begins and ends across it.
    text: (f32, f32),
    columns: Vec<Column>,
    /// Where long lines begin, how far the longest of those goes, and how many
    /// there are.
    long: Vec<(Direction, f32, f32, usize)>,
}

/// Where running text begins and ends across a page: what else stands there
/// had the same room.
struct Column {
    direction: Direction,
    x0: f32,
    x1: f32,
}

impl Column {
    /// The column a text of many lines fills, all of them about as long as
    /// they could be.
    fn of(paragraph: &Paragraph, lines: &[TextLine]) -> Option<Column> {
        let own = (paragraph.lines.iter()).filter_map(|i| lines.get(*i));
        let own: Vec<&TextLine> = own.filter(|l| l.turned.is_none()).collect();
        let (x0, _, width, _) = paragraph.bbox;
        let rtl = paragraph.direction == Direction::Rtl;
        let ends = |line: &TextLine| {
            if rtl {
                line.x - x0
            } else {
                x0 + width - line.x - line.width
            }
        };
        let runs_on =
            |pair: &&[&TextLine]| length(pair[0]) > SHORT && ends(pair[0]) < takes(pair[1]);
        let full = own.windows(2).filter(runs_on).count();
        let set_out = matches!(paragraph.alignment, Alignment::Start | Alignment::Justify);
        (set_out && full >= RUNNING && 3 * full >= 2 * (own.len() - 1)).then_some(Column {
            direction: paragraph.direction,
            x0,
            x1: x0 + width,
        })
    }

    /// Where the lines of a text of a size end if it is in this column: it
    /// begins where this does or an item's words do, and goes no further.
    fn end_for(&self, text: &Paragraph) -> Option<f32> {
        let size = text.font_size;
        let (x0, x1) = (text.bbox.0, text.bbox.0 + text.bbox.2);
        let within = x0 >= self.x0 - 0.5 * size && x1 <= self.x1 + 0.5 * size;
        let (start, end) = match self.direction {
            Direction::Rtl => (self.x1 - x1, self.x0),
            Direction::Ltr => (x0 - self.x0, self.x1),
        };
        (within && text.direction == self.direction && start <= INDENT * size).then_some(end)
    }
}

impl Beside {
    pub fn new(lines: &[TextLine], paragraphs: &[Paragraph]) -> Beside {
        let level = lines.iter().filter(|l| l.turned.is_none());
        let boxes = level.map(|l| ([l.x, l.y, l.x + l.width, l.y + l.height], ()));
        let lines_of = Shelf::new(boxes);
        let across = || lines_of.boxes.iter().map(|(b, _)| b);
        Beside {
            text: (
                across().map(|b| b[0]).fold(f32::MAX, f32::min),
                across().map(|b| b[2]).fold(f32::MIN, f32::max),
            ),
            columns: (paragraphs.iter())
                .filter_map(|p| Column::of(p, lines))
                .take(MAX_COLUMNS)
                .collect(),
            long: long_lines(lines),
            lines: lines_of,
        }
    }

    /// How much further than a line the longest of those goes that begin where
    /// it does, if they are enough to show where the room ends.
    fn reach_of(&self, line: &TextLine) -> Option<f32> {
        let (start, size) = (starts(line), line.height / 1.2);
        let own = |(direction, from, ..): &&(Direction, f32, f32, usize)| {
            *direction == line.direction && (from - start).abs() <= SPACE * size
        };
        let longest = (self.long.iter().filter(own))
            .filter(|(.., count)| *count >= RUNNING)
            .map(|(_, _, longest, _)| *longest)
            .reduce(f32::max)?;
        Some((longest - line.width).max(0.0))
    }

    /// Where the lines of a text can end at most, for the column it is in.
    fn column_end(&self, text: &Paragraph) -> Option<f32> {
        let ends = self.columns.iter().filter_map(|c| c.end_for(text));
        match text.direction {
            Direction::Rtl => ends.min_by(f32::total_cmp),
            Direction::Ltr => ends.max_by(f32::total_cmp),
        }
    }

    /// Where what is level with a line begins and ends, itself among it.
    fn level_with(&self, line: &TextLine) -> impl Iterator<Item = (f32, f32)> + '_ {
        let (top, foot) = (line.y + 0.3 * line.height, line.y + 0.7 * line.height);
        let level = self.lines.between(top, foot);
        level.map(|(_, (b, _))| (b[0], b[2]))
    }
}

/// Where a line begins.
fn starts(line: &TextLine) -> f32 {
    match line.direction {
        Direction::Rtl => line.x + line.width,
        Direction::Ltr => line.x,
    }
}

/// The places across a page where lines as long as a paragraph's begin.
fn long_lines(lines: &[TextLine]) -> Vec<(Direction, f32, f32, usize)> {
    let mut out: Vec<(Direction, f32, f32, usize)> = vec![];
    for line in (lines.iter()).filter(|l| l.turned.is_none() && length(l) >= LONG) {
        let (start, size) = (starts(line), line.height / 1.2);
        let like = |own: &(Direction, f32, f32, usize)| {
            own.0 == line.direction && (own.1 - start).abs() <= SPACE * size
        };
        match out.iter().position(like) {
            Some(at) => {
                let (_, _, longest, count) = &mut out[at];
                *longest = longest.max(line.width);
                *count += 1;
            }
            None if out.len() < MAX_COLUMNS => out.push((line.direction, start, line.width, 1)),
            None => {}
        }
    }
    out
}

/// How a line begins and ends, and whether all of it is set alike.
struct Look {
    first: Set,
    last: Set,
    whole: bool,
}

/// What letters are set in, as far as it tells a heading from what is under
/// it.
#[derive(Clone, Copy, PartialEq)]
struct Set {
    bold: bool,
    /// In quarters of a point.
    size: i32,
    color: Option<[u8; 3]>,
}

impl Set {
    fn of(run: &LineRun) -> Set {
        Set {
            bold: run.face.as_ref().is_some_and(|f| f.weight >= BOLD),
            size: (run.size * 4.0).round() as i32,
            color: run.color,
        }
    }

    /// Whether this is what a heading over the other would be set in.
    fn stands_out_from(&self, other: &Set) -> bool {
        (self.bold && !other.bold)
            || self.size as f32 > 1.08 * other.size as f32
            || (self.color != other.color && self.bold == other.bold)
    }
}

/// Whether a line is a label and what it says: "Date: 1 May".
fn labelled(text: &str) -> bool {
    let Some((label, _)) = text.split_once(':') else {
        return false;
    };
    (1..=4).contains(&label.split_whitespace().count()) && label.chars().count() <= 30
}

pub(crate) fn ends_sentence(text: &str) -> bool {
    text.trim_end()
        .ends_with(['.', '؟', '?', '!', '۔', ':', '…'])
}

/// Whether a sentence ends within a line, and the next one begins there and
/// does not end with it: so running text does, and hardly ever a cell. What
/// stands before the stop is a word, and no number or short form of one; and
/// after it is no small letter.
fn is_running(text: &str) -> bool {
    let stops = ['.', '؟', '?', '!', '۔'];
    // Arabic writes a word with fewer letters than English does.
    let word = |word: &str| {
        let letters = word.chars().filter(|c| c.is_alphabetic());
        letters.clone().count()
            >= if letters.clone().any(|c| c.is_ascii()) {
                4
            } else {
                3
            }
    };
    let begins = |word: &str| {
        !word
            .chars()
            .find(|c| c.is_alphabetic())
            .is_some_and(char::is_lowercase)
    };
    let words = text.split_whitespace();
    let mut pairs = words.clone().zip(words.skip(1));
    !ends_sentence(text) && pairs.any(|(a, b)| a.ends_with(stops) && word(a) && begins(b))
}

/// How many letters a line has, its spaces too.
fn length(line: &TextLine) -> usize {
    line.text.trim().chars().count()
}

/// How wide the first word of a line is.
fn first_word(line: &TextLine) -> f32 {
    let letters = line.text.chars().zip(&line.spans);
    let word = letters
        .skip_while(|(c, _)| c.is_whitespace())
        .take_while(|(c, _)| !c.is_whitespace());
    let (x0, x1) = word.fold((f32::MAX, f32::MIN), |(x0, x1), (_, s)| {
        (x0.min(s.0), x1.max(s.1))
    });
    if x1 > x0 {
        return x1 - x0;
    }
    let first = line.text.split_whitespace().next().unwrap_or_default();
    line.width * first.chars().count() as f32 / length(line).max(1) as f32
}

/// The room the first word of a line takes after another.
fn takes(line: &TextLine) -> f32 {
    first_word(line) + (SPACE + SLACK) * line.height / 1.2
}

/// The spaces between the words of a line, in its size.
fn spaces(line: &TextLine) -> Vec<f32> {
    let size = (line.height / 1.2).max(1.0);
    let mut words: Vec<(f32, f32)> = vec![];
    let mut open = false;
    for (c, span) in line.text.chars().zip(&line.spans) {
        if c.is_whitespace() {
            open = false;
        } else if let (true, Some(word)) = (open, words.last_mut()) {
            *word = (word.0.min(span.0), word.1.max(span.1));
        } else {
            words.push(*span);
            open = true;
        }
    }
    words.sort_by(|a, b| a.0.total_cmp(&b.0));
    (words.windows(2))
        .map(|pair| (pair[1].0 - pair[0].1).max(0.0) / size)
        .collect()
}

/// The space between the words of a text where its lines are not stretched to
/// both edges: the smallest it has, as far as that is a likely one.
fn plain_space(lines: &[TextLine]) -> f32 {
    let all = lines.iter().flat_map(spaces);
    all.fold(f32::MAX, f32::min).clamp(SPACE, WIDEST_SPACE)
}

/// How much of a line's width is there for no other reason than to fill it.
/// What fills a line is shared among all its spaces: one that is wide by
/// itself was typed so. Arabic letters are drawn out instead.
fn stretched(line: &TextLine, space: f32) -> f32 {
    let size = line.height / 1.2;
    let drawn_out = line.width - WIDEST_LETTER * size * length(line) as f32;
    let mut own = spaces(line);
    own.sort_by(f32::total_cmp);
    let middle = own.get(own.len().saturating_sub(1) / 2);
    let between = middle.map_or(0.0, |s| own.len() as f32 * (s - space).max(0.0));
    drawn_out.max(between * size)
}

pub(crate) fn baseline(line: &TextLine) -> f32 {
    line.y + line.height / 1.2
}

/// Whether a line is further under the one above it than most texts have it.
fn is_loose(above: &TextLine, below: &TextLine) -> bool {
    baseline(below) - baseline(above) > LOOSE * above.height / 1.2
}

/// The distance most of a text's lines stand apart, the smaller of two that
/// are as common.
fn usual(pitches: &[f32]) -> f32 {
    let near = |p: f32| {
        pitches
            .iter()
            .filter(|q| (**q - p).abs() <= 0.04 * p)
            .count()
    };
    let mut sorted = pitches.to_vec();
    sorted.sort_by(f32::total_cmp);
    let mut best = (0, 0.0);
    for p in sorted.iter().take(MAX_PITCHES) {
        let n = near(*p);
        if n > best.0 {
            best = (n, *p);
        }
    }
    best.1
}

impl Sheet {
    /// What is between each of these lines, one under another, and the next.
    pub fn ends(&self, lines: &[TextLine], page: &Beside) -> Vec<End> {
        if lines.len() < 2 || lines.iter().any(|l| l.turned.is_some()) {
            return vec![End::Full; lines.len().saturating_sub(1)];
        }
        let mut ends = vec![End::Full; lines.len() - 1];
        let bullets = self.bullets(lines, page);
        self.part(lines, &bullets, page, &mut ends);
        let mut from = 0;
        for k in 0..lines.len() {
            if ends.get(k).is_none_or(|end| *end == End::Apart) {
                self.tell(&lines[from..=k], bullets[from], page, &mut ends[from..k]);
                from = k + 1;
            }
        }
        ends
    }

    /// Marks where a text of its own begins: in another cell of a table, at
    /// a list's next item, under a heading and over one, and past more space
    /// than there is between the lines of the text.
    fn part(&self, lines: &[TextLine], bullets: &[Option<f32>], page: &Beside, ends: &mut [End]) {
        let rows: Vec<Vec<(usize, usize)>> = lines.iter().map(|l| self.cells.rows_of(l)).collect();
        let looks: Vec<Option<Look>> = lines.iter().map(|l| self.look(l)).collect();
        let markers: Vec<Option<Marker>> = (lines.iter().zip(bullets))
            .map(|(line, bullet)| list_marker(&line.text).or(bullet.map(|_| Marker::Bullet)))
            .collect();
        // A number or a dash may begin a line by chance, but not two.
        let known: Vec<Marker> = [Marker::Bullet, Marker::Dash, Marker::Count]
            .into_iter()
            .filter(|marker| {
                let like = markers.iter().filter(|m| **m == Some(*marker));
                *marker == Marker::Bullet || like.take(2).count() > 1
            })
            .collect();
        let runs_on = self.runs_through(lines, &rows, page);
        for k in 0..ends.len() {
            let another = !runs_on[k] && in_other_rows(&rows[k], &rows[k + 1]);
            let item = markers[k + 1].is_some_and(|marker| known.contains(&marker));
            let before = k.checked_sub(1).and_then(|n| looks[n].as_ref());
            let after = looks.get(k + 2).and_then(Option::as_ref);
            let heading = match (&looks[k], &looks[k + 1]) {
                (Some(a), Some(b)) => is_over(before, a, b) || is_under(a, b, after),
                _ => false,
            };
            if another || item || heading {
                ends[k] = End::Apart;
            }
        }
        let mut from = 0;
        for k in 0..=ends.len() {
            if k < ends.len() && ends[k] != End::Apart {
                continue;
            }
            let pitches: Vec<f32> = (from..k)
                .map(|n| baseline(&lines[n + 1]) - baseline(&lines[n]))
                .collect();
            let usual = usual(&pitches);
            for (n, pitch) in pitches.iter().enumerate() {
                let size = lines[from + n].height / 1.2;
                if *pitch > FURTHER.0 * usual && pitch - usual > FURTHER.1 * size {
                    ends[from + n] = End::Apart;
                }
            }
            from = k + 1;
        }
    }

    /// Where a text goes on from a line to the next one though a table has them
    /// in two rows, or only one of them in any. What stands beside running
    /// text at its lines' own distance, as the side column of a CV does, looks
    /// like the other column of a table in which nothing is drawn.
    fn runs_through(
        &self,
        lines: &[TextLine],
        rows: &[Vec<(usize, usize)>],
        page: &Beside,
    ) -> Vec<bool> {
        let count = lines.len().saturating_sub(1);
        let drawn = |k: usize| {
            rows[k]
                .iter()
                .any(|(table, _)| self.cells.drawn.contains(table))
        };
        let asked = |k: usize| in_other_rows(&rows[k], &rows[k + 1]) && !drawn(k) && !drawn(k + 1);
        let first = |k: usize| lines[k + 1].text.trim_start().chars().next();
        let near = |on: &[bool], k: usize| {
            k.checked_sub(1).is_some_and(|n| on[n]) || on.get(k + 1) == Some(&true)
        };
        // Had the next word no room? In a script without capitals the cells of
        // a column may all be nearly as long as its longest and look as if they
        // went on: only what stands there tells.
        let room: Vec<bool> = (0..count)
            .map(|k| {
                let line = &lines[k];
                let cased = first(k).is_some_and(|c| c.is_lowercase() || c.is_uppercase());
                let reach = page.reach_of(line).filter(|_| cased);
                let room = self.paper_after(line, page);
                asked(k) && reach.map_or(room, |reach| room.min(reach)) < takes(&lines[k + 1])
            })
            .collect();
        // Nor are they rows of a table, unless a sentence ends in the middle
        // of one of them: then that is running text, as far as it goes on.
        let mut runs: Vec<bool> = (0..count)
            .map(|k| room[k] && (is_running(&lines[k].text) || is_running(&lines[k + 1].text)))
            .collect();
        for k in 1..count {
            runs[k] |= room[k] && runs[k - 1];
        }
        for k in (1..count).rev() {
            runs[k - 1] |= room[k - 1] && runs[k];
        }
        let full: Vec<bool> = (0..count)
            .map(|k| room[k] && (runs[k] || !self.stays_level(lines, rows, k, page)))
            .collect();
        // In the middle of a sentence, as far as the letters say. One line of
        // it may be as short as a name, next to another that is not.
        let goes_on: Vec<bool> = (0..count)
            .map(|k| {
                let small = first(k).is_some_and(|c| c.is_alphabetic() && !c.is_uppercase());
                full[k] && small && !ends_sentence(&lines[k].text)
            })
            .collect();
        let long: Vec<bool> = (0..count)
            .map(|k| goes_on[k] && length(&lines[k]) > SHORT)
            .collect();
        let amid: Vec<bool> = (0..count)
            .map(|k| long[k] || goes_on[k] && near(&long, k))
            .collect();
        let beside = |k: usize| rows[k].is_empty() || rows[k + 1].is_empty();
        // A cell in a script without capitals may begin like this too, and the
        // one over it be as long by chance: once, not twice.
        let sure: Vec<bool> = (0..count)
            .map(|k| {
                amid[k] && (first(k).is_some_and(char::is_lowercase) || beside(k) || near(&amid, k))
            })
            .collect();
        // A sentence may end where the line does.
        (0..count)
            .map(|k| {
                let long = full[k] && length(&lines[k]) >= LONG;
                sure[k] || long && (beside(k) || near(&sure, k))
            })
            .collect()
    }

    /// How much free paper there is after the last word of a line.
    fn paper_after(&self, line: &TextLine, page: &Beside) -> f32 {
        let (left, right) = self.paper_beside(line, page);
        if line.direction == Direction::Rtl {
            left
        } else {
            right
        }
    }

    /// Whether something stands beside a text before its line `k` ends and
    /// again from the next one on, each time as high against it: the rows of a
    /// table do, whose cells begin level or have their middles so. What stands
    /// beside running text goes its own way.
    fn stays_level(
        &self,
        lines: &[TextLine],
        rows: &[Vec<(usize, usize)>],
        k: usize,
        page: &Beside,
    ) -> bool {
        let same = |a: usize, b: usize| rows[a].iter().any(|row| rows[b].contains(row));
        let from = (1..=k).rev().take_while(|n| same(n - 1, k)).last();
        let to = (k + 2..lines.len()).take_while(|n| same(k + 1, *n)).last();
        let above = self.levels(&lines[from.map_or(k, |n| n - 1)..=k], page);
        let below = self.levels(&lines[k + 1..=to.unwrap_or(k + 1)], page);
        let near = |a: f32, b: f32| a.abs() <= LEVEL.0 && (a - b).abs() <= LEVEL.1;
        let mut pairs = above.iter().flat_map(|a| below.iter().map(move |b| (a, b)));
        pairs.any(|(a, b)| near(a.0, b.0) || near(a.1, b.1))
    }

    /// How much lower than these lines of one row what stands beside them
    /// begins, and has its middle, in their size.
    fn levels(&self, own: &[TextLine], page: &Beside) -> Vec<(f32, f32)> {
        let (Some(first), Some(last)) = (own.first(), own.last()) else {
            return vec![];
        };
        let (top, foot, size) = (first.y, last.y + last.height, first.height / 1.2);
        let edges = own.iter().map(|l| (l.x, l.x + l.width));
        let (x0, x1) = edges.fold((f32::MAX, f32::MIN), |(l, r), (x0, x1)| {
            (l.min(x0), r.max(x1))
        });
        let apart = |b: &Bounds| b[0] >= x1 - 0.5 || b[2] <= x0 + 0.5;
        let level = page.lines.between(top, foot);
        (level.map(|(_, (b, _))| b).filter(|b| apart(b)))
            .map(|b| ((b[1] - top) / size, (b[1] + b[3] - top - foot) / 2.0 / size))
            .take(MAX_CELLS)
            .collect()
    }

    /// The bullets of these lines that are shapes or pictures and no letters:
    /// how far before the words of its line each of them begins.
    ///
    /// Not all that stands beside a text is one. An icon or a box to tick may
    /// stand beside its middle or its last line, and dots all along it. The
    /// bullets of a list are alike, and nothing else is among them. Where the
    /// first of the lines has none, as on a page that a list goes on from, its
    /// items show by the lines before them, which ended there.
    fn bullets(&self, lines: &[TextLine], page: &Beside) -> Vec<Option<f32>> {
        let none = vec![None; lines.len()];
        let rtl = whole_paragraph(lines).is_some_and(|text| text.direction == Direction::Rtl);
        let mut marks: Vec<Option<Mark>> = (lines.iter())
            .map(|line| self.mark_before(line, rtl, page))
            .collect();
        let Some(first) = marks.iter().flatten().next().copied() else {
            return none;
        };
        for mark in &mut marks {
            *mark = mark.filter(|mark| mark.is_like(&first));
        }
        if self.is_among_others(&marks, lines) || self.is_among_words(&first, lines) {
            return none;
        }

        let edges = lines.iter().map(|l| (l.x, l.x + l.width));
        let (left, right) = edges.fold((f32::MAX, f32::MIN), |(l, r), (x0, x1)| {
            (l.min(x0), r.max(x1))
        });
        // One that stands in the text may be a sign between its words that a
        // line begins with by chance.
        let middle = (first.at[0] + first.at[2]) / 2.0;
        let inside = (left..=right).contains(&middle);
        let ended = |k: usize| {
            let (above, line) = (&lines[k - 1], &lines[k]);
            let free = if rtl {
                above.x - left
            } else {
                right - above.x - above.width
            };
            let sign = marks[k].filter(|_| inside).map_or(0.0, |mark| mark.off);
            free >= takes(line) + sign || (marks[k - 1].is_some() && length(above) < LONG)
        };
        let items = (1..lines.len()).filter(|k| marks[*k].is_some());
        let (ended, items) = (items.clone().filter(|k| ended(*k)).count(), items.count());
        let is_list = match marks[0] {
            Some(_) if !inside => true,
            Some(_) => 2 * ended >= items,
            None => items > 1 && 2 * ended >= items,
        };
        if is_list {
            marks.iter().map(|mark| mark.map(|m| m.off)).collect()
        } else {
            none
        }
    }

    /// Whether other small shapes stand over, between or under these marks.
    fn is_among_others(&self, marks: &[Option<Mark>], lines: &[TextLine]) -> bool {
        let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
            return false;
        };
        let small = WHOLE * first.height / 1.2;
        // Those of a list that has another in it stand further in.
        let mut columns: Vec<Mark> = vec![];
        for mark in marks.iter().flatten() {
            if !columns.iter().any(|own| own.is_in_line_with(&mark.at)) {
                columns.push(*mark);
            }
        }
        columns.truncate(MAX_CELLS);
        let within = |piece: &Bounds| {
            let middle = (piece[1] + piece[3]) / 2.0;
            let own = |mark: &Mark| (mark.at[1]..=mark.at[3]).contains(&middle);
            marks.iter().flatten().any(own)
        };
        (self.marks.between(first.y, last.y + last.height))
            .map(|(_, (piece, _))| piece)
            .filter(|b| b[2] - b[0] <= small && b[3] - b[1] <= small)
            .filter(|piece| columns.iter().any(|own| own.is_in_line_with(piece)))
            .any(|piece| !within(piece))
    }

    /// Whether the same shape stands between the words of these lines too, as
    /// the sign of a currency does that no font has.
    fn is_among_words(&self, mark: &Mark, lines: &[TextLine]) -> bool {
        lines.iter().any(|line| {
            let size = line.height / 1.2;
            let middle = baseline(line) - mark.over * size;
            let (top, foot) = (middle - ALIKE.1 * size, middle + ALIKE.1 * size);
            self.marks.between(top, foot).any(|(_, (b, _))| {
                let large = (b[2] - b[0]).max(b[3] - b[1]) / size;
                (top..=foot).contains(&((b[1] + b[3]) / 2.0))
                    && (line.x..=line.x + line.width).contains(&((b[0] + b[2]) / 2.0))
                    && large.max(mark.large) <= SAME * large.min(mark.large)
            })
        })
    }

    /// What stands close before the words of a line and is no letter of it.
    fn mark_before(&self, line: &TextLine, rtl: bool, page: &Beside) -> Option<Mark> {
        let size = line.height / 1.2;
        let (x0, x1) = (line.x, line.x + line.width);
        // Level with the letters, and not with what hangs under them.
        let (top, foot) = (baseline(line) - 0.85 * size, baseline(line) + 0.1 * size);
        let level = |b: &Bounds| (top..=foot).contains(&((b[1] + b[3]) / 2.0));
        let large = |b: &Bounds| (b[2] - b[0]).max(b[3] - b[1]) / size;
        let gap = |b: &Bounds| if rtl { b[0] - x1 } else { x0 - b[2] } / size;
        let near = (self.marks.between(top, foot))
            .map(|(_, (b, _))| *b)
            .filter(|b| level(b) && (BULLET.0..=BULLET.1).contains(&large(b)))
            .filter(|b| (-0.1..=BEFORE).contains(&gap(b)))
            .min_by(|a, b| gap(a).total_cmp(&gap(b)))?;
        let at = self.whole(near, size).filter(level)?;
        let off = if rtl { at[2] - x1 } else { x0 - at[0] };
        // Other words between the two have it for their own.
        let between = |(from, to): (f32, f32)| {
            if rtl {
                from > x1 - 0.5 && from < x1 + off
            } else {
                to < x0 + 0.5 && to > x0 - off
            }
        };
        (!page.level_with(line).any(between)).then_some(Mark {
            at,
            off,
            gap: gap(&at),
            over: (baseline(line) - (at[1] + at[3]) / 2.0) / size,
            large: large(&at),
        })
    }

    /// All of the thing a shape is a piece of, or nothing where that goes on
    /// for longer than a bullet is large. What is larger by itself, such as a
    /// picture behind the whole page, is no piece of it.
    fn whole(&self, piece: Bounds, size: f32) -> Option<Bounds> {
        let (close, most) = (PIECES * size, WHOLE * size);
        let mut all = piece;
        loop {
            let beside = |(_, (b, _)): &(usize, &(Bounds, ()))| {
                let (x, y) = ((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0);
                (b[2] - b[0]).max(b[3] - b[1]) <= most
                    && (all[0] - close..=all[2] + close).contains(&x)
                    && (all[1] - close..=all[3] + close).contains(&y)
            };
            let pieces = self.marks.between(all[1] - close, all[3] + close);
            let grown = pieces.filter(beside).fold(all, |all, (_, (b, _))| {
                [
                    all[0].min(b[0]),
                    all[1].min(b[1]),
                    all[2].max(b[2]),
                    all[3].max(b[3]),
                ]
            });
            if (grown[2] - grown[0]).max(grown[3] - grown[1]) > most {
                return None;
            }
            if grown == all {
                return Some(all);
            }
            all = grown;
        }
    }

    fn look(&self, line: &TextLine) -> Option<Look> {
        if !may_look(&self.looked, self.looks.level_with(line)) {
            return None;
        }
        let runs = self.looks.runs(line);
        let mut sets = runs.iter().filter(|r| r.raised == 0).map(Set::of);
        let first = sets.next()?;
        let (last, whole) = sets.fold((first, true), |(_, whole), set| {
            (set, whole && set == first)
        });
        Some(Look { first, last, whole })
    }

    /// Tells, between the lines of one text, which ended and which ran out
    /// of room.
    fn tell(&self, lines: &[TextLine], bullet: Option<f32>, page: &Beside, ends: &mut [End]) {
        let Some(text) = whole_paragraph(lines).filter(|_| lines.len() > 1) else {
            return;
        };
        let rtl = text.direction == Direction::Rtl;
        let (x, _, width, _) = text.bbox;
        // How much of its own width a line leaves free, and of what is free
        // beside it.
        let sides = |line: &TextLine| (line.x - x, x + width - (line.x + line.width));
        let free = |(left, right): (f32, f32)| match text.alignment {
            // Of two lines the one may stand under the middle of the other by
            // chance: with all its paper on one side it is set out from there.
            Alignment::Center if lines.len() == 2 && left.max(right) > 4.0 * left.min(right) => {
                left.max(right)
            }
            Alignment::Center => 2.0 * left.min(right),
            Alignment::End if rtl => right,
            Alignment::End => left,
            _ if rtl => left,
            _ => right,
        };
        let space = plain_space(lines);
        let need: Vec<f32> = lines.iter().skip(1).map(takes).collect();
        let column = page.column_end(&text);
        // Lines set out to both edges ran out of room: where a writer ends
        // one of these there is more than a word's room between its words.
        let whole = &lines[..lines.len() - 1];
        let justified = whole.len() > 1
            && (whole.iter()).all(|l| width - l.width < SLACK * l.height / 1.2)
            && were_filled(whole);
        let papers: Vec<(f32, f32)> = (lines.iter())
            .map(|line| self.paper_beside(line, page))
            .collect();
        // What stands beside one line of a text ends the room of the others:
        // the other column has nothing on some lines.
        let past = (papers.iter().zip(lines))
            .map(|(paper, line)| {
                let (left, right) = sides(line);
                (paper.0 - left, paper.1 - right)
            })
            .fold((f32::MAX, f32::MAX), |a, b| (a.0.min(b.0), a.1.min(b.1)));
        let mut open = vec![];
        let mut roomy = vec![false; lines.len()];
        let mut needless = vec![false; lines.len()];
        // Whether any line but the last was left shorter than it had to be.
        let mut spared = false;
        for (k, end) in ends.iter_mut().enumerate() {
            let line = &lines[k];
            if are_entries(line, &lines[k + 1]) {
                *end = End::Ended;
                continue;
            }
            let mut paper = papers[k];
            match column.filter(|_| text.alignment != Alignment::Center) {
                Some(end) if rtl => paper.0 = paper.0.min((line.x - end).max(0.0)),
                Some(end) => paper.1 = paper.1.min((end - line.x - line.width).max(0.0)),
                None => {}
            }
            let between = stretched(line, space);
            if free(paper) + between < need[k] {
                *end = End::Full;
            } else if free(sides(line)) + between >= need[k] + SURE * line.height / 1.2 {
                *end = End::Ended;
            } else {
                *end = End::Full;
                let (left, right) = sides(line);
                let paper = (paper.0.min(left + past.0), paper.1.min(right + past.1));
                roomy[k] = free(paper) >= 0.5 * width;
                let spare = free(sides(line)) + between >= need[k] - NEARLY * line.height / 1.2;
                needless[k] = roomy[k] && spare;
                spared |= spare;
                if !justified {
                    open.push(k);
                }
            }
        }
        let full = ends.len() - open.len() - count(ends, End::Ended);
        let item = match list_marker(&lines[0].text) {
            Some(_) => Some(None),
            None => bullet.map(Some),
        };
        let hangs = |line: &TextLine| item.map(|bullet| hangs(&lines[0], bullet, line, rtl));
        let alone = each_says_all(lines);
        let (endless, short) = (nowhere_ends(lines), stops_short(lines));
        // What is told of one line tells of the next: twice is enough.
        for _ in 0..2 {
            let ended = count(ends, End::Ended);
            let mut signs = Signs {
                even: open.len().saturating_sub(2 * ended),
                full: full > 0,
                most: 2 * ended >= ends.len(),
                roomy: false,
                needless: false,
                alone: 0,
                endless: false,
                item: None,
                loose: false,
            };
            open.retain(|&k| {
                signs.roomy = roomy[k];
                signs.needless = needless[k];
                // In a narrow column each of three lines may end a sentence by
                // chance, all of them as full as they can be (L143).
                let told = roomy[k] || spared || lines.len() > 3;
                signs.alone = if told { alone } else { 0 };
                signs.endless = endless && (signs.most || !short);
                signs.item = hangs(&lines[k + 1]);
                signs.loose = is_loose(&lines[k], &lines[k + 1]);
                let ended = likely_ended(&lines[k], &lines[k + 1], &signs);
                if ended {
                    ends[k] = End::Ended;
                }
                !ended
            });
        }
        // A paragraph ends with its last sentence, where the next one runs on
        // or it did, and a list's item before what does not hang under it;
        // and lines far apart are one text only as long as it runs on.
        let runs_on = |k: usize| ends.get(k) == Some(&End::Full);
        let apart: Vec<usize> = (0..ends.len())
            .filter(|&k| ends[k] == End::Ended)
            .filter(|&k| {
                let paragraph = runs_on(k + 1) || k.checked_sub(1).is_some_and(runs_on);
                is_loose(&lines[k], &lines[k + 1])
                    || (paragraph && ends_sentence(&lines[k].text))
                    || hangs(&lines[k + 1]).is_some_and(|at| at != Hangs::Inside)
            })
            .collect();
        for k in apart {
            ends[k] = End::Apart;
        }
    }

    /// How much free paper there is to the left and to the right of a line,
    /// up to what stands there or to where the page's text ends.
    fn paper_beside(&self, line: &TextLine, page: &Beside) -> (f32, f32) {
        let size = line.height / 1.2;
        let (x0, x1) = (line.x, line.x + line.width);
        // The margins are alike, for a page whose lines are all short.
        let (from, to) = page.text;
        let mut left = from.min(self.width - to).min(x0);
        let mut right = to.max(self.width - from).max(x1);
        let mut meet = |from: f32, to: f32, off: f32| {
            if from >= x1 - 0.5 {
                right = right.min((from - off).max(x1));
            } else if to <= x0 + 0.5 {
                left = left.max((to + off).min(x0));
            }
        };
        for (from, to) in page.level_with(line) {
            meet(from, to, 0.5 * size);
        }
        // A cell keeps its words as far from one of its rules as from the
        // other, and they start at that distance from the nearer.
        let uprights = || self.uprights.beside(line).map(|(_, (rule, _))| rule[0]);
        let near = uprights().map(|at| (x0 - at).abs().min((at - x1).abs()));
        let near = near.fold(f32::MAX, f32::min);
        let padding = if near < size { near } else { 0.15 * size };
        for at in uprights() {
            meet(at, at, padding);
        }
        for (_, ([from, _, to, _], _)) in self.pictures.beside(line) {
            meet(*from, *to, 0.15 * size);
        }
        (x0 - left, right - x1)
    }
}

/// Whether two lines are in different rows of a table, or one of them in none.
fn in_other_rows(above: &[(usize, usize)], below: &[(usize, usize)]) -> bool {
    !(above.is_empty() && below.is_empty()) && !above.iter().any(|row| below.contains(row))
}

/// Whether line `a` is a heading over line `b`: all of it stands out from how
/// `b` begins, and it is not the rest of a stretch that began on the line
/// `before` it.
fn is_over(before: Option<&Look>, a: &Look, b: &Look) -> bool {
    let began = before.is_some_and(|l| l.last == a.first && !l.whole);
    a.whole && a.first.stands_out_from(&b.first) && !began
}

/// Whether line `b` is a heading that something stands over: all of it stands
/// out from how `a` ends, and the line `after` it does not go on like it.
fn is_under(a: &Look, b: &Look, after: Option<&Look>) -> bool {
    let goes_on = after.is_some_and(|l| l.first == b.last && !l.whole);
    b.whole && b.first.stands_out_from(&a.last) && !goes_on
}

fn count(ends: &[End], what: End) -> usize {
    ends.iter().filter(|end| **end == what).count()
}

/// Where a line begins, against the marker of the item it may belong to.
#[derive(Clone, Copy, PartialEq)]
enum Hangs {
    /// Under the item's words.
    Inside,
    /// Under its marker, as the next line of some items does.
    Under,
    /// Where no line of the item would.
    Outside,
}

/// Where a line begins that may belong to an item, which begins with its
/// marker, or after a `bullet` that is no letter of it, so far before it.
fn hangs(item: &TextLine, bullet: Option<f32>, line: &TextLine, rtl: bool) -> Hangs {
    let half = 0.5 * line.height / 1.2;
    let within = if rtl {
        item.x + item.width - (line.x + line.width)
    } else {
        line.x - item.x
    };
    if let Some(off) = bullet {
        return match within {
            _ if within >= -half => Hangs::Inside,
            _ if within >= -off - half => Hangs::Under,
            _ => Hangs::Outside,
        };
    }
    if within > half {
        return Hangs::Inside;
    }
    // A marker set off from its words has the item's other lines hang there.
    let mut own = spaces(item);
    let after = if rtl { own.pop() } else { own.first().copied() };
    own.sort_by(f32::total_cmp);
    let plain = own.get(own.len() / 2).copied().unwrap_or(SPACE);
    let set_off = after.is_some_and(|space| space > 0.5 && space > 1.8 * plain);
    if set_off || within < -half {
        Hangs::Outside
    } else {
        Hangs::Under
    }
}

/// What is seen of a line beside its own words.
struct Signs {
    /// How many are about as long as the longest, beyond those that were
    /// ended.
    even: usize,
    /// Whether any surely ran out of room.
    full: bool,
    /// Whether most were ended.
    most: bool,
    /// Whether half as much paper again as the text is wide lies free beside
    /// the line.
    roomy: bool,
    /// Whether the next word had room on the line even if no line of the text
    /// may be longer than its longest.
    needless: bool,
    /// What the words of all its lines say for each being one by itself.
    alone: i32,
    /// Whether none of them holds a sign that ends a sentence, and not only the
    /// last one is short.
    endless: bool,
    /// Where the next line begins if the text is an item of a list, which is
    /// one sentence or more but seldom lines of their own.
    item: Option<Hangs>,
    /// Whether the next line is as far off as paragraphs often are.
    loose: bool,
}

/// What the words of all the lines of a text say for each of them being one by
/// itself, as verses are and sentences one under another: each of three or more
/// ends a sentence, or begins with a large letter and is not in such all
/// through (L143).
fn each_says_all(lines: &[TextLine]) -> i32 {
    let large = |line: &TextLine| {
        let begins = line.text.trim_start().chars().next();
        begins.is_some_and(char::is_uppercase) && line.text.chars().any(char::is_lowercase)
    };
    let mut points = 0;
    if lines.len() > 2 && lines.iter().all(|line| ends_sentence(&line.text)) {
        points += 5;
    }
    if lines.len() > 2 && lines.iter().all(large) {
        points += 4;
    }
    points
}

/// Whether four lines or more hold no sign anywhere that ends a sentence, as
/// verses often do and a text that runs on seldom.
fn nowhere_ends(lines: &[TextLine]) -> bool {
    let ends = |word: &str| {
        let word = word.trim_end_matches(['"', '\'', '»', '”', '’', ')', ']', '›']);
        word.ends_with([';', '؛']) || ends_sentence(word)
    };
    let mut words = lines.iter().flat_map(|line| line.text.split_whitespace());
    lines.len() > 3 && !words.any(ends)
}

/// What stands between the things a sentence lists.
const BETWEEN: [char; 9] = [',', '،', ';', '؛', '-', '–', '+', '&', '/'];

/// Whether a line stops between two things that a sentence lists.
fn lists_on(line: &TextLine, next: &TextLine) -> bool {
    line.text.trim_end().ends_with(BETWEEN)
        || (next.text.split_whitespace().next())
            .is_some_and(|word| word.chars().all(|c| BETWEEN.contains(&c)))
}

/// What a text looks like when its numbers and its codes are others: "Room 000"
/// for each room there is, and "AA-0000" for each code.
fn pattern(text: &str) -> String {
    let of = |c: char| match c {
        _ if c.is_numeric() => '0',
        _ if c.is_uppercase() => 'A',
        _ => c,
    };
    text.trim().chars().map(of).collect()
}

/// Whether a line is several things that look the same one after another, as
/// the numbers are that a sentence lists.
fn is_several(line: &TextLine) -> bool {
    let mut all = line.text.split_whitespace().map(pattern);
    let first = all.next();
    let mut rest = all.peekable();
    rest.peek().is_some() && rest.all(|own| Some(own) == first)
}

/// Whether a line is one long number and no more, such as a telephone's, or a
/// label with one: "Fax: 011 465 7789", "VAT 300012345600003". An amount is
/// none: a sentence has those after its words too.
fn is_one_number(line: &TextLine) -> bool {
    let text = line.text.trim();
    let own = match text.split_once(':') {
        Some((label, own)) if label.split_whitespace().count() <= 3 => own,
        Some(_) => return false,
        None => match text.split_once(char::is_whitespace) {
            Some((label, own)) if label.chars().all(char::is_alphabetic) => {
                if label.starts_with(char::is_lowercase) {
                    return false;
                }
                own
            }
            _ => text,
        },
    };
    let digits = own.chars().filter(|c| c.is_numeric()).count();
    let sign = |c: char| c.is_numeric() || c.is_whitespace() || "+-()/".contains(c);
    (6..=20).contains(&digits) && own.chars().all(sign)
}

/// Whether two lines are each a thing of its own by what they say: telephone
/// numbers under each other, rooms, codes. No sentence runs on from the one to
/// the other, however little room there is beside them (L219). It does through
/// the numbers that it lists.
fn are_entries(line: &TextLine, next: &TextLine) -> bool {
    let numbered = |line: &TextLine| line.text.chars().any(char::is_numeric);
    if lists_on(line, next) || is_several(line) || is_several(next) {
        return false;
    }
    (is_one_number(line) && is_one_number(next))
        || (numbered(line) && pattern(&line.text) == pattern(&next.text))
}

/// Whether lines that are all as long as each other were filled to be so: what
/// fills them is wider on one line than on the next. Spaces that are all alike
/// filled nothing, and the lines are as long by chance, or by what they say.
/// Arabic letters may have been drawn out instead.
fn were_filled(lines: &[TextLine]) -> bool {
    let all = lines.iter().flat_map(spaces);
    let (least, most) = all.fold((f32::MAX, 0.0), |(a, b), s| (a.min(s), f32::max(b, s)));
    let arabic = |line: &TextLine| line.direction == Direction::Rtl;
    most - least > FILLED || lines.iter().any(arabic)
}

/// Whether the last line is much shorter than the longest, as that of a text
/// that runs on mostly is.
fn stops_short(lines: &[TextLine]) -> bool {
    let widest = lines.iter().map(|line| line.width).fold(0.0, f32::max);
    lines.last().is_some_and(|last| last.width < 0.6 * widest)
}

/// Words that lean on the one after them: no one ends a line with these.
const LEANING: &str = " a an the of to in for and or with at by on from as is are this that its their \
    our your في من على إلى عن مع أو و أن إن أنّ إنّ هذا هذه التي الذي الذين كل بين حتى كما لا ما لم لن قد ثم ";

/// Whether a line about as long as the longest of its text was ended all the
/// same, where free paper beside it says nothing.
fn likely_ended(line: &TextLine, next: &TextLine, text: &Signs) -> bool {
    // Numbers one under another are no sentence, though one may end in a year.
    let figures = |line: &TextLine| !line.text.chars().any(char::is_alphabetic);
    // But a sentence may list them, line after line.
    let numbers = |line: &TextLine| {
        let all = || line.text.split_whitespace();
        let number = |word: &&str| word.contains(char::is_numeric);
        let sign = |word: &str| word.chars().all(|c| BETWEEN.contains(&c));
        let only = all().all(|word| number(&word) || sign(word));
        if only {
            all().filter(number).count()
        } else {
            0
        }
    };
    let listed = !text.needless && lists_on(line, next) && numbers(next) > 0;
    if listed && numbers(line) > 1 {
        return false;
    }
    let mut points = match (figures(line), figures(next)) {
        (true, true) if !listed => return true,
        (true, true) => 0,
        (false, false) => 0,
        _ => 4,
    };
    points += match length(line) {
        n if n >= LONG => -3,
        n if n <= SHORT => 2,
        _ => 0,
    };
    // Chance does not make many lines in a row the same length.
    points += match text.even {
        0..=2 => 0,
        3 => -1,
        4 => -2,
        _ => -5,
    };
    if text.full {
        points -= 2;
    }
    if text.most {
        points += 2;
    }
    if text.roomy {
        points += 1;
    }
    points += match text.item {
        Some(Hangs::Inside) => -3,
        Some(Hangs::Outside) => 3,
        _ => 0,
    };
    if text.loose {
        points += 3;
    }
    if text.needless {
        points += 5;
    }
    points += text.alone;
    if text.endless && text.roomy {
        points += 2;
    }
    points += match next.text.trim_start().chars().next() {
        Some(c) if c.is_lowercase() => -3,
        Some(c) if c.is_uppercase() => 1,
        _ => 0,
    };
    if labelled(&line.text) && labelled(&next.text) {
        points += 6;
    }
    let last = line.text.split_whitespace().next_back().unwrap_or_default();
    if LEANING.contains(&format!(" {} ", last.to_lowercase())) {
        points -= 4;
    }
    if ends_sentence(&line.text) {
        points += 1;
    }
    if line.text.trim_end().ends_with([',', '،']) {
        points -= 1;
    }
    points > 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use warraq_render::Looks;

    const SIZE: f32 = 10.0;
    /// Every letter is half its size wide, and so is a space.
    const LETTER: f32 = 5.0;

    /// A line of a page: its text from `x` on, or up to it for Arabic.
    fn line(text: &str, x: f32, row: f32) -> TextLine {
        let rtl = text.chars().any(|c| ('\u{600}'..='\u{6FF}').contains(&c));
        let width = LETTER * text.chars().count() as f32;
        let x = if rtl { x - width } else { x };
        let spans = (0..text.chars().count()).map(|k| {
            let k = LETTER * k as f32;
            if rtl {
                (x + width - k - LETTER, x + width - k)
            } else {
                (x + k, x + k + LETTER)
            }
        });
        TextLine {
            text: text.into(),
            x,
            y: 100.0 + 14.0 * row,
            width,
            height: 1.2 * SIZE,
            direction: if rtl { Direction::Rtl } else { Direction::Ltr },
            spans: spans.collect(),
            turned: None,
        }
    }

    fn lines(texts: &[&str], x: f32) -> Vec<TextLine> {
        let rows = texts.iter().enumerate();
        rows.map(|(row, text)| line(text, x, row as f32)).collect()
    }

    /// A page 600 wide with nothing on it but text from 72 to 528.
    fn sheet() -> Sheet {
        Sheet {
            width: 600.0,
            uprights: Shelf::new([]),
            pictures: Shelf::new([]),
            marks: Shelf::new([]),
            cells: Rc::default(),
            looks: PageLooks::new(Looks::default(), None),
            looked: Cell::new(0),
        }
    }

    /// What is between the lines of a text, on a page with `others`.
    fn ends_on(sheet: &Sheet, text: &[TextLine], others: &[TextLine]) -> Vec<End> {
        let all: Vec<TextLine> = text.iter().chain(others).cloned().collect();
        let paragraphs: Vec<Paragraph> = whole_paragraph(others).into_iter().collect();
        sheet.ends(text, &Beside::new(&all, &paragraphs))
    }

    fn ends(texts: &[&str], x: f32) -> Vec<End> {
        // A line of the page's own that is as wide as its text.
        let wide = line(&"word ".repeat(18), 72.0, 40.0);
        ends_on(&sheet(), &lines(texts, x), &[wide])
    }

    #[test]
    fn a_sentence_that_ends_within_a_line_shows_running_text() {
        for runs in [
            "within four days each month. Cut the cost of",
            "في أربعة أيام كل شهر. وخفضت كلفة التوريد",
        ] {
            assert!(is_running(runs), "{runs}");
        }
        for cell in [
            "goods that were not opened are taken back",
            "goods are taken back. them too",
            "Repairs are free for two years. Bring the receipt.",
            "the 3. Floor of no. 5 and St. James",
            "يراجع د. سالم في ص. ب. المبنى",
            "",
        ] {
            assert!(!is_running(cell), "{cell}");
        }
    }

    #[test]
    fn a_line_that_stops_with_room_to_spare_was_ended() {
        use End::Ended;
        let address = [
            "Olive Yard Supplies",
            "12 Long Market Road",
            "Gate 4",
            "Riyadh",
        ];
        assert_eq!(ends(&address, 72.0), [Ended, Ended, Ended]);
        let arabic = [
            "مؤسسة ساحة الزيتون",
            "طريق السوق الطويل",
            "بوابة 4",
            "الرياض",
        ];
        assert_eq!(ends(&arabic, 528.0), [Ended, Ended, Ended]);
        assert_eq!(ends(&["900", "7500", "12"], 72.0), [Ended, Ended]);
    }

    /// Numbers under each other are as long as each other, and so are names
    /// that differ by their number alone: nothing was filled out to be so
    /// (L219).
    #[test]
    fn lines_alike_by_nature_were_ended_each_for_itself() {
        use End::Ended;
        for own in [
            &["011 465 7788", "012 555 0134", "013 555 0199"][..],
            &["011 465 7788"; 8],
            &["0555550134", "0125550134", "0135550199", "0505550134"],
            &["Room 101", "Room 102", "Room 103"],
            &["Room 101"; 9],
            &["AB-1234", "CD-5678", "EF-9012", "GH-3456"],
            &["SA03 8000 0000", "SA44 2000 0001", "SA12 1000 0002"],
        ] {
            assert_eq!(ends(own, 72.0), vec![Ended; own.len() - 1], "{own:?}");
        }
        for own in [&["غرفة 101"; 3][..], &["غرفة 101"; 9]] {
            assert_eq!(ends(own, 528.0), vec![Ended; own.len() - 1], "{own:?}");
        }
        for own in [
            &[
                "Tel: 011 465 7788",
                "Fax: 011 465 7789",
                "Mobile: 050 123 4567",
            ][..],
            &["VAT 300012345600003", "CR 1010123456", "ID 7001234567"],
        ] {
            let wide = own.iter().map(|text| text.len()).max().unwrap() as f32;
            let end = 72.0 + LETTER * wide + 2.0;
            let mut tight = sheet();
            tight.uprights = Shelf::new([([end, 90.0, end + 0.4, 200.0], ())]);
            assert_eq!(
                ends_on(&tight, &lines(own, 72.0), &[]),
                [Ended; 2],
                "{own:?}"
            );
        }
        // In a column with no room for another number beside them.
        let (own, rule) = (
            lines(&["011 465 7788"; 4], 72.0),
            [134.0, 90.0, 134.4, 200.0],
        );
        let mut tight = sheet();
        tight.uprights = Shelf::new([(rule, ())]);
        assert_eq!(ends_on(&tight, &own, &[]), [Ended; 3]);
    }

    #[test]
    fn a_line_that_reaches_as_far_as_any_was_not() {
        use End::Full;
        // 18 words of 5 letters reach from 72 to 522.
        let full = "wordy ".repeat(15);
        let running = [full.trim(), full.trim(), "and so on."];
        assert_eq!(ends(&running, 72.0), [Full, Full]);
        // The next word is too long for the room that is left.
        let short = "wordy ".repeat(12);
        let long = format!("{} is", "unbelievably".repeat(2));
        assert_eq!(ends(&[short.trim(), &long], 72.0), [Full]);
    }

    /// A sentence may have numbers all along its lines (L219).
    #[test]
    fn a_sentence_that_lists_numbers_runs_on_through_them() {
        use End::Full;
        for own in [
            [
                "10231, 10238, 10245,",
                "10252, 10259, 10266,",
                "10273, 10280, 10287",
            ],
            [
                "10231 - 10238 - 10245",
                "- 10252 - 10259 -",
                "10273 - 10280 - 10287",
            ],
            [
                "AB-1200, AB-1213, AB-1226,",
                "AB-1239, AB-1252, AB-1265,",
                "AB-1278",
            ],
            [
                "12/05/2026, 14/05/2026,",
                "18/05/2026, 20/05/2026,",
                "22/05/2026, 24/05/2026",
            ],
        ] {
            assert_eq!(ends(&own, 72.0), [Full, Full], "{own:?}");
        }
    }

    /// With free paper beside all of it, a narrow paragraph is told by its
    /// words and by how even its lines are.
    #[test]
    fn a_narrow_paragraph_runs_on_beside_free_paper() {
        let narrow = [
            "The gate of the yard was looked at",
            "on Monday, and two of its hinges",
            "have to be replaced before summer,",
            "which our workshop can do in one",
            "morning.",
        ];
        assert_eq!(ends(&narrow, 72.0), [End::Full; 4]);
    }

    /// Two short lines with free paper beside them were ended; with something
    /// close to them they had no room to go on in.
    #[test]
    fn a_neighbour_a_rule_or_a_picture_ends_the_room() {
        let text = lines(&["Desk with two", "Drawers"], 72.0);
        let foot = line(&"word ".repeat(18), 72.0, 40.0);
        let on = |sheet: &Sheet, others: &[TextLine]| ends_on(sheet, &text, others);
        assert_eq!(on(&sheet(), std::slice::from_ref(&foot)), [End::Ended]);
        let beside = [line("Chair", 150.0, 0.0), foot.clone()];
        assert_eq!(on(&sheet(), &beside), [End::Full]);
        let ruled = Sheet {
            uprights: Shelf::new([([148.0, 90.0, 148.0, 140.0], ())]),
            ..sheet()
        };
        assert_eq!(on(&ruled, std::slice::from_ref(&foot)), [End::Full]);
        let pictured = Sheet {
            pictures: Shelf::new([([148.0, 90.0, 300.0, 140.0], ())]),
            ..sheet()
        };
        assert_eq!(on(&pictured, &[foot]), [End::Full]);
    }

    #[test]
    fn a_column_of_running_text_shows_where_its_lines_end() {
        let running = [
            "The gate of the yard was looked",
            "at on Monday, and two of its old",
            "hinges have to be replaced soon",
            "by our own men, who can do this",
            "in one morning while it is shut",
            "for all.",
        ];
        let column: Vec<TextLine> = (running.iter().enumerate())
            .map(|(row, text)| line(text, 72.0, 10.0 + row as f32))
            .collect();
        // As long as the lines of an address may be, and as the column is.
        let text = lines(
            &[
                "Paint Both Posts And The Gates",
                "Gates Closed Until They Dry",
            ],
            72.0,
        );
        assert_eq!(ends_on(&sheet(), &text, &[]), [End::Ended]);
        assert_eq!(ends_on(&sheet(), &text, &column), [End::Full]);
    }

    #[test]
    fn an_item_begins_a_text_and_what_hangs_under_it_does_not() {
        use End::{Apart, Full};
        let item = "1. ".to_string() + &"wordy ".repeat(14);
        let mut list = lines(&[&item, "goes on", "2. Short one", "3. Last"], 72.0);
        list[1] = line("goes on", 87.0, 1.0);
        let wide = line(&"word ".repeat(18), 72.0, 40.0);
        assert_eq!(ends_on(&sheet(), &list, &[wide]), [Full, Apart, Apart]);
        // One number at a line's start may be there by chance.
        let chance = format!("{} in", "wordy ".repeat(14).trim());
        assert_eq!(ends(&[&chance, "2. of the list above"], 72.0), [Full]);
    }

    /// A bullet that is a shape is as good as one that is a letter, where it
    /// stands close before the words and nothing stands between them.
    #[test]
    fn an_item_begins_beside_a_bullet_that_is_a_shape() {
        use End::{Apart, Ended, Full};
        let long = "wordy ".repeat(14);
        let list = lines(&[&long, "goes on", "Short one", "Last"], 90.0);
        // A bullet as large as a small letter, its middle a third of the size
        // over the baseline of the line.
        let bullet = |x: f32, row: f32| {
            let middle = 110.0 + 14.0 * row - 3.5;
            ([x, middle - 2.0, x + 4.0, middle + 2.0], ())
        };
        let with = |marks: Vec<(Bounds, ())>, others: &[TextLine]| {
            let sheet = Sheet {
                marks: Shelf::new(marks),
                ..sheet()
            };
            let wide = line(&"word ".repeat(18), 72.0, 40.0);
            let others: Vec<TextLine> = others.iter().cloned().chain([wide]).collect();
            ends_on(&sheet, &list, &others)
        };
        let beside = |x: f32| [0.0, 2.0, 3.0].map(|row| bullet(x, row)).to_vec();
        assert_eq!(with(beside(78.0), &[]), [Full, Apart, Apart]);
        // None, or so far off that they are about something else.
        assert_eq!(with(vec![], &[]), [Full, Ended, Ended]);
        assert_eq!(with(beside(50.0), &[]), [Full, Ended, Ended]);
        // Those of the text before this one: its words stand between.
        let before: Vec<TextLine> = (0..4).map(|row| line("ab", 76.0, row as f32)).collect();
        assert_eq!(with(beside(70.0), &before), [Full, Ended, Ended]);
        // A box round a word, and a speck.
        let sized = |half: f32| {
            let marks = beside(78.0).into_iter().map(|([x, y, ..], ())| {
                let (x, y) = (x + 4.0 - 2.0 * half, y + 2.0);
                ([x, y - half, x + 2.0 * half, y + half], ())
            });
            marks.collect()
        };
        assert_eq!(with(sized(2.0), &[]), [Full, Apart, Apart]);
        assert_eq!(with(sized(7.0), &[]), [Full, Ended, Ended]);
        assert_eq!(with(sized(0.3), &[]), [Full, Ended, Ended]);
    }

    /// An icon beside the middle of a text, or the dots of a frame round it:
    /// taken for bullets, they cut it in two.
    #[test]
    fn what_stands_beside_a_text_is_not_always_a_bullet() {
        use End::{Apart, Full};
        // A shape as large as `size`, its middle a third of the letters' size
        // over the baseline of the row.
        let shape = |x: f32, row: f32, size: f32| {
            let middle = 110.0 + 14.0 * row - 3.5;
            let half = size / 2.0;
            ([x - half, middle - half, x + half, middle + half], ())
        };
        let ends = |texts: &[&str], marks: Vec<(Bounds, ())>| {
            let sheet = Sheet {
                marks: Shelf::new(marks),
                ..sheet()
            };
            let wide = line(&"word ".repeat(18), 72.0, 40.0);
            ends_on(&sheet, &lines(texts, 90.0), &[wide])
        };
        let full = "wordy ".repeat(14).trim().to_string();
        let full = full.as_str();
        let text = [full, full, full, "goes on"];
        let beside = |rows: &[f32]| rows.iter().map(|row| shape(80.0, *row, 9.0)).collect();
        // Beside one line of it that is not the first, or between two.
        for row in [1.0, 1.5, 2.0, 3.0] {
            assert_eq!(ends(&text, beside(&[row])), [Full; 3], "row {row}");
        }
        // Two such texts one under another, each with its own.
        let both = [full, full, "goes on", full, full, "goes on"];
        let ends_of_both = ends(&both, beside(&[1.0, 4.0]));
        assert_eq!([ends_of_both[0], ends_of_both[3]], [Full, Full]);
        // Dots all along it: close to each other, out of step with its lines,
        // and one more between each two of them.
        for apart in [0.4, 0.8, 1.05, 0.5] {
            let dots = (0..12).map(|k| shape(80.0, apart * k as f32, 3.0));
            assert_eq!(ends(&text, dots.collect()), [Full; 3], "{apart} apart");
        }

        // A list is one all the same: when it goes on from another page, when
        // it stands under a line of its own, on a picture as large as the
        // page, and with icons on a tile.
        let list = ["the rest of it", full, "goes on", "Short one"];
        assert_eq!(ends(&list, beside(&[1.0, 3.0])), [Apart, Full, Apart]);
        let short = ["What we sell:", "Pens", "Paper", "Glue"];
        assert_eq!(ends(&short, beside(&[1.0, 2.0, 3.0])), [Apart; 3]);
        // The longest line of a text is full whatever it says.
        assert_eq!(ends(&[full, "pens"], beside(&[0.0, 1.0])), [Apart]);
        // The middle of the picture is beside a bullet.
        let mut on_a_picture: Vec<_> = beside(&[1.0, 3.0]);
        on_a_picture.push(([-220.0, -180.0, 380.0, 420.0], ()));
        assert_eq!(ends(&list, on_a_picture), [Apart, Full, Apart]);
        let tiles = [1.0, 3.0].map(|row| [shape(78.0, row, 9.0), shape(78.0, row, 16.0)]);
        assert_eq!(ends(&list, tiles.concat()), [Apart, Full, Apart]);
    }

    /// A sign drawn between the words begins a line by chance; the bullet of
    /// an item that is set in with its words does not.
    #[test]
    fn a_sign_among_the_words_is_no_bullet() {
        use End::{Apart, Full};
        let full = "wordy ".repeat(14).trim().to_string();
        let sign = |row: f32| {
            let middle = 110.0 + 14.0 * row - 3.5;
            ([72.0, middle - 3.0, 78.0, middle + 3.0], ())
        };
        let ends = |above: &str| {
            let mut text = lines(&[&full, above, &full, "goes on"], 72.0);
            for row in [0, 2] {
                text[row] = line(&full, 82.0, row as f32);
            }
            let sheet = Sheet {
                marks: Shelf::new([sign(0.0), sign(2.0)]),
                ..sheet()
            };
            ends_on(&sheet, &text, &[line(&"word ".repeat(18), 72.0, 40.0)])
        };
        let filled = format!("{full} of");
        assert_eq!(ends(&filled), [Full, Full, Full]);
        assert_eq!(ends("goes on"), [Full, Apart, Full]);

        // Two lines that both begin with it, and one more between the words.
        let text = lines(&[&full, "goes on for a while"], 82.0);
        let on = |signs: Vec<(Bounds, ())>| {
            let sheet = Sheet {
                marks: Shelf::new(signs),
                ..sheet()
            };
            ends_on(&sheet, &text, &[line(&"word ".repeat(18), 72.0, 40.0)])
        };
        let ([x0, top, x1, foot], ()) = sign(1.0);
        let among = ([x0 + 45.0, top, x1 + 45.0, foot], ());
        assert_eq!(on(vec![sign(0.0), sign(1.0), among]), [Full]);
        assert_eq!(on(vec![sign(0.0), sign(1.0)]), [Apart]);
    }

    #[test]
    fn two_lines_centred_by_chance_are_no_centred_text() {
        let foot = line(&"word ".repeat(18), 72.0, 40.0);
        // A heading, and the first cell of a table under it, a little further in.
        let heading = [line("Prices", 72.0, 0.0), line("Item", 77.0, 1.0)];
        let on = |text: &[TextLine]| ends_on(&sheet(), text, std::slice::from_ref(&foot));
        assert_eq!(on(&heading), [End::Ended]);
        // In the middle of the page there is as much on either side.
        let centred = [
            line("Long words here", 262.5, 0.0),
            line("Item", 290.0, 1.0),
        ];
        assert_eq!(on(&centred), [End::Ended]);
    }

    #[test]
    fn two_cells_are_two_texts_and_a_cell_of_two_lines_is_one() {
        let column = lines(&["Work on the gate", "and both posts", "Paint"], 72.0);
        let cell = |from: f32, to: f32, row: usize| {
            let (top, foot) = (100.0 + 14.0 * from, 112.0 + 14.0 * to);
            ([72.0, top, 152.0, foot], (0, row))
        };
        let ruled = Sheet {
            cells: Rc::new(Cells {
                of_rows: Shelf::new([cell(0.0, 1.0, 1), cell(2.0, 2.0, 2)]),
                ..Cells::default()
            }),
            uprights: Shelf::new([([156.0, 90.0, 156.0, 150.0], ())]),
            ..sheet()
        };
        let ends = ends_on(&ruled, &column, &[]);
        assert_eq!(ends, [End::Full, End::Apart]);
    }

    /// What is between the lines of a text when a table has each in a row of
    /// its own, up to 250 across the page, with rules under its rows or none.
    /// What stands beside them has its lines `pitch` of theirs apart.
    fn ends_in_rows(texts: &[&str], drawn: bool, pitch: f32) -> Vec<End> {
        let rtl = texts[0].starts_with(|c: char| !c.is_ascii());
        let text = lines(texts, if rtl { 250.0 } else { 72.0 });
        let cell = |row: usize| {
            let top = 100.0 + 14.0 * row as f32;
            ([72.0, top, 250.0, top + 12.0], (0, row))
        };
        let beside: Vec<TextLine> = (0..texts.len())
            .map(|row| {
                let (word, x) = if rtl {
                    ("كلمة", 62.0)
                } else {
                    ("Side", 260.0)
                };
                line(word, x, row as f32 * pitch)
            })
            .collect();
        let sheet = Sheet {
            cells: Rc::new(Cells {
                of_rows: Shelf::new((0..texts.len()).map(cell)),
                drawn: drawn.then_some(0).into_iter().collect(),
                ..Cells::default()
            }),
            ..sheet()
        };
        let all: Vec<TextLine> = text.iter().chain(&beside).cloned().collect();
        sheet.ends(&text, &Beside::new(&all, &[]))
    }

    #[test]
    fn a_sentence_goes_on_through_what_looks_like_the_rows_of_a_table() {
        use End::{Apart, Full};
        // The second line is as short as a name.
        let english = [
            "Led a team of six, closed the books",
            "each month for the whole",
            "administration of the mills",
        ];
        assert_eq!(ends_in_rows(&english, false, 1.15), [Full, Full]);
        let arabic = [
            "قادت فريقا من ستة أشخاص وأقفلت في",
            "أربعة أيام حسابات الشركة كلها مع",
            "المراجعين وأعدت التقرير",
        ];
        assert_eq!(ends_in_rows(&arabic, false, 1.15), [Full, Full]);
        // With a rule between them they are cells, whatever they say, and so
        // they are with something at the height of each.
        for (drawn, pitch) in [(true, 1.15), (false, 1.0)] {
            assert_eq!(ends_in_rows(&english, drawn, pitch), [Apart, Apart]);
            assert_eq!(ends_in_rows(&arabic, drawn, pitch), [Apart, Apart]);
        }
        // But where a sentence ends and another begins within a line.
        let running = [
            "Led a team of six for years. Closed",
            "the books each month for the whole",
            "administration of the mills",
        ];
        assert_eq!(ends_in_rows(&running, false, 1.0), [Full, Full]);
    }

    #[test]
    fn what_looks_like_a_cell_is_one() {
        use End::Apart;
        for cells in [
            // Each a sentence of its own, as long as its column lets it be.
            [
                "Books are closed on the fourth day",
                "Suppliers are paid on the tenth day",
            ],
            // As short as names.
            ["hinges of steel, large", "pins and posts"],
            // Room was left for the next word.
            ["hinges of steel, large", "a gate"],
            // In a script without capitals one such line says nothing.
            [
                "تقفل الدفاتر في اليوم الرابع منه",
                "يدفع للموردين في اليوم العاشر",
            ],
        ] {
            for pitch in [1.0, 1.15] {
                assert_eq!(ends_in_rows(&cells, false, pitch), [Apart], "{cells:?}");
            }
        }
    }

    #[test]
    fn more_space_than_between_the_lines_parts_two_texts() {
        let mut text = lines(
            &["Yours sincerely", "Omar Saleh", "Yard Manager", "Office"],
            72.0,
        );
        for below in &mut text[2..] {
            below.y += 9.0;
        }
        assert_eq!(
            ends_on(&sheet(), &text, &[]),
            [End::Ended, End::Apart, End::Ended]
        );
    }

    #[test]
    fn boxes_are_found_by_where_they_are() {
        let shelf = Shelf::new([
            ([0.0, 50.0, 10.0, 60.0], 'b'),
            ([0.0, 0.0, 10.0, 100.0], 'a'),
            ([0.0, 70.0, 10.0, 80.0], 'c'),
            ([0.0, f32::NAN, 10.0, 80.0], 'x'),
        ]);
        let found = |at: f32| -> Vec<char> { shelf.between(at, at).map(|(_, b)| b.1).collect() };
        assert_eq!(found(55.0), ['a', 'b']);
        assert_eq!(found(75.0), ['a', 'c']);
        assert_eq!(found(120.0), Vec::<char>::new());
        // A page that asks for more than any real one is not looked through.
        shelf.looked.set(MAX_LOOKED);
        assert_eq!(found(55.0), Vec::<char>::new());
    }
}
