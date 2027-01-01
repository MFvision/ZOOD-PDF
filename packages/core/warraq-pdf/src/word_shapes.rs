//! Words that are seen as something else, with the words themselves unseen
//! over it.
//!
//! Where a font has no bold or slanted face, Google Docs and older Chrome
//! fill the letters' outlines, and then show the same text in no strength
//! (`/ca 0`), for it to be found and copied. A title with a colour that runs
//! through its letters is made the same way by Chrome today: the colours are
//! painted through a soft mask of the letters. What is seen of such words is
//! the shape, and nothing in the file ties the two together. Taken up without
//! it the old words stayed on the page, and new ones were painted as the
//! unseen ones were, in nothing: saved, and not there (2027-01-01).
//!
//! They are tied by where they are. Outlines are written right before their
//! words: a path is remembered until the text object after it begins. Of a
//! mask the letters are read, and the unseen words that stand where they do
//! are theirs. From then on the shape goes where its words go, and words that
//! take their place are painted as it was.
//!
//! Everything read from the file is bounded.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;

use lopdf::content::Content;
use lopdf::{Object, ObjectId};

use crate::lex::Op;
use crate::page_text::{resolve, At, Edits, Ink, PageText, Run, Walk};
use crate::text_walk::Matrix;

/// Paths of one stream that stand right before a text, at most: of more the
/// rest are left alone.
const MAX_OUTLINES: usize = 50_000;
/// Forms of a page that are painted through a mask and looked at, at most.
const MAX_MASKED: usize = 1_000;
/// Letters that make a shape begin within this of where their words do, in
/// their size: what stands beside the pen, and what makes them heavier.
const BESIDE: f32 = 0.5;
/// How far they reach over their line and under it, at most.
const OVER: f32 = 2.0;
const UNDER: f32 = 1.0;
/// No letter is narrower than this, or drawn in fewer steps.
const NARROWEST: f32 = 0.15;
const LEAST_STEPS: usize = 3;
/// Letters of a mask and words that are this near to each other, in points,
/// stand in one place. Rounded twice, they are not the same to a hair.
const ONE_PLACE: f32 = 0.5;

type Point = (f32, f32);

/// A path of a stream that is filled or stroked right before a text object.
pub(crate) struct Outlines {
    /// How many of the stream's operations that are kept stand before it.
    pub before: usize,
    /// The one of them that begins the text.
    pub text: usize,
    range: Range<usize>,
    /// The render mode that paints letters the same way.
    mode: i64,
    steps: usize,
    low: Point,
    high: Point,
}

/// Finds them as a stream's operations are read in turn.
#[derive(Default)]
pub(crate) struct OutlineReader {
    pub found: Vec<Outlines>,
    /// How many operations are kept before the last path that is filled.
    pub filled: Option<usize>,
    /// The path that is being read.
    path: Option<Outlines>,
    /// Whether it has boxes in it, which are no letters, is a clip, or has
    /// something else in it than a path's own operators.
    odd: bool,
    /// The last that was painted, as long as nothing else was.
    last: Option<Outlines>,
}

impl OutlineReader {
    /// Reads the next operation of the stream; `kept` counts those before it
    /// that are kept.
    pub fn read(&mut self, op: &Op, kept: usize) {
        match op.operator.as_slice() {
            b"m" | b"l" | b"c" | b"v" | b"y" => self.reach(op),
            b"re" => {
                self.reach(op);
                self.odd = true;
            }
            b"h" => {}
            b"f" | b"F" | b"f*" => self.painted(op, kept, 0),
            b"S" | b"s" => self.painted(op, kept, 1),
            b"B" | b"B*" | b"b" | b"b*" => self.painted(op, kept, 2),
            b"n" => {
                self.path = None;
                self.odd = false;
            }
            b"BT" => {
                let text = self.last.take();
                if self.found.len() < MAX_OUTLINES {
                    (self.found).extend(text.map(|found| Outlines {
                        text: kept,
                        ..found
                    }));
                }
            }
            b"Do" | b"sh" | b"BI" | b"Tj" | b"TJ" | b"'" | b"\"" => self.last = None,
            _ => self.odd |= self.path.is_some(),
        }
    }

    fn reach(&mut self, op: &Op) {
        let path = self.path.get_or_insert(Outlines {
            before: 0,
            text: 0,
            range: op.range.clone(),
            mode: 0,
            steps: 0,
            low: (f32::MAX, f32::MAX),
            high: (f32::MIN, f32::MIN),
        });
        path.steps += 1;
        for k in (0..op.operands.len()).step_by(2) {
            if let (Some(x), Some(y)) = (op.number(k), op.number(k + 1)) {
                path.low = (path.low.0.min(x), path.low.1.min(y));
                path.high = (path.high.0.max(x), path.high.1.max(y));
            }
        }
    }

    fn painted(&mut self, op: &Op, kept: usize, mode: i64) {
        let odd = std::mem::take(&mut self.odd);
        let path = self.path.take();
        if mode != 1 && path.is_some() {
            self.filled = Some(kept);
        }
        self.last = path.filter(|_| !odd).map(|path| Outlines {
            before: kept,
            range: path.range.start..op.range.end,
            mode,
            ..path
        });
    }
}

/// What some of a page's unseen words are seen as.
pub(crate) struct WordShape {
    /// What paints it: its stream, its bytes, and the operator that draws it
    /// when that is a form.
    stream: usize,
    range: Range<usize>,
    form: Option<At>,
    /// What paints the same form round the letters, where that is nothing but
    /// a hair along the edge of its box.
    round: Option<Range<usize>>,
    /// The transform and the state it is painted under.
    pub ctm: Matrix,
    pub around: Rc<Ink>,
    /// The state letters are painted in that look like it; none when what is
    /// painted is not one colour or pattern.
    ink: Option<Rc<Ink>>,
    /// How many of the page's runs it stands for.
    runs: usize,
}

impl WordShape {
    /// The operator that draws it, for a form.
    pub fn form(&self) -> Option<At> {
        self.form
    }

    /// The state the path of letters is painted in, its render mode the one
    /// that paints them alike; none for a form.
    pub fn path(&self) -> Option<&Ink> {
        self.ink.as_deref().filter(|_| self.form.is_none())
    }
}

/// The shapes of a page's words.
#[derive(Default)]
pub(crate) struct WordShapes(Vec<WordShape>);

impl WordShapes {
    pub fn get(&self, number: usize) -> Option<&WordShape> {
        self.0.get(number)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn add(&mut self, shape: WordShape) -> usize {
        self.0.push(shape);
        self.0.len() - 1
    }

    /// Whether what paints one of them begins at `start` of a stream.
    pub fn begin_at(&self) -> HashSet<(usize, usize)> {
        let begins = self.0.iter().map(|s| (s.stream, s.range.start));
        begins.collect()
    }
}

/// The path that was painted last before the text object that is open, and
/// where it was.
pub(crate) struct Before<'a> {
    pub stream: usize,
    pub path: &'a Outlines,
    pub ctm: Matrix,
    pub ink: Rc<Ink>,
    /// Its number among the page's shapes, once a run has it.
    known: Option<usize>,
    /// The state that was asked about last, and whether it shows nothing. The
    /// run that has it is kept: no other state can come to stand there.
    asked: Option<(*const Ink, bool)>,
}

impl<'a> Before<'a> {
    pub fn new(stream: usize, path: &'a Outlines, ctm: Matrix, ink: Rc<Ink>) -> Before<'a> {
        Before {
            stream,
            path,
            ctm,
            ink,
            known: None,
            asked: None,
        }
    }

    /// Whether it may be the letters of `run`, whose text is `shown` bytes
    /// long: those of the first of its text object begin where it does.
    fn is_of(&self, run: &Run, shown: usize) -> bool {
        let size = run.ink.size;
        let Some(back) = run.line.then(run.ctm).invert().filter(|_| size != 0.0) else {
            return false;
        };
        let to_text = self.ctm.then(back);
        let ((x0, y0), (x1, y1)) = (self.path.low, self.path.high);
        let corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)].map(|(x, y)| {
            let (x, y) = to_text.apply(x, y);
            (x / size, y / size)
        });
        let of = |pick: fn(f32, f32) -> f32| {
            corners[1..].iter().fold(corners[0], |(x, y), next| {
                (pick(x, next.0), pick(y, next.1))
            })
        };
        let (low, high) = (of(f32::min), of(f32::max));
        // A letter takes two bytes at most.
        let letters = (shown / 2).max(1);
        let begins = low.0 <= BESIDE && (self.known.is_some() || low.0 >= -BESIDE);
        begins
            && high.0 >= NARROWEST * letters as f32 * (run.ink.stretch / 100.0).abs()
            && low.1 >= -UNDER
            && high.1 <= OVER
            && self.path.steps >= LEAST_STEPS * letters
    }

    /// Its number among `shapes`, when it is the letters of `run`.
    fn of(&mut self, shapes: &mut WordShapes, run: &Run, shown: usize) -> Option<usize> {
        if !self.is_of(run, shown) {
            return None;
        }
        let number = match self.known {
            Some(known) => known,
            None => {
                let mut ink = self.ink.as_ref().clone();
                ink.mode = self.path.mode;
                shapes.add(WordShape {
                    stream: self.stream,
                    range: self.path.range.clone(),
                    form: None,
                    round: None,
                    ctm: self.ctm,
                    around: self.ink.clone(),
                    ink: Some(Rc::new(ink)),
                    runs: 0,
                })
            }
        };
        self.known = Some(number);
        shapes.0[number].runs += 1;
        self.known
    }
}

/// How many bytes of text an operator shows.
fn shown(operator: &[u8]) -> usize {
    let Ok(read) = Content::decode(operator) else {
        return 0;
    };
    let long = |held: &Object| held.as_str().map_or(0, <[u8]>::len);
    let all = read.operations.iter().flat_map(|op| &op.operands);
    all.map(|held| match held {
        Object::Array(parts) => parts.iter().map(long).sum(),
        held => long(held),
    })
    .sum()
}

/// A form that is painted through a soft mask.
pub(crate) struct Masked {
    at: At,
    ctm: Matrix,
    ink: Rc<Ink>,
    /// The `gs` that put the mask on, and what it is made of.
    mask: (At, ObjectId),
    /// The state of the last that is filled in it.
    filled: Option<Rc<Ink>>,
}

/// Where the letters of masks stand, each in its own space.
type Letters = HashMap<ObjectId, Rc<Vec<Point>>>;

/// `ink` as it is without the mask that `put_on` put on, where it has it or
/// what is round it has.
fn without(ink: &Ink, put_on: At) -> Ink {
    let mut ink = ink.clone();
    if ink.general.contains(&put_on) {
        ink.mask = None;
    } else if let Some(outside) = &ink.outside {
        ink.outside = Some(Rc::new(without(outside, put_on)));
    }
    ink
}

impl Walk<'_> {
    /// What the words of a run are seen as, when they are unseen themselves
    /// and it is the path `before` their text.
    pub fn shape_of(&mut self, before: &mut Before, run: &Run) -> Option<usize> {
        let asked = Rc::as_ptr(&run.ink);
        let hidden = match before.asked {
            Some((known, hidden)) if known == asked => hidden,
            _ => self.out.hidden(&self.pdf.doc, &run.ink),
        };
        before.asked = Some((asked, hidden));
        if !hidden {
            return None;
        }
        let shown = shown(self.out.bytes(run.at));
        before.of(&mut self.out.shapes, run, shown)
    }

    /// Remembers a form that was painted through a mask.
    pub fn painted_masked(&mut self, at: At, ctm: Matrix, ink: &Rc<Ink>) {
        let filled = self.filled.take();
        if ink.mask.is_none() || self.masked.len() >= MAX_MASKED {
            return;
        }
        if let Some(mask) = self.mask_of(ink) {
            self.masked.push(Masked {
                at,
                ctm,
                ink: ink.clone(),
                mask,
                filled,
            });
        }
    }

    /// The `gs` that put on the mask `ink` is seen through, and what it is
    /// made of.
    fn mask_of(&self, ink: &Ink) -> Option<(At, ObjectId)> {
        let doc = &self.pdf.doc;
        ink.general.iter().rev().find_map(|at| {
            let mask = self.out.state(doc, *at)?.get(b"SMask").ok()?;
            let group = resolve(doc, mask).as_dict().ok()?.get(b"G").ok()?;
            Some((*at, group.as_reference().ok()?))
        })
    }

    /// Ties the words that are unseen to what is painted through a mask of
    /// the same letters.
    pub fn tie_masked(&mut self) {
        let masked = std::mem::take(&mut self.masked);
        if masked.is_empty() {
            return;
        }
        let mut known: HashMap<*const Ink, bool> = HashMap::new();
        let mut unseen: Vec<usize> = vec![];
        for (k, run) in self.out.runs.iter().enumerate() {
            let hidden = known
                .entry(Rc::as_ptr(&run.ink))
                .or_insert_with(|| self.out.hidden(&self.pdf.doc, &run.ink));
            if *hidden && run.shape.is_none() {
                unseen.push(k);
            }
        }
        let mut letters = Letters::new();
        // The last form that was painted through a mask with no letters in it.
        let mut last: Option<Masked> = None;
        for form in masked {
            self.steps_left = self.steps_left.saturating_sub(unseen.len());
            if unseen.is_empty() || self.steps_left == 0 {
                return;
            }
            let cell = |(x, y): Point| {
                let of = |v: f32| (v / ONE_PLACE).round() as i64;
                (of(x), of(y))
            };
            let places = self.letters_of(&form, &mut letters);
            if places.is_empty() {
                last = Some(form);
                continue;
            }
            let places: HashSet<(i64, i64)> = places.into_iter().map(cell).collect();
            let stands_in_one = |run: &Run| {
                let (x, y) = cell((run.x, run.y));
                (-1..=1).any(|dx| (-1..=1).any(|dy| places.contains(&(x + dx, y + dy))))
            };
            let (its, others): (Vec<usize>, Vec<usize>) =
                (unseen.into_iter()).partition(|k| stands_in_one(&self.out.runs[*k]));
            unseen = others;
            let range = self.out.op(form.at).map(|op| op.range.clone());
            let Some(range) = range.filter(|_| !its.is_empty()) else {
                continue;
            };
            let round = (last.take())
                .filter(|last| self.painted_twice(last, &form))
                .and_then(|last| Some(self.out.op(last.at)?.range.clone()));
            // New words are painted as what is seen through the mask is.
            let ink = form.filled.as_deref().map(|filled| {
                let mut ink = without(filled, form.mask.0);
                ink.mode = 0;
                Rc::new(ink)
            });
            let number = self.out.shapes.add(WordShape {
                stream: form.at.stream,
                range,
                form: Some(form.at),
                round,
                ctm: form.ctm,
                around: form.ink,
                ink,
                runs: its.len(),
            });
            for k in its {
                self.out.runs[k].shape = Some(number);
            }
        }
    }

    /// Whether two masked forms are one, painted twice in one place with
    /// nothing else between: Chrome paints what is round the letters' box
    /// first, which is nothing, and then what is in the letters.
    fn painted_twice(&self, first: &Masked, second: &Masked) -> bool {
        let named = |at: At| self.out.op(at).and_then(|op| op.name(0));
        let between = first.at.op + 1..second.at.op;
        let source = self.out.sources.get(first.at.stream);
        first.at.stream == second.at.stream
            && first.ctm == second.ctm
            && named(first.at).is_some_and(|name| named(second.at) == Some(name))
            && source
                .and_then(|source| source.text.ops.get(between))
                .is_some_and(|ops| ops.iter().all(|op| op.is("gs")))
    }

    /// Where the letters of the mask stand that a form is painted through, in
    /// the page's user space.
    fn letters_of(&mut self, form: &Masked, known: &mut Letters) -> Vec<Point> {
        let (put_on, group) = form.mask;
        let Some(stands) = form.ink.mask else {
            return vec![];
        };
        let letters = match known.get(&group) {
            Some(letters) => letters.clone(),
            None => {
                let letters = Rc::new(self.letters_in(put_on, group));
                known.insert(group, letters.clone());
                letters
            }
        };
        self.steps_left = self.steps_left.saturating_sub(letters.len());
        letters.iter().map(|(x, y)| stands.apply(*x, *y)).collect()
    }

    /// Where the letters of a mask's group stand, in the space it is in.
    fn letters_in(&mut self, at: At, group: ObjectId) -> Vec<Point> {
        let Ok(form) = self.pdf.doc.get_object(group).and_then(Object::as_stream) else {
            return vec![];
        };
        let Some(source) = self.source_of(form, group, at.stream) else {
            return vec![];
        };
        let mut inner = Walk {
            pdf: self.pdf,
            out: PageText::of_source(source),
            forms: std::mem::take(&mut self.forms),
            drawing: vec![group],
            forms_left: self.forms_left,
            steps_left: self.steps_left,
            bytes_left: self.bytes_left,
            kept: self.kept,
            filled: None,
            masked: vec![],
        };
        let base = inner.out.sources[0].base;
        inner.stream(0, base, Rc::new(Ink::default()), 1, None);
        self.forms = inner.forms;
        self.forms_left = inner.forms_left;
        self.steps_left = inner.steps_left;
        self.bytes_left = inner.bytes_left;
        self.kept = inner.kept;
        (inner.out.runs.iter()).map(|run| (run.x, run.y)).collect()
    }
}

impl PageText {
    /// Whether the last that is said of a mask in `ink` puts one on.
    pub fn was_masked(&self, doc: &lopdf::Document, ink: &Ink) -> bool {
        let said = ink.general.iter().rev().find_map(|at| {
            let mask = self.state(doc, *at)?.get(b"SMask").ok()?;
            Some(resolve(doc, mask).as_dict().is_ok())
        });
        said.unwrap_or(false)
    }

    /// The state a run's words are seen in: that of their shape, when they
    /// are unseen over one.
    pub fn seen_in<'a>(&'a self, run: &'a Run) -> &'a Rc<Ink> {
        let shape = run.shape.and_then(|number| self.shapes.get(number));
        shape
            .and_then(|shape| shape.ink.as_ref())
            .unwrap_or(&run.ink)
    }

    /// Whether nothing in the file says what colour a run's words have: they
    /// are unseen, and a picture is what is seen in their place.
    pub fn colourless(&self, doc: &lopdf::Document, run: &Run) -> bool {
        let shape = run.shape.and_then(|number| self.shapes.get(number));
        shape.is_none_or(|shape| shape.ink.is_none()) && self.hidden(doc, &run.ink)
    }

    /// What draws a shape, for one that no form does.
    pub fn shape_bytes(&self, shape: &WordShape) -> &[u8] {
        self.sources
            .get(shape.stream)
            .and_then(|source| source.text.bytes.get(shape.range.clone()))
            .unwrap_or(&[])
    }

    /// The shapes that are of `runs` and of no other.
    pub fn shapes_of(&self, runs: &[usize]) -> BTreeSet<usize> {
        let mut of: BTreeMap<usize, usize> = BTreeMap::new();
        if !self.shapes.is_empty() {
            for number in runs.iter().filter_map(|k| self.runs.get(*k)?.shape) {
                *of.entry(number).or_default() += 1;
            }
        }
        let whole = |(number, runs): &(usize, usize)| {
            self.shapes.get(*number).is_some_and(|s| s.runs == *runs)
        };
        of.into_iter()
            .filter(whole)
            .map(|(number, _)| number)
            .collect()
    }

    /// Takes shapes off the page.
    pub fn without_shapes(&self, numbers: &BTreeSet<usize>, edits: &mut Edits) {
        for shape in numbers.iter().filter_map(|number| self.shapes.get(*number)) {
            for range in shape.round.iter().chain([&shape.range]) {
                edits.put(shape.stream, range.clone(), "");
            }
        }
    }
}
