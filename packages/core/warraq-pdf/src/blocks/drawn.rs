//! The words of a block written into the page, each part of a line in the
//! look it has (`said`).
use lopdf::content::Operation;
use lopdf::Object;
use warraq_text::{LayoutBox, LayoutStyle};

use super::{as_stroke, encoded, exact, too_long, Lift, NewText, MAX_LIFTED};
use crate::fonts::{embed_subset_font, FontSubset};
use crate::ops::subset_name;
use crate::page_text::Ink;
use crate::pagework::name;
use crate::said::{coded, Face, Letters, Look, Outline, Part, HEAVIER};
use crate::show::{show_line, ShownLine};
use crate::text_walk::Matrix;
use crate::Result;

/// New words as they are drawn, everything in the block's own space.
pub(super) struct Drawn<'a, 'b> {
    pub new: &'a NewText<'b>,
    pub size: f32,
    pub leading: f32,
    pub edges: (f32, f32),
    pub baseline: f32,
}

/// How the letters of one look are written.
#[derive(Default)]
struct Manner {
    /// What is in effect round all of its text object: how strongly it is
    /// painted, and through what mask.
    around: Vec<u8>,
    fill: Vec<u8>,
    /// The colour of the outline and how thick it is; empty without one.
    outline: Vec<u8>,
    mode: u8,
    /// The font and the size.
    font: Vec<u8>,
    size: f32,
}

impl Drawn<'_, '_> {
    /// Writes the words into `lift`, those that look like none of the page's
    /// painted in `ink`; returns the rows they stand in, and whether the text
    /// ends each there.
    pub fn write(&self, lift: &mut Lift<'_>, ink: Option<&Ink>) -> Result<Vec<(usize, bool)>> {
        let said = self.new.said;
        let area = LayoutBox {
            left: self.edges.0,
            right: self.edges.1,
            first_baseline: self.baseline,
        };
        // Lines run down the page: the step is negative where y is up.
        let style = LayoutStyle {
            font_size: self.size,
            leading: -self.leading,
            direction: self.new.direction,
            alignment: self.new.alignment,
        };
        let lines = said.set(&area, &style);
        let parts: Vec<Vec<Part>> = (lines.iter())
            .map(|line| said.parts(line.range.clone()))
            .collect();
        let shown = |face: usize| -> Vec<&Part> {
            let in_it = |part: &&Part| said.looks()[part.look].face == face;
            parts.iter().flatten().filter(in_it).collect()
        };
        // Each font the words need: its name on the page, and the letters put
        // in the file for it.
        let mut fonts: Vec<Option<(Vec<u8>, Option<FontSubset>)>> = vec![];
        for (face, held) in said.faces().iter().enumerate() {
            let shown = shown(face);
            fonts.push(match held {
                _ if shown.is_empty() => None,
                Face::Own(own) => Some((lift.named(b"Font", own.from, &own.resource)?, None)),
                Face::Given { font, shaper } => {
                    let glyphs: Vec<_> = (shown.iter())
                        .flat_map(|part| match &part.letters {
                            Letters::Shaped(glyphs) => glyphs.clone(),
                            Letters::Coded(_) => vec![],
                        })
                        .collect();
                    let subset = FontSubset::build(font, shaper, &glyphs)?;
                    let named = subset_name(font, "Warraq");
                    let id = embed_subset_font(&mut lift.pdf.doc, shaper, &subset, &named);
                    Some((lift.pdf.add_font(lift.page_id, id)?, Some(subset)))
                }
            });
        }
        let mut manners: Vec<Option<Manner>> = vec![];
        for (number, look) in said.looks().iter().enumerate() {
            let used = parts.iter().flatten().any(|part| part.look == number);
            let font = fonts.get(look.face).and_then(Option::as_ref);
            manners.push(match font.filter(|_| used) {
                Some((font, _)) => Some(self.manner(lift, look, ink, font)?),
                None => None,
            });
        }

        // The manner whose text object is open, and the one written last.
        let mut open: Option<&Manner> = None;
        let mut last = &Manner::default();
        for (line, parts) in lines.iter().zip(&parts) {
            let mut x = line.x;
            for part in parts {
                let look = &said.looks()[part.look];
                let font = fonts.get(look.face).and_then(Option::as_ref);
                let (Some(manner), Some((_, subset))) = (manners[part.look].as_ref(), font) else {
                    continue;
                };
                if lift.out.len() > MAX_LIFTED {
                    return Err(too_long());
                }
                if open.is_none_or(|open| open.around != manner.around) {
                    lift.text(if open.is_some() { "ET\nQ\nq\n" } else { "q\n" });
                    lift.out.extend(&manner.around);
                    lift.out.extend(&manner.fill);
                    lift.out.extend(&manner.outline);
                    lift.text("BT\n");
                    lift.out.extend(&manner.font);
                    if manner.mode != 0 {
                        lift.text(&format!("{} Tr\n", manner.mode));
                    }
                    last = open.insert(manner);
                }
                manner.after(last, lift);
                last = manner;
                let at = [
                    1.0,
                    0.0,
                    look.lean,
                    1.0,
                    x,
                    line.y + look.raised * self.size,
                ];
                let mut ops = vec![];
                match (&part.letters, &said.faces()[look.face], subset) {
                    (Letters::Shaped(glyphs), Face::Given { shaper, .. }, Some(subset)) => {
                        let line = ShownLine {
                            glyphs,
                            matrix: at,
                            size: manner.size,
                            space_stretch: line.stretch * 1000.0 / manner.size,
                            groups: &[],
                        };
                        show_line(&mut ops, subset, shaper, &line);
                    }
                    (Letters::Coded(said), Face::Own(own), _) => {
                        let at = at.into_iter().map(Object::Real).collect();
                        ops.push(Operation::new("Tm", at));
                        let shown = coded(own, said, line.stretch / manner.size);
                        ops.push(Operation::new("TJ", vec![Object::Array(shown)]));
                    }
                    _ => {}
                }
                lift.out.extend(encoded(ops)?);
                lift.text("\n");
                x += part.width * self.size + part.blanks as f32 * line.stretch;
            }
        }
        if open.is_some() {
            lift.text("ET\nQ\n");
        }
        // Words with a place of their own are lines of one row.
        let mut rows: Vec<(usize, bool)> = vec![];
        for line in &lines {
            match rows.last_mut().filter(|(row, _)| *row == line.row) {
                Some((_, ends)) => *ends = line.ends,
                None => rows.push((line.row, line.ends)),
            }
        }
        Ok(rows)
    }

    /// How letters of a look are written, in the font `font` of the page.
    fn manner(
        &self,
        lift: &mut Lift<'_>,
        look: &Look,
        ink: Option<&Ink>,
        font: &[u8],
    ) -> Result<Manner> {
        let page = lift.page;
        let like = look.like.and_then(|run| page.runs.get(run));
        let ink = like.map(|run| page.seen_in(run).as_ref()).or(ink);
        let size = self.size * look.times;
        let known = like.filter(|run| !page.colourless(run));
        // What `write` adds to what is written, taken out of it again.
        let mut told = |write: &mut dyn FnMut(&mut Lift<'_>) -> Result<()>| -> Result<Vec<u8>> {
            let from = lift.out.len();
            write(lift)?;
            Ok(lift.out.split_off(from))
        };
        let around = match ink {
            Some(ink) => told(&mut |lift| {
                lift.under(Matrix::IDENTITY, ink)?;
                if look.outline == Outline::Unseen {
                    return Ok(());
                }
                // What was not seen is from now on.
                lift.seen(ink)
            })?,
            None => vec![],
        };
        let fill = match self.new.color {
            Some(rgb) if known.is_none() => {
                let rgb = rgb.map(|v| exact(v.clamp(0.0, 1.0)));
                format!("{} rg\n", rgb.join(" ")).into_bytes()
            }
            _ => {
                let chosen = ink.map(|ink| ink.fill).unwrap_or_default();
                told(&mut |lift| lift.colour(chosen, "0 g\n"))?
            }
        };
        let (mode, outline) = match look.outline {
            Outline::None => (0, vec![]),
            Outline::Unseen => (3, vec![]),
            // In the letters' own colour.
            Outline::Heavier => (2, outlined(as_stroke(&fill)?, size * HEAVIER)),
            Outline::Same { thick, filled } => {
                let chosen = ink.map(|ink| ink.stroke).unwrap_or_default();
                let colour = told(&mut |lift| lift.colour(chosen, "0 G\n"))?;
                (if filled { 2 } else { 1 }, outlined(colour, size * thick))
            }
        };
        Ok(Manner {
            around,
            fill,
            outline,
            mode,
            font: format!("{} {} Tf\n", name(font), exact(size)).into_bytes(),
            size,
        })
    }
}

/// An outline of a colour and a thickness, its corners rounded: those of
/// letters are sharp, and would stand out as spikes.
fn outlined(colour: Vec<u8>, thick: f32) -> Vec<u8> {
    let mut out = colour;
    out.extend(format!("{} w\n1 j\n", exact(thick)).bytes());
    out
}

impl Manner {
    /// Writes what letters of this manner need set after those of another,
    /// inside one text object.
    fn after(&self, last: &Manner, lift: &mut Lift<'_>) {
        if self.fill != last.fill {
            lift.out.extend(&self.fill);
        }
        if self.outline != last.outline {
            lift.out.extend(&self.outline);
        }
        if self.font != last.font {
            lift.out.extend(&self.font);
        }
        if self.mode != last.mode {
            lift.text(&format!("{} Tr\n", self.mode));
        }
    }
}
