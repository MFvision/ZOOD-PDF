//! The page plumbing that page marks, placed images and links share: a
//! page's content streams, its own resources, and streams read and written
//! with limits.
use lopdf::xref::XrefEntry;
use lopdf::{Dictionary, Object, ObjectId, Stream};

use crate::page_text::resolve;
use crate::{Error, PdfDocument, Result};

/// A content stream is not decoded past this many bytes (as `hidden`).
pub(crate) const MAX_STREAM: usize = 64 * 1024 * 1024;
/// Nor all of one page's streams together, read for its marks: a
/// `/Contents` may list the same stream many times over.
pub(crate) const MAX_PAGE_CONTENT: usize = 256 * 1024 * 1024;

/// What begins the name an embedded subset has in a page's resources.
const SUBSET: &str = "FW";

/// A page as it was before a change of its content (`page_before`).
pub struct PageBefore {
    id: ObjectId,
    page: Object,
    touched: std::collections::BTreeSet<u32>,
    max_id: u32,
}

fn parse(e: impl std::fmt::Display) -> Error {
    Error::Parse(e.to_string())
}

impl PdfDocument {
    /// The page's content streams, in order. `/Contents` may be a stream,
    /// an array of them, or a reference to such an array.
    pub(crate) fn content_ids(&self, page_id: ObjectId) -> Vec<ObjectId> {
        let Ok(page) = self.doc.get_dictionary(page_id) else {
            return vec![];
        };
        let refs = |array: &[Object]| -> Vec<ObjectId> {
            array.iter().filter_map(|o| o.as_reference().ok()).collect()
        };
        match page.get(b"Contents") {
            Ok(Object::Reference(id)) => match self.doc.get_object(*id) {
                Ok(Object::Array(array)) => refs(array),
                Ok(Object::Stream(_)) => vec![*id],
                _ => vec![],
            },
            Ok(Object::Array(array)) => refs(array),
            _ => vec![],
        }
    }

    /// A page's content for whoever is about to write it again. That is done
    /// from what was read of it, so it is refused when any of it was not:
    /// one word was added to a page, and the rest of the page was gone.
    ///
    /// `lopdf` says nothing when it has nothing of a stream (a damaged file
    /// may give it no length, or one that is nowhere), or only its packed
    /// bytes (its packing named in short, by reference or in an empty list).
    pub fn content_to_change(&self, index: usize) -> Result<Vec<u8>> {
        let unread = || Error::Edit("the page could not be read whole".into());
        let page = self
            .doc
            .get_dictionary(self.page_id(index)?)
            .map_err(parse)?;
        let contents = page.get(b"Contents").ok();
        let streams: Vec<&Object> = match contents.map(|c| resolve(&self.doc, c)) {
            Some(Object::Array(streams)) => streams.iter().collect(),
            _ => contents.into_iter().collect(),
        };
        let mut content = vec![];
        for stream in streams {
            match resolve(&self.doc, stream) {
                Object::Stream(stream) => {
                    let left = crate::document::MAX_PAGE_CONTENT.saturating_sub(content.len());
                    content.extend(self.unpacked(stream, left).ok_or_else(unread)?);
                    content.push(b'\n');
                }
                // One that the file has, and that was too broken to load.
                Object::Reference(id) if self.has_entry(*id) => return Err(unread()),
                _ => {}
            }
        }
        Ok(content)
    }

    /// Whether the file says where an object of this number is.
    fn has_entry(&self, id: ObjectId) -> bool {
        matches!(
            self.doc.reference_table.get(id.0),
            Some(XrefEntry::Normal { .. } | XrefEntry::Compressed { .. })
        )
    }

    /// What a stream holds, when all of it was read.
    fn unpacked(&self, stream: &Stream, most: usize) -> Option<Vec<u8>> {
        let length = stream.dict.get(b"Length").ok();
        let length = length.and_then(|l| resolve(&self.doc, l).as_i64().ok());
        let found = !stream.content.is_empty() || stream.start_position.is_none();
        let known = match stream.dict.get(b"Filter") {
            Err(_) | Ok(Object::Null) => true,
            Ok(_) => stream.filters().is_ok_and(|names| !names.is_empty()),
        };
        ((found || length == Some(0)) && known)
            .then(|| stream.decompressed_content_with_limit(most).ok())?
    }

    /// Replaces the page's `/Contents`.
    pub(crate) fn set_contents(&mut self, page_id: ObjectId, contents: Object) -> Result<()> {
        self.doc
            .get_dictionary_mut(page_id)
            .map_err(parse)?
            .set("Contents", contents);
        self.mark_touched(page_id);
        Ok(())
    }

    /// The page's whole content, replaced by `content` in a stream of its own.
    ///
    /// Not lopdf's `change_page_content`: when `/Contents` is a reference to
    /// an array of streams (as a ministry's certificates are written), it
    /// changes nothing and still says it did, so an edit embedded its font,
    /// offered Undo and left the page as it was. A new stream also keeps a
    /// stream two pages share from changing on the other page.
    pub(crate) fn replace_page_content(
        &mut self,
        page_id: ObjectId,
        content: Vec<u8>,
    ) -> Result<()> {
        let mut stream = Stream::new(Dictionary::new(), content);
        let _ = stream.compress();
        let id = self.doc.add_object(stream);
        self.set_contents(page_id, Object::Reference(id))
    }

    /// A stream's decoded bytes, bounded.
    pub(crate) fn stream_bytes(&self, id: ObjectId) -> Result<Vec<u8>> {
        let stream = self
            .doc
            .get_object(id)
            .and_then(Object::as_stream)
            .map_err(parse)?;
        stream
            .decompressed_content_with_limit(MAX_STREAM)
            .map_err(|e| Error::Edit(format!("a content stream could not be decoded: {e}")))
    }

    /// A stream's decoded bytes if they are no more than `limit`: `None`
    /// for what is not a stream or cannot be decoded, an error for one that
    /// is longer.
    pub(crate) fn stream_bytes_within(
        &self,
        id: ObjectId,
        limit: usize,
    ) -> Result<Option<Vec<u8>>> {
        let Ok(stream) = self.doc.get_object(id).and_then(Object::as_stream) else {
            return Ok(None);
        };
        match stream.decompressed_content_with_limit(limit) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(lopdf::Error::Decompress(lopdf::DecompressError::MemoryLimitExceeded {
                ..
            })) => Err(Error::Edit("a content stream is too long to read".into())),
            Err(_) => Ok(None),
        }
    }

    /// The depth of `q` the page's streams `ids` leave open, counted over
    /// them as one — a `q` in one may be closed by a `Q` in the next — and
    /// read one at a time, keeping nothing.
    pub(crate) fn open_saves_in(&self, ids: &[ObjectId]) -> Result<usize> {
        let mut depth = 0usize;
        let mut left = MAX_PAGE_CONTENT;
        for id in ids {
            let Some(bytes) = self.stream_bytes_within(*id, left.min(MAX_STREAM))? else {
                continue;
            };
            left -= bytes.len();
            depth = saves_after(depth, &bytes);
        }
        Ok(depth)
    }

    /// Writes new bytes into an existing stream, compressed, keeping the
    /// rest of its dictionary.
    pub(crate) fn set_stream_bytes(&mut self, id: ObjectId, bytes: Vec<u8>) -> Result<()> {
        let stream = self
            .doc
            .get_object_mut(id)
            .and_then(Object::as_stream_mut)
            .map_err(parse)?;
        stream.dict.remove(b"Filter");
        stream.dict.remove(b"DecodeParms");
        stream.set_plain_content(bytes);
        let _ = stream.compress();
        self.mark_touched(id);
        Ok(())
    }

    /// A new content stream, compressed.
    pub(crate) fn new_stream(&mut self, dict: Dictionary, bytes: Vec<u8>) -> ObjectId {
        let mut stream = Stream::new(dict, bytes);
        let _ = stream.compress();
        self.doc.add_object(stream)
    }

    /// Drops an object this session added and nothing uses any more; one
    /// that came with the file stays, unreferenced, in its revision.
    pub(crate) fn forget(&mut self, id: ObjectId) {
        if self.is_addition(id) {
            self.doc.objects.remove(&id);
        }
    }

    /// The resources the page draws with: its own, or the nearest ancestor's.
    /// An entry that names nothing the file has is passed over.
    pub(crate) fn page_resources(&self, page_id: ObjectId) -> Option<&Dictionary> {
        let mut node = self.doc.get_dictionary(page_id).ok()?;
        // Bounded: a hostile file can make its `/Parent` chain a loop.
        for _ in 0..64 {
            let named = node.get(b"Resources").ok();
            if let Some(Ok(found)) = named.map(|r| resolve(&self.doc, r).as_dict()) {
                return Some(found);
            }
            let parent = node.get(b"Parent").and_then(Object::as_reference).ok()?;
            node = self.doc.get_dictionary(parent).ok()?;
        }
        None
    }

    /// Gives the page a resource dictionary of its own, written in the page,
    /// with its `/XObject` group written in it too, so that what is added to
    /// one page is not added to every page that shared its resources. The
    /// fonts, pictures and the rest stay shared, by reference.
    pub(crate) fn own_resources(&mut self, page_id: ObjectId) -> Result<()> {
        let mut own = self.page_resources(page_id).cloned().unwrap_or_default();
        if let Ok(Object::Reference(id)) = own.get(b"XObject") {
            let group = self.doc.get_dictionary(*id).cloned().unwrap_or_default();
            own.set("XObject", Object::Dictionary(group));
        }
        let page = self.doc.get_dictionary_mut(page_id).map_err(parse)?;
        page.set("Resources", Object::Dictionary(own));
        self.mark_touched(page_id);
        Ok(())
    }

    /// The page's own `/XObject` group, after `own_resources`.
    pub(crate) fn own_xobjects(&mut self, page_id: ObjectId) -> Result<&mut Dictionary> {
        self.own_group(page_id, b"XObject")
    }

    /// A resource group of the page's own (`/Font`, `/XObject`…), after
    /// `own_resources`: written in the page, so that what is added to it is
    /// not added to every page that shared it.
    pub(crate) fn own_group(
        &mut self,
        page_id: ObjectId,
        category: &[u8],
    ) -> Result<&mut Dictionary> {
        let shared = self
            .doc
            .get_dictionary(page_id)
            .and_then(|page| page.get(b"Resources"))
            .and_then(Object::as_dict)
            .and_then(|resources| resources.get(category))
            .and_then(Object::as_reference)
            .ok()
            .map(|id| self.doc.get_dictionary(id).cloned().unwrap_or_default());
        let page = self.doc.get_dictionary_mut(page_id).map_err(parse)?;
        let resources = page
            .get_mut(b"Resources")
            .and_then(Object::as_dict_mut)
            .map_err(|_| Error::Edit("the page has no resources of its own".into()))?;
        if let Some(group) = shared {
            resources.set(category.to_vec(), Object::Dictionary(group));
        }
        if !matches!(resources.get(category), Ok(Object::Dictionary(_))) {
            resources.set(category.to_vec(), Object::Dictionary(Dictionary::new()));
        }
        resources
            .get_mut(category)
            .and_then(Object::as_dict_mut)
            .map_err(parse)
    }

    /// Gives the page a resource: `object` in the group `category`, under a
    /// fresh name that starts with `prefix`, or the name it has there
    /// already. Returns the name.
    pub(crate) fn bring_resource(
        &mut self,
        page_id: ObjectId,
        category: &[u8],
        prefix: &str,
        object: Object,
    ) -> Result<Vec<u8>> {
        self.own_resources(page_id)?;
        let id = match object {
            Object::Reference(id) => id,
            written_in_place => self.doc.add_object(written_in_place),
        };
        let group = self.own_group(page_id, category)?;
        if let Some((name, _)) = group
            .iter()
            .find(|(_, held)| matches!(held, Object::Reference(other) if *other == id))
        {
            return Ok(name.clone());
        }
        let mut n = 1;
        while group.has(format!("{prefix}{n}").as_bytes()) {
            n += 1;
        }
        let name = format!("{prefix}{n}").into_bytes();
        group.set(name.clone(), Object::Reference(id));
        Ok(name)
    }

    /// Gives the page a font embedded for new words; returns its name there.
    ///
    /// The one way every tool does it. The page's fonts may be listed in it,
    /// in a list it shares, or on a node above it in the page tree: a page
    /// given a list of its own with the new font alone lost its picture and
    /// its other fonts, and a shared list that was changed but not marked for
    /// the save lost the new words (2026-12-31).
    pub(crate) fn add_font(&mut self, page_id: ObjectId, font: ObjectId) -> Result<Vec<u8>> {
        self.bring_resource(page_id, b"Font", SUBSET, Object::Reference(font))
    }

    /// Lets go of what a page no longer uses after its content changed: the
    /// names of our own in its resources that nothing on it says any more,
    /// and the objects only they, or `old`, its streams until now, held.
    ///
    /// Without this every edit left the content it replaced in the file, and
    /// a font embedded for words that are gone.
    pub(crate) fn tidy_page(&mut self, page_id: ObjectId, old: Vec<ObjectId>) {
        let mut said: std::collections::BTreeSet<Vec<u8>> = Default::default();
        for id in self.content_ids(page_id) {
            let Ok(bytes) = self.stream_bytes(id) else {
                return;
            };
            for op in crate::lex::ops(&bytes) {
                for (operand, _) in op.operands {
                    if let crate::lex::Operand::Name(name) = operand {
                        said.insert(name);
                    }
                }
            }
        }
        let mut gone = old;
        if let Ok(resources) = self
            .doc
            .get_dictionary_mut(page_id)
            .and_then(|page| page.get_mut(b"Resources"))
            .and_then(Object::as_dict_mut)
        {
            for (category, group) in resources.iter_mut() {
                // Written in the page: a group it shares is not its to tidy.
                let Object::Dictionary(group) = group else {
                    continue;
                };
                let ours: &[&str] = match category.as_slice() {
                    b"Font" => &[SUBSET, "ZT"],
                    b"XObject" => &["ZF"],
                    b"ExtGState" | b"ColorSpace" | b"Pattern" => &["ZT"],
                    _ => continue,
                };
                let unused: Vec<Vec<u8>> = group
                    .iter()
                    .map(|(name, _)| name)
                    .filter(|name| {
                        !said.contains(*name)
                            && ours.iter().any(|prefix| {
                                name.strip_prefix(prefix.as_bytes()).is_some_and(|n| {
                                    !n.is_empty() && n.iter().all(u8::is_ascii_digit)
                                })
                            })
                    })
                    .cloned()
                    .collect();
                for name in unused {
                    if let Some(Object::Reference(id)) = group.remove(&name) {
                        gone.push(id);
                    }
                }
            }
        }
        self.forget_unused(gone);
    }

    /// Drops the objects this session added that only `ids` lead to, when
    /// nothing in the document leads to them any more.
    pub(crate) fn forget_unused(&mut self, ids: Vec<ObjectId>) {
        /// More than an edit adds: past it nothing is dropped.
        const MAX_DROPPED: usize = 10_000;
        let mut unused: std::collections::BTreeSet<ObjectId> = Default::default();
        let mut next: Vec<ObjectId> = ids;
        while let Some(id) = next.pop() {
            if !self.is_addition(id) || !unused.insert(id) {
                continue;
            }
            if unused.len() > MAX_DROPPED {
                return;
            }
            if let Some(object) = self.doc.objects.get(&id) {
                references(object, 0, &mut |r| next.push(r));
            }
        }
        if unused.is_empty() {
            return;
        }
        let mut used: Vec<ObjectId> = vec![];
        for (id, object) in &self.doc.objects {
            if !unused.contains(id) {
                references(object, 0, &mut |r| {
                    if unused.contains(&r) {
                        used.push(r);
                    }
                });
            }
        }
        for (_, value) in self.doc.trailer.iter() {
            references(value, 0, &mut |r| used.push(r));
        }
        while let Some(id) = used.pop() {
            if unused.remove(&id) {
                if let Some(object) = self.doc.objects.get(&id) {
                    references(object, 0, &mut |r| used.push(r));
                }
            }
        }
        for id in unused {
            if let (Some(object), Some(kept)) = (self.doc.objects.remove(&id), &mut self.let_go) {
                kept.push((id, object));
            }
        }
    }

    /// A page as it is before a change of its content, which `put_back`
    /// takes back and `settle` makes good.
    pub fn page_before(&mut self, index: usize) -> Result<PageBefore> {
        let id = self.page_id(index)?;
        let page = self.doc.get_object(id).map_err(parse)?.clone();
        self.let_go = Some(vec![]);
        Ok(PageBefore {
            id,
            page,
            touched: self.touched.clone(),
            max_id: self.doc.max_id,
        })
    }

    /// The page as it was, and the file: what the change added is gone, and
    /// what it let go of is back. Such a change writes only the page itself
    /// and objects of its own.
    pub fn put_back(&mut self, before: PageBefore) {
        let let_go = self.let_go.take().unwrap_or_default();
        self.doc.objects.extend(let_go);
        self.doc.objects.retain(|id, _| id.0 <= before.max_id);
        self.doc.objects.insert(before.id, before.page);
        self.doc.max_id = before.max_id;
        self.touched = before.touched;
    }

    /// The change stays: what it let go of is gone.
    pub fn settle(&mut self) {
        self.let_go = None;
    }

    /// Registers `id` in the page's own XObjects under a fresh name that
    /// starts with `prefix`; returns the name.
    pub(crate) fn add_xobject(
        &mut self,
        page_id: ObjectId,
        prefix: &str,
        id: ObjectId,
    ) -> Result<Vec<u8>> {
        let group = self.own_xobjects(page_id)?;
        let mut n = 1;
        while group.has(format!("{prefix}{n}").as_bytes()) {
            n += 1;
        }
        let name = format!("{prefix}{n}").into_bytes();
        group.set(name.clone(), Object::Reference(id));
        Ok(name)
    }
}

/// Every reference in an object, dictionaries and arrays walked into, no
/// deeper than a parser goes.
fn references(object: &Object, depth: usize, found: &mut dyn FnMut(ObjectId)) {
    if depth > 100 {
        return;
    }
    match object {
        Object::Reference(id) => found(*id),
        Object::Array(items) => {
            for item in items {
                references(item, depth + 1, found);
            }
        }
        Object::Dictionary(dict) => {
            for (_, value) in dict.iter() {
                references(value, depth + 1, found);
            }
        }
        Object::Stream(stream) => {
            for (_, value) in stream.dict.iter() {
                references(value, depth + 1, found);
            }
        }
        _ => {}
    }
}

/// The depth of `q` open after `content`, from `depth` open before it.
/// Read an operation at a time: nothing of the stream is kept.
pub(crate) fn saves_after(mut depth: usize, content: &[u8]) -> usize {
    for op in crate::lex::ops(content) {
        if op.is("q") {
            depth += 1;
        } else if op.is("Q") {
            depth = depth.saturating_sub(1);
        }
    }
    depth
}

/// The depth of `q` a content stream leaves open.
#[cfg(test)]
pub(crate) fn open_saves(content: &[u8]) -> usize {
    saves_after(0, content)
}

/// A number as content-stream text: short, and never in exponent form.
pub(crate) fn num(v: f32) -> String {
    let v = if v.is_finite() { v } else { 0.0 };
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".into()
    } else {
        s.to_string()
    }
}

/// `a b c d e f cm`.
pub(crate) fn cm(m: [f32; 6]) -> String {
    format!(
        "{} {} {} {} {} {} cm",
        num(m[0]),
        num(m[1]),
        num(m[2]),
        num(m[3]),
        num(m[4]),
        num(m[5])
    )
}

/// A name as content-stream text, escaping what a name cannot hold.
pub(crate) fn name(n: &[u8]) -> String {
    let mut s = String::from("/");
    for b in n {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+') {
            s.push(*b as char);
        } else {
            s.push_str(&format!("#{b:02X}"));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_short_and_plain() {
        assert_eq!(num(1.0), "1");
        assert_eq!(num(-0.00001), "0");
        assert_eq!(num(12.5), "12.5");
        assert_eq!(num(f32::NAN), "0");
        assert_eq!(num(1.0e9), "1000000000");
        assert_eq!(name(b"Im 1"), "/Im#201");
        assert_eq!(open_saves(b"q q Q q"), 2);
        assert_eq!(open_saves(b"Q Q q"), 1);
    }
}
