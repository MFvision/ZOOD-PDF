//! What a page's text is drawn by: every show operator of the page's own
//! content and of the forms it draws, each with where it starts, the state
//! it is painted under and the marked content it stands in.
//!
//! An editor needs more of a run than its place. To take it off the page it
//! has to find it, in a form too: text inside a form was never looked for,
//! so replacing a paragraph there drew the new words over the old ones. And
//! to draw it again somewhere else, looking as it did, it has to know
//! everything that makes it look so.
//!
//! The content is read with the bounded lexer, whose byte ranges let an edit
//! be spliced in where an operation stands, every other byte of the stream
//! left as the file had it: decoded and written back by `lopdf`, a stream
//! can lose an inline picture (`lex`). A form is never changed in place —
//! other pages, and its other uses on this one, go on drawing it as it was:
//! the one use whose text changed is given a copy of its own.
use std::borrow::Cow;
use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use lopdf::{Dictionary, Object, ObjectId};

use crate::blocks::{Held, Layout, TAG};
use crate::lex::Op;
use crate::text_walk::Matrix;
use crate::word_lines::{Painted, Path, Paths, Rules};
use crate::word_shapes::{Before, Masked, OutlineReader, Outlines, WordShapes};
use crate::{Error, PdfDocument, Result};

/// Forms nested inside one another at most: text deeper than this is not
/// found, as an editor that cannot find it says so by leaving it.
const MAX_DEPTH: usize = 12;
/// Forms walked for one page at most.
const MAX_FORMS: usize = 2_000;
/// Operations followed for one page at most, those of a form counted each
/// time it is drawn.
const MAX_STEPS: usize = 4_000_000;
/// Operations and operands kept from the page's streams together: some
/// 100 MB at most. Paths, which are most of a large drawing, are not kept.
const MAX_KEPT: usize = 1 << 21;
/// Decoded bytes of all the forms of one page together.
const MAX_FORM_BYTES: usize = 128 << 20;
/// `gs` operators remembered as in effect at once.
const MAX_GENERAL: usize = 64;
/// Show operators listed for one page at most, ten times those of the
/// densest page: a form of thousands may be drawn thousands of times.
const MAX_RUNS: usize = 500_000;
/// Pictures of one page kept at most: a scan may be cut into hundreds of
/// strips.
const MAX_PICTURES: usize = 1_000;
/// Marked-content sequences one inside the other at most, in one stream: a
/// run in deeper ones is taken for one in the last of these.
const MAX_NESTED: usize = 64;
/// Runs of about one size looked at to find those in one box: a line has
/// hundreds, and on a made-up page of tens of thousands of lines, each over
/// all the others, every one of them would be asked about every one.
pub(crate) const MAX_LOOKED_AT: usize = 4_096;
/// What is painted no more strongly than this cannot be seen.
pub(crate) const UNSEEN: f32 = 0.02;
/// The blend modes a state lists at most, and the longest name of one, in
/// bytes: each state keeps its own, and a file can have tens of thousands.
const MAX_BLENDS: usize = 32;
const LONGEST_NAME: usize = 127;
/// What names of our own begin with in a page's resources: a form's copy, a
/// graphics state, a colour space, a pattern and a font brought from a form.
pub(crate) const FORM: &str = "ZF";

/// An operation of one of the page's streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct At {
    pub stream: usize,
    pub op: usize,
}

/// A content stream's bytes and the operations of it that matter to text.
pub(crate) struct Lexed {
    pub bytes: Vec<u8>,
    pub ops: Vec<Op>,
    /// Its paths that may paint lines under words, in order.
    pub paths: Vec<Path>,
    /// Those that may be the letters of the text after them, in order.
    pub outlines: Vec<Outlines>,
    /// How many of the operations stand before the last path that is filled.
    filled: Option<usize>,
}

/// A stream the page draws: its own content (the first), or a form's, once
/// for each time the form is drawn.
pub(crate) struct Source {
    pub text: Rc<Lexed>,
    /// Its resource dictionaries in lookup order: the nearest first.
    pub resources: Vec<Rc<Dictionary>>,
    /// The `Do` that draws the form, and the form.
    pub from: Option<(At, ObjectId)>,
    /// The transform its content starts under, to the page's user space: a
    /// pattern stands in this space, whatever is transformed after.
    pub base: Matrix,
}

/// The state a run is painted under, but for the transform.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Ink {
    /// The state where the nearest transparency group round it is drawn: a
    /// group starts again from full strength, and is painted as one with
    /// what was in effect outside it.
    pub outside: Option<Rc<Ink>>,
    /// `gs`, `w`, `J`, `j`, `M`, `d`, `ri` and `i` in effect, oldest first.
    pub general: Rc<Vec<At>>,
    /// What its `gs` come to: how strongly it paints, but for what is outside
    /// its group. Kept as they are read: a page can have each of thousands of
    /// letters under hundreds of them.
    pub own: Rc<Strength>,
    /// The transform in effect where `gs` put on the soft mask it is seen
    /// through: the mask stands in that space.
    pub mask: Option<Matrix>,
    /// Whether the last `gs` that said anything of a mask put one on.
    pub masked: bool,
    /// The operators that chose the fill's colour space and its colour.
    pub fill: [Option<At>; 2],
    pub stroke: [Option<At>; 2],
    /// `Tc`, `Tw`, `Tz`, `Ts`, `Tr` and `TL`.
    pub char_spacing: f32,
    pub word_spacing: f32,
    pub stretch: f32,
    pub rise: f32,
    pub mode: i64,
    pub leading: f32,
    /// The font's name, the stream whose resources it is named in, and the
    /// size `Tf` gave it.
    pub font: Rc<[u8]>,
    pub font_from: usize,
    pub size: f32,
}

impl Default for Ink {
    fn default() -> Self {
        Self {
            outside: None,
            general: Rc::default(),
            own: Rc::default(),
            mask: None,
            masked: false,
            fill: [None; 2],
            stroke: [None; 2],
            char_spacing: 0.0,
            word_spacing: 0.0,
            stretch: 100.0,
            rise: 0.0,
            mode: 0,
            leading: 0.0,
            font: Rc::default(),
            font_from: 0,
            size: 0.0,
        }
    }
}

impl Ink {
    /// Drawn, but not seen: the text layer of a scan, or letters that only
    /// clip what is painted through them.
    pub fn hidden(&self) -> bool {
        matches!(self.mode, 3 | 7)
    }

    /// The letters' outlines are drawn too.
    pub fn strokes(&self) -> bool {
        matches!(self.mode, 1 | 2 | 5 | 6)
    }

    /// The letters are filled, as most are.
    pub fn fills(&self) -> bool {
        !matches!(self.mode, 1 | 3 | 5 | 7)
    }
}

/// How strongly something is painted, and how it mixes with what it is
/// painted on; `None` where it simply covers it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Strength {
    pub fill: f32,
    pub stroke: f32,
    pub blend: Option<Object>,
}

impl Default for Strength {
    fn default() -> Self {
        Self {
            fill: 1.0,
            stroke: 1.0,
            blend: None,
        }
    }
}

impl Strength {
    /// What it is once `gs` has put on `state`.
    fn after(&self, doc: &lopdf::Document, state: &Dictionary) -> Strength {
        let held = |key: &[u8]| state.get(key).ok().map(|v| resolve(doc, v));
        let share = |key: &[u8]| (held(key)?.as_float().ok()).map(|v: f32| v.clamp(0.0, 1.0));
        Strength {
            fill: share(b"ca").unwrap_or(self.fill),
            stroke: share(b"CA").unwrap_or(self.stroke),
            blend: match held(b"BM") {
                Some(blend) => Some(blend).filter(|blend| mixes(blend)).cloned(),
                None => self.blend.clone(),
            },
        }
    }
}

/// Whether a blend mode is one that mixes: its name, or a list of names of
/// which the first known one counts, and not that it covers what is under it.
fn mixes(blend: &Object) -> bool {
    let name = |of: &Object| matches!(of, Object::Name(name) if name.len() <= LONGEST_NAME);
    match blend {
        Object::Name(covers) if covers == b"Normal" || covers == b"Compatible" => false,
        Object::Array(names) => names.len() <= MAX_BLENDS && names.iter().all(name),
        one => name(one),
    }
}

/// One show operator, placed on the page.
#[derive(Debug, Clone)]
pub(crate) struct Run {
    pub at: At,
    /// Where it starts, in the page's user space: for a run that carries on
    /// from the one before it, where that one's line starts.
    pub x: f32,
    pub y: f32,
    /// Its size in page units.
    pub size: f32,
    /// The text line's matrix, and the transform it is drawn under: together
    /// they take text space to the page's user space.
    pub line: Matrix,
    pub ctm: Matrix,
    /// The first run of its line: itself when an operator placed it, else
    /// the run whose line it carries on. They move together or not at all,
    /// since the pen ties them.
    pub lead: usize,
    pub ink: Rc<Ink>,
    /// The innermost marked-content sequence it is in, one round the form it
    /// is drawn in when it is in none of the form's own.
    pub inside: Option<usize>,
    /// The block of added text it belongs to.
    pub block: Option<u32>,
    /// What its words are seen as, when they are unseen themselves
    /// (`word_shapes`).
    pub shape: Option<usize>,
}

/// A marked-content sequence.
#[derive(Debug, Clone)]
pub(crate) struct Sequence {
    pub open: At,
    /// The one it is in, which stands before it in the page's list: for the
    /// outermost of a form's, one round the form.
    pub parent: Option<usize>,
}

/// A block of text of its own (`blocks`), as it stands in the content.
#[derive(Debug, Clone)]
pub(crate) struct Block {
    pub id: u32,
    pub layout: Layout,
    /// Where it is when it stands whole, as it was written; `None` when
    /// something else has rewritten it since.
    pub whole: Option<Whole>,
}

#[derive(Debug, Clone)]
pub(crate) struct Whole {
    /// From its `BDC` to the end of its `EMC`.
    pub range: Range<usize>,
    /// Its own `cm`, and the matrix that gives.
    pub cm: Range<usize>,
    pub matrix: Matrix,
    /// The transform it stands under.
    pub base: Matrix,
}

/// A page's text as it is drawn.
pub(crate) struct PageText {
    pub sources: Vec<Source>,
    pub runs: Vec<Run>,
    pub sequences: Vec<Sequence>,
    pub blocks: Vec<Block>,
    /// The thin lines drawn beside the text.
    pub rules: Rules,
    /// What is drawn in place of words that are unseen.
    pub shapes: WordShapes,
    /// The pictures drawn: how many runs came before each, and the transform
    /// from the page's user space to the square it fills.
    pictures: Vec<(usize, Matrix)>,
    /// Whether a form of the page draws itself, by way of others or not.
    looped: bool,
    together: OnceCell<Together>,
    by_block: OnceCell<HashMap<u32, Vec<usize>>>,
    placed: OnceCell<Vec<Placed>>,
}

/// The runs of about one size, by where they start on the page as shown.
struct Placed {
    /// They are at least half as large as this, and not as large.
    under: f32,
    /// Where each starts, y first, from the top down.
    runs: Vec<(f32, f32, usize)>,
}

/// Which runs go together, found out once for all of a page's paragraphs.
struct Together {
    /// The runs of each line, by the one that starts it.
    line: HashMap<usize, Vec<usize>>,
    /// By the same, the sequences that say what runs of it stand for; and
    /// the lines each of those has runs of.
    said_in: HashMap<usize, BTreeSet<usize>>,
    lines_of: HashMap<usize, BTreeSet<usize>>,
}

pub(crate) fn resolve<'a>(doc: &'a lopdf::Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        other => other,
    }
}

fn matters(op: &Op) -> bool {
    matches!(
        op.operator.as_slice(),
        b"q" | b"Q"
            | b"cm"
            | b"BT"
            | b"ET"
            | b"Tf"
            | b"Tc"
            | b"Tw"
            | b"Tz"
            | b"TL"
            | b"Ts"
            | b"Tr"
            | b"Td"
            | b"TD"
            | b"Tm"
            | b"T*"
            | b"Tj"
            | b"TJ"
            | b"'"
            | b"\""
            | b"g"
            | b"rg"
            | b"k"
            | b"cs"
            | b"sc"
            | b"scn"
            | b"G"
            | b"RG"
            | b"K"
            | b"CS"
            | b"SC"
            | b"SCN"
            | b"gs"
            | b"w"
            | b"J"
            | b"j"
            | b"M"
            | b"d"
            | b"ri"
            | b"i"
            | b"BMC"
            | b"BDC"
            | b"EMC"
            | b"Do"
    )
}

/// `bytes` with its operations, `kept` counting what is kept of all.
fn read(bytes: Vec<u8>, kept: &mut usize) -> Result<Lexed> {
    let mut ops: Vec<Op> = vec![];
    let mut paths = Paths::default();
    let mut outlines = OutlineReader::default();
    for op in crate::lex::ops(&bytes) {
        paths.read(&op, ops.len());
        outlines.read(&op, ops.len());
        if !matters(&op) {
            continue;
        }
        *kept += 1 + op.operands.len();
        if *kept > MAX_KEPT {
            return Err(Error::Edit("the page's content is too long to edit".into()));
        }
        ops.push(op);
    }
    Ok(Lexed {
        bytes,
        ops,
        paths: paths.found,
        outlines: outlines.found,
        filled: outlines.filled,
    })
}

fn translate(x: f32, y: f32) -> Matrix {
    Matrix([1.0, 0.0, 0.0, 1.0, x, y])
}

/// The walk: what `q` saves, and what has been read so far.
pub(crate) struct Walk<'a> {
    pub pdf: &'a PdfDocument,
    pub out: PageText,
    pub forms: HashMap<ObjectId, Option<Rc<Lexed>>>,
    pub drawing: Vec<ObjectId>,
    pub forms_left: usize,
    pub steps_left: usize,
    pub bytes_left: usize,
    pub kept: usize,
    /// The state of the last path filled in the form that is followed.
    pub filled: Option<Rc<Ink>>,
    /// The forms that were painted through a mask.
    pub masked: Vec<Masked>,
}

impl PageText {
    pub fn read(pdf: &PdfDocument, page_index: usize) -> Result<PageText> {
        let content = pdf.page_content(pdf.page_id(page_index)?)?;
        PageText::of(pdf, page_index, content)
    }

    /// The same for an edit: refused when the page was not read whole.
    pub fn read_to_change(pdf: &PdfDocument, page_index: usize) -> Result<PageText> {
        PageText::of(pdf, page_index, pdf.content_to_change(page_index)?)
    }

    fn of(pdf: &PdfDocument, page_index: usize, content: Vec<u8>) -> Result<PageText> {
        let page_id = pdf.page_id(page_index)?;
        let mut kept = 0;
        let text = Rc::new(read(content, &mut kept)?);
        let resources = pdf
            .page_resources(page_id)
            .map(|r| vec![Rc::new(r.clone())])
            .unwrap_or_default();
        let mut walk = Walk {
            pdf,
            out: PageText::of_source(Source {
                text,
                resources,
                from: None,
                base: Matrix::IDENTITY,
            }),
            forms: HashMap::new(),
            drawing: vec![],
            forms_left: MAX_FORMS,
            steps_left: MAX_STEPS,
            bytes_left: MAX_FORM_BYTES,
            kept,
            filled: None,
            masked: vec![],
        };
        walk.stream(0, Matrix::IDENTITY, Rc::new(Ink::default()), 0, None);
        walk.tie_masked();
        let mut out = walk.out;
        (out.rules).without_words(&out.sources, &out.shapes.begin_at());
        out.keep_whole_blocks();
        Ok(out)
    }

    /// A text of which nothing is read yet.
    pub fn of_source(source: Source) -> PageText {
        PageText {
            sources: vec![source],
            runs: vec![],
            sequences: vec![],
            blocks: vec![],
            rules: Rules::default(),
            shapes: WordShapes::default(),
            pictures: vec![],
            looped: false,
            together: OnceCell::new(),
            by_block: OnceCell::new(),
            placed: OnceCell::new(),
        }
    }

    /// A block found in more than one place, or not as it was written, is
    /// not whole: it is edited run by run.
    fn keep_whole_blocks(&mut self) {
        let mut places: HashMap<u32, usize> = HashMap::new();
        for block in &self.blocks {
            *places.entry(block.id).or_default() += 1;
        }
        // The first of each number, `places` keeping those still to come.
        self.blocks
            .retain_mut(|block| match places.remove(&block.id) {
                Some(1) => true,
                Some(_) => {
                    block.whole = None;
                    true
                }
                None => false,
            });
    }

    pub fn op(&self, at: At) -> Option<&Op> {
        self.sources.get(at.stream)?.text.ops.get(at.op)
    }

    /// The bytes of an operation.
    pub fn bytes(&self, at: At) -> &[u8] {
        self.op(at)
            .and_then(|op| {
                self.sources[at.stream]
                    .text
                    .bytes
                    .get(op.range.start..op.range.end)
            })
            .unwrap_or(&[])
    }

    /// What `name` stands for in a stream's resources, as it is written
    /// there: a reference where the file has one.
    pub fn find<'a>(
        &'a self,
        doc: &'a lopdf::Document,
        stream: usize,
        category: &[u8],
        name: &[u8],
    ) -> Option<&'a Object> {
        self.sources.get(stream)?.resources.iter().find_map(|r| {
            let group = resolve(doc, r.get(category).ok()?).as_dict().ok()?;
            group.get(name).ok()
        })
    }

    /// The graphics state a `gs` names.
    pub fn state<'a>(&'a self, doc: &'a lopdf::Document, at: At) -> Option<&'a Dictionary> {
        let name = self.op(at).filter(|op| op.is("gs"))?.name(0)?;
        resolve(doc, self.find(doc, at.stream, b"ExtGState", name)?)
            .as_dict()
            .ok()
    }

    /// How strongly a run is painted. A transparency group is painted as one
    /// with the strength outside it, and what is in it starts again from
    /// full.
    pub fn strength(&self, ink: &Ink) -> Strength {
        let mut own = (*ink.own).clone();
        if let Some(outside) = &ink.outside {
            let outer = self.strength(outside);
            own.fill *= outer.fill;
            own.stroke *= outer.fill;
            own.blend = own.blend.or(outer.blend);
        }
        own
    }

    /// Whether what is painted so is drawn, but not seen: in a text that is
    /// there to be read by programs, or in nothing at all. Google Docs draws
    /// slanted words as shapes where a font has no slanted face, and lays the
    /// words over them in no strength (`/ca 0`), to be found and copied.
    pub fn hidden(&self, ink: &Ink) -> bool {
        if ink.hidden() {
            return true;
        }
        let mut outer = 1.0;
        let mut outside = ink.outside.as_ref();
        while let Some(ink) = outside {
            (outer, outside) = (outer * ink.own.fill, ink.outside.as_ref());
        }
        let seen = |share: f32| share * outer > UNSEEN;
        !(ink.fills() && seen(ink.own.fill) || ink.strokes() && seen(ink.own.stroke))
    }

    /// How thick the lines are that letters are outlined with in a state,
    /// under `ctm`, in page units.
    pub fn outline_of(&self, doc: &lopdf::Document, ink: &Ink, ctm: Matrix) -> f32 {
        let set = |at: &At| -> Option<f32> {
            let op = self.op(*at)?;
            if op.is("w") {
                return op.number(0);
            }
            resolve(doc, self.state(doc, *at)?.get(b"LW").ok()?)
                .as_float()
                .ok()
        };
        let width = ink.general.iter().rev().find_map(set);
        width.unwrap_or(1.0) * ctm.scale()
    }

    /// The properties of a marked-content sequence, written in place or
    /// named in the stream's resources.
    pub fn properties<'a>(
        &'a self,
        doc: &'a lopdf::Document,
        sequence: usize,
    ) -> Option<Cow<'a, Dictionary>> {
        let at = self.sequences.get(sequence)?.open;
        properties(self, doc, at)
    }

    /// The runs that start in a box of the page as it is shown — its left
    /// edge, top, width and height — with the reach an edit has always had:
    /// a run belongs to the box when its origin is inside, with a small
    /// tolerance so a baseline sitting exactly on an edge still counts, and
    /// more below. The box's bottom is the last line's baseline plus a
    /// little, and Chrome sets some Arabic glyphs as runs of their own,
    /// lowered by the font's positioning, which left two letters of a
    /// replaced heading on the page. Half a size below still stops well
    /// short of the next line, whose baseline is at least a leading down.
    ///
    /// Of the runs of about one size `most` are looked at.
    pub fn starting_in(
        &self,
        frame: &crate::frame::Frame,
        (left, top, width, height): (f32, f32, f32, f32),
        most: usize,
    ) -> Vec<usize> {
        let (right, bottom) = (left + width, top + height);
        let reach = |size: f32| (0.2 * size, 0.5 * size);
        let mut out = vec![];
        for placed in self.placed(frame) {
            let (pad, below) = reach(placed.under);
            let first = placed.runs.partition_point(|(y, ..)| *y < top - pad);
            let near = placed.runs[first..].iter().take(most);
            for (y, x, k) in near.take_while(|(y, ..)| *y <= bottom + below) {
                let (pad, below) = reach(self.runs[*k].size.max(1.0));
                let across = *x >= left - pad && *x <= right + pad;
                if across && *y >= top - pad && *y <= bottom + below {
                    out.push(*k);
                }
            }
        }
        out.sort_unstable();
        out
    }

    fn placed(&self, frame: &crate::frame::Frame) -> &[Placed] {
        self.placed.get_or_init(|| {
            let mut sizes: BTreeMap<i32, Vec<(f32, f32, usize)>> = BTreeMap::new();
            for (k, run) in self.runs.iter().enumerate() {
                let (x, y) = frame.shown(run.x, run.y);
                let size = run.size.max(1.0).log2().floor();
                if [x, y, size].iter().all(|v| v.is_finite()) {
                    sizes.entry(size as i32).or_default().push((y, x, k));
                }
            }
            let sorted = sizes.into_iter().map(|(size, mut runs)| {
                runs.sort_by(|a, b| a.0.total_cmp(&b.0));
                let under = 2.0f32.powi(size + 1);
                Placed { under, runs }
            });
            sorted.collect()
        })
    }

    /// The page's own runs in a box: runs that carry on a line go with the
    /// run that starts it, and text of a block is not the page's.
    pub fn within(
        &self,
        doc: &lopdf::Document,
        frame: &crate::frame::Frame,
        area: (f32, f32, f32, f32),
        most: usize,
    ) -> Vec<usize> {
        let starts = |k: &usize| self.runs[*k].lead == *k && self.runs[*k].block.is_none();
        let found = self.starting_in(frame, area, most);
        self.lines_of(&self.together(doc).line, found.iter().filter(|k| starts(k)))
    }

    /// The runs an edit is about.
    pub fn held(
        &self,
        doc: &lopdf::Document,
        frame: &crate::frame::Frame,
        held: &Held,
    ) -> Vec<usize> {
        match held {
            Held::Block(id) => self.of_block(*id),
            Held::Box(area) => self.within(doc, frame, *area, usize::MAX),
            Held::Runs(leads) => self.led_by(doc, leads),
        }
    }

    /// The runs a paragraph is looked at by, to say what it is set in: of
    /// those that start in its box `MAX_LOOKED_AT` at most, and without
    /// those that only go with it because one text stands for both. Every
    /// paragraph of a page is asked about, and a file can tie them all.
    pub fn looked_at(
        &self,
        doc: &lopdf::Document,
        frame: &crate::frame::Frame,
        held: &Held,
    ) -> Vec<usize> {
        match held {
            Held::Block(id) => self.of_block(*id),
            Held::Box(area) => self.within(doc, frame, *area, MAX_LOOKED_AT),
            Held::Runs(leads) => self.lines_of(&self.together(doc).line, leads.iter()),
        }
    }

    /// Whether each of these runs starts where a picture is drawn after it.
    /// It may be seen all the same: the picture may be clipped to a part of
    /// itself, or let what is under it through.
    pub fn under_a_picture(&self, runs: &[usize]) -> bool {
        let under = |k: &usize| {
            let run = &self.runs[*k];
            let later = self.pictures.partition_point(|(before, _)| before <= k);
            self.pictures[later..].iter().any(|(_, to_square)| {
                let (x, y) = to_square.apply(run.x, run.y);
                (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)
            })
        };
        !runs.is_empty() && runs.iter().all(under)
    }

    /// The runs of the page's own lines that `leads` start.
    fn lines_of<'a>(
        &self,
        line: &HashMap<usize, Vec<usize>>,
        leads: impl Iterator<Item = &'a usize>,
    ) -> Vec<usize> {
        let mut out: Vec<usize> = leads
            .filter_map(|lead| line.get(lead))
            .flatten()
            .copied()
            .filter(|&k| self.runs[k].block.is_none())
            .collect();
        out.sort_unstable();
        out
    }

    fn together(&self, doc: &lopdf::Document) -> &Together {
        self.together.get_or_init(|| {
            // The outermost sequence round each that says what it says: one
            // stands before those in it.
            let mut says: Vec<Option<usize>> = Vec::with_capacity(self.sequences.len());
            for (s, sequence) in self.sequences.iter().enumerate() {
                let round = sequence.parent.and_then(|p| says.get(p).copied().flatten());
                says.push(round.or_else(|| {
                    self.properties(doc, s)
                        .is_some_and(|p| p.has(b"ActualText"))
                        .then_some(s)
                }));
            }
            let mut out = Together {
                line: HashMap::new(),
                said_in: HashMap::new(),
                lines_of: HashMap::new(),
            };
            for (k, run) in self.runs.iter().enumerate() {
                out.line.entry(run.lead).or_default().push(k);
                if let Some(text) = run.inside.and_then(|s| says[s]) {
                    out.said_in.entry(run.lead).or_default().insert(text);
                    out.lines_of.entry(text).or_default().insert(run.lead);
                }
            }
            out
        })
    }

    /// The runs of the page's own text whose lines `leads` start. Runs that
    /// stand for one text together (`/ActualText`) go together.
    fn led_by(&self, doc: &lopdf::Document, leads: &[usize]) -> Vec<usize> {
        let together = self.together(doc);
        let (mut taken, mut said) = (BTreeSet::new(), BTreeSet::new());
        let mut next: Vec<usize> = leads.to_vec();
        while let Some(lead) = next.pop() {
            if !taken.insert(lead) {
                continue;
            }
            for text in together.said_in.get(&lead).into_iter().flatten() {
                if said.insert(*text) {
                    next.extend(together.lines_of.get(text).into_iter().flatten());
                }
            }
        }
        self.lines_of(&together.line, taken.iter())
    }

    /// The runs of the block `id`.
    pub fn of_block(&self, id: u32) -> Vec<usize> {
        let by_block = self.by_block.get_or_init(|| {
            let mut out: HashMap<u32, Vec<usize>> = HashMap::new();
            for (k, run) in self.runs.iter().enumerate() {
                if let Some(id) = run.block {
                    out.entry(id).or_default().push(k);
                }
            }
            out
        });
        by_block.get(&id).cloned().unwrap_or_default()
    }
}

fn properties<'a>(
    page: &'a PageText,
    doc: &'a lopdf::Document,
    at: At,
) -> Option<Cow<'a, Dictionary>> {
    let op = page.op(at).filter(|op| op.is("BDC"))?;
    if let Some(name) = op.name(1) {
        let found = page.find(doc, at.stream, b"Properties", name)?;
        return resolve(doc, found).as_dict().ok().map(Cow::Borrowed);
    }
    let (_, range) = op.operands.get(1)?;
    let bytes = page.sources[at.stream].text.bytes.get(range.clone())?;
    crate::lex::dictionary(bytes).map(Cow::Owned)
}

impl Walk<'_> {
    /// Follows the stream `stream`, drawn under `ctm` with the state `ink`,
    /// in the sequence `round`.
    pub fn stream(
        &mut self,
        stream: usize,
        ctm: Matrix,
        ink: Rc<Ink>,
        depth: usize,
        round: Option<usize>,
    ) {
        let text = self.out.sources[stream].text.clone();
        let (mut ctm, mut ink) = (ctm, ink);
        let mut saved: Vec<(Matrix, Rc<Ink>)> = vec![];
        let mut line = Matrix::IDENTITY;
        let mut sequences: Vec<usize> = vec![];
        // Those deeper than are followed: counted, so that each ends where
        // it does.
        let mut deeper = 0usize;
        // The run whose line the next one carries on, until something
        // places it.
        let mut lead: Option<usize> = None;
        // The block being read (the page's own content only), and where in
        // `saved` it began.
        let mut block: Option<(usize, u32)> = None;
        let mut paths = text.paths.iter().enumerate().peekable();
        let mut outlines = text.outlines.iter().peekable();
        // The path painted right before the text that is open, or is next.
        let mut before: Option<Before> = None;
        for (n, op) in text.ops.iter().enumerate() {
            if self.steps_left == 0 {
                return;
            }
            self.steps_left -= 1;
            while let Some((number, path)) = paths.next_if(|(_, path)| path.before <= n) {
                self.lines(stream, number, path, (ctm, &ink, block));
            }
            while let Some(path) = outlines.next_if(|path| path.before <= n) {
                before = Some(Before::new(stream, path, ctm, ink.clone()));
            }
            if text.filled == Some(n) {
                self.filled = Some(ink.clone());
            }
            let at = At { stream, op: n };
            let number = |k: usize| op.number(k).filter(|v| v.is_finite());
            match op.operator.as_slice() {
                b"q" => saved.push((ctm, ink.clone())),
                b"Q" => {
                    if let Some(state) = saved.pop() {
                        (ctm, ink) = state;
                    }
                }
                b"cm" => {
                    if let Some(m) = op.matrix() {
                        ctm = Matrix(m).then(ctm);
                    }
                }
                b"BT" => {
                    line = Matrix::IDENTITY;
                    lead = None;
                    before = before.filter(|before| before.path.text == n);
                }
                b"Tf" => {
                    let ink = Rc::make_mut(&mut ink);
                    if let Some(name) = op.name(0) {
                        ink.font = name.into();
                        ink.font_from = stream;
                    }
                    ink.size = number(1).unwrap_or(ink.size);
                }
                b"Tc" => set(&mut ink, number(0), |ink, v| ink.char_spacing = v),
                b"Tw" => set(&mut ink, number(0), |ink, v| ink.word_spacing = v),
                b"Tz" => set(&mut ink, number(0), |ink, v| ink.stretch = v),
                b"TL" => set(&mut ink, number(0), |ink, v| ink.leading = v),
                b"Ts" => set(&mut ink, number(0), |ink, v| ink.rise = v),
                b"Tr" => set(&mut ink, number(0), |ink, v| ink.mode = v as i64),
                b"Td" | b"TD" => {
                    if let (Some(x), Some(y)) = (number(0), number(1)) {
                        if op.is("TD") {
                            Rc::make_mut(&mut ink).leading = -y;
                        }
                        line = translate(x, y).then(line);
                        lead = None;
                    }
                }
                b"Tm" => {
                    if let Some(m) = op.matrix() {
                        line = Matrix(m);
                        lead = None;
                    }
                }
                b"T*" => {
                    line = translate(0.0, -ink.leading).then(line);
                    lead = None;
                }
                b"Tj" | b"TJ" | b"'" | b"\"" => {
                    if op.is("\"") {
                        let (word, char) = (number(0), number(1));
                        set(&mut ink, word, |ink, v| ink.word_spacing = v);
                        set(&mut ink, char, |ink, v| ink.char_spacing = v);
                    }
                    if op.is("'") || op.is("\"") {
                        line = translate(0.0, -ink.leading).then(line);
                        lead = None;
                    }
                    let whole = line.then(ctm);
                    let (x, y) = whole.apply(0.0, 0.0);
                    let me = self.out.runs.len();
                    if me >= MAX_RUNS {
                        self.steps_left = 0;
                        return;
                    }
                    let lead = *lead.get_or_insert(me);
                    let mut run = Run {
                        at,
                        x,
                        y,
                        size: (ink.size * whole.scale()).abs(),
                        line,
                        ctm,
                        lead,
                        ink: ink.clone(),
                        inside: sequences.last().copied().or(round),
                        block: block.map(|(_, id)| id),
                        shape: None,
                    };
                    if let Some(before) = &mut before {
                        run.shape = self.shape_of(before, &run);
                    }
                    self.out.runs.push(run);
                }
                b"g" | b"rg" | b"k" => Rc::make_mut(&mut ink).fill = [None, Some(at)],
                b"cs" => Rc::make_mut(&mut ink).fill = [Some(at), None],
                b"sc" | b"scn" => Rc::make_mut(&mut ink).fill[1] = Some(at),
                b"G" | b"RG" | b"K" => Rc::make_mut(&mut ink).stroke = [None, Some(at)],
                b"CS" => Rc::make_mut(&mut ink).stroke = [Some(at), None],
                b"SC" | b"SCN" => Rc::make_mut(&mut ink).stroke[1] = Some(at),
                b"gs" | b"w" | b"J" | b"j" | b"M" | b"d" | b"ri" | b"i" => {
                    self.general(&mut ink, at, ctm)
                }
                b"BMC" | b"BDC" if sequences.len() >= MAX_NESTED => deeper += 1,
                b"BMC" | b"BDC" => {
                    let index = self.out.sequences.len();
                    self.out.sequences.push(Sequence {
                        open: at,
                        parent: sequences.last().copied().or(round),
                    });
                    sequences.push(index);
                    if stream == 0 && block.is_none() && op.name(0) == Some(TAG) {
                        block = self.open_block(at, ctm).map(|id| (index, id));
                    }
                }
                b"EMC" if deeper > 0 => deeper -= 1,
                b"EMC" => {
                    let closed = sequences.pop();
                    if block.is_some_and(|(sequence, _)| Some(sequence) == closed) {
                        block = None;
                    }
                }
                b"Do" => {
                    if let Some(name) = op.name(0) {
                        let drawn = Drawn {
                            ctm,
                            ink: ink.clone(),
                            block: block.map(|(_, id)| id),
                            inside: sequences.last().copied().or(round),
                        };
                        self.filled = None;
                        self.form(at, name, drawn, depth);
                        self.painted_masked(at, ctm, &ink);
                    }
                }
                _ => {}
            }
        }
        for (number, path) in paths {
            self.lines(stream, number, path, (ctm, &ink, block));
        }
        if text.filled == Some(text.ops.len()) {
            self.filled = Some(ink);
        }
    }

    /// A path of the stream `stream` that may be lines, painted now.
    fn lines(
        &mut self,
        stream: usize,
        number: usize,
        path: &Path,
        (ctm, ink, block): (Matrix, &Rc<Ink>, Option<(usize, u32)>),
    ) {
        let painted = Painted {
            ctm,
            ink,
            block: block.map(|(_, id)| id),
            after: self.out.runs.len(),
        };
        self.out.rules.meet(stream, number, path, &painted);
    }

    /// A general graphics-state operator: it stands in for the one of its
    /// kind before it. Of `gs`, the one that named the same state.
    fn general(&mut self, ink: &mut Rc<Ink>, at: At, ctm: Matrix) {
        let page = &self.out;
        let Some(op) = page.op(at) else { return };
        let doc = &self.pdf.doc;
        let state = page.state(doc, at);
        let masked = state
            .and_then(|state| state.get(b"SMask").ok())
            .map(|mask| resolve(doc, mask).as_dict().is_ok());
        let same = |other: &At| {
            page.op(*other).is_some_and(|o| {
                o.operator == op.operator
                    && (!op.is("gs") || (o.name(0) == op.name(0) && other.stream == at.stream))
            })
        };
        let ink = Rc::make_mut(ink);
        if let Some(masked) = masked {
            (ink.mask, ink.masked) = (masked.then_some(ctm), masked);
        }
        if let Some(own) = state.map(|state| ink.own.after(doc, state)) {
            if own != *ink.own {
                ink.own = Rc::new(own);
            }
        }
        let general = Rc::make_mut(&mut ink.general);
        general.retain(|other| !same(other));
        if general.len() >= MAX_GENERAL {
            general.remove(0);
        }
        general.push(at);
    }

    /// The block a `/WarraqText` sequence opens, as its properties and the
    /// operations after it say.
    fn open_block(&mut self, at: At, ctm: Matrix) -> Option<u32> {
        let properties = properties(&self.out, &self.pdf.doc, at)?;
        let id = u32::try_from(properties.get(b"Id").ok()?.as_i64().ok()?).ok()?;
        let layout = Layout::read(&properties);
        let whole = whole_block(&self.out.sources[0].text, at.op, ctm);
        self.out.blocks.push(Block { id, layout, whole });
        Some(id)
    }

    /// Follows the form a `Do` draws.
    fn form(&mut self, at: At, name: &[u8], drawn: Drawn, depth: usize) {
        let doc = &self.pdf.doc;
        let found = self.out.find(doc, at.stream, b"XObject", name).cloned();
        let Some(Object::Reference(id)) = found else {
            return;
        };
        let Ok(form) = doc.get_object(id).and_then(Object::as_stream) else {
            return;
        };
        match form.dict.get(b"Subtype").and_then(Object::as_name) {
            Ok(b"Form") => {}
            Ok(b"Image") if self.out.pictures.len() < MAX_PICTURES => {
                let before = self.out.runs.len();
                (self.out.pictures).extend(drawn.ctm.invert().map(|to_square| (before, to_square)));
                return;
            }
            _ => return,
        }
        if self.drawing.contains(&id) {
            self.out.looped = true;
            return;
        }
        if depth >= MAX_DEPTH || self.forms_left == 0 {
            return;
        }
        self.forms_left -= 1;
        let Some(mut source) = self.source_of(form, id, at.stream) else {
            return;
        };
        let group = form
            .dict
            .get(b"Group")
            .ok()
            .and_then(|g| resolve(doc, g).as_dict().ok())
            .is_some_and(|g| {
                g.get(b"S").and_then(Object::as_name).ok() == Some(b"Transparency".as_slice())
            });
        let mut inner = drawn.ink.clone();
        if group {
            let inside = Rc::make_mut(&mut inner);
            inside.outside = Some(drawn.ink);
            inside.general = Rc::default();
            inside.own = Rc::default();
            (inside.mask, inside.masked) = (None, false);
        }
        let base = source.base.then(drawn.ctm);
        (source.from, source.base) = (Some((at, id)), base);
        let stream = self.out.sources.len();
        self.out.sources.push(source);
        self.drawing.push(id);
        let first = (self.out.runs.len(), self.out.rules.all.len());
        self.stream(stream, base, inner, depth + 1, drawn.inside);
        self.drawing.pop();
        if drawn.block.is_some() {
            for run in &mut self.out.runs[first.0..] {
                run.block = drawn.block;
            }
            for rule in self.out.rules.all.iter_mut().skip(first.1) {
                rule.block = drawn.block;
            }
        }
    }

    /// A form's content with what it names, drawn by the stream `stream`, and
    /// the space it stands in there.
    pub fn source_of(
        &mut self,
        form: &lopdf::Stream,
        id: ObjectId,
        stream: usize,
    ) -> Option<Source> {
        let doc = &self.pdf.doc;
        let text = match self.forms.get(&id) {
            Some(text) => text.clone(),
            None => {
                let text = form
                    .decompressed_content_with_limit(self.bytes_left)
                    .ok()
                    .and_then(|bytes| {
                        self.bytes_left = self.bytes_left.saturating_sub(bytes.len());
                        read(bytes, &mut self.kept).ok()
                    })
                    .map(Rc::new);
                self.forms.insert(id, text.clone());
                text
            }
        };
        let base = form
            .dict
            .get(b"Matrix")
            .ok()
            .and_then(|m| resolve(doc, m).as_array().ok())
            .map(|m| {
                m.iter()
                    .filter_map(|v| v.as_float().ok())
                    .filter(|v| v.is_finite())
                    .collect::<Vec<f32>>()
            })
            .and_then(|m| <[f32; 6]>::try_from(m).ok())
            .map_or(Matrix::IDENTITY, Matrix);
        let mut resources = self.out.sources.get(stream)?.resources.clone();
        if let Some(own) = form
            .dict
            .get(b"Resources")
            .ok()
            .and_then(|r| resolve(doc, r).as_dict().ok())
        {
            resources.insert(0, Rc::new(own.clone()));
        }
        Some(Source {
            text: text?,
            resources,
            from: None,
            base,
        })
    }
}

/// What is in effect where a form is drawn: the transform, the state, and
/// the block and the innermost sequence it is drawn in.
struct Drawn {
    ctm: Matrix,
    ink: Rc<Ink>,
    block: Option<u32>,
    inside: Option<usize>,
}

fn set(ink: &mut Rc<Ink>, value: Option<f32>, change: impl FnOnce(&mut Ink, f32)) {
    if let Some(v) = value {
        change(Rc::make_mut(ink), v);
    }
}

/// A block as `blocks` writes one, from its `BDC` at `open`: a `q` with the
/// block's `cm` first in it, everything inside balanced, its `Q`, its `EMC`.
fn whole_block(text: &Lexed, open: usize, base: Matrix) -> Option<Whole> {
    let ops = &text.ops;
    if !ops.get(open + 1)?.is("q") {
        return None;
    }
    let cm = ops.get(open + 2).filter(|op| op.is("cm"))?;
    let matrix = Matrix(cm.matrix()?);
    matrix.then(base).invert()?;
    let (mut saves, mut marks) = (1usize, 0usize);
    let mut rest = ops.get(open + 2..)?.iter();
    while saves > 0 {
        match rest.next()?.operator.as_slice() {
            b"q" => saves += 1,
            b"Q" => saves -= 1,
            b"BMC" | b"BDC" => marks += 1,
            b"EMC" => marks = marks.checked_sub(1)?,
            _ => {}
        }
    }
    let end = rest.next().filter(|op| marks == 0 && op.is("EMC"))?;
    Some(Whole {
        range: ops[open].range.start..end.range.end,
        cm: cm.range.clone(),
        matrix,
        base,
    })
}

/// New bytes in place of a range of a stream's.
type Edit = (Range<usize>, Vec<u8>);

/// Changes to the page's streams.
#[derive(Default)]
pub(crate) struct Edits(BTreeMap<usize, Vec<Edit>>);

impl Edits {
    pub fn put(&mut self, stream: usize, range: Range<usize>, with: impl Into<Vec<u8>>) {
        self.0.entry(stream).or_default().push((range, with.into()));
    }
}

/// `content` with each range replaced by its bytes, white space on both
/// sides: no more of it than is needed, or a block that is moved again and
/// again would make its page longer. Ranges that overlap cannot both be
/// right: refused.
fn splice(content: &[u8], mut edits: Vec<Edit>) -> Result<Vec<u8>> {
    edits.sort_by_key(|(range, _)| range.start);
    let mut out = Vec::with_capacity(content.len() + 64);
    let parted = |byte: Option<&u8>| byte.is_none_or(u8::is_ascii_whitespace);
    let mut at = 0;
    for (range, with) in edits {
        if range.start < at || range.end < range.start || range.end > content.len() {
            return Err(Error::Edit(
                "the page's content could not be changed safely".into(),
            ));
        }
        out.extend_from_slice(&content[at..range.start]);
        if !parted(out.last()) {
            out.push(b' ');
        }
        out.extend_from_slice(&with);
        if !parted(out.last()) && !parted(content.get(range.end)) {
            out.push(b' ');
        }
        at = range.end;
    }
    out.extend_from_slice(&content[at..]);
    Ok(out)
}

impl PageText {
    /// Refuses an edit to `runs` that would need a copy of a form that draws
    /// itself: the copy would be another form, and draw the first inside it
    /// once more with every edit.
    pub fn may_change(&self, runs: &[usize]) -> Result<()> {
        if self.looped && runs.iter().any(|&k| self.runs[k].at.stream > 0) {
            return Err(Error::Edit(
                "the text is in a form that draws itself".into(),
            ));
        }
        Ok(())
    }

    /// Empties a show operator and leaves it where it is, so that no other
    /// run's line moves.
    pub fn blank(&self, run: &Run, edits: &mut Edits) {
        let Some(op) = self.op(run.at) else { return };
        let bytes = &self.sources[run.at.stream].text.bytes;
        let with: Vec<u8> = match op.operator.as_slice() {
            b"TJ" => b"[] TJ".to_vec(),
            b"'" => b"<> '".to_vec(),
            b"\"" => {
                // Its first two operands set the spacing for what follows.
                let end = op.operands.get(1).map_or(op.range.start, |(_, r)| r.end);
                let mut with = bytes
                    .get(op.range.start..end)
                    .map(<[u8]>::to_vec)
                    .unwrap_or_default();
                with.extend_from_slice(b" <> \"");
                with
            }
            _ => b"<> Tj".to_vec(),
        };
        edits.put(run.at.stream, op.range.clone(), with);
    }

    /// Carries out `edits`: each form that has any is copied for the one use
    /// of it that changed, the innermost first. Returns the page's own
    /// content with its changes; the caller puts it on the page.
    pub fn apply(
        &self,
        pdf: &mut PdfDocument,
        page_id: ObjectId,
        mut edits: Edits,
    ) -> Result<Vec<u8>> {
        // The copies each stream draws, to be named in its resources.
        let mut copies: HashMap<usize, Vec<(Vec<u8>, ObjectId)>> = HashMap::new();
        for stream in (1..self.sources.len()).rev() {
            let Some(changes) = edits.0.remove(&stream) else {
                continue;
            };
            let source = &self.sources[stream];
            let Some((drawn_by, id)) = source.from else {
                continue;
            };
            let bytes = splice(&source.text.bytes, changes)?;
            let mut dict = pdf
                .doc
                .get_object(id)
                .and_then(Object::as_stream)
                .map_err(|e| Error::Parse(e.to_string()))?
                .dict
                .clone();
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
            if let Some(named) = copies.remove(&stream) {
                let mut own = source
                    .resources
                    .first()
                    .map(|r| r.as_ref().clone())
                    .unwrap_or_default();
                let mut group = own
                    .get(b"XObject")
                    .ok()
                    .and_then(|g| resolve(&pdf.doc, g).as_dict().ok())
                    .cloned()
                    .unwrap_or_default();
                for (name, id) in named {
                    group.set(name, Object::Reference(id));
                }
                own.set("XObject", Object::Dictionary(group));
                dict.set("Resources", Object::Dictionary(own));
            }
            let copy = pdf.new_stream(dict, bytes);
            let parent = drawn_by.stream;
            let name = if parent == 0 {
                pdf.own_resources(page_id)?;
                pdf.add_xobject(page_id, FORM, copy)?
            } else {
                let named = copies.entry(parent).or_default();
                let mut n = named.len() + 1;
                let name = loop {
                    let name = format!("{FORM}{n}").into_bytes();
                    if self.find(&pdf.doc, parent, b"XObject", &name).is_none()
                        && !named.iter().any(|(other, _)| *other == name)
                    {
                        break name;
                    }
                    n += 1;
                };
                named.push((name.clone(), copy));
                name
            };
            if let Some(op) = self.op(drawn_by) {
                let with = format!("{} Do", crate::pagework::name(&name));
                edits.put(parent, op.range.clone(), with);
            }
        }
        splice(
            &self.sources[0].text.bytes,
            edits.0.remove(&0).unwrap_or_default(),
        )
    }
}
