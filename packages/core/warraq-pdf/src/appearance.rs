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
use warraq_text::{base_direction, Direction, ShapedGlyph, Shaper};

use crate::document::decode_text_string;
use crate::fonts::{embed_subset_font, FontSubset};
use crate::show::{show_line, ShownLine};
use crate::{Error, PdfDocument, Result};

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
/// Annotation flag: hidden (table 167).
const ANNOT_HIDDEN: i64 = 1 << 1;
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
    /// The appearance being replaced: its border and background stay.
    old: Option<Stream>,
}

/// A laid-out line: where its baseline starts, and its glyphs in visual order.
struct Line {
    x: f32,
    y: f32,
    glyphs: Vec<ShapedGlyph>,
}

impl PdfDocument {
    /// Redraw the appearance of every text field, combo box and text-box
    /// comment that holds Arabic, in `font` (a bundled face). Everything else
    /// is left as it is, and so is a document with nothing to redraw.
    pub fn fix_arabic_appearances(&mut self, font: &[u8]) -> Result<AppearanceReport> {
        self.redraw_appearances(font, &BTreeSet::new())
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
        let unchanged = self.unchanged_since(opened);
        let signed = opened.signature_fields().iter().any(|f| f.value.is_some());
        // Unsigned, what is as it was opened is still redrawn when it was
        // drawn badly — a field filled in a browser, its Arabic in a system
        // font and letter by letter — but an appearance its author drew
        // with fonts of its own in the file is that author's, and stays.
        let keep = if signed {
            unchanged
        } else {
            unchanged
                .into_iter()
                .filter(|id| self.drawn_with_own_fonts(*id))
                .collect()
        };
        self.redraw(font, &BTreeSet::new(), &keep)
    }

    /// `fix_arabic_appearances`, and also every text field in `fields` (by
    /// the field's object, or a widget's) whatever it holds: a value Warraq
    /// calculated has no appearance until something draws one.
    pub fn redraw_appearances(
        &mut self,
        font: &[u8],
        fields: &BTreeSet<ObjectId>,
    ) -> Result<AppearanceReport> {
        self.redraw(font, fields, &BTreeSet::new())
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
        let embedded = |font: &Dictionary| -> bool {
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
        };
        let mut any = false;
        for (_, font) in fonts.iter().take(64) {
            let Object::Dictionary(font) = self.resolve(font) else {
                return false;
            };
            if embedded(&font) {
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
        font: &[u8],
        fields: &BTreeSet<ObjectId>,
        keep: &BTreeSet<ObjectId>,
    ) -> Result<AppearanceReport> {
        let mut jobs = self.appearance_jobs(fields);
        jobs.retain(|job| !keep.contains(&job.annot));
        if jobs.is_empty() {
            return Ok(AppearanceReport::default());
        }
        let shaper = Shaper::new(font).map_err(|e| Error::Font(e.to_string()))?;
        // Lay every one out first, so one subset of the face serves them all.
        let laid: Vec<(Job, f32, Vec<Line>)> = jobs
            .into_iter()
            .map(|mut job| {
                let (size, lines) = layout(&shaper, &job);
                if job.comment && grow_to_fit(&mut job, &shaper, size, &lines) {
                    let (size, lines) = layout(&shaper, &job);
                    return (job, size, lines);
                }
                (job, size, lines)
            })
            .collect();
        let glyphs: Vec<ShapedGlyph> = laid
            .iter()
            .flat_map(|(_, _, lines)| lines.iter().flat_map(|line| line.glyphs.iter().cloned()))
            .collect();
        let subset = FontSubset::build(font, &shaper, &glyphs)?;
        let font_id = embed_subset_font(&mut self.doc, &shaper, &subset, "WarraqArabic");

        let mut report = AppearanceReport::default();
        for (job, size, lines) in laid {
            let stream = self.appearance_stream(&job, size, &lines, font_id, &subset, &shaper)?;
            let stream_id = self.doc.add_object(stream);
            let ap = match self
                .doc
                .get_dictionary(job.annot)
                .ok()
                .and_then(|annot| annot.get(b"AP").ok())
            {
                Some(Object::Dictionary(d)) => d.clone(),
                Some(Object::Reference(id)) => {
                    self.doc.get_dictionary(*id).cloned().unwrap_or_default()
                }
                _ => Dictionary::new(),
            };
            let mut ap = ap;
            ap.set("N", Object::Reference(stream_id));
            let annot = self.doc.get_dictionary_mut(job.annot).map_err(parse)?;
            annot.set("AP", ap);
            if job.grown {
                annot.set(
                    "Rect",
                    job.rect
                        .iter()
                        .map(|v| Object::Real(*v))
                        .collect::<Vec<_>>(),
                );
            }
            self.mark_touched(job.annot);
            if job.comment {
                report.comments += 1;
            } else {
                report.fields += 1;
            }
        }
        Ok(report)
    }

    /// Every annotation on every page whose appearance must be redrawn.
    fn appearance_jobs(&self, forced: &BTreeSet<ObjectId>) -> Vec<Job> {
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
                    jobs.extend(self.job_for(id, forced));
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
        let mut id = widget;
        let mut seen = BTreeSet::new();
        while seen.insert(id) {
            let dict = self.doc.get_dictionary(id).ok()?;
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
            id = dict.get(b"Parent").ok()?.as_reference().ok()?;
        }
        None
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

    fn job_for(&self, id: ObjectId, forced: &BTreeSet<ObjectId>) -> Option<Job> {
        let dict = self.doc.get_dictionary(id).ok()?;
        let flags = dict
            .get(b"F")
            .ok()
            .and_then(|f| f.as_i64().ok())
            .unwrap_or(0);
        if flags & ANNOT_HIDDEN != 0 {
            return None;
        }
        let (text, comment, multiline) = match dict.get(b"Subtype").ok()?.as_name().ok()? {
            b"Widget" => {
                let kind = self.field_value(id, b"FT")?;
                let kind = kind.as_name().ok()?;
                let field_flags = self
                    .field_value(id, b"Ff")
                    .and_then(|f| f.as_i64().ok())
                    .unwrap_or(0);
                if field_flags & FLAG_PASSWORD != 0 {
                    return None;
                }
                let value = match (kind, self.field_value(id, b"V")?) {
                    (b"Tx", Object::String(bytes, _)) => decode_text_string(&bytes),
                    (b"Ch", Object::String(bytes, _)) if field_flags & FLAG_COMBO != 0 => {
                        decode_text_string(&bytes)
                    }
                    _ => return None,
                };
                (
                    value,
                    false,
                    kind == b"Tx" && field_flags & FLAG_MULTILINE != 0,
                )
            }
            b"FreeText" => {
                let contents = self.resolve(dict.get(b"Contents").ok()?);
                (decode_text_string(contents.as_str().ok()?), true, true)
            }
            _ => return None,
        };
        // What the field's format shows, when it has one Warraq runs.
        let shown = if comment {
            None
        } else {
            self.field_script(id, b"F")
                .and_then(|format| crate::forms::run::show(&format, &text))
        };
        let formatted = shown.as_ref().is_some_and(|s| s.text != text);
        let red = shown.as_ref().is_some_and(|s| s.red);
        let text = shown.map(|s| s.text).unwrap_or(text);
        let force = !comment && !forced.is_empty() && self.within(id, forced);
        if !needs_shaping(&text) && !formatted && !red && !force {
            return None;
        }

        let old = dict
            .get(b"AP")
            .ok()
            .map(|ap| self.resolve(ap))
            .and_then(|ap| ap.as_dict().ok().and_then(|d| d.get(b"N").ok().cloned()))
            .map(|n| self.resolve(&n))
            .and_then(|n| n.as_stream().ok().cloned());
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
        if drawn.as_deref() == Some(text.as_str()) && fitted {
            return None;
        }
        let rect = numbers(&self.resolve(dict.get(b"Rect").ok()?))?;
        let (w, h) = ((rect[2] - rect[0]).abs(), (rect[3] - rect[1]).abs());
        if w < 1.0 || h < 1.0 {
            return None;
        }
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
            Some(1) => Align::Center,
            Some(2) => Align::Right,
            // An explicit left is honoured; no /Q at all means the start of
            // the text's own direction, which for Arabic is the right.
            Some(0) if dict.has(b"Q") => Align::Left,
            _ => Align::Start,
        };
        Some(Job {
            annot: id,
            comment,
            text,
            bbox,
            rect,
            grown: false,
            matrix,
            size,
            color,
            align,
            multiline,
            old,
        })
    }

    fn appearance_stream(
        &self,
        job: &Job,
        size: f32,
        lines: &[Line],
        font_id: ObjectId,
        subset: &FontSubset,
        shaper: &Shaper,
    ) -> Result<Stream> {
        let [x0, y0, x1, y1] = job.bbox;
        let mut text = vec![
            Operation::new("q", vec![]),
            Operation::new(
                "re",
                vec![
                    Object::Real(x0 + 1.0),
                    Object::Real(y0 + 1.0),
                    Object::Real((x1 - x0 - 2.0).max(0.0)),
                    Object::Real((y1 - y0 - 2.0).max(0.0)),
                ],
            ),
            Operation::new("W", vec![]),
            Operation::new("n", vec![]),
            Operation::new("BT", vec![]),
        ];
        if job.color.is_empty() {
            text.push(Operation::new("g", vec![0.into()]));
        } else {
            text.extend(job.color.iter().cloned());
        }
        text.push(Operation::new(
            "Tf",
            vec![Object::Name(FONT_NAME.to_vec()), Object::Real(size)],
        ));
        for line in lines {
            draw_line(&mut text, line, size, subset, shaper);
        }
        text.push(Operation::new("ET", vec![]));
        text.push(Operation::new("Q", vec![]));

        // Around the text, what was drawn before — border and background —
        // with the text block inside `/Tx BMC … EMC` replaced.
        let mut ops = job
            .old
            .as_ref()
            .and_then(|s| {
                let bytes = s
                    .decompressed_content_with_limit(crate::document::MAX_STREAM)
                    .ok()?;
                Content::decode(&bytes).ok()
            })
            .map(|c| c.operations)
            .unwrap_or_default();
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
        fonts.set(FONT_NAME, Object::Reference(font_id));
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
        dict.set("WarraqText", crate::signature::text_string(&job.text));
        dict.set("WarraqFit", true);
        let mut stream = Stream::new(dict, content);
        let _ = stream.compress();
        Ok(stream)
    }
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
fn grow_to_fit(job: &mut Job, shaper: &Shaper, size: f32, lines: &[Line]) -> bool {
    let metrics = shaper.metrics();
    let em = ((metrics.ascent - metrics.descent) / 1000.0).max(0.5);
    let [x0, y0, x1, y1] = job.bbox;
    let (w, h) = (x1 - x0, y1 - y0);
    let widest = lines
        .iter()
        .map(|line| width_at_one(&line.glyphs) * size)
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
fn layout(shaper: &Shaper, job: &Job) -> (f32, Vec<Line>) {
    let metrics = shaper.metrics();
    let [x0, y0, x1, y1] = job.bbox;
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

    if !job.multiline {
        let text = job.text.replace(['\n', '\r'], " ");
        let glyphs = shaper.shape_line(&text);
        let natural = width_at_one(&glyphs).max(0.001);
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

    let wrap = |size: f32| -> Vec<String> {
        let mut texts: Vec<String> = Vec::new();
        for paragraph in job.text.replace('\r', "").split('\n') {
            let mut current = String::new();
            for word in paragraph.split(' ') {
                let candidate = if current.is_empty() {
                    word.to_string()
                } else {
                    format!("{current} {word}")
                };
                if !current.is_empty()
                    && width_at_one(&shaper.shape_line(&candidate)) * size > inner
                {
                    texts.push(std::mem::replace(&mut current, word.to_string()));
                } else {
                    current = candidate;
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
            let glyphs = shaper.shape_line(&text);
            let line = Line {
                x: start(&text, width_at_one(&glyphs) * size),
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
    line: &Line,
    size: f32,
    subset: &FontSubset,
    shaper: &Shaper,
) {
    show_line(
        ops,
        subset,
        shaper,
        &ShownLine {
            glyphs: &line.glyphs,
            matrix: [1.0, 0.0, 0.0, 1.0, line.x, line.y],
            size,
            space_stretch: 0.0,
            groups: &[],
        },
    );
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
}
