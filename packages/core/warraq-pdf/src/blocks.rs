//! Text of a page as blocks a person can hold: words added to it, or taken
//! up from it to be moved, scaled, set again or let go.
//!
//! A block is one stretch of the page's own content, outside every clip:
//!
//! ```text
//! /WarraqText <</Id 3/Box[100 340]/L 14.4/A/Start/Dir/LTR/Br[0 1]>> BDC
//! q 1 0 0 1 60 -20 cm … Q
//! EMC
//! ```
//!
//! To move it is to change its `cm`, and to let it go is to take the stretch
//! out. Its properties keep what a later edit needs and the drawing cannot
//! say: how wide the text was wrapped, the space between its lines, how they
//! were set, and which of them the person ended. Being one marked sequence, it is still one block when the
//! file is opened again, and its words are never read as part of the page's
//! line they happen to stand beside.
//!
//! The page's own paragraph is taken up when it is first moved. Moving it
//! where it stands would not do: Word draws each table cell, and Chrome each
//! box, behind a clip of its own, and a form clips to its box, so words
//! moved in place would vanish at the clip's edge. Its show operators are
//! emptied where they are and written again in a block, with the same
//! operands, the same font and the same state round them (`lift`): the same
//! glyphs, in the same places, before the block's `cm` moves them. The lines
//! under its words and through them are taken up with it (`word_lines`).
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap};

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Object, ObjectId};
use warraq_text::{
    layout_paragraph, typed_lines, Alignment, Direction, LayoutBox, LayoutStyle, Shaper,
};

use crate::fonts::{embed_subset_font, FontSubset};
use crate::frame::Frame;
use crate::ops::{mark_page_objects, subset_name};
use crate::ownfont::OwnFont;
use crate::page_text::{resolve, At, Block, Edits, Ink, PageText, Run};
use crate::pagework::name;
use crate::show::{show_line, ShownLine};
use crate::text_walk::Matrix;
use crate::word_lines::{Drawing, NewLine, WordLines};
use crate::{Error, PdfDocument, Result};

/// The tag of a block's marked-content sequence.
pub(crate) const TAG: &[u8] = b"WarraqText";
/// No page is this wide, and no line this far from the next, in points: a
/// block's properties are read from the file, and numbers past these are not
/// ones it was written with.
const MAX_EDGE: f32 = 1.0e5;
const MAX_LEADING: f32 = 1.0e4;
/// Lines whose breaks are kept, and breaks after one line: past these a page
/// is long full.
const MAX_LINES: usize = 10_000;
const MAX_BREAKS: i64 = 1_000;
/// How thick the outline of synthetic bold is, as a share of the font size.
const SYNTHETIC_BOLD_STROKE: f32 = 0.035;
/// What one paragraph takes at most when it is written again, in bytes, and
/// the graphics states made for it: more than any page's own content. Letters
/// each drawn under a transform of its own, with dozens of states in effect
/// round every one, came to gigabytes.
const MAX_LIFTED: usize = 8 << 20;
const MAX_STATES: usize = 256;
/// What begins the name of a resource brought to the page from a form.
const BROUGHT: &str = "ZT";

/// x, top, width and height of a box on the page as shown.
pub type Area = (f32, f32, f32, f32);

/// How a block's text is set, as its properties keep it: what the drawing
/// cannot say. The edges are in the block's own space (see `BlockInfo`).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Layout {
    /// The left and right edges the text is wrapped between; none for a line
    /// that runs on into whatever room there is.
    pub edges: Option<(f32, f32)>,
    /// From one baseline to the next.
    pub leading: Option<f32>,
    pub alignment: Option<Alignment>,
    pub direction: Option<Direction>,
    /// How many breaks the text has of its own after each line but the last:
    /// none where a line only ran out of room, two where a blank one follows.
    /// Empty when that is not known, or there is none.
    pub breaks: Vec<u32>,
}

impl Layout {
    /// From a block's properties, taking only what makes sense.
    pub(crate) fn read(properties: &Dictionary) -> Layout {
        let edges = properties
            .get(b"Box")
            .and_then(Object::as_array)
            .ok()
            .filter(|b| b.len() == 2)
            .and_then(|b| Some((b[0].as_float().ok()?, b[1].as_float().ok()?)))
            .filter(|(a, b)| a.abs() <= MAX_EDGE && b.abs() <= MAX_EDGE && b > a);
        let leading = properties
            .get(b"L")
            .and_then(Object::as_float)
            .ok()
            .filter(|l| *l > 0.0 && *l <= MAX_LEADING);
        let alignment = match properties.get(b"A").and_then(Object::as_name) {
            Ok(b"Start") => Some(Alignment::Start),
            Ok(b"End") => Some(Alignment::End),
            Ok(b"Center") => Some(Alignment::Center),
            Ok(b"Justify") => Some(Alignment::Justify),
            _ => None,
        };
        let direction = match properties.get(b"Dir").and_then(Object::as_name) {
            Ok(b"RTL") => Some(Direction::Rtl),
            Ok(b"LTR") => Some(Direction::Ltr),
            _ => None,
        };
        let breaks = properties
            .get(b"Br")
            .and_then(Object::as_array)
            .ok()
            .filter(|b| b.len() <= MAX_LINES)
            .and_then(|b| {
                b.iter()
                    .map(|n| n.as_i64().ok().filter(|n| (0..=MAX_BREAKS).contains(n)))
                    .map(|n| n.map(|n| n as u32))
                    .collect()
            })
            .unwrap_or_default();
        Layout {
            edges,
            leading,
            alignment,
            direction,
            breaks,
        }
    }

    fn written(&self) -> String {
        let mut out = String::new();
        if let Some((a, b)) = self.edges {
            out.push_str(&format!("/Box[{} {}]", exact(a), exact(b)));
        }
        if let Some(l) = self.leading {
            out.push_str(&format!("/L {}", exact(l)));
        }
        if let Some(a) = self.alignment {
            out.push_str(match a {
                Alignment::Start => "/A/Start",
                Alignment::End => "/A/End",
                Alignment::Center => "/A/Center",
                Alignment::Justify => "/A/Justify",
            });
        }
        if let Some(d) = self.direction {
            out.push_str(match d {
                Direction::Rtl => "/Dir/RTL",
                Direction::Ltr => "/Dir/LTR",
            });
        }
        if self.breaks.iter().any(|n| *n > 0) {
            let breaks: Vec<String> = self.breaks.iter().map(u32::to_string).collect();
            out.push_str(&format!("/Br[{}]", breaks.join(" ")));
        }
        out
    }
}

/// The breaks between lines, each told by its row and whether the text ends
/// it there (`Layout::breaks`).
fn breaks_between(lines: impl Iterator<Item = (usize, bool)>) -> Vec<u32> {
    let lines: Vec<(usize, bool)> = lines.collect();
    lines
        .windows(2)
        .map(|pair| match pair[0] {
            (row, true) => pair[1].0.saturating_sub(row).min(MAX_BREAKS as usize) as u32,
            _ => 0,
        })
        .collect()
}

/// A block of a page: its number, how it is set, and the matrix from its
/// own space — text upright, y up — to the page as shown.
#[derive(Debug, Clone, PartialEq)]
pub struct BlockInfo {
    pub id: u32,
    pub layout: Layout,
    pub to_shown: Matrix,
}

/// A box of the page as shown to paint over, and in what: red, green and
/// blue from 0 to 1. For words that are part of a picture under their own
/// text (a ministry's certificates draw the whole page as an image, then the
/// same words as text on top): taken off, the text leaves the picture's
/// words, so they are covered in the picture's own colour round them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cover {
    pub area: Area,
    pub rgb: [f32; 3],
}

impl Cover {
    fn painted(&self, frame: &Frame) -> Result<Vec<u8>> {
        let (x, top, w, h) = self.area;
        if ![x, top, w, h].iter().all(|v| v.is_finite()) || w <= 0.0 || h <= 0.0 {
            return Err(Error::Edit("the area to cover is empty".into()));
        }
        let [left, bottom, right, above] = frame.user_rect([x, top, x + w, top + h]);
        let numbers = |v: &[f32]| v.iter().map(|v| exact(*v)).collect::<Vec<_>>().join(" ");
        Ok(format!(
            "q\n{} rg\n{} re\nf\nQ\n",
            numbers(&self.rgb.map(|v| v.clamp(0.0, 1.0))),
            numbers(&[left, bottom, right - left, above - bottom]),
        )
        .into_bytes())
    }
}

/// The text an edit is about: a block, or some of the page's own.
#[derive(Debug, Clone, PartialEq)]
pub enum Held {
    Block(u32),
    /// The runs that start these lines of text, by their number on the page
    /// (`PdfDocument::text_runs`), with those that carry them on.
    Runs(Vec<usize>),
    /// What starts in this box of the page as shown.
    Box(Area),
}

/// An operator that shows text, for telling whose words it draws.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextRun {
    /// The run that starts its line: itself, when an operator places it.
    pub lead: usize,
    /// Where it starts on the page as shown, when an operator places it.
    pub at: Option<(f32, f32)>,
    /// The block it belongs to.
    pub block: Option<u32>,
}

/// What new words are drawn in.
pub enum Face<'a> {
    /// The font the text is set in already, by that font's own codes.
    Own(Box<OwnFont>),
    /// A font file: shaped, and embedded as a subset. `bold` draws the
    /// letters heavier than the face is.
    Given {
        font: &'a [u8],
        shaper: Box<Shaper<'a>>,
        bold: bool,
    },
}

impl<'a> Face<'a> {
    pub fn given(font: &'a [u8], bold: bool) -> Result<Face<'a>> {
        let shaper = Shaper::new(font).map_err(|e| Error::Font(e.to_string()))?;
        Ok(Face::Given {
            font,
            shaper: Box::new(shaper),
            bold,
        })
    }

    /// How wide `text` is on one line, for a size of 1: the widest of its
    /// lines when it has breaks of its own.
    pub fn width(&self, text: &str) -> f32 {
        match self {
            Face::Own(own) => own.width(text),
            Face::Given { shaper, .. } => typed_lines(text)
                .into_iter()
                .map(|line| {
                    let glyphs = shaper.shape_line(line);
                    glyphs.iter().map(|g| g.x_advance).sum::<f32>() / 1000.0
                })
                .fold(0.0, f32::max),
        }
    }

    /// How many lines `text` takes, wrapped at `width` for a size of 1, its
    /// blank ones among them.
    pub fn lines(&self, text: &str, width: f32) -> usize {
        match self {
            Face::Own(own) => own.lines(text, width).last().map_or(0, |l| l.row + 1),
            Face::Given { shaper, .. } => layout_paragraph(
                shaper,
                text,
                &LayoutBox {
                    left: 0.0,
                    right: width * 1000.0,
                    first_baseline: 0.0,
                },
                &LayoutStyle {
                    font_size: 1000.0,
                    leading: -1000.0,
                    direction: Direction::Ltr,
                    alignment: Alignment::Start,
                },
            )
            .last()
            .map_or(0, |l| l.row + 1),
        }
    }
}

/// New words, and how they are set. Places are in the frame the text is
/// upright in: points, y down, `upright` taking it to the page as shown.
pub struct NewText<'a> {
    pub text: &'a str,
    pub face: &'a Face<'a>,
    pub size: f32,
    pub leading: f32,
    /// The left and right edges the words are wrapped and set between.
    pub edges: (f32, f32),
    pub first_baseline: f32,
    pub alignment: Alignment,
    pub direction: Direction,
    /// Whether the edges are the block's from now on. A line that ran on into
    /// the room beside it is measured again the next time.
    pub keep_edges: bool,
    /// Red, green and blue from 0 to 1; without it the words are painted as
    /// the ones they replace, or black.
    pub color: Option<[f32; 3]>,
    pub upright: Matrix,
    /// How far across and down the page as shown they are moved, from where
    /// everything above says they are.
    pub by: (f32, f32),
}

/// A number written so that it reads back as the same one, never with an
/// exponent, which content streams do not have.
pub(crate) fn exact(v: f32) -> String {
    if !v.is_finite() || v.abs() < 1.0e-9 {
        return "0".into();
    }
    format!("{v}")
}

fn matrix_text(m: Matrix) -> String {
    m.0.iter().map(|v| exact(*v)).collect::<Vec<_>>().join(" ")
}

fn finite(m: Matrix) -> bool {
    m.0.iter().all(|v| v.is_finite() && v.abs() < 1.0e7)
}

const MIRROR: Matrix = Matrix([1.0, 0.0, 0.0, -1.0, 0.0, 0.0]);

/// How a block's own space sits on the page: its scale and the turn that
/// takes text set upright to the page as shown. `None` when it is skewed or
/// mirrored, which nothing of ours writes.
pub fn turn_and_scale(to_shown: Matrix) -> Option<(Matrix, f32)> {
    let m = MIRROR.then(to_shown).0;
    let scale = (m[0] * m[0] + m[1] * m[1]).sqrt();
    if !(scale.is_finite() && scale > 1.0e-4 && scale < 1.0e4) {
        return None;
    }
    let r = [m[0] / scale, m[1] / scale, m[2] / scale, m[3] / scale];
    let near = |a: f32, b: f32| (a - b).abs() < 2.0e-3;
    if !(near(r[0], r[3]) && near(r[1], -r[2])) {
        return None;
    }
    if near(r[0], 1.0) && near(r[1], 0.0) {
        return Some((Matrix::IDENTITY, scale));
    }
    Some((Matrix([r[0], r[1], -r[1], r[0], 0.0, 0.0]), scale))
}

/// The matrix of a new block's own space, for text upright in the frame
/// `upright` takes to the page as shown. On a page neither turned nor
/// cropped the block's space is the page's user space itself.
fn new_space(frame: &Frame, upright: Matrix) -> Matrix {
    let (_, height) = frame.shown_size();
    Matrix([1.0, 0.0, 0.0, -1.0, 0.0, height])
        .then(upright)
        .then(frame.display_to_user())
}

/// The page's content as it must be before a block is written after it:
/// everything it opens closed, and nothing it changed still in effect.
///
/// Many a page never closes the `q` it opens with, its transform and its
/// clip with it, and text written after it was scaled, or never seen; many
/// more leave a font, a colour or a transform behind at the top. Closing the
/// first and putting a `q … Q` round the second leaves what follows with the
/// state a page starts with, and nothing of the page itself changes.
pub(crate) fn settled(content: Vec<u8>) -> Vec<u8> {
    let (mut saves, mut marks, mut in_text, mut changed) = (0usize, 0usize, false, false);
    // A `Q` with nothing to restore does nothing — until there is a `q` of
    // ours round it.
    let mut stray = vec![];
    for op in crate::lex::ops(&content) {
        match op.operator.as_slice() {
            b"q" => saves += 1,
            b"Q" if saves == 0 => stray.push(op.range),
            b"Q" => saves -= 1,
            b"BMC" | b"BDC" => marks += 1,
            b"EMC" => marks = marks.saturating_sub(1),
            b"BT" => in_text = true,
            b"ET" => in_text = false,
            b"cm" | b"w" | b"J" | b"j" | b"M" | b"d" | b"ri" | b"i" | b"gs" | b"g" | b"rg"
            | b"k" | b"cs" | b"sc" | b"scn" | b"G" | b"RG" | b"K" | b"CS" | b"SC" | b"SCN"
            | b"Tc" | b"Tw" | b"Tz" | b"TL" | b"Tf" | b"Tr" | b"Ts" | b"TD" | b"\"" | b"W"
            | b"W*"
                if saves == 0 =>
            {
                changed = true
            }
            _ => {}
        }
    }
    if !changed && saves == 0 && marks == 0 && !in_text {
        return content;
    }
    let mut out = Vec::with_capacity(content.len() + 64);
    if changed {
        out.extend_from_slice(b"q\n");
        saves += 1;
        let from = out.len();
        out.extend_from_slice(&content);
        for range in stray {
            out[from + range.start..from + range.end].fill(b' ');
        }
    } else {
        out = content;
    }
    out.push(b'\n');
    for _ in 0..marks {
        out.extend_from_slice(b"EMC\n");
    }
    if in_text {
        out.extend_from_slice(b"ET\n");
    }
    for _ in 0..saves {
        out.extend_from_slice(b"Q\n");
    }
    out
}

fn written(id: u32, layout: &Layout, matrix: Matrix, inside: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "{} <</Id {id}{}>> BDC\nq\n{} cm\n",
        name(TAG),
        layout.written(),
        matrix_text(matrix)
    )
    .into_bytes();
    out.extend_from_slice(inside);
    out.extend_from_slice(b"\nQ\nEMC");
    out
}

fn encoded(operations: Vec<Operation>) -> Result<Vec<u8>> {
    Content { operations }
        .encode()
        .map_err(|e| Error::Edit(e.to_string()))
}

fn too_long() -> Error {
    Error::Edit("the text is too much to take up at once".into())
}

fn no_block(id: u32) -> Error {
    Error::Edit(format!("there is no block of text {id} on the page"))
}

/// How strongly something is painted, and how it mixes with what it is
/// painted on; `None` where it simply covers it.
#[derive(Debug, Clone, PartialEq)]
struct Strength {
    fill: f32,
    stroke: f32,
    blend: Option<Object>,
}

/// A form's resource: its category, the stream that names it, and its name.
type Named = (&'static [u8], usize, Vec<u8>);

/// Text taken up from where it stands: written again as it was drawn, under
/// `from_user`, the matrix from the page's user space to the block's own.
struct Lift<'a> {
    page: &'a PageText,
    pdf: &'a mut PdfDocument,
    page_id: ObjectId,
    from_user: Matrix,
    /// How the words are about to be moved, in the page's user space.
    change: Matrix,
    /// The names a form's resources have on the page.
    names: HashMap<Named, Vec<u8>>,
    /// The graphics states made for words out of a transparency group.
    states: Vec<(Strength, Vec<u8>)>,
    out: Vec<u8>,
    /// The outline colour, fill and text state last written in the `q` that is open.
    last: Option<Ink>,
}

impl<'a> Lift<'a> {
    fn new(
        page: &'a PageText,
        pdf: &'a mut PdfDocument,
        page_id: ObjectId,
        from_user: Matrix,
        change: Matrix,
    ) -> Lift<'a> {
        Lift {
            page,
            pdf,
            page_id,
            from_user,
            change,
            names: HashMap::new(),
            states: vec![],
            out: vec![],
            last: None,
        }
    }

    fn text(&mut self, s: &str) {
        self.out.extend_from_slice(s.as_bytes());
    }

    /// The name a resource of stream `stream` has on the page.
    ///
    /// A pattern stands on the page, not on what it fills: it is laid again
    /// where the words are going, or they would leave it.
    fn named(&mut self, category: &'static [u8], stream: usize, held: &[u8]) -> Result<Vec<u8>> {
        let anchor = (category == b"Pattern")
            .then(|| self.page.sources[stream].base.then(self.change))
            .filter(|m| *m != Matrix::IDENTITY && finite(*m));
        if stream == 0 && anchor.is_none() {
            return Ok(held.to_vec());
        }
        let key = (category, stream, held.to_vec());
        if let Some(known) = self.names.get(&key) {
            return Ok(known.clone());
        }
        let found = self.page.find(&self.pdf.doc, stream, category, held);
        let object = match anchor {
            Some(anchor) => found.and_then(|o| laid_again(&self.pdf.doc, o, anchor)),
            None => found.cloned(),
        };
        let brought = match object {
            Some(object) => self
                .pdf
                .bring_resource(self.page_id, category, BROUGHT, object)?,
            // A device colour space, or a name the file never defines.
            None => held.to_vec(),
        };
        self.names.insert(key, brought.clone());
        Ok(brought)
    }

    /// An operator of the page's or of a form's, with what it names brought
    /// to the page.
    fn operator(&mut self, at: At) -> Result<()> {
        let Some(op) = self.page.op(at) else {
            return Ok(());
        };
        let category: Option<&'static [u8]> = match op.operator.as_slice() {
            b"gs" => Some(b"ExtGState"),
            b"cs" | b"CS" => Some(b"ColorSpace"),
            b"scn" | b"SCN" => Some(b"Pattern"),
            _ => None,
        };
        let held = op.operands.len().checked_sub(1).and_then(|k| op.name(k));
        match (category, held) {
            (Some(category), Some(held)) if at.stream > 0 || category == b"Pattern" => {
                let start = op.operands.last().map_or(op.range.end, |(_, r)| r.start);
                let before = self.page.sources[at.stream]
                    .text
                    .bytes
                    .get(op.range.start..start)
                    .unwrap_or(&[]);
                self.out.extend_from_slice(before);
                let held = self.named(category, at.stream, held)?;
                let operator = String::from_utf8_lossy(op.operator.as_slice()).into_owned();
                self.text(&format!("{} {operator}\n", name(&held)));
            }
            _ => {
                self.out.extend_from_slice(self.page.bytes(at));
                self.out.push(b'\n');
            }
        }
        Ok(())
    }

    /// The operators of the general graphics state a run is painted under,
    /// those from outside the groups it is in first. Returns whether it is
    /// seen through a soft mask.
    fn operators(&mut self, ink: &Ink) -> Result<bool> {
        let masked = match &ink.outside {
            Some(outside) => self.operators(outside)?,
            None => false,
        };
        for at in ink.general.iter() {
            if masked && ink.mask.is_none() {
                self.without_mask(*at)?;
            } else {
                self.operator(*at)?;
            }
        }
        Ok(masked || ink.mask.is_some())
    }

    /// An operator from inside a group that is seen through a mask as a
    /// whole. Drawing programs open a group with a state that says it has no
    /// mask of its own; written again after the mask round the group, that
    /// would take it off.
    fn without_mask(&mut self, at: At) -> Result<()> {
        let state = (self.page.state(&self.pdf.doc, at)).filter(|state| state.has(b"SMask"));
        let named = self.page.op(at).and_then(|op| op.name(0));
        let (Some(state), Some(named)) = (state, named) else {
            return self.operator(at);
        };
        let key = (b"SMask".as_slice(), at.stream, named.to_vec());
        let known = self.names.get(&key).cloned();
        let brought = match known {
            Some(brought) => brought,
            None => {
                let mut state = state.clone();
                state.remove(b"SMask");
                self.pdf
                    .bring_resource(self.page_id, b"ExtGState", BROUGHT, state.into())?
            }
        };
        self.text(&format!("{} gs\n", name(&brought)));
        self.names.insert(key, brought);
        Ok(())
    }

    /// How strongly a run is painted. A transparency group is painted as one
    /// with the strength outside it, and what is in it starts again from
    /// full.
    fn strength(&self, ink: &Ink) -> Strength {
        let mut own = Strength {
            fill: 1.0,
            stroke: 1.0,
            blend: None,
        };
        for at in ink.general.iter() {
            let Some(state) = self.page.state(&self.pdf.doc, *at) else {
                continue;
            };
            let held = |key: &[u8]| state.get(key).ok().map(|v| resolve(&self.pdf.doc, v));
            let share = |key: &[u8]| (held(key)?.as_float().ok()).map(|v: f32| v.clamp(0.0, 1.0));
            own.fill = share(b"ca").unwrap_or(own.fill);
            own.stroke = share(b"CA").unwrap_or(own.stroke);
            if let Some(blend) = held(b"BM") {
                let covers =
                    matches!(blend, Object::Name(n) if n == b"Normal" || n == b"Compatible");
                own.blend = (!covers).then(|| blend.clone());
            }
        }
        if let Some(outside) = &ink.outside {
            let outer = self.strength(outside);
            own.fill *= outer.fill;
            own.stroke *= outer.fill;
            own.blend = own.blend.or(outer.blend);
        }
        own
    }

    /// The general graphics state a run is painted under. Faded words out of
    /// a group are given the strength of both: replayed one after the other,
    /// the state inside the group would undo the one outside it.
    fn general(&mut self, ink: &Ink) -> Result<()> {
        self.operators(ink)?;
        let Some(outside) = &ink.outside else {
            return Ok(());
        };
        let outer = self.strength(outside);
        if outer.fill == 1.0 && outer.blend.is_none() {
            return Ok(());
        }
        let strength = self.strength(ink);
        let known = self.states.iter().find(|(s, _)| *s == strength);
        let state = match known {
            Some((_, name)) => name.clone(),
            None => {
                if self.states.len() >= MAX_STATES {
                    return Err(too_long());
                }
                let mut state = Dictionary::new();
                state.set("ca", strength.fill);
                state.set("CA", strength.stroke);
                state.set("BM", strength.blend.clone().unwrap_or("Normal".into()));
                let name =
                    self.pdf
                        .bring_resource(self.page_id, b"ExtGState", BROUGHT, state.into())?;
                self.states.push((strength, name.clone()));
                name
            }
        };
        self.text(&format!("{} gs\n", name(&state)));
        Ok(())
    }

    /// The transform `ctm` and the general state of `ink`, for what is drawn
    /// next: a soft mask is put on under the transform it was put on under,
    /// since it stands there.
    fn under(&mut self, ctm: Matrix, ink: &Ink) -> Result<()> {
        let mask = std::iter::successors(Some(ink), |ink| ink.outside.as_deref())
            .find_map(|ink| ink.mask)
            .map(|at| at.then(self.from_user))
            .and_then(|at| Some((at, ctm.then(at.invert()?))))
            .filter(|(at, rest)| finite(*at) && finite(*rest));
        let (first, then) = mask.unwrap_or((ctm, Matrix::IDENTITY));
        for (m, state) in [(first, true), (then, false)] {
            if m != Matrix::IDENTITY {
                self.text(&format!("{} cm\n", matrix_text(m)));
            }
            if state {
                self.general(ink)?;
            }
        }
        Ok(())
    }

    fn colour(&mut self, chosen: [Option<At>; 2], black: &str) -> Result<()> {
        if chosen == [None; 2] {
            self.text(black);
        }
        for at in chosen.into_iter().flatten() {
            self.operator(at)?;
        }
        Ok(())
    }

    /// What of a run's state the one before it did not leave in effect.
    fn state(&mut self, ink: &Ink) -> Result<()> {
        let plain = Ink::default();
        let last = self.last.take();
        let was = last.as_ref().unwrap_or(&plain);
        if last.is_none() || was.fill != ink.fill {
            self.colour(ink.fill, "0 g\n")?;
        }
        if ink.strokes() && (last.is_none() || !was.strokes() || was.stroke != ink.stroke) {
            self.colour(ink.stroke, "0 G\n")?;
        }
        if last.is_none()
            || was.font != ink.font
            || was.font_from != ink.font_from
            || was.size != ink.size
        {
            let font = self.named(b"Font", ink.font_from, &ink.font)?;
            self.text(&format!("{} {} Tf\n", name(&font), exact(ink.size)));
        }
        for (before, now, operator) in [
            (was.char_spacing, ink.char_spacing, "Tc"),
            (was.word_spacing, ink.word_spacing, "Tw"),
            (was.stretch, ink.stretch, "Tz"),
            (was.rise, ink.rise, "Ts"),
        ] {
            if before != now {
                self.text(&format!("{} {operator}\n", exact(now)));
            }
        }
        if was.mode != ink.mode {
            self.text(&format!("{} Tr\n", ink.mode));
        }
        self.last = Some(ink.clone());
        Ok(())
    }

    /// The glyphs of a run, shown where the pen is.
    fn show(&mut self, run: &Run) {
        let Some(op) = self.page.op(run.at) else {
            return;
        };
        let Some((_, range)) = op.operands.last() else {
            return;
        };
        let bytes = &self.page.sources[run.at.stream].text.bytes;
        self.out
            .extend_from_slice(bytes.get(range.clone()).unwrap_or(&[]));
        self.text(if op.is("TJ") { " TJ\n" } else { " Tj\n" });
    }

    /// Writes `runs` again. `carried` are the sequences whose properties go
    /// with them.
    ///
    /// Runs drawn under the same transform and state share a text object.
    /// A sequence of runs that all share one is opened inside it, exactly
    /// round them; one that reaches over several is opened outside them all.
    /// A text object can only be ended before a run that is placed on its
    /// own, though: where such a sequence would have to end before one that
    /// carries on from the pen, it is opened again in each text object
    /// instead, with nothing more to say.
    fn runs(&mut self, runs: &[usize], carried: &HashMap<usize, Carried>) -> Result<()> {
        let page = self.page;
        // The carried sequences a run is in, the outermost first.
        let path = |k: usize| -> Vec<usize> {
            let mut out = vec![];
            let mut at = page.runs[k].inside;
            while let Some(s) = at {
                if carried.contains_key(&s) {
                    out.push(s);
                }
                at = page.sequences[s].parent;
            }
            out.reverse();
            out
        };
        let placed = |n: usize| n == 0 || page.runs[runs[n]].lead != page.runs[runs[n - 1]].lead;
        let together = |a: &Run, b: &Run| {
            a.ctm == b.ctm
                && a.ink.general == b.ink.general
                && a.ink.mask == b.ink.mask
                && a.ink.outside == b.ink.outside
        };
        // Where each sequence starts and ends among the runs, and whether
        // one text object holds it.
        let mut object = 0;
        let mut spans: HashMap<usize, Span> = HashMap::new();
        for (n, &k) in runs.iter().enumerate() {
            if n > 0 && placed(n) && !together(&page.runs[runs[n - 1]], &page.runs[k]) {
                object += 1;
            }
            for s in path(k) {
                let span = spans.entry(s).or_insert(Span {
                    first: n,
                    last: n,
                    object,
                    outside: false,
                });
                span.last = n;
                span.outside |= span.object != object;
            }
        }
        for &k in runs {
            // An inner one can be outside only where those around it are.
            let mut may = true;
            for s in path(k) {
                let ends_well = |span: &Span| {
                    placed(span.first) && (span.last + 1 == runs.len() || placed(span.last + 1))
                };
                if let Some(span) = spans.get_mut(&s) {
                    span.outside = span.outside && may && ends_well(span);
                    may = span.outside;
                }
            }
        }
        let outside = |s: &usize| spans.get(s).is_some_and(|span| span.outside);

        let mut around: Vec<usize> = vec![];
        let mut inner: Vec<usize> = vec![];
        let mut said: BTreeSet<usize> = BTreeSet::new();
        for (n, &k) in runs.iter().enumerate() {
            if self.out.len() > MAX_LIFTED {
                return Err(too_long());
            }
            let run = &page.runs[k];
            let (outer, within): (Vec<usize>, Vec<usize>) = path(k).into_iter().partition(outside);
            let before = n.checked_sub(1).map(|n| &page.runs[runs[n]]);
            let same = before.is_some_and(|b| together(b, run));
            if placed(n) && (!same || outer != around) {
                if n > 0 {
                    self.close(&mut inner, 0);
                    self.text("ET\nQ\n");
                }
                let kept = shared(&around, &outer);
                self.close(&mut around, kept);
                for s in &outer[kept..] {
                    self.text(&carried[s].whole);
                    around.push(*s);
                }
                let ctm = run.ctm.then(self.from_user);
                if !finite(ctm) {
                    return Err(Error::Edit("the text cannot be placed".into()));
                }
                self.text("q\n");
                self.under(ctm, &run.ink)?;
                self.text("BT\n");
                self.last = None;
            } else if !same {
                // Changed between two runs of a line: it may be, there.
                self.general(&run.ink)?;
            }
            if placed(n) {
                self.text(&format!("{} Tm\n", matrix_text(run.line)));
            }
            let kept = shared(&inner, &within);
            self.close(&mut inner, kept);
            let ink = run.ink.clone();
            self.state(&ink)?;
            for s in &within[kept..] {
                let carried = &carried[s];
                self.text(if said.insert(*s) {
                    &carried.whole
                } else {
                    &carried.more
                });
                inner.push(*s);
            }
            self.show(run);
        }
        if !runs.is_empty() {
            self.close(&mut inner, 0);
            self.text("ET\nQ\n");
        }
        self.close(&mut around, 0);
        Ok(())
    }

    /// Draws lines of the page again, `each` of them in the state it was
    /// painted in. They say nothing to whoever has the page read out.
    fn lines<T: Copy>(
        &mut self,
        lines: &[T],
        each: impl Fn(&mut Self, T) -> Result<()>,
    ) -> Result<()> {
        if lines.is_empty() {
            return Ok(());
        }
        self.text("/Artifact BMC\n");
        for line in lines {
            if self.out.len() > MAX_LIFTED {
                return Err(too_long());
            }
            self.text("q\n");
            each(self, *line)?;
            self.text("Q\n");
        }
        self.text("EMC\n");
        Ok(())
    }

    /// The state a line is painted in, under `ctm`.
    fn line_state(&mut self, line: &Drawing<'_>, ctm: Matrix) -> Result<()> {
        if !finite(ctm) {
            return Err(Error::Edit("the text cannot be placed".into()));
        }
        let ink = &line.rule.ink;
        self.under(ctm, ink)?;
        if line.stroked {
            self.colour(ink.stroke, "0 G\n")
        } else {
            self.colour(ink.fill, "0 g\n")
        }
    }

    /// A line of the page as it was drawn.
    fn line(&mut self, number: usize) -> Result<()> {
        let Some(line) = self.page.drawing(number) else {
            return Ok(());
        };
        self.line_state(&line, line.rule.ctm.then(self.from_user))?;
        for bytes in [line.path, line.paint] {
            self.out.extend_from_slice(bytes);
            self.out.push(b'\n');
        }
        Ok(())
    }

    /// A line drawn like one of the page's, from one end to the other in the
    /// block's own space.
    fn new_line(&mut self, new: &NewLine, to_space: Matrix) -> Result<()> {
        let Some(line) = self.page.drawing(new.like) else {
            return Ok(());
        };
        let ends = [new.from, new.to].map(|x| to_space.apply(x, new.y));
        let ([(x0, y), (x1, _)], times) = (ends, new.times);
        let (left, right) = (x0.min(x1), x0.max(x1));
        if line.stroked {
            // Under a transform as large as its own was, its thickness and
            // its dashes are in proportion.
            let k = line.rule.ctm.then(self.from_user).scale() * times;
            self.line_state(&line, Matrix([k, 0.0, 0.0, k, 0.0, 0.0]))?;
            let [left, right, y] = [left, right, y].map(|v| exact(v / k));
            self.text(&format!("{left} {y} m\n{right} {y} l\nS\n"));
            return Ok(());
        }
        self.line_state(&line, Matrix::IDENTITY)?;
        let thick = line.thick(self.from_user.scale() * times);
        let [x, y, w, h] = [left, y - thick / 2.0, right - left, thick].map(exact);
        self.text(&format!("{x} {y} {w} {h} re\nf\n"));
        Ok(())
    }

    /// Ends the sequences open past the first `kept`.
    fn close(&mut self, open: &mut Vec<usize>, kept: usize) {
        while open.len() > kept {
            open.pop();
            self.text("EMC\n");
        }
    }
}

/// How many of the outermost sequences two runs are both in.
fn shared(a: &[usize], b: &[usize]) -> usize {
    a.iter().zip(b).take_while(|(a, b)| a == b).count()
}

/// Where a sequence starts and ends among the runs that are written.
struct Span {
    first: usize,
    last: usize,
    /// The text object it starts in.
    object: usize,
    /// Whether it is opened outside its text objects.
    outside: bool,
}

/// A sequence whose properties go with the words in it.
struct Carried {
    /// The operator that opens it.
    whole: String,
    /// And that opens it again, for the rest of the same words.
    more: String,
}

/// A pattern that stands under `anchor` as it stood before: a copy of it.
fn laid_again(doc: &lopdf::Document, pattern: &Object, anchor: Matrix) -> Option<Object> {
    let mut pattern = match pattern {
        Object::Reference(id) => doc.get_object(*id).ok()?.clone(),
        written_in_place => written_in_place.clone(),
    };
    let dict = match &mut pattern {
        Object::Dictionary(dict) => dict,
        Object::Stream(stream) => &mut stream.dict,
        _ => return None,
    };
    let held = match dict.get(b"Matrix") {
        Ok(Object::Reference(id)) => doc.get_object(*id).ok(),
        other => other.ok(),
    };
    let numbers: Option<Vec<f32>> = held
        .and_then(|m| m.as_array().ok())
        .and_then(|m| m.iter().map(|v| v.as_float().ok()).collect());
    let matrix = numbers
        .and_then(|m| <[f32; 6]>::try_from(m).ok())
        .map_or(Matrix::IDENTITY, Matrix)
        .then(anchor);
    if !finite(matrix) {
        return None;
    }
    let numbers: Vec<Object> = matrix.0.iter().map(|v| Object::Real(*v)).collect();
    dict.set("Matrix", numbers);
    Some(pattern)
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push('<');
    for b in bytes {
        s.push_str(&format!("{b:02X}"));
    }
    s.push('>');
    s
}

/// The sequences that go with `runs` when they are taken up: those whose
/// every run is among them, and that say something of them — the text they
/// stand for (`/ActualText`), or the structure element they belong to
/// (`/MCID`, in the page's own content). Each with the operator that opens
/// it in its new place, `edits` leaving the old one empty of what moved.
///
/// A sequence only some of whose runs are taken up stays as it is.
fn carry(
    pdf: &PdfDocument,
    page: &PageText,
    runs: &[usize],
    edits: &mut Edits,
) -> HashMap<usize, Carried> {
    // How many runs each sequence holds, those of the ones in it too, and how
    // many of them are taken up. One stands before those in it.
    let mut holds = vec![(0usize, 0usize); page.sequences.len()];
    let of = |k: usize| page.runs[k].inside;
    for s in (0..page.runs.len()).filter_map(of) {
        holds[s].0 += 1;
    }
    for s in runs.iter().copied().filter_map(of) {
        holds[s].1 += 1;
    }
    for s in (0..holds.len()).rev() {
        if let Some(round) = page.sequences[s].parent {
            let (all, taken) = holds[s];
            holds[round].0 += all;
            holds[round].1 += taken;
        }
    }
    let mut out = HashMap::new();
    for (s, (all, taken)) in holds.into_iter().enumerate() {
        if taken == 0 || taken < all {
            continue;
        }
        let open = page.sequences[s].open;
        let (Some(op), Some(properties)) = (page.op(open), page.properties(&pdf.doc, s)) else {
            continue;
        };
        let tag = op.name(0).map(<[u8]>::to_vec).unwrap_or_default();
        if tag == TAG {
            // Not the block any more, which stands whole under its number
            // from now on.
            edits.put(open.stream, op.range.clone(), format!("{} BMC", name(TAG)));
            continue;
        }
        let text = properties
            .get(b"ActualText")
            .ok()
            .map(|t| match t {
                Object::Reference(id) => pdf.doc.get_object(*id).unwrap_or(t),
                other => other,
            })
            .and_then(|t| t.as_str().ok());
        let mcid = properties
            .get(b"MCID")
            .and_then(Object::as_i64)
            .ok()
            .filter(|_| open.stream == 0);
        if text.is_none() && mcid.is_none() {
            continue;
        }
        let mut said = String::new();
        if let Some(id) = mcid {
            said.push_str(&format!("/MCID {id}"));
        }
        if let Some(text) = text {
            said.push_str(&format!("/ActualText{}", hex(text)));
        }
        let tag = name(&tag);
        let more = if text.is_some() {
            format!("{tag} <</ActualText<FEFF>>> BDC\n")
        } else {
            format!("{tag} BMC\n")
        };
        let whole = format!("{tag} <<{said}>> BDC\n");
        out.insert(s, Carried { whole, more });
        edits.put(open.stream, op.range.clone(), format!("{tag} BMC"));
    }
    out
}

impl PdfDocument {
    /// The operators of a page's content that show text, those of the forms
    /// it draws among them, in the order they are met; and its blocks, in
    /// the order of its content.
    pub fn text_runs(&self, page_index: usize) -> Result<(Vec<TextRun>, Vec<BlockInfo>)> {
        let frame = self.display_frame(page_index)?;
        let page = PageText::read_to_change(self, page_index)?;
        let runs = page.runs.iter().enumerate().map(|(k, run)| TextRun {
            lead: run.lead,
            at: (run.lead == k).then(|| frame.shown(run.x, run.y)),
            block: run.block,
        });
        let blocks = page.blocks.iter().map(|block| BlockInfo {
            id: block.id,
            layout: block.layout.clone(),
            to_shown: space_of(block, &frame).then(to_shown(&frame)),
        });
        Ok((runs.collect(), blocks.collect()))
    }

    /// Changes a paragraph's place or size, as `change` moves the page as
    /// shown: the block's own `cm`, or, for the page's own text, a new block
    /// it is taken up into. `layout` is how that one is set, in the frame
    /// `upright` takes to the page; `cover` is painted where it was. `lines`
    /// are those of the page's under its words and through them
    /// (`lines_beside`): they go along. Returns the block's number.
    #[allow(clippy::too_many_arguments)]
    pub fn move_text(
        &mut self,
        page_index: usize,
        held: &Held,
        lines: &[usize],
        layout: &Layout,
        upright: Matrix,
        change: Matrix,
        cover: Option<&Cover>,
    ) -> Result<u32> {
        let frame = self.display_frame(page_index)?;
        let page_id = self.page_id(page_index)?;
        let page = PageText::read_to_change(self, page_index)?;
        let change = to_shown(&frame).then(change).then(frame.display_to_user());
        let (runs, id, layout, space) = match held {
            Held::Block(id) => {
                let block = page
                    .blocks
                    .iter()
                    .find(|b| b.id == *id)
                    .ok_or_else(|| no_block(*id))?;
                if let Some(whole) = &block.whole {
                    let back = whole
                        .base
                        .invert()
                        .ok_or_else(|| Error::Edit("the text cannot be placed".into()))?;
                    let matrix = whole.matrix.then(whole.base).then(change).then(back);
                    if !finite(matrix) || matrix.invert().is_none() {
                        return Err(Error::Edit("the text cannot be placed there".into()));
                    }
                    let mut edits = Edits::default();
                    edits.put(0, whole.cm.clone(), format!("{} cm", matrix_text(matrix)));
                    self.bring_patterns(&page, page_id, *id, change, &mut edits)?;
                    self.put_change(page_id, &page, edits, None, None)?;
                    return Ok(*id);
                }
                let space = new_space(&frame, Matrix::IDENTITY);
                (page.of_block(*id), *id, block.layout.clone(), space)
            }
            Held::Runs(_) | Held::Box(_) => (
                page.held(&self.doc, &frame, held),
                fresh_id(&page),
                // Across the page the new block's own space and the frame
                // the layout is given in are the same.
                layout.clone(),
                new_space(&frame, upright),
            ),
        };
        if runs.is_empty() {
            return Err(Error::Edit("there is no text there to move".into()));
        }
        page.may_change(&runs)?;
        let cover = cover.map(|c| c.painted(&frame)).transpose()?;
        let from_user = space
            .invert()
            .ok_or_else(|| Error::Edit("the text cannot be placed".into()))?;
        let matrix = space.then(change);
        if !finite(matrix) {
            return Err(Error::Edit("the text cannot be placed there".into()));
        }
        let mut edits = Edits::default();
        let carried = carry(self, &page, &runs, &mut edits);
        for &k in &runs {
            page.blank(&page.runs[k], &mut edits);
        }
        page.without_lines(lines, &mut edits);
        let mut lift = Lift::new(&page, self, page_id, from_user, change);
        let (under, over) = painted_before(&page, &runs, lines, |n| *n);
        lift.lines(&under, |lift, n| lift.line(n))?;
        lift.runs(&runs, &carried)?;
        lift.lines(&over, |lift, n| lift.line(n))?;
        let block = written(id, &layout, matrix, &lift.out);
        self.put_change(page_id, &page, edits, cover, Some((None, block)))?;
        Ok(id)
    }

    /// Lays the patterns a block's words are filled with where its words are
    /// going.
    fn bring_patterns(
        &mut self,
        page: &PageText,
        page_id: ObjectId,
        id: u32,
        change: Matrix,
        edits: &mut Edits,
    ) -> Result<()> {
        let lines = page.rules.all.iter().filter(|rule| rule.block == Some(id));
        let chosen: BTreeSet<usize> = page
            .of_block(id)
            .into_iter()
            .map(|k| &page.runs[k].ink)
            .chain(lines.map(|rule| &rule.ink))
            .flat_map(|ink| [ink.fill[1], ink.stroke[1]])
            .flatten()
            .filter(|at| at.stream == 0)
            .map(|at| at.op)
            .collect();
        let mut lift = Lift::new(page, self, page_id, Matrix::IDENTITY, change);
        for op in chosen {
            let Some(op) = page.op(At { stream: 0, op }) else {
                continue;
            };
            let last = op.operands.len().checked_sub(1);
            let held = last.and_then(|k| op.name(k));
            if let (Some(held), Some((_, range))) = (held, op.operands.last()) {
                let laid = lift.named(b"Pattern", 0, held)?;
                edits.put(0, range.clone(), name(&laid));
            }
        }
        Ok(())
    }

    /// Takes a paragraph off the page and `lines` of the page's with it, those
    /// under its words and through them; `cover` is painted where it was.
    /// Returns how many of its show operators went.
    pub fn delete_text(
        &mut self,
        page_index: usize,
        held: &Held,
        lines: &[usize],
        cover: Option<&Cover>,
    ) -> Result<usize> {
        let frame = self.display_frame(page_index)?;
        let page_id = self.page_id(page_index)?;
        let page = PageText::read_to_change(self, page_index)?;
        let cover = cover.map(|c| c.painted(&frame)).transpose()?;
        let mut edits = Edits::default();
        let runs = take_off(self, &page, &frame, held, lines, &mut edits)?;
        self.put_change(page_id, &page, edits, cover, None)?;
        Ok(runs)
    }

    /// Draws new words as a block: in the place of `held`, whose own words
    /// go, `cover` painted where they were, or where they are told to when
    /// there is none; of the lines under words and through them, `under` says
    /// which go and which are drawn with the new ones. A block keeps its
    /// number, its place among the page's blocks and its own space. Returns
    /// its number and the lines of text drawn.
    pub fn set_text(
        &mut self,
        page_index: usize,
        held: Option<&Held>,
        new: &NewText<'_>,
        under: WordLines<'_>,
        cover: Option<&Cover>,
    ) -> Result<(u32, usize)> {
        let frame = self.display_frame(page_index)?;
        let page_id = self.page_id(page_index)?;
        let page = PageText::read_to_change(self, page_index)?;
        let block = match held {
            Some(Held::Block(id)) => Some(
                page.blocks
                    .iter()
                    .find(|b| b.id == *id)
                    .ok_or_else(|| no_block(*id))?,
            ),
            _ => None,
        };
        // The space the words are set in, and where that is on the page: the
        // block's own while it stands whole.
        let own = block
            .and_then(|b| b.whole.as_ref())
            .filter(|w| turn_and_scale(w.matrix.then(w.base).then(to_shown(&frame))).is_some());
        let (matrix, space) = match own {
            Some(w) => (w.matrix, w.matrix.then(w.base)),
            None => {
                let space = new_space(&frame, new.upright);
                (space, space)
            }
        };
        let to_space = space
            .then(to_shown(&frame))
            .invert()
            .map(|back| new.upright.then(back))
            .filter(|m| finite(*m))
            .ok_or_else(|| Error::Edit("the text cannot be placed".into()))?;
        let scale = to_space.scale();
        let (x0, baseline) = to_space.apply(new.edges.0, new.first_baseline);
        let (x1, _) = to_space.apply(new.edges.1, new.first_baseline);
        let (size, leading) = (new.size * scale, new.leading * scale);
        if !(size.is_finite() && size > 0.0 && leading.is_finite()) {
            return Err(Error::Edit(format!("font size {size} is not usable")));
        }

        // And where that is moved to.
        let change = to_shown(&frame)
            .then(Matrix([1.0, 0.0, 0.0, 1.0, new.by.0, new.by.1]))
            .then(frame.display_to_user());
        let still = new.by == (0.0, 0.0);
        let change = if still { Matrix::IDENTITY } else { change };
        let matrix = if still {
            matrix
        } else {
            own.map_or(Some(Matrix::IDENTITY), |w| w.base.invert())
                .map(|back| space.then(change).then(back))
                .filter(|m| finite(*m) && m.invert().is_some())
                .ok_or_else(|| Error::Edit("the text cannot be placed there".into()))?
        };

        let runs = held.map_or(vec![], |held| page.held(&self.doc, &frame, held));
        if own.is_none() {
            page.may_change(&runs)?;
        }
        let cover = cover.map(|c| c.painted(&frame)).transpose()?;
        let ink = most_shared_ink(&page, &runs);
        let from_user = space
            .invert()
            .ok_or_else(|| Error::Edit("the text cannot be placed".into()))?;
        let mut lift = Lift::new(&page, self, page_id, from_user, change);
        let (below, above) = painted_before(&page, &runs, under.new, |line| line.like);
        lift.lines(&below, |lift, line| lift.new_line(&line, to_space))?;
        lift.text("q\n");
        let drawn = Drawn {
            new,
            size,
            leading,
            edges: (x0, x1),
            baseline,
        };
        let written_lines = drawn.write(&mut lift, ink.as_ref())?;
        let lines = written_lines.len();
        lift.text("Q\n");
        lift.lines(&above, |lift, line| lift.new_line(&line, to_space))?;
        let inside = lift.out.trim_ascii_end().to_vec();

        let id = block.map_or_else(|| fresh_id(&page), |b| b.id);
        let layout = Layout {
            edges: new.keep_edges.then_some((x0, x1)),
            leading: Some(leading),
            alignment: Some(new.alignment),
            direction: Some(new.direction),
            breaks: breaks_between(written_lines.into_iter()),
        };
        let stretch = written(id, &layout, matrix, &inside);
        let mut edits = Edits::default();
        let place = own.map(|w| w.range.clone());
        if place.is_none() {
            if let Some(held) = held {
                take_off(self, &page, &frame, held, under.gone, &mut edits)?;
            }
        }
        let block = match place {
            Some(range) if lines == 0 => {
                edits.put(0, range, Vec::new());
                None
            }
            None if lines == 0 => None,
            place => Some((place, stretch)),
        };
        self.put_change(page_id, &page, edits, cover, block)?;
        Ok((id, lines))
    }

    /// The page's content with its changes, put on the page at once: `cover`
    /// is painted over what the page draws, but under its blocks, and
    /// `block` is written in place of a range or after everything else.
    fn put_change(
        &mut self,
        page_id: ObjectId,
        page: &PageText,
        mut edits: Edits,
        cover: Option<Vec<u8>>,
        block: Option<(Option<std::ops::Range<usize>>, Vec<u8>)>,
    ) -> Result<()> {
        let mut after: Vec<u8> = vec![];
        if let Some(cover) = cover {
            let first = page
                .blocks
                .iter()
                .filter_map(|b| b.whole.as_ref())
                .find(|w| w.base == Matrix::IDENTITY);
            match first {
                Some(first) => edits.put(0, first.range.start..first.range.start, cover),
                None => after = cover,
            }
        }
        match block {
            Some((Some(range), block)) => edits.put(0, range, block),
            Some((None, block)) => {
                after.extend(block);
                after.push(b'\n');
            }
            None => {}
        }
        let mut content = page.apply(self, page_id, edits)?;
        if !after.is_empty() {
            content = settled(content);
            if !content.ends_with(b"\n") {
                content.push(b'\n');
            }
            content.extend(after);
        }
        self.put_content(page_id, content)
    }

    /// Puts new content on the page, and lets go of what only the old one
    /// used: its stream, a font embedded for words that are gone.
    pub(crate) fn put_content(&mut self, page_id: ObjectId, mut content: Vec<u8>) -> Result<()> {
        // Reading it adds a line end, which every change would keep.
        content.truncate(content.trim_ascii_end().len());
        let old = self.content_ids(page_id);
        self.replace_page_content(page_id, content)?;
        mark_page_objects(self, page_id);
        self.tidy_page(page_id, old);
        Ok(())
    }
}

fn to_shown(frame: &Frame) -> Matrix {
    frame.display_to_user().invert().unwrap_or(Matrix::IDENTITY)
}

/// From a block's own space to the page's user space.
fn space_of(block: &Block, frame: &Frame) -> Matrix {
    block.whole.as_ref().map_or_else(
        || new_space(frame, Matrix::IDENTITY),
        |w| w.matrix.then(w.base),
    )
}

fn fresh_id(page: &PageText) -> u32 {
    let used: BTreeSet<u32> = page.blocks.iter().map(|b| b.id).collect();
    (1..=u32::MAX).find(|id| !used.contains(id)).unwrap_or(1)
}

/// Those of `lines` that are painted before the first of `runs`, and those
/// painted over it.
fn painted_before<T: Copy>(
    page: &PageText,
    runs: &[usize],
    lines: &[T],
    number: impl Fn(&T) -> usize,
) -> (Vec<T>, Vec<T>) {
    let first = runs.first().copied().unwrap_or(0);
    let before = |line: &T| {
        let rule = page.rules.all.get(number(line));
        rule.is_some_and(|rule| rule.after <= first)
    };
    lines.iter().copied().partition(before)
}

/// Empties a paragraph's show operators and takes `lines` of the page's off,
/// or takes a whole block out, its lines in it. Returns how many operators
/// went.
fn take_off(
    pdf: &PdfDocument,
    page: &PageText,
    frame: &Frame,
    held: &Held,
    lines: &[usize],
    edits: &mut Edits,
) -> Result<usize> {
    let runs = match held {
        Held::Block(id) => {
            let block = page
                .blocks
                .iter()
                .find(|b| b.id == *id)
                .ok_or_else(|| no_block(*id))?;
            let runs = page.of_block(*id);
            if let Some(whole) = &block.whole {
                edits.put(0, whole.range.clone(), Vec::new());
                return Ok(runs.len());
            }
            runs
        }
        _ => page.held(&pdf.doc, frame, held),
    };
    page.may_change(&runs)?;
    carry(pdf, page, &runs, edits);
    for &k in &runs {
        page.blank(&page.runs[k], edits);
    }
    page.without_lines(lines, edits);
    Ok(runs.len())
}

/// What most of `runs` are painted in, for the words that take their place:
/// white on a dark slide must not come back black.
fn most_shared_ink(page: &PageText, runs: &[usize]) -> Option<Ink> {
    // How many are painted in each, and the first that is.
    let mut counts: HashMap<_, (usize, usize)> = HashMap::new();
    for (n, &k) in runs.iter().enumerate() {
        let ink = &page.runs[k].ink;
        let painted = (ink.fill, ink.general.as_slice());
        counts.entry(painted).or_insert((0, n)).0 += 1;
    }
    // The first of the most shared: a paragraph is nearly always one colour.
    let (_, first) = counts
        .into_values()
        .max_by_key(|(n, first)| (*n, Reverse(*first)))?;
    Some(page.runs[runs[first]].ink.as_ref().clone())
}

/// New words as they are drawn, everything in the block's own space.
struct Drawn<'a, 'b> {
    new: &'a NewText<'b>,
    size: f32,
    leading: f32,
    edges: (f32, f32),
    baseline: f32,
}

impl Drawn<'_, '_> {
    /// Writes the words into `lift`, painted in `ink`; returns the row of
    /// each line, and whether the text ends it there.
    fn write(&self, lift: &mut Lift<'_>, ink: Option<&Ink>) -> Result<Vec<(usize, bool)>> {
        let new = self.new;
        if let Some(ink) = ink {
            lift.under(Matrix::IDENTITY, ink)?;
        }
        let fill = |lift: &mut Lift<'_>, outline: bool| -> Result<()> {
            if let Some(rgb) = new.color {
                let rgb: Vec<String> = rgb.iter().map(|v| exact(v.clamp(0.0, 1.0))).collect();
                let operator = if outline { "RG" } else { "rg" };
                lift.text(&format!("{} {operator}\n", rgb.join(" ")));
                return Ok(());
            }
            let chosen = ink.map(|i| i.fill).unwrap_or_default();
            if !outline {
                return lift.colour(chosen, "0 g\n");
            }
            // The outline in the letters' own colour: each operator as its
            // twin for strokes.
            let from = lift.out.len();
            lift.colour(chosen, "0 g\n")?;
            let written = lift.out.split_off(from);
            lift.out.extend(as_stroke(&written)?);
            Ok(())
        };
        match new.face {
            Face::Own(own) => {
                let lines = own.lines(new.text, (self.edges.1 - self.edges.0) / self.size);
                if lines.is_empty() {
                    return Ok(vec![]);
                }
                fill(lift, false)?;
                let font = lift.named(b"Font", own.from, &own.resource)?;
                // The outline of letters drawn heavier than their face.
                let outlined = ink.filter(|i| i.strokes());
                if let Some(ink) = outlined {
                    lift.colour(ink.stroke, "0 G\n")?;
                }
                lift.text("BT\n");
                lift.text(&format!("{} {} Tf\n", name(&font), exact(self.size)));
                if let Some(ink) = outlined {
                    lift.text(&format!("{} Tr\n", ink.mode));
                }
                let ops = own.write(
                    &lines,
                    self.edges,
                    self.size,
                    self.baseline,
                    self.leading,
                    new.alignment,
                );
                lift.out.extend(encoded(ops)?);
                lift.text("\nET\n");
                Ok(lines.iter().map(|l| (l.row, l.ends)).collect())
            }
            Face::Given { font, shaper, bold } => {
                let area = LayoutBox {
                    left: self.edges.0,
                    right: self.edges.1,
                    first_baseline: self.baseline,
                };
                // Lines run down the page: the step is negative where y is up.
                let style = LayoutStyle {
                    font_size: self.size,
                    leading: -self.leading,
                    direction: new.direction,
                    alignment: new.alignment,
                };
                let lines = layout_paragraph(shaper, new.text, &area, &style);
                let glyphs: Vec<_> = lines.iter().flat_map(|l| l.glyphs.clone()).collect();
                if glyphs.is_empty() {
                    return Ok(vec![]);
                }
                let subset = FontSubset::build(font, shaper, &glyphs)?;
                let font_id = embed_subset_font(
                    &mut lift.pdf.doc,
                    shaper,
                    &subset,
                    &subset_name(font, "Warraq"),
                );
                let resource = lift.pdf.add_font(lift.page_id, font_id)?;
                if *bold {
                    fill(lift, true)?;
                    lift.text(&format!(
                        "{} w\n1 j\n",
                        exact(self.size * SYNTHETIC_BOLD_STROKE)
                    ));
                }
                fill(lift, false)?;
                lift.text("BT\n");
                lift.text(&format!("{} {} Tf\n", name(&resource), exact(self.size)));
                if *bold {
                    lift.text("2 Tr\n");
                }
                let mut ops = vec![];
                for line in &lines {
                    show_line(
                        &mut ops,
                        &subset,
                        shaper,
                        &ShownLine {
                            glyphs: &line.glyphs,
                            matrix: [1.0, 0.0, 0.0, 1.0, line.x, line.y],
                            size: self.size,
                            space_stretch: line.space_stretch,
                            groups: &[],
                        },
                    );
                }
                lift.out.extend(encoded(ops)?);
                lift.text("\nET\n");
                Ok(lines.iter().map(|l| (l.row, l.ends)).collect())
            }
        }
    }
}

/// Fill colour operators as their stroke twins (`rg` → `RG`…), so an
/// outline is drawn in the same colour as the letters.
fn as_stroke(fill: &[u8]) -> Result<Vec<u8>> {
    let operations = Content::decode(fill)
        .map_err(|e| Error::Edit(e.to_string()))?
        .operations
        .into_iter()
        .filter_map(|op| {
            let stroke = match op.operator.as_str() {
                "g" => "G",
                "rg" => "RG",
                "k" => "K",
                "cs" => "CS",
                "sc" => "SC",
                "scn" => "SCN",
                _ => return None,
            };
            Some(Operation::new(stroke, op.operands))
        })
        .collect();
    let mut out = encoded(operations)?;
    out.push(b'\n');
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stroke_twins_of_fill_colours() {
        let twins = as_stroke(b"1 0 0 rg /DeviceGray cs .5 sc /G0 gs").unwrap();
        let names: Vec<String> = Content::decode(&twins)
            .unwrap()
            .operations
            .into_iter()
            .map(|op| op.operator)
            .collect();
        assert_eq!(names, ["RG", "CS", "SC"]);
    }

    fn settle(content: &str) -> String {
        String::from_utf8(settled(content.as_bytes().to_vec())).unwrap()
    }

    #[test]
    fn content_that_leaves_nothing_behind_stays_as_it_is() {
        for content in [
            "",
            "q 2 0 0 2 0 0 cm BT /F1 12 Tf (a) Tj ET Q",
            "0 0 10 10 re f",
        ] {
            assert_eq!(settle(content), content);
        }
    }

    #[test]
    fn what_a_page_leaves_open_or_changed_is_closed_and_put_back() {
        assert_eq!(settle("q 2 0 0 2 0 0 cm"), "q 2 0 0 2 0 0 cm\nQ\n");
        assert_eq!(settle("1 0 0 rg"), "q\n1 0 0 rg\nQ\n");
        assert_eq!(
            settle("BT /F1 9 Tf (a) Tj"),
            "q\nBT /F1 9 Tf (a) Tj\nET\nQ\n"
        );
        // A `Q` too many does nothing on its own; inside ours it would.
        assert_eq!(
            settle("Q 1 0 0 rg q Q Q 0 0 9 9 re f"),
            "q\n  1 0 0 rg q Q   0 0 9 9 re f\nQ\n"
        );
        assert_eq!(
            settle("/Span <</ActualText(x)>> BDC q"),
            "/Span <</ActualText(x)>> BDC q\nEMC\nQ\n"
        );
        // Settled once, it stays so.
        let once = settle("q 1 0 0 rg /P BMC BT /F1 9 Tf");
        assert_eq!(settle(&once), once);
    }

    #[test]
    fn a_layout_reads_back_as_written_and_nonsense_reads_as_nothing() {
        let layout = Layout {
            edges: Some((100.25, 340.0)),
            leading: Some(14.4),
            alignment: Some(Alignment::Justify),
            direction: Some(Direction::Rtl),
            breaks: vec![0, 2, 1],
        };
        let read = |s: &str| {
            let parsed = Content::decode(format!("<<{s}>> BMC").as_bytes()).unwrap();
            // A number no integer holds is not parsed at all.
            (parsed.operations.first())
                .and_then(|op| op.operands.first()?.as_dict().ok())
                .map_or(Layout::default(), Layout::read)
        };
        assert_eq!(read(&layout.written()), layout);
        assert_eq!(read("/L 14.4").leading, Some(14.4));
        assert_eq!(read(""), Layout::default());
        assert_eq!(
            read("/Box[340 100]/L -3/A/Sideways/Dir 7"),
            Layout::default()
        );
        assert_eq!(
            read("/Box[0 99999999999999999999]/L 99999999999"),
            Layout::default()
        );
        assert_eq!(read("/Box[1 2 3]/L/A"), Layout::default());
        assert_eq!(read("/Br[0 -1]"), Layout::default());
        assert_eq!(read("/Br[1 /Two]/Br 3"), Layout::default());
        assert_eq!(read("/Br[1 99999]"), Layout::default());
    }

    #[test]
    fn numbers_read_back_as_the_same_ones_without_an_exponent() {
        for v in [0.1f32, -7.25, 1.0e-6, 123_456.79, 0.333_333_34] {
            let s = exact(v);
            assert!(!s.contains(['e', 'E']), "{s}");
            assert_eq!(s.parse::<f32>().unwrap(), v);
        }
        assert_eq!(exact(f32::NAN), "0");
        assert_eq!(exact(f32::INFINITY), "0");
        assert_eq!(exact(1.0e-30), "0");
    }
}
