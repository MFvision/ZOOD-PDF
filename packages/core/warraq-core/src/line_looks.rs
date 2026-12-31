//! The stretches of a line that are set alike (`export.lines`): a bold word, a
//! red one, a raised 2. The line keeps saying what most of it is set in; this
//! says where that is not so.
use warraq_pdf::face::OriginalFace;
use warraq_pdf::ownfont::PageFonts;
use warraq_render::{Bitmap, GlyphLook, LookLine, Looks};
use warraq_text::TextLine;

/// How many glyphs drawn before a letter's place are asked whether they are
/// it: letters drawn over each other, marks, and a mark's own letter.
const NEAR: usize = 12;
/// How far under a line's first baseline, in its size, a letter is still on it
/// (the reader's own measure, `warraq-text/src/extract.rs`).
const SAME_LINE: f32 = 0.55;
/// Letters larger than this are not looked for under a smaller line's box.
const MOST_SIZE: f32 = 100.0;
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
    faces: Vec<Option<OriginalFace>>,
    /// The page's level lines from the top down, without the sides of its
    /// boxes: those that end at an upright line.
    lines: Vec<LookLine>,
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
        Self {
            glyphs,
            faces,
            lines: free(joined(looks.lines), looks.uprights),
        }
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
            .take_while(|g| g.y <= end + SAME_LINE * MOST_SIZE)
            .filter(|g| g.y <= end || g.y - baseline <= SAME_LINE * g.size)
            .filter(|g| g.x >= line.x - g.size && g.x <= line.x + line.width + g.size)
            .collect();
        own.sort_by(|a, b| a.x.total_cmp(&b.x));
        own
    }

    /// The lines under and through a line's words. A page draws them beside
    /// its text, as it draws a table's rules and the lines of a form: what
    /// tells them apart is that they start where a letter starts and end
    /// where one ends, and meet no upright line.
    fn word_lines(&self, own: &[&GlyphLook]) -> Vec<WordLine> {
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
                fits.then_some(WordLine {
                    line: *l,
                    through: down < 0.0,
                })
            })
            .collect()
    }

    /// Takes the lines under and through the words of `lines` out of a
    /// picture of the page `width` wide, for text that has its own.
    pub fn without_word_lines(&self, lines: &[TextLine], bitmap: &mut Bitmap, width: f32) {
        let scale = bitmap.width as f32 / width.max(1.0);
        for line in lines {
            for WordLine { line: l, .. } in self.word_lines(&self.own(line)) {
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

    /// The runs of a level line; none where its letters' places are unknown.
    pub fn runs(&self, line: &TextLine) -> Vec<LineRun> {
        let chars: Vec<char> = line.text.chars().collect();
        let own = self.own(line);
        let Some(base) = most_of(&own) else {
            return vec![];
        };
        let drawn = self.word_lines(&own);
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
            under: has(false),
            through: has(true),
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
    (a.face == b.face && a.color == b.color && a.raised == b.raised)
        && (a.under == b.under && a.through == b.through)
        && (a.size - b.size).abs() < 0.25
}

/// Lines from the top down, those that carry on from each other as one: a
/// table's rule is drawn a cell at a time, and an underline a word at a time.
fn joined(mut lines: Vec<LookLine>) -> Vec<LookLine> {
    lines.sort_by(|a, b| {
        let row = |l: &LookLine| (l.y * 4.0).round() as i64;
        row(a).cmp(&row(b)).then(a.from.total_cmp(&b.from))
    });
    let mut out: Vec<LookLine> = Vec::with_capacity(lines.len());
    for l in lines {
        match out.last_mut() {
            Some(last)
                if (last.y - l.y).abs() < 0.3
                    && l.from - last.to < 0.6
                    && last.color == l.color =>
            {
                last.to = last.to.max(l.to);
                last.thick = last.thick.max(l.thick);
            }
            _ => out.push(l),
        }
    }
    out.sort_by(|a, b| a.y.total_cmp(&b.y));
    out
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
        };
        let runs = PageLooks::new(looks, None).runs(&line("a bc d", 10.0));
        runs.iter()
            .filter(|r| r.under || r.through)
            .map(|r| (r.from, r.to, r.under, r.through))
            .collect()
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
