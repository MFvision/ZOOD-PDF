//! Cells of several lines in the rows of tables that stand close: at the foot
//! of their row, as Excel sets them, a name that runs over two lines begins
//! over its row, where the titles of columns and of parts stand as well.
use super::*;

const COLUMNS: [f32; 5] = [48.0, 64.0, 64.0, 84.0, 64.0];

/// Rows one under another, their cells at the foot and `room` between two.
fn sheet(page: &mut Page, rows: &[&[&str]], room: f32, mut y: f32) {
    let xs = edges(&COLUMNS);
    for row in rows {
        let lines = |text: &str| text.split('\n').count();
        let most = row.iter().map(|text| lines(text)).max().unwrap_or(1);
        for (c, text) in row.iter().enumerate() {
            for (k, line) in text.split('\n').enumerate() {
                let down = (most - lines(text) + k) as f32 * 12.0;
                page.cell(line, (xs[c], xs[c + 1]), y + 9.0 + down, Align::Left);
            }
        }
        y += 12.0 * most as f32 + room;
    }
}

const FIGURES: [&[&str]; 4] = [
    &["Paint", "Signed", "83", "8/05/2026", "146.50"],
    &["Window\nframes", "Open", "7,753", "21/08/2026", "97"],
    &["Paint", "Open", "46", "14/02/2026", "9"],
    &["Cement\nbags", "Closed", "97", "6/07/2026", "1,324"],
];
const WORDS: [&[&str]; 2] = [
    &["Glass\npanels", "Riyadh", "Riyadh", "Jeddah", "Abha"],
    &["Water\npumps", "Majed", "Closed", "Waiting", "Open"],
];
const TITLES: &[&str] = &["Item", "Code", "Unit", "Date", "Note"];

/// The judge, 2027-01-01: such a row of words was taken for titles, and the
/// row over it fell out of the table.
#[test]
fn a_row_of_words_with_a_name_of_two_lines_is_no_row_of_titles() {
    for (titles, room) in [(&[TITLES][..], 0.0), (&[TITLES], 3.0), (&[], 3.0)] {
        for words in [&WORDS[..1], &WORDS] {
            let rows = [titles, words, &FIGURES].concat();
            let mut page = Page::default();
            sheet(&mut page, &rows, room, 110.0);
            assert_eq!(read(&page.table()), whole(&rows), "{room} {rows:?}");
        }
    }
}

/// A name's second line went to the row over it: "Paint Window".
#[test]
fn a_name_of_two_lines_at_the_foot_of_its_row_stays_there() {
    let mut rows = vec![TITLES];
    rows.extend(FIGURES);
    for bold in [0, 1] {
        let mut page = Page {
            font: bold,
            ..Page::default()
        };
        sheet(&mut page, &rows[..1], 0.0, 110.0);
        page.font = 0;
        sheet(&mut page, &rows[1..], 0.0, 122.0);
        assert_eq!(read(&page.table()), whole(&rows), "bold {bold}");
    }
}

/// The title of a part stands over the first of its rows as the beginning of
/// a name does, and no small letter goes on with it.
#[test]
fn the_title_of_a_part_goes_into_no_row_under_it() {
    for small in [false, true] {
        let names = ["Apples", "Pears", "Beans", "Peas"].map(|name| match small {
            true => name.to_lowercase(),
            false => name.to_string(),
        });
        let figures = ["12", "7,753", "46.50", "97"];
        let row = |k: usize| [&names[k][..], "Open", figures[k], "8/05/2026", "9"];
        let (a, b, c, d) = (row(0), row(1), row(2), row(3));
        let (fruit, green) = (
            ["Good fruit", "", "", "", ""],
            ["Vegetables", "", "", "", ""],
        );
        let rows: [&[&str]; 7] = [TITLES, &fruit, &a, &b, &green, &c, &d];
        let mut page = Page::default();
        sheet(&mut page, &rows, 0.0, 110.0);
        let found = said(&page).concat();
        for row in rows {
            let row: Vec<&str> = row.iter().copied().filter(|t| !t.is_empty()).collect();
            let has = |own: &Vec<String>| own.iter().filter(|t| !t.is_empty()).eq(row.iter());
            assert!(found.iter().any(has), "{row:?} in {found:#?}");
        }
    }
}

/// A title that ends in a figure is one all the same.
#[test]
fn titles_that_end_in_a_share_are_one_row() {
    let titles: &[&str] = &[
        "Code",
        "Value\nadded tax\n15%",
        "Number\nof units",
        "Date",
        "Note",
    ];
    let mut rows = vec![titles];
    rows.extend([FIGURES[0], FIGURES[2], FIGURES[0], FIGURES[2]]);
    let mut page = Page::default();
    sheet(&mut page, &rows, 3.0, 110.0);
    assert_eq!(read(&page.table()), whole(&rows));
}

/// Units under the titles, in the same bold letters: nothing was broken
/// there, the next word had room.
#[test]
fn a_row_of_units_under_the_titles_is_a_row() {
    let units: &[&str] = &["Kind", "City", "m", "day", "SAR"];
    let mut page = Page {
        font: 1,
        ..Page::default()
    };
    sheet(&mut page, &[TITLES, units], 0.0, 110.0);
    page.font = 0;
    let rows = [FIGURES[0], FIGURES[2], FIGURES[0], FIGURES[2]];
    sheet(&mut page, &rows, 0.0, 134.0);
    let all = [&[TITLES, units][..], &rows].concat();
    assert_eq!(read(&page.table()), all);
}
