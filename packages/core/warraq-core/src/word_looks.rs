//! What the words of a text look like, for those that are put in its place:
//! bold, red, larger, raised off the line.
//!
//! Which operator draws each letter says what it looks like
//! (`warraq_pdf::word_looks`), and the new words are compared with the old
//! ones to know which look each has (`carry`).
use warraq_pdf::blocks::Held;
use warraq_pdf::ownfont::PageFonts;
use warraq_pdf::said::Said;
use warraq_pdf::word_looks::{Seen, WordLooks};

use crate::carry::{carried, words, Has, Word};
use crate::CoreError;

/// A line of a text: its characters, and how each stands on the page, where
/// that is known. Of a blank and a mark it is not.
pub(crate) struct SeenLine {
    pub chars: Vec<char>,
    pub seen: Vec<Option<Seen>>,
}

/// The looks of a text, and which of them its words have.
pub(crate) struct TextLooks {
    pub looks: WordLooks,
    words: Vec<Word>,
}

impl TextLooks {
    /// None when nothing tells what the text is set in.
    pub fn read(fonts: &mut PageFonts<'_>, held: &Held, lines: &[SeenLine]) -> Option<TextLooks> {
        let letters: Vec<Option<Seen>> = lines.iter().flat_map(|l| l.seen.clone()).collect();
        let (looks, of) = fonts.looks(held, &letters)?;
        let mut of = of.into_iter();
        let mut out = vec![];
        for line in lines {
            let has: Vec<Has> = (of.by_ref().take(line.seen.len()))
                .map(|look| look.map_or(0, |look| 1 << look))
                .collect();
            for word in words(&line.chars) {
                let mut letters: Vec<(char, Has)> = (word.clone())
                    .map(|k| (line.chars[k], has.get(k).copied().unwrap_or(0)))
                    .collect();
                with_its_neighbour(&mut letters);
                out.push(Word {
                    letters,
                    after: None,
                });
            }
        }
        Some(TextLooks { looks, words: out })
    }

    /// `text` in the place of this one, in the document's own fonts
    /// (`WordLooks::in_own`).
    pub fn in_own(&self, text: &str) -> Option<Said<'static>> {
        let of = self.of(text);
        self.looks.in_own(text, |at| of[at])
    }

    /// The same in a font that is given (`WordLooks::in_given`).
    pub fn in_given<'f>(&self, text: &str, font: &'f [u8]) -> Result<Said<'f>, CoreError> {
        let of = self.of(text);
        Ok(self.looks.in_given(text, |at| of[at], font)?)
    }

    /// Which look each byte of `text` has, put in the place of this one.
    fn of(&self, text: &str) -> Vec<usize> {
        // What has none of its own looks like most of the text.
        let look = |has: Has| {
            if has == 0 {
                0
            } else {
                has.trailing_zeros() as usize
            }
        };
        let (at, chars): (Vec<usize>, Vec<char>) = text.char_indices().unzip();
        let new = words(&chars);
        let said: Vec<&[char]> = new.iter().map(|word| &chars[word.clone()]).collect();
        let place = |k: usize| at.get(k).copied().unwrap_or(text.len());
        let mut out = vec![0; text.len()];
        let mut from = new.iter().skip(1).map(|next| next.start);
        for (word, (letters, after)) in new.iter().zip(carried(&self.words, &said)) {
            for (k, has) in word.clone().zip(letters) {
                out[place(k)..place(k + 1)].fill(look(has));
            }
            let next = from.next().unwrap_or(chars.len());
            out[place(word.end)..place(next)].fill(look(after));
        }
        out
    }
}

/// A letter nothing is known of has the look of the one before it, or of the
/// first that is known: a mark is part of the letter it stands on.
fn with_its_neighbour(letters: &mut [(char, Has)]) {
    let known = letters.iter().map(|(_, has)| *has).find(|has| *has != 0);
    let mut last = known.unwrap_or(0);
    for (_, has) in letters {
        if *has == 0 {
            *has = last;
        }
        last = *has;
    }
}
