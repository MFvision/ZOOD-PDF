//! Cells of several lines: which lines of a page are one row of a table
//! without rules between its rows, and how a cell's lines join.
use super::columns::Row;
use super::stacked::is_set_apart;

/// A row's lines stand closer than its neighbours do, by at least this much.
pub(super) const LOOSER: f32 = 1.08;
/// The lines of a cell stand at most this far apart, in ems, where no cell of
/// the page says how far. Cairo's own spacing, the widest of the faces in
/// common use, is 1.87.
pub(super) const WIDEST_SPACING: f32 = 1.9;
/// A cell of more lines than this is prose.
pub(super) const MOST_LINES: usize = 12;

/// The rows, of lines that stand near each other (`rows`, going down): for
/// each line the row it is of, `None` for one that is of no table. `None`
/// when their spacing does not tell.
///
/// The lines of one cell are set close and the rows of a table further
/// apart. That is taken so only where it makes sense of the text: of each
/// row's lines one holds most of its cells, and the others go on, each
/// under or over one of them.
pub(super) fn rows_by_spacing(rows: &[Row]) -> Option<Vec<Option<usize>>> {
    if rows.len() < 4 {
        return None;
    }
    let baseline = |r: &Row| r.line.y + r.line.height / 1.2;
    let steps: Vec<f32> = rows
        .windows(2)
        .map(|w| {
            (baseline(&w[1]) - baseline(&w[0])) / (w[0].line.height.max(w[1].line.height) / 1.2)
        })
        .collect();
    if steps.iter().any(|s| !s.is_finite()) {
        return None;
    }
    let mut sorted = steps.clone();
    sorted.sort_by(f32::total_cmp);
    // From the widest jump of spacing down: the first that makes sense.
    let mut tried = 0;
    for w in sorted.windows(2).rev() {
        if w[1] < w[0] * LOOSER || w[1] - w[0] < 0.08 {
            continue;
        }
        tried += 1;
        if tried > 20 {
            break;
        }
        let limit = (w[0] + w[1]) / 2.0;
        if let Some(found) = grouped(rows, &steps, limit) {
            return Some(found);
        }
    }
    None
}

/// Which lines begin a row, of lines standing `steps` apart (in ems) that
/// hold text in the columns `texts` says; `None` when their spacing does not
/// tell.
pub(super) fn starts_by_spacing(steps: &[f32], texts: &[Vec<bool>]) -> Option<Vec<usize>> {
    if steps.len() + 1 != texts.len() || steps.iter().any(|s| !s.is_finite()) {
        return None;
    }
    let mut sorted = steps.to_vec();
    sorted.sort_by(f32::total_cmp);
    let jumps = sorted
        .windows(2)
        .rev()
        .filter(|w| w[1] >= w[0] * LOOSER && w[1] - w[0] >= 0.08);
    jumps
        .take(20)
        .map(|w| (w[0] + w[1]) / 2.0)
        .find_map(|limit| {
            let mut starts = vec![0];
            starts.extend((1..texts.len()).filter(|k| steps[k - 1] > limit));
            let (mut rows, mut several, mut odd) = (0usize, 0usize, 0usize);
            let mut more = Vec::new();
            for (n, from) in starts.iter().enumerate() {
                let own = &texts[*from..starts.get(n + 1).copied().unwrap_or(texts.len())];
                let count = |line: &Vec<bool>| line.iter().filter(|t| **t).count();
                let main = own.iter().map(count).max().unwrap_or(0);
                rows += usize::from(main >= 2);
                if own.len() > 1 {
                    several += 1;
                    let full: Vec<usize> = (0..own.len())
                        .filter(|k| count(&own[*k]) * 3 > main * 2)
                        .collect();
                    let lines = (0..own[0].len()).map(|c| own.iter().filter(|l| l[c]).count());
                    if full.len() > 1 && !one_row(lines) || own.len() > MOST_LINES {
                        odd += 1;
                        // Rows set as close as lines: each full one is a row.
                        more.extend(full.iter().skip(1).map(|k| from + k));
                    }
                }
            }
            starts.extend(more);
            starts.sort_unstable();
            let fits = several > 0 && starts.len() >= 3 && odd * 4 <= several;
            (fits && rows * 5 >= starts.len() * 4).then_some(starts)
        })
}

/// Whether lines that each fill most columns can be of one row all the same,
/// from how many of them each column has text on: its columns of one line
/// stand beside those of several.
fn one_row(lines: impl Iterator<Item = usize>) -> bool {
    let (mut filled, mut single) = (0usize, 0usize);
    for n in lines.filter(|n| *n > 0) {
        filled += 1;
        single += usize::from(n == 1);
    }
    filled >= 3 && single < filled && single * 3 >= filled
}

/// The rows when lines further apart than `limit` part them.
fn grouped(rows: &[Row], steps: &[f32], limit: f32) -> Option<Vec<Option<usize>>> {
    let mut groups: Vec<std::ops::Range<usize>> = Vec::new();
    let mut from = 0;
    for k in 0..rows.len() {
        if k == steps.len() || steps[k] > limit {
            groups.push(from..k + 1);
            from = k + 1;
        }
    }
    let of_table = |g: &std::ops::Range<usize>| rows[g.clone()].iter().any(Row::wide);
    let (mut several, mut odd, mut full) = (0usize, 0usize, 0usize);
    for group in groups.iter().filter(|g| of_table(g)) {
        full += 1;
        if group.len() > 1 {
            several += 1;
            odd += usize::from(!is_row(&rows[group.clone()]));
        }
    }
    if several == 0 || full < 3 || odd * 8 > several {
        return None;
    }
    trim(rows, &mut groups);
    part_headings(rows, steps, &mut groups);
    let mut out = vec![None; rows.len()];
    for (n, group) in groups.into_iter().enumerate() {
        if of_table(&group) && (group.len() == 1 || is_row(&rows[group.clone()])) {
            out[group].fill(Some(n));
        }
    }
    Some(out)
}

/// Notes of their own set close under a table, taken off its last row.
fn trim(rows: &[Row], groups: &mut Vec<std::ops::Range<usize>>) {
    let of_table = |g: &std::ops::Range<usize>| rows[g.clone()].iter().any(Row::wide);
    let main = |g: &std::ops::Range<usize>| {
        let widest = g.clone().max_by_key(|k| (rows[*k].cells.len(), g.end - k));
        widest.unwrap_or(g.start)
    };
    if let Some(n) = groups.iter().rposition(of_table) {
        let g = groups[n].clone();
        let mut to = g.end;
        while to > main(&g) + 1
            && rows[to - 1].cells.len() == 1
            && !under_one(&rows[to - 1], &rows[g.start..to - 1])
        {
            to -= 1;
        }
        if to < g.end {
            groups.splice(n..=n, [g.start..to, to..g.end]);
        }
    }
}

/// A title over a table of a page, set closer to its first row than
/// the rows are to one another, taken off that row. There is more room over
/// it than over any row, if anything is, and it is no line of a cell: it is
/// larger or smaller than they are, or stands farther over the row than the
/// lines of a cell stand from each other. A column's title of two lines stays whole.
fn part_headings(rows: &[Row], steps: &[f32], groups: &mut Vec<std::ops::Range<usize>>) {
    // In points: in the size of a larger title the room over it is less.
    let baseline = |k: usize| rows[k].line.y + rows[k].line.height / 1.2;
    let room = |k: usize| baseline(k) - baseline(k - 1);
    // The lines of a row over its first full one, each of one text.
    let lead = |g: &std::ops::Range<usize>| {
        let full = g.clone().find(|k| rows[*k].cells.len() > 1);
        full.unwrap_or(g.start) - g.start
    };
    let of_rows = groups.iter().filter(|g| g.start > 0 && lead(g) == 0);
    let mut over: Vec<f32> = of_rows.map(|g| room(g.start)).collect();
    over.sort_by(f32::total_cmp);
    let usual = over.get(over.len() / 2).copied();
    let usual = usual.unwrap_or(f32::INFINITY);
    let apart = |g: &std::ops::Range<usize>| {
        lead(g) > 0 && (g.start == 0 || room(g.start) > usual * LOOSER)
    };
    // How far the lines of a cell stand from each other: twice as far as a
    // cell of one line, centred beside them, stands from either.
    let within = (groups.iter())
        .flat_map(|g| g.start + usize::from(apart(g))..g.end.saturating_sub(1))
        .map(|k| steps[k] * if steps[k] < 1.0 { 2.0 } else { 1.0 })
        .filter(|step| *step >= 1.0)
        .min_by(f32::total_cmp)
        .map_or(WIDEST_SPACING, |within| within * LOOSER);
    let parted = groups.iter().flat_map(|g| {
        let is_title = |k: &usize| {
            let (own, next) = (rows[*k].line.height, rows[k + 1].line.height);
            // Over the first row a cell's own letters are not mistaken for it.
            let other = g.start == 0 && is_set_apart(&rows[*k], &rows[k + 1]);
            (own - next).abs() > 0.05 * next || other || steps[*k] > within
        };
        let title = (g.start..g.start + lead(g)).rev().find(is_title);
        match title.filter(|_| apart(g)) {
            Some(k) => vec![g.start..k + 1, k + 1..g.end],
            None => vec![g.clone()],
        }
    });
    *groups = parted.collect();
}

/// Whether the one text of `line` is set as a cell of `others` is: against the same edge, or about the same middle.
fn under_one(line: &Row, others: &[Row]) -> bool {
    let size = others.iter().map(|r| r.line.height).fold(0.0, f32::max);
    if (line.line.height - size).abs() > 0.1 * size {
        return false;
    }
    line.cells.iter().all(|a| {
        others.iter().flat_map(|r| &r.cells).any(|b| {
            (a.x0 - b.x0).abs() <= 1.0
                || (a.x1 - b.x1).abs() <= 1.0
                || (a.x0 + a.x1 - b.x0 - b.x1).abs() <= 2.0
        })
    })
}

/// Whether lines set close are the cells of one row.
fn is_row(lines: &[Row]) -> bool {
    if lines.len() > MOST_LINES {
        return false;
    }
    let texts: Vec<Vec<(f32, f32)>> = lines.iter().map(Row::texts).collect();
    let Some(main) = (0..lines.len()).max_by_key(|k| texts[*k].len()) else {
        return false;
    };
    let count = texts[main].len();
    let mut rest = 0;
    for own in texts.iter().enumerate().filter(|(k, _)| *k != main) {
        rest = rest.max(own.1.len());
        for (x0, x1) in own.1 {
            let over = texts[main].iter().filter(|(a, b)| {
                let shared = b.min(*x1) - a.max(*x0);
                shared > 0.15 * (b - a).min(x1 - x0)
            });
            if over.count() > 1 {
                return false;
            }
        }
    }
    // Two whole numbers one over the other are of two rows.
    let pairs = (0..lines.len()).flat_map(|k| lines[k + 1..].iter().map(move |b| (k, b)));
    for (above, below) in pairs.map(|(k, below)| (&lines[k], below)) {
        for a in above.cells.iter().filter(|c| is_figures(&c.text)) {
            let under = below.cells.iter().filter(|b| b.x0 < a.x1 && b.x1 > a.x0);
            if under
                .filter(|b| is_figures(&b.text))
                .any(|b| broken_number(&a.text, &b.text, true).is_none())
            {
                return false;
            }
        }
    }
    // Two columns of prose fill both on every line.
    if rest * 3 <= count * 2 {
        return true;
    }
    let mut columns: Vec<(f32, f32, usize)> = Vec::new();
    let mut all: Vec<(f32, f32)> = texts.into_iter().flatten().collect();
    all.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (x0, x1) in all {
        match columns.last_mut() {
            Some((_, end, n)) if x0 < *end => {
                *end = end.max(x1);
                *n += 1;
            }
            _ => columns.push((x0, x1, 1)),
        }
    }
    one_row(columns.into_iter().map(|c| c.2))
}

/// Whether two lines of one cell are a number broken where its column ended.
/// `full` says the upper one reaches from edge to edge of the column. The
/// number made whole, if so.
pub(super) fn broken_number(upper: &str, lower: &str, full: bool) -> Option<String> {
    let (upper, lower) = (upper.trim(), lower.trim());
    // Set right to left, a point the upper line ends with is drawn before it.
    let turned = point_last(upper);
    let upper = turned.as_deref().unwrap_or(upper);
    let part = |s: &str| {
        s.chars().any(char::is_numeric)
            && s.chars()
                .all(|c| c.is_numeric() || ".,٫٬/-()%٪−".contains(c))
    };
    if !part(upper) || !part(lower) || lower.starts_with(['(', '-', '−']) {
        return None;
    }
    let whole = format!("{upper}{lower}");
    if whole.chars().count() > 24 {
        return None;
    }
    // On its own the upper part is no number: it stops at a mark, or inside
    // a group of three.
    let unfinished = upper.ends_with(['.', ',', '٫', '٬', '/', '-'])
        || !well_formed(upper) && well_formed(&whole);
    let digits = |s: &str| s.chars().filter(|c| c.is_numeric()).count();
    let long = digits(upper) >= 6;
    // Two whole numbers one over the other are two: a sum with its decimals,
    // or numbers of about one length.
    let fraction = whole.rsplit(['.', '٫']).next().map_or(0, digits);
    let marks = whole.contains(['.', ',', '٫', '٬']);
    if !unfinished
        && !is_date(&whole)
        && (marks && fraction > 2 && whole.contains(['.', '٫'])
            || digits(lower) * 2 > digits(upper))
    {
        return None;
    }
    (is_date(&whole) || well_formed(&whole) && (unfinished || full && long)).then_some(whole)
}

/// Whether a line of a cell was broken after the hyphen it ends with, which
/// has no space on either side.
pub(super) fn ends_in_hyphen(upper: &str, lower: &str) -> bool {
    let mut back = upper.chars().rev();
    back.next() == Some('-')
        && back.next().is_some_and(char::is_alphanumeric)
        && lower.chars().next().is_some_and(char::is_alphanumeric)
}

/// Whether two lines of a cell, `upper` and `lower` points wide, were broken
/// there: the next word had no room in a column `widest` wide.
pub(super) fn had_no_room(upper: f32, lower: f32, text: &str, widest: f32) -> bool {
    let word = text.split_whitespace().next().unwrap_or("").chars().count();
    let share = word as f32 / text.chars().count().max(1) as f32;
    // A space, as wide as most fonts have it at least: a third of a letter.
    let letter = lower / text.chars().count().max(1) as f32;
    upper + lower * share + letter / 3.0 > widest
}

pub(super) fn is_figures(text: &str) -> bool {
    text.chars().any(char::is_numeric)
        && !text.chars().any(|c| c.is_alphabetic() || c.is_whitespace())
}

/// `number` with the point or comma it begins with at its end.
fn point_last(number: &str) -> Option<String> {
    let point = number.chars().next().filter(|c| ".,٫٬".contains(*c))?;
    Some(format!("{}{point}", &number[point.len_utf8()..]))
}

/// Digits, in groups of three where grouped, and a fraction.
fn well_formed(number: &str) -> bool {
    let number: String = number
        .chars()
        .map(|c| match c {
            '٫' => '.',
            '٬' => ',',
            c => c,
        })
        .collect();
    let number = number
        .trim_start_matches(['(', '-', '−'])
        .trim_end_matches([')', '%', '٪', '-', '−']);
    let (whole, fraction) = number.split_once('.').unwrap_or((number, "0"));
    let digits = |s: &str| !s.is_empty() && s.chars().all(char::is_numeric);
    let mut groups = whole.split(',');
    let first = groups.next().unwrap_or("");
    let mut grouped = false;
    let rest = groups.all(|g| {
        grouped = true;
        digits(g) && g.chars().count() == 3
    });
    digits(fraction) && digits(first) && rest && (!grouped || first.chars().count() <= 3)
}

fn is_date(text: &str) -> bool {
    let parts: Vec<usize> = text
        .split(['/', '-'])
        .map(|p| match p.chars().all(char::is_numeric) {
            true => p.chars().count(),
            false => 0,
        })
        .collect();
    matches!(parts[..], [1..=2, 1..=2, 4] | [4, 1..=2, 1..=2])
}

/// `text` with each of the `broken` numbers in it made whole: its two parts,
/// and how it reads.
pub(super) fn mended(text: String, broken: &[[String; 3]]) -> String {
    broken.iter().fold(text, |text, [upper, lower, whole]| {
        // The page's line may set the point at the other end.
        let point = upper.chars().next_back().filter(|c| ".,٫٬".contains(*c));
        let first = point.map(|c| format!("{c}{}", &upper[..upper.len() - c.len_utf8()]));
        [Some(upper.clone()), point_last(upper), first]
            .into_iter()
            .flatten()
            .map(|upper| format!("{upper} {lower}"))
            .find(|apart| text.contains(apart.as_str()))
            .map(|apart| text.replacen(&apart, whole, 1))
            .unwrap_or(text)
    })
}
