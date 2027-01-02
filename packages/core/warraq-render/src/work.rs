//! How much work a page is to draw, told from what it asks for without
//! drawing it.
//!
//! Edit looks at a page as it is drawn to see what is round one line of words.
//! A file decides what that costs: fifteen hundred pictures painted one over
//! the other through masks took two minutes, for a look at one line.
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use hayro::vello_cpu::kurbo::{Affine, BezPath, PathEl, Point, Rect};
use hayro_interpret::font::Glyph;
use hayro_interpret::pattern::Pattern;
use hayro_interpret::{
    BlendMode, CacheKey, ClipPath, Device, GlyphDrawMode, Image, Paint, PathDrawMode, SeenPictures,
    SoftMask,
};

// What each kind of work takes, in microseconds, as the WebAssembly engine
// measured it on a page of 1190 x 1684 pixels (2027-01-01).
/// A step of a shape, a letter, a picture: whatever its size.
const STEP: f64 = 2.5;
/// A pixel along a shape's edge.
const ALONG: f64 = 0.2;
/// A pixel of a shape that hides what is under it, and of one that is seen
/// through, or is a pattern or a picture.
const OPAQUE: f64 = 0.0005;
const CLEAR: f64 = 0.0035;
/// A pixel of one whose colour changes across it, which is worked out for each.
const SHADED: f64 = 0.15;
/// A pixel of one that is painted through a mask, or mixed with what is there.
const MASKED: f64 = 0.014;
const MIXED: f64 = 0.03;
/// A pixel of the page for a mask, and one of a group painted as one.
const MASK: f64 = 0.009;
const GROUP: f64 = 0.0075;
/// A point of a picture in the file, or of its mask, to unpack it. Photos of
/// 48 to 192 million points: 0.012 each in colour. One in grey takes less than
/// half of that, and is counted so (`Image::points`).
const UNPACKED: f64 = 0.01;
/// One dash that a line is cut into, on the page or off it.
const DASH: f64 = 0.75;
/// Room for a letter that the page draws itself, in its own units.
const EVERYWHERE: Rect = Rect::new(-1e5, -1e5, 1e5, 1e5);
/// The most masks, patterns and letters the page draws itself that are looked
/// into. Past it the page is work enough.
const MAX_INSIDE: usize = 20_000;

/// The work a page is to draw: what does not depend on how large it is drawn,
/// what grows with the pixels along its edges and what with all its pixels.
/// Points, and square points.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Work {
    fixed: f64,
    along: f64,
    over: f64,
}

impl Work {
    /// About how many seconds drawing it at `scale` takes.
    pub fn seconds(&self, scale: f32) -> f64 {
        let scale = f64::from(scale);
        let all = self.fixed + self.along * scale + self.over * scale * scale;
        // A sum that is no number any more is of a page past all measure.
        if all.is_finite() {
            all / 1e6
        } else {
            f64::INFINITY
        }
    }

    fn add(&mut self, other: Work) {
        self.fixed += other.fixed;
        self.along += other.along;
        self.over += other.over;
    }
}

/// What masks, patterns and such take, by what they are: a mask may be painted
/// through another, and that one through more, so each is looked into once.
#[derive(Default)]
struct Inside {
    known: HashMap<u128, Work>,
    looked: usize,
    pictures: SeenPictures,
}

pub(crate) struct WorkDevice {
    page: Rect,
    pub(crate) work: Work,
    inside: Rc<RefCell<Inside>>,
    masks: HashMap<u128, ()>,
    masked: bool,
    mixed: bool,
    /// What the groups that are open have painted so far, and what a pixel of
    /// each takes.
    groups: Vec<(Option<Rect>, f64)>,
}

impl WorkDevice {
    pub(crate) fn new(page: Rect) -> Self {
        Self {
            page,
            work: Work::default(),
            inside: Rc::default(),
            masks: HashMap::new(),
            masked: false,
            mixed: false,
            groups: Vec::new(),
        }
    }

    /// One of its own for what is drawn inside another thing.
    fn within(&self, page: Rect) -> Self {
        Self {
            inside: self.inside.clone(),
            ..Self::new(page)
        }
    }

    /// What `draw` takes, which draws the thing known by `key`.
    fn of(&self, key: u128, page: Rect, draw: impl FnOnce(&mut Self)) -> Work {
        {
            let mut inside = self.inside.borrow_mut();
            if let Some(known) = inside.known.get(&key) {
                return *known;
            }
            inside.looked += 1;
            if inside.looked > MAX_INSIDE {
                return Work {
                    fixed: f64::INFINITY,
                    ..Work::default()
                };
            }
            // One that draws itself draws nothing the second time.
            inside.known.insert(key, Work::default());
        }
        let mut device = self.within(page);
        draw(&mut device);
        self.inside.borrow_mut().known.insert(key, device.work);
        device.work
    }

    fn mask(&mut self, mask: &SoftMask<'_>, interpret: impl FnOnce(&mut Self)) {
        // Each is drawn once for all that is painted through it.
        let key = mask.cache_key();
        if self.masks.insert(key, ()).is_some() {
            return;
        }
        let work = self.of(key, self.page, interpret);
        self.work.add(work);
        self.work.over += MASK * self.page.area();
    }

    /// A part of the page is painted, each of its pixels for `each`.
    fn paint(&mut self, part: Rect, each: f64) {
        let on = part.intersect(self.page);
        if on.width() > 0.0 && on.height() > 0.0 {
            let each = match (self.mixed, self.masked) {
                (true, _) => each.max(MIXED),
                (_, true) => each.max(MASKED),
                _ => each,
            };
            self.work.over += each * on.area();
            if let Some((painted, _)) = self.groups.last_mut() {
                *painted = Some(painted.map_or(on, |painted| painted.union(on)));
            }
        }
    }

    fn path(&mut self, path: &BezPath, transform: Affine) -> f64 {
        // No edge is followed further than across the page and back.
        let far = 2.0 * (self.page.width() + self.page.height());
        let (mut start, mut last) = (Point::ZERO, Point::ZERO);
        let (mut steps, mut along) = (0.0, 0.0);
        for el in path.elements() {
            let to = match *el {
                PathEl::MoveTo(p) => {
                    (start, last) = (transform * p, transform * p);
                    continue;
                }
                PathEl::LineTo(p) | PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => {
                    transform * p
                }
                PathEl::ClosePath => start,
            };
            steps += 1.0;
            along += last.distance(to).min(far);
            last = to;
        }
        self.work.fixed += STEP * steps;
        self.work.along += ALONG * along;
        along
    }
}

/// How many dashes a shape's lines are cut into.
fn dashes(path: &BezPath, pattern: &[f32]) -> f64 {
    let round: f64 = pattern.iter().map(|part| f64::from(part.abs())).sum();
    if pattern.is_empty() || round <= 0.0 {
        return 0.0;
    }
    let (mut start, mut last) = (Point::ZERO, Point::ZERO);
    let mut long = 0.0;
    for el in path.elements() {
        // A curve is no longer than the lines through its handles.
        let through: &[Point] = match el {
            PathEl::MoveTo(p) => {
                (start, last) = (*p, *p);
                continue;
            }
            PathEl::LineTo(p) => &[*p],
            PathEl::QuadTo(a, p) => &[*a, *p],
            PathEl::CurveTo(a, b, p) => &[*a, *b, *p],
            PathEl::ClosePath => &[start],
        };
        for p in through {
            long += last.distance(*p);
            last = *p;
        }
    }
    long / round * (pattern.len() as f64 / 2.0).max(1.0)
}

impl<'a> Device<'a> for WorkDevice {
    fn set_soft_mask(&mut self, mask: Option<SoftMask<'a>>) {
        self.masked = mask.is_some();
        if let Some(mask) = mask {
            self.mask(&mask, |device| mask.interpret(device));
        }
    }
    fn set_blend_mode(&mut self, mode: BlendMode) {
        self.mixed = mode != BlendMode::Normal;
    }
    fn draw_path(
        &mut self,
        path: &BezPath,
        transform: Affine,
        paint: &Paint<'a>,
        mode: &PathDrawMode,
    ) {
        let along = self.path(path, transform);
        let each = match paint {
            Paint::Color(color) => match color.to_rgba().components()[3] {
                alpha if alpha >= 1.0 => OPAQUE,
                _ => CLEAR,
            },
            Paint::Pattern(pattern) => {
                if let Pattern::Tiling(tile) = pattern.as_ref() {
                    // One tile is drawn, and then laid all over.
                    let stroke = matches!(mode, PathDrawMode::Stroke(_));
                    let work = self.of(pattern.cache_key(), tile.bbox, |device| {
                        let _ = tile.interpret(device, Affine::IDENTITY, stroke);
                    });
                    self.work.add(work);
                    CLEAR
                } else {
                    SHADED
                }
            }
        };
        match mode {
            PathDrawMode::Fill(_) => {
                self.paint(transform.transform_rect_bbox(path.control_box()), each);
            }
            PathDrawMode::Stroke(stroke) => {
                self.work.fixed += DASH * dashes(path, &stroke.dash_array);
                let c = transform.as_coeffs();
                let wide = f64::from(stroke.line_width) * (c[0] * c[3] - c[1] * c[2]).abs().sqrt();
                if wide.is_finite() {
                    let most = self.page.width().max(self.page.height());
                    self.work.over += each * along * wide.min(most);
                }
            }
        }
    }
    fn push_clip_path(&mut self, clip: &ClipPath) {
        self.path(&clip.path, Affine::IDENTITY);
    }
    fn push_transparency_group(&mut self, _: f32, mask: Option<SoftMask<'a>>, mode: BlendMode) {
        let each = match (&mask, mode) {
            (_, mode) if mode != BlendMode::Normal => MIXED,
            (Some(_), _) => MASKED,
            _ => GROUP,
        };
        if let Some(mask) = mask {
            self.mask(&mask, |device| mask.interpret(device));
        }
        self.groups.push((None, each));
    }
    fn draw_glyph(
        &mut self,
        glyph: &Glyph<'a>,
        transform: Affine,
        glyph_transform: Affine,
        paint: &Paint<'a>,
        mode: &GlyphDrawMode,
    ) {
        self.work.fixed += STEP;
        if matches!(mode, GlyphDrawMode::Invisible) {
            return;
        }
        if let Glyph::Type3(glyph) = glyph {
            // One letter is drawn many times over a page.
            let key = (
                glyph.font_cache_key(),
                u128::from(glyph.glyph_id().to_u32()),
            )
                .cache_key();
            let work = self.of(key, EVERYWHERE, |device| {
                glyph.interpret(device, Affine::IDENTITY, Affine::IDENTITY, paint);
            });
            let c = (transform * glyph_transform).as_coeffs();
            let size = (c[0] * c[3] - c[1] * c[2]).abs().sqrt();
            let most = MIXED * self.page.area() * (1.0 + work.fixed);
            self.work.add(Work {
                fixed: work.fixed,
                along: work.along * size,
                over: (work.over * size * size).min(most),
            });
            return;
        }
        // A letter is as large as its em, near enough.
        let em = Rect::new(0.0, 0.0, 1000.0, 1000.0);
        self.paint((transform * glyph_transform).transform_rect_bbox(em), CLEAR);
    }
    fn draw_image(&mut self, image: Image<'a, '_>, transform: Affine) {
        let points = image.points(&mut self.inside.borrow_mut().pictures);
        self.work.fixed += STEP + UNPACKED * points;
        let all = Rect::new(
            0.0,
            0.0,
            f64::from(image.width()),
            f64::from(image.height()),
        );
        self.paint(transform.transform_rect_bbox(all), CLEAR);
    }
    fn pop_clip_path(&mut self) {}
    fn pop_transparency_group(&mut self) {
        if let Some((Some(painted), each)) = self.groups.pop() {
            self.work.over += each * painted.area();
            if let Some((round, _)) = self.groups.last_mut() {
                *round = Some(round.map_or(painted, |round| round.union(painted)));
            }
        }
    }
}
