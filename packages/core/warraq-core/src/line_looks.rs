//! The stretches of a line that are set alike (`export.lines`): a bold word, a
//! red one, a raised 2. The line keeps saying what most of it is set in; this
//! says where that is not so.
use std::collections::{BTreeMap, HashMap};

use warraq_pdf::face::OriginalFace;
use warraq_pdf::ownfont::{PageFonts, MADE_BOLD};
use warraq_render::{Bitmap, GlyphLook, LookLine, Looks};
use warraq_text::TextLine;

/// How many glyphs drawn before a letter's place are asked whether they are
/// it: letters drawn over each other, marks, and a mark's own letter.
const NEAR: usize = 12;
/// How far under a line's first baseline, in its size, a letter is still on it
/// (the reader's own measure, `warraq-text/src/extract.rs`).
const SAME_LINE: f32 = 0.55;
/// How far under the letters beside it, in their size, a lowered figure can
/// be (the reader's measure too), and the most looked for on a line.
const MOST_LOWERED: f32 = 0.5;
const MAX_LOWERED: usize = 200;
/// How many letters back along a line are asked whether they reach over a
/// place on it: more than a line has, and few enough for a made-up one.
const MAX_BEFORE: usize = 1000;
/// The most figures after a letter that are over or under another.
const MAX_FIGURES: usize = 4;
/// Letters larger than this are not looked for under a smaller line's box.
const MOST_SIZE: f32 = 100.0;
/// The widest blank a line under words runs on over, in their size: a few
/// spaces. Past that it is there to be written on.
const MOST_BLANK: f32 = 1.5;
/// The gap that may be between two pieces of one drawn line, and how far they
/// may lie over each other, in points.
pub(crate) const GAP: f32 = 0.6;
const MOST_OVER: f32 = 1.0;
/// The most lines that lie over each other at one place and are told apart.
const MAX_OVER: usize = 16;
/// The most lines beside one line of text asked whether they are its own.
const MAX_WORD_LINES: usize = 200;

/// Letters `from` up to `to` (UTF-16, as the interface counts) of a line.
#[derive(Debug, Clone, PartialEq)]
pub struct LineRun {
    pub from: usize,
    pub to: usize,
    pub face: Option<OriginalFace>,
    pub size: f32,
    pub color: Option<[u8; 3]>,
    /// The colour of the line round its letters, where that is another, or all of them.
    pub outline: Option<[u8; 3]>,
    /// Smaller, and off the line's own baseline: 1 above it, -1 under it.
    pub raised: i8,
    /// A line is drawn under it, or through it.
    pub under: bool,
    pub through: bool,
}

/// A line drawn under a line's words, or through them.
struct WordLine {
    line: LookLine,
    through: bool,
}

/// A page's glyphs in order down it, and its fonts' faces.
pub struct PageLooks {
    glyphs: Vec<GlyphLook>,
    /// How far under a line's box a letter of it may stand at most: that of
    /// the page's largest.
    below: f32,
    faces: Vec<Option<OriginalFace>>,
    /// The page's level lines from the top down, without the sides of its
    /// boxes: those that end at an upright line.
    lines: Vec<LookLine>,
}

/// A letter's font, its size, and which one of the page's it is.
type Letter = (u32, f32, usize);

/// A page's glyphs without those that only outline another: a browser draws
/// the edge of outlined letters in a font of its own (Type 3), over the
/// letters in the font itself and under its name. Taken for letters, one or
/// two of a word had the outline's colour, and were bold as letters the
/// browser draws are (row L120). The letters keep its colour (`outline`).
fn without_outlines(
    mut glyphs: Vec<GlyphLook>,
    fonts: &[String],
    drawn: &[bool],
) -> Vec<GlyphLook> {
    let is_drawn = |g: &GlyphLook| drawn.get(g.font as usize) == Some(&true);
    if !drawn.contains(&true) {
        return glyphs;
    }
    // By where they stand, in steps small beside a letter; and the steps
    // beside it, as two in one place may fall on either side of an edge.
    let step = |v: f32| (v / 0.25).round() as i64;
    let mut letters: HashMap<(i64, i64), Vec<Letter>> = HashMap::new();
    for (k, g) in glyphs.iter().enumerate() {
        let here = letters.entry((step(g.x), step(g.y))).or_default();
        if here.len() < NEAR {
            here.push((g.font, g.size, k));
        }
    }
    let name = |font: u32| fonts.get(font as usize).filter(|name| !name.is_empty());
    // Of two a browser drew (a variable font's letters are drawn too) the
    // later one, in a font of its own and another colour, is the line.
    let first = |k: usize, g: &GlyphLook, under: usize| {
        let same = |u: &GlyphLook| is_drawn(u) && (u.font == g.font || u.color == g.color);
        glyphs
            .get(under)
            .is_some_and(|u| !is_drawn(u) || (under < k && !same(u)))
    };
    let under = |k: usize, g: &GlyphLook| -> Option<usize> {
        let (x, y) = (step(g.x), step(g.y));
        let over = |(font, size, letter): &&Letter| {
            (size - g.size).abs() <= 0.01 * g.size
                && first(k, g, *letter)
                && name(*font).is_some_and(|n| name(g.font) == Some(n))
        };
        (-1..=1)
            .flat_map(|a| (-1..=1).map(move |b| (x + a, y + b)))
            .find_map(|at| letters.get(&at)?.iter().find(over))
            .map(|(_, _, k)| *k)
    };
    let of: Vec<Option<usize>> = glyphs
        .iter()
        .enumerate()
        .map(|(k, g)| if is_drawn(g) { under(k, g) } else { None })
        .collect();
    for (k, letter) in of.iter().enumerate() {
        let Some(letter) = *letter else { continue };
        let line = glyphs.get(k).and_then(|g| g.color);
        if let Some(letter) = glyphs.get_mut(letter) {
            letter.outline = line.filter(|line| letter.color != Some(*line));
        }
    }
    let mut of = of.iter();
    glyphs.retain(|_| of.next().is_none_or(Option::is_none));
    glyphs
}

impl PageLooks {
    pub fn new(looks: Looks, fonts: Option<&PageFonts<'_>>) -> Self {
        let mut glyphs = without_outlines(looks.glyphs, &looks.fonts, &looks.drawn);
        glyphs.sort_by(|a, b| a.y.total_cmp(&b.y));
        let faces = looks
            .fonts
            .iter()
            .enumerate()
            .map(|(k, name)| {
                let Some(fonts) = fonts else {
                    return warraq_pdf::face::face_of_name(name);
                };
                let mut face = fonts.face_called(name)?;
                let object = looks.objects.get(k).copied().flatten();
                if looks.drawn.get(k) == Some(&true) && fonts.made_bold(name, object) {
                    face.weight = face.weight.max(MADE_BOLD);
                }
                Some(face)
            })
            .collect();
        let largest = glyphs.iter().map(|g| g.size).fold(0.0, f32::max);
        Self {
            below: SAME_LINE * largest.min(MOST_SIZE),
            glyphs,
            faces,
            lines: free(joined(looks.lines), looks.uprights),
        }
    }

    /// How many glyphs are looked at for those of a line.
    pub fn level_with(&self, line: &TextLine) -> usize {
        let foot = line.y + line.height + self.below;
        let to = self.glyphs.partition_point(|g| g.y <= foot);
        to - self.glyphs.partition_point(|g| g.y < line.y).min(to)
    }

    /// The glyphs of a level line, from left to right; none where its
    /// letters' places are unknown.
    fn own(&self, line: &TextLine) -> Vec<&GlyphLook> {
        if line.turned.is_some() || line.spans.len() != line.text.chars().count() {
            return vec![];
        }
        // The glyphs whose baseline is in the line's box. A box is its
        // topmost letter's: with a raised 2 it is the 2's, and the rest of
        // the line stands under it, as far as the reader joins.
        let first = self.glyphs.partition_point(|g| g.y < line.y);
        let end = line.y + line.height;
        let baseline = line.y + line.height / 1.2;
        let mut own: Vec<&GlyphLook> = self
            .glyphs
            .get(first..)
            .unwrap_or_default()
            .iter()
            .take_while(|g| g.y <= end + self.below)
            .filter(|g| g.y <= end || g.y - baseline <= SAME_LINE * g.size)
            .filter(|g| g.x >= line.x - g.size && g.x <= line.x + line.width + g.size)
            .collect();
        own.sort_by(|a, b| a.x.total_cmp(&b.x));
        // With both, a lowered 2 is further under the raised one than that
        // ("m² H₂O"). It is the line's when the line has a letter there and
        // none of the others is it: small print under a word has one over it.
        let Some((base, size)) = most_of(&own) else {
            return own;
        };
        let over = |g: &GlyphLook, x: f32| (g.x..=g.x + g.advance).contains(&x);
        let bare: Vec<f32> = line
            .text
            .chars()
            .zip(&line.spans)
            .enumerate()
            .filter(|(_, (c, _))| !c.is_whitespace())
            .map(|(k, (_, (x0, x1)))| (k, (x0 + x1) / 2.0))
            // A figure over another (SO₄²⁻) needs a glyph for each.
            .filter(|(k, x)| {
                let (before, after) = at_one_place(line, *k, *x);
                let needs = 1 + usize::from(before || after);
                let upto = own.partition_point(|g| g.x <= *x);
                let before = own[..upto].iter().rev().take(MAX_BEFORE);
                before.filter(|g| over(g, *x)).take(needs).count() < needs
            })
            .map(|(_, x)| x)
            .take(MAX_LOWERED)
            .collect();
        if bare.is_empty() {
            return own;
        }
        let from = self.glyphs.partition_point(|g| g.y <= base);
        let lowered = self.glyphs.get(from..).unwrap_or_default().iter();
        let lowered = lowered
            .take_while(|g| g.y - base <= MOST_LOWERED * size)
            .filter(|g| g.size <= 0.85 * size && bare.iter().any(|x| over(g, *x)));
        own.extend(lowered);
        own.sort_by(|a, b| a.x.total_cmp(&b.x));
        own
    }

    /// The lines under and through a line's words. A page draws them beside
    /// its text, as it draws a table's rules and the lines of a form: what
    /// tells them apart is that they start where a letter starts and end
    /// where one ends, and meet no upright line.
    fn word_lines(&self, own: &[&GlyphLook], line: &TextLine) -> Vec<WordLine> {
        let bounds = own.iter().fold((f32::MAX, f32::MIN), |(top, foot), g| {
            (top.min(g.y - g.size), foot.max(g.y + g.size))
        });
        let first = self.lines.partition_point(|l| l.y < bounds.0);
        let near = self.lines.get(first..).unwrap_or_default().iter();
        near.take_while(|l| l.y <= bounds.1)
            .take(MAX_WORD_LINES)
            .filter_map(|l| {
                let off = |at: f32, x: f32| (at - x).abs();
                let start = own
                    .iter()
                    .min_by(|a, b| off(a.x, l.from).total_cmp(&off(b.x, l.from)))?;
                let end = own.iter().min_by(|a, b| {
                    off(a.x + a.advance, l.to).total_cmp(&off(b.x + b.advance, l.to))
                })?;
                let size = start.size;
                let down = (l.y - start.y) / size;
                // An Arabic face has its line far under the letters: there
                // the ends have to agree more closely.
                let slack = match down {
                    d if (-0.5..=-0.12).contains(&d) || (0.0..=0.25).contains(&d) => 0.2 * size,
                    d if (0.25..=0.65).contains(&d) => 0.1 * size,
                    _ => return None,
                };
                // White over white paper hides, it does not draw.
                let light = |c: Option<[u8; 3]>| c.is_some_and(|c| c.iter().all(|v| *v > 240));
                let fits = off(start.x, l.from) <= slack
                    && off(end.x + end.advance, l.to) <= slack
                    && l.thick <= 0.2 * size
                    && (!light(l.color) || light(start.color));
                // Under nothing but blanks it is a line to write on.
                let letters = || {
                    let on = |s: &(f32, f32)| (l.from..=l.to).contains(&((s.0 + s.1) / 2.0));
                    let mut letters = line.text.chars().zip(&line.spans);
                    letters.any(|(c, span)| !c.is_whitespace() && on(span))
                };
                (fits && letters()).then_some(WordLine {
                    line: *l,
                    through: down < 0.0,
                })
            })
            .collect()
    }

    /// Whether `runs`, what is said of `line`, make the whole of the drawn
    /// `word`: a line under each of its letters, and it reaches no further. Made
    /// of tabs it is one to write on ("Signature:    "), and half under an
    /// Arabic word it is said of none of it or all.
    fn is_said(&self, word: &WordLine, line: &TextLine, runs: &[LineRun]) -> bool {
        let WordLine { line: l, through } = word;
        let mut at = 0;
        let mut under: Vec<(f32, f32)> = vec![];
        let mut arabic: Option<bool> = None;
        for (c, &(x0, x1)) in line.text.chars().zip(&line.spans) {
            let from = at;
            at += c.len_utf16();
            if c.is_whitespace() {
                arabic = None;
                continue;
            }
            let covered = (l.from..=l.to).contains(&((x0 + x1) / 2.0));
            if !in_arabic_word(c) {
                arabic = None;
            } else if *arabic.get_or_insert(covered) != covered {
                return false;
            }
            if !covered {
                continue;
            }
            let run = runs.iter().find(|r| (r.from..r.to).contains(&from));
            if !run.is_some_and(|r| if *through { r.through } else { r.under }) {
                return false;
            }
            under.push((x0, x1));
        }
        unbroken(l, under, line)
    }

    /// The lines under a line's words and through them that are the words'
    /// own, for whoever moves the words or changes them, each with whether it
    /// goes through. One to write on is not, nor one that reaches further
    /// than they do; one under half an Arabic word is.
    pub fn own_lines(&self, line: &TextLine) -> Vec<(LookLine, bool)> {
        let own = |word: &WordLine| {
            let letters = line.text.chars().zip(&line.spans);
            let over = letters
                .filter(|(c, _)| !c.is_whitespace())
                .map(|(_, span)| *span)
                .filter(|(x0, x1)| (word.line.from..=word.line.to).contains(&((x0 + x1) / 2.0)));
            unbroken(&word.line, over.collect(), line)
        };
        let mut words = self.word_lines(&self.own(line), line);
        words.retain(own);
        words.into_iter().map(|w| (w.line, w.through)).collect()
    }

    /// Takes the lines under and through the words of `lines` out of a
    /// picture of the page `width` wide, for text that has its own. One the
    /// text does not say stays: out of both, it would be lost.
    pub fn without_word_lines(&self, lines: &[TextLine], bitmap: &mut Bitmap, width: f32) {
        let scale = bitmap.width as f32 / width.max(1.0);
        for line in lines {
            let runs = self.runs(line);
            for word in self.word_lines(&self.own(line), line) {
                if !self.is_said(&word, line, &runs) {
                    continue;
                }
                let l = word.line;
                let half = l.thick / 2.0;
                let (x0, x1) = ((l.from * scale).floor() - 1.0, (l.to * scale).ceil() + 1.0);
                let (y0, y1) = (
                    ((l.y - half) * scale).floor() - 1.0,
                    ((l.y + half) * scale).ceil() + 1.0,
                );
                smooth_over(bitmap, [x0, y0, x1, y1]);
            }
        }
    }

    /// Where most of a line's letters stand, down the page: its box says so
    /// only of its topmost letter, which may be a raised 2.
    pub fn baseline(&self, line: &TextLine) -> Option<f32> {
        most_of(&self.own(line)).map(|(baseline, _)| baseline)
    }

    /// The runs of a level line; none where its letters' places are unknown.
    pub fn runs(&self, line: &TextLine) -> Vec<LineRun> {
        let chars: Vec<char> = line.text.chars().collect();
        let own = self.own(line);
        let Some(base) = most_of(&own) else {
            return vec![];
        };
        let drawn = self.word_lines(&own, line);
        let at = |k: usize| -> Option<&GlyphLook> {
            let (x0, x1) = *line.spans.get(k)?;
            let cx = (x0 + x1) / 2.0;
            let after = own.partition_point(|g| g.x <= cx);
            let near = own.get(after.saturating_sub(NEAR)..after)?;
            let here = |g: &&&GlyphLook| cx <= g.x + g.advance + 0.05 * g.size;
            // Of two figures over each other the lowered one is said first.
            let (said, to_say) = at_one_place(line, k, cx);
            if said || to_say {
                let mut small = near.iter().filter(here).filter(|g| g.size < 0.85 * base.1);
                let low = small.clone().find(|g| g.y > base.0);
                let high = small.find(|g| g.y <= base.0);
                if let (Some(low), Some(high)) = (low, high) {
                    return Some(if to_say { low } else { high });
                }
            }
            near.iter()
                .filter(here)
                // The letter it is, not a wider one under it.
                .min_by(|a, b| {
                    let off = |g: &GlyphLook| (g.x + g.advance / 2.0 - cx).abs();
                    off(a).total_cmp(&off(b))
                })
                .copied()
        };
        let mut out: Vec<LineRun> = vec![];
        let mut offset = 0;
        // Where the spaces since the last letter began, and how they are set.
        let mut space: Option<(usize, Option<&GlyphLook>)> = None;
        for (k, c) in chars.iter().enumerate() {
            let from = offset;
            offset += c.len_utf16();
            if c.is_whitespace() {
                space = space.or_else(|| Some((from, at(k))));
                continue;
            }
            // A letter not found goes with what is before it.
            let Some(g) = at(k) else {
                if let Some(last) = out.last_mut() {
                    last.to = offset;
                    space = None;
                }
                continue;
            };
            let mut run = self.run(g, base, &drawn, from, offset);
            match (out.last_mut(), space.take()) {
                (Some(last), _) if alike(last, &run) => {
                    last.to = offset;
                    continue;
                }
                // The space between two looks is the second's only when it is set so.
                (Some(last), Some((start, set))) => {
                    let next = set.is_some_and(|s| alike(&self.run(s, base, &drawn, 0, 0), &run));
                    match next {
                        true => run.from = start,
                        false => last.to = from,
                    }
                }
                (Some(_), None) => {}
                // What is not found at the start goes with the first that is.
                (None, _) => run.from = 0,
            }
            out.push(run);
        }
        if let Some(last) = out.last_mut() {
            last.to = offset;
        }
        out
    }

    fn run(
        &self,
        g: &GlyphLook,
        base: (f32, f32),
        drawn: &[WordLine],
        from: usize,
        to: usize,
    ) -> LineRun {
        let middle = g.x + g.advance / 2.0;
        let has = |through: bool| {
            drawn
                .iter()
                .any(|w| w.through == through && (w.line.from..=w.line.to).contains(&middle))
        };
        let mut face = self.faces.get(g.font as usize).cloned().flatten();
        if let Some(face) = face.as_mut() {
            if g.thickened {
                face.weight = face.weight.max(700);
            }
            face.italic |= g.leaning;
        }
        let (baseline, size) = base;
        // Page space runs down: a raised glyph's baseline is less.
        let off = (baseline - g.y) / size;
        let raised = match g.size < size * 0.85 {
            true if off > 0.12 => 1,
            true if off < -0.06 => -1,
            _ => 0,
        };
        LineRun {
            from,
            to,
            face,
            size: g.size,
            color: g.color,
            outline: g.outline,
            raised,
            under: has(false),
            through: has(true),
        }
    }
}

/// Whether a letter said before the `k`th of a line stands over or under it,
/// at `x`, and whether one said after it does.
pub(crate) fn at_one_place(line: &TextLine, k: usize, x: f32) -> (bool, bool) {
    let on = |spans: Option<&[(f32, f32)]>| {
        let mut spans = spans.unwrap_or_default().iter();
        spans.any(|(x0, x1)| *x0 < x && x < *x1)
    };
    let after = (k + 1).min(line.spans.len());
    (
        on(line.spans.get(k.saturating_sub(MAX_FIGURES)..k)),
        on(line
            .spans
            .get(after..(after + MAX_FIGURES).min(line.spans.len()))),
    )
}

/// Whether a drawn line has a letter of `line` over it all along: those
/// `over` it with no more than a few spaces between them, up to both its ends.
fn unbroken(l: &LookLine, mut over: Vec<(f32, f32)>, line: &TextLine) -> bool {
    let blank = MOST_BLANK * line.height / 1.2;
    let mut reach = l.from;
    over.sort_by(|a, b| a.0.total_cmp(&b.0));
    let near = over.iter().all(|(x0, x1)| {
        let near = x0 - reach <= blank;
        reach = reach.max(*x1);
        near
    });
    !over.is_empty() && near && l.to - reach <= blank
}

/// A letter or a mark of an Arabic word, which the interface sets in one look.
fn in_arabic_word(c: char) -> bool {
    let block = matches!(c, '\u{600}'..='\u{6FF}' | '\u{750}'..='\u{77F}' | '\u{8A0}'..='\u{8FF}' | '\u{FB50}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}');
    block
        && !c.is_numeric()
        && !matches!(
            c,
            '\u{60C}' | '\u{61B}' | '\u{61F}' | '\u{66A}'..='\u{66C}' | '\u{6D4}'
        )
}

/// What most of a line's letters are set in, the raised ones aside.
pub fn main_run<'a>(text: &str, runs: &'a [LineRun]) -> Option<&'a LineRun> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let letters = |run: &LineRun| {
        let own = units.get(run.from..run.to).unwrap_or_default();
        own.iter().filter(|u| **u > 0x20 && **u != 0xA0).count()
    };
    let mut kinds: Vec<(&LineRun, usize)> = vec![];
    for run in runs {
        let n = if run.raised == 0 { letters(run) } else { 0 };
        let same =
            |k: &&mut (&LineRun, usize)| k.0.face == run.face && (k.0.size - run.size).abs() < 0.25;
        match kinds.iter_mut().take(100).find(same) {
            Some((_, sum)) => *sum += n,
            None => kinds.push((run, n)),
        }
    }
    // The first of the most, so that a tie falls the same way every time.
    kinds
        .into_iter()
        .rev()
        .max_by_key(|(_, n)| *n)
        .map(|(run, _)| run)
}

fn alike(a: &LineRun, b: &LineRun) -> bool {
    (a.face == b.face && a.color == b.color && a.raised == b.raised)
        && a.outline == b.outline
        && (a.under == b.under && a.through == b.through)
        && (a.size - b.size).abs() < 0.25
}

/// Lines from the top down, those that carry on from each other as one: a
/// table's rule is drawn a cell at a time, and an underline a word at a time.
/// Where several lie over each other (underlined words set down on a line that
/// was there) each of them is one too, beside what they make together: of them
/// all only one is the words' own (L84).
fn joined(mut lines: Vec<LookLine>) -> Vec<LookLine> {
    let row = |l: &LookLine| (l.y * 4.0).round() as i64;
    lines.sort_by(|a, b| {
        let across = a.from.total_cmp(&b.from);
        across.then(row(a).cmp(&row(b)))
    });
    // Each with its pieces, from left to right.
    let mut out: Vec<(LookLine, Vec<LookLine>)> = Vec::with_capacity(lines.len());
    // The line met last in each row. Two that stand side by side at nearly one
    // height may be in two rows, and pieces of one line too.
    let mut last: BTreeMap<(Option<[u8; 3]>, i64), usize> = BTreeMap::new();
    for l in lines {
        let at = row(&l);
        let goes_on = |k: &usize| {
            let before: &LookLine = &out[*k].0;
            (before.y - l.y).abs() < 0.3 && l.from - before.to < GAP
        };
        let near = (-2..=2).filter_map(|off| last.get(&(l.color, at + off)).copied());
        let nearest = near.filter(goes_on).min_by(|a, b| {
            let off = |k: &usize| (out[*k].0.y - l.y).abs();
            off(a).total_cmp(&off(b))
        });
        if let Some(k) = nearest {
            lengthen(&mut out[k].0, &l);
            out[k].1.push(l);
        } else {
            last.insert((l.color, at), out.len());
            out.push((l, vec![l]));
        }
    }
    let mut all: Vec<LookLine> = Vec::with_capacity(out.len());
    for (whole, pieces) in out {
        let strands = strands(pieces.iter().map(|l| (l.from, l.to)));
        let mut each: Vec<Option<LookLine>> = vec![None; pieces.len()];
        for (piece, strand) in pieces.iter().zip(strands) {
            match &mut each[strand] {
                Some(line) => lengthen(line, piece),
                none => *none = Some(*piece),
            }
        }
        let as_long = |l: &LookLine| l.from - whole.from < 0.05 && whole.to - l.to < 0.05;
        all.extend(each.into_iter().flatten().filter(|l| !as_long(l)));
        all.push(whole);
    }
    all.sort_by(|a, b| a.y.total_cmp(&b.y));
    all
}

fn lengthen(line: &mut LookLine, by: &LookLine) {
    line.to = line.to.max(by.to);
    line.thick = line.thick.max(by.thick);
}

/// Which line each of these pieces is of, numbered from 0. They lie at one
/// height, each from where to where, in the order they begin. A piece carries
/// on the line that ends the nearest to where it begins, or is one drawn
/// twice; one that begins in the middle of another is of another line.
pub(crate) fn strands(pieces: impl Iterator<Item = (f32, f32)>) -> Vec<usize> {
    let pieces: Vec<(f32, f32)> = pieces.collect();
    // The piece each is the same as, of those just before it.
    let mut same: Vec<usize> = Vec::with_capacity(pieces.len());
    for (n, (from, to)) in pieces.iter().enumerate() {
        let near = (n.saturating_sub(MAX_OVER)..n).rev().map(|k| same[k]);
        let again = near
            .map(|k| (k, pieces[k]))
            .find(|(_, (a, b))| (a - from).abs() < GAP && (b - to).abs() < GAP);
        same.push(again.map_or(n, |(k, _)| k));
    }
    // What ends where another begins, the nearest first.
    let once = || (0..pieces.len()).filter(|n| same[*n] == *n);
    let mut ends: Vec<(f32, usize)> = once().map(|n| (pieces[n].1, n)).collect();
    ends.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut meet: Vec<(f32, usize, usize)> = vec![];
    for n in once() {
        let (from, to) = pieces[n];
        let first = ends.partition_point(|(end, _)| from - end >= GAP);
        let near = ends.get(first..).unwrap_or_default().iter().take(MAX_OVER);
        let near = near.take_while(|(end, _)| end - from < MOST_OVER);
        // A short one may end so near to where it begins itself.
        let before = near.filter(|(end, k)| *k != n && pieces[*k].0 < from && *end < to);
        meet.extend(before.map(|(end, k)| ((end - from).abs(), *k, n)));
    }
    meet.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut before: Vec<Option<usize>> = vec![None; pieces.len()];
    let mut goes_on = vec![false; pieces.len()];
    for (_, k, n) in meet {
        if before[n].is_none() && !goes_on[k] {
            (before[n], goes_on[k]) = (Some(k), true);
        }
    }
    let mut of: Vec<usize> = Vec::with_capacity(pieces.len());
    let mut lines = 0;
    for n in 0..pieces.len() {
        // Both stand before it.
        let known = Some(same[n]).filter(|k| *k != n).or(before[n]);
        of.push(known.map_or(lines, |k| of[k]));
        lines += usize::from(known.is_none());
    }
    of
}

/// The lines that end at no upright one.
fn free(mut lines: Vec<LookLine>, mut uprights: Vec<[f32; 3]>) -> Vec<LookLine> {
    uprights.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let ends_at = |x: f32, y: f32| {
        let first = uprights.partition_point(|u| u[0] <= x - 1.0);
        let near = uprights.get(first..).unwrap_or_default().iter();
        near.take_while(|u| u[0] < x + 1.0)
            .any(|u| (u[1] - 0.6..=u[2] + 0.6).contains(&y))
    };
    lines.retain(|l| !ends_at(l.from, l.y) && !ends_at(l.to, l.y));
    lines
}

/// Fills a box of a picture, `[x0, y0, x1, y1]` in its dots, with what is
/// just over it and just under it.
fn smooth_over(bitmap: &mut Bitmap, [x0, y0, x1, y1]: [f32; 4]) {
    let (w, h) = (bitmap.width as usize, bitmap.height as usize);
    if w == 0 || h == 0 || bitmap.rgba.len() < w * h * 4 {
        return;
    }
    // A negative number is 0 here, and one too large the most there is.
    let (x0, x1) = (x0 as usize, (x1 as usize).min(w));
    let (y0, y1) = (y0 as usize, (y1 as usize).min(h));
    for x in x0..x1 {
        let dot = |y: usize| (y * w + x) * 4;
        let (over, under) = (dot(y0.saturating_sub(1)), dot(y1.min(h - 1)));
        for c in 0..4 {
            let a = f32::from(bitmap.rgba[over + c]);
            let b = f32::from(bitmap.rgba[under + c]);
            // Two different grounds, or a rule just under it: the upper one.
            let b = if (a - b).abs() > 24.0 { a } else { b };
            for y in y0..y1 {
                let share = (y - y0 + 1) as f32 / (y1 - y0 + 1) as f32;
                bitmap.rgba[dot(y) + c] = (a + (b - a) * share).round() as u8;
            }
        }
    }
}

/// The baseline and the size most of the line's glyphs have, by the room they take.
fn most_of(glyphs: &[&GlyphLook]) -> Option<(f32, f32)> {
    let mut kinds: Vec<(f32, f32, f32)> = vec![];
    for g in glyphs {
        let room = g.advance.max(0.01);
        let many = kinds.len() >= 100;
        match kinds
            .iter_mut()
            .find(|(y, size, _)| (*y - g.y).abs() < 0.3 && (*size - g.size).abs() < 0.25)
        {
            Some((_, _, n)) => *n += room,
            // A line of a hundred baselines is no line of text.
            None if many => {}
            None => kinds.push((g.y, g.size, room)),
        }
    }
    kinds
        .into_iter()
        .max_by(|a, b| a.2.total_cmp(&b.2))
        .map(|(y, size, _)| (y, size))
}

#[cfg(test)]
mod tests {
    use super::*;
    use warraq_text::Direction;

    fn glyph(x: f32, y: f32, size: f32, font: u32) -> GlyphLook {
        GlyphLook {
            x,
            y,
            advance: size,
            size,
            font,
            thickened: false,
            leaning: false,
            color: Some([0, 0, 0]),
            outline: None,
        }
    }

    /// A browser draws a variable font's letters itself, and then the line
    /// round them over them: small white words with a black line were black.
    #[test]
    fn a_line_round_letters_that_are_drawn_themselves_is_theirs() {
        let (white, black) = (Some([255; 3]), Some([0; 3]));
        let at = |x: f32, font: u32, color| GlyphLook {
            color,
            ..glyph(x, 50.0, 10.0, font)
        };
        let names = ["Cairo", "Cairo", "Inter"].map(String::from);
        let kept = |glyphs: Vec<GlyphLook>| -> Vec<(u32, _, _)> {
            let glyphs = without_outlines(glyphs, &names, &[true; 3]);
            glyphs
                .iter()
                .map(|g| (g.font, g.color, g.outline))
                .collect()
        };
        assert_eq!(
            kept(vec![
                at(0.0, 0, white),
                at(9.0, 0, white),
                at(0.1, 1, black),
                at(9.0, 1, black)
            ]),
            [(0, white, black), (0, white, black)]
        );
        // Words set twice over each other, in one font or in two, are no line.
        for twice in [(0, black), (1, white), (2, black)] {
            let other = at(0.0, twice.0, twice.1);
            assert_eq!(kept(vec![at(0.0, 0, white), other]).len(), 2);
        }
    }

    fn line(text: &str, step: f32) -> TextLine {
        let n = text.chars().count() as f32;
        TextLine {
            text: text.into(),
            x: 0.0,
            y: 90.0,
            width: n * step,
            height: 12.0,
            direction: Direction::Ltr,
            spans: (0..text.chars().count())
                .map(|k| (k as f32 * step, (k + 1) as f32 * step))
                .collect(),
            turned: None,
        }
    }

    fn page(glyphs: Vec<GlyphLook>) -> PageLooks {
        let fonts = vec!["Arial".into(), "Arial-BoldMT".into()];
        PageLooks::new(
            Looks {
                glyphs,
                fonts,
                ..Looks::default()
            },
            None,
        )
    }

    #[test]
    fn lines_side_by_side_are_two_at_any_height() {
        let drawn = |(from, to, y): (f32, f32, f32)| LookLine {
            from,
            to,
            y,
            thick: 0.6,
            color: Some([0, 0, 0]),
        };
        let found = |lines: &[(f32, f32, f32)]| -> Vec<(f32, f32)> {
            let mut all = joined(lines.iter().copied().map(drawn).collect());
            all.sort_by(|a, b| a.from.total_cmp(&b.from));
            all.iter().map(|l| (l.from, l.to)).collect()
        };
        // A little higher, level or a little lower than the one beside it.
        for k in -12..=12 {
            let y = 218.625 + k as f32 / 20.0;
            let two = [(207.0, 251.7, 218.625), (140.0, 177.3, y)];
            assert_eq!(found(&two), [(140.0, 177.3), (207.0, 251.7)], "at {y}");
            // And each of them drawn a word at a time.
            let words = [
                (207.0, 230.0, 218.625),
                (140.0, 160.0, y),
                (230.2, 251.7, 218.625),
                (160.1, 177.3, y + 0.1),
            ];
            assert_eq!(found(&words), [(140.0, 177.3), (207.0, 251.7)], "at {y}");
        }
        // Further apart than one line's pieces are they are two.
        assert_eq!(found(&[(10.0, 20.0, 50.0), (20.0, 30.0, 50.5)]).len(), 2);
    }

    #[test]
    fn lines_that_lie_over_each_other_are_told_apart() {
        for (pieces, of) in [
            // Side by side, a word at a time; and with a blank between them.
            (&[(0.0, 20.0), (20.3, 50.0)][..], &[0, 0][..]),
            (&[(0.0, 20.0), (22.0, 50.0)], &[0, 1]),
            // One on another: past both its ends, past one, and as it is.
            (&[(0.0, 90.0), (20.0, 50.0)], &[0, 1]),
            (&[(0.0, 40.0), (20.0, 50.0)], &[0, 1]),
            (&[(0.0, 40.0), (0.1, 40.2)], &[0, 0]),
            // Both in pieces, and one drawn whole, then again in pieces.
            (
                &[(0.0, 30.0), (20.0, 35.0), (30.0, 60.0), (35.2, 50.0)],
                &[0, 1, 0, 1],
            ),
            (&[(0.0, 60.0), (0.0, 30.0), (30.0, 60.0)], &[0, 1, 1]),
            // One begins just where a piece of another ends: nearer is its own.
            (&[(0.0, 50.7), (50.0, 90.0), (50.7, 99.0)], &[0, 1, 0]),
            // Too short to tell where it is from where it was.
            (&[(0.0, 0.2), (0.1, 0.3), (0.2, 0.4)], &[0, 0, 0]),
            (&[], &[]),
        ] {
            assert_eq!(strands(pieces.iter().copied()), of, "{pieces:?}");
        }
        // A page of nothing else is soon told.
        let many = || (0..20_000).map(|n| (n as f32 / 1000.0, 500.0 - n as f32 / 1000.0));
        let began = std::time::Instant::now();
        assert_eq!(strands(many()).len(), 20_000);
        assert_eq!(strands((0..20_000).map(|_| (1.0, 9.0))), vec![0; 20_000]);
        assert!(began.elapsed().as_secs() < 5, "{:?}", began.elapsed());
    }

    #[test]
    fn a_bold_word_is_a_run_of_its_own_and_its_space_goes_with_it() {
        let set = |k: usize, font| glyph(k as f32 * 10.0, 100.0, 10.0, font);
        let looks = page(vec![set(0, 0), set(2, 1), set(3, 1), set(5, 0)]);
        let runs = looks.runs(&line("a bc d", 10.0));
        let said: Vec<_> = runs
            .iter()
            .map(|r| (r.from, r.to, r.face.as_ref().map_or(0, |f| f.weight)))
            .collect();
        assert_eq!(said, [(0, 2, 400), (2, 5, 700), (5, 6, 400)]);
        assert_eq!(main_run("a bc d", &runs).map(|r| r.from), Some(0));
    }

    #[test]
    fn offsets_count_utf16_and_a_raised_figure_is_told_from_a_small_one() {
        let set = |k: usize, y, size| glyph(k as f32 * 10.0, y, size, 0);
        let looks = page(vec![
            set(0, 100.0, 10.0),
            set(1, 100.0, 10.0),
            set(2, 96.0, 6.0),
        ]);
        let mut raised = line("\u{1D49C}m2", 10.0);
        raised.spans[2] = (20.0, 26.0);
        let runs = looks.runs(&raised);
        assert_eq!((runs[0].from, runs[0].to, runs[0].raised), (0, 3, 0));
        assert_eq!((runs[1].from, runs[1].to, runs[1].raised), (3, 4, 1));
        // The reader gives such a line the box of its topmost letter, the 2.
        raised.height = 7.2;
        assert_eq!(looks.runs(&raised), runs);
        assert_eq!(main_run(&raised.text, &runs).map(|r| r.size), Some(10.0));
    }

    #[test]
    fn a_lowered_figure_is_told_on_a_line_that_has_a_raised_one_too() {
        // "m² H₂O", and small print under the m that is no part of the line.
        let set = |x: f32, y, size| glyph(x, y, size, 0);
        let looks = page(vec![
            set(0.0, 100.0, 10.0),
            set(10.0, 96.0, 6.0),
            set(30.0, 100.0, 10.0),
            set(40.0, 103.0, 6.0),
            set(50.0, 100.0, 10.0),
            set(1.0, 104.5, 6.0),
        ]);
        let mut both = line("m2 H2O", 10.0);
        for at in [1, 4] {
            both.spans[at].1 -= 4.0;
        }
        // The box of the raised 2, the line's first letter from the top.
        both.y = 96.0 - 6.0;
        both.height = 7.2;
        assert_eq!(looks.baseline(&both), Some(100.0));
        let runs = looks.runs(&both);
        let said: Vec<_> = runs.iter().map(|r| (r.from, r.to, r.raised)).collect();
        assert_eq!(
            said,
            [(0, 1, 0), (1, 3, 1), (3, 4, 0), (4, 5, -1), (5, 6, 0)]
        );
    }

    /// The runs under and through which something is drawn, of "a bc d" on
    /// a baseline at 100 with these lines beside it: from, to, y, thickness.
    fn lined(level: &[[f32; 4]], uprights: &[[f32; 3]]) -> Vec<(usize, usize, bool, bool)> {
        let set = |k: usize| glyph(k as f32 * 10.0, 100.0, 10.0, 0);
        let looks = Looks {
            glyphs: vec![set(0), set(2), set(3), set(5)],
            fonts: vec!["Arial".into()],
            lines: level
                .iter()
                .map(|&[from, to, y, thick]| LookLine {
                    from,
                    to,
                    y,
                    thick,
                    color: Some([0, 0, 0]),
                })
                .collect(),
            uprights: uprights.to_vec(),
            ..Looks::default()
        };
        let runs = PageLooks::new(looks, None).runs(&line("a bc d", 10.0));
        runs.iter()
            .filter(|r| r.under || r.through)
            .map(|r| (r.from, r.to, r.under, r.through))
            .collect()
    }

    #[test]
    fn a_figure_over_another_keeps_its_own_side() {
        // SO₄²⁻, as the reader says it: the 4 and the 2 at one place.
        let set = |x: f32, y, size| glyph(x, y, size, 0);
        let mut l = line("SO42-", 12.0);
        l.spans = vec![
            (0.0, 12.0),
            (12.0, 24.0),
            (24.0, 31.0),
            (24.0, 31.0),
            (31.0, 38.0),
        ];
        let (four, two) = (set(24.0, 103.0, 7.0), set(24.0, 95.0, 7.0));
        for figures in [[&four, &two], [&two, &four]] {
            let mut glyphs = vec![set(0.0, 100.0, 12.0), set(12.0, 100.0, 12.0)];
            glyphs.extend(figures.map(Clone::clone));
            glyphs.push(set(31.0, 95.0, 7.0));
            // The box of the 2, the line's first letter from the top, and the word's own.
            for (y, height) in [(88.0, 8.4), (88.0, 14.4)] {
                (l.y, l.height) = (y, height);
                let runs = page(glyphs.clone()).runs(&l);
                let said: Vec<_> = runs.iter().map(|r| (r.from, r.to, r.raised)).collect();
                assert_eq!(said, [(0, 2, 0), (2, 3, -1), (3, 5, 1)], "{y} {height}");
            }
        }
    }

    #[test]
    fn a_line_from_a_letter_to_a_letter_is_the_words_own() {
        assert_eq!(
            lined(&[[20.0, 40.0, 101.2, 0.6]], &[]),
            [(2, 5, true, false)]
        );
        assert_eq!(
            lined(&[[20.0, 40.0, 97.5, 0.6]], &[]),
            [(2, 5, false, true)]
        );
        // Drawn a word at a time, and far under, as under Arabic.
        let two = [[20.0, 30.0, 105.5, 0.5], [30.0, 40.3, 105.5, 0.5]];
        assert_eq!(lined(&two, &[]), [(2, 5, true, false)]);
    }

    #[test]
    fn a_rule_a_box_and_a_line_to_write_on_are_not() {
        let plain = |line: [f32; 4], uprights: &[[f32; 3]]| {
            assert_eq!(lined(&[line], uprights), [], "{line:?}");
        };
        // Past the words, short of them, far under, over them, a bar.
        plain([0.0, 200.0, 101.2, 0.6], &[]);
        plain([25.0, 35.0, 101.2, 0.6], &[]);
        plain([20.0, 40.0, 108.0, 0.6], &[]);
        plain([20.0, 40.0, 91.0, 0.6], &[]);
        plain([20.0, 40.0, 101.5, 2.8], &[]);
        // A box drawn close around the word.
        plain([20.0, 40.0, 101.2, 0.6], &[[20.0, 90.0, 101.2]]);
    }

    /// Whether a line under "a bc d" (each letter 10 wide, from 0), or under
    /// Arabic letters, is out of the picture once the text has it.
    fn taken(text: &str, from: f32, to: f32) -> bool {
        let letters = text.chars().enumerate().filter(|(_, c)| *c != ' ');
        let looks = Looks {
            glyphs: letters
                .map(|(k, _)| glyph(k as f32 * 10.0, 20.0, 10.0, 0))
                .collect(),
            fonts: vec!["Arial".into()],
            lines: vec![LookLine {
                from,
                to,
                y: 22.0,
                thick: 1.0,
                color: Some([0, 0, 0]),
            }],
            uprights: vec![],
            ..Looks::default()
        };
        let mut own = line(text, 10.0);
        own.y = 10.0;
        let mut picture = Bitmap {
            width: 100,
            height: 40,
            rgba: vec![255; 100 * 40 * 4],
        };
        let dot = |x: usize| (22 * 100 + x) * 4;
        for x in from as usize..to as usize {
            picture.rgba[dot(x)] = 0;
        }
        PageLooks::new(looks, None).without_word_lines(&[own], &mut picture, 100.0);
        picture.rgba[dot(from as usize + 5)] == 255
    }

    #[test]
    fn only_a_line_the_text_says_is_taken_out_of_the_picture() {
        assert!(taken("a bc d", 20.0, 40.0));
        assert!(taken("a bc d", 0.0, 60.0));
        // To where no letter is, and with a wide blank in it.
        assert!(!taken("a bc d", 50.0, 90.0));
        assert!(!taken("ab    cd", 0.0, 80.0));
        // The whole of an Arabic word, and half of it.
        assert!(taken("هذا كلام", 0.0, 30.0));
        assert!(!taken("هذا كلام", 0.0, 20.0));
    }

    #[test]
    fn a_line_taken_out_of_a_picture_leaves_its_ground() {
        let ground = |y: usize| {
            if y < 6 {
                [200, 210, 220, 255]
            } else {
                [9, 9, 9, 255]
            }
        };
        let mut picture = Bitmap {
            width: 4,
            height: 8,
            rgba: (0..8).flat_map(|y| ground(y).repeat(4)).collect(),
        };
        let clean = picture.rgba.clone();
        for dot in picture.rgba[4 * 4 * 4 + 4..4 * 4 * 4 + 12].chunks_mut(4) {
            dot.copy_from_slice(&[0, 0, 0, 255]);
        }
        smooth_over(&mut picture, [1.0, 4.0, 3.0, 6.0]);
        assert_eq!(picture.rgba, clean);
        // Off the picture, and none at all: nothing to do.
        smooth_over(&mut picture, [-9.0, -9.0, 1e9, -1.0]);
        smooth_over(&mut picture, [f32::NAN; 4]);
        assert_eq!(picture.rgba, clean);
    }

    #[test]
    fn a_line_with_nothing_known_of_it_says_nothing() {
        assert!(page(vec![]).runs(&line("abc", 10.0)).is_empty());
        let mut odd = line("abc", 10.0);
        odd.spans.pop();
        assert!(page(vec![glyph(0.0, 100.0, 10.0, 0)]).runs(&odd).is_empty());
    }
}
