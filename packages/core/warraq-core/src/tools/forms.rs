//! Form fields and comments (ADR-0007), and Prepare form.
//!
//! PDFium stores Arabic typed into a field or a text box but draws nothing
//! for it in the saved file; Warraq's shaping draws it before the file leaves
//! the app (`fix_appearances`). Prepare form reads a form (`inspect`), finds
//! where a flat one expects input (`detect`), makes real fields there
//! (`create`), gives fields formats, validations and calculations written as
//! Acrobat's own JavaScript (`set_actions`, `check_expression`), runs exactly
//! that subset while a form is filled (`recalculate`), and can take a static
//! XFA form's XFA away (`drop_xfa`). See `warraq_pdf::forms`.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};
use warraq_pdf::forms::{
    self, ActionsChange, ActionsError, CalcSpec, FieldState, FormReport, FormatSpec, NewField,
    NumberSpec, Place, Rejection, SimpleOp, Xfa,
};

use super::{args, Reply};
use crate::blanks::{Asked, ReadPage, WordsFrom};
use crate::{CoreError, Document};

#[derive(Deserialize, Default)]
struct Password {
    /// The file's open password, when it has one: changes are an
    /// incremental update, sealed with the same key.
    #[serde(default)]
    password: Option<String>,
}

/// What `forms.fix_appearances` is told.
#[derive(Deserialize, Default)]
struct Drawn {
    #[serde(default)]
    password: Option<String>,
    /// The bytes come from the page view, which marks what it did to a form.
    /// In any other file such a mark came with it and says nothing.
    #[serde(default)]
    view: bool,
}

/// Distinguishes a key set to `null` (`Some(None)`) from one left out (`None`).
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Detect {
    #[serde(default)]
    password: Option<String>,
    /// Pages to look at; every page when empty.
    #[serde(default)]
    pages: Vec<usize>,
    /// Look into the pictures of scanned pages too: unless `false`.
    #[serde(default)]
    pictures: Option<bool>,
    /// What the host has read off pages that have no text of their own.
    #[serde(default)]
    words: Vec<DetectWords>,
    /// Names not to give again: those of pages asked before.
    #[serde(default)]
    taken: Vec<String>,
}

#[derive(Deserialize)]
struct DetectWords {
    index: usize,
    #[serde(default)]
    angle: f32,
    words: Vec<DetectWord>,
}

#[derive(Deserialize)]
struct DetectWord {
    text: String,
    bbox: [f32; 4],
}

#[derive(Deserialize)]
struct Create {
    #[serde(default)]
    password: Option<String>,
    fields: Vec<CreateField>,
}

#[derive(Deserialize)]
struct CreateField {
    page: usize,
    kind: String,
    name: String,
    #[serde(default)]
    tooltip: String,
    rect: [f32; 4],
    #[serde(default)]
    rtl: bool,
    #[serde(default)]
    pattern: Option<String>,
    /// A list's options; a radio button's first entry is what it stands for.
    #[serde(default)]
    options: Vec<String>,
    /// A row of so many letter boxes.
    #[serde(default)]
    comb: Option<usize>,
}

#[derive(Deserialize)]
struct FillValue {
    name: String,
    value: String,
}

#[derive(Deserialize)]
struct Fill {
    #[serde(default)]
    password: Option<String>,
    values: Vec<FillValue>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum FormatArg {
    Number {
        #[serde(default)]
        decimals: u8,
        #[serde(default)]
        separator: u8,
        #[serde(default)]
        negative: u8,
        #[serde(default)]
        currency: String,
        #[serde(default)]
        prepend: bool,
        #[serde(default)]
        arabic: bool,
    },
    Percent {
        #[serde(default)]
        decimals: u8,
        #[serde(default)]
        separator: u8,
        #[serde(default)]
        arabic: bool,
    },
    Date {
        pattern: String,
    },
    Hijri {
        pattern: String,
        #[serde(default)]
        arabic: bool,
    },
}

#[derive(Deserialize)]
struct RangeArg {
    #[serde(default)]
    min: Option<f64>,
    #[serde(default)]
    max: Option<f64>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CalcArg {
    Simple { op: String, fields: Vec<String> },
    Expression { expression: String },
}

#[derive(Deserialize)]
struct FieldActions {
    name: String,
    #[serde(default, deserialize_with = "present")]
    format: Option<Option<FormatArg>>,
    #[serde(default, deserialize_with = "present")]
    range: Option<Option<RangeArg>>,
    #[serde(default, deserialize_with = "present")]
    calculate: Option<Option<CalcArg>>,
}

#[derive(Deserialize)]
struct SetActions {
    #[serde(default)]
    password: Option<String>,
    fields: Vec<FieldActions>,
}

#[derive(Deserialize)]
struct CheckExpression {
    expression: String,
    fields: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StateArg {
    name: String,
    #[serde(default)]
    value: String,
    #[serde(default)]
    keystroke: Option<String>,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    validate: Option<String>,
    #[serde(default)]
    calculate: Option<String>,
    /// For a list or drop-down: what the option it holds shows.
    #[serde(default)]
    chosen: Option<String>,
}

#[derive(Deserialize)]
struct Recalculate {
    fields: Vec<StateArg>,
    #[serde(default)]
    order: Vec<String>,
    #[serde(default)]
    changed: Option<String>,
    /// The form's document-level scripts (`forms.inspect`'s
    /// `documentScripts`), which its field scripts call.
    #[serde(default)]
    document: Vec<String>,
}

fn the_pdf(blobs: &mut std::vec::IntoIter<Vec<u8>>, op: &str) -> Result<Vec<u8>, CoreError> {
    blobs
        .next()
        .ok_or_else(|| CoreError::Args(format!("forms.{op} takes the PDF")))
}

/// The update, or the whole file when it cannot be one — but never a
/// protected file written without its protection.
fn saved(doc: &mut warraq_pdf::PdfDocument) -> Result<Vec<u8>, CoreError> {
    match doc.save_incremental() {
        Ok(bytes) => Ok(bytes),
        Err(e) if doc.was_encrypted() => Err(e.into()),
        Err(_) => Ok(doc.save_to_vec()?),
    }
}

/// What a format script does, for the interface to show and edit.
fn describe_format(js: &str) -> Value {
    let Ok(script) = forms::parse_script(js) else {
        return Value::Null;
    };
    let arabic = script
        .actions
        .iter()
        .any(|a| matches!(a, forms::script::Action::ArabicDigits));
    for action in &script.actions {
        use forms::script::{Action, Stage};
        match action {
            Action::Number(spec, Stage::Format) => {
                return json!({
                    "kind": "number",
                    "decimals": spec.decimals,
                    "separator": spec.separator,
                    "negative": spec.negative,
                    "currency": spec.currency,
                    "prepend": spec.prepend,
                    "arabic": arabic,
                })
            }
            Action::Percent(decimals, separator, Stage::Format) => {
                return json!({ "kind": "percent", "decimals": decimals, "separator": separator, "arabic": arabic })
            }
            Action::Date(spec, Stage::Format) => {
                return json!({ "kind": "date", "pattern": spec.pattern })
            }
            Action::Hijri(spec, arabic, Stage::Format) => {
                return json!({ "kind": "hijri", "pattern": spec.pattern, "arabic": arabic })
            }
            Action::Special(kind, Stage::Format) => {
                return json!({ "kind": "special", "mask": kind })
            }
            _ => {}
        }
    }
    Value::Null
}

fn describe_range(js: &str) -> Value {
    let Ok(script) = forms::parse_script(js) else {
        return Value::Null;
    };
    for action in script.actions {
        if let forms::script::Action::Range { min, max } = action {
            return json!({ "min": min, "max": max });
        }
    }
    Value::Null
}

fn describe_calculation(js: &str) -> Value {
    let Ok(script) = forms::parse_script(js) else {
        return Value::Null;
    };
    for action in script.actions {
        match action {
            forms::script::Action::Simple(op, fields) => {
                return json!({ "kind": "simple", "op": op.code(), "fields": fields })
            }
            forms::script::Action::Assign(expr) => {
                return json!({ "kind": "expression", "expression": forms::expr::to_typed(&expr) })
            }
            _ => {}
        }
    }
    Value::Null
}

fn report_json(report: &FormReport) -> Value {
    let fields: Vec<Value> = report
        .fields
        .iter()
        .map(|f| {
            let scripts: Vec<&Option<String>> = vec![&f.keystroke, &f.format, &f.validate, &f.calculate];
            let supported = scripts
                .iter()
                .enumerate()
                .all(|(i, s)| {
                    s.as_deref().is_none_or(|js| {
                        // A keystroke script must be a built-in one, but a
                        // list's: that runs as an option is chosen.
                        if i == 0 && f.kind != forms::FieldKind::Choice {
                            forms::parse_script(js).is_ok()
                        } else {
                            forms::runs(js, &report.document_scripts)
                        }
                    })
                });
            json!({
                "name": f.name,
                "type": f.kind.code(),
                "value": f.value,
                "tooltip": f.tooltip,
                "readOnly": f.read_only,
                "maxLength": f.max_length,
                "widgets": f.widgets.iter().map(|w| json!({ "page": w.page, "rect": w.rect })).collect::<Vec<_>>(),
                "scripts": {
                    "keystroke": f.keystroke,
                    "format": f.format,
                    "validate": f.validate,
                    "calculate": f.calculate,
                },
                "supported": supported,
                "format": f.format.as_deref().map(describe_format).unwrap_or(Value::Null),
                "range": f.validate.as_deref().map(describe_range).unwrap_or(Value::Null),
                "options": f.options,
                "optionLabels": f.labels,
                "states": f.states,
                "editable": f.editable,
                "calculate": f.calculate.as_deref().map(describe_calculation).unwrap_or(Value::Null),
            })
        })
        .collect();
    let not_run: Vec<Value> = report
        .not_run
        .iter()
        .map(|n| {
            let (place, page, field) = match &n.place {
                Place::Document => ("document", None, None),
                Place::Open => ("open", None, None),
                Place::Page(p) => ("page", Some(*p), None),
                Place::Field(name) => ("field", None, Some(name.clone())),
            };
            json!({ "place": place, "page": page, "field": field, "event": n.event, "text": n.text })
        })
        .collect();
    json!({
        "xfa": match report.xfa {
            Xfa::None => "none",
            Xfa::Static => "static",
            Xfa::Dynamic => "dynamic",
        },
        "order": report.order,
        "documentScripts": report.document_scripts,
        "fields": fields,
        "notRun": not_run,
    })
}

fn format_spec(arg: FormatArg) -> FormatSpec {
    match arg {
        FormatArg::Number {
            decimals,
            separator,
            negative,
            currency,
            prepend,
            arabic,
        } => FormatSpec::Number {
            spec: NumberSpec {
                decimals: decimals.min(10),
                // Arabic-Indic digits have their own separators: `٬` and `٫`.
                separator: if arabic {
                    separator.min(1)
                } else {
                    separator.min(4)
                },
                negative: negative.min(3),
                currency: currency.chars().take(16).collect(),
                prepend,
            },
            arabic,
        },
        FormatArg::Percent {
            decimals,
            separator,
            arabic,
        } => FormatSpec::Percent {
            decimals: decimals.min(10),
            separator: if arabic {
                separator.min(1)
            } else {
                separator.min(3)
            },
            arabic,
        },
        FormatArg::Date { pattern } => FormatSpec::Date {
            pattern: pattern.chars().take(40).collect(),
        },
        FormatArg::Hijri { pattern, arabic } => FormatSpec::Hijri {
            pattern: pattern.chars().take(40).collect(),
            arabic,
        },
    }
}

fn expression_error(e: &forms::ExprError) -> Value {
    json!({ "kind": e.kind, "start": e.start, "end": e.end, "name": e.name })
}

/// The names an unnamed proposal is numbered under, in both languages.
const NUMBERED: [&str; 4] = ["حقل", "خيار", "Field", "Option"];

/// `forms.detect`'s answer: each page's proposals, named once in the file.
fn detected(doc: &Document, a: Detect) -> Result<Value, CoreError> {
    let read: BTreeMap<usize, ReadPage> = a
        .words
        .into_iter()
        .map(|p| {
            let words = p.words.into_iter().map(|w| warraq_pdf::OcrWord {
                text: w.text,
                bbox: w.bbox,
            });
            let page = ReadPage {
                angle: p.angle,
                words: words.collect(),
            };
            (p.index, page)
        })
        .collect();
    // Numbers go on from the pages asked before.
    let mut number = a
        .taken
        .iter()
        .filter_map(|name| name.rsplit_once(' '))
        .filter(|(word, _)| NUMBERED.contains(word))
        .filter_map(|(_, n)| n.parse::<usize>().ok())
        .filter(|n| *n < 1_000_000)
        .max()
        .unwrap_or(0);
    let mut taken: BTreeSet<String> = doc.form().fields.into_iter().map(|f| f.name).collect();
    taken.extend(a.taken);
    let all: Vec<usize> = (0..doc.page_count()).collect();
    let places = doc.field_places();
    let mut pages = Vec::new();
    for index in if a.pages.is_empty() { all } else { a.pages } {
        let asked = Asked {
            pictures: a.pictures.unwrap_or(true),
            read: read.get(&index),
            existing: places.get(&index).map_or(&[], Vec::as_slice),
        };
        let page = doc.detect_page(index, &asked)?;
        let fields: Vec<Value> = page
            .fields
            .into_iter()
            .map(|p| {
                // Proposed names are unique across the file, as fields' must be.
                let mut name = p.name.clone();
                if p.named {
                    let mut n = 2;
                    while taken.contains(&name) {
                        name = format!("{} {n}", p.name);
                        n += 1;
                    }
                } else {
                    let word = p.name.rsplit_once(' ').map_or(NUMBERED[0], |(w, _)| w);
                    loop {
                        number += 1;
                        name = format!("{word} {number}");
                        if !taken.contains(&name) {
                            break;
                        }
                    }
                }
                taken.insert(name.clone());
                json!({
                    "kind": p.kind,
                    "name": name,
                    "named": p.named,
                    "tooltip": p.tooltip,
                    "rect": p.rect,
                    "rtl": p.rtl,
                    "source": p.source,
                    "pattern": p.pattern,
                    "from": if p.in_picture { "picture" } else { "page" },
                    "comb": p.comb,
                })
            })
            .collect();
        pages.push(json!({
            "index": index,
            "width": page.width,
            "height": page.height,
            "picture": page.picture.map(|l| json!({
                "angle": l.angle,
                "words": match l.words {
                    WordsFrom::Page => "page",
                    WordsFrom::Given => "given",
                    WordsFrom::None => "none",
                },
            })),
            "fields": fields,
        }));
    }
    Ok(json!({ "pages": pages }))
}

/// What needs the open document: `forms.detect`, asked page by page without
/// opening the file each time.
pub fn call(
    doc: &mut Document,
    name: &str,
    json: &str,
    _blobs: Vec<Vec<u8>>,
) -> Result<Reply, CoreError> {
    match name {
        "detect" => Reply::of(&detected(doc, args(json)?)?),
        _ => Err(CoreError::UnknownOp(format!("forms.{name}"))),
    }
}

pub fn call_static(name: &str, json: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
    let mut blobs = blobs.into_iter();
    match name {
        // blobs: the PDF, then the face to draw with (a bundled one), then —
        // optionally — the file as it was opened: when that is signed, only
        // what changed since is redrawn. Any after that (the third may be
        // empty) are faces for letters and signs the first one lacks.
        "fix_appearances" => {
            let a: Drawn = args(json)?;
            let (Some(pdf), Some(font)) = (blobs.next(), blobs.next()) else {
                return Err(CoreError::Args(
                    "forms.fix_appearances takes the PDF and a font".into(),
                ));
            };
            let opened = blobs
                .next()
                .filter(|b| !b.is_empty())
                .and_then(|b| warraq_pdf::PdfDocument::open(b, a.password.as_deref()).ok());
            // Shared, not copied: most files need nothing redrawn and go back as they came.
            let pdf = std::sync::Arc::new(pdf);
            let mut doc = warraq_pdf::PdfDocument::open(pdf.clone(), a.password.as_deref())?;
            let more: Vec<Vec<u8>> = blobs.filter(|b| !b.is_empty()).collect();
            let faces: Vec<&[u8]> = std::iter::once(font.as_slice())
                .chain(more.iter().map(Vec::as_slice))
                .collect();
            // Fields the view set aside or linked: carried out before anything
            // reads the form (`warraq_pdf::forms`, `settle.rs`).
            let settled = if a.view {
                doc.settle_fields(opened.as_ref())
            } else {
                0
            };
            let report = doc.fix_appearances_with(&faces, opened.as_ref())?;
            let answer = |fixed: bool| {
                serde_json::json!({
                    "fields": if fixed { report.fields } else { 0 },
                    "comments": if fixed { report.comments } else { 0 },
                    "settled": if fixed { settled } else { 0 },
                })
            };
            if report.fields + report.comments + settled == 0 {
                drop(doc);
                let pdf = std::sync::Arc::try_unwrap(pdf).unwrap_or_else(|pdf| pdf.to_vec());
                return Ok(Reply::of(&answer(false))?.with_blob(pdf));
            }
            // A field that was deleted is not to be found in an earlier part of
            // the file either: this is the view's own whole rewrite, so it is
            // written whole again. (Protected, it can only be added to.)
            let written = if settled > 0 && !doc.was_encrypted() {
                doc.save_to_vec()
            } else {
                doc.save_incremental()
            };
            let bytes = match written {
                Ok(bytes) => bytes,
                // Never trade a file's protection for its appearances.
                Err(_) if doc.was_encrypted() => {
                    return Ok(Reply::of(&answer(false))?.with_blob(pdf.to_vec()));
                }
                Err(_) => doc.save_to_vec()?,
            };
            Ok(Reply::of(&answer(true))?.with_blob(bytes))
        }
        // blobs: the PDF, then the face Arabic values are drawn in. The
        // form becomes part of the pages: a whole new file.
        "flatten" => {
            let a: Password = args(json)?;
            let (Some(pdf), Some(font)) = (blobs.next(), blobs.next()) else {
                return Err(CoreError::Args(
                    "forms.flatten takes the PDF and a font".into(),
                ));
            };
            let doc = warraq_pdf::PdfDocument::open(pdf, a.password.as_deref())?;
            let fields = doc.form().fields.len();
            let bytes = doc.with_form_flattened(&font)?;
            Ok(Reply::of(&json!({ "fields": fields }))?.with_blob(bytes))
        }
        "inspect" => {
            let a: Password = args(json)?;
            let pdf = the_pdf(&mut blobs, name)?;
            let doc = warraq_pdf::PdfDocument::open(pdf, a.password.as_deref())?;
            Reply::of(&report_json(&doc.form()))
        }
        "detect" => {
            let a: Detect = args(json)?;
            let pdf = the_pdf(&mut blobs, name)?;
            let doc = Document::open(pdf, a.password.as_deref())?;
            Reply::of(&detected(&doc, a)?)
        }
        "create" => {
            let a: Create = args(json)?;
            let pdf = the_pdf(&mut blobs, name)?;
            let mut doc = warraq_pdf::PdfDocument::open(pdf, a.password.as_deref())?;
            let fields: Vec<NewField> = a
                .fields
                .into_iter()
                .map(|f| NewField {
                    page: f.page,
                    kind: f.kind,
                    name: f.name,
                    tooltip: f.tooltip,
                    rect: f.rect,
                    rtl: f.rtl,
                    pattern: f.pattern,
                    options: f.options,
                    comb: f.comb,
                })
                .collect();
            let created = doc.create_fields(&fields)?;
            let bytes = saved(&mut doc)?;
            Ok(Reply::of(&json!({ "created": created }))?.with_blob(bytes))
        }
        // blobs: the PDF, then the face the values are drawn in.
        "fill" => {
            let a: Fill = args(json)?;
            let (Some(pdf), Some(font)) = (blobs.next(), blobs.next()) else {
                return Err(CoreError::Args(
                    "forms.fill takes the PDF and a font".into(),
                ));
            };
            let mut doc = warraq_pdf::PdfDocument::open(pdf, a.password.as_deref())?;
            let values: Vec<(String, String)> =
                a.values.into_iter().map(|v| (v.name, v.value)).collect();
            let redraw = doc.fill_fields(&values)?;
            // Any after the font are faces for signs and letters it lacks.
            let more: Vec<Vec<u8>> = blobs.filter(|b| !b.is_empty()).collect();
            let faces: Vec<&[u8]> = std::iter::once(font.as_slice())
                .chain(more.iter().map(Vec::as_slice))
                .collect();
            let drawn = doc.redraw_appearances_with(&faces, &redraw)?;
            let bytes = saved(&mut doc)?;
            Ok(
                Reply::of(&json!({ "filled": values.len(), "drawn": drawn.fields }))?
                    .with_blob(bytes),
            )
        }
        // blobs: the PDF, then the face to draw calculated values with.
        "set_actions" => {
            let a: SetActions = args(json)?;
            let (Some(pdf), Some(font)) = (blobs.next(), blobs.next()) else {
                return Err(CoreError::Args(
                    "forms.set_actions takes the PDF and a font".into(),
                ));
            };
            let mut doc = warraq_pdf::PdfDocument::open(pdf, a.password.as_deref())?;
            let mut changes = Vec::new();
            for f in a.fields {
                let calculate = match f.calculate {
                    None => None,
                    Some(None) => Some(None),
                    Some(Some(CalcArg::Simple { op, fields })) => {
                        let Some(op) = SimpleOp::from_code(&op) else {
                            return Err(CoreError::Args(format!("no calculation called {op}")));
                        };
                        Some(Some(CalcSpec::Simple { op, fields }))
                    }
                    Some(Some(CalcArg::Expression { expression })) => {
                        Some(Some(CalcSpec::Expression(expression)))
                    }
                };
                changes.push(ActionsChange {
                    name: f.name,
                    format: f.format.map(|o| o.map(format_spec)),
                    range: f.range.map(|o| o.map(|r| (r.min, r.max))),
                    calculate,
                });
            }
            let changed = match doc.set_actions(&changes) {
                Ok(changed) => changed,
                Err(ActionsError::Pdf(e)) => {
                    return Err(CoreError::Pdf(warraq_pdf::Error::Edit(e)))
                }
                Err(e) => {
                    let error = match e {
                        ActionsError::NoField(name) => json!({ "kind": "noField", "name": name }),
                        ActionsError::Expression(e) => {
                            json!({ "kind": "expression", "expression": expression_error(&e) })
                        }
                        ActionsError::Cycle(fields) => json!({ "kind": "cycle", "fields": fields }),
                        ActionsError::Pdf(_) => unreachable!("handled above"),
                    };
                    return Reply::of(&json!({ "ok": false, "error": error }));
                }
            };
            // Calculated values, and every formatted one, drawn in the file.
            doc.redraw_named(&font, &changed)?;
            let bytes = saved(&mut doc)?;
            Ok(Reply::of(&json!({ "ok": true, "changed": changed }))?.with_blob(bytes))
        }
        "check_expression" => {
            let a: CheckExpression = args(json)?;
            match forms::parse_expression(&a.expression, &a.fields) {
                Ok(expr) => Reply::of(&json!({
                    "ok": true,
                    "uses": expr.fields(),
                    "typed": forms::expr::to_typed(&expr),
                })),
                Err(e) => Reply::of(&json!({ "ok": false, "error": expression_error(&e) })),
            }
        }
        "recalculate" => {
            let a: Recalculate = args(json)?;
            let states: Vec<FieldState> = a
                .fields
                .into_iter()
                .take(5000)
                .map(|f| FieldState {
                    name: f.name,
                    value: f.value,
                    keystroke: f.keystroke,
                    format: f.format,
                    validate: f.validate,
                    calculate: f.calculate,
                    chosen: f.chosen,
                })
                .collect();
            let out = forms::recalculate_with(&states, &a.order, a.changed.as_deref(), &a.document);
            let rejected = out.rejected.map(|r| match r {
                Rejection::Number => json!({ "kind": "number" }),
                Rejection::Date(pattern) => json!({ "kind": "date", "pattern": pattern }),
                Rejection::Hijri(pattern) => json!({ "kind": "hijri", "pattern": pattern }),
                Rejection::Special => json!({ "kind": "special" }),
                Rejection::Range { min, max } => json!({ "kind": "range", "min": min, "max": max }),
                Rejection::Script => json!({ "kind": "script" }),
            });
            let shown: BTreeMap<String, Value> = out
                .shown
                .into_iter()
                .map(|(k, s)| (k, json!({ "text": s.text, "red": s.red })))
                .collect();
            Reply::of(&json!({
                "normalized": out.normalized,
                "rejected": rejected,
                "values": out.values,
                "shown": shown,
            }))
        }
        "drop_xfa" => {
            let a: Password = args(json)?;
            let pdf = the_pdf(&mut blobs, name)?;
            let mut doc = warraq_pdf::PdfDocument::open(pdf.clone(), a.password.as_deref())?;
            if !doc.drop_xfa()? {
                return Ok(Reply::of(&json!({ "dropped": false }))?.with_blob(pdf));
            }
            let bytes = saved(&mut doc)?;
            Ok(Reply::of(&json!({ "dropped": true }))?.with_blob(bytes))
        }
        _ => Err(CoreError::UnknownOp(format!("forms.{name}"))),
    }
}

#[cfg(test)]
#[path = "forms_fill_tests.rs"]
mod fill_tests;
