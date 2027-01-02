//! Tables without rules: columns of text that line up, one line under
//! another.
//!
//! What parts two columns is room no line writes in. One line alone cannot
//! tell it from a word space — "12 عبدالله" may be a number and the name in
//! the next column — so a narrow gap counts only where the file draws no
//! space in it and the lines above and below leave it open too. A text goes
//! under the column it stands over; when it stands over none it gets a
//! column of its own, and is never moved to the nearest.
use warraq_text::{PositionedGlyph, TextLine};

use super::ink::{self, Spaces, Stretch};
use super::stacked::{is_set_apart, part_headed, stand_on};
use super::titled;
use super::wraps::{
    broken_number, ends_in_hyphen, had_no_room, is_figures, rows_by_spacing, WIDEST_SPACING,
};
use super::{
    cut_line, direction_of_all, grow, line_cells, FoundTable, Ladder, LineCell, PageItem, TableCell,
};

/// Lines further apart than this many line heights end a table.
pub(super) const ROW_GAP: f32 = 2.5;
/// More columns than this are no table.
const MOST_COLUMNS: usize = 200;
/// A row's fonts past this many are not told.
const MOST_FONTS: usize = 16;
/// A gap between two columns is this much wider than one between two words of
/// the same lines, and at least this much of an em.
const WIDER: f32 = 1.25;
const LEAST: f32 = 0.3;
/// The page's width is looked at in at most this many steps.
const STEPS: usize = 4_000;
/// The least room between two columns, in the size of their letters, where one
/// text fills its own.
const CLOSE: f32 = 0.6;
/// A table close over another has at least this many rows, and there is this
/// many times the room between its rows under it, and so much more, in the
/// height of a line.
const APART: usize = 3;
const MORE: (f32, f32) = (1.25, 0.15);
/// Rows on either side of such a text that are asked where the columns are.
const ASKED: usize = 8;

/// A line that may be a row.
#[derive(Clone)]
pub(super) struct Row {
    pub line: TextLine,
    /// Its cells by its wide gaps alone.
    pub cells: Vec<LineCell>,
    /// Its texts as the file draws them, left to right, and the text of each
    /// when they lie over one another and the line cannot tell them apart.
    pub drawn: Vec<Stretch>,
    /// Its narrow gaps: between two texts drawn apart, no space between them.
    narrow: Vec<(f32, f32)>,
    apart: Option<Vec<LineCell>>,
    /// The two rules across it stands between, when they part rows: which
    /// ladder of them, and which step. Lines whose spacing says which row
    /// they are of stand on one as well.
    pub step: Option<(usize, usize)>,
    /// Whether it stands between two tables, a heading or a note, and is of
    /// neither.
    pub between: bool,
    /// Whether a table begins with it, whatever stands close over it.
    pub begins: bool,
    /// The fonts its letters are set in, each once.
    pub fonts: Vec<u32>,
    /// Whether a narrow gap of it is where others have a column begin.
    lined_up: bool,
}

/// A text of `line` read from its own glyphs.
fn alone(line: &TextLine, s: &Stretch, glyphs: &[PositionedGlyph]) -> Option<LineCell> {
    let read = ink::read(glyphs, s.glyphs());
    let text: Vec<&str> = read.iter().map(|l| l.text.trim()).collect();
    let text = text.join(" ");
    (!text.is_empty()).then(|| LineCell {
        direction: super::direction_of(&text, line.direction),
        text,
        x0: s.x0,
        x1: s.x1,
    })
}

impl Row {
    fn of(
        line: TextLine,
        own: &[&Stretch],
        glyphs: &[PositionedGlyph],
        spaces: Spaces,
        narrow: f32,
    ) -> Row {
        let cells = line_cells(&line);
        let mut own: Vec<&Stretch> = own.to_vec();
        own.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        let over = own
            .windows(2)
            .any(|w| w[0].last() - w[1].x0 > 0.3 * w[0].size.min(w[1].size));
        let apart = over.then(|| {
            // Words of one text stand close and clear of each other.
            let mut texts: Vec<Stretch> = Vec::new();
            for s in &own {
                match texts.last_mut() {
                    Some(last)
                        if s.x0 > last.last() && s.x0 - last.x1 <= ink::WORDS * last.size =>
                    {
                        last.take(s);
                    }
                    _ => texts.push((*s).clone()),
                }
            }
            texts
                .iter()
                .filter_map(|s| alone(&line, s, glyphs))
                .collect()
        });
        let size = (line.height / 1.2).max(1.0);
        let narrow = own
            .windows(2)
            .filter(|w| spaces.tell(w[0], w[1]))
            .map(|w| (w[0].x1, w[1].x0))
            .filter(|(a, b)| b - a >= narrow * size)
            .filter(|(a, b)| cells.iter().any(|c| c.x0 < *a && c.x1 > *b))
            .collect();
        Row {
            narrow,
            drawn: own.into_iter().cloned().collect(),
            line,
            cells,
            apart,
            step: None,
            between: false,
            begins: false,
            fonts: Vec::new(),
            lined_up: false,
        }
    }

    /// Whether its wide gaps alone part it.
    pub fn wide(&self) -> bool {
        self.cells.len() >= 2
    }

    /// Its wide gaps.
    fn gaps(&self) -> impl Iterator<Item = (f32, f32)> + '_ {
        self.cells.windows(2).map(|w| (w[0].x1, w[1].x0))
    }

    /// Its cells when it is cut into `count` at its widest gaps, however
    /// narrow, if those are clearly wider than the rest: between words that
    /// are apart for no space drawn, only that tells two headings from one.
    fn cut_into(&self, count: usize) -> Option<Vec<LineCell>> {
        let more = count.checked_sub(self.cells.len()).filter(|n| *n > 0)?;
        if self.apart.is_some() {
            return None;
        }
        let mut gaps: Vec<(f32, f32)> = self
            .drawn
            .windows(2)
            .map(|w| (w[0].x1, w[1].x0))
            .filter(|(a, b)| b > a && self.cells.iter().any(|c| c.x0 < *a && c.x1 > *b))
            .collect();
        gaps.sort_by(|a, b| (b.1 - b.0).total_cmp(&(a.1 - a.0)));
        let size = (self.line.height / 1.2).max(1.0);
        let least = gaps.get(more - 1).map(|(a, b)| b - a)?;
        let next = gaps.get(more).map_or(0.0, |(a, b)| b - a);
        if least < ink::NARROW.max(0.35) * size || least < 1.25 * next {
            return None;
        }
        gaps.truncate(more);
        gaps.sort_by(|a, b| a.0.total_cmp(&b.0));
        Some(self.cut_at(&gaps))
    }

    /// Where its texts stand, those set close to one another too.
    pub fn texts(&self) -> Vec<(f32, f32)> {
        let size = (self.line.height / 1.2).max(1.0);
        let mut out = Vec::new();
        for cell in &self.cells {
            let mut from = cell.x0;
            for (a, b) in &self.narrow {
                if cell.x0 < *a && cell.x1 > *b && b - a >= CLOSE * size {
                    out.push((from, *a));
                    from = *b;
                }
            }
            out.push((from, cell.x1));
        }
        out
    }

    /// Whether it is another line of the row `above` is of.
    fn goes_on(&self, above: &Row) -> bool {
        self.step.is_some() && self.step == above.step
    }

    /// Its cells, cut at those of its narrow gaps that `parts` two columns.
    pub fn cut(&self, parts: impl Fn((f32, f32)) -> bool) -> Vec<LineCell> {
        if let Some(apart) = &self.apart {
            return apart.clone();
        }
        let gaps: Vec<(f32, f32)> = self.narrow.iter().copied().filter(|g| parts(*g)).collect();
        self.cut_at(&gaps)
    }

    /// Its texts, parted at `gaps` and nowhere else.
    pub fn parted_at(&self, gaps: &[(f32, f32)]) -> Vec<LineCell> {
        let Some((first, last)) = self.cells.first().zip(self.cells.last()) else {
            return Vec::new();
        };
        let mut from = first.x0;
        let mut runs: Vec<(f32, f32)> = Vec::new();
        for (a, b) in gaps {
            runs.push((from, *a));
            from = *b;
        }
        runs.push((from, last.x1));
        cut_line(&self.line, &runs)
    }

    /// Its cells, cut at `gaps`, which go left to right.
    fn cut_at(&self, gaps: &[(f32, f32)]) -> Vec<LineCell> {
        if gaps.is_empty() {
            return self.cells.clone();
        }
        let mut runs: Vec<(f32, f32)> = Vec::new();
        for cell in &self.cells {
            let mut from = cell.x0;
            for (a, b) in gaps.iter().filter(|(a, b)| cell.x0 < *a && cell.x1 > *b) {
                runs.push((from, *a));
                from = *b;
            }
            runs.push((from, cell.x1));
        }
        cut_line(&self.line, &runs)
    }
}

/// How many lines write at, or leave open, each step across the page.
struct Across {
    from: f32,
    step: f32,
    count: Vec<usize>,
}

impl Across {
    fn over(from: f32, to: f32) -> Across {
        let step = 0.5f32.max((to - from) / STEPS as f32);
        let steps = ((to - from) / step).ceil().clamp(1.0, STEPS as f32) as usize;
        Across {
            from,
            step,
            count: vec![0; steps + 1],
        }
    }

    fn at(&self, x: f32) -> usize {
        (((x - self.from) / self.step).max(0.0) as usize).min(self.count.len() - 1)
    }

    fn add(&mut self, a: f32, b: f32) {
        let (a, b) = (self.at(a), self.at(b));
        for n in &mut self.count[a..=b.max(a)] {
            *n += 1;
        }
    }
}

/// `rows` with the gaps that a text leaves which fills its column: no wider
/// than words may stand apart where no space is drawn, as LibreOffice sets
/// Arabic, so one alone says nothing. It parts two columns where it is wider
/// than those between the words, and where most rows have a gap that begins, or
/// ends, just there, some of them a wide one. `None` when there is none.
pub(super) fn with_filled_columns(rows: &[Row]) -> Option<Vec<Row>> {
    // The gaps within its texts that say nothing by themselves.
    let untold = |row: &Row| -> Vec<(f32, f32)> {
        if row.apart.is_some() || !row.wide() {
            return Vec::new();
        }
        let gaps = row.drawn.windows(2).map(|w| (w[0].x1, w[1].x0));
        gaps.filter(|gap| gap.1 > gap.0 && !row.narrow.contains(gap))
            .filter(|(a, b)| row.cells.iter().any(|c| c.x0 < *a && c.x1 > *b))
            .collect()
    };
    let close: Vec<Vec<(f32, f32)>> = rows.iter().map(untold).collect();
    if close.iter().all(Vec::is_empty) {
        return None;
    }
    let told = |row: &Row| row.gaps().chain(row.narrow.clone()).collect::<Vec<_>>();
    let sides = |gaps: Vec<(f32, f32)>| {
        let (mut begins, mut ends): (Vec<f32>, Vec<f32>) = gaps.into_iter().unzip();
        begins.sort_by(f32::total_cmp);
        ends.sort_by(f32::total_cmp);
        [begins, ends]
    };
    let wide = sides(rows.iter().flat_map(told).collect());
    let all = sides(rows.iter().flat_map(told).chain(close.concat()).collect());
    let full = rows.iter().filter(|r| r.wide()).count();
    let (some, most) = (3.max(full.div_ceil(4)), (full * 2).div_ceil(3));
    let at_edge = |(a, b): (f32, f32)| {
        let sides = wide.iter().zip(&all).zip([a, b]);
        sides
            .into_iter()
            .any(|((wide, all), x)| ink::near(wide, x) >= some && ink::near(all, x) >= most)
    };
    let mut words: Vec<f32> = (close.iter().flatten())
        .filter(|gap| !at_edge(**gap))
        .map(|(a, b)| b - a)
        .collect();
    words.sort_by(f32::total_cmp);
    let word = words.get(words.len() / 2).copied().unwrap_or(0.0);
    let mut out: Option<Vec<Row>> = None;
    for (k, gaps) in close.iter().enumerate() {
        let size = (rows[k].line.height / 1.2).max(1.0);
        let least = (LEAST * size).max(WIDER * word);
        let found = gaps.iter().copied();
        let found: Vec<(f32, f32)> = found
            .filter(|gap| gap.1 - gap.0 >= least && at_edge(*gap))
            .collect();
        if found.is_empty() {
            continue;
        }
        let narrow = &mut out.get_or_insert_with(|| rows.to_vec())[k].narrow;
        narrow.extend(found);
        narrow.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    out
}

/// Lines one after another laid out as a table; `None` when they are not.
fn table(rows: &[Row], glyphs: &[PositionedGlyph]) -> Option<FoundTable> {
    if rows.len() < 2 {
        return None;
    }
    let parted = with_filled_columns(rows);
    let rows = parted.as_deref().unwrap_or(rows);
    let from = rows.iter().map(|r| r.line.x).fold(f32::MAX, f32::min) - 1.0;
    let to = rows
        .iter()
        .flat_map(|r| r.cells.iter().map(|c| c.x1))
        .fold(f32::MIN, f32::max)
        + 1.0;
    if !(to > from && (to - from).is_finite()) {
        return None;
    }
    // Where the lines' gaps begin and end, wide and narrow, and what they write over.
    let (mut begins, mut ends) = (Vec::new(), Vec::new());
    let mut written = Across::over(from, to);
    let (mut wide, mut narrow) = (Across::over(from, to), Across::over(from, to));
    for row in rows {
        for (a, b) in row.gaps() {
            wide.add(a, b);
        }
        for (a, b) in &row.narrow {
            narrow.add(*a, *b);
        }
        for (a, b) in row.gaps().chain(row.narrow.iter().copied()) {
            begins.push(a);
            ends.push(b);
        }
        for cell in &row.cells {
            let mut start = cell.x0;
            for (a, b) in row
                .narrow
                .iter()
                .filter(|(a, b)| cell.x0 < *a && cell.x1 > *b)
            {
                written.add(start, *a);
                start = *b;
            }
            written.add(start, cell.x1);
        }
    }
    begins.sort_by(f32::total_cmp);
    ends.sort_by(f32::total_cmp);
    // A narrow gap parts two columns when other lines have a gap that begins
    // or ends just there, and hardly a line writes across it.
    // A line that goes on a cell above it is no row to be counted.
    let full = rows.iter().filter(|r| r.wide()).count();
    let often = 3.max(full.div_ceil(3));
    let parts = |(a, b): (f32, f32)| {
        let shared = ink::near(&begins, a).max(ink::near(&ends, b)) >= often;
        (written.at(a)..=written.at(b)).any(|k| {
            // Or when several lines have a gap in the one place, or a few do
            // where nearly all the others have a wide one.
            let (few, all) = (narrow.count[k], narrow.count[k] + wide.count[k]);
            let open = full >= 5 && (few >= 3 || few == 2 && all * 5 >= full * 4);
            (shared || open) && written.count[k] <= full / 10
        })
    };
    let mut cells: Vec<Vec<LineCell>> = rows.iter().map(|r| r.cut(parts)).collect();
    // Headings set close to one another, when parted there they are as many
    // as the columns under them.
    let most = cells[1..].iter().map(Vec::len).max().unwrap_or(0);
    if cells[0].len() < most {
        let size = (rows[0].line.height / 1.2).max(1.0);
        let parted = rows[0].cut(|(a, b)| b - a >= CLOSE * size);
        if parted.len() == most {
            cells[0] = parted;
        } else if let Some(parted) = rows[0].cut_into(most) {
            cells[0] = parted;
        }
    }
    let mut bands = bands(&cells, from, to)?;
    part_touching(rows, &mut cells, &bands, glyphs);
    fuse(&mut bands, &cells);
    let mut placed: Vec<Vec<(usize, usize)>> = cells.iter().map(|c| places(c, &bands)).collect();
    if under_headings(&mut bands, &placed, &cells, rows) {
        placed = cells.iter().map(|c| places(c, &bands)).collect();
    }
    // Texts with a wide gap between them that stand over one and the same
    // column: in half of the lines, it is no column. Two lines of a form with
    // blanks to write on ("Date: ____ Place: ____") line up in nothing.
    let shared = |p: &&Vec<(usize, usize)>| p.windows(2).any(|w| w[1].0 <= w[0].1);
    if placed.iter().filter(shared).count() * 2 >= rows.len() {
        return None;
    }
    let cols = bands.len();
    if !(2..=MOST_COLUMNS).contains(&cols) || cells.iter().all(|c| is_equation(c)) {
        return None;
    }
    let mut grid: Vec<Vec<Option<TableCell>>> = Vec::with_capacity(rows.len());
    for ((row, cells), placed) in rows.iter().zip(&cells).zip(&placed) {
        let line = &row.line;
        let mut out: Vec<Option<TableCell>> = vec![
            Some(TableCell {
                text: String::new(),
                rows: 1,
                columns: 1,
                bounds: None,
            });
            cols
        ];
        for (cell, (first, last)) in cells.iter().zip(placed) {
            let bounds = [cell.x0, line.y, cell.x1, line.y + line.height];
            let Some(to) = out[*first].as_mut() else {
                continue;
            };
            // Pieces of one cell read as the line has them, not left to right.
            let whole = to.bounds.filter(|_| row.apart.is_none());
            let whole = whole.and_then(|b| cut_line(line, &[(b[0], cell.x1)]).pop());
            match whole {
                Some(whole) => to.text = whole.text,
                None => {
                    if !to.text.is_empty() {
                        to.text.push(' ');
                    }
                    to.text.push_str(&cell.text);
                }
            }
            to.bounds = grow(to.bounds, bounds);
            to.columns = to.columns.max(last - first + 1);
            for covered in &mut out[first + 1..=*last] {
                *covered = None;
            }
        }
        grid.push(out);
    }
    // How wide each column's widest text is: a line that wide was broken there.
    let mut widest = vec![0.0f32; cols];
    for (c, cell) in grid.iter().flat_map(|row| row.iter().enumerate()) {
        if let Some((cell, [x0, _, x1, _])) = cell.as_ref().and_then(|c| Some((c, c.bounds?))) {
            if cell.columns == 1 {
                widest[c] = widest[c].max(x1 - x0);
            }
        }
    }
    let wrapped = wrapped(rows, &grid, &widest);
    let mut places: Vec<(f32, f32)> = rows.iter().map(|r| (r.line.y, r.line.height)).collect();
    for k in (1..rows.len()).rev() {
        let goes_on = rows[k].goes_on(&rows[k - 1]) || wrapped[k];
        if goes_on && goes_under(&grid[k - 1], &grid[k]) {
            let lower = grid.remove(k);
            for (c, lower) in lower.into_iter().enumerate() {
                let over = grid[k - 1][..=c].iter_mut().rev().find_map(Option::as_mut);
                if let (Some(upper), Some(lower)) = (over, lower) {
                    take_below(upper, lower, widest[c]);
                }
            }
            let (y, height) = places.remove(k);
            places[k - 1].1 = y + height - places[k - 1].0;
        }
    }
    // The lines of one row alone are no table.
    if grid.len() < 2 {
        return None;
    }
    let direction = direction_of_all(cells.iter().flatten().map(|c| c.text.as_str()));
    let mut widths: Vec<f32> = bands.windows(2).map(|w| w[1].0 - w[0].0).collect();
    widths.push(bands[cols - 1].1 - bands[cols - 1].0);
    // A row reaches down to the next; the last, to the foot of its line.
    let heights = places
        .iter()
        .enumerate()
        .map(|(k, (y, height))| match places.get(k + 1) {
            Some(next) => (next.0 - y).max(*height),
            None => *height,
        })
        .collect();
    Some(FoundTable {
        top: rows[0].line.y,
        left: bands[0].0,
        widths,
        heights,
        grid,
        direction,
        ruled: false,
        placed: true,
    })
}

/// Which lines go on the cells above them in a table whose rows stand as
/// close as its lines. A line that fills few columns is the end of the row
/// over it, or the beginning of the one under it where cells stand at the
/// foot of their row, as Excel sets them: each text set as the one it goes on
/// with and wrapped there for want of room. All such lines must be the one,
/// or all the other, or none is taken for either.
fn wrapped(rows: &[Row], grid: &[Vec<Option<TableCell>>], widest: &[f32]) -> Vec<bool> {
    let none = vec![false; grid.len()];
    let filled = |r: usize| {
        let texts = grid[r].iter().enumerate();
        texts.filter_map(|(c, cell)| {
            let cell = cell.as_ref().filter(|cell| !cell.text.is_empty())?;
            Some((c, cell, cell.bounds?))
        })
    };
    let most = (0..grid.len())
        .map(|r| filled(r).count())
        .max()
        .unwrap_or(0);
    if most < 3 {
        return none;
    }
    let few: Vec<usize> = (1..grid.len())
        .filter(|r| rows[*r].step.is_none() && filled(*r).count() * 2 <= most)
        .collect();
    // One line alone is told by nothing, but for titles of several lines, and
    // then it is a name: the title of a part stands so right under the titles,
    // or about the middle of the table.
    let titles = rows.windows(2).any(|w| w[1].goes_on(&w[0]));
    let at_side = |r: usize| filled(r).all(|(c, ..)| c == 0 || c + 1 == grid[r].len());
    match few.as_slice() {
        [] => return none,
        [one] if !titles || rows[one - 1].step.is_some() || !at_side(*one) => return none,
        _ => {}
    }
    // The title of a part of the table stands as far under a row as the
    // next row does, or is set in other letters.
    let near = |r: usize| {
        let (over, own) = (&rows[r - 1], &rows[r]);
        let down = own.line.y - over.line.y + (own.line.height - over.line.height) / 1.2;
        !is_set_apart(own, over)
            && down <= WIDEST_SPACING * own.line.height.max(over.line.height) / 1.2
    };
    // Whether each text of `few`, one of the lines `r - 1` and `r`, goes on
    // in the other one.
    let goes_on = |r: usize, few: usize| {
        filled(few).all(|(c, ..)| {
            let over = filled(r - 1).find(|t| t.0 == c);
            let under = filled(r).find(|t| t.0 == c);
            over.zip(under).is_some_and(|((_, over, a), (_, cell, b))| {
                let set = (a[0] - b[0]).abs() <= 1.0
                    || (a[2] - b[2]).abs() <= 1.0
                    || (a[0] + a[2] - b[0] - b[2]).abs() <= 2.0;
                // Words do not go on a number, or the title of a part would.
                let broken = if is_figures(&over.text) {
                    broken_number(&over.text, &cell.text, true).is_some()
                } else {
                    had_no_room(a[2] - a[0], b[2] - b[0], &cell.text, widest[c])
                };
                cell.columns == 1 && over.columns == 1 && set && broken
            })
        })
    };
    let after = |r: usize| r + 1 < rows.len() && rows[r + 1].step.is_none() && near(r + 1);
    let ends = few.iter().all(|r| near(*r) && goes_on(*r, *r));
    let begins = few.iter().all(|r| after(*r) && goes_on(*r + 1, *r));
    // A name stands a little nearer to the row it is of: cells at the foot of
    // their row are nearer to the next one. Word sets its rows as close as the
    // lines, or is off by a hair.
    let nearer = nearer_side(rows, &few);
    // Where that says nothing either, small letters do, and the title of a
    // part from the beginning of a row: "Water" over "pumps", not over "Pumps",
    // nor over "pumps" where every row begins so.
    let small = |r: usize, of: usize| {
        let mut own = filled(of).filter(|t| filled(r).any(|f| f.0 == t.0));
        own.all(|(_, cell, _)| cell.text.chars().next().is_some_and(char::is_lowercase))
    };
    let of_few = |r: usize| few.binary_search(&r).is_ok();
    let alone = |r: &usize| !of_few(*r) && !of_few(r - 1) && rows[*r].step.is_none();
    let others = || (1..grid.len()).filter(alone);
    let small_others = others().filter(|r| small(few[0], *r)).count();
    let told =
        begins && few.iter().all(|r| small(*r, *r + 1)) && small_others * 4 <= others().count();
    let mut out = none;
    match nearer {
        Some(Side::Under) if begins => few.iter().for_each(|r| out[*r + 1] = true),
        None if told => few.iter().for_each(|r| out[*r + 1] = true),
        // As Word and web pages set it, where nothing tells.
        None | Some(Side::Over) if ends => few.iter().for_each(|r| out[*r] = true),
        _ => {}
    }
    out
}

/// Where the row is that a line goes on with.
enum Side {
    Over,
    Under,
}

/// Which side the lines `few` are nearer to, by more than a hair: half of them
/// at least, lines under each other counted once.
fn nearer_side(rows: &[Row], few: &[usize]) -> Option<Side> {
    /// In ems: LibreOffice rounds the lines of a Word table to 0.3 of a point.
    const HAIR: f32 = 0.035;
    let down = |r: usize| {
        let baseline = |r: &Row| r.line.y + r.line.height / 1.2;
        let (over, own) = (rows.get(r.checked_sub(1)?)?, rows.get(r)?);
        let size = own.line.height.max(over.line.height) / 1.2;
        let down = (baseline(own) - baseline(over)) / size;
        (own.step.is_none() && down.is_finite()).then_some(down)
    };
    let is_few = |r: usize| few.binary_search(&r).is_ok();
    let first = few.iter().copied().filter(|r| !is_few(r - 1));
    let mut more: Vec<f32> = first
        .filter_map(|r| {
            let last = (r..).take_while(|r| is_few(*r)).last()?;
            Some(down(r)? - down(last + 1)?)
        })
        .collect();
    more.sort_by(f32::total_cmp);
    match *more.get(more.len() / 2)? {
        more if more > HAIR => Some(Side::Under),
        more if more < -HAIR => Some(Side::Over),
        _ => None,
    }
}

/// Whether each text of `lower`, the next line of a row, goes on one cell of
/// the line above it.
fn goes_under(upper: &[Option<TableCell>], lower: &[Option<TableCell>]) -> bool {
    lower.iter().enumerate().all(|(c, cell)| {
        let Some(cell) = cell.as_ref().filter(|c| !c.text.is_empty()) else {
            return true;
        };
        upper[c + 1..(c + cell.columns).min(upper.len())]
            .iter()
            .flatten()
            .all(|u| u.text.is_empty())
    })
}

/// `lower`, the next line of the same cell, made part of it; `widest` is how
/// wide its column's texts get.
fn take_below(cell: &mut TableCell, lower: TableCell, widest: f32) {
    if lower.text.is_empty() {
        return;
    }
    let last = cell.text.split(' ').next_back().unwrap_or("");
    let full = cell
        .bounds
        .is_some_and(|b| b[2] - b[0] >= widest - 0.5 * (b[3] - b[1]));
    match broken_number(last, &lower.text, full).filter(|_| last == cell.text) {
        Some(whole) => cell.text = whole,
        None => {
            if !cell.text.is_empty() && !ends_in_hyphen(&cell.text, &lower.text) {
                cell.text.push(' ');
            }
            cell.text.push_str(&lower.text);
        }
    }
    if let Some(bounds) = lower.bounds {
        cell.bounds = grow(cell.bounds, bounds);
    }
}

/// Whether a line is "this = that", which is no row of a table.
fn is_equation(cells: &[LineCell]) -> bool {
    cells
        .iter()
        .flat_map(|c| c.text.split_whitespace())
        .filter(|word| *word == "=")
        .count()
        == 1
}

/// A text that reaches over its column and touches the next one's, parted
/// from it where the columns' other texts begin or end.
fn part_touching(
    rows: &[Row],
    cells: &mut [Vec<LineCell>],
    bands: &[(f32, f32)],
    glyphs: &[PositionedGlyph],
) {
    let (mut starts, mut ends): (Vec<Vec<f32>>, Vec<Vec<f32>>) =
        (vec![Vec::new(); bands.len()], vec![Vec::new(); bands.len()]);
    let mut wide: Vec<(usize, usize)> = Vec::new();
    for (r, row) in cells.iter().enumerate() {
        for (k, cell) in row.iter().enumerate() {
            match over(cell, bands)[..] {
                [band] => {
                    starts[band].push(cell.x0);
                    ends[band].push(cell.x1);
                }
                _ => wide.push((r, k)),
            }
        }
    }
    if wide.is_empty() {
        return;
    }
    let shared =
        |of: Vec<Vec<f32>>| -> Vec<f32> { of.into_iter().filter_map(ink::shared_edge).collect() };
    let (starts, ends) = (shared(starts), shared(ends));
    // From the last, so that the places before it stay as they are.
    for (r, k) in wide.into_iter().rev() {
        let cell = &cells[r][k];
        let mut runs: Vec<(f32, f32)> = Vec::new();
        let mut seams: Vec<(f32, f32)> = Vec::new();
        let mut texts: Vec<Stretch> = Vec::new();
        let mut over_each_other = false;
        let mut from = cell.x0;
        for s in &rows[r].drawn {
            if s.x0 < cell.x0 - 0.5 || s.x1 > cell.x1 + 0.5 {
                continue;
            }
            let parts = s.clone().split_at_columns(&starts, &ends, false);
            seams.extend(parts.windows(2).map(|w| (w[0].x1, w[1].x0)));
            over_each_other |= seams.last().is_some_and(|(a, b)| parts.len() > 1 && a > b);
            texts.extend(parts);
        }
        if over_each_other {
            // The line's letters lie among each other: each text is read alone.
            let line = &rows[r].line;
            let parts: Vec<LineCell> = texts
                .iter()
                .filter_map(|s| alone(line, s, glyphs))
                .collect();
            cells[r].splice(k..=k, parts);
            continue;
        }
        // And at a narrow gap with a column of its own on either side.
        let band = |x0: f32, x1: f32| {
            let part = LineCell {
                x0,
                x1,
                ..cell.clone()
            };
            over(&part, bands)
        };
        for (a, b) in rows[r]
            .narrow
            .iter()
            .filter(|(a, b)| cell.x0 < *a && cell.x1 > *b)
        {
            if let (Some(l), Some(r)) = (band(cell.x0, *a).last(), band(*b, cell.x1).first()) {
                if l < r {
                    seams.push((*a, *b));
                }
            }
        }
        seams.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (a, b) in seams {
            runs.push((from, a));
            from = b;
        }
        if !runs.is_empty() && rows[r].apart.is_none() {
            runs.push((from, cell.x1));
            let parts = cut_line(&rows[r].line, &runs);
            cells[r].splice(k..=k, parts);
        }
    }
}

/// The columns: where the fuller lines write, parted by the room they leave.
/// A few lines may write across that room (a total, a long name).
pub(super) fn bands(cells: &[Vec<LineCell>], from: f32, to: f32) -> Option<Vec<(f32, f32)>> {
    let most = cells.iter().map(Vec::len).max()?;
    let full: Vec<&Vec<LineCell>> = cells
        .iter()
        .filter(|c| c.len() >= 2.max(most.div_ceil(2)))
        .collect();
    let few = match full.len() {
        0..=3 => 0,
        4..=9 => 1,
        n => n / 10,
    };
    let mut written = Across::over(from, to);
    for cell in full.iter().copied().flatten() {
        written.add(cell.x0, cell.x1);
    }
    let mut bands: Vec<(f32, f32)> = Vec::new();
    let mut start: Option<usize> = None;
    for k in 0..=written.count.len() {
        let inside = written.count.get(k).is_some_and(|n| *n > few);
        match (inside, start) {
            (true, None) => start = Some(k),
            (false, Some(s)) => {
                let x = |k: usize| written.from + k as f32 * written.step;
                bands.push((x(s), x(k)));
                start = None;
            }
            _ => {}
        }
    }
    // Text over no column stands in one of its own.
    let mut alone: Vec<(f32, f32)> = full
        .iter()
        .copied()
        .flatten()
        .map(|c| (c.x0, c.x1))
        .filter(|(a, b)| !bands.iter().any(|(x, y)| a < y && b > x))
        .collect();
    alone.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (a, b) in alone {
        match bands.last_mut().filter(|_| start.is_some()) {
            Some(last) if a < last.1 => last.1 = last.1.max(b),
            _ => bands.push((a, b)),
        }
        // From here on the last band is one of these.
        start = Some(0);
    }
    bands.sort_by(|a, b| a.0.total_cmp(&b.0));
    (bands.len() >= 2 && bands.len() <= MOST_COLUMNS).then_some(bands)
}

/// The bands `cell` stands over: the first and the last.
fn over(cell: &LineCell, bands: &[(f32, f32)]) -> Vec<usize> {
    let share = |(a, b): &(f32, f32)| cell.x1.min(*b) - cell.x0.max(*a);
    let over: Vec<usize> = (0..bands.len())
        .filter(|k| {
            let (a, b) = bands[*k];
            share(&bands[*k]) > 0.3 * (b - a).min(cell.x1 - cell.x0).max(0.5)
        })
        .collect();
    if !over.is_empty() {
        return over;
    }
    // Barely over one, or between two: the one it shares most with, else
    // the nearest. (Every text of a full line is over one: see `bands`.)
    let away = |k: &usize| {
        let (a, b) = bands[*k];
        (a - cell.x1).max(cell.x0 - b)
    };
    (0..bands.len())
        .min_by(|a, b| away(a).total_cmp(&away(b)))
        .into_iter()
        .collect()
}

/// Two neighbouring bands that more lines write across than write in both
/// of are one column.
fn fuse(bands: &mut Vec<(f32, f32)>, cells: &[Vec<LineCell>]) {
    let mut across = vec![0usize; bands.len()];
    let mut both = vec![0usize; bands.len()];
    for row in cells {
        let mut holds = vec![false; bands.len()];
        let mut joined = vec![false; bands.len()];
        for cell in row {
            let over = over(cell, bands);
            if let (Some(a), Some(b)) = (over.first(), over.last()) {
                holds[*a..=*b].fill(true);
                joined[*a..*b].fill(true);
            }
        }
        for k in 1..bands.len() {
            across[k - 1] += usize::from(joined[k - 1]);
            both[k - 1] += usize::from(!joined[k - 1] && holds[k - 1] && holds[k]);
        }
    }
    let mut out: Vec<(f32, f32)> = Vec::with_capacity(bands.len());
    for (k, band) in bands.iter().enumerate() {
        match out.last_mut() {
            Some(last) if across[k - 1] > both[k - 1] => last.1 = band.1,
            _ => out.push(*band),
        }
    }
    *bands = out;
}

/// The columns each cell of a line takes, first and last. A cell over
/// several takes them all, unless another text of the line stands in one.
fn places(cells: &[LineCell], bands: &[(f32, f32)]) -> Vec<(usize, usize)> {
    let over: Vec<Vec<usize>> = cells.iter().map(|c| over(c, bands)).collect();
    let share = |cell: &LineCell, k: usize| cell.x1.min(bands[k].1) - cell.x0.max(bands[k].0);
    let mut held = vec![false; bands.len()];
    for own in over.iter().filter(|o| o.len() == 1) {
        held[own[0]] = true;
    }
    cells
        .iter()
        .zip(over)
        .map(|(cell, own)| {
            if own.len() == 1 {
                return (own[0], own[0]);
            }
            let free = |k: &usize| !held[*k];
            let best = own
                .iter()
                .copied()
                .filter(free)
                .max_by(|a, b| share(cell, *a).total_cmp(&share(cell, *b)))
                .or(own.first().copied())
                .unwrap_or(0);
            let (mut first, mut last) = (best, best);
            while first > 0 && own.contains(&(first - 1)) && !held[first - 1] {
                first -= 1;
            }
            while own.contains(&(last + 1)) && !held[last + 1] {
                last += 1;
            }
            for k in &mut held[first..=last] {
                *k = true;
            }
            (first, last)
        })
        .collect()
}

/// Most bands without a heading that are looked at together.
const MOST_UNHEADED: usize = 12;

/// A column's texts may be set at both its sides — the heading at one and
/// the figures at the other, an Arabic name at the right and an English one
/// at the left — and then come out as bands of their own, one of them with
/// a heading over it. Bands side by side are one column when no line has
/// text in two of them and one heading stands over them all; and they are
/// taken so only where that can be read in one way.
fn under_headings(
    bands: &mut Vec<(f32, f32)>,
    placed: &[Vec<(usize, usize)>],
    cells: &[Vec<LineCell>],
    rows: &[Row],
) -> bool {
    // Words over figures: a heading, and not the first of the rows.
    let digits = |c: &LineCell| {
        c.text.chars().any(char::is_numeric) && !c.text.chars().any(char::is_alphabetic)
    };
    let Some((first, rest)) = cells.split_first() else {
        return false;
    };
    if first.len() < 2 || first.iter().any(digits) || !rest.iter().flatten().any(digits) {
        return false;
    }
    let count = bands.len();
    let mut headed = vec![false; count];
    let mut filled = vec![0usize; count];
    // Whether some line has text in both of two bands.
    let mut together = vec![vec![false; count]; count];
    // What each row holds, all its lines together.
    let mut held: Vec<Vec<usize>> = Vec::new();
    for (r, row) in placed.iter().enumerate() {
        let holds = row.iter().flat_map(|(a, b)| *a..=*b);
        match held.last_mut() {
            Some(last) if rows[r].goes_on(&rows[r - 1]) => last.extend(holds),
            _ => held.push(holds.collect()),
        }
    }
    for (r, mut holds) in held.into_iter().enumerate() {
        holds.sort_unstable();
        holds.dedup();
        if r == 0 {
            holds.iter().for_each(|k| headed[*k] = true);
            continue;
        }
        for a in &holds {
            filled[*a] += 1;
            for b in &holds {
                together[*a][*b] = true;
            }
        }
    }
    let unheaded: Vec<usize> = (0..count).filter(|k| !headed[*k]).collect();
    if unheaded.is_empty() || unheaded.len() > MOST_UNHEADED {
        return false;
    }
    // Each goes to the heading on its left or on its right, past only
    // others without one.
    // The way that leaves the fewest headings over nothing, if it is one.
    let mut answer: Option<(usize, bool, Vec<usize>)> = None;
    for choice in 0..1u32 << unheaded.len() {
        let mut home: Vec<usize> = (0..count).collect();
        let fits = unheaded.iter().enumerate().all(|(n, k)| {
            let to = if choice >> n & 1 == 0 {
                (0..*k).rev().find(|h| headed[*h])
            } else {
                (k + 1..count).find(|h| headed[*h])
            };
            to.is_some_and(|to| {
                home[*k] = to;
                // Those between go to the same one.
                (to.min(*k) + 1..to.max(*k)).all(|b| {
                    let bit = unheaded.iter().position(|u| *u == b);
                    bit.is_some_and(|bit| (choice >> bit & 1) == (choice >> n & 1))
                })
            })
        });
        let alone = |a: usize| (0..count).all(|b| b == a || home[a] != home[b] || !together[a][b]);
        if !fits || !(0..count).all(alone) {
            continue;
        }
        let empty = (0..count)
            .filter(|k| headed[*k] && filled[*k] == 0)
            .filter(|h| !unheaded.iter().any(|k| home[*k] == *h))
            .count();
        match &mut answer {
            Some((least, _, _)) if *least < empty => {}
            Some((least, only, _)) if *least == empty => *only = false,
            _ => answer = Some((empty, true, home)),
        }
    }
    let Some((_, true, home)) = answer else {
        return false;
    };
    let mut out: Vec<(f32, f32)> = Vec::with_capacity(count);
    for (k, band) in bands.iter().enumerate() {
        match out.last_mut() {
            Some(last) if home[k] == home[k - 1] => last.1 = band.1,
            _ => out.push(*band),
        }
    }
    *bands = out;
    true
}

/// Takes into `run` those of `ones`, the lines of one text after it, that go
/// on cells of its last row, and says how many: with them the table has no
/// more rows than without.
fn ends_with(run: &mut Vec<Row>, ones: &[Row], glyphs: &[PositionedGlyph]) -> usize {
    let Some(rows) = table(run, glyphs).map(|t| t.grid.len()) else {
        return 0;
    };
    let from = run.len();
    for n in (1..=ones.len()).rev() {
        run.extend_from_slice(&ones[..n]);
        if table(run, glyphs).is_some_and(|t| t.grid.len() == rows) {
            return n;
        }
        run.truncate(from);
    }
    0
}

/// Whether `rows[at]`, lines of one text between lines of several, are of
/// their table with one cell filled: each stands over one column. Of three
/// columns or more: two are as likely a page of prose set in two.
fn sits_in(rows: &[Row], at: std::ops::Range<usize>, glyphs: &[PositionedGlyph]) -> bool {
    let Some(whole) = table(rows, glyphs) else {
        return false;
    };
    // Those that go on the cell above them are in its row by now.
    let one = |t: &FoundTable, at: std::ops::Range<usize>| {
        t.grid.len() < rows.len()
            || t.grid[at].iter().all(|row| {
                let mut cells = row.iter().flatten().filter(|c| !c.text.is_empty());
                cells.all(|c| c.columns == 1)
            })
    };
    let before = table(&rows[..at.start], glyphs).map_or(0, |t| t.widths.len());
    whole.widths.len() >= before.max(3) && one(&whole, at)
}

fn as_line(line: TextLine, cells: Vec<LineCell>) -> PageItem {
    PageItem::Line {
        y: line.y,
        text: line.text.trim().to_string(),
        direction: line.direction,
        cells,
    }
}

/// Makes one row of each run of lines that are the titles of columns, as
/// steps of ladders numbered from `next` on. Gives the number after them.
fn head(rows: &mut [Row], mut next: usize) -> usize {
    let mut from = 0;
    while from < rows.len() {
        let near = |a: &Row, b: &Row| {
            let gap = b.line.y - (a.line.y + a.line.height);
            a.step.is_none()
                && b.step.is_none()
                && !(a.between || b.between || b.begins)
                && gap <= ROW_GAP * a.line.height.max(b.line.height)
        };
        let more = rows[from..].windows(2).take_while(|w| near(&w[0], &w[1]));
        let to = from + 1 + more.count();
        for titles in titled::titles(&rows[from..to]) {
            let at = from + titles.lines.start..from + titles.lines.end;
            for (row, cells) in rows[at.clone()].iter_mut().zip(titles.cells) {
                row.cells = cells;
                row.step = Some((next, 0));
            }
            rows[at.start].begins = at.start > from;
            next += 1;
        }
        from = to;
    }
    next
}

/// Tells the lines no rules part which row they are of, where their spacing
/// does, as steps of ladders numbered from the end of `titles` on, which are
/// those of the rows of titles.
fn space_out(rows: &mut [Row], titles: std::ops::Range<usize>) {
    let mut next = titles.end;
    let mut from = 0;
    while from < rows.len() {
        let near = |a: &Row, b: &Row| {
            let gap = b.line.y - (a.line.y + a.line.height);
            !a.step.is_some_and(|s| titles.contains(&s.0))
                && b.step.is_none()
                && !a.between
                && !b.between
                && !b.begins
                && gap <= ROW_GAP * a.line.height.max(b.line.height)
        };
        let more = rows[from..].windows(2).take_while(|w| near(&w[0], &w[1]));
        let to = from + 1 + more.count();
        if rows[from].step.is_none() && !rows[from].between {
            if let Some(found) = rows_by_spacing(&rows[from..to]) {
                let mut before = None;
                for (row, of) in rows[from..to].iter_mut().zip(found) {
                    // A line of no table parts two.
                    next += usize::from(of.is_none() && before.is_some());
                    row.step = of.map(|k| (next, k));
                    before = of;
                }
                next += 1;
            }
        }
        from = to;
    }
}

/// Whether a row whose texts stand close to each other is one of the same table
/// as those above or below it: its longest text leaves little room before the
/// next column, and that begins, or the text before it ends, where theirs do.
/// "direct manager" filled its column, and its row was read as one text.
fn lines_up<'a>(row: &Row, others: impl Iterator<Item = &'a Row>) -> bool {
    let size = (row.line.height / 1.2).max(1.0);
    let own: Vec<(f32, f32)> = (row.narrow.iter().copied())
        .filter(|(a, b)| b - a >= CLOSE * size)
        .collect();
    if own.is_empty() {
        return false;
    }
    let (mut begins, mut ends): (Vec<f32>, Vec<f32>) = others.flat_map(Row::gaps).unzip();
    begins.sort_by(f32::total_cmp);
    ends.sort_by(f32::total_cmp);
    (own.iter()).any(|(a, b)| ink::near(&begins, *a).max(ink::near(&ends, *b)) >= 2)
}

/// The table these rows are, if they are enough to tell: two with a line of one
/// text between them are too few.
fn told(run: &[Row], glyphs: &[PositionedGlyph]) -> Option<FoundTable> {
    let sure = |r: &Row| r.wide() || r.lined_up || r.step.is_some();
    let enough = run.iter().all(sure) || run.iter().filter(|r| r.wide()).count() >= 3;
    enough.then(|| table(run, glyphs)).flatten()
}

/// The table these rows are, or each as a line. With a row in it that only
/// lines up it may be none, and what is over that row and what is under it
/// each be one still.
fn one_by_one(run: Vec<Row>, glyphs: &[PositionedGlyph]) -> Vec<PageItem> {
    if let Some(table) = told(&run, glyphs) {
        return vec![PageItem::Table(table)];
    }
    let mut items = Vec::new();
    let mut part: Vec<Row> = Vec::new();
    let some = run.iter().any(|r| r.lined_up);
    let close = |part: &mut Vec<Row>, items: &mut Vec<PageItem>| {
        match told(part, glyphs).filter(|_| some) {
            Some(table) => items.push(PageItem::Table(table)),
            None => items.extend(part.drain(..).map(|r| as_line(r.line, r.cells))),
        }
        part.clear();
    };
    for row in run {
        if row.lined_up {
            close(&mut part, &mut items);
            items.push(as_line(row.line, row.cells));
        } else {
            part.push(row);
        }
    }
    close(&mut part, &mut items);
    items
}

/// What these rows are, near each other as they stand. Tables close under one
/// another, each with columns of its own, make none together, or one in which
/// rows are taken for the second lines of others: they are parted where there
/// is more room than between the rows over it and each side is a table alone.
/// Of a page with three of them, the words of every column were one text.
fn told_apart(run: Vec<Row>, glyphs: &[PositionedGlyph]) -> Vec<PageItem> {
    let parts = by_room(&run);
    let whole = told(&run, glyphs);
    let alone: Vec<Option<(usize, usize)>> = match parts.len() {
        0..=1 => vec![],
        _ => (parts.iter())
            .map(|part| told(&run[part.clone()], glyphs))
            .map(|table| table.map(|t| (t.grid.len(), t.widths.len())))
            .collect(),
    };
    if let Some(whole) = whole {
        // A row taken for the second line of another, or two columns for one.
        let all: Option<Vec<(usize, usize)>> = alone.iter().copied().collect();
        let lost = all.is_some_and(|parts| {
            parts.iter().map(|p| p.0).sum::<usize>() > whole.grid.len()
                || parts.iter().any(|p| p.1 > whole.widths.len())
        });
        if !lost {
            return vec![PageItem::Table(whole)];
        }
    }
    let mut items = Vec::new();
    let mut rest = run;
    for k in (1..alone.len()).rev() {
        if alone[k - 1].is_some() && alone[k].is_some() {
            items.push(one_by_one(rest.split_off(parts[k].start), glyphs));
        }
    }
    items.push(one_by_one(rest, glyphs));
    items.into_iter().rev().flatten().collect()
}

/// The rows parted where there is clearly more room than between those over it.
fn by_room(rows: &[Row]) -> Vec<std::ops::Range<usize>> {
    let mut parts = Vec::new();
    let (mut from, mut most) = (0, 0.0f32);
    for (k, pair) in rows.windows(2).enumerate() {
        let (above, below) = (&pair[0].line, &pair[1].line);
        let room = below.y - (above.y + above.height);
        let of_one = pair[1].goes_on(&pair[0]);
        let more = room > MORE.0 * most && room > most + MORE.1 * below.height;
        if more && !of_one && k + 1 - from >= APART {
            parts.push(from..k + 1);
            (from, most) = (k + 1, 0.0);
        } else {
            most = most.max(room);
        }
    }
    parts.push(from..rows.len());
    parts
}

/// Lines outside every ruled table: runs of lines of several cells, close
/// together, are tables; everything else is a line.
pub(super) fn items(
    lines: Vec<TextLine>,
    stretches: &[&Stretch],
    glyphs: &[PositionedGlyph],
    ladders: &[Ladder],
) -> Vec<PageItem> {
    let mut own: Vec<Vec<&Stretch>> = vec![Vec::new(); lines.len()];
    // Without drawn spaces a narrow gap says nothing.
    let spaces = Spaces::of(glyphs);
    // More than the letters of one text stand apart.
    let narrow = ink::NARROW.max(ink::apart(glyphs).0 + 0.02);
    if spaces.any() {
        let homes = ink::homes(
            &lines,
            stretches.iter().map(|s| (s.middle(), s.baseline, s.size)),
        );
        for (s, home) in stretches.iter().zip(homes) {
            if let Some(line) = home {
                own[line].push(s);
            }
        }
    }
    let mut items: Vec<PageItem> = Vec::new();
    let flush = |run: &mut Vec<Row>, items: &mut Vec<PageItem>| {
        let found = told_apart(std::mem::take(run), glyphs);
        items.extend(found);
    };
    let near =
        |a: &TextLine, b: &TextLine| b.y - (a.y + a.height) <= ROW_GAP * a.height.max(b.height);
    let mut run: Vec<Row> = Vec::new();
    let homes = ink::lines_of(&lines, glyphs);
    let mut rows: Vec<Row> = lines
        .into_iter()
        .zip(own)
        .map(|(line, own)| Row::of(line, &own, glyphs, spaces, narrow))
        .collect();
    for (glyph, home) in glyphs.iter().zip(homes) {
        if let Some(row) = home.and_then(|k| rows.get_mut(k)) {
            let blank = glyph.text.as_ref().is_some_and(|t| t.trim().is_empty());
            if !blank && row.fonts.len() < MOST_FONTS && !row.fonts.contains(&glyph.font) {
                row.fonts.push(glyph.font);
            }
        }
    }
    let next = stand_on(&mut rows, ladders);
    let titles = next..head(&mut rows, next);
    part_headed(&mut rows);
    space_out(&mut rows, titles.clone());
    let mut rows = std::collections::VecDeque::from(rows);
    while let Some(mut row) = rows.pop_front() {
        if row.between {
            flush(&mut run, &mut items);
            items.push(as_line(row.line, row.cells));
            continue;
        }
        // Between the rules of one table every line is of it.
        let ladder = |r: &Row| r.step.map(|s| s.0);
        let last = run.last().and_then(ladder);
        if row.step.is_some()
            && !row.begins
            && (last == ladder(&row) || run.last().is_none_or(|l| near(&l.line, &row.line)))
        {
            run.push(row);
            continue;
        }
        if row.begins || run.last().is_some_and(|last| !near(&last.line, &row.line)) {
            flush(&mut run, &mut items);
            // The first line of the next table, also where it has one text.
            if row.step.is_some() {
                run.push(row);
                continue;
            }
        }
        // A row whose texts all stand close to each other is one all the same,
        // under rows of about as many.
        let most = run.iter().map(|r| r.cells.len()).max().unwrap_or(0);
        let close =
            run.len() >= 3 && row.narrow.len() >= 2 && (row.narrow.len() + 1) * 3 >= most * 2;
        row.lined_up = !row.wide() && !close && {
            let mut before = &row.line;
            let below = rows.iter().take(ASKED).take_while(|next| {
                let of_it = next.step.is_none() && !next.between && !next.begins;
                let on = of_it && near(before, &next.line);
                before = &next.line;
                on
            });
            lines_up(&row, run.iter().rev().take(ASKED).chain(below))
        };
        if row.wide() || close || row.lined_up {
            run.push(row);
            continue;
        }
        // Lines of one text, in a table that goes on below.
        if !run.is_empty() && run.len() <= super::MAX_GRID.0 {
            let mut before = &row.line;
            let more = rows
                .iter()
                .take(super::wraps::MOST_LINES)
                .take_while(|next| {
                    let close = near(before, &next.line) && next.step.is_none() && !next.between;
                    before = &next.line;
                    close && !next.wide()
                });
            let more = more.count();
            let last = more.checked_sub(1).map_or(&row, |k| &rows[k]);
            let goes_on = rows.get(more).is_some_and(|next| {
                let titles = next.begins && next.step.is_some_and(|s| titles.contains(&s.0));
                next.wide() && !next.between && !titles && near(&last.line, &next.line)
            });
            if goes_on {
                let at = run.len()..run.len() + more + 1;
                run.push(row);
                run.extend(rows.drain(..more + 1));
                if sits_in(&run, at.clone(), glyphs) {
                    continue;
                }
                let next = run.pop();
                let ones: Vec<Row> = run.drain(at).collect();
                flush(&mut run, &mut items);
                items.extend(ones.into_iter().map(|r| as_line(r.line, r.cells)));
                run.extend(next);
                continue;
            }
            // Or the last row's, each broken in the cell above it.
            let ones: Vec<Row> = std::iter::once(row).chain(rows.drain(..more)).collect();
            let taken = ends_with(&mut run, &ones, glyphs);
            flush(&mut run, &mut items);
            let after = ones.into_iter().skip(taken);
            items.extend(after.map(|r| as_line(r.line, r.cells)));
            continue;
        }
        flush(&mut run, &mut items);
        items.push(as_line(row.line, row.cells));
    }
    flush(&mut run, &mut items);
    items
}
