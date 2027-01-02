//! What the rows of a table found by how its text lines up are.
//!
//! Nothing is drawn between them, so each line of text is a row at first
//! sight. It may be the second line of a cell that went on. And it may be no
//! row at all: two columns of a newsletter stand side by side on the same
//! lines, as the cells of a table do. What tells them apart is why a line
//! ends. Running text stops where the next word no longer fits; what stands
//! in a table stops where what it says does.
use std::cell::Cell;

use warraq_text::PositionedGlyph;

use super::{FoundTable, TableCell};
use crate::line_ends::ends_sentence;

/// Rows looked at, at most.
const MAX_ROWS: usize = 2_000;
/// Letters looked at for where the cells of a page's tables have theirs, at
/// most: past it, nothing is said against them.
const MAX_LOOKED: usize = 10_000_000;
/// Words of a line of running text, on average, at least.
const WORDS: usize = 3;
/// What stands on one line is set on one baseline, as near as this part of
/// its size.
const OFF: f32 = 0.08;
/// Rows of one size under one another that make a table of words alone.
const ROWS: usize = 3;
/// How many times the room the next word takes a line has to leave free to have
/// surely stopped short of it: how wide the word is, is reckoned from the number
/// of its letters, and "women" is wider than that by a quarter.
const SHORT: f32 = 1.35;

/// The text of a cell, as far as this asks.
struct Text {
    width: f32,
    height: f32,
    words: usize,
    /// How wide its first word is, with the space that would be before it.
    first: f32,
    figures: bool,
    /// Whether it begins with a small letter, and ends as a sentence does.
    small: bool,
    ends: bool,
}

impl Text {
    fn of(cell: &TableCell) -> Option<Text> {
        let [x0, y0, x1, y1] = cell.bounds?;
        let letters = cell.text.trim().chars().count();
        let first = cell.text.split_whitespace().next()?.chars().count();
        Some(Text {
            width: x1 - x0,
            height: y1 - y0,
            words: cell.text.split_whitespace().count(),
            first: (x1 - x0) * (first + 1) as f32 / letters.max(1) as f32,
            figures: !cell.text.chars().any(char::is_alphabetic),
            small: (cell.text.chars().find(|c| c.is_alphanumeric()))
                .is_some_and(char::is_lowercase),
            ends: ends_sentence(&cell.text),
        })
    }
}

/// The letters of a page from the top down: each one's baseline, the middle
/// of it and its size.
pub(crate) struct Letters {
    at: Vec<(f32, f32, f32)>,
    looked: Cell<usize>,
}

impl Letters {
    pub fn of(glyphs: &[PositionedGlyph]) -> Letters {
        let mut at: Vec<(f32, f32, f32)> = (glyphs.iter())
            .filter(|g| g.text.as_ref().is_some_and(|t| !t.trim().is_empty()))
            .map(|g| (g.y, g.x + g.advance / 2.0, g.size))
            .filter(|g| g.0.is_finite() && g.1.is_finite())
            .collect();
        at.sort_by(|a, b| a.0.total_cmp(&b.0));
        Letters {
            at,
            looked: Cell::new(0),
        }
    }

    /// The baseline of the first line in a box, and its size.
    fn first_in(&self, [x0, y0, x1, y1]: [f32; 4]) -> Option<(f32, f32)> {
        let from = self.at.partition_point(|l| l.0 < y0);
        let within = self.at[from..].iter().take_while(|l| l.0 <= y1);
        within
            .take_while(|_| {
                self.looked.set(self.looked.get() + 1);
                self.looked.get() <= MAX_LOOKED
            })
            .find(|l| (x0..=x1).contains(&l.1))
            .map(|l| (l.0, l.2))
    }
}

impl FoundTable {
    /// Whether this is running text in columns rather than a table.
    pub(crate) fn is_prose(&self) -> bool {
        if self.ruled {
            return false;
        }
        let columns = (0..self.widths.len()).filter_map(|column| self.runs_on(column));
        let (mut run_on, mut stop) = (0, 0);
        for runs_on in columns {
            *(if runs_on { &mut run_on } else { &mut stop }) += 1;
        }
        run_on > 0 && stop == 0
    }

    /// Whether the lines of a column run on from one to the next; `None` for
    /// one with too few to tell.
    fn runs_on(&self, column: usize) -> Option<bool> {
        let texts = self.column(column);
        let one = (texts.iter().flatten().map(|l| l.height)).fold(f32::MAX, f32::min);
        // A cell of several lines is as wide as the longest of them.
        let lines: Vec<&Text> = (texts.iter().flatten())
            .filter(|l| l.height < 1.6 * one)
            .collect();
        if lines.len() < 3 {
            return None;
        }
        let widest = lines.iter().map(|l| l.width).fold(0.0, f32::max);
        let full = (lines.windows(2))
            .filter(|pair| widest - pair[0].width < pair[1].first)
            .count();
        // A line that stops in the middle of a sentence though the next word had
        // room is no line of running text, and one is enough to tell.
        let one_line = |l: &&Text| l.height < 1.6 * one;
        let short = texts.windows(2).any(|pair| {
            let [Some(own), Some(next)] = [&pair[0], &pair[1]].map(|l| l.as_ref().filter(one_line))
            else {
                return false;
            };
            next.small && !own.ends && widest - own.width > SHORT * next.first
        });
        if short {
            return Some(false);
        }
        let words: usize = lines.iter().map(|l| l.words).sum();
        Some(2 * full >= lines.len() - 1 && words >= WORDS * lines.len())
    }

    /// What each row has in a column, where it has something in it alone.
    fn column(&self, column: usize) -> Vec<Option<Text>> {
        let rows = self.grid.iter().take(MAX_ROWS);
        rows.map(|row| {
            let cell = row.get(column)?.as_ref()?;
            Text::of(cell).filter(|_| cell.columns == 1)
        })
        .collect()
    }

    /// Whether its lines are rows. Two lines of words beside two others may be
    /// two cards of a slide just as well; with figures among them, or three
    /// rows of one size, they are a table's.
    pub(crate) fn has_rows(&self) -> bool {
        let mut sizes = vec![];
        for row in self.grid.iter().take(MAX_ROWS) {
            let texts = || row.iter().flatten().filter_map(Text::of);
            if self.ruled || texts().any(|text| text.figures) {
                return true;
            }
            // A cell of one line is as tall as a line.
            sizes.extend(texts().map(|text| text.height).reduce(f32::min));
        }
        sizes.sort_by(f32::total_cmp);
        (sizes.windows(ROWS)).any(|like| like[ROWS - 1] - like[0] <= 0.05 * like[0])
    }

    /// Whether what stands side by side in its rows stands on one line: two
    /// texts beside each other, each with lines of its own, may look like
    /// rows where these come close.
    pub(crate) fn is_level(&self, letters: &Letters) -> bool {
        if self.ruled {
            return true;
        }
        let (mut level, mut off) = (0, 0);
        for row in self.grid.iter().take(MAX_ROWS) {
            let boxes = row.iter().flatten().filter_map(|cell| cell.bounds);
            let first: Vec<(f32, f32)> = boxes.filter_map(|at| letters.first_in(at)).collect();
            let Some((least, size)) = first.first().copied() else {
                continue;
            };
            if first.len() > 1 {
                let apart = first
                    .iter()
                    .map(|f| (f.0 - least).abs())
                    .fold(0.0, f32::max);
                *(if apart > OFF * size {
                    &mut off
                } else {
                    &mut level
                }) += 1;
            }
        }
        off <= level
    }

    /// For each row, whether all it has goes on with what stands over it: a
    /// cell's second line, in a table where no line is drawn between rows. It
    /// has text in fewer columns then, for not every cell takes two lines.
    pub(crate) fn rows_that_go_on(&self) -> Vec<bool> {
        let rows = self.grid.len();
        if self.ruled {
            return vec![false; rows];
        }
        let mut goes_on = vec![true; rows];
        let mut has = vec![0usize; rows];
        for column in 0..self.widths.len() {
            let texts = self.column(column);
            let widest = (texts.iter().flatten().map(|l| l.width)).fold(0.0, f32::max);
            for (k, text) in texts.iter().enumerate() {
                let Some(text) = text else { continue };
                has[k] += 1;
                let above = k.checked_sub(1).and_then(|k| texts[k].as_ref());
                goes_on[k] &= above.is_some_and(|above| {
                    let full = widest - above.width < text.first;
                    full && !above.figures && !text.figures
                });
            }
        }
        // The rows over it that went on themselves have as few as it has.
        let mut whole = 0;
        for k in 0..rows {
            goes_on[k] &= has[k] > 0 && has[k] < whole;
            if !goes_on[k] {
                whole = has[k];
            }
        }
        goes_on
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::TableCell;
    use warraq_text::Direction;

    /// A table with no lines of its own: each row's texts, 5 points a letter,
    /// in columns 200 apart.
    fn table(rows: &[&[&str]]) -> FoundTable {
        let cell = |row: usize, column: usize, text: &str| {
            let (x, y) = (50.0 + 200.0 * column as f32, 100.0 + 14.0 * row as f32);
            (!text.is_empty()).then(|| TableCell {
                text: text.into(),
                rows: 1,
                columns: 1,
                bounds: Some([x, y, x + 5.0 * text.chars().count() as f32, y + 12.0]),
            })
        };
        FoundTable {
            top: 100.0,
            left: 50.0,
            widths: vec![200.0; rows[0].len()],
            heights: vec![14.0; rows.len()],
            grid: (rows.iter().enumerate())
                .map(|(r, row)| {
                    (row.iter().enumerate())
                        .map(|(c, text)| cell(r, c, text))
                        .collect()
                })
                .collect(),
            direction: Direction::Ltr,
            ruled: false,
            placed: true,
        }
    }

    const COLUMNS: [&[&str]; 5] = [
        &[
            "The gate of the yard was looked",
            "Please tell us which day of the",
        ],
        &[
            "at on Monday, and two of its old",
            "week suits you, and whether the",
        ],
        &[
            "hinges have to be replaced soon",
            "gate can stay shut for a morning",
        ],
        &[
            "by our own men, who can do this",
            "or has to be left open for cars",
        ],
        &["in one morning.", "of the neighbours."],
    ];
    const TABLE: [&[&str]; 4] = [
        &["Hinge", "two of them", "450"],
        &["Post paint", "grey", "120"],
        &["Work", "one morning", "900"],
        &["Total", "", "1470"],
    ];

    #[test]
    fn two_columns_of_running_text_are_no_table() {
        assert!(table(&COLUMNS).is_prose());
        assert!(!table(&TABLE).is_prose());
        // What has lines drawn round it is a table whatever it says.
        let ruled = FoundTable {
            ruled: true,
            ..table(&COLUMNS)
        };
        assert!(!ruled.is_prose());
    }

    /// In a narrow column the lines of a table may all be about as long as the
    /// longest by chance; one that stops short of a small letter is no line of
    /// running text, and one that ends its sentence there may be.
    #[test]
    fn a_line_that_stops_in_the_middle_of_a_sentence_shows_a_table() {
        let answers: [&[&str]; 4] = [
            &[
                "when does it open",
                "at seven in summer, and at eight in winter",
            ],
            &[
                "who keeps the key",
                "the guard at the gate or another one for him",
            ],
            &["where do i park", "behind the store"],
            &[
                "may i bring one",
                "yes, when it was asked for the day before",
            ],
        ];
        assert!(!table(&answers).is_prose());
        let mut ended = answers;
        ended[2] = &["where do i park", "behind the store."];
        assert!(table(&ended).is_prose());
    }

    #[test]
    fn two_lines_of_words_beside_two_others_are_no_rows() {
        let cards: [&[&str]; 2] = [
            &["Agenda and reminders", "Capture and summaries"],
            &["Planning and notes", "Actions and follow-up"],
        ];
        assert!(!table(&cards).has_rows());
        assert!(table(&COLUMNS).has_rows());
        let prices: [&[&str]; 2] = [&["Hinge", "450"], &["Paint", "120"]];
        assert!(table(&prices).has_rows());
        // Their headings, set larger, make no third one.
        let mut headed = table(&[
            &["Assistant", "Intelligence"],
            &["Agenda and reminders", "Capture and summaries"],
            &["Planning and notes", "Actions and follow-up"],
        ]);
        assert!(headed.has_rows());
        for cell in headed.grid[0].iter_mut().flatten() {
            cell.bounds.as_mut().unwrap()[3] += 4.0;
        }
        assert!(!headed.has_rows());
    }

    #[test]
    fn a_row_with_less_in_it_may_go_on_with_the_one_over_it() {
        let rows: [&[&str]; 4] = [
            &["Hinge", "two of them, which we have in", "450"],
            &["", "store", ""],
            &["Post paint", "grey", "120"],
            &["Work", "", "900"],
        ];
        assert_eq!(table(&rows).rows_that_go_on(), [false, true, false, false]);
        assert_eq!(table(&TABLE).rows_that_go_on(), [false; 4]);
    }

    #[test]
    fn what_stands_on_one_line_is_level() {
        let letters = |off: f32| -> Letters {
            let places = (0..4).flat_map(|row| (0..3).map(move |column| (row, column)));
            let glyph = |(row, column): (usize, usize)| PositionedGlyph {
                x: 50.0 + 200.0 * column as f32,
                y: 110.0 + 14.0 * row as f32 - off * column as f32,
                angle: 0.0,
                size: 10.0,
                advance: 5.0,
                text: Some("a".into()),
                gid: 0,
                font: 0,
                typed: false,
                told: None,
            };
            Letters::of(&places.map(glyph).collect::<Vec<_>>())
        };
        assert!(table(&TABLE).is_level(&letters(0.0)));
        assert!(!table(&TABLE).is_level(&letters(1.5)));
    }
}
