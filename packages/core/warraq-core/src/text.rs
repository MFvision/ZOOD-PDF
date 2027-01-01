//! Editing a page's text: its paragraphs as a person can hold them, and what
//! can be done with one — set again in other words, moved, made larger or
//! smaller, taken off — and words added where the reader pointed.
//!
//! Every place here is on the page as it is shown: points from its top-left
//! corner, y down, after its crop box and its turn. `warraq_pdf::blocks`
//! says how that is written into the file, and how words that were added,
//! changed or moved stay a block of their own.
use serde::Serialize;
use warraq_pdf::blocks::{Cover, Face, Layout, NewText};
use warraq_pdf::ops::{Fitted, Words};
use warraq_pdf::ownfont::PageFonts;
use warraq_pdf::word_lines::WordLines;
use warraq_pdf::{Matrix, PdfDocument};
use warraq_text::{Direction, Paragraph, TextLine};

use crate::edit_view::{turned_box, HeldText, Rect};
use crate::line_looks::PageLooks;
use crate::room::{self, Room};
use crate::word_lines::OwnLines;
use crate::{CoreError, Document};

/// The least and the most a block may be scaled by at once.
const SCALE: std::ops::RangeInclusive<f32> = 0.2..=5.0;
/// Letters smaller than this cannot be read, and larger ones have no page.
const SIZE: std::ops::RangeInclusive<f32> = 0.5..=4000.0;
/// No page is wider, so a line that may run further never wraps.
const WIDEST: f32 = 5.0e4;
/// Pixels looked at across a paragraph, and down it, to see whether it is
/// seen.
const LOOKED_AT: usize = 256;
/// How much of a block must stay on the page when it is moved, in points.
const KEPT_ON_PAGE: f32 = 1.0;

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ParagraphReplacement {
    pub lines_drawn: usize,
    /// True when the text was drawn with a bundled font instead of the original.
    pub font_substituted: bool,
    /// True when the text had to be shrunk to fit the room there is.
    pub shrunk: bool,
    /// True when it still runs past it, or, kept to a width that was given,
    /// off the page; the person should be warned.
    pub overflowed: bool,
    /// The size actually used.
    pub font_size: f32,
}

/// What a paragraph of the edit view is set in, for the host that must
/// choose a font for the text that replaces it, and what can be done with it.
#[derive(Debug, Clone, PartialEq)]
pub struct ParagraphFont {
    /// The face as the file names it — family, weight, slant, serif or
    /// sans — of the font most of the paragraph's runs use; `None` when the
    /// file names none (a Type 3 font).
    pub face: Option<warraq_pdf::OriginalFace>,
    /// Whether the paragraph's own font can draw the text it has now, so an
    /// edit that keeps to its letters needs no other font
    /// (`warraq_pdf::ownfont`). Never true for right-to-left text.
    pub own_font: bool,
    /// Whether moving the words moves what is seen: false for the text a
    /// scan carries over its picture, unseen, or under it. The picture's
    /// words would stay behind.
    pub movable: bool,
    /// Whether it is a block of its own: words that were added, changed or
    /// moved.
    pub added: bool,
    /// How wide its lines run from their start edge before they wrap, in
    /// points, when other words are set in it and no width is given; `None`
    /// when they run on into the free room beside them (`text_room`).
    pub run: Option<f32>,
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

/// Refuses letters of a size that nobody could read or see whole.
fn usable(size: f32) -> Result<(), CoreError> {
    if SIZE.contains(&size) {
        return Ok(());
    }
    Err(warraq_pdf::Error::Edit(format!("letters of {size} points are not usable")).into())
}

/// How far a line of letters of `size` runs when it is given `width`: one
/// letter at least.
fn run_of(width: f32, size: f32) -> Result<f32, CoreError> {
    if width.is_finite() && width > 0.0 {
        return Ok(width.min(WIDEST).max(size));
    }
    Err(CoreError::Args("the width is not one".into()))
}

/// What is asked of the page to know a paragraph's room where it stands, as
/// wide as it is.
fn asked_about(
    how: &HeldText,
    para: &Paragraph,
    lines: &OwnLines,
    hidden: bool,
    around: Option<Rect>,
) -> room::Asked {
    let (left, right) = how.edges();
    room::Asked {
        upright: how.upright,
        edges: (left, right),
        bbox: how.bbox,
        size: how.first().0,
        rtl: para.direction == Direction::Rtl,
        loose: hidden,
        lines: lines.boxes.clone(),
        by: (0.0, 0.0),
        across: right - left,
        text: around,
    }
}

/// Whether a picture under a paragraph draws its words too.
#[derive(Debug, Clone, Copy, PartialEq)]
enum PictureWords {
    None,
    /// It does, on one colour: the box to paint in it.
    Under(Cover),
    /// It does, on something no one colour can cover.
    Uncoverable,
}

impl Document {
    /// Paragraphs of a page, in reading order, with their boxes in DEVICE space
    /// (y down from the top-left corner, points at scale 1) so the UI can hit-test
    /// them against what it drew: the page's own, and among them each block of
    /// words that were added, changed or moved.
    pub fn paragraphs(&self, index: usize) -> Result<Vec<Paragraph>, CoreError> {
        Ok(self.edit_text(index)?.paragraphs)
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
                let held = how.held.clone();
                ParagraphFont {
                    face: fonts.face_of(&held),
                    own_font: para.direction == Direction::Ltr
                        && fonts
                            .own_font(&held)
                            .is_some_and(|font| font.covers(&para.text)),
                    movable: !self.out_of_sight(index, &fonts, para, how),
                    added: how.block.is_some(),
                    run: how.wraps().map(|(left, right)| right - left),
                }
            })
            .collect())
    }

    /// The paragraph an edit names, how it is held, and the box round all
    /// of the page's level text.
    fn paragraph(
        &self,
        index: usize,
        para_index: usize,
    ) -> Result<(Paragraph, HeldText, Option<Rect>), CoreError> {
        // `page_size` is the page check: an index out of range fails here.
        self.page_size(index)?;
        let mut text = self.edit_text(index)?;
        if para_index >= text.paragraphs.len() {
            return Err(warraq_pdf::Error::Edit(format!(
                "no paragraph {para_index} on page {index}"
            ))
            .into());
        }
        let around = text.level_text();
        Ok((
            text.paragraphs.swap_remove(para_index),
            text.held.swap_remove(para_index),
            around,
        ))
    }

    /// Where the block `id` is among the page's paragraphs now.
    fn paragraph_of_block(&self, index: usize, id: u32) -> Result<usize, CoreError> {
        self.edit_text(index)?
            .held
            .iter()
            .position(|h| h.block.as_ref().is_some_and(|b| b.id == id))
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
    /// wrap; given, their size stays as it is, whatever they run down over.
    /// Left out, one line grows into the free room beside it and wraps
    /// only when that is used up — corrected by three letters, a name used to
    /// come back smaller — and several lines keep the width they had, unless
    /// the person ended each of them (`ParagraphFont::run`). The letters are
    /// made smaller only when there is no room left at all.
    pub fn replace_text(
        &mut self,
        index: usize,
        para_index: usize,
        new_text: &str,
        font: &[u8],
        by: (f32, f32),
        width: Option<f32>,
    ) -> Result<(usize, ParagraphReplacement), CoreError> {
        let (para, how, around) = self.paragraph(index, para_index)?;
        let held = how.held.clone();
        self.stays_on_page(index, para.bbox, by)?;
        let (line_size, baseline) = how.first();
        let mut fonts = PageFonts::read(&self.pdf, index)?;
        let hidden = self.out_of_sight(index, &fonts, &para, &how);
        if hidden && by != (0.0, 0.0) {
            return Err(CoreError::Picture);
        }
        let own = self.own_lines(index, &how)?;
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
            // To a thousandth: read back from the page it is a hair off, and
            // each correction would add its own.
            let size = (size * 1000.0).round() / 1000.0;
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
            let asked = asked_about(&how, &para, &own, hidden, around);
            let found = room::measure(
                doc,
                index,
                &room::Asked {
                    by,
                    across,
                    ..asked
                },
            )?;
            room = Some(found);
            Ok(found)
        };
        let (edges, keep_edges) = if let Some(width) = width {
            (run_from_start(run_of(width, size)?), true)
        } else if let Some(edges) = how.wraps() {
            (edges, true)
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
        let fitted = if width.is_some() {
            // Whoever gave the width saw the lines at it, in this size, where
            // they are going to be: they run down over whatever is there.
            let set = turned_box(how.upright, (edges.0, how.bbox.1, across, needs));
            Fitted {
                size,
                leading,
                shrunk: false,
                overflowed: !self.whole_on_page(index, set, by)?,
            }
        } else {
            let down = if needs <= height + 0.5 {
                height
            } else {
                // The letters' tails under the last baseline want room too.
                (measured(self, across)?.height - 0.25 * size).max(height)
            };
            warraq_pdf::ops::fit(&face, new_text, size, leading, across, down)
        };

        let cover = self.cover_for(index, &para, &how);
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
            by,
        };
        let mut lines_drawn = 0;
        let mut set = |pdf: &mut PdfDocument, under: WordLines<'_>| {
            let (id, lines) = pdf.set_text(index, Some(&held), &new, under, cover.as_ref())?;
            lines_drawn = lines;
            Ok((lines > 0).then_some(id))
        };
        // Where the lines under the words go is known once they stand there.
        let under = if own.is_empty() {
            vec![]
        } else {
            let mut under = own.under(&self.tried(index, |pdf| set(pdf, WordLines::default()))?);
            for line in &mut under {
                line.from -= by.0;
                line.to -= by.0;
                line.y -= by.1;
            }
            under
        };
        let under = WordLines {
            gone: &own.drawn,
            new: &under,
        };
        let at = self.changed(index, |pdf| set(pdf, under))?;
        Ok((
            at.unwrap_or(para_index),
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
        let (para, how, _) = self.paragraph(index, para_index)?;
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
        let (para, how, _) = self.paragraph(index, para_index)?;
        usable(how.first().0 * factor)?;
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
        let held = how.held.clone();
        let fonts = PageFonts::read(&self.pdf, index)?;
        if self.out_of_sight(index, &fonts, para, how) {
            return Err(CoreError::Picture);
        }
        drop(fonts);
        let cover = self.cover_for(index, para, how);
        let lines = self.own_lines(index, how)?.drawn;
        let layout = Layout {
            // One line runs on into the room beside it; several keep the
            // width they were set to.
            edges: (how.lines.len() > 1).then(|| how.edges()),
            leading: Some(para.leading),
            alignment: Some(para.alignment),
            direction: Some(para.direction),
            breaks: how.breaks.clone(),
        };
        let upright = how.upright;
        let at = self.changed(index, |pdf| {
            pdf.move_text(
                index,
                &held,
                &lines,
                &layout,
                upright,
                change,
                cover.as_ref(),
            )
            .map(Some)
        })?;
        Ok(at.unwrap_or_default())
    }

    /// Refuses a page whose content is not the one that is drawn. It is
    /// written again from what the PDF side read of it, and from a damaged
    /// file the renderer may have read more.
    fn read_as_drawn(&self, index: usize) -> Result<(), CoreError> {
        fn said(content: &[u8]) -> impl Iterator<Item = &u8> {
            content.iter().filter(|b| !b.is_ascii_whitespace())
        }
        let read = self.pdf.content_to_change(index)?;
        let drawn = self.render.content(index);
        if drawn.is_none_or(|drawn| said(drawn).eq(said(&read))) {
            return Ok(());
        }
        Err(
            warraq_pdf::Error::Edit("the page is drawn from more than was read of it".into())
                .into(),
        )
    }

    /// Makes a change of a page whole or not at all. `write` answers the
    /// number of the block it wrote, if it did; the answer is where that is
    /// among the page's paragraphs now. When it cannot be written, or not
    /// be found again, the page is as it was.
    fn changed(
        &mut self,
        index: usize,
        write: impl FnOnce(&mut PdfDocument) -> warraq_pdf::Result<Option<u32>>,
    ) -> Result<Option<usize>, CoreError> {
        self.read_as_drawn(index)?;
        let before = self.pdf_mut().page_before(index)?;
        let written = write(self.pdf_mut()).map_err(CoreError::from);
        let made = written.and_then(|block| {
            self.refresh_after_edit()?;
            block
                .map(|id| self.paragraph_of_block(index, id))
                .transpose()
        });
        if made.is_ok() {
            self.pdf.settle();
        } else {
            self.pdf_mut().put_back(before);
            self.refresh_after_edit()?;
        }
        made
    }

    /// The lines of text `write` puts on a page, as they stand there: it is
    /// done, read, and undone.
    fn tried(
        &mut self,
        index: usize,
        write: impl FnOnce(&mut PdfDocument) -> warraq_pdf::Result<Option<u32>>,
    ) -> Result<Vec<TextLine>, CoreError> {
        self.read_as_drawn(index)?;
        let before = self.pdf_mut().page_before(index)?;
        let written = write(self.pdf_mut()).map_err(CoreError::from);
        let mut shown = None;
        let read = written.and_then(|block| {
            let Some(id) = block else {
                return Ok(vec![]);
            };
            shown = Some(self.show_anew()?);
            let at = self.paragraph_of_block(index, id)?;
            Ok(self.edit_text(index)?.held.swap_remove(at).lines)
        });
        self.pdf_mut().put_back(before);
        if let Some(shown) = shown {
            self.render = shown;
        }
        read
    }

    /// The lines under a paragraph's words and through them that are its
    /// own. None are looked for beside words that do not run level.
    fn own_lines(&self, index: usize, how: &HeldText) -> Result<OwnLines, CoreError> {
        if how.upright != Matrix::IDENTITY {
            return Ok(OwnLines::default());
        }
        let ((x, y, w, h), pad) = (how.bbox, how.first().0);
        let mut drawn = self.pdf.lines_beside(index, &how.held)?;
        drawn.retain(|l| {
            let across = l.from >= x - pad && l.to <= x + w + pad;
            across && l.y >= y - pad && l.y <= y + h + pad
        });
        if drawn.is_empty() {
            return Ok(OwnLines::default());
        }
        // Asked only now: the page has to be drawn once more for it.
        let looks = PageLooks::new(self.looks(index)?, None);
        Ok(OwnLines::of(&how.lines, &looks, &drawn))
    }

    /// Takes a paragraph off the page. Words that are part of a picture are
    /// covered in the picture's own colour; where nothing can cover them the
    /// answer is `E_PICTURE`, and nothing is changed.
    pub fn delete_text(&mut self, index: usize, para_index: usize) -> Result<(), CoreError> {
        let (para, how, _) = self.paragraph(index, para_index)?;
        let fonts = PageFonts::read(&self.pdf, index)?;
        let cover = match self.picture_words_of(index, &para, &how) {
            PictureWords::Under(cover) => Some(cover),
            PictureWords::Uncoverable if self.out_of_sight(index, &fonts, &para, &how) => {
                return Err(CoreError::Picture);
            }
            _ => None,
        };
        drop(fonts);
        let lines = self.own_lines(index, &how)?.drawn;
        self.changed(index, |pdf| {
            pdf.delete_text(index, &how.held, &lines, cover.as_ref())
                .map(|_| None)
        })?;
        Ok(())
    }

    /// How wide a line of a paragraph may run from its start edge, and how
    /// far down the paragraph may go from its top, before it meets other
    /// text, a picture's edge, or the page's own margin.
    pub fn text_room(&self, index: usize, para_index: usize) -> Result<Room, CoreError> {
        let (para, how, around) = self.paragraph(index, para_index)?;
        let fonts = PageFonts::read(&self.pdf, index)?;
        let hidden = self.out_of_sight(index, &fonts, &para, &how);
        let lines = self.own_lines(index, &how)?;
        let asked = asked_about(&how, &para, &lines, hidden, around);
        room::measure(self, index, &asked)
    }

    /// Whether all of a box is on the page, once it is moved `by`.
    fn whole_on_page(
        &self,
        index: usize,
        (x, y, w, h): Rect,
        (dx, dy): (f32, f32),
    ) -> Result<bool, CoreError> {
        let (width, height) = self.page_size(index)?;
        let (x, y) = (x + dx, y + dy);
        Ok(x >= -0.5 && y >= -0.5 && x + w <= width + 0.5 && y + h <= height + 0.5)
    }

    /// Refuses a move that would take a paragraph off the page. One that is
    /// off it already may be changed where it is.
    fn stays_on_page(
        &self,
        index: usize,
        (x, y, w, h): Rect,
        (dx, dy): (f32, f32),
    ) -> Result<(), CoreError> {
        if (dx, dy) == (0.0, 0.0) {
            return Ok(());
        }
        self.meets_page(index, (x + dx, y + dy, w, h))
    }

    /// Refuses a place where nothing of the text would be on the page.
    fn meets_page(&self, index: usize, (x, y, w, h): Rect) -> Result<(), CoreError> {
        let (width, height) = self.page_size(index)?;
        if x + w >= KEPT_ON_PAGE
            && y + h >= KEPT_ON_PAGE
            && x <= width - KEPT_ON_PAGE
            && y <= height - KEPT_ON_PAGE
        {
            return Ok(());
        }
        Err(warraq_pdf::Error::Edit("that is off the page".into()).into())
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
        let words = Words {
            text,
            font,
            size,
            at: (x, y + size),
            width: None,
            color,
        };
        self.add_block(index, &words)?;
        Ok(())
    }

    /// Draws new words on a page as a block of their own, never smaller than
    /// they are asked for, whatever is printed under them. Returns where the
    /// block is among the page's paragraphs.
    pub fn add_block(&mut self, index: usize, words: &Words<'_>) -> Result<usize, CoreError> {
        let Words { text, size, .. } = *words;
        if text.trim().is_empty() {
            return Err(warraq_pdf::Error::Edit("there is no text to add".into()).into());
        }
        usable(size)?;
        let words = Words {
            width: words.width.map(|width| run_of(width, size)).transpose()?,
            ..*words
        };
        let (x, baseline) = words.at;
        let across = Face::given(words.font, false)?.width(text) * size;
        let left = match warraq_text::base_direction(text) {
            Direction::Rtl => x - across,
            Direction::Ltr => x,
        };
        self.meets_page(index, (left, baseline - size, across, size))?;
        let at = self.changed(index, |pdf| {
            warraq_pdf::ops::add_words(pdf, index, &words).map(Some)
        })?;
        Ok(at.unwrap_or_default())
    }

    /// Whether a paragraph's words are not what is seen where they are: the
    /// invisible text a scan carries over its picture, or, as other scanners
    /// do it, text its picture is drawn on top of. Of the second the drawn
    /// page is asked: a picture may be cut by a clip, or let the words
    /// through.
    fn out_of_sight(
        &self,
        index: usize,
        fonts: &PageFonts<'_>,
        para: &Paragraph,
        how: &HeldText,
    ) -> bool {
        fonts.hidden(&how.held)
            || (fonts.under_a_picture(&how.held) && self.unseen(index, para.bbox).unwrap_or(false))
    }

    /// Whether a box of the page looks the same without the page's text.
    fn unseen(&self, index: usize, (x, y, w, h): Rect) -> Option<bool> {
        let shown = self.page_seen(index, true).ok()?;
        let without = self.page_seen(index, false).ok()?;
        let (width, height) = (shown.width as usize, shown.height as usize);
        let same_size = (without.width, without.height) == (shown.width, shown.height);
        if !same_size || width == 0 || height == 0 {
            return None;
        }
        let px = width as f32 / self.page_size(index).ok()?.0;
        let across = |v: f32| (v * px).clamp(0.0, width as f32) as usize;
        let down = |v: f32| (v * px).clamp(0.0, height as f32) as usize;
        let (columns, rows) = (across(x)..across(x + w), down(y)..down(y + h));
        // Every pixel of a line of text, and as many of a larger box.
        let step = |n: usize| (n / LOOKED_AT).max(1);
        let (over, under) = (step(columns.len()), step(rows.len()));
        let changed = |cx: usize, cy: usize| {
            let at = (cy * width + cx) * 4;
            let (a, b) = (shown.rgba.get(at..at + 4), without.rgba.get(at..at + 4));
            a.zip(b).is_some_and(|(a, b)| {
                (0..4).map(|k| i32::from(a[k].abs_diff(b[k]))).sum::<i32>() > 48
            })
        };
        let mut pixels = rows
            .step_by(under)
            .flat_map(|cy| columns.clone().step_by(over).map(move |cx| (cx, cy)));
        Some(!pixels.any(|(cx, cy)| changed(cx, cy)))
    }

    /// What to paint where a paragraph of the page's own was, once its words
    /// are gone from there: a picture under them may have them too.
    fn cover_for(&self, index: usize, para: &Paragraph, how: &HeldText) -> Option<Cover> {
        match self.picture_words_of(index, para, how) {
            PictureWords::Under(cover) => Some(cover),
            _ => None,
        }
    }

    /// Whether a paragraph's words are also drawn by a picture under them, as
    /// on pages that are one image with their words again as text on top; and
    /// if so, the colour around them and the box to cover. Only where the
    /// surround is one colour: over a photo nothing is covered, rather than
    /// paint a box on it. A block's words are never a picture's.
    fn picture_words_of(&self, index: usize, para: &Paragraph, how: &HeldText) -> PictureWords {
        if how.block.is_some() {
            return PictureWords::None;
        }
        self.picture_words(index, para.bbox, how.first().0)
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
        let bitmap = self.page_seen(index, false).ok()?;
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
        let shown = self.page_seen(index, true).ok()?;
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
        Some(PictureWords::Under(Cover {
            area: (x - pad, y_top - pad, w + 2.0 * pad, h + 2.0 * pad),
            rgb,
        }))
    }
}
