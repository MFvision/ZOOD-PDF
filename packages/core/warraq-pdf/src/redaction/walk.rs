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
//! * **Drawings.** A path painted mostly under a mark — a quarter of its
//!   box, or all of it — is taken out with the operators that built it. A
//!   rule or a background that only crosses the mark stays.
//! * **Forms.** A form XObject drawn over a mark is walked the same way and,
//!   when anything in it changed, drawn from a copy made for this one use:
//!   the original goes on drawing wherever else it is drawn.
//! * **Patterns.** What is painted with a tiling pattern (a picture with
//!   round corners, as a browser prints it) has the pattern's cell walked the
//!   same way, unless a repeat of it is seen whole elsewhere (`patterns`).
//!
//! Everything is bounded: the operations of a stream, the forms walked, the
//! depth they nest to. What cannot be walked within bounds is refused, never
//! left as it was under a mark.
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use lopdf::content::Content;
use lopdf::{Dictionary, Object, ObjectId, Stream};

use super::fonts::Font;
use super::patterns::{Clip, Outline, Places, Tiling, MAX_LOOKS};
use super::pixels;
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
const MAX_FORM_BYTES: usize = 64 * 1024 * 1024;

/// What was taken out, counted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Counts {
    pub glyphs: usize,
    pub runs: usize,
    pub images: usize,
    pub images_removed: usize,
    pub paths: usize,
}

/// A group of a resource dictionary whose drawings are followed.
pub(super) type Group = &'static [u8];
pub(super) const XOBJECT: Group = b"XObject";
pub(super) const PATTERN: Group = b"Pattern";

/// The walk of one content stream.
pub(super) struct Outcome {
    /// The stream rewritten, or `None` when nothing in it changed.
    pub content: Option<Vec<u8>>,
    /// XObjects and patterns the rewritten stream draws under new names: to
    /// be added to that group of its resources.
    pub names: Vec<(Group, Vec<u8>, ObjectId)>,
    /// Names whose drawing was redirected or taken out somewhere in the
    /// stream: the resources drop them when nothing draws them any more,
    /// or the original would stay in the file.
    pub dropped: BTreeSet<(Group, Vec<u8>)>,
    /// Marked-content ids round text that was cut.
    pub mcids: BTreeSet<i64>,
}

fn smallest(a: &Rect, b: &Rect) -> Option<Rect> {
    let r = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (r[2] > r[0] && r[3] > r[1]).then_some(r)
}

fn area(r: &Rect) -> f32 {
    (r[2] - r[0]).max(0.0) * (r[3] - r[1]).max(0.0)
}

pub(super) fn bounds(points: &[(f32, f32)]) -> Rect {
    let mut r = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for &(x, y) in points {
        r = [r[0].min(x), r[1].min(y), r[2].max(x), r[3].max(y)];
    }
    r
}

/// The marks of one page, in its user space.
pub(super) struct Marks(pub Rc<[Rect]>);

impl Marks {
    /// Some of `r` is under a mark.
    pub fn touch(&self, r: &Rect) -> bool {
        self.0.iter().any(|m| smallest(m, r).is_some())
    }

    /// A glyph whose corners are `quad`: its middle under a mark, or two
    /// fifths of its box.
    fn cover_glyph(&self, quad: &[(f32, f32); 4]) -> bool {
        let (cx, cy) = (
            quad.iter().map(|p| p.0).sum::<f32>() / 4.0,
            quad.iter().map(|p| p.1).sum::<f32>() / 4.0,
        );
        let b = bounds(quad);
        let whole = area(&b);
        self.0.iter().any(|m| {
            (m[0]..=m[2]).contains(&cx) && (m[1]..=m[3]).contains(&cy)
                || (whole > 0.0 && smallest(m, &b).is_some_and(|o| area(&o) >= 0.4 * whole))
        })
    }

    /// A path whose box is `b`: a quarter of it under one mark, or all of it
    /// under the marks together. A line, which has no area, is given a point
    /// of thickness.
    fn cover_path(&self, b: &Rect) -> bool {
        let mut b = *b;
        for (lo, hi) in [(0, 2), (1, 3)] {
            if b[hi] - b[lo] < 1.0 {
                let mid = (b[lo] + b[hi]) / 2.0;
                b[lo] = mid - 0.5;
                b[hi] = mid + 0.5;
            }
        }
        let whole = area(&b);
        let under: f32 = self
            .0
            .iter()
            .filter_map(|m| smallest(m, &b))
            .map(|o| area(&o))
            .fold(0.0, f32::max);
        whole > 0.0 && under >= 0.25 * whole
    }

    /// All of `b` is under one mark.
    fn hide(&self, b: &Rect) -> bool {
        self.0
            .iter()
            .any(|m| m[0] <= b[0] && m[1] <= b[1] && m[2] >= b[2] && m[3] >= b[3])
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
    fn last_letter(&self) -> Option<Letter> {
        let last = self.glyphs.iter().rev().find(|g| !g.loose)?;
        Some(Letter::of(last, self.inside.last().copied()))
    }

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
}

/// What a show operator came to.
enum Placing {
    Nothing,
    /// Taken out whole, as it could not be read.
    Gone,
    Shown(Box<Shown>),
}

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
fn goes(g: &Placed, inside: Option<usize>, beside: [Option<&Letter>; 2]) -> bool {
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
    let taken = near.iter().any(|(l, d)| *d <= least + 0.05 && l.cut);
    taken || (least > 0.05 && g.cut)
}

/// The graphics state a `q` saves: the transform and the text state.
#[derive(Clone)]
struct Gs {
    ctm: Matrix,
    font: Option<Rc<Font>>,
    size: f32,
    char_spacing: f32,
    word_spacing: f32,
    scale: f32,
    leading: f32,
    rise: f32,
    render: i32,
    line: f32,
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
}

/// An open marked-content sequence.
struct Mc {
    /// The `BDC` that opened it (none for `BMC`) and its tag.
    open: Option<(Range<usize>, Vec<u8>)>,
    mcid: Option<i64>,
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

pub(super) struct Walker<'a> {
    pub pdf: &'a mut PdfDocument,
    marks: Marks,
    fonts: HashMap<ObjectId, Rc<Font>>,
    pub counts: Counts,
    forms_left: usize,
    walking: Vec<ObjectId>,
    /// What is round the stream being walked.
    around: Around,
    looks_left: usize,
    /// The objects something else is drawn in place of.
    pub replaced: BTreeSet<ObjectId>,
}

impl<'a> Walker<'a> {
    /// The walk of a page of which `seen` is shown.
    pub fn new(pdf: &'a mut PdfDocument, marks: &[Rect], seen: Rect) -> Self {
        Self {
            pdf,
            marks: Marks(marks.into()),
            around: Around {
                clip: Some(Clip::rect(None, seen)),
                veiled: false,
            },
            looks_left: MAX_LOOKS,
            replaced: BTreeSet::new(),
            fonts: HashMap::new(),
            counts: Counts::default(),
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
            font: None,
            size: 0.0,
            char_spacing: 0.0,
            word_spacing: 0.0,
            scale: 1.0,
            leading: 0.0,
            rise: 0.0,
            render: 0,
            line: 1.0,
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
        // Show operators whose dots wait for the letter after them, and the
        // last letter drawn before them.
        let mut waiting: Vec<Shown> = Vec::new();
        let mut before: Option<Letter> = None;
        // The path being built: its operators' ranges, its box, and whether
        // a clip was asked for before it is painted.
        let mut path: Vec<Range<usize>> = Vec::new();
        let mut path_box: Option<Rect> = None;
        let mut outline = Outline::default();
        let mut clip = false;
        let mut count = 0usize;
        let patterns = self.group(resources, PATTERN);
        let mut tilings: BTreeMap<Vec<u8>, Option<Tiling>> = BTreeMap::new();
        let xobjects = self.group(resources, b"XObject");
        let mut taken: BTreeSet<Vec<u8>> = xobjects.iter().map(|(k, _)| k.clone()).collect();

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
                    if let Some(veiled) = op.name(0).and_then(|n| self.veils(resources, n)) {
                        gs.around.veiled = veiled;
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
                        gs.font = Some(self.font(resources, font));
                    }
                    gs.size = op.number(1).filter(|s| s.is_finite()).unwrap_or(gs.size);
                }
                b"Tc" => gs.char_spacing = op.number(0).unwrap_or(gs.char_spacing),
                b"Tw" => gs.word_spacing = op.number(0).unwrap_or(gs.word_spacing),
                b"Tz" => gs.scale = op.number(0).map(|z| z / 100.0).unwrap_or(gs.scale),
                b"TL" => gs.leading = op.number(0).unwrap_or(gs.leading),
                b"Ts" => gs.rise = op.number(0).unwrap_or(gs.rise),
                b"Tr" => {
                    gs.render = op.number(0).map_or(gs.render, |n| n as i32);
                    // The letters shown from here on are a clip.
                    gs.around.veiled |= gs.render >= 4;
                }
                b"Td" | b"TD" => {
                    if let (Some(x), Some(y)) = (op.number(0), op.number(1)) {
                        if name == b"TD" {
                            gs.leading = -y;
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
                    tlm = translate(0.0, -gs.leading).then(tlm);
                    tm = tlm;
                }
                b"Tj" | b"TJ" | b"'" | b"\"" => {
                    match self.show(&op, content, &mut gs, &mut tm, &mut tlm, &mut edits)? {
                        Placing::Nothing => {}
                        Placing::Gone => open.iter().for_each(|k| mc[*k].cut = true),
                        Placing::Shown(mut shown) => {
                            if gs.render != 3 && (gs.fill.is_some() || gs.stroke.is_some()) {
                                let area = shown.area();
                                for used in [&gs.fill, &gs.stroke].into_iter().flatten() {
                                    self.painted(&mut tilings, used, &area, None, &gs.around);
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
                        cut: false,
                    });
                }
                b"BDC" => {
                    let tag = op
                        .name(0)
                        .map(<[u8]>::to_vec)
                        .unwrap_or_else(|| b"Span".to_vec());
                    let mcid = self.mcid(&op, content, resources);
                    open.push(mc.len());
                    mc.push(Mc {
                        open: Some((op.range.clone(), tag)),
                        mcid,
                        cut: false,
                    });
                }
                b"EMC" => {
                    open.pop();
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
                    outline.add(name, &numbers, gs.ctm);
                    path.push(op.range.clone());
                }
                b"W" | b"W*" => clip = true,
                b"S" | b"s" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                    let fills = !matches!(name, b"n" | b"S" | b"s");
                    let lines = !matches!(name, b"n" | b"f" | b"F" | b"f*");
                    let fill = gs.fill.as_ref().filter(|_| fills);
                    let stroke = gs.stroke.as_ref().filter(|_| lines);
                    // A picture painted as a colour is blanked, like any
                    // other, not taken out for a mark over a part of it.
                    let goes = |b: &Rect| match (fill, stroke) {
                        (None, None) => self.marks.cover_path(b),
                        _ => self.marks.hide(b),
                    };
                    if name != b"n" && !clip && path_box.is_some_and(|b| goes(&b)) {
                        for used in [fill, stroke].into_iter().flatten() {
                            if let Some(Some(t)) = tilings.get_mut(used.as_ref()) {
                                t.taken_out = true;
                            }
                        }
                        for range in path.drain(..) {
                            edits.push((range, Vec::new()));
                        }
                        edits.push((op.range.clone(), Vec::new()));
                        self.counts.paths += 1;
                    } else if let Some(b) = path_box {
                        if let Some(used) = fill {
                            self.painted(&mut tilings, used, &b, Some(&outline), &gs.around);
                        }
                        if let Some(used) = stroke {
                            let out = gs.line.abs() * gs.ctm.scale();
                            let b = [b[0] - out, b[1] - out, b[2] + out, b[3] + out];
                            self.painted(&mut tilings, used, &b, None, &gs.around);
                        }
                    }
                    let outline = std::mem::take(&mut outline);
                    if clip {
                        let within = path_box.unwrap_or_default();
                        gs.around.clip = Some(Clip::inside(gs.around.clip.take(), outline, within));
                    }
                    path.clear();
                    path_box = None;
                    clip = false;
                }
                b"Do" => {
                    if let Some(x) = op.name(0) {
                        if gs.fill.is_some() || gs.stroke.is_some() {
                            // A shape given as a picture of one bit, or a form
                            // that takes its colours from here.
                            if let Some(area) = self.takes_colours(x, &xobjects, gs.ctm) {
                                for used in [&gs.fill, &gs.stroke].into_iter().flatten() {
                                    self.painted(&mut tilings, used, &area, None, &gs.around);
                                }
                            }
                        }
                        let outside = std::mem::replace(&mut self.around, gs.around.clone());
                        let drawn = self.draw(x, &xobjects, resources, gs.ctm, depth);
                        self.around = outside;
                        if let Some(drawn) = drawn? {
                            dropped.insert((XOBJECT, x.to_vec()));
                            match drawn {
                                Drawn::Gone => edits.push((op.range.clone(), Vec::new())),
                                Drawn::Copy(id) => {
                                    let fresh = fresh_name(&mut taken);
                                    edits.push((
                                        op.range.clone(),
                                        format!("{} Do", name_text(&fresh)).into_bytes(),
                                    ));
                                    names.push((XOBJECT, fresh, id));
                                }
                            }
                        }
                    }
                }
                b"BI" => {
                    let quad = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
                        .map(|(x, y)| gs.ctm.apply(x, y));
                    if let Some(used) = &gs.fill {
                        self.painted(&mut tilings, used, &bounds(&quad), None, &gs.around);
                    }
                    if self.marks.touch(&bounds(&quad)) {
                        let bytes = &content[op.range.clone()];
                        match pixels::paint_inline(
                            &self.pdf.doc,
                            resources,
                            bytes,
                            &op,
                            op.range.start,
                            gs.ctm,
                            &self.marks.0,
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
                _ => {}
            }
        }
        for mut w in waiting {
            let last = w.last_letter().or(before);
            if self.settle(&mut w, before.as_ref(), None, &mut edits) {
                w.inside.iter().for_each(|k| mc[*k].cut = true);
            }
            before = last;
        }
        // One left open at the end of the stream is closed by no EMC here,
        // but its properties are as telling.
        for met in mc {
            close(met, &mut edits, &mut mcids);
        }
        let mut taken: BTreeSet<Vec<u8>> = patterns.iter().map(|(k, _)| k.clone()).collect();
        for (name, tiling) in tilings {
            let Some(tiling) = tiling else { continue };
            let copy = match tiling.places() {
                Some(places) => self.cell(&tiling, places, resources, depth)?,
                None => None,
            };
            let with = if let Some(id) = copy {
                let fresh = fresh_name(&mut taken);
                let with = name_text(&fresh);
                names.push((PATTERN, fresh, id));
                edits.extend(
                    tiling
                        .chosen
                        .iter()
                        .map(|(_, at)| (at.clone(), with.clone().into_bytes())),
                );
                true
            } else if tiling.taken_out && !tiling.painted {
                edits.extend(tiling.chosen.iter().map(|(op, _)| (op.clone(), Vec::new())));
                true
            } else {
                false
            };
            if with {
                self.replaced.extend(tiling.id);
                dropped.insert((PATTERN, name));
            }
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
        around: &Around,
    ) {
        if let Some(Some(tiling)) = tilings.get_mut(used) {
            tiling.paint(
                area,
                outline.filter(|_| !around.veiled),
                around.clip.as_ref(),
                &self.marks,
                &mut self.looks_left,
            );
        }
    }

    /// Whether the graphics state `name` leaves what is seen to a soft mask,
    /// or paints so thinly that nothing is; `None` when it does not say.
    fn veils(&self, resources: &Dictionary, name: &[u8]) -> Option<bool> {
        let held = self.group(resources, b"ExtGState");
        let Object::Dictionary(state) = self.resolve(held.get(name).ok()?) else {
            return None;
        };
        let thin = state
            .get(b"ca")
            .ok()
            .and_then(|v| num(&self.resolve(v)))
            .map(|v| v < 0.05);
        let masked = state
            .get(b"SMask")
            .ok()
            .map(|m| !matches!(self.resolve(m), Object::Name(_)));
        match (thin, masked) {
            (None, None) => None,
            (a, b) => Some(a.unwrap_or(false) || b.unwrap_or(false)),
        }
    }

    /// Where the XObject `name` paints with the colours in force, if it may.
    fn takes_colours(&self, name: &[u8], xobjects: &Dictionary, ctm: Matrix) -> Option<Rect> {
        let Object::Stream(s) = self.resolve(xobjects.get(name).ok()?) else {
            return None;
        };
        if matches!(
            s.dict.get(b"Subtype").and_then(Object::as_name),
            Ok(b"Form")
        ) {
            return Some([-1e6, -1e6, 1e6, 1e6]);
        }
        let stencil = s.dict.get(b"ImageMask").map(|m| self.resolve(m));
        matches!(stencil, Ok(Object::Boolean(true))).then(|| {
            bounds(&[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)].map(|(x, y)| ctm.apply(x, y)))
        })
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
        let cycle = tiling.id.is_some_and(|id| self.walking.contains(&id));
        let bytes = tiling
            .stream
            .decompressed_content_with_limit(MAX_FORM_BYTES);
        let (Places::At(places), Ok(bytes), false) = (
            places,
            bytes,
            cycle || depth >= MAX_DEPTH || self.forms_left == 0,
        ) else {
            // Not to be read, or not to be told what is clear: an empty cell.
            self.counts.images_removed += 1;
            let nothing = Outcome {
                content: Some(Vec::new()),
                names: Vec::new(),
                dropped: BTreeSet::new(),
                mcids: BTreeSet::new(),
                depth: 0,
            };
            self.replaced_with_all_in(&tiling.stream);
            let mut stream = tiling.stream.clone();
            stream.dict.set("Resources", Dictionary::new());
            return Ok(Some(self.redrawn(
                &stream,
                Vec::new(),
                Dictionary::new(),
                nothing,
            )));
        };
        self.forms_left -= 1;
        let own = self.own_resources_of(&tiling.stream, resources);
        self.walking.extend(tiling.id);
        // The marks as they lie over the first cell. What is seen of a cell
        // in a cell is not known.
        let marks = std::mem::replace(&mut self.marks, Marks(places));
        let veiled = Around {
            clip: None,
            veiled: true,
        };
        let outside = std::mem::replace(&mut self.around, veiled);
        let outcome = self.walk(&bytes, &own, tiling.matrix, depth + 1);
        self.around = outside;
        self.marks = marks;
        if tiling.id.is_some() {
            self.walking.pop();
        }
        let outcome = outcome?;
        if outcome.content.is_none() && outcome.names.is_empty() {
            return Ok(None);
        }
        Ok(Some(self.redrawn(&tiling.stream, bytes, own, outcome)))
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
                gs.word_spacing = aw;
                gs.char_spacing = ac;
                prefix = format!("{} Tw {} Tc T* ", number_text(aw), number_text(ac));
                operation.operands.get(2).cloned().into_iter().collect()
            }
            _ => operation.operands.first().cloned().into_iter().collect(),
        };
        if name == b"'" || name == b"\"" {
            *tlm = translate(0.0, -gs.leading).then(*tlm);
            *tm = *tlm;
            if name == b"'" {
                prefix = "T* ".into();
            }
        }
        let font = gs.font.clone().unwrap_or_else(|| Rc::new(Font::unknown()));
        let size = gs.size;
        let along = |adv: f32| -> Matrix {
            if font.vertical {
                translate(0.0, adv)
            } else {
                translate(adv * gs.scale, 0.0)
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
                        let spacing =
                            gs.char_spacing + if code.space { gs.word_spacing } else { 0.0 };
                        let (quad, adv) = if font.vertical {
                            let trm = Matrix([size, 0.0, 0.0, size, 0.0, gs.rise])
                                .then(*tm)
                                .then(gs.ctm);
                            let q = [(-0.5, -1.1), (0.5, -1.1), (0.5, 0.0), (-0.5, 0.0)]
                                .map(|(x, y)| trm.apply(x, y));
                            (q, -code.advance * size + spacing)
                        } else {
                            let trm = Matrix([size * gs.scale, 0.0, 0.0, size, 0.0, gs.rise])
                                .then(*tm)
                                .then(gs.ctm);
                            let w = code.advance;
                            let q = [
                                (0.0, font.descent),
                                (w, font.descent),
                                (w, font.ascent),
                                (0.0, font.ascent),
                            ]
                            .map(|(x, y)| trm.apply(x, y));
                            (q, code.advance * size + spacing)
                        };
                        if self.marks.touch(&bounds(&quad)) {
                            touched = true;
                        }
                        let frame = Matrix([size * gs.scale, 0.0, 0.0, size, 0.0, gs.rise])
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
            shown.glyphs[i].cut = goes(g, own, owner);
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
        let size = gs.size.abs().max(1.0);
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
        let subtype = stream
            .dict
            .get(b"Subtype")
            .and_then(Object::as_name)
            .unwrap_or(b"");
        match subtype {
            b"Image" => {
                let id = held.as_reference().ok();
                let quad =
                    [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)].map(|(x, y)| ctm.apply(x, y));
                if !self.marks.touch(&bounds(&quad)) {
                    return Ok(None);
                }
                self.replaced.extend(id);
                match pixels::paint_image(&self.pdf.doc, &stream, ctm, &self.marks.0) {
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
            b"Form" => self.form(id, stream, resources, ctm, depth),
            _ => Ok(None),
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
        let matrix = stream
            .dict
            .get(b"Matrix")
            .ok()
            .map(|m| self.resolve(m))
            .and_then(|m| {
                let v: Vec<f32> = m.as_array().ok()?.iter().filter_map(num).collect();
                (v.len() == 6).then(|| Matrix([v[0], v[1], v[2], v[3], v[4], v[5]]))
            })
            .unwrap_or(Matrix::IDENTITY);
        let form_ctm = matrix.then(ctm);
        // A form draws nothing outside its box: one clear of every mark
        // has nothing under one.
        let bbox: Option<Vec<f32>> = stream
            .dict
            .get(b"BBox")
            .ok()
            .map(|b| self.resolve(b))
            .and_then(|b| {
                b.as_array()
                    .ok()
                    .map(|a| a.iter().filter_map(num).collect())
            });
        if let Some(b) = bbox.filter(|b| b.len() == 4) {
            let quad = [(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])]
                .map(|(x, y)| form_ctm.apply(x, y));
            if !self.marks.touch(&bounds(&quad)) {
                return Ok(None);
            }
            let mut outline = Outline::default();
            outline.add(b"re", &[b[0], b[1], b[2] - b[0], b[3] - b[1]], form_ctm);
            self.around.clip = Some(Clip::inside(
                self.around.clip.take(),
                outline,
                bounds(&quad),
            ));
        }
        let cycle = id.is_some_and(|id| self.walking.contains(&id));
        if cycle || depth >= MAX_DEPTH || self.forms_left == 0 {
            // Over a mark and beyond what can be walked: not drawn.
            self.counts.images_removed += 1;
            self.replaced.extend(id);
            self.replaced_with_all_in(&stream);
            return Ok(Some(Drawn::Gone));
        }
        self.forms_left -= 1;
        let form_resources = self.own_resources_of(&stream, resources);
        let Ok(bytes) = stream.decompressed_content_with_limit(MAX_FORM_BYTES) else {
            self.counts.images_removed += 1;
            self.replaced.extend(id);
            self.replaced_with_all_in(&stream);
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
        if outcome.content.is_none() && outcome.names.is_empty() {
            return Ok(None);
        }
        self.replaced.extend(id);
        Ok(Some(Drawn::Copy(self.redrawn(
            &stream,
            bytes,
            form_resources,
            outcome,
        ))))
    }

    /// A form or a pattern is drawn no more, unread: nor is what it drew,
    /// unless something else does, and no list may keep that in the file.
    fn replaced_with_all_in(&mut self, stream: &Stream) {
        let mut next = vec![stream.dict.clone()];
        while let Some(dict) = next.pop() {
            let Ok(Object::Dictionary(resources)) = dict.get(b"Resources").map(|r| self.resolve(r))
            else {
                continue;
            };
            for kind in [XOBJECT, PATTERN] {
                for (_, held) in self.group(&resources, kind).iter() {
                    let Ok(id) = held.as_reference() else {
                        continue;
                    };
                    // Each is looked into once, however they name one another.
                    if self.replaced.insert(id) {
                        if let Ok(Object::Stream(s)) = self.pdf.doc.get_object(id) {
                            next.push(s.dict.clone());
                        }
                    }
                }
            }
        }
    }

    /// The resources a form or a pattern names its own, or those round it.
    fn own_resources_of(&self, stream: &Stream, round: &Dictionary) -> Dictionary {
        stream
            .dict
            .get(b"Resources")
            .ok()
            .map(|r| self.resolve(r))
            .and_then(|r| r.as_dict().ok().cloned())
            .unwrap_or_else(|| round.clone())
    }

    /// A copy of a form or a pattern as its walk left it.
    fn redrawn(
        &mut self,
        stream: &Stream,
        bytes: Vec<u8>,
        mut resources: Dictionary,
        outcome: Outcome,
    ) -> ObjectId {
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
        let still = drawn_names(&content);
        let mut changed = false;
        for kind in [XOBJECT, PATTERN] {
            let mut group = self.group(&resources, kind);
            let before = group.len();
            for (_, n) in outcome.dropped.iter().filter(|(k, _)| *k == kind) {
                if !still.contains(&(kind, n.clone())) {
                    group.remove(n);
                }
            }
            let mut touched = group.len() != before;
            for (_, n, id) in outcome.names.iter().filter(|(k, _, _)| *k == kind) {
                group.set(n.clone(), Object::Reference(*id));
                touched = true;
            }
            if touched {
                resources.set(kind, Object::Dictionary(group));
                changed = true;
            }
        }
        if changed {
            dict.set("Resources", Object::Dictionary(resources));
        }
        let mut copy = Stream::new(dict, content);
        let _ = copy.compress();
        self.pdf.doc.add_object(copy)
    }
}

/// What a content stream draws by name, each with its group: what `Do`
/// names, and the patterns it chooses.
pub(super) fn drawn_names(content: &[u8]) -> BTreeSet<(Group, Vec<u8>)> {
    ops(content)
        .filter_map(|op| {
            let group = match op.operator.as_slice() {
                b"Do" => XOBJECT,
                b"scn" | b"SCN" => PATTERN,
                _ => return None,
            };
            match op.operands.last()? {
                (Operand::Name(n), _) => Some((group, n.clone())),
                _ => None,
            }
        })
        .collect()
}

/// What a `Do` becomes.
enum Drawn {
    /// Not drawn at all.
    Gone,
    /// Drawn from this copy instead.
    Copy(ObjectId),
}

/// A name for a new XObject or pattern that the resources do not use yet.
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
