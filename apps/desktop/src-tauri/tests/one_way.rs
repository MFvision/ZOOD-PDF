//! Things this host does in one place only, held for every file under `src/`,
//! the ones not written yet too. The guards before these named the files they
//! watched, and each bug came back in the next file that was written
//! (`CLAUDE.md`, "What stops each mistake").
//!
//! A failure names the function to use instead. A place with a real reason to
//! do it itself goes in the list beside the test, with that reason; a list
//! with room to spare fails too, so it only gets shorter.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn src() -> PathBuf {
    // `ZOOD_SRC` points the same test at another tree: how it is shown to
    // fail on the code as it stood when each bug shipped.
    std::env::var_os("ZOOD_SRC").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        PathBuf::from,
    )
}

/// Every source file, by its path under `src/`, without its comments and
/// without its unit tests (which stand at the end of a file here).
fn sources() -> BTreeMap<String, String> {
    fn walk(dir: &Path, root: &Path, out: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, root, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let name = path.strip_prefix(root).unwrap().to_string_lossy();
                let text = std::fs::read_to_string(&path).unwrap();
                out.insert(name.replace('\\', "/"), shipped(&text));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(&src(), &src(), &mut out);
    assert!(out.len() > 30, "the sources were not found");
    out
}

fn shipped(text: &str) -> String {
    let mut kept = String::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        if line.trim() == "#[cfg(test)]" && lines.peek().is_some_and(|l| l.starts_with("mod ")) {
            break;
        }
        if !line.trim_start().starts_with("//") {
            kept.push_str(line);
            kept.push('\n');
        }
    }
    kept
}

/// Holds what is found in the sources to `allowed`: (file, how many, why).
fn hold(patterns: &[&str], home: &[&str], allowed: &[(&str, usize, &str)], instead: &str) {
    let mut wrong = Vec::new();
    for (file, text) in sources() {
        if home.contains(&file.as_str()) {
            continue;
        }
        let found: usize = patterns.iter().map(|p| text.matches(p).count()).sum();
        let may = allowed
            .iter()
            .find(|(name, ..)| *name == file)
            .map_or(0, |(_, count, _)| *count);
        if found > may {
            wrong.push(format!("{file}: {found} found, {may} allowed. {instead}"));
        } else if found < may {
            wrong.push(format!(
                "{file}: {found} found, {may} allowed. Lower the number in tests/one_way.rs"
            ));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

/// A setting written in place is empty after a crash halfway, and one whose
/// failed write is swallowed reads as "done" and is gone at the next start.
/// Put right in seven files on 2026-12-21 (`426a6dc9`, `8300aea0`); the ring,
/// Put away, the bubble and "ask before Quit" were still the old way.
#[test]
fn the_apps_own_files_are_written_through_save_or_kept() {
    hold(
        &["fs::write(", "File::create(", "OpenOptions::new("],
        &["save.rs", "kept.rs"],
        &[
            ("ai.rs", 2, "a model's download in a .part file, checked by its hash before it is renamed"),
            ("ai_health.rs", 2, "a mark made as a model starts, gone when it ends; a lost one costs nothing and it must not wait for the disk"),
            ("ask/deck.rs", 1, "a new document under a name nothing has; a failure is the command's answer"),
            ("batch.rs", 1, "a new document under a name nothing has (create_new); a failure is the command's answer"),
            ("core_bridge.rs", 1, "the debug log, added to line by line"),
            ("library.rs", 1, "the Library's index: written beside, flushed and renamed, as save.rs does, by itself"),
            ("neural/mod.rs", 2, "a voice's download in a .part file, checked by its hash before it is renamed"),
            ("putaway.rs", 2, "the log of moves, added to line by line, and an empty one made so that it can be shown"),
            ("remote/stream.rs", 1, "a file arriving from the phone, in a .part file until it is whole"),
            ("remote/transfer.rs", 2, "a file arriving from the phone under a new name, and Windows' mark that it came from outside"),
            ("ring.rs", 1, "ring.log, added to line by line"),
            ("share.rs", 1, "a copy for the share sheet, in a folder emptied each time"),
            ("stall.rs", 1, "the log of stalls, added to line by line"),
        ],
        "Use crate::save::keep (or crate::kept::write_json) and hand its error to the caller: \
         it writes beside the old file and swaps, so a crash cannot empty a setting",
    );
}

/// A file dragged over ZOOD lit the tile beside the pointer three times
/// (`1e6a4336`, `ff9216d4`, 2026-12-21): each fix protected one window, and the
/// next window was written with arithmetic of its own
/// (`docs/testing/regressions.md`, entry 1).
#[test]
fn positions_are_converted_in_geometry_only() {
    hold(
        &[
            ".to_logical",
            ".to_physical",
            "PhysicalPosition::new",
            "LogicalPosition::new",
            "PhysicalSize::new",
            "LogicalSize::new",
            "PhysicalPosition {",
            "LogicalPosition {",
            "scale_factor()",
        ],
        &["geometry.rs"],
        &[
            ("arrival.rs", 1, "the screen's scale, handed to geometry::page_point_in"),
            ("ask/mod.rs", 2, "the screen's scale, handed on; the island's height, which its page gives in its own points"),
            ("parked.rs", 1, "the far corner where a window waits, off every screen: no place on one"),
        ],
        "Use src/geometry.rs (page_point, screen_at, sized, place): it is tested at every \
         scale, and his PC runs at 200%",
    );
}

/// Closed or stopped, Ask ZOOD still pasted the reply it had been writing
/// (2026-12-31): the host waits a fifth of a second for the other app to come
/// forward, and nothing looked again before the keys were pressed. The hands
/// take the act they press for, and look (`ask/still.rs`).
#[test]
fn ask_zood_presses_keys_and_the_mouse_through_its_hands_only() {
    let wrong: Vec<String> = sources()
        .iter()
        .filter(|(file, _)| file.starts_with("ask/") && *file != "ask/hands.rs")
        .filter(|(_, text)| {
            ["perform(", "enigo::", "input::Act"]
                .iter()
                .any(|p| text.contains(p))
        })
        .map(|(file, _)| file.clone())
        .collect();
    assert!(
        wrong.is_empty(),
        "{wrong:?} press keys themselves: add it to src/ask/hands.rs, where every press takes \
         the act it is for and is not made once the person has stopped it"
    );
}

/// A library runs with all the app may do. Opened by a double click, the app
/// is started in the PDF's folder, and a library asked for by name alone may
/// be one lying beside the PDF (PDFium was, 2027-01-01).
#[test]
fn a_library_is_loaded_from_a_folder_that_is_known() {
    hold(
        &["LoadLibrary", "Library::new(", "Pkcs11::new(", "dlopen("],
        &[],
        &[
            (
                "share.rs",
                2,
                "Windows' mail library, from Windows' own folder only (the import and the call)",
            ),
            (
                "signing.rs",
                1,
                "a smart card's module, by the full path `module_path` lets through",
            ),
        ],
        "Name the library by its full path, in a folder that is the app's or the system's.",
    );
    let sources = sources();
    assert!(sources["share.rs"].contains("LOAD_LIBRARY_SEARCH_SYSTEM32,\n        );"));
    // And for the libraries other crates and Windows itself load by name:
    // before anything else, the folder the app was started in is taken off
    // the places Windows looks in.
    assert!(sources["lib.rs"].contains("pub fn run() {\n    forget_the_start_folder();\n"));
    assert!(sources["lib.rs"].contains("SetDllDirectoryW(&0)"));
    // A build for people takes no folder named from outside.
    assert!(sources["core_bridge.rs"].contains("cfg!(debug_assertions) && dir.is_absolute()"));
}

#[test]
fn the_reader_of_sources_leaves_out_comments_and_tests_only() {
    let text =
        "// fs::write(a)\nfn a() { fs::write(b) }\n#[cfg(test)]\nmod tests {\n fs::write(c)\n}\n";
    assert_eq!(shipped(text).matches("fs::write(").count(), 1);
    // A test-only item in the middle of a file does not hide what follows it.
    let text = "#[cfg(test)]\nfn only_here() {}\nfn b() { fs::write(d) }\n";
    assert_eq!(shipped(text).matches("fs::write(").count(), 1);
}
