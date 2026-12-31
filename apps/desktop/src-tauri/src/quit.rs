//! Quit, asked first. The application menu's Quit (and Cmd+Q) is the app's
//! own item, not the system's: that one ends the app at once, and a stray
//! click on it, while a big file made the Mac slow, closed ZOOD with its
//! documents open and no word said (0.4.26). Now, while documents are open,
//! a dialog of the system's own asks — so it is asked even while the page is
//! too busy to answer — unless the person chose "Don't ask again". Unsaved
//! changes are always asked about.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use crate::updates::{total_open, UnsavedState};

const FILE: &str = "quit.json";

/// How many documents each window has open, by window label.
#[derive(Default)]
pub struct OpenState(Mutex<HashMap<String, u32>>);

/// Each window says how many documents it has open whenever that changes.
#[tauri::command]
pub fn open_report(window: WebviewWindow, state: State<'_, OpenState>, count: u32) {
    if let Ok(mut counts) = state.0.lock() {
        if count == 0 {
            counts.remove(window.label());
        } else {
            counts.insert(window.label().to_string(), count.min(64));
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuitSettings {
    ask_when_open: bool,
}

impl Default for QuitSettings {
    fn default() -> Self {
        QuitSettings {
            ask_when_open: true,
        }
    }
}

fn load<R: Runtime>(app: &AppHandle<R>) -> QuitSettings {
    app.path()
        .app_data_dir()
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(FILE)).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn store<R: Runtime>(app: &AppHandle<R>, settings: QuitSettings) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let text = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    crate::save::keep(&dir.join(FILE), text.as_bytes())
}

/// Settings › General: whether Quit asks while documents are open.
#[tauri::command]
pub fn quit_ask_get(app: AppHandle) -> bool {
    load(&app).ask_when_open
}

#[tauri::command]
pub fn quit_ask_set(app: AppHandle, on: bool) -> Result<bool, String> {
    store(&app, QuitSettings { ask_when_open: on })?;
    Ok(on)
}

fn total<R: Runtime>(app: &AppHandle<R>, counts: &Mutex<HashMap<String, u32>>) -> u32 {
    counts
        .lock()
        .map(|mut counts| total_open(&mut counts, |label| app.get_webview_window(label).is_some()))
        .unwrap_or(0)
}

/// What Quit says first, if anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ask {
    Nothing,
    /// Documents open, nothing unsaved: Quit, Don't Ask Again, Cancel.
    Open(u32),
    /// Unsaved changes: Quit Anyway or Cancel, always.
    Unsaved(u32),
}

fn what_to_ask(open: u32, unsaved: u32, ask_when_open: bool) -> Ask {
    if unsaved > 0 {
        Ask::Unsaved(unsaved)
    } else if open > 0 && ask_when_open {
        Ask::Open(open)
    } else {
        Ask::Nothing
    }
}

fn turn_asking_off<R: Runtime>(app: &AppHandle<R>) {
    let off = QuitSettings {
        ask_when_open: false,
    };
    // The app is on its way out: nobody is left to read a notice.
    if let Err(e) = store(app, off) {
        crate::core_bridge::debug_log(format!("quit: {e}"));
    }
}

/// Quit from the menu or Cmd+Q.
pub fn quit_asking<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };

    let unsaved = app
        .try_state::<UnsavedState>()
        .map(|state| total(app, &state.0))
        .unwrap_or(0);
    let open = app
        .try_state::<OpenState>()
        .map(|state| total(app, &state.0))
        .unwrap_or(0);
    let handle = app.clone();
    match what_to_ask(open, unsaved, load(app).ask_when_open) {
        Ask::Nothing => app.exit(0),
        Ask::Unsaved(count) => {
            let words = crate::menu::quit_words(count, true);
            app.dialog()
                .message(words.message)
                .title(words.title)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    words.quit,
                    words.cancel,
                ))
                .show(move |quit| {
                    if quit {
                        handle.exit(0);
                    }
                });
        }
        Ask::Open(count) => {
            let words = crate::menu::quit_words(count, false);
            let (quit, never) = (words.quit.clone(), words.never.clone());
            app.dialog()
                .message(words.message)
                .title(words.title)
                .kind(MessageDialogKind::Info)
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    words.quit,
                    words.never,
                    words.cancel,
                ))
                .show_with_result(move |answer| match answer {
                    MessageDialogResult::Yes => handle.exit(0),
                    MessageDialogResult::Custom(label) if label == quit => handle.exit(0),
                    MessageDialogResult::No => {
                        turn_asking_off(&handle);
                        handle.exit(0);
                    }
                    MessageDialogResult::Custom(label) if label == never => {
                        turn_asking_off(&handle);
                        handle.exit(0);
                    }
                    _ => {}
                });
        }
    }
}

/// The words a window's own close question is asked in. The page sends them
/// on every system (the menu's words reach the host on macOS only); until it
/// has, or from an older page, the English ones are said.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CloseWords {
    title: String,
    one: String,
    /// With `{count}`.
    many: String,
    /// The button that closes.
    close: String,
    cancel: String,
}

static CLOSE_WORDS: Mutex<Option<CloseWords>> = Mutex::new(None);

/// Windows whose close question is on screen: asked once, not once a click.
static CLOSE_ASKING: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn close_words(words: CloseWords) {
    if let Ok(mut said) = CLOSE_WORDS.lock() {
        *said = Some(words);
    }
}

/// The close question for `count` unsaved documents: title, message, the
/// button that closes, the one that cancels.
fn close_question(count: u32, said: Option<&CloseWords>) -> (String, String, String, String) {
    let pick = |text: Option<&String>, english: &str| {
        text.filter(|text| !text.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| english.to_string())
            .replace("{count}", &count.to_string())
    };
    let message = if count == 1 {
        pick(
            said.map(|w| &w.one),
            "One document has unsaved changes. Closing now loses them.",
        )
    } else {
        pick(
            said.map(|w| &w.many),
            "{count} documents have unsaved changes. Closing now loses them.",
        )
    };
    (
        pick(said.map(|w| &w.title), "Close without saving?"),
        message,
        pick(said.map(|w| &w.close), "Close Anyway"),
        pick(said.map(|w| &w.cancel), "Cancel"),
    )
}

/// A window about to close — its close button, Alt+F4, the red button — with
/// unsaved changes in it: held open, and asked about first. It used to close
/// without a word and the work was gone (launch review, 2026-11-15); only
/// the menu's Quit asked. The question is the system's own, so it is asked
/// even while the page is too busy to answer.
pub fn close_asking<R: Runtime>(window: &tauri::Window<R>, api: &tauri::CloseRequestApi) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let app = window.app_handle();
    let label = window.label().to_string();
    let mut unsaved = 0;
    if let Some(state) = app.try_state::<UnsavedState>() {
        if let Ok(counts) = state.0.lock() {
            unsaved = counts.get(&label).copied().unwrap_or(0);
        }
    }
    if unsaved == 0 {
        return;
    }
    api.prevent_close();
    {
        let Ok(mut asking) = CLOSE_ASKING.lock() else {
            return;
        };
        if asking.contains(&label) {
            return;
        }
        asking.push(label.clone());
    }
    let said = CLOSE_WORDS.lock().ok().and_then(|words| words.clone());
    let (title, message, close, cancel) = close_question(unsaved, said.as_ref());
    let closing = window.clone();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(close, cancel))
        .show(move |close| {
            if let Ok(mut asking) = CLOSE_ASKING.lock() {
                asking.retain(|each| each != &label);
            }
            if close {
                let _ = closing.destroy();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsaved_changes_are_always_asked_about_open_documents_only_when_chosen() {
        assert_eq!(what_to_ask(0, 0, true), Ask::Nothing);
        assert_eq!(what_to_ask(2, 0, true), Ask::Open(2));
        assert_eq!(what_to_ask(2, 0, false), Ask::Nothing);
        assert_eq!(what_to_ask(2, 1, false), Ask::Unsaved(1));
        assert_eq!(what_to_ask(0, 1, true), Ask::Unsaved(1));
    }

    #[test]
    fn a_closing_window_asks_in_the_page_language_or_in_english() {
        let (title, message, close, cancel) = close_question(3, None);
        assert_eq!(title, "Close without saving?");
        assert!(message.starts_with("3 documents"));
        assert_eq!(
            (close.as_str(), cancel.as_str()),
            ("Close Anyway", "Cancel")
        );
        assert!(close_question(1, None).1.starts_with("One document"));
        let said: CloseWords = serde_json::from_str(
            r#"{"title":"إغلاق دون حفظ؟","many":"في {count} مستندات تغييرات غير محفوظة","close":" "}"#,
        )
        .unwrap();
        let (title, message, close, _) = close_question(4, Some(&said));
        assert_eq!(title, "إغلاق دون حفظ؟");
        assert_eq!(message, "في 4 مستندات تغييرات غير محفوظة");
        assert_eq!(close, "Close Anyway");
    }

    #[test]
    fn asking_is_on_until_turned_off() {
        assert!(QuitSettings::default().ask_when_open);
        let off: QuitSettings = serde_json::from_str(r#"{"askWhenOpen":false}"#).unwrap();
        assert!(!off.ask_when_open);
    }
}
