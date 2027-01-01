//! Correcting one word leaves every other line where its writer put it.
//!
//! An address, a letter's head, a list, the cells of a table: lines close
//! under one another, which Edit took for one paragraph. One letter corrected
//! in "Gate 4" set the whole address as running text ("Gate 14 Riyadh 11564"
//! on one line), and a column of a table slid up out of its rows.
//!
//! `tests/fixtures/edit/line-ends.pdf` holds a letter and two tables in
//! English and in Arabic, and `line-ends.txt` what was typed on each page;
//! `browser-lists.pdf` lists whose bullets are shapes and no letters, as a
//! browser prints them; `beside-a-text.pdf` shapes beside a text that are none;
//! `headings-over-tables.pdf` headings close over tables without rules;
//! `cv.pdf` paragraphs beside the side column of a CV; `small-letters.pdf`
//! forms and answers whose cells all begin with a small letter.
use std::collections::BTreeMap;

use serde_json::{json, Value};
use warraq_core::{CoreError, Document};
use warraq_text::PositionedGlyph;

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn fixture(name: &str) -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    std::fs::read(format!("{root}/{name}")).unwrap()
}

fn open(bytes: &[u8]) -> Document {
    Document::open(bytes.to_vec(), None).unwrap()
}

/// What was typed on each page of a file: each paragraph, each item, each cell
/// and each line ended with the Enter key.
fn typed(name: &str) -> Vec<Vec<String>> {
    let said = String::from_utf8(fixture(&format!("edit/{name}.txt"))).unwrap();
    let pages = said.trim_end().split("\n---\n");
    pages
        .map(|page| page.lines().map(String::from).collect())
        .collect()
}

/// The texts of a page as Edit has them, each with the lines its writer ended.
fn texts(doc: &Document, page: usize) -> Vec<Vec<String>> {
    let texts = doc.paragraphs(page).unwrap().into_iter();
    texts
        .map(|text| text.text.split('\n').map(String::from).collect())
        .collect()
}

fn sorted(lines: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut lines: Vec<String> = lines.into_iter().collect();
    lines.sort();
    lines
}

/// The place in the page's texts of the line that reads `line`.
fn find(texts: &[Vec<String>], line: &str) -> Option<(usize, usize)> {
    texts.iter().enumerate().find_map(|(k, text)| {
        let at = text.iter().position(|own| own == line)?;
        Some((k, at))
    })
}

/// Writes `new` in place of line `at` of a text, the way the screen does it:
/// in the text's own font, or in another where that one cannot. Says whether
/// it was another.
fn correct(doc: &mut Document, page: usize, text: usize, at: usize, new: &str) -> bool {
    let mut lines = texts(doc, page).swap_remove(text);
    lines[at] = new.into();
    let args = json!({"page": page, "para": text, "text": lines.join("\n")}).to_string();
    let reply = match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![AMIRI.to_vec()]),
        reply => reply,
    };
    let said: Value = serde_json::from_str(&reply.unwrap().json).unwrap();
    said["fontSubstituted"] == true
}

/// The page's letters by what they are and where, in half points; blanks left
/// out.
fn letters(doc: &Document, page: usize) -> Vec<PositionedGlyph> {
    let all = doc.glyphs(page).unwrap().into_iter();
    all.filter(|g| g.text.as_ref().is_some_and(|t| !t.trim().is_empty()))
        .collect()
}

/// The letters of `before` that are not in `after` at the same place.
fn gone<'a>(before: &'a [PositionedGlyph], after: &[PositionedGlyph]) -> Vec<&'a PositionedGlyph> {
    let mut places: BTreeMap<&str, Vec<(f32, f32)>> = BTreeMap::new();
    for g in after {
        let said = g.text.as_deref().unwrap_or_default();
        places.entry(said).or_default().push((g.x, g.y));
    }
    let stands = |g: &&PositionedGlyph| {
        let at = places.get(g.text.as_deref().unwrap_or_default());
        at.is_some_and(|at| {
            at.iter()
                .any(|(x, y)| (x - g.x).abs() < 0.6 && (y - g.y).abs() < 0.6)
        })
    };
    before.iter().filter(|g| !stands(g)).collect()
}

/// Where the lines of a page stand, down it. A browser sets them at quarters
/// of a point: a half is not to go one way in one file and the other in the next.
fn baselines(doc: &Document, page: usize) -> Vec<i32> {
    let lines = doc.text_lines(page).unwrap().into_iter();
    let mut at: Vec<i32> = lines
        .map(|l| (l.y + l.height / 1.2 + 0.1).round() as i32)
        .collect();
    at.dedup();
    at
}

/// The line with its last word twice.
fn with_a_word_twice(line: &str) -> String {
    format!("{line} {}", line.split_whitespace().next_back().unwrap())
}

#[test]
fn edit_knows_every_line_its_writer_ended() {
    for name in [
        "line-ends",
        "browser-lists",
        "beside-a-text",
        "headings-over-tables",
        "cv",
    ] {
        let doc = open(&fixture(&format!("edit/{name}.pdf")));
        for (page, typed) in typed(name).into_iter().enumerate() {
            let found = texts(&doc, page).into_iter().flatten();
            assert_eq!(sorted(found), sorted(typed), "{name}, page {}", page + 1);
        }
    }
}

/// The texts of a file that hold more than one of those typed.
fn shared(name: &str) -> Vec<Vec<String>> {
    let doc = open(&fixture(&format!("edit/{name}.pdf")));
    let pages = (0..doc.page_count()).flat_map(|page| texts(&doc, page));
    pages.filter(|text| text.len() > 1).collect()
}

/// Two columns are no table, and a table without rules whose cells say a
/// sentence each is one.
#[test]
fn the_cells_of_a_table_of_sentences_stay_apart() {
    let doc = open(&fixture("edit/cv.pdf"));
    let found = texts(&doc, 6);
    assert_eq!(found.len(), 10, "{found:?}");
}

/// Sentences under one another in a column of a table that draws nothing, all
/// nearly as long as the longest: one in Arabic, or in small letters, looks as
/// if it went on from the one over it. Taken for one text, all the rows were
/// written again as running words when a cell was corrected.
#[test]
fn the_sentences_of_a_column_are_not_one_text() {
    let doc = open(&fixture("edit/tables-of-sentences.pdf"));
    for (page, typed) in typed("tables-of-sentences").into_iter().enumerate() {
        let found = texts(&doc, page);
        // Of names at the middle of taller cells nothing tells that they are
        // no lines of one text.
        let asked = |text: &&String| page < 4 || text.split(' ').count() > 1;
        let alone = |text: &&String| found.contains(&vec![text.to_string()]);
        let shared: Vec<&String> = (typed.iter().filter(asked))
            .filter(|text| !alone(text))
            .collect();
        assert_eq!(shared, Vec::<&String>::new(), "page {}", page + 1);
    }
}

/// The cells of a form or of questions and answers in which nothing is drawn,
/// each beginning with a small letter: read as one text, the next word of the
/// place of work moved up beside the name when that place was corrected. Where
/// a label leaves hardly any room before its answer the two were one text.
#[test]
fn a_cell_that_begins_with_a_small_letter_is_a_text_of_its_own() {
    let doc = open(&fixture("edit/small-letters.pdf"));
    for (page, typed) in typed("small-letters").into_iter().enumerate() {
        let found = texts(&doc, page).into_iter().map(|text| text.join("\n"));
        assert_eq!(sorted(found), sorted(typed), "page {}", page + 1);
    }
    for page in [2, 3] {
        each_line_corrected("small-letters", page);
    }
    // The longest label has no room for another word, and takes a second line.
    let bytes = fixture("edit/small-letters.pdf");
    for page in [0, 1] {
        for cell in &typed("small-letters")[page] {
            let mut should = typed("small-letters").swap_remove(page);
            let place = should.iter().position(|own| own == cell).unwrap();
            should[place] = with_a_word_twice(cell);
            let mut doc = open(&bytes);
            let was = texts(&doc, page);
            let (text, at) = find(&was, cell).unwrap();
            correct(&mut doc, page, text, at, &should[place]);
            let is = texts(&doc, page).into_iter().map(|text| text.join(" "));
            assert_eq!(sorted(is), sorted(should), "page {}", page + 1);
        }
    }
}

/// A browser draws the bullet of an item as a shape beside its first line.
#[test]
fn an_item_with_a_drawn_bullet_is_a_text_of_its_own() {
    assert_eq!(shared("browser-lists"), Vec::<Vec<String>>::new());
}

/// An icon beside the middle of a text or beside its last line, a frame of
/// dots and a column of them are no bullets, and the text goes on past them:
/// cut there, its first line was pushed far past the others by the next word.
#[test]
fn a_shape_beside_a_text_does_not_cut_it() {
    let doc = open(&fixture("edit/beside-a-text.pdf"));
    for (page, typed) in typed("beside-a-text").into_iter().enumerate() {
        let found = texts(&doc, page);
        let whole = |text: &String| found.contains(&vec![text.clone()]);
        let cut: Vec<&String> = typed.iter().filter(|text| !whole(text)).collect();
        assert_eq!(cut, Vec::<&String>::new(), "page {}: {found:?}", page + 1);
    }
    assert_eq!(shared("beside-a-text"), Vec::<Vec<String>>::new());
}

#[test]
fn a_cell_of_a_table_is_a_text_of_its_own() {
    let doc = open(&fixture("edit/line-ends.pdf"));
    for page in [1, 3] {
        let shared: Vec<_> = (texts(&doc, page).into_iter())
            .filter(|text| text.len() > 1)
            .collect();
        assert_eq!(shared, Vec::<Vec<String>>::new(), "page {}", page + 1);
    }
}

/// A heading close over a table without rules, and the first cell under it: in
/// letters the page draws itself the one was not seen to be larger, bolder or
/// of another colour, and where it is set as the cell is, its table took it
/// into the first row.
#[test]
fn a_heading_over_a_table_is_a_text_of_its_own() {
    assert_eq!(shared("headings-over-tables"), Vec::<Vec<String>>::new());
}

/// Every line of a page corrected, each in the file as it was: the page says
/// the new line and all the old ones, on the lines it had, and no letter of
/// another text has moved.
fn each_line_corrected(name: &str, page: usize) {
    let bytes = fixture(&format!("edit/{name}.pdf"));
    let doc = open(&bytes);
    let before = letters(&doc, page);
    let stood = baselines(&doc, page);
    let was = texts(&doc, page);
    let paragraphs = doc.paragraphs(page).unwrap();
    let mut wrong = vec![];
    for line in &typed(name)[page] {
        let new = with_a_word_twice(line);
        let Some((text, at)) = find(&was, line) else {
            wrong.push(format!("{line:?} is no line of its own"));
            continue;
        };
        let mut doc = open(&bytes);
        let another_face = correct(&mut doc, page, text, at, &new);

        let mut should: Vec<String> = was.iter().flatten().cloned().collect();
        let place = should.iter().position(|own| own == line).unwrap();
        should[place] = new.clone();
        let is = texts(&doc, page).into_iter().flatten();
        if sorted(is) != sorted(should) {
            wrong.push(format!("{new:?}: the page reads {:?}", texts(&doc, page)));
        }
        // A line of a paragraph may make another; a line by itself does not.
        let running = was[text].len() == 1 && line.len() > 60;
        if !running && baselines(&doc, page) != stood {
            wrong.push(format!("{new:?}: other lines than before"));
        }

        // The line's own letters may move, and those set in another face with
        // it.
        let (x, y, w, h) = paragraphs[text].bbox;
        let rows = was[text].len() as f32;
        let own = |g: &&PositionedGlyph| {
            let row = ((g.y - y) / (h / rows)).floor();
            let on_it = rows == 1.0 || row == at as f32 || another_face;
            (x - 1.0..=x + w + 1.0).contains(&g.x) && (y..=y + h).contains(&g.y) && on_it
        };
        let after = letters(&doc, page);
        let moved: String = (gone(&before, &after).iter())
            .filter(|g| !own(g))
            .filter_map(|g| g.text.as_deref())
            .collect();
        if !moved.is_empty() {
            wrong.push(format!("{new:?} moved {moved:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn correcting_a_line_of_a_letter_leaves_the_others() {
    each_line_corrected("line-ends", 0);
}

#[test]
fn correcting_a_line_of_an_arabic_letter_leaves_the_others() {
    each_line_corrected("line-ends", 2);
}

#[test]
fn correcting_a_cell_leaves_the_others() {
    each_line_corrected("line-ends", 1);
}

#[test]
fn correcting_a_cell_of_an_arabic_table_leaves_the_others() {
    each_line_corrected("line-ends", 3);
}

#[test]
fn correcting_an_item_with_a_drawn_bullet_leaves_the_others() {
    each_line_corrected("browser-lists", 0);
}

#[test]
fn correcting_an_arabic_item_with_a_drawn_bullet_leaves_the_others() {
    each_line_corrected("browser-lists", 1);
}

#[test]
fn correcting_a_text_beside_a_shape_leaves_the_others() {
    each_line_corrected("beside-a-text", 0);
}

#[test]
fn correcting_an_arabic_text_beside_a_shape_leaves_the_others() {
    each_line_corrected("beside-a-text", 1);
}

#[test]
fn correcting_a_cell_under_a_heading_leaves_the_heading() {
    let bytes = fixture("edit/headings-over-tables.pdf");
    let under = [
        ("المخزون", "الصنف"),
        ("بيانات التواصل لفروع المنطقة الشمالية", "الاسم"),
        ("Stock", "Item"),
        ("Contacts of the branches in the north", "Name"),
    ];
    let mut tried = 0;
    for page in 0..6 {
        let doc = open(&bytes);
        let (was, before) = (texts(&doc, page), letters(&doc, page));
        for (heading, cell) in under {
            let Some((text, at)) = find(&was, cell) else {
                continue;
            };
            let lines = doc.text_lines(page).unwrap();
            let line = lines.iter().find(|line| line.text == heading).unwrap();
            let mut doc = open(&bytes);
            correct(&mut doc, page, text, at, &with_a_word_twice(cell));
            let after = letters(&doc, page);
            let moved = gone(&before, &after).into_iter();
            let of_it = moved.filter(|g| (line.y..line.y + line.height).contains(&g.y));
            let said: Vec<_> = of_it.filter_map(|g| g.text.as_deref()).collect();
            assert!(said.is_empty(), "page {}, {heading:?}: {said:?}", page + 1);
            tried += 1;
        }
    }
    assert_eq!(tried, 12);
    for page in [0, 3, 5] {
        each_line_corrected("headings-over-tables", page);
    }
}

/// A paragraph beside the side column of a CV was cut into a text for each of
/// its lines where the other column had nothing beside one of them, and where
/// the two looked like the columns of a table: a longer correction of one line
/// ran on into the margin, and the others did not make room for it.
#[test]
fn a_paragraph_beside_another_column_runs_on_over_its_lines() {
    let bytes = fixture("edit/cv.pdf");
    let mut tried = 0;
    for (page, typed) in typed("cv").into_iter().enumerate() {
        let doc = open(&bytes);
        let was = texts(&doc, page);
        // The last page is a table.
        let long = typed.iter().filter(|text| text.chars().count() > 60);
        let long = long.filter(|_| page < 6);
        for text in long {
            let at = was.iter().position(|own| own[..] == [text.clone()]);
            let at = at.unwrap_or_else(|| panic!("page {}: {text:?} is cut", page + 1));
            let (first, rest) = text.split_once(' ').unwrap();
            let new = format!("{first} {first} {first} {first} {rest}");
            let mut doc = open(&bytes);
            correct(&mut doc, page, at, 0, &new);
            assert!(
                texts(&doc, page).contains(&vec![new.clone()]),
                "page {}: {new:?} is no longer one text: {:?}",
                page + 1,
                texts(&doc, page)
            );
            // Within its own column, and the other texts as they were.
            let is: Vec<String> = texts(&doc, page).into_iter().flatten().collect();
            let others = typed.iter().filter(|own| *own != text);
            let lost: Vec<_> = others.filter(|own| !is.contains(own)).collect();
            assert!(lost.is_empty(), "page {}, {new:?}: {lost:?}", page + 1);
            let wide = |doc: &Document, at: usize| doc.paragraphs(page).unwrap()[at].bbox.2;
            assert!(
                wide(&doc, at) <= wide(&open(&bytes), at) + 15.0,
                "page {}: {new:?} leaves its column",
                page + 1
            );
            tried += 1;
        }
    }
    assert_eq!(tried, 27);
}

/// The lines of a paragraph still make room for each other.
#[test]
fn a_paragraph_runs_on_over_its_lines() {
    let mut doc = open(&fixture("edit/line-ends.pdf"));
    let was = texts(&doc, 0);
    let text = (was
        .iter()
        .position(|t| t[0].starts_with("The gate of the yard")))
    .unwrap();
    let more = "looked at, and measured twice by both of our own men while no car was in it,";
    let new = was[text][0].replace("looked at", more);
    let lines = doc.text_lines(0).unwrap().len();
    correct(&mut doc, 0, text, 0, &new);
    assert_eq!(texts(&doc, 0)[text], [new], "one text, and no line ended");
    assert_eq!(doc.text_lines(0).unwrap().len(), lines + 1, "one line more");
}

/// The column of a table whose head and rows were one text: a line stands
/// through 900 and one under 750, and the table has its rules.
#[test]
fn a_column_of_a_ruled_table_keeps_its_rows() {
    let mut doc = open(&fixture("convert-quality/lined-words.pdf"));
    let was = texts(&doc, 0);
    let before = letters(&doc, 0);
    let rules = doc.drawing(0).unwrap().rules.len();
    let (text, at) = find(&was, "900").expect("a cell of its own");
    assert_eq!(was[text].len(), 1, "{:?}", was[text]);
    correct(&mut doc, 0, text, at, "9000");
    for other in ["Riyals", "750", "Fee", "Old fee", "New fee"] {
        assert!(find(&texts(&doc, 0), other).is_some(), "{other}");
    }
    let after = letters(&doc, 0);
    let moved: Vec<_> = (gone(&before, &after).into_iter())
        .filter_map(|g| g.text.as_deref())
        .filter(|said| !"900".contains(said))
        .collect();
    assert_eq!(moved, Vec::<&str>::new(), "nothing else moved");
    assert_eq!(
        doc.drawing(0).unwrap().rules.len(),
        rules,
        "every line stays"
    );
}

/// Moved, an address still has the lines its writer gave it, in a file that
/// was saved and opened again too.
#[test]
fn a_moved_address_keeps_its_lines() {
    for (page, by) in [(0, 40.0), (2, -40.0)] {
        let mut doc = open(&fixture("edit/line-ends.pdf"));
        let typed = typed("line-ends").swap_remove(page);
        let (text, _) = find(&texts(&doc, page), &typed[0]).unwrap();
        let args = json!({"page": page, "para": text, "by": [by, 12.0]});
        doc.call("text.move", &args.to_string(), vec![]).unwrap();

        let mut doc = open(&doc.save().unwrap());
        let was = texts(&doc, page);
        let (text, at) = find(&was, &typed[2]).expect("a line as before");
        assert_eq!(was[text], typed[..4], "page {}", page + 1);
        let new = with_a_word_twice(&typed[2]);
        correct(&mut doc, page, text, at, &new);
        let (text, _) = find(&texts(&doc, page), &new).unwrap();
        let should = [&typed[0], &typed[1], &new, &typed[3]].map(String::clone);
        assert_eq!(texts(&doc, page)[text], should, "page {}", page + 1);
    }
}
