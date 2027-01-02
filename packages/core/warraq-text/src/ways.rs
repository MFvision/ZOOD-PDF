//! Which way the lines of a page run, and what stands apart on them.
//!
//! A line that holds Arabic and Latin words looks the same in a text that runs
//! from right to left and in one that runs from left to right, and is read
//! from the one end or from the other. The letter at its right end decided it
//! until 2027-01-01: every line of an Arabic text that begins with a Latin word
//! came back from its other end ("Reader ومتصفح Chrome." as ".Chrome ومتصفح
//! Reader"), and so did every English one that ends in an Arabic word. The line
//! tells more than that: which script most of its words are in, which language
//! its small words are of, and on which side of a word its full stop stands.
//! The lines over and under it tell the rest, for those of one text run the
//! same way.
//!
//! And a row of a table is no sentence: its cells are read one after another,
//! each by itself.

use crate::bidi::Direction;
use crate::extract::{classify, Class, PositionedGlyph, Told};
use crate::guests::{self, is_arabic_digit};
use crate::normalize::mirror_bracket;
use crate::numbers;
use std::ops::Range;

/// A line as it is seen, from its left end to its right.
pub(crate) struct Seen<'a> {
    pub visual: &'a [String],
    /// Where each part of it is drawn, along the baseline.
    pub drawn: &'a [(f32, f32)],
    /// Whether the text of each part is what was typed, not what is seen: a
    /// bracket that is drawn the other way round tells which it is.
    pub typed: Vec<bool>,
    /// The text of its own that each part is of.
    pub told: Vec<Option<Told>>,
    pub y: f32,
    pub size: f32,
    pub angle: f32,
}

impl Seen<'_> {
    /// Whether a sign that faces another says what was typed. Where there is no
    /// Arabic letter that is one that is drawn the other way round, so an English
    /// line that runs from the right.
    fn has_turned_signs(&self) -> bool {
        let faces = |text: &String| text.chars().any(|c| mirror_bracket(c) != c);
        (self.visual.iter().zip(&self.typed)).any(|(text, typed)| *typed && faces(text))
    }
}

/// A letter that stands on the page with the lines and is of none of them: Edit
/// takes each text that was written with ZOOD by itself. Where it stands, and
/// which way its text runs.
pub(crate) struct Apart {
    x: f32,
    y: f32,
    direction: Direction,
}

impl Apart {
    /// Those of a level text that says which way it runs, in their order down
    /// the page.
    pub(crate) fn of(glyphs: &[PositionedGlyph]) -> Vec<Apart> {
        let apart = |glyph: &PositionedGlyph| {
            let level = glyph.angle.abs() <= 0.001;
            let told = glyph
                .told
                .filter(|told| level && told.text < Told::A_NUMBER)?;
            Some(Apart {
                x: glyph.x,
                y: glyph.y,
                direction: told.direction,
            })
        };
        let mut apart: Vec<Apart> = glyphs.iter().filter_map(apart).collect();
        apart.sort_by(|a, b| a.y.total_cmp(&b.y));
        apart
    }
}

/// A stretch of a line that is read by itself: all of it, a cell of a row, one
/// of two columns.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Stretch {
    pub range: Range<usize>,
    pub direction: Direction,
}

/// How a line is read.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Way {
    /// From left to right, without the blanks between them.
    pub stretches: Vec<Stretch>,
    /// Which way they follow one another.
    pub direction: Direction,
}

/// A gap that parts two cells or columns, not two words, is this wide at
/// least, in the size of the letters, and so many of the line's usual spaces.
const GUTTER: f32 = 1.6;
const SPACES: f32 = 2.5;
/// And so wide where the line over or under it is parted at the same place: one
/// of its edges is as near as this to that of the gap there, in the size of the
/// letters, or both are nearer.
const LINED_UP: f32 = 1.0;
const EDGE: f32 = 0.5;
const STRAIGHT: f32 = 0.15;

// What tells which way a stretch runs, and how much each thing counts. A sum
// over 0 is a text that runs from right to left. Each of these can be a third
// larger or smaller, and every line of `tests/fixtures/mixed-lines` is still
// read as it was typed.

/// An Arabic letter counts for as many others: names and terms in Latin letters
/// are at home in an Arabic text, and longer than its own words.
const ARABIC: f32 = 2.0;
/// What the letters of a stretch in one script alone come to; those of one in
/// two come to less than 1.
const ALONE: f32 = 1.5;
/// The letter at its right end, where a text from the right begins.
const LAST: f32 = 0.15;
/// Each small word of a sentence ("of", "في") beside a word of the other script.
const SMALL: f32 = 1.0;
/// Each sign that stands on the one side of its word and not on the other.
const SIGN: f32 = 1.2;
/// Each quotation mark that stands as in a text from the left, which says less:
/// German has them the other way round, some type them so in Arabic, and
/// "التالي »" has an arrow.
const TURNED: f32 = 0.3;
/// Small words, and signs, that count, at most: a third says nothing new.
const MOST: i32 = 2;
/// What the nearest stretch over or under it says, if that has a few words.
const BESIDE: f32 = 0.75;
const A_FEW: f32 = 4.0;
/// Lines that all begin at the right and end where they end, or the other way
/// round: what that comes to where there are many.
const FLUSH: f32 = 0.9;
/// The left edge says so little of a line that ends there in an address or in a
/// name with a number, and begins in Arabic at the right: «نظام التشغيل Windows
/// 11» at the foot of a letter. Seen from the left it would begin with what such
/// a line ends in.
const ENDS_THERE: f32 = 0.2;
/// And it says more where the signs of the Arabic lines that stand there are on
/// the side they have in a text from the left: the page is an English one, and a
/// line of it that ends in a Latin word is not one that begins with it.
const BEGINS_THERE: f32 = 2.0;
/// What a text comes to of which the file says how it runs.
const TOLD: f32 = 2.0;

/// Full stops and commas at the left end of its lines that make a page without an
/// Arabic letter one that runs from the right, and how many of them stand against
/// each at a right end.
const STOPS: usize = 2;
/// The number of an item has no more digits than this.
const MAX_COUNT: usize = 3;
const TO_ONE: usize = 8;

// The same of the order of a row's cells.

/// Words at the one end of it and a number at the other: words come first, but
/// for the numbers that count the rows.
const ENDS: f32 = 0.5;
/// The row over or under it.
const ROW: f32 = 0.6;

/// Lines further under a line than this are no part of its text, in the size of
/// the letters, and the next line of a text is no further than that.
const FAR: f32 = 4.0;
const NEXT: f32 = 2.2;
/// Lines under a line that are looked at, at most.
const MAX_BELOW: usize = 60;
/// Lines under a line whose edges are compared with its own.
const EDGES: usize = 12;
/// Pairs of stretches looked at on a page, at most. The largest sheet takes a
/// few hundred thousand; on a page that asks for more, each of the rest is read
/// by what it says itself.
const MAX_PAIRS: usize = 4_000_000;
/// How often what is said is passed on, at most.
const ROUNDS: usize = 8;

/// The words that hold a sentence together: they are of its own language,
/// whatever names and terms of another it has.
const SMALL_LATIN: [&str; 34] = [
    "a", "an", "and", "are", "as", "at", "by", "for", "from", "in", "is", "means", "of", "on",
    "or", "says", "than", "that", "the", "then", "this", "to", "under", "was", "were", "with",
    "de", "du", "des", "et", "la", "le", "les", "pour",
];
const SMALL_ARABIC: [&str; 24] = [
    "و", "أو", "او", "في", "فى", "من", "إلى", "الى", "على", "علي", "عن", "مع", "ثم", "هو", "هي",
    "أن", "ان", "إن", "كل", "أي", "ما", "لا", "بين", "عبر",
];
/// The longest of them, in letters.
const LONGEST: usize = 5;
/// Letters are on the row of a line that stand no higher over it than this, and
/// no lower under it, in the size of its own.
const LEVEL: f32 = 0.3;
/// Parts of a line looked at for the end of a bracket, at most.
const MAX_LOOK: usize = 200;
/// And for the letter nearest to a gap.
const NEAR: usize = 20;

/// Signs that stand about a word, the one that opens first.
const BRACKETS: [(char, char); 3] = [('(', ')'), ('[', ']'), ('{', '}')];
const MARKS: [(char, char); 1] = [('«', '»')];
/// Signs that stand right after a word, and those that stand before a text.
const CLOSING: &str = ".,:;!?،؛؟…";
const BULLETS: &str = "•▪●◦○■□☐✓✔➢❖‣·";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Blank,
    Letter(Direction),
    Digit,
    Closing,
    Bullet,
    Other,
}

fn kind_of(text: &str) -> Kind {
    let said = text.chars().map(classify);
    match said.into_iter().find(|class| *class != Class::Neutral) {
        Some(Class::Rtl) => Kind::Letter(Direction::Rtl),
        Some(Class::Ltr) => Kind::Letter(Direction::Ltr),
        Some(_) => Kind::Digit,
        None => match text.trim().chars().next() {
            None => Kind::Blank,
            Some(c) if CLOSING.contains(c) => Kind::Closing,
            Some(c) if BULLETS.contains(c) => Kind::Bullet,
            Some(_) => Kind::Other,
        },
    }
}

/// Letters of one script, side by side.
struct Word {
    range: Range<usize>,
    direction: Direction,
}

/// What is seen of one stretch: the text of each part of it, what that is, and
/// the words it makes.
struct Look<'a> {
    visual: &'a [String],
    typed: &'a [bool],
    kinds: Vec<Kind>,
    words: Vec<Word>,
}

impl<'a> Look<'a> {
    fn at(visual: &'a [String], typed: &'a [bool]) -> Self {
        let kinds: Vec<Kind> = visual.iter().map(|text| kind_of(text)).collect();
        let mut words: Vec<Word> = vec![];
        for (k, kind) in kinds.iter().enumerate() {
            let Kind::Letter(direction) = *kind else {
                continue;
            };
            match words.last_mut() {
                Some(word) if word.range.end == k && word.direction == direction => {
                    word.range.end += 1;
                }
                _ => words.push(Word {
                    range: k..k + 1,
                    direction,
                }),
            }
        }
        Look {
            visual,
            typed,
            kinds,
            words,
        }
    }

    /// The number that it is, without the sign of one that counts ("3.").
    fn number(&self) -> Option<u32> {
        let sign = |c: char| CLOSING.contains(c) || "()-".contains(c);
        let text = self.visual.concat();
        let text = text.trim_matches(sign);
        let digits = text.chars().map(|c| match c {
            '\u{0660}'..='\u{0669}' => Some(c as u32 - 0x0660),
            '\u{06F0}'..='\u{06F9}' => Some(c as u32 - 0x06F0),
            c => c.to_digit(10),
        });
        let one = |value: u32, digit: Option<u32>| value.checked_mul(10)?.checked_add(digit?);
        (!text.is_empty()).then(|| digits.into_iter().try_fold(0, one))?
    }

    /// Whether what is seen on the left of its Arabic words is an address or has
    /// a number in it: "www.example.sa", "PO 4500-012", "Windows 11". Not one that
    /// goes on in them: "www.example.sa/كتاب".
    fn begins_with_an_address(&self) -> bool {
        let arabic = |kind: &Kind| *kind == Kind::Letter(Direction::Rtl);
        let to = self.kinds.iter().position(arabic);
        let latin = |kind: &Kind| *kind == Kind::Letter(Direction::Ltr);
        let before = &self.kinds[..to.unwrap_or(0)];
        let end = before.iter().rev().find(|kind| **kind != Kind::Blank);
        let within =
            |three: &[Kind]| latin(&three[0]) && three[1] == Kind::Closing && latin(&three[2]);
        end.is_some_and(|kind| latin(kind) || *kind == Kind::Digit)
            && before.iter().any(latin)
            && (before.contains(&Kind::Digit)
                || before.windows(3).any(within)
                || self.visual[..before.len()].iter().any(|text| text == "@"))
    }

    /// Whether a sign that stands right after a word is at its left end, before a
    /// letter, and whether one is at its right end. Not the one of ".NET" or
    /// "...and so on": those begin a text that runs from the left.
    fn stops(&self) -> (bool, bool) {
        let letter = |k: usize| matches!(self.kinds.get(k), Some(Kind::Letter(_)));
        let closing = |k: usize| self.kinds.get(k) == Some(&Kind::Closing);
        let inked = |kind: &Kind| *kind != Kind::Blank;
        let first = self.kinds.iter().position(inked).unwrap_or(0);
        let last = self.kinds.iter().rposition(inked).unwrap_or(0);
        let at_left = closing(first)
            && letter(first + 1)
            && self.visual[first] != ":"
            && !self.begins_a_name(first..first + 1);
        (at_left, last > first && closing(last))
    }

    /// What of a line in Latin letters alone is seen as it was typed in a text
    /// that runs from the right: all from its first word or number to its last,
    /// with the numbers, brackets and quotations between them. At its left end
    /// stands the sign it ended with, and at its right end the bullet or the
    /// number of an item it began with.
    fn as_typed(&self) -> Range<usize> {
        let (kinds, len) = (&self.kinds, self.kinds.len());
        let Some(last) = self.words.last().map(|word| word.range.end) else {
            return 0..len;
        };
        let seen = |k: usize| self.visual[k].trim();
        let spoken = |k: usize| matches!(kinds[k], Kind::Letter(_) | Kind::Digit);
        let ended = |open: &str, k: usize| {
            let close = match open {
                // As they are typed, and as they are seen once turned round.
                "(" => ")",
                ")" => "(",
                "[" => "]",
                "]" => "[",
                "{" => "}",
                "\u{ab}" => "\u{bb}",
                "\u{201c}" => "\u{201d}",
                "\"" => "\"",
                _ => return false,
            };
            let found = (k + 1..len).take(MAX_LOOK).find(|k| seen(*k) == close);
            // One of two that are alike stands right after a word when it closes.
            found.is_some_and(|k| open != close || kinds[k - 1] != Kind::Blank)
        };
        let begins = |from: usize| (from..len).find(|k| spoken(*k) || ended(seen(*k), *k));
        let from = begins(0).unwrap_or(0);
        // A number with no word before it is not seen there, but for "(VAT) 15%".
        let number = (from..len).take_while(|k| kinds[*k] != Kind::Blank);
        let number = number.filter(|k| !matches!(kinds[*k], Kind::Letter(_)));
        let next = (from + number.count()..len).find(|k| kinds[*k] != Kind::Blank);
        let from = match next {
            Some(next) if kinds[from] == Kind::Digit && ended(seen(next), next) => next,
            _ => from,
        };
        // What stands after the last word with a blank before it: "50%", "- 5", ".1".
        let mut apart: Vec<Range<usize>> = vec![];
        let blank = |k: &usize| kinds[*k] == Kind::Blank;
        let attached = (last..len).find(blank).unwrap_or(len);
        for k in (attached..len).filter(|k| !blank(k)) {
            match apart.last_mut().filter(|one| one.end == k) {
                Some(one) => one.end += 1,
                None => apart.push(k..k + 1),
            }
        }
        // "Total: (4)" names it.
        let named = attached > last && kinds[attached - 1] == Kind::Closing;
        let sign = |one: &Range<usize>| one.clone().all(|k| !spoken(k));
        let count = |one: &Range<usize>| {
            let digits = one.clone().filter(|k| kinds[*k] == Kind::Digit).count();
            (1..=MAX_COUNT).contains(&digits)
        };
        // "[1]" is no item where its brackets are not turned round: it is of the words.
        let pair = |one: &Range<usize>| {
            matches!(
                (seen(one.start), seen(one.end - 1)),
                ("(", ")") | ("[", "]")
            )
        };
        let item = match &apart[..] {
            [.., one] if one.len() == 1 && sign(one) => Some(one),
            [dash, one] if sign(dash) && dash.len() == 1 && count(one) => Some(dash),
            [.., one] if !named && count(one) && !spoken(one.start) && !pair(one) => Some(one),
            _ => None,
        };
        let to = item.map_or(len, |item| item.start);
        let inked = |to: usize| {
            let last = (from..to).rev().find(|k| kinds[*k] != Kind::Blank);
            last.map_or(to, |k| k + 1)
        };
        let to = inked(to);
        // Words in brackets that are turned round are what the line begins with.
        let opened = match seen(to.max(1) - 1) {
            "(" => (from..to).rev().take(MAX_LOOK).find(|k| seen(*k) == ")"),
            "[" => (from..to).rev().take(MAX_LOOK).find(|k| seen(*k) == "]"),
            _ => None,
        };
        let to = opened.filter(|k| *k > from).map_or(to, inked);
        // The mark that opens a quotation the line begins with: one is closed in
        // it that was not opened.
        let closes = |k: usize| match seen(k) {
            "\u{bb}" | "\u{201d}" => true,
            "\"" => k > from && kinds[k - 1] != Kind::Blank,
            _ => false,
        };
        let mark = |k: &usize| {
            matches!(
                seen(*k),
                "\u{ab}" | "\u{bb}" | "\u{201c}" | "\u{201d}" | "\""
            )
        };
        let quoted = mark(&(to - 1)) && (from..to - 1).find(mark).is_some_and(closes);
        let to = to - usize::from(quoted);
        from.min(to)..to
    }

    /// Its letters in one script.
    fn letters(&self, direction: Direction) -> usize {
        let of = self.words.iter().filter(|word| word.direction == direction);
        of.map(|word| word.range.len()).sum()
    }

    /// Whether something stands right beside the part `k`, on its left and on
    /// its right, with no blank between.
    fn held(&self, k: &Range<usize>, but: &[Kind]) -> (bool, bool) {
        let held = |kind: Option<&Kind>| {
            kind.is_some_and(|kind| *kind != Kind::Blank && !but.contains(kind))
        };
        let before = k.start.checked_sub(1).and_then(|k| self.kinds.get(k));
        (held(before), held(self.kinds.get(k.end)))
    }

    /// Its small words: so many of Arabic, less so many of other languages.
    /// Only beside a word of the other script do they tell which language that
    /// one is a guest in.
    fn small_words(&self) -> i32 {
        let mut count = 0;
        for (n, word) in self.words.iter().enumerate() {
            let beside = [
                n.checked_sub(1).and_then(|n| self.words.get(n)),
                self.words.get(n + 1),
            ];
            let guest = |other: &&Word| other.direction != word.direction;
            // One with a sign or a number beside it is part of an address, of a
            // file's name.
            let around = [word.range.start.checked_sub(1), Some(word.range.end)];
            let free = |k: Option<usize>| match k.and_then(|k| self.kinds.get(k)) {
                None | Some(Kind::Blank) => true,
                Some(Kind::Letter(_)) => true,
                Some(_) => false,
            };
            if word.range.len() > LONGEST
                || !beside.iter().flatten().any(guest)
                || !around.into_iter().all(free)
            {
                continue;
            }
            let parts = &self.visual[word.range.clone()];
            count += match word.direction {
                Direction::Ltr => {
                    let said = parts.concat().to_lowercase();
                    -i32::from(SMALL_LATIN.contains(&said.as_str()))
                }
                Direction::Rtl => {
                    let said = parts.iter().rev().flat_map(|part| part.chars());
                    let marks = crate::normalize::is_mark_or_control;
                    let said: String = said.filter(|c| !marks(*c)).collect();
                    i32::from(SMALL_ARABIC.contains(&said.as_str()))
                }
            };
        }
        count
    }

    /// Its signs that stand as in a text that runs from right to left, less those
    /// that stand as in one that runs the other way: those that say the same of a
    /// number. A full stop does not ([`Look::closing`]).
    fn sure(&self) -> i32 {
        self.pairs(&BRACKETS) + self.pairs(&MARKS) + self.bullets() + self.percents()
    }

    /// "٥٠٪" alone in a cell has its sign on the left where the text runs from
    /// the right. Not "50%": the sign goes with such a number in any text.
    fn percents(&self) -> i32 {
        let arabic = |k: usize| {
            let text = self.visual.get(k);
            text.is_some_and(|text| text.contains(is_arabic_digit))
        };
        let sign = |k: &usize| matches!(self.visual[*k].as_str(), "٪" | "%");
        let on_the_left = |k: &usize| arabic(k + 1) && !k.checked_sub(1).is_some_and(arabic);
        let mut signs = (0..self.visual.len()).filter(sign);
        i32::from(self.words.is_empty() && signs.any(|k| on_the_left(&k)))
    }

    /// A full stop or a comma is right after its word: on the left of it in a
    /// text from the right. Not one within a text of one script, which runs its
    /// own way in any other.
    fn closing(&self) -> i32 {
        let mut signs = 0;
        // The words that begin before the sign.
        let mut before = 0;
        let mut k = 0;
        while k < self.kinds.len() {
            let from = k;
            while self.kinds.get(k) == Some(&Kind::Closing) {
                k += 1;
            }
            if k == from {
                k += 1;
                continue;
            }
            while self
                .words
                .get(before)
                .is_some_and(|word| word.range.start < from)
            {
                before += 1;
            }
            let way = |n: Option<usize>| Some(self.words.get(n?)?.direction);
            let (one, other) = (way(before.checked_sub(1)), way(Some(before)));
            let (left, right) = self.held(&(from..k), &[]);
            let within = one.is_some() && one == other
                || left != right && self.counts_for_its_word(from..k, right, one, other);
            if left != right && !within && k - from <= 3 && !(right && self.begins_a_name(from..k))
            {
                signs += if right { 1 } else { -1 };
            }
        }
        signs
    }

    /// Whether the sign at `at` stands between a word and the number that comes
    /// after it, «التاريخ: 14/05/2026». The number runs with its word in any
    /// text, and so does what stands between them.
    fn counts_for_its_word(
        &self,
        at: Range<usize>,
        from_right: bool,
        before: Option<Direction>,
        after: Option<Direction>,
    ) -> bool {
        let digit = |kind: Option<&Kind>| kind == Some(&Kind::Digit);
        let inked = |kind: &&Kind| **kind != Kind::Blank;
        if from_right {
            after == Some(Direction::Rtl)
                && before != Some(Direction::Ltr)
                && digit(self.kinds[..at.start].iter().rev().find(inked))
        } else {
            before == Some(Direction::Ltr)
                && after != Some(Direction::Rtl)
                && digit(self.kinds[at.end..].iter().find(inked))
        }
    }

    /// Whether the sign at `at` is the full stop of ".NET" or ".pdf".
    fn begins_a_name(&self, at: Range<usize>) -> bool {
        let after = self.visual[at.end..].iter().take(3);
        let after: String = after.map(String::as_str).collect();
        at.len() == 1
            && self.visual[at.start] == "."
            && (after.starts_with(|c: char| c.is_ascii_lowercase()) || after == "NET")
    }

    /// A bracket opens before a word and closes after it, and so does a quotation
    /// mark. Only one whose text is what was typed tells which way that is. Not
    /// those that run as the words about them do in any line: brackets round a
    /// word that come after another of its script (UAX #9 N0), and marks between
    /// two others.
    fn pairs(&self, of: &[(char, char)]) -> i32 {
        let at = |k: usize| {
            let c = self
                .visual
                .get(k)?
                .chars()
                .next()
                .filter(|_| self.typed[k])?;
            let pair = of.iter().find(|pair| pair.0 == c || pair.1 == c)?;
            Some((*pair, pair.0 == c))
        };
        let mut signs = 0;
        let mut k = 0;
        while k < self.visual.len() {
            let from = k;
            k += 1;
            let Some((pair, opens)) = at(from) else {
                continue;
            };
            let end = self.visual.len().min(k + MAX_LOOK);
            let (way, sign) = if opens {
                (Direction::Ltr, -1)
            } else {
                (Direction::Rtl, 1)
            };
            let Some(to) = (k..end).find(|k| at(*k) == Some((pair, !opens))) else {
                // Half of a pair: the other is on another line.
                let (left, right) = self.held(&(from..k), &[Kind::Closing]);
                if left != right {
                    signs += if right == opens { -1 } else { 1 };
                }
                continue;
            };
            // ":) … :(" seen from the other end: each belongs to what is outside.
            let ((out, within), (inside, beyond)) = (
                self.held(&(from..from + 1), &[]),
                self.held(&(to..to + 1), &[]),
            );
            if opens && (out && !within || beyond && !inside) {
                continue;
            }
            k = to + 1;
            let first = self.words.partition_point(|word| word.range.start < from);
            let last = self.words.partition_point(|word| word.range.start < to);
            let left = first.checked_sub(1).and_then(|n| self.words.get(n));
            let right = self.words.get(last);
            let (before, after) = match way {
                Direction::Ltr => (left, right),
                Direction::Rtl => (right, left),
            };
            let alike = |word: &Word| word.direction == way;
            let as_they_do = before.is_some_and(alike)
                && (of == BRACKETS || after.is_some_and(alike))
                && first < last
                && self.words[first..last].iter().all(alike);
            if !as_they_do {
                signs += 2 * sign;
            }
        }
        signs
    }

    /// A bullet is where the text begins.
    fn bullets(&self) -> i32 {
        let is = |kind: Option<&Kind>| i32::from(kind == Some(&Kind::Bullet));
        match self.kinds.len() {
            0 | 1 => 0,
            _ => is(self.kinds.last()) - is(self.kinds.first()),
        }
    }
}

/// A stretch and what it says of itself.
struct Part {
    range: Range<usize>,
    /// From where to where it is drawn.
    x: (f32, f32),
    /// Whether it has letters that are written from the right, and others.
    scripts: (bool, bool),
    /// Its value, where it is a number and no more.
    number: Option<u32>,
    /// The script of the letter at its right end.
    last: Option<Direction>,
    /// Whether it begins in Arabic there, and has an address or a name with a
    /// number at its left end.
    ends_in_a_name: bool,
    signs: i32,
    /// What all of it comes to: over 0 for a text that runs from right to left.
    own: f32,
    /// How much it has to say to those beside it, 1 at most: a name or two in
    /// Latin letters are at home in any Arabic table.
    weight: f32,
    /// Which way it runs, where the file says that of all of it.
    told: Option<Direction>,
    /// Which way a number with no letters beside it is set, where it tells that,
    /// and whether it begins with a minus.
    set: Option<Direction>,
    minus: bool,
}

impl Part {
    fn of(line: &Seen, range: Range<usize>) -> Part {
        let look = Look::at(&line.visual[range.clone()], &line.typed[range.clone()]);
        let (rtl, ltr) = (look.letters(Direction::Rtl), look.letters(Direction::Ltr));
        let last = look.words.last().map(|word| word.direction);
        let turned = look.pairs(&MARKS).min(0);
        let mut signs = look.closing() + look.sure() - turned;
        if rtl == 0 && ltr > 0 {
            signs += guests::ends_in_its_first_number(&line.visual[range.clone()]);
        }
        let number = (rtl == 0 && ltr == 0).then(|| line.visual[range.clone()].concat());
        let set = number
            .as_deref()
            .and_then(|seen| match look.sure().signum() {
                1 => Some(Direction::Rtl),
                -1 => Some(Direction::Ltr),
                // ".5" may be a half, or "5." seen in a text from the right.
                _ if look.closing() < 0 => Some(Direction::Ltr),
                _ => numbers::way_of(seen),
            });
        let (from_right, others) = (ARABIC * rtl as f32, ltr as f32);
        let letters = (from_right - others) / (from_right + others).max(1.0);
        let counted = |count: i32| count.clamp(-MOST, MOST) as f32;
        let own = if rtl == 0 || ltr == 0 {
            ALONE * letters
        } else {
            let last = if last == Some(Direction::Rtl) {
                LAST
            } else {
                -LAST
            };
            letters + last + SMALL * counted(look.small_words())
        };
        let spoken = |part: &&[Kind]| part.iter().any(|kind| matches!(kind, Kind::Letter(_)));
        let blank = |kind: &Kind| *kind == Kind::Blank;
        let words = look.kinds.split(blank).filter(spoken).count();
        let inked = range
            .clone()
            .zip(&look.kinds)
            .filter(|(_, kind)| !blank(kind));
        let mut said = inked.map(|(k, _)| line.told[k].map(|told| told.direction));
        let first = said.next().flatten();
        let told = first.filter(|_| said.all(|other| other == first));
        let own = match told {
            Some(Direction::Rtl) => TOLD,
            Some(Direction::Ltr) => -TOLD,
            None => own + SIGN * counted(signs) + TURNED * counted(turned),
        };
        Part {
            x: (line.drawn[range.start].0, line.drawn[range.end - 1].1),
            range,
            scripts: (rtl > 0, ltr > 0),
            number: look.number(),
            last,
            ends_in_a_name: last == Some(Direction::Rtl) && look.begins_with_an_address(),
            signs: signs + turned,
            own,
            weight: (words as f32 / A_FEW).min(1.0),
            told,
            set,
            minus: number.as_deref().is_some_and(numbers::begins_with_a_minus),
        }
    }

    /// Whether it stands over or under the other: on half of the narrower one
    /// at least.
    fn over(&self, other: &Part) -> bool {
        let (a, b) = (self.x, other.x);
        a.1.min(b.1) - a.0.max(b.0) >= 0.5 * (a.1 - a.0).min(b.1 - b.0)
    }

    /// Which way it is read, when what it says comes to `sum` with those beside
    /// it. One in a single script is read its own way wherever it stands, but
    /// where one of its own signs says it is not. A number alone in its line runs
    /// as the lines beside it do ([`Part::of_a_number`]).
    fn direction(&self, sum: f32) -> Direction {
        if let Some(told) = self.told {
            return told;
        }
        let rtl = match self.scripts {
            (false, false) => sum > 0.0,
            (false, true) => self.signs > 0 && sum > 0.0,
            (true, false) => self.signs >= 0 || sum >= 0.0,
            (true, true) if sum == 0.0 => self.last == Some(Direction::Rtl),
            (true, true) => sum > 0.0,
        };
        if rtl {
            Direction::Rtl
        } else {
            Direction::Ltr
        }
    }

    /// Whether it has no letters, and nothing says which way it runs.
    fn is_free(&self) -> bool {
        self.scripts == (false, false) && self.told.is_none()
    }

    /// Which way it is read where it has no letters, in a `row` that runs so: as
    /// the number says itself, or else with the row. What `begins` a row from
    /// the right is the number of an item: "1-", which is seen as "-1".
    fn of_a_number(&self, row: Direction, begins: bool) -> Option<Direction> {
        let minus = self.minus && !(begins && row == Direction::Rtl);
        let way = self.set.unwrap_or(if minus { Direction::Ltr } else { row });
        self.is_free().then_some(way)
    }

    /// Which way the text runs that stands beside it on its row and is read
    /// `apart`, the nearest of them, and whether it stands on the right of that.
    fn row_of(&self, line: &Seen, apart: &[Apart], left: &mut usize) -> Option<(Direction, bool)> {
        let far = LEVEL * line.size;
        let from = apart.partition_point(|letter| letter.y < line.y - far);
        let to = apart.partition_point(|letter| letter.y <= line.y + far);
        let level = apart.get(from..to).filter(|_| line.angle == 0.0)?;
        *left = left.checked_sub(level.len())?;
        let off = |letter: &&Apart| (self.x.0 - letter.x).max(letter.x - self.x.1);
        let nearest = level.iter().min_by(|a, b| off(a).total_cmp(&off(b)))?;
        Some((nearest.direction, self.x.0 > nearest.x))
    }
}

/// A gap with a space in it that may part two stretches: after which part of
/// the line and before which, from where to where it is, and whether it does.
struct Gap {
    parts: (usize, usize),
    x: (f32, f32),
    cuts: bool,
}

/// The first part of a line with ink and the last, and the gaps between them
/// that are much wider than a space is. Not within a text of its own, whose
/// every space is one between words, however wide a justified line has them.
fn gaps(line: &Seen) -> Option<(usize, usize, Vec<Gap>)> {
    let inked = |k: &usize| !line.visual[*k].trim().is_empty();
    let inked: Vec<usize> = (0..line.visual.len()).filter(inked).collect();
    let (&first, &last) = (inked.first()?, inked.last()?);
    let mut all: Vec<Gap> = vec![];
    let mut reached = f32::MIN;
    for (&before, &after) in inked.iter().zip(inked.iter().skip(1)) {
        reached = reached.max(line.drawn[before].1);
        if after > before + 1 {
            all.push(Gap {
                parts: (before, after),
                x: (reached, line.drawn[after].0),
                cuts: false,
            });
        }
    }
    let wide = |gap: &Gap| gap.x.1 - gap.x.0;
    let size = line.size.max(1.0);
    let least = GUTTER * size;
    let mut spaces: Vec<f32> = all.iter().map(wide).filter(|gap| *gap <= least).collect();
    spaces.sort_by(f32::total_cmp);
    let usual = spaces.get(spaces.len() / 2).copied().unwrap_or(0.0);
    all.retain(|gap| {
        let of = |k: usize| line.told[k].map(|told| told.text);
        let (before, after) = gap.parts;
        let one_text = of(before).is_some() && of(before) == of(after);
        wide(gap) > LINED_UP * size && !one_text
    });
    for gap in &mut all {
        gap.cuts = wide(gap) > least.max(SPACES * usual);
    }
    Some((first, last, all))
}

/// Whether the letters nearest to a gap are of two scripts, or there are none on
/// one of its sides.
fn parts_two_kinds(line: &Seen, gap: &Gap) -> bool {
    let letter = |k: usize| match kind_of(&line.visual[k]) {
        Kind::Letter(script) => Some(script),
        _ => None,
    };
    let before = (0..=gap.parts.0).rev().take(NEAR).find_map(letter);
    let after = (gap.parts.1..line.visual.len()).take(NEAR).find_map(letter);
    before != after
}

/// The stretches of each line: it is cut where a gap much wider than its spaces
/// runs through it. Where its spaces are wide too, as in a narrow column that is
/// set out to both its edges, or the columns stand close, the line over or under
/// it tells: the gap is one between columns when that line is parted at the same
/// place, or has one that begins and ends where this one does. Not a narrow one
/// between two words of a script, which lines that name the same thing share.
fn stretches(lines: &[Seen]) -> Vec<Vec<Range<usize>>> {
    let mut all: Vec<_> = lines.iter().map(gaps).collect();
    let down = 1..lines.len();
    let pairs = down.clone().map(|i| (i, i - 1));
    for (i, k) in pairs.chain(down.rev().map(|i| (i - 1, i))) {
        let (line, beside) = (&lines[i], &lines[k]);
        let size = line.size.max(beside.size).max(1.0);
        let far = (line.y - beside.y).abs() > FAR * size;
        if far || (line.angle - beside.angle).abs() > 0.001 {
            continue;
        }
        let theirs: Vec<((f32, f32), bool)> = (all[k].iter().flat_map(|(_, _, gaps)| gaps))
            .map(|gap| (gap.x, gap.cuts))
            .collect();
        for gap in all[i].iter_mut().flat_map(|(_, _, gaps)| gaps) {
            // Both are in order, and most lines have few.
            let at = theirs.partition_point(|(x, _)| x.1 <= gap.x.0);
            let Some((x, cuts)) = theirs.get(at) else {
                break;
            };
            let off = [gap.x.0 - x.0, gap.x.1 - x.1].map(|by| by.abs() / size);
            let shared = gap.x.1.min(x.1) - gap.x.0.max(x.0);
            let wide = gap.x.1 - gap.x.0;
            let same = off[0].max(off[1]) <= STRAIGHT
                || *cuts && off[0].min(off[1]) <= EDGE && shared >= 0.75 * wide;
            let broad = wide > GUTTER * line.size.max(1.0);
            gap.cuts |= same && (broad || parts_two_kinds(line, gap));
        }
    }
    let cut = |found: Option<(usize, usize, Vec<Gap>)>| {
        let Some((mut from, last, gaps)) = found else {
            return vec![];
        };
        let mut out = vec![];
        for gap in gaps.into_iter().filter(|gap| gap.cuts) {
            out.push(from..gap.parts.0 + 1);
            from = gap.parts.1;
        }
        out.push(from..last + 1);
        out
    };
    all.into_iter().map(cut).collect()
}

/// Adds what the edges of the lines say: a text from the right is flush at the
/// right and ragged at the left.
fn lean(lines: &[Seen], parts: &mut [Vec<Part>], left: &mut usize) {
    // How many share each one's right edge only, and how many its left.
    let none = |of: &Vec<Part>| vec![(0u32, 0u32); of.len()];
    let mut shared: Vec<Vec<(u32, u32)>> = parts.iter().map(none).collect();
    for (i, line) in lines.iter().enumerate() {
        for (j, below) in lines.iter().enumerate().skip(i + 1).take(EDGES) {
            let pairs = parts[i].len() * parts[j].len();
            if (below.angle - line.angle).abs() > 0.001 || pairs > *left {
                break;
            }
            *left -= pairs;
            let size = line.size.min(below.size).max(1.0);
            for (p, a) in parts[i].iter().enumerate() {
                for (q, b) in parts[j].iter().enumerate() {
                    let apart = [a.x.0 - b.x.0, a.x.1 - b.x.1].map(|by| by.abs() / size);
                    let (right, left) = match apart {
                        [left, right] if right < 0.5 && left > 1.0 => (1, 0),
                        [left, right] if left < 0.5 && right > 1.0 => (0, 1),
                        _ => continue,
                    };
                    for (line, nth) in [(i, p), (j, q)] {
                        shared[line][nth].0 += right;
                        shared[line][nth].1 += left;
                    }
                }
            }
        }
    }
    // What the signs of the Arabic lines at the left edge say of how those run.
    let arabic = |(part, shared): &(&Part, &(u32, u32))| part.scripts.0 && shared.1 > shared.0;
    let there = parts.iter().flatten().zip(shared.iter().flatten());
    let signs: i32 = (there.filter(arabic))
        .map(|(part, _)| part.signs.signum())
        .sum();
    for (part, shared) in parts.iter_mut().flatten().zip(shared.into_iter().flatten()) {
        let (right, left) = (shared.0 as f32, shared.1 as f32);
        let most = right + left + 1.0;
        let left = match signs.signum() {
            1 => ENDS_THERE * left,
            0 if part.ends_in_a_name => ENDS_THERE * left,
            0 => left,
            _ => BEGINS_THERE * left,
        };
        part.own += FLUSH * (right - left) / most;
    }
}

/// What says something of another, and how much of it counts there.
type Beside = Vec<Vec<(usize, f32)>>;

/// Whether a page without an Arabic letter runs from the right all the same, as
/// an Arabic template does that somebody typed English in: a full stop, which is
/// seen after its word, stands at the left end of its lines and not at the right.
/// Lines that begin one under another at the left are none of such a page.
fn stops_at_the_left(lines: &[Seen]) -> bool {
    let inked = |text: &&String| !text.trim().is_empty();
    let mut found: Vec<((f32, f32), f32)> = vec![];
    let mut against = 0;
    for line in lines {
        let (at_left, at_right) = Look::at(line.visual, &line.typed).stops();
        against += usize::from(at_right);
        let first = line.visual.iter().position(|text| inked(&text));
        let last = line.visual.iter().rposition(|text| inked(&text));
        if let (true, Some(first), Some(last)) = (at_left, first, last) {
            found.push((
                (line.drawn[first].0, line.drawn[last].1),
                line.size.max(1.0),
            ));
        }
    }
    if found.len() < STOPS || against * TO_ONE > found.len() {
        return false;
    }
    let (mut left, mut right) = (0, 0);
    for ((a, size), (b, _)) in found.iter().zip(&found[1..]) {
        left += usize::from((a.0 - b.0).abs() < 0.5 * size);
        right += usize::from((a.1 - b.1).abs() < 0.5 * size);
    }
    left <= right
}

/// How each of a page's lines is read, given in their order down the page, as
/// are the letters that are of none of them.
pub(crate) fn ways(lines: &[Seen], apart: &[Apart]) -> Vec<Way> {
    let of_arabic = |c| classify(c) == Class::Rtl || is_arabic_digit(c);
    let rtl = |text: &String| text.chars().any(of_arabic);
    let told = |told: &Option<Told>| told.is_some_and(|told| told.direction == Direction::Rtl);
    let from_right = |line: &Seen| {
        line.visual.iter().any(rtl) || line.told.iter().any(told) || line.has_turned_signs()
    };
    let beside = (apart.iter()).any(|letter| letter.direction == Direction::Rtl);
    let arabic = lines.iter().any(|line| line.visual.iter().any(rtl));
    let set_from_right = !arabic && stops_at_the_left(lines);
    if !(beside || set_from_right || lines.iter().any(from_right)) {
        // As it is seen it is read.
        let whole = |line: &Seen| Way {
            stretches: vec![Stretch {
                range: 0..line.visual.len(),
                direction: Direction::Ltr,
            }],
            direction: Direction::Ltr,
        };
        return lines.iter().map(whole).collect();
    }
    let mut parts: Vec<Vec<Part>> = (lines.iter().zip(stretches(lines)))
        .map(|(line, of)| of.into_iter().map(|range| Part::of(line, range)).collect())
        .collect();
    let mut left = MAX_PAIRS;
    lean(lines, &mut parts, &mut left);
    let (beside, rows) = tie(lines, &parts, &mut left);
    let own: Vec<f32> = parts.iter().flatten().map(|part| part.own).collect();
    let mut sums = settle(&own, &beside).into_iter();
    let found: Vec<Vec<Direction>> = (parts.iter())
        .map(|of| {
            of.iter()
                .zip(&mut sums)
                .map(|(part, sum)| match part.scripts {
                    (false, true) if set_from_right => part.told.unwrap_or(Direction::Rtl),
                    _ => part.direction(sum),
                })
                .collect()
        })
        .collect();
    let counts = counting(&parts, &rows);
    let order: Vec<f32> = (parts.iter().zip(&found).zip(counts))
        .map(|((of, found), counts)| order_of(of, found, counts))
        .collect();
    let order = settle(&order, &rows);
    let mut found = found;
    for ((line, of), (found, order)) in (lines.iter().zip(&parts)).zip(found.iter_mut().zip(&order))
    {
        if let ([part], [way]) = (&of[..], &mut found[..]) {
            let row = part.is_free().then(|| part.row_of(line, apart, &mut left));
            let (row, begins) = row.flatten().unwrap_or((*way, false));
            *way = part.of_a_number(row, begins).unwrap_or(*way);
            continue;
        }
        let row = if *order > 0.0 {
            Direction::Rtl
        } else {
            Direction::Ltr
        };
        for (k, (part, way)) in of.iter().zip(found).enumerate() {
            *way = part.of_a_number(row, k + 1 == of.len()).unwrap_or(*way);
        }
    }
    (lines.iter().zip(parts).zip(found).zip(order))
        .map(|(((line, of), found), order)| {
            let way = match found[..] {
                [alone] => alone,
                _ if order > 0.0 => Direction::Rtl,
                _ => Direction::Ltr,
            };
            // What is between two stretches is read the way the line is.
            let from_right = set_from_right && way == Direction::Rtl;
            let stretch = |(part, direction): (Part, Direction)| match part.scripts {
                (false, true) if from_right && direction == Direction::Rtl => {
                    // The blanks beside it by themselves: they are on its
                    // other side when it is read.
                    let of = part.range.clone();
                    let look = Look::at(&line.visual[of.clone()], &line.typed[of.clone()]);
                    let typed = look.as_typed();
                    let (start, end) = (of.start + typed.start, of.start + typed.end);
                    let blank = |k: &usize| line.visual[*k].trim().is_empty();
                    let before = part.range.start..start;
                    let before = before.rev().take_while(blank).last().unwrap_or(start);
                    let after = (end..part.range.end).take_while(blank).count() + end;
                    let typed = |range| Stretch {
                        range,
                        direction: Direction::Ltr,
                    };
                    vec![typed(before..start), typed(start..end), typed(end..after)]
                }
                _ => vec![Stretch {
                    range: part.range,
                    direction,
                }],
            };
            Way {
                direction: way,
                stretches: of.into_iter().zip(found).flat_map(stretch).collect(),
            }
        })
        .collect()
}

/// The rows that are counted: at their left end, and at their right. The next
/// one under each has the next number.
fn counting(parts: &[Vec<Part>], rows: &Beside) -> Vec<(bool, bool)> {
    let mut out = vec![(false, false); parts.len()];
    for (i, j) in rows
        .iter()
        .enumerate()
        .flat_map(|(i, of)| of.iter().map(move |to| (i, to.0)))
    {
        let next = |one: Option<&Part>, other: Option<&Part>| {
            let (one, other) = (one.and_then(|p| p.number), other.and_then(|p| p.number));
            one.zip(other)
                .is_some_and(|(one, other)| one.checked_add(1) == Some(other))
        };
        if j > i {
            let left = next(parts[i].first(), parts[j].first());
            let right = next(parts[i].last(), parts[j].last());
            for row in [i, j] {
                out[row] = (out[row].0 || left, out[row].1 || right);
            }
        }
    }
    out
}

/// What the cells of a row say of their order: over 0 for one from right to
/// left. `counts`: whether the numbers at its left end count the rows, and those
/// at its right end.
fn order_of(parts: &[Part], found: &[Direction], counts: (bool, bool)) -> f32 {
    let worded = |part: &Part| part.scripts != (false, false);
    let way = |direction: &Direction| match direction {
        Direction::Rtl => 1.0,
        Direction::Ltr => -1.0,
    };
    let said: Vec<f32> = (parts.iter().zip(found))
        .filter(|(part, _)| worded(part))
        .map(|(_, direction)| way(direction))
        .collect();
    let (Some(first), Some(last), Some(right)) = (parts.first(), parts.last(), said.last()) else {
        return 0.0;
    };
    let ends = match (worded(first), worded(last)) {
        _ if counts.0 != counts.1 => {
            if counts.0 {
                -ENDS
            } else {
                ENDS
            }
        }
        (true, false) => -ENDS,
        (false, true) => ENDS,
        _ => 0.0,
    };
    // Where as many say the one as the other, two languages side by side, the
    // one at the right end is taken, unless anything says otherwise.
    said.iter().sum::<f32>() / said.len() as f32 + ends + 0.05 * right
}

/// Ties the stretches to those right over and under them, and the rows of
/// cells to one another.
fn tie(lines: &[Seen], parts: &[Vec<Part>], left: &mut usize) -> (Beside, Beside) {
    // The number of each line's first stretch, and how many there are.
    let mut count = 0;
    let mut firsts = vec![];
    for of in parts.iter() {
        firsts.push(count);
        count += of.len();
    }
    let mut rows: Beside = vec![vec![]; lines.len()];
    // Each with its line and its place in it, and how far the one is under the
    // other, in the size of the letters.
    type At = (usize, usize);
    let mut ties: Vec<(At, At, f32)> = vec![];
    for (i, line) in lines.iter().enumerate() {
        let mut open = vec![true; parts[i].len()];
        let mut row = parts[i].len() > 1;
        for (j, below) in lines.iter().enumerate().skip(i + 1).take(MAX_BELOW) {
            let gap = (below.y - line.y) / line.size.max(below.size).max(1.0);
            let same_way = (below.angle - line.angle).abs() <= 0.001;
            let pairs = parts[i].len() * parts[j].len();
            if !same_way || gap > FAR || !(row || open.contains(&true)) || pairs > *left {
                break;
            }
            if gap <= 0.2 {
                continue;
            }
            *left -= pairs;
            let alike = (line.size - below.size).abs() <= 0.3 * line.size.max(1.0);
            let mut met = 0;
            for (p, part) in parts[i].iter().enumerate() {
                let under = parts[j]
                    .iter()
                    .enumerate()
                    .filter(|(_, other)| part.over(other));
                let under: Vec<usize> = under.map(|(q, _)| q).collect();
                met += usize::from(!under.is_empty());
                if alike && open[p] && !under.is_empty() {
                    ties.extend(under.iter().map(|q| ((i, p), (j, *q), gap)));
                    open[p] = false;
                }
            }
            if row && met > 1 {
                rows[i].push((j, ROW));
                rows[j].push((i, ROW));
                row = false;
            }
        }
    }
    let number = |(line, nth): At| firsts[line] + nth;
    let mut nearest = vec![f32::MAX; count];
    for (one, other, gap) in &ties {
        for k in [number(*one), number(*other)] {
            nearest[k] = nearest[k].min(*gap);
        }
    }
    let mut beside: Beside = vec![vec![]; count];
    for (one, other, gap) in ties {
        let (p, q) = (number(one), number(other));
        // Further off than the next line of a text, they say less of each other.
        let close = (nearest[p].min(nearest[q]) / gap) * (NEXT / gap).min(1.0);
        let share = BESIDE * close * close;
        beside[p].push((q, share * parts[other.0][other.1].weight));
        beside[q].push((p, share * parts[one.0][one.1].weight));
    }
    (beside, rows)
}

/// What each comes to with what those beside it say, who hear the same of it.
fn settle(own: &[f32], beside: &Beside) -> Vec<f32> {
    let heard = |sum: f32| sum.clamp(-1.0, 1.0);
    let mut sums: Vec<f32> = own.iter().copied().map(heard).collect();
    for round in 0..ROUNDS {
        let mut moved = 0f32;
        for k in 0..own.len() {
            // Down the page, then up again: what is said at the one end is to
            // reach the other.
            let k = if round % 2 == 0 { k } else { own.len() - 1 - k };
            let said = beside[k]
                .iter()
                .map(|(other, share)| share * heard(sums[*other]));
            let sum = own[k] + said.sum::<f32>();
            moved = moved.max((sum - sums[k]).abs());
            sums[k] = sum;
        }
        if moved < 0.01 {
            break;
        }
    }
    sums
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extract::{read_in, seen_of};
    use crate::Direction::{Ltr, Rtl};

    /// A line as it is set on a page: each text between these edges, at its
    /// beginning or in the middle of them.
    struct Line {
        visual: Vec<String>,
        drawn: Vec<(f32, f32)>,
        y: f32,
    }

    const SIZE: f32 = 10.0;

    fn wide(seen: &str) -> f32 {
        if seen.trim().is_empty() {
            2.5
        } else {
            5.0
        }
    }

    impl Line {
        fn of(y: f32, texts: &[(&str, Direction, (f32, f32))]) -> Line {
            let mut texts = texts.to_vec();
            texts.sort_by(|a, b| a.2 .0.total_cmp(&b.2 .0));
            let (mut visual, mut drawn) = (vec![], vec![]);
            for (text, direction, (left, right)) in texts {
                let seen = seen_of(text, direction);
                let width: f32 = seen.iter().map(|part| wide(part)).sum();
                let mut x = if direction == Rtl {
                    right - width
                } else {
                    left
                };
                if let Some((_, end)) = drawn.last().copied() {
                    visual.push(" ".to_string());
                    drawn.push((end, x));
                }
                for part in seen {
                    drawn.push((x, x + wide(&part)));
                    x += wide(&part);
                    visual.push(part);
                }
            }
            Line { visual, drawn, y }
        }
    }

    /// What is read of a page with these lines.
    fn read(lines: &[Line]) -> Vec<String> {
        read_as(lines, None, &[])
    }

    /// The same where the file says which way the text runs that they are of.
    fn read_as(lines: &[Line], told: Option<Direction>, apart: &[Apart]) -> Vec<String> {
        let told = told.map(|direction| Told { text: 1, direction });
        let seen: Vec<Seen> = (lines.iter())
            .map(|line| Seen {
                visual: &line.visual,
                drawn: &line.drawn,
                typed: vec![false; line.visual.len()],
                told: vec![told; line.visual.len()],
                y: line.y,
                size: SIZE,
                angle: 0.0,
            })
            .collect();
        (lines.iter().zip(ways(&seen, apart)))
            .map(|(line, way)| read_in(&line.visual, &way))
            .collect()
    }

    /// Lines one under another, all of them set to begin at the one side.
    fn page(texts: &[&str], direction: Direction) -> Vec<Line> {
        (texts.iter().enumerate())
            .map(|(k, text)| Line::of(50.0 + 16.0 * k as f32, &[(text, direction, (40.0, 500.0))]))
            .collect()
    }

    #[test]
    fn a_line_of_an_arabic_text_that_begins_with_a_latin_word_is_read_from_it() {
        let text = [
            "يفتح الموظف الملف في برنامج Adobe",
            "Reader ومتصفح Chrome.",
            "Microsoft Teams وSharePoint Online وPower BI",
            "ثم يحفظه في مجلد الإدارة على خادم الشركة.",
        ];
        assert_eq!(read(&page(&text, Rtl)), text);
        assert_eq!(read(&page(&text[1..2], Rtl)), text[1..2], "and alone");
    }

    #[test]
    fn an_english_line_that_ends_in_an_arabic_word_is_read_from_its_left() {
        let text = [
            "The word for a book in Arabic is كتاب",
            "and a library is called مكتبة",
            "كتاب means book, مكتبة means library",
            "Our branches are in الرياض and جدة.",
        ];
        assert_eq!(read(&page(&text, Ltr)), text);
        for one in text {
            assert_eq!(read(&page(&[one], Ltr)), [one], "alone");
        }
    }

    #[test]
    fn lines_that_are_mostly_names_run_the_way_their_edges_say() {
        let names = [
            "مهارات تقنية وشهادات مهنية",
            "AWS Certified Solutions Architect عام 2021",
            "Python وJavaScript وGo",
            "GitHub حساب",
        ];
        assert_eq!(read(&page(&names, Rtl)), names);
        let titles = [
            "Name / الاسم",
            "Nationality / الجنسية",
            "Signature التوقيع",
            "Employee number",
        ];
        assert_eq!(read(&page(&titles, Ltr)), titles);
    }

    /// Lines of an Arabic page that are set at its left edge.
    fn at_the_left(texts: &[&str]) -> Vec<Line> {
        let mut lines = page(texts, Rtl);
        for line in &mut lines {
            let off = line.drawn[0].0 - 40.0;
            for drawn in &mut line.drawn {
                *drawn = (drawn.0 - off, drawn.1 - off);
            }
        }
        lines
    }

    /// The foot of an Arabic letter has its addresses at the left edge, where a
    /// text from the left begins.
    #[test]
    fn an_arabic_line_at_the_left_edge_that_ends_in_an_address_is_read_from_its_right() {
        let foot = [
            "البريد nora@example.sa والموقع www.example.sa",
            "للتواصل info@example.com",
            "نظام التشغيل Windows 11",
            "شركة زود",
        ];
        assert_eq!(read(&at_the_left(&foot)), foot);
        // Where the full stops there stand on the left all of them run from the
        // right, and where they stand on the right none does.
        let arabic = [
            "يرجى الاتصال على الرقم قبل الظهر.",
            "info@example.sa للاستفسار والدعم",
            "Windows 11 مدعوم بالكامل",
            "www.example.sa موقع الشركة",
            "ملف PDF يفتح في كل متصفح.",
        ];
        assert_eq!(read(&at_the_left(&arabic)), arabic);
        assert_eq!(read(&page(&arabic, Ltr)), arabic);
        // An address that goes on in Arabic begins at the left.
        let links = [
            "http://www.example.sa/wiki/ دليل الموظف",
            "http://www.example.sa/wiki/الرئيسية",
            "صفحات في الموسوعة",
        ];
        assert_eq!(read(&page(&links, Ltr)), links);
    }

    /// An English letter has its Arabic lines at the left edge too, and what such
    /// a line ends in stands at its right end, where an Arabic one begins.
    #[test]
    fn an_arabic_line_of_a_page_that_is_set_from_the_left_is_read_from_its_left() {
        let foot = [
            "المرجع: HR-2026-015",
            "مدير الموارد البشرية",
            "نسخة إلى قسم IT",
            "البريد: hr@example.sa",
            "Riyadh, 14 May 2026",
        ];
        assert_eq!(read(&page(&foot, Ltr)), foot);
        // The same lines of an Arabic letter, at either of its edges.
        assert_eq!(read(&at_the_left(&foot)), foot);
        assert_eq!(read(&page(&foot, Rtl)), foot);
    }

    /// «التاريخ: 14/05/2026» has its colon on the same side in any text, and so
    /// has "Date: 14/05/2026", so that it does not say how the page is set.
    #[test]
    fn a_sign_between_a_word_and_its_number_says_nothing_of_the_page() {
        let head = [
            "التاريخ: 14/05/2026",
            "الهاتف: 0114657788",
            "الرقم الضريبي: 300012345600003",
            "البريد: hr@example.sa",
            "رقم الطلب PO-2026-0457",
            "إدارة HR",
            "Riyadh, 14 May 2026",
        ];
        assert_eq!(read(&page(&head, Ltr)), head);
        assert_eq!(read(&at_the_left(&head)), head);
        assert_eq!(read(&page(&head, Rtl)), head);
        // Nor is a form in two languages an Arabic one for the dates in it.
        let form = [
            "Date: 14/05/2026",
            "التاريخ: 14/05/2026",
            "Signature التوقيع",
            "Employee number رقم الموظف",
            "Department القسم",
        ];
        assert_eq!(read(&page(&form, Ltr)), form);
        for base in [Ltr, Rtl] {
            for line in page(&["التاريخ: 14/05/2026", "Date: 14/05/2026"], base) {
                let typed = vec![false; line.visual.len()];
                assert_eq!(Look::at(&line.visual, &typed).closing(), 0);
            }
        }
    }

    /// An Arabic template that somebody typed English in: no Arabic letter is on
    /// the page, and each full stop stands at the left end of its line.
    #[test]
    fn an_english_page_that_runs_from_the_right_is_read_as_it_was_typed() {
        let text = [
            "Dear Sir,",
            "We have received your request of 14 May 2026, and it will be answered",
            "within three days. Please keep this letter until",
            "then.",
            "- your number (see page 12)",
            "Total: (1,250.00)",
            "Date: 14/05/2026",
            "Best regards,",
        ];
        assert_eq!(read(&page(&text, Rtl)), text);
        let two = [
            "No sign that faces another is here.",
            "It ends with a full stop.",
        ];
        assert_eq!(read(&page(&two, Rtl)), two);
        // From the left, and with its edges at the right, they are as they were.
        assert_eq!(read(&page(&text, Ltr)), text);
        let at_the_right: Vec<Line> = (text.iter().enumerate())
            .map(|(k, text)| {
                let left = 500.0 - 5.0 * text.chars().count() as f32;
                Line::of(50.0 + 16.0 * k as f32, &[(text, Ltr, (left, 500.0))])
            })
            .collect();
        assert_eq!(read(&at_the_right), text);
    }

    /// An amount between two words keeps them where they are: only the signs at
    /// the ends of such a line, and the number or the bullet it begins with, are
    /// seen elsewhere.
    #[test]
    fn an_english_line_from_the_right_keeps_its_words_about_a_number() {
        let text = [
            "Keep under 50% will Jeddah letter until main letter?",
            "Contract days in three under under SAR 1,250 (see page 4) under contract about.",
            "- Under 50% will Jeddah letter until main.",
            "\u{2022} Pay 1,250 (one thousand) and keep 5% of it.",
            "1. Open the door, then 2 of the windows.",
            "2. Pay SAR 1,250",
            "3- Close it at 5:30 on 14 May 2026.",
            "The term is 12 months",
            "within 30-45 days of 01/02/2026 - 01/03/2026 at B-12/4!",
            "Ref. No. 77 / 2026, page 3",
            "Is it \u{201c}ready\u{201d} (or not)?",
            "Send Q3, Q4 and the A4 pages to info@example.com.",
            "\"Ready\" is what it says.",
            "\u{201c}Ready\u{201d} is what it says.",
            "(VAT) 15%",
            "Thanks :)",
        ];
        assert_eq!(read(&page(&text, Rtl)), text);
        assert_eq!(read(&page(&text, Ltr)), text);
    }

    #[test]
    fn a_page_from_the_left_whose_lines_begin_with_a_sign_is_read_from_the_left() {
        for text in [
            &[".NET Framework", ".NET Core", ".pdf and .docx"][..],
            &["...and so on", "...or not"],
            &[".5 mm", ".25 mm", ".75 mm"],
            &[": Ahmed", ": Riyadh", ": 12"],
            &[
                ".Where(x => x.Id > 5)",
                ".Select(x => x.Name)",
                ".ToList();",
            ],
            &[
                ".Title",
                "The first line of it.",
                ".Body",
                "And the second.",
            ],
            &[".The end"],
        ] {
            assert_eq!(read(&page(text, Ltr)), text);
        }
    }

    #[test]
    fn a_text_of_which_the_file_says_its_way_is_not_guessed_about() {
        // The two look the same.
        let (arabic, english) = ("Microsoft Teams للموظفين", "للموظفين Microsoft Teams");
        let line = page(&[arabic], Rtl);
        assert_eq!(line[0].visual, page(&[english], Ltr)[0].visual);
        assert_eq!(read_as(&line, Some(Rtl), &[]), [arabic]);
        assert_eq!(read_as(&line, Some(Ltr), &[]), [english]);
        // Nor cut where its words stand far apart, as a justified line's do.
        let apart = [
            ("Microsoft Teams", Rtl, (400.0, 500.0)),
            ("للموظفين", Rtl, (40.0, 100.0)),
        ];
        assert_eq!(read_as(&[Line::of(50.0, &apart)], Some(Rtl), &[]), [arabic]);
    }

    /// "055 555 1234" in the cell of an Arabic table is seen as "1234 555 055",
    /// unless a program sets its numbers from the left.
    #[test]
    fn a_number_alone_runs_as_its_row_does_unless_it_tells() {
        let cells = |number: &str, way: Direction| {
            let row = [
                ("الهاتف", Rtl, (300.0, 500.0)),
                (number, way, (40.0, 200.0)),
            ];
            read(&[Line::of(50.0, &row)])
        };
        for number in ["055 555 1234", "10 - 20", "1 000 000", "-5", "12."] {
            for way in [Rtl, Ltr] {
                assert_eq!(cells(number, way), [format!("الهاتف {number}")], "{way:?}");
            }
        }
        for number in ["8000 123 456", "3 × 4", "’١‘"] {
            assert_eq!(cells(number, Rtl), [format!("الهاتف {number}")]);
        }
        // And before the words of an item, which stand apart from it.
        for number in ["1-", "١-", "’١‘", "٣-١-"] {
            let item = [
                (number, Rtl, (460.0, 500.0)),
                ("القتل العمد؛", Rtl, (200.0, 440.0)),
            ];
            let read = read(&[Line::of(50.0, &item)]);
            assert_eq!(read, [format!("{number} القتل العمد؛")]);
        }
        // Words that were corrected are read by themselves in Edit, and the number
        // beside them is all that is left of its line.
        let beside = |seen: &str, (x, y): (f32, f32), direction: Direction| {
            let line = Line::of(50.0, &[(seen, Ltr, (460.0, 500.0))]);
            read_as(&[line], None, &[Apart { x, y, direction }]).concat()
        };
        for (seen, item) in [("-1", "1-"), ("‘١’", "’١‘"), ("3 × 4", "4 × 3")] {
            assert_eq!(beside(seen, (440.0, 50.5), Rtl), item);
            assert_eq!(beside(seen, (440.0, 50.5), Ltr), seen);
            assert_eq!(beside(seen, (440.0, 36.0), Rtl), seen, "not its row");
        }
        assert_eq!(
            beside("-1", (480.0, 50.0), Rtl),
            "-1",
            "at the row's other end"
        );
        // A line between two others is one of their text.
        let text = ["هذا سطر من النص", "055 1010 2020", "وهنا سطر آخر"];
        assert_eq!(read(&page(&text, Rtl)), text);
    }

    #[test]
    fn the_cells_of_a_row_are_read_one_after_another_each_by_itself() {
        let row = |y: f32, cells: [&str; 4], direction: Direction| {
            let mut places = [
                (40.0, 180.0),
                (200.0, 320.0),
                (340.0, 400.0),
                (420.0, 500.0),
            ];
            if direction == Rtl {
                places.reverse();
            }
            let arabic = |cell: &str| cell.chars().any(|c| classify(c) == Class::Rtl);
            let way = |cell: &str| if arabic(cell) { Rtl } else { direction };
            let cells: Vec<_> = (cells.iter().zip(places))
                .map(|(cell, place)| (*cell, way(cell), place))
                .collect();
            Line::of(y, &cells)
        };
        // Each page's rows, and what is read of them.
        for (direction, rows) in [
            (
                Ltr,
                [
                    ["Item", "Arabic name", "Qty", "Price"],
                    ["Office chair", "كرسي مكتب", "14", "350.00"],
                    ["Whiteboard", "سبورة بيضاء", "5", "210.00"],
                ],
            ),
            (
                Ltr,
                [
                    ["1", "Riyadh", "الرياض", "Central"],
                    ["2", "Jeddah", "جدة", "West"],
                    ["3", "Abha", "أبها", "South"],
                ],
            ),
            (
                Rtl,
                [
                    ["الصنف", "الوصف", "الكمية", "السعر"],
                    ["HP LaserJet Pro", "طابعة ليزر", "4", "1,150.00"],
                    ["Dell UltraSharp", "شاشة عرض", "12", "2,300.00"],
                ],
            ),
        ] {
            let lines: Vec<Line> = (rows.iter().enumerate())
                .map(|(k, cells)| row(50.0 + 22.0 * k as f32, *cells, direction))
                .collect();
            assert_eq!(read(&lines), rows.map(|cells| cells.join(" ")));
        }
    }

    /// The cell of an Arabic table says «16 GB», which is seen as "GB 16" there,
    /// with nothing over or under it that tells. In an English one it does not.
    #[test]
    fn a_size_alone_in_a_cell_is_read_from_its_number() {
        for size in ["16 GB", "1.4 kg", "9:30 AM", "12 March 2026"] {
            let arabic = [("الذاكرة", Rtl, (300.0, 500.0)), (size, Rtl, (40.0, 250.0))];
            assert_eq!(
                read(&[Line::of(50.0, &arabic)]),
                [format!("الذاكرة {size}")]
            );
            let english = [("Memory", Ltr, (40.0, 250.0)), (size, Ltr, (300.0, 500.0))];
            assert_eq!(
                read(&[Line::of(50.0, &english)]),
                [format!("Memory {size}")]
            );
        }
        let name = [
            ("المعيار", Rtl, (300.0, 500.0)),
            ("ISO 27001", Rtl, (40.0, 250.0)),
        ];
        assert_eq!(read(&[Line::of(50.0, &name)]), ["المعيار ISO 27001"]);
    }

    /// A contract in two languages with its columns close together, each set out
    /// to both its edges: the gap between them is hardly wider than a space is
    /// there, but it is at one place all the way down.
    #[test]
    fn columns_that_stand_close_are_read_each_by_itself() {
        // All of one length, as such lines are.
        let english = ["the first party shall sign.", "shall the first party sign."];
        let arabic = ["SAP نظام الشركة", "SAP الشركة نظام"];
        let lines = |gap: f32| -> Vec<Line> {
            let row = |k: usize| {
                let width = |text: &str| text.chars().map(|c| wide(&c.to_string())).sum::<f32>();
                let from = 40.0 + width(english[0]) + gap;
                let halves = [
                    (english[k % 2], Ltr, (40.0, from)),
                    (arabic[k % 2], Rtl, (from, from + width(arabic[0]))),
                ];
                Line::of(50.0 + 16.0 * k as f32, &halves)
            };
            (0..4).map(row).collect()
        };
        for gap in [1.2, 1.5, 2.0] {
            for (k, line) in read(&lines(gap * SIZE)).iter().enumerate() {
                assert!(line.contains(english[k % 2]), "{gap}: {line}");
                assert!(line.contains(arabic[k % 2]), "{gap}: {line}");
            }
        }
    }

    #[test]
    fn a_page_of_countless_cells_is_read_in_good_time() {
        // Two hundred rows of a thousand cells, none of them over another's.
        let begun = std::time::Instant::now();
        let lines: Vec<Line> = (0..200)
            .map(|k| {
                let shift = (k % 7) as f32 * 9.0;
                let cells: Vec<_> = (0..1000)
                    .map(|n| {
                        (
                            "ab",
                            Ltr,
                            (n as f32 * 70.0 + shift, n as f32 * 70.0 + shift),
                        )
                    })
                    .chain([("مع", Rtl, (70_100.0, 70_200.0))])
                    .collect();
                Line::of(50.0 + k as f32, &cells)
            })
            .collect();
        assert!(read(&lines).iter().all(|line| line.contains("مع")));
        assert!(begun.elapsed().as_secs() < 20, "{:?}", begun.elapsed());
    }
}
