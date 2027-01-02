//! Documents drawn by PDFium from several threads at the same time: each
//! picture is the one the page has when it is drawn alone. PDFium is not made
//! for two threads, and the binding's own lock has holes: once two of them
//! had met inside, page after page failed for the rest of the run and was
//! drawn by our own reader instead, a slightly other picture (up to half of
//! some thousands, 2027-01-02). Needs the library (`PDFIUM_LIB_DIR`).
#![cfg(feature = "pdfium")]

use warraq_render::{pdfium_backend::PdfiumDoc, RenderDoc};

const THREADS: usize = 8;
const ROUNDS: usize = 60;

#[test]
fn documents_drawn_at_the_same_time_look_as_they_do_alone() {
    let drawn = |file: &[u8]| {
        let doc = PdfiumDoc::open(file.to_vec(), None).ok()?;
        Some(doc.render(0, 0.1).ok()?.rgba)
    };
    let tests = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/");
    let mut files = Vec::new();
    for folder in ["corpus/arabic/generated", "fixtures/edit", "fixtures/forms"] {
        for entry in std::fs::read_dir(format!("{tests}{folder}")).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|end| end == "pdf") {
                let bytes = std::fs::read(path).unwrap();
                if let Some(alone) = drawn(&bytes) {
                    files.push((bytes, alone));
                }
            }
        }
    }
    let wrong: usize = std::thread::scope(|threads| {
        let painters: Vec<_> = (0..THREADS)
            .map(|one| {
                let (files, drawn) = (&files, &drawn);
                threads.spawn(move || {
                    // Each thread goes through them in an order of its own.
                    (0..files.len() * ROUNDS / THREADS)
                        .map(|turn| &files[(one * 13 + turn * (2 * one + 1)) % files.len()])
                        .filter(|(bytes, alone)| drawn(bytes).as_ref() != Some(alone))
                        .count()
                })
            })
            .collect();
        painters.into_iter().map(|one| one.join().unwrap()).sum()
    });
    assert_eq!(
        wrong,
        0,
        "pictures of {} that came out otherwise",
        files.len() * ROUNDS
    );
}
