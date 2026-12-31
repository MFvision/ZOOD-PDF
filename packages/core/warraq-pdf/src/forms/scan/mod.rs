//! What is on a page that is a picture.
//!
//! A scanned form has no letters and no lines of its own: it is one picture.
//! `look` reads that picture for what `super::detect` reads of a page that
//! draws its own: the ruled lines, the dotted leaders, the small boxes and
//! circles, and where there is print. What of it is a place to write on is
//! judged afterwards (`super::blanks`), with the same rules as on any page.
//!
//! Nothing here is learned from examples, and nothing leaves the engine: it
//! is arithmetic over the picture's shades of grey, the same on every system.
//!
//! 1. How dark each point is against the paper round it (`paper::ink`).
//! 2. How far the sheet was turned, and the page turned back (`paper`).
//! 3. Lines across and down (`strokes`), boxes of dots or dashes (`dashed`),
//!    and where shaded areas begin and end (`shades`).
//! 4. Boxes and circles to tick, then what is left: print (`shapes`).
//!
//! A picture can be anything, so each step has a limit, and a picture past it
//! (a weave, dust, a hatched drawing) reads as a page with nothing on it.
mod dashed;
mod paper;
mod shades;
mod shapes;
mod strokes;

use shades::{Shades, PAPER};
use strokes::{Kind, Stroke};

/// Pixels to a point in the picture `look` takes: 150 to the inch, at which a
/// hair line is still a pixel wide and a page is read in a tenth of a second.
pub const DENSITY: f32 = 150.0 / 72.0;
/// Pixels of a picture at most: an A4 page at `DENSITY` has 2.2 million.
pub const MAX_PIXELS: usize = 14_000_000;
/// The shortest line across the page and down it that is kept, in points:
/// the side of a small cell.
pub(super) const SHORTEST_ACROSS: f32 = 12.0;
pub(super) const SHORTEST_DOWN: f32 = 9.0;
/// Pieces of print on one page at most: an A4 page set in small print has some
/// eight thousand letters. A picture with more is no form, and one that was
/// cut short would show bare paper where there is print.
const MAX_PRINT: usize = 25_000;
/// Rows of letter boxes on one page at most.
const MAX_COMBS: usize = 300;
/// The side of the squares the page's evenness is kept in, in pixels.
const PATCH: usize = 4;
/// How dark a box to write in can be tinted: darker is a bar, or what the
/// sheet lies on.
const TINTED: usize = 90;
/// How dark an area is, against most of the page's paper (`shades`), for it
/// to be a shaded one; and past which nobody can read what is written on it.
const SHADED: u8 = PAPER + 38;
const UNREADABLE: usize = PAPER as usize + 120;
/// How far the darkness of a square has to vary for a stroke to pass it.
const STROKE: f32 = 30.0;

/// A page in shades of grey, 0 black to 255 white, row by row, at `DENSITY`.
pub struct Grey<'a> {
    pub width: usize,
    pub height: usize,
    pub pixels: &'a [u8],
}

/// A line the picture shows, in points of the straightened page.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Line {
    pub horizontal: bool,
    /// y of a line across, x of one down the page.
    pub at: f32,
    pub from: f32,
    pub to: f32,
    /// How far it moves over for each point along: a photographed page's
    /// lines are not all level when most are.
    pub lean: f32,
    pub thick: f32,
    /// The edge of a dark bar or a shaded area, which closes a cell but is
    /// nothing to write on.
    pub edge: bool,
    /// Whether ink goes on right from its start, and from its end: Arabic
    /// letters are drawn apart with a line that is no line to write on.
    pub tied: [bool; 2],
}

/// What a picture shows. Everything is in points of the page set straight:
/// from the top-left corner of the page as it is shown, y down, turned back
/// about its middle by `angle`.
#[derive(Debug, Clone, Default)]
pub struct Seen {
    /// Degrees counter-clockwise the page is turned.
    pub angle: f32,
    /// Lines, across and down.
    pub rules: Vec<Line>,
    /// Pieces of a line, across and down, too short to be one: a broken
    /// line's, or dashes.
    pub dashes: Vec<Line>,
    /// Rows of dots or dashes, all across.
    pub leaders: Vec<Line>,
    /// Boxes whose sides are dots or dashes: `[x0, top, x1, bottom]`.
    pub dashed: Vec<[f32; 4]>,
    /// Empty boxes to tick: `[x0, top, x1, bottom]`, and whether it is round.
    pub ticks: Vec<([f32; 4], bool)>,
    /// A line with short dividers standing on it, evenly apart, and how many
    /// letters it takes.
    pub combs: Vec<([f32; 4], usize)>,
    /// The boxes of what is written or printed: letters, words, pictures;
    /// slashes first, and the dots of letters, with what dust lies among
    /// them, after the rest.
    pub print: Vec<[f32; 4]>,
    /// How many of `print` are slashes.
    pub slashes: usize,
    /// How many of `print` are more than a dot, the slashes too.
    pub solid: usize,
    /// The usual size of the print, in points.
    pub body: f32,
    patches: Patches,
}

/// How dark the page is, a small square at a time.
#[derive(Debug, Clone, Default)]
struct Patches {
    columns: usize,
    /// Against the paper round it: a wide shaded area counts as paper here.
    dark: Vec<u8>,
    /// Against most of the page's paper (`shades`).
    shade: Vec<u8>,
    /// How far that varies within the square.
    varies: Vec<u8>,
    /// Points from the page's left edge and top to the first square.
    left: f32,
    top: f32,
    noise: f32,
}

/// How many squares of an area have which value.
struct Counts {
    of: [u32; 256],
    total: u32,
}

impl Counts {
    /// The middle one of the values.
    fn usual(&self) -> usize {
        let mut seen = 0;
        let half = |n: &u32| {
            seen += n;
            seen * 2 >= self.total
        };
        self.of.iter().position(half).unwrap_or(0)
    }

    /// Whether nearly all are within `near` of the middle one.
    fn even(&self, near: usize) -> bool {
        let usual = self.usual();
        let (from, to) = (usual.saturating_sub(near), (usual + near).min(255));
        let alike: u32 = self.of[from..=to].iter().sum();
        (self.total - alike) * 12 <= self.total
    }

    fn from(&self, least: usize) -> u32 {
        self.of[least.min(255)..].iter().sum()
    }
}

impl Seen {
    /// Whether an area is bare paper, or evenly tinted as a box to fill in
    /// can be. A photograph, a pattern or a stamp is not.
    pub fn even(&self, area: [f32; 4]) -> bool {
        let p = &self.patches;
        let (dark, shade) = (p.counted(&p.dark, area), p.counted(&p.shade, area));
        if dark.total == 0 {
            return true;
        }
        // A shadow over the page is even against the paper round it, and a
        // tinted box against the page's.
        let near = p.near();
        ((dark.usual() <= TINTED && dark.even(near) && shade.usual() <= UNREADABLE)
            || (shade.usual() <= PAPER as usize + TINTED && shade.even(near)))
            && !self.light_letters(area)
    }

    /// Whether something is written in white, or in lighter ink than its
    /// ground, on a dark or shaded area: a table's headings often are.
    pub fn light_letters(&self, area: [f32; 4]) -> bool {
        let p = &self.patches;
        let dark = p.counted(&p.dark, area);
        let some = |n: u32| n * 60 >= dark.total && n * 10 <= dark.total * 6;
        let (ground, near) = (dark.usual(), p.near());
        let lighter = || dark.total - dark.from(ground.saturating_sub(near));
        let on_shade = || {
            p.counted(&p.shade, area).usual() >= SHADED as usize
                && some(
                    p.counted(&p.varies, area)
                        .from(STROKE.max(2.5 * p.noise) as usize),
                )
        };
        dark.total > 0 && ((ground >= 2 * near && some(lighter())) || on_shade())
    }

    /// Whether an area is a good deal darker than the page's paper nearly all
    /// over: a bar of colour, or a shaded heading. Between letters there is
    /// paper.
    pub fn shaded(&self, area: [f32; 4]) -> bool {
        let shade = self.patches.counted(&self.patches.shade, area);
        shade.total > 0 && shade.from(SHADED as usize) * 4 >= shade.total * 3
    }

    /// Whether an area is strewn with specks: a tint that a copier made black
    /// and white, where some always lie in a row.
    pub fn dusty(&self, area: [f32; 4]) -> bool {
        let dark = self.patches.counted(&self.patches.dark, area);
        dark.from(10) * 3 > dark.total
    }

    /// Whether an area is dark for the most part: what a sheet lies on.
    pub fn dark(&self, area: [f32; 4]) -> bool {
        let dark = self.patches.counted(&self.patches.dark, area);
        dark.from(TINTED + 1) * 2 > dark.total
    }
}

impl Patches {
    /// How far the squares of an even area are apart.
    fn near(&self) -> usize {
        (1.5 * self.noise).max(13.0) as usize
    }

    /// The squares of an area.
    fn counted(&self, of: &[u8], area: [f32; 4]) -> Counts {
        let side = PATCH as f32 / DENSITY;
        let place = |v: f32, from: f32| ((v - from) / side).max(0.0);
        let columns = self.columns;
        let (x0, x1) = (
            (place(area[0], self.left).ceil() as usize).min(columns),
            (place(area[2], self.left).floor() as usize).min(columns),
        );
        let (y0, y1) = (
            place(area[1], self.top).ceil() as usize,
            place(area[3], self.top).floor() as usize,
        );
        let mut counts = Counts {
            of: [0; 256],
            total: 0,
        };
        for y in y0..y1.min(of.len() / columns.max(1)) {
            for v in of.get(y * columns + x0..y * columns + x1).unwrap_or(&[]) {
                counts.of[*v as usize] += 1;
                counts.total += 1;
            }
        }
        counts
    }
}

/// Reads a page's picture. `None` when it is no page: no light ground, more
/// lines or specks than a form has, or too large.
pub fn look(grey: &Grey) -> Option<Seen> {
    if grey.width.checked_mul(grey.height)? > MAX_PIXELS {
        return None;
    }
    let mut ink = paper::ink(grey)?;
    let level = paper::ink_level(&ink);
    let angle = paper::turn(&ink, level);
    // Under a sixteenth of a degree a line stays within a pixel over half
    // the page: turning would only blur it.
    let angle = if angle.abs() < 0.06 { 0.0 } else { angle };
    let shades = Shades::of(grey, ink.paper, angle);
    if angle != 0.0 {
        ink = ink.straightened(angle);
    }
    // Where the straightened page lies: both have the same middle.
    let left = (grey.width as f32 - ink.w as f32) / 2.0;
    let top = (grey.height as f32 - ink.h as f32) / 2.0;
    let x = |px: f32| (px + left) / DENSITY;
    let y = |px: f32| (px + top) / DENSITY;

    let mut across = strokes::across(&ink, level, SHORTEST_ACROSS * DENSITY, true)?;
    let mut down = strokes::across(&ink.turned_over(), level, SHORTEST_DOWN * DENSITY, false)?;
    nicked(&mut across, &down);
    across.retain(|s| shades.drawn(s, [ink.w, ink.h], ink.noise, false));
    down.retain(|s| !shapes::is_slash(s) && shades.drawn(s, [ink.h, ink.w], ink.noise, true));
    claimed(&mut across, true);
    claimed(&mut down, false);
    let edges = shades.edges(ink.noise, SHORTEST_ACROSS, SHORTEST_DOWN);
    let (dashed, dashed_sides) = dashed::boxes(&ink, level, &across);

    let whole = shapes::blobs(&ink, level)?;
    let mut ticks = shapes::ticks(&ink, level, &whole);
    // A box drawn in grey, or a thin one a camera blurred, is half as dark as
    // the print is.
    let faint = (0.5 * f32::from(level)).max(4.5 * ink.noise).max(24.0) as u8;
    if faint < level {
        let pale = shapes::blobs(&ink, faint).unwrap_or_default();
        let more = shapes::ticks(&ink, faint, &pale);
        let apart: Vec<shapes::Tick> = more
            .into_iter()
            .filter(|t| !ticks.iter().any(|o| o.meets(t)))
            .filter(|t| !shapes::in_a_word(&ink, faint, t))
            .collect();
        ticks.extend(apart);
    }
    let combs = combs(&ink, level, &across);
    shapes::wipe_ticks(&mut ink, &ticks);
    shapes::wipe_strokes(&mut ink, &across, false);
    shapes::wipe_strokes(&mut ink, &down, true);
    shapes::wipe_strokes(&mut ink, &dashed_sides, true);
    let left_over = shapes::blobs(&ink, level)?;
    let slashes = shapes::slashes(&ink, level, &left_over);

    // Lines down the page were found in it turned over: their rows are its
    // columns. A pixel's middle is half a pixel from its start.
    let line = |s: &Stroke, horizontal: bool| {
        let (along, over): (&dyn Fn(f32) -> f32, &dyn Fn(f32) -> f32) =
            if horizontal { (&x, &y) } else { (&y, &x) };
        Line {
            horizontal,
            at: over(s.at + 0.5),
            from: along(s.from),
            to: along(s.to),
            lean: s.lean,
            thick: s.thick / DENSITY,
            edge: false,
            tied: s.tied,
        }
    };
    let mut rules: Vec<Line> = Vec::new();
    let mut dashes: Vec<Line> = Vec::new();
    let mut leaders: Vec<Line> = Vec::new();
    let found = across.iter().map(|s| (s, true));
    for (s, horizontal) in found.chain(down.iter().map(|s| (s, false))) {
        match s.kind {
            Kind::Dotted => leaders.push(line(s, true)),
            Kind::Short => dashes.push(line(s, horizontal)),
            Kind::Ruled => rules.push(line(s, horizontal)),
        }
    }
    let middle = [grey.width as f32, grey.height as f32].map(|v| v / 2.0 / DENSITY);
    rules.extend(edges.iter().map(|e| e.moved(middle)));
    let boxed = |x0: i32, y0: i32, x1: i32, y1: i32| {
        [x(x0 as f32), y(y0 as f32), x(x1 as f32), y(y1 as f32)]
    };
    let ticks = ticks
        .iter()
        .map(|t| (boxed(t.x0, t.y0, t.x1, t.y1), t.round))
        .collect();
    let dashed = dashed
        .iter()
        .map(|r| [x(r[0]), y(r[1]), x(r[2]), y(r[3])])
        .collect();
    let combs: Vec<([f32; 4], usize)> = combs
        .into_iter()
        .map(|(r, n)| ([x(r[0]), y(r[1]), x(r[2]), y(r[3])], n))
        .collect();
    let slashes: Vec<[f32; 4]> = slashes
        .iter()
        .map(|b| boxed(b.x0, b.y0, b.x1, b.y1))
        .collect();
    let print = print(&left_over, &slashes, &rules, &combs, grey, &boxed)?;

    let columns = ink.w / PATCH;
    let squares = columns * (ink.h / PATCH);
    let mut dark = Vec::with_capacity(squares);
    for rows in ink.dark.chunks_exact(ink.w * PATCH) {
        for c in 0..columns {
            let sum: u32 = rows
                .chunks_exact(ink.w)
                .flat_map(|row| &row[c * PATCH..(c + 1) * PATCH])
                .map(|v| u32::from(*v))
                .sum();
            dark.push((sum / (PATCH * PATCH) as u32) as u8);
        }
    }
    let (shade, varies) = shades.squares([ink.w, ink.h], PATCH, columns, squares);
    Some(Seen {
        angle,
        rules,
        dashes,
        leaders,
        dashed,
        ticks,
        combs,
        print: print.boxes,
        slashes: slashes.len(),
        solid: print.solid,
        body: print.body,
        patches: Patches {
            columns,
            dark,
            shade,
            varies,
            left: x(0.0),
            top: y(0.0),
            noise: ink.noise,
        },
    })
}

/// The hair lines of a table that a copier left in pieces, some of them as
/// even as dashes: lines down the page meet them, and none meet the dashes one
/// writes on.
fn nicked(across: &mut [Stroke], down: &[Stroke]) {
    const MEET: f32 = 4.0 * DENSITY;
    for s in across.iter_mut().filter(|s| s.nicked) {
        let meets = |d: &&Stroke| {
            let x = d.row(s.at);
            d.kind == Kind::Ruled
                && (s.from - MEET..=s.to + MEET).contains(&x)
                && (d.from - MEET..=d.to + MEET).contains(&s.row(x))
        };
        if down.iter().filter(meets).nth(1).is_some() {
            s.kind = Kind::Ruled;
        }
    }
}

/// Leaves out the short pieces that are no line's: a piece goes on from a
/// line, or, across the page, is one of a row of dashes. A 1, an l and an
/// alef are strokes too, and are print.
fn claimed(strokes: &mut Vec<Stroke>, dashes: bool) {
    const NEAR: f32 = 12.0 * DENSITY;
    let all = strokes.clone();
    let apart = |a: &Stroke, b: &Stroke| (b.from - a.to).max(a.from - b.to);
    strokes.retain(|s| {
        s.kind != Kind::Short || {
            let mut row = all.iter().filter(|o| {
                matches!(o.kind, Kind::Ruled | Kind::Short)
                    && (o.row(s.from) - s.row(s.from)).abs() <= 2.0
                    && o.from != s.from
                    && apart(s, o) <= 4.0 * NEAR
            });
            row.clone()
                .any(|o| o.kind == Kind::Ruled && apart(s, o) <= NEAR)
                || (dashes && row.nth(2).is_some())
        }
    });
}

/// Lines with short dividers standing on them, evenly apart: one letter goes
/// between two. In pixels, with the number of letters.
fn combs(ink: &paper::Ink, level: u8, across: &[Stroke]) -> Vec<([f32; 4], usize)> {
    let mut out = Vec::new();
    let (least, most) = (8.0 * DENSITY, 30.0 * DENSITY);
    for s in across {
        if s.kind != Kind::Ruled || s.len() < 3.0 * least {
            continue;
        }
        // How far ink rises from the line at each point of it, and just past
        // its ends: where a divider stands on its very end, the line was
        // found to begin after it.
        let past = (5.0 * DENSITY) as i32;
        let (from, to) = (s.from as i32 - past, s.to as i32 + past);
        let start = (s.thick / 2.0 + 1.0).ceil() as i32;
        let tallest = (12.0 * DENSITY) as i32;
        let mut stands: Vec<(f32, f32)> = Vec::new(); // column, height
        let mut open: Option<(i32, i32)> = None; // first column, tallest so far
        let mut wide = false;
        for x in from..=to + 1 {
            // A divider may have lost a piece on the scan, its foot too.
            let foot = s.row(x as f32).round() as i32 - start;
            let (mut height, mut inked, mut up) = (0, 0, 0);
            while x <= to && up < tallest && up - height <= 5 {
                if ink.at(x, foot - up) >= level {
                    height = up + 1;
                    inked += 1;
                }
                up += 1;
            }
            let height = if inked * 5 >= height * 2 { height } else { 0 };
            let standing = height >= (2.2 * DENSITY) as i32;
            match (&mut open, standing) {
                (None, true) => open = Some((x, height)),
                (Some((_, h)), true) => *h = (*h).max(height),
                (Some((first, h)), false) => {
                    // Letters written on the line stand on it too, but are
                    // wider; past its ends they are its label's.
                    if x - *first <= 6 {
                        stands.push(((*first + x - 1) as f32 / 2.0, *h as f32));
                    } else if x > s.from as i32 && *first < s.to as i32 {
                        wide = true;
                    }
                    open = None;
                }
                (None, false) => {}
            }
        }
        if stands.len() < 3 || wide {
            continue;
        }
        let mut steps: Vec<f32> = stands.windows(2).map(|p| p[1].0 - p[0].0).collect();
        steps.sort_by(f32::total_cmp);
        let step = steps[steps.len() / 2];
        let mut heights: Vec<f32> = stands.iter().map(|s| s.1).collect();
        heights.sort_by(f32::total_cmp);
        let tall = heights[heights.len() / 2];
        if !(least..=most).contains(&step) || tall >= tallest as f32 - 1.0 {
            continue;
        }
        // Counted from a divider that keeps step with the most others.
        let in_step = |of: f32| {
            stands
                .iter()
                .filter(|(x, h)| {
                    let at = (x - of) / step;
                    (at - at.round()).abs() <= 0.16 && (h - tall).abs() <= 0.35 * tall + 2.0
                })
                .collect::<Vec<_>>()
        };
        let Some(even) = stands
            .iter()
            .map(|(x, _)| in_step(*x))
            .max_by_key(|even| even.len())
        else {
            continue;
        };
        let (Some((first, _)), Some((last, _))) = (even.first(), even.last()) else {
            continue;
        };
        // The line may go on by a letter past its last divider, on each side.
        let more = |by: f32| if by >= 0.7 * step { step } else { 0.0 };
        let left = first - more(first - s.from);
        let right = last + more(s.to - last);
        let n = ((right - left) / step).round();
        let inner = ((last - first) / step).round() + 1.0;
        if (4.0..=60.0).contains(&n)
            && even.len() as f32 >= inner - (n / 6.0)
            && even.len() * 10 >= stands.len() * 8
            && left - s.from <= 0.3 * step
            && s.to - right <= 0.3 * step
        {
            let y = s.at + 0.5;
            let height = (1.1 * step).clamp(14.0 * DENSITY, 24.0 * DENSITY).max(tall);
            out.push(([left, y - height, right, y], n as usize));
            if out.len() > MAX_COMBS {
                return Vec::new();
            }
        }
    }
    out
}

/// Lines by where they lie, for a speck to be held against those near it and
/// not against all: a picture can have thousands of both.
struct ByPlace<'a>(Vec<&'a Line>);

impl<'a> ByPlace<'a> {
    fn of(rules: &'a [Line], horizontal: bool) -> Self {
        let mut lines: Vec<&Line> = rules
            .iter()
            .filter(|l| l.horizontal == horizontal)
            .collect();
        lines.sort_by(|a, b| a.at.total_cmp(&b.at));
        Self(lines)
    }

    fn near(&self, from: f32, to: f32) -> &[&'a Line] {
        let first = self.0.partition_point(|l| l.at < from);
        let end = self.0.partition_point(|l| l.at <= to);
        self.0.get(first..end).unwrap_or(&[])
    }
}

/// What `print` finds.
struct Print {
    /// Boxes in points: slashes, the others, those of dots.
    boxes: Vec<[f32; 4]>,
    solid: usize,
    /// The usual size of the letters.
    body: f32,
}

/// What is print among the ink that is left. Dust is not: a speck counts only
/// beside something larger, as the dots of letters are. `None` when there is
/// more of it than a page can have.
fn print(
    blobs: &[shapes::Blob],
    slashes: &[[f32; 4]],
    rules: &[Line],
    combs: &[([f32; 4], usize)],
    grey: &Grey,
    boxed: &dyn Fn(i32, i32, i32, i32) -> [f32; 4],
) -> Option<Print> {
    let (across, down) = (ByPlace::of(rules, true), ByPlace::of(rules, false));
    let (width, height) = (grey.width as f32 / DENSITY, grey.height as f32 / DENSITY);
    let mut large: Vec<[f32; 4]> = slashes.to_vec();
    let mut small: Vec<[f32; 4]> = Vec::new();
    for b in blobs {
        let r = boxed(b.x0, b.y0, b.x1, b.y1);
        let (w, h) = (r[2] - r[0], r[3] - r[1]);
        // A slash is one mark, whatever pieces it came in.
        let part = |s: &[f32; 4]| {
            r[0] >= s[0] - 1.0 && r[2] <= s[2] + 1.0 && r[1] >= s[1] - 1.0 && r[3] <= s[3] + 1.0
        };
        if slashes.iter().any(part) {
            continue;
        }
        // The dark round a sheet that is smaller than the glass.
        let rim = r[0] < 3.0 || r[1] < 3.0 || r[2] > width - 3.0 || r[3] > height - 3.0;
        if rim && (w > 0.25 * width || h > 0.25 * height || w < 12.0 || h < 12.0) {
            continue;
        }
        if w < 2.4 && h < 2.4 {
            small.push(r);
            continue;
        }
        // What is left along a line that was not quite straight.
        let thin = w.min(h) <= 1.5 && w.max(h) >= 3.0 * w.min(h);
        const OFF: f32 = 2.5;
        let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
        let along = |l: &&Line| {
            let (at, from, to) = if l.horizontal {
                (cy, r[0], r[2])
            } else {
                (cx, r[1], r[3])
            };
            // A piece of its length, or one as thick as it is on its very
            // course.
            let across = if l.horizontal { h } else { w };
            let piece = across <= l.thick + 1.0 && (at - l.at).abs() <= 1.0;
            ((thin && l.horizontal == (w > h) && (at - l.at).abs() <= OFF) || piece)
                && from >= l.from - 7.0
                && to <= l.to + 7.0
        };
        let left_of_one = || {
            across.near(cy - OFF, cy + OFF).iter().any(along)
                || down.near(cx - OFF, cx + OFF).iter().any(along)
        };
        // The dividers of a row of letter boxes, whole or in pieces.
        let divides = |(c, _): &([f32; 4], usize)| {
            w <= 2.4
                && r[0] >= c[0] - 2.0
                && r[2] <= c[2] + 2.0
                && r[1] >= c[1]
                && r[3] <= c[3] + 1.0
        };
        // A rounded corner: from the end of a line across to the end of one
        // down the page.
        let ends_at = |l: &&Line| {
            [l.from, l.to].iter().any(|end| {
                let (x, y) = if l.horizontal {
                    (*end, l.at)
                } else {
                    (l.at, *end)
                };
                x >= r[0] - OFF && x <= r[2] + OFF && y >= r[1] - OFF && y <= r[3] + OFF
            })
        };
        let turns = || {
            w <= 9.0
                && h <= 9.0
                && across.near(r[1] - OFF, r[3] + OFF).iter().any(ends_at)
                && down.near(r[0] - OFF, r[2] + OFF).iter().any(ends_at)
        };
        if left_of_one() || combs.iter().any(divides) || turns() {
            continue;
        }
        if large.len() >= MAX_PRINT {
            return None;
        }
        large.push(r);
    }
    // Where something large is within four points.
    let side = 4.0;
    let columns = (width / side) as usize + 3;
    let rows = (height / side) as usize + 3;
    let mut near = vec![false; columns * rows];
    let cell = |v: f32| ((v / side).max(-1.0) + 1.0) as usize;
    for r in &large {
        for y in cell(r[1] - side)..=cell(r[3] + side).min(rows - 1) {
            for x in cell(r[0] - side)..=cell(r[2] + side).min(columns - 1) {
                if let Some(n) = near.get_mut(y * columns + x) {
                    *n = true;
                }
            }
        }
    }
    let mut heights: Vec<f32> = large
        .iter()
        .filter(|r| (3.0..=24.0).contains(&(r[3] - r[1])) && r[2] - r[0] < 80.0)
        .map(|r| r[3] - r[1])
        .collect();
    heights.sort_by(f32::total_cmp);
    // Most letters are a little over half their size high.
    let body = heights
        .get(heights.len() / 2)
        .map_or(11.0, |h| h / 0.6)
        .clamp(7.0, 18.0);
    small.retain(|r| {
        let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
        near.get(cell(cy) * columns + cell(cx))
            .copied()
            .unwrap_or(false)
    });
    let solid = large.len();
    small.truncate(MAX_PRINT);
    large.extend(small);
    Some(Print {
        boxes: large,
        solid,
        body,
    })
}
