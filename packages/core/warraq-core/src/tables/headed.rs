//! Whether a row holds the headings of columns or is one of the rows under
//! them. After the heading of the next table comes a row of headings; after
//! the title of a part of one table ("Current assets") comes a row like those
//! above it. That tells the two apart where the room around them cannot: a
//! statement with room over its titles was cut into a table for each part.
use std::collections::BTreeMap;

use super::columns::Row;

/// How a row reads beside the rows of the table over it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Reads {
    /// As headings: it says what the first row says, or is set as that is
    /// and no other row.
    Headings,
    /// Words alone or years, where the rows hold figures.
    Words,
    /// As one more row.
    Row,
    Unknown,
}

/// The first row of a table, and the rows under it.
pub(super) struct Body {
    first: Shape,
    /// The fonts at least half of the rows are set in.
    fonts: Vec<u32>,
    /// Whether most rows hold figures, and figures that are no years.
    figures: bool,
    amounts: bool,
}

/// What a row, of one line or more, looks like.
struct Shape {
    text: String,
    fonts: Vec<u32>,
    digits: bool,
    /// Whether it holds figures, and whether any is not a year.
    figures: bool,
    amounts: bool,
}

/// A digit of any script's, from 0 to 9.
fn digit(c: char) -> Option<u32> {
    c.to_digit(10).or(match c {
        '٠'..='٩' => Some(c as u32 - '٠' as u32),
        '۰'..='۹' => Some(c as u32 - '۰' as u32),
        _ => None,
    })
}

/// Whether `text` is a year, as the headings of columns often are: of either
/// calendar.
pub(super) fn is_year(text: &str) -> bool {
    let digits: Option<Vec<u32>> = text.chars().map(digit).collect();
    let year = digits.filter(|d| d.len() == 4);
    let year = year.map(|d| d.iter().fold(0, |n, d| n * 10 + d));
    year.is_some_and(|y| (1300..1500).contains(&y) || (1900..2100).contains(&y))
}

/// Whether a text is a number: with no letters to it.
pub(super) fn is_figure(text: &str) -> bool {
    text.chars().any(char::is_numeric) && !text.chars().any(char::is_alphabetic)
}

impl Shape {
    fn of(lines: &[&Row]) -> Shape {
        let mut shape = Shape {
            text: String::new(),
            fonts: Vec::new(),
            digits: false,
            figures: false,
            amounts: false,
        };
        for line in lines {
            shape.text.extend(line.line.text.split_whitespace());
            shape.fonts.extend(&line.fonts);
            shape.digits |= line.line.text.chars().any(char::is_numeric);
            for cell in line.cells.iter().filter(|c| is_figure(&c.text)) {
                shape.figures = true;
                shape.amounts |= !is_year(cell.text.trim());
            }
        }
        shape
    }

    /// Whether it is set in none of `fonts`, both being known.
    fn apart_from(&self, fonts: &[u32]) -> bool {
        !self.fonts.is_empty() && !fonts.is_empty() && !self.fonts.iter().any(|f| fonts.contains(f))
    }
}

impl Body {
    /// Of a table with the lines `first` for its first row and `rows` under
    /// it, each line of several texts taken for one.
    pub fn of(first: &[&Row], rows: &[&Row]) -> Body {
        let mut count: BTreeMap<u32, usize> = BTreeMap::new();
        for font in rows.iter().flat_map(|r| &r.fonts) {
            *count.entry(*font).or_default() += 1;
        }
        count.retain(|_, n| *n * 2 >= rows.len());
        let shapes: Vec<Shape> = rows.iter().map(|r| Shape::of(&[*r])).collect();
        let most = |is: &dyn Fn(&Shape) -> bool| {
            shapes.iter().filter(|s| is(s)).count() * 2 > shapes.len()
        };
        Body {
            first: Shape::of(first),
            fonts: count.into_keys().collect(),
            figures: most(&|s| s.figures),
            amounts: most(&|s| s.amounts),
        }
    }

    /// How a later row, of these lines, reads.
    pub fn reads(&self, lines: &[&Row]) -> Reads {
        let row = Shape::of(lines);
        let first = &self.first;
        if row.text == first.text {
            return Reads::Headings;
        }
        if row.amounts && !first.amounts {
            return Reads::Row;
        }
        if first.apart_from(&self.fonts) {
            if row.apart_from(&self.fonts) {
                return Reads::Headings;
            }
            // Set as the rows are, and yet without a figure: not plain.
            return match self.figures && !row.digits {
                true => Reads::Unknown,
                false => Reads::Row,
            };
        }
        let years = row.figures && !row.amounts && self.amounts;
        match self.figures {
            true if !row.digits || years => Reads::Words,
            true if row.figures => Reads::Row,
            _ => Reads::Unknown,
        }
    }
}
