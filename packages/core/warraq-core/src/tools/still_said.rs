//! What goes on saying redacted words where no mark can lie: the bookmarks and
//! the document's own properties. They are no part of a page, so a redaction
//! leaves them, and it did so in silence: a heading was blacked out and the
//! list of bookmarks still had it (2027-01-01, after L126). They are counted
//! here for the host to say; `redact.scrub` takes them out.
use std::collections::{HashMap, HashSet};

use warraq_pdf::PdfDocument;
use warraq_text::{normalize_for_search, SearchNormalization, TextLine};

use super::redact::{char_rects, rotate, Rect};
use crate::Document;

/// Comparisons made at most, so that a made-up file of thousands of marks and
/// of bookmarks that all begin alike ends; what was found by then is said.
const MAX_LOOKS: usize = 20_000_000;
/// Letters in the shortest words looked for: a page's "5" is in many titles.
const MIN_LETTERS: usize = 2;
/// Properties that programs write and no person: which program, and when.
const BY_PROGRAMS: [&str; 5] = ["Producer", "Creator", "CreationDate", "ModDate", "Trapped"];

/// How many of each still say something that was under a mark.
#[derive(Debug, Default, PartialEq)]
pub(super) struct StillSaid {
    pub bookmarks: usize,
    pub properties: usize,
}

type Words = Vec<String>;

/// The words of `text` as search compares them.
fn words(text: &str) -> Words {
    let (text, _) = normalize_for_search(text, &SearchNormalization::default());
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

fn long_enough(words: &Words) -> bool {
    words.iter().map(|w| w.chars().count()).sum::<usize>() >= MIN_LETTERS
}

/// What of `line` is under `boxes`: each stretch as it is covered, and with the
/// rest of a word covered in part («محمد» in «ومحمد» is either in a title).
fn covered(line: &TextLine, boxes: &[Rect], looks: &mut usize) -> Vec<String> {
    let chars: Vec<char> = line.text.chars().collect();
    let places = char_rects(line);
    let mut out = vec![];
    for b in boxes {
        *looks += places.len();
        if *looks > MAX_LOOKS {
            break;
        }
        let under = |i: usize| {
            let r = &places[i];
            let (x, y) = (r.x + r.width / 2.0, r.y + r.height / 2.0);
            (b.x..=b.x + b.width).contains(&x) && (b.y..=b.y + b.height).contains(&y)
        };
        let mut i = 0;
        while i < chars.len().min(places.len()) {
            if !under(i) {
                i += 1;
                continue;
            }
            let start = i;
            while i < chars.len().min(places.len()) && under(i) {
                i += 1;
            }
            let (mut first, mut end) = (start, i);
            while first > 0 && !chars[first].is_whitespace() && !chars[first - 1].is_whitespace() {
                first -= 1;
            }
            while end < chars.len()
                && !chars[end - 1].is_whitespace()
                && !chars[end].is_whitespace()
            {
                end += 1;
            }
            out.push(chars[start..i].iter().collect());
            if (first, end) != (start, i) {
                out.push(chars[first..end].iter().collect());
            }
        }
    }
    out
}

/// Which of `texts` have one of `phrases` in them, word for word; and the other
/// way round, the phrases' own numbers with `turned`.
fn holding(texts: &[Words], phrases: &[Words], turned: bool, looks: &mut usize) -> HashSet<usize> {
    let mut by_first: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, phrase) in phrases.iter().enumerate() {
        if let Some(first) = phrase.first().filter(|_| long_enough(phrase)) {
            by_first.entry(first).or_default().push(i);
        }
    }
    let mut found = HashSet::new();
    for (t, text) in texts.iter().enumerate() {
        for at in 0..text.len() {
            for &p in by_first.get(text[at].as_str()).into_iter().flatten() {
                *looks += 1;
                if *looks > MAX_LOOKS {
                    return found;
                }
                if text[at..].starts_with(&phrases[p]) {
                    found.insert(if turned { p } else { t });
                }
            }
        }
    }
    found
}

/// Which of `titles` say any of `said`: a word of theirs was redacted, or all
/// of them were, among others.
fn saying(titles: &[&str], said: &[Words], looks: &mut usize) -> usize {
    let titles: Vec<Words> = titles.iter().map(|t| words(t)).collect();
    let mut found = holding(&titles, said, false, looks);
    found.extend(holding(said, &titles, true, looks));
    found.len()
}

/// What in the file, open as `pdf`, still says what `boxes` (a page and a box
/// on it as stored, as a mark has it) cover. A page that cannot be read says
/// nothing here: the redaction itself is what fails for it.
pub(super) fn still_said(
    pdf: &PdfDocument,
    password: Option<&str>,
    boxes: &[(usize, [f32; 4])],
) -> StillSaid {
    let bookmarks = pdf.bookmarks();
    let properties = pdf.properties();
    let properties: Vec<&str> = properties
        .iter()
        .filter(|(key, _)| !BY_PROGRAMS.contains(&key.as_str()))
        .map(|(_, value)| value.as_str())
        .collect();
    if bookmarks.is_empty() && properties.is_empty() {
        return StillSaid::default();
    }
    let Ok(doc) = Document::open(pdf.shared_bytes().to_vec(), password) else {
        return StillSaid::default();
    };
    let mut on_pages: HashMap<usize, Vec<Rect>> = HashMap::new();
    for (page, [x, y, width, height]) in boxes {
        let Ok(shown) = doc.page_size(*page) else {
            continue;
        };
        let rotation = pdf.page_rotation(*page).unwrap_or(0);
        let stored = Rect {
            x: *x,
            y: *y,
            width: *width,
            height: *height,
        };
        (on_pages.entry(*page).or_default()).push(rotate(stored, rotation, shown));
    }
    let mut looks = 0;
    let mut said: HashSet<Words> = HashSet::new();
    for (page, boxes) in &on_pages {
        for line in doc.all_lines(*page).unwrap_or_default() {
            said.extend(covered(&line, boxes, &mut looks).iter().map(|s| words(s)));
        }
    }
    let said: Vec<Words> = said.into_iter().collect();
    let titles: Vec<&str> = bookmarks.iter().map(|b| b.title.as_str()).collect();
    StillSaid {
        bookmarks: saying(&titles, &said, &mut looks),
        properties: saying(&properties, &said, &mut looks),
    }
}

#[cfg(test)]
#[path = "still_said_tests.rs"]
mod tests;
