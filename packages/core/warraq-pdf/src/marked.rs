//! A page's marked-content sequences in the order a renderer meets them —
//! the page's content, the forms it draws, then its annotations' appearances
//! — each with the text it stands for (`/ActualText`, PDF 2.0 §14.9.4).
//!
//! The reader pairs these with the glyphs it collected: the renderer says
//! which sequences each glyph was drawn in, and their tags, but not their
//! properties. Where the order cannot be vouched for, there is no answer.
use lopdf::{Dictionary, Document, Object};

use crate::document::decode_text_string;
use crate::lex::Operand;
use crate::PdfDocument;

/// One `BMC` or `BDC`: its tag, the text its content stands for, and the
/// marked-content identifier that ties it to a structure element.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkedSequence {
    pub tag: Vec<u8>,
    pub actual_text: Option<String>,
    pub mcid: Option<i64>,
    /// One of Warraq's own page marks: an `/Artifact` whose properties
    /// carry `/WarraqMark` (see `marks`), not another program's artifact.
    pub warraq_mark: bool,
    /// The number of the block of text of its own it is (see `blocks`): only
    /// one in the page's own content, as a form's cannot be held.
    pub block: Option<u32>,
}

/// The renderer (hayro, as vendored: `vendor/hayro-interpret/ZOOD-PATCHES.md`)
/// gives up on content nested deeper than 24 levels, and on a page whose forms
/// it would have to draw more than 10 000 times; past either the order of its
/// sequences cannot be vouched for. Without the second, forms that each draw
/// the next one twice made this walk 2^50 steps long.
const MAX_DEPTH: u32 = 24;
const MAX_FORMS: u32 = 10_000;

/// Through one reference and no further, as the renderer and PDFium read: what
/// stands behind two is not drawn, so its marks are not to be counted.
fn resolve<'a>(doc: &'a Document, object: &'a Object) -> &'a Object {
    match object {
        Object::Reference(id) => doc.objects.get(id).unwrap_or(object),
        other => other,
    }
}

/// Resource dictionaries in lookup order: the nearest first.
type Resources<'a> = Vec<&'a Dictionary>;

fn lookup<'a>(
    doc: &'a Document,
    resources: &Resources<'a>,
    category: &[u8],
    name: &[u8],
) -> Option<&'a Object> {
    resources.iter().find_map(|dict| {
        let group = resolve(doc, dict.get(category).ok()?).as_dict().ok()?;
        Some(resolve(doc, group.get(name).ok()?))
    })
}

/// Optional content: a renderer may skip what it marks, forms included, and
/// its sequences with it — so a page that has any is not paired at all.
fn is_optional_content(dict: &Dictionary) -> bool {
    dict.has(b"OC")
        || matches!(
            dict.get(b"Type").ok().and_then(|t| t.as_name().ok()),
            Some(b"OCG" | b"OCMD")
        )
}

fn walk<'a>(
    doc: &'a Document,
    content: &[u8],
    resources: &Resources<'a>,
    depth: u32,
    forms: &mut u32,
    out: &mut Vec<MarkedSequence>,
) -> Option<()> {
    // One operation at a time: every reading of a page comes through here,
    // and all of them at once took fifty times the content's own size.
    for op in crate::lex::ops(content) {
        match op.operator.as_slice() {
            b"BMC" => out.push(MarkedSequence {
                tag: op.name(0)?.to_vec(),
                actual_text: None,
                mcid: None,
                warraq_mark: false,
                block: None,
            }),
            b"BDC" => {
                let tag = op.name(0)?.to_vec();
                if tag == b"OC" {
                    return None;
                }
                let written;
                let properties = match op.operands.get(1)? {
                    (Operand::Name(name), _) => {
                        lookup(doc, resources, b"Properties", name).and_then(|p| p.as_dict().ok())
                    }
                    (_, range) => {
                        written = crate::lex::dictionary(content.get(range.clone())?);
                        written.as_ref()
                    }
                };
                if properties.is_some_and(is_optional_content) {
                    return None;
                }
                let actual_text = properties
                    .and_then(|p| p.get(b"ActualText").ok())
                    .and_then(|t| resolve(doc, t).as_str().ok())
                    .map(decode_text_string);
                let mcid = properties
                    .and_then(|p| p.get(b"MCID").ok())
                    .and_then(|m| m.as_i64().ok());
                let warraq_mark =
                    tag == b"Artifact" && properties.is_some_and(|p| p.has(b"WarraqMark"));
                let block = properties
                    .filter(|_| depth == 0 && tag == crate::blocks::TAG)
                    .and_then(|p| p.get(b"Id").ok()?.as_i64().ok())
                    .and_then(|id| u32::try_from(id).ok());
                out.push(MarkedSequence {
                    tag,
                    actual_text,
                    mcid,
                    warraq_mark,
                    block,
                });
            }
            b"Do" => {
                let name = op.name(0)?;
                let Some(Object::Stream(form)) = lookup(doc, resources, b"XObject", name) else {
                    continue;
                };
                if form
                    .dict
                    .get(b"Subtype")
                    .ok()
                    .and_then(|s| s.as_name().ok())
                    == Some(b"Form")
                {
                    draw_form(doc, form, resources, depth, forms, out)?;
                }
            }
            _ => {}
        }
    }
    Some(())
}

fn draw_form<'a>(
    doc: &'a Document,
    form: &'a lopdf::Stream,
    parent: &Resources<'a>,
    depth: u32,
    forms: &mut u32,
    out: &mut Vec<MarkedSequence>,
) -> Option<()> {
    *forms += 1;
    if depth + 1 >= MAX_DEPTH || *forms > MAX_FORMS || is_optional_content(&form.dict) {
        return None;
    }
    let content = crate::document::decoded(form).ok()?;
    let resources: Resources<'a> = match form
        .dict
        .get(b"Resources")
        .ok()
        .and_then(|r| resolve(doc, r).as_dict().ok())
    {
        Some(own) => std::iter::once(own).chain(parent.iter().copied()).collect(),
        None => parent.clone(),
    };
    walk(doc, &content, &resources, depth + 1, forms, out)
}

/// An annotation's flags (ISO 32000-2, table 167), `None` when it says none,
/// read as the renderer reads them (`annotation_flags` in
/// `vendor/hayro-interpret`) and as PDFium does: through a reference, but not
/// through two; a negative number as the bits it stands for; a whole one that
/// does not fit 32 bits as no flags; and a real cut to its whole part, or to
/// the most 31 bits hold. Every reader of `/F` asks here. Each
/// read it alone, and one that did not follow a reference left a paper-only
/// box out of what was printed (row L28, 2026-12-31).
pub(crate) fn annotation_flags(doc: &Document, annot: &Dictionary) -> Option<i64> {
    let written = match annot.get(b"F").ok()? {
        Object::Reference(id) => doc.objects.get(id)?,
        own => own,
    };
    let number = match written {
        Object::Integer(whole) => *whole,
        Object::Real(real) => i64::from(*real as i32),
        _ => return None,
    };
    let bits = u32::try_from(number).or_else(|_| i32::try_from(number).map(|n| n as u32));
    Some(i64::from(bits.unwrap_or(0)))
}

/// The appearance an annotation is drawn with, chosen as the renderer chooses
/// it (`shown_appearance` in `vendor/hayro-interpret`): a check box or radio
/// button has one for each state. The two must agree, or the marks in a tick
/// are met by one and not the other, and the page's words are lost.
fn shown_appearance<'a>(doc: &'a Document, annot: &'a Dictionary) -> Option<&'a lopdf::Stream> {
    let of = |dict: &'a Dictionary, key: &[u8]| dict.get(key).ok().map(|o| resolve(doc, o));
    // The one thing read through two references, as the page view reads it
    // (row L58): the object named may only name another.
    let pictures = resolve(doc, of(annot, b"AP")?);
    let normal = of(pictures.as_dict().ok()?, b"N")?;
    let states = match normal {
        Object::Stream(only) => return Some(only),
        other => other.as_dict().ok()?,
    };
    let picture = |state: &[u8]| of(states, state).and_then(|o| o.as_stream().ok());
    if let Some(state) = of(annot, b"AS").and_then(|s| s.as_name().ok()) {
        return picture(state);
    }
    of(annot, b"V")
        .and_then(|v| v.as_name().ok())
        .or_else(|| {
            let field = of(annot, b"Parent")?.as_dict().ok()?;
            of(field, b"V")?.as_name().ok()
        })
        .and_then(picture)
        .or_else(|| picture(b"Off"))
}

impl PdfDocument {
    /// Page `index`'s marked-content sequences, in the order a renderer meets
    /// them. `None` when that order cannot be vouched for: optional content,
    /// forms nested past the renderer's limit, a sequence or a form without
    /// a name.
    pub fn marked_content(&self, index: usize) -> Option<Vec<MarkedSequence>> {
        let doc = &self.doc;
        let page_id = self.page_id(index).ok()?;
        let (own, inherited) = doc.get_page_resources(page_id).ok()?;
        let resources: Resources<'_> = own
            .into_iter()
            .chain(
                inherited
                    .iter()
                    .filter_map(|id| doc.get_dictionary(*id).ok()),
            )
            .collect();
        let mut out = Vec::new();
        let mut forms = 0;
        let content = crate::document::page_content_of(doc, page_id).ok()?;
        walk(doc, &content, &resources, 0, &mut forms, &mut out)?;
        let page = doc.get_dictionary(page_id).ok()?;
        let annots = page
            .get(b"Annots")
            .ok()
            .and_then(|a| resolve(doc, a).as_array().ok());
        for annot in annots.into_iter().flatten() {
            let Ok(annot) = resolve(doc, annot).as_dict() else {
                continue;
            };
            // As the renderer: hidden ones, ones kept off the screen, and ones
            // without a place are not drawn.
            let flags = annotation_flags(doc, annot).unwrap_or(0);
            if flags & (2 | 32) != 0 || !annot.has(b"Rect") {
                continue;
            }
            if let Some(form) = shown_appearance(doc, annot) {
                draw_form(doc, form, &resources, 0, &mut forms, &mut out)?;
            }
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn corpus(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../tests/corpus/arabic/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn a_chrome_page_lists_its_spans_with_their_text() {
        let doc = PdfDocument::open(
            corpus("generated/chrome-amiri-tashkeel-ligatures.pdf"),
            None,
        )
        .unwrap();
        let marks = doc.marked_content(0).expect("no optional content here");
        let texts: Vec<&str> = marks
            .iter()
            .filter_map(|m| m.actual_text.as_deref())
            .collect();
        assert!(!texts.is_empty(), "Chrome marks its clusters: {marks:?}");
        assert!(
            texts
                .iter()
                .any(|t| t.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c))),
            "{texts:?}"
        );
    }

    /// Forty forms, each drawing the next one twice: 2^40 forms to walk.
    #[test]
    fn forms_that_each_draw_the_next_twice_end_quickly() {
        use lopdf::{dictionary, Stream};
        let mut doc = Document::with_version("1.7");
        let mut next = doc.add_object(Stream::new(
            dictionary! { "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 9.into(), 9.into()] },
            b"/Span << /ActualText (a) >> BDC EMC".to_vec(),
        ));
        for _ in 0..40 {
            next = doc.add_object(Stream::new(
                dictionary! {
                    "Subtype" => "Form",
                    "BBox" => vec![0.into(), 0.into(), 9.into(), 9.into()],
                    "Resources" => dictionary! { "XObject" => dictionary! { "F" => next } },
                },
                b"/F Do /F Do".to_vec(),
            ));
        }
        let content = doc.add_object(Stream::new(dictionary! {}, b"/F Do".to_vec()));
        let pages = doc.new_object_id();
        let page = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Contents" => content,
            "Resources" => dictionary! { "XObject" => dictionary! { "F" => next } },
        });
        doc.objects.insert(
            pages,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
            ),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        doc.trailer.set("Root", catalog);
        let mut bytes = vec![];
        doc.save_to(&mut bytes).unwrap();
        let pdf = PdfDocument::open(bytes, None).unwrap();
        let started = std::time::Instant::now();
        // Past what the renderer draws: no order to vouch for.
        assert_eq!(pdf.marked_content(0), None);
        assert!(
            started.elapsed().as_secs() < 2,
            "took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_page_without_marked_content_has_none() {
        let doc = PdfDocument::open(
            corpus("generated/raw-amiri-cid-identity-tounicode.pdf"),
            None,
        )
        .unwrap();
        assert_eq!(doc.marked_content(0), Some(vec![]));
    }
}
