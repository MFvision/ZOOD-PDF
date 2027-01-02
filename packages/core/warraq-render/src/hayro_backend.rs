//! Pure-Rust backend on `hayro` (raster) and `hayro-interpret` (glyph device).
use crate::{Bitmap, MarkedGlyphs, RenderDoc, RenderError, MAX_NESTED};
use hayro::vello_cpu::kurbo::{Affine, BezPath, Rect};
use hayro::{render, RenderCache, RenderSettings};
use hayro_interpret::font::Glyph;
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::hayro_syntax::Pdf;
use hayro_interpret::util::TransformExt;
use hayro_interpret::{
    interpret_annotations, interpret_page, BlendMode, ClipPath, Context, Device, GlyphDrawMode,
    Image, InterpreterCache, InterpreterSettings, Paint, PathDrawMode, SoftMask,
};
use skrifa::instance::{LocationRef, Size};
use skrifa::outline::{DrawSettings, OutlinePen};
use skrifa::raw::TableProvider;
use skrifa::{GlyphId, MetadataProvider};
use std::collections::HashMap;
use std::sync::Arc;
use warraq_text::PositionedGlyph;
use warraq_text::{best_match, Descriptor, ShapeSampler, MAX_DISTANCE};

/// Feeds an outline into a [`ShapeSampler`] so an unidentified glyph can be
/// recognised by its shape (the last rung of the extraction ladder, ADR-0005).
#[derive(Default)]
struct SamplePen(ShapeSampler);

impl OutlinePen for SamplePen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y);
    }
    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        self.0.quad_to(cx, cy, x, y);
    }
    fn curve_to(&mut self, c1x: f32, c1y: f32, c2x: f32, c2y: f32, x: f32, y: f32) {
        self.0.curve_to(c1x, c1y, c2x, c2y, x, y);
    }
    fn close(&mut self) {}
}

/// Signature of an embedded glyph's outline, for shape recognition.
fn outline_descriptor(data: &[u8], gid: u32) -> Option<Descriptor> {
    let f = skrifa::FontRef::new(data).ok()?;
    let upem = f.head().ok()?.units_per_em() as f32;
    let outline = f.outline_glyphs().get(GlyphId::new(gid))?;
    let mut pen = SamplePen::default();
    outline
        .draw(
            DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
            &mut pen,
        )
        .ok()?;
    pen.0.finish(upem)
}

/// Accumulates the bounding box of an outline (font units).
#[derive(Default)]
struct BoundsPen {
    min: (f32, f32),
    max: (f32, f32),
    any: bool,
}

impl BoundsPen {
    fn add(&mut self, x: f32, y: f32) {
        if !self.any {
            self.min = (x, y);
            self.max = (x, y);
            self.any = true;
        } else {
            self.min = (self.min.0.min(x), self.min.1.min(y));
            self.max = (self.max.0.max(x), self.max.1.max(y));
        }
    }
}

impl OutlinePen for BoundsPen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.add(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.add(x, y);
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        self.add(cx0, cy0);
        self.add(x, y);
    }
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        self.add(cx0, cy0);
        self.add(cx1, cy1);
        self.add(x, y);
    }
    fn close(&mut self) {}
}

/// Records the device-space bounding box of everything drawn into it (Type3 glyph procedures).
#[derive(Default)]
struct BoundsDevice {
    min: (f64, f64),
    max: (f64, f64),
    any: bool,
}

impl BoundsDevice {
    fn add_rect(&mut self, r: Rect) {
        for (x, y) in [(r.x0, r.y0), (r.x1, r.y1)] {
            if !self.any {
                self.min = (x, y);
                self.max = (x, y);
                self.any = true;
            } else {
                self.min = (self.min.0.min(x), self.min.1.min(y));
                self.max = (self.max.0.max(x), self.max.1.max(y));
            }
        }
    }
}

impl<'a> Device<'a> for BoundsDevice {
    fn set_soft_mask(&mut self, _: Option<SoftMask<'a>>) {}
    fn set_blend_mode(&mut self, _: BlendMode) {}
    fn draw_path(&mut self, path: &BezPath, transform: Affine, _: &Paint<'a>, _: &PathDrawMode) {
        use hayro::vello_cpu::kurbo::Shape;
        let mut p = path.clone();
        p.apply_affine(transform);
        self.add_rect(p.bounding_box());
    }
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
    fn draw_glyph(
        &mut self,
        _: &Glyph<'a>,
        _: Affine,
        _: Affine,
        _: &Paint<'a>,
        _: &GlyphDrawMode,
    ) {
    }
    fn draw_image(&mut self, _: Image<'a, '_>, transform: Affine) {
        self.add_rect(transform.transform_rect_bbox(Rect::new(0.0, 0.0, 1.0, 1.0)));
    }
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

/// A letter that the page draws itself: its font, which it is, and how it is
/// turned and sized.
type OwnLetter = (u128, u32, [u64; 4]);

/// The box round what each letter paints that a page draws itself, from where
/// it starts. Chrome draws all of a variable font's letters so, and a page has
/// each of them many times: its steps were read again for every one.
#[derive(Default)]
struct OwnLetters(HashMap<OwnLetter, Option<Rect>>);

impl OwnLetters {
    fn bounds<'a>(
        &mut self,
        glyph: &hayro_interpret::font::Type3Glyph<'a>,
        placed: Affine,
        paint: &Paint<'a>,
    ) -> Option<Rect> {
        let c = placed.as_coeffs();
        let way = [c[0], c[1], c[2], c[3]];
        let key = (
            glyph.font_cache_key(),
            glyph.glyph_id().to_u32(),
            way.map(f64::to_bits),
        );
        let from_start = *self.0.entry(key).or_insert_with(|| {
            let mut b = BoundsDevice::default();
            let at_start = Affine::new([c[0], c[1], c[2], c[3], 0.0, 0.0]);
            glyph.interpret(&mut b, at_start, Affine::IDENTITY, paint);
            b.any.then(|| Rect::new(b.min.0, b.min.1, b.max.0, b.max.1))
        });
        from_start.map(|b| Rect::new(b.x0 + c[4], b.y0 + c[5], b.x1 + c[4], b.y1 + c[5]))
    }
}

/// Classify a small blob (bounds in em units, y up) as a combining dot mark; see `dot_mark_from_outline`.
fn dot_mark_from_bounds(w: f32, h: f32) -> Option<char> {
    if h > 0.22 || w > 0.45 || h < 0.03 {
        return None;
    }
    // above-variant by count; `warraq-text` flips to the below-variant from the glyph's position
    Some(
        match if w < 0.17 {
            1
        } else if h > 0.6 * w {
            3
        } else {
            2
        } {
            1 => '\u{0307}',
            2 => '\u{0308}',
            _ => '\u{20DB}',
        },
    )
}

/// Fonts such as Noto Naskh Arabic build dotted letters from a skeleton glyph plus separate
/// dot glyphs; producers map the dots to nothing. Classify a text-less, zero-advance glyph by its
/// outline: a dot-sized blob above or below the baseline becomes a combining dot mark
/// (U+0307/U+0308/U+20DB above, U+0323/U+0324/U+20E8 below) which `warraq-text` recomposes.
fn dot_mark_from_outline(data: &[u8], gid: u32) -> Option<(char, (f32, f32))> {
    let f = skrifa::FontRef::new(data).ok()?;
    let upem = f.head().ok()?.units_per_em() as f32;
    let outline = f.outline_glyphs().get(GlyphId::new(gid))?;
    let mut pen = BoundsPen::default();
    outline
        .draw(
            DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
            &mut pen,
        )
        .ok()?;
    if !pen.any {
        return None;
    }
    let (w, h) = (
        (pen.max.0 - pen.min.0) / upem,
        (pen.max.1 - pen.min.1) / upem,
    );
    let center = (
        (pen.min.0 + pen.max.0) / 2.0 / upem,
        (pen.min.1 + pen.max.1) / 2.0 / upem,
    );
    dot_mark_from_bounds(w, h).map(|m| (m, center))
}

pub struct HayroDoc {
    pub(crate) pdf: Pdf,
}

impl HayroDoc {
    pub fn open(
        bytes: impl Into<Arc<Vec<u8>>>,
        _password: Option<&str>,
    ) -> Result<Self, RenderError> {
        let bytes = bytes.into();
        let pdf = Pdf::new(bytes).map_err(|e| {
            let msg = format!("{e:?}");
            if msg.contains("Password") || msg.contains("Decryption") {
                RenderError::Password
            } else {
                RenderError::Parse(msg)
            }
        })?;
        Ok(Self { pdf })
    }
}

/// Collects the page's axis-aligned lines (see `crate::Rule`): strokes along
/// an axis, the edges of filled rectangles, and filled rectangles thin
/// enough to be a line — which is how Chrome and Word draw table borders.
/// Nothing white is kept: a white fill hides, it does not draw.
#[derive(Default)]
struct RuleDevice {
    rules: Vec<crate::Rule>,
    overflow: bool,
    /// Small filled dots and dashes, each its middle and its size: a dotted
    /// or dashed line is drawn as a row of them.
    dots: Vec<(f64, f64, f64, f64)>,
    pictures: Vec<[f32; 4]>,
    masked: Vec<[f32; 4]>,
    /// Whether a mask is set, and for each open group whether it has one.
    mask: bool,
    groups: Vec<bool>,
    letters: Vec<(f32, f32)>,
}

/// A filled rectangle no thicker than this is a line, not a box.
const THIN: f64 = 3.0;
/// A dot, or a dash's thickness, is no larger than this.
const DOT: f64 = 3.5;
/// A dash is no longer than this.
const DASH: f64 = 12.0;
/// More dots and dashes than this on a page are not looked at.
const MAX_DOTS: usize = 40_000;
/// Out of axis by less than this still counts as along it.
const SLANT: f64 = 0.6;

impl RuleDevice {
    fn push(&mut self, horizontal: bool, at: f64, a: f64, b: f64) {
        if self.overflow
            || (b - a).abs() < 1.5
            || !at.is_finite()
            || !a.is_finite()
            || !b.is_finite()
        {
            return;
        }
        if self.rules.len() >= crate::MAX_RULES {
            self.overflow = true;
            return;
        }
        self.rules.push(crate::Rule {
            horizontal,
            at: at as f32,
            from: a.min(b) as f32,
            to: a.max(b) as f32,
        });
    }

    fn segment(&mut self, p: hayro::vello_cpu::kurbo::Point, q: hayro::vello_cpu::kurbo::Point) {
        if (p.y - q.y).abs() < SLANT {
            self.push(true, (p.y + q.y) / 2.0, p.x, q.x);
        } else if (p.x - q.x).abs() < SLANT {
            self.push(false, (p.x + q.x) / 2.0, p.y, q.y);
        }
    }

    /// Rows and columns of evenly spaced small dots or dashes, as a dotted
    /// or dashed border is drawn, are lines too: Chrome fills each dot and
    /// dash of one as a shape of its own.
    fn dotted_lines(&mut self) {
        let dots = std::mem::take(&mut self.dots);
        let mut in_line = vec![false; dots.len()];
        for horizontal in [true, false] {
            // Where each is along the line, across it, and how long.
            let place = |k: usize| -> (f64, f64, f64) {
                let (x, y, w, h) = dots[k];
                if horizontal {
                    (x, y, w)
                } else {
                    (y, x, h)
                }
            };
            let thick = |k: usize| if horizontal { dots[k].3 } else { dots[k].2 };
            let mut order: Vec<usize> = (0..dots.len()).filter(|k| thick(*k) <= DOT).collect();
            order.sort_by(|a, b| {
                let (a, b) = (place(*a), place(*b));
                ((a.1 * 2.0).round() as i64)
                    .cmp(&((b.1 * 2.0).round() as i64))
                    .then(a.0.total_cmp(&b.0))
            });
            let mut run: Vec<usize> = Vec::new();
            let mut flush = |dev: &mut Self, run: &mut Vec<usize>| {
                if run.len() >= 8 {
                    let across = run.iter().map(|k| place(*k).1).sum::<f64>() / run.len() as f64;
                    let (first, last) = (place(run[0]), place(run[run.len() - 1]));
                    dev.push(
                        horizontal,
                        across,
                        first.0 - first.2 / 2.0,
                        last.0 + last.2 / 2.0,
                    );
                    run.iter().for_each(|k| in_line[*k] = true);
                }
                run.clear();
            };
            for k in order {
                let dot = place(k);
                let joins = run.last().is_some_and(|last| {
                    let before = place(*last);
                    let step = dot.0 - before.0;
                    let long = before.2.max(dot.2);
                    (before.1 - dot.1).abs() < 0.8
                        && step > 0.1
                        && step <= long + (3.0 * thick(*last)).max(long).max(1.0)
                });
                if !joins {
                    flush(self, &mut run);
                }
                run.push(k);
            }
            flush(self, &mut run);
        }
        // A dash alone is a short line.
        for (k, (x, y, w, h)) in dots.into_iter().enumerate() {
            if !in_line[k] {
                self.line_or_nothing(Rect::from_center_size((x, y), (w, h)));
            }
        }
    }

    /// A filled rectangle thin enough to be a line; whether it was one.
    fn line_or_nothing(&mut self, r: Rect) -> bool {
        let (w, h) = (r.width(), r.height());
        if h <= THIN && w > h * 3.0 {
            self.push(true, (r.y0 + r.y1) / 2.0, r.x0, r.x1);
        } else if w <= THIN && h > w * 3.0 {
            self.push(false, (r.x0 + r.x1) / 2.0, r.y0, r.y1);
        } else {
            return false;
        }
        true
    }

    fn dot(&mut self, r: Rect) {
        if self.dots.len() < MAX_DOTS {
            let c = r.center();
            self.dots.push((c.x, c.y, r.width(), r.height()));
        }
    }

    fn filled_rect(&mut self, r: Rect) {
        let (w, h) = (r.width(), r.height());
        if w.min(h) <= DOT && w.max(h) <= DASH {
            self.dot(r);
        } else if self.line_or_nothing(r) {
            // A thin one: a rule by itself.
        } else if w > THIN && h > THIN {
            self.push(true, r.y0, r.x0, r.x1);
            self.push(true, r.y1, r.x0, r.x1);
            self.push(false, r.x0, r.y0, r.y1);
            self.push(false, r.x1, r.y0, r.y1);
        }
    }
}

/// Whether a paint leaves no visible mark on white paper.
fn is_white(paint: &Paint<'_>) -> bool {
    match paint {
        Paint::Color(c) => {
            let [r, g, b, a] = c.to_rgba().components();
            a < 0.05 || (r > 0.94 && g > 0.94 && b > 0.94)
        }
        Paint::Pattern(_) => false,
    }
}

impl<'a> Device<'a> for RuleDevice {
    fn set_soft_mask(&mut self, mask: Option<SoftMask<'a>>) {
        self.mask = mask.is_some();
    }
    fn set_blend_mode(&mut self, _: BlendMode) {}
    fn draw_path(
        &mut self,
        path: &BezPath,
        transform: Affine,
        paint: &Paint<'a>,
        mode: &PathDrawMode,
    ) {
        use hayro::vello_cpu::kurbo::{PathEl, Shape};
        let through = self.mask || self.groups.contains(&true);
        if through && self.masked.len() < crate::MAX_PICTURES {
            let r = transform.transform_rect_bbox(path.bounding_box());
            self.masked
                .push([r.x0 as f32, r.y0 as f32, r.x1 as f32, r.y1 as f32]);
        }
        if self.overflow || is_white(paint) {
            return;
        }
        let stroke = matches!(mode, PathDrawMode::Stroke(_));
        // One subpath at a time: its points, and whether it is all straight.
        let mut points: Vec<hayro::vello_cpu::kurbo::Point> = Vec::new();
        let mut straight = true;
        let finish = |dev: &mut Self,
                      points: &mut Vec<hayro::vello_cpu::kurbo::Point>,
                      straight: bool,
                      closed: bool| {
            if stroke {
                for pair in points.windows(2) {
                    dev.segment(pair[0], pair[1]);
                }
                if closed && points.len() > 2 {
                    dev.segment(points[points.len() - 1], points[0]);
                }
            } else if !straight || points.len() > 5 {
                // A small round or many-sided fill: perhaps one dot of a line.
                if let Some(first) = points.first() {
                    let bounds = points
                        .iter()
                        .fold(Rect::from_points(*first, *first), |r, p| r.union_pt(*p));
                    if bounds.width() <= DOT && bounds.height() <= DOT {
                        dev.dot(bounds);
                    }
                }
            } else if straight {
                // A filled rectangle: four corners on two xs and two ys.
                let mut corners = points.clone();
                if corners.len() == 5 && corners[0].distance(corners[4]) < SLANT {
                    corners.pop();
                }
                if corners.len() == 4 {
                    let xs = |i: usize| corners[i].x;
                    let ys = |i: usize| corners[i].y;
                    let along = (0..4).all(|i| {
                        let j = (i + 1) % 4;
                        (xs(i) - xs(j)).abs() < SLANT || (ys(i) - ys(j)).abs() < SLANT
                    });
                    if along {
                        let rect = corners
                            .iter()
                            .fold(Rect::from_points(corners[0], corners[0]), |r, p| {
                                r.union_pt(*p)
                            });
                        dev.filled_rect(rect);
                    }
                }
            }
            points.clear();
        };
        for element in path.elements() {
            match *element {
                PathEl::MoveTo(p) => {
                    finish(self, &mut points, straight, false);
                    straight = true;
                    points.push(transform * p);
                }
                PathEl::LineTo(p) => points.push(transform * p),
                PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => {
                    // A curve is not a line; the lines on either side still are.
                    straight = false;
                    if stroke {
                        finish(self, &mut points, false, false);
                    }
                    points.push(transform * p);
                }
                PathEl::ClosePath => {
                    finish(self, &mut points, straight, true);
                    straight = true;
                }
            }
        }
        finish(self, &mut points, straight, false);
    }
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, mask: Option<SoftMask<'a>>, _: BlendMode) {
        self.groups.push(mask.is_some());
    }
    fn draw_glyph(
        &mut self,
        _: &Glyph<'a>,
        transform: Affine,
        glyph_transform: Affine,
        _: &Paint<'a>,
        mode: &GlyphDrawMode,
    ) {
        // A scan's own text layer is drawn so that nobody sees it.
        if !matches!(mode, GlyphDrawMode::Invisible) && self.letters.len() < crate::MAX_LETTERS {
            let c = (transform * glyph_transform).as_coeffs();
            self.letters.push((c[4] as f32, c[5] as f32));
        }
    }
    fn draw_image(&mut self, image: Image<'a, '_>, transform: Affine) {
        // The picture arrives in its own pixels, not as the square of one
        // point it is in the file. Measured as that square, every picture
        // was under half a point wide and none was ever reported (found
        // with the scanned forms, 2026-12-31).
        let (w, h) = (f64::from(image.width()), f64::from(image.height()));
        let r = transform.transform_rect_bbox(Rect::new(0.0, 0.0, w, h));
        if self.pictures.len() < crate::MAX_PICTURES && r.width() > 2.0 && r.height() > 2.0 {
            let r = [r.x0 as f32, r.y0 as f32, r.x1 as f32, r.y1 as f32];
            // Text some scanning programs put under their picture is hidden
            // by it.
            self.letters
                .retain(|(x, y)| *x < r[0] || *x > r[2] || *y < r[1] || *y > r[3]);
            self.pictures.push(r);
        }
    }
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {
        self.groups.pop();
    }
}

/// Of the marked-content sequences around a glyph, the outermost and the
/// innermost are kept, this many of each.
const MAX_OPEN: usize = 16;

/// Every sequence around a glyph, or both ends of a longer list: the outermost
/// `/ActualText` is what is read, and the innermost identifier is the glyph's
/// tag. No program nests them anywhere near this deep; a page of a hundred
/// thousand, one inside the other, wrote the whole list down for each letter
/// and used up all the memory there was (2026-12-31).
fn ends_of(open: &[u32]) -> Vec<u32> {
    if open.len() <= 2 * MAX_OPEN {
        return open.to_vec();
    }
    [&open[..MAX_OPEN], &open[open.len() - MAX_OPEN..]].concat()
}

/// The box round what a glyph paints, `[x0, top, x1, bottom]` in page space.
fn painted<'a>(
    own: &mut OwnLetters,
    glyph: &Glyph<'a>,
    transform: Affine,
    glyph_transform: Affine,
    paint: &Paint<'a>,
) -> Option<[f32; 4]> {
    use hayro::vello_cpu::kurbo::Shape;
    let (min, max) = match glyph {
        Glyph::Outline(g) => {
            let mut outline = g.outline();
            if outline.elements().is_empty() {
                return None;
            }
            outline.apply_affine(transform * glyph_transform);
            let r = outline.bounding_box();
            ((r.x0, r.y0), (r.x1, r.y1))
        }
        Glyph::Type3(g) => {
            let b = own.bounds(g, transform * glyph_transform, paint)?;
            ((b.x0, b.y0), (b.x1, b.y1))
        }
    };
    let ink = [min.0 as f32, min.1 as f32, max.0 as f32, max.1 as f32];
    ink.iter().all(|v| v.is_finite()).then_some(ink)
}

/// Collects glyph text and positions; advances come from the glyph's own font.
#[derive(Default)]
struct GlyphDevice {
    glyphs: Vec<PositionedGlyph>,
    /// The box round what each of them paints, where it is asked for
    /// (`RenderDoc::inked_glyphs`): it costs drawing every letter.
    inks: Option<Vec<Option<[f32; 4]>>>,
    /// The marked-content sequences begun so far, the ones open now, and how
    /// many more are open inside those (`MAX_NESTED`).
    marked: MarkedGlyphs,
    /// Text objects begun so far.
    text_objects: u32,
    open: Vec<u32>,
    deeper: usize,
    /// A font's id, by the address of its bytes; valid only while `held`
    /// keeps those bytes alive (see `draw_glyph`).
    font_ids: HashMap<usize, u32>,
    /// Every font met on the page, held until the page is read: were one
    /// dropped, another could be loaded at its address, and would be taken
    /// for it — its id, and with it the first one's cached advances, cmap and
    /// shaping. Which address is reused depends on the allocator, so a
    /// build's text could lose a space that another build kept.
    held: Vec<hayro_interpret::font::FontData>,
    advance_cache: HashMap<(u32, u32), f32>,
    /// gid → code point from the embedded font's cmap (fallback when ToUnicode is missing or U+0000)
    reverse_cmaps: HashMap<u32, HashMap<u32, char>>,
    /// gid → text learned by shaping Arabic letters in every joining context with the font's own GSUB
    shaped_maps: HashMap<u32, HashMap<u32, String>>,
    /// font id → its bytes, kept for the shape-recovery pass
    font_data: HashMap<u32, Vec<u8>>,
    own_letters: OwnLetters,
    /// Fonts where a dot had to be RECOVERED from an unidentified glyph, which is
    /// what marks a face that builds dotted letters from a skeleton plus dots.
    /// A font whose marks came from its own ToUnicode or cmap is not one of these.
    skeleton_fonts: std::collections::HashSet<u32>,
    /// The glyph last filled, and where: text drawn to be filled and stroked
    /// (render mode 2, how many producers make type bold) reaches the device
    /// twice, and is one glyph to a reader.
    last_fill: Option<((usize, u32), [f64; 6])>,
}

impl GlyphDevice {
    /// Learn gid → text by shaping each Arabic-script letter isolated, initial, medial and final
    /// (joined through tatweel) plus the lam-alef pairs, using the embedded font's GSUB. Real
    /// Google Docs exports keep GSUB in their subsets; Chrome print and Word drop it.
    fn shaped_text(&mut self, data: &[u8], font: u32, gid: u32) -> Option<String> {
        let map = self.shaped_maps.entry(font).or_insert_with(|| {
            let mut map: HashMap<u32, String> = HashMap::new();
            let Ok(shaper) = warraq_text::Shaper::new(data) else {
                return map;
            };
            let letters: Vec<char> = (0x0620u32..=0x06FF)
                .filter_map(char::from_u32)
                .filter(|c| c.is_alphabetic())
                .collect();
            let mut probes: Vec<String> = vec![];
            for l in &letters {
                probes.push(l.to_string());
                probes.push(format!("\u{0640}{l}"));
                probes.push(format!("{l}\u{0640}"));
                probes.push(format!("\u{0640}{l}\u{0640}"));
            }
            for pair in [
                "لا",
                "لأ",
                "لإ",
                "لآ",
                "\u{0640}لا",
                "\u{0640}لأ",
                "\u{0640}لإ",
                "\u{0640}لآ",
            ] {
                probes.push(pair.to_string());
            }
            for probe in probes {
                for g in shaper.shape_run(&probe, warraq_text::Direction::Rtl) {
                    let text: String = g.text.chars().filter(|c| *c != '\u{0640}').collect();
                    if g.gid != 0 && !text.is_empty() {
                        map.entry(g.gid as u32).or_insert(text);
                    }
                }
            }
            map
        });
        map.get(&gid).cloned()
    }

    fn cmap_char(&mut self, data: &[u8], font: u32, gid: u32) -> Option<char> {
        let rev = self.reverse_cmaps.entry(font).or_insert_with(|| {
            let mut rev: HashMap<u32, char> = HashMap::new();
            if let Ok(f) = skrifa::FontRef::new(data) {
                for (cp, g) in f.charmap().mappings() {
                    if let Some(ch) = char::from_u32(cp) {
                        // prefer real letters over private-use and presentation forms
                        let pua = |c: char| ('\u{E000}'..='\u{F8FF}').contains(&c);
                        let better = |old: char, new: char| -> bool {
                            (pua(old) && !pua(new))
                                || (warraq_text::normalize::is_presentation_form(old)
                                    && !warraq_text::normalize::is_presentation_form(new)
                                    && !pua(new))
                        };
                        match rev.get(&g.to_u32()) {
                            Some(old) if !better(*old, ch) => {}
                            _ => {
                                rev.insert(g.to_u32(), ch);
                            }
                        }
                    }
                }
            }
            rev
        });
        rev.get(&gid).copied()
    }

    fn advance(&mut self, data: &[u8], font: u32, gid: u32) -> f32 {
        if let Some(a) = self.advance_cache.get(&(font, gid)) {
            return *a;
        }
        let adv = skrifa::FontRef::new(data)
            .ok()
            .map(|f| {
                let upem = f.head().map(|h| h.units_per_em() as f32).unwrap_or(1000.0);
                f.glyph_metrics(Size::unscaled(), LocationRef::default())
                    .advance_width(GlyphId::new(gid))
                    .unwrap_or(0.0)
                    / upem
            })
            .unwrap_or(0.0);
        self.advance_cache.insert((font, gid), adv);
        adv
    }
}

impl GlyphDevice {
    fn finish(mut self) -> crate::InkedGlyphs {
        shape_recover(&mut self.glyphs, &self.font_data, &self.skeleton_fonts);
        (self.glyphs, self.marked, self.inks.unwrap_or_default())
    }
}

impl<'a> Device<'a> for GlyphDevice {
    fn set_soft_mask(&mut self, _: Option<SoftMask<'a>>) {}
    fn set_blend_mode(&mut self, _: BlendMode) {}
    fn draw_path(&mut self, _: &BezPath, _: Affine, _: &Paint<'a>, _: &PathDrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
    fn draw_glyph(
        &mut self,
        glyph: &Glyph<'a>,
        transform: Affine,
        glyph_transform: Affine,
        paint: &Paint<'a>,
        mode: &GlyphDrawMode,
    ) {
        let t = transform * glyph_transform;
        let c = t.as_coeffs();
        let key = match glyph {
            Glyph::Outline(g) => (
                g.font_data()
                    .map(|fd| (*fd.data).as_ref().as_ptr() as usize)
                    .unwrap_or(0),
                g.glyph_id().to_u32(),
            ),
            Glyph::Type3(_) => (usize::MAX, 0),
        };
        let filled = self.last_fill.take();
        match mode {
            GlyphDrawMode::Stroke(_) if filled == Some((key, c)) => return,
            GlyphDrawMode::Fill => self.last_fill = Some((key, c)),
            _ => {}
        }
        // glyph outlines are in 1/1000 text space, so the transform scale is size/1000
        let size = ((c[0] * c[0] + c[1] * c[1]).sqrt() * 1000.0) as f32;
        // ToUnicode text; U+0000 (Skia writes it for glyphs without a cmap entry) means unknown
        let mut text = glyph
            .as_unicode()
            .map(|s| match s {
                BfString::Char(ch) => ch.to_string(),
                BfString::String(st) => st,
            })
            .filter(|t| !t.is_empty() && !t.chars().all(|c| c == '\0'));
        let mut center: Option<(f32, f32)> = None;
        let (font, gid, adv) = match glyph {
            Glyph::Outline(g) => {
                let gid = g.glyph_id().to_u32();
                match g.font_data() {
                    Some(fd) => {
                        let bytes: &[u8] = (*fd.data).as_ref();
                        let key = bytes.as_ptr() as usize;
                        let font = match self.font_ids.get(&key) {
                            Some(font) => *font,
                            None => {
                                let font = self.font_ids.len() as u32;
                                self.font_ids.insert(key, font);
                                self.held.push(fd.data.clone());
                                font
                            }
                        };
                        if text.is_none() {
                            text = self.cmap_char(bytes, font, gid).map(|c| c.to_string());
                        }
                        if text.is_none() {
                            text = self.shaped_text(bytes, font, gid);
                        }
                        if text.is_none() {
                            // leave it unknown here; `shape_recover` decides after the whole
                            // page is known, because whether shape matching is safe depends on
                            // whether this font draws dots as separate glyphs
                            self.font_data.entry(font).or_insert_with(|| bytes.to_vec());
                        }
                        let adv = self.advance(bytes, font, gid);
                        if text.is_none() && adv == 0.0 {
                            if let Some((m, (cx, cy))) = dot_mark_from_outline(bytes, gid) {
                                text = Some(m.to_string());
                                self.skeleton_fonts.insert(font);
                                // glyph units are 1/1000 em in text space: map the center through the glyph transform
                                let p = t * hayro::vello_cpu::kurbo::Point::new(
                                    cx as f64 * 1000.0,
                                    cy as f64 * 1000.0,
                                );
                                center = Some((p.x as f32, p.y as f32));
                            }
                        }
                        (font, gid, adv * size)
                    }
                    // A Type1 font hands out no program to measure, but its
                    // `/Widths` still say how far the pen moves (1/1000 em).
                    None => {
                        let adv = g
                            .advance_width()
                            .filter(|w| w.is_finite() && *w > 0.0 && *w < 10_000.0)
                            .map(|w| w / 1000.0 * size)
                            .unwrap_or(0.0);
                        (u32::MAX, gid, adv)
                    }
                }
            }
            Glyph::Type3(g) => {
                // Measured along the line it is drawn on: on a page turned by a
                // quarter, the page's x ran across the line, and a letter was
                // taken to be as wide as it is tall.
                let turn = if c[1] == 0.0 && c[0] > 0.0 {
                    Affine::IDENTITY
                } else {
                    Affine::rotate(-c[1].atan2(c[0]))
                };
                let b = self.own_letters.bounds(g, turn * t, paint);
                // The pen moves as far as the font's `/Widths` say. What a
                // glyph paints is narrower or wider than that ("1"), and a
                // space paints nothing. Guessed from the ink, the box of a thin
                // letter ended inside it, and a redacted word left its ا.
                let said = g
                    .advance_width()
                    .filter(|w| *w < 10_000.0)
                    .map(|w| w / 1000.0 * size);
                if let Some(b) = b.filter(|_| size > 0.0) {
                    let (w, h) = (b.width() as f32 / size, b.height() as f32 / size);
                    if text.is_none() {
                        if let Some(m) = dot_mark_from_bounds(w, h) {
                            text = Some(m.to_string());
                            self.skeleton_fonts.insert(u32::MAX);
                            let middle = turn.inverse()
                                * hayro::vello_cpu::kurbo::Point::new(
                                    (b.x0 + b.x1) / 2.0,
                                    (b.y0 + b.y1) / 2.0,
                                );
                            center = Some((middle.x as f32, middle.y as f32));
                        }
                    }
                    let is_dot = text
                        .as_ref()
                        .map(|t| {
                            t.chars().all(warraq_text::normalize::is_mark_or_control)
                                || matches!(
                                    t.as_str(),
                                    "\u{0307}"
                                        | "\u{0308}"
                                        | "\u{20DB}"
                                        | "\u{0323}"
                                        | "\u{0324}"
                                        | "\u{20E8}"
                                )
                        })
                        .unwrap_or(false);
                    // A font that gives no width: about what it paints.
                    let adv = if is_dot {
                        0.0
                    } else {
                        said.unwrap_or(b.width() as f32 * 1.12)
                    };
                    (u32::MAX, 0, adv)
                } else {
                    (u32::MAX, 0, said.unwrap_or(0.0))
                }
            }
        };
        // baseline direction of this run; device y grows downwards, so negate
        let angle = -(c[1] as f32).atan2(c[0] as f32);
        if let Some(inks) = self.inks.as_mut() {
            inks.push(match mode {
                // A scan's own text layer is drawn so that nobody sees it.
                GlyphDrawMode::Invisible => None,
                _ => painted(
                    &mut self.own_letters,
                    glyph,
                    transform,
                    glyph_transform,
                    paint,
                ),
            });
        }
        self.marked.inside.push(ends_of(&self.open));
        self.marked
            .drawn_by
            .push((self.marked.shows.len() as u32).saturating_sub(1));
        self.marked.pens.push((c[4] as f32, c[5] as f32));
        self.marked.unseen.push(match (mode, paint) {
            (GlyphDrawMode::Invisible, _) => true,
            (_, Paint::Color(color)) => color.to_rgba().components()[3] <= 0.0,
            _ => false,
        });
        self.glyphs.push(PositionedGlyph {
            x: center.map(|p| p.0).unwrap_or(c[4] as f32),
            y: center.map(|p| p.1).unwrap_or(c[5] as f32),
            angle,
            size,
            advance: adv,
            text,
            gid,
            font,
            typed: false,
            told: None,
        });
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: Affine) {}
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {}
    fn begin_marked_content(&mut self, tag: &[u8], _mcid: Option<i32>) {
        if self.open.len() < MAX_NESTED {
            self.open.push(self.marked.tags.len() as u32);
        } else {
            self.deeper += 1;
        }
        self.marked.tags.push(tag.to_vec());
    }
    fn end_marked_content(&mut self) {
        match self.deeper.checked_sub(1) {
            Some(left) => self.deeper = left,
            None => {
                self.open.pop();
            }
        }
    }
    fn begin_text_object(&mut self) {
        self.text_objects = self.text_objects.saturating_add(1);
    }
    fn begin_show_text(&mut self, pen: Affine) {
        let [.., x, y] = pen.as_coeffs();
        self.marked.shows.push((x as f32, y as f32));
        self.marked.objects.push(self.text_objects);
    }
}

/// Recover characters for glyphs that nothing else identified.
///
/// Runs once the whole page is collected, because whether shape matching is safe
/// depends on the font. A face that builds dotted letters from a skeleton plus
/// separate dot glyphs (Noto Naskh among them) presents bare skeletons that
/// genuinely resemble several undotted letters, and guessing would put a wrong
/// letter in the user's text. Such a face is recognised by two things together:
/// dots had to be recovered from unidentified glyphs, AND most of its letters are
/// unidentified as well. A normal font whose tashkeel merely lacked a mapping
/// satisfies only the first, and is still worth matching.
fn shape_recover(
    glyphs: &mut [PositionedGlyph],
    font_data: &HashMap<u32, Vec<u8>>,
    recovered_dot_fonts: &std::collections::HashSet<u32>,
) {
    let mut bases: HashMap<u32, (usize, usize)> = HashMap::new(); // font -> (unidentified, total)
    for g in glyphs.iter().filter(|g| g.advance > 0.0) {
        let e = bases.entry(g.font).or_insert((0, 0));
        e.1 += 1;
        if g.text.is_none() {
            e.0 += 1;
        }
    }
    let skeleton = |font: u32| -> bool {
        recovered_dot_fonts.contains(&font)
            && bases
                .get(&font)
                .map(|(unknown, total)| *total > 0 && *unknown * 2 > *total)
                .unwrap_or(false)
    };
    let mut cache: HashMap<(u32, u32), Option<String>> = HashMap::new();
    for g in glyphs.iter_mut() {
        if g.text.is_some() || skeleton(g.font) {
            continue;
        }
        let Some(data) = font_data.get(&g.font) else {
            continue;
        };
        let (font, gid) = (g.font, g.gid);
        g.text = cache
            .entry((font, gid))
            .or_insert_with(|| {
                outline_descriptor(data, gid)
                    .and_then(|d| best_match(&d, MAX_DISTANCE))
                    .map(|(ch, _, _)| ch.to_string())
            })
            .clone();
    }
}

impl HayroDoc {
    /// Page `index` drawn on `dev`, which keeps its letters.
    fn read(&self, index: usize, mut dev: GlyphDevice) -> Result<GlyphDevice, RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        let (w, h) = page.render_dimensions();
        let cache = InterpreterCache::new();
        let mut ctx = Context::new(
            page.initial_transform(true).to_kurbo(),
            Rect::new(0.0, 0.0, w as f64, h as f64),
            &cache,
            page.xref(),
            InterpreterSettings {
                render_annotations: false,
                ..InterpreterSettings::default()
            },
        );
        // The page's content first, then its annotations, with where one
        // ends and the other begins kept: Edit reads the page's own text
        // only. A form filled in another editor draws its values in its
        // fields' appearances, and those were read as page text, merged
        // with the labels beside them into one paragraph (the owner's HR
        // form, 2026-12-21).
        interpret_page(page, &mut ctx, &mut dev);
        dev.marked.page_glyphs = dev.glyphs.len();
        dev.marked.page_shows = dev.marked.shows.len();
        interpret_annotations(page, &mut ctx, &mut dev);
        Ok(dev)
    }
}

impl RenderDoc for HayroDoc {
    fn page_count(&self) -> usize {
        self.pdf.pages().len()
    }

    fn page_size(&self, index: usize) -> Result<(f32, f32), RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        Ok(page.render_dimensions())
    }

    fn content(&self, index: usize) -> Option<&[u8]> {
        self.pdf.pages().get(index)?.page_stream()
    }

    fn render(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        // Sized and refused before hayro allocates anything (`MAX_PIXELS`).
        let (width, height) = page.render_dimensions();
        crate::bitmap_size(width, height, scale)?;
        let cache = RenderCache::new();
        let settings = RenderSettings {
            x_scale: scale,
            y_scale: scale,
            bg_color: hayro::vello_cpu::color::palette::css::WHITE,
            ..Default::default()
        };
        let pix = render(page, &cache, &InterpreterSettings::default(), &settings);
        let (w, h) = (pix.width() as u32, pix.height() as u32);
        let mut rgba = Vec::with_capacity(w as usize * h as usize * 4);
        for p in pix.data() {
            rgba.extend_from_slice(&[p.r, p.g, p.b, 255]);
        }
        Ok(Bitmap {
            width: w,
            height: h,
            rgba,
        })
    }

    fn look(&self, index: usize, scale: f32) -> Result<Bitmap, RenderError> {
        self.render(index, scale)
    }

    fn glyphs(&self, index: usize) -> Result<Vec<PositionedGlyph>, RenderError> {
        Ok(self.marked_glyphs(index)?.0)
    }

    fn marked_glyphs(
        &self,
        index: usize,
    ) -> Result<(Vec<PositionedGlyph>, MarkedGlyphs), RenderError> {
        let dev = self.read(index, GlyphDevice::default())?;
        let (glyphs, marked, _) = dev.finish();
        Ok((glyphs, marked))
    }

    fn inked_glyphs(&self, index: usize) -> Result<crate::InkedGlyphs, RenderError> {
        let dev = GlyphDevice {
            inks: Some(Vec::new()),
            ..GlyphDevice::default()
        };
        Ok(self.read(index, dev)?.finish())
    }

    fn looks(&self, index: usize) -> Result<crate::Looks, RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        let (w, h) = page.render_dimensions();
        let cache = InterpreterCache::new();
        let mut ctx = Context::new(
            page.initial_transform(true).to_kurbo(),
            Rect::new(0.0, 0.0, w as f64, h as f64),
            &cache,
            page.xref(),
            InterpreterSettings {
                render_annotations: false,
                ..InterpreterSettings::default()
            },
        );
        let mut dev = crate::looks::LookDevice::default();
        interpret_page(page, &mut ctx, &mut dev);
        interpret_annotations(page, &mut ctx, &mut dev);
        Ok(dev.finish())
    }

    fn work(&self, index: usize) -> Result<crate::Work, RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        let (w, h) = page.render_dimensions();
        let all = Rect::new(0.0, 0.0, w as f64, h as f64);
        let cache = InterpreterCache::new();
        // As `render` has it drawn.
        let mut ctx = Context::new(
            page.initial_transform(true).to_kurbo(),
            all,
            &cache,
            page.xref(),
            InterpreterSettings::default(),
        );
        let mut dev = crate::work::WorkDevice::new(all);
        interpret_page(page, &mut ctx, &mut dev);
        interpret_annotations(page, &mut ctx, &mut dev);
        Ok(dev.work)
    }

    fn drawing(&self, index: usize) -> Result<crate::Drawing, RenderError> {
        let page = self
            .pdf
            .pages()
            .get(index)
            .ok_or(RenderError::Page(index))?;
        let (w, h) = page.render_dimensions();
        let cache = InterpreterCache::new();
        // The page's own drawing: a form field's box is the field, not a place for one.
        let settings = InterpreterSettings {
            render_annotations: false,
            ..InterpreterSettings::default()
        };
        let mut ctx = Context::new(
            page.initial_transform(true).to_kurbo(),
            Rect::new(0.0, 0.0, w as f64, h as f64),
            &cache,
            page.xref(),
            settings,
        );
        let mut dev = RuleDevice::default();
        interpret_page(page, &mut ctx, &mut dev);
        dev.dotted_lines();
        Ok(crate::Drawing {
            rules: if dev.overflow { Vec::new() } else { dev.rules },
            pictures: dev.pictures,
            masked: dev.masked,
            letters: dev.letters,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/generated/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn renders_and_extracts_glyphs_with_advances() {
        let d = HayroDoc::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        assert_eq!(d.page_count(), 1);
        let (w, h) = d.page_size(0).unwrap();
        assert!((w - 595.28).abs() < 0.5 && (h - 841.89).abs() < 0.5);
        let bmp = d.render(0, 0.5).unwrap();
        assert_eq!((bmp.width, bmp.height), (297, 420));
        assert!(
            bmp.rgba.iter().step_by(4).any(|r| *r < 128),
            "some dark pixels expected"
        );
        let g = d.glyphs(0).unwrap();
        assert!(g.len() > 300);
        assert!(g.iter().all(|g| g.text.is_some()));
        assert!(
            g.iter().filter(|g| g.advance > 0.0).count() > 250,
            "advances from the embedded font"
        );
        assert!(
            (g[0].size - 15.0).abs() < 0.1,
            "font size recovered: {}",
            g[0].size
        );
    }

    #[test]
    fn a_tables_borders_come_back_as_rules() {
        // Chrome's form layout: a table of six rows, two columns, bordered.
        let d = HayroDoc::open(corpus("chrome-notosansarabic-form-layout.pdf"), None).unwrap();
        let rules = d.drawing(0).unwrap().rules;
        let (w, h) = d.page_size(0).unwrap();
        assert!(rules.iter().all(|r| r.from <= r.to && r.at >= -1.0));
        assert!(rules
            .iter()
            .all(|r| r.at <= if r.horizontal { h } else { w } + 1.0));
        // Seven horizontal lines across the table (top, five between, bottom).
        let mut rows: Vec<i32> = rules
            .iter()
            .filter(|r| r.horizontal && r.to - r.from > 100.0)
            .map(|r| r.at.round() as i32)
            .collect();
        rows.sort();
        rows.dedup_by(|a, b| (*a - *b).abs() <= 1);
        assert_eq!(rows.len(), 7, "{rows:?}");
        let columns = rules
            .iter()
            .filter(|r| !r.horizontal && r.to - r.from > 15.0)
            .count();
        assert!(columns >= 3, "left, middle and right borders: {columns}");
    }

    /// Draws page after page while another is being drawn, which is how a page
    /// that crashed is left in WebAssembly: nothing there unwinds.
    struct Meanwhile<'d> {
        doc: &'d HayroDoc,
        dark: Vec<bool>,
    }

    impl<'a> Device<'a> for Meanwhile<'_> {
        fn set_soft_mask(&mut self, _: Option<SoftMask<'a>>) {}
        fn set_blend_mode(&mut self, _: BlendMode) {}
        fn draw_path(&mut self, _: &BezPath, _: Affine, _: &Paint<'a>, _: &PathDrawMode) {
            for page in [0, 1, 1, 1] {
                let shown = self.doc.render(page, 1.0).unwrap();
                self.dark
                    .push(shown.rgba.iter().step_by(4).any(|r| *r < 128));
            }
        }
        fn push_clip_path(&mut self, _: &ClipPath) {}
        fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode) {}
        fn draw_glyph(
            &mut self,
            _: &Glyph<'a>,
            _: Affine,
            _: Affine,
            _: &Paint<'a>,
            _: &GlyphDrawMode,
        ) {
        }
        fn draw_image(&mut self, _: hayro_interpret::Image<'a, '_>, _: Affine) {}
        fn pop_clip_path(&mut self) {}
        fn pop_transparency_group(&mut self) {}
    }

    /// After one crash every page with a form of the same number came out
    /// without it, and after ten thousand pieces of content every page blank,
    /// whatever the file, until the app was started again (bug L99,
    /// 2027-01-01).
    #[test]
    fn a_page_that_never_finished_takes_nothing_from_the_next() {
        // Two pages that draw one square through a form, the second often.
        let often = "/F Do ".repeat(4_000);
        let bodies = [
            "<</Type/Catalog/Pages 2 0 R>>".to_string(),
            "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 20 20]\
             /Resources<</XObject<</F 5 0 R>>>>>>"
                .into(),
            "<</Type/Page/Parent 2 0 R/Contents 6 0 R>>".into(),
            "<</Type/Page/Parent 2 0 R/Contents 7 0 R>>".into(),
            "<</Type/XObject/Subtype/Form/BBox[0 0 20 20]/Length 12>>\n\
             stream\n5 5 9 9 re f\nendstream"
                .into(),
            "<</Length 5>>\nstream\n/F Do\nendstream".into(),
            format!("<</Length {}>>\nstream\n{often}\nendstream", often.len()),
        ];
        let mut file = String::from("%PDF-1.7\n");
        for (i, body) in bodies.iter().enumerate() {
            file += &format!("{} 0 obj\n{body}\nendobj\n", i + 1);
        }
        file += "trailer\n<</Root 1 0 R/Size 8>>\n%%EOF";
        let doc = HayroDoc::open(file.into_bytes(), None).unwrap();
        let page = &doc.pdf.pages()[0];
        let cache = InterpreterCache::new();
        let mut ctx = Context::new(
            Affine::IDENTITY,
            Rect::new(0.0, 0.0, 20.0, 20.0),
            &cache,
            page.xref(),
            InterpreterSettings::default(),
        );
        let mut dev = Meanwhile {
            doc: &doc,
            dark: vec![],
        };
        interpret_page(page, &mut ctx, &mut dev);
        assert_eq!(dev.dark, [true; 4]);
    }

    /// A scan is one picture over the whole page, and says so; the interpreter
    /// hands a picture over in its own pixels, and reading that as a square of
    /// one point left every page without pictures (2026-12-31).
    #[test]
    fn a_scanned_page_says_where_its_picture_lies() {
        let read = |path: &str| {
            std::fs::read(format!(
                "{}/../../../tests/{path}",
                env!("CARGO_MANIFEST_DIR")
            ))
            .unwrap()
        };
        let scan = HayroDoc::open(read("fixtures/forms-scanned/ar-lines.pdf"), None).unwrap();
        let (w, h) = scan.page_size(0).unwrap();
        let pictures = scan.drawing(0).unwrap().pictures;
        assert_eq!(pictures.len(), 1, "{pictures:?}");
        for (at, want) in pictures[0].iter().zip([0.0, 0.0, w, h]) {
            assert!((at - want).abs() < 0.5, "{pictures:?}");
        }
        // A picture on part of a page, where it was put.
        let part = HayroDoc::open(read("fixtures/forms-scanned/mixed.pdf"), None).unwrap();
        let pictures = part.drawing(0).unwrap().pictures;
        assert_eq!(pictures.len(), 1, "{pictures:?}");
        for (at, want) in pictures[0].iter().zip([56.0, 440.0, 540.0, 770.0]) {
            assert!((at - want).abs() < 0.5, "{pictures:?}");
        }
    }

    #[test]
    fn a_page_of_text_alone_has_no_rules() {
        let d = HayroDoc::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        assert!(d.drawing(0).unwrap().rules.len() < 10);
    }

    /// A page that draws `content` and nothing else.
    fn page_of(content: &str) -> HayroDoc {
        let objects = [
            "<</Type/Catalog/Pages 2 0 R>>".to_string(),
            "<</Type/Pages/Kids[3 0 R]/Count 1>>".to_string(),
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Resources<<>>/Contents 4 0 R>>"
                .to_string(),
            format!("<</Length {}>>stream\n{content}\nendstream", content.len()),
        ];
        let mut pdf = "%PDF-1.4\n".to_string();
        let mut at = Vec::new();
        for (k, object) in objects.iter().enumerate() {
            at.push(pdf.len());
            pdf += &format!("{} 0 obj\n{object}\nendobj\n", k + 1);
        }
        let xref = pdf.len();
        pdf += "xref\n0 5\n0000000000 65535 f \n";
        for a in at {
            pdf += &format!("{a:010} 00000 n \n");
        }
        pdf += &format!("trailer<</Size 5/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF");
        HayroDoc::open(pdf.into_bytes(), None).unwrap()
    }

    #[test]
    fn dotted_and_dashed_borders_are_rules_both_ways() {
        // As Chrome fills them: each dot and each dash a shape of its own.
        for (long, step) in [(1.0, 2.0), (3.0, 5.0)] {
            let mut content = String::new();
            for k in 0..30 {
                let along = 50.0 + k as f32 * step;
                content += &format!("{along} 200 {long} 1 re f\n");
                content += &format!("50 {along} 1 {long} re f\n");
            }
            let rules = page_of(&content).drawing(0).unwrap().rules;
            let end = 50.0 + 29.0 * step + long;
            let found = |horizontal: bool| -> Vec<(f32, f32)> {
                rules
                    .iter()
                    .filter(|r| r.horizontal == horizontal && r.to - r.from > 20.0)
                    .map(|r| (r.from, r.to))
                    .collect()
            };
            assert_eq!(found(true), [(50.0, end)], "across, dashes of {long}");
            // Down, from the top of a page 300 high.
            assert_eq!(found(false), [(300.0 - end, 250.0)], "down, {long}");
        }
    }
}
