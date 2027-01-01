//! The lines a page draws under its words, and through them.
//!
//! An underline is no part of a page's text. It is a thin box filled beside
//! it, or a line stroked, as a table's rules are, and nothing in the file
//! says whose it is: that is told from where it stands, by whoever reads the
//! page's letters (`warraq-core/src/line_looks.rs`). Here is the other half:
//! every thin line of a page with the bytes that draw it and the state it is
//! painted in, so that it can be taken off, or drawn again with its words
//! somewhere else (`blocks`).
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::ops::Range;
use std::rc::Rc;

use crate::blocks::Held;
use crate::lex::Op;
use crate::page_text::{Edits, Ink, PageText, Source};
use crate::text_walk::Matrix;
use crate::{PdfDocument, Result};

/// A page that draws more lines than this is a drawing: none of them is
/// looked at, as the renderer looks at none of them then (`looks.rs`).
const MAX_LINES: usize = 20_000;
/// Boxes and strokes of one stream that may be lines, before it is known how
/// large they are drawn: some 10 MB.
const MAX_PIECES: usize = 100_000;
/// Parts of one path at most: one of more is a drawing.
const MAX_PARTS: usize = 1_000;
/// A box no taller than this is a line, in points.
const THIN: f32 = 3.0;
/// Out of level by less than this is level.
const SLANT: f32 = 0.3;

type Point = (f32, f32);

/// One box or stroke of a path that may be a line.
struct Piece {
    /// The operators that draw it.
    range: Range<usize>,
    /// A box's opposite corners, or a stroke's ends.
    ends: [Point; 2],
}

/// A path of a stream that may paint lines.
pub(crate) struct Path {
    /// How many of the stream's operations that are kept stand before it.
    pub before: usize,
    start: usize,
    /// The operator that paints it.
    paint: Range<usize>,
    stroked: bool,
    /// How many boxes and strokes it has, those that are no lines too.
    parts: usize,
    pieces: Vec<Piece>,
}

/// A part of the path being read: from where the pen was put down.
struct Part {
    range: Range<usize>,
    corners: [Point; 5],
    /// How many of the corners are known; more than there is room for when
    /// it has a curve in it, or is no box.
    count: usize,
    closed: bool,
}

/// Finds a stream's paths that may paint lines, its operations read in turn.
#[derive(Default)]
pub(crate) struct Paths {
    pub found: Vec<Path>,
    parts: Vec<Part>,
    /// Whether something else than a path's own operators stands in the one
    /// being read, or it is a clip too: nothing is taken out of it.
    odd: bool,
    pieces: usize,
    too_many: bool,
}

impl Part {
    fn new(range: Range<usize>, corners: &[Point], closed: bool) -> Part {
        let mut all = [(0.0, 0.0); 5];
        all[..corners.len()].copy_from_slice(corners);
        Part {
            range,
            corners: all,
            count: corners.len(),
            closed,
        }
    }

    /// The box or the stroke it is, when it may be a line.
    fn piece(&self, stroked: bool) -> Option<Piece> {
        let corners = self.corners.get(..self.count)?;
        let piece = |ends| Piece {
            range: self.range.clone(),
            ends,
        };
        if stroked {
            return <[Point; 2]>::try_from(corners).ok().map(piece);
        }
        if corners.len() < 4 {
            return None;
        }
        let of = |pick: fn(f32, f32) -> f32| {
            corners[1..].iter().fold(corners[0], |(x, y), next| {
                (pick(x, next.0), pick(y, next.1))
            })
        };
        let (low, high) = (of(f32::min), of(f32::max));
        let (w, h) = (high.0 - low.0, high.1 - low.1);
        // Every side runs along the box, but for a rounding of its corners.
        let slack = 0.25 * w.min(h);
        let level = |pair: &[Point]| {
            (pair[0].0 - pair[1].0).abs() <= slack || (pair[0].1 - pair[1].1).abs() <= slack
        };
        let long = w.max(h) > 1.5 * w.min(h);
        (long && corners.windows(2).all(level)).then(|| piece([low, high]))
    }
}

impl Paths {
    /// Reads the next operation of the stream; `kept` counts those before it
    /// that are kept.
    pub fn read(&mut self, op: &Op, kept: usize) {
        if self.too_many {
            return;
        }
        let number = |k: usize| op.number(k).filter(|v| v.is_finite());
        let point = |k: usize| Some((number(k)?, number(k + 1)?));
        match op.operator.as_slice() {
            b"m" => self.begin(op, point(0).map(|p| vec![p]), false),
            b"re" => {
                let corners = point(0)
                    .zip(point(2))
                    .map(|((x, y), (w, h))| vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)]);
                self.begin(op, corners, true);
            }
            b"l" => self.go_on(op, point(0)),
            b"c" | b"v" | b"y" => self.go_on(op, None),
            b"h" => {
                if let Some(part) = self.parts.last_mut() {
                    part.closed = true;
                    part.range.end = op.range.end;
                }
            }
            b"f" | b"F" | b"f*" => self.painted(op, false, kept),
            b"S" | b"s" => self.painted(op, true, kept),
            b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                self.parts.clear();
                self.odd = false;
            }
            b"W" | b"W*" => self.odd = true,
            _ if !self.parts.is_empty() => self.odd = true,
            _ => {}
        }
    }

    fn begin(&mut self, op: &Op, corners: Option<Vec<Point>>, closed: bool) {
        match corners {
            Some(corners) if self.parts.len() < MAX_PARTS => {
                let part = Part::new(op.range.clone(), &corners, closed);
                self.parts.push(part);
            }
            _ => self.odd = true,
        }
    }

    /// A side drawn to `to`; `None` for a curve.
    fn go_on(&mut self, op: &Op, to: Option<Point>) {
        // Past a part that is closed the pen draws on from its start.
        let Some(part) = self.parts.last_mut().filter(|part| !part.closed) else {
            self.odd = true;
            return;
        };
        part.range.end = op.range.end;
        match (to, part.corners.get_mut(part.count)) {
            (Some(to), Some(corner)) => {
                *corner = to;
                part.count += 1;
            }
            _ => part.count = usize::MAX,
        }
    }

    fn painted(&mut self, op: &Op, stroked: bool, kept: usize) {
        let parts = std::mem::take(&mut self.parts);
        let odd = std::mem::take(&mut self.odd);
        let Some(first) = parts.first().filter(|_| !odd) else {
            return;
        };
        let pieces: Vec<Piece> = parts.iter().filter_map(|p| p.piece(stroked)).collect();
        if pieces.is_empty() {
            return;
        }
        self.pieces += pieces.len();
        if self.pieces > MAX_PIECES {
            self.too_many = true;
            self.found = vec![];
            return;
        }
        self.found.push(Path {
            before: kept,
            start: first.range.start,
            paint: op.range.clone(),
            stroked,
            parts: parts.len(),
            pieces,
        });
    }
}

/// A thin line of a page, as it is painted.
pub(crate) struct Rule {
    pub stream: usize,
    /// Which of the stream's paths, and which part of it.
    path: usize,
    piece: usize,
    pub ctm: Matrix,
    pub ink: Rc<Ink>,
    /// The block of added text it is drawn in.
    pub block: Option<u32>,
    /// How many of the page's runs are drawn before it.
    pub after: usize,
    /// Its ends, in the page's user space.
    ends: [Point; 2],
    /// How thick a box is; a stroke is as thick as its state says.
    thick: f32,
}

/// The thin lines of a page, as its streams are followed.
#[derive(Default)]
pub(crate) struct Rules {
    pub all: Vec<Rule>,
    too_many: bool,
}

/// Where a path is painted: the transform, the state and the block, and how
/// many runs were drawn before it.
pub(crate) struct Painted<'a> {
    pub ctm: Matrix,
    pub ink: &'a Rc<Ink>,
    pub block: Option<u32>,
    pub after: usize,
}

impl Rules {
    /// Takes in the lines of `path`, the `number`th of a stream.
    pub fn meet(&mut self, stream: usize, number: usize, path: &Path, at: &Painted<'_>) {
        for (n, piece) in path.pieces.iter().enumerate() {
            let Some((ends, thick)) = piece.placed(path.stroked, at.ctm) else {
                continue;
            };
            if self.too_many || self.all.len() >= MAX_LINES {
                self.too_many = true;
                self.all = vec![];
                return;
            }
            self.all.push(Rule {
                stream,
                path: number,
                piece: n,
                ctm: at.ctm,
                ink: at.ink.clone(),
                block: at.block,
                after: at.after,
                ends,
                thick,
            });
        }
    }

    /// Leaves out what is no line but a letter: the stem of an "l", a dash,
    /// in words that are drawn as shapes. `words` says where the path of each
    /// begins, by its stream and its byte there.
    pub fn without_words(&mut self, sources: &[Source], words: &HashSet<(usize, usize)>) {
        if words.is_empty() {
            return;
        }
        self.all.retain(|rule| {
            let path = (sources.get(rule.stream)).and_then(|from| from.text.paths.get(rule.path));
            !path.is_some_and(|path| words.contains(&(rule.stream, path.start)))
        });
    }
}

impl Piece {
    /// Its ends under a transform, and how thick it is: the middle of a box
    /// from its one short side to the other. `None` for what is no line
    /// there.
    fn placed(&self, stroked: bool, ctm: Matrix) -> Option<([Point; 2], f32)> {
        let [(x0, y0), (x1, y1)] = self.ends;
        let (ends, thick) = if stroked {
            ([ctm.apply(x0, y0), ctm.apply(x1, y1)], 0.0)
        } else {
            let (x, y) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
            let along = [ctm.apply(x0, y), ctm.apply(x1, y)];
            let up = [ctm.apply(x, y0), ctm.apply(x, y1)];
            if length(along) >= length(up) {
                (along, length(up))
            } else {
                (up, length(along))
            }
        };
        let [(ax, ay), (bx, by)] = ends;
        let straight = (ax - bx).abs() < SLANT || (ay - by).abs() < SLANT;
        let long = length(ends);
        let line = straight && long.is_finite() && long > 1.0 && thick <= THIN && thick < long;
        line.then_some((ends, thick))
    }
}

fn length([(ax, ay), (bx, by)]: [Point; 2]) -> f32 {
    (ax - bx).hypot(ay - by)
}

/// A line drawn on the page as it is shown.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DrawnLine {
    /// Which of the page's lines it is, for as long as the page stays as it
    /// is.
    pub number: usize,
    pub from: f32,
    pub to: f32,
    pub y: f32,
}

/// A line to draw with new words, as one of the page's own is drawn: in its
/// colour, with its dashes. Where, in the frame of the words
/// (`NewText::upright`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NewLine {
    pub like: usize,
    pub from: f32,
    pub to: f32,
    pub y: f32,
    /// How many times as thick as that one.
    pub times: f32,
}

/// The lines of a text that is set in other words: those of the page that
/// were its own and go, and those that are drawn with the new words.
#[derive(Debug, Clone, Copy, Default)]
pub struct WordLines<'a> {
    pub gone: &'a [usize],
    pub new: &'a [NewLine],
}

/// What draws a line of the page again.
pub(crate) struct Drawing<'a> {
    pub rule: &'a Rule,
    pub stroked: bool,
    /// The operators that make it, and the one that paints it.
    pub path: &'a [u8],
    pub paint: &'a [u8],
}

impl PageText {
    pub fn drawing(&self, number: usize) -> Option<Drawing<'_>> {
        let rule = self.rules.all.get(number)?;
        let text = &self.sources.get(rule.stream)?.text;
        let path = text.paths.get(rule.path)?;
        Some(Drawing {
            rule,
            stroked: path.stroked,
            path: text.bytes.get(path.pieces.get(rule.piece)?.range.clone())?,
            paint: text.bytes.get(path.paint.clone())?,
        })
    }

    /// Takes lines off the page. What else their paths draw stays.
    pub fn without_lines(&self, numbers: &[usize], edits: &mut Edits) {
        let mut of: BTreeMap<(usize, usize), BTreeSet<usize>> = BTreeMap::new();
        for rule in numbers.iter().filter_map(|n| self.rules.all.get(*n)) {
            of.entry((rule.stream, rule.path))
                .or_default()
                .insert(rule.piece);
        }
        for ((stream, path), pieces) in of {
            let Some(path) = self.sources[stream].text.paths.get(path) else {
                continue;
            };
            if pieces.len() == path.parts {
                edits.put(stream, path.start..path.paint.end, "");
                continue;
            }
            for piece in pieces {
                edits.put(stream, path.pieces[piece].range.clone(), "");
            }
        }
    }
}

impl Drawing<'_> {
    /// How thick a box is in a space `scale` times the page's.
    pub fn thick(&self, scale: f32) -> f32 {
        self.rule.thick * scale
    }
}

impl PdfDocument {
    /// The level lines a page draws in the same stream as the words of
    /// `held`: any that is theirs is one of these. A line in a form is not
    /// the page's own words', nor one of the page a block's: that is a line
    /// somebody's words were typed on.
    pub fn lines_beside(&self, page_index: usize, held: &Held) -> Result<Vec<DrawnLine>> {
        let frame = self.display_frame(page_index)?;
        let page = PageText::read_to_change(self, page_index)?;
        let runs = page.held(&self.doc, &frame, held);
        let streams: BTreeSet<usize> = runs.iter().map(|k| page.runs[*k].at.stream).collect();
        let block = match held {
            Held::Block(id) => Some(*id),
            Held::Runs(_) | Held::Box(_) => None,
        };
        let shown = page.rules.all.iter().enumerate().map(|(number, rule)| {
            let [a, b] = rule.ends.map(|(x, y)| frame.shown(x, y));
            let own = rule.block == block && streams.contains(&rule.stream);
            (own && (a.1 - b.1).abs() < SLANT).then_some(DrawnLine {
                number,
                from: a.0.min(b.0),
                to: a.0.max(b.0),
                y: (a.1 + b.1) / 2.0,
            })
        });
        Ok(shown.flatten().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The paths of a stream that may paint lines: how many parts each has,
    /// and what draws each that may be one.
    fn paths(content: &str) -> Vec<(usize, Vec<&str>)> {
        let mut paths = Paths::default();
        for op in crate::lex::ops(content.as_bytes()) {
            paths.read(&op, 0);
        }
        let pieces = |path: &Path| {
            let of = path.pieces.iter();
            of.map(|p| &content[p.range.clone()]).collect()
        };
        paths.found.iter().map(|p| (p.parts, pieces(p))).collect()
    }

    #[test]
    fn a_line_is_found_in_every_way_it_is_written() {
        for line in [
            "10 20 90 .5 re",
            "10 20 -90 -.5 re",
            "10 20 m 100 20 l 100 20.5 l 10 20.5 l h",
            "10 20 m 100 20 l 100 20.5 l 10 20.5 l 10 20 l",
            // As a page that is turned has it.
            "10 20 .5 90 re",
        ] {
            assert_eq!(paths(&format!("{line} f*")), [(1, vec![line])]);
            assert_eq!(paths(&format!("{line} S")), []);
        }
        for line in ["10 20 m 100 20 l", "10 20 m 100 20 l h"] {
            assert_eq!(paths(&format!("{line} S")), [(1, vec![line])]);
            assert_eq!(paths(&format!("{line} f")), []);
        }
        // Several in one path, one of them no line.
        assert_eq!(
            paths("0 0 90 1 re 0 9 90 80 re 0 95 90 1 re f 1 1 m 9 1 l 1 2 m 9 2 l S"),
            [
                (
                    3,
                    vec!["0 0 90 1 re", "0 9 90 80 re", "0 95 90 1 re"][..].to_vec()
                ),
                (2, vec!["1 1 m 9 1 l", "1 2 m 9 2 l"])
            ]
            .map(|(n, mut pieces)| {
                // 90 by 80 is no line anywhere.
                pieces.retain(|p| !p.contains("80"));
                (n, pieces)
            })
        );
    }

    #[test]
    fn what_is_no_line_or_more_than_one_is_not_taken() {
        for path in [
            "0 0 90 1 re W n",
            "0 0 90 1 re W f",
            "0 0 90 1 re B",
            "0 0 90 1 re n",
            "0 0 90 1 re 2 w f",
            "0 0 90 1 re 5 5 l f",
            "0 0 m 90 0 l h 5 5 l f",
            "0 0 m 90 0 l 90 1 l f",
            "0 0 m 90 0 80 1 90 1 c 0 1 l 0 0 l f",
            "0 0 m 90 0 l 90 1 l S",
            "0 0 m 90 9 l 90 10 l 0 1 l f",
            "0 0 9 8 re f",
            "0 0 (a) 1 re f",
            "0 m 9 0 l S",
            "9 0 l S",
            "f S h f",
        ] {
            assert_eq!(paths(path), [], "{path}");
        }
        // And the next one starts afresh.
        for before in ["0 0 90 1 re 2 w f", "0 0 90 1 re W n", "0 0 9 9 re B"] {
            let content = format!("{before} 1 1 90 1 re f");
            assert_eq!(paths(&content), [(1, vec!["1 1 90 1 re"])]);
        }
    }

    #[test]
    fn a_drawing_has_no_lines_of_words() {
        let many = "0 0 90 1 re f ".repeat(MAX_PIECES + 1);
        assert_eq!(paths(&many), []);
        let one = format!("{} f 0 0 90 1 re f", "0 0 90 1 re ".repeat(MAX_PARTS + 1));
        assert_eq!(paths(&one).len(), 1);
    }

    #[test]
    fn a_line_is_as_thin_and_as_level_as_it_is_drawn() {
        let piece = |ends| Piece { range: 0..0, ends };
        let boxed = piece([(0.0, 0.0), (900.0, 6.0)]);
        let tenth = Matrix([0.1, 0.0, 0.0, 0.1, 5.0, 7.0]);
        let (ends, thick) = boxed.placed(false, tenth).unwrap();
        assert_eq!(ends, [(5.0, 7.3), (95.0, 7.3)]);
        assert!((thick - 0.6).abs() < 1.0e-5);
        // As it is written it is 6 thick, turned it runs up the page, and at
        // a slant it is no line under words.
        assert!(boxed.placed(false, Matrix::IDENTITY).is_none());
        let turned = Matrix([0.0, 0.1, -0.1, 0.0, 0.0, 0.0]);
        assert!(boxed.placed(false, turned).is_some());
        let slanted = Matrix([0.1, 0.05, 0.0, 0.1, 0.0, 0.0]);
        assert!(boxed.placed(false, slanted).is_none());
        let stroke = piece([(0.0, 5.0), (90.0, 5.1)]);
        assert!(stroke.placed(true, Matrix::IDENTITY).is_some());
        assert!(stroke.placed(true, tenth).is_some());
        assert!(stroke
            .placed(true, Matrix([0.01, 0.0, 0.0, 0.01, 0.0, 0.0]))
            .is_none());
        for odd in [f32::NAN, f32::INFINITY, 3.0e38] {
            let ctm = Matrix([odd, 0.0, 0.0, odd, 0.0, 0.0]);
            let _ = boxed.placed(false, ctm);
            assert!(stroke.placed(true, ctm).is_none(), "{odd}");
        }
    }
}
