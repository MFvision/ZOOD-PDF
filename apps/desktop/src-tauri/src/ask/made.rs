//! The files Ask ZOOD made, and the proof behind a tick.
//!
//! A step of a request is ticked only when what it made is really there. So
//! every file the island saves (`deck.rs`) and every result a quick tool
//! wrote for it (`quick.rs`) is written down here, by the host itself, and
//! looked at again before the tick: the file is on the disk, it has the size
//! it was saved with, and it is the kind of file its name says, whole (a
//! PDF with its end, an Office file whose parts can be listed).
//!
//! The same list is what the island's Open buttons may open, now and from
//! the History list on a later day: only a file the host recorded as made
//! by Ask ZOOD, never a path the interface names by itself.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

const FILE: &str = "ask-made.json";
/// As many files as are remembered: the oldest go first.
const KEPT: usize = 1000;
/// A bound on the list as it is read back.
const MOST_BYTES: u64 = 1 << 20;
/// How much of a file's end is looked at for its last record.
const TAIL: u64 = 70 * 1024;
/// The most entries listed in an Office file: ours have a few dozen.
const MOST_ENTRIES: usize = 5000;

static LOCK: Mutex<()> = Mutex::new(());

fn list_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(FILE))
}

fn read_list(path: &Path) -> Vec<String> {
    let small = std::fs::metadata(path).is_ok_and(|m| m.len() <= MOST_BYTES);
    if !small {
        return Vec::new();
    }
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
        .unwrap_or_default()
}

/// The same file, however its path is written.
fn same(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Writes down that Ask ZOOD made `file`. The newest are kept.
pub fn record_in(list: &Path, file: &Path) {
    if !file.is_absolute() {
        return;
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let shown = file.to_string_lossy().into_owned();
    let mut made = read_list(list);
    made.retain(|one| one != &shown);
    made.push(shown);
    if made.len() > KEPT {
        made.drain(..made.len() - KEPT);
    }
    if let Ok(text) = serde_json::to_vec(&made) {
        if let Err(e) = crate::save::keep(list, &text) {
            crate::core_bridge::debug_log(format!("made: {}: {e}", list.display()));
        }
    }
}

/// Whether `file` is one Ask ZOOD made.
pub fn is_made_in(list: &Path, file: &Path) -> bool {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_list(list).iter().any(|one| same(Path::new(one), file))
}

pub fn record<R: Runtime>(app: &AppHandle<R>, file: &Path) {
    if let Some(list) = list_path(app) {
        record_in(&list, file);
    }
}

/// Whether `file` is one Ask ZOOD made, on this computer's own list.
pub fn is_made<R: Runtime>(app: &AppHandle<R>, file: &Path) -> bool {
    list_path(app).is_some_and(|list| is_made_in(&list, file))
}

/// What is known of a made file when it is looked at again.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MadeCheck {
    pub name: String,
    /// It is on the disk, a file.
    pub exists: bool,
    pub bytes: u64,
    /// It is whole and the kind of file its name says: it will open.
    pub opens: bool,
    /// Why it would not, in a few plain words; empty when it opens.
    pub why: String,
}

/// The parts an Office file of each kind cannot be without.
fn needed_parts(extension: &str) -> Option<&'static [&'static str]> {
    match extension {
        "docx" => Some(&["[Content_Types].xml", "word/document.xml"]),
        "xlsx" => Some(&["[Content_Types].xml", "xl/workbook.xml"]),
        "pptx" => Some(&["[Content_Types].xml", "ppt/presentation.xml"]),
        _ => None,
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as usize)
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from(u32::from_le_bytes(
        bytes.get(at..at + 4)?.try_into().ok()?,
    )))
}

/// The names of the files inside a zip, from its directory at the end; none
/// when the file is not a whole zip. Bounded: a hostile file lists nothing
/// past `MOST_ENTRIES` and no name is read from outside the file.
fn zip_names(file: &mut std::fs::File, size: u64) -> Option<Vec<String>> {
    let tail_len = size.min(TAIL);
    file.seek(SeekFrom::Start(size - tail_len)).ok()?;
    let mut tail = vec![0u8; tail_len as usize];
    file.read_exact(&mut tail).ok()?;
    // The last record of a zip: where its directory is and how many entries it lists.
    let at = tail.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let entries = u16_at(&tail, at + 10)?.min(MOST_ENTRIES);
    let dir_size = u32_at(&tail, at + 12)?;
    let dir_at = u32_at(&tail, at + 16)?;
    if dir_at.checked_add(dir_size)? > size || dir_size > 8 << 20 {
        return None;
    }
    file.seek(SeekFrom::Start(dir_at)).ok()?;
    let mut dir = vec![0u8; dir_size as usize];
    file.read_exact(&mut dir).ok()?;
    let mut names = Vec::with_capacity(entries);
    let mut pos = 0usize;
    for _ in 0..entries {
        if dir.get(pos..pos + 4)? != b"PK\x01\x02" {
            return None;
        }
        let name_len = u16_at(&dir, pos + 28)?;
        let extra_len = u16_at(&dir, pos + 30)?;
        let comment_len = u16_at(&dir, pos + 32)?;
        let name = dir.get(pos + 46..pos + 46 + name_len)?;
        names.push(String::from_utf8_lossy(name).into_owned());
        pos = pos.checked_add(46 + name_len + extra_len + comment_len)?;
    }
    Some(names)
}

/// Looks at a made file again: is it there, and will it open.
pub fn check(path: &Path) -> MadeCheck {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let missing = |why: &str| MadeCheck {
        name: name.clone(),
        exists: false,
        bytes: 0,
        opens: false,
        why: why.to_string(),
    };
    let Ok(meta) = std::fs::metadata(path) else {
        return missing("the file is not there");
    };
    if !meta.is_file() {
        return missing("that is not a file");
    }
    let bytes = meta.len();
    let broken = |why: &str| MadeCheck {
        name: name.clone(),
        exists: true,
        bytes,
        opens: false,
        why: why.to_string(),
    };
    if bytes == 0 {
        return broken("the file is empty");
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return broken("the file cannot be read");
    };
    let mut head = [0u8; 8];
    let got = file.read(&mut head).unwrap_or(0);
    let head = &head[..got];
    let extension = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let whole = match extension.as_str() {
        "pdf" => {
            if !head.starts_with(b"%PDF-") {
                return broken("it is not a PDF");
            }
            let tail_len = bytes.min(2048);
            let mut tail = vec![0u8; tail_len as usize];
            let read = file
                .seek(SeekFrom::Start(bytes - tail_len))
                .and_then(|_| file.read_exact(&mut tail));
            if read.is_err() || !tail.windows(5).any(|w| w == b"%%EOF") {
                return broken("the PDF has no end: it was cut short");
            }
            true
        }
        "docx" | "xlsx" | "pptx" => {
            if !head.starts_with(b"PK\x03\x04") {
                return broken("it is not an Office file");
            }
            let Some(names) = zip_names(&mut file, bytes) else {
                return broken("the file was cut short");
            };
            let needed = needed_parts(&extension).unwrap_or(&[]);
            if let Some(part) = needed.iter().find(|part| !names.iter().any(|n| n == *part)) {
                return broken(&format!("a part is missing: {part}"));
            }
            true
        }
        // A picture, a text file, a zip of pictures: there and not empty is what can be said.
        _ => true,
    };
    MadeCheck {
        name,
        exists: true,
        bytes,
        opens: whole,
        why: String::new(),
    }
}

/// The check behind a tick: a file Ask ZOOD made, looked at again on the
/// disk. A path it did not make is not looked at.
#[tauri::command(async)]
pub fn ask_made_check<R: Runtime>(app: AppHandle<R>, path: String) -> Result<MadeCheck, String> {
    let file = PathBuf::from(&path);
    if !file.is_absolute() || !is_made(&app, &file) {
        return Err("E_SCOPE: Ask ZOOD did not make that file".to_string());
    }
    Ok(check(&file))
}

/// Opens a file Ask ZOOD made in the app the system opens it with, or shows
/// it in its folder (`reveal`). Only a file on the host's own list.
#[tauri::command(async)]
pub fn ask_made_open<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    reveal: Option<bool>,
) -> Result<(), String> {
    let file = PathBuf::from(&path);
    if !file.is_absolute() || !is_made(&app, &file) {
        return Err("E_SCOPE: Ask ZOOD did not make that file".to_string());
    }
    if !file.is_file() {
        return Err("E_IO: the file is not there any more".to_string());
    }
    if reveal == Some(true) {
        // Shown picked in its folder, the way the shelf shows a file.
        return crate::shelf::reveal(&file);
    }
    let mut child = crate::opener(&file.to_string_lossy())
        .spawn()
        .map_err(|e| format!("E_IO: it could not be opened: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("warraq-made-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A zip with these files, stored: what the island's own writers make, in small.
    fn zip_of(names: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut dir = Vec::new();
        for name in names {
            let at = out.len() as u32;
            let body = b"x";
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&0u32.to_le_bytes()); // crc (not checked here)
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(body);
            dir.extend_from_slice(b"PK\x01\x02");
            dir.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            dir.extend_from_slice(&0u32.to_le_bytes());
            dir.extend_from_slice(&(body.len() as u32).to_le_bytes());
            dir.extend_from_slice(&(body.len() as u32).to_le_bytes());
            dir.extend_from_slice(&(name.len() as u16).to_le_bytes());
            dir.extend_from_slice(&[0u8; 12]);
            dir.extend_from_slice(&at.to_le_bytes());
            dir.extend_from_slice(name.as_bytes());
        }
        let dir_at = out.len() as u32;
        out.extend_from_slice(&dir);
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&(names.len() as u16).to_le_bytes());
        out.extend_from_slice(&(names.len() as u16).to_le_bytes());
        out.extend_from_slice(&(dir.len() as u32).to_le_bytes());
        out.extend_from_slice(&dir_at.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn a_whole_file_of_its_kind_opens() {
        let dir = scratch("whole");
        let pdf = dir.join("Answer.pdf");
        std::fs::write(&pdf, b"%PDF-1.7\n1 0 obj\nendobj\ntrailer\n%%EOF\n").unwrap();
        let seen = check(&pdf);
        assert!(seen.exists && seen.opens, "{seen:?}");
        assert_eq!(seen.name, "Answer.pdf");
        assert_eq!(seen.bytes, 38);

        let sheet = dir.join("Laptops.xlsx");
        std::fs::write(
            &sheet,
            zip_of(&[
                "[Content_Types].xml",
                "xl/workbook.xml",
                "xl/worksheets/sheet1.xml",
            ]),
        )
        .unwrap();
        assert!(check(&sheet).opens, "{:?}", check(&sheet));
        let deck = dir.join("خطة.pptx");
        std::fs::write(
            &deck,
            zip_of(&["[Content_Types].xml", "ppt/presentation.xml"]),
        )
        .unwrap();
        assert!(check(&deck).opens);
        let letter = dir.join("Letter.docx");
        std::fs::write(
            &letter,
            zip_of(&["[Content_Types].xml", "word/document.xml"]),
        )
        .unwrap();
        assert!(check(&letter).opens);
    }

    #[test]
    fn a_missing_empty_or_cut_file_does_not_get_its_tick() {
        let dir = scratch("broken");
        let gone = check(&dir.join("gone.pdf"));
        assert!(!gone.exists && !gone.opens);
        assert_eq!(gone.why, "the file is not there");

        let empty = dir.join("empty.docx");
        std::fs::write(&empty, b"").unwrap();
        assert_eq!(check(&empty).why, "the file is empty");

        // A PDF whose writing stopped half way.
        let cut = dir.join("cut.pdf");
        std::fs::write(&cut, b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog").unwrap();
        let seen = check(&cut);
        assert!(seen.exists && !seen.opens);
        assert!(seen.why.contains("cut short"));

        // A sheet with half its bytes: its directory is gone.
        let whole = zip_of(&["[Content_Types].xml", "xl/workbook.xml"]);
        let half = dir.join("half.xlsx");
        std::fs::write(&half, &whole[..whole.len() / 2]).unwrap();
        assert!(!check(&half).opens);

        // A Word file's name on a sheet's parts.
        let wrong = dir.join("wrong.docx");
        std::fs::write(&wrong, &whole).unwrap();
        assert_eq!(check(&wrong).why, "a part is missing: word/document.xml");

        // Not what its name says at all.
        let fake = dir.join("fake.pptx");
        std::fs::write(&fake, b"MZ\x90\x00 not a presentation").unwrap();
        assert_eq!(check(&fake).why, "it is not an Office file");
        let folder = dir.join("folder.pdf");
        std::fs::create_dir_all(&folder).unwrap();
        assert!(!check(&folder).exists);
    }

    #[test]
    fn a_hostile_directory_is_read_within_bounds() {
        let dir = scratch("hostile");
        // A last record that points far outside the file, and one that claims 65535 entries.
        let mut bytes = b"PK\x03\x04".to_vec();
        bytes.extend_from_slice(&[0u8; 64]);
        bytes.extend_from_slice(b"PK\x05\x06");
        bytes.extend_from_slice(&[0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]);
        bytes.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
        bytes.extend_from_slice(&0xffff_fff0u32.to_le_bytes());
        bytes.extend_from_slice(&[0, 0]);
        let path = dir.join("bomb.xlsx");
        std::fs::write(&path, &bytes).unwrap();
        let seen = check(&path);
        assert!(seen.exists && !seen.opens);
    }

    #[test]
    fn only_what_was_written_down_is_made() {
        let dir = scratch("list");
        let list = dir.join(FILE);
        let made = dir.join("Answer.pdf");
        let other = dir.join("Passwords.txt");
        std::fs::write(&made, b"%PDF-1.7\n%%EOF").unwrap();
        std::fs::write(&other, b"secret").unwrap();
        assert!(!is_made_in(&list, &made));
        record_in(&list, &made);
        assert!(is_made_in(&list, &made));
        assert!(!is_made_in(&list, &other));
        // Written down twice, it is there once; a path that is not whole is never written.
        record_in(&list, &made);
        record_in(&list, Path::new("relative.pdf"));
        assert_eq!(read_list(&list).len(), 1);
        // The same file by another spelling of its path.
        let dotted = dir.join(".").join("Answer.pdf");
        assert!(is_made_in(&list, &dotted));
        // A broken list is an empty one.
        std::fs::write(&list, b"{nonsense").unwrap();
        assert!(!is_made_in(&list, &made));
    }

    #[test]
    fn the_list_keeps_the_newest() {
        let dir = scratch("kept");
        let list = dir.join(FILE);
        for n in 0..KEPT + 5 {
            record_in(&list, &dir.join(format!("{n}.pdf")));
        }
        let kept = read_list(&list);
        assert_eq!(kept.len(), KEPT);
        assert!(kept.last().unwrap().ends_with(&format!("{}.pdf", KEPT + 4)));
        assert!(!kept
            .iter()
            .any(|one| one.ends_with(&format!("{}0.pdf", std::path::MAIN_SEPARATOR))));
    }
}
