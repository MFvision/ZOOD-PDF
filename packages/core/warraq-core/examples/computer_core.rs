//! The web app with the engine of the Mac app behind it, so that any browser
//! test can be run as that app is built: PDFium paints, and the engine is
//! native code. The pages come from `apps/web/dist`; in the place
//! of the engine's worker stands one that asks here, in the words of the
//! desktop's own commands (`core_bridge.rs`, `host-tauri.ts`).
//!
//!     computer_core <port> <apps/web/dist> <stand-in worker.js>
//!
//! `apps/web/playwright.computer.config.ts` starts it. It listens on this
//! machine only, and is no part of any app.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use warraq_core::Document;

type Headers = HashMap<String, String>;
/// What a command answers: bytes as they are, or JSON.
enum Said {
    Raw(Vec<u8>),
    Json(Value),
}
type Answer = Result<Said, String>;
struct Job {
    command: String,
    headers: Headers,
    body: Vec<u8>,
    reply: Sender<Answer>,
}

fn main() {
    let mut args = std::env::args().skip(1);
    let port = args.next().expect("a port");
    let root = PathBuf::from(args.next().expect("the built web app"));
    let worker = std::fs::read(args.next().expect("the stand-in worker")).expect("read");
    let probe = warraq_render::pdfium_backend::PdfiumDoc::open(Vec::new(), None);
    let bound = !matches!(&probe, Err(e) if e.to_string().contains("library not found"));
    assert!(
        bound,
        "PDFium was not found: name its folder in PDFIUM_LIB_DIR"
    );
    let (jobs, asked) = channel::<Job>();
    std::thread::Builder::new()
        .stack_size(8 * 1024 * 1024)
        .spawn(move || {
            let mut open = Open::default();
            let told = std::env::var_os("ZOOD_COMPUTER_LOG").is_some();
            for job in asked {
                if told {
                    let op = job.headers.get("x-warraq-op").map_or("", |op| op);
                    let args = String::from_utf8_lossy(&job.body[..job.body.len().min(300)]);
                    eprintln!("{} {op} {} bytes {args:?}", job.command, job.body.len());
                }
                let said = catch_unwind(AssertUnwindSafe(|| {
                    open.answer(&job.command, &job.headers, job.body)
                }));
                let said = said.unwrap_or_else(|_| Err("E_CORE: internal error".into()));
                let _ = job.reply.send(said);
            }
        })
        .expect("a thread");
    let listener = TcpListener::bind(format!("127.0.0.1:{port}")).expect("the port is free");
    for stream in listener.incoming().flatten() {
        let (root, worker, jobs) = (root.clone(), worker.clone(), jobs.clone());
        std::thread::spawn(move || {
            let _ = serve(stream, &root, &worker, &jobs);
        });
    }
}

fn serve(stream: TcpStream, root: &Path, worker: &[u8], jobs: &Sender<Job>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut first = String::new();
    reader.read_line(&mut first)?;
    let mut headers = Headers::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let Some((name, value)) = line.trim_end().split_once(':') else {
            break;
        };
        headers.insert(name.to_ascii_lowercase(), value.trim().to_string());
    }
    let path = first.split(' ').nth(1).unwrap_or("/");
    let path = path.split(['?', '#']).next().unwrap_or("/").to_string();
    if let Some(command) = path.strip_prefix("/__core/") {
        let size = headers.get("content-length").and_then(|n| n.parse().ok());
        let mut body = vec![0; size.unwrap_or(0)];
        reader.read_exact(&mut body)?;
        let (reply, said) = channel();
        let command = command.to_string();
        let _ = jobs.send(Job {
            command,
            headers,
            body,
            reply,
        });
        let gone = Err("E_CORE: the core thread is gone".to_string());
        return match said.recv().unwrap_or(gone) {
            Ok(Said::Raw(bytes)) => send(stream, 200, "application/octet-stream", &bytes),
            Ok(Said::Json(value)) => send(
                stream,
                200,
                "application/json",
                value.to_string().as_bytes(),
            ),
            // Not as a failed request, which the browser tests take for one that left the app.
            Err(error) => send(stream, 200, "text/plain; charset=utf-8", error.as_bytes()),
        };
    }
    let inside = Path::new(path.trim_start_matches('/'));
    let safe = inside
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let mut file = root.join(if safe {
        inside
    } else {
        Path::new("index.html")
    });
    if file.is_dir() {
        file = root.join("index.html");
    }
    let name = file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let Ok(mut bytes) = std::fs::read(&file) else {
        return send(stream, 404, "text/plain", b"not here");
    };
    // The engine's worker is the one that loads the engine.
    let engine = b"warraq_core-";
    if name.starts_with("worker-") && bytes.windows(engine.len()).any(|at| at == engine) {
        bytes = worker.to_vec();
    }
    let kind = match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json",
        "svg" => "image/svg+xml",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    send(stream, 200, kind, &bytes)
}

fn send(mut stream: TcpStream, status: u16, kind: &str, body: &[u8]) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status} -\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)?;
    stream.flush()
}

#[derive(Default)]
struct Open {
    documents: HashMap<u64, Document>,
    last: u64,
}

impl Open {
    /// The commands of `core_bridge.rs`, by their names there.
    fn answer(&mut self, command: &str, headers: &Headers, body: Vec<u8>) -> Answer {
        let text = |e: warraq_core::CoreError| e.to_string();
        match command {
            "core_version" => return Ok(Said::Json(json!(warraq_core::version()))),
            "core_engine" => return Ok(Said::Json(json!("pdfium+hayro"))),
            "doc_open" => {
                let password = headers.get("x-warraq-password-hex").map(|hex| unhex(hex));
                let document = Document::open(body, password.as_deref()).map_err(text)?;
                self.last += 1;
                self.documents.insert(self.last, document);
                return Ok(Said::Json(json!(self.last)));
            }
            "core_call" => {
                let op = headers.get("x-warraq-op").ok_or("E_ARGS: no op")?;
                let (args, blobs) =
                    unframed(&body).ok_or("E_ARGS: the request frame is cut short")?;
                let reply = match headers.get("x-warraq-handle").and_then(|n| n.parse().ok()) {
                    Some(handle) => self.get(handle)?.call(op, &args, blobs),
                    None => warraq_core::call_static(op, &args, blobs),
                }
                .map_err(text)?;
                return Ok(Said::Raw(framed(&reply.json, &reply.blobs)));
            }
            _ => {}
        }
        let args: Value = serde_json::from_slice(&body).map_err(|e| format!("E_ARGS: {e}"))?;
        let handle = args["handle"].as_u64().ok_or("E_ARGS: no handle")?;
        if command == "doc_close" {
            return Ok(Said::Json(json!(self.documents.remove(&handle).is_some())));
        }
        let document = self.get(handle)?;
        let page = args["index"].as_u64().unwrap_or(0) as usize;
        let number = |name: &str| args[name].as_f64().unwrap_or(0.0) as f32;
        let words = || args["text"].as_str().unwrap_or_default();
        let font = || -> Vec<u8> {
            let bytes = args["font"].as_array().into_iter().flatten();
            bytes.filter_map(|b| b.as_u64().map(|b| b as u8)).collect()
        };
        Ok(Said::Json(match command {
            "doc_page_count" => json!(document.page_count()),
            "doc_page_size" => json!(document.page_size(page).map_err(text)?),
            "doc_page_sizes" => {
                let sizes = (0..document.page_count()).map(|at| document.page_size(at));
                json!(sizes.collect::<Result<Vec<_>, _>>().map_err(text)?)
            }
            "doc_render_page" => {
                let drawn = document.render_page(page, number("scale")).map_err(text)?;
                let mut out = drawn.width.to_le_bytes().to_vec();
                out.extend(drawn.height.to_le_bytes());
                out.extend(&drawn.rgba);
                return Ok(Said::Raw(out));
            }
            "doc_extract_text" => json!(document.extract_text(page).map_err(text)?),
            "doc_text_lines" => {
                let lines = document.text_lines(page).map_err(text)?;
                let said = lines.into_iter().map(|line| {
                    json!({"text": line.text, "x": line.x, "y": line.y, "width": line.width,
                        "height": line.height, "direction": direction(line.direction)})
                });
                Value::Array(said.collect())
            }
            "doc_search" => json!(document.search(args["query"].as_str().unwrap_or_default())),
            "doc_metadata" => {
                json!(serde_json::to_string(&document.metadata()).map_err(|e| e.to_string())?)
            }
            "doc_paragraphs" => paragraphs(document, page).map_err(text)?,
            "doc_replace_paragraph" => {
                let at = args["para"].as_u64().unwrap_or(0) as usize;
                let done = document
                    .replace_paragraph(page, at, words(), &font())
                    .map_err(text)?;
                json!(serde_json::to_string(&done).map_err(|e| e.to_string())?)
            }
            "doc_add_text" => {
                let (x, y, size) = (number("x"), number("y"), number("size"));
                document
                    .add_text(page, x, y, size, words(), &font())
                    .map_err(text)?;
                Value::Null
            }
            "doc_save" => return Ok(Said::Raw(document.save().map_err(text)?)),
            other => return Err(format!("E_UNKNOWN: unknown command {other}")),
        }))
    }

    fn get(&mut self, handle: u64) -> Result<&mut Document, String> {
        let missing = || format!("E_NOT_FOUND: document {handle} is not open");
        self.documents.get_mut(&handle).ok_or_else(missing)
    }
}

fn direction(of: warraq_text::Direction) -> &'static str {
    match of {
        warraq_text::Direction::Rtl => "rtl",
        warraq_text::Direction::Ltr => "ltr",
    }
}

/// `ParagraphDto` of `core_bridge.rs`.
fn paragraphs(document: &Document, page: usize) -> Result<Value, warraq_core::CoreError> {
    let all = document.paragraphs(page)?.into_iter();
    let looks = document
        .paragraph_fonts(page)?
        .into_iter()
        .zip(document.paragraph_reach(page)?);
    let said = all
        .zip(looks)
        .enumerate()
        .map(|(index, (p, (font, reach)))| {
            let face = font.face.as_ref();
            json!({
                "index": index, "text": p.text,
                "x": p.bbox.0, "y": p.bbox.1, "width": p.bbox.2, "height": p.bbox.3,
                "direction": direction(p.direction),
                "alignment": match p.alignment {
                    warraq_text::Alignment::Start => "start",
                    warraq_text::Alignment::End => "end",
                    warraq_text::Alignment::Center => "center",
                    warraq_text::Alignment::Justify => "justify",
                },
                "fontSize": p.font_size, "lineCount": p.lines.len(),
                "fontFamily": face.map(|f| f.family.clone()).unwrap_or_default(),
                "fontWeight": face.map_or(400, |f| f.weight),
                "fontItalic": face.is_some_and(|f| f.italic),
                "fontClass": face.map_or("unknown", |f| f.class.as_str()),
                "ownFont": font.own_font, "movable": font.movable, "added": font.added,
                "run": font.run, "reach": reach,
            })
        });
    Ok(Value::Array(said.collect()))
}

fn unhex(hex: &str) -> String {
    let pairs = hex.as_bytes().chunks(2);
    let bytes = pairs.filter_map(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok());
    String::from_utf8_lossy(&bytes.collect::<Vec<u8>>()).into_owned()
}

/// `encode_frame` of `core_bridge.rs`.
fn framed(json: &str, blobs: &[Vec<u8>]) -> Vec<u8> {
    let mut out = (json.len() as u32).to_le_bytes().to_vec();
    out.extend(json.as_bytes());
    out.extend((blobs.len() as u32).to_le_bytes());
    for blob in blobs {
        out.extend((blob.len() as u32).to_le_bytes());
        out.extend(blob);
    }
    out
}

/// `decode_frame` of `core_bridge.rs`.
fn unframed(mut bytes: &[u8]) -> Option<(String, Vec<Vec<u8>>)> {
    fn number(bytes: &mut &[u8]) -> Option<usize> {
        let (head, rest) = bytes.split_first_chunk::<4>()?;
        *bytes = rest;
        Some(u32::from_le_bytes(*head) as usize)
    }
    fn part(bytes: &mut &[u8]) -> Option<Vec<u8>> {
        let size = number(bytes)?;
        let (head, rest) = bytes.split_at_checked(size)?;
        *bytes = rest;
        Some(head.to_vec())
    }
    let args = String::from_utf8(part(&mut bytes)?).ok()?;
    let count = number(&mut bytes)?;
    let blobs = (0..count)
        .map(|_| part(&mut bytes))
        .collect::<Option<_>>()?;
    Some((args, blobs))
}
