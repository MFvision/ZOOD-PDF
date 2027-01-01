//! Tables one under another, told apart: by the room over the heading of the
//! next one. Lines under the rows of two tables as wide as each other look
//! like one table's, and the heading between them went into its first cell
//! ("Branches by city Name").
use warraq_text::TextLine;

use super::columns::Row;
use super::Ladder;

/// Room over a heading is at least this many times what stands between the
/// rows of its tables, and this much of a line's height more.
const WIDER: (f32, f32) = (2.0, 0.4);
/// And this many times what is left under it, as a row set in the middle of
/// a tall one is not.
const UNEVEN: f32 = 1.5;
/// Room between a heading and the row under it, against what the row has
/// around its lines.
const CLEAR: f32 = 1.25;
/// Room that ends a table without rules, in line heights.
const ALONE: f32 = super::columns::ROW_GAP;
/// Lines of a row stand at most this far apart, in line heights, from the
/// top of one to the top of the next; lines set beside each other, this far.
const PITCH: (f32, f32) = (1.33, 0.7);
/// A heading over a table has at most this many lines.
const MOST_OF_HEADING: usize = 6;
/// Between two rules with more lines than this stands no heading and a row.
const MOST_BETWEEN: usize = 40;

/// The room from the foot of `a` to the top of `b`.
fn room(a: &TextLine, b: &TextLine) -> f32 {
    b.y - (a.y + a.height)
}

fn is_wider(room: f32, usual: f32, line: &TextLine) -> bool {
    let usual = usual.max(0.0);
    room > WIDER.0 * usual && room > usual + WIDER.1 * line.height
}

/// How far `b` stands under `a`, in line heights, from top to top.
fn pitch(a: &TextLine, b: &TextLine) -> f32 {
    (b.y - a.y) / a.height.max(b.height).max(0.1)
}

/// Where the lines that make one row begin among `lines`, which end with it:
/// a line of several texts and those beside or under it.
fn row_from(lines: &[&Row]) -> Option<usize> {
    let one_row = |lines: &[&Row]| {
        let mut most = 0;
        lines.iter().any(|r| r.wide())
            && lines.windows(2).all(|w| {
                most = most.max(w[0].cells.len());
                let down = pitch(&w[0].line, &w[1].line);
                down <= PITCH.1 || down <= PITCH.0 && w[1].cells.len() < most
            })
    };
    (0..lines.len()).find(|from| one_row(&lines[*from..]))
}

/// A step of a ladder that holds the end of one table and the beginning of
/// the next.
struct Parting {
    /// How many of its lines are still of the table above.
    above: usize,
    /// Where the first row of the table below begins among them.
    below: usize,
}

/// Whether the rules at `top` and `foot` stand in two tables, `own` being
/// the lines between them, `usual` the room between a rule and a text and
/// `figures` whether the rows hold any.
fn parting(own: &[&Row], [top, foot]: [f32; 2], usual: f32, figures: bool) -> Option<Parting> {
    let (first, last) = (own.first()?, own.last()?);
    if own.len() > MOST_BETWEEN {
        return None;
    }
    // The room over each line, and under the last.
    let mut rooms = vec![first.line.y - top];
    rooms.extend(own.windows(2).map(|w| room(&w[0].line, &w[1].line)));
    let under = foot - (last.line.y + last.line.height);
    let row = row_from(own);
    let left = |from: usize| rooms[from..].iter().skip(1).copied().fold(under, f32::max);
    // A line set closely over the next table's first row, yet further from it
    // than the lines of one cell are from each other, or of another size.
    let set_over = |from: &usize| {
        let (over, first) = (&own[from - 1].line, &own[*from].line);
        let sized = (over.height - first.height).abs() > 0.1 * over.height.max(first.height);
        let far = pitch(over, first) > PITCH.0 && rooms[*from] >= CLEAR * left(*from);
        (sized || far) && rooms[0] >= 0.8 * usual
    };
    let widest = (0..rooms.len()).max_by(|a, b| rooms[*a].total_cmp(&rooms[*b]))?;
    let (wide, height) = (rooms[widest], own[widest].line.height);
    if !is_wider(wide, usual, &own[widest].line) {
        let below = row.filter(|from| *from > 0 && own[..*from].iter().all(|r| !r.wide()));
        let below = below.filter(set_over)?;
        return Some(Parting { above: 0, below });
    }
    let (mut upper, lower) = own.split_at(widest);
    if lower.iter().all(|r| !r.wide()) {
        // The next table has a rule over it too: no row of it is here.
        if wide < UNEVEN * under.min(height) {
            return None;
        }
    } else if wide < UNEVEN * left(row?.max(widest)) {
        return None;
    }
    let below = match row.filter(|from| *from >= widest) {
        Some(from) => from,
        None if lower.iter().all(|r| !r.wide()) => own.len(),
        None => return None,
    };
    if below == widest {
        // No heading stands between: only the columns' own ones tell a table
        // from a tall row, its text at the foot of it under a picture.
        let digits = |r: &&Row| r.line.text.chars().any(char::is_numeric);
        if !figures || own[below..].iter().any(digits) {
            return None;
        }
    }
    // A note under the table is no line of its last row.
    while let Some((last, rest)) = upper.split_last() {
        let on = rest
            .last()
            .is_some_and(|r| pitch(&r.line, &last.line) <= PITCH.0);
        if last.wide() || on && rest.iter().any(|r| r.wide()) {
            break;
        }
        upper = rest;
    }
    Some(Parting {
        above: upper.len(),
        below,
    })
}

/// Tells each row the step of a ladder of rules it stands on, where the
/// rules part rows: about one line of several cells between each two. Gives
/// the number the next ladder would have.
pub(super) fn stand_on(rows: &mut [Row], ladders: &[Ladder]) -> usize {
    let mut number = 0;
    for ladder in ladders {
        let within = |row: &Row| {
            row.line.x >= ladder.from - 2.0
                && row.line.x + row.line.width <= ladder.to + 2.0
                && row.line.turned.is_none()
        };
        // The lines over each rule, and under the last.
        let mut own: Vec<Vec<usize>> = vec![Vec::new(); ladder.ys.len() + 1];
        for (at, row) in rows.iter().enumerate().filter(|(_, r)| within(r)) {
            let middle = row.line.y + row.line.height / 2.0;
            own[ladder.ys.partition_point(|y| *y <= middle)].push(at);
        }
        for lines in &mut own {
            lines.sort_by(|a, b| rows[*a].line.y.total_cmp(&rows[*b].line.y));
        }
        let steps = &own[1..ladder.ys.len()];
        let one =
            |s: &&Vec<usize>| s.len() <= 6 && s.iter().filter(|at| rows[**at].wide()).count() == 1;
        let rowed = steps.iter().filter(one).count();
        if rowed < 2 || rowed * 4 < steps.len() * 3 {
            continue;
        }
        let usual = usual_room(rows, steps, &ladder.ys);
        let first = number;
        let figures = steps.iter().flatten().any(|at| has_figures(&rows[*at]));
        let mut told: Vec<(usize, Option<(usize, usize)>)> = Vec::new();
        let mut begins: Vec<usize> = Vec::new();
        for (k, step) in steps.iter().enumerate() {
            let lines: Vec<&Row> = step.iter().map(|at| &rows[*at]).collect();
            let mut below = 0;
            if let Some(found) = parting(&lines, [ladder.ys[k], ladder.ys[k + 1]], usual, figures) {
                let (above, rest) = step.split_at(found.above);
                let between = &rest[..found.below - found.above];
                told.extend(above.iter().map(|at| (*at, Some((number, k)))));
                told.extend(between.iter().map(|at| (*at, None)));
                number += 1;
                below = found.below;
                begins.extend(step.get(below));
            }
            told.extend(step[below..].iter().map(|at| (*at, Some((number, k)))));
        }
        // A heading of several lines with no rule over it, as one row.
        let over = &own[0][own[0].len().saturating_sub(MOST_OF_HEADING)..];
        let lines: Vec<&Row> = over.iter().map(|at| &rows[*at]).collect();
        let close = lines
            .last()
            .is_some_and(|r| !is_wider(ladder.ys[0] - r.line.y - r.line.height, usual, &r.line));
        if let Some(from) = row_from(&lines).filter(|from| close && from + 1 < lines.len()) {
            // No step of the ladder has this number.
            let step = Some((first, usize::MAX));
            told.extend(over[from..].iter().map(|at| (*at, step)));
        }
        for (at, step) in told {
            if rows[at].step.is_none() {
                rows[at].step = step;
                rows[at].between = step.is_none();
                rows[at].begins = begins.contains(&at);
            }
        }
        number += 1;
    }
    number
}

/// Whether a cell of a line is a number.
fn has_figures(row: &Row) -> bool {
    row.cells
        .iter()
        .any(|c| c.text.chars().any(char::is_numeric) && !c.text.chars().any(char::is_alphabetic))
}

/// The room between a rule and the text nearest to it, in most steps.
fn usual_room(rows: &[Row], steps: &[Vec<usize>], ys: &[f32]) -> f32 {
    let mut rooms: Vec<f32> = Vec::new();
    for (k, step) in steps.iter().enumerate() {
        if let (Some(first), Some(last)) = (step.first(), step.last()) {
            let (first, last) = (&rows[*first].line, &rows[*last].line);
            rooms.extend([first.y - ys[k], ys[k + 1] - last.y - last.height]);
        }
    }
    rooms.sort_by(f32::total_cmp);
    rooms.get(rooms.len() / 2).copied().unwrap_or(0.0)
}

/// Marks the heading between two tables that no rules tell apart: lines of
/// one text with more room over them than the rows above have between them,
/// and the headings of columns under them, words alone where the rows above
/// hold figures.
pub(super) fn part_headed(rows: &mut [Row]) {
    let digits = |r: &Row| r.line.text.chars().any(char::is_numeric);
    // Since the last wide gap or heading: lines of several texts, the widest
    // room between two lines, and whether a row under the first has figures.
    let (mut count, mut widest, mut counted) = (0usize, 0.0f32, false);
    let mut at = 0;
    while at < rows.len() {
        let room_over = match at {
            0 => 0.0,
            _ => room(&rows[at - 1].line, &rows[at].line),
        };
        let ones = rows[at..].iter().take(MOST_OF_HEADING + 1);
        let more = ones.take_while(|r| !r.wide()).count();
        let heading = (1..=MOST_OF_HEADING).contains(&more)
            && count >= 2
            && rows[at..at + more].iter().all(|r| r.step.is_none())
            && is_wider(room_over, widest, &rows[at].line)
            && rows.get(at + more).is_some_and(|next| {
                let closed = next.step.is_some() && rows[at - 1].step.is_some();
                closed || counted && !digits(next)
            });
        if heading {
            rows[at..at + more]
                .iter_mut()
                .for_each(|r| r.between = true);
        }
        if heading || rows[at].between {
            (count, widest, counted) = (0, 0.0, false);
            at += more.max(1);
            continue;
        }
        if count > 0 {
            widest = widest.max(room_over);
            counted |= has_figures(&rows[at]);
        }
        count += usize::from(rows[at].wide());
        if room_over > ALONE * rows[at].line.height {
            (count, widest, counted) = (usize::from(rows[at].wide()), 0.0, false);
        }
        at += 1;
    }
}
