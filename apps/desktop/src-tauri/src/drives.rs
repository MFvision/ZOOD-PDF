//! Whether a file is gone, or only its drive is: a network share or a USB
//! stick that is not connected now has none of its files, and Windows and
//! macOS both answer "no such file" for each of them. Taken for deleted, the
//! tabs of a network drive that was offline at start were closed and
//! forgotten (break-test, 2026-12-31).
use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// The root of the drive, share or volume `path` is on: `Z:\`,
/// `\\server\share\`, `/Volumes/Name`, or `/`.
pub fn volume_of(path: &Path) -> PathBuf {
    if let Ok(rest) = path.strip_prefix("/Volumes") {
        if let Some(name) = rest.components().next() {
            return Path::new("/Volumes").join(name);
        }
    }
    path.ancestors()
        .last()
        .map_or_else(|| path.to_path_buf(), Path::to_path_buf)
}

/// The drives looked at so far, each asked once: a server that does not
/// answer takes many seconds to say so, and every file on it would again.
#[derive(Default)]
pub struct Drives(HashMap<PathBuf, bool>);

impl Drives {
    fn there(&mut self, path: &Path) -> bool {
        *self
            .0
            .entry(volume_of(path))
            .or_insert_with_key(|root| root.is_dir())
    }

    /// Whether the drive `path` is on is not connected.
    pub fn away(&mut self, path: &Path) -> bool {
        !self.there(path)
    }

    /// Whether the file is known to be gone: its drive answers, and has no
    /// file there. One that cannot be looked at now is not gone.
    pub fn gone(&mut self, path: &Path) -> bool {
        if self.away(path) {
            return false;
        }
        match std::fs::metadata(path) {
            Ok(meta) => !meta.is_file(),
            Err(e) => matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_root_is_the_drive_the_file_is_on() {
        assert_eq!(
            volume_of(Path::new("/Volumes/Finance/2026/a.pdf")),
            Path::new("/Volumes/Finance")
        );
        #[cfg(unix)]
        assert_eq!(volume_of(Path::new("/home/me/a.pdf")), Path::new("/"));
        #[cfg(windows)]
        {
            assert_eq!(volume_of(Path::new(r"Z:\2026\a.pdf")), Path::new(r"Z:\"));
            assert_eq!(
                volume_of(Path::new(r"\\server\finance\2026\a.pdf")),
                Path::new(r"\\server\finance\")
            );
        }
    }

    #[test]
    fn a_file_deleted_is_gone_and_one_on_a_missing_drive_is_not() {
        let dir = std::env::temp_dir().join(format!("zood-drives-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        let mut drives = Drives::default();
        assert!(!drives.gone(&file));
        assert!(drives.gone(&dir.join("deleted.pdf")));
        assert!(drives.gone(&dir.join("no folder").join("b.pdf")));
        assert!(drives.gone(&dir), "a folder is no file");
        let missing = Path::new("/Volumes/zood no such drive/a.pdf");
        assert!(drives.away(missing));
        assert!(!drives.gone(missing));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
