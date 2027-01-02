//! Text operations on existing pages: append a shaped line, replace a word.
use crate::blocks::{Area, Held, NewText};
use crate::fonts::{embed_subset_font, FontSubset};
use crate::said::{way_of, Face, Outline, Said};
use crate::text_walk::Matrix;
use crate::word_lines::WordLines;
use crate::{Error, PdfDocument, Result};
use lopdf::content::{Content, Operation};
use lopdf::{Object, ObjectId, StringFormat};
use warraq_text::{Alignment, Direction, ShapedGlyph, Shaper, Signs};

/// Mark the page and everything it references by id (content streams, resources,
/// font dictionaries) as changed, so an incremental save carries them.
pub(crate) fn mark_page_objects(pdf: &mut PdfDocument, page_id: ObjectId) {
    pdf.mark_touched(page_id);
    let mut ids: Vec<ObjectId> = vec![];
    if let Ok(page) = pdf.doc.get_dictionary(page_id) {
        for key in [b"Contents".as_ref(), b"Resources".as_ref()] {
            match page.get(key) {
                Ok(Object::Reference(id)) => ids.push(*id),
                Ok(Object::Array(a)) => ids.extend(a.iter().filter_map(|o| o.as_reference().ok())),
                _ => {}
            }
        }
        if let Ok(res) = page
            .get(b"Resources")
            .and_then(|o| o.as_reference())
            .and_then(|id| pdf.doc.get_dictionary(id))
        {
            if let Ok(Object::Reference(id)) = res.get(b"Font") {
                ids.push(*id);
            }
        }
    }
    for id in ids {
        pdf.mark_touched(id);
    }
}

/// The name a subset embedded for an edit goes by: the font's own family
/// and style, as a PostScript name (`Montserrat-SemiBold`, `Amiri`), so the
/// file says truthfully what its text is set in — and the next edit of the
/// paragraph can look for that family again. `fallback` for a font that
/// names no family in ASCII.
pub(crate) fn subset_name(font: &[u8], fallback: &str) -> String {
    let Some(face) = warraq_text::fontfile::faces(&mut std::io::Cursor::new(font))
        .into_iter()
        .next()
    else {
        return fallback.to_string();
    };
    // The family without any style word the file put in it (the open
    // library's static files all call themselves "… Thin"): the style is
    // taken from the font's own weight and slant below.
    let family: String = face
        .families
        .first()
        .map(|name| {
            let plain = crate::face::parse_base_font(name).family;
            let name = if plain.is_empty() {
                name.as_str()
            } else {
                &plain
            };
            name.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(48)
                .collect()
        })
        .unwrap_or_default();
    if family.is_empty() {
        return fallback.to_string();
    }
    let weight = match face.weight {
        100 => "Thin",
        200 => "ExtraLight",
        300 => "Light",
        500 => "Medium",
        600 => "SemiBold",
        700 => "Bold",
        800 => "ExtraBold",
        900 => "Black",
        _ => "",
    };
    let style = format!("{weight}{}", if face.italic { "Italic" } else { "" });
    if style.is_empty() {
        family
    } else {
        format!("{family}-{style}")
    }
}

/// Operators that restore the graphics state a page's content stream leaves
/// dangling, so appended drawing happens in plain PDF user space.
///
/// These must be emitted *before* the caller's own `q`, because they pop the
/// page's stack, not ours. Closing the dangling saves is what also drops any
/// clip path still in effect — undoing the transform alone is not enough, and
/// text appended to a clipped page was invisible until this was fixed.
pub(crate) fn reset_state_ops(pdf: &PdfDocument, page_id: ObjectId) -> Vec<Operation> {
    let Some(content) = pdf
        .page_content(page_id)
        .ok()
        .and_then(|c| Content::decode(&c).ok())
    else {
        return vec![];
    };
    let depth = crate::text_walk::unbalanced_q(&content.operations);
    if depth > 0 {
        return std::iter::repeat_with(|| Operation::new("Q", vec![]))
            .take(depth)
            .collect();
    }
    // Balanced, but a `cm` outside any `q` still applies.
    let ctm = crate::text_walk::final_ctm(&content.operations);
    if ctm == crate::text_walk::Matrix::IDENTITY {
        return vec![];
    }
    match ctm.invert() {
        Some(i) => vec![Operation::new(
            "cm",
            i.0.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
        )],
        None => vec![],
    }
}

/// TJ array items for shaped glyphs (visual order), correcting each advance to the shaped one.
pub(crate) fn tj_items(
    subset: &FontSubset,
    shaper: &Shaper,
    glyphs: &[ShapedGlyph],
) -> Vec<Object> {
    let mut items = vec![];
    for g in glyphs {
        items.push(Object::String(
            subset.cid(g.gid).to_be_bytes().to_vec(),
            StringFormat::Hexadecimal,
        ));
        let adj = shaper.advance(g.gid) - g.x_advance;
        if adj.abs() > 0.01 {
            items.push(Object::Real(adj));
        }
    }
    items
}

/// Append one right-aligned (for RTL) or left-aligned line of text to a page using `font`.
pub fn append_line(
    pdf: &mut PdfDocument,
    page_index: usize,
    text: &str,
    font: &[u8],
    size: f32,
    x_edge: f32,
    y: f32,
) -> Result<()> {
    append_line_in_color(pdf, page_index, text, font, size, x_edge, y, None)
}

/// `append_line` in a colour: `color` is RGB from 0 to 1, or `None` for
/// black. The line is a block of its own (`blocks`): it can be moved, set
/// again and taken off, and is read apart from the page's own lines.
#[allow(clippy::too_many_arguments)]
pub fn append_line_in_color(
    pdf: &mut PdfDocument,
    page_index: usize,
    text: &str,
    font: &[u8],
    size: f32,
    x_edge: f32,
    y: f32,
    color: Option<[f32; 3]>,
) -> Result<()> {
    let at = pdf.display_frame(page_index)?.shown(x_edge, y);
    let words = Words {
        text,
        font,
        size,
        at,
        width: None,
        color,
    };
    add_words(pdf, page_index, &words)?;
    Ok(())
}

/// Words to put on a page, as it is shown.
#[derive(Debug, Clone, Copy)]
pub struct Words<'a> {
    pub text: &'a str,
    /// The font file they are drawn in.
    pub font: &'a [u8],
    pub size: f32,
    /// Where they start — the left edge of their lines, or the right one of
    /// right-to-left text — and their first baseline, down from the top.
    pub at: (f32, f32),
    /// How far a line runs from there before it wraps. Without it only the
    /// text itself ends one.
    pub width: Option<f32>,
    /// Red, green and blue from 0 to 1; black without it.
    pub color: Option<[f32; 3]>,
}

/// Puts new words on a page, as a block of their own and as large as they
/// are asked for. Returns the block's number.
pub fn add_words(pdf: &mut PdfDocument, page_index: usize, words: &Words<'_>) -> Result<u32> {
    let Words { text, size, .. } = *words;
    let (x, first_baseline) = words.at;
    let direction = warraq_text::base_direction(text);
    let said =
        Said::plain(text, Face::given(words.font)?, Outline::None).running(direction, Signs::Right);
    // A little more than its width, so that a rounding never wraps it.
    let own = || said.width() * size * 1.001 + 0.1;
    let width = words.width.unwrap_or_else(own);
    let edges = match direction {
        Direction::Rtl => (x - width, x),
        Direction::Ltr => (x, x + width),
    };
    let (id, _) = pdf.set_text(
        page_index,
        None,
        &NewText {
            said: &said,
            size,
            leading: size * 1.2,
            edges,
            first_baseline,
            alignment: Alignment::Start,
            direction,
            keep_edges: words.width.is_some(),
            color: words.color,
            upright: Matrix::IDENTITY,
            by: (0.0, 0.0),
        },
        WordLines::default(),
        None,
    )?;
    Ok(id)
}

/// Text (via ToUnicode) of the first font resource of a page: (resource name, code → text).
fn first_font_map(
    pdf: &PdfDocument,
    page_id: ObjectId,
) -> Result<(Vec<u8>, std::collections::BTreeMap<u32, String>)> {
    let res = pdf
        .page_resources(page_id)
        .ok_or_else(|| Error::Parse("the page has no resources".into()))?;
    let fonts = match res.get(b"Font").map_err(|e| Error::Parse(e.to_string()))? {
        Object::Reference(id) => pdf
            .doc
            .get_dictionary(*id)
            .map_err(|e| Error::Parse(e.to_string()))?
            .clone(),
        o => o
            .as_dict()
            .map_err(|e| Error::Parse(e.to_string()))?
            .clone(),
    };
    let (name, fref) = fonts
        .iter()
        .next()
        .map(|(k, v)| (k.clone(), v.as_reference()))
        .ok_or_else(|| Error::Edit("page has no fonts".into()))?;
    let fdict = pdf
        .doc
        .get_dictionary(fref.map_err(|e| Error::Parse(e.to_string()))?)
        .map_err(|e| Error::Parse(e.to_string()))?;
    let tu = fdict
        .get(b"ToUnicode")
        .ok()
        .and_then(|o| o.as_reference().ok())
        .and_then(|id| pdf.doc.get_object(id).ok())
        .and_then(|o| o.as_stream().ok())
        .and_then(|s| crate::document::decoded(s).ok())
        .map(|b| crate::tounicode::parse(&b))
        .unwrap_or_default();
    Ok((name, tu))
}

/// Replace the first occurrence of `old` on a page with `new`, shaped with `font`.
/// The word is located through the page's ToUnicode map across all text-showing
/// operators (it may span several TJ items, e.g. with cursive attachment).
pub fn replace_word(
    pdf: &mut PdfDocument,
    page_index: usize,
    old: &str,
    new: &str,
    font: &[u8],
) -> Result<()> {
    let page_id = pdf.page_id(page_index)?;
    let (font_name, tu) = first_font_map(pdf, page_id)?;
    let content =
        Content::decode(&pdf.page_content(page_id)?).map_err(|e| Error::Edit(e.to_string()))?;
    let ops = content.operations;
    let mut flat: Vec<(usize, usize, usize, u16)> = vec![];
    let items_of = |op: &Operation| -> Vec<Object> {
        if op.operator == "TJ" {
            op.operands
                .first()
                .and_then(|o| o.as_array().ok())
                .cloned()
                .unwrap_or_default()
        } else {
            op.operands.first().cloned().into_iter().collect()
        }
    };
    for (oi, op) in ops.iter().enumerate() {
        if op.operator == "TJ" || op.operator == "Tj" {
            for (ii, item) in items_of(op).iter().enumerate() {
                if let Object::String(bytes, _) = item {
                    for (k, c) in bytes.chunks(2).enumerate() {
                        flat.push((
                            oi,
                            ii,
                            k * 2,
                            u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)]),
                        ));
                    }
                }
            }
        }
    }
    let chars: Vec<char> = flat
        .iter()
        .map(|(_, _, _, c)| {
            tu.get(&(*c as u32))
                .and_then(|s| s.chars().next())
                .unwrap_or('\u{0}')
        })
        .collect();
    let old_chars: Vec<char> = old.chars().collect();
    let old_rev: Vec<char> = old.chars().rev().collect();
    let find = |pat: &[char]| chars.windows(pat.len()).position(|w| w == pat);
    let pos = find(&old_chars)
        .or_else(|| find(&old_rev))
        .ok_or_else(|| Error::Edit(format!("'{old}' not found on page {page_index}")))?;
    let (first, last) = (flat[pos], flat[pos + old_chars.len() - 1]);
    let shaper = Shaper::new(font).map_err(|e| Error::Font(e.to_string()))?;
    let glyphs = shaper.shape_run(new, warraq_text::base_direction(new));
    let subset = FontSubset::build(font, &shaper, &glyphs)?;
    let font_id = embed_subset_font(&mut pdf.doc, &shaper, &subset, "WarraqEdit");
    let new_name = pdf.add_font(page_id, font_id)?;
    let mut new_ops: Vec<Operation> = vec![];
    let mut cur_size = 12.0f32;
    for (oi, op) in ops.iter().enumerate() {
        if op.operator == "Tf" {
            if let Some(Object::Real(s)) = op.operands.get(1) {
                cur_size = *s;
            }
            if let Some(Object::Integer(s)) = op.operands.get(1) {
                cur_size = *s as f32;
            }
        }
        if oi < first.0 || oi > last.0 {
            new_ops.push(op.clone());
            continue;
        }
        if oi == first.0 {
            let items = items_of(op);
            let mut before: Vec<Object> = items[..first.1].to_vec();
            if let Some(Object::String(bytes, _)) = items.get(first.1) {
                if first.2 > 0 {
                    before.push(Object::String(
                        bytes[..first.2].to_vec(),
                        StringFormat::Hexadecimal,
                    ));
                }
            }
            if !before.is_empty() {
                new_ops.push(Operation::new("TJ", vec![Object::Array(before)]));
            }
            new_ops.push(Operation::new(
                "Tf",
                vec![Object::Name(new_name.clone()), Object::Real(cur_size)],
            ));
            new_ops.push(Operation::new(
                "TJ",
                vec![Object::Array(tj_items(&subset, &shaper, &glyphs))],
            ));
            new_ops.push(Operation::new(
                "Tf",
                vec![Object::Name(font_name.clone()), Object::Real(cur_size)],
            ));
        }
        if oi == last.0 {
            let items = items_of(op);
            let mut after: Vec<Object> = vec![];
            if let Some(Object::String(bytes, _)) = items.get(last.1) {
                if last.2 + 2 < bytes.len() {
                    after.push(Object::String(
                        bytes[last.2 + 2..].to_vec(),
                        StringFormat::Hexadecimal,
                    ));
                }
            }
            after.extend_from_slice(&items[last.1 + 1..]);
            if !after.is_empty() {
                new_ops.push(Operation::new("TJ", vec![Object::Array(after)]));
            }
        }
    }
    let encoded = Content {
        operations: new_ops,
    }
    .encode()
    .map_err(|e| Error::Edit(e.to_string()))?;
    pdf.replace_page_content(page_id, encoded)?;
    mark_page_objects(pdf, page_id);
    Ok(())
}

/// Outcome of a paragraph replacement.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Replacement {
    pub lines_drawn: usize,
    /// The size actually used, which may be smaller than requested.
    pub font_size: f32,
    /// True when the text had to be shrunk to fit the box.
    pub shrunk: bool,
    /// True when it still does not fit and runs past the box: the caller should warn.
    pub overflowed: bool,
}

/// What to draw in place of an existing paragraph.
pub struct ParagraphEdit<'a> {
    /// The paragraph box in PDF user space (x of the left edge, y of the BOTTOM edge, width, height).
    pub rect: (f32, f32, f32, f32),
    /// Baseline of the first line in PDF user space (y up).
    pub first_baseline: f32,
    pub text: &'a str,
    /// Font to shape and embed. Reusing the document's own font needs its full
    /// (unsubsetted) file, which a PDF rarely carries, so callers pass a bundled
    /// face from the fallback chain and tell the user when a substitution happened.
    pub font: &'a [u8],
    pub font_size: f32,
    /// Distance between baselines, positive (lines run down the page).
    pub leading: f32,
    pub direction: Direction,
    pub alignment: Alignment,
    /// Draw the text heavier than `font` is: the paragraph was bold and the
    /// face it falls back to has no bold, so each letter is also outlined in
    /// its own colour (`Tr 2`) rather than come back regular.
    pub synthetic_bold: bool,
}

/// Blank every text-showing operator whose pen origin lies inside `rect`
/// (PDF user space: x, y_bottom, width, height), leaving the operators in place
/// so that no other run's text matrix moves. Returns how many were blanked.
pub fn erase_area(
    pdf: &mut PdfDocument,
    page_index: usize,
    rect: (f32, f32, f32, f32),
) -> Result<usize> {
    let area = shown_area(pdf, page_index, rect)?;
    pdf.delete_text(page_index, &Held::Box(area), &[], None)
}

/// A box of the page's user space (x, y of the bottom edge, width, height)
/// on the page as shown.
fn shown_area(
    pdf: &PdfDocument,
    page_index: usize,
    (x, y, w, h): (f32, f32, f32, f32),
) -> Result<Area> {
    let [left, top, right, bottom] =
        pdf.display_frame(page_index)?
            .shown_rect([x, y, x + w, y + h]);
    Ok((left, top, right - left, bottom - top))
}

/// Erase a paragraph and draw `edit.text` in its place, reflowed to the box width
/// with correct shaping and bidi. Returns the number of lines drawn.
///
/// Replacement text is rarely the same length as what it replaces. Rather than
/// letting it run into whatever is below, it is shrunk to fit the box given —
/// and the answer says so when even the smallest size still does not fit. A
/// caller that can see the page measures the room there is first, and gives a
/// box that takes the text at its own size (`Document::replace_text`).
pub fn replace_paragraph(
    pdf: &mut PdfDocument,
    page_index: usize,
    edit: &ParagraphEdit<'_>,
) -> Result<Replacement> {
    let area = shown_area(pdf, page_index, edit.rect)?;
    let (_, first_baseline) = pdf
        .display_frame(page_index)?
        .shown(edit.rect.0, edit.first_baseline);
    let outline = if edit.synthetic_bold {
        Outline::Heavier
    } else {
        Outline::None
    };
    let said = Said::plain(edit.text, Face::given(edit.font)?, outline)
        .running(way_of(edit.text, edit.direction), Signs::Right);
    let down = (first_baseline - area.1, area.3, area.3);
    let fitted = fit(&said, edit.font_size, edit.leading, area.2, down);
    let (_, lines_drawn) = pdf.set_text(
        page_index,
        Some(&Held::Box(area)),
        &NewText {
            said: &said,
            size: fitted.size,
            leading: fitted.leading,
            edges: (area.0, area.0 + area.2),
            first_baseline: first_baseline - fitted.raised,
            alignment: edit.alignment,
            direction: edit.direction,
            keep_edges: true,
            color: None,
            upright: Matrix::IDENTITY,
            by: (0.0, 0.0),
        },
        WordLines::default(),
        None,
    )?;
    Ok(Replacement {
        lines_drawn,
        font_size: fitted.size,
        shrunk: fitted.shrunk,
        overflowed: fitted.overflowed,
    })
}

/// The size a text is set at so that it fits a box.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fitted {
    pub size: f32,
    pub leading: f32,
    pub shrunk: bool,
    pub overflowed: bool,
    /// How far its first line goes up, into the room its smaller letters leave.
    pub raised: f32,
}

/// Under the baseline the tails of the letters take this much of their size.
const TAILS: f32 = 0.25;
/// A text that had to give way keeps this much of its size clear under it.
const CLEAR: f32 = 0.15;
/// Lines stand no closer than this much of their letters' size to fit.
const CLOSEST: f32 = 1.15;

/// A text at `size`, or as much smaller as it takes to fit in a box this
/// wide and high: never below six tenths, where it is left to run past.
/// `first` is from the top of the box to its first baseline, and `had` how
/// much of its height the text took before: that far down it is always free.
///
/// Smaller letters leave their first line where it was: only when the text
/// needs it does the line go up, and no further than the letters did get
/// smaller. Counted as if it always had, a text that was said to fit stood on
/// the one under it. And lines with air between them come closer before the
/// letters get smaller still.
pub fn fit(said: &Said<'_>, size: f32, leading: f32, width: f32, down: (f32, f32, f32)) -> Fitted {
    fit_from(said, (size, leading), width, down, true)
}

/// The same; a text with others beside its first line keeps to that line
/// (`goes_up` is false) as long as it fits so, clear of what is under it. One
/// that does not goes up after all: a little higher than its row, and not on
/// the words of the next.
pub fn fit_from(
    said: &Said<'_>,
    (size, leading): (f32, f32),
    width: f32,
    (first, had, height): (f32, f32, f32),
    goes_up: bool,
) -> Fitted {
    // Never `clamp`: it ends the program on a number a broken file made none.
    let first = first.min(size).max(0.0);
    let set = |times: f32, clear: f32| -> Fitted {
        let at = size * times;
        let gaps = said.lines(width, at).max(1) as f32 - 1.0;
        // What is there for the way from the first baseline to the last.
        let foot = had.max(height - clear * size) + 0.5;
        let way = foot - first - TAILS * at;
        let up = if goes_up { first * (1.0 - times) } else { 0.0 };
        let lead = leading * times;
        let closest = lead.min(CLOSEST * at);
        let closer = if gaps > 0.0 {
            ((way + up) / gaps).min(lead).max(closest)
        } else {
            lead
        };
        Fitted {
            size: at,
            leading: closer,
            shrunk: times < 1.0,
            overflowed: gaps * closer > way + up + 0.01,
            raised: (gaps * closer - way).min(up).max(0.0),
        }
    };
    let whole = set(1.0, 0.0);
    if !whole.overflowed && whole.leading == leading {
        return whole;
    }
    let mut times = 1.0;
    let mut fitted = set(times, CLEAR);
    while fitted.overflowed && times > 0.6 {
        times *= 0.95;
        fitted = set(times, CLEAR);
    }
    if fitted.overflowed && !goes_up {
        return fit_from(said, (size, leading), width, (first, had, height), true);
    }
    // At the smallest there is, it stands close rather than over what is there.
    if fitted.overflowed {
        fitted = set(times, 0.0);
    }
    fitted
}

#[cfg(test)]
mod tests {
    use super::*;
    const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/generated/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    /// A text of many lines in a box: where its last baseline comes to.
    fn last(fitted: &Fitted, said: &Said<'_>, first: f32, width: f32) -> f32 {
        let gaps = said.lines(width, fitted.size) as f32 - 1.0;
        first - fitted.raised + gaps * fitted.leading
    }

    #[test]
    fn a_text_that_is_said_to_fit_ends_in_its_box() {
        let text = "a line of words that goes on and on ".repeat(6);
        let said = Said::plain(&text, Face::given(AMIRI).unwrap(), Outline::None);
        let mut over = 0;
        for height in (14..140).step_by(3).map(|h| h as f32) {
            for leading in [13.8, 15.0, 20.0] {
                let fitted = fit(&said, 12.0, leading, 200.0, (12.0, 14.4, height));
                let foot = last(&fitted, &said, 12.0, 200.0) + TAILS * fitted.size;
                let fits = foot <= height.max(14.4) + 0.52;
                assert_eq!(!fitted.overflowed, fits, "{height} {leading}: {fitted:?}");
                assert!(fitted.leading >= CLOSEST * fitted.size - 0.01, "{fitted:?}");
                over += usize::from(fitted.overflowed);
            }
        }
        assert!((1..60).contains(&over), "{over}");
        // No room asked for more than there was: nothing changes.
        let easy = fit(&said, 12.0, 15.0, 200.0, (12.0, 14.4, 400.0));
        assert_eq!((easy.size, easy.leading, easy.raised), (12.0, 15.0, 0.0));
    }

    /// A cell five words longer stood on the next row's words, where letters
    /// no smaller had room with the first line a little higher (L100).
    #[test]
    fn a_text_keeps_to_its_row_as_long_as_it_fits_there() {
        let text = "a line of words that goes on and on ".repeat(3);
        let said = Said::plain(&text, Face::given(AMIRI).unwrap(), Outline::None);
        let (mut kept, mut up) = (0, 0);
        for height in (14..90).map(|h| h as f32) {
            let down = (12.0, 14.4, height);
            let free = fit(&said, 12.0, 15.0, 200.0, down);
            let row = fit_from(&said, (12.0, 15.0), 200.0, down, false);
            assert_eq!(row.overflowed, free.overflowed, "{height}: {row:?}");
            if row.raised == 0.0 {
                kept += usize::from(free.raised > 0.0);
                let foot = last(&row, &said, 12.0, 200.0) + TAILS * row.size;
                let clear = foot <= height - CLEAR * 12.0 + 0.52;
                assert!(clear || row == free, "{height}: {row:?}");
            } else {
                assert_eq!(row, free, "{height}");
                up += usize::from(!row.overflowed);
            }
        }
        assert!(kept > 0 && up > 0, "{kept} kept to the row, {up} went up");
    }

    #[test]
    fn numbers_that_are_none_end_nothing() {
        let said = Said::plain("a b c", Face::given(AMIRI).unwrap(), Outline::None);
        let odd = [0.0, -5.0, 12.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY];
        for size in odd {
            for other in odd {
                fit(&said, size, other, 20.0, (12.0, 14.0, 30.0));
                fit(&said, size, 14.0, other, (other, 14.0, 30.0));
                fit(&said, 12.0, size, 20.0, (12.0, other, size));
            }
        }
    }

    #[test]
    fn an_embedded_subset_is_named_for_its_family_and_style() {
        assert_eq!(subset_name(AMIRI, "Fallback"), "Amiri");
        let bold = std::fs::read(format!(
            "{}/../../../tests/fonts/Amiri-Bold.ttf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        assert_eq!(subset_name(&bold, "Fallback"), "Amiri-Bold");
        assert_eq!(subset_name(b"not a font", "Fallback"), "Fallback");
        // The names it gives read back as the face they are.
        let parts = crate::face::parse_base_font("WARRAQ+Amiri-Bold");
        assert_eq!((parts.family.as_str(), parts.weight), ("Amiri", Some(700)));
    }

    #[test]
    fn replace_word_embeds_a_new_subset_font_with_tounicode_and_reopens() {
        let mut d =
            PdfDocument::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        replace_word(&mut d, 0, "للتقنية", "للبرمجة", AMIRI).unwrap();
        let bytes = d.save_to_vec().unwrap();
        let d2 = PdfDocument::open(bytes, None).unwrap();
        let (_, tu) = first_font_map(&d2, d2.page_id(0).unwrap()).unwrap();
        assert!(!tu.is_empty());
        let content =
            String::from_utf8_lossy(&d2.doc.get_page_content(d2.page_id(0).unwrap())).to_string();
        assert!(
            content.contains("/FW1"),
            "new font resource must be used in the content stream"
        );
        assert!(matches!(
            replace_word(&mut d, 0, "غير موجود", "x", AMIRI),
            Err(Error::Edit(_))
        ));
    }

    #[test]
    fn erase_area_blanks_only_the_runs_inside_the_box() {
        let mut d =
            PdfDocument::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let page_id = d.page_id(0).unwrap();
        let before = crate::text_walk::locate_show_runs(
            &Content::decode(&d.doc.get_page_content(page_id))
                .unwrap()
                .operations,
        )
        .len();
        // the first two lines of that file sit near the top of an A4 page
        let blanked = erase_area(&mut d, 0, (0.0, 780.0, 595.0, 62.0)).unwrap();
        assert!(
            blanked > 0 && blanked < before,
            "blanked {blanked} of {before}"
        );
        let bytes = d.save_to_vec().unwrap();
        let d2 = PdfDocument::open(bytes, None).unwrap();
        let after = crate::text_walk::locate_show_runs(
            &Content::decode(&d2.doc.get_page_content(d2.page_id(0).unwrap()))
                .unwrap()
                .operations,
        )
        .len();
        assert_eq!(
            after, before,
            "operators must stay in place so the text matrix does not move"
        );
    }

    #[test]
    fn replace_paragraph_reflows_arabic_into_the_box() {
        let mut d =
            PdfDocument::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let edit = ParagraphEdit {
            rect: (56.0, 700.0, 483.0, 90.0),
            first_baseline: 775.0,
            text: "هذه فقرة جديدة كتبها محرر وراق وأعاد توزيعها على الأسطر بعرض الإطار نفسه مع تشكيل صحيح للحروف العربية",
            font: AMIRI,
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Start,
            synthetic_bold: false,
        };
        let r = replace_paragraph(&mut d, 0, &edit).unwrap();
        assert!(
            r.lines_drawn >= 2,
            "expected the text to reflow onto several lines, got {}",
            r.lines_drawn
        );
        let bytes = d.save_to_vec().unwrap();
        let d2 = PdfDocument::open(bytes, None).unwrap();
        let content =
            String::from_utf8_lossy(&d2.doc.get_page_content(d2.page_id(0).unwrap())).to_string();
        assert!(content.contains("/FW1 14"), "the reflow font must be used");
    }

    #[test]
    fn a_paragraph_is_replaced_when_contents_is_a_reference_to_an_array() {
        // Certificates from a ministry's system write `/Contents 5 0 R` with
        // object 5 an array of streams. lopdf's own content setter changed
        // nothing there: the font went in, Undo armed, the page stayed.
        let mut d =
            PdfDocument::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let page_id = d.page_id(0).unwrap();
        let streams = d.content_ids(page_id);
        assert!(!streams.is_empty());
        let array = d.doc.add_object(Object::Array(
            streams.iter().map(|id| Object::Reference(*id)).collect(),
        ));
        d.doc
            .get_dictionary_mut(page_id)
            .unwrap()
            .set("Contents", Object::Reference(array));
        let d = PdfDocument::open(d.save_to_vec().unwrap(), None).unwrap();
        let mut d = d;
        let before = d.doc.get_page_content(d.page_id(0).unwrap());
        let edit = ParagraphEdit {
            rect: (56.0, 700.0, 483.0, 90.0),
            first_baseline: 775.0,
            text: "فقرة جديدة",
            font: AMIRI,
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Start,
            synthetic_bold: false,
        };
        replace_paragraph(&mut d, 0, &edit).unwrap();
        let d2 = PdfDocument::open(d.save_to_vec().unwrap(), None).unwrap();
        let after = d2.doc.get_page_content(d2.page_id(0).unwrap());
        assert_ne!(after, before, "the page must change");
        let content = String::from_utf8_lossy(&after).to_string();
        assert!(content.contains("/FW1 14"), "the new text must be drawn");
    }

    #[test]
    fn a_bold_paragraph_in_a_regular_face_is_outlined_in_its_colour() {
        let mut d =
            PdfDocument::open(corpus("raw-amiri-cid-identity-tounicode.pdf"), None).unwrap();
        let edit = ParagraphEdit {
            rect: (56.0, 700.0, 483.0, 90.0),
            first_baseline: 775.0,
            text: "فقرة عريضة",
            font: AMIRI,
            font_size: 14.0,
            leading: 20.0,
            direction: Direction::Rtl,
            alignment: Alignment::Start,
            synthetic_bold: true,
        };
        replace_paragraph(&mut d, 0, &edit).unwrap();
        let bytes = d.save_to_vec().unwrap();
        let d2 = PdfDocument::open(bytes, None).unwrap();
        let ops = Content::decode(&d2.doc.get_page_content(d2.page_id(0).unwrap()))
            .unwrap()
            .operations;
        let tr = ops.iter().rposition(|op| op.operator == "Tr").expect("Tr");
        assert_eq!(ops[tr].operands[0].as_i64().unwrap(), 2);
        let w = ops.iter().rposition(|op| op.operator == "w").expect("w");
        assert!((ops[w].operands[0].as_float().unwrap() - 14.0 * 0.035).abs() < 0.01);
        // The outline takes the letters' colour, whatever operator set it.
        let fill = ops[..tr]
            .iter()
            .rposition(|op| matches!(op.operator.as_str(), "g" | "rg" | "k" | "sc" | "scn"));
        let stroke = ops[..tr]
            .iter()
            .rposition(|op| matches!(op.operator.as_str(), "G" | "RG" | "K" | "SC" | "SCN"));
        if let (Some(f), Some(s)) = (fill, stroke) {
            assert_eq!(ops[f].operands, ops[s].operands);
        }
    }

    #[test]
    fn append_line_adds_shaped_text_to_a_chrome_page() {
        let mut d = PdfDocument::open(corpus("chrome-cairo-mixed-invoice.pdf"), None).unwrap();
        append_line(
            &mut d,
            0,
            "سطر جديد أضافه وراق — added by Warraq 2026",
            AMIRI,
            14.0,
            540.0,
            60.0,
        )
        .unwrap();
        let bytes = d.save_to_vec().unwrap();
        let d2 = PdfDocument::open(bytes, None).unwrap();
        let content =
            String::from_utf8_lossy(&d2.doc.get_page_content(d2.page_id(0).unwrap())).to_string();
        assert!(content.contains("/FW1 14"));
        assert!(content.contains("TJ"));
    }
}
