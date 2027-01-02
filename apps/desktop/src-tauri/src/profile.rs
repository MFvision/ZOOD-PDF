//! The person's Wallet — their details for filling forms (name, ID number,
//! phone, addresses, bank accounts) and the Memory the AI may read — kept in
//! the system's credential store: the macOS keychain,
//! Windows Credential Manager (DPAPI), the Secret Service on Linux. The same
//! `keyring` crate and the same idea as a cloud drive's token (`cloud.rs`):
//! encrypted at rest by the system, under the app's own identifier, never
//! in a file of the app's own. The webview holds the details only while it
//! shows them; nothing here is sent anywhere.
use std::sync::Mutex;

use tauri::{Emitter, Manager, State, WebviewWindow};

const SERVICE: &str = "app.warraq.desktop.profile";
const ENTRY: &str = "profile";
/// The most a Wallet may be. Windows Credential Manager keeps a blob of 2560
/// bytes at most, counted in UTF-16 (two bytes a unit, and an emoji is two
/// units), so a larger one is kept in parts of at most `PART_UNITS` units
/// under `profile.1`, `profile.2`… (or `profile.b.1`… for the other set,
/// below), with `{"warraqParts":N}` under `profile` saying how many.
const MAX_BYTES: usize = 64_000;
const PART_UNITS: usize = 1200;
const MAX_PARTS: usize = 80;

fn keychain_err(e: keyring::Error) -> String {
    format!("E_KEYCHAIN: {e}")
}

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(keychain_err)
}

/// Which names a Wallet in parts is under. A new Wallet is written under
/// the set the old one is not, and `profile` is changed to point at it only
/// once every part is in: a write that fails halfway (the credential store
/// refuses a part, the app is closed) leaves the old Wallet whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Set {
    /// `profile.1`, `profile.2`… — the names earlier versions used.
    A,
    /// `profile.b.1`, `profile.b.2`…
    B,
}

impl Set {
    fn other(self) -> Set {
        match self {
            Set::A => Set::B,
            Set::B => Set::A,
        }
    }

    fn part_name(self, index: usize) -> String {
        match self {
            Set::A => format!("{ENTRY}.{index}"),
            Set::B => format!("{ENTRY}.b.{index}"),
        }
    }

    fn head(self, parts: usize) -> String {
        match self {
            Set::A => serde_json::json!({ "warraqParts": parts }).to_string(),
            Set::B => serde_json::json!({ "warraqParts": parts, "warraqSet": "b" }).to_string(),
        }
    }
}

/// How many parts `profile` says the Wallet is in, and under which names,
/// when it is in parts.
fn parts_of(head: &str) -> Option<(usize, Set)> {
    let value: serde_json::Value = serde_json::from_str(head).ok()?;
    let object = value.as_object()?;
    let set = match object.get("warraqSet") {
        None => Set::A,
        Some(set) if set.as_str() == Some("b") => Set::B,
        Some(_) => return None,
    };
    let known = 1 + usize::from(set == Set::B);
    if object.len() != known {
        return None;
    }
    let parts = object.get("warraqParts")?.as_u64()? as usize;
    (1..=MAX_PARTS).contains(&parts).then_some((parts, set))
}

/// `json` cut into parts of at most `PART_UNITS` UTF-16 units each, never
/// inside a character.
pub fn split(json: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut part = String::new();
    let mut units = 0;
    for c in json.chars() {
        if units + c.len_utf16() > PART_UNITS {
            parts.push(std::mem::take(&mut part));
            units = 0;
        }
        part.push(c);
        units += c.len_utf16();
    }
    if !part.is_empty() || parts.is_empty() {
        parts.push(part);
    }
    parts
}

/// The store, so the commands can be tested against memory.
pub trait ProfileStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, json: &str) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

/// Named secrets, one string each: the system's credential store, or a map
/// in the tests.
pub trait Slots: Send + Sync {
    fn read(&self, name: &str) -> Result<Option<String>, String>;
    fn write(&self, name: &str, text: &str) -> Result<(), String>;
    fn remove(&self, name: &str) -> Result<(), String>;
}

pub struct Keychain;

impl Slots for Keychain {
    fn read(&self, name: &str) -> Result<Option<String>, String> {
        match entry(name)?.get_password() {
            Ok(text) => Ok(Some(text)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keychain_err(e)),
        }
    }

    fn write(&self, name: &str, text: &str) -> Result<(), String> {
        entry(name)?.set_password(text).map_err(keychain_err)
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        match entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keychain_err(e)),
        }
    }
}

/// Takes out parts `from..=to` of `set`, as far as it can: a part left
/// behind is never read (nothing points at it) and is written over by a
/// later Wallet.
fn remove_parts(slots: &dyn Slots, set: Set, from: usize, to: usize) {
    for index in from..=to {
        let _ = slots.remove(&set.part_name(index));
    }
}

/// Where the Wallet before the last save is pointed at (or kept, when it is
/// small): one earlier good copy, to fall back on when the current one
/// cannot be put together (the sweep of 2026-12-21, D2).
const PREVIOUS: &str = "profile.prev";

/// The Wallet is there and cannot be put together: a part is missing, or
/// what is kept is not a JSON object. Not "no Wallet": the interface must
/// say so and must not save an empty one over it.
const DAMAGED: &str = "E_PROFILE_DAMAGED";

fn is_damaged(error: &str) -> bool {
    error.starts_with(DAMAGED)
}

/// The whole Wallet that `head` (what is kept under `profile` or
/// `profile.prev`) is or points at. An error when the credential store
/// refuses, and `E_PROFILE_DAMAGED` when it answers and the Wallet is not
/// whole.
fn whole(slots: &dyn Slots, head: &str) -> Result<String, String> {
    let json = match parts_of(head) {
        None => head.to_string(),
        Some((parts, set)) => {
            let mut json = String::new();
            for index in 1..=parts {
                let Some(part) = slots.read(&set.part_name(index))? else {
                    return Err(format!("{DAMAGED}: part {index} of {parts} is missing"));
                };
                json.push_str(&part);
            }
            json
        }
    };
    match serde_json::from_str::<serde_json::Value>(&json) {
        Ok(value) if value.is_object() => Ok(json),
        _ => Err(format!("{DAMAGED}: what is kept is not a Wallet")),
    }
}

/// The copy from before the last save, when there is one and it is whole.
fn previous(slots: &dyn Slots) -> Result<Option<String>, String> {
    let Some(head) = slots.read(PREVIOUS)? else {
        return Ok(None);
    };
    match whole(slots, &head) {
        Ok(json) => Ok(Some(json)),
        Err(e) if is_damaged(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The Wallet in `slots`, whole; `None` only when none was ever kept (or it
/// was deleted). When the credential store refuses, that error. When the
/// Wallet is damaged, the copy from before the last save; when that is
/// gone too, `E_PROFILE_DAMAGED` — never "none", which the interface would
/// show as empty details and then save over what is there.
pub fn read_wallet(slots: &dyn Slots) -> Result<Option<String>, String> {
    let damage = match slots.read(ENTRY)? {
        // `profile` gone while a copy from before is still there: a save
        // was cut off, or something else removed the entry.
        None => return previous(slots),
        Some(head) => match whole(slots, &head) {
            Ok(json) => return Ok(Some(json)),
            Err(e) if is_damaged(&e) => e,
            Err(e) => return Err(e),
        },
    };
    match previous(slots)? {
        Some(json) => Ok(Some(json)),
        None => Err(damage),
    }
}

/// Writes a new Wallet into `slots`, so that at every moment — the
/// credential store refusing a part, the app closed halfway — a whole
/// Wallet can be read back:
///
/// 1. The Wallet kept now, if it is whole, becomes the copy from before
///    (`profile.prev` points at it; its parts are not touched).
/// 2. The new one is written where neither the current nor that copy is:
///    in parts under the other set of names, or small enough, as `profile`
///    itself.
/// 3. `profile` is changed to point at it only once every part is in, and
///    is read back; if it does not read back as written, the old one is
///    pointed at again.
///
/// Nothing is written when the credential store cannot be read.
pub fn write_wallet(slots: &dyn Slots, json: &str) -> Result<(), String> {
    let old_head = slots.read(ENTRY)?;
    let old_previous = slots.read(PREVIOUS)?;
    let old_is_whole = match &old_head {
        None => false,
        Some(head) => match whole(slots, head) {
            Ok(_) => true,
            Err(e) if is_damaged(&e) => false,
            Err(e) => return Err(e),
        },
    };
    // Step 1. A damaged Wallet never replaces the good copy from before.
    let backup_head = if old_is_whole {
        if old_previous != old_head {
            slots.write(PREVIOUS, old_head.as_deref().unwrap_or_default())?;
        }
        old_head.clone()
    } else {
        old_previous.clone()
    };
    let backup_set = backup_head
        .as_deref()
        .and_then(parts_of)
        .map(|(_, set)| set);
    // Step 2.
    let parts = split(json);
    let set = backup_set.map_or(Set::A, Set::other);
    let new_head = if parts.len() <= 1 {
        json.to_string()
    } else {
        for (index, part) in parts.iter().enumerate() {
            if let Err(e) = slots.write(&set.part_name(index + 1), part) {
                remove_parts(slots, set, 1, index);
                return Err(e);
            }
        }
        set.head(parts.len())
    };
    // Step 3.
    let switched = slots.write(ENTRY, &new_head).and_then(|()| {
        // Read back from the store itself, not from what was handed to it.
        let kept = slots.read(ENTRY)?.unwrap_or_default();
        match whole(slots, &kept) {
            Ok(kept) if kept == json => Ok(()),
            Ok(_) => Err(format!(
                "{DAMAGED}: the Wallet did not read back as written"
            )),
            Err(e) => Err(e),
        }
    });
    if let Err(e) = switched {
        // Back to the old one, which step 2 did not touch when it was whole.
        if let (true, Some(head)) = (old_is_whole, &old_head) {
            let _ = slots.write(ENTRY, head);
        }
        if parts.len() > 1 {
            remove_parts(slots, set, 1, parts.len());
        }
        return Err(e);
    }
    // What nothing points at any more goes (it is the person's details):
    // parts the old `profile` or the old copy pointed at, in a set the copy
    // kept now is not in, beyond the parts of the Wallet just written.
    for tidy in [Set::A, Set::B] {
        if backup_set == Some(tidy) {
            continue;
        }
        let used = if tidy == set && parts.len() > 1 {
            parts.len()
        } else {
            0
        };
        let stale = [&old_head, &old_previous]
            .into_iter()
            .filter_map(|head| head.as_deref().and_then(parts_of))
            .filter(|(_, in_set)| *in_set == tidy)
            .map(|(count, _)| count)
            .max()
            .unwrap_or(0);
        if stale > used {
            remove_parts(slots, tidy, used + 1, stale);
        }
    }
    Ok(())
}

/// Deletes the Wallet, the copy from before, and their parts: the person
/// asked for everything to go. Works on a Wallet that cannot be read, too.
pub fn delete_wallet(slots: &dyn Slots) -> Result<(), String> {
    for name in [ENTRY, PREVIOUS] {
        match slots
            .read(name)
            .map(|head| head.as_deref().and_then(parts_of))
        {
            Ok(Some((parts, set))) => {
                for index in 1..=parts {
                    slots.remove(&set.part_name(index))?;
                }
            }
            Ok(None) => {}
            // What it points at is not known: every name a part can have.
            Err(_) => {
                remove_parts(slots, Set::A, 1, MAX_PARTS);
                remove_parts(slots, Set::B, 1, MAX_PARTS);
            }
        }
    }
    slots.remove(PREVIOUS)?;
    slots.remove(ENTRY)
}

impl ProfileStore for Keychain {
    fn get(&self) -> Result<Option<String>, String> {
        read_wallet(self)
    }

    fn set(&self, json: &str) -> Result<(), String> {
        write_wallet(self, json)
    }

    fn delete(&self) -> Result<(), String> {
        delete_wallet(self)
    }
}

pub struct ProfileState(pub Box<dyn ProfileStore>);

impl Default for ProfileState {
    fn default() -> Self {
        Self(Box::new(Keychain))
    }
}

/// What `profile_set` accepts: a JSON object, not too large. The interface
/// reads it back as data, field by field.
pub fn checked(json: &str) -> Result<&str, String> {
    if json.len() > MAX_BYTES || split(json).len() > MAX_PARTS {
        return Err(format!("E_ARGS: a profile is at most {MAX_BYTES} bytes"));
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("E_ARGS: not JSON: {e}"))?;
    if !value.is_object() {
        return Err("E_ARGS: a profile is a JSON object".to_string());
    }
    Ok(json)
}

// Off the main thread on Windows, where it draws every window (`stall.rs`).
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn profile_get(state: State<'_, ProfileState>) -> Result<Option<String>, String> {
    state.0.get()
}

// Off the main thread on Windows, where it draws every window (`stall.rs`).
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn profile_set(
    window: WebviewWindow,
    state: State<'_, ProfileState>,
    json: String,
) -> Result<(), String> {
    {
        let _one = ONE_WRITE.lock();
        state.0.set(checked(&json)?)?;
    }
    tell_windows(&window);
    Ok(())
}

// Off the main thread on Windows, where it draws every window (`stall.rs`).
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn profile_delete(window: WebviewWindow, state: State<'_, ProfileState>) -> Result<(), String> {
    {
        let _one = ONE_WRITE.lock();
        state.0.delete()?;
    }
    tell_windows(&window);
    Ok(())
}

/// A Wallet is written in several steps: two windows that save at once take
/// turns, or the parts of one would be pointed at by the other.
static ONE_WRITE: Mutex<()> = Mutex::new(());

/// Says to every window that what is kept has changed, with the label of the
/// one that changed it. Each holds the Wallet as it read it, and one that was
/// not told (Ask ZOOD's) went on with the old one and wrote it back.
const KEPT_EVENT: &str = "warraq://details-kept";

fn tell_windows(window: &WebviewWindow) {
    let _ = window.app_handle().emit(KEPT_EVENT, window.label());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Windows Credential Manager, in memory: it refuses a secret over 2560
    /// bytes of UTF-16, and, when told to, every write after the first few.
    #[derive(Default)]
    struct CredentialManager {
        kept: Mutex<HashMap<String, String>>,
        writes_left: Mutex<Option<usize>>,
        writes: AtomicUsize,
        /// Refuses every read and write, as a locked keychain does.
        locked: Mutex<bool>,
        /// Takes the next write to `profile` and keeps something else.
        garble: Mutex<bool>,
    }

    impl CredentialManager {
        fn fail_after(&self, writes: usize) {
            *self.writes_left.lock().unwrap() = Some(writes);
        }
    }

    impl Slots for CredentialManager {
        fn read(&self, name: &str) -> Result<Option<String>, String> {
            if *self.locked.lock().unwrap() {
                return Err("E_KEYCHAIN: locked".into());
            }
            Ok(self.kept.lock().unwrap().get(name).cloned())
        }
        fn write(&self, name: &str, text: &str) -> Result<(), String> {
            if *self.locked.lock().unwrap() {
                return Err("E_KEYCHAIN: locked".into());
            }
            // Once: the next write to `profile` after it is set.
            let garbled = name == ENTRY && std::mem::take(&mut *self.garble.lock().unwrap());
            let text = if garbled { "{}" } else { text };
            if text.encode_utf16().count() * 2 > 2560 {
                return Err("E_KEYCHAIN: too long".into());
            }
            if let Some(left) = self.writes_left.lock().unwrap().as_mut() {
                if *left == 0 {
                    return Err("E_KEYCHAIN: refused".into());
                }
                *left -= 1;
            }
            self.writes.fetch_add(1, Ordering::Relaxed);
            self.kept
                .lock()
                .unwrap()
                .insert(name.to_string(), text.to_string());
            Ok(())
        }
        fn remove(&self, name: &str) -> Result<(), String> {
            self.kept.lock().unwrap().remove(name);
            Ok(())
        }
    }

    #[test]
    fn a_profile_is_a_small_json_object() {
        assert!(checked(r#"{"nameAr":"محمد"}"#).is_ok());
        assert!(checked("[1]").unwrap_err().starts_with("E_ARGS"));
        assert!(checked("not json").unwrap_err().starts_with("E_ARGS"));
        let big = format!(r#"{{"a":"{}"}}"#, "x".repeat(MAX_BYTES));
        assert!(checked(&big).unwrap_err().contains("at most"));
        // A Wallet of many details is not refused: it is kept in parts.
        let wallet = format!(r#"{{"v":2,"a":"{}"}}"#, "محمد ".repeat(3000));
        assert!(checked(&wallet).is_ok());
        // Nor one of emoji at the largest size.
        let emoji = format!(r#"{{"a":"{}"}}"#, "😀".repeat((MAX_BYTES - 10) / 4));
        assert!(checked(&emoji).is_ok());
    }

    #[test]
    fn a_large_wallet_is_cut_into_parts_that_join_back() {
        let json = format!(r#"{{"v":2,"name":"{}"}}"#, "عبدالله ".repeat(400));
        let parts = split(&json);
        assert!(parts.len() > 1);
        // Under Credential Manager's 2560 bytes of UTF-16.
        assert!(parts
            .iter()
            .all(|part| part.encode_utf16().count() * 2 <= 2560));
        assert_eq!(parts.concat(), json);
    }

    #[test]
    fn a_wallet_of_emoji_fits_windows() {
        // An emoji is two UTF-16 units: a thousand of them were 4000 bytes,
        // which Credential Manager refused, and the Wallet was not saved.
        let json = format!(r#"{{"note":"{}"}}"#, "😀🇸🇦".repeat(2000));
        assert!(checked(&json).is_ok());
        let parts = split(&json);
        assert!(parts
            .iter()
            .all(|part| part.encode_utf16().count() * 2 <= 2560));
        assert_eq!(parts.concat(), json);
        let store = CredentialManager::default();
        write_wallet(&store, &json).unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(json.as_str()));
        // Small, but too many emoji for one secret: in parts too.
        let small = format!(r#"{{"n":"{}"}}"#, "😀".repeat(700));
        write_wallet(&store, &small).unwrap();
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(small.as_str())
        );
    }

    #[test]
    fn a_save_that_fails_halfway_keeps_the_old_wallet() {
        let store = CredentialManager::default();
        let old = format!(r#"{{"name":"{}"}}"#, "محمد ".repeat(900));
        write_wallet(&store, &old).unwrap();
        // The new one is refused after two of its parts.
        let new = format!(r#"{{"name":"{}"}}"#, "عبدالله ".repeat(1200));
        store.fail_after(2);
        assert!(write_wallet(&store, &new).is_err());
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(old.as_str()));
        // Refused at the very last step, the note that points at the parts.
        let parts = split(&new).len();
        store.fail_after(parts);
        assert!(write_wallet(&store, &new).is_err());
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(old.as_str()));
        // Then saved, and saved again over itself, and a small one after.
        *store.writes_left.lock().unwrap() = None;
        write_wallet(&store, &new).unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(new.as_str()));
        write_wallet(&store, &new).unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(new.as_str()));
        write_wallet(&store, r#"{"a":1}"#).unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(r#"{"a":1}"#));
        // Nothing is left behind but the copy from before (`new`, in parts).
        let left = store.kept.lock().unwrap().len();
        assert_eq!(left, 2 + parts);
        delete_wallet(&store).unwrap();
        assert!(store.kept.lock().unwrap().is_empty());
        assert!(store.writes.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn a_wallet_with_a_part_missing_is_damaged_not_empty() {
        // Read as "none", the interface showed empty details and the next
        // thing typed was saved over three months of them (D2).
        let store = CredentialManager::default();
        let wallet = format!(r#"{{"name":"{}"}}"#, "محمد ".repeat(900));
        write_wallet(&store, &wallet).unwrap();
        store.remove("profile.2").unwrap();
        assert!(read_wallet(&store).unwrap_err().starts_with(DAMAGED));
        // And one that is not a Wallet at all.
        let store = CredentialManager::default();
        store.write(ENTRY, "half a wall").unwrap();
        assert!(read_wallet(&store).unwrap_err().starts_with(DAMAGED));
        // None was ever kept: that, and only that, is "none".
        assert_eq!(read_wallet(&CredentialManager::default()).unwrap(), None);
    }

    #[test]
    fn a_store_that_refuses_is_an_error_and_nothing_is_written() {
        let store = CredentialManager::default();
        let wallet = format!(r#"{{"name":"{}"}}"#, "محمد ".repeat(900));
        write_wallet(&store, &wallet).unwrap();
        let before = store.kept.lock().unwrap().clone();
        *store.locked.lock().unwrap() = true;
        assert!(read_wallet(&store).unwrap_err().starts_with("E_KEYCHAIN"));
        assert!(write_wallet(&store, r#"{"name":""}"#).is_err());
        *store.locked.lock().unwrap() = false;
        assert_eq!(*store.kept.lock().unwrap(), before);
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(wallet.as_str())
        );
    }

    #[test]
    fn the_copy_from_before_answers_when_the_wallet_is_damaged() {
        let store = CredentialManager::default();
        let first = format!(r#"{{"name":"{}"}}"#, "محمد ".repeat(900));
        let second = format!(r#"{{"name":"{}"}}"#, "عبدالله ".repeat(1200));
        write_wallet(&store, &first).unwrap();
        write_wallet(&store, &second).unwrap();
        // Both are whole: the newer one answers.
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(second.as_str())
        );
        // A part of the newer one goes missing: the one before answers.
        let (_, set) = parts_of(&store.read(ENTRY).unwrap().unwrap()).unwrap();
        store.remove(&set.part_name(1)).unwrap();
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(first.as_str())
        );
        // A save now keeps that good copy as the one before, not the damaged one.
        let third = r#"{"name":"سارة"}"#;
        write_wallet(&store, third).unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(third));
        store.write(ENTRY, "not a wallet").unwrap();
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(first.as_str())
        );
        // `profile` itself gone: the copy from before still answers.
        store.remove(ENTRY).unwrap();
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(first.as_str())
        );
        // Small Wallets, one after another, keep the one before as well.
        let store = CredentialManager::default();
        write_wallet(&store, r#"{"a":1}"#).unwrap();
        write_wallet(&store, r#"{"a":2}"#).unwrap();
        store.write(ENTRY, "[").unwrap();
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(r#"{"a":1}"#));
        // Deleting takes everything, the copy included.
        delete_wallet(&store).unwrap();
        assert!(store.kept.lock().unwrap().is_empty());
        assert_eq!(read_wallet(&store).unwrap(), None);
    }

    #[test]
    fn a_wallet_that_does_not_read_back_is_not_kept() {
        // The store takes the write and gives back something else.
        let store = CredentialManager::default();
        write_wallet(&store, r#"{"a":1}"#).unwrap();
        *store.garble.lock().unwrap() = true;
        assert!(write_wallet(&store, r#"{"a":2}"#).is_err());
        // `profile` points at the old Wallet again.
        assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(r#"{"a":1}"#));
    }

    #[test]
    fn many_saves_of_every_size_always_read_back_and_leave_no_litter() {
        let store = CredentialManager::default();
        let sizes = [5usize, 900, 3, 1500, 1400, 2, 2, 700, 2000, 1];
        let mut before: Option<String> = None;
        for (round, size) in sizes.iter().enumerate() {
            let json = format!(r#"{{"round":{round},"name":"{}"}}"#, "م".repeat(*size));
            write_wallet(&store, &json).unwrap();
            assert_eq!(read_wallet(&store).unwrap().as_deref(), Some(json.as_str()));
            assert_eq!(previous(&store).unwrap(), before);
            // Only the two heads and the parts they point at.
            let pointed: usize = [ENTRY, PREVIOUS]
                .iter()
                .filter_map(|name| store.read(name).unwrap())
                .map(|head| 1 + parts_of(&head).map_or(0, |(count, _)| count))
                .sum();
            // The two heads point at the same parts when they are equal.
            assert!(store.kept.lock().unwrap().len() <= pointed, "round {round}");
            before = Some(json);
        }
    }

    #[test]
    fn a_wallet_an_earlier_version_kept_in_parts_still_reads() {
        let store = CredentialManager::default();
        store.write("profile.1", r#"{"a":"#).unwrap();
        store.write("profile.2", r#""b"}"#).unwrap();
        store.write("profile", r#"{"warraqParts":2}"#).unwrap();
        assert_eq!(
            read_wallet(&store).unwrap().as_deref(),
            Some(r#"{"a":"b"}"#)
        );
    }

    #[test]
    fn only_a_parts_note_is_read_as_one() {
        assert_eq!(parts_of(r#"{"warraqParts":3}"#), Some((3, Set::A)));
        assert_eq!(
            parts_of(r#"{"warraqParts":3,"warraqSet":"b"}"#),
            Some((3, Set::B))
        );
        assert_eq!(parts_of(r#"{"warraqParts":3,"warraqSet":"c"}"#), None);
        assert_eq!(parts_of(r#"{"warraqParts":0}"#), None);
        assert_eq!(parts_of(r#"{"warraqParts":100000}"#), None);
        assert_eq!(parts_of(r#"{"warraqParts":2,"v":2}"#), None);
        assert_eq!(parts_of(r#"{"nameAr":"محمد"}"#), None);
    }
}
