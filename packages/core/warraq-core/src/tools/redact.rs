//! Redact: search-and-redact, and Remove hidden information.
//!
//! `redact.find` searches the document the way Warraq's find bar does —
//! Arabic-aware: diacritics ignored, alef, taa marbuta, yaa and digit forms
//! unified — and with ready-made patterns (`patterns.rs`) or a person's own,
//! and answers each match with the boxes of the glyphs it was drawn with.
//! Those boxes become redaction marks in the viewer, which removes what is
//! under them when the marks are applied.
//!
//! `redact.apply` takes out what lies under marks — the glyphs, the pixels,
//! the drawings, the annotations, and the replacement text that would still
//! say what they said (`warraq_pdf::redaction`) — for a host with no viewer
//! of its own that redacts (the iPhone and iPad app); the file is written
//! whole, as a scrubbed one is.
//!
//! Both also count what goes on saying those words where no mark can lie, the
//! bookmarks and the document's properties (`still_said.rs`), to be told.
//!
//! `redact.applyWaiting` does the same with the marks that wait in the file
//! itself, for a host whose viewer puts them there (the computer and the web).
//!
//! `redact.inspect` and `redact.scrub` report and remove what a file carries
//! besides its pages (`warraq_pdf::hidden`); the scrubbed file is written
//! whole, with no earlier revision and nothing unreferenced left in it.
use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use warraq_pdf::Hidden;
use warraq_text::{find_in_lines, PositionedGlyph, SearchNormalization, TextLine};

use super::patterns::{Finder, Kind};
use super::still_said::still_said;
use super::{args, Reply};
use crate::{CoreError, Document, LetterInk};

/// The most matches one search answers; the rest are counted, not listed.
const MAX_MATCHES: usize = 5_000;
/// Characters of context kept on either side of a match.
const CONTEXT: usize = 32;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Find {
    /// Words to find, Arabic-aware; empty for none.
    #[serde(default)]
    query: String,
    /// Ready-made patterns by name: email, phone, nationalId, iban, card, date.
    #[serde(default)]
    patterns: Vec<String>,
    /// A person's own pattern (Rust `regex` syntax).
    #[serde(default)]
    custom: Option<String>,
    /// Pages to search, zero-based; all when absent.
    #[serde(default)]
    pages: Option<Vec<usize>>,
}

/// A box on a page, in points from the top-left corner of the page as it is
/// stored — before its `/Rotate` — which is how the viewer places marks.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Found {
    page: usize,
    /// What matched, as the page reads.
    text: String,
    before: String,
    after: String,
    /// "text", a pattern's name, or "custom".
    kind: &'static str,
    /// In a page mark محرر PDF drew: a header, footer, page or Bates number,
    /// or a watermark.
    page_mark: bool,
    /// Empty when the reader does not know where its glyphs are: the match
    /// is listed, to be marked by hand.
    rects: Vec<Rect>,
}

/// A char's box on the page as shown (y down, after `/Rotate`): its four
/// corners.
type Quad = [(f32, f32); 4];

/// Each char of `line`: where it lies along the line, and its box on the
/// page. A level line's boxes are its spans, its height across; a turned
/// line's — text on a page `/Rotate` turns, up a margin, a crooked scan's
/// text layer — are its spans along the baseline in the run's own frame,
/// from below the baseline to above the letters, turned back onto the
/// page. Empty where the reader knows no boxes: none is guessed.
fn char_places(line: &TextLine) -> Vec<(f32, f32, Quad)> {
    let n = line.text.chars().count();
    match &line.turned {
        None if line.spans.len() == n => {
            let (top, bottom) = (line.y, line.y + line.height);
            line.spans
                .iter()
                .map(|&(a, b)| (a, b, [(a, top), (b, top), (b, bottom), (a, bottom)]))
                .collect()
        }
        Some(turned) if turned.spans.len() == n => {
            let top = turned.baseline - turned.size;
            let bottom = turned.baseline + 0.2 * turned.size;
            turned
                .spans
                .iter()
                .map(|&(a, b)| {
                    let quad = [
                        turned.on_page(a, top),
                        turned.on_page(b, top),
                        turned.on_page(b, bottom),
                        turned.on_page(a, bottom),
                    ];
                    (a, b, quad)
                })
                .collect()
        }
        _ => vec![],
    }
}

/// The smallest box, in the page's shown space, around `quads`.
fn bounds(quads: &[Quad]) -> Rect {
    let points = quads.iter().flatten();
    let x0 = points.clone().map(|p| p.0).fold(f32::MAX, f32::min);
    let x1 = points.clone().map(|p| p.0).fold(f32::MIN, f32::max);
    let y0 = points.clone().map(|p| p.1).fold(f32::MAX, f32::min);
    let y1 = points.map(|p| p.1).fold(f32::MIN, f32::max);
    Rect {
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
    }
}

/// Each char of `line`, its box in the page's shown space: where the reader
/// placed it (`char_places`), else an even share of the line's box — good
/// enough to tell which chars a selection covers (the view's copy), never
/// used to mark anything for redaction.
pub(crate) fn char_rects(line: &TextLine) -> Vec<Rect> {
    let n = line.text.chars().count();
    let places = char_places(line);
    if places.len() == n {
        return places.iter().map(|(_, _, quad)| bounds(&[*quad])).collect();
    }
    let step = line.width / n.max(1) as f32;
    (0..n)
        .map(|i| {
            // Right to left, the first char is at the right.
            let k = if line.direction == warraq_text::Direction::Rtl {
                n - 1 - i
            } else {
                i
            };
            Rect {
                x: line.x + step * k as f32,
                y: line.y,
                width: step,
                height: line.height,
            }
        })
        .collect()
}

/// The boxes chars `start..end` of `line` were drawn in, in the page's shown
/// space: one for each stretch of the line that holds only matched chars —
/// so a word is one box even where its glyphs' advances leave a gap, and a
/// match that bidi splits across the line is two boxes that take nothing
/// between them. A box is square to the page (the viewer's marks are), so
/// a stretch of a slanting line is cut into boxes short enough that each
/// reaches past the letters by no more than a quarter of their height:
/// never over the next line, nor far along the one it is on.
pub(crate) fn match_boxes(line: &TextLine, start: usize, end: usize) -> Vec<Rect> {
    let mut chars: Vec<(f32, f32, Quad, bool)> = char_places(line)
        .into_iter()
        .enumerate()
        .filter(|(_, (a, b, _))| b > a)
        .map(|(i, (a, b, quad))| (a, b, quad, (start..end).contains(&i)))
        .collect();
    chars.sort_by(|a, b| a.0.total_cmp(&b.0));
    // How far a stretch may run before its box grows past its letters: a
    // line level on the page, or turned by a quarter, never does.
    let longest = match &line.turned {
        Some(turned) => {
            let quarter = std::f32::consts::FRAC_PI_2;
            let slant = turned.angle - (turned.angle / quarter).round() * quarter;
            let height = 1.2 * turned.size;
            if slant.sin().abs() < 1e-3 {
                f32::INFINITY
            } else {
                0.25 * height / slant.sin().abs()
            }
        }
        None => f32::INFINITY,
    };
    // Pieces of stretches: (first along, quads).
    let mut pieces: Vec<(f32, Vec<Quad>)> = vec![];
    let mut open = false;
    for (a, b, quad, matched) in chars {
        if !matched {
            open = false;
            continue;
        }
        match pieces.last_mut() {
            Some((from, quads)) if open && b - *from <= longest => quads.push(quad),
            _ => pieces.push((a, vec![quad])),
        }
        open = true;
    }
    pieces.iter().map(|(_, quads)| bounds(quads)).collect()
}

/// A box round letters, made to reach round the second copies of them too:
/// what a mark leaves of a title's shadow can still be read. The letters are
/// those in `r`, the box as the line has it: the one fitted to what they paint
/// (`Inks::fit`) may no longer hold the middle of each. What then lies under
/// the box of the letters beside is looked at after (`Inks::off_beside`).
fn with_copies(fitted: Rect, r: Rect, copies: &[((f32, f32), PositionedGlyph)]) -> Rect {
    let first = copies.partition_point(|((_, y), _)| *y < r.y);
    let (mut left, mut top) = (fitted.x, fitted.y);
    let (mut right, mut foot) = (left + fitted.width, top + fitted.height);
    for (at, copy) in copies[first..]
        .iter()
        .take_while(|((_, y), _)| *y <= r.y + r.height)
        .filter(|((x, _), _)| (r.x..=r.x + r.width).contains(x))
    {
        for (x, y) in crate::glyph_corners(copy) {
            (left, right) = (left.min(x), right.max(x));
            (top, foot) = (top.min(y), foot.max(y));
        }
        // And what the copy paints, which can lie outside its own box as the
        // letter's own does: as far from the letters as the copy stands.
        let (mx, my) = crate::glyph_middle(copy);
        let (dx, dy) = (mx - at.0, my - at.1);
        (left, right) = (
            left.min(fitted.x + dx),
            right.max(fitted.x + fitted.width + dx),
        );
        (top, foot) = (
            top.min(fitted.y + dy),
            foot.max(fitted.y + fitted.height + dy),
        );
    }
    Rect {
        x: left,
        y: top,
        width: right - left,
        height: foot - top,
    }
}

/// A box from the page as shown (after `/Rotate`, `shown` its size) to the
/// page as stored, turned back by `rotation` degrees clockwise.
pub fn unrotate(r: Rect, rotation: i64, shown: (f32, f32)) -> Rect {
    let (sw, sh) = shown;
    match rotation {
        90 => Rect {
            x: r.y,
            y: sw - (r.x + r.width),
            width: r.height,
            height: r.width,
        },
        180 => Rect {
            x: sw - (r.x + r.width),
            y: sh - (r.y + r.height),
            width: r.width,
            height: r.height,
        },
        270 => Rect {
            x: sh - (r.y + r.height),
            y: r.x,
            width: r.height,
            height: r.width,
        },
        _ => r,
    }
}

/// [`unrotate`] the other way: from the page as stored to the page as shown.
pub(crate) fn rotate(r: Rect, rotation: i64, shown: (f32, f32)) -> Rect {
    let (w, h) = shown;
    // The stored page, turned back the rest of the way round.
    let stored = if rotation % 180 == 0 { (w, h) } else { (h, w) };
    unrotate(r, (360 - rotation).rem_euclid(360), stored)
}

/// Along `line` and across it, and the size of its letters: x and y, or y and
/// x where the line runs up or down the page. None for a slanting one, whose
/// boxes are square to the page.
fn axes(line: &TextLine) -> Option<(usize, usize, f32)> {
    let Some(turned) = &line.turned else {
        return Some((0, 1, line.height / 1.2));
    };
    let (s, c) = turned.angle.sin_cos();
    match (s.abs() < 1e-3, c.abs() < 1e-3) {
        (true, _) => Some((0, 1, turned.size)),
        (_, true) => Some((1, 0, turned.size)),
        _ => None,
    }
}

/// What the letters of a page paint, to fit a match's boxes to them.
struct Inks {
    /// Each line's, in the order `find` has the lines; empty when unknown.
    lines: Vec<Vec<LetterInk>>,
    /// The page's pictures, and where the letters stand that none of them hides.
    pictures: Vec<[f32; 4]>,
    letters: Vec<(f32, f32)>,
}

impl Inks {
    fn of(doc: &Document, page: usize, lines: usize) -> Result<Inks, CoreError> {
        let inks = doc.line_inks(page)?;
        // Lines read another way are not these lines: nothing is fitted.
        if inks.len() != lines {
            return Ok(Inks {
                lines: vec![],
                pictures: vec![],
                letters: vec![],
            });
        }
        let drawing = doc.drawing(page)?;
        Ok(Inks {
            lines: inks,
            pictures: drawing.pictures,
            letters: drawing.letters,
        })
    }

    /// Text under a picture is not what one sees there: the picture is, and
    /// its words are as tall as they are. Text over one is as any other.
    fn hidden(&self, boxed: &[f32; 4]) -> bool {
        let seen = |(x, y): &(f32, f32)| {
            (boxed[0] - 1.0..=boxed[2] + 1.0).contains(x)
                && (boxed[1] - 1.0..=boxed[3] + 1.0).contains(y)
        };
        self.pictures.iter().any(|p| meet(p, boxed)) && !self.letters.iter().any(seen)
    }

    /// `boxed`, a box made to reach round a word's shadow (`with_copies`),
    /// brought in along the line to where it no longer takes the letters
    /// beside the word, nor their shadows. `r` is the word's box as the line
    /// has it.
    ///
    /// In «(الرياض)» with a shadow, the box round the shadow took the letter
    /// of one bracket and left its shadow, and took the shadow of the other
    /// (2027-01-01). Every letter of the word and of its shadow still goes:
    /// the box holds the middle of each. Where it cannot without one beside (a
    /// shadow that stands further off than the bracket is wide), that one goes
    /// too, as nothing of the word may stay.
    fn off_beside(
        &self,
        boxed: Rect,
        r: Rect,
        li: usize,
        line: &TextLine,
        copies: &[((f32, f32), PositionedGlyph)],
    ) -> Rect {
        let (Some(own), Some((along, across, size))) = (self.lines.get(li), axes(line)) else {
            return boxed;
        };
        let word = [r.x, r.y, r.x + r.width, r.y + r.height];
        if self.hidden(&word) {
            return boxed;
        }
        // Each letter of the line, and of its shadows, that has room of its
        // own (a dot goes with the letter beside it): whether it is of the
        // word, and where its room begins and ends. One with more of it in the
        // word than a fifth, as where several letters are drawn as one, is
        // neither; a quotation mark pulled close to an A has less.
        let of_word = |middle: f32, wide: f32| {
            let (from, to) = (middle - wide / 2.0, middle + wide / 2.0);
            let under = to.min(word[along + 2]) - from.max(word[along]);
            match (word[along]..=word[along + 2]).contains(&middle) {
                true => Some(true),
                false => (under <= 0.2 * wide).then_some(false),
            }
        };
        let mut letters: Vec<(bool, f32, f32)> = vec![];
        for i in own {
            if let Some((x, y)) = i.place.filter(|_| i.wide > 0.01 * size) {
                let (middle, half) = ([x, y][along], i.wide / 2.0);
                if let Some(own) = of_word(middle, i.wide) {
                    letters.push((own, middle - half, middle + half));
                }
            }
        }
        // The copies of this line: all the way along it where it runs across
        // the page, a few letters past the word where it runs up it.
        let past = if along == 1 { 3.0 * size } else { 0.0 };
        let first = copies.partition_point(|((_, y), _)| *y < word[1] - past);
        for ((x, y), copy) in copies[first..]
            .iter()
            .take_while(|((_, y), _)| *y <= word[3] + past)
        {
            let p = [*x, *y];
            if !(word[across]..=word[across + 2]).contains(&p[across])
                || copy.advance <= 0.01 * copy.size
            {
                continue;
            }
            let ends = crate::glyph_corners(copy).map(|(x, y)| [x, y][along]);
            let from = ends.into_iter().fold(f32::MAX, f32::min);
            let to = ends.into_iter().fold(f32::MIN, f32::max);
            if let Some(own) = of_word(p[along], to - from) {
                letters.push((own, from, to));
            }
        }
        let (mut first, mut last) = (f32::MAX, f32::MIN);
        for (_, from, to) in letters.iter().filter(|l| l.0) {
            let middle = (from + to) / 2.0;
            (first, last) = (first.min(middle - INSIDE), last.max(middle + INSIDE));
        }
        if first > last {
            return boxed;
        }
        let mut out = [
            boxed.x,
            boxed.y,
            boxed.x + boxed.width,
            boxed.y + boxed.height,
        ];
        for (_, from, to) in letters.iter().filter(|l| !l.0) {
            let (a, b) = (out[along], out[along + 2]);
            let may = TOUCHED * (to - from);
            if b.min(*to) - a.max(*from) <= may {
                continue;
            }
            // Off it on the side where it stands.
            let (after, before) = (to - may, from + may);
            if after <= first && (from + to) / 2.0 < first {
                out[along] = a.max(after);
            } else if before >= last {
                out[along + 2] = b.min(before);
            }
        }
        Rect {
            x: out[0],
            y: out[1],
            width: out[2] - out[0],
            height: out[3] - out[1],
        }
    }

    /// `r`, a box of a match on line `li`, made to reach every letter of the
    /// match and no letter beside it.
    ///
    /// The box is as tall as the size of the letters says. In lines set close
    /// together that reached the tails of the line above, and the page view
    /// takes out every letter a box touches: one word redacted in a Google
    /// Docs file took the ل and the ن above it along, and a word in brackets
    /// its bracket. In Nastaliq a word climbs out of the box, and its first
    /// letters stayed in sight (2027-01-01).
    fn fit(&self, r: Rect, li: usize, line: &TextLine) -> Rect {
        let Some(own) = self.lines.get(li) else {
            return r;
        };
        let boxed = [r.x, r.y, r.x + r.width, r.y + r.height];
        if self.hidden(&boxed) {
            return r;
        }
        let Some((along, across, size)) = axes(line) else {
            return r;
        };
        // How far outside the box a letter of the line stands: one that is
        // hardly out may be a letter of the match that leans. Told by its
        // place in the line, where it has one, and not by its ink: taken for
        // a neighbour by its ink, the ح of «الحداد» in Amiri stayed on the
        // page when «حداد» was redacted (2027-01-01).
        let middle = |i: &LetterInk| (i.ink[along] + i.ink[along + 2]) / 2.0;
        let place = |i: &LetterInk| match i.place {
            Some((x, y)) => [x, y][along],
            None => middle(i),
        };
        let out = |i: &LetterInk| (boxed[along] - place(i)).max(place(i) - boxed[along + 2]);
        let of_word: Vec<&LetterInk> = own.iter().filter(|i| out(i) <= 0.0).collect();
        let word: Vec<[f32; 4]> = of_word.iter().map(|i| i.ink).collect();
        let places: Vec<f32> = of_word.iter().map(|i| place(i)).collect();
        let beside: Vec<[f32; 4]> = own
            .iter()
            .filter(|i| out(i) > 0.03 * size)
            .map(|i| i.ink)
            .collect();
        let others: Vec<[f32; 4]> = (self.lines.iter().enumerate())
            .filter(|(k, _)| *k != li)
            .flat_map(|(_, inks)| inks)
            .map(|i| i.ink)
            .collect();
        if word.is_empty() {
            return r;
        }
        // Across first, as far as the letters paint but never more than this
        // past the line, whatever a font draws; then along.
        let mut fitted = boxed;
        for i in &word {
            fitted[across] = fitted[across].min(i[across] - CLEAR);
            fitted[across + 2] = fitted[across + 2].max(i[across + 2] + CLEAR);
        }
        let reach = 2.0 * size;
        fitted[across] = fitted[across].max(boxed[across] - reach);
        fitted[across + 2] = fitted[across + 2].min(boxed[across + 2] + reach);
        draw_in(&mut fitted, across, &word, &[], &others);
        draw_in(&mut fitted, along, &word, &places, &beside);
        Rect {
            x: fitted[0],
            y: fitted[1],
            width: fitted[2] - fitted[0],
            height: fitted[3] - fitted[1],
        }
    }
}

/// Left between a box and a letter it must not touch, in points. The page view
/// measures a letter some tenths of a point wider than it is: at a tenth, the ا
/// that follows «الملف» in «الملفات» still went with it, at four it stays.
const CLEAR: f32 = 0.4;
/// How much of the room of a letter beside a shadowed word its box may lie
/// over, as a part: the redaction takes a letter with two fifths of it under a
/// mark, or its middle (`warraq_pdf::redaction`).
const TOUCHED: f32 = 0.38;
/// How far inside the box the middle of each letter of the word stays, in points.
const INSIDE: f32 = 0.2;

fn meet(a: &[f32; 4], b: &[f32; 4]) -> bool {
    a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
}

/// Brings in the two sides of `boxed` along `axis` (0 for x, 1 for y), off the
/// `others` it meets, as far as it still holds the middle of every letter of
/// `word` and every one of `places`, where they stand: the page view takes out a letter that a box touches, the engine's
/// own redaction, the iPhone's, one whose middle it holds. Another that stands
/// through the word's own letters stays in: no box takes them and leaves it.
fn draw_in(
    boxed: &mut [f32; 4],
    axis: usize,
    word: &[[f32; 4]],
    places: &[f32],
    others: &[[f32; 4]],
) {
    let (mut latest, mut earliest) = (f32::MAX, f32::MIN);
    let (mut first, mut last) = (f32::MAX, f32::MIN);
    for i in word {
        let middle = (i[axis] + i[axis + 2]) / 2.0;
        latest = latest.min(middle);
        earliest = earliest.max(middle);
        first = first.min(i[axis]);
        last = last.max(i[axis + 2]);
    }
    for place in places {
        latest = latest.min(*place);
        earliest = earliest.max(*place);
    }
    // One that only just touches counts as met: see `CLEAR`.
    let [x0, y0, x1, y1] = *boxed;
    let whole = [x0 - CLEAR, y0 - CLEAR, x1 + CLEAR, y1 + CLEAR];
    for i in others.iter().filter(|i| meet(i, &whole)) {
        let (after, before) = (i[axis + 2] + CLEAR, i[axis] - CLEAR);
        if i[axis] + i[axis + 2] < first + last {
            if after <= latest {
                boxed[axis] = boxed[axis].max(after);
            }
        } else if before >= earliest {
            boxed[axis + 2] = boxed[axis + 2].min(before);
        }
    }
}

fn find(doc: &Document, a: Find) -> Result<Reply, CoreError> {
    let mut finders: Vec<Finder> = vec![];
    for name in &a.patterns {
        let kind = Kind::from_key(name)
            .ok_or_else(|| CoreError::Args(format!("no pattern called {name}")))?;
        finders.push(Finder::ready_made(kind));
    }
    if let Some(custom) = a.custom.as_deref().filter(|c| !c.trim().is_empty()) {
        finders.push(Finder::custom(custom)?);
    }
    let query = a.query.trim();
    if query.is_empty() && finders.is_empty() {
        return Err(CoreError::Args(
            "give words to find, a pattern, or both".into(),
        ));
    }
    let pages: Vec<usize> = match a.pages {
        Some(p) => p.into_iter().filter(|i| *i < doc.page_count()).collect(),
        None => (0..doc.page_count()).collect(),
    };
    let opts = SearchNormalization::default();
    let mut found: Vec<Found> = vec![];
    let mut total = 0usize;
    for page in pages {
        // Every glyph of the page, once: its text — other programs' running
        // heads, footers and watermarks included — and, read apart, the page
        // marks محرر PDF drew (a header, a footer, Bates numbers, a
        // watermark), which carry names and numbers as much as the page.
        let body = doc.text_lines(page)?;
        let first_mark = body.len();
        // A shadowed title is on the page twice, and is read once.
        let (marks, copies) = doc.mark_lines_and_copies(page)?;
        let lines: Vec<TextLine> = body.into_iter().chain(marks).collect();
        let shown = doc.page_size(page)?;
        let rotation = doc.pdf.page_rotation(page).unwrap_or(0);
        let texts: Vec<String> = lines.iter().map(|l| l.text.clone()).collect();
        // Read when the page has a match: it costs drawing every letter.
        let mut inks: Option<Inks> = None;
        // (line, first char, end char, kind)
        let mut hits: Vec<(usize, usize, usize, &'static str)> = vec![];
        if !query.is_empty() {
            for m in find_in_lines(&texts, query, &opts) {
                let line = &texts[m.line];
                let start = line[..m.start].chars().count();
                let end = start + line[m.start..m.end].chars().count();
                hits.push((m.line, start, end, "text"));
            }
        }
        for finder in &finders {
            let kind = finder.kind.map(Kind::key).unwrap_or("custom");
            for (li, text) in texts.iter().enumerate() {
                for (start, end) in finder.find(text) {
                    hits.push((li, start, end, kind));
                }
            }
        }
        for (li, start, end, kind) in merged(hits) {
            total += 1;
            if found.len() >= MAX_MATCHES {
                continue;
            }
            let chars: Vec<char> = texts[li].chars().collect();
            let slice = |from: usize, to: usize| -> String { chars[from..to].iter().collect() };
            if inks.is_none() {
                inks = Some(Inks::of(doc, page, lines.len())?);
            }
            let rects = match_boxes(&lines[li], start, end)
                .into_iter()
                .map(|r| {
                    let fitted = inks.as_ref().map_or(r, |inks| inks.fit(r, li, &lines[li]));
                    let boxed = match &inks {
                        Some(inks) if !copies.is_empty() => {
                            let boxed = with_copies(fitted, r, &copies);
                            inks.off_beside(boxed, r, li, &lines[li], &copies)
                        }
                        _ => with_copies(fitted, r, &copies),
                    };
                    unrotate(boxed, rotation, shown)
                })
                .collect();
            found.push(Found {
                page,
                text: slice(start, end),
                before: slice(start.saturating_sub(CONTEXT), start),
                after: slice(end, (end + CONTEXT).min(chars.len())),
                kind,
                page_mark: li >= first_mark,
                rects,
            });
        }
    }
    Reply::of(&serde_json::json!({ "matches": found, "total": total }))
}

/// The boxes `redact.words` takes at most: a selection has one a line.
const MAX_CHOSEN: usize = 5_000;

#[derive(Deserialize)]
struct Chosen {
    page: usize,
    /// Boxes round words, in points from the top-left of the page as stored.
    boxes: Vec<Rect>,
}

/// The words whose letters have their middle in `boxes`, and the boxes that
/// hold all of each and nothing of its neighbours: what `find` answers for
/// words that were looked for, for words a finger chose. The iPhone's page
/// view boxes a word by its font's height, which in lines set close reaches the
/// next one and in Nastaliq leaves the word's first letters out.
fn words(doc: &Document, a: Chosen) -> Result<Reply, CoreError> {
    if a.page >= doc.page_count() {
        return Err(CoreError::Args(format!("no page {}", a.page)));
    }
    if a.boxes.len() > MAX_CHOSEN {
        return Err(CoreError::Args("too many boxes for one mark".into()));
    }
    let boxes: Vec<Rect> = (a.boxes.into_iter())
        .filter(|b| [b.x, b.y, b.width, b.height].iter().all(|v| v.is_finite()))
        .collect();
    let body = doc.text_lines(a.page)?;
    let (marks, copies) = doc.mark_lines_and_copies(a.page)?;
    let lines: Vec<TextLine> = body.into_iter().chain(marks).collect();
    let shown = doc.page_size(a.page)?;
    let rotation = doc.pdf.page_rotation(a.page).unwrap_or(0);
    let inks = Inks::of(doc, a.page, lines.len())?;
    let (mut said, mut rects) = (vec![], vec![]);
    for (li, line) in lines.iter().enumerate() {
        let held: Vec<bool> = (char_rects(line).into_iter())
            .map(|r| super::view::is_in(&boxes, unrotate(r, rotation, shown)))
            .collect();
        let chars: Vec<char> = line.text.chars().collect();
        // A space at an end of the words is none of them.
        let inked = |i: &usize| held[*i] && !chars[*i].is_whitespace();
        let n = held.len().min(chars.len());
        let (Some(first), Some(last)) = ((0..n).find(inked), (0..n).rev().find(inked)) else {
            continue;
        };
        said.push(
            (first..=last)
                .filter(|i| held[*i])
                .map(|i| chars[i])
                .collect::<String>(),
        );
        let mut start = first;
        while start <= last {
            let end = (start..=last).find(|i| !held[*i]).unwrap_or(last + 1);
            for r in match_boxes(line, start, end) {
                let fitted = inks.fit(r, li, line);
                rects.push(unrotate(with_copies(fitted, r, &copies), rotation, shown));
            }
            start = (end..=last).find(|i| held[*i]).unwrap_or(last + 1);
        }
    }
    Reply::of(&serde_json::json!({ "text": said.join("\n"), "rects": rects }))
}

/// Hits in reading order, each stretch of text once: hits on one line
/// that overlap become one, from the first's start to the furthest end —
/// what any finder matched is kept. It is named by the first.
fn merged(
    mut hits: Vec<(usize, usize, usize, &'static str)>,
) -> Vec<(usize, usize, usize, &'static str)> {
    hits.sort_by_key(|h| (h.0, h.1, std::cmp::Reverse(h.2)));
    let mut out: Vec<(usize, usize, usize, &'static str)> = Vec::with_capacity(hits.len());
    for hit in hits {
        match out.last_mut() {
            Some(last) if last.0 == hit.0 && hit.1 < last.2 => last.2 = last.2.max(hit.2),
            _ => out.push(hit),
        }
    }
    out
}

pub fn call(
    doc: &mut Document,
    name: &str,
    json: &str,
    _blobs: Vec<Vec<u8>>,
) -> Result<Reply, CoreError> {
    match name {
        "find" => find(doc, args(json)?),
        "words" => words(doc, args(json)?),
        _ => Err(CoreError::UnknownOp(format!("redact.{name}"))),
    }
}

#[derive(Deserialize, Default)]
struct Password {
    #[serde(default)]
    password: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyMark {
    page: usize,
    rects: Vec<Rect>,
    /// An area a person drew: it takes every letter it touches, as one that
    /// waits in the file does, and not only those it holds enough of.
    #[serde(default)]
    by_hand: bool,
}

#[derive(Deserialize, Default)]
struct Apply {
    #[serde(default)]
    password: Option<String>,
    /// Each mark's boxes, as `redact.find` answers a match's.
    #[serde(default)]
    marks: Vec<ApplyMark>,
    /// The colour painted over each mark, `#rrggbb`; none with `null`.
    #[serde(default = "black")]
    fill: Option<String>,
}

fn black() -> Option<String> {
    Some("#000000".into())
}

/// `#rrggbb` as RGB from 0 to 1.
fn rgb(hex: &str) -> Result<[f32; 3], CoreError> {
    let h = hex.trim_start_matches('#');
    let channel = |i: usize| {
        h.get(i..i + 2)
            .and_then(|c| u8::from_str_radix(c, 16).ok())
            .map(|v| v as f32 / 255.0)
    };
    match (h.len(), channel(0), channel(2), channel(4)) {
        (6, Some(r), Some(g), Some(b)) => Ok([r, g, b]),
        _ => Err(CoreError::Args(format!("{hex} is not a colour"))),
    }
}

/// Boxes taken at most in one redaction.
const MAX_MARKS: usize = 20_000;

#[derive(Deserialize, Default)]
struct Scrub {
    #[serde(default)]
    password: Option<String>,
    /// The kinds to remove, by the names `redact.inspect` gives them.
    #[serde(default)]
    remove: Vec<String>,
}

/// A detail of a finding, as the interface reads it: the core's own word,
/// an annotation's kind or a property's key — each for it to say in the
/// person's language — or a name from the file, shown as it is. A date
/// property also comes as the moment it names (ISO 8601, UTC).
fn detail_json(detail: &warraq_pdf::Detail) -> serde_json::Value {
    use warraq_pdf::Detail;
    match detail {
        Detail::Word(word, count) => serde_json::json!({ "word": word, "count": count }),
        Detail::Subtype(name, count) => serde_json::json!({ "subtype": name, "count": count }),
        Detail::Property(key, value) => {
            let date = matches!(key.as_str(), "CreationDate" | "ModDate")
                .then(|| warraq_sign::time::parse_pdf_date(value))
                .flatten()
                .map(warraq_sign::time::iso);
            serde_json::json!({ "property": key, "value": value, "date": date })
        }
        Detail::Name(name) => serde_json::json!({ "name": name }),
    }
}

/// The redactions that wait in the file, as the page view keeps its marks.
#[derive(Deserialize, Default)]
struct ApplyWaiting {
    #[serde(default)]
    password: Option<String>,
    /// Their names (`/NM`); all of them when absent.
    #[serde(default)]
    names: Option<Vec<String>>,
}

/// A letter of `inks` that one of `areas` touches goes whole, as where a person
/// drew the mark it was meant to go; one point in each says which. Where the line
/// has it, if it can: its ink may lie under another letter.
fn touched(areas: &[[f32; 4]], inks: &[Vec<LetterInk>]) -> Vec<(f32, f32)> {
    inks.iter()
        .flatten()
        .filter(|letter| areas.iter().any(|area| meet(area, &letter.ink)))
        .map(|letter| {
            let i = letter.ink;
            let middle = ((i[0] + i[2]) / 2.0, (i[1] + i[3]) / 2.0);
            letter.place.unwrap_or(middle)
        })
        .collect()
}

/// A page and a point in a letter on it, from the top-left of the page as stored.
type InLetter = (usize, (f32, f32));

/// The letters that `areas` touch, boxes drawn by hand on pages as stored: a
/// point in each, on its page as stored. What the letters paint is known to the
/// reader that draws them, and it reads only the pages with such a box.
fn letters_under(
    pdf: &[u8],
    password: Option<&str>,
    doc: &warraq_pdf::PdfDocument,
    areas: &[(usize, Rect)],
) -> Result<Vec<InLetter>, CoreError> {
    let mut letters = vec![];
    if areas.is_empty() {
        return Ok(letters);
    }
    let read = Document::open(pdf.to_vec(), password)?;
    let pages: BTreeSet<usize> = areas.iter().map(|(page, _)| *page).collect();
    for page in pages {
        let inks = read.line_inks(page)?;
        let shown = read.page_size(page)?;
        let rotation = doc.page_rotation(page).unwrap_or(0);
        let here: Vec<[f32; 4]> = (areas.iter().filter(|(p, _)| *p == page))
            .map(|(_, stored)| {
                let r = rotate(*stored, rotation, shown);
                [r.x, r.y, r.x + r.width, r.y + r.height]
            })
            .collect();
        for (x, y) in touched(&here, &inks) {
            let at = Rect {
                x,
                y,
                width: 0.0,
                height: 0.0,
            };
            let at = unrotate(at, rotation, shown);
            letters.push((page, (at.x, at.y)));
        }
    }
    Ok(letters)
}

/// Whose each dot and vowel sign on `pages` is, as their ink tells it. Asked
/// for only when a redaction met one between a letter that goes and one that
/// stays: drawing every letter of a page costs more than redacting it.
///
/// A page that cannot be read tells nothing, and its signs go with either
/// letter, as they did in the redaction that asked.
fn signs_on(
    doc: &warraq_pdf::PdfDocument,
    pdf: &[u8],
    password: Option<&str>,
    pages: std::collections::BTreeSet<usize>,
) -> Vec<warraq_pdf::SignOf> {
    let Ok(read) = Document::open(pdf.to_vec(), password) else {
        return vec![];
    };
    let mut out = vec![];
    for page in pages {
        let (Ok(signs), Ok(shown)) = (read.signs_of(page), read.page_size(page)) else {
            continue;
        };
        let rotation = doc.page_rotation(page).unwrap_or(0);
        let stored = |(x, y): (f32, f32)| {
            let at = Rect {
                x,
                y,
                width: 0.0,
                height: 0.0,
            };
            let at = unrotate(at, rotation, shown);
            (at.x, at.y)
        };
        out.extend(signs.iter().map(|[sign, letter]| warraq_pdf::SignOf {
            page,
            sign: stored(*sign),
            letter: stored(*letter),
        }));
    }
    out
}

fn apply_waiting(pdf: Vec<u8>, a: ApplyWaiting) -> Result<Reply, CoreError> {
    let pdf = std::sync::Arc::new(pdf);
    let doc = warraq_pdf::PdfDocument::open(pdf.clone(), a.password.as_deref())?;
    let chosen: Vec<warraq_pdf::WaitingRedaction> = doc
        .waiting_redactions()?
        .into_iter()
        .filter(|w| {
            (a.names.as_ref()).is_none_or(|n| w.name.as_ref().is_some_and(|name| n.contains(name)))
        })
        .collect();
    let boxes = chosen.iter().map(|w| w.boxes.len()).sum::<usize>();
    if boxes > MAX_MARKS {
        return Err(CoreError::Args("too many marks for one redaction".into()));
    }
    if chosen.is_empty() {
        return Reply::of(&serde_json::json!({ "applied": 0 }));
    }
    let signed = doc.hidden_report().signed;
    let areas: Vec<(usize, Rect)> = (chosen.iter().filter(|w| w.area))
        .flat_map(|w| {
            w.boxes.iter().map(|[x, y, width, height]| {
                let (x, y, width, height) = (*x, *y, *width, *height);
                (
                    w.page,
                    Rect {
                        x,
                        y,
                        width,
                        height,
                    },
                )
            })
        })
        .collect();
    let letters = letters_under(&pdf, a.password.as_deref(), &doc, &areas)?;
    let boxes: Vec<(usize, [f32; 4])> = chosen
        .iter()
        .flat_map(|w| w.boxes.iter().map(|b| (w.page, *b)))
        .collect();
    let still = still_said(&doc, a.password.as_deref(), &boxes);
    let (mut bytes, mut r) = doc.waiting_applied(&chosen, &letters, &[])?;
    if r.between > 0 {
        let pages = chosen.iter().map(|w| w.page).collect();
        let signs = signs_on(&doc, &pdf, a.password.as_deref(), pages);
        (bytes, r) = doc.waiting_applied(&chosen, &letters, &signs)?;
    }
    Ok(Reply::of(&serde_json::json!({
        "applied": chosen.len(),
        "pages": r.pages,
        "glyphs": r.glyphs,
        "runs": r.runs,
        "images": r.images,
        "imagesRemoved": r.images_removed,
        "paths": r.paths,
        "annotations": r.annotations,
        "comments": r.comments,
        "fields": r.fields,
        "bookmarksSaying": still.bookmarks,
        "propertiesSaying": still.properties,
        "signed": signed,
        "size": bytes.len(),
    }))?
    .with_blob(bytes))
}

/// The marks `a` names, one for each box.
fn marks_of(a: &Apply) -> Result<Vec<warraq_pdf::RedactMark>, CoreError> {
    let marks: Vec<warraq_pdf::RedactMark> = a
        .marks
        .iter()
        .flat_map(|m| {
            m.rects.iter().map(move |r| warraq_pdf::RedactMark {
                page: m.page,
                rect: [r.x, r.y, r.width, r.height],
            })
        })
        .collect();
    if marks.is_empty() {
        return Err(CoreError::Args("nothing is marked".into()));
    }
    if marks.len() > MAX_MARKS {
        return Err(CoreError::Args("too many marks for one redaction".into()));
    }
    Ok(marks)
}

pub fn call_static(name: &str, json: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
    let pdf = || {
        blobs
            .first()
            .cloned()
            .ok_or_else(|| CoreError::Args(format!("redact.{name} takes the PDF")))
    };
    match name {
        "apply" => {
            let a: Apply = args(json)?;
            let marks = marks_of(&a)?;
            let fill = a.fill.as_deref().map(rgb).transpose()?;
            let pdf = std::sync::Arc::new(pdf()?);
            let doc = warraq_pdf::PdfDocument::open(pdf.clone(), a.password.as_deref())?;
            if doc.was_encrypted() {
                return Reply::of(&serde_json::json!({ "refused": "protected" }));
            }
            let signed = doc.hidden_report().signed;
            let areas: Vec<(usize, Rect)> = (a.marks.iter().filter(|m| m.by_hand))
                .flat_map(|m| m.rects.iter().map(|r| (m.page, *r)))
                .collect();
            let letters = letters_under(&pdf, a.password.as_deref(), &doc, &areas)?;
            let boxes: Vec<(usize, [f32; 4])> = marks.iter().map(|m| (m.page, m.rect)).collect();
            let still = still_said(&doc, a.password.as_deref(), &boxes);
            let (mut bytes, mut r) = doc.redacted_knowing(&marks, fill, &letters, &[])?;
            if r.between > 0 {
                let pages = marks.iter().map(|m| m.page).collect();
                let signs = signs_on(&doc, &pdf, a.password.as_deref(), pages);
                (bytes, r) = doc.redacted_knowing(&marks, fill, &letters, &signs)?;
            }
            Ok(Reply::of(&serde_json::json!({
                "pages": r.pages,
                "glyphs": r.glyphs,
                "runs": r.runs,
                "images": r.images,
                "imagesRemoved": r.images_removed,
                "paths": r.paths,
                "annotations": r.annotations,
                "comments": r.comments,
                "fields": r.fields,
                "bookmarksSaying": still.bookmarks,
                "propertiesSaying": still.properties,
                "signed": signed,
                "size": bytes.len(),
            }))?
            .with_blob(bytes))
        }
        "applyWaiting" => apply_waiting(pdf()?, args(json)?),
        "inspect" => {
            let a: Password = args(json)?;
            let doc = warraq_pdf::PdfDocument::open(pdf()?, a.password.as_deref())?;
            let r = doc.hidden_report();
            let findings: Vec<serde_json::Value> = r
                .findings
                .iter()
                .map(|f| {
                    serde_json::json!({
                        "kind": f.kind.key(),
                        "count": f.count,
                        "details": f.details.iter().map(detail_json).collect::<Vec<_>>(),
                    })
                })
                .collect();
            Reply::of(&serde_json::json!({
                "findings": findings,
                "revisions": r.revisions,
                "unreachable": r.unreachable,
                "signed": r.signed,
                "protected": r.protected,
            }))
        }
        "scrub" => {
            let a: Scrub = args(json)?;
            let mut remove = BTreeSet::new();
            for key in &a.remove {
                remove.insert(
                    Hidden::from_key(key)
                        .ok_or_else(|| CoreError::Args(format!("nothing called {key}")))?,
                );
            }
            let doc = warraq_pdf::PdfDocument::open(pdf()?, a.password.as_deref())?;
            if doc.was_encrypted() {
                return Reply::of(&serde_json::json!({ "refused": "protected" }));
            }
            let bytes = doc.without_hidden(&remove)?;
            Ok(Reply::of(&serde_json::json!({ "size": bytes.len() }))?.with_blob(bytes))
        }
        _ => Err(CoreError::UnknownOp(format!("redact.{name}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contract() -> Document {
        let bytes = std::fs::read(format!(
            "{}/../../../tests/fixtures/redact/contract.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        Document::open(bytes, None).unwrap()
    }

    fn matches(doc: &mut Document, args: serde_json::Value) -> Vec<serde_json::Value> {
        let reply = doc.call("redact.find", &args.to_string(), vec![]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
        v["matches"].as_array().unwrap().clone()
    }

    fn rect(m: &serde_json::Value) -> (f64, f64, f64, f64) {
        let r = &m["rects"][0];
        let f = |k: &str| r[k].as_f64().unwrap();
        (f("x"), f("y"), f("width"), f("height"))
    }

    /// Words are found as the find bar finds them — the Arabic without its
    /// diacritics or letter variants — and each comes with the box its
    /// glyphs were drawn in, not its line's.
    #[test]
    fn words_are_found_arabic_aware_with_the_boxes_of_their_glyphs() {
        let mut doc = contract();
        // Case does not matter: the name is found in the email address too.
        let found = matches(&mut doc, serde_json::json!({ "query": "Haddad" }));
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found[0]["text"], "Haddad");
        assert_eq!(found[1]["text"], "haddad");
        assert_eq!(found[0]["rects"].as_array().unwrap().len(), 1);
        assert_eq!(found[0]["page"], 0);
        let (x, y, w, h) = rect(&found[0]);
        // The first line, set at 56 pt from the left, 62 pt from the top.
        assert!(x > 200.0 && x + w < 330.0, "{x} {w}");
        assert!(y > 40.0 && y < 70.0 && h < 20.0, "{y} {h}");
        assert!(w > 30.0 && w < 60.0, "six letters of 12 pt Helvetica: {w}");

        // Written without the shadda and with a plain alef: still found.
        let found = matches(&mut doc, serde_json::json!({ "query": "وراق" }));
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0]["text"], "ورّاق");
        let found = matches(&mut doc, serde_json::json!({ "query": "نادية" }));
        assert_eq!(found.len(), 1, "{found:?}");
        let (x, y, w, _) = rect(&found[0]);
        // The line starts at 540 pt and runs leftwards: its last word is at
        // its left end, well short of where it began.
        assert!(x + w < 400.0 && x > 150.0, "{x} {w}");
        assert!(w > 20.0 && w < 60.0, "{w}");
        assert!(y > 320.0 && y < 360.0, "{y}");
    }

    #[test]
    fn patterns_find_emails_phones_ids_ibans_cards_and_dates() {
        let mut doc = contract();
        let kinds = |doc: &mut Document, p: &str| -> Vec<String> {
            matches(doc, serde_json::json!({ "patterns": [p] }))
                .iter()
                .map(|m| m["text"].as_str().unwrap().to_string())
                .collect()
        };
        assert_eq!(
            kinds(&mut doc, "email"),
            ["nadia.haddad@example.com", "nadia@example.sa"]
        );
        assert_eq!(kinds(&mut doc, "phone"), ["+966 50 123 4567", "٠٥٠١٢٣٤٥٦٧"]);
        assert_eq!(kinds(&mut doc, "iban"), ["SA03 8000 0000 6080 1016 7519"]);
        assert_eq!(kinds(&mut doc, "card"), ["4111 1111 1111 1111"]);
        assert_eq!(kinds(&mut doc, "nationalId"), ["1012345678"]);
        assert_eq!(kinds(&mut doc, "date"), ["16/09/2026", "١٦ سبتمبر ٢٠٢٦"]);
        let custom = matches(&mut doc, serde_json::json!({ "custom": "Warraq \\w+" }));
        assert_eq!(custom[0]["text"], "Warraq Labs");
        assert_eq!(custom[0]["kind"], "custom");
        assert!(doc
            .call("redact.find", r#"{"custom":"(unclosed"}"#, vec![])
            .is_err());
        assert!(doc.call("redact.find", "{}", vec![]).is_err());
    }

    fn turned() -> Document {
        let bytes = std::fs::read(format!(
            "{}/../../../tests/fixtures/redact/turned.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        Document::open(bytes, None).unwrap()
    }

    fn rects(m: &serde_json::Value) -> Vec<(f64, f64, f64, f64)> {
        m["rects"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                let f = |k: &str| r[k].as_f64().unwrap();
                (f("x"), f("y"), f("width"), f("height"))
            })
            .collect()
    }

    /// Helvetica's advance widths (thousandths of the size), for the
    /// letters of the turned fixture.
    fn helvetica(c: char) -> f64 {
        match c {
            'N' | 'H' => 722.0,
            'i' => 222.0,
            't' | ' ' => 278.0,
            'k' | 's' => 500.0,
            'r' => 333.0,
            _ => 556.0,
        }
    }

    /// The middle of each glyph of `line`, drawn at 12 pt from `(x, y)`
    /// along the angle `degrees`, in points from the top-left of a 792-pt
    /// page as stored: `(char, x, y)`.
    fn centres(line: &str, x: f64, y: f64, degrees: f64) -> Vec<(char, f64, f64)> {
        let (s, c) = degrees.to_radians().sin_cos();
        let mut along = 0.0;
        line.chars()
            .map(|ch| {
                let w = helvetica(ch) * 12.0 / 1000.0;
                let (u, v) = (along + w / 2.0, 0.35 * 12.0);
                along += w;
                (ch, x + c * u - s * v, 792.0 - (y + s * u + c * v))
            })
            .collect()
    }

    fn inside(r: &[(f64, f64, f64, f64)], (x, y): (f64, f64)) -> bool {
        r.iter()
            .any(|(rx, ry, w, h)| x >= *rx && x <= rx + w && y >= *ry && y <= ry + h)
    }

    /// On a page turned by `/Rotate`, horizontal text reads turned: its
    /// box is still where its glyphs are stored — the same, turned 90, 180
    /// or 270 degrees, as on the level page.
    #[test]
    fn a_word_on_a_turned_page_is_boxed_where_it_is_stored() {
        let mut doc = turned();
        let found = matches(
            &mut doc,
            serde_json::json!({ "query": "Haddad", "pages": [0, 1, 2, 3] }),
        );
        assert_eq!(found.len(), 4, "{found:?}");
        let level = rects(&found[0]);
        assert_eq!(level.len(), 1);
        let (x, y, w, h) = level[0];
        // "Nadia " is 34.7 pt of 12 pt Helvetica; "Haddad" 42 pt.
        assert!((x - 106.7).abs() < 2.0 && (w - 42.0).abs() < 3.0, "{x} {w}");
        assert!(y > 75.0 && y + h < 100.0, "{y} {h}");
        for (page, m) in found.iter().enumerate().skip(1) {
            assert_eq!(m["page"], page);
            let r = rects(m);
            assert_eq!(r.len(), 1, "page {page}: {r:?}");
            let d = |a: f64, b: f64| (a - b).abs() < 0.75;
            assert!(
                d(r[0].0, x) && d(r[0].1, y) && d(r[0].2, w) && d(r[0].3, h),
                "page {page} turned {}: {:?} against {:?}",
                page * 90,
                r[0],
                level[0]
            );
        }
    }

    /// A page whose lines all slant, as a crooked scan's text layer does,
    /// and a line up a page's margin: the boxes cover the word's glyphs, and
    /// none of its neighbours' — on its line or on the lines about it.
    #[test]
    fn a_word_on_a_slanting_or_upright_line_is_boxed_on_its_glyphs() {
        let mut doc = turned();
        let line = "Nadia Haddad keeps the rest";
        for (page, degrees, x, y) in [(4, 8.0, 72.0, 700.0), (5, 90.0, 540.0, 200.0)] {
            let found = matches(
                &mut doc,
                serde_json::json!({ "query": "Haddad", "pages": [page] }),
            );
            let others: Vec<(char, f64, f64)> = if page == 4 {
                [
                    centres("Line above stays", 72.0, 740.0, 8.0),
                    centres("Line below stays", 72.0, 660.0, 8.0),
                ]
                .concat()
            } else {
                centres("Text beside it stays", 400.0, 260.0, 0.0)
            };
            let glyphs = centres(line, x, y, degrees);
            let word = &glyphs[6..12];
            let m = found
                .iter()
                .find(|m| {
                    let r = rects(m);
                    !r.is_empty() && inside(&r, (word[0].1, word[0].2))
                })
                .unwrap_or_else(|| panic!("{degrees}°: no box on the word: {found:?}"));
            let r = rects(m);
            for (ch, cx, cy) in word {
                assert!(
                    inside(&r, (*cx, *cy)),
                    "{degrees}°: {ch} is left out: {r:?}"
                );
            }
            // The neighbours on its line, and every glyph of the others.
            for (ch, cx, cy) in [glyphs[4], glyphs[13]].iter().chain(&others) {
                assert!(
                    !inside(&r, (*cx, *cy)),
                    "{degrees}°: {ch} is taken too: {r:?}"
                );
            }
            // Short enough to stay on its line.
            for (_, _, w, h) in &r {
                assert!(w.min(*h) < 20.0, "{degrees}°: a box {w} by {h}");
            }
        }
    }

    /// A footer another program marked as an artifact, as Word does, is
    /// searched as the page's text; a page mark محرر PDF drew is searched
    /// too, read apart from the page and said to be one. Each is boxed where
    /// it is drawn, and found once.
    #[test]
    fn footers_and_page_marks_are_searched_too() {
        let mut doc = turned();
        let found = matches(
            &mut doc,
            serde_json::json!({ "query": "Haddad", "patterns": ["phone"], "pages": [5] }),
        );
        let texts: Vec<&str> = found.iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(texts.len(), 3, "{found:?}");
        let footer: Vec<&serde_json::Value> = found
            .iter()
            .filter(|m| {
                let r = rects(m);
                !r.is_empty() && r.iter().all(|(_, y, _, _)| *y > 730.0)
            })
            .collect();
        let at_foot: Vec<&str> = footer.iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(at_foot, ["Haddad", "+966 50 123 4567"], "{found:?}");
        assert!(found.iter().all(|m| m["pageMark"] == false));

        let amiri = std::fs::read(format!(
            "{}/../../../tests/fonts/Amiri-Regular.ttf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let file = std::fs::read(format!(
            "{}/../../../tests/fixtures/redact/contract.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let marked = crate::call_static(
            "marks.add",
            &serde_json::json!({
                "mark": { "kind": "header", "slots": ["", "Prepared by Samir Qasim", ""], "size": 10 },
                "fontBlob": 1,
            })
            .to_string(),
            vec![file, amiri],
        )
        .unwrap();
        let mut doc = Document::open(marked.blobs[0].clone(), None).unwrap();
        let found = matches(&mut doc, serde_json::json!({ "query": "Qasim" }));
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0]["pageMark"], true);
        assert!(!rects(&found[0]).is_empty());
    }

    /// Hits of different finders that overlap are one match, as far as
    /// either reaches: none of what a finder matched is left unmarked.
    #[test]
    fn overlapping_hits_become_one_match_as_long_as_both() {
        let mut doc = contract();
        let found = matches(
            &mut doc,
            serde_json::json!({ "query": "Contact: nadia", "patterns": ["email"] }),
        );
        let texts: Vec<&str> = found.iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert!(
            texts.contains(&"Contact: nadia.haddad@example.com"),
            "{texts:?}"
        );
        let found = matches(
            &mut doc,
            serde_json::json!({ "query": "IBAN SA03", "patterns": ["iban"] }),
        );
        let texts: Vec<&str> = found.iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["IBAN SA03 8000 0000 6080 1016 7519"]);
        assert_eq!(
            merged(vec![
                (0, 0, 9, "text"),
                (0, 5, 34, "iban"),
                (0, 40, 44, "text"),
                (1, 0, 3, "text")
            ]),
            [(0, 0, 34, "text"), (0, 40, 44, "text"), (1, 0, 3, "text")]
        );
    }

    /// The report says what the core found in words the interface can put
    /// in the person's language: its own terms, the kinds of annotation, the
    /// keys of properties — apart from the file's own names and values.
    #[test]
    fn the_report_details_are_words_kinds_properties_and_names() {
        let file = std::fs::read(format!(
            "{}/../../../tests/fixtures/hidden/everything.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let reply = crate::call_static("redact.inspect", "{}", vec![file]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
        let details = |kind: &str| -> Vec<serde_json::Value> {
            v["findings"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["kind"] == kind)
                .unwrap()["details"]
                .as_array()
                .unwrap()
                .clone()
        };
        let metadata = details("metadata");
        assert!(metadata.contains(&serde_json::json!({
            "property": "Title", "value": "INFO-TITLE-SECRET", "date": null
        })));
        // A date as the moment it is, for the interface to write its way.
        assert!(metadata.contains(&serde_json::json!({
            "property": "CreationDate",
            "value": "D:20240101120000+03'00'",
            "date": "2024-01-01T09:00:00Z"
        })));
        assert!(metadata.contains(&serde_json::json!({ "word": "XMP", "count": 1 })));
        assert_eq!(
            details("comments"),
            [serde_json::json!({ "subtype": "Text", "count": 1 })]
        );
        assert_eq!(
            details("hiddenLayers"),
            [serde_json::json!({ "name": "LAYERNAME-OFF-SECRET" })]
        );
        assert!(details("hiddenText").contains(&serde_json::json!({ "word": "white", "count": 1 })));
    }

    /// A mark drawn by hand over the edge of a word takes its letters whole,
    /// however the page is turned, and no other word's.
    #[test]
    fn a_mark_drawn_by_hand_takes_every_letter_it_touches() {
        let turned = std::fs::read(format!(
            "{}/../../../tests/fixtures/redact/turned.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let doc = Document::open(turned.clone(), None).unwrap();
        for page in 0..4 {
            let all = matches(
                &mut Document::open(turned.clone(), None).unwrap(),
                serde_json::json!({ "query": "Haddad", "pages": [page] }),
            );
            let (x, y, w, h) = rect(&all[0]);
            // Two slivers through the letters, either side of their middle:
            // too little of any for it to go by that.
            let turn = doc.pdf.page_rotation(page).unwrap() % 180 != 0;
            let (shown_w, shown_h) = doc.page_size(page).unwrap();
            let stored = f64::from(if turn { shown_w } else { shown_h });
            let mut file = lopdf::Document::load_mem(&turned).unwrap();
            let id = file.get_pages()[&(page as u32 + 1)];
            let slivers = [0.36, 0.6].map(|at| {
                let [sx, sy, sw, sh] = if turn {
                    [x + at * w, y + 1.0, 0.04 * w, h - 2.0]
                } else {
                    [x + 1.0, y + at * h, w - 2.0, 0.04 * h]
                };
                let mut mark = lopdf::Dictionary::new();
                mark.set("Subtype", lopdf::Object::Name(b"Redact".to_vec()));
                let corners = [sx, stored - sy - sh, sx + sw, stored - sy];
                let corners = corners.map(|v| lopdf::Object::Real(v as f32));
                mark.set("Rect", corners.to_vec());
                lopdf::Object::Dictionary(mark)
            });
            let held = file.get_dictionary_mut(id).unwrap();
            held.set("Annots", slivers.to_vec());
            let mut bytes = vec![];
            file.save_to(&mut bytes).unwrap();
            let reply = call_static("applyWaiting", "{}", vec![bytes]).unwrap();
            let after = Document::open(reply.blobs[0].clone(), None).unwrap();
            let text: String = (after.text_lines(page).unwrap().iter())
                .map(|l| format!("{}\n", l.text))
                .collect();
            assert!(!text.contains("Haddad"), "page {page}: {text}");
            assert!(!text.contains("dd"), "page {page}: {text}");
            assert!(text.contains("keeps the rest"), "page {page}: {text}");
        }
    }

    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    /// The same from a host that keeps its own marks: the iPhone's "Mark an
    /// area" went by a letter's middle and left the ones it only crossed.
    #[test]
    fn an_area_drawn_on_the_phone_takes_every_letter_it_touches() {
        let turned = corpus("fixtures/redact/turned.pdf");
        let doc = Document::open(turned.clone(), None).unwrap();
        for page in 0..4 {
            let all = matches(
                &mut Document::open(turned.clone(), None).unwrap(),
                serde_json::json!({ "query": "Haddad", "pages": [page] }),
            );
            let (x, y, w, h) = rect(&all[0]);
            let turn = doc.pdf.page_rotation(page).unwrap() % 180 != 0;
            let slivers: Vec<serde_json::Value> = [0.36, 0.6]
                .map(|at| {
                    let [x, y, width, height] = if turn {
                        [x + at * w, y + 1.0, 0.04 * w, h - 2.0]
                    } else {
                        [x + 1.0, y + at * h, w - 2.0, 0.04 * h]
                    };
                    serde_json::json!({ "x": x, "y": y, "width": width, "height": height })
                })
                .to_vec();
            let args = serde_json::json!({
                "marks": [{ "page": page, "rects": slivers, "byHand": true }]
            });
            let reply = call_static("apply", &args.to_string(), vec![turned.clone()]).unwrap();
            let after = Document::open(reply.blobs[0].clone(), None).unwrap();
            let text: String = (after.text_lines(page).unwrap().iter())
                .map(|l| format!("{}\n", l.text))
                .collect();
            assert!(!text.contains("Haddad"), "page {page}: {text}");
            assert!(!text.contains("dd"), "page {page}: {text}");
            assert!(text.contains("keeps the rest"), "page {page}: {text}");
        }
    }

    /// A word tapped on the phone is boxed by its font's height; what is marked
    /// is what Find and redact marks for the same word, in lines set close, in
    /// Nastaliq, and on a page that is turned.
    #[test]
    fn a_word_chosen_by_a_finger_is_marked_as_one_that_was_found() {
        for (name, pages) in [
            ("corpus/arabic/generated/chrome-nastaliq-urdu-prose.pdf", 1),
            (
                "corpus/arabic/generated/chrome-amiri-tashkeel-ligatures.pdf",
                1,
            ),
            ("fixtures/redact/names-after-al-amiri.pdf", 1),
            ("fixtures/redact/turned.pdf", 4),
            ("fixtures/redact/gradient-titles.pdf", 1),
        ] {
            let mut doc = Document::open(corpus(name), None).unwrap();
            let mut seen = 0;
            for page in 0..pages {
                let shown = doc.page_size(page).unwrap();
                let rotation = doc.pdf.page_rotation(page).unwrap();
                for line in doc.text_lines(page).unwrap() {
                    let text: Vec<char> = line.text.chars().collect();
                    let mut from = 0;
                    for word in text.split(|c| c.is_whitespace()) {
                        let (start, end) = (from, from + word.len());
                        from = end + 1;
                        // One of its kind, so that finding it finds this one.
                        let word: String = word.iter().collect();
                        let found = matches(
                            &mut doc,
                            serde_json::json!({ "query": word, "pages": [page] }),
                        );
                        if word.chars().count() < 3 || found.len() != 1 {
                            continue;
                        }
                        let boxes: Vec<Rect> = match_boxes(&line, start, end)
                            .into_iter()
                            .map(|r| unrotate(r, rotation, shown))
                            .collect();
                        let args = serde_json::json!({ "page": page, "boxes": boxes });
                        let reply = doc.call("redact.words", &args.to_string(), vec![]).unwrap();
                        let marked: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
                        assert_eq!(marked["text"], found[0]["text"], "{name}");
                        assert_eq!(marked["rects"], found[0]["rects"], "{name}: {word}");
                        seen += 1;
                    }
                }
            }
            assert!(seen > 2, "{name}: {seen} words tried");
        }
        let mut doc = contract();
        let none = r#"{"page":0,"boxes":[{"x":1,"y":1,"width":2,"height":2}]}"#;
        let reply = doc.call("redact.words", none, vec![]).unwrap();
        assert_eq!(reply.json, r#"{"rects":[],"text":""}"#);
        let gone = doc.call("redact.words", r#"{"page":99,"boxes":[]}"#, vec![]);
        assert!(gone.is_err());
    }

    /// In Amiri the ink of a letter may lie under the one before it: a mark
    /// drawn by hand over the ink takes that letter, not the one it lies under.
    #[test]
    fn a_mark_drawn_by_hand_takes_the_letter_whose_ink_it_covers() {
        let file = std::fs::read(format!(
            "{}/../../../tests/fixtures/redact/names-after-al-amiri.pdf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let doc = Document::open(file.clone(), None).unwrap();
        let top = doc.page_size(0).unwrap().1;
        let letters: Vec<LetterInk> = doc.line_inks(0).unwrap().concat();
        // The letters whose ink has its middle nearer another's place.
        let off = |l: &LetterInk, middle: f32| l.place.map(|(x, _)| (x - middle).abs());
        let apart: Vec<&LetterInk> = (letters.iter())
            .filter(|l| {
                let middle = (l.ink[0] + l.ink[2]) / 2.0;
                let line = l.place.map_or(0.0, |(_, y)| y);
                let own = off(l, middle).unwrap_or(0.0);
                (letters.iter())
                    .filter(|m| m.place.is_some_and(|(_, y)| (y - line).abs() < 1.0))
                    .any(|m| off(m, middle).is_some_and(|d| d + 0.5 < own))
            })
            .collect();
        assert!(!apart.is_empty(), "the file draws no letter under another");
        let count = |bytes: Vec<u8>| -> usize {
            let doc = Document::open(bytes, None).unwrap();
            doc.line_inks(0).unwrap().iter().map(Vec::len).sum()
        };
        for letter in apart {
            let [x0, y0, x1, y1] = letter.ink;
            let middle = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
            let mut marked = lopdf::Document::load_mem(&file).unwrap();
            let id = marked.get_pages()[&1];
            let mut mark = lopdf::Dictionary::new();
            mark.set("Subtype", lopdf::Object::Name(b"Redact".to_vec()));
            let corners = [
                middle.0 - 0.2,
                top - middle.1 - 0.2,
                middle.0 + 0.2,
                top - middle.1 + 0.2,
            ];
            mark.set("Rect", corners.map(lopdf::Object::Real).to_vec());
            let held = marked.get_dictionary_mut(id).unwrap();
            held.set("Annots", vec![lopdf::Object::Dictionary(mark)]);
            let mut bytes = vec![];
            marked.save_to(&mut bytes).unwrap();
            let reply = call_static("applyWaiting", "{}", vec![bytes]).unwrap();
            let after = reply.blobs[0].clone();
            let stays = Document::open(after.clone(), None).unwrap();
            let stays = stays.line_inks(0).unwrap().concat();
            let same = |a: &LetterInk| (0..4).all(|k| (a.ink[k] - letter.ink[k]).abs() < 0.05);
            assert!(
                !stays.iter().any(same),
                "the letter at {:?} stays",
                letter.ink
            );
            assert!(count(after) + 4 > letters.len(), "others went with it");
        }
    }

    #[test]
    fn a_box_turns_back_with_its_page() {
        let r = Rect {
            x: 10.0,
            y: 20.0,
            width: 30.0,
            height: 5.0,
        };
        // A 600×800 page turned a quarter: shown 800 wide and 600 high.
        assert_eq!(unrotate(r, 0, (800.0, 600.0)), r);
        let back = unrotate(r, 90, (800.0, 600.0));
        assert_eq!(
            back,
            Rect {
                x: 20.0,
                y: 760.0,
                width: 5.0,
                height: 30.0
            }
        );
        // Turning twice by half is the identity.
        let half = unrotate(r, 180, (600.0, 800.0));
        assert_eq!(unrotate(half, 180, (600.0, 800.0)), r);
    }
}

#[cfg(test)]
#[path = "redact_apply_tests.rs"]
mod apply_tests;
