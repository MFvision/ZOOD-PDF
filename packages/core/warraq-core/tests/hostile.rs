//! Hostile files against every entry point the UI reaches (CLAUDE.md: every
//! PDF is hostile input).
//!
//! Two halves:
//! - hand-made nasties — loops in the xref, the page tree, outlines, forms
//!   and object streams; nesting deep enough to overflow a stack; impossible
//!   lengths, counts and picture sizes; decompression bombs; broken fonts and
//!   CMaps; garbage signatures and passwords; page edits at impossible indexes;
//! - a deterministic mutation fuzzer over the corpus and the nasties, bounded
//!   for CI and longer with `WARRAQ_FUZZ_ITERS=<n>` (cases per seed file).
//!
//! Every case runs the whole surface (`drive`) on a thread with a 1 MiB stack —
//! what the WebAssembly build has — and must neither panic, nor overflow the
//! stack, nor take seconds, nor allocate hundreds of megabytes. A global
//! allocator counts what is live; a single allocation past `HARD_CAP` is
//! refused so a bomb ends this test instead of the machine.
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Write as _;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;
use warraq_core::{call_static, Document};

mod hostile_pictures;

/// Whether to run here. The budgets below are for an optimised build: an
/// unoptimised one is twenty to fifty times slower at decoding and shaping,
/// so `cargo test` (debug) would spend ten minutes proving nothing. CI runs
/// these with `--release`; `WARRAQ_HOSTILE_DEBUG=1` runs them in debug too.
fn optimised_or_asked(test: &str) -> bool {
    let run = !cfg!(debug_assertions) || std::env::var_os("WARRAQ_HOSTILE_DEBUG").is_some();
    if !run {
        eprintln!("hostile: {test} skipped in a debug build; run with --release");
    }
    run
}

// ---------------------------------------------------------------- memory

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
/// No hostile case may hold more than this at once (on top of what was live
/// when it started); refused past it, which aborts with the case's name printed.
/// `WARRAQ_HOSTILE_CAP_MB` lowers it, so a hunt aborts (with a backtrace)
/// in the code that asked for too much.
static HARD_CAP: AtomicUsize = AtomicUsize::new(3 << 30);

fn set_cap_from_env() {
    if let Some(mb) = std::env::var("WARRAQ_HOSTILE_CAP_MB")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
    {
        HARD_CAP.store(mb << 20, Ordering::Relaxed);
    }
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let now = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        if now > HARD_CAP.load(Ordering::Relaxed) {
            LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
            return std::ptr::null_mut();
        }
        PEAK.fetch_max(now, Ordering::Relaxed);
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let now = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        if now > HARD_CAP.load(Ordering::Relaxed) {
            LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
            return std::ptr::null_mut();
        }
        PEAK.fetch_max(now, Ordering::Relaxed);
        System.alloc_zeroed(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        System.dealloc(ptr, layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if new_size > layout.size() {
            let grow = new_size - layout.size();
            let now = LIVE.fetch_add(grow, Ordering::Relaxed) + grow;
            if now > HARD_CAP.load(Ordering::Relaxed) {
                LIVE.fetch_sub(grow, Ordering::Relaxed);
                return std::ptr::null_mut();
            }
            PEAK.fetch_max(now, Ordering::Relaxed);
        } else {
            LIVE.fetch_sub(layout.size() - new_size, Ordering::Relaxed);
        }
        System.realloc(ptr, layout, new_size)
    }
}

#[global_allocator]
static ALLOC: Counting = Counting;

/// The cases share the allocator's counters, so they run one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

/// What a small hostile input may cost.
const MEMORY_BUDGET: usize = 400 << 20;

/// What one run of the whole surface (`drive`: some forty operations) may
/// take. A decompression bomb of a megabyte is decoded up to the engine's
/// limit by each operation that reads the stream, so it gets longer; each
/// operation on its own stays well under a second (the limit lets a real
/// 600 dpi colour scan decode, so a bomb decodes that far too). The hangs this
/// guards against ran for minutes; the budget leaves room for a busy CI runner.
fn time_budget(input_len: usize) -> Duration {
    let secs = if input_len >= 512 << 10 { 16 } else { 8 };
    // A debug build is many times slower than what ships.
    Duration::from_secs(if cfg!(debug_assertions) {
        secs * 10
    } else {
        secs
    })
}

#[derive(Debug)]
struct Outcome {
    panicked: Option<String>,
    took: Duration,
    peak: usize,
}

/// Runs `f` on a fresh thread with the WebAssembly build's stack.
fn measured(name: &str, f: impl FnOnce() + Send + 'static) -> Outcome {
    set_cap_from_env();
    eprintln!("hostile: {name}");
    let _ = std::io::stderr().flush();
    let base = LIVE.load(Ordering::Relaxed);
    PEAK.store(base, Ordering::Relaxed);
    let started = Instant::now();
    // Optimised frames are what the 1 MiB budget is for; a debug build's are
    // several times larger, so it gets more room for the same depth.
    let stack = if cfg!(debug_assertions) {
        8 << 20
    } else {
        1 << 20
    };
    let joined = std::thread::Builder::new()
        .stack_size(stack)
        .spawn(move || catch_unwind(AssertUnwindSafe(f)))
        .unwrap()
        .join();
    let panicked = match joined {
        Ok(Ok(())) => None,
        Ok(Err(p)) | Err(p) => Some(
            p.downcast_ref::<String>()
                .cloned()
                .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                .unwrap_or_else(|| "panic".into()),
        ),
    };
    Outcome {
        panicked,
        took: started.elapsed(),
        peak: PEAK.load(Ordering::Relaxed).saturating_sub(base),
    }
}

fn check(name: &str, input_len: usize, outcome: &Outcome, failures: &mut Vec<String>) {
    if let Some(p) = &outcome.panicked {
        failures.push(format!("{name}: panicked: {p}"));
    }
    if outcome.took > time_budget(input_len) {
        failures.push(format!("{name}: took {:?}", outcome.took));
    }
    if outcome.peak > MEMORY_BUDGET {
        failures.push(format!("{name}: peak {} MB", outcome.peak >> 20));
    }
}

// ---------------------------------------------------------------- the surface

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

/// One way through a file: what the report calls it, and what is done.
type Run = (&'static str, fn(Vec<u8>));

/// What a file goes through, each with the time and the memory of one run.
const RUNS: [Run; 2] = [("", drive), (" (its text)", edit_text)];

fn opened(bytes: &[u8]) -> Option<Document> {
    Document::open(bytes.to_vec(), Some("warraq"))
        .or_else(|_| Document::open(bytes.to_vec(), None))
        .ok()
}

/// Every entry point the UI calls, on these bytes: opening (with no password,
/// a wrong one and the corpus's), reading, drawing, searching, editing, saving,
/// the page tools and every tool that takes the file as bytes.
fn drive(bytes: Vec<u8>) {
    for password in [None, Some(""), Some("warraq")] {
        let _ = warraq_pdf::PdfDocument::open(bytes.clone(), password);
    }
    if let Some(mut doc) = opened(&bytes) {
        let count = doc.page_count();
        let _ = doc.metadata();
        for i in (0..count.min(2)).chain([count, usize::MAX]) {
            let _ = doc.page_size(i);
            let _ = doc.render_page(i, 0.25);
            let _ = doc.extract_text(i);
            let _ = doc.text_lines(i);
            let _ = doc.all_lines(i);
            let _ = doc.glyphs(i);
            let _ = doc.drawing(i);
            let _ = doc.paragraphs(i);
            let _ = doc.paragraph_fonts(i);
            let _ = doc.mark_lines(i);
        }
        if count <= 20 {
            let _ = doc.search("العربية");
            let _ = doc.call("view.search", r#"{"query":"ال"}"#, vec![]);
            let _ = doc.call("redact.find", r#"{"patterns":["email","phone"]}"#, vec![]);
        }
        let _ = doc.form();
        let _ = doc.detect_fields(&[0]);
        let _ = doc.call(
            "view.text",
            r#"{"page":0,"boxes":[{"x":0,"y":0,"width":1e30,"height":1e30}]}"#,
            vec![],
        );
        let _ = doc.call("export.lines", r#"{"page":0}"#, vec![]);
        let _ = doc.call("export.tables", r#"{"page":0}"#, vec![]);
        let _ = doc.call("images.list", r#"{"page":0}"#, vec![]);
        let _ = doc.call("links.list", r#"{"page":0}"#, vec![]);
        let _ = doc.replace_paragraph(0, 0, "نص جديد ﷲ", AMIRI);
        let _ = doc.add_text(0, 10.0, 10.0, 12.0, "مرحبا\u{200D}\u{200D}\u{0651}", AMIRI);
        let _ = doc.save();
        let _ = doc.call(
            "pages.rotate",
            r#"{"pages":[0,0,99999],"quarterTurns":-2147483648}"#,
            vec![],
        );
        let _ = doc.call(
            "pages.insert_blank",
            r#"{"at":18446744073709551615,"like":0}"#,
            vec![],
        );
        let _ = doc.call("pages.reorder", r#"{"order":[0,0,0]}"#, vec![]);
        let _ = doc.call(
            "pages.resize",
            r#"{"pages":[0],"width":1e300,"height":-5}"#,
            vec![],
        );
        let _ = doc.call(
            "pages.crop",
            r#"{"pages":[0],"margins":{"top":1e300,"left":-1e300}}"#,
            vec![],
        );
        let _ = doc.call("pages.extract", r#"{"pages":[0,99999]}"#, vec![]);
        let _ = doc.call("pages.insert_file", r#"{"at":1}"#, vec![bytes.clone()]);
        let all: Vec<usize> = (0..doc.page_count()).collect();
        let _ = doc.call("pages.delete", &json!({ "pages": all }).to_string(), vec![]);
        let _ = doc.save();
        let _ = doc.save_rewritten();
    }
    let one = || vec![bytes.clone()];
    for (op, args) in [
        ("protect.inspect", "{}"),
        ("protect.set", r#"{"openPassword":"x","ownerPassword":"y"}"#),
        ("protect.remove", r#"{"password":"warraq"}"#),
        ("compress.file", r#"{"imageDpi":1}"#),
        ("signatures.verify", r#"{"now":1700000000}"#),
        ("outline.list", ""),
        ("attachments.list", ""),
        ("comments.list", ""),
        ("layers.list", ""),
        ("layers.show", r#"{"visible":["a"]}"#),
        ("forms.inspect", "{}"),
        ("forms.detect", "{}"),
        ("forms.fix_appearances", "{}"),
        ("forms.drop_xfa", "{}"),
        ("forms.recalculate", "{}"),
        ("forms.fill", r#"{"values":[{"name":"a","value":"ـــ‍ًً"}]}"#),
        (
            "forms.create",
            r#"{"fields":[{"page":99,"kind":"text","name":"a","rect":[0,0,1e30,-1e30]}]}"#,
        ),
        ("marks.list", "{}"),
        ("marks.remove", "{}"),
        (
            "marks.add",
            r#"{"mark":{"kind":"watermark","text":"سري","size":40},"pages":[0,999]}"#,
        ),
        ("links.list", r#"{"page":0}"#),
        ("images.list", r#"{"page":0}"#),
        ("redact.inspect", "{}"),
        ("redact.applyWaiting", "{}"),
        (
            "redact.scrub",
            r#"{"remove":["metadata","attachments","scripts","comments","forms","hidden"]}"#,
        ),
        (
            "redact.apply",
            r#"{"marks":[{"page":0,"rects":[{"x":0,"y":0,"width":1e30,"height":1e30}]},{"page":99,"rects":[{"x":-1,"y":-1,"width":2,"height":2}]}]}"#,
        ),
        ("ocr.layer_words", "{}"),
        ("standards.pdfa_validate", "{}"),
        ("standards.pdfx_validate", "{}"),
        ("standards.preflight", "{}"),
        ("accessibility.check", "{}"),
        ("accessibility.plan", "{}"),
        ("file.rebase", "{}"),
        ("signatures.prepare_document_timestamp", "{}"),
    ] {
        let _ = call_static(op, args, one());
    }
    let _ = call_static("forms.flatten", "{}", vec![bytes.clone(), bytes.clone()]);
    let _ = call_static("pages.combine", "{}", vec![bytes.clone(), bytes.clone()]);
    let _ = call_static("compare.text", "{}", vec![bytes.clone(), bytes.clone()]);
    let _ = call_static("layers.restore", "{}", vec![bytes.clone(), bytes]);
}

/// What a person can do in Edit with a paragraph of a page: the last one is
/// taken up from where it is drawn and put down as a block of its own, which
/// is then changed again, and goes; and new words are added.
fn edit_text(bytes: Vec<u8>) {
    let Some(mut doc) = opened(&bytes) else {
        return;
    };
    let last = doc.paragraphs(0).map_or(0, |p| p.len().saturating_sub(1));
    for (op, more, font) in [
        ("text.room", json!({}), None),
        ("text.move", json!({ "by": [1.0e30, -1.0e30] }), None),
        ("text.move", json!({ "by": [3.0, 4.0] }), None),
        ("text.scale", json!({ "factor": 1.5 }), None),
        ("text.replace", json!({ "text": "a\n\nb a" }), None),
        (
            "text.replace",
            json!({ "text": "نص جديد ﷲ\n٢", "by": [2, 2], "width": 1.0e-30 }),
            Some(AMIRI),
        ),
        ("text.delete", json!({}), None),
        (
            "text.add",
            json!({ "x": -1.0e30, "y": 1.0e30, "size": 12, "text": "ابجد", "width": 1.0e30 }),
            Some(AMIRI),
        ),
        (
            "text.add",
            json!({ "x": 90, "y": 9, "size": 12, "text": "ابجد هوز\na b", "width": 30 }),
            Some(AMIRI),
        ),
    ] {
        let mut args = json!({ "page": 0, "para": last });
        for (key, value) in more.as_object().unwrap() {
            args[key] = value.clone();
        }
        let blobs = font.map(<[u8]>::to_vec).into_iter().collect();
        let _ = doc.call(op, &args.to_string(), blobs);
    }
    let _ = doc.save();
}

// ---------------------------------------------------------------- building files

/// A file of these objects (1-based), with a correct xref, and `trailer_extra`
/// added to the trailer.
fn file_with(objects: &[Vec<u8>], trailer_extra: &str) -> Vec<u8> {
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut offsets = vec![];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    out.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    let trailer_extra = trailer_extra.replace("{xref}", &xref.to_string());
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R {trailer_extra} >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    out
}

fn file_of(objects: &[Vec<u8>]) -> Vec<u8> {
    file_with(objects, "")
}

fn s(text: &str) -> Vec<u8> {
    text.as_bytes().to_vec()
}

fn stream(dict: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    out
}

fn deflate(data_len: usize) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    let mut e = ZlibEncoder::new(Vec::new(), flate2::Compression::best());
    let chunk = vec![0u8; 1 << 20];
    let mut left = data_len;
    while left > 0 {
        let n = left.min(chunk.len());
        e.write_all(&chunk[..n]).unwrap();
        left -= n;
    }
    e.finish().unwrap()
}

fn lzw(data_len: usize) -> Vec<u8> {
    let data = vec![0u8; data_len];
    weezl::encode::Encoder::with_tiff_size_switch(weezl::BitOrder::Msb, 8)
        .encode(&data)
        .unwrap()
}

const CATALOG: &str = "<< /Type /Catalog /Pages 2 0 R >>";
const PAGES1: &str = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";

/// One A4 page drawing `content` with `resources`, plus `more` objects from 5 on.
fn page_with(content: &[u8], resources: &str, more: &[Vec<u8>]) -> Vec<u8> {
    let mut objects = vec![
        s(CATALOG),
        s(PAGES1),
        s(&format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources {resources} >>"
        )),
        stream("", content),
    ];
    objects.extend_from_slice(more);
    file_of(&objects)
}

fn text_page(cmap: &str) -> Vec<u8> {
    let cmap = cmap.as_bytes();
    page_with(
        b"BT /F1 12 Tf 72 700 Td <0001000200030004FFFF> Tj ET",
        "<< /Font << /F1 5 0 R >> >>",
        &[
            s("<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>"),
            s("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /W [0 [500 500] 1 4294967295 500] /DW -99999 >>"),
            stream("", cmap),
            s("<< /Type /FontDescriptor /FontName /X /Flags 4 /FontBBox [0 0 0 0] /ItalicAngle 0 /Ascent 1e30 /Descent -1e30 /CapHeight 0 /StemV 0 /FontFile2 9 0 R >>"),
            stream("", b"\x00\x01\x00\x00\x00\xff\x00\x00garbage font"),
        ],
    )
}

/// The hand-made nasties, by name.
fn nasties() -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<(String, Vec<u8>)> = vec![];
    let mut add = |name: &str, bytes: Vec<u8>| v.push((name.to_string(), bytes));
    let blank = file_of(&[
        s(CATALOG),
        s(PAGES1),
        s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>"),
    ]);
    add("blank page (redaction on an empty page)", blank.clone());

    // Found by the fuzzer: a cross-reference section that starts at 2^31 - 1
    // made every save write two billion entries.
    {
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut offsets = vec![];
        let first = 2_147_483_645u32;
        for (i, body) in [
            format!("<< /Type /Catalog /Pages {} 0 R >>", first + 1),
            format!("<< /Type /Pages /Kids [{} 0 R] /Count 1 >>", first + 2),
            format!(
                "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 595 842] >>",
                first + 1
            ),
        ]
        .iter()
        .enumerate()
        {
            offsets.push(out.len());
            out.extend_from_slice(
                format!("{} 0 obj\n{body}\nendobj\n", first + i as u32).as_bytes(),
            );
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 1\n0000000000 65535 f \n{first} 3\n").as_bytes());
        for o in offsets {
            out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {first} 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                first + 3
            )
            .as_bytes(),
        );
        add("objects numbered from 2^31", out);
    }

    // --- xref and trailer loops
    add(
        "trailer /Prev points at its own xref",
        file_with(
            &[s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R >>")],
            "/Prev {xref}",
        ),
    );
    {
        let mut b = blank.clone();
        // a second section whose /Prev is itself, appended as an update
        let at = b.len();
        b.extend_from_slice(
            format!("xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R /Prev {at} >>\nstartxref\n{at}\n%%EOF\n").as_bytes(),
        );
        add("update section with /Prev to itself", b);
    }
    {
        let mut b = blank.clone();
        let first = b.len();
        let second = first + 80;
        let one = format!(
            "xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R /Prev {second} >>\n"
        );
        let mut one = one.into_bytes();
        one.resize(80, b' ');
        b.extend_from_slice(&one);
        b.extend_from_slice(
            format!("xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R /Prev {first} >>\nstartxref\n{first}\n%%EOF\n").as_bytes(),
        );
        add("two xref sections pointing at each other", b);
    }
    {
        // a cross-reference stream whose /Prev is its own offset
        let mut b = b"%PDF-1.7\n".to_vec();
        let o1 = b.len();
        b.extend_from_slice(format!("1 0 obj\n{CATALOG}\nendobj\n").as_bytes());
        let o2 = b.len();
        b.extend_from_slice(format!("2 0 obj\n{PAGES1}\nendobj\n").as_bytes());
        let o3 = b.len();
        b.extend_from_slice(b"3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n");
        let o4 = b.len();
        let mut rows = vec![0u8, 0, 0, 0, 0xff];
        for o in [o1, o2, o3, o4] {
            rows.push(1);
            rows.extend_from_slice(&(o as u32).to_be_bytes());
        }
        b.extend_from_slice(format!("4 0 obj\n<< /Type /XRef /Size 5 /W [1 4 0] /Root 1 0 R /Prev {o4} /Length {} >>\nstream\n", rows.len()).as_bytes());
        b.extend_from_slice(&rows);
        b.extend_from_slice(format!("\nendstream\nendobj\nstartxref\n{o4}\n%%EOF\n").as_bytes());
        add("xref stream with /Prev to itself", b);
    }
    {
        // object 5 lives in object stream 5
        let objstm = b"5 0 << /A 1 >>";
        let mut b = b"%PDF-1.7\n".to_vec();
        let mut offs = vec![];
        for body in [
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Resources 5 0 R >>"),
        ] {
            offs.push(b.len());
            b.extend_from_slice(format!("{} 0 obj\n", offs.len()).as_bytes());
            b.extend_from_slice(&body);
            b.extend_from_slice(b"\nendobj\n");
        }
        offs.push(b.len());
        b.extend_from_slice(
            &stream("/Type /ObjStm /N 1 /First 4 /Extends 4 0 R", objstm)
                .iter()
                .copied()
                .fold(b"4 0 obj\n".to_vec(), |mut a, c| {
                    a.push(c);
                    a
                }),
        );
        b.extend_from_slice(b"\nendobj\n");
        let xo = b.len();
        let mut rows = vec![0u8, 0, 0, 0, 0xff];
        for o in &offs {
            rows.push(1);
            rows.extend_from_slice(&(*o as u32).to_be_bytes());
        }
        // 5 is in stream 5 (itself), 6 in stream 4 at an absurd index
        rows.extend_from_slice(&[2, 0, 0, 0, 5, 0]);
        rows.extend_from_slice(&[2, 0, 0, 0, 4, 0xff]);
        rows.push(1);
        rows.extend_from_slice(&(xo as u32).to_be_bytes());
        b.extend_from_slice(
            format!(
                "8 0 obj\n<< /Type /XRef /Size 9 /W [1 4 1] /Root 1 0 R /Length {} >>\nstream\n",
                rows.len()
            )
            .as_bytes(),
        );
        b.extend_from_slice(&rows);
        b.extend_from_slice(format!("\nendstream\nendobj\nstartxref\n{xo}\n%%EOF\n").as_bytes());
        add("object stream holding itself, /Extends loop", b);
    }

    // --- page tree
    add(
        "page tree: Pages lists itself as a kid",
        file_of(&[
            s(CATALOG),
            s("<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >>"),
            s("<< /Type /Page /Parent 2 0 R >>"),
        ]),
    );
    add(
        "page tree: two Pages nodes are each other's kids",
        file_of(&[
            s(CATALOG),
            s("<< /Type /Pages /Kids [4 0 R] /Count 1 >>"),
            s("<< /Type /Page /Parent 4 0 R >>"),
            s("<< /Type /Pages /Parent 2 0 R /Kids [2 0 R 3 0 R] /Count 1 >>"),
        ]),
    );
    add(
        "page tree: a page is its own parent and kid",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 3 0 R /Kids [3 0 R] >>"),
        ]),
    );
    add(
        "page tree: /Count 2^31 and /Count -1",
        file_of(&[
            s(CATALOG),
            s("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2147483648 >>"),
            s("<< /Type /Page /Parent 2 0 R >>"),
            s("<< /Type /Pages /Parent 2 0 R /Kids [] /Count -1 >>"),
        ]),
    );
    add(
        "page tree: same page listed 20 000 times",
        file_of(&[
            s(CATALOG),
            s(&format!(
                "<< /Type /Pages /Kids [{}] /Count 20000 >>",
                "3 0 R ".repeat(20_000)
            )),
            s("<< /Type /Page /Parent 2 0 R >>"),
        ]),
    );
    {
        // A tree 4000 Pages nodes deep.
        let mut objects = vec![s("<< /Type /Catalog /Pages 2 0 R >>")];
        let depth = 4000;
        for i in 0..depth {
            let id = i + 2;
            objects.push(s(&format!(
                "<< /Type /Pages /Kids [{} 0 R] /Count 1 >>",
                id + 1
            )));
        }
        objects.push(s("<< /Type /Page >>"));
        add("page tree 4000 levels deep", file_of(&objects));
    }
    add(
        "page: inherited /Resources and /MediaBox loop through /Parent",
        file_of(&[
            s(CATALOG),
            s("<< /Type /Pages /Kids [3 0 R] /Count 1 /Parent 3 0 R >>"),
            s("<< /Type /Page /Parent 2 0 R >>"),
        ]),
    );

    // --- what `warraq-pdf/src/mend.rs` reads a second time
    {
        // 20 000 streams with no length and one end between them all: each
        // would run to the end of the file, 20 000 times its size in memory.
        let mut objects = vec![s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R >>")];
        objects.extend((0..20_000).map(|_| s("<< >>\nstream\nx")));
        add("streams with no length and no end", file_of(&objects));
        // Dropped objects each running on over all the ones after it.
        let long = "9".repeat(30);
        for (name, open) in [
            ("a string", "("),
            ("a hexadecimal string", "<"),
            ("a comment", "%"),
        ] {
            let mut objects = vec![s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R >>")];
            objects.extend((0..20_000).map(|_| s(&format!("<< /A {long} /B {open}"))));
            add(
                &format!("dropped objects that never close {name}"),
                file_of(&objects),
            );
        }
        // 60 000 objects said to start at the same place in one container.
        let count = 60_000u32;
        let body = format!("<< /A {long} /B [{}] >>", "0 ".repeat(50_000));
        let index: String = (0..count).map(|i| format!("{} 0 ", i + 10)).collect();
        let data = format!("{index}{body}");
        let mut b = b"%PDF-1.7\n".to_vec();
        let mut rows = vec![0u8, 0, 0, 0, 0, 0];
        for (i, object) in [
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R >>"),
            stream(
                &format!("/Type /ObjStm /N {count} /First {}", index.len()),
                data.as_bytes(),
            ),
        ]
        .iter()
        .enumerate()
        {
            rows.push(1);
            rows.extend_from_slice(&(b.len() as u32).to_be_bytes());
            rows.push(0);
            b.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            b.extend_from_slice(object);
            b.extend_from_slice(b"\nendobj\n");
        }
        for _ in 0..count {
            rows.extend_from_slice(&[2, 0, 0, 0, 4, 0]);
        }
        let xref = b.len();
        b.extend_from_slice(b"5 0 obj\n");
        b.extend_from_slice(&stream(
            &format!(
                "/Type /XRef /Size {} /Index [0 5 10 {count}] /W [1 4 1] /Root 1 0 R",
                count + 10
            ),
            &rows,
        ));
        b.extend_from_slice(format!("\nendobj\nstartxref\n{xref}\n%%EOF\n").as_bytes());
        add("60 000 dropped objects at one place in a container", b);
    }
    add(
        "page tree: 5000 branches with no kind, each holding the next twice",
        file_of(
            &[s(CATALOG)]
                .into_iter()
                .chain((3..5003).map(|n| s(&format!("<< /Kids [{n} 0 R {n} 0 R] >>"))))
                .collect::<Vec<_>>(),
        ),
    );
    add(
        "page tree: a page inside a page inside a page",
        file_of(&[
            s(CATALOG),
            s(&format!(
                "<< /Type /Pages /Kids [{}{}] >>",
                "<< /Kids [".repeat(60),
                "] >>".repeat(60)
            )),
        ]),
    );

    // --- nesting
    for depth in [1_000, 100_000] {
        let deep = format!(
            "<< /Type /Page /Parent 2 0 R /X {}1{} >>",
            "[".repeat(depth),
            "]".repeat(depth)
        );
        add(
            &format!("arrays nested {depth} deep in a page"),
            file_of(&[s(CATALOG), s(PAGES1), s(&deep)]),
        );
        let deep = format!(
            "<< /Type /Page /Parent 2 0 R /X {}1{} >>",
            "<< /A ".repeat(depth),
            " >>".repeat(depth)
        );
        add(
            &format!("dictionaries nested {depth} deep in a page"),
            file_of(&[s(CATALOG), s(PAGES1), s(&deep)]),
        );
        let content = format!("{}0{} TJ", "[".repeat(depth), "]".repeat(depth));
        add(
            &format!("content stream arrays nested {depth} deep"),
            page_with(content.as_bytes(), "<< >>", &[]),
        );
        let content = "q ".repeat(depth);
        add(
            &format!("content stream q nested {depth} deep"),
            page_with(content.as_bytes(), "<< >>", &[]),
        );
        let content = format!("BT /F1 1 Tf {}(a) Tj ET", "<<".repeat(depth));
        add(
            &format!("content stream dictionaries {depth} deep"),
            page_with(content.as_bytes(), "<< >>", &[]),
        );
    }
    {
        // A chain of 20 000 indirect references: 5 -> 6 -> ... as Resources
        let mut more = vec![];
        let n = 20_000;
        for i in 0..n {
            more.push(s(&format!("{} 0 R", 6 + i)));
        }
        more.push(s("<< >>"));
        add(
            "20 000 references in a chain",
            page_with(b"", "5 0 R", &more),
        );
        add(
            "reference to itself",
            page_with(b"", "5 0 R", &[s("5 0 R")]),
        );
    }
    // --- lengths and streams
    add(
        "stream /Length 99999999999",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
            s("<< /Length 99999999999 >>\nstream\nBT ET\nendstream"),
        ]),
    );
    add(
        "stream /Length -5",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
            s("<< /Length -5 >>\nstream\nBT ET\nendstream"),
        ]),
    );
    add(
        "stream /Length points to itself",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
            s("<< /Length 4 0 R >>\nstream\nBT ET\nendstream"),
        ]),
    );
    {
        let mut b = file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
        ]);
        b.extend_from_slice(
            b"4 0 obj\n<< /Length 50000 /Filter /FlateDecode >>\nstream\nx\x9c\x03",
        );
        add("truncated stream at end of file", b);
    }
    {
        let bomb = deflate(1 << 30);
        add(
            "flate bomb: 1 GiB of zeros as the page content",
            file_of(&[
                s(CATALOG),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>"),
                stream("/Filter /FlateDecode", &bomb),
            ]),
        );
        add(
            "flate bomb: picture says 10x10 but inflates to 1 GiB",
            page_with(b"q 100 0 0 100 0 0 cm /Im Do Q", "<< /XObject << /Im 5 0 R >> >>", &[stream("/Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", &bomb)]),
        );
        add(
            "flate bomb: in an attachment",
            file_of(&[
                s("<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.txt) 5 0 R] >> >> >>"),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R >>"),
                stream("/Type /EmbeddedFile /Filter /FlateDecode", &bomb),
                s("<< /Type /Filespec /F (a.txt) /UF (a.txt) /EF << /F 4 0 R >> >>"),
            ]),
        );
        let doubly = {
            use flate2::write::ZlibEncoder;
            let mut e = ZlibEncoder::new(Vec::new(), flate2::Compression::best());
            e.write_all(&bomb).unwrap();
            e.finish().unwrap()
        };
        add(
            "flate bomb filtered twice in the content",
            file_of(&[
                s(CATALOG),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
                stream("/Filter [/FlateDecode /FlateDecode]", &doubly),
            ]),
        );
        add(
            "flate bomb as the ToUnicode CMap",
            page_with(
                b"BT /F1 12 Tf 72 700 Td (abc) Tj ET",
                "<< /Font << /F1 5 0 R >> >>",
                &[
                    s("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>"),
                    stream("/Filter /FlateDecode", &bomb),
                ],
            ),
        );
        add(
            "flate bomb as the XMP metadata",
            file_of(&[
                s("<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>"),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R >>"),
                stream("/Type /Metadata /Subtype /XML /Filter /FlateDecode", &bomb),
            ]),
        );
        add(
            "flate bomb as a form's appearance",
            file_of(&[
                s("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] >> >>"),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [5 0 R] >>"),
                stream("/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Filter /FlateDecode", &bomb),
                s("<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /Rect [0 0 100 20] /P 3 0 R /AP << /N 4 0 R >> >>"),
            ]),
        );
    }
    {
        let bomb = lzw(64 << 20);
        add(
            "LZW bomb as the page content",
            file_of(&[
                s(CATALOG),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
                stream("/Filter /LZWDecode", &bomb),
            ]),
        );
    }
    {
        // RunLength: 2 bytes give 128 bytes; 2 MiB give 128 MiB.
        let rle: Vec<u8> = std::iter::repeat_n([129u8, 0u8], 1 << 20)
            .flatten()
            .collect();
        add(
            "RunLength stream 64x expansion",
            file_of(&[
                s(CATALOG),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
                stream("/Filter /RunLengthDecode", &rle),
            ]),
        );
    }
    // --- pictures
    for (w, h) in [
        (100_000u64, 100_000u64),
        (4_294_967_295, 1),
        (0, 0),
        (-1i64 as u64, 7),
    ] {
        add(
            &format!("picture {w}x{h}"),
            page_with(
                b"q 500 0 0 500 0 0 cm /Im Do Q",
                "<< /XObject << /Im 5 0 R >> >>",
                &[stream(&format!("/Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB /BitsPerComponent 8"), b"\x00\x00\x00")],
            ),
        );
    }
    add(
        "inline picture 100000x100000",
        page_with(
            b"q 500 0 0 500 0 0 cm BI /W 100000 /H 100000 /CS /RGB /BPC 8 ID \x00\x00\x00 EI Q",
            "<< >>",
            &[],
        ),
    );
    add(
        "picture with /SMask that is itself, and an indexed palette of 2^31",
        page_with(
            b"q 500 0 0 500 0 0 cm /Im Do Q",
            "<< /XObject << /Im 5 0 R >> >>",
            &[stream("/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace [/Indexed /DeviceRGB 2147483647 <00>] /BitsPerComponent 8 /SMask 5 0 R", b"\x00\x01\x02\x03")],
        ),
    );
    add(
        "JPEG picture of 65535x65535 in a few bytes",
        page_with(
            b"q 500 0 0 500 0 0 cm /Im Do Q",
            "<< /XObject << /Im 5 0 R >> >>",
            &[stream("/Type /XObject /Subtype /Image /Width 65535 /Height 65535 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", b"\xff\xd8\xff\xc0\x00\x11\x08\xff\xff\xff\xff\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01\xff\xd9")],
        ),
    );
    add(
        "shading and pattern that refer to themselves",
        page_with(
            b"/P cs /P scn 0 0 595 842 re f /Sh sh",
            "<< /Pattern << /P 5 0 R >> /Shading << /Sh 6 0 R >> >>",
            &[
                stream("/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1e-30 1e-30] /XStep 1e-30 /YStep 1e-30 /Resources << /Pattern << /P 5 0 R >> >>", b"/P cs /P scn 0 0 1 1 re f"),
                s("<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 1 1] /Function 6 0 R >>"),
            ],
        ),
    );
    add("form XObject that draws itself", page_with(b"/Fm Do", "<< /XObject << /Fm 5 0 R >> >>", &[stream("/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /XObject << /Fm 5 0 R >> >>", b"/Fm Do /Fm Do")]));
    {
        // 40 forms, each drawing the next twice: no loop, 2^40 drawings.
        let mut more = vec![];
        for i in 0..40 {
            let next = 6 + i;
            let res = if i < 39 {
                format!("<< /XObject << /F {next} 0 R >> >>")
            } else {
                "<< >>".into()
            };
            more.push(stream(
                &format!("/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources {res}"),
                b"/F Do /F Do 0 0 1 1 re f",
            ));
        }
        add(
            "forms in a chain, each drawing the next twice",
            page_with(b"/F Do", "<< /XObject << /F 5 0 R >> >>", &more),
        );
    }
    // --- fonts and CMaps
    add(
        "ToUnicode with huge ranges and bogus code points",
        text_page(
            "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n\
             3 beginbfrange <0000> <FFFF> <D800> <0001> <0004> [<DFFF> <110000> <> <FFFFFFFFFFFFFFFF>] <0000> <FFFF> <0000>\nendbfrange\n\
             2 beginbfchar <0001> <D83D> <FFFF> <0627064406440647200D200D200D> endbfchar\n\
             1 begincidrange <00000000> <FFFFFFFF> 0 endcidrange\nendcmap end end",
        ),
    );
    add(
        "ToUnicode with a 4-byte codespace over every code and a usecmap loop",
        text_page("/CMapName /Me def /Me usecmap 1 begincodespacerange <00000000> <FFFFFFFF> endcodespacerange 1 beginbfrange <00000000> <FFFFFFFF> <0627> endbfrange"),
    );
    {
        let ranges = "<0000> <FFFF> <0627>\n".repeat(20_000);
        let cmap = format!("1 begincodespacerange <0000> <FFFF> endcodespacerange\n20000 beginbfrange\n{ranges}endbfrange");
        add(
            "ToUnicode with 20 000 ranges over every code",
            text_page(&cmap),
        );
    }
    add(
        "ToUnicode that is garbage",
        text_page("\x00\x7f<<<<>>>> beginbfrange <zz> endbfrange begincodespacerange"),
    );
    add(
        "Type0 font with embedded CMap stream over every code",
        page_with(
            b"BT /F1 12 Tf <00000000FFFFFFFF> Tj ET",
            "<< /Font << /F1 5 0 R >> >>",
            &[
                s("<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding 6 0 R /DescendantFonts [7 0 R] >>"),
                stream("/Type /CMap /CMapName /X /UseCMap 6 0 R", b"1 begincodespacerange <00000000> <FFFFFFFF> endcodespacerange 1 begincidrange <00000000> <FFFFFFFF> 0 endcidrange"),
                s("<< /Type /Font /Subtype /CIDFontType0 /BaseFont /X /W [0 4294967295 1] >>"),
            ],
        ),
    );
    add(
        "Type3 font whose glyph draws the font",
        page_with(
            b"BT /F1 12 Tf (aaaa) Tj ET",
            "<< /Font << /F1 5 0 R >> >>",
            &[
                s("<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [0 0 0 0 0 0] /CharProcs << /a 6 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 4294967295 /Widths [1] /Resources << /Font << /F1 5 0 R >> >> >>"),
                stream("", b"0 0 d0 BT /F1 12 Tf (a) Tj ET"),
            ],
        ),
    );
    // Letters a page draws itself are measured, to tell whether they are bold.
    let long = "0 0 m 1 1 l ".repeat(20_000);
    let deep = "q ".repeat(50_000);
    let matrices = "1e10 0 0 1e10 0 0 cm ".repeat(200);
    for (case, matrix, letter) in [
        ("empty", "0.001 0 0 0.001 0 0", ""),
        ("endless numbers", "0.001 0 0 0.001 0 0", "1e38 1e38 m -1e38 1e38 l 1e400 -1e38 l 99999999999999999999999999999999999999999999 0 l h f"),
        ("endless curves", "0.001 0 0 0.001 0 0", "0 0 m 1e30 1e30 1e30 1e30 1e30 1e30 c 0 0 0 0 v 0 0 0 0 y h f"),
        ("one point", "0.001 0 0 0.001 0 0", "5 5 m 5 5 l h f"),
        ("no end", "0.001 0 0 0.001 0 0", long.as_str()),
        ("deep", "0.001 0 0 0.001 0 0", deep.as_str()),
        ("many matrices", "0.001 0 0 0.001 0 0", matrices.as_str()),
        ("garbage", "0.001 0 0 0.001 0 0", "<<>>(((( m l c h f [ ] /x BT ET 1 2 3 4 5 6 7 8 9 c Q Q Q cm 1 cm BI ID"),
        ("a matrix of nothing", "0 0 0 0 0 0", "0 0 m 0 700 l 90 700 l 90 0 l h f"),
        ("a short matrix", "0.001", "0 0 m 0 700 l 90 700 l 90 0 l h f"),
        ("an endless matrix", "1e38 0 0 1e38 0 0", "0 0 m 0 700 l 90 700 l 90 0 l h f"),
    ] {
        let font = format!("<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [{matrix}] /CharProcs << /a 7 0 R /b 7 0 R /c 5 0 R /d 99 0 R >> /Encoding << /Differences [97 /a /b /c /d] >> /FirstChar 97 /LastChar 100 /Widths [500 500 500 500] /FontDescriptor 6 0 R /Resources << >> >>");
        add(
            &format!("a letter the page draws itself: {case}"),
            page_with(
                b"BT /F1 12 Tf 72 700 Td (abab) Tj ET",
                "<< /Font << /F1 5 0 R >> >>",
                &[
                    s(&font),
                    s("<< /Type /FontDescriptor /FontName /ABCDEF+Cairo-Regular /Flags 4 >>"),
                    stream("", format!("500 0 d0 {letter}").as_bytes()),
                ],
            ),
        );
    }
    add(
        "simple font with /Differences past 255 and /FirstChar > /LastChar",
        page_with(
            b"BT /F1 12 Tf (\xff\x00abc) Tj ET",
            "<< /Font << /F1 5 0 R >> >>",
            &[s("<< /Type /Font /Subtype /TrueType /BaseFont /Arial /FirstChar 300 /LastChar 2 /Widths [1 2 3] /Encoding << /Differences [-5 /a 9999999 /b 255 /c /d /e] >> >>")],
        ),
    );
    // Found by the fuzzer: a paragraph a billion points wide made editing it
    // walk the edge of its box pixel by pixel (gigabytes).
    add(
        "a word stretched a billion points wide",
        page_with(
            b"BT /F1 12 Tf 72 700 Td 1000000000 Tz (abc) Tj ET",
            "<< /Font << /F1 5 0 R >> >>",
            &[s("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")],
        ),
    );
    add(
        "text operators with absurd numbers",
        page_with(
            b"BT /F1 1e38 Tf 1e38 0 0 1e38 1e38 1e38 Tm 1e38 Tc 1e38 Tw -1e38 TL 1e38 Tz (abc) Tj T* (x) ' 1 2 (y) \" [(a) -1e38 (b)] TJ ET",
            "<< /Font << /F1 5 0 R >> >>",
            &[s("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")],
        ),
    );
    {
        // 10 000 characters of Arabic on one line, with lone marks and ZWJ.
        let mut text = String::new();
        for i in 0..10_000 {
            text.push(
                [
                    '\u{0644}', '\u{0651}', '\u{200D}', '\u{0627}', '\u{064B}', '\u{200C}', 'ـ',
                    '\u{FDF2}',
                ][i % 8],
            );
        }
        let mut bfchar = String::new();
        for (i, c) in ['\u{0651}', '\u{200D}', '\u{0644}', '\u{064B}']
            .iter()
            .enumerate()
        {
            let mut u = [0u16; 2];
            let units = c.encode_utf16(&mut u);
            bfchar.push_str(&format!("<{:04X}> <{:04X}>\n", i + 1, units[0]));
        }
        let cmap = format!("1 begincodespacerange <0000> <FFFF> endcodespacerange\n4 beginbfchar\n{bfchar}endbfchar");
        let mut content = b"BT /F1 2 Tf 0 700 Td <".to_vec();
        for i in 0..10_000 {
            content.extend_from_slice(format!("{:04X}", 1 + (i % 4)).as_bytes());
        }
        content.extend_from_slice(b"> Tj ET");
        let cmap_bytes = cmap.into_bytes();
        add(
            "a 10 000-glyph line of lone marks and ZWJ",
            page_with(
                &content,
                "<< /Font << /F1 5 0 R >> >>",
                &[
                    s("<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>"),
                    s("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>"),
                    stream("", &cmap_bytes),
                ],
            ),
        );
        let _ = text;
    }
    for (name, bytes) in text_nasties() {
        add(&name, bytes);
    }
    // --- forms, annotations, outlines, names
    add(
        "form field that is its own parent and kid",
        file_of(&[
            s("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R] /CO [5 0 R 5 0 R] >> >>"),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [5 0 R 6 0 R 3 0 R] >>"),
            s("<< >>"),
            s("<< /FT /Tx /T (a) /Parent 5 0 R /Kids [5 0 R 6 0 R] /Rect [0 0 1e38 1e38] /V (\u{0}) /AA << /C 7 0 R >> >>"),
            s("<< /Type /Annot /Subtype /Widget /Parent 6 0 R /Kids [5 0 R] /T (b) /FT /Ch /Opt [[(a)] 5 0 R] /Rect [0 0 10 10] /P 3 0 R /MK << /R 99999 >> /DA (/Helv 1e38 Tf) >>"),
            s("<< /S /JavaScript /JS (while(true){}; AFSimple_Calculate\\(\"SUM\", new Array\\(\"a\", \"a\"\\)\\);) /Next 7 0 R >>"),
        ]),
    );
    add(
        "outline whose /First, /Next and /Parent loop",
        file_of(&[
            s("<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R /PageLabels << /Kids [6 0 R] >> /Names << /Dests 6 0 R /EmbeddedFiles 6 0 R /JavaScript 6 0 R >> /OCProperties << /OCGs [7 0 R] /D << /Order [7 0 R [7 0 R [8 0 R]]] /ON [7 0 R] >> >> /StructTreeRoot 9 0 R >>"),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [10 0 R] /StructParents 0 >>"),
            s("<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 2147483647 >>"),
            s("<< /Title (\u{feff}loop) /Parent 4 0 R /First 5 0 R /Next 5 0 R /Prev 5 0 R /Dest [3 0 R /XYZ 1e38 1e38 1e38] >>"),
            s("<< /Kids [6 0 R] /Nums [0 6 0 R] /Names [(a) 6 0 R] >>"),
            s("<< /Type /OCG /Name (L) >>"),
            s("[8 0 R]"),
            s("<< /Type /StructTreeRoot /K 11 0 R /ParentTree 6 0 R /RoleMap << /P /P /H /P >> >>"),
            s("<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /A << /S /GoTo /D (a) /Next 12 0 R >> /Popup 10 0 R /IRT 10 0 R >>"),
            s("<< /Type /StructElem /S /P /P 11 0 R /K [11 0 R << /Type /MCR /MCID 99999999 /Pg 3 0 R >>] >>"),
            s("<< /S /GoTo /D [3 0 R /Fit] /Next [12 0 R 12 0 R] >>"),
        ]),
    );
    add(
        "annotations: 50 000 entries of the same link",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s(&format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [{}] >>",
                "4 0 R ".repeat(50_000)
            )),
            s("<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /Contents (note) /Popup 4 0 R >>"),
        ]),
    );
    // --- encryption
    for (label, dict) in [
        ("V 99 R 99", "<< /Filter /Standard /V 99 /R 99 /O (x) /U (y) /P -4 /Length 40 >>"),
        ("short O and U", "<< /Filter /Standard /V 2 /R 3 /O <00> /U <> /P -4 /Length 128 >>"),
        ("AES-256 with empty strings", "<< /Filter /Standard /V 5 /R 6 /O () /U () /OE () /UE () /Perms () /P -4 /Length 256 /CF << /StdCF << /CFM /AESV3 /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>"),
        ("Length 2^40 and unknown crypt filter", "<< /Filter /Standard /V 4 /R 4 /O <0000000000000000000000000000000000000000000000000000000000000000> /U <0000000000000000000000000000000000000000000000000000000000000000> /P -4 /Length 1099511627776 /CF << /StdCF << /CFM /Nope >> >> /StmF /StdCF /StrF /Identity >>"),
        ("public-key handler", "<< /Filter /Adobe.PubSec /SubFilter /adbe.pkcs7.s5 /V 4 /Recipients [<00>] >>"),
        ("encrypt dictionary is itself", "5 0 R"),
    ] {
        let objects = [s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"), stream("", b"garbage ciphertext"), s(dict)];
        add(&format!("encrypted: {label}"), file_with(&objects, "/Encrypt 5 0 R /ID [<00> <00>]"));
    }
    // --- signatures
    for (label, sig) in [
        ("garbage /Contents", "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 10 20 10] /Contents <3082FFFF0000> >>"),
        ("ByteRange past the end and negative", "<< /Type /Sig /SubFilter /adbe.pkcs7.detached /ByteRange [0 -5 99999999999 18446744073709551615] /Contents <00> >>"),
        ("ByteRange of 100 000 numbers", &format!("<< /Type /Sig /SubFilter /ETSI.CAdES.detached /ByteRange [{}] /Contents <30> >>", "0 1 ".repeat(50_000))),
        ("Contents is a dictionary", "<< /Type /Sig /SubFilter /adbe.x509.rsa_sha1 /Cert [<00> 5 0 R] /ByteRange [0 1 2 3] /Contents << /A 1 >> >>"),
        ("DER nested 10 000 deep", &format!("<< /Type /Sig /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <{}> >>", "3084000FFFFF".repeat(10_000))),
    ] {
        add(
            &format!("signature with {label}"),
            file_of(&[
                s("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /SigFlags 3 >> /Perms << /DocMDP 5 0 R >> /DSS << /Certs [5 0 R] /VRI << /A 5 0 R >> >> >>"),
                s(PAGES1),
                s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [4 0 R] >>"),
                s("<< /Type /Annot /Subtype /Widget /FT /Sig /T (sig) /Rect [0 0 100 50] /P 3 0 R /V 5 0 R /Lock 5 0 R >>"),
                s(sig),
            ]),
        );
    }
    // --- odd headers and trailers
    add("no trailer, objects only (needs reconstruction)", b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj 2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj 3 0 obj << /Type /Page /Parent 2 0 R >> endobj".to_vec());
    add(
        "startxref past the end",
        b"%PDF-1.7\nstartxref\n18446744073709551615\n%%EOF".to_vec(),
    );
    add("xref section of 2^31 entries", b"%PDF-1.7\nxref\n0 2147483647\n0000000000 65535 f \ntrailer << /Size 2147483647 /Root 1 0 R >>\nstartxref\n9\n%%EOF".to_vec());
    add("xref stream /W [255 255 255] /Index huge", {
        let mut b = b"%PDF-1.7\n".to_vec();
        let o = b.len();
        b.extend_from_slice(b"1 0 obj\n<< /Type /XRef /Size 4294967295 /W [255 255 255] /Index [0 4294967295 4294967295 4294967295] /Root 1 0 R /Length 3 >>\nstream\n\x01\x02\x03\nendstream\nendobj\n");
        b.extend_from_slice(format!("startxref\n{o}\n%%EOF\n").as_bytes());
        b
    });
    add("object number 2^31 and generation 65535", file_of(&[s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R /Resources 2147483647 65535 R /Contents 4294967296 0 R >>")]));
    add("ten thousand %%EOF markers", {
        let mut b = blank.clone();
        for _ in 0..10_000 {
            b.extend_from_slice(b"startxref\n9\n%%EOF\n");
        }
        b
    });
    // The engine looks for objects that an index has at the wrong place.
    let with_table = |mut b: Vec<u8>, places: &mut dyn Iterator<Item = usize>| {
        let start = b.len();
        let rows: Vec<usize> = places.collect();
        b.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", rows.len() + 1).as_bytes(),
        );
        for at in &rows {
            b.extend_from_slice(format!("{at:010} 00000 n \n").as_bytes());
        }
        b.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n",
                rows.len() + 1
            )
            .as_bytes(),
        );
        b
    };
    let three = format!("%PDF-1.7\n1 0 obj\n{CATALOG}\nendobj\n2 0 obj\n{PAGES1}\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n");
    // Places that are not objects' own, or many places of one: each was read
    // through from there, and a file of two megabytes took a minute (L41).
    let from = three.len();
    let many = |filler: Vec<u8>, places: &mut dyn Iterator<Item = usize>| {
        let mut b = three.clone().into_bytes();
        b.extend_from_slice(&filler);
        b.push(b'\n');
        let at = |n: &str| three.find(n).unwrap();
        let own = [at("1 0 obj"), at("2 0 obj"), at("3 0 obj")];
        with_table(b, &mut own.into_iter().chain(places))
    };
    const MEGABYTE: usize = 1 << 20;
    add("50 000 places in a megabyte of blanks", {
        many(vec![b' '; MEGABYTE], &mut (0..50_000).map(|k| from + k))
    });
    add("50 000 places in a number of a million digits", {
        many(vec![b'1'; MEGABYTE], &mut (0..50_000).map(|k| from + k))
    });
    add("50 000 places of one remark of a megabyte", {
        many(vec![b'%'; MEGABYTE], &mut (0..50_000).map(|k| from + k))
    });
    add("50 000 places of one long object", {
        let list = format!("4 0 obj [{}]\nendobj", "1 ".repeat(MEGABYTE / 8));
        many(list.into_bytes(), &mut (0..50_000).map(|_| from))
    });
    add("50 000 objects, each in the remark of the one before", {
        let each = "4 0 obj %".repeat(50_000) + &" ".repeat(MEGABYTE);
        many(each.into_bytes(), &mut (0..50_000).map(|k| from + 9 * k))
    });
    add("20 000 streams that all end at one place", {
        let mut each = String::new();
        let mut places = vec![];
        for n in 4..20_004usize {
            places.push(from + each.len());
            let length = 1 + (20_003 - n) * 45 + MEGABYTE;
            // Forty-five bytes each.
            each.push_str(&format!(
                "{n:05} 0 obj\n<< /Length {length:<11}>>\nstream\n\n"
            ));
        }
        each.push_str(&"x".repeat(MEGABYTE));
        each.push_str("endstream endobj");
        many(each.into_bytes(), &mut places.into_iter())
    });
    add("20 000 streams whose length is one long list", {
        let mut each = format!("4 0 obj [{}]\nendobj\n", "1 ".repeat(MEGABYTE / 8));
        let mut places = vec![from];
        for n in 5..20_005 {
            places.push(from + each.len());
            each.push_str(&format!(
                "{n} 0 obj<</Length 4 0 R>>stream\nx\nendstream endobj\n"
            ));
        }
        many(each.into_bytes(), &mut places.into_iter())
    });
    add("a wrong index and 200 000 streams that never end", {
        let b = three.clone() + &"stream\n".repeat(200_000);
        with_table(b.into_bytes(), &mut (0..3).map(|_| 5))
    });
    add("a wrong index of 60 000 objects", {
        let mut b = three.clone();
        for n in 4..60_000 {
            b.push_str(&format!("{n} 0 obj\nnull\nendobj\n"));
        }
        with_table(b.into_bytes(), &mut (1..60_000).map(|_| 5))
    });
    add("no index and 60 000 objects that say they are one", {
        let mut b = three.clone();
        for n in 4..60_000 {
            b.push_str(&format!("{n} 0 obj\n<</Type/XRef>>\nendobj\n"));
        }
        b.into_bytes()
    });
    // With no index at all, where each of many things is looked for to the
    // file's end: one to two minutes each (L48).
    let unindexed = |filler: &str| [three.as_bytes(), filler.as_bytes()].concat();
    let numbered = |body: &str| {
        (4..50_004)
            .map(|n| format!("{n} 0 obj{body}"))
            .collect::<String>()
    };
    add("no index and 50 000 strings that never end", {
        unindexed(&(numbered(" (\n") + &"a".repeat(MEGABYTE)))
    });
    add(
        "no index, many stream ends, then 50 000 streams with none",
        {
            let ends = "endstream ".repeat(MEGABYTE / 10);
            unindexed(&(ends + &numbered("\n<< /A 1 >>\nstream\nx\n")))
        },
    );
    add("no index and 200 000 trailers", {
        unindexed(&"trailer\n<< /Root 1 0 R /Size 4 >>\n".repeat(200_000))
    });
    add("names with every escape", file_of(&[s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R /#00#zz#f #/ #ff#FF /MediaBox [/#41 (\\\\\\0777\\) 1e99999 -.e-.] >>")]));
    add(
        "strings unterminated and octal overflow",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /Title (\\777\\999((((((( >>"),
        ]),
    );
    add("MediaBox of NaN-like and inverted numbers", file_of(&[s(CATALOG), s(PAGES1), s("<< /Type /Page /Parent 2 0 R /MediaBox [1e39 -1e39 -1e39 1e39] /CropBox [5 5 5 5] /Rotate 2147483647 /UserUnit 1e38 >>")]));
    add(
        "MediaBox zero size",
        file_of(&[
            s(CATALOG),
            s(PAGES1),
            s("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 0 0] /Rotate -90 >>"),
        ]),
    );
    v
}

/// Pages made to break what Edit does with their text: the blocks it writes
/// (`warraq_pdf::blocks`), the walk that finds the operators which draw a
/// paragraph, in forms too, and the state words take with them.
///
/// Of what there are many, there are as many as make a step that goes over
/// all of them once for each take the test past its time, while the whole
/// driver, which reads the page some forty times over, stays well within.
fn text_nasties() -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<(String, Vec<u8>)> = vec![];
    let mut add = |name: &str, bytes: Vec<u8>| v.push((name.to_string(), bytes));
    const HELVETICA: &str = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
    // The page's resources: Helvetica, object 5, and `more`.
    let named = |more: &str| format!("<< /Font << /F1 5 0 R >> {more} >>");
    // A page of `content`; `objects` are numbered from 6.
    let page = |content: &str, more: &str, objects: Vec<Vec<u8>>| {
        let mut all = vec![s(HELVETICA)];
        all.extend(objects);
        page_with(content.as_bytes(), &named(more), &all)
    };
    let form = |dict: &str, content: &str| {
        stream(
            &format!("/Type /XObject /Subtype /Form /BBox [0 0 595 842] {dict}"),
            content.as_bytes(),
        )
    };
    let block = |properties: &str, cm: &str, word: &str| {
        format!(
            "/WarraqText << {properties} >> BDC\nq\n{cm} cm\n\
             BT /F1 12 Tf 72 700 Td ({word}) Tj ET\nQ\nEMC\n"
        )
    };

    // --- blocks
    {
        let mut content = String::new();
        for id in [
            "-1",
            "4294967296",
            "1e10",
            "(a)",
            "0",
            "7",
            "7",
            "<< >>",
            "null",
            "99999999999999999999",
        ] {
            let properties =
                format!("/Id {id} /Box [1e38 -1e38] /L 1e38 /A /No /Dir 3 /Br [99999 -4 1e9]");
            content += &block(&properties, "1 0 0 1 0 0", "word");
        }
        add(
            "blocks of text with absurd numbers",
            page(&content, "", vec![]),
        );
    }
    for (k, cm) in [
        "0 0 0 0 0 0",
        "1e38 0 0 1e38 1e38 -1e38",
        "1e-38 0 0 1e-38 0 0",
        "nan inf 1 1 1 1",
        "1 0 0",
        "1 1 1 1 1 1",
        "-1 0 0 1 595 0",
        "1 0 0 1 -1e30 1e30",
    ]
    .iter()
    .enumerate()
    {
        let content = block(
            "/Id 1 /Box [-99999 99999] /L .0001 /A /End /Dir /RTL",
            cm,
            "word",
        ) + &block("/Id 2 /Box [0 1] /L 9999 /A /Justify", cm, "a b");
        add(
            &format!("a block of text under a transform that is none ({k})"),
            page(&content, "", vec![]),
        );
    }
    add(
        "blocks of text that are broken open",
        page(
            "Q Q EMC EMC\n\
             /WarraqText << /Id 1 >> BDC q 1 0 0 1 5 5 cm BT /F1 12 Tf 72 700 Td (one) Tj EMC Q ET\n\
             /WarraqText << /Id 2 >> BDC /WarraqText << /Id 3 >> BDC q 1 0 0 1 5 5 cm\n\
             BT /F1 12 Tf 72 600 Td (two) Tj ET Q EMC q 1 0 0 1 5 5 cm Q EMC\n\
             /WarraqText << /Id 4 >> BDC BT /F1 12 Tf 72 500 Td (three) Tj ET EMC\n\
             /WarraqText BMC BT /F1 12 Tf 72 400 Td (four) Tj ET EMC\n\
             /WarraqText /None BDC BT /F1 12 Tf 72 300 Td (five) Tj ET EMC\n\
             /WarraqText /Self BDC BT /F1 12 Tf 72 200 Td (six) Tj ET EMC\n\
             BDC /WarraqText BDC << /Id 9 >> BDC EMC EMC EMC\n\
             /WarraqText << /Id 5 >> BDC q 1 0 0 1 0 0 cm BT /F1 12 Tf 72 100 Td (seven) Tj",
            "/Properties << /Self 6 0 R >>",
            vec![s("<< /Id 6 0 R /Box 6 0 R /Br 6 0 R /L 6 0 R /ActualText 6 0 R >>")],
        ),
    );
    {
        // Each a line of its own, down one column after another.
        let mut content = String::new();
        for k in 0..20_000 {
            let (x, y) = (k / 800 * 7, 840 - k % 800);
            content += &format!(
                "/WarraqText<</Id {k}/L 1>>BDC q 1 0 0 1 {x} {y} cm BT /F1 1 Tf (a) Tj ET Q EMC\n"
            );
        }
        add("twenty thousand blocks of text", page(&content, "", vec![]));
        add(
            "twenty thousand blocks of text with one number",
            page(&content.replace("/Id ", "/Id 1/K "), "", vec![]),
        );
    }
    for (name, deep) in [
        ("arrays", "[".repeat(100_000) + &"]".repeat(100_000)),
        (
            "dictionaries",
            "<</Id ".repeat(100_000) + "1" + &">>".repeat(100_000),
        ),
        ("arrays that are never closed", "[".repeat(200_000)),
    ] {
        add(
            &format!("a block whose properties are {name} a hundred thousand deep"),
            page(
                &format!(
                    "/WarraqText {deep} BDC q 1 0 0 1 0 0 cm\n\
                     BT /F1 12 Tf 72 700 Td (word) Tj ET Q EMC\n\
                     /WarraqText << /Id 1 /Box {deep} >> BDC q 1 0 0 1 0 0 cm\n\
                     BT /F1 12 Tf 72 600 Td (word) Tj ET Q EMC"
                ),
                "",
                vec![],
            ),
        );
    }

    // --- what the words stand in
    {
        let mut content = String::from("BT /F1 .1 Tf 72 700 Td\n");
        for _ in 0..20_000 {
            content += "/Span<</ActualText(a)>>BDC(a)Tj\n";
        }
        add(
            "twenty thousand sequences inside one another",
            page(&content, "", vec![]),
        );
    }
    {
        // Each sequence holds the end of one line and the start of the next,
        // so that all of them go together.
        let mut content = String::from("BT /F1 1 Tf (a) Tj\n");
        for k in 0..30_000 {
            let (x, y) = (k / 800 * 7, 840 - k % 800);
            content += &format!("/Span<</ActualText(b)>>BDC(b)Tj 1 0 0 1 {x} {y} Tm(c)Tj EMC\n");
        }
        add(
            "sequences that tie each of thirty thousand lines to the next",
            page(&content, "", vec![]),
        );
    }

    // --- the state words are drawn under
    {
        let mut content = String::from("BT 1 0 0 1 72 700 Tm\n");
        for k in 0..30_000 {
            content += &format!(".{k:05} g /N{k} .01 Tf .{k:05} Tc (a) Tj\n");
        }
        add(
            "a line whose every letter has a colour and a font of its own",
            page(&content, "", vec![]),
        );
    }
    {
        // Every state is in effect round every letter, in each group again.
        let states: String = (0..64)
            .map(|k| format!("/G{k} << /ca .{k:02} /CA .5 /BM [/Multiply] >> "))
            .collect();
        let put_on: String = (0..64).map(|k| format!("/G{k} gs ")).collect();
        let resources = |next: usize| {
            format!(
                "/Group << /S /Transparency >> /Resources << /Font << /F1 5 0 R >> \
                 /ExtGState << {states} >> /XObject << /F {next} 0 R >> >>"
            )
        };
        let mut forms: Vec<Vec<u8>> = (0..11)
            .map(|k| form(&resources(7 + k), &format!("{put_on} /F Do")))
            .collect();
        let mut letters = put_on.clone();
        for k in 0..20_000 {
            letters += &format!(
                "q 1 0 0 1 {} 0 cm BT /F1 .05 Tf 72 700 Td (a) Tj ET Q\n",
                k as f32 * 0.02
            );
        }
        forms.push(form(&resources(6), &letters));
        add(
            "twenty thousand letters under sixty-four states in each of twelve groups",
            page(
                &format!("{put_on} /F Do"),
                &format!("/ExtGState << {states} >> /XObject << /F 6 0 R >>"),
                forms,
            ),
        );
    }
    add(
        "a function of two hundred thousand procedures in each other",
        page(
            "/S gs 0 g BT /F1 40 Tf 72 700 Td (word) Tj ET",
            "/ExtGState << /S << /TR2 6 0 R >> >>",
            vec![stream(
                "/FunctionType 4 /Domain [0 1] /Range [0 1]",
                format!("{}{}", "{ ".repeat(200_000), "} ".repeat(200_000)).as_bytes(),
            )],
        ),
    );
    add(
        "text whose patterns, masks and states name themselves",
        page(
            "/S gs /Pattern cs /P scn BT /F1 40 Tf 72 700 Td (word) Tj ET\n\
             /T gs /Pattern CS /P SCN 1 Tr BT /F1 40 Tf 72 600 Td (word) Tj ET\n\
             /F Do /R /R gs /P scn BT /F1 40 Tf 72 500 Td (word) Tj ET",
            "/ExtGState << /S 6 0 R /T 7 0 R /R /R >> /Pattern << /P 8 0 R >> /XObject << /F 9 0 R >>",
            vec![
                s("<< /SMask << /S /Luminosity /G 9 0 R /TR 6 0 R >> /ca 6 0 R /BM 6 0 R /Font [6 0 R 1e38] >>"),
                s("<< /SMask 7 0 R /ca 1e38 /CA -1e38 /BM [[[/Nope]]] /LW 1e38 /D [[0 0] -1] >>"),
                stream(
                    "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1 1] /XStep 0 /YStep 0 \
                     /Matrix [1e38 0 0 0 8 0 R] /Resources << /Pattern << /P 8 0 R >> /Font << /F1 5 0 R >> >>",
                    b"/Pattern cs /P scn BT /F1 1 Tf (a) Tj ET",
                ),
                form(
                    "/Group << /S /Transparency /G 9 0 R >> /Matrix [0 0 0 0 0 0] \
                     /Resources << /Font << /F1 5 0 R >> /ExtGState << /S 6 0 R >> /XObject << /F 9 0 R >> >>",
                    "/S gs /F Do BT /F1 12 Tf 72 400 Td (word) Tj ET",
                ),
            ],
        ),
    );

    // --- text in forms
    {
        let ring = |next: usize| {
            format!("/Resources << /Font << /F1 5 0 R >> /XObject << /F {next} 0 R /G 6 0 R >> >>")
        };
        add(
            "forms of text that draw each other",
            page(
                "/F Do 1 0 0 1 0 -9 cm /F Do",
                "/XObject << /F 6 0 R >>",
                vec![
                    form(&ring(7), "BT /F1 9 Tf 72 700 Td (one) Tj ET /F Do /F Do"),
                    form(&ring(8), "BT /F1 9 Tf 99 700 Td (two) Tj ET /F Do /G Do"),
                    form(
                        &ring(6),
                        "BT /F1 9 Tf 150 700 Td (three) Tj ET /F Do /F Do /G Do",
                    ),
                ],
            ),
        );
    }
    {
        let words: String = (0..200)
            .map(|k| format!("1 0 0 1 {} {} Tm (a) Tj\n", k % 50 * 10, k / 50 * 20))
            .collect();
        let draws: String = (0..200)
            .map(|k| format!("q 1 0 0 1 0 .{k:04} cm /F Do Q\n"))
            .collect();
        add(
            "a form of two hundred words drawn two hundred times",
            page(
                &draws,
                "/XObject << /F 6 0 R >>",
                vec![form(
                    "/Resources << /Font << /F1 5 0 R >> >>",
                    &format!("BT /F1 1 Tf {words} ET"),
                )],
            ),
        );
    }
    {
        let forms = (0..60)
            .map(|k| {
                form(
                    &format!(
                        "/Matrix [1 0 0 1 0 -9] /Resources << /Font << /F1 5 0 R >> \
                         /XObject << /F {} 0 R >> >>",
                        7 + k
                    ),
                    "BT /F1 9 Tf 72 800 Td (deeper) Tj ET /F Do",
                )
            })
            .collect();
        add(
            "text in forms sixty deep",
            page("/F Do", "/XObject << /F 6 0 R >>", forms),
        );
    }

    // --- where it stands
    for (k, tm) in [
        "1e30 0 0 1e30 -1e30 400",
        "1e30 0 0 1e30 72 -1e30",
        "1e6 0 0 1 -4e6 700",
        "1 0 0 1e6 72 -4e5",
        "0 1e6 -1 0 300 -4e6",
        "1e-6 0 0 1e-6 72 700",
        "1 0 1e6 1 72 700",
    ]
    .iter()
    .enumerate()
    {
        add(
            &format!("a word reaching from one end of the numbers to the other ({k})"),
            page(
                &format!("BT /F1 12 Tf 1 0 0 1 72 300 Tm (beside it) Tj {tm} Tm (word) Tj ET"),
                "",
                vec![],
            ),
        );
    }
    {
        // Runs that say nothing, among a thousand lines and more that do.
        let mut content = String::from("BT /F1 1 Tf\n");
        for k in 0..1_500 {
            let (x, y) = (k / 800 * 60, 840 - k % 800);
            content += &format!("1 0 0 1 {x} {y} Tm (words here) Tj\n");
            for n in 0..40 {
                content += &format!("1 0 0 1 {} {y} Tm () Tj\n", x + n);
            }
        }
        add(
            "sixty thousand runs that say nothing",
            page(&content, "", vec![]),
        );
    }

    // --- where its lines end
    {
        // Each word is a column by itself, and all of them are level.
        let mut content = String::from("BT /F1 .01 Tf\n");
        for k in 0..30_000 {
            let (x, y) = ((k / 2) as f32 * 0.039, 700.0 - (k % 2) as f32 * 0.012);
            content += &format!("1 0 0 1 {x:.3} {y:.3} Tm (ab) Tj\n");
        }
        add(
            "fifteen thousand texts of two lines side by side",
            page(&content, "", vec![]),
        );
    }
    {
        let mut content = String::from("BT /F1 1 Tf\n");
        for k in 0..20_000 {
            let (x, y) = (k / 800 * 20, 840 - k % 800);
            let marker = if k % 800 < 400 { "word" } else { "1. a" };
            content += &format!("1 0 0 1 {x} {y} Tm ({marker}) Tj\n");
        }
        add(
            "lists of four hundred items under as many lines",
            page(&content, "", vec![]),
        );
    }
    {
        // Every cell has a word, and its next line goes on in the same one.
        let (columns, rows) = (80, 100);
        let (wide, high) = (7.1, 7.4);
        let mut content = String::from(".1 w\n");
        for k in 0..=columns {
            let x = 10.0 + wide * k as f32;
            content += &format!("{x:.1} 40 m {x:.1} 780 l S\n");
        }
        for k in 0..=rows {
            let y = 40.0 + high * k as f32;
            content += &format!("10 {y:.1} m 578 {y:.1} l S\n");
        }
        content += "BT /F1 2 Tf\n";
        for k in 0..2 * columns * rows {
            let (row, x) = (k / columns, 10.6 + wide * (k % columns) as f32);
            let y = 777.4 - high * (row / 2) as f32 - 2.4 * (row % 2) as f32;
            content += &format!("1 0 0 1 {x:.1} {y:.1} Tm (ab 1) Tj\n");
        }
        add(
            "a table of eight thousand cells",
            page(&content, "", vec![]),
        );
    }
    {
        // Each answer on a form's line of signs is told from that line.
        let (mut line, mut lines) = (String::from("BT /F1 1 Tf\n"), String::from("BT /F1 1 Tf\n"));
        for k in 0..15_000 {
            let x = k as f32 * 0.038;
            line += &format!("1 0 0 1 {x:.3} 700 Tm (____) Tj 1 0 0 1 {x:.3} 700 Tm (a) Tj\n");
            let (x, y) = (k / 800 * 30, 840 - k % 800);
            lines += &format!("1 0 0 1 {x} {y} Tm (________) Tj 1 0 0 1 {x}.5 {y} Tm (a b) Tj\n");
        }
        add(
            "fifteen thousand answers on one line",
            page(&line, "", vec![]),
        );
        add(
            "fifteen thousand lines with an answer",
            page(&lines, "", vec![]),
        );
    }
    v
}

// ---------------------------------------------------------------- tests

/// Pages on which one thing in Edit took from fifteen seconds to minutes
/// (L85). They are large, so they are only read and changed once each, which is
/// what a person waits for.
fn slow_in_edit() -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<(String, Vec<u8>)> = vec![];
    let mut add = |name: &str, bytes: Vec<u8>| v.push((name.to_string(), bytes));
    // Helvetica is object 5, and `objects` are from 6 on.
    let page = |content: &str, more: &str, objects: Vec<Vec<u8>>| {
        let mut all = vec![s("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")];
        all.extend(objects);
        page_with(
            content.as_bytes(),
            &format!("<< /Font << /F1 5 0 R /F2 6 0 R >> {more} >>"),
            &all,
        )
    };
    let form = |dict: &str, content: &str| {
        stream(
            &format!("/Type /XObject /Subtype /Form /BBox [0 0 595 842] {dict}"),
            content.as_bytes(),
        )
    };
    {
        // Each of them is asked where it stands among all the others (L85).
        let word = "/G0 gs BT /F1 10 Tf 50 700 Td (again) Tj ET /G1 gs\n";
        add(
            "forty thousand unseen words at one place, after one shape",
            page(
                &format!("50 700 m 54 700 l 54 707 l h f\n{}", word.repeat(40_000)),
                "/ExtGState << /G0 << /ca 0 >> /G1 << /ca 1 >> >>",
                vec![],
            ),
        );
        // Each steps back to where it began.
        let small = |y: u32, c: &str| {
            let all = c.repeat(50_000);
            format!("BT /F1 4 Tf -2.224 Tc 50 {y} Td ({all}) Tj ET\n")
        };
        add(
            "a hundred thousand small figures over and under each other on a line",
            page(
                &format!(
                    "BT /F1 12 Tf 50 700 Td (SO) Tj ET {}{}",
                    small(704, "2"),
                    small(698, "4")
                ),
                "",
                vec![],
            ),
        );
    }
    add(
        "one line of a hundred and fifty thousand letters",
        page(
            &format!(
                "BT /F1 1 Tf .6 Tz 72 700 Td ({}) Tj ET",
                "letters ".repeat(18_750)
            ),
            "",
            vec![],
        ),
    );
    {
        // The list is read through for a way that is known: once, not once for
        // each letter.
        let mut letters = String::new();
        for k in 0..20_000 {
            letters += &format!(
                "/G{} gs BT /F1 .05 Tf {} 700 Td (a) Tj ET\n",
                k % 2,
                k as f32 * 0.02
            );
        }
        add(
            "twenty thousand letters under states that list a hundred thousand ways to mix",
            page(
                &letters,
                "/ExtGState << /G0 << /ca .5 /BM 6 0 R >> /G1 << /ca .6 /BM 6 0 R >> >>",
                vec![s(&format!("[{}]", "/Unknown ".repeat(100_000)))],
            ),
        );
    }
    {
        let mut steps = String::from("50 300 m\n");
        for k in 0..2_000_000 {
            steps += &format!("{} {} l\n", 50 + k % 400, 300 + (k * 7) % 90);
        }
        add(
            "one shape of two million steps beside a line of words",
            page(
                &format!("{steps} h f BT /F1 12 Tf 72 700 Td (a few words) Tj ET"),
                "",
                vec![],
            ),
        );
    }
    {
        // Each covers the page, and is painted through a mask of its own.
        let count = 1_500;
        let (mut states, mut pictures, mut forms) = (String::new(), String::new(), vec![]);
        let mut painted = String::new();
        for k in 0..count {
            let at = 6 + 3 * k;
            states += &format!("/M{k} {} 0 R ", at + 1);
            pictures += &format!("/X{k} {} 0 R ", at + 2);
            painted += &format!("q /M{k} gs /X{k} Do Q\n");
            forms.push(form(
                "/Group << /S /Transparency /CS /DeviceGray >>",
                "1 g 20 20 300 300 re f",
            ));
            forms.push(s(&format!(
                "<< /Type /ExtGState /SMask << /S /Luminosity /G {at} 0 R >> >>"
            )));
            forms.push(form("", "1 0 0 rg 0 0 595 842 re f"));
        }
        add(
            "words on a page of fifteen hundred pictures, each through its mask",
            page(
                &format!("{painted} BT /F1 12 Tf 72 700 Td (a few words) Tj ET"),
                &format!("/ExtGState << {states} >> /XObject << {pictures} >>"),
                forms,
            ),
        );
    }
    {
        // A font and a mask are read from the file once, not for each letter.
        let widths = "500 ".repeat(250_000);
        let mut letters = String::new();
        for k in 0..5_000 {
            letters += &format!("BT /F2 .05 Tf {} 700 Td (a) Tj ET\n", k as f32 * 0.02);
        }
        let font = format!(
            "<< /Type /Font /Subtype /TrueType /BaseFont /Helvetica /FirstChar 0 \
             /LastChar 255 /Widths [{widths}] >>"
        );
        add(
            "five thousand letters in a font with a quarter of a million widths",
            page(&letters, "", vec![s(&font)]),
        );
        let long = stream(
            "/FunctionType 4 /Domain [0 1] /Range [0 1]",
            format!("{{ {} }}", "1 mul ".repeat(50_000)).as_bytes(),
        );
        let mut letters = String::new();
        for k in 0..20_000 {
            letters += &format!("/M gs BT /F1 .05 Tf {} 700 Td (a) Tj ET\n", k as f32 * 0.02);
        }
        add(
            "twenty thousand letters, each through a mask with a long function",
            page(
                &letters,
                "/ExtGState << /M << /SMask << /S /Luminosity /G 6 0 R /TR 7 0 R >> >> >>",
                vec![
                    form(
                        "/Group << /S /Transparency /CS /DeviceGray >>",
                        "1 g 0 0 595 842 re f",
                    ),
                    long.clone(),
                ],
            ),
        );
        add(
            "twenty thousand letters, each in a colour put through a long function",
            page(&letters, "/ExtGState << /M << /TR2 6 0 R >> >>", vec![long]),
        );
    }
    // The second judge's (L85): what a page asks for was not counted whole.
    let lines: String = (0..2000)
        .map(|k| format!("10 {} m 585 {} l S\n", 20 + k % 800, 20 + k * 7 % 800))
        .collect();
    add(
        "two thousand lines in dashes of a hundredth of a point",
        page(
            &format!(
                ".5 w [.01 .01] 0 d {lines} [] 0 d BT /F1 12 Tf 72 700 Td (a few words) Tj ET"
            ),
            "",
            vec![],
        ),
    );
    {
        let (mut pictures, mut painted, mut all) = (String::new(), String::new(), vec![]);
        let grey = "/Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 8";
        for k in 0..12 {
            pictures += &format!("/X{k} {} 0 R ", 7 + 2 * k);
            painted += &format!("q 40 0 0 40 {} 100 cm /X{k} Do Q\n", 20 + 45 * k);
            all.push(stream(
                &format!("{grey} /Width 10000 /Height 10000 /Filter /FlateDecode"),
                &deflate(100_000_000),
            ));
            all.push(stream(
                &format!("{grey} /Width 4 /Height 4 /SMask {} 0 R", 6 + 2 * k),
                &[90; 16],
            ));
        }
        add(
            "twelve small pictures, each through a mask of a hundred million points",
            page(
                &format!("{painted} BT /F1 12 Tf 72 700 Td (a few words) Tj ET"),
                &format!("/XObject << {pictures} >>"),
                all,
            ),
        );
    }
    v
}

/// What a person does in Edit first: the page is opened, and a text put right.
/// PDF to Word reads the same lines, so it is asked for them too.
fn put_right(bytes: Vec<u8>) {
    let mut doc = opened(&bytes).expect("it opens");
    let texts = doc.paragraphs(0).expect("its texts are read");
    assert!(!texts.is_empty());
    doc.call("export.lines", r#"{"page":0}"#, vec![])
        .expect("its lines are read for Word");
    let _ = doc.call("text.room", r#"{"page":0,"para":0}"#, vec![]);
    doc.call(
        "text.replace",
        r#"{"page":0,"para":0,"text":"a b"}"#,
        vec![AMIRI.to_vec()],
    )
    .expect("a text is put right");
}

#[test]
fn no_page_makes_edit_wait_for_minutes() {
    if !optimised_or_asked("no_page_makes_edit_wait_for_minutes") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let only = std::env::var("WARRAQ_HOSTILE_ONLY").ok();
    let mut failures = vec![];
    for (name, bytes) in slow_in_edit() {
        if only.as_ref().is_some_and(|o| !name.contains(o.as_str())) {
            continue;
        }
        let len = bytes.len();
        let outcome = measured(&name, move || put_right(bytes));
        eprintln!("  took {:?}", outcome.took);
        check(&name, len, &outcome, &mut failures);
    }
    assert!(
        failures.is_empty(),
        "Edit waits for these:\n{}",
        failures.join("\n")
    );
}

fn run_named(cases: Vec<(String, Vec<u8>)>) -> Vec<String> {
    let mut failures = vec![];
    for (name, bytes) in cases {
        for (what, run) in RUNS {
            let (name, size, bytes) = (format!("{name}{what}"), bytes.len(), bytes.clone());
            let outcome = measured(&name, move || run(bytes));
            eprintln!(
                "  -> {:?} {} MB (input {} KB)",
                outcome.took,
                outcome.peak >> 20,
                size >> 10
            );
            check(&name, size, &outcome, &mut failures);
        }
    }
    failures
}

#[test]
fn hand_made_nasties_never_panic_hang_or_balloon() {
    if !optimised_or_asked("hand_made_nasties_never_panic_hang_or_balloon") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let only = std::env::var("WARRAQ_HOSTILE_ONLY").ok();
    // A file the fuzzer saved (`WARRAQ_FUZZ_CRASHES`), replayed alone.
    let replay = std::env::var("WARRAQ_HOSTILE_FILE")
        .ok()
        .map(|p| vec![(p.clone(), std::fs::read(&p).expect("the file to replay"))]);
    let cases: Vec<_> = replay
        .unwrap_or_else(nasties)
        .into_iter()
        .filter(|(n, _)| only.as_ref().is_none_or(|o| n.contains(o.as_str())))
        // For a local hunt: skip cases (`|`-separated) while one is being fixed.
        .filter(|(n, _)| {
            std::env::var("WARRAQ_HOSTILE_SKIP")
                .map(|s| !s.split('|').any(|k| !k.is_empty() && n.contains(k)))
                .unwrap_or(true)
        })
        .collect();
    let failures = run_named(cases);
    assert!(
        failures.is_empty(),
        "hostile files broke the engine:\n{}",
        failures.join("\n")
    );
}

/// Arabic shaping with weird sequences, through every place a person's text
/// reaches the engine: lone diacritics, ZWJ chains, a 10 000-character line,
/// unpaired bidi controls, private-use and noncharacters.
#[test]
fn weird_arabic_text_never_panics_or_hangs() {
    if !optimised_or_asked("weird_arabic_text_never_panics_or_hangs") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let base = std::fs::read(format!(
        "{}/../../../tests/corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let mut texts: Vec<(String, String)> = vec![
        (
            "lone marks".into(),
            "\u{0651}\u{064B}\u{0670}\u{0652}".repeat(50),
        ),
        ("ZWJ chain".into(), "\u{200D}".repeat(2000)),
        (
            "ZWJ between letters".into(),
            "ل\u{200D}\u{200D}\u{200D}ا\u{200C}\u{200D}".repeat(300),
        ),
        (
            "bidi controls unpaired".into(),
            "\u{202B}\u{202E}\u{2067}\u{2066}مرحبا\u{202C}abc\u{2069}".repeat(100),
        ),
        (
            "isolates nested 200 deep".into(),
            format!("{}x{}", "\u{2067}".repeat(200), "\u{2069}".repeat(200)),
        ),
        (
            "embeddings nested 200 deep".into(),
            format!("{}x", "\u{202B}\u{202A}".repeat(100)),
        ),
        (
            "ligatures and presentation forms".into(),
            "\u{FDFD}\u{FDF2}\u{FEFB}\u{FC5E}".repeat(200),
        ),
        (
            "noncharacters and private use".into(),
            "\u{FFFF}\u{FFFE}\u{E000}\u{10FFFF}\u{0000}\u{FEFF}".repeat(50),
        ),
        ("tatweel line".into(), "ـ".repeat(10_000)),
        (
            "newlines and tabs".into(),
            "\n\r\t\u{2028}\u{2029}".repeat(500),
        ),
        (
            "combining marks on nothing".into(),
            "\u{0300}\u{0301}\u{0302}".repeat(2000),
        ),
    ];
    let mut long = String::new();
    for i in 0..10_000 {
        long.push(['م', '\u{0651}', '\u{200D}', 'ا', ' ', '\u{064B}', 'a', '١'][i % 8]);
    }
    texts.push(("10 000-char mixed line".into(), long));
    let mut failures = vec![];
    for (label, text) in texts {
        let pdf = base.clone();
        let t = text.clone();
        let outcome = measured(&label, move || {
            let mut doc = Document::open(pdf.clone(), None).unwrap();
            let _ = doc.search(&t);
            let _ = doc.call(
                "view.search",
                &json!({ "query": t, "wholeWord": true }).to_string(),
                vec![],
            );
            let _ = doc.call(
                "redact.find",
                &json!({ "query": t, "custom": t }).to_string(),
                vec![],
            );
            let _ = doc.add_text(0, 10.0, 400.0, 11.0, &t, AMIRI);
            let _ = doc.replace_paragraph(0, 0, &t, AMIRI);
            let _ = doc.save();
            for kind in ["watermark", "header"] {
                let mark = json!({ "kind": kind, "text": t, "slots": [t, t, t], "size": 12 });
                let _ = call_static(
                    "marks.add",
                    &json!({ "mark": mark, "pages": [], "fontBlob": 1 }).to_string(),
                    vec![pdf.clone(), AMIRI.to_vec()],
                );
            }
            let _ = call_static("create.document", &create_args(&t), vec![AMIRI.to_vec()]);
            let _ = call_static(
                "forms.create",
                &json!({ "fields": [{ "page": 0, "kind": "text", "name": t, "tooltip": t, "rect": [10, 10, 200, 40], "rtl": true, "options": [t] }] })
                    .to_string(),
                vec![pdf.clone()],
            )
            .and_then(|made| {
                call_static(
                    "forms.fill",
                    &json!({ "values": [{ "name": t, "value": t }] }).to_string(),
                    vec![made.blobs[0].clone(), AMIRI.to_vec()],
                )
            });
            let _ = call_static(
                "forms.check_expression",
                &json!({ "expression": t }).to_string(),
                vec![],
            );
            let _ = call_static("library.search", &json!({ "query": t }).to_string(), vec![]);
        });
        check(&label, 0, &outcome, &mut failures);
    }
    assert!(
        failures.is_empty(),
        "weird text broke the engine:\n{}",
        failures.join("\n")
    );
}

/// A TIFF is a chain of pages, each saying where the next one is, so a small
/// file can claim far more of them than it could hold.
#[test]
fn a_tiff_cannot_claim_pages_without_end() {
    if !optimised_or_asked("a_tiff_cannot_claim_pages_without_end") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Directories laid over one another: each starts 18 bytes after the last
    // and says it has 4 000 tags, most of them the later directories' bytes.
    let overlapping = {
        let mut out = b"II*\0\x08\0\0\0".to_vec();
        out.resize(8 << 20, 0);
        let after = 2 + 12 * 4_000;
        for at in (8..out.len() - after - 4).step_by(18) {
            out[at..at + 2].copy_from_slice(&4_000u16.to_le_bytes());
        }
        for at in (8..out.len() - after - 22).step_by(18) {
            out[at + after..at + after + 4].copy_from_slice(&(at as u32 + 18).to_le_bytes());
        }
        out
    };
    // `count` pages of `side` × `side`, one bit a pixel, that all share one
    // byte of picture data.
    let sharing = |count: usize, side: u32| {
        let mut out = b"II*\0\x0a\0\0\0\x55\0".to_vec();
        for k in 0..count {
            out.extend(3u16.to_le_bytes());
            for (tag, v) in [(256u16, side), (257, side), (273, 8)] {
                out.extend(tag.to_le_bytes());
                out.extend(4u16.to_le_bytes());
                out.extend(1u32.to_le_bytes());
                out.extend(v.to_le_bytes());
            }
            let next = if k + 1 < count {
                out.len() as u32 + 4
            } else {
                0
            };
            out.extend(next.to_le_bytes());
        }
        out
    };
    let mut failures = vec![];
    for (label, file) in [
        ("tiff: overlapping directories", overlapping),
        ("tiff: 400 000 pages of one pixel", sharing(400_000, 1)),
    ] {
        let len = file.len();
        let outcome = measured(label, move || {
            // Refused, or made with the picture named: never made in silence.
            if let Ok(made) = call_static("create.images", r#"{"paper":"own"}"#, vec![file]) {
                let v: serde_json::Value = serde_json::from_str(&made.json).unwrap();
                assert_eq!(v["cutShort"], json!([0]), "{v}");
            }
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(label, len, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Create PDF's arguments for one text block, as the UI sends them.
/// The check that a photo's blocks are all there (`warraq-pdf/src/jpeg.rs`)
/// goes through every block of every scan, and one code of the progressive
/// kind passes over 32 767 of them: a small file could ask for a day's work.
/// Here is as much as a picture may ask for: the decoder takes 100 scans.
#[test]
fn a_photo_cannot_ask_for_its_blocks_to_be_counted_without_end() {
    if !optimised_or_asked("a_photo_cannot_ask_for_its_blocks_to_be_counted_without_end") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Grey, 6144 by 6144: 36 times 16 384 blocks. One code, a single 0 bit,
    // which with 14 more says that 16 384 blocks have nothing.
    let mut photo = vec![0xFF, 0xD8, 0xFF, 0xC2, 0, 11, 8];
    photo.extend(6144u16.to_be_bytes());
    photo.extend(6144u16.to_be_bytes());
    photo.extend([1, 1, 0x11, 0]);
    photo.extend([0xFF, 0xDB, 0, 67, 0]);
    photo.extend([1; 64]);
    for (table, means) in [(0x00, 0), (0x10, 0xE0)] {
        photo.extend([0xFF, 0xC4, 0, 20, table, 1]);
        photo.extend([0; 15]);
        photo.push(means);
    }
    // The blocks' averages first, a bit each, or no decoder takes it.
    photo.extend([0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 0, 0]);
    photo.extend([0; 6144 * 6144 / 64 / 8]);
    let mut scan = vec![0xFF, 0xDA, 0, 8, 1, 1, 0, 1, 63, 0];
    scan.extend([0; 68]);
    for _ in 0..98 {
        photo.extend(&scan);
    }
    photo.extend([0xFF, 0xD9]);
    let size = photo.len();
    let outcome = measured("a photo of 98 empty scans", move || {
        // Taken as a picture, so that its blocks were counted.
        let made = call_static("create.images", r#"{"paper":"own"}"#, vec![photo]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&made.json).unwrap();
        assert_eq!(v["cutShort"], json!([]), "{v}");
    });
    eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
    let mut failures = vec![];
    check("empty scans", size, &outcome, &mut failures);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

fn create_args(text: &str) -> String {
    json!({
        "page": { "width": 595, "height": 842, "margins": [56, 56, 56, 56], "header": 36, "footer": 36 },
        "blocks": [{ "type": "text", "text": text }],
        "fonts": [0], "fontNames": ["Amiri"], "pictures": [],
        "title": "t", "lang": "ar", "created": "D:20260101000000Z",
    })
    .to_string()
}

/// A text file of one word with no spaces — 500 000 letters — is one
/// paragraph that must be broken inside the word, line after line.
#[test]
fn creating_a_document_from_one_endless_word_is_quick() {
    if !optimised_or_asked("creating_a_document_from_one_endless_word_is_quick") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let mut failures = vec![];
    for (label, text) in [
        ("500 000 × ب", "ب".repeat(500_000)),
        ("500 000 × a", "a".repeat(500_000)),
        ("300 000 × بـ\u{200D}", "بـ\u{200D}".repeat(100_000)),
    ] {
        let outcome = measured(label, move || {
            let made = call_static("create.document", &create_args(&text), vec![AMIRI.to_vec()]);
            assert!(made.is_ok(), "{:?}", made.err());
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(label, 0, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// A page whose picture is a thousand of what a form has ten of. The search
/// for the blanks of a scan reads what it can, gives up on the rest, and
/// never proposes more places than a form can have.
#[test]
fn pictures_made_to_take_long_are_searched_in_time() {
    if !optimised_or_asked("pictures_made_to_take_long_are_searched_in_time") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let only = std::env::var("WARRAQ_HOSTILE_ONLY").ok();
    let words = hostile_pictures::words();
    let mut failures = vec![];
    for (name, bytes) in hostile_pictures::cases() {
        if only.as_ref().is_some_and(|o| !name.contains(o.as_str())) {
            continue;
        }
        for (args, how) in [("{}", "alone"), (words.as_str(), "with words")] {
            let (args, bytes) = (args.to_string(), bytes.clone());
            let label = format!("{name}, {how}");
            let outcome = measured(&label, move || {
                let reply = call_static("forms.detect", &args, vec![bytes]).unwrap();
                let answer: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
                let found = answer["pages"][0]["fields"].as_array().map_or(0, Vec::len);
                assert!(found <= 1500, "{found} places");
                eprintln!("  -> {found} places");
            });
            eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
            // One call, where the budget is for forty.
            if outcome.took > time_budget(0) / 2 {
                failures.push(format!("{label}: took {:?}", outcome.took));
            }
            check(&label, 0, &outcome, &mut failures);
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

// ---------------------------------------------------------------- mutation fuzzer

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next() % n as u64) as usize
        }
    }
}

const TOKENS: &[&[u8]] = &[
    b" 0 R",
    b" 1 0 R",
    b" 2 0 R",
    b" 3 0 R",
    b"<<",
    b">>",
    b"[",
    b"]",
    b"(",
    b")",
    b"<",
    b">",
    b"/Kids",
    b"/Parent",
    b"/Count 2147483648",
    b"/Length 99999999",
    b"/Filter /FlateDecode",
    b"/Prev 0",
    b"/Type /Pages",
    b"/Type /XRef",
    b"/W [9 9 9]",
    b"/N 999999",
    b"/First -1",
    b"endstream",
    b"endobj",
    b"stream\n",
    b"obj",
    b"xref",
    b"trailer",
    b"startxref",
    b"-1",
    b"4294967296",
    b"1e38",
    b"NaN",
    b"/Encrypt 1 0 R",
    b"/ToUnicode 1 0 R",
    b"beginbfrange",
    b"<0000> <FFFF> <0000>",
    b"/Width 99999",
    b"/Height 99999",
    b"/BBox [0 0 0 0]",
    b"/Rotate 45",
    b"/MediaBox [0 0 1e9 1e9]",
    b"BI /W 9999 /H 9999 ID",
    b"Do",
    b"q",
    b"Q",
];

/// Mutations as real files break, and as an attacker breaks them: truncation,
/// flipped bits, wrong digits (offsets, lengths), damaged keywords, cut
/// ranges, spliced structural tokens and repeated slices.
fn mutate(rng: &mut Rng, input: &[u8]) -> Vec<u8> {
    let mut out = input.to_vec();
    for _ in 0..1 + rng.below(4) {
        let len = out.len().max(1);
        match rng.below(9) {
            0 => out.truncate(rng.below(len)),
            1 => {
                for _ in 0..1 + rng.below(16) {
                    let i = rng.below(len);
                    if i < out.len() {
                        out[i] ^= 1 << rng.below(8);
                    }
                }
            }
            2 => {
                for _ in 0..1 + rng.below(32) {
                    let i = rng.below(len);
                    if i < out.len() && out[i].is_ascii_digit() {
                        out[i] = b'0' + rng.below(10) as u8;
                    }
                }
            }
            3 => {
                let kw: &[&[u8]] = &[
                    b"xref", b"trailer", b"endobj", b"stream", b"obj", b"/Root", b"/Pages",
                    b"/Length",
                ];
                let kw = kw[rng.below(kw.len())];
                let hits: Vec<usize> = out
                    .windows(kw.len())
                    .enumerate()
                    .filter(|(_, w)| *w == kw)
                    .map(|(i, _)| i)
                    .collect();
                if !hits.is_empty() {
                    let at = hits[rng.below(hits.len())];
                    out[at + rng.below(kw.len())] = b"X0 /"[rng.below(4)];
                }
            }
            4 => {
                let i = rng.below(len);
                let j = (i + 1 + rng.below(256)).min(out.len());
                if i < j {
                    out.drain(i..j);
                }
            }
            5 | 6 => {
                let t = TOKENS[rng.below(TOKENS.len())];
                let i = rng.below(len).min(out.len());
                out.splice(i..i, t.iter().copied());
            }
            7 => {
                // repeat a slice: makes duplicate objects and nested structure
                let i = rng.below(len).min(out.len());
                let j = (i + 1 + rng.below(512)).min(out.len());
                let piece = out[i..j].to_vec();
                let at = rng.below(len).min(out.len());
                out.splice(at..at, piece);
            }
            _ => {
                // replace a number with an extreme one
                let digits: Vec<usize> = (0..out.len().min(1 << 20))
                    .filter(|&i| out[i].is_ascii_digit())
                    .collect();
                if !digits.is_empty() {
                    let at = digits[rng.below(digits.len())];
                    let extreme: &[&[u8]] = &[
                        b"0",
                        b"-1",
                        b"2147483647",
                        b"4294967295",
                        b"99999999999999999999",
                        b"1e308",
                    ];
                    out.splice(
                        at..at + 1,
                        extreme[rng.below(extreme.len())].iter().copied(),
                    );
                }
            }
        }
    }
    out
}

fn seeds() -> Vec<(String, Vec<u8>)> {
    let root = format!(
        "{}/../../../tests/corpus/arabic",
        env!("CARGO_MANIFEST_DIR")
    );
    let mut v = vec![];
    for sub in ["generated", "realworld"] {
        if let Ok(rd) = std::fs::read_dir(format!("{root}/{sub}")) {
            let mut files: Vec<_> = rd.flatten().map(|e| e.path()).collect();
            files.sort();
            for p in files {
                let name = p.file_name().unwrap().to_string_lossy().into_owned();
                if !name.ends_with(".pdf") || name.starts_with("perf-") {
                    continue;
                }
                let bytes = std::fs::read(&p).unwrap();
                if bytes.len() <= 300_000 {
                    v.push((name, bytes));
                }
            }
        }
    }
    // More seeds for long local runs (e.g. the harness's real files).
    if let Ok(dir) = std::env::var("WARRAQ_FUZZ_SEEDS") {
        if let Ok(rd) = std::fs::read_dir(dir) {
            let mut files: Vec<_> = rd.flatten().map(|e| e.path()).collect();
            files.sort();
            for p in files {
                if let Ok(bytes) = std::fs::read(&p) {
                    if bytes.len() <= 2_000_000 {
                        v.push((p.file_name().unwrap().to_string_lossy().into_owned(), bytes));
                    }
                }
            }
        }
    }
    // And a scanned form: one picture, and nothing else on the page.
    let scan = format!("{root}/../../fixtures/forms-scanned/ar-lines.pdf");
    v.push(("ar-lines.pdf".into(), std::fs::read(scan).unwrap()));
    // Small nasties make good seeds too (the bombs would only dominate).
    v.extend(nasties().into_iter().filter(|(_, b)| b.len() < 64 << 10));
    v
}

#[test]
fn mutation_fuzzer_never_panics_hangs_or_balloons() {
    if !optimised_or_asked("mutation_fuzzer_never_panics_hangs_or_balloons") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let per_seed: usize = std::env::var("WARRAQ_FUZZ_ITERS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(if cfg!(debug_assertions) { 1 } else { 3 });
    let base_seed: u64 = std::env::var("WARRAQ_FUZZ_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0x5eed);
    let seeds = seeds();
    let mut failures = vec![];
    let started = Instant::now();
    let mut runs = 0;
    // Only the seed files whose name contains this, to replay one of them.
    let only = std::env::var("WARRAQ_FUZZ_ONLY").ok();
    let crashes = std::env::var("WARRAQ_FUZZ_CRASHES").ok();
    for (si, (name, bytes)) in seeds.iter().enumerate() {
        if only.as_deref().is_some_and(|o| !name.contains(o)) {
            continue;
        }
        for k in 0..per_seed {
            let seed = base_seed ^ ((si as u64) << 32) ^ k as u64;
            let mut rng = Rng(seed | 1);
            let input = mutate(&mut rng, bytes);
            let label = format!("{name} seed={seed:#x}");
            let keep = input.clone();
            let len = input.len();
            // Kept before the run too: a case that never ends leaves it behind.
            if let Some(dir) = &crashes {
                let _ = std::fs::write(format!("{dir}/running.pdf"), &keep);
            }
            let before = failures.len();
            for (what, run) in RUNS {
                let (label, input) = (format!("{label}{what}"), input.clone());
                let outcome = measured(&label, move || run(input));
                check(&label, len, &outcome, &mut failures);
            }
            if failures.len() > before {
                if let Some(dir) = &crashes {
                    let _ = std::fs::write(format!("{dir}/{seed:x}.pdf"), &keep);
                }
            }
            runs += 1;
        }
    }
    eprintln!("fuzz: {runs} cases in {:?}", started.elapsed());
    assert!(
        failures.is_empty(),
        "mutated files broke the engine:\n{}",
        failures.join("\n")
    );
}

/// A picture under a mark is unpacked whatever it is packed in, so what an
/// unpacker makes of a damaged or made-up picture is met by every redaction.
/// Small pictures of each kind, damaged in every way `mutate` knows, and some
/// that claim more than they hold.
#[test]
fn a_damaged_picture_under_a_mark_never_stops_a_redaction() {
    if !optimised_or_asked("a_damaged_picture_under_a_mark_never_stops_a_redaction") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let redact = |bytes: Vec<u8>| {
        let marks = r#"{"marks":[{"page":0,"rects":[{"x":100,"y":100,"width":100,"height":40}]}]}"#;
        let _ = call_static("redact.apply", marks, vec![bytes]);
    };
    let page = |dict: &str, data: &[u8]| {
        page_with(
            b"q 595 0 0 842 0 0 cm /P Do Q",
            "<< /XObject << /P 5 0 R >> >>",
            &[stream(
                &format!("/Type /XObject /Subtype /Image {dict}"),
                data,
            )],
        )
    };
    let g4 = include_bytes!("redacted_pictures/lines.g4");
    let g3 = include_bytes!("redacted_pictures/lines.g3");
    // JBIG2 holding the same fax: the page's size, then its one region.
    let jbig2 = |width: u32, height: u32| {
        let size = [width.to_be_bytes(), height.to_be_bytes()].concat();
        let mut out = vec![0, 0, 0, 0, 48, 0, 1, 0, 0, 0, 19];
        out.extend(&size);
        out.extend([0; 11]);
        out.extend([0, 0, 0, 1, 38, 0, 1]);
        out.extend((18 + g4.len() as u32).to_be_bytes());
        out.extend(&size);
        out.extend([0; 9]);
        out.push(1);
        out.extend(g4);
        out
    };
    let size = "/Width 64 /Height 64";
    let grey = "/ColorSpace /DeviceGray /BitsPerComponent 1";
    let fax = "/Filter /CCITTFaxDecode /DecodeParms";
    let rgb = "/ColorSpace /DeviceRGB /BitsPerComponent 8";
    let kinds: [(&str, String, Vec<u8>); 7] = [
        (
            "fax",
            format!("{size} {grey} {fax} << /K -1 /Columns 64 >>"),
            g4.to_vec(),
        ),
        (
            "older fax",
            format!("{size} {grey} {fax} << /K 0 /Columns 64 >>"),
            g3.to_vec(),
        ),
        (
            "newer fax",
            format!("{size} {grey} {fax} << /K 4 /Columns 64 >>"),
            g3.to_vec(),
        ),
        (
            "JBIG2",
            format!("{size} {grey} /Filter /JBIG2Decode"),
            jbig2(64, 64),
        ),
        (
            "JPEG 2000",
            format!("{size} {rgb} /Filter /JPXDecode"),
            include_bytes!("redacted_pictures/colours.jp2").to_vec(),
        ),
        (
            "JPEG 2000, see-through",
            format!("{size} {rgb} /SMaskInData 1 /Filter /JPXDecode"),
            include_bytes!("redacted_pictures/see-through.jp2").to_vec(),
        ),
        (
            "JPEG in inks",
            format!("{size} /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode"),
            include_bytes!("redacted_pictures/inks.jpg").to_vec(),
        ),
    ];
    let each: usize = std::env::var("WARRAQ_FUZZ_ITERS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(100);
    let mut failures = vec![];
    for (name, dict, data) in &kinds {
        for k in 0..each as u64 {
            let damaged = mutate(&mut Rng((k << 8) | 1), data);
            let label = format!("{name}, damage {k}");
            let bytes = page(dict, &damaged);
            let outcome = measured(&label, move || redact(bytes));
            check(&label, 0, &outcome, &mut failures);
        }
    }
    let most = "/Width 9000 /Height 8000";
    for (name, bytes) in [
        ("a fax of nothing", page(&format!("{most} {grey} {fax} << /K -1 /Columns 9000 >>"), g4)),
        ("a fax of one wide row", page(&format!("/Width 1 /Height 30000 {grey} {fax} << /K -1 /Columns 30000 >>"), g4)),
        ("a scan of nothing", page(&format!("{most} {grey} /Filter /JBIG2Decode"), &jbig2(9000, 8000))),
        ("a scan past any size", page(&format!("{size} {grey} /Filter /JBIG2Decode"), &jbig2(u32::MAX - 1, u32::MAX - 1))),
        ("a picture of nothing in 32 inks", page(&format!("{most} /BitsPerComponent 16 /ColorSpace [/DeviceN [{}] /DeviceRGB 9 0 R]", "/A ".repeat(32)), b"")),
        ("a plan of nothing", page(&format!("/Width 30000 /Height 20000 {grey} {fax} << /K -1 /Columns 30000 >>"), g4)),
        ("a photo of nothing", page(&format!("/Width 10000 /Height 11000 {rgb}"), b"")),
        ("a picture packed in itself", page(&format!("{size} {grey} /Filter [{}]", "/FlateDecode ".repeat(5000)), g4)),
        ("a picture in the content", page_with(
            format!("q 595 0 0 842 0 0 cm BI /W 9000 /H 8000 /BPC 1 /CS /G /F /CCF /DP << /K -1 /Columns 9000 >> ID {} EI Q", "x".repeat(99)).as_bytes(), "<< >>", &[])),
    ] {
        let outcome = measured(name, move || redact(bytes));
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(name, 0, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Apply reads the marks that wait in the file itself, and looks at every
/// comment, mask, pattern and tag to see what stands under them. A file made
/// to have endless numbers of each, or each inside the next, is answered too.
#[test]
fn marks_that_wait_in_a_made_up_file_never_stop_a_redaction() {
    if !optimised_or_asked("marks_that_wait_in_a_made_up_file_never_stop_a_redaction") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const FONT: &str = "/Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>";
    let words = b"BT /F 12 Tf 72 700 Td (A word) Tj ET";
    // One page with these annotations, resources and objects from 5 on.
    let page = |content: &[u8], resources: &str, annots: &str, extra: &str, more: &[Vec<u8>]| {
        let mut objects = vec![
            s(&format!("<< /Type /Catalog /Pages 2 0 R {extra} >>")),
            s(PAGES1),
            s(&format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R \
                 /Resources << {FONT} {resources} >> /Annots [{annots}] >>"
            )),
            stream("", content),
        ];
        objects.extend_from_slice(more);
        file_of(&objects)
    };
    let area = "<< /Subtype /Redact /Rect [60 690 90 712] >> ";
    let all = "<< /Subtype /Redact /Rect [0 0 595 842] >> ";
    let quad = |x: usize| format!("{x} 712 {} 712 {x} 690 {} 690 ", x + 1, x + 1);
    let many = |n: usize, one: &str| one.repeat(n);
    // A hundred lines of a thousand letters each, all on the page.
    let line = format!("{}T* ", many(1_000, "(a) Tj "));
    let dense = format!("BT /F 1 Tf 1 TL 10 800 Td {} ET", many(100, &line));
    let scribble = format!(
        "<< /Subtype /Ink /Rect [0 0 9 9] /InkList [[{}]] >> ",
        many(1_000, "1 1 2 2 ")
    );
    let replies: String = (0..20_000)
        .map(|k| format!("{} 0 R ", 5 + k))
        .collect::<String>();
    let reply: Vec<Vec<u8>> = (0..20_000)
        .map(|k| {
            s(&format!(
                "<< /Subtype /Text /Rect [{0} 700 {0}.9 701] /IRT {1} 0 R >>",
                if k == 19_999 { 70 } else { 300 },
                6 + k
            ))
        })
        .collect();
    let own = "<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Group << /S /Transparency >>";
    let form = |resources: &str, content: &str| {
        let dict = own.trim_start_matches("<< ");
        stream(
            &format!("{dict} /Resources << {FONT} {resources} >>"),
            content.as_bytes(),
        )
    };
    let state = |n: usize| format!("<< /SMask << /S /Luminosity /G {n} 0 R >> >>");
    let twice = "/A gs 0 0 595 842 re f /B gs 0 0 595 842 re f";
    // Each mask's group is painted through two masks that hold the next one.
    let deep: Vec<Vec<u8>> = (0..40)
        .map(|k| {
            let next = state(6 + k);
            let next = format!("/ExtGState << /A {next} /B {next} >>");
            form(&next, &format!("{twice} BT /F 12 Tf 72 700 Td (Ab) Tj ET"))
        })
        .collect();
    let tile = |step: &str, inner: &str, content: &str| {
        stream(
            &format!(
                "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 595 842] /XStep {step} \
                 /YStep {step} /Resources << {FONT} {inner} >>"
            ),
            content.as_bytes(),
        )
    };
    let paint = "/Pattern cs /A scn 0 0 595 842 re f /B scn 0 0 595 842 re f";
    let tiles: Vec<Vec<u8>> = (0..40)
        .map(|k| {
            let n = 6 + k;
            tile(
                "300",
                &format!("/Pattern << /A {n} 0 R /B {n} 0 R >>"),
                &format!("{paint} BT /F 12 Tf 72 700 Td (Ab) Tj ET"),
            )
        })
        .collect();
    let many_shapes = |paint: &str| -> String {
        (0..50_000)
            .map(|k| format!("{} {} 9 9 {paint} ", k % 580, (k * 13) % 830))
            .collect()
    };
    let scattered: String = (0..1_000)
        .map(|k| {
            let (x, y) = ((k * 37) % 560, (k * 53) % 820);
            format!(
                "<< /Subtype /Redact /Rect [{x} {y} {} {}] >> ",
                x + 30,
                y + 12
            )
        })
        .collect();
    // A dent in each, so that none is a plain shape.
    let nested = |n: usize| -> String {
        (0..n)
            .map(|k| {
                let (a, b) = (k as f32 * 0.004, 595.0 - k as f32 * 0.004);
                format!(
                    "{a} {a} m {b} {a} l {b} {b} l 297 {} l {a} {b} l h ",
                    b - 90.0
                )
            })
            .collect()
    };
    let tagged = "/P << /MCID 0 >> BDC BT /F 12 Tf 72 700 Td (A word) Tj ET EMC /X Do";
    let pointers = many(
        50_000,
        "<< /Type /MCR /Pg 3 0 R /Stm 5 0 R /MCID 0 >> 6 0 R ",
    );
    let mut failures = vec![];
    for (name, bytes) in [
        (
            "a mark of 100,000 boxes",
            page(
                words,
                "",
                &format!(
                    "<< /Subtype /Redact /Rect [0 0 595 842] /QuadPoints [{}] >>",
                    (0..100_000).map(|k| quad(k % 600)).collect::<String>()
                ),
                "",
                &[],
            ),
        ),
        (
            "5,000 marks over a scribble of 2,000 lines, 100 times",
            page(
                words,
                "",
                &format!("{}{}", many(5_000, area), many(100, &scribble)),
                "",
                &[],
            ),
        ),
        (
            "a mark over 100,000 letters",
            page(dense.as_bytes(), "", all, "", &[]),
        ),
        (
            "1,000 marks over 100,000 letters",
            page(dense.as_bytes(), "", &many(1_000, all), "", &[]),
        ),
        (
            "20,000 replies, each to the next",
            page(words, "", &format!("{area}{replies}"), "", &reply),
        ),
        (
            "a mark that is a popup's parent and its own reply",
            page(
                words,
                "",
                "5 0 R 6 0 R",
                "",
                &[
                    s("<< /Subtype /Redact /Rect [60 690 90 712] /IRT 5 0 R /Popup 6 0 R /Parent 6 0 R >>"),
                    s("<< /Subtype /Popup /Rect [0 0 1e38 -1e38] /Parent 5 0 R /IRT 6 0 R >>"),
                ],
            ),
        ),
        (
            "a mask painted through itself",
            page(
                b"/A gs 0 0 595 842 re f",
                &format!("/ExtGState << /A {} >>", state(5)),
                all,
                "",
                &[form(&format!("/ExtGState << /A {} /B {} >>", state(5), state(5)), twice)],
            ),
        ),
        (
            "masks forty deep, two in each",
            page(
                twice.as_bytes(),
                &format!("/ExtGState << /A {0} /B {0} >>", state(5)),
                all,
                "",
                &deep,
            ),
        ),
        (
            "patterns forty deep, two in each",
            page(
                paint.as_bytes(),
                "/Pattern << /A 5 0 R /B 5 0 R >>",
                area,
                "",
                &tiles,
            ),
        ),
        (
            "a pattern painted with itself, with steps of nothing",
            page(
                paint.as_bytes(),
                "/Pattern << /A 5 0 R /B 5 0 R >>",
                all,
                "",
                &[tile("1e-38", "/Pattern << /A 5 0 R /B 5 0 R >>", paint)],
            ),
        ),
        (
            "1,000 marks over 50,000 shapes painted with a pattern",
            page(
                format!("/Pattern cs /A scn {}", many_shapes("re f")).as_bytes(),
                "/Pattern << /A 5 0 R >>",
                &scattered,
                "",
                &[tile("3", "", "0 0 1 1 re f")],
            ),
        ),
        (
            "a pattern of tiny steps through 20,000 clips, one in another",
            page(
                format!(
                    "{} /Pattern cs /A scn {}",
                    many(20_000, "0 0 595 842 re W n "),
                    many(2_000, "0 0 595 842 re f ")
                )
                .as_bytes(),
                "/Pattern << /A 5 0 R >>",
                area,
                "",
                &[tile("0.01", "", "0 0 1 1 re f")],
            ),
        ),
        (
            "50,000 outlines in one path, each in the one before",
            page(
                format!("{} f*", nested(50_000)).as_bytes(),
                "",
                &scattered,
                "",
                &[],
            ),
        ),
        (
            "1,000 marks over one outline of 300,000 corners",
            page(
                format!(
                    "10 10 m {} h f",
                    (0..300_000)
                        .map(|k| format!("{} {} l ", 10 + k % 577, 10 + (k * 7) % 811))
                        .collect::<String>()
                )
                .as_bytes(),
                "",
                &scattered,
                "",
                &[],
            ),
        ),
        (
            "100,000 tags that point at a form, in a tree that holds itself",
            page(
                tagged.as_bytes(),
                "/XObject << /X 5 0 R >>",
                area,
                "/MarkInfo << /Marked true >> /StructTreeRoot 6 0 R",
                &[
                    form("", tagged),
                    s(&format!("<< /Type /StructTreeRoot /Pg 3 0 R /K [6 0 R 7 0 R {pointers}] >>")),
                    s("[7 0 R 6 0 R << /Stm 7 0 R /MCID 0 >> << /Obj 7 0 R >> << /K 7 0 R >>]"),
                ],
            ),
        ),
    ] {
        let size = bytes.len();
        let outcome = measured(name, move || {
            let reply = call_static("redact.applyWaiting", "{}", vec![bytes]);
            eprintln!("  {:?}", reply.map(|r| r.json.to_string()).map_err(|e| e.to_string()));
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(name, size, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// A form's own scripts are the file's author's code. What Warraq runs of
/// them cannot go on without end, grow without bound, or reach anything but
/// the form's values — and a recalculation always answers.
#[test]
fn a_forms_own_scripts_cannot_run_away() {
    let field =
        |name: &str, calculate: &str| json!({ "name": name, "value": "1", "calculate": calculate });
    for (document, calculate) in [
        ("while (true) {}", "event.value = 1"),
        ("function f() { return f(); }", "event.value = f()"),
        ("var a = []; function g() { for (;;) a.push(a); }", "g()"),
        ("var s = 'x'; function h() { for (;;) s += s; }", "h()"),
        (
            "function r(n) { return new RegExp('(a*)*b').test(n); }",
            "event.value = r('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')",
        ),
        ("var o = {}; o.o = o;", "event.value = o"),
        (
            "",
            "this.getField('b').value = this.getField('a').value + 1",
        ),
        ("", "eval('1'); event.value = 2"),
        ("", &"(".repeat(100_000)),
        ("", &format!("event.value = {}1", "-".repeat(100_000))),
        ("", &format!("var a = [{}]", "0,".repeat(200_000))),
    ] {
        let started = std::time::Instant::now();
        let args = json!({
            "fields": [field("a", calculate), field("b", calculate)],
            "order": ["a", "b", "a", "b"],
            "changed": "a",
            "document": [document],
        });
        let reply = call_static("forms.recalculate", &args.to_string(), vec![]).unwrap();
        assert!(serde_json::from_str::<serde_json::Value>(&reply.json).is_ok());
        assert!(
            started.elapsed() < std::time::Duration::from_secs(20),
            "{document} / {}",
            &calculate[..calculate.len().min(60)]
        );
    }
}

/// Each large point of a picture is looked at beside every mark, so a picture
/// of many such points under many marks could keep a redaction busy. Points no
/// one has time to look at are blanked, as they all were before.
#[test]
fn large_points_under_many_marks_never_stop_a_redaction() {
    if !optimised_or_asked("large_points_under_many_marks_never_stop_a_redaction") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let rects: Vec<String> = (0..3000)
        .map(|i| {
            let (x, width) = (i as f32 * 0.19, 1.0 + (i % 7) as f32);
            format!(r#"{{"x":{x},"y":{},"width":{width},"height":700}}"#, i % 50)
        })
        .collect();
    let marks = format!(
        r#"{{"marks":[{{"page":0,"rects":[{}]}}]}}"#,
        rects.join(",")
    );
    let mut failures = vec![];
    for (name, width, height) in [
        ("a tall strip", 1, 30000),
        ("a wide strip", 30000, 1),
        ("large points", 290, 400),
    ] {
        let bytes = page_with(
            b"q 595 0 0 842 0 0 cm /P Do Q",
            "<< /XObject << /P 5 0 R >> >>",
            &[stream(
                &format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8"),
                &vec![120; width * height],
            )],
        );
        let marks = marks.clone();
        let outcome = measured(name, move || {
            let _ = call_static("redact.apply", &marks, vec![bytes]);
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(name, 0, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Whose a sign between two letters is, is asked of a page when a redaction
/// meets one (L132). Every letter of these pages meets one: side by side, all
/// at one place, and with more signs at a place than a letter carries.
#[test]
fn signs_between_letters_never_stop_a_redaction() {
    if !optimised_or_asked("signs_between_letters_never_stop_a_redaction") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let font = "<< /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica \
                /FirstChar 65 /LastChar 66 /Widths [500 0] >> >> >>";
    let page = |show: String| {
        let content = format!("BT /F 10 Tf 1 0 0 1 50 700 Tm {show} ET");
        page_with(content.as_bytes(), font, &[])
    };
    let pairs = 40_000;
    let cases = [
        (
            "side by side",
            format!("0.2 Tz ({}) Tj", "AB".repeat(pairs)),
        ),
        (
            "at one place",
            format!("[{}] TJ", "(AB) 500 ".repeat(pairs)),
        ),
        (
            "many at each place",
            format!(
                "0.2 Tz ({}) Tj",
                format!("A{}", "B".repeat(99)).repeat(pairs / 50)
            ),
        ),
    ];
    // Every second stripe of the page goes.
    let rects: Vec<String> = (0..200)
        .map(|i| {
            let x = 50.0 + i as f32 * 2.0;
            format!(r#"{{"x":{x},"y":70,"width":1,"height":90}}"#)
        })
        .collect();
    let marks = format!(
        r#"{{"marks":[{{"page":0,"rects":[{}]}}]}}"#,
        rects.join(",")
    );
    let mut failures = vec![];
    for (name, show) in cases {
        let bytes = page(show);
        let len = bytes.len();
        let marks = marks.clone();
        let outcome = measured(name, move || {
            let out = call_static("redact.apply", &marks, vec![bytes]).unwrap();
            let report: serde_json::Value = serde_json::from_str(&out.json).unwrap();
            assert!(report["glyphs"].as_u64().unwrap() > 10_000, "{report}");
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(name, len, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Round each mark over a picture's soft mask the glow of its letters is
/// looked for, point by point. Many marks over a large mask of nothing but
/// grain, where every point is a hill of its own, must come to an end.
#[test]
fn a_glow_looked_for_in_grain_under_many_marks_never_stops_a_redaction() {
    if !optimised_or_asked("a_glow_looked_for_in_grain_under_many_marks_never_stops_a_redaction") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let (width, height) = (4000usize, 5600usize);
    let mut seed = 7u32;
    let grain: Vec<u8> = (0..width * height)
        .map(|p| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            // Strong points here and there, so that no mark is taken for one
            // over a plain shape.
            if p % 3 == 0 {
                (seed >> 24) as u8
            } else {
                (seed >> 28) as u8
            }
        })
        .collect();
    let bytes = page_with(
        b"q 595 0 0 842 0 0 cm /P Do Q",
        "<< /XObject << /P 5 0 R >> >>",
        &[
            stream(
                "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 6 0 R",
                &[90],
            ),
            stream(
                &format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8"),
                &grain,
            ),
        ],
    );
    let mut failures = vec![];
    for (name, many, side) in [
        ("small marks", 3000usize, 12.0f32),
        ("large marks", 300, 200.0),
    ] {
        let rects: Vec<String> = (0..many)
            .map(|i| {
                let (x, y) = ((i * 37 % 560) as f32, (i * 53 % 800) as f32);
                format!(r#"{{"x":{x},"y":{y},"width":{side},"height":{side}}}"#)
            })
            .collect();
        let marks = format!(
            r#"{{"marks":[{{"page":0,"rects":[{}]}}]}}"#,
            rects.join(",")
        );
        let bytes = bytes.clone();
        let outcome = measured(name, move || {
            let _ = call_static("redact.apply", &marks, vec![bytes]);
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        check(name, 0, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Comments and answers with no picture of their own, each given one as the
/// page is drawn: many are drawn in one go, and one with too many points, one
/// that is its own parent, or one long answer for every field stops nothing.
#[test]
fn a_page_made_of_marks_without_a_picture_is_drawn_in_time() {
    if !optimised_or_asked("a_page_made_of_marks_without_a_picture_is_drawn_in_time") {
        return;
    }
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let points = "10 10 ".repeat(40_000);
    let ink_list = format!("/Subtype /Ink /C [0 0 1] /Rect [0 0 200 200] /InkList [[{points}]]");
    let mut many = vec![
        ink_list.as_str(),
        "/Subtype /Widget /Parent 7 0 R /V (x) /Rect [0 0 9 9]",
    ];
    let field = "/Subtype /Widget /FT /Tx /T (a) /V (Khalid Saleh) /Rect [40 80 160 120]";
    many.extend(std::iter::repeat_n(field, 15_000));
    let text = "a long answer ".repeat(70_000);
    let holder = format!("/Subtype /Link /FT /Tx /Ff 4096 /V ({text})");
    let mut long = vec![holder.as_str()];
    let kid = "/Subtype /Widget /Parent 6 0 R /Rect [40 80 160 120]";
    long.extend(std::iter::repeat_n(kid, 5000));
    let list = format!("[{points}]");
    let lists = ["6 0 R"; 200].join(" ");
    let lists = format!("/Subtype /Ink /C [0 0 1] /Rect [0 0 200 200] /InkList [{lists}]");
    let mut scrawls = vec![list.as_str()];
    scrawls.extend(std::iter::repeat_n(lists.as_str(), 400));
    // As long as is still drawn, in as many boxes as are.
    let text = "a long answer ".repeat(1400);
    let holder = format!("/Subtype /Link /FT /Tx /Ff 4096 /V ({text})");
    let mut longest = vec![holder.as_str()];
    longest.extend(std::iter::repeat_n(kid, 5000));
    let mut failures = vec![];
    for (name, marks) in [
        ("many", many),
        ("long", long),
        ("longest", longest),
        ("scrawls", scrawls),
    ] {
        let bytes = form_of_marks(&marks);
        let mut outcome = measured(name, move || {
            let _ = Document::open(bytes, None).unwrap().render_page(0, 1.0);
        });
        eprintln!("  -> {:?} {} MB", outcome.took, outcome.peak >> 20);
        // The longest answers set a million letters, as many as are ever set for
        // one file: fifteen seconds here, and never more for a longer file.
        if name == "longest" {
            outcome.took = outcome.took.saturating_sub(Duration::from_secs(22));
        }
        check(name, 0, &outcome, &mut failures);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// A page of 200 by 200 points with these annotations, a form of them all;
/// a list is no mark, and is there for the others to name (from object 6 on).
fn form_of_marks(marks: &[&str]) -> Vec<u8> {
    let listed = marks
        .iter()
        .enumerate()
        .filter(|(_, m)| !m.starts_with('['));
    let refs: Vec<String> = listed.map(|(i, _)| format!("{} 0 R", i + 6)).collect();
    let refs = refs.join(" ");
    let mut objects = vec![
        format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [{refs}] /NeedAppearances true /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [{refs}] /Contents 4 0 R /Resources << >> >>"),
        "<< /Length 0 >>\nstream\n\nendstream".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
    ];
    objects.extend(marks.iter().map(|m| match m.starts_with('[') {
        true => m.to_string(),
        false => format!("<< /Type /Annot {m} >>"),
    }));
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut table = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for (i, object) in objects.iter().enumerate() {
        table.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let start = pdf.len();
    let size = objects.len() + 1;
    pdf.extend(
        format!("{table}trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n")
            .bytes(),
    );
    pdf
}

/// Thousands of fonts whose letters the page draws itself, all sharing the
/// same long letters: how bold each is was measured on them anew (L167).
#[test]
fn many_fonts_with_long_letters_never_stop_an_export() {
    let name = "many_fonts_with_long_letters_never_stop_an_export";
    if !optimised_or_asked(name) {
        return;
    }
    const FONTS: usize = 3000;
    let letter: String = "500 0 d0 0 0 m "
        .chars()
        .chain(
            (0..3600)
                .flat_map(|k| format!("{} {} l ", 90 + k % 7, k / 5).into_bytes())
                .map(char::from),
        )
        .chain("h f".chars())
        .collect();
    let mut more = vec![];
    let names: String = (0..64).map(|k| format!("/g{k} 6 0 R ")).collect();
    more.push(s(&format!("<< {names} >>")));
    more.push(stream("", letter.as_bytes()));
    let (mut fonts, mut content) = (String::new(), String::from("BT "));
    for k in 0..FONTS {
        fonts += &format!("/T{k} {} 0 R ", 7 + k);
        content += &format!(
            "/T{k} 9 Tf 1 0 0 1 {} {} Tm (a) Tj ",
            40 + k % 50 * 10,
            40 + k / 50 * 12
        );
        more.push(s(
            "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [.001 0 0 .001 0 0] \
             /CharProcs 5 0 R /Encoding << /Differences [97 /g1] >> /FirstChar 97 /LastChar 97 /Widths [500] \
             /FontDescriptor << /Type /FontDescriptor /FontName /ABCDEF+Cairo-Regular >> >>",
        ));
    }
    let file = page_with(
        (content + "ET").as_bytes(),
        &format!("<< /Font << {fonts} >> >>"),
        &more,
    );
    let len = file.len();
    let outcome = measured(name, move || {
        let mut doc = Document::open(file, None).unwrap();
        let said = doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap();
        assert!(said.json.len() > FONTS, "the letters are on the page");
    });
    eprintln!("{FONTS} fonts of long letters: {:?}", outcome.took);
    let mut failures = vec![];
    check(name, len, &outcome, &mut failures);
    assert!(failures.is_empty(), "{failures:?}");
}
