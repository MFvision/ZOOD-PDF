//! The on-device engine over standard input and output, for measuring the
//! assistant by hand with the real model and the interface's own code:
//!
//! ```text
//! cargo run --release --example ai_stdio -- path/to/model.gguf [path/to/mmproj.gguf]
//! ```
//!
//! One JSON object a line in, one or more a line out:
//!
//! - `{"op":"generate","messages":[…],"maxTokens":N,"contextTokens":N}`
//!   (and, when wanted, `"grammar"`, `"model"`: its catalogue id, and
//!   `"keepInstructions"`) →
//!   `{"token":"…"}` for each piece, then `{"done":{…}}` or `{"error":"…"}`;
//!   `"maxMs"` is the request's time limit, as the island gives each step;
//!   `"picture"` is a PNG file the model is shown, when the model's
//!   projector was given as the second argument: it is made as small as the
//!   picture of the screen the host takes (`ask::eye::shrink`) and put
//!   before the person's last words, as `ask_think` puts it;
//! - `{"op":"cancel"}` while an answer is written stops it, as the island's
//!   Stop does (`{"error":"E_CANCELLED: …"}`);
//! - `{"op":"count","text":"…"}` → `{"count":N}`;
//! - `{"op":"memory"}` → `{"peakMiB":N}`, the process's peak so far.
//!
//! `packages/ui/src/ai/chat/realModel.test.ts` drives it: the chat's own
//! chunking, analysis and answering, against `Engine::generate` — everything
//! but the webview's message channel. So does Ask ZOOD's exam
//! (`packages/ui/src/ask/exam.test.ts`). Never part of the app.
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};

use serde::Deserialize;
use serde_json::json;
use warraq_desktop_lib::ai::{Engine, GenerateRequest, Media, Message, MEDIA_MARKER};
use warraq_desktop_lib::ask::eye;
use warraq_desktop_lib::remote::clip;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Op {
    #[serde(rename_all = "camelCase")]
    Generate {
        messages: Vec<Message>,
        max_tokens: u32,
        #[serde(default)]
        context_tokens: Option<u32>,
        /// The system turn repeats: kept the first time it is read.
        #[serde(default)]
        keep_instructions: bool,
        /// The model's id in the catalogue, for what the engine does by it
        /// (a model that thinks is told not to).
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        grammar: Option<String>,
        /// The request's time limit, as the island gives each step one.
        #[serde(default)]
        max_ms: Option<u64>,
        /// A PNG file shown to the model as the picture of the screen is.
        #[serde(default)]
        picture: Option<PathBuf>,
    },
    /// Stops the answer being written, as the island's Stop does.
    Cancel,
    Count {
        text: String,
    },
    Memory,
}

fn peak_mib() -> f64 {
    #[cfg(unix)]
    {
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        // SAFETY: getrusage fills the struct handed to it.
        if unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) } == 0 {
            // macOS reports bytes; Linux kilobytes.
            let bytes = if cfg!(target_os = "macos") {
                usage.ru_maxrss as f64
            } else {
                usage.ru_maxrss as f64 * 1024.0
            };
            return bytes / (1024.0 * 1024.0);
        }
    }
    0.0
}

/// A PNG file as the model is shown the screen: no larger than the host's
/// own picture of it, RGB.
fn picture(path: &Path) -> Result<Media, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("E_ARGS: the picture: {e}"))?;
    let (width, height, rgba) = clip::decode_png(&bytes)
        .ok_or_else(|| "E_ARGS: the picture is not a PNG this can read".to_string())?;
    let (width, height, rgb) = eye::shrink(width as u32, height as u32, &rgba);
    Ok(Media::Picture { width, height, rgb })
}

fn main() {
    let mut args = std::env::args().skip(1);
    let model = PathBuf::from(
        args.next()
            .expect("usage: ai_stdio MODEL.gguf [MMPROJ.gguf]"),
    );
    let projector = args.next().map(PathBuf::from);
    // WARRAQ_AI_CPU=1 keeps the model off the graphics processor: what a machine without Metal does.
    let engine = if std::env::var_os("WARRAQ_AI_CPU").is_some() {
        Engine::load_on_processor(&model)
    } else {
        Engine::load_with_projector(&model, projector.as_deref())
    }
    .expect("model loads");
    let stdout = std::io::stdout();
    let say = |value: serde_json::Value| {
        let mut out = stdout.lock();
        let _ = writeln!(out, "{value}");
        let _ = out.flush();
    };
    say(json!({ "ready": true }));
    // Lines are read on a thread of their own, so a Stop is heard while an
    // answer is being written: it sets the flag the engine looks at; every
    // other line waits its turn.
    let cancel = Arc::new(AtomicBool::new(false));
    let (ops, queue) = mpsc::channel::<Result<Op, String>>();
    {
        let cancel = cancel.clone();
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let op = match serde_json::from_str::<Op>(&line) {
                    Ok(Op::Cancel) => {
                        cancel.store(true, Ordering::Relaxed);
                        continue;
                    }
                    // A new request is not stopped by a Stop meant for the one before.
                    Ok(op @ Op::Generate { .. }) => {
                        cancel.store(false, Ordering::Relaxed);
                        Ok(op)
                    }
                    Ok(op) => Ok(op),
                    Err(e) => Err(format!("E_ARGS: {e}")),
                };
                if ops.send(op).is_err() {
                    break;
                }
            }
        });
    }
    for op in queue {
        match op {
            Err(e) => say(json!({ "error": e })),
            Ok(Op::Cancel) => {}
            Ok(Op::Memory) => say(json!({ "peakMiB": peak_mib() })),
            Ok(Op::Count { text }) => match engine.count_tokens(&text) {
                Ok(count) => say(json!({ "count": count })),
                Err(e) => say(json!({ "error": e })),
            },
            Ok(Op::Generate {
                mut messages,
                max_tokens,
                context_tokens,
                keep_instructions,
                model,
                grammar,
                max_ms,
                picture: shown,
            }) => {
                let mut media = Vec::new();
                if let Some(path) = shown {
                    let last = messages.iter_mut().rev().find(|m| m.role == "user");
                    match (picture(&path), last) {
                        (Ok(one), Some(last)) => {
                            last.content = format!("{MEDIA_MARKER}\n{}", last.content);
                            media.push(one);
                        }
                        (Err(e), _) => {
                            say(json!({ "error": e }));
                            continue;
                        }
                        (_, None) => {
                            say(json!({ "error": "E_ARGS: nothing to ask" }));
                            continue;
                        }
                    }
                }
                let request = GenerateRequest {
                    id: "stdio".into(),
                    model: model.unwrap_or_else(|| "stdio".into()),
                    messages,
                    grammar,
                    max_tokens,
                    context_tokens,
                    keep_instructions,
                    max_ms,
                    media,
                };
                match engine.generate(&request, &cancel, |piece| say(json!({ "token": piece }))) {
                    Ok(done) => say(json!({ "done": done })),
                    Err(e) => say(json!({ "error": e })),
                }
            }
        }
    }
}
