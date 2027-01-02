//! The tables of a page saved from a website: a corrected number stands as
//! tall as the one it was, and a heading the browser made bold itself is bold
//! to PDF to Word and Excel too.
use serde_json::{json, Value};
use warraq_core::Document;

const CAIRO: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Cairo-Variable.ttf");
const INTER: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Inter-Variable.ttf");

fn page() -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    let bytes = std::fs::read(format!("{root}/edit/web-table.pdf")).unwrap();
    Document::open(bytes, None).unwrap()
}

/// The page's texts that say `said`, from left to right, and how tall the
/// tallest letter of each is.
fn tall(doc: &Document, said: &str) -> Vec<(usize, f32)> {
    let inks: Vec<_> = doc.line_inks(0).unwrap().into_iter().flatten().collect();
    let texts = doc.paragraphs(0).unwrap();
    let mut with: Vec<usize> = (0..texts.len())
        .filter(|k| texts[*k].text == said)
        .collect();
    with.sort_by(|a, b| texts[*a].bbox.0.total_cmp(&texts[*b].bbox.0));
    let height = |k: &usize| {
        let (x, y, w, h) = texts[*k].bbox;
        let own = (inks.iter()).filter(|i| {
            i.place
                .is_some_and(|(px, py)| px > x && px < x + w && py > y && py < y + h)
        });
        let tall = own.map(|i| i.ink[3] - i.ink[1]);
        (*k, tall.fold(0.0, f32::max))
    };
    with.iter().map(height).collect()
}

/// Writes `new` in place of the `nth` text from the left that says `old`, in
/// a font the app carries, and gives how tall it was and is.
fn corrected(old: &str, nth: usize, new: &str, font: &[u8]) -> (f32, f32) {
    let mut doc = page();
    let (text, was) = tall(&doc, old)[nth];
    let args = json!({"page": 0, "para": text, "text": new}).to_string();
    doc.call("text.replace", &args, vec![font.to_vec()])
        .unwrap();
    let is = tall(&doc, new);
    assert_eq!(is.len(), 1, "{new:?} once on the page");
    (was, is[0].1)
}

#[test]
fn a_corrected_number_is_as_tall_as_it_was() {
    // Liberation Sans (as wide as Arial), then Carlito (as Calibri).
    for column in 0..2 {
        for (old, new) in [
            ("3,400.00", "3,450.00"),
            ("3,400.00", "77"),
            ("12", "77"),
            ("12", "13"),
            ("1,200.00", "1,111.11"),
            ("24", "340"),
        ] {
            let (was, is) = corrected(old, column, new, INTER);
            let off = is / was - 1.0;
            assert!(off.abs() < 0.03, "{column} {old} {new}: {was} to {is}");
        }
    }
}

#[test]
fn so_is_one_in_arabic_figures() {
    for (old, new) in [("١٬٢٠٠", "١٬٣٠٠"), ("٣٤", "٤٣")] {
        let (was, is) = corrected(old, 0, new, CAIRO);
        let off = is / was - 1.0;
        assert!(off.abs() < 0.05, "{old} {new}: {was} to {is}");
    }
}

#[test]
fn a_heading_the_browser_made_bold_is_bold_in_word() {
    let mut doc = page();
    let reply = doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap();
    let said: Value = serde_json::from_str(&reply.json).unwrap();
    let mut bold = vec![];
    for line in said["lines"].as_array().unwrap() {
        let weight = |of: &Value| of["font"]["weight"].as_u64().unwrap();
        let runs = line["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 1, "{line}");
        assert_eq!(weight(line), weight(&runs[0]), "{line}");
        if weight(line) >= 600 {
            bold.push(line["text"].as_str().unwrap());
        }
    }
    bold.sort_unstable();
    assert_eq!(bold, ["Cost", "Price", "السعر", "الصنف"]);
}

/// A browser writes the edge of outlined letters over them, in a font of its
/// own that has their font's name: no letter is bold or red for it.
#[test]
fn a_word_that_is_outlined_is_set_as_its_letters_are() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    let bytes = std::fs::read(format!("{root}/edit/outlined-text.pdf")).unwrap();
    let mut doc = Document::open(bytes, None).unwrap();
    let reply = doc.call("export.lines", r#"{"page":0}"#, vec![]).unwrap();
    let said: Value = serde_json::from_str(&reply.json).unwrap();
    let lines = said["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 9);
    for line in lines {
        let runs = line["runs"].as_array().unwrap();
        // Plain, outlined, bold, outlined.
        let weights: Vec<_> = (runs.iter())
            .map(|r| r["font"]["weight"].as_u64().unwrap())
            .collect();
        assert_eq!(weights, [400, 400, 700, 400], "{line}");
        assert!(runs.iter().all(|r| r["color"] == "000000"), "{line}");
        // The edge's own colour is said beside the letters' (row L198).
        let edges: Vec<_> = runs.iter().map(|r| r["outline"].as_str()).collect();
        assert_eq!(
            edges,
            [None, Some("CC0000"), None, Some("CC0000")],
            "{line}"
        );
    }
}
