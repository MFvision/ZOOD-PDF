# Conversion scores: fonts and tables

Measured on 2026-12-21, after the owner reported that converted tables came out wrong and that
"from PDF to PowerPoint or PowerPoint to PDF it's not configuring the font".

## How it is measured

- The files are made up (`tests/fixtures/convert-quality/`, built by `make_fixtures.py`):
  - `deck-fonts.pptx`: theme fonts (Georgia and Verdana, Arabic: Traditional Arabic and Tahoma),
    runs that name Times New Roman, Courier New, Sakkal Majalla and Tahoma, bold, italic, sizes,
    colours, right-to-left paragraphs, bullets, two tables (one right to left) and a picture.
  - `doc-tables.docx`: a table with a header row, shading, a cell merged down two rows and one
    across three columns, numbers; a right-to-left table (`bidiVisual`); a table inside a cell;
    a 60-row table that runs over pages.
  - `deck-fonts.pdf`, `doc-tables.pdf`: the two above printed by LibreOffice, so the PDF to Office
    direction is tested on a PDF this app did not make.
  - Excel to PDF uses the existing `tests/fixtures/create/budget-ar.xlsx`.
- The checks run on the real engine (the WebAssembly build) with the faces the app carries and
  no installed fonts, as the web and Android builds have it:
  - `packages/ui/src/export/roundtrip.quality.test.ts` (21 checks, every direction, real engine)
  - `packages/ui/src/export/quality.test.ts` and `packages/ui/src/create/quality.test.ts`
    (23 checks of the parts)
  - `apps/web/e2e/convert-quality.spec.ts` (4 journeys clicked through the real app)
  - two engine tests in `packages/core/warraq-core/tests/tool_create.rs`
- `WARRAQ_QUALITY_OUT=<folder>` on the first file keeps every converted file, to open in Office
  or draw as pictures. For this table the PDFs were drawn with `pdftoppm` and the Word, Excel
  and PowerPoint files were drawn through LibreOffice and looked at. **Nothing here was opened
  in Microsoft Word, Excel or PowerPoint**: that check is still owed on a PC.

"Before" is the interface code as it was (commit `fbaac76a`) with the new engine, which is
needed to read back what each line is set in. "After" is this change.

## Scores

Checks passing on the real engine, by direction:

| Direction | Before | After |
| --- | --- | --- |
| PowerPoint to PDF | 3 of 4 | 4 of 4 |
| PDF to PowerPoint | 2 of 5 | 5 of 5 |
| Word tables to PDF (and back to Word) | 2 of 6 | 6 of 6 |
| PDF tables to Word and Excel | 0 of 4 | 4 of 4 |
| Excel to PDF | 1 of 1 | 1 of 1 |
| The parts (unit checks) | 6 of 23 | 23 of 23 |
| **All** | **15 of 44** | **44 of 44** |

What changed, as measured:

| What | Before | After |
| --- | --- | --- |
| PowerPoint to PDF: theme fonts (`+mj-lt`, `+mn-lt`, the theme's Arabic faces) | not read: every text in the document's one face (an English body in the Arabic book face) | title in a book face, body in a sans, Arabic in the Arabic face of the same kind |
| PowerPoint to PDF: a run's own `latin` and `cs` fonts | not read | read; Arabic letters take `cs`, the rest `latin` |
| PowerPoint to PDF: italic from the list style, a table's header colours | dropped | kept (PowerPoint's default table style only) |
| PDF to PowerPoint: font family | always Arial | the PDF's own family name, for Latin and Arabic |
| PDF to PowerPoint: bold and italic | never | kept, per paragraph |
| PDF to PowerPoint: size | the heading's size on the body under it (44 for 32); 43.99 | each paragraph's own; 44 |
| PDF to PowerPoint: tables | loose text boxes | real tables: rows, columns, widths, merges, direction |
| Word to PDF: a cell merged down two rows | two cells with a rule between | one cell |
| Word to PDF: a table inside a cell | four lines of text in one cell | rows and columns |
| Word to PDF: a header's white text on navy | black on navy | white |
| Word to PDF: an English table in an Arabic document | set in the Arabic face | set in the Latin face |
| PDF to Word: the first row under a bold header | bold, like the header | plain |
| PDF to Word: a paragraph under a heading | the heading's size and weight (14 bold for 11) | its own |
| PDF to Word: numbers in a right-to-left table | pushed to the left side | on the side they were |
| PDF to Word and PowerPoint: text colour | a blend with the background (white read as `EAEEF2`, black as `282828`) | the letters' own (`FFFFFF`, `050505`) |
| PDF to Excel: a cell merged down its rows | text at the foot | in the middle, as drawn |

## Words of another look, and table styles (2026-12-31)

`mixed-looks.docx` and its PDF by LibreOffice (`make_mixed.py`): one paragraph with a bold, a
leaning, a red, a larger and a typewriter word, a raised 2, an Arabic line with a bold and a red
stretch, and a banded table with a white bold header, a red loss and a bold total. Each is
checked in Word with the layout kept, flowing Word, slides over the page's picture, and
text-only slides. **Before: 0 of 9 checks. After: 9 of 9.**

A slide's table in other styles than PowerPoint's usual one (`create/tableStyle.test.ts`):
**before 1 of 8, after 8 of 8** (colours,
lines, row heights, where words stand in a cell). The shades asked for are the ones PowerPoint is known to draw
in the Office theme (#cfd5ea and #e9ebf5 for the usual bands, #2f528f for half of the first
accent); LibreOffice draws the same. PowerPoint itself was not at hand.

## Underlined and crossed-out words (2026-12-31)

`lined-words.docx` and its PDF by LibreOffice (`make_lines.py`): words underlined and crossed out
in English and Arabic, a whole line, a stretch over two lines, and in a table; beside them a line
to write on, and the table's own rules. In Word and in PowerPoint, with the layout kept and as
text. **Before: 0 of 9 checks. After: 9 of 9.**

`lowered.docx` and its PDF (`make_lowered.py`): a raised and a lowered 2 on one line with a larger
word, and two lines of a form with blanks to write on. Before, the lowered 2 was a loose text of its
own, the line stood 9 points low on the slide, and the form came out as a table.

## What still falls short

Said plainly, by direction. None of these is hidden by a test.

**PowerPoint to PDF**
- On the web and Android the app has four faces. Georgia, Times New Roman and Sakkal Majalla
  become Amiri; Verdana, Arial and Tahoma become Inter or Cairo. The look is close, the letter
  widths are not the same, so a line can break in a different place. The desktop app can use
  the computer's own fonts; that was not run here.
- There is no monospaced face: Courier New is set in Inter.
- A table's style is read when the file describes it, as PowerPoint's own files do, and
  PowerPoint's usual one is known in its six accents. Under any other, the table keeps its text,
  merges and direction, but not the style's colours, and its lines are thin grey ones.
- A cell's own margins are not read, and a dashed or double line is drawn plain.
- SmartArt and gradient fills were not measured. Charts on slides are, since 2026-12-31: `charts.pptx` in
  `export/roundtrip.quality.test.ts` (their words, and the size of their bars and slices on the page).

**PDF to PowerPoint**
- An underline is always a plain single one, in the word's colour; a wavy, double or dotted one
  is not told apart.
- The font name is the PDF's own (for example "Liberation Sans"). When the computer does not
  have that font, PowerPoint picks its own stand-in.
- A table's shading and rules stay in the page's picture behind it; the table over them is
  see-through. With "text only" slides the table draws plain grey rules, and its shading.
- A right-to-left table keeps its columns where the page drew them. LibreOffice draws a slide's
  right-to-left table unmirrored, so the fixture PDF's columns are in that order.

**Word to PDF**
- Table rules are always thin grey lines; a border's own colour, width and style are not read.
- A cell has one face and colour (what most of its letters use).
- A table inside a cell becomes rows and columns only when its cell is one column wide and the
  inner table has 2 to 12 columns; otherwise its text is kept as lines in the cell.
- Rows are a little taller than Word's: the 60-row table takes up to one page more.

**PDF to Word**
- Looked at through LibreOffice only. The merged cells, the header and the right-to-left table
  were right there; Microsoft Word was not tried.

**PDF to Excel**
- Font family and bold are not carried into the sheet; shading, text colour, merges and
  numbers are.
- A table inside a cell is not rebuilt: its cells land on the rows under the outer cell.
- A page with a left-to-right and a right-to-left table is one left-to-right sheet.

**Excel to PDF**
- One check only (an Arabic sheet: direction, number formats, the Arabic face). Merged cells,
  fonts and wide sheets were not measured in this round.

**All directions**
- What a line is set in is found by its place on the page. Tried by hand on `mixed-looks.pdf`
  turned, cropped and shifted: the same words are found bold, red and larger. Text that stands
  sideways to the reader keeps one look.
- The iPhone and iPad app had its own PDF to Word, Excel and PowerPoint code in Swift, which
  behaved as "Before" or worse. Since 2026-12-31 it runs the computer's converter
  (`apps/ios/PDFEditor/Export/OfficeConverter.swift`), so PDF to Office scores as here. Office to
  PDF on the iPhone is Apple's own viewer and was not scored.
