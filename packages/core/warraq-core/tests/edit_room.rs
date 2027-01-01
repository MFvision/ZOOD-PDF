//! A text made longer than the room under it stays off what stands there, or
//! it is said that it could not.
//!
//! An item added in the middle of a list was set in smaller letters and still
//! landed on the next one. Its first row stays on its line when the letters
//! are made smaller, and was counted as if it had moved up with them: in 62 of
//! 216 lists and paragraphs made longer the answer was that the text fitted,
//! and it stood on the one under it (the judge of the lists, 2027-01-01).
use serde_json::{json, Value};
use warraq_core::{CoreError, Document};

const AMIRI: &[u8] = include_bytes!("../../../../tests/fonts/Amiri-Regular.ttf");

fn sample() -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests");
    std::fs::read(format!("{root}/fixtures/edit/indents.pdf")).unwrap()
}

const LIST: [&str; 3] = [
    "1. Check the lamp above the gate.",
    "2. Close the water.",
    "3. Send the keys.",
];

/// A page of one-row texts in Helvetica, 12 points, `apart` from each other.
fn rows(said: &[&str], apart: f32) -> Vec<u8> {
    let mut words = String::from("BT /F1 12 Tf ");
    for (k, row) in said.iter().enumerate() {
        let y = 700.0 - k as f32 * apart;
        words += &format!("1 0 0 1 72 {y} Tm ({row}) Tj ");
    }
    words += "ET";
    let parts = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R \
         /Resources << /Font << /F1 5 0 R >> >> >>"
            .to_string(),
        format!("<< /Length {} >>\nstream\n{words}\nendstream", words.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_string(),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut places = vec![];
    for (k, part) in parts.iter().enumerate() {
        places.push(pdf.len());
        pdf += &format!("{} 0 obj\n{part}\nendobj\n", k + 1);
    }
    let table = pdf.len();
    pdf += &format!("xref\n0 {}\n0000000000 65535 f \n", parts.len() + 1);
    for at in places {
        pdf += &format!("{at:010} 00000 n \n");
    }
    pdf += &format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{table}\n%%EOF",
        parts.len() + 1
    );
    pdf.into_bytes()
}

/// What came of a text made longer.
struct Longer {
    said: Value,
    /// From the foot of its last row to the head of the text under it.
    gap: f32,
    /// How large its letters are beside what they were.
    size: f32,
    /// How far its first row moved down the page.
    down: f32,
}

/// Writes `more` after text `at`. None where no text stands under it.
fn longer(bytes: &[u8], page: usize, at: usize, more: &str) -> Option<Longer> {
    let mut doc = Document::open(bytes.to_vec(), None).unwrap();
    let was = doc.paragraphs(page).unwrap();
    let text = &was[at];
    let (x, y, w, h) = text.bbox;
    let under = was
        .iter()
        .filter(|o| o.bbox.1 > y + h - 3.0 && o.bbox.0 < x + w && o.bbox.0 + o.bbox.2 > x)
        .map(|o| o.bbox.1)
        .min_by(f32::total_cmp)?;
    let args = json!({"page": page, "para": at, "text": format!("{} {more}", text.text)});
    let args = args.to_string();
    let reply = match doc.call("text.replace", &args, vec![]) {
        Err(CoreError::OwnFont) => doc.call("text.replace", &args, vec![AMIRI.to_vec()]),
        reply => reply,
    };
    let said: Value = serde_json::from_str(&reply.unwrap().json).unwrap();
    let rows = doc.text_lines(page).unwrap();
    // Its rows: what stands from its head down that was not there before.
    let old = Document::open(bytes.to_vec(), None).unwrap();
    let old = old.text_lines(page).unwrap();
    let new: Vec<_> = rows
        .iter()
        .filter(|row| {
            let same = |was: &&warraq_text::TextLine| {
                was.text == row.text && (was.y - row.y).abs() < 0.1 && (was.x - row.x).abs() < 0.1
            };
            !row.text.trim().is_empty() && old.iter().find(same).is_none()
        })
        .collect();
    let foot = new
        .iter()
        .map(|row| row.y + row.height)
        .fold(f32::MIN, f32::max);
    let stands = |row: &&&warraq_text::TextLine| row.y > y - 12.0;
    let first = new
        .iter()
        .filter(stands)
        .min_by(|a, b| a.y.total_cmp(&b.y))?;
    let base = |row: &warraq_text::TextLine| row.y + row.height / 1.2;
    let was_first = old
        .iter()
        .filter(|row| row.y >= y - 1.0 && row.x + row.width > x && row.x < x + w)
        .min_by(|a, b| a.y.total_cmp(&b.y))?;
    Some(Longer {
        gap: under - foot,
        size: first.height / was_first.height,
        down: base(first) - base(was_first),
        said,
    })
}

#[test]
fn a_text_that_is_said_to_fit_stands_on_nothing() {
    let sample = sample();
    let doc = Document::open(sample.clone(), None).unwrap();
    let (mut tried, mut smaller, mut wrong) = (0, 0, vec![]);
    for page in 0..doc.page_count() {
        for (at, text) in doc.paragraphs(page).unwrap().iter().enumerate() {
            let arabic = text
                .text
                .chars()
                .any(|c| ('\u{600}'..='\u{6ff}').contains(&c));
            let more = if arabic {
                "بعناية شديدة وبدقة كبيرة"
            } else {
                "with great care and no haste"
            };
            for times in [1, 6] {
                let more = [more].repeat(times).join(" ");
                let Some(now) = longer(&sample, page, at, &more) else {
                    continue;
                };
                tried += 1;
                smaller += usize::from(now.said["shrunk"] == true);
                if now.said["overflowed"] != true && now.gap < -2.0 {
                    wrong.push(format!(
                        "page {page}, {:?} x{times}: {}",
                        text.text, now.gap
                    ));
                }
            }
        }
    }
    assert!(
        tried > 25 && smaller > 12,
        "{tried} tried, {smaller} smaller"
    );
    assert!(wrong.is_empty(), "{} of {tried}: {wrong:#?}", wrong.len());
}

/// Rows with air between them come closer before their letters get small.
#[test]
fn rows_come_closer_before_the_letters_get_small() {
    let list = [
        "1. Check the lamp above the gate and write its number in the book that lies beside",
        "the door of the guard.",
        "2. Close the water.",
        "3. Send the keys.",
    ];
    let page = rows(&list, 20.0);
    let more =
        "Do it with care and take all the time it needs, every morning before the gate opens";
    let now = longer(&page, 0, 0, more).unwrap();
    assert_eq!(now.said["overflowed"], false, "{}", now.said);
    assert!(now.said["linesDrawn"].as_u64() > Some(2), "{}", now.said);
    assert!(now.gap > -2.0, "{}", now.gap);
    assert!(
        now.size > 0.9,
        "its letters are {} of what they were",
        now.size
    );
}

/// The first row moves up into the room its smaller letters leave, no further.
#[test]
fn the_first_row_stays_within_what_it_had() {
    let page = rows(&LIST, 15.0);
    let more = "and write its number in the book that lies beside the door of the guard, please";
    let now = longer(&page, 0, 0, more).unwrap();
    assert_eq!(now.said["shrunk"], true, "{}", now.said);
    let most = 12.0 * (1.0 - now.size) + 0.1;
    assert!((-most..=0.1).contains(&now.down), "{} of {most}", now.down);
}

#[test]
fn it_is_said_when_there_is_no_room_for_it() {
    let page = rows(&LIST, 14.0);
    let more = ["and write its number in the book beside the door"]
        .repeat(8)
        .join(" ");
    let now = longer(&page, 0, 0, &more).unwrap();
    assert_eq!(now.said["overflowed"], true, "{}", now.said);
}
