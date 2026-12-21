//! Running a form's scripts the way Acrobat runs them, in Rust.
//!
//! When a value is committed, its field's keystroke check (`/K`) and
//! validation (`/V`) run; a value either fails there — and is not kept — or
//! every calculation (`/C`) then runs once, in the form's calculation order
//! (`/CO`), each seeing the results of those before it. Last, each field's
//! format (`/F`) says how its value is shown. Only scripts `script::parse`
//! accepts are run; any other is skipped, never executed.
use std::collections::BTreeMap;

use super::format::{
    arabic_digits, format_date, format_hijri, format_number, format_percent, format_special,
    latin_digits, parse_date, parse_hijri, parse_number, special_accepts, Shown,
};
use super::interp::{self, Form, Program};
use super::script::{parse, Action, SimpleOp, Stage};

/// A field as the form holds it now: its value and its scripts.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FieldState {
    pub name: String,
    pub value: String,
    pub keystroke: Option<String>,
    pub format: Option<String>,
    pub validate: Option<String>,
    pub calculate: Option<String>,
    /// For a list or drop-down: what the option it holds shows (the value
    /// itself where the form stores no other). Its own keystroke script is
    /// told of the choice, as a reader tells it. None for any other field.
    pub chosen: Option<String>,
}

/// Why a committed value was not accepted.
#[derive(Debug, Clone, PartialEq)]
pub enum Rejection {
    /// Not a number, for a number or percentage field.
    Number,
    /// Not a date in the field's pattern.
    Date(String),
    /// Not a real Umm al-Qura date in the field's pattern.
    Hijri(String),
    /// Not the digits a ZIP code, phone or SSN field wants.
    Special,
    /// Outside the field's range.
    Range { min: Option<f64>, max: Option<f64> },
    /// Refused by the form's own validation script.
    Script,
}

/// What a run changed and how each formatted field is shown.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outcome {
    /// The committed value, rewritten by its keystroke check (Arabic-Indic
    /// digits typed into a number field become Western ones).
    pub normalized: Option<String>,
    /// The committed value was refused, and nothing was calculated.
    pub rejected: Option<Rejection>,
    /// Calculated fields whose value changed, with their new values.
    pub values: BTreeMap<String, String>,
    /// How every field with a format is shown now.
    pub shown: BTreeMap<String, Shown>,
}

/// A calculated number as JavaScript writes it; nothing for NaN or infinity.
pub fn number_text(n: f64) -> String {
    if !n.is_finite() {
        return String::new();
    }
    if n == n.trunc() && n.abs() < 1e21 {
        return format!("{}", n as i128);
    }
    format!("{n}")
}

/// Whether `name` is `wanted`, or a field below it (`wanted.1`, `wanted.x`):
/// `AFSimple_Calculate` takes a parent's name for all its kids.
fn under(name: &str, wanted: &str) -> bool {
    name == wanted || (name.starts_with(wanted) && name[wanted.len()..].starts_with('.'))
}

/// The value a field holds for a calculation: its number, or 0.
fn number_of(values: &BTreeMap<String, String>, wanted: &str) -> f64 {
    values
        .get(wanted)
        .and_then(|v| parse_number(v))
        .unwrap_or(0.0)
}

pub(super) fn simple(op: SimpleOp, names: &[String], values: &BTreeMap<String, String>) -> f64 {
    let mut numbers = Vec::new();
    for wanted in names {
        let mut found = false;
        for (name, value) in values.range(wanted.clone()..) {
            if !name.starts_with(wanted.as_str()) {
                break;
            }
            if under(name, wanted) {
                found = true;
                numbers.push(parse_number(value).unwrap_or(0.0));
            }
        }
        if !found {
            // A field the form does not have counts as empty, as in Acrobat.
            numbers.push(0.0);
        }
    }
    match op {
        SimpleOp::Sum => numbers.iter().sum(),
        SimpleOp::Product => numbers.iter().product(),
        SimpleOp::Average => numbers.iter().sum::<f64>() / numbers.len().max(1) as f64,
        SimpleOp::Min => numbers.iter().copied().fold(f64::INFINITY, f64::min),
        SimpleOp::Max => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    }
}

/// The keystroke check and validation of a committed value.
fn check(field: &FieldState, value: &str) -> (Option<String>, Option<Rejection>) {
    let mut normalized = None;
    let mut value = value.to_string();
    if let Some(Ok(script)) = field.keystroke.as_deref().map(parse) {
        for action in &script.actions {
            match action {
                Action::LatinDigits => {
                    let latin = latin_digits(&value);
                    if latin != value {
                        value = latin.clone();
                        normalized = Some(latin);
                    }
                }
                _ if value.trim().is_empty() => {}
                Action::Number(_, Stage::Keystroke) | Action::Percent(_, _, Stage::Keystroke)
                    if parse_number(&value).is_none() =>
                {
                    return (normalized, Some(Rejection::Number));
                }
                Action::Date(spec, Stage::Keystroke) if parse_date(&value, spec).is_none() => {
                    return (normalized, Some(Rejection::Date(spec.pattern.clone())));
                }
                Action::Hijri(spec, _, Stage::Keystroke) if parse_hijri(&value, spec).is_none() => {
                    return (normalized, Some(Rejection::Hijri(spec.pattern.clone())));
                }
                Action::Special(kind, Stage::Keystroke) if !special_accepts(&value, *kind) => {
                    return (normalized, Some(Rejection::Special));
                }
                _ => {}
            }
        }
    }
    if let Some(Ok(script)) = field.validate.as_deref().map(parse) {
        for action in &script.actions {
            if let Action::Range { min, max } = action {
                if value.trim().is_empty() {
                    continue;
                }
                let n = parse_number(&value);
                let out = match n {
                    None => true,
                    Some(n) => min.is_some_and(|m| n < m) || max.is_some_and(|m| n > m),
                };
                if out {
                    return (
                        normalized,
                        Some(Rejection::Range {
                            min: *min,
                            max: *max,
                        }),
                    );
                }
            }
        }
    }
    (normalized, None)
}

/// How a value is shown through its format script.
pub fn show(format: &str, value: &str) -> Option<Shown> {
    let script = parse(format).ok()?;
    let mut shown: Option<Shown> = None;
    for action in &script.actions {
        let current = shown
            .as_ref()
            .map(|s| s.text.clone())
            .unwrap_or_else(|| value.to_string());
        let next = match action {
            Action::Number(spec, Stage::Format) => format_number(value, spec),
            Action::Percent(decimals, separator, Stage::Format) => {
                format_percent(value, *decimals, *separator)
            }
            Action::Date(spec, Stage::Format) => format_date(value, spec),
            Action::Special(kind, Stage::Format) => format_special(value, *kind),
            Action::Hijri(spec, arabic, Stage::Format) => format_hijri(value, spec, *arabic),
            Action::ArabicDigits => Shown {
                text: arabic_digits(&current),
                red: shown.as_ref().is_some_and(|s| s.red),
            },
            _ => continue,
        };
        shown = Some(next);
    }
    shown
}

/// Commits `changed` (when given) and recalculates the form, running only
/// the built-in form functions.
pub fn recalculate(fields: &[FieldState], order: &[String], changed: Option<&str>) -> Outcome {
    recalculate_with(fields, order, changed, &[])
}

/// A script outside the built-in functions, read for the interpreter.
fn own(script: Option<&str>, library: &[Program]) -> Option<Program> {
    let script = script?;
    if parse(script).is_ok() {
        return None;
    }
    interp::compile(script)
        .ok()
        .filter(|program| program.knows_its_names(library))
}

/// The document's own scripts the interpreter reads: what field scripts call.
fn library_of(document: &[String]) -> Vec<Program> {
    document
        .iter()
        .take(64)
        .filter_map(|js| interp::compile(js).ok())
        .collect()
}

/// Whether the form runs `script`: as built-in functions, or as a script
/// of the form's own that the interpreter reads and that calls on nothing
/// but itself, the `document` scripts and what Warraq provides.
pub fn runs(script: &str, document: &[String]) -> bool {
    parse(script).is_ok() || own(Some(script), &library_of(document)).is_some()
}

/// `recalculate`, with the form's own scripts run too: `document` holds the
/// document-level scripts, which define what the fields' scripts call.
pub fn recalculate_with(
    fields: &[FieldState],
    order: &[String],
    changed: Option<&str>,
    document: &[String],
) -> Outcome {
    let mut outcome = Outcome::default();
    let mut values: BTreeMap<String, String> = fields
        .iter()
        .map(|f| (f.name.clone(), f.value.clone()))
        .collect();
    let initial = values.clone();
    let library = library_of(document);
    // Steps left for every script of the form's own, together.
    let mut steps = interp::MAX_STEPS;
    let mut written: Vec<String> = Vec::new();
    if let Some(name) = changed {
        if let Some(field) = fields.iter().find(|f| f.name == name) {
            let (normalized, mut rejected) = check(field, &field.value);
            // A list's own keystroke script hears of the option chosen, then
            // of its commit, as in a reader: forms use it to fill other
            // fields in from the choice (`event.changeEx`). A text field's
            // own keystroke script is not run: it wants every key.
            if let (None, Some(shown), Some(script)) = (
                &rejected,
                &field.chosen,
                own(field.keystroke.as_deref(), &library),
            ) {
                let choosing = interp::Choosing {
                    change: shown.clone(),
                    change_ex: field.value.clone(),
                };
                for choosing in [Some(choosing), None] {
                    let mut form = Form::new(&mut values);
                    form.steps = steps;
                    let ran = interp::run_choosing(
                        &library,
                        &script,
                        name,
                        &field.value,
                        choosing,
                        &mut form,
                    );
                    steps = form.steps;
                    written.append(&mut form.written);
                    if matches!(ran, Ok(ref ran) if !ran.rc) {
                        rejected = Some(Rejection::Script);
                        break;
                    }
                }
            }
            if rejected.is_none() {
                if let Some(script) = own(field.validate.as_deref(), &library) {
                    let value = normalized.as_deref().unwrap_or(&field.value);
                    let mut form = Form::new(&mut values);
                    form.steps = steps;
                    let ran = interp::run(&library, &script, name, value, &mut form);
                    steps = form.steps;
                    written.append(&mut form.written);
                    if matches!(ran, Ok(ref ran) if !ran.rc) {
                        rejected = Some(Rejection::Script);
                    }
                }
            }
            if let Some(value) = &normalized {
                values.insert(name.to_string(), value.clone());
            }
            outcome.normalized = normalized;
            if rejected.is_some() {
                outcome.rejected = rejected;
                return outcome;
            }
        }
    }
    // The calculation order, then any calculated field it leaves out.
    let mut sequence: Vec<&FieldState> = Vec::new();
    for name in order {
        if let Some(f) = fields
            .iter()
            .find(|f| &f.name == name && f.calculate.is_some())
        {
            if !sequence.iter().any(|s| s.name == f.name) {
                sequence.push(f);
            }
        }
    }
    for f in fields.iter().filter(|f| f.calculate.is_some()) {
        if !sequence.iter().any(|s| s.name == f.name) {
            sequence.push(f);
        }
    }
    for field in sequence {
        let text = match field.calculate.as_deref().map(parse) {
            Some(Ok(script)) => {
                let mut result = None;
                for action in &script.actions {
                    match action {
                        Action::Simple(op, names) => result = Some(simple(*op, names, &values)),
                        Action::Assign(expr) => {
                            result = Some(expr.eval(&|n| number_of(&values, n)))
                        }
                        _ => {}
                    }
                }
                let Some(result) = result else { continue };
                number_text(result)
            }
            _ => {
                // The form's own script: its result is what it leaves in
                // `event.value`. One that fails changes nothing.
                let Some(script) = own(field.calculate.as_deref(), &library) else {
                    continue;
                };
                let current = values.get(&field.name).cloned().unwrap_or_default();
                let mut form = Form::new(&mut values);
                form.steps = steps;
                let ran = interp::run(&library, &script, &field.name, &current, &mut form);
                steps = form.steps;
                written.append(&mut form.written);
                match ran {
                    Ok(ran) if ran.rc => ran.value,
                    _ => continue,
                }
            }
        };
        values.insert(field.name.clone(), text);
    }
    // What the scripts changed, bar the value just committed (its own
    // change is `normalized`).
    for (name, value) in &values {
        if Some(name.as_str()) != changed && initial.get(name) != Some(value) {
            outcome.values.insert(name.clone(), value.clone());
        }
    }
    for field in fields {
        let Some(format) = &field.format else {
            continue;
        };
        let value = values.get(&field.name).cloned().unwrap_or_default();
        if let Some(shown) = show(format, &value) {
            outcome.shown.insert(field.name.clone(), shown);
        } else if let Some(script) = own(Some(format), &library) {
            let mut form = Form::new(&mut values);
            form.steps = steps;
            let ran = interp::run(&library, &script, &field.name, &value, &mut form);
            steps = form.steps;
            // A format only says how a value is shown: what it wrote is dropped.
            if let Ok(ran) = ran {
                outcome.shown.insert(
                    field.name.clone(),
                    Shown {
                        text: ran.value,
                        red: false,
                    },
                );
            }
        }
    }
    let _ = written;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(name: &str, value: &str) -> FieldState {
        FieldState {
            name: name.into(),
            value: value.into(),
            ..Default::default()
        }
    }

    #[test]
    fn a_total_follows_its_rows_in_order() {
        let mut total = field("total", "");
        total.calculate = Some("AFSimple_Calculate(\"SUM\", new Array(\"row\"));".into());
        let mut tax = field("tax", "");
        tax.calculate = Some("event.value = AFMakeNumber(getField(\"total\").value) * 0.15".into());
        let fields = vec![
            field("row.1", "100"),
            field("row.2", "٢٠٠"),
            field("row.3", ""),
            total,
            tax,
        ];
        let out = recalculate(&fields, &["total".into(), "tax".into()], Some("row.2"));
        assert_eq!(out.values.get("total").map(String::as_str), Some("300"));
        assert_eq!(out.values.get("tax").map(String::as_str), Some("45"));
        // In the wrong order, the tax sees the old total — as in Acrobat.
        let out = recalculate(&fields, &["tax".into(), "total".into()], None);
        assert_eq!(out.values.get("tax").map(String::as_str), Some("0"));
    }

    #[test]
    fn every_simple_operation() {
        let values = [("a", "2"), ("b", "8"), ("c", "")];
        for (op, want) in [
            ("SUM", "10"),
            ("PRD", "0"),
            ("AVG", "3.3333333333333335"),
            ("MIN", "0"),
            ("MAX", "8"),
        ] {
            let mut t = field("t", "");
            t.calculate = Some(format!(
                "AFSimple_Calculate(\"{op}\", [\"a\", \"b\", \"c\"])"
            ));
            let mut fields: Vec<FieldState> = values.iter().map(|(n, v)| field(n, v)).collect();
            fields.push(t);
            let out = recalculate(&fields, &[], None);
            assert_eq!(out.values.get("t").map(String::as_str), Some(want), "{op}");
        }
    }

    #[test]
    fn a_rejected_value_stops_the_calculation() {
        let mut qty = field("qty", "abc");
        qty.keystroke = Some("AFNumber_Keystroke(0, 0, 0, 0, \"\", true)".into());
        let mut total = field("total", "5");
        total.calculate = Some("AFSimple_Calculate(\"SUM\", [\"qty\"])".into());
        let out = recalculate(&[qty.clone(), total.clone()], &[], Some("qty"));
        assert_eq!(out.rejected, Some(Rejection::Number));
        assert!(out.values.is_empty());

        qty.value = "150".into();
        qty.validate = Some("AFRange_Validate(true, 1, true, 100)".into());
        let out = recalculate(&[qty.clone(), total.clone()], &[], Some("qty"));
        assert_eq!(
            out.rejected,
            Some(Rejection::Range {
                min: Some(1.0),
                max: Some(100.0)
            })
        );

        qty.value = "100".into();
        let out = recalculate(&[qty, total], &[], Some("qty"));
        assert_eq!(out.rejected, None);
        assert_eq!(out.values.get("total").map(String::as_str), Some("100"));
    }

    #[test]
    fn arabic_digits_typed_are_kept_as_a_number() {
        let mut qty = field("qty", "١٢");
        qty.keystroke = Some(format!(
            "Warraq_LatinDigits();\nAFNumber_Keystroke(0, 0, 0, 0, \"\", true);\n{}",
            super::super::script::LATIN_DIGITS_JS
        ));
        qty.format = Some(format!(
            "AFNumber_Format(0, 0, 0, 0, \"\", true);\nWarraq_Digits();\n{}",
            super::super::script::DIGITS_JS
        ));
        let out = recalculate(&[qty], &[], Some("qty"));
        assert_eq!(out.normalized.as_deref(), Some("12"));
        assert_eq!(out.shown.get("qty").map(|s| s.text.as_str()), Some("١٢"));
    }

    #[test]
    fn formats_show_the_final_values() {
        let mut total = field("total", "");
        total.calculate = Some("AFSimple_Calculate(\"SUM\", [\"a\"])".into());
        total.format = Some("AFNumber_Format(2, 0, 0, 0, \" ر.س\", false);".into());
        let out = recalculate(&[field("a", "1234.5"), total], &[], None);
        assert_eq!(
            out.shown.get("total").map(|s| s.text.as_str()),
            Some("1,234.50 ر.س")
        );
    }

    #[test]
    fn a_script_warraq_does_not_run_is_skipped() {
        let mut t = field("t", "7");
        t.calculate = Some("event.value = app.doSomething()".into());
        let out = recalculate(&[t], &[], None);
        assert!(out.values.is_empty());
    }

    #[test]
    fn a_forms_own_scripts_fill_it_in() {
        let document = vec![
            "var LABEL = ['', 'low', 'mid', 'high']; function rate(d, i) { var f = d.getField('rate_' + i); return f ? String(f.value).replace(/\\s/g, '') : ''; }".to_string(),
        ];
        let mut label = field("label", "");
        label.calculate = Some(
            "var v = rate(this, 1); event.value = (v == '' || isNaN(v)) ? '' : LABEL[Number(v)];"
                .into(),
        );
        let mut score = field("score", "");
        score.calculate = Some("var v = rate(this, 1); event.value = v == '' ? '' : (Number(v) * 30 / 100).toFixed(2);".into());
        let mut total = field("total", "");
        total.calculate = Some("AFSimple_Calculate(\"SUM\", [\"score\"])".into());
        let mut checked = field("rate_1", "3");
        checked.validate = Some("if (Number(event.value) > 3) event.rc = false;".into());
        let fields = vec![checked.clone(), label.clone(), score.clone(), total.clone()];
        let order = vec!["label".to_string(), "score".into(), "total".into()];
        let out = recalculate_with(&fields, &order, Some("rate_1"), &document);
        assert_eq!(out.rejected, None);
        assert_eq!(out.values.get("label").map(String::as_str), Some("high"));
        assert_eq!(out.values.get("score").map(String::as_str), Some("0.90"));
        assert_eq!(out.values.get("total").map(String::as_str), Some("0.9"));
        // Without the document's scripts the fields' own cannot run: nothing changes.
        let out = recalculate(&fields, &order, Some("rate_1"));
        assert!(!out.values.contains_key("label"));
        // The form's own validation refuses a value.
        checked.value = "4".into();
        let out = recalculate_with(
            &[checked, label, score, total],
            &order,
            Some("rate_1"),
            &document,
        );
        assert_eq!(out.rejected, Some(Rejection::Script));
        assert!(out.values.is_empty());
    }

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        assert_eq!(number_text(3.0), "3");
        assert_eq!(number_text(-0.5), "-0.5");
        assert_eq!(number_text(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(number_text(f64::NAN), "");
        assert_eq!(number_text(1.0 / 0.0), "");
    }

    /// HR forms fill a field in from the option chosen, with the list's own
    /// keystroke script: it is told the option's stored value and its words.
    #[test]
    fn a_lists_own_keystroke_script_hears_of_the_option_chosen() {
        let mut branch = field("branch", "JED");
        branch.chosen = Some("Jeddah".into());
        branch.keystroke = Some(
            "if (!event.willCommit) { this.getField('code').value = event.changeEx; \
             this.getField('city').value = event.change; }"
                .into(),
        );
        let mut twice = field("twice", "");
        twice.calculate = Some(
            "event.value = this.getField('code').value + '-' + this.getField('code').value;".into(),
        );
        let fields = vec![branch.clone(), field("code", ""), field("city", ""), twice];
        let out = recalculate_with(&fields, &[], Some("branch"), &[]);
        assert_eq!(out.rejected, None);
        assert_eq!(out.values.get("code").map(String::as_str), Some("JED"));
        assert_eq!(out.values.get("city").map(String::as_str), Some("Jeddah"));
        // What it wrote is there for the calculations that follow.
        assert_eq!(out.values.get("twice").map(String::as_str), Some("JED-JED"));
        // It is not run for a change somewhere else,
        let out = recalculate_with(&fields, &[], Some("code"), &[]);
        assert!(!out.values.contains_key("city"));
        // nor for a text field, whose keystroke script wants every key.
        let mut typed = branch.clone();
        typed.chosen = None;
        let out = recalculate_with(
            &[typed, field("code", ""), field("city", "")],
            &[],
            Some("branch"),
            &[],
        );
        assert!(out.values.is_empty());
        // One that refuses the choice refuses it.
        let mut refusing = branch;
        refusing.keystroke =
            Some("if (event.willCommit && event.value == 'JED') event.rc = false;".into());
        let out = recalculate_with(&[refusing, field("code", "")], &[], Some("branch"), &[]);
        assert_eq!(out.rejected, Some(Rejection::Script));
    }
}
