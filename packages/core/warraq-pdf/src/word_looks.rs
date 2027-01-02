//! What the words of a text look like on the page, for new ones to be drawn
//! the same.
//!
//! A text is mostly in one font, size and colour, and not all of it: its
//! label is bold, a figure is red, a 2 stands above the line. Written again in
//! what most of it is set in, one digit corrected in "Date: 1 May" took the
//! bold off "Date:". So its letters are told apart by what the operators
//! that draw them say: the font, what it is painted in and how strongly, its
//! outline, its size, how far it leans and how high it stands. Those alike in
//! all of it have one look; the host says which look each new letter has.
//!
//! In the document's own fonts each word takes the one its look has. A file
//! holds only the letters it uses: where nobody wrote a bold "i", the word is
//! drawn in another font of the text that has them all and made heavier, as
//! words are whose family never had a bold. Where none has them all, but the
//! fonts of its family do together, it takes each letter from the one that has
//! it. Where that is not enough, the text is left to a font the host gives,
//! and its looks are kept in that one.
//!
//! Everything read from the file is bounded.
use std::cmp::Reverse;
use std::collections::HashMap;
use std::ops::Range;
use std::rc::Rc;

use crate::blocks::Held;
use crate::face::OriginalFace;
use crate::ownfont::{heaviest, needs_no_shaping, FontKey, OwnFont, PageFonts};
use crate::page_text::{At, Ink, PageText, Run, Strength};
use crate::said::{Face, Look, Outline, Said, LEANING};
use crate::{Error, Result};
use warraq_text::fontfile::family_key;
use warraq_text::{is_bullet, Shaper};

/// Looks told apart in one text at most, a bit each where they are carried to
/// other words. No text a person wrote has so many; of more, the rest are
/// drawn as most of the text.
pub const MAX_LOOKS: usize = 64;
/// States one text is painted in that are looked at, at most. A file can give
/// each letter one of its own, and each takes some reading.
const MAX_STATES_READ: usize = 4096;
/// The longest operator of a colour that is compared with another, in bytes:
/// thirty-two inks and a name.
const LONGEST_COLOUR: usize = 512;
/// Two sizes that differ by less than this are one, and letters that stand
/// off their line by less stand on it, as shares of the size: what rounding
/// leaves.
const ONE_SIZE: f32 = 0.03;
const ON_THE_LINE: f32 = 0.02;
/// Letters that lean by less than this stand upright.
const UPRIGHT: f32 = 0.05;
/// From this weight on a face is a bold one.
const BOLD: u16 = 600;

/// How a letter of a text stands on the page.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seen {
    /// The run that draws it, by its number (`PdfDocument::text_runs`).
    pub run: usize,
    pub size: f32,
    /// How far above its line, in points.
    pub above: f32,
}

/// What the runs of a text are drawn with, but for their size.
struct Manner {
    /// The first of them.
    run: usize,
    key: FontKey,
    strength: Strength,
    outline: Outline,
    lean: f32,
}

/// One look of a text, and what is known of the font it has.
#[derive(Debug, Clone)]
struct Worn {
    run: usize,
    /// Which of the text's fonts it is drawn in.
    font: usize,
    /// Whether it is outlined in its own colour: how a family without a bold
    /// is made to look like one.
    thickened: bool,
    outline: Outline,
    lean: f32,
    times: f32,
    raised: f32,
}

/// A font of a text: what the file calls it, and whether new words can be
/// drawn in it.
#[derive(Debug, Clone, Default)]
struct Worded {
    face: Option<OriginalFace>,
    own: Option<OwnFont>,
}

impl Worded {
    fn bold(&self) -> bool {
        self.face.as_ref().is_some_and(|face| face.weight >= BOLD)
    }

    fn leans(&self) -> bool {
        self.face.as_ref().is_some_and(|face| face.italic)
    }

    fn family(&self) -> Option<&str> {
        self.face.as_ref().map(|face| face.family.as_str())
    }

    fn is_kin_of(&self, other: &Worded) -> bool {
        self.family().is_some() && self.family() == other.family()
    }

    fn covers(&self, text: &str) -> bool {
        self.own.as_ref().is_some_and(|own| own.covers(text))
    }

    fn typewriter(&self) -> bool {
        self.own.as_ref().is_some_and(OwnFont::even)
    }
}

/// The looks of one text. That of most of its letters is number 0.
#[derive(Debug, Clone)]
pub struct WordLooks {
    /// The size of most of it, in page units.
    pub size: f32,
    worn: Vec<Worn>,
    fonts: Vec<Worded>,
}

/// Whether two colours are one: chosen by the same operators, or by others
/// that say the same.
fn same_colour(page: &PageText, a: [Option<At>; 2], b: [Option<At>; 2]) -> bool {
    a.into_iter().zip(b).all(|pair| match pair {
        (None, None) => true,
        (Some(a), Some(b)) if a == b => true,
        (Some(a), Some(b)) => {
            let (said, other) = (page.bytes(a), page.bytes(b));
            let named = |at: At| {
                page.op(at)
                    .is_some_and(|op| (0..op.operands.len()).any(|k| op.name(k).is_some()))
            };
            said.len() <= LONGEST_COLOUR && said == other && (a.stream == b.stream || !named(a))
        }
        _ => false,
    })
}

/// Whether letters are outlined in the colour they are filled with: the
/// operators of the one are the twins of the other's (`rg` and `RG`).
fn own_outline(page: &PageText, ink: &Ink) -> bool {
    ink.fill.into_iter().zip(ink.stroke).all(|pair| match pair {
        (None, None) => true,
        (Some(fill), Some(stroke)) => {
            let (fill, stroke) = (page.bytes(fill), page.bytes(stroke));
            fill.len() <= LONGEST_COLOUR && fill.eq_ignore_ascii_case(stroke)
        }
        _ => false,
    })
}

/// Whether two states show what is painted under them in the same strength,
/// through the same mask.
fn same_strength(page: &PageText, a: (usize, &Strength), b: (usize, &Strength)) -> bool {
    fn masked(ink: &Ink) -> bool {
        ink.mask.is_some() || ink.outside.as_deref().is_some_and(masked)
    }
    let (Some(x), Some(y)) = (page.runs.get(a.0), page.runs.get(b.0)) else {
        return false;
    };
    let (x, y) = (page.seen_in(x), page.seen_in(y));
    let one_mask = x.mask == y.mask
        && Rc::ptr_eq(&x.general, &y.general)
        && match (&x.outside, &y.outside) {
            (None, None) => true,
            (Some(x), Some(y)) => Rc::ptr_eq(x, y),
            _ => false,
        };
    a.1 == b.1 && (one_mask || !(masked(x) || masked(y)))
}

fn near(a: f32, b: f32, by: f32) -> bool {
    (a - b).abs() <= by
}

/// How far the letters of a run lean to the right, by how much of their
/// height.
fn lean_of(run: &Run) -> f32 {
    let m = run.line.then(run.ctm).0;
    let turned = m[0] * m[3] - m[1] * m[2];
    let lean = (m[0] * m[2] + m[1] * m[3]) / turned.abs();
    if lean.is_finite() && lean.abs() >= UPRIGHT && lean.abs() <= 1.0 {
        (lean * 1000.0).round() / 1000.0
    } else {
        0.0
    }
}

/// What tells the looks of a text apart, as its letters are gone through.
#[derive(Default)]
struct Told {
    manners: Vec<Manner>,
    /// What was found out of a run, and of the state and the lean it has.
    of_run: HashMap<usize, Option<usize>>,
    of_state: HashMap<(*const Ink, *const Ink, u32), Option<usize>>,
}

/// Letters of one manner and size, that stand as high.
struct Group {
    manner: usize,
    size: f32,
    above: f32,
    letters: usize,
}

impl PageFonts<'_> {
    /// The looks of a text, and which of them each of its letters has: none
    /// where what draws one is not known, or there are too many looks. None
    /// at all when nothing tells what the text is set in.
    pub fn looks(
        &mut self,
        held: &Held,
        letters: &[Option<Seen>],
    ) -> Option<(WordLooks, Vec<Option<usize>>)> {
        let mut told = Told::default();
        // What is hidden under a picture has one look: what it is drawn in
        // from now on.
        let hidden = self.hidden(held);
        let mut groups: Vec<Group> = vec![];
        let mut of: Vec<Option<usize>> = vec![None; letters.len()];
        for (k, seen) in letters.iter().enumerate().filter(|_| !hidden) {
            let Some(seen) = seen.filter(|s| s.size.is_finite() && s.size > 0.0) else {
                continue;
            };
            let Some(manner) = self.manner(&mut told, seen.run) else {
                continue;
            };
            let like = |g: &Group| {
                g.manner == manner
                    && near(g.size, seen.size, ONE_SIZE * g.size)
                    && near(g.above, seen.above, ON_THE_LINE * g.size)
            };
            of[k] = groups.iter().position(like).or_else(|| {
                (groups.len() < MAX_LOOKS).then(|| {
                    groups.push(Group {
                        manner,
                        size: seen.size,
                        above: seen.above,
                        letters: 0,
                    });
                    groups.len() - 1
                })
            });
            if let Some(g) = of[k] {
                groups[g].letters += 1;
            }
        }
        if groups.is_empty() {
            groups.push(self.whole(&mut told, held)?);
        }
        // Most of what is seen.
        let seen = |g: &Group| told.manners[g.manner].outline != Outline::Unseen;
        let most = (0..groups.len())
            .max_by_key(|g| (seen(&groups[*g]), groups[*g].letters, Reverse(*g)))?;
        let size = groups[most].size;
        let order: Vec<usize> = std::iter::once(most)
            .chain((0..groups.len()).filter(|g| *g != most))
            .collect();

        let mut fonts: Vec<Worded> = vec![];
        let mut numbers: HashMap<FontKey, usize> = HashMap::new();
        let mut runs: HashMap<FontKey, Vec<usize>> = HashMap::new();
        for run in self.runs_of(held) {
            let key = self.key(&self.page.runs[run]);
            runs.entry(key).or_default().push(run);
        }
        let mut worn = vec![];
        for group in order.iter().map(|g| &groups[*g]) {
            let manner = &told.manners[group.manner];
            let font = match numbers.get(&manner.key) {
                Some(known) => *known,
                None => {
                    let run = self.page.runs[manner.run].clone();
                    let (one, key) = ([manner.run], &manner.key);
                    fonts.push(Worded {
                        face: self.face(key.clone(), &run),
                        own: self.own_font(key, runs.get(key).map_or(&one[..], |runs| runs)),
                    });
                    numbers.insert(key.clone(), fonts.len() - 1);
                    fonts.len() - 1
                }
            };
            let times = group.size / size;
            let raised = group.above / size;
            worn.push(Worn {
                run: manner.run,
                font,
                thickened: match manner.outline {
                    Outline::Heavier => true,
                    Outline::Same { filled, .. } => {
                        filled && own_outline(&self.page, &self.page.runs[manner.run].ink)
                    }
                    _ => false,
                },
                outline: manner.outline,
                lean: manner.lean,
                times: if near(times, 1.0, ONE_SIZE) {
                    1.0
                } else {
                    times
                },
                raised: if near(raised, 0.0, ON_THE_LINE) {
                    0.0
                } else {
                    raised
                },
            });
        }
        // By their new numbers.
        let mut number = vec![0; groups.len()];
        for (new, old) in order.into_iter().enumerate() {
            number[old] = new;
        }
        for g in of.iter_mut().flatten() {
            *g = number[*g];
        }
        Some((WordLooks { size, worn, fonts }, of))
    }

    /// What a run is drawn with, by its number among those of the text.
    fn manner(&self, told: &mut Told, run: usize) -> Option<usize> {
        if let Some(known) = told.of_run.get(&run) {
            return *known;
        }
        let found = self.page.runs.get(run).and_then(|r| {
            let lean = lean_of(r);
            let seen = Rc::as_ptr(self.page.seen_in(r));
            let state = (Rc::as_ptr(&r.ink), seen, lean.to_bits());
            if let Some(known) = told.of_state.get(&state) {
                return *known;
            }
            if told.of_state.len() >= MAX_STATES_READ {
                return None;
            }
            let found = self.manner_of(&mut told.manners, run, r, lean);
            told.of_state.insert(state, found);
            found
        });
        told.of_run.insert(run, found);
        found
    }

    fn manner_of(
        &self,
        manners: &mut Vec<Manner>,
        run: usize,
        drawn: &Run,
        lean: f32,
    ) -> Option<usize> {
        let (doc, page) = (&self.pdf.doc, &self.page);
        let ink = page.seen_in(drawn);
        // Letters are drawn as a path of their own to be made heavier, or to
        // be outlined.
        let shape = drawn.shape.and_then(|number| page.shapes.get(number));
        let path = shape.filter(|shape| shape.path().is_some());
        let outline = if shape.is_none() && page.hidden(ink) {
            Outline::Unseen
        } else if path.is_some() && !ink.strokes() {
            Outline::Heavier
        } else if ink.strokes() {
            let under = path.map_or(drawn.ctm, |path| path.ctm);
            let thick = page.outline_of(doc, ink, under) / drawn.size;
            Outline::Same {
                thick: if thick.is_finite() {
                    thick.clamp(0.0, 1.0)
                } else {
                    0.0
                },
                filled: matches!(ink.mode, 2 | 6),
            }
        } else {
            Outline::None
        };
        let new = Manner {
            run,
            key: self.key(drawn),
            strength: page.strength(ink),
            outline,
            lean,
        };
        // Letters the page draws itself are in many fonts to one family: a
        // word of two of them had two looks, and the word put in its place
        // neither.
        let drawn = self.drawn_font(drawn);
        let same = |known: &Manner| {
            let with = page.seen_in(&page.runs[known.run]);
            let outlined = match (known.outline, new.outline) {
                (
                    Outline::Same { thick, filled },
                    Outline::Same {
                        thick: other,
                        filled: too,
                    },
                ) => {
                    filled == too
                        && near(thick, other, 0.005)
                        && same_colour(page, with.stroke, ink.stroke)
                }
                (known, new) => known == new,
            };
            (known.key == new.key
                || drawn.is_some() && drawn == self.drawn_font(&page.runs[known.run]))
                && near(known.lean, new.lean, 0.02)
                && outlined
                && same_colour(page, with.fill, ink.fill)
                && same_strength(page, (known.run, &known.strength), (run, &new.strength))
        };
        manners.iter().position(same).or_else(|| {
            (manners.len() < MAX_LOOKS).then(|| {
                manners.push(new);
                manners.len() - 1
            })
        })
    }

    /// A text taken as a whole: in what most of its runs are drawn with.
    fn whole(&self, told: &mut Told, held: &Held) -> Option<Group> {
        let runs = self.runs_of(held);
        let of = |run: usize, told: &mut Told| Some((self.manner(told, run)?, 1));
        let manners: Vec<(usize, usize)> = runs.iter().filter_map(|k| of(*k, told)).collect();
        let manner = heaviest(manners.into_iter())?;
        let size = self.page.runs[told.manners[manner].run].size;
        // What is hidden is shown from now on.
        told.manners[manner].outline = match told.manners[manner].outline {
            Outline::Unseen => Outline::None,
            other => other,
        };
        (size.is_finite() && size > 0.5 && size < 2000.0).then_some(Group {
            manner,
            size,
            above: 0.0,
            letters: 1,
        })
    }
}

impl WordLooks {
    /// The face of most of the text, as the file names it.
    pub fn face(&self) -> Option<&OriginalFace> {
        self.font_of(0)?.face.as_ref()
    }

    fn font_of(&self, look: usize) -> Option<&Worded> {
        self.fonts.get(self.worn.get(look)?.font)
    }

    /// The text's fonts that new words can be drawn in, and which of these
    /// each of its fonts is.
    fn own_faces(&self) -> (Vec<Face<'static>>, Vec<usize>) {
        let mut faces = vec![];
        let numbers = (self.fonts.iter())
            .map(|font| {
                faces.extend(font.own.clone().map(|own| Face::Own(Box::new(own))));
                faces.len().saturating_sub(1)
            })
            .collect();
        (faces, numbers)
    }

    /// `text` in the fonts of the document, its character at each place in
    /// the look that `look_at` gives. `None` when the text's fonts do not have
    /// the letters of one of its words.
    pub fn in_own(&self, text: &str, look_at: impl Fn(usize) -> usize) -> Option<Said<'static>> {
        let (faces, number) = self.own_faces();
        let in_one = |worn: &Worn, said: &str, kin: bool| {
            let covers = self.fonts[worn.font].covers(said);
            let own = covers.then(|| self.own_look(worn));
            let look = own.or_else(|| self.beside(worn, said, kin))?;
            Some(Look {
                face: number[look.face],
                ..look
            })
        };
        let word = |worn: &Worn, word: &str| in_one(worn, word, false);
        let letter = |worn: &Worn, letter: &str| in_one(worn, letter, true);
        let (of, looks) = self.words(text, look_at, word, letter)?;
        Some(Said::new(text, |at| of[at], looks, faces))
    }

    /// A word of a look as the text has it: its face is the number of the
    /// text's font.
    fn own_look(&self, worn: &Worn) -> Look {
        Look {
            like: Some(worn.run),
            face: worn.font,
            times: worn.times,
            raised: worn.raised,
            outline: worn.outline,
            lean: worn.lean,
        }
    }

    /// A word of a look whose own font lacks some of its letters, in another
    /// of the text's: one of the same family if there is one, or only such a
    /// one (`kin`), and never one that is bold or leans where the word does
    /// not.
    fn beside(&self, worn: &Worn, word: &str, kin: bool) -> Option<Look> {
        let own = &self.fonts[worn.font];
        let (bold, leans) = (own.bold(), own.leans());
        let (at, font) = (self.fonts.iter().enumerate())
            .filter(|(at, font)| *at != worn.font && font.covers(word))
            .filter(|(_, font)| (bold || !font.bold()) && (leans || !font.leans()))
            .filter(|(_, font)| !kin || font.is_kin_of(own))
            .max_by_key(|(at, font)| {
                let like = (
                    font.is_kin_of(own),
                    font.bold() == bold,
                    font.leans() == leans,
                );
                (like, Reverse(*at))
            })?;
        Some(Look {
            face: at,
            outline: match worn.outline {
                Outline::None if bold && !font.bold() => Outline::Heavier,
                outline => outline,
            },
            lean: if leans && !font.leans() && worn.lean == 0.0 {
                LEANING
            } else {
                worn.lean
            },
            ..self.own_look(worn)
        })
    }

    /// `text` in a font that is given, its character at each place in the
    /// look that `look_at` gives.
    ///
    /// The words that are bold are made heavier in a font that is not, and
    /// those that lean are made to lean in one that is upright. A word keeps
    /// the document's font where the one that is given is its family's in
    /// another weight or slant, and where that one cannot draw it, as a list's
    /// bullet, or is bold or leans while the word does neither, and where the
    /// word is a typewriter's in a text that is not. In the same
    /// one it is written again like the others: a text changed ten times would
    /// carry ten pieces of one font.
    pub fn in_given<'f>(
        &self,
        text: &str,
        look_at: impl Fn(usize) -> usize,
        font: &'f [u8],
    ) -> Result<Said<'f>> {
        let shaper = Shaper::new(font).map_err(|e| Error::Font(e.to_string()))?;
        let facts = warraq_text::fontfile::faces(&mut std::io::Cursor::new(font));
        // Of one that does not say, nothing is made up for.
        let (bold, leans) = match facts.first() {
            Some(facts) => (Some(facts.weight >= BOLD), Some(facts.italic)),
            None => (None, None),
        };
        let families: Vec<String> = (facts.iter().take(1))
            .flat_map(|facts| facts.families.iter().map(|name| family_key(name)))
            .collect();
        let across = |c: &str| {
            shaper
                .shape_line(c)
                .iter()
                .map(|g| g.x_advance)
                .sum::<f32>()
        };
        let even = (across("i") - across("m")).abs() < 2.0;
        let typed: Vec<bool> = self.fonts.iter().map(Worded::typewriter).collect();
        let mostly = self.worn.first().is_some_and(|worn| typed[worn.font]);
        let (own, number) = self.own_faces();
        // One font's bullet is twice another's, and the words beside it stay
        // where they are.
        let a_bullet = |word: &str| {
            let mut letters = word.chars();
            letters.next().is_some_and(is_bullet) && letters.next().is_none()
        };
        let wear = |worn: &Worn, word: &str| {
            let its = &self.fonts[worn.font];
            let heavy = its.bold() || worn.thickened;
            let leaning = its.leans() || worn.lean != 0.0;
            let unlike = (bold == Some(true) && !heavy) || (leans == Some(true) && !leaning);
            let kin = (its.family()).is_some_and(|name| families.contains(&family_key(name)))
                && (bold != Some(its.bold()) || leans != Some(its.leans()));
            let stands_out = typed[worn.font] && !mostly && !even;
            let kept = word.chars().all(needs_no_shaping)
                && !word.trim().is_empty()
                && (kin || unlike || !shaper.covers(word) || a_bullet(word) || stands_out);
            let as_it_was = self.own_look(worn);
            if kept && its.covers(word) {
                return Some(Look {
                    face: 1 + number[worn.font],
                    ..as_it_was
                });
            }
            Some(Look {
                face: 0,
                outline: match worn.outline {
                    Outline::Unseen => Outline::Unseen,
                    outline if !heavy => outline,
                    _ if bold == Some(false) => Outline::Heavier,
                    _ => Outline::None,
                },
                lean: match leans {
                    Some(false) if worn.lean != 0.0 => worn.lean,
                    Some(false) if leaning => LEANING,
                    _ => 0.0,
                },
                ..as_it_was
            })
        };
        let (of, looks) = (self.words(text, look_at, wear, |_, _| None)).unwrap_or_default();
        let face = Face::Given {
            font,
            shaper: Box::new(shaper),
        };
        let faces = std::iter::once(face).chain(own).collect();
        Ok(Said::new(text, |at| of[at], looks, faces))
    }

    /// How each part of `text` is drawn that has no blank in it and one look:
    /// which look each byte has, and the looks there are. One that `word`
    /// gives nothing for is drawn letter by letter, and a blank like the word
    /// before it.
    fn words(
        &self,
        text: &str,
        look_at: impl Fn(usize) -> usize,
        word: impl Fn(&Worn, &str) -> Option<Look>,
        letter: impl Fn(&Worn, &str) -> Option<Look>,
    ) -> Option<(Vec<usize>, Vec<Look>)> {
        let worn_at = |at: usize| {
            Some(look_at(at))
                .filter(|n| *n < self.worn.len())
                .unwrap_or(0)
        };
        let mut of = vec![0; text.len()];
        let mut looks: Vec<Look> = vec![];
        let mut draw = |part: Range<usize>, look: Look| {
            let known = looks.iter().position(|known| *known == look);
            of[part].fill(known.unwrap_or(looks.len()));
            if known.is_none() {
                looks.push(look);
            }
        };
        // What was drawn last, and which of the looks it has.
        let mut last: Option<(usize, Look)> = None;
        let mut chars = text.char_indices().peekable();
        while let Some((from, first)) = chars.next() {
            let (blank, worn) = (first.is_whitespace(), worn_at(from));
            let alike =
                |(at, c): &(usize, char)| c.is_whitespace() == blank && worn_at(*at) == worn;
            let mut to = from + first.len_utf8();
            while let Some((at, c)) = chars.next_if(alike) {
                to = at + c.len_utf8();
            }
            let before = last.filter(|(as_worn, _)| blank && *as_worn == worn);
            let like = self.worn.get(worn)?;
            if let Some(look) =
                (before.map(|(_, look)| look)).or_else(|| word(like, &text[from..to]))
            {
                draw(from..to, look);
                last = Some((worn, look));
                continue;
            }
            for (at, c) in text[from..to].char_indices() {
                let one = from + at..from + at + c.len_utf8();
                let look = letter(like, &text[one.clone()])?;
                draw(one, look);
                last = Some((worn, look));
            }
        }
        Some((of, looks))
    }
}
