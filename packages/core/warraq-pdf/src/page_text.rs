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
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use lopdf::content::Content;
use lopdf::{Dictionary, Object, ObjectId};

use crate::blocks::{Held, Layout, TAG};
use crate::lex::Op;
use crate::text_walk::Matrix;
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
    pub general: Vec<At>,
    /// The transform in effect where `gs` put on the soft mask it is seen
    /// through: the mask stands in that space.
    pub mask: Option<Matrix>,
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
    pub font: Vec<u8>,
    pub font_from: usize,
    pub size: f32,
}

impl Default for Ink {
    fn default() -> Self {
        Self {
            outside: None,
            general: vec![],
            mask: None,
            fill: [None; 2],
            stroke: [None; 2],
            char_spacing: 0.0,
            word_spacing: 0.0,
            stretch: 100.0,
            rise: 0.0,
            mode: 0,
            leading: 0.0,
            font: vec![],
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
    /// The innermost marked-content sequence of its stream it is in.
    pub inside: Option<usize>,
    /// The block of added text it belongs to.
    pub block: Option<u32>,
}

/// A marked-content sequence.
#[derive(Debug, Clone)]
pub(crate) struct Sequence {
    pub open: At,
    /// Its `EMC`, when it has one.
    pub close: Option<usize>,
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
    let mut ops = vec![];
    for op in crate::lex::ops(&bytes) {
        if !matters(&op) {
            continue;
        }
        *kept += 1 + op.operands.len();
        if *kept > MAX_KEPT {
            return Err(Error::Edit("the page's content is too long to edit".into()));
        }
        ops.push(op);
    }
    Ok(Lexed { bytes, ops })
}

fn translate(x: f32, y: f32) -> Matrix {
    Matrix([1.0, 0.0, 0.0, 1.0, x, y])
}

/// The walk: what `q` saves, and what has been read so far.
struct Walk<'a> {
    pdf: &'a PdfDocument,
    out: PageText,
    forms: HashMap<ObjectId, Option<Rc<Lexed>>>,
    drawing: Vec<ObjectId>,
    forms_left: usize,
    steps_left: usize,
    bytes_left: usize,
    kept: usize,
}

impl PageText {
    pub fn read(pdf: &PdfDocument, page_index: usize) -> Result<PageText> {
        let page_id = pdf.page_id(page_index)?;
        let mut kept = 0;
        let text = Rc::new(read(pdf.page_content(page_id)?, &mut kept)?);
        let resources = pdf
            .page_resources(page_id)
            .map(|r| vec![Rc::new(r.clone())])
            .unwrap_or_default();
        let mut walk = Walk {
            pdf,
            out: PageText {
                sources: vec![Source {
                    text,
                    resources,
                    from: None,
                    base: Matrix::IDENTITY,
                }],
                runs: vec![],
                sequences: vec![],
                blocks: vec![],
            },
            forms: HashMap::new(),
            drawing: vec![],
            forms_left: MAX_FORMS,
            steps_left: MAX_STEPS,
            bytes_left: MAX_FORM_BYTES,
            kept,
        };
        walk.stream(0, Matrix::IDENTITY, Rc::new(Ink::default()), 0);
        let mut out = walk.out;
        out.keep_whole_blocks();
        Ok(out)
    }

    /// A block found in more than one place, or not as it was written, is
    /// not whole: it is edited run by run.
    fn keep_whole_blocks(&mut self) {
        let mut seen: BTreeMap<u32, usize> = BTreeMap::new();
        for block in &self.blocks {
            *seen.entry(block.id).or_default() += 1;
        }
        let mut once: Vec<Block> = vec![];
        for mut block in std::mem::take(&mut self.blocks) {
            if once.iter().any(|b| b.id == block.id) {
                continue;
            }
            if seen.get(&block.id).is_some_and(|n| *n > 1) {
                block.whole = None;
            }
            once.push(block);
        }
        self.blocks = once;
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

    /// The properties of a marked-content sequence, written in place or
    /// named in the stream's resources.
    pub fn properties(&self, doc: &lopdf::Document, sequence: usize) -> Option<Dictionary> {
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
    /// Runs that carry on a line go with the run that starts it. Text of a
    /// block of its own is not the page's.
    pub fn within(
        &self,
        frame: &crate::frame::Frame,
        (left, top, width, height): (f32, f32, f32, f32),
    ) -> Vec<usize> {
        let (right, bottom) = (left + width, top + height);
        let starts = |run: &Run| {
            let size = run.size.max(1.0);
            let (pad, below) = (0.2 * size, 0.5 * size);
            let (x, y) = frame.shown(run.x, run.y);
            x >= left - pad && x <= right + pad && y >= top - pad && y <= bottom + below
        };
        let mut out = vec![];
        for (k, run) in self.runs.iter().enumerate() {
            let lead = &self.runs[run.lead];
            if run.block.is_none() && lead.block.is_none() && starts(lead) {
                out.push(k);
            }
        }
        out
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
            Held::Box(area) => self.within(frame, *area),
            Held::Runs(leads) => self.led_by(doc, leads),
        }
    }

    /// The runs of the page's own text whose lines `leads` start. Runs that
    /// stand for one text together (`/ActualText`) go together.
    fn led_by(&self, doc: &lopdf::Document, leads: &[usize]) -> Vec<usize> {
        let mut leads: BTreeSet<usize> = leads.iter().copied().collect();
        let mut says: HashMap<usize, bool> = HashMap::new();
        let mut spoken = |sequence: usize| -> bool {
            *says.entry(sequence).or_insert_with(|| {
                self.properties(doc, sequence)
                    .is_some_and(|p| p.has(b"ActualText"))
            })
        };
        // The outermost sequence round a run that says what it says.
        let texts: Vec<Option<usize>> = self
            .runs
            .iter()
            .map(|run| {
                let (mut at, mut found) = (run.inside, None);
                while let Some(s) = at {
                    if spoken(s) {
                        found = Some(s);
                    }
                    at = self.sequences[s].parent;
                }
                found
            })
            .collect();
        loop {
            let said: BTreeSet<usize> = (self.runs.iter().zip(&texts))
                .filter(|(run, _)| leads.contains(&run.lead))
                .filter_map(|(_, text)| *text)
                .collect();
            let before = leads.len();
            for (run, text) in self.runs.iter().zip(&texts) {
                if text.is_some_and(|s| said.contains(&s)) {
                    leads.insert(run.lead);
                }
            }
            if leads.len() == before {
                break;
            }
        }
        (0..self.runs.len())
            .filter(|&k| self.runs[k].block.is_none() && leads.contains(&self.runs[k].lead))
            .collect()
    }

    /// The runs of the block `id`.
    pub fn of_block(&self, id: u32) -> Vec<usize> {
        self.runs
            .iter()
            .enumerate()
            .filter(|(_, run)| run.block == Some(id))
            .map(|(k, _)| k)
            .collect()
    }
}

fn properties(page: &PageText, doc: &lopdf::Document, at: At) -> Option<Dictionary> {
    let op = page.op(at).filter(|op| op.is("BDC"))?;
    if let Some(name) = op.name(1) {
        let found = page.find(doc, at.stream, b"Properties", name)?;
        return resolve(doc, found).as_dict().ok().cloned();
    }
    let (_, range) = op.operands.get(1)?;
    let bytes = page.sources[at.stream].text.bytes.get(range.clone())?;
    let parsed = Content::decode(&[bytes, b" BMC".as_slice()].concat()).ok()?;
    let object = parsed.operations.first()?.operands.first()?;
    object.as_dict().ok().cloned()
}

impl Walk<'_> {
    /// Follows the stream `stream`, drawn under `ctm` with the state `ink`.
    fn stream(&mut self, stream: usize, ctm: Matrix, ink: Rc<Ink>, depth: usize) {
        let text = self.out.sources[stream].text.clone();
        let (mut ctm, mut ink) = (ctm, ink);
        let mut saved: Vec<(Matrix, Rc<Ink>)> = vec![];
        let mut line = Matrix::IDENTITY;
        let mut sequences: Vec<usize> = vec![];
        // The run whose line the next one carries on, until something
        // places it.
        let mut lead: Option<usize> = None;
        // The block being read (the page's own content only), and where in
        // `saved` it began.
        let mut block: Option<(usize, u32)> = None;
        for (n, op) in text.ops.iter().enumerate() {
            if self.steps_left == 0 {
                return;
            }
            self.steps_left -= 1;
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
                }
                b"Tf" => {
                    let ink = Rc::make_mut(&mut ink);
                    if let Some(name) = op.name(0) {
                        ink.font = name.to_vec();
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
                    let lead = *lead.get_or_insert(me);
                    self.out.runs.push(Run {
                        at,
                        x,
                        y,
                        size: (ink.size * whole.scale()).abs(),
                        line,
                        ctm,
                        lead,
                        ink: ink.clone(),
                        inside: sequences.last().copied(),
                        block: block.map(|(_, id)| id),
                    });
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
                b"BMC" | b"BDC" => {
                    let index = self.out.sequences.len();
                    self.out.sequences.push(Sequence {
                        open: at,
                        close: None,
                        parent: sequences.last().copied(),
                    });
                    sequences.push(index);
                    if stream == 0 && block.is_none() && op.name(0) == Some(TAG) {
                        block = self.open_block(at, ctm).map(|id| (index, id));
                    }
                }
                b"EMC" => {
                    if let Some(closed) = sequences.pop() {
                        self.out.sequences[closed].close = Some(n);
                        if block.is_some_and(|(sequence, _)| sequence == closed) {
                            block = None;
                        }
                    }
                }
                b"Do" => {
                    if let Some(name) = op.name(0) {
                        self.form(at, name, ctm, &ink, depth, block.map(|(_, id)| id));
                    }
                }
                _ => {}
            }
        }
    }

    /// A general graphics-state operator: it stands in for the one of its
    /// kind before it. Of `gs`, the one that named the same state.
    fn general(&mut self, ink: &mut Rc<Ink>, at: At, ctm: Matrix) {
        let page = &self.out;
        let Some(op) = page.op(at) else { return };
        let mask = page
            .state(&self.pdf.doc, at)
            .and_then(|state| state.get(b"SMask").ok())
            .map(|mask| {
                resolve(&self.pdf.doc, mask)
                    .as_dict()
                    .is_ok()
                    .then_some(ctm)
            });
        let same = |other: &At| {
            page.op(*other).is_some_and(|o| {
                o.operator == op.operator
                    && (!op.is("gs") || (o.name(0) == op.name(0) && other.stream == at.stream))
            })
        };
        let ink = Rc::make_mut(ink);
        ink.mask = mask.unwrap_or(ink.mask);
        ink.general.retain(|other| !same(other));
        if ink.general.len() >= MAX_GENERAL {
            ink.general.remove(0);
        }
        ink.general.push(at);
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
    fn form(
        &mut self,
        at: At,
        name: &[u8],
        ctm: Matrix,
        ink: &Rc<Ink>,
        depth: usize,
        block: Option<u32>,
    ) {
        let doc = &self.pdf.doc;
        let found = self.out.find(doc, at.stream, b"XObject", name).cloned();
        let Some(Object::Reference(id)) = found else {
            return;
        };
        let Ok(form) = doc.get_object(id).and_then(Object::as_stream) else {
            return;
        };
        if form.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Form")
            || depth >= MAX_DEPTH
            || self.forms_left == 0
            || self.drawing.contains(&id)
        {
            return;
        }
        self.forms_left -= 1;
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
        let Some(text) = text else { return };
        let matrix = form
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
        let mut resources = self.out.sources[at.stream].resources.clone();
        if let Some(own) = form
            .dict
            .get(b"Resources")
            .ok()
            .and_then(|r| resolve(doc, r).as_dict().ok())
        {
            resources.insert(0, Rc::new(own.clone()));
        }
        let group = form
            .dict
            .get(b"Group")
            .ok()
            .and_then(|g| resolve(doc, g).as_dict().ok())
            .is_some_and(|g| {
                g.get(b"S").and_then(Object::as_name).ok() == Some(b"Transparency".as_slice())
            });
        let mut inner = ink.clone();
        if group {
            let inside = Rc::make_mut(&mut inner);
            inside.outside = Some(ink.clone());
            inside.general = vec![];
            inside.mask = None;
        }
        let base = matrix.then(ctm);
        let stream = self.out.sources.len();
        self.out.sources.push(Source {
            text,
            resources,
            from: Some((at, id)),
            base,
        });
        self.drawing.push(id);
        let first = self.out.runs.len();
        self.stream(stream, base, inner, depth + 1);
        self.drawing.pop();
        if block.is_some() {
            for run in &mut self.out.runs[first..] {
                run.block = block;
            }
        }
    }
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

/// Changes to the page's streams, each in place of a range of bytes.
#[derive(Default)]
pub(crate) struct Edits(BTreeMap<usize, Vec<(Range<usize>, Vec<u8>)>>);

impl Edits {
    pub fn put(&mut self, stream: usize, range: Range<usize>, with: impl Into<Vec<u8>>) {
        self.0.entry(stream).or_default().push((range, with.into()));
    }
}

/// `content` with each range replaced by its bytes. Ranges that overlap
/// cannot both be right: refused.
pub(crate) fn splice(content: &[u8], mut edits: Vec<(Range<usize>, Vec<u8>)>) -> Result<Vec<u8>> {
    edits.sort_by_key(|(range, _)| range.start);
    let mut out = Vec::with_capacity(content.len() + 64);
    let mut at = 0;
    for (range, with) in edits {
        if range.start < at || range.end < range.start || range.end > content.len() {
            return Err(Error::Edit(
                "the page's content could not be changed safely".into(),
            ));
        }
        out.extend_from_slice(&content[at..range.start]);
        out.push(b' ');
        out.extend_from_slice(&with);
        out.push(b' ');
        at = range.end;
    }
    out.extend_from_slice(&content[at..]);
    Ok(out)
}

impl PageText {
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
                let mut n = 1;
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
