//! Unicode Bidirectional Algorithm (UAX #9) helpers over the `unicode-bidi` crate.
//!
//! By the standard a sign that follows a number (`15%`) stands on the left of it
//! when the number stands after an Arabic word, `%15`: the number is an Arabic
//! one there (rule W2), and a sign joins only a European one (W5). ZOOD writes
//! `15%` whatever stands before it, so we take the levels `unicode-bidi` finds
//! for each character, keep the sign with its number, and reorder ourselves.
//! A text of a page whose signs stand on the left keeps them there ([`Signs`]).
use std::ops::Range;
use unicode_bidi::{bidi_class, BidiClass, BidiInfo, Level};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Ltr,
    Rtl,
}

/// One run of a line in VISUAL order (left to right on the page).
/// `range` is a byte range into the LOGICAL string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisualRun {
    pub range: Range<usize>,
    pub direction: Direction,
    pub level: u8,
}

/// A letter of a script written from right to left (not a digit or a mark).
pub fn is_rtl_char(c: char) -> bool {
    use unicode_bidi::{bidi_class, BidiClass};
    matches!(bidi_class(c), BidiClass::R | BidiClass::AL)
}

/// Base direction of a paragraph: first strong character wins, LTR when none (UAX #9 P3).
pub fn base_direction(text: &str) -> Direction {
    let info = BidiInfo::new(text, None);
    match info.paragraphs.first() {
        Some(p) if p.level.is_ltr() => Direction::Ltr,
        Some(_) => Direction::Rtl,
        None => Direction::Ltr,
    }
}

/// On which side of a number that stands after an Arabic word its sign is seen,
/// the `%` of `18%` and the `°` of `25°`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Signs {
    /// On its right, as everywhere else: how ZOOD writes.
    #[default]
    Right,
    /// On its left: how browsers and Word draw them, by the standard.
    Left,
}

/// Resolved embedding level of every character, a number's sign with it.
pub fn char_levels(line: &str) -> Vec<(usize, char, Level)> {
    char_levels_in(line, None)
}

/// `char_levels` with the paragraph's direction given rather than taken
/// from the line's first strong letter: a line of an Arabic paragraph that
/// happens to begin with an English word is still laid out right to left.
pub fn char_levels_in(line: &str, base: Option<Direction>) -> Vec<(usize, char, Level)> {
    let mut levels = standard_levels(line, base);
    keep_signs(&mut levels);
    levels
}

/// The level of every character as the standard has it.
fn standard_levels(line: &str, base: Option<Direction>) -> Vec<(usize, char, Level)> {
    let level = base.map(|d| match d {
        Direction::Ltr => Level::ltr(),
        Direction::Rtl => Level::rtl(),
    });
    let info = BidiInfo::new(line, level);
    line.char_indices()
        .map(|(i, c)| (i, c, info.levels[i]))
        .collect()
}

/// A run of European terminators right after a European number takes the
/// number's level, and is seen after it.
fn keep_signs(out: &mut [(usize, char, Level)]) {
    let mut i = 0;
    while i < out.len() {
        if bidi_class(out[i].1) == BidiClass::EN {
            let en_level = out[i].2;
            let mut j = i + 1;
            while j < out.len() && bidi_class(out[j].1) == BidiClass::ET {
                out[j].2 = en_level;
                j += 1;
            }
            i = j;
        } else {
            i += 1;
        }
    }
}

/// Resolve the visual runs of a single line of logical text.
pub fn visual_runs(line: &str) -> Vec<VisualRun> {
    visual_runs_in(line, None)
}

/// `visual_runs` in a paragraph of direction `base` (`None`: the line's own).
pub fn visual_runs_in(line: &str, base: Option<Direction>) -> Vec<VisualRun> {
    Levels::of(line, base, Signs::Right).runs(0..line.len())
}

/// The level of each character of a text, for the runs of the lines it is
/// broken into. What a line looks like can hang on a word of the one before it:
/// the number it begins with, on that of the letter the other ended in.
#[derive(Debug, Clone)]
pub struct Levels(Vec<(usize, char, Level)>);

impl Levels {
    /// Of a text whose paragraphs, each up to a line end of its own, have the
    /// direction `base` (`None`: each that of its first strong letter).
    pub fn of(text: &str, base: Option<Direction>, signs: Signs) -> Levels {
        Levels(match signs {
            Signs::Right => char_levels_in(text, base),
            Signs::Left => standard_levels(text, base),
        })
    }

    /// The same, `base` giving the direction of each paragraph by its number.
    pub fn of_lines(text: &str, base: impl Fn(usize) -> Option<Direction>, signs: Signs) -> Levels {
        let (mut all, mut from) = (vec![], 0);
        for (k, line) in text.split_inclusive('\n').enumerate() {
            let Levels(of) = Levels::of(line, base(k), signs);
            all.extend(of.into_iter().map(|(at, c, level)| (from + at, c, level)));
            from += line.len();
        }
        Levels(all)
    }

    /// The visual runs of one line, by its bytes in the text.
    pub fn runs(&self, line: Range<usize>) -> Vec<VisualRun> {
        let at = |byte: usize| self.0.partition_point(|(i, ..)| *i < byte);
        runs_of(self.0.get(at(line.start)..at(line.end)).unwrap_or(&[]))
    }
}

/// The characters of one line in the runs they are seen in.
fn runs_of(chars: &[(usize, char, Level)]) -> Vec<VisualRun> {
    if chars.is_empty() {
        return vec![];
    }
    let levels: Vec<Level> = chars.iter().map(|c| c.2).collect();
    let visual: Vec<usize> = BidiInfo::reorder_visual(&levels);
    let mut runs: Vec<VisualRun> = vec![];
    for &ci in &visual {
        let (byte, ch, level) = chars[ci];
        let end = byte + ch.len_utf8();
        let dir = if level.is_rtl() {
            Direction::Rtl
        } else {
            Direction::Ltr
        };
        match runs.last_mut() {
            Some(r)
                if r.level == level.number()
                    && r.direction == dir
                    && (if dir == Direction::Ltr {
                        r.range.end == byte
                    } else {
                        r.range.start == end
                    }) =>
            {
                if dir == Direction::Ltr {
                    r.range.end = end;
                } else {
                    r.range.start = byte;
                }
            }
            _ => runs.push(VisualRun {
                range: byte..end,
                direction: dir,
                level: level.number(),
            }),
        }
    }
    runs
}

/// Reorder a logical line into the visual character sequence (test helper and
/// reference for `extract`): mirrors brackets in RTL runs like a renderer does.
pub fn to_visual(line: &str) -> String {
    let mut out = String::new();
    for r in visual_runs(line) {
        let seg = &line[r.range.clone()];
        match r.direction {
            Direction::Rtl => {
                // reverse by base+marks units: a mark glyph sits on its base, never before it
                let mut units: Vec<Vec<char>> = vec![];
                for c in seg.chars() {
                    match units.last_mut() {
                        Some(u) if crate::normalize::is_mark_or_control(c) => u.push(c),
                        _ => units.push(vec![c]),
                    }
                }
                for u in units.iter().rev() {
                    out.extend(u.iter().map(|c| crate::normalize::mirror_bracket(*c)));
                }
            }
            Direction::Ltr => out.push_str(seg),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latin_run_with_numbers_stays_together_after_arabic_label() {
        let runs = visual_runs("رقم الفاتورة: INV-2026-0042");
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].direction, Direction::Ltr);
        assert_eq!(
            &"رقم الفاتورة: INV-2026-0042"[runs[0].range.clone()],
            "INV-2026-0042"
        );
        assert_eq!(runs[1].direction, Direction::Rtl);
    }

    #[test]
    fn numbers_after_latin_belong_to_the_latin_run_w7() {
        let line = "اشتراك سنوي في خدمة Warraq Pro | 1 | 1,200.00 | 1,200.00";
        let runs = visual_runs(line);
        let ltr: Vec<&str> = runs
            .iter()
            .filter(|r| r.direction == Direction::Ltr)
            .map(|r| &line[r.range.clone()])
            .collect();
        assert_eq!(ltr, vec!["Warraq Pro | 1 | 1,200.00 | 1,200.00"]);
    }

    #[test]
    fn base_direction_detects_ltr_paragraph_with_arabic_words() {
        assert_eq!(base_direction("The word كتاب means book"), Direction::Ltr);
        assert_eq!(base_direction("كلمة book بالإنجليزية"), Direction::Rtl);
        assert_eq!(base_direction("1234"), Direction::Ltr);
    }

    #[test]
    fn a_line_takes_its_paragraphs_direction_when_it_is_given() {
        let line = "Warraq محرر";
        let own = visual_runs(line);
        assert_eq!(
            own[0].direction,
            Direction::Ltr,
            "first strong letter: Latin"
        );
        assert_eq!(&line[own[0].range.clone()], "Warraq ");
        let rtl = visual_runs_in(line, Some(Direction::Rtl));
        // In a right-to-left paragraph the Arabic word is on the left.
        assert_eq!(line[rtl[0].range.clone()].trim(), "محرر");
        assert_eq!(&line[rtl[rtl.len() - 1].range.clone()], "Warraq");
        // A list number and its full stop: the stop on the left in Arabic.
        let number = visual_runs_in("٢.", Some(Direction::Rtl));
        assert_eq!(&"٢."[number[0].range.clone()], ".");
    }

    #[test]
    fn percent_after_a_number_stays_with_the_number_w5() {
        assert_eq!(to_visual("ضريبة (15%)"), "(15%) ةبيرض");
        assert_eq!(to_visual("نسبة (12.5%) مقارنة"), "ةنراقم (12.5%) ةبسن");
        assert_eq!(to_visual("abc"), "abc");
    }

    #[test]
    fn a_line_looks_as_it_does_in_its_whole_text() {
        // The line begins with the number, which stands after an Arabic word.
        let (before, line) = ("ارتفعت النسبة ", "18-20 درجة");
        let text = format!("{before}{line}");
        let seen = |levels: Levels, line: Range<usize>, text: &str| -> Vec<String> {
            let runs = levels.runs(line).into_iter();
            runs.map(|run| text[run.range].trim().to_string()).collect()
        };
        let whole = Levels::of(&text, None, Signs::Right);
        let of_it = seen(whole, before.len()..text.len(), &text);
        assert_eq!(of_it, ["درجة", "20", "-", "18"]);
        let alone = Levels::of(line, None, Signs::Right);
        assert_eq!(seen(alone, 0..line.len(), line), ["درجة", "18-20"]);
    }

    #[test]
    fn a_sign_stands_on_the_left_of_a_number_where_a_page_has_it_there() {
        let seen = |text: &str, signs| -> Vec<String> {
            let runs = Levels::of(text, Some(Direction::Rtl), signs).runs(0..text.len());
            let words = runs.iter().map(|run| text[run.range.clone()].trim());
            words
                .filter(|w| !w.is_empty())
                .map(str::to_string)
                .collect()
        };
        // From left to right, as a browser draws it and as ZOOD does.
        let text = "الحرارة 25°C اليوم";
        assert_eq!(
            seen(text, Signs::Left),
            ["اليوم", "C", "°", "25", "الحرارة"]
        );
        assert_eq!(seen(text, Signs::Right), ["اليوم", "25°C", "الحرارة"]);
        // No Arabic word before the number: the same in both.
        for text in ["15% خصم", "ضريبة VAT 15% فقط"] {
            assert_eq!(seen(text, Signs::Left), seen(text, Signs::Right), "{text}");
        }
    }
}
