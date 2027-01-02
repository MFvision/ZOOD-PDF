//! Soft masks as Chrome writes them: the group that makes the mask names no
//! colour space (`/CS` is optional). Such a mask was dropped whole, so a
//! heading filled with a gradient through its letters came out as a solid bar
//! with no words, on most slides AI tools make (2026-12-31).
use warraq_core::Document;

fn slide() -> warraq_render::Bitmap {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/present/ai-slides.pdf"
    );
    let bytes = std::fs::read(path).expect("the fixture is there");
    let document = Document::open(bytes, None).expect("it opens");
    document.render_page(0, 1.0).expect("it draws")
}

fn at(page: &warraq_render::Bitmap, x: u32, y: u32) -> [u8; 3] {
    let i = ((y * page.width + x) * 4) as usize;
    [page.rgba[i], page.rgba[i + 1], page.rgba[i + 2]]
}

#[test]
fn a_gradient_heading_is_letters_and_not_a_bar() {
    let page = slide();
    // The heading's box runs on to the right of its words: the slide shows there.
    let [red, ..] = at(&page, 727, 94);
    assert!(red < 170, "a bar of the heading's colour covers it: {red}");
    // The words themselves are there: their light blue, on the dark slide.
    let letters = (60..540)
        .flat_map(|x| (70..115).map(move |y| (x, y)))
        .filter(|&(x, y)| at(&page, x, y)[2] > 215)
        .count();
    let share = letters as f32 / (480.0 * 45.0);
    assert!((0.1..0.6).contains(&share), "letters cover {share}");
}

#[test]
fn a_fade_to_nothing_fades() {
    // The blue band is solid at its top and gone at its foot.
    let page = slide();
    let (top, foot) = (at(&page, 300, 310), at(&page, 300, 375));
    assert!(top[1] > 150, "{top:?}");
    assert!(foot[1] < 90, "{foot:?}");
}
