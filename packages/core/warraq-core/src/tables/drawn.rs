//! Tables drawn here glyph by glyph, as an office program or a browser
//! writes them, and read back: every value must come out under its heading.
use warraq_text::{reconstruct_lines, Direction, PositionedGlyph};

use super::{page_items, Drawn, FoundTable, PageItem};

const SIZE: f32 = 10.0;
/// Every letter's width, and a space's.
const WIDE: f32 = 5.0;
const SPACE: f32 = 3.0;
/// Between a rule and the text set against it.
const PAD: f32 = 1.4;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Align {
    Left,
    Right,
    Centre,
}

#[derive(Default)]
struct Page {
    glyphs: Vec<PositionedGlyph>,
    drawn: Vec<Drawn>,
}

fn wide(c: char) -> f32 {
    if c == ' ' {
        SPACE
    } else {
        WIDE
    }
}

fn width(text: &str) -> f32 {
    text.chars().map(wide).sum()
}

impl Page {
    /// `text` in one go from `x` on, its baseline at `y`: Arabic from its
    /// right end leftwards, anything else rightwards.
    fn text(&mut self, text: &str, x: f32, y: f32) {
        let arabic = text.chars().any(|c| ('\u{600}'..'\u{660}').contains(&c));
        let mut pen = if arabic { x + width(text) } else { x };
        for c in text.chars() {
            let from = if arabic { pen - wide(c) } else { pen };
            pen = if arabic { from } else { pen + wide(c) };
            self.glyphs.push(PositionedGlyph {
                x: from,
                y,
                angle: 0.0,
                size: SIZE,
                advance: wide(c),
                text: Some(c.to_string()),
                gid: 0,
                font: 0,
            });
        }
    }

    /// `text` in the cell from `left` to `right`.
    fn cell(&mut self, text: &str, (left, right): (f32, f32), y: f32, align: Align) {
        let x = match align {
            Align::Left => left + PAD,
            Align::Right => right - PAD - width(text),
            Align::Centre => (left + right - width(text)) / 2.0,
        };
        self.text(text, x, y);
    }

    fn rule(&mut self, horizontal: bool, at: f32, from: f32, to: f32) {
        self.drawn.push(Drawn {
            horizontal,
            at,
            from,
            to,
        });
    }

    /// Rules round every cell between `xs` and `ys`.
    fn grid(&mut self, xs: &[f32], ys: &[f32]) {
        for y in ys {
            self.rule(true, *y, xs[0], xs[xs.len() - 1]);
        }
        for x in xs {
            self.rule(false, *x, ys[0], ys[ys.len() - 1]);
        }
    }

    fn items(&self) -> Vec<PageItem> {
        page_items(&reconstruct_lines(&self.glyphs), &self.glyphs, &self.drawn)
    }

    fn table(&self) -> FoundTable {
        let items = self.items();
        match <[PageItem; 1]>::try_from(items) {
            Ok([PageItem::Table(table)]) => table,
            other => panic!("one table and nothing else: {other:#?}"),
        }
    }
}

/// What a table's cells say, left to right as drawn; "·" where a merged
/// cell covers.
fn read(table: &FoundTable) -> Vec<Vec<&str>> {
    table
        .grid
        .iter()
        .map(|row| {
            row.iter()
                .map(|c| c.as_ref().map_or("·", |c| c.text.as_str()))
                .collect()
        })
        .collect()
}

/// The edges of columns `widths` wide from x = 50 on.
fn edges(widths: &[f32]) -> Vec<f32> {
    let mut xs = vec![50.0];
    for w in widths {
        xs.push(xs[xs.len() - 1] + w);
    }
    xs
}

/// An Arabic staff list as LibreOffice draws it: the name ends at the right
/// of its cell and the number begins at the left of the next, so only the
/// rule between them parts the two: the room is a quarter of an em.
#[test]
fn a_number_and_a_name_close_to_one_rule_stay_in_their_own_cells() {
    // Left to right as drawn: deduction, salary, name, number.
    let rows = [
        ["الخصم", "الراتب", "الاسم", "م"],
        ["(100)", "5000.50", "محمد العتيبي", "1"],
        ["(250)", "12000.00", "سارة القحطاني", "12"],
        ["", "7300.25", "خالد", "123"],
    ];
    let xs = edges(&[40.0, 45.0, 65.0, 20.0]);
    let ys: Vec<f32> = (0..=rows.len()).map(|r| 100.0 + 15.0 * r as f32).collect();
    let mut page = Page::default();
    page.grid(&xs, &ys);
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate().rev() {
            // The number's cell begins where the name's text ends.
            let align = if c == 3 { Align::Left } else { Align::Right };
            page.cell(text, (xs[c], xs[c + 1]), ys[r] + 11.0, align);
        }
    }
    let table = page.table();
    assert!(table.ruled, "its columns come from its rules");
    assert_eq!(table.direction, Direction::Rtl);
    assert_eq!(read(&table), rows);
}

/// Every alignment, both directions, narrow columns and wide, some cells
/// empty: the rules alone say where the columns are.
#[test]
fn a_ruled_tables_columns_do_not_depend_on_how_its_cells_are_set() {
    let english = [
        ["No", "Name", "Amount", "Note"],
        ["1", "Ali Hassan", "1,250.00", "paid"],
        ["22", "Mona", "-75.50", ""],
        ["333", "", "12%", "late 2"],
    ];
    let arabic = [
        ["ملاحظة", "المبلغ", "الاسم", "م"],
        ["دفع", "1,250.00", "علي", "1"],
        ["", "75.50", "منى", "22"],
        ["متاخر", "12", "", "333"],
    ];
    let mut read_tables = 0;
    for rows in [english, arabic] {
        for room in [2.0 * PAD, 3.0 * PAD, 40.0] {
            let widths: Vec<f32> = (0..4)
                .map(|c| rows.iter().map(|r| width(r[c])).fold(0.0, f32::max) + room)
                .collect();
            let xs = edges(&widths);
            let ys: Vec<f32> = (0..=rows.len()).map(|r| 100.0 + 15.0 * r as f32).collect();
            for words in [Align::Left, Align::Right, Align::Centre] {
                for figures in [Align::Left, Align::Right, Align::Centre] {
                    let mut page = Page::default();
                    page.grid(&xs, &ys);
                    for (r, row) in rows.iter().enumerate() {
                        for (c, text) in row.iter().enumerate() {
                            let figure = text.starts_with(|c: char| c.is_ascii_digit() || c == '-');
                            let align = if figure { figures } else { words };
                            page.cell(text, (xs[c], xs[c + 1]), ys[r] + 11.0, align);
                        }
                    }
                    let table = page.table();
                    let at = format!("words {words:?}, figures {figures:?}, room {room}");
                    assert!(table.ruled, "{at}");
                    assert_eq!(read(&table), rows, "{at}");
                    read_tables += 1;
                }
            }
        }
    }
    assert_eq!(read_tables, 54);
}

/// A sheet lets a long text run over the empty cell beside it.
#[test]
fn a_text_running_over_its_rule_stays_under_its_own_heading() {
    let xs = edges(&[60.0, 60.0, 60.0]);
    let ys = [100.0, 115.0, 130.0, 145.0, 160.0];
    let rows = [
        ["Item", "Colour", "Price"],
        ["Paper", "white", "12.00"],
        ["A very long name", "", "3.50"],
        ["Ink", "black", "7.25"],
    ];
    let mut page = Page::default();
    page.grid(&xs, &ys);
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let align = if c == 2 { Align::Right } else { Align::Left };
            page.cell(text, (xs[c], xs[c + 1]), ys[r] + 11.0, align);
        }
    }
    let table = page.table();
    assert!(table.ruled);
    assert_eq!(read(&table), rows);
}

/// Only the heading is boxed; rules across carry on below it.
#[test]
fn rows_under_a_boxed_heading_take_its_columns() {
    let xs = edges(&[60.0, 80.0, 50.0]);
    let ys = [100.0, 115.0, 130.0, 145.0, 160.0];
    let rows = [
        ["Item", "Colour", "Price"],
        ["Paper", "white", "12.00"],
        ["Ink", "", "3.50"],
        ["Pens", "blue", "7.25"],
    ];
    let mut page = Page::default();
    page.grid(&xs, &ys[..2]);
    for y in &ys[2..] {
        page.rule(true, *y, xs[0], xs[3]);
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let align = if c == 2 { Align::Right } else { Align::Left };
            page.cell(text, (xs[c], xs[c + 1]), ys[r] + 11.0, align);
        }
    }
    let table = page.table();
    assert!(table.ruled);
    assert_eq!(read(&table), rows);
}

/// As a ledger is ruled: lines down the page, none between its rows.
#[test]
fn rules_down_the_page_alone_make_columns() {
    let xs = edges(&[25.0, 60.0, 50.0]);
    let rows = [
        ["No", "Item", "Price"],
        ["1", "Paper", "12.00"],
        ["2", "Ink", "3.50"],
        ["3", "Pens", "7.25"],
        ["4", "Clips", "1.10"],
    ];
    let mut page = Page::default();
    for x in &xs {
        page.rule(false, *x, 100.0, 175.0);
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let align = if c == 2 { Align::Right } else { Align::Left };
            let y = 111.0 + 15.0 * r as f32;
            page.cell(text, (xs[c], xs[c + 1]), y, align);
        }
    }
    assert_eq!(read(&page.table()), rows);
}

/// Rows of texts on the columns `xs`, 15 points each from `top` on: words at
/// the left of their cells, the last column's figures at the right.
fn write(page: &mut Page, xs: &[f32], top: f32, rows: &[&[&str]]) {
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let last = c + 1 == row.len();
            let align = if last { Align::Right } else { Align::Left };
            let y = top + 11.0 + 15.0 * r as f32;
            page.cell(text, (xs[c], xs[c + 1]), y, align);
        }
    }
}

const STAFF: [&[&str]; 6] = [
    &["ID", "Name", "Days", "Net"],
    &["10", "Mona", "23", "69.35"],
    &["11", "Ali Omar", "7", "61.10"],
    &["12", "Sara", "12", "8.90"],
    &["13", "Noura", "30", "17.25"],
    &["14", "Khalid", "2", "44.00"],
];

/// "Employee | Amounts" over the headings: the rules between the columns
/// each of them spans begin under it.
#[test]
fn a_heading_over_several_columns_does_not_cut_the_table_apart() {
    for draw_heading in [true, false] {
        let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
        let mut page = Page::default();
        for (k, x) in xs.iter().enumerate() {
            let top = if k % 2 == 0 { 100.0 } else { 115.0 };
            // In a piece to each row, as a browser draws them.
            for r in 0..7 {
                let from = 100.0 + 15.0 * r as f32;
                if from >= top {
                    page.rule(false, *x, from, from + 15.0);
                }
            }
        }
        if draw_heading {
            page.cell("Employee", (xs[0], xs[2]), 111.0, Align::Centre);
            page.cell("Amounts", (xs[2], xs[4]), 111.0, Align::Centre);
        }
        write(&mut page, &xs, 115.0, &STAFF);
        let table = page.table();
        let rows = read(&table);
        assert!(table.ruled);
        if draw_heading {
            assert_eq!(rows[0], ["Employee", "·", "Amounts", "·"]);
        }
        assert_eq!(rows[1..], STAFF);
    }
}

/// Every other row shaded cell by cell, the heading too; the rows between
/// draw nothing, and nor does the last.
#[test]
fn the_plain_rows_of_a_striped_table_are_not_lost() {
    let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
    let mut page = Page::default();
    for r in [0, 2, 4] {
        let top = 100.0 + 15.0 * r as f32;
        page.grid(&xs, &[top, top + 15.0]);
    }
    write(&mut page, &xs, 100.0, &STAFF);
    assert_eq!(read(&page.table()), STAFF);
}

/// Two tables on the same columns with a title between them stay two.
#[test]
fn a_title_between_two_tables_does_not_join_them() {
    let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
    let mut page = Page::default();
    page.grid(&xs, &[100.0, 115.0, 130.0]);
    write(&mut page, &xs, 100.0, &STAFF[..2]);
    page.text("Second branch", 52.0, 141.0);
    page.grid(&xs, &[145.0, 160.0, 175.0]);
    write(&mut page, &xs, 145.0, &STAFF[..2]);
    let items = page.items();
    let tables = |i: &&PageItem| matches!(i, PageItem::Table(_));
    assert_eq!((items.iter().filter(tables).count(), items.len()), (2, 3));
}

/// A shaded heading and one frame round everything under it.
#[test]
fn rows_inside_one_frame_take_the_columns_of_their_heading() {
    let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
    let mut page = Page::default();
    page.grid(&xs, &[100.0, 115.0]);
    page.grid(&[xs[0], xs[4]], &[100.0, 190.0]);
    write(&mut page, &xs, 100.0, &STAFF);
    assert_eq!(read(&page.table()), STAFF);
}

/// A shaded heading, and rules between the columns that run on under it.
#[test]
fn rules_down_under_a_shaded_heading_reach_to_their_ends() {
    let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
    let mut page = Page::default();
    page.grid(&xs, &[100.0, 115.0]);
    for x in &xs {
        page.rule(false, *x, 100.0, 190.0);
    }
    write(&mut page, &xs, 100.0, &STAFF);
    assert_eq!(read(&page.table()), STAFF);
}

/// Rules between the rows only: the second line of a cell is its row's.
#[test]
fn a_cell_of_two_lines_between_two_rules_stays_one_row() {
    let xs = edges(&[90.0, 60.0, 60.0]);
    let mut page = Page::default();
    for y in [100.0, 115.0, 145.0, 160.0, 175.0] {
        page.rule(true, y, xs[0], xs[3]);
    }
    write(
        &mut page,
        &xs,
        100.0,
        &[&["Item", "Qty", "Price"], &["Service of", "159", "79.50"]],
    );
    page.text("the building", xs[0] + PAD, 138.0);
    write(
        &mut page,
        &xs,
        145.0,
        &[&["Desk", "308", "17.50"], &["Ink", "33", "32.50"]],
    );
    let table = page.table();
    assert_eq!(
        read(&table),
        [
            ["Item", "Qty", "Price"],
            ["Service of the building", "159", "79.50"],
            ["Desk", "308", "17.50"],
            ["Ink", "33", "32.50"],
        ]
    );
    assert_eq!(table.heights.len(), 4);
}

/// Settings, one to a line: "this = that".
#[test]
fn a_list_of_equations_is_no_table() {
    let mut page = Page::default();
    for (r, (name, value)) in [("Upload", "yes"), ("Search", "no"), ("Filter", "yes")]
        .iter()
        .enumerate()
    {
        let y = 111.0 + 15.0 * r as f32;
        page.text(name, 50.0, y);
        page.text(&format!("= {value}"), 110.0, y);
    }
    let items = page.items();
    let line = |i: &PageItem| matches!(i, PageItem::Line { .. });
    assert!(items.iter().all(line), "{items:#?}");
}

/// Without rules a number and the name beside it are as close as two words:
/// what is above and below them says they are two columns.
#[test]
fn columns_a_hair_apart_without_rules_are_not_glued() {
    let rows = [
        ["Price", "Name", "No"],
        ["12.00", "علي", "11"],
        ["13.50", "منى", "12"],
        ["27.25", "عمر", "13"],
        ["31.10", "نور", "14"],
        ["45.00", "فهد", "15"],
    ];
    // Names against the right of their column, numbers at the left of
    // theirs: 2.8 points between them, less than a space is wide.
    let xs = edges(&[60.0, 80.0, 40.0]);
    let mut page = Page::default();
    for (r, row) in rows.iter().enumerate() {
        let y = 111.0 + 15.0 * r as f32;
        page.cell(row[0], (xs[0], xs[1]), y, Align::Left);
        page.cell(row[1], (xs[1], xs[2]), y, Align::Right);
        page.cell(row[2], (xs[2], xs[3]), y, Align::Left);
    }
    // The page draws the spaces of its text.
    page.text("Prices of the day", 50.0, 60.0);
    let items = page.items();
    let Some(PageItem::Table(table)) = items.last() else {
        panic!("a table: {items:#?}");
    };
    assert!(!table.ruled);
    assert_eq!(read(table), rows);
}

/// A page set sideways holds the table it holds when turned upright, and
/// makes no claim about where on the page it is.
#[test]
fn a_table_on_a_page_set_sideways_is_read_as_it_is_read() {
    let rows = [["Item", "Price"], ["Paper", "12.00"], ["Ink", "3.50"]];
    let xs = edges(&[60.0, 60.0]);
    let ys = [100.0, 115.0, 130.0, 145.0];
    let mut page = Page::default();
    page.grid(&xs, &ys);
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            page.cell(text, (xs[c], xs[c + 1]), ys[r] + 11.0, Align::Left);
        }
    }
    assert!(page.table().placed);
    // A quarter turn: what ran along the page climbs it.
    let foot = 800.0;
    for g in &mut page.glyphs {
        (g.x, g.y, g.angle) = (g.y, foot - g.x, std::f32::consts::FRAC_PI_2);
    }
    for r in &mut page.drawn {
        if r.horizontal {
            (r.from, r.to) = (foot - r.to, foot - r.from);
        } else {
            r.at = foot - r.at;
        }
        r.horizontal = !r.horizontal;
    }
    let table = page.table();
    assert!(table.ruled && !table.placed);
    assert_eq!(read(&table), rows);
}

/// Shading behind some words of a paragraph, a box beside a box.
#[test]
fn shading_behind_words_is_no_table() {
    let mut page = Page::default();
    for r in 0..3 {
        let y = 111.0 + 15.0 * r as f32;
        page.text("one two three four five six seven", 50.0, y);
    }
    // Behind "two three" and "four five", on every line.
    page.grid(&[67.0, 111.5, 156.5], &[100.0, 115.0, 130.0, 145.0]);
    let items = page.items();
    assert!(
        items.iter().all(|i| matches!(i, PageItem::Line { .. })),
        "{items:#?}"
    );
}

/// Whatever numbers a file gives, reading its tables ends and never panics.
#[test]
fn places_no_page_has_do_no_harm() {
    let odd = [f32::NAN, f32::INFINITY, -1e30, 1e30, 0.0, 120.0];
    for a in odd {
        for b in odd {
            let mut page = Page::default();
            page.grid(&[50.0, 110.0, 170.0], &[100.0, 115.0, 130.0]);
            page.text("ab", 60.0, 111.0);
            page.text("12", 120.0, 111.0);
            page.text("cd", 60.0, 126.0);
            page.text("34", a, 126.0);
            for g in page.glyphs.iter_mut().skip(6) {
                g.y = b;
                g.advance = a;
            }
            page.rule(true, a, b, 170.0);
            page.rule(false, 110.0, a, b);
            page.items();
            for g in &mut page.glyphs {
                (g.size, g.angle) = (b, a);
            }
            page.items();
        }
    }
}
