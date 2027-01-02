//! Editing a page's text: its paragraphs as a person can hold them, and what
//! can be done with one — set again in other words, moved, made larger or
//! smaller, taken off — and words added where the reader pointed.
//!
//! Every place here is on the page as it is shown: points from its top-left
//! corner, y down, after its crop box and its turn. `warraq_pdf::blocks`
//! says how that is written into the file, and how words that were added,
//! changed or moved stay a block of their own.
use serde::Serialize;
use warraq_pdf::blocks::{Cover, Layout, NewText};
use warraq_pdf::ops::{fit_from, Fitted, Words};
use warraq_pdf::ownfont::PageFonts;
use warraq_pdf::said::{way_of, Face, Outline, Said};
use warraq_pdf::word_lines::WordLines;
use warraq_pdf::{Matrix, PdfDocument};
use warraq_text::{Direction, Paragraph, Signs, TextLine};

use crate::edit_view::{turned_box, Around, EditText, HeldText, Rect};
use crate::in_picture::PictureWords;
use crate::indents::Indents;
use crate::line_looks::PageLooks;
use crate::room::{self, Room};
use crate::word_lines::OwnLines;
use crate::word_looks::TextLooks;
use crate::{untouched, CoreError, Document, LetterInk};

/// The least and the most a block may be scaled by at once.
const SCALE: std::ops::RangeInclusive<f32> = 0.2..=5.0;
/// Letters smaller than this cannot be read, and larger ones have no page.
const SIZE: std::ops::RangeInclusive<f32> = 0.5..=4000.0;
/// Of a text of figures, how many lines are measured, and figures in each.
const MAX_FIGURES_MEASURED: usize = 64;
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
    /// sans — of the font most of the paragraph's letters are in; `None` when
    /// the file names none (a Type 3 font).
    pub face: Option<warraq_pdf::OriginalFace>,
    /// Whether the paragraph's own fonts can draw the text it has now, so an
    /// edit that keeps to its letters needs no other font
    /// (`warraq_pdf::word_looks`). Never true for right-to-left text.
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

/// A number of a paragraph that turns round when something else stands before
/// it: where it is in the text, counted in UTF-16, and how to type it for it to
/// be seen as it is (`warraq_text::SeenNumber`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextNumber {
    pub from: usize,
    pub to: usize,
    /// After an Arabic letter, after another one, and with none before it.
    pub arabic: String,
    pub latin: String,
    pub first: String,
}

/// The size a substitute face is drawn at so the paragraph's own words take
/// the width they `had` before, line by line: `said` is its lines as they
/// would be in that face, set in `size`. Drawn at the original's size, a substitute can be much
/// larger than the face it stands in for (Cairo's Arabic beside Arial's): a
/// one-letter typo fix came back bigger and heavier, with its lines touching
/// (First Five, 2026-10-31). Never larger than the original size, and never
/// below three quarters of it.
///
/// As it was, where the face has not half of the letters of those words: an
/// English sentence in the place of an Arabic one came at three quarters, by
/// the width of the empty boxes an English face has for Arabic (2027-01-02).
pub(crate) fn size_matching_width(had: &[f32], said: &Said<'_>, size: f32) -> f32 {
    let (letters, known) = said.letters();
    if known * 2 < letters {
        return size;
    }
    let (mut was, mut now) = (0.0f32, 0.0f32);
    for (had, width) in had.iter().zip(said.widths()) {
        if width > 0.0 {
            was += had;
            now += width * size;
        }
    }
    if !(was > 0.0 && now > 0.0) {
        return size;
    }
    size * (was / now).clamp(0.75, 1.0)
}

/// Which way words run that take the place of this text: as its box does, or
/// their own way (`way_of`). Where its own words were all of the script that runs
/// the other way, and were seen to run its way all the same, as "GB 16" is in the
/// cell of an Arabic table, they do so too.
pub(crate) fn way_there(text: &Paragraph, lines: &[TextLine]) -> impl Fn(&str) -> Direction {
    let (set, so) = (text.direction, runs_as_set(text, lines));
    move |words| if so { set } else { way_of(words, set) }
}

/// Whether the words of a text run as its box does whatever script they are in.
fn runs_as_set(text: &Paragraph, lines: &[TextLine]) -> bool {
    let set = text.direction;
    let seen = |line: &TextLine| line.way_seen() == Some(set);
    way_of(&text.text, set) != set && lines.iter().any(seen)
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
    loose: bool,
    around: Around,
) -> room::Asked {
    let (left, right) = how.edges();
    room::Asked {
        upright: how.upright,
        edges: (left, right),
        bbox: how.bbox,
        size: how.first().0,
        rtl: para.direction == Direction::Rtl,
        loose,
        lines: [lines.boxes.as_slice(), &how.on].concat(),
        by: (0.0, 0.0),
        across: right - left,
        text: around.text,
        under: around.under,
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

    /// What each paragraph of a page is set in and what can be done with it,
    /// in the order of [`Document::paragraphs`].
    pub fn paragraph_fonts(&self, index: usize) -> Result<Vec<ParagraphFont>, CoreError> {
        let text = self.edit_text(index)?;
        let mut fonts = PageFonts::read(&self.pdf, index)?;
        Ok((text.paragraphs.iter().zip(&text.held).enumerate())
            .map(|(at, (para, how))| {
                let looks = TextLooks::read(&mut fonts, &how.held, &text.seen(at));
                let in_own = |looks: &TextLooks| looks.in_own(&para.text).is_some();
                ParagraphFont {
                    face: looks.as_ref().and_then(|l| l.looks.face().cloned()),
                    own_font: para.direction == Direction::Ltr
                        && looks.as_ref().is_some_and(in_own),
                    movable: !self.out_of_sight(index, &fonts, para, how),
                    added: how.block.is_some(),
                    run: how.wraps().map(|(left, right)| right - left),
                }
            })
            .collect())
    }

    /// A page's texts, for an edit of the one it names.
    fn texts_with(&self, index: usize, para_index: usize) -> Result<EditText, CoreError> {
        // `page_size` is the page check: an index out of range fails here.
        self.page_size(index)?;
        let text = self.edit_text(index)?;
        if para_index >= text.paragraphs.len() {
            return Err(warraq_pdf::Error::Edit(format!(
                "no paragraph {para_index} on page {index}"
            ))
            .into());
        }
        Ok(text)
    }

    /// The paragraph an edit names, how it is held, and the box round all
    /// of the page's level text.
    fn paragraph(
        &self,
        index: usize,
        para_index: usize,
    ) -> Result<(Paragraph, HeldText, Around), CoreError> {
        Ok(self.texts_with(index, para_index)?.take(para_index))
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

    /// The numbers of a text that turn round when something else stands before
    /// them, each with how to type it for it to be seen as it is.
    pub fn text_numbers(
        &self,
        index: usize,
        para_index: usize,
    ) -> Result<Vec<TextNumber>, CoreError> {
        let (para, how, _) = self.paragraph(index, para_index)?;
        // Counted as JavaScript and Swift's NSString count: in UTF-16.
        let mut at = 0;
        let mut places: Vec<usize> = vec![];
        for c in para.text.chars() {
            places.push(at);
            at += c.len_utf16();
        }
        places.push(at);
        Ok((how.numbers(&para).into_iter())
            .map(|(from, number)| TextNumber {
                from: places[from],
                to: places[from + number.at.len()],
                arabic: number.after_arabic,
                latin: number.after_latin,
                first: number.first,
            })
            .collect())
    }

    /// `new_text` in the place of a paragraph, with each number that it took
    /// over from it typed so that it is seen as it was there.
    pub fn with_its_numbers(
        &self,
        index: usize,
        para_index: usize,
        new_text: &str,
    ) -> Result<String, CoreError> {
        let (para, how, _) = self.paragraph(index, para_index)?;
        let way = way_there(&para, &how.lines)(new_text);
        let numbers = how.numbers(&para);
        Ok(untouched::with_its_numbers(
            &para.text, &numbers, new_text, way,
        ))
    }

    /// Replace a paragraph with `new_text`, where it is or moved `by`, and
    /// say where it is among the page's paragraphs now.
    ///
    /// Its words keep the look they had, each its own: bold, red, larger, off
    /// the line; and new ones have that of those they stand for
    /// (`warraq_pdf::word_looks`).
    ///
    /// With no `font` (an empty slice) the paragraph is redrawn in its OWN
    /// fonts, by those fonts' own character codes: the same resources,
    /// nothing embedded (`warraq_pdf::ownfont`). That is possible only for
    /// left-to-right text whose every word one of the paragraph's fonts has
    /// the characters of; otherwise the answer is `E_OWN_FONT`, nothing is
    /// changed, and the host asks again with a font.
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
        let text = self.texts_with(index, para_index)?;
        let seen = text.seen(para_index);
        let (para, how, around) = text.take(para_index);
        let held = how.held.clone();
        self.stays_on_page(index, para.bbox, by)?;
        let (line_size, baseline) = how.first();
        let mut fonts = PageFonts::read(&self.pdf, index)?;
        let hidden = self.out_of_sight(index, &fonts, &para, &how);
        if hidden && by != (0.0, 0.0) {
            return Err(CoreError::Picture);
        }
        let own = self.own_lines(index, &how)?;
        let links = self.own_links(index, &how)?;
        let (way, signs) = (way_there(&para, &how.lines), TextLine::signs(&how.lines));
        let cover = self.cover_for(index, &fonts, &para, &how);
        // Of words that only a picture shows, the picture says the colour.
        let (loose, color) = (
            hidden || fonts.in_shapes(&held),
            (fonts.colourless(&held))
                .then(|| self.colour_in_picture(index, para.bbox, line_size))
                .flatten(),
        );
        let looks = TextLooks::read(&mut fonts, &held, &seen);
        let indents = Indents::read(&how, &para, line_size);
        let (said, size) = if font.is_empty() {
            looks
                .filter(|_| para.direction == Direction::Ltr)
                .and_then(|looks| Some((looks.in_own(new_text)?, looks.looks.size)))
                .ok_or(CoreError::OwnFont)?
        } else if let Some(looks) = looks {
            let said = |(_, line): &(usize, &TextLine)| {
                line.turned.is_none() && !line.text.trim().is_empty() && line.width > 0.0
            };
            let lines = || how.lines.iter().enumerate().filter(said);
            let texts: Vec<&str> = lines().map(|(_, line)| line.text.as_str()).collect();
            let texts = texts.join("\n");
            let had: Vec<f32> = (lines())
                .map(|(row, line)| indents.tight(row, line.width))
                .collect();
            let was = looks.in_given(&texts, font)?.running(way(&texts), signs);
            let size = match self.size_matching_figures(index, &how, &was, looks.looks.size) {
                Some(size) => size,
                None => size_matching_width(&had, &was, looks.looks.size),
            };
            // To a thousandth: read back from the page it is a hair off, and
            // each correction would add its own.
            let size = (size * 1000.0).round() / 1000.0;
            (looks.in_given(new_text, font)?, size)
        } else {
            let said = Said::plain(new_text, Face::given(font)?, Outline::None);
            (said, line_size)
        };
        let said = said.running(way(new_text), signs);
        drop(fonts);
        let ruled = indents.of(said.text());
        let said = said.ruled(ruled, size);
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
            let asked = asked_about(&how, &para, &own, loose, around);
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
            let run = said.width() * size * 1.001 + 0.1;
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
        let lines = said.lines(across, size).max(1);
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
                raised: 0.0,
            }
        } else {
            if needs <= height + 0.5 {
                Fitted {
                    size,
                    leading,
                    shrunk: false,
                    overflowed: false,
                    raised: 0.0,
                }
            } else {
                let down = measured(self, across)?.height.max(height);
                let first = baseline - how.bbox.1;
                let down = (first, height, down);
                // A cell stays on the line of its row: a little higher it looked
                // wrong, and the page's table was no longer read as one.
                fit_from(&said, (size, leading), across, down, !around.beside)
            }
        };

        let said = said.resized(fitted.size);
        let new = NewText {
            said: &said,
            size: fitted.size,
            leading: fitted.leading,
            edges,
            first_baseline: baseline - fitted.raised,
            alignment: indents.alignment,
            direction: para.direction,
            keep_edges,
            color,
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
        self.put_links(index, &links, at)?;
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

    /// The size a substitute face is drawn at so the figures of a text stand as
    /// tall as they did; none when it says more than figures, or nothing tells
    /// how tall they were. By its width, as other text, a number came smaller
    /// than those over and under it, and each by another measure: figures are
    /// as wide as each other in most faces, and a 1 is narrow in Inter
    /// (2027-01-01).
    fn size_matching_figures(
        &self,
        index: usize,
        how: &HeldText,
        said: &Said<'_>,
        size: f32,
    ) -> Option<f32> {
        let chars = || how.lines.iter().flat_map(|line| line.text.chars());
        let level = how.lines.iter().all(|line| line.turned.is_none());
        if how.upright != Matrix::IDENTITY || !level || chars().any(char::is_alphabetic) {
            return None;
        }
        chars().find(|c| c.is_numeric())?;
        let inks: Vec<LetterInk> = self.line_inks(index).ok()?.into_iter().flatten().collect();
        let mut ratios: Vec<f32> = vec![];
        for line in how.lines.iter().take(MAX_FIGURES_MEASURED) {
            let level = |y: f32| (line.y..=line.y + line.height).contains(&y);
            let own: Vec<((f32, f32), f32)> = (inks.iter())
                .filter_map(|ink| Some((ink.place?, ink.ink[3] - ink.ink[1])))
                .filter(|((_, y), _)| level(*y))
                .collect();
            let letters = line.text.chars().zip(&line.spans);
            for (c, (x0, x1)) in letters
                .filter(|(c, _)| c.is_numeric())
                .take(MAX_FIGURES_MEASURED)
            {
                // The tallest there: on a form's line of underscores one of
                // those lies under each figure, and a number came smaller by
                // a quarter each time it was corrected (2027-01-01).
                let here = own.iter().filter(|((x, _), _)| (*x0..=*x1).contains(x));
                let here = here.map(|(_, tall)| *tall).reduce(f32::max);
                if let (Some(was), Some(is)) = (here, said.tall(c)) {
                    ratios.push(was / (is * size));
                }
            }
        }
        // That of most of them: a raised one is small.
        ratios.retain(|ratio| ratio.is_finite() && *ratio > 0.0);
        ratios.sort_by(f32::total_cmp);
        let ratio = ratios.get(ratios.len() / 2)?;
        Some(size * ratio.clamp(0.75, 1.0))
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
        let cover = self.cover_for(index, &fonts, para, how);
        drop(fonts);
        let lines = self.own_lines(index, how)?.drawn;
        let links = self.own_links(index, how)?;
        let words = way_there(para, &how.lines)(&para.text);
        let layout = Layout {
            // One line runs on into the room beside it; several keep the
            // width they were set to.
            edges: (how.lines.len() > 1).then(|| how.edges()),
            leading: Some(para.leading),
            alignment: Some(para.alignment),
            direction: Some(para.direction),
            words: Some(words).filter(|way| *way != para.direction),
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
        self.put_links(index, &links, at)?;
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
            self.drawn.take();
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
        let cover = match self.picture_words_of(index, &fonts, &para, &how) {
            PictureWords::Under(cover) => Some(cover),
            PictureWords::Uncoverable if self.out_of_sight(index, &fonts, &para, &how) => {
                return Err(CoreError::Picture);
            }
            _ => None,
        };
        drop(fonts);
        let lines = self.own_lines(index, &how)?.drawn;
        let links = self.own_links(index, &how)?;
        self.changed(index, |pdf| {
            pdf.delete_text(index, &how.held, &lines, cover.as_ref())
                .map(|_| None)
        })?;
        self.put_links(index, &links, None)
    }

    /// How wide a line of a paragraph may run from its start edge, and how
    /// far down the paragraph may go from its top, before it meets other
    /// text, a picture's edge, or the page's own margin.
    pub fn text_room(&self, index: usize, para_index: usize) -> Result<Room, CoreError> {
        let (para, how, around) = self.paragraph(index, para_index)?;
        let fonts = PageFonts::read(&self.pdf, index)?;
        let hidden = self.out_of_sight(index, &fonts, &para, &how);
        let lines = self.own_lines(index, &how)?;
        let loose = hidden || fonts.in_shapes(&how.held);
        let asked = asked_about(&how, &para, &lines, loose, around);
        room::measure(self, index, &asked)
    }

    /// Whether other words in the place of a paragraph run as its box does
    /// whatever script they are in, and not each text its own way: what a host
    /// has to know to show them while they are typed.
    pub fn text_runs_as_set(&self, index: usize, para_index: usize) -> Result<bool, CoreError> {
        let (para, how, _) = self.paragraph(index, para_index)?;
        Ok(runs_as_set(&para, &how.lines))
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
        let direction = warraq_text::base_direction(text);
        let said = Said::plain(text, Face::given(words.font)?, Outline::None)
            .running(direction, Signs::Right);
        let across = said.width() * size;
        let left = match direction {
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
        let shown = self.page_seen(index, true).ok()??;
        let without = self.page_seen(index, false).ok()??;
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
    fn cover_for(
        &self,
        index: usize,
        fonts: &PageFonts<'_>,
        para: &Paragraph,
        how: &HeldText,
    ) -> Option<Cover> {
        match self.picture_words_of(index, fonts, para, how) {
            PictureWords::Under(cover) => Some(cover),
            _ => None,
        }
    }

    /// Whether a paragraph's words are also drawn by a picture under them. A
    /// block's are never a picture's, and what is drawn in place of its own
    /// words goes with them.
    fn picture_words_of(
        &self,
        index: usize,
        fonts: &PageFonts<'_>,
        para: &Paragraph,
        how: &HeldText,
    ) -> PictureWords {
        if how.block.is_some() || fonts.in_shapes(&how.held) {
            return PictureWords::None;
        }
        self.picture_words(index, para.bbox, how.first().0)
            .unwrap_or(PictureWords::None)
    }
}
