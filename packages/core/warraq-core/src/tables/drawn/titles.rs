//! Titles of columns that run over several lines, in tables whose rows stand
//! as close as those lines: an Excel sheet without grid lines.
use super::*;

const WIDTHS: [f32; 5] = [80.0, 72.0, 66.0, 66.0, 90.0];
const SET: [Align; 5] = [
    Align::Left,
    Align::Right,
    Align::Right,
    Align::Right,
    Align::Left,
];
const SALES: [&[&str]; 5] = [
    &[
        "Branch name\nand city",
        "Total sales\nbefore tax",
        "Growth\nagainst last\nyear",
        "Number of\ncustomers\nserved",
        "Notes of the\nmanager",
    ],
    &["Jeddah", "118,702", "24%", "608", "On plan"],
    &["Makkah", "973,893", "33%", "231", "New site"],
    &["Riyadh", "110,122", "28%", "440", "On plan"],
    &["Dammam", "81,981", "37%", "138", "Late"],
];
const SALES_ARABIC: [&[&str]; 5] = [
    &[
        "ملاحظات\nالمدير",
        "عدد العملاء\nالذين تمت\nخدمتهم",
        "النمو عن\nالعام\nالماضي",
        "إجمالي\nالمبيعات",
        "اسم الفرع\nوالمدينة",
    ],
    &["جيد", "608", "24%", "118,702", "جدة"],
    &["متأخر", "231", "33%", "973,893", "مكة"],
    &["جيد", "440", "28%", "110,122", "الرياض"],
    &["جديد", "138", "37%", "81,981", "الدمام"],
];
const ARABIC_SET: [Align; 5] = [
    Align::Right,
    Align::Right,
    Align::Right,
    Align::Right,
    Align::Right,
];

/// Where the titles stand in their row.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Stand {
    Top,
    Middle,
    Foot,
}

/// A table from `top` on, its lines and its rows 12 points apart, the titles
/// in font 1 when `bold`. Gives where it ends.
fn sheet(
    page: &mut Page,
    rows: &[&[&str]],
    set: &[Align],
    stand: Stand,
    bold: bool,
    top: f32,
) -> f32 {
    let xs = edges(&WIDTHS);
    let most = rows[0]
        .iter()
        .map(|c| c.split('\n').count())
        .max()
        .unwrap_or(1);
    page.font = u32::from(bold);
    for (c, text) in rows[0].iter().enumerate() {
        let free = (most - text.split('\n').count()) as f32 * 12.0;
        let down = match stand {
            Stand::Top => 0.0,
            Stand::Middle => free / 2.0,
            Stand::Foot => free,
        };
        let align = if stand == Stand::Middle {
            Align::Centre
        } else {
            set[c]
        };
        for (k, line) in text.split('\n').enumerate() {
            page.cell(
                line,
                (xs[c], xs[c + 1]),
                top + 9.0 + down + 12.0 * k as f32,
                align,
            );
        }
    }
    page.font = 0;
    let mut y = top + 12.0 * most as f32;
    for row in &rows[1..] {
        for (c, text) in row.iter().enumerate() {
            page.cell(text, (xs[c], xs[c + 1]), y + 9.0, set[c]);
        }
        y += 12.0;
    }
    y
}

#[test]
fn titles_of_several_lines_are_one_row_where_rows_stand_as_close() {
    for (rows, set) in [(&SALES, &SET), (&SALES_ARABIC, &ARABIC_SET)] {
        for stand in [Stand::Top, Stand::Middle, Stand::Foot] {
            for bold in [true, false] {
                let mut page = Page::default();
                sheet(&mut page, rows, set, stand, bold, 110.0);
                let table = page.table();
                assert_eq!(read(&table), whole(rows), "{stand:?}, bold {bold}");
            }
        }
    }
}

/// The name of the table stands over its first column as one more line of
/// that column's title would.
#[test]
fn the_name_of_a_table_close_over_such_titles_is_no_part_of_them() {
    for stand in [Stand::Top, Stand::Middle, Stand::Foot] {
        for bold in [true, false] {
            let mut page = Page {
                font: u32::from(bold),
                ..Page::default()
            };
            page.text("Sales", 50.0 + PAD, 107.0);
            sheet(&mut page, &SALES, &SET, stand, bold, 110.0);
            let found = said(&page);
            assert_eq!(found.len(), 2, "{stand:?}, bold {bold}: {found:#?}");
            assert_eq!(found[0], [["Sales"]]);
            assert_eq!(found[1], whole(&SALES), "{stand:?}, bold {bold}");
        }
    }
}

#[test]
fn a_second_table_begins_at_its_own_titles_of_several_lines() {
    for stand in [Stand::Top, Stand::Middle, Stand::Foot] {
        let mut page = Page::default();
        let y = sheet(&mut page, &SALES, &SET, stand, true, 110.0);
        page.text("Last year", 50.0 + PAD, y + 9.0);
        sheet(&mut page, &SALES, &SET, stand, true, y + 12.0);
        let found = said(&page);
        assert_eq!(found.len(), 3, "{stand:?}: {found:#?}");
        assert_eq!(found[1], [["Last year"]]);
        assert!(found[0] == whole(&SALES) && found[2] == whole(&SALES));
    }
}

/// What only looks like such titles: one line of them and a row of words, or
/// the title of a part of the table.
#[test]
fn a_row_of_words_under_the_titles_stays_a_row() {
    let parts: [&[&str]; 6] = [
        &["Item", "2026", "2025", "Change", "Note"],
        &["Current assets", "", "", "", ""],
        &["Cash", "118,702", "97,000", "24%", "Bank"],
        &["Stock", "973,893", "912,345", "33%", "Store"],
        &["Fixed assets", "", "", "", ""],
        &["Cars", "81,981", "77,120", "37%", "Leased"],
    ];
    let words: [&[&str]; 5] = [
        &["Branch", "Sales", "Growth", "Staff", "Notes"],
        &["Tabuk", "Closed", "None", "None", "Opens in May"],
        &["Makkah", "973,893", "33%", "231", "New site"],
        &["Riyadh", "110,122", "28%", "440", "On plan"],
        &["Dammam", "81,981", "37%", "138", "Late"],
    ];
    for rows in [&parts[..], &words[..]] {
        for bold in [true, false] {
            let mut page = Page::default();
            sheet(&mut page, rows, &SET, Stand::Foot, bold, 110.0);
            assert_eq!(read(&page.table()), rows, "bold {bold}");
        }
    }
}

/// A table of words alone: that its titles are in bold is all that tells.
#[test]
fn titles_in_bold_over_rows_of_words_are_one_row() {
    let rows: [&[&str]; 4] = [
        &[
            "Name of\nthe person",
            "Job",
            "City where\nthey work",
            "Languages\nspoken",
            "Notes",
        ],
        &["Suad", "Nurse", "Riyadh", "Arabic", "New"],
        &["Fahad", "Driver", "Jeddah", "English", "Night shift"],
        &["Noura", "Doctor", "Dammam", "Both", "Part time"],
    ];
    for stand in [Stand::Top, Stand::Middle, Stand::Foot] {
        let mut page = Page::default();
        sheet(&mut page, &rows, &[Align::Left; 5], stand, true, 110.0);
        assert_eq!(read(&page.table()), whole(&rows), "{stand:?}");
    }
}

/// The name of a table set about its middle stands over the title of the
/// column there.
#[test]
fn a_name_over_the_middle_of_a_table_is_no_part_of_a_title() {
    let rows: [&[&str]; 4] = [
        &["Name", "Department", "Salary"],
        &["Sara", "Finance", "12,400"],
        &["Majed", "Cars", "9,850"],
        &["Reem", "Sales", "11,200"],
    ];
    for bold in [true, false] {
        let mut page = Page {
            font: u32::from(bold),
            ..Page::default()
        };
        let xs = edges(&WIDTHS[..3]);
        page.cell("New people", (xs[0], xs[3]), 107.0, Align::Centre);
        sheet(
            &mut page,
            &rows,
            &[Align::Left; 3],
            Stand::Foot,
            bold,
            110.0,
        );
        let found = said(&page);
        assert_eq!(found[0], [["New people"]], "bold {bold}: {found:#?}");
        assert_eq!(found[1], rows, "bold {bold}");
    }
}

/// Between the name of a table and the title of its first part its titles
/// stand as in the middle of one row.
#[test]
fn titles_between_a_name_and_the_title_of_a_part_are_neither() {
    let titles: [&[&str]; 2] = [
        &[
            "Item",
            "Total for\n2026",
            "Total for\n2025",
            "Change in\na year",
            "Note",
        ],
        &["Item", "2026", "2025", "Change", "Note"],
    ];
    let body: [&[&str]; 5] = [
        &["Current assets", "", "", "", ""],
        &["Cash", "118,702", "97,000", "24%", "Bank"],
        &["Stock", "973,893", "912,345", "33%", "Store"],
        &["Fixed assets", "", "", "", ""],
        &["Cars", "81,981", "77,120", "37%", "Leased"],
    ];
    for titles in titles {
        let rows: Vec<&[&str]> = std::iter::once(titles).chain(body).collect();
        for stand in [Stand::Top, Stand::Foot] {
            for bold in [true, false] {
                let mut page = Page {
                    font: u32::from(bold),
                    ..Page::default()
                };
                page.text("Balance", 50.0 + PAD, 107.0);
                sheet(&mut page, &rows, &SET, stand, bold, 110.0);
                let found = said(&page);
                assert_eq!(found.len(), 2, "{stand:?}, bold {bold}: {found:#?}");
                assert_eq!(found[0], [["Balance"]]);
                assert_eq!(found[1], whole(&rows), "{stand:?}, bold {bold}");
            }
        }
    }
}
