//! What the engine answers about many files, a line to an answer: run it twice
//! in a build with `--features pdfium`, with `PDFIUM_LIB_DIR` naming the
//! library and with it naming nothing, and compare. The first is the computer
//! app, where PDFium draws; the second is a browser. What differs is what a
//! check made in a browser does not see (2027-01-01).
//!
//!     both_engines <out> <font.ttf> <file.pdf>…
use serde_json::{json, Value};
use std::io::Write;
use std::panic::{catch_unwind, AssertUnwindSafe};
use warraq_core::Document;

/// Pages of each file that are asked about.
const PAGES: usize = 2;

fn main() {
    let mut args = std::env::args().skip(1);
    let mut out = std::io::BufWriter::new(
        std::fs::File::create(args.next().expect("where to write")).expect("written"),
    );
    let font = std::fs::read(args.next().expect("a font")).expect("the font");
    std::panic::set_hook(Box::new(|_| {}));
    for path in args {
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        let mut say = |what: &str, answer: String| {
            writeln!(out, "{name}\t{what}\t{answer}").expect("written");
        };
        let tried = catch_unwind(AssertUnwindSafe(|| look(bytes, &font, &mut say)));
        if tried.is_err() {
            say("panic", String::new());
        }
    }
}

/// The page drawn, in a folder of its own where one is asked for, by the
/// line that names it.
fn picture(doc: &Document, page: usize, what: &str, say: &mut dyn FnMut(&str, String)) {
    let Some(dir) = std::env::var_os("BOTH_PICTURES") else {
        return;
    };
    match doc.render_page(page, 1.0) {
        Ok(drawn) => {
            let rgb: Vec<u8> = (drawn.rgba.as_chunks::<4>().0.iter())
                .flat_map(|dot| [dot[0], dot[1], dot[2]])
                .collect();
            let mut file = format!("P6 {} {} 255\n", drawn.width, drawn.height).into_bytes();
            file.extend(&rgb);
            let count = std::fs::read_dir(&dir).map_or(0, |all| all.count());
            let name = format!("{count:04}.ppm");
            std::fs::write(std::path::Path::new(&dir).join(&name), file).expect("written");
            say(what, name);
        }
        Err(e) => say(what, e.to_string()),
    }
}

fn look(bytes: Vec<u8>, font: &[u8], say: &mut dyn FnMut(&str, String)) {
    let open = || Document::open(bytes.clone(), None);
    let mut doc = match open() {
        Ok(doc) => doc,
        Err(e) => return say("open", e.to_string()),
    };
    say("pages", doc.page_count().to_string());
    for page in 0..doc.page_count().min(PAGES) {
        let of = |what: &str| format!("{what} {page}");
        say(&of("size"), format!("{:?}", doc.page_size(page)));
        picture(&doc, page, &of("picture"), say);
        say(&of("text"), format!("{:?}", doc.extract_text(page)));
        say(&of("paragraphs"), format!("{:?}", doc.paragraphs(page)));
        say(&of("fonts"), format!("{:?}", doc.paragraph_fonts(page)));
        say(&of("reach"), format!("{:?}", doc.paragraph_reach(page)));
        let mut ask = |what: &str, op: &str, args: Value| {
            let answer = match doc.call(op, &args.to_string(), vec![]) {
                Ok(reply) => reply.json,
                Err(e) => e.to_string(),
            };
            say(&of(what), answer);
        };
        ask("lines", "export.lines", json!({ "page": page }));
        ask("tables", "export.tables", json!({ "page": page }));
        ask("blanks", "forms.detect", json!({ "pages": [page] }));
        for para in 0..3 {
            let args = json!({ "page": page, "para": para });
            ask(&format!("room of {para},"), "text.room", args);
        }
        let marks = json!({ "query": "ا", "pages": [page] });
        ask("marks", "redact.find", marks);
        let marks = json!({ "query": "e", "pages": [page] });
        ask("latin marks", "redact.find", marks);
    }
    // The longest text of the first page with a word more, as it is read then.
    let Ok(texts) = doc.paragraphs(0) else {
        return;
    };
    let longest = (texts.iter().enumerate()).max_by_key(|(_, p)| p.text.chars().count());
    if let Some((para, text)) = longest {
        let args = json!({ "page": 0, "para": para, "text": format!("{} ok", text.text) });
        let put = doc.call("text.replace", &args.to_string(), vec![font.to_vec()]);
        let put = put.map(|reply| reply.json).map_err(|e| e.to_string());
        say("correct", format!("{put:?}"));
        say("corrected", format!("{:?}", doc.paragraphs(0)));
        let args = json!({ "page": 0 }).to_string();
        let lines = doc.call("export.lines", &args, vec![]);
        let lines = lines.map(|reply| reply.json).map_err(|e| e.to_string());
        say("corrected lines", format!("{lines:?}"));
    }
    if let Ok(mut doc) = open() {
        let args = json!({ "page": 0, "para": 0 }).to_string();
        let gone = doc.call("text.delete", &args, vec![]);
        let gone = gone.map(|reply| reply.json).map_err(|e| e.to_string());
        say("delete", format!("{gone:?}"));
        say("after delete", format!("{:?}", doc.extract_text(0)));
    }
}
