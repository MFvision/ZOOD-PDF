//! Shaped glyphs written as text-showing operators, so that what they say
//! can be read back.
//!
//! Runs of glyphs go in TJ arrays from a text matrix at their start; a glyph
//! the shaper moved (a mark, a cursive attachment) is placed on its own. An
//! Arabic letter that is not one plain glyph is shown with the glyph made for
//! it (letters.rs), so that a word is one unbroken run of characters. Where
//! there is none, and for left-to-right text, a word whose glyphs do not
//! spell it one glyph at a time is marked with its text as `/ActualText`.
use std::ops::Range;

use lopdf::content::Operation;
use lopdf::{dictionary, Object, StringFormat};
use warraq_text::{clusters, ShapedGlyph, Shaper};

use crate::fonts::FontSubset;
use crate::letters::{letters_of, typed};

/// How far a glyph may stand from its place before the pen is put right, in
/// thousandths of an em: a fiftieth of a point in ordinary text.
const MOST_OWED: f32 = 1.5;

/// One line of glyphs, in visual order, and where it goes.
pub(crate) struct ShownLine<'a> {
    pub glyphs: &'a [ShapedGlyph],
    /// The text matrix at the line's start; the font size is set by `Tf`.
    pub matrix: [f32; 6],
    pub size: f32,
    /// Advance added to each space, in thousandths of an em (justification).
    pub space_stretch: f32,
    /// Stretches of the glyphs (index ranges, in order, not overlapping)
    /// that read as one text: a left-to-right stretch set inside a
    /// right-to-left line, whose order a reader could not tell from the page.
    pub groups: &'a [(Range<usize>, String)],
}

/// A run of a line's glyphs, and the text to read for them when theirs would
/// not do.
#[derive(Debug, PartialEq)]
pub(crate) struct Span {
    pub range: Range<usize>,
    pub actual_text: Option<String>,
    /// The glyphs made for the letter this is, shown instead of its own, and
    /// how far before the pen they start (thousandths of an em).
    pub letter: Option<(Vec<u16>, f32)>,
}

fn is_space(g: &ShapedGlyph) -> bool {
    !g.text.is_empty() && g.text.chars().all(char::is_whitespace)
}

/// The glyphs of a line, each sign named as it is seen: "(" in Arabic is drawn
/// as the ")" of its line and has that name. Chrome and Edge put such a line in
/// the order it is read and turn every sign of it round. Word and InDesign name
/// them as typed, which Firefox, Poppler and MuPDF read right and Chrome turned:
/// no name suits both, and Chrome's reader is the one most people have.
pub(crate) fn as_seen(shaper: &Shaper, glyphs: Vec<ShapedGlyph>) -> Vec<ShapedGlyph> {
    let named = |g: ShapedGlyph| match shaper.turned(&g) {
        Some(seen) => ShapedGlyph {
            text: seen.to_string(),
            ..g
        },
        None => g,
    };
    glyphs.into_iter().map(named).collect()
}

/// Whether the one on the right is the next in the text after the one on the
/// left, or the one before it. Where two directions meet it is neither: of
/// «العربية سهلة, he said» the comma is seen beside the first word, and follows
/// the second. Written as one word they were copied as «العربية,» (2027-01-01).
fn follow_on(left: &ShapedGlyph, right: &ShapedGlyph) -> bool {
    left.offset + left.text.len() == right.offset || right.offset + right.text.len() == left.offset
}

/// The line's words and spaces; a right-to-left word letter by letter. A word
/// ends at a space, and where its letters no longer follow one another in the
/// text. Each has `/ActualText` when its glyphs alone would not read back as it
/// (a cluster of more than one glyph, a glyph the ToUnicode map gives other
/// text, a glyph moved off the line) and it has no glyph of its own.
pub(crate) fn spans(subset: &FontSubset, shaper: &Shaper, glyphs: &[ShapedGlyph]) -> Vec<Span> {
    let mut out = Vec::new();
    let mut word: Vec<Range<usize>> = Vec::new();
    let end_word = |word: &mut Vec<Range<usize>>, out: &mut Vec<Span>| {
        let (Some(first), Some(last)) = (word.first(), word.last()) else {
            return;
        };
        let range = first.start..last.end;
        let misread_cluster = |cluster: &Range<usize>| {
            let g = &glyphs[cluster.start];
            cluster.len() > 1
                || subset.tounicode.get(&subset.cid(g.gid)) != Some(&g.text)
                || glyphs[cluster.clone()]
                    .iter()
                    .any(|g| g.x_offset != 0.0 || g.y_offset != 0.0)
        };
        // A right-to-left word is taken letter by letter, not whole: readers
        // that put a right-to-left line in reading order themselves (Poppler,
        // MuPDF, and so Word's PDF import) would turn a whole word's text
        // around a second time ("ةكرش" for "شركة").
        let rtl = if word.len() > 1 {
            glyphs[first.start].offset > glyphs[last.start].offset
        } else {
            glyphs[first.start]
                .text
                .chars()
                .any(warraq_text::is_rtl_char)
        };
        if rtl {
            for unit in letters_of(&glyphs[range.clone()]) {
                let unit = unit.start + range.start..unit.end + range.start;
                let letter = subset
                    .letter_cids(shaper, &glyphs[unit.clone()])
                    .map(|(cids, lead)| (cids.to_vec(), lead));
                let clusters: Vec<Range<usize>> = clusters(&glyphs[unit.clone()])
                    .into_iter()
                    .map(|c| c.start + unit.start..c.end + unit.start)
                    .collect();
                let misread = letter.is_none()
                    && (clusters.len() > 1 || clusters.iter().any(misread_cluster));
                out.push(Span {
                    actual_text: misread.then(|| typed(&glyphs[unit.clone()])),
                    range: unit,
                    letter,
                });
            }
            word.clear();
            return;
        }
        let misread = word.iter().any(misread_cluster);
        // The word as it was typed: its clusters in the order of the text
        // they came from, whatever order they are laid out in.
        let actual_text = misread.then(|| {
            let mut typed: Vec<&ShapedGlyph> = word.iter().map(|c| &glyphs[c.start]).collect();
            typed.sort_by_key(|g| g.offset);
            typed.iter().map(|g| g.text.as_str()).collect::<String>()
        });
        out.push(Span {
            range,
            actual_text,
            letter: None,
        });
        word.clear();
    };
    for cluster in clusters(glyphs) {
        if is_space(&glyphs[cluster.start]) {
            end_word(&mut word, &mut out);
            out.push(Span {
                range: cluster,
                actual_text: None,
                letter: None,
            });
        } else {
            let before = word.last().map(|last| &glyphs[last.start]);
            if before.is_some_and(|before| !follow_on(before, &glyphs[cluster.start])) {
                end_word(&mut word, &mut out);
            }
            word.push(cluster);
        }
    }
    end_word(&mut word, &mut out);
    out
}

/// A PDF text string: UTF-16BE with its byte order mark.
fn text_string(text: &str) -> Object {
    let mut bytes = vec![0xFE, 0xFF];
    for unit in text.encode_utf16() {
        bytes.extend(unit.to_be_bytes());
    }
    Object::String(bytes, StringFormat::Hexadecimal)
}

/// Writes `line`'s glyphs as text operators into `ops`, inside a text object.
pub(crate) fn show_line(
    ops: &mut Vec<Operation>,
    subset: &FontSubset,
    shaper: &Shaper,
    line: &ShownLine,
) {
    let [a, b, c, d, e, f] = line.matrix;
    // The text matrix `dx` along the line and `dy` up from its start.
    let at = |dx: f32, dy: f32| {
        Operation::new(
            "Tm",
            [a, b, c, d, e + dx * a + dy * c, f + dx * b + dy * d]
                .into_iter()
                .map(Object::Real)
                .collect(),
        )
    };
    let stretch = |g: &ShapedGlyph| {
        if is_space(g) {
            line.space_stretch
        } else {
            0.0
        }
    };
    // PDF advances by the width the font states for a glyph: each is
    // corrected to the shaped advance, and a space widened by the stretch (a
    // negative number in TJ moves the pen on). A run is its glyphs with that
    // correction, a letter's own together.
    let item = |g: &ShapedGlyph| {
        let cid = subset.cid(g.gid);
        (vec![cid], subset.width(cid) - g.x_advance - stretch(g))
    };
    let items = |run: &[(Vec<u16>, f32)]| -> Vec<Object> {
        let mut items = Vec::with_capacity(run.len() * 2);
        // What whole widths leave is gathered until it is worth a number.
        let mut owed = 0.0f32;
        for (cids, adjust) in run {
            items.push(Object::String(
                cids.iter().flat_map(|cid| cid.to_be_bytes()).collect(),
                StringFormat::Hexadecimal,
            ));
            owed += adjust;
            if owed.abs() > MOST_OWED {
                items.push(Object::Real(owed));
                owed = 0.0;
            }
        }
        items
    };
    let scale = line.size / 1000.0;
    let mut pen = 0.0f32;
    let mut run: Vec<(Vec<u16>, f32)> = Vec::new();
    let mut run_start = 0.0f32;
    let flush = |ops: &mut Vec<Operation>, run: &mut Vec<(Vec<u16>, f32)>, start: f32| {
        if !run.is_empty() {
            ops.push(at(start, 0.0));
            ops.push(Operation::new("TJ", vec![Object::Array(items(run))]));
            run.clear();
        }
    };
    let mut pieces = Vec::new();
    let mut done = 0;
    for (range, text) in line.groups {
        if range.start < done || range.end > line.glyphs.len() || range.is_empty() {
            continue;
        }
        pieces.extend(
            spans(subset, shaper, &line.glyphs[done..range.start])
                .into_iter()
                .map(|s| Span {
                    range: s.range.start + done..s.range.end + done,
                    ..s
                }),
        );
        pieces.push(Span {
            range: range.clone(),
            actual_text: Some(text.clone()),
            letter: None,
        });
        done = range.end;
    }
    pieces.extend(
        spans(subset, shaper, &line.glyphs[done..])
            .into_iter()
            .map(|s| Span {
                range: s.range.start + done..s.range.end + done,
                ..s
            }),
    );
    for span in pieces {
        if let Some(text) = &span.actual_text {
            flush(ops, &mut run, run_start);
            ops.push(Operation::new(
                "BDC",
                vec![
                    Object::Name(b"Span".to_vec()),
                    Object::Dictionary(dictionary! { "ActualText" => text_string(text) }),
                ],
            ));
        }
        if let Some((cids, lead)) = &span.letter {
            match run.last_mut() {
                Some((_, adjust)) => *adjust += lead,
                None => run_start = pen - lead * scale,
            }
            let moved: f32 = line.glyphs[span.range.clone()]
                .iter()
                .map(|g| g.x_advance)
                .sum();
            // One string, so that they stay together.
            let stated: f32 = cids.iter().map(|cid| subset.width(*cid)).sum();
            run.push((cids.clone(), stated - lead - moved));
            pen += moved * scale;
            continue;
        }
        for g in &line.glyphs[span.range.clone()] {
            if g.x_offset != 0.0 || g.y_offset != 0.0 {
                flush(ops, &mut run, run_start);
                ops.push(at(pen + g.x_offset * scale, g.y_offset * scale));
                ops.push(Operation::new("TJ", vec![Object::Array(items(&[item(g)]))]));
            } else {
                if run.is_empty() {
                    run_start = pen;
                }
                run.push(item(g));
            }
            pen += (g.x_advance + stretch(g)) * scale;
        }
        if span.actual_text.is_some() {
            flush(ops, &mut run, run_start);
            ops.push(Operation::new("EMC", vec![]));
        }
    }
    flush(ops, &mut run, run_start);
}

#[cfg(test)]
mod tests {
    use super::*;

    const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

    /// What a line says as another program takes it, left to right: each
    /// character shown, or a span's `/ActualText`, which it reads whole.
    fn shown(text: &str) -> (Vec<String>, FontSubset, Vec<Operation>) {
        let shaper = Shaper::new(AMIRI).unwrap();
        let glyphs = shaper.shape_line(text);
        let subset = FontSubset::build(AMIRI, &shaper, &glyphs).unwrap();
        let mut ops = Vec::new();
        show_line(
            &mut ops,
            &subset,
            &shaper,
            &ShownLine {
                glyphs: &glyphs,
                matrix: [1.0, 0.0, 0.0, 1.0, 100.0, 700.0],
                size: 12.0,
                space_stretch: 0.0,
                groups: &[],
            },
        );
        let mut said = Vec::new();
        for op in &ops {
            if op.operator != "TJ" {
                continue;
            }
            for item in op.operands[0].as_array().unwrap() {
                let Object::String(codes, _) = item else {
                    continue;
                };
                for code in codes.chunks(2) {
                    let cid = u16::from_be_bytes([code[0], code[1]]);
                    said.push(subset.tounicode.get(&cid).cloned().unwrap_or_default());
                }
            }
        }
        (said, subset, ops)
    }

    fn turned(said: &[String]) -> String {
        said.iter().rev().map(String::as_str).collect()
    }

    fn marked(ops: &[Operation]) -> usize {
        ops.iter().filter(|op| op.operator == "BDC").count()
    }

    #[test]
    fn letters_of_several_glyphs_are_one_character_each() {
        // Amiri draws the kha and the lam with two glyphs each here.
        let (said, _, ops) = shown("لكن في الخير");
        assert_eq!(turned(&said), "لكن في الخير");
        assert_eq!(marked(&ops), 0, "nothing for a reader to turn round twice");
        assert_eq!(
            ops.iter().filter(|op| op.operator == "Tm").count(),
            1,
            "one unbroken run"
        );
    }

    #[test]
    fn a_letter_and_its_marks_are_read_in_order_and_latin_as_it_is() {
        let (said, _, ops) = shown("يتركَّز Warraq");
        // Left to right, the Latin word stands first and the Arabic one is
        // laid from its end.
        let latin: String = said[..6].concat();
        assert_eq!(latin, "Warraq");
        assert_eq!(turned(&said[6..]), "يتركَّز ");
        assert_eq!(marked(&ops), 0);
    }

    #[test]
    fn a_word_of_two_directions_keeps_its_number() {
        let (said, _, _) = shown("العدد123 ثَمّ");
        assert_eq!(turned(&said), "العدد321 ثَمّ");
        let shaper = Shaper::new(AMIRI).unwrap();
        let glyphs = shaper.shape_line("العدد123");
        assert_eq!(typed(&glyphs), "العدد123");
    }

    #[test]
    fn a_word_ends_where_what_stands_beside_it_is_of_another_place() {
        // The comma is seen beside the first of the two Arabic words, and comes
        // after the second.
        for text in ["Street: لكن الخير, Riyadh", "في Office، الخير"] {
            let (_, _, ops) = shown(text);
            let said: Vec<String> = (ops.iter().filter(|op| op.operator == "BDC"))
                .map(|op| format!("{:?}", op.operands))
                .collect();
            assert!(said.is_empty(), "{text}: {said:?}");
        }
    }

    #[test]
    fn a_letters_glyphs_are_one_string_and_move_the_pen_as_far_as_it_does() {
        for text in ["لكن في", "السلام", "كَّ"] {
            let (_, subset, ops) = shown(text);
            let shaper = Shaper::new(AMIRI).unwrap();
            let shaped: f32 = shaper.shape_line(text).iter().map(|g| g.x_advance).sum();
            assert_eq!(ops[0].operator, "Tm", "the first run starts at the line's");
            let mut pen = 0.0f32;
            for op in ops.iter().filter(|op| op.operator == "TJ") {
                for item in op.operands[0].as_array().unwrap() {
                    match item {
                        Object::String(codes, _) => codes.chunks(2).for_each(|c| {
                            pen += subset.width(u16::from_be_bytes([c[0], c[1]]));
                        }),
                        by => pen -= by.as_float().unwrap(),
                    }
                }
            }
            assert!((pen - shaped).abs() <= MOST_OWED, "{text}: {pen} {shaped}");
        }
    }

    #[test]
    fn a_letter_there_is_no_glyph_for_still_carries_its_text() {
        let shaper = Shaper::new(AMIRI).unwrap();
        let glyphs = shaper.shape_line("لكن");
        // A subset made without it, as one whose font could not be added to.
        let subset = FontSubset::build(AMIRI, &shaper, &[]).unwrap();
        let texts: Vec<Option<String>> = spans(&subset, &shaper, &glyphs)
            .into_iter()
            .map(|s| s.actual_text)
            .collect();
        assert_eq!(
            texts,
            ["ن", "ك", "ل"].map(|t| Some(t.to_string())),
            "letter by letter"
        );
    }
}
