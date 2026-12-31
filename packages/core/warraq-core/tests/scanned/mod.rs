//! The made-up scanned forms (`tests/fixtures/forms-scanned`) with the true
//! places of their blanks, and how well `forms.detect` finds them: used by
//! `tests/tool_forms_scanned.rs`, which holds the engine to it, and by
//! `examples/detect_fields.rs --scans`, which prints the numbers.
//!
//! A blank counts as found only when a proposal of its kind (a tick, or
//! something to write in) lies over it: most of its length and of its height.
//! Each proposal answers for one blank; every other proposal is wrong.
#![allow(dead_code)]
use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{json, Value};
use warraq_core::{call_static, Reply};

#[derive(Deserialize)]
pub struct Truth {
    pub layouts: BTreeMap<String, Layout>,
    pub files: Vec<File>,
}

/// What is drawn on a page, before the scanner turned it.
#[derive(Deserialize)]
pub struct Layout {
    pub width: f32,
    pub height: f32,
    pub blanks: Vec<Blank>,
    pub words: Vec<Word>,
}

#[derive(Deserialize, Clone)]
pub struct Blank {
    /// `line`, `dots`, `box`, `cell`, `caption` (the free part of a cell with
    /// its label small at the top), `tick`, `circle` or `comb`.
    pub shape: String,
    pub kind: String,
    /// `[x0, top, x1, bottom]`, in the page before it was turned.
    pub rect: [f32; 4],
    pub label: String,
    /// The same label in the form's other language: either names the blank.
    #[serde(default)]
    pub also: Option<String>,
    #[serde(default)]
    pub comb: Option<usize>,
    /// `page` for the few a page draws itself; `picture` when left out.
    #[serde(default)]
    pub from: Option<String>,
}

#[derive(Deserialize)]
pub struct Word {
    pub text: String,
    pub bbox: [f32; 4],
}

#[derive(Deserialize)]
pub struct File {
    /// `first`, the forms detection was built on; `held-out`, drawn after it
    /// was written; `later`, drawn after it was made better on those.
    pub set: String,
    pub file: String,
    pub layout: String,
    pub worn: bool,
    /// Degrees counter-clockwise the page was turned on the scanner.
    pub angle: f32,
    /// For a photo of a sheet: where its corners are on the page, clockwise
    /// from the top left, and the page's own size.
    #[serde(default)]
    pub corners: Option<[[f32; 2]; 4]>,
    #[serde(default)]
    pub page: Option<[f32; 2]>,
}

pub fn repo() -> String {
    format!("{}/../../..", env!("CARGO_MANIFEST_DIR"))
}

pub fn folder() -> String {
    format!("{}/tests/fixtures/forms-scanned", repo())
}

pub fn truth_in(folder: &str) -> Truth {
    let text = std::fs::read_to_string(format!("{folder}/truth.json")).expect("truth.json");
    serde_json::from_str(&text).expect("truth.json parses")
}

pub fn json_of(reply: &Reply) -> Value {
    serde_json::from_str(&reply.json).unwrap()
}

/// `forms.detect` on one page's file, with `args`; its first page's answer.
pub fn detect(pdf: Vec<u8>, args: Value) -> Value {
    let reply = call_static("forms.detect", &args.to_string(), vec![pdf]).expect("detects");
    json_of(&reply)["pages"][0].clone()
}

/// The words of a layout as a host that read the page passes them.
pub fn words_of(layout: &Layout, angle: f32) -> Value {
    given(layout, angle, |r| r)
}

/// The same for a file: on a photo, a host reads the words where they lie on
/// the page turned back by its angle.
pub fn words_on(layout: &Layout, file: &File) -> Value {
    let (Some(corners), Some([width, height])) = (file.corners, file.page) else {
        return words_of(layout, file.angle);
    };
    let page = Layout {
        width,
        height,
        blanks: Vec::new(),
        words: Vec::new(),
    };
    given(layout, file.angle, |r| {
        turned(photographed(r, layout, corners).0, &page, -file.angle)
    })
}

fn given(layout: &Layout, angle: f32, at: impl Fn([f32; 4]) -> [f32; 4]) -> Value {
    let words: Vec<Value> = layout
        .words
        .iter()
        .map(|w| json!({ "text": w.text, "bbox": at(w.bbox) }))
        .collect();
    json!([{ "index": 0, "angle": angle, "words": words }])
}

/// Where a box of the straight page lies on the page turned by `angle`
/// degrees counter-clockwise about its middle: its middle moved, its sides
/// still along the page's.
pub fn turned(rect: [f32; 4], layout: &Layout, angle: f32) -> [f32; 4] {
    let (sin, cos) = angle.to_radians().sin_cos();
    let (px, py) = (layout.width / 2.0, layout.height / 2.0);
    let (cx, cy) = ((rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0);
    let (dx, dy) = (cx - px, cy - py);
    let (x, y) = (px + dx * cos + dy * sin, py - dx * sin + dy * cos);
    let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
    [x - w / 2.0, y - h / 2.0, x + w / 2.0, y + h / 2.0]
}

/// Where a box of the sheet lies in a photo of it, as `turned` says it, and
/// how much larger it is there.
fn photographed(rect: [f32; 4], layout: &Layout, corners: [[f32; 2]; 4]) -> ([f32; 4], f32) {
    // The unit square onto four corners.
    let [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners;
    let (dx1, dx2, sx) = (x1 - x2, x3 - x2, x0 - x1 + x2 - x3);
    let (dy1, dy2, sy) = (y1 - y2, y3 - y2, y0 - y1 + y2 - y3);
    let den = dx1 * dy2 - dx2 * dy1;
    let (g, h) = ((sx * dy2 - dx2 * sy) / den, (dx1 * sy - sx * dy1) / den);
    let at = |x: f32, y: f32| {
        let (u, v) = (x / layout.width, y / layout.height);
        let z = g * u + h * v + 1.0;
        (
            ((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / z,
            ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / z,
        )
    };
    let apart = |a: (f32, f32), b: (f32, f32)| (a.0 - b.0).hypot(a.1 - b.1);
    let (cx, cy) = ((rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0);
    let (x, y) = at(cx, cy);
    let w = apart(at(rect[0], cy), at(rect[2], cy));
    let h = apart(at(cx, rect[1]), at(cx, rect[3]));
    (
        [x - w / 2.0, y - h / 2.0, x + w / 2.0, y + h / 2.0],
        w / (rect[2] - rect[0]).max(0.01),
    )
}

/// Where a blank lies on the page of a file, and how much larger it is there.
fn placed(rect: [f32; 4], layout: &Layout, file: &File) -> ([f32; 4], f32) {
    match file.corners {
        Some(corners) => photographed(rect, layout, corners),
        None => (turned(rect, layout, file.angle), 1.0),
    }
}

fn rect_of(field: &Value) -> [f32; 4] {
    let r = field["rect"].as_array().expect("a rect");
    std::array::from_fn(|i| r[i].as_f64().unwrap() as f32)
}

/// Shared length of two spans, over their union and over the shorter one.
fn shared(a: (f32, f32), b: (f32, f32)) -> (f32, f32) {
    let both = (a.1.min(b.1) - a.0.max(b.0)).max(0.0);
    let union = a.1.max(b.1) - a.0.min(b.0);
    let least = (a.1 - a.0).min(b.1 - b.0);
    (both / union.max(0.01), both / least.max(0.01))
}

/// Whether a proposal is this blank's, which lies `at`, `scale` times as
/// large as on paper.
fn over(blank: &Blank, (at, scale): ([f32; 4], f32), field: &Value) -> bool {
    let r = rect_of(field);
    if (blank.kind == "checkbox") != (field["kind"] == "checkbox") {
        return false;
    }
    let across = shared((at[0], at[2]), (r[0], r[2])).0;
    let down = shared((at[1], at[3]), (r[1], r[3]));
    match blank.shape.as_str() {
        "tick" | "circle" => across >= 0.5 && down.0 >= 0.5,
        // How far up one writes above a line is a choice; that it is on the
        // line is not.
        "line" | "dots" => across >= 0.7 && down.1 >= 0.6 && (r[3] - at[3]).abs() <= 5.0 * scale,
        _ => across >= 0.7 && down.0 >= 0.6,
    }
}

/// How one file did.
#[derive(Debug, Default, Clone)]
pub struct Score {
    pub set: String,
    pub file: String,
    pub worn: bool,
    pub truth: usize,
    pub found: usize,
    pub wrong: Vec<String>,
    pub missed: Vec<String>,
    /// Of the blanks found that have a label: how many got it, and the kind.
    pub labelled: usize,
    pub named: usize,
    pub typed: usize,
    pub misnamed: Vec<String>,
    /// Rows of letter boxes found, and those with the right count.
    pub combs: usize,
    pub counted: usize,
    /// How long the call took, in milliseconds.
    pub took: f64,
}

impl Score {
    pub fn recall(&self) -> f32 {
        if self.truth == 0 {
            1.0
        } else {
            self.found as f32 / self.truth as f32
        }
    }

    pub fn precision(&self) -> f32 {
        let all = self.found + self.wrong.len();
        if all == 0 {
            1.0
        } else {
            self.found as f32 / all as f32
        }
    }

    pub fn add(&mut self, other: &Score) {
        self.truth += other.truth;
        self.found += other.found;
        self.wrong.extend(other.wrong.iter().cloned());
        self.missed.extend(other.missed.iter().cloned());
        self.labelled += other.labelled;
        self.named += other.named;
        self.typed += other.typed;
        self.misnamed.extend(other.misnamed.iter().cloned());
        self.combs += other.combs;
        self.counted += other.counted;
    }
}

fn loose(name: &str) -> String {
    let (folded, _) =
        warraq_text::normalize_for_search(name, &warraq_text::SearchNormalization::default());
    folded
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether a name says what a label says: one within the other, or the same
/// words the other way round, as two languages on one row may be read.
fn names(name: &str, label: &str) -> bool {
    let (a, b) = (loose(name), loose(label));
    let words = |s: &str| {
        s.split(' ')
            .map(str::to_string)
            .collect::<std::collections::BTreeSet<_>>()
    };
    !a.is_empty() && (a.contains(&b) || b.contains(&a) || words(&a) == words(&b))
}

/// Scores one page's answer against what is on it.
pub fn score(file: &File, layout: &Layout, page: &Value) -> Score {
    let none = vec![];
    let fields = page["fields"].as_array().unwrap_or(&none);
    let mut out = Score {
        set: file.set.clone(),
        file: file.file.clone(),
        worn: file.worn,
        truth: layout.blanks.len(),
        ..Default::default()
    };
    let mut used = vec![false; fields.len()];
    for blank in &layout.blanks {
        let at = placed(blank.rect, layout, file);
        let hit = (0..fields.len()).find(|&i| !used[i] && over(blank, at, &fields[i]));
        let Some(i) = hit else {
            out.missed.push(format!(
                "{} {:?} at {:?}",
                blank.shape,
                blank.label,
                at.0.map(|v| v.round())
            ));
            continue;
        };
        used[i] = true;
        out.found += 1;
        let field = &fields[i];
        if let Some(n) = blank.comb {
            out.combs += 1;
            if field["comb"].as_u64() == Some(n as u64) {
                out.counted += 1;
            }
        }
        if !blank.label.is_empty() {
            out.labelled += 1;
            let name = field["name"].as_str().unwrap_or_default();
            let labels = std::iter::once(&blank.label).chain(&blank.also);
            if field["named"] == true && labels.into_iter().any(|l| names(name, l)) {
                out.named += 1;
            } else {
                out.misnamed
                    .push(format!("{:?} for {:?}", name, blank.label));
            }
            if field["kind"] == blank.kind.as_str() {
                out.typed += 1;
            }
        }
    }
    for (i, field) in fields.iter().enumerate() {
        if !used[i] {
            out.wrong.push(format!(
                "{} {} {} at {:?}",
                field["kind"].as_str().unwrap_or("?"),
                field["source"].as_str().unwrap_or("?"),
                field["name"].as_str().unwrap_or("?"),
                rect_of(field).map(|v| v.round())
            ));
        }
    }
    out
}

/// Every file of a set scored, with the words of each page passed or not.
pub fn run(folder: &str, set: &str, with_words: bool) -> Vec<Score> {
    let truth = truth_in(folder);
    truth
        .files
        .iter()
        .filter(|f| f.set == set)
        .map(|file| {
            let layout = &truth.layouts[&file.layout];
            let pdf = std::fs::read(format!("{folder}/{}", file.file)).expect("a fixture");
            let args = if with_words {
                json!({ "words": words_on(layout, file) })
            } else {
                json!({})
            };
            let start = std::time::Instant::now();
            let page = detect(pdf, args);
            let took = start.elapsed().as_secs_f64() * 1000.0;
            Score {
                took,
                ..score(file, layout, &page)
            }
        })
        .collect()
}
