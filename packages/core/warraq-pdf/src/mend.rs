//! What `lopdf` leaves out of a badly written file, put back.
//!
//! The screen (PDFium) and the rasterizer (hayro) read a damaged file
//! forgivingly; `lopdf` drops what it cannot parse and says nothing. The
//! person saw every page while the tools worked on a file with one missing:
//! a content stream with no `/Length` was empty, so OCR, Redact, Flatten,
//! Combine and Extract wrote a blank page; a page holding a whole number too
//! long for 64 bits, or not saying `/Type /Page`, was no page, so Delete and
//! Redact worked on the page after the one asked for (bug list, L1 and L2).
//!
//! A file whose own index names the wrong places had no pages at all here:
//! Flatten wrote an empty file and called it done (L34). `find_lost` looks
//! for the objects themselves, and the file is loaded with an index that
//! has their places added at its end.
//!
//! And after loading, three things are made to agree with the screen:
//!
//! - a stream whose length is missing or wrong runs to its `endstream`;
//! - an object the file's table lists and `lopdf` dropped is read again by the
//!   forgiving reader below;
//! - the page list is walked the way PDFium walks it (`page_list`).
//!
//! Everything here reads hostile bytes: nothing indexes without a check, what
//! is read twice is bounded, and a file with nothing wrong costs one look at
//! its table.
use crate::incremental::write_object;
use lopdf::xref::XrefEntry;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// Arrays and dictionaries nested deeper than this are given up, not
/// followed: the reader is recursive, and a stack overflow ends the engine.
const MAX_NESTING: usize = 64;
/// The most the object streams looked into again may inflate to, all of them
/// together. A small file can hold any number of containers that each inflate to the limit.
const MAX_CONTAINERS: usize = 32 << 20;
/// The most dropped objects of all containers may take as text. Read, a list
/// of numbers takes fifty times the memory it takes in the file.
const MAX_MEMBERS: usize = 8 << 20;
/// `/Pages` nodes nested deeper than this are not followed, as in `lopdf`.
const MAX_TREE_DEPTH: usize = 256;

/// How far from its place in the index an object's `12 0 obj` may end. An
/// index can name a million places in the same long stretch of spaces.
const MAX_HEADER: usize = 256;
/// The most blanks between a stream's data and its `endstream`. Each of many
/// streams can have its length end in the same long stretch of them.
const MAX_PADDING: usize = 1024;
/// Data protected with AES is whole blocks of this many bytes.
const AES_BLOCK: usize = 16;
/// Objects numbered past this are not looked for: a file may claim any number,
/// and the index is as long as the highest one.
const MAX_LOST_NUMBER: u32 = 8_388_607;

/// An object the file's index has at the wrong place, or not at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Place {
    pub number: u32,
    pub generation: u16,
    /// Counted from the start of the file, whatever stands before its header.
    pub at: usize,
}

/// The objects that `file` holds and its index does not lead to, and the bytes
/// with an index of their places added at the end. `None` when there is
/// nothing to find. `doc` is what `lopdf` made of the file, if it could.
pub(crate) fn find_lost(doc: Option<&Document>, file: &[u8]) -> Option<(Vec<Place>, Vec<u8>)> {
    let header = header_at(file);
    let bytes = &file[header..];
    let no_entries = BTreeMap::new();
    let entries = doc.map_or(&no_entries, |d| &d.reference_table.entries);
    let known = |number: u32| match entries.get(&number) {
        Some(XrefEntry::Normal { offset, .. }) => {
            object_header(bytes, *offset as usize).is_some_and(|(id, _)| id.0 == number)
        }
        Some(XrefEntry::Compressed { .. }) => true,
        _ => false,
    };
    let root = doc.and_then(|d| d.trailer.get(b"Root").and_then(Object::as_reference).ok());
    // `lopdf` found no index either, and made one by looking for itself.
    let made = doc.is_some_and(|d| d.xref_start == 0);
    // PDFium goes through the whole file when the index does not lead to the
    // catalogue, and then goes by no place the index has. An object said to
    // be free is one deleted, unless that is it.
    let whole = made || !root.is_some_and(|root| known(root.0));
    let misplaced = |(number, entry): (&u32, &XrefEntry)| {
        matches!(entry, XrefEntry::Normal { .. }) && !known(*number)
    };
    if !whole && !entries.iter().any(misplaced) {
        return None;
    }
    let standing = standing(bytes);
    let right = |(number, &(_, at)): (&u32, &(u16, usize))| match entries.get(number) {
        Some(XrefEntry::Normal { offset, .. }) if whole => *offset as usize == at,
        Some(XrefEntry::Normal { .. }) => known(*number),
        // Not in the index, or free: looked for only when none of it counts.
        entry => !whole || matches!(entry, Some(XrefEntry::Compressed { .. })),
    };
    let from = match doc {
        Some(doc) if !whole => doc.trailer.clone(),
        _ => standing
            .trailer
            .or_else(|| doc.map(|d| d.trailer.clone()))?,
    };
    let lost: Vec<Place> = standing
        .objects
        .iter()
        // With no index, nothing stands behind the one written here; and the
        // rasterizer, left to look for itself, can find other objects.
        .filter(|object| made || !right(*object))
        .map(|(&number, &(generation, at))| Place {
            number,
            generation,
            at: at + header,
        })
        .collect();
    if lost.is_empty() {
        return None;
    }
    let mut trailer = Dictionary::new();
    for key in [b"Root".as_slice(), b"Info", b"ID", b"Encrypt", b"encrypt"] {
        if let Ok(value) = from.get(key) {
            trailer.set(key, value.clone());
        }
    }
    let highest = lost
        .last()?
        .number
        .max(entries.keys().last().copied().unwrap_or(0));
    trailer.set("Size", i64::from(highest) + 1);
    if let Some(doc) = doc.filter(|d| d.xref_start > 0) {
        trailer.set("Prev", doc.xref_start as i64);
    }
    let mut with_index = file.to_vec();
    let start = bytes.len() + 1;
    with_index.extend_from_slice(b"\nxref\n");
    for place in &lost {
        let (at, generation) = (place.at - header, place.generation);
        with_index.extend_from_slice(
            format!("{} 1\n{at:010} {generation:05} n \n", place.number).as_bytes(),
        );
    }
    with_index.extend_from_slice(b"trailer\n");
    write_object(&mut with_index, &Object::Dictionary(trailer));
    with_index.extend_from_slice(format!("\nstartxref\n{start}\n%%EOF\n").as_bytes());
    Some((lost, with_index))
}

/// `lopdf` counts every offset from the header, wherever it stands.
pub(crate) fn header_at(file: &[u8]) -> usize {
    file.windows(5).position(|w| w == b"%PDF-").unwrap_or(0)
}

/// What a look through the whole file finds.
#[derive(Default)]
struct Standing {
    /// Each object by number: its generation and place. Of two with one number
    /// the later is the newer.
    objects: BTreeMap<u32, (u16, usize)>,
    /// The last trailer, or index kept in a stream, that names a catalogue.
    trailer: Option<Dictionary>,
}

/// Goes through the file as PDFium does when its index is no use: word by word,
/// and each object as a whole. What is inside an object is not looked at: a file
/// kept in a stream, or words in a string, would be taken for this file's own,
/// and page 2 written with what they say (L40). It reads on from where an object
/// ends, or where it could not be read further, so each byte once.
fn standing(bytes: &[u8]) -> Standing {
    let mut found = Standing::default();
    let mut trailer = Dictionary::new();
    let mut protected = false;
    // What a later trailer says counts; what it leaves out stays.
    let add = |trailer: &mut Dictionary, dict: Dictionary| {
        for (key, value) in dict {
            trailer.set(key, value);
        }
    };
    let mut words = Words::new(bytes);
    // The two numbers last read, and where: `obj` after them makes an object.
    let mut numbers = [None; 2];
    loop {
        let word = words.next();
        let at = words.at - word.len();
        match word {
            [] => break,
            b"(" => words.text(),
            b"<" => words.hex(),
            b"trailer" => {
                let mut reader = Reader::new(bytes);
                reader.at = words.at;
                if let Some(Passed::Dictionary) = words.pass(0, false) {
                    if let Some(Object::Dictionary(dict)) = reader.object() {
                        add(&mut trailer, dict);
                    }
                }
            }
            _ if is_number(word) => {
                numbers = [numbers[1], Some((at, word))];
                continue;
            }
            b"obj" => {
                let (body, [Some((at, number)), Some((_, generation))]) = (words.at, numbers)
                else {
                    numbers = [None; 2];
                    continue;
                };
                // Damaged, the generation is 0 as nearly every one is.
                let generation = digits(generation).unwrap_or(0);
                if let Some(number @ 1..=MAX_LOST_NUMBER) = digits(number) {
                    found.objects.insert(number, (generation, at));
                }
                if let Some(Passed::Stream { index: true }) = words.pass(0, true) {
                    let mut reader = Reader::new(bytes);
                    reader.at = body;
                    if let Some(Object::Dictionary(dict)) = reader.object() {
                        // Saved without its password, if it were believed.
                        protected |= dict.has(b"encrypt");
                        add(&mut trailer, dict);
                    }
                }
            }
            _ => {}
        }
        numbers = [None; 2];
    }
    found.trailer = (!protected && trailer.has(b"Root")).then_some(trailer);
    found
}

/// What was passed over, as far as it matters to what comes after it.
enum Passed {
    Number(i64),
    Name(bool),
    Dictionary,
    Stream { index: bool },
    Other,
}

/// PDFium's own reading of a file, word by word, which finds no more than where
/// each object ends. `Reader` below forgives other things, and what is left
/// over of a badly made object is read as more objects: one that ends a few
/// bytes sooner here than on the screen gives the file another page (L47). So
/// this follows `CPDF_SyntaxParser`, its odd turns too.
struct Words<'a> {
    bytes: &'a [u8],
    at: usize,
    ends: Ends<'a>,
}

impl<'a> Words<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            at: 0,
            ends: Ends::new(bytes),
        }
    }

    /// The next word, empty at the end of the file.
    fn next(&mut self) -> &'a [u8] {
        let mut reader = Reader::new(self.bytes);
        reader.at = self.at;
        reader.skip_space();
        let start = reader.at;
        match reader.take() {
            None => {}
            Some(b'/') => {
                reader.take_while(is_regular);
            }
            Some(b @ (b'<' | b'>')) if reader.peek() == Some(b) => reader.at += 1,
            Some(b) if is_regular(b) => {
                reader.take_while(is_regular);
            }
            Some(_) => {}
        }
        self.at = reader.at;
        &self.bytes[start..reader.at]
    }

    /// Past a string in round brackets, its opening one read already.
    fn text(&mut self) {
        let mut reader = Reader::new(self.bytes);
        reader.at = self.at;
        reader.text();
        self.at = reader.at;
    }

    /// Past a string of digits: to the next `>`, whatever stands before it.
    fn hex(&mut self) {
        let rest = &self.bytes[self.at..];
        let end = rest.iter().position(|b| *b == b'>');
        self.at += end.map_or(rest.len(), |n| n + 1);
    }

    /// Past the next thing in an object, `None` when it is none. An object
    /// itself is read strictly, and what is in it is not.
    fn pass(&mut self, depth: usize, strict: bool) -> Option<Passed> {
        if depth >= MAX_NESTING {
            return None;
        }
        let start = self.at;
        let word = self.next();
        match word {
            [] => None,
            b"true" | b"false" | b"null" => Some(Passed::Other),
            b"(" => {
                self.text();
                Some(Passed::Other)
            }
            b"<" => {
                self.hex();
                Some(Passed::Other)
            }
            b"[" => {
                while self.pass(depth + 1, false).is_some() {}
                let closed = self.bytes[..self.at].ends_with(b"]");
                (closed || !strict).then_some(Passed::Other)
            }
            [b'/', name @ ..] => Some(Passed::Name(name == b"XRef")),
            b"<<" => self.dictionary(depth, strict),
            b">>" => {
                self.at = start;
                None
            }
            _ if is_number(word) => {
                let after = self.at;
                let (generation, letter) = (self.next(), self.next());
                if is_number(generation) && letter == b"R" {
                    return Some(Passed::Other);
                }
                self.at = after;
                match number(word) {
                    Object::Integer(n) => Some(Passed::Number(n)),
                    Object::Real(n) => Some(Passed::Number(n as i64)),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    fn dictionary(&mut self, depth: usize, strict: bool) -> Option<Passed> {
        let (mut length, mut index) = (None, false);
        loop {
            let word = self.next();
            match word {
                [] => return None,
                b">>" => break,
                b"endobj" => {
                    self.at -= word.len();
                    break;
                }
                b"/" if !strict => {}
                [b'/', ..] => {
                    let key = Reader::new(&word[1..]).name();
                    let Some(value) = self.pass(depth + 1, false) else {
                        if !strict {
                            continue;
                        }
                        self.line();
                        return None;
                    };
                    match key.as_slice() {
                        b"Length" => {
                            length = match value {
                                Passed::Number(n) => usize::try_from(n).ok(),
                                _ => None,
                            }
                        }
                        b"Type" => index = matches!(value, Passed::Name(true)),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        let after = self.at;
        if self.next() != b"stream" {
            self.at = after;
            return Some(Passed::Dictionary);
        }
        self.line();
        // The word that ends it is the next one after its length, past remarks
        // too; else it is looked for.
        let ends_at = length.and_then(|n| self.at.checked_add(n)).filter(|&end| {
            let after = self.bytes.get(end..).unwrap_or_default();
            let word = Words::new(&after[..after.len().min(MAX_PADDING)]).next();
            word.starts_with(b"endstream")
        });
        self.at = match ends_at {
            Some(end) => end,
            None => self.at + self.ends.data(self.at, None)?.len(),
        };
        // Past the word that ends it, unless that is the object's own.
        let after = self.at;
        if self.next() == b"endobj" {
            self.at = after;
        }
        Some(Passed::Stream { index })
    }

    /// To the start of the next line.
    fn line(&mut self) {
        let rest = &self.bytes[self.at..];
        let end = rest.iter().position(|b| matches!(b, b'\r' | b'\n'));
        self.at += end.map_or(rest.len(), |n| n + line_end(&rest[n..]));
    }
}

/// The whole number that `word` starts with.
fn digits<N: std::str::FromStr>(word: &[u8]) -> Option<N> {
    let end = word.iter().position(|b| !b.is_ascii_digit());
    let digits = &word[..end.unwrap_or(word.len())];
    std::str::from_utf8(digits).ok()?.parse().ok()
}

fn is_number(word: &[u8]) -> bool {
    !word.is_empty()
        && word
            .iter()
            .all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.'))
}

/// Puts back what `lopdf` dropped of `file`, the bytes `doc` was loaded from.
/// True when an object was put back: the rasterizer may have dropped it too.
/// `found` says that the file's index was not, so nothing tells which object
/// each container holds but the containers.
pub(crate) fn mend(doc: &mut Document, file: &[u8], found: bool) -> bool {
    let bytes = &file[header_at(file)..];
    let mut ends = Ends::new(bytes);
    ends.in_blocks = in_blocks(doc);
    let objects = mend_objects(doc, &mut ends);
    mend_streams(doc, &mut ends);
    mend_members(doc, found) || objects
}

/// Whether the file is protected with AES, whose streams are whole blocks.
/// Asked before it is decrypted, when the loader may have hidden the entry
/// under a small letter (`crypt::load_mended`).
fn in_blocks(doc: &Document) -> bool {
    let entry = [b"encrypt".as_slice(), b"Encrypt"]
        .into_iter()
        .find_map(|key| doc.trailer.get(key).ok());
    let inside = |of: &Object| {
        let (_, object) = doc.dereference(of).ok()?;
        object.as_dict().ok().cloned()
    };
    let filters = entry
        .and_then(inside)
        .and_then(|encrypt| inside(encrypt.get(b"CF").ok()?));
    filters.is_some_and(|filters| {
        filters.iter().any(|(_, filter)| {
            inside(filter).is_some_and(|filter| {
                filter
                    .get(b"CFM")
                    .and_then(Object::as_name)
                    .is_ok_and(|method| method.starts_with(b"AESV"))
            })
        })
    })
}

/// Where streams can end, found once: looking from each stream to the end of
/// the file would take minutes on a file of a hundred thousand streams.
struct Ends<'a> {
    bytes: &'a [u8],
    /// Every `endstream` and `endobj` that is a whole word, in order, once one
    /// is needed.
    found: Option<(Vec<usize>, Vec<usize>)>,
    /// The streams are protected with AES, in blocks of 16 bytes.
    in_blocks: bool,
}

impl<'a> Ends<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            found: None,
            in_blocks: false,
        }
    }

    /// The data of the stream starting at `start`: `length` bytes when the
    /// word `endstream` comes next after them, else up to the first
    /// `endstream` or `endobj` that stands as a word of its own, as on the
    /// screen: one with no `endstream` took the text of the next (L67).
    fn data(&mut self, start: usize, length: Option<usize>) -> Option<&'a [u8]> {
        let bytes = self.bytes;
        if let Some(data) = length.and_then(|n| bytes.get(start..start.checked_add(n)?)) {
            let after = &bytes[start + data.len()..];
            let near = &after[..after.len().min(MAX_PADDING)];
            let blanks = near.iter().take_while(|b| is_space(**b)).count();
            if after[blanks..].starts_with(b"endstream") {
                return Some(data);
            }
        }
        let (streams, objects) = self.found.get_or_insert_with(|| {
            let blank = |at: usize| bytes.get(at).is_none_or(|b| is_space(*b));
            // Data with no line end after it has its `endstream` right at it.
            let last = |after: usize| {
                let rest = bytes.get(after..).unwrap_or_default();
                let near = &rest[..rest.len().min(MAX_PADDING)];
                let blanks = near.iter().take_while(|b| is_space(**b)).count();
                let next = &rest[blanks..];
                next.is_empty()
                    || next
                        .strip_prefix(b"endobj")
                        .is_some_and(|rest| rest.first().is_none_or(|b| is_space(*b)))
            };
            let all = |word: &[u8], ends_data: bool| {
                let places = bytes.windows(word.len()).enumerate();
                let places = places.filter(|(_, w)| *w == word).map(|(at, _)| at);
                places
                    .filter(|at| {
                        let after = at + word.len();
                        blank(after)
                            && (at.checked_sub(1).is_none_or(blank) || ends_data && last(after))
                    })
                    .collect()
            };
            (all(b"endstream", true), all(b"endobj", false))
        });
        let first = |of: &[usize]| of.get(of.partition_point(|&at| at < start)).copied();
        let end = match (first(streams), first(objects)) {
            (Some(stream), Some(object)) => stream.min(object),
            (stream, object) => stream.or(object)?,
        };
        let data = bytes.get(start..end)?;
        // One line end before the word belongs to the file, not to the data.
        let cut = match data {
            [.., b'\r', b'\n'] => 2,
            [.., b'\r' | b'\n'] => 1,
            _ => 0,
        };
        // Protected data ends in any byte, and one that looks like half a line
        // end went with it: one byte short it cannot be opened, and its page
        // came out blank, 1 time in 75 (L69). Whole blocks tell which it is.
        let whole = |cut: &usize| (data.len() - cut).is_multiple_of(AES_BLOCK);
        let cut = match self.in_blocks {
            true => (0..=cut).rev().find(whole).unwrap_or(cut),
            false => cut,
        };
        Some(&data[..data.len() - cut])
    }
}

/// How many bytes the line end at the start of `s` takes.
fn line_end(s: &[u8]) -> usize {
    match s {
        [b'\r', b'\n', ..] => 2,
        [b'\r' | b'\n', ..] => 1,
        _ => 0,
    }
}

/// Streams `lopdf` could not measure while it parsed: it kept where their data
/// starts, and either left them empty or believed a length it never checked.
fn mend_streams(doc: &mut Document, ends: &mut Ends) {
    // Two streams cannot share their data, so all of them together hold no
    // more than the file; a hostile table can name one stream many times.
    let mut left = ends.bytes.len();
    for object in doc.objects.values_mut() {
        let Object::Stream(stream) = object else {
            continue;
        };
        let Some(start) = stream.start_position else {
            continue;
        };
        let whole = |n: &usize| !ends.in_blocks || n.is_multiple_of(AES_BLOCK);
        let known = Some(stream.content.len()).filter(|n| *n > 0 && whole(n));
        let Some(data) = ends.data(start, known) else {
            continue;
        };
        if data.len() > left {
            return;
        }
        left -= data.len();
        if data.len() != stream.content.len() {
            stream.content = data.to_vec();
        }
        // Written out even for an empty stream: a file saved from these
        // objects needs it.
        stream.dict.set("Length", data.len() as i64);
    }
}

/// Objects the file's table lists, whose place really holds them, and which
/// `lopdf` dropped. True when any was put back.
fn mend_objects(doc: &mut Document, ends: &mut Ends) -> bool {
    let bytes = ends.bytes;
    // An object standing where another should is kept by `lopdf` under the
    // number it says, over the one that really has that number.
    let taken: HashSet<u32> = doc
        .reference_table
        .entries
        .iter()
        .filter_map(|(&number, entry)| match *entry {
            XrefEntry::Normal { offset, .. } => {
                let (id, _) = object_header(bytes, offset as usize)?;
                (id.0 != number).then_some(id.0)
            }
            _ => None,
        })
        .collect();
    let mut found = Vec::new();
    // As for streams: objects do not overlap, unless the table is hostile.
    let mut left = bytes.len();
    for (&number, entry) in &doc.reference_table.entries {
        let XrefEntry::Normal { offset, .. } = *entry else {
            continue;
        };
        if has_number(doc, number) && !taken.contains(&number) {
            continue;
        }
        let Some((id, body)) = object_header(bytes, offset as usize) else {
            continue;
        };
        if id.0 != number {
            continue;
        }
        let mut reader = Reader::new(&bytes[body..]);
        let object = reader.object();
        let read = reader.at;
        if read > left {
            break;
        }
        left -= read;
        let Some(object) = object else { continue };
        let object = match (object, reader.stream_data()) {
            (Object::Dictionary(dict), Some(at)) => {
                let length = dict
                    .get(b"Length")
                    .and_then(|l| doc.dereference(l))
                    .and_then(|(_, l)| l.as_i64())
                    .ok()
                    .and_then(|l| usize::try_from(l).ok());
                let Some(data) = ends.data(body + at, length) else {
                    continue;
                };
                if data.len() > left {
                    break;
                }
                left -= data.len();
                Object::Stream(Stream::new(dict, data.to_vec()))
            }
            (object, _) => object,
        };
        found.push((id, object));
    }
    for (id, _) in &found {
        doc.objects.remove(id);
    }
    put_back(doc, found)
}

/// Objects kept in an object stream which `lopdf` dropped, because it could
/// not read them or could not open their container. Run again once an
/// encrypted file is decrypted, whose containers cannot be read before. True
/// when any was put back.
///
/// With no index (`every`), all that any container holds is wanted.
pub(crate) fn mend_members(doc: &mut Document, every: bool) -> bool {
    let mut wanted: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    if every {
        let streams = doc.objects.iter().filter(|(_, o)| {
            o.as_stream()
                .is_ok_and(|stream| stream.dict.has_type(b"ObjStm"))
        });
        wanted.extend(streams.map(|(id, _)| (id.0, Vec::new())));
    }
    for (&number, entry) in &doc.reference_table.entries {
        if let XrefEntry::Compressed { container, .. } = *entry {
            if !has_number(doc, number) {
                wanted.entry(container).or_default().push(number);
            }
        }
    }
    let mut found = Vec::new();
    let mut left = MAX_CONTAINERS;
    let mut to_read = MAX_MEMBERS;
    for (container, numbers) in wanted {
        let Ok(Object::Stream(stream)) = doc.get_object((container, 0)) else {
            continue;
        };
        // A container still encrypted is hidden from `lopdf` by its name.
        if !stream.dict.has_type(b"ObjStm") {
            continue;
        }
        let Ok(content) = stream.get_plain_content_with_limit(left) else {
            continue;
        };
        left = left.saturating_sub(content.len());
        let mut members = members(stream, &content);
        members.sort_by_key(|(_, at, _)| *at);
        // Each runs to where the next one starts, so no byte is read for two.
        // Of several said to start at one place, the last is the one read.
        let starts: Vec<usize> = members.iter().map(|(_, at, _)| *at).collect();
        for (k, (number, at, _)) in members.into_iter().enumerate() {
            let end = starts.get(k + 1).copied().unwrap_or(content.len());
            let Some(body) = content.get(at..end) else {
                continue;
            };
            let listed = numbers.binary_search(&number).is_ok();
            if body.is_empty() || !(listed || every && !has_number(doc, number)) {
                continue;
            }
            let Some(rest) = to_read.checked_sub(body.len()) else {
                return put_back(doc, found);
            };
            to_read = rest;
            if let Some(object) = Reader::new(body).object() {
                found.push(((number, 0), object));
            }
        }
    }
    put_back(doc, found)
}

/// The numbers in an object stream, where in `content` each one starts, and
/// which one of the stream's it is.
fn members(stream: &Stream, content: &[u8]) -> Vec<(u32, usize, u16)> {
    let Some(first) = stream
        .dict
        .get(b"First")
        .and_then(Object::as_i64)
        .ok()
        .and_then(|n| usize::try_from(n).ok())
    else {
        return Vec::new();
    };
    let numbers: Vec<Option<usize>> = content
        .get(..first)
        .unwrap_or_default()
        .split(|b| is_space(*b))
        .filter(|word| !word.is_empty())
        .map(|word| std::str::from_utf8(word).ok()?.parse().ok())
        .collect();
    numbers
        .as_chunks::<2>()
        .0
        .iter()
        .enumerate()
        .filter_map(|(place, pair)| {
            let number = u32::try_from(pair[0]?).ok()?;
            let at = first.checked_add(pair[1]?)?;
            Some((number, at, u16::try_from(place).ok()?))
        })
        .collect()
}

/// References to an object by its number and a generation it does not have,
/// which PDFium follows all the same: made to name the object there is. An
/// object is first given the generation the file's table has for it, which is
/// the one the rasterizer looks for, whatever the object itself says. True
/// when anything was changed. Not before a file is decrypted: an object's key
/// is made from its generation.
pub(crate) fn mend_references(doc: &mut Document) -> bool {
    let mut other = Vec::new();
    for (&number, entry) in &doc.reference_table.entries {
        if let XrefEntry::Normal { generation, .. } = *entry {
            let id = (number, generation);
            if !doc.objects.contains_key(&id) {
                let mut same = doc.objects.range((number, 0)..=(number, u16::MAX));
                other.extend(same.next().map(|(have, _)| (*have, id)));
            }
        }
    }
    for (have, id) in &other {
        if let Some(object) = doc.objects.remove(have) {
            doc.objects.insert(*id, object);
        }
    }
    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    let mut any = !other.is_empty();
    for object in doc.objects.values_mut() {
        any |= mend_references_in(object, &ids);
    }
    // The catalogue is named there.
    for (_, object) in doc.trailer.iter_mut() {
        any |= mend_references_in(object, &ids);
    }
    any
}

fn mend_references_in(object: &mut Object, ids: &[ObjectId]) -> bool {
    // Nested no deeper than the reader that made it allows.
    match object {
        Object::Reference(id) => {
            let at = ids.partition_point(|have| have.0 < id.0);
            match ids.get(at) {
                Some(have) if have.0 == id.0 && ids.binary_search(id).is_err() => {
                    *id = *have;
                    true
                }
                _ => false,
            }
        }
        // Every one of them, not up to the first that is changed.
        Object::Array(items) => {
            let mut any = false;
            for item in items {
                any |= mend_references_in(item, ids);
            }
            any
        }
        Object::Dictionary(dict) | Object::Stream(Stream { dict, .. }) => {
            let mut any = false;
            for (_, value) in dict.iter_mut() {
                any |= mend_references_in(value, ids);
            }
            any
        }
        _ => false,
    }
}

/// Where the objects `wanted` are kept in the object streams of `doc`: the
/// stream's number, and which one in it. Only where what is read there is what
/// `doc` has: of two streams with one number, one is the older.
pub(crate) fn kept_in(doc: &Document, wanted: &BTreeSet<u32>) -> BTreeMap<u32, (u32, u16)> {
    let mut found = BTreeMap::new();
    let mut left = MAX_CONTAINERS;
    let mut to_read = MAX_MEMBERS;
    for (&(container, generation), object) in &doc.objects {
        let Ok(stream) = object.as_stream() else {
            continue;
        };
        if generation != 0 || !stream.dict.has_type(b"ObjStm") || found.len() == wanted.len() {
            continue;
        }
        let Ok(content) = stream.get_plain_content_with_limit(left) else {
            continue;
        };
        left = left.saturating_sub(content.len());
        let listed = members(stream, &content);
        let mut starts: Vec<usize> = listed.iter().map(|(_, at, _)| *at).collect();
        starts.sort_unstable();
        for (number, at, place) in listed {
            if !wanted.contains(&number) || found.contains_key(&number) {
                continue;
            }
            let next = starts.partition_point(|start| *start <= at);
            let end = starts.get(next).copied().unwrap_or(content.len());
            let Some(body) = content.get(at..end) else {
                continue;
            };
            let Some(rest) = to_read.checked_sub(body.len()) else {
                return found;
            };
            to_read = rest;
            let read = Reader::new(body).object();
            if read.is_some() && read.as_ref() == doc.objects.get(&(number, 0)) {
                found.insert(number, (container, place));
            }
        }
    }
    found
}

fn put_back(doc: &mut Document, found: Vec<(ObjectId, Object)>) -> bool {
    let any = !found.is_empty();
    for (id, object) in found {
        doc.max_id = doc.max_id.max(id.0);
        doc.objects.entry(id).or_insert(object);
    }
    any
}

fn has_number(doc: &Document, number: u32) -> bool {
    doc.objects
        .range((number, 0)..=(number, u16::MAX))
        .next()
        .is_some()
}

/// `12 0 obj` at `at`: the number, and where the object itself starts.
pub(crate) fn object_header(bytes: &[u8], at: usize) -> Option<(ObjectId, usize)> {
    let window = bytes.get(at..)?;
    let mut reader = Reader::new(&window[..window.len().min(MAX_HEADER)]);
    // Not `skip_space`, which passes over comments: macOS lists an object it
    // never wrote at offset 0, and the file's own header is a comment there.
    reader.take_while(is_space);
    let number = reader.whole_number()?;
    reader.skip_space();
    let generation = reader.take_while(is_regular);
    reader.skip_space();
    if !reader.rest().starts_with(b"obj") {
        return None;
    }
    // Damaged, the generation is 0 as nearly every one is; what names the
    // object by another is put right by `mend_references`.
    let generation = std::str::from_utf8(generation).ok();
    let generation = generation.and_then(|g| g.parse().ok()).unwrap_or(0);
    let id = (u32::try_from(number).ok()?, generation);
    Some((id, at + reader.at + 3))
}

/// The document's pages in order, as PDFium lists them for the screen: a kid
/// that has kids is a branch and any other dictionary is a page, whatever
/// either calls itself. A page or a branch written inside its parent, where
/// PDF wants a reference, becomes an object of its own.
#[derive(Default)]
pub(crate) struct PageList {
    pub pages: Vec<ObjectId>,
    /// Objects changed to point at what became an object of its own.
    pub changed: Vec<ObjectId>,
}

pub(crate) fn page_list(doc: &mut Document) -> PageList {
    let mut list = PageList::default();
    let Some(root) = root_of_pages(doc, &mut list) else {
        return list;
    };
    // The nodes being walked, each with its kids and the next one to take.
    let mut open: Vec<(ObjectId, Vec<ObjectId>, usize)> =
        vec![(root, kids(doc, root, &mut list).unwrap_or_default(), 0)];
    // As `lopdf`: a file cannot list more kids than it has objects, or a
    // small one could claim pages without end.
    let mut left = doc.objects.len();
    while let Some((_, under, next)) = open.last_mut() {
        let Some(&kid) = under.get(*next) else {
            open.pop();
            continue;
        };
        *next += 1;
        if left == 0 {
            break;
        }
        left -= 1;
        if doc.get_dictionary(kid).is_err() {
            continue;
        }
        match kids(doc, kid, &mut list) {
            None => list.pages.push(kid),
            Some(under) => {
                if open.len() < MAX_TREE_DEPTH && open.iter().all(|(id, ..)| *id != kid) {
                    open.push((kid, under, 0));
                }
            }
        }
    }
    list
}

/// A number of points past this is no page's: a whole number too long for 64
/// bits, which `lopdf` reads as a fraction and PDFium as 0.
const MAX_POINTS: f32 = 1.0e9;
/// The size PDFium gives a page that has none of its own.
const USUAL_SIZE: [i64; 4] = [0, 0, 612, 792];

/// What the pages say of themselves that PDFium does not go by, taken out: in
/// a list of contents, what is no content (the engine read such a page as
/// blank); and a box with no room in it, or none that can be used (it took a
/// page for millions of points tall, and a redaction of its words covered
/// nothing). True when anything was. It is not written to the file unless the
/// page is changed.
pub(crate) fn mend_pages(doc: &mut Document, pages: &[ObjectId]) -> bool {
    let mut any = false;
    // A list kept apart may be many pages': it is gone through once.
    let mut seen = HashSet::new();
    for &id in pages {
        let Ok(page) = doc.get_dictionary(id) else {
            continue;
        };
        let contents = page.get(b"Contents").ok();
        let apart = contents.and_then(|c| c.as_reference().ok());
        let list = match apart {
            Some(id) if !seen.insert(id) => None,
            Some(id) => doc.get_object(id).ok(),
            None => contents,
        };
        let is_content = |o: &Object| {
            o.as_reference()
                .is_ok_and(|id| matches!(doc.get_object(id), Ok(Object::Stream(_))))
        };
        let kept = list
            .and_then(|l| l.as_array().ok())
            .filter(|l| !l.iter().all(is_content))
            .map(|l| {
                let kept = l.iter().filter(|o| is_content(o)).cloned().collect();
                Object::Array(kept)
            });
        // An object of another kind is none: the rasterizer went on to the next
        // stream in the file, and read the next page's words on this one.
        let none = contents
            .and_then(|c| doc.dereference(c).ok())
            .is_some_and(|(_, o)| {
                !matches!(o, Object::Stream(_) | Object::Array(_) | Object::Null)
            });
        let media = inherited(doc, page, b"MediaBox").is_some_and(|b| !is_box(doc, b));
        let crop = inherited(doc, page, b"CropBox").is_some_and(|b| !is_box(doc, b));
        let whole = inherited(doc, page, b"MediaBox")
            .filter(|_| !media)
            .cloned();
        if kept.is_none() && !none && !media && !crop {
            continue;
        }
        any = true;
        if let (Some(kept), Some(apart)) = (&kept, apart) {
            doc.objects.insert(apart, kept.clone());
        }
        let Ok(page) = doc.get_dictionary_mut(id) else {
            continue;
        };
        if let (Some(kept), None) = (kept, apart) {
            page.set("Contents", kept);
        }
        if none {
            page.remove(b"Contents");
        }
        let usual = || Object::Array(USUAL_SIZE.map(Object::Integer).to_vec());
        if media {
            page.set("MediaBox", usual());
        }
        if crop {
            // Cut to the page itself, so that it hides nothing of it.
            page.set("CropBox", whole.unwrap_or_else(usual));
        }
    }
    any
}

/// What `page` has under `key`, or the nearest branch above it.
fn inherited<'a>(doc: &'a Document, page: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    let mut node = page;
    for _ in 0..MAX_TREE_DEPTH {
        if let Ok(value) = node.get(key) {
            return Some(value);
        }
        node = node
            .get(b"Parent")
            .and_then(Object::as_reference)
            .and_then(|id| doc.get_dictionary(id))
            .ok()?;
    }
    None
}

/// Four numbers with some room between them.
fn is_box(doc: &Document, value: &Object) -> bool {
    let Ok(Object::Array(sides)) = doc.dereference(value).map(|(_, o)| o) else {
        return false;
    };
    let sides: Vec<f32> = sides
        .iter()
        .filter_map(|side| doc.dereference(side).ok()?.1.as_float().ok())
        .filter(|side| side.abs() < MAX_POINTS)
        .collect();
    matches!(sides[..], [a, b, c, d] if a != c && b != d)
}

/// The root of the page tree, made an object of its own when it is not one.
fn root_of_pages(doc: &mut Document, list: &mut PageList) -> Option<ObjectId> {
    let tree = doc.catalog().ok()?.get(b"Pages").ok()?;
    match tree {
        Object::Reference(id) => Some(*id),
        Object::Dictionary(_) => {
            let tree = tree.clone();
            let catalog = doc.trailer.get(b"Root").ok()?.as_reference().ok()?;
            let id = doc.add_object(tree);
            doc.get_dictionary_mut(catalog)
                .ok()?
                .set("Pages", Object::Reference(id));
            list.changed.push(catalog);
            Some(id)
        }
        _ => None,
    }
}

/// What `node` lists as its kids, `None` when it has no such list.
fn kids(doc: &mut Document, node: ObjectId, list: &mut PageList) -> Option<Vec<ObjectId>> {
    let array = doc
        .get_dictionary(node)
        .and_then(|d| d.get_deref(b"Kids", doc))
        .and_then(Object::as_array)
        .ok()?;
    if !array.iter().any(|kid| matches!(kid, Object::Dictionary(_))) {
        return Some(array.iter().filter_map(|k| k.as_reference().ok()).collect());
    }
    let mut array = array.clone();
    for kid in &mut array {
        if let Object::Dictionary(dict) = kid {
            let mut dict = std::mem::take(dict);
            dict.set("Parent", Object::Reference(node));
            *kid = Object::Reference(doc.add_object(dict));
        }
    }
    let ids = array.iter().filter_map(|k| k.as_reference().ok()).collect();
    doc.get_dictionary_mut(node)
        .ok()?
        .set("Kids", Object::Array(array));
    list.changed.push(node);
    Some(ids)
}

/// A forgiving reader of one object. Where `lopdf` gives the object up, it
/// goes on: a number it cannot hold is 0, as in PDFium; a word that means
/// nothing is null; a value with no key is passed over; and what is left open
/// at the object's end is closed there.
struct Reader<'a> {
    s: &'a [u8],
    at: usize,
    too_deep: bool,
}

enum Token {
    Object(Object),
    EndArray,
    EndDictionary,
}

fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | b'\0')
}

fn is_regular(b: u8) -> bool {
    !is_space(b)
        && !matches!(
            b,
            b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
        )
}

fn hex_digit(b: u8) -> Option<u8> {
    char::from(b).to_digit(16).map(|d| d as u8)
}

impl<'a> Reader<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self {
            s,
            at: 0,
            too_deep: false,
        }
    }

    fn rest(&self) -> &'a [u8] {
        self.s.get(self.at..).unwrap_or_default()
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.at).copied()
    }

    fn take(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.at += 1;
        Some(b)
    }

    fn take_while(&mut self, keep: impl Fn(u8) -> bool) -> &'a [u8] {
        let rest = self.rest();
        let n = rest.iter().position(|b| !keep(*b)).unwrap_or(rest.len());
        self.at += n;
        &rest[..n]
    }

    fn skip_space(&mut self) {
        loop {
            self.take_while(is_space);
            if self.peek() != Some(b'%') {
                return;
            }
            self.take_while(|b| !matches!(b, b'\r' | b'\n'));
        }
    }

    fn whole_number(&mut self) -> Option<u64> {
        let digits = self.take_while(|b| b.is_ascii_digit());
        std::str::from_utf8(digits).ok()?.parse().ok()
    }

    fn object(&mut self) -> Option<Object> {
        match self.token(0)? {
            Token::Object(object) => Some(object),
            Token::EndArray | Token::EndDictionary => None,
        }
    }

    /// Where the data starts, when the word `stream` comes next.
    fn stream_data(&mut self) -> Option<usize> {
        self.skip_space();
        if !self.rest().starts_with(b"stream") {
            return None;
        }
        self.at += b"stream".len();
        self.take_while(|b| matches!(b, b' ' | b'\t'));
        self.at += line_end(self.rest());
        Some(self.at)
    }

    /// The next thing inside an object; `None` at its end, however it ends.
    fn token(&mut self, depth: usize) -> Option<Token> {
        loop {
            self.skip_space();
            let object = match self.peek()? {
                b'/' => {
                    self.at += 1;
                    Object::Name(self.name())
                }
                b'(' => {
                    self.at += 1;
                    Object::String(self.text()?, StringFormat::Literal)
                }
                b'<' if self.rest().starts_with(b"<<") => {
                    self.at += 2;
                    Object::Dictionary(self.dictionary(depth)?)
                }
                b'<' => {
                    self.at += 1;
                    Object::String(self.hex()?, StringFormat::Hexadecimal)
                }
                b'[' => {
                    self.at += 1;
                    Object::Array(self.array(depth)?)
                }
                b']' => {
                    self.at += 1;
                    return Some(Token::EndArray);
                }
                b'>' if self.rest().starts_with(b">>") => {
                    self.at += 2;
                    return Some(Token::EndDictionary);
                }
                b if !is_regular(b) => {
                    // A bracket that closes nothing.
                    self.at += 1;
                    continue;
                }
                b'0'..=b'9' | b'+' | b'-' | b'.' => self.number(),
                _ => {
                    let start = self.at;
                    match self.take_while(is_regular) {
                        b"true" => Object::Boolean(true),
                        b"false" => Object::Boolean(false),
                        b"stream" | b"endstream" | b"endobj" | b"obj" | b"xref" | b"trailer" => {
                            // Left for `stream_data` to see.
                            self.at = start;
                            return None;
                        }
                        _ => Object::Null,
                    }
                }
            };
            return Some(Token::Object(object));
        }
    }

    fn array(&mut self, depth: usize) -> Option<Vec<Object>> {
        if depth >= MAX_NESTING {
            self.too_deep = true;
            return None;
        }
        let mut items = Vec::new();
        loop {
            let before = self.at;
            match self.token(depth + 1) {
                Some(Token::Object(object)) => items.push(object),
                Some(Token::EndDictionary) => {
                    // The dictionary around it ends: so does the array.
                    self.at = self.at.saturating_sub(2).max(before);
                    return Some(items);
                }
                Some(Token::EndArray) => return Some(items),
                None => return self.given_up(items),
            }
        }
    }

    fn dictionary(&mut self, depth: usize) -> Option<Dictionary> {
        if depth >= MAX_NESTING {
            self.too_deep = true;
            return None;
        }
        let mut dict = Dictionary::new();
        loop {
            match self.token(depth + 1) {
                Some(Token::Object(Object::Name(key))) => match self.token(depth + 1) {
                    Some(Token::Object(value)) => dict.set(key, value),
                    Some(Token::EndArray) => {}
                    Some(Token::EndDictionary) => return Some(dict),
                    None => return self.given_up(dict),
                },
                Some(Token::Object(_) | Token::EndArray) => {}
                Some(Token::EndDictionary) => return Some(dict),
                None => return self.given_up(dict),
            }
        }
    }

    /// What was read before the object's end came too early; nothing when it
    /// is nested too deep, for then the rest of it was never looked at.
    fn given_up<T>(&self, read: T) -> Option<T> {
        (!self.too_deep).then_some(read)
    }

    fn name(&mut self) -> Vec<u8> {
        let raw = self.take_while(is_regular);
        let mut name = Vec::with_capacity(raw.len());
        let mut i = 0;
        while let Some(&b) = raw.get(i) {
            let code = (b == b'#')
                .then(|| Some(hex_digit(*raw.get(i + 1)?)? << 4 | hex_digit(*raw.get(i + 2)?)?))
                .flatten();
            name.push(code.unwrap_or(b));
            i += if code.is_some() { 3 } else { 1 };
        }
        name
    }

    /// A string in round brackets, its opening one read already.
    fn text(&mut self) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        let mut open = 1usize;
        loop {
            match self.take()? {
                b'(' => {
                    open += 1;
                    out.push(b'(');
                }
                b')' => {
                    open -= 1;
                    if open == 0 {
                        return Some(out);
                    }
                    out.push(b')');
                }
                b'\r' => {
                    // Any line end inside a string is one line feed.
                    if self.peek() == Some(b'\n') {
                        self.at += 1;
                    }
                    out.push(b'\n');
                }
                b'\\' => match self.take()? {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'\r' => {
                        if self.peek() == Some(b'\n') {
                            self.at += 1;
                        }
                    }
                    b'\n' => {}
                    b @ b'0'..=b'7' => {
                        let mut code = u32::from(b - b'0');
                        for _ in 0..2 {
                            let Some(d @ b'0'..=b'7') = self.peek() else {
                                break;
                            };
                            self.at += 1;
                            code = code * 8 + u32::from(d - b'0');
                        }
                        // Past a byte the high bit is dropped (ISO 32000 §7.3.4.2).
                        out.push(code as u8);
                    }
                    b => out.push(b),
                },
                b => out.push(b),
            }
        }
    }

    /// A string in hexadecimal, its opening bracket read already.
    fn hex(&mut self) -> Option<Vec<u8>> {
        let digits: Vec<u8> = self
            .take_while(|b| b != b'>')
            .iter()
            .filter_map(|b| hex_digit(*b))
            .collect();
        self.take()?;
        Some(
            digits
                .chunks(2)
                .map(|pair| pair[0] << 4 | pair.get(1).copied().unwrap_or(0))
                .collect(),
        )
    }

    /// A number, or the reference it is the start of.
    fn number(&mut self) -> Object {
        let word = self.take_while(is_regular);
        if word.iter().all(u8::is_ascii_digit) {
            let after = self.at;
            if let Some(reference) = self.reference(word) {
                return reference;
            }
            self.at = after;
        }
        number(word)
    }

    /// The rest of `12 0 R`, whose first number is `word`. One that no object
    /// can have points at nothing.
    fn reference(&mut self, word: &[u8]) -> Option<Object> {
        self.skip_space();
        let generation = self.take_while(is_regular);
        if generation.is_empty() || !generation.iter().all(u8::is_ascii_digit) {
            return None;
        }
        self.skip_space();
        if self.take_while(is_regular) != b"R" {
            return None;
        }
        let id = std::str::from_utf8(word)
            .ok()
            .and_then(|w| w.parse().ok())
            .zip(
                std::str::from_utf8(generation)
                    .ok()
                    .and_then(|w| w.parse().ok()),
            );
        Some(id.map_or(Object::Null, Object::Reference))
    }
}

/// The number `word` starts with: signs after the first, and all from a second
/// point or a stray letter on, are passed over.
fn number(word: &[u8]) -> Object {
    let signs = word.iter().take_while(|b| matches!(b, b'+' | b'-')).count();
    let mut points = 0;
    let digits: String = word
        .iter()
        .skip(signs)
        .take_while(|b| {
            points += usize::from(**b == b'.');
            points < 2 && (b.is_ascii_digit() || **b == b'.')
        })
        .map(|b| char::from(*b))
        .collect();
    let below = word.first() == Some(&b'-');
    if digits.contains('.') {
        let n = digits.parse::<f32>().ok().filter(|n| n.is_finite());
        let n = n.unwrap_or(0.0);
        Object::Real(if below { -n } else { n })
    } else {
        let n = digits.parse::<i64>().unwrap_or(0);
        Object::Integer(if below { -n } else { n })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(s: &str) -> Option<Object> {
        Reader::new(s.as_bytes()).object()
    }

    #[test]
    fn protected_data_keeps_a_last_byte_that_looks_like_a_line_end() {
        let of = |last: &[u8], line: &str, in_blocks: bool| {
            let mut file = vec![b'x'; 32 - last.len()];
            file.extend_from_slice(last);
            file.extend_from_slice(format!("{line}endstream").as_bytes());
            let mut ends = Ends::new(&file);
            ends.in_blocks = in_blocks;
            ends.data(0, None).map(<[u8]>::len)
        };
        for (last, line) in [
            (&b"\r"[..], "\n"),
            (b"\r", ""),
            (b"\n", ""),
            (b"\r\n", ""),
            (b"\n", "\n"),
            (b"\r", "\r\n"),
            (b"x", "\n"),
            (b"x", "\r\n"),
            (b"x", ""),
        ] {
            assert_eq!(of(last, line, true), Some(32), "{last:?} {line:?}");
        }
        // Without a password nothing tells, and it is read as it always was.
        assert_eq!(of(b"\r", "\n", false), Some(31));
        assert_eq!(of(b"x", "\r\n", false), Some(32));
    }

    #[test]
    fn a_word_joined_to_letters_does_not_end_the_data() {
        for (file, read) in [
            (
                "aendstream endobjb\nendstream\nendobj",
                "aendstream endobjb",
            ),
            ("aendstream endobj b\nendstream", "a"),
            ("a.endobj b\nendstream", "a.endobj b"),
        ] {
            let data = Ends::new(file.as_bytes()).data(0, None);
            assert_eq!(data, Some(read.as_bytes()), "{file}");
        }
    }

    /// What `lopdf` reads, this reads the same.
    #[test]
    fn a_sound_object_reads_as_lopdf_reads_it() {
        let body = "<< /Type /Page /Kids [1 0 R 2 3 4 R 5 0 R -7 +8 .5 -.25 6. true false null] \
             /A#20B (a\\(b\\)(c) \\101\\7\\\n d\\r) /H <48 656C6C6F7> /D << /E [] /F (x)/G/H>> % remark\n /N 0 >>";
        let file = format!(
            "%PDF-1.7\n1 0 obj\n{body}\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            9 + 8 + body.len() + 8
        );
        let doc = Document::load_mem(file.as_bytes()).unwrap();
        assert_eq!(
            format!("{:?}", read(&format!("{body} endobj")).unwrap()),
            format!("{:?}", doc.get_object((1, 0)).unwrap())
        );
    }

    #[test]
    fn a_damaged_object_keeps_all_that_can_be_read() {
        for (damaged, sound) in [
            ("<</A 99999999999999999999 /B 1>>", "<</A 0/B 1>>"),
            ("<</A --5 /B 1.2.3>>", "<</A -5/B 1.2>>"),
            ("<</A nonsense /B 1>>", "<</A null/B 1>>"),
            ("<</A 5 6 /B 1>>", "<</A 5/B 1>>"),
            ("<</B 1 /A>>", "<</B 1>>"),
            ("<</B [1 2>>", "<</B [1 2]>>"),
            ("<</B 1 endobj", "<</B 1>>"),
            ("<</B 1 ) } >>", "<</B 1>>"),
            ("<</B 1 /A (never closed >> endobj", "<</B 1>>"),
            ("<</B 1 /A <48", "<</B 1>>"),
            ("<</A 99999999999 0 R /B 1>>", "<</A null/B 1>>"),
            ("<</A#zz 1>>", "<</A#23zz 1>>"),
        ] {
            assert_eq!(
                format!("{:?}", read(damaged)),
                format!("{:?}", read(sound)),
                "{damaged}"
            );
        }
    }

    #[test]
    fn what_is_nested_too_deep_is_not_read() {
        for endless in ["[".repeat(100_000), "<</A".repeat(100_000), String::new()] {
            assert_eq!(read(&endless), None);
        }
    }

    /// Files with nothing wrong keep every object and their pages, and are
    /// drawn from their own bytes, not from a copy.
    #[test]
    fn a_sound_file_is_left_as_it_is() {
        let root = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../tests/corpus/arabic/generated"
        );
        let mut looked = 0;
        for entry in std::fs::read_dir(root).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|e| e != "pdf") {
                continue;
            }
            let bytes = std::fs::read(&path).unwrap();
            let doc = crate::PdfDocument::open(bytes.clone(), None)
                .or_else(|_| crate::PdfDocument::open(bytes.clone(), Some("warraq")))
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            assert!(!doc.mended, "{}", path.display());
            assert!(doc.dirty_ids().is_empty(), "{}", path.display());
            if !doc.was_encrypted() {
                let plain = Document::load_mem(&bytes).unwrap();
                assert!(plain.objects == doc.doc.objects, "{}", path.display());
            }
            looked += 1;
        }
        assert!(looked > 10, "only {looked} files looked at");
    }
}
