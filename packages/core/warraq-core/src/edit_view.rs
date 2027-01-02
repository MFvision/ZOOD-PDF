//! A page's text as Edit holds it: its lines and paragraphs, and for each the
//! operators of the page's content that draw it — so that what is moved,
//! replaced or taken off is exactly the words that were meant.
//!
//! Where a paragraph's words are was not enough to go by. Taken up by where
//! their operators start, a line set close under another took that one with
//! it, and a line of Word's that starts with spaces nobody sees was left
//! behind. The renderer says which operator drew each letter, and the lines
//! say which letters they are read from.
use std::cell::{Cell, OnceCell};
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;

use warraq_pdf::blocks::{turn_and_scale, BlockInfo, Held, TextRun};
use warraq_pdf::word_looks::Seen;
use warraq_pdf::Matrix;
use warraq_text::{
    edit_paragraphs, is_mark_or_control, is_rtl_char, keep_as_seen, lines_beside, seen_numbers,
    whole_paragraph, AsRead, Paragraph, Piece, PositionedGlyph, SeenNumber, TextLine,
};

use crate::filled_in::{filled_in, ruled, Ruled};
use crate::line_ends::{Beside, Bounds, Cells, End, Sheet, Shelf};
use crate::line_looks::{at_one_place, PageLooks};
use crate::tables::{cell_pieces, FoundTable};
use crate::text::way_there;
use crate::word_looks::SeenLine;
use crate::{CoreError, Document, GlyphSet, Reading};

/// x, top, width and height in points.
pub(crate) type Rect = (f32, f32, f32, f32);

/// How far apart two accounts of where one operator starts may be, in points.
const SAME_PLACE: f32 = 0.1;
/// How many operators one of the two lists may hold that the other does not,
/// at one place: a hidden layer's form with all its text.
const MAX_SKIPPED: usize = 4096;
/// Comparisons made to pair one page's operators at most.
const MAX_COMPARED: usize = 4_000_000;
/// Pages whose text is kept for the next edit.
const MAX_CACHED: usize = 4;
/// Blocks of their own listed for one page at most: each is laid out and put
/// in its place among the others, and a page has no room for so many.
const MAX_BLOCKS: usize = 1000;
/// Letters of a page whose tables are looked for, at most. That takes the
/// longer the more there are, by their square, and is done again after each
/// correction; ten times as many as a page of small print has.
const MAX_LETTERS: usize = 100_000;

/// The pages read for an edit, until something is edited.
pub(crate) type Cache = std::cell::RefCell<HashMap<(usize, Reading), Rc<PageText>>>;

/// A letter a line is read from.
struct Letter {
    /// Where the pen stood as it was drawn, and how far it moved.
    x: f32,
    y: f32,
    advance: f32,
    size: f32,
    blank: bool,
    mark: bool,
    /// The run it is drawn in, and the one that starts that one's line.
    run: Option<(usize, usize)>,
}

impl Letter {
    fn of(glyph: &PositionedGlyph, run: Option<(usize, usize)>) -> Letter {
        let says = glyph.text.as_deref().unwrap_or("\u{FFFD}");
        Letter {
            x: glyph.x,
            y: glyph.y,
            advance: glyph.advance,
            size: glyph.size,
            blank: says.trim().is_empty(),
            mark: says.chars().next().is_some_and(is_mark_or_control),
            run,
        }
    }

    /// Its middle, across the page.
    fn middle(&self) -> f32 {
        self.x + self.advance / 2.0
    }

    /// Its size and its baseline; none for a space or a mark, which may have
    /// others than the words they stand in.
    fn set_in(&self) -> Option<(f32, f32)> {
        (!self.blank && !self.mark).then_some((self.size, self.y))
    }

    fn lead(&self) -> Option<usize> {
        self.run.map(|(_, lead)| lead)
    }
}

/// The size and the baseline that more than half of these letters share, to
/// a tenth of a point or so. A line's own are those of the letter in it that
/// stands highest, or comes first: a raised number's, or those of the heading
/// in the next column, and what replaced the words was drawn in them.
fn most_shared<'a>(letters: impl Iterator<Item = &'a Letter>) -> Option<(f32, f32)> {
    let mut kinds: HashMap<(i64, i64), (usize, (f32, f32))> = HashMap::new();
    let mut all = 0;
    for (size, baseline) in letters.filter_map(Letter::set_in) {
        let near = |v: f32| (v * 10.0).round() as i64;
        kinds
            .entry((near(size), near(baseline)))
            .or_insert((0, (size, baseline)))
            .0 += 1;
        all += 1;
    }
    // With those on the other side of a rounding.
    let about = |(size, baseline): (i64, i64)| -> usize {
        (-1..=1)
            .flat_map(|a| (-1..=1).map(move |b| (a, b)))
            .filter_map(|(a, b)| kinds.get(&(size.saturating_add(a), baseline.saturating_add(b))))
            .map(|(n, _)| n)
            .sum()
    };
    let (kind, (_, set_in)) = kinds.iter().max_by_key(|(kind, (n, _))| (*n, **kind))?;
    (2 * about(*kind) > all).then_some(*set_in)
}

/// The lines glyphs are read as, beside the words of the page that are `apart`
/// from them, each as most of its letters are set, with those letters and where
/// each is among the glyphs.
fn lines_as_set(
    glyphs: &[PositionedGlyph],
    apart: &[PositionedGlyph],
    runs_of: impl Fn(usize) -> Vec<Option<(usize, usize)>>,
) -> Vec<(TextLine, Vec<Letter>)> {
    as_set(lines_beside(glyphs, apart), glyphs, runs_of)
}

fn as_set(
    lines: Vec<(TextLine, Vec<usize>)>,
    glyphs: &[PositionedGlyph],
    runs_of: impl Fn(usize) -> Vec<Option<(usize, usize)>>,
) -> Vec<(TextLine, Vec<Letter>)> {
    lines
        .into_iter()
        .map(|(line, members)| {
            let letters: Vec<Letter> = members
                .into_iter()
                .flat_map(|g| runs_of(g).into_iter().map(move |run| (g, run)))
                .map(|(g, run)| Letter::of(&glyphs[g], run))
                .collect();
            let line = match most_shared(letters.iter()) {
                Some((size, baseline)) if line.turned.is_none() => line.set_in(size, baseline),
                _ => line,
            };
            (line, letters)
        })
        .collect()
}

/// A line of a page with its letters.
type Lettered = (TextLine, Vec<Letter>);

/// The lines of a page to be edited, what is filled in on the ruled lines of
/// a form told apart from them (`crate::filled_in`): those answers are the
/// last of the lines, as many as is said. And the rows of signs to write on.
fn lines_and_answers(
    glyphs: &[PositionedGlyph],
    apart: &[PositionedGlyph],
    runs_of: impl Fn(usize) -> Vec<Option<(usize, usize)>>,
) -> (Vec<Lettered>, usize, Vec<Ruled>) {
    let lines = lines_beside(glyphs, apart);
    let ruled = ruled(glyphs, &lines);
    let run_of = |g: usize| match runs_of(g).as_slice() {
        [Some((_, lead))] => Some(*lead),
        _ => None,
    };
    // Some of the glyphs, read by themselves.
    let read = |of: &[usize]| {
        let own: Vec<PositionedGlyph> = of.iter().map(|g| glyphs[*g].clone()).collect();
        lines_as_set(&own, apart, |k| runs_of(of[k]))
    };
    let mut answers = vec![];
    let mut taken = vec![false; glyphs.len()];
    for (_, own) in filled_in(glyphs, &lines, run_of) {
        if let Ok([line]) = <[_; 1]>::try_from(read(&own)) {
            own.iter().for_each(|g| taken[*g] = true);
            answers.push(line);
        }
    }
    if answers.is_empty() {
        return (as_set(lines, glyphs, runs_of), 0, ruled);
    }
    let rest: Vec<usize> = (0..glyphs.len()).filter(|g| !taken[*g]).collect();
    let (mut lines, count) = (read(&rest), answers.len());
    lines.extend(answers);
    (lines, count, ruled)
}

/// One reading of a page's text.
pub(crate) struct PageText {
    lines: Vec<TextLine>,
    /// How many of them, the last, are answers on a form's ruled lines.
    answers: usize,
    /// The rows of signs to write on.
    ruled: Vec<Ruled>,
    /// The letters of each line.
    letters: Vec<Vec<Letter>>,
    /// Runs none of these lines is read from, and where each starts, from
    /// the top of the page down: what they draw has no text, or says that it
    /// has none.
    unread: Vec<(usize, (f32, f32))>,
    blocks: Vec<BlockText>,
    cells: Rc<Cells>,
    /// What tells where its texts end, once that is asked; none where the
    /// page could not be.
    sheet: OnceCell<Option<Sheet>>,
    /// The box round where the letters and marks of each run start, by its
    /// lead, and of each block, by its number.
    starts: HashMap<Drawn, Starts>,
}

/// What draws some of a page's letters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Drawn {
    Run(usize),
    Block(u32),
}

/// The box round the points some letters are drawn from: left, top, right
/// and bottom, on the page as shown.
type Starts = (f32, f32, f32, f32);

fn with_start(of: Option<Starts>, (x, y): (f32, f32)) -> Starts {
    of.map_or((x, y, x, y), |(l, t, r, b)| {
        (l.min(x), t.min(y), r.max(x), b.max(y))
    })
}

/// A block of the page, in the order of its content, and the lines it is read
/// as.
struct BlockText {
    info: BlockInfo,
    /// From the frame its text is upright in, where its lines are, to the
    /// page as shown; and the scale of its own space there.
    upright: Matrix,
    scale: f32,
    lines: Vec<(TextLine, Vec<Letter>)>,
}

/// The lines of a page as the editor takes them, their paragraphs (whose
/// `lines` index them), and the runs that draw each line.
pub(crate) struct EditView {
    pub lines: Vec<TextLine>,
    pub paragraphs: Vec<Paragraph>,
    runs: Vec<BTreeSet<usize>>,
    /// Which of the page's lines each is a piece of.
    of: Vec<usize>,
}

/// A page's paragraphs as the editor holds them.
pub(crate) struct EditText {
    pub paragraphs: Vec<Paragraph>,
    pub held: Vec<HeldText>,
    page: Rc<PageText>,
    /// Which of the page's lines each of the editor's is a piece of.
    of: Vec<usize>,
}

/// Where a paragraph is and how it is set, in the frame its text is upright
/// in: that of the page as shown, unless the text runs up its margin or the
/// page was turned after a block was written.
#[derive(Debug, Clone)]
pub(crate) struct HeldText {
    /// Its block, when it is one of its own.
    pub block: Option<BlockInfo>,
    /// From that frame to the page as shown.
    pub upright: Matrix,
    pub lines: Vec<TextLine>,
    pub bbox: Rect,
    /// How often its writer ended it after each of its lines but the last, as
    /// far as that is known (`Layout::breaks`).
    pub breaks: Vec<u32>,
    /// How each of its lines was read, where a number of it was in another
    /// order (`as_set_again`).
    read: Vec<Option<AsRead>>,
    /// What draws it.
    pub held: Held,
    /// The ink of the signs it is written on, a form's line of underscores or
    /// dots, which is in nobody's way.
    pub on: Vec<Rect>,
}

/// For each operator the renderer met that shows text, which of the page's
/// runs it is. Both list the page's in the order they come, so they pair one
/// to one; where one of them met some that the other did not (a form on a
/// layer that is not shown), they are brought together again by where the
/// pen stands.
fn paired(runs: &[TextRun], shows: &[(f32, f32)]) -> Vec<Option<usize>> {
    // A run that carries on from the one before it says nothing of where it is.
    let agree = |r: usize, s: usize| -> bool {
        let (Some(run), Some((x, y))) = (runs.get(r), shows.get(s)) else {
            return true;
        };
        run.at
            .is_none_or(|(rx, ry)| (rx - x).abs() <= SAME_PLACE && (ry - y).abs() <= SAME_PLACE)
    };
    if runs.len() == shows.len() && (0..runs.len()).all(|k| agree(k, k)) {
        return (0..runs.len()).map(Some).collect();
    }
    let mut out = vec![None; shows.len()];
    let mut left = MAX_COMPARED;
    let (mut r, mut s) = (0, 0);
    while r < runs.len() && s < shows.len() {
        if agree(r, s) {
            out[s] = Some(r);
            (r, s) = (r + 1, s + 1);
            continue;
        }
        // Two that agree, and the two after them.
        let mut meets = |r: usize, s: usize| -> bool {
            left = left.saturating_sub(1);
            r < runs.len()
                && s < shows.len()
                && runs[r].at.is_some()
                && agree(r, s)
                && agree(r + 1, s + 1)
        };
        let ahead = (1..=MAX_SKIPPED).find_map(|n| {
            if meets(r + n, s) {
                Some((n, 0))
            } else if meets(r, s + n) {
                Some((0, n))
            } else if meets(r + n, s + n) {
                Some((n, n))
            } else {
                None
            }
        });
        let Some((a, b)) = ahead.filter(|_| left > 0) else {
            break;
        };
        (r, s) = (r + a, s + b);
    }
    out
}

impl PageText {
    /// The runs that draw each piece of the page's lines.
    fn runs_of(&self, pieces: &[Piece]) -> Vec<BTreeSet<usize>> {
        let mut out = vec![BTreeSet::new(); pieces.len()];
        let mut of: HashMap<usize, Vec<usize>> = HashMap::new();
        for (k, piece) in pieces.iter().enumerate() {
            of.entry(piece.of).or_default().push(k);
        }
        for (line, parts) in of {
            for letter in self.letters.get(line).into_iter().flatten() {
                let Some(lead) = letter.lead() else { continue };
                let middle = letter.middle();
                // How far it is from a piece: a mark may stand a little
                // outside the letters, and a space in the gutter between two
                // is nobody's.
                let off = |k: usize| {
                    let piece = &pieces[k].line;
                    (piece.x - middle)
                        .max(middle - (piece.x + piece.width))
                        .max(0.0)
                };
                let nearest = match parts.as_slice() {
                    [whole] => Some(*whole),
                    parts => (parts.iter().copied())
                        .min_by(|a, b| off(*a).total_cmp(&off(*b)))
                        .filter(|k| !letter.blank || off(*k) <= 0.01),
                };
                if let Some(k) = nearest {
                    out[k].insert(lead);
                }
            }
        }
        out
    }

    /// The lines as the editor takes them: a page set in columns — cards side
    /// by side, a table — cut into its columns, so each is a paragraph of its
    /// own (`warraq_text::edit_paragraphs`).
    ///
    /// A column can only be edited on its own when its text is drawn by runs
    /// of its own. Where two pieces of a line share one — the whole line is
    /// one operator, spaced out — that line stays whole, rather than let an
    /// edit to one column take its neighbour's text with it.
    fn view(&self) -> EditView {
        let set_in = |line: usize, (x0, x1): (f32, f32)| {
            let within = |l: &&Letter| (x0 - 0.01..=x1 + 0.01).contains(&l.middle());
            most_shared(self.letters.get(line)?.iter().filter(within))
        };
        let (form, answers) = self.lines.split_at(self.lines.len() - self.answers);
        let (mut pieces, mut paragraphs) =
            edit_paragraphs(form, set_in, |of, parts| self.cut(of, parts));
        // Each answer is a text of its own, whatever stands over and under it:
        // the last of the paragraphs, until they are put in their places.
        for (k, line) in answers.iter().enumerate() {
            let Some(mut para) = whole_paragraph(std::slice::from_ref(line)) else {
                continue;
            };
            para.lines = vec![pieces.len()];
            pieces.push(Piece {
                line: line.clone(),
                of: form.len() + k,
                cut: false,
            });
            paragraphs.push(para);
        }
        EditView {
            runs: self.runs_of(&pieces),
            of: pieces.iter().map(|piece| piece.of).collect(),
            lines: pieces.into_iter().map(|piece| piece.line).collect(),
            paragraphs,
        }
    }

    /// What a line is cut into, and the cell of a table each part is in: the
    /// parts its gutters make, cut again where a cell ends and another begins,
    /// as far as each part has runs of its own.
    fn cut(&self, of: usize, parts: Vec<TextLine>) -> Vec<(TextLine, Option<usize>)> {
        let beside = self.cells.lined_up.beside(&self.lines[of]);
        let boxes: Vec<Bounds> = beside.map(|(_, (bounds, _))| *bounds).collect();
        let cells: Vec<TextLine> = (parts.iter().cloned())
            .flat_map(|part| cell_pieces(part, &boxes))
            .collect();
        let whole = || vec![self.lines[of].clone()];
        let cut = [cells, parts].into_iter().find(|cut| self.apart(of, cut));
        // The one cell a part is in, if it is in no other.
        let within = |line: &TextLine| {
            let mut cells = self.cells.of(line);
            cells.next().filter(|_| cells.next().is_none())
        };
        (cut.unwrap_or_else(whole).into_iter())
            .map(|line| {
                let cell = within(&line);
                (line, cell)
            })
            .collect()
    }

    /// Whether each of these parts of a line is drawn by runs of its own.
    fn apart(&self, of: usize, parts: &[TextLine]) -> bool {
        if parts.len() < 2 {
            return true;
        }
        let pieces: Vec<Piece> = (parts.iter().cloned())
            .map(|line| Piece {
                line,
                of,
                cut: true,
            })
            .collect();
        let mut drawn = BTreeSet::new();
        (self.runs_of(&pieces).into_iter())
            .all(|runs| !runs.is_empty() && runs.into_iter().all(|run| drawn.insert(run)))
    }

    /// The texts one of the page's paragraphs is made of, each with its lines
    /// and how often its writer ended it after each but the last.
    fn parts(
        &self,
        view: &EditView,
        sheet: Option<(&Sheet, &Beside)>,
        para: Paragraph,
    ) -> Vec<(Paragraph, Vec<TextLine>, Vec<u32>)> {
        let of: Vec<usize> = (para.lines.iter().copied())
            .filter(|i| *i < view.lines.len())
            .collect();
        let lines: Vec<TextLine> = of.iter().map(|i| snug(view.lines[*i].clone())).collect();
        let Some((sheet, beside)) = sheet.filter(|_| lines.len() > 1) else {
            return vec![(para, lines, vec![])];
        };
        let ends = sheet.ends(&lines, beside);
        let mut out = vec![];
        let mut from = 0;
        for k in 0..lines.len() {
            if ends.get(k).is_some_and(|end| *end != End::Apart) {
                continue;
            }
            let own = &lines[from..=k];
            let breaks: Vec<u32> = (ends[from..k].iter())
                .map(|end| u32::from(*end == End::Ended))
                .collect();
            if let Some(mut part) = whole_paragraph(own) {
                part.lines = of[from..=k].to_vec();
                if let Some(said) = with_breaks(own, &breaks) {
                    part.text = said;
                }
                out.push((part, own.to_vec(), breaks));
            }
            from = k + 1;
        }
        out
    }

    /// The rows of signs that level lines are written on.
    fn written_on(&self, upright: Matrix, lines: &[TextLine]) -> Vec<Rect> {
        if upright != Matrix::IDENTITY {
            return vec![];
        }
        let under = |row: &&Ruled| {
            let (left, _, width, _) = row.ink;
            lines.iter().any(|line| {
                let size = line.height / 1.2;
                let level = (line.y + size - row.baseline).abs() <= 0.5 * size;
                level && line.x < left + width && line.x + line.width > left
            })
        };
        self.ruled.iter().filter(under).map(|row| row.ink).collect()
    }

    /// What draws a paragraph: the runs its lines are read from, and those
    /// that stand on its lines with nothing to read. Where no run could be
    /// told, whatever starts in its box.
    fn held(&self, view: &EditView, para: &Paragraph) -> Held {
        let mut runs: BTreeSet<usize> = BTreeSet::new();
        for &i in &para.lines {
            runs.extend(view.runs.get(i).into_iter().flatten());
        }
        if runs.is_empty() {
            return Held::Box(para.bbox);
        }
        for line in para.lines.iter().filter_map(|&i| view.lines.get(i)) {
            if line.turned.is_some() {
                continue;
            }
            let size = (line.height / 1.2).max(1.0);
            let baseline = line.y + line.height / 1.2;
            let (above, below) = (baseline - 0.35 * size, baseline + 0.35 * size);
            let first = self.unread.partition_point(|(_, (_, y))| *y < above);
            runs.extend(
                self.unread[first..]
                    .iter()
                    .take_while(|(_, (_, y))| *y <= below)
                    .filter(|(_, (x, _))| {
                        *x >= line.x - 0.2 * size && *x <= line.x + line.width + 0.2 * size
                    })
                    .map(|(run, _)| *run),
            );
        }
        Held::Runs(runs.into_iter().collect())
    }
}

/// A figure that stands off its line is smaller than this much of its size.
const SMALL: f32 = 0.85;

/// The most figures that are looked at for one over another: a line has a few
/// at one place, and a made-up page thirty thousand.
const MAX_OVER: usize = 64;

/// How the characters of a line stand on the page, told by the letters they
/// are read from, which `back` takes to the frame the line is in.
fn seen(line: &TextLine, letters: &[Letter], back: Matrix) -> SeenLine {
    let chars: Vec<char> = line.text.chars().collect();
    let size = line.height / 1.2;
    let baseline = line.y + size;
    let (left, right) = (line.x - size, line.x + line.width + size);
    // The middle of each that says something, its baseline, and itself: from
    // left to right.
    let mut placed: Vec<(f32, f32, &Letter)> = (letters.iter())
        .filter(|letter| letter.set_in().is_some())
        .map(|letter| {
            let (x, y) = back.apply(letter.x, letter.y);
            (x + letter.advance / 2.0, y, letter)
        })
        .filter(|(x, ..)| (left..=right).contains(x))
        .collect();
    placed.sort_by(|a, b| a.0.total_cmp(&b.0));
    // Where among them the figures are, those that stand higher than the
    // line's letters and those under them.
    let (high, low): (Vec<usize>, Vec<usize>) = (placed.iter().enumerate())
        .filter(|(_, (.., letter))| letter.size < SMALL * size)
        .map(|(i, _)| i)
        .partition(|i| placed[*i].1 <= baseline);
    let of = |k: usize, c: char| -> Option<Seen> {
        let (x0, x1) = *line.spans.get(k)?;
        let middle = (x0 + x1) / 2.0;
        let next = placed.partition_point(|(x, ..)| *x < middle);
        let off = |x: f32| (x - middle).abs();
        let first = next.saturating_sub(1);
        // Of two figures over each other (SO₄²⁻) the lowered one is said first.
        let (said, to_say) = at_one_place(line, k, middle);
        let figure = |of: &[usize]| {
            (of[of.partition_point(|i| *i < first)..].iter())
                .map(|i| &placed[*i])
                .take_while(|(x, ..)| *x <= middle + size)
                .take(MAX_OVER)
                .find(|(x, _, letter)| off(*x) <= letter.advance / 2.0)
        };
        let over = (said || to_say).then(|| figure(&low).zip(figure(&high)));
        let (x, y, letter) = match over.flatten() {
            Some((low, _)) if to_say => low,
            Some((_, high)) => high,
            None => (placed[first..].iter())
                .take(2)
                .min_by(|a, b| off(a.0).total_cmp(&off(b.0)))?,
        };
        let (run, _) = letter.run.filter(|_| off(*x) <= size / 2.0)?;
        let above = baseline - y;
        // Programs lower single letters of a joined word, as its font says:
        // one is raised only where it is smaller than the others too.
        let raised = letter.size < SMALL * size && above > 0.12 * size;
        Some(Seen {
            run,
            size: letter.size,
            above: if is_rtl_char(c) && !raised {
                0.0
            } else {
                above
            },
        })
    };
    let known = line.spans.len() == chars.len();
    let says = |c: char| known && !c.is_whitespace() && !is_mark_or_control(c);
    SeenLine {
        seen: (chars.iter().enumerate())
            .map(|(k, c)| of(k, *c).filter(|_| says(*c)))
            .collect(),
        chars,
    }
}

/// Where the text of each cell of the page's table number `at` is, and the
/// row it is in.
fn cells_of(at: usize, table: &FoundTable) -> Vec<(Bounds, (usize, usize))> {
    let mut out = vec![];
    let mut row = 0;
    for (cells, goes_on) in table.grid.iter().zip(table.rows_that_go_on()) {
        row += usize::from(!goes_on);
        let bounds = cells.iter().flatten().filter_map(|cell| cell.bounds);
        out.extend(bounds.map(|bounds| (bounds, (at, row))));
    }
    out
}

/// A turned line as a level one, and the turn that takes it back.
fn level(line: &TextLine) -> Option<(TextLine, Matrix)> {
    let turned = line.turned.as_ref()?;
    let x0 = turned.spans.iter().map(|s| s.0).fold(f32::MAX, f32::min);
    let x1 = turned.spans.iter().map(|s| s.1).fold(f32::MIN, f32::max);
    if turned.spans.is_empty() || !(x1 > x0 && turned.size > 0.0) {
        return None;
    }
    let (s, c) = turned.angle.sin_cos();
    Some((
        TextLine {
            text: line.text.clone(),
            x: x0,
            y: turned.baseline - turned.size,
            width: x1 - x0,
            height: 1.2 * turned.size,
            direction: line.direction,
            spans: turned.spans.clone(),
            turned: None,
        },
        Matrix([c, -s, s, c, 0.0, 0.0]),
    ))
}

/// A line with the box of its letters: a line's own box takes its last letter
/// to be as wide as most are, and an Arabic line that starts with an alef (and
/// most start with one) reached past its real edge, so what replaced it began
/// that much further right.
fn snug(mut line: TextLine) -> TextLine {
    if line.turned.is_none() && line.spans.len() == line.text.chars().count() {
        let letters = || {
            line.text
                .chars()
                .zip(&line.spans)
                .filter(|(c, _)| !c.is_whitespace())
                .map(|(_, span)| *span)
        };
        let x0 = letters().map(|s| s.0).fold(f32::MAX, f32::min);
        let x1 = letters().map(|s| s.1).fold(f32::MIN, f32::max);
        if x1 > x0 && x0.is_finite() && x1.is_finite() {
            (line.x, line.width) = (x0, x1 - x0);
        }
    }
    line
}

/// The box round lines; `otherwise` when there are none.
fn round(lines: &[TextLine], otherwise: Rect) -> Rect {
    if lines.is_empty() {
        return otherwise;
    }
    let left = lines.iter().map(|l| l.x).fold(f32::MAX, f32::min);
    let top = lines.iter().map(|l| l.y).fold(f32::MAX, f32::min);
    let right = lines.iter().map(|l| l.x + l.width).fold(f32::MIN, f32::max);
    let bottom = lines
        .iter()
        .map(|l| l.y + l.height)
        .fold(f32::MIN, f32::max);
    (left, top, right - left, bottom - top)
}

impl EditText {
    /// The box round all of the page's level text, which shows where its
    /// margins are.
    pub fn level_text(&self) -> Option<Rect> {
        let level = |h: &&HeldText| h.upright == Matrix::IDENTITY;
        let boxes = || self.held.iter().filter(level).map(|h| h.bbox);
        let left = boxes().map(|b| b.0).fold(f32::MAX, f32::min);
        let top = boxes().map(|b| b.1).fold(f32::MAX, f32::min);
        let right = boxes().map(|b| b.0 + b.2).fold(f32::MIN, f32::max);
        let bottom = boxes().map(|b| b.1 + b.3).fold(f32::MIN, f32::max);
        boxes()
            .next()
            .map(|_| (left, top, right - left, bottom - top))
    }

    /// Where the letters of the text close under text `at` begin, in its frame.
    fn under(&self, at: usize) -> Option<f32> {
        let own = self.held.get(at)?;
        let (x, y, w, h) = own.bbox;
        let (size, _) = own.first();
        let close = |h: &&HeldText| {
            let (ox, oy, ow, _) = h.bbox;
            ox < x + w && ox + ow > x && oy > y + 0.5 * size
        };
        let others = self.held.iter().enumerate();
        others
            .filter(|(k, other)| *k != at && other.upright == own.upright)
            .map(|(_, other)| other)
            .filter(close)
            // The tallest letters stop short of the top of their line.
            .map(|other| other.bbox.1 + 0.15 * other.first().0)
            .filter(|top| *top >= y + h - 0.35 * size)
            .min_by(f32::total_cmp)
    }

    /// Whether a text stands on the first line of text `at`, on either side of
    /// it, as the cells of a row do.
    fn beside(&self, at: usize) -> bool {
        let Some(own) = self.held.get(at) else {
            return false;
        };
        let (x, _, w, _) = own.bbox;
        let (size, base) = own.first();
        let others = self.held.iter().enumerate();
        others
            .filter(|(k, other)| *k != at && other.upright == own.upright)
            .flat_map(|(_, other)| &other.lines)
            .any(|line| {
                let on = line.y + line.height / 1.2;
                (on - base).abs() <= 0.05 * size && (line.x >= x + w || line.x + line.width <= x)
            })
    }

    /// How each letter of a text stands on the page.
    pub fn seen(&self, at: usize) -> Vec<SeenLine> {
        let (Some(para), Some(how)) = (self.paragraphs.get(at), self.held.get(at)) else {
            return vec![];
        };
        let block = how.block.as_ref().map(|block| block.id);
        let block = self.page.blocks.iter().find(|b| Some(b.info.id) == block);
        // A block's letters are in the frame its lines are in already.
        let upright = block.map_or(how.upright, |_| Matrix::IDENTITY);
        let back = upright.invert().unwrap_or(Matrix::IDENTITY);
        let letters = |k: usize| -> Option<&Vec<Letter>> {
            match block {
                Some(block) => block.lines.get(k).map(|(_, letters)| letters),
                None => self.page.letters.get(*self.of.get(*para.lines.get(k)?)?),
            }
        };
        (how.lines.iter().enumerate())
            .map(|(k, line)| seen(line, letters(k).map_or(&[], |l| l), back))
            .collect()
    }

    /// A text, how it is held, and the box round all of the page's level
    /// text.
    pub fn take(mut self, at: usize) -> (Paragraph, HeldText, Around) {
        let around = Around {
            text: self.level_text(),
            under: self.under(at),
            beside: self.beside(at),
        };
        (
            self.paragraphs.swap_remove(at),
            self.held.swap_remove(at),
            around,
        )
    }
}

/// What stands round a text on its page.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Around {
    /// The box round all of the page's level text, this one too.
    pub text: Option<Rect>,
    /// Where the letters of the text close under it begin, in its frame.
    pub under: Option<f32>,
    /// Whether another text stands on its first line, which it then keeps to.
    pub beside: bool,
}

/// The box round a box that is turned.
pub(crate) fn turned_box(m: Matrix, (x, y, w, h): Rect) -> Rect {
    if m == Matrix::IDENTITY {
        return (x, y, w, h);
    }
    let corners = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)].map(|(x, y)| m.apply(x, y));
    let left = corners.iter().map(|p| p.0).fold(f32::MAX, f32::min);
    let right = corners.iter().map(|p| p.0).fold(f32::MIN, f32::max);
    let top = corners.iter().map(|p| p.1).fold(f32::MAX, f32::min);
    let bottom = corners.iter().map(|p| p.1).fold(f32::MIN, f32::max);
    (left, top, right - left, bottom - top)
}

/// The glyphs of the page as shown, in the frame `upright` takes to it.
fn in_frame(glyphs: &[PositionedGlyph], upright: Matrix) -> Vec<PositionedGlyph> {
    let back = (upright != Matrix::IDENTITY)
        .then(|| upright.invert())
        .flatten();
    let Some(back) = back else {
        return glyphs.to_vec();
    };
    let turn = (-upright.0[1]).atan2(upright.0[0]);
    glyphs
        .iter()
        .cloned()
        .map(|mut g| {
            (g.x, g.y) = back.apply(g.x, g.y);
            let angle = g.angle - turn;
            g.angle = angle.sin().atan2(angle.cos());
            if g.angle.abs() < 0.01 {
                g.angle = 0.0;
            }
            g
        })
        .collect()
}

/// Where among the page's paragraphs a block is read. In a row of others, in
/// its turn; else after the nearest one above it that it stands under, or
/// before the first below it. So a paragraph that is changed where it stands
/// keeps its number, and someone who steps through the page meets the words
/// where they see them.
///
/// One that stands on another, as an answer on its form's line does, comes
/// after that one: the editor lays their boxes over each other in this
/// order, and under the line's the answer's could not be pressed.
fn place_in_reading(paragraphs: &[Paragraph], block: &Paragraph) -> usize {
    let (x, y, w, h) = block.bbox;
    let size = block.font_size.max(1.0);
    let boxes = || paragraphs.iter().map(|p| p.bbox).enumerate();
    let under = |(bx, by, bw, bh): Rect| {
        let (middle, half) = (y + h / 2.0, 0.5 * size);
        x >= bx - half && x + w <= bx + bw + half && bw > w && (by..=by + bh).contains(&middle)
    };
    if let Some((i, line)) = boxes().find(|(_, b)| under(*b)) {
        // After the answers over it, and before it on the same line.
        let from_right = paragraphs[i].direction == warraq_text::Direction::Rtl;
        let earlier = |p: &&Paragraph| {
            let (left, above, width, height) = p.bbox;
            let level = (above + height / 2.0 - (y + h / 2.0)).abs() <= 0.5 * size;
            let first = if from_right { left > x } else { left < x };
            let over = above + height / 2.0 < y + h / 2.0;
            width < line.2 && above >= line.1 - size && if level { first } else { over }
        };
        return i + 1 + paragraphs[i + 1..].iter().take_while(earlier).count();
    }
    let beside = || boxes().filter(|(_, b)| (b.0 + b.2).min(x + w) > b.0.max(x));
    let above = beside()
        .filter(|(_, b)| b.1 < y - 0.3 * size)
        .max_by(|(_, a), (_, b)| (a.1 + a.3).total_cmp(&(b.1 + b.3)));
    // Close under one of its size: of the same column.
    if let Some((i, b)) = above {
        let like = (paragraphs[i].font_size - block.font_size).abs() <= 0.3 * size;
        if like && y - (b.1 + b.3) < size {
            return i + 1;
        }
    }
    let row: Vec<(usize, Rect)> = boxes()
        .filter(|(_, b)| (b.1 - y).abs() <= 0.5 * size)
        .collect();
    if let (Some((first, a)), Some((last, b))) = (row.first(), row.last()) {
        let from_right = if first == last {
            block.direction == warraq_text::Direction::Rtl
        } else {
            a.0 > b.0
        };
        let after = |b: &Rect| if from_right { b.0 < x } else { b.0 > x };
        return row
            .iter()
            .find(|(_, b)| after(b))
            .map_or(last + 1, |(i, _)| *i);
    }
    let below = beside()
        .filter(|(_, b)| b.1 >= y)
        .min_by(|(_, a), (_, b)| a.1.total_cmp(&b.1));
    match (above, below) {
        (Some((i, _)), _) => i + 1,
        (None, Some((i, _))) => i,
        // Beside nothing at all: by its height on the page.
        (None, None) => paragraphs
            .iter()
            .position(|p| p.bbox.1 > y)
            .unwrap_or(paragraphs.len()),
    }
}

impl HeldText {
    /// The size of its first line, and that line's baseline.
    pub fn first(&self) -> (f32, f32) {
        let line = self.lines.first();
        let size = line.map_or(1.0, |l| (l.height / 1.2).max(1.0));
        (size, line.map_or(self.bbox.1, |l| l.y) + size)
    }

    /// The left and right edges a block's text is kept between, in the
    /// frame its lines are in.
    pub fn kept_edges(&self) -> Option<(f32, f32)> {
        let block = self.block.as_ref()?;
        let (a, b) = block.layout.edges?;
        let back = block.to_shown.then(self.upright.invert()?);
        let (x0, x1) = (back.apply(a, 0.0).0, back.apply(b, 0.0).0);
        (x0.is_finite() && x1.is_finite() && x1 > x0).then_some((x0, x1))
    }

    /// The edges it is set between: those it is kept between, or its own.
    pub fn edges(&self) -> (f32, f32) {
        let (x, _, w, _) = self.bbox;
        self.kept_edges().unwrap_or((x, x + w))
    }

    /// The edges its lines wrap between when other words are set in it:
    /// those it is kept between or, where its lines ran out of room, its
    /// own. None when they run on into the free room beside them.
    pub fn wraps(&self) -> Option<(f32, f32)> {
        self.kept_edges()
            .or_else(|| (self.lines.len() > 1 && !self.typed()).then(|| self.edges()))
    }

    /// The numbers of its text, which is `said`, that turn round when something
    /// else stands before them; and where each begins among the characters of
    /// it.
    pub fn numbers(&self, said: &Paragraph) -> Vec<(usize, SeenNumber)> {
        let way = way_there(said, &self.lines)(&said.text);
        let text: Vec<char> = said.text.chars().collect();
        // Where each line begins: one blank is between two, or the breaks.
        let known = self.breaks.len() + 1 == self.lines.len();
        let mut from = 0;
        let starts: Vec<usize> = (self.lines.iter().enumerate())
            .map(|(k, line)| {
                let breaks = self.breaks.get(k).filter(|_| known);
                let start = from;
                from += line.text.chars().count() + breaks.map_or(1, |n| (*n).max(1) as usize);
                start
            })
            .collect();
        let numbers = seen_numbers(&self.lines, &self.read, way, |k| ends(&self.breaks, k));
        (numbers.into_iter())
            .map(|number| (starts[number.line] + number.at.start, number))
            .filter(|(from, number)| {
                let its = self.lines[number.line].text.chars();
                let its = its.skip(number.at.start).take(number.at.len());
                let there = text.get(*from..*from + number.at.len());
                there.is_some_and(|there| its.eq(there.iter().copied()))
            })
            .collect()
    }

    /// Whether its writer ended each of its lines, so that none of them is
    /// known to have run out of room.
    fn typed(&self) -> bool {
        self.breaks.len() + 1 == self.lines.len() && self.breaks.iter().all(|n| *n > 0)
    }
}

/// The text of a block's lines: a space where one ran out of room, and the
/// breaks the person made. `None` when they are not those it was drawn with.
fn with_breaks(lines: &[TextLine], breaks: &[u32]) -> Option<String> {
    if breaks.len() + 1 != lines.len() {
        return None;
    }
    let mut out = String::new();
    for (k, line) in lines.iter().enumerate() {
        match k.checked_sub(1).map(|k| breaks[k]) {
            None => {}
            Some(0) => out.push(' '),
            Some(n) => out.extend((0..n).map(|_| '\n')),
        }
        out.push_str(&line.text);
    }
    Some(out)
}

/// Takes the numbers of a text in the order in which they are seen as they are
/// when it is set again: in the box it is corrected in, and on the page after.
/// Answers how each of its lines was read.
fn as_set_again(
    para: &mut Paragraph,
    lines: &mut [TextLine],
    breaks: &[u32],
) -> Vec<Option<AsRead>> {
    let way = way_there(para, lines)(&para.text);
    let read = keep_as_seen(lines, way, |k| ends(breaks, k));
    if read.iter().any(Option::is_some) {
        let said = with_breaks(lines, breaks).or_else(|| Some(whole_paragraph(lines)?.text));
        if let Some(said) = said {
            para.text = said;
        }
    }
    read
}

/// Whether its writer ended a text after the line `k` of it.
fn ends(breaks: &[u32], k: usize) -> bool {
    breaks.get(k).is_some_and(|n| *n > 0)
}

/// A block's letters as a line, when none of them says anything: a file whose
/// font does not say what its letters are is still one whose words can be
/// moved, and moved again.
fn unreadable(glyphs: &[PositionedGlyph]) -> Option<TextLine> {
    let seen = || glyphs.iter().filter(|g| g.size > 0.0);
    let size = seen().map(|g| g.size).max_by(f32::total_cmp)?;
    let left = seen().map(|g| g.x).fold(f32::MAX, f32::min);
    let right = seen().map(|g| g.x + g.advance).fold(f32::MIN, f32::max);
    let baseline = seen().map(|g| g.y).fold(f32::MIN, f32::max);
    Some(TextLine {
        text: "\u{FFFD}".into(),
        x: left,
        y: baseline - size,
        width: (right - left).max(0.1),
        height: 1.2 * size,
        direction: warraq_text::Direction::Ltr,
        spans: vec![],
        turned: None,
    })
}

impl Document {
    /// A page's text and what draws it, from one reading of the page.
    fn page_text(&self, index: usize, reading: Reading) -> Result<Rc<PageText>, CoreError> {
        if let Some(known) = self.edit_cache.borrow().get(&(index, reading)) {
            return Ok(known.clone());
        }
        let page = self.read_glyph_sets(index, &[reading])?;
        let set = page.sets.into_iter().next().unwrap_or_default();
        // A page whose content is too long to edit is still read.
        let (runs, blocks) = self.pdf.text_runs(index).unwrap_or_default();
        let run_of = paired(&runs, &page.shows);
        let drawn_in = |glyph: usize| {
            let show = *page.drawn_by.get(glyph)?;
            let run = run_of.get(show as usize).copied().flatten()?;
            Some((run, runs[run].lead))
        };
        // The runs each letter is drawn in: those of all that one marked with
        // its text stands for.
        let drawn = |set: &GlyphSet| {
            let mut from: Vec<Vec<Option<(usize, usize)>>> = vec![vec![]; set.glyphs.len()];
            for (glyph, home) in &set.from {
                if let Some(home) = home {
                    from[*home].push(drawn_in(*glyph));
                }
            }
            from
        };
        let from = drawn(&set);
        let runs_of = |g: usize| from[g].clone();
        // What was written here is no part of these lines, but tells how a
        // number beside it is read.
        let apart = page.blocks.iter().filter(|_| reading == Reading::Own);
        let apart = (apart.flat_map(|(_, set)| &set.glyphs).cloned()).collect::<Vec<_>>();
        // What is exported is read across the page, answers in their lines.
        let (lines, answers, ruled) = match reading {
            Reading::Own => lines_and_answers(&set.glyphs, &apart, runs_of),
            _ => (lines_as_set(&set.glyphs, &apart, runs_of), 0, vec![]),
        };
        let (lines, letters): (Vec<TextLine>, Vec<Vec<Letter>>) = lines.into_iter().unzip();
        let read: BTreeSet<usize> = (letters.iter().flatten())
            .filter_map(Letter::lead)
            .collect();
        let mut unread: Vec<(usize, (f32, f32))> = runs
            .iter()
            .enumerate()
            .filter(|(k, run)| run.block.is_none() && !read.contains(k))
            .filter_map(|(k, run)| Some((k, run.at?)))
            .filter(|(_, (x, y))| x.is_finite() && y.is_finite())
            .collect();
        unread.sort_by(|(_, a), (_, b)| a.1.total_cmp(&b.1));
        // Words that can be read can be edited, whether or not the rest of
        // the page can be drawn.
        let mut known: HashMap<u32, BlockInfo> = blocks.into_iter().map(|b| (b.id, b)).collect();
        let blocks = (page.blocks.iter())
            .take(MAX_BLOCKS)
            .filter_map(|(id, set)| {
                let info = known.remove(id)?;
                let (upright, scale) =
                    turn_and_scale(info.to_shown).unwrap_or((Matrix::IDENTITY, 1.0));
                let (glyphs, from) = (in_frame(&set.glyphs, upright), drawn(set));
                let mut lines: Vec<(TextLine, Vec<Letter>)> =
                    (lines_as_set(&glyphs, &[], |g| from[g].clone()).into_iter())
                        .map(|(line, letters)| (snug(line), letters))
                        .collect();
                if lines.is_empty() {
                    lines.extend(unreadable(&glyphs).map(|line| (line, vec![])));
                }
                Some(BlockText {
                    info,
                    upright,
                    scale,
                    lines,
                })
            })
            .collect();
        let few = lines.len() > 1 && set.glyphs.len() <= MAX_LETTERS;
        let cells = few.then(|| self.cells(index).ok()).flatten();
        let mut starts: HashMap<Drawn, Starts> = HashMap::new();
        for (glyph, start) in page.starts.iter().enumerate() {
            let Some(at) = start.at.filter(|(x, y)| x.is_finite() && y.is_finite()) else {
                continue;
            };
            let by = match start.block {
                Some(id) => Some(Drawn::Block(id)),
                None => drawn_in(glyph).map(|(_, lead)| Drawn::Run(lead)),
            };
            if let Some(by) = by {
                let now = with_start(starts.get(&by).copied(), at);
                starts.insert(by, now);
            }
        }
        let text = Rc::new(PageText {
            starts,
            lines,
            answers,
            ruled,
            letters,
            unread,
            blocks,
            cells: cells.unwrap_or_default(),
            sheet: OnceCell::new(),
        });
        let mut cache = self.edit_cache.borrow_mut();
        if cache.len() >= MAX_CACHED {
            cache.clear();
        }
        cache.insert((index, reading), text.clone());
        Ok(text)
    }

    /// Where the tables of a page as it is shown have their text.
    fn cells(&self, index: usize) -> Result<Rc<Cells>, CoreError> {
        let found = self.page_tables(index)?;
        let placed = || found.tables().filter(|(table, _)| table.placed);
        let in_rows = || placed().filter(|(_, in_rows)| *in_rows).enumerate();
        let all = placed().flat_map(|(table, _)| table.grid.iter().flatten().flatten());
        let drawn = in_rows().filter(|(_, (table, _))| table.ruled);
        Ok(Rc::new(Cells {
            drawn: drawn.map(|(at, _)| at).collect(),
            of_rows: Shelf::new(in_rows().flat_map(|(at, (table, _))| cells_of(at, table))),
            lined_up: Shelf::new(all.filter_map(|cell| Some((cell.bounds?, ())))),
        }))
    }

    /// What a page draws beside its words, and what these are set in.
    fn sheet(&self, index: usize, cells: &Rc<Cells>) -> Result<Sheet, CoreError> {
        let (found, read);
        let drawing = match self.known_tables(index) {
            Some(known) => {
                found = known;
                &found.drawing
            }
            None => {
                read = self.drawing(index)?;
                &read
            }
        };
        let upright = drawing.rules.iter().filter(|r| !r.horizontal);
        let pictures = || drawing.pictures.iter().map(|at| (*at, ()));
        let mut looks = self.looks(index)?;
        let marks = std::mem::take(&mut looks.marks);
        Ok(Sheet {
            width: self.page_size(index)?.0,
            uprights: Shelf::new(upright.map(|r| ([r.at, r.from, r.at, r.to], ()))),
            pictures: Shelf::new(pictures()),
            marks: Shelf::new(marks.into_iter().map(|at| (at, ())).chain(pictures())),
            cells: cells.clone(),
            looks: PageLooks::new(looks, None),
            looked: Cell::default(),
        })
    }

    /// The lines of a page as the editor takes them, and their paragraphs.
    pub(crate) fn edit_view(&self, index: usize, reading: Reading) -> Result<EditView, CoreError> {
        Ok(self.page_text(index, reading)?.view())
    }

    /// How far outside its box the letters and marks of each paragraph start:
    /// past its left, top, right and bottom edge, in the order of
    /// [`Document::paragraphs`].
    ///
    /// A vowel mark, or the dots of an Urdu letter, can be drawn from a point
    /// beside or under the letters, with its ink over them. Some readers
    /// (poppler) leave out whatever starts off the page, so a text set down
    /// against the page's edge has to keep these points on it too (row D9).
    pub fn paragraph_reach(&self, index: usize) -> Result<Vec<[f32; 4]>, CoreError> {
        let page = self.page_text(index, Reading::Own)?;
        let text = self.edit_text(index)?;
        let reach = |para: &Paragraph, how: &HeldText| {
            let by: Vec<Drawn> = match &how.held {
                Held::Runs(runs) => runs.iter().map(|k| Drawn::Run(*k)).collect(),
                Held::Block(id) => vec![Drawn::Block(*id)],
                Held::Box(_) => vec![],
            };
            let starts = (by.iter().filter_map(|k| page.starts.get(k))).fold(None, |all, one| {
                Some(with_start(
                    Some(with_start(all, (one.0, one.1))),
                    (one.2, one.3),
                ))
            });
            let Some((l, t, r, b)) = starts else {
                return [0.0; 4];
            };
            let (x, y, width, height) = para.bbox;
            // No mark stands further from its letter than the letter is
            // large: what does was not drawn for these words.
            let most = para.font_size.abs();
            [x - l, y - t, r - (x + width), b - (y + height)].map(|by| by.max(0.0).min(most))
        };
        Ok(text
            .paragraphs
            .iter()
            .zip(&text.held)
            .map(|(para, how)| reach(para, how))
            .collect())
    }

    /// The page's paragraphs and how each is held.
    pub(crate) fn edit_text(&self, index: usize) -> Result<EditText, CoreError> {
        let page = self.page_text(index, Reading::Own)?;
        let mut view = page.view();
        let paragraphs = std::mem::take(&mut view.paragraphs);
        let mut out = EditText {
            paragraphs: vec![],
            held: vec![],
            page: page.clone(),
            of: std::mem::take(&mut view.of),
        };
        let sheet = || {
            page.sheet
                .get_or_init(|| self.sheet(index, &page.cells).ok())
        };
        let several = paragraphs.iter().any(|para| para.lines.len() > 1);
        let sheet = several.then(sheet).and_then(Option::as_ref);
        let sheet = sheet.map(|sheet| (sheet, Beside::new(&view.lines, &paragraphs)));
        let sheet = sheet.as_ref().map(|(sheet, beside)| (*sheet, beside));
        let form = view.lines.len() - page.answers;
        let parted = paragraphs
            .into_iter()
            .flat_map(|para| page.parts(&view, sheet, para));
        for (mut para, lines, breaks) in parted.collect::<Vec<_>>() {
            let held = page.held(&view, &para);
            para.bbox = round(&lines, para.bbox);
            let turned = match lines.as_slice() {
                [line] => level(line),
                _ => None,
            };
            let (mut lines, upright, bbox) = match turned {
                Some((line, upright)) => {
                    let bbox = (line.x, line.y, line.width, line.height);
                    // A turned line's own box is loose all round.
                    para.bbox = turned_box(upright, bbox);
                    (vec![line], upright, bbox)
                }
                None => (lines, Matrix::IDENTITY, para.bbox),
            };
            let read = as_set_again(&mut para, &mut lines, &breaks);
            let answer = para.lines.first().is_some_and(|line| *line >= form);
            let at = match answer {
                true => place_in_reading(&out.paragraphs, &para),
                false => out.paragraphs.len(),
            };
            let on = page.written_on(upright, &lines);
            let how = HeldText {
                block: None,
                upright,
                lines,
                bbox,
                breaks,
                read,
                held,
                on,
            };
            out.held.insert(at, how);
            out.paragraphs.insert(at, para);
        }
        let mut before = view.lines.len();
        for text in &page.blocks {
            let (block, upright, scale) = (&text.info, text.upright, text.scale);
            let mut lines: Vec<TextLine> =
                text.lines.iter().map(|(line, _)| line.clone()).collect();
            let Some(mut para) = whole_paragraph(&lines) else {
                continue;
            };
            let bbox = para.bbox;
            if let Some(alignment) = block.layout.alignment {
                para.alignment = alignment;
            }
            if let Some(direction) = block.layout.direction {
                para.direction = direction;
            }
            if let Some(leading) = block.layout.leading {
                para.leading = leading * scale;
            }
            let breaks = &block.layout.breaks;
            if let Some(said) = with_breaks(&lines, breaks) {
                para.text = said;
            }
            let read = as_set_again(&mut para, &mut lines, breaks);
            para.bbox = turned_box(upright, bbox);
            for i in &mut para.lines {
                *i += before;
            }
            before += lines.len();
            let at = place_in_reading(&out.paragraphs, &para);
            out.paragraphs.insert(at, para);
            let on = page.written_on(upright, &lines);
            out.held.insert(
                at,
                HeldText {
                    block: Some(block.clone()),
                    upright,
                    lines,
                    bbox,
                    breaks: breaks.clone(),
                    read,
                    held: Held::Block(block.id),
                    on,
                },
            );
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(k: usize, at: Option<(f32, f32)>) -> TextRun {
        TextRun {
            lead: k,
            at,
            block: None,
        }
    }

    #[test]
    fn the_renderers_operators_pair_with_the_pages_runs() {
        let runs: Vec<TextRun> = (0..5)
            .map(|k| run(k, Some((10.0 * k as f32, 5.0))))
            .collect();
        let shows: Vec<(f32, f32)> = (0..5).map(|k| (10.0 * k as f32, 5.02)).collect();
        let all: Vec<Option<usize>> = (0..5).map(Some).collect();
        assert_eq!(paired(&runs, &shows), all);

        // The renderer passed over a layer that is not shown.
        let some = [shows[0], shows[3], shows[4]];
        assert_eq!(paired(&runs, &some), [Some(0), Some(3), Some(4)]);
        // And met one the page's own list does not have.
        let more = [shows[0], (500.0, 5.0), shows[1], shows[2]];
        assert_eq!(paired(&runs, &more), [Some(0), None, Some(1), Some(2)]);
        // A run that carries on goes with the one before it.
        let mut carried = runs.clone();
        carried[1].at = None;
        assert_eq!(
            paired(&carried, &[shows[0], (33.0, 5.0), shows[2]]),
            [Some(0), Some(1), Some(2)]
        );
        // Nothing in common, and nothing at all.
        assert_eq!(
            paired(&runs, &[(f32::NAN, 1.0), (900.0, 1.0)]),
            [None, None]
        );
        assert!(paired(&runs, &[]).is_empty());
        assert_eq!(paired(&[], &shows), [None; 5]);
    }
}
