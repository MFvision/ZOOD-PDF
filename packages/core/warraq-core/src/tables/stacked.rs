//! Tables one under another, told apart: by the room over the heading of the
//! next one. Lines under the rows of two tables as wide as each other look
//! like one table's, and the heading between them went into its first cell
//! ("Branches by city Name").
use warraq_text::TextLine;

use super::columns::Row;
use super::headed::{Body, Reads};
use super::wraps::LOOSER;
use super::{Ladder, LineCell};

/// Room over a heading is at least this many times what stands between the
/// rows of its tables, and this much of a line's height more.
const WIDER: (f32, f32) = (2.0, 0.4);
/// And this many times what is left under it, as a row set in the middle of
/// a tall one is not.
const UNEVEN: f32 = 1.5;
/// Room between a heading and the row under it, against what the row has
/// around its lines.
const CLEAR: f32 = 1.25;
/// What is more room than `usual` where the headings of columns follow, as
/// `WIDER` is.
const SOME: (f32, f32) = (1.3, 0.25);
/// Room that ends a table without rules, in line heights.
const ALONE: f32 = super::columns::ROW_GAP;
/// Lines of a row stand at most this far apart, in line heights, from the
/// top of one to the top of the next; lines set beside each other, this far.
const PITCH: (f32, f32) = (1.33, 0.7);
/// Two lines of a cell stand as far over and under the line beside them, to
/// this much of its height.
const EVEN: f32 = 0.15;
/// A heading over a table has at most this many lines.
const MOST_OF_HEADING: usize = 6;
/// Of a table without rules this many rows are looked at for what they are.
const MOST_ROWS: usize = 60;
/// The title of a part of a table, has at most this many.
const MOST_OF_TITLE: usize = 3;
/// Between two rules with more lines than this stands no heading and a row.
const MOST_BETWEEN: usize = 40;

/// The room from the foot of `a` to the top of `b`.
fn room(a: &TextLine, b: &TextLine) -> f32 {
    b.y - (a.y + a.height)
}

/// The same with the headings of columns after it, which tell as well.
fn is_more(room: f32, usual: f32, line: &TextLine) -> bool {
    let usual = usual.max(0.0);
    room > SOME.0 * usual && room > usual + SOME.1 * line.height
}

fn is_wider(room: f32, usual: f32, line: &TextLine) -> bool {
    let usual = usual.max(0.0);
    room > WIDER.0 * usual && room > usual + WIDER.1 * line.height
}

/// How far `b` stands under `a`, in line heights, from top to top.
fn pitch(a: &TextLine, b: &TextLine) -> f32 {
    (b.y - a.y) / a.height.max(b.height).max(0.1)
}

/// How many lines at the end of `over` are of the row `row` stands in, the
/// lines `under` coming after it: a cell of several lines is set about the
/// middle of those beside it, so each of its lines over the row has one as
/// far under it. The title of a part or a table has none.
fn about(over: &[&Row], row: &Row, under: &[&Row]) -> usize {
    let middle = |r: &Row| r.line.y + r.line.height / 2.0;
    let pairs = over.iter().rev().zip(under);
    let pairs = pairs.take_while(|(a, b)| {
        let (up, down) = (middle(row) - middle(a), middle(b) - middle(row));
        let shared =
            (a.line.x + a.line.width).min(b.line.x + b.line.width) - a.line.x.max(b.line.x);
        (up - down).abs() <= EVEN * row.line.height
            && shared > 0.0
            && !(a.wide() || b.wide() || is_set_apart(a, b))
    });
    pairs.take(MOST_OF_HEADING).count()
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
                // A larger line over the first of them is a heading.
                let over = most < 2 && is_sized(&w[0].line, &w[1].line);
                let over = over && w[0].line.height > w[1].line.height;
                !over && (down <= PITCH.1 || down <= PITCH.0 && w[1].cells.len() < most)
            })
    };
    // Lines over the first of several texts that are of cells beside it.
    let of_cells = |lines: &[&Row]| {
        let main = lines.iter().position(|r| r.wide());
        main.filter(|main| *main > 0).is_some_and(|main| {
            let under = &lines[main + 1..];
            under.len() == main && about(&lines[..main], lines[main], under) == main
        })
    };
    (0..lines.len()).find(|from| of_cells(&lines[*from..]) || one_row(&lines[*from..]))
}

/// A step of a ladder that holds more than lines of one row.
struct Parting {
    /// How many of its lines are still of the row above.
    above: usize,
    /// Where the next row begins among them.
    below: usize,
    /// Whether what stands between is the title of a part of one table, and
    /// not what parts two.
    title: bool,
}

/// The rules at `top` and `foot` and the lines between them, and what the
/// table around them is like.
struct Step<'a> {
    own: &'a [&'a Row],
    top: f32,
    foot: f32,
    /// The first row under the rule at its foot.
    next: &'a [&'a Row],
    /// Whether rows of the table stand over it.
    under: bool,
    /// The room between a rule and a text, between one and the text under it,
    /// and between two rules, in most.
    usual: f32,
    over: f32,
    height: f32,
}

impl Step<'_> {
    /// The room over each line, and under the last.
    fn rooms(&self) -> (Vec<f32>, f32) {
        let Some((first, last)) = self.own.first().zip(self.own.last()) else {
            return (vec![], self.foot - self.top);
        };
        let mut rooms = vec![first.line.y - self.top];
        rooms.extend(self.own.windows(2).map(|w| room(&w[0].line, &w[1].line)));
        (rooms, self.foot - (last.line.y + last.line.height))
    }

    /// What its lines are, where they are not all of one row. Room alone
    /// says that something ends; the row after it, whether the table does.
    fn parting(&self, body: &Body) -> Option<Parting> {
        if self.own.len() > MOST_BETWEEN {
            return None;
        }
        let row = row_from(self.own);
        let after = row.map_or(self.next, |from| &self.own[from..]);
        let reads = match after {
            [] => Reads::Unknown,
            _ if !self.under => Reads::Unknown,
            after => body.reads(after),
        };
        let heads = matches!(reads, Reads::Headings | Reads::Words);
        let (_, under) = self.rooms();
        let last = self.own.last().filter(|_| row == Some(0) && self.under);
        if last.is_some_and(|last| is_more(under, self.usual, &last.line)) {
            // With a rule over each row the room between two tables is here.
            let next = match self.next {
                [] => Reads::Unknown,
                next => body.reads(next),
            };
            if matches!(next, Reads::Headings | Reads::Words) {
                let all = self.own.len();
                return Some(Parting {
                    above: all,
                    below: all,
                    title: false,
                });
            }
        }
        let Some((above, below, wide)) = self.by_room(row, heads) else {
            return self.close(row, reads).filter(|_| heads);
        };
        let between = below - above;
        if heads {
            let title = false;
            return Some(Parting {
                above,
                below,
                title,
            });
        }
        if between == 0 {
            return None;
        }
        let far = reads == Reads::Unknown && wide > ALONE;
        let title = between <= MOST_OF_TITLE && !far;
        Some(Parting {
            above,
            below,
            title,
        })
    }

    /// Where the room between its lines parts them, and how wide that is in
    /// line heights.
    fn by_room(&self, row: Option<usize>, heads: bool) -> Option<(usize, usize, f32)> {
        let (own, usual) = (self.own, self.usual);
        let (rooms, under) = self.rooms();
        let left = |from: usize| rooms[from..].iter().skip(1).copied().fold(under, f32::max);
        // A line set closely over the next row, yet further from it than the
        // lines of one cell are from each other, or of another size.
        let set_over = |from: &usize| {
            let (over, first) = (own[from - 1], own[*from]);
            let far = is_apart(&over.line, &first.line) && rooms[*from] >= CLEAR * left(*from);
            (far || heads && is_set_apart(over, first)) && rooms[0] >= 0.8 * self.over
        };
        let widest = (0..rooms.len()).max_by(|a, b| rooms[*a].total_cmp(&rooms[*b]))?;
        let (wide, height) = (rooms[widest], own[widest].line.height);
        let heights = wide / height.max(0.1);
        if !is_wider(wide, usual, &own[widest].line) {
            let below = row.filter(|from| *from > 0 && own[..*from].iter().all(|r| !r.wide()));
            return Some((0, below.filter(set_over)?, heights));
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
        Some((upper.len(), below, heights))
    }

    /// Where a table ends with hardly more room than its rows have, as what
    /// follows `reads` as the headings of another.
    fn close(&self, row: Option<usize>, reads: Reads) -> Option<Parting> {
        let own = self.own;
        let part = |above, below| {
            let title = false;
            Some(Parting {
                above,
                below,
                title,
            })
        };
        if own.is_empty() {
            // Room between two boxes, or an empty row.
            let odd = (self.foot - self.top - self.height).abs() > 0.15 * self.height;
            return part(0, 0).filter(|_| odd || reads == Reads::Headings);
        }
        let below = row.unwrap_or(own.len());
        let mut above = own[..below].iter().rposition(|r| r.wide());
        above = above.map(|k| k + 1);
        let mut above = above.unwrap_or(0);
        // Lines that go on the last row; the one over the next row does not.
        while above > 0 && above + 1 < below {
            let (last, line) = (&own[above - 1].line, &own[above].line);
            if is_apart(last, line) || is_sized(last, line) {
                break;
            }
            above += 1;
        }
        let (rooms, _) = self.rooms();
        if above == below {
            // Nothing stands between: then there is some more room.
            let over = *rooms.get(below)?;
            return part(above, below).filter(|_| is_more(over, self.over, &own[below].line));
        }
        match own.get(below) {
            Some(first) => {
                let over = own[below - 1];
                let apart = is_apart(&over.line, &first.line) || is_set_apart(over, first);
                // Or nearer to it than to what ends over them.
                let nearer = is_more(rooms[above], self.over, &own[above].line)
                    && rooms[above] >= CLEAR * rooms[below];
                part(above, below).filter(|_| apart || nearer)
            }
            None => {
                let sure =
                    reads == Reads::Headings || is_more(rooms[above], self.over, &own[above].line);
                part(above, below).filter(|_| sure)
            }
        }
    }
}

/// Whether `b` stands farther under `a` than lines of one cell do.
fn is_apart(a: &TextLine, b: &TextLine) -> bool {
    pitch(a, b) > PITCH.0
}

/// Whether two lines are of different sizes.
fn is_sized(a: &TextLine, b: &TextLine) -> bool {
    (a.height - b.height).abs() > 0.1 * a.height.max(b.height)
}

/// Whether two lines are set in other letters: of another size or font. One
/// in another script is in another font for that alone.
pub(super) fn is_set_apart(a: &Row, b: &Row) -> bool {
    let fonts = a.line.direction == b.line.direction
        && !(a.fonts.is_empty() || b.fonts.is_empty())
        && !a.fonts.iter().any(|f| b.fonts.contains(f));
    fonts || is_sized(&a.line, &b.line)
}

/// The lines that `lines` begin with and that make one row.
fn row_at<'a>(lines: &'a [&'a Row]) -> &'a [&'a Row] {
    let lines = &lines[..lines.len().min(MOST_OF_HEADING)];
    if let Some(main) = lines.iter().position(|r| r.wide()).filter(|k| *k > 0) {
        if about(&lines[..main], lines[main], &lines[main + 1..]) == main {
            return &lines[..=2 * main];
        }
    }
    let more = lines.windows(2);
    let more = more.take_while(|w| pitch(&w[0].line, &w[1].line) <= PITCH.0);
    let row = &lines[..lines.len().min(1 + more.count())];
    match row.iter().any(|r| r.wide()) {
        true => row,
        false => &[],
    }
}

/// Tells each row the step of a ladder of rules it stands on, where the
/// rules part rows: about one line of several cells between each two. Gives
/// the number the next ladder would have.
pub(super) fn stand_on(rows: &mut [Row], ladders: &[Ladder]) -> usize {
    let mut number = 0;
    for ladder in ladders {
        let within = |row: &Row| {
            // A heading at the table's edge may reach over it by a little.
            let over = if row.wide() {
                0.0
            } else {
                0.5 * row.line.height
            };
            let over = over.max(2.0);
            row.line.x >= ladder.from - over
                && row.line.x + row.line.width <= ladder.to + over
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
        let (usual, above) = usual_rooms(rows, steps, &ladder.ys);
        let first = number;
        let lines: Vec<Vec<&Row>> = own
            .iter()
            .map(|step| step.iter().map(|at| &rows[*at]).collect())
            .collect();
        // A heading of several lines with no rule over it, as one row.
        let over = own[0].len().saturating_sub(MOST_OF_HEADING);
        let close = lines[0]
            .last()
            .is_some_and(|r| !is_wider(ladder.ys[0] - r.line.y - r.line.height, usual, &r.line));
        let over = row_from(&lines[0][over..])
            .filter(|_| close)
            .map(|k| over + k);
        let body = body_of(over.map_or(&[], |from| &lines[0][from..]), &lines[1..]);
        let height = middle(ladder.ys.windows(2).map(|w| w[1] - w[0]).collect());
        let mut told: Vec<(usize, Option<(usize, usize)>)> = Vec::new();
        let mut begins: Vec<usize> = Vec::new();
        let mut begun = false;
        for (k, step) in steps.iter().enumerate() {
            let here = Step {
                own: &lines[k + 1],
                top: ladder.ys[k],
                foot: ladder.ys[k + 1],
                next: row_at(&lines[k + 2]),
                under: over.is_some() || lines[1..=k].iter().flatten().any(|r| r.wide()),
                usual,
                over: above,
                height,
            };
            if std::mem::take(&mut begun) {
                begins.extend(step.first());
            }
            let mut below = 0;
            if let Some(found) = here.parting(&body) {
                let (above, rest) = step.split_at(found.above);
                let between = &rest[..found.below - found.above];
                // A title is a row of its own; no step has this number.
                let own = found.title.then_some((number, usize::MAX - 1 - k));
                told.extend(above.iter().map(|at| (*at, Some((number, k)))));
                told.extend(between.iter().map(|at| (*at, own)));
                below = found.below;
                if !found.title {
                    number += 1;
                    begins.extend(step.get(below));
                    begun = below == step.len();
                }
            }
            told.extend(step[below..].iter().map(|at| (*at, Some((number, k)))));
        }
        // So is one of a line alone where the title of a part comes next.
        let titled = lines[1].first().is_some_and(|r| !r.wide());
        if let Some(from) = over.filter(|from| titled || from + 1 < own[0].len()) {
            let step = Some((first, usize::MAX));
            told.extend(own[0][from..].iter().map(|at| (*at, step)));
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

/// What the rows of a ladder are like: `over` its first rule stands the first
/// of them, or under it.
fn body_of(over: &[&Row], steps: &[Vec<&Row>]) -> Body {
    let mut steps = steps.iter().filter(|s| s.iter().any(|r| r.wide()));
    let first = match over {
        [] => steps.next().map_or(&[][..], |s| s.as_slice()),
        over => over,
    };
    let rows: Vec<&Row> = steps.flatten().copied().filter(|r| r.wide()).collect();
    Body::of(first, &rows)
}

/// The room between a rule and the text nearest to it, in most steps, and
/// between one and the text under it: letters stand low between their rules.
fn usual_rooms(rows: &[Row], steps: &[Vec<usize>], ys: &[f32]) -> (f32, f32) {
    let (mut over, mut rooms) = (Vec::new(), Vec::new());
    for (k, step) in steps.iter().enumerate() {
        if let (Some(first), Some(last)) = (step.first(), step.last()) {
            let (first, last) = (&rows[*first].line, &rows[*last].line);
            over.push(first.y - ys[k]);
            rooms.push(ys[k + 1] - last.y - last.height);
        }
    }
    rooms.extend(&over);
    (middle(rooms), middle(over))
}

fn middle(mut of: Vec<f32>) -> f32 {
    of.sort_by(f32::total_cmp);
    of.get(of.len() / 2).copied().unwrap_or(0.0)
}

/// Marks where one table ends and the next begins that no rules tell apart:
/// with more room between than the rows above have, and the headings of
/// columns after it, under lines of one text or none.
pub(super) fn part_headed(rows: &mut [Row]) {
    // Since the last wide gap or heading: where the table begins, its lines
    // of several texts, and the widest room between two lines.
    let (mut from, mut count, mut widest) = (0usize, 0usize, 0.0f32);
    let mut at = 0;
    while at < rows.len() {
        let room_over = match at {
            0 => 0.0,
            _ => room(&rows[at - 1].line, &rows[at].line),
        };
        let ones = rows[at..].iter().take(MOST_OF_HEADING + 1);
        let more = ones.take_while(|r| !r.wide()).count();
        let heading = count >= 2
            && more <= MOST_OF_HEADING
            && is_more(room_over, widest, &rows[at].line)
            && rows[at..at + more].iter().all(|r| r.step.is_none())
            && rows.get(at + more).is_some_and(|next| {
                let closed = next.step.is_some() && rows[at - 1].step.is_some();
                let wide = more > 0 && is_wider(room_over, widest, &rows[at].line);
                closed && wide || next.step.is_none() && reads_on(&rows[from..at], next)
            });
        if heading {
            let own = of_next(rows, from, at, more);
            for row in &mut rows[at..at + more - own] {
                row.between = true;
            }
            if let Some(next) = rows.get_mut(at + more - own) {
                next.begins = true;
            }
        }
        if heading || rows[at].between {
            at += more.max(usize::from(!heading));
            (from, count, widest) = (at, 0, 0.0);
            if heading {
                count = 1;
                at += 1;
            }
            continue;
        }
        if count > 0 {
            widest = widest.max(room_over);
        }
        if room_over > ALONE * rows[at].line.height {
            (from, count, widest) = (at, 0, 0.0);
        }
        count += usize::from(rows[at].wide());
        at += 1;
    }
}

/// How many of the `more` lines from `at` on, each of one text, are of the
/// row after them and no heading over it. `from` is where the table began.
fn of_next(rows: &[Row], from: usize, at: usize, more: usize) -> usize {
    let (over, rest) = rows[at..].split_at(more);
    let Some((next, rest)) = rest.split_first() else {
        return 0;
    };
    let under: Vec<&Row> = rest.iter().take(more).take_while(|r| !r.wide()).collect();
    let lines: Vec<&Row> = over.iter().collect();
    let count = about(&lines, next, &under);
    if count > 0 {
        return count;
    }
    // Set against the foot of the row: as near to each other as the lines of
    // other cells are, in the same letters and under the same edge.
    let others = [
        &rows[from.max(at.saturating_sub(MOST_ROWS))..at],
        &rest[..rest.len().min(MOST_ROWS)],
    ];
    let spacing = others.into_iter().filter_map(spacing_in);
    let Some(spacing) = spacing.min_by(f32::total_cmp) else {
        return 0;
    };
    let mut below = next;
    let lines = over.iter().rev().take_while(|line| {
        let close = pitch(&line.line, &below.line) <= LOOSER * spacing;
        below = line;
        close && !is_set_apart(line, next) && is_over_one(line, next)
    });
    lines.count()
}

/// Whether the text of `line` stands to one edge, or about the middle, of a
/// text of `row`: its last letter may reach past the edge by a little.
fn is_over_one(line: &Row, row: &Row) -> bool {
    let near = |a: f32, b: f32| (a - b).abs() <= 0.3 * line.line.height;
    line.cells.iter().all(|a| {
        let middle = |c: &LineCell| (c.x0 + c.x1) / 2.0;
        (row.cells.iter())
            .any(|b| near(a.x0, b.x0) || near(a.x1, b.x1) || near(middle(a), middle(b)))
    })
}

/// How far the lines of a cell stand from each other in `rows`, in line
/// heights, where any cell has more than one.
fn spacing_in(rows: &[Row]) -> Option<f32> {
    let steps: Vec<f32> = (rows.windows(2))
        .map(|w| pitch(&w[0].line, &w[1].line))
        .collect();
    let clear = |step: f32, other: Option<&f32>| other.is_some_and(|o| *o > CLEAR * step);
    let of_cells = (0..steps.len()).filter_map(|k| {
        let (step, over, under) = (steps[k], &rows[k], &rows[k + 1]);
        // Half of it, where one line stands beside the middle of two.
        if (0.4..1.0).contains(&step) {
            return Some(2.0 * step);
        }
        // Or nearer to the row it is of than to the other one.
        let of_row = match (over.wide(), under.wide()) {
            (true, false) => clear(step, steps.get(k + 1)),
            (false, true) => clear(step, k.checked_sub(1).and_then(|k| steps.get(k))),
            _ => false,
        };
        (of_row && step >= 1.0 && !is_sized(&over.line, &under.line)).then_some(step)
    });
    of_cells.min_by(f32::total_cmp)
}

/// Whether `next` holds the headings of columns, after the lines `above` of
/// a table.
fn reads_on(above: &[Row], next: &Row) -> bool {
    let wide = || above.iter().filter(|r| r.wide());
    let Some(first) = wide().next() else {
        return false;
    };
    let rows: Vec<&Row> = wide().skip(1).take(MOST_ROWS).collect();
    let reads = Body::of(&[first], &rows).reads(&[next]);
    matches!(reads, Reads::Headings | Reads::Words)
}
