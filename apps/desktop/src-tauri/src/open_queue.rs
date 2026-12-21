//! Files opened from outside — double-clicked in Explorer, "Open with", a
//! quick tool's "Open" — waiting for the editor window to take them.
//!
//! This was one slot holding one path. Explorer starts the app once for each
//! selected file, so with three PDFs selected each launch wrote over the one
//! before it and one file opened; and a launch naming several files had only
//! its first taken (the owner, 2026-12-21: a double-clicked PDF did not
//! open). Now every file waits its turn, in the order it arrived, and the
//! window takes all that wait in one call.
//!
//! On a Mac a double-clicked file is not named in the arguments: the system
//! says "open these" to the running app (`files_in_urls`), and at a cold
//! start it may say so before the app has finished setting up
//! (`BeforeSetup`).

use std::collections::VecDeque;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

/// Most files kept waiting: a selection of hundreds sent to "Open" must not
/// grow without end (the interface opens twelve tabs at most anyway).
pub const MAX_WAITING: usize = 64;

/// Most files taken from one launch's arguments.
pub const MAX_ARGS: usize = 64;

/// One file waiting, and the editor's tool it opens at, if any (Fill & sign
/// for a quick "Sign").
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct OpenRequest {
    pub path: String,
    pub tool: Option<String>,
}

/// The files waiting for the editor, oldest first.
#[derive(Default)]
pub struct OpenQueue(Mutex<VecDeque<OpenRequest>>);

impl OpenQueue {
    /// Adds `path` to the end. A file already waiting is not added twice
    /// (a double-click repeated in impatience); the tool asked for last wins.
    /// False when the queue is full and the file was not kept.
    pub fn push(&self, path: &Path, tool: Option<&str>) -> bool {
        let Ok(mut waiting) = self.0.lock() else {
            return false;
        };
        let path = path.to_string_lossy().into_owned();
        let tool = tool.map(str::to_string);
        if let Some(same) = waiting.iter_mut().find(|one| one.path == path) {
            if tool.is_some() {
                same.tool = tool;
            }
            return true;
        }
        if waiting.len() >= MAX_WAITING {
            return false;
        }
        waiting.push_back(OpenRequest { path, tool });
        true
    }

    /// Every file waiting, oldest first; none wait afterwards, so a reload
    /// of the window does not open them again.
    pub fn take_all(&self) -> Vec<OpenRequest> {
        self.0
            .lock()
            .map(|mut waiting| waiting.drain(..).collect())
            .unwrap_or_default()
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().map(|waiting| waiting.len()).unwrap_or(0)
    }
}

/// Every file named in a launch's arguments (after the program's own name),
/// in order and once each; a relative one is taken from where that launch
/// started. Switches (`--background`) and names that are not files are
/// passed over. `is_file` is the disk, played by the tests.
pub fn files_in_args(
    args: impl IntoIterator<Item = OsString>,
    cwd: Option<&Path>,
    is_file: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    for arg in args.into_iter().skip(1) {
        if files.len() >= MAX_ARGS {
            break;
        }
        if arg.is_empty() || arg.to_string_lossy().starts_with("--") {
            continue;
        }
        let path = PathBuf::from(arg);
        let path = match cwd {
            Some(cwd) if path.is_relative() => cwd.join(path),
            _ => path,
        };
        if is_file(&path) && !files.contains(&path) {
            files.push(path);
        }
    }
    files
}

/// Every file the system asked the app to open (macOS: double-clicked in
/// Finder, "Open With", dropped on the Dock icon), in order and once each.
/// Only `file:` addresses that are files on this disk; anything else (a web
/// address, a folder) is passed over.
pub fn files_in_urls<'a>(
    urls: impl IntoIterator<Item = &'a tauri::Url>,
    is_file: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    for url in urls {
        if files.len() >= MAX_ARGS {
            break;
        }
        if url.scheme() != "file" {
            continue;
        }
        let Ok(path) = url.to_file_path() else {
            continue;
        };
        if is_file(&path) && !files.contains(&path) {
            files.push(path);
        }
    }
    files
}

/// Does a launch that is not for a quick tool show the editor window?
/// Started in the background (`--background`, at sign-in) it shows none,
/// unless it was also given files: those were dropped without a word, and
/// the app sat in the tray with nothing open.
pub fn editor_at_start(background: bool, files: usize) -> bool {
    !background || files > 0
}

/// Does a second launch bring the editor to the front? One with files
/// always; one with nothing but `--background` (the sign-in start, when a
/// copy already runs) leaves the person's screen alone.
pub fn editor_for_second_launch(background: bool, files: usize) -> bool {
    files > 0 || !background
}

/// Files the system asked for before the app had set itself up. macOS says
/// "open these" to a starting app before Tauri's setup has run, when there
/// is no queue, no engine and no window to show yet: they are kept here and
/// setup takes them, as if they had been named on the command line.
#[derive(Default)]
pub struct BeforeSetup(Mutex<(bool, Vec<PathBuf>)>);

impl BeforeSetup {
    pub const fn new() -> Self {
        Self(Mutex::new((false, Vec::new())))
    }

    /// Files asked for now. Before setup they are kept and none is given
    /// back; after it they are given back to be opened at once.
    pub fn arrived(&self, files: Vec<PathBuf>) -> Vec<PathBuf> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.0 {
            return files;
        }
        for file in files {
            if state.1.len() < MAX_ARGS && !state.1.contains(&file) {
                state.1.push(file);
            }
        }
        Vec::new()
    }

    /// Setup is done: the files kept until now, in order. From here on
    /// `arrived` gives its files straight back.
    pub fn set_up(&self) -> Vec<PathBuf> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.0 = true;
        std::mem::take(&mut state.1)
    }
}

/// This run's.
pub static BEFORE_SETUP: BeforeSetup = BeforeSetup::new();

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    fn all_files(_: &Path) -> bool {
        true
    }

    /// Fails with the single slot: only `a.pdf` was taken.
    #[test]
    fn every_file_of_a_launch_is_taken_in_order() {
        let found = files_in_args(
            args(&["zood.exe", "/docs/a.pdf", "/docs/b.pdf", "/docs/c.pdf"]),
            None,
            all_files,
        );
        assert_eq!(
            found,
            vec![
                PathBuf::from("/docs/a.pdf"),
                PathBuf::from("/docs/b.pdf"),
                PathBuf::from("/docs/c.pdf")
            ]
        );
    }

    #[test]
    fn the_program_name_switches_and_missing_files_are_passed_over() {
        let found = files_in_args(
            args(&[
                "/docs/zood.exe",
                "--background",
                "",
                "/docs/gone.pdf",
                "/docs/a.pdf",
            ]),
            None,
            |path| path != Path::new("/docs/gone.pdf"),
        );
        assert_eq!(found, vec![PathBuf::from("/docs/a.pdf")]);
    }

    #[test]
    fn a_relative_name_is_taken_from_where_the_launch_started() {
        let found = files_in_args(
            args(&["zood", "report.pdf"]),
            Some(Path::new("/home/me/docs")),
            all_files,
        );
        assert_eq!(found, vec![PathBuf::from("/home/me/docs/report.pdf")]);
    }

    #[test]
    fn a_file_named_twice_is_taken_once() {
        let found = files_in_args(args(&["zood", "/a.pdf", "/a.pdf"]), None, all_files);
        assert_eq!(found, vec![PathBuf::from("/a.pdf")]);
    }

    /// As Explorer passes them: one quoted argument each, spaces, Arabic
    /// letters and the long-path prefix kept whole.
    #[test]
    fn arabic_names_spaces_and_long_paths_stay_whole() {
        let arabic = "C:\\Users\\me\\المستندات\\عقد الإيجار 2026.pdf";
        let long = "\\\\?\\C:\\Users\\me\\a very long folder\\report.pdf";
        let found = files_in_args(args(&["zood.exe", arabic, long]), None, all_files);
        assert_eq!(found, vec![PathBuf::from(arabic), PathBuf::from(long)]);
    }

    #[test]
    fn a_launch_cannot_name_files_without_end() {
        let mut many = vec!["zood".to_string()];
        many.extend((0..MAX_ARGS + 40).map(|n| format!("/docs/{n}.pdf")));
        let found = files_in_args(many.into_iter().map(OsString::from), None, all_files);
        assert_eq!(found.len(), MAX_ARGS);
    }

    /// Fails with the single slot: `b.pdf` wrote over `a.pdf` before the
    /// window had taken it (three PDFs selected in Explorer, then Enter).
    #[test]
    fn files_arriving_one_after_another_all_wait_in_order() {
        let queue = OpenQueue::default();
        assert!(queue.push(Path::new("/docs/a.pdf"), None));
        assert!(queue.push(Path::new("/docs/b.pdf"), Some("fillSign")));
        assert!(queue.push(Path::new("/docs/c.pdf"), None));
        let taken = queue.take_all();
        assert_eq!(
            taken,
            vec![
                OpenRequest {
                    path: "/docs/a.pdf".into(),
                    tool: None
                },
                OpenRequest {
                    path: "/docs/b.pdf".into(),
                    tool: Some("fillSign".into())
                },
                OpenRequest {
                    path: "/docs/c.pdf".into(),
                    tool: None
                },
            ]
        );
    }

    #[test]
    fn taking_empties_the_queue_so_a_reload_opens_nothing_again() {
        let queue = OpenQueue::default();
        queue.push(Path::new("/docs/a.pdf"), None);
        assert_eq!(queue.take_all().len(), 1);
        assert!(queue.take_all().is_empty());
    }

    #[test]
    fn the_same_file_waits_once_and_keeps_the_tool_asked_for() {
        let queue = OpenQueue::default();
        queue.push(Path::new("/docs/a.pdf"), Some("fillSign"));
        queue.push(Path::new("/docs/a.pdf"), None);
        assert_eq!(
            queue.take_all(),
            vec![OpenRequest {
                path: "/docs/a.pdf".into(),
                tool: Some("fillSign".into())
            }]
        );
    }

    #[test]
    fn the_queue_is_bounded() {
        let queue = OpenQueue::default();
        for n in 0..MAX_WAITING {
            assert!(queue.push(Path::new(&format!("/docs/{n}.pdf")), None));
        }
        assert!(!queue.push(Path::new("/docs/one-too-many.pdf"), None));
        assert_eq!(queue.len(), MAX_WAITING);
    }

    fn urls(list: &[&str]) -> Vec<tauri::Url> {
        list.iter()
            .map(|one| tauri::Url::parse(one).unwrap())
            .collect()
    }

    /// As Finder says it: one `file:` address per file, letters outside
    /// ASCII and spaces percent-encoded.
    #[cfg(unix)]
    #[test]
    fn files_the_system_asks_for_are_taken_in_order_with_arabic_names_whole() {
        let asked = urls(&[
            "file:///Users/me/Documents/a.pdf",
            "file:///Users/me/%D8%A7%D9%84%D9%85%D8%B3%D8%AA%D9%86%D8%AF%D8%A7%D8%AA/%D8%B9%D9%82%D8%AF%20%D8%A7%D9%84%D8%A5%D9%8A%D8%AC%D8%A7%D8%B1%202026.pdf",
            "file:///Users/me/Documents/c.pdf",
        ]);
        let found = files_in_urls(&asked, all_files);
        assert_eq!(
            found,
            vec![
                PathBuf::from("/Users/me/Documents/a.pdf"),
                PathBuf::from("/Users/me/المستندات/عقد الإيجار 2026.pdf"),
                PathBuf::from("/Users/me/Documents/c.pdf"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn web_addresses_missing_files_and_repeats_are_passed_over() {
        let asked = urls(&[
            "https://example.com/a.pdf",
            "zood://open?file=/a.pdf",
            "file:///docs/gone.pdf",
            "file:///docs/a.pdf",
            "file:///docs/a.pdf",
        ]);
        let found = files_in_urls(&asked, |path| path != Path::new("/docs/gone.pdf"));
        assert_eq!(found, vec![PathBuf::from("/docs/a.pdf")]);
    }

    #[cfg(unix)]
    #[test]
    fn the_system_cannot_ask_for_files_without_end() {
        let many: Vec<tauri::Url> = (0..MAX_ARGS + 40)
            .map(|n| tauri::Url::parse(&format!("file:///docs/{n}.pdf")).unwrap())
            .collect();
        assert_eq!(files_in_urls(&many, all_files).len(), MAX_ARGS);
    }

    /// Fails with the launch as it was: `--background report.pdf` showed no
    /// window and the file was never opened.
    #[test]
    fn a_background_launch_with_a_file_shows_the_editor() {
        assert!(editor_at_start(true, 1));
        assert!(!editor_at_start(true, 0));
        assert!(editor_at_start(false, 0));
        assert!(editor_at_start(false, 3));
    }

    #[test]
    fn a_second_background_launch_without_files_leaves_the_screen_alone() {
        assert!(!editor_for_second_launch(true, 0));
        assert!(editor_for_second_launch(true, 1));
        assert!(editor_for_second_launch(false, 0));
        assert!(editor_for_second_launch(false, 2));
    }

    /// A Mac's cold start: "open these" comes before setup. Fails if the
    /// files are handled at once (no queue yet) or forgotten.
    #[test]
    fn files_asked_for_before_setup_wait_for_it_and_later_ones_do_not() {
        let early = BeforeSetup::new();
        assert!(early.arrived(vec![PathBuf::from("/a.pdf")]).is_empty());
        assert!(early
            .arrived(vec![PathBuf::from("/a.pdf"), PathBuf::from("/b.pdf")])
            .is_empty());
        assert_eq!(
            early.set_up(),
            vec![PathBuf::from("/a.pdf"), PathBuf::from("/b.pdf")]
        );
        // The app is up: the next ones are opened at once, and setup's share
        // is not handed out twice.
        assert_eq!(
            early.arrived(vec![PathBuf::from("/c.pdf")]),
            vec![PathBuf::from("/c.pdf")]
        );
        assert!(early.set_up().is_empty());
    }
}
