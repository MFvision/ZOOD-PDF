//! A form field's value is the field's, never the page's text. Found on the
//! owner's PC (2026-12-21): an HR review form filled in another editor — a
//! drop-down set to 5, read-only fields its scripts had filled — opened in
//! Edit text with the fields' drawn values merged into the labels beside them,
//! one paragraph "Manager score 5 Category Exceptional ... 0.50". A click on
//! the drop-down opened the paragraph editor instead of the list, and an edit
//! there would have written the values into the page for good. The form is
//! never committed; `tests/fixtures/forms/rating-filled-row.pdf` stands in.
use warraq_core::Document;

fn repo(path: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../../{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn fixture() -> Vec<u8> {
    repo("tests/fixtures/forms/rating-filled-row.pdf")
}

fn page_text(d: &Document) -> Vec<String> {
    d.paragraphs(0)
        .unwrap()
        .into_iter()
        .map(|p| p.text)
        .collect()
}

#[test]
fn field_values_are_not_editable_page_text() {
    let d = Document::open(fixture(), None).unwrap();
    let paragraphs = page_text(&d);
    let all = paragraphs.join(" | ");
    for value in ["Exceptional", "0.50"] {
        assert!(
            !all.contains(value),
            "a field's value read as page text: {all}"
        );
    }
    assert!(
        !paragraphs
            .iter()
            .any(|p| p.split_whitespace().any(|w| w == "5")),
        "the drop-down's value read as page text: {all}"
    );
    // The page's own labels stay editable.
    for label in [
        "Manager score",
        "Category",
        "Weighted contribution",
        "kept on file",
    ] {
        assert!(all.contains(label), "{label} missing from {all}");
    }
}

#[test]
fn field_values_stay_out_of_the_page_after_an_edit_and_a_save() {
    let mut d = Document::open(fixture(), None).unwrap();
    let paragraphs = d.paragraphs(0).unwrap();
    let last = paragraphs
        .iter()
        .position(|p| p.text.contains("kept on file"))
        .unwrap();
    d.replace_paragraph(
        0,
        last,
        "The review is kept on file.",
        &repo("tests/fonts/Inter-Variable.ttf"),
    )
    .unwrap();
    let saved = d.save().unwrap();
    let reopened = Document::open(saved.clone(), None).unwrap();
    let all = page_text(&reopened).join(" | ");
    assert!(all.contains("The review is kept on file."), "{all}");
    assert!(
        !all.contains("Exceptional") && !all.contains("0.50"),
        "{all}"
    );
    // The fields are still fields, with their values.
    let fields = String::from_utf8_lossy(&saved).into_owned();
    for name in ["rate_1", "cat_1", "contrib_1"] {
        assert!(fields.contains(name), "{name} lost");
    }
}
