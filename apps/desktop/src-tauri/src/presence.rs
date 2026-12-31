//! ZOOD within reach without its window: the tray icon (the menu bar on a
//! Mac) and the ZOOD bubble, as Claude and ChatGPT keep theirs.
//!
//! The icon is there while the app is kept ready (Settings › Quick tools ›
//! "Keep the quick tools ready", which also starts ZOOD PDF at sign-in, in
//! `ring.rs`); the welcome tour offers it, so nobody has to find it. A
//! click on the icon starts Ask ZOOD; its menu has Ask ZOOD, the editor, the
//! recent files, Settings, the bubble and Quit.
//!
//! The bubble is a small round ZOOD button on the edge of the screen, above
//! every window and never taking the keyboard, so the app in front stays the
//! one Ask ZOOD helps with. A click starts Ask ZOOD; it can be dragged
//! anywhere, and stays where it was left. Off until the person turns it on.
//! Files dropped on it are sorted (`sort.rs`).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::core_bridge::debug_log;

pub const BUBBLE_LABEL: &str = "ask-bubble";
const FILE: &str = "presence.json";
/// The bubble's side, in the window's own units.
const BUBBLE_SIDE: f64 = 64.0;
/// How far in from the right edge of the screen a new bubble sits, in points.
const BUBBLE_MARGIN: f64 = 16.0;

pub const TRAY_ASK: &str = "tray-ask";
pub const TRAY_SETTINGS: &str = "tray-settings";
pub const TRAY_BUBBLE: &str = "tray-bubble";
/// A recent file: this, then its place in the list.
pub const TRAY_RECENT: &str = "tray-recent-";

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Presence {
    /// The ZOOD bubble is on the screen.
    pub bubble: bool,
    /// Where the person left it, in physical pixels.
    pub at: Option<(i32, i32)>,
    /// The app's language, for the tray menu's words: "ar" or "en".
    pub lang: String,
}

static BUBBLE: AtomicBool = AtomicBool::new(false);
static SETTINGS: Mutex<Option<Presence>> = Mutex::new(None);
/// Steps of the bubble's drags, and whether a thread waits for them to end.
static MOVES: AtomicU64 = AtomicU64::new(0);
static WRITING_PLACE: AtomicBool = AtomicBool::new(false);
const PLACE_STILL: std::time::Duration = std::time::Duration::from_millis(300);

fn file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(FILE))
}

pub fn load<R: Runtime>(app: &AppHandle<R>) -> Presence {
    if let Some(kept) = SETTINGS.lock().ok().and_then(|s| s.clone()) {
        return kept;
    }
    let read: Presence = file(app)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if let Ok(mut kept) = SETTINGS.lock() {
        *kept = Some(read.clone());
    }
    read
}

/// In force now, and kept for the next run. The error is for the command to
/// hand to the interface: this one used to be only logged, so a bubble turned
/// on read as done and was gone at the next start.
fn store<R: Runtime>(app: &AppHandle<R>, presence: &Presence) -> Result<(), String> {
    if let Ok(mut kept) = SETTINGS.lock() {
        *kept = Some(presence.clone());
    }
    let path = file(app).ok_or("E_IO: no data folder")?;
    let bytes = serde_json::to_vec(presence).map_err(|e| format!("E_IO: {e}"))?;
    crate::save::keep(&path, &bytes)
}

/// Where the bubble was dragged to. A drag tells of every step it takes, and
/// a whole, flushed write for each would hold the window back: the place is in
/// force at once and written when it has been still for a moment.
fn moved<R: Runtime>(app: &AppHandle<R>, at: (i32, i32)) {
    let mut presence = load(app);
    presence.at = Some(at);
    if let Ok(mut kept) = SETTINGS.lock() {
        *kept = Some(presence);
    }
    let step = MOVES.fetch_add(1, Ordering::Relaxed) + 1;
    if WRITING_PLACE.swap(true, Ordering::AcqRel) {
        return; // The one already waiting sees this step.
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut seen = step;
        loop {
            std::thread::sleep(PLACE_STILL);
            let now = MOVES.load(Ordering::Relaxed);
            if now == seen {
                break;
            }
            seen = now;
        }
        WRITING_PLACE.store(false, Ordering::Release);
        if let Err(e) = store(&app, &load(&app)) {
            debug_log(format!("presence: {e}"));
        }
    });
}

/// The tray menu's words, in the app's language.
pub fn words(lang: &str) -> [&'static str; 7] {
    if lang == "en" {
        [
            "Ask ZOOD",
            "Open ZOOD PDF",
            "Recent files",
            "Settings",
            "Show the ZOOD bubble",
            "Quit",
            "No recent files",
        ]
    } else {
        [
            "اسأل زود",
            "فتح محرر زود PDF",
            "الملفات الأخيرة",
            "الإعدادات",
            "إظهار فقاعة زود",
            "إنهاء",
            "لا توجد ملفات أخيرة",
        ]
    }
}

/// The tray icon's menu, built again whenever it may have changed.
pub fn tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let presence = load(app);
    let [ask, open, recent, settings, bubble, quit, none] = words(&presence.lang);
    let mut files = SubmenuBuilder::new(app, recent);
    let known = crate::recent::known(app);
    if known.is_empty() {
        files = files.item(
            &tauri::menu::MenuItemBuilder::new(none)
                .enabled(false)
                .build(app)?,
        );
    }
    for (index, entry) in known.iter().take(8).enumerate() {
        files = files.text(format!("{TRAY_RECENT}{index}"), &entry.name);
    }
    let bubble = CheckMenuItemBuilder::new(bubble)
        .id(TRAY_BUBBLE)
        .checked(BUBBLE.load(Ordering::Relaxed))
        .build(app)?;
    MenuBuilder::new(app)
        .text(TRAY_ASK, ask)
        .text(crate::ring::TRAY_OPEN, open)
        .item(&files.build()?)
        .text(TRAY_SETTINGS, settings)
        .separator()
        .item(&bubble)
        .separator()
        .text(crate::ring::TRAY_QUIT, quit)
        .build()
}

/// The tray icon answers clicks, and the bubble is put back as it was left.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let presence = load(app);
    BUBBLE.store(presence.bubble, Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id(crate::ring::TRAY_ID) {
        // A click asks; the menu is on the other button.
        let _ = tray.set_show_menu_on_left_click(false);
        tray.on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::ask::summon(tray.app_handle());
            }
        });
    }
    if presence.bubble {
        show_bubble(app);
    }
}

/// A choice in the tray menu that is this file's: true when handled.
pub fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    if id == TRAY_ASK {
        crate::ask::summon(app);
    } else if id == TRAY_SETTINGS {
        open_settings(app);
    } else if id == TRAY_BUBBLE {
        let on = !BUBBLE.load(Ordering::Relaxed);
        if let Err(e) = set_bubble(app, on) {
            debug_log(format!("presence: {e}"));
        }
    } else if let Some(index) = id.strip_prefix(TRAY_RECENT) {
        let Some(entry) = index
            .parse::<usize>()
            .ok()
            .and_then(|index| crate::recent::known(app).into_iter().nth(index))
        else {
            return true;
        };
        crate::open_in_editor_at(app, Some(PathBuf::from(entry.path)), None);
    } else {
        return false;
    }
    true
}

/// The editor, with Settings open: run as the command book runs a step
/// (`ask/book.rs`), after a new window has had time to load.
fn open_settings<R: Runtime>(app: &AppHandle<R>) {
    let fresh = app.get_webview_window("main").is_none();
    crate::quick::show_editor(app);
    let handle = app.clone();
    std::thread::spawn(move || {
        if fresh {
            std::thread::sleep(std::time::Duration::from_millis(2500));
        }
        if let Some(editor) = crate::doc_window::focused_editor(&handle) {
            let _ = handle.emit_to(
                editor.as_str(),
                crate::ask::book::COMMAND_EVENT,
                serde_json::json!({ "request": 0, "step": { "id": "settings", "label": "" }, "mode": "do" }),
            );
        }
    });
}

/// The bubble on or off, kept for the next run, and the tray's check with it.
pub fn set_bubble<R: Runtime>(app: &AppHandle<R>, on: bool) -> Result<(), String> {
    BUBBLE.store(on, Ordering::Relaxed);
    let mut presence = load(app);
    presence.bubble = on;
    let kept = store(app, &presence);
    if on {
        show_bubble(app);
    } else if let Some(window) = app.get_webview_window(BUBBLE_LABEL) {
        let _ = window.close();
    }
    refresh_tray(app);
    let _ = app.emit("presence://changed", &presence);
    kept
}

/// The tray menu again: a recent file opened, the bubble switched, the language changed.
pub fn refresh_tray<R: Runtime>(app: &AppHandle<R>) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(crate::ring::TRAY_ID), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

/// Puts the bubble where it was left, if a screen still holds that place,
/// else on the right edge of the main screen, a third down. Sized and placed
/// through `geometry.rs` for the screen it goes on: its size was given in
/// points by the scale of wherever the window waited, and its place in real
/// pixels, which a Mac turned to points by the scale of the wrong screen.
fn place_bubble<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    use crate::geometry;
    let side = (BUBBLE_SIDE, BUBBLE_SIDE);
    let monitors = app.available_monitors().unwrap_or_default();
    let kept = load(app).at.and_then(|at| {
        let place = geometry::kept_place(
            at,
            &geometry::monitors_of(&monitors),
            geometry::Units::native(),
        )?;
        let screen = monitors
            .iter()
            .map(geometry::screen_of)
            .find(|screen| geometry::is_on(screen, place.0, place.1))?;
        Some((place, geometry::sized(side, &screen)))
    });
    let first = || {
        let screen = geometry::screen_of(&app.primary_monitor().ok().flatten()?);
        let size = geometry::sized(side, &screen);
        Some((geometry::right_edge(size, &screen, BUBBLE_MARGIN), size))
    };
    if let Some((at, size)) = kept.or_else(first) {
        geometry::place(window, at, size);
    }
}

fn show_bubble<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(BUBBLE_LABEL) {
            let _ = window.show();
            return;
        }
        let builder = WebviewWindowBuilder::new(
            &handle,
            BUBBLE_LABEL,
            WebviewUrl::App("index.html?askbubble=1".into()),
        )
        .title("ZOOD")
        .inner_size(BUBBLE_SIDE, BUBBLE_SIDE)
        // Without a smallest size of its own, Windows keeps a window at
        // least as wide as a title bar needs (SM_CXMINTRACK, ~140 px), and
        // the round bubble came out a flat oval.
        .min_inner_size(BUBBLE_SIDE, BUBBLE_SIDE)
        .decorations(false)
        .resizable(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .transparent(true);
        // Made ready out of sight, so it takes drops on Windows (`parked.rs`),
        // then put in its place below.
        let window = match crate::parked::hidden(builder).build() {
            Ok(window) => window,
            Err(e) => {
                debug_log(format!("presence: cannot make the bubble: {e}"));
                return;
            }
        };
        crate::parked::made(&window);
        // Windows widened it to that smallest width while making it, before
        // the size above applied: square again now that it does.
        place_bubble(&handle, &window);
        crate::ask::notch::above_menu_bar(&window);
        let kept = handle.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::Moved(at) = event {
                // Where it waited off screen (`parked.rs`) is not a place to keep.
                if crate::parked::is_away(at.x, at.y) {
                    return;
                }
                moved(&kept, (at.x, at.y));
            }
        });
        let _ = window.show();
    });
}

/// The bubble's look while files are dragged over it (`Bubble.tsx`).
pub const BUBBLE_DRAG_EVENT: &str = "bubble://drag";

/// Files dragged onto the bubble: it opens its arms, and files let go on it
/// are sorted (`sort.rs`), so the bubble is a place to throw messy files.
pub fn on_drag<R: Runtime>(window: &tauri::Window<R>, event: &tauri::DragDropEvent) {
    match event {
        tauri::DragDropEvent::Enter { .. } => {
            let _ = window.emit_to(BUBBLE_LABEL, BUBBLE_DRAG_EVENT, true);
        }
        tauri::DragDropEvent::Leave => {
            let _ = window.emit_to(BUBBLE_LABEL, BUBBLE_DRAG_EVENT, false);
        }
        tauri::DragDropEvent::Drop { paths, .. } => {
            let _ = window.emit_to(BUBBLE_LABEL, BUBBLE_DRAG_EVENT, false);
            let files = crate::sort::files_of(paths);
            if !files.is_empty() {
                crate::sort::open(window.app_handle(), files);
            }
        }
        _ => {}
    }
}

/// The bubble was clicked.
#[tauri::command]
pub fn presence_ask<R: Runtime>(app: AppHandle<R>) {
    crate::ask::summon(&app);
}

#[tauri::command]
pub fn presence_settings<R: Runtime>(app: AppHandle<R>) -> Presence {
    let mut presence = load(&app);
    presence.bubble = BUBBLE.load(Ordering::Relaxed);
    presence
}

/// Settings and the tour: the bubble on or off; the app's language for the tray.
// Off the main thread on Windows, where it draws every window (`stall.rs`).
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn presence_configure<R: Runtime>(
    app: AppHandle<R>,
    bubble: Option<bool>,
    lang: Option<String>,
) -> Result<Presence, String> {
    let mut kept = Ok(());
    if let Some(lang) = lang.filter(|l| l == "ar" || l == "en") {
        let mut presence = load(&app);
        if presence.lang != lang {
            presence.lang = lang;
            kept = store(&app, &presence);
            refresh_tray(&app);
        }
    }
    if let Some(on) = bubble {
        if on != BUBBLE.load(Ordering::Relaxed) {
            kept = kept.and(set_bubble(&app, on));
        }
    }
    kept.map(|()| presence_settings(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_start_with_no_bubble_and_read_old_files() {
        let presence: Presence = serde_json::from_str("{}").unwrap();
        assert!(!presence.bubble);
        assert_eq!(presence.at, None);
        let kept: Presence =
            serde_json::from_str(r#"{"bubble":true,"at":[10,20],"lang":"en"}"#).unwrap();
        assert_eq!(kept.at, Some((10, 20)));
        assert_eq!(words(&kept.lang)[0], "Ask ZOOD");
        assert_eq!(words("ar")[0], "اسأل زود");
    }
}
