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

/// A page that was scanned and read here. An amount in brackets, alone in its
/// column, is now and then recognised with both of them turned, `)1,100(`, and
/// that is what stands under the picture. Right about what they hold they are
/// one pair, and it is inside out, whatever the other pairs of the page are.
#[test]
fn an_amount_in_brackets_on_a_scanned_page_has_them_the_right_way_round() {
    let rows = [
        (")1,100(", "متفرقات"),
        ("(1,250.00)", "إيجار المكتب"),
        ("(450)", "فاتورة الماء (يناير)"),
        (")45(", "هاتف"),
        ("(120)", "رسوم الصيانة"),
        ("نقلا عن) الفرع (الرئيسي", ""),
    ];
    let mut words = vec![];
    for (k, (amount, label)) in rows.into_iter().enumerate() {
        let top = 60.0 + 40.0 * k as f32;
        let mut put = |text: &str, right: f32| {
            let mut x = right;
            for word in text.split_whitespace() {
                let wide = 9.0 * word.chars().count() as f32;
                let at = [x - wide, top, x, top + 16.0];
                words.push(json!({"text": word, "bbox": at}));
                x -= wide + 6.0;
            }
        };
        put(label, 540.0);
        put(amount, if label.is_empty() { 540.0 } else { 220.0 });
    }
    let mut blank = open(CHROME);
    let page = json!({"at": 0, "like": 0}).to_string();
    blank.call("pages.insert_blank", &page, vec![]).unwrap();
    let files = vec![blank.save().unwrap(), AMIRI.to_vec()];
    let args = json!({"pages": [{"index": 0, "words": words}]}).to_string();
    let read = warraq_core::call_static("ocr.add_text_layer", &args, files).unwrap();
    let doc = Document::open(read.blobs[0].clone(), None).unwrap();
    assert_eq!(
        lines(&doc, 0),
        [
            "متفرقات (1,100)",
            "إيجار المكتب (1,250.00)",
            "فاتورة الماء (يناير) (450)",
            "هاتف (45)",
            "رسوم الصيانة (120)",
            // The end of one and the start of another stay.
            "نقلا عن) الفرع (الرئيسي",
        ]
    );
}
