//! Signs that come in pairs are read the way they were typed.
//!
//! In an Arabic line an opening mark is drawn as a closing one: «مرحباً» has
//! its « at the right, drawn as ». What a file calls it differs. Chrome and
//! Google Docs write beside the glyph what was typed, InDesign names the glyph
//! itself by what it stands for, Word by what it shows. Turned round whichever
//! it was, every pair of « » in the first two came back inside out, when it
//! was copied, in Word, and on the page itself once any other word of its
//! line was corrected; and so did a bracket whose other half is on the next
//! line (2027-01-01).
use serde_json::json;
use warraq_core::Document;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/corpus/arabic/");
const CHROME: &str = "generated/chrome-ibmplex-bidi-stress.pdf";
const QUOTED: &str = "قال: «مرحباً» ثم غادر.";

fn open(name: &str) -> Document {
    Document::open(std::fs::read(format!("{CORPUS}{name}")).unwrap(), None).unwrap()
}

fn lines(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap().into_iter();
    lines.map(|line| line.text).collect()
}

#[test]
fn quotation_marks_of_every_writer_are_read_as_typed() {
    for (file, page, said) in [
        (CHROME, 0, "«مرحباً»"),
        (
            "realworld/D_gdocs_wmf_rapid_funds_guide_ar_skia_m97.pdf",
            1,
            "«منظمة خيرية مسجلة في سجل دولتي.»",
        ),
        (
            "realworld/B_wmf_welcome_to_wikipedia_arabic_indesign_cs5_p1-5.pdf",
            4,
            "«ادخل / أنشئ حسابا»",
        ),
    ] {
        let read = lines(&open(file), page);
        let marked: Vec<&String> = read.iter().filter(|l| l.contains(['«', '»'])).collect();
        assert!(
            read.iter().any(|line| line.contains(said)),
            "{file}: {said} is in none of {marked:#?}"
        );
    }
}

/// A word corrected beside them leaves the marks on the page as they were:
/// drawn from what was read, the line looks as it does drawn from what was
/// typed.
#[test]
fn a_correction_leaves_the_marks_as_they_were() {
    let doc = open(CHROME);
    let texts = doc.paragraphs(0).unwrap();
    let at = texts.iter().position(|t| t.text.contains("مرحباً"));
    let at = at.expect("the sentence is a text of its own");
    let corrected = |line: &str| {
        let mut doc = open(CHROME);
        let text = line.replace("غادر", "عاد");
        let args = json!({"page": 0, "para": at, "text": text}).to_string();
        doc.call("text.replace", &args, vec![AMIRI.to_vec()])
            .unwrap();
        doc.render_page(0, 2.0).unwrap().rgba
    };
    assert!(
        corrected(&texts[at].text) == corrected(QUOTED),
        "corrected from {:?}",
        texts[at].text
    );
}
