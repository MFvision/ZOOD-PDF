//! The phones this PC remembers: paired once with a QR code, they come back
//! without one. Each has its own key, given to it at pairing; forgetting a
//! phone throws its key away, so it must scan a new code.
//!
//! Kept in `remote-phones.json` in the app's own data folder. Whoever can
//! read that file can already work this PC with its own mouse.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::seal::{key_from_text, key_to_text, SealKey};

/// The most phones remembered; pairing one more forgets the longest unused.
const MAX_PHONES: usize = 8;

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Phone {
    pub id: String,
    pub name: String,
    key: String,
    /// Seconds since 1970 it last connected: who goes when the list is full.
    #[serde(default)]
    pub seen: u64,
    /// Another computer sharing its mouse and keyboard (`twin.rs`), not a
    /// phone: the person allowed it to move the pointer and type here.
    #[serde(default)]
    pub pc: bool,
}

impl Phone {
    pub fn key(&self) -> Option<SealKey> {
        key_from_text(&self.key)
    }
}

#[derive(Default)]
pub struct Phones {
    file: Option<PathBuf>,
    list: Vec<Phone>,
    /// Why the list may not be written: the file is there and could not be
    /// read, so writing would replace phones this run never saw.
    unreadable: Option<String>,
    /// The last change is only in memory (the write failed): the interface
    /// says so, since the phone would have to be paired again after a restart.
    not_kept: bool,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A name a phone gave itself, kept to something a list can show.
pub fn tidy_name(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    let name = name.trim();
    if name.is_empty() {
        "Phone".into()
    } else {
        name.into()
    }
}

impl Phones {
    /// The phones in `file`; none when there is no file yet. A file that is
    /// there and cannot be read gives none for now and is never written over
    /// (`save` refuses); one that is not a list of phones is set aside first
    /// (`kept.rs`).
    pub fn load(file: &Path) -> Self {
        let (list, unreadable) = match crate::kept::load_json::<Vec<Phone>>(file) {
            Ok(list) => (list, None),
            Err(e) => (Vec::new(), Some(e)),
        };
        let list = list
            .into_iter()
            .filter(|p| p.key().is_some())
            .take(MAX_PHONES)
            .collect();
        Self {
            file: Some(file.to_path_buf()),
            list,
            unreadable,
            not_kept: false,
        }
    }

    /// Writes the list whole (beside the old file, then over it). A failure
    /// is kept for `not_kept`, which the remote's status carries to the
    /// interface: pairing happens on a connection, not in a command that
    /// could answer with the error.
    fn save(&mut self) {
        let Some(file) = &self.file else { return };
        let written = match &self.unreadable {
            Some(why) => Err(why.clone()),
            None => crate::kept::write_json(file, &self.list),
        };
        if let Err(e) = &written {
            crate::core_bridge::debug_log(format!("remote: the paired devices were not kept: {e}"));
        }
        self.not_kept = written.is_err();
    }

    /// The last change could not be written to disk.
    pub fn not_kept(&self) -> bool {
        self.not_kept
    }

    pub fn list(&self) -> &[Phone] {
        &self.list
    }

    pub fn find(&self, id: &str) -> Option<&Phone> {
        self.list.iter().find(|p| p.id == id)
    }

    /// Remembers a newly paired phone under `id` with `key`.
    pub fn add(&mut self, id: String, name: &str, key: &SealKey) {
        self.add_kind(id, name, key, false);
    }

    /// Remembers a newly paired computer (`twin.rs`).
    pub fn add_pc(&mut self, id: String, name: &str, key: &SealKey) {
        self.add_kind(id, name, key, true);
    }

    fn add_kind(&mut self, id: String, name: &str, key: &SealKey, pc: bool) {
        if self.list.len() >= MAX_PHONES {
            if let Some(oldest) = self
                .list
                .iter()
                .enumerate()
                .min_by_key(|(_, p)| p.seen)
                .map(|(i, _)| i)
            {
                self.list.remove(oldest);
            }
        }
        self.list.push(Phone {
            id,
            name: tidy_name(name),
            key: key_to_text(key),
            seen: now(),
            pc,
        });
        self.save();
    }

    /// A remembered phone connected again, perhaps under a new name.
    pub fn touch(&mut self, id: &str, name: &str) {
        if let Some(phone) = self.list.iter_mut().find(|p| p.id == id) {
            phone.seen = now();
            phone.name = tidy_name(name);
            self.save();
        }
    }

    pub fn forget(&mut self, id: &str) -> bool {
        let before = self.list.len();
        self.list.retain(|p| p.id != id);
        let gone = self.list.len() != before;
        if gone {
            self.save();
        }
        gone
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_forgets_and_survives_a_restart() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        let file = dir.join("remote-phones.json");
        let mut phones = Phones::load(&file);
        assert!(phones.list().is_empty());
        phones.add("a".into(), "Mohammed's iPhone", &[1u8; 32]);
        phones.add("b".into(), "  \u{7}\n ", &[2u8; 32]);
        let again = Phones::load(&file);
        assert_eq!(again.list().len(), 2);
        assert_eq!(again.find("a").and_then(Phone::key), Some([1u8; 32]));
        assert_eq!(again.find("b").map(|p| p.name.as_str()), Some("Phone"));
        assert!(phones.forget("a"));
        assert!(!phones.forget("a"));
        assert_eq!(Phones::load(&file).list().len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn keeps_at_most_eight() {
        let mut phones = Phones::default();
        for i in 0..12 {
            phones.add(format!("{i}"), "p", &[i as u8; 32]);
        }
        assert_eq!(phones.list().len(), MAX_PHONES);
    }

    #[test]
    fn a_damaged_file_is_no_phones_and_is_set_aside() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("remote-phones.json");
        std::fs::write(&file, b"{not json").unwrap();
        let mut phones = Phones::load(&file);
        assert!(phones.list().is_empty());
        phones.add("a".into(), "Phone", &[1u8; 32]);
        assert!(!phones.not_kept());
        assert_eq!(
            std::fs::read(crate::kept::damaged_path(&file)).unwrap(),
            b"{not json"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_list_that_cannot_be_read_is_never_written_over_and_it_is_said() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        // A folder where the file should be: there, and not readable.
        let file = dir.join("remote-phones.json");
        std::fs::create_dir_all(&file).unwrap();
        let mut phones = Phones::load(&file);
        assert!(!phones.not_kept());
        phones.add("a".into(), "Phone", &[1u8; 32]);
        // The pairing works for now, and the status says it will not last.
        assert_eq!(phones.list().len(), 1);
        assert!(phones.not_kept());
        assert!(file.is_dir());
        let _ = std::fs::remove_dir_all(dir);
    }
}
