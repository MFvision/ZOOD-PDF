//! Settings › Viewing › "Open documents in: New windows": each document after
//! the first opens in an editor window of its own (`doc-1`, `doc-2`…), made
//! from the main window's configuration. The new window claims its file with
//! `open_requests`, as the main window does at boot, so nothing is passed
//! through the address bar and a reload does not reopen it.
//!
//! A file opened from outside (double-clicked, "Open with", a quick tool's
//! "Open") reaches the main window first; with this setting on and a document
//! already open there, its page asks for a window here, and the tool the
//! file was to open at (Fill & sign, Print) goes with the file to that
//! window. It was applied to the main window's document instead: a quick
//! "Print" printed the wrong file.
//!
//! Events meant for one window (a drop, the macOS menu) go to that window
//! alone: see `focused_editor` and the `emit_to` calls in `lib.rs`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, State, WebviewWindowBuilder};
use tauri_plugin_fs::FsExt;

use crate::open_queue::OpenRequest;

pub const PREFIX: &str = "doc-";

/// The file each document window opens with (and the editor's tool it opens
/// at, if any), by label, until it claims it.
#[derive(Default)]
pub struct DocWindowFiles(pub Mutex<HashMap<String, OpenRequest>>);

impl DocWindowFiles {
    /// Keeps `request` for the window `label` to claim.
    pub fn keep(&self, label: &str, request: OpenRequest) -> bool {
        self.0
            .lock()
            .map(|mut files| files.insert(label.to_string(), request))
            .is_ok()
    }

    /// The file `label` was opened for, once: a reload does not open it again.
    pub fn claim(&self, label: &str) -> Option<OpenRequest> {
        self.0.lock().ok()?.remove(label)
    }
}

/// Who takes what waits when a window asks (`open_requests`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Taker {
    /// The main window: every file in the open queue.
    Queue,
    /// A document window: its own file only.
    OwnFile,
    /// A quick window, the ring, the drop panel: nothing, so one asking by
    /// mistake does not swallow a file meant for the editor.
    Nothing,
}

pub fn taker(label: &str) -> Taker {
    if label == "main" {
        Taker::Queue
    } else if is_doc_window(label) {
        Taker::OwnFile
    } else {
        Taker::Nothing
    }
}

/// The editor's tools a file from outside may open at in a window of its
/// own: the names `open_in_editor_at` is given. Anything else is dropped.
pub fn known_tool(tool: Option<&str>) -> Option<String> {
    tool.filter(|tool| matches!(*tool, "fillSign" | "ai" | "print"))
        .map(str::to_string)
}

/// How far a new document window sits down and right of the one it came
/// from, in points.
const CASCADE: f64 = 28.0;

/// Is `path` a file this run may hand to a window: absolute and on disk.
fn is_openable(path: &Path) -> bool {
    path.is_absolute() && path.is_file()
}

static NEXT: AtomicU32 = AtomicU32::new(1);

pub fn is_doc_window(label: &str) -> bool {
    label.starts_with(PREFIX)
}

/// Is `label` an editor window: the main one or a document's?
pub fn is_editor(label: &str) -> bool {
    label == "main" || is_doc_window(label)
}

/// The editor window in front, else the main one: where the menu bar's
/// choice and a file from outside go.
pub fn focused_editor<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let windows = app.webview_windows();
    windows
        .iter()
        .find(|(label, window)| is_editor(label) && window.is_focused().unwrap_or(false))
        .map(|(label, _)| label.clone())
        .or_else(|| windows.contains_key("main").then(|| "main".to_string()))
}

/// Claims the file a document window was opened for (once).
pub fn take<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<OpenRequest> {
    app.try_state::<DocWindowFiles>()?.claim(label)
}

/// Opens `path` (a file this run may already read) in a new editor window.
#[tauri::command]
pub async fn open_document_window<R: Runtime>(
    app: AppHandle<R>,
    files: State<'_, DocWindowFiles>,
    path: String,
    tool: Option<String>,
) -> Result<String, String> {
    let file = PathBuf::from(&path);
    if !is_openable(&file) || !app.fs_scope().is_allowed(&file) {
        return Err(format!("E_SCOPE: {path} was not opened in this run"));
    }
    // The window it comes from, read before the new one can take the front.
    let from = focused_editor(&app)
        .and_then(|label| app.get_webview_window(&label))
        .and_then(|window| crate::geometry::place_of(&window));
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or("E_WINDOW: no editor configuration")?;
    let label = format!("{PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    config.label = label.clone();
    let request = OpenRequest {
        path,
        tool: known_tool(tool.as_deref()),
    };
    if !files.keep(&label, request) {
        return Err("E_WINDOW: busy".into());
    }
    let _coming = crate::ending::coming(&app);
    let window = WebviewWindowBuilder::from_config(&app, &config)
        .and_then(|builder| builder.build())
        .map_err(|e| {
            files.claim(&label);
            format!("E_WINDOW: {e}")
        })?;
    crate::core_bridge::debug_log(format!("document window {label} made"));
    // Cascaded from the window it came from, as a second document window does.
    // By the scale of the screen that window is on (`geometry.rs`): in real
    // pixels a Mac placed it by the scale of the screen the new one was made on.
    if let Some((at, scale)) = from {
        let units = crate::geometry::Units::native();
        crate::geometry::move_to(&window, crate::geometry::stepped(at, scale, units, CASCADE));
    }
    // In front, also when Windows would keep it behind (a file
    // double-clicked while the person works in another program).
    crate::quick::raise(&window);
    Ok(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_windows_are_editors_and_quick_windows_are_not() {
        assert!(is_editor("main"));
        assert!(is_editor("doc-3"));
        assert!(is_doc_window("doc-1"));
        assert!(!is_editor("ring"));
        assert!(!is_editor("quick-2"));
    }

    fn request(path: &str, tool: Option<&str>) -> OpenRequest {
        OpenRequest {
            path: path.into(),
            tool: tool.map(str::to_string),
        }
    }

    #[test]
    fn only_the_main_window_takes_the_queue_and_a_document_window_its_own_file() {
        assert_eq!(taker("main"), Taker::Queue);
        assert_eq!(taker("doc-1"), Taker::OwnFile);
        assert_eq!(taker("doc-27"), Taker::OwnFile);
        for other in ["ring", "quick-1", "ask", "sort-zone", "", "Main", "main-2"] {
            assert_eq!(taker(other), Taker::Nothing, "{other}");
        }
    }

    /// Fails with the map of paths alone: the tool a file from outside was
    /// to open at was applied to the main window's document.
    #[test]
    fn a_document_window_claims_its_file_and_tool_once() {
        let files = DocWindowFiles::default();
        assert!(files.keep("doc-1", request("/docs/a.pdf", Some("print"))));
        assert!(files.keep("doc-2", request("/docs/b.pdf", None)));
        // Each window its own, whatever order they boot in.
        assert_eq!(files.claim("doc-2"), Some(request("/docs/b.pdf", None)));
        assert_eq!(
            files.claim("doc-1"),
            Some(request("/docs/a.pdf", Some("print")))
        );
        // A reload of the window opens nothing again.
        assert_eq!(files.claim("doc-1"), None);
        assert_eq!(files.claim("doc-9"), None);
    }

    #[test]
    fn only_the_editors_own_tools_go_with_a_file() {
        assert_eq!(known_tool(Some("fillSign")), Some("fillSign".into()));
        assert_eq!(known_tool(Some("print")), Some("print".into()));
        assert_eq!(known_tool(Some("ai")), Some("ai".into()));
        assert_eq!(known_tool(Some("javascript:alert(1)")), None);
        assert_eq!(known_tool(Some("")), None);
        assert_eq!(known_tool(None), None);
    }

    #[test]
    fn a_relative_or_missing_path_is_not_opened_in_a_window() {
        assert!(!is_openable(Path::new("report.pdf")));
        assert!(!is_openable(
            &std::env::temp_dir().join("warraq-no-such-file.pdf")
        ));
        let file =
            std::env::temp_dir().join(format!("warraq-doc-window-{}.pdf", std::process::id()));
        std::fs::write(&file, b"%PDF-1.4").unwrap();
        assert!(is_openable(&file));
        let _ = std::fs::remove_file(&file);
    }
}
