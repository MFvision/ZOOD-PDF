//! Prepare form: finding where a flat form expects input (`detect`), making
//! real fields there (`fields`), and giving them formats, validations and
//! calculations that every reader runs — as Acrobat's own JavaScript — and
//! that Warraq runs without a JavaScript engine (`script`, `run`); and
//! filling a form in by field name, for a host with no form engine (`fill`).
pub mod blanks;
pub mod detect;
pub mod expr;
pub mod fields;
mod fill;
pub mod format;
pub mod hijri;
pub mod interp;
pub mod run;
pub mod scan;
pub mod script;
mod settle;

pub use blanks::{detect_in_picture, PicturePage};
pub use detect::{detect, PageInput, Proposal, Rule};
pub use expr::{parse_expression, ExprError};
pub use fields::{
    format_scripts, ActionsChange, ActionsError, CalcSpec, FieldKind, FormField, FormReport,
    FormatSpec, NewField, Place, ScriptNote, Widget, Xfa,
};
pub use format::{NumberSpec, Shown};
pub use run::{recalculate, recalculate_with, runs, FieldState, Outcome, Rejection};
pub use script::{parse as parse_script, SimpleOp, Unsupported};
