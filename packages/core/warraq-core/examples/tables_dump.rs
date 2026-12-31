//! What `export.tables` finds on every page of each PDF given, one JSON line
//! a file: `cargo run --release --example tables_dump -- a.pdf b.pdf`.
fn main() {
    for path in std::env::args().skip(1) {
        let bytes = std::fs::read(&path).unwrap();
        let mut pages: Vec<serde_json::Value> = vec![];
        if let Ok(mut doc) = warraq_core::Document::open(bytes, None) {
            for page in 0..doc.page_count() {
                if let Ok(r) = doc.call("export.tables", &format!("{{\"page\":{page}}}"), vec![]) {
                    pages.push(serde_json::from_str(&r.json).unwrap_or_default());
                }
            }
        }
        println!("{}", serde_json::json!({ "path": path, "pages": pages }));
    }
}
