//! Bold words in a variable font, as LibreOffice prints them: letters it draws
//! itself, under the name of the regular weight, and nothing that says how
//! bold they are. They turned plain when their line was corrected (row L130).
//! `tests/fixtures/edit/drawn-bold.pdf` has such words.
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};

const CAIRO: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Cairo-Variable.ttf");

fn page() -> Document {
    open("drawn-bold")
}

fn open(name: &str) -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    let bytes = std::fs::read(format!("{root}/edit/{name}.pdf")).unwrap();
    Document::open(bytes, None).unwrap()
}

/// What is bold on a page, as Word export has it: part by part, as read.
fn bold(doc: &mut Document, page: usize) -> Vec<String> {
    let args = json!({"page": page}).to_string();
    let reply = doc.call("export.lines", &args, vec![]).unwrap();
    let said: Value = serde_json::from_str(&reply.json).unwrap();
    let mut out = vec![];
    for line in said["lines"].as_array().unwrap() {
        let text: Vec<u16> = line["text"].as_str().unwrap().encode_utf16().collect();
        for run in line["runs"].as_array().unwrap() {
            if run["font"]["weight"].as_u64().unwrap_or_default() >= 600 {
                let at = |key: &str| run[key].as_u64().unwrap() as usize;
                let part = String::from_utf16(&text[at("from")..at("to")]).unwrap();
                out.push(part.trim().to_string());
            }
        }
    }
    out
}

/// Writes `new` in place of `old`, as the app does: in the page's own fonts,
/// or in the one it carries.
fn correct(doc: &mut Document, page: usize, old: &str, new: &str) {
    let texts = doc.paragraphs(page).unwrap();
    let at = texts.iter().position(|t| t.text.contains(old)).unwrap();
    let text = texts[at].text.replace(old, new);
    let args = json!({"page": page, "para": at, "text": text}).to_string();
    match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![CAIRO.to_vec()]),
        reply => reply,
    }
    .unwrap();
}

#[test]
fn bold_that_is_drawn_is_read_as_bold() {
    let mut doc = page();
    assert_eq!(bold(&mut doc, 0), ["Monday morning", "الاثنين صباحا"]);
    // With no plain letter of its family to compare it with.
    assert_eq!(bold(&mut doc, 1), ["محضر اجتماع الإدارة"]);
}

#[test]
fn bold_that_is_drawn_stays_bold_when_its_line_is_corrected() {
    let mut doc = page();
    correct(&mut doc, 0, "large", "small");
    correct(&mut doc, 0, "القاعة", "الصالة");
    assert_eq!(bold(&mut doc, 0), ["Monday morning", "الاثنين صباحا"]);
    correct(&mut doc, 0, "Monday", "Sunday");
    correct(&mut doc, 0, "الاثنين", "الأحد");
    assert_eq!(bold(&mut doc, 0), ["Sunday morning", "الأحد صباحا"]);
    correct(&mut doc, 1, "الإدارة", "المالية");
    assert_eq!(bold(&mut doc, 1), ["محضر اجتماع المالية"]);
}

/// A chart of matplotlib has letters the page draws itself too, each font under
/// the name of its own face. Every plain word was read as bold, as the font was
/// taken for another of its name, which a browser makes bold from (row L165).
#[test]
fn letters_drawn_under_the_name_of_their_own_face_are_as_bold_as_it_says() {
    let mut doc = open("drawn-named");
    let titles = [
        "Quarterly sales by branch in thousands",
        "Figures are checked by the finance office",
    ];
    assert_eq!(bold(&mut doc, 0), titles);
}

/// Each weight is a font of its own there, and all have one name: the light
/// words took the bold of the others away (row L167).
#[test]
fn bold_is_bold_beside_another_weight_of_its_font() {
    let mut doc = open("drawn-weights");
    assert_eq!(bold(&mut doc, 0), ["Monday morning"]);
    correct(&mut doc, 0, "meeting", "session");
    assert_eq!(bold(&mut doc, 0), ["Monday morning"]);
    correct(&mut doc, 0, "Monday", "Sunday");
    assert_eq!(bold(&mut doc, 0), ["Sunday morning"]);
}
