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
//! The same from the other side: ZOOD has found nothing left and is on its way
//! out, and for some thousandths of a second it still takes what a second
//! launch hands over, which then ended with it (1 of 62 aimed tries, by the
//! same check). Until the end is settled such a launch calls it off; after
//! that ZOOD is started again with what was asked (`arrived`, `settle`). It is
//! the same for a file double-clicked just as the person quits.
//!
//! A Mac app stays when its windows close, and there Ask ZOOD's key is to
//! work after that, so on a Mac those windows still count.

use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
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

/// A second launch's arguments, and the folder it was made in.
type Launch = (Vec<String>, String);

/// Launches kept for the next start, at most. Sixty files opened at once are
/// sixty launches; more than that in the instant ZOOD ends is no person.
const MAX_LATE: usize = 64;

/// How far ZOOD is on its way out.
#[derive(Debug, PartialEq)]
enum Way {
    Staying,
    /// It ends, and other copies may still hand over: kept for the next start.
    Leaving(Vec<Launch>),
    /// Nothing is handed over any more. What was, and is read only now, starts
    /// ZOOD at once.
    Left,
}

/// What becomes of a launch that was handed over.
#[derive(Debug, PartialEq)]
enum Taken {
    Here,
    Kept,
    Again(Launch),
}

impl Way {
    /// `count` is run while it is certain that ZOOD stays for it.
    fn take(&mut self, launch: Launch, count: impl FnOnce()) -> Taken {
        match self {
            Way::Staying => {
                count();
                Taken::Here
            }
            Way::Leaving(late) => {
                if late.len() < MAX_LATE {
                    late.push(launch);
                }
                Taken::Kept
            }
            Way::Left => Taken::Again(launch),
        }
    }

    /// ZOOD is about to end. False: it stays, something holds it.
    fn leave(&mut self, held: impl FnOnce() -> bool) -> bool {
        if *self == Way::Staying {
            if held() {
                return false;
            }
            *self = Way::Leaving(Vec::new());
        }
        true
    }

    /// Nothing can be handed over any more: what was, to be started again.
    fn left(&mut self) -> Vec<Launch> {
        match std::mem::replace(self, Way::Left) {
            Way::Leaving(late) => late,
            _ => Vec::new(),
        }
    }
}

/// One lock for both sides: a launch is counted before the end is settled, or
/// kept for the next start. There is no moment in between.
static WAY: Mutex<Way> = Mutex::new(Way::Staying);
/// ZOOD ends because nothing is left, and not because the person quit.
static BY_ITSELF: AtomicBool = AtomicBool::new(false);

fn way() -> MutexGuard<'static, Way> {
    WAY.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A second launch was handed over. `None`: ZOOD is ending, and the launch is
/// seen to by a new start; nothing more is to be done with it here.
#[must_use]
pub fn arrived<R: Runtime>(app: &AppHandle<R>, args: &[String], cwd: &str) -> Option<Coming<R>> {
    let mut held = None;
    let launch = (args.to_vec(), cwd.to_string());
    let taken = way().take(launch, || held = Some(coming(app)));
    if let Taken::Again(launch) = taken {
        start_again(launch);
    }
    held
}

/// ZOOD is asked to end (`RunEvent::ExitRequested`), with a code when it was
/// asked for and not only for want of a window. False: it stays.
///
/// The person's Quit and an update's restart are never called off. True is
/// final: from here other copies no longer find this one.
pub fn settle<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    // Without a code the system asks, because it has no window left. It asks
    // first when ZOOD has just asked too, and that answer is still to come.
    let by_itself = code.is_none() || BY_ITSELF.swap(false, Ordering::SeqCst);
    // Everything once more, not only what is on its way (`coming`): a window
    // asked for since ZOOD looked is known by now, and may yet have to be
    // drawn; the system does not count it then, and it went with ZOOD.
    if !way().leave(|| by_itself && kept(app, None)) {
        if !crate::ring::background() {
            crate::ring::log("asked for as ZOOD was about to end: it stays");
        }
        return false;
    }
    take_what_waits();
    // Taken off the list, or Tauri would close the same handles once more at
    // `RunEvent::Exit`, when they may already belong to something else.
    if app.remove_plugin("single-instance") {
        tauri_plugin_single_instance::destroy(app);
    }
    // Elsewhere another thread reads what is handed over, and may be at it.
    if !cfg!(windows) {
        std::thread::sleep(Duration::from_millis(50));
    }
    let late = way().left();
    for launch in late {
        start_again(launch);
    }
    true
}

/// On Windows a second launch waits in a message to this thread, and would go
/// unheard with the window it was sent to. Looking for a message, any message,
/// has Windows deliver those first.
#[cfg(windows)]
fn take_what_waits() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        PeekMessageW, MSG, PM_NOREMOVE, PM_QS_SENDMESSAGE,
    };
    // SAFETY: an empty MSG is valid, and nothing is taken off the queue.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        PeekMessageW(
            &mut message,
            std::ptr::null_mut(),
            0,
            0,
            PM_NOREMOVE | PM_QS_SENDMESSAGE,
        );
    }
}

#[cfg(not(windows))]
fn take_what_waits() {}

/// What a new start is given: the same words without the program's own name,
/// each file by its full place, because the new copy does not start in the
/// folder the launch was made in.
fn again_with((args, cwd): Launch) -> Vec<OsString> {
    let cwd = PathBuf::from(cwd);
    args.into_iter()
        .skip(1)
        .map(|arg| {
            let here = cwd.join(&arg);
            match !arg.is_empty() && !arg.starts_with("--") && here.is_file() {
                true => here.into(),
                false => arg.into(),
            }
        })
        .collect()
}

fn start_again(launch: Launch) {
    let started = std::env::current_exe().and_then(|program| {
        std::process::Command::new(program)
            .args(again_with(launch))
            .spawn()
    });
    match started {
        Ok(_) => crate::ring::log("asked for as ZOOD ended: started again for it"),
        Err(error) => {
            crate::ring::log(&format!("asked for as ZOOD ended, and no start: {error}"));
        }
    }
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

/// Does anything keep ZOOD running? `closing`: the window that is going,
/// which may still be in the list.
fn kept<R: Runtime>(app: &AppHandle<R>, closing: Option<&str>) -> bool {
    if crate::ring::background() || window_coming() {
        return true;
    }
    let windows = app.webview_windows();
    let labels = windows.keys().map(String::as_str);
    any_left(labels, closing, cfg!(target_os = "macos")) || in_use(app)
}

/// Ends ZOOD when nothing is left that keeps it. On the main thread.
pub fn end_if_done<R: Runtime>(app: &AppHandle<R>, closing: Option<&str>) {
    if kept(app, closing) {
        return;
    }
    crate::ring::log("the last window closed, and not kept ready: ZOOD ends");
    BY_ITSELF.store(true, Ordering::SeqCst);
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
            ("ending.rs", "pub fn arrived<"),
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
            assert!(about.contains("coming("), "{file}, {makes}");
        }
    }

    fn launch(name: &str) -> Launch {
        (vec!["zood".into(), name.into()], "/home".into())
    }

    #[test]
    fn a_launch_before_the_end_is_settled_calls_it_off() {
        let mut way = Way::Staying;
        let mut counted = false;
        assert_eq!(way.take(launch("a.pdf"), || counted = true), Taken::Here);
        assert!(counted);
        assert!(!way.leave(|| counted));
        assert_eq!(way, Way::Staying);
    }

    #[test]
    fn a_launch_after_that_is_kept_for_the_next_start_and_never_lost() {
        let mut way = Way::Staying;
        assert!(way.leave(|| false));
        let never = || unreachable!("nothing keeps ZOOD now");
        assert_eq!(way.take(launch("a.pdf"), never), Taken::Kept);
        assert_eq!(way.take(launch("b.pdf"), never), Taken::Kept);
        // Asked to end a second time (two windows closing together).
        assert!(way.leave(|| unreachable!("it is settled")));
        assert_eq!(way.left(), [launch("a.pdf"), launch("b.pdf")]);
        let late = way.take(launch("c.pdf"), never);
        assert_eq!(late, Taken::Again(launch("c.pdf")));
        assert!(way.left().is_empty());
    }

    #[test]
    fn the_next_start_finds_the_files_wherever_the_launch_was_made() {
        let dir = own_folder();
        let name = "ملف 1.pdf";
        std::fs::write(dir.join(name), b"%PDF").unwrap();
        let args = ["zood", "--quick", "--tool=compress", name, "gone.pdf", ""];
        let args = args.map(String::from).to_vec();
        let given = again_with((args, dir.display().to_string()));
        let full = dir.join(name);
        let want: [&std::ffi::OsStr; 5] = [
            "--quick".as_ref(),
            "--tool=compress".as_ref(),
            full.as_ref(),
            "gone.pdf".as_ref(),
            "".as_ref(),
        ];
        assert_eq!(given, want);
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn own_folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zood-ending-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn launches_without_end_are_not_kept_without_end() {
        let mut way = Way::Leaving(Vec::new());
        for _ in 0..MAX_LATE + 10 {
            way.take(launch("a.pdf"), || ());
        }
        assert_eq!(way.left().len(), MAX_LATE);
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
