//! The engine's own times and memory, natively, on the benchmark files
//! (`scripts/bench/make-files.mjs` writes them). One JSON line per file:
//! milliseconds for open, first page drawn, text of every page, search,
//! deleting one page, and an incremental save after one edit; and the
//! process's memory once the file is open and at its peak.
//! `scripts/bench/engine-wasm.mjs` measures the same steps on the WebAssembly
//! build, so the two can be read side by side (docs/testing/benchmarks.md).
//!
//! The desktop app draws with PDFium, which is another engine to open and to
//! keep in memory: built with `--features pdfium` and `PDFIUM_LIB_DIR` naming
//! the folder of the library, this is what the installed app runs.
//!
//! usage: bench <file.pdf> [<file.pdf> ...]
//! (one process per file gives each its own peak memory:
//!  `for f in files/*.pdf; do bench "$f"; done`)
use std::time::Instant;

fn ms(since: Instant) -> f64 {
    (since.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0
}

/// One line of this process's memory account, in kilobytes: `VmRSS:` is what
/// it holds now, `VmHWM:` the most it ever held (Linux; 0 elsewhere).
fn memory_kb(field: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            status
                .lines()
                .find(|line| line.starts_with(field))
                .and_then(|line| line.split_whitespace().nth(1)?.parse().ok())
        })
        .unwrap_or(0)
}

fn main() {
    for path in std::env::args().skip(1) {
        let bytes = std::fs::read(&path).expect("the file");
        let size = bytes.len();

        let t = Instant::now();
        let mut doc = warraq_core::Document::open(bytes, None).expect("open");
        let open = ms(t);
        let open_rss = memory_kb("VmRSS:");

        // What the app asks for the moment a file is open (`openDocument` in
        // packages/ui/src/core/host-tauri.ts): how many pages, and each one's size.
        let t = Instant::now();
        let pages = doc.page_count();
        for i in 0..pages {
            doc.page_size(i).expect("size");
        }
        let sizes = ms(t);

        let t = Instant::now();
        let drawn = doc.render_page(0, 1.5).expect("render");
        let first_page = ms(t);
        assert!(drawn.width > 0);

        // The page pictures of Organize pages, one after another.
        let t = Instant::now();
        let thumbs = pages.min(50);
        for i in 0..thumbs {
            doc.render_page(i, 0.25).expect("thumbnail");
        }
        let thumbnails = ms(t);

        let t = Instant::now();
        let mut chars = 0usize;
        for i in 0..pages {
            chars += doc.extract_text(i).map(|text| text.len()).unwrap_or(0);
        }
        let text = ms(t);

        // The word the made-up reports carry on every tenth page.
        let t = Instant::now();
        let hits = doc.search("الميزانية").len();
        let search = ms(t);

        let t = Instant::now();
        doc.call("pages.delete", r#"{"pages":[1]}"#, vec![])
            .expect("delete");
        let delete = ms(t);

        let t = Instant::now();
        let saved = doc.save().expect("save");
        let save = ms(t);

        println!(
            "{{\"engine\":{:?},\"file\":{:?},\"bytes\":{size},\"pages\":{pages},\"openMs\":{open},\"pageSizesMs\":{sizes},\"firstPageMs\":{first_page},\"thumbnails\":{thumbs},\"thumbnailsMs\":{thumbnails},\"textAllMs\":{text},\"chars\":{chars},\"searchMs\":{search},\"hits\":{hits},\"deletePageMs\":{delete},\"saveMs\":{save},\"savedBytes\":{},\"rssAfterOpenKb\":{open_rss},\"peakRssKb\":{}}}",
            if cfg!(feature = "pdfium") { "pdfium+hayro" } else { "hayro" },
            std::path::Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or(""),
            saved.len(),
            memory_kb("VmHWM:")
        );
    }
}
