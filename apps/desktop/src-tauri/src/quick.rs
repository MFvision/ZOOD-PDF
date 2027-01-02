//! Quick tools: PDF work done from the file manager without opening the
//! editor — the owner's ask after Filee (github.com/KnifeLemon/Filee, MIT),
//! whose idea this follows; none of its code is used here.
//!
//! The person right-clicks files in Explorer or Finder and picks a tool
//! (compress, to Word, to pictures, OCR, combine, protect, rotate, make a
//! PDF of a picture or an Office file). The app starts — or the copy already
//! running is told, through the single-instance plugin — with
//!
//! ```text
//! warraq-desktop --quick [--tool=<id>] <file> [<file> …]
//! ```
//!
//! and opens a small window of its own, not the editor: the files, the tool
//! (or the tools to choose from), its few options and a Run button. Results
//! are written beside the originals by the batch's own writer
//! (`batch_write`), never over a file. The window runs the same steps as the
//! batch (`packages/ui/src/batch/steps.ts`) through the same core.
//!
//! Explorer starts one process per selected file; requests that arrive close
//! together for the same tool are gathered into one window (`GATHER`), so
//! "Combine" on five files is one window with five files.
//!
//! Every file named here is put in the file scope: picking it in the file
//! manager is as explicit a choice as picking it in the open panel.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_fs::FsExt;

use crate::starting::{Asked, Making};

pub const QUICK_FLAG: &str = "--quick";
const TOOL_PREFIX: &str = "--tool=";
/// The tools a menu entry may name; the window offers them all when none is named.
pub const TOOLS: &[&str] = &[
    "compress",
    "word",
    "excel",
    "powerpoint",
    "text",
    "images",
    "jpg",
    "webp",
    "ocr",
    "combine",
    "protect",
    "unlock",
    "rotate",
    "extract",
    "split",
    "resize",
    "numbers",
    "watermark",
    "sign",
    "topdf",
];
/// The tool that is the editor's own: its file opens there, at that tool.
pub const EDITOR_TOOLS: &[(&str, &str)] = &[("sign", "fillSign")];
/// The tools whose window is the document itself, its pages there to choose
/// from or to cut between: those that ask (`mode: 'ask'` in
/// `packages/ui/src/quick/plan.ts`; `tests/desktop_contract.rs` keeps the two
/// the same).
pub const PAGE_TOOLS: &[&str] = &[
    "split",
    "extract",
    "resize",
    "watermark",
    "protect",
    "unlock",
];
/// The window opens once no request for the same tool has come for this long.
const GATHER: Duration = Duration::from_millis(450);
/// The most waits of [`GATHER`] for one window: a minute and a half.
const MAX_GATHERS: u32 = 200;
/// A quick window that has not asked for its job by then is shown again and
/// the log says so (the owner's right-click did nothing while ZOOD ran in
/// the tray, and nothing said why).
const ASK_WITHIN: Duration = Duration::from_secs(12);
const WINDOW_PREFIX: &str = "quick-";

/// One quick request, as parsed from a launch's arguments.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuickRequest {
    pub tool: Option<String>,
    pub files: Vec<PathBuf>,
}

/// What a quick window works on, handed to it once it asks (`quick_job`).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct QuickJob {
    pub tool: Option<String>,
    pub files: Vec<QuickFile>,
    /// Set when Ask ZOOD asked for this as a step of a request: the island
    /// is told how it ended (`TOOL_DONE_EVENT`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket: Option<u32>,
}

/// A quick tool that Ask ZOOD started as one step of a request has ended:
/// its window reported what it made, or was closed. Payload: [`ToolDone`].
pub const TOOL_DONE_EVENT: &str = "ask://tool-done";

/// To a quick window Ask ZOOD had opened: the person stopped the request.
pub const STOP_EVENT: &str = "quick://stop";

/// How a quick tool run for Ask ZOOD ended.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolDone {
    pub ticket: u32,
    pub tool: Option<String>,
    /// The files it wrote, each there on the disk when this was sent.
    pub made: Vec<QuickFile>,
    pub failed: u32,
    /// The window was closed before the tool reported anything.
    pub closed: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct QuickFile {
    pub name: String,
    pub path: String,
    pub size: u64,
}

#[derive(Default)]
pub struct QuickState {
    /// Requests being gathered, by tool ("" for none).
    gathering: Mutex<HashMap<String, Vec<PathBuf>>>,
    /// Each open quick window's job, by window label.
    jobs: Mutex<HashMap<String, QuickJob>>,
    /// Quick windows whose work is done, closed when the next one opens.
    settled: Mutex<HashSet<String>>,
    /// Quick windows that have asked for their job: their page is up.
    taken: Mutex<HashSet<String>>,
    next: AtomicU32,
    /// Requests Ask ZOOD made as a step of a list, by tool, until their
    /// window opens: the ticket the island waits on, and the act's number
    /// (`ask/still.rs`).
    tickets: Mutex<HashMap<String, (u32, u64)>>,
    next_ticket: AtomicU32,
    /// The act each quick window of Ask ZOOD's works for, by window label.
    acts: Mutex<HashMap<String, u64>>,
    /// Quick windows whose request the person stopped before they had their job.
    stopped: Mutex<HashSet<String>>,
    /// Quick windows that have said how their work ended.
    reported: Mutex<HashSet<String>>,
    /// What quick windows wrote in this run: the only files a later step of
    /// the same request may be run on besides the ones selected.
    made: Mutex<HashSet<PathBuf>>,
}

/// The most results remembered for a later step.
const MAX_MADE: usize = 2000;

/// The quick request in a launch's arguments (after the program's own name),
/// or `None` when the launch is not one. Relative paths are taken from `cwd`;
/// names that are not existing files, and a tool not in [`TOOLS`], are
/// dropped. A request with no file left is still one (the window says so).
pub fn parse(args: &[String], cwd: Option<&Path>) -> Option<QuickRequest> {
    let mut rest = args.iter().skip(1).skip_while(|a| a.as_str() != QUICK_FLAG);
    rest.next()?;
    let mut tool = None;
    let mut files = Vec::new();
    for arg in rest {
        if let Some(id) = arg.strip_prefix(TOOL_PREFIX) {
            tool = TOOLS.iter().find(|t| **t == id).map(|t| t.to_string());
            continue;
        }
        if arg.starts_with("--") {
            continue;
        }
        let path = PathBuf::from(arg);
        let path = match cwd {
            Some(cwd) if path.is_relative() => cwd.join(path),
            _ => path,
        };
        if path.is_file() {
            files.push(path);
        }
    }
    let mut once = Vec::new();
    gather(&mut once, files);
    Some(QuickRequest { tool, files: once })
}

/// Adds a request's files to those gathered for its tool, each once. All of
/// them: a file dropped here would be missing from what the tool makes, with
/// nobody told.
fn gather(gathered: &mut Vec<PathBuf>, files: Vec<PathBuf>) {
    let mut seen: HashSet<PathBuf> = gathered.iter().cloned().collect();
    for file in files {
        if seen.insert(file.clone()) {
            gathered.push(file);
        }
    }
}

/// Waits for the requests of one tool to stop arriving. `count` is how many
/// files have come, `pause` waits a [`GATHER`]. A pause in which nothing came
/// is the end; so is [`MAX_GATHERS`], should files come for ever.
fn until_all_came(count: impl Fn() -> usize, mut pause: impl FnMut()) {
    let mut had = count();
    for _ in 0..MAX_GATHERS {
        pause();
        let has = count();
        if has == had {
            return;
        }
        had = has;
    }
}

/// Takes a request: its files go in the file scope, and a window opens once
/// requests for the same tool stop arriving.
pub fn request<R: Runtime>(app: &AppHandle<R>, request: QuickRequest) {
    crate::ring::log(&format!(
        "quick: asked for {} with {} files",
        request.tool.as_deref().unwrap_or("any tool"),
        request.files.len()
    ));
    let coming = crate::ending::coming(app);
    let scope = app.fs_scope();
    for file in &request.files {
        if let Err(e) = scope.allow_file(file) {
            eprintln!("warraq: cannot allow {}: {e}", file.display());
        }
    }
    // Signing is done in the editor, on the first file.
    if let Some((_, editor_tool)) = EDITOR_TOOLS
        .iter()
        .find(|(tool, _)| request.tool.as_deref() == Some(*tool))
    {
        crate::open_in_editor_at(app, request.files.into_iter().next(), Some(editor_tool));
        return;
    }
    let Some(state) = app.try_state::<QuickState>() else {
        return;
    };
    let key = request.tool.clone().unwrap_or_default();
    let first = {
        let Ok(mut gathering) = state.gathering.lock() else {
            return;
        };
        let first = !gathering.contains_key(&key);
        gather(gathering.entry(key.clone()).or_default(), request.files);
        first
    };
    if !first {
        return;
    }
    let app = app.clone();
    // A thread of its own: building a window from an event handler of the
    // main thread can deadlock on Windows.
    std::thread::spawn(move || {
        let Some(state) = app.try_state::<QuickState>() else {
            return;
        };
        until_all_came(
            || {
                let gathering = state.gathering.lock();
                gathering.map_or(0, |all| all.get(&key).map_or(0, Vec::len))
            },
            || std::thread::sleep(GATHER),
        );
        // Gone: Ask ZOOD was stopped before the window opened (`stop_for_ask`).
        let Some(files) = state
            .gathering
            .lock()
            .ok()
            .and_then(|mut gathering| gathering.remove(&key))
        else {
            return;
        };
        let tool = (!key.is_empty()).then_some(key);
        let label = match open_window(&app, &state, tool, files) {
            Ok(window) => {
                crate::ring::log(&format!("quick: window {} opened", window.label()));
                window.label().to_owned()
            }
            Err(e) => {
                crate::ring::log(&format!("quick: the window could not open: {e}"));
                eprintln!("warraq: cannot open the quick tools window: {e}");
                return;
            }
        };
        drop(coming);
        std::thread::sleep(ASK_WITHIN);
        let asked = state
            .taken
            .lock()
            .map(|mut taken| taken.remove(&label))
            .unwrap_or(true);
        // A window already closed (done and gone by itself) has nothing to say.
        if let Some(window) = app.get_webview_window(&label).filter(|_| !asked) {
            crate::ring::log(&format!("quick: window {label} has not asked for its job"));
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.reload();
        }
    });
}

fn job_of(tool: Option<String>, files: Vec<PathBuf>, ticket: Option<u32>) -> QuickJob {
    QuickJob {
        tool,
        files: files_of(files),
        ticket,
    }
}

/// A request Ask ZOOD makes as one step of a list: the same quick window as
/// any other, and a ticket the island is told the end of (`TOOL_DONE_EVENT`).
pub fn request_for_ask<R: Runtime>(
    app: &AppHandle<R>,
    tool: &str,
    files: Vec<PathBuf>,
    act: u64,
) -> u32 {
    let ticket = app
        .try_state::<QuickState>()
        .map(|state| {
            let ticket = state.next_ticket.fetch_add(1, Ordering::Relaxed) + 1;
            if let Ok(mut tickets) = state.tickets.lock() {
                tickets.insert(tool.to_string(), (ticket, act));
            }
            ticket
        })
        .unwrap_or(0);
    request(
        app,
        QuickRequest {
            tool: Some(tool.to_string()),
            files,
        },
    );
    ticket
}

/// The person stopped Ask ZOOD: the file tools it started for acts up to
/// `up_to` go no further. One whose window has not opened yet never does; an
/// open one is told, and lets go of its work and closes, unless it waits for
/// the person's own choices (`QuickApp.tsx`): those are not thrown away.
pub fn stop_for_ask<R: Runtime>(app: &AppHandle<R>, up_to: u64) {
    let Some(state) = app.try_state::<QuickState>() else {
        return;
    };
    let labels = state.stop_up_to(up_to);
    for label in labels {
        crate::ring::log(&format!("quick: window {label} is told to stop"));
        let _ = tauri::Emitter::emit_to(app, label.as_str(), STOP_EVENT, ());
    }
}

impl QuickState {
    /// Forgets what has not opened yet, and answers the windows to tell.
    fn stop_up_to(&self, up_to: u64) -> Vec<String> {
        let mut dropped = Vec::new();
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.retain(|tool, (_, act)| {
                let goes_on = *act > up_to;
                if !goes_on {
                    dropped.push(tool.clone());
                }
                goes_on
            });
        }
        if let Ok(mut gathering) = self.gathering.lock() {
            for tool in &dropped {
                gathering.remove(tool);
            }
        }
        let labels: Vec<String> = self
            .acts
            .lock()
            .map(|acts| {
                acts.iter()
                    .filter(|(_, act)| **act <= up_to)
                    .map(|(label, _)| label.clone())
                    .collect()
            })
            .unwrap_or_default();
        if let Ok(mut stopped) = self.stopped.lock() {
            stopped.extend(labels.iter().cloned());
        }
        labels
    }
}

/// Whether a quick window wrote `file` in this run.
pub fn was_made<R: Runtime>(app: &AppHandle<R>, file: &Path) -> bool {
    app.try_state::<QuickState>().is_some_and(|state| {
        state
            .made
            .lock()
            .map(|made| made.contains(file))
            .unwrap_or(false)
    })
}

/// Tells the island how the quick tool it asked for ended.
fn tell_ask<R: Runtime>(app: &AppHandle<R>, done: ToolDone) {
    crate::ring::log(&format!(
        "quick: ticket {} ended: {} made, {} failed{}",
        done.ticket,
        done.made.len(),
        done.failed,
        if done.closed { ", closed" } else { "" }
    ));
    let _ = tauri::Emitter::emit_to(app, crate::ask::LABEL, TOOL_DONE_EVENT, done);
}

/// A quick window is gone, however it went: when Ask ZOOD waits on it and
/// it never said how its work ended, the island is told it was closed.
pub fn window_gone<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if !is_quick_window(label) {
        return;
    }
    let Some(state) = app.try_state::<QuickState>() else {
        return;
    };
    let job = state
        .jobs
        .lock()
        .ok()
        .and_then(|mut jobs| jobs.remove(label));
    let reported = state
        .reported
        .lock()
        .map(|mut reported| reported.remove(label))
        .unwrap_or(true);
    if let Ok(mut acts) = state.acts.lock() {
        acts.remove(label);
    }
    if let Ok(mut stopped) = state.stopped.lock() {
        stopped.remove(label);
    }
    if let Some(job) = job {
        if let (Some(ticket), false) = (job.ticket, reported) {
            tell_ask(
                app,
                ToolDone {
                    ticket,
                    tool: job.tool,
                    made: Vec::new(),
                    failed: 0,
                    closed: true,
                },
            );
        }
    }
}

/// Files as a quick window or the ring is given them.
pub fn files_of(files: Vec<PathBuf>) -> Vec<QuickFile> {
    files
        .into_iter()
        .map(|path| QuickFile {
            name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            size: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            path: path.to_string_lossy().into_owned(),
        })
        .collect()
}

/// How large a quick window opens, in the system's points: with a document in
/// it, two rows of five pages large enough to know, and as large when no tool
/// is named, since one of those may be picked in it. The others only say how
/// far they are.
fn window_size(tool: Option<&str>) -> (f64, f64) {
    match tool {
        Some(tool) if !PAGE_TOOLS.contains(&tool) => (680.0, 620.0),
        _ => (920.0, 720.0),
    }
}

fn open_window<R: Runtime>(
    app: &AppHandle<R>,
    state: &QuickState,
    tool: Option<String>,
    files: Vec<PathBuf>,
) -> tauri::Result<WebviewWindow<R>> {
    let label = format!(
        "{WINDOW_PREFIX}{}",
        state.next.fetch_add(1, Ordering::Relaxed)
    );
    // Finished windows go as the next one comes: on the owner's PC each
    // right-click tool left one open, and 18 piled up.
    let done: Vec<String> = state
        .settled
        .lock()
        .map(|mut settled| settled.drain().collect())
        .unwrap_or_default();
    for old in done {
        window_gone(app, &old);
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.remove(&old);
        }
        if let Some(window) = app.get_webview_window(&old) {
            let _ = window.close();
        }
    }
    // Asked for by Ask ZOOD as a step of a list: this window carries its ticket.
    let ticket = state
        .tickets
        .lock()
        .ok()
        .and_then(|mut tickets| tickets.remove(tool.as_deref().unwrap_or_default()));
    if let (Some((_, act)), Ok(mut acts)) = (ticket, state.acts.lock()) {
        acts.insert(label.clone(), act);
    }
    let (width, height) = window_size(tool.as_deref());
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert(
            label.clone(),
            job_of(tool, files, ticket.map(|(ticket, _)| ticket)),
        );
    }
    let window =
        WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html?quick=1".into()))
            .title(title(&crate::presence::load(app).lang))
            .inner_size(width, height)
            .min_inner_size(400.0, 460.0)
            // A small screen at 200 % is not as high as that: its button would be under the taskbar.
            .prevent_overflow()
            .center()
            .always_on_top(true)
            .visible(true)
            .focused(true)
            .build()?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

/// The window's title, in the app's language (Arabic unless it is English).
fn title(lang: &str) -> &'static str {
    if lang == "en" {
        "Quick PDF tools — ZOOD PDF"
    } else {
        "أدوات PDF السريعة — محرر زود PDF"
    }
}

/// The quick window asking has finished its work (or started again).
#[tauri::command]
pub fn quick_settled<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, QuickState>,
    done: bool,
) {
    if let Ok(mut settled) = state.settled.lock() {
        if done {
            settled.insert(window.label().to_owned());
        } else {
            settled.remove(window.label());
        }
    }
}

/// The job of the quick window asking, kept for a reload of that window.
#[tauri::command]
pub fn quick_job<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, QuickState>,
) -> Option<QuickJob> {
    // Stopped while its page was still opening: there is nothing left to do here.
    let stopped = state
        .stopped
        .lock()
        .is_ok_and(|mut stopped| stopped.remove(window.label()));
    if stopped {
        quick_close(window, state);
        return None;
    }
    if let Ok(mut taken) = state.taken.lock() {
        taken.insert(window.label().to_owned());
    }
    let job = state.jobs.lock().ok()?.get(window.label()).cloned();
    crate::ring::log(&format!(
        "quick: window {} {}",
        window.label(),
        if job.is_some() {
            "took its job"
        } else {
            "found no job"
        }
    ));
    job
}

/// How the quick window asking ended its work: the files it wrote and how
/// many it could not do. The files are written down as made in this run (a
/// later step of the same request may be run on them, `ask_step_tool`), and
/// when Ask ZOOD asked for this tool, the island is told.
#[tauri::command(async)]
pub fn quick_outcome<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, QuickState>,
    made: Vec<String>,
    failed: u32,
) {
    let scope = app.fs_scope();
    // Only what is really there, and only where this run may write.
    let files: Vec<PathBuf> = made
        .iter()
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file() && scope.is_allowed(p))
        .collect();
    if let Ok(mut kept) = state.made.lock() {
        if kept.len() + files.len() > MAX_MADE {
            kept.clear();
        }
        kept.extend(files.iter().cloned());
    }
    let job = state
        .jobs
        .lock()
        .ok()
        .and_then(|jobs| jobs.get(window.label()).cloned());
    let Some((ticket, tool)) = job.and_then(|job| Some((job.ticket?, job.tool))) else {
        return;
    };
    if let Ok(mut reported) = state.reported.lock() {
        reported.insert(window.label().to_owned());
    }
    for file in &files {
        crate::ask::made::record(&app, file);
    }
    tell_ask(
        &app,
        ToolDone {
            ticket,
            tool,
            made: files_of(files),
            failed,
            closed: false,
        },
    );
}

/// What the quick window asking did, for the log: "done: 2 made, 0 failed",
/// "closed itself". No file's name.
#[tauri::command]
pub fn quick_note<R: Runtime>(window: WebviewWindow<R>, note: String) {
    let note: String = note.chars().filter(|c| !c.is_control()).take(120).collect();
    crate::ring::log(&format!("quick: window {} {note}", window.label()));
}

/// The editor, created now if this run started for a quick tool only, and
/// brought to the front. True when it is there or on its way: its page asks
/// for what waits once it listens, so nothing else has to be done for it.
pub fn show_editor<R: Runtime>(app: &AppHandle<R>) -> bool {
    let _coming = crate::ending::coming(app);
    static MAKING: Making = Making::new();
    let asked = MAKING.once(
        || app.get_webview_window("main"),
        || {
            let windows = &app.config().app.windows;
            let config = windows.iter().find(|w| w.label == "main")?.clone();
            WebviewWindowBuilder::from_config(app, &config)
                .and_then(|builder| builder.build())
                .map_err(|e| eprintln!("warraq: cannot open the editor window: {e}"))
                .ok()
        },
    );
    let window = match asked {
        Asked::There(window) => window,
        // Whoever makes it brings it to the front, and its page asks for the
        // files that wait.
        Asked::Coming => return true,
        Asked::Failed => return false,
    };
    // A run started in the background has no Dock icon until the editor comes.
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    raise(&window);
    true
}

/// Shows `window` in front of the other programs' windows, with the keyboard.
pub fn raise<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.unminimize();
    let _ = window.show();
    // Windows may refuse the front to an app the person is not using (a PDF
    // double-clicked while ZOOD waits behind another program): the window
    // then only blinked in the taskbar, and the file opened where nobody
    // looked. Lifted above the others for an instant, it is seen either way.
    #[cfg(windows)]
    {
        let _ = window.set_always_on_top(true);
        let _ = window.set_always_on_top(false);
    }
    let _ = window.set_focus();
}

/// Closes the quick window asking; its job is forgotten. When it was the only
/// window, the app ends with it, as it started for it alone.
#[tauri::command]
pub fn quick_close<R: Runtime>(window: WebviewWindow<R>, state: State<'_, QuickState>) {
    // Ask ZOOD waits on this window: it hears that it went (`window_gone` forgets the job).
    window_gone(window.app_handle(), window.label());
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.remove(window.label());
    }
    if let Ok(mut settled) = state.settled.lock() {
        settled.remove(window.label());
    }
    let _ = window.close();
}

/// Is `label` a quick window's?
pub fn is_quick_window(label: &str) -> bool {
    label.starts_with(WINDOW_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("warraq-desktop")
            .chain(list.iter().copied())
            .map(String::from)
            .collect()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("warraq-quick-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn stopping_ask_zood_drops_the_tool_not_opened_yet_and_names_the_windows_to_tell() {
        let state = QuickState::default();
        let ticket = |tool: &str, number, act| {
            state
                .tickets
                .lock()
                .unwrap()
                .insert(tool.into(), (number, act));
            state
                .gathering
                .lock()
                .unwrap()
                .insert(tool.into(), vec![PathBuf::from("/a.pdf")]);
        };
        ticket("compress", 1, 7);
        ticket("rotate", 2, 9);
        state.acts.lock().unwrap().insert("quick-1".into(), 6);
        state.acts.lock().unwrap().insert("quick-2".into(), 9);
        // The person's own right-click on files is no business of Ask ZOOD's.
        state
            .gathering
            .lock()
            .unwrap()
            .insert("word".into(), vec![PathBuf::from("/b.pdf")]);
        assert_eq!(state.stop_up_to(8), ["quick-1"]);
        let gathering = state.gathering.lock().unwrap();
        assert!(
            !gathering.contains_key("compress"),
            "it would still open and work"
        );
        assert!(gathering.contains_key("rotate") && gathering.contains_key("word"));
        assert!(state.stopped.lock().unwrap().contains("quick-1"));
    }

    #[test]
    fn an_ordinary_launch_is_not_a_quick_one() {
        assert_eq!(parse(&args(&[]), None), None);
        assert_eq!(parse(&args(&["report.pdf"]), None), None);
    }

    #[test]
    fn a_quick_launch_names_its_tool_and_its_files() {
        let dir = scratch("parse");
        std::fs::write(dir.join("أ.pdf"), b"%PDF").unwrap();
        std::fs::write(dir.join("b.pdf"), b"%PDF").unwrap();
        let request = parse(
            &args(&[
                "--quick",
                "--tool=compress",
                "أ.pdf",
                "missing.pdf",
                "b.pdf",
                "أ.pdf",
            ]),
            Some(&dir),
        )
        .unwrap();
        assert_eq!(request.tool.as_deref(), Some("compress"));
        assert_eq!(request.files, vec![dir.join("أ.pdf"), dir.join("b.pdf")]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// 620 files chosen and "Combine": 120 of them were in no file, and the
    /// window said "All done".
    #[test]
    fn every_chosen_file_is_taken_however_many() {
        let dir = scratch("many");
        let files: Vec<PathBuf> = (0..620).map(|n| dir.join(format!("{n}.pdf"))).collect();
        for file in &files {
            std::fs::write(file, b"%PDF").unwrap();
        }
        let names: Vec<String> = ["--quick".to_string(), "--tool=combine".to_string()]
            .into_iter()
            .chain(files.iter().map(|f| f.to_string_lossy().into_owned()))
            .collect();
        let launched = args(&names.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(
            parse(&launched, None).unwrap().files.len(),
            620,
            "in one launch"
        );
        // Windows may start the app once for each file: they are gathered.
        let mut gathered = Vec::new();
        for file in files.iter().chain(&files) {
            gather(&mut gathered, vec![file.clone()]);
        }
        assert_eq!(gathered, files, "in many launches, each once");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Explorer starts the app once for each chosen file. A PC that starts
    /// five a second hands over 40 files in eight seconds: "Combine" would
    /// open with the files of the first half second, and again for the rest.
    #[test]
    fn files_that_keep_arriving_are_one_request() {
        let passed = std::cell::Cell::new(Duration::ZERO);
        let came = || ((passed.get().as_millis() / 200) as usize + 1).min(40);
        until_all_came(came, || passed.set(passed.get() + GATHER));
        assert_eq!(came(), 40, "the window opened after {:?}", passed.get());
        // One file alone still opens at once.
        passed.set(Duration::ZERO);
        until_all_came(|| 1, || passed.set(passed.get() + GATHER));
        assert!(passed.get() <= GATHER * 2, "{:?}", passed.get());
        // Files that never stop coming do not keep the window away for good.
        passed.set(Duration::ZERO);
        until_all_came(
            || passed.get().as_millis() as usize,
            || {
                passed.set(passed.get() + GATHER);
                assert!(passed.get() < Duration::from_secs(120));
            },
        );
    }

    #[test]
    fn an_unknown_tool_and_other_flags_are_ignored() {
        let request = parse(&args(&["--quick", "--tool=format-disk", "--verbose"]), None).unwrap();
        assert_eq!(
            request,
            QuickRequest {
                tool: None,
                files: vec![]
            }
        );
    }

    #[test]
    fn a_window_that_shows_a_document_has_room_for_its_pages() {
        let (width, height) = window_size(Some("extract"));
        assert!(width >= 900.0 && height >= 700.0);
        for tool in PAGE_TOOLS {
            assert!(TOOLS.contains(tool), "{tool} is not a quick tool");
            assert_eq!(window_size(Some(tool)), (width, height), "{tool}");
        }
        // The list of tools may turn into one of them.
        assert_eq!(window_size(None), (width, height));
        assert_eq!(window_size(Some("compress")), (680.0, 620.0));
    }

    #[test]
    fn a_job_carries_each_file_name_and_size() {
        let dir = scratch("job");
        std::fs::write(dir.join("تقرير.pdf"), b"%PDF-1.7").unwrap();
        let job = job_of(Some("word".into()), vec![dir.join("تقرير.pdf")], None);
        assert_eq!(job.files[0].name, "تقرير.pdf");
        assert_eq!(job.files[0].size, 8);
        assert!(job.files[0].path.ends_with("تقرير.pdf"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quick_windows_are_told_apart_from_the_editor() {
        assert!(is_quick_window("quick-0"));
        assert!(!is_quick_window("main"));
    }
}
