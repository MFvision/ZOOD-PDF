//! The person's own signatures and initials for Fill & sign — the ones they
//! drew, typed or photographed — kept so they are offered again the next
//! time, in every window, after a restart and after an update (the owner,
//! 2026-12-21: "it doesn't remember my signature"; they lived only in the
//! memory of the window that made them).
//!
//! A signature is the picture of a person's name: it is kept like their
//! Wallet (`profile.rs`), not as a plain file. But a photographed signature
//! is far larger than the credential store takes (2560 bytes a blob on
//! Windows), so the pictures are in one file in the app's own data
//! directory, sealed with XChaCha20-Poly1305, and only the 32-byte key is in
//! the system's credential store — the macOS keychain, Windows Credential
//! Manager (DPAPI), the Secret Service. Nothing here is sent anywhere, and
//! the file is of no use copied to another account or machine.
//!
//! The host does not read what is inside: the interface writes a JSON
//! object and validates it again, field by field, every time it reads it
//! back (`packages/ui/src/embed/savedSignatures.ts`).
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use tauri::{AppHandle, Manager, Runtime, State};

const SERVICE: &str = "app.warraq.desktop.signatures";
const KEY_ENTRY: &str = "key";
const FILE_NAME: &str = "saved-signatures.bin";
/// What the file starts with, so another format later is told apart.
const MAGIC: &[u8; 5] = b"ZSIG1";
const NONCE_LEN: usize = 24;
/// The most the kept signatures may be, as JSON: a few dozen photographs.
/// The interface refuses a larger set before it gets here.
pub const MAX_BYTES: usize = 48 * 1024 * 1024;

/// Where the key is kept: the system's credential store, or a cell in the tests.
pub trait KeySlot: Send + Sync {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, hex: &str) -> Result<(), String>;
}

pub struct Keychain;

fn keychain_err(e: keyring::Error) -> String {
    format!("E_KEYCHAIN: {e}")
}

impl KeySlot for Keychain {
    fn read(&self) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(SERVICE, KEY_ENTRY).map_err(keychain_err)?;
        match entry.get_password() {
            Ok(text) => Ok(Some(text)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keychain_err(e)),
        }
    }

    fn write(&self, hex: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, KEY_ENTRY)
            .and_then(|entry| entry.set_password(hex))
            .map_err(keychain_err)
    }
}

/// The key slot, and the lock that keeps two windows' writes from crossing.
pub struct SavedSignaturesState {
    pub slot: Box<dyn KeySlot>,
    pub lock: Mutex<()>,
}

impl Default for SavedSignaturesState {
    fn default() -> Self {
        Self {
            slot: Box::new(Keychain),
            lock: Mutex::new(()),
        }
    }
}

fn key_from(hex_text: &str) -> Option<[u8; 32]> {
    hex::decode(hex_text.trim()).ok()?.try_into().ok()
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("E_IO: no random numbers: {e}"))?;
    Ok(bytes)
}

/// `json` sealed under `key`: the magic, the nonce, then the ciphertext.
pub fn seal(key: &[u8; 32], nonce: &[u8; NONCE_LEN], json: &[u8]) -> Result<Vec<u8>, String> {
    let sealed = XChaCha20Poly1305::new(Key::from_slice(key))
        .encrypt(XNonce::from_slice(nonce), json)
        .map_err(|_| "E_IO: the signatures could not be sealed".to_string())?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + sealed.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(nonce);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// What `seal` sealed; `None` for anything else — another key, a file cut
/// short, a changed byte.
pub fn unseal(key: &[u8; 32], bytes: &[u8]) -> Option<Vec<u8>> {
    let rest = bytes.strip_prefix(MAGIC.as_slice())?;
    if rest.len() < NONCE_LEN {
        return None;
    }
    let (nonce, sealed) = rest.split_at(NONCE_LEN);
    XChaCha20Poly1305::new(Key::from_slice(key))
        .decrypt(XNonce::from_slice(nonce), sealed)
        .ok()
}

/// The signatures are on disk and cannot be read (the key is gone from the
/// credential store, the file is damaged). Not "none kept": the interface
/// says so, and `store` sets the file aside instead of writing over it.
pub const DAMAGED: &str = "E_SIGNATURES_DAMAGED";

/// Where the file from before the last save is kept: one earlier good copy.
pub fn previous_path(file: &Path) -> PathBuf {
    file.with_extension("bin.prev")
}

/// What is sealed in `file`: `Ok(None)` when there is no such file, the
/// JSON when it opens under `key`, `E_SIGNATURES_DAMAGED` when it is there
/// and does not, and the system's error when it cannot be read at all.
fn open_file(file: &Path, key: Option<&[u8; 32]>) -> Result<Option<String>, String> {
    match std::fs::metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("E_IO: {}: {e}", file.display())),
        Ok(meta) if meta.len() as usize > MAX_BYTES + 1024 => {
            return Err(format!("{DAMAGED}: the file is larger than any we wrote"))
        }
        Ok(_) => {}
    }
    let Some(bytes) = crate::kept::read(file)? else {
        return Ok(None);
    };
    key.and_then(|key| unseal(key, &bytes))
        .and_then(|json| String::from_utf8(json).ok())
        .map(Some)
        .ok_or_else(|| format!("{DAMAGED}: the kept signatures cannot be opened"))
}

/// The kept signatures, as the JSON the interface wrote; `None` only when
/// none were ever kept. When the file cannot be opened (or is gone while
/// the copy from before the last save is still there), that earlier copy
/// answers; when it cannot either, the error says the signatures are
/// damaged, so nothing reads them as "none" and writes over them.
pub fn load(file: &Path, slot: &dyn KeySlot) -> Result<Option<String>, String> {
    // Nothing kept: the credential store is not asked (a Mac would show its
    // keychain question to someone who never made a signature).
    if !file.exists() && !previous_path(file).exists() {
        return Ok(None);
    }
    let key = slot.read()?.as_deref().and_then(key_from);
    let damage = match open_file(file, key.as_ref()) {
        Ok(Some(json)) => return Ok(Some(json)),
        Ok(None) => None,
        Err(e) if e.starts_with(DAMAGED) => Some(e),
        Err(e) => return Err(e),
    };
    match (open_file(&previous_path(file), key.as_ref()), damage) {
        (Ok(Some(json)), _) => Ok(Some(json)),
        (_, Some(damage)) => Err(damage),
        (Ok(None), None) => Ok(None),
        // Only the copy from before is there and it does not open: nothing
        // is kept that can be read, and nothing current is at risk.
        (Err(e), None) if e.starts_with(DAMAGED) => Ok(None),
        (Err(e), None) => Err(e),
    }
}

/// Keeps `json`, sealed under the key in `slot` (made the first time). It is
/// written beside the old file and renamed over it, so a crash halfway
/// leaves the old signatures whole. The file it replaces is not destroyed:
/// one that opens becomes the copy from before (`previous_path`), and one
/// that does not open (damaged, or sealed under a key that is gone) is set
/// aside as `saved-signatures.bin.damaged`.
pub fn store(file: &Path, slot: &dyn KeySlot, json: &str) -> Result<(), String> {
    let key = match slot.read()?.as_deref().and_then(key_from) {
        Some(key) => key,
        None => {
            let key = random::<32>()?;
            slot.write(&hex::encode(key))?;
            key
        }
    };
    let sealed = seal(&key, &random::<NONCE_LEN>()?, json.as_bytes())?;
    let temp = file.with_extension("bin.writing");
    crate::kept::write(&temp, &sealed)?;
    let aside = match open_file(file, Some(&key)) {
        Ok(None) => None,
        Ok(Some(_)) => Some(previous_path(file)),
        Err(e) if e.starts_with(DAMAGED) => Some(crate::kept::damaged_path(file)),
        Err(e) => {
            let _ = std::fs::remove_file(&temp);
            return Err(e);
        }
    };
    let moved = match &aside {
        Some(aside) => std::fs::rename(file, aside),
        None => Ok(()),
    }
    .and_then(|()| std::fs::rename(&temp, file));
    moved.map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("E_IO: {}: {e}", file.display())
    })
}

/// What `saved_signatures_set` accepts: a JSON object, not too large.
pub fn checked(json: &str) -> Result<&str, String> {
    if json.len() > MAX_BYTES {
        return Err(format!(
            "E_ARGS: saved signatures are at most {MAX_BYTES} bytes"
        ));
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("E_ARGS: not JSON: {e}"))?;
    if !value.is_object() {
        return Err("E_ARGS: saved signatures are a JSON object".to_string());
    }
    Ok(json)
}

fn signatures_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("E_IO: no data directory for this app: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("E_IO: {}: {e}", dir.display()))?;
    Ok(dir.join(FILE_NAME))
}

// Off the main thread: it reads the credential store and a file, and on
// Windows the main thread draws every window (`stall.rs`).
#[tauri::command(async)]
pub fn saved_signatures_get<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, SavedSignaturesState>,
) -> Result<Option<String>, String> {
    let file = signatures_file(&app)?;
    let _guard = state.lock.lock().unwrap_or_else(|e| e.into_inner());
    load(&file, state.slot.as_ref())
}

#[tauri::command(async)]
pub fn saved_signatures_set<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, SavedSignaturesState>,
    json: String,
) -> Result<(), String> {
    let json = checked(&json)?;
    let file = signatures_file(&app)?;
    let _guard = state.lock.lock().unwrap_or_else(|e| e.into_inner());
    store(&file, state.slot.as_ref(), json)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The credential store, in memory; it can be told to refuse.
    #[derive(Default)]
    struct Cell {
        kept: Mutex<Option<String>>,
        refuse: bool,
    }

    impl KeySlot for Cell {
        fn read(&self) -> Result<Option<String>, String> {
            if self.refuse {
                return Err("E_KEYCHAIN: locked".into());
            }
            Ok(self.kept.lock().unwrap().clone())
        }
        fn write(&self, hex: &str) -> Result<(), String> {
            if self.refuse {
                return Err("E_KEYCHAIN: locked".into());
            }
            *self.kept.lock().unwrap() = Some(hex.to_string());
            Ok(())
        }
    }

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zood-saved-signatures-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(FILE_NAME)
    }

    #[test]
    fn signatures_come_back_after_a_restart_and_are_not_readable_in_the_file() {
        let file = temp_file("round");
        let slot = Cell::default();
        assert_eq!(load(&file, &slot).unwrap(), None);
        let json = r#"{"version":1,"entries":[{"id":"a","label":"محمد التجريبي"}]}"#;
        store(&file, &slot, json).unwrap();
        // A new start reads the same file with the same key.
        assert_eq!(load(&file, &slot).unwrap().as_deref(), Some(json));
        let on_disk = std::fs::read(&file).unwrap();
        assert!(on_disk.starts_with(MAGIC));
        let needle = "محمد".as_bytes();
        assert!(!on_disk.windows(needle.len()).any(|w| w == needle));
        assert!(!on_disk.windows(7).any(|w| w == b"entries"));
        // The key is kept once and used again: a second save reads back too.
        let key = slot.kept.lock().unwrap().clone();
        store(&file, &slot, r#"{"version":1,"entries":[]}"#).unwrap();
        assert_eq!(*slot.kept.lock().unwrap(), key);
        assert_eq!(
            load(&file, &slot).unwrap().as_deref(),
            Some(r#"{"version":1,"entries":[]}"#)
        );
    }

    #[test]
    fn a_damaged_file_or_a_lost_key_is_damaged_not_none_and_is_never_written_over() {
        // Read as "none", the next signature drawn was written over the file.
        let file = temp_file("damaged");
        let slot = Cell::default();
        store(&file, &slot, r#"{"version":1}"#).unwrap();
        let good = std::fs::read(&file).unwrap();
        let mut bytes = good.clone();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        std::fs::write(&file, &bytes).unwrap();
        assert!(load(&file, &slot).unwrap_err().starts_with(DAMAGED));
        std::fs::write(&file, b"ZSIG1short").unwrap();
        assert!(load(&file, &slot).unwrap_err().starts_with(DAMAGED));
        std::fs::write(&file, b"").unwrap();
        assert!(load(&file, &slot).unwrap_err().starts_with(DAMAGED));
        // The key gone (a new account, the credential store cleared).
        std::fs::write(&file, &good).unwrap();
        assert!(load(&file, &Cell::default())
            .unwrap_err()
            .starts_with(DAMAGED));
        // A key that is not a key.
        let odd = Cell::default();
        *odd.kept.lock().unwrap() = Some("not hex".into());
        assert!(load(&file, &odd).unwrap_err().starts_with(DAMAGED));
        // Saving works again, with a new key, and what was there is set
        // aside whole: the old key coming back can still open it.
        store(&file, &odd, r#"{"version":2}"#).unwrap();
        assert_eq!(
            load(&file, &odd).unwrap().as_deref(),
            Some(r#"{"version":2}"#)
        );
        let aside = crate::kept::damaged_path(&file);
        assert_eq!(std::fs::read(&aside).unwrap(), good);
        assert_eq!(
            load(&aside, &slot).unwrap().as_deref(),
            Some(r#"{"version":1}"#)
        );
    }

    #[test]
    fn the_copy_from_before_the_last_save_answers_when_the_file_is_damaged_or_gone() {
        let file = temp_file("previous");
        let slot = Cell::default();
        store(&file, &slot, r#"{"version":1}"#).unwrap();
        store(&file, &slot, r#"{"version":2}"#).unwrap();
        assert_eq!(
            load(&file, &slot).unwrap().as_deref(),
            Some(r#"{"version":2}"#)
        );
        std::fs::write(&file, b"ZSIG1 cut short").unwrap();
        assert_eq!(
            load(&file, &slot).unwrap().as_deref(),
            Some(r#"{"version":1}"#)
        );
        // A crash between the two renames of a save: no file, only the copy.
        std::fs::remove_file(&file).unwrap();
        assert_eq!(
            load(&file, &slot).unwrap().as_deref(),
            Some(r#"{"version":1}"#)
        );
        // No half-written file is left by a save.
        store(&file, &slot, r#"{"version":3}"#).unwrap();
        assert!(!file.with_extension("bin.writing").exists());
    }

    #[test]
    fn a_credential_store_that_refuses_is_an_error_the_interface_can_fall_back_on() {
        let file = temp_file("refused");
        let slot = Cell {
            refuse: true,
            ..Cell::default()
        };
        assert!(store(&file, &slot, "{}")
            .unwrap_err()
            .starts_with("E_KEYCHAIN"));
        assert!(!file.exists());
        // Nothing kept: nothing to read, and no error for it.
        assert_eq!(load(&file, &slot).unwrap(), None);
    }

    #[test]
    fn only_a_json_object_of_a_bounded_size_is_kept() {
        assert!(checked(r#"{"version":1,"entries":[]}"#).is_ok());
        assert!(checked("[1]").unwrap_err().starts_with("E_ARGS"));
        assert!(checked("not json").unwrap_err().starts_with("E_ARGS"));
        let big = format!(r#"{{"a":"{}"}}"#, "x".repeat(MAX_BYTES));
        assert!(checked(&big).unwrap_err().contains("at most"));
    }
}
