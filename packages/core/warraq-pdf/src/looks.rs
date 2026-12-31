//! What each page shows, as a short key: two states of one file are compared
//! by it, to find a page again after others were deleted or moved, and to
//! tell when a page itself was changed.
//!
//! Scan & OCR reads for minutes while the person goes on working. What it
//! read belongs to the pages it read them on, wherever those are by then; and
//! never to a page that was redacted or edited meanwhile, whose old words
//! would come back with it.
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

use lopdf::{Dictionary, Object, ObjectId};

use crate::{Error, PdfDocument, Result};

/// The most objects looked at for one page: more than any real page has, and
/// a hostile one is only told apart less finely.
const MAX_OBJECTS: usize = 100_000;
/// How deep arrays and dictionaries are followed.
const MAX_DEPTH: usize = 40;

struct Looking<'a> {
    doc: &'a lopdf::Document,
    seen: HashSet<ObjectId>,
    left: usize,
    /// The bytes of a stream many pages share are gone through once.
    streams: &'a mut HashMap<ObjectId, u64>,
}

impl Looking<'_> {
    fn dictionary(&mut self, dict: &Dictionary, depth: usize, out: &mut DefaultHasher) {
        let mut entries: Vec<(&Vec<u8>, &Object)> = dict.iter().collect();
        entries.sort_by(|a, b| a.0.cmp(b.0));
        for (key, value) in entries {
            // Up the page tree is every other page; a structure number is bookkeeping.
            if key == b"Parent" || key == b"StructParents" || key == b"StructParent" {
                continue;
            }
            key.hash(out);
            self.object(value, None, depth + 1, out);
        }
    }

    fn object(
        &mut self,
        object: &Object,
        id: Option<ObjectId>,
        depth: usize,
        out: &mut DefaultHasher,
    ) {
        if depth > MAX_DEPTH || self.left == 0 {
            return;
        }
        self.left -= 1;
        match object {
            Object::Null => 0u8.hash(out),
            Object::Boolean(b) => (1u8, b).hash(out),
            Object::Integer(n) => (2u8, n).hash(out),
            Object::Real(n) => (3u8, n.to_bits()).hash(out),
            Object::Name(n) => (4u8, n).hash(out),
            Object::String(s, _) => (5u8, s).hash(out),
            Object::Array(items) => {
                (6u8, items.len()).hash(out);
                for item in items {
                    self.object(item, None, depth + 1, out);
                }
            }
            Object::Dictionary(dict) => {
                7u8.hash(out);
                self.dictionary(dict, depth, out);
            }
            Object::Stream(stream) => {
                8u8.hash(out);
                self.dictionary(&stream.dict, depth, out);
                let bytes = || {
                    let mut one = DefaultHasher::new();
                    stream.content.hash(&mut one);
                    one.finish()
                };
                match id {
                    Some(id) => *self.streams.entry(id).or_insert_with(bytes),
                    None => bytes(),
                }
                .hash(out);
            }
            Object::Reference(id) => {
                id.hash(out);
                if self.seen.insert(*id) {
                    if let Ok(target) = self.doc.get_object(*id) {
                        self.object(target, Some(*id), depth + 1, out);
                    }
                }
            }
        }
    }
}

impl PdfDocument {
    /// For each page its object's number and a key of all it draws: its
    /// contents and what they use, its boxes and the way it is turned. Marks,
    /// comments and form fields lie on the page and are not in the key.
    pub fn page_looks(&self) -> Result<Vec<(ObjectId, u64)>> {
        let doc = self.doc_ref();
        let mut streams = HashMap::new();
        (0..self.page_count())
            .map(|index| {
                let id = self.page_id(index)?;
                let page = doc.get_dictionary(id).map_err(|_| Error::Page(index))?;
                let mut out = DefaultHasher::new();
                let mut looking = Looking {
                    doc,
                    seen: HashSet::from([id]),
                    left: MAX_OBJECTS,
                    streams: &mut streams,
                };
                for key in [
                    b"MediaBox".as_slice(),
                    b"CropBox",
                    b"Rotate",
                    b"UserUnit",
                    b"Resources",
                    b"Contents",
                ] {
                    key.hash(&mut out);
                    if let Some(value) = self.inherited(page, key) {
                        looking.object(value, None, 0, &mut out);
                    }
                }
                Ok((id, out.finish()))
            })
            .collect()
    }
}
