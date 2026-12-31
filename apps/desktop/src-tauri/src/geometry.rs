//! Where the pointer is, in whose units: the one place a position crosses
//! between the system, this host and a page.
//!
//! Three kinds of number meet in the drop windows (the drop panel `sort.rs`,
//! the ring `ring.rs`, the main window's drop targets `lib.rs`, the file's
//! flight `arrival.rs`):
//!
//! - what the system gives: real pixels on Windows (wry maps a drag with
//!   `ScreenToClient`; the mouse watcher reads `GetCursorPos`), points on
//!   macOS and widget units on Linux, both already the page's own;
//! - what Tauri's monitors give: real pixels on every system, each screen
//!   scaled by its own factor;
//! - what a page works in: CSS pixels, real pixels over the page's
//!   `devicePixelRatio`.
//!
//! Each conversion was once written where it was needed, and a later change
//! to one of them brought back a pointer drawn away from the real one
//! (`docs/testing/regressions.md`, entry 1). They are all here now, pure and
//! tested at every scale; `tests/desktop_contract.rs` keeps the other files
//! from growing a conversion of their own. The page's side is
//! `packages/ui/src/core/hostPoint.ts`.
use serde::Serialize;
use tauri::{Runtime, WebviewWindow};

/// What the system counts positions in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Units {
    /// Real pixels: Windows.
    Pixels,
    /// Points, the page's own pixels already: macOS, Linux.
    Points,
}

impl Units {
    /// This system's.
    pub const fn native() -> Self {
        if cfg!(target_os = "windows") {
            Self::Pixels
        } else {
            Self::Points
        }
    }
}

/// A position in a page's CSS pixels, from the page's top-left corner.
///
/// `scale` is what real pixels were divided by to get it, or 0 when the
/// system gave the page's own units and nothing was divided. The page holds
/// it against its own `devicePixelRatio` (`hostPoint.ts`): if the two ever
/// differ (a window made beside one screen and shown on another, a zoomed
/// page), the page's ratio wins, because the page is where the position is
/// used.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PagePoint {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

impl PagePoint {
    /// No position (a drop whose place is not known): off the page.
    pub const NOWHERE: Self = Self {
        x: -1.0,
        y: -1.0,
        scale: 0.0,
    };
}

/// A scale factor that can be divided by.
fn sound(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

/// A drag's position inside a window, as wry gives it, in the page's pixels.
/// `scale` is the window's own scale factor.
///
/// Tauri labels the position physical, but only on Windows is it; scaling
/// macOS points halved every position on a Retina Mac.
pub fn page_point(at: (f64, f64), units: Units, scale: f64) -> PagePoint {
    match units {
        Units::Pixels => {
            let scale = sound(scale);
            PagePoint {
                x: at.0 / scale,
                y: at.1 / scale,
                scale,
            }
        }
        Units::Points => PagePoint {
            x: at.0,
            y: at.1,
            scale: 0.0,
        },
    }
}

/// A position on the screens, as the mouse watcher gives it, in the pixels
/// of a page whose window covers `area` (left-top and size in real pixels,
/// as Tauri's monitors give them) on a screen of this `scale`; none when it
/// is off that area.
pub fn page_point_in(
    at: (f64, f64),
    units: Units,
    scale: f64,
    area: ((f64, f64), (f64, f64)),
) -> Option<PagePoint> {
    let scale = sound(scale);
    let (x, y) = match units {
        Units::Pixels => at,
        Units::Points => (at.0 * scale, at.1 * scale),
    };
    let ((left, top), (width, height)) = area;
    let inside = x >= left && x < left + width && y >= top && y < top + height;
    inside.then(|| PagePoint {
        x: (x - left) / scale,
        y: (y - top) / scale,
        scale: match units {
            Units::Pixels => scale,
            Units::Points => 0.0,
        },
    })
}

/// A screen in the mouse watcher's units: left, top, width, height, and what
/// a size in points is multiplied by to be in those units (the screen's own
/// factor on Windows, 1 where the units are points already).
pub type Screen = (f64, f64, f64, f64, f64);

/// A monitor as Tauri gives it (place and size in real pixels, its factor)
/// in the watcher's units. Each macOS screen is scaled by its own factor, so
/// a screen beside a Retina one keeps its place.
pub fn screen(position: (i32, i32), size: (u32, u32), factor: f64, units: Units) -> Screen {
    let factor = sound(factor);
    let (unit, scale) = match units {
        Units::Pixels => (1.0, factor),
        Units::Points => (factor, 1.0),
    };
    (
        f64::from(position.0) / unit,
        f64::from(position.1) / unit,
        f64::from(size.0) / unit,
        f64::from(size.1) / unit,
        scale,
    )
}

/// Tauri's monitor, in the watcher's units.
pub fn screen_of(monitor: &tauri::Monitor) -> Screen {
    let (at, size) = (monitor.position(), monitor.size());
    screen(
        (at.x, at.y),
        (size.width, size.height),
        monitor.scale_factor(),
        Units::native(),
    )
}

/// Tauri's monitor without its taskbar or menu bar, in the watcher's units.
pub fn work_area_of(monitor: &tauri::Monitor) -> Screen {
    let area = monitor.work_area();
    screen(
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        monitor.scale_factor(),
        Units::native(),
    )
}

/// Is this position on that screen? Its right and bottom edges belong to
/// the next one.
pub fn is_on(screen: &Screen, x: f64, y: f64) -> bool {
    let (left, top, width, height, _) = *screen;
    x >= left && x < left + width && y >= top && y < top + height
}

/// The screen a position is on.
pub fn screen_at(screens: &[Screen], x: f64, y: f64) -> Option<Screen> {
    screens.iter().copied().find(|s| is_on(s, x, y))
}

/// A window's size on a screen, in the watcher's units, from its size in
/// points: whole pixels, so its page is never a fraction short.
pub fn sized(size: (f64, f64), screen: &Screen) -> (f64, f64) {
    ((size.0 * screen.4).round(), (size.1 * screen.4).round())
}

/// One step of putting a window somewhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Size,
    Move,
}

/// The steps that put a window at a place with a size, in order.
///
/// On Windows a window that waits off the screens (`parked.rs`) belongs to
/// the screen nearest that corner. Moved onto a screen of another scale,
/// Windows tells it so, and the window toolkit then resizes it to keep its
/// size in points: the size given just before the move comes out doubled or
/// halved, and the page is drawn away from where the pointer is. So there
/// the window is sized and moved, then sized and moved again once it is on
/// its screen; the second pair changes nothing when the first was kept.
pub fn steps(units: Units) -> &'static [Step] {
    match units {
        Units::Pixels => &[Step::Size, Step::Move, Step::Size, Step::Move],
        Units::Points => &[Step::Size, Step::Move],
    }
}

/// Puts a window at `at` with `size`, both in the watcher's units.
pub fn place<R: Runtime>(window: &WebviewWindow<R>, at: (f64, f64), size: (f64, f64)) {
    let units = Units::native();
    for step in steps(units) {
        let _ = match (step, units) {
            (Step::Size, Units::Pixels) => {
                window.set_size(tauri::PhysicalSize::new(size.0, size.1))
            }
            (Step::Move, Units::Pixels) => {
                window.set_position(tauri::PhysicalPosition::new(at.0, at.1))
            }
            (Step::Size, Units::Points) => window.set_size(tauri::LogicalSize::new(size.0, size.1)),
            (Step::Move, Units::Points) => {
                window.set_position(tauri::LogicalPosition::new(at.0, at.1))
            }
        };
    }
}

/// A monitor as Tauri gives it: place and size in real pixels, its factor.
pub type Monitor = ((i32, i32), (u32, u32), f64);

/// A monitor kept from earlier (Ask ZOOD keeps the one the pointer was on),
/// in the watcher's units.
pub fn screen_from(monitor: Monitor) -> Screen {
    screen(monitor.0, monitor.1, monitor.2, Units::native())
}

/// Where a window of `size` goes to sit flush with the top of `screen`, in
/// the middle (Ask ZOOD's island). All in the watcher's units.
pub fn top_middle(size: (f64, f64), screen: &Screen) -> (f64, f64) {
    let (left, top, width, _, _) = *screen;
    (left + ((width - size.0) / 2.0).floor(), top)
}

/// Where a window of `size` goes to sit in the middle of the bottom of
/// `screen`, `gap` points above its edge (the island out of the guide's way,
/// above the taskbar or the Dock).
pub fn bottom_middle(size: (f64, f64), screen: &Screen, gap: f64) -> (f64, f64) {
    let (left, top, width, height, scale) = *screen;
    (
        left + ((width - size.0) / 2.0).floor(),
        top + height - size.1 - (gap * scale).round(),
    )
}

/// Where a window of `size` goes on the right edge of `screen`, `margin`
/// points in and a third of the way down (the bubble's first place).
pub fn right_edge(size: (f64, f64), screen: &Screen, margin: f64) -> (f64, f64) {
    let (left, top, width, height, scale) = *screen;
    (
        left + width - size.0 - (margin * scale).round(),
        top + (height / 3.0).floor(),
    )
}

/// The place and size of a window that covers `screen` but for `short` of
/// the watcher's units at the bottom (the glow: a window on top that covers
/// a whole screen is taken by Windows for a full-screen app).
pub fn covering(screen: &Screen, short: f64) -> ((f64, f64), (f64, f64)) {
    let (left, top, width, height, _) = *screen;
    ((left, top), (width, (height - short).max(1.0)))
}

/// A window's place as Tauri reports it (real pixels, by the scale of the
/// screen the window was on) in the watcher's units, if one of `monitors`
/// holds it. None when no screen does: the screen it was left on is gone,
/// and a window put back there would be out of reach.
///
/// A Mac counts a window's place in points; Tauri multiplies them by the
/// window's own scale, and dividing by another screen's scale (the stale
/// one, of wherever the window happens to be now) put it somewhere else.
pub fn kept_place(at: (i32, i32), monitors: &[Monitor], units: Units) -> Option<(f64, f64)> {
    let (x, y) = (f64::from(at.0), f64::from(at.1));
    monitors.iter().find_map(|(position, size, factor)| {
        let (left, top) = (f64::from(position.0), f64::from(position.1));
        let inside =
            x >= left && x < left + f64::from(size.0) && y >= top && y < top + f64::from(size.1);
        let unit = match units {
            Units::Pixels => 1.0,
            Units::Points => sound(*factor),
        };
        inside.then_some((x / unit, y / unit))
    })
}

/// A window's place (real pixels as Tauri reports it, on a screen of
/// `scale`) moved `step` points down and right, in the watcher's units: a
/// new document window beside the one it came from.
pub fn stepped(at: (i32, i32), scale: f64, units: Units, step: f64) -> (f64, f64) {
    let scale = sound(scale);
    let (x, y) = (f64::from(at.0), f64::from(at.1));
    match units {
        Units::Pixels => {
            let step = (step * scale).round();
            (x + step, y + step)
        }
        Units::Points => (x / scale + step, y / scale + step),
    }
}

/// Tauri's monitors, as `kept_place` takes them.
pub fn monitors_of(monitors: &[tauri::Monitor]) -> Vec<Monitor> {
    monitors
        .iter()
        .map(|m| {
            let (at, size) = (m.position(), m.size());
            ((at.x, at.y), (size.width, size.height), m.scale_factor())
        })
        .collect()
}

/// A window's place and the scale of the screen it is on, as Tauri reports
/// them, for `stepped`.
pub fn place_of<R: Runtime>(window: &WebviewWindow<R>) -> Option<((i32, i32), f64)> {
    let at = window.outer_position().ok()?;
    Some(((at.x, at.y), window.scale_factor().unwrap_or(1.0)))
}

/// A window's size in points.
pub fn points_of<R: Runtime>(window: &WebviewWindow<R>) -> Option<(f64, f64)> {
    let size = window.inner_size().ok()?;
    let scale = sound(window.scale_factor().unwrap_or(1.0));
    Some((
        f64::from(size.width) / scale,
        f64::from(size.height) / scale,
    ))
}

/// Moves a window to `at`, in the watcher's units, its size left alone.
pub fn move_to<R: Runtime>(window: &WebviewWindow<R>, at: (f64, f64)) {
    let _ = match Units::native() {
        Units::Pixels => window.set_position(tauri::PhysicalPosition::new(at.0, at.1)),
        Units::Points => window.set_position(tauri::LogicalPosition::new(at.0, at.1)),
    };
}

/// A drag's position in `window`, in its page's pixels.
pub fn drag_point<R: Runtime>(
    window: &tauri::Window<R>,
    at: &tauri::PhysicalPosition<f64>,
) -> PagePoint {
    page_point(
        (at.x, at.y),
        Units::native(),
        window.scale_factor().unwrap_or(1.0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCALES: [f64; 5] = [1.0, 1.25, 1.5, 2.0, 3.0];

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn a_windows_drag_is_divided_by_the_windows_scale_at_every_scale() {
        // The same place on the page (150, 200), as Windows reports it.
        for scale in SCALES {
            let at = page_point((150.0 * scale, 200.0 * scale), Units::Pixels, scale);
            assert!(
                close(at.x, 150.0) && close(at.y, 200.0),
                "at {scale}: {at:?}"
            );
            assert!(close(at.scale, scale), "the page is told the scale used");
        }
    }

    #[test]
    fn a_mac_drag_is_the_pages_own_already_at_every_scale() {
        // Points in, the same out: dividing halved them on a Retina Mac.
        for scale in SCALES {
            let at = page_point((150.0, 200.0), Units::Points, scale);
            assert_eq!((at.x, at.y), (150.0, 200.0), "at {scale}");
            assert_eq!(
                at.scale, 0.0,
                "nothing was divided, and the page is told so"
            );
        }
    }

    #[test]
    fn a_scale_that_cannot_be_divided_by_is_taken_as_one() {
        for scale in [0.0, -2.0, f64::NAN, f64::INFINITY] {
            let at = page_point((150.0, 200.0), Units::Pixels, scale);
            assert_eq!((at.x, at.y, at.scale), (150.0, 200.0, 1.0));
        }
    }

    #[test]
    fn the_pointer_on_the_screens_is_placed_in_a_window_over_a_work_area() {
        // The same place on the page (150, 200) in a window over the work
        // area below a 25-point bar, at every scale, on both systems.
        for scale in SCALES {
            let area = ((0.0, 25.0 * scale), (1440.0 * scale, 875.0 * scale));
            let pc = page_point_in((150.0 * scale, 225.0 * scale), Units::Pixels, scale, area)
                .expect("on the area");
            assert!(
                close(pc.x, 150.0) && close(pc.y, 200.0),
                "Windows at {scale}: {pc:?}"
            );
            assert!(close(pc.scale, scale));
            let mac =
                page_point_in((150.0, 225.0), Units::Points, scale, area).expect("on the area");
            assert!(
                close(mac.x, 150.0) && close(mac.y, 200.0),
                "macOS at {scale}: {mac:?}"
            );
            assert_eq!(mac.scale, 0.0);
        }
        let area = ((0.0, 25.0), (2880.0, 1775.0));
        assert_eq!(page_point_in((-5.0, 10.0), Units::Pixels, 1.0, area), None);
    }

    #[test]
    fn a_window_on_a_screen_left_of_the_main_one_has_its_own_corner() {
        // A screen at 200% to the left of the main one: its real pixels
        // start at -3840. The pointer 100 points in, 50 down.
        let area = ((-3840.0, 0.0), (3840.0, 2160.0));
        let at = page_point_in((-3840.0 + 200.0, 100.0), Units::Pixels, 2.0, area).unwrap();
        assert_eq!((at.x, at.y), (100.0, 50.0));
        // The same screen on a Mac, in points: it starts at -1920.
        let at = page_point_in((-1920.0 + 100.0, 50.0), Units::Points, 2.0, area).unwrap();
        assert_eq!((at.x, at.y), (100.0, 50.0));
    }

    #[test]
    fn a_windows_screen_stays_in_real_pixels_and_carries_its_scale() {
        for scale in SCALES {
            let s = screen((-2560, 120), (2560, 1440), scale, Units::Pixels);
            assert_eq!(s, (-2560.0, 120.0, 2560.0, 1440.0, scale));
        }
    }

    #[test]
    fn a_mac_screen_is_in_points_by_its_own_scale() {
        // A Retina screen: 2880 real pixels are 1440 points.
        assert_eq!(
            screen((0, 0), (2880, 1800), 2.0, Units::Points),
            (0.0, 0.0, 1440.0, 900.0, 1.0)
        );
        // A plain screen to its left, and a Retina one above: each by its own.
        assert_eq!(
            screen((-1920, 0), (1920, 1080), 1.0, Units::Points),
            (-1920.0, 0.0, 1920.0, 1080.0, 1.0)
        );
        assert_eq!(
            screen((0, -2160), (3840, 2160), 2.0, Units::Points),
            (0.0, -1080.0, 1920.0, 1080.0, 1.0)
        );
        for scale in SCALES {
            let s = screen((0, 0), (2880, 1800), scale, Units::Points);
            assert!(close(s.2, 2880.0 / scale) && close(s.4, 1.0), "at {scale}");
        }
    }

    #[test]
    fn the_pointer_finds_its_screen_among_screens_of_other_scales() {
        // A laptop at 200% (main), a monitor at 100% to its left, and one at
        // 150% above them both.
        let screens = [
            screen((0, 0), (2880, 1800), 2.0, Units::Pixels),
            screen((-1920, 0), (1920, 1080), 1.0, Units::Pixels),
            screen((-1920, -1440), (2560, 1440), 1.5, Units::Pixels),
        ];
        assert_eq!(screen_at(&screens, 1440.0, 10.0).map(|s| s.4), Some(2.0));
        assert_eq!(screen_at(&screens, -1.0, 10.0).map(|s| s.4), Some(1.0));
        assert_eq!(screen_at(&screens, -1920.0, 0.0).map(|s| s.4), Some(1.0));
        assert_eq!(screen_at(&screens, 0.0, -1.0).map(|s| s.4), Some(1.5));
        // An edge belongs to one screen only, and off them all is nowhere.
        assert_eq!(screen_at(&screens, 0.0, 0.0).map(|s| s.4), Some(2.0));
        assert_eq!(screen_at(&screens, 5000.0, 10.0), None);
        assert_eq!(screen_at(&screens, -20000.0, -20000.0), None);
    }

    #[test]
    fn a_window_is_sized_for_the_screen_it_goes_on() {
        // 660 by 290 points: real pixels on Windows, points on a Mac.
        for scale in SCALES {
            let pc = screen((0, 0), (3840, 2160), scale, Units::Pixels);
            let (width, height) = sized((660.0, 290.0), &pc);
            assert_eq!(
                (width, height),
                ((660.0 * scale).round(), (290.0 * scale).round())
            );
            assert_eq!(width.fract(), 0.0);
            let mac = screen((0, 0), (3840, 2160), scale, Units::Points);
            assert_eq!(sized((660.0, 290.0), &mac), (660.0, 290.0));
        }
    }

    #[test]
    fn on_windows_a_window_is_sized_again_after_it_is_moved() {
        // Moving onto a screen of another scale resizes it: the last word
        // on its size must come after the move.
        let pc = steps(Units::Pixels);
        let moved = pc.iter().position(|s| *s == Step::Move).unwrap();
        let sized = pc.iter().rposition(|s| *s == Step::Size).unwrap();
        assert!(sized > moved, "{pc:?}");
        assert_eq!(
            pc.last(),
            Some(&Step::Move),
            "and it ends where it was asked to be"
        );
        assert_eq!(steps(Units::Points), &[Step::Size, Step::Move]);
    }

    /// The laptop at 200% (main) with a monitor at 100% to its left, as
    /// Tauri gives them on each system: on a Mac each screen's place is its
    /// place in points times its own scale.
    const PC: [Monitor; 2] = [((0, 0), (2880, 1800), 2.0), ((-1920, 0), (1920, 1080), 1.0)];
    const MAC: [Monitor; 2] = [((0, 0), (2880, 1800), 2.0), ((-1920, 0), (1920, 1080), 1.0)];

    /// Fails with the island placed in real pixels on a Mac: there Tauri
    /// turned them to points by the scale of the screen the island was last
    /// on, so going from the Retina screen to the plain one put it at half
    /// the distance, on the wrong screen.
    #[test]
    fn the_island_sits_in_the_top_middle_of_each_screen_whatever_the_others_scale() {
        // Windows: 460 points are 920 real pixels at 200%, 460 at 100%.
        let main = screen(PC[0].0, PC[0].1, PC[0].2, Units::Pixels);
        let size = sized((460.0, 120.0), &main);
        assert_eq!(size, (920.0, 240.0));
        assert_eq!(top_middle(size, &main), (980.0, 0.0));
        let left = screen(PC[1].0, PC[1].1, PC[1].2, Units::Pixels);
        let size = sized((460.0, 120.0), &left);
        assert_eq!(size, (460.0, 120.0));
        assert_eq!(top_middle(size, &left), (-1190.0, 0.0));
        // A Mac: points on both, whatever each screen's scale.
        let main = screen(MAC[0].0, MAC[0].1, MAC[0].2, Units::Points);
        let size = sized((460.0, 120.0), &main);
        assert_eq!(size, (460.0, 120.0));
        assert_eq!(top_middle(size, &main), (490.0, 0.0));
        let left = screen(MAC[1].0, MAC[1].1, MAC[1].2, Units::Points);
        assert_eq!(
            top_middle(sized((460.0, 120.0), &left), &left),
            (-1190.0, 0.0)
        );
        // In the middle at every scale: as much room left as right.
        for scale in SCALES {
            for units in [Units::Pixels, Units::Points] {
                let s = screen((-2560, -300), (2560, 1440), scale, units);
                let size = sized((460.0, 120.0), &s);
                let (x, y) = top_middle(size, &s);
                assert_eq!(y, s.1);
                let (before, after) = (x - s.0, s.0 + s.2 - (x + size.0));
                // Whole units on the left; a screen's width in points may
                // end in a fraction (2560 pixels at 300%).
                assert!((before - after).abs() < 2.0, "{units:?} at {scale}");
            }
        }
    }

    #[test]
    fn the_island_aside_sits_above_the_bottom_edge_by_the_screens_own_scale() {
        for scale in SCALES {
            // Windows: the gap of 96 points is in that screen's real pixels.
            let s = screen((-1920, 0), (1920, 1080), scale, Units::Pixels);
            let size = sized((460.0, 200.0), &s);
            let (x, y) = bottom_middle(size, &s, 96.0);
            assert!(
                close(y + size.1 + (96.0 * scale).round(), 1080.0),
                "at {scale}"
            );
            assert_eq!(x, top_middle(size, &s).0);
            // A Mac: points.
            let s = screen((0, 0), (2880, 1800), scale, Units::Points);
            let size = sized((460.0, 200.0), &s);
            let (_, y) = bottom_middle(size, &s, 96.0);
            assert!(close(y + 200.0 + 96.0, 1800.0 / scale), "at {scale}");
        }
    }

    #[test]
    fn the_bubbles_first_place_is_whole_on_the_screen_at_every_scale() {
        for scale in SCALES {
            for units in [Units::Pixels, Units::Points] {
                let s = screen((0, 0), (2880, 1800), scale, units);
                let size = sized((64.0, 64.0), &s);
                let (x, y) = right_edge(size, &s, 16.0);
                assert!(x >= s.0 && x + size.0 <= s.0 + s.2, "{units:?} at {scale}");
                assert!(y >= s.1 && y + size.1 <= s.1 + s.3, "{units:?} at {scale}");
                // 16 points from the right edge, in that screen's units.
                assert!(close(s.0 + s.2 - (x + size.0), (16.0 * s.4).round()));
            }
        }
    }

    #[test]
    fn the_glow_covers_its_screen_but_for_one_unit() {
        let s = screen((-1920, 0), (1920, 1080), 1.0, Units::Pixels);
        assert_eq!(covering(&s, 1.0), ((-1920.0, 0.0), (1920.0, 1079.0)));
        let s = screen((0, 0), (2880, 1800), 2.0, Units::Points);
        assert_eq!(covering(&s, 1.0), ((0.0, 0.0), (1440.0, 899.0)));
        assert_eq!(covering(&(0.0, 0.0, 10.0, 0.5, 1.0), 1.0).1, (10.0, 1.0));
    }

    /// Fails with the bubble put back in real pixels on a Mac: a place kept
    /// on the plain screen (-1000 points) was divided by the Retina screen's
    /// 2, where the new window is made, and the bubble came back 500 points
    /// from where it was left.
    #[test]
    fn a_kept_place_comes_back_on_the_screen_it_was_left_on() {
        // Windows: real pixels, the same number back.
        assert_eq!(
            kept_place((-1000, 300), &PC, Units::Pixels),
            Some((-1000.0, 300.0))
        );
        assert_eq!(
            kept_place((2000, 900), &PC, Units::Pixels),
            Some((2000.0, 900.0))
        );
        // A Mac: by the scale of the screen it was on, not of any other.
        assert_eq!(
            kept_place((-1000, 300), &MAC, Units::Points),
            Some((-1000.0, 300.0))
        );
        assert_eq!(
            kept_place((2000, 900), &MAC, Units::Points),
            Some((1000.0, 450.0))
        );
        // An edge belongs to one screen.
        assert_eq!(kept_place((0, 0), &MAC, Units::Points), Some((0.0, 0.0)));
        assert_eq!(kept_place((-1, 0), &MAC, Units::Points), Some((-1.0, 0.0)));
    }

    #[test]
    fn a_place_kept_on_a_screen_that_is_gone_is_not_gone_back_to() {
        // The monitor on the left was unplugged.
        let alone = [PC[0]];
        for units in [Units::Pixels, Units::Points] {
            assert_eq!(kept_place((-1000, 300), &alone, units), None);
            assert_eq!(kept_place((-20000, -20000), &PC, units), None);
            assert_eq!(kept_place((100, 100), &[], units), None);
        }
    }

    #[test]
    fn a_new_document_window_steps_away_by_the_scale_of_the_screen_it_is_on() {
        for scale in SCALES {
            // Windows: 28 points in that screen's real pixels.
            let step = (28.0 * scale).round();
            assert_eq!(
                stepped((-1900, 40), scale, Units::Pixels, 28.0),
                (-1900.0 + step, 40.0 + step)
            );
            // A Mac: the place back in points first, then 28 points.
            let (x, y) = stepped((-1900, 40), scale, Units::Points, 28.0);
            assert!(close(x, -1900.0 / scale + 28.0) && close(y, 40.0 / scale + 28.0));
        }
        // A scale that cannot be right is taken as none.
        assert_eq!(stepped((10, 10), 0.0, Units::Points, 28.0), (38.0, 38.0));
        assert_eq!(
            stepped((10, 10), f64::NAN, Units::Pixels, 28.0),
            (38.0, 38.0)
        );
    }
}
