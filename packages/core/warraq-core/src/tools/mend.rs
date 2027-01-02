//! `create.mendText`: a PDF another program drew of a text we know, whose
//! joined Arabic letters it left without a name, given their names.
//!
//! The iPhone's viewer draws Word, Excel and PowerPoint files of before 2007
//! as they look, and Apple's PDF writer leaves the glyphs it finds no
//! character for out of the font's map: "الموقع" is on the page and
//! "ا6وقع" in the search (row P33, 2026-12-31). The text of the file is known,
//! so each unnamed glyph is what makes its words be words of the file:
//! "ا?وقع" can only be "الموقع", and the same glyph in "ا?بيعات" agrees.
//!
//! A glyph is named only when the words it is in say one thing. What stays
//! unnamed is counted, for the person to be told.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::Deserialize;
use unicode_normalization::UnicodeNormalization;
use warraq_pdf::{Gap, PdfDocument};

use super::{args, Reply};
use crate::{CoreError, Document};

/// The most letters one joined glyph stands for ("الله" is one in some faces).
const MAX_LETTERS: usize = 4;
/// Pages read; what is learnt on them holds for the font on every page.
const MAX_PAGES: usize = 400;
/// Different words of the file that are held against the page's.
const MAX_WORDS: usize = 60_000;
/// Words on the pages looked at for one glyph: they agree or they do not.
const MAX_CLUES: usize = 60;
/// A longer run of letters is not a word.
const MAX_WORD: usize = 60;
/// Times the learning is gone over: a word with two unnamed glyphs waits for one of them.
const MAX_ROUNDS: usize = 6;
/// Unnamed glyphs in one word of the page that are worked out together; a word
/// with more waits for the others to be named by shorter ones.
const MAX_OPEN: usize = 3;
/// Letters held against letters in one file, all told: a second or so.
const MAX_STEPS: usize = 40_000_000;
/// Readings of the whole file, each with as many glyphs as there are stand-ins.
const MAX_READINGS: usize = 12;
/// Ways of fitting one word of the page into one of the file.
const MAX_FITS: usize = 16;

#[derive(Deserialize)]
struct Args {
    /// All the words of the file, in any order.
    text: String,
}

/// Letters no Arabic or English file has, one for each unnamed glyph while the
/// pages are read. Syriac and Thaana for the first try: they are read from the
/// right like Arabic, so the word around them keeps its order. Then Cherokee,
/// read from the left, for a glyph of an English word.
fn stand_ins(right: bool) -> Vec<char> {
    let ranges: &[(u32, u32)] = if right {
        &[(0x0712, 0x072F), (0x074D, 0x074F), (0x0780, 0x07A5)]
    } else {
        &[(0x13A0, 0x13F4)]
    };
    ranges
        .iter()
        .flat_map(|(a, b)| (*a..=*b).filter_map(char::from_u32))
        .collect()
}

/// The words of a text as they are compared: in their plain letters, without
/// what stands before and after them. Vowel marks and the stretching line are
/// left in: a glyph may hold them.
fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '\u{200E}' | '\u{200F}' | '\u{FFFC}' | '\u{FFFD}')
    })
    .map(|w| {
        let plain: String = w.nfkc().collect();
        plain
            .trim_matches(|c: char| !c.is_alphanumeric())
            .to_string()
    })
    .filter(|w| !w.is_empty() && w.chars().count() <= MAX_WORD)
}

/// Every way `shown` can be `known`, each of its stand-ins one to four letters
/// and the same letters wherever it stands.
fn fits(
    shown: &[char],
    known: &[char],
    unnamed: &HashSet<char>,
    so_far: &mut Vec<(char, String)>,
    out: &mut Vec<Vec<(char, String)>>,
    steps: &mut usize,
) {
    if out.len() >= MAX_FITS || *steps == 0 {
        return;
    }
    *steps -= 1;
    let Some((first, rest)) = shown.split_first() else {
        if known.is_empty() {
            out.push(so_far.clone());
        }
        return;
    };
    // Each letter left takes one at least.
    if shown.len() > known.len() {
        return;
    }
    if !unnamed.contains(first) {
        if known.first() == Some(first) {
            fits(rest, &known[1..], unnamed, so_far, out, steps);
        }
        return;
    }
    if let Some(is) = so_far
        .iter()
        .find(|(c, _)| c == first)
        .map(|(_, s)| s.clone())
    {
        let is: Vec<char> = is.chars().collect();
        if known.starts_with(&is) {
            fits(rest, &known[is.len()..], unnamed, so_far, out, steps);
        }
        return;
    }
    for n in 1..=MAX_LETTERS.min(known.len()) {
        so_far.push((*first, known[..n].iter().collect()));
        fits(rest, &known[n..], unnamed, so_far, out, steps);
        so_far.pop();
    }
}

/// What each stand-in of the pages' words is, by the file's words: letters, or
/// nothing where it is no part of them.
///
/// First by every word of the file. Then, for what two words of the file
/// could both settle ("محر?" is "محرك" or "محرر"), by those the pages do not
/// show as often as the file has them: the others are read already.
fn learn(
    shown: &BTreeMap<String, usize>,
    known: &BTreeMap<Vec<char>, usize>,
    stand_ins: &HashSet<char>,
    steps: &mut usize,
) -> HashMap<char, String> {
    let all: Vec<&Vec<char>> = known.keys().collect();
    let mut named: HashMap<char, String> = HashMap::new();
    for _ in 0..MAX_ROUNDS {
        let mut more = vote(shown, &all, stand_ins, &named, steps);
        if more.is_empty() {
            let mut read: HashMap<Vec<char>, usize> = HashMap::new();
            for (word, times) in shown {
                *read.entry(with_names(word, &named)).or_default() += times;
            }
            let missing: Vec<&Vec<char>> = known
                .iter()
                .filter(|(word, times)| read.get(*word).copied().unwrap_or(0) < **times)
                .map(|(word, _)| word)
                .collect();
            more = vote(shown, &missing, stand_ins, &named, steps);
        }
        if more.is_empty() {
            break;
        }
        named.extend(more);
    }
    named
}

fn with_names(word: &str, named: &HashMap<char, String>) -> Vec<char> {
    let mut out = Vec::with_capacity(word.len());
    for c in word.chars() {
        match named.get(&c) {
            Some(is) => out.extend(is.chars()),
            None => out.push(c),
        }
    }
    out
}

/// A word without the stand-ins at its edges; none where one is inside it too.
fn without_edges<'a>(word: &'a [char], stand_ins: &HashSet<char>) -> Option<&'a [char]> {
    let from = word.iter().position(|c| !stand_ins.contains(c))?;
    let to = word.iter().rposition(|c| !stand_ins.contains(c))? + 1;
    let rest = &word[from..to];
    (!rest.iter().any(|c| stand_ins.contains(c))).then_some(rest)
}

/// The stand-ins that most of the words they are in agree about.
fn vote(
    shown: &BTreeMap<String, usize>,
    known: &[&Vec<char>],
    stand_ins: &HashSet<char>,
    named: &HashMap<char, String>,
    steps: &mut usize,
) -> HashMap<char, String> {
    // How many words say what of a stand-in, and how many have it.
    let mut votes: HashMap<char, BTreeMap<String, usize>> = HashMap::new();
    let mut seen: HashMap<char, usize> = HashMap::new();
    let whole: HashSet<&[char]> = known.iter().map(|word| word.as_slice()).collect();
    for word in shown.keys() {
        let chars = with_names(word, named);
        let open: BTreeSet<char> = chars
            .iter()
            .copied()
            .filter(|c| stand_ins.contains(c))
            .collect();
        // A glyph alone, or with one letter, could be nearly anything.
        if open.is_empty() || open.len() > MAX_OPEN || chars.len() < open.len() + 2 {
            continue;
        }
        if open
            .iter()
            .all(|c| seen.get(c).is_some_and(|n| *n >= MAX_CLUES))
        {
            continue;
        }
        let gaps = chars.iter().filter(|c| stand_ins.contains(c)).count();
        let mut says: HashMap<char, BTreeSet<String>> = HashMap::new();
        for word in known {
            if word.len() < chars.len() || word.len() > chars.len() + gaps * (MAX_LETTERS - 1) {
                continue;
            }
            let mut ways = Vec::new();
            fits(&chars, word, stand_ins, &mut Vec::new(), &mut ways, steps);
            for (c, is) in ways.into_iter().flatten() {
                says.entry(c).or_default().insert(is);
            }
        }
        // A word of the file without what stands at its edge: that may be no
        // letter at all (a comma, a page break), and says so against "ة".
        if let Some(rest) = without_edges(&chars, stand_ins) {
            if whole.contains(rest) {
                for c in &open {
                    says.entry(*c).or_default().insert(String::new());
                }
            }
        }
        if says.is_empty() {
            continue;
        }
        for c in open {
            *seen.entry(c).or_default() += 1;
            for is in says.remove(&c).unwrap_or_default() {
                *votes.entry(c).or_default().entry(is).or_default() += 1;
            }
        }
    }
    let mut out = HashMap::new();
    for (c, says) in votes {
        let most = says.values().copied().max().unwrap_or(0);
        let mut best = says.iter().filter(|(_, n)| **n == most).map(|(s, _)| s);
        // Two words of three that have it agree, and on one thing.
        if let (Some(is), None) = (best.next(), best.next()) {
            if most * 3 >= seen.get(&c).copied().unwrap_or(0) * 2 {
                out.insert(c, is.clone());
            }
        }
    }
    out
}

/// How often each word is there.
fn counted(words: impl IntoIterator<Item = String>) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for word in words {
        *out.entry(word).or_default() += 1;
    }
    out
}

/// The words on the pages of a file.
fn read(bytes: Vec<u8>) -> Result<Vec<String>, CoreError> {
    let doc = Document::open(bytes, None)?;
    let mut out = Vec::new();
    for page in 0..doc.page_count().min(MAX_PAGES) {
        out.extend(words(&doc.extract_text(page)?));
    }
    Ok(out)
}

/// What stands between two spaces on the pages with an unreadable sign in it.
fn with_signs(bytes: Vec<u8>) -> Result<BTreeMap<String, usize>, CoreError> {
    let doc = Document::open(bytes, None)?;
    let mut out = Vec::new();
    for page in 0..doc.page_count().min(MAX_PAGES) {
        let text = doc.extract_text(page)?;
        let signs = text.split_whitespace().filter(|w| w.contains('\u{FFFD}'));
        out.extend(signs.map(str::to_string));
    }
    Ok(counted(out))
}

/// The stand-ins that are on the pages, and only ever alone or at the edge of a
/// word that is one of the file's without them.
fn beside_words(
    shown: &[String],
    stand_ins: &[char],
    known: &BTreeMap<Vec<char>, usize>,
) -> HashSet<char> {
    let ours: HashSet<char> = stand_ins.iter().copied().collect();
    let (mut beside, mut inside) = (HashSet::new(), HashSet::new());
    for word in shown {
        let signs = || word.chars().filter(|c| ours.contains(c));
        if signs().next().is_none() {
            continue;
        }
        let rest = word.trim_matches(|c: char| ours.contains(&c));
        let whole = !rest.chars().any(|c| ours.contains(&c))
            && words(rest).all(|w| known.contains_key(&w.chars().collect::<Vec<_>>()));
        if whole {
            beside.extend(signs());
        } else {
            inside.extend(signs());
        }
    }
    beside.retain(|c| !inside.contains(c));
    beside
}

/// The PDF without the empty boxes its writer drew for signs the font has not
/// (a page break, a slide's small bullet), and how many words have one still.
/// They are cut only where the words they stand beside are whole without them:
/// inside a word one may be a letter, and is to be seen.
fn without_boxes(
    pdf: Vec<u8>,
    known: &BTreeMap<Vec<char>, usize>,
) -> Result<(Vec<u8>, usize), CoreError> {
    let mut doc = PdfDocument::open(pdf.clone(), None)?;
    let pages = doc.without_boxes()?;
    if pages.is_empty() {
        return Ok((pdf, 0));
    }
    doc.cut_boxes(pages)?;
    let clean = doc.save_to_vec()?;
    let before = with_signs(pdf.clone())?;
    let after = with_signs(clean.clone())?;
    let broken = before
        .iter()
        .filter(|(word, times)| after.get(*word).copied().unwrap_or(0) < **times)
        .filter(|(word, _)| {
            words(&word.replace('\u{FFFD}', ""))
                .any(|rest| !known.contains_key(&rest.chars().collect::<Vec<_>>()))
        })
        .count();
    Ok(if broken == 0 {
        (clean, 0)
    } else {
        (pdf, broken)
    })
}

/// The PDF with its letters named, how many were, and how many words on its
/// pages still have one that is not.
pub fn mend(pdf: Vec<u8>, text: &str) -> Result<(Vec<u8>, usize, usize), CoreError> {
    let known: BTreeMap<Vec<char>, usize> = counted(words(text))
        .into_iter()
        .take(MAX_WORDS)
        .map(|(word, times)| (word.chars().collect(), times))
        .collect();
    let (bytes, named, unread) = letters_named(pdf, &known)?;
    let (bytes, boxed) = without_boxes(bytes, &known)?;
    Ok((bytes, named, unread + boxed))
}

fn letters_named(
    pdf: Vec<u8>,
    known: &BTreeMap<Vec<char>, usize>,
) -> Result<(Vec<u8>, usize, usize), CoreError> {
    let original = PdfDocument::open(pdf.clone(), None)?;
    let mut open: Vec<Gap> = original.unnamed_codes();
    if open.is_empty() {
        return Ok((pdf, 0, 0));
    }
    let mut names: BTreeMap<Gap, String> = BTreeMap::new();
    let mut steps = MAX_STEPS;
    let mut readings = 0;
    for right in [true, false] {
        let letters = stand_ins(right);
        for part in open.chunks(letters.len()) {
            readings += 1;
            if readings > MAX_READINGS || steps == 0 {
                break;
            }
            let mut trial = PdfDocument::open(pdf.clone(), None)?;
            let mut with = names.clone();
            with.extend(
                part.iter()
                    .zip(&letters)
                    .map(|(gap, c)| (*gap, c.to_string())),
            );
            trial.name_codes(&with)?;
            let shown = counted(read(trial.save_to_vec()?)?);
            let ours: HashSet<char> = letters.iter().copied().collect();
            let learnt = learn(&shown, known, &ours, &mut steps);
            for (gap, c) in part.iter().zip(&letters) {
                if let Some(is) = learnt.get(c).filter(|is| !is.is_empty()) {
                    names.insert(*gap, is.clone());
                }
            }
        }
        open.retain(|gap| !names.contains_key(gap));
        if open.is_empty() {
            break;
        }
    }
    // What is beside whole words and stands for nothing in them (a page break,
    // a picture's place) was read as an unreadable sign: it is a space.
    let letters = stand_ins(true);
    let mut spaces = Vec::new();
    for part in open.chunks(letters.len()) {
        readings += 1;
        if readings > MAX_READINGS {
            break;
        }
        let mut trial = PdfDocument::open(pdf.clone(), None)?;
        let mut with = names.clone();
        with.extend(
            part.iter()
                .zip(&letters)
                .map(|(gap, c)| (*gap, c.to_string())),
        );
        trial.name_codes(&with)?;
        let beside = beside_words(&read(trial.save_to_vec()?)?, &letters, known);
        spaces.extend(
            part.iter()
                .zip(&letters)
                .filter(|(_, c)| beside.contains(c))
                .map(|(gap, _)| *gap),
        );
    }
    let named = names.len();
    names.extend(spaces.iter().map(|gap| (*gap, " ".to_string())));
    open.retain(|gap| !names.contains_key(gap));
    let mut mended = original;
    mended.name_codes(&names)?;
    let bytes = mended.save_to_vec()?;
    let left = if open.is_empty() {
        0
    } else {
        // Counted with a letter in the place of each: the rest are on no page.
        let mut trial = PdfDocument::open(bytes.clone(), None)?;
        let letter = stand_ins(true)[0];
        trial.name_codes(&open.iter().map(|gap| (*gap, letter.to_string())).collect())?;
        // A word whole without it (a bullet, a picture's place) is read.
        read(trial.save_to_vec()?)?
            .iter()
            .filter(|w| w.contains(letter))
            .filter(|w| {
                words(&w.replace(letter, ""))
                    .any(|rest| !known.contains_key(&rest.chars().collect::<Vec<_>>()))
            })
            .count()
    };
    Ok((bytes, named, left))
}

pub fn call_static(json: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
    let a: Args = args(json)?;
    let pdf = blobs
        .into_iter()
        .next()
        .ok_or_else(|| CoreError::Args("create.mendText: no PDF".into()))?;
    let (bytes, named, unread) = mend(pdf, &a.text)?;
    Ok(Reply::of(&serde_json::json!({ "named": named, "unread": unread }))?.with_blob(bytes))
}
