//! What the interface has just stored (a setting, the recent files' names),
//! kept here as well until the page's own storage is on the disk.
//!
//! WebView2 and WKWebView write `localStorage` to the disk some seconds
//! after it changed. ZOOD ended from Task Manager, or by a crash, a second
//! after a setting was changed started with the old one again, and the file
//! just opened was missing from the recent files (L178 of
//! `docs/bugs/BUGS.md`, measured on Windows 2027-01-02). The page hands over
//! each thing it stores with a number that only grows
//! (`packages/ui/src/state/keptBeside.ts`); it is written here at once, and
//! given to every page as ZOOD starts, before any script of the page runs.
//! The page puts back only what its storage turns out not to have.
//!
//! It holds what the page's storage holds, on this device only, and nothing
//! older than a day before the last change: by then the storage has it.
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime, State};

const FILE_NAME: &str = "page-kept.json";
/// As `MAX_LENGTH` in `keptBeside.ts`, which counts in UTF-16: an Arabic letter is two bytes here.
const MAX_VALUE: usize = 3 * 64 * 1024;
const MAX_KEY: usize = 120;
/// Far more names than the interface stores things under.
const MAX_ENTRIES: usize = 200;
const KEPT_FOR_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    key: String,
    /// Milliseconds, or one more than the last: only ever larger.
    at: u64,
    /// `None`: stored, and not kept here (too long). An older one is not to be put back.
    value: Option<String>,
}

/// One write at a time: two windows may store at once.
#[derive(Default)]
pub struct KeptPageState(Mutex<()>);

fn sound(entry: &Entry) -> bool {
    (entry.key.starts_with("warraq.") || entry.key.starts_with("zood."))
        && entry.key.len() <= MAX_KEY
        && entry
            .value
            .as_ref()
            .is_none_or(|value| value.len() <= MAX_VALUE)
}

/// `fresh` over `kept`: the newest of each key, oldest first, and none that
/// is more than a day behind the newest.
fn joined(kept: Vec<Entry>, fresh: Vec<Entry>) -> Vec<Entry> {
    let mut all: Vec<Entry> = Vec::new();
    for entry in kept.into_iter().chain(fresh).filter(sound) {
        match all.iter_mut().find(|one| one.key == entry.key) {
            Some(one) if one.at <= entry.at => *one = entry,
            Some(_) => {}
            None => all.push(entry),
        }
    }
    all.sort_by_key(|entry| entry.at);
    let newest = all.last().map_or(0, |entry| entry.at);
    all.retain(|entry| newest - entry.at <= KEPT_FOR_MS);
    let over = all.len().saturating_sub(MAX_ENTRIES);
    all.drain(..over);
    all
}

fn file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(FILE_NAME))
        .map_err(|e| format!("E_IO: no data directory for this app: {e}"))
}

fn keep(file: &Path, fresh: Vec<Entry>) -> Result<(), String> {
    let kept: Vec<Entry> = crate::kept::load_json(file)?;
    crate::kept::write_json(file, &joined(kept, fresh))
}

/// The page has stored these. Off the main thread, which draws every window.
#[tauri::command(async)]
pub fn page_keep<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, KeptPageState>,
    entries: Vec<Entry>,
) -> Result<(), String> {
    let _one = state.0.lock().map_err(|_| "E_STATE: lock poisoned")?;
    keep(&file(&app)?, entries)
}

/// The line every page runs first. JSON is JavaScript as it stands.
fn script(entries: &[Entry]) -> String {
    let json = serde_json::to_string(entries).unwrap_or_else(|_| "[]".into());
    format!("window.__zoodKept = {json};")
}

/// Hands what was kept to every window made from here on. A file that cannot
/// be read leaves the pages with their own storage, as before there was one.
pub fn hand_over<R: Runtime>(app: &AppHandle<R>) -> TauriPlugin<R> {
    let kept: Vec<Entry> = file(app)
        .and_then(|file| crate::kept::load_json(&file))
        .unwrap_or_else(|e| {
            eprintln!("warraq: what the page stored could not be read: {e}");
            Vec::new()
        });
    tauri::plugin::Builder::new("zood-kept-page")
        .js_init_script(script(&joined(kept, Vec::new())))
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(key: &str, at: u64, value: &str) -> Entry {
        Entry {
            key: key.into(),
            at,
            value: Some(value.into()),
        }
    }

    #[test]
    fn the_newest_of_each_is_kept_in_the_order_they_were_stored() {
        let kept = vec![
            entry("warraq.settings", 5, "a"),
            entry("warraq.recent", 6, "[]"),
        ];
        let fresh = vec![
            entry("warraq.settings", 9, "b"),
            entry("warraq.recent", 4, "older"),
        ];
        assert_eq!(
            joined(kept, fresh),
            vec![
                entry("warraq.recent", 6, "[]"),
                entry("warraq.settings", 9, "b")
            ]
        );
    }

    #[test]
    fn what_is_a_day_old_too_long_or_not_ours_is_not_kept() {
        let day = KEPT_FOR_MS;
        let long = "x".repeat(MAX_VALUE + 1);
        let fresh = vec![
            entry("warraq.old", 1, "1"),
            entry("warraq.new", day + 2, "2"),
            entry("warraq.long", day + 2, &long),
            entry("other.app", day + 2, "3"),
        ];
        assert_eq!(
            joined(Vec::new(), fresh),
            vec![entry("warraq.new", day + 2, "2")]
        );
        let many = (0..300u64)
            .map(|n| entry(&format!("zood.{n}"), n + 1, "1"))
            .collect();
        let kept = joined(Vec::new(), many);
        assert_eq!(kept.len(), MAX_ENTRIES);
        assert_eq!(kept.last().map(|one| one.at), Some(300));
    }

    #[test]
    fn it_is_on_the_disk_when_the_write_answers_and_the_page_gets_it_as_it_was() {
        let dir = std::env::temp_dir().join(format!("zood-kept-page-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let at = dir.join(FILE_NAME);
        let words = "{\"name\":\"تقرير \\\"1\\\" </script>\u{2028}.pdf\"}";
        keep(&at, vec![entry("warraq.settings", 7, words)]).expect("written");
        keep(&at, vec![entry("warraq.recent", 8, "[]")]).expect("written again");
        let read: Vec<Entry> = crate::kept::load_json(&at).expect("read");
        assert_eq!(read.len(), 2);
        let line = script(&read);
        let json = line
            .strip_prefix("window.__zoodKept = ")
            .and_then(|rest| rest.strip_suffix(';'))
            .expect("one assignment");
        let back: Vec<Entry> = serde_json::from_str(json).expect("sound");
        assert_eq!(back[0].value.as_deref(), Some(words));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
