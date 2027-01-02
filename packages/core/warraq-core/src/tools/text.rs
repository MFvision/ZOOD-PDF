//! Edit PDF, text: words added to a page, and any of its paragraphs moved,
//! scaled, set again in other words or taken off (`crate::text`). On the
//! open document.
//!
//! Every place is in points from the top-left corner of the page as shown,
//! y down: the frame `Document::paragraphs` reports in. `para` is a
//! paragraph's index there; an answer's `para` is its index in a fresh
//! reading, since a paragraph of the page's own that is changed becomes a
//! block of its own, met where its words are now.
use serde::Deserialize;
use serde_json::json;
use warraq_pdf::ops::Words;

use super::{args, Reply};
use crate::{CoreError, Document};

#[derive(Deserialize)]
struct Add {
    page: usize,
    x: f32,
    y: f32,
    size: f32,
    /// A line for each of its own.
    text: String,
    /// Red, green and blue, 0 to 1; black without it.
    #[serde(default)]
    color: Option<[f32; 3]>,
    /// How far a line runs from `x` before it wraps; without it none does.
    #[serde(default)]
    width: Option<f32>,
}

#[derive(Deserialize)]
struct Which {
    page: usize,
    para: usize,
}

#[derive(Deserialize)]
struct Move {
    page: usize,
    para: usize,
    by: [f32; 2],
}

#[derive(Deserialize)]
struct Scale {
    page: usize,
    para: usize,
    factor: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Replace {
    page: usize,
    para: usize,
    text: String,
    #[serde(default)]
    by: Option<[f32; 2]>,
    #[serde(default)]
    width: Option<f32>,
    /// The text is set as it is. Without it a number that nobody touched is set
    /// so that it is seen as it was, whatever stands before it now.
    #[serde(default)]
    as_typed: bool,
}

/// The font beside the arguments; none asks for the paragraph's own.
fn font(blobs: Vec<Vec<u8>>) -> Vec<u8> {
    blobs.into_iter().next().unwrap_or_default()
}

fn finite(values: &[f32]) -> Result<(), CoreError> {
    if values.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(CoreError::Args("a place or a size is not a number".into()))
    }
}

pub fn call(
    doc: &mut Document,
    name: &str,
    json: &str,
    blobs: Vec<Vec<u8>>,
) -> Result<Reply, CoreError> {
    match name {
        "add" => {
            let a: Add = args(json)?;
            finite(&[a.x, a.y, a.size])?;
            let font = font(blobs);
            let words = Words {
                text: &a.text,
                font: &font,
                size: a.size,
                at: (a.x, a.y + a.size),
                width: a.width,
                color: a.color,
            };
            let para = doc.add_block(a.page, &words)?;
            Reply::of(&json!({ "para": para }))
        }
        "move" => {
            let a: Move = args(json)?;
            finite(&a.by)?;
            let para = doc.move_text(a.page, a.para, (a.by[0], a.by[1]))?;
            Reply::of(&json!({ "para": para }))
        }
        "delete" => {
            let a: Which = args(json)?;
            doc.delete_text(a.page, a.para)?;
            Reply::of(&json!({}))
        }
        "scale" => {
            let a: Scale = args(json)?;
            let (para, size) = doc.scale_text(a.page, a.para, a.factor)?;
            Reply::of(&json!({ "para": para, "fontSize": size }))
        }
        "replace" => {
            let a: Replace = args(json)?;
            let by = a.by.unwrap_or_default();
            finite(&by)?;
            let font = font(blobs);
            let text = match a.as_typed {
                true => a.text,
                false => doc.with_its_numbers(a.page, a.para, &a.text)?,
            };
            let (para, r) =
                doc.replace_text(a.page, a.para, &text, &font, (by[0], by[1]), a.width)?;
            Reply::of(&json!({
                "para": para,
                "linesDrawn": r.lines_drawn,
                "fontSubstituted": r.font_substituted,
                "shrunk": r.shrunk,
                "overflowed": r.overflowed,
                "fontSize": r.font_size,
            }))
        }
        "room" => {
            let a: Which = args(json)?;
            let room = doc.text_room(a.page, a.para)?;
            Reply::of(&json!({
                "width": room.width,
                "height": room.height,
                "runsAsSet": doc.text_runs_as_set(a.page, a.para)?,
            }))
        }
        "numbers" => {
            let a: Which = args(json)?;
            let numbers = doc.text_numbers(a.page, a.para)?;
            Reply::of(&json!({ "numbers": numbers }))
        }
        _ => Err(CoreError::UnknownOp(format!("text.{name}"))),
    }
}
