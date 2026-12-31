//! The stretches of a line that are set alike (`export.lines`): a bold word, a
//! red one, a raised 2. The line keeps saying what most of it is set in; this
//! says where that is not so.
use warraq_pdf::face::OriginalFace;
use warraq_pdf::ownfont::PageFonts;
use warraq_render::{GlyphLook, Looks};
use warraq_text::TextLine;

/// How many glyphs drawn before a letter's place are asked whether they are
/// it: letters drawn over each other, marks, and a mark's own letter.
const NEAR: usize = 12;
/// How far under a line's first baseline, in its size, a letter is still on it
/// (the reader's own measure, `warraq-text/src/extract.rs`).
const SAME_LINE: f32 = 0.55;
/// Letters larger than this are not looked for under a smaller line's box.
const MOST_SIZE: f32 = 100.0;

/// Letters `from` up to `to` (UTF-16, as the interface counts) of a line.
#[derive(Debug, Clone, PartialEq)]
pub struct LineRun {
    pub from: usize,
    pub to: usize,
    pub face: Option<OriginalFace>,
    pub size: f32,
    pub color: Option<[u8; 3]>,
    /// Smaller, and off the line's own baseline: 1 above it, -1 under it.
    pub raised: i8,
}

/// A page's glyphs in order down it, and its fonts' faces.
pub struct PageLooks {
    glyphs: Vec<GlyphLook>,
    faces: Vec<Option<OriginalFace>>,
}

impl PageLooks {
    pub fn new(looks: Looks, fonts: Option<&PageFonts<'_>>) -> Self {
        let mut glyphs = looks.glyphs;
        glyphs.sort_by(|a, b| a.y.total_cmp(&b.y));
        let faces = looks
            .fonts
            .iter()
            .map(|name| match fonts {
                Some(fonts) => fonts.face_called(name),
                None => warraq_pdf::face::face_of_name(name),
            })
            .collect();
        Self { glyphs, faces }
    }

    /// The runs of a level line; none where its letters' places are unknown.
    pub fn runs(&self, line: &TextLine) -> Vec<LineRun> {
        let chars: Vec<char> = line.text.chars().collect();
        if line.turned.is_some() || line.spans.len() != chars.len() {
            return vec![];
        }
        // The glyphs whose baseline is in the line's box, from left to right.
        // A box is its topmost letter's: with a raised 2 it is the 2's, and
        // the rest of the line stands under it, as far as the reader joins.
        let first = self.glyphs.partition_point(|g| g.y < line.y);
        let end = line.y + line.height;
        let baseline = line.y + line.height / 1.2;
        let own_line = |g: &GlyphLook| g.y <= end || g.y - baseline <= SAME_LINE * g.size;
        let mut own: Vec<&GlyphLook> = self
            .glyphs
            .get(first..)
            .unwrap_or_default()
            .iter()
            .take_while(|g| g.y <= end + SAME_LINE * MOST_SIZE)
            .filter(|g| own_line(g))
            .filter(|g| g.x >= line.x - g.size && g.x <= line.x + line.width + g.size)
            .collect();
        own.sort_by(|a, b| a.x.total_cmp(&b.x));
        let Some(base) = most_of(&own) else {
            return vec![];
        };
        let at = |k: usize| -> Option<&GlyphLook> {
            let (x0, x1) = *line.spans.get(k)?;
            let cx = (x0 + x1) / 2.0;
            let after = own.partition_point(|g| g.x <= cx);
            own.get(after.saturating_sub(NEAR)..after)?
                .iter()
                .filter(|g| cx <= g.x + g.advance + 0.05 * g.size)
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
            let mut run = self.run(g, base, from, offset);
            match (out.last_mut(), space.take()) {
                (Some(last), _) if alike(last, &run) => {
                    last.to = offset;
                    continue;
                }
                // The space between two looks is the second's only when it is set so.
                (Some(last), Some((start, set))) => {
                    let next = set.is_some_and(|s| alike(&self.run(s, base, 0, 0), &run));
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

    fn run(&self, g: &GlyphLook, base: (f32, f32), from: usize, to: usize) -> LineRun {
        let mut face = self.faces.get(g.font as usize).cloned().flatten();
        if let (Some(face), true) = (face.as_mut(), g.thickened) {
            face.weight = face.weight.max(700);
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
            raised,
        }
    }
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
    a.face == b.face && a.color == b.color && a.raised == b.raised && (a.size - b.size).abs() < 0.25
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
            color: Some([0, 0, 0]),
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
        PageLooks::new(Looks { glyphs, fonts }, None)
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
    fn a_line_with_nothing_known_of_it_says_nothing() {
        assert!(page(vec![]).runs(&line("abc", 10.0)).is_empty());
        let mut odd = line("abc", 10.0);
        odd.spans.pop();
        assert!(page(vec![glyph(0.0, 100.0, 10.0, 0)]).runs(&odd).is_empty());
    }
}
