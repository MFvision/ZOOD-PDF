//! Whether the app ended in the middle of a local model's work.
//!
//! A model that is too much for a computer does not fail politely: the
//! machine freezes and is restarted by hand (an 8 GB Mac with a 4B model,
//! 2026-10-31), or the system ends the app. Nothing of a request is kept, so
//! the next start is clean, but the same model would be loaded for the next
//! question and take the computer down again.
//!
//! So while a model is being read into memory or is writing, a small file in
//! the app's data folder says so (`ai-working.json`). It goes when the work
//! ends, however it ends, and when the app quits. A start that finds it knows
//! the last run ended in the middle of that model's work: a strike against
//! the model. Two strikes within [`WINDOW_SECS`] and the interface stops
//! choosing that model on this computer (`ai_struck`), takes the lighter one,
//! and tells the person once. Choosing the model again in Settings forgives
//! it (`ai_forgive`).
//!
//! Only the model's catalogue id and two times are written: no request, no
//! words.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const WORKING: &str = "ai-working.json";
const STRIKES: &str = "ai-strikes.json";
/// Strikes older than this are forgotten: two weeks.
pub const WINDOW_SECS: u64 = 14 * 24 * 60 * 60;
/// This many strikes inside the window and the model is no longer chosen.
pub const STRIKES_OUT: usize = 2;
/// A bound on what is read back: the files are a few hundred bytes.
const MOST_BYTES: u64 = 16 * 1024;
const MOST_MODELS: usize = 32;
const MOST_TIMES: usize = 8;

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
struct Working {
    model: String,
    at: u64,
}

/// Strikes by model id: when each happened, in seconds since 1970.
type Strikes = BTreeMap<String, Vec<u64>>;

/// One writer at a time: the engine thread marks, commands read.
static LOCK: Mutex<()> = Mutex::new(());
/// The app's data folder, set once at start (`start`).
static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Seconds since 1970, now.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A catalogue id, and nothing else, is ever written or read back.
fn is_id(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 80
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn read_small(path: &Path) -> Option<String> {
    let size = std::fs::metadata(path).ok()?.len();
    if size > MOST_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn read_strikes(dir: &Path, now: u64) -> Strikes {
    let mut strikes: Strikes = read_small(&dir.join(STRIKES))
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    strikes.retain(|model, times| {
        times.retain(|at| *at <= now && now - *at <= WINDOW_SECS);
        times.sort_unstable();
        if times.len() > MOST_TIMES {
            times.drain(..times.len() - MOST_TIMES);
        }
        is_id(model) && !times.is_empty()
    });
    while strikes.len() > MOST_MODELS {
        let Some(first) = strikes.keys().next().cloned() else {
            break;
        };
        strikes.remove(&first);
    }
    strikes
}

fn write_strikes(dir: &Path, strikes: &Strikes) {
    let path = dir.join(STRIKES);
    if strikes.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    if let Ok(text) = serde_json::to_string(strikes) {
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(path, text);
    }
}

/// A model starts work: said in the data folder until [`end`].
pub fn begin(dir: &Path, model: &str, now: u64) {
    if !is_id(model) {
        return;
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let working = Working {
        model: model.to_string(),
        at: now,
    };
    if let Ok(text) = serde_json::to_string(&working) {
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(dir.join(WORKING), text);
    }
}

/// The work ended (done, failed, stopped), or the app quits: nothing is
/// under way any more.
pub fn end(dir: &Path) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = std::fs::remove_file(dir.join(WORKING));
}

/// At start: a model that was still working when the last run ended gets a
/// strike. Returns that model's id, when there was one.
pub fn settle(dir: &Path, now: u64) -> Option<String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = dir.join(WORKING);
    let left = read_small(&path).and_then(|text| serde_json::from_str::<Working>(&text).ok());
    // Whatever it held, it is of the run before: gone before this run's work begins.
    let _ = std::fs::remove_file(&path);
    let working = left.filter(|w| is_id(&w.model))?;
    let mut strikes = read_strikes(dir, now);
    strikes
        .entry(working.model.clone())
        .or_default()
        .push(working.at.min(now));
    // Read again through the same bounds, so what is written is what is read.
    write_strikes(dir, &strikes);
    let strikes = read_strikes(dir, now);
    write_strikes(dir, &strikes);
    Some(working.model)
}

/// The models with [`STRIKES_OUT`] strikes or more inside the window.
pub fn struck(dir: &Path, now: u64) -> Vec<String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_strikes(dir, now)
        .into_iter()
        .filter(|(_, times)| times.len() >= STRIKES_OUT)
        .map(|(model, _)| model)
        .collect()
}

/// The person chose `model` again: its strikes are forgotten.
pub fn forgive(dir: &Path, model: &str, now: u64) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut strikes = read_strikes(dir, now);
    if strikes.remove(model).is_some() {
        write_strikes(dir, &strikes);
    }
}

/// The app's data folder, kept for the engine thread; and the last run
/// settled, once, before any model works in this one.
pub fn start(dir: PathBuf) {
    if DIR.set(dir.clone()).is_ok() {
        if let Some(model) = settle(&dir, now()) {
            crate::core_bridge::debug_log(format!(
                "ai: the last run ended while {model} was working"
            ));
        }
    }
}

/// The folder set by [`start`]; none in a test or an example that never
/// started the app.
pub fn dir() -> Option<&'static Path> {
    DIR.get().map(PathBuf::as_path)
}

/// Marks a model at work for as long as it lives: dropped when the work
/// ends, also when it ends by a panic the engine thread catches.
pub struct AtWork(Option<&'static Path>);

impl AtWork {
    pub fn new(model: &str) -> Self {
        let dir = dir();
        if let Some(dir) = dir {
            begin(dir, model, now());
        }
        AtWork(dir)
    }
}

impl Drop for AtWork {
    fn drop(&mut self) {
        if let Some(dir) = self.0 {
            end(dir);
        }
    }
}

/// The models this computer could not carry: the interface takes the next
/// lighter one (`ask/settings.ts`).
#[tauri::command]
pub fn ai_struck() -> Vec<String> {
    dir().map(|dir| struck(dir, now())).unwrap_or_default()
}

/// The person chose a model again in Settings: it gets another chance.
#[tauri::command]
pub fn ai_forgive(model: String) {
    if let Some(dir) = dir() {
        forgive(dir, &model, now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("warraq-health-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const DAY: u64 = 24 * 60 * 60;

    #[test]
    fn work_that_ends_leaves_nothing_behind() {
        let dir = scratch("clean");
        begin(&dir, "qwen3.5-4b", 1_000);
        assert!(dir.join(WORKING).exists());
        end(&dir);
        assert!(!dir.join(WORKING).exists());
        assert_eq!(settle(&dir, 2_000), None);
        assert!(struck(&dir, 2_000).is_empty());
    }

    #[test]
    fn a_run_that_ended_mid_work_is_a_strike_and_two_take_the_model_out() {
        let dir = scratch("strikes");
        begin(&dir, "qwen3.5-4b", 1_000);
        // The computer was restarted: the next start finds the mark.
        assert_eq!(settle(&dir, 1_500).as_deref(), Some("qwen3.5-4b"));
        assert!(!dir.join(WORKING).exists(), "the mark is of the last run only");
        assert!(struck(&dir, 1_500).is_empty(), "once may be chance");
        // A clean start in between changes nothing.
        assert_eq!(settle(&dir, 1_600), None);
        begin(&dir, "qwen3.5-4b", 2_000);
        assert_eq!(settle(&dir, 2_500).as_deref(), Some("qwen3.5-4b"));
        assert_eq!(struck(&dir, 2_500), vec!["qwen3.5-4b".to_string()]);
        // Another model is not blamed.
        begin(&dir, "qwen3.5-2b", 3_000);
        end(&dir);
        assert_eq!(struck(&dir, 3_000), vec!["qwen3.5-4b".to_string()]);
    }

    #[test]
    fn strikes_are_forgotten_after_two_weeks_or_when_the_person_chooses_the_model_again() {
        let dir = scratch("forgiven");
        for at in [1_000, 2_000] {
            begin(&dir, "qwen3.5-4b", at);
            settle(&dir, at + 10);
        }
        assert_eq!(struck(&dir, 3_000).len(), 1);
        assert!(struck(&dir, 2_000 + WINDOW_SECS + DAY).is_empty());
        forgive(&dir, "qwen3.5-4b", 3_000);
        assert!(struck(&dir, 3_000).is_empty());
        assert!(!dir.join(STRIKES).exists());
    }

    #[test]
    fn a_strike_a_fortnight_apart_from_the_next_does_not_count_with_it() {
        let dir = scratch("apart");
        begin(&dir, "qwen3.5-4b", 1_000);
        settle(&dir, 1_010);
        let later = 1_000 + WINDOW_SECS + DAY;
        begin(&dir, "qwen3.5-4b", later);
        settle(&dir, later + 10);
        assert!(struck(&dir, later + 10).is_empty());
    }

    #[test]
    fn a_broken_or_foreign_file_is_read_as_nothing() {
        let dir = scratch("broken");
        std::fs::write(dir.join(WORKING), b"{not json").unwrap();
        assert_eq!(settle(&dir, 1_000), None);
        assert!(!dir.join(WORKING).exists());
        std::fs::write(
            dir.join(WORKING),
            br#"{"model":"../../etc/passwd","at":5}"#,
        )
        .unwrap();
        assert_eq!(settle(&dir, 1_000), None);
        std::fs::write(dir.join(STRIKES), vec![b'x'; 100_000]).unwrap();
        assert!(struck(&dir, 1_000).is_empty());
        std::fs::write(
            dir.join(STRIKES),
            br#"{"qwen3.5-4b":[10,20,99999999999],"bad id!":[1,2]}"#,
        )
        .unwrap();
        // A time in the future is not a strike; a name that is no id is dropped.
        assert_eq!(struck(&dir, 1_000), vec!["qwen3.5-4b".to_string()]);
        begin(&dir, "no spaces allowed", 1_000);
        assert!(!dir.join(WORKING).exists());
    }

    #[test]
    fn the_mark_lives_as_long_as_the_work() {
        // No folder set in a test: the guard does nothing and does not fail.
        let guard = AtWork::new("qwen3.5-4b");
        drop(guard);
    }
}
