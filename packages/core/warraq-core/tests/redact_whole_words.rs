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

/// The tanween of «كِتَابٍ» hangs out of the word, a thirtieth of its size
/// past its last letter. Taken for the next word's it was left out of the
/// mark, and stayed where the page view took the word out. How a compiler
/// rounds must not decide it, nor how the page is turned (L114, 2027-01-01).
#[test]
fn a_vowel_sign_that_leans_out_of_its_word_is_marked_with_it() {
    let file = page("corpus/arabic/generated/coretext-albayan-tashkeel.pdf");
    for quarters in 0..4 {
        let mut doc = Document::open(file.clone(), None).unwrap();
        if quarters > 0 {
            let turn = json!({ "pages": [0], "quarterTurns": quarters }).to_string();
            doc.call("pages.rotate", &turn, vec![]).unwrap();
            doc = Document::open(doc.save().unwrap(), None).unwrap();
        }
        let query = json!({ "query": "كِتَابٍ" }).to_string();
        let found = doc.call("redact.find", &query, vec![]).unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        // Found with its other endings; this is the one asked for.
        let matches = found["matches"].as_array().unwrap();
        let own = matches.iter().find(|m| m["text"] == "كِتَابٍ").unwrap();
        let mark = &own["rects"][0];
        // 31.6 points from the ك to the end of the ب, by the page as it lies
        // in the file; the sign begins there.
        let long = mark["width"].as_f64().unwrap();
        assert!(long > 31.5, "turned {quarters}: {long} points");
    }
}

/// A sign that stands right between a letter that goes and one that stays goes
/// with its own. Asked for «كِتَابَ», the redaction took the sukun of the ل of
/// «الْكِتَابَ» too; asked for «ال» it must take it (L132, 2027-01-01).
#[test]
fn a_sign_between_two_letters_goes_with_its_own() {
    let file = page("corpus/arabic/generated/coretext-albayan-tashkeel.pdf");
    let sukuns = |file: &[u8]| {
        let glyphs = Document::open(file.to_vec(), None)
            .unwrap()
            .glyphs(0)
            .unwrap();
        glyphs
            .iter()
            .filter(|g| g.text.as_deref() == Some("\u{652}"))
            .count()
    };
    for quarters in 0..4 {
        let mut doc = Document::open(file.clone(), None).unwrap();
        let turn = json!({ "pages": [0], "quarterTurns": quarters }).to_string();
        doc.call("pages.rotate", &turn, vec![]).unwrap();
        let file = doc.save().unwrap();
        let mut doc = Document::open(file.clone(), None).unwrap();
        let query = json!({ "query": "كِتَابَ" }).to_string();
        let found = doc.call("redact.find", &query, vec![]).unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        let matches = found["matches"].as_array().unwrap();
        // The one inside a longer word: its letters end where the ل begins.
        let inside: Vec<&Value> = matches
            .iter()
            .filter(|m| m["before"].as_str().unwrap().ends_with("الْ"))
            .collect();
        assert_eq!(inside.len(), 1, "turned {quarters}");
        let rects = inside[0]["rects"].as_array().unwrap();
        let apply = |rects: &Value| {
            let marks = json!({ "marks": [{ "page": 0, "rects": rects }] }).to_string();
            let out = call_static("redact.apply", &marks, vec![file.clone()]).unwrap();
            out.blobs[0].clone()
        };
        let had = sukuns(&file);
        assert_eq!(sukuns(&apply(&json!(rects))), had, "turned {quarters}");
        // 6.3 points on from there are the ل and the ا.
        let r = &rects[0];
        let [x, y, w, h] = ["x", "y", "width", "height"].map(|k| r[k].as_f64().unwrap());
        let article = json!([{ "x": x + w + 0.2, "y": y, "width": 6.3, "height": h }]);
        assert_eq!(
            sukuns(&apply(&article)),
            had - 1,
            "turned {quarters}: the ل goes"
        );
    }
}
