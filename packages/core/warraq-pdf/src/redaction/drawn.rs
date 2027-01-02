//! What the pages really draw. Many programs give every page one and the same
//! list of pictures, so a picture that only the redacted page drew was still
//! named by all the others, and stayed in the file whole (2027-01-01).
use std::collections::{BTreeSet, HashSet};

use lopdf::{Dictionary, Object, ObjectId};

use super::walk::{used_fonts_and_lists, used_names, Group, MAX_FORM_BYTES, SAID};
use crate::PdfDocument;

/// What is known so far of what the pages draw.
#[derive(Default)]
pub(super) struct Found<'a> {
    pub drawn: HashSet<ObjectId>,
    /// The lists of properties that are named, whosever they are.
    named: BTreeSet<Vec<u8>>,
    /// Something could not be read: it may draw and name anything.
    unread: bool,
    /// Letters that are drawings count as drawn only where their font is set.
    strict: bool,
    /// Drawn, and not looked into yet.
    met: Vec<ObjectId>,
    /// The resources of every page and form that was looked into.
    lists: Vec<&'a Dictionary>,
    /// Names that the resources of what draws them do not have. A form may
    /// draw by the names of the page it is on, whichever that is.
    loose: BTreeSet<(Group, Vec<u8>)>,
}

impl PdfDocument {
    /// Every object that the content of a page draws or draws with, and that
    /// the looks of its annotations do. Where that is in doubt an object
    /// counts as drawn: another page may not lose a picture.
    pub(super) fn drawn_by_pages(&self) -> HashSet<ObjectId> {
        self.drawn_by(&self.pages, false).drawn
    }

    /// The same of some of them; `strict`, without the letters drawn as
    /// pictures that no text there is set in.
    pub(super) fn drawn_by(&self, pages: &[ObjectId], strict: bool) -> Found<'_> {
        let mut found = Found {
            strict,
            ..Found::default()
        };
        for page in pages {
            let content = self.content_as_one(*page).ok();
            self.draws(content.as_deref(), self.page_resources(*page), &mut found);
            for annot in self.annots_of(*page) {
                for key in [b"AP".as_slice(), b"RO", b"MK"] {
                    let look = self.dict_of(&annot).and_then(|d| d.get(key).ok());
                    found.meet(look);
                }
            }
            self.follow_all(&mut found);
        }
        // Any list that has a loose name may be the one it was meant for.
        let mut tried = (0, 0);
        while tried != (found.loose.len(), found.lists.len()) {
            tried = (found.loose.len(), found.lists.len());
            for (group, name) in found.loose.clone() {
                for k in 0..found.lists.len() {
                    let held = self.named(found.lists[k], group, &name);
                    found.meet(held);
                }
            }
            self.follow_all(&mut found);
        }
        found
    }

    /// What `resources` lists that nothing `found` draws or uses: it may be a
    /// redacted word once more, which no mark can be put over.
    pub(super) fn idle_in(
        &self,
        resources: &Dictionary,
        found: &Found,
    ) -> Vec<(&'static [u8], Vec<u8>)> {
        let mut idle = Vec::new();
        // Whether it, or what it is made of, is drawn by nothing.
        let undrawn = |held: &Object| {
            let mut met = Vec::new();
            crate::hidden::collect_refs(held, &mut met, 0);
            met.iter().any(|id| !found.drawn.contains(id))
        };
        for group in [Group::XObject, Group::Pattern, Group::State, Group::Font] {
            for (name, held) in self.group_of(resources, group.key()).into_iter().flatten() {
                if undrawn(held) && (group != Group::Font || self.draws_its_letters(held)) {
                    idle.push((group.key(), name.clone()));
                }
            }
        }
        let lists = self.group_of(resources, b"Properties");
        for (name, held) in lists.into_iter().flatten().filter(|_| !found.unread) {
            let says = |list: &Dictionary| SAID.iter().any(|key| list.has(key));
            if !found.named.contains(name) && self.dict_of(held).is_some_and(says) {
                idle.push((b"Properties", name.clone()));
            }
        }
        idle
    }

    /// A font of letters that are drawings themselves, and can be words.
    fn draws_its_letters(&self, font: &Object) -> bool {
        let font = self.dict_of(font);
        font.is_some_and(|d| super::subtype(d) == b"Type3")
    }

    fn follow_all<'a>(&'a self, found: &mut Found<'a>) {
        while let Some(id) = found.met.pop() {
            if found.drawn.insert(id) {
                self.follow(id, found);
            }
        }
    }

    fn group_of<'a>(&'a self, resources: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
        resources.get(key).ok().and_then(|o| self.dict_of(o))
    }

    fn named<'a>(
        &'a self,
        resources: &'a Dictionary,
        group: Group,
        name: &[u8],
    ) -> Option<&'a Object> {
        self.group_of(resources, group.key())?.get(name).ok()
    }

    /// What `content` draws of its `resources`, every font among it.
    fn draws<'a>(
        &'a self,
        content: Option<&[u8]>,
        resources: Option<&'a Dictionary>,
        found: &mut Found<'a>,
    ) {
        if let Some(resources) = resources {
            // Pages that share one list have it once.
            if !found.lists.iter().any(|l| std::ptr::eq(*l, resources)) {
                found.lists.push(resources);
                for (_, font) in self.group_of(resources, b"Font").into_iter().flatten() {
                    if !found.strict || !self.draws_its_letters(font) {
                        found.meet(Some(font));
                    }
                }
            }
        }
        let Some(content) = content else {
            // What cannot be read may draw all it names.
            found.unread = true;
            for (_, held) in resources.into_iter().flatten() {
                match self.dict_of(held) {
                    Some(group) => group.iter().for_each(|(_, o)| found.meet(Some(o))),
                    None => found.meet(Some(held)),
                }
            }
            return;
        };
        let mut used = used_names(content);
        if found.strict {
            let (fonts, lists) = used_fonts_and_lists(content);
            used.extend(fonts.into_iter().map(|name| (Group::Font, name)));
            found.named.extend(lists);
        }
        for (group, name) in used {
            match resources.and_then(|r| self.named(r, group, &name)) {
                Some(held) => found.meet(Some(held)),
                None => {
                    found.loose.insert((group, name));
                }
            }
        }
    }

    /// What the object `id`, which is drawn, draws in its turn.
    fn follow<'a>(&'a self, id: ObjectId, found: &mut Found<'a>) {
        let object = self.doc.get_object(id);
        let dict = match object {
            Ok(Object::Stream(s)) => &s.dict,
            Ok(Object::Dictionary(d)) => d,
            Ok(o) => return found.meet(Some(o)),
            Err(_) => return,
        };
        let is = |key: &[u8], of: &[u8]| matches!(dict.get(key), Ok(Object::Name(n)) if n == of);
        if is(b"Type", b"Page") || is(b"Type", b"Pages") {
            return;
        }
        for (key, value) in dict {
            if !matches!(&key[..], b"Resources" | b"Parent" | b"P" | b"Pg") {
                found.meet(Some(value));
            }
        }
        let resources = dict.get(b"Resources").ok().and_then(|o| self.dict_of(o));
        match object {
            // A form, a pattern's cell or a letter drawn as a picture draws
            // by names of its own; a picture's points and a font's file name
            // nothing.
            Ok(Object::Stream(s))
                if !is(b"Subtype", b"Image") && !dict.has(b"Length1") && !dict.has(b"N") =>
            {
                let content = s.decompressed_content_with_limit(MAX_FORM_BYTES).ok();
                self.draws(content.as_deref(), resources, found);
            }
            // The list of a font whose letters are drawings.
            _ => self.draws(Some(b""), resources, found),
        }
    }
}

impl Found<'_> {
    /// Every object that `o` refers to is drawn.
    fn meet(&mut self, o: Option<&Object>) {
        if let Some(o) = o {
            crate::hidden::collect_refs(o, &mut self.met, 0);
        }
    }
}
