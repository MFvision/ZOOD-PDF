//! Warraq desktop shell.
//!
//! A thin Tauri 2 host around the shared web UI (`@warraq/ui`, served from
//! `apps/web/dist`). The host only provides what a browser cannot: native file
//! dialogs, file reads/writes limited to paths the user picked, OS
//! drag-and-drop, and commands into the natively linked `warraq-core`.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, Runtime, State, WindowEvent};
use tauri_plugin_fs::FsExt;

pub mod ai;
pub mod ai_health;
pub mod arrival;
pub mod ask;
pub mod batch;
pub mod cloud;
pub mod core_bridge;
pub mod decide;
pub mod doc_window;
pub mod drives;
pub mod ending;
pub mod fonts;
pub mod geometry;
pub mod kept;
pub mod kept_page;
pub mod library;
pub mod lnk;
pub mod menu;
pub mod neural;
pub mod open_queue;
pub mod packaged;
pub mod parked;
pub mod places;
pub mod presence;
pub mod print;
pub mod profile;
pub mod putaway;
pub mod quick;
pub mod quick_view;
pub mod quit;
pub mod recent;
pub mod remote;
pub mod ring;
pub mod save;
pub mod saved_signatures;
pub mod session;
pub mod share;
pub mod shelf;
pub mod shell_menu;
pub mod signing;
pub mod sort;
pub mod speech;
pub mod stall;
mod starting;
pub mod system;
pub mod updates;

/// Event sent to the webview when files are dropped on the window.
/// Payload: [`FileDropPayload`]. Every dropped path is added to the fs scope
/// before the event is emitted, so `read_file_bytes` accepts it afterwards.
pub const FILE_DROP_EVENT: &str = "warraq://file-drop";

/// Event sent while files are dragged over the window, so the interface can
/// show where they would go: the webview sees none of the HTML drag events.
/// Payload: [`FileDragPayload`].
pub const FILE_DRAG_EVENT: &str = "warraq://file-drag";

/// Event sent when a PDF was opened from outside while the app is already
/// running — double-clicked in Explorer, or "Open with" — so the window that
/// is open takes it instead of a second window starting. No payload: the
/// interface claims every waiting file with `open_requests`, the same as at
/// boot, so a file that arrives before the interface listens is not lost.
pub const OPEN_FILE_EVENT: &str = "warraq://open-file";

#[derive(Clone, Serialize)]
pub struct FileDropPayload {
    pub paths: Vec<String>,
    /// Where the files were let go, in CSS pixels from the webview's corner,
    /// and the scale they were made with (`geometry.rs`, `PagePoint`).
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

#[derive(Clone, Serialize)]
pub struct FileDragPayload {
    /// `over` while files are over the window (with where), `leave` when they
    /// have gone.
    pub kind: &'static str,
    pub x: f64,
    pub y: f64,
    /// The scale `x` and `y` were made with (`geometry.rs`, `PagePoint`).
    pub scale: f64,
}

/// Whether the drag now over the window carries files: text, links and
/// in-app drags carry none, and get no overlay.
static DRAGGING_FILES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Files named on the command line: `warraq-desktop report.pdf`, which is how
/// Explorer opens a double-clicked PDF. They wait in the open queue
/// (`open_queue.rs`) and are handed to the UI when it boots — or, when a
/// second launch passed them on, when `OPEN_FILE_EVENT` says so. It is also
/// the only way to exercise the whole desktop path — window, webview, core —
/// without a person at the screen, which is what `WARRAQ_DEBUG=1` then
/// reports on stdout.
///
/// Every existing file among a launch's arguments, a relative one taken from
/// where that launch started. Put in the file scope: a file named on the
/// command line is as explicit a choice as one picked in the dialog.
fn files_in_args<R: Runtime>(
    app: &AppHandle<R>,
    args: impl IntoIterator<Item = std::ffi::OsString>,
    cwd: Option<&std::path::Path>,
) -> Vec<PathBuf> {
    let files = open_queue::files_in_args(args, cwd, |path| path.is_file());
    allow_waiting(app, &files);
    files
}

/// A second launch of the app (the person double-clicked another PDF): its
/// files go to the window already open, which comes to the front, and the
/// second process exits (tauri-plugin-single-instance).
fn second_launch<R: Runtime>(app: &AppHandle<R>, args: Vec<String>, cwd: String) {
    // Several PDFs chosen together with ZOOD closed: the other starts come
    // while this one is still making its window (src/starting.rs). `setup`
    // takes them when it is done.
    let Some((args, cwd)) = EARLY.keep((args, cwd)) else {
        core_bridge::debug_log("second launch: kept until this copy is ready");
        return;
    };
    // Handed over in the instant ZOOD ends: a new start sees to it.
    let Some(coming) = ending::arrived(app, &args, &cwd) else {
        return;
    };
    let cwd = PathBuf::from(cwd);
    // A quick tool picked in the file manager: a small window of its own,
    // not the editor (src/quick.rs).
    if let Some(request) = quick::parse(&args, Some(&cwd)) {
        core_bridge::debug_log(format!("second launch quick = {request:?}"));
        ring::log("second launch: a quick tool, handed to this copy");
        quick::request(app, request);
        return;
    }
    let background = args.iter().skip(1).any(|a| a == ring::BACKGROUND_FLAG);
    let files = files_in_args(app, args.into_iter().map(Into::into), Some(&cwd));
    core_bridge::debug_log(format!("second launch files = {files:?}"));
    // The sign-in start, when a copy already runs: nothing to show.
    if !open_queue::editor_for_second_launch(background, files.len()) {
        ring::log("second launch: in the background, with no files; nothing shown");
        return;
    }
    ring::log(&format!(
        "second launch: {} files for the editor",
        files.len()
    ));
    // Waiting at once, in the order the launches came: three PDFs selected
    // in Explorer are three launches a few milliseconds apart.
    wait_for_editor(app, &files, None);
    // The window on a thread of its own. On Windows this runs inside the
    // message the second copy sent and waits on: building a window there
    // (a run kept in the background has no editor window yet) can deadlock
    // or be refused, as `quick::request` found, and the double-clicked file
    // then opened nothing.
    let app = app.clone();
    std::thread::spawn(move || {
        let _coming = coming;
        if !quick::show_editor(&app) {
            ring::log("second launch: the editor window could not open");
        }
        announce_open(&app);
    });
}

/// Starts that came before `setup` had run: until then the editor window and
/// the file scope are not ready, and a PDF opened from Finder that launches the
/// app (macOS sends it while the app is still starting) must only wait.
static EARLY: starting::Early<(Vec<String>, String)> = starting::Early::new();

/// PDFs opened from Finder — double-clicked, "Open With", dropped on the Dock
/// icon. macOS hands them over as `RunEvent::Opened` (an Apple Event), never
/// as arguments, so before this they were dropped without a word, whether
/// ZOOD was running or the open started it. They wait in the same queue as
/// Explorer's; while ZOOD runs, the editor comes to the front and is told.
#[cfg(target_os = "macos")]
fn opened_from_finder<R: Runtime>(app: &AppHandle<R>, urls: &[tauri::Url]) {
    let files = open_queue::files_in_urls(urls, |path| path.is_file());
    core_bridge::debug_log(format!("finder opened = {files:?}"));
    ring::log(&format!("finder opened {} files", files.len()));
    if files.is_empty() {
        return;
    }
    wait_for_editor(app, &files, None);
    // Still starting: `setup` lets the file be read, shows the editor, and
    // the page takes what waits when it boots.
    if !EARLY.is_ready() {
        return;
    }
    allow_waiting(app, &files);
    if !quick::show_editor(app) {
        ring::log("finder opened: the editor window could not open");
    }
    announce_open(app);
}

/// Lets the page read files opened from outside: one double-clicked or
/// named on the command line is as explicit a choice as one picked in the
/// open dialog.
fn allow_waiting<R: Runtime>(app: &AppHandle<R>, files: &[PathBuf]) {
    for path in files {
        if let Err(e) = app.fs_scope().allow_file(path) {
            eprintln!("warraq: cannot allow {}: {e}", path.display());
        }
    }
}

/// Puts `files` in the open queue, for the editor window to take.
fn wait_for_editor<R: Runtime>(app: &AppHandle<R>, files: &[PathBuf], tool: Option<&str>) {
    let Some(queue) = app.try_state::<open_queue::OpenQueue>() else {
        return;
    };
    for file in files {
        if !queue.push(file, tool) {
            ring::log("open: too many files waiting, one was left out");
        }
    }
}

/// Tells the main window that files wait for it. Always said, also to a
/// window made a moment ago: its page asks by itself when it boots and again
/// once it listens, so a word said too early is not a file lost (it was:
/// the page had asked, found nothing, and was not listening yet).
fn announce_open<R: Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window("main").is_some() {
        let _ = app.emit_to("main", OPEN_FILE_EVENT, ());
    }
}

/// Brings the editor to the front (opening it if this run started for a
/// quick tool only, or in the background) and hands it `file`, if any, with
/// the editor's tool to open the file at.
pub(crate) fn open_in_editor_at<R: Runtime>(
    app: &AppHandle<R>,
    file: Option<PathBuf>,
    tool: Option<&str>,
) {
    // Waiting before the window is shown or made, so a window that boots
    // this instant finds it.
    if let Some(file) = &file {
        wait_for_editor(app, std::slice::from_ref(file), tool);
    }
    quick::show_editor(app);
    if file.is_some() {
        announce_open(app);
    }
}

/// Opens a quick tool's result in the editor ("Open" beside a result), or a
/// file at the editor's tool for a quick tool that is the editor's (Sign).
#[tauri::command]
async fn quick_open_in_editor<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    tool: Option<String>,
) -> Result<(), String> {
    let file = PathBuf::from(&path);
    if !file.is_absolute() || !file.is_file() || !app.fs_scope().is_allowed(&file) {
        return Err(format!("E_SCOPE: {path} is not a result of this run"));
    }
    // "Sign" from the quick window: the file opens at Fill & sign.
    let tool = quick::EDITOR_TOOLS
        .iter()
        .find(|(quick_tool, _)| tool.as_deref() == Some(*quick_tool))
        .map(|(_, editor)| *editor);
    open_in_editor_at(&app, Some(file), tool);
    Ok(())
}

/// The files waiting for the window asking, oldest first, each consumed by
/// this call so a reload does not reopen it.
#[tauri::command]
fn open_requests<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    state: State<'_, open_queue::OpenQueue>,
) -> Vec<open_queue::OpenRequest> {
    let waiting = match doc_window::taker(window.label()) {
        // A document window has a file of its own (doc_window.rs).
        doc_window::Taker::OwnFile => {
            let own: Vec<_> = doc_window::take(&app, window.label()).into_iter().collect();
            if !own.is_empty() {
                core_bridge::debug_log(format!("open requests ({}) = {own:?}", window.label()));
            }
            return own;
        }
        // Only the editor takes them: a quick window or the ring asking by
        // mistake must not swallow a file meant for it.
        doc_window::Taker::Nothing => return Vec::new(),
        doc_window::Taker::Queue => state.take_all(),
    };
    core_bridge::debug_log(format!("open requests = {waiting:?}"));
    waiting
}

/// A line from the interface into the `WARRAQ_DEBUG` log: what EmbedPDF did in
/// the webview — a document opened, pages drawn, an error — which the host
/// cannot see for itself. Silent unless `WARRAQ_DEBUG` is set.
#[tauri::command]
fn ui_log(message: String) {
    core_bridge::debug_log(format!("ui: {message}"));
}

/// A check the interface runs by itself once the startup file is open, named
/// by `WARRAQ_SELFCHECK` and only with `WARRAQ_DEBUG` set: `ocr` reads the
/// file with Scan & OCR, `ocr-clean` cleans it up first, `batch:<folder>`
/// runs a batch over the PDFs in that folder and writes each result beside
/// its original, and `open-save:<file>` changes the open document, saves it
/// to that new file, reads it back and opens it. It is how recognition, the
/// batch and a save inside this webview — Tesseract's worker and WebAssembly
/// under the host's security policy, reads and writes through this host —
/// are checked from the log, without a person at the screen. `None` in every
/// ordinary run.
#[tauri::command]
fn debug_selfcheck<R: Runtime>(app: AppHandle<R>) -> Option<String> {
    std::env::var_os("WARRAQ_DEBUG")?;
    let check = std::env::var("WARRAQ_SELFCHECK").ok()?;
    let allowed = match selfcheck_of(&check)? {
        SelfCheck::Reading => true,
        // Named by whoever started the check: as if chosen in the panel.
        SelfCheck::Batch(dir) => {
            dir.is_dir() && app.fs_scope().allow_directory(&dir, false).is_ok()
        }
        // A new file only, in a folder that is there: the check never writes
        // over a file that exists.
        SelfCheck::OpenSave(file) => {
            file.parent().is_some_and(|dir| dir.is_dir())
                && !file.exists()
                && app.fs_scope().allow_file(&file).is_ok()
        }
    };
    allowed.then_some(check)
}

/// What `WARRAQ_SELFCHECK` asks for.
#[derive(Debug, PartialEq, Eq)]
enum SelfCheck {
    /// `ocr`, `ocr-clean`: nothing more is let in.
    Reading,
    /// `batch:<folder>`: that folder is let be read and written.
    Batch(PathBuf),
    /// `open-save:<file>`: that one file, a PDF by name, is let be written.
    OpenSave(PathBuf),
}

/// Reads `WARRAQ_SELFCHECK`. Paths must be absolute, and a save's target
/// named as a PDF; anything else is no check at all.
fn selfcheck_of(check: &str) -> Option<SelfCheck> {
    if let Some(folder) = check.strip_prefix("batch:") {
        let dir = PathBuf::from(folder);
        return dir.is_absolute().then_some(SelfCheck::Batch(dir));
    }
    if let Some(file) = check.strip_prefix("open-save:") {
        let file = PathBuf::from(file);
        let pdf = file
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
        return (file.is_absolute() && pdf).then_some(SelfCheck::OpenSave(file));
    }
    matches!(check, "ocr" | "ocr-clean").then_some(SelfCheck::Reading)
}

/// Opens a web or e-mail address in the system's browser or mail app, once
/// the person has confirmed it in the interface (`links/openLink.ts`). The
/// address is checked again here — only `http`, `https` and `mailto` — and
/// handed to the system's opener as one argument, never through a shell.
// Off the main thread on Windows, where it draws every window (`stall.rs`).
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
fn open_url(url: String) -> Result<(), String> {
    // An e-mail address is opened without `attach` fields (`safe_uri`).
    let Some(url) = warraq_core::safe_uri(&url) else {
        return Err("E_LINK: only web and e-mail addresses are opened".into());
    };
    let mut child = opener(&url).spawn().map_err(|e| format!("E_LINK: {e}"))?;
    // Reaped once the opener hands the address over and exits.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub(crate) fn opener(url: &str) -> std::process::Command {
    #[cfg(target_os = "macos")]
    let (program, before): (&str, &[&str]) = ("/usr/bin/open", &[]);
    #[cfg(target_os = "windows")]
    let (program, before): (&str, &[&str]) = ("rundll32", &["url.dll,FileProtocolHandler"]);
    #[cfg(all(unix, not(target_os = "macos")))]
    let (program, before): (&str, &[&str]) = ("xdg-open", &[]);
    let mut command = std::process::Command::new(program);
    command.args(before).arg(url);
    command
}

/// Version of the natively linked core, so the UI can show that the desktop
/// build and the WASM build carry the same `warraq-core`.
#[tauri::command]
fn core_version() -> String {
    warraq_core::version()
}

/// Reads a whole file and returns its bytes as a raw IPC response (an
/// `ArrayBuffer` on the JS side; no JSON array of numbers for multi-megabyte
/// PDFs). Only paths the user chose through the dialog plugin, or dropped on
/// the window, are in the fs scope; anything else is refused with `E_SCOPE`.
/// Off the main thread, so a large file does not freeze every window.
#[tauri::command(async)]
fn read_file_bytes<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let path = std::path::PathBuf::from(path);
    if !path.is_absolute() {
        return Err(format!(
            "E_SCOPE: path must be absolute: {}",
            path.display()
        ));
    }
    if !session::is_chosen(&app, &path) {
        let refused = format!(
            "E_SCOPE: {} was not chosen through the file dialog or dropped on the window",
            path.display()
        );
        core_bridge::debug_log(&refused);
        return Err(refused);
    }
    // Bounded: a file of many gigabytes (or one that never ends) is refused
    // with E_TOO_BIG instead of taking every byte of memory and the app with it.
    let read = save::read_bounded(&path, save::MAX_OPEN_BYTES);
    core_bridge::debug_log(format!(
        "read {} -> {}",
        path.display(),
        match &read {
            Ok(bytes) => format!("{} bytes", bytes.len()),
            Err(e) => e.clone(),
        }
    ));
    // "No such file", for a file whose whole drive is not connected.
    let read = read.map_err(|e| {
        if drives::Drives::default().away(&path) {
            format!("E_AWAY: the drive of {} is not connected", path.display())
        } else {
            e
        }
    });
    read.map(tauri::ipc::Response::new)
}

/// Takes the folder the app was started in off the places Windows looks for a
/// library in. Windows starts an app in the folder of the file that was double
/// clicked, and a library that is asked for by its name and is nowhere else
/// would be taken from there: from beside a PDF somebody sent (2027-01-01).
/// The app's own folder and Windows' own stay. A Mac does not look there for
/// an app that names its libraries in full, as this one does.
fn forget_the_start_folder() {
    #[cfg(windows)]
    // SAFETY: an empty text, its closing zero alone, is what the call takes
    // for this. It fails only for a text that is no path.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDllDirectoryW(&0);
    }
}

/// Builds and runs the Tauri application. On iOS and Android (Tauri 2's
/// mobile targets, not built yet: docs/STATUS.md) this is the app's entry
/// point, as `main` is on the desktop.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    forget_the_start_folder();
    // Until this start is the app, or has handed its files to the one that is.
    let turn = starting::turn();
    tauri::Builder::default()
        // First, so a second launch hands its file over before anything else
        // of it starts.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            second_launch(app, args, cwd)
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // Updates from the stable channel on GitHub (src/updates.rs).
        .plugin(tauri_plugin_updater::Builder::new().build())
        // The macOS menu bar is the UI's model (src/menu.rs); until the UI
        // sends it, Tauri's default menu stands in.
        .manage(menu::MenuState::default())
        .manage(quit::OpenState::default())
        .manage(quit::TypingState::default())
        // Files opened from outside wait here (src/open_queue.rs). Made with
        // the app, before `setup`: macOS hands over a PDF that launched the
        // app before `setup` runs, and a quick "Sign" this run started for
        // needs it there too.
        .manage(open_queue::OpenQueue::default())
        // Cloud drives: the sign-in under way and the system's credential store.
        .manage(cloud::CloudState::default())
        // The Library's walks under way, and its folder watcher.
        .manage(library::LibraryState::default())
        // The on-device model: its downloads and its engine thread; and the
        // person's details for filling forms, in the system's credential store.
        .manage(ai::AiState::default())
        .manage(decide::DecideState::default())
        .manage(ask::tidy::TidyState::default())
        .manage(neural::NeuralState::default())
        .manage(profile::ProfileState::default())
        .manage(saved_signatures::SavedSignaturesState::default())
        .manage(fonts::FontState::default())
        .manage(recent::RecentState::default())
        .manage(kept_page::KeptPageState::default())
        .manage(session::SessionState::default())
        .manage(places::PlacesState::default())
        .manage(updates::UpdateState::default())
        .manage(updates::UnsavedState::default())
        .manage(quit::AskingState::default())
        .manage(remote::RemoteState::default())
        .manage(remote::twin::TwinState::default())
        .manage(ask::AskState::default())
        .manage(ask::talk::TalkState::default())
        .on_menu_event(|app, event| match event.id().as_ref() {
            ring::TRAY_OPEN => {
                quick::show_editor(app);
            }
            // The tray's Quit asks as the menu's does: it ended the app with
            // unsaved changes and all.
            ring::TRAY_QUIT => quit::quit_asking(app),
            menu::QUIT_ID => quit::quit_asking(app),
            id if presence::on_menu(app, id) => {}
            id => menu::forward(app, id),
        })
        // Points warraq-render at the bundled PDFium and starts the core thread
        // before the window can invoke anything (see `core_bridge`).
        .setup(move |app| {
            turn.over();
            // First: what holds the main thread up is written down (src/stall.rs).
            stall::start(app.handle());
            // Before any window is made: what its page stored just before ZOOD
            // was ended by force (src/kept_page.rs).
            app.handle().plugin(kept_page::hand_over(app.handle()))?;
            // Before any model works in this run: whether the last one ended in
            // the middle of a model's work (src/ai_health.rs).
            if let Ok(dir) = app.path().app_data_dir() {
                ai_health::start(dir);
            }
            let bridge = core_bridge::setup(app.handle());
            println!("warraq: core engine = {}", bridge.engine());
            app.manage(bridge);
            // The Library's folders and files, readable again (src/places.rs).
            places::restore(app.handle());
            // "Keep the remote ready": paired phones find the PC from launch
            // (off unless the person turned it on; src/remote/mod.rs).
            remote::start_if_ready(app.handle());
            // One mouse and keyboard for two computers, if it was left on
            // (off unless the person paired one; src/remote/twin.rs).
            remote::twin::start_if_on(app.handle());

            app.manage(quick::QuickState::default());
            app.manage(sort::SortState::default());
            // Finder's "Quick PDF tools" service (src/shell_menu.rs).
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                shell_menu::services::register(move |files| {
                    quick::request(&handle, quick::QuickRequest { tool: None, files });
                });
            }

            // Started for a quick tool: its window only, no editor. Otherwise
            // the editor (`create: false` in tauri.conf.json, so that a quick
            // launch never flashes it).
            let args: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            // Started at sign-in to keep the quick tools ready: no window,
            // only the tray icon and the ring (src/ring.rs).
            let hidden = args.iter().skip(1).any(|a| a == ring::BACKGROUND_FLAG);
            ring::start(app.handle(), hidden);
            ask::start(app.handle());
            presence::start(app.handle());
            putaway::start(app.handle());
            #[cfg(target_os = "macos")]
            if hidden {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            app.manage(doc_window::DocWindowFiles::default());
            let quick = quick::parse(&args, None);
            let for_quick = quick.is_some();
            let startup = if let Some(request) = quick {
                core_bridge::debug_log(format!("command line quick = {request:?}"));
                quick::request(app.handle(), request);
                Vec::new()
            } else {
                // Also when started in the background: `--background` with a
                // file named beside it opened nothing.
                files_in_args(app.handle(), std::env::args_os(), None)
            };
            core_bridge::debug_log(format!("command line files = {startup:?}"));

            // Waiting before the window is made, so its page finds them
            // when it first asks.
            let waiting = match app.try_state::<open_queue::OpenQueue>() {
                Some(queue) => {
                    for file in &startup {
                        queue.push(file, None);
                    }
                    queue.waiting_paths()
                }
                None => startup.clone(),
            };
            // PDFs Finder handed over while the app was starting wait there
            // too. They were not named in the arguments: readable from now.
            #[cfg(target_os = "macos")]
            allow_waiting(app.handle(), &waiting);
            // A launch for a quick tool shows its own window only, and one in
            // the background none, unless files wait: `--background` with a
            // file named beside it opened nothing, and sat in the tray.
            let editor = if for_quick {
                !waiting.is_empty()
            } else {
                open_queue::editor_at_start(hidden, waiting.len())
            };
            if editor {
                quick::show_editor(app.handle());
            }
            // The starts that came meanwhile, in their order: in the queue
            // before the new window's page first asks for it.
            for (args, cwd) in EARLY.ready() {
                second_launch(app.handle(), args, cwd);
            }
            Ok(())
        })
        .invoke_handler(stall::timed(tauri::generate_handler![
            core_version,
            debug_selfcheck,
            open_url,
            read_file_bytes,
            save::save_file,
            open_requests,
            doc_window::open_document_window,
            ui_log,
            core_bridge::core_engine,
            core_bridge::doc_open,
            core_bridge::doc_close,
            core_bridge::doc_page_count,
            core_bridge::doc_page_size,
            core_bridge::doc_page_sizes,
            core_bridge::doc_render_page,
            core_bridge::doc_extract_text,
            core_bridge::doc_text_lines,
            core_bridge::doc_search,
            core_bridge::doc_metadata,
            core_bridge::doc_paragraphs,
            core_bridge::doc_replace_paragraph,
            core_bridge::doc_add_text,
            core_bridge::doc_save,
            core_bridge::core_call,
            print::print_available,
            print::print_mode,
            print::print_pdf,
            print::print_webview,
            signing::net_exchange,
            signing::pkcs11_certificates,
            signing::pkcs11_sign,
            cloud::cloud_auth_listen,
            cloud::cloud_auth_wait,
            cloud::cloud_auth_cancel,
            cloud::cloud_token,
            cloud::cloud_has_session,
            cloud::cloud_forget,
            cloud::cloud_http,
            menu::set_menu,
            batch::batch_list_folder,
            batch::batch_write,
            library::library_scan_start,
            library::library_scan_stop,
            library::library_read_file,
            library::library_stat,
            library::library_index_path,
            library::library_index_save,
            library::library_index_load,
            library::library_index_list,
            library::library_index_delete,
            library::library_watch_start,
            library::library_watch_stop,
            ai::ai_model_status,
            ai::ai_model_download,
            ai::ai_model_cancel_download,
            ai::ai_model_delete,
            ai::ai_runtime,
            ai::ai_memory_bytes,
            ai::ai_generate,
            ai::ai_count_tokens,
            ai::ai_cancel,
            decide::ai_decide,
            decide::ai_decide_warm,
            profile::profile_get,
            profile::profile_set,
            profile::profile_delete,
            saved_signatures::saved_signatures_get,
            saved_signatures::saved_signatures_set,
            fonts::font_installed,
            kept_page::page_keep,
            recent::recent_remember,
            recent::recent_path,
            recent::recent_forget,
            session::session_save,
            session::session_load,
            places::library_places_remember,
            places::library_places_forget,
            updates::update_check,
            updates::update_install,
            updates::unsaved_report,
            quit::open_report,
            quit::typing_report,
            quit::unsaved_answer,
            quit::quit_ask_get,
            quit::quit_ask_set,
            quit::close_words,
            updates::unsaved_total,
            quick::quick_job,
            quick::quick_close,
            quick::quick_settled,
            quick::quick_note,
            quick::quick_outcome,
            quick_open_in_editor,
            shell_menu::shell_menu_set,
            shell_menu::shell_menu_state,
            ring::ring_pick,
            ring::ring_phone,
            ring::ring_take,
            ring::ring_done,
            ring::ring_configure,
            ring::ring_settings,
            quick_view::peek_current,
            quick_view::peek_close,
            quick_view::peek_picture,
            quick_view::peek_open,
            sort::sort_job,
            sort::sort_look,
            sort::sort_made,
            sort::sort_apply,
            sort::sort_undo,
            sort::sort_close,
            sort::sort_listen,
            sort::sort_voice,
            shelf::shelf_items,
            shelf::shelf_remove,
            shelf::shelf_clear,
            shelf::shelf_made,
            shelf::shelf_hold,
            shelf::shelf_collapse,
            shelf::shelf_drag,
            shelf::shelf_open,
            shelf::shelf_reveal,
            shelf::shelf_sort,
            shelf::shelf_quick,
            shelf::shelf_has_phone,
            shelf::shelf_phone,
            sort::zone_keep,
            sort::zone_took,
            sort::zone_act,
            sort::zone_note,
            sort::zone_made,
            sort::zone_undo_made,
            sort::zone_show_made,
            sort::zone_print_made,
            putaway::putaway_get,
            putaway::putaway_set,
            putaway::putaway_places,
            putaway::putaway_now,
            putaway::putaway_undo,
            putaway::putaway_show,
            putaway::putaway_log,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_status,
            remote::remote_pc_control,
            remote::remote_forget,
            remote::remote_clipboard,
            remote::remote_keep_ready,
            ask::ask_configure,
            ask::access::ask_access,
            ask::access::ask_allow,
            ask::ask_pause,
            ask::ask_settings,
            ask::ask_resize,
            ask::ask_hide,
            ask::ask_window_ready,
            ask::ask_stop,
            ask::ask_listen_again,
            ask::ask_notch,
            ask::ask_type_instead,
            ask::ask_point,
            ask::ask_point_last,
            ask::ask_guide_end,
            ask::ask_island_aside,
            ask::guide::ask_look_again,
            ask::guide::ask_watch_clicks,
            ask::guide::ask_click,
            ask::book::ask_book,
            ask::book::ask_document,
            ask::book::ask_command,
            ask::book::ask_command_stop,
            ask::book::ask_relay_reply,
            ask::book::ask_open_editor,
            ask::controls::ask_controls,
            presence::presence_ask,
            presence::presence_settings,
            presence::presence_configure,
            ask::ask_transcribe,
            ask::ask_microphones,
            ask::talk::talk_listen,
            ask::talk::talk_stop,
            ask::talk::talk_drop,
            ask::talk::talk_transcribe,
            ask::ask_think,
            ask::ask_moment,
            ask::ask_file_sizes,
            ask::ask_step_tool,
            ask::made::ask_made_check,
            ask::made::ask_made_open,
            ai_health::ai_struck,
            ai_health::ai_forgive,
            ask::tidy::ask_tidy_plan,
            ask::tidy::ask_tidy_apply,
            ask::tidy::ask_tidy_last,
            ask::tidy::ask_tidy_undo,
            ask::ask_open,
            ask::ask_type,
            ask::ask_paste,
            ask::ask_shortcut,
            ask::deck::ask_save_deck,
            ask::web::ask_web_search,
            ask::web::ask_web_read,
            ask::ask_copy,
            ask::ask_undo,
            ask::still::ask_stop_acting,
            ask::still::ask_hear_esc,
            ask::ask_window_png,
            remote::remote_give,
            arrival::arrival_last,
            remote::remote_send,
            remote::remote_fullscreen,
            remote::remote_pair_answer,
            remote::twin::twin_status,
            remote::twin::twin_find,
            remote::twin::twin_pair,
            remote::twin::twin_set,
            remote::twin::twin_forget,
            remote::twin::twin_offer,
            share::share_prepare,
            share::share_email,
            speech::speech_engine,
            speech::speech_voices,
            speech::speech_speak,
            speech::speech_stop,
            speech::speech_pause,
            speech::speech_resume,
            speech::speech_open_settings,
            neural::speech_neural_voices,
            neural::speech_neural_download,
            neural::speech_neural_cancel_download,
            neural::speech_neural_delete,
            neural::speech_synthesize,
            system::system_user_name,
            system::open_default_apps,
        ]))
        .on_window_event(|window, event| {
            // A window with unsaved changes asks before it closes (src/quit.rs).
            if let WindowEvent::CloseRequested { api, .. } = event {
                quit::close_asking(window, api);
                return;
            }
            // The phone remote looks at the document window used last.
            if let WindowEvent::Focused(true) = event {
                remote::desk::focused(window.app_handle(), window.label());
                return;
            }
            if let WindowEvent::Destroyed = event {
                let app = window.app_handle();
                remote::desk::gone(app, window.label());
                if let Some(bridge) = app.try_state::<core_bridge::CoreBridge>() {
                    bridge.window_closed(window.label());
                }
                // A quick tool's window closed by its own button: Ask ZOOD, if it waits on it, is told.
                quick::window_gone(app, window.label());
                // Its chat's microphone closes with it.
                ask::talk::closed(app, window.label());
                ending::end_if_done(app, Some(window.label()));
                return;
            }
            let WindowEvent::DragDrop(drag) = event else {
                return;
            };
            // Files let go on the ring (src/ring.rs).
            if window.label() == ring::LABEL {
                let at = match drag {
                    DragDropEvent::Enter { position, .. }
                    | DragDropEvent::Over { position }
                    | DragDropEvent::Drop { position, .. } => {
                        Some(geometry::drag_point(window, position))
                    }
                    _ => None,
                };
                ring::on_drag(window, drag, at);
                return;
            }
            // Files let go on ZOOD's drop zone or on the ZOOD bubble: sorted (src/sort.rs).
            if window.label() == sort::ZONE_LABEL {
                let at = match drag {
                    DragDropEvent::Enter { position, .. }
                    | DragDropEvent::Over { position }
                    | DragDropEvent::Drop { position, .. } => {
                        Some(geometry::drag_point(window, position))
                    }
                    _ => None,
                };
                sort::on_drag(window, drag, at);
                return;
            }
            if window.label() == presence::BUBBLE_LABEL {
                presence::on_drag(window, drag);
                return;
            }
            // Forward OS file drops to the webview, after allowing the dropped
            // files in the fs scope (a drop is as explicit a choice as a dialog).
            match drag {
                DragDropEvent::Enter { paths, position } => {
                    let files = paths.iter().any(|p| lnk::file_of(p).is_some());
                    ring::log("files dragged over the main window");
                    DRAGGING_FILES.store(files, std::sync::atomic::Ordering::Relaxed);
                    if files {
                        let at = geometry::drag_point(window, position);
                        let _ = window.emit_to(
                            window.label(),
                            FILE_DRAG_EVENT,
                            FileDragPayload {
                                kind: "over",
                                x: at.x,
                                y: at.y,
                                scale: at.scale,
                            },
                        );
                    }
                }
                DragDropEvent::Over { position } => {
                    if DRAGGING_FILES.load(std::sync::atomic::Ordering::Relaxed) {
                        let at = geometry::drag_point(window, position);
                        let _ = window.emit_to(
                            window.label(),
                            FILE_DRAG_EVENT,
                            FileDragPayload {
                                kind: "over",
                                x: at.x,
                                y: at.y,
                                scale: at.scale,
                            },
                        );
                    }
                }
                DragDropEvent::Leave => {
                    DRAGGING_FILES.store(false, std::sync::atomic::Ordering::Relaxed);
                    let _ = window.emit_to(
                        window.label(),
                        FILE_DRAG_EVENT,
                        FileDragPayload {
                            kind: "leave",
                            x: 0.0,
                            y: 0.0,
                            scale: 0.0,
                        },
                    );
                }
                DragDropEvent::Drop { paths, position } => {
                    DRAGGING_FILES.store(false, std::sync::atomic::Ordering::Relaxed);
                    let _ = window.emit_to(
                        window.label(),
                        FILE_DRAG_EVENT,
                        FileDragPayload {
                            kind: "leave",
                            x: 0.0,
                            y: 0.0,
                            scale: 0.0,
                        },
                    );
                    let scope = window.app_handle().fs_scope();
                    let files: Vec<String> = paths
                        .iter()
                        .filter_map(|p| lnk::file_of(p))
                        .map(|p| {
                            if let Err(e) = scope.allow_file(&p) {
                                eprintln!("warraq: cannot allow dropped file {}: {e}", p.display());
                            }
                            p.to_string_lossy().into_owned()
                        })
                        .collect();
                    if !files.is_empty() {
                        let at = geometry::drag_point(window, position);
                        let _ = window.emit_to(
                            window.label(),
                            FILE_DROP_EVENT,
                            FileDropPayload {
                                paths: files,
                                x: at.x,
                                y: at.y,
                                scale: at.scale,
                            },
                        );
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Warraq")
        .run(|app, event| {
            // Kept ready in the background: closing the last window does not
            // end the app (the tray's Quit does). Nor while the next window
            // is being made, or was asked for just now (src/ending.rs).
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
                if !ending::settle(app, *code) {
                    api.prevent_exit();
                }
            }
            // A PDF opened from Finder (double-click, Open With, the Dock icon).
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                opened_from_finder(app, urls);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                quick::show_editor(app);
            }
            // Quit must not reach the C++ static destructors: ggml-metal's
            // device destructor asserts that no model is still loaded, and the
            // core, decide and AI threads still hold theirs, so Quit (Cmd+Q,
            // the menu, the tray) aborted with a crash report. exit() runs its
            // handlers newest first, so one registered now, after those
            // destructors, runs before them and ends the process. Tauri's own
            // cleanup and an update's restart still happen before exit().
            // Quitting in the middle of an answer is not the model failing the computer.
            if let tauri::RunEvent::Exit = event {
                if let Some(dir) = ai_health::dir() {
                    ai_health::end(dir);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Exit = event {
                extern "C" fn end_now() {
                    use std::io::Write;
                    let _ = std::io::stdout().flush();
                    let _ = std::io::stderr().flush();
                    unsafe { libc::_exit(0) };
                }
                unsafe { libc::atexit(end_now) };
            }
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_selfcheck_is_one_of_the_named_ones_or_nothing() {
        assert_eq!(selfcheck_of("ocr"), Some(SelfCheck::Reading));
        assert_eq!(selfcheck_of("ocr-clean"), Some(SelfCheck::Reading));
        for nothing in [
            "",
            "save",
            "open-save",
            "OCR",
            "ocr ",
            "batch",
            "delete:/tmp",
        ] {
            assert_eq!(selfcheck_of(nothing), None, "{nothing:?}");
        }
    }

    #[test]
    fn a_selfcheck_names_absolute_paths_only_and_saves_to_a_pdf_only() {
        let dir = std::env::temp_dir();
        let batch = format!("batch:{}", dir.display());
        assert_eq!(selfcheck_of(&batch), Some(SelfCheck::Batch(dir.clone())));
        assert_eq!(selfcheck_of("batch:some/folder"), None);
        let file = dir.join("حفظ selfcheck.PDF");
        let save = format!("open-save:{}", file.display());
        assert_eq!(selfcheck_of(&save), Some(SelfCheck::OpenSave(file)));
        assert_eq!(selfcheck_of("open-save:saved.pdf"), None);
        let other = format!("open-save:{}", dir.join("saved.docx").display());
        assert_eq!(selfcheck_of(&other), None);
        let none = format!("open-save:{}", dir.join("saved").display());
        assert_eq!(selfcheck_of(&none), None);
    }
}
