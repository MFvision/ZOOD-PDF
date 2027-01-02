//! Talking inside the app: the microphone of the AI chat, for a question
//! about the open document or the answers to a form's questions
//! (`packages/ui/src/ai/talk/`).
//!
//! The same ear (`ear.rs`) and the same model that hears as Ask ZOOD's
//! island, with a turn of its own: the island's `Moment` holds the screen,
//! the files and the window in front, none of which a chat needs, and one
//! overwriting the other would answer the wrong question. Only one of them
//! listens at a time. Ask ZOOD's keys always win: the chat gives way and is
//! told (`ASIDE_EVENT`); the chat never takes the microphone from the island.
//!
//! What was heard stays in memory until it is read, once, and is dropped.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use super::{ear, AskState};
use crate::ai::AiState;

/// How loud the person is, 0..1, to the window that listens.
pub const LEVEL_EVENT: &str = "talk://level";
/// The microphone was taken by Ask ZOOD's keys, or by another window.
pub const ASIDE_EVENT: &str = "talk://aside";

/// The microphone, open for one window.
struct Open {
    recording: ear::Recording,
    window: String,
    turn: u64,
}

/// What one window heard, waiting to be read.
struct Kept {
    sound: ear::Sound,
    window: String,
    turn: u64,
}

/// The turns, numbered, and the one whose microphone is still opening: a
/// turn ended meanwhile is no longer here, and is dropped as it opens.
#[derive(Default)]
struct Turns {
    last: u64,
    opening: Option<(u64, String)>,
}

#[derive(Default)]
pub struct TalkState {
    open: Mutex<Option<Open>>,
    /// Held while the microphone opens, which can take seconds; `open` is not.
    opening: Mutex<()>,
    kept: Mutex<Option<Kept>>,
    turns: Mutex<Turns>,
}

fn held<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

impl TalkState {
    fn begin(&self, window: &str) -> u64 {
        let mut turns = held(&self.turns);
        turns.last += 1;
        turns.opening = Some((turns.last, window.to_string()));
        turns.last
    }

    /// The microphone of `turn` is open: false when the turn ended meanwhile.
    fn opened(&self, turn: u64) -> bool {
        held(&self.turns)
            .opening
            .take_if(|(opening, _)| *opening == turn)
            .is_some()
    }

    /// Ends whatever listens and forgets what was heard, for `window` or,
    /// with None, for every window. The window that was listening, if any.
    fn end(&self, window: Option<&str>) -> Option<String> {
        let ours = |of: &str| window.is_none_or(|window| window == of);
        let opening = held(&self.turns).opening.take_if(|(_, of)| ours(of));
        held(&self.kept).take_if(|kept| ours(&kept.window));
        let open = held(&self.open).take_if(|open| ours(&open.window));
        match open {
            Some(open) => {
                drop(open.recording.finish());
                Some(open.window)
            }
            None => opening.map(|(_, window)| window),
        }
    }

    /// What `window` heard in `turn`, once: reading it takes it.
    fn take(&self, window: &str, turn: u64) -> Option<ear::Sound> {
        held(&self.kept)
            .take_if(|kept| kept.window == window && kept.turn == turn)
            .map(|kept| kept.sound)
    }
}

/// Ask ZOOD's keys were pressed: the chat stops listening, and is told.
pub fn give_way<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.state::<TalkState>().end(None) {
        let _ = app.emit_to(window.as_str(), ASIDE_EVENT, ());
    }
}

/// A window closed: the microphone it had open closes with it.
pub fn closed<R: Runtime>(app: &AppHandle<R>, window: &str) {
    // Closing a microphone waits for its thread: never on the main one.
    let (app, window) = (app.clone(), window.to_string());
    std::thread::spawn(move || app.state::<TalkState>().end(Some(&window)));
}

/// Starts listening for this window. Answers the turn, which `talk_stop` and
/// `talk_transcribe` are given back; `E_BUSY` while Ask ZOOD listens.
#[tauri::command]
pub async fn talk_listen<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<u64, String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TalkState>();
        let _opening = held(&state.opening);
        if app.state::<AskState>().listens() {
            return Err("E_BUSY: Ask ZOOD is listening".to_string());
        }
        if let Some(other) = state.end(None).filter(|other| *other != label) {
            let _ = app.emit_to(other.as_str(), ASIDE_EVENT, ());
        }
        let turn = state.begin(&label);
        let (handle, to) = (app.clone(), label.clone());
        let recording = ear::start(move |level| {
            let _ = handle.emit_to(to.as_str(), LEVEL_EVENT, level);
        });
        let mut open = held(&state.open);
        let current = state.opened(turn);
        let recording = recording?;
        if !current {
            drop(open);
            drop(recording.finish());
            return Err("E_ASIDE: stopped while the microphone opened".to_string());
        }
        *open = Some(Open {
            recording,
            window: label,
            turn,
        });
        Ok(turn)
    })
    .await
    .map_err(|e| format!("E_MIC: {e}"))?
}

/// The person is done speaking: how many seconds were heard.
#[tauri::command]
pub async fn talk_stop<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    turn: u64,
) -> Result<f32, String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TalkState>();
        let open = held(&state.open)
            .take_if(|open| open.window == label && open.turn == turn)
            .ok_or_else(|| "E_ASIDE: that turn is over".to_string())?;
        let sound = open.recording.finish()?;
        let seconds = sound.seconds();
        *held(&state.kept) = Some(Kept {
            sound,
            window: label,
            turn,
        });
        Ok(seconds)
    })
    .await
    .map_err(|e| format!("E_MIC: {e}"))?
}

/// Never mind: the microphone closes and what was heard is forgotten.
#[tauri::command]
pub async fn talk_drop<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<TalkState>().end(Some(&label));
    })
    .await
    .map_err(|e| format!("E_MIC: {e}"))
}

/// What was said in `turn`, as text, read as `ask_transcribe` reads it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn talk_transcribe<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    ai_state: State<'_, AiState>,
    state: State<'_, TalkState>,
    id: String,
    model: String,
    words: Option<Vec<String>>,
    langs: Option<Vec<String>>,
    turn: u64,
) -> Result<String, String> {
    let sound = state
        .take(window.label(), turn)
        .ok_or_else(|| "E_ASIDE: that turn is over".to_string())?;
    super::words_in(
        &app,
        &ai_state,
        sound,
        id,
        model,
        words.unwrap_or_default(),
        langs.unwrap_or_default(),
    )
    .await
}

/// Holds the hearing model to the languages an answer can be in: it names
/// the language before it writes the words, and a lone short word gives it
/// too little to go by. Of 38 recordings of Arabic speakers saying «نعم» or
/// «لا», 7 were read as said when it chose freely (the rest came out as
/// Hindi, Chinese, or an English "No."), and 37 when held to Arabic
/// (2026-12-31, the larger model). "None" is its own word for a sound that
/// is no speech. Nothing asked for, or a language not known here: no hold.
///
/// The expected words are not given to it as context, which looks like the
/// easier way: told to expect «نعم», it heard «لا» as «نعم».
///
/// A yes or a no is held to the one language it was asked in: with both
/// allowed only 12 of the 38 were right, and three «نعم» came out as "No.".
pub fn spoken_in(langs: &[String]) -> Option<String> {
    let names: Vec<&str> = langs
        .iter()
        .take(2)
        .map(|lang| match lang.as_str() {
            "ar" => Some("Arabic"),
            "en" => Some("English"),
            _ => None,
        })
        .collect::<Option<_>>()?;
    if names.is_empty() {
        return None;
    }
    let named: Vec<String> = names
        .iter()
        .map(|name| format!("\"language {name}<asr_text>\" [^<]*"))
        .collect();
    Some(format!(
        "root ::= {} | \"language None<asr_text>\"",
        named.join(" | ")
    ))
}

/// A lone «نعم» from a model held to Arabic alone: read once more before it
/// counts (`super::words_in`).
pub fn a_yes_to_check(langs: &[String], heard: &str) -> bool {
    langs == ["ar"] && heard.trim_matches(|c: char| !c.is_alphabetic()) == "نعم"
}

/// An English "no", alone or said twice.
pub fn says_no(heard: &str) -> bool {
    let mut words = heard
        .split(|c: char| !c.is_alphabetic())
        .filter(|word| !word.is_empty())
        .peekable();
    words.peek().is_some() && words.all(|word| word.eq_ignore_ascii_case("no"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_is_held_to_known_languages_only() {
        let of =
            |langs: &[&str]| spoken_in(&langs.iter().map(|l| l.to_string()).collect::<Vec<_>>());
        assert_eq!(of(&[]), None);
        assert_eq!(of(&["ar", "fr"]), None);
        assert_eq!(of(&["\" [^x]* "]), None);
        assert_eq!(
            of(&["ar"]).unwrap(),
            "root ::= \"language Arabic<asr_text>\" [^<]* | \"language None<asr_text>\""
        );
        assert!(of(&["ar", "en"])
            .unwrap()
            .contains("language English<asr_text>"));
    }

    #[test]
    fn a_lone_arabic_yes_is_read_again_and_an_english_no_undoes_it() {
        let ar = ["ar".to_string()];
        assert!(a_yes_to_check(&ar, "نعم."));
        assert!(!a_yes_to_check(&ar, "لا."));
        assert!(!a_yes_to_check(&ar, "نعم اسمي سارة"));
        assert!(!a_yes_to_check(&["en".to_string()], "نعم"));
        assert!(!a_yes_to_check(&[], "نعم"));
        assert!(says_no("No."));
        assert!(says_no("no, no"));
        // What «نعم» itself comes out as when it is read as English.
        for heard in ["Name.", "Now.", "Nam.", "نعم.", "", "."] {
            assert!(!says_no(heard), "{heard}");
        }
    }

    fn kept(window: &str, turn: u64) -> TalkState {
        let state = TalkState::default();
        *state.kept.lock().unwrap() = Some(Kept {
            sound: ear::Sound {
                rate: 16_000,
                samples: vec![0.0; 16],
            },
            window: window.into(),
            turn,
        });
        state
    }

    #[test]
    fn what_was_heard_is_read_once_by_its_own_window_and_turn() {
        let state = kept("main", 3);
        assert!(state.take("doc-1", 3).is_none());
        assert!(state.take("main", 2).is_none());
        assert!(state.take("main", 3).is_some());
        assert!(state.take("main", 3).is_none());
    }

    #[test]
    fn never_mind_forgets_only_that_windows_words() {
        let state = kept("main", 1);
        state.end(Some("doc-1"));
        assert!(state.take("main", 1).is_some());
        let state = kept("main", 1);
        state.end(Some("main"));
        assert!(state.take("main", 1).is_none());
        // Ask ZOOD's keys: whoever it was.
        let state = kept("main", 1);
        state.end(None);
        assert!(state.take("main", 1).is_none());
    }

    #[test]
    fn a_turn_ended_while_its_microphone_opens_does_not_listen() {
        let state = TalkState::default();
        let turn = state.begin("main");
        // Another window's "never mind" is not this one's.
        assert_eq!(state.end(Some("doc-1")), None);
        assert!(state.opened(turn));
        let turn = state.begin("main");
        assert_eq!(state.end(None).as_deref(), Some("main"));
        assert!(!state.opened(turn));
    }
}
