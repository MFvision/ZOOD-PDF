//! Prints what Prepare form's detection proposes for a PDF, and, given the
//! labelled set, how well it finds the fields a person marked.
//!
//!   cargo run -p warraq-core --example detect_fields -- file.pdf
//!   cargo run -p warraq-core --example detect_fields -- --eval <repo>
//!   cargo run --release -p warraq-core --example detect_fields -- --scans [folder]
//!
//! `--eval` reads `tests/fixtures/forms/truth.json` and prints precision,
//! recall, and how often the type and the name are right, per file and in
//! total — the numbers `docs/STATUS.md` reports.
//!
//! `--scans` does the same for the made-up scanned forms
//! (`tests/fixtures/forms-scanned`, or another folder `make.py` drew), where
//! every page is one picture: how many blanks are found without a word read,
//! and how many are named and typed right once the words are given. The
//! numbers `docs/testing/scanned-forms.md` reports.
use warraq_core::tools::forms_eval::{evaluate, Totals};

#[path = "../tests/scanned/mod.rs"]
mod scanned;

/// One set of scanned forms: a line for each file, and what went wrong.
fn scans(folder: &str, set: &str) {
    println!(
        "{:<22} {:>5} {:>5} {:>5} {:>6} {:>6} {:>7} {:>6} {:>6}",
        set, "truth", "found", "wrong", "recall", "prec", "ms", "name", "type"
    );
    let mut totals = [scanned::Score::default(), scanned::Score::default()];
    let named = scanned::run(folder, set, true);
    for (s, n) in scanned::run(folder, set, false).iter().zip(&named) {
        println!(
            "{:<22} {:>5} {:>5} {:>5} {:>6.2} {:>6.2} {:>7.0} {:>6} {:>6}",
            s.file,
            s.truth,
            s.found,
            s.wrong.len(),
            s.recall(),
            s.precision(),
            s.took,
            format!("{}/{}", n.named, n.labelled),
            format!("{}/{}", n.typed, n.labelled),
        );
        for miss in &s.missed {
            println!("    missed: {miss}");
        }
        for wrong in &s.wrong {
            println!("    wrong:  {wrong}");
        }
        for name in &n.misnamed {
            println!("    name:   {name}");
        }
        if s.combs != s.counted {
            println!(
                "    boxes counted right in {} of {} rows",
                s.counted, s.combs
            );
        }
        let mut both = s.clone();
        (both.labelled, both.named, both.typed) = (n.labelled, n.named, n.typed);
        totals[usize::from(s.worn)].add(&both);
    }
    for (t, which) in totals.iter().zip(["clean", "worn"]) {
        println!(
            "{:<22} {:>5} {:>5} {:>5} {:>6.3} {:>6.3} {:>7} {:>6} {:>6}",
            format!("{set}, {which}"),
            t.truth,
            t.found,
            t.wrong.len(),
            t.recall(),
            t.precision(),
            "",
            format!("{}/{}", t.named, t.labelled),
            format!("{}/{}", t.typed, t.labelled),
        );
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--scans") {
        let folder = args.get(1).cloned().unwrap_or_else(scanned::folder);
        let mut sets: Vec<String> = Vec::new();
        for f in scanned::truth_in(&folder).files {
            if !sets.contains(&f.set) {
                sets.push(f.set);
            }
        }
        for set in sets {
            scans(&folder, &set);
        }
        return;
    }
    if args.first().map(String::as_str) == Some("--eval") {
        let repo = args.get(1).map(String::as_str).unwrap_or(".");
        let (rows, totals): (Vec<_>, Totals) = evaluate(repo);
        println!(
            "{:<48} {:>5} {:>5} {:>5} {:>6} {:>6} {:>6} {:>6}",
            "file", "truth", "found", "match", "prec", "recall", "type", "name"
        );
        for r in &rows {
            println!(
                "{:<48} {:>5} {:>5} {:>5} {:>6.2} {:>6.2} {:>6.2} {:>6.2}",
                r.file,
                r.truth,
                r.found,
                r.matched,
                r.precision(),
                r.recall(),
                r.type_rate(),
                r.name_rate()
            );
            for miss in &r.misses {
                println!("    missed: {miss}");
            }
            for extra in &r.extras {
                println!("    extra:  {extra}");
            }
            for wrong in &r.wrong {
                println!("    wrong:  {wrong}");
            }
        }
        for t in &totals.1 {
            println!(
                "{:<48} {:>5} {:>5} {:>5} {:>6.2} {:>6.2} {:>6.2} {:>6.2}",
                t.file,
                t.truth,
                t.found,
                t.matched,
                t.precision(),
                t.recall(),
                t.type_rate(),
                t.name_rate()
            );
        }
        let t = &totals.0;
        println!(
            "{:<48} {:>5} {:>5} {:>5} {:>6.2} {:>6.2} {:>6.2} {:>6.2}",
            "TOTAL",
            t.truth,
            t.found,
            t.matched,
            t.precision(),
            t.recall(),
            t.type_rate(),
            t.name_rate()
        );
        return;
    }
    for path in args {
        let bytes = std::fs::read(&path).expect("read the file");
        let doc = warraq_core::Document::open(bytes, None).expect("open the file");
        for (page, found) in doc.detect_fields(&[]).expect("detect") {
            println!("{path} page {}", page + 1);
            for p in found {
                println!(
                    "  {:<10} {:<8} {:<30} [{:.0} {:.0} {:.0} {:.0}] rtl={} {:?}",
                    p.kind,
                    p.source,
                    p.name,
                    p.rect[0],
                    p.rect[1],
                    p.rect[2],
                    p.rect[3],
                    p.rtl,
                    p.tooltip
                );
            }
        }
    }
}
