//! What the page view did to a form, put the way a form is written.
//!
//! EmbedPDF changes a form through PDFium, which has no way to take a field
//! out of a form, nor to put one back as it was. A field deleted in Prepare
//! form lost its box and stayed in the file, its name, answer and
//! calculation with it; Undo then drew a new field over it, without the
//! tick, the stored values or the calculation; and two fields of a file's
//! own could not be linked by name at all (2026-12-31).
//!
//! So the view only marks what was done, on the box itself
//! (`packages/ui/vite/embedPatches.ts`, `/ZoodField`): a deleted field is
//! hidden and set aside, and Undo takes the mark off again; a linked one is
//! given the other's name. Here, as the file leaves the view, it is carried
//! out: what was set aside goes, boxes of one name become one field, and no
//! mark is left. A form with no mark in it is not touched, and a mark that
//! stood in the file as it was opened is no mark of ours: a field was lost to
//! one at the next save (2026-12-31).
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use lopdf::{Dictionary, Object, ObjectId};

use crate::document::{decode_text_string, PdfDocument};

/// The mark the view leaves on a box: what was done to it.
const MARK: &[u8] = b"ZoodField";
/// How deep a tree of fields is followed: a file can make it a loop.
const MAX_DEPTH: usize = 32;
/// The most fields and boxes looked at; a form of a thousand pages has fewer.
const MAX_NODES: usize = 100_000;

/// Radio button; a box of it that is on goes off with another; ISO 32000-1, table 226.
const FLAG_RADIO: i64 = 1 << 15;
/// Radio buttons of the same state go on together.
const FLAG_UNISON: i64 = 1 << 25;

/// The keys that belong to a field, not to a box of it (ISO 32000-1, tables
/// 220, 226, 228 and 231). `/DA` and `/Q` may stand on either and stay.
const FIELD_KEYS: [&[u8]; 14] = [
    b"FT", b"T", b"TU", b"TM", b"Ff", b"V", b"DV", b"Opt", b"TI", b"I", b"MaxLen", b"DS", b"RV",
    b"Lock",
];
/// The scripts that are a field's; a box's own (`/E`, `/Fo`, …) stay on it.
const FIELD_SCRIPTS: [&[u8]; 4] = [b"K", b"F", b"V", b"C"];

/// A field that holds an answer, as it stands in the form.
struct Terminal {
    id: ObjectId,
    /// The field that lists it, if one does; else the form itself.
    parent: Option<ObjectId>,
    name: String,
    kind: Vec<u8>,
    flags: i64,
    /// Its boxes; itself, when it is its own one box.
    boxes: Vec<ObjectId>,
}

fn is_widget(dict: &Dictionary) -> bool {
    dict.get(b"Subtype")
        .and_then(Object::as_name)
        .is_ok_and(|s| s == b"Widget")
}

fn without(items: &mut Vec<Object>, gone: &HashSet<ObjectId>) -> bool {
    let before = items.len();
    items.retain(|o| o.as_reference().map_or(true, |id| !gone.contains(&id)));
    items.len() != before
}

/// What a mark says. The view begins each with the letters of its own run and
/// a colon, by which it knows its own from one that came with the file.
fn said(mark: &str) -> &str {
    match mark.split_once(':') {
        Some((run, rest)) if run.bytes().all(|b| b.is_ascii_alphanumeric()) => rest,
        _ => mark,
    }
}

impl PdfDocument {
    /// The array under `key` of `owner`, wherever it is kept.
    fn list_of(&self, owner: &Dictionary, key: &[u8]) -> Vec<Object> {
        match owner.get(key) {
            Ok(Object::Array(items)) => items.clone(),
            Ok(Object::Reference(id)) => self
                .doc
                .get_object(*id)
                .and_then(Object::as_array)
                .cloned()
                .unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    fn value_of(&self, dict: &Dictionary, key: &[u8]) -> Option<Object> {
        match dict.get(key).ok()? {
            Object::Reference(id) => self.doc.get_object(*id).ok().cloned(),
            other => Some(other.clone()),
        }
    }

    /// Changes the array under `key` of the object `owner`, where it is kept.
    fn change_list(&mut self, owner: ObjectId, key: &[u8], change: impl FnOnce(&mut Vec<Object>)) {
        let Ok(dict) = self.doc.get_dictionary(owner) else {
            return;
        };
        let mut items = self.list_of(dict, key);
        let held = dict.get(key).ok().and_then(|v| v.as_reference().ok());
        change(&mut items);
        let touched = match held {
            Some(id) => {
                self.doc.objects.insert(id, Object::Array(items));
                id
            }
            None => {
                if let Ok(dict) = self.doc.get_dictionary_mut(owner) {
                    dict.set(key, items);
                }
                owner
            }
        };
        self.mark_touched(touched);
    }

    /// The object that holds the form: its own, or the catalog it stands in.
    fn change_form(&mut self, key: &[u8], change: impl FnOnce(&mut Vec<Object>)) {
        let Ok(root) = self.doc.trailer.get(b"Root").and_then(Object::as_reference) else {
            return;
        };
        let held = self
            .doc
            .get_dictionary(root)
            .ok()
            .and_then(|c| c.get(b"AcroForm").ok().cloned());
        match held {
            Some(Object::Reference(id)) => self.change_list(id, key, change),
            Some(Object::Dictionary(mut form)) => {
                let mut items = self.list_of(&form, key);
                let own = form.get(key).ok().and_then(|v| v.as_reference().ok());
                change(&mut items);
                if let Some(id) = own {
                    self.doc.objects.insert(id, Object::Array(items));
                    self.mark_touched(id);
                    return;
                }
                form.set(key, items);
                if let Ok(catalog) = self.doc.get_dictionary_mut(root) {
                    catalog.set("AcroForm", form);
                }
                self.mark_touched(root);
            }
            _ => {}
        }
    }

    /// The fields that hold answers, in the form's order: the first of a name
    /// is the one PDFium reads and writes for all of them.
    fn terminals(&self) -> Vec<Terminal> {
        let Some(form) = self.acroform() else {
            return Vec::new();
        };
        struct Open {
            id: ObjectId,
            parent: Option<ObjectId>,
            prefix: String,
            kind: Vec<u8>,
            flags: i64,
            depth: usize,
        }
        let mut found = Vec::new();
        let mut seen = HashSet::new();
        let mut open: Vec<Open> = self
            .list_of(&form, b"Fields")
            .iter()
            .rev()
            .filter_map(|f| f.as_reference().ok())
            .map(|id| Open {
                id,
                parent: None,
                prefix: String::new(),
                kind: Vec::new(),
                flags: 0,
                depth: 0,
            })
            .collect();
        while let Some(at) = open.pop() {
            if at.depth > MAX_DEPTH || seen.len() > MAX_NODES || !seen.insert(at.id) {
                continue;
            }
            let Ok(dict) = self.doc.get_dictionary(at.id) else {
                continue;
            };
            let part = self
                .value_of(dict, b"T")
                .and_then(|t| t.as_str().ok().map(decode_text_string));
            let name = match part {
                Some(part) if at.prefix.is_empty() => part,
                Some(part) => format!("{}.{part}", at.prefix),
                None => at.prefix,
            };
            let kind = self
                .value_of(dict, b"FT")
                .and_then(|v| v.as_name().ok().map(<[u8]>::to_vec))
                .unwrap_or(at.kind);
            let flags = self
                .value_of(dict, b"Ff")
                .and_then(|v| v.as_i64().ok())
                .unwrap_or(at.flags);
            let kids: Vec<ObjectId> = self
                .list_of(dict, b"Kids")
                .iter()
                .filter_map(|k| k.as_reference().ok())
                .collect();
            let named = |id: &ObjectId| self.doc.get_dictionary(*id).is_ok_and(|d| d.has(b"T"));
            if kids.iter().any(named) {
                open.extend(kids.iter().rev().map(|id| Open {
                    id: *id,
                    parent: Some(at.id),
                    prefix: name.clone(),
                    kind: kind.clone(),
                    flags,
                    depth: at.depth + 1,
                }));
                continue;
            }
            // A box that is not in the file any more is no box.
            let mut boxes: Vec<ObjectId> = kids
                .into_iter()
                .filter(|id| self.doc.get_dictionary(*id).is_ok())
                .collect();
            if is_widget(dict) {
                boxes.insert(0, at.id);
            }
            found.push(Terminal {
                id: at.id,
                parent: at.parent,
                name,
                kind,
                flags,
                boxes,
            });
        }
        found
    }

    /// Carries out what the view marked on the form's boxes, and takes every
    /// mark off. How many marks there were: with none, nothing is changed.
    /// `opened` is the file as the view was given it: a mark that stood there
    /// is left alone, and so are fields that shared a name there already.
    pub fn settle_fields(&mut self, opened: Option<&PdfDocument>) -> usize {
        let came_with_it = |id: &ObjectId, mark: &[u8]| {
            opened
                .and_then(|o| o.doc.get_dictionary(*id).ok())
                .and_then(|d| d.get(MARK).ok()?.as_str().ok())
                .is_some_and(|theirs| theirs == mark)
        };
        let marked: Vec<(ObjectId, Vec<u8>)> = self
            .doc
            .objects
            .iter()
            .filter_map(|(id, object)| {
                let mark = object.as_dict().ok()?.get(MARK).ok()?.as_str().ok()?;
                if came_with_it(id, mark) {
                    return None;
                }
                Some((*id, said(&decode_text_string(mark)).as_bytes().to_vec()))
            })
            .collect();
        if marked.is_empty() {
            return 0;
        }
        // One field for each name first: a box set aside may be the one that
        // holds the answer of the others.
        let names: BTreeSet<ObjectId> = marked
            .iter()
            .filter(|(_, mark)| mark.starts_with(b"one") || mark.starts_with(b"away "))
            .map(|(id, _)| *id)
            .collect();
        let aside: HashSet<ObjectId> = marked
            .iter()
            .filter(|(_, mark)| mark.starts_with(b"away "))
            .map(|(id, _)| *id)
            .collect();
        self.join_linked(&names, &aside, opened);
        self.take_out(&aside);
        for (id, mark) in &marked {
            self.settle_limit(*id);
            if let Ok(dict) = self.doc.get_dictionary_mut(*id) {
                dict.remove(MARK);
                // The view can write a box's flags, not take them off again.
                if mark.ends_with(b"-")
                    && !mark.starts_with(b"away ")
                    && dict.get(b"F").and_then(Object::as_i64).ok() == Some(0)
                {
                    dict.remove(b"F");
                }
            }
            self.mark_touched(*id);
        }
        marked.len()
    }

    /// The most characters a field takes. The view writes it on the box it was
    /// asked through, and 0 for "any number"; a reader looks for it on the
    /// field (ISO 32000-1, table 229). The box keeps a copy: by that the view
    /// knows it when the file is opened again.
    fn settle_limit(&mut self, id: ObjectId) {
        let Ok(dict) = self.doc.get_dictionary(id) else {
            return;
        };
        let Some(limit) = self.value_of(dict, b"MaxLen").and_then(|v| v.as_i64().ok()) else {
            return;
        };
        let above = (!dict.has(b"T"))
            .then(|| dict.get(b"Parent").ok()?.as_reference().ok())
            .flatten();
        for at in [Some(id), above].into_iter().flatten() {
            if let Ok(dict) = self.doc.get_dictionary_mut(at) {
                if limit > 0 {
                    dict.set("MaxLen", limit);
                } else {
                    dict.remove(b"MaxLen");
                }
            }
            self.mark_touched(at);
        }
    }

    /// Takes boxes off their pages and out of the form: the field with them
    /// when none of its boxes is left, and every parent that held only it.
    fn take_out(&mut self, aside: &HashSet<ObjectId>) {
        if aside.is_empty() {
            return;
        }
        for page in self.pages.clone() {
            let mut annots = self.annots(page);
            if without(&mut annots, aside) {
                let _ = self.set_annots(page, annots);
            }
        }
        let mut gone: HashSet<ObjectId> = aside.clone();
        let mut left: BTreeMap<ObjectId, HashSet<ObjectId>> = BTreeMap::new();
        for field in self.terminals() {
            if field.boxes.is_empty() || !field.boxes.iter().any(|b| aside.contains(b)) {
                continue;
            }
            if field.boxes.iter().all(|b| aside.contains(b)) {
                gone.insert(field.id);
                if let Some(parent) = field.parent {
                    left.entry(parent).or_default().insert(field.id);
                }
                continue;
            }
            self.change_list(field.id, b"Kids", |kids| {
                without(kids, aside);
            });
            self.forget_lost_choice(&field, aside);
        }
        // Up from the fields that are gone: a parent left with none goes too.
        for _ in 0..MAX_DEPTH {
            let mut above: BTreeMap<ObjectId, HashSet<ObjectId>> = BTreeMap::new();
            for (parent, lost) in std::mem::take(&mut left) {
                self.change_list(parent, b"Kids", |kids| {
                    without(kids, &lost);
                });
                let Ok(dict) = self.doc.get_dictionary(parent) else {
                    continue;
                };
                if self.list_of(dict, b"Kids").is_empty() && gone.insert(parent) {
                    if let Some(next) = dict.get(b"Parent").ok().and_then(|p| p.as_reference().ok())
                    {
                        above.entry(next).or_default().insert(parent);
                    }
                }
            }
            if above.is_empty() {
                break;
            }
            left = above;
        }
        self.change_form(b"Fields", |fields| {
            without(fields, &gone);
        });
        self.change_order(|order| {
            without(order, &gone);
        });
        for id in gone {
            self.doc.objects.remove(&id);
        }
    }

    /// The order fields are worked out in, when the form has one.
    fn change_order(&mut self, change: impl FnOnce(&mut Vec<Object>)) {
        if self.acroform().is_some_and(|form| form.has(b"CO")) {
            self.change_form(b"CO", change);
        }
    }

    /// The button that was chosen is gone: nothing is chosen any more. Left
    /// as it was, the answer named a button that is not in the form.
    fn forget_lost_choice(&mut self, field: &Terminal, aside: &HashSet<ObjectId>) {
        if field.kind != b"Btn" {
            return;
        }
        let chosen = self
            .doc
            .get_dictionary(field.id)
            .ok()
            .and_then(|d| self.value_of(d, b"V"))
            .and_then(|v| {
                v.as_name()
                    .ok()
                    .map(|n| String::from_utf8_lossy(n).into_owned())
            });
        let Some(chosen) = chosen.filter(|c| c != "Off") else {
            return;
        };
        let held = |left: bool| {
            field
                .boxes
                .iter()
                .filter(|b| aside.contains(b) != left)
                .any(|b| self.on_states(*b).contains(&chosen))
        };
        if held(false) && !held(true) {
            if let Ok(dict) = self.doc.get_dictionary_mut(field.id) {
                dict.set("V", Object::Name(b"Off".to_vec()));
            }
            self.mark_touched(field.id);
        }
    }

    /// Fields of one name and kind, one of them marked, become one field: but
    /// not when all of them shared it in the file as it was opened. One of
    /// those renamed and, by Undo, given its name back made Save join two
    /// fields nobody had linked (2026-12-31).
    fn join_linked(
        &mut self,
        marked: &BTreeSet<ObjectId>,
        aside: &HashSet<ObjectId>,
        opened: Option<&PdfDocument>,
    ) {
        let before: HashMap<ObjectId, (String, Vec<u8>)> = opened
            .map(PdfDocument::terminals)
            .unwrap_or_default()
            .into_iter()
            .map(|field| (field.id, (field.name, field.kind)))
            .collect();
        let mut groups: Vec<Vec<Terminal>> = Vec::new();
        let mut at: HashMap<(String, Vec<u8>), usize> = HashMap::new();
        for field in self.terminals() {
            // One with no box holds an answer nobody sees: not a field to join.
            if field.boxes.is_empty()
                || field.name.is_empty()
                || field.kind.is_empty()
                || field.kind == b"Sig"
            {
                continue;
            }
            let group = *at
                .entry((field.name.clone(), field.kind.clone()))
                .or_insert_with(|| {
                    groups.push(Vec::new());
                    groups.len() - 1
                });
            if let Some(group) = groups.get_mut(group) {
                group.push(field);
            }
        }
        for group in groups {
            let touched = group
                .iter()
                .flat_map(|f| &f.boxes)
                .any(|b| marked.contains(b));
            let as_opened = group.iter().all(|field| {
                before
                    .get(&field.id)
                    .is_some_and(|(name, kind)| *name == field.name && *kind == field.kind)
                    && !field.boxes.iter().any(|b| aside.contains(b))
            });
            if group.len() > 1 && touched && !as_opened {
                self.join(&group);
            }
        }
    }

    /// One field out of `group`: the first's name, answer and settings, and
    /// every box below it. A field that was its own box is parted from it,
    /// the box keeping the number the page knows it by.
    fn join(&mut self, group: &[Terminal]) {
        let Some(first) = group.first() else { return };
        let boxes: Vec<ObjectId> = group.iter().flat_map(|f| f.boxes.iter().copied()).collect();
        let radio =
            first.kind == b"Btn" && first.flags & FLAG_RADIO != 0 && first.flags & FLAG_UNISON == 0;
        let stands_for: Vec<Option<Object>> = group
            .iter()
            .flat_map(|field| {
                let options = self
                    .doc
                    .get_dictionary(field.id)
                    .map(|d| self.list_of(d, b"Opt"))
                    .unwrap_or_default();
                (0..field.boxes.len()).map(move |i| options.get(i).cloned())
            })
            .collect();
        let own_box = self.doc.get_dictionary(first.id).is_ok_and(is_widget);
        let head = if own_box {
            let id = self.part(first.id);
            self.replace_in_form(first.parent, first.id, id);
            id
        } else {
            first.id
        };
        // The others leave their places in the form.
        let mut gone = HashSet::new();
        let mut listed: BTreeMap<ObjectId, HashSet<ObjectId>> = BTreeMap::new();
        for field in group.iter().skip(1) {
            gone.insert(field.id);
            if let Some(parent) = field.parent {
                listed.entry(parent).or_default().insert(field.id);
            }
            let spare = if self.doc.get_dictionary(field.id).is_ok_and(is_widget) {
                self.part(field.id)
            } else {
                field.id
            };
            self.doc.objects.remove(&spare);
        }
        for (parent, lost) in listed {
            self.change_list(parent, b"Kids", |kids| {
                without(kids, &lost);
            });
        }
        for id in &boxes {
            if let Ok(dict) = self.doc.get_dictionary_mut(*id) {
                dict.set("Parent", Object::Reference(head));
                dict.remove(b"Kids");
            }
            self.mark_touched(*id);
        }
        if let Ok(dict) = self.doc.get_dictionary_mut(head) {
            dict.set(
                "Kids",
                boxes
                    .iter()
                    .map(|b| Object::Reference(*b))
                    .collect::<Vec<_>>(),
            );
        }
        self.mark_touched(head);
        self.change_form(b"Fields", |fields| {
            without(fields, &gone);
        });
        self.change_order(|order| {
            without(order, &gone);
        });
        if radio {
            self.tell_apart(head, &boxes, &stands_for);
        }
    }

    /// Takes what is a field's off the box `id` and gives it an object of its
    /// own, which is returned.
    fn part(&mut self, id: ObjectId) -> ObjectId {
        let mut field = Dictionary::new();
        let scripts = self
            .doc
            .get_dictionary(id)
            .ok()
            .and_then(|d| self.value_of(d, b"AA"))
            .and_then(|aa| aa.as_dict().ok().cloned());
        if let Ok(own) = self.doc.get_dictionary_mut(id) {
            for key in FIELD_KEYS {
                if let Some(value) = own.remove(key) {
                    field.set(key, value);
                }
            }
            for key in [b"DA".as_slice(), b"Q", b"Parent"] {
                if let Ok(value) = own.get(key) {
                    let value = value.clone();
                    field.set(key, value);
                }
            }
            own.remove(b"Parent");
            if let Some(scripts) = scripts {
                let (theirs, ours): (Vec<_>, Vec<_>) = scripts
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .partition(|(k, _)| FIELD_SCRIPTS.contains(&k.as_slice()));
                own.remove(b"AA");
                if !ours.is_empty() {
                    own.set("AA", Dictionary::from_iter(ours));
                }
                if !theirs.is_empty() {
                    field.set("AA", Dictionary::from_iter(theirs));
                }
            }
        }
        self.mark_touched(id);
        self.doc.add_object(field)
    }

    /// `new` stands where `old` stood: among the fields, below its parent,
    /// and in the order things are worked out in.
    fn replace_in_form(&mut self, parent: Option<ObjectId>, old: ObjectId, new: ObjectId) {
        let put = |items: &mut Vec<Object>| {
            for item in items.iter_mut() {
                if item.as_reference().ok() == Some(old) {
                    *item = Object::Reference(new);
                }
            }
        };
        match parent {
            Some(parent) => self.change_list(parent, b"Kids", put),
            None => self.change_form(b"Fields", put),
        }
        self.change_order(put);
    }

    /// Radio buttons that came from two questions can carry the same state,
    /// and two such buttons light together. Each gets a state of its own, and
    /// the choice stays with the button that has it.
    fn tell_apart(&mut self, head: ObjectId, boxes: &[ObjectId], stands_for: &[Option<Object>]) {
        let states: Vec<Option<String>> = boxes
            .iter()
            .map(|b| self.on_states(*b).into_iter().next())
            .collect();
        let numbered = stands_for.iter().any(Option::is_some);
        let distinct: BTreeSet<&String> = states.iter().flatten().collect();
        if !numbered && distinct.len() == states.iter().flatten().count() {
            return;
        }
        let mut taken: BTreeSet<String> = BTreeSet::new();
        let mut tried: HashMap<String, usize> = HashMap::new();
        let mut chosen = None;
        let mut options = Vec::new();
        for (i, id) in boxes.iter().enumerate() {
            let Some(Some(old)) = states.get(i) else {
                options.push(Object::string_literal(""));
                continue;
            };
            let new = if numbered {
                i.to_string()
            } else {
                let n = tried.entry(old.clone()).or_insert(1);
                let mut name = old.clone();
                while taken.contains(&name) || (*n > 1 && distinct.contains(&name)) {
                    *n += 1;
                    name = format!("{old}{n}");
                }
                name
            };
            taken.insert(new.clone());
            options.push(
                stands_for
                    .get(i)
                    .cloned()
                    .flatten()
                    .unwrap_or_else(|| super::fields::text_string(old)),
            );
            let on = self.rename_state(*id, old, &new);
            if on && chosen.is_none() {
                chosen = Some(new);
            }
        }
        if let Ok(dict) = self.doc.get_dictionary_mut(head) {
            if numbered {
                dict.set("Opt", options);
            }
            dict.set(
                "V",
                Object::Name(chosen.unwrap_or_else(|| "Off".into()).into_bytes()),
            );
        }
    }

    /// Renames the state a button is on in: its pictures and, when it is on,
    /// what it shows. Whether it is on.
    fn rename_state(&mut self, id: ObjectId, old: &str, new: &str) -> bool {
        let looks = self
            .doc
            .get_dictionary(id)
            .ok()
            .and_then(|d| self.value_of(d, b"AP"))
            .and_then(|ap| ap.as_dict().ok().cloned());
        let Some(mut looks) = looks else { return false };
        for key in [b"N".as_slice(), b"D", b"R"] {
            let Some(Object::Dictionary(mut states)) = self.value_of(&looks, key) else {
                continue;
            };
            if let Some(picture) = states.remove(old.as_bytes()) {
                states.set(new, picture);
                looks.set(key, states);
            }
        }
        let Ok(dict) = self.doc.get_dictionary_mut(id) else {
            return false;
        };
        dict.set("AP", looks);
        let on = dict
            .get(b"AS")
            .and_then(Object::as_name)
            .is_ok_and(|s| s == old.as_bytes());
        if on {
            dict.set("AS", Object::Name(new.as_bytes().to_vec()));
        }
        self.mark_touched(id);
        on
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    /// `tests/fixtures/forms/make_own_fields.py`.
    fn own() -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/fixtures/forms/own-fields.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }
    fn open() -> PdfDocument {
        PdfDocument::open(own(), None).unwrap()
    }
    fn boxes(doc: &PdfDocument, name: &str) -> Vec<ObjectId> {
        doc.terminals()
            .into_iter()
            .filter(|f| f.name == name)
            .flat_map(|f| f.boxes)
            .collect()
    }
    /// Does to a box what the view does (`embedPatches.ts`).
    fn mark(doc: &mut PdfDocument, id: ObjectId, mark: &str, name: Option<&str>) {
        let dict = doc.doc.get_dictionary_mut(id).unwrap();
        dict.set(MARK, Object::string_literal(mark));
        if let Some(name) = name {
            dict.set("T", Object::string_literal(name));
        }
    }
    fn set_aside(doc: &mut PdfDocument, name: &str) {
        for id in boxes(doc, name) {
            let own = doc.doc.get_dictionary(id).unwrap().has(b"T");
            mark(
                doc,
                id,
                &format!("away 4 {name}"),
                own.then_some("zood-away-1"),
            );
        }
    }
    /// The form in few words, as it reads once written and opened again.
    fn form(doc: &mut PdfDocument) -> Vec<String> {
        let bytes = doc.save_to_vec().unwrap();
        assert!(!bytes.windows(4).any(|w| w.eq_ignore_ascii_case(b"zood")));
        let back = PdfDocument::open(bytes, None).unwrap();
        let on_page = back.annots(back.pages[0]).len();
        let fields = back.terminals();
        assert_eq!(on_page, fields.iter().map(|f| f.boxes.len()).sum::<usize>());
        fields
            .iter()
            .map(|f| {
                let value = back
                    .value_of(back.doc.get_dictionary(f.id).unwrap(), b"V")
                    .map(|v| match v {
                        Object::Name(n) => format!("/{}", String::from_utf8_lossy(&n)),
                        other => decode_text_string(other.as_str().unwrap_or_default()),
                    })
                    .unwrap_or_default();
                format!("{}={value} ({})", f.name, f.boxes.len())
            })
            .collect()
    }
    fn line<'a>(form: &'a [String], name: &str) -> Vec<&'a String> {
        let start = format!("{name}=");
        form.iter().filter(|l| l.starts_with(&start)).collect()
    }

    #[test]
    fn a_form_with_no_mark_is_not_touched() {
        let mut doc = open();
        assert_eq!(doc.settle_fields(None), 0);
        assert_eq!(doc.save_incremental().unwrap(), own());
    }

    #[test]
    fn a_mark_that_came_with_the_file_is_not_ours() {
        let mut arrived = open();
        set_aside(&mut arrived, "City");
        let arrived = arrived.save_to_vec().unwrap();
        let opened = PdfDocument::open(arrived.clone(), None).unwrap();
        let mut doc = PdfDocument::open(arrived.clone(), None).unwrap();
        assert_eq!(doc.settle_fields(Some(&opened)), 0);
        // Another field deleted takes only itself along; then this one too.
        set_aside(&mut doc, "Town");
        assert_eq!(doc.settle_fields(Some(&opened)), 1);
        assert_eq!(doc.terminals().len(), opened.terminals().len() - 1);
        let city = boxes(&doc, "zood-away-1")[0];
        mark(&mut doc, city, "k3x9:away 4 City", None);
        assert_eq!(doc.settle_fields(Some(&opened)), 1);
        assert_eq!(doc.terminals().len(), opened.terminals().len() - 2);
    }

    #[test]
    fn fields_that_shared_a_name_already_stay_as_they_were() {
        let mut twins = open();
        let town = boxes(&twins, "Town")[0];
        let field = twins.doc.get_dictionary_mut(town).unwrap();
        field.set("T", Object::string_literal("City"));
        let twins = twins.save_to_vec().unwrap();
        let opened = PdfDocument::open(twins.clone(), None).unwrap();
        // One renamed, and given its name back by Undo.
        let mut doc = PdfDocument::open(twins.clone(), None).unwrap();
        mark(&mut doc, town, "k3x9:one", Some("City"));
        doc.settle_fields(Some(&opened));
        let after = form(&mut doc);
        assert_eq!(line(&after, "City"), ["City=Riyadh (1)", "City=Jeddah (1)"]);
        // A third given their name is a link somebody made: one field of all.
        let mut doc = PdfDocument::open(twins.clone(), None).unwrap();
        let total = boxes(&doc, "Total")[0];
        mark(&mut doc, total, "k3x9:one", Some("City"));
        doc.settle_fields(Some(&opened));
        assert_eq!(line(&form(&mut doc), "City").len(), 1);
        // The one with the answer deleted: the other box keeps the answer.
        let mut doc = PdfDocument::open(twins, None).unwrap();
        let city = boxes(&doc, "City")[0];
        mark(&mut doc, city, "k3x9:away 4 ", None);
        doc.settle_fields(Some(&opened));
        assert_eq!(line(&form(&mut doc), "City"), ["City=Riyadh (1)"]);
    }

    #[test]
    fn a_field_set_aside_leaves_with_its_calculation_and_the_parent_it_was_alone_under() {
        let mut doc = open();
        let before = form(&mut open());
        let total = boxes(&doc, "Total")[0];
        for name in ["Total", "person.first", "person.last"] {
            set_aside(&mut doc, name);
        }
        assert_eq!(doc.settle_fields(None), 3);
        assert!(!doc.doc.objects.contains_key(&total));
        let order = doc.list_of(&doc.acroform().unwrap(), b"CO");
        assert!(order.is_empty(), "{order:?}");
        let top = doc.list_of(&doc.acroform().unwrap(), b"Fields").len();
        assert_eq!(top, 10, "the empty parent went too");
        let wanted: Vec<String> = before
            .into_iter()
            .filter(|l| !l.starts_with("Total") && !l.starts_with("person"))
            .collect();
        assert_eq!(form(&mut doc), wanted);
    }

    #[test]
    fn the_chosen_button_set_aside_leaves_nothing_chosen() {
        let mut doc = open();
        let card = boxes(&doc, "Pay")[1];
        mark(&mut doc, card, "away 4 ", None);
        doc.settle_fields(None);
        assert_eq!(line(&form(&mut doc), "Pay"), ["Pay=/Off (1)"]);
        // Another than the chosen one: the choice stays.
        let mut doc = open();
        let cash = boxes(&doc, "Pay")[0];
        mark(&mut doc, cash, "away 4 ", None);
        doc.settle_fields(None);
        assert_eq!(line(&form(&mut doc), "Pay"), ["Pay=/card (1)"]);
    }

    #[test]
    fn fields_given_one_name_become_one_field_and_only_those_marked() {
        let mut doc = open();
        let city = boxes(&doc, "City")[0];
        let town = boxes(&doc, "Town")[0];
        mark(&mut doc, city, "one", Some("Town"));
        doc.settle_fields(None);
        let field = doc
            .doc
            .get_dictionary(city)
            .unwrap()
            .get(b"Parent")
            .unwrap();
        assert_eq!(
            field,
            doc.doc
                .get_dictionary(town)
                .unwrap()
                .get(b"Parent")
                .unwrap()
        );
        for id in [city, town] {
            let own = doc.doc.get_dictionary(id).unwrap();
            for key in FIELD_KEYS {
                assert!(
                    !own.has(key),
                    "a box keeps no {}",
                    String::from_utf8_lossy(key)
                );
            }
        }
        assert_eq!(line(&form(&mut doc), "Town"), ["Town=Riyadh (2)"]);

        // Two of one name in the file as it came are the file's own affair.
        let mut doc = open();
        let news = boxes(&doc, "News")[0];
        doc.doc
            .get_dictionary_mut(city)
            .unwrap()
            .set("T", Object::string_literal("Town"));
        mark(&mut doc, news, "back", None);
        doc.settle_fields(None);
        assert_eq!(
            line(&form(&mut doc), "Town"),
            ["Town=Riyadh (1)", "Town=Jeddah (1)"]
        );
    }

    #[test]
    fn questions_made_one_keep_one_choice_though_their_buttons_were_named_alike() {
        let mut doc = open();
        for (id, new) in boxes(&doc, "Colour").into_iter().zip(["cash", "card"]) {
            let old = doc.on_states(id).into_iter().next().unwrap();
            doc.rename_state(id, &old, new);
        }
        let red = boxes(&doc, "Colour")[0];
        let colour = doc
            .doc
            .get_dictionary(red)
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        doc.doc
            .get_dictionary_mut(colour)
            .unwrap()
            .set("T", Object::string_literal("Pay"));
        mark(&mut doc, red, "one", None);
        doc.settle_fields(None);
        let all = boxes(&doc, "Pay");
        let states: BTreeSet<String> = all.iter().flat_map(|b| doc.on_states(*b)).collect();
        assert_eq!((all.len(), states.len()), (4, 4), "{states:?}");
        assert_eq!(line(&form(&mut doc), "Pay"), ["Pay=/card (4)"]);
        let on = all
            .iter()
            .filter(|b| {
                doc.doc
                    .get_dictionary(**b)
                    .unwrap()
                    .get(b"AS")
                    .unwrap()
                    .as_name()
                    .unwrap()
                    != b"Off"
            })
            .count();
        assert_eq!(on, 1);
    }

    #[test]
    fn a_limit_is_the_fields_and_none_is_none() {
        let mut doc = open();
        let total = boxes(&doc, "Total")[0];
        mark(&mut doc, total, "limit", None);
        doc.doc.get_dictionary_mut(total).unwrap().set("MaxLen", 0);
        // Drawn in the view: its box below the field, the limit on the box.
        let city = boxes(&doc, "City")[0];
        let field = doc.part(city);
        doc.replace_in_form(None, city, field);
        doc.doc
            .get_dictionary_mut(field)
            .unwrap()
            .set("Kids", vec![Object::Reference(city)]);
        doc.doc
            .get_dictionary_mut(city)
            .unwrap()
            .set("Parent", field);
        doc.doc.get_dictionary_mut(city).unwrap().set("MaxLen", 9);
        mark(&mut doc, city, "limit", None);
        doc.settle_fields(None);
        assert!(!doc.doc.get_dictionary(total).unwrap().has(b"MaxLen"));
        let limit = doc
            .doc
            .get_dictionary(field)
            .unwrap()
            .get(b"MaxLen")
            .unwrap();
        assert_eq!(limit.as_i64().unwrap(), 9);
    }

    #[test]
    fn flags_the_box_never_had_are_taken_off_again() {
        let mut doc = open();
        for (name, mark_, kept) in [
            ("City", "back-", false),
            ("Town", "back", true),
            ("News", "one-", false),
        ] {
            let id = boxes(&doc, name)[0];
            mark(&mut doc, id, mark_, None);
            doc.doc.get_dictionary_mut(id).unwrap().set("F", 0);
            doc.settle_fields(None);
            assert_eq!(
                doc.doc.get_dictionary(id).unwrap().has(b"F"),
                kept,
                "{name}"
            );
        }
    }

    #[test]
    fn a_form_that_loops_or_repeats_itself_ends() {
        let mut doc = open();
        let red = boxes(&doc, "Colour")[0];
        let colour = doc
            .doc
            .get_dictionary(red)
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        // A parent that is its own child and its own parent, all of it set aside.
        let person = doc
            .doc
            .add_object(dictionary! { "T" => Object::string_literal("loop") });
        for (key, to) in [("Parent", person), ("Kids", person)] {
            let value = if key == "Kids" {
                Object::Array(vec![to.into(), colour.into()])
            } else {
                to.into()
            };
            doc.doc.get_dictionary_mut(person).unwrap().set(key, value);
        }
        doc.doc
            .get_dictionary_mut(colour)
            .unwrap()
            .set("Parent", person);
        doc.change_form(b"Fields", |f| f.insert(0, person.into()));
        for id in [red, person, colour] {
            mark(&mut doc, id, "away 4 x", None);
        }
        doc.settle_fields(None);
        doc.save_to_vec().unwrap();
    }

    #[test]
    fn thousands_of_boxes_of_one_name_are_made_one_in_no_time() {
        let mut doc = open();
        let parent = doc.doc.add_object(dictionary! { "T" => Object::string_literal("many"), "FT" => "Btn", "Ff" => FLAG_RADIO });
        let look = doc
            .doc
            .add_object(lopdf::Stream::new(Dictionary::new(), Vec::new()));
        let mut kids = Vec::new();
        for _ in 0..8_000 {
            let own = dictionary! {
                "Subtype" => "Widget", "T" => Object::string_literal("same"), "FT" => "Btn", "Ff" => FLAG_RADIO,
                "Parent" => parent, "AS" => "On", MARK => Object::string_literal("one"),
                "AP" => dictionary! { "N" => dictionary! { "On" => look } },
            };
            kids.push(Object::Reference(doc.doc.add_object(own)));
        }
        doc.doc
            .get_dictionary_mut(parent)
            .unwrap()
            .set("Kids", kids);
        doc.change_form(b"Fields", |f| f.push(parent.into()));
        let started = std::time::Instant::now();
        assert_eq!(doc.settle_fields(None), 8_000);
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
        assert_eq!(boxes(&doc, "many.same").len(), 8_000);
    }
}
