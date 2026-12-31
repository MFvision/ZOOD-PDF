//! Stop means stop, on the computer's side of Ask ZOOD.
//!
//! The island never asks for anything once a request was stopped
//! (`packages/ui/src/ask/Island.tsx`, `act`). What it asked for just before
//! is the host's to let go of: a paste waits a fifth of a second for the
//! other app to come forward, saved details are typed one after another, a
//! tidy moves file after file, a file tool works in a window of its own.
//!
//! Everything the island has done carries a number, each larger than the
//! one before. Stop, Esc and Close send the last number given out
//! (`ask_stop_acting`), and nothing up to it is pressed, typed, moved or
//! written any more: the hands look right before each press ([`Act::wanted`]).
//!
//! After a double tap the email keeps the keyboard, so its Esc never reaches
//! the island. While Ask ZOOD works, the host listens for it (`ask_hear_esc`),
//! only as long as the app the person called it from is in front: Esc in
//! another app they went on to is that app's own.

use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Runtime, State};

use super::{focus, AskState, LABEL};

/// Esc was pressed in the app Ask ZOOD was called from, while it worked.
pub const ESC_EVENT: &str = "ask://esc";

/// Every act up to this number was stopped by the person.
static STOPPED: AtomicU64 = AtomicU64::new(0);
/// Counts the times Esc began to be listened for: an old watch ends when a new one starts.
static ESC_TURN: AtomicU64 = AtomicU64::new(0);
/// Held by the watch that may take the key: the next one waits until it has given it back.
static WATCH: Mutex<()> = Mutex::new(());
/// The window the hands last gave the keyboard back to: typing saved details
/// forgets the moment (`ask_hide`) before the first key is pressed.
static WORKS_IN: AtomicIsize = AtomicIsize::new(0);

/// How often the app in front is looked at while Esc is listened for.
const LOOK_EVERY: Duration = Duration::from_millis(120);
/// The longest Esc is listened for without the island asking again.
const LISTEN_AT_MOST: Duration = Duration::from_secs(20 * 60);

/// One thing the island asked the host to do, by its number.
#[derive(Clone, Copy, Debug)]
pub struct Act(u64);

impl Act {
    pub fn number(self) -> u64 {
        self.0
    }

    /// Whether the person still wants it.
    pub fn goes_on(self) -> bool {
        self.0 > STOPPED.load(Ordering::SeqCst)
    }

    /// An error once the person has stopped it: asked right before each press.
    pub fn wanted(self) -> Result<(), String> {
        if self.goes_on() {
            Ok(())
        } else {
            Err("E_CANCELLED: stopped".to_string())
        }
    }
}

impl<'de> serde::Deserialize<'de> for Act {
    fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        u64::deserialize(from).map(Act)
    }
}

/// A page that has just opened counts from the clock, which may have been set
/// back since the last one: nothing of it was stopped yet.
pub fn begin_again() {
    STOPPED.store(0, Ordering::SeqCst);
}

fn stop(up_to: u64) {
    STOPPED.fetch_max(up_to, Ordering::SeqCst);
}

/// The hands are about to work in this window.
pub(super) fn works_in(front: &focus::Front) {
    WORKS_IN.store(front.handle(), Ordering::SeqCst);
}

/// The person stopped what Ask ZOOD was at: nothing asked for up to `up_to`
/// is carried further. `tools`: the file tools it started stop too (not when
/// a new request only takes the old one's place on the island).
#[tauri::command]
pub fn ask_stop_acting<R: Runtime>(app: AppHandle<R>, up_to: u64, tools: bool) {
    stop(up_to);
    if tools {
        crate::quick::stop_for_ask(&app, up_to);
    }
}

/// Listens for Esc in the app Ask ZOOD was called from, or no longer.
#[tauri::command(async)]
pub fn ask_hear_esc<R: Runtime>(app: AppHandle<R>, state: State<'_, AskState>, on: bool) {
    let turn = ESC_TURN.fetch_add(1, Ordering::SeqCst) + 1;
    if !on {
        return;
    }
    let front = state
        .moment
        .lock()
        .map(|moment| moment.front.handle())
        .ok()
        .filter(|handle| *handle != 0)
        .unwrap_or_else(|| WORKS_IN.load(Ordering::SeqCst));
    if front == 0 {
        return;
    }
    std::thread::spawn(move || {
        let _only = WATCH.lock().unwrap_or_else(|e| e.into_inner());
        let until = Instant::now() + LISTEN_AT_MOST;
        let mut heard = false;
        while ESC_TURN.load(Ordering::SeqCst) == turn && Instant::now() < until {
            let there = focus::remember().handle() == front;
            if there != heard {
                heard = there;
                hear(&app, there);
            }
            std::thread::sleep(LOOK_EVERY);
        }
        if heard {
            hear(&app, false);
        }
    });
}

/// Takes Esc from the app in front, or gives it back. Taken, it closes Ask
/// ZOOD only: the same key closes the email being written in Outlook.
fn hear<R: Runtime>(app: &AppHandle<R>, on: bool) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    let keys = app.global_shortcut();
    let _ = keys.unregister("Escape");
    if !on {
        return;
    }
    let taken = keys.on_shortcut("Escape", |app, _, event| {
        if event.state == ShortcutState::Pressed {
            let _ = app.emit_to(LABEL, ESC_EVENT, ());
        }
    });
    if let Err(e) = taken {
        crate::ring::log(&format!("ask: Esc cannot be listened for: {e}"));
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// An act for the other files' tests, never one another test has stopped.
    pub fn act(number: u64) -> Act {
        Act(number)
    }

    pub fn stop_up_to(number: u64) {
        stop(number);
    }

    #[test]
    fn what_was_asked_for_before_stop_is_let_go_of_and_what_comes_after_is_not() {
        // Numbers far below the ones the other tests use: they run side by side.
        stop(40);
        assert!(act(39).wanted().is_err());
        assert!(act(40).wanted().unwrap_err().starts_with("E_CANCELLED"));
        assert!(act(41).wanted().is_ok());
        // A late, older Stop takes nothing back.
        stop(12);
        assert!(!act(40).goes_on());
        assert!(act(41).goes_on());
    }

    #[test]
    fn an_act_travels_as_its_number() {
        let act: Act = serde_json::from_str("1767225600123").unwrap();
        assert_eq!(act.number(), 1_767_225_600_123);
        assert!(serde_json::from_str::<Act>("null").is_err());
    }
}
