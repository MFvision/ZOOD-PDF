//! A redacted word is gone with its dots, and only that word. Programs that
//! draw a letter and its dots apart (Chrome in Noto Naskh, Google Docs) draw
//! the dots before their letter as often as after it, from a point that may
//! lie well under the line, and Chrome writes variable fonts such as Cairo as
//! drawings of their own (Type 3). Redacting a word left its dots, or its
//! first letter, on the page, and took dots out of the line above
//! (2027-01-01).
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

/// Each file, and words of its first page.
const WORDS: [(&str, &[&str]); 7] = [
    // A slide from an AI tool, its cards behind soft masks two forms deep: two
    // of the three titles stayed in the file under their black boxes.
    (
        "fixtures/present/ai-slides.pdf",
        &["Revenue", "Team", "Growth"],
    ),
    (
        "corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf",
        &["الفصل", "المشكلة", "أشكال"],
    ),
    (
        "corpus/arabic/generated/chrome-variablefont-type3-notonaskh-justified.pdf",
        &["الفصل", "المشكلة", "أشكال", "ويكتب"],
    ),
    (
        "corpus/arabic/generated/chrome-cairo-mixed-invoice.pdf",
        &["السعر"],
    ),
    (
        "corpus/arabic/realworld/D_gdocs_wmf_rapid_funds_guide_ar_skia_m97.pdf",
        &["أثناء", "مستعينين", "رئيسية"],
    ),
    // Words that climb: their first letters stood over the mark.
    (
        "corpus/arabic/generated/chrome-nastaliq-urdu-prose.pdf",
        &["ستمبر", "روپے", "تیار", "لکھا"],
    ),
    // Names looked for without their ال: in Amiri the first letter of some is
    // drawn under the ل, and stayed. Printed by Chrome in the bundled Amiri.
    (
        "fixtures/redact/names-after-al-amiri.pdf",
        &[
            "حداد",
            "خالد",
            "جابر",
            "محمد",
            "مجيد",
            "هلال",
            "حميد",
            "جمال",
            "خليل",
            "يوسف",
            "نجار",
            "تميم",
            "بكري",
            "ثامر",
            "سعيد",
            "شمري",
            "صالح",
            "ضيف",
            "طيار",
            "ظافر",
            "عمري",
            "غامدي",
            "فهد",
            "قحطاني",
            "كعبي",
            "دوسري",
            "ذيابي",
            "راشد",
            "زهراني",
            "وليد",
            "أحمد",
            "لافي",
        ],
    ),
];

fn page(name: &str) -> Vec<u8> {
    let path = format!("{}/../../../tests/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// The first page's text with its white space left out: what a line keeps of
/// it beside a hole is not at stake.
fn letters(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

#[test]
fn a_redacted_word_leaves_nothing_and_its_neighbours_lose_nothing() {
    let mut wrong = vec![];
    for (name, words) in WORDS {
        let file = page(name);
        let mut doc = Document::open(file.clone(), None).unwrap();
        let before = doc.extract_text(0).unwrap();
        for word in words {
            let reply = doc
                .call(
                    "redact.find",
                    &json!({ "query": word, "pages": [0] }).to_string(),
                    vec![],
                )
                .unwrap();
            let found: Value = serde_json::from_str(&reply.json).unwrap();
            let matches = found["matches"].as_array().unwrap();
            assert!(!matches.is_empty(), "{name}: «{word}» is not found");
            let marks: Vec<Value> = matches
                .iter()
                .map(|m| json!({ "page": 0, "rects": m["rects"] }))
                .collect();
            let out = call_static(
                "redact.apply",
                &json!({ "marks": marks }).to_string(),
                vec![file.clone()],
            )
            .unwrap();
            let after = Document::open(out.blobs[0].clone(), None)
                .unwrap()
                .extract_text(0)
                .unwrap();
            let want = letters(&before.replace(word, ""));
            if letters(&after) != want {
                let kept: Vec<&str> = before.lines().collect();
                let odd: Vec<&str> = after.lines().filter(|l| !kept.contains(l)).collect();
                wrong.push(format!("{name}, «{word}»: {odd:?}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
