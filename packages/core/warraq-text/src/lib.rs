//! Global text engine, Arabic-first: bidi, shaping, normalization, search and
//! logical-order reconstruction of positioned glyphs.
//!
//! Everything here is pure Rust and compiles to native and wasm32 identically.
pub mod bidi;
pub mod copies;
pub mod extract;
pub mod fontfile;
mod from_the_left;
pub mod glyphshape;
mod guests;
/// Installed fonts are a native host's to read; a browser has none.
#[cfg(not(target_arch = "wasm32"))]
pub mod installed;
pub mod normalize;
mod numbers;
pub mod paragraph;
pub mod search;
mod seen_again;
pub mod shape;
mod ways;

pub use bidi::{
    base_direction, is_rtl_char, visual_runs, visual_runs_in, Direction, Levels, Signs, VisualRun,
};
pub use copies::second_copies;
pub use extract::{
    clusters_to_logical, clusters_to_logical_mapped, is_rule, lines_and_glyphs, lines_beside,
    reconstruct_lines, with_actual_text, with_actual_text_and_homes, PositionedGlyph, TextLine,
    Told, Turned,
};
pub use from_the_left::numbers_from_the_left;
pub use glyphshape::{best_match, Descriptor, Form, MarkCluster, ShapeSampler, MAX_DISTANCE};
pub use guests::begins_on_the_left;
pub use normalize::{
    fold_presentation_forms, is_mark_or_control, mirror_bracket, normalize_for_search, strip_marks,
    SearchNormalization,
};
pub use numbers::tell_those_drawn_in_one_go;
pub use paragraph::{
    detect_paragraphs, edit_paragraphs, is_bullet, layout_paragraph, list_marker, marker_and_words,
    set_lines, single_spaced, typed_lines, whole_paragraph, Alignment, LaidOutLine, LayoutBox,
    LayoutStyle, Marker, Paragraph, Piece, Ruled, SetLine,
};
pub use search::{find_in_lines, Match};
pub use seen_again::{from_its_other_end, keep_as_seen, seen_numbers, AsRead, SeenNumber};
pub use shape::{clusters, ShapedGlyph, Shaper};
