//! The boxes of a form that PDFium does not paint as they are.
//!
//! PDFium paints a form's boxes apart from the page, through its form filler,
//! and only those it knows as fields: a tick in a file with no form, or in a
//! box with no name, was on no page the computer app printed, presented or
//! saved as a picture, and was there in a browser (2027-01-01). And it puts a
//! grey arrow in a drop-down that has no picture of its own, which went on
//! paper. These boxes are taken from the page as our own reader draws it; the
//! rest of the page, and every other box, stays PDFium's.
use crate::Bitmap;
use hayro_interpret::hayro_syntax::object::dict::keys::{
    ACRO_FORM, ANNOTS, AP, AS, BC, BG, FF, FT, MK, N, PARENT, RECT, SUBTYPE, T, V,
};
use hayro_interpret::hayro_syntax::object::{Array, Dict, Name, Number, Rect, Stream, String};
use hayro_interpret::hayro_syntax::Pdf;
use hayro_interpret::{annotation_flags, shown_appearance, RectExt, TransformExt};

/// How far up from a box its field is looked for: a file can make a ring.
const MAX_PARENTS: usize = 32;

/// Where a page has more such boxes than this, or they cover it several
/// times over (`MAX_COVERED`), the whole page is taken: boxes as large as the
/// page, ten thousand of them, would be copied for minutes.
const MAX_BOXES: usize = 1000;
const MAX_COVERED: f32 = 4.0;

/// The boxes of page `index` to take from our own drawing, in page space:
/// `[x0, top, x1, bottom]`.
pub(crate) fn left_to_us(pdf: &Pdf, index: usize) -> Vec<[f32; 4]> {
    let Some(page) = pdf.pages().get(index) else {
        return Vec::new();
    };
    let Some(annots) = page.raw().get::<Array<'_>>(ANNOTS) else {
        return Vec::new();
    };
    let xref = pdf.xref();
    let has_form = xref
        .get::<Dict<'_>>(xref.root_id())
        .is_some_and(|root| root.get::<Dict<'_>>(ACRO_FORM).is_some());
    let to_page = page.initial_transform(true).to_kurbo();
    let (width, height) = page.render_dimensions();
    let mut boxes = Vec::new();
    let mut covered = 0.0;
    for annot in annots.iter::<Dict<'_>>() {
        let Some(place) = annot
            .get::<Rect>(RECT)
            .filter(|_| is_left_to_us(&annot, has_form))
        else {
            continue;
        };
        let place = to_page.transform_rect_bbox(place.to_kurbo());
        let place = [
            (place.x0 as f32).clamp(0.0, width),
            (place.y0 as f32).clamp(0.0, height),
            (place.x1 as f32).clamp(0.0, width),
            (place.y1 as f32).clamp(0.0, height),
        ];
        covered += (place[2] - place[0]) * (place[3] - place[1]);
        boxes.push(place);
        if boxes.len() > MAX_BOXES || covered > MAX_COVERED * width * height {
            return vec![[0.0, 0.0, width, height]];
        }
    }
    boxes
}

fn is_left_to_us(annot: &Dict<'_>, has_form: bool) -> bool {
    let named = |key: &[u8], name: &[u8]| annot.get::<Name<'_>>(key).is_some_and(|n| *n == *name);
    // Hidden, or kept off the screen: nobody paints it.
    if !named(SUBTYPE, b"Widget") || annotation_flags(annot) & (2 | 32) != 0 {
        return false;
    }
    let kind = fields(annot).find_map(|field| field.get::<Name<'_>>(FT));
    let flags = fields(annot)
        .find_map(|field| field.get::<Number>(FF))
        .map_or(0, |n| n.as_i64());
    let flag = |bit: u32| flags & (1 << (bit - 1)) != 0;
    let is = |name: &[u8]| kind.as_ref().is_some_and(|kind| **kind == *name);
    let looks = annot.get_through_two::<Dict<'_>>(AP);
    if looks.as_ref().is_some_and(|ap| ap.contains_key(N)) {
        if looks.and_then(|ap| shown_appearance(annot, &ap)).is_none() {
            return false;
        }
        // PDFium knows a box by its field's name and kind, and a tick or a
        // round button only with a picture for each state and the state said.
        let states = annot
            .get_through_two::<Dict<'_>>(AP)
            .is_some_and(|ap| ap.get::<Stream<'_>>(N).is_none());
        let button = is(b"Btn") && !flag(17);
        return !has_form
            || kind.is_none()
            || !has_name(annot)
            || (button && !(states && annot.contains_key(AS)));
    }
    // An empty drop-down with no picture, border or ground: PDFium's arrow is
    // all there is to it.
    let no_ground = annot
        .get::<Dict<'_>>(MK)
        .is_none_or(|mk| !mk.contains_key(BC) && !mk.contains_key(BG));
    is(b"Ch") && flag(18) && no_ground && !has_words(annot)
}

fn has_name(annot: &Dict<'_>) -> bool {
    fields(annot).any(|field| field.get::<String<'_>>(T).is_some_and(|t| !t.is_empty()))
}

fn has_words(annot: &Dict<'_>) -> bool {
    fields(annot).any(|field| match field.get::<String<'_>>(V) {
        Some(words) => !words.is_empty(),
        None => field.contains_key(V),
    })
}

/// The box and the fields it is of, the nearest first: what one does not say
/// the next does.
fn fields<'a>(annot: &Dict<'a>) -> impl Iterator<Item = Dict<'a>> {
    std::iter::successors(Some(annot.clone()), |field| field.get::<Dict<'_>>(PARENT))
        .take(MAX_PARENTS)
}

/// Takes `boxes` of the page from `ours`, the same page drawn at the same
/// `scale`.
pub(crate) fn lay(page: &mut Bitmap, ours: &Bitmap, boxes: &[[f32; 4]], scale: f32) {
    let (width, height) = (page.width.min(ours.width), page.height.min(ours.height));
    for &[x0, top, x1, bottom] in boxes {
        // With the pixels its edges are in.
        let from = |v: f32| (v * scale).floor().max(0.0) as u32;
        let to = |v: f32, most: u32| ((v * scale).ceil().max(0.0) as u32).min(most);
        let (left, right) = (from(x0), to(x1, width));
        if left >= right {
            continue;
        }
        for y in from(top)..to(bottom, height) {
            let row = |of: &Bitmap| {
                let at = |x: u32| (y as usize * of.width as usize + x as usize) * 4;
                at(left)..at(right)
            };
            let (into, out) = (row(page), row(ours));
            if let (Some(into), Some(out)) = (page.rgba.get_mut(into), ours.rgba.get(out)) {
                into.copy_from_slice(out);
            }
        }
    }
}
