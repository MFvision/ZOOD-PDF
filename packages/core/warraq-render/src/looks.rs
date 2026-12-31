//! What each glyph of a page is set in: its face's name, its size, its weight
//! and its colour. Asked for by the exports, where a bold or a red word in the
//! middle of a plain paragraph has to stay one.
use hayro::vello_cpu::kurbo::{Affine, BezPath};
use hayro_interpret::font::Glyph;
use hayro_interpret::{
    BlendMode, ClipPath, Device, GlyphDrawMode, Image, Paint, PathDrawMode, SoftMask,
};

/// The most glyphs of one page whose looks are kept.
const MAX_LOOKS: usize = 1_000_000;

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
    pub thickened: bool,
    /// Red, green, blue; `None` for a pattern, and for text that is not seen.
    pub color: Option<[u8; 3]>,
}

/// The glyphs of a page, and the names of its fonts (`/BaseFont` without a
/// subset's tag; empty for one that has none, as a Type 3 font).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Looks {
    pub glyphs: Vec<GlyphLook>,
    pub fonts: Vec<String>,
}

/// Which glyph, of which font, was drawn where: to know it drawn again.
type Drawn = (u128, u32, [f64; 6]);

#[derive(Default)]
pub(crate) struct LookDevice {
    pub looks: Looks,
    /// The fonts met, by hayro's own key, in the order of `Looks::fonts`.
    keys: std::collections::HashMap<u128, u32>,
    last_fill: Option<Drawn>,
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
        let Glyph::Outline(g) = glyph else {
            return;
        };
        let c = (transform * glyph_transform).as_coeffs();
        let key = g.font_cache_key();
        let drawn = (key, g.glyph_id().to_u32(), c);
        let filled = self.last_fill.take();
        match mode {
            GlyphDrawMode::Stroke(_) if filled == Some(drawn) => {
                if let Some(last) = self.looks.glyphs.last_mut() {
                    last.thickened = true;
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
        let size = ((c[0] * c[3] - c[1] * c[2]).abs() / across * 1000.0) as f32;
        let (x, y) = (c[4] as f32, c[5] as f32);
        if !(size.is_finite() && size > 0.0 && x.is_finite() && y.is_finite()) {
            return;
        }
        let looks = &mut self.looks;
        let font = *self.keys.entry(key).or_insert_with(|| {
            looks
                .fonts
                .push(g.postscript_name().unwrap_or_default().to_string());
            (looks.fonts.len() - 1) as u32
        });
        let advance = g
            .advance_width()
            .filter(|w| w.is_finite() && (0.0..10_000.0).contains(w))
            .map_or(0.0, |w| w * across as f32);
        looks.glyphs.push(GlyphLook {
            x,
            y,
            advance,
            size,
            font,
            thickened: false,
            color: match mode {
                GlyphDrawMode::Invisible => None,
                _ => color_of(paint),
            },
        });
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: Affine) {}
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}
