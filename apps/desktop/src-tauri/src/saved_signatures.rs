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

/// The kept signatures, as the JSON the interface wrote; `None` when there
/// are none, or when they cannot be read any more (the key is gone from the
/// credential store, the file is damaged): the person draws one again, and
/// the app opens as it would the first time.
pub fn load(file: &Path, slot: &dyn KeySlot) -> Result<Option<String>, String> {
    let bytes = match std::fs::metadata(file) {
        Ok(meta) if meta.len() as usize > MAX_BYTES + 1024 => return Ok(None),
        Ok(_) => std::fs::read(file).map_err(|e| format!("E_IO: {}: {e}", file.display()))?,
        Err(_) => return Ok(None),
    };
    let Some(key) = slot.read()?.as_deref().and_then(key_from) else {
        return Ok(None);
    };
    Ok(unseal(&key, &bytes).and_then(|json| String::from_utf8(json).ok()))
}

/// Keeps `json`, sealed under the key in `slot` (made the first time). It is
/// written beside the old file and renamed over it, so a crash halfway
/// leaves the old signatures whole.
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
    std::fs::write(&temp, sealed).map_err(|e| format!("E_IO: {}: {e}", temp.display()))?;
    std::fs::rename(&temp, file).map_err(|e| {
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
    fn a_damaged_file_or_a_lost_key_reads_as_none_never_an_error() {
        let file = temp_file("damaged");
        let slot = Cell::default();
        store(&file, &slot, r#"{"version":1}"#).unwrap();
        let mut bytes = std::fs::read(&file).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        std::fs::write(&file, &bytes).unwrap();
        assert_eq!(load(&file, &slot).unwrap(), None);
        std::fs::write(&file, b"ZSIG1short").unwrap();
        assert_eq!(load(&file, &slot).unwrap(), None);
        std::fs::write(&file, b"").unwrap();
        assert_eq!(load(&file, &slot).unwrap(), None);
        // The key gone (a new account, the credential store cleared).
        store(&file, &slot, r#"{"version":1}"#).unwrap();
        assert_eq!(load(&file, &Cell::default()).unwrap(), None);
        // A key that is not a key.
        let odd = Cell::default();
        *odd.kept.lock().unwrap() = Some("not hex".into());
        assert_eq!(load(&file, &odd).unwrap(), None);
        // And saving over it works again, with a new key.
        store(&file, &odd, r#"{"version":2}"#).unwrap();
        assert_eq!(
            load(&file, &odd).unwrap().as_deref(),
            Some(r#"{"version":2}"#)
        );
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
