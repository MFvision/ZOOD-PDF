//! Titles of columns that run over several lines where the rows under them
//! stand as close as those lines do: an Excel sheet without grid lines. The
//! room between two lines says nothing there. That the rows hold figures, or
//! are set in other letters, and the titles do not, does.
use super::columns::{bands, with_filled_columns, Row};
use super::headed::{is_figure, is_year};
use super::stacked::is_set_apart;
use super::wraps::{had_no_room, rows_by_spacing, LOOSER, WIDEST_SPACING};
use super::{ink, LineCell};
use warraq_text::Direction;

/// Titles have at most this many lines; set about the middle of their row,
/// those of one column stand between those of another.
const MOST_LINES: usize = 12;
/// Between them and the first row of figures are at most this many more, the
/// titles of parts of the table.
const MOST_OF_PARTS: usize = 2;
/// This many rows under the titles are looked at for their columns.
const MOST_ROWS: usize = 40;
/// Of a line of more texts than this, and a table of more columns, nothing is
/// asked: no one sets titles so, and a file made to take long would.
const MOST_TEXTS: usize = 400;
const MOST_COLUMNS: usize = 60;
/// Lines of several titles begin, end or have their middle as high as each
/// other, to this much of a line's height.
const LEVEL: f32 = 0.25;
/// A line half as far down as the next one may be read as one with it.
const HALF: f32 = 0.55;
/// And the lines of one begin, end or have their middle under each other, to
/// this much of it.
const SET: f32 = 0.3;
/// Two lines that share less than this much of the shorter are of two titles.
const TOUCH: f32 = 0.1;
/// Two titles side by side stand this much further apart than two words.
const WIDER: f32 = 1.15;
/// Two rows stand this much further apart than two lines of one, where that
/// says anything.
const APART: f32 = 1.04;
/// A title begins or ends where the rows' texts do to this much of an em:
/// letters of another weight have other room beside them.
const EDGE: f32 = 0.1;

/// A title: where its lines stand, and which of them they are.
struct Title {
    x0: f32,
    x1: f32,
    lines: Vec<(usize, LineCell)>,
}

/// Lines `from..to` of a page are the titles of columns, one row.
pub(super) struct Titles {
    pub lines: std::ops::Range<usize>,
    /// What each of them holds, parted also where two titles stand close.
    pub cells: Vec<Vec<LineCell>>,
}

/// How many lines from `at` on are looked at as the rows of its table: to the
/// next lines without a figure, where those before them hold one.
fn rows_from(figures: &[bool], at: usize) -> usize {
    let own = &figures[at..figures.len().min(at + MOST_ROWS)];
    let end = own.windows(2).position(|w| !w[0] && !w[1]);
    end.filter(|_| own[0]).unwrap_or(own.len())
}

/// Whether a line holds a figure that is no year, or a sum with its currency.
fn is_row(cells: &[LineCell]) -> bool {
    let sum = |text: &str| {
        let words: Vec<&str> = text.split_whitespace().collect();
        let long = |w: &str| w.chars().filter(|c| c.is_numeric()).count() >= 3;
        let figure = |w: &&str| is_figure(w) && !is_year(w) && (long(w) || w.contains(['.', '٫']));
        words.len() == 2 && words.iter().filter(|w| figure(w)).count() == 1
    };
    let figure = |text: &str| is_figure(text) && !is_year(text);
    (cells.iter()).any(|c| figure(c.text.trim()) || sum(&c.text))
}

/// Whether the figures of a line are all shares of a hundred.
fn is_share(cells: &[LineCell]) -> bool {
    let figures: Vec<&LineCell> = cells.iter().filter(|c| is_figure(&c.text)).collect();
    !figures.is_empty() && figures.iter().all(|c| c.text.contains(['%', '٪']))
}

/// The titles of several lines among `rows`, lines that stand near each
/// other, going down.
pub(super) fn titles(rows: &[Row]) -> Vec<Titles> {
    let parted = with_filled_columns(rows);
    let rows = parted.as_deref().unwrap_or(rows);
    let cut = |r: &Row| match r.drawn.len() <= MOST_TEXTS {
        true => r.cut(|_| true),
        false => Vec::new(),
    };
    let cells: Vec<Vec<LineCell>> = rows.iter().map(cut).collect();
    let figures: Vec<bool> = cells.iter().map(|c| is_row(c)).collect();
    // Where the room between the lines does tell, it is right.
    let told = rows_by_spacing(rows).unwrap_or_default();
    let mut out: Vec<Titles> = Vec::new();
    let mut from = 0;
    for at in 1..rows.len() {
        // The first row under them: of figures after lines of words, or of
        // words in other letters than the lines over it.
        let first = match figures[at] {
            true => !figures[at - 1],
            false => {
                !figures[at - 1] && cells[at].len() > 1 && is_set_apart(&rows[at - 1], &rows[at])
            }
        };
        // A title may end in a share: "Value added / tax / 15%".
        let within = is_share(&cells[at])
            && (told.get(at).copied().flatten()).is_some_and(|row| told[at - 1] == Some(row));
        if !first || within {
            continue;
        }
        let over = (from..at).rev().take_while(|k| !figures[*k]).count();
        let over = over.min(MOST_LINES);
        let under = &cells[at..at + rows_from(&figures, at)];
        let near = cells[at - over..at].iter().chain(under);
        if over < 2 || near.into_iter().any(|c| c.len() > MOST_COLUMNS) {
            continue;
        }
        let parted = part(&rows[at - over..at], &cells[at - over..at], under);
        let later = |at: usize| &cells[at..cells.len().min(at + MOST_ROWS)];
        // The title of a part of the table may come between, or two.
        let parts = (at - over..at).rev();
        let parts = parts.take_while(|k| parted[k + over - at].len() == 1);
        let ends = (at - parts.count().min(MOST_OF_PARTS)..=at).rev();
        // A row their room tells is one whole, or no row of titles.
        let within = |k: usize| {
            let of = |k: usize| told.get(k).copied().flatten();
            k > 0 && of(k).is_some() && of(k) == of(k - 1)
        };
        let fits = |k: usize, end: usize, told: bool| {
            if within(k) || within(end) {
                return None;
            }
            let bold = (k..end).all(|k| is_set_apart(&rows[k], &rows[at]));
            let set = Set { bold, told };
            let cells = &parted[k + over - at..end + over - at];
            // Under a row in the same letters they are a row like it.
            let one_more = k
                .checked_sub(1)
                .filter(|k| *k + over >= at)
                .is_some_and(|over_it| {
                    parted[over_it + over - at].len() > 1 && !is_set_apart(&rows[over_it], &rows[k])
                });
            // Nor are the first lines of a cell whose row goes on at its foot,
            // as those of other rows do further down.
            let begins_row = !bold && !told && goes_on_so(cells, later(at));
            let fits = !(one_more || begins_row)
                && (bold || figures[at])
                && are_titles(&rows[k..end], cells, under, set);
            fits.then_some(k..end)
        };
        let by_room = ends.clone().find_map(|end| {
            let of = told.get(end.checked_sub(1)?)?.as_ref()?;
            let own = (at - over..end).rev();
            let own = own.take_while(|k| told[*k].as_ref() == Some(of)).count();
            fits(end - own, end, true).filter(|_| own > 1)
        });
        let found = by_room.or_else(|| {
            let mut ends = ends;
            ends.find_map(|end| (at - over..end.max(1) - 1).find_map(|k| fits(k, end, false)))
        });
        if let Some(lines) = found {
            let cells = parted[lines.start + over - at..lines.end + over - at].to_vec();
            out.push(Titles { lines, cells });
            from = at;
        }
    }
    out
}

/// What the lines `rows` hold, `cells`, parted also where two titles fill
/// their columns and stand hardly further apart than two words: between two
/// columns of the rows `under` them.
fn part(rows: &[Row], cells: &[Vec<LineCell>], under: &[Vec<LineCell>]) -> Vec<Vec<LineCell>> {
    let all = || under.iter().flatten();
    let (from, to) = all().fold((f32::MAX, f32::MIN), |(a, b), c| (a.min(c.x0), b.max(c.x1)));
    let columns = match to > from && (to - from).is_finite() {
        true => bands(under, from - 1.0, to + 1.0).unwrap_or_default(),
        false => Vec::new(),
    };
    let gaps_of = |row: &Row| -> Vec<(f32, f32)> {
        let gaps = row.drawn.windows(2).map(|w| (w[0].x1, w[1].x0));
        gaps.filter(|(a, b)| b > a).collect()
    };
    let size = rows.iter().map(|r| r.line.height / 1.2).fold(0.0, f32::max);
    let words = rows.iter().flat_map(&gaps_of).map(|(a, b)| b - a);
    let mut words: Vec<f32> = words.filter(|gap| *gap > ink::NARROW * size).collect();
    words.sort_by(f32::total_cmp);
    let Some(word) = words.get(words.len() / 4) else {
        return cells.to_vec();
    };
    let middle = |(a, b): (f32, f32)| (a + b) / 2.0;
    // Where the texts of a column all end it does, or where they all begin,
    // and no title reaches over that. Figures as long as each other do both.
    let sides: Vec<(Option<f32>, Option<f32>)> = (columns.iter())
        .map(|(x0, x1)| {
            let own: Vec<&LineCell> = all().filter(|c| c.x0 < *x1 && c.x1 > *x0).collect();
            let set = |at: f32, of: fn(&LineCell) -> f32| {
                let set = own.iter().filter(|c| (of(c) - at).abs() <= EDGE * size);
                (set.count() * 3 >= own.len() * 2).then_some(at)
            };
            let right = set(own.iter().map(|c| c.x1).fold(f32::MIN, f32::max), |c| c.x1);
            let left = set(own.iter().map(|c| c.x0).fold(f32::MAX, f32::min), |c| c.x0);
            (left.filter(|_| right.is_none()), right)
        })
        .collect();
    let baseline = |r: &Row| r.line.y + r.line.height / 1.2;
    let lines = rows.iter().zip(cells).enumerate();
    lines
        .map(|(k, (row, own))| {
            let gaps = gaps_of(row);
            let mut cuts: Vec<(f32, f32)> = (columns.windows(2).zip(sides.windows(2)))
                .filter_map(|(w, sides)| {
                    let between = gaps
                        .iter()
                        .copied()
                        .filter(|gap| middle(*gap) > middle(w[0]) && middle(*gap) < middle(w[1]));
                    let between: Vec<(f32, f32)> = between.collect();
                    let wide = between
                        .iter()
                        .copied()
                        .filter(|(a, b)| b - a > WIDER * word);
                    let wide = wide.max_by(|a, b| (a.1 - a.0).total_cmp(&(b.1 - b.0)));
                    let at_side = |gap: &(f32, f32)| {
                        let edges = [sides[0].1, sides[1].0].into_iter().flatten();
                        let near = gap.0 - EDGE * size..=gap.1 + EDGE * size;
                        edges.into_iter().any(|x| near.contains(&x))
                    };
                    wide.or_else(|| between.iter().copied().find(at_side))
                })
                .filter(|(a, b)| own.iter().any(|c| c.x0 < *a && c.x1 > *b))
                .collect();
            // One text that no wide gap parts, right over a line with a title for
            // each column, and not over all of them, is the name of the table:
            // unless it stands as close to that line as the next one of them does.
            // One in other letters is no title but the first line of a row, such
            // as a name of two lines: that one's room says nothing of them.
            let words = |(a, b): &(f32, f32)| b - a <= WIDER * word;
            let down = |k: usize| Some(baseline(rows.get(k + 1)?) - baseline(&rows[k]));
            let goes_on = (rows.get(k + 1).zip(rows.get(k + 2)))
                .is_some_and(|(titles, next)| !is_set_apart(titles, next));
            let over_one = cells.get(k + 1).is_some_and(|c| c.len() == columns.len())
                && (!goes_on || down(k + 1).is_none_or(|next| down(k) > Some(next * APART)));
            let over_few = own.len() == 1 && cuts.len() + 1 < columns.len();
            let name = over_one && over_few && cuts.iter().all(words);
            if cuts.is_empty() || name {
                return own.clone();
            }
            let inner = own.windows(2).map(|w| (w[0].x1, w[1].x0));
            cuts.extend(inner);
            cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
            row.parted_at(&cuts)
        })
        .collect()
}

/// Whether the lines of `titles` but the first are all one text in one column,
/// and so is a line `further` down.
fn goes_on_so(titles: &[Vec<LineCell>], further: &[Vec<LineCell>]) -> bool {
    let over = |a: &LineCell, b: &LineCell| a.x0 < b.x1 && b.x0 < a.x1;
    let Some([first]) = titles.get(1).map(Vec::as_slice) else {
        return false;
    };
    let alone = |line: &Vec<LineCell>| matches!(line.as_slice(), [own] if over(own, first));
    titles[1..].iter().all(alone) && further.iter().any(alone)
}

/// How lines that may be titles are set.
#[derive(Clone, Copy)]
struct Set {
    /// In other letters than the rows under them.
    bold: bool,
    /// Closer to each other than rows are.
    told: bool,
}

/// Whether `lines`, which hold `cells`, are one row of titles over the rows
/// `under` them.
///
/// Of rows that hold no figures less is known, so more is asked.
fn are_titles(lines: &[Row], cells: &[Vec<LineCell>], under: &[Vec<LineCell>], set: Set) -> bool {
    let Some(titles) = by_column(cells) else {
        return false;
    };
    // As many as the rows have columns; the first may have no title.
    let mut counts: Vec<usize> = under.iter().map(Vec::len).collect();
    counts.sort_unstable();
    let columns = counts[counts.len() / 2].max(under[0].len());
    let sure = set.told || set.bold && is_row(&under[0]);
    let least = if sure { 2 } else { 3 };
    let blank = titles.len() + 1 == columns && is_blank_first(&titles, &under[0]);
    if titles.len() < least || titles.len() != columns && !blank {
        return false;
    }
    // A name that runs over two lines beside words of one is a row like any.
    let rtl = is_rtl(&titles);
    let first = if rtl { titles.len() - 1 } else { 0 };
    let several = || (0..titles.len()).filter(|k| titles[*k].lines.len() > 1);
    if !set.bold && several().all(|k| k == first) {
        return false;
    }
    // One text under one line of titles may be the title of a part as well.
    if !set.bold && !set.told && lines.len() == 2 && cells[1].len() == 1 {
        return false;
    }
    // Lines in other letters than each other are not of one title.
    if lines.windows(2).any(|w| is_set_apart(&w[0], &w[1])) {
        return false;
    }
    // Of two lines of a list, and one row after them, nothing can be told.
    if under.len() < 2 {
        return false;
    }
    // The lines of one title stand below each other, none left out.
    let size = lines.iter().map(|r| r.line.height).fold(0.0, f32::max);
    let middle_of = |k: usize| lines[k].line.y + lines[k].line.height / 2.0;
    let close = |t: &Title| {
        (t.lines.windows(2)).all(|w| {
            let down = middle_of(w[1].0) - middle_of(w[0].0);
            down > 0.6 * size && down <= WIDEST_SPACING * size / 1.2
        })
    };
    // They stand as far apart as each other. Lines closer than they are to the
    // first are those of a row, whose other cells stand at its foot.
    let steps = (1..lines.len()).map(|k| (middle_of(k) - middle_of(k - 1)) / size);
    let rest = steps.clone().skip(1).fold(f32::MIN, f32::max);
    let lone = cells[1..].iter().all(|c| c.len() == 1);
    if lone && lines.len() > 2 && steps.into_iter().next() > Some(rest * LOOSER) {
        return false;
    }
    // Each set to one side of its column or about its middle, as letters go:
    // some reach over their edge.
    let even = |t: &Title| {
        let of = |x: &dyn Fn(&LineCell) -> f32| {
            let at = t.lines.iter().map(|(_, c)| x(c));
            let (low, high) = at.fold((f32::MAX, f32::MIN), |(a, b), x| (a.min(x), b.max(x)));
            high - low <= SET * size
        };
        of(&|c| c.x0) || of(&|c| c.x1) || of(&|c| (c.x0 + c.x1) / 2.0)
    };
    if !titles.iter().all(|t| close(t) && even(t))
        || lines.iter().any(|r| r.line.height < 0.85 * size)
    {
        return false;
    }
    // They begin, end or have their middle at one height.
    let ends = |t: &Title| {
        let first = t.lines.first().map_or(0.0, |(k, _)| middle_of(*k));
        let last = t.lines.last().map_or(0.0, |(k, _)| middle_of(*k));
        (first, last)
    };
    let level = |of: &dyn Fn(&Title) -> f32, off: f32| {
        let at = titles.iter().map(of);
        let (low, high) = at.fold((f32::MAX, f32::MIN), |(a, b), y| (a.min(y), b.max(y)));
        high - low <= off * size
    };
    let (top, foot) = (level(&|t| ends(t).0, LEVEL), level(&|t| ends(t).1, LEVEL));
    let centred = level(&|t| (ends(t).0 + ends(t).1) / 2.0, HALF);
    if !(top || foot || centred) {
        return false;
    }
    // A line that stands alone over the first column, or about the middle of
    // them all, is the name of the table; under the first one, that of a part.
    let (left, right) = (&titles[0], &titles[titles.len() - 1]);
    let one = |k: usize| cells[k].first().filter(|_| cells[k].len() == 1);
    let leads = |c: &LineCell| match c.direction {
        Direction::Rtl => c.x1 >= (right.x0 + right.x1) / 2.0,
        _ => c.x0 <= (left.x0 + left.x1) / 2.0,
    };
    let near = match lines.len() {
        2 => size + 0.1 * (right.x1 - left.x0),
        _ => 0.5 * size,
    };
    let middle = |c: &LineCell| ((c.x0 + c.x1 - left.x0 - right.x1) / 2.0).abs() <= near;
    let name = one(0).is_some_and(|c| leads(c) || middle(c));
    let part = one(lines.len() - 1).is_some_and(leads);
    // Yet a title about the middle of its row has a line over the others and
    // one under them: then some stand half way between the lines of another.
    let halves = (1..lines.len()).any(|k| middle_of(k) - middle_of(k - 1) < 0.7 * size);
    let both = name && part;
    let told = set.told && !both;
    if (name || part) && !told && !(both && halves) {
        return false;
    }
    // Every title of two lines, and the next word had room in one of them:
    // two rows of titles, such as units under them.
    let even = titles.iter().all(|t| t.lines.len() == lines.len());
    if even && !set.told && !titles.iter().all(|t| is_broken(t, under)) {
        return false;
    }
    sure || are_broken(&titles, under)
}

/// Whether most lines of `titles` go from right to left.
fn is_rtl(titles: &[Title]) -> bool {
    let lines = || titles.iter().flat_map(|t| &t.lines);
    let rtl = lines().filter(|(_, c)| c.direction == Direction::Rtl);
    rtl.count() * 2 > lines().count()
}

/// Whether the first column of `row` has none of `titles` over it.
fn is_blank_first(titles: &[Title], row: &[LineCell]) -> bool {
    let first = if is_rtl(titles) {
        row.last()
    } else {
        row.first()
    };
    first.is_some_and(|c| !titles.iter().any(|t| t.x0 < c.x1 && t.x1 > c.x0))
}

/// The texts of `cells` by the column they stand in, left to right. Lines of
/// one title lie over each other and those of two do not. `None` when one
/// line has two texts over one column.
fn by_column(cells: &[Vec<LineCell>]) -> Option<Vec<Title>> {
    let texts = cells.iter().enumerate();
    let mut texts: Vec<(usize, &LineCell)> = texts
        .flat_map(|(k, c)| c.iter().map(move |c| (k, c)))
        .collect();
    texts.sort_by(|a, b| a.1.x0.total_cmp(&b.1.x0));
    let mut titles: Vec<Title> = Vec::new();
    for (k, text) in texts {
        // A letter may reach over its column's edge by a little.
        let over = |t: &&mut Title| {
            let shared = t.x1.min(text.x1) - text.x0;
            shared > 0.0 && shared > TOUCH * (text.x1 - text.x0).min(t.x1 - t.x0)
        };
        match titles.last_mut().filter(over) {
            Some(title) => {
                title.x1 = title.x1.max(text.x1);
                title.lines.push((k, text.clone()));
            }
            None => titles.push(Title {
                x0: text.x0,
                x1: text.x1,
                lines: vec![(k, text.clone())],
            }),
        }
    }
    for title in &mut titles {
        title.lines.sort_by_key(|(k, _)| *k);
        if title.lines.windows(2).any(|w| w[0].0 == w[1].0) {
            return None;
        }
    }
    Some(titles)
}

/// Whether titles set in the letters of the rows were broken where their
/// columns end, and are not a line of titles and a row of words: some go on
/// where others have ended, or a line goes on in small letters.
fn are_broken(titles: &[Title], under: &[Vec<LineCell>]) -> bool {
    let most = titles.iter().map(|t| t.lines.len()).max().unwrap_or(0);
    let uneven = titles.iter().any(|t| t.lines.len() < most);
    let small = |t: &Title| {
        let more = t.lines.iter().skip(1);
        let mut first = more.filter_map(|(_, c)| c.text.chars().next());
        first.any(char::is_lowercase)
    };
    if !uneven && titles.iter().filter(|t| small(t)).count() * 2 < titles.len() {
        return false;
    }
    titles.iter().all(|t| is_broken(t, under))
}

/// Whether each line of a title but the last ends where the next word had no
/// room, in a column as wide as its widest text.
fn is_broken(title: &Title, under: &[Vec<LineCell>]) -> bool {
    let own = under.iter().flatten();
    let own = own.filter(|c| c.x0 < title.x1 && c.x1 > title.x0);
    let widest = own.map(|c| c.x1 - c.x0).fold(title.x1 - title.x0, f32::max);
    title.lines.windows(2).all(|w| {
        let (a, b) = (&w[0].1, &w[1].1);
        had_no_room(a.x1 - a.x0, b.x1 - b.x0, &b.text, widest)
    })
}
