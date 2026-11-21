//! The system's own Liquid Glass behind an editor window (macOS 26 and later).
//!
//! The Liquid Glass look asks for it; the answer says whether the window now
//! has it, and the interface clears its bars and its side bar only then. It
//! is AppKit's `NSGlassEffectView`, laid under the web view over the whole
//! window, so what shows through the bars is the system's material itself and
//! not a drawing of it. On an older macOS, on Windows and on Linux there is no
//! such material: the answer is no and the look stays as it was.
//!
//! Only AppKit's documented messages are sent to the glass view and the
//! window. The one thing asked of the web view is that it stops painting its
//! own ground (`drawsBackground`), which is what Tauri does for its
//! transparent windows (the ring, Ask ZOOD's island).
use tauri::{Runtime, WebviewWindow};

/// Does this system have Liquid Glass at all?
#[tauri::command]
pub fn glass_native_supported() -> bool {
    system::supported()
}

/// Puts the system's glass behind this window, or takes it away.
///
/// `dark` holds the glass to the look's dark or light side when the person
/// chose one; `None` follows the system. Answers whether the window has the
/// glass now.
#[tauri::command]
pub fn glass_native_set<R: Runtime>(
    window: WebviewWindow<R>,
    on: bool,
    dark: Option<bool>,
) -> Result<bool, String> {
    let label = window.label().to_string();
    // A trial's own switch: with WARRAQ_GLASS_FORCE set the glass is laid
    // whatever the interface asked, so it can be checked on a Mac without
    // touching the person's settings. Never set in an ordinary run.
    let on = on || std::env::var_os("WARRAQ_GLASS_FORCE").is_some();
    if !system::supported() {
        crate::core_bridge::debug_log(format!("glass: {label}: this system has no glass"));
        return Ok(false);
    }
    system::set(&window, on, dark)?;
    crate::core_bridge::debug_log(format!("glass: {label}: on={on} dark={dark:?}"));
    Ok(on)
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSRect, NSString};
    use tauri::{Runtime, WebviewWindow};

    /// NSViewWidthSizable | NSViewHeightSizable.
    const FILLS: usize = 2 | 16;
    /// NSWindowBelow.
    const BELOW: isize = -1;

    fn glass_class() -> Option<&'static AnyClass> {
        AnyClass::get(c"NSGlassEffectView")
    }

    pub fn supported() -> bool {
        glass_class().is_some()
    }

    pub fn set<R: Runtime>(
        window: &WebviewWindow<R>,
        on: bool,
        dark: Option<bool>,
    ) -> Result<(), String> {
        // `with_webview` runs on the main thread, where AppKit must be used.
        window
            .with_webview(move |webview| {
                let web: *mut AnyObject = webview.inner().cast();
                let ns_window: *mut AnyObject = webview.ns_window().cast();
                // SAFETY: the window's own WKWebView and NSWindow, alive for
                // this call on the main thread; both are nil-checked.
                unsafe {
                    if let (Some(web), Some(ns_window)) = (web.as_ref(), ns_window.as_ref()) {
                        apply(ns_window, web, on, dark);
                    }
                }
            })
            .map_err(|e| format!("E_GLASS: {e}"))
    }

    /// SAFETY: `window` is a live NSWindow and `web` its WKWebView; called on
    /// the main thread.
    unsafe fn apply(window: &AnyObject, web: &AnyObject, on: bool, dark: Option<bool>) {
        let Some(glass) = glass_class() else { return };
        let content: Option<Retained<AnyObject>> = msg_send![window, contentView];
        let Some(content) = content else { return };

        // The glass this window already has, if any.
        let mut has: Option<Retained<AnyObject>> = None;
        let subviews: Option<Retained<AnyObject>> = msg_send![&*content, subviews];
        if let Some(subviews) = subviews {
            let count: usize = msg_send![&*subviews, count];
            for index in 0..count {
                let view: Retained<AnyObject> = msg_send![&*subviews, objectAtIndex: index];
                let is_glass: bool = msg_send![&*view, isKindOfClass: glass];
                if is_glass {
                    has = Some(view);
                    break;
                }
            }
        }

        // The look's light or dark side is the window's too, whatever the Mac
        // itself is set to: the system draws its glass, the title and the
        // toolbar's buttons by the window's appearance.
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

        // The web view paints its own ground unless told not to.
        let draws: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: !on];
        let key = NSString::from_str("drawsBackground");
        let _: () = msg_send![web, setValue: &*draws, forKey: &*key];

        let ground: Retained<AnyObject> = if on {
            msg_send![class!(NSColor), clearColor]
        } else {
            msg_send![class!(NSColor), windowBackgroundColor]
        };
        let _: () = msg_send![window, setOpaque: !on];
        let _: () = msg_send![window, setBackgroundColor: &*ground];

        crate::core_bridge::debug_log(format!(
            "glass: applying on={on}, the window had glass already: {}",
            has.is_some()
        ));
        match (on, has) {
            (true, None) => {
                let bounds: NSRect = msg_send![&*content, bounds];
                let view: Retained<AnyObject> = msg_send![glass, new];
                let _: () = msg_send![&*view, setFrame: bounds];
                let _: () = msg_send![&*view, setAutoresizingMask: FILLS];
                let _: () = msg_send![
                    &*content,
                    addSubview: &*view,
                    positioned: BELOW,
                    relativeTo: None::<&AnyObject>
                ];
            }
            (false, Some(view)) => {
                let _: () = msg_send![&*view, removeFromSuperview];
            }
            _ => {}
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use tauri::{Runtime, WebviewWindow};

    pub fn supported() -> bool {
        false
    }

    pub fn set<R: Runtime>(
        _window: &WebviewWindow<R>,
        _on: bool,
        _dark: Option<bool>,
    ) -> Result<(), String> {
        Ok(())
    }
}
