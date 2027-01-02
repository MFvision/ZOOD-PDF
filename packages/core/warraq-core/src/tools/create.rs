//! Create: a new PDF from other content (`warraq_pdf::create`). Static —
//! there is no document yet — and answering the new file as a blob.
//!
//! - `create.document`: blocks the interface read out of a Word file, a
//!   spreadsheet, a presentation, a web page, Markdown or text, typeset on
//!   pages in the faces it passes.
//! - `create.images`: pictures, one to a page (each page of a TIFF).
use serde::Deserialize;
use warraq_pdf::create::{
    create_document, create_from_pictures, Block, BlockAlign, BlockDir, BorderedPages, CellBorders,
    Column, ColumnsBlock, DocumentSource, Edge, FileInfo, FrameAnchor, FrameBlock, Furniture,
    ImageBlock, PageBlock, PageBorder, PageNumbers, PageSetup, PaperTurn, ParagraphBorder,
    PicturePaper, PictureSetup, Script, TabAlign, TabStop, TableBlock, TableCell, TextBlock,
    TextRun, Typed,
};
use warraq_pdf::drawing::{DrawingBlock, Shape, Stroke};

use super::{args, Reply};
use crate::CoreError;

fn half_inch() -> f32 {
    36.0
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    width: f32,
    height: f32,
    /// Top, right, bottom, left.
    #[serde(default)]
    margins: [f32; 4],
    /// From the top edge to the header, and from the bottom edge to the footer.
    #[serde(default = "half_inch")]
    header: f32,
    #[serde(default = "half_inch")]
    footer: f32,
    /// A frame round it, each side so far inside the page's edge.
    #[serde(default)]
    border: Option<PageBorderArgs>,
}

#[derive(Deserialize)]
struct PageBorderArgs {
    #[serde(default)]
    top: Option<EdgeArgs>,
    #[serde(default)]
    right: Option<EdgeArgs>,
    #[serde(default)]
    bottom: Option<EdgeArgs>,
    #[serde(default)]
    left: Option<EdgeArgs>,
    #[serde(default)]
    on: PagesArgs,
}

/// The pages of a section that have its frame.
#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum PagesArgs {
    #[default]
    All,
    First,
    NotFirst,
}

/// A line beside something, `space` from it.
#[derive(Deserialize)]
struct EdgeArgs {
    color: String,
    #[serde(default = "one")]
    width: f32,
    #[serde(default)]
    space: f32,
}

fn edge(e: &Option<EdgeArgs>) -> Option<Edge> {
    let e = e.as_ref()?;
    Some(Edge {
        rule: (colour(&e.color)?, e.width),
        space: e.space,
    })
}

/// The lines round a paragraph.
#[derive(Deserialize)]
struct ParagraphBorderArgs {
    #[serde(default)]
    top: Option<EdgeArgs>,
    #[serde(default)]
    bottom: Option<EdgeArgs>,
    #[serde(default)]
    start: Option<EdgeArgs>,
    #[serde(default)]
    end: Option<EdgeArgs>,
    /// One frame with the paragraph before it.
    #[serde(default)]
    joined: bool,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum TabAlignArgs {
    #[default]
    Start,
    Center,
    End,
    Decimal,
}

#[derive(Deserialize)]
struct TabArgs {
    at: f32,
    /// `at` is a share of the line, 0 to 1.
    #[serde(default)]
    part: bool,
    #[serde(default)]
    align: TabAlignArgs,
    /// The sign that fills the way to it.
    #[serde(default)]
    leader: Option<char>,
}

impl TabArgs {
    fn stop(&self) -> Option<TabStop> {
        (self.at.is_finite() && self.at >= 0.0).then(|| TabStop {
            at: self.at,
            part: self.part,
            align: match self.align {
                TabAlignArgs::Start => TabAlign::Start,
                TabAlignArgs::Center => TabAlign::Center,
                TabAlignArgs::End => TabAlign::End,
                TabAlignArgs::Decimal => TabAlign::Decimal,
            },
            leader: self.leader.filter(|c| ".-_·".contains(*c)),
        })
    }
}

/// The most tab stops a paragraph has: Word's own limit is 64.
const MAX_TABS: usize = 64;

#[derive(Deserialize)]
struct ColumnArgs {
    width: f32,
    #[serde(default)]
    gap: f32,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum ScriptArgs {
    #[default]
    Level,
    Super,
    Sub,
}

impl Page {
    fn setup(&self) -> PageSetup {
        PageSetup {
            width: self.width,
            height: self.height,
            margins: self.margins,
            header: self.header,
            footer: self.footer,
            border: self.border.as_ref().map(|b| PageBorder {
                sides: [&b.top, &b.right, &b.bottom, &b.left].map(edge),
                on: match b.on {
                    PagesArgs::All => BorderedPages::All,
                    PagesArgs::First => BorderedPages::First,
                    PagesArgs::NotFirst => BorderedPages::NotFirst,
                },
            }),
        }
    }
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Align {
    #[default]
    Start,
    Center,
    End,
    Justify,
}

impl From<Align> for BlockAlign {
    fn from(a: Align) -> Self {
        match a {
            Align::Start => BlockAlign::Start,
            Align::Center => BlockAlign::Center,
            Align::End => BlockAlign::End,
            Align::Justify => BlockAlign::Justify,
        }
    }
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Dir {
    #[default]
    Auto,
    Rtl,
    Ltr,
}

impl From<Dir> for BlockDir {
    fn from(d: Dir) -> Self {
        match d {
            Dir::Auto => BlockDir::Auto,
            Dir::Rtl => BlockDir::Rtl,
            Dir::Ltr => BlockDir::Ltr,
        }
    }
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Anchor {
    #[default]
    Top,
    Middle,
    Bottom,
}

impl From<Anchor> for FrameAnchor {
    fn from(anchor: Anchor) -> Self {
        match anchor {
            Anchor::Top => FrameAnchor::Top,
            Anchor::Middle => FrameAnchor::Middle,
            Anchor::Bottom => FrameAnchor::Bottom,
        }
    }
}

fn eleven() -> f32 {
    11.0
}
fn ten() -> f32 {
    10.0
}
fn one() -> f32 {
    1.0
}
fn one_span() -> usize {
    1
}
fn six() -> f32 {
    6.0
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    #[serde(default)]
    text: String,
    #[serde(default)]
    bold: bool,
    #[serde(default)]
    italic: bool,
    #[serde(default)]
    underline: bool,
    #[serde(default)]
    strike: bool,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    link: Option<String>,
    /// Smaller, and above or below the line.
    #[serde(default)]
    script: ScriptArgs,
    /// A text marker's colour.
    #[serde(default)]
    highlight: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cell {
    #[serde(default)]
    text: String,
    #[serde(default)]
    bold: bool,
    #[serde(default)]
    align: Align,
    #[serde(default)]
    dir: Dir,
    #[serde(default = "one_span")]
    span: usize,
    #[serde(default)]
    fill: Option<String>,
    #[serde(default)]
    color: Option<String>,
    /// Into the document's faces.
    #[serde(default)]
    face: Option<usize>,
    /// One cell with the cell above it.
    #[serde(default)]
    merge_up: bool,
    /// What it holds, in place of `text`.
    #[serde(default)]
    blocks: Vec<BlockArgs>,
    /// Room in the row, with no box.
    #[serde(default)]
    bare: bool,
    /// Its rules, in a table with `ownBorders`.
    #[serde(default)]
    borders: Borders,
    /// Where its words stand in a row taller than they are.
    #[serde(default)]
    anchor: Anchor,
}

#[derive(Deserialize, Default)]
struct Borders {
    #[serde(default)]
    top: Option<Outline>,
    #[serde(default)]
    bottom: Option<Outline>,
    #[serde(default)]
    start: Option<Outline>,
    #[serde(default)]
    end: Option<Outline>,
}

impl From<Borders> for CellBorders {
    fn from(b: Borders) -> Self {
        let rule = |o: Option<Outline>| o.and_then(|o| Some((colour(&o.color)?, o.width)));
        CellBorders {
            top: rule(b.top),
            bottom: rule(b.bottom),
            start: rule(b.start),
            end: rule(b.end),
        }
    }
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Numbers {
    #[default]
    Decimal,
    LowerRoman,
    UpperRoman,
    LowerLetter,
    UpperLetter,
    ArabicIndic,
}

impl From<Numbers> for PageNumbers {
    fn from(n: Numbers) -> Self {
        match n {
            Numbers::Decimal => PageNumbers::Decimal,
            Numbers::LowerRoman => PageNumbers::LowerRoman,
            Numbers::UpperRoman => PageNumbers::UpperRoman,
            Numbers::LowerLetter => PageNumbers::LowerLetter,
            Numbers::UpperLetter => PageNumbers::UpperLetter,
            Numbers::ArabicIndic => PageNumbers::ArabicIndic,
        }
    }
}

/// A header and a footer.
#[derive(Deserialize)]
struct Pair {
    #[serde(default)]
    header: Vec<BlockArgs>,
    #[serde(default)]
    footer: Vec<BlockArgs>,
}

impl Pair {
    fn blocks(self) -> (Vec<Block>, Vec<Block>) {
        (furniture(self.header), furniture(self.footer))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outline {
    color: String,
    #[serde(default = "one")]
    width: f32,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum BlockArgs {
    Text {
        #[serde(default)]
        text: String,
        #[serde(default)]
        runs: Vec<Run>,
        #[serde(default = "eleven")]
        size: f32,
        #[serde(default)]
        bold: bool,
        #[serde(default)]
        italic: bool,
        #[serde(default)]
        color: Option<String>,
        #[serde(default)]
        align: Align,
        #[serde(default)]
        dir: Dir,
        #[serde(default)]
        space_before: f32,
        #[serde(default = "six")]
        space_after: f32,
        #[serde(default)]
        indent: f32,
        #[serde(default)]
        marker: Option<String>,
        #[serde(default)]
        keep_with_next: bool,
        #[serde(default = "one")]
        spacing: f32,
        #[serde(default)]
        shade: Option<String>,
        #[serde(default)]
        preserve: bool,
        /// Into the document's faces.
        #[serde(default)]
        face: Option<usize>,
        /// A word processor's paragraph: its spaces kept, its tabs at their
        /// stops. The three after it are for such a one only.
        #[serde(default)]
        typed: bool,
        #[serde(default)]
        tabs: Vec<TabArgs>,
        #[serde(default = "half_inch")]
        tab_every: f32,
        #[serde(default)]
        first_indent: f32,
        #[serde(default)]
        border: Option<ParagraphBorderArgs>,
    },
    Table {
        #[serde(default)]
        widths: Vec<f32>,
        #[serde(default)]
        rows: Vec<Vec<Cell>>,
        #[serde(default)]
        header_rows: usize,
        #[serde(default)]
        dir: Dir,
        #[serde(default = "ten")]
        size: f32,
        #[serde(default = "six")]
        space_before: f32,
        #[serde(default = "six")]
        space_after: f32,
        #[serde(default)]
        face: Option<usize>,
        /// Only the rules its cells list, and no shade behind its header.
        #[serde(default)]
        own_borders: bool,
        /// Points each row is at least tall.
        #[serde(default)]
        heights: Vec<f32>,
    },
    Image {
        /// Into the pictures listed in `pictures`.
        index: usize,
        #[serde(default)]
        width: Option<f32>,
        #[serde(default)]
        height: Option<f32>,
        #[serde(default)]
        align: Align,
        #[serde(default)]
        dir: Dir,
        #[serde(default = "six")]
        space_before: f32,
        #[serde(default = "six")]
        space_after: f32,
    },
    Frame {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        #[serde(default)]
        fill: Option<String>,
        #[serde(default)]
        line: Option<Outline>,
        /// Left, top, right, bottom.
        #[serde(default)]
        inset: [f32; 4],
        #[serde(default)]
        anchor: Anchor,
        /// Degrees, clockwise about its middle.
        #[serde(default)]
        turn: f32,
        #[serde(default)]
        blocks: Vec<BlockArgs>,
    },
    /// Shapes, in a frame.
    Drawing {
        shapes: Vec<ShapeArgs>,
        #[serde(default)]
        clip: Option<[f32; 4]>,
    },
    Page {
        #[serde(flatten)]
        page: Page,
        #[serde(default)]
        background: Option<String>,
    },
    /// Other headers and footers from here on.
    Section {
        #[serde(default)]
        header: Vec<BlockArgs>,
        #[serde(default)]
        footer: Vec<BlockArgs>,
        /// In place of the others on its first page.
        #[serde(default)]
        first: Option<Pair>,
        /// In place of the others on pages of an even number.
        #[serde(default)]
        even: Option<Pair>,
        /// Its first page's number.
        #[serde(default)]
        start: Option<u32>,
        #[serde(default)]
        numbers: Numbers,
    },
    PageBreak,
    ColumnBreak,
    /// Text in columns.
    Columns {
        columns: Vec<ColumnArgs>,
        /// The first is on the right.
        #[serde(default)]
        rtl: bool,
        /// A line between them.
        #[serde(default)]
        line: bool,
        /// Equally long where they end.
        #[serde(default)]
        balance: bool,
        #[serde(default)]
        blocks: Vec<BlockArgs>,
    },
    Rule,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentArgs {
    page: Page,
    blocks: Vec<BlockArgs>,
    #[serde(default)]
    header: Vec<BlockArgs>,
    #[serde(default)]
    footer: Vec<BlockArgs>,
    /// Blob indices of the faces, the main one first.
    fonts: Vec<usize>,
    #[serde(default)]
    font_names: Vec<String>,
    /// Blob indices of the pictures image blocks refer to.
    #[serde(default)]
    pictures: Vec<usize>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    lang: Option<String>,
    #[serde(default)]
    created: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Paper {
    /// `"own"`: each page the picture's size.
    Named(String),
    Size {
        width: f32,
        height: f32,
    },
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Turn {
    #[default]
    Auto,
    Portrait,
    Landscape,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImagesArgs {
    paper: Paper,
    #[serde(default)]
    orientation: Turn,
    #[serde(default)]
    margin: f32,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    created: Option<String>,
}

/// `#rrggbb` as RGB from 0 to 1.
fn colour(hex: &str) -> Option<[f32; 3]> {
    let hex = hex.strip_prefix('#').filter(|h| h.len() == 6)?;
    let channel = |k: usize| {
        u8::from_str_radix(hex.get(k..k + 2)?, 16)
            .ok()
            .map(|v| v as f32 / 255.0)
    };
    Some([channel(0)?, channel(2)?, channel(4)?])
}

/// A shape of a drawing: `MLLZ` and its places, `x, y` after `x, y`.
#[derive(Deserialize)]
struct ShapeArgs {
    steps: String,
    at: Vec<f32>,
    #[serde(default)]
    fill: Option<String>,
    #[serde(default)]
    line: Option<StrokeArgs>,
}

#[derive(Deserialize)]
struct StrokeArgs {
    color: String,
    width: f32,
    #[serde(default)]
    dash: Vec<f32>,
}

impl ShapeArgs {
    fn shape(self) -> Shape {
        Shape {
            steps: self.steps,
            at: self.at,
            fill: self.fill.as_deref().and_then(colour),
            line: self.line.and_then(|l| {
                Some(Stroke {
                    color: colour(&l.color)?,
                    width: l.width,
                    dash: l.dash,
                })
            }),
        }
    }
}

/// What a header or footer holds: a frame may be placed on its page, and
/// nothing starts one.
fn furniture(list: Vec<BlockArgs>) -> Vec<Block> {
    list.into_iter()
        .filter_map(|b| {
            let nested = !matches!(b, BlockArgs::Frame { .. });
            block(b, nested)
        })
        .collect()
}

/// A block; `nested` for the content of a frame, where frames and pages
/// have no place.
fn block(b: BlockArgs, nested: bool) -> Option<Block> {
    Some(match b {
        BlockArgs::Text {
            text,
            runs,
            size,
            bold,
            italic,
            color,
            align,
            dir,
            space_before,
            space_after,
            indent,
            marker,
            keep_with_next,
            spacing,
            shade,
            preserve,
            face,
            typed,
            tabs,
            tab_every,
            first_indent,
            border,
        } => Block::Text(TextBlock {
            text,
            runs: runs
                .into_iter()
                .map(|r| TextRun {
                    text: r.text,
                    bold: r.bold,
                    italic: r.italic,
                    underline: r.underline,
                    strike: r.strike,
                    color: r.color.as_deref().and_then(colour),
                    link: r.link,
                    script: match r.script {
                        ScriptArgs::Level => Script::Level,
                        ScriptArgs::Super => Script::Super,
                        ScriptArgs::Sub => Script::Sub,
                    },
                    highlight: r.highlight.as_deref().and_then(colour),
                })
                .collect(),
            size,
            bold,
            italic,
            color: color.as_deref().and_then(colour).unwrap_or([0.0; 3]),
            align: align.into(),
            dir: dir.into(),
            space_before,
            space_after,
            indent,
            marker,
            keep_with_next,
            spacing,
            shade: shade.as_deref().and_then(colour),
            preserve,
            face,
            typed: typed.then(|| Typed {
                tabs: tabs
                    .iter()
                    .filter_map(TabArgs::stop)
                    .take(MAX_TABS)
                    .collect(),
                every: tab_every,
                first: first_indent,
            }),
            border: border.map(|b| ParagraphBorder {
                top: edge(&b.top),
                bottom: edge(&b.bottom),
                start: edge(&b.start),
                end: edge(&b.end),
                joined: b.joined,
            }),
        }),
        BlockArgs::Table {
            widths,
            rows,
            header_rows,
            dir,
            size,
            space_before,
            space_after,
            face,
            own_borders,
            heights,
        } => Block::Table(TableBlock {
            widths,
            rows: rows
                .into_iter()
                .map(|row| {
                    row.into_iter()
                        .map(|c| TableCell {
                            text: c.text,
                            bold: c.bold,
                            align: c.align.into(),
                            dir: c.dir.into(),
                            span: c.span,
                            fill: c.fill.as_deref().and_then(colour),
                            color: c.color.as_deref().and_then(colour),
                            face: c.face,
                            merge_up: c.merge_up,
                            blocks: c
                                .blocks
                                .into_iter()
                                .filter_map(|b| block(b, true))
                                .collect(),
                            bare: c.bare,
                            borders: c.borders.into(),
                            anchor: c.anchor.into(),
                        })
                        .collect()
                })
                .collect(),
            header_rows,
            dir: dir.into(),
            size,
            space_before,
            space_after,
            face,
            own_borders,
            heights,
        }),
        BlockArgs::Image {
            index,
            width,
            height,
            align,
            dir,
            space_before,
            space_after,
        } => Block::Image(ImageBlock {
            index,
            width,
            height,
            align: align.into(),
            dir: dir.into(),
            space_before,
            space_after,
        }),
        BlockArgs::Frame {
            x,
            y,
            width,
            height,
            fill,
            line,
            inset,
            anchor,
            turn,
            blocks,
        } if !nested => Block::Frame(FrameBlock {
            x,
            y,
            width,
            height,
            fill: fill.as_deref().and_then(colour),
            line: line.and_then(|l| Some((colour(&l.color)?, l.width))),
            inset,
            anchor: anchor.into(),
            turn,
            blocks: blocks.into_iter().filter_map(|b| block(b, true)).collect(),
        }),
        BlockArgs::Drawing { shapes, clip } if nested => Block::Drawing(DrawingBlock {
            shapes: shapes.into_iter().map(ShapeArgs::shape).collect(),
            clip,
        }),
        BlockArgs::Page { page, background } if !nested => Block::Page(PageBlock {
            page: page.setup(),
            background: background.as_deref().and_then(colour),
        }),
        BlockArgs::Section {
            header,
            footer,
            first,
            even,
            start,
            numbers,
        } if !nested => Block::Section(Furniture {
            header: furniture(header),
            footer: furniture(footer),
            first: first.map(Pair::blocks),
            even: even.map(Pair::blocks),
            start: start.map(|n| n as usize),
            numbers: numbers.into(),
        }),
        BlockArgs::PageBreak if !nested => Block::PageBreak,
        BlockArgs::ColumnBreak if !nested => Block::ColumnBreak,
        BlockArgs::Columns {
            columns,
            rtl,
            line,
            balance,
            blocks,
        } => Block::Columns(ColumnsBlock {
            columns: columns
                .iter()
                .map(|c| Column {
                    width: c.width,
                    gap: c.gap,
                })
                .collect(),
            rtl,
            line,
            balance,
            blocks: blocks
                .into_iter()
                .filter_map(|b| block(b, nested))
                .collect(),
        }),
        BlockArgs::Rule => Block::Rule,
        _ => return None,
    })
}

fn blob<'a>(blobs: &'a [Vec<u8>], k: usize, what: &str) -> Result<&'a [u8], CoreError> {
    blobs
        .get(k)
        .map(Vec::as_slice)
        .ok_or_else(|| CoreError::Args(format!("create: no blob {k} for {what}")))
}

pub fn call_static(name: &str, json: &str, blobs: Vec<Vec<u8>>) -> Result<Reply, CoreError> {
    match name {
        "document" => {
            let a: DocumentArgs = args(json)?;
            let fonts = a
                .fonts
                .iter()
                .map(|k| blob(&blobs, *k, "a font"))
                .collect::<Result<Vec<_>, _>>()?;
            let pictures = a
                .pictures
                .iter()
                .map(|k| blob(&blobs, *k, "a picture").map(<[u8]>::to_vec))
                .collect::<Result<Vec<_>, _>>()?;
            let blocks: Vec<Block> = a
                .blocks
                .into_iter()
                .filter_map(|b| block(b, false))
                .collect();
            let header = furniture(a.header);
            let footer = furniture(a.footer);
            let source = DocumentSource {
                page: a.page.setup(),
                blocks: &blocks,
                header: &header,
                footer: &footer,
                fonts: &fonts,
                font_names: &a.font_names,
                pictures: &pictures,
                info: FileInfo {
                    title: a.title.as_deref(),
                    lang: a.lang.as_deref(),
                    created: a.created.as_deref(),
                },
            };
            let (bytes, report) = create_document(&source)?;
            Ok(Reply::of(&serde_json::json!({
                "pages": report.pages,
                "missingGlyphs": report.missing_glyphs,
                "picturesLeftOut": report.pictures_left_out,
            }))?
            .with_blob(bytes))
        }
        "images" => {
            let a: ImagesArgs = args(json)?;
            let paper = match a.paper {
                Paper::Named(n) if n == "own" => PicturePaper::Own,
                Paper::Named(n) => return Err(CoreError::Args(format!("no paper called {n}"))),
                Paper::Size { width, height } => PicturePaper::Paper { width, height },
            };
            let (bytes, report) = create_from_pictures(
                &blobs,
                &PictureSetup {
                    paper,
                    turn: match a.orientation {
                        Turn::Auto => PaperTurn::Auto,
                        Turn::Portrait => PaperTurn::Portrait,
                        Turn::Landscape => PaperTurn::Landscape,
                    },
                    margin: a.margin,
                },
                &FileInfo {
                    title: a.title.as_deref(),
                    lang: None,
                    created: a.created.as_deref(),
                },
            )?;
            Ok(Reply::of(&serde_json::json!({
                "pages": report.pages,
                "leftOut": report.left_out,
                "tooLarge": report.too_large,
                "cutShort": report.cut_short,
            }))?
            .with_blob(bytes))
        }
        _ => Err(CoreError::UnknownOp(format!("create.{name}"))),
    }
}
