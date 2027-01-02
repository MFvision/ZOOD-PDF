//! Where the PDFium library is taken from: the one folder the app names, and
//! nowhere else. Whoever opens a PDF by a double click starts ZOOD in that
//! PDF's folder (Windows does this), so a library looked for "here", or by its
//! name alone, could be one that came with the PDF, and would run as ZOOD
//! (found 2027-01-01).
#![cfg(feature = "pdfium")]

use std::path::{Path, PathBuf};
use std::process::Command;
use warraq_render::pdfium_backend::PdfiumDoc;

const FILE: &[u8] =
    include_bytes!("../../../../tests/corpus/arabic/generated/chrome-cairo-mixed-invoice.pdf");
const NAME: &str = if cfg!(windows) {
    "pdfium.dll"
} else if cfg!(target_os = "macos") {
    "libpdfium.dylib"
} else {
    "libpdfium.so"
};
/// Set for the program this test starts: say whether PDFium is found.
const ASKED: &str = "WARRAQ_TEST_FINDS_PDFIUM";

/// Whether ZOOD, started in `here` with the folder named as `named`, draws
/// with PDFium. `found_by_name` also puts `here` where the system looks for a
/// library asked for by its name.
fn finds(here: &Path, named: Option<&str>, found_by_name: bool) -> bool {
    let mut app = Command::new(std::env::current_exe().unwrap());
    app.args(["--exact", "only_the_folder_the_app_names", "--nocapture"])
        .current_dir(here)
        .env(ASKED, "1")
        .env_remove("PDFIUM_LIB_DIR");
    if let Some(named) = named {
        app.env("PDFIUM_LIB_DIR", named);
    }
    if found_by_name {
        for name in ["LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "PATH"] {
            app.env(name, here);
        }
    }
    let said = String::from_utf8_lossy(&app.output().unwrap().stdout).into_owned();
    assert!(said.contains("PDFium: "), "{said}");
    said.contains("PDFium: true")
}

/// Silent without the library (`PDFIUM_LIB_DIR`), which it copies.
#[test]
fn only_the_folder_the_app_names() {
    if std::env::var_os(ASKED).is_some() {
        println!("PDFium: {}", PdfiumDoc::open(FILE.to_vec(), None).is_ok());
        return;
    }
    let Some(library) = std::env::var_os("PDFIUM_LIB_DIR").map(|dir| PathBuf::from(dir).join(NAME))
    else {
        return;
    };
    if !library.is_file() {
        return;
    }
    // The folder of the PDF, with a library somebody put beside it.
    let here = std::env::temp_dir().join(format!("warraq-beside-{}", std::process::id()));
    std::fs::create_dir_all(&here).unwrap();
    std::fs::copy(&library, here.join(NAME)).unwrap();
    let own = here.to_str().unwrap();
    let tried = [
        ("the folder that is named", finds(&here, Some(own), false)),
        ("nothing named", finds(&here, None, false)),
        ("named as here", finds(&here, Some("."), false)),
        ("named as nothing", finds(&here, Some(""), false)),
        ("known to the system", finds(&here, None, true)),
        ("another is named", finds(&here, Some("/nowhere"), true)),
    ];
    std::fs::remove_dir_all(&here).unwrap();
    let wrong: Vec<&str> = (tried.iter())
        .filter(|(which, found)| *found != (*which == "the folder that is named"))
        .map(|(which, _)| *which)
        .collect();
    assert!(wrong.is_empty(), "PDFium taken from elsewhere: {wrong:?}");
}
