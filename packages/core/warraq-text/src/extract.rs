//! Logical-order reconstruction from positioned glyphs (ADR-0005).
//!
//! Input: glyphs in any order with page positions (y grows downwards), font size
//! and the Unicode text each glyph maps to. Output: lines of LOGICAL text.
use crate::bidi::{visual_runs_in, Direction, Signs};
use crate::guests;
use crate::normalize::{fold_presentation_forms, is_direction_mark, mirror_bracket};
use crate::ways::{ways, Apart, Seen, Way};
use std::cmp::Ordering;
use unicode_bidi::{bidi_class, BidiClass};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, PartialEq)]
pub struct PositionedGlyph {
    pub x: f32,
    pub y: f32,
    /// Rotation of the text's baseline, in radians. Real documents put rotated
    /// runs beside horizontal ones (sidebars, stamps, table headers); mixing them
    /// into the same line would corrupt both.
    pub angle: f32,
    pub size: f32,
    /// Horizontal advance in the same units as `x`; 0 when unknown.
    pub advance: f32,
    pub text: Option<String>,
    pub gid: u32,
    pub font: u32,
    /// `text` is what was typed here, as `/ActualText` says, not what is seen:
    /// of the signs that face each other, right-to-left text shows the one for
    /// the other.
    pub typed: bool,
    /// The text it is part of, where the file says which way that runs.
    pub told: Option<Told>,
}

/// A text of which the file says which way it runs: one that was typed, changed
/// or moved here. What a line of it says is not to be guessed then.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Told {
    /// Its number on its page.
    pub text: u32,
    pub direction: Direction,
}

impl Told {
    /// From here on they are numbers that are drawn in one go
    /// ([`crate::tell_those_drawn_in_one_go`]), not texts of their own.
    pub(crate) const A_NUMBER: u32 = 1 << 31;
}

/// Glyphs drawn inside a marked-content sequence with `/ActualText` stand
/// for that text instead of their own (PDF 2.0 §14.9.4): each such run
/// becomes one glyph, carrying the text, spanning where the run was drawn.
///
/// `inside[i]` lists the sequences glyph `i` was drawn in, outermost first,
/// and `texts[k]` is sequence `k`'s `/ActualText`; the outermost text wins, as
/// a replacement covers everything inside it. An empty text says the glyphs
/// say nothing, and they are dropped. A run that does not sit on one line
/// keeps its own glyphs: its text would have nowhere to go.
pub fn with_actual_text(
    glyphs: Vec<PositionedGlyph>,
    inside: &[Vec<u32>],
    texts: &[Option<String>],
) -> Vec<PositionedGlyph> {
    with_actual_text_and_homes(glyphs, inside, texts).0
}

/// [`with_actual_text`], and for each of `glyphs` which of those returned
/// says what it says; none for one that says nothing.
pub fn with_actual_text_and_homes(
    glyphs: Vec<PositionedGlyph>,
    inside: &[Vec<u32>],
    texts: &[Option<String>],
) -> (Vec<PositionedGlyph>, Vec<Option<usize>>) {
    let span_of = |i: usize| -> Option<u32> {
        inside
            .get(i)?
            .iter()
            .copied()
            .find(|k| matches!(texts.get(*k as usize), Some(Some(_))))
    };
    // Glyph indices of each span, in drawing order.
    let mut runs: std::collections::BTreeMap<u32, Vec<usize>> = Default::default();
    for i in 0..glyphs.len() {
        if let Some(k) = span_of(i) {
            runs.entry(k).or_default().push(i);
        }
    }
    let mut replaced: std::collections::HashMap<usize, Option<PositionedGlyph>> =
        Default::default();
    // The glyph each of a merged run's stands with: its first.
    let mut first_of: Vec<usize> = (0..glyphs.len()).collect();
    for (k, members) in &runs {
        let text = texts[*k as usize].clone().unwrap_or_default();
        let run: Vec<&PositionedGlyph> = members.iter().map(|&i| &glyphs[i]).collect();
        let base = run
            .iter()
            .find(|g| g.advance > 0.0)
            .copied()
            .unwrap_or(run[0]);
        // Along and across the line the run is drawn on, which on a turned
        // page is not the page's own x and y: measured by those, a word up
        // the page was taken for several lines and lost its text, and a
        // letter of two glyphs stood where its first was drawn, as wide as
        // both together.
        let level = base.angle.abs() < 0.01;
        let (s, c) = if level {
            (0.0, 1.0)
        } else {
            base.angle.sin_cos()
        };
        let along = |g: &PositionedGlyph| g.x * c - g.y * s;
        let across = |g: &PositionedGlyph| g.x * s + g.y * c;
        let baseline = across(base);
        if run
            .iter()
            .any(|g| (across(g) - baseline).abs() > base.size.max(1.0) * 1.5)
        {
            continue;
        }
        let merged = (!text.is_empty()).then(|| {
            let left = run.iter().map(|g| along(g)).fold(f32::INFINITY, f32::min);
            let right = run
                .iter()
                .map(|g| along(g) + g.advance)
                .fold(f32::NEG_INFINITY, f32::max);
            // Back from the run's own frame to the page.
            let (x, y) = if level {
                (left, base.y)
            } else {
                (left * c + baseline * s, baseline * c - left * s)
            };
            PositionedGlyph {
                x,
                y,
                advance: (right - left).max(0.0),
                text: Some(text),
                typed: true,
                ..base.clone()
            }
        });
        // The run's text goes where its first glyph was drawn; the rest go.
        replaced.insert(members[0], merged);
        for &i in &members[1..] {
            replaced.insert(i, None);
            first_of[i] = members[0];
        }
    }
    let mut out = Vec::with_capacity(glyphs.len());
    let mut kept_at: Vec<Option<usize>> = vec![None; glyphs.len()];
    for (i, g) in glyphs.into_iter().enumerate() {
        if let Some(g) = replaced.remove(&i).unwrap_or(Some(g)) {
            kept_at[i] = Some(out.len());
            out.push(g);
        }
    }
    let homes = first_of.into_iter().map(|i| kept_at[i]).collect();
    (out, homes)
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub direction: Direction,
    /// Where each char of `text` was drawn along the line, left to right on
    /// the page: `(x0, x1)` in the same space as `x`. Empty when unknown (a
    /// turned line), so a caller falls back to the line's own box. A mark
    /// shares its letter's box, and a ligature's letters share the ligature's.
    pub spans: Vec<(f32, f32)>,
    /// For a turned line — text on a page turned by `/Rotate`, up a margin,
    /// a crooked scan's text layer — where its chars were drawn, in the
    /// run's own frame; `None` for a level line, which has `spans`.
    pub turned: Option<Turned>,
}

impl TextLine {
    /// On which side of its numbers a text has their signs: on the left when
    /// that is where one of them stands, though it is read after its number.
    pub fn signs(lines: &[TextLine]) -> Signs {
        let left = lines.iter().any(|line| {
            let seen: Vec<(BidiClass, f32)> = (line.text.chars().map(bidi_class))
                .zip(line.spans.iter().map(|span| span.0))
                .collect();
            seen.windows(2).any(|two| {
                (two[0].0, two[1].0) == (BidiClass::EN, BidiClass::ET) && two[1].1 < two[0].1
            })
        });
        if left {
            Signs::Left
        } else {
            Signs::Right
        }
    }

    /// Which way a line runs by where its letters stand, when they would be
    /// seen in another order in one that runs the other way.
    pub fn way_seen(&self) -> Option<Direction> {
        let at: Vec<(usize, char)> = self.text.char_indices().collect();
        if at.len() != self.spans.len() {
            return None;
        }
        // How often the next letter to the right is further left on the page.
        let back = |direction: Direction| {
            let (mut count, mut last) = (0, f32::MIN);
            for run in visual_runs_in(&self.text, Some(direction)) {
                let from = at.partition_point(|(byte, _)| *byte < run.range.start);
                let to = at.partition_point(|(byte, _)| *byte < run.range.end);
                let drawn = (from..to).filter(|k| !at[*k].1.is_whitespace());
                let mut drawn: Vec<f32> = drawn.map(|k| self.spans[k].0).collect();
                if run.direction == Direction::Rtl {
                    drawn.reverse();
                }
                for x in drawn {
                    count += usize::from(x < last - 0.01);
                    last = x;
                }
            }
            count
        };
        match back(Direction::Rtl).cmp(&back(Direction::Ltr)) {
            Ordering::Less => Some(Direction::Rtl),
            Ordering::Equal => None,
            Ordering::Greater => Some(Direction::Ltr),
        }
    }

    /// The line with its letters taken to be of this size and to stand on
    /// this baseline: its box from their top to a little below it, as
    /// `reconstruct_lines` gives one. For a level line.
    pub fn set_in(mut self, size: f32, baseline: f32) -> TextLine {
        (self.y, self.height) = (baseline - size, size * 1.2);
        self
    }
}

/// Where a turned line's chars were drawn, in its run's own frame: turned
/// by `angle` from the page, `x` along the baseline in reading order, `y`
/// across it, down the page as the run sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Turned {
    /// The frame's angle, in radians, as `PositionedGlyph::angle` gives it.
    pub angle: f32,
    /// The baseline, across the run.
    pub baseline: f32,
    /// The size of the line's first glyph.
    pub size: f32,
    /// Each char's `(x0, x1)` along the baseline, as `spans` for a level
    /// line; empty when unknown.
    pub spans: Vec<(f32, f32)>,
}

impl Turned {
    /// A point of the frame back on the page (y down).
    pub fn on_page(&self, x: f32, y: f32) -> (f32, f32) {
        let (s, c) = self.angle.sin_cos();
        (x * c + y * s, y * c - x * s)
    }
}

/// The text of a line as `reconstruct_lines` reports it — composed (NFC),
/// Persian letters restored to Arabic where the line is Arabic, trimmed —
/// with each char's box from `drawn`, the box of the visual cluster it came
/// from. Composition joins a letter with its marks, so a composed char keeps
/// its letter's box; were a composition ever to reach across letters, the
/// spans come back empty rather than wrong.
fn finish_line(mapped: &[(char, usize)], drawn: &[(f32, f32)]) -> (String, Vec<(f32, f32)>) {
    let raw: String = mapped.iter().map(|(c, _)| *c).collect();
    let whole: String = raw.nfc().collect();
    // Composed a letter at a time: each starter with the marks after it.
    let mut pieces: Vec<(String, usize)> = vec![];
    for &(c, src) in mapped {
        let starter = unicode_normalization::char::canonical_combining_class(c) == 0;
        match pieces.last_mut() {
            Some((piece, _)) if !starter => piece.push(c),
            _ => pieces.push((c.to_string(), src)),
        }
    }
    let mut composed = String::with_capacity(whole.len());
    let mut spans = vec![];
    for (piece, src) in &pieces {
        let box_ = drawn.get(*src).copied().unwrap_or((0.0, 0.0));
        for c in piece.nfc() {
            composed.push(c);
            spans.push(box_);
        }
    }
    let known = composed == whole;
    // Restoring Arabic letters maps char for char.
    let restored = normalize_persian_letters(&whole);
    let lead = restored.chars().take_while(|c| c.is_whitespace()).count();
    let text = restored.trim().to_string();
    let spans = if known && restored.chars().count() == spans.len() {
        spans
            .into_iter()
            .skip(lead)
            .take(text.chars().count())
            .collect()
    } else {
        vec![]
    };
    (text, spans)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Class {
    Rtl,
    Ltr,
    Num,
    Neutral,
}

pub(crate) fn classify(c: char) -> Class {
    use unicode_script::{Script, UnicodeScript};
    if c.is_ascii_alphabetic() {
        return Class::Ltr;
    }
    // The Arabic decimal and thousands separators are part of the number they
    // sit in (UAX #9 class AN, as the digits are): read as letters, they cut
    // "٧٥٫٠٠" in two and turned it round as "٠٠٫٧٥".
    if c.is_ascii_digit()
        || ('\u{0660}'..='\u{0669}').contains(&c)
        || ('\u{06F0}'..='\u{06F9}').contains(&c)
        || c == '\u{066B}'
        || c == '\u{066C}'
    {
        return Class::Num;
    }
    // The Arabic percent sign ends a number as `%` does (UAX #9 class ET).
    if c == '\u{066A}' {
        return Class::Neutral;
    }
    if crate::normalize::is_mark_or_control(c) {
        return Class::Neutral;
    }
    match c.script() {
        Script::Arabic | Script::Hebrew | Script::Syriac | Script::Thaana | Script::Nko => {
            Class::Rtl
        }
        Script::Common | Script::Inherited => Class::Neutral,
        _ if c.is_alphabetic() => Class::Ltr,
        _ => Class::Neutral,
    }
}

/// Glyphs of one line, paired with their index in content order.
type LineGlyphs<'a> = Vec<(usize, &'a PositionedGlyph)>;

/// A line: baseline y, font size, and its glyphs.
type Line<'a> = (f32, f32, LineGlyphs<'a>);

/// A base character with the combining marks that follow it in the visual sequence.
#[derive(Clone, Debug)]
pub(crate) struct Unit {
    pub chars: Vec<char>,
    /// The visual cluster each char came from, parallel to `chars`: where it
    /// was drawn, for boxes around logical ranges (search and redact).
    srcs: Vec<usize>,
    pub class: Class,
}

/// A character of a line in the order it is read.
#[derive(Clone, Copy, Debug)]
struct Said {
    c: char,
    /// The visual cluster it came from.
    src: usize,
    /// Whether it is in a part that reads from right to left.
    rtl: bool,
    /// Whether it is a sign of a pair that was turned round for that.
    turned: bool,
}

fn units(visual: &[char]) -> Vec<Unit> {
    units_from_clusters(&visual.iter().map(|c| c.to_string()).collect::<Vec<_>>())
}

/// Build reordering units from visual clusters. A cluster (one glyph's text,
/// logical inside itself, e.g. a folded ligature "لا") is never split; marks
/// join the preceding unit.
pub(crate) fn units_from_clusters(clusters: &[String]) -> Vec<Unit> {
    let mut out: Vec<Unit> = vec![];
    for (k, text) in clusters.iter().enumerate() {
        let chars: Vec<char> = text.chars().collect();
        if chars.is_empty() {
            continue;
        }
        let srcs = vec![k; chars.len()];
        let is_mark = crate::normalize::is_mark_or_control(chars[0]);
        match out.last_mut() {
            Some(u) if is_mark => {
                u.chars.extend(chars);
                u.srcs.extend(srcs);
            }
            _ => {
                let class = chars
                    .iter()
                    .map(|c| classify(*c))
                    .find(|c| *c != Class::Neutral)
                    .unwrap_or(Class::Neutral);
                out.push(Unit { chars, srcs, class })
            }
        }
    }
    out
}

/// Reverse a visual char sequence into logical order.
pub fn visual_to_logical(visual: &[char]) -> (String, Direction) {
    let (mut line, direction) = reorder_units(units(visual), None);
    unswap_brackets(&mut line, |_| false);
    (line.into_iter().map(|said| said.c).collect(), direction)
}

/// Reverse a visual sequence of clusters into logical order.
pub fn clusters_to_logical(clusters: &[String]) -> (String, Direction) {
    let (chars, direction) = clusters_to_logical_mapped(clusters);
    (chars.into_iter().map(|(c, _)| c).collect(), direction)
}

/// `clusters_to_logical`, each logical char paired with the index of the
/// visual cluster it came from.
pub fn clusters_to_logical_mapped(clusters: &[String]) -> (Vec<(char, usize)>, Direction) {
    let (mut line, direction) = reorder_units(units_from_clusters(clusters), None);
    unswap_brackets(&mut line, |_| false);
    (mapped(&line), direction)
}

fn mapped(line: &[Said]) -> Vec<(char, usize)> {
    line.iter().map(|said| (said.c, said.src)).collect()
}

/// Whether `unit` is a sign that runs from the right as an Arabic letter does:
/// «؛» and «؟» (UAX #9 class AL), and not «،». Two Latin names with one between
/// them are two parts of a right-to-left line: «Word؛ Excel» was read from its
/// other end (L180).
fn is_arabic_sign(unit: &Unit) -> bool {
    let letter = |c: &char| unicode_bidi::bidi_class(*c) == unicode_bidi::BidiClass::AL;
    unit.class == Class::Neutral && unit.chars.first().is_some_and(letter)
}

/// Whether the sign at `k` parts the names on both sides of it in a
/// right-to-left line. It stands close to the name it is written after: one that
/// is close to what is on its left, with a blank on its right, was set from the
/// left, and so were the names.
fn parts_names(units: &[Unit], k: usize) -> bool {
    let blank = |at: Option<&Unit>| at.is_some_and(guests::blank);
    let before = k.checked_sub(1).and_then(|at| units.get(at));
    let set_from_the_left = before.is_some() && !blank(before) && blank(units.get(k + 1));
    is_arabic_sign(&units[k]) && !set_from_the_left
}

fn reorder_units(units: Vec<Unit>, given: Option<Direction>) -> (Vec<Said>, Direction) {
    // Base direction of a visual line: the logical start of an RTL paragraph is its RIGHT end,
    // so the rightmost strong letter decides; a line without RTL letters is LTR. ("The word كتاب"
    // is the known ambiguity: geometry and content order refine this in reconstruct_lines.)
    let rightmost = units
        .iter()
        .rev()
        .find(|u| matches!(u.class, Class::Rtl | Class::Ltr))
        .map(|u| u.class);
    let has_rtl = units.iter().any(|u| u.class == Class::Rtl);
    let base = given.unwrap_or(match rightmost {
        Some(Class::Rtl) => Direction::Rtl,
        Some(Class::Ltr) => Direction::Ltr,
        _ if has_rtl => Direction::Rtl,
        _ => Direction::Ltr,
    });
    // Embedded-run membership (the inverse of UAX #9 W5/W7/N1 applied to a visual sequence):
    //  * RTL base: Latin letters and numbers are members; a European terminator (%, °, currency)
    //    next to a number joins it (W5); neutrals (incl. spaces) between two members join only
    //    when both sides are Latin-attached, because numbers count as RTL for neutrals (N1) unless
    //    Latin text precedes them (W7). "items 3" and "3 items" are the same visual sequence, so the
    //    W7 reading (Latin first) is preferred; Phase 2 adds content-stream order as a tie breaker.
    //  * LTR base: Arabic letters are members; neutrals between two of them join.
    let n = units.len();
    // The brackets, and in a left-to-right line the numbers, that go with a word
    // of the other direction.
    let with_guest = match base {
        Direction::Rtl => guests::brackets_of(&units, Class::Ltr),
        Direction::Ltr => guests::with_arabic(&units),
    };
    let after_arabic = guests::after_arabic(&units);
    let mut member: Vec<bool> = (units.iter().zip(&with_guest))
        .map(|(u, with_guest)| match base {
            _ if *with_guest => true,
            Direction::Rtl => matches!(u.class, Class::Ltr | Class::Num),
            Direction::Ltr => u.class == Class::Rtl || is_arabic_sign(u),
        })
        .collect();
    if base == Direction::Rtl {
        let is_et = |u: &Unit| {
            u.chars.len() == 1
                && unicode_bidi::bidi_class(u.chars[0]) == unicode_bidi::BidiClass::ET
        };
        for i in 0..n {
            // W5 joins a terminator to a European number only: beside
            // Arabic-Indic digits (class AN) `٪` and `%` stay neutral.
            let european = !units[i].chars.iter().any(|c| {
                ('\u{0660}'..='\u{0669}').contains(c) || matches!(c, '\u{066B}' | '\u{066C}')
            });
            if units[i].class == Class::Num && european {
                let mut j = i + 1;
                while j < n && is_et(&units[j]) {
                    member[j] = true;
                    j += 1;
                }
                let mut j = i as isize - 1;
                while j >= 0 && is_et(&units[j as usize]) {
                    if guests::ends_its_number(&units, j as usize, after_arabic[i]) {
                        break;
                    }
                    member[j as usize] = true;
                    j -= 1;
                }
            }
        }
    }
    // Latin-attached kind of each member (RTL base): a number joins Latin text when a Latin member
    // is on either side of it within a chain that contains no RTL letter and no bracket (bracket
    // pairs take the embedding direction, UAX #9 N0, so they split chains, but for those that
    // stand after Latin words and hold some).
    // only true bracket pairs (UAX #9 BD14/BD15) split chains; < > and quotation marks do not
    let is_bracket =
        |u: &Unit| u.chars.len() == 1 && matches!(u.chars[0], '(' | ')' | '[' | ']' | '{' | '}');
    let mut latin_kind: Vec<bool> = (units.iter().zip(&with_guest))
        .map(|(u, with_guest)| *with_guest || u.class == Class::Ltr)
        .collect();
    for forward in [true, false] {
        let mut attached = false;
        let idx: Vec<usize> = if forward {
            (0..n).collect()
        } else {
            (0..n).rev().collect()
        };
        for i in idx {
            match units[i].class {
                Class::Ltr => attached = true,
                Class::Rtl => attached = false,
                _ if parts_names(&units, i) => attached = false,
                Class::Num if guests::has_arabic_digit(&units[i]) => attached = false,
                Class::Num if member[i] => latin_kind[i] |= attached,
                // A number that is read after Latin words goes with them, over
                // a bracket too (W7); one before them is only taken to.
                _ if forward && is_bracket(&units[i]) && !with_guest[i] => attached = false,
                _ => {}
            }
        }
    }
    let mut i = 0;
    while i < n {
        if !member[i] && units[i].class == Class::Neutral {
            let mut j = i;
            while j < n && !member[j] && units[j].class == Class::Neutral {
                j += 1;
            }
            let has_bracket = (i..j).any(|k| is_bracket(&units[k]));
            let parted = (i..j).any(|k| parts_names(&units, k));
            // W4: a single separator (, . / : - +) between two numbers keeps the number together
            let single_separator = j == i + 1
                && units[i].chars.len() == 1
                && matches!(
                    unicode_bidi::bidi_class(units[i].chars[0]),
                    unicode_bidi::BidiClass::CS | unicode_bidi::BidiClass::ES
                );
            let join = !has_bracket
                && i > 0
                && member[i - 1]
                && j < n
                && member[j]
                && match base {
                    Direction::Rtl => {
                        let words = latin_kind[i - 1] && latin_kind[j];
                        let numbers = single_separator
                            && units[i - 1].class == Class::Num
                            && units[j].class == Class::Num;
                        words && !parted && !guests::number_goes_first(&units, &(i..j))
                            || numbers && !guests::parts_its_numbers(&units, i, after_arabic[j])
                    }
                    Direction::Ltr => true,
                };
            if join {
                for k in i..j {
                    member[k] = true;
                    latin_kind[k] = true;
                }
            }
            i = j;
        } else {
            i += 1;
        }
    }
    let own = |u: &Unit| -> Vec<Said> {
        let said = |(c, src): (&char, &usize)| Said {
            c: *c,
            src: *src,
            rtl: false,
            turned: false,
        };
        u.chars.iter().zip(&u.srcs).map(said).collect()
    };
    let mirror = |u: &Unit| -> Vec<Said> {
        let mut said = own(u);
        for said in &mut said {
            said.rtl = true;
        }
        // The words that stand for several glyphs are in order already.
        if let [sign, marks @ ..] = &mut said[..] {
            let shown = mirror_bracket(sign.c);
            let alone = (marks.iter()).all(|m| crate::normalize::is_mark_or_control(m.c));
            if shown != sign.c && alone {
                (sign.c, sign.turned) = (shown, true);
            }
        }
        said
    };
    let mut out: Vec<Said> = Vec::with_capacity(units.len() * 2);
    match base {
        Direction::Rtl => {
            // reverse everything (mirroring brackets outside embedded runs), then restore embedded LTR runs
            let mut rev: Vec<(Vec<Said>, bool)> = units
                .iter()
                .zip(member.iter())
                .rev()
                .map(|(u, m)| (if *m { own(u) } else { mirror(u) }, *m))
                .collect();
            let mut k = 0;
            while k < rev.len() {
                if rev[k].1 {
                    let mut e = k;
                    while e < rev.len() && rev[e].1 {
                        e += 1;
                    }
                    rev[k..e].reverse();
                    k = e;
                } else {
                    k += 1;
                }
            }
            for (chars, _) in rev {
                out.extend(chars);
            }
        }
        Direction::Ltr => {
            let mut k = 0;
            while k < n {
                if member[k] {
                    let from = k;
                    while k < n && member[k] {
                        k += 1;
                    }
                    // Its numbers stand in it as in any other.
                    let within = units[from..k].to_vec();
                    out.extend(reorder_units(within, Some(Direction::Rtl)).0);
                } else {
                    out.extend(own(&units[k]));
                    k += 1;
                }
            }
        }
    }
    (out, base)
}

/// The signs that come in pairs.
const PAIRS: [(char, char); 5] = [('(', ')'), ('[', ']'), ('{', '}'), ('«', '»'), ('‹', '›')];

/// Where the signs of a kind are on a line, and whether they are inside out,
/// all of them; nothing when they do not stand in pairs. One that closes before
/// one that opens is the end of a pair and the start of another when each holds
/// its own word: "31) the party (Windows".
fn pairs_of(line: &[Said], (open, close): (char, char)) -> Option<(Vec<usize>, bool)> {
    let sign = |k: usize| line[k].c == open || line[k].c == close;
    let at: Vec<usize> = (0..line.len()).filter(|&k| sign(k)).collect();
    let opens = |n: usize| line[at[n]].c == open;
    let backwards = !at.is_empty() && !opens(0);
    let alternate = (0..at.len()).all(|n| opens(n) == (n.is_multiple_of(2) != backwards));
    if at.is_empty() || !at.len().is_multiple_of(2) || !alternate {
        return None;
    }
    let word = |k: Option<usize>| k.is_some_and(|k| k < line.len() && line[k].c != ' ' && !sign(k));
    let held = |&k: &usize| {
        let (before, after) = (word(k.checked_sub(1)), word(Some(k + 1)));
        let (own, other) = match line[k].c == open {
            true => (after, before),
            false => (before, after),
        };
        i32::from(own) - i32::from(other)
    };
    let held: i32 = at.iter().map(held).sum();
    Some((at, backwards && held <= 0))
}

/// Brackets the wrong way round after reordering: ")FCFS(" for "(FCFS)".
/// Some writers map a mirrored bracket glyph to the character it shows and
/// some to the one it stands for, so mirroring can come out backwards.
/// When every bracket of a kind on the line alternates closing then opening,
/// each pair is turned back round; a line whose brackets already pair is
/// left as it is, and one of which `settled` knows how they are named.
///
/// Quotation marks only where they were mirrored: German has them »so«.
fn unswap_brackets(line: &mut [Said], settled: impl Fn(&Said) -> bool) {
    for pair in PAIRS {
        let Some((at, true)) = pairs_of(line, pair) else {
            continue;
        };
        let brackets = matches!(pair.0, '(' | '[' | '{');
        let may = |said: &Said| (brackets || said.turned) && !settled(said);
        if at.iter().all(|&k| may(&line[k])) {
            for k in at {
                line[k].c = mirror_bracket(line[k].c);
            }
        }
    }
}

/// Turns back round each pair that is inside out right about what it holds,
/// `)1,100(`, whichever way the other signs of its font are: words that were
/// recognised in a scan one by one are not all turned alike. The end of one
/// pair and the start of another, «نعم» قال «لا», have their words on the other
/// side, or are halves of those pairs: "(....)سنة(....)". Of brackets in
/// brackets, `]]x[[`, the inner ones are turned first and then those round
/// them. A sign that is `sure` stays.
fn turn_about_words(line: &mut [Said], sure: impl Fn(&Said) -> bool) {
    use BidiClass::{AL, AN, EN, ET, L, NSM, R};
    let word = |said: &Said| matches!(bidi_class(said.c), L | R | AL | EN | AN | ET | NSM);
    // How many letters and digits there are before each place.
    let mut words = vec![0usize; line.len() + 1];
    for (k, said) in line.iter().enumerate() {
        words[k + 1] = words[k] + usize::from(word(said));
    }
    for (open, close) in PAIRS {
        let brackets = matches!(open, '(' | '[' | '{');
        let sign = |said: &Said| said.c == open || said.c == close;
        let at: Vec<usize> = (0..line.len()).filter(|&k| sign(&line[k])).collect();
        // Those that are no half of a pair so far.
        let mut single: Vec<usize> = vec![];
        for (n, &last) in at.iter().enumerate() {
            let Some(&first) = single.last() else {
                single.push(last);
                continue;
            };
            let inked = |k: usize| line.get(k).is_some_and(|said| said.c != ' ');
            let says = |from: usize, to: usize| words[to] > words[from];
            let (begins, ends) = (inked(first + 1), inked(last - 1));
            let holds = says(first + 1, last);
            let paired = match (line[first].c == open, line[last].c == open) {
                // One that is as it was typed, and not the start of one and
                // that of a turned one: "(يناير )1,100(".
                (true, false) => ends || !begins || !holds,
                (false, true) => {
                    let outside = (first.checked_sub(1).into_iter()).chain([last + 1]);
                    let mut outside = outside.filter_map(|k| line.get(k));
                    let about = begins && ends && holds && !outside.any(word);
                    // The start of "(....)", after a word.
                    let starts = at.get(n + 1).is_some_and(|&to| {
                        line[to].c == close
                            && inked(last + 1)
                            && to > last + 1
                            && !says(last + 1, to)
                    });
                    let may = |k: usize| (brackets || line[k].turned) && !sure(&line[k]);
                    about && !starts && may(first) && may(last)
                }
                _ => false,
            };
            if !paired {
                single.push(last);
                continue;
            }
            (line[first].c, line[last].c) = (open, close);
            single.pop();
        }
    }
}

/// What draws a visual cluster: its font, whether it says what was typed, and
/// the text it is part of.
#[derive(Clone, Copy, Default)]
struct By {
    font: Option<u32>,
    typed: bool,
    told: Option<Told>,
}

impl By {
    /// Whether `said` is what was typed, past doubt. Where a right-to-left line
    /// begins with a Latin word it is taken for one that runs the other way,
    /// and what was typed in it is not in the order it is read.
    fn is_sure(&self, said: &Said) -> bool {
        self.typed && said.rtl
    }
}

/// A line of a page as it is seen.
struct Row {
    /// What it shows, from its left end to its right.
    visual: Vec<String>,
    /// What draws each of these, and where, along the baseline.
    by: Vec<By>,
    drawn: Vec<(f32, f32)>,
    y: f32,
    size: f32,
    angle: f32,
    /// Its box on the page: left, top, width and height.
    bounds: (f32, f32, f32, f32),
    /// The glyphs it is made of.
    members: Vec<usize>,
}

impl Row {
    fn seen(&self) -> Seen<'_> {
        Seen {
            visual: &self.visual,
            drawn: &self.drawn,
            typed: self.by.iter().map(|by| by.typed).collect(),
            told: self.by.iter().map(|by| by.told).collect(),
            y: self.y,
            size: self.size,
            angle: self.angle,
        }
    }
}

/// What is seen, from the left, of a line that was typed as `text` in one that
/// runs this way, by the rules every program that shows text follows.
#[cfg(test)]
pub(crate) fn seen_of(text: &str, direction: Direction) -> Vec<String> {
    let runs = crate::bidi::visual_runs_in(text, Some(direction));
    let seen = runs.iter().flat_map(|run| -> Vec<String> {
        let chars = text[run.range.clone()].chars();
        match run.direction {
            Direction::Ltr => chars.map(String::from).collect(),
            Direction::Rtl => (chars.rev())
                .map(|c| mirror_bracket(c).to_string())
                .collect(),
        }
    });
    seen.collect()
}

/// What is read of what is seen, in the ways found for it.
#[cfg(test)]
pub(crate) fn read_in(seen: &[String], way: &Way) -> String {
    let mut line = in_order(seen, way);
    for part in &mut line {
        unswap_brackets(part, |_| false);
    }
    line.concat().iter().map(|said| said.c).collect()
}

/// A line in the order it is read, a stretch of it at a time.
fn in_order(visual: &[String], way: &Way) -> Vec<Vec<Said>> {
    let units_of = |range: std::ops::Range<usize>| {
        let mut units = units_from_clusters(&visual[range.clone()]);
        for src in units.iter_mut().flat_map(|unit| &mut unit.srcs) {
            *src += range.start;
        }
        units
    };
    let mut out = vec![];
    let mut from = 0;
    for stretch in &way.stretches {
        let (range, direction) = (stretch.range.clone(), stretch.direction);
        // The blanks before it, the way the row is read.
        out.push(reorder_units(units_of(from..range.start), Some(way.direction)).0);
        out.push(reorder_units(units_of(range.clone()), Some(direction)).0);
        from = range.end;
    }
    out.push(reorder_units(units_of(from..visual.len()), Some(way.direction)).0);
    if way.direction == Direction::Rtl {
        out.reverse();
    }
    out
}

/// A line with signs that were turned round, where it is among the page's.
struct Signed {
    number: usize,
    /// What is read of it, a stretch at a time.
    line: Vec<Vec<Said>>,
    /// Where each visual cluster was drawn, and by what.
    drawn: Vec<(f32, f32)>,
    by: Vec<By>,
}

/// Names the signs of right-to-left text as what they stand for, whichever way
/// their font does.
///
/// A font has one way: its glyphs are named once. What the pairs of a page
/// say of it, those that stand on one line, goes for the signs whose other
/// half is on the next: a long quotation, or the end of one and the start of
/// another, which look like a pair that is inside out. What is drawn in it may
/// have been turned before it was written ([`turn_about_words`]).
///
/// So do the signs beside which the file says what was typed, each in the font
/// of `marked`: a writer does that for those its font names otherwise, and the
/// rest are named as they were typed. Chrome takes the » after a Latin word
/// from other glyphs than the one after an Arabic word, and marks one of them.
fn name_signs(lines: &mut [(TextLine, Vec<usize>)], signed: Vec<Signed>, marked: Vec<u32>) {
    // How many lines of a font come out right, and how many backwards.
    let mut ways: std::collections::HashMap<u32, (usize, usize)> = Default::default();
    for font in marked {
        ways.entry(font).or_default().1 += 1;
    }
    for Signed { line, by, .. } in &signed {
        let pairs = |part: &Vec<Said>| PAIRS.map(|pair| pairs_of(part, pair));
        let found = (line.iter()).flat_map(|part| pairs(part).map(|pair| (part, pair)));
        for (part, (at, backwards)) in found.filter_map(|(part, pair)| Some((part, pair?))) {
            let font = |k: &usize| by.get(part[*k].src).filter(|_| part[*k].turned)?.font;
            let Some(first) = at.first().and_then(font) else {
                continue;
            };
            if at.iter().all(|k| font(k) == Some(first)) {
                let way = ways.entry(first).or_default();
                way.0 += usize::from(!backwards);
                way.1 += usize::from(backwards);
            }
        }
    }
    for signed in signed {
        let Signed { by, drawn, .. } = &signed;
        let by = |said: &Said| by.get(said.src);
        let way = |said: &Said| ways.get(&by(said)?.font?);
        let mut line = signed.line.clone();
        for part in &mut line {
            for said in part.iter_mut().filter(|said| said.turned) {
                if way(said).is_some_and(|(right, backwards)| backwards > right) {
                    said.c = mirror_bracket(said.c);
                }
            }
            let sure = |said: &Said| by(said).is_some_and(|by| by.is_sure(said));
            unswap_brackets(part, |said| {
                sure(said) || said.turned && way(said).is_some()
            });
            turn_about_words(part, sure);
        }
        if let Some((known, _)) = lines.get_mut(signed.number) {
            let (text, spans) = finish_line(&mapped(&line.concat()), drawn);
            match &mut known.turned {
                Some(turned) => turned.spans = spans,
                None => known.spans = spans,
            }
            known.text = text;
        }
    }
}

/// Skia and Word often map the shared yeh/kaf glyphs of Arabic fonts to the Persian code points
/// (U+06CC, U+06A9). In a line that has Arabic letters but no Persian-only letters, restore the
/// Arabic code points so that copy and search behave for Arabic text.
pub fn normalize_persian_letters(s: &str) -> String {
    let persian_only = s.chars().any(|c| {
        matches!(
            c,
            'پ' | 'چ' | 'ژ' | 'گ' | 'ڤ' | 'ں' | 'ے' | 'ھ' | 'ٹ' | 'ڈ' | 'ڑ' | '۰'..='۹'
        )
    });
    if persian_only || !s.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)) {
        return s.to_string();
    }
    s.chars()
        .map(|c| match c {
            'ی' => 'ي',
            'ک' => 'ك',
            other => other,
        })
        .collect()
}

/// Recompose a skeleton letter followed by combining dot marks (see the render crate) into the
/// dotted letter: ٮ + dot below = ب, ٯ + two dots above = ق, ه + two dots above = ة, ...
pub fn recompose_dots(cluster: &str) -> String {
    let chars: Vec<char> = cluster.chars().collect();
    if chars.len() < 2 {
        return cluster.to_string();
    }
    let dots = |c: char| match c {
        '\u{0307}' => Some((true, 1)),
        '\u{0308}' => Some((true, 2)),
        '\u{20DB}' => Some((true, 3)),
        '\u{0323}' => Some((false, 1)),
        '\u{0324}' => Some((false, 2)),
        '\u{20E8}' => Some((false, 3)),
        _ => None,
    };
    let mut out = String::with_capacity(cluster.len());
    let mut i = 0;
    while i < chars.len() {
        let base = chars[i];
        let mut j = i + 1;
        let mut letter = base;
        while j < chars.len() {
            if let Some((above, n)) = dots(chars[j]) {
                letter = match (letter, above, n) {
                    ('ٮ', false, 1) => 'ب',
                    ('ٮ', true, 2) => 'ت',
                    ('ٮ', true, 3) => 'ث',
                    ('ٮ', true, 1) | ('ں', true, 1) => 'ن',
                    ('ٮ', false, 2) | ('ى', false, 2) => 'ي',
                    ('ٮ', false, 3) => 'پ',
                    ('ح', true, 1) => 'خ',
                    ('ح', false, 1) => 'ج',
                    ('ح', false, 3) => 'چ',
                    ('د', true, 1) => 'ذ',
                    ('ر', true, 1) => 'ز',
                    ('ر', true, 3) => 'ژ',
                    ('س', true, 3) => 'ش',
                    ('ص', true, 1) => 'ض',
                    ('ط', true, 1) => 'ظ',
                    ('ع', true, 1) => 'غ',
                    ('ڡ', true, 1) => 'ف',
                    ('ڡ', true, 3) => 'ڤ',
                    ('ٯ', true, 2) => 'ق',
                    ('ه', true, 2) => 'ة',
                    ('ک', true, 1) | ('ك', true, 1) => 'ك',
                    (other, _, _) => {
                        out.push(other);
                        out.push(chars[j]);
                        letter = '\0';
                        j += 1;
                        continue;
                    }
                };
                j += 1;
            } else {
                break;
            }
        }
        if letter != '\0' {
            out.push(letter);
        }
        i = j;
    }
    out
}

struct Cluster {
    x: f32,
    adv: f32,
    /// From where to where it is drawn, with what was attached to it: a
    /// stretched letter's tatweel is read as a mark, and has a width.
    from: f32,
    to: f32,
    size: f32,
    text: String,
    /// Index of its base glyph in content order.
    ci: usize,
}

fn is_space(c: &Cluster) -> bool {
    !c.text.is_empty() && c.text.trim().is_empty()
}

/// A gap between two letters is a space that was left out when it is as wide
/// as the page's spaces are, to this much of the letters' size. A font whose
/// space is narrower than `NARROWEST` sets letters of one word as far apart
/// as that (a Nastaliq).
const AS_WIDE: f32 = 0.006;
const NARROWEST: f32 = 0.15;
/// More widths than this on one page, and its spaces say nothing: in a scan's
/// text layer each is as wide as the paper between its two words.
const MAX_WIDTHS: usize = 12;
/// In a line that draws no space at all, letters this far apart have one
/// between them (Cairo's is 0.22 and Arial's Arabic one 0.21), as long as the
/// others follow each other no further apart than `TOGETHER`, all but one in
/// `ONE_ASTRAY_IN`.
const LEFT_OUT: f32 = 0.18;
const TOGETHER: f32 = 0.05;
const ONE_ASTRAY_IN: usize = 10;
/// And no more than one pair of letters in this many is further apart than a
/// space is wide: in a scan's text layer a whole number can be set so.
const ONE_WIDER_IN: usize = 6;

/// Each of these widths once, or none where they are too many to say how wide
/// a space is.
fn each_once(mut widths: Vec<f32>) -> Vec<f32> {
    widths.retain(|w| *w > NARROWEST);
    widths.sort_by(f32::total_cmp);
    widths.dedup_by(|a, b| *a - *b < AS_WIDE / 2.0);
    if widths.len() > MAX_WIDTHS {
        widths.clear();
    }
    widths
}

/// How wide the spaces are that a page draws, in the size of their text.
fn space_widths(glyphs: &[PositionedGlyph]) -> Vec<f32> {
    let space = |g: &&PositionedGlyph| matches!(g.text.as_deref(), Some(" " | "\u{a0}"));
    let spaces = glyphs.iter().filter(space).filter(|g| g.size > 0.0);
    each_once(spaces.map(|g| g.advance / g.size).collect())
}

/// Before which letters of a line a space belongs that was never drawn.
///
/// What prints from Chrome and from Google Docs (Skia) leaves out a space that
/// is a piece of its line of its own: between two numbers in Arabic, beside a
/// bold word, and between most words of an Arabic page. Only the distance
/// says that it is there, and it is a short one: letters set wide stand as far
/// apart, and so do some of a file that gives its letters other widths than
/// the font has. But they do not stand apart by exactly a space.
fn spaces_left_out(line: &[&Cluster], widths: &[f32]) -> Vec<bool> {
    // How far the letter at `k` stands from the one before it; nothing where
    // one of them is a space, or the width of the first is unknown. A large
    // first letter stands as far from its word as the writer liked.
    let apart = |k: usize| {
        let (a, b) = (line.get(k.checked_sub(1)?)?, line.get(k)?);
        let first = k == 1 && a.size >= FIRST_LETTER * b.size && is_one_letter(&a.text);
        (a.adv > 0.0 && !first && !is_space(a) && !is_space(b)).then_some(b.from - a.to)
    };
    // And how much further that is than the letters on either side of the two
    // stand apart: those of a word that is set wide do as well, and a space is
    // on one side of a letter at most.
    let more = |k: usize| {
        let gap = apart(k);
        let beside = [apart(k - 1), apart(k + 1)].into_iter().flatten();
        beside.filter_map(move |beside| Some(gap? - beside.max(0.0)))
    };
    let size = |k: usize| line[k - 1].size.min(line[k].size);
    let is_one_of = |gap: f32, widths: &[f32]| {
        gap > NARROWEST && widths.iter().any(|w| (gap - w).abs() <= AS_WIDE)
    };
    let digit = |c: &Cluster| !c.text.is_empty() && c.text.chars().all(char::is_numeric);
    let mut found = vec![false; line.len()];

    if !line.iter().any(|c| is_space(c)) {
        let (mut pairs, mut astray) = (0, 0);
        for (k, found) in found.iter_mut().enumerate().skip(1) {
            let Some(more) = more(k).max_by(f32::total_cmp) else {
                continue;
            };
            pairs += 1;
            *found = more > LEFT_OUT * size(k);
            astray += usize::from(!*found && more > TOGETHER * size(k));
        }
        if astray * ONE_ASTRAY_IN > pairs {
            found.fill(false);
        }
        // Single letters have a space on both sides ("dd / mm / y y y y"): as
        // far apart as the words of their line.
        let gaps = |k: usize| apart(k).map(|gap| gap / size(k));
        let words = (1..line.len()).filter(|k| found[*k]).filter_map(gaps);
        let words = each_once(words.collect());
        for (k, found) in found.iter_mut().enumerate().skip(1) {
            // Of single figures in a row ("7 7 7") no gap is wider than the
            // others: they stand as far apart as the page's spaces are wide.
            let single = digit(line[k - 1]) && digit(line[k]);
            *found |= gaps(k)
                .is_some_and(|gap| is_one_of(gap, &words) || (single && is_one_of(gap, widths)));
        }
        return found;
    }

    // Words set close or wide have it between them in place of a space's own
    // width: as much as the spaces that were drawn.
    let mut set: Vec<f32> = (1..line.len().saturating_sub(1))
        .filter(|&k| is_space(line[k]) && !is_space(line[k - 1]) && !is_space(line[k + 1]))
        .map(|k| (line[k + 1].from - line[k - 1].to) / line[k].size)
        .collect();
    set.sort_by(f32::total_cmp);
    let mut widths = widths.to_vec();
    if let (Some(least), Some(most)) = (set.first(), set.last()) {
        widths.extend((most - least < 2.0 * AS_WIDE).then_some(*least));
    }
    let as_wide = |gap: f32, k: usize| {
        let mut sizes = [line[k - 1].size, line[k].size].into_iter();
        sizes.any(|size| is_one_of(gap / size, &widths))
    };
    for k in 1..line.len() {
        // Single digits ("5 6 7") have a space on both sides.
        let single = digit(line[k - 1]) && digit(line[k]);
        found[k] = more(k).any(|more| as_wide(more, k))
            || (single && apart(k).is_some_and(|gap| as_wide(gap, k)));
    }

    // Wider than a space is a gap too, where the line's other letters stand
    // together: between the cells of a table, which stand as far apart as they
    // like. Not between two Arabic letters: a file that gives a few of them
    // other widths than the font has would have its words cut ("وي ك يبيديا").
    // Nor beside a line to write on: what is filled in stands on it anywhere.
    let arabic = |c: &Cluster| c.text.chars().any(|c| classify(c) == Class::Rtl);
    let ruled = |k: usize| {
        let beside = [k.checked_sub(1), Some(k + 1)].into_iter().flatten();
        let mut beside = beside.filter_map(|k| line.get(k));
        is_rule(&line[k].text) && beside.any(|c| c.text == line[k].text)
    };
    let Some(least) = widths.iter().copied().reduce(f32::min) else {
        return found;
    };
    let (mut pairs, mut astray, mut wider) = (0, 0, vec![]);
    for (k, found) in found.iter().enumerate().skip(1) {
        let Some(more) = more(k).max_by(f32::total_cmp) else {
            continue;
        };
        pairs += 1;
        let (a, b) = (line[k - 1], line[k]);
        let tells = !(arabic(a) && arabic(b) || ruled(k - 1) || ruled(k));
        if more > (least + AS_WIDE) * size(k) && tells {
            wider.push(k);
        } else {
            astray += usize::from(!found && more > TOGETHER * size(k));
        }
    }
    if astray * ONE_ASTRAY_IN <= pairs && wider.len() * ONE_WIDER_IN <= pairs {
        wider.into_iter().for_each(|k| found[k] = true);
    }
    found
}

/// As many blanks in a row as no gap between two words has: room that was left
/// to write in. One wide one is a gap: in a scan's text layer each is as wide
/// as the paper between its two words.
const ROOM: usize = 3;
/// Letters no further apart than this are of one text that is written there.
const ONE_TEXT: f32 = 0.4;

/// Whether these are signs forms are ruled with, a line or dots to write on,
/// all the same one.
pub fn is_rule(text: &str) -> bool {
    let mut signs = text.chars();
    let ruled = |sign| {
        matches!(
            sign,
            '_' | '.' | '…' | '·' | '-' | '\u{2010}'..='\u{2015}' | '＿'
        )
    };
    signs
        .next()
        .is_some_and(|first| ruled(first) && signs.all(|c| c == first))
}

/// As wide as this, what is between two letters is a space between words.
const WORDS_APART: f32 = 0.15;

/// Leaves out a line's blanks that have letters written over them. A
/// form's field is a row of underlined spaces, of underscores or of dots
/// ("Name: ______"), and what is filled in is drawn on top: put in order by
/// place alone, each letter of it stood between two of the blanks, "S a r a"
/// or "S_a_r_a", and a number was read from its other end. Where letters stand
/// there is no blank to be seen; the rest of the row is read as it is.
fn drop_blanks_under_letters(line: &mut Vec<Cluster>, bases: &[usize], size: f32) {
    let clusters = line.as_slice();
    if !clusters.iter().any(|c| is_space(c) || is_rule(&c.text)) {
        return;
    }
    let mut hidden = vec![false; clusters.len()];
    // Spaces that stay between two words written there.
    let mut spaces: Vec<(usize, f32, f32)> = vec![];
    // When each was drawn, and the blanks that were drawn one after another,
    // all alike but for spaces among them: the first and the last of them.
    let drawn = |c: &Cluster| bases.partition_point(|b| *b < c.ci);
    let mut order: Vec<(usize, usize)> = clusters
        .iter()
        .enumerate()
        .map(|(k, c)| (drawn(c), k))
        .collect();
    order.sort_unstable();
    let mut room: Vec<Option<(usize, usize)>> = vec![None; clusters.len()];
    let mut row: Vec<usize> = vec![];
    let mut sign = None;
    let mut close = |row: &mut Vec<usize>| {
        let own = || row.iter().map(|k| &clusters[*k]);
        let count = |of: fn(&Cluster) -> bool| -> usize {
            own()
                .filter(|c| of(c))
                .map(|c| c.text.chars().count())
                .sum()
        };
        if let (true, Some(first), Some(last)) = (
            count(is_space) >= ROOM || count(|c| is_rule(&c.text)) >= ROOM,
            row.first(),
            row.last(),
        ) {
            let all = Some((drawn(&clusters[*first]), drawn(&clusters[*last])));
            row.iter().for_each(|k| room[*k] = all);
        }
        row.clear();
    };
    let mut before = None;
    for (at, k) in order {
        let c = &clusters[k];
        let own = is_rule(&c.text).then(|| c.text.chars().next()).flatten();
        let other = own.is_some() && sign.is_some() && own != sign;
        if other || before.is_some_and(|b| at - b > 1) {
            close(&mut row);
            sign = None;
        }
        if own.is_some() || is_space(c) {
            row.push(k);
            sign = sign.or(own);
        } else {
            close(&mut row);
            sign = None;
        }
        before = Some(at);
    }
    close(&mut row);
    // What stands before each on the line and after it, those blanks aside.
    let mut after: Vec<Option<usize>> = vec![None; clusters.len()];
    let mut next = None;
    for k in (0..clusters.len()).rev() {
        after[k] = next;
        if room[k].is_none() {
            next = Some(k);
        }
    }
    let mut before: Option<(usize, f32)> = None;
    for (k, c) in clusters.iter().enumerate() {
        let Some((first, last)) = room[k] else {
            let reach = before.map_or(f32::MIN, |(_, reach)| reach);
            before = Some((k, reach.max(c.to)));
            continue;
        };
        // A sign of the row that the text begins or ends on.
        let under = |o: Option<usize>| {
            o.map(|o| &clusters[o]).is_some_and(|o| {
                !is_space(o) && o.to.min(c.to) - o.from.max(c.from) > 0.5 * (c.to - c.from)
            })
        };
        if is_rule(&c.text) && (under(before.map(|(a, _)| a)) || under(after[k])) {
            hidden[k] = true;
            continue;
        }
        let (Some((a, reach)), Some(b)) = (before, after[k]) else {
            continue;
        };
        // Between what was drawn before the blanks and what was drawn after
        // them they are a gap, however close the two stand.
        let (one, other) = (drawn(&clusters[a]), drawn(&clusters[b]));
        let of_one_side = (one < first && other < first) || (one > last && other > last);
        // And under letters that stand as close as those of one text.
        let gap = clusters[b].from - reach;
        hidden[k] = of_one_side && gap <= ONE_TEXT * size;
        // Two words apart keep one of the blanks between them: the pen may
        // have been moved from one to the other with no space drawn.
        let apart = gap > WORDS_APART * size && !is_space(&clusters[a]) && !is_space(&clusters[b]);
        let first = spaces.last().is_none_or(|(_, from, _)| *from != reach);
        if hidden[k] && apart && first {
            spaces.push((k, reach, clusters[b].from));
        }
    }
    for (k, from, to) in spaces {
        hidden[k] = false;
        let (x, adv, text) = (from, to - from, " ".to_string());
        let (size, ci) = (line[k].size, line[k].ci);
        line[k] = Cluster {
            x,
            adv,
            from,
            to,
            size,
            text,
            ci,
        };
    }
    let mut hidden = hidden.into_iter();
    line.retain(|_| !hidden.next().unwrap_or(false));
}

/// Group glyphs into lines, order clusters by position, attach marks, and
/// convert each line to logical order.
const PLACEHOLDER: &str = "\u{FFFD}";

/// Text of a glyph, or the placeholder when the producer gave it none.
///
/// Without the marks that steer its order. Arabic web pages put them beside a
/// price or a Latin name, and a browser keeps them in what it prints, where
/// the letter at that edge stands. What is read here is in order by what is
/// seen; read as a mark of that letter, as a vowel is, one came to stand inside
/// the number ("4,500.00" was "4", the mark, "500.00,"), and turned the two
/// halves round on the page when another word was corrected (L244).
fn glyph_text(g: &PositionedGlyph) -> &str {
    g.text
        .as_deref()
        .filter(|t| !t.is_empty())
        .map_or(PLACEHOLDER, |t| t.trim_matches(is_direction_mark))
}

/// True for a glyph that may be attached cursively to its neighbours: a letter
/// of a joining script, or a glyph nothing identified, read as part of the
/// word it touches.
fn joins_cursively(g: &PositionedGlyph) -> bool {
    use unicode_script::{Script, UnicodeScript};
    match g.text.as_deref().and_then(|t| t.chars().next()) {
        None => true,
        Some(c) => {
            c == '\u{0640}'
                || (c.is_alphabetic()
                    && matches!(
                        c.script(),
                        Script::Arabic | Script::Syriac | Script::Nko | Script::Mandaic
                    ))
        }
    }
}

/// The baseline each glyph of a run is read on, for grouping it into lines.
///
/// Most text is drawn glyph by glyph on its baseline, and a glyph's own `y`
/// is that baseline. Nastaliq is not: cursive attachment sets each word down
/// on the baseline only at its last letter, on the left, and climbs every
/// letter to the right of it higher, to more than an em at the first. Grouped
/// by their own `y`, the tops of the long words fell out of their line (the
/// corpus's Urdu page read "ہ س نستعل ہ" as a line of its own), and with
/// tighter leading they would fall into the line above.
///
/// `run` is one angle's glyphs in content order, each with its position in
/// that angle's frame. Glyphs drawn one after the other whose boxes touch
/// along the baseline are one stretch of pen; within it, left to right, a
/// letter of a joining script that touches the letter on its left, is not
/// below that letter's baseline and climbs no more than a step a letter can,
/// is read on that letter's baseline. Anything else — spaces, digits, Latin
/// raised for a superscript, a cell of a table a gap away — keeps its own.
fn cascade_baselines(run: &[((f32, f32), &PositionedGlyph)]) -> Vec<f32> {
    let mut base: Vec<f32> = run.iter().map(|((_, y), _)| *y).collect();
    let slack = |a: &PositionedGlyph, b: &PositionedGlyph| 0.15 * a.size.max(b.size).max(1.0);
    let touch = |i: usize, j: usize| -> bool {
        let (((ix, _), a), ((jx, _), b)) = (run[i], run[j]);
        let s = slack(a, b);
        a.advance > 0.0 && b.advance > 0.0 && ix <= jx + b.advance + s && jx <= ix + a.advance + s
    };
    let mut start = 0;
    while start < run.len() {
        let mut end = start + 1;
        while end < run.len() && touch(end - 1, end) {
            end += 1;
        }
        let mut stretch: Vec<usize> = (start..end).collect();
        stretch.sort_by(|a, b| run[*a].0 .0.total_cmp(&run[*b].0 .0));
        for w in stretch.windows(2) {
            let (left, right) = (w[0], w[1]);
            let (((lx, ly), l), ((rx, ry), r)) = (run[left], run[right]);
            let size = l.size.max(r.size).max(1.0);
            let climbs = l.font == r.font
                && (l.size - r.size).abs() <= 0.1 * size
                && joins_cursively(l)
                && joins_cursively(r)
                && rx <= lx + l.advance + slack(l, r)
                && (ry - ly).abs() <= size
                && ry <= base[left] + 0.25 * size
                && ry >= base[left] - 2.0 * size;
            if climbs {
                base[right] = base[left];
            }
        }
        start = end;
    }
    base
}

/// The raised figures looked past for the letter a lowered one stands beside.
const MAX_FIGURES_OVER: usize = 4;

/// Reads a small glyph lowered beside a letter on that letter's baseline,
/// in `base` (see `cascade_baselines`; `run` is the same).
///
/// A line is gathered from the top of the page down, so a raised 2 is its
/// first glyph and a lowered one its last; on a line with both ("350 m² of
/// H₂O") they are further apart than a line is allowed to be, and the
/// lowered one was a line of its own. It is one of this line's when it is
/// clearly smaller than the letter drawn just before or after it, touches
/// it, and is lowered by no more than half that letter's size; the figures
/// after it ("C₁₂") go with it. Small print under a word is lower than that.
///
/// Returns the size each glyph is read at: its letter's, for a lowered one.
fn lowered_baselines(run: &[((f32, f32), &PositionedGlyph)], base: &mut [f32]) -> Vec<f32> {
    let mut sizes: Vec<f32> = run.iter().map(|(_, g)| g.size).collect();
    // The letter each lowered glyph was found beside, for the ones after it.
    let mut beside: Vec<Option<usize>> = vec![None; run.len()];
    let mut settle = |i: usize, j: usize| {
        let ((ix, iy), glyph) = run[i];
        let letter = beside[j].unwrap_or(j);
        let ((jx, _), next) = run[j];
        let ((_, ly), big) = run[letter];
        let slack = 0.15 * big.size.max(1.0);
        let drop = iy - ly;
        if beside[i].is_none()
            && glyph.size <= 0.85 * big.size
            && (letter == j || (glyph.size - next.size).abs() <= 0.1 * next.size)
            && drop > 0.0
            && drop <= 0.5 * big.size
            && ix <= jx + next.advance + slack
            && jx <= ix + glyph.advance + slack
        {
            beside[i] = Some(letter);
        }
    };
    for i in 1..run.len() {
        settle(i, i - 1);
        // TeX draws the raised figures first and the lowered ones after
        // them, back at the letter's edge (SO₄²⁻, row H31).
        let figure = run[i].1.size;
        let like = |k: &usize| (run[*k].1.size - figure).abs() <= 0.1 * figure;
        let raised = (0..i).rev().take(MAX_FIGURES_OVER).take_while(like).count();
        if raised > 0 && raised < i {
            let letter = i - 1 - raised;
            let ((lx, _), big) = run[letter];
            if run[i].0 .0 >= lx + 0.5 * big.advance {
                settle(i, letter);
            }
        }
    }
    for i in (1..run.len()).rev() {
        settle(i - 1, i);
    }
    for (i, letter) in beside.iter().enumerate() {
        if let Some(letter) = letter {
            base[i] = base[*letter];
            sizes[i] = run[*letter].1.size;
        }
    }
    sizes
}

/// Takes a small line out of the large one it was gathered into.
///
/// A large line takes in what stands within half its height, and a caption
/// set close under a heading was read into it letter by letter ("Adraftn for
/// nthe uboaard", row H27). Small letters off the large ones' baseline that
/// stand under or over them are a line of their own; a raised or lowered
/// figure stands beside its letter, and stays.
fn small_lines_apart<'a>(
    lines: Vec<Line<'a>>,
    frame: &dyn Fn(&PositionedGlyph) -> (f32, f32),
) -> Vec<Line<'a>> {
    let mut out: Vec<Line> = Vec::with_capacity(lines.len());
    // Lines whose large letters were in another's hands: their baselines.
    let mut freed: Vec<usize> = Vec::new();
    for (y, size, glyphs) in lines {
        let large = glyphs.iter().map(|(_, g)| g.size).fold(0.0, f32::max);
        let is_large = |g: &PositionedGlyph| g.size > 0.85 * large;
        if glyphs.iter().all(|(_, g)| is_large(g)) {
            out.push((y, size, glyphs));
            continue;
        }
        let blank = |g: &PositionedGlyph| glyph_text(g).trim().is_empty();
        let mut levels: Vec<f32> = Vec::new();
        // What the large letters cover along the line, without overlaps.
        let mut covers: Vec<(f32, f32)> = Vec::new();
        for (_, g) in glyphs.iter().filter(|(_, g)| is_large(g) && !blank(g)) {
            let (x, y) = frame(g);
            levels.push(y);
            covers.push((x, x + g.advance.max(0.0)));
        }
        levels.sort_by(f32::total_cmp);
        let Some(&level) = levels.get(levels.len() / 2) else {
            out.push((y, size, glyphs));
            continue;
        };
        covers.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut apart: Vec<(f32, f32)> = Vec::with_capacity(covers.len());
        for (from, to) in covers {
            match apart.last_mut() {
                Some(last) if from <= last.1 => last.1 = last.1.max(to),
                _ => apart.push((from, to)),
            }
        }
        // How much of the line they cover up to the start of each, and so of
        // any stretch of it: adding them up for each letter took a page of
        // very many letters a minute.
        let mut sum = 0.0;
        let before: Vec<f32> = std::iter::once(0.0)
            .chain(apart.iter().map(|c| {
                sum += c.1 - c.0;
                sum
            }))
            .collect();
        let up_to = |x: f32| -> f32 {
            let at = apart.partition_point(|c| c.0 < x);
            match at.checked_sub(1) {
                Some(last) => before[last] + x.min(apart[last].1) - apart[last].0,
                None => 0.0,
            }
        };
        let covered = |from: f32, to: f32| up_to(to) - up_to(from);
        let (mut stay, mut small): (LineGlyphs, LineGlyphs) = glyphs
            .into_iter()
            .partition(|(_, g)| is_large(g) || (frame(g).1 - level).abs() <= 0.1 * large);
        small.sort_by(|a, b| frame(a.1).1.total_cmp(&frame(b.1).1));
        let mut split = false;
        let mut rest = &small[..];
        while let Some((_, first)) = rest.first() {
            // The small letters of one baseline, along it.
            let (top, height) = (frame(first).1, first.size);
            let end = rest.partition_point(|(_, g)| frame(g).1 - top <= 0.3 * height);
            let (one_level, below) = rest.split_at(end.max(1));
            rest = below;
            let mut level: LineGlyphs = one_level.to_vec();
            level.sort_by(|a, b| frame(a.1).0.total_cmp(&frame(b.1).0));
            let ends = |g: &PositionedGlyph| {
                let x = frame(g).0;
                (x, x + g.advance.max(0.0))
            };
            let mut stretches: Vec<LineGlyphs> = Vec::new();
            let mut reached = f32::NEG_INFINITY;
            for one in level {
                let (from, to) = ends(one.1);
                match stretches.last_mut() {
                    Some(last) if from - reached <= height => last.push(one),
                    _ => stretches.push(vec![one]),
                }
                reached = reached.max(to);
            }
            let stands_under = |stretch: &LineGlyphs| {
                let letters = stretch.iter().filter(|(_, g)| !blank(g) && g.advance > 0.0);
                let (mut all, mut under) = (0, 0);
                for (_, g) in letters {
                    let (from, to) = ends(g);
                    all += 1;
                    under += usize::from(covered(from, to) > 0.6 * (to - from));
                }
                under >= 2 || (under == 1 && all == 1)
            };
            // One that touches a large letter is that letter's.
            let beside = |stretch: &LineGlyphs| {
                let from = stretch
                    .iter()
                    .map(|(_, g)| ends(g).0)
                    .fold(f32::MAX, f32::min);
                let to = stretch
                    .iter()
                    .map(|(_, g)| ends(g).1)
                    .fold(f32::MIN, f32::max);
                covered(from - 0.15 * large, to + 0.15 * large) > 1e-3 * large
            };
            if !stretches.iter().any(stands_under) {
                stay.extend(stretches.into_iter().flatten());
                continue;
            }
            split = true;
            let (own, theirs): (Vec<LineGlyphs>, Vec<LineGlyphs>) = stretches
                .into_iter()
                .partition(|stretch| stands_under(stretch) || !beside(stretch));
            stay.extend(theirs.into_iter().flatten());
            out.push((top, height, own.into_iter().flatten().collect()));
        }
        if split {
            freed.push(out.len());
            out.push((level, large, stay));
        } else {
            out.push((y, size, stay));
        }
    }
    // The rest of a freed line's words, which the small line had kept it from.
    for at in freed {
        let (level, large, _) = out[at];
        for other in [at.wrapping_sub(1), at + 1] {
            let same = out
                .get(other)
                .is_some_and(|o| (o.0 - level).abs() <= 0.1 * large);
            if same {
                let more = std::mem::take(&mut out[other].2);
                out[at].2.extend(more);
            }
        }
    }
    out.retain(|line| !line.2.is_empty());
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out
}

/// How many lines beside a large first letter are looked at: a letter ten
/// lines tall is rare, and a page of nothing but large letters is not read
/// again for each.
const MAX_LINES_BESIDE: usize = 12;
/// How many times as large as the lines beside it a first letter is at least.
const FIRST_LETTER: f32 = 1.8;

fn is_one_letter(text: &str) -> bool {
    let mut chars = text.chars();
    matches!((chars.next(), chars.next()), (Some(c), None) if c.is_alphabetic())
}

/// Puts a large first letter with the first of the lines it stands beside.
///
/// Its foot is on the last of them, or near it, and it was read into that
/// one or as a line of its own ("nce the lease … Oand receives", row H31).
/// A first letter is one letter, the leftmost of its line, at least 1.8
/// times as large as the lines beside it, which begin right after it. Only
/// for letters that do not join: the first of an Arabic word is not set so.
fn first_letters_first(lines: &mut Vec<Line>, frame: &dyn Fn(&PositionedGlyph) -> (f32, f32)) {
    /// Where the words of a line begin and how large they are, without `but`.
    fn start(
        glyphs: &LineGlyphs,
        but: usize,
        frame: &dyn Fn(&PositionedGlyph) -> (f32, f32),
    ) -> Option<(f32, f32)> {
        glyphs
            .iter()
            .filter(|(ci, g)| *ci != but && !glyph_text(g).trim().is_empty())
            .map(|(_, g)| (frame(g).0, g.size))
            .reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)))
    }
    let mut moved = false;
    for i in 1..lines.len() {
        let letter = lines[i]
            .2
            .iter()
            .copied()
            .filter(|(_, g)| !glyph_text(g).trim().is_empty())
            .min_by(|a, b| frame(a.1).0.total_cmp(&frame(b.1).0));
        let Some((ci, letter)) = letter else { continue };
        if !is_one_letter(glyph_text(letter)) || joins_cursively(letter) {
            continue;
        }
        let (x, foot) = frame(letter);
        let end = x + letter.advance.max(0.0);
        let small = |size: f32| letter.size >= FIRST_LETTER * size;
        let follows =
            |from: f32| from >= end - 0.1 * letter.size && from <= end + 0.35 * letter.size;
        let own = start(&lines[i].2, ci, frame);
        if own.is_some_and(|(from, size)| !small(size) || !follows(from)) {
            continue;
        }
        let mut first = None;
        for j in (i.saturating_sub(MAX_LINES_BESIDE)..i).rev() {
            // A capital is about 0.7 of its size tall.
            if lines[j].0 <= foot - 0.75 * letter.size {
                break;
            }
            match start(&lines[j].2, ci, frame) {
                Some((from, size)) if small(size) && follows(from) => first = Some(j),
                // A word over or under the letter: it is no first letter.
                Some((from, _)) if from < end => {
                    first = None;
                    break;
                }
                _ => {}
            }
        }
        if let Some(j) = first {
            lines[i].2.retain(|(at, _)| *at != ci);
            lines[j].2.push((ci, letter));
            // What is left is as tall as its own letters.
            if let Some((_, size)) = own {
                lines[i].1 = size;
            }
            moved = true;
        }
    }
    if moved {
        lines.retain(|line| !line.2.is_empty());
    }
}

/// Puts figures that stand over each other after a letter in the order they
/// are said, the lowered ones first: SO₄²⁻ has its 4 and its 2 at the same
/// place along the line, and was read "SO24-" (row H31). `v` is a line in
/// visual order.
fn stacked_figures_in_order(v: &mut LineGlyphs, frame: &dyn Fn(&PositionedGlyph) -> (f32, f32)) {
    let mut i = 1;
    while i < v.len() {
        let letter = v[i - 1].1;
        let (_, level) = frame(letter);
        // Below its letter's baseline (1), above it (-1), or neither.
        let side = |g: &PositionedGlyph| -> i32 {
            let off = frame(g).1 - level;
            if g.size > 0.85 * letter.size || off.abs() < 0.08 * letter.size {
                0
            } else {
                off.signum() as i32
            }
        };
        let mut end = i;
        while end < v.len() && side(v[end].1) != 0 {
            end += 1;
        }
        let reach = |which: i32| {
            v[i..end]
                .iter()
                .filter(|(_, g)| side(g) == which)
                .map(|(_, g)| (frame(g).0, frame(g).0 + g.advance.max(0.0)))
                .reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)))
        };
        if let (Some(low), Some(high)) = (reach(1), reach(-1)) {
            let over = low.1.min(high.1) - low.0.max(high.0);
            if over > 0.5 * (low.1 - low.0).min(high.1 - high.0) {
                let (lowered, raised): (LineGlyphs, LineGlyphs) =
                    v[i..end].iter().partition(|(_, g)| side(g) == 1);
                v.splice(i..end, lowered.into_iter().chain(raised));
            }
        }
        i = end.max(i) + 1;
    }
}

/// Where each glyph of a line stands along it, for putting the line in
/// visual order: its own position along the baseline, except where the order
/// it was drawn in says otherwise by a kerning slip.
///
/// A font may kern a narrow letter in under its neighbour: Amiri draws the
/// alef of كتابا to the taa's left, yet puts its origin a third of a point to
/// the taa's right, and read by origin the word came back "كاتبا". Producers
/// draw a stretch of pen in one direction — visual order, left to right, or
/// logical, right to left — so a glyph that steps back against that
/// direction by less than half the narrower advance was drawn after its
/// neighbour on purpose, and is put just after it. A whole glyph back is a
/// real change of direction (a number drawn forwards in a line drawn
/// backwards) and is left alone.
///
/// `drawn` is the line's glyphs in content order: content index, position
/// along the baseline, advance, size. `consecutive` says whether two content
/// indices follow each other among all the page's letters.
fn reading_keys(
    drawn: &[(usize, f32, f32, f32)],
    consecutive: &dyn Fn(usize, usize) -> bool,
) -> Vec<f32> {
    let mut keys: Vec<f32> = drawn.iter().map(|g| g.1).collect();
    let touch = |a: &(usize, f32, f32, f32), b: &(usize, f32, f32, f32)| {
        let slack = 0.15 * a.3.max(b.3).max(1.0);
        a.2 > 0.0 && b.2 > 0.0 && a.1 <= b.1 + b.2 + slack && b.1 <= a.1 + a.2 + slack
    };
    let mut start = 0;
    while start < drawn.len() {
        let mut end = start + 1;
        while end < drawn.len()
            && consecutive(drawn[end - 1].0, drawn[end].0)
            && touch(&drawn[end - 1], &drawn[end])
        {
            end += 1;
        }
        let run = &drawn[start..end];
        let size = run.iter().map(|g| g.3).fold(1.0, f32::max);
        let span = run[run.len() - 1].1 - run[0].1;
        // Only a stretch long enough to have a direction has one.
        if run.len() >= 3 && span.abs() >= 0.5 * size {
            let d = span.signum();
            for i in start + 1..end {
                let back = (keys[i - 1] - drawn[i].1) * d;
                let narrower = drawn[i - 1].2.min(drawn[i].2);
                if back > 0.0 && back <= 0.5 * narrower && back <= 0.2 * size {
                    keys[i] = keys[i - 1] + d * 1e-3;
                }
            }
        }
        start = end;
    }
    keys
}

pub fn reconstruct_lines(glyphs: &[PositionedGlyph]) -> Vec<TextLine> {
    lines_and_glyphs(glyphs)
        .into_iter()
        .map(|(line, _)| line)
        .collect()
}

/// [`reconstruct_lines`], with the glyphs each line is read from: their
/// indices in `glyphs`, spaces and marks among them.
pub fn lines_and_glyphs(glyphs: &[PositionedGlyph]) -> Vec<(TextLine, Vec<usize>)> {
    lines_beside(glyphs, &[])
}

/// The same where the page has more words, those of `apart`, which are read by
/// themselves: a number with no words on its line runs as those beside it do.
pub fn lines_beside(
    glyphs: &[PositionedGlyph],
    apart: &[PositionedGlyph],
) -> Vec<(TextLine, Vec<usize>)> {
    // The slice is in CONTENT order, which carries information geometry does not:
    // a shaper emits a mark immediately next to the base it belongs to (before it
    // for right-to-left runs, after it for left-to-right ones) and positions it at
    // that base's pen origin. Attaching by box containment instead gets marks wrong
    // whenever the offset pushes them just outside their base's advance box.
    let indexed: Vec<(usize, &PositionedGlyph)> = glyphs
        .iter()
        .enumerate()
        .filter(|(_, g)| g.size > 0.0)
        .collect();
    if indexed.is_empty() {
        return vec![];
    }
    let is_mark = |g: &PositionedGlyph| {
        glyph_text(g)
            .chars()
            .next()
            // One that says nothing goes with the letter it stands at, so that
            // it is taken out with it.
            .is_none_or(crate::normalize::is_mark_or_control)
    };
    // Glyphs are grouped per baseline angle, each in its own frame, so a rotated
    // sidebar (real documents put them beside the text) never joins a horizontal
    // paragraph and stretches its box. A sixteenth of a turn is fine enough:
    // text is almost always axis-aligned or at a deliberate slant.
    const SECTOR: f32 = std::f32::consts::TAU / 16.0;
    let bucket = |a: f32| (a / SECTOR).round() as i32;
    // Position along and across the baseline of a run at angle `a`, in that
    // run's own frame: x grows in reading order along the baseline, y grows down
    // the page as the run sees it. `a` is y-up (the renderer negates it) while
    // these coordinates are y-down, so the rotation is by +a. It used to be by
    // -a, which mirrored every rotated run: a sidebar read "cilbuP" for "Public".
    // For horizontal text (a = 0) this is the identity, so nothing else moves.
    let frame = |g: &PositionedGlyph, a: f32| -> (f32, f32) {
        let (s, c) = a.sin_cos();
        (g.x * c - g.y * s, g.x * s + g.y * c)
    };
    let mut angles: Vec<i32> = indexed.iter().map(|(_, g)| bucket(g.angle)).collect();
    angles.sort_unstable();
    angles.dedup();

    // 1. lines from base glyphs, in reading order down each run's own axis
    let mut lines: Vec<Line> = vec![];
    // the angle of each line, parallel to `lines`
    let mut line_angles: Vec<f32> = vec![];
    let mut marks: LineGlyphs = vec![];
    for b in angles {
        // The frame turns by the run's own slant — the median of its glyphs'
        // — not the sector's middle: a crooked scan's text layer, turned with
        // it, keeps its lines apart only along its real slant. Within half a
        // degree of the middle the middle is kept, so straight text, and
        // text turned by a whole quarter, read exactly as they always have.
        let middle = b as f32 * SECTOR;
        let mut slants: Vec<f32> = indexed
            .iter()
            .filter(|(_, g)| bucket(g.angle) == b)
            .map(|(_, g)| g.angle)
            .collect();
        slants.sort_by(f32::total_cmp);
        let slant = slants.get(slants.len() / 2).copied().unwrap_or(middle);
        let angle = if (slant - middle).abs() < 0.5f32.to_radians() {
            middle
        } else {
            slant
        };
        let by_position = |a: &(f32, f32), b: &(f32, f32)| {
            a.1.partial_cmp(&b.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
        };
        let (mut angle_marks, bases): (LineGlyphs, LineGlyphs) = indexed
            .iter()
            .copied()
            .filter(|(_, g)| bucket(g.angle) == b)
            .partition(|(_, g)| is_mark(g));
        angle_marks.sort_by(|a, b| by_position(&frame(a.1, angle), &frame(b.1, angle)));
        marks.extend(angle_marks);
        // Bases go down the page by the baseline they are read on, which is
        // their own `y` except in a cascade (see `cascade_baselines`).
        let framed: Vec<((f32, f32), &PositionedGlyph)> =
            bases.iter().map(|(_, g)| (frame(g, angle), *g)).collect();
        let mut baselines = cascade_baselines(&framed);
        let sizes = lowered_baselines(&framed, &mut baselines);
        let mut sorted: Vec<(usize, &PositionedGlyph, (f32, f32), f32)> = bases
            .iter()
            .zip(&framed)
            .zip(baselines.into_iter().zip(sizes))
            .map(|(((ci, g), ((x, _), _)), (y, read))| (*ci, *g, (*x, y), read))
            .collect();
        sorted.sort_by(|a, b| by_position(&a.2, &b.2));
        // A new angle never continues the previous angle's last line: the two
        // `y`s are measured in different frames and only coincide by accident.
        let first_line_of_angle = lines.len();
        for (ci, g, (_, gy), read) in sorted {
            let continuing = lines.len() > first_line_of_angle;
            match lines.last_mut() {
                Some((y, size, v))
                    if continuing && (gy - *y).abs() <= 0.55 * size.max(read).max(1.0) =>
                {
                    v.push((ci, g))
                }
                _ => {
                    lines.push((gy, g.size, vec![(ci, g)]));
                    line_angles.push(angle);
                }
            }
        }
        let gathered = lines.split_off(first_line_of_angle);
        let mut gathered = small_lines_apart(gathered, &|g| frame(g, angle));
        first_letters_first(&mut gathered, &|g| frame(g, angle));
        lines.extend(gathered);
        line_angles.resize(lines.len(), angle);
    }
    // Along each line's own baseline. Screen x only works for horizontal text:
    // every glyph of a vertical line has the same one.
    for ((_, _, v), angle) in lines.iter_mut().zip(&line_angles) {
        v.sort_by(|a, b| {
            frame(a.1, *angle)
                .0
                .partial_cmp(&frame(b.1, *angle).0)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }
    // Then by where each glyph stands in the order it was drawn in, where
    // that differs from its origin by a kerning slip (see `reading_keys`).
    let mut all_bases: Vec<usize> = lines
        .iter()
        .flat_map(|(_, _, v)| v.iter().map(|(ci, _)| *ci))
        .collect();
    all_bases.sort_unstable();
    let consecutive = |a: usize, b: usize| {
        let next = all_bases.partition_point(|c| *c <= a);
        all_bases.get(next) == Some(&b)
    };
    for ((_, _, v), angle) in lines.iter_mut().zip(&line_angles) {
        let mut drawn: Vec<usize> = (0..v.len()).collect();
        drawn.sort_by_key(|i| v[*i].0);
        let along: Vec<(usize, f32, f32, f32)> = drawn
            .iter()
            .map(|i| {
                let (ci, g) = v[*i];
                (ci, frame(g, *angle).0, g.advance, g.size)
            })
            .collect();
        let keys = reading_keys(&along, &consecutive);
        let mut key_of = vec![0f32; v.len()];
        for (k, i) in drawn.into_iter().enumerate() {
            key_of[i] = keys[k];
        }
        let mut order: Vec<usize> = (0..v.len()).collect();
        order.sort_by(|a, b| {
            key_of[*a]
                .partial_cmp(&key_of[*b])
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        *v = order.into_iter().map(|i| v[i]).collect();
        stacked_figures_in_order(v, &|g| frame(g, *angle));
    }

    // 2. attach marks: the owning base is content-adjacent and shares the mark's pen origin
    let mut where_base: std::collections::HashMap<usize, (usize, usize)> = Default::default();
    for (li, (_, _, v)) in lines.iter().enumerate() {
        for (pos, (ci, _)) in v.iter().enumerate() {
            where_base.insert(*ci, (li, pos));
        }
    }
    let mut base_indices: Vec<usize> = where_base.keys().copied().collect();
    base_indices.sort_unstable();
    let mut attached: Vec<LineGlyphs> = vec![vec![]; lines.len()];
    let mut marks_of: Vec<Vec<usize>> = vec![vec![]; lines.len()];
    for (ci, m) in marks {
        let after = base_indices.partition_point(|b| *b < ci);
        let candidates: Vec<usize> = [
            after.checked_sub(1).map(|i| base_indices[i]),
            base_indices.get(after).copied(),
        ]
        .into_iter()
        .flatten()
        .collect();
        let is_space = |bi: &usize| -> bool {
            let (li, pos) = where_base[bi];
            glyph_text(lines[li].2[pos].1).trim().is_empty()
        };
        // Near the line's baseline, or near the letter's own: a cascade lifts
        // a letter an em and more above its line, and its marks with it.
        let on_same_line = |bi: &usize| -> bool {
            let (li, pos) = where_base[bi];
            let a = line_angles[li];
            let reach = 0.8 * lines[li].1.max(m.size).max(1.0);
            let my = frame(m, a).1;
            (lines[li].0 - my).abs() <= reach
                || (frame(lines[li].2[pos].1, a).1 - my).abs() <= reach
        };
        // a combining mark belongs to a letter, never to a space
        let chosen = candidates
            .iter()
            .filter(|bi| on_same_line(bi) && !is_space(bi))
            .min_by(|a, b| {
                let dx = |bi: &usize| {
                    let (li, pos) = where_base[bi];
                    let a = line_angles[li];
                    (frame(lines[li].2[pos].1, a).0 - frame(m, a).0).abs()
                };
                dx(a)
                    .partial_cmp(&dx(b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .copied()
            // nothing content-adjacent on this line: fall back to the nearest base centre
            .or_else(|| {
                let li = lines
                    .iter()
                    .enumerate()
                    .min_by(|(ai, a), (bi, b)| {
                        let da = (a.0 - frame(m, line_angles[*ai]).1).abs();
                        let db = (b.0 - frame(m, line_angles[*bi]).1).abs();
                        da.partial_cmp(&db).unwrap()
                    })?
                    .0;
                // Along that line, which on a turned page is not the page's x.
                let middle = |g: &PositionedGlyph| frame(g, line_angles[li]).0 + g.advance / 2.0;
                let mc = middle(m);
                lines[li]
                    .2
                    .iter()
                    .min_by(|a, b| {
                        (middle(a.1) - mc)
                            .abs()
                            .total_cmp(&(middle(b.1) - mc).abs())
                    })
                    .map(|(ci, _)| *ci)
            });
        if let Some(bi) = chosen {
            let (li, pos) = where_base[&bi];
            attached[li].push((pos, m));
            marks_of[li].push(ci);
        }
    }

    let widths = space_widths(glyphs);
    let mut rows: Vec<Row> = vec![];
    for (li, ((y, size, bases), angle)) in lines.into_iter().zip(line_angles).enumerate() {
        let mut clusters: Vec<Cluster> = bases
            .iter()
            .map(|(ci, g)| {
                // along the baseline, so word gaps are measured the way the run reads
                let x = frame(g, angle).0;
                Cluster {
                    x,
                    adv: g.advance,
                    from: x,
                    to: x + g.advance,
                    size: g.size,
                    text: glyph_text(g).to_string(),
                    ci: *ci,
                }
            })
            .collect();
        for (pos, m) in &attached[li] {
            if let Some(c) = clusters.get_mut(*pos) {
                if m.advance > 0.0 {
                    let x = frame(m, angle).0;
                    c.from = c.from.min(x);
                    c.to = c.to.max(x + m.advance);
                }
                let t = glyph_text(m);
                let first = t.chars().next().unwrap_or('\0');
                let dot =
                    t.chars().count() == 1 && matches!(first, '\u{0307}' | '\u{0308}' | '\u{20DB}');
                if !dot {
                    c.text.push_str(t);
                    continue;
                }
                // recovered dot glyphs sit clearly above or below their letter's baseline (y grows
                // downwards), which a cascade may have lifted off the line's; a blob on the
                // baseline is a small letter form, not a dot
                let base_y = bases.get(*pos).map(|(_, b)| frame(b, angle).1).unwrap_or(y);
                let dy = frame(m, angle).1 - base_y;
                if dy.abs() < 0.08 * size {
                    c.text.push('\u{FFFD}');
                } else if dy > 0.0 {
                    c.text.push(match first {
                        '\u{0307}' => '\u{0323}',
                        '\u{0308}' => '\u{0324}',
                        _ => '\u{20E8}',
                    });
                } else {
                    c.text.push(first);
                }
            }
        }
        for c in clusters.iter_mut() {
            c.text = recompose_dots(&c.text);
        }
        drop_blanks_under_letters(&mut clusters, &all_bases, size);
        // 3. visual string with spaces on gaps
        let median_adv = {
            let mut a: Vec<f32> = clusters
                .iter()
                .map(|c| c.adv)
                .filter(|a| *a > 0.0)
                .collect();
            a.sort_by(|x, y| x.partial_cmp(y).unwrap());
            a.get(a.len() / 2).copied().unwrap_or(size * 0.5)
        };
        // Lines that carry explicit space glyphs only get extra spaces on wide gaps (cells,
        // columns); lines without any get them on word-sized gaps. Advances may be off when
        // the producer positioned glyphs with metrics of another font instance.
        let has_space_glyphs = clusters
            .iter()
            .any(|c| c.text.trim().is_empty() && !c.text.is_empty());
        // A gap beside small words is measured by their size, not by that of
        // the large ones on their line ("1,250 SAR per month", row H27).
        let least_gap = |a: f32, b: f32| {
            let own = if has_space_glyphs {
                0.7 * a.min(b)
            } else {
                0.25 * a.max(b)
            };
            own.min(if has_space_glyphs { 0.7 } else { 0.25 } * size)
                .max(0.25)
        };
        let mut visual: Vec<String> = vec![];
        let mut by: Vec<By> = vec![];
        // Where each entry of `visual` was drawn, along the baseline: a
        // cluster its own advance, an inserted space the gap it stands for.
        let mut drawn: Vec<(f32, f32)> = vec![];
        let mut prev_end: Option<(f32, f32)> = None;
        let largest = clusters.iter().map(|c| c.size).fold(0.0, f32::max);
        // A raised figure over a longer lowered one ends before it does: what
        // follows them is measured from the longer.
        let over_a_longer = |before: f32, reach: f32, c: &Cluster| {
            before == c.size && c.size <= 0.85 * largest && c.x < reach - 0.5 * c.adv
        };
        for k in 1..clusters.len() {
            let (before, c) = (&clusters[k - 1], &clusters[k]);
            if over_a_longer(before.size, before.to, c) {
                clusters[k].to = before.to.max(c.to);
            }
        }
        // A space the pen did not move past is no gap between words: Word
        // draws some with the next letter on top of them, or hangs a
        // paragraph's last one over its full stop, and read on whichever side
        // they sort to they split a word. What says so is the glyph drawn
        // just after the space: it starts where the space starts (or, drawn
        // leftwards, ends where it ends), and covers it. A letter drawn
        // before a space may overhang it by its kerning (Amiri's ك in the
        // editor's own text), and a later run may overlap it (a number set
        // in another font): neither moved the pen back, and the space stays.
        let at: std::collections::HashMap<usize, usize> = clusters
            .iter()
            .enumerate()
            .map(|(k, c)| (c.ci, k))
            .collect();
        let pen_stayed = |c: &Cluster| -> bool {
            let after = all_bases.partition_point(|b| *b <= c.ci);
            let Some(o) = all_bases
                .get(after)
                .and_then(|ci| at.get(ci))
                .map(|k| &clusters[*k])
            else {
                return false;
            };
            let same_place = 0.25 * c.adv;
            !is_space(o)
                && o.adv > 0.0
                && c.adv > 0.0
                && ((o.x - c.x).abs() <= same_place
                    || ((o.x + o.adv) - (c.x + c.adv)).abs() <= same_place)
                && (c.x + c.adv).min(o.x + o.adv) - c.x.max(o.x) >= 0.8 * c.adv
        };
        let shown: Vec<&Cluster> = clusters
            .iter()
            .filter(|c| !(is_space(c) && pen_stayed(c)))
            .collect();
        let left_out = spaces_left_out(&shown, &widths);
        for (c, left_out) in shown.into_iter().zip(left_out) {
            if let Some((pe, before)) = prev_end {
                let gap = c.x - pe;
                if (gap > least_gap(before, c.size) || left_out)
                    && !visual.last().map(|t| t.ends_with(' ')).unwrap_or(true)
                    && !c.text.starts_with(' ')
                {
                    visual.push(" ".to_string());
                    by.push(By::default());
                    drawn.push((pe, c.x));
                }
            }
            visual.push(fold_presentation_forms(&c.text));
            let glyph = glyphs.get(c.ci);
            by.push(By {
                font: glyph.map(|g| g.font),
                typed: glyph.is_some_and(|g| g.typed),
                told: glyph.and_then(|g| g.told),
            });
            let end = c.x + if c.adv > 0.0 { c.adv } else { median_adv };
            drawn.push((c.x, end));
            let reached = match prev_end {
                Some((pe, before)) if over_a_longer(before, pe, c) => pe.max(end),
                _ => end,
            };
            prev_end = Some((reached, c.size));
        }
        let x0 = clusters.first().map(|c| c.x).unwrap_or(0.0);
        let x1 = clusters
            .last()
            .map(|c| c.x + c.adv.max(median_adv))
            .unwrap_or(x0);
        // Horizontal lines keep exactly the box they always had. A rotated line
        // reports where it sits on the page, which is what hit-testing and the
        // text layer need, rather than coordinates in its own frame.
        let bounds = if angle == 0.0 {
            (x0, y - size, x1 - x0, size * 1.2)
        } else {
            let xs = bases.iter().map(|(_, g)| g.x);
            let ys = bases.iter().map(|(_, g)| g.y);
            let (min_x, max_x) =
                xs.fold((f32::MAX, f32::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)));
            let (min_y, max_y) =
                ys.fold((f32::MAX, f32::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)));
            (
                min_x - size,
                min_y - size,
                max_x - min_x + 2.0 * size,
                max_y - min_y + 2.0 * size,
            )
        };
        let mut members: Vec<usize> = bases.iter().map(|(ci, _)| *ci).collect();
        members.append(&mut marks_of[li]);
        rows.push(Row {
            visual,
            by,
            drawn,
            y,
            size,
            angle,
            bounds,
            members,
        });
    }

    // 4. each line in the order it is read, which its neighbours have a say in
    let seen: Vec<Seen> = rows.iter().map(Row::seen).collect();
    let found = ways(&seen, &Apart::of(apart));
    let mut out = vec![];
    let (mut signed, mut marked) = (vec![], vec![]);
    for (row, way) in rows.into_iter().zip(found) {
        let mut line = in_order(&row.visual, &way);
        let Row {
            by, drawn, bounds, ..
        } = row;
        // One that is as it was typed is not to be turned round.
        let sure = |said: &Said| by.get(said.src).is_some_and(|by| by.is_sure(said));
        for said in line.iter_mut().flatten() {
            if said.turned && sure(said) {
                (said.c, said.turned) = (mirror_bracket(said.c), false);
                marked.extend(by.get(said.src).and_then(|by| by.font));
            }
        }
        let sign = (line.iter().flatten().any(|said| said.turned)).then(|| line.clone());
        for part in &mut line {
            unswap_brackets(part, sure);
        }
        let (text, spans) = finish_line(&mapped(&line.concat()), &drawn);
        if text.is_empty() || text.chars().all(|c| c == '\u{FFFD}') {
            continue;
        }
        signed.extend(sign.map(|line| Signed {
            number: out.len(),
            line,
            drawn,
            by,
        }));
        // Boxes along a turned baseline are in the run's own frame, not the
        // page's: a turned line reports them with that frame.
        let (spans, turned) = if row.angle == 0.0 {
            (spans, None)
        } else {
            let turned = Turned {
                angle: row.angle,
                baseline: row.y,
                size: row.size,
                spans,
            };
            (vec![], Some(turned))
        };
        out.push((
            TextLine {
                text,
                x: bounds.0,
                y: bounds.1,
                width: bounds.2,
                height: bounds.3,
                direction: way.direction,
                spans,
                turned,
            },
            row.members,
        ));
    }
    name_signs(&mut out, signed, marked);
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn brackets_come_out_facing_each_other_whichever_way_the_writer_mapped_them() {
        for visual in ["(FCFS) ينف معد", ")FCFS( ينف معد"] {
            let clusters: Vec<String> = visual.chars().map(|c| c.to_string()).collect();
            let (text, _) = super::clusters_to_logical(&clusters);
            assert!(text.contains("(FCFS)"), "{visual:?} read as {text:?}");
        }
        // Brackets that already pair are left alone, a lone one too.
        let (text, _) =
            super::clusters_to_logical(&["1".into(), ")".into(), " ".into(), "a".into()]);
        assert_eq!(text, "1) a");
    }

    #[test]
    fn a_text_says_on_which_side_of_its_numbers_their_signs_stand() {
        for (seen, side) in [
            ("مويلا %18 ةبسن", super::Signs::Left),
            ("مويلا 18% ةبسن", super::Signs::Right),
            ("مويلا 18 ةبسن", super::Signs::Right),
        ] {
            let lines = reconstruct_lines(&glyphs_from_visual(seen, 100.0));
            let sign = if seen.contains('%') { "%" } else { "" };
            assert_eq!(lines[0].text, format!("نسبة 18{sign} اليوم"));
            assert_eq!(super::TextLine::signs(&lines), side, "{seen}");
        }
    }

    /// Lines down a page as they are seen, each sign drawn in `font` and named
    /// as `named` says, which is given what is seen.
    fn page_of(lines: &[&str], font: u32, named: fn(char) -> char) -> Vec<PositionedGlyph> {
        let line = |(k, line): (usize, &&str)| {
            let mut glyphs = glyphs_from_visual(&to_visual(line), 100.0 + 30.0 * k as f32);
            for glyph in &mut glyphs {
                glyph.font = font;
                let c = glyph.text.as_deref().and_then(|t| t.chars().next());
                glyph.text = c.map(|c| named(c).to_string());
            }
            glyphs
        };
        lines.iter().enumerate().flat_map(line).collect()
    }

    fn read(glyphs: &[PositionedGlyph]) -> Vec<String> {
        let lines = reconstruct_lines(glyphs).into_iter();
        lines.map(|line| line.text).collect()
    }

    /// Quotation marks round a word, round words that run on to the next line,
    /// and two such on one line.
    const QUOTED: [&str; 5] = [
        "قال: «مرحبا» ثم غادر.",
        "وكتب (في عام ١٤٤٨) ثم قال «لا أدري",
        "متى يعود» ولم يزد على ذلك.",
        "قال «نعم",
        "والله» ثم سكت (لم يقل شيئا",
    ];

    /// Chrome and Google Docs write the sign that was typed beside each that is
    /// drawn the other way round (`/ActualText`): it was turned round once more.
    /// One beside capitals is drawn in a shape of its own, which has no name.
    #[test]
    fn a_sign_named_by_what_was_typed_is_not_turned_round() {
        let mut glyphs = page_of(&QUOTED, 0, |c| c);
        let (mut inside, mut texts) = (vec![vec![]; glyphs.len()], vec![]);
        for (glyph, inside) in glyphs.iter_mut().zip(&mut inside) {
            let seen = glyph
                .text
                .as_deref()
                .and_then(|t| t.chars().next())
                .unwrap();
            let typed = mirror_bracket(seen);
            if typed != seen {
                inside.push(texts.len() as u32);
                texts.push(Some(typed.to_string()));
                if texts.len().is_multiple_of(3) {
                    glyph.text = Some('\u{E082}'.to_string());
                }
            }
        }
        assert_eq!(texts.len(), 9);
        assert_eq!(read(&with_actual_text(glyphs, &inside, &texts)), QUOTED);
    }

    /// Chrome takes the » after a Latin word from another glyph of Amiri than
    /// the one after an Arabic word. It names each as it was typed when it is
    /// used first, and marks it where it stands for another sign.
    #[test]
    fn a_sign_that_is_not_marked_where_others_are_is_named_as_it_was_typed() {
        let lines = ["استخدم «ZOOD PDF» الآن", "مدرسة «زود» هنا"];
        let mut glyphs = page_of(&lines, 0, |c| c);
        let (mut inside, mut texts) = (vec![vec![]; glyphs.len()], vec![]);
        let (mut signs, mut unmarked) = (0, 0);
        for (glyph, inside) in glyphs.iter_mut().zip(&mut inside) {
            let seen = glyph.text.clone().unwrap();
            let typed = seen.replace('«', "x").replace('»', "«").replace('x', "»");
            if typed == seen {
                continue;
            }
            signs += 1;
            // From the left: the first on the first line closes its pair.
            if signs == 1 {
                glyph.text = Some(typed);
                unmarked += 1;
            } else {
                inside.push(texts.len() as u32);
                texts.push(Some(typed));
            }
        }
        assert_eq!((signs, unmarked), (4, 1));
        assert_eq!(read(&with_actual_text(glyphs, &inside, &texts)), lines);
    }

    /// A line that is taken for one that runs the other way, for the Latin word
    /// it begins with, has its brackets round that word all the same.
    #[test]
    fn brackets_face_each_other_round_a_latin_word_that_begins_the_line() {
        let mut glyphs = page_of(&["(Specific) واضحة التحديد"], 0, |c| c);
        let mut inside = vec![vec![]; glyphs.len()];
        let mut texts = vec![];
        for (glyph, inside) in glyphs.iter_mut().zip(&mut inside) {
            let seen = glyph.text.as_deref().and_then(|t| t.chars().next());
            if let Some(seen) = seen.filter(|c| mirror_bracket(*c) != *c) {
                inside.push(texts.len() as u32);
                texts.push(Some(mirror_bracket(seen).to_string()));
            }
        }
        let said = read(&with_actual_text(glyphs, &inside, &texts));
        assert!(said[0].contains("(Specific)"), "{said:?}");
    }

    /// InDesign names each sign of a font by what it stands for in
    /// right-to-left text: what its pairs say of it goes for those whose other
    /// half is on another line.
    #[test]
    fn the_pairs_of_a_font_say_how_its_signs_are_named() {
        assert_eq!(read(&page_of(&QUOTED, 0, mirror_bracket)), QUOTED);
        assert_eq!(read(&page_of(&QUOTED, 0, |c| c)), QUOTED);
        // Two fonts on one page, each with its own way.
        let mut both = page_of(&QUOTED, 0, mirror_bracket);
        for mut glyph in page_of(&QUOTED, 1, |c| c) {
            glyph.y += 400.0;
            both.push(glyph);
        }
        assert_eq!(read(&both), [QUOTED, QUOTED].concat());
    }

    /// What a scan was read as, a word at a time: some amounts came with both of
    /// their brackets turned.
    #[test]
    fn a_pair_that_is_inside_out_about_its_words_is_turned_back() {
        for (on_the_page, read_as) in [
            ("هاتف )45(", "هاتف (45)"),
            (
                "فاتورة الماء (يناير) )1,100(",
                "فاتورة الماء (يناير) (1,100)",
            ),
            ("نسبة )15%( فقط", "نسبة (15%) فقط"),
            (")الرئيسي( هنا", "(الرئيسي) هنا"),
            ("قال »نعم« هنا", "قال «نعم» هنا"),
            // The end of one and the start of another.
            ("قال) ثم جلس (وسكت", "قال) ثم جلس (وسكت"),
            ("البند (1)و(2)", "البند (1)و(2)"),
            ("من (5%)،(7%) فقط", "من (5%)،(7%) فقط"),
            ("نعم»، «لا", "نعم»، «لا"),
            // A word close between two that hold none, in the blanks of a form.
            ("(....)سنة(....)شهر", "(....)سنة(....)شهر"),
            ("(____)سنة(____)", "(____)سنة(____)"),
            (")سنة(....)", ")سنة(....)"),
            ("(*)مطلوب(*)", "(*)مطلوب(*)"),
            ("( )ذكر( )أنثى", "( )ذكر( )أنثى"),
            ("( 5 )سنة( 7 )", "( 5 )سنة( 7 )"),
            ("(«أ»)و(«ب»)", "(«أ»)و(«ب»)"),
            // One after another, one in another, and half of one before them.
            (")45( - )50(", "(45) - (50)"),
            (")1,100( )45(", "(1,100) (45)"),
            ("رسوم (يناير )1,100(", "رسوم (يناير (1,100)"),
            ("]]مثال[[", "[[مثال]]"),
            ("قالب }}}1{{{ هنا", "قالب {{{1}}} هنا"),
            ("))متداخل( هنا(", "((متداخل) هنا)"),
        ] {
            // Most of the page says that its font names each sign as it looks.
            let mut lines = vec!["إيجار (1,250)", "ماء (450) ريال", "مدرسة «زود» هنا"];
            lines.extend(["رسوم (120)", on_the_page]);
            let read = read(&page_of(&lines, 0, |c| c));
            assert_eq!(read.last().unwrap(), read_as, "{on_the_page}");
            assert_eq!(read[..4], lines[..4]);
        }
    }

    /// A phrase in brackets runs over the end of a line: the next holds the end
    /// of it and the start of another, in plain English too.
    #[test]
    fn the_end_of_one_phrase_and_the_start_of_another_are_not_a_pair() {
        let lines = [
            "31) the party (Windows",
            "put) and that yearly leave (the service) is paid (which",
            "sold] to the buyer [as",
            "the goods)(the buyer",
            "الأولى) ثم ينتقل (كما",
            "نعم» قال «لا",
        ];
        for line in lines {
            assert_eq!(read(&page_of(&[line], 0, |c| c)), [line]);
        }
        for line in &lines[4..] {
            assert_eq!(read_as_chrome_writes(&[line]), [*line]);
        }
        // Nor do they say of a font that it names its signs for the other way.
        let list = [lines[4], lines[4], "قال: (مرحبا", "ثم غادر) ولم يعد."];
        assert_eq!(read(&page_of(&list, 0, |c| c)), list);
        // Both inside out about what they hold, or about blanks alone.
        for (seen, line) in [("call )45( now", "call (45) now"), (") 5 (", "( 5 )")] {
            assert_eq!(read(&page_of(&[seen], 0, |c| c)), [line]);
        }
    }

    /// In German the marks face each other, and are as they should be.
    #[test]
    fn marks_that_face_each_other_in_a_left_to_right_line_stay_so() {
        let line = "Er sagte »Nein« und ging.";
        assert_eq!(read(&page_of(&[line], 0, |c| c)), [line]);
    }

    /// What is read of a page that was typed in lines that run from the right, as
    /// Chrome writes it: each sign that is drawn the other way round is marked
    /// with what was typed.
    fn read_as_chrome_writes(lines: &[&str]) -> Vec<String> {
        let (mut glyphs, mut inside, mut texts) = (vec![], vec![], vec![]);
        for (k, line) in lines.iter().enumerate() {
            let (mut seen, mut turned) = (String::new(), vec![]);
            for run in crate::bidi::visual_runs_in(line, Some(Direction::Rtl)) {
                let typed = line[run.range].chars();
                if run.direction == Direction::Rtl {
                    for typed in typed.rev() {
                        let drawn = mirror_bracket(typed);
                        seen.push(drawn);
                        turned.push((drawn != typed).then_some(typed));
                    }
                } else {
                    seen.extend(typed);
                    turned.resize(seen.chars().count(), None);
                }
            }
            // They all begin at the right edge.
            let left = 500.0 - 10.0 * seen.chars().count() as f32;
            let drawn = glyphs_from_visual(&seen, 100.0 + 30.0 * k as f32).into_iter();
            glyphs.extend(drawn.map(|glyph| PositionedGlyph {
                x: left + glyph.x,
                ..glyph
            }));
            for typed in turned {
                inside.push(match typed {
                    Some(typed) => {
                        texts.push(Some(typed.to_string()));
                        vec![texts.len() as u32 - 1]
                    }
                    None => vec![],
                });
            }
        }
        read(&with_actual_text(glyphs, &inside, &texts))
    }

    /// German has its quotation marks the other way round, and some type them so
    /// in Arabic; an arrow is half of a pair; and the bracket of ":)" closes
    /// nothing. None of them turns an Arabic line.
    #[test]
    fn a_sign_that_faces_the_other_way_does_not_turn_an_arabic_line() {
        for line in [
            "»مقلوب عمدا«",
            "التالي » السابق «",
            "كتب بالألمانية »gut« ثم «جيد»",
            "ابتسامة :) وأخرى :(",
            "«Microsoft» و«Google»",
        ] {
            assert_eq!(read_as_chrome_writes(&[line]), [line]);
        }
    }

    /// An English page of an Arabic document runs from the right as the others
    /// do: its full stops are seen on the left, and there is no Arabic letter that
    /// would tell. The signs that are turned round do.
    #[test]
    fn an_english_page_of_an_arabic_document_is_read_as_it_was_typed() {
        let lines = [
            "It runs on Windows (10 and 11) and on a Mac.",
            "(VAT) 15%",
            "«ZOOD PDF» is a PDF editor.",
            "(See page 4) The table says 50% of it.",
            "- (see page 4) as it says in [1].",
            "He writes \"as agreed\".",
        ];
        assert_eq!(read_as_chrome_writes(&lines), lines);
        // Nothing tells of these: they are read as they are seen.
        let seen = [".The end", "10 (ten)"];
        assert_eq!(read(&page_of(&seen, 0, |c| c)), seen);
    }

    /// The words that stand for several glyphs are in the order they are read
    /// already: no sign in them is turned round.
    #[test]
    fn signs_within_the_text_of_several_glyphs_stay_as_they_are() {
        let glyphs = page_of(&["أب (جد"], 0, |c| c);
        // "(جد" is drawn first, at the left.
        let inside: Vec<Vec<u32>> = (0..glyphs.len())
            .map(|k| if k < 3 { vec![0] } else { vec![] })
            .collect();
        let texts = [Some("(جد".to_string())];
        assert_eq!(read(&with_actual_text(glyphs, &inside, &texts)), ["أب (جد"]);
    }

    use super::*;
    use crate::bidi::to_visual;

    fn glyphs_from_visual(visual: &str, y: f32) -> Vec<PositionedGlyph> {
        visual
            .chars()
            .enumerate()
            .map(|(i, c)| PositionedGlyph {
                x: i as f32 * 10.0,
                y,
                angle: 0.0,
                size: 10.0,
                advance: 10.0,
                text: Some(c.to_string()),
                gid: 0,
                font: 0,
                typed: false,
                told: None,
            })
            .collect()
    }

    /// Words drawn one after the other: text, size, how far off the line
    /// (up is positive), each letter half its size wide.
    fn drawn(pieces: &[(&str, f32, f32)]) -> Vec<PositionedGlyph> {
        let mut x = 50.0;
        let mut out = Vec::new();
        for (text, size, up) in pieces {
            for c in text.chars() {
                out.push(PositionedGlyph {
                    x,
                    y: 100.0 - up,
                    angle: 0.0,
                    size: *size,
                    advance: size * 0.5,
                    text: Some(c.to_string()),
                    gid: 0,
                    font: 0,
                    typed: false,
                    told: None,
                });
                x += size * 0.5;
            }
        }
        out
    }

    /// "350 m² … H₂O" on one line: the raised 2 was the line's first glyph
    /// down the page, the lowered one was too far under it, and fell out of
    /// its word as a line of its own ("HO", and a "2" below; row H24).
    #[test]
    fn a_lowered_number_stays_in_its_word_beside_a_raised_one() {
        for (pieces, says) in [
            (
                &[
                    ("350 m", 11.0, 0.0),
                    ("2", 6.4, 3.7),
                    (" and H", 11.0, 0.0),
                    ("2", 6.4, -2.7),
                    ("O.", 11.0, 0.0),
                ][..],
                "350 m2 and H2O.",
            ),
            // Two lowered figures, a lowered one first, and a large word.
            (
                &[
                    ("x", 11.0, 0.0),
                    ("2", 6.4, 4.5),
                    (" C", 11.0, 0.0),
                    ("12", 6.4, -3.5),
                    ("H", 11.0, 0.0),
                    (" BIG", 20.0, 0.0),
                ][..],
                "x2 C12H BIG",
            ),
            // Drawn before the letter it belongs to, as a line laid from
            // right to left is.
            (
                &[("2", 6.4, -3.5), ("س م", 11.0, 0.0), ("3", 6.4, 4.0)][..],
                "3م س2",
            ),
        ] {
            let lines = reconstruct_lines(&drawn(pieces));
            let texts: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
            assert_eq!(texts, [says]);
        }
    }

    /// Words at a place of their own, as `drawn` sets them.
    fn words_at(text: &str, x: f32, size: f32, down: f32) -> Vec<PositionedGlyph> {
        let mut line = drawn(&[(text, size, -down)]);
        line.iter_mut().for_each(|g| g.x += x - 50.0);
        line
    }

    fn said(glyphs: &[PositionedGlyph]) -> Vec<String> {
        let lines = reconstruct_lines(glyphs);
        lines.into_iter().map(|l| l.text).collect()
    }

    /// SO₄²⁻: the lowered figure and the raised ones stand over each other,
    /// and read from left to right they were shuffled ("SO24-", row H31).
    #[test]
    fn a_figure_over_another_is_read_after_it() {
        let low = |t: &str| words_at(t, 50.0 + 12.0, 7.0, 3.0);
        let high = |t: &str| words_at(t, 50.0 + 12.0, 7.0, -5.0);
        let so = drawn(&[("SO", 12.0, 0.0)]);
        let rest = words_at(" ion", 50.0 + 12.0 + 7.0, 12.0, 0.0);
        for parts in [
            [so.clone(), low("4"), high("2-"), rest.clone()],
            [so.clone(), high("2-"), low("4"), rest.clone()],
        ] {
            assert_eq!(said(&parts.concat()), ["SO42- ion"]);
        }
        // The lowered figures reach further than the raised one.
        let parts = [so.clone(), low("12"), high("3"), rest.clone()];
        assert_eq!(said(&parts.concat()), ["SO123 ion"]);
        let close = words_at("ions", 50.0 + 12.0 + 7.0, 12.0, 0.0);
        let parts = [so.clone(), low("12"), high("3"), close];
        assert_eq!(said(&parts.concat()), ["SO123ions"]);
        // One after the other, they are read as they stand.
        let after = words_at("4", 50.0 + 12.0 + 3.5, 7.0, 3.0);
        assert_eq!(said(&[so, high("2"), after, rest].concat()), ["SO24 ion"]);
    }

    /// A large first letter stands beside the first lines of its paragraph
    /// with its foot on the last of them, and was read into that one
    /// ("nce the lease … Oand receives", row H31).
    #[test]
    fn a_large_first_letter_is_read_with_the_first_line_beside_it() {
        let beside = |x: f32| {
            [
                words_at("nce the lease is signed", x, 10.0, 0.0),
                words_at("the tenant pays", x, 10.0, 12.0),
                words_at("and gets the keys", x, 10.0, 24.0),
            ]
            .concat()
        };
        let under = words_at("at the office.", 50.0, 10.0, 36.0);
        let want = [
            "Once the lease is signed",
            "the tenant pays",
            "and gets the keys",
            "at the office.",
        ];
        for foot in [24.0, 26.0, 21.0] {
            let letter = words_at("O", 50.0, 40.0, foot);
            // Close to it, and as far away as a space is wide.
            for x in [72.0, 75.0] {
                let page = [letter.clone(), beside(x), under.clone()].concat();
                assert_eq!(said(&page), want, "{foot} {x}");
            }
        }
        // A large figure, and a letter away from the lines, are no first letter.
        let figure = [words_at("5", 50.0, 40.0, 24.0), beside(72.0)].concat();
        assert_eq!(said(&figure)[0], "nce the lease is signed");
        let away = [words_at("O", 50.0, 40.0, 24.0), beside(150.0)].concat();
        assert_eq!(said(&away)[0], "nce the lease is signed");
        // A line above the letter's head is not beside it.
        let over = words_at("Words before", 72.0, 10.0, -14.0);
        let page = [over, words_at("O", 50.0, 40.0, 24.0), beside(72.0)].concat();
        assert_eq!(said(&page)[..2], ["Words before", want[0]]);
    }

    /// A caption set close under a large heading was read letter by letter
    /// into it ("Adraftn for nthe uboaard…", row H27): a large line takes in
    /// what stands within half its height.
    #[test]
    fn a_small_line_close_to_a_large_one_is_a_line_of_its_own() {
        let small = |text: &str, x: f32, size: f32, below: f32| -> Vec<PositionedGlyph> {
            let mut line = drawn(&[(text, size, -below)]);
            line.iter_mut().for_each(|g| g.x += x - 50.0);
            line
        };
        let read = |glyphs: &[PositionedGlyph]| -> Vec<String> {
            let lines = reconstruct_lines(glyphs);
            lines.into_iter().map(|l| l.text).collect()
        };
        let heading = drawn(&[("Annual Report 2026", 22.0, 0.0)]);
        let caption = "draft for the board, not for release";
        // Under it and over it, whichever is drawn first.
        for (below, order) in [(9.0, [0, 1]), (-9.0, [1, 0])] {
            let under = small(caption, 50.0, 8.0, below);
            let want = [
                ["Annual Report 2026", caption],
                [caption, "Annual Report 2026"],
            ];
            let want = want[order[0]];
            assert_eq!(read(&[heading.clone(), under.clone()].concat()), want);
            assert_eq!(read(&[under, heading.clone()].concat()), want);
        }
        // Mostly beside the large word, and one letter under one figure.
        let number = drawn(&[("42", 26.0, 0.0)]);
        let units = small("units sold in the whole of the year", 50.0, 8.0, 10.0);
        assert_eq!(
            read(&[number, units].concat()),
            ["42", "units sold in the whole of the year"]
        );
        let nine = drawn(&[("9", 26.0, 0.0)]);
        let metre = small("m", 53.0, 8.0, 10.0);
        assert_eq!(read(&[nine, metre].concat()), ["9", "m"]);
        // Two of them, with words of its own size going on after a figure
        // that is truly lowered.
        let water = drawn(&[
            ("H", 24.0, 0.0),
            ("2", 14.0, -5.0),
            ("O and air", 24.0, 0.0),
        ]);
        let under = small("as measured", 50.0, 8.0, 12.0);
        assert_eq!(
            read(&[water, under].concat()),
            ["H2O and air", "as measured"]
        );
    }

    /// "1,250 SAR per month" with a large number: the small words' own gap
    /// was measured by the number's size and lost ("SARper", row H27).
    #[test]
    fn a_gap_between_small_words_is_measured_by_their_size() {
        let mut line = drawn(&[("1,250 of", 18.0, 0.0)]);
        let mut x = 130.0;
        for (word, up) in [("SAR", -3.0), ("per month", 0.0)] {
            let mut word = drawn(&[(word, 8.0, up)]);
            word.iter_mut().for_each(|g| g.x += x - 50.0);
            x += 12.0 + 11.5;
            line.extend(word);
        }
        assert_eq!(reconstruct_lines(&line)[0].text, "1,250 of SAR per month");
    }

    /// A file made to be slow: very many tiny letters round one large word,
    /// each at its own height, or each as wide as all the large ones.
    #[test]
    fn many_small_letters_round_a_large_one_are_read_in_good_time() {
        let many = 60_000;
        let one = |x: f32, y: f32, size: f32, advance: f32| PositionedGlyph {
            x,
            y,
            angle: 0.0,
            size,
            advance,
            text: Some("a".into()),
            gid: 0,
            font: 0,
            typed: false,
            told: None,
        };
        let heights: Vec<_> = (0..many)
            .map(|i| one(50.0, 60.0 + i as f32 * 5e-4, 1e-3, 1e-3))
            .chain([one(50.0, 100.0, 100.0, 50.0)])
            .collect();
        let widths: Vec<_> = (0..many)
            .flat_map(|i| {
                let x = i as f32 * 2.0;
                [
                    one(x, 100.0, 10.0, 1.0),
                    one(x, 104.0, 5.0, 2.0 * many as f32),
                ]
            })
            .collect();
        for glyphs in [heights, widths] {
            let start = std::time::Instant::now();
            reconstruct_lines(&glyphs);
            assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
        }
    }

    /// Small print under a word is a line of its own: it is not lowered by
    /// less than half the word's height, or does not touch it.
    #[test]
    fn small_print_under_a_word_is_not_a_lowered_number() {
        for (up, gap) in [(-9.0, 0.0), (-6.5, 40.0)] {
            let mut glyphs = drawn(&[("Total", 11.0, 0.0), ("net", 6.0, up)]);
            for g in &mut glyphs[5..] {
                g.x += gap - 40.0 * f32::from(gap == 0.0);
            }
            assert_eq!(reconstruct_lines(&glyphs).len(), 2);
        }
    }

    /// A run turned a quarter turn, as sidebars and table headers are. `up`
    /// reads bottom-to-top (device y falls along the text), otherwise top-to-
    /// bottom. `angle` is what the renderer records: the baseline direction in
    /// y-up terms, so a run climbing the screen is +π/2.
    fn rotated_run(text: &str, x: f32, start_y: f32, up: bool) -> Vec<PositionedGlyph> {
        let step = if up { -10.0 } else { 10.0 };
        let angle = if up {
            std::f32::consts::FRAC_PI_2
        } else {
            -std::f32::consts::FRAC_PI_2
        };
        text.chars()
            .enumerate()
            .map(|(i, c)| PositionedGlyph {
                x,
                y: start_y + i as f32 * step,
                angle,
                size: 10.0,
                advance: 10.0,
                text: Some(c.to_string()),
                gid: 0,
                font: 0,
                typed: false,
                told: None,
            })
            .collect()
    }

    /// A turned line says where each of its chars was drawn, in its run's
    /// frame: turned back onto the page, each box lies on its own glyph,
    /// along the run and across its baseline.
    #[test]
    fn a_turned_line_places_each_char_on_its_glyph() {
        for up in [true, false] {
            let glyphs = rotated_run("Public", 30.0, 600.0, up);
            let lines = reconstruct_lines(&glyphs);
            assert_eq!(lines.len(), 1);
            let line = &lines[0];
            assert!(line.spans.is_empty(), "no level spans for a turned line");
            let turned = line.turned.as_ref().expect("a turned line knows its frame");
            assert_eq!(turned.spans.len(), 6);
            for (k, g) in glyphs.iter().enumerate() {
                let (x0, x1) = turned.spans[k];
                // The middle of the char's box, half way up its letters.
                let (x, y) = turned.on_page((x0 + x1) / 2.0, turned.baseline - 0.4 * turned.size);
                // A glyph's box runs from its origin along the run; the
                // letters stand to the left of a run going up, to the right
                // of one going down.
                let along = if up { -5.0 } else { 5.0 };
                let across = if up { -4.0 } else { 4.0 };
                assert!(
                    (y - (g.y + along)).abs() < 0.5 && (x - (g.x + across)).abs() < 0.5,
                    "up {up}, char {k}: ({x}, {y}) against the glyph at ({}, {})",
                    g.x,
                    g.y
                );
            }
        }
        // Level lines keep their spans, and no frame.
        let level = reconstruct_lines(&glyphs_from_visual("Level", 100.0));
        assert!(level[0].turned.is_none() && level[0].spans.len() == 5);
    }

    /// Regression: the World Bank Word export's margin note read
    /// "cilbuPrusolcsiD…" — every rotated run came out backwards, because the
    /// run's own frame was mirrored and the line was then re-sorted by screen x,
    /// which is the same for every glyph of a vertical line.
    #[test]
    fn a_run_turned_a_quarter_turn_reads_forwards_in_both_directions() {
        for up in [true, false] {
            let lines = reconstruct_lines(&rotated_run("Public Disclosure", 30.0, 600.0, up));
            let texts: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
            assert_eq!(texts, ["Public Disclosure"], "up={up}");
        }
    }

    /// Two margin notes side by side are two lines, read in order across the
    /// margin — and neither may borrow glyphs from horizontal body text that
    /// happens to sit at the same coordinate in its own frame.
    #[test]
    fn rotated_lines_stay_apart_from_each_other_and_from_body_text() {
        let mut glyphs = rotated_run("Authorized", 30.0, 600.0, true);
        glyphs.extend(rotated_run("Public", 45.0, 600.0, true));
        glyphs.extend(glyphs_from_visual("body text", 30.0));
        let lines = reconstruct_lines(&glyphs);
        let texts: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
        assert!(texts.contains(&"Authorized"), "{texts:?}");
        assert!(texts.contains(&"Public"), "{texts:?}");
        assert!(texts.contains(&"body text"), "{texts:?}");
        assert_eq!(lines.len(), 3, "{texts:?}");
    }

    const LINES: &[&str] = &[
        "فاتورة ضريبية مبسطة",
        "رقم الفاتورة: INV-2026-0042",
        "التاريخ: ١٦ سبتمبر ٢٠٢٦",
        "اشتراك سنوي في خدمة Warraq Pro | 1 | 1,200.00 | 1,200.00",
        "ضريبة القيمة المضافة (15%): 450.00 ر.س",
        "شكراً لتعاملكم معنا — Thank you for your business",
        "اشترى أحمد 3 كتب من متجر Amazon بسعر 45.50 دولاراً (شامل الضريبة) في 12/09/2026.",
        "The word كتاب means book in Arabic, and مكتبة means library.",
        "رقم الهاتف: +966 50 123 4567",
        "نسبة النمو (12.5%) مقارنة بـ (10%) العام الماضي",
        "المجموع ٧٥٫٠٠ ر.س",
        "الإجمالي: ١٬٥٠٠٫٥٠ ر.س شاملًا ١٥٪ ضريبة",
        "قال: «مرحباً» ثم غادر.",
        "استخدم الاختصار Ctrl+S للحفظ ثم اضغط File > Save As.",
        "زبان فارسی: پژوهش، گچ، ژاله، کتاب، یک، آموزش",
    ];

    /// Search-and-redact marks the glyphs a logical range was drawn with:
    /// each char of a line knows where it sits, in either direction, and a
    /// word's box is the union of its letters'.
    #[test]
    fn every_char_of_a_line_knows_where_it_was_drawn() {
        let lines = reconstruct_lines(&glyphs_from_visual("abc de", 100.0));
        assert_eq!(lines[0].text, "abc de");
        assert_eq!(lines[0].spans[0], (0.0, 10.0));
        assert_eq!(lines[0].spans[4], (40.0, 50.0));

        // Right to left: the first logical letter is the rightmost glyph.
        let lines = reconstruct_lines(&glyphs_from_visual(&to_visual("كتب جديد"), 100.0));
        assert_eq!(lines[0].text, "كتب جديد");
        let spans = &lines[0].spans;
        assert_eq!(spans.len(), "كتب جديد".chars().count());
        assert_eq!(spans[0], (70.0, 80.0), "ك is drawn last, at the right");
        assert_eq!(spans[2], (50.0, 60.0));
        assert_eq!(
            spans[4],
            (30.0, 40.0),
            "the second word starts left of the space"
        );

        // A mark keeps its letter's box, and the text stays composed.
        let mut g = glyphs_from_visual(&to_visual("كتب"), 100.0);
        g.push(PositionedGlyph {
            x: 2.0,
            y: 96.0,
            angle: 0.0,
            size: 10.0,
            advance: 0.0,
            text: Some("\u{064E}".into()),
            gid: 0,
            font: 0,
            typed: false,
            told: None,
        });
        let lines = reconstruct_lines(&g);
        assert_eq!(lines[0].spans.len(), lines[0].text.chars().count());
        assert_eq!(lines[0].spans.last(), Some(&(0.0, 10.0)));
    }

    #[test]
    fn visual_to_logical_round_trips_every_corpus_line() {
        for line in LINES {
            let visual: Vec<char> = to_visual(line).chars().collect();
            let (logical, _) = visual_to_logical(&visual);
            assert_eq!(
                logical,
                *line,
                "visual was {:?}",
                visual.iter().collect::<String>()
            );
        }
    }

    #[test]
    fn latin_names_with_an_arabic_semicolon_or_question_mark_between_keep_their_order() {
        for line in [
            "البرامج المستخدمة: Word؛ Excel؛ PowerPoint.",
            "هل تستخدم Windows؟ macOS مدعوم أيضا.",
            "الأجهزة: iPhone 15؛ iPad 10؛ 3 شاشات",
            "الأوزان: 5 kg؛ 7 kg",
            "الأنظمة (Windows؛ macOS) مدعومة",
            "البرامج: Word، Excel، PowerPoint.",
            "The word كتاب؛ is a book.",
            "He asked كيف الحال؟ أين أنت؟ and left.",
        ] {
            let visual: Vec<char> = to_visual(line).chars().collect();
            assert_eq!(visual_to_logical(&visual).0, line);
        }
        // Set from the left, as a program does with a line that begins in
        // English: the blank is on the other side of the sign.
        let visual: Vec<char> = to_visual("Word؛ Excel؛ PowerPoint متاحة").chars().collect();
        assert!(visual_to_logical(&visual)
            .0
            .contains("Word؛ Excel؛ PowerPoint"));
    }

    #[test]
    fn reconstruct_lines_orders_lines_top_to_bottom_and_returns_logical_text() {
        let mut g = glyphs_from_visual(&to_visual(LINES[1]), 100.0);
        g.extend(glyphs_from_visual(&to_visual(LINES[0]), 50.0));
        g.reverse(); // content order must not matter
        let lines = reconstruct_lines(&g);
        assert_eq!(
            lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
            vec![LINES[0], LINES[1]]
        );
        assert_eq!(lines[0].direction, Direction::Rtl);
    }

    #[test]
    fn marks_are_attached_to_their_base_and_presentation_forms_folded() {
        // base "ب" at x=20 with a fatha drawn 2 units to the right (visual) and 4 units above
        let mut g = glyphs_from_visual(&to_visual("كتب"), 100.0);
        g.push(PositionedGlyph {
            x: 22.0,
            y: 96.0,
            angle: 0.0,
            size: 10.0,
            advance: 0.0,
            text: Some("\u{064E}".into()),
            gid: 0,
            font: 0,
            typed: false,
            told: None,
        });
        let lines = reconstruct_lines(&g);
        assert_eq!(lines[0].text, "كَتب");
        let pres = vec![PositionedGlyph {
            x: 0.0,
            y: 0.0,
            angle: 0.0,
            size: 10.0,
            advance: 10.0,
            text: Some("\u{FEFB}".into()),
            gid: 0,
            font: 0,
            typed: false,
            told: None,
        }];
        assert_eq!(reconstruct_lines(&pres)[0].text, "لا");
    }

    #[test]
    fn skeleton_letters_with_combining_dots_recompose() {
        assert_eq!(recompose_dots("ٮ\u{0323}"), "ب");
        assert_eq!(recompose_dots("ٯ\u{0308}"), "ق");
        assert_eq!(recompose_dots("ه\u{0308}"), "ة");
        assert_eq!(recompose_dots("ڡ\u{0307}"), "ف");
        assert_eq!(recompose_dots("س\u{20DB}"), "ش");
        assert_eq!(recompose_dots("ب\u{064E}"), "ب\u{064E}"); // real marks untouched
        assert_eq!(recompose_dots("ا"), "ا");
    }

    #[test]
    fn lines_slanting_a_few_degrees_read_along_their_slant() {
        // Two lines of letters, 8° counter-clockwise (y grows down): across
        // the width each drifts two lines' height, so read level they mix.
        let slant = 8f32.to_radians();
        let line = |text: &str, y0: f32| -> Vec<PositionedGlyph> {
            text.chars()
                .enumerate()
                .map(|(i, c)| {
                    let along = i as f32 * 30.0;
                    PositionedGlyph {
                        x: 100.0 + along * slant.cos(),
                        y: y0 - along * slant.sin(),
                        angle: slant,
                        size: 12.0,
                        advance: 10.0,
                        text: Some(c.to_string()),
                        gid: 1,
                        font: 0,
                        typed: false,
                        told: None,
                    }
                })
                .collect()
        };
        let mut glyphs = line("abcdefghijklmn", 300.0);
        glyphs.extend(line("opqrstuvwxyz", 324.0));
        let lines: Vec<String> = reconstruct_lines(&glyphs)
            .into_iter()
            .map(|l| l.text)
            .collect();
        assert_eq!(
            lines,
            ["a b c d e f g h i j k l m n", "o p q r s t u v w x y z"]
        );
    }

    #[test]
    fn a_run_with_actual_text_reads_as_that_text() {
        // Amiri's الخير: the kha is two glyphs, the second without text.
        let glyph = |x: f32, text: Option<&str>| PositionedGlyph {
            x,
            y: 100.0,
            angle: 0.0,
            size: 12.0,
            advance: 5.0,
            text: text.map(str::to_string),
            gid: 1,
            font: 0,
            typed: false,
            told: None,
        };
        let glyphs = vec![
            glyph(0.0, Some("ر")),
            glyph(5.0, Some("ي")),
            glyph(10.0, Some("خ")),
            glyph(15.0, None),
            glyph(20.0, Some("ل")),
            glyph(25.0, Some("ا")),
            glyph(40.0, Some("في")),
        ];
        let inside = vec![vec![0], vec![0], vec![0], vec![0], vec![0], vec![0], vec![]];
        let texts = vec![Some("الخير".to_string())];
        let out = with_actual_text(glyphs.clone(), &inside, &texts);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].text.as_deref(), Some("الخير"));
        assert_eq!(
            (out[0].x, out[0].advance),
            (0.0, 30.0),
            "the whole word's width"
        );
        let lines = reconstruct_lines(&out);
        assert_eq!(lines[0].text, "في الخير");

        // Without the text, the glyphs are read as they are.
        assert_eq!(with_actual_text(glyphs.clone(), &inside, &[None]), glyphs);
        // An empty text: decoration, not read at all.
        let dropped = with_actual_text(glyphs, &inside, &[Some(String::new())]);
        assert_eq!(dropped.len(), 1);
    }

    /// The same word on a page turned each way, drawn from either end: it
    /// reads whole and stands over the glyphs it was drawn with. On a turned
    /// line the letters were added up from the first one drawn, along the
    /// page's own x, and a word longer than a letter or two was taken for a
    /// run on several lines and lost its text.
    #[test]
    fn a_turned_run_with_actual_text_stands_where_it_was_drawn() {
        use std::f32::consts::{FRAC_PI_2, PI};
        for angle in [0.0, FRAC_PI_2, PI, -FRAC_PI_2, 0.1] {
            for backwards in [false, true] {
                let (s, c) = f32::sin_cos(angle);
                // Seven glyphs along the line, the word the first six; the
                // second a mark drawn off the baseline, with no advance.
                let mut glyphs: Vec<PositionedGlyph> = (0..7)
                    .map(|i| {
                        let along = if i == 6 { 45.0 } else { 7.0 * i as f32 };
                        let up = if i == 1 { -4.0 } else { 0.0 };
                        PositionedGlyph {
                            x: 300.0 + along * c + up * s,
                            y: 400.0 + up * c - along * s,
                            angle,
                            size: 10.0,
                            advance: if i == 1 { 0.0 } else { 7.0 },
                            text: Some(if i == 6 { "في" } else { "؟" }.to_string()),
                            gid: 1,
                            font: 0,
                            typed: false,
                            told: None,
                        }
                    })
                    .collect();
                let mut inside = vec![vec![0]; 6];
                inside.push(vec![]);
                if backwards {
                    glyphs.reverse();
                    inside.reverse();
                }
                let out = with_actual_text(glyphs, &inside, &[Some("الخير".to_string())]);
                let word = out
                    .iter()
                    .find(|g| g.text.as_deref() == Some("الخير"))
                    .unwrap_or_else(|| panic!("{angle} {backwards}: the word is lost: {out:?}"));
                assert!(
                    (word.x - 300.0).abs() < 0.01
                        && (word.y - 400.0).abs() < 0.01
                        && (word.advance - 42.0).abs() < 0.01,
                    "{angle} {backwards}: {word:?}"
                );
                assert_eq!(reconstruct_lines(&out)[0].text, "في الخير", "{angle}");
            }
        }
    }

    /// A line set in Nastaliq, as Chrome draws Noto Nastaliq Urdu: each word
    /// sits on the baseline only at its last letter, on the left, and every
    /// letter to the right of it is attached higher, `rise` ems a letter, up
    /// to the word's first letter. Spaces sit on the baseline. The glyphs come
    /// in visual order, left to right, unless `logical` draws them the way a
    /// right-to-left producer may: first letter first.
    fn nastaliq_line(
        words: &[&str],
        baseline: f32,
        rise: f32,
        logical: bool,
    ) -> Vec<PositionedGlyph> {
        let size = 16.0;
        let glyph = |x: f32, y: f32, advance: f32, text: &str| PositionedGlyph {
            x,
            y,
            angle: 0.0,
            size,
            advance,
            text: Some(text.to_string()),
            gid: 1,
            font: 0,
            typed: false,
            told: None,
        };
        let mut out = vec![];
        let mut x = 100.0;
        for (w, word) in words.iter().rev().enumerate() {
            if w > 0 {
                out.push(glyph(x, baseline, 3.0, " "));
                x += 3.0;
            }
            for (k, letter) in word.chars().rev().enumerate() {
                out.push(glyph(
                    x,
                    baseline - k as f32 * rise * size,
                    5.0,
                    &letter.to_string(),
                ));
                x += 5.0;
            }
        }
        if logical {
            out.reverse();
        }
        out
    }

    fn texts(glyphs: &[PositionedGlyph]) -> Vec<String> {
        reconstruct_lines(glyphs)
            .into_iter()
            .map(|l| l.text)
            .collect()
    }

    /// The corpus's Urdu page: a word climbs well over an em from its
    /// baseline, and read by each glyph's own height the top of every long
    /// word fell out of its line into a line of its own ("ہ س نستعل ہ").
    #[test]
    fn a_nastaliq_word_climbing_from_its_baseline_stays_in_its_line() {
        let first = ["اردو", "پاکستان", "کی", "قومی", "زبان"];
        let second = ["اسے", "نستعلیق", "خط", "میں"];
        for logical in [false, true] {
            let mut g = nastaliq_line(&first, 73.5, 0.3, logical);
            g.extend(nastaliq_line(&second, 73.5 + 2.6 * 16.0, 0.3, logical));
            assert_eq!(
                texts(&g),
                [first.join(" "), second.join(" ")],
                "logical={logical}"
            );
        }
        let lines = reconstruct_lines(&nastaliq_line(&second, 73.5, 0.3, false));
        assert_eq!(
            lines[0].y,
            73.5 - 16.0,
            "the line's box stands on its baseline"
        );
    }

    /// Set tighter, the top of a word on one line comes within half an em of
    /// the baseline above it; it still belongs to the word it is part of.
    #[test]
    fn a_nastaliq_cascade_does_not_join_the_line_above() {
        let first = ["اردو", "پاکستان", "کی", "قومی", "زبان"];
        let second = ["اسے", "نستعلیق", "خط", "میں"];
        let mut g = nastaliq_line(&first, 73.5, 0.2, false);
        g.extend(nastaliq_line(&second, 73.5 + 1.4 * 16.0, 0.2, false));
        assert_eq!(texts(&g), [first.join(" "), second.join(" ")]);
    }

    /// A mark belongs to the letter it sits on, however high a cascade has
    /// lifted that letter. Measured from the line's baseline, a zabar on the
    /// first letter of a long word sat nearer the line above, and went there.
    #[test]
    fn a_mark_on_a_letter_high_in_a_cascade_stays_with_that_letter() {
        let first = ["اردو", "پاکستان"];
        let second = ["اسے", "نستعلیق"];
        let mut g = nastaliq_line(&first, 73.5, 0.2, false);
        let mut below = nastaliq_line(&second, 73.5 + 2.0 * 16.0, 0.2, false);
        let top = below
            .iter()
            .position(|g| g.text.as_deref() == Some("ن"))
            .unwrap();
        let n = below[top].clone();
        // Drawn just before its letter, as a shaper orders a right-to-left run.
        below.insert(
            top,
            PositionedGlyph {
                x: n.x + 1.0,
                y: n.y - 0.45 * 16.0,
                advance: 0.0,
                text: Some("\u{064E}".into()),
                ..n
            },
        );
        g.extend(below);
        assert_eq!(texts(&g), [first.join(" "), "اسے نَستعلیق".to_string()]);
    }

    /// A dot recovered from a skeleton font is read above or below the
    /// letter it belongs to, not the line: under a letter lifted by a
    /// cascade it is still above the baseline, and ٮ read as ن, not ب.
    #[test]
    fn a_dot_under_a_lifted_letter_is_read_below_it() {
        let glyph = |x: f32, y: f32, advance: f32, text: &str| PositionedGlyph {
            x,
            y,
            angle: 0.0,
            size: 16.0,
            advance,
            text: Some(text.to_string()),
            gid: 1,
            font: 0,
            typed: false,
            told: None,
        };
        let g = vec![
            glyph(100.0, 100.0, 5.0, "د"),
            glyph(106.0, 94.4, 0.0, "\u{0307}"),
            glyph(105.0, 90.4, 5.0, "ٮ"),
        ];
        assert_eq!(texts(&g), ["بد"]);
    }

    /// Only letters of a joining script that touch climb with their word:
    /// two table cells apart, or a raised Latin word, keep their own lines.
    #[test]
    fn raised_text_that_is_not_a_cascade_keeps_its_own_line() {
        let run = |text: &str, x0: f32, y: f32| -> Vec<PositionedGlyph> {
            text.chars()
                .enumerate()
                .map(|(i, c)| PositionedGlyph {
                    x: x0 + i as f32 * 10.0,
                    y,
                    angle: 0.0,
                    size: 16.0,
                    advance: 10.0,
                    text: Some(c.to_string()),
                    gid: 1,
                    font: 0,
                    typed: false,
                    told: None,
                })
                .collect()
        };
        // a cell to the right, 16 units away and raised 0.7 em
        let mut g = run(&to_visual("كتاب"), 100.0, 100.0);
        g.extend(run(&to_visual("قلم"), 156.0, 100.0 - 0.7 * 16.0));
        assert_eq!(texts(&g), ["قلم", "كتاب"]);
        // a Latin word touching the one before it, raised 0.7 em
        let mut g = run("base", 100.0, 100.0);
        g.extend(run("up", 140.0, 100.0 - 0.7 * 16.0));
        assert_eq!(texts(&g), ["up", "base"]);
    }

    /// Amiri kerns the alef of كتابا in under the taa: the alef is drawn to
    /// the taa's left but its origin sits a third of a point to the right of
    /// the taa's, and read by origin the word came back "كاتبا". The order the
    /// glyphs were drawn in has them right, whichever way the producer drew.
    #[test]
    fn a_letter_kerned_under_its_neighbour_keeps_the_order_it_was_drawn_in() {
        // Chrome's glyphs for "كِتَابًا،" (from the corpus), left to right.
        let glyph = |x: f32, advance: f32, text: &str| PositionedGlyph {
            x,
            y: 351.0,
            angle: 0.0,
            size: 19.99,
            advance,
            text: Some(text.to_string()),
            gid: 1,
            font: 0,
            typed: false,
            told: None,
        };
        let drawn = vec![
            glyph(376.57, 7.38, "،"),
            glyph(383.95, 4.58, "ا"),
            glyph(386.28, 7.94, "ب\u{064B}"),
            glyph(394.22, 4.58, "ا"),
            glyph(393.86, 9.32, "ت\u{064E}"),
            glyph(400.88, 9.28, "ك\u{0650}"),
        ];
        assert_eq!(texts(&drawn), ["كِتَابًا،"]);
        let mut logical = drawn.clone();
        logical.reverse();
        assert_eq!(texts(&logical), ["كِتَابًا،"]);
    }

    /// A number drawn left to right inside a line drawn right to left steps
    /// back a whole digit at a time: that is its order, not a kerning slip.
    #[test]
    fn a_number_drawn_forwards_inside_a_line_drawn_backwards_reads_as_before() {
        let visual = to_visual("عدد 12 كتاب");
        let mut g = glyphs_from_visual(&visual, 100.0);
        // Drawn in logical order: the Arabic right to left, the digits left to right.
        let digits: Vec<usize> = (0..g.len())
            .filter(|i| {
                g[*i]
                    .text
                    .as_deref()
                    .is_some_and(|t| t.chars().all(|c| c.is_ascii_digit()))
            })
            .collect();
        let mut order: Vec<usize> = (0..g.len()).rev().collect();
        let first = order.iter().position(|i| digits.contains(i)).unwrap();
        order[first..first + digits.len()].reverse();
        g = order.into_iter().map(|i| g[i].clone()).collect();
        assert_eq!(texts(&g), ["عدد 12 كتاب"]);
    }

    /// Word leaves space glyphs drawn on top of letters (the World Bank
    /// briefing's "فضلا", a paragraph's hanging space over its full stop).
    /// Sorted to one side of the letter or the other, each read as a gap
    /// inside a word ("وف ضلا", "وفض لا"); a space under a letter is none.
    #[test]
    fn a_space_drawn_over_a_letter_is_not_a_gap() {
        let glyph = |x: f32, advance: f32, text: &str| PositionedGlyph {
            x,
            y: 555.79,
            angle: 0.0,
            size: 13.56,
            advance,
            text: Some(text.to_string()),
            gid: 1,
            font: 0,
            typed: false,
            told: None,
        };
        let before = vec![
            glyph(500.19, 7.13, "ع"),
            glyph(492.0, 8.19, "ن"),
            glyph(507.27, 3.77, " "),
            glyph(510.99, 8.14, "لا"),
        ];
        for over in [519.34, 519.10] {
            let mut g = before.clone();
            g.extend([
                glyph(over, 3.77, " "),
                glyph(519.22, 11.47, "ض"),
                glyph(530.73, 3.63, "ف"),
                glyph(534.36, 5.86, "و"),
            ]);
            assert_eq!(texts(&g), ["وفضلا عن"], "space at {over}");
        }
        // The Wikibooks guide's "عام 2001": the space after عام is drawn
        // inside the advance of the number's last digit, which another run
        // drew later. The pen did move past that space: it is a gap.
        let mut g = vec![
            glyph(205.74, 3.73, "م"),
            glyph(209.57, 2.53, "ا"),
            glyph(212.20, 5.81, "ع"),
        ];
        g.insert(0, glyph(202.63, 3.07, " "));
        for (i, d) in "2001".chars().enumerate() {
            g.push(glyph(183.67 + 5.52 * i as f32, 5.60, &d.to_string()));
        }
        g.push(glyph(177.59, 2.70, "ب"));
        g.push(glyph(180.23, 3.07, " "));
        assert_eq!(texts(&g), ["عام 2001 ب"]);
        // What Warraq's own editor writes in Amiri: كتبها ends in a ك kerned
        // three points into the space after it, so the ك's advance covers
        // most of that space, but the pen moved past it before جديدة.
        let g = vec![
            glyph(488.38, 2.93, "ت"),
            glyph(491.31, 7.91, "ك"),
            glyph(496.29, 3.50, " "),
            glyph(499.79, 4.43, "ة"),
            glyph(504.22, 5.77, "د"),
        ];
        assert_eq!(texts(&g), ["دة كت"]);
    }

    /// A line of letters half their size wide. Of each piece: its letters, how
    /// much white is between them, and how much after the piece, both in the
    /// size. A blank in a piece is a space that is drawn, `blank` wide.
    fn spaced(y: f32, blank: f32, pieces: &[(&str, f32, f32)]) -> Vec<PositionedGlyph> {
        let (mut x, mut out) = (50.0, vec![]);
        for (text, between, after) in pieces {
            let mut letters = text.chars().peekable();
            while let Some(c) = letters.next() {
                let advance = if c == ' ' { 10.0 * blank } else { 5.0 };
                out.push(PositionedGlyph {
                    x,
                    y,
                    angle: 0.0,
                    size: 10.0,
                    advance,
                    text: Some(c.to_string()),
                    gid: 0,
                    font: 0,
                    typed: false,
                    told: None,
                });
                let white = letters.peek().map_or(after, |_| between);
                x += advance + 10.0 * white;
            }
        }
        out
    }

    /// A row of blanks at `x`, 2 wide each, and words drawn letter by letter.
    fn drawn_in_turn(pieces: &[(&str, f32)]) -> String {
        let mut glyphs = vec![];
        for (text, x) in pieces {
            let mut x = *x;
            for c in text.chars() {
                let advance = if c == ' ' { 2.0 } else { 5.0 };
                glyphs.push(PositionedGlyph {
                    x,
                    y: 50.0,
                    angle: 0.0,
                    size: 10.0,
                    advance,
                    text: Some(c.to_string()),
                    gid: 0,
                    font: 0,
                    typed: false,
                    told: None,
                });
                x += advance;
            }
        }
        texts(&glyphs).join("|")
    }

    #[test]
    fn letters_over_a_row_of_blanks_are_one_word() {
        let blanks = " ".repeat(20);
        for (pieces, read) in [
            // The form first and what is filled in after it, and the other
            // way round; two fields, each after its name or all at the end.
            (
                &[("Name:", 0.0), (&blanks, 25.0), ("Sara Ali", 31.0)][..],
                "Name:   Sara Ali",
            ),
            (
                &[("Sara", 31.0), ("Name:", 0.0), (&blanks, 25.0)],
                "Name:   Sara          ",
            ),
            (
                &[
                    ("A:", 0.0),
                    (&blanks, 10.0),
                    ("B:", 50.0),
                    (&blanks, 60.0),
                    ("one", 10.0),
                    ("two", 62.0),
                ],
                "A: one             B: two",
            ),
            // One letter in a field, and a row that is a gap between words,
            // though the next one begins over its end.
            (&[(&blanks, 0.0), ("x", 10.0)], "x"),
            (&[("one", 0.0), ("    ", 15.0), ("two", 17.0)], "one two"),
            // A line of signs: what shows of it stays, before and after.
            (
                &[("Name:", 0.0), ("________", 25.0), ("Sara", 31.0)],
                "Name:_Sara___",
            ),
            (
                &[("A:", 0.0), ("........", 10.0), ("551", 10.0)],
                "A:551.....",
            ),
            // Signs in their own text, and a page number after its dots.
            (&[("so...", 0.0), ("on", 25.0)], "so...on"),
            (&[("One", 0.0), (".....", 15.0), ("12", 40.0)], "One.....12"),
            // Two blanks are no field.
            (&[("one", 0.0), ("  ", 15.0), ("two", 16.0)], "one two"),
        ] {
            let squeezed = |t: &str| t.split_whitespace().collect::<Vec<_>>().join(" ");
            let said = drawn_in_turn(pieces);
            assert_eq!(squeezed(&said), squeezed(read), "{pieces:?}: {said:?}");
        }
    }

    /// A browser that prints in a variable font leaves out a space that stands
    /// alone, and only the distance tells of it. Read as one number, the
    /// three of "011 555 0199" came from the wrong end too (row L43).
    #[test]
    fn a_space_that_was_left_out_is_found_by_its_width() {
        let phone = [
            ("0199", 0.0, 0.28),
            ("555", 0.0, 0.28),
            ("011 فتاه", 0.0, 0.0),
        ];
        assert_eq!(texts(&spaced(9.0, 0.28, &phone)), ["هاتف 011 555 0199"]);
        let bold = [
            ("Ask Huda", 0.0, 0.28),
            ("Ali", 0.0, 0.28),
            ("Salem", 0.0, 0.0),
        ];
        assert_eq!(texts(&spaced(9.0, 0.28, &bold)), ["Ask Huda Ali Salem"]);
        // On both sides of one digit, and after a word that is set wide.
        let digits = [("5", 0.0, 0.28), ("6", 0.0, 0.28), ("7 rooms", 0.0, 0.0)];
        assert_eq!(texts(&spaced(9.0, 0.28, &digits)), ["5 6 7 rooms"]);
        let wide = [("NAME:", 0.2, 0.48), ("John Smith", 0.0, 0.0)];
        assert_eq!(texts(&spaced(9.0, 0.28, &wide)), ["NAME: John Smith"]);
        // Words set close: as far apart as those with a space drawn.
        let mut close = spaced(9.0, 0.28, &[("set close ", 0.0, 0.0)]);
        close.iter_mut().skip(4).for_each(|g| g.x -= 0.5);
        close.extend(spaced(9.0, 0.28, &[("in", 0.0, 0.23), ("bold", 0.0, 0.0)]));
        let end = close[9].x + 2.3;
        close.iter_mut().skip(10).for_each(|g| g.x += end - 50.0);
        assert_eq!(texts(&close), ["set close in bold"]);
    }

    /// A distance that is not a space's: a file may give its letters other
    /// widths than their font has, and a heading or a number may be set wide.
    #[test]
    fn letters_further_apart_are_no_words_of_their_own() {
        let read = |blank, pieces: &[_]| texts(&spaced(9.0, blank, pieces)).join("|");
        let astray = [("wor", 0.0, 0.25), ("ds in a row", 0.0, 0.0)];
        assert_eq!(read(0.28, &astray), "words in a row");
        let uneven = [("wo", 0.1, 0.28), ("rds in a row", 0.07, 0.0)];
        assert_eq!(read(0.28, &uneven), "words in a row");
        let wide = [("NAME:", 0.28, 0.28), (" John", 0.0, 0.0)];
        assert_eq!(read(0.28, &wide), "NAME: John");
        let number = [("123456", 0.2, 0.2), (" today", 0.0, 0.0)];
        assert_eq!(read(0.28, &number), "123456 today");
        // A Nastaliq's space is as narrow as the white inside its words.
        let narrow = [("wor", 0.0, 0.12), ("ds in", 0.0, 0.0)];
        assert_eq!(read(0.12, &narrow), "words in");
    }

    /// The cells of a table stand as far apart as they like: a little further
    /// than words do, where a line of their own draws its blanks. A telephone
    /// number and a date were read as one number (row L183).
    #[test]
    fn cells_a_little_further_apart_than_words_are_not_one_word() {
        let row = [
            ("2026-05-14", 0.0, 0.32),
            ("011-456-7890", 0.0, 0.49),
            ("رقملاب فتاه", 0.0, 0.0),
        ];
        let read = |blank, pieces: &[_]| texts(&spaced(9.0, blank, pieces)).join("|");
        assert_eq!(read(0.29, &row), "هاتف بالمقر 011-456-7890 2026-05-14");
        let names = [("Sara Ali", 0.0, 0.4), ("Riyadh", 0.0, 0.0)];
        assert_eq!(read(0.29, &names), "Sara Ali Riyadh");
        // The widths of these letters are wrong: what stands apart says nothing.
        let astray = [
            ("wo", 0.0, 0.32),
            ("rds", 0.0, 0.2),
            ("in a r", 0.0, 0.2),
            ("ow", 0.0, 0.0),
        ];
        assert_eq!(read(0.29, &astray), "wordsin a row");
        let word = [("ايديب", 0.0, 0.32), ("يكيو", 0.0, 0.0), (" •", 0.0, 0.0)];
        assert_eq!(read(0.29, &word), "• ويكيبيديا");
        // A number of a scan's text layer, each figure where the paper has it.
        let scan = [
            ("1", 0.0, 0.5),
            ("1", 0.0, 0.1),
            ("/", 0.0, 0.5),
            ("1", 0.0, 0.1),
            ("1", 0.0, 0.5),
            (" خيرات", 0.0, 0.0),
        ];
        assert_eq!(read(0.29, &scan), "تاريخ 11/11");
        let line = [("15/07", 0.0, 0.4), ("____", 0.0, 0.0), (" ok", 0.0, 0.0)];
        assert_eq!(read(0.29, &line), "15/07____ ok");
        // And so does a word that is set wide, whatever follows it.
        let wide = [("NAMES:", 0.4, 0.4), (" John", 0.0, 0.0)];
        assert_eq!(read(0.29, &wide), "NAMES: John");
    }

    /// The tatweel that stretches a letter is read as a mark on it, and there
    /// is no white where it stands.
    #[test]
    fn a_stretched_letter_is_no_space() {
        let mut word = spaced(9.0, 0.28, &[("بن", 0.0, 0.28), ("دع ةراد", 0.0, 0.0)]);
        assert_eq!(texts(&word), ["دارة عد نب"]);
        let tatweel = PositionedGlyph {
            x: 60.0,
            advance: 2.8,
            text: Some("ـ".into()),
            ..word[0].clone()
        };
        word.insert(2, tatweel);
        let read = texts(&word).remove(0);
        assert_eq!(read.replace('ـ', ""), "دارة عدنب");
    }

    /// Each space of a scan's text layer is as wide as the paper between its
    /// two words: so many widths say nothing of what a space is there.
    #[test]
    fn spaces_of_every_width_tell_of_none() {
        let page = |lines: usize| {
            let mut page = spaced(9.0, 0.5, &[("wor", 0.0, 0.28), ("ds in", 0.0, 0.0)]);
            for line in 0..lines {
                let blank = 0.28 + 0.02 * line as f32;
                page.extend(spaced(
                    29.0 + 20.0 * line as f32,
                    blank,
                    &[("a b", 0.0, 0.0)],
                ));
            }
            texts(&page).remove(0)
        };
        assert_eq!(page(3), "wor ds in");
        assert_eq!(page(20), "words in");
    }

    /// Google Docs draws hardly a space of an Arabic page. A line that draws
    /// none has one wherever its letters, close together otherwise, stand
    /// apart; where many of them do, it is the widths that are wrong.
    #[test]
    fn a_line_that_draws_no_space_has_them_where_its_letters_part() {
        let words = [
            ("digital", 0.0, 0.2),
            ("safety", 0.0, 0.22),
            ("guide", 0.0, 0.0),
        ];
        assert_eq!(texts(&spaced(9.0, 0.28, &words)), ["digital safety guide"]);
        let wide = [("INVOICE", 0.15, 0.35), ("NUMBER", 0.15, 0.0)];
        assert_eq!(texts(&spaced(9.0, 0.28, &wide)), ["INVOICE NUMBER"]);
        let single = [("day", 0.0, 0.22), ("d/mm/yyyy", 0.22, 0.0)];
        assert_eq!(
            texts(&spaced(9.0, 0.28, &single)),
            ["day d / m m / y y y y"]
        );
        let astray = [
            ("di", 0.0, 0.1),
            ("gi", 0.0, 0.2),
            ("tal", 0.0, 0.12),
            ("ly", 0.0, 0.0),
        ];
        assert_eq!(texts(&spaced(9.0, 0.28, &astray)), ["digitally"]);
    }

    /// Figures one by one, each as far from the next: no gap is wider than the
    /// ones beside it, and "7 7 7" was read as 777 in an Arabic paragraph that
    /// Chrome prints in Cairo (row L107). They stand a space of the page apart.
    /// A number that is only set wide does not.
    #[test]
    fn lone_figures_a_space_apart_are_no_number() {
        let page = |figures: &str, apart: f32| {
            let words = spaced(9.0, 0.22, &[("one two", 0.0, 0.0)]);
            let row = spaced(39.0, 0.22, &[(figures, apart, 0.0)]);
            texts(&[words, row].concat()).swap_remove(1)
        };
        assert_eq!(page("111111", 0.22), "1 1 1 1 1 1");
        assert_eq!(page("777", 0.22), "7 7 7");
        assert_eq!(page("111111", 0.19), "111111");
        // Letters set wide are a word all the same.
        assert_eq!(page("TOTAL", 0.22), "TOTAL");
    }

    /// Whichever letter they stand at, and where a font draws one with a letter
    /// (L244).
    #[test]
    fn a_mark_that_steers_the_order_is_no_part_of_a_word() {
        // Each text, and how wide it is.
        let read = |pieces: &[(&str, f32)]| {
            let mut glyphs = drawn(&vec![("-", 12.0, 0.0); pieces.len()]);
            let mut x = 50.0;
            for (glyph, (text, advance)) in glyphs.iter_mut().zip(pieces) {
                (glyph.x, glyph.advance) = (x, *advance);
                glyph.text = Some(text.to_string());
                x += advance;
            }
            said(&glyphs)
        };
        for mark in "\u{200E}\u{200F}\u{061C}\u{202A}\u{202C}\u{2067}\u{2069}".chars() {
            let mark = mark.to_string();
            let with_it = format!("{mark}5{mark}");
            let price = [
                (&*mark, 0.0),
                ("4", 6.0),
                (",", 3.0),
                (&with_it, 6.0),
                (&mark, 0.0),
            ];
            assert_eq!(read(&price), ["4,5"]);
        }
        // What keeps two letters of a word from joining is one of its own.
        let parted = [("خ", 6.0), ("\u{200C}", 0.0), ("ه", 6.0)];
        assert_eq!(read(&parted), ["ه\u{200C}خ"]);
        // And alone it is no line.
        assert_eq!(read(&[("\u{200F}", 0.0)]), [""; 0]);
    }

    #[test]
    fn gaps_between_clusters_become_spaces() {
        let g = vec![
            PositionedGlyph {
                x: 0.0,
                y: 0.0,
                angle: 0.0,
                size: 10.0,
                advance: 10.0,
                text: Some("a".into()),
                gid: 0,
                font: 0,
                typed: false,
                told: None,
            },
            PositionedGlyph {
                x: 30.0,
                y: 0.0,
                angle: 0.0,
                size: 10.0,
                advance: 10.0,
                text: Some("b".into()),
                gid: 0,
                font: 0,
                typed: false,
                told: None,
            },
        ];
        assert_eq!(reconstruct_lines(&g)[0].text, "a b");
    }
}
