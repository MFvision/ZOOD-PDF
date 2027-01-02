//! Applying redaction marks: what lies under them taken out of the file, not
//! covered.
//!
//! Each marked page's content is walked (`walk`) and rewritten without the
//! glyphs, pixels and drawings under its marks; a box is painted over each
//! mark, as a reader expects to see; annotations over a mark go, with the
//! form fields whose last widget they were; marked content and the
//! structure tree lose the replacement text (`/ActualText`, `/Alt`, `/E`)
//! that held what was cut; the page's thumbnail and private data
//! (`/PieceInfo`, where a page mark keeps its words and an OCR layer its
//! text) go too. Then the file is written **whole**: an incremental update
//! would keep every byte that was cut in the revision under it. Nothing
//! unreferenced and no earlier revision is written.
//!
//! A protected file is refused, except where a waiting redaction is applied
//! for the page view: that file keeps its own protection.
//!
//! Every host redacts here: iPhone and iPad and several files at once by
//! marks of their own (`redact.apply`), the page view of a computer and the web
//! by the marks that wait in its file (`redact.applyWaiting`). PDFium, which did
//! it there until rows L68 and L76, left words behind and spoilt pages.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use lopdf::{Dictionary, Object, ObjectId, Stream};

use crate::text_walk::Matrix;
use crate::{Error, PdfDocument, Result};

mod drawn;
pub(crate) mod fonts;
mod patterns;
mod pixels;
mod samples;
mod shapes;
#[rustfmt::skip]
mod standard;
mod walk;

use walk::{Counts, Rect, Walker};

/// Elements of the structure tree visited at most.
const MAX_ELEMENTS: usize = 200_000;
/// A page's content streams together are not read past this.
const MAX_PAGE_CONTENT: usize = 256 * 1024 * 1024;

/// One box to redact: on page `page` (zero-based), `[x, y, width, height]`
/// in points from the top-left of the page as stored — before `/Rotate`,
/// as `redact.find` answers its matches.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RedactMark {
    pub page: usize,
    pub rect: [f32; 4],
}

/// What a redaction took out.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RedactReport {
    /// Pages that had marks.
    pub pages: usize,
    /// Glyphs cut from the text.
    pub glyphs: usize,
    /// Runs of a font whose glyphs could not be placed, taken out whole.
    pub runs: usize,
    /// Pictures whose pixels under a mark were blanked.
    pub images: usize,
    /// Pictures (or forms) that could not be read and are no longer drawn.
    pub images_removed: usize,
    /// Drawings taken out.
    pub paths: usize,
    /// Annotations and form fields over a mark, removed.
    pub annotations: usize,
    /// Of those, the comments: what a person wrote or drew on the page.
    pub comments: usize,
    /// And the boxes of a form, with what was filled in.
    pub fields: usize,
    /// Dots and vowel signs taken out because they stand right between a
    /// letter that goes and one that stays, and nobody said whose they are.
    pub between: usize,
}

/// A dot or a vowel sign of page `page` whose letter is known. Both are where
/// the pen stood before they were drawn, in points from the page's top-left.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SignOf {
    pub page: usize,
    pub sign: (f32, f32),
    pub letter: (f32, f32),
}

impl RedactReport {
    fn add(&mut self, c: Counts) {
        self.glyphs += c.glyphs;
        self.runs += c.runs;
        self.images += c.images;
        self.images_removed += c.images_removed;
        self.paths += c.paths;
        self.between += c.between;
    }
}

fn num(o: &Object) -> Option<f32> {
    match o {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r),
        _ => None,
    }
    .filter(|v| v.is_finite())
}

/// A redaction that waits in the file to be applied.
#[derive(Debug, Clone, PartialEq)]
pub struct WaitingRedaction {
    pub page: usize,
    /// Its own name (`/NM`), by which the page view knows it.
    pub name: Option<String>,
    /// What it covers, as [`RedactMark`]'s `rect`.
    pub boxes: Vec<[f32; 4]>,
    /// An area drawn by hand, not words that were chosen.
    pub area: bool,
    /// Its place among the page's annotations.
    at: usize,
}

/// What an annotation covers of its page.
enum Shape {
    /// And how much of one is to be under a mark.
    Boxes(Vec<Rect>, f32),
    Lines(Vec<[(f32, f32); 2]>),
}

/// Whether any of the line between two points is in the box.
fn crosses([a, b]: &[(f32, f32); 2], r: &Rect) -> bool {
    // The part of the line, from 0 to 1, that is between each pair of sides.
    let (mut from, mut to) = (0.0f32, 1.0f32);
    for (p, d, low, high) in [(a.0, b.0 - a.0, r[0], r[2]), (a.1, b.1 - a.1, r[1], r[3])] {
        if d.abs() < 1e-6 {
            if p < low || p > high {
                return false;
            }
            continue;
        }
        let (s, e) = ((low - p) / d, (high - p) / d);
        from = from.max(s.min(e));
        to = to.min(s.max(e));
    }
    from <= to
}

/// What was redrawn, by what the file had: on which page, and the copy that is
/// drawn there now, if any is.
type Redrawn = BTreeMap<ObjectId, Vec<(ObjectId, Option<ObjectId>)>>;

/// What is to be done on one page, in its user space.
#[derive(Default)]
struct Work {
    marks: Vec<Rect>,
    /// Points in letters that go though no mark holds enough of them.
    letters: Vec<(f32, f32)>,
    /// The signs whose letter is known.
    signs: Vec<walk::Sign>,
    /// Painted over every mark.
    fill: Option<[f32; 3]>,
    /// The waiting redactions applied, by their place among the annotations.
    applied: BTreeSet<usize>,
}

/// How an applied redaction is drawn over what it took out.
enum Look {
    Overlay(ObjectId, Matrix),
    /// A colour, as an operator sets it, over boxes.
    Filled(String, Vec<Rect>),
}

fn subtype(d: &Dictionary) -> &[u8] {
    d.get(b"Subtype").and_then(Object::as_name).unwrap_or(b"")
}

/// The box around the corners `x y x y …`.
fn around(corners: &[f32]) -> Rect {
    let mut r = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for p in corners.as_chunks::<2>().0 {
        r = [
            r[0].min(p[0]),
            r[1].min(p[1]),
            r[2].max(p[0]),
            r[3].max(p[1]),
        ];
    }
    r
}

impl PdfDocument {
    /// The file written whole with what lies under `marks` taken out, and a
    /// box of `fill` (RGB, 0–1) painted over each mark (none with `None`).
    pub fn redacted(
        &self,
        marks: &[RedactMark],
        fill: Option<[f32; 3]>,
    ) -> Result<(Vec<u8>, RedactReport)> {
        self.redacted_knowing(marks, fill, &[], &[])
    }

    /// As [`Self::redacted`], and the `letters` go too, each a point in one on
    /// a page that has a mark, as [`Self::waiting_applied`] takes them. With
    /// the letters that `signs` belong to known, a sign between a letter that
    /// goes and one that stays goes with its own, where it would go with
    /// either.
    pub fn redacted_knowing(
        &self,
        marks: &[RedactMark],
        fill: Option<[f32; 3]>,
        letters: &[(usize, (f32, f32))],
        signs: &[SignOf],
    ) -> Result<(Vec<u8>, RedactReport)> {
        if self.was_encrypted {
            return Err(Error::Edit(
                "E_PROTECTED: a protected file cannot be redacted without losing its password"
                    .into(),
            ));
        }
        let pages = self.marks_by_page(marks)?.into_iter().map(|(page, marks)| {
            let work = Work {
                marks,
                fill,
                ..Work::default()
            };
            (page, work)
        });
        let mut pages: BTreeMap<usize, Work> = pages.collect();
        self.add_letters(&mut pages, letters)?;
        self.know_signs(&mut pages, signs)?;
        self.redact_pages(pages)
    }

    /// Letters to take out, each a point from its page's top-left, given to
    /// the work on their pages.
    fn add_letters(
        &self,
        pages: &mut BTreeMap<usize, Work>,
        letters: &[(usize, (f32, f32))],
    ) -> Result<()> {
        for (page, (x, y)) in letters {
            if let Some(work) = pages.get_mut(page) {
                let [cx0, _, _, cy1] = self.display_frame(*page)?.crop;
                work.letters.push((cx0 + x, cy1 - y));
            }
        }
        Ok(())
    }

    fn know_signs(&self, pages: &mut BTreeMap<usize, Work>, signs: &[SignOf]) -> Result<()> {
        for of_page in signs.chunk_by(|a, b| a.page == b.page) {
            let page = of_page[0].page;
            if let Some(work) = pages.get_mut(&page) {
                let [cx0, _, _, cy1] = self.display_frame(page)?.crop;
                let user = |(x, y): (f32, f32)| (cx0 + x, cy1 - y);
                let signs = of_page.iter().map(|s| (user(s.sign), user(s.letter)));
                work.signs.extend(signs);
            }
        }
        Ok(())
    }

    fn redact_pages(&self, pages: BTreeMap<usize, Work>) -> Result<(Vec<u8>, RedactReport)> {
        let mut copy = self.detached_copy();
        let mut report = RedactReport::default();
        let mut gone: HashSet<ObjectId> = HashSet::new();
        let mut redrawn = Redrawn::new();
        let mut applied = 0;
        for (page, work) in pages {
            let page_id = copy.page_id(page)?;
            report.pages += 1;
            applied += work.applied.len();
            let seen = copy.display_frame(page)?.crop;
            copy.redact_page(page_id, seen, &work, &mut report, &mut gone, &mut redrawn)?;
        }
        // A mark that was applied is not one of the page's own annotations.
        report.annotations = gone.len().saturating_sub(applied);
        copy.forget_fields_of(&mut gone);
        // An XFA form says all its pages say, and what was filled in, a second
        // time. Without it the form is the plain one every reader shows.
        if let Some(form) = copy.acroform_mut() {
            form.remove(b"XFA");
        }
        copy.forget_originals(&redrawn);
        copy.unreach(&gone);
        for key in [b"Prev".as_slice(), b"XRefStm"] {
            copy.doc.trailer.remove(key);
        }
        copy.prune_unreachable();
        if let Some(sealer) = &self.sealer {
            sealer
                .seal_whole(&mut copy.doc)
                .map_err(|e| Error::Edit(e.to_string()))?;
        }
        Ok((copy.save_to_vec()?, report))
    }

    /// The redactions that wait in the file: its `/Redact` annotations, which
    /// the page view keeps its marks in, and other programs theirs.
    pub fn waiting_redactions(&self) -> Result<Vec<WaitingRedaction>> {
        let mut out = vec![];
        for page in 0..self.pages.len() {
            let annots = self.annots_of(self.pages[page]);
            if !annots.iter().any(|a| self.is_redact(a)) {
                continue;
            }
            let [cx0, _, _, cy1] = self.display_frame(page)?.crop;
            for (at, a) in annots.iter().enumerate() {
                let Some(d) = self.dict_of(a).filter(|_| self.is_redact(a)) else {
                    continue;
                };
                let quads: Vec<f32> = self
                    .numbers(d.get(b"QuadPoints").ok())
                    .filter(|q| q.len() >= 8)
                    .unwrap_or_default();
                let area = quads.is_empty();
                let user: Vec<Rect> = if area {
                    self.annot_rect(d).into_iter().collect()
                } else {
                    quads
                        .as_chunks::<8>()
                        .0
                        .iter()
                        .map(|quad| around(quad))
                        .collect()
                };
                out.push(WaitingRedaction {
                    page,
                    name: match d.get(b"NM") {
                        Ok(Object::String(s, _)) => Some(crate::document::decode_text_string(s)),
                        _ => None,
                    },
                    boxes: user
                        .iter()
                        .filter(|[x0, y0, x1, y1]| x1 > x0 && y1 > y0)
                        .map(|[x0, y0, x1, y1]| [x0 - cx0, cy1 - y1, x1 - x0, y1 - y0])
                        .collect(),
                    area,
                    at,
                });
            }
        }
        Ok(out)
    }

    /// The file written whole with the `chosen` of its waiting redactions
    /// applied: what lies under them taken out, each drawn over as it says
    /// itself (its own colour and words), and gone as an annotation. Those
    /// not chosen still wait. `letters` are points on a page, from its
    /// top-left: a letter that holds one is taken out too, for a mark drawn
    /// by hand, which takes every letter it touches. `signs`: see
    /// [`Self::redacted_knowing`].
    ///
    /// A protected file keeps its own protection.
    pub fn waiting_applied(
        &self,
        chosen: &[WaitingRedaction],
        letters: &[(usize, (f32, f32))],
        signs: &[SignOf],
    ) -> Result<(Vec<u8>, RedactReport)> {
        if self.was_encrypted && self.sealer.is_none() {
            return Err(Error::Edit(
                "E_PROTECTED: this protected file cannot be written whole".into(),
            ));
        }
        let mut pages: BTreeMap<usize, Work> = BTreeMap::new();
        for w in chosen {
            pages.entry(w.page).or_default().applied.insert(w.at);
        }
        let marks: Vec<RedactMark> = chosen
            .iter()
            .flat_map(|w| {
                w.boxes.iter().map(|b| RedactMark {
                    page: w.page,
                    rect: *b,
                })
            })
            .collect();
        for (page, user) in self.marks_by_page(&marks)? {
            pages.entry(page).or_default().marks = user;
        }
        self.add_letters(&mut pages, letters)?;
        self.know_signs(&mut pages, signs)?;
        self.redact_pages(pages)
    }

    /// The boxes of `marks`, page by page, in each page's user space.
    fn marks_by_page(&self, marks: &[RedactMark]) -> Result<BTreeMap<usize, Vec<Rect>>> {
        let mut by_page: BTreeMap<usize, Vec<Rect>> = BTreeMap::new();
        for m in marks {
            if m.page >= self.pages.len() {
                return Err(Error::Page(m.page));
            }
            let [x, y, w, h] = m.rect;
            if !(x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite())
                || w <= 0.0
                || h <= 0.0
            {
                return Err(Error::Edit("a mark has no area".into()));
            }
            by_page.entry(m.page).or_default().push(m.rect);
        }
        for (page, rects) in by_page.iter_mut() {
            let [cx0, _, _, cy1] = self.display_frame(*page)?.crop;
            for r in rects.iter_mut() {
                let [x, y, w, h] = *r;
                *r = [cx0 + x, cy1 - (y + h), cx0 + x + w, cy1 - y];
            }
        }
        Ok(by_page)
    }

    /// The page's streams as one: an operation may run from one into the
    /// next, and the state certainly does.
    fn content_as_one(&self, page_id: ObjectId) -> Result<Vec<u8>> {
        let mut content = Vec::new();
        for id in self.content_ids(page_id) {
            let bytes = self.stream_bytes(id)?;
            if content.len() + bytes.len() > MAX_PAGE_CONTENT {
                return Err(Error::Edit(
                    "a page's content is too long to redact safely".into(),
                ));
            }
            content.extend_from_slice(&bytes);
            content.push(b'\n');
        }
        Ok(content)
    }

    /// Gives the page what a walk of its `content` redrew, and takes off it
    /// what nothing there uses any more. In the page's own resources, so
    /// another page sharing them keeps drawing the originals.
    fn adopt(
        &mut self,
        page_id: ObjectId,
        content: &[u8],
        dropped: &BTreeSet<(walk::Group, Vec<u8>)>,
        names: Vec<(walk::Group, Vec<u8>, ObjectId)>,
    ) -> Result<()> {
        if names.is_empty() && dropped.is_empty() {
            return Ok(());
        }
        let still = walk::used_names(content);
        self.own_resources(page_id)?;
        for used in dropped.iter().filter(|used| !still.contains(used)) {
            self.own_group(page_id, used.0.key())?.remove(&used.1);
        }
        for (group, name, id) in names {
            self.own_group(page_id, group.key())?
                .set(name, Object::Reference(id));
        }
        Ok(())
    }

    fn redact_page(
        &mut self,
        page_id: ObjectId,
        seen: Rect,
        work: &Work,
        report: &mut RedactReport,
        gone: &mut HashSet<ObjectId>,
        redrawn: &mut Redrawn,
    ) -> Result<()> {
        let mut looks = self.looks_of(page_id, &work.applied);
        let content = self.content_as_one(page_id)?;
        let resources = self.page_resources(page_id).cloned().unwrap_or_default();
        let mut walker = Walker::new(self, &work.marks, &work.letters, &work.signs, seen);
        let outcome = walker.walk(&content, &resources, Matrix::IDENTITY, 0)?;
        report.add(walker.counts);
        let inner = std::mem::take(&mut walker.inner);
        for (original, copy) in std::mem::take(&mut walker.redrawn) {
            redrawn.entry(original).or_default().push((page_id, copy));
        }
        for left_out in std::mem::take(&mut walker.unread) {
            redrawn.entry(left_out).or_default();
        }
        let said = std::mem::take(&mut walker.said);
        if !said.is_empty() {
            for object in self.doc.objects.values_mut() {
                crate::hidden::visit_dicts_mut(object, 0, &mut |d| {
                    if said.contains(d) {
                        walk::unsaid(d);
                    }
                });
            }
        }
        let mut content = outcome.content.unwrap_or(content);
        self.adopt(page_id, &content, &outcome.dropped, outcome.names)?;
        if let Some([r, g, b]) = work.fill {
            looks.push(Look::Filled(format!("{r} {g} {b} rg"), work.marks.clone()));
        }
        if !looks.is_empty() {
            // Back to the page's own space, then a box over each mark. Chrome
            // scales a page at its start and never takes that back: painted
            // in it, the boxes were small and over other words.
            content = crate::blocks::settled(content);
            content.extend(self.looks_drawn(page_id, looks)?);
        }
        let mut stream = Stream::new(Dictionary::new(), content);
        let _ = stream.compress();
        let id = self.doc.add_object(stream);
        self.set_contents(page_id, Object::Reference(id))?;
        if let Ok(page) = self.doc.get_dictionary_mut(page_id) {
            for key in [
                b"Thumb".as_slice(),
                b"PieceInfo",
                b"Metadata",
                b"AA",
                b"AF",
                b"ID",
                b"SeparationInfo",
            ] {
                page.remove(key);
            }
        }
        self.forget_own_words(page_id);
        let copies: Vec<ObjectId> = (redrawn.values().flatten())
            .filter(|(page, _)| *page == page_id)
            .filter_map(|(_, copy)| *copy)
            .collect();
        self.drop_undrawn(page_id, &copies)?;
        let before = gone.len();
        self.drop_annotations_over(page_id, work, gone, report);
        if !outcome.mcids.is_empty() || !inner.is_empty() || gone.len() > before {
            self.forget_structure(page_id, &outcome.mcids, &inner, gone);
        }
        Ok(())
    }

    /// Takes off the page's list what nothing on it draws or uses: forms,
    /// pictures, patterns, settings, letters that are drawings, and properties
    /// that say words (`idle_in`). The same of the `copies` its forms were
    /// redrawn as.
    fn drop_undrawn(&mut self, page_id: ObjectId, copies: &[ObjectId]) -> Result<()> {
        let found = self.drawn_by(&[page_id], true);
        let listed = self.page_resources(page_id);
        let idle = listed.map_or(vec![], |list| self.idle_in(list, &found));
        let mut lists: Vec<(ObjectId, Dictionary)> = Vec::new();
        for id in copies {
            let held = self.doc.get_object(*id).and_then(Object::as_stream).ok();
            let held = held.and_then(|s| self.dict_of(s.dict.get(b"Resources").ok()?));
            let Some(list) = held else {
                continue;
            };
            let idle = self.idle_in(list, &found);
            if idle.is_empty() {
                continue;
            }
            let mut list = list.clone();
            for (group, name) in idle {
                let held = list.get(group).ok().and_then(|o| self.dict_of(o));
                let mut held = held.cloned().unwrap_or_default();
                held.remove(&name);
                list.set(group, Object::Dictionary(held));
            }
            lists.push((*id, list));
        }
        for (id, list) in lists {
            if let Ok(Object::Stream(form)) = self.doc.get_object_mut(id) {
                form.dict.set("Resources", Object::Dictionary(list));
            }
        }
        if !idle.is_empty() {
            self.own_resources(page_id)?;
            for (group, name) in idle {
                self.own_group(page_id, group)?.remove(&name);
            }
        }
        Ok(())
    }

    /// What the page says of itself in words goes: the names of its parts to
    /// measure in (`/VP`), and what only the program that wrote it knows.
    fn forget_own_words(&mut self, page_id: ObjectId) {
        const KNOWN: [&[u8]; 27] = [
            b"Type",
            b"Parent",
            b"LastModified",
            b"Resources",
            b"MediaBox",
            b"CropBox",
            b"BleedBox",
            b"TrimBox",
            b"ArtBox",
            b"BoxColorInfo",
            b"Contents",
            b"Rotate",
            b"Group",
            b"B",
            b"Dur",
            b"Trans",
            b"Annots",
            b"StructParents",
            b"PZ",
            b"Tabs",
            b"TemplateInstantiated",
            b"PresSteps",
            b"UserUnit",
            b"VP",
            b"OutputIntents",
            b"DPart",
            b"Hid",
        ];
        let Ok(page) = self.doc.get_dictionary(page_id) else {
            return;
        };
        let wordy: Vec<Vec<u8>> = (page.iter())
            .filter(|(key, held)| !KNOWN.contains(&&key[..]) && !self.wordless(held, 0))
            .map(|(key, _)| key.clone())
            .collect();
        let parts = page.get(b"VP").ok().and_then(|o| match o {
            Object::Reference(id) => self.doc.get_object(*id).ok(),
            o => Some(o),
        });
        let parts: Option<Vec<Object>> = parts.and_then(|o| o.as_array().ok()).map(|parts| {
            let nameless = |part: &Object| match self.dict_of(part) {
                Some(part) => {
                    let mut part = part.clone();
                    part.remove(b"Name");
                    Object::Dictionary(part)
                }
                None => part.clone(),
            };
            parts.iter().map(nameless).collect()
        });
        if let Ok(page) = self.doc.get_dictionary_mut(page_id) {
            for key in wordy {
                page.remove(&key);
            }
            if let Some(parts) = parts {
                page.set("VP", Object::Array(parts));
            }
        }
    }

    /// Whether `o` holds numbers and names only, and can say nothing. What is
    /// not looked into may say something.
    fn wordless(&self, o: &Object, depth: usize) -> bool {
        match o {
            Object::Null
            | Object::Boolean(_)
            | Object::Integer(_)
            | Object::Real(_)
            | Object::Name(_) => true,
            Object::Array(list) if depth < 4 => list.iter().all(|o| self.wordless(o, depth + 1)),
            Object::Reference(id) if depth == 0 => {
                let held = self.doc.get_object(*id);
                held.is_ok_and(|o| self.wordless(o, depth + 1))
            }
            _ => false,
        }
    }

    /// The page's annotations as its dictionary lists them.
    fn annots_of(&self, page_id: ObjectId) -> Vec<Object> {
        self.doc
            .get_dictionary(page_id)
            .ok()
            .and_then(|p| p.get(b"Annots").ok())
            .and_then(|a| match a {
                Object::Reference(id) => self.doc.get_object(*id).ok(),
                o => Some(o),
            })
            .and_then(|a| a.as_array().ok().cloned())
            .unwrap_or_default()
    }

    fn dict_of<'a>(&'a self, a: &'a Object) -> Option<&'a Dictionary> {
        match a {
            Object::Reference(id) => self.doc.get_dictionary(*id).ok(),
            Object::Dictionary(d) => Some(d),
            _ => None,
        }
    }

    fn is_redact(&self, a: &Object) -> bool {
        self.dict_of(a).is_some_and(|d| subtype(d) == b"Redact")
    }

    /// An array of numbers, wherever it is kept.
    fn numbers(&self, o: Option<&Object>) -> Option<Vec<f32>> {
        let array = match o? {
            Object::Reference(id) => self.doc.get_object(*id).ok()?,
            o => o,
        };
        Some(array.as_array().ok()?.iter().filter_map(num).collect())
    }

    fn annot_rect(&self, d: &Dictionary) -> Option<Rect> {
        match self.numbers(d.get(b"Rect").ok())?[..] {
            [a, b, c, d] => Some([a.min(c), b.min(d), a.max(c), b.max(d)]),
            _ => None,
        }
    }

    /// How each of the page's redactions `applied` says it is drawn once it
    /// is: its overlay (`/RO`, where its colour and its words are), or else
    /// its colour (`/IC`) over its boxes.
    fn looks_of(&self, page_id: ObjectId, applied: &BTreeSet<usize>) -> Vec<Look> {
        let annots = self.annots_of(page_id);
        let of = |at: &usize| {
            let d = self.dict_of(annots.get(*at)?)?;
            if let Ok(Object::Reference(overlay)) = d.get(b"RO") {
                // Placed on its box as an appearance is on its own.
                let mut as_drawn = d.clone();
                let mut ap = Dictionary::new();
                ap.set("N", Object::Reference(*overlay));
                as_drawn.set("AP", Object::Dictionary(ap));
                if let Some((form, place)) = self.flattened_placement(&as_drawn) {
                    return Some(Look::Overlay(form, place));
                }
            }
            let colour = match self.numbers(d.get(b"IC").ok())?[..] {
                [g] => format!("{g} g"),
                [r, g, b] => format!("{r} {g} {b} rg"),
                [c, m, y, k] => format!("{c} {m} {y} {k} k"),
                _ => return None,
            };
            let quads = self.numbers(d.get(b"QuadPoints").ok()).unwrap_or_default();
            let mut boxes: Vec<Rect> = quads
                .as_chunks::<8>()
                .0
                .iter()
                .map(|quad| around(quad))
                .collect();
            if boxes.is_empty() {
                boxes.extend(self.annot_rect(d));
            }
            Some(Look::Filled(colour, boxes))
        };
        applied.iter().filter_map(of).collect()
    }

    /// The drawing of `looks`, in the page's own space, their overlays given
    /// a name in the page's resources.
    fn looks_drawn(&mut self, page_id: ObjectId, looks: Vec<Look>) -> Result<Vec<u8>> {
        let mut out = String::new();
        let mut next = 1usize;
        for look in looks {
            match look {
                Look::Filled(colour, boxes) => {
                    out.push_str(&format!("\nq {colour}"));
                    for [x0, y0, x1, y1] in boxes {
                        out.push_str(&format!(" {x0} {y0} {} {} re", x1 - x0, y1 - y0));
                    }
                    out.push_str(" f Q");
                }
                Look::Overlay(form, Matrix([a, b, c, d, e, f])) => {
                    self.own_resources(page_id)?;
                    let drawings = self.own_group(page_id, walk::Group::XObject.key())?;
                    let name = loop {
                        let name = format!("WqRedacted{next}");
                        next += 1;
                        if !drawings.has(name.as_bytes()) {
                            break name;
                        }
                    };
                    drawings.set(name.as_bytes().to_vec(), Object::Reference(form));
                    out.push_str(&format!("\nq {a} {b} {c} {d} {e} {f} cm /{name} Do Q"));
                }
            }
        }
        out.push('\n');
        Ok(out.into_bytes())
    }

    /// Takes off the page every annotation whose box meets a mark, the
    /// redactions that were applied, and the popups of and replies to those
    /// that go.
    ///
    /// An annotation goes when a quarter of it, or of the mark, is over the
    /// other. At any touch, a word took a comment on the line beside it, and
    /// a filled box of a form, which the page view had kept (the judge of
    /// row L76, 2027-01-01); and a link's box is as tall as its line, which
    /// the line above may reach into. What it is measured by is what it
    /// marks or draws, not the box round all of that (`annot_shape`). A
    /// redaction that still waits stays.
    fn drop_annotations_over(
        &mut self,
        page_id: ObjectId,
        work: &Work,
        gone: &mut HashSet<ObjectId>,
        report: &mut RedactReport,
    ) {
        let annots = self.annots_of(page_id);
        let area = |r: &Rect| (r[2] - r[0]).max(0.0) * (r[3] - r[1]).max(0.0);
        let much = |r: &Rect, least: f32| {
            work.marks.iter().any(|m| {
                let both = [
                    m[0].max(r[0]),
                    m[1].max(r[1]),
                    m[2].min(r[2]),
                    m[3].min(r[3]),
                ];
                both[0] < both[2]
                    && both[1] < both[3]
                    && area(&both) >= least * area(m).min(area(r))
            })
        };
        let crossed = |line: &[(f32, f32); 2]| work.marks.iter().any(|m| crosses(line, m));
        let over = |d: &Dictionary| match subtype(d) {
            // A popup goes with what it belongs to.
            b"Redact" | b"Popup" => false,
            _ => match self.annot_shape(d) {
                Shape::Boxes(boxes, least) => boxes.iter().any(|r| much(r, least)),
                Shape::Lines(lines) => lines.iter().any(crossed),
            },
        };
        let mut going: Vec<bool> = annots
            .iter()
            .enumerate()
            .map(|(at, a)| work.applied.contains(&at) || self.dict_of(a).is_some_and(over))
            .collect();
        // A popup goes with the annotation it belongs to, and a reply with
        // what it answers, as far as the answers go.
        let mut with: HashMap<ObjectId, Vec<usize>> = HashMap::new();
        for (at, d) in annots.iter().map(|a| self.dict_of(a)).enumerate() {
            let to = match d.map(subtype) {
                Some(b"Redact") | None => None,
                Some(b"Popup") => d.and_then(|d| d.get(b"Parent").ok()),
                Some(_) => d.and_then(|d| d.get(b"IRT").ok()),
            };
            if let Some(Ok(to)) = to.map(Object::as_reference) {
                with.entry(to).or_default().push(at);
            }
        }
        let mut dropped: HashSet<ObjectId> = HashSet::new();
        let mut next: Vec<usize> = (0..annots.len()).filter(|at| going[*at]).collect();
        while let Some(at) = next.pop() {
            going[at] = true;
            let Ok(id) = annots[at].as_reference() else {
                continue;
            };
            if dropped.insert(id) {
                next.extend(with.remove(&id).unwrap_or_default());
            }
        }
        if !going.contains(&true) {
            return;
        }
        let kept: Vec<Object> = (annots.iter().zip(&going))
            .filter(|(_, going)| !**going)
            .map(|(a, _)| a.clone())
            .collect();
        if let Ok(page) = self.doc.get_dictionary_mut(page_id) {
            if kept.is_empty() {
                page.remove(b"Annots");
            } else {
                page.set("Annots", Object::Array(kept));
            }
        }
        for (at, (a, _)) in annots
            .iter()
            .zip(&going)
            .enumerate()
            .filter(|(_, (_, going))| **going)
        {
            match self.dict_of(a).map(subtype) {
                _ if work.applied.contains(&at) => {}
                None | Some(b"Link" | b"Popup" | b"Redact") => {}
                Some(b"Widget") => report.fields += 1,
                Some(_) => report.comments += 1,
            }
        }
        gone.extend(dropped);
    }

    /// Where an annotation is on the page: the lines of text it marks, the
    /// lines it is drawn of, or its box. A line drawn round a table is not
    /// over every word in it.
    fn annot_shape(&self, d: &Dictionary) -> Shape {
        let rect = self.annot_rect(d);
        let boxes = || Shape::Boxes(rect.into_iter().collect(), 0.25);
        let pairs = |numbers: Vec<f32>| -> Vec<(f32, f32)> {
            let (pairs, _) = numbers.as_chunks::<2>();
            pairs.iter().map(|[x, y]| (*x, *y)).collect()
        };
        let joined = |points: &[(f32, f32)]| -> Vec<[(f32, f32); 2]> {
            points.array_windows::<2>().copied().collect()
        };
        let filled = || {
            self.numbers(d.get(b"IC").ok())
                .is_some_and(|c| !c.is_empty())
        };
        let lines = match subtype(d) {
            b"Highlight" | b"Underline" | b"StrikeOut" | b"Squiggly" => {
                let quads = self.numbers(d.get(b"QuadPoints").ok()).unwrap_or_default();
                let quads: Vec<Rect> = (quads.as_chunks::<8>().0.iter())
                    .map(|quad| around(quad))
                    .collect();
                return if quads.is_empty() {
                    boxes()
                } else {
                    // Lines of text reach into one another: one it marks
                    // is half under a mark over its words, and up to a
                    // third under one over the line beside it.
                    Shape::Boxes(quads, 0.5)
                };
            }
            b"Ink" => {
                let strokes = match d.get(b"InkList") {
                    Ok(Object::Reference(id)) => self.doc.get_object(*id).ok(),
                    Ok(o) => Some(o),
                    Err(_) => None,
                };
                let strokes = strokes.and_then(|s| s.as_array().ok());
                (strokes.into_iter().flatten())
                    .filter_map(|stroke| self.numbers(Some(stroke)))
                    .flat_map(|stroke| {
                        let points = pairs(stroke);
                        match points[..] {
                            [dot] => vec![[dot, dot]],
                            _ => joined(&points),
                        }
                    })
                    .collect()
            }
            b"Line" => joined(&pairs(self.numbers(d.get(b"L").ok()).unwrap_or_default())),
            b"PolyLine" => joined(&pairs(
                self.numbers(d.get(b"Vertices").ok()).unwrap_or_default(),
            )),
            b"Polygon" if !filled() => {
                let mut points = pairs(self.numbers(d.get(b"Vertices").ok()).unwrap_or_default());
                points.extend(points.first().copied());
                joined(&points)
            }
            b"Square" | b"Circle" if !filled() => match rect {
                Some([x0, y0, x1, y1]) if subtype(d) == b"Square" => {
                    joined(&[(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)])
                }
                Some([x0, y0, x1, y1]) => {
                    let (w, h) = ((x1 - x0) / 2.0, (y1 - y0) / 2.0);
                    let round: Vec<(f32, f32)> = (0..=48)
                        .map(|k| (k as f32 * std::f32::consts::PI / 24.0).sin_cos())
                        .map(|(s, c)| (x0 + w + w * c, y0 + h + h * s))
                        .collect();
                    joined(&round)
                }
                None => vec![],
            },
            _ => vec![],
        };
        if lines.is_empty() {
            boxes()
        } else {
            Shape::Lines(lines)
        }
    }

    /// A field whose every widget went goes too, up its tree: its value
    /// would otherwise stay in the file with nothing to show it.
    fn forget_fields_of(&self, gone: &mut HashSet<ObjectId>) {
        let mut queue: Vec<ObjectId> = gone.iter().copied().collect();
        let mut steps = 0;
        while let Some(id) = queue.pop() {
            steps += 1;
            if steps > 100_000 {
                break;
            }
            let Some(parent) = self
                .doc
                .get_dictionary(id)
                .ok()
                .and_then(|d| d.get(b"Parent").ok())
                .and_then(|p| p.as_reference().ok())
            else {
                continue;
            };
            if gone.contains(&parent) {
                continue;
            }
            let Ok(dict) = self.doc.get_dictionary(parent) else {
                continue;
            };
            // Only a field: an annotation's /Parent may be its markup's.
            if !dict.has(b"Kids") {
                continue;
            }
            let kids: Vec<ObjectId> = match dict.get(b"Kids") {
                Ok(Object::Array(k)) => k.iter().filter_map(|k| k.as_reference().ok()).collect(),
                Ok(Object::Reference(r)) => self
                    .doc
                    .get_object(*r)
                    .ok()
                    .and_then(|a| a.as_array().ok())
                    .map(|k| k.iter().filter_map(|k| k.as_reference().ok()).collect())
                    .unwrap_or_default(),
                _ => vec![],
            };
            if kids.iter().all(|k| gone.contains(k)) {
                gone.insert(parent);
                queue.push(parent);
            }
        }
    }

    /// Makes the file forget what was redrawn: no page uses the originals any
    /// more, but a tagged file's structure still pointed at each form it has
    /// words in (`/Stm`, as Chrome writes them for see-through words) and kept
    /// it in the file with the redacted words drawn whole (the judge of row
    /// L68, 2027-01-01). Such a pointer is turned to the copy, and any other
    /// to nothing. One that another page still draws stays as it is there.
    fn forget_originals(&mut self, redrawn: &Redrawn) {
        if redrawn.is_empty() {
            return;
        }
        // A page may name a picture it does not draw: the pages are read only
        // where that matters.
        let mut drawn = self.reached_from_pages();
        if redrawn.keys().any(|id| drawn.contains(id)) {
            drawn = self.drawn_by_pages();
        }
        // Where a pointer to `original` from `page` is to lead: `None` to
        // leave it, `Some(None)` to take it out.
        let led = |original: &ObjectId, page: Option<ObjectId>| -> Option<Option<ObjectId>> {
            let copies = redrawn.get(original)?;
            let here = copies.iter().filter(|(p, _)| Some(*p) == page);
            let there = copies.iter().filter(|_| !drawn.contains(original));
            let mut found = here.chain(there).map(|(_, copy)| *copy).peekable();
            found.peek()?;
            Some(found.flatten().next())
        };
        // Whether the pointer is to go.
        let turned = |d: &mut Dictionary, page: Option<ObjectId>| -> bool {
            let key: &[u8] = if d.has(b"Stm") { b"Stm" } else { b"Obj" };
            let Ok(original) = d.get(key).and_then(Object::as_reference) else {
                return false;
            };
            let page = d.get(b"Pg").and_then(Object::as_reference).ok().or(page);
            match led(&original, page) {
                Some(Some(copy)) => d.set(key, Object::Reference(copy)),
                Some(None) => return true,
                None => {}
            }
            false
        };
        // What the elements hold that is an object of its own (a pointer, or a
        // list of them), and the page of the element that holds it.
        let mut held: Vec<(ObjectId, Option<ObjectId>)> = Vec::new();
        let sift = |kids: &mut Vec<Object>, page, held: &mut Vec<_>| {
            kids.retain_mut(|kid| match kid {
                Object::Dictionary(kid) => !turned(kid, page),
                Object::Reference(id) => {
                    held.push((*id, page));
                    true
                }
                _ => true,
            });
        };
        for object in self.doc.objects.values_mut() {
            crate::hidden::visit_dicts_mut(object, 0, &mut |d| {
                let page = d.get(b"Pg").and_then(Object::as_reference).ok();
                let whole = match d.get_mut(b"K") {
                    Ok(Object::Array(kids)) => {
                        sift(kids, page, &mut held);
                        false
                    }
                    Ok(Object::Dictionary(kid)) => turned(kid, page),
                    Ok(Object::Reference(id)) => {
                        held.push((*id, page));
                        false
                    }
                    _ => false,
                };
                if whole {
                    d.remove(b"K");
                }
            });
        }
        let mut cut: HashSet<ObjectId> = HashSet::new();
        let mut seen: HashSet<ObjectId> = HashSet::new();
        while let Some((id, page)) = held.pop() {
            if !seen.insert(id) {
                continue;
            }
            match self.doc.objects.get_mut(&id) {
                Some(Object::Array(kids)) => sift(kids, page, &mut held),
                Some(Object::Dictionary(d)) if d.has(b"Stm") || d.has(b"Obj") => {
                    if turned(d, page) {
                        cut.insert(id);
                    }
                }
                _ => {}
            }
        }
        cut.extend(redrawn.keys().filter(|id| !drawn.contains(id)));
        self.cut_references_to(&cut);
    }

    /// Every object the pages reach.
    fn reached_from_pages(&self) -> HashSet<ObjectId> {
        let mut reached = HashSet::new();
        let mut queue = self.pages.clone();
        while let Some(id) = queue.pop() {
            if reached.insert(id) {
                if let Ok(object) = self.doc.get_object(id) {
                    crate::hidden::collect_refs(object, &mut queue, 0);
                }
            }
        }
        reached
    }

    /// The kids of the structure element `id`. Those written within it are made
    /// objects of their own first, as the rules ask, so that each is looked at.
    fn structure_kids(&mut self, id: ObjectId) -> Vec<Object> {
        let held = self.doc.get_dictionary(id).ok();
        let mut kids: Vec<Object> = match held.and_then(|d| d.get(b"K").ok()) {
            Some(Object::Array(k)) => k.clone(),
            Some(Object::Reference(r)) => match self.doc.get_object(*r) {
                Ok(Object::Array(k)) => k.clone(),
                _ => vec![Object::Reference(*r)],
            },
            Some(k) => vec![k.clone()],
            None => vec![],
        };
        let within = |kid: &Object| {
            matches!(kid, Object::Dictionary(d)
                if d.has(b"S") && !d.has(b"MCID") && !d.has(b"Obj"))
        };
        if kids.iter().any(within) {
            for kid in kids.iter_mut().filter(|kid| within(kid)) {
                *kid = Object::Reference(self.doc.add_object(kid.clone()));
            }
            if let Ok(element) = self.doc.get_dictionary_mut(id) {
                element.set("K", Object::Array(kids.clone()));
            }
        }
        kids
    }

    /// What the attributes of the element `id` say in words goes: what a table
    /// is about, and properties a program gave it. How it is set stays. They
    /// may be shared, so the element gets its own.
    fn forget_attributes_of(&mut self, id: ObjectId) {
        let held = self.doc.get_dictionary(id).ok();
        let held = held.and_then(|d| d.get(b"A").ok());
        if let Some(left) = held.and_then(|held| self.without_words(held)) {
            if let Ok(element) = self.doc.get_dictionary_mut(id) {
                element.set("A", left);
            }
        }
    }

    /// Attributes (one, or a list of them) without what says something in
    /// words; `None` when nothing does.
    fn without_words(&self, attributes: &Object) -> Option<Object> {
        let resolved = |o: &Object| match o {
            Object::Reference(id) => self.doc.get_object(*id).cloned().unwrap_or(Object::Null),
            o => o.clone(),
        };
        let mut held = match resolved(attributes) {
            Object::Array(list) => list.iter().map(resolved).collect(),
            one => vec![one],
        };
        let mut changed = false;
        for attribute in &mut held {
            if let Object::Stream(s) = attribute {
                // Its words are the stream; how it is set stands in its dictionary.
                *attribute = Object::Dictionary(s.dict.clone());
                changed = true;
            }
            let Object::Dictionary(d) = attribute else {
                continue;
            };
            let owner = d.get(b"O").and_then(Object::as_name);
            let words: Vec<Vec<u8>> = match owner {
                Ok(b"UserProperties") => d.iter().map(|(key, _)| key.clone()).collect(),
                // Whose attribute it is, and the cells that are its headings:
                // what of those was redacted goes by itself.
                _ => (d.iter())
                    .filter(|(key, _)| !matches!(&key[..], b"O" | b"NS" | b"Headers"))
                    .filter(|(_, value)| !self.wordless(value, 0))
                    .map(|(key, _)| key.clone())
                    .collect(),
            };
            changed |= !words.is_empty();
            for key in words {
                d.remove(&key);
            }
        }
        changed.then_some(Object::Array(held))
    }

    /// The same of the classes that `elements` name, whose attributes are kept
    /// once for all elements of a class.
    fn forget_classes_of(&mut self, root: ObjectId, elements: &BTreeSet<ObjectId>) {
        let mut named: BTreeSet<Vec<u8>> = BTreeSet::new();
        for id in elements {
            let held = self.doc.get_dictionary(*id).ok();
            let held = held.and_then(|d| d.get(b"C").ok()).map(|o| match o {
                Object::Reference(id) => self.doc.get_object(*id).unwrap_or(&Object::Null),
                o => o,
            });
            match held {
                Some(Object::Name(name)) => {
                    named.insert(name.clone());
                }
                Some(Object::Array(list)) => {
                    named.extend(
                        list.iter()
                            .filter_map(|o| o.as_name().ok())
                            .map(<[u8]>::to_vec),
                    );
                }
                _ => {}
            }
        }
        let map = self.doc.get_dictionary(root).ok();
        let map = map.and_then(|d| self.dict_of(d.get(b"ClassMap").ok()?));
        let Some(map) = map else {
            return;
        };
        let left: Vec<(Vec<u8>, Object)> = (named.into_iter())
            .filter_map(|name| {
                let left = self.without_words(map.get(&name).ok()?)?;
                Some((name, left))
            })
            .collect();
        if left.is_empty() {
            return;
        }
        let mut map = map.clone();
        for (name, attributes) in left {
            map.set(name, attributes);
        }
        if let Ok(root) = self.doc.get_dictionary_mut(root) {
            root.set("ClassMap", Object::Dictionary(map));
        }
    }

    /// The names (`/ID`) of the structure elements `own` go, from them, from
    /// the tree of all names and from the cells that name one as their heading:
    /// some programs make them of the element's words.
    fn forget_names_of(&mut self, root: ObjectId, own: &BTreeSet<ObjectId>) {
        let mut gone: HashSet<Vec<u8>> = HashSet::new();
        for id in own {
            if let Ok(element) = self.doc.get_dictionary_mut(*id) {
                if let Some(Object::String(name, _)) = element.remove(b"ID") {
                    gone.insert(name);
                }
            }
        }
        let tree = self.doc.get_dictionary(root).ok();
        let tree = tree.and_then(|d| d.get(b"IDTree").ok()).cloned();
        let mut left: Vec<Object> = Vec::new();
        let mut next: Vec<Object> = tree.iter().cloned().collect();
        let mut seen: HashSet<ObjectId> = HashSet::new();
        while let Some(node) = next.pop() {
            // Each is looked into once, however they name one another.
            if node.as_reference().is_ok_and(|id| !seen.insert(id)) {
                continue;
            }
            let Some(node) = self.dict_of(&node) else {
                continue;
            };
            let list = |key: &[u8]| -> &[Object] {
                let held = node.get(key).ok().and_then(|o| match o {
                    Object::Reference(id) => self.doc.get_object(*id).ok(),
                    o => Some(o),
                });
                held.and_then(|o| o.as_array().ok()).map_or(&[], |a| a)
            };
            next.extend(list(b"Kids").iter().rev().cloned());
            for pair in list(b"Names").as_chunks::<2>().0 {
                let [Object::String(name, _), held] = pair else {
                    continue;
                };
                if gone.contains(name) || held.as_reference().is_ok_and(|id| own.contains(&id)) {
                    gone.insert(name.clone());
                } else {
                    left.extend(pair.iter().cloned());
                }
            }
        }
        if gone.is_empty() {
            return;
        }
        if tree.is_some() {
            // One list, in the order it was: the nodes said their first and
            // last names too.
            let mut all = Dictionary::new();
            all.set("Names", Object::Array(left));
            if let Ok(d) = self.doc.get_dictionary_mut(root) {
                d.set("IDTree", Object::Dictionary(all));
            }
        }
        for object in self.doc.objects.values_mut() {
            crate::hidden::visit_dicts_mut(object, 0, &mut |d| {
                if let Ok(Object::Array(names)) = d.get_mut(b"Headers") {
                    names.retain(|n| !matches!(n, Object::String(n, _) if gone.contains(n)));
                }
            });
        }
    }

    /// Takes what says it again off every structure element that holds one of
    /// `mcids` on the page, one of `inner` in a form drawn there, or an
    /// annotation that is `gone`, and off the elements above it: a replacement text or a title there would still say what was
    /// cut.
    fn forget_structure(
        &mut self,
        page_id: ObjectId,
        mcids: &BTreeSet<i64>,
        inner: &BTreeSet<(ObjectId, i64)>,
        gone: &HashSet<ObjectId>,
    ) {
        let held = |n: &i64| mcids.contains(n);
        let Some(root) = self
            .doc
            .catalog()
            .ok()
            .and_then(|c| c.get(b"StructTreeRoot").ok())
            .and_then(|r| r.as_reference().ok())
        else {
            return;
        };
        // (element, its page, the elements above it)
        let mut stack: Vec<(ObjectId, Option<ObjectId>, Vec<ObjectId>)> =
            vec![(root, None, vec![])];
        let mut seen: HashSet<ObjectId> = HashSet::new();
        let mut hit: BTreeSet<ObjectId> = BTreeSet::new();
        // Of those, the ones that hold it themselves.
        let mut holders: BTreeSet<ObjectId> = BTreeSet::new();
        while let Some((id, inherited, above)) = stack.pop() {
            if !seen.insert(id) || seen.len() > MAX_ELEMENTS || above.len() > 64 {
                continue;
            }
            let Ok(elem) = self.doc.get_dictionary(id) else {
                continue;
            };
            let page = elem
                .get(b"Pg")
                .ok()
                .and_then(|p| p.as_reference().ok())
                .or(inherited);
            let kids = self.structure_kids(id);
            let mut path = above.clone();
            path.push(id);
            for kid in kids {
                // A pointer to words may be an object of its own.
                let own = match &kid {
                    Object::Reference(r) => self
                        .doc
                        .get_object(*r)
                        .ok()
                        .filter(|own| matches!(own, Object::Dictionary(d) if d.has(b"MCID") || d.has(b"Obj"))),
                    _ => None,
                };
                let holds = match own.unwrap_or(&kid) {
                    Object::Integer(n) => page == Some(page_id) && held(n),
                    Object::Dictionary(d) if d.has(b"Obj") => {
                        let held = d.get(b"Obj").and_then(Object::as_reference);
                        held.is_ok_and(|id| gone.contains(&id))
                    }
                    Object::Dictionary(d) => {
                        let on = d
                            .get(b"Pg")
                            .ok()
                            .and_then(|p| p.as_reference().ok())
                            .or(page);
                        on == Some(page_id)
                            && d.get(b"MCID")
                                .ok()
                                .and_then(|m| m.as_i64().ok())
                                .is_some_and(|m| match d.get(b"Stm") {
                                    Ok(Object::Reference(form)) => inner.contains(&(*form, m)),
                                    _ => held(&m),
                                })
                    }
                    Object::Reference(r) => {
                        stack.push((*r, page, path.clone()));
                        false
                    }
                    _ => false,
                };
                if holds {
                    holders.insert(id);
                    hit.extend(path.iter().copied());
                }
            }
        }
        self.forget_names_of(root, &holders);
        hit.remove(&root);
        self.forget_classes_of(root, &hit);
        for id in hit {
            self.forget_attributes_of(id);
            // What an element is and where it stands. All else says something
            // of it: in words, by how they are spoken, in a file beside it.
            const KEPT: [&[u8]; 12] = [
                b"Type", b"S", b"P", b"ID", b"Ref", b"Pg", b"K", b"A", b"C", b"R", b"Lang", b"NS",
            ];
            if let Ok(d) = self.doc.get_dictionary_mut(id) {
                let all: Vec<Vec<u8>> = d.iter().map(|(key, _)| key.clone()).collect();
                for key in all.iter().filter(|key| !KEPT.contains(&&key[..])) {
                    d.remove(key);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod pattern_tests;

#[cfg(test)]
mod leak_tests;
