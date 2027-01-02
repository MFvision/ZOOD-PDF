//! Pictures for what holds none of its own.
//!
//! A comment or a form field may say only what it is, and leave the drawing
//! (`/AP`) to the reader: a highlight its colour and corners, a field its
//! answer. A form filled in by a company's own system, or by a program that
//! asks for it with `/NeedAppearances`, most often comes so. PDFium, which
//! shows the page on screen, draws them from that; the engine's own drawing
//! left them out of every picture of a page, and flattening such a form, or
//! making it PDF/A, took its answers away for good (2027-01-01).
//!
//! The same program may leave the picture of the empty form behind, or of the
//! answer before, and ask for new ones: those are drawn anew too.
//!
//! Here each is given one, for all of these: for the page's picture in a copy
//! that is only drawn and read (`with_marks_drawn`), for the others in the new file.
use std::collections::BTreeSet;

use lopdf::content::Operation;
use lopdf::{dictionary, Dictionary, Object, ObjectId, Stream};

use super::{numbers, operations_of, says, sole_text, text_block, FLAG_COMBO};
use crate::document::decode_text_string;
use crate::forms::fields::{check_appearance, circle, form_xobject, rotation_matrix};
use crate::{PdfDocument, Result};

/// The faces text is set in when the host gives none: Cairo and Inter, cut to
/// their letters (`scripts/fonts/field-faces.py`).
const ARABIC: &[u8] = include_bytes!("../../assets/fonts/FieldArabic.ttf");
const LATIN: &[u8] = include_bytes!("../../assets/fonts/FieldLatin.ttf");

/// Marks given a picture in one file, and points read of one drawn line: more
/// is a file made to make this slow.
const MAX_MARKS: usize = 20_000;
const MAX_POINTS: usize = 20_000;
/// Letters set and bytes drawn for all of them together: one long answer may
/// be that of every field in the file.
const MAX_WORK: usize = 1_000_000;
/// Bytes of one answer or comment; no box on a page shows more, and fitting a
/// million letters to one took twenty seconds.
const MAX_WORDS: usize = 20_000;
/// Fields above a widget that are asked for what it does not say itself.
const MAX_PARENTS: usize = 32;
const FLAG_RADIO: i64 = 1 << 15;
pub(super) const FLAG_PUSH: i64 = 1 << 16;

/// Whether a field's picture has words in the place for them.
fn has_words(ops: &[Operation]) -> bool {
    let block = text_block(ops).and_then(|(start, end)| ops.get(start..end));
    let shows = |op: &Operation| matches!(op.operator.as_str(), "Tj" | "TJ" | "'" | "\"");
    block.is_some_and(|ops| ops.iter().any(shows))
}

/// What a mark with no picture is, and so how it gets one.
enum Bare {
    /// Lines and shapes, drawn from the annotation's own geometry.
    Shape,
    /// A box with words in it, so many bytes of them: a field's answer, a
    /// button's name, a comment.
    Words(usize),
    /// A field of a file that asks for new pictures, with so many bytes of
    /// answer: the one it has is of something else, or may be.
    Old(usize),
    /// A tick box or a radio button, one picture for each state.
    Tick { on: Vec<u8>, ticked: bool },
}

impl PdfDocument {
    /// Whether the page has a mark that says what it is and holds no picture,
    /// or a field in a file that asks for new ones.
    pub fn has_bare_marks(&self, index: usize) -> bool {
        let anew = self.asks_for_looks();
        self.pages.get(index).is_some_and(|page| {
            self.page_annotations(*page)
                .iter()
                .take(MAX_MARKS)
                .any(|(_, annot)| self.bare(annot).is_some() || (anew && is_widget(annot)))
        })
    }

    /// Whether the form asks its reader to draw every field (`/NeedAppearances`).
    fn asks_for_looks(&self) -> bool {
        let asked = self.form_default(b"NeedAppearances");
        asked.is_some_and(|asked| asked.as_bool().unwrap_or(false))
    }

    /// A copy of this document with a picture for each such mark, its objects
    /// under the same numbers: to be drawn and read, not to be saved.
    pub fn with_marks_drawn(&self) -> Result<PdfDocument> {
        let mut copy = self.detached_copy();
        copy.draw_bare_marks(&[ARABIC, LATIN], true, &|_| true)?;
        // Asked still, PDFium draws every field again in a font of its own,
        // Arabic letter by letter.
        let form = copy
            .doc
            .catalog()
            .ok()
            .and_then(|c| c.get(b"AcroForm").ok());
        let form = form.and_then(|form| form.as_reference().ok());
        let form = match form {
            Some(id) => copy.doc.get_dictionary_mut(id).ok(),
            None => {
                let catalog = copy.doc.catalog_mut().ok();
                catalog.and_then(|c| c.get_mut(b"AcroForm").ok()?.as_dict_mut().ok())
            }
        };
        if let Some(form) = form {
            form.remove(b"NeedAppearances");
        }
        Ok(copy)
    }

    /// The same in this document, with the host's own face for Arabic.
    pub(crate) fn draw_bare_marks_in(
        &mut self,
        arabic: Option<&[u8]>,
        blend: bool,
        which: &dyn Fn(&Dictionary) -> bool,
    ) -> Result<usize> {
        self.draw_bare_marks(&[arabic.unwrap_or(ARABIC), LATIN], blend, which)
    }

    /// Gives every bare mark `which` takes a picture; how many were. Without
    /// `blend` a highlight, which would hide its words, is left as it is.
    fn draw_bare_marks(
        &mut self,
        faces: &[&[u8]],
        blend: bool,
        which: &dyn Fn(&Dictionary) -> bool,
    ) -> Result<usize> {
        let anew = self.asks_for_looks();
        let mut words = BTreeSet::new();
        let mut drawn = 0;
        let mut left = MAX_WORK;
        for page in self.pages.clone() {
            let marks: Vec<(usize, Option<ObjectId>, Dictionary, Bare)> = self
                .page_annotations_at(page)
                .into_iter()
                .filter(|(_, _, annot)| which(annot))
                .filter_map(|(at, id, annot)| {
                    let bare = self.bare(annot);
                    let old = || self.old(annot).filter(|_| anew);
                    let bare = bare.or_else(old)?;
                    Some((at, id, annot.clone(), bare))
                })
                .collect();
            for (at, id, annot, bare) in marks {
                let Some(rect) = annot.get(b"Rect").ok().map(|r| self.resolve(r)) else {
                    continue;
                };
                let Some(rect) = numbers(&rect) else {
                    continue;
                };
                // Past the limits it gets a picture with nothing on it: left with
                // none, PDFium makes one up, and takes minutes over the longest.
                let over = drawn >= MAX_MARKS
                    || left == 0
                    || matches!(bare, Bare::Words(long) | Bare::Old(long) if long > left.min(MAX_WORDS));
                let (looks, grown) = match &bare {
                    Bare::Old(long) => {
                        if over {
                            continue;
                        }
                        left -= long;
                        let held = annot.get(b"AP").map(|ap| self.resolve(ap));
                        let held = held
                            .ok()
                            .and_then(|ap| ap.as_dict().ok()?.get(b"N").ok().cloned());
                        (held.unwrap_or(Object::Null), None)
                    }
                    _ if over => (self.nothing_on(rect), None),
                    Bare::Shape => {
                        let drawing = self.shape(&annot, rect, blend);
                        if drawing.is_none() && !blend {
                            continue;
                        }
                        let long = drawing.as_ref().map_or(0, |(s, _)| s.content.len());
                        let fits = long <= left;
                        left = left.saturating_sub(long);
                        match drawing.filter(|_| fits) {
                            Some((stream, grown)) => {
                                (Object::Reference(self.doc.add_object(stream)), grown)
                            }
                            None => (self.nothing_on(rect), None),
                        }
                    }
                    Bare::Words(long) => {
                        left -= long;
                        let frame = self.framed(&annot, rect, blend, "");
                        (Object::Reference(self.doc.add_object(frame)), None)
                    }
                    Bare::Tick { on, .. } => {
                        let yes = self.ticked_box(&annot, rect, blend);
                        let yes = self.doc.add_object(yes);
                        let off = self.framed(&annot, rect, blend, "");
                        let off = self.doc.add_object(off);
                        let states = Dictionary::from_iter([
                            (on.clone(), Object::Reference(yes)),
                            (b"Off".to_vec(), Object::Reference(off)),
                        ]);
                        (Object::Dictionary(states), None)
                    }
                };
                // One written into the page's own list gets a number first.
                let id = match id {
                    Some(id) => id,
                    None => {
                        let id = self.doc.add_object(annot);
                        self.update_array(page, b"Annots", |annots| {
                            if let Some(entry) = annots.get_mut(at) {
                                *entry = Object::Reference(id);
                            }
                        })?;
                        id
                    }
                };
                let Ok(dict) = self.doc.get_dictionary_mut(id) else {
                    continue;
                };
                dict.set("AP", dictionary! { "N" => looks });
                if let Some(rect) = grown {
                    dict.set("Rect", rect.map(Object::Real).to_vec());
                }
                match bare {
                    _ if over => {}
                    Bare::Tick { on, ticked } => {
                        dict.set(
                            "AS",
                            Object::Name(if ticked { on } else { b"Off".to_vec() }),
                        );
                    }
                    Bare::Words(_) | Bare::Old(_) => {
                        words.insert(id);
                    }
                    Bare::Shape => {}
                }
                self.mark_touched(id);
                drawn += 1;
            }
        }
        if !words.is_empty() {
            let others = self.widget_ids().into_iter();
            let keep = others.filter(|id| !words.contains(id)).collect();
            self.redraw(faces, &words, &keep, None)?;
        }
        Ok(drawn)
    }

    /// A picture with nothing on it.
    fn nothing_on(&mut self, rect: [f32; 4]) -> Object {
        let (w, h) = ((rect[2] - rect[0]).max(1.0), (rect[3] - rect[1]).max(1.0));
        let nothing = form_xobject(w, h, None, Vec::new());
        Object::Reference(self.doc.add_object(nothing))
    }

    /// The page's annotations, each with its place in the page's list.
    fn page_annotations_at(&self, page: ObjectId) -> Vec<(usize, Option<ObjectId>, &Dictionary)> {
        let follow = |o| self.doc.dereference(o).ok().map(|(_, o)| o);
        let annots = self.doc.get_dictionary(page).ok();
        let annots = annots.and_then(|page| follow(page.get(b"Annots").ok()?));
        let Some(Ok(annots)) = annots.map(Object::as_array) else {
            return Vec::new();
        };
        let annots = annots.iter().enumerate();
        annots
            .filter_map(|(at, a)| Some((at, a.as_reference().ok(), follow(a)?.as_dict().ok()?)))
            .collect()
    }

    /// What the mark is, when it holds no picture and has something to show.
    fn bare(&self, annot: &Dictionary) -> Option<Bare> {
        let flags = crate::marked::annotation_flags(&self.doc, annot).unwrap_or(0);
        // Hidden, or not for the screen (table 167).
        if flags & (2 | 32) != 0 {
            return None;
        }
        let follow = |o| self.doc.dereference(o).ok().map(|(_, o)| o);
        let looks = annot.get(b"AP").ok().and_then(follow);
        let normal = looks.and_then(|ap| follow(ap.as_dict().ok()?.get(b"N").ok()?));
        if matches!(normal, Some(Object::Stream(_) | Object::Dictionary(_))) {
            return None;
        }
        let [x0, y0, x1, y1] = numbers(&self.resolve(annot.get(b"Rect").ok()?))?;
        let boxed = x1 - x0 >= 1.0 && y1 - y0 >= 1.0;
        match annot.get(b"Subtype").ok()?.as_name().ok()? {
            b"Highlight" | b"Underline" | b"StrikeOut" | b"Squiggly" | b"Square" | b"Circle" => {
                boxed.then_some(Bare::Shape)
            }
            b"Ink" | b"Line" | b"Polygon" | b"PolyLine" => Some(Bare::Shape),
            // An answer to another note is read in that one's window.
            b"Text" => (boxed && !annot.has(b"IRT")).then_some(Bare::Shape),
            b"FreeText" => {
                let says = follow(annot.get(b"Contents").ok()?)?.as_str().ok()?;
                (boxed && !says.is_empty()).then_some(Bare::Words(says.len()))
            }
            b"Widget" if boxed => self.bare_field(annot),
            _ => None,
        }
    }

    /// A field's answer, when the picture it holds is not seen to show it.
    fn old(&self, annot: &Dictionary) -> Option<Bare> {
        let flags = crate::marked::annotation_flags(&self.doc, annot).unwrap_or(0);
        if !is_widget(annot) || flags & (2 | 32) != 0 {
            return None;
        }
        let Some(Object::String(value, _)) = self.held_by(annot, b"V") else {
            return None;
        };
        let text = decode_text_string(&value);
        let looks = self.normal_appearance(annot)?;
        let ops = operations_of(&looks);
        let shown = ops.as_deref().and_then(sole_text);
        let same = |text: &str| shown.as_ref().is_some_and(|(_, shown)| says(shown, text));
        if text.is_empty() || same(&text) || self.held_by(annot, b"PMD").is_some() {
            return None;
        }
        // Shown by a script: the words it makes, where ZOOD runs it, and
        // where not, whatever words the picture has.
        let script = self.script_of(annot, b"F");
        if let Some(script) = script.filter(|script| !script.trim().is_empty()) {
            let right = match crate::forms::run::show(&script, &text) {
                Some(made) => same(&made.text),
                None => ops.as_deref().is_some_and(has_words),
            };
            if right {
                return None;
            }
        }
        Some(Bare::Old(value.len()))
    }

    fn bare_field(&self, annot: &Dictionary) -> Option<Bare> {
        let kind = self.held_by(annot, b"FT")?;
        let flags = self.held_by(annot, b"Ff");
        let flags = flags.and_then(|f| f.as_i64().ok()).unwrap_or(0);
        let value = self.held_by(annot, b"V");
        let mk = annot.get(b"MK").ok().map(|mk| self.resolve(mk));
        let mk = mk.as_ref().and_then(|mk| mk.as_dict().ok());
        let framed = mk.is_some_and(|mk| mk.has(b"BC") || mk.has(b"BG"));
        let written = match &value {
            Some(Object::String(text, _)) => !text.is_empty() && *text != [0xFE, 0xFF],
            Some(Object::Array(items)) => !items.is_empty(),
            _ => false,
        };
        let long = match &value {
            Some(Object::String(text, _)) => text.len(),
            _ => 0,
        };
        let shows = match kind.as_name().ok()? {
            b"Tx" => written,
            b"Ch" => written || (flags & FLAG_COMBO == 0 && self.held_by(annot, b"Opt").is_some()),
            b"Btn" if flags & FLAG_PUSH != 0 => mk.is_some_and(|mk| mk.has(b"CA")),
            b"Btn" => {
                let state = match annot.get(b"AS").ok().map(|s| self.resolve(s)) {
                    Some(state) => Some(state),
                    None => value,
                };
                let state = state.and_then(|s| s.as_name().ok().map(<[u8]>::to_vec));
                let on = state.filter(|s| s != b"Off");
                let ticked = on.is_some();
                return (ticked || framed).then(|| Bare::Tick {
                    on: on.unwrap_or_else(|| b"Yes".to_vec()),
                    ticked,
                });
            }
            _ => return None,
        };
        (shows || framed).then_some(Bare::Words(long))
    }

    /// A field's attribute, from the widget or the nearest field above it.
    fn held_by(&self, annot: &Dictionary, key: &[u8]) -> Option<Object> {
        let mut dict = annot;
        for _ in 0..MAX_PARENTS {
            if let Ok(value) = dict.get(key) {
                return Some(self.resolve(value));
            }
            let (_, parent) = self.doc.dereference(dict.get(b"Parent").ok()?).ok()?;
            dict = parent.as_dict().ok()?;
        }
        None
    }

    fn colour_of(&self, dict: Option<&Dictionary>, key: &[u8], stroke: bool) -> Option<String> {
        let held = self.resolve(dict?.get(key).ok()?);
        colour(&floats(&held, 4), stroke)
    }

    /// The width and dashes of a mark's line: `/BS`, or the older `/Border`.
    fn line_of(&self, annot: &Dictionary) -> Option<(f32, String, bool)> {
        let dashes = |list: Option<Object>| {
            let list = list.map(|d| floats(&d, 8)).unwrap_or_default();
            let good = list.iter().all(|n| *n >= 0.0) && list.iter().any(|n| *n > 0.0);
            let list = if good { list } else { vec![3.0] };
            format!("[{}] 0 d ", spaced(&list))
        };
        if let Some(bs) = annot.get(b"BS").ok().map(|b| self.resolve(b)) {
            let bs = bs.as_dict().ok()?;
            let width = bs
                .get(b"W")
                .ok()
                .and_then(|w| self.resolve(w).as_float().ok());
            let style = bs.get(b"S").ok().and_then(|s| s.as_name().ok());
            let dashed = style == Some(b"D");
            let dashed = dashed.then(|| dashes(bs.get(b"D").ok().map(|d| self.resolve(d))));
            let under = style == Some(b"U");
            return Some((
                limited(width.unwrap_or(1.0)),
                dashed.unwrap_or_default(),
                under,
            ));
        }
        let border = self.resolve(annot.get(b"Border").ok()?);
        let border = border.as_array().ok()?;
        let width = border.get(2)?.as_float().ok()?;
        let dashed = border.get(3).map(|d| dashes(Some(self.resolve(d))));
        Some((limited(width), dashed.unwrap_or_default(), false))
    }

    /// How see-through a comment is, as a graphics state's name and the state;
    /// with `multiply`, a highlight's, which leaves the words under it dark.
    fn see_through(&self, annot: &Dictionary, blend: bool, multiply: bool) -> (String, Dictionary) {
        let held = annot.get(b"CA").ok().map(|ca| self.resolve(ca));
        let alpha = held.and_then(|ca| ca.as_float().ok()).unwrap_or(1.0);
        let mut state = dictionary! { "Type" => "ExtGState" };
        if multiply {
            state.set("BM", "Multiply");
        }
        if (0.0..1.0).contains(&alpha) {
            state.set("ca", alpha);
            state.set("CA", alpha);
        }
        if !blend || state.len() == 1 {
            return (String::new(), Dictionary::new());
        }
        let states = dictionary! { "G0" => state };
        ("/G0 gs ".into(), dictionary! { "ExtGState" => states })
    }

    /// A box's ground and frame with `inside` on it, and the place its words
    /// go (`/Tx BMC … EMC`), which `redraw` fills.
    pub(super) fn framed(
        &self,
        annot: &Dictionary,
        rect: [f32; 4],
        blend: bool,
        inside: &str,
    ) -> Stream {
        let (mut w, mut h) = (rect[2] - rect[0], rect[3] - rect[1]);
        let mk = annot.get(b"MK").ok().map(|mk| self.resolve(mk));
        let mk = mk.as_ref().and_then(|mk| mk.as_dict().ok());
        let field = is_widget(annot);
        // A comment's `/C` is its ground, and its frame is in the colour of its
        // words; typed straight on the page (`/IT`), it has none unless it says so.
        let (ground, frame, line) = if field {
            (
                self.colour_of(mk, b"BG", false),
                self.colour_of(mk, b"BC", true),
                self.line_of(annot).or(Some((1.0, String::new(), false))),
            )
        } else {
            let typed = annot.get(b"IT").and_then(Object::as_name).ok();
            let typed = typed.is_some_and(|kind| kind.starts_with(b"FreeTextType"));
            let usual = (!typed).then(|| (1.0, String::new(), false));
            let line = self.line_of(annot).or(usual);
            let words = annot.get(b"DA").ok().map(|da| self.resolve(da));
            let words =
                words.and_then(|da| Some(super::parse_default_appearance(da.as_str().ok()?)));
            let words = words.and_then(|(_, colour)| colour.into_iter().next_back());
            let values = words.map(|op| floats(&Object::Array(op.operands), 4));
            let frame = values.and_then(|v| colour(&v, true));
            (
                self.colour_of(Some(annot), b"C", false),
                Some(frame.unwrap_or_else(|| "0 G".into())),
                line,
            )
        };
        let turn = mk.and_then(|mk| mk.get(b"R").ok()?.as_i64().ok());
        let turn = turn.unwrap_or(0).rem_euclid(360);
        let matrix = match turn {
            // Turned a quarter, the box is as wide as the other is tall.
            90 | 270 => {
                (w, h) = (h, w);
                rotation_matrix(turn, w, h)
            }
            _ => rotation_matrix(turn, w, h),
        };
        let round = self.is_round(annot);
        let (gs, resources) = if field {
            (String::new(), Dictionary::new())
        } else {
            self.see_through(annot, blend, false)
        };
        let mut ops = format!("q {gs}");
        let outline = |inset: f32| {
            if round {
                circle(w / 2.0, h / 2.0, (w.min(h) / 2.0 - inset).max(0.1))
            } else {
                let (iw, ih) = ((w - 2.0 * inset).max(0.0), (h - 2.0 * inset).max(0.0));
                format!("{inset:.3} {inset:.3} {iw:.3} {ih:.3} re")
            }
        };
        if let Some(ground) = ground {
            ops.push_str(&format!("{ground} {} f ", outline(0.0)));
        }
        if let (Some(frame), Some((width, dashes, under))) = (frame, line) {
            let half = width / 2.0;
            if width > 0.0 && under {
                ops.push_str(&format!(
                    "{frame} {width:.3} w 0 {half:.3} m {w:.3} {half:.3} l S "
                ));
            } else if width > 0.0 {
                ops.push_str(&format!(
                    "{frame} {width:.3} w {dashes}{} S ",
                    outline(half)
                ));
            }
        }
        ops.push_str(inside);
        ops.push_str("\n/Tx BMC\nEMC\nQ\n");
        let mut stream = form_xobject(w, h, matrix, ops.into_bytes());
        stream.dict.set("Resources", resources);
        stream
    }

    /// A radio button, unless it says it is ticked with another sign.
    fn is_round(&self, annot: &Dictionary) -> bool {
        let flags = self.held_by(annot, b"Ff").and_then(|f| f.as_i64().ok());
        flags.unwrap_or(0) & (FLAG_RADIO | FLAG_PUSH) == FLAG_RADIO
            && matches!(self.sign_of(annot), None | Some(b'l'))
    }

    /// The sign a box is ticked with, a letter of ZapfDingbats (`/MK /CA`).
    fn sign_of(&self, annot: &Dictionary) -> Option<u8> {
        let mk = self.resolve(annot.get(b"MK").ok()?);
        let sign = self.resolve(mk.as_dict().ok()?.get(b"CA").ok()?);
        sign.as_str().ok()?.first().copied()
    }

    /// The box with its tick, drawn as a path: no font is needed for it.
    fn ticked_box(&self, annot: &Dictionary, rect: [f32; 4], blend: bool) -> Stream {
        let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
        let (cx, cy, s) = (w / 2.0, h / 2.0, w.min(h));
        let round = self.is_round(annot);
        let half = s * 0.3;
        let sign = match self
            .sign_of(annot)
            .unwrap_or(if round { b'l' } else { b'4' })
        {
            b'l' => format!("0 g {} f ", circle(cx, cy, s * 0.25)),
            b'n' => format!(
                "0 g {} {} {} {} re f ",
                cx - half,
                cy - half,
                half * 2.0,
                half * 2.0
            ),
            b'8' => format!(
                "0 G {} w {} {} m {} {} l {} {} m {} {} l S ",
                (s * 0.1).max(0.8),
                cx - half,
                cy - half,
                cx + half,
                cy + half,
                cx - half,
                cy + half,
                cx + half,
                cy - half
            ),
            b'u' => format!(
                "0 g {} {cy} m {cx} {} l {} {cy} l {cx} {} l f ",
                cx - half,
                cy + half,
                cx + half,
                cy - half
            ),
            _ => {
                let tick = check_appearance(w, h, true, None);
                String::from_utf8_lossy(&tick.content).into_owned()
            }
        };
        self.framed(annot, rect, blend, &sign)
    }

    /// The picture of a comment drawn from its geometry, in the page's own
    /// space, and its box when the drawing goes past the one it has.
    fn shape(
        &self,
        annot: &Dictionary,
        rect: [f32; 4],
        blend: bool,
    ) -> Option<(Stream, Option<[f32; 4]>)> {
        let kind = annot.get(b"Subtype").ok()?.as_name().ok()?;
        let held = |key: &[u8]| {
            let list = annot.get(key).ok().map(|o| self.resolve(o));
            list.map(|o| floats(&o, MAX_POINTS)).unwrap_or_default()
        };
        let highlight = kind == b"Highlight";
        if highlight && !blend {
            return None;
        }
        let (width, dashes, _) = self.line_of(annot).unwrap_or((1.0, String::new(), false));
        let stroke = self.colour_of(Some(annot), b"C", true);
        let stroke = stroke.unwrap_or_else(|| "0 G".into());
        let inside = self.colour_of(Some(annot), b"IC", false);
        let (gs, resources) = self.see_through(annot, blend, highlight);
        let mut ops = format!("q {gs}{width:.3} w {stroke} {dashes}");
        // What the drawing reaches, for a line that leaves its box.
        let mut reach = rect;
        let mut include = |points: &[f32], room: f32| {
            for p in points.as_chunks::<2>().0 {
                reach[0] = reach[0].min(p[0] - room);
                reach[1] = reach[1].min(p[1] - room);
                reach[2] = reach[2].max(p[0] + room);
                reach[3] = reach[3].max(p[1] + room);
            }
        };
        match kind {
            b"Square" | b"Circle" => {
                let rd = held(b"RD");
                let [x0, y0, x1, y1] = match rd.as_slice() {
                    [l, b, r, t] if rd.iter().all(|d| *d >= 0.0) => {
                        [rect[0] + l, rect[1] + b, rect[2] - r, rect[3] - t]
                    }
                    _ => rect,
                };
                let (w, h) = ((x1 - x0 - width).max(0.0), (y1 - y0 - width).max(0.0));
                if let Some(inside) = &inside {
                    ops.push_str(&format!("{inside} "));
                }
                let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
                if kind == b"Square" {
                    ops.push_str(&format!("{} {} {w} {h} re ", cx - w / 2.0, cy - h / 2.0));
                } else {
                    ops.push_str(&oval(cx, cy, w / 2.0, h / 2.0));
                }
                ops.push_str(match (width > 0.0, inside.is_some()) {
                    (true, true) => "B",
                    (true, false) => "S",
                    (false, true) => "f",
                    (false, false) => return None,
                });
            }
            b"Ink" | b"Line" | b"Polygon" | b"PolyLine" => {
                let lists = match kind {
                    b"Ink" => {
                        let lists = self.resolve(annot.get(b"InkList").ok()?);
                        let lists = lists.as_array().ok()?.iter().take(MAX_POINTS);
                        let mut left = MAX_POINTS;
                        lists
                            .map_while(|list| {
                                let some = (left > 0).then(|| floats(&self.resolve(list), left));
                                left = left.saturating_sub(some.as_ref()?.len().max(1));
                                some
                            })
                            .collect()
                    }
                    b"Line" => vec![held(b"L")],
                    _ => vec![held(b"Vertices")],
                };
                ops.push_str("1 J 1 j ");
                let closed = kind == b"Polygon";
                if let Some(inside) = inside.as_ref().filter(|_| kind != b"Ink") {
                    ops.push_str(&format!("{inside} "));
                }
                let mut any = false;
                for list in &lists {
                    // A dot, where a pen was only put down.
                    let dot = [list.first().copied(), list.get(1).copied()];
                    let points: Vec<f32> = match (list.len(), dot) {
                        (2 | 3, [Some(x), Some(y)]) => vec![x, y, x, y],
                        _ => list.clone(),
                    };
                    if points.len() < 4 {
                        continue;
                    }
                    any = true;
                    include(&points, width);
                    path(&mut ops, &points);
                    ops.push_str(match (closed, inside.is_some()) {
                        (true, true) => "b ",
                        (true, false) => "s ",
                        _ => "S ",
                    });
                    if matches!(kind, b"Line" | b"PolyLine") {
                        let ends = annot.get(b"LE").ok().map(|le| self.resolve(le));
                        self.arrows(&mut ops, &mut include, ends, &points, width);
                    }
                }
                if !any || width <= 0.0 {
                    return None;
                }
            }
            b"Highlight" | b"Underline" | b"StrikeOut" | b"Squiggly" => {
                let mut quads = held(b"QuadPoints");
                let [x0, y0, x1, y1] = rect;
                if quads.len() < 8 {
                    quads = vec![x0, y1, x1, y1, x0, y0, x1, y0];
                }
                if highlight {
                    let fill = self.colour_of(Some(annot), b"C", false);
                    ops.push_str(&format!("{} ", fill.unwrap_or_else(|| "1 1 0 rg".into())));
                }
                for quad in quads.as_chunks::<8>().0 {
                    include(quad, 0.0);
                    text_mark(&mut ops, kind, quad);
                }
            }
            b"Text" => note(&mut ops, rect, self.colour_of(Some(annot), b"C", false)),
            _ => return None,
        }
        ops.push_str(" Q");
        let bbox = reach.map(Object::Real).to_vec();
        let stream = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => bbox,
                "Resources" => resources,
            },
            ops.into_bytes(),
        );
        Some((stream, (reach != rect).then_some(reach)))
    }

    /// Arrow heads, where a line says it ends in one.
    fn arrows(
        &self,
        ops: &mut String,
        include: &mut dyn FnMut(&[f32], f32),
        ends: Option<Object>,
        points: &[f32],
        width: f32,
    ) {
        let Some(Object::Array(ends)) = ends else {
            return;
        };
        let n = points.len() / 2 * 2;
        let at = |i: usize| Some((*points.get(i)?, *points.get(i + 1)?));
        let tips = [(at(0), at(2)), (at(n - 2), at(n - 4))];
        for (end, (tip, from)) in ends.iter().zip(tips) {
            let (Some((x, y)), Some((fx, fy))) = (tip, from) else {
                continue;
            };
            let close = match end.as_name() {
                Ok(b"OpenArrow") => "S ",
                Ok(b"ClosedArrow") => "s ",
                _ => continue,
            };
            let long = (fx - x).hypot(fy - y);
            if long < 0.01 {
                continue;
            }
            let (ux, uy) = ((fx - x) / long, (fy - y) / long);
            let size = (width * 6.0).clamp(6.0, 40.0);
            let (back, side) = (size * 0.87, size * 0.5);
            let head = [
                x + ux * back - uy * side,
                y + uy * back + ux * side,
                x,
                y,
                x + ux * back + uy * side,
                y + uy * back - ux * side,
            ];
            include(&head, width);
            path(ops, &head);
            ops.push_str(close);
        }
    }
}

fn is_widget(annot: &Dictionary) -> bool {
    annot.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Widget")
}

/// The numbers of an array, at most `most` of them, none that is not one.
fn floats(held: &Object, most: usize) -> Vec<f32> {
    let items = held.as_array().into_iter().flatten().take(most);
    let numbers = items.filter_map(|n| n.as_float().ok());
    numbers.filter(|n| n.is_finite() && n.abs() < 1e6).collect()
}

fn limited(width: f32) -> f32 {
    if width.is_finite() {
        width.clamp(0.0, 100.0)
    } else {
        1.0
    }
}

fn spaced(numbers: &[f32]) -> String {
    let words: Vec<String> = numbers.iter().map(|n| format!("{n:.3}")).collect();
    words.join(" ")
}

/// A colour's operator: grey, RGB or CMYK by how many numbers it has, and
/// none for an empty one, which is no colour at all.
fn colour(values: &[f32], stroke: bool) -> Option<String> {
    let operator = match (values.len(), stroke) {
        (1, true) => "G",
        (1, false) => "g",
        (3, true) => "RG",
        (3, false) => "rg",
        (4, true) => "K",
        (4, false) => "k",
        _ => return None,
    };
    Some(format!("{} {operator}", spaced(values)))
}

fn path(ops: &mut String, points: &[f32]) {
    for (i, p) in points.as_chunks::<2>().0.iter().enumerate() {
        let step = if i == 0 { "m" } else { "l" };
        ops.push_str(&format!("{:.3} {:.3} {step} ", p[0], p[1]));
    }
}

fn oval(cx: f32, cy: f32, rx: f32, ry: f32) -> String {
    let (kx, ky) = (0.5523 * rx, 0.5523 * ry);
    let p = |x: f32, y: f32| format!("{:.3} {:.3} ", cx + x, cy + y);
    [
        format!("{}m ", p(rx, 0.0)),
        format!("{}{}{}c ", p(rx, ky), p(kx, ry), p(0.0, ry)),
        format!("{}{}{}c ", p(-kx, ry), p(-rx, ky), p(-rx, 0.0)),
        format!("{}{}{}c ", p(-rx, -ky), p(-kx, -ry), p(0.0, -ry)),
        format!("{}{}{}c h ", p(kx, -ry), p(rx, -ky), p(rx, 0.0)),
    ]
    .concat()
}

/// One line's highlight, underline, strike or wave. The four corners are the
/// upper two and then the lower two, as every program writes them, whatever
/// the standard says; words that lean keep their lean.
fn text_mark(ops: &mut String, kind: &[u8], quad: &[f32]) {
    let &[ax, ay, bx, by, mut cx, mut cy, mut dx, mut dy] = quad else {
        return;
    };
    // Round the corner instead, as the standard has it.
    if (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0.0 {
        (cx, cy, dx, dy) = (dx, dy, cx, cy);
    }
    if kind == b"Highlight" {
        path(ops, &[ax, ay, bx, by, dx, dy, cx, cy]);
        ops.push_str("h f ");
        return;
    }
    // A line along the words, `up` of the way from their foot to their top.
    let line = |up: f32| {
        [
            cx + (ax - cx) * up,
            cy + (ay - cy) * up,
            dx + (bx - dx) * up,
            dy + (by - dy) * up,
        ]
    };
    match kind {
        b"StrikeOut" => path(ops, &line(0.5)),
        b"Underline" => path(ops, &line(0.08)),
        _ => {
            let ([fx, fy, tx, ty], [gx, gy, hx, hy]) = (line(0.02), line(0.12));
            let steps = (((tx - fx).hypot(ty - fy)) / 2.0).clamp(1.0, 2000.0) as usize;
            let wave: Vec<f32> = (0..=steps)
                .flat_map(|i| {
                    let along = i as f32 / steps as f32;
                    if i % 2 == 0 {
                        [fx + (tx - fx) * along, fy + (ty - fy) * along]
                    } else {
                        [gx + (hx - gx) * along, gy + (hy - gy) * along]
                    }
                })
                .collect();
            path(ops, &wave);
        }
    }
    ops.push_str("S ");
}

/// A note: a small page of paper with lines on it, at the top of its box.
fn note(ops: &mut String, [x0, y0, x1, top]: [f32; 4], fill: Option<String>) {
    let size = 18.0f32.min(x1 - x0).min(top - y0).max(1.0);
    let fill = fill.unwrap_or_else(|| "1 0.85 0.2 rg".into());
    ops.push_str(&format!(
        "[] 0 d 0.6 w 0.25 G {fill} {:.3} {:.3} {:.3} {:.3} re B ",
        x0 + 0.3,
        top - size + 0.3,
        size - 0.6,
        size - 0.6
    ));
    for (down, across) in [(0.3, 0.8), (0.5, 0.8), (0.7, 0.6)] {
        let y = top - size * down;
        path(ops, &[x0 + size * 0.2, y, x0 + size * across, y]);
        ops.push_str("S ");
    }
}
