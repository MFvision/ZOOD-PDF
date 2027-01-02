//! Quit, asked first. The application menu's Quit (and Cmd+Q) is the app's
//! own item, not the system's: that one ends the app at once, and a stray
//! click on it, while a big file made the Mac slow, closed ZOOD with its
//! documents open and no word said (0.4.26). Now, while documents are open,
//! a dialog of the system's own asks — so it is asked even while the page is
//! too busy to answer — unless the person chose "Don't ask again". Unsaved
//! changes are always asked about.
//!
//! What each window last reported is a moment old: a letter typed into a form
//! is written in steps, and on a slow computer it was a second and a half
//! before the report followed. Quit pressed in that time closed the app with
//! no word about it (reproduced 2026-12-31). So before Quit, or a window's
//! close button, takes "nothing unsaved" for an answer, the page is asked,
//! and answers once what is on its way has landed (`ask_pages`). A page too
//! busy to answer in time is not taken for one with nothing to lose.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use crate::updates::{total_open, UnsavedState, MAX_TABS_PER_WINDOW};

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

/// The windows in which details are being typed (Settings, My details) that
/// are not in the store yet, by label. Such a window is asked before it
/// closes, or ZOOD quits, with no document open too: its page answers once they
/// are kept. Typed on the first day, with nothing open yet, they were gone
/// (L162, 2027-01-01).
#[derive(Default)]
pub struct TypingState(Mutex<HashSet<String>>);

#[tauri::command]
pub fn typing_report(window: WebviewWindow, state: State<'_, TypingState>, typing: bool) {
    if let Ok(mut labels) = state.0.lock() {
        if typing {
            labels.insert(window.label().to_string());
        } else {
            labels.remove(window.label());
        }
    }
}

/// The windows still open in which details are being typed.
fn windows_typing<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    let Some(state) = app.try_state::<TypingState>() else {
        return Vec::new();
    };
    let Ok(mut labels) = state.0.lock() else {
        return Vec::new();
    };
    labels.retain(|label| app.get_webview_window(label).is_some());
    labels.iter().cloned().collect()
}

/// Asks a page how many of its documents have unsaved changes; the payload is
/// the number of the asking, which the answer carries back.
const ASK_EVENT: &str = "warraq://unsaved-ask";
/// How long a page is waited for. It gives itself less than this for what is
/// still on its way (`QUIT_SETTLE_MS` in the interface), so only a page that
/// is not answering at all is given up on.
const ANSWER_LIMIT: Duration = Duration::from_millis(3000);

/// What the windows asked have answered: how many documents each has with
/// unsaved changes, or `None` while it has not.
#[derive(Debug, Default)]
pub(crate) struct Answers(HashMap<String, Option<u32>>);

impl Answers {
    pub(crate) fn unsaved(&self) -> u32 {
        self.0
            .values()
            .flatten()
            .fold(0u32, |sum, n| sum.saturating_add(*n))
    }

    /// How many windows did not answer.
    pub(crate) fn silent(&self) -> u32 {
        self.0.values().filter(|count| count.is_none()).count() as u32
    }
}

/// The askings under way, by number.
#[derive(Default)]
struct Askings {
    last: u32,
    open: HashMap<u32, Answers>,
}

/// An answer counts for its own asking only and is not kept as the window's
/// report: words typed and then given up would be "unsaved" for good.
#[derive(Default)]
pub struct AskingState {
    askings: Mutex<Askings>,
    answered: Condvar,
}

impl AskingState {
    fn begin(&self, labels: &[String]) -> Option<u32> {
        let mut askings = self.askings.lock().ok()?;
        askings.last = askings.last.wrapping_add(1);
        let number = askings.last;
        let nobody_yet = labels.iter().map(|label| (label.clone(), None)).collect();
        askings.open.insert(number, Answers(nobody_yet));
        Some(number)
    }

    fn answer(&self, number: u32, label: &str, count: u32) {
        if let Ok(mut askings) = self.askings.lock() {
            if let Some(answer) = askings
                .open
                .get_mut(&number)
                .and_then(|answers| answers.0.get_mut(label))
            {
                *answer = Some(count.min(MAX_TABS_PER_WINDOW));
            }
        }
        self.answered.notify_all();
    }

    /// Waits until every window asked in `number` has answered, or for `limit`.
    fn finish(&self, number: u32, limit: Duration) -> Answers {
        let until = Instant::now() + limit;
        let Ok(mut askings) = self.askings.lock() else {
            return Answers::default();
        };
        while askings
            .open
            .get(&number)
            .is_some_and(|answers| answers.silent() > 0)
        {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            match self.answered.wait_timeout(askings, left) {
                Ok((held, _)) => askings = held,
                Err(_) => return Answers::default(),
            }
        }
        askings.open.remove(&number).unwrap_or_default()
    }
}

/// A page's answer: its number as of now, everything on its way counted.
#[tauri::command]
pub fn unsaved_answer(
    window: WebviewWindow,
    asking: State<'_, AskingState>,
    asked: u32,
    count: u32,
) {
    asking.answer(asked, window.label(), count);
}

/// The windows with a document open, or with details being typed.
pub(crate) fn windows_to_ask<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    let with_document = app
        .try_state::<OpenState>()
        .and_then(|open| {
            let counts = open.0.lock().ok()?;
            Some(counts.keys().cloned().collect::<Vec<_>>())
        })
        .unwrap_or_default();
    each_once(with_document, windows_typing(app))
        .into_iter()
        .filter(|label| app.get_webview_window(label).is_some())
        .collect()
}

fn each_once(first: Vec<String>, second: Vec<String>) -> Vec<String> {
    let mut labels: Vec<String> = first.into_iter().chain(second).collect();
    labels.sort();
    labels.dedup();
    labels
}

/// Asks the pages of `labels` for their number and waits for the answers.
/// Never on the main thread: the answers come in on it.
pub(crate) fn ask_pages<R: Runtime>(app: &AppHandle<R>, labels: Vec<String>) -> Answers {
    let Some(state) = app.try_state::<AskingState>() else {
        return Answers::default();
    };
    if labels.is_empty() {
        return Answers::default();
    }
    let Some(number) = state.begin(&labels) else {
        return Answers::default();
    };
    for label in &labels {
        let _ = app.emit_to(label.as_str(), ASK_EVENT, number);
    }
    let mut answers = state.finish(number, ANSWER_LIMIT);
    // Closed while it was waited for: nothing of it is left to lose.
    answers
        .0
        .retain(|label, _| app.get_webview_window(label).is_some());
    answers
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
    /// A window did not answer: the same question, saying so.
    Unsure,
}

fn what_to_ask(open: u32, unsaved: u32, unsure: bool, ask_when_open: bool) -> Ask {
    if unsaved > 0 {
        Ask::Unsaved(unsaved)
    } else if unsure {
        Ask::Unsure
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

/// Quit was chosen and the windows are being asked: a second Cmd+Q in that
/// time is the same Quit.
static QUIT_ASKING: AtomicBool = AtomicBool::new(false);

/// Quit from the menu or Cmd+Q.
pub fn quit_asking<R: Runtime>(app: &AppHandle<R>) {
    let labels = windows_to_ask(app);
    // Unsaved changes are known of and nothing else is on its way, or no
    // window has anything: nothing to wait for.
    let known = reported_unsaved(app);
    if (known > 0 && windows_typing(app).is_empty()) || labels.is_empty() {
        ask_to_quit(app, known, false);
        return;
    }
    if QUIT_ASKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let answers = ask_pages(&handle, labels);
        let main = handle.clone();
        let asked = handle.run_on_main_thread(move || {
            QUIT_ASKING.store(false, Ordering::SeqCst);
            let unsaved = reported_unsaved(&main).max(answers.unsaved());
            ask_to_quit(&main, unsaved, answers.silent() > 0);
        });
        if asked.is_err() {
            QUIT_ASKING.store(false, Ordering::SeqCst);
        }
    });
}

fn reported_unsaved<R: Runtime>(app: &AppHandle<R>) -> u32 {
    app.try_state::<UnsavedState>()
        .map(|state| total(app, &state.0))
        .unwrap_or(0)
}

/// Quit's question, by what the windows have said; quits at once when there is none.
fn ask_to_quit<R: Runtime>(app: &AppHandle<R>, unsaved: u32, unsure: bool) {
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };

    let open = app
        .try_state::<OpenState>()
        .map(|state| total(app, &state.0))
        .unwrap_or(0);
    let handle = app.clone();
    match what_to_ask(open, unsaved, unsure, load(app).ask_when_open) {
        Ask::Nothing => app.exit(0),
        ask @ (Ask::Unsaved(_) | Ask::Unsure) => {
            let words = match ask {
                Ask::Unsaved(count) => crate::menu::quit_words(count, true),
                _ => {
                    let words = crate::menu::quit_words(1, true);
                    crate::menu::QuitWords {
                        message: words.unsure.clone(),
                        ..words
                    }
                }
            };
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
    /// When the page was too busy to say whether it has unsaved changes.
    unsure: String,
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

/// The close question for `count` unsaved documents, or for none when the
/// page could not say: title, message, the button that closes, the one that
/// cancels.
fn close_question(count: u32, said: Option<&CloseWords>) -> (String, String, String, String) {
    let pick = |text: Option<&String>, english: &str| {
        text.filter(|text| !text.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| english.to_string())
            .replace("{count}", &count.to_string())
    };
    let message = if count == 0 {
        pick(
            said.map(|w| &w.unsure),
            "ZOOD PDF is still working and could not check for unsaved changes. Closing now may lose what was just changed.",
        )
    } else if count == 1 {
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
    let app = window.app_handle();
    let label = window.label().to_string();
    let unsaved = unsaved_in(app, &label);
    // No document in it and nothing typed: a quick tool's window, or Home alone.
    if unsaved == 0 && !windows_to_ask(app).contains(&label) {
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
    if unsaved > 0 && !windows_typing(app).contains(&label) {
        ask_to_close(window, unsaved);
        return;
    }
    // Nothing unsaved that it told of, or details to keep first: its page is asked, and the window
    // closes as soon as it says the same.
    let window = window.clone();
    std::thread::spawn(move || {
        let app = window.app_handle().clone();
        let answers = ask_pages(&app, vec![label.clone()]);
        let closing = window.clone();
        let asked = app.run_on_main_thread(move || {
            let unsaved = unsaved_in(closing.app_handle(), closing.label()).max(answers.unsaved());
            if unsaved > 0 || answers.silent() > 0 {
                ask_to_close(&closing, unsaved);
            } else {
                close_asked(closing.label());
                let _ = closing.destroy();
            }
        });
        if asked.is_err() {
            close_asked(&label);
        }
    });
}

fn unsaved_in<R: Runtime>(app: &AppHandle<R>, label: &str) -> u32 {
    app.try_state::<UnsavedState>()
        .and_then(|state| {
            state
                .0
                .lock()
                .ok()
                .and_then(|counts| counts.get(label).copied())
        })
        .unwrap_or(0)
}

/// The window's question is answered: its close button asks again next time.
fn close_asked(label: &str) {
    if let Ok(mut asking) = CLOSE_ASKING.lock() {
        asking.retain(|each| each != label);
    }
}

/// Shows the close question; `unsaved` is 0 when the page could not say.
fn ask_to_close<R: Runtime>(window: &tauri::Window<R>, unsaved: u32) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let said = CLOSE_WORDS.lock().ok().and_then(|words| words.clone());
    let (title, message, close, cancel) = close_question(unsaved, said.as_ref());
    let closing = window.clone();
    window
        .app_handle()
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(close, cancel))
        .show(move |close| {
            close_asked(closing.label());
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
        assert_eq!(what_to_ask(0, 0, false, true), Ask::Nothing);
        assert_eq!(what_to_ask(2, 0, false, true), Ask::Open(2));
        assert_eq!(what_to_ask(2, 0, false, false), Ask::Nothing);
        assert_eq!(what_to_ask(2, 1, false, false), Ask::Unsaved(1));
        assert_eq!(what_to_ask(0, 1, false, true), Ask::Unsaved(1));
        // A window that did not answer is never quit over in silence.
        assert_eq!(what_to_ask(1, 0, true, false), Ask::Unsure);
        assert_eq!(what_to_ask(1, 1, true, false), Ask::Unsaved(1));
    }

    #[test]
    fn a_window_with_a_document_and_details_typed_is_asked_once() {
        let of = |labels: &[&str]| labels.iter().map(|l| l.to_string()).collect::<Vec<_>>();
        assert_eq!(each_once(of(&[]), of(&["main"])), of(&["main"]));
        assert_eq!(
            each_once(of(&["main", "doc-1"]), of(&["main"])),
            of(&["doc-1", "main"])
        );
    }

    #[test]
    fn quit_waits_for_every_page_and_names_the_silent_ones() {
        let state = std::sync::Arc::new(AskingState::default());
        let both = ["main".to_string(), "doc-1".to_string()];
        let number = state.begin(&both).unwrap();
        let page = state.clone();
        let answering = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            page.answer(number, "main", 0);
            // An answer to another asking is not one to this, nor is one of a window not asked.
            page.answer(number + 1, "doc-1", 9);
            page.answer(number, "doc-2", 9);
            std::thread::sleep(Duration::from_millis(30));
            page.answer(number, "doc-1", 2);
        });
        let started = Instant::now();
        let answers = state.finish(number, Duration::from_secs(20));
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!((answers.unsaved(), answers.silent()), (2, 0));
        answering.join().unwrap();

        let number = state.begin(&both).unwrap();
        state.answer(number, "doc-1", 0);
        let answers = state.finish(number, Duration::from_millis(40));
        assert_eq!((answers.unsaved(), answers.silent()), (0, 1));
        // Over: a late answer finds nothing to answer.
        state.answer(number, "main", 1);
        assert!(state.askings.lock().unwrap().open.is_empty());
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
        assert!(close_question(0, None).1.contains("could not check"));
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
