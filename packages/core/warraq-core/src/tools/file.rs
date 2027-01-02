//! Saving: another engine's whole rewrite of a file, kept as an update of
//! the file's own bytes (`warraq_pdf::rebase`) — so what was signed stays
//! signed, and what was not changed is not rewritten.
use serde::Deserialize;

use super::{args, Reply};
use crate::CoreError;

#[derive(Deserialize, Default)]
struct Rebase {
    #[serde(default)]
    password: Option<String>,
}

/// A mark already in the file, as the engine showing it knows it.
#[derive(Deserialize)]
struct Gone {
    page: usize,
    subtype: String,
    /// `[x0, y0, x1, y1]` in the page's user space.
    rect: [f32; 4],
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Annotate {
    password: Option<String>,
    /// The page the marks of the k-th blank page go on.
    pages: Vec<usize>,
    remove: Vec<Gone>,
}

pub fn call_static(name: &str, json: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
    match name {
        // blobs: the file as it was opened, then the same file written whole.
        "rebase" => {
            let a: Rebase = args(json)?;
            let mut blobs = blobs.into_iter();
            let (Some(original), Some(rewritten)) = (blobs.next(), blobs.next()) else {
                return Err(CoreError::Args(
                    "file.rebase takes the file and its rewrite".into(),
                ));
            };
            let mut doc = warraq_pdf::PdfDocument::open(original, a.password.as_deref())?;
            Ok(match doc.rebase(rewritten, a.password.as_deref())? {
                Some(bytes) => Reply::of(&serde_json::json!({ "rebased": true }))?.with_blob(bytes),
                None => Reply::of(&serde_json::json!({ "rebased": false }))?,
            })
        }
        // blobs: the file, then (to add) a small PDF holding the new marks alone.
        "annotate" => {
            let a: Annotate = args(json)?;
            let mut blobs = blobs.into_iter();
            let Some(file) = blobs.next() else {
                return Err(CoreError::Args("file.annotate takes the file".into()));
            };
            let mut doc = warraq_pdf::PdfDocument::open(file, a.password.as_deref())?;
            for gone in &a.remove {
                doc.remove_mark(&warraq_pdf::MarkAt {
                    page: gone.page,
                    subtype: gone.subtype.clone(),
                    rect: gone.rect,
                })?;
            }
            let mut added = 0;
            if !a.pages.is_empty() {
                let Some(marks) = blobs.next() else {
                    return Err(CoreError::Args(
                        "file.annotate takes the marks to add after the file".into(),
                    ));
                };
                let marks = warraq_pdf::PdfDocument::open(marks, None)?;
                added = doc.add_marks_from(&marks, &a.pages)?;
            }
            let bytes = match doc.save_incremental() {
                Ok(bytes) => bytes,
                Err(e) if doc.was_encrypted() => return Err(e.into()),
                Err(_) => doc.save_to_vec()?,
            };
            Ok(
                Reply::of(&serde_json::json!({ "added": added, "removed": a.remove.len() }))?
                    .with_blob(bytes),
            )
        }
        _ => Err(CoreError::UnknownOp(format!("file.{name}"))),
    }
}
