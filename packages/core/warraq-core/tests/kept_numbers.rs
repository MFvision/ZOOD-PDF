//! A number that nobody touched is seen as it was when another word of its text
//! is corrected (L129, 2027-01-01).
//!
//! "14-05-2026" in an Arabic sentence came out as "2026-05-14", a telephone
//! number with its last figures first, and nothing was said. It was read as it
//! is seen, from the left, and a text that runs from the right has the parts of
//! such a number from the right: in Edit's box, and on the page.
use serde_json::json;
use warraq_core::Document;
use warraq_text::{is_rtl_char, mirror_bracket, Direction, Levels, Signs, TextLine};

/// What the sentences are set in.
const PLEX: &[u8] = include_bytes!("../../../../tests/fonts/IBMPlexSansArabic-Regular.ttf");
const SENTENCES: &[u8] = include_bytes!("../../../../tests/fixtures/mixed-lines/kept-numbers.pdf");

fn open() -> Document {
    Document::open(SENTENCES.to_vec(), None).unwrap()
}

/// A bracket is one whichever way it faces: how it is named hangs on the way its
/// line is read.
fn sign(c: char) -> char {
    match mirror_bracket(c) != c {
        true => '|',
        false => c,
    }
}

/// The signs of a line as they are seen, from the left.
fn seen(line: &TextLine) -> String {
    assert_eq!(line.text.chars().count(), line.spans.len());
    let middle = |(from, to): &(f32, f32)| (from + to) / 2.0;
    let mut signs: Vec<(f32, char)> = (line.spans.iter().map(middle))
        .zip(line.text.chars())
        .collect();
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    signs.into_iter().map(|(_, c)| sign(c)).collect()
}

/// What is between the letters of a line as it is seen, where a number is.
fn numbers_of(seen: &str) -> Vec<String> {
    let between = seen.split(|c: char| c.is_alphabetic());
    let numbers = between.filter(|part| part.contains(|c: char| c.is_numeric()));
    (numbers.map(|part| part.trim_matches([' ', '|', '.']).to_string())).collect()
}

/// The numbers of a page, as they are seen.
fn numbers(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap();
    let mut found: Vec<String> = (lines.iter().map(seen))
        .flat_map(|line| numbers_of(&line))
        .collect();
    found.sort();
    found
}

/// The first and the last word of a text that are letters alone, each with
/// another in its place.
fn corrected(text: &str) -> Vec<String> {
    let words: Vec<&str> = text.split(' ').collect();
    let plain = |word: &&str| word.chars().count() > 1 && word.chars().all(char::is_alphabetic);
    let first = words.iter().position(&plain);
    let last = words.iter().rposition(plain);
    let mut those: Vec<usize> = first.into_iter().chain(last).collect();
    those.dedup();
    let with = |k: usize| {
        let mut words = words.clone();
        words[k] = match words[k].starts_with(is_rtl_char) {
            true => "كلمة",
            false => "word",
        };
        words.join(" ")
    };
    those.into_iter().map(with).collect()
}

/// `text` in the place of a text of a page: the page's lines, as they are seen.
fn page_with(page: usize, para: usize, text: &str) -> Vec<String> {
    let mut doc = open();
    let args = json!({"page": page, "para": para, "text": text}).to_string();
    doc.call("text.replace", &args, vec![PLEX.to_vec()])
        .unwrap();
    doc.text_lines(page).unwrap().iter().map(seen).collect()
}

/// A number with a sign in it, and its parts from the other end; without the
/// bracket or the full stop beside it.
fn both_ends(word: &str) -> Option<[String; 2]> {
    let number = word.trim_matches(|c: char| !c.is_numeric());
    let parts: Vec<&str> = (number
        .split_inclusive(|c: char| !c.is_numeric() && !".,:/".contains(c)))
    .flat_map(|part| match part.strip_suffix(|c: char| !c.is_numeric()) {
        Some(digits) => vec![digits, &part[digits.len()..]],
        None => vec![part],
    })
    .collect();
    let other: String = parts.into_iter().rev().collect();
    let signs = number.chars().any(|c| "-–/:.".contains(c));
    let plain = |c: char| c.is_numeric() || "-–/:.,".contains(c);
    (signs && number.chars().all(plain)).then(|| [number.to_string(), other])
}

/// How often a number stands in lines by itself: not as a piece of another.
fn times(lines: &[String], number: &str) -> usize {
    let piece = |c: Option<char>| c.is_some_and(|c| c.is_numeric() || "-–/:.".contains(c));
    (lines.iter())
        .flat_map(|line| line.match_indices(number).map(move |(at, _)| (line, at)))
        .filter(|(line, at)| {
            let (before, after) = (&line[..*at], &line[at + number.len()..]);
            !piece(before.chars().next_back()) && !piece(after.chars().next())
        })
        .count()
}

/// What stands before a number is taken out, gives way to a word of the other
/// script, or has one put after it. Nobody touches the number: it is seen as it
/// was. It turned round, as it is typed in another order after an Arabic letter.
#[test]
fn a_number_stays_as_it_is_seen_whatever_comes_before_it() {
    let doc = open();
    let mut all: Vec<(usize, usize, String, [String; 2], usize)> = vec![];
    let mut count = 0;
    for page in 0..doc.page_count() {
        let before: Vec<String> = doc.text_lines(page).unwrap().iter().map(seen).collect();
        for (para, text) in doc.paragraphs(page).unwrap().iter().enumerate() {
            let words: Vec<&str> = text.text.split(' ').collect();
            for (at, word) in words.iter().enumerate() {
                let Some(ends) = both_ends(word) else {
                    continue;
                };
                // Which of the two is seen. The same from both ends says nothing.
                let found: Vec<bool> = ends.iter().map(|one| times(&before, one) > 0).collect();
                let [as_typed, turned] = ends;
                let seen = match found[..] {
                    [true, false] => [as_typed, turned],
                    [false, true] => [turned, as_typed],
                    _ => continue,
                };
                let (left, right) = words.split_at(at);
                // A word of either script: in the place of the one before every
                // other number, and after that one before the rest.
                count += 1;
                let (stays, word) = match left {
                    [stays @ .., last]
                        if count % 2 == 0 && last.chars().any(char::is_alphabetic) =>
                    {
                        (stays, ["Date", "بتاريخ"])
                    }
                    _ => (left, ["Ref", "رقم"]),
                };
                let mut tries = word.map(|word| [stays, &[word], right].concat()).to_vec();
                if !left.is_empty() {
                    tries.push(right.to_vec());
                }
                for words in tries {
                    // The words taken out may hold the same number once more.
                    let gone = left.len().saturating_sub(words.len() - right.len());
                    let gone = left[..gone]
                        .iter()
                        .filter(|one| one.contains(&seen[0]))
                        .count();
                    all.push((page, para, words.join(" "), seen.clone(), gone));
                }
            }
        }
    }
    assert_eq!(all.len(), 104);
    let before: Vec<Vec<String>> = (0..doc.page_count())
        .map(|page| doc.text_lines(page).unwrap().iter().map(seen).collect())
        .collect();
    // Each thread takes every fourth of them.
    let wrong_from = |k: usize| -> Vec<String> {
        let some = all.iter().skip(k).step_by(4);
        some.filter_map(|(page, para, text, [as_seen, turned], gone)| {
            let (was, now) = (&before[*page], page_with(*page, *para, text));
            let kept = times(&now, as_seen) + gone >= times(was, as_seen)
                && times(&now, turned) <= times(was, turned);
            (!kept).then(|| format!("page {page}, {as_seen}: {text}"))
        })
        .collect()
    };
    let wrong: Vec<String> = std::thread::scope(|scope| {
        let wrong_from = &wrong_from;
        let threads: Vec<_> = (0..4).map(|k| scope.spawn(move || wrong_from(k))).collect();
        (threads.into_iter())
            .flat_map(|thread| thread.join().unwrap())
            .collect()
    });
    assert!(
        wrong.is_empty(),
        "{} of {}: {wrong:#?}",
        wrong.len(),
        all.len()
    );
}

#[test]
fn no_number_turns_round_when_another_word_is_corrected() {
    let doc = open();
    let mut all: Vec<(usize, usize, String)> = vec![];
    for page in 0..doc.page_count() {
        for (para, text) in doc.paragraphs(page).unwrap().iter().enumerate() {
            all.extend(
                corrected(&text.text)
                    .into_iter()
                    .map(|text| (page, para, text)),
            );
        }
    }
    assert_eq!(all.len(), 94);
    let before: Vec<Vec<String>> = (0..3).map(|page| numbers(&doc, page)).collect();
    assert_eq!(before.iter().map(Vec::len).collect::<Vec<_>>(), [33, 28, 6]);
    let turned = |some: Vec<&(usize, usize, String)>| -> Vec<String> {
        let mut wrong = vec![];
        for (page, para, text) in some {
            let mut doc = open();
            let args = json!({"page": page, "para": para, "text": text});
            let font = vec![PLEX.to_vec()];
            doc.call("text.replace", &args.to_string(), font).unwrap();
            let now = numbers(&doc, *page);
            if now != before[*page] {
                let came = now.iter().filter(|number| !before[*page].contains(number));
                wrong.push(format!(
                    "page {page}, {text}: {:?}",
                    came.collect::<Vec<_>>()
                ));
            }
        }
        wrong
    };
    let wrong: Vec<String> = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..4)
            .map(|k| all.iter().skip(k).step_by(4).collect())
            .map(|some| scope.spawn(|| turned(some)))
            .collect();
        (threads
            .into_iter()
            .flat_map(|thread| thread.join().unwrap()))
        .collect()
    });
    assert!(
        wrong.is_empty(),
        "{} of {}: {wrong:#?}",
        wrong.len(),
        all.len()
    );
}

/// The box that a text is corrected in sets it by the rules of any browser
/// (UAX #9). What it shows is what the page shows.
#[test]
fn the_box_shows_a_number_as_the_page_does() {
    let doc = open();
    let (mut wrong, mut all) = (vec![], 0);
    for page in 0..doc.page_count() {
        let lines: Vec<String> = doc.text_lines(page).unwrap().iter().map(seen).collect();
        for text in doc.paragraphs(page).unwrap() {
            // The sign of "7%" is on its other side there, in every version.
            if text.lines.len() > 1 || text.text.contains('%') {
                continue;
            }
            let levels = Levels::of(&text.text, Some(text.direction), Signs::Left);
            let in_box: String = (levels.runs(0..text.text.len()).into_iter())
                .flat_map(|run| {
                    let signs = text.text[run.range].chars().map(sign);
                    match run.direction {
                        Direction::Ltr => signs.collect::<Vec<_>>(),
                        Direction::Rtl => signs.rev().collect(),
                    }
                })
                .collect();
            // Two letters may share one shape, and then either may be first.
            let letters = |line: &str| {
                let mut letters: Vec<char> = line.chars().filter(|c| c.is_alphabetic()).collect();
                letters.sort_unstable();
                letters
            };
            let mut of_it = lines
                .iter()
                .filter(|line| letters(line) == letters(&in_box));
            all += 1;
            if !of_it.any(|line| numbers_of(line) == numbers_of(&in_box)) {
                wrong.push(format!("page {page}, {}: {in_box}", text.text));
            }
        }
    }
    assert_eq!(all, 44);
    assert!(wrong.is_empty(), "{} of {all}: {wrong:#?}", wrong.len());
}
