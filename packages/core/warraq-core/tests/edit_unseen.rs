//! Words that are seen as something else, with the words themselves unseen
//! over it, are still seen once they are corrected.
//!
//! Where a font has no bold or slanted face, Google Docs and older Chrome
//! fill the letters' outlines, and write the words over them in no strength
//! (`/ca 0`), to be found and copied. A title with a colour that runs through
//! its letters is written so by Chrome today, its colours painted through a
//! mask of the letters. Edit wrote the new words as the unseen ones were: they
//! were saved, and nobody could see them (2027-01-01).
use serde_json::json;
use warraq_core::{CoreError, Document};
use warraq_render::Bitmap;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const CAIRO: &[u8] = include_bytes!("../../../../tests/fonts/Cairo-Variable.ttf");
const INTER: &[u8] = include_bytes!("../../../../tests/fonts/Inter-Variable.ttf");
/// Pixels to a point.
const PX: f32 = 2.0;

type Colour = [u8; 3];
/// Left, top, right and foot, in points.
type Area = [f32; 4];
const WHITE: Colour = [255; 3];

const SHAPES: &str = "fixtures/edit/words-as-shapes.pdf";
const TITLES: &str = "fixtures/edit/gradient-titles.pdf";
const GUIDE: &str = "corpus/arabic/realworld/D_gdocs_wmf_rapid_funds_guide_ar_skia_m97.pdf";

fn open(name: &str) -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests");
    Document::open(std::fs::read(format!("{root}/{name}")).unwrap(), None).unwrap()
}

/// The text of a page that reads `said`: its number and its box.
fn find(doc: &Document, page: usize, said: &str) -> (usize, Area) {
    let texts = doc.paragraphs(page).unwrap();
    let is = |t: &warraq_text::Paragraph| t.text.replace('\n', " ") == said;
    let at = texts.iter().position(is);
    let at = at.unwrap_or_else(|| {
        let all: Vec<&str> = texts.iter().map(|t| t.text.as_str()).collect();
        panic!("{said:?} is not among {all:#?}")
    });
    let (x, y, w, h) = texts[at].bbox;
    (at, [x, y, x + w, y + h])
}

/// Writes `new` in place of the text that reads `old`, in its own font where
/// that can and else in `font`; the box of what is there then.
fn correct(doc: &mut Document, page: usize, (old, new): (&str, &str), font: &[u8]) -> Area {
    let (at, _) = find(doc, page, old);
    let args = json!({"page": page, "para": at, "text": new}).to_string();
    match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![font.to_vec()]),
        reply => reply,
    }
    .unwrap();
    find(doc, page, new).1
}

/// The page as it is drawn.
struct Drawn(Bitmap);

impl Drawn {
    fn of(doc: &Document, page: usize) -> Drawn {
        Drawn(doc.look_at_page(page, PX).unwrap())
    }

    /// The colours of an area, and where each is.
    fn colours(&self, [x0, y0, x1, y1]: Area) -> Vec<Colour> {
        let (width, height) = (self.0.width as usize, self.0.height as usize);
        let along = |from: f32, to: f32, most: usize| {
            (from * PX).max(0.0) as usize..((to * PX) as usize).min(most)
        };
        let places = along(y0, y1, height).flat_map(|y| along(x0, x1, width).map(move |x| (x, y)));
        let at = |(x, y)| [0, 1, 2].map(|c| self.0.rgba[4 * (y * width + x) + c]);
        places.map(at).collect()
    }

    /// How many pixels of an area are nearer to a colour than `by`.
    fn count(&self, area: Area, of: Colour, by: i32) -> usize {
        let near = |c: &Colour| apart(*c, of) < by;
        self.colours(area).iter().filter(|c| near(c)).count()
    }

    /// From where to where across an area there is something of a colour.
    fn reach(&self, area: Area, of: Colour, by: i32) -> Option<(f32, f32)> {
        let columns = ((area[2] - area[0]) * PX) as usize;
        let is = |k: &usize| {
            let x = area[0] + *k as f32 / PX;
            self.count([x, area[1], x + 1.0 / PX, area[3]], of, by) > 0
        };
        let at = |k: usize| area[0] + k as f32 / PX;
        Some((at((0..columns).find(is)?), at((0..columns).rev().find(is)?)))
    }

    /// How much ink there is on paper of one colour, in full pixels.
    fn ink(&self, area: Area, paper: Colour) -> f32 {
        let dark = |c: &Colour| apart(*c, paper) as f32 / (3.0 * 255.0);
        self.colours(area).iter().map(dark).sum()
    }
}

fn apart(a: Colour, b: Colour) -> i32 {
    (0..3).map(|c| i32::from(a[c].abs_diff(b[c]))).sum()
}

fn grown([x0, y0, x1, y1]: Area, by: f32) -> Area {
    [x0 - by, y0 - by, x1 + by, y1 + by]
}

/// How many pixels of two pages differ outside some areas.
fn changed(a: &Drawn, b: &Drawn, but: &[Area]) -> usize {
    let width = a.0.width as usize;
    let differs =
        |k: &usize| (0..3).any(|c| a.0.rgba[4 * k + c].abs_diff(b.0.rgba[4 * k + c]) > 24);
    let within = |k: &usize| {
        let (x, y) = ((k % width) as f32 / PX, (k / width) as f32 / PX);
        but.iter()
            .any(|[x0, y0, x1, y1]| (*x0..*x1).contains(&x) && (*y0..*y1).contains(&y))
    };
    (0..width * a.0.height as usize)
        .filter(|k| differs(k) && !within(k))
        .count()
}

/// Between two numbers, of what something was before.
fn about(now: f32, was: f32, share: std::ops::RangeInclusive<f32>) -> bool {
    was > 0.0 && share.contains(&(now / was))
}

/// The words of a whole line that is drawn so, each corrected by a word: they
/// are there, in the colour they had, as heavy, and the old ones are not.
#[test]
fn words_drawn_as_shapes_are_seen_after_a_correction() {
    for (old, new) in [
        (
            "Quarterly report for the board",
            "Quarterly report for our board",
        ),
        ("Kept for seven years", "Kept for eight years"),
    ] {
        let mut doc = open(SHAPES);
        let was = Drawn::of(&doc, 0);
        let (_, old_area) = find(&doc, 0, old);
        let area = correct(&mut doc, 0, (old, new), AMIRI);
        let now = Drawn::of(&doc, 0);
        let all = [grown(old_area, 4.0), grown(area, 4.0)];
        let (ink_was, ink) = (was.ink(all[0], WHITE), now.ink(all[1], WHITE));
        assert!(
            about(ink, ink_was, 0.8..=1.15),
            "{new:?}: {ink} of {ink_was}"
        );
        assert_eq!(changed(&was, &now, &all), 0, "{new:?} and nothing else");
        // Blue words are blue.
        if old.starts_with("Quarterly") {
            let blue = [0, 51, 102];
            let (had, has) = (was.count(all[0], blue, 60), now.count(all[1], blue, 60));
            assert!(about(has as f32, had as f32, 0.7..=1.3), "{has} of {had}");
        }
    }
}

/// A plain word of a line with such words in it is corrected to a longer one:
/// those before it stay as they were, heavy, and the red one after it goes on
/// with the line.
#[test]
fn a_line_with_such_words_keeps_them_when_a_plain_one_is_corrected() {
    let old = "The first payment was made on 3 May and the rest is overdue since then.";
    let new = old.replace("3 May", "23 September");
    let mut doc = open(SHAPES);
    let was = Drawn::of(&doc, 0);
    let (_, line) = find(&doc, 0, old);
    let area = correct(&mut doc, 0, (old, &new), AMIRI);
    let now = Drawn::of(&doc, 0);
    let all = [grown(line, 4.0), grown(area, 4.0)];
    let longer = area[2] - line[2];
    assert!(longer > 30.0, "{longer} longer");
    assert_eq!(changed(&was, &now, &all), 0, "nothing else changes");
    let red = [186, 0, 0];
    let (had, has) = (was.reach(all[0], red, 90), now.reach(all[1], red, 90));
    let (had, has) = (had.unwrap(), has.unwrap());
    assert!(
        (has.0 - had.0 - longer).abs() < 2.0,
        "red from {has:?}, {had:?} before"
    );
    assert!(
        (has.1 - had.1 - longer).abs() < 2.0,
        "red to {has:?}, {had:?} before"
    );
    // "first payment", with what stands beside it on the line.
    let heavy = [line[0] + 16.0, line[1] - 2.0, line[0] + 80.0, line[3] + 2.0];
    let (had, has) = (was.ink(heavy, WHITE), now.ink(heavy, WHITE));
    assert!(about(has, had, 0.85..=1.15), "{has} of {had}");
}

/// Moved, made larger and deleted, the shapes go with their words.
#[test]
fn a_shape_goes_where_its_words_go() {
    let said = "Kept for seven years";
    let mut doc = open(SHAPES);
    let was = Drawn::of(&doc, 0);
    let (at, old) = find(&doc, 0, said);
    let old_ink = was.ink(grown(old, 4.0), WHITE);

    let args = json!({"page": 0, "para": at, "by": [60.0, 200.0]}).to_string();
    doc.call("text.move", &args, vec![]).unwrap();
    let now = Drawn::of(&doc, 0);
    let (at, moved) = find(&doc, 0, said);
    assert!((moved[1] - old[1] - 200.0).abs() < 0.5, "{moved:?}");
    assert_eq!(
        now.ink(grown(old, 4.0), WHITE),
        0.0,
        "nothing is left behind"
    );
    let ink = now.ink(grown(moved, 4.0), WHITE);
    assert!(about(ink, old_ink, 0.97..=1.03), "{ink} of {old_ink}");
    assert_eq!(
        changed(&was, &now, &[grown(old, 4.0), grown(moved, 4.0)]),
        0
    );

    let args = json!({"page": 0, "para": at, "factor": 1.5}).to_string();
    doc.call("text.scale", &args, vec![]).unwrap();
    let larger = Drawn::of(&doc, 0);
    let (at, grown_to) = find(&doc, 0, said);
    let ink = larger.ink(grown(grown_to, 6.0), WHITE);
    assert!(
        about(ink, old_ink, 2.1..=2.4),
        "{ink} of {old_ink}, 1.5 as large"
    );

    let args = json!({"page": 0, "para": at}).to_string();
    doc.call("text.delete", &args, vec![]).unwrap();
    let gone = Drawn::of(&doc, 0);
    assert_eq!(gone.ink(grown(grown_to, 6.0), WHITE), 0.0, "and is deleted");
    assert_eq!(changed(&was, &gone, &[grown(old, 4.0)]), 0);
}

/// What such words stand on stays as it is, where the new ones are and where
/// the old ones were: nothing is painted over them.
#[test]
fn what_is_behind_such_words_is_seen_where_they_were() {
    let mut doc = open(SHAPES);
    let was = Drawn::of(&doc, 0);
    let (old, new) = ("A heading on stripes", "A heading");
    let (_, before) = find(&doc, 0, old);
    let after = correct(&mut doc, 0, (old, new), AMIRI);
    let now = Drawn::of(&doc, 0);
    let dark = |page: &Drawn, area: Area| page.count(area, [33; 3], 150) as f32;
    let tail = [after[2] + 3.0, before[1], before[2], before[3]];
    assert!(dark(&was, tail) > 100.0, "{}", dark(&was, tail));
    assert_eq!(dark(&now, tail), 0.0, "of the old words");
    let (had, has) = (dark(&was, after), dark(&now, after));
    assert!(about(has, had, 0.75..=1.2), "{has} of {had}");
    let stripes = |page: &Drawn, area: Area| -> usize {
        let of = [[191, 217, 255], [255, 217, 191]];
        of.iter().map(|stripe| page.count(area, *stripe, 30)).sum()
    };
    let all = (((tail[2] - tail[0]) * PX) as usize) * (((tail[3] - tail[1]) * PX) as usize);
    let bare = stripes(&now, tail);
    assert!(bare as f32 > 0.85 * all as f32, "{bare} of {all}");
    let all = [grown(before, 3.0), grown(after, 3.0)];
    assert_eq!(changed(&was, &now, &all), 0);
}

/// Words whose shape cannot be told to be theirs, as it is drawn long before
/// them or is that of other words too, are taken for a picture's: what was
/// there is covered, and the new ones have its colour.
#[test]
fn words_whose_shape_is_not_known_are_seen_after_a_correction() {
    for (old, new, colour) in [
        (
            "Drawn before all else",
            "Drawn before the rest",
            [0, 51, 102],
        ),
        ("Amount", "Quantity", [33, 33, 33]),
    ] {
        let mut doc = open(SHAPES);
        let was = Drawn::of(&doc, 1);
        let (_, before) = find(&doc, 1, old);
        let after = correct(&mut doc, 1, (old, new), AMIRI);
        let now = Drawn::of(&doc, 1);
        let all = [grown(before, 4.0), grown(after, 4.0)];
        let (had, has) = (was.count(all[0], colour, 60), now.count(all[1], colour, 60));
        assert!(has as f32 > 0.4 * had as f32, "{new:?}: {has} of {had}");
        // The old ones are not under the new.
        let (had, has) = (was.ink(all[0], WHITE), now.ink(all[1], WHITE));
        assert!(about(has, had, 0.5..=1.5), "{new:?}: {has} of {had}");
        assert_eq!(changed(&was, &now, &all), 0, "{new:?} and nothing else");
    }
}

/// Letters that are only outlined are so after a correction.
#[test]
fn hollow_letters_stay_hollow() {
    let (old, new) = ("Hollow words", "Hollow wards");
    let mut doc = open(SHAPES);
    let was = Drawn::of(&doc, 1);
    let (_, before) = find(&doc, 1, old);
    let after = correct(&mut doc, 1, (old, new), AMIRI);
    let now = Drawn::of(&doc, 1);
    let all = [grown(before, 4.0), grown(after, 4.0)];
    let (had, has) = (was.ink(all[0], WHITE), now.ink(all[1], WHITE));
    assert!(about(has, had, 0.9..=1.1), "{has} of {had}");
    assert_eq!(changed(&was, &now, &all), 0, "nothing else changes");
}

/// A guide made with Google Docs, its slanted words drawn so: one on its first
/// page, and a paragraph of two lines over a plain one on its twenty-first.
#[test]
fn slanted_words_of_google_docs_are_seen_after_a_correction() {
    for (page, part, from, to) in [
        (0, "500 محرف.", "500", "600"),
        (20, "الذي سينهض به", "قائمة", "لائحة"),
    ] {
        let mut doc = open(GUIDE);
        let was = Drawn::of(&doc, page);
        let texts = doc.paragraphs(page).unwrap();
        let old = texts.iter().find(|t| t.text.contains(part)).unwrap();
        let old = old.text.replace('\n', " ");
        let new = old.replacen(from, to, 1);
        let (_, before) = find(&doc, page, &old);
        let after = correct(&mut doc, page, (&old, &new), AMIRI);
        let now = Drawn::of(&doc, page);
        let all = [grown(before, 4.0), grown(after, 4.0)];
        let (had, has) = (was.ink(all[0], WHITE), now.ink(all[1], WHITE));
        assert!(about(has, had, 0.75..=1.25), "page {page}: {has} of {had}");
        assert_eq!(
            changed(&was, &now, &all),
            0,
            "page {page}: nothing else changes"
        );
    }
}

/// The left and right thirds of what is not the paper's colour in an area, as
/// the middle of their colours.
fn ends(page: &Drawn, [x0, y0, x1, y1]: Area, paper: Colour) -> [Colour; 2] {
    let third = (x1 - x0) / 3.0;
    [[x0, y0, x0 + third, y1], [x1 - third, y0, x1, y1]].map(|area| {
        let mut ink: Vec<Colour> = page.colours(area);
        ink.sort_by_key(|c| std::cmp::Reverse(apart(*c, paper)));
        ink.truncate(ink.len() / 20);
        [0, 1, 2].map(|c| {
            (ink.iter().map(|p| usize::from(p[c])).sum::<usize>() / ink.len().max(1)) as u8
        })
    })
}

/// A title whose letters run from one colour to another does so after a
/// correction, in Latin and in Arabic, and on a band that is dark.
#[test]
fn a_title_with_running_colours_keeps_them() {
    for (old, new, font) in [
        ("Grow with confidence", "Grew with confidence", INTER),
        ("تقرير الأداء السنوي", "تقرير الأداء الشهري", CAIRO),
        ("Annual review", "Annual preview", INTER),
    ] {
        let mut doc = open(TITLES);
        let was = Drawn::of(&doc, 0);
        let (_, before) = find(&doc, 0, old);
        let paper = was.colours([before[0] - 2.0, before[1], before[0] - 1.0, before[1] + 1.0])[0];
        let after = correct(&mut doc, 0, (old, new), font);
        let now = Drawn::of(&doc, 0);
        // The dots under the last letter of the Arabic one reach under its box.
        let all = [grown(before, 6.0), grown(after, 6.0)];
        assert_eq!(changed(&was, &now, &all), 0, "{new:?} and nothing else");
        for (had, has) in ends(&was, before, paper)
            .iter()
            .zip(ends(&now, after, paper))
        {
            assert!(apart(*had, has) < 90, "{new:?}: {has:?} where {had:?} was");
        }
        let (had, has) = (was.ink(all[0], paper), now.ink(all[1], paper));
        assert!(about(has, had, 0.75..=1.3), "{new:?}: {has} of {had}");
    }
}

/// Such a title goes where it is moved to, with its colours, and when it is
/// deleted nothing of it is left.
#[test]
fn a_title_with_running_colours_can_be_moved_and_deleted() {
    let said = "Grow with confidence";
    let mut doc = open(TITLES);
    let was = Drawn::of(&doc, 0);
    let (at, old) = find(&doc, 0, said);
    let args = json!({"page": 0, "para": at, "by": [10.0, 275.0]}).to_string();
    doc.call("text.move", &args, vec![]).unwrap();
    let now = Drawn::of(&doc, 0);
    let (at, moved) = find(&doc, 0, said);
    assert_eq!(
        now.ink(grown(old, 4.0), WHITE),
        0.0,
        "nothing is left behind"
    );
    let (had, has) = (
        was.ink(grown(old, 4.0), WHITE),
        now.ink(grown(moved, 4.0), WHITE),
    );
    assert!(about(has, had, 0.97..=1.03), "{has} of {had}");
    for (had, has) in ends(&was, old, WHITE).iter().zip(ends(&now, moved, WHITE)) {
        assert!(apart(*had, has) < 30, "{has:?} where {had:?} was");
    }
    let args = json!({"page": 0, "para": at}).to_string();
    doc.call("text.delete", &args, vec![]).unwrap();
    let gone = Drawn::of(&doc, 0);
    assert_eq!(gone.ink(grown(moved, 4.0), WHITE), 0.0);
    assert_eq!(changed(&was, &gone, &[grown(old, 4.0)]), 0);
}
