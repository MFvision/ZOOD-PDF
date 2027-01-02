//! New words for a page, and how each of them is drawn.
//!
//! A text of which one word is corrected is written again, all of it, and its
//! words need not look alike: a label is bold, a figure red, a 2 stands above
//! its line. Each stretch of it that looks alike is measured and drawn in its
//! own font, size and colour, and the lines are broken by how wide all of
//! them are together. Where its lines begin, and the words in them that have a
//! place of their own, it can be told too (`Ruled`): an item of a list stands
//! away from its number.
use std::collections::HashMap;
use std::ops::Range;

use lopdf::{Object, StringFormat};
use warraq_text::{
    is_rtl_char, mirror_bracket, set_lines, single_spaced, Alignment, Direction, LayoutBox,
    LayoutStyle, Levels, Ruled, SetLine, ShapedGlyph, Shaper, Signs,
};

use crate::ownfont::{needs_no_shaping, OwnFont};
use crate::show::as_seen;
use crate::{Error, Result};

/// How thick the outline of letters drawn heavier than their font is, as a
/// share of their size.
pub(crate) const HEAVIER: f32 = 0.035;
/// How far letters lean that are drawn leaning in a font that is upright: by
/// how much of their height, twelve degrees.
pub(crate) const LEANING: f32 = 0.2126;
/// Wider than any line, for a size of 1.
const ANY_WIDTH: f32 = 1.0e6;

/// A font letters are drawn in.
pub enum Face<'a> {
    /// One of the page's, by that font's own codes.
    Own(Box<OwnFont>),
    /// A font file: shaped, and embedded as a subset.
    Given {
        font: &'a [u8],
        shaper: Box<Shaper<'a>>,
    },
}

impl<'a> Face<'a> {
    pub fn given(font: &'a [u8]) -> Result<Face<'a>> {
        let shaper = Shaper::new(font).map_err(|e| Error::Font(e.to_string()))?;
        Ok(Face::Given {
            font,
            shaper: Box::new(shaper),
        })
    }
}

/// The outline letters are drawn with.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Outline {
    None,
    /// In their own colour, to look heavier than their font is.
    Heavier,
    /// The one of the letters they look like: how thick it is as a share of
    /// their size, and whether they are filled too.
    Same {
        thick: f32,
        filled: bool,
    },
    /// Neither filled nor outlined: words that are there and not seen.
    Unseen,
}

/// How some of the letters of a text are drawn.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Look {
    /// The run of the page whose colour they have (`PdfDocument::text_runs`).
    /// Without it they are painted as most of the words they replace, or in
    /// the colour that is given.
    pub like: Option<usize>,
    /// The font they are drawn in, among those of the text.
    pub face: usize,
    /// Their size, and how far they stand above the line, in the size of the
    /// text.
    pub times: f32,
    pub raised: f32,
    pub outline: Outline,
    /// How far they lean, by how much of their height.
    pub lean: f32,
}

impl Look {
    /// Letters as the font has them, in the size of the text.
    pub fn plain(face: usize) -> Look {
        Look {
            like: None,
            face,
            times: 1.0,
            raised: 0.0,
            outline: Outline::None,
            lean: 0.0,
        }
    }
}

/// A text and how each part of it is drawn: one blank between two words, and
/// a line end where it has one of its own.
pub struct Said<'a> {
    text: String,
    /// Which of its looks each byte of it has.
    of: Vec<usize>,
    looks: Vec<Look>,
    faces: Vec<Face<'a>>,
    /// Which way each letter of it runs, and all of its lines.
    levels: Levels,
    way: Option<Direction>,
    signs: Signs,
    /// How each of its own lines is set, for letters of the size `ruled_for`.
    /// None: from the edge, as wide as its words are.
    ruled: Vec<Ruled>,
    ruled_for: f32,
}

/// Which way the words of a text run whose lines start at the edge that such a
/// text starts at: that way, whatever script they begin with. Not when none of
/// their letters is of it and some are of the other: a sentence that takes the
/// place of one in another language runs its own way.
pub fn way_of(text: &str, set: Direction) -> Direction {
    let of = |rtl: bool| {
        text.chars()
            .any(|c| c.is_alphabetic() && is_rtl_char(c) == rtl)
    };
    match (of(true), of(false)) {
        (true, false) => Direction::Rtl,
        (false, true) => Direction::Ltr,
        _ => set,
    }
}

/// Letters of one look that stand side by side in a line, as they are seen:
/// from left to right.
pub(crate) struct Part {
    pub look: usize,
    pub letters: Letters,
    /// How far the pen moves over them, in the size of the text.
    pub width: f32,
    /// How many blanks are among them: a justified line is widened there.
    pub blanks: usize,
}

pub(crate) enum Letters {
    Shaped(Vec<ShapedGlyph>),
    /// Drawn by the codes of a font of the page.
    Coded(String),
}

impl<'a> Said<'a> {
    /// A text in one look.
    pub fn plain(text: &str, face: Face<'a>, outline: Outline) -> Said<'a> {
        let look = Look {
            outline,
            ..Look::plain(0)
        };
        Said::new(text, |_| 0, vec![look], vec![face])
    }

    /// A text whose character at each place, in bytes, has the look of the
    /// number `look_at` gives.
    pub fn new(
        text: &str,
        look_at: impl Fn(usize) -> usize,
        looks: Vec<Look>,
        faces: Vec<Face<'a>>,
    ) -> Said<'a> {
        let mut said = Said {
            text: String::with_capacity(text.len()),
            of: Vec::with_capacity(text.len()),
            looks,
            faces,
            levels: Levels::of("", None, Signs::Right),
            way: None,
            signs: Signs::Right,
            ruled: vec![],
            ruled_for: 1.0,
        };
        for (at, c) in single_spaced(text) {
            said.text.push(c);
            said.of.resize(said.text.len(), look_at(at));
        }
        said.levels = Levels::of(&said.text, None, Signs::Right);
        said
    }

    /// The same words, all of their lines running this way, as the box does that
    /// they are typed in, whichever script one of them begins with. The signs of
    /// their numbers stand where `signs` says.
    pub fn running(mut self, way: Direction, signs: Signs) -> Said<'a> {
        (self.way, self.signs) = (Some(way), signs);
        self.read_levels();
        self
    }

    /// Once for all of it: asked again for each part that is measured, a text of
    /// fourteen thousand words took ten times as long. A line of which nothing is
    /// known runs as its first letter does.
    fn read_levels(&mut self) {
        let base = |line: usize| {
            let known = self.ruled.get(line).and_then(|line| line.base);
            self.way.or(known)
        };
        self.levels = Levels::of_lines(&self.text, base, self.signs);
    }

    /// Which way all of its lines run, where that is settled.
    pub(crate) fn way(&self) -> Option<Direction> {
        self.way
    }

    /// The same words in letters of `size`, each of its own lines set as
    /// `ruled` says, in their order. Its places stay where they are when the
    /// letters are made smaller (`resized`).
    pub fn ruled(mut self, ruled: Vec<Ruled>, size: f32) -> Said<'a> {
        self.ruled = ruled;
        self.read_levels();
        self.resized(size)
    }

    /// The same words in letters of `size`, each line where it was.
    pub fn resized(mut self, size: f32) -> Said<'a> {
        if size.is_finite() && size > 0.0 {
            self.ruled_for = size;
        }
        self
    }

    /// What it says, with one blank between two words.
    pub fn text(&self) -> &str {
        &self.text
    }

    pub(crate) fn looks(&self) -> &[Look] {
        &self.looks
    }

    pub(crate) fn faces(&self) -> &[Face<'a>] {
        &self.faces
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// The parts of a range of it that look alike, in the order it is read.
    fn alike(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let mut out: Vec<Range<usize>> = vec![];
        for at in range {
            match out.last_mut().filter(|r| self.of[r.start] == self.of[at]) {
                Some(part) => part.end += 1,
                None => out.push(at..at + 1),
            }
        }
        out
    }

    /// A part of it on one line, as it is seen there.
    pub(crate) fn parts(&self, range: Range<usize>) -> Vec<Part> {
        let mut out: Vec<Part> = vec![];
        for run in self.levels.runs(range.clone()) {
            let rtl = run.direction == Direction::Rtl;
            let run = run.range;
            let mut alike = self.alike(run.clone());
            if rtl {
                alike.reverse();
            }
            // Letters that join are shaped with those beside them, whatever
            // these look like; others are not made one sign with them.
            let apart = self.text[run.clone()].chars().all(needs_no_shaping);
            let direction = if rtl { Direction::Rtl } else { Direction::Ltr };
            let mut whole: HashMap<usize, Vec<ShapedGlyph>> = HashMap::new();
            for part in alike {
                let look = self.of[part.start];
                let Look { face, times, .. } = self.looks[look];
                let (letters, width, blanks) = match &self.faces[face] {
                    Face::Own(own) => {
                        let said = &self.text[part.clone()];
                        let seen: String = if rtl {
                            said.chars().rev().map(mirror_bracket).collect()
                        } else {
                            said.to_string()
                        };
                        let blanks = seen.chars().filter(|c| *c == ' ').count();
                        let width = own.width(&seen);
                        (Letters::Coded(seen), width, blanks)
                    }
                    Face::Given { shaper, .. } => {
                        // Each glyph with where in the line its text starts.
                        let shaped = |part: Range<usize>| -> Vec<ShapedGlyph> {
                            let from = part.start - range.start;
                            let glyphs = shaper.shape_run(&self.text[part], direction);
                            let placed = as_seen(shaper, glyphs).into_iter().map(|g| ShapedGlyph {
                                offset: g.offset + from,
                                ..g
                            });
                            placed.collect()
                        };
                        let glyphs = if apart || part == run {
                            shaped(part)
                        } else {
                            let whole = whole.entry(face).or_insert_with(|| shaped(run.clone()));
                            those_of(whole, part.start - range.start..part.end - range.start, rtl)
                                .to_vec()
                        };
                        let width = glyphs.iter().map(|g| g.x_advance).sum::<f32>() / 1000.0;
                        let blanks = glyphs.iter().filter(|g| g.text == " ").count();
                        (Letters::Shaped(glyphs), width, blanks)
                    }
                };
                let width = width * times;
                match (out.last_mut().filter(|last| last.look == look), letters) {
                    (Some(last), Letters::Shaped(more)) => {
                        if let Letters::Shaped(glyphs) = &mut last.letters {
                            glyphs.extend(more);
                        }
                        last.width += width;
                        last.blanks += blanks;
                    }
                    (Some(last), Letters::Coded(more)) => {
                        if let Letters::Coded(said) = &mut last.letters {
                            said.push_str(&more);
                        }
                        last.width += width;
                        last.blanks += blanks;
                    }
                    (None, letters) => out.push(Part {
                        look,
                        letters,
                        width,
                        blanks,
                    }),
                }
            }
        }
        out
    }

    /// How wide a part of it is on one line, for a size of 1.
    fn across(&self, range: Range<usize>) -> f32 {
        self.parts(range).iter().map(|part| part.width).sum()
    }

    /// How wide the words of each of the lines it has of its own are, one
    /// after the other, for a size of 1.
    pub fn widths(&self) -> Vec<f32> {
        let mut from = 0;
        let lines = self.text.split('\n').map(|line| {
            let range = from..from + line.len();
            from = range.end + 1;
            self.across(range)
        });
        lines.collect()
    }

    /// How many of its letters there are, and how many of those the fonts they
    /// are drawn in have: an empty box is seen in the place of another.
    pub fn letters(&self) -> (usize, usize) {
        let has = |at: usize, c: char| match &self.faces[self.looks[self.of[at]].face] {
            Face::Given { shaper, .. } => shaper.covers(c.encode_utf8(&mut [0; 4])),
            Face::Own(_) => true,
        };
        let letters = || self.text.char_indices().filter(|(_, c)| c.is_alphabetic());
        (
            letters().count(),
            letters().filter(|(at, c)| has(*at, *c)).count(),
        )
    }

    /// How wide it is on one line, for a size of 1: the widest of its lines
    /// when it has breaks of its own.
    pub fn width(&self) -> f32 {
        if self.ruled.is_empty() {
            return self.widths().into_iter().fold(0.0, f32::max);
        }
        let lines = self.unplaced(ANY_WIDTH, self.ruled_for).into_iter();
        lines.map(|line| line.x + line.width).fold(0.0, f32::max) / 1000.0
    }

    /// How tall a letter of it is for a size of 1, when all of it is drawn in
    /// the font that was given.
    pub fn tall(&self, c: char) -> Option<f32> {
        let mut shapers = self.looks.iter().map(|look| match &self.faces[look.face] {
            Face::Given { shaper, .. } => Some(shaper),
            Face::Own(_) => None,
        });
        let shaper = shapers.next()??;
        (shapers.all(|other| other.is_some()))
            .then(|| shaper.tall(c))?
            .map(|tall| tall / 1000.0)
    }

    /// How many lines it takes in letters of `size`, wrapped at `width`, its
    /// blank ones among them.
    pub fn lines(&self, width: f32, size: f32) -> usize {
        let lines = self.unplaced(width / size, size);
        lines.last().map_or(0, |line| line.row + 1)
    }

    /// Its lines in letters of `size`, wrapped at `width` for a size of 1,
    /// from an edge at 0, in thousandths: no box is taken to be narrower than
    /// 1.
    fn unplaced(&self, width: f32, size: f32) -> Vec<SetLine> {
        let area = LayoutBox {
            left: 0.0,
            right: width * 1000.0,
            first_baseline: 0.0,
        };
        let style = LayoutStyle {
            font_size: 1000.0,
            leading: 0.0,
            direction: Direction::Ltr,
            alignment: Alignment::Start,
        };
        self.set_ruled(&area, &style, 1000.0 / size)
    }

    /// Its lines, set in a box.
    pub(crate) fn set(&self, area: &LayoutBox, style: &LayoutStyle) -> Vec<SetLine> {
        self.set_ruled(area, style, style.font_size / self.ruled_for)
    }

    /// The same, a place of `ruled` being `times` as far in there.
    fn set_ruled(&self, area: &LayoutBox, style: &LayoutStyle, times: f32) -> Vec<SetLine> {
        let ruled: Vec<Ruled> = self.ruled.iter().map(|line| line.scaled(times)).collect();
        set_lines(&self.text, area, style, &ruled, |range| {
            self.across(range) * style.font_size
        })
    }
}

/// Those of a run's glyphs whose text starts in `part`. They stand in the
/// order of their text, or the other way round.
fn those_of(glyphs: &[ShapedGlyph], part: Range<usize>, rtl: bool) -> &[ShapedGlyph] {
    let (from, to) = if rtl {
        (
            glyphs.partition_point(|g| g.offset >= part.end),
            glyphs.partition_point(|g| g.offset >= part.start),
        )
    } else {
        (
            glyphs.partition_point(|g| g.offset < part.start),
            glyphs.partition_point(|g| g.offset < part.end),
        )
    };
    glyphs.get(from..to).unwrap_or(&[])
}

/// The operand of `TJ` that shows `said`, as it is seen, in a font of the
/// page. Each blank is widened by `stretch`, in the size of the letters, or
/// made narrower where that is less than nothing.
pub(crate) fn coded(font: &OwnFont, said: &str, stretch: f32) -> Vec<Object> {
    let mut items: Vec<Object> = vec![];
    let mut pending: Vec<u8> = vec![];
    let hex = |bytes: Vec<u8>| Object::String(bytes, StringFormat::Hexadecimal);
    for c in said.chars() {
        // A space is its code when the font has one, and a move of the pen
        // when it has not, or when the line is widened.
        let mut gap = if c == ' ' { stretch } else { 0.0 };
        match font.code(c) {
            Some(code) => pending.extend(code),
            None => gap += OwnFont::gap(c),
        }
        // A row a little too full has it taken off its blanks. They were left
        // as they were, and the next word of another look stood on the last
        // of them (row L166).
        if gap != 0.0 {
            items.push(hex(std::mem::take(&mut pending)));
            items.push(Object::Real(-gap * 1000.0));
        }
    }
    if !pending.is_empty() || items.is_empty() {
        items.push(hex(pending));
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

    /// `text` in Amiri, its words in turn of the looks given.
    fn said(text: &str, looks: Vec<Look>) -> Said<'static> {
        let words: Vec<usize> = (text.char_indices())
            .scan(0, |word, (_, c)| {
                *word += usize::from(c == ' ');
                Some(*word)
            })
            .collect();
        let at: HashMap<usize, usize> = (text.char_indices().zip(words))
            .map(|((at, _), word)| (at, word % looks.len()))
            .collect();
        let face = Face::given(AMIRI).unwrap();
        Said::new(text, |byte| at[&byte], looks, vec![face])
    }

    fn larger(times: f32) -> Look {
        Look {
            times,
            ..Look::plain(0)
        }
    }

    #[test]
    fn a_text_is_as_wide_as_its_words_are_in_their_sizes() {
        let plain = said("two words", vec![Look::plain(0)]).width();
        let twice = said("two words", vec![larger(2.0)]).width();
        assert!((twice - 2.0 * plain).abs() < 1.0e-4);
        let one = said("two words", vec![Look::plain(0), larger(2.0)]).width();
        assert!(one > plain && one < twice, "{plain} {one} {twice}");
        let lines = said("two words\nand more", vec![Look::plain(0)]);
        assert_eq!(lines.widths().len(), 2);
        assert_eq!(
            lines.width(),
            lines.widths().into_iter().fold(0.0, f32::max)
        );
    }

    #[test]
    fn lines_break_by_the_widths_of_what_stands_in_them() {
        let narrow = said("aa aa aa aa", vec![Look::plain(0)]);
        let width = narrow.width() * 1.01;
        assert_eq!(narrow.lines(width, 1.0), 1);
        let mixed = said("aa aa aa aa", vec![Look::plain(0), larger(2.0)]);
        assert_eq!(mixed.lines(width, 1.0), 2);
        assert_eq!(said("a\n\nb", vec![Look::plain(0)]).lines(10.0, 1.0), 3);
        assert_eq!(said(" \n ", vec![Look::plain(0)]).lines(10.0, 1.0), 0);
    }

    /// The direction of a line was worked out again from all of it for each
    /// part that was measured: fifteen times as long as without, and here more.
    #[test]
    fn a_long_line_that_is_ruled_is_set_as_fast_as_another() {
        let words = vec!["a"; 8_000].join(" ");
        let took = |said: Said<'_>| {
            let started = std::time::Instant::now();
            assert!(said.lines(40.0, 1.0) > 100);
            started.elapsed()
        };
        let plain = took(said(&words, vec![Look::plain(0)]));
        let ruled = said(&words, vec![Look::plain(0)]).ruled(vec![Ruled::default()], 1.0);
        let ruled = took(ruled);
        assert!(ruled < plain * 4, "{ruled:?}, and {plain:?} without");
    }

    #[test]
    fn a_text_whose_lines_are_ruled_is_as_wide_as_they_reach() {
        let item = |text: &str| said(text, vec![Look::plain(0)]);
        let ruled = |from: f32| Ruled {
            first: 0.0,
            rest: from,
            stops: vec![(3, from)],
            rows: vec![],
            base: None,
        };
        let words = item("open the windows").width();
        let one = item("1. open the windows").ruled(vec![ruled(2.0)], 1.0);
        assert!((one.width() - 2.0 - words).abs() < 1.0e-3);
        // Of which the words alone say nothing.
        let plain = item("1. open the windows").widths();
        assert_eq!(one.widths(), plain);
        // It wraps where its words do in a box that begins where they do.
        let width = item("open the").width() * 1.01;
        assert_eq!(item("open the windows").lines(width, 1.0), 2);
        assert_eq!(one.lines(2.0 + width, 1.0), 2);
        assert_eq!(one.lines(1.9 + width, 1.0), 3);
    }

    #[test]
    fn a_line_is_read_in_the_direction_it_is_said_to_have() {
        let text = "one\nWarraq محرر";
        let (from, to) = (4, text.len());
        let first = |ruled: Vec<Ruled>| {
            let parts = said(text, vec![Look::plain(0)])
                .ruled(ruled, 1.0)
                .parts(from..to);
            match &parts[0].letters {
                Letters::Shaped(glyphs) => glyphs[0].text.clone(),
                Letters::Coded(said) => said.clone(),
            }
        };
        assert_eq!(first(vec![]), "W");
        let arabic = Ruled {
            base: Some(Direction::Rtl),
            ..Ruled::default()
        };
        // As a line of an Arabic text it ends on the left with the last word.
        assert_eq!(first(vec![Ruled::default(), arabic.clone()]), "ر");
        assert_eq!(first(vec![arabic]), "W");
    }

    #[test]
    fn arabic_letters_of_two_looks_still_join() {
        // The word is cut after its second letter.
        let text = "كلام";
        let face = Face::given(AMIRI).unwrap();
        let looks = vec![Look::plain(0), larger(1.5)];
        let cut = Said::new(text, |byte| usize::from(byte >= 4), looks, vec![face]);
        let parts = cut.parts(0..text.len());
        // As they are seen: the end of the word is on the left.
        assert_eq!(parts.iter().map(|p| p.look).collect::<Vec<_>>(), [1, 0]);
        let shown: Vec<u16> = (parts.iter())
            .flat_map(|part| match &part.letters {
                Letters::Shaped(glyphs) => glyphs.iter().map(|g| g.gid).collect(),
                Letters::Coded(_) => vec![],
            })
            .collect();
        let whole = Shaper::new(AMIRI).unwrap().shape_line(text);
        assert_eq!(shown, whole.iter().map(|g| g.gid).collect::<Vec<_>>());
    }

    #[test]
    fn a_text_runs_the_way_it_is_set_to_whatever_word_it_begins_with() {
        // The looks of its parts from left to right.
        let seen = |said: Said| -> Vec<usize> {
            let parts = said.parts(0..said.text.len());
            parts.iter().map(|part| part.look).collect()
        };
        let two = |text| said(text, vec![Look::plain(0), larger(1.2)]);
        let text = "Reader ممتاز";
        assert_eq!(seen(two(text)), [0, 1]);
        assert_eq!(
            seen(two(text).running(Direction::Rtl, Signs::Right)),
            [1, 0]
        );
        // An English sentence in the place of an Arabic one runs its own way, and
        // an Arabic one in that of an English one.
        for set in [Direction::Rtl, Direction::Ltr] {
            assert_eq!(way_of("two words", set), Direction::Ltr);
            assert_eq!(way_of("كلمتان 2", set), Direction::Rtl);
            for text in [text, "12-15", ""] {
                assert_eq!(way_of(text, set), set);
            }
        }
        // The sign of a number stands on the side it is given.
        let text = "نسبة 18%";
        for (signs, looks) in [(Signs::Right, vec![0, 1, 0]), (Signs::Left, vec![1, 0])] {
            let of = |byte: usize| usize::from(text[byte..].starts_with('%'));
            let face = Face::given(AMIRI).unwrap();
            let both = Said::new(text, of, vec![Look::plain(0), larger(1.2)], vec![face]);
            assert_eq!(seen(both.running(Direction::Rtl, signs)), looks);
        }
    }

    #[test]
    fn each_part_of_a_line_of_both_scripts_stands_where_it_is_read() {
        let text = "رقم INV-1 هنا";
        let of =
            |byte: usize| usize::from(text[byte..].starts_with(|c: char| c.is_ascii_graphic()));
        let face = Face::given(AMIRI).unwrap();
        let both = Said::new(text, of, vec![Look::plain(0), larger(1.2)], vec![face]);
        let parts = both.parts(0..text.len());
        assert_eq!(parts.iter().map(|p| p.look).collect::<Vec<_>>(), [0, 1, 0]);
        assert_eq!(parts.iter().map(|p| p.blanks).sum::<usize>(), 2);
    }
}
