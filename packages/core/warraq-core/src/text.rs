//! Editing a page's text: its paragraphs as a person can hold them, and what
//! can be done with one — set again in other words, moved, made larger or
//! smaller, taken off — and words added where the reader pointed.
//!
//! Every place here is on the page as it is shown: points from its top-left
//! corner, y down, after its crop box and its turn. `warraq_pdf::blocks`
//! says how that is written into the file, and how words that were added,
//! changed or moved stay a block of their own.
use serde::Serialize;
use warraq_pdf::blocks::{turn_and_scale, BlockInfo, Face, Held, Layout, NewText};
use warraq_pdf::ownfont::PageFonts;
use warraq_pdf::Matrix;
use warraq_text::{
    detect_paragraphs, edit_paragraphs, reconstruct_lines, whole_paragraph, Direction, Paragraph,
    PositionedGlyph, TextLine,
};

use crate::room::{self, Room};
use crate::{CoreError, Document, Reading};

/// x, top, width and height in points.
pub(crate) type Rect = (f32, f32, f32, f32);

/// The least and the most a block may be scaled by at once.
const SCALE: std::ops::RangeInclusive<f32> = 0.2..=5.0;
/// Letters smaller than this cannot be read, and larger ones have no page.
const SIZE: std::ops::RangeInclusive<f32> = 0.5..=4000.0;
/// How much of a block must stay on the page when it is moved, in points.
const KEPT_ON_PAGE: f32 = 1.0;

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ParagraphReplacement {
    pub lines_drawn: usize,
    /// True when the text was drawn with a bundled font instead of the original.
    pub font_substituted: bool,
    /// True when the text had to be shrunk to fit the room there is.
    pub shrunk: bool,
    /// True when it still runs past it; the user should be warned.
    pub overflowed: bool,
    /// The size actually used.
    pub font_size: f32,
}

/// What a paragraph of the edit view is set in, for the host that must
/// choose a font for the text that replaces it, and what can be done with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParagraphFont {
    /// The face as the file names it — family, weight, slant, serif or
    /// sans — of the font most of the paragraph's runs use; `None` when the
    /// file names none (a Type 3 font).
    pub face: Option<warraq_pdf::OriginalFace>,
    /// Whether the paragraph's own font can draw the text it has now, so an
    /// edit that keeps to its letters needs no other font
    /// (`warraq_pdf::ownfont`). Never true for right-to-left text.
    pub own_font: bool,
    /// Whether moving the words moves what is seen: false for the invisible
    /// text a scan carries over its picture, whose words would stay behind.
    pub movable: bool,
    /// Whether it is a block of its own: words that were added, changed or
    /// moved.
    pub added: bool,
}

/// The size a substitute face is drawn at so the paragraph's own words take
/// the width they took before. Drawn at the original's size, a substitute can
/// be much larger than the face it stands in for (Cairo's Arabic beside
/// Arial's): a one-letter typo fix came back bigger and heavier, with its
/// lines touching (First Five, 2026-10-31). Never larger than the original
/// size, and never below three quarters of it.
pub(crate) fn size_matching_width(
    font: &[u8],
    lines: &[&TextLine],
    size: f32,
    direction: warraq_text::Direction,
) -> f32 {
    let Ok(shaper) = warraq_text::Shaper::new(font) else {
        return size;
    };
    let (mut was, mut now) = (0.0f32, 0.0f32);
    for line in lines {
        if line.turned.is_some() || line.text.trim().is_empty() || line.width <= 0.0 {
            continue;
        }
        let advance: f32 = shaper
            .shape_run(&line.text, direction)
            .iter()
            .map(|glyph| glyph.x_advance)
            .sum();
        if advance <= 0.0 {
            continue;
        }
        was += line.width;
        now += advance / 1000.0 * size;
    }
    if !(was > 0.0 && now > 0.0) {
        return size;
    }
    size * (was / now).clamp(0.75, 1.0)
}

/// A page's paragraphs as the editor holds them.
struct EditText {
    paragraphs: Vec<Paragraph>,
    held: Vec<HeldText>,
}

/// Where a paragraph is and how it is set, in the frame its text is upright
/// in: that of the page as shown, unless the text runs up its margin or the
/// page was turned after a block was written.
#[derive(Debug, Clone)]
struct HeldText {
    /// Its block, when it is one of its own.
    block: Option<BlockInfo>,
    /// From that frame to the page as shown.
    upright: Matrix,
    lines: Vec<TextLine>,
    bbox: Rect,
}

fn frame_line_of(line: &TextLine) -> Option<(TextLine, Matrix)> {
    let turned = line.turned.as_ref()?;
    let x0 = turned.spans.iter().map(|s| s.0).fold(f32::MAX, f32::min);
    let x1 = turned.spans.iter().map(|s| s.1).fold(f32::MIN, f32::max);
    if turned.spans.is_empty() || !(x1 > x0 && turned.size > 0.0) {
        return None;
    }
    let (s, c) = turned.angle.sin_cos();
    Some((
        TextLine {
            text: line.text.clone(),
            x: x0,
            y: turned.baseline - turned.size,
            width: x1 - x0,
            height: 1.2 * turned.size,
            direction: line.direction,
            spans: turned.spans.clone(),
            turned: None,
        },
        Matrix([c, -s, s, c, 0.0, 0.0]),
    ))
}

/// A line with the box of its letters: a line's own box takes its last letter
/// to be as wide as most are, and an Arabic line that starts with an alef (and
/// most start with one) reached past its real edge, so what replaced it began
/// that much further right.
fn snug(mut line: TextLine) -> TextLine {
    if line.turned.is_none() && line.spans.len() == line.text.chars().count() {
        let letters = || {
            line.text
                .chars()
                .zip(&line.spans)
                .filter(|(c, _)| !c.is_whitespace())
                .map(|(_, span)| *span)
        };
        let x0 = letters().map(|s| s.0).fold(f32::MAX, f32::min);
        let x1 = letters().map(|s| s.1).fold(f32::MIN, f32::max);
        if x1 > x0 && x0.is_finite() && x1.is_finite() {
            (line.x, line.width) = (x0, x1 - x0);
        }
    }
    line
}

/// The box round lines; that of `otherwise` when there are none.
fn round(lines: &[TextLine], otherwise: Rect) -> Rect {
    if lines.is_empty() {
        return otherwise;
    }
    let left = lines.iter().map(|l| l.x).fold(f32::MAX, f32::min);
    let top = lines.iter().map(|l| l.y).fold(f32::MAX, f32::min);
    let right = lines.iter().map(|l| l.x + l.width).fold(f32::MIN, f32::max);
    let bottom = lines
        .iter()
        .map(|l| l.y + l.height)
        .fold(f32::MIN, f32::max);
    (left, top, right - left, bottom - top)
}

/// Where among the page's paragraphs a block is read: after the nearest one
/// above it that it stands under, or before the first below it. So a
/// paragraph that is changed where it stands keeps its number, and someone
/// who steps through the page meets the words where they see them.
fn place_in_reading(paragraphs: &[Paragraph], (x, y, w, _): Rect) -> usize {
    let beside = || {
        paragraphs
            .iter()
            .enumerate()
            .map(|(i, p)| (i, p.bbox))
            .filter(|(_, b)| (b.0 + b.2).min(x + w) > b.0.max(x))
    };
    let above = beside()
        .filter(|(_, b)| b.1 < y)
        .max_by(|(_, a), (_, b)| a.1.total_cmp(&b.1));
    let below = beside()
        .filter(|(_, b)| b.1 >= y)
        .min_by(|(_, a), (_, b)| a.1.total_cmp(&b.1));
    match (above, below) {
        (Some((i, _)), _) => i + 1,
        (None, Some((i, _))) => i,
        // Beside nothing at all: by its height on the page.
        (None, None) => paragraphs
            .iter()
            .position(|p| p.bbox.1 > y)
            .unwrap_or(paragraphs.len()),
    }
}

/// Whether a picture under a paragraph draws its words too.
#[derive(Debug, Clone, Copy, PartialEq)]
enum PictureWords {
    None,
    /// It does, on one colour: that colour, and the box to paint in it.
    Cover([f32; 3], Rect),
    /// It does, on something no one colour can cover.
    Uncoverable,
}

/// The box round a box that is turned.
pub(crate) fn turned_box(m: Matrix, (x, y, w, h): Rect) -> Rect {
    if m == Matrix::IDENTITY {
        return (x, y, w, h);
    }
    let corners = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)].map(|(x, y)| m.apply(x, y));
    let left = corners.iter().map(|p| p.0).fold(f32::MAX, f32::min);
    let right = corners.iter().map(|p| p.0).fold(f32::MIN, f32::max);
    let top = corners.iter().map(|p| p.1).fold(f32::MAX, f32::min);
    let bottom = corners.iter().map(|p| p.1).fold(f32::MIN, f32::max);
    (left, top, right - left, bottom - top)
}

/// The glyphs of the page as shown, in the frame `upright` takes to it.
fn in_frame(glyphs: Vec<PositionedGlyph>, upright: Matrix) -> Vec<PositionedGlyph> {
    let Some(back) = (upright != Matrix::IDENTITY)
        .then(|| upright.invert())
        .flatten()
    else {
        return glyphs;
    };
    let turn = (-upright.0[1]).atan2(upright.0[0]);
    glyphs
        .into_iter()
        .map(|mut g| {
            (g.x, g.y) = back.apply(g.x, g.y);
            let angle = g.angle - turn;
            g.angle = angle.sin().atan2(angle.cos());
            if g.angle.abs() < 0.01 {
                g.angle = 0.0;
            }
            g
        })
        .collect()
}

impl HeldText {
    fn held(&self, para: &Paragraph) -> Held {
        match &self.block {
            Some(block) => Held::Block(block.id),
            None => Held::Page(para.bbox),
        }
    }

    /// The size of its first line, and that line's baseline.
    fn first(&self) -> (f32, f32) {
        let line = self.lines.first();
        let size = line.map_or(1.0, |l| (l.height / 1.2).max(1.0));
        (size, line.map_or(self.bbox.1, |l| l.y) + size)
    }

    /// The left and right edges a block's text is kept between, in the
    /// frame its lines are in.
    fn kept_edges(&self) -> Option<(f32, f32)> {
        let block = self.block.as_ref()?;
        let (a, b) = block.layout.edges?;
        let back = block.to_shown.then(self.upright.invert()?);
        let (x0, x1) = (back.apply(a, 0.0).0, back.apply(b, 0.0).0);
        (x0.is_finite() && x1.is_finite() && x1 > x0).then_some((x0, x1))
    }

    /// The edges it is set between: those it is kept between, or its own.
    fn edges(&self) -> (f32, f32) {
        let (x, _, w, _) = self.bbox;
        self.kept_edges().unwrap_or((x, x + w))
    }
}

impl Document {
    /// Paragraphs of a page, in reading order, with their boxes in DEVICE space
    /// (y down from the top-left corner, points at scale 1) so the UI can hit-test
    /// them against what it drew: the page's own, and among them each block of
    /// words that were added, changed or moved.
    pub fn paragraphs(&self, index: usize) -> Result<Vec<Paragraph>, CoreError> {
        Ok(self.edit_text(index)?.paragraphs)
    }

    /// The page's paragraphs and how each is held.
    fn edit_text(&self, index: usize) -> Result<EditText, CoreError> {
        let (lines, mut paragraphs) = self.edit_view(index, Reading::Own)?;
        let mut out = EditText {
            held: paragraphs
                .iter_mut()
                .map(|para| {
                    let own: Vec<TextLine> = para
                        .lines
                        .iter()
                        .filter_map(|&i| lines.get(i).cloned())
                        .map(snug)
                        .collect();
                    para.bbox = round(&own, para.bbox);
                    if let [line] = own.as_slice() {
                        if let Some((level, upright)) = frame_line_of(line) {
                            let bbox = (level.x, level.y, level.width, level.height);
                            return HeldText {
                                block: None,
                                upright,
                                lines: vec![level],
                                bbox,
                            };
                        }
                    }
                    HeldText {
                        block: None,
                        upright: Matrix::IDENTITY,
                        lines: own,
                        bbox: para.bbox,
                    }
                })
                .collect(),
            paragraphs,
        };
        let blocks = self.cached_blocks(index)?;
        if blocks.is_empty() {
            return Ok(out);
        }
        let known = self.pdf.text_blocks(index)?;
        let mut before = lines.len();
        for (id, glyphs) in blocks {
            let Some(block) = known.iter().find(|b| b.id == id) else {
                continue;
            };
            let (upright, scale) =
                turn_and_scale(block.to_shown).unwrap_or((Matrix::IDENTITY, 1.0));
            let lines: Vec<TextLine> = reconstruct_lines(&in_frame(glyphs, upright))
                .into_iter()
                .map(snug)
                .collect();
            let Some(mut para) = whole_paragraph(&lines) else {
                continue;
            };
            let bbox = para.bbox;
            if let Some(alignment) = block.layout.alignment {
                para.alignment = alignment;
            }
            if let Some(direction) = block.layout.direction {
                para.direction = direction;
            }
            if let Some(leading) = block.layout.leading {
                para.leading = leading * scale;
            }
            para.bbox = turned_box(upright, bbox);
            for i in &mut para.lines {
                *i += before;
            }
            before += lines.len();
            let at = place_in_reading(&out.paragraphs, para.bbox);
            out.paragraphs.insert(at, para);
            out.held.insert(
                at,
                HeldText {
                    block: Some(*block),
                    upright,
                    lines,
                    bbox,
                },
            );
        }
        Ok(out)
    }

    /// The lines of a page as the editor takes them, and their paragraphs
    /// (whose `lines` index those lines): a page set in columns — cards side
    /// by side, a table — cut into its columns, so each is a paragraph of its
    /// own (`warraq_text::edit_paragraphs`).
    ///
    /// Replacing a paragraph blanks the text operators that start inside its
    /// box, so a column can only be edited on its own when its text is drawn
    /// by operators of its own. Where a piece cut from a line has none that
    /// starts in it — the whole line is one operator, spaced out — the page
    /// keeps its lines whole, as `detect_paragraphs` has them, rather than
    /// let an edit to one column take its neighbour's text with it.
    pub(crate) fn edit_view(
        &self,
        index: usize,
        reading: Reading,
    ) -> Result<(Vec<TextLine>, Vec<Paragraph>), CoreError> {
        let lines = self.cached_lines(index, reading)?;
        let (pieces, was_cut, paragraphs) = edit_paragraphs(&lines);
        if !was_cut.contains(&true) {
            return Ok((pieces, paragraphs));
        }
        let runs = warraq_pdf::ops::show_run_origins(&self.pdf, index)?;
        let own_runs = pieces.iter().zip(&was_cut).all(|(piece, cut)| {
            if !cut {
                return true;
            }
            let size = (piece.height / 1.2).max(1.0);
            runs.iter().any(|&(x, y, _)| {
                x >= piece.x - 0.2 * size
                    && x <= piece.x + piece.width + 0.2 * size
                    && y >= piece.y - 0.2 * size
                    && y <= piece.y + piece.height + 0.5 * size
            })
        });
        if own_runs {
            Ok((pieces, paragraphs))
        } else {
            let paragraphs = detect_paragraphs(&lines);
            Ok((lines, paragraphs))
        }
    }

    /// What each paragraph of a page is set in and what can be done with it,
    /// in the order of [`Document::paragraphs`].
    pub fn paragraph_fonts(&self, index: usize) -> Result<Vec<ParagraphFont>, CoreError> {
        let text = self.edit_text(index)?;
        let mut fonts = PageFonts::read(&self.pdf, index)?;
        Ok(text
            .paragraphs
            .iter()
            .zip(&text.held)
            .map(|(para, how)| {
                let held = how.held(para);
                ParagraphFont {
                    face: fonts.face_of(&held),
                    own_font: para.direction == Direction::Ltr
                        && fonts
                            .own_font(&held)
                            .is_some_and(|font| font.covers(&para.text)),
                    movable: !fonts.hidden(&held),
                    added: how.block.is_some(),
                }
            })
            .collect())
    }

    /// The paragraph an edit names, and how it is held.
    fn paragraph(
        &self,
        index: usize,
        para_index: usize,
    ) -> Result<(Paragraph, HeldText), CoreError> {
        // `page_size` is the page check: an index out of range fails here.
        self.page_size(index)?;
        let mut text = self.edit_text(index)?;
        if para_index >= text.paragraphs.len() {
            return Err(warraq_pdf::Error::Edit(format!(
                "no paragraph {para_index} on page {index}"
            ))
            .into());
        }
        Ok((
            text.paragraphs.swap_remove(para_index),
            text.held.swap_remove(para_index),
        ))
    }

    /// Where the block `id` is among the page's paragraphs now.
    fn paragraph_of_block(&self, index: usize, id: u32) -> Result<usize, CoreError> {
        self.edit_text(index)?
            .held
            .iter()
            .position(|h| h.block.is_some_and(|b| b.id == id))
            .ok_or_else(|| {
                warraq_pdf::Error::Edit("the text cannot be found where it was put".into()).into()
            })
    }

    /// Replace paragraph `para_index` of a page with `new_text`, reflowed with
    /// correct shaping, bidi and alignment: see [`Document::replace_text`].
    pub fn replace_paragraph(
        &mut self,
        index: usize,
        para_index: usize,
        new_text: &str,
        font: &[u8],
    ) -> Result<ParagraphReplacement, CoreError> {
        Ok(self
            .replace_text(index, para_index, new_text, font, (0.0, 0.0), None)?
            .1)
    }

    /// Replace a paragraph with `new_text`, where it is or moved `by`, and
    /// say where it is among the page's paragraphs now.
    ///
    /// With no `font` (an empty slice) the paragraph is redrawn in its OWN
    /// font, by that font's own character codes: the same resource, size and
    /// colour, nothing embedded (`warraq_pdf::ownfont`). That is possible only
    /// for left-to-right text whose every character the document's font
    /// already has; otherwise the answer is `E_OWN_FONT`, nothing is changed,
    /// and the host asks again with a font.
    ///
    /// A `font` given is shaped and embedded as a subset: one installed on
    /// the device, one from the open library or a bundled face, as the host
    /// chose. The returned flag says whether the text was drawn with a font
    /// other than the paragraph's own, i.e. whether the user should be told
    /// about a substitution (brief §15.5).
    ///
    /// `width` is how far the words run from their start edge before they
    /// wrap. Left out, one line grows into the free room beside it and wraps
    /// only when that is used up — corrected by three letters, a name used to
    /// come back smaller — and several lines keep the width they had. The
    /// letters are made smaller only when there is no room left at all.
    pub fn replace_text(
        &mut self,
        index: usize,
        para_index: usize,
        new_text: &str,
        font: &[u8],
        by: (f32, f32),
        width: Option<f32>,
    ) -> Result<(usize, ParagraphReplacement), CoreError> {
        let (para, how) = self.paragraph(index, para_index)?;
        let held = how.held(&para);
        self.stays_on_page(index, para.bbox, by)?;
        let (line_size, baseline) = how.first();
        let mut fonts = PageFonts::read(&self.pdf, index)?;
        let hidden = fonts.hidden(&held);
        if hidden && by != (0.0, 0.0) {
            return Err(CoreError::Picture);
        }
        let (face, size) = if font.is_empty() {
            let own = Some(para.direction)
                .filter(|d| *d == Direction::Ltr)
                .and_then(|_| fonts.own_font(&held))
                .filter(|own| own.covers(new_text))
                .ok_or(CoreError::OwnFont)?;
            let size = own.size;
            (Face::Own(Box::new(own)), size)
        } else {
            // A bold paragraph drawn in a face without bold (the bundled
            // faces have one weight) is drawn heavier rather than come back
            // regular.
            let was_bold = fonts.face_of(&held).is_some_and(|face| face.weight >= 600);
            let drawn_weight = warraq_text::fontfile::faces(&mut std::io::Cursor::new(font))
                .first()
                .map(|face| face.weight);
            let bold = was_bold && drawn_weight.is_some_and(|weight| weight < 600);
            let lines: Vec<&TextLine> = how.lines.iter().collect();
            let size = size_matching_width(font, &lines, line_size, para.direction);
            (Face::given(font, bold)?, size)
        };
        drop(fonts);
        let leading = para.leading.max(line_size * 1.15);

        // Across: from the edge its lines start at.
        let (left, right) = how.edges();
        let height = how.bbox.3;
        let rtl = para.direction == Direction::Rtl;
        let run_from_start = |run: f32| {
            if rtl {
                (right - run, right)
            } else {
                (left, left + run)
            }
        };
        let mut room: Option<Room> = None;
        let mut measured = |doc: &Document, across: f32| -> Result<Room, CoreError> {
            if let Some(room) = room {
                return Ok(room);
            }
            let found = doc.room_for(index, &how, &para, hidden, by, across)?;
            room = Some(found);
            Ok(found)
        };
        let (edges, keep_edges) = if let Some(width) = width {
            let least = size;
            if !(width.is_finite() && width > 0.0) {
                return Err(CoreError::Args("the width is not one".into()));
            }
            (run_from_start(width.max(least)), true)
        } else if how.lines.len() > 1 || how.kept_edges().is_some() {
            ((left, right), true)
        } else {
            // A little more than its width, so that a rounding never wraps it.
            let run = face.width(new_text) * size * 1.001 + 0.1;
            let had = right - left;
            if run <= had + 0.5 {
                (run_from_start(had.max(run)), false)
            } else {
                let room = measured(self, run)?.width.max(had);
                (run_from_start(run.min(room)), run > room)
            }
        };
        let across = edges.1 - edges.0;
        // And down: what it had, or the free room under it when it needs more.
        let lines = face.lines(new_text, across / size).max(1);
        let needs = (lines as f32 - 1.0) * leading + size;
        let down = if needs <= height + 0.5 {
            height
        } else {
            // The letters' tails under the last baseline want room too.
            (measured(self, across)?.height - 0.25 * size).max(height)
        };
        let fitted = warraq_pdf::ops::fit(&face, new_text, size, leading, across, down);

        // Words that are also part of a picture under the text stay on the
        // page when their text is erased: covered first, in the picture's
        // own colour around them.
        if how.block.is_none() {
            if let PictureWords::Cover(rgb, area) =
                self.picture_words_under(index, para.bbox, line_size)
            {
                warraq_pdf::ops::cover_area(self.pdf_mut(), index, area, rgb)?;
            }
        }
        let new = NewText {
            text: new_text,
            face: &face,
            size: fitted.size,
            leading: fitted.leading,
            edges,
            first_baseline: baseline,
            alignment: para.alignment,
            direction: para.direction,
            keep_edges,
            color: None,
            upright: how.upright,
        };
        let (id, lines_drawn) = self.pdf_mut().set_text(index, Some(&held), &new)?;
        if lines_drawn > 0 && by != (0.0, 0.0) {
            self.pdf_mut().move_text(
                index,
                &Held::Block(id),
                &Layout::default(),
                how.upright,
                Matrix([1.0, 0.0, 0.0, 1.0, by.0, by.1]),
            )?;
        }
        self.refresh_after_edit()?;
        let at = if lines_drawn > 0 {
            self.paragraph_of_block(index, id)?
        } else {
            para_index
        };
        Ok((
            at,
            ParagraphReplacement {
                lines_drawn,
                font_substituted: !font.is_empty(),
                shrunk: fitted.shrunk,
                overflowed: fitted.overflowed,
                font_size: fitted.size,
            },
        ))
    }

    /// Moves a paragraph `by` points across and down the page as shown. The
    /// words look and read exactly as before: nothing is drawn in another
    /// font. Returns where it is among the page's paragraphs now.
    pub fn move_text(
        &mut self,
        index: usize,
        para_index: usize,
        by: (f32, f32),
    ) -> Result<usize, CoreError> {
        let (para, how) = self.paragraph(index, para_index)?;
        self.stays_on_page(index, para.bbox, by)?;
        self.change_place(index, &para, &how, Matrix([1.0, 0.0, 0.0, 1.0, by.0, by.1]))
    }

    /// Makes a paragraph larger or smaller by `factor`, about its start edge
    /// and its top, as it is: nothing is laid out again. Returns where it is
    /// among the page's paragraphs now, and the size of its letters.
    pub fn scale_text(
        &mut self,
        index: usize,
        para_index: usize,
        factor: f32,
    ) -> Result<(usize, f32), CoreError> {
        if !SCALE.contains(&factor) {
            return Err(CoreError::Args(format!(
                "a block is scaled by {} to {} at once",
                SCALE.start(),
                SCALE.end()
            )));
        }
        let (para, how) = self.paragraph(index, para_index)?;
        let (size, _) = how.first();
        if !SIZE.contains(&(size * factor)) {
            return Err(warraq_pdf::Error::Edit(format!(
                "letters of {} points are not usable",
                size * factor
            ))
            .into());
        }
        let (left, right) = how.edges();
        let start = if para.direction == Direction::Rtl {
            right
        } else {
            left
        };
        let (x, y) = how.upright.apply(start, how.bbox.1);
        let about = Matrix([
            factor,
            0.0,
            0.0,
            factor,
            x * (1.0 - factor),
            y * (1.0 - factor),
        ]);
        let at = self.change_place(index, &para, &how, about)?;
        let size = self.edit_text(index)?.held[at].first().0;
        Ok((at, size))
    }

    /// Moves or scales a paragraph: `change` of the page as shown.
    fn change_place(
        &mut self,
        index: usize,
        para: &Paragraph,
        how: &HeldText,
        change: Matrix,
    ) -> Result<usize, CoreError> {
        let held = how.held(para);
        if PageFonts::read(&self.pdf, index)?.hidden(&held) {
            return Err(CoreError::Picture);
        }
        let (size, _) = how.first();
        if how.block.is_none() {
            // The picture's own copy of the words would show where they were.
            if let PictureWords::Cover(rgb, area) = self.picture_words_under(index, para.bbox, size)
            {
                warraq_pdf::ops::cover_area(self.pdf_mut(), index, area, rgb)?;
            }
        }
        let layout = Layout {
            // One line runs on into the room beside it; several keep the
            // width they were set to.
            edges: (how.lines.len() > 1).then(|| how.edges()),
            leading: Some(para.leading),
            alignment: Some(para.alignment),
            direction: Some(para.direction),
        };
        let id = self
            .pdf_mut()
            .move_text(index, &held, &layout, how.upright, change)?;
        self.refresh_after_edit()?;
        self.paragraph_of_block(index, id)
    }

    /// Takes a paragraph off the page. Words that are part of a picture are
    /// covered in the picture's own colour; where nothing can cover them the
    /// answer is `E_PICTURE`, and nothing is changed.
    pub fn delete_text(&mut self, index: usize, para_index: usize) -> Result<(), CoreError> {
        let (para, how) = self.paragraph(index, para_index)?;
        let held = how.held(&para);
        if how.block.is_none() {
            let (size, _) = how.first();
            match self.picture_words_under(index, para.bbox, size) {
                PictureWords::Cover(rgb, area) => {
                    warraq_pdf::ops::cover_area(self.pdf_mut(), index, area, rgb)?;
                }
                PictureWords::Uncoverable if PageFonts::read(&self.pdf, index)?.hidden(&held) => {
                    return Err(CoreError::Picture);
                }
                _ => {}
            }
        }
        self.pdf_mut().delete_text(index, &held)?;
        self.refresh_after_edit()
    }

    /// How wide a line of a paragraph may run from its start edge, and how
    /// far down the paragraph may go from its top, before it meets other
    /// text, a picture's edge, or the page's own margin.
    pub fn text_room(&self, index: usize, para_index: usize) -> Result<Room, CoreError> {
        let (para, how) = self.paragraph(index, para_index)?;
        let hidden = PageFonts::read(&self.pdf, index)?.hidden(&how.held(&para));
        let (left, right) = how.edges();
        self.room_for(index, &how, &para, hidden, (0.0, 0.0), right - left)
    }

    fn room_for(
        &self,
        index: usize,
        how: &HeldText,
        para: &Paragraph,
        hidden: bool,
        by: (f32, f32),
        across: f32,
    ) -> Result<Room, CoreError> {
        let (size, _) = how.first();
        let (left, right) = how.edges();
        room::measure(
            self,
            index,
            &room::Asked {
                upright: how.upright,
                edges: (left, right),
                bbox: how.bbox,
                size,
                rtl: para.direction == Direction::Rtl,
                loose: hidden,
                by,
                across,
            },
        )
    }

    /// Refuses a move that would take a paragraph off the page.
    fn stays_on_page(
        &self,
        index: usize,
        (x, y, w, h): Rect,
        (dx, dy): (f32, f32),
    ) -> Result<(), CoreError> {
        let (width, height) = self.page_size(index)?;
        let (x, y) = (x + dx, y + dy);
        let seen = x + w >= KEPT_ON_PAGE
            && y + h >= KEPT_ON_PAGE
            && x <= width - KEPT_ON_PAGE
            && y <= height - KEPT_ON_PAGE;
        if (dx, dy) == (0.0, 0.0) || seen {
            return Ok(());
        }
        Err(warraq_pdf::Error::Edit("that would take the text off the page".into()).into())
    }

    /// Draw `text` on a page at a point the reader chose, in the bundled `font`.
    ///
    /// `x` and `y` are UI coordinates — points from the top-left corner of the
    /// page, the same frame `paragraphs` reports — because that is what the
    /// interface hit-tests against. `x` is where the line *starts*: the left
    /// edge of a Latin run and the right edge of an Arabic one, so in both
    /// scripts the text grows away from the point that was clicked. `y` is the
    /// top of the line, not its baseline.
    pub fn add_text(
        &mut self,
        index: usize,
        x: f32,
        y: f32,
        size: f32,
        text: &str,
        font: &[u8],
    ) -> Result<(), CoreError> {
        self.add_text_in_color(index, x, y, size, text, font, None)
    }

    /// `add_text` in a colour: `color` is RGB from 0 to 1, or `None` for
    /// black. The iPhone and iPad app offers a colour beside the face and the
    /// size, so a line added to a page can be told apart from what was
    /// printed on it.
    #[allow(clippy::too_many_arguments)]
    pub fn add_text_in_color(
        &mut self,
        index: usize,
        x: f32,
        y: f32,
        size: f32,
        text: &str,
        font: &[u8],
        color: Option<[f32; 3]>,
    ) -> Result<(), CoreError> {
        self.add_block(index, (x, y), size, text, font, color)?;
        Ok(())
    }

    /// `add_text_in_color`, and where the new block is among the page's
    /// paragraphs.
    pub fn add_block(
        &mut self,
        index: usize,
        (x, y): (f32, f32),
        size: f32,
        text: &str,
        font: &[u8],
        color: Option<[f32; 3]>,
    ) -> Result<usize, CoreError> {
        if text.trim().is_empty() {
            return Err(warraq_pdf::Error::Edit("there is no text to add".into()).into());
        }
        if !(size.is_finite() && size > 0.0) {
            return Err(warraq_pdf::Error::Edit(format!("font size {size} is not usable")).into());
        }
        // `page_size` is also the page check: an index out of range fails here.
        self.page_size(index)?;
        let id = warraq_pdf::ops::add_line(
            self.pdf_mut(),
            index,
            text,
            font,
            size,
            (x, y + size),
            color,
        )?;
        self.refresh_after_edit()?;
        self.paragraph_of_block(index, id)
    }

    /// Whether a paragraph's words (box in UI points from the top-left, and
    /// its text size) are also drawn by a picture under them, as on pages
    /// that are one image with their words again as text on top; and if so,
    /// the colour around them (0 to 1) and the box to cover. Only where the
    /// surround is one colour: over a photo nothing is covered, rather than
    /// paint a box on it.
    fn picture_words_under(&self, index: usize, area: Rect, size: f32) -> PictureWords {
        self.picture_words(index, area, size)
            .unwrap_or(PictureWords::None)
    }

    fn picture_words(
        &self,
        index: usize,
        (x, y_top, w, h): Rect,
        size: f32,
    ) -> Option<PictureWords> {
        let (page_width, page_height) = self.page_size(index).ok()?;
        if !(page_width > 0.0 && page_height > 0.0 && w > 0.0 && h > 0.0) {
            return None;
        }
        let scale = (2400.0 / page_width.max(page_height)).clamp(0.5, 2.0);
        let (bitmap, _) = self.render_without_text(index, scale).ok()?;
        let (bw, bh) = (bitmap.width as i64, bitmap.height as i64);
        if bitmap.rgba.len() < (bw * bh * 4) as usize {
            return None;
        }
        let px = bw as f32 / page_width;
        let pixel = |cx: i64, cy: i64| -> [f32; 3] {
            let i = ((cy.clamp(0, bh - 1) * bw + cx.clamp(0, bw - 1)) * 4) as usize;
            let a = f32::from(bitmap.rgba[i + 3]) / 255.0;
            // Over white, as the page is shown.
            [0, 1, 2].map(|c| f32::from(bitmap.rgba[i + c]) * a + 255.0 * (1.0 - a))
        };
        let distance = |p: [f32; 3], q: [f32; 3]| (0..3).map(|c| (p[c] - q[c]).abs()).sum::<f32>();
        let pad = (0.3 * size).max(2.0);
        // Kept on the picture: a box from a hostile file can be 10^30 points
        // wide, and walking its edge pixel by pixel filled gigabytes.
        let on_x = |v: f32| (v * px).clamp(0.0, (bw - 1) as f32) as i64;
        let on_y = |v: f32| (v * px).clamp(0.0, (bh - 1) as f32) as i64;
        let (left, top) = (on_x(x - pad), on_y(y_top - pad));
        let (right, bottom) = (on_x(x + w + pad), on_y(y_top + h + pad));
        if right - left < 4 || bottom - top < 4 {
            return None;
        }
        // The ring just outside the box: the colour the words sit on.
        let mut ring = Vec::new();
        for cx in (left..=right).step_by(2) {
            ring.push(pixel(cx, top));
            ring.push(pixel(cx, bottom));
        }
        for cy in (top..=bottom).step_by(2) {
            ring.push(pixel(left, cy));
            ring.push(pixel(right, cy));
        }
        let mut buckets: std::collections::HashMap<[u8; 3], (usize, [f32; 3])> = Default::default();
        for p in &ring {
            let key = p.map(|v| (v as u8) >> 4);
            let entry = buckets.entry(key).or_insert((0, [0.0; 3]));
            entry.0 += 1;
            for (sum, v) in entry.1.iter_mut().zip(p) {
                *sum += v;
            }
        }
        let (count, sum) = buckets.values().max_by_key(|(n, _)| *n)?;
        let around = sum.map(|v| v / *count as f32);
        let even = ring
            .iter()
            .filter(|p| distance(**p, around) <= 48.0)
            .count();
        let one_colour = even * 4 >= ring.len() * 3;
        // Ink inside: the words in the picture. Most of what the page shows
        // there must be in the picture too, so an underline or a rule under
        // ordinary text is not taken for words.
        let shown = self.render_page(index, scale).ok()?;
        if shown.width != bitmap.width || shown.rgba.len() < bitmap.rgba.len() {
            return None;
        }
        let shown_pixel = |cx: i64, cy: i64| -> [f32; 3] {
            let i = ((cy.clamp(0, bh - 1) * bw + cx.clamp(0, bw - 1)) * 4) as usize;
            let a = f32::from(shown.rgba[i + 3]) / 255.0;
            [0, 1, 2].map(|c| f32::from(shown.rgba[i + c]) * a + 255.0 * (1.0 - a))
        };
        let (mut ink, mut ink_shown, mut seen) = (0usize, 0usize, 0usize);
        for cy in on_y(y_top)..=on_y(y_top + h) {
            for cx in on_x(x)..=on_x(x + w) {
                seen += 1;
                if distance(pixel(cx, cy), around) > 96.0 {
                    ink += 1;
                }
                if distance(shown_pixel(cx, cy), around) > 96.0 {
                    ink_shown += 1;
                }
            }
        }
        if ink < 12 || ink * 50 < seen || ink * 2 < ink_shown {
            return None;
        }
        if !one_colour {
            return Some(PictureWords::Uncoverable);
        }
        let rgb = around.map(|v| v / 255.0);
        Some(PictureWords::Cover(
            rgb,
            (x - pad, y_top - pad, w + 2.0 * pad, h + 2.0 * pad),
        ))
    }
}
