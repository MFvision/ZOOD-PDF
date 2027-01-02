//! When ZOOD ends by itself: its last window has closed and it is not kept
//! ready ("Keep the quick tools ready", `ring::background`).
//!
//! The windows ZOOD makes ahead and keeps out of sight are not windows a
//! person has open. Only the ring and the drop zone were left out of the
//! count, so with the setting off ZOOD stayed for good once Ask ZOOD's island
//! or Quick View had been made ready, a few seconds after every start: no
//! window, no icon by the clock, and no way to end it but the Task Manager
//! (measured on GitHub's Windows, 2027-01-01).
//!
//! One of them may be in use as the last window closes: Ask ZOOD answering,
//! a file shown with Space, a file flying in from the phone. ZOOD stays for
//! that, and looks again when it is put away (`soon`).
//!
//! And a window may be on its way. A right-click tool's window first closes
//! the finished ones and is then made: for that moment there was none, ZOOD
//! ended, and the second of two tools was lost without a word (found by
//! another check, 2027-01-02). What was asked for counts from the asking
//! (`coming`).
//!
//! A Mac app stays when its windows close, and there Ask ZOOD's key is to
//! work after that, so on a Mac those windows still count.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};

/// Made ahead and kept out of sight on every system, and never counted.
const ALWAYS_APART: [&str; 2] = [crate::ring::LABEL, crate::sort::ZONE_LABEL];
/// ZOOD's other windows that are not a document, a tool or a question.
const HELPERS: [&str; 6] = [
    crate::ask::LABEL,
    crate::ask::POINT_LABEL,
    crate::ask::GLOW_LABEL,
    crate::presence::BUBBLE_LABEL,
    crate::quick_view::LABEL,
    crate::arrival::LABEL,
];
/// Ask ZOOD puts its island away before it opens the editor or pastes into
/// the app in front: what it is about to do gets this long to show.
const LOOK_AFTER: Duration = Duration::from_secs(3);

/// The windows asked for that are not there yet.
static COMING: AtomicUsize = AtomicUsize::new(0);

/// A window that was asked for: ZOOD does not end while this is held.
pub struct Coming<R: Runtime>(AppHandle<R>);

/// Taken where a window or a file is asked for from outside an open window,
/// and held until the window is made. Every place that makes a document, a
/// tool or a Sort window has one (a test counts).
#[must_use]
pub fn coming<R: Runtime>(app: &AppHandle<R>) -> Coming<R> {
    COMING.fetch_add(1, Ordering::SeqCst);
    Coming(app.clone())
}

impl<R: Runtime> Drop for Coming<R> {
    /// The window is there, or could not be made: then ZOOD may end after all.
    fn drop(&mut self) {
        COMING.fetch_sub(1, Ordering::SeqCst);
        look_later(&self.0);
    }
}

/// Is a window on its way? The system ends an app that has no window at all,
/// without asking here: a tool started with ZOOD closed has no helpers made
/// yet, and the next one was lost there too.
pub fn window_coming() -> bool {
    COMING.load(Ordering::SeqCst) > 0
}

/// Is this a window that keeps ZOOD running?
fn counts(label: &str, helpers_count: bool) -> bool {
    !ALWAYS_APART.contains(&label) && (helpers_count || !HELPERS.contains(&label))
}

/// Is any window but `closing` one that keeps ZOOD running?
fn any_left<'a>(
    labels: impl IntoIterator<Item = &'a str>,
    closing: Option<&str>,
    helpers_count: bool,
) -> bool {
    labels
        .into_iter()
        .any(|label| Some(label) != closing && counts(label, helpers_count))
}

/// Is one of the helpers on the screen, doing something for the person?
/// Quick View waits off the screens on Windows, "visible" all the while
/// (`parked.rs`), so it is asked itself.
fn in_use<R: Runtime>(app: &AppHandle<R>) -> bool {
    crate::quick_view::is_open()
        || [crate::ask::LABEL, crate::arrival::LABEL]
            .iter()
            .filter_map(|label| app.get_webview_window(label))
            .any(|window| window.is_visible().unwrap_or(false))
}

/// Ends ZOOD when nothing is left that keeps it. `closing`: the window that
/// is going, which may still be in the list. On the main thread.
pub fn end_if_done<R: Runtime>(app: &AppHandle<R>, closing: Option<&str>) {
    if crate::ring::background() || window_coming() {
        return;
    }
    let windows = app.webview_windows();
    let labels = windows.keys().map(String::as_str);
    if any_left(labels, closing, cfg!(target_os = "macos")) || in_use(app) {
        return;
    }
    crate::ring::log("the last window closed, and not kept ready: ZOOD ends");
    app.exit(0);
}

/// A helper was put away: if it was all that kept ZOOD, ZOOD ends. Not on a
/// Mac, where its windows closing did not end it either.
pub fn soon<R: Runtime>(app: &AppHandle<R>) {
    if !cfg!(target_os = "macos") {
        look_later(app);
    }
}

fn look_later<R: Runtime>(app: &AppHandle<R>) {
    if crate::ring::background() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(LOOK_AFTER);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || end_if_done(&handle, None));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MADE_AHEAD: [&str; 8] = [
        "ring",
        "drop-zone",
        "ask",
        "ask-point",
        "ask-glow",
        "ask-bubble",
        "peek",
        "arrival",
    ];

    #[test]
    fn windows_nobody_opened_do_not_keep_zood_running() {
        let all = ["main"].into_iter().chain(MADE_AHEAD);
        assert!(!any_left(all, Some("main"), false));
    }

    #[test]
    fn another_document_a_quick_tool_or_a_sort_keeps_it() {
        for other in ["main", "doc-2", "quick-1", "sort-3"] {
            let all = ["closing", other].into_iter().chain(MADE_AHEAD);
            assert!(any_left(all, Some("closing"), false), "{other}");
        }
    }

    #[test]
    fn on_a_mac_ask_zood_is_there_after_the_last_window() {
        assert!(any_left(["main", "ring", "ask"], Some("main"), true));
        assert!(!any_left(["main", "ring", "drop-zone"], Some("main"), true));
    }

    /// A document, a tool and a Sort window are each asked for (`coming`)
    /// before they are made, or ZOOD can end in between.
    #[test]
    fn every_window_a_person_asks_for_counts_before_it_is_there() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for (file, makes) in [
            ("quick.rs", "pub fn request<"),
            ("quick.rs", "pub fn show_editor<"),
            ("sort.rs", "pub fn open<"),
            (
                "doc_window.rs",
                "WebviewWindowBuilder::from_config(&app, &config)",
            ),
            ("lib.rs", "fn second_launch<"),
        ] {
            // Git gives Windows other line ends.
            let text = std::fs::read_to_string(src.join(file)).unwrap();
            let text = text.replace("\r\n", "\n");
            let at = text.find(makes).expect(makes);
            let about = match makes.contains("fn ") {
                true => &text[at..at + text[at..].find("\n}\n").unwrap()],
                false => {
                    &text[text[..at]
                        .rfind("\nasync fn ")
                        .or(text[..at].rfind("\npub "))
                        .unwrap()..at]
                }
            };
            assert!(about.contains("ending::coming("), "{file}, {makes}");
        }
    }

    /// Every window kept off the taskbar is one nobody opened as a document
    /// or a tool. A new one that is not named above would keep ZOOD running.
    #[test]
    fn every_window_kept_off_the_taskbar_is_named_here() {
        let mut found = 0;
        let mut folders = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|e| e == "rs")
                    && !path.ends_with("ending.rs")
                {
                    let text = std::fs::read_to_string(&path).unwrap();
                    found += text.matches(".skip_taskbar(true)").count();
                }
            }
        }
        assert_eq!(
            found,
            ALWAYS_APART.len() + HELPERS.len(),
            "a window is made off the taskbar in a new place: name its label in HELPERS (src/ending.rs), or ZOOD never ends with Keep ready off"
        );
    }
}
