//! The phones this PC remembers: paired once with a QR code, they come back
//! without one. Each has its own key, given to it at pairing; forgetting a
//! phone throws its key away, so it must scan a new code.
//!
//! Kept in `remote-phones.json` in the app's own data folder. Whoever can
//! read that file can already work this PC with its own mouse.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::seal::{key_from_text, key_to_text, SealKey};

/// The most phones remembered, and the most computers; pairing one more
/// forgets the longest unused of its own kind.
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
    /// Why the file could not be read. Nothing is written over it then: the
    /// phones in it may be fine, and only their file busy.
    unread: Option<String>,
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
    /// The phones in `file`: none when it is missing, and none when it is
    /// damaged, which is set aside first (`kept.rs`).
    pub fn load(file: &Path) -> Self {
        let (kept, unread) = match crate::kept::load_json::<Vec<Phone>>(file) {
            Ok(kept) => (kept, None),
            Err(e) => {
                crate::core_bridge::debug_log(format!("remote: phone list not read: {e}"));
                (Vec::new(), Some(e))
            }
        };
        let mut list: Vec<Phone> = Vec::new();
        for phone in kept.into_iter().filter(|p| p.key().is_some()) {
            if list.iter().filter(|p| p.pc == phone.pc).count() < MAX_PHONES {
                list.push(phone);
            }
        }
        Self {
            file: Some(file.to_path_buf()),
            list,
            unread,
        }
    }

    /// Writes the list. A list with no file (no data folder) lives only
    /// in memory and has nothing to write.
    fn save(&self) -> Result<(), String> {
        let Some(file) = &self.file else {
            return Ok(());
        };
        if let Some(e) = &self.unread {
            return Err(e.clone());
        }
        let json = serde_json::to_vec_pretty(&self.list).map_err(|e| format!("E_IO: {e}"))?;
        crate::save::keep(file, &json)
    }

    /// `edit` the list and write it; when it cannot be written the list
    /// goes back as it was, so a phone is never paired, or forgotten, only
    /// until the next restart.
    fn change(&mut self, edit: impl FnOnce(&mut Vec<Phone>)) -> Result<(), String> {
        let before = self.list.clone();
        edit(&mut self.list);
        if let Err(e) = self.save() {
            self.list = before;
            return Err(e);
        }
        Ok(())
    }

    pub fn list(&self) -> &[Phone] {
        &self.list
    }

    pub fn find(&self, id: &str) -> Option<&Phone> {
        self.list.iter().find(|p| p.id == id)
    }

    /// Remembers a newly paired phone under `id` with `key`.
    pub fn add(&mut self, id: String, name: &str, key: &SealKey) -> Result<(), String> {
        self.add_kind(id, name, key, false, &[])
    }

    /// Remembers a phone that was paired before under one of `old`: it takes
    /// that place, instead of pushing another phone out for each new scan.
    pub fn add_again(
        &mut self,
        id: String,
        name: &str,
        key: &SealKey,
        old: &[String],
    ) -> Result<(), String> {
        self.add_kind(id, name, key, false, old)
    }

    /// Remembers a newly paired computer (`twin.rs`).
    pub fn add_pc(&mut self, id: String, name: &str, key: &SealKey) -> Result<(), String> {
        self.add_kind(id, name, key, true, &[])
    }

    fn add_kind(
        &mut self,
        id: String,
        name: &str,
        key: &SealKey,
        pc: bool,
        old: &[String],
    ) -> Result<(), String> {
        self.change(|list| {
            list.retain(|p| p.pc != pc || !old.contains(&p.id));
            if list.iter().filter(|p| p.pc == pc).count() >= MAX_PHONES {
                if let Some(oldest) = list
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| p.pc == pc)
                    .min_by_key(|(_, p)| p.seen)
                    .map(|(i, _)| i)
                {
                    list.remove(oldest);
                }
            }
            list.push(Phone {
                id,
                name: tidy_name(name),
                key: key_to_text(key),
                seen: now(),
                pc,
            });
        })
    }

    /// A remembered phone connected again, perhaps under a new name.
    pub fn touch(&mut self, id: &str, name: &str) -> Result<(), String> {
        if !self.list.iter().any(|p| p.id == id) {
            return Ok(());
        }
        self.change(|list| {
            if let Some(phone) = list.iter_mut().find(|p| p.id == id) {
                phone.seen = now();
                phone.name = tidy_name(name);
            }
        })
    }

    /// Forgets a phone; whether it was remembered.
    pub fn forget(&mut self, id: &str) -> Result<bool, String> {
        if !self.list.iter().any(|p| p.id == id) {
            return Ok(false);
        }
        self.change(|list| list.retain(|p| p.id != id))?;
        Ok(true)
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
        phones
            .add("a".into(), "Mohammed's iPhone", &[1u8; 32])
            .unwrap();
        phones.add("b".into(), "  \u{7}\n ", &[2u8; 32]).unwrap();
        let again = Phones::load(&file);
        assert_eq!(again.list().len(), 2);
        assert_eq!(again.find("a").and_then(Phone::key), Some([1u8; 32]));
        assert_eq!(again.find("b").map(|p| p.name.as_str()), Some("Phone"));
        assert_eq!(phones.forget("a"), Ok(true));
        assert_eq!(phones.forget("a"), Ok(false));
        assert_eq!(Phones::load(&file).list().len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_pairing_that_cannot_be_written_is_not_kept_in_memory_either() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("remote-phones.json");
        let mut phones = Phones::load(&file);
        phones.add("a".into(), "Phone", &[1u8; 32]).unwrap();
        // A folder where the file should be: nothing can be written.
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert!(phones
            .add("b".into(), "Phone", &[2u8; 32])
            .unwrap_err()
            .starts_with("E_IO"));
        assert!(phones.find("b").is_none());
        assert!(phones.forget("a").is_err());
        assert!(phones.find("a").is_some());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn keeps_at_most_eight() {
        let mut phones = Phones::default();
        for i in 0..12 {
            phones.add(format!("{i}"), "p", &[i as u8; 32]).unwrap();
        }
        assert_eq!(phones.list().len(), MAX_PHONES);
    }

    #[test]
    fn phones_never_push_a_computer_out() {
        let mut phones = Phones::default();
        phones.add_pc("pc".into(), "Desk PC", &[9u8; 32]).unwrap();
        for i in 0..12 {
            phones.add(format!("{i}"), "p", &[i as u8; 32]).unwrap();
        }
        assert!(phones.find("pc").is_some());
        assert_eq!(phones.list().len(), MAX_PHONES + 1);
    }

    #[test]
    fn a_list_that_cannot_be_read_is_never_written_over() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        // A folder where the file should be: there, and not readable as a file.
        let file = dir.join("remote-phones.json");
        std::fs::create_dir_all(&file).unwrap();
        let mut phones = Phones::load(&file);
        std::fs::remove_dir(&file).unwrap();
        assert!(phones.add("a".into(), "Phone", &[1u8; 32]).is_err());
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_damaged_file_is_no_phones() {
        let dir =
            std::env::temp_dir().join(format!("zood-remote-{}", super::super::seal::random_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("remote-phones.json");
        std::fs::write(&file, b"{not json").unwrap();
        let mut phones = Phones::load(&file);
        assert!(phones.list().is_empty());
        // Kept beside, not lost under the next pairing.
        phones.add("a".into(), "Phone", &[1u8; 32]).unwrap();
        assert_eq!(
            std::fs::read(crate::kept::damaged_path(&file)).unwrap(),
            b"{not json"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
