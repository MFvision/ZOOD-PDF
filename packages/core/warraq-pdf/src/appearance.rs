//! Appearances for new Arabic text that PDFium cannot draw (ADR-0007).
//!
//! When EmbedPDF sets a form field's value, PDFium writes the field's
//! appearance with the field's own font — Helvetica, as a rule — which has no
//! Arabic glyphs. The value is stored, but the saved file draws nothing where
//! it should be: measured, `BT … ET` with nothing between. Every viewer that
//! shows the stored appearance, which is most of them, shows an empty field.
//!
//! This redraws those appearances with Warraq's shaping (HarfRust, bidi runs
//! in visual order), one subset of a bundled face embedded for all of them,
//! and a ToUnicode that maps back to the text typed. What PDFium drew around
//! the text — border, background — is kept.
//!
//! A field with a format Warraq runs (`forms::script`) is drawn as that format
//! shows it — `1,500.00 ر.س`, `٢٥/٠٣/١٤٤٧ هـ` — not as the number or date it
//! stores: PDFium runs no form scripts, so without this the saved file shows
//! the bare value to every reader that does not run them either.
use std::collections::BTreeSet;

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Object, ObjectId, Stream};
use warraq_text::{base_direction, visual_runs_in, Direction, ShapedGlyph, Shaper};

use crate::document::{decode_text_string, pdf_doc_letter};
use crate::fonts::{embed_subset_font, FontSubset};
use crate::show::{show_line, ShownLine};

mod bare;
mod faces;
use crate::{Error, PdfDocument, Result};
use faces::{beyond_standard, comb_units, Faces, Shaped};

/// What a pass redrew.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct AppearanceReport {
    /// Text fields and combo boxes.
    pub fields: usize,
    /// Text-box comments (FreeText).
    pub comments: usize,
}

/// The resource name the redrawn text uses.
const FONT_NAME: &[u8] = b"WarraqAr";
/// Space between a box's edge and its text, in points.
const PADDING: f32 = 2.0;
/// Field flags (ISO 32000-2, tables 226 and 228).
const FLAG_MULTILINE: i64 = 1 << 12;
const FLAG_PASSWORD: i64 = 1 << 13;
const FLAG_COMBO: i64 = 1 << 17;
/// One box for each letter: the field is divided into `/MaxLen` boxes.
const FLAG_COMB: i64 = 1 << 24;
/// Boxes read of one such field: no line on a page has more.
const MAX_COMB: i64 = 500;
/// Annotation flag: hidden (table 167).
const ANNOT_HIDDEN: i64 = 1 << 1;
/// Options read of one list, as `forms::fields` reads them.
const MAX_OPTIONS: usize = 500;
/// Auto-sized single-line text never grows past this, as in Acrobat.
const AUTO_MAX: f32 = 12.0;
/// Text made smaller to fit its box is never drawn below this.
const MIN_FIT: f32 = 4.0;

/// Text whose letters PDFium's standard fonts do not have: Arabic script,
/// which also writes Persian and Urdu, and its presentation forms.
pub fn needs_shaping(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c as u32,
            0x0600..=0x06FF
                | 0x0750..=0x077F
                | 0x0870..=0x089F
                | 0x08A0..=0x08FF
                | 0xFB50..=0xFDFF
                | 0xFE70..=0xFEFF
        )
    })
}

fn parse(e: impl std::fmt::Display) -> Error {
    Error::Parse(e.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Align {
    /// No `/Q`: the start of the text's own direction.
    Start,
    Left,
    Center,
    Right,
}

/// One appearance to redraw.
struct Job {
    annot: ObjectId,
    comment: bool,
    text: String,
    /// The box the text goes in, in the appearance's own space.
    bbox: [f32; 4],
    /// A drop-down's own text area inside that box, clear of its arrow, as
    /// the appearance being replaced clipped it.
    inner: Option<[f32; 4]>,
    /// The annotation's `/Rect` on the page, which a comment grows with.
    rect: [f32; 4],
    /// The comment's box was made bigger to hold its text.
    grown: bool,
    matrix: Option<Object>,
    /// From the default appearance; 0 means fit the box.
    size: f32,
    /// The colour operators of the default appearance (`0 g`, `1 0 0 rg`),
    /// or red for a negative number its format shows in red.
    color: Vec<Operation>,
    align: Align,
    multiline: bool,
    /// The number of boxes the field is divided into, one for each letter.
    comb: Option<usize>,
    /// Drawn only for signs or letters the standard fonts do not have, with
    /// no Arabic in it.
    signs_only: bool,
    /// Every such sign and letter is in one of the faces.
    signs_drawn: bool,
    /// The faces to draw with, the first one first.
    order: Vec<usize>,
    /// A list: `text` is its rows, one a line, and these are the chosen
    /// ones, counted among the rows drawn.
    chosen: Option<Vec<usize>>,
    /// What marks the appearance as drawn for this very state (`WarraqText`).
    stamp: String,
    /// The appearance being replaced: its border and background stay.
    old: Option<Stream>,
}

/// A laid-out line: where its baseline starts, and its glyphs in visual order.
struct Line {
    x: f32,
    y: f32,
    glyphs: Shaped,
}

impl PdfDocument {
    /// Redraw the appearance of every text field, combo box and text-box
    /// comment that holds Arabic, in `font` (a bundled face). Everything else
    /// is left as it is, and so is a document with nothing to redraw.
    pub fn fix_arabic_appearances(&mut self, font: &[u8]) -> Result<AppearanceReport> {
        self.redraw_appearances(font, &BTreeSet::new())
    }

    /// `fix_arabic_appearances_since`, with more faces for what `faces[0]`
    /// lacks: a tick, an arrow, Turkish or Cyrillic letters. PDFium's field
    /// fonts stop at Western European letters and leave nothing in the saved
    /// file for the rest — a ✓ typed in a form was lost (2026-12-31).
    pub fn fix_appearances_with(
        &mut self,
        faces: &[&[u8]],
        opened: Option<&PdfDocument>,
    ) -> Result<AppearanceReport> {
        let Some(font) = faces.first() else {
            return Ok(AppearanceReport::default());
        };
        match opened {
            Some(opened) => self.redraw_since(faces, opened),
            None if faces.len() == 1 => self.fix_arabic_appearances(font),
            None => self.redraw(faces, &BTreeSet::new(), &BTreeSet::new(), None),
        }
    }

    /// `fix_arabic_appearances` for this document as another engine wrote
    /// it, `opened` being the file as it was opened: when that file is
    /// signed, only what changed since is redrawn. Redrawing the rest would
    /// be a change after the signature on every save — to appearances that
    /// are the form's author's, not Warraq's — and a certification that
    /// forbids it would show as broken.
    pub fn fix_arabic_appearances_since(
        &mut self,
        font: &[u8],
        opened: &PdfDocument,
    ) -> Result<AppearanceReport> {
        self.redraw_since(&[font], opened)
    }

    fn redraw_since(&mut self, faces: &[&[u8]], opened: &PdfDocument) -> Result<AppearanceReport> {
        let unchanged = self.unchanged_since(opened);
        let signed = opened.signature_fields().iter().any(|f| f.value.is_some());
        // Unsigned, what is as it was opened is still redrawn when it was
        // drawn badly — a field filled in a browser, its Arabic in a system
        // font and letter by letter — but an appearance its author drew
        // with fonts of its own in the file is that author's, and stays.
        let keep = if signed {
            unchanged.clone()
        } else {
            unchanged
                .iter()
                .copied()
                .filter(|id| self.drawn_with_own_fonts(*id))
                .collect()
        };
        self.redraw(faces, &BTreeSet::new(), &keep, Some(&unchanged))
    }

    /// `fix_arabic_appearances`, and also every text field in `fields` (by
    /// the field's object, or a widget's) whatever it holds: a value Warraq
    /// calculated has no appearance until something draws one.
    pub fn redraw_appearances(
        &mut self,
        font: &[u8],
        fields: &BTreeSet<ObjectId>,
    ) -> Result<AppearanceReport> {
        self.redraw(&[font], fields, &BTreeSet::new(), None)
    }

    /// Whether the file carries the font's letters.
    fn embedded(&self, font: &Dictionary) -> bool {
        let descriptor = |d: &Dictionary| {
            d.get(b"FontDescriptor")
                .ok()
                .map(|fd| self.resolve(fd))
                .and_then(|fd| fd.as_dict().ok().cloned())
                .is_some_and(|fd| {
                    fd.has(b"FontFile") || fd.has(b"FontFile2") || fd.has(b"FontFile3")
                })
        };
        if descriptor(font) {
            return true;
        }
        font.get(b"DescendantFonts")
            .ok()
            .map(|d| self.resolve(d))
            .and_then(|d| d.as_array().ok().and_then(|a| a.first().cloned()))
            .map(|d| self.resolve(&d))
            .and_then(|d| d.as_dict().ok().cloned())
            .is_some_and(|d| descriptor(&d))
    }

    /// Whether the picture `old` of a field sets its text in a font the file
    /// carries that has no drawing of some letter of `text`.
    fn own_font_lacks(
        &self,
        old: &Option<Stream>,
        ops: &Option<Vec<Operation>>,
        text: &str,
        faces: &Faces,
    ) -> bool {
        let font = || -> Option<ObjectId> {
            let ops = ops.as_deref()?;
            let (start, end) = text_block(ops)?;
            let named = ops.get(start..end)?.iter().find(|op| op.operator == "Tf")?;
            let name = named.operands.first()?.as_name().ok()?;
            let resources = self.resolve(old.as_ref()?.dict.get(b"Resources").ok()?);
            let fonts = self.resolve(resources.as_dict().ok()?.get(b"Font").ok()?);
            let id = fonts.as_dict().ok()?.get(name).ok()?.as_reference().ok()?;
            let font = self.doc.get_dictionary(id).ok()?;
            self.embedded(font).then_some(id)
        };
        font().is_some_and(|id| faces.own_font_lacks(&self.doc, id, text))
    }

    /// Whether a widget's appearance shows text in fonts the file carries:
    /// at least one embedded, and none that is neither embedded nor one of
    /// the standard fourteen. A browser's own drawing of Arabic — a system
    /// font, named but not in the file — is not that.
    fn drawn_with_own_fonts(&self, annot: ObjectId) -> bool {
        let Some(stream) = self
            .doc
            .get_dictionary(annot)
            .ok()
            .and_then(|d| d.get(b"AP").ok())
            .map(|ap| self.resolve(ap))
            .and_then(|ap| ap.as_dict().ok().and_then(|d| d.get(b"N").ok().cloned()))
            .map(|n| self.resolve(&n))
            .and_then(|n| n.as_stream().ok().cloned())
        else {
            return false;
        };
        let fonts = stream
            .dict
            .get(b"Resources")
            .ok()
            .map(|r| self.resolve(r))
            .and_then(|r| r.as_dict().ok().and_then(|d| d.get(b"Font").ok().cloned()))
            .map(|f| self.resolve(&f));
        let Some(Object::Dictionary(fonts)) = fonts else {
            return false;
        };
        let mut any = false;
        for (_, font) in fonts.iter().take(64) {
            let Object::Dictionary(font) = self.resolve(font) else {
                return false;
            };
            if self.embedded(&font) {
                any = true;
                continue;
            }
            let standard = font
                .get(b"BaseFont")
                .ok()
                .and_then(|n| n.as_name().ok())
                .is_some_and(|n| {
                    [
                        b"Helvetica".as_slice(),
                        b"Times",
                        b"Courier",
                        b"Symbol",
                        b"ZapfDingbats",
                    ]
                    .iter()
                    .any(|s| n.starts_with(s))
                });
            if !standard {
                return false;
            }
        }
        if !any {
            return false;
        }
        crate::document::decoded(&stream)
            .ok()
            .or_else(|| Some(stream.content.clone()))
            .is_some_and(|content| content.windows(2).any(|w| w == b"Tj" || w == b"TJ"))
    }

    /// The annotations that are as they were in `opened` — the annotation
    /// and every field above it, bar a name (`/NM`) EmbedPDF made up.
    fn unchanged_since(&self, opened: &PdfDocument) -> BTreeSet<ObjectId> {
        let mut keep = BTreeSet::new();
        let bare = |doc: &PdfDocument, id: ObjectId| -> Option<Dictionary> {
            let mut d = doc.doc.get_dictionary(id).ok()?.clone();
            d.remove(b"NM");
            Some(d)
        };
        let same = |id: ObjectId| -> bool {
            let mut current = id;
            for _ in 0..32 {
                let (Some(ours), Some(theirs)) = (bare(self, current), bare(opened, current))
                else {
                    return false;
                };
                if ours != theirs {
                    return false;
                }
                // A value kept as an object of its own.
                if let Ok(Object::Reference(v)) = ours.get(b"V") {
                    if self.doc.objects.get(v) != opened.doc.objects.get(v) {
                        return false;
                    }
                }
                match ours.get(b"Parent").and_then(Object::as_reference) {
                    Ok(parent) => current = parent,
                    Err(_) => return true,
                }
            }
            false
        };
        for &page in &self.pages {
            let annots = match self
                .doc
                .get_dictionary(page)
                .ok()
                .and_then(|p| p.get(b"Annots").ok())
            {
                Some(Object::Array(items)) => items.clone(),
                Some(Object::Reference(id)) => self
                    .doc
                    .get_object(*id)
                    .ok()
                    .and_then(|o| o.as_array().ok())
                    .cloned()
                    .unwrap_or_default(),
                _ => Vec::new(),
            };
            for id in annots.iter().filter_map(|a| a.as_reference().ok()) {
                if same(id) {
                    keep.insert(id);
                }
            }
        }
        keep
    }

    fn redraw(
        &mut self,
        faces: &[&[u8]],
        fields: &BTreeSet<ObjectId>,
        keep: &BTreeSet<ObjectId>,
        unchanged: Option<&BTreeSet<ObjectId>>,
    ) -> Result<AppearanceReport> {
        let faces = Faces::new(faces)?;
        let mut jobs = self.appearance_jobs(fields, &faces);
        jobs.retain(|job| !keep.contains(&job.annot));
        // Another program's arrow or Cyrillic is most often drawn right, in
        // a font this cannot judge: only what was written since the file was
        // opened is drawn for its signs alone.
        jobs.retain(|job| {
            !job.signs_only
                || match unchanged {
                    Some(unchanged) => !unchanged.contains(&job.annot),
                    None => !self.drawn_with_own_fonts(job.annot),
                }
        });
        // Drop-downs drawn with their stored value where the option's own
        // words belong: only the words change, in the font they are in.
        let swaps: Vec<(ObjectId, Stream)> = self
            .widget_ids()
            .into_iter()
            .filter(|id| !keep.contains(id))
            .filter_map(|id| self.relabelled(id).map(|stream| (id, stream)))
            .collect();
        let mut relabelled = 0;
        for (annot, stream) in swaps {
            let stream_id = self.doc.add_object(stream);
            self.set_normal_appearance(annot, stream_id)?;
            relabelled += 1;
        }
        if jobs.is_empty() {
            return Ok(AppearanceReport {
                fields: relabelled,
                comments: 0,
            });
        }
        // Lay every one out first, so one subset of a face serves them all.
        let laid: Vec<(Job, f32, Vec<Line>)> = jobs
            .into_iter()
            .map(|mut job| {
                let (size, lines) = layout(&faces, &job);
                if job.comment && grow_to_fit(&mut job, &faces, size, &lines) {
                    let (size, lines) = layout(&faces, &job);
                    return (job, size, lines);
                }
                (job, size, lines)
            })
            .collect();
        let mut fonts: Vec<Option<(ObjectId, FontSubset)>> = Vec::new();
        for (index, face) in faces.iter().enumerate() {
            let glyphs: Vec<ShapedGlyph> = laid
                .iter()
                .flat_map(|(_, _, lines)| lines.iter())
                .flat_map(|line| line.glyphs.of_face(index))
                .collect();
            fonts.push(if glyphs.is_empty() {
                None
            } else {
                let subset = FontSubset::build(face.data, &face.shaper, &glyphs)?;
                let id = embed_subset_font(&mut self.doc, &face.shaper, &subset, face.name);
                Some((id, subset))
            });
        }

        let mut report = AppearanceReport {
            fields: relabelled,
            comments: 0,
        };
        for (job, size, lines) in laid {
            let stream = self.appearance_stream(&job, size, &lines, &fonts, &faces)?;
            let stream_id = self.doc.add_object(stream);
            self.set_normal_appearance(job.annot, stream_id)?;
            if job.grown {
                let annot = self.doc.get_dictionary_mut(job.annot).map_err(parse)?;
                annot.set(
                    "Rect",
                    job.rect
                        .iter()
                        .map(|v| Object::Real(*v))
                        .collect::<Vec<_>>(),
                );
            }
            if job.comment {
                report.comments += 1;
            } else {
                report.fields += 1;
            }
        }
        Ok(report)
    }

    /// Makes `stream` the normal appearance of `annot`, keeping its others.
    fn set_normal_appearance(&mut self, annot: ObjectId, stream: ObjectId) -> Result<()> {
        let mut ap = match self
            .doc
            .get_dictionary(annot)
            .ok()
            .and_then(|annot| annot.get(b"AP").ok())
        {
            Some(Object::Dictionary(d)) => d.clone(),
            Some(Object::Reference(id)) => {
                self.doc.get_dictionary(*id).cloned().unwrap_or_default()
            }
            _ => Dictionary::new(),
        };
        ap.set("N", Object::Reference(stream));
        self.doc
            .get_dictionary_mut(annot)
            .map_err(parse)?
            .set("AP", ap);
        self.mark_touched(annot);
        Ok(())
    }

    /// Every annotation on every page whose appearance must be redrawn.
    fn appearance_jobs(&self, forced: &BTreeSet<ObjectId>, faces: &Faces) -> Vec<Job> {
        self.widget_ids()
            .into_iter()
            .filter_map(|id| self.job_for(id, forced, faces))
            .collect()
    }

    /// Every annotation of every page, once, in page order.
    fn widget_ids(&self) -> Vec<ObjectId> {
        let mut seen = BTreeSet::new();
        let mut jobs = Vec::new();
        for &page in &self.pages {
            let annots = match self
                .doc
                .get_dictionary(page)
                .ok()
                .and_then(|p| p.get(b"Annots").ok())
            {
                Some(Object::Array(items)) => items.clone(),
                Some(Object::Reference(id)) => self
                    .doc
                    .get_object(*id)
                    .ok()
                    .and_then(|o| o.as_array().ok())
                    .cloned()
                    .unwrap_or_default(),
                _ => Vec::new(),
            };
            for item in annots {
                let Ok(id) = item.as_reference() else {
                    continue;
                };
                if seen.insert(id) {
                    jobs.push(id);
                }
            }
        }
        jobs
    }

    /// A field attribute, from the widget or the first field above it that
    /// has it (ISO 32000-2, 12.7.4: attributes are inherited), resolved.
    fn field_value(&self, widget: ObjectId, key: &[u8]) -> Option<Object> {
        let mut id = widget;
        let mut seen = BTreeSet::new();
        while seen.insert(id) {
            let dict = self.doc.get_dictionary(id).ok()?;
            if let Ok(value) = dict.get(key) {
                return Some(self.resolve(value));
            }
            id = dict.get(b"Parent").ok()?.as_reference().ok()?;
        }
        None
    }

    fn resolve(&self, value: &Object) -> Object {
        match value {
            Object::Reference(id) => self.doc.get_object(*id).cloned().unwrap_or(Object::Null),
            other => other.clone(),
        }
    }

    /// The document-wide form defaults: `/AcroForm` `/DA` and `/Q`.
    fn form_default(&self, key: &[u8]) -> Option<Object> {
        let form = self.doc.catalog().ok()?.get(b"AcroForm").ok()?;
        let form = match form {
            Object::Reference(id) => self.doc.get_dictionary(*id).ok()?,
            Object::Dictionary(d) => d,
            _ => return None,
        };
        form.get(key).ok().map(|v| self.resolve(v))
    }

    /// The script of a field's `/AA` entry `key`: on the widget, or the
    /// first field above it that has one.
    fn field_script(&self, widget: ObjectId, key: &[u8]) -> Option<String> {
        self.script_of(self.doc.get_dictionary(widget).ok()?, key)
    }

    fn script_of(&self, widget: &Dictionary, key: &[u8]) -> Option<String> {
        let mut dict = widget;
        let mut seen = BTreeSet::new();
        loop {
            let action = dict
                .get(b"AA")
                .ok()
                .map(|aa| self.resolve(aa))
                .and_then(|aa| aa.as_dict().ok().and_then(|d| d.get(key).ok().cloned()))
                .map(|a| self.resolve(&a));
            if let Some(Object::Dictionary(action)) = action {
                let js = self.resolve(action.get(b"JS").ok()?);
                return match js {
                    Object::String(bytes, _) => Some(decode_text_string(&bytes)),
                    Object::Stream(s) => {
                        Some(decode_text_string(&crate::document::decoded(&s).ok()?))
                    }
                    _ => None,
                };
            }
            let parent = dict.get(b"Parent").ok()?.as_reference().ok()?;
            if !seen.insert(parent) {
                return None;
            }
            dict = self.doc.get_dictionary(parent).ok()?;
        }
    }

    /// Whether `id` or a field above it is in `set`.
    fn within(&self, id: ObjectId, set: &BTreeSet<ObjectId>) -> bool {
        let mut current = id;
        let mut seen = BTreeSet::new();
        while seen.insert(current) {
            if set.contains(&current) {
                return true;
            }
            match self
                .doc
                .get_dictionary(current)
                .ok()
                .and_then(|d| d.get(b"Parent").ok())
                .and_then(|p| p.as_reference().ok())
            {
                Some(parent) => current = parent,
                None => return false,
            }
        }
        false
    }

    /// What a drop-down shows for the value it holds: the words of the
    /// option stored under that value (`[export, shown]` in `/Opt`, on the
    /// field or one above it). None where the value is its own words.
    fn option_label(&self, widget: ObjectId, value: &str) -> Option<String> {
        let opt = self.field_value(widget, b"Opt")?;
        let text = |o: &Object| self.resolve(o).as_str().ok().map(decode_text_string);
        opt.as_array()
            .ok()?
            .iter()
            .take(MAX_OPTIONS)
            .find_map(|item| {
                let pair = self.resolve(item);
                let pair = pair.as_array().ok()?;
                let export = pair.first().and_then(text)?;
                let shown = pair.get(1).and_then(text)?;
                (export == value && shown != value).then_some(shown)
            })
    }

    /// An annotation's normal appearance, when it is one stream.
    fn normal_appearance(&self, dict: &Dictionary) -> Option<Stream> {
        dict.get(b"AP")
            .ok()
            .map(|ap| self.resolve(ap))
            .and_then(|ap| ap.as_dict().ok().and_then(|d| d.get(b"N").ok().cloned()))
            .map(|n| self.resolve(&n))
            .and_then(|n| n.as_stream().ok().cloned())
    }

    /// A drop-down's appearance with the words of the chosen option in place
    /// of the value stored for it, when that value is what it shows now.
    ///
    /// EmbedPDF draws a drop-down's `/V` — for "Finance" stored as `FIN`, the
    /// page and every other reader showed FIN (HR forms, 2026-12-21). Only
    /// the string changes: the font, size, place and colour stay PDFium's.
    /// Words that font cannot write, or that are not set from the left, are
    /// redrawn whole instead (`job_for`).
    fn relabelled(&self, id: ObjectId) -> Option<Stream> {
        let dict = self.doc.get_dictionary(id).ok()?;
        if dict.get(b"Subtype").ok()?.as_name().ok()? != b"Widget" {
            return None;
        }
        let (value, label) = self.mislabelled(id, dict)?;
        if !swappable(&label) || !self.set_from_the_left(id) {
            return None;
        }
        let old = self.normal_appearance(dict)?;
        let mut ops = operations_of(&old)?;
        let (at, shown) = sole_text(&ops)?;
        if !says(&shown, &value) {
            return None;
        }
        ops.get_mut(at)?.operands = vec![Object::string_literal(
            label.chars().map(|c| c as u32 as u8).collect::<Vec<u8>>(),
        )];
        let content = Content { operations: ops }.encode().ok()?;
        let mut dict = old.dict.clone();
        for key in [b"Filter".as_slice(), b"DecodeParms", b"Length"] {
            dict.remove(key);
        }
        let mut stream = Stream::new(dict, content);
        let _ = stream.compress();
        Some(stream)
    }

    /// For a drop-down that holds one of its options' stored values: that
    /// value, and the words the option shows, when the two differ.
    fn mislabelled(&self, id: ObjectId, dict: &Dictionary) -> Option<(String, String)> {
        let flags = crate::marked::annotation_flags(&self.doc, dict).unwrap_or(0);
        if flags & ANNOT_HIDDEN != 0 {
            return None;
        }
        let kind = self.field_value(id, b"FT")?;
        let field_flags = self
            .field_value(id, b"Ff")
            .and_then(|f| f.as_i64().ok())
            .unwrap_or(0);
        if kind.as_name().ok()? != b"Ch" || field_flags & FLAG_COMBO == 0 {
            return None;
        }
        let Object::String(bytes, _) = self.field_value(id, b"V")? else {
            return None;
        };
        let value = decode_text_string(&bytes);
        let label = self.option_label(id, &value)?;
        Some((value, label))
    }

    /// Whether a field's text starts at the left of its box (`/Q` 0 or none).
    fn set_from_the_left(&self, id: ObjectId) -> bool {
        let q = self
            .field_value(id, b"Q")
            .and_then(|q| q.as_i64().ok())
            .or_else(|| self.form_default(b"Q").and_then(|q| q.as_i64().ok()));
        !matches!(q, Some(1 | 2))
    }

    fn job_for(&self, id: ObjectId, forced: &BTreeSet<ObjectId>, faces: &Faces) -> Option<Job> {
        let dict = self.doc.get_dictionary(id).ok()?;
        let flags = crate::marked::annotation_flags(&self.doc, dict).unwrap_or(0);
        if flags & ANNOT_HIDDEN != 0 {
            return None;
        }
        let old = self.normal_appearance(dict);
        // A barcode's bars stand for its value; words go nowhere on them.
        if old.is_some() && self.field_value(id, b"PMD").is_some() {
            return None;
        }
        let old_ops = old.as_ref().and_then(operations_of);
        // A drop-down shows the words of its chosen option; where the value
        // stored for them is what is drawn now, those words are drawn here
        // unless changing the string alone does it (`relabelled`).
        let mut stale_label = false;
        let mut combo = false;
        let mut chosen = None;
        let mut comb = None;
        let mut named = false;
        let mut stars = false;
        let (text, comment, multiline) = match dict.get(b"Subtype").ok()?.as_name().ok()? {
            b"Widget" => {
                let kind = self.field_value(id, b"FT")?;
                let kind = kind.as_name().ok()?;
                let field_flags = self
                    .field_value(id, b"Ff")
                    .and_then(|f| f.as_i64().ok())
                    .unwrap_or(0);
                let forced = !forced.is_empty() && self.within(id, forced);
                // A list with nothing chosen has no `/V` and still has rows.
                let held = match self.field_value(id, b"V") {
                    // A button with a name on it has no value: it shows that.
                    _ if kind == b"Btn" && forced && field_flags & bare::FLAG_PUSH != 0 => {
                        named = true;
                        let looks = self.resolve(dict.get(b"MK").ok()?);
                        self.resolve(looks.as_dict().ok()?.get(b"CA").ok()?)
                    }
                    Some(value) => value,
                    None if kind == b"Ch" && field_flags & FLAG_COMBO == 0 => Object::Null,
                    None => return None,
                };
                let value = match (kind, held) {
                    (b"Btn", Object::String(name, _)) if named => decode_text_string(&name),
                    // Only its stars are ever drawn, where its font lacks one.
                    (b"Tx", Object::String(bytes, _)) if field_flags & FLAG_PASSWORD != 0 => {
                        stars = true;
                        "*".repeat(decode_text_string(&bytes).chars().count().min(MAX_OPTIONS))
                    }
                    (b"Tx", Object::String(bytes, _)) => decode_text_string(&bytes),
                    (b"Ch", Object::String(bytes, _)) if field_flags & FLAG_COMBO != 0 => {
                        combo = true;
                        let value = decode_text_string(&bytes);
                        match self.option_label(id, &value) {
                            Some(label) => {
                                let drawn = old_ops
                                    .as_deref()
                                    .and_then(sole_text)
                                    .is_some_and(|(_, shown)| says(&shown, &value));
                                stale_label =
                                    drawn && !(swappable(&label) && self.set_from_the_left(id));
                                label
                            }
                            None => value,
                        }
                    }
                    // A list shows every option, whatever it holds: PDFium
                    // draws each row in the field's own font, so Arabic
                    // options were rows of nothing in every other reader
                    // (2026-12-21). All its rows are drawn here.
                    (b"Ch", value) if field_flags & FLAG_COMBO == 0 => {
                        let (rows, picked) = self.list_rows(id, &value)?;
                        chosen = Some(picked);
                        rows.join("\n")
                    }
                    _ => return None,
                };
                if kind == b"Tx"
                    && field_flags & FLAG_COMB != 0
                    && field_flags & FLAG_MULTILINE == 0
                {
                    comb = self
                        .field_value(id, b"MaxLen")
                        .and_then(|n| n.as_i64().ok())
                        .filter(|n| (1..=MAX_COMB).contains(n))
                        .and_then(|n| usize::try_from(n).ok());
                }
                (
                    value,
                    false,
                    chosen.is_some() || (kind == b"Tx" && field_flags & FLAG_MULTILINE != 0),
                )
            }
            b"FreeText" => {
                let contents = self.resolve(dict.get(b"Contents").ok()?);
                (decode_text_string(contents.as_str().ok()?), true, true)
            }
            _ => return None,
        };
        // What the field's format shows, when it has one Warraq runs.
        let shown = if comment || stars {
            None
        } else {
            self.field_script(id, b"F")
                .and_then(|format| crate::forms::run::show(&format, &text))
        };
        let formatted = shown.as_ref().is_some_and(|s| s.text != text);
        let red = shown.as_ref().is_some_and(|s| s.red);
        let text = shown.map(|s| s.text).unwrap_or(text);
        let force = if comment {
            forced.contains(&id)
        } else {
            !forced.is_empty() && self.within(id, forced)
        };
        // A format's words that the picture shows already are right as they are.
        let formatted = formatted
            && !old_ops
                .as_deref()
                .and_then(sole_text)
                .is_some_and(|(_, shown)| says(&shown, &text));
        // Signs and letters the standard fonts lack, when there are faces
        // for them and one has each: half a value drawn is no better.
        // So are letters the form's own font was cut from: a font embedded
        // with only the letters the form came with draws nothing for the
        // rest of an answer, and "Team" was an empty field (2027-01-02).
        let arabic = needs_shaping(&text);
        let otherwise = arabic || formatted || red || force || stale_label;
        let drawable = faces.has_more() && faces.cover(&text);
        let signs_drawn = drawable
            && (beyond_standard(&text)
                || (!otherwise && !comment && self.own_font_lacks(&old, &old_ops, &text, faces)));
        if !otherwise && !signs_drawn {
            return None;
        }
        // More letters than boxes, which a reader does not allow: one line.
        let comb = comb.filter(|boxes| comb_units(&text).len() <= *boxes);
        // Already drawn by Warraq, for this very text: nothing to redraw. So
        // saving twice changes nothing the second time, and a signed form is
        // not touched after its signature.
        let drawn = old
            .as_ref()
            .and_then(|s| s.dict.get(b"WarraqText").ok())
            .and_then(|t| t.as_str().ok())
            .map(decode_text_string);
        // One drawn before text was fitted to its box (no `WarraqFit`) may
        // have its last lines cut off: it is drawn once more.
        let fitted = old.as_ref().is_some_and(|s| s.dict.has(b"WarraqFit"));
        // A list is drawn again when another row is chosen, too.
        let stamp = match &chosen {
            Some(picked) => format!("{text}\n\u{1}{picked:?}"),
            None => text.clone(),
        };
        // And one drawn before letters were put in their boxes, or before
        // there were faces for signs.
        let has = |key: &[u8]| old.as_ref().is_some_and(|s| s.dict.has(key));
        let complete =
            (comb.is_none() || has(b"WarraqComb")) && (!signs_drawn || has(b"WarraqSigns"));
        if drawn.as_deref() == Some(stamp.as_str()) && fitted && complete {
            return None;
        }
        let rect = numbers(&self.resolve(dict.get(b"Rect").ok()?))?;
        let (w, h) = ((rect[2] - rect[0]).abs(), (rect[3] - rect[1]).abs());
        if w < 1.0 || h < 1.0 {
            return None;
        }
        // With no picture before this one, its frame and ground are drawn
        // with it, turned as the field is (`/MK`): an Arabic answer lost
        // them at Save, and lay on its side in a turned field (2027-01-02).
        let old = old.or_else(|| (!comment).then(|| self.framed(dict, rect, true, "")));
        let bbox = old
            .as_ref()
            .and_then(|s| s.dict.get(b"BBox").ok())
            .and_then(|b| numbers(&self.resolve(b)))
            .unwrap_or([0.0, 0.0, w, h]);
        let matrix = old
            .as_ref()
            .and_then(|s| s.dict.get(b"Matrix").ok())
            .map(|m| self.resolve(m));

        let da = if comment {
            dict.get(b"DA").ok().map(|d| self.resolve(d))
        } else {
            self.field_value(id, b"DA")
        }
        .or_else(|| self.form_default(b"DA"));
        let (size, color) = da
            .as_ref()
            .and_then(|d| d.as_str().ok())
            .map(parse_default_appearance)
            .unwrap_or((0.0, Vec::new()));
        let color = if red {
            vec![Operation::new("rg", vec![1.into(), 0.into(), 0.into()])]
        } else {
            color
        };
        let q = if comment {
            dict.get(b"Q").ok().and_then(|q| q.as_i64().ok())
        } else {
            self.field_value(id, b"Q").and_then(|q| q.as_i64().ok())
        }
        .or_else(|| self.form_default(b"Q").and_then(|q| q.as_i64().ok()));
        let align = match q {
            _ if named => Align::Center,
            Some(1) => Align::Center,
            Some(2) => Align::Right,
            // An explicit left is honoured; no /Q at all means the start of
            // the text's own direction, which for Arabic is the right.
            Some(0) if dict.has(b"Q") => Align::Left,
            _ => Align::Start,
        };
        // A drop-down's text keeps clear of its arrow: the area the
        // appearance being replaced clipped its text to, when it is inside
        // the box. Arabic set from the right ran under the arrow.
        let inner = combo
            .then(|| old_ops.as_deref().and_then(text_clip))
            .flatten()
            .filter(|c| {
                c[0] >= bbox[0] - 0.5
                    && c[1] >= bbox[1] - 0.5
                    && c[2] <= bbox[2] + 0.5
                    && c[3] <= bbox[3] + 0.5
                    && c[2] - c[0] >= 4.0
                    && c[3] - c[1] >= 4.0
            });
        Some(Job {
            annot: id,
            comment,
            text,
            bbox,
            inner,
            rect,
            grown: false,
            matrix,
            size,
            color,
            align,
            multiline,
            comb,
            signs_only: !otherwise,
            signs_drawn,
            order: faces.order(arabic || !(signs_drawn || force)),
            chosen,
            stamp,
            old,
        })
    }

    /// A list's rows as it shows them, from the first one in view (`/TI`),
    /// and which of those are chosen: by the values it holds (`held`, one
    /// string or several), or by number (`/I`) when it holds none.
    fn list_rows(&self, widget: ObjectId, held: &Object) -> Option<(Vec<String>, Vec<usize>)> {
        let opt = self.field_value(widget, b"Opt")?;
        let text = |o: &Object| self.resolve(o).as_str().ok().map(decode_text_string);
        // Each option: the value stored for it, and the words it shows.
        let options: Vec<(String, String)> = opt
            .as_array()
            .ok()?
            .iter()
            .take(MAX_OPTIONS)
            .filter_map(|item| match self.resolve(item) {
                Object::Array(pair) => {
                    let export = pair.first().and_then(text)?;
                    let shown = pair.get(1).and_then(text).unwrap_or_else(|| export.clone());
                    Some((export, shown))
                }
                other => text(&other).map(|words| (words.clone(), words)),
            })
            .collect();
        if options.is_empty() {
            return None;
        }
        let values: Vec<String> = match held {
            Object::String(bytes, _) => vec![decode_text_string(bytes)],
            Object::Array(items) => items.iter().take(MAX_OPTIONS).filter_map(text).collect(),
            _ => Vec::new(),
        };
        let mut picked: Vec<usize> = if values.is_empty() {
            match self.field_value(widget, b"I") {
                Some(Object::Array(items)) => items
                    .iter()
                    .take(MAX_OPTIONS)
                    .filter_map(|i| self.resolve(i).as_i64().ok())
                    .filter_map(|i| usize::try_from(i).ok())
                    .collect(),
                _ => Vec::new(),
            }
        } else {
            values
                .iter()
                .filter_map(|value| options.iter().position(|(export, _)| export == value))
                .collect()
        };
        let top = self
            .field_value(widget, b"TI")
            .and_then(|t| t.as_i64().ok())
            .and_then(|t| usize::try_from(t).ok())
            .filter(|t| *t < options.len())
            .unwrap_or(0);
        picked.retain(|i| *i >= top && *i < options.len());
        picked.sort_unstable();
        picked.dedup();
        Some((
            options
                .into_iter()
                .skip(top)
                .map(|(_, shown)| shown)
                .collect(),
            picked.into_iter().map(|i| i - top).collect(),
        ))
    }

    fn appearance_stream(
        &self,
        job: &Job,
        size: f32,
        lines: &[Line],
        embedded: &[Option<(ObjectId, FontSubset)>],
        faces: &Faces,
    ) -> Result<Stream> {
        // A drop-down's own text area is kept as it was; a box loses its edge.
        let [x0, y0, x1, y1] = match job.inner {
            Some(inner) => inner,
            None => {
                let [x0, y0, x1, y1] = job.bbox;
                [x0 + 1.0, y0 + 1.0, x1 - 1.0, y1 - 1.0]
            }
        };
        let mut text = vec![
            Operation::new("q", vec![]),
            Operation::new(
                "re",
                vec![
                    Object::Real(x0),
                    Object::Real(y0),
                    Object::Real((x1 - x0).max(0.0)),
                    Object::Real((y1 - y0).max(0.0)),
                ],
            ),
            Operation::new("W", vec![]),
            Operation::new("n", vec![]),
        ];
        // A list's chosen rows, on the tint readers give them.
        if let Some(chosen) = &job.chosen {
            let metrics = faces.first(&job.order).metrics();
            let row = ((metrics.ascent - metrics.descent) / 1000.0).max(0.5) * size;
            for line in chosen.iter().filter_map(|i| lines.get(*i)) {
                text.push(Operation::new(
                    "rg",
                    vec![Object::Real(0.6), Object::Real(0.757), Object::Real(0.855)],
                ));
                text.push(Operation::new(
                    "re",
                    vec![
                        Object::Real(x0),
                        Object::Real(line.y + metrics.descent / 1000.0 * size),
                        Object::Real((x1 - x0).max(0.0)),
                        Object::Real(row),
                    ],
                ));
                text.push(Operation::new("f", vec![]));
            }
        }
        text.push(Operation::new("BT", vec![]));
        if job.color.is_empty() {
            text.push(Operation::new("g", vec![0.into()]));
        } else {
            text.extend(job.color.iter().cloned());
        }
        let mut used: BTreeSet<usize> = BTreeSet::new();
        let mut current = None;
        for line in lines {
            let mut x = line.x;
            for (face, glyphs) in line.glyphs.pieces() {
                let (Some(Some((_, subset))), Some(shaped)) = (embedded.get(face), faces.get(face))
                else {
                    continue;
                };
                if current != Some(face) {
                    text.push(Operation::new(
                        "Tf",
                        vec![Object::Name(font_name(face)), Object::Real(size)],
                    ));
                    current = Some(face);
                    used.insert(face);
                }
                draw_line(&mut text, glyphs, [x, line.y], size, subset, &shaped.shaper);
                x += width_at_one(glyphs) * size;
            }
        }
        text.push(Operation::new("ET", vec![]));
        text.push(Operation::new("Q", vec![]));

        // Around the text, what was drawn before — border and background —
        // with the text block inside `/Tx BMC … EMC` replaced.
        let mut ops = job.old.as_ref().and_then(operations_of).unwrap_or_default();
        let marked = ops.iter().position(|op| {
            op.operator == "BMC"
                && op.operands.first().and_then(|o| o.as_name().ok()) == Some(b"Tx")
        });
        match marked.and_then(|start| {
            ops[start..]
                .iter()
                .position(|op| op.operator == "EMC")
                .map(|end| (start, start + end))
        }) {
            Some((start, end)) => {
                ops.splice(start + 1..end, text);
            }
            None => {
                // No marked block (PDFKit's appearances have none): the old
                // text objects go, or the value would be drawn — and read
                // back — twice, once in the face that cannot shape it.
                remove_text_objects(&mut ops);
                ops.push(Operation::new("BMC", vec![Object::Name(b"Tx".to_vec())]));
                ops.extend(text);
                ops.push(Operation::new("EMC", vec![]));
            }
        }
        let content = Content { operations: ops }
            .encode()
            .map_err(|e| Error::Edit(e.to_string()))?;

        let mut resources = job
            .old
            .as_ref()
            .and_then(|s| s.dict.get(b"Resources").ok())
            .map(|r| self.resolve(r))
            .and_then(|r| r.as_dict().ok().cloned())
            .unwrap_or_default();
        let mut fonts = resources
            .get(b"Font")
            .ok()
            .map(|f| self.resolve(f))
            .and_then(|f| f.as_dict().ok().cloned())
            .unwrap_or_default();
        for face in used {
            if let Some(Some((id, _))) = embedded.get(face) {
                fonts.set(font_name(face), Object::Reference(*id));
            }
        }
        resources.set("Font", fonts);

        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Form".to_vec()));
        dict.set(
            "BBox",
            job.bbox
                .iter()
                .map(|v| Object::Real(*v))
                .collect::<Vec<_>>(),
        );
        if let Some(matrix) = &job.matrix {
            dict.set("Matrix", matrix.clone());
        }
        dict.set("Resources", resources);
        // What this appearance draws, so the next pass knows it is current.
        dict.set("WarraqText", crate::signature::text_string(&job.stamp));
        dict.set("WarraqFit", true);
        if job.comb.is_some() {
            dict.set("WarraqComb", true);
        }
        if job.signs_drawn {
            dict.set("WarraqSigns", true);
        }
        let mut stream = Stream::new(dict, content);
        let _ = stream.compress();
        Ok(stream)
    }
}

/// An appearance stream's operators.
fn operations_of(stream: &Stream) -> Option<Vec<Operation>> {
    let bytes = stream
        .decompressed_content_with_limit(crate::document::MAX_STREAM)
        .ok()?;
    Content::decode(&bytes).ok().map(|c| c.operations)
}

/// Where a field's own text is drawn: between `/Tx BMC` and its `EMC`.
fn text_block(ops: &[Operation]) -> Option<(usize, usize)> {
    let start = ops.iter().position(|op| {
        op.operator == "BMC" && op.operands.first().and_then(|o| o.as_name().ok()) == Some(b"Tx")
    })?;
    let end = ops[start..].iter().position(|op| op.operator == "EMC")?;
    Some((start, start + end))
}

/// The one string a field's text block shows with a plain `Tj`, and where:
/// none when it shows more than one, or shows glyphs by number.
fn sole_text(ops: &[Operation]) -> Option<(usize, Vec<u8>)> {
    let (start, end) = text_block(ops)?;
    let mut shown = ops
        .iter()
        .enumerate()
        .take(end)
        .skip(start)
        .filter(|(_, op)| matches!(op.operator.as_str(), "Tj" | "TJ" | "'" | "\""));
    let (at, op) = shown.next()?;
    if shown.next().is_some() || op.operator != "Tj" {
        return None;
    }
    match op.operands.first()? {
        Object::String(bytes, _) => Some((at, bytes.clone())),
        _ => None,
    }
}

/// The rectangle a field's text block clips its text to.
fn text_clip(ops: &[Operation]) -> Option<[f32; 4]> {
    let (start, end) = text_block(ops)?;
    let re = ops.get(start..end)?.iter().find(|op| op.operator == "re")?;
    let n: Vec<f32> = re
        .operands
        .iter()
        .filter_map(|o| o.as_float().ok())
        .collect();
    match n.as_slice() {
        [x, y, w, h] if *w > 0.0 && *h > 0.0 => Some([*x, *y, x + w, y + h]),
        _ => None,
    }
}

/// Whether a simple font's string says `text`, in one of the encodings the
/// fonts of forms have: Windows' Latin (`/WinAnsiEncoding`), Acrobat's own
/// (`/PDFDocEncoding`), or plain Latin-1. They part over ’ – “ ” • €.
fn says(bytes: &[u8], text: &str) -> bool {
    let windows = |byte: u8| {
        let high = crate::ownfont::WINDOWS_1252_HIGH.iter();
        let sign = high.clone().find(|(at, _)| *at == byte);
        sign.map_or(byte as char, |(_, letter)| *letter)
    };
    text.chars().eq(bytes.iter().map(|b| windows(*b)))
        || text.chars().eq(bytes.iter().map(|b| pdf_doc_letter(*b)))
        || text.chars().eq(bytes.iter().map(|b| *b as char))
}

/// Whether a standard font's string can say `text` as it is: printable
/// ASCII and the Latin-1 letters, which the usual encodings share.
fn swappable(text: &str) -> bool {
    !text.is_empty()
        && text
            .chars()
            .all(|c| matches!(c as u32, 0x20..=0x7E | 0xA1..=0xFF))
}

/// Removes every text object (`BT … ET`) from an appearance's operators,
/// keeping what is drawn around them (border, background). An unclosed
/// `BT` takes the rest of the stream with it.
fn remove_text_objects(ops: &mut Vec<Operation>) {
    let mut inside = false;
    ops.retain(|op| match op.operator.as_str() {
        "BT" => {
            inside = true;
            false
        }
        "ET" if inside => {
            inside = false;
            false
        }
        _ => !inside,
    });
}

/// Four numbers from a rectangle array, normalized so x0 ≤ x1 and y0 ≤ y1.
fn numbers(value: &Object) -> Option<[f32; 4]> {
    let items = value.as_array().ok()?;
    if items.len() != 4 {
        return None;
    }
    let mut v = [0f32; 4];
    for (slot, item) in v.iter_mut().zip(items) {
        *slot = item.as_float().ok()?;
    }
    Some([
        v[0].min(v[2]),
        v[1].min(v[3]),
        v[0].max(v[2]),
        v[1].max(v[3]),
    ])
}

/// The size and colour of a default appearance string such as
/// `/Helv 12 Tf 0 g`; a size of 0 means "fit the box".
fn parse_default_appearance(da: &[u8]) -> (f32, Vec<Operation>) {
    let operations = Content::decode(da)
        .map(|c| c.operations)
        .unwrap_or_default();
    let mut size = 0.0;
    let mut color = Vec::new();
    for op in operations {
        match op.operator.as_str() {
            "Tf" => {
                size = op
                    .operands
                    .get(1)
                    .and_then(|o| o.as_float().ok())
                    .unwrap_or(0.0)
            }
            "g" | "rg" | "k" => color.push(op),
            _ => {}
        }
    }
    (size, color)
}

/// Makes a comment's box big enough for its text, as Acrobat grows a text box
/// as you type (EmbedPDF leaves it at its default 100 x 20 points, and the
/// text was cut off): wider for a word longer than the box, on the side away
/// from where the text starts, and taller for more lines, downwards. The box
/// and the annotation's `/Rect` change together. True when it grew.
fn grow_to_fit(job: &mut Job, faces: &Faces, size: f32, lines: &[Line]) -> bool {
    let metrics = faces.first(&job.order).metrics();
    let em = ((metrics.ascent - metrics.descent) / 1000.0).max(0.5);
    let [x0, y0, x1, y1] = job.bbox;
    let (w, h) = (x1 - x0, y1 - y0);
    let widest = lines
        .iter()
        .map(|line| width_at_one(&line.glyphs.glyphs) * size)
        .fold(0.0f32, f32::max);
    let wide = widest + 2.0 * PADDING + 1.0;
    let tall = lines.len() as f32 * em * size + 2.0 * PADDING;
    let (grow_w, grow_h) = ((wide - w).max(0.0), (tall - h).max(0.0));
    if grow_w <= 0.0 && grow_h <= 0.0 {
        return false;
    }
    // The box is mapped onto /Rect; keep that scale when both change.
    let (sx, sy) = (
        (job.rect[2] - job.rect[0]) / w.max(0.001),
        (job.rect[3] - job.rect[1]) / h.max(0.001),
    );
    if grow_w > 0.0 {
        if base_direction(&job.text) == Direction::Rtl {
            job.bbox[0] -= grow_w;
            job.rect[0] -= grow_w * sx;
        } else {
            job.bbox[2] += grow_w;
            job.rect[2] += grow_w * sx;
        }
    }
    job.bbox[1] -= grow_h;
    job.rect[1] -= grow_h * sy;
    job.grown = true;
    true
}

/// Width of shaped glyphs at size 1, in points.
fn width_at_one(glyphs: &[ShapedGlyph]) -> f32 {
    glyphs.iter().map(|g| g.x_advance).sum::<f32>() / 1000.0
}

/// The size to draw at and each line's position, inside `job.bbox`.
fn layout(faces: &Faces, job: &Job) -> (f32, Vec<Line>) {
    let metrics = faces.first(&job.order).metrics();
    let shape_line = |text: &str| faces.shape_line(text, &job.order);
    let [x0, y0, x1, y1] = job.inner.unwrap_or(job.bbox);
    let (w, h) = (x1 - x0, y1 - y0);
    let inner = (w - 2.0 * PADDING).max(1.0);
    // Height of one line per point of size.
    let em = ((metrics.ascent - metrics.descent) / 1000.0).max(0.5);
    let start = |text: &str, width: f32| {
        let align = match job.align {
            Align::Start if base_direction(text) == Direction::Rtl => Align::Right,
            Align::Start => Align::Left,
            other => other,
        };
        x0 + match align {
            Align::Center => (w - width) / 2.0,
            Align::Right => w - PADDING - width,
            _ => PADDING,
        }
    };

    // One box for each letter: every letter in the middle of its own, the
    // first ones first, and Arabic words from the right. PDFium spreads only
    // what it can draw itself, so Arabic digits stood in a row at the edge.
    if let Some(boxes) = job.comb {
        let units = comb_units(&job.text);
        let wide = w / boxes as f32;
        let shaped: Vec<Shaped> = units.iter().map(|unit| shape_line(unit)).collect();
        let widest = shaped
            .iter()
            .map(|glyphs| width_at_one(&glyphs.glyphs))
            .fold(0.001f32, f32::max);
        let room = (wide - 1.0).max(1.0) / widest;
        let asked = if job.size > 0.0 {
            job.size
        } else {
            AUTO_MAX.min((h - 2.0 * PADDING) / em)
        };
        let size = asked.min(room).max(MIN_FIT);
        let empty = boxes.saturating_sub(units.len());
        let first = match job.align {
            Align::Center => empty / 2,
            Align::Right => empty,
            Align::Start if base_direction(&job.text) == Direction::Rtl => empty,
            _ => 0,
        };
        let y = y0 + (h - em * size) / 2.0 - metrics.descent / 1000.0 * size;
        let lines = shaped
            .into_iter()
            .enumerate()
            .map(|(i, glyphs)| Line {
                x: x0
                    + wide * (first + i) as f32
                    + (wide - width_at_one(&glyphs.glyphs) * size) / 2.0,
                y,
                glyphs,
            })
            .collect();
        return (size, lines);
    }

    if !job.multiline {
        let text = job.text.replace(['\n', '\r'], " ");
        let glyphs = shape_line(&text);
        let natural = width_at_one(&glyphs.glyphs).max(0.001);
        let size = if job.size > 0.0 {
            // A line longer than its box is drawn smaller, never cut off.
            job.size.min((inner / natural).max(MIN_FIT))
        } else {
            AUTO_MAX
                .min((h - 2.0 * PADDING) / em)
                .min(inner / natural)
                .max(4.0)
        };
        let baseline = y0 + (h - em * size) / 2.0 - metrics.descent / 1000.0 * size;
        let x = start(&text, natural * size);
        return (
            size,
            vec![Line {
                x,
                y: baseline,
                glyphs,
            }],
        );
    }

    // A list: a row for each option, never wrapped and all one size; the
    // rows below the box are not drawn at all.
    if job.chosen.is_some() {
        let size = if job.size > 0.0 { job.size } else { AUTO_MAX };
        let mut y = y1 - PADDING - metrics.ascent / 1000.0 * size;
        let mut lines = Vec::new();
        for row in job.text.split('\n') {
            if y + metrics.ascent / 1000.0 * size < y0 {
                break;
            }
            let glyphs = shape_line(row);
            lines.push(Line {
                x: start(row, width_at_one(&glyphs.glyphs) * size),
                y,
                glyphs,
            });
            y -= em * size;
        }
        return (size, lines);
    }

    // Each word is measured once, and a line taken to be as wide as its words
    // and the spaces between them; only one that comes near the edge is set to
    // see. Setting the line anew for each word, at each size tried, took a
    // second for a page of text (2027-01-01).
    let text = job.text.replace('\r', "");
    let wide = |text: &str| width_at_one(&shape_line(text).glyphs);
    let space = wide(" ");
    let paragraphs: Vec<Vec<(&str, f32)>> = text
        .split('\n')
        .map(|paragraph| paragraph.split(' ').map(|w| (w, wide(w))).collect())
        .collect();
    let wrap = |size: f32| -> Vec<String> {
        let near = inner * 0.02 + 0.5;
        let mut texts: Vec<String> = Vec::new();
        for paragraph in &paragraphs {
            let mut current = String::new();
            let mut so_far = 0.0;
            for (word, width) in paragraph {
                if current.is_empty() {
                    current.push_str(word);
                    so_far = *width;
                    continue;
                }
                let before = current.len();
                current.push(' ');
                current.push_str(word);
                let about = (so_far + space + width) * size;
                let past = if (about - inner).abs() < near {
                    wide(&current) * size > inner
                } else {
                    about > inner
                };
                if past {
                    current.truncate(before);
                    texts.push(std::mem::replace(&mut current, word.to_string()));
                    so_far = *width;
                } else {
                    so_far += space + width;
                }
            }
            texts.push(current);
        }
        texts
    };
    let mut size = if job.size > 0.0 { job.size } else { AUTO_MAX };
    let mut texts = wrap(size);
    // Text that does not fit a field's box is drawn smaller until it does
    // (a comment's box grows instead): the last lines of a long answer were
    // cut off below the box, in every reader. Very long text is wrapped a
    // bounded number of times.
    if !job.comment && job.text.len() <= 20_000 {
        let room = (h - 2.0 * PADDING).max(1.0);
        let mut tries = 0;
        while texts.len() as f32 * em * size > room && size > MIN_FIT && tries < 24 {
            size = (size - (size * 0.06).max(0.25)).max(MIN_FIT);
            texts = wrap(size);
            tries += 1;
        }
    }
    let mut y = y1 - PADDING - metrics.ascent / 1000.0 * size;
    let lines = texts
        .into_iter()
        .map(|text| {
            let glyphs = shape_line(&text);
            let line = Line {
                x: start(&text, width_at_one(&glyphs.glyphs) * size),
                y,
                glyphs,
            };
            y -= em * size;
            line
        })
        .collect();
    (size, lines)
}

/// One line as text operators, as `append_line` writes one on a page
/// (show.rs): runs of glyphs, a moved glyph on its own, and a word its
/// glyphs do not spell marked with its text.
fn draw_line(
    ops: &mut Vec<Operation>,
    glyphs: &[ShapedGlyph],
    [x, y]: [f32; 2],
    size: f32,
    subset: &FontSubset,
    shaper: &Shaper,
) {
    show_line(
        ops,
        subset,
        shaper,
        &ShownLine {
            glyphs,
            matrix: [1.0, 0.0, 0.0, 1.0, x, y],
            size,
            space_stretch: 0.0,
            groups: &[],
        },
    );
}

/// The resource name a face goes by in a redrawn appearance.
fn font_name(face: usize) -> Vec<u8> {
    let mut name = FONT_NAME.to_vec();
    if face > 0 {
        name.extend(face.to_string().bytes());
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::StringFormat;

    const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    const ACROBAT_FORM: &str =
        "realworld/F_pdfjs15546_rtl_acroform_textfields_arabic_digits_acrobat.pdf";
    const PDFLIB_FORM: &str = "generated/acroform-pdflib-arabic-fields.pdf";

    fn utf16(text: &str) -> Object {
        let mut bytes = vec![0xFE, 0xFF];
        bytes.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
        Object::String(bytes, StringFormat::Hexadecimal)
    }

    /// The field whose `/T` is `name`, found among the form's fields.
    fn field(doc: &PdfDocument, name: &str) -> ObjectId {
        doc.doc
            .objects
            .iter()
            .find(|(_, o)| {
                o.as_dict()
                    .ok()
                    .and_then(|d| d.get(b"T").ok())
                    .and_then(|t| t.as_str().ok())
                    .map(decode_text_string)
                    .as_deref()
                    == Some(name)
            })
            .map(|(id, _)| *id)
            .unwrap()
    }

    /// The normal appearance stream of an annotation, and its decoded operators.
    fn appearance(doc: &PdfDocument, annot: ObjectId) -> (Stream, Vec<Operation>) {
        let ap = doc
            .doc
            .get_dictionary(annot)
            .unwrap()
            .get(b"AP")
            .unwrap()
            .clone();
        let ap = doc.resolve(&ap);
        let n = doc.resolve(ap.as_dict().unwrap().get(b"N").unwrap());
        let stream = n.as_stream().unwrap().clone();
        let bytes = stream
            .decompressed_content()
            .unwrap_or_else(|_| stream.content.clone());
        (stream, Content::decode(&bytes).unwrap().operations)
    }

    /// What the redrawn text says, read back through its font's ToUnicode.
    fn drawn_text(doc: &PdfDocument, stream: &Stream, ops: &[Operation]) -> String {
        let fonts = doc.resolve(
            doc.resolve(stream.dict.get(b"Resources").unwrap())
                .as_dict()
                .unwrap()
                .get(b"Font")
                .unwrap(),
        );
        let font = doc.resolve(fonts.as_dict().unwrap().get(FONT_NAME).unwrap());
        let cmap = doc.resolve(font.as_dict().unwrap().get(b"ToUnicode").unwrap());
        let cmap = cmap.as_stream().unwrap();
        let cmap =
            String::from_utf8(cmap.decompressed_content().unwrap_or(cmap.content.clone())).unwrap();
        let mut map = std::collections::HashMap::new();
        let hex =
            |s: &str| u32::from_str_radix(s.trim_matches(|c| c == '<' || c == '>'), 16).unwrap();
        for line in cmap.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() == 2 && parts[0].starts_with('<') && parts[1].starts_with('<') {
                let text: String = parts[1]
                    .trim_matches(|c| c == '<' || c == '>')
                    .as_bytes()
                    .chunks(4)
                    .filter_map(|c| u32::from_str_radix(std::str::from_utf8(c).ok()?, 16).ok())
                    .filter_map(char::from_u32)
                    .collect();
                map.insert(hex(parts[0]), text);
            }
        }
        let mut out = String::new();
        for op in ops.iter().filter(|op| op.operator == "TJ") {
            for item in op.operands[0].as_array().unwrap() {
                if let Object::String(bytes, _) = item {
                    for pair in bytes.chunks(2) {
                        let cid = u32::from(pair[0]) << 8 | u32::from(pair[1]);
                        out.push_str(map.get(&cid).map(String::as_str).unwrap_or("?"));
                    }
                }
            }
        }
        out
    }

    #[test]
    fn knows_which_text_needs_shaping() {
        assert!(needs_shaping("مرحبا"));
        assert!(needs_shaping("Name: پیمان")); // Persian
        assert!(needs_shaping("ہے")); // Urdu
        assert!(needs_shaping("\u{FEFB}")); // a presentation form
                                            // Arabic-Indic digits and the Arabic decimal separator are Arabic too:
                                            // Helvetica has neither.
        assert!(needs_shaping("١٢٣"));
        assert!(needs_shaping("3٫5"));
        assert!(
            !needs_shaping("Warraq 123, 4.5 - (x)"),
            "Latin, digits and punctuation alone"
        );
        assert!(!needs_shaping(""));
    }

    const HR: &[u8] = include_bytes!("../../../../tests/fixtures/forms/break-hr.pdf");
    const INTER: &[u8] = include_bytes!("../../../ui/public/fonts/Inter-Variable.ttf");
    const SIGNS: &[u8] = include_bytes!("../../../ui/public/fonts/NotoSansSymbols2-Subset.ttf");

    /// The form with `value` in the field `name`, drawn.
    fn filled(
        name: &str,
        value: &str,
        faces: &[&[u8]],
    ) -> (PdfDocument, ObjectId, AppearanceReport) {
        let mut doc = PdfDocument::open(HR.to_vec(), None).unwrap();
        let id = field(&doc, name);
        doc.doc
            .get_dictionary_mut(id)
            .unwrap()
            .set("V", utf16(value));
        let report = doc.fix_appearances_with(faces, None).unwrap();
        (doc, id, report)
    }

    /// Where each stretch of glyphs starts, from the text matrices.
    fn starts(ops: &[Operation]) -> Vec<f32> {
        ops.iter()
            .filter(|op| op.operator == "Tm")
            .map(|op| op.operands[4].as_float().unwrap())
            .collect()
    }

    /// The fonts used, and whether a glyph drawn in any is the empty box (0).
    fn fonts_used(ops: &[Operation]) -> (Vec<String>, bool) {
        let mut fonts = Vec::new();
        let mut missing = false;
        for op in ops {
            if op.operator == "Tf" {
                fonts.push(String::from_utf8_lossy(op.operands[0].as_name().unwrap()).into_owned());
            }
            if op.operator == "TJ" {
                for item in op.operands[0].as_array().unwrap() {
                    if let Object::String(bytes, _) = item {
                        missing |= bytes.chunks(2).any(|c| c == [0, 0]);
                    }
                }
            }
        }
        (fonts, missing)
    }

    #[test]
    fn each_letter_of_a_comb_field_stands_in_its_own_box() {
        // Ten boxes, fifteen points each.
        let boxes = |value: &str| -> Vec<usize> {
            let (doc, id, report) = filled("t4", value, &[AMIRI]);
            assert_eq!(report.fields, 1, "{value}");
            let (_, ops) = appearance(&doc, id);
            starts(&ops).iter().map(|x| (x / 15.0) as usize).collect()
        };
        assert_eq!(boxes("١٠٩٨٧٦٥٤"), (0..8).collect::<Vec<_>>());
        // An Arabic word starts from the right, and a letter keeps its mark.
        assert_eq!(boxes("سارة"), [6, 7, 8, 9]);
        let marked = boxes("سَارة");
        assert!(marked.iter().all(|b| (6..10).contains(b)), "{marked:?}");
        // More letters than boxes: one line, as before.
        assert_eq!(boxes("١٢٣٤٥٦٧٨٩٠١٢").len(), 1);
    }

    #[test]
    fn a_comb_field_drawn_in_a_row_before_is_drawn_once_more_and_then_left() {
        let (mut doc, id, _) = filled("t4", "١٢٣", &[AMIRI]);
        let again = doc.fix_appearances_with(&[AMIRI], None).unwrap();
        assert_eq!(again, AppearanceReport::default());
        let ap = doc.resolve(doc.doc.get_dictionary(id).unwrap().get(b"AP").unwrap());
        let n = ap
            .as_dict()
            .unwrap()
            .get(b"N")
            .unwrap()
            .as_reference()
            .unwrap();
        doc.doc
            .get_object_mut(n)
            .unwrap()
            .as_stream_mut()
            .unwrap()
            .dict
            .remove(b"WarraqComb");
        assert_eq!(doc.fix_appearances_with(&[AMIRI], None).unwrap().fields, 1);
    }

    #[test]
    fn a_tick_is_drawn_and_never_as_an_empty_box() {
        let faces: &[&[u8]] = &[AMIRI, INTER, SIGNS];
        for (value, count) in [
            ("✓", 1),
            ("Done ✔", 1),
            ("تم ✓", 1),
            ("\u{20C1} 500", 1),
            ("المبلغ 500 \u{20C1}", 1),
            // A sign only the face of signs has.
            ("Cut ✂", 2),
            ("تم ✂", 2),
            ("Ayşe", 1),
            ("Иван", 1),
            ("☑ نعم", 1),
            ("✔\u{FE0F}", 1),
        ] {
            let (doc, id, report) = filled("plain1", value, faces);
            assert_eq!(report.fields, 1, "{value}");
            let (_, ops) = appearance(&doc, id);
            let (fonts, missing) = fonts_used(&ops);
            assert_eq!(fonts.len(), count, "{value}: {fonts:?}");
            assert!(!missing, "{value} has an empty box");
            // A second pass has nothing to do.
            let mut doc = doc;
            assert_eq!(
                doc.fix_appearances_with(faces, None).unwrap(),
                AppearanceReport::default(),
                "{value}"
            );
        }
    }

    #[test]
    fn what_the_standard_fonts_draw_and_what_no_face_has_are_left() {
        let faces: &[&[u8]] = &[AMIRI, INTER, SIGNS];
        for value in ["Sara 12", "Zoë – “5 €” •", "漢字", "✓ 漢"] {
            assert_eq!(
                filled("plain1", value, faces).2,
                AppearanceReport::default(),
                "{value}"
            );
        }
        // With Arabic faces only, as the iPhone calls it, signs alone are left as they were.
        assert_eq!(
            filled("plain1", "✓", &[AMIRI]).2,
            AppearanceReport::default()
        );
    }

    /// A form whose own font was cut to the letters it came with: the other
    /// engine writes a new answer in it all the same, and nothing is drawn.
    #[test]
    fn letters_a_forms_own_font_was_cut_from_are_drawn() {
        let faces: &[&[u8]] = &[AMIRI, INTER, SIGNS];
        let answered_as = |value: &str, flags: i64| {
            let opened = PdfDocument::open(corpus(PDFLIB_FORM), None).unwrap();
            let mut doc = PdfDocument::open(corpus(PDFLIB_FORM), None).unwrap();
            let id = field(&doc, "رقم الهوية");
            let set = doc.doc.get_dictionary_mut(id).unwrap();
            set.set("V", utf16(value));
            set.set("Ff", flags);
            let kids = set.get(b"Kids").unwrap().as_array().unwrap();
            let widget = kids[0].as_reference().unwrap();
            let (mut stream, _) = appearance(&doc, widget);
            // As PDFium writes it: a letter with no code goes in as itself.
            let shown = match flags & FLAG_PASSWORD {
                0 => value.to_string(),
                _ => "*".repeat(value.len()),
            };
            let codes: String = shown
                .encode_utf16()
                .map(|u| {
                    format!(
                        "{:04X}",
                        "1098765432"
                            .find(u as u8 as char)
                            .map_or(u, |i| i as u16 + 12)
                    )
                })
                .collect();
            stream.dict.remove(b"Filter");
            stream.content =
                format!("/Tx BMC q BT 0 g 0 11 Td /Amiri-Regular 12 Tf <{codes}> Tj ET Q EMC")
                    .into_bytes();
            let drawn = doc.doc.add_object(stream);
            doc.set_normal_appearance(widget, drawn).unwrap();
            let report = doc.fix_appearances_with(faces, Some(&opened)).unwrap();
            let (fonts, missing) = fonts_used(&appearance(&doc, widget).1);
            assert!(!missing, "{value} has an empty box");
            let again = doc.fix_appearances_with(faces, Some(&opened)).unwrap();
            assert_eq!(again, AppearanceReport::default(), "{value}, once more");
            let stream = appearance(&doc, widget).0;
            let says = stream.dict.get(b"WarraqText").ok();
            let says = says.map(|t| decode_text_string(t.as_str().unwrap()));
            (report.fields, fonts, says)
        };
        let answered = |value: &str| {
            let (fields, fonts, _) = answered_as(value, 0);
            (fields, fonts)
        };
        let sans = String::from_utf8(font_name(1)).unwrap();
        assert_eq!(answered("Team 12"), (1, vec![sans.clone()]));
        // A password's stars too, and never the password.
        let stars = Some("****".to_string());
        assert_eq!(answered_as("Team", FLAG_PASSWORD), (1, vec![sans], stars));
        // What the font has is left in it, and so is what no face has.
        assert_eq!(answered("9876"), (0, vec!["Amiri-Regular".into()]));
        assert_eq!(answered("漢").0, 0);
    }

    #[test]
    fn another_programs_arrow_is_not_redrawn_for_its_sign_alone() {
        let mut opened = PdfDocument::open(HR.to_vec(), None).unwrap();
        for name in ["plain1", "plain2"] {
            let id = field(&opened, name);
            opened
                .doc
                .get_dictionary_mut(id)
                .unwrap()
                .set("V", utf16("→"));
        }
        let bytes = opened.save_to_vec().unwrap();
        let opened = PdfDocument::open(bytes.clone(), None).unwrap();
        let mut now = PdfDocument::open(bytes, None).unwrap();
        let id = field(&now, "plain2");
        now.doc.get_dictionary_mut(id).unwrap().set("V", utf16("✓"));
        let report = now
            .fix_appearances_with(&[AMIRI, INTER, SIGNS], Some(&opened))
            .unwrap();
        assert_eq!(report.fields, 1);
        assert!(now
            .doc
            .get_dictionary(field(&now, "plain1"))
            .unwrap()
            .get(b"AP")
            .is_err());
    }

    #[test]
    fn an_arabic_value_is_drawn_where_pdfium_left_nothing() {
        let mut doc = PdfDocument::open(corpus(ACROBAT_FORM), None).unwrap();
        let text2 = field(&doc, "Text2");
        let value = "مرحبا بالعالم";
        doc.doc
            .get_dictionary_mut(text2)
            .unwrap()
            .set("V", utf16(value));
        let report = doc.fix_arabic_appearances(AMIRI).unwrap();
        assert_eq!(
            report,
            AppearanceReport {
                fields: 1,
                comments: 0
            }
        );

        let (stream, ops) = appearance(&doc, text2);
        // The border Acrobat drew is still there.
        assert!(
            ops.iter().any(|op| op.operator == "re") && ops.iter().any(|op| op.operator == "s")
        );
        // The text, in a marked /Tx block, in the embedded face.
        assert!(ops.iter().any(|op| op.operator == "BMC"));
        let tf = ops.iter().find(|op| op.operator == "Tf").unwrap();
        assert_eq!(tf.operands[0].as_name().unwrap(), FONT_NAME);
        assert_eq!(
            tf.operands[1].as_float().unwrap(),
            12.0,
            "the size its /DA asks for"
        );
        // Every letter typed is in what is drawn (in visual order, so compare sets).
        let drawn = drawn_text(&doc, &stream, &ops);
        let letters = |s: &str| {
            s.chars()
                .filter(|c| !c.is_whitespace())
                .collect::<BTreeSet<_>>()
        };
        assert_eq!(letters(&drawn), letters(value), "drawn: {drawn}");
        // /Q 2: the line ends at the right edge, less the padding.
        let tm = ops.iter().find(|op| op.operator == "Tm").unwrap();
        let x = tm.operands[4].as_float().unwrap();
        assert!(
            x > 20.0,
            "right-aligned text starts well inside the box: {x}"
        );

        // Saved and reopened, the field keeps its new appearance.
        let saved = doc.save_incremental().unwrap();
        let back = PdfDocument::open(saved, None).unwrap();
        let (stream, ops) = appearance(&back, field(&back, "Text2"));
        assert_eq!(letters(&drawn_text(&back, &stream, &ops)), letters(value));
    }

    #[test]
    fn text_another_writer_drew_without_a_marked_block_is_replaced_not_doubled() {
        // PDFKit writes a field's appearance with its own text object and no
        // `/Tx BMC`: the redrawn value takes its place; the border stays.
        let mut ops = Content::decode(
            b"q 0 0 1 rg 0 0 100 20 re f Q BT /Helv 12 Tf 2 5 Td (old) Tj ET 0 g 0 0 100 20 re S",
        )
        .unwrap()
        .operations;
        remove_text_objects(&mut ops);
        let left: Vec<&str> = ops.iter().map(|op| op.operator.as_str()).collect();
        assert_eq!(left, ["q", "rg", "re", "f", "Q", "g", "re", "S"]);

        let mut unclosed = Content::decode(b"0 g BT /Helv 12 Tf (x) Tj")
            .unwrap()
            .operations;
        remove_text_objects(&mut unclosed);
        let left: Vec<&str> = unclosed.iter().map(|op| op.operator.as_str()).collect();
        assert_eq!(left, ["g"]);
    }

    #[test]
    fn a_value_inherited_from_its_field_reaches_the_widget_below() {
        // pdf-lib's form: the value is on the field, the widget is its kid.
        let mut doc = PdfDocument::open(corpus(PDFLIB_FORM), None).unwrap();
        let report = doc.fix_arabic_appearances(AMIRI).unwrap();
        // "محمد عبد الله" is Arabic; the ID number, all digits, is left alone.
        assert_eq!(report.fields, 1);
        let name = field(&doc, "الاسم الكامل");
        let widget = doc
            .doc
            .get_dictionary(name)
            .unwrap()
            .get(b"Kids")
            .unwrap()
            .as_array()
            .unwrap()[0]
            .as_reference()
            .unwrap();
        let (stream, ops) = appearance(&doc, widget);
        let drawn = drawn_text(&doc, &stream, &ops);
        assert!(
            drawn.contains('م') && drawn.contains('ح') && drawn.contains('د'),
            "{drawn}"
        );
    }

    fn with_format(doc: &mut PdfDocument, field: ObjectId, value: &str, format: &str) {
        let dict = doc.doc.get_dictionary_mut(field).unwrap();
        dict.set("V", utf16(value));
        dict.set(
            "AA",
            Dictionary::from_iter([(
                "F",
                Object::Dictionary(Dictionary::from_iter([
                    ("S", Object::Name(b"JavaScript".to_vec())),
                    ("JS", utf16(format)),
                ])),
            )]),
        );
    }

    #[test]
    fn a_formatted_value_is_drawn_as_its_format_shows_it() {
        let mut doc = PdfDocument::open(corpus(ACROBAT_FORM), None).unwrap();
        let text2 = field(&doc, "Text2");
        with_format(
            &mut doc,
            text2,
            "1500",
            "AFNumber_Format(2, 0, 0, 0, \"SAR \", true);",
        );
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, text2);
        assert_eq!(drawn_text(&doc, &stream, &ops), "SAR 1,500.00");

        // Arabic-Indic digits and the riyal sign, through Warraq's own function.
        let script = format!(
            "AFNumber_Format(0, 0, 2, 0, \" ر.س\", false);\nWarraq_Digits();\n{}",
            crate::forms::script::DIGITS_JS
        );
        with_format(&mut doc, text2, "-1500", &script);
        doc.fix_arabic_appearances(AMIRI).unwrap();
        let (stream, ops) = appearance(&doc, text2);
        let drawn = drawn_text(&doc, &stream, &ops);
        assert!(
            drawn.contains("١٬٥٠٠") && drawn.contains('(') && drawn.contains('س'),
            "{drawn}"
        );
    }

    #[test]
    fn a_calculated_value_is_drawn_when_asked() {
        let mut doc = PdfDocument::open(corpus(ACROBAT_FORM), None).unwrap();
        let text2 = field(&doc, "Text2");
        doc.doc
            .get_dictionary_mut(text2)
            .unwrap()
            .set("V", Object::string_literal("60"));
        // Latin, unformatted: left alone unless it is asked for.
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
        let forced = BTreeSet::from([text2]);
        assert_eq!(doc.redraw_appearances(AMIRI, &forced).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, text2);
        assert_eq!(drawn_text(&doc, &stream, &ops), "60");
    }

    /// Saving a file whose Arabic is already drawn must change nothing — a
    /// signed form would otherwise gain an update after its signature.
    #[test]
    fn what_was_drawn_once_is_not_drawn_again() {
        let mut doc = PdfDocument::open(corpus(PDFLIB_FORM), None).unwrap();
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let saved = doc.save_incremental().unwrap();
        let mut again = PdfDocument::open(saved.clone(), None).unwrap();
        assert_eq!(again.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
        assert_eq!(again.save_incremental().unwrap(), saved);
    }

    #[test]
    fn a_document_without_arabic_values_is_left_untouched() {
        let mut doc = PdfDocument::open(corpus(ACROBAT_FORM), None).unwrap();
        let text2 = field(&doc, "Text2");
        doc.doc
            .get_dictionary_mut(text2)
            .unwrap()
            .set("V", Object::string_literal("Warraq 123"));
        let before = doc.doc.objects.len();
        assert_eq!(
            doc.fix_arabic_appearances(AMIRI).unwrap(),
            AppearanceReport::default()
        );
        assert_eq!(
            doc.doc.objects.len(),
            before,
            "no font embedded for nothing"
        );
    }

    #[test]
    fn a_long_arabic_comment_wraps_inside_its_box() {
        let mut doc = PdfDocument::open(corpus(ACROBAT_FORM), None).unwrap();
        let page = doc.page_id(0).unwrap();
        let comment = doc.doc.add_object(Dictionary::from_iter([
            ("Type", Object::Name(b"Annot".to_vec())),
            ("Subtype", Object::Name(b"FreeText".to_vec())),
            (
                "Rect",
                vec![
                    Object::Real(50.0),
                    Object::Real(480.0),
                    Object::Real(200.0),
                    Object::Real(500.0),
                ]
                .into(),
            ),
            ("DA", Object::string_literal("/Helv 11 Tf 1 0 0 rg")),
            (
                "Contents",
                utf16("هذا تعليق طويل كتبه القارئ على الهامش ليرى كيف يلتف النص داخل المربع"),
            ),
        ]));
        let page = doc.doc.get_dictionary_mut(page).unwrap();
        match page.get_mut(b"Annots") {
            Ok(Object::Array(items)) => items.push(Object::Reference(comment)),
            _ => page.set("Annots", vec![Object::Reference(comment)]),
        }
        let report = doc.fix_arabic_appearances(AMIRI).unwrap();
        assert_eq!(report.comments, 1);
        let (stream, ops) = appearance(&doc, comment);
        // Every line sits inside the box, which grew downwards to hold them.
        let bbox = numbers(stream.dict.get(b"BBox").unwrap()).unwrap();
        let rect = numbers(
            doc.doc
                .get_dictionary(comment)
                .unwrap()
                .get(b"Rect")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(rect[3], 500.0, "the top stays where it was placed");
        // Placed 150 x 20, like EmbedPDF's default box: far too small for it.
        assert!(rect[1] < 480.0, "grew downwards: {rect:?}");
        for op in ops.iter().filter(|op| op.operator == "Tm") {
            let y = op.operands[5].as_float().unwrap();
            assert!(y > bbox[1] && y < bbox[3], "line at {y} inside {bbox:?}");
        }
        let lines: BTreeSet<i64> = ops
            .iter()
            .filter(|op| op.operator == "Tm")
            .map(|op| op.operands[5].as_float().unwrap().round() as i64)
            .collect();
        assert!(lines.len() > 1, "wrapped onto several lines: {lines:?}");
        // Its colour is the one its /DA asks for.
        assert!(ops.iter().any(|op| op.operator == "rg"));
    }

    fn rating_form() -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/fixtures/forms/rating-own-scripts.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    /// A manager's long note in a notes box of fixed size: it was drawn at
    /// the size asked for and ran out of the bottom of the box, cut off.
    #[test]
    fn a_long_note_is_made_smaller_until_all_of_it_shows() {
        let mut doc = PdfDocument::open(rating_form(), None).unwrap();
        let notes = field(&doc, "notes");
        let note = "يُظهر الموظف التزاماً واضحاً بمواعيد التسليم وجودة العمل خلال عام 2026،                     ويتعاون مع فريق ZOOD في المشاريع المشتركة. "
            .repeat(8);
        doc.doc
            .get_dictionary_mut(notes)
            .unwrap()
            .set("V", utf16(&note));
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, notes);
        assert!(stream.dict.has(b"WarraqFit"));
        let size = ops.iter().find(|op| op.operator == "Tf").unwrap().operands[1]
            .as_float()
            .unwrap();
        assert!(
            (MIN_FIT..12.0).contains(&size),
            "smaller than asked: {size}"
        );
        let bbox = numbers(stream.dict.get(b"BBox").unwrap()).unwrap();
        let lines: Vec<f32> = ops
            .iter()
            .filter(|op| op.operator == "Tm")
            .map(|op| op.operands[5].as_float().unwrap())
            .collect();
        assert!(lines.len() > 4, "{lines:?}");
        for y in &lines {
            assert!(*y >= bbox[1] && *y < bbox[3], "line at {y} inside {bbox:?}");
        }
        // Nothing was dropped to make it fit.
        let letters = |s: &str| {
            s.chars()
                .filter(|c| !c.is_whitespace())
                .collect::<BTreeSet<_>>()
        };
        assert_eq!(letters(&drawn_text(&doc, &stream, &ops)), letters(&note));
        // Drawn once, it is not drawn again.
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }

    #[test]
    fn a_value_wider_than_its_one_line_box_is_made_smaller() {
        let mut doc = PdfDocument::open(rating_form(), None).unwrap();
        let score = field(&doc, "score_1");
        doc.doc
            .get_dictionary_mut(score)
            .unwrap()
            .set("V", utf16("أداء يفوق التوقعات بكثير هذا العام"));
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, score);
        let size = ops.iter().find(|op| op.operator == "Tf").unwrap().operands[1]
            .as_float()
            .unwrap();
        assert!((MIN_FIT..12.0).contains(&size), "{size}");
        let bbox = numbers(stream.dict.get(b"BBox").unwrap()).unwrap();
        let x = ops.iter().find(|op| op.operator == "Tm").unwrap().operands[4]
            .as_float()
            .unwrap();
        assert!(x >= bbox[0] && x < bbox[2], "starts inside the box: {x}");
    }

    /// A field as a browser left it — Arabic in a system font that is not
    /// in the file — is redrawn on a save even when nothing changed since
    /// the file was opened; one its author drew in an embedded font stays.
    #[test]
    fn a_browsers_drawing_is_replaced_and_the_authors_own_is_kept() {
        let drawing = |doc: &mut PdfDocument, name: &str, embedded: bool| -> ObjectId {
            let id = field(doc, name);
            let mut descriptor = Dictionary::from_iter([
                ("Type", Object::Name(b"FontDescriptor".to_vec())),
                ("FontName", Object::Name(b"Arial".to_vec())),
            ]);
            if embedded {
                let file = doc
                    .doc
                    .add_object(Stream::new(Dictionary::new(), b"not a real font".to_vec()));
                descriptor.set("FontFile2", Object::Reference(file));
            }
            let descriptor = doc.doc.add_object(descriptor);
            let font = doc.doc.add_object(Dictionary::from_iter([
                ("Type", Object::Name(b"Font".to_vec())),
                ("Subtype", Object::Name(b"TrueType".to_vec())),
                ("BaseFont", Object::Name(b"Arial".to_vec())),
                ("FontDescriptor", Object::Reference(descriptor)),
            ]));
            let resources = Dictionary::from_iter([(
                "Font",
                Object::Dictionary(Dictionary::from_iter([("F9", Object::Reference(font))])),
            )]);
            let stream = doc.doc.add_object(Stream::new(
                Dictionary::from_iter([
                    ("Type", Object::Name(b"XObject".to_vec())),
                    ("Subtype", Object::Name(b"Form".to_vec())),
                    (
                        "BBox",
                        vec![0.into(), 0.into(), 180.into(), 22.into()].into(),
                    ),
                    ("Resources", Object::Dictionary(resources)),
                ]),
                b"/Tx BMC BT /F9 12 Tf 2 6 Td (abc) Tj ET EMC".to_vec(),
            ));
            let widget = doc.doc.get_dictionary_mut(id).unwrap();
            widget.set("V", utf16("جيد جداً"));
            widget.set(
                "AP",
                Dictionary::from_iter([("N", Object::Reference(stream))]),
            );
            id
        };
        let mut doc = PdfDocument::open(rating_form(), None).unwrap();
        let browser = drawing(&mut doc, "label_1", false);
        let author = drawing(&mut doc, "label_2", true);
        let as_opened = doc.save_to_vec().unwrap();
        let opened = PdfDocument::open(as_opened.clone(), None).unwrap();
        let mut doc = PdfDocument::open(as_opened, None).unwrap();
        let report = doc.fix_arabic_appearances_since(AMIRI, &opened).unwrap();
        assert_eq!(report.fields, 1);
        let font_of = |doc: &PdfDocument, id: ObjectId| -> Vec<u8> {
            let (_, ops) = appearance(doc, id);
            let tf = ops.iter().find(|op| op.operator == "Tf").unwrap();
            tf.operands[0].as_name().unwrap().to_vec()
        };
        assert_eq!(font_of(&doc, browser), FONT_NAME);
        assert_eq!(font_of(&doc, author), b"F9");
    }

    fn choices_form() -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/fixtures/forms/choices-plain.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    /// A drop-down as EmbedPDF leaves it once an option is chosen: the
    /// value in `/V`, and an appearance that draws `shown` clear of the arrow.
    fn choose(doc: &mut PdfDocument, name: &str, value: Object, shown: &str) -> ObjectId {
        let id = field(doc, name);
        let content = format!(
            "/Tx BMC\nq\n5 1 127 20 re\nW\nn\nBT\n0 g\n5 7.03 Td\n/Helv 11 Tf\n({shown}) Tj\nET\nQ\nEMC\n\
             q\n0 g\n139.5 12.5 m\n145.5 12.5 l\n142.5 9.5 l\n139.5 12.5 l f\nQ\n"
        );
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Form".to_vec()));
        dict.set("BBox", vec![0.into(), 0.into(), 150.into(), 22.into()]);
        let stream = doc.doc.add_object(Stream::new(dict, content.into_bytes()));
        let mut ap = Dictionary::new();
        ap.set("N", Object::Reference(stream));
        let annot = doc.doc.get_dictionary_mut(id).unwrap();
        annot.set("V", value);
        annot.set("AP", ap);
        id
    }

    fn shown_strings(ops: &[Operation]) -> Vec<String> {
        ops.iter()
            .filter(|op| op.operator == "Tj")
            .filter_map(|op| op.operands.first()?.as_str().ok().map(decode_text_string))
            .collect()
    }

    /// "Finance" is stored as FIN: the page, and every other reader, showed
    /// FIN once it was chosen (HR forms, 2026-12-21).
    #[test]
    fn a_drop_down_shows_the_words_of_its_option_not_the_value_stored_for_them() {
        let mut doc = PdfDocument::open(choices_form(), None).unwrap();
        let dept = choose(&mut doc, "dept", Object::string_literal("FIN"), "FIN");
        let city = choose(&mut doc, "city", Object::string_literal("Jeddah"), "Jeddah");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, dept);
        assert_eq!(shown_strings(&ops), ["Finance"]);
        // In the font it was in, where it was, with the arrow beside it.
        assert!(ops
            .iter()
            .any(|op| op.operator == "Tf"
                && op.operands[0].as_name().ok() == Some(b"Helv".as_slice())));
        assert!(ops.iter().any(|op| op.operator == "f"));
        assert!(!stream.dict.has(b"WarraqText"));
        // The value itself is what the form stores.
        let value = doc.doc.get_dictionary(dept).unwrap().get(b"V").unwrap();
        assert_eq!(value.as_str().unwrap(), b"FIN");
        // An option that is its own words is left as it was drawn.
        assert_eq!(shown_strings(&appearance(&doc, city).1), ["Jeddah"]);
        // And nothing is drawn twice.
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }

    #[test]
    fn a_drop_down_already_showing_its_option_is_left_alone() {
        let mut doc = PdfDocument::open(choices_form(), None).unwrap();
        choose(&mut doc, "dept", Object::string_literal("FIN"), "Finance");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }

    /// Arabic options stored under Latin values: the Arabic is drawn, joined,
    /// in the text area beside the arrow and not under it.
    #[test]
    fn an_arabic_option_is_drawn_for_the_value_stored_for_it() {
        let mut doc = PdfDocument::open(choices_form(), None).unwrap();
        let region = choose(&mut doc, "region", Object::string_literal("W"), "W");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, region);
        // Read back glyph by glyph, which is in the order it is seen.
        let seen: String = drawn_text(&doc, &stream, &ops).chars().rev().collect();
        assert_eq!(seen, "الغربية");
        assert_eq!(
            stream
                .dict
                .get(b"WarraqText")
                .map(|t| decode_text_string(t.as_str().unwrap()))
                .unwrap(),
            "الغربية"
        );
        assert!(shown_strings(&ops).is_empty(), "the stored value is gone");
        let clip = text_clip(&ops).unwrap();
        assert_eq!(clip, [5.0, 1.0, 132.0, 21.0]);
        let x = ops.iter().find(|op| op.operator == "Tm").unwrap().operands[4]
            .as_float()
            .unwrap();
        assert!(x > 5.0 && x < 132.0, "inside its text area: {x}");
        assert!(ops.iter().any(|op| op.operator == "f"), "the arrow stays");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }

    /// Centred words cannot be swapped in place: they would start where the
    /// shorter value started. They are drawn whole.
    #[test]
    fn a_centred_drop_down_is_redrawn_with_its_options_words() {
        let mut doc = PdfDocument::open(choices_form(), None).unwrap();
        let dept = choose(&mut doc, "dept", Object::string_literal("IT"), "IT");
        doc.doc.get_dictionary_mut(dept).unwrap().set("Q", 1);
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, dept);
        assert_eq!(drawn_text(&doc, &stream, &ops), "Information Technology");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }

    /// Options kept on the field above (`emp2.band`) are found from the widget.
    #[test]
    fn options_on_the_field_above_are_read() {
        let mut doc = PdfDocument::open(choices_form(), None).unwrap();
        let band = field(&doc, "band");
        let parent = doc
            .doc
            .get_dictionary(band)
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        doc.doc.get_dictionary_mut(parent).unwrap().set(
            "Opt",
            vec![Object::Array(vec![
                Object::string_literal("B1"),
                Object::string_literal("Band one"),
            ])],
        );
        choose(&mut doc, "band", Object::string_literal("B1"), "B1");
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        assert_eq!(shown_strings(&appearance(&doc, band).1), ["Band one"]);
    }

    /// A list (not a drop-down) of Arabic options showed rows of nothing in
    /// every other reader after Save: PDFium draws each row in Helvetica.
    #[test]
    fn a_list_of_arabic_options_draws_every_row_and_tints_the_chosen_one() {
        let lists = std::fs::read(format!(
            "{}/../../../tests/fixtures/forms/choices-list-ar.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let mut doc = PdfDocument::open(lists, None).unwrap();
        // Both Arabic lists are drawn, whatever they hold; then nothing is.
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 2);
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
        let list = field(&doc, "branch_ar");
        doc.doc
            .get_dictionary_mut(list)
            .unwrap()
            .set("V", Object::string_literal("J"));
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        let (stream, ops) = appearance(&doc, list);
        // Read back glyph by glyph, which is in the order it is seen.
        let seen: String = drawn_text(&doc, &stream, &ops).chars().rev().collect();
        for row in ["الرياض", "جدة", "الدمام", "مكة المكرمة"] {
            assert!(seen.contains(row), "{row} is drawn: {seen}");
        }
        // One tinted row, behind the second line of text.
        let tints: Vec<&Operation> = ops.iter().filter(|op| op.operator == "f").collect();
        assert_eq!(tints.len(), 1);
        let rows: Vec<f32> = ops
            .iter()
            .filter(|op| op.operator == "Tm")
            .map(|op| op.operands[5].as_float().unwrap())
            .collect();
        let mut baselines = rows.clone();
        baselines.dedup();
        assert!(
            baselines.len() >= 4,
            "a baseline for each row: {baselines:?}"
        );
        let tint = ops
            .iter()
            .position(|op| op.operator == "f")
            .and_then(|at| ops.get(at - 1))
            .unwrap();
        let (bottom, height) = (
            tint.operands[1].as_float().unwrap(),
            tint.operands[3].as_float().unwrap(),
        );
        assert!(
            bottom < baselines[1] && baselines[1] < bottom + height,
            "the tint is behind the chosen row"
        );
        assert!(baselines[0] > bottom + height && baselines[2] < bottom);
        // Drawn for this state: saving again changes nothing.
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
        // Another row chosen is drawn again.
        doc.doc
            .get_dictionary_mut(list)
            .unwrap()
            .set("V", Object::string_literal("D"));
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 1);
        // A list of Latin options stays PDFium's.
        let level = field(&doc, "level");
        doc.doc
            .get_dictionary_mut(level)
            .unwrap()
            .set("V", Object::string_literal("Senior"));
        assert_eq!(doc.fix_arabic_appearances(AMIRI).unwrap().fields, 0);
    }
}
