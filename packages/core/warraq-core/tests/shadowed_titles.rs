//! Words drawn twice to look shadowed or bold are read once.
//!
//! A web page's title with a soft shadow (CSS `text-shadow`) was read with
//! every letter twice, "AAnnnnuuaall rreeppoorrtt", and so was one with a hard
//! shadow: Chrome writes the shadow as a second copy of the words, in no
//! strength when it is soft. Search and "Find and redact" missed the words,
//! and every export had them doubled.
//!
//! `tests/fixtures/shadows/shadowed-titles.pdf` holds a page for each kind of
//! shadow and, last, pages with none, and `shadowed-titles.txt` what was typed
//! on each.
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

/// The first pages of the file have shadows.
const SHADOWED: usize = 8;
/// Pages of two titles; the one after them is small text.
const TITLES: usize = 7;

fn fixture(name: &str) -> Vec<u8> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures");
    std::fs::read(format!("{root}/shadows/{name}")).unwrap()
}

fn shadowed() -> Vec<u8> {
    fixture("shadowed-titles.pdf")
}

fn open(bytes: &[u8]) -> Document {
    Document::open(bytes.to_vec(), None).unwrap()
}

fn typed() -> Vec<Vec<String>> {
    let said = String::from_utf8(fixture("shadowed-titles.txt")).unwrap();
    let pages = said.trim_end().split("\n---\n");
    pages
        .map(|page| page.lines().map(String::from).collect())
        .collect()
}

fn lines(doc: &Document, page: usize) -> Vec<String> {
    let lines = doc.text_lines(page).unwrap().into_iter();
    lines.map(|l| l.text).collect()
}

/// A page that draws `content` in Helvetica.
fn drawn(content: &str) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut at = vec![];
    let objects = [
        "<</Type/Catalog/Pages 2 0 R>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".to_string(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources\
         <</Font<</F 5 0 R>>/ExtGState<</None<</ca 0>>/Full<</ca 1>>>>>>>>"
            .to_string(),
        format!(
            "<</Length {}>>stream\n{content}\nendstream",
            content.len() + 1
        ),
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>".to_string(),
    ];
    for (k, object) in objects.iter().enumerate() {
        at.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", k + 1).bytes());
    }
    let xref = pdf.len();
    pdf.extend(b"xref\n0 6\n0000000000 65535 f \n");
    for place in at {
        pdf.extend(format!("{place:010} 00000 n \n").bytes());
    }
    pdf.extend(format!("trailer<</Size 6/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").bytes());
    pdf
}

fn read(content: &str) -> Vec<String> {
    lines(&open(&drawn(content)), 0)
}

#[test]
fn a_shadowed_title_is_read_once() {
    let doc = open(&shadowed());
    for (page, typed) in typed().into_iter().enumerate().take(SHADOWED) {
        assert_eq!(lines(&doc, page), typed, "page {}", page + 1);
        let all = doc.all_lines(page).unwrap().into_iter();
        let all: Vec<String> = all.map(|l| l.text).collect();
        assert_eq!(all, typed, "page {}, as search reads it", page + 1);
    }
}

#[test]
fn letters_typed_twice_and_words_with_one_unseen_copy_stay() {
    let doc = open(&shadowed());
    for (page, typed) in typed().into_iter().enumerate().skip(SHADOWED) {
        assert_eq!(lines(&doc, page), typed, "page {}", page + 1);
    }
}

#[test]
fn search_finds_a_shadowed_title() {
    let doc = open(&shadowed());
    let with_it: Vec<usize> = (0..TITLES).chain([9]).collect();
    for query in ["Annual report", "التقرير السنوي"] {
        assert_eq!(doc.search(query), with_it, "{query}");
    }
}

/// Words drawn twice a hair apart look bold: whole, word by word, and letter
/// by letter; and the second copy over the first.
#[test]
fn words_drawn_twice_to_look_bold_are_read_once() {
    let whole = "BT /F 20 Tf 50 100 Td (Total 1100) Tj 0.4 0 Td (Total 1100) Tj ET";
    let words = "BT /F 20 Tf 50 100 Td (Total) Tj .4 0 Td (Total) Tj \
                 55 0 Td (1100) Tj .4 0 Td (1100) Tj ET";
    let letters = "BT /F 20 Tf 50 100 Td (I) Tj .3 0 Td (I) Tj 5.3 0 Td (B) Tj .3 0 Td (B) Tj \
                   13.1 0 Td (A) Tj .3 0 Td (A) Tj 13.1 0 Td (N) Tj .3 0 Td (N) Tj ET";
    let unseen_last = "BT /F 20 Tf 50 100 Td (Total 1100) Tj /None gs 3 -3 Td (Total 1100) Tj ET";
    assert_eq!(read(whole), ["Total 1100"]);
    assert_eq!(read(words), ["Total 1100"]);
    assert_eq!(read(letters), ["IBAN"]);
    assert_eq!(read(unseen_last), ["Total 1100"]);
}

/// What only looks like a copy: the same words on the next line or beside,
/// close together, and figures in rows.
#[test]
fn the_same_words_in_another_place_are_read_there() {
    let rows = "BT /F 10 Tf 50 100 Td (0.00) Tj 0 -10 Td (0.00) Tj 0 -10 Td (0.00) Tj ET";
    assert_eq!(read(rows), ["0.00"; 3]);
    let unseen_rows = "BT /None gs /F 10 Tf 50 100 Td (0.00) Tj 0 -10 Td (0.00) Tj ET";
    assert_eq!(read(unseen_rows), ["0.00"; 2]);
    // Letters set one by one, as some programs write every letter.
    let one_by_one = "BT /F 10 Tf 50 100 Td (l) Tj 2.2 0 Td (l) Tj 2.2 0 Td (l) Tj \
                      2.2 0 Td (.) Tj 2.8 0 Td (.) Tj 2.8 0 Td (.) Tj 2.8 0 Td (.) Tj ET";
    assert_eq!(read(one_by_one), ["lll...."]);
    let beside = "BT /F 10 Tf 50 100 Td (ll) Tj 4.4 0 Td (ll) Tj 4.4 0 Td (ll) Tj ET";
    assert_eq!(read(beside), ["llllll"]);
}

/// Redacted, a title is gone with its copy: one left behind in no strength is
/// seen by nobody and read by every program.
#[test]
fn redacting_a_shadowed_title_takes_its_copies_out() {
    let bytes = shadowed();
    let pages: Vec<usize> = (0..TITLES).collect();
    for word in ["Annual", "report", "2026", "السنوي"] {
        let mut doc = open(&bytes);
        let found = doc
            .call(
                "redact.find",
                &json!({ "query": word, "pages": pages }).to_string(),
                vec![],
            )
            .unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        let marks: Vec<Value> = (found["matches"].as_array().unwrap().iter())
            .map(|m| json!({ "page": m["page"], "rects": m["rects"] }))
            .collect();
        let on: Vec<u64> = marks.iter().map(|m| m["page"].as_u64().unwrap()).collect();
        let once = |n: usize| on.iter().filter(|p| **p == n as u64).count() >= 1;
        assert!(pages.iter().all(|n| once(*n)), "{word}: found on {on:?}");
        let marks = json!({ "marks": marks }).to_string();
        let out = call_static("redact.apply", &marks, vec![bytes.clone()]).unwrap();
        let after = open(&out.blobs[0]);
        for page in &pages {
            let left = lines(&after, *page);
            // The digits of 2026 are searched in both their forms.
            let want: Vec<String> = typed()[*page]
                .iter()
                .map(|line| {
                    let line = match word {
                        "2026" => line.replace("2026", "").replace("٢٠٢٦", ""),
                        _ => line.replace(word, ""),
                    };
                    line.split_whitespace().collect::<Vec<_>>().join(" ")
                })
                .collect();
            let left: Vec<String> = left
                .iter()
                .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
                .collect();
            assert_eq!(left, want, "{word}, page {}", page + 1);
        }
    }
}

/// A mark is fitted to what its word paints, and has to reach as far round the
/// word's shadow: in Amiri the ح of «الحداد» is drawn under the ل before it, and
/// so is its shadow's. Page 2 of the file is page 1 with a shadow.
#[test]
fn a_mark_holds_what_the_shadow_paints_too() {
    let file = fixture("shadowed-names.pdf");
    let mut doc = open(&file);
    // 8 and 4 px of CSS, in points.
    let (dx, dy) = (6.0, 3.0);
    for (word, before) in [("حداد", "محمد ال"), ("حميد", "سعد ال")] {
        let asked = json!({ "query": word }).to_string();
        let found = doc.call("redact.find", &asked, vec![]).unwrap().json;
        let found: Value = serde_json::from_str(&found).unwrap();
        let boxes: Vec<[f64; 4]> = (found["matches"].as_array().unwrap().iter())
            .map(|m| {
                let r = &m["rects"][0];
                let at = |key: &str| r[key].as_f64().unwrap();
                let (x, y) = (at("x"), at("y"));
                [x, y, x + at("width"), y + at("height")]
            })
            .collect();
        let [plain, shadowed] = boxes[..] else {
            panic!("{word}: {boxes:?}");
        };
        for (x, y) in [(0.0, 0.0), (dx, dy)] {
            let holds = shadowed[0] <= plain[0] + x + 0.1
                && shadowed[1] <= plain[1] + y + 0.1
                && shadowed[2] >= plain[2] + x - 0.1
                && shadowed[3] >= plain[3] + y - 0.1;
            assert!(holds, "{word}: {shadowed:?} round {plain:?} + {x}, {y}");
        }
        let marks = json!({ "marks": [{ "page": 1, "rects": found["matches"][1]["rects"] }] });
        let out = call_static("redact.apply", &marks.to_string(), vec![file.clone()]).unwrap();
        let left = lines(&open(&out.blobs[0]), 1);
        // The ل may go with the word it is drawn through; no more than it.
        let own = left.iter().find(|l| l.starts_with(&before[..4]));
        let own = own.map(|l| l.trim().to_string()).unwrap_or_default();
        assert!(
            before.starts_with(&own) && own.len() + 5 >= before.len(),
            "{word}: {left:?}"
        );
        assert_eq!(left.len(), 2, "{word}: {left:?}");
    }
}

/// How many letters go from the file when every match of `word` on `page` is
/// redacted: those one sees and those of the shadows under them.
fn letters_taken(file: &[u8], page: usize, word: &str) -> u64 {
    let asked = json!({ "query": word, "pages": [page] }).to_string();
    let found = open(file).call("redact.find", &asked, vec![]).unwrap().json;
    let found: Value = serde_json::from_str(&found).unwrap();
    let marks: Vec<Value> = (found["matches"].as_array().unwrap().iter())
        .map(|m| json!({ "page": page, "rects": m["rects"] }))
        .collect();
    assert_eq!(marks.len(), 1, "{word}, page {}", page + 1);
    let marks = json!({ "marks": marks }).to_string();
    let out = call_static("redact.apply", &marks, vec![file.to_vec()]).unwrap();
    let left = lines(&open(&out.blobs[0]), page).join(" ");
    assert!(!left.contains(word), "{word}, page {}: {left}", page + 1);
    let said: Value = serde_json::from_str(&out.json).unwrap();
    said["glyphs"].as_u64().unwrap()
}

/// A bracket beside a redacted word stays whole, and its shadow with it. The
/// box is made to reach round the word's shadow, and took the letter of one
/// bracket in «(الرياض)» and the shadow of the other (2027-01-01).
///
/// `shadowed-brackets.pdf` has, for each of three fonts, a page with no shadow
/// and then four with one: a shadow, a large one, one up and to the left, and
/// two at once.
#[test]
fn what_stands_beside_a_shadowed_word_keeps_its_letter_and_its_shadow() {
    let file = fixture("shadowed-brackets.pdf");
    let copies = [1, 2, 2, 2, 3];
    let mut wrong = vec![];
    for font in 0..3 {
        let plain = letters_taken(&file, font * copies.len(), "الرياض");
        for (k, times) in copies.iter().enumerate() {
            let taken = letters_taken(&file, font * copies.len() + k, "الرياض");
            // The large one stands further off than a bracket is wide: no box
            // takes the word's last shadow and leaves the bracket over it. One
            // letter goes with the word there, and no more.
            let with_it = u64::from(k == 2);
            if !(plain * times..=plain * times + with_it).contains(&taken) {
                wrong.push(format!(
                    "font {font}, shadow {k}: {taken} letters, not {plain} times {times}"
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// The same in Latin letters, the shadow to each side; and a word with a
/// shadow between brackets that have none.
#[test]
fn a_bracket_beside_a_shadowed_word_stays_on_either_side() {
    for (dx, dy) in [(2, -2), (4, -3), (-3, 2), (-4, 0), (4, 0), (0, -4)] {
        let whole = format!(
            "BT /F 20 Tf .6 g {} {} Td (Signed by \\(Haddad\\) today) Tj \
             0 g {} {} Td (Signed by \\(Haddad\\) today) Tj ET",
            50 + dx,
            100 + dy,
            -dx,
            -dy
        );
        assert_eq!(letters_taken(&drawn(&whole), 0, "Haddad"), 12, "{dx} {dy}");
        // «(» is 6.66 wide at this size, and «Haddad» 69.
        let word_only = format!(
            "BT /F 20 Tf 0 g 50 100 Td (\\() Tj .6 g {} {dy} Td (Haddad) Tj \
             0 g {} {} Td (Haddad) Tj 70.04 0 Td (\\) today) Tj ET",
            6.66 + f64::from(dx),
            -dx,
            -dy
        );
        let taken = letters_taken(&drawn(&word_only), 0, "Haddad");
        assert_eq!(taken, 12, "{dx} {dy}, no shadow beside");
    }
}

/// Copy takes this engine's words where a selection is drawn twice, and the
/// screen's own reader's elsewhere: it has to be told which this is.
#[test]
fn a_selection_says_when_it_is_drawn_twice() {
    let mut doc = open(&shadowed());
    let pages = typed().len();
    for page in 0..pages {
        let everything = json!([{ "x": -1e6, "y": -1e6, "width": 2e6, "height": 2e6 }]);
        let corner = json!([{ "x": 0, "y": 0, "width": 2, "height": 2 }]);
        for (boxes, twice) in [(everything, page < SHADOWED), (corner, false)] {
            let asked = json!({ "page": page, "boxes": boxes }).to_string();
            let said = doc.call("view.text", &asked, vec![]).unwrap().json;
            let said: Value = serde_json::from_str(&said).unwrap();
            assert_eq!(said["twice"], twice, "page {}", page + 1);
        }
    }
}

/// `shadowed-numbers.pdf`: for each font the plain page, then one for each
/// kind of shadow and outline.
const LOOKS: usize = 9;

/// Figures in groups, vowels and stretched words: a space between two numbers
/// has its own shadow, and was there twice, so a search missed the number.
#[test]
fn figures_and_vowels_with_a_shadow_are_read_as_without() {
    let doc = open(&fixture("shadowed-numbers.pdf"));
    assert_eq!(doc.page_count() % LOOKS, 0);
    let wrong: Vec<String> = (0..doc.page_count())
        .flat_map(|page| {
            let plain = lines(&doc, page - page % LOOKS);
            let read = lines(&doc, page);
            let lost: Vec<String> = (plain.iter())
                .filter(|line| !read.contains(line))
                .map(|line| format!("page {}: {line:?} is not in {read:?}", page + 1))
                .collect();
            assert!(plain.len() >= 8, "page {}: {plain:?}", page + 1);
            lost
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// A phone number that "Find and redact" passes over stays in the file, and
/// nothing says so.
#[test]
fn a_phone_number_with_a_shadow_is_found_and_redacted() {
    let bytes = fixture("shadowed-numbers.pdf");
    let mut doc = open(&bytes);
    let pages = doc.page_count();
    let mut marks: Vec<Value> = vec![];
    for (query, each) in [("055 555 5555", 2), ("٠١١ ٢٢٢ ٣٣٤٤", 1)] {
        let asked = json!({ "query": query, "pages": (0..pages).collect::<Vec<_>>() });
        let found = doc.call("redact.find", &asked.to_string(), vec![]).unwrap();
        let found: Value = serde_json::from_str(&found.json).unwrap();
        let found = found["matches"].as_array().unwrap();
        for page in 0..pages {
            let on = found.iter().filter(|m| m["page"] == page).count();
            assert_eq!(on, each, "{query} on page {}", page + 1);
        }
        marks.extend((found.iter()).map(|m| json!({ "page": m["page"], "rects": m["rects"] })));
    }
    let marks = json!({ "marks": marks }).to_string();
    let out = call_static("redact.apply", &marks, vec![bytes]).unwrap();
    let after = open(&out.blobs[0]);
    for page in 0..pages {
        let left = lines(&after, page).join("\n");
        let count = |words: &str| left.matches(words).count();
        assert_eq!(count("555"), 2, "page {}: {left}", page + 1);
        assert_eq!(count("٣٣٤٤"), 0, "page {}: {left}", page + 1);
    }
}

/// How many points of page `a`, drawn at twice its size, are plainly another
/// colour than those of `b`, beside the box `but` (in points of the page).
fn points_off(a: &warraq_render::Bitmap, b: &warraq_render::Bitmap, but: &Value) -> usize {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let side = |key: &str| 2.0 * but[key].as_f64().unwrap();
    let (x, y) = (side("x") - 1.0, side("y") - 1.0);
    let (right, foot) = (x + side("width") + 2.0, y + side("height") + 2.0);
    let points = a
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.rgba.as_chunks::<4>().0);
    points
        .enumerate()
        .filter(|(k, _)| {
            let at = (k % a.width as usize, k / a.width as usize);
            let (c, r) = (at.0 as f64, at.1 as f64);
            !(x <= c && c <= right && y <= r && r <= foot)
        })
        .filter(|(_, (a, b))| a.iter().zip(*b).any(|(a, b)| a.abs_diff(*b) > 20))
        .count()
}

/// A blur reaches further than the letters a mark is fitted to. With the mark
/// alone cleared, a faint rim of the word's glow stayed round the empty place
/// (bug L161), and with the mark made larger the next word's glow went too.
/// A button behind the word, or its shadow, is no glow of the word.
#[test]
fn a_redacted_words_glow_goes_and_the_next_words_stays() {
    let bytes = fixture("glowing-titles.pdf");
    for (page, word) in [(0, "السنوي"), (2, "report"), (4, "report")] {
        let mut doc = open(&bytes);
        let asked = json!({ "query": word, "pages": [page] }).to_string();
        let found = doc.call("redact.find", &asked, vec![]).unwrap().json;
        let found: Value = serde_json::from_str(&found).unwrap();
        assert_eq!(found["total"], 1, "{word}");
        let marks = json!({
            "marks": [{ "page": page, "rects": found["matches"][0]["rects"] }],
            "fill": null,
        });
        let out = call_static("redact.apply", &marks.to_string(), vec![bytes.clone()]).unwrap();
        let after = open(&out.blobs[0]).render_page(page, 2.0).unwrap();
        let wanted = doc.render_page(page + 1, 2.0).unwrap();
        let mark = &found["matches"][0]["rects"][0];
        let off = points_off(&after, &wanted, mark);
        assert!(off < 4, "page {page}: {off} points beside the mark");
    }
}
