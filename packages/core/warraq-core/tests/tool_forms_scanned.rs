//! Blanks on a scanned form (docs/backlog/owner-notes-2026-12-31.md, N1): a
//! page that is one picture has no letters and no lines of its own, and
//! `forms.detect` finds the places to write on in the picture. The forms are
//! made up (tests/fixtures/forms-scanned/make.py), clean and worn, with the
//! true places of their blanks beside them.
use serde_json::{json, Value};
use warraq_core::{call_static, Document};

mod scanned;
use scanned::{detect, folder, json_of, run, score, truth_in, words_of, Score};

fn scan(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/{name}", folder())).unwrap()
}

fn fields(page: &Value) -> Vec<Value> {
    page["fields"].as_array().cloned().unwrap_or_default()
}

/// The floor under what is found: of the blanks on every page, at least this
/// share, with at most this many wrong ones.
fn holds(scores: &[Score]) {
    let mut failures = Vec::new();
    for s in scores {
        let (recall, wrong) = if s.worn { (0.90, 2) } else { (0.95, 1) };
        if s.recall() < recall || s.wrong.len() > wrong {
            failures.push(format!(
                "{}: {} of {} found, {} wrong\n  missed {:#?}\n  wrong {:#?}",
                s.file,
                s.found,
                s.truth,
                s.wrong.len(),
                s.missed,
                s.wrong
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn the_scanned_forms_are_found_well() {
    let scores = run(&folder(), "first", false);
    assert_eq!(scores.len(), 24, "eight pages, clean and worn two ways");
    holds(&scores);
}

/// Forms drawn after the detector was written: other sizes, line weights,
/// layouts and fonts, a photo of a sheet, a copier's pure black and white.
/// What it found of them before it was made better on them, and after, is in
/// docs/testing/scanned-forms.md.
#[test]
fn the_forms_drawn_after_it_was_written_are_found_as_well() {
    let scores = run(&folder(), "held-out", false);
    assert_eq!(scores.len(), 30, "ten pages, clean and worn two ways");
    holds(&scores);
}

/// And forms drawn after it was made better on those: white words on a dark
/// bar, dates typed as `____/____`, a table a copier made black and white,
/// rounded boxes, a caption at the start of its line, a tinted panel, and a
/// receipt with nothing to fill in, signed, stamped and with two codes on it.
#[test]
fn the_forms_drawn_later_still_are_found_as_well() {
    let scores = run(&folder(), "later", false);
    assert_eq!(scores.len(), 15, "five pages, clean and worn two ways");
    holds(&scores);
    let found: usize = scores.iter().map(|s| s.found).sum();
    let truth: usize = scores.iter().map(|s| s.truth).sum();
    let wrong: usize = scores.iter().map(|s| s.wrong.len()).sum();
    assert!(
        found as f32 >= 0.98 * truth as f32 && wrong <= 2,
        "{found} of {truth} found, {wrong} wrong"
    );
}

#[test]
fn a_page_that_is_one_picture_says_where_its_blanks_are() {
    let page = detect(scan("ar-lines.pdf"), json!({}));
    let found = fields(&page);
    assert_eq!(found.len(), 14, "{found:#?}");
    assert_eq!(page["picture"]["words"], "none");
    assert!(page["picture"]["angle"].as_f64().unwrap().abs() < 0.2);
    let mut names = std::collections::BTreeSet::new();
    for f in &found {
        assert_eq!(f["from"], "picture");
        assert_eq!(f["source"], "line");
        assert_eq!(f["named"], false, "nothing on the page could be read");
        assert_eq!(f["tooltip"], "");
        assert_eq!(f["comb"], Value::Null);
        assert!(names.insert(f["name"].as_str().unwrap().to_string()));
    }
    // Named in order, and the first is the first line of the form: its label
    // is at the right, as Arabic has it, and so the numbers are Arabic.
    assert_eq!(found[0]["name"], "حقل 1");
    assert_eq!(found[0]["rtl"], true);
    assert!(found[0]["rect"][1].as_f64().unwrap() < found[1]["rect"][1].as_f64().unwrap());
    // The English one has its labels at the left.
    let page = detect(scan("en-lines.pdf"), json!({}));
    assert_eq!(fields(&page)[0]["rtl"], false);
    assert_eq!(fields(&page)[0]["name"], "Field 1");
}

#[test]
fn a_turned_scan_says_how_far_and_its_blanks_lie_along_the_page() {
    for (name, turn) in [("en-lines-a.pdf", 0.7), ("ar-table-b.pdf", -1.8)] {
        let page = detect(scan(name), json!({}));
        let angle = page["picture"]["angle"].as_f64().expect("a scan");
        assert!((angle - turn).abs() <= 0.15, "{name}: {angle}");
        let (w, h) = (
            page["width"].as_f64().unwrap(),
            page["height"].as_f64().unwrap(),
        );
        for f in fields(&page) {
            let r: Vec<f64> = (0..4).map(|i| f["rect"][i].as_f64().unwrap()).collect();
            assert!(r[0] >= 0.0 && r[1] >= 0.0 && r[2] <= w && r[3] <= h, "{f}");
            assert!(r[2] - r[0] > 4.0 && r[3] - r[1] > 4.0, "{f}");
        }
    }
}

#[test]
fn a_page_of_print_with_figures_and_a_photograph_has_no_blanks() {
    for name in ["printed.pdf", "printed-a.pdf", "printed-b.pdf"] {
        let page = detect(scan(name), json!({}));
        assert!(page["picture"].is_object(), "{name} was looked into");
        assert_eq!(fields(&page), Vec::<Value>::new(), "{name}");
    }
}

/// Real scans of real pages, none of them a form (tests/corpus/arabic). The
/// last is a bare page of a manuscript, photographed on a dark table: measured
/// against the table, the stains of its paper were lines to write on.
#[test]
fn the_corpus_scans_have_no_blanks() {
    for (name, pages) in [
        ("E_commons_qarar193_toshiba_estudio_mfp_scan.pdf", "{}"),
        ("E_commons_tafsir_surat_alnur_pd_scan_p1-3.pdf", "{}"),
        (
            "E_ia_bv056_arabic_manuscript_1924_ocr_text_layer.pdf",
            r#"{"pages":[1]}"#,
        ),
    ] {
        let pdf = std::fs::read(format!(
            "{}/tests/corpus/arabic/realworld/{name}",
            scanned::repo()
        ))
        .unwrap();
        let reply = call_static("forms.detect", pages, vec![pdf]).unwrap();
        for page in json_of(&reply)["pages"].as_array().unwrap() {
            assert!(page["picture"].is_object(), "{name} is a scan");
            assert_eq!(
                fields(page),
                Vec::<Value>::new(),
                "{name} {}",
                page["index"]
            );
        }
    }
}

#[test]
fn the_words_a_host_read_name_the_blanks() {
    let truth = truth_in(&folder());
    let mut all = Score::default();
    for s in run(&folder(), "first", true) {
        assert!(
            s.named as f32 >= 0.85 * s.labelled as f32,
            "{}: {} of {} named; {:#?}",
            s.file,
            s.named,
            s.labelled,
            s.misnamed
        );
        all.add(&s);
    }
    assert!(all.labelled > 200, "{}", all.labelled);
    assert!(
        all.named as f32 >= 0.95 * all.labelled as f32,
        "{} of {} named",
        all.named,
        all.labelled
    );
    assert!(
        all.typed as f32 >= 0.95 * all.labelled as f32,
        "{} of {} of the right kind",
        all.typed,
        all.labelled
    );
    for (set, least) in [("held-out", 500), ("later", 250)] {
        let mut all = Score::default();
        for s in run(&folder(), set, true) {
            all.add(&s);
        }
        assert!(all.labelled > least, "{set}: {}", all.labelled);
        assert!(
            all.named as f32 >= 0.9 * all.labelled as f32,
            "{set}: {} of {} named; {:#?}",
            all.named,
            all.labelled,
            all.misnamed
        );
    }
    // Arabic from the right of its line, English from the left of its own.
    let layout = &truth.layouts["ar-lines"];
    let page = detect(
        scan("ar-lines-b.pdf"),
        json!({ "words": words_of(layout, -1.8) }),
    );
    assert_eq!(page["picture"]["words"], "given");
    let of = |name: &str| {
        fields(&page)
            .into_iter()
            .find(|f| f["name"] == name)
            .unwrap_or_else(|| panic!("{name} in {page:#}"))
    };
    let name = of("الاسم الكامل");
    assert_eq!(
        (name["kind"].as_str(), name["rtl"].as_bool()),
        (Some("text"), Some(true))
    );
    assert_eq!(name["named"], true);
    assert_eq!(name["tooltip"], "الاسم الكامل:");
    let born = of("تاريخ الميلاد");
    assert_eq!(
        (born["kind"].as_str(), born["pattern"].as_str()),
        (Some("date"), Some("dd/mm/yyyy"))
    );
    assert_eq!(of("التوقيع")["kind"], "signature");
}

#[test]
fn the_same_places_come_back_with_words_and_without() {
    let truth = truth_in(&folder());
    for name in ["en-boxes", "ar-dots", "bi-form", "en-comb"] {
        let file = format!("{name}-a.pdf");
        let plain = fields(&detect(scan(&file), json!({})));
        let words = words_of(&truth.layouts[name], 0.7);
        let named = fields(&detect(scan(&file), json!({ "words": words })));
        assert!(!plain.is_empty(), "{file}");
        // Order can differ (a page known to be English reads from the left);
        // the places do not.
        let places = |list: &[Value]| {
            let mut v: Vec<String> = list.iter().map(|f| f["rect"].to_string()).collect();
            v.sort();
            v
        };
        assert_eq!(places(&plain), places(&named), "{file}");
    }
}

#[test]
fn after_scan_and_ocr_the_pages_own_words_name_them() {
    let truth = truth_in(&folder());
    let layout = &truth.layouts["ar-lines"];
    let font = std::fs::read(format!("{}/tests/fonts/Amiri-Regular.ttf", scanned::repo())).unwrap();
    // What Scan & OCR writes: the words, straightened, and how far to turn them.
    let layer = json!({ "pages": words_of(layout, -1.8) });
    let reply = call_static(
        "ocr.add_text_layer",
        &layer.to_string(),
        vec![scan("ar-lines-b.pdf"), font],
    )
    .unwrap();
    let page = detect(reply.blobs[0].clone(), json!({}));
    assert_eq!(page["picture"]["words"], "page");
    let file = truth
        .files
        .iter()
        .find(|f| f.file == "ar-lines-b.pdf")
        .unwrap();
    let s = score(file, layout, &page);
    assert!(s.recall() >= 0.9 && s.wrong.len() <= 1, "{s:#?}");
    assert!(s.named as f32 >= 0.9 * s.labelled as f32, "{s:#?}");
}

#[test]
fn a_typed_page_with_a_scanned_part_gets_both() {
    let truth = truth_in(&folder());
    let layout = &truth.layouts["mixed"];
    let page = detect(scan("mixed.pdf"), json!({ "words": words_of(layout, 0.0) }));
    let found = fields(&page);
    let file = truth.files.iter().find(|f| f.file == "mixed.pdf").unwrap();
    let s = score(file, layout, &page);
    assert_eq!((s.found, s.wrong.len()), (s.truth, 0), "{s:#?}");
    let from = |name: &str| {
        found
            .iter()
            .find(|f| f["name"] == name)
            .unwrap_or_else(|| panic!("{name} in {found:#?}"))["from"]
            .clone()
    };
    assert_eq!(from("Booking number"), "page");
    assert_eq!(from("Arrival"), "page");
    assert_eq!(from("Guest name"), "picture");
    assert_eq!(from("Breakfast/Yes"), "picture");
    assert_eq!(from("Signature"), "picture");
}

#[test]
fn nothing_is_proposed_over_a_field_the_scan_was_given() {
    let pdf = scan("en-boxes.pdf");
    let found = fields(&detect(pdf.clone(), json!({})));
    assert!(found.len() >= 18, "{}", found.len());
    let accepted: Vec<Value> = found
        .iter()
        .map(|f| {
            json!({
                "page": 0, "kind": f["kind"], "name": f["name"], "tooltip": f["tooltip"],
                "rect": f["rect"], "rtl": f["rtl"], "pattern": f["pattern"], "comb": f["comb"],
            })
        })
        .collect();
    let reply = call_static(
        "forms.create",
        &json!({ "fields": accepted }).to_string(),
        vec![pdf.clone()],
    )
    .unwrap();
    let made = reply.blobs[0].clone();
    assert!(made.starts_with(&pdf), "an update of the scan");
    assert_eq!(
        Document::open(made.clone(), None)
            .unwrap()
            .form()
            .fields
            .len(),
        found.len()
    );
    assert_eq!(fields(&detect(made, json!({}))), Vec::<Value>::new());
}

#[test]
fn a_row_of_letter_boxes_is_one_field_that_takes_one_letter_a_box() {
    let page = detect(scan("en-comb.pdf"), json!({}));
    let rows: Vec<Value> = fields(&page)
        .into_iter()
        .filter(|f| f["source"] == "comb")
        .collect();
    let counts: Vec<u64> = rows.iter().map(|f| f["comb"].as_u64().unwrap()).collect();
    assert_eq!(counts, [20, 20, 10, 12, 8], "{rows:#?}");
    let row = &rows[2];
    let reply = call_static(
        "forms.create",
        &json!({ "fields": [{
            "page": 0, "kind": "text", "name": "pass", "rect": row["rect"], "comb": row["comb"],
        }]})
        .to_string(),
        vec![scan("en-comb.pdf")],
    )
    .unwrap();
    let doc = lopdf::Document::load_mem(&reply.blobs[0]).unwrap();
    let field = doc
        .objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .find(|d| d.get(b"T").is_ok())
        .expect("the field");
    assert_eq!(field.get(b"MaxLen").unwrap().as_i64().unwrap(), 10);
    let flags = field.get(b"Ff").unwrap().as_i64().unwrap();
    assert_ne!(flags & (1 << 24), 0, "one letter to a box");
}

/// What is written in a row of letter boxes stands one letter to a box: from
/// the left in English and for a number, from the right in Arabic, and each
/// Arabic letter as it is written alone.
#[test]
fn what_is_filled_into_letter_boxes_stands_one_letter_to_a_box() {
    let page = detect(scan("en-comb.pdf"), json!({}));
    let rows: Vec<Value> = fields(&page)
        .into_iter()
        .filter(|f| f["source"] == "comb")
        .collect();
    let amiri =
        std::fs::read(format!("{}/tests/fonts/Amiri-Regular.ttf", scanned::repo())).unwrap();
    let make = |name: &str, row: &Value, rtl: bool| {
        json!({ "page": 0, "kind": row["kind"], "name": name, "rect": row["rect"],
                "comb": row["comb"], "rtl": rtl, "pattern": row["pattern"] })
    };
    let made = call_static(
        "forms.create",
        &json!({ "fields": [
            make("family", &rows[0], false),
            make("first", &rows[1], true),
            make("number", &rows[2], true),
            make("day", &rows[4], false),
        ]})
        .to_string(),
        vec![scan("en-comb.pdf")],
    )
    .unwrap();
    let filled = call_static(
        "forms.fill",
        &json!({ "values": [
            { "name": "family", "value": "WARD" },
            { "name": "first", "value": "محمد علي" },
            { "name": "number", "value": "70412" },
            { "name": "day", "value": "03122026" },
        ]})
        .to_string(),
        vec![made.blobs[0].clone(), amiri.clone()],
    )
    .unwrap();
    let flat = call_static("forms.flatten", "{}", vec![filled.blobs[0].clone(), amiri]).unwrap();
    let doc = Document::open(flat.blobs[0].clone(), None).unwrap();
    let glyphs = doc.glyphs(0).unwrap();
    // The letter in each box of a row, from the left.
    let boxes = |row: &Value| -> Vec<String> {
        let r: Vec<f32> = (0..4)
            .map(|i| row["rect"][i].as_f64().unwrap() as f32)
            .collect();
        let n = row["comb"].as_u64().unwrap() as usize;
        let step = (r[2] - r[0]) / n as f32;
        let mut out = vec![String::new(); n];
        for g in &glyphs {
            let (x, text) = (g.x + g.advance / 2.0, g.text.clone().unwrap_or_default());
            if g.y > r[1] && g.y < r[3] && x > r[0] && x < r[2] && !text.trim().is_empty() {
                let at = ((x - r[0]) / step) as usize;
                // In the middle of its box, and clear of its sides.
                let (left, right) = (r[0] + at as f32 * step, r[0] + (at + 1) as f32 * step);
                assert!(
                    g.x > left + 0.5 && g.x + g.advance < right - 0.5,
                    "{text} {g:?}"
                );
                assert!((x - (left + right) / 2.0).abs() < 1.0, "{text} {g:?}");
                out[at].push_str(&text);
            }
        }
        out
    };
    let joined = |row: &Value| {
        let letters = boxes(row);
        assert!(
            letters.iter().all(|l| l.chars().count() <= 1),
            "{letters:?}"
        );
        letters
            .iter()
            .map(|l| if l.is_empty() { "." } else { l })
            .collect::<String>()
    };
    assert_eq!(joined(&rows[0]), format!("WARD{}", ".".repeat(16)));
    // From the right: the first letter is in the last box, and the space
    // between two words is a box of its own.
    assert_eq!(joined(&rows[1]), format!("{}يلع.دمحم", ".".repeat(12)));
    assert_eq!(joined(&rows[2]), ".....70412");
    // A date in eight boxes has no room for slashes: it is kept as typed.
    assert_eq!(joined(&rows[4]), "03122026");
    let form = Document::open(filled.blobs[0].clone(), None)
        .unwrap()
        .form();
    let day = form.fields.iter().find(|f| f.name == "day").unwrap();
    assert_eq!(day.value, "03122026");
}

/// A value with more letters than there are boxes loses none of them.
#[test]
fn a_value_longer_than_its_letter_boxes_is_drawn_whole() {
    let amiri =
        std::fs::read(format!("{}/tests/fonts/Amiri-Regular.ttf", scanned::repo())).unwrap();
    let made = call_static(
        "forms.create",
        &json!({ "fields": [{ "page": 0, "kind": "text", "name": "code", "comb": 4,
                              "rect": [150.0, 300.0, 230.0, 320.0] }]})
        .to_string(),
        vec![scan("en-lines.pdf")],
    )
    .unwrap();
    let values = json!({ "values": [{ "name": "code", "value": "ABCDEFG" }] });
    let filled = call_static(
        "forms.fill",
        &values.to_string(),
        vec![made.blobs[0].clone(), amiri.clone()],
    )
    .unwrap();
    let flat = call_static("forms.flatten", "{}", vec![filled.blobs[0].clone(), amiri]).unwrap();
    let text: String = Document::open(flat.blobs[0].clone(), None)
        .unwrap()
        .glyphs(0)
        .unwrap()
        .iter()
        .filter_map(|g| g.text.clone())
        .collect();
    assert!(text.contains("ABCDEFG"), "{text}");
}

#[test]
fn asked_page_by_page_no_name_comes_twice() {
    let whole = call_static(
        "pages.combine",
        "{}",
        vec![scan("ar-lines.pdf"), scan("ar-lines.pdf")],
    )
    .unwrap()
    .blobs[0]
        .clone();
    // Asked for at once: numbered on through the file.
    let reply = call_static("forms.detect", "{}", vec![whole.clone()]).unwrap();
    let pages = json_of(&reply)["pages"].as_array().unwrap().clone();
    assert_eq!(fields(&pages[1])[0]["name"], "حقل 15");
    // One by one, on an open document, with the names so far passed on.
    let mut doc = Document::open(whole, None).unwrap();
    let mut names: Vec<String> = Vec::new();
    for (index, at_once) in pages.iter().enumerate() {
        let args = json!({ "pages": [index], "taken": names });
        let reply = doc.call("forms.detect", &args.to_string(), vec![]).unwrap();
        let page = json_of(&reply)["pages"][0].clone();
        assert_eq!(page["index"], index);
        assert_eq!(page["fields"], at_once["fields"]);
        names.extend(
            fields(&page)
                .iter()
                .map(|f| f["name"].as_str().unwrap().to_string()),
        );
    }
    let distinct: std::collections::BTreeSet<&String> = names.iter().collect();
    assert_eq!((names.len(), distinct.len()), (28, 28));
}

#[test]
fn a_page_with_no_picture_is_read_as_it_was() {
    let typed = std::fs::read(format!(
        "{}/tests/fixtures/forms/en-form.pdf",
        scanned::repo()
    ))
    .unwrap();
    let page = detect(typed, json!({}));
    assert_eq!(page["picture"], Value::Null);
    let found = fields(&page);
    assert!(found.len() > 3);
    for f in &found {
        assert_eq!(
            (f["from"].as_str(), f["named"].as_bool()),
            (Some("page"), Some(true))
        );
    }
    // And a scan, when pictures are not to be looked into.
    let page = detect(scan("en-lines.pdf"), json!({ "pictures": false }));
    assert_eq!(page["picture"], Value::Null);
    assert_eq!(fields(&page), Vec::<Value>::new());
}

/// Phone apps often make a page as many points wide as the photo has pixels:
/// the same form on paper twice the size.
#[test]
fn a_page_measured_in_pixels_is_read_like_the_same_page_in_points() {
    let mut doc = lopdf::Document::load_mem(&scan("en-boxes.pdf")).unwrap();
    let k = 2.5f32;
    let page = *doc.get_pages().get(&1).unwrap();
    let content = doc.get_page_contents(page)[0];
    let box_ = [0.0, 0.0, 595.28 * k, 841.89 * k].map(lopdf::Object::Real);
    doc.get_dictionary_mut(page)
        .unwrap()
        .set("MediaBox", box_.to_vec());
    let draw = format!("q {} 0 0 {} 0 0 cm /Im0 Do Q", 595.28 * k, 841.89 * k);
    doc.get_object_mut(content)
        .unwrap()
        .as_stream_mut()
        .unwrap()
        .set_plain_content(draw.into_bytes());
    let mut large = Vec::new();
    doc.save_to(&mut large).unwrap();
    let small = fields(&detect(scan("en-boxes.pdf"), json!({})));
    let big = fields(&detect(large, json!({})));
    assert!(!small.is_empty());
    assert_eq!(small.len(), big.len());
    for (a, b) in small.iter().zip(&big) {
        assert_eq!(a["kind"], b["kind"]);
        for i in 0..4 {
            let (x, y) = (
                a["rect"][i].as_f64().unwrap() * f64::from(k),
                b["rect"][i].as_f64().unwrap(),
            );
            assert!((x - y).abs() < 3.0, "{a} {b}");
        }
    }
}
