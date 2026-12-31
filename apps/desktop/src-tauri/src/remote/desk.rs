//! Which of the editor's windows the phones are looking at. With "Open
//! documents in: New windows" there can be several, each with a document of
//! its own. Every one of them used to get every message: the phone showed one
//! file while the big screen showed the other, Present filled the screen with
//! both, and a signature drawn on the phone went into both files.
//!
//! One window at a time is the phone's: the one presenting, else the one the
//! person used last. It alone gets the phones' messages, and it alone says
//! what document is open. When another becomes the phone's, it is told
//! (`yours`) and says what it shows.

use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime};

use super::MESSAGE_EVENT;
use crate::doc_window::is_editor;

/// The windows as the person used them. No window is asked for its focus:
/// while the person works in another program, none of ours has it.
#[derive(Default)]
struct Desk {
    /// The editor windows by last use, the latest at the end.
    used: Vec<String>,
    /// The windows presenting, the latest at the end.
    presenting: Vec<String>,
    /// The window that was last told it is the phone's.
    told: Option<String>,
}

impl Desk {
    fn used(&mut self, label: &str) {
        if is_editor(label) {
            self.used.retain(|other| other != label);
            self.used.push(label.to_string());
        }
    }

    fn presents(&mut self, label: &str, on: bool) {
        self.presenting.retain(|other| other != label);
        if on && is_editor(label) {
            self.presenting.push(label.to_string());
        }
    }

    fn gone(&mut self, label: &str) {
        self.used.retain(|other| other != label);
        self.presenting.retain(|other| other != label);
        if self.told.as_deref() == Some(label) {
            self.told = None;
        }
    }

    /// The phone's window among those `open` now.
    fn window(&self, open: &[String]) -> Option<String> {
        let is_open = |label: &&String| open.contains(label);
        self.presenting
            .iter()
            .rev()
            .find(is_open)
            .or_else(|| self.used.iter().rev().find(is_open))
            .or_else(|| open.iter().find(|label| *label == "main"))
            .or_else(|| open.iter().filter(|label| is_editor(label)).min())
            .cloned()
    }

    /// The phone's window, when it is another than the one last told.
    fn moved(&mut self, open: &[String]) -> Option<String> {
        let now = self.window(open)?;
        if self.told.as_ref() == Some(&now) {
            return None;
        }
        self.told = Some(now.clone());
        Some(now)
    }
}

fn desk() -> &'static Mutex<Desk> {
    static DESK: OnceLock<Mutex<Desk>> = OnceLock::new();
    DESK.get_or_init(Default::default)
}

fn open_windows<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    app.webview_windows().into_keys().collect()
}

/// The window the phones look at now.
pub fn phones_window<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let open = open_windows(app);
    desk().lock().ok()?.window(&open)
}

/// A phone's message, for the phone's window alone.
pub fn tell<R: Runtime>(app: &AppHandle<R>, payload: Value) {
    if let Some(label) = phones_window(app) {
        let _ = app.emit_to(EventTarget::webview_window(label), MESSAGE_EVENT, payload);
    }
}

fn change<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Desk), gone: Option<&str>) {
    let mut open = open_windows(app);
    // A window being closed can still be on the list.
    open.retain(|label| Some(label.as_str()) != gone);
    let moved = match desk().lock() {
        Ok(mut desk) => {
            change(&mut desk);
            desk.moved(&open)
        }
        Err(_) => None,
    };
    if let Some(label) = moved {
        let _ = app.emit_to(
            EventTarget::webview_window(label),
            MESSAGE_EVENT,
            json!({ "peer": 0, "message": { "t": "yours" } }),
        );
    }
}

/// The person came to this window.
pub fn focused<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if is_editor(label) {
        change(app, |desk| desk.used(label), None);
    }
}

/// This window began or ended presenting.
pub fn presents<R: Runtime>(app: &AppHandle<R>, label: &str, on: bool) {
    change(app, |desk| desk.presents(label, on), None);
}

/// This window closed.
pub fn gone<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if is_editor(label) {
        change(app, |desk| desk.gone(label), Some(label));
    }
}

/// May this window's `message` go to the phones? What document is open, and
/// the pictures of its pages, come from the phone's window only. An answer to
/// something the phone asked (signed, here is the file) goes even when the
/// person has moved to another window since.
pub fn may_send(message: &Value, from: &str, phones: Option<&str>) -> bool {
    let shows = matches!(
        message.get("t").and_then(Value::as_str),
        Some("state" | "picture")
    );
    !shows || phones == Some(from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(labels: &[&str]) -> Vec<String> {
        labels.iter().map(|label| label.to_string()).collect()
    }

    #[test]
    fn the_phones_window_is_the_one_used_last() {
        let mut desk = Desk::default();
        let all = open(&["doc-2", "doc-1", "ring", "main"]);
        // Nothing used yet: the main one.
        assert_eq!(desk.window(&all).as_deref(), Some("main"));
        assert_eq!(
            desk.window(&open(&["ring", "doc-1"])).as_deref(),
            Some("doc-1")
        );
        assert_eq!(desk.window(&open(&["ring"])), None);
        desk.used("doc-1");
        desk.used("doc-2");
        assert_eq!(desk.window(&all).as_deref(), Some("doc-2"));
        // The ring, a quick tool, the island: not where a document is.
        desk.used("ring");
        assert_eq!(desk.window(&all).as_deref(), Some("doc-2"));
        // It closes: back to the one before it.
        desk.gone("doc-2");
        assert_eq!(desk.window(&all).as_deref(), Some("doc-1"));
    }

    #[test]
    fn a_window_presenting_keeps_the_phone_whatever_else_is_used() {
        let mut desk = Desk::default();
        let all = open(&["main", "doc-1"]);
        desk.used("main");
        desk.presents("main", true);
        desk.used("doc-1");
        assert_eq!(desk.window(&all).as_deref(), Some("main"));
        desk.presents("main", false);
        assert_eq!(desk.window(&all).as_deref(), Some("doc-1"));
        // Closed while it presented: it does not hold the phone from the grave.
        desk.presents("main", true);
        desk.gone("main");
        assert_eq!(desk.window(&open(&["doc-1"])).as_deref(), Some("doc-1"));
    }

    #[test]
    fn a_window_is_told_once_when_the_phone_comes_to_it() {
        let mut desk = Desk::default();
        let all = open(&["main", "doc-1"]);
        desk.used("main");
        assert_eq!(desk.moved(&all).as_deref(), Some("main"));
        assert_eq!(desk.moved(&all), None);
        desk.used("doc-1");
        assert_eq!(desk.moved(&all).as_deref(), Some("doc-1"));
        desk.used("doc-1");
        assert_eq!(desk.moved(&all), None);
        desk.gone("doc-1");
        assert_eq!(desk.moved(&open(&["main"])).as_deref(), Some("main"));
    }

    #[test]
    fn only_the_phones_window_says_what_is_open() {
        let state = json!({ "t": "state", "page": 1 });
        let picture = json!({ "t": "picture", "page": 1 });
        assert!(may_send(&state, "main", Some("main")));
        assert!(!may_send(&state, "doc-1", Some("main")));
        assert!(!may_send(&picture, "doc-1", Some("main")));
        assert!(may_send(
            &json!({ "t": "done", "what": "sign" }),
            "doc-1",
            Some("main")
        ));
    }
}
