//! Tables without lines set close under one another: taken together they line
//! up in nothing, and then the words of a column were one text to Edit.
//! Correcting one of them drew those under it up into its row.
use serde_json::{json, Value};
use warraq_core::Document;

const CAIRO: &[u8] = include_bytes!("../../../../packages/ui/public/fonts/Cairo-Variable.ttf");
const CITY: [&str; 5] = ["المدينة", "الرياض", "جدة", "الدمام", "أبها"];
const ROLE: [&str; 5] = [
    "الوظيفة",
    "مدير المشروع",
    "محاسب",
    "مهندس موقع",
    "مشرف السلامة",
];
const DEPT: [&str; 5] = ["القسم", "المالية", "الصيانة", "المبيعات", "الموارد البشرية"];
const WORK: [&str; 5] = [
    "العمل",
    "تسليم المفاتيح للمستأجر",
    "مراجعة عقود الصيانة",
    "تجديد رخصة البلدية",
    "فحص المصاعد السنوي",
];
const NAME: [&str; 5] = ["City", "Riyadh", "Jeddah", "Dammam", "Abha"];

/// The columns of each page's tables, without the headings of those that
/// have none.
fn pages() -> [Vec<Vec<&'static [&'static str]>>; 3] {
    [
        vec![
            vec![&CITY, &ROLE],
            vec![&WORK, &DEPT],
            vec![&ROLE, &DEPT, &CITY],
        ],
        vec![vec![&WORK[1..], &DEPT[1..]], vec![&ROLE, &DEPT, &CITY]],
        vec![
            vec![&WORK[1..], &DEPT[1..]],
            vec![&NAME[1..], &CITY[1..]],
            vec![&DEPT[1..], &WORK[1..]],
        ],
    ]
}

fn sample() -> Document {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    let bytes = std::fs::read(format!("{root}/edit/close-tables.pdf")).unwrap();
    Document::open(bytes, None).unwrap()
}

/// What each text of a page says and where it stands, in points.
fn texts(doc: &Document, page: usize) -> Vec<(String, i32, i32)> {
    let texts = doc.paragraphs(page).unwrap();
    let place = |x: f32| (x * 2.0).round() as i32;
    (texts.iter())
        .map(|t| (t.text.clone(), place(t.bbox.0 + t.bbox.2), place(t.bbox.1)))
        .collect()
}

#[test]
fn each_cell_is_a_text_of_its_own() {
    let doc = sample();
    for (page, tables) in pages().iter().enumerate() {
        let mut cells: Vec<&str> = tables
            .iter()
            .flatten()
            .copied()
            .flatten()
            .copied()
            .collect();
        let found = texts(&doc, page);
        let mut found: Vec<&str> = found.iter().map(|t| t.0.as_str()).collect();
        cells.sort_unstable();
        found.sort_unstable();
        assert_eq!(found, cells, "page {page}");
    }
}

#[test]
fn a_corrected_cell_leaves_the_others_where_they_are() {
    for page in 0..3 {
        let was = texts(&sample(), page);
        for at in 0..was.len() {
            let mut doc = sample();
            // Longer and shorter by turns.
            let new = if at % 2 == 0 {
                "مكتب جديد"
            } else {
                "حي"
            };
            let args = json!({"page": page, "para": at, "text": new}).to_string();
            doc.call("text.replace", &args, vec![CAIRO.to_vec()])
                .unwrap();
            let is = texts(&doc, page);
            let gone: Vec<_> = was.iter().filter(|t| !is.contains(t)).collect();
            assert_eq!(gone, [&was[at]], "page {page}");
        }
    }
}

#[test]
fn and_to_word_and_excel_each_is_a_table() {
    let mut doc = sample();
    for page in [0, 2] {
        let args = json!({"page": page}).to_string();
        let reply = doc.call("export.tables", &args, vec![]).unwrap();
        let said: Value = serde_json::from_str(&reply.json).unwrap();
        let sizes: Vec<(usize, usize)> = (said["items"].as_array().unwrap().iter())
            .map(|item| match item["kind"] == "table" {
                true => (
                    item["rows"].as_array().unwrap().len(),
                    item["widths"].as_array().unwrap().len(),
                ),
                false => (0, 0),
            })
            .collect();
        let tables = &pages()[page];
        let meant: Vec<_> = tables.iter().map(|t| (t[0].len(), t.len())).collect();
        assert_eq!(sizes, meant, "page {page}");
    }
}
