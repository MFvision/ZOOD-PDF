//! Small files of the app's own that must not be lost: the paired phones,
//! the shelf, the recent paths, a setting. One way to read them and one way
//! to write them, so that every caller keeps the same two promises (the
//! sweep of 2026-12-21, "silent failures"):
//!
//! - **Unreadable is not empty.** A file that is not there is "nothing kept
//!   yet". A file that is there and could not be read (held by another
//!   program, a disk error) is an error: the caller must not write an empty
//!   list over it. A file that was read and is not what we wrote (cut short,
//!   edited by hand) is set aside as `<name>.damaged` before anything is
//!   written in its place, so nothing that was there is destroyed.
//! - **A write that fails is said.** `write` makes the folder, writes beside
//!   the old file, flushes, and renames over it (a crash halfway leaves the
//!   old file whole), and returns the error for the command to hand to the
//!   interface. No caller answers "done" for a setting that is only in
//!   memory.
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;

/// The file's bytes; `None` only when there is no such file.
pub fn read(file: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(file) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("E_IO: {}: {e}", file.display())),
    }
}

fn beside(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    file.with_file_name(name)
}

/// Where a file that could not be understood is kept (one, the latest).
pub fn damaged_path(file: &Path) -> PathBuf {
    beside(file, ".damaged")
}

/// Keeps a copy of a file that is not what we wrote, before it is replaced.
/// Refuses (and so stops the write that would follow) when the copy cannot
/// be made.
pub fn set_aside(file: &Path) -> Result<(), String> {
    let aside = damaged_path(file);
    std::fs::copy(file, &aside)
        .map(|_| ())
        .map_err(|e| format!("E_IO: {}: {e}", aside.display()))
}

/// What was kept in `file` as JSON. Nothing kept yet is `T::default()`; a
/// file that cannot be read is an error; one that is not `T` is set aside
/// and read as nothing kept.
pub fn load_json<T: DeserializeOwned + Default>(file: &Path) -> Result<T, String> {
    let Some(bytes) = read(file)? else {
        return Ok(T::default());
    };
    match serde_json::from_slice::<T>(&bytes) {
        Ok(value) => Ok(value),
        Err(_) => {
            set_aside(file)?;
            Ok(T::default())
        }
    }
}

/// Writes `bytes` as the whole of `file`: beside it, flushed, then renamed
/// over it. On any failure the old file is as it was and the error says why.
pub fn write(file: &Path, bytes: &[u8]) -> Result<(), String> {
    let said = |e: std::io::Error| format!("E_IO: {}: {e}", file.display());
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(said)?;
    }
    let temp = beside(file, ".writing");
    let written = std::fs::File::create(&temp)
        .and_then(|mut out| out.write_all(bytes).and_then(|()| out.sync_all()))
        // Tried again for a moment on Windows, where an antivirus or a sync
        // client holding the file refuses the rename (`save::rename_over`).
        .and_then(|()| crate::save::rename_over(&temp, file));
    written.map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        said(e)
    })
}

/// `value` as JSON, written by `write`.
pub fn write_json<T: serde::Serialize + ?Sized>(file: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("E_IO: {e}"))?;
    write(file, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zood-kept-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn nothing_kept_yet_is_empty_and_a_write_reads_back() {
        let file = dir("round").join("deep").join("list.json");
        assert_eq!(
            load_json::<Vec<String>>(&file).unwrap(),
            Vec::<String>::new()
        );
        // The folder is made on the way.
        write_json(&file, &vec!["a".to_string()]).unwrap();
        assert_eq!(load_json::<Vec<String>>(&file).unwrap(), vec!["a"]);
        assert!(!beside(&file, ".writing").exists());
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_not_an_empty_list() {
        // A folder where the file should be: there, and not readable as a file.
        let file = dir("unreadable").join("list.json");
        std::fs::create_dir_all(&file).unwrap();
        assert!(read(&file).unwrap_err().starts_with("E_IO"));
        assert!(load_json::<Vec<String>>(&file).is_err());
    }

    #[test]
    fn a_damaged_file_is_set_aside_before_anything_replaces_it() {
        let file = dir("damaged").join("list.json");
        std::fs::write(&file, b"[\"a\", \"b").unwrap();
        assert_eq!(
            load_json::<Vec<String>>(&file).unwrap(),
            Vec::<String>::new()
        );
        write_json(&file, &vec!["c".to_string()]).unwrap();
        assert_eq!(std::fs::read(damaged_path(&file)).unwrap(), b"[\"a\", \"b");
        assert_eq!(load_json::<Vec<String>>(&file).unwrap(), vec!["c"]);
    }

    #[test]
    fn a_write_that_fails_says_so_and_leaves_the_old_file_whole() {
        let folder = dir("fails");
        let file = folder.join("list.json");
        write_json(&file, &vec!["old".to_string()]).unwrap();
        // The temporary file's place is taken by a folder: the write cannot start.
        std::fs::create_dir_all(beside(&file, ".writing")).unwrap();
        assert!(write_json(&file, &vec!["new".to_string()])
            .unwrap_err()
            .starts_with("E_IO"));
        assert_eq!(load_json::<Vec<String>>(&file).unwrap(), vec!["old"]);
        // And where the folder itself cannot be made.
        let blocked = folder.join("list.json").join("under").join("x.json");
        assert!(write(&blocked, b"x").is_err());
    }
}
