//! The system's own Liquid Glass in an editor window (macOS 26 and later).
//!
//! Two things are asked of the system here. The window's light or dark side
//! follows the look, so the system draws its toolbar, title and glass to
//! match. And the side panels are Apple's glass: an `NSGlassEffectView` with
//! rounded corners is laid under the web view exactly where the page says a
//! panel stands, and the page stops painting a ground there, so the panel seen
//! is the system's material itself and not a drawing of it.
//!
//! (A first trial laid one sheet of glass under the whole window. On screen
//! that is a frosted window, not Liquid Glass, and the owner refused it,
//! 2026-11-21: it is gone.)
//!
//! Only AppKit's documented messages are sent to the glass views and the
//! window. The one thing asked of the web view is that it stops painting its
//! own ground (`drawsBackground`), which is what Tauri does for its
//! transparent windows (the ring, Ask ZOOD's island).
use serde::Deserialize;
use tauri::{Runtime, WebviewWindow};

/// Does this system have Liquid Glass at all?
#[tauri::command]
pub fn glass_native_supported() -> bool {
    system::supported()
}

/// Holds the window to the look's dark or light side (`None` follows the
/// system). Answers whether this system has the glass.
#[tauri::command]
pub fn glass_native_set<R: Runtime>(
    window: WebviewWindow<R>,
    dark: Option<bool>,
) -> Result<bool, String> {
    if !system::supported() {
        return Ok(false);
    }
    system::set_side(&window, dark)?;
    Ok(true)
}

/// One panel of glass, in the page's own points from the window's top left.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Panel {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    /// Held to the window's right edge while the window is resized.
    #[serde(default)]
    pub right: bool,
}

/// The most panels a window is given: the page has three at most.
const MOST_PANELS: usize = 8;

/// Lays the system's glass where the page's side panels stand, and takes away
/// what is no longer asked for. `ground` is the window's own colour (sRGB,
/// 0 to 1), seen around the panels. Answers whether the glass is there.
#[tauri::command]
pub fn glass_panels<R: Runtime>(
    window: WebviewWindow<R>,
    panels: Vec<Panel>,
    ground: Option<[f64; 3]>,
) -> Result<bool, String> {
    if !system::supported() {
        return Ok(false);
    }
    let sound = |p: &Panel| {
        [p.x, p.y, p.width, p.height, p.radius]
            .iter()
            .all(|v| v.is_finite())
            && p.width > 0.0
            && p.height > 0.0
            && p.radius >= 0.0
    };
    let panels: Vec<Panel> = panels.into_iter().filter(sound).take(MOST_PANELS).collect();
    let ground = ground.filter(|g| g.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
    let label = window.label().to_string();
    let count = panels.len();
    system::set_panels(&window, panels, ground)?;
    crate::core_bridge::debug_log(format!("glass: {label}: {count} panels"));
    Ok(true)
}

#[cfg(target_os = "macos")]
mod system {
    use super::Panel;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use tauri::{Runtime, WebviewWindow};

    /// NSViewHeightSizable.
    const TALL: usize = 16;
    /// NSViewMinXMargin: the room on the left gives, so the view keeps to the right.
    const KEEPS_RIGHT: usize = 1;
    /// NSWindowBelow, NSWindowAbove.
    const BELOW: isize = -1;
    const ABOVE: isize = 1;
    /// NSVisualEffectMaterialSidebar, NSVisualEffectBlendingModeBehindWindow.
    const SIDEBAR: isize = 7;
    const BEHIND_WINDOW: isize = 0;
    /// The room a panel keeps from the window's edges, as the page lays it.
    const GAP: f64 = 8.0;
    /// What marks a ground of ours among the window's views.
    const BACKDROP: &str = "zood.glass.backdrop";

    fn glass_class() -> Option<&'static AnyClass> {
        AnyClass::get(c"NSGlassEffectView")
    }

    pub fn supported() -> bool {
        glass_class().is_some()
    }

    pub fn set_side<R: Runtime>(
        window: &WebviewWindow<R>,
        dark: Option<bool>,
    ) -> Result<(), String> {
        // `with_webview` runs on the main thread, where AppKit must be used.
        window
            .with_webview(move |webview| {
                let ns_window: *mut AnyObject = webview.ns_window().cast();
                // SAFETY: the window's own NSWindow, alive for this call on
                // the main thread, nil-checked.
                unsafe {
                    if let Some(ns_window) = ns_window.as_ref() {
                        side(ns_window, dark);
                    }
                }
            })
            .map_err(|e| format!("E_GLASS: {e}"))
    }

    pub fn set_panels<R: Runtime>(
        window: &WebviewWindow<R>,
        panels: Vec<Panel>,
        ground: Option<[f64; 3]>,
    ) -> Result<(), String> {
        window
            .with_webview(move |webview| {
                let web: *mut AnyObject = webview.inner().cast();
                let ns_window: *mut AnyObject = webview.ns_window().cast();
                // SAFETY: the window's own WKWebView and NSWindow, alive for
                // this call on the main thread; both are nil-checked.
                unsafe {
                    if let (Some(web), Some(ns_window)) = (web.as_ref(), ns_window.as_ref()) {
                        lay(ns_window, web, &panels, ground);
                    }
                }
            })
            .map_err(|e| format!("E_GLASS: {e}"))
    }

    /// The look's light or dark side is the window's too, whatever the Mac
    /// itself is set to: the system draws its glass, the title and the
    /// toolbar's buttons by the window's appearance.
    ///
    /// SAFETY: `window` is a live NSWindow; called on the main thread.
    unsafe fn side(window: &AnyObject, dark: Option<bool>) {
        let appearance: Option<Retained<AnyObject>> = match dark {
            Some(dark) => {
                let name = NSString::from_str(if dark {
                    "NSAppearanceNameDarkAqua"
                } else {
                    "NSAppearanceNameAqua"
                });
                msg_send![class!(NSAppearance), appearanceNamed: &*name]
            }
            None => None,
        };
        let _: () = msg_send![window, setAppearance: appearance.as_deref()];
    }

    /// SAFETY: `window` is a live NSWindow and `web` its WKWebView; called on
    /// the main thread.
    unsafe fn lay(window: &AnyObject, web: &AnyObject, panels: &[Panel], ground: Option<[f64; 3]>) {
        let Some(glass) = glass_class() else { return };
        let content: Option<Retained<AnyObject>> = msg_send![window, contentView];
        let Some(content) = content else { return };

        // The glass this window already has, and the grounds laid for it.
        let mut has: Vec<Retained<AnyObject>> = Vec::new();
        let mut grounds: Vec<Retained<AnyObject>> = Vec::new();
        let mark = NSString::from_str(BACKDROP);
        let subviews: Option<Retained<AnyObject>> = msg_send![&*content, subviews];
        if let Some(subviews) = subviews {
            let count: usize = msg_send![&*subviews, count];
            for index in 0..count {
                let view: Retained<AnyObject> = msg_send![&*subviews, objectAtIndex: index];
                let is_glass: bool = msg_send![&*view, isKindOfClass: glass];
                if is_glass {
                    has.push(view);
                    continue;
                }
                let name: Option<Retained<NSString>> = msg_send![&*view, identifier];
                if name.is_some_and(|name| name.isEqualToString(&mark)) {
                    grounds.push(view);
                }
            }
        }

        // With panels under it the web view must not paint its own ground;
        // the window stays solid, in the page's own colour.
        let on = !panels.is_empty();
        let draws: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: !on];
        let key = NSString::from_str("drawsBackground");
        let _: () = msg_send![web, setValue: &*draws, forKey: &*key];
        let colour: Retained<AnyObject> = match ground {
            Some([r, g, b]) if on => msg_send![
                class!(NSColor),
                colorWithSRGBRed: r,
                green: g,
                blue: b,
                alpha: 1.0f64
            ],
            _ => msg_send![class!(NSColor), windowBackgroundColor],
        };
        let _: () = msg_send![window, setBackgroundColor: &*colour];

        let bounds: NSRect = msg_send![&*content, bounds];
        let flipped: bool = msg_send![&*content, isFlipped];
        for (index, panel) in panels.iter().enumerate() {
            let upright = |y: f64, height: f64| {
                if flipped {
                    y
                } else {
                    bounds.size.height - y - height
                }
            };
            let mask = if panel.right {
                TALL | KEEPS_RIGHT
            } else {
                TALL
            };

            // Under the panel, down the whole side of the window: the ground
            // a Finder side bar stands on, which takes its colour from what
            // is behind the window. The glass bends and tints that; over a
            // flat colour it would only be a pale card.
            let (left, width) = if panel.right {
                let left = (panel.x - GAP).max(0.0);
                (left, (bounds.size.width - left).max(0.0))
            } else {
                (0.0, panel.x + panel.width + GAP)
            };
            let column = NSRect::new(
                NSPoint::new(left, 0.0),
                NSSize::new(width, bounds.size.height),
            );
            let backdrop: Retained<AnyObject> = match grounds.get(index) {
                Some(view) => view.clone(),
                None => {
                    let view: Retained<AnyObject> = msg_send![class!(NSVisualEffectView), new];
                    let _: () = msg_send![&*view, setIdentifier: &*mark];
                    let _: () = msg_send![&*view, setMaterial: SIDEBAR];
                    let _: () = msg_send![&*view, setBlendingMode: BEHIND_WINDOW];
                    let _: () = msg_send![
                        &*content,
                        addSubview: &*view,
                        positioned: BELOW,
                        relativeTo: None::<&AnyObject>
                    ];
                    view
                }
            };
            let _: () = msg_send![&*backdrop, setFrame: column];
            let _: () = msg_send![&*backdrop, setAutoresizingMask: mask];

            let frame = NSRect::new(
                NSPoint::new(panel.x, upright(panel.y, panel.height)),
                NSSize::new(panel.width, panel.height),
            );
            let view: Retained<AnyObject> = match has.get(index) {
                Some(view) => view.clone(),
                None => {
                    // Over its ground, under the web view.
                    let view: Retained<AnyObject> = msg_send![glass, new];
                    let _: () = msg_send![
                        &*content,
                        addSubview: &*view,
                        positioned: ABOVE,
                        relativeTo: &*backdrop
                    ];
                    view
                }
            };
            let _: () = msg_send![&*view, setFrame: frame];
            let _: () = msg_send![&*view, setCornerRadius: panel.radius];
            let _: () = msg_send![&*view, setAutoresizingMask: mask];
        }
        for view in has.iter().skip(panels.len()) {
            let _: () = msg_send![&**view, removeFromSuperview];
        }
        for view in grounds.iter().skip(panels.len()) {
            let _: () = msg_send![&**view, removeFromSuperview];
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use super::Panel;
    use tauri::{Runtime, WebviewWindow};

    pub fn supported() -> bool {
        false
    }

    pub fn set_side<R: Runtime>(
        _window: &WebviewWindow<R>,
        _dark: Option<bool>,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn set_panels<R: Runtime>(
        _window: &WebviewWindow<R>,
        _panels: Vec<Panel>,
        _ground: Option<[f64; 3]>,
    ) -> Result<(), String> {
        Ok(())
    }
}
