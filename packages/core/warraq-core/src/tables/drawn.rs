//! Tables drawn here glyph by glyph, as an office program or a browser
//! writes them, and read back: every value must come out under its heading.
use warraq_text::{reconstruct_lines, Direction, PositionedGlyph};

use super::{page_items, Drawn, FoundTable, PageItem};

mod broken;
mod names;
mod titles;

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
    /// The font the next text is set in.
    font: u32,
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
                font: self.font,
                typed: false,
                told: None,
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

/// As Word's "list" styles: a shaded heading and one frame round it and its
/// rows, whose sides stand a hair beside the shading's. Two such tables, one
/// under the other, had their sides read as one line from the first to the
/// second, and came out as one table (2027-01-01).
#[test]
fn two_framed_tables_with_shaded_headings_stay_two() {
    let xs = edges(&[30.0, 60.0, 35.0, 45.0]);
    for title in [None, Some("Second branch")] {
        for aside in [-0.3, 0.0, 0.3] {
            let mut page = Page::default();
            let foot = 100.0 + 15.0 * STAFF.len() as f32;
            for top in [100.0, foot + 20.0] {
                page.grid(&xs, &[top, top + 15.0]);
            }
            for top in [100.0, foot + 20.0] {
                let sides = [xs[0] + aside, xs[4] + aside];
                page.grid(&sides, &[top + 0.2, top + foot - 100.0]);
                write(&mut page, &xs, top, &STAFF);
            }
            if let Some(title) = title {
                page.text(title, 52.0, foot + 13.0);
            }
            let items = page.items();
            let tables: Vec<_> = (items.iter())
                .filter_map(|i| match i {
                    PageItem::Table(table) => Some(read(table)),
                    PageItem::Line { .. } => None,
                })
                .collect();
            assert_eq!(tables, [STAFF, STAFF], "{title:?} {aside}");
            assert_eq!(items.len(), 2 + title.iter().len(), "{title:?} {aside}");
        }
    }
}

/// Two rows in a frame under a shaded heading have no rule between them, and
/// were read as one row of two lines (2027-01-01). So were three rows with no
/// column of figures.
#[test]
fn a_framed_table_of_two_rows_keeps_them_apart() {
    let words: [&[&str]; 4] = [
        &["Name", "City", "State"],
        &["Saad", "Jeddah", "Late"],
        &["Nora", "Abha", "Good"],
        &["Majed", "Tabuk", "New"],
    ];
    let xs = edges(&[60.0, 60.0, 50.0]);
    let staff = edges(&[30.0, 60.0, 35.0, 45.0]);
    for down in [false, true] {
        let drawn = |xs: &[f32], rows: &[&[&str]]| {
            let (mut page, foot) = (Page::default(), 100.0 + 15.0 * rows.len() as f32);
            page.grid(xs, &[100.0, 115.0]);
            page.grid(&[xs[0], xs[xs.len() - 1]], &[100.0, foot]);
            if down {
                page.grid(xs, &[100.0, foot]);
            }
            write(&mut page, xs, 100.0, rows);
            page.table()
        };
        assert_eq!(read(&drawn(&staff, &STAFF[..3])), STAFF[..3], "{down}");
        assert_eq!(read(&drawn(&xs, &words[..3])), words[..3], "{down}");
        assert_eq!(read(&drawn(&xs, &words)), words, "{down}");
    }
}

/// One row whose cells take two lines each is still one: its text goes on with
/// a small letter, or it has its room over and under both lines.
#[test]
fn a_framed_row_of_cells_of_two_lines_stays_one() {
    let xs = edges(&[60.0, 60.0]);
    let goes_on: [&[&str]; 2] = [
        &["Main branch", "Two parts"],
        &["near the port", "are missing"],
    ];
    let by_hand: [&[&str]; 2] = [&["Prepared", "Checked"], &["Ali Hassan", "Nora Saad"]];
    for (lines, room) in [(goes_on, 0.0), (goes_on, 4.0), (by_hand, 4.0)] {
        let mut page = Page::default();
        page.grid(&xs, &[100.0, 115.0]);
        page.grid(&[xs[0], xs[2]], &[100.0, 145.0 + 2.0 * room]);
        write(&mut page, &xs, 100.0, &[&["Name", "State"]]);
        write(&mut page, &xs, 115.0 + room, &lines);
        assert_eq!(page.table().heights.len(), 2, "{lines:?} {room}");
    }
}

/// A row whose cells were broken by hand looks the same as two rows when the
/// text has no room round it. A program writes a cell whole before the next,
/// so the order of the letters in the file says which it is (2027-01-01).
#[test]
fn what_is_drawn_cell_by_cell_is_one_row_and_line_by_line_is_two() {
    let lines: [&[&str]; 2] = [&["Prepared", "Checked"], &["Ali Hassan", "Nora Saad"]];
    // As wide as the widest text, so no line had room for another word.
    let xs = edges(&[width("Ali Hassan") + 6.0, width("Nora Saad") + 6.0]);
    let rows = |by_cell: bool, step: f32| {
        let mut page = Page::default();
        page.grid(&xs, &[100.0, 112.0]);
        page.grid(&[xs[0], xs[2]], &[100.0, 112.0 + 2.0 * step]);
        page.cell("Name", (xs[0], xs[1]), 109.0, Align::Left);
        page.cell("State", (xs[1], xs[2]), 109.0, Align::Left);
        for k in 0..4 {
            let (c, l) = if by_cell {
                (k / 2, k % 2)
            } else {
                (k % 2, k / 2)
            };
            let y = 121.0 + step * l as f32;
            page.cell(lines[l][c], (xs[c], xs[c + 1]), y, Align::Left);
        }
        page.table().heights.len()
    };
    let both = |step: f32| (rows(false, step), rows(true, step));
    assert_eq!((both(12.0), both(16.0)), ((3, 2), (3, 2)));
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

/// Rows whose cells hold several lines, parted by a newline: twelve points
/// from line to line and `apart` more between rows, each cell's lines at the
/// top of its row or at its middle. What comes back is where each row ends.
fn write_lines(
    page: &mut Page,
    (xs, top): (&[f32], f32),
    rows: &[&[&str]],
    (apart, middle): (f32, bool),
    aligns: &[Align],
) -> Vec<f32> {
    let mut ys = vec![top];
    for row in rows {
        let from = ys[ys.len() - 1];
        let most = row.iter().map(|c| c.split('\n').count()).max().unwrap_or(1);
        for (c, text) in row.iter().enumerate() {
            let own = text.split('\n').count();
            let down = if middle {
                (most - own) as f32 * 6.0
            } else {
                0.0
            };
            for (k, line) in text.split('\n').enumerate() {
                let y = from + 9.0 + apart / 2.0 + down + 12.0 * k as f32;
                page.cell(line, (xs[c], xs[c + 1]), y, aligns[c]);
            }
        }
        ys.push(from + 12.0 * most as f32 + apart);
    }
    ys
}

/// `rows` with each cell's lines in one.
fn whole(rows: &[&[&str]]) -> Vec<Vec<String>> {
    let cell = |c: &&str| c.replace("-\n", "-").replace('\n', " ");
    rows.iter()
        .map(|row| row.iter().map(cell).collect())
        .collect()
}

const ORDERS: [&[&str]; 6] = [
    &["Ref", "Supplier", "Service", "Due"],
    &["P-1", "Green Valley\nFoods", "Hosting", "120.50"],
    &["P-2", "Orbit", "Design of the\nsummer\nbooklet", "75.00"],
    &["P-3", "Delta Print\nHouse", "Desk lamps", "9.25"],
    &["P-4", "Orbit", "Fuel", "310.00"],
    &["P-5", "Falcon Cargo", "Yearly check\nof lifts", "42.00"],
];
const ORDER_WIDTHS: [f32; 4] = [40.0, 90.0, 90.0, 50.0];
const ORDER_SET: [Align; 4] = [Align::Left, Align::Left, Align::Centre, Align::Right];

/// No rules at all: the lines of one cell stand closer than two rows do,
/// and a title and a note close by are of neither.
#[test]
fn cells_of_several_lines_without_rules_stay_in_their_rows() {
    for middle in [false, true] {
        let mut page = Page::default();
        page.text("Orders of the month", 50.0, 95.0);
        let at = (&edges(&ORDER_WIDTHS)[..], 110.0);
        let ys = write_lines(&mut page, at, &ORDERS, (8.0, middle), &ORDER_SET);
        page.text("Figures are in riyals", 50.0, ys[ys.len() - 1] + 12.0);
        let items = page.items();
        let [PageItem::Line { .. }, PageItem::Table(table), PageItem::Line { .. }] = &items[..]
        else {
            panic!("a title, one table and a note, middle {middle}: {items:#?}");
        };
        assert_eq!(read(table), whole(&ORDERS), "middle {middle}");
    }
}

/// Rows set as close as the lines in them: each short line goes on the cell
/// it was broken in.
#[test]
fn rows_no_further_apart_than_lines_are_told_by_their_broken_cells() {
    let mut page = Page::default();
    let widths = [40.0, 70.0, 75.0, 50.0];
    let at = (&edges(&widths)[..], 110.0);
    let set = [Align::Left, Align::Left, Align::Left, Align::Right];
    write_lines(&mut page, at, &ORDERS, (0.0, false), &set);
    assert_eq!(read(&page.table()), whole(&ORDERS));
}

/// A number too long for its column is one number again; two numbers one
/// over the other are two.
#[test]
fn a_number_broken_in_a_narrow_column_is_whole_again() {
    let rows: [&[&str]; 5] = [
        &["No", "Hours", "Amount"],
        &["PO-\n2041", "435", "7,077,532.9\n7"],
        &["PO-\n2042", "763", "1,016,954.\n75"],
        &["R-7", "709", "48,389.25"],
        &["R-8", "12", "2,370,739.\n25"],
    ];
    let mut want = whole(&rows);
    want[1][2] = "7,077,532.97".into();
    want[2][2] = "1,016,954.75".into();
    want[4][2] = "2,370,739.25".into();
    let set = [Align::Left, Align::Left, Align::Right];
    let xs = edges(&[40.0, 40.0, 68.0]);
    for ruled in [false, true] {
        let mut page = Page::default();
        let ys = write_lines(&mut page, (&xs, 110.0), &rows, (8.0, false), &set);
        if ruled {
            page.grid(&xs, &ys);
        }
        assert_eq!(read(&page.table()), want, "ruled {ruled}");
    }
}

/// A heading shaded on its own, the rows under it plain, with a frame round
/// the whole table or without one.
#[test]
fn plain_rows_of_several_lines_go_on_under_a_shaded_heading() {
    let xs = edges(&ORDER_WIDTHS);
    let set = [Align::Left, Align::Left, Align::Left, Align::Right];
    for framed in [false, true] {
        let mut page = Page::default();
        let ys = write_lines(&mut page, (&xs, 110.0), &ORDERS, (8.0, false), &set);
        page.grid(&xs, &ys[..2]);
        if framed {
            page.grid(&[xs[0], xs[4]], &[ys[0], ys[6]]);
        }
        assert_eq!(read(&page.table()), whole(&ORDERS), "framed {framed}");
    }
}

/// Only rules down, a row with no figure in its last column: it is not
/// joined to the row above it.
#[test]
fn a_row_with_a_blank_cell_between_rules_down_stays_a_row() {
    let rows: [&[&str]; 6] = [
        &["No", "Hours", "Rate", "Amount"],
        &["INV-\n41", "435", "15.25", "6,633.75"],
        &["R-42", "763", "47.25", ""],
        &["PO-43", "220", "49.25", "10,835.00"],
        &["INV-\n44", "709", "68.25", "48,389.25"],
        &["R-45", "", "62.25", "47,621.25"],
    ];
    let xs = edges(&[30.0, 40.0, 40.0, 60.0]);
    let mut page = Page::default();
    let ys = write_lines(
        &mut page,
        (&xs, 110.0),
        &rows,
        (2.0, false),
        &[Align::Right; 4],
    );
    for x in &xs {
        page.rule(false, *x, ys[0], ys[6]);
    }
    assert_eq!(read(&page.table()), whole(&rows));
}

/// Columns set to different sides, some headings to the other one: numbers
/// end where the next column's words begin, and stand under no heading.
/// Every column keeps its own, with no blank one and no two in one.
#[test]
fn columns_set_to_different_sides_keep_their_own_headings() {
    let rows: [&[&str]; 7] = [
        &["No", "Item", "Qty", "Price", "Total", "Notes"],
        &["1", "Lamp", "70", "20,100.50", "211,055.25", ""],
        &[
            "2",
            "Bookshelf for files",
            "239",
            "29,745.50",
            "66,376.18",
            "OK",
        ],
        &["3", "Ink", "316", "62.50", "2,962.50", "(12.50)"],
        &["4", "Printer 4020", "266", "19,033.50", "759,436.65", ""],
        &["5", "Desk", "72", "56.50", "610.20", "(12.50)"],
        &["6", "Paper", "327", "7.50", "367.88", "-5%"],
    ];
    // Where each column's heading begins, and its texts begin or end.
    let headings = [50.0, 132.0, 240.0, 292.0, 372.0, 490.0];
    let texts = [(115.0, true), (132.0, false), (281.0, true)];
    let texts = [&texts[..], &[(362.0, true), (440.0, true), (451.0, false)]].concat();
    let mut page = Page::default();
    for (r, row) in rows.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            let x = match texts[c] {
                _ if r == 0 => headings[c],
                (end, true) => end - width(text),
                (start, _) => start,
            };
            page.text(text, x, 119.0 + 21.0 * r as f32);
        }
    }
    // The page draws the spaces of its text.
    page.text("Stock of the month", 50.0, 60.0);
    let items = page.items();
    let Some(PageItem::Table(table)) = items.last() else {
        panic!("a table: {items:#?}");
    };
    assert_eq!(read(table), rows);
}

/// Two long texts that come close to the numbers beside them do not make
/// one column of two that every other row holds apart.
#[test]
fn two_long_texts_do_not_glue_their_column_to_the_next() {
    let rows: [&[&str]; 11] = [
        &["ID", "Item", "Days", "Net"],
        &["234", "Loan", "30", "189.22"],
        &["241", "End of service award for staff", "27", "44,803.31"],
        &["248", "Basic salary", "2", "4,792.11"],
        &["255", "Overtime", "28", "1,376.85"],
        &["262", "Housing", "25", "26,140.61"],
        &["269", "End of service award for staff", "15", "12,192.87"],
        &["276", "Transport", "1", "25,526.66"],
        &["283", "Insurance", "22", "54,879.45"],
        &["290", "Overtime", "19", "53,572.69"],
        &["297", "Transport", "30", "9,120.05"],
    ];
    let long = 80.0 + width(rows[2][1]);
    let mut page = Page::default();
    for (r, row) in rows.iter().enumerate() {
        let y = 119.0 + 17.0 * r as f32;
        page.text(row[0], 50.0, y);
        page.text(row[1], 80.0, y);
        page.text(row[2], long + 8.0 + 10.0 - width(row[2]), y);
        page.text(row[3], long + 80.0 - width(row[3]), y);
    }
    assert_eq!(read(&page.table()), rows);
}

/// Every second row shaded, and the plain ones at both ends of the table:
/// the heading over the first stripe is of it too.
#[test]
fn a_plain_heading_over_the_first_stripe_is_of_its_table() {
    let xs = edges(&[70.0, 60.0, 50.0]);
    let rows: [&[&str]; 7] = [
        &["Item", "City", "Count"],
        &["Lamp", "Medina", "4"],
        &["Chair", "Taif", "12"],
        &["Desk", "Abha", "7"],
        &["Rug", "Medina", "31"],
        &["Shelf", "Taif", "5"],
        &["Board", "Abha", "9"],
    ];
    let mut page = Page::default();
    write(&mut page, &xs, 100.0, &rows);
    for r in [1.0, 3.0, 5.0] {
        page.grid(&xs, &[100.0 + 15.0 * r, 115.0 + 15.0 * r]);
    }
    assert_eq!(read(&page.table()), rows);
}

/// A cell of the first row with room between its words, in a table with a
/// row of more texts: put together again it reads as its line does, right to left.
#[test]
fn an_arabic_cell_keeps_the_order_of_its_words() {
    let rows: [[&str; 3]; 6] = [
        ["10", "", "1"],
        ["20", "عبدالله", "2"],
        ["30", "عبدالعزيز", "3"],
        ["40", "عبدالرحمن", "4"],
        ["50", "ابوبكر", "5"],
        ["60", "عبدالكريم", "6"],
    ];
    let mut page = Page::default();
    page.text("Names of the staff", 50.0, 60.0);
    for (r, [pay, name, no]) in rows.iter().enumerate() {
        let y = 111.0 + 15.0 * r as f32;
        page.text(no, 250.0, y);
        if r == 0 {
            page.text("محمد", 199.0, y);
            page.text("سعد", 177.0, y);
        } else {
            page.text(name, 219.0 - width(name), y);
        }
        page.text(pay, 60.0, y);
        if r == 3 {
            page.text("5", 82.0, y);
        }
    }
    let items = page.items();
    let Some(PageItem::Table(table)) = items.last() else {
        panic!("a table: {items:#?}");
    };
    let first = read(table)[0].join(" ");
    assert!(first.contains("محمد سعد"), "{first}");
}

const PEOPLE: [[&str; 3]; 4] = [
    ["Name", "Branch", "Salary"],
    ["Suad", "Riyadh", "9500"],
    ["Fahad", "Jeddah", "8700"],
    ["Noura", "Dammam", "9100"],
];

/// Two tables one under the other, as wide as each other, `heading` between
/// them, each row with a rule under it when `ruled`. Rows are 20 points high.
fn two_tables(heading: Option<&str>, ruled: bool) -> Page {
    let xs = [50.0, 190.0, 330.0, 470.0];
    let mut page = Page::default();
    for (n, top) in [(0, 100.0f32), (1, 220.0)] {
        for (r, row) in PEOPLE.iter().enumerate() {
            let y = top + 20.0 * r as f32;
            for (c, text) in row.iter().enumerate() {
                page.cell(text, (xs[c], xs[c + 1]), y + 13.5, Align::Left);
            }
            if ruled {
                page.rule(true, y + 20.0, xs[0], xs[3]);
            }
        }
        if let Some(heading) = heading.filter(|_| n == 1) {
            page.text(heading, xs[0], top - 6.0);
        }
    }
    page
}

/// What a page holds: each table as what its cells say, each line as it is.
fn said(page: &Page) -> Vec<Vec<Vec<String>>> {
    let owned = |row: Vec<&str>| row.into_iter().map(String::from).collect();
    page.items()
        .iter()
        .map(|item| match item {
            PageItem::Table(table) => read(table).into_iter().map(owned).collect(),
            PageItem::Line { text, .. } => vec![vec![text.clone()]],
        })
        .collect()
}

#[test]
fn a_heading_between_two_tables_with_lines_under_their_rows_is_of_neither() {
    let staff = whole(&PEOPLE.iter().map(|r| &r[..]).collect::<Vec<_>>());
    let line = |text: &str| vec![vec![text.to_string()]];
    for ruled in [true, false] {
        let found = said(&two_tables(Some("Branches by city"), ruled));
        let want = [staff.clone(), line("Branches by city"), staff.clone()];
        assert_eq!(found, want, "ruled: {ruled}");
    }
    // With nothing between them they are two all the same.
    let found = said(&two_tables(None, true));
    assert_eq!(found, [staff.clone(), staff]);
}

#[test]
fn a_heading_of_two_lines_with_no_rule_over_it_stays_on_its_table() {
    let xs = [50.0, 190.0, 330.0, 470.0];
    let mut page = Page::default();
    for (text, c, y) in [
        ("Date", 0, 93.0),
        ("of hire", 0, 105.0),
        ("Branch", 1, 99.0),
        ("Staff", 2, 93.0),
        ("number", 2, 105.0),
    ] {
        page.cell(text, (xs[c], xs[c + 1]), y, Align::Left);
    }
    page.rule(true, 111.0, xs[0], xs[3]);
    for (r, row) in PEOPLE[1..].iter().enumerate() {
        let y = 111.0 + 20.0 * r as f32;
        for (c, text) in row.iter().enumerate() {
            page.cell(text, (xs[c], xs[c + 1]), y + 13.5, Align::Left);
        }
        page.rule(true, y + 20.0, xs[0], xs[3]);
    }
    let found = page.table();
    let head = vec!["Date of hire", "Branch", "Staff number"];
    assert_eq!(read(&found)[0], head);
    assert_eq!(
        read(&found)[1..],
        PEOPLE[1..].iter().map(|r| r.to_vec()).collect::<Vec<_>>()
    );
}

#[test]
fn a_tall_row_between_rules_does_not_part_its_table() {
    let xs = [50.0, 190.0, 330.0, 470.0];
    // Where the lines of the tall row, 80 points high, stand in it: in its
    // middle, at its foot under a picture, or a long name over two lines.
    for tall in [
        &[("Noura", 43.5), ("Dammam", 43.5), ("9100", 43.5)][..],
        &[("Noura", 73.5), ("Dammam", 73.5), ("9100", 73.5)],
        &[
            ("Noura", 37.0),
            ("Dammam", 43.5),
            ("9100", 43.5),
            ("Ali", 50.0),
        ],
    ] {
        let mut page = Page::default();
        let mut y = 100.0;
        for row in [0, 1, 2, 3, 1] {
            let lines: Vec<(&str, f32)> = match row {
                3 => tall.to_vec(),
                _ => PEOPLE[row].iter().map(|t| (*t, 13.5)).collect(),
            };
            for (k, (text, at)) in lines.into_iter().enumerate() {
                let c = k % 3;
                page.cell(text, (xs[c], xs[c + 1]), y + at, Align::Left);
            }
            y += if row == 3 { 80.0 } else { 20.0 };
            page.rule(true, y, xs[0], xs[3]);
        }
        assert_eq!(page.table().grid.len(), 5, "{tall:?}");
    }
}

/// `rows` one under the other from `y` on, 20 points each and a rule under
/// each, the first set in bold; a row of one text is the title of a part,
/// with `over` more points over it and no rule under it unless `ruled`.
/// Gives where they end.
fn ruled_rows(page: &mut Page, rows: &[&[&str]], mut y: f32, over: f32, ruled: bool) -> f32 {
    let xs = [50.0, 190.0, 330.0, 470.0];
    for (r, row) in rows.iter().enumerate() {
        let title = row.len() == 1;
        y += if title { over } else { 0.0 };
        page.font = u32::from(r == 0 || title);
        for (c, text) in row.iter().enumerate() {
            page.cell(text, (xs[c], xs[c + 1]), y + 13.5, Align::Left);
        }
        y += 20.0;
        if ruled || !title {
            page.rule(true, y, xs[0], xs[3]);
        }
    }
    page.font = 0;
    y
}

const STATEMENT: [&[&str]; 9] = [
    &["Item", "2026", "2025"],
    &["Current assets"],
    &["Cash and bank", "12,400", "9,300"],
    &["Receivables", "45,250", "41,070"],
    &["Fixed assets"],
    &["Buildings", "310,000", "318,500"],
    &["Vehicles", "22,400", "27,900"],
    &["Liabilities"],
    &["Loans", "120,000", "140,000"],
];

#[test]
fn room_over_the_titles_of_its_parts_does_not_cut_a_table_apart() {
    let want: Vec<Vec<String>> = STATEMENT
        .iter()
        .map(|row| row.iter().map(|t| t.to_string()).collect())
        .collect();
    for (over, ruled) in [
        (0.0, true),
        (12.0, true),
        (18.0, true),
        (6.0, false),
        (18.0, false),
    ] {
        let mut page = Page::default();
        ruled_rows(&mut page, &STATEMENT, 100.0, over, ruled);
        let table = page.table();
        let found: Vec<Vec<String>> = read(&table)
            .into_iter()
            .map(|row| row.into_iter().filter(|t| !t.is_empty() && *t != "·"))
            .map(|row| row.map(String::from).collect())
            .collect();
        assert_eq!(
            found, want,
            "{over} points over a title, a rule under it: {ruled}"
        );
    }
}

#[test]
fn a_table_close_under_another_is_one_of_its_own() {
    let second: [&[&str]; 4] = [
        &["Item", "2024", "2023"],
        &["Travel", "8,237", "9,375"],
        &["Training", "1,879", "8,375"],
        &["Repairs", "3,410", "8,474"],
    ];
    let first = [STATEMENT[0], STATEMENT[2], STATEMENT[3], STATEMENT[5]];
    // What stands between: a heading six points under the first table, or
    // nothing, with a rule over the second as well.
    for heading in [Some("Last years"), None] {
        let mut page = Page::default();
        let mut y = ruled_rows(&mut page, &first, 100.0, 0.0, true);
        match heading {
            Some(heading) => {
                page.font = 2;
                page.text(heading, 50.0, y + 16.0);
                y += 18.0;
            }
            None => {
                y += 10.0;
                page.rule(true, y, 50.0, 470.0);
            }
        }
        ruled_rows(&mut page, &second, y, 0.0, true);
        let found = said(&page);
        let tables: Vec<usize> = found.iter().map(Vec::len).filter(|n| *n > 1).collect();
        assert_eq!(tables, [4, 4], "{heading:?}: {found:#?}");
        assert_eq!(found[found.len() - 1][0], second[0], "{heading:?}");
        if let Some(heading) = heading {
            assert_eq!(found[1], [[heading]]);
        }
    }
}

/// Set about the middle of its row, a heading of two or three lines has a
/// line over the others, which is no title of the table under it.
#[test]
fn the_first_line_of_a_tall_heading_stays_with_the_rest_of_it() {
    let xs = [50.0, 190.0, 330.0, 470.0];
    for (lines, ruled) in [(2, true), (3, true), (2, false), (3, false)] {
        let mut page = Page::default();
        let words = &["Number", "of", "staff"][3 - lines..];
        let mut y = 100.0;
        for rows in [&STATEMENT[2..4], &STATEMENT[5..7]] {
            let middle = y + 30.0;
            for (c, text) in ["Item", "2026"].iter().enumerate() {
                page.cell(text, (xs[c], xs[c + 1]), middle, Align::Left);
            }
            for (k, word) in words.iter().enumerate() {
                let down = 16.0 * (k as f32 - (lines as f32 - 1.0) / 2.0);
                page.cell(word, (xs[2], xs[3]), middle + down, Align::Left);
            }
            y += 54.0;
            for row in rows {
                for (c, text) in row.iter().enumerate() {
                    page.cell(text, (xs[c], xs[c + 1]), y + 18.0, Align::Left);
                }
                y += 28.0;
            }
            if ruled {
                for up in [0.0, 28.0, 56.0] {
                    page.rule(true, y - up, xs[0], xs[3]);
                }
            }
            y += 20.0;
        }
        let found = said(&page);
        let rows: Vec<usize> = found.iter().map(Vec::len).collect();
        assert_eq!(rows, [3, 3], "{lines} lines, rules: {ruled}: {found:#?}");
        let heading = words.join(" ");
        assert!(found.iter().all(|t| t[0][2] == heading), "{found:#?}");
    }
}

#[test]
fn a_cell_that_begins_with_a_line_in_bold_is_no_title_over_its_row() {
    let xs = [50.0, 190.0, 330.0, 470.0];
    let mut page = Page::default();
    let mut y = ruled_rows(&mut page, &[PEOPLE[0].as_slice()], 100.0, 0.0, true);
    for name in ["Lamp", "Chair", "Shelf", "Clock"] {
        page.font = 1;
        page.cell(name, (xs[0], xs[1]), y + 13.5, Align::Left);
        page.font = 0;
        for (c, text) in ["for the office", "Riyadh", "120"].iter().enumerate() {
            page.cell(text, (xs[c], xs[c + 1]), y + 26.0, Align::Left);
        }
        y += 32.5;
        page.rule(true, y, xs[0], xs[3]);
    }
    let table = page.table();
    assert_eq!(table.grid.len(), 5);
    assert_eq!(read(&table)[2], ["Chair for the office", "Riyadh", "120"]);
}

#[test]
fn two_tables_without_rules_and_nothing_but_room_between_are_two() {
    let xs = [50.0, 190.0, 330.0];
    let mut page = Page::default();
    for top in [100.0, 205.0] {
        for (r, row) in PEOPLE.iter().enumerate() {
            for (c, text) in row.iter().enumerate() {
                page.text(text, xs[c], top + 20.0 * r as f32);
            }
        }
    }
    let found = said(&page);
    assert_eq!(found.iter().map(Vec::len).collect::<Vec<_>>(), [4, 4]);
}
