//! What each glyph of a page is set in: its face's name, its size, its weight
//! and its colour. Asked for by the exports, where a bold or a red word in the
//! middle of a plain paragraph has to stay one.
use hayro::vello_cpu::kurbo::{Affine, BezPath, PathEl, Point, Rect};
use hayro_interpret::font::Glyph;
use hayro_interpret::{
    BlendMode, ClipPath, Device, GlyphDrawMode, Image, Paint, PathDrawMode, SoftMask,
};

/// The most glyphs of one page whose looks are kept.
const MAX_LOOKS: usize = 1_000_000;
/// A page with more lines than this is a drawing: none of them is looked at.
const MAX_LINES: usize = 20_000;
/// A page with more small shapes than this is a drawing too, or a chart: none
/// of them is a list's bullet.
const MAX_MARKS: usize = 20_000;
/// A shape no wider and no taller than this may be a list's bullet or a box to
/// tick, of the largest text that has one; and one smaller is a speck.
const MARK: f64 = 24.0;
const SPECK: f64 = 0.8;
/// A filled box no taller than this is a line.
const THIN: f64 = 3.0;
/// The weight a font says it has from which it is bold.
const BOLD: f32 = 600.0;
/// Out of level by less than this still counts as level.
const SLANT: f64 = 0.3;
/// Letters drawn leaning by a share of their height in this range do so on
/// purpose: what rounding leaves is less, and more is no writing.
const LEANING: std::ops::RangeInclusive<f64> = 0.05..=1.0;

/// The line round letters that are nothing else, in their size, is at most so
/// thick where they are to be seen as hollow.
const THIN_OUTLINE: f64 = 0.06;
/// Colours no farther apart than this, in each of red, green and blue, are one.
const SAME_COLOUR: u8 = 16;

/// One glyph as it was drawn, in the space of `PositionedGlyph`.
#[derive(Debug, Clone, PartialEq)]
pub struct GlyphLook {
    pub x: f32,
    /// Its baseline.
    pub y: f32,
    pub advance: f32,
    pub size: f32,
    /// Which of the page's fonts, as an index into `Looks::fonts`.
    pub font: u32,
    /// Filled and stroked: how a program makes bold of a face that has none.
    /// Or of a font that says it is bold where its name cannot: a variable
    /// font is called by its regular weight in all of them.
    pub thickened: bool,
    /// Drawn leaning: how it makes an italic of one.
    pub leaning: bool,
    /// Red, green, blue; `None` for a pattern, and for text that is not seen.
    pub color: Option<[u8; 3]>,
    /// The colour of a line drawn round it in another colour than it is
    /// filled with, or that is all there is of it (the same as `color` then):
    /// outline letters, as LibreOffice and a browser make them.
    pub outline: Option<[u8; 3]>,
}

/// A level line the page draws, thin enough to be one under or through words.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LookLine {
    pub from: f32,
    pub to: f32,
    /// Its middle.
    pub y: f32,
    pub thick: f32,
    /// Red, green, blue; `None` for a pattern.
    pub color: Option<[u8; 3]>,
}

/// The glyphs of a page, and the names of its fonts (`/BaseFont` without a
/// subset's tag; empty for one that has none, as most Type 3 fonts).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Looks {
    pub glyphs: Vec<GlyphLook>,
    pub fonts: Vec<String>,
    /// Which of them are fonts whose letters the page draws itself (Type 3).
    pub drawn: Vec<bool>,
    /// The object of the file each of those is, by number and generation;
    /// `None` for the others. Their names do not tell them apart.
    pub objects: Vec<Option<(u32, u16)>>,
    pub lines: Vec<LookLine>,
    /// Its upright lines, each its x, top and bottom: a level one that ends
    /// at one of them is the side of a box.
    pub uprights: Vec<[f32; 3]>,
    /// The small shapes it draws that are about as wide as tall, each its
    /// left, top, right and bottom: the bullets of a list as a browser draws
    /// them, boxes to tick.
    pub marks: Vec<[f32; 4]>,
}

/// Which glyph, of which font, was drawn where: to know it drawn again.
type Drawn = (u128, u32, [f64; 6]);

#[derive(Default)]
pub(crate) struct LookDevice {
    pub looks: Looks,
    /// The fonts met, by hayro's own key, in the order of `Looks::fonts`.
    keys: std::collections::HashMap<u128, u32>,
    last_fill: Option<Drawn>,
    too_many: bool,
}

impl LookDevice {
    pub fn finish(mut self) -> Looks {
        if self.too_many {
            self.looks.lines.clear();
            self.looks.uprights.clear();
        }
        if self.looks.marks.len() > MAX_MARKS {
            self.looks.marks.clear();
        }
        self.looks
    }

    /// Keeps the box of a shape, when it is a small one about as wide as tall.
    fn mark(&mut self, path: &BezPath, transform: Affine, outline: f64) {
        if self.looks.marks.len() > MAX_MARKS {
            return;
        }
        let mut around: Option<Rect> = None;
        for el in path.elements() {
            // A curve stays within its own points, and a bullet's are at the
            // corners of its box.
            let points = match *el {
                PathEl::MoveTo(p) | PathEl::LineTo(p) => [p; 3],
                PathEl::QuadTo(a, p) => [a, a, p],
                PathEl::CurveTo(a, b, p) => [a, b, p],
                PathEl::ClosePath => continue,
            };
            for p in points.map(|p| transform * p) {
                let r = around.map_or(Rect::from_points(p, p), |r| r.union_pt(p));
                if !(r.width() <= MARK && r.height() <= MARK) {
                    return;
                }
                around = Some(r);
            }
        }
        let Some(r) = around.map(|r| r.inflate(outline / 2.0, outline / 2.0)) else {
            return;
        };
        let (w, h) = (r.width(), r.height());
        if w.min(h) >= SPECK && w.max(h) <= 1.5 * w.min(h) {
            let mark = [r.x0, r.y0, r.x1, r.y1].map(|at| at as f32);
            self.looks.marks.push(mark);
        }
    }

    /// The box of a filled shape's corners, when it is a line.
    fn filled(&mut self, points: &[Point], color: Option<[u8; 3]>) {
        let (Some(first), 4..=5) = (points.first(), points.len()) else {
            return;
        };
        let level =
            |p: &[Point]| (p[0].x - p[1].x).abs() < SLANT || (p[0].y - p[1].y).abs() < SLANT;
        if !points.windows(2).all(level) {
            return;
        }
        let r = points
            .iter()
            .fold(Rect::from_points(*first, *first), |r, p| r.union_pt(*p));
        let c = r.center();
        if r.height() <= THIN && r.width() > r.height() {
            self.line(
                Point::new(r.x0, c.y),
                Point::new(r.x1, c.y),
                r.height(),
                color,
            );
        } else if r.width() <= THIN {
            self.line(
                Point::new(c.x, r.y0),
                Point::new(c.x, r.y1),
                r.width(),
                color,
            );
        }
    }

    /// A line from `p` to `q`, `thick` across.
    fn line(&mut self, p: Point, q: Point, thick: f64, color: Option<[u8; 3]>) {
        let all = [p.x, p.y, q.x, q.y, thick];
        if self.too_many || !all.iter().all(|v| v.is_finite()) {
            return;
        }
        if self.looks.lines.len() + self.looks.uprights.len() >= MAX_LINES {
            self.too_many = true;
        } else if (p.y - q.y).abs() < SLANT && (p.x - q.x).abs() > 1.0 && thick <= THIN {
            self.looks.lines.push(LookLine {
                from: p.x.min(q.x) as f32,
                to: p.x.max(q.x) as f32,
                y: ((p.y + q.y) / 2.0) as f32,
                thick: thick as f32,
                color,
            });
        } else if (p.x - q.x).abs() < SLANT && (p.y - q.y).abs() > 1.0 {
            let x = ((p.x + q.x) / 2.0) as f32;
            self.looks
                .uprights
                .push([x, p.y.min(q.y) as f32, p.y.max(q.y) as f32]);
        }
    }
}

/// Whether two colours are told apart by a reader.
fn apart(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b).any(|(a, b)| a.abs_diff(b) > SAME_COLOUR)
}

fn color_of(paint: &Paint<'_>) -> Option<[u8; 3]> {
    match paint {
        Paint::Color(c) => {
            let [r, g, b, a] = c.to_rgba().components();
            let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            (a > 0.05).then(|| [byte(r), byte(g), byte(b)])
        }
        Paint::Pattern(_) => None,
    }
}

impl<'a> Device<'a> for LookDevice {
    fn set_soft_mask(&mut self, _: Option<SoftMask<'a>>) {}
    fn set_blend_mode(&mut self, _: BlendMode) {}
    fn draw_path(
        &mut self,
        path: &BezPath,
        transform: Affine,
        paint: &Paint<'a>,
        mode: &PathDrawMode,
    ) {
        let color = color_of(paint);
        if self.too_many || (color.is_none() && matches!(paint, Paint::Color(_))) {
            return;
        }
        if let PathDrawMode::Stroke(stroke) = mode {
            let c = transform.as_coeffs();
            let scale = (c[0] * c[3] - c[1] * c[2]).abs().sqrt();
            let thick = f64::from(stroke.line_width) * scale;
            self.mark(path, transform, thick);
            let (mut start, mut last) = (Point::ZERO, Point::ZERO);
            for el in path.elements() {
                match *el {
                    PathEl::MoveTo(p) => (start, last) = (transform * p, transform * p),
                    PathEl::LineTo(p) => {
                        let p = transform * p;
                        self.line(last, p, thick, color);
                        last = p;
                    }
                    PathEl::ClosePath => {
                        self.line(last, start, thick, color);
                        last = start;
                    }
                    PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => last = transform * p,
                }
            }
            return;
        }
        self.mark(path, transform, 0.0);
        // Filled: one box to a subpath, or no line at all.
        let mut points: Vec<Point> = Vec::new();
        for el in path.elements() {
            match *el {
                PathEl::MoveTo(p) => {
                    self.filled(&points, color);
                    points.clear();
                    points.push(transform * p);
                }
                // Past a box's corners it is no box, whatever comes after.
                PathEl::LineTo(p) if points.len() < 7 => points.push(transform * p),
                PathEl::LineTo(_) | PathEl::ClosePath => {}
                PathEl::QuadTo(..) | PathEl::CurveTo(..) => return,
            }
        }
        self.filled(&points, color);
    }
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
        let c = (transform * glyph_transform).as_coeffs();
        // A browser draws the letters of a variable font itself, and those a
        // program made bold: they are set in something as all others are.
        let (key, id, name, advance, bold) = match glyph {
            Glyph::Outline(g) => (
                g.font_cache_key(),
                g.glyph_id(),
                g.postscript_name(),
                g.advance_width(),
                false,
            ),
            Glyph::Type3(g) => (
                g.font_cache_key(),
                g.glyph_id(),
                g.postscript_name(),
                g.advance_width(),
                g.font_weight().is_some_and(|weight| weight >= BOLD),
            ),
        };
        let drawn = (key, id.to_u32(), c);
        let filled = self.last_fill.take();
        match mode {
            GlyphDrawMode::Stroke(_) if filled == Some(drawn) => {
                if let Some(last) = self.looks.glyphs.last_mut() {
                    // Round it in its own colour it is bold; in another it is outlined.
                    match color_of(paint) {
                        Some(line) if last.color.is_none_or(|fill| apart(fill, line)) => {
                            last.outline = Some(line);
                        }
                        _ => last.thickened = true,
                    }
                }
                return;
            }
            GlyphDrawMode::Fill => self.last_fill = Some(drawn),
            _ => {}
        }
        if self.looks.glyphs.len() >= MAX_LOOKS {
            return;
        }
        // Across the baseline and up from it, so neither a slant nor letters
        // drawn narrow change the size.
        let across = (c[0] * c[0] + c[1] * c[1]).sqrt();
        let turned = (c[0] * c[3] - c[1] * c[2]).abs();
        let size = (turned / across * 1000.0) as f32;
        let lean = ((c[0] * c[2] + c[1] * c[3]) / turned).abs();
        let (x, y) = (c[4] as f32, c[5] as f32);
        if !(size.is_finite() && size > 0.0 && x.is_finite() && y.is_finite()) {
            return;
        }
        let looks = &mut self.looks;
        let font = *self.keys.entry(key).or_insert_with(|| {
            looks.fonts.push(name.unwrap_or_default().to_string());
            looks.drawn.push(matches!(glyph, Glyph::Type3(_)));
            looks.objects.push(match glyph {
                Glyph::Type3(g) => g.font_object(),
                Glyph::Outline(_) => None,
            });
            (looks.fonts.len() - 1) as u32
        });
        let advance = advance
            .filter(|w| w.is_finite() && (0.0..10_000.0).contains(w))
            .map_or(0.0, |w| w * across as f32);
        let color = match mode {
            GlyphDrawMode::Invisible => None,
            _ => color_of(paint),
        };
        // A line as thick as a stroke of the letters fills them.
        let hollow = match mode {
            GlyphDrawMode::Stroke(stroke) => {
                let c = transform.as_coeffs();
                let scale = (c[0] * c[3] - c[1] * c[2]).abs().sqrt();
                f64::from(stroke.line_width) * scale <= f64::from(size) * THIN_OUTLINE
            }
            _ => false,
        };
        looks.glyphs.push(GlyphLook {
            x,
            y,
            advance,
            size,
            font,
            thickened: bold,
            leaning: LEANING.contains(&lean),
            color,
            outline: color.filter(|_| hollow),
        });
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: Affine) {}
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}
