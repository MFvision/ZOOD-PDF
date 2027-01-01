//! Quick View: press Space on a file in File Explorer and a window shows
//! what is in it; Space or Esc again and it goes. The owner's ask of
//! 2026-12-21: a Mac has this built in (Quick Look), Windows does not, and
//! most of the company is on Windows. The idea is the Mac's; the well-known
//! Windows program of the same kind is GPL and none of it is used here.
//!
//! The same watcher that sees the ring's drags (`ring.rs`) sees the key: it
//! looks, it does not hook, so the key still reaches File Explorer and
//! nothing is ever swallowed. Space counts only while the list of files (or
//! the desktop) has the keyboard: not in the search box, the address bar or
//! a name being changed (`explorer.rs`).
//!
//! The window never takes the keyboard. File Explorer stays in front, so the
//! arrow keys move its selection as always and the window follows; going to
//! another program closes it. The page (`packages/ui/src/peek/`) draws the
//! file with what ZOOD already has: PDFs by the core, Office files and text
//! through Create PDF, pictures, sound and video by the web view, the list
//! of a zip. Only the file shown is put in the file scope: pressing Space on
//! it is as plain a choice as opening it. Nothing leaves the computer.
//!
//! Windows only; elsewhere the commands answer "nothing shown".
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_fs::FsExt;

use crate::geometry;
use crate::ring::log;

#[cfg(target_os = "windows")]
pub mod explorer;
#[cfg(target_os = "windows")]
mod thumbnail;

/// Not `quick-…`: those are the quick tools' windows (`quick.rs`).
pub const LABEL: &str = "peek";
/// The file to show changed. Payload: [`View`].
pub const SHOW_EVENT: &str = "peek://show";
/// The window went out of sight: the page lets go of the file (and stops a video).
pub const HIDE_EVENT: &str = "peek://hide";

/// The window's share of the screen File Explorer is on.
const SHARE: (f64, f64) = (0.56, 0.8);
/// And the most it takes, in points, on a very large screen.
const MOST: (f64, f64) = (1180.0, 980.0);
/// The most entries of a folder counted for its card.
const MAX_COUNTED: usize = 5000;

static ENABLED: AtomicBool = AtomicBool::new(true);
/// The window is on the screen.
static OPEN: AtomicBool = AtomicBool::new(false);
static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);

struct Shown {
    file: PathBuf,
    /// How many files are selected with it.
    selected: usize,
}

/// What the page is told about the file to show.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub name: String,
    pub path: String,
    pub size: u64,
    /// When it was last changed, in seconds since 1970.
    pub modified: Option<u64>,
    pub folder: bool,
    /// A folder's entries, counted up to `MAX_COUNTED`.
    pub items: Option<usize>,
    /// Kept in the cloud (OneDrive), not on this computer: reading it would
    /// download it, so the page asks first.
    pub online_only: bool,
    /// How many files are selected in all; this is the first.
    pub selected: usize,
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

pub fn set_enabled<R: Runtime>(app: &AppHandle<R>, on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
    if !on {
        close(app);
    }
}

/// Is the window on the screen? The watcher asks every tick.
pub fn is_open() -> bool {
    OPEN.load(Ordering::Relaxed)
}

/// What a file's attributes say about where its bytes are (Windows:
/// FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_OPEN,
/// FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS).
pub fn is_online_only(attributes: u32) -> bool {
    attributes & (0x0000_1000 | 0x0004_0000 | 0x0040_0000) != 0
}

#[cfg(target_os = "windows")]
fn online_only(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    is_online_only(meta.file_attributes())
}

#[cfg(not(target_os = "windows"))]
fn online_only(_meta: &std::fs::Metadata) -> bool {
    false
}

/// What the page needs to know about `file`; none when it is gone.
pub fn view_of(file: &Path, selected: usize) -> Option<View> {
    let meta = std::fs::metadata(file).ok()?;
    let folder = meta.is_dir();
    let items = folder.then(|| {
        std::fs::read_dir(file)
            .map(|entries| entries.take(MAX_COUNTED).count())
            .unwrap_or(0)
    });
    Some(View {
        name: file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| file.to_string_lossy().into_owned()),
        path: file.to_string_lossy().into_owned(),
        size: if folder { 0 } else { meta.len() },
        modified: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs()),
        folder,
        items,
        online_only: !folder && online_only(&meta),
        selected: selected.max(1),
    })
}

/// What Space does, given what is selected and what is shown.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Show this file (the first selected).
    Show(PathBuf),
    /// The file shown is the one selected: Space closes.
    Close,
    /// Nothing is selected and nothing is shown.
    Nothing,
}

/// Space on `selected`, with `shown` in the window (if it is open).
pub fn on_space(selected: &[PathBuf], shown: Option<&Path>) -> Step {
    match (selected.first(), shown) {
        (Some(first), Some(shown)) if first == shown => Step::Close,
        (Some(first), _) => Step::Show(first.clone()),
        (None, Some(_)) => Step::Close,
        (None, None) => Step::Nothing,
    }
}

/// The selection moved (an arrow key, a click) while the window is open:
/// the file to show now, if it is another one.
pub fn on_moved(selected: &[PathBuf], shown: Option<&Path>) -> Option<PathBuf> {
    let first = selected.first()?;
    (Some(first.as_path()) != shown).then(|| first.clone())
}

/// The window's place and size on a screen whose work area is `area` (left,
/// top, width, height) with this scale `factor`, all in the watcher's units.
pub fn frame(area: (f64, f64, f64, f64), factor: f64) -> ((f64, f64), (f64, f64)) {
    let (left, top, width, height) = area;
    let wide = (width * SHARE.0).min(MOST.0 * factor).round();
    let tall = (height * SHARE.1).min(MOST.1 * factor).round();
    (
        (
            (left + (width - wide) / 2.0).round(),
            (top + (height - tall) / 2.0).round(),
        ),
        (wide, tall),
    )
}

fn window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Some(window);
    }
    let builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?peek=1".into()))
            .title("ZOOD PDF")
            .inner_size(720.0, 820.0)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            // File Explorer keeps the keyboard: its arrow keys still move the
            // selection, and Space and Esc are seen by the watcher.
            .focused(false)
            .focusable(false);
    // Made the way the ring is, shown off the screens: a window first shown
    // later would take the keyboard from File Explorer as it appears.
    let window = crate::parked::hidden(builder)
        .build()
        .map_err(|e| log(&format!("cannot make the quick view window: {e}")))
        .ok()?;
    crate::parked::made(&window);
    Some(window)
}

/// Makes the window ahead of the first Space, so that one is not slow.
pub fn prepare<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(target_os = "windows") && enabled() {
        let _ = window(app);
    }
}

/// Shows `file` in the window, over the screen that `near` (a point in the
/// watcher's units, File Explorer's middle) is on.
pub fn show<R: Runtime>(
    app: &AppHandle<R>,
    file: &Path,
    selected: usize,
    near: Option<(f64, f64)>,
) {
    let Some(view) = view_of(file, selected) else {
        return;
    };
    if !view.folder {
        if let Err(e) = app.fs_scope().allow_file(file) {
            log(&format!("quick view: the file could not be allowed: {e}"));
        }
    }
    if let Ok(mut shown) = SHOWN.lock() {
        *shown = Some(Shown {
            file: file.to_path_buf(),
            selected,
        });
    }
    let Some(window) = window(app) else { return };
    let _ = window.emit_to(LABEL, SHOW_EVENT, view);
    if !OPEN.swap(true, Ordering::Relaxed) {
        let screens = app.available_monitors().unwrap_or_default();
        let screen = near
            .and_then(|(x, y)| {
                screens
                    .iter()
                    .find(|m| geometry::is_on(&geometry::screen_of(m), x, y))
            })
            .or_else(|| screens.first());
        if let Some(screen) = screen {
            let (left, top, width, height, factor) = geometry::work_area_of(screen);
            let (at, size) = frame((left, top, width, height), factor);
            geometry::place(&window, at, size);
        }
        let _ = window.show();
        log("quick view: shown");
    }
}

/// Takes the window off the screen.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(mut shown) = SHOWN.lock() {
        *shown = None;
    }
    if OPEN.swap(false, Ordering::Relaxed) {
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.emit_to(LABEL, HIDE_EVENT, ());
            crate::parked::away(&window);
        }
        log("quick view: closed");
        crate::ending::soon(app);
    }
}

fn shown_file() -> Option<(PathBuf, usize)> {
    SHOWN
        .lock()
        .ok()
        .and_then(|shown| shown.as_ref().map(|s| (s.file.clone(), s.selected)))
}

/// What the watcher saw (`ring.rs`), for the thread that answers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Seen {
    /// Space on the list of files of this File Explorer window (or the desktop).
    Space { front: isize, desktop: bool },
    /// While the window is open: an arrow key or a click there.
    Moved { front: isize, desktop: bool },
    /// Esc, or another program came to the front.
    Away,
}

#[cfg(target_os = "windows")]
static SEEN: std::sync::OnceLock<Mutex<std::sync::mpsc::Sender<Seen>>> = std::sync::OnceLock::new();

/// Tells the answering thread; never waits.
pub fn saw(seen: Seen) {
    #[cfg(target_os = "windows")]
    if let Some(sender) = SEEN.get() {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(seen);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = seen;
}

/// Starts the thread that answers the watcher. It alone asks File Explorer
/// what is selected, one question at a time.
pub fn start<R: Runtime>(app: &AppHandle<R>, on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
    #[cfg(target_os = "windows")]
    {
        use std::time::Duration;
        /// File Explorer moves its selection a moment after the key.
        const SETTLE: Duration = Duration::from_millis(70);
        let (sender, receiver) = std::sync::mpsc::channel::<Seen>();
        if SEEN.set(Mutex::new(sender)).is_err() {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || {
            while let Ok(mut seen) = receiver.recv() {
                if matches!(seen, Seen::Moved { .. }) {
                    std::thread::sleep(SETTLE);
                }
                // A held arrow key sends many: only the last look matters.
                while let Ok(next) = receiver.try_recv() {
                    seen = match (seen, next) {
                        (Seen::Moved { .. }, later) => later,
                        (first, Seen::Moved { .. }) => first,
                        (_, later) => later,
                    };
                }
                match seen {
                    Seen::Away => close(&app),
                    Seen::Space { front, desktop } => {
                        let selected = explorer::selected(front, desktop);
                        let shown = shown_file().filter(|_| is_open());
                        match on_space(&selected, shown.as_ref().map(|(f, _)| f.as_path())) {
                            Step::Show(file) => {
                                show(&app, &file, selected.len(), explorer::middle(front))
                            }
                            Step::Close => close(&app),
                            Step::Nothing => log("quick view: Space with nothing selected"),
                        }
                    }
                    Seen::Moved { front, desktop } => {
                        if !is_open() {
                            continue;
                        }
                        let selected = explorer::selected(front, desktop);
                        let shown = shown_file();
                        if let Some(file) =
                            on_moved(&selected, shown.as_ref().map(|(f, _)| f.as_path()))
                        {
                            show(&app, &file, selected.len(), None);
                        }
                    }
                }
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

/// The file the window shows; none when it shows nothing (or was reloaded
/// after closing).
#[tauri::command(async)]
pub fn peek_current() -> Option<View> {
    let (file, selected) = shown_file()?;
    view_of(&file, selected)
}

/// Windows' own picture of the file shown, as a BMP: what the programs on
/// this computer can draw of a kind ZOOD cannot (an iPhone photo, a drawing).
/// Empty where there is none, and for any file but the one shown.
#[tauri::command(async)]
pub fn peek_picture(path: String) -> tauri::ipc::Response {
    let shown = shown_file().filter(|(file, _)| file.as_path() == Path::new(&path));
    #[cfg(target_os = "windows")]
    let picture = shown.and_then(|(file, _)| thumbnail::of(&file));
    #[cfg(not(target_os = "windows"))]
    let picture: Option<Vec<u8>> = shown.and(None);
    tauri::ipc::Response::new(picture.unwrap_or_default())
}

/// A picture of `width` by `height` as a BMP file, from its pixels as
/// Windows gives them: blue, green, red and one more byte each, the top row
/// first. See-through parts are laid on white, as paper is.
pub fn bmp(width: u32, height: u32, pixels: &[u8], see_through: bool) -> Option<Vec<u8>> {
    let row = (width as usize).checked_mul(3)?.checked_add(3)? & !3;
    let size = row.checked_mul(height as usize)?;
    if width == 0 || height == 0 || pixels.len() < (width as usize) * (height as usize) * 4 {
        return None;
    }
    let mut file = Vec::with_capacity(54 + size);
    file.extend_from_slice(b"BM");
    for value in [54 + size as u32, 0, 54, 40, width, height] {
        file.extend_from_slice(&value.to_le_bytes());
    }
    file.extend_from_slice(&1u16.to_le_bytes());
    file.extend_from_slice(&24u16.to_le_bytes());
    for value in [0, size as u32, 2835, 2835, 0, 0] {
        file.extend_from_slice(&u32::to_le_bytes(value));
    }
    // A BMP's rows go from the bottom up.
    for line in pixels[..(width as usize) * (height as usize) * 4]
        .chunks_exact(width as usize * 4)
        .rev()
    {
        let start = file.len();
        for pixel in line.as_chunks::<4>().0 {
            // The colours come already multiplied by how solid the pixel is.
            let white = if see_through { 255 - pixel[3] } else { 0 };
            file.extend(pixel[..3].iter().map(|c| c.saturating_add(white)));
        }
        file.resize(start + row, 0);
    }
    Some(file)
}

/// The window's own close button.
#[tauri::command(async)]
pub fn peek_close<R: Runtime>(app: AppHandle<R>) {
    close(&app);
}

/// The window's buttons, on the file it shows and no other: `editor` opens
/// it in ZOOD PDF, `topdf` makes a PDF of it beside it (the quick tool).
// Off the main thread: with the app only in the tray this makes the editor's
// window, and made on the main thread on Windows it froze the whole app, white
// (seen by scripts/ci/peek-check.ps1 on its first run, 2026-12-31).
#[tauri::command(async)]
pub fn peek_open<R: Runtime>(app: AppHandle<R>, how: String) -> Result<(), String> {
    let (file, _) = shown_file().ok_or("E_SCOPE: nothing is shown")?;
    if !file.is_file() {
        return Err("E_NOT_FOUND: the file is gone".into());
    }
    close(&app);
    log(&format!(
        "quick view: {}",
        if how == "editor" {
            "opening in the editor"
        } else {
            "making a PDF"
        }
    ));
    match how.as_str() {
        "editor" => crate::open_in_editor_at(&app, Some(file), None),
        "topdf" => crate::quick::request(
            &app,
            crate::quick::QuickRequest {
                tool: Some("topdf".into()),
                files: vec![file],
            },
        ),
        _ => return Err("E_ARGS: unknown way to open".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zood-peek-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn space_shows_the_first_selected_file_and_closes_on_the_same_one() {
        let a = PathBuf::from("/x/a.pdf");
        let b = PathBuf::from("/x/b.docx");
        assert_eq!(
            on_space(&[a.clone(), b.clone()], None),
            Step::Show(a.clone())
        );
        assert_eq!(on_space(std::slice::from_ref(&a), Some(&a)), Step::Close);
        // Another file selected while one is shown: Space shows the new one.
        assert_eq!(
            on_space(std::slice::from_ref(&b), Some(&a)),
            Step::Show(b.clone())
        );
        // Nothing selected: Space closes what is open, and opens nothing.
        assert_eq!(on_space(&[], Some(&a)), Step::Close);
        assert_eq!(on_space(&[], None), Step::Nothing);
    }

    #[test]
    fn a_picture_from_windows_becomes_a_bmp_the_page_can_draw() {
        // Two by two: red, green / blue, nothing at all.
        let pixels = [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0];
        let file = bmp(2, 2, &pixels, true).unwrap();
        assert_eq!(&file[..2], b"BM");
        assert_eq!(file.len(), 54 + 2 * 8);
        // The bottom row first: blue, then white where nothing was.
        assert_eq!(&file[54..60], &[255, 0, 0, 255, 255, 255]);
        assert_eq!(&file[62..68], &[0, 0, 255, 0, 255, 0]);
        // Without see-through parts the fourth byte means nothing.
        assert_eq!(&bmp(2, 2, &pixels, false).unwrap()[57..60], &[0, 0, 0]);
        assert!(bmp(0, 2, &pixels, false).is_none());
        assert!(bmp(3, 2, &pixels, false).is_none());
        assert!(bmp(u32::MAX, u32::MAX, &pixels, false).is_none());
    }

    #[test]
    fn the_window_follows_the_selection_only_to_another_file() {
        let a = PathBuf::from("/x/a.pdf");
        let b = PathBuf::from("/x/b.png");
        assert_eq!(
            on_moved(std::slice::from_ref(&b), Some(&a)),
            Some(b.clone())
        );
        assert_eq!(on_moved(std::slice::from_ref(&a), Some(&a)), None);
        // A click on empty space selects nothing: what is shown stays.
        assert_eq!(on_moved(&[], Some(&a)), None);
    }

    #[test]
    fn a_file_is_described_and_a_folder_is_counted() {
        let dir = scratch("view");
        let file = dir.join("عقد العمل.pdf");
        std::fs::write(&file, b"%PDF-1.7 test").unwrap();
        let view = view_of(&file, 3).unwrap();
        assert_eq!(view.name, "عقد العمل.pdf");
        assert_eq!(view.size, 13);
        assert!(!view.folder && view.items.is_none() && !view.online_only);
        assert_eq!(view.selected, 3);
        assert!(view.modified.is_some());
        let folder = view_of(&dir, 0).unwrap();
        assert!(folder.folder);
        assert_eq!(folder.items, Some(1));
        assert_eq!((folder.size, folder.selected), (0, 1));
        assert_eq!(view_of(&dir.join("gone.pdf"), 1), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_kept_in_the_cloud_is_told_apart() {
        // An ordinary file (archive), then OneDrive's "available online only".
        assert!(!is_online_only(0x20));
        assert!(is_online_only(0x0040_0000 | 0x20));
        assert!(is_online_only(0x0004_0000));
        assert!(is_online_only(0x1000));
        // "Always keep on this device" (pinned) alone is on the disk.
        assert!(!is_online_only(0x0008_0000 | 0x20));
    }

    #[test]
    fn the_window_sits_in_the_middle_and_never_past_the_screen() {
        // A laptop at 150%: 1920 x 1032 of work area.
        let (at, size) = frame((0.0, 0.0, 1920.0, 1032.0), 1.5);
        assert_eq!(size, (1075.0, 826.0));
        assert_eq!(at, (423.0, 103.0));
        // A second screen to the left, very large at 100%: held to its most.
        let (at, size) = frame((-3840.0, 0.0, 3840.0, 2100.0), 1.0);
        assert_eq!(size, (1180.0, 980.0));
        assert_eq!(at, (-2510.0, 560.0));
        assert!(at.0 >= -3840.0 && at.0 + size.0 <= 0.0);
    }

    #[test]
    fn the_view_reaches_the_page_in_its_own_words() {
        let view = View {
            name: "a.pdf".into(),
            path: "C:\\a.pdf".into(),
            size: 1,
            modified: None,
            folder: false,
            items: None,
            online_only: true,
            selected: 2,
        };
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["onlineOnly"], true);
        assert_eq!(json["selected"], 2);
    }
}
