//! Marks another engine drew, laid on this file and nothing else of it
//! touched.
//!
//! The iPhone app marks a page with PDFKit, which can only write a document
//! whole, and writes the page's fonts again without what their letters mean:
//! after one highlight the printed Arabic could not be searched or copied
//! (2026-12-31). So PDFKit is given blank pages to put the new marks on, and
//! the marks alone are taken from there.
use std::collections::BTreeMap;

use lopdf::{Dictionary, Object, ObjectId};

use crate::{Error, PdfDocument, Result};

/// Objects one set of marks may be made of: a page full of drawing is a few
/// hundred.
const MAX_OBJECTS: usize = 20_000;
/// How deep a mark's own objects may be nested.
const MAX_DEPTH: usize = 64;
/// Marks looked at on a page.
const MAX_ON_PAGE: usize = 20_000;
/// How far, in points, a mark's box may be from the one asked for: engines
/// round differently.
const NEAR: f32 = 0.6;

/// A mark already on a page, as the engine showing it knows it.
#[derive(Debug, Clone, PartialEq)]
pub struct MarkAt {
    pub page: usize,
    /// `Highlight`, `Text`, `Ink`…
    pub subtype: String,
    /// `[x0, y0, x1, y1]` in the page's user space.
    pub rect: [f32; 4],
}

/// One copying: what became of each object, and where the marks go.
struct Copying<'a> {
    from: &'a PdfDocument,
    moved: BTreeMap<ObjectId, ObjectId>,
    page: ObjectId,
}

fn is_page_tree(object: &Object) -> bool {
    let dict = match object {
        Object::Dictionary(d) => d,
        _ => return false,
    };
    matches!(
        dict.get(b"Type").and_then(|t| t.as_name()),
        Ok(b"Page" | b"Pages" | b"Catalog")
    )
}

fn too_much() -> Error {
    Error::Edit("the marks are made of too much".into())
}

impl PdfDocument {
    /// Puts every annotation of `carrier`'s pages on this document's:
    /// `pages[k]` is the page those of its page k go on. They are written in
    /// user space, so its pages need only the same coordinates as these.
    /// Returns how many were added.
    pub fn add_marks_from(&mut self, carrier: &PdfDocument, pages: &[usize]) -> Result<usize> {
        if carrier.page_count() < pages.len() {
            return Err(Error::Edit("the marks have fewer pages than asked".into()));
        }
        let mut added = 0;
        let mut objects = 0;
        for (at, page) in pages.iter().enumerate() {
            let target = self.page_id(*page)?;
            let theirs = carrier.annots(carrier.page_id(at)?);
            if theirs.is_empty() {
                continue;
            }
            if theirs.len() > MAX_ON_PAGE {
                return Err(too_much());
            }
            let mut copying = Copying {
                from: carrier,
                moved: BTreeMap::new(),
                page: target,
            };
            let mut ours = self.annots(target);
            for annot in &theirs {
                let copied = self.copied(annot, &mut copying, &mut objects, 0)?;
                let id = match copied {
                    Object::Reference(id) => id,
                    // Written straight into /Annots: an object of its own here.
                    Object::Dictionary(dict) => self.doc.add_object(dict),
                    _ => continue,
                };
                if let Ok(dict) = self.doc.get_dictionary_mut(id) {
                    dict.set("P", Object::Reference(target));
                } else {
                    continue;
                }
                ours.push(Object::Reference(id));
                added += 1;
            }
            self.set_annots(target, ours)?;
        }
        Ok(added)
    }

    /// `object` of the carrier as it is written here: what it refers to is
    /// copied with it, bar the page it was on, which is this one now.
    fn copied(
        &mut self,
        object: &Object,
        copying: &mut Copying<'_>,
        objects: &mut usize,
        depth: usize,
    ) -> Result<Object> {
        if depth > MAX_DEPTH {
            return Err(too_much());
        }
        Ok(match object {
            Object::Reference(id) => {
                if let Some(here) = copying.moved.get(id) {
                    return Ok(Object::Reference(*here));
                }
                let from = copying.from;
                let Ok(theirs) = from.doc.get_object(*id) else {
                    return Ok(Object::Null);
                };
                if is_page_tree(theirs) {
                    return Ok(Object::Reference(copying.page));
                }
                *objects += 1;
                if *objects > MAX_OBJECTS {
                    return Err(too_much());
                }
                // Given its number first: a mark and its pop-up refer to
                // each other.
                let here = self.doc.add_object(Object::Null);
                copying.moved.insert(*id, here);
                let copy = self.copied(theirs, copying, objects, depth + 1)?;
                self.doc.objects.insert(here, copy);
                Object::Reference(here)
            }
            Object::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(self.copied(item, copying, objects, depth + 1)?);
                }
                Object::Array(out)
            }
            Object::Dictionary(dict) => {
                Object::Dictionary(self.copied_dict(dict, copying, objects, depth)?)
            }
            Object::Stream(stream) => {
                let mut copy = stream.clone();
                copy.dict = self.copied_dict(&stream.dict, copying, objects, depth)?;
                Object::Stream(copy)
            }
            other => other.clone(),
        })
    }

    fn copied_dict(
        &mut self,
        dict: &Dictionary,
        copying: &mut Copying<'_>,
        objects: &mut usize,
        depth: usize,
    ) -> Result<Dictionary> {
        let mut out = Dictionary::new();
        for (key, value) in dict.iter() {
            out.set(
                key.clone(),
                self.copied(value, copying, objects, depth + 1)?,
            );
        }
        Ok(out)
    }

    /// Takes one mark off its page, and its pop-up with it: the one of that
    /// kind whose box is nearest. An error when there is none.
    pub fn remove_mark(&mut self, mark: &MarkAt) -> Result<()> {
        let page = self.page_id(mark.page)?;
        let mut annots = self.annots(page);
        let mut best: Option<(usize, f32)> = None;
        for (at, annot) in annots.iter().enumerate().take(MAX_ON_PAGE) {
            let Ok(dict) = self.resolved(annot).as_dict() else {
                continue;
            };
            if dict.get(b"Subtype").and_then(|s| s.as_name()).ok() != Some(mark.subtype.as_bytes())
            {
                continue;
            }
            let Some(rect) = dict.get(b"Rect").ok().and_then(|r| self.rect_of(r)) else {
                continue;
            };
            let far = rect
                .iter()
                .zip(mark.rect)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0, f32::max);
            if far <= NEAR && best.is_none_or(|(_, nearest)| far < nearest) {
                best = Some((at, far));
            }
        }
        let Some((at, _)) = best else {
            return Err(Error::Edit("E_MARK: the mark is not on the page".into()));
        };
        let gone = annots.remove(at);
        let popup = self
            .resolved(&gone)
            .as_dict()
            .ok()
            .and_then(|d| d.get(b"Popup").ok())
            .and_then(|p| p.as_reference().ok());
        if let Some(popup) = popup {
            annots.retain(|a| a.as_reference().ok() != Some(popup));
        }
        self.set_annots(page, annots)
    }

    /// A rectangle's corners, the lower left first, whichever way it is written.
    fn rect_of(&self, rect: &Object) -> Option<[f32; 4]> {
        let Object::Array(items) = self.resolved(rect) else {
            return None;
        };
        let mut n = [0.0; 4];
        for (at, slot) in n.iter_mut().enumerate() {
            *slot = self.resolved(items.get(at)?).as_float().ok()?;
        }
        Some([
            n[0].min(n[2]),
            n[1].min(n[3]),
            n[0].max(n[2]),
            n[1].max(n[3]),
        ])
    }
}
