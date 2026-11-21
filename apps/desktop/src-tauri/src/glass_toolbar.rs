//! The system's own toolbar on an editor window (macOS 26 and later), whose
//! buttons are Apple's Liquid Glass floating over the document.
//!
//! It belongs to the Liquid Glass look: the page says when that look is the
//! person's choice ([`glass_look`]), the host remembers it, and each editor
//! window made after that gets the toolbar. A window keeps what it was made
//! with, since the place of its own buttons is settled when it is made. The
//! page hands over a model of its top bar on every change, as
//! it does for the menu bar (`menu.rs`): the buttons, their state, the menus
//! under them, and the window's title. The toolbar is rebuilt only when the
//! set of buttons changes and is otherwise updated in place. A button pressed
//! here goes back to the page as [`TOOLBAR_EVENT`] with its id.
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

/// Emitted to the window when one of its toolbar's items is chosen.
pub const TOOLBAR_EVENT: &str = "warraq://toolbar";

/// One line of a menu under a toolbar button.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Choice {
    pub id: String,
    pub label: String,
    pub enabled: bool,
    pub checked: bool,
    pub separator_before: bool,
}

/// One item of the toolbar: `button`, `menu`, `flex`, `space`, `gap` (an
/// empty stretch `width` points wide) or `label` (words alone, the window's
/// name when it cannot stand where the system puts it).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub id: String,
    pub kind: String,
    /// The system symbol drawn on it; empty for none.
    pub symbol: String,
    /// What it does, for the tooltip and for VoiceOver.
    pub label: String,
    /// Words shown on the button itself ("3 / 12", "125%"); empty for none.
    pub title: String,
    pub enabled: bool,
    /// A toggle that is on.
    pub on: bool,
    pub choices: Vec<Choice>,
    /// A `gap`'s width in points.
    pub width: f64,
}

/// The whole top bar, as the page sees it now.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Model {
    pub items: Vec<Item>,
    pub title: String,
    pub subtitle: String,
    /// The system's own title is not shown: a side panel stands where it
    /// would be, and a `label` item carries the name instead.
    pub hide_title: bool,
}

/// The editor windows made with the system's toolbar, by label.
static WITH_TOOLBAR: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Where the choice of the look is kept between runs: a file that is there
/// while Liquid Glass is the look.
const LOOK_FILE: &str = "glass-look";

fn look_file<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(LOOK_FILE))
}

/// Is Liquid Glass the look now, on a system that has Apple's glass?
/// (`WARRAQ_GLASS_TOOLBAR` says yes for a test run, whatever the look.)
fn wanted<R: Runtime>(app: &AppHandle<R>) -> bool {
    system::supported()
        && (std::env::var_os("WARRAQ_GLASS_TOOLBAR").is_some()
            || look_file(app).is_some_and(|file| file.is_file()))
}

fn has_toolbar(label: &str) -> bool {
    WITH_TOOLBAR
        .lock()
        .ok()
        .and_then(|set| set.as_ref().map(|set| set.contains(label)))
        .unwrap_or(false)
}

/// Whether this window was made with the system's toolbar.
#[tauri::command]
pub fn glass_toolbar_available<R: Runtime>(window: WebviewWindow<R>) -> bool {
    has_toolbar(window.label())
}

/// The page's word on the look: `on` while Liquid Glass is the person's
/// choice (and they have not asked for less transparency). Remembered for the
/// windows made from now on. Answers whether an editor window that is open
/// still stands the other way, so the page can say so.
#[tauri::command]
pub fn glass_look<R: Runtime>(app: AppHandle<R>, on: bool) -> Result<bool, String> {
    if !system::supported() {
        return Ok(false);
    }
    let file = look_file(&app).ok_or("E_GLASS: no place for the look")?;
    if on {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("E_GLASS: {e}"))?;
        }
        std::fs::write(&file, b"on").map_err(|e| format!("E_GLASS: {e}"))?;
    } else if file.is_file() {
        std::fs::remove_file(&file).map_err(|e| format!("E_GLASS: {e}"))?;
    }
    let wanted = wanted(&app);
    Ok(app
        .webview_windows()
        .keys()
        .any(|label| crate::doc_window::is_editor(label) && has_toolbar(label) != wanted))
}

/// An editor window about to be made: with the system's toolbar its strip is
/// taller, and the window's buttons stand at that strip's middle, where the
/// system itself puts them. (The configured place is for the page's own, lower
/// strip; held to it under the system's toolbar the buttons rode on the
/// window's top edge.)
pub fn place_window_buttons<R: Runtime>(
    app: &AppHandle<R>,
    config: &mut tauri::utils::config::WindowConfig,
) {
    let Ok(mut with) = WITH_TOOLBAR.lock() else {
        return;
    };
    let with = with.get_or_insert_with(HashSet::new);
    if wanted(app) {
        config.traffic_light_position = Some(tauri::utils::config::LogicalPosition {
            x: BUTTONS_X,
            y: BUTTONS_Y,
        });
        with.insert(config.label.clone());
    } else {
        with.remove(&config.label);
    }
}

/// Where the window's buttons stand under the system's toolbar: the strip is
/// 52 points tall and the buttons 14, and the inset is measured so that the
/// two together make the strip's height.
const BUTTONS_X: f64 = 20.0;
const BUTTONS_Y: f64 = 38.0;

/// Shows this model in the window's toolbar. Answers whether the window has
/// the system's toolbar.
#[tauri::command]
pub fn glass_toolbar_model<R: Runtime>(
    window: WebviewWindow<R>,
    model: Model,
) -> Result<bool, String> {
    if !has_toolbar(window.label()) {
        return Ok(false);
    }
    system::set(&window, model)?;
    Ok(true)
}

/// A trial's own tour (WARRAQ_DEBUG and WARRAQ_GLASS_TOUR both set, never in an
/// ordinary run): the steps the page walks by itself, so the toolbar, the
/// panels, dark, Arabic and Home can be checked by picture on a Mac where
/// nobody may press anything.
#[tauri::command]
pub fn glass_tour() -> Option<String> {
    std::env::var_os("WARRAQ_DEBUG")?;
    std::env::var("WARRAQ_GLASS_TOUR").ok()
}

/// A tour's step: presses the toolbar item, or chooses the menu entry, of this
/// id, by the same message a click sends. Answers whether it was found.
#[tauri::command(async)]
pub fn glass_tour_press<R: Runtime>(window: WebviewWindow<R>, id: String) -> Result<bool, String> {
    if glass_tour().is_none() {
        return Ok(false);
    }
    system::press(&window, id)
}

/// A tour's step: a line in the log that says a picture is due now.
#[tauri::command]
pub fn glass_tour_mark(name: String) {
    if glass_tour().is_none() {
        return;
    }
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(40)
        .collect();
    crate::core_bridge::debug_log(format!("tour: {name}"));
}

/// A tour's step: the window at this size, in points.
#[tauri::command]
pub fn glass_tour_size<R: Runtime>(
    window: WebviewWindow<R>,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if glass_tour().is_none() || !width.is_finite() || !height.is_finite() {
        return Ok(());
    }
    window
        .set_size(tauri::LogicalSize::new(
            width.clamp(480.0, 4000.0),
            height.clamp(360.0, 3000.0),
        ))
        .map_err(|e| format!("E_GLASS: {e}"))
}

#[cfg(target_os = "macos")]
mod system {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, NSObject, Sel};
    use objc2::{class, define_class, msg_send, sel, AllocAnyThread, DefinedClass};
    use objc2_foundation::{NSArray, NSString};
    use tauri::{Emitter, Runtime, WebviewWindow};

    use super::{Item, Model, TOOLBAR_EVENT};

    type Handler = Box<dyn Fn(&str) + Send + Sync>;

    /// Each editor window's model and the way back to its page, by label.
    static MODELS: Mutex<Option<HashMap<String, Model>>> = Mutex::new(None);
    static HANDLERS: Mutex<Option<HashMap<String, Handler>>> = Mutex::new(None);

    const FLEXIBLE_SPACE: &str = "NSToolbarFlexibleSpaceItem";
    const SPACE: &str = "NSToolbarSpaceItem";
    /// NSToolbarDisplayModeIconOnly.
    const ICONS_ONLY: usize = 2;
    /// NSWindowToolbarStyleUnified.
    const UNIFIED: isize = 3;
    /// NSWindowTitleVisible.
    const TITLE_VISIBLE: isize = 0;
    const TITLE_HIDDEN: isize = 1;
    /// NSFontWeightSemibold, NSLineBreakByTruncatingTail, and the most room a name takes.
    const SEMIBOLD: f64 = 0.3;
    const TRUNCATE_TAIL: usize = 4;
    const NAME_MOST: f64 = 260.0;
    /// NSLayoutAttributeWidth.
    const WIDTH: isize = 7;
    /// NSToolbarItemStylePlain and NSToolbarItemStyleProminent.
    const PLAIN: isize = 0;
    const PROMINENT: isize = 1;
    /// NSControlStateValueOff and On.
    const OFF: isize = 0;
    const ON: isize = 1;

    pub fn supported() -> bool {
        AnyClass::get(c"NSGlassEffectView").is_some()
    }

    fn model_of(label: &str) -> Option<Model> {
        MODELS.lock().ok()?.as_ref()?.get(label).cloned()
    }

    fn send(label: &str, id: &str) {
        if let Ok(handlers) = HANDLERS.lock() {
            if let Some(handler) = handlers.as_ref().and_then(|all| all.get(label)) {
                handler(id);
            }
        }
    }

    pub fn set<R: Runtime>(window: &WebviewWindow<R>, model: Model) -> Result<(), String> {
        let label = window.label().to_string();
        if let Ok(mut handlers) = HANDLERS.lock() {
            let target = window.clone();
            handlers
                .get_or_insert_with(HashMap::new)
                .entry(label.clone())
                .or_insert_with(|| {
                    Box::new(move |id| {
                        let _ = target.emit_to(target.label(), TOOLBAR_EVENT, id);
                    })
                });
        }
        if let Ok(mut models) = MODELS.lock() {
            models
                .get_or_insert_with(HashMap::new)
                .insert(label.clone(), model);
        }
        window
            .with_webview(move |webview| apply(webview.ns_window().cast(), &label))
            .map_err(|e| format!("E_GLASS: {e}"))
    }

    pub fn press<R: Runtime>(window: &WebviewWindow<R>, id: String) -> Result<bool, String> {
        let (tell, heard) = std::sync::mpsc::channel();
        window
            .with_webview(move |webview| {
                let found = press_in(webview.ns_window().cast(), &id);
                let _ = tell.send(found);
            })
            .map_err(|e| format!("E_GLASS: {e}"))?;
        Ok(heard
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap_or(false))
    }

    /// Called on the main thread with the window's NSWindow.
    fn press_in(window: *mut AnyObject, id: &str) -> bool {
        // SAFETY: a live NSWindow on the main thread, nil-checked; NSToolbar's,
        // NSMenu's and NSApplication's documented messages.
        unsafe {
            let Some(window) = window.as_ref() else {
                return false;
            };
            let toolbar: Option<Retained<AnyObject>> = msg_send![window, toolbar];
            let Some(toolbar) = toolbar else { return false };
            let items: Retained<AnyObject> = msg_send![&*toolbar, items];
            let count: usize = msg_send![&*items, count];
            for index in 0..count {
                let item: Retained<AnyObject> = msg_send![&*items, objectAtIndex: index];
                let name: Retained<NSString> = msg_send![&*item, itemIdentifier];
                if name.to_string() == id {
                    let action: Option<Sel> = msg_send![&*item, action];
                    let target: Option<Retained<AnyObject>> = msg_send![&*item, target];
                    let (Some(action), Some(target)) = (action, target) else {
                        return false;
                    };
                    let app: Retained<AnyObject> =
                        msg_send![class!(NSApplication), sharedApplication];
                    return msg_send![&*app, sendAction: action, to: &*target, from: &*item];
                }
                if !answers(&item, sel!(menu)) {
                    continue;
                }
                let menu: Option<Retained<AnyObject>> = msg_send![&*item, menu];
                let Some(menu) = menu else { continue };
                let entries: isize = msg_send![&*menu, numberOfItems];
                for at in 0..entries {
                    let entry: Option<Retained<AnyObject>> = msg_send![&*menu, itemAtIndex: at];
                    let Some(entry) = entry else { continue };
                    let held: Option<Retained<AnyObject>> = msg_send![&*entry, representedObject];
                    let Some(held) = held else { continue };
                    let is_string: bool = msg_send![&*held, isKindOfClass: class!(NSString)];
                    if !is_string {
                        continue;
                    }
                    let held: Retained<NSString> = Retained::cast_unchecked(held);
                    if held.to_string() == id {
                        let _: () = msg_send![&*menu, performActionForItemAtIndex: at];
                        return true;
                    }
                }
            }
            false
        }
    }

    fn identifier(item: &Item) -> &str {
        match item.kind.as_str() {
            "flex" => FLEXIBLE_SPACE,
            "space" => SPACE,
            _ => item.id.as_str(),
        }
    }

    fn identifiers(label: &str) -> Retained<NSArray<NSString>> {
        let model = model_of(label).unwrap_or_default();
        let all: Vec<Retained<NSString>> = model
            .items
            .iter()
            .map(|item| NSString::from_str(identifier(item)))
            .collect();
        NSArray::from_retained_slice(&all)
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "WarraqGlassToolbar"]
        #[ivars = String]
        struct ToolbarOwner;

        impl ToolbarOwner {
            #[unsafe(method_id(toolbarDefaultItemIdentifiers:))]
            fn default_items(&self, _toolbar: &AnyObject) -> Retained<NSArray<NSString>> {
                identifiers(self.ivars())
            }

            #[unsafe(method_id(toolbarAllowedItemIdentifiers:))]
            fn allowed_items(&self, _toolbar: &AnyObject) -> Retained<NSArray<NSString>> {
                identifiers(self.ivars())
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
                    let id: Option<Retained<NSString>> =
                        unsafe { msg_send![sender, itemIdentifier] };
                    if let Some(id) = id {
                        send(self.ivars(), &id.to_string());
                    }
                }));
            }

            #[unsafe(method(chosen:))]
            fn chosen(&self, sender: &AnyObject) {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    // SAFETY: the sender is an NSMenuItem made in `menu_for`,
                    // whose represented object is the choice's id as a string.
                    let id: Option<Retained<NSString>> =
                        unsafe { msg_send![sender, representedObject] };
                    if let Some(id) = id {
                        send(self.ivars(), &id.to_string());
                    }
                }));
            }
        }
    );

    fn make_item(owner: &ToolbarOwner, identifier: &NSString) -> Option<Retained<AnyObject>> {
        let name = identifier.to_string();
        let model = model_of(owner.ivars())?;
        let spec = model.items.iter().find(|item| item.id == name)?;
        let class = if spec.kind == "menu" {
            class!(NSMenuToolbarItem)
        } else {
            class!(NSToolbarItem)
        };
        // SAFETY: NSToolbarItem's documented messages on an item just made.
        unsafe {
            let item: Retained<AnyObject> =
                msg_send![msg_send![class, alloc], initWithItemIdentifier: identifier];
            let plain = spec.kind == "gap" || spec.kind == "label";
            let _: () = msg_send![&*item, setBordered: !plain];
            let _: () = msg_send![&*item, setAutovalidates: false];
            if spec.kind == "label" {
                // The window's name in the system's own label colour, which
                // follows light and dark (an item's bare title did not).
                let words = NSString::from_str(&spec.title);
                let field: Retained<AnyObject> =
                    msg_send![class!(NSTextField), labelWithString: &*words];
                let font: Retained<AnyObject> =
                    msg_send![class!(NSFont), systemFontOfSize: 13.0f64, weight: SEMIBOLD];
                let _: () = msg_send![&*field, setFont: &*font];
                let _: () = msg_send![&*field, setLineBreakMode: TRUNCATE_TAIL];
                let _: () = msg_send![&*field, setTranslatesAutoresizingMaskIntoConstraints: false];
                let wide: Retained<AnyObject> = msg_send![&*field, widthAnchor];
                let wide: Retained<AnyObject> =
                    msg_send![&*wide, constraintLessThanOrEqualToConstant: NAME_MOST];
                let _: () = msg_send![&*wide, setActive: true];
                let _: () = msg_send![&*item, setView: &*field];
                let label = NSString::from_str(&spec.label);
                let _: () = msg_send![&*item, setLabel: &*label];
                return Some(item);
            }
            if spec.kind == "gap" {
                // An empty view held to the width asked for.
                let view: Retained<AnyObject> = msg_send![class!(NSView), new];
                let _: () = msg_send![&*view, setTranslatesAutoresizingMaskIntoConstraints: false];
                let wide: Retained<AnyObject> = msg_send![&*view, widthAnchor];
                let wide: Retained<AnyObject> =
                    msg_send![&*wide, constraintEqualToConstant: gap_width(spec)];
                let _: () = msg_send![&*wide, setActive: true];
                let tall: Retained<AnyObject> = msg_send![&*view, heightAnchor];
                let tall: Retained<AnyObject> =
                    msg_send![&*tall, constraintEqualToConstant: 1.0f64];
                let _: () = msg_send![&*tall, setActive: true];
                let _: () = msg_send![&*item, setView: &*view];
                return Some(item);
            }
            if spec.kind == "button" {
                let _: () = msg_send![&*item, setTarget: owner];
                let _: () = msg_send![&*item, setAction: sel!(pressed:)];
            }
            configure(&item, spec, owner);
            Some(item)
        }
    }

    /// A gap's width, kept within what a window can be.
    fn gap_width(spec: &Item) -> f64 {
        if spec.width.is_finite() {
            spec.width.clamp(0.0, 2000.0)
        } else {
            0.0
        }
    }

    /// SAFETY: `item` is a `label` item made by `make_item`; main thread.
    unsafe fn rename(item: &AnyObject, spec: &Item) {
        let field: Option<Retained<AnyObject>> = msg_send![item, view];
        if let Some(field) = field {
            let words = NSString::from_str(&spec.title);
            let _: () = msg_send![&*field, setStringValue: &*words];
        }
    }

    /// SAFETY: `item` is a `gap` item made by `make_item`; main thread.
    unsafe fn resize_gap(item: &AnyObject, spec: &Item) {
        let view: Option<Retained<AnyObject>> = msg_send![item, view];
        let Some(view) = view else { return };
        let constraints: Retained<AnyObject> = msg_send![&*view, constraints];
        let count: usize = msg_send![&*constraints, count];
        for index in 0..count {
            let constraint: Retained<AnyObject> = msg_send![&*constraints, objectAtIndex: index];
            let attribute: isize = msg_send![&*constraint, firstAttribute];
            if attribute == WIDTH {
                let _: () = msg_send![&*constraint, setConstant: gap_width(spec)];
            }
        }
    }

    fn answers(object: &AnyObject, selector: Sel) -> bool {
        // SAFETY: every NSObject answers respondsToSelector:.
        unsafe { msg_send![object, respondsToSelector: selector] }
    }

    /// SAFETY: `item` is an NSToolbarItem (an NSMenuToolbarItem when the
    /// model's kind is `menu`); called on the main thread.
    unsafe fn configure(item: &AnyObject, spec: &Item, owner: &AnyObject) {
        let label = NSString::from_str(&spec.label);
        let _: () = msg_send![item, setLabel: &*label];
        let _: () = msg_send![item, setToolTip: &*label];
        let _: () = msg_send![item, setEnabled: spec.enabled];
        let image: Option<Retained<AnyObject>> = if spec.symbol.is_empty() {
            None
        } else {
            let symbol = NSString::from_str(&spec.symbol);
            msg_send![
                class!(NSImage),
                imageWithSystemSymbolName: &*symbol,
                accessibilityDescription: &*label
            ]
        };
        let _: () = msg_send![item, setImage: image.as_deref()];
        let title = NSString::from_str(&spec.title);
        let _: () = msg_send![item, setTitle: &*title];
        // A toggle that is on is the accent's, as the system's own are (macOS 26).
        if answers(item, sel!(setStyle:)) {
            let style = if spec.on { PROMINENT } else { PLAIN };
            let _: () = msg_send![item, setStyle: style];
        }
        if spec.kind == "menu" && answers(item, sel!(setMenu:)) {
            let menu = menu_for(spec, owner);
            let _: () = msg_send![item, setMenu: &*menu];
            let _: () = msg_send![item, setShowsIndicator: true];
        }
    }

    /// SAFETY: called on the main thread; `owner` is the toolbar's owner.
    unsafe fn menu_for(spec: &Item, owner: &AnyObject) -> Retained<AnyObject> {
        let menu: Retained<AnyObject> = msg_send![class!(NSMenu), new];
        let _: () = msg_send![&*menu, setAutoenablesItems: false];
        let no_key = NSString::from_str("");
        for choice in &spec.choices {
            if choice.separator_before {
                let line: Retained<AnyObject> = msg_send![class!(NSMenuItem), separatorItem];
                let _: () = msg_send![&*menu, addItem: &*line];
            }
            let title = NSString::from_str(&choice.label);
            let entry: Retained<AnyObject> = msg_send![
                msg_send![class!(NSMenuItem), alloc],
                initWithTitle: &*title,
                action: sel!(chosen:),
                keyEquivalent: &*no_key
            ];
            let id = NSString::from_str(&choice.id);
            let _: () = msg_send![&*entry, setTarget: owner];
            let _: () = msg_send![&*entry, setRepresentedObject: &*id];
            let _: () = msg_send![&*entry, setEnabled: choice.enabled];
            let _: () = msg_send![&*entry, setState: if choice.checked { ON } else { OFF }];
            let _: () = msg_send![&*menu, addItem: &*entry];
        }
        menu
    }

    /// Called on the main thread with the window's NSWindow.
    fn apply(window: *mut AnyObject, label: &str) {
        let Some(model) = model_of(label) else { return };
        // SAFETY: a live NSWindow on the main thread, nil-checked; NSToolbar's
        // and NSWindow's documented messages. The owner is kept for the app's
        // life, as a toolbar holds its delegate weakly.
        unsafe {
            let Some(window) = window.as_ref() else {
                return;
            };
            let title = NSString::from_str(&model.title);
            let _: () = msg_send![window, setTitle: &*title];
            let subtitle = NSString::from_str(&model.subtitle);
            let _: () = msg_send![window, setSubtitle: &*subtitle];
            let visibility = if model.hide_title {
                TITLE_HIDDEN
            } else {
                TITLE_VISIBLE
            };
            let _: () = msg_send![window, setTitleVisibility: visibility];

            let has: Option<Retained<AnyObject>> = msg_send![window, toolbar];
            let Some(toolbar) = has else {
                let owner = ToolbarOwner::alloc().set_ivars(label.to_string());
                let owner: Retained<ToolbarOwner> = msg_send![super(owner), init];
                let name = NSString::from_str(&format!("zood.editor.{label}"));
                let toolbar: Retained<AnyObject> =
                    msg_send![msg_send![class!(NSToolbar), alloc], initWithIdentifier: &*name];
                let _: () = msg_send![&*toolbar, setDelegate: &*owner];
                let _: () = msg_send![&*toolbar, setDisplayMode: ICONS_ONLY];
                let _: () = msg_send![&*toolbar, setAllowsUserCustomization: false];
                let _: () = msg_send![window, setToolbar: &*toolbar];
                let _: () = msg_send![window, setToolbarStyle: UNIFIED];
                std::mem::forget(owner);
                crate::core_bridge::debug_log(format!(
                    "glass: {label}: the system toolbar is on, {} items",
                    model.items.len()
                ));
                return;
            };

            let owner: Option<Retained<AnyObject>> = msg_send![&*toolbar, delegate];
            let Some(owner) = owner else { return };
            let items: Retained<AnyObject> = msg_send![&*toolbar, items];
            let count: usize = msg_send![&*items, count];
            let mut same = count == model.items.len();
            let mut shown: Vec<Retained<AnyObject>> = Vec::with_capacity(count);
            for index in 0..count {
                let item: Retained<AnyObject> = msg_send![&*items, objectAtIndex: index];
                let id: Retained<NSString> = msg_send![&*item, itemIdentifier];
                if same && id.to_string() != identifier(&model.items[index]) {
                    same = false;
                }
                shown.push(item);
            }
            if same {
                for (item, spec) in shown.iter().zip(&model.items) {
                    match spec.kind.as_str() {
                        "button" | "menu" => configure(item, spec, &owner),
                        "label" => rename(item, spec),
                        "gap" => resize_gap(item, spec),
                        _ => {}
                    }
                }
                return;
            }
            // Another set of buttons (a document opened, Edit mode began): made again.
            for _ in 0..count {
                let _: () = msg_send![&*toolbar, removeItemAtIndex: 0isize];
            }
            for (index, spec) in model.items.iter().enumerate() {
                let id = NSString::from_str(identifier(spec));
                let _: () = msg_send![
                    &*toolbar,
                    insertItemWithItemIdentifier: &*id,
                    atIndex: index as isize
                ];
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use tauri::{Runtime, WebviewWindow};

    use super::Model;

    pub fn supported() -> bool {
        false
    }

    pub fn set<R: Runtime>(_window: &WebviewWindow<R>, _model: Model) -> Result<(), String> {
        Ok(())
    }

    pub fn press<R: Runtime>(_window: &WebviewWindow<R>, _id: String) -> Result<bool, String> {
        Ok(false)
    }
}
