//! The walk over a page's content that takes out what lies under the marks.
//!
//! The content is read an operation at a time with the bounded lexer
//! (`lex::ops`), keeping each operation's byte range, and the graphics and
//! text state followed as a reader follows it. Only the operations that
//! draw something under a mark are rewritten, spliced in place; every other
//! byte stays as the file had it (inline images included).
//!
//! * **Text.** Each glyph a show operator draws is put in a box — its
//!   advance along the line, the font's ascent and descent across it —
//!   through the text matrix and the transform. A glyph whose box has its
//!   middle under a mark, or two fifths of its area, is cut out of the
//!   string, and an adjustment the width of what was cut is put in its
//!   place, so every glyph after it on the line stays exactly where it was.
//!   A glyph with no advance of its own (a haraka, the dots some programs
//!   draw apart from their letter) goes with the letter it is drawn for
//!   (`goes`), and the glyphs ZOOD draws one
//!   letter with go together ("لا" is one drawing and two characters). A
//!   font whose advances are guesses (`fonts::Font::unsure`) loses the whole
//!   run when any of it is under a mark. Marked content round a cut glyph loses its properties
//!   bar its `/MCID` — an `/ActualText`, `/Alt` or `/E` there would still
//!   say what was cut.
//! * **Pictures.** An image drawn over a mark is drawn from a copy whose
//!   pixels under the mark are blanked (`pixels`), soft mask too; one that
//!   cannot be read is not drawn at all. An inline image likewise.
//! * **Drawings.** An outline of a path with a quarter of its box under a
//!   mark is taken out with the operators that built it. What words stand on
//!   or beside (a cell's colour, a rule, a border) is no writing and stays, or
//!   is cut off at the mark (`shapes`).
//! * **Forms.** A form XObject drawn over a mark is walked the same way and,
//!   when anything in it changed, drawn from a copy made for this one use:
//!   the original goes on drawing wherever else it is drawn.
//! * **Soft masks and patterns.** A title with running colours is, as Chrome
//!   writes it, a box of colour painted through a soft mask that holds the
//!   letters: cut from the page and nowhere else, the words stayed in the
//!   file for anyone to read (bug list, L68). The form a graphics state names
//!   as its mask is walked as one that is drawn, where it stood when the
//!   state was set, and so is the cell of a tiling pattern painted with.
//!
//! Everything is bounded: the operations of a stream, the forms walked, the
//! depth they nest to. What cannot be walked within bounds is refused, never
//! left as it was under a mark.
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use lopdf::content::Content;
use lopdf::{Dictionary, Object, ObjectId, Stream};

use super::fonts::{Font, MAX_ASCENT, MAX_DESCENT};
use super::patterns::{both, numbers, Clip, Outline, Places, Tiling, MAX_LOOKS};
use super::pixels;
use super::samples::NOWHERE;
use super::shapes::{covered, Fate, Sketch};
use crate::lex::{ops, Op, Operand};
use crate::text_walk::Matrix;
use crate::{Error, PdfDocument, Result};

/// A box in the page's user space: `[x0, y0, x1, y1]`.
pub(super) type Rect = [f32; 4];

/// Operations read from one stream at most.
const MAX_OPS: usize = 4_000_000;
/// Forms nested inside one another at most.
const MAX_DEPTH: usize = 12;
/// Forms walked for one page at most.
const MAX_FORMS: usize = 2_000;
/// A form's content is not decoded past this.
pub(super) const MAX_FORM_BYTES: usize = 64 * 1024 * 1024;

/// What was taken out, counted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Counts {
    pub glyphs: usize,
    pub runs: usize,
    pub images: usize,
    pub images_removed: usize,
    pub paths: usize,
    pub between: usize,
}

/// The resource groups whose members are redrawn from copies, and the fonts,
/// whose letters can be drawings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Group {
    XObject,
    State,
    Pattern,
    Font,
}

impl Group {
    pub fn key(self) -> &'static [u8] {
        match self {
            Group::XObject => b"XObject",
            Group::State => b"ExtGState",
            Group::Pattern => b"Pattern",
            Group::Font => b"Font",
        }
    }
}

/// The walk of one content stream.
pub(super) struct Outcome {
    /// The stream rewritten, or `None` when nothing in it changed.
    pub content: Option<Vec<u8>>,
    /// What the rewritten stream uses under new names: to be added to its
    /// resources.
    pub names: Vec<(Group, Vec<u8>, ObjectId)>,
    /// Names whose use was redirected or taken out somewhere in the stream:
    /// the resources drop them when nothing uses them any more, or the
    /// original would stay in the file.
    pub dropped: BTreeSet<(Group, Vec<u8>)>,
    /// Marked-content ids round text that was cut.
    pub mcids: BTreeSet<i64>,
}

pub(super) fn smallest(a: &Rect, b: &Rect) -> Option<Rect> {
    let r = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (r[2] > r[0] && r[3] > r[1]).then_some(r)
}

pub(super) fn area(r: &Rect) -> f32 {
    (r[2] - r[0]).max(0.0) * (r[3] - r[1]).max(0.0)
}

pub(super) fn bounds(points: &[(f32, f32)]) -> Rect {
    let mut r = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for &(x, y) in points {
        r = [r[0].min(x), r[1].min(y), r[2].max(x), r[3].max(y)];
    }
    r
}

/// Whether the four-sided `quad` holds `p`, however it is turned.
fn holds(quad: &[(f32, f32); 4], p: (f32, f32)) -> bool {
    let side = |i: usize| {
        let ((ax, ay), (bx, by)) = (quad[i], quad[(i + 1) % 4]);
        (bx - ax) * (p.1 - ay) - (by - ay) * (p.0 - ax)
    };
    let sides = [0, 1, 2, 3].map(side);
    sides.iter().all(|s| *s > 0.0) || sides.iter().all(|s| *s < 0.0)
}

/// How much of the four-sided `quad` lies in `r`, as a part of it: of the box
/// round it where it is square to the page, as it stands where it slants. The
/// box round a slanted letter is mostly the room of the letters beside it, and
/// by that one a word redacted on a slant took them along.
pub fn share(quad: &[(f32, f32); 4], r: &Rect) -> f32 {
    let b = bounds(quad);
    let Some(under) = smallest(r, &b) else {
        return 0.0;
    };
    let whole = area(&b);
    if !slants(quad[1].0 - quad[0].0, quad[1].1 - quad[0].1) {
        return if whole > 0.0 {
            area(&under) / whole
        } else {
            0.0
        };
    }
    let size = |p: &[(f32, f32)]| {
        let next = p.iter().skip(1).chain(p.first());
        (p.iter().zip(next).map(|(a, b)| a.0 * b.1 - b.0 * a.1))
            .sum::<f32>()
            .abs()
            / 2.0
    };
    // From the corner, or the last decimals are lost far from the page's own.
    let near = |v: f32, axis: usize| v - b[axis];
    let mut part: Vec<(f32, f32)> = quad.iter().map(|p| (near(p.0, 0), near(p.1, 1))).collect();
    let own = size(&part);
    for (axis, edge, keep) in [
        (0, r[0], 1.0),
        (1, r[1], 1.0),
        (0, r[2], -1.0),
        (1, r[3], -1.0),
    ] {
        let edge = near(edge, axis);
        let inside = |p: &(f32, f32)| (if axis == 0 { p.0 } else { p.1 } - edge) * keep;
        let mut cut = Vec::with_capacity(part.len() + 1);
        for (i, a) in part.iter().enumerate() {
            let z = &part[(i + 1) % part.len()];
            let (from, to) = (inside(a), inside(z));
            if from >= 0.0 {
                cut.push(*a);
            }
            if (from >= 0.0) != (to >= 0.0) {
                let t = from / (from - to);
                cut.push((a.0 + (z.0 - a.0) * t, a.1 + (z.1 - a.1) * t));
            }
        }
        part = cut;
    }
    if own > 0.0 {
        size(&part) / own
    } else {
        0.0
    }
}

/// A line that runs by (`x`, `y`) is square to the page neither way.
fn slants(x: f32, y: f32) -> bool {
    let (x, y) = (x.abs(), y.abs());
    x.min(y) > 1e-3 * x.max(y)
}

/// The marks of one page, in its user space.
pub(super) struct Marks {
    pub boxes: Vec<Rect>,
    /// Points in letters that go though no box holds enough of them, from the
    /// left: a page has a hundred thousand letters to ask about.
    letters: Vec<(f32, f32)>,
    /// The signs whose letter is known, from the left.
    signs: Vec<Sign>,
}

impl Marks {
    fn over(boxes: Vec<Rect>) -> Marks {
        Marks {
            boxes,
            letters: Vec::new(),
            signs: Vec::new(),
        }
    }

    /// Some of `r` is under a mark.
    pub fn touch(&self, r: &Rect) -> bool {
        self.boxes.iter().any(|m| smallest(m, r).is_some())
    }

    /// A glyph whose corners are `quad`: its middle under a mark, or two
    /// fifths of its room (`share`); or one of `letters` in it.
    fn cover_glyph(&self, quad: &[(f32, f32); 4]) -> bool {
        let (cx, cy) = (
            quad.iter().map(|p| p.0).sum::<f32>() / 4.0,
            quad.iter().map(|p| p.1).sum::<f32>() / 4.0,
        );
        let b = bounds(quad);
        self.boxes.iter().any(|m| {
            (m[0]..=m[2]).contains(&cx) && (m[1]..=m[3]).contains(&cy) || share(quad, m) >= 0.4
        }) || self.letters[self.letters.partition_point(|p| p.0 < b[0])..]
            .iter()
            .take_while(|p| p.0 <= b[2])
            .any(|p| holds(quad, *p))
    }

    /// All of `b`, but for half a point, is under one mark.
    fn hold(&self, b: &Rect) -> bool {
        self.boxes.iter().any(|m| {
            m[0] <= b[0] + 0.5 && m[1] <= b[1] + 0.5 && m[2] >= b[2] - 0.5 && m[3] >= b[3] - 0.5
        })
    }
}

/// A glyph of a show operator, where it is drawn.
struct Placed {
    /// The string it is in, among the operator's items, and its bytes there.
    item: usize,
    bytes: Range<usize>,
    /// How far it moves the pen, in text space.
    adv: f32,
    /// Where the pen stood before and after it, on the page.
    at: (f32, f32),
    end: (f32, f32),
    /// An em along its line, on the page.
    em: (f32, f32),
    /// It has no advance: a dot or a haraka, drawn for the letter beside it.
    loose: bool,
    cut: bool,
}

/// A show operator read but not settled: see [`Walker::settle`].
struct Shown {
    range: Range<usize>,
    prefix: String,
    items: Vec<Object>,
    size: f32,
    glyphs: Vec<Placed>,
    /// Glyphs that are cut together or not at all.
    whole: Vec<Range<usize>>,
    /// Its boxes are guesses and one of them touches a mark.
    unsure: bool,
    /// The marked-content sequences it is drawn in, outermost first.
    inside: Vec<usize>,
}

impl Shown {
    /// The box round its letters, with room for what leaves their own.
    fn area(&self) -> Rect {
        let points = self.glyphs.iter().flat_map(|g| {
            let room = g.em.0.hypot(g.em.1) * 1.5;
            [g.at, g.end]
                .into_iter()
                .flat_map(move |(x, y)| [(x - room, y - room), (x + room, y + room)])
        });
        bounds(&points.collect::<Vec<_>>())
    }

    fn last_letter(&self) -> Option<Letter> {
        let last = self.glyphs.iter().rev().find(|g| !g.loose)?;
        Some(Letter::of(last, self.inside.last().copied()))
    }
}

/// What a show operator came to.
enum Placing {
    Nothing,
    /// Taken out whole, as it could not be read.
    Gone,
    Shown(Box<Shown>),
}

/// Where the pen stood before a dot or a vowel sign, and before the letter it
/// belongs to.
pub(super) type Sign = ((f32, f32), (f32, f32));

/// A glyph that moves the pen, as the dots beside it see it.
#[derive(Clone, Copy)]
struct Letter {
    at: (f32, f32),
    end: (f32, f32),
    /// The innermost marked-content sequence it is drawn in.
    inside: Option<usize>,
    cut: bool,
}

impl Letter {
    fn of(g: &Placed, inside: Option<usize>) -> Letter {
        Letter {
            at: g.at,
            end: g.end,
            inside,
            cut: g.cut,
        }
    }
}

/// For each of `letters`, the nearest one there is before it and after it.
fn neighbours(letters: &[Option<Letter>]) -> Vec<(Option<usize>, Option<usize>)> {
    let mut out = vec![(None, None); letters.len()];
    let mut last = None;
    for (i, l) in letters.iter().enumerate() {
        out[i].0 = last;
        if l.is_some() {
            last = Some(i);
        }
    }
    let mut next = None;
    for (i, l) in letters.iter().enumerate().rev() {
        out[i].1 = next;
        if l.is_some() {
            next = Some(i);
        }
    }
    out
}

/// Whether a glyph with no advance is taken out: it goes with the letter it
/// is drawn for, whichever side of it that was drawn on, and stays with it.
///
/// Programs that draw a letter and its dots apart (Chrome in Noto Naskh,
/// Google Docs) draw the dots first as often as last, from a point that may
/// lie well under the line. Judged by that point alone, the dots of a
/// redacted word stayed on the page, and the word above it lost its own
/// (2027-01-01).
///
/// One that stands right between a letter that goes and one that stays goes
/// too, unless `signs` says whose it is; each that went so adds to `between`.
fn goes(
    g: &Placed,
    inside: Option<usize>,
    beside: [Option<&Letter>; 2],
    signs: &[Sign],
    between: &mut usize,
) -> bool {
    let em = (g.em.0 * g.em.0 + g.em.1 * g.em.1).sqrt();
    if em.is_nan() || em <= 1e-6 {
        return g.cut;
    }
    let (ux, uy) = (g.em.0 / em, g.em.1 / em);
    // How far, in ems, the dot stands outside the letter along the line;
    // nothing for a letter on another line.
    let away = |l: &Letter| -> Option<f32> {
        let along = |p: (f32, f32)| ((p.0 - g.at.0) * ux + (p.1 - g.at.1) * uy) / em;
        let across = ((l.at.1 - g.at.1) * ux - (l.at.0 - g.at.0) * uy) / em;
        let (a, b) = (along(l.at), along(l.end));
        let (lo, hi) = (a.min(b), a.max(b));
        (across.abs() <= 1.5).then(|| lo.max(-hi).max(0.0))
    };
    let near: Vec<(&Letter, f32)> = beside
        .into_iter()
        .flatten()
        .filter_map(|l| away(l).map(|d| (l, d)))
        .filter(|(_, d)| *d <= 1.0)
        .collect();
    // Drawn in one sequence with one of them: that is its letter.
    let same: Vec<&(&Letter, f32)> = near
        .iter()
        .filter(|(l, _)| inside.is_some() && l.inside == inside)
        .collect();
    if let [(only, _)] = same[..] {
        if near.len() > 1 {
            return only.cut;
        }
    }
    // Else the one it stands over; over both, where they meet, it goes when
    // either does.
    let Some(least) = near.iter().map(|(_, d)| *d).reduce(f32::min) else {
        return g.cut;
    };
    let over: Vec<&Letter> = near
        .iter()
        .filter(|(_, d)| *d <= least + 0.05)
        .map(|(l, _)| *l)
        .collect();
    let mut taken = over.iter().any(|l| l.cut);
    if taken && over.iter().any(|l| !l.cut) {
        match owner(g.at, &over, signs) {
            Some(own) => taken = own.cut,
            None => *between += 1,
        }
    }
    taken || (least > 0.05 && g.cut)
}

/// Two points of a page within this, in points, are one: the reader that
/// draws the letters and this one each add up the same advances.
const SAME_POINT: f32 = 0.05;
/// Signs looked at for one place. A letter carries two or three.
const MAX_SIGNS_AT: usize = 8;

/// Which of `over` the sign drawn at `at` belongs to, as `signs` (from the
/// left) has it; none when it is not told there, or not plainly.
fn owner<'l>(at: (f32, f32), over: &[&'l Letter], signs: &[Sign]) -> Option<&'l Letter> {
    let same = |a: (f32, f32), b: (f32, f32)| {
        (a.0 - b.0).abs() <= SAME_POINT && (a.1 - b.1).abs() <= SAME_POINT
    };
    let first = signs.partition_point(|s| s.0 .0 < at.0 - SAME_POINT);
    let mut own: Option<&'l Letter> = None;
    for (k, (sign, letter)) in signs[first..]
        .iter()
        .take_while(|s| s.0 .0 <= at.0 + SAME_POINT)
        .enumerate()
    {
        if k >= MAX_SIGNS_AT {
            return None;
        }
        if !same(*sign, at) {
            continue;
        }
        let mut of = over.iter().filter(|l| same(l.at, *letter));
        let (Some(l), None) = (of.next(), of.next()) else {
            return None;
        };
        // Drawn from where its letter begins or ends, as every program that
        // moves the pen to the letter first does. From anywhere else (the dots
        // of Nastaliq hang far from their letter), its ink alone is no proof.
        if !same(at, l.at) && !same(at, l.end) {
            return None;
        }
        // Two signs at one place that are not one letter's: not told.
        if own.is_some_and(|o| !same(o.at, l.at)) {
            return None;
        }
        own = Some(l);
    }
    own
}

/// How text is set.
#[derive(Clone)]
struct Setting {
    font: Option<Rc<Font>>,
    size: f32,
    char_spacing: f32,
    word_spacing: f32,
    scale: f32,
    leading: f32,
    rise: f32,
    render: i32,
}

impl Default for Setting {
    fn default() -> Self {
        Setting {
            font: None,
            size: 0.0,
            char_spacing: 0.0,
            word_spacing: 0.0,
            scale: 1.0,
            leading: 0.0,
            rise: 0.0,
            render: 0,
        }
    }
}

/// The graphics state a `q` saves: the transform and the text state.
#[derive(Clone)]
struct Gs {
    ctm: Matrix,
    text: Setting,
    line: f32,
    /// What is painted shows only through a soft mask.
    masked: bool,
    /// And something was cut in that.
    mask_cut: bool,
    /// What is painted is so thin that it does not show.
    thin: bool,
    /// The patterns chosen as the colours to fill and to draw lines with.
    fill: Option<Rc<[u8]>>,
    stroke: Option<Rc<[u8]>>,
    around: Around,
}

/// What is round a drawing: the clip it is cut to, and whether something
/// else, a soft mask or the letters of a clip, decides what is seen of it.
#[derive(Clone, Default)]
struct Around {
    clip: Option<Rc<Clip>>,
    veiled: bool,
    /// The box it is seen through where the clip does not tell: nowhere for
    /// a pattern's cell that is cut off where it is painted.
    window: Option<Rect>,
}

impl Around {
    /// The box of the page a picture drawn here can be seen in.
    fn seen(&self) -> Rect {
        let all = self.window.unwrap_or([-1e6, -1e6, 1e6, 1e6]);
        self.clip
            .as_ref()
            .map_or(all, |clip| both(&clip.seen, &all))
    }
}

impl Gs {
    /// What is round a drawing made now.
    fn seen_through(&self) -> Around {
        Around {
            clip: self.around.clip.clone(),
            veiled: self.around.veiled || self.masked || self.thin,
            window: self.around.window,
        }
    }
}

/// An open marked-content sequence.
struct Mc {
    /// The `BDC` that opened it (none for `BMC`) and its tag.
    open: Option<(Range<usize>, Vec<u8>)>,
    mcid: Option<i64>,
    /// The name of its properties, where they are kept in the resources.
    list: Option<Vec<u8>>,
    cut: bool,
}

fn num(o: &Object) -> Option<f32> {
    match o {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r),
        _ => None,
    }
    .filter(|v| v.is_finite())
}

fn translate(x: f32, y: f32) -> Matrix {
    Matrix([1.0, 0.0, 0.0, 1.0, x, y])
}

/// What the fates of a path's outlines made of it.
#[derive(Default)]
struct Laid {
    changed: bool,
    /// Nothing of it is left to paint.
    empty: bool,
    /// Its last outline is no longer the one it was.
    last: bool,
}

/// Writes the `fates` of a path's outlines over its operators at `path`.
fn lay_out(
    path: &[Range<usize>],
    fates: Vec<(Range<usize>, Fate)>,
    ctm: Matrix,
    edits: &mut Vec<(Range<usize>, Vec<u8>)>,
) -> Laid {
    let back = ctm.invert();
    let mut laid = Laid {
        empty: true,
        ..Laid::default()
    };
    for (at, fate) in fates {
        laid.last = fate != Fate::Stays;
        laid.changed |= laid.last;
        laid.empty &= fate == Fate::Goes;
        let lines = match (fate, back) {
            (Fate::Stays, _) => continue,
            (Fate::Cut(lines), Some(back)) => drawn(&lines, back),
            _ => Vec::new(),
        };
        let mut with = Some(lines);
        for range in path.get(at).unwrap_or_default() {
            edits.push((range.clone(), with.take().unwrap_or_default()));
        }
    }
    laid
}

/// Lines on the page, each closed or not, as path operators.
fn drawn(lines: &[(Vec<(f32, f32)>, bool)], back: Matrix) -> Vec<u8> {
    let mut out = String::new();
    for (line, closed) in lines {
        for (k, (x, y)) in line.iter().enumerate() {
            let (x, y) = back.apply(*x, *y);
            out.push_str(&format!("{x} {y} {} ", if k == 0 { "m" } else { "l" }));
        }
        if *closed {
            out.push_str("h ");
        }
    }
    out.into_bytes()
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push('<');
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s.push('>');
    s
}

/// A number as content syntax: no exponent, no needless digits.
fn number_text(v: f32) -> String {
    let s = format!("{:.3}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" {
        "0".into()
    } else {
        s.into()
    }
}

/// A content-syntax name, `#`-escaped where it must be.
fn name_text(n: &[u8]) -> String {
    let mut s = String::from("/");
    for &b in n {
        if b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+') {
            s.push(b as char);
        } else {
            s.push_str(&format!("#{b:02X}"));
        }
    }
    s
}

/// A soft mask's group and the transform it was set under, bit for bit.
type MaskAt = (ObjectId, [u32; 6]);

pub(super) struct Walker<'a> {
    pub pdf: &'a mut PdfDocument,
    marks: Marks,
    /// What is walked is drawn through a soft mask.
    masked: bool,
    /// What is walked is a soft mask: it says how much of a colour shows.
    in_mask: bool,
    /// What is round the stream being walked.
    around: Around,
    /// Layers open round what is being drawn: they may be hidden.
    layers: usize,
    looks_left: usize,
    /// Masks walked already: a program sets the same one again and again.
    masks: HashMap<MaskAt, Option<ObjectId>>,
    /// How text is set where the stream walked next is drawn: a form takes it
    /// over, a mask and a pattern begin anew.
    setting: Setting,
    fonts: HashMap<ObjectId, Rc<Font>>,
    pub counts: Counts,
    /// What was redrawn from a copy, or not at all, as the file had it: the
    /// file may point at the original from elsewhere too, as its structure
    /// does.
    pub redrawn: Vec<(ObjectId, Option<ObjectId>)>,
    /// What something that was left out unread drew: nothing does now, unless
    /// it is drawn elsewhere too.
    pub unread: BTreeSet<ObjectId>,
    /// Marked-content ids round text that was cut in a form, which has its
    /// own numbers for them.
    pub inner: BTreeSet<(ObjectId, i64)>,
    /// Lists of properties, each written in a stream's resources, that said
    /// what was cut.
    pub said: Vec<Dictionary>,
    forms_left: usize,
    walking: Vec<ObjectId>,
}

impl<'a> Walker<'a> {
    /// The walk of a page of which `seen` is shown.
    pub fn new(
        pdf: &'a mut PdfDocument,
        marks: &[Rect],
        letters: &[(f32, f32)],
        signs: &[Sign],
        seen: Rect,
    ) -> Self {
        let mut letters = letters.to_vec();
        letters.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut signs = signs.to_vec();
        signs.sort_by(|a, b| a.0 .0.total_cmp(&b.0 .0));
        Self {
            pdf,
            marks: Marks {
                boxes: marks.to_vec(),
                letters,
                signs,
            },
            masked: false,
            in_mask: false,
            around: Around {
                clip: Some(Clip::rect(None, seen)),
                veiled: false,
                window: None,
            },
            layers: 0,
            looks_left: MAX_LOOKS,
            masks: HashMap::new(),
            setting: Setting::default(),
            fonts: HashMap::new(),
            counts: Counts::default(),
            redrawn: Vec::new(),
            unread: BTreeSet::new(),
            inner: BTreeSet::new(),
            said: Vec::new(),
            forms_left: MAX_FORMS,
            walking: Vec::new(),
        }
    }

    fn resolve(&self, o: &Object) -> Object {
        match o {
            Object::Reference(id) => self
                .pdf
                .doc
                .get_object(*id)
                .cloned()
                .unwrap_or(Object::Null),
            o => o.clone(),
        }
    }

    /// A resource group (`/Font`, `/XObject`, `/Properties`) of `resources`.
    fn group(&self, resources: &Dictionary, key: &[u8]) -> Dictionary {
        resources
            .get(key)
            .ok()
            .map(|g| self.resolve(g))
            .and_then(|g| g.as_dict().ok().cloned())
            .unwrap_or_default()
    }

    fn font(&mut self, resources: &Dictionary, name: &[u8]) -> Rc<Font> {
        let fonts = self.group(resources, b"Font");
        match fonts.get(name) {
            Ok(Object::Reference(id)) => {
                if let Some(f) = self.fonts.get(id) {
                    return f.clone();
                }
                let font = Rc::new(Font::read(&self.pdf.doc, &Object::Reference(*id)));
                self.fonts.insert(*id, font.clone());
                font
            }
            Ok(o) => Rc::new(Font::read(&self.pdf.doc, o)),
            Err(_) => Rc::new(Font::unknown()),
        }
    }

    /// Walks `content`, drawn with `resources` under `ctm`.
    pub fn walk(
        &mut self,
        content: &[u8],
        resources: &Dictionary,
        ctm: Matrix,
        depth: usize,
    ) -> Result<Outcome> {
        let mut edits: Vec<(Range<usize>, Vec<u8>)> = Vec::new();
        let mut names: Vec<(Group, Vec<u8>, ObjectId)> = Vec::new();
        let mut dropped: BTreeSet<(Group, Vec<u8>)> = BTreeSet::new();
        let mut mcids = BTreeSet::new();
        let mut gs = Gs {
            ctm,
            text: self.setting.clone(),
            line: 1.0,
            masked: self.masked,
            mask_cut: false,
            thin: false,
            fill: None,
            stroke: None,
            around: self.around.clone(),
        };
        let mut saved: Vec<Gs> = Vec::new();
        let (mut tm, mut tlm) = (Matrix::IDENTITY, Matrix::IDENTITY);
        // Every marked-content sequence met, and those open now, outermost
        // first: one may close before it is known whether it held cut text.
        let mut mc: Vec<Mc> = Vec::new();
        let mut open: Vec<usize> = Vec::new();
        let layers_round = self.layers;
        // Show operators whose dots wait for the letter after them, and the
        // last letter drawn before them.
        let mut waiting: Vec<Shown> = Vec::new();
        let mut before: Option<Letter> = None;
        // The path being built: its operators' ranges, its box, and whether
        // a clip was asked for before it is painted.
        let mut path: Vec<Range<usize>> = Vec::new();
        let mut path_box: Option<Rect> = None;
        let mut only_boxes = true;
        let mut sketch = Sketch::default();
        let mut outline = Outline::default();
        let mut clip = false;
        let mut count = 0usize;
        let xobjects = self.group(resources, Group::XObject.key());
        let states = self.group(resources, Group::State.key());
        let patterns = self.group(resources, Group::Pattern.key());
        let mut taken: BTreeSet<Vec<u8>> = [&xobjects, &states, &patterns]
            .into_iter()
            .flat_map(|group| group.iter().map(|(k, _)| k.clone()))
            .collect();
        let mut tilings: BTreeMap<Vec<u8>, Option<Tiling>> = BTreeMap::new();

        for op in ops(content) {
            count += 1;
            if count > MAX_OPS {
                return Err(Error::Edit(
                    "a page's content is too long to redact safely".into(),
                ));
            }
            let name = op.operator.as_slice();
            match name {
                b"q" => saved.push(gs.clone()),
                b"Q" => {
                    if let Some(g) = saved.pop() {
                        gs = g;
                    }
                }
                b"cm" => {
                    if let Some(m) = op.matrix() {
                        gs.ctm = Matrix(m).then(gs.ctm);
                    }
                }
                b"w" => gs.line = op.number(0).unwrap_or(gs.line),
                b"gs" => {
                    let state = op.name(0).and_then(|n| Some((n, states.get(n).ok()?)));
                    let Some((n, state)) =
                        state.and_then(|(n, s)| Some((n, self.resolve(s).as_dict().ok()?.clone())))
                    else {
                        continue;
                    };
                    if let Some([font, size]) = state
                        .get(b"Font")
                        .ok()
                        .map(|f| self.resolve(f))
                        .and_then(|f| <[Object; 2]>::try_from(f.as_array().ok()?.clone()).ok())
                    {
                        gs.text.font = Some(Rc::new(Font::read(&self.pdf.doc, &font)));
                        gs.text.size = num(&self.resolve(&size)).unwrap_or(gs.text.size);
                    }
                    if let Some(w) = state.get(b"LW").ok().and_then(|v| num(&self.resolve(v))) {
                        gs.line = w;
                    }
                    if let Some(a) = state.get(b"ca").ok().and_then(|v| num(&self.resolve(v))) {
                        gs.thin = a < 0.05;
                    }
                    let Ok(mask) = state.get(b"SMask").map(|m| self.resolve(m)) else {
                        continue;
                    };
                    gs.masked = mask.as_dict().is_ok();
                    let copy = self.mask(&state, &mask, resources, gs.ctm, depth)?;
                    gs.mask_cut = copy.is_some();
                    if let Some(id) = copy {
                        let fresh = fresh_name(&mut taken);
                        edits.push((
                            op.range.clone(),
                            format!("{} gs", name_text(&fresh)).into_bytes(),
                        ));
                        dropped.insert((Group::State, n.to_vec()));
                        names.push((Group::State, fresh, id));
                    }
                }
                b"cs" | b"sc" | b"g" | b"rg" | b"k" => gs.fill = None,
                b"CS" | b"SC" | b"G" | b"RG" | b"K" => gs.stroke = None,
                b"scn" | b"SCN" => {
                    let chosen = match op.operands.last() {
                        Some((Operand::Name(n), at)) => {
                            let tiling = tilings.entry(n.clone()).or_insert_with(|| {
                                let held = patterns.get(n).ok()?;
                                Tiling::read(&self.pdf.doc, held, ctm)
                            });
                            tiling.as_mut().map(|t| {
                                t.chosen.push((op.range.clone(), at.clone()));
                                Rc::from(n.as_slice())
                            })
                        }
                        _ => None,
                    };
                    match name {
                        b"scn" => gs.fill = chosen,
                        _ => gs.stroke = chosen,
                    }
                }
                b"BT" => {
                    tm = Matrix::IDENTITY;
                    tlm = Matrix::IDENTITY;
                }
                b"Tf" => {
                    if let Some(font) = op.name(0) {
                        gs.text.font = Some(self.font(resources, font));
                    }
                    gs.text.size = op
                        .number(1)
                        .filter(|s| s.is_finite())
                        .unwrap_or(gs.text.size);
                }
                b"Tc" => gs.text.char_spacing = op.number(0).unwrap_or(gs.text.char_spacing),
                b"Tw" => gs.text.word_spacing = op.number(0).unwrap_or(gs.text.word_spacing),
                b"Tz" => gs.text.scale = op.number(0).map(|z| z / 100.0).unwrap_or(gs.text.scale),
                b"TL" => gs.text.leading = op.number(0).unwrap_or(gs.text.leading),
                b"Ts" => gs.text.rise = op.number(0).unwrap_or(gs.text.rise),
                b"Tr" => {
                    gs.text.render = op.number(0).map_or(gs.text.render, |n| n as i32);
                    // The letters shown from here on are a clip.
                    gs.around.veiled |= gs.text.render >= 4;
                }
                b"Td" | b"TD" => {
                    if let (Some(x), Some(y)) = (op.number(0), op.number(1)) {
                        if name == b"TD" {
                            gs.text.leading = -y;
                        }
                        tlm = translate(x, y).then(tlm);
                        tm = tlm;
                    }
                }
                b"Tm" => {
                    if let Some(m) = op.matrix() {
                        tlm = Matrix(m);
                        tm = tlm;
                    }
                }
                b"T*" => {
                    tlm = translate(0.0, -gs.text.leading).then(tlm);
                    tm = tlm;
                }
                b"Tj" | b"TJ" | b"'" | b"\"" => {
                    match self.show(&op, content, &mut gs, &mut tm, &mut tlm, &mut edits)? {
                        Placing::Nothing => {}
                        Placing::Gone => open.iter().for_each(|k| mc[*k].cut = true),
                        Placing::Shown(mut shown) => {
                            if gs.text.render != 3 && (gs.fill.is_some() || gs.stroke.is_some()) {
                                let area = shown.area();
                                for used in [&gs.fill, &gs.stroke].into_iter().flatten() {
                                    self.painted(&mut tilings, used, &area, None, &gs, &open);
                                }
                            }
                            shown.inside = open.clone();
                            let own = open.last().copied();
                            let first = shown.glyphs.iter().find(|g| !g.loose);
                            if let Some(first) = first.map(|g| Letter::of(g, own)) {
                                for mut w in waiting.drain(..) {
                                    let last = w.last_letter().or(before);
                                    if self.settle(
                                        &mut w,
                                        before.as_ref(),
                                        Some(&first),
                                        &mut edits,
                                    ) {
                                        w.inside.iter().for_each(|k| mc[*k].cut = true);
                                    }
                                    before = last;
                                }
                            }
                            waiting.push(*shown);
                        }
                    }
                }
                b"BMC" => {
                    open.push(mc.len());
                    mc.push(Mc {
                        open: None,
                        mcid: None,
                        list: None,
                        cut: false,
                    });
                }
                b"BDC" => {
                    let tag = op
                        .name(0)
                        .map(<[u8]>::to_vec)
                        .unwrap_or_else(|| b"Span".to_vec());
                    let mcid = self.mcid(&op, content, resources);
                    self.layers += usize::from(tag == b"OC");
                    open.push(mc.len());
                    mc.push(Mc {
                        open: Some((op.range.clone(), tag)),
                        mcid,
                        list: op.name(1).map(<[u8]>::to_vec),
                        cut: false,
                    });
                }
                b"EMC" => {
                    let ended = open.pop().and_then(|k| mc[k].open.as_ref());
                    self.layers -= usize::from(ended.is_some_and(|(_, tag)| tag == b"OC"));
                }
                b"m" | b"l" | b"c" | b"v" | b"y" | b"re" | b"h" => {
                    let numbers: Vec<f32> = op
                        .operands
                        .iter()
                        .filter_map(|(o, _)| match o {
                            Operand::Number(n) if n.is_finite() => Some(*n),
                            _ => None,
                        })
                        .collect();
                    let mut points: Vec<(f32, f32)> = if name == b"re" && numbers.len() == 4 {
                        let [x, y, w, h] = [numbers[0], numbers[1], numbers[2], numbers[3]];
                        vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
                    } else {
                        numbers
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|[x, y]| (*x, *y))
                            .collect()
                    };
                    for p in points.iter_mut() {
                        *p = gs.ctm.apply(p.0, p.1);
                    }
                    if !points.is_empty() {
                        let b = bounds(&points);
                        path_box = Some(match path_box {
                            Some(a) => [
                                a[0].min(b[0]),
                                a[1].min(b[1]),
                                a[2].max(b[2]),
                                a[3].max(b[3]),
                            ],
                            None => b,
                        });
                    }
                    only_boxes &= matches!(name, b"re" | b"h");
                    sketch.add(name, &points);
                    outline.add(name, &numbers, gs.ctm);
                    path.push(op.range.clone());
                }
                b"W" | b"W*" => clip = true,
                b"S" | b"s" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                    let fills = !matches!(name, b"n" | b"S" | b"s");
                    let lines = !matches!(name, b"n" | b"f" | b"F" | b"f*");
                    let tiled: [Option<Rc<[u8]>>; 2] = [
                        gs.fill.clone().filter(|_| fills),
                        gs.stroke.clone().filter(|_| lines),
                    ];
                    let by_tiles = tiled.iter().any(Option::is_some);
                    // A box painted through a mask is the colour of the words
                    // in it, all along the line: taken out for one of them,
                    // the others would no longer show.
                    let colour = gs.masked && only_boxes;
                    let boxes = &self.marks.boxes;
                    let held = path_box.is_some_and(|b| self.marks.hold(&b));
                    // What is said of a shape says what it showed: a word
                    // drawn as shapes, or a colour seen through a mask of
                    // words, some of them cut.
                    let mut less = gs.mask_cut && path_box.is_some_and(|b| self.marks.touch(&b));
                    if by_tiles {
                        // A picture painted as a colour is blanked under the
                        // mark, like any other: it goes only when all of it
                        // is under one.
                        let goes = held && !clip;
                        if let Some(b) = path_box {
                            let out = gs.line.abs() * gs.ctm.scale();
                            let wide = [b[0] - out, b[1] - out, b[2] + out, b[3] + out];
                            let [fill, stroke] = &tiled;
                            for (used, area, outline) in
                                [(fill, b, Some(&outline)), (stroke, wide, None)]
                            {
                                let Some(used) = used else { continue };
                                if goes {
                                    self.taken_out(&mut tilings, used, &area, &gs);
                                } else {
                                    self.painted(&mut tilings, used, &area, outline, &gs, &open);
                                }
                            }
                        }
                        if goes {
                            edits.extend(path.drain(..).map(|range| (range, Vec::new())));
                            edits.push((op.range.clone(), Vec::new()));
                            self.counts.paths += 1;
                            less = true;
                        }
                    } else if name != b"n" && !clip && (held || !colour) {
                        let drawn = matches!(name, b"S" | b"s");
                        match sketch.fates(drawn, boxes) {
                            Some(fates) => {
                                let laid = lay_out(&path, fates, gs.ctm, &mut edits);
                                self.counts.paths += usize::from(laid.changed);
                                less |= laid.changed;
                                if laid.empty && laid.changed {
                                    edits.push((op.range.clone(), Vec::new()));
                                } else if laid.last && name == b"s" {
                                    // `s` would join the ends of a border
                                    // that was cut open.
                                    edits.push((op.range.clone(), b"S".to_vec()));
                                }
                            }
                            None if path_box.is_some_and(|b| covered(&b, boxes)) => {
                                edits.extend(path.drain(..).map(|range| (range, Vec::new())));
                                edits.push((op.range.clone(), Vec::new()));
                                self.counts.paths += 1;
                                less = true;
                            }
                            None => {}
                        }
                    }
                    if less {
                        open.iter().for_each(|k| mc[*k].cut = true);
                    }
                    let outline = std::mem::take(&mut outline);
                    if clip {
                        let within = path_box.unwrap_or_default();
                        gs.around.clip = Some(Clip::inside(gs.around.clip.take(), outline, within));
                    }
                    path.clear();
                    path_box = None;
                    only_boxes = true;
                    sketch = Sketch::default();
                    clip = false;
                }
                b"Do" => {
                    if let Some(x) = op.name(0) {
                        if gs.fill.is_some() || gs.stroke.is_some() {
                            // A shape given as a picture of one bit, or a form
                            // that takes its colours from here.
                            if let Some(area) = self.takes_colours(x, &xobjects, gs.ctm) {
                                for used in [&gs.fill, &gs.stroke].into_iter().flatten() {
                                    self.painted(&mut tilings, used, &area, None, &gs, &open);
                                }
                            }
                        }
                        let outer = std::mem::replace(&mut self.masked, gs.masked);
                        let outside = std::mem::replace(&mut self.around, gs.seen_through());
                        let setting = std::mem::replace(&mut self.setting, gs.text.clone());
                        let drawn = self.draw(x, &xobjects, resources, gs.ctm, depth);
                        self.setting = setting;
                        self.around = outside;
                        self.masked = outer;
                        let drawn = drawn?;
                        if drawn.is_some() || gs.mask_cut {
                            // What is said of a drawing round it may say what
                            // was taken out of it.
                            open.iter().for_each(|k| mc[*k].cut = true);
                        }
                        if let Some(drawn) = drawn {
                            dropped.insert((Group::XObject, x.to_vec()));
                            match drawn {
                                Drawn::Gone => edits.push((op.range.clone(), Vec::new())),
                                Drawn::Copy(id) => {
                                    let fresh = fresh_name(&mut taken);
                                    edits.push((
                                        op.range.clone(),
                                        format!("{} Do", name_text(&fresh)).into_bytes(),
                                    ));
                                    names.push((Group::XObject, fresh, id));
                                }
                            }
                        }
                    }
                }
                b"BI" => {
                    let quad = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
                        .map(|(x, y)| gs.ctm.apply(x, y));
                    if let Some(used) = &gs.fill {
                        self.painted(&mut tilings, used, &bounds(&quad), None, &gs, &open);
                    }
                    if self.marks.touch(&bounds(&quad)) {
                        open.iter().for_each(|k| mc[*k].cut = true);
                        let bytes = &content[op.range.clone()];
                        match pixels::paint_inline(
                            &self.pdf.doc,
                            resources,
                            bytes,
                            &op,
                            op.range.start,
                            gs.ctm,
                            (&self.marks.boxes, &gs.around.seen()),
                        ) {
                            Some(painted) => {
                                self.counts.images += 1;
                                edits.push((op.range.clone(), painted));
                            }
                            None => {
                                self.counts.images_removed += 1;
                                edits.push((op.range.clone(), Vec::new()));
                            }
                        }
                    }
                }
                b"sh" if gs.mask_cut => open.iter().for_each(|k| mc[*k].cut = true),
                _ => {}
            }
        }
        self.layers = layers_round;
        for mut w in waiting {
            let last = w.last_letter().or(before);
            if self.settle(&mut w, before.as_ref(), None, &mut edits) {
                w.inside.iter().for_each(|k| mc[*k].cut = true);
            }
            before = last;
        }
        for (name, tiling) in tilings {
            let Some(tiling) = tiling else { continue };
            if tiling.taken_out && !tiling.painted {
                edits.extend(tiling.chosen.iter().map(|(op, _)| (op.clone(), Vec::new())));
                self.note(tiling.id, &Drawn::Gone);
                self.unread_with_all_in(&tiling.stream.dict);
                dropped.insert((Group::Pattern, name));
                continue;
            }
            let Some(places) = tiling.places() else {
                continue;
            };
            let Some(id) = self.cell(&tiling, places, resources, depth)? else {
                continue;
            };
            tiling.inside.iter().for_each(|k| mc[*k].cut = true);
            let fresh = fresh_name(&mut taken);
            let with = name_text(&fresh).into_bytes();
            // The name alone: what is before it, the colour of a pattern that
            // has none, stays.
            let chosen = tiling.chosen.iter();
            edits.extend(chosen.map(|(_, at)| (at.clone(), with.clone())));
            dropped.insert((Group::Pattern, name));
            names.push((Group::Pattern, fresh, id));
        }
        // One left open at the end of the stream is closed by no EMC here,
        // but its properties are as telling.
        for met in mc {
            if let Some(list) = met.list.as_ref().filter(|_| met.cut) {
                self.forget_said(resources, list);
            }
            close(met, &mut edits, &mut mcids);
        }
        if edits.is_empty() {
            return Ok(Outcome {
                content: None,
                names,
                dropped,
                mcids,
            });
        }
        edits.sort_by_key(|(r, _)| r.start);
        let mut out = Vec::with_capacity(content.len());
        let mut at = 0;
        for (range, with) in edits {
            if range.start < at {
                return Err(Error::Edit(
                    "the page's content could not be rewritten safely".into(),
                ));
            }
            out.extend_from_slice(&content[at..range.start]);
            out.push(b' ');
            out.extend_from_slice(&with);
            out.push(b' ');
            at = range.end;
        }
        out.extend_from_slice(&content[at.min(content.len())..]);
        Ok(Outcome {
            content: Some(out),
            names,
            dropped,
            mcids,
        })
    }

    /// Something whose box is `area` is painted with the pattern `used`. Its
    /// `outline` is given when it is a shape filled whole.
    fn painted(
        &mut self,
        tilings: &mut BTreeMap<Vec<u8>, Option<Tiling>>,
        used: &[u8],
        area: &Rect,
        outline: Option<&Outline>,
        gs: &Gs,
        open: &[usize],
    ) {
        if let Some(Some(tiling)) = tilings.get_mut(used) {
            if self.marks.touch(area) {
                tiling.inside.extend(open);
            }
            tiling.paint(
                area,
                outline.filter(|_| self.layers == 0 && !gs.seen_through().veiled),
                gs.around.clip.as_ref(),
                &self.marks,
                &mut self.looks_left,
            );
            tiling.painted = true;
        }
    }

    /// The same for something that is not painted any more: what it showed
    /// goes from the pattern too, which may be painted with elsewhere.
    fn taken_out(
        &mut self,
        tilings: &mut BTreeMap<Vec<u8>, Option<Tiling>>,
        used: &[u8],
        area: &Rect,
        gs: &Gs,
    ) {
        if let Some(Some(tiling)) = tilings.get_mut(used) {
            let clip = gs.around.clip.as_ref();
            tiling.paint(area, None, clip, &self.marks, &mut self.looks_left);
            tiling.taken_out = true;
        }
    }

    /// Where the XObject `name` paints with the colours in force, if it may.
    fn takes_colours(&self, name: &[u8], xobjects: &Dictionary, ctm: Matrix) -> Option<Rect> {
        let Object::Stream(s) = self.resolve(xobjects.get(name).ok()?) else {
            return None;
        };
        if matches!(
            s.dict.get(b"Subtype").map(|s| self.resolve(s)),
            Ok(Object::Name(n)) if n == b"Form"
        ) {
            return Some([-1e6, -1e6, 1e6, 1e6]);
        }
        let stencil = s.dict.get(b"ImageMask").map(|m| self.resolve(m));
        matches!(stencil, Ok(Object::Boolean(true))).then(|| {
            bounds(&[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)].map(|(x, y)| ctm.apply(x, y)))
        })
    }

    /// A form or a pattern is drawn no more, unread: nor is what it drew,
    /// unless something else does, and no list may keep that in the file.
    fn unread_with_all_in(&mut self, dict: &Dictionary) {
        let mut next = vec![dict.clone()];
        while let Some(dict) = next.pop() {
            let Ok(Object::Dictionary(resources)) = dict.get(b"Resources").map(|r| self.resolve(r))
            else {
                continue;
            };
            let mut met = Vec::new();
            for kind in [Group::XObject, Group::State, Group::Pattern] {
                for (_, held) in self.group(&resources, kind.key()).iter() {
                    crate::hidden::collect_refs(held, &mut met, 0);
                }
            }
            while let Some(id) = met.pop() {
                // Each is looked into once, however they name one another.
                if !self.unread.insert(id) {
                    continue;
                }
                match self.pdf.doc.get_object(id) {
                    Ok(Object::Stream(s)) => next.push(s.dict.clone()),
                    // A graphics state, or its mask: what it is drawn through.
                    Ok(o) => crate::hidden::collect_refs(o, &mut met, 0),
                    Err(_) => {}
                }
            }
        }
    }

    /// The `/MCID` of a `BDC`, from its properties written in place or named
    /// in the resources.
    fn mcid(&self, op: &Op, content: &[u8], resources: &Dictionary) -> Option<i64> {
        let props = match op.operands.get(1)? {
            (Operand::Name(n), _) => self
                .group(resources, b"Properties")
                .get(n)
                .ok()
                .map(|p| self.resolve(p))?,
            (_, range) => {
                let parsed =
                    Content::decode(&[&content[range.clone()], b" BMC".as_slice()].concat())
                        .ok()?;
                parsed.operations.first()?.operands.first()?.clone()
            }
        };
        props.as_dict().ok()?.get(b"MCID").ok()?.as_i64().ok()
    }

    /// The properties `name` said what was cut: the list stays in the file
    /// with the resources, which other pages may share, and no longer says it.
    fn forget_said(&mut self, resources: &Dictionary, name: &[u8]) {
        match self.group(resources, b"Properties").get(name) {
            Ok(Object::Reference(id)) => {
                if let Ok(list) = self.pdf.doc.get_dictionary_mut(*id) {
                    unsaid(list);
                }
            }
            Ok(Object::Dictionary(list))
                if SAID.iter().any(|key| list.has(key)) && !self.said.contains(list) =>
            {
                self.said.push(list.clone());
            }
            _ => {}
        }
    }

    /// A show operator: its glyphs placed, and the pen moved as the reader
    /// moves it. What is cut of them is for [`Walker::settle`] to say: a dot
    /// drawn before its letter goes with a letter not met yet. `None` when it
    /// draws nothing that can be cut; `cut` when it was taken out whole.
    fn show(
        &mut self,
        op: &Op,
        content: &[u8],
        gs: &mut Gs,
        tm: &mut Matrix,
        tlm: &mut Matrix,
        edits: &mut Vec<(Range<usize>, Vec<u8>)>,
    ) -> Result<Placing> {
        let name = op.operator.as_slice();
        let parsed = Content::decode(&content[op.range.clone()]).ok();
        let Some(operation) = parsed.and_then(|p| p.operations.into_iter().next()) else {
            return Ok(match self.unreadable(op, gs, tm, edits)? {
                true => Placing::Gone,
                false => Placing::Nothing,
            });
        };
        let mut prefix = String::new();
        let items: Vec<Object> = match name {
            b"TJ" => match operation.operands.first() {
                Some(Object::Array(a)) => a.clone(),
                _ => return Ok(Placing::Nothing),
            },
            b"\"" => {
                let (Some(aw), Some(ac)) = (
                    operation.operands.first().and_then(num),
                    operation.operands.get(1).and_then(num),
                ) else {
                    return Ok(Placing::Nothing);
                };
                gs.text.word_spacing = aw;
                gs.text.char_spacing = ac;
                prefix = format!("{} Tw {} Tc T* ", number_text(aw), number_text(ac));
                operation.operands.get(2).cloned().into_iter().collect()
            }
            _ => operation.operands.first().cloned().into_iter().collect(),
        };
        if name == b"'" || name == b"\"" {
            *tlm = translate(0.0, -gs.text.leading).then(*tlm);
            *tm = *tlm;
            if name == b"'" {
                prefix = "T* ".into();
            }
        }
        let font = gs
            .text
            .font
            .clone()
            .unwrap_or_else(|| Rc::new(Font::unknown()));
        let size = gs.text.size;
        let along = |adv: f32| -> Matrix {
            if font.vertical {
                translate(0.0, adv)
            } else {
                translate(adv * gs.text.scale, 0.0)
            }
        };
        let mut glyphs: Vec<Placed> = Vec::new();
        let mut touched = false;
        let mut whole = Vec::new();
        for (k, item) in items.iter().enumerate() {
            match item {
                Object::String(bytes, _) => {
                    let first = glyphs.len();
                    for code in font.codes(bytes) {
                        let spacing = gs.text.char_spacing
                            + if code.space {
                                gs.text.word_spacing
                            } else {
                                0.0
                            };
                        let (quad, adv) = if font.vertical {
                            let trm = Matrix([size, 0.0, 0.0, size, 0.0, gs.text.rise])
                                .then(*tm)
                                .then(gs.ctm);
                            let q = [(-0.5, -1.1), (0.5, -1.1), (0.5, 0.0), (-0.5, 0.0)]
                                .map(|(x, y)| trm.apply(x, y));
                            (q, -code.advance * size + spacing)
                        } else {
                            let trm =
                                Matrix([size * gs.text.scale, 0.0, 0.0, size, 0.0, gs.text.rise])
                                    .then(*tm)
                                    .then(gs.ctm);
                            let w = code.advance;
                            // On a slant a letter is no taller than in any other
                            // font: a font of drawn letters says how far its
                            // tallest reaches, and the middle of that can lie
                            // off the letter, outside the small boxes of a
                            // slanted word.
                            let (foot, top) = if slants(trm.0[0], trm.0[1]) {
                                (font.descent.max(MAX_DESCENT), font.ascent.min(MAX_ASCENT))
                            } else {
                                (font.descent, font.ascent)
                            };
                            let q = [(0.0, foot), (w, foot), (w, top), (0.0, top)]
                                .map(|(x, y)| trm.apply(x, y));
                            (q, code.advance * size + spacing)
                        };
                        if self.marks.touch(&bounds(&quad)) {
                            touched = true;
                        }
                        let frame =
                            Matrix([size * gs.text.scale, 0.0, 0.0, size, 0.0, gs.text.rise])
                                .then(*tm)
                                .then(gs.ctm);
                        glyphs.push(Placed {
                            item: k,
                            bytes: code.bytes.clone(),
                            adv,
                            at: frame.apply(0.0, 0.0),
                            end: if font.vertical {
                                frame.apply(0.0, 0.0)
                            } else {
                                frame.apply(code.advance, 0.0)
                            },
                            em: {
                                let (o, e) = (frame.apply(0.0, 0.0), frame.apply(1.0, 0.0));
                                (e.0 - o.0, e.1 - o.1)
                            },
                            loose: !font.vertical && code.advance.abs() < 0.01,
                            cut: self.marks.cover_glyph(&quad),
                        });
                        *tm = along(adv).then(*tm);
                    }
                    if font.whole_strings {
                        whole.push(first..glyphs.len());
                    }
                }
                other => {
                    if let Some(n) = num(other) {
                        let adv = -n / 1000.0 * size;
                        *tm = along(adv).then(*tm);
                    }
                }
            }
        }
        if glyphs.is_empty() {
            return Ok(Placing::Nothing);
        }
        Ok(Placing::Shown(Box::new(Shown {
            range: op.range.clone(),
            prefix,
            items,
            size,
            glyphs,
            whole,
            unsure: font.unsure && touched,
            inside: Vec::new(),
        })))
    }

    /// What is cut of a show operator, now that the letters on both sides of
    /// it are known: `before` and `after` are the last one drawn ahead of it
    /// that moves the pen, and the first one behind it, each with the
    /// sequence it was drawn in. True when anything was cut.
    fn settle(
        &mut self,
        shown: &mut Shown,
        before: Option<&Letter>,
        after: Option<&Letter>,
        edits: &mut Vec<(Range<usize>, Vec<u8>)>,
    ) -> bool {
        let own = shown.inside.last().copied();
        let letters: Vec<Option<Letter>> = shown
            .glyphs
            .iter()
            .map(|g| (!g.loose).then(|| Letter::of(g, own)))
            .collect();
        for (i, at) in neighbours(&letters).into_iter().enumerate() {
            let g = &shown.glyphs[i];
            if !g.loose {
                continue;
            }
            let of = |k: Option<usize>| k.and_then(|k| letters[k].as_ref());
            let owner = [of(at.0).or(before), of(at.1).or(after)];
            let between = &mut self.counts.between;
            shown.glyphs[i].cut = goes(g, own, owner, &self.marks.signs, between);
        }
        for range in &shown.whole {
            if shown.glyphs[range.clone()].iter().any(|g| g.cut) {
                shown.glyphs[range.clone()]
                    .iter_mut()
                    .for_each(|g| g.cut = true);
            }
        }
        if shown.unsure {
            // Its boxes are guesses: none of the run is trusted to be clear.
            shown.glyphs.iter_mut().for_each(|g| g.cut = true);
            self.counts.runs += 1;
        }
        let cut = shown.glyphs.iter().filter(|g| g.cut).count();
        if cut == 0 {
            return false;
        }
        self.counts.glyphs += cut;
        // The run again, with each cut glyph's bytes replaced by the
        // adjustment that moves the pen as far as the glyph did.
        let size = shown.size;
        let mut out: Vec<String> = Vec::new();
        let mut pending = 0.0f32;
        let flush = |out: &mut Vec<String>, pending: &mut f32| {
            if pending.abs() > 1e-4 {
                out.push(number_text(*pending));
            }
            *pending = 0.0;
        };
        let mut g = shown.glyphs.iter().peekable();
        for (k, item) in shown.items.iter().enumerate() {
            match item {
                Object::String(bytes, _) => {
                    let mut kept: Vec<u8> = Vec::new();
                    while let Some(glyph) = g.next_if(|x| x.item == k) {
                        if glyph.cut {
                            if !kept.is_empty() {
                                flush(&mut out, &mut pending);
                                out.push(hex(&kept));
                                kept.clear();
                            }
                            if size.abs() > 1e-6 {
                                pending += -glyph.adv / size * 1000.0;
                            }
                        } else {
                            kept.extend_from_slice(&bytes[glyph.bytes.clone()]);
                        }
                    }
                    if !kept.is_empty() {
                        flush(&mut out, &mut pending);
                        out.push(hex(&kept));
                    }
                }
                other => {
                    if let Some(n) = num(other) {
                        pending += n;
                    }
                }
            }
        }
        flush(&mut out, &mut pending);
        let text = format!("{}[{}] TJ", shown.prefix, out.join(" "));
        edits.push((shown.range.clone(), text.into_bytes()));
        true
    }

    /// A show operator whose operands cannot be read: taken out whole if it
    /// starts anywhere near a mark — its glyphs cannot be placed, so none
    /// can be shown to be clear.
    fn unreadable(
        &mut self,
        op: &Op,
        gs: &Gs,
        tm: &Matrix,
        edits: &mut Vec<(Range<usize>, Vec<u8>)>,
    ) -> Result<bool> {
        let size = gs.text.size.abs().max(1.0);
        let trm = tm.then(gs.ctm);
        let (x, y) = trm.apply(0.0, 0.0);
        let reach = size * trm.scale().max(1.0) * 50.0;
        if self
            .marks
            .touch(&[x - reach, y - reach, x + reach, y + reach])
        {
            edits.push((op.range.clone(), Vec::new()));
            self.counts.runs += 1;
            return Ok(true);
        }
        Ok(false)
    }

    /// A `Do`: an image or a form drawn over a mark, redrawn from a copy or
    /// not drawn at all. `None` leaves it as it is.
    fn draw(
        &mut self,
        name: &[u8],
        xobjects: &Dictionary,
        resources: &Dictionary,
        ctm: Matrix,
        depth: usize,
    ) -> Result<Option<Drawn>> {
        let Ok(held) = xobjects.get(name) else {
            return Ok(None);
        };
        let id = held.as_reference().ok();
        let Object::Stream(stream) = self.resolve(held) else {
            return Ok(None);
        };
        let subtype = stream.dict.get(b"Subtype").map(|s| self.resolve(s));
        let subtype = subtype.as_ref().ok().and_then(|s| s.as_name().ok());
        let drawn = match subtype.unwrap_or(b"") {
            b"Image" => {
                let quad =
                    [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)].map(|(x, y)| ctm.apply(x, y));
                if !self.marks.touch(&bounds(&quad)) {
                    return Ok(None);
                }
                match pixels::paint_image(
                    &self.pdf.doc,
                    &stream,
                    ctm,
                    &self.marks.boxes,
                    &self.around.seen(),
                    self.in_mask,
                ) {
                    Some(painted) => {
                        let mut image = painted.image;
                        if let Some(mask) = painted.soft_mask {
                            let mask_id = self.pdf.doc.add_object(mask);
                            image.dict.set("SMask", Object::Reference(mask_id));
                        }
                        if let Some(stencil) = painted.stencil {
                            let stencil_id = self.pdf.doc.add_object(stencil);
                            image.dict.set("Mask", Object::Reference(stencil_id));
                        }
                        self.counts.images += 1;
                        Ok(Some(Drawn::Copy(self.pdf.doc.add_object(image))))
                    }
                    None => {
                        self.counts.images_removed += 1;
                        Ok(Some(Drawn::Gone))
                    }
                }
            }
            // Noted in there, as masks and patterns are.
            b"Form" => return self.form(id, stream, resources, ctm, depth),
            _ => Ok(None),
        };
        if let Ok(Some(drawn)) = &drawn {
            self.note(id, drawn);
        }
        drawn
    }

    /// Keeps what became of the object `id`.
    fn note(&mut self, id: Option<ObjectId>, drawn: &Drawn) {
        if let Some(id) = id {
            let copy = match drawn {
                Drawn::Copy(copy) => Some(*copy),
                Drawn::Gone => None,
            };
            self.redrawn.push((id, copy));
        }
    }

    fn form(
        &mut self,
        id: Option<ObjectId>,
        stream: Stream,
        resources: &Dictionary,
        ctm: Matrix,
        depth: usize,
    ) -> Result<Option<Drawn>> {
        let drawn = self.form_walked(id, stream, resources, ctm, depth);
        if let Ok(Some(drawn)) = &drawn {
            self.note(id, drawn);
        }
        drawn
    }

    fn form_walked(
        &mut self,
        id: Option<ObjectId>,
        stream: Stream,
        resources: &Dictionary,
        ctm: Matrix,
        depth: usize,
    ) -> Result<Option<Drawn>> {
        let matrix = match numbers(&self.pdf.doc, &stream.dict, b"Matrix").as_deref() {
            Some(&[a, b, c, d, e, f]) => Matrix([a, b, c, d, e, f]),
            _ => Matrix::IDENTITY,
        };
        let form_ctm = matrix.then(ctm);
        // A form draws nothing outside its box: one clear of every mark
        // has nothing under one.
        let bbox = numbers(&self.pdf.doc, &stream.dict, b"BBox");
        if let Some(b) = bbox.filter(|b| b.len() == 4) {
            let quad = [(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])]
                .map(|(x, y)| form_ctm.apply(x, y));
            if !self.marks.touch(&bounds(&quad)) {
                return Ok(None);
            }
            let mut outline = Outline::default();
            outline.add(b"re", &[b[0], b[1], b[2] - b[0], b[3] - b[1]], form_ctm);
            let clip = self.around.clip.take();
            self.around.clip = Some(Clip::inside(clip, outline, bounds(&quad)));
        }
        // One of a layer may not be shown at all.
        self.around.veiled |= stream.dict.has(b"OC");
        let cycle = id.is_some_and(|id| self.walking.contains(&id));
        if cycle || depth >= MAX_DEPTH || self.forms_left == 0 {
            // Over a mark and beyond what can be walked: not drawn.
            self.counts.images_removed += 1;
            self.unread_with_all_in(&stream.dict);
            return Ok(Some(Drawn::Gone));
        }
        self.forms_left -= 1;
        let own = stream
            .dict
            .get(b"Resources")
            .ok()
            .map(|r| self.resolve(r))
            .and_then(|r| r.as_dict().ok().cloned());
        let form_resources = own.clone().unwrap_or_else(|| resources.clone());
        let Ok(bytes) = stream.decompressed_content_with_limit(MAX_FORM_BYTES) else {
            self.counts.images_removed += 1;
            self.unread_with_all_in(&stream.dict);
            return Ok(Some(Drawn::Gone));
        };
        if let Some(id) = id {
            self.walking.push(id);
        }
        let outcome = self.walk(&bytes, &form_resources, form_ctm, depth + 1);
        if id.is_some() {
            self.walking.pop();
        }
        let outcome = outcome?;
        if let Some(id) = id {
            self.inner.extend(outcome.mcids.iter().map(|n| (id, *n)));
        }
        if outcome.content.is_none() && outcome.names.is_empty() {
            return Ok(None);
        }
        let mut dict = stream.dict.clone();
        for key in [
            b"Filter".as_slice(),
            b"DecodeParms",
            b"Length",
            b"PieceInfo",
            b"Metadata",
            b"LastModified",
        ] {
            dict.remove(key);
        }
        let content = outcome.content.unwrap_or(bytes);
        if !outcome.names.is_empty() || !outcome.dropped.is_empty() {
            let mut res = form_resources;
            let still = used_names(&content);
            for kind in [Group::XObject, Group::State, Group::Pattern] {
                let mut group = self.group(&res, kind.key());
                let held = group.len();
                outcome
                    .dropped
                    .iter()
                    .filter(|used| used.0 == kind && !still.contains(used))
                    .for_each(|(_, n)| {
                        group.remove(n);
                    });
                let mut changed = group.len() != held;
                for (_, n, id) in outcome.names.iter().filter(|(k, _, _)| *k == kind) {
                    group.set(n.clone(), Object::Reference(*id));
                    changed = true;
                }
                if changed {
                    res.set(kind.key(), Object::Dictionary(group));
                }
            }
            dict.set("Resources", Object::Dictionary(res));
        }
        let mut copy = Stream::new(dict, content);
        let _ = copy.compress();
        Ok(Some(Drawn::Copy(self.pdf.doc.add_object(copy))))
    }

    /// The graphics state `state`, its soft `mask` set under `ctm`: a copy
    /// whose mask has nothing under a mark, or `None` when it has nothing
    /// there as it is.
    fn mask(
        &mut self,
        state: &Dictionary,
        mask: &Object,
        resources: &Dictionary,
        ctm: Matrix,
        depth: usize,
    ) -> Result<Option<ObjectId>> {
        let Ok(held) = mask.as_dict().and_then(|m| m.get(b"G")) else {
            return Ok(None);
        };
        let id = held.as_reference().ok();
        // One with no list of its own draws by the names of what sets it, and
        // is looked at for each.
        let listed = id.is_some_and(|id| {
            let held = self.pdf.doc.get_object(id).and_then(Object::as_stream);
            held.is_ok_and(|s| s.dict.has(b"Resources"))
        });
        let at = id
            .filter(|_| listed)
            .map(|id| (id, ctm.0.map(f32::to_bits)));
        let known = at.and_then(|at| self.masks.get(&at)).copied();
        let group = match known {
            Some(group) => group,
            None => {
                let Object::Stream(stream) = self.resolve(held) else {
                    return Ok(None);
                };
                // What is painted through it is not known yet: it is taken to
                // be seen wherever its surroundings are.
                let window = self.around.window;
                let outer = std::mem::replace(&mut self.in_mask, true);
                let group = self.behind(id, stream, resources, ctm, window, depth);
                self.in_mask = outer;
                let group = group?;
                if let Some(at) = at {
                    self.masks.insert(at, group);
                }
                group
            }
        };
        let (Some(group), Ok(mask)) = (group, mask.as_dict()) else {
            return Ok(None);
        };
        let (mut mask, mut state) = (mask.clone(), state.clone());
        mask.set("G", Object::Reference(group));
        state.set("SMask", Object::Dictionary(mask));
        Ok(Some(self.pdf.doc.add_object(state)))
    }

    /// A copy of a pattern with what the marks cover taken out of its cell;
    /// `None` when that is nothing.
    fn cell(
        &mut self,
        tiling: &Tiling,
        places: Places,
        resources: &Dictionary,
        depth: usize,
    ) -> Result<Option<ObjectId>> {
        let Places::At(places) = places else {
            // Not to be told what of it is clear: an empty cell.
            self.counts.images_removed += 1;
            self.note(tiling.id, &Drawn::Gone);
            self.unread_with_all_in(&tiling.stream.dict);
            return Ok(Some(self.emptied(tiling.stream.dict.clone())));
        };
        // Walked where its first cell lies on the page, with the marks over
        // every repeat moved there.
        let mut stream = tiling.stream.clone();
        let own = stream.dict.remove(b"Matrix");
        let outer = std::mem::replace(&mut self.marks, Marks::over(places));
        let window = if tiling.cut {
            Some(NOWHERE)
        } else {
            self.around.window
        };
        // What the page's own marks left of a mask says nothing here.
        let masks = std::mem::take(&mut self.masks);
        let in_mask = std::mem::replace(&mut self.in_mask, false);
        let walked = self.behind(tiling.id, stream, resources, tiling.matrix, window, depth);
        self.in_mask = in_mask;
        self.masks = masks;
        self.marks = outer;
        let copy = walked?;
        if let (Some(id), Some(own)) = (copy, own) {
            let held = self.pdf.doc.get_object_mut(id);
            if let Ok(copy) = held.and_then(Object::as_stream_mut) {
                copy.dict.set("Matrix", own);
            }
        }
        Ok(copy)
    }

    /// What is left of a form or a pattern that draws nothing any more.
    fn emptied(&mut self, mut dict: Dictionary) -> ObjectId {
        for key in [b"Filter".as_slice(), b"DecodeParms", b"Resources"] {
            dict.remove(key);
        }
        self.pdf.doc.add_object(Stream::new(dict, Vec::new()))
    }

    /// A form that is not drawn but drawn through, or with: a copy with
    /// nothing under a mark. One that cannot be walked is copied empty, so
    /// what it was to show does not show: without a mask, all of it would.
    fn behind(
        &mut self,
        id: Option<ObjectId>,
        stream: Stream,
        resources: &Dictionary,
        ctm: Matrix,
        window: Option<Rect>,
        depth: usize,
    ) -> Result<Option<ObjectId>> {
        let dict = stream.dict.clone();
        let masked = std::mem::replace(&mut self.masked, true);
        // What is seen of it is for what it is used on to say.
        let veiled = Around {
            clip: None,
            veiled: true,
            window,
        };
        let outside = std::mem::replace(&mut self.around, veiled);
        let setting = std::mem::take(&mut self.setting);
        let drawn = self.form(id, stream, resources, ctm, depth);
        self.setting = setting;
        self.around = outside;
        self.masked = masked;
        Ok(match drawn? {
            None => None,
            Some(Drawn::Copy(id)) => Some(id),
            Some(Drawn::Gone) => Some(self.emptied(dict)),
        })
    }
}

/// What a content stream draws, sets and paints with by name.
pub(super) fn used_names(content: &[u8]) -> BTreeSet<(Group, Vec<u8>)> {
    ops(content)
        .filter_map(|op| {
            let (group, at) = match op.operator.as_slice() {
                b"Do" => (Group::XObject, 0),
                b"gs" => (Group::State, 0),
                b"scn" | b"SCN" => (Group::Pattern, op.operands.len().checked_sub(1)?),
                _ => return None,
            };
            Some((group, op.name(at)?.to_vec()))
        })
        .collect()
}

/// The fonts a content stream sets, and the lists of properties it names.
pub(super) fn used_fonts_and_lists(content: &[u8]) -> (BTreeSet<Vec<u8>>, BTreeSet<Vec<u8>>) {
    let (mut fonts, mut lists) = (BTreeSet::new(), BTreeSet::new());
    for op in ops(content) {
        let (names, at) = match op.operator.as_slice() {
            b"Tf" => (&mut fonts, 0),
            b"BDC" | b"DP" => (&mut lists, 1),
            _ => continue,
        };
        names.extend(op.name(at).map(<[u8]>::to_vec));
    }
    (fonts, lists)
}

/// What a `Do` becomes.
enum Drawn {
    /// Not drawn at all.
    Gone,
    /// Drawn from this copy instead.
    Copy(ObjectId),
}

/// A name that the resources do not use yet.
fn fresh_name(taken: &mut BTreeSet<Vec<u8>>) -> Vec<u8> {
    let mut n = 1;
    loop {
        let name = format!("Rd{n}").into_bytes();
        if taken.insert(name.clone()) {
            return name;
        }
        n += 1;
    }
}

/// What says a word again, in the properties of marked content.
pub(super) const SAID: [&[u8]; 3] = [b"ActualText", b"Alt", b"E"];

/// Takes the words out of a list of properties.
pub(super) fn unsaid(list: &mut Dictionary) {
    SAID.iter().for_each(|key| {
        list.remove(key);
    });
}

/// A sequence that held cut text loses what its properties said of it.
fn close(closed: Mc, edits: &mut Vec<(Range<usize>, Vec<u8>)>, mcids: &mut BTreeSet<i64>) {
    if !closed.cut {
        return;
    }
    if let Some(id) = closed.mcid {
        mcids.insert(id);
    }
    if let Some((range, tag)) = closed.open {
        let text = match closed.mcid {
            Some(id) => format!("{} <</MCID {id}>> BDC", name_text(&tag)),
            None => format!("{} BMC", name_text(&tag)),
        };
        edits.push((range, text.into_bytes()));
    }
}
