//! Names of several lines in a table whose rows stand as close as those
//! lines: at the top of their row, as Word and a web page set them, or at its
//! foot, as Excel does.
use super::*;

const COLUMNS: [f32; 5] = [60.0, 64.0, 64.0, 84.0, 64.0];
const TITLES: &[&str] = &["Unit", "Floor", "Rent", "Paid", "Due"];

/// `rows` under one another, a row `apart` from the next and the lines of one
/// 12 points. Gives where the next row would stand.
fn set(page: &mut Page, rows: &[&[&str]], foot: bool, apart: f32, mut y: f32) -> f32 {
    let xs = edges(&COLUMNS);
    for row in rows {
        let lines = |text: &str| text.split('\n').count();
        let most = row.iter().map(|text| lines(text)).max().unwrap_or(1);
        for (c, text) in row.iter().enumerate() {
            let over = if foot { most - lines(text) } else { 0 };
            for (k, line) in text.split('\n').enumerate() {
                let y = y + (over + k) as f32 * 12.0;
                page.cell(line, (xs[c], xs[c + 1]), y, Align::Left);
            }
        }
        y += 12.0 * (most - 1) as f32 + apart;
    }
    y
}

const LATIN: [&[&str]; 5] = [
    &["Flat 30", "77", "14", "9,882", "40"],
    &["Corner\nshop on\nthe road", "Empty", "9,113", "20%", "97"],
    &["Fatimah\nAl-Harbi", "93", "Sold", "22%", "1,324"],
    &["Saleh\nAl-Otaibi", "5%", "92", "21%", "Open"],
    &["Studio 4", "5,123", "Khobar", "29", "9"],
];
const ARABIC: [&[&str]; 5] = [
    &["شقة", "77", "14", "9,882", "40"],
    &["فاطمة\nالدوسري", "Empty", "9,113", "20%", "97"],
    &["صالح\nالعتيبي", "93", "Sold", "22%", "1,324"],
    &["محل على\nالشارع", "5%", "92", "21%", "Open"],
    &["فيلا", "5,123", "Khobar", "29", "9"],
];

/// The judge, 2027-01-01: each came apart, "Corner shop" in its row and "on
/// the road" in one of its own, in a Word table as in one from a web page.
/// LibreOffice sets the rows of Word's up to 0.3 of a point off.
#[test]
fn a_name_at_the_top_of_its_row_stays_in_it() {
    for names in [LATIN, ARABIC] {
        for apart in [11.7, 12.0, 12.3] {
            for titles in [&[TITLES][..], &[]] {
                let rows = [titles, &names].concat();
                let mut page = Page::default();
                set(&mut page, &rows, false, apart, 110.0);
                assert_eq!(read(&page.table()), whole(&rows), "{apart}");
            }
        }
    }
}

/// Excel's rows are half a point or more higher than a line, which tells in
/// every language where a name at the foot of its row begins.
#[test]
fn a_name_at_the_foot_of_its_row_is_told_by_the_room_over_it() {
    for names in [LATIN, ARABIC] {
        for apart in [12.5, 13.0, 14.0] {
            let rows = [&[TITLES][..], &names].concat();
            let mut page = Page::default();
            set(&mut page, &rows, true, apart, 110.0);
            assert_eq!(read(&page.table()), whole(&rows), "{apart}");
        }
    }
}

/// One name alone, under titles of several lines.
#[test]
fn one_name_of_two_lines_under_long_titles_stays_in_its_row() {
    let titles: &[&str] = &["Area in\nmetres", "Floor", "Rent", "Paid", "Due"];
    let titles = [
        titles[0],
        "Owner of\nthe deed",
        "Rent",
        "Late\npayments",
        "Due",
    ];
    let rows = [
        &[&titles[..]][..],
        &[LATIN[0], LATIN[4], LATIN[2], LATIN[0]],
    ]
    .concat();
    let mut page = Page::default();
    set(&mut page, &rows, false, 12.0, 110.0);
    assert_eq!(read(&page.table()), whole(&rows));
}

/// The lines over a row whose other cells stand at its foot went into the
/// titles over them: "Status Waiting for the signed contract from the".
#[test]
fn a_note_that_begins_right_under_the_titles_is_none_of_them() {
    let noted: &[&str] = &[
        "Flat 30",
        "77",
        "14",
        "9,882",
        "Waiting\nfor the\nsigned\ncontract",
    ];
    let rows = [TITLES, noted, LATIN[0], LATIN[4], noted, LATIN[0], LATIN[4]];
    for apart in [12.0, 14.0] {
        let mut page = Page::default();
        set(&mut page, &rows, true, apart, 110.0);
        let found = said(&page).concat();
        let titles: Vec<String> = TITLES.iter().map(|t| t.to_string()).collect();
        assert_eq!(found[0], titles, "{apart}: {found:#?}");
    }
}

/// The name of a table whose words happen to part where a column begins went
/// into the titles of two columns.
#[test]
fn the_name_of_a_table_is_not_parted_into_its_titles() {
    let xs = edges(&COLUMNS);
    let mut page = Page {
        font: 1,
        ..Page::default()
    };
    // Word by word, as LibreOffice draws Arabic.
    let mut x = xs[0] + PAD + 1.0;
    for word in ["Rents", "of", "one", "year"] {
        page.text(word, x, 110.0);
        x += width(word) + SPACE;
    }
    set(&mut page, &[TITLES], false, 12.0, 122.0);
    page.font = 0;
    let rows = [LATIN[0], LATIN[4], LATIN[0], LATIN[4]];
    set(&mut page, &rows, false, 12.5, 134.5);
    let found = said(&page).concat();
    assert_eq!(found[0], ["Rents of one year"], "{found:#?}");
    assert_eq!(found[1], TITLES, "{found:#?}");
}

/// A judge's two Excel sheets, 2027-01-01: the first row's name has two lines
/// and the other cells stand at its foot. Its first line is as far under the
/// titles as those are under the name of the table, and was compared as if it
/// were a line of theirs: the name ran into the titles, or no table was left.
#[test]
fn the_name_of_a_table_is_not_parted_over_a_first_row_of_two_lines() {
    let xs = edges(&COLUMNS);
    let first: &[&str] = &["Fatimah\nAl-Harbi", "93", "40", "22%", "1,324"];
    for (down, under) in [(13.86, 13.75), (13.91, 13.58), (14.0, 14.0)] {
        let mut page = Page {
            font: 1,
            ..Page::default()
        };
        let mut x = xs[0] + PAD + 1.0;
        for word in ["Rents", "of", "one", "year"] {
            page.text(word, x, 110.0);
            x += width(word) + SPACE;
        }
        set(&mut page, &[TITLES], false, 12.0, 110.0 + down);
        page.font = 0;
        let rows = [first, LATIN[4], first, LATIN[0]];
        set(&mut page, &rows, true, 14.2, 110.0 + down + under);
        let found = said(&page).concat();
        assert_eq!(found[0], ["Rents of one year"], "{down}: {found:#?}");
        assert_eq!(found[1], TITLES, "{down}: {found:#?}");
        assert_eq!(found[2][0], "Fatimah Al-Harbi", "{down}: {found:#?}");
    }
}

/// The title of a part about the middle of the table, under a number or a
/// word, is no more of it.
#[test]
fn the_title_of_a_part_does_not_go_on_what_it_stands_under() {
    let xs = edges(&COLUMNS);
    let titles = [
        "Unit",
        "Owner of\nthe deed",
        "Rent",
        "Late\npayments",
        "Due",
    ];
    for [over, other] in [[LATIN[0], LATIN[4]], [LATIN[4], LATIN[0]]] {
        let mut page = Page {
            font: 1,
            ..Page::default()
        };
        let y = set(&mut page, &[&titles], false, 12.0, 110.0);
        page.font = 0;
        let y = set(&mut page, &[other, over], false, 12.0, y);
        page.text("Plumbing works", xs[2] + PAD, y);
        set(&mut page, &[other, over], false, 12.0, y + 12.0);
        let found = said(&page).concat();
        for row in [over, other] {
            let own = found.iter().filter(|r| r.iter().eq(row.iter()));
            assert_eq!(own.count(), 2, "{row:?} in {found:#?}");
        }
    }
}

/// Titles of three lines and of two about the middle of their row, set loosely,
/// over rows that stand well apart: their own room tells that they are one row, and
/// the lines between the first and the last were taken for the titles.
#[test]
fn titles_their_room_tells_are_not_cut() {
    let xs = edges(&COLUMNS);
    let mut page = Page::default();
    let titles: [&str; 5] = [
        "Date of\nmoving\nin",
        "Floor",
        "Rent",
        "Remaining\nmonths",
        "Due",
    ];
    for (c, title) in titles.iter().enumerate() {
        let most = title.split('\n').count() as f32;
        for (k, line) in title.split('\n').enumerate() {
            let y = 132.0 + (k as f32 - (most - 1.0) / 2.0) * 18.0;
            page.cell(line, (xs[c], xs[c + 1]), y, Align::Left);
        }
    }
    let rows = [LATIN[0], LATIN[4], LATIN[0], LATIN[4], LATIN[0]];
    set(&mut page, &rows, false, 22.0, 172.0);
    let all = [&[&titles[..]][..], &rows].concat();
    assert_eq!(read(&page.table()), whole(&all));
}

/// An Arabic sheet as LibreOffice prints it without grid lines: no blanks are
/// drawn between Arabic words, each cell ends at the right of its column, and
/// some names fill theirs. Left to right as drawn.
fn sheet(rows: &[[&str; 4]], widths: [f32; 4]) -> Page {
    let xs = edges(&widths);
    let mut page = Page::default();
    for (r, row) in rows.iter().enumerate() {
        let y = 110.0 + 14.0 * r as f32;
        for c in (0..row.len()).rev() {
            let mut right = xs[c + 1] - PAD;
            // Of a number the blank before it is drawn: "شقة 12".
            for word in row[c].split(' ') {
                page.text(word, right - width(word), y);
                right -= width(word) + SPACE;
                if word.contains(|c: char| c.is_ascii_digit()) {
                    page.text(" ", right, y);
                }
            }
        }
    }
    page
}

/// Two columns of ordinary sheets stood in one in Word and Excel, or the whole
/// table came out as lines: the name that fills its column leaves room to the
/// next one that is no wider than one between words might be. Where that room
/// begins, every other row has its own.
#[test]
fn a_name_that_fills_its_column_does_not_run_into_the_next_one() {
    let names = ["فيلا بحديقة ودورين", "قاعة", "إدارة المباني"];
    let titles = ["المدفوع", "الإيجار", "الدور", "الوحدة"];
    // How many of each five rows have the long name, and the room it leaves.
    for long in [1, 2, 3] {
        for room in [4.0, 6.0, 9.0] {
            let mut rows = vec![titles];
            for k in 0..10 {
                let name = match k % 5 < long {
                    true => names[0],
                    false => names[1 + k % 2],
                };
                let word = ["شاغرة", "مباعة", "فيصل"][k % 3];
                rows.push(["9,313", "860", word, name]);
            }
            let filled = width(names[0]) + room;
            let page = sheet(&rows, [60.0, 60.0, 60.0, filled]);
            assert_eq!(read(&page.table()), rows, "{long} of 5, {room}");
        }
    }
}

/// Titles of two lines stand over as many columns as the rows under them have:
/// where the names in those filled their column, each line of the titles came
/// out as a row of its own.
#[test]
fn titles_of_two_lines_stay_one_row_over_names_that_fill_their_column() {
    let name = "فيلا بحديقة ودورين";
    let lines = [
        ["عدد الدفعات", "الأشهر المتبقية", "حالة العقد", ""],
        ["المتأخرة", "للمستأجر", "الحالية", "الوحدة"],
    ];
    let titles = [
        "عدد الدفعات المتأخرة",
        "الأشهر المتبقية للمستأجر",
        "حالة العقد الحالية",
        "الوحدة",
    ];
    for room in [4.0, 6.0, 9.0] {
        let mut rows = lines.to_vec();
        for k in 0..10 {
            let name = if k % 5 < 3 { name } else { "قاعة" };
            rows.push(["9,313", "860", ["شاغرة", "مباعة", "فيصل"][k % 3], name]);
        }
        let page = sheet(&rows, [80.0, 90.0, 65.0, width(name) + room]);
        let mut whole = vec![titles];
        whole.extend_from_slice(&rows[2..]);
        assert_eq!(read(&page.table()), whole, "{room}");
    }
}

/// The blank between two words of a note that stands over two columns is none
/// between them, though it begins just where the one on its left ends.
#[test]
fn a_note_over_two_columns_is_not_cut_at_a_blank() {
    let mut rows = vec![["المدفوع", "الإيجار", "الدور", "الوحدة"]];
    for k in 0..8 {
        rows.push(["9,313", "860", ["شاغرة", "مباعة"][k % 2], "قاعة"]);
    }
    let note = "البيع قيد التنفيذ";
    rows.insert(5, ["9,313", "860", "", note]);
    let right = width("البيع قيد") + SPACE;
    let page = sheet(&rows, [60.0, 60.0, 60.0, right]);
    let found = said(&page).concat();
    assert!(
        found.iter().flatten().any(|text| text == note),
        "{found:#?}"
    );
}
