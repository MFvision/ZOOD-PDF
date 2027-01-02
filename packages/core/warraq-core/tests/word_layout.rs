//! What a word processor's page has that a plain paragraph does not: tabs at
//! their stops, raised and lowered characters, a text marker, frames round a
//! paragraph and a page, and columns. A tab was one blank, so the two sides
//! of a contract's signature block ran together and a list of contents lost
//! its page numbers' edge; and 10² read 102 (L236, L237, L239, L240).
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");
const WIDTH: f32 = 595.0;
const HEIGHT: f32 = 842.0;
const LEFT: f32 = 60.0;
const RIGHT: f32 = WIDTH - 60.0;
/// Near enough for a place on a page.
const NEAR: f32 = 1.5;

fn made(blocks: Value) -> Vec<u8> {
    made_on(
        json!({ "width": WIDTH, "height": HEIGHT, "margins": [60, 60, 60, 60] }),
        blocks,
    )
}

fn made_on(page: Value, blocks: Value) -> Vec<u8> {
    call_static(
        "create.document",
        &json!({ "page": page, "blocks": blocks, "fonts": [0], "fontNames": ["Amiri"] })
            .to_string(),
        vec![AMIRI.to_vec()],
    )
    .unwrap()
    .blobs
    .remove(0)
}

fn text(pdf: &[u8], page: usize) -> String {
    Document::open(pdf.to_vec(), None)
        .unwrap()
        .extract_text(page)
        .unwrap()
}

/// Where a stretch of letters stands: its sides, its line and its size.
#[derive(Debug, Clone, Copy)]
struct Found {
    left: f32,
    right: f32,
    /// Down the page.
    line: f32,
    size: f32,
}

/// Each place `needle` stands on the page. Arabic is drawn from the left, so
/// it is looked for from its end as well.
fn all(pdf: &[u8], page: usize, needle: &str) -> Vec<Found> {
    let glyphs = warraq_render::open(pdf.to_vec(), None)
        .unwrap()
        .glyphs(page)
        .unwrap();
    let wanted: Vec<char> = needle.chars().collect();
    let back: Vec<char> = needle.chars().rev().collect();
    let letters: Vec<(char, usize)> = glyphs
        .iter()
        .enumerate()
        .flat_map(|(k, g)| g.text.iter().flat_map(|t| t.chars()).map(move |c| (c, k)))
        .collect();
    letters
        .windows(wanted.len())
        .filter(|w| {
            let said: Vec<char> = w.iter().map(|l| l.0).collect();
            said == wanted || said == back
        })
        .map(|w| {
            let of: Vec<_> = w.iter().map(|l| &glyphs[l.1]).collect();
            Found {
                left: of.iter().map(|g| g.x).fold(f32::MAX, f32::min),
                right: of.iter().map(|g| g.x + g.advance).fold(f32::MIN, f32::max),
                line: of[0].y,
                size: of[0].size,
            }
        })
        .collect()
}

fn place(pdf: &[u8], page: usize, needle: &str) -> Found {
    *all(pdf, page, needle)
        .first()
        .unwrap_or_else(|| panic!("{needle} is not on page {page}: {}", text(pdf, page)))
}

fn near(a: f32, b: f32) -> bool {
    (a - b).abs() < NEAR
}

/// The straight lines a page draws, as x0, y0, x1, y1 (y up), and how thick.
fn rules(pdf: &[u8], page: u32) -> Vec<([f32; 4], f32)> {
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let page = doc.get_pages()[&(page + 1)];
    let content = lopdf::content::Content::decode(&doc.get_page_content(page)).unwrap();
    let n = |o: &lopdf::Object| o.as_float().unwrap_or(0.0);
    let (mut from, mut width, mut out) = ([0.0; 2], 0.0, Vec::new());
    for op in content.operations {
        let v: Vec<f32> = op.operands.iter().map(n).collect();
        match op.operator.as_str() {
            "w" => width = v[0],
            "m" => from = [v[0], v[1]],
            "l" => out.push(([from[0], from[1], v[0], v[1]], width)),
            _ => {}
        }
    }
    out
}

/// The colour of a page at a place, y down.
fn colour(pdf: &[u8], page: usize, x: f32, y: f32) -> [u8; 3] {
    let doc = Document::open(pdf.to_vec(), None).unwrap();
    let bitmap = doc.render_page(page, 2.0).unwrap();
    let at = (((y * 2.0) as u32 * bitmap.width + (x * 2.0) as u32) * 4) as usize;
    [bitmap.rgba[at], bitmap.rgba[at + 1], bitmap.rgba[at + 2]]
}

fn typed(text: &str, more: Value) -> Value {
    let mut block = json!({ "type": "text", "text": text, "typed": true, "spaceAfter": 0 });
    for (key, value) in more.as_object().unwrap() {
        block[key] = value.clone();
    }
    block
}

#[test]
fn the_two_sides_of_a_signature_block_stand_under_each_other() {
    let stop = json!({ "tabs": [{ "at": 250 }] });
    let pdf = made(json!([
        typed("First party:\tSecond party:", stop.clone()),
        typed("Omar\tHuda Mansour", stop.clone()),
        typed("الطرف الأول:\tثانيا", stop.clone()),
        typed("عمر\tخديجة", stop),
    ]));
    for name in ["Second", "Huda"] {
        let at = place(&pdf, 0, name).left;
        assert!(near(at, LEFT + 250.0), "{name} at {at}");
    }
    // From the right in Arabic.
    for name in ["ثانيا", "خديجة"] {
        let at = place(&pdf, 0, name).right;
        assert!(near(at, RIGHT - 250.0), "{name} at {at}");
    }
    assert!(near(place(&pdf, 0, "First").left, LEFT));
    assert!(near(place(&pdf, 0, "عمر").right, RIGHT));
}

#[test]
fn a_list_of_contents_keeps_its_dots_and_its_numbers_edge() {
    let stop = json!({ "tabs": [{ "at": 425, "align": "end", "leader": "." }] });
    let pdf = made(json!([
        typed("Who we are\t3", stop.clone()),
        typed("How we work\t118", stop.clone()),
        typed("من نحن\t4", stop.clone()),
        typed("كيف نعمل\t275", stop),
    ]));
    for number in ["3", "118"] {
        let at = place(&pdf, 0, number).right;
        assert!(near(at, LEFT + 425.0), "{number} ends at {at}");
    }
    // A number ends on its left in Arabic.
    for number in ["4", "275"] {
        let at = place(&pdf, 0, number).left;
        assert!(near(at, RIGHT - 425.0), "{number} ends at {at}");
    }
    // The dots fill the way between, each line's under those above it.
    let dots = all(&pdf, 0, "..");
    let on = |line: f32| -> Vec<f32> {
        let mut x: Vec<f32> = dots
            .iter()
            .filter(|d| near(d.line, line))
            .map(|d| d.left)
            .collect();
        x.sort_by(f32::total_cmp);
        x
    };
    let (first, second) = (
        on(place(&pdf, 0, "Who").line),
        on(place(&pdf, 0, "How").line),
    );
    assert!(first.len() > 60 && second.len() > 60, "{}", first.len());
    assert!(first[0] > place(&pdf, 0, "are").right);
    assert!(first[first.len() - 1] < place(&pdf, 0, "3").left);
    assert!(
        (first[5]
            - second
                .iter()
                .copied()
                .min_by(|a, b| (a - first[5]).abs().total_cmp(&(b - first[5]).abs()))
                .unwrap())
        .abs()
            < 0.05
    );
    assert!(on(place(&pdf, 0, "من").line).len() > 60);
    assert!(text(&pdf, 0).contains("118"));
    // To write on, one line from the word to the stop.
    let pdf = made(json!([typed(
        "التوقيع:\t",
        json!({ "tabs": [{ "at": 300, "leader": "_" }] })
    )]));
    let (line, word) = (rules(&pdf, 0)[0].0, place(&pdf, 0, "التوقيع"));
    assert!(near(line[0], RIGHT - 300.0 + 1.0), "{line:?}");
    assert!(
        line[2] < word.left && line[2] > word.left - 8.0,
        "{line:?} {word:?}"
    );
}

#[test]
fn tabs_stand_in_the_middle_at_the_point_and_at_each_usual_stop() {
    let pdf = made(json!([
        typed(
            "a\tMIDDLE",
            json!({ "tabs": [{ "at": 200, "align": "center" }] })
        ),
        typed(
            "b\t12.345",
            json!({ "tabs": [{ "at": 200, "align": "decimal" }] })
        ),
        typed(
            "c\t7",
            json!({ "tabs": [{ "at": 200, "align": "decimal" }] })
        ),
        typed("d\tQ\tW", json!({ "tabEvery": 50 })),
        typed(
            "L\tCENTRE\tRIGHT",
            json!({ "tabs": [{ "at": 0.5, "part": true, "align": "center" }, { "at": 1, "part": true, "align": "end" }] })
        ),
        typed(
            "قيمة\t12.345",
            json!({ "tabs": [{ "at": 200, "align": "decimal" }] })
        ),
        // Past the edge, as lists of contents are by a hair: at the edge.
        typed(
            "g\tEDGE",
            json!({ "tabs": [{ "at": 500, "align": "end" }] })
        ),
    ]));
    let middle = place(&pdf, 0, "MIDDLE");
    assert!(
        near((middle.left + middle.right) / 2.0, LEFT + 200.0),
        "{middle:?}"
    );
    let numbers = all(&pdf, 0, ".345");
    assert!(near(numbers[0].left, LEFT + 200.0), "{numbers:?}");
    assert!(near(numbers[1].left, RIGHT - 200.0), "{numbers:?}");
    assert!(near(place(&pdf, 0, "7").right, LEFT + 200.0));
    assert!(near(place(&pdf, 0, "Q").left, LEFT + 50.0));
    assert!(near(place(&pdf, 0, "W").left, LEFT + 100.0));
    let centre = place(&pdf, 0, "CENTRE");
    assert!(
        near((centre.left + centre.right) / 2.0, WIDTH / 2.0),
        "{centre:?}"
    );
    assert!(near(place(&pdf, 0, "RIGHT").right, RIGHT));
    assert!(near(place(&pdf, 0, "EDGE").right, RIGHT));
}

#[test]
fn a_hanging_paragraph_and_spaces_stay_as_typed() {
    let long = "word ".repeat(40);
    let pdf = made(json!([
        typed(&format!("1)\tText {long}"), json!({ "indent": 30, "firstIndent": -30 })),
        typed(&format!("Opening {long}"), json!({ "firstIndent": 40 })),
        typed("Name:          Q", json!({})),
        typed("Name: Z", json!({})),
        // A blank to write on, made of spaces with a line under them.
        { "type": "text", "typed": true, "runs": [{ "text": "Sign " }, { "text": "                    ", "underline": true }] },
        // And one made of a tab.
        { "type": "text", "typed": true, "tabs": [{ "at": 300 }], "runs": [{ "text": "Date " }, { "text": "\t", "underline": true }] },
    ]));
    assert!(near(place(&pdf, 0, "1)").left, LEFT));
    assert!(near(place(&pdf, 0, "Text").left, LEFT + 30.0));
    let words = all(&pdf, 0, "word");
    let first_line = place(&pdf, 0, "Text").line;
    let second = words.iter().find(|w| w.line > first_line + 5.0).unwrap();
    assert!(near(second.left, LEFT + 30.0), "{second:?}");
    assert!(near(place(&pdf, 0, "Opening").left, LEFT + 40.0));
    assert!(place(&pdf, 0, "Q").left > place(&pdf, 0, "Z").left + 20.0);
    let lines = rules(&pdf, 0);
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0].0[2] - lines[0].0[0] > 40.0, "{lines:?}");
    assert!(near(lines[1].0[2], LEFT + 300.0), "{lines:?}");
}

#[test]
fn words_after_a_tab_go_on_the_next_line_when_they_do_not_fit() {
    let long = "word ".repeat(60);
    let pdf = made(json!([
        typed(&format!("A\t{long}"), json!({ "tabs": [{ "at": 300 }] })),
        // No stop is left on the line: the rest goes on the next.
        typed("X\tY", json!({ "indent": 440, "tabEvery": 460 })),
        // Far more tabs than a page has room for, and a stop no text fits at.
        typed(&"\t".repeat(3000), json!({})),
        typed(
            &"t\t".repeat(500),
            json!({ "tabs": [{ "at": 470, "align": "end" }] })
        ),
    ]));
    let words = all(&pdf, 0, "word");
    assert_eq!(words.len(), 60);
    assert!(near(words[0].left, LEFT + 300.0));
    assert!(words.iter().all(|w| w.right <= RIGHT + NEAR));
    assert!(near(
        words
            .iter()
            .find(|w| w.line > words[0].line + 5.0)
            .unwrap()
            .left,
        LEFT
    ));
    let pages = Document::open(pdf.clone(), None).unwrap().page_count();
    let said: usize = (0..pages).map(|p| all(&pdf, p, "t").len()).sum();
    assert_eq!(said, 500);
    assert!(place(&pdf, 0, "Y").right <= RIGHT + NEAR);
}

#[test]
fn a_power_stands_above_the_line_and_an_index_below_it() {
    let pdf = made(json!([
        { "type": "text", "size": 20, "runs": [{ "text": "Area 10" }, { "text": "2", "script": "super" }, { "text": " and H" }, { "text": "7", "script": "sub" }, { "text": "O" }] },
        { "type": "text", "size": 20, "runs": [{ "text": "المساحة 10" }, { "text": "3", "script": "super" }, { "text": " متر" }] },
    ]));
    let (ten, two, seven) = (
        place(&pdf, 0, "10"),
        place(&pdf, 0, "2"),
        place(&pdf, 0, "7"),
    );
    assert!(two.line < ten.line - 4.0, "{two:?} {ten:?}");
    assert!(two.size < ten.size * 0.75);
    assert!((two.left - ten.right).abs() < 0.6, "{two:?} {ten:?}");
    assert!(seven.line > ten.line + 1.5, "{seven:?}");
    assert!((place(&pdf, 0, "O").left - seven.right).abs() < 0.6);
    // The same number in Arabic: the power after the ten, not before it.
    let (ten, three) = (all(&pdf, 0, "10")[1], place(&pdf, 0, "3"));
    assert!((three.left - ten.right).abs() < 0.6, "{three:?} {ten:?}");
    assert!(three.line < ten.line - 4.0);
}

#[test]
fn a_text_marker_is_behind_its_words_and_no_others() {
    let pdf = made(json!([
        { "type": "text", "size": 30, "runs": [{ "text": "MMMM" }, { "text": "WWWW", "highlight": "#ffff00" }, { "text": "MMMM" }] },
        { "type": "text", "size": 30, "dir": "rtl", "runs": [{ "text": "ممم " }, { "text": "سسس", "highlight": "#00ff00" }] },
    ]));
    let marked = place(&pdf, 0, "WWWW");
    assert_eq!(
        colour(&pdf, 0, marked.left + 2.0, marked.line + 5.0),
        [255, 255, 0]
    );
    let plain = place(&pdf, 0, "MMMM");
    assert_eq!(
        colour(&pdf, 0, plain.left + 2.0, plain.line + 5.0),
        [255, 255, 255]
    );
    let arabic = place(&pdf, 0, "سسس");
    let at = ((arabic.left + arabic.right) / 2.0, arabic.line + 7.0);
    assert_eq!(colour(&pdf, 0, at.0, at.1), [0, 255, 0]);
}

#[test]
fn a_paragraphs_frame_goes_round_it_and_on_round_the_next() {
    let side = json!({ "color": "#ff0000", "width": 2, "space": 4 });
    let pdf = made(json!([
        typed(
            "Boxed",
            json!({ "border": { "top": side, "start": side, "end": side }, "spaceAfter": 20 })
        ),
        typed(
            "as well",
            json!({ "border": { "bottom": side, "start": side, "end": side, "joined": true } })
        ),
        typed(
            "Letterhead",
            json!({ "spaceBefore": 20, "border": { "bottom": { "color": "#000000", "width": 1, "space": 1 } } })
        ),
    ]));
    let lines = rules(&pdf, 0);
    let flat: Vec<_> = lines.iter().filter(|(l, _)| l[1] == l[3]).collect();
    assert_eq!(flat.len(), 3, "{lines:?}");
    let (boxed, well, head) = (
        place(&pdf, 0, "Boxed"),
        place(&pdf, 0, "well"),
        place(&pdf, 0, "Letterhead"),
    );
    assert!(HEIGHT - flat[0].0[1] < boxed.line - 7.0);
    assert!(HEIGHT - flat[1].0[1] > well.line && HEIGHT - flat[1].0[1] < head.line);
    assert!(HEIGHT - flat[2].0[1] > head.line);
    // Its sides have no hole between the two paragraphs.
    let mut left: Vec<[f32; 2]> = lines
        .iter()
        .filter(|(l, _)| l[0] == l[2] && l[0] < LEFT)
        .map(|(l, _)| [l[3].min(l[1]), l[3].max(l[1])])
        .collect();
    left.sort_by(|a, b| b[1].total_cmp(&a[1]));
    assert!(left.len() >= 2);
    assert!(
        left.windows(2).all(|two| two[1][1] >= two[0][0] - 0.01),
        "{left:?}"
    );
}

#[test]
fn a_page_has_its_frame_on_the_pages_it_says() {
    let side = json!({ "color": "#000080", "width": 3, "space": 24 });
    let page = |on: &str| {
        json!({ "width": WIDTH, "height": HEIGHT, "margins": [60, 60, 60, 60],
        "border": { "top": side, "right": side, "bottom": side, "left": side, "on": on } })
    };
    let two = json!([typed("one", json!({})), { "type": "pageBreak" }, typed("two", json!({}))]);
    for (on, first, second) in [("all", 4, 4), ("first", 4, 0), ("notFirst", 0, 4)] {
        let pdf = made_on(page(on), two.clone());
        assert_eq!(rules(&pdf, 0).len(), first, "{on}");
        assert_eq!(rules(&pdf, 1).len(), second, "{on}");
    }
    let pdf = made_on(page("all"), two);
    assert_eq!(colour(&pdf, 0, 25.5, 400.0), [0, 0, 128]);
    assert_eq!(colour(&pdf, 0, WIDTH - 25.5, 400.0), [0, 0, 128]);
}

fn numbered(from: usize, to: usize) -> Vec<Value> {
    (from..to)
        .map(|k| typed(&format!("line{k:03} {}", "word ".repeat(12)), json!({})))
        .collect()
}

fn columns(rtl: bool, balance: bool, blocks: Vec<Value>) -> Value {
    json!({ "type": "columns", "columns": [{ "width": 220, "gap": 35 }, { "width": 220 }], "rtl": rtl, "balance": balance, "line": true, "blocks": blocks })
}

#[test]
fn text_runs_down_one_column_and_then_the_next() {
    for rtl in [false, true] {
        let pdf = made(json!([
            typed("Title", json!({})),
            columns(rtl, false, numbered(0, 34)),
            typed("After", json!({})),
        ]));
        let (title, first) = (place(&pdf, 0, "Title"), place(&pdf, 0, "line000"));
        let (near_side, far) = if rtl { (315.0, LEFT) } else { (LEFT, 315.0) };
        assert!(near(first.left, near_side), "{first:?}");
        assert!(first.line > title.line);
        // The head of the second column is level with that of the first.
        let over = (1..34)
            .map(|k| place(&pdf, 0, &format!("line{k:03}")))
            .find(|f| near(f.left, far))
            .unwrap();
        assert!(near(over.line, first.line), "{over:?} {first:?}");
        // Nothing is lost and nothing stands outside its column.
        for k in 0..34 {
            place(&pdf, 0, &format!("line{k:03}"));
        }
        assert!(all(&pdf, 0, "word")
            .iter()
            .all(|w| w.right < LEFT + 220.0 + NEAR || w.left > 315.0 - NEAR));
        assert_eq!(
            rules(&pdf, 0).iter().filter(|(l, _)| l[0] == l[2]).count(),
            1
        );
        // The first column goes to the page's foot: what follows has no
        // room under it.
        place(&pdf, 1, "After");
    }
}

#[test]
fn columns_that_end_above_other_text_are_equally_long() {
    for lines in [1usize, 2, 7, 20, 55, 130] {
        let pdf = made(json!([
            typed("Title", json!({})),
            columns(false, true, numbered(0, lines)),
            typed("After", json!({})),
        ]));
        let pages = Document::open(pdf.clone(), None).unwrap().page_count();
        let last = pages - 1;
        let here: Vec<Found> = (0..lines)
            .flat_map(|k| all(&pdf, last, &format!("line{k:03}")))
            .collect();
        let (one, other): (Vec<&Found>, Vec<&Found>) = here.iter().partition(|f| f.left < 300.0);
        assert!(
            one.len() >= other.len() && one.len() - other.len() <= 1,
            "{lines}: {} {}",
            one.len(),
            other.len()
        );
        let after = place(&pdf, last, "After");
        assert!(near(after.left, LEFT));
        assert!(here.iter().all(|f| f.line < after.line), "{lines}");
        let total: usize = (0..pages)
            .map(|p| {
                (0..lines)
                    .filter(|k| !all(&pdf, p, &format!("line{k:03}")).is_empty())
                    .count()
            })
            .sum();
        assert_eq!(total, lines);
    }
}

#[test]
fn breaks_a_table_and_a_tall_picture_keep_to_the_columns() {
    let rows: Vec<Value> = (0..70)
        .map(|k| json!([{ "text": format!("cell{k:03}") }, { "text": "x", "blocks": [{ "type": "text", "text": format!("inner{k:03}") }] }]))
        .collect();
    let pdf = made(json!([
        typed("Title", json!({})),
        columns(
            false,
            false,
            vec![
                typed("first", json!({})),
                json!({ "type": "columnBreak" }),
                typed("second", json!({})),
                json!({ "type": "pageBreak" }),
                typed("third", json!({})),
                json!({ "type": "table", "rows": rows }),
            ]
        ),
    ]));
    assert!(near(place(&pdf, 0, "first").left, LEFT));
    assert!(near(place(&pdf, 0, "second").left, 315.0));
    assert!(near(place(&pdf, 1, "third").left, LEFT));
    let pages = Document::open(pdf.clone(), None).unwrap().page_count();
    let mut sides = [0, 0];
    for k in 0..70 {
        let find = |what: &str| {
            (1..pages)
                .find_map(|p| all(&pdf, p, &format!("{what}{k:03}")).first().copied())
                .unwrap()
        };
        let (cell, inner) = (find("cell"), find("inner"));
        let side = usize::from(cell.left > 300.0);
        sides[side] += 1;
        let edge = [LEFT, 315.0][side];
        assert!(cell.left > edge && cell.left < edge + 15.0, "{k}: {cell:?}");
        assert!(
            inner.left > edge + 105.0 && inner.right < edge + 221.0,
            "{k}: {inner:?}"
        );
    }
    assert!(sides[0] > 10 && sides[1] > 10, "{sides:?}");
}

#[test]
fn layout_made_to_hurt_ends_and_loses_no_words() {
    let bad = json!({ "at": -5, "align": "end" });
    let side = json!({ "color": "#000000", "width": 1e9, "space": 1e9 });
    let deep = (0..30).fold(typed("bottom", json!({})), |inner, _| {
        columns(false, true, vec![inner])
    });
    let many: Vec<Value> = (0..5000)
        .map(|k| json!({ "width": k % 7, "gap": 1 }))
        .collect();
    let pdf = made(json!([
        typed("a\tb", json!({ "tabs": [bad, { "at": 1e30 }], "tabEvery": 0, "firstIndent": -1e20, "indent": 1e20 })),
        typed("c\td", json!({ "tabs": (0..5000).map(|k| json!({ "at": k })).collect::<Vec<_>>(), "border": { "top": side, "start": side, "joined": true } })),
        deep,
        { "type": "columns", "columns": many, "blocks": [typed("narrow", json!({}))] },
        { "type": "columns", "columns": [], "blocks": [typed("none", json!({}))] },
        { "type": "table", "rows": [[{ "text": "", "blocks": [typed("in\ta\tcell", json!({})), columns(false, true, numbered(0, 3))] }]] },
    ]));
    let said: String = (0..Document::open(pdf.clone(), None).unwrap().page_count())
        .map(|p| text(&pdf, p))
        .collect();
    for word in ["bottom", "narrow", "none", "cell", "line002"] {
        assert!(said.contains(word), "{word}: {said}");
    }
}
