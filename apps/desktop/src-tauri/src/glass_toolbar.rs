//! A proof, for a trial only: the system's own toolbar on an editor window
//! (macOS 26 and later), whose buttons are Apple's Liquid Glass floating over
//! the document.
//!
//! Made only when `WARRAQ_GLASS_TOOLBAR` is set, which no ordinary run does.
//! Each button sends the id of an item the menu bar already has
//! (`menu.rs`), so the page runs the same command as the menu would.
use tauri::{Runtime, WebviewWindow};

/// Puts the system's toolbar on this window, when the trial asks for it and
/// the system has Liquid Glass. Answers whether the window has it.
#[tauri::command]
pub fn glass_toolbar_set<R: Runtime>(window: WebviewWindow<R>) -> Result<bool, String> {
    if std::env::var_os("WARRAQ_GLASS_TOOLBAR").is_none() {
        return Ok(false);
    }
    system::set(&window)
}

#[cfg(target_os = "macos")]
mod system {
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, NSObject};
    use objc2::{class, define_class, msg_send, sel, AllocAnyThread};
    use objc2_foundation::{NSArray, NSString};
    use tauri::{Emitter, Runtime, WebviewWindow};

    type Handler = Box<dyn Fn(&str) + Send + Sync>;
    static HANDLER: OnceLock<Handler> = OnceLock::new();

    /// The buttons: a menu item's id and the system symbol drawn for it.
    const BUTTONS: [(&str, &str); 5] = [
        ("left-pane", "sidebar.leading"),
        ("zoom-out", "minus.magnifyingglass"),
        ("zoom-in", "plus.magnifyingglass"),
        ("find", "magnifyingglass"),
        ("right-pane", "sidebar.trailing"),
    ];
    const FLEXIBLE_SPACE: &str = "NSToolbarFlexibleSpaceItem";
    /// NSToolbarDisplayModeIconOnly.
    const ICONS_ONLY: usize = 2;
    /// NSWindowToolbarStyleUnified.
    const UNIFIED: isize = 3;

    /// Answers whether the window has the system's toolbar now.
    pub fn set<R: Runtime>(window: &WebviewWindow<R>) -> Result<bool, String> {
        if AnyClass::get(c"NSGlassEffectView").is_none() {
            return Ok(false);
        }
        let target = window.clone();
        let _ = HANDLER.set(Box::new(move |id| {
            let _ = target.emit_to(target.label(), crate::menu::MENU_EVENT, id);
        }));
        window
            .with_webview(|webview| install(webview.ns_window().cast()))
            .map_err(|e| format!("E_GLASS: {e}"))?;
        crate::core_bridge::debug_log(format!(
            "glass: {}: the system toolbar is on",
            window.label()
        ));
        Ok(true)
    }

    fn identifiers() -> Retained<NSArray<NSString>> {
        let mut all: Vec<Retained<NSString>> = Vec::new();
        for (index, (id, _)) in BUTTONS.iter().enumerate() {
            if index == 1 {
                all.push(NSString::from_str(FLEXIBLE_SPACE));
            }
            if index == BUTTONS.len() - 1 {
                all.push(NSString::from_str(FLEXIBLE_SPACE));
            }
            all.push(NSString::from_str(id));
        }
        NSArray::from_retained_slice(&all)
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "WarraqGlassToolbar"]
        struct ToolbarOwner;

        impl ToolbarOwner {
            #[unsafe(method_id(toolbarDefaultItemIdentifiers:))]
            fn default_items(&self, _toolbar: &AnyObject) -> Retained<NSArray<NSString>> {
                identifiers()
            }

            #[unsafe(method_id(toolbarAllowedItemIdentifiers:))]
            fn allowed_items(&self, _toolbar: &AnyObject) -> Retained<NSArray<NSString>> {
                identifiers()
            }

            #[unsafe(method_id(toolbar:itemForItemIdentifier:willBeInsertedIntoToolbar:))]
            fn item(
                &self,
                _toolbar: &AnyObject,
                identifier: &NSString,
                _inserted: bool,
            ) -> Option<Retained<AnyObject>> {
                make_item(self, identifier)
            }

            #[unsafe(method(pressed:))]
            fn pressed(&self, sender: &AnyObject) {
                // Nothing may unwind into Objective-C: a failure just does nothing.
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    // SAFETY: the sender is the NSToolbarItem that was pressed.
                    let id: Option<Retained<NSString>> = unsafe { msg_send![sender, itemIdentifier] };
                    if let (Some(id), Some(handler)) = (id, HANDLER.get()) {
                        handler(&id.to_string());
                    }
                }));
            }
        }
    );

    fn make_item(owner: &ToolbarOwner, identifier: &NSString) -> Option<Retained<AnyObject>> {
        let name = identifier.to_string();
        let (_, symbol) = BUTTONS.iter().find(|(id, _)| *id == name)?;
        // SAFETY: NSToolbarItem's and NSImage's documented messages; an item
        // may have no image, so a missing symbol leaves it without one.
        unsafe {
            let item: Retained<AnyObject> = msg_send![
                msg_send![class!(NSToolbarItem), alloc],
                initWithItemIdentifier: identifier
            ];
            let symbol = NSString::from_str(symbol);
            let image: Option<Retained<AnyObject>> = msg_send![
                class!(NSImage),
                imageWithSystemSymbolName: &*symbol,
                accessibilityDescription: identifier
            ];
            let _: () = msg_send![&*item, setImage: image.as_deref()];
            let _: () = msg_send![&*item, setLabel: identifier];
            let _: () = msg_send![&*item, setBordered: true];
            let _: () = msg_send![&*item, setTarget: owner];
            let _: () = msg_send![&*item, setAction: sel!(pressed:)];
            Some(item)
        }
    }

    /// Called on the main thread with the window's NSWindow.
    fn install(window: *mut AnyObject) {
        // SAFETY: a live NSWindow on the main thread, nil-checked; NSToolbar's
        // documented messages. The owner is kept for the app's life, as the
        // toolbar only holds it weakly.
        unsafe {
            let Some(window) = window.as_ref() else {
                return;
            };
            let has: Option<Retained<AnyObject>> = msg_send![window, toolbar];
            if has.is_some() {
                return;
            }
            let owner: Retained<ToolbarOwner> = msg_send![ToolbarOwner::alloc(), init];
            let name = NSString::from_str("zood.glass.trial");
            let toolbar: Retained<AnyObject> =
                msg_send![msg_send![class!(NSToolbar), alloc], initWithIdentifier: &*name];
            let _: () = msg_send![&*toolbar, setDelegate: &*owner];
            let _: () = msg_send![&*toolbar, setDisplayMode: ICONS_ONLY];
            let _: () = msg_send![window, setToolbar: &*toolbar];
            let _: () = msg_send![window, setToolbarStyle: UNIFIED];
            std::mem::forget(owner);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use tauri::{Runtime, WebviewWindow};

    pub fn set<R: Runtime>(_window: &WebviewWindow<R>) -> Result<bool, String> {
        Ok(false)
    }
}
