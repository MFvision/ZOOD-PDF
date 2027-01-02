//! Paragraph detection and line layout: what an editor needs before it can
//! reflow Arabic text (brief §5, ADR-0005).
use crate::bidi::Direction;
use crate::extract::{classify, Class, TextLine};
use crate::shape::{ShapedGlyph, Shaper};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Alignment {
    Start,
    End,
    Center,
    Justify,
}

/// A run of lines that belong together: same script direction, comparable font
/// size, consistent edges and regular leading.
#[derive(Debug, Clone, PartialEq)]
pub struct Paragraph {
    /// Indices into the slice given to [`detect_paragraphs`].
    pub lines: Vec<usize>,
    pub direction: Direction,
    pub alignment: Alignment,
    /// Union of the lines' boxes: (x, y, width, height), y growing downwards.
    pub bbox: (f32, f32, f32, f32),
    /// Distance between consecutive baselines.
    pub leading: f32,
    pub font_size: f32,
    /// Logical text, lines joined with a space (a soft break, not a paragraph break).
    pub text: String,
}

/// Reads one edge (start or end) of a line, chosen by paragraph direction.
type EdgeFn = fn(&TextLine) -> f32;

fn close(a: f32, b: f32, tol: f32) -> bool {
    (a - b).abs() <= tol
}

/// Whether a line's text finishes a sentence: its last letter, past closing
/// quotes and brackets, is a full stop, a question or exclamation mark, a
/// colon or an ellipsis — Arabic, Urdu or Latin.
fn ends_sentence(text: &str) -> bool {
    text.trim_end()
        .trim_end_matches([
            '"', '\'', '»', '”', '’', ')', ']', '›', '\u{200F}', '\u{200E}',
        ])
        .ends_with(['.', '؟', '?', '!', '۔', ':', '…'])
}

/// The marker an item of a list begins with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Marker {
    /// A sign no sentence begins with.
    Bullet,
    Dash,
    /// A number or a letter, which may begin a line by chance.
    Count,
}

/// The marker a line of text begins with, words after it: a bullet, a dash,
/// "1.", "2)", "(3)", "5.1", "4-", "a)" or "أ-".
pub fn list_marker(text: &str) -> Option<Marker> {
    marker_and_words(text).map(|(marker, _)| marker)
}

/// A sign a line of a list begins with. Those of a symbol font have no letter
/// of their own in Unicode.
pub fn is_bullet(c: char) -> bool {
    matches!(
        c,
        '•' | '◦'
            | '▪'
            | '▫'
            | '■'
            | '□'
            | '●'
            | '○'
            | '‣'
            | '⁃'
            | '➢'
            | '➤'
            | '❖'
            | '✓'
            | '✔'
            | '·'
            | '\u{E000}'..='\u{F8FF}'
    )
}

/// The marker a line of text begins with (`list_marker`), and where the words
/// after it do, in bytes.
pub fn marker_and_words(line: &str) -> Option<(Marker, usize)> {
    let text = line.trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}')
    });
    let before = line.len() - text.len();
    let is_digit = |c: char| matches!(c, '0'..='9' | '\u{660}'..='\u{669}' | '\u{6F0}'..='\u{6F9}');
    // Some set no space after the number: "10.Who pays?"
    let digits = text.chars().take_while(|c| is_digit(*c)).count();
    let mut after = text.char_indices().skip(digits);
    if (1..=3).contains(&digits) && matches!(after.next(), Some((_, '.' | ')' | '-'))) {
        if let Some((words, _)) = after.next().filter(|(_, c)| c.is_alphabetic()) {
            return Some((Marker::Count, before + words));
        }
    }
    let (word, rest) = text.split_once(char::is_whitespace)?;
    let words = line.len() - rest.trim_start().len();
    if words == line.len() {
        return None;
    }
    let mut letters = word.chars();
    let (first, second) = (letters.next()?, letters.next());
    if second.is_none() {
        let marker = match first {
            c if is_bullet(c) => Marker::Bullet,
            '-' | '–' | '—' | '*' => Marker::Dash,
            _ => return None,
        };
        return Some((marker, words));
    }
    // Either bracket on either side: one in an Arabic line is drawn the other
    // way round, and not every file says which was meant. Laws number their
    // clauses between quotation marks.
    let closes = |c: char| matches!(c, ')' | '(' | '’' | '‘' | '\'' | '"' | '”' | '“');
    let body = word.strip_prefix(closes).unwrap_or(word);
    let marked = body.trim_end_matches(|c| closes(c) || matches!(c, '.' | '-' | '–' | '/' | ':'));
    let ended = marked.len() < body.len();
    let number = |part: &str| (1..=3).contains(&part.chars().count()) && part.chars().all(is_digit);
    // 2027. ends a sentence, and 3.5 is a figure in one.
    let parts = marked.split('.').count();
    if marked.split('.').all(number) && (ended || parts > 2) {
        return Some((Marker::Count, words));
    }
    // One letter, or the parts of an item that has a number or a letter of
    // its own: "a)", "16b.", "ج2-".
    let letter = |c: &char| c.is_alphabetic() && !matches!(c, 'ـ');
    let letters = marked.chars().filter(letter).count();
    let digits = marked.chars().filter(|c| is_digit(*c)).count();
    let known = marked
        .chars()
        .all(|c| letter(&c) || is_digit(c) || c == 'ـ');
    (ended && known && letters == 1 && digits <= 2).then_some((Marker::Count, words))
}

/// Group lines (as returned by `reconstruct_lines`, ordered top to bottom) into paragraphs.
///
/// First the column: lines of one direction and size, a line's height or so
/// apart, one under the other. Then its paragraphs, which a space between
/// them marks, and which, set without one, end after a short line that
/// finishes a sentence, or before a line indented from a full one.
pub fn detect_paragraphs(lines: &[TextLine]) -> Vec<Paragraph> {
    let mut out: Vec<Paragraph> = vec![];
    let mut start = 0usize;
    while start < lines.len() {
        let mut end = start + 1;
        while end < lines.len() && same_column(&lines[end - 1], &lines[end]) {
            end += 1;
        }
        for range in paragraphs_in(&lines[start..end], false) {
            out.push(paragraph_of(lines, start + range.start..start + range.end));
        }
        start = end;
    }
    out
}

/// A line of a page as an editor takes it, or a piece of one.
#[derive(Debug, Clone, PartialEq)]
pub struct Piece {
    pub line: TextLine,
    /// The line it is, or is cut from: its index among those given.
    pub of: usize,
    /// Whether that one was cut.
    pub cut: bool,
}

/// The lines of a page as an editor needs them, and their paragraphs.
///
/// `reconstruct_lines` makes one line of everything on a baseline, which is
/// right for reading across a page and wrong for editing a page set in
/// columns — four cards side by side, a table's cells: their headings came
/// back as one sentence, and replacing it redrew all four as one. Here a
/// line is cut where a gap far wider than a word space runs through it, the
/// pieces are gathered into columns by what is above them, and each
/// column's paragraphs are found on their own.
///
/// A line has one size and one baseline, and a heading and the small print
/// beside it have two: `set_in` says what the letters of a line are set in
/// between two places across it, their size and their baseline, when it can.
///
/// The page knows more of a line than where its letters are. `parts` is given
/// a line and what the gutters make of it, and says what the line is cut into
/// in the end: into fewer, where two share what draws them and can only be
/// changed together, or into more, where a word stands close to the next cell
/// of a table all the same. It also says which cell of a table each part is
/// in, when it is in one.
///
/// Returns the pieces, a column after a column, and the paragraphs, whose
/// `lines` index the pieces. A page of one column comes back much as
/// `detect_paragraphs` has it, but for what matters to whoever changes the
/// words: the lines of a centred text are one text, so are those of an item
/// of a list that hang under its first, and lines set loosely.
pub fn edit_paragraphs(
    lines: &[TextLine],
    set_in: impl Fn(usize, (f32, f32)) -> Option<(f32, f32)>,
    parts: impl Fn(usize, Vec<TextLine>) -> Vec<(TextLine, Option<usize>)>,
) -> (Vec<Piece>, Vec<Paragraph>) {
    let mut pieces: Vec<Piece> = vec![];
    let mut cell: Vec<Option<usize>> = vec![];
    for (of, line) in lines.iter().enumerate() {
        let cuts = parts(of, split_at_gutters(line));
        let cut = cuts.len() > 1;
        pieces.extend(cuts.into_iter().map(|(line, within)| {
            cell.push(within);
            let own = cut.then(|| set_in(of, (line.x, line.x + line.width)));
            let line = match own.flatten() {
                Some((size, baseline)) => line.set_in(size, baseline),
                None => line,
            };
            Piece { line, of, cut }
        }));
    }
    run_their_own_way(&mut pieces);
    // What else stands on the line a piece was cut from: nearest before it and
    // after it, across the page.
    let room: Vec<(f32, f32)> = (pieces.iter().enumerate())
        .map(|(i, own)| room_beside(&pieces, i, own))
        .collect();
    // Columns, in the order their first piece is met. A piece joins the
    // column whose last piece it follows.
    struct Column {
        members: Vec<usize>,
        /// The extent of its last text: of the pieces as far apart as the last
        /// two are, and how far that is.
        extent: (f32, f32),
        pitch: Option<f32>,
        /// The extent of its pieces cut from longer lines, when it has any.
        cut_extent: Option<(f32, f32)>,
        /// The room between what stood beside its pieces.
        room: (f32, f32),
    }
    let mut columns: Vec<Column> = vec![];
    let loose = evenly_loose(&pieces);
    // The column each piece went into.
    let mut home_of: Vec<usize> = vec![];
    // Whether a text begins with it, whatever is over it there.
    let mut begins: Vec<bool> = vec![];
    for (
        i,
        Piece {
            line: piece, cut, ..
        },
    ) in pieces.iter().enumerate()
    {
        let size = (piece.height / 1.2).max(1.0);
        let own = (piece.x, piece.x + piece.width);
        let within = |(x0, x1): (f32, f32), (from, to): (f32, f32)| x0 >= from && x1 <= to;
        let follows = |column: &Column, most: f32| {
            let at = *column.members.last().expect("a column has a member");
            let above = &pieces[at];
            let last = &above.line;
            // The words of one cell are one column, whatever stands beside
            // them on one line and not on the next.
            let together = cell[i].is_some() && cell[at] == cell[i];
            // Lines far apart, as the answers of a form are, have room too.
            let close = most <= CLOSE;
            in_column(last, piece, most)
                && match (above.cut, *cut) {
                    _ if together => true,
                    (true, true) | (false, false) => true,
                    // A whole line under a column cut from longer lines
                    // belongs to it only when it fits inside it, or between
                    // what stands beside it: the other column has nothing on
                    // this line. A line the width of the page does neither.
                    (true, false) => {
                        let fits = |(x0, x1): (f32, f32)| within(own, (x0 - size, x1 + size));
                        column.cut_extent.is_some_and(fits) || close && within(own, column.room)
                    }
                    // A piece of a cut line under a whole one: only when the
                    // whole one was no wider than the piece's own column, or
                    // nothing over it reaches what stands beside the piece.
                    (false, true) => {
                        within((last.x, last.x + last.width), (own.0 - size, own.1 + size))
                            || close && within(column.extent, room[i])
                    }
                }
        };
        let home = (columns.iter())
            .position(|column| follows(column, CLOSE))
            .or_else(|| {
                let above = loose.range((i, 0)..(i + 1, 0)).map(|(_, above)| *above);
                let mut at = above.map(|above| (above, home_of[above]));
                at.find(|(above, at)| {
                    let column = &columns[*at];
                    column.members.last() == Some(above) && follows(column, LOOSE)
                })
                .map(|(_, at)| at)
            });
        let at = home.unwrap_or(columns.len());
        if home.is_none() {
            columns.push(Column {
                members: vec![],
                extent: own,
                pitch: None,
                cut_extent: None,
                room: (f32::MIN, f32::MAX),
            });
        }
        home_of.push(at);
        // Running text that has the room to itself on some lines stands closer
        // than this, or as far apart all through; the cells of a table may not.
        let above = columns[at].members.last();
        begins.push(above.is_some_and(|&at_above| {
            let above = &pieces[at_above];
            let together = above.cut == *cut || cell[i].is_some() && cell[i] == cell[at_above];
            let gap = piece.y - above.line.y;
            let even = columns[at].pitch.is_some_and(|pitch| gap <= 1.05 * pitch);
            !together && !even && gap >= BESIDE * size
        }));
        let column = &mut columns[at];
        let wider = |(x0, x1): (f32, f32)| (x0.min(own.0), x1.max(own.1));
        if let Some(last) = column.members.last().map(|&at| &pieces[at].line) {
            let gap = piece.y - last.y;
            (column.extent, column.pitch) = match column.pitch {
                // More space over it: a text of its own begins.
                Some(pitch) if gap > FURTHER * pitch => (own, None),
                // Less than the last one had over it: that one began it.
                Some(pitch) if pitch > FURTHER * gap => {
                    (wider((last.x, last.x + last.width)), Some(gap))
                }
                _ => (wider(column.extent), Some(gap)),
            };
        }
        column.members.push(i);
        if *cut {
            column.cut_extent = Some(column.cut_extent.map_or(own, wider));
            column.room = (column.room.0.max(room[i].0), column.room.1.min(room[i].1));
        }
    }
    let ordered: Vec<Piece> = columns
        .iter()
        .flat_map(|column| column.members.iter().map(|&i| pieces[i].clone()))
        .collect();
    let lines: Vec<TextLine> = ordered.iter().map(|piece| piece.line.clone()).collect();
    let mut paragraphs = vec![];
    let mut start = 0;
    for column in &columns {
        let end = start + column.members.len();
        for range in paragraphs_in(&lines[start..end], true) {
            let mut from = start + range.start;
            for at in from + 1..start + range.end {
                if begins[column.members[at - start]] {
                    paragraphs.push(paragraph_of(&lines, from..at));
                    from = at;
                }
            }
            paragraphs.push(paragraph_of(&lines, from..start + range.end));
        }
        start = end;
    }
    (ordered, paragraphs)
}

/// Where a piece of a line has room: up to what stands before it and after it
/// on the line it was cut from, a letter's width off.
fn room_beside(pieces: &[Piece], i: usize, own: &Piece) -> (f32, f32) {
    let mut room = (f32::MIN, f32::MAX);
    let line = &own.line;
    let off = (line.height / 1.2).max(1.0);
    // Pieces of one line stand one after another.
    let of_it = |piece: &&Piece| piece.of == own.of;
    let before = pieces[..i].iter().rev().take_while(of_it);
    for piece in before
        .chain(pieces[i + 1..].iter().take_while(of_it))
        .take(MAX_BESIDE)
    {
        let (x0, x1) = (piece.line.x, piece.line.x + piece.line.width);
        if x0 >= line.x + line.width {
            room.1 = room.1.min(x0 - off);
        } else if x1 <= line.x {
            room.0 = room.0.max(x1 + off);
        }
    }
    room
}

/// The lines that stand further under another than lines do in most texts, but
/// no further than three of the page's do one under another: a page set
/// loosely, or in a face with tall lines, as many Arabic ones are. Each with
/// the one over it.
fn evenly_loose(pieces: &[Piece]) -> std::collections::BTreeSet<(usize, usize)> {
    let next: Vec<Option<(usize, f32)>> = (pieces.iter().enumerate())
        .map(|(i, piece)| {
            let line = &piece.line;
            let below = pieces.iter().enumerate().skip(i + 1).take(MAX_BELOW);
            below
                .take_while(|(_, c)| c.line.y - line.y < LOOSE * line.height)
                .find(|(_, c)| in_column(line, &c.line, LOOSE))
                .map(|(k, c)| (k, c.line.y - line.y))
        })
        .collect();
    let mut even: Vec<(f32, f32)> = vec![];
    for (piece, first) in pieces.iter().zip(&next) {
        let Some((k, gap)) = *first else { continue };
        let size = piece.line.height;
        let again = next[k].is_some_and(|(_, more)| close(gap, more, 0.04 * gap));
        let known = |at: &(f32, f32)| like(*at, (size, gap));
        if again && even.len() < MAX_EVEN && !even.iter().any(known) {
            even.push((size, gap));
        }
    }
    let stands = |i: usize, gap: f32| {
        let own = (pieces[i].line.height, gap);
        even.iter().any(|at| like(*at, own))
    };
    (next.iter().enumerate())
        .filter_map(|(i, below)| below.map(|(k, gap)| (i, k, gap)))
        .filter(|(i, _, gap)| stands(*i, *gap))
        .map(|(i, k, _)| (k, i))
        .collect()
}

/// Whether two lines of about one size have the next one as far under them.
fn like(a: (f32, f32), b: (f32, f32)) -> bool {
    close(a.0, b.0, 0.04 * a.0) && close(a.1, b.1, 0.04 * a.1)
}

/// A line cut where a gutter runs through it: a gap between its letters much
/// wider than a space between words, which is a quarter of the size or so and
/// rarely a whole one even in justified text. The pieces are in reading
/// order. A line with no such gap, or whose letters' places are unknown,
/// comes back whole.
fn split_at_gutters(line: &TextLine) -> Vec<TextLine> {
    let chars: Vec<char> = line.text.chars().collect();
    if line.turned.is_some() || line.spans.len() != chars.len() || chars.is_empty() {
        return vec![line.clone()];
    }
    let gutter = 1.6 * (line.height / 1.2).max(1.0);
    // The letters' extents, left to right; a run of them is a piece.
    let mut inked: Vec<(f32, f32)> = chars
        .iter()
        .zip(&line.spans)
        .filter(|(c, _)| !c.is_whitespace())
        .map(|(_, &span)| span)
        .collect();
    inked.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut extents: Vec<(f32, f32)> = vec![];
    for (x0, x1) in inked {
        match extents.last_mut() {
            Some(last) if x0 - last.1 <= gutter => last.1 = last.1.max(x1),
            _ => extents.push((x0, x1)),
        }
    }
    if extents.len() < 2 {
        return vec![line.clone()];
    }
    if line.direction == Direction::Rtl {
        extents.reverse();
    }
    extents
        .into_iter()
        .map(|(x0, x1)| {
            // Its chars, in the line's own (logical) order, without the
            // spaces that stood in the gutters either side.
            let mut members: Vec<(char, (f32, f32))> = chars
                .iter()
                .zip(&line.spans)
                .filter(|(_, span)| {
                    let middle = (span.0 + span.1) / 2.0;
                    middle >= x0 - 0.01 && middle <= x1 + 0.01
                })
                .map(|(c, span)| (*c, *span))
                .collect();
            while members.first().is_some_and(|(c, _)| c.is_whitespace()) {
                members.remove(0);
            }
            while members.last().is_some_and(|(c, _)| c.is_whitespace()) {
                members.pop();
            }
            TextLine {
                text: members.iter().map(|(c, _)| *c).collect(),
                x: x0,
                y: line.y,
                width: x1 - x0,
                height: line.height,
                direction: line.direction,
                spans: members.iter().map(|(_, span)| *span).collect(),
                turned: None,
            }
        })
        .collect()
}

/// How far apart the lines of one text are at most, in their size; and those
/// of one that is set loosely all through.
const CLOSE: f32 = 2.2;
const LOOSE: f32 = 3.2;
/// And the lines of running text that is set beside something else.
const BESIDE: f32 = 1.9;
/// How many times as far as the lines over them two lines are apart when one
/// text ends between them.
const FURTHER: f32 = 1.25;
/// Lines looked at for the one under another, at most, and the distances kept
/// that the lines of a page stand apart.
const MAX_BELOW: usize = 200;
/// Lines over one, and under it, whose edges are compared with its own.
const EDGES: usize = 12;
/// What they come to at least where they tell.
const TELLS: f32 = 0.5;
/// Pieces of one line looked at for what stands beside one of them, at most.
const MAX_BESIDE: usize = 64;
const MAX_EVEN: usize = 50;

/// Whether `c` follows `p` down the same column: the same direction and
/// size, a line's height or so below, and side by side with it.
fn same_column(p: &TextLine, c: &TextLine) -> bool {
    in_column(p, c, CLOSE)
}

/// The same for lines up to `most` times their size apart.
fn in_column(p: &TextLine, c: &TextLine, most: f32) -> bool {
    p.direction == c.direction && under(p, c, most)
}

/// Whether `c` stands right under `p`, up to `most` times their size, whichever
/// way the two run.
fn under(p: &TextLine, c: &TextLine, most: f32) -> bool {
    let size = p.height.max(c.height) / 1.2;
    let gap = c.y - p.y;
    gap > 0.2 * size && gap < most * size && alike(p, c)
}

/// Whether two lines are of about one size, and the half of the narrower one at
/// least stands over or under the other.
fn alike(p: &TextLine, c: &TextLine) -> bool {
    let overlap = (p.x + p.width).min(c.x + c.width) - p.x.max(c.x);
    close(p.height, c.height, 0.3 * p.height.max(1.0)) && overlap >= 0.5 * p.width.min(c.width)
}

/// Lets each piece of a cut line run its own way. A row is read from one end of
/// it, but a contract has its English beside its Arabic: the English half was
/// taken to run from the right with the row, so Edit showed its full stops on
/// the left, held its lines by their ragged end, and made two texts of one
/// where a line of it stood alone (2027-01-01).
///
/// Where the letters of a piece stand tells its way, when one that ran the other
/// way would show them in another order. Words of one script without a sign look
/// the same in both. They go with the lines of their text over and under them,
/// and the names in a column of a table with the edge they are set to.
fn run_their_own_way(pieces: &mut [Piece]) {
    let of_script: Vec<Option<Direction>> = pieces.iter().map(|p| script(&p.line.text)).collect();
    let mut ways: Vec<Option<Direction>> = (pieces.iter().zip(&of_script))
        .map(|(piece, script)| {
            let row = piece.line.direction;
            let settled = !piece.cut || *script == Some(row);
            piece
                .line
                .way_seen()
                .filter(|_| piece.cut)
                .or(settled.then_some(row))
        })
        .collect();
    if ways.iter().all(Option::is_some) {
        return set_ways(pieces, &ways);
    }
    let below: Vec<Option<usize>> = (pieces.iter().enumerate())
        .map(|(i, piece)| {
            let after = pieces.iter().enumerate().skip(i + 1).take(MAX_BELOW);
            let mut after = after.filter(|(_, other)| under(&piece.line, &other.line, CLOSE));
            after.next().map(|(k, _)| k)
        })
        .collect();
    let mut above: Vec<Option<usize>> = vec![None; pieces.len()];
    for (i, k) in below
        .iter()
        .enumerate()
        .filter_map(|(i, k)| Some((i, (*k)?)))
    {
        above[k] = Some(i);
    }
    // Whether both begin at the same place, as lines that run this way do.
    let begin = |i: usize, k: usize, way: Direction| {
        let (a, b) = (&pieces[i].line, &pieces[k].line);
        let edge = |line: &TextLine| match way {
            Direction::Rtl => line.x + line.width,
            Direction::Ltr => line.x,
        };
        close(edge(a), edge(b), 0.5 * a.height.max(b.height))
    };
    // The last line of a text says most, its full stop: up the page first.
    let down = 0..pieces.len();
    for i in down.clone().rev().chain(down.clone()) {
        let (None, Some(own)) = (ways[i], of_script[i]) else {
            continue;
        };
        let row = pieces[i].line.direction;
        let with = |k: Option<usize>, way: Direction| {
            k.is_some_and(|k| ways[k] == Some(way) && begin(i, k, way))
        };
        if with(above[i], own) || with(below[i], own) {
            ways[i] = Some(own);
        } else if with(above[i], row) && with(below[i], row) {
            ways[i] = Some(row);
        }
    }
    for i in down.clone() {
        if let (None, Some(own)) = (ways[i], of_script[i]) {
            ways[i] = flush(pieces, i, own).then_some(own);
        }
    }
    // A number alone goes with what stands over or under it.
    for i in down.clone().rev().chain(down) {
        if ways[i].is_none() && of_script[i].is_none() {
            let mut near = [above[i], below[i]].into_iter().flatten();
            let with = near.find(|k| ways[*k].is_some_and(|way| begin(i, *k, way)));
            ways[i] = with.and_then(|k| ways[k]);
        }
    }
    set_ways(pieces, &ways);
}

fn set_ways(pieces: &mut [Piece], ways: &[Option<Direction>]) {
    for (piece, way) in pieces.iter_mut().zip(ways) {
        piece.line.direction = way.unwrap_or(piece.line.direction);
    }
}

/// The direction of the letters of a text, when all are of one script.
fn script(text: &str) -> Option<Direction> {
    let (mut rtl, mut ltr) = (false, false);
    for class in text.chars().map(classify) {
        rtl |= class == Class::Rtl;
        ltr |= class == Class::Ltr;
    }
    match (rtl, ltr) {
        (true, false) => Some(Direction::Rtl),
        (false, true) => Some(Direction::Ltr),
        _ => None,
    }
}

/// Whether more of the pieces over and under the one at `i` begin where it
/// begins, if it runs this way, than end where it ends. One that does so at the
/// very place counts in full, one that is half a line's height off for nothing:
/// the edges of another table come near to those of this one (L103).
fn flush(pieces: &[Piece], i: usize, way: Direction) -> bool {
    let line = &pieces[i].line;
    let over = pieces[..i].iter().rev().take(MAX_BELOW);
    let under = pieces[i + 1..].iter().take(MAX_BELOW);
    let near = |other: &&Piece| alike(line, &other.line) && other.of != pieces[i].of;
    let column = over
        .filter(near)
        .take(EDGES)
        .chain(under.filter(near).take(EDGES));
    let mut sum = 0.0;
    for other in column.map(|piece| &piece.line) {
        let most = 0.5 * line.height.max(other.height).max(1.0);
        let near = |a: f32, b: f32| (1.0 - (a - b).abs() / most).max(0.0);
        sum += near(line.x, other.x) - near(line.x + line.width, other.x + other.width);
    }
    match way {
        Direction::Rtl => sum < -TELLS,
        Direction::Ltr => sum > TELLS,
    }
}

/// The paragraphs of one column, as ranges of its lines. `editing`, for whoever
/// changes the words: centred lines are one text, and what hangs under the
/// first line of a list's item is the item's.
fn paragraphs_in(column: &[TextLine], editing: bool) -> Vec<std::ops::Range<usize>> {
    let direction = column[0].direction;
    // Reading order's start edge: the right one for RTL.
    let (start_edge, end_edge): (EdgeFn, EdgeFn) = match direction {
        Direction::Rtl => (|l| l.x + l.width, |l| l.x),
        Direction::Ltr => (|l| l.x, |l| l.x + l.width),
    };
    let x0 = column.iter().map(|l| l.x).fold(f32::MAX, f32::min);
    let x1 = column
        .iter()
        .map(|l| l.x + l.width)
        .fold(f32::MIN, f32::max);
    let (column_start, column_end) = match direction {
        Direction::Rtl => (x1, x0),
        Direction::Ltr => (x0, x1),
    };
    let widest = column.iter().map(|l| l.width).fold(0.0, f32::max);
    // How far a line starts in from the column's start.
    let indent = |l: &TextLine| (start_edge(l) - column_start).abs();
    let mut parts = vec![];
    let mut from = 0;
    for i in 1..column.len() {
        let (p, c) = (&column[i - 1], &column[i]);
        let size = p.height.max(c.height) / 1.2;
        let tol = 0.6 * size.max(1.0);
        // One edge must line up: with the line above, or the column's.
        let centred = || {
            let middle = |l: &TextLine| l.x + l.width / 2.0;
            editing && close(middle(p), middle(c), 0.5 * size)
        };
        let aligned = close(start_edge(p), start_edge(c), tol)
            || close(end_edge(p), end_edge(c), tol)
            || close(start_edge(c), column_start, tol)
            || close(end_edge(c), column_end, tol)
            || centred();
        // Whoever changes the words asks each text by itself where it ends:
        // a narrow one under a wide one has many a sentence end on a line's.
        let finished = !editing && p.width < 0.8 * widest && ends_sentence(&p.text);
        // The rest of an item hangs under its words, not under its marker.
        let hangs = editing && indent(c) <= 6.0 * size && list_marker(&p.text).is_some();
        let indented = (size..=6.0 * size).contains(&indent(c)) && indent(p) < 0.3 * size;
        if !(aligned || hangs) || finished || (indented && !hangs && !centred()) {
            parts.push(from..i);
            from = i;
        }
    }
    parts.push(from..column.len());
    parts
}

/// All of `lines` as one paragraph, whatever is between them: lines known to
/// belong together, as those of a block of text of its own do.
pub fn whole_paragraph(lines: &[TextLine]) -> Option<Paragraph> {
    (!lines.is_empty()).then(|| paragraph_of(lines, 0..lines.len()))
}

/// The paragraph of `lines[range]`: its box, direction, alignment and text.
fn paragraph_of(lines: &[TextLine], range: std::ops::Range<usize>) -> Paragraph {
    let group = &lines[range.clone()];
    let x0 = group.iter().map(|l| l.x).fold(f32::MAX, f32::min);
    let x1 = group.iter().map(|l| l.x + l.width).fold(f32::MIN, f32::max);
    let y0 = group.iter().map(|l| l.y).fold(f32::MAX, f32::min);
    let y1 = group
        .iter()
        .map(|l| l.y + l.height)
        .fold(f32::MIN, f32::max);
    let direction = group[0].direction;
    let size = group.iter().map(|l| l.height / 1.2).fold(0.0, f32::max);
    let leading = if group.len() > 1 {
        (group[1].y - group[0].y).abs()
    } else {
        size * 1.2
    };
    // Justification needs at least two full lines to be visible (the last line of a
    // paragraph is short whatever the alignment), so it is decided on the body; every
    // other alignment is decided on all lines, since a short last line still shares the
    // edge it is aligned to.
    let body = if group.len() > 2 {
        &group[..group.len() - 1]
    } else {
        group
    };
    let tol = 0.25 * size.max(1.0);
    let justified = group.len() > 2
        && body.iter().all(|l| close(l.x, x0, tol))
        && body.iter().all(|l| close(l.x + l.width, x1, tol));
    let (start_edge, end_edge): (EdgeFn, EdgeFn) = match direction {
        Direction::Rtl => (|l| l.x + l.width, |l| l.x),
        Direction::Ltr => (|l| l.x, |l| l.x + l.width),
    };
    let (start_target, end_target) = match direction {
        Direction::Rtl => (x1, x0),
        Direction::Ltr => (x0, x1),
    };
    let center = x0 + (x1 - x0) / 2.0;
    let alignment = if justified {
        Alignment::Justify
    } else if group
        .iter()
        .all(|l| close(start_edge(l), start_target, tol))
    {
        Alignment::Start
    } else if group.iter().all(|l| close(end_edge(l), end_target, tol)) {
        Alignment::End
    } else if group
        .iter()
        .all(|l| close(l.x + l.width / 2.0, center, tol))
    {
        Alignment::Center
    } else {
        Alignment::Start
    };
    Paragraph {
        lines: range.collect(),
        direction,
        alignment,
        bbox: (x0, y0, x1 - x0, y1 - y0),
        leading,
        font_size: size,
        text: group
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join(" "),
    }
}

/// One line produced by [`layout_paragraph`]: shaped glyphs plus the pen origin.
#[derive(Debug, Clone)]
pub struct LaidOutLine {
    pub text: String,
    pub glyphs: Vec<ShapedGlyph>,
    /// Which row it stands in, the first being 0: a blank line of the text
    /// is no line here, and keeps its row.
    pub row: usize,
    /// Whether the text ends it there, or it only ran out of room.
    pub ends: bool,
    /// Pen start in text space (the left end of the line, whatever the direction).
    pub x: f32,
    pub y: f32,
    /// Extra advance added to each space for justification, in 1/1000 em.
    pub space_stretch: f32,
    pub width: f32,
}

/// Where a reflowed paragraph goes, in the coordinate space of the caller.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayoutBox {
    pub left: f32,
    pub right: f32,
    /// Baseline of the first line; later lines step by `LayoutStyle::leading`
    /// (negative when the coordinate space has y growing upwards, as PDF does).
    pub first_baseline: f32,
}

/// How a reflowed paragraph is typeset.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayoutStyle {
    pub font_size: f32,
    pub leading: f32,
    pub direction: Direction,
    pub alignment: Alignment,
}

/// A line of a text that is set between two edges: which part of it, and where.
#[derive(Debug, Clone, PartialEq)]
pub struct SetLine {
    /// From its first letter to its last, in bytes.
    pub range: std::ops::Range<usize>,
    /// Which row it stands in, the first being 0: a blank line of the text
    /// is no line here, and keeps its row.
    pub row: usize,
    /// Whether the text ends it there, or it only ran out of room.
    pub ends: bool,
    /// Where the pen starts: its left end, whatever its direction.
    pub x: f32,
    pub y: f32,
    /// What each of its blanks is widened by, where the text is justified.
    pub stretch: f32,
    pub width: f32,
}

/// How a line its writer ended is set, beside what all of its text is: where
/// its rows begin, and which of its words have a place of their own.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Ruled {
    /// Where its first row begins and where those it runs on to do, from the
    /// edge the text starts at.
    pub first: f32,
    pub rest: f32,
    /// Where in the line, in bytes, words begin that stand no nearer to that
    /// edge than this: those after a number, a bullet or a tab.
    pub stops: Vec<(usize, f32)>,
    /// From where to where in the line, in bytes, the words go that stood in
    /// one row before the text was changed. They stay one where they nearly
    /// fit, and where one more word nearly would: another program measures a
    /// row a little otherwise.
    pub rows: Vec<(usize, usize)>,
    /// The direction it is read in. Without one, that of its first letter.
    pub base: Option<Direction>,
}

impl Ruled {
    /// The same for letters `times` as large.
    pub fn scaled(&self, times: f32) -> Ruled {
        Ruled {
            first: self.first * times,
            rest: self.rest * times,
            stops: (self.stops.iter())
                .map(|(at, from)| (*at, from * times))
                .collect(),
            rows: self.rows.clone(),
            base: self.base,
        }
    }
}

/// A text with one blank between two words and its own line ends, each
/// character with where the one it comes from starts in `text`.
pub fn single_spaced(text: &str) -> Vec<(usize, char)> {
    let mut out: Vec<(usize, char)> = vec![];
    for line in typed_lines(text) {
        let from = line.as_ptr() as usize - text.as_ptr() as usize;
        if !out.is_empty() {
            // The line end before it.
            out.push((from - 1, '\n'));
        }
        let mut blank: Option<usize> = None;
        let mut first = true;
        for (at, c) in line.char_indices() {
            if BLANKS.contains(&c) {
                blank.get_or_insert(from + at);
                continue;
            }
            if let Some(at) = blank.take().filter(|_| !first) {
                out.push((at, ' '));
            }
            first = false;
            out.push((from + at, c));
        }
    }
    out
}

/// Breaks a text that is single-spaced into lines no wider than the box, by
/// how wide `width_of` says a part of it is, and places them according to
/// the style. For an RTL paragraph the lines are pinned to the box's right
/// edge.
///
/// A line ends where the text starts a new one of its own (`\n`), and where it
/// runs out of room. Breaking for room happens at spaces only: Arabic and Latin
/// both break there, and the full UAX #14 line-breaking (ICU) is a later
/// refinement, tracked in STATUS.
///
/// `ruled` says how each of the text's own lines is set, in their order; one
/// it says nothing of begins at the edge. Words that have a place of their own
/// are a line here by themselves, in the row of those before them. What is
/// centred, or stands at the other edge, has no such places.
pub fn set_lines(
    text: &str,
    area: &LayoutBox,
    style: &LayoutStyle,
    ruled: &[Ruled],
    width_of: impl Fn(std::ops::Range<usize>) -> f32,
) -> Vec<SetLine> {
    let (x_left, x_right, alignment) = (area.left, area.right, style.alignment);
    let max_width = (x_right - x_left).max(1.0);
    // A row that filled the box fills it again: where its words stand was
    // rounded on the way.
    let slack = max_width * 0.001;
    let rtl = style.direction == Direction::Rtl;
    let from_start = matches!(alignment, Alignment::Start | Alignment::Justify);
    // What is set in so far that no room is left for words begins at the edge.
    let inset = |from: f32| {
        if from > 0.0 && from <= max_width * MOST_INSET {
            from
        } else {
            0.0
        }
    };
    let mut out = vec![];
    let (mut row, mut from) = (0, 0);
    for (number, typed) in text.split('\n').enumerate() {
        let rule = ruled.get(number).filter(|_| from_start);
        let (first, rest) = rule.map_or((0.0, 0.0), |r| (inset(r.first), inset(r.rest)));
        let parts = parts_at_stops(typed, from, rule.map_or(&[], |r| &r.stops));
        let mut rows = rule.map_or(&[][..], |r| &r.rows).iter().peekable();
        let line_start = from;
        from += typed.len() + 1;
        // Where the pen is on the row, where the last word ended before the
        // blank after it, and whether nothing stands on the row yet.
        let (mut pen, mut ended, mut fresh) = (first, first, true);
        // Where the words end that stood in the row before.
        let mut stood: Option<usize> = None;
        for (k, (stop, words)) in parts.iter().enumerate() {
            if let Some(stop) = stop.filter(|stop| !fresh && (ended..max_width).contains(stop)) {
                pen = stop;
            }
            let next = parts.get(k + 1).map(|(_, words)| words[0].start);
            let mut left = words.as_slice();
            while let [word, ..] = left {
                let to = |n: usize| word.start..left[n - 1].end;
                let room = max_width - pen;
                if fresh {
                    let at = word.start - line_start;
                    while rows.next_if(|(start, _)| *start < at).is_some() {}
                    let same = rows.next_if(|(start, _)| *start == at);
                    stood = same.map(|(_, end)| line_start + end);
                }
                let fit = most_that_fit(left.len(), |n| width_of(to(n)) <= room + slack);
                let as_before = stood.map(|end| left.partition_point(|word| word.end <= end));
                // Where the row after it began, which may begin there again.
                let after = rows.peek().map(|(start, _)| line_start + start);
                let broke = |n: usize| after.is_some() && left.get(n).map(|w| w.start) == after;
                let nearly = NEARLY * style.font_size;
                let fit = match as_before {
                    Some(n) if n + 1 == fit && broke(n) && width_of(to(fit)) > room - nearly => n,
                    Some(n) if n == fit + 1 && n > 1 && width_of(to(n)) <= room + nearly => n,
                    _ => fit,
                };
                if !fresh && fit == 1 && width_of(to(1)) > room + slack {
                    (row, pen, fresh) = (row + 1, rest, true);
                    continue;
                }
                let on = fit < left.len();
                // With the blank before the words that have their own place.
                let range = to(fit).start..next.filter(|_| !on).unwrap_or(to(fit).end);
                let width = width_of(range.clone());
                let justify = alignment == Alignment::Justify && on && fit > 1;
                let (stretch, width) = if justify {
                    ((room - width) / (fit - 1) as f32, room)
                } else if width > room + slack && fit > 1 {
                    // The blanks give what it is too wide.
                    ((room - width) / (fit - 1) as f32, room)
                } else {
                    (0.0, width)
                };
                let x = match alignment {
                    Alignment::Center => x_left + (x_right - x_left - width) / 2.0,
                    Alignment::Start | Alignment::Justify if rtl => x_right - pen - width,
                    Alignment::End if !rtl => x_right - width,
                    _ => x_left + pen,
                };
                out.push(SetLine {
                    range,
                    row,
                    ends: !on && next.is_none(),
                    x,
                    y: area.first_baseline + row as f32 * style.leading,
                    stretch,
                    width,
                });
                if on {
                    (row, pen, fresh) = (row + 1, rest, true);
                } else {
                    ended = pen + width_of(to(fit));
                    (pen, fresh) = (pen + width, false);
                }
                left = &left[fit..];
            }
        }
        row += 1;
    }
    out
}

/// What the words of a row may be off and still be the row they were, in their
/// size.
const NEARLY: f32 = 0.35;
/// The most of a line's width its rows are set in by.
const MOST_INSET: f32 = 0.5;

/// The words of a line that starts at `from` in its text, parted where some
/// have a place of their own: each part with that place, where it has one.
/// Words with no blank before them are cut off the ones they follow.
type Parts = Vec<(Option<f32>, Vec<std::ops::Range<usize>>)>;

fn parts_at_stops(typed: &str, from: usize, stops: &[(usize, f32)]) -> Parts {
    let mut stops = stops.iter().copied().peekable();
    let mut out: Parts = vec![];
    let mut start = 0;
    for word in typed.split(' ') {
        let end = start + word.len();
        let mut at = start;
        while at < end {
            // Those before the word are of words that are gone.
            while stops.next_if(|(stop, _)| *stop < at).is_some() {}
            let here = stops.next_if(|(stop, _)| *stop == at);
            let cut = stops.peek().map(|(stop, _)| *stop);
            let to = cut.filter(|cut| *cut < end && typed.is_char_boundary(*cut));
            let to = to.unwrap_or(end);
            let range = from + at..from + to;
            match out.last_mut().filter(|_| here.is_none()) {
                Some((_, words)) => words.push(range),
                None => out.push((here.map(|(_, place)| place), vec![range])),
            }
            at = to;
        }
        start = end + 1;
    }
    out
}

/// Breaks `text` into lines no wider than the box and places them according to
/// the style, in letters of one font: see [`set_lines`].
pub fn layout_paragraph(
    shaper: &Shaper,
    text: &str,
    area: &LayoutBox,
    style: &LayoutStyle,
) -> Vec<LaidOutLine> {
    let text: String = single_spaced(text).into_iter().map(|(_, c)| c).collect();
    let advance = |glyphs: &[ShapedGlyph]| glyphs.iter().map(|g| g.x_advance).sum::<f32>();
    let width_of = |range: std::ops::Range<usize>| {
        advance(&shaper.shape_line(&text[range])) * style.font_size / 1000.0
    };
    set_lines(&text, area, style, &[], width_of)
        .into_iter()
        .map(|line| LaidOutLine {
            glyphs: shaper.shape_line(&text[line.range.clone()]),
            text: text[line.range].to_string(),
            row: line.row,
            ends: line.ends,
            x: line.x,
            y: line.y,
            space_stretch: line.stretch * 1000.0 / style.font_size,
            width: line.width,
        })
        .collect()
}

/// How many of so many words stand on one line that `fits`: the first always
/// does, however wide it is.
///
/// Measured in steps that double and then halve. A line that was measured
/// again with each word it took, all of it every time, took fifteen seconds
/// when it was ten thousand letters long.
fn most_that_fit(words: usize, fits: impl Fn(usize) -> bool) -> usize {
    // So many fit, and so many do not.
    let (mut fit, mut over) = (1, words + 1);
    while fit + 1 < over {
        let tried = if over > words {
            (2 * fit).min(words)
        } else {
            (fit + over) / 2
        };
        if fits(tried) {
            fit = tried;
        } else {
            over = tried;
        }
    }
    fit
}

/// What stands between two words of a line and may be broken at. A
/// no-break space is not one of them.
const BLANKS: [char; 3] = [' ', '\t', '\r'];

/// The lines a text has of its own, from the first that says something to
/// the last: what is typed into a box often ends in an empty one.
pub fn typed_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let blank = |line: &&str| line.trim().is_empty();
    while lines.last().is_some_and(blank) {
        lines.pop();
    }
    let first = lines.iter().take_while(|line| blank(line)).count();
    lines.split_off(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

    fn line(text: &str, x: f32, y: f32, w: f32, dir: Direction) -> TextLine {
        TextLine {
            text: text.into(),
            x,
            y,
            width: w,
            height: 12.0,
            direction: dir,
            spans: vec![],
            turned: None,
        }
    }

    #[test]
    fn justified_rtl_block_is_one_paragraph_with_both_edges_aligned() {
        let lines = vec![
            line("السطر الأول من الفقرة", 100.0, 100.0, 400.0, Direction::Rtl),
            line(
                "السطر الثاني من الفقرة",
                100.0,
                120.0,
                400.0,
                Direction::Rtl,
            ),
            line("آخر سطر قصير", 320.0, 140.0, 180.0, Direction::Rtl),
        ];
        let p = detect_paragraphs(&lines);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].lines, vec![0, 1, 2]);
        assert_eq!(p[0].direction, Direction::Rtl);
        assert_eq!(p[0].alignment, Alignment::Justify);
        assert_eq!(p[0].leading, 20.0);
        assert_eq!(p[0].bbox, (100.0, 100.0, 400.0, 52.0));
        assert!(p[0].text.starts_with("السطر الأول"));
    }

    #[test]
    fn evenly_spaced_paragraphs_part_after_a_short_line_that_ends_a_sentence() {
        // Two justified paragraphs, the same 20 pt from line to line
        // throughout: nothing but the first one's short, finished last line
        // says where it ends.
        let lines = vec![
            line(
                "السطر الأول من الفقرة الأولى",
                100.0,
                100.0,
                400.0,
                Direction::Rtl,
            ),
            line(
                "السطر الثاني من الفقرة الأولى",
                100.0,
                120.0,
                400.0,
                Direction::Rtl,
            ),
            line("وآخر سطر منها.", 330.0, 140.0, 170.0, Direction::Rtl),
            line(
                "الفقرة الثانية تبدأ من الحافة",
                100.0,
                160.0,
                400.0,
                Direction::Rtl,
            ),
            line("وتنتهي هنا؟", 380.0, 180.0, 120.0, Direction::Rtl),
        ];
        let p = detect_paragraphs(&lines);
        let parts: Vec<Vec<usize>> = p.iter().map(|p| p.lines.clone()).collect();
        assert_eq!(parts, vec![vec![0, 1, 2], vec![3, 4]]);
        assert_eq!(p[0].alignment, Alignment::Justify);
        assert_eq!(p[1].text, "الفقرة الثانية تبدأ من الحافة وتنتهي هنا؟");
    }

    #[test]
    fn an_indented_line_after_a_full_one_starts_a_paragraph() {
        let lines = vec![
            line(
                "The first paragraph runs to",
                124.0,
                100.0,
                376.0,
                Direction::Ltr,
            ),
            line(
                "the very edge of the column and",
                100.0,
                120.0,
                400.0,
                Direction::Ltr,
            ),
            line(
                "ends exactly at the edge as well",
                100.0,
                140.0,
                400.0,
                Direction::Ltr,
            ),
            line(
                "The second begins indented",
                124.0,
                160.0,
                376.0,
                Direction::Ltr,
            ),
            line("and carries on", 100.0, 180.0, 150.0, Direction::Ltr),
        ];
        let parts: Vec<Vec<usize>> = detect_paragraphs(&lines)
            .iter()
            .map(|p| p.lines.clone())
            .collect();
        assert_eq!(parts, vec![vec![0, 1, 2], vec![3, 4]]);
    }

    #[test]
    fn short_lines_that_do_not_end_a_sentence_stay_together() {
        // An address, a list of names: short lines, no full stops.
        let lines = vec![
            line("شركة وراق للبرمجيات", 300.0, 100.0, 200.0, Direction::Rtl),
            line("طريق الملك فهد", 380.0, 120.0, 120.0, Direction::Rtl),
            line("الرياض", 440.0, 140.0, 60.0, Direction::Rtl),
        ];
        assert_eq!(detect_paragraphs(&lines).len(), 1);
    }

    #[test]
    fn a_far_away_line_and_a_direction_change_start_new_paragraphs() {
        let lines = vec![
            line("فقرة أولى", 100.0, 100.0, 300.0, Direction::Rtl),
            line("سطر ثان", 100.0, 118.0, 300.0, Direction::Rtl),
            line("A different block", 100.0, 300.0, 300.0, Direction::Ltr),
        ];
        let p = detect_paragraphs(&lines);
        assert_eq!(p.len(), 2);
        assert_eq!(p[1].direction, Direction::Ltr);
    }

    #[test]
    fn right_aligned_rtl_paragraph_is_detected_as_start_aligned() {
        let lines = vec![
            line("سطر طويل نسبياً", 200.0, 100.0, 300.0, Direction::Rtl),
            line("سطر أقصر", 350.0, 120.0, 150.0, Direction::Rtl),
        ];
        assert_eq!(detect_paragraphs(&lines)[0].alignment, Alignment::Start);
    }

    #[test]
    fn the_marker_an_item_begins_with() {
        use Marker::{Bullet, Count, Dash};
        for (text, marker) in [
            ("• Two hinges", Some(Bullet)),
            ("\u{F0B7} from a symbol face", Some(Bullet)),
            ("- Two hinges", Some(Dash)),
            ("1. Two hinges", Some(Count)),
            ("12) Two hinges", Some(Count)),
            ("(3) Two hinges", Some(Count)),
            ("5.1 The gate", None),
            ("5.1.2 The gate", Some(Count)),
            ("4- Two hinges", Some(Count)),
            ("a) Two hinges", Some(Count)),
            ("16b. Two hinges", Some(Count)),
            ("10.Who pays?", Some(Count)),
            ("أ- مفصلتان", Some(Count)),
            ("٢. مفصلتان", Some(Count)),
            ("\u{200F}١- مفصلتان", Some(Count)),
            ("’١‘ مفصلتان", Some(Count)),
            ("ج2- مفصلتان", Some(Count)),
            // What a sentence may begin with.
            ("2027. A year", None),
            ("3.5 metres", None),
            ("450 riyals", None),
            ("A gate", None),
            ("Mr. Saleh", None),
            ("و هكذا", None),
            // And a marker by itself is no item yet.
            ("1.", None),
            ("•", None),
            ("", None),
        ] {
            assert_eq!(list_marker(text), marker, "{text:?}");
        }
    }

    /// The texts of a page as whoever changes its words has them.
    fn texts(lines: &[TextLine]) -> Vec<Vec<usize>> {
        let whole = |of: usize, _: Vec<TextLine>| vec![(lines[of].clone(), None)];
        let (_, paragraphs) = edit_paragraphs(lines, |_, _| None, whole);
        paragraphs.into_iter().map(|p| p.lines).collect()
    }

    #[test]
    fn an_items_lines_hang_under_its_words() {
        let lines = vec![
            line(
                "1. The gate of the yard was",
                72.0,
                100.0,
                200.0,
                Direction::Ltr,
            ),
            line("looked at on Monday", 90.0, 114.0, 120.0, Direction::Ltr),
            line("and on Tuesday", 90.0, 128.0, 90.0, Direction::Ltr),
        ];
        assert_eq!(texts(&lines), [[0, 1, 2]]);
        assert_eq!(detect_paragraphs(&lines).len(), 2, "as it was for a reader");
    }

    #[test]
    fn centred_lines_are_one_text() {
        let lines = vec![
            line("Olive Yard Supplies", 200.0, 100.0, 200.0, Direction::Ltr),
            line("Riyadh", 270.0, 114.0, 60.0, Direction::Ltr),
            line(
                "Telephone 011 000 0000",
                180.0,
                128.0,
                240.0,
                Direction::Ltr,
            ),
        ];
        assert_eq!(texts(&lines), [[0, 1, 2]]);
    }

    /// Lines 2.8 times their size apart are one text where the page has them
    /// so all through, and two where it is once.
    #[test]
    fn lines_set_loosely_are_one_text() {
        let set = |ys: &[f32]| -> Vec<TextLine> {
            let ys = ys.iter();
            ys.map(|y| line("The gate of the yard", 72.0, *y, 200.0, Direction::Ltr))
                .collect()
        };
        assert_eq!(texts(&set(&[100.0, 128.0, 156.0, 184.0])), [[0, 1, 2, 3]]);
        assert_eq!(texts(&set(&[100.0, 114.0, 142.0])), [vec![0, 1], vec![2]]);
        assert_eq!(
            texts(&set(&[100.0, 135.0, 170.0, 205.0])).len(),
            4,
            "too far"
        );
    }

    /// A text as it is seen in a row that is read from the right: where it
    /// stands, which way it runs itself, and where its letters are then.
    fn seen(text: &str, x: f32, y: f32, way: Direction) -> TextLine {
        let at: Vec<usize> = text.char_indices().map(|(byte, _)| byte).collect();
        let mut spans = vec![(0.0, 0.0); at.len()];
        let mut next = x;
        for run in crate::bidi::visual_runs_in(text, Some(way)) {
            let mut of: Vec<usize> = (0..at.len())
                .filter(|k| run.range.contains(&at[*k]))
                .collect();
            if run.direction == Direction::Rtl {
                of.reverse();
            }
            for k in of {
                spans[k] = (next, next + 5.0);
                next += 5.0;
            }
        }
        TextLine {
            spans,
            ..line(text, x, y, next - x, Direction::Rtl)
        }
    }

    /// The texts of rows that are cut into these, and which way each runs.
    fn ways_of(rows: &[Vec<TextLine>]) -> Vec<(String, Direction)> {
        let lines: Vec<TextLine> = rows.iter().map(|row| row[0].clone()).collect();
        let cut = |of: usize, _: Vec<TextLine>| {
            rows[of].iter().map(|part| (part.clone(), None)).collect()
        };
        let (_, paragraphs) = edit_paragraphs(&lines, |_, _| None, cut);
        paragraphs
            .into_iter()
            .map(|p| (p.text, p.direction))
            .collect()
    }

    /// Set to begin at the right.
    fn from_right(text: &str, right: f32, y: f32) -> TextLine {
        seen(
            text,
            right - 5.0 * text.chars().count() as f32,
            y,
            Direction::Rtl,
        )
    }

    /// A contract with its English beside its Arabic. Only the last line of the
    /// English one has a sign that shows which way it runs; the one under it has
    /// none, and begins where that does.
    #[test]
    fn each_half_of_a_row_in_two_languages_runs_its_own_way() {
        let english = [
            "The First Party shall pay",
            "a salary at the end of",
            "each month.",
            "Term",
        ];
        let arabic = [
            "يدفع الطرف الأول راتباً",
            "شهرياً نظير العمل لديه",
            "في نهاية كل شهر.",
            "المدة",
        ];
        let rows: Vec<Vec<TextLine>> = (english.iter().zip(arabic).enumerate())
            .map(|(k, (english, arabic))| {
                let y = [100.0, 114.0, 128.0, 170.0][k];
                vec![
                    seen(english, 72.0, y, Direction::Ltr),
                    from_right(arabic, 500.0, y),
                ]
            })
            .collect();
        let whole =
            |lines: [&str; 4], way| [(lines[..3].join(" "), way), (lines[3].to_string(), way)];
        let mut texts = ways_of(&rows);
        texts.sort_by_key(|(_, way)| *way == Direction::Rtl);
        let expected = [
            whole(english, Direction::Ltr),
            whole(arabic, Direction::Rtl),
        ];
        assert_eq!(texts, expected.concat());
    }

    /// Names in Latin letters in a column of an Arabic table begin at its right
    /// edge, and run as the table does; those that begin at its left one do not.
    /// A number alone goes with what stands over it.
    #[test]
    fn names_in_a_table_run_from_the_edge_they_begin_at() {
        let names = ["HP LaserJet Pro", "Dell", "Microsoft Surface", "2027"];
        let rows = |from: Direction| -> Vec<Vec<TextLine>> {
            (names.iter().enumerate())
                .map(|(k, name)| {
                    let y = 100.0 + 40.0 * k as f32;
                    let name = match from {
                        Direction::Rtl => from_right(name, 300.0, y),
                        Direction::Ltr => seen(name, 72.0, y, Direction::Ltr),
                    };
                    vec![name, from_right("طابعة ليزر", 500.0, y)]
                })
                .collect()
        };
        for from in [Direction::Rtl, Direction::Ltr] {
            let texts = ways_of(&rows(from));
            for name in &names[..3] {
                let way = texts.iter().find(|(text, _)| text == name);
                assert_eq!(way.map(|(_, way)| *way), Some(from), "{name}");
            }
        }
    }

    /// Another table over them, whose texts end near to where the names end, says
    /// nothing of which way those run.
    #[test]
    fn a_table_with_other_edges_does_not_say_how_the_names_in_this_one_run() {
        let others = [("HP LaserJet Pro", 98.0), ("Microsoft Surface", 97.0)];
        let names = ["Abha", "Riyadh", "Taif"];
        let other = (others.iter().enumerate()).map(|(k, (text, end))| {
            let y = 100.0 + 30.0 * k as f32;
            vec![
                from_right(text, *end, y),
                from_right("طابعة ليزر", 500.0, y),
            ]
        });
        let own = (names.iter().enumerate()).map(|(k, name)| {
            let y = 200.0 + 40.0 * k as f32;
            vec![
                seen(name, 72.0, y, Direction::Ltr),
                from_right("مدينة", 500.0, y),
            ]
        });
        let texts = ways_of(&other.chain(own).collect::<Vec<_>>());
        for name in names {
            let way = texts.iter().find(|(text, _)| text == name);
            assert_eq!(way.map(|(_, way)| *way), Some(Direction::Ltr), "{name}");
        }
    }

    /// A cell of two lines beside one of one: the second has nothing beside
    /// it, and is wider than the first.
    #[test]
    fn the_words_of_a_cell_are_one_text_whatever_stands_beside_them() {
        let lines = vec![
            line("Hinge 450", 72.0, 100.0, 330.0, Direction::Ltr),
            line("and its pin of steel", 72.0, 114.0, 120.0, Direction::Ltr),
        ];
        let first = [
            line("Hinge", 72.0, 100.0, 30.0, Direction::Ltr),
            line("450", 380.0, 100.0, 22.0, Direction::Ltr),
        ];
        let texts = |known: bool| -> Vec<String> {
            let within = |cell: usize| known.then_some(cell);
            let cells = |of: usize, _: Vec<TextLine>| match of {
                0 => vec![(first[0].clone(), within(0)), (first[1].clone(), within(1))],
                _ => vec![(lines[of].clone(), within(0))],
            };
            let (_, paragraphs) = edit_paragraphs(&lines, |_, _| None, cells);
            paragraphs.into_iter().map(|p| p.text).collect()
        };
        assert_eq!(texts(true), ["Hinge and its pin of steel", "450"]);
        // Nor does it matter that no one knows they are a cell's: under the
        // first there is room for the second, up to what stands beside it.
        assert_eq!(texts(false), ["Hinge and its pin of steel", "450"]);
    }

    #[test]
    fn layout_breaks_at_spaces_and_right_aligns_rtl_lines() {
        let s = Shaper::new(AMIRI).unwrap();
        let text = "وراق محرر ملفات مفتوح المصدر يعمل دون حساب ويحفظ المستندات على جهاز المستخدم";
        let area = LayoutBox {
            left: 100.0,
            right: 300.0,
            first_baseline: 50.0,
        };
        let style = LayoutStyle {
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Start,
        };
        let lines = layout_paragraph(&s, text, &area, &style);
        assert!(
            lines.len() > 2,
            "expected several lines, got {}",
            lines.len()
        );
        for l in &lines {
            assert!(l.width <= 200.5, "line too wide: {} ({})", l.width, l.text);
            // RTL start alignment pins the RIGHT edge of every line
            assert!(
                (l.x + l.width - 300.0).abs() < 0.5,
                "line not right-aligned: x={} w={}",
                l.x,
                l.width
            );
        }
        assert_eq!(lines[0].y, 50.0);
        assert_eq!(lines[1].y, 70.0);
        // the reflowed text is the input again
        assert_eq!(
            lines
                .iter()
                .map(|l| l.text.clone())
                .collect::<Vec<_>>()
                .join(" "),
            text
        );
    }

    #[test]
    fn a_line_takes_the_words_it_would_take_one_at_a_time() {
        let s = Shaper::new(AMIRI).unwrap();
        let text =
            "Invoice 42 فاتورة رقم ١٢٣ for شركة المثال، شارع الملك فهد and more words to wrap";
        let words: Vec<&str> = text.split(' ').collect();
        for from in 0..words.len() {
            let rest = &words[from..];
            // How wide the line is with its first one, two, three words.
            let widths: Vec<f32> = (1..=rest.len())
                .map(|n| s.shape_line(&rest[..n].join(" ")))
                .map(|line| line.iter().map(|g| g.x_advance).sum())
                .collect();
            for most in (0..80).map(|k| k as f32 * 400.0) {
                let one_at_a_time = widths.iter().skip(1).take_while(|w| **w <= most).count() + 1;
                let fit = most_that_fit(rest.len(), |n| widths[n - 1] <= most);
                assert_eq!(fit, one_at_a_time, "{most} from {from}");
            }
        }
    }

    #[test]
    fn a_long_line_is_not_measured_again_for_each_of_its_words() {
        let measured = std::cell::Cell::new(0);
        let fit = most_that_fit(10_000, |words| {
            measured.set(measured.get() + words);
            true
        });
        assert_eq!(fit, 10_000);
        // All of it two or three times over.
        assert!(measured.get() < 30_000, "{}", measured.get());
    }

    #[test]
    fn a_text_is_spaced_once_and_says_where_each_letter_of_it_was() {
        let text = "\n  \n\tA\u{A0}b  \t c \r\n\n د é\n ";
        let spaced = single_spaced(text);
        let said: String = spaced.iter().map(|(_, c)| *c).collect();
        assert_eq!(said, "A\u{A0}b c\n\nد é");
        for (at, c) in spaced {
            let was = text[at..].chars().next().unwrap();
            assert_eq!(was, if c == ' ' && was == '\t' { was } else { c }, "{at}");
        }
        assert!(single_spaced(" \n\t\r\n").is_empty());
    }

    #[test]
    fn lines_are_set_by_the_width_their_words_are_said_to_have() {
        let area = LayoutBox {
            left: 10.0,
            right: 20.0,
            first_baseline: 50.0,
        };
        let style = |direction, alignment| LayoutStyle {
            font_size: 1.0,
            leading: 2.0,
            direction,
            alignment,
        };
        let text = "aa bb WW c\n\nd";
        // A capital is as wide as three others.
        let width = |range: std::ops::Range<usize>| -> f32 {
            let wide = |c: char| if c.is_uppercase() { 3.0 } else { 1.0 };
            text[range].chars().map(wide).sum()
        };
        let set = |direction, alignment| -> Vec<(String, usize, bool, f32, f32)> {
            set_lines(text, &area, &style(direction, alignment), &[], width)
                .into_iter()
                .map(|l| (text[l.range].to_string(), l.row, l.ends, l.x, l.stretch))
                .collect()
        };
        let line = |said: &str, row, ends, x, stretch| (said.to_string(), row, ends, x, stretch);
        assert_eq!(
            set(Direction::Ltr, Alignment::Justify),
            [
                line("aa bb", 0, false, 10.0, 5.0),
                line("WW c", 1, true, 10.0, 0.0),
                line("d", 3, true, 10.0, 0.0),
            ]
        );
        assert_eq!(
            set(Direction::Rtl, Alignment::Start),
            [
                line("aa bb", 0, false, 15.0, 0.0),
                line("WW c", 1, true, 12.0, 0.0),
                line("d", 3, true, 19.0, 0.0),
            ]
        );
        let middle = set(Direction::Ltr, Alignment::Center);
        assert_eq!(middle[1].3, 11.0);
        let end = set(Direction::Ltr, Alignment::End);
        assert_eq!(end[1].3, 12.0);
    }

    /// Lines of letters that are each as wide as their size, set in a box from
    /// 100 to 120: what each says, its row, whether it ends there, and where
    /// it starts.
    fn ruled(
        text: &str,
        rules: &[Ruled],
        direction: Direction,
        alignment: Alignment,
    ) -> Vec<(String, usize, bool, f32, f32)> {
        let area = LayoutBox {
            left: 100.0,
            right: 120.0,
            first_baseline: 0.0,
        };
        let style = LayoutStyle {
            font_size: 1.0,
            leading: 1.0,
            direction,
            alignment,
        };
        set_lines(text, &area, &style, rules, |range| range.len() as f32)
            .into_iter()
            .map(|l| (text[l.range].to_string(), l.row, l.ends, l.x, l.stretch))
            .collect()
    }

    #[test]
    fn an_item_goes_on_under_its_words_and_not_under_its_number() {
        let item = Ruled {
            first: 1.0,
            rest: 5.0,
            stops: vec![(3, 5.0)],
            rows: vec![],
            base: None,
        };
        let line = |said: &str, row, ends, x, stretch| (said.to_string(), row, ends, x, stretch);
        let text = "1. open the windows\n\nplain";
        let rules = [item];
        assert_eq!(
            ruled(text, &rules, Direction::Ltr, Alignment::Start),
            [
                line("1. ", 0, false, 101.0, 0.0),
                line("open the", 0, false, 105.0, 0.0),
                line("windows", 1, true, 105.0, 0.0),
                line("plain", 3, true, 100.0, 0.0),
            ]
        );
        // From the right edge, and the full row of a justified one is even.
        assert_eq!(
            ruled(text, &rules, Direction::Rtl, Alignment::Justify),
            [
                line("1. ", 0, false, 116.0, 0.0),
                line("open the", 0, false, 100.0, 7.0),
                line("windows", 1, true, 108.0, 0.0),
                line("plain", 3, true, 115.0, 0.0),
            ]
        );
        // A centred text has no edge to count from.
        let middle = ruled("1. open", &rules, Direction::Ltr, Alignment::Center);
        assert_eq!(middle, [line("1. open", 0, true, 106.5, 0.0)]);
    }

    #[test]
    fn words_keep_their_place_until_those_before_them_reach_it() {
        let at = |stops: Vec<(usize, f32)>| {
            [Ruled {
                stops,
                ..Ruled::default()
            }]
        };
        let starts = |text: &str, stops: Vec<(usize, f32)>| -> Vec<(usize, f32)> {
            let lines = ruled(text, &at(stops), Direction::Ltr, Alignment::Start);
            lines.iter().map(|l| (l.1, l.3 - 100.0)).collect()
        };
        assert_eq!(starts("To: us", vec![(4, 8.0)]), [(0, 0.0), (0, 8.0)]);
        // A blank narrower than the font's is left as it was.
        assert_eq!(starts("To: us", vec![(4, 3.5)]), [(0, 0.0), (0, 3.5)]);
        // No room before it: a blank, as between any two words.
        assert_eq!(starts("Until: us", vec![(7, 5.0)]), [(0, 0.0), (0, 7.0)]);
        // No room after it: the next row.
        assert_eq!(starts("To: them", vec![(4, 18.0)]), [(0, 0.0), (1, 0.0)]);
        // A place past the box, and one inside a letter, are none.
        assert_eq!(starts("To: us", vec![(4, 80.0)]), [(0, 0.0), (0, 4.0)]);
        assert_eq!(starts("éé", vec![(1, 9.0)]), [(0, 0.0)]);
        // Words set with no blank after their number are cut off it.
        assert_eq!(starts("1.open", vec![(2, 4.0)]), [(0, 0.0), (0, 4.0)]);
        // And what is set in too far begins at the edge.
        let far = [Ruled {
            first: 15.0,
            rest: f32::NAN,
            ..Ruled::default()
        }];
        let lines = ruled(
            "one two three four five",
            &far,
            Direction::Ltr,
            Alignment::Start,
        );
        assert!(lines.iter().all(|l| l.3 == 100.0), "{lines:?}");
    }

    #[test]
    fn the_words_after_a_marker_are_found() {
        for (line, words) in [
            ("1. Open", "Open"),
            ("10.Who pays?", "Who pays?"),
            ("•  The lift", "The lift"),
            ("\u{F0B7} الغداء", "الغداء"),
            ("1.افتح نوافذ", "افتح نوافذ"),
            ("  a) first", "first"),
            ("ج2- بند", "بند"),
        ] {
            let (_, at) = marker_and_words(line).unwrap();
            assert_eq!(&line[at..], words);
        }
        for line in ["2027. It", "word word", "1.", "• ", "3.5 kg"] {
            assert_eq!(marker_and_words(line), None, "{line}");
        }
    }

    #[test]
    fn a_word_wider_than_the_box_stands_alone() {
        let area = LayoutBox {
            left: 0.0,
            right: 5.0,
            first_baseline: 0.0,
        };
        let style = LayoutStyle {
            font_size: 1.0,
            leading: 1.0,
            direction: Direction::Ltr,
            alignment: Alignment::Justify,
        };
        let text = "a longer a b c";
        let lines = set_lines(text, &area, &style, &[], |range| range.len() as f32);
        let said: Vec<&str> = lines.iter().map(|l| &text[l.range.clone()]).collect();
        assert_eq!(said, ["a", "longer", "a b c"]);
        assert!(lines.iter().all(|l| l.stretch == 0.0 && l.x == 0.0));
    }

    #[test]
    fn a_line_ends_where_the_text_ends_it_and_a_blank_one_keeps_its_row() {
        let s = Shaper::new(AMIRI).unwrap();
        let area = LayoutBox {
            left: 0.0,
            right: 200.0,
            first_baseline: 50.0,
        };
        let style = LayoutStyle {
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Justify,
        };
        let text = "\nشركة المثال\r\nطريق الملك\tالرياض\n\nالرمز\n\n";
        let lines = layout_paragraph(&s, text, &area, &style);
        let said: Vec<(&str, usize, f32)> = lines
            .iter()
            .map(|l| (l.text.as_str(), l.row, l.y))
            .collect();
        assert_eq!(
            said,
            [
                ("شركة المثال", 0, 50.0),
                ("طريق الملك الرياض", 1, 70.0),
                ("الرمز", 3, 110.0)
            ]
        );
        // None of them was broken for room, so none is stretched to it.
        assert!(lines.iter().all(|l| l.space_stretch == 0.0));
        assert_eq!(typed_lines(" \n \n"), Vec::<&str>::new());
        assert_eq!(typed_lines("one"), ["one"]);
    }

    #[test]
    fn justification_stretches_spaces_on_every_line_but_the_last() {
        let s = Shaper::new(AMIRI).unwrap();
        let text = "وراق محرر ملفات مفتوح المصدر يعمل دون حساب ويحفظ المستندات على جهاز المستخدم";
        let area = LayoutBox {
            left: 100.0,
            right: 300.0,
            first_baseline: 50.0,
        };
        let style = LayoutStyle {
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Justify,
        };
        let lines = layout_paragraph(&s, text, &area, &style);
        let last = lines.len() - 1;
        for (i, l) in lines.iter().enumerate() {
            if i == last {
                assert_eq!(l.space_stretch, 0.0);
            } else {
                assert!(l.space_stretch > 0.0, "line {i} not stretched");
                assert!(
                    (l.width - 200.0).abs() < 0.01,
                    "justified line width {}",
                    l.width
                );
            }
        }
    }
}

#[cfg(test)]
mod columns_side_by_side {
    use super::*;

    /// The pieces of a line, each with where it begins and ends, and how far
    /// down the page it is.
    type Row<'a> = (f32, &'a [(&'a str, (f32, f32))]);

    /// A line of letters as wide as each other, from `x0` to `x1`.
    fn line(text: &str, (x0, x1): (f32, f32), y: f32) -> TextLine {
        let count = text.chars().count();
        let each = (x1 - x0) / count as f32;
        let at = |k: usize| x0 + each * k as f32;
        TextLine {
            text: text.into(),
            x: x0,
            y,
            width: x1 - x0,
            height: 12.0,
            direction: Direction::Ltr,
            spans: (0..count).map(|k| (at(k), at(k + 1))).collect(),
            turned: None,
        }
    }

    /// The texts of a page whose lines are these pieces side by side.
    fn texts(rows: &[Row<'_>]) -> Vec<String> {
        let lines: Vec<TextLine> = (rows.iter())
            .map(|(y, pieces)| {
                let said: Vec<&str> = pieces.iter().map(|(text, _)| *text).collect();
                let across = (pieces[0].1 .0, pieces[pieces.len() - 1].1 .1);
                line(&said.join(" "), across, *y)
            })
            .collect();
        let cuts = |of: usize, _: Vec<TextLine>| {
            let (y, pieces) = rows[of];
            let pieces = pieces.iter();
            pieces.map(|(text, x)| (line(text, *x, y), None)).collect()
        };
        let (_, paragraphs) = edit_paragraphs(&lines, |_, _| None, cuts);
        paragraphs.into_iter().map(|p| p.text).collect()
    }

    const SIDE: (f32, f32) = (60.0, 130.0);

    /// The side column has nothing beside the second line, which is the widest,
    /// nor beside the fourth.
    #[test]
    fn a_line_with_nothing_beside_it_is_still_its_columns() {
        let page: [Row<'_>; 4] = [
            (
                100.0,
                &[("Skills", SIDE), ("Led a team of", (200.0, 480.0))],
            ),
            (114.0, &[("six and closed the", (200.0, 520.0))]),
            (
                128.0,
                &[("Excel", SIDE), ("books in four days", (200.0, 500.0))],
            ),
            (142.0, &[("each month.", (200.0, 300.0))]),
        ];
        let work = "Led a team of six and closed the books in four days each month.";
        assert!(
            texts(&page).contains(&work.to_string()),
            "{:?}",
            texts(&page)
        );
    }

    /// The side column begins only beside the second line.
    #[test]
    fn a_line_over_one_with_something_beside_it_is_still_its_columns() {
        let page: [Row<'_>; 3] = [
            (100.0, &[("Led a team of six", (200.0, 520.0))]),
            (
                114.0,
                &[("Skills", SIDE), ("and closed the", (200.0, 490.0))],
            ),
            (128.0, &[("books.", (200.0, 240.0))]),
        ];
        let work = "Led a team of six and closed the books.";
        assert!(
            texts(&page).contains(&work.to_string()),
            "{:?}",
            texts(&page)
        );
    }

    /// A line as wide as the page, close over two columns and close under them,
    /// is neither column's.
    #[test]
    fn a_line_across_both_columns_is_neither_ones() {
        let page: [Row<'_>; 4] = [
            (100.0, &[("All of the page", (60.0, 520.0))]),
            (114.0, &[("Skills", SIDE), ("Led a team", (200.0, 490.0))]),
            (128.0, &[("Excel", SIDE), ("of six.", (200.0, 300.0))]),
            (142.0, &[("All of it again", (60.0, 520.0))]),
        ];
        let found = texts(&page);
        assert!(
            found.contains(&"Led a team of six.".to_string()),
            "{found:?}"
        );
        assert!(found.contains(&"All of the page".to_string()), "{found:?}");
        assert!(found.contains(&"All of it again".to_string()), "{found:?}");
    }

    /// A text as wide as the page that stands further over a column than the
    /// column's lines do over each other has no say in how wide that is.
    #[test]
    fn a_text_further_up_says_nothing_of_a_columns_width() {
        let right = (310.0, 530.0);
        let page: [Row<'_>; 5] = [
            (100.0, &[("All of the page", (60.0, 520.0))]),
            (112.0, &[("and all of it", (60.0, 430.0))]),
            (132.0, &[("The guard keeps", right)]),
            (144.0, &[("a list of names", right)]),
            (
                156.0,
                &[("Books", (60.0, 200.0)), ("at the gate.", (310.0, 470.0))],
            ),
        ];
        let text = "The guard keeps a list of names at the gate.";
        let found = texts(&page);
        assert!(found.iter().any(|own| own.ends_with(text)), "{found:?}");
    }
}
