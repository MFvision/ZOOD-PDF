# Hand-over — where things stand (2026-12-01)

Keep this file current at the end of every job. Read `CLAUDE.md` first; the workflows are described
in `docs/ci.md` and releasing the desktop app in `docs/updates.md`.

**How to read this file.** The sections above "History" were written on 2026-12-01 from the tree,
the GitHub releases and branches, and the project's notes; each line says which. Everything under
"History" was written at the end of the job it describes, between 2026-10-18 and 2026-11-15. It is
kept as written and was not checked again: the builds, pull requests and "waiting" items it names
are of those days.

## Word to PDF: tabs, powers, the text marker, frames and columns (2027-01-02, L236, L237, L239 and the Word half of L240 of `docs/bugs/BUGS.md`)

A tab was one blank, so the two signatures of a contract ran together and a list of contents lost
its dots and the edge of its numbers. 10² was set level and read 102, and in an Arabic line 210;
H₂O read 2OH. The text marker, a frame round a paragraph and the frame round the page were left
out, and a section in columns came out as one.

- **The engine** (`warraq-pdf/src/create.rs`) breaks a line with tabs itself: stops on the left,
  right, middle or the decimal point, with dots, dashes or a line before them, and the even stops
  after the last one. A tab is measured from the side the text starts on, so Arabic needs nothing of
  its own. Columns are a block (`{type: "columns"}`, `Typesetter::in_columns`): what stands before
  the end of a section is shared out level, as Word does, and a column break is honoured.
- **The Word reader** (`create/docx.ts`) reads the stops of a style and of a paragraph as one list,
  the first line's indent, the alignment tab of newer headers (`w:ptab`), the marker, raised and
  lowered letters, frames (neighbours with the same one share it) and the page's frame.
- **Arabic.** A number or a Latin word of which only a piece is marked left to right stays one piece
  (`isolateLtrRuns`): Word marks the 2 of 10² by itself.

**Chosen.** A double, dashed or picture frame is one plain line of its colour. A line of underscores
is drawn, because the underscores of Arabic faces do not join. Letters raised by a distance of their
own (`w:position`) are set level, as before.

**Checked on Linux only:** `word_layout.rs`, `docx.layout.test.ts`, `create.spec.ts` (the page's
letters read by Chrome's reader, in both languages) and pictures beside LibreOffice's. Not compared
with Microsoft Word itself. The iPhone gets it only when its `converter.js`
(`pnpm --filter @warraq/ui build:phone-converter`) and its engine are built again from this code.

## Redact on the computer: the file's earlier versions go with the save (2027-01-01)

After a redaction was saved, File › Versions still held the file from before it, one click away, and
the Library went on finding the words until its folder was read again. Now the save that writes a
file with something taken out of it for good (Apply redactions, Remove hidden information) deletes
that file's versions (`history/versions.ts`, `forgetKept`), keeps none of the file from before,
reads the file into the Library again (`library/reread.ts`; files known by their path, so the
desktop) and clears what the AI wrote of documents (`ai/chat/kept.ts`: it is kept by the text, not
by the file, so all of it goes and is written again when asked). `savedWithoutIt` in
`AppContext.tsx` is the one place. A redaction not saved before a crash is remembered with its
recovery copy. The Redact tool says it before Apply.

**The same day, what was left.** A copy a crash left of that file, never asked for, goes with the
save too, and so does its offer on screen. A second window is told (`core/windows.ts`): its open
Library lets go of the words and reads the file again, where it used to write its older index back.
In a browser, and for a file in a drive, a name is no proof: each version and copy says by digest
which file it is of, and only this file's own go. What nothing tells apart (all that was kept before
this version) stays, and the Redact tool says so, with where to delete it (`redact/KeptBesides.tsx`).
It also says when a conversation about the file was kept (Settings › AI): that one stays.

A file the Library cannot read now (a password, half written by a sync) loses its words there and
keeps its tags for when it is read again (`library.forget` with `words`), and the index is asked
whether it has the file: the list of what was read let go of it first, and an app closed in between
left the words for good.

**Chosen.** Saved as a new file, the original keeps its versions. A version put back after a
redaction and then saved takes the others away too: the app cannot tell that the words are back.
Which windows are open is told by the browser's locks; a Mac before 12.3 has none, and there a copy
older than the window counts as left behind. The number of versions kept is still by name in a
browser: many saves of one file push the oldest of another with its name out.
The picture of the Redact tool in the Help guide shows the note from before.

**Checked** on Linux only, by clicking (`redact-copies.spec.ts`, the desktop played by a stand-in).

## The Windows app brings Microsoft's C++ files itself (2027-01-01, L172 of `docs/bugs/BUGS.md`)

- **The fault.** ONNX Runtime and llama.cpp are C++, and the program asks for `MSVCP140.dll` and `MSVCP140_1.dll`
  the moment it starts. Windows does not come with them and the installer did not bring them. Proved on
  GitHub's Windows with the installer of 31 December and those files taken away: the app ends at once with
  `0xC0000135` (library not found), and started in a folder where files of those names lie beside a PDF it loads
  all four from there, before the first line of ours runs.
- **Now.** The build copies the runtime's four files from the Visual Studio that builds the app
  (`bring_the_cpp_runtime` in `build.rs`) and the installer puts them beside the program, where Windows looks
  first. That also holds on a PC whose own runtime is too old for ONNX Runtime. A build that cannot find them
  stops. They could not be linked in: ONNX Runtime comes ready built for the shared runtime (read, not tried).
- **The second lock.** The program is linked with `/DEPENDENTLOADFLAG:0xA00`: what it asks for as it starts comes
  from its own folder or from Windows' folder, and from nowhere else, for every library added later too.
- **Held by** `scripts/ci/alone-check.ps1`, which takes the runtime away from a build machine and starts the
  installed app beside planted files. `ci.yml`, `desktop-release.yml` and `desktop-windows.yml` run it, and
  `windows_gets_the_cpp_runtime_with_the_app` in `tests/desktop_contract.rs` keeps all of it in place.
- The Store package takes the same files (`make-store-package.ps1` reads the new list).
- **Run on GitHub's Windows:** the installed app starts and opens a PDF without the runtime, takes none of 40 planted
  files, and still does not when its own copies are gone as well; the usual opening check passes. Not tried on a
  person's PC.

## PDFium draws one page at a time in the whole app (2027-01-02)

- PDFium is not made for two threads. Its binding locks each single call and leaves the lock out of a good part of
  them: drawn from eight threads, page after page failed once two had met inside, and our own reader drew them
  instead (3,212 of 4,260 pictures otherwise; with two threads, one run of three).
- **The app never did this:** every document is opened, drawn, exported and redacted on one thread
  (`CoreBridge` in `core_bridge.rs`); the places that open a PDF elsewhere (sorting, tidying, signing) only read it,
  which our own reader does. So it showed in the tests, not to a person. Read in the code.
- Now one lock is held from opening the file to closing it (`ONE_AT_A_TIME` in `pdfium_backend.rs`), for whoever
  draws from a second thread one day. Test `pdfium_at_once.rs`, four of four runs failed without it. Linux only.

## English names with the Arabic semicolon between them keep their order (2027-01-02, L180 of `docs/bugs/BUGS.md`)

- **The fault.** "Word؛ Excel؛ PowerPoint" in an Arabic line was read, copied and opened in Edit as
  "PowerPoint ؛Excel ؛Word". «؛» and «؟» run from the right as Arabic letters do, which «،» does not (UAX #9,
  class AL); they were taken for signs that go with the names on both sides.
- **Now.** `is_arabic_sign` in `warraq-text/src/extract.rs`, asked only where the order of a line is worked out.
- **Tests:** `mixed_lines.rs` over `tests/fixtures/mixed-lines/arabic-signs.pdf` (made by Chrome): 27 lines read as
  typed, 18 not before, and each corrected in Edit with every word left in its place.
- **Left as it was.** A price or a date that an Arabic line shows from its other end ("250 SR", "14-05-2026") is
  read as it is seen ("SR 250", "2026-05-14"), with one of these signs beside it or without.
- Linux only.

## A shorter file than the Library knew, with another opened at once (2027-01-02, L227)

A Library hit at page 3 answered with a file of two pages, and another file chosen in the same
instant: the short file waited in its tab at its last page, not at its start as when it opens in
front. `openBehind` in `state/AppContext.tsx` now does as `openFile` does. The test in
`e2e/home.spec.ts` fails without it (3 of 3). Linux only; nothing in it differs on Windows or a Mac.

## Save pressed twice asks once (2027-01-02, L194 of `docs/bugs/BUGS.md`)

A double-click on Save opened the "where to save" window twice, one after the other, and wrote
the file twice; both files were whole and right. Seen in the installed Windows app.

- **Now:** a Save pressed while one of the same document is under way joins it: one window, one
  file, one answer. Cancelled once is cancelled, and the next press asks again.
  `state/saveTurns.ts`; `save()` in `state/AppContext.tsx`.
- **A change made between two presses is still saved:** the second press compares the number of
  the state it read (`docTruth.ts`) with the one the first wrote, and writes if they differ.
- Another tab brought in front while the second press waits is not written in its place: if there
  was something new to save, it is said that it was not ("file.saveOvertaken").
- On purpose: a press after a Save has ended is a Save of its own (in a browser, another copy).
  "Save to this device" and a drive's own Save do not wait for each other.
- **Tests:** `e2e/save-once.spec.ts` (four, all of which fail without the repair),
  `state/saveTurns.test.ts`. `save-integrity.spec.ts` asked for two files after two presses; a
  press that joined writes none, so it now looks at every file there is, one or two.
- **Edit opened before a Save had ended (L226):** the file goes from the page to the engine as it is,
  and that was counted as a change. The second press asked once more, and a Save answered after Edit
  had opened left "Edited" on a file that was saved. `docTruth.ts` now knows such a hand-over
  (`handedOn`) from a change, and a Save asks `still(generation)`. Two tests, both fail without it.
- **Run:** the double press in the installed Windows app (one window, one file, by button and by
  keys; run 53296670872). L226 on Linux only.

## Small window: a chosen signature or stamp goes on the page with the first press (2027-01-02, L189 of `docs/bugs/BUGS.md`)

Where the page's own part of the window is narrower than 768 points (a window of 1024 with the tools' panel open),
EmbedPDF shows the list of saved signatures, and of stamps, as a sheet over the lower half of the page. It stayed
there once one was chosen: the press that was to put it on the page only closed the sheet. It goes now as soon as one is
chosen (`warraqChosen` in `packages/ui/vite/embedPatches.ts`); where the list has room beside the page it stays, as
before. Tests: two in `e2e/signature-saved.spec.ts`. Chrome on Linux only.

## Redact on a slanted line takes the word and not its neighbours (2027-01-02, L173 of `docs/bugs/BUGS.md`)

In a stamp, a diagonal note or a skewed title, a word redacted by Search took the letters beside it, and sometimes
words of the next line. A mark is square to the page, and both the mark and the letters' own boxes were the upright
boxes round slanted letters, which are mostly their neighbours' room.

- **The marks** of a word on a slant are now several small ones along it (`tools/slanted.rs`), each holding the middle
  of letters of the word and as large as the letters beside let it be. **The redaction** measures a slanted letter
  as it stands (`redaction/walk.rs`). Level lines and quarter turns go through the code they always did.
- **A shadow belongs to its letter** and goes with it. A soft, blurred shadow (Chrome draws it as a fill through a
  mask) and words on a picture keep the one large mark: there something of the word would stay otherwise.
- **Nothing of a word may stay** comes first: where the two cannot both be had, the neighbour is what goes.
- Measured on made-up pages printed by Chrome, 8 fonts, any angle, 523 random tries: nothing of the word left in any;
  neighbours lost in 27, all with a soft blurred shadow (of the 323 measured before too: 158, and something left in 4).
- A page with hundreds of lines on one spot is given up to the large marks past `MAX_LOOKS`.
- **As before:** a mark drawn by hand on a slant takes what lies under it. Linux only; the Mac's way of drawing by its
  library here, not on a Mac.

## Edit no longer waits on pages made to be slow (2027-01-01, L85 of `docs/bugs/BUGS.md`)

Four made-up pages took from fifteen seconds to some minutes each time a word was put right. Each
lost its time to one thing, and the ordinary pages with a little of the same gained too:

- **The page is drawn to look round one line.** Edit draws the page twice to see whether a picture
  under the words holds them as well, and how much room there is. A page tells now how much work it
  is before it is drawn (`warraq-render/src/work.rs`). Past a second and a half a look
  (`LONG_LOOK`) it is drawn smaller, where that is quicker; past ten (`LONGEST_LOOK`) it is not
  looked at. Its words are changed all the same. What is lost there: words that are also in a
  picture under them are not covered, and the text box does not say how far it can grow. The limit
  stood at a second and a half at first, and a plan scanned in tiles and a page of photos came out
  wrong: they are corrected now as in version 1.0, in the same time.
  A photo in grey is unpacked in less than half the time of one in colour and is counted so since
  2027-01-02: four large plans scanned in grey (1,120 to 2,232 million points) were passed over
  before, and the new words stood over the old ones. What is still passed over by its size: photos
  in colour past about 1,000 million points on one page.
- **Read again for every letter:** a graphics state, its mask, a font, a colour space (patches 18
  and 19 in `vendor/hayro-interpret/ZOOD-PATCHES.md`), and the steps of a letter that the page draws
  itself, as Chrome does with variable fonts (`OwnLetters` in `hayro_backend.rs`).
- **Looked through again for every letter:** the figures of a line, for one over another
  (`edit_view.rs`, `line_looks.rs`).
- **Packed at the slowest setting:** a page's drawing of more than 1 MB (patch 8 in
  `vendor/lopdf/ZOOD-PATCHES.md`).

A colour formula nested two hundred thousand deep stopped the engine; it is refused now. Tests:
`no_page_makes_edit_wait_for_minutes` in `hostile.rs` (with `--release`), and
`a_page_that_takes_long_to_draw_is_looked_at_smaller_or_not_at_all`. Run on Linux only.

## Edit: the cells of tables without lines stay apart (2027-01-01, L100 and L104 of `docs/bugs/BUGS.md`)

Correcting one cell moved words of the next row up into it, because several cells were one text.

- **Cells that begin with a small letter** ("main branch, second floor"). English cells like these look
  like a sentence that goes on. A line that stops in the middle of a sentence, though the next word had
  room, shows a table (`runs_on` in `tables/prose.rs`).
- **A row whose text fills its column.** With hardly any room before the next column such a row was one
  text, and it cut the table in two. It is a row where its gap is where the others' columns are
  (`lines_up` in `tables/columns.rs`). This was the column with «أبها».
- **Tables close under one another.** Taken together their columns line up in nothing. They are parted
  where there is more room than between the rows above, if each part is a table alone (`told_apart`).
- **A cell made longer** ran up to a blank's width before the next one, and the two were one text from
  then on. It keeps 0.7 of its letters' size free (`BESIDE` in `room.rs`), and takes a second line sooner.
- **And it stays on the line of its row.** With L109 a longer text may go up into the room its smaller letters
  leave. A cell that did stood a point off its neighbour, and the table was no longer seen: it gets a little
  smaller instead (`beside` in `edit_view.rs`, `fit_from` in `ops.rs`). One that has no room on its row even at the
  smallest size goes up after all, and not onto the next row: of a judge's 1,000 pages where a cell got five words more,
  it stood on other words on 89 when it always kept to its row, and on 29 now.

**Measured on Linux, before and after, on version 1.0 at `f9b1a677`.** A judge's 450 pages of forms and
tables: 291 cells joined to others, now 21; 18 cut, now none. 240 pages with two or three tables close
together: 34 with a joined cell, now 1. A judge's 260 pages of running text: no change. 192 made-up
newspaper pages: 299 paragraphs cut, now 276. Of 1,943 other PDFs 4 read differently: 3 better, one
formula in an Arabic Wikibooks page is a text of its own now.

**Tests.** `edit_lines.rs` (`small-letters.pdf`) and `edit_close_tables.rs` (`close-tables.pdf`).

**Known.** A column of three English lines that each fill it and begin with a small letter still reads
as one text beside an Arabic column (24 of 448 made-up tables): nothing on the page tells it from a
paragraph. Not run on Windows, a Mac or the iPhone.

## Cells that stand close together are read apart (2027-01-02, L183 of `docs/bugs/BUGS.md`)

- **The fault.** In a line that draws its blanks, a gap without one counted only when it was exactly a blank wide or
  wider than 0.7 of the letters. The cells of a table without lines stand in between: a place, a telephone number and a
  date were read «بالمقر011-456-78902026-05-14», "Copper wire" and its date as "Copper wire12/07/2026".
- **Now.** Any gap wider than the page's blanks parts two words, when the line's other letters stand together
  (`spaces_left_out` in `warraq-text/src/extract.rs`). Not between two Arabic letters (files with wrong widths would
  have words cut), not on a line to write on, and not where more than one pair in six stands so (a scan's text layer).
- **Measured** on 2,292 files: 12 read otherwise. Eleven are right now that were wrong (table cells, bullets, "23." of a
  heading); one is a file that was broken already. Two Arabic cells this close together are still read as one word.
  Linux only; no Windows, Mac or iPhone run.

## A damaged file ZOOD saved could not be opened by other programs (2027-01-02, L187 of `docs/bugs/BUGS.md`)

A file whose objects are packed in containers and whose index leads to the wrong places was mended when opened, and
shown whole. What ZOOD saved of it (a page deleted or turned) opened in PDFium, and was refused by poppler and pypdf:
the new index was made from what the old one said of the packed objects. A file with a wrong index is now saved with an
index of its own, in which each packed object is listed where it was found (`kept_in` in `mend.rs`, `sealed` in
`incremental.rs`); nothing of it leads back to the wrong one. The judge's file opens in poppler, pypdf and PDFium after
both changes. Test: `a_file_of_packed_objects_with_a_wrong_index_is_saved_with_a_whole_one` in `damaged_pages.rs`.
Linux only.

## Libraries are loaded from ZOOD's own folder only (2027-01-01)

- **The gap.** Windows starts an app in the folder of the file that was double clicked. The engine looked for
  PDFium in the folder it was started in, and then by its name; the Windows app carries no PDFium, so there
  that was the ordinary case, and a `pdfium.dll` sent beside a PDF would have run as ZOOD. Shown on Linux with
  a real library beside the PDF (four of six ways of starting it); that Windows does the same was read, not tried.
- **Now.** PDFium comes from the folder the app names in full, or not at all (`library` in
  `warraq-render/src/pdfium_backend.rs`, test `pdfium_library.rs`). The released app names its own folder and
  takes no other from outside (`pdfium_folder` in `core_bridge.rs`). Windows' mail library comes from Windows'
  folder (`share.rs`). And the first thing the app does on Windows is to take the folder it was started in off the
  places libraries are looked for in, for the ones Windows and other crates load by name
  (`forget_the_start_folder` in `lib.rs`).
- **Looked at and left.** The scan reader and voices (ONNX Runtime) and the AI engine (llama.cpp) are built into
  the app. llama.cpp can look for its parts in the start folder, but only when it was built without any, which ours
  is not (read in its source). Smart-card modules were held to full paths and known folders already.
- **Held by** `a_library_is_loaded_from_a_folder_that_is_known` in `tests/one_way.rs`, for every file to come.
- Not tried on a Windows PC or a Mac; the Windows lines were compiled for Windows by themselves.

## Answers and comments that hold no picture of their own (2027-01-01, L159 and L174 of `docs/bugs/BUGS.md`)

A field may say its answer, and a highlight its colour and corners, and leave the drawing (`/AP`) to the
reader. Forms filled in by a company's own system often come so. PDFium draws them, so they were on the
screen; our own drawing and reading left them out. Found while the computer app's pictures were compared.

- **Lost for good.** "Flatten form" and "Remove hidden information" (forms) took an English answer, a
  drop-down's choice and a tick away with the field, on every system; an Arabic answer was kept, by the
  redrawing before it. A PDF/A or PDF/X copy lost them too, and a text box as well.
- **Missing.** In a browser and on the iPhone: pictures of pages (Export, Compare, Home, the Library), and
  on every system what is read from a page: its text, search, Word and Excel, Ask AI.
- **The repair**, one for all: `warraq-pdf/src/appearance/bare.rs` gives each a picture from what it says.
  For drawing and reading that is a copy, made only when a page with such a mark is asked for
  (`Document::shown`); for the others it is in the new file. The file that was opened is not touched.
  PDF/A had a drawing of its own for some kinds; it is gone.
- **Two small faces** (Cairo and Inter, cut to their letters, 110 KB) are in the engine for it:
  `scripts/fonts/field-faces.py`.
- **Limits:** 20,000 marks in a file, 20,000 bytes of one answer, a million of all. Left out as PDFium leaves
  them out: a stamp or an attached file's pin with no picture, and a link's frame. A picture that is
  older than its answer is still believed in a file that does not ask for new ones. The side panel's small pages: L175.
- A long answer is fitted to its box about three times faster (`layout`): each word is measured once.

- **The picture left behind.** A program that fills in a form may leave the picture of the empty field, or of the
  answer before, and ask for new ones (`/NeedAppearances`). Our drawing showed the old one; PDFium drew the answer
  again in a font of its own, Arabic letter by letter. Both paint ours now.
- **…but a right one stays** (sent back by the judge, 2027-01-02). Answers kept in the PDF's own one-byte letters
  (PDFDocEncoding) have ’ – “ ” • and € where Latin-1 has nothing. Read as Latin-1, a right picture was taken for
  an old one and drawn again with an empty box for each sign, for good once flattened. `decode_text_string` knows
  that encoding now, everywhere, and `says` (`appearance.rs`) knows the three a form's fonts use. A barcode's bars
  (`/PMD`), a value shown by a script ZOOD does not run, and a formatted value (`SAR 1,500.00`) already shown
  right keep the picture they came with.
- **The frame of an Arabic or formatted answer (L197, older).** Saved or flattened, one with no picture was given a
  picture of its words alone: the field lost its frame and ground, and the words lay on their side in a turned
  field. `job_for` begins from the field's own frame now.
- **Arabic choices of a list, backwards in the Mac app's pictures (L174).** PDFium's own again, and gone with it.

Every PDF of this repository but one made for speed was drawn and read before and after (612 pages): six pages
changed, each with such a mark on it.

The time limit is in the hostile suite (`tests/hostile.rs`), which runs optimised: plain, it took minutes.
25 kinds in `warraq-core/tests/bare_marks.rs`, and `apps/web/e2e/bare-marks.spec.ts` clicks the two ways an
answer was lost. Of the nine engine tests six failed before (one of them only with PDFium painting); what is
hidden, what redact takes and the time limit were right or quick, and are held so. Linux only.

## The computer app's pictures of a page: forms and scans as in a browser (2027-01-01, L145 of `docs/bugs/BUGS.md`)

The Mac app paints a page with PDFium wherever a person is shown a picture of it: Present, Export to
pictures, the quick tools, Compare. (The Windows installer carries no PDFium, so there it is our own drawing.) The engine's tests are run with
our own drawing, so nobody had run them that way; 61 failed. This is the part about pictures; what
the engine asks about a page is in "computer-app-engine" (`RenderDoc::look`).

- **Forms.** PDFium paints only the boxes it knows as fields. A tick in a file with no form, or in a
  box with no name or no state said, was missing; an empty drop-down with no picture of its own got
  a grey arrow. `warraq-render/src/fields.rs` finds those boxes, and they are laid on PDFium's page
  from our own drawing. Every other box stays PDFium's.
- **Reading a scan.** OCR was given PDFium's picture there and ours in a browser, where every repair
  of it was tried. Six scanned pages of the corpus, read both ways with the same reader: other words
  on three of them, 543 and 540 in all. OCR asks for `ocr.look` now, which is ours everywhere.
- **One row short.** A page whose height does not come out even was drawn a row of points shorter
  than in a browser, squeezed by that much.
- The scan cut by the page's corner, the references of `golden.rs` and the scans beside a redaction
  mark were right; their tests ask our own drawing now, and the last also that a person is shown
  the redacted page as it is.

675 pages of this repository's PDFs drawn both ways: 15 files looked otherwise, 6 do now: one in a single
spot, five by what our own drawing left out (the section above this one). Run on Linux with PDFium 159; not on
Windows or a Mac.

## The document on the page is the one in front, also while ZOOD is starting (2027-01-01)

With last time's tab coming back, a second file (a double-click, Open, a drop, another tab, several files chosen
together) had its tab and its name in front while the page still showed the document from before. What was then done on
the page was done to that one. Save wrote the new file without it and said "saved". In 0.4.45, tried on its own code,
Save asks where to save, suggests the file just opened, and writes the older document into it: five pages became the
other file's three.

- **The cause**, in every version since 2026-09-18: EmbedPDF keeps the `onReady` it was first given, and ours opened
  the file of that first moment, whatever had come since (`embed/EmbedViewer.tsx`). It opens the one asked for now.
- **The second lock** (`state/docTruth.ts`, `readView`): a change made in the view while it has not loaded the file in
  front was made to another document. Save, and everything else that reads the file, waits until the page shows the
  right one, and after 45 s says "Not saved". The view's document is known by its name there, and no other is read.

Tests: `e2e/right-document.spec.ts`, which holds the view back until the second file is in front (on a fast computer the
view is ready first and nothing shows), and `docTruth.test.ts`. Run on Linux only. The fault itself was seen in the
installed Windows app; the repair has not been run there yet. One file double-clicked with ZOOD closed was never touched
by it.

## Typing into a form that holds Arabic answers keeps up (2027-01-02, L220 of `docs/bugs/BUGS.md`)

Forms can ask for their answers to be drawn anew (`/NeedAppearances true`): every form of LibreOffice does, and those a
program filled in. With Arabic answers on the page, what was typed into another box was seen seconds later, and Save waited.

**Cause (measured).** EmbedPDF takes up the page for each letter, twice, and each time PDFium drew every answer of the page
that has no picture of its own, making its Arabic font again for each: 8 ms an answer.

**Repair** (`ENGINE_PATCHES` in `packages/ui/vite/embedPatches.ts`, no change to PDFium). In the view's own copy the wish has
another name of the same length, so PDFium is not asked again, and each page's answers are drawn once, when the page is
first taken up. What the view saves has the wish back under its own name: the file keeps it. Where it stands in a packed
part of the file PDFium writes the file out once at opening and that copy is used (forms up to 64 MB only).

Found beside it: where a program had changed an English answer and left its picture, the page showed the OLD answer. It is
drawn anew now. Not in a signed file, nor where a script of the field may have dressed the answer, nor an Arabic one (the
box itself is shown over those).

Measured here on Linux, 80 answers on one page, nine letters and Tab: seen after 5.8 s before, 0.05 s now; Save 1.7 s and
0.2 s. The pages of five such forms (plain, packed, protected, six pages, English) are point for point what they were.
Tests: `apps/web/e2e/form-redrawn.spec.ts`. Not tried in the Windows and Mac apps, which have the same view.

## Nothing could be typed into fields that size their own letters (2027-01-02, L192 of `docs/bugs/BUGS.md`)

A form may leave the size of an answer's letters to the reader (`/DA (/Helv 0 Tf …)`). Acrobat gives that to
every new text field, so it is common. In ZOOD nothing could be typed into such a field: the cursor stood in
it and every key was lost. An Arabic answer already there was not to be seen. The released 0.4.45 does the
same, measured in the app installed on Windows (GitHub, run 53292586366).

- **Cause.** EmbedPDF gives the field's box the size the file gives, here 0, and a browser types nothing into
  a box whose letters have no size. Filling from My details and by talking worked, because they write the
  answer themselves; so did our tests, which used `fill()`.
- **Repair.** `packages/ui/src/embed/fieldText.ts` works out the size, asked by one patch in
  `vite/embedPatches.ts`: PDFium's own steps for English, so that nothing jumps when the field is left, and the
  core's rule (at most 12 points) for Arabic, so that it looks as it is saved.
- **Tests.** `e2e/form-auto-size.spec.ts` (plain, tall, narrow, several lines, one box for each digit, a
  password, Arabic) presses the keys; both of its tests fail before the repair. The form specs that filled
  such boxes by script press keys now (`typeAnswer`).
- **Run on Linux only** so far. Not touched: drop-downs, which had a size of their own already.

## The small pages at the side showed no comment and no answer (2027-01-02, L175 of `docs/bugs/BUGS.md`)

The pages panel showed the bare page: a filled-in form looked empty there, and a page full of comments untouched.

- **Cause.** EmbedPDF asks for the small pictures without their marks, draws each once and keeps it.
- **Repair.** They are asked for with the marks (two patches in `vite/embedPatches.ts`), and `embed/smallPages.ts` has a
  page drawn again 0.3 seconds after the last change on it, an Undo too. PDFium leaves the fields of a form out of
  such a picture: a patch of its engine (`withFields`) draws the pictures the file holds of them, and makes none up.
  What is still missing, an Arabic answer, a comment in Arabic written here, and an answer with no picture of its
  own, is drawn into it by `embed/smallPageWords.ts`, by the same rule as on the page.
- **Kept out of the saved file.** PDFium gives a comment without a picture one as it draws it, and the panel draws
  every page: `rebase.rs` leaves such a picture out, and new objects that nothing leads to.
- **Not shown there:** which of several radio buttons is chosen, when the file holds no picture of them.
- **Tests.** `e2e/small-pages.spec.ts`, `embed/smallPages.test.ts`, `a_picture_the_page_view_made_up_is_not_saved`. Linux only.

## "Clear everything" left the names of files on the device (2027-01-02, L222 of `docs/bugs/BUGS.md`)

- **Fault.** The list of recent files was emptied, but the page and zoom kept for each file (`zood.zooms`, by the
  file's name), the list of files opened from a cloud drive with their small pictures, and the chats kept beside
  the app's storage stayed. With the list of recent files switched off, the zooms and cloud files were still noted.
- **Repair.** `clearRecent` and `removeRecent` forget the zooms too; both clear buttons and Home's forget the cloud
  list, also in a build without drives; nothing is noted while the list is off.
- **Left on purpose:** files marked with a star. The person marked each, sees them on Home and takes the star off.
- **Tests.** `e2e/clear-everything.spec.ts` looks for the file's name in everything the browser keeps; both fail
  before. `settings/behaviour.test.ts`.

## Answers in a form's own font lost letters (2027-01-02, L193, found beside L192)

- **Fault.** A form that carries its own font most often carries only the letters it came with. PDFium writes a
  new answer in that font all the same: "Team" typed into such a field was empty once it was left, or boxes
  and letters over one another, on the page and in the saved file. The value itself was kept.
- **Repair, saved file.** `own_font_lacks` (`appearance.rs`) reads which letters the font in the field's picture
  has; where the answer needs another, the picture is drawn in ZOOD's own face, as for Arabic.
- **Repair, page on screen.** A field filled in here in any but a standard font goes on showing its own box
  (`fieldText.ts`, `FIELD_OWN_GLOBAL` in `vite/embedPatches.ts`), drop-downs too. Its frame is drawn where the
  form leaves the frame's width to the reader, and its words stand in the middle or at the right where the form
  has them so: fields with Arabic, which show their own box already, had lost both on the screen.
- **The two left over (L223, 2027-01-02).** An answer that came with the file, in such a font and without a picture,
  showed boxes on the page until it was changed: it shows its own box too now (`appearanceModes`, asked in the
  engine patch before PDFium makes a picture up). And a password's stars are drawn by ZOOD where the form's font
  has no star: a saved password field was empty or boxes. An answer whose picture the file holds stays as the file
  has it, until it is changed, in Arabic excepted.
- **Tests.** `e2e/form-own-font.spec.ts` (an answer, a drop-down, the frame and side; the first two on the page and in the saved file;
  all three fail before),
  `letters_a_forms_own_font_was_cut_from_are_drawn` in `appearance.rs`. Linux only.

## Several PDFs opened together with ZOOD closed: one window (2027-01-02, L176 of `docs/bugs/BUGS.md`)

Explorer starts ZOOD once for each PDF chosen. With ZOOD closed they come a few milliseconds apart, and a second, empty
main window was made beside the real one (GitHub's Windows, installed app: 16 of 16 tries; 0.4.45 too). No file was lost,
but the window in front could be the empty one.

- **What comes during start waits** (`Early` in `src-tauri/src/starting.rs`), and is taken in order when `setup` is done. A
  right-click tool started that early was dropped without a word: what it needs was not there yet. It waits too (read in the code).
- **The main window is made by one caller at a time** (`Making`, used by `quick::show_editor`): the same could happen with
  ZOOD waiting by the clock.
- **Two starts on Windows take turns** until each is the app or has handed over (`turn`). Between two steps of the
  single-instance plugin a second start could go on as a whole second ZOOD. Never seen; read in the plugin's code.
- `scripts/ci/open-check.ps1` opens three at once with ZOOD running, closed and in the background, and counts windows.

On Linux the fault does not show (its windows are made another way), so the proof is the built app on GitHub's Windows.

## Windows: ZOOD ends with its last window when it is not kept ready (2027-01-01, L164 of `docs/bugs/BUGS.md`)

With "Keep the quick tools ready" off, closing the only window left ZOOD running, with nothing to see
and no icon by the clock: the windows made ahead for Ask ZOOD and Quick View, out of sight, counted as
open ones. `src-tauri/src/ending.rs` now decides, and names them. In use as the last window closes
(Ask ZOOD answering, a file shown with Space, a file coming from the phone), they still keep it, and it
ends three seconds after they are put away. The same held for a right-click tool run with ZOOD closed.

**A window on its way counts too (2027-01-02).** A right-click tool's window first closes the finished ones
and is then made. With none in between, ZOOD ended, and the second of two tools run a few seconds apart was
lost without a word (found by another check; 7 of 15 tries on Linux, none with this). What a person asks for
now keeps ZOOD from the asking (`ending::coming`), in both places it can end: our own look at the windows,
and the system's, which ends an app that has no window at all (`RunEvent::ExitRequested`).

**And what is asked for in the very instant ZOOD ends (2027-01-02, L208).** Another check lost one tool in 62
aimed tries. There were three moments, each made to happen on purpose: after ZOOD had looked and before it
ended, where a window already asked for was closed with it (a PDF 3 of 5 times); the same where the system
asks; and the last thousandths of a second, in which ZOOD still took what another start handed over and then
ended with it. Now everything is looked at once more as the end is settled (`ending::settle`), and what comes
after that starts ZOOD again with the same files (`ending::arrived`). Tried on the real app on Linux. The
Windows line (one look for a waiting message) compiles for Windows and was not run there. What is left on
Windows is the moment between two calls in the other copy, a few millionths of a second, in which it has
found ZOOD and not yet spoken.

**Chosen.** With the setting off, the bubble, the ring, and a phone connected to this computer end with
ZOOD, as they did where Ask ZOOD and Quick View were off. A Mac is as it was: an app stays there when its windows close.

## A setting changed just before ZOOD is ended by force is kept (2027-01-02, L178 of `docs/bugs/BUGS.md`)

The page's own storage is on the disk some seconds after a change, so the look chosen, or the recent files' new entry, a
second before ZOOD was ended from Task Manager or crashed was gone at the next start. What the page stores goes to the host
too, which writes it at once (`page-kept.json`, `kept_page.rs`, `state/keptBeside.ts`) and hands it to every page before
its code runs. Each write has a number that only grows, in both places: only what is newer than the storage's own number
is put back. Pictures of recent files over 64 KB are left to the storage, and a kept AI key is not handed over.

Tests: `keptBeside.test.ts`, `kept_page.rs`, `ended-by-force.spec.ts` (a next start with the storage as it was before).
On Linux only; ending the real app from Windows' Task Manager is still to be measured again.

## My details are kept as they are typed (2027-01-02, L162 and L196 of `docs/bugs/BUGS.md`)

Details typed in Settings without pressing Save were lost without a word. The first repair kept them when their page was
left or ZOOD was closed; the judge found two ways left, and one old fault beside them.

- **ZOOD closed with no document open lost them**, as on the first day: the host asked no window then. A window now tells
  the host while something typed is not in the store (`typing_report`, `quit.rs`), and the host asks it before it closes.
  They are also kept as they are typed, 300 ms after the last letter on the computer and at once in a browser
  (`typeWallet` in `ai/profile/walletState.ts`), so ending ZOOD by force loses no more than the last word. A browser asks
  before a page is loaded again in the same instant.
- **A profile, address, bank account or detail taken out by one click is gone at once**, now that everything is kept. A
  line with Undo puts it back where it was. At first only the last one, and only until the page was left; now everything
  taken out, one after the other, while ZOOD is open (`changeTakenOut`, never stored, emptied by Forget), and a profile
  with anything in it is asked about first (L221).
- **Each window held the details as it first read them**: what was saved in Settings was not known to Ask ZOOD's window,
  which then wrote its old copy back. A write now reads the store first and joins the two (`mergeWallet.ts`: what each
  changed since they were the same), and the host tells the other windows (`warraq://details-kept`). Where both changed
  the same box, the last one written stays. The signatures, the settings and the starred files already followed the other
  windows; the Memory is part of My details and had the same fault. 0.4.45 has it too, by its code.
- **After Forget in one window, a detail kept in another that had not heard of it** is the only one there (L206). Written
  whole, that window's copy brought the forgotten ones back. Only if the host's word is lost, a made-up case.
  The same where a new name had been typed after Forget: what the other window keeps goes to the new profile (L218).
  A second profile changed there comes back with the change alone, without its old name ("Me 2"), and the first has the
  interface's word again (L242).
- **An address, bank account or own detail added in each window**: both are kept now, where the later list was taken whole
  (L242, `mergeNameless`). One changed in both is joined box by box only while it is still the same one: the same number,
  or no more than one box of it changed. One box in common was enough at first, and a person's accounts all have one
  holder: a new account at Al Rajhi got the number of the old one at SNB. Where it cannot be told, both are kept: one
  account may then be there twice, never one made of two.
- **Another window's word arriving between two changes made here** took the second off the screen until the next change; it
  was in the store all along (found while mending L242).

Tests: `walletState.test.ts`, `mergeWallet.test.ts`, `wallet.spec.ts`, `quit-unsaved.spec.ts`, and the host's own in
`quit.rs`. Run on Linux, with a stand-in for the host in the browser tests; the built app was not run on Windows or a Mac.
The iPhone keeps every letter as it is typed already (read in its code).

## Redact: the glow of a redacted title goes with it (2027-01-02, L161 of `docs/bugs/BUGS.md`)

A title with a soft shadow or a glow, as web pages print them, is the letters and behind them a picture of the letters
blurred. A mark is fitted to letters, and the blur reaches past it, so a faint rim of the word stayed round the cleared
place. It could not be read, but it showed where the word had been and something of its shape.

- **The blur is followed past the mark** (`warraq-pdf/src/redaction/glow.rs`), at most 24 points and half the mark's
  height. The picture is taken as a landscape: what is bright beside the mark goes when nearly all of its hill is under
  the mark, so the cut runs in the valley between two words and the next word keeps its own glow.
- **A plain shape behind the word** (a button, a fading ground) is no glow and stays.
- On 1,152 drawn pages (Arabic and English fonts, soft and hard, one word or a line) 22 kept a rim before and
  none does now; the words beside lose what they lost before, no more.

Tests: `shadowed_titles.rs`, `glow.rs`, and a slow file in `hostile.rs`. Linux only; not seen in the app on a Mac or
Windows. Left: a title drawn twice over itself in one font (Cairo) keeps a few faint points.

## A file comes back where it was: tabs, page layout, Organize pages, Edit text (2027-01-02, L153 of `docs/bugs/BUGS.md`)

- **Coming back to a tab went to the top of its page.** A tab now keeps the place on the page with the page
  (`embed/placeOnPage.ts`, `DocTab.place`), and it is gone to once the page is laid out. The same page asked for twice on
  a slow computer was taken for reached before it was: every request is now gone to once (`home/pendingPage.ts`).
- **The page layout (one page, two pages, a book) was lost** on coming back to a tab and after a change to the file. It is
  set again before the zoom, which depends on it (`applyViewAgain` in `embed/embedSettings.ts`).
- **After a change in Organize pages or Edit text the file was shown from page 1**, and **Edit text chosen on page 41
  opened page 1**. The page that was open is read as the other engine is asked for, and gone to on the other side. In
  Organize pages nothing is scrolled to: a page asked for there is a page chosen, with Delete a key away. Two tests of
  `organize.spec.ts` expected page 1 after a change and now expect the page that was open.

Tests: `placeOnPage.test.ts`, `reader-basics.spec.ts` (two groups, some on a slowed computer). Run on Linux only. A start
of ZOOD with last time's tabs still opens each at the top of its page, as before.

## Edit text: a text made longer stays off the one under it, or it is said (2027-01-01, L109 of `docs/bugs/BUGS.md`)

More words in an item of a list, or a new item typed under it, were set in smaller letters and could still land on the
next item, and nobody was told. Of 216 texts made longer on the judge's pages 73 stood on the next one; 1 does now, and
there no size fits.

- **The sum was wrong.** Smaller letters leave their first row on its line, and it was counted as if it had moved up with
  them, so the answer was "it fits" in 62 of the 73 (`fit` in `warraq-pdf/src/ops.rs`). The row goes up now when the
  text needs it, never further than the letters got smaller.
- **In a list set close, the next item's first letters were taken for the text's own tails** and were no limit
  (`under` in `warraq-core/src/edit_view.rs`, `room.rs`).
- **Rows with air between them come closer first** (to 1.15 of the letters' size), so the letters stay larger.
- **When no size down to six tenths fits, it is said** in the yellow line above the pages (`edit.textOver`), until the
  text is made shorter or taken back. The iPhone said that the rest was "past the page"; it says the same now.

Tests: `edit_room.rs`, `ops.rs`, `edit-room.spec.ts`. What is under a text is never moved down to make room: that is
left to the person, as before. Run on Linux only; the iPhone's words were changed and not built.

**A table's cell ends at its line** (L128, same day). A line drawn within a third of the letters' size under the
words was taken for the tails of their letters, so a cell made four words or more longer was set on it or under it
and said to fit. A line that goes on past the words on both sides, whole, dashed or dotted, ends the room now
(`line_under` in `room.rs`); one under the words alone is still their underline. The letters get smaller instead, or
it is said that there is no room. Left: where two boxes of one column stand so close that Edit reads them as one
text, they are one text; and words in a coloured box with no line round it may still run on to the paper.

## Keys pressed on a busy computer are done in the order they were pressed (2027-01-01, L127 of `docs/bugs/BUGS.md`)

In "One page at a time" an arrow key now and then turned two pages or none on a busy computer. A key
pressed while its page is still on its way is kept (`embed/journeys.ts`) and was done by a timer once
the page was there. A busy computer hears the next key before a timer, so the order changed: Page
Down kept at the last page was done after Home, page 2 came up, and Arrow Down showed page 3. What
was kept is now done first when the next key, turn of the wheel or press comes (`doDue`).

Seen on Linux, Chromium: 8 random keys up to 25 ms apart, the processor slowed 4 times and the
machine busy: 9 of 57 runs ended on a wrong page before, 0 of 56 now. Tests, which fail without it:
`reader-basics.spec.ts` "keys pressed on a busy computer are done in the order they were pressed"
and one in `journeys.test.ts`. An arrow to the side, which EmbedPDF turns the page with, did not wait for
keys kept before it, and those were then lost (1 more of 57 runs): it waits behind them now (`afterOthers`), with a
test in both files. Built on G23's repair (e3cc579f). Not run on Windows or a Mac.

## Edit: lists, first lines and labels stay where they are when a word is corrected (2027-01-01, L61 of `docs/bugs/BUGS.md`)

One letter corrected in an item of a list moved its words against the number and its other rows to
the edge, because Edit set a text again with one blank between two words and every row from the
edge. In Arabic the bullet of a Word list, a letter of a symbol font, went to the wrong end of the
line. A paragraph lost the room its first line begins with and, if it was justified, its even edge;
"From: Jeddah Road" lost the column its answer stood in.

**What does it now.** `warraq-core/src/indents.rs` reads from the old rows where each began, which
words have a place of their own after a wide gap, and which words stood in one row; `Ruled`
(`warraq-text/src/paragraph.rs`) carries that to the new text, and `set_lines` sets it. Places are
in points, not in the size of the letters: they stay when the letters are made smaller to fit. A
row stays the row it was where its words nearly fit it. A bullet is drawn in its own font, though
the words beside it take another.

**An item that begins with the other language** (2027-01-02). «1. Outlook لا يعمل» and "3. شركة نور signs" moved away from their
number by the width of those words: the first letter read after the number stands at their far end. The nearest of them counts
now, and the same for the words after a label with room behind it. `first-words.pdf`, printed by Chrome.

**Tests.** `warraq-core/tests/edit_indents.rs` (9) over `tests/fixtures/edit/indents.pdf`, a page
in English and one in Arabic that LibreOffice made, and a Word and a Google Docs file of the
corpus; `apps/web/e2e/edit-lists.spec.ts` (2), where PDFium says where the letters are.

**Measured on Linux.** One letter corrected in 812 texts of 193 other files, before and after: 53
stay better in place. 13 counted as worse and were looked at: words of a text that was given
another font, or that broke elsewhere before too. In one of them two items with a number in a
drawn circle are read as one text, and the second number moves, as it did before.

**Known.** In the middle of a row a word may stand up to 5 points elsewhere when the text takes
another font, or from a program that measures blanks otherwise; the first two words of each row do
not. A centred text whose rows are nearly as wide as each other may still be set from its edge, as
before. An item made longer than the room under it has its letters made smaller, as any text.
Not run on Windows, a Mac or the iPhone.

## Outlined website text is set in Word as its letters are (2027-01-01, L120 of `docs/bugs/BUGS.md`)

A browser writes the edge of outlined letters (`-webkit-text-stroke`) over them, in a font of its own
with their font's name. Now and then the edge was read in the letter's place: one or two letters of a
word had its colour in Word, and since L110 were bold. Such edges are left out (`without_outlines` in
`line_looks.rs`). Of 2,400 pages of 924 PDFs three change, all three outlined. In a web font both the
letters and their edges are the browser's own, and nothing tells them apart: no letter is bold for it
there, and the colour can be the edge's, as before. Letters with an edge and no filling take no
colour in Word. Test: `edit_web_table.rs`. Run on Linux only; no result was opened in Word.

## Single figures in a row keep the spaces between them (2027-01-01, L107 of `docs/bugs/BUGS.md`)

"7 7 7" in an Arabic paragraph that Chrome prints in Cairo or Noto Naskh was read 777, and "1 1 1 1 1 1" in an English
one in some fonts. Chrome leaves those spaces out of the file and a space was found only where one gap is wider than the
next. Figures that stand exactly a space of the page apart have one between them now (`spaces_left_out` in
`warraq-text/src/extract.rs`), as on lines that draw some of their spaces. 451 PDFs of the tree read as before. Limit:
Noto Nastaliq's space is narrower than the least that counts as one. Linux only.

## Edit: a CV beside its side column, and underlines at one height (2027-01-01, L54 and L59 of `docs/bugs/BUGS.md`)

**L54.** In a CV with a side column a paragraph came apart into a text for each of its lines, so a longer correction of one
ran into the margin and the others made no room. Three causes, all measured:

- A line with nothing beside it in the other column counted as a line across the page, and the next one as another
  column's. It is its column's now when it fits between what stands beside the column (`edit_paragraphs`).
- Two columns at one line spacing look like a table without rules. A sentence that goes on through the "rows" of such a
  table, in lines that had no room for the next word, is one text (`runs_through` in `line_ends.rs`). A table whose rows
  are drawn keeps its cells whatever they say.
- What stands beside one line of a text ends the room of its other lines too: a narrow text lost its line ends when a
  correction beside it took another line.

The first repair (`f2ce4281`) was sent back: it took the sentences in a column of a table that draws nothing for one text, in
Arabic and, where cells begin with a small letter, in English, and correcting one wrote all the rows again as running
words. Two lines with something beside them at one height are two rows now (`stays_level`), unless a sentence ends in the
middle of one of them (`is_running`); and in a script without capitals only what stands beside a line says that it is full,
not how long the other lines are.

On 192 made-up pages (CVs, news, tables; 1,440 paragraphs) 258 were cut before and 126 are now: 64 on pages with no space
between the paragraphs, where both columns stand in step as a table's do, 48 in tables (the same as before), 14 in Arabic
CVs. That is the side it errs on: a cut paragraph is a nuisance, a table whose rows run together is wrong. On 600 tables of
chance sentences in one line each no more cells share a text than before the repair, but for three; on 300 more whose cells
run over several lines 632 do, and 610 did before (older: such a table is often not seen at all). Of 770 other PDFs 22
read differently, each better, seven of our own help guides among them, where a picture stands beside the text.

**L59.** An underline was lost when its words were moved to within a hair of the height of another underline, to the left of
it, and then corrected: the two were read as one long line, under nobody's words (`joined` in `line_looks.rs`). 16 of 704
tries before, none now.

Run on Linux only, in the engine and the web app. Known and left: a table whose first column stands less than about 1.6
letters' size from the next is read as running lines (older; 124 cells on the same pages).

## Column titles of several lines in a table without lines (2027-01-01, L108 of `docs/bugs/BUGS.md`)

An Excel sheet saved as PDF
without grid lines, or a Word table without borders. Its rows stand as close as the lines of a
title, so each line of the titles came out as a row of its own in Word and Excel: all 180 such
tables made with LibreOffice, all right now. `tables/titled.rs` tells titles from the rows under
them by what they hold (words over figures, or other letters) and how they stand (each line under
the last, all ending, beginning or centred at one height). The checker sent the first repair back:
a row of words whose name runs over two lines ("Water / pumps", "Closed", "Jeddah") was taken for
titles, and the row over it fell out of the table. A name alone is no row of titles now, nor is a
row under one in the same letters. The second was sent back too: of 1,320 new tables 14 that were
right were wrong, 11 of them with a name of two lines at the TOP of its row, as Word and web
pages set it, which fell apart where I had looked for Excel's names at the FOOT. What tells the
two: a name stands a hair nearer to the row it is of (`nearer_side` in `columns.rs`; Word's rows
are as close as its lines, or up to 0.3 of a point off). Then small letters, and where nothing
tells, the top. The name of a table and a note under its titles ran into them as well: not now.
Of 7,300 tables made for it (Word and Excel files printed by LibreOffice, pages printed by
Chrome, and the checkers' own) 2,324 were right in every row before, 3,787 now, and none that was
right is wrong. 961 pages of this repository's PDFs: the last repair changed none. Still wrong: a
title whose first or last line stands alone at the first column is taken for the table's name or
a part's; the title of a part set at the far end of the table can go into the last title; names at the foot of rows
exactly as close as lines, and in no small letters, go to the row over them, as before. Linux only; not
one sheet saved by Microsoft's Excel.

## The line over an Arabic table, and names that fill their column (2027-01-02, L169 and L209 of `docs/bugs/BUGS.md`)

Two faults of the same Excel sheets without grid lines, in PDF to Word and Excel.

**L169.** Where the first row's name has two lines, the line over the table ran into the column titles, or the titles and
some rows came out as plain lines. `part` in `tables/titled.rs` takes a line that stands alone for a part's title only
where the rows under it do not go on as the table's first rows do. 2 of the checker's 1,472 sheets, both right now.

**L209.** LibreOffice draws no blanks between Arabic words, so the room between two Arabic texts was never asked whether it
parts two columns. A name as wide as its column and the word beside it were one text, and one such row made one column of
two, or left no table at all. `with_filled_columns` (`tables/columns.rs`) asks the other rows: the room parts two cells
where it is wider than the room between words and two rows of three have a gap that begins or ends just there. A note
that runs over two columns is not cut (`a_note_over_two_columns_is_not_cut_at_a_blank`). The titles are found with the
same gaps, for they must be as many as the cells of the rows under them: two lines of titles were two rows.

Measured on 2,680 new tables (Excel and Word files printed by LibreOffice, pages printed by Chrome, the checker's makers
with other seeds): 1,814 whole before, 1,881 now (106 better), none worse. On 4,096 pages of 2,292 other PDFs nothing changed, so
few real files try the rule.

Known and left: names of two or three lines at the FOOT of their row can still come out as rows of their own (L210, with
another thread). Run on Linux only, with our own drawing; no sheet saved by Microsoft's Excel.

## A framed table of two rows keeps its rows apart (2027-01-01, L123 of `docs/bugs/BUGS.md`)

PDF to Word and Excel joined the two rows of a small table that has a shaded heading and one frame,
with no line between its rows: where no rule parts rows, `row_starts` (`tables/ruled.rs`) asks a
column of figures over three rows or more, and two rows, or rows of words alone, had nothing to go
by. `even_rows` is asked where that finds nothing: every line fills every column, all stand evenly,
and they take up the frame from end to end. What tells two rows from one row whose cells were broken
by hand, which look the same, is the order the letters were drawn in: programs write a cell whole
before the next one (`in_turn`). Where the order says neither, a column of figures, lines well apart
or room left where a line ends says that they are rows.

Measured: 80 pages made here with two to four rows in a frame, 15 right before and 80 now; 96 with
one row of wrapped or hand-broken cells, 93 before and now (the other three are Arabic and older);
48 tables in Word files printed by LibreOffice, 24 before and 48 now. The finder's four example
pages are right. Of 1,941 other PDFs, 4,619 pages, none changed, so few real files try the rule.
Tests in `tables/drawn.rs`: `a_framed_table_of_two_rows_keeps_them_apart`,
`a_framed_row_of_cells_of_two_lines_stays_one` and
`what_is_drawn_cell_by_cell_is_one_row_and_line_by_line_is_two`.

**Known.** A program that writes a page line by line and not cell by cell would have a row of
hand-broken cells parted. A table with a shaded heading and no frame is not helped. Run on Linux
only, with no file printed by Word itself; no result was opened in Word or Excel.

## Two Word tables in a frame each stay two (2027-01-01, L116 of `docs/bugs/BUGS.md`)

PDF to Word and Excel made one table of two that stand under each other in a Word "list" style: a
frame round each and a shaded title row. The sides of the frames stand a hair beside the sides of
the shading, and `merge_rules` (`tables.rs`) joined lines of one place on the page by asking only
where the next one begins, not where it ends: the first frame's side was joined to the second
table's title row, across the room between. Both ends are asked now.

Measured: 96 pages made here (0 right before, 96 now) and the finder's 64 (0 and 64, every cell
compared). Of 1,023 other PDFs, 2,414 pages, nine changed, eight for the
better: on four, three different tables in a row had come out as one, and are three now; the others
have the columns, the merged cells or the last row right. The ninth differs by a hair in a width. Tests:
`two_framed_tables_with_shaded_headings_stay_two` (`tables/drawn.rs`) and
`rules_in_one_line_are_one_where_they_meet_and_only_there`. Run on Linux only, with files from
LibreOffice and not from Word itself; no result was opened in Word or Excel.

## Pages asked for in the wrong file, and protected files with a page lost (2027-01-01, L63 and L69)

- A Library hit whose file had become shorter sent the next file opened to the hit's page. The page
  is now asked for in the file it belongs to, and only if that file has it (`openFile` in
  `state/AppContext.tsx`). The same made a page named in an AI answer about the open documents come
  up at the page its tab had been left at: the page now goes with the tab (`activateTab(key, page)`).
  Tests: `home.spec.ts`, `ai-chat.spec.ts`.
- A protected file whose streams have lost their length lost a page now and then: the last byte of
  protected data can look like half a line end, and went with it. Data protected with AES is whole
  blocks of 16 bytes, and that tells which it is (`warraq-pdf/src/mend.rs`). Files protected the old
  way (RC4) have no blocks and are read as before: there a lost last byte costs that byte alone.
  Test: `damaged_pages.rs`.
- **Two faults in files with a wrong index** (L66, L67; made-up files only, none from a person yet).
  A stream with no end written took in the object after it, a page, so deleting page 2 took two
  (`Ends::data` in `mend.rs` ends it where PDFium does). And a change saved to such a file was not
  on the screen when it also held a text left open: our index led back to the wrong one. It is now
  saved with a whole index of its own (`add_what_stands` in `incremental.rs`). Seen with PDFium on
  60 and 127 damaged files; 862 saves of 788 sound ones are byte for byte as before.
- **A page that read otherwise than it looks** (L125; made-up files only). Content whose length is
  wrong and that holds the word `endobj` or `endstream` itself: PDFium ends it at the first, so the
  screen ends there, and the text read, Extract, Flatten and PDF/A went on past it. Both readers of
  the engine stop there now (`recover_stream_length` in `vendor/lopdf`, `first_end` in
  `vendor/hayro-syntax`; the rule is the one of `Ends::data`). Asked of PDFium: 23 of the checker's
  50 files differed and none does now; of 3,000 made at random 545, and 1. Of 6,000 three differ
  still, whose content also says `9 0 obj`, as if an object began there. All 335 PDFs of this
  repository that were asked read as before. Beside it, in a file with a password, a wrong
  length lost the last byte of what was protected when it looked like a line end (7 pieces of 2,000
  could not be opened): kept now, as L69 did where the length was missing.
- Run on Linux only.

## Changing tabs: the page box and the top of a file (2027-01-01, G23 of `docs/bugs/BUGS.md`)

- Page Down and another tab clicked at once, while the pages were still gliding: the other file's
  page box went on saying the first one's page (11 for a file of one page). EmbedPDF says the page
  of the file just left once more after the other has taken its place; `watch` in
  `embed/embedControl.ts` now listens to the file on screen only, and nothing it says is taken for
  the file coming until the view has loaded that (`comingRef` in `state/AppContext.tsx`).
- A file left at its top stood a quarter of a page down each time its tab was come back to: only a
  file opened for the first time was put at its start after its zoom (`holdStart` in
  `EmbedViewer.tsx`). One come back to is now too, unless it has a page to go to, or the person has
  moved its pages already (`movedSince` in `embed/readingKeys.ts`).
- The wheel turned in the first half second of a file on screen could be lost: EmbedPDF moves the
  view for its opening zoom to a place worked out a moment before (4 of 18 tries without these
  repairs). Such a turn is kept until the pages have their size, a fifth of a second at most on a
  fast computer, and then made (`keepWheelWhileSettling` in `embed/embedControl.ts`).
- A tab clicked with the mouse kept the keyboard: Page Down and Space did nothing for the pages until
  they were clicked. It lets go of it now (`TabBar.tsx`); a tab chosen by key keeps it.
- G23's other half, the turn gone on coming back: Page Down glides, and a tab clicked within a tenth
  of a second of it was left with the page the glide started from (every time in the continuous
  layout). Leaving a tab waits for the glide, half a second at most and only after such a key
  (`glided` in `embed/readingKeys.ts`), and the page is noted when the other file takes its place.

Tests: `reader-basics.spec.ts`, the last six. Run on Linux only.

## Brackets that go over the end of a line are read as they stand (2027-01-01)

"31) the party (Windows", a line with the end of one phrase in brackets and the start of another, was
read with both signs turned round: "31( the party )Windows". In English and in Arabic, and so in copy,
Find, Edit and every export. A sign that closes before one that opens is now a pair drawn the wrong
way round only where neither holds a word of its own (`pairs_of` in `warraq-text/src/extract.rs`).
Linux only.

## Dates and phone numbers of an Arabic page are seen the right way round in Word (2027-01-02, second half of L129 in `docs/bugs/BUGS.md`)

"14-05-2026" in an Arabic sentence came out as "2026-05-14" in the Word file made from the page, and a telephone
number with its last figures first; in PowerPoint, a web page, Markdown and Excel cells with words too.

- **Cause.** ZOOD reads such a number as it is seen. Other programs lay the text out anew, and after an Arabic word no
  hyphen and no blank holds digits together (UAX #9).
- **Repair.** The text stays as people see and search it. The engine says which numbers stand from the left
  (`from_the_left.rs`; `numbers` in `export.lines`), and every writer but plain text puts the sign U+200E, which is not
  seen, before such a number, and U+200F after it only where a figure or a Latin word follows (`export/numbers.ts`). In
  Word the number is a run of its own without `<w:rtl/>`.
- **Limits.** An Excel cell that holds nothing but a number is as it was. Where a file holds one and the same sentence
  twice, with its number set each way round, Excel leaves both as they were.
- **The iPhone** writes Word files with its own code (`DocxWriter.swift`, `DocxLayout.swift`): not repaired there.
- **Tried** on Linux: seven PDFs made into Word, PowerPoint and web pages, opened in LibreOffice, every number compared
  with the page. Real Word is not here: that it does the same is the standard's rule (ISO/IEC 29500-1, 17.3.2.30). Tests:
  `export/numbers.test.ts`, `mixed_lines.rs`, `e2e/export.spec.ts`.

## A heading over a table stays as it was when a cell is corrected (2027-01-01, L44 of `docs/bugs/BUGS.md`)

Correcting the first cell of a table without rules could set the heading over it anew, in another
face. Two causes, both repaired:

- Chrome prints a variable font (Cairo, Noto Naskh Arabic, Inter) as letters the page draws
  itself. ZOOD did not ask such letters their size, weight and colour, so a heading and the cell
  under it looked the same (`warraq-render/src/looks.rs`, `warraq-pdf/src/face.rs`). Word and
  PowerPoint get the true size, colour and bold of these texts now too.
- A heading that stands closer to a table than the rows do to each other was read as part of the
  first row, and was in its cell in Word and Excel, in every font (`part_headings` in
  `tables/wraps.rs`). A column's title of two lines stays whole; a related fault left its first
  line out of a table that came after another one (`tables/columns.rs`).

Tried on 264 made-up pages (a heading in a cell on 96 of them before, on none now) and on all 324 PDFs in the tree,
before and after. Tests: `edit_lines.rs`, `tool_create.rs`; pages:
`tests/fixtures/edit/make_headings_over_tables.cjs`.

Limits: where Chrome thickens a font that has no bold of its own, the file does not say that it is
bold, and ZOOD cannot either. A heading set just as the cells are, one cell's line spacing above
them, is read as the first line of a title of two lines. Run on Linux only.

## Version 1.0, put together in one place (2026-12-31, draft pull request 165)

The owner wants one final version, 1.0, with every known fault fixed and checked. Each fix was made
on its own branch on top of #149; this branch joins them, one at a time, and only at a commit the
bug list (`docs/bugs/BUGS.md`, #153) records as passed. The pull request's text says what is in, what
waits and why, and what was joined by hand. Nothing is released or merged into `app` from here.

- **The base is `app`, not #149's branch,** although the work stands on #149 at `3ff0143b`: that
  branch moved on with work that has not passed, it then conflicted, and GitHub starts no checks on
  a pull request that conflicts.
- **The quick tools (#162)** put every chosen file, page and picture in what they make, or say what
  they left out: more than 500 files, Accessibility past 2,000 pages, a saved page list, the number
  boxes. Quick Convert to PDF says the same things as the Create panel.
- **Damaged files (#172 and the one after it):** the engine reads a badly written file as the screen
  does (`warraq-pdf/src/mend.rs`): content with no length, dropped objects, an index that names the
  wrong places, odd contents lists and page sizes. Before, tools gave blank or empty files or took
  the wrong page. A damaged JPEG or fax scan is named when it is made into a PDF
  (`warraq-pdf/src/jpeg.rs`), except in uncompressed scans, BMP and lossy WebP, where nothing in the
  file shows it. Pictures may have 72 million pixels. Its tests ran on Linux
  only; on Windows and a Mac the app builds with it and opens and saves a file (GitHub, `9444b4c9`). A file
  kept inside a damaged one (in a stream or a string) is never read as part of it: objects are read
  whole, as PDFium does. `lopdf` is now a patched copy (`packages/core/vendor/lopdf`), as hayro is:
  a 2 MB file made to waste time took up to a minute to open, and takes under a tenth of a second.
  How badly made containers end is PDFium's own reading, its odd turns too (`Words` in `mend.rs`):
  12,000 random ones gave the pages the screen shows. Where the screen takes page 2 from inside such
  a container, the tools do as well, so that they work on the page that was seen.
- **Pages dragged onto another tab (L53)** arrive whatever is done next: showing or closing a tab,
  opening a file and Quit wait for them (`pageCopies` in `state/AppContext.tsx`). Before, the tab
  clicked at once had no new pages and the copy was given up. On a long file the click waits until
  they are there. Linux, web build.
- **Titles with a soft shadow (L65):** Chrome writes a shadow as a second copy of the words, and
  they were read, searched and exported as "AAnnnnuuaall". `warraq-text/src/copies.rs` finds the
  copies and every reading leaves them out; Find and redact takes them away with the word. Copying
  one English title by itself goes through it too (`view.text` says `twice`, `embedText.ts`). Two
  words drawn exactly over one another in one font count as one word. Tried on Linux only.
  What stands alone between such words (a space or a figure between numbers, a letter's dots) is
  left out when it is moved as the copies beside it are (`left_behind`): "055 555 5555" kept two
  spaces, and Find and redact passed over it. `shadowed-numbers.pdf` has nine looks in three fonts.
- **Where a redaction's black box lands (L71):** on a page that leaves its own scale open at its
  end, as Chrome's do, the engine painted the box beside the words it took out (iPhone and batch;
  the computer's panel used PDFium until L76). The page is settled before the box is painted, and a `Q` too
  many no longer undoes the page's own scale, as in PDFium. Not tried on an iPhone.
- **A Library file saved again by another program (L79):** a browser then refuses to read the copy it
  was handed, so its search result neither opened it nor asked for it. Each press now tries the file
  first and asks again when it cannot be read (`inHand` in `library/sources.ts`). Linux, web build.
- **Word and PowerPoint from a file with a wrong index (L75):** each page came as a picture with its
  words in it and the live words hidden over it, since the damaged files were mended. The picture
  is now drawn from the copy without its words (`open_renderer`).
- **A Library result on the desktop opened an old copy:** a file added in this session was opened
  from the copy in memory, so pages deleted and saved came back in the tab, and the next Save would
  have written them over the work. A file with a path is now read from it each time
  (`library-desktop.spec.ts`, with a stand-in host on Linux; not tried on Windows or a Mac).
- **iPhone and iPad builds come from this branch only:** #154 and #159 alone carry an engine that
  can blank a page after a text edit.
- **Before a release,** `scripts/ci/model-addresses.mjs` asks for every model and voice the app
  downloads: from 2026-11-21 their maker had replaced several, and setting up a voice failed.
  `scripts/ios/testflight.sh` stops without Google Drive's sign-in and reads the archive before it
  uploads it. Its check was tried on made-up archives on Linux; the script itself needs a Mac.
- **Known and waiting:** the pull request's table of what is not in, and the open rows of the bug
  list.
- **Pages open at the window's width now (#163), so larger:** a browser test that presses near a
  page's foot shows the whole page first (`showWholePage`); one that counts tabs names the strip of
  open documents, as the comments' panel has tabs too.
- **After every join** run the types of `packages/ui` and of `apps/web` (its browser tests are
  typed too: a joined spec once did not compile), then the unit tests.
- **A browser test that waited for a file window now and then never got it (L102):** the test tool
  stopped listening between two windows, and the browser cancelled the second; the app had asked for
  it every time. `stayLocal` in `apps/web/e2e/helpers.ts` listens all through a test now.
- **Escape in the viewer's Print window (L46) was still lost now and then:** seen once on GitHub with
  ninety-four pieces in, and being repaired.
- **A build of 2 January had no Mac:** GitHub dropped both Mac jobs of `6f785859` after an hour in its
  queue ("capacity constraints"), which reads as "cancelled" and is no failure of ours. In it
  `organize.spec.ts` ("extracting chosen pages") waited two minutes for the Edit card to stand still,
  before any page was taken out. 270 tries here did not repeat it; if it comes back, look at the app.
- **Tried, and where:** the pull request's table. Linux and GitHub's machines only; nobody has used
  this version on a real Windows PC, Mac or phone yet.

## Words over a form's blanks, and underlined words set down on a line (2027-01-01)

- **A field to write on** (row L93). A form's field is a row of underlined spaces, underscores, dots
  or dashes, and what is filled in is drawn on top. Letters and blanks of a line were put in order by
  place alone, so "Sara Al Ali" was read "__S_a__ra__ A__l" and 0551234567 from its other end: search,
  Redact, copy and Word missed or garbled it. A blank in a row of three or more is left out now when
  the letters on both sides of it were drawn before the row, or both after it
  (`drop_blanks_under_letters` in `warraq-text/src/extract.rs`); what shows of the line stays, and one
  between what was drawn before and after stays a gap between two words. On the judge's 390 filled
  forms all 3,000 values are read, 456 before. Of 375 PDFs four read differently: 190 words of a UN
  document that were broken in two are whole. "Whole word" in search looks past the line.
- **In Edit what is filled in is a text of its own** (rows L93 and L121). A name corrected on a line of
  underscores, dots or dashes took the line with it: the label, the line and the field below were set
  again in the font of the correction, with no line under the name and an end that came too soon.
  Words written over such a row are told from it by what draws them (`filled_in.rs` in
  `warraq-core`), and are corrected, moved or deleted alone. A longer one runs on over the rest of its
  line in its own size, and over large dots too (Amiri's stopped it, and it came back in small print).
  On the judge's filled forms all 1,800 values on such lines were corrected one by one: each alone,
  and nothing else on the page changed. 375 sample PDFs read in Edit as before. Words drawn in one
  piece with their label stay one text with it, and a value on underlined spaces is corrected with
  its label, whose line stays whole as it did.
- **A vowel sign that leans out of its word** (row L114): the tanween of «كِتَابٍ» stands a thirtieth of
  its size past the word, was taken for the next one's, and stayed in the file when the word was
  redacted on the computer. A sign has the place of the letter it is drawn for now
  (`signs_with_their_letters` in `warraq-core/src/lib.rs`). Of 6,078 marks on 75 files 7 changed.
- **A sign between a letter that goes and one that stays** (row L132): «كِتَابَ» redacted inside
  «الْكِتَابَ» took the sukun of the ل too. The engine asks the page's drawing whose such a sign is now
  (`signs_on` in `tools/redact.rs`, `goes` in `redaction/walk.rs`), only when it meets one. A sign that
  is not plainly the staying letter's still goes: none of a redacted word is left behind.
- **Left:** an English label beside an Arabic value on a right-to-left form ("Name: سارة") still reads
  in the wrong order (row L78's work). A number in such a form grows towards its label and wraps
  when it meets it.
- **Underlined words set down on a line that is there** (row L84), a form's or another word's, and
  then corrected lost their own line. Lines that lie over each other are told apart now by where
  their pieces begin and end (`strands` in `line_looks.rs`). A short line that lies wholly under the
  words still counts as theirs. It stands on L59's repair.
- Tried on Linux only, not on Windows, a Mac or an iPhone.

## Apply redactions goes through our own engine everywhere (2027-01-01, L68 and L76)

Until now there were two redactions: the engine's own (iPhone, iPad, several files at once) and
PDFium's in the page view (computer, web). PDFium writes a redacted page again from what it
understood of it. Measured: one letter redacted on a page from InDesign turned the blue page black,
titles with running colours went flat, and words in soft masks, comments, form fields and the file's
private notes stayed in the file where another program reads them.

- **Apply now asks the engine** (`redact.applyWaiting`), from the panel's button and from the one
  beside a mark. The marks wait in the file as `/Redact` annotations, so the engine applies the
  file's own; Acrobat's too. What comes back replaces the document in both holders, and the view
  returns to where it was (`embed/samePlace.ts`).
- **A mark drawn by hand takes every letter it touches,** as before; one put over found words takes
  only those words.
- **The engine now also clears** soft masks, patterns and graphics states (`redaction/walk.rs`).
- **No copy stays behind the page's tags:** a tagged file points at its forms, and kept the old one
  with the words (`forget_originals` in `redaction/mod.rs`).
- **Nor in a list that other pages share:** many programs give every page one list of pictures, and the
  redacted page's old picture stayed there, whole (`redaction/drawn.rs`).
- **The colour behind words stays:** a word redacted in a dark table heading took the cell's colour with
  it, and the white word beside it could not be seen. A plain shape now stays, cut off at the mark only
  where the mark hides its end, as a bar's in a chart (`redaction/shapes.rs`). So do an arrow, a ribbon
  and a frame behind words; what turns under the mark is drawn straight there.
- **A picture used as a background** (a tiling pattern, as browsers print one) loses what the marks cover,
  but not when a repeat of it is seen whole elsewhere: one cell draws every repeat, and the page's
  background would be full of holes (`redaction/patterns.rs`, row L91).
- **A comment or a filled field goes only when it lies under a mark** (`drop_annotations_over`), and a
  banner says how many went (`redact/TookTooNotice.tsx`). One the word only touches stays.
- **It cannot be undone,** as before, and the earlier steps of Undo go with it: they hold the words.
- **Tried on Linux only,** by clicking in the web app (`e2e/redact-apply.spec.ts`).

## A scanned page turned by a quarter, and damaged scans, no longer end ZOOD's engine (2027-01-01, L98 and L99)

Measured on Linux, in the engine and in the web app; not tried on a Mac, on Windows or on a phone.

- **Turned by 90 or 270 degrees**, a page whose picture is JPEG 2000 (many scanners' PDFs) ended the engine
  for the whole document. The picture was asked for in a size of nothing, and the size was divided by. The
  size it is really drawn in is worked out now (`vendor/hayro-interpret/ZOOD-PATCHES.md`, 14). The same
  reckoning drew a picture cut by the page's corner blurred.
- **After one such crash later pages came out blank**, in every file, until ZOOD was opened again: what the
  page before had counted was never taken back. Each page begins afresh (patch 15 there).
- **Damaged JPEG 2000 pictures**: about 1 in 800 (104 of 82,600 made by changing bytes) ended the engine too,
  by a tile that says it lies outside the picture. None of 81,700 does now. The reader is a patched copy for it
  (`vendor/hayro-jpeg2000`).
- Tests: `warraq-core/tests/turned_pictures.rs`, one in `warraq-render`, `e2e/turned-scan.spec.ts`.

## Redact: the rarer places that said a word again (2027-01-01)

The judge's second twenty kinds of page; 14 kept the word, none does now.

- **A tag that held the word** keeps only what it is and where it stands. All else goes, the same from the tags
  above it: how it is spoken, a file beside it (LaTeX can keep a formula's words there), what only its program
  knows. Of its attributes, and its class's, what is numbers and names stays, and what is words goes. Other tags of that class lose
  those words too.
- **The page** loses settings, drawn letters (Type 3 fonts) and named properties with words that nothing on it
  uses, the names of its parts to measure in, its files, and words under keys the rules do not know. The lists of
  a form that was cut are cleaned the same way.

**Measured:** 4 tests, all failing before; of the judge's 81 pages with the word under the mark or among the page's
leftovers none keeps it; its 68 pages that draw in odd ways lose nothing (Poppler and PDFium); 728 redactions in real and
test files come out the same. **Limits:** a file that a tag named and the list of attachments names too stays an
attachment; another page that shares a list still names what this one dropped.

## Redact: told when a bookmark, the title or the author still says the words (2027-01-01)

A heading was blacked out and the list of bookmarks still had it, as the document's title may; they are no
part of a page, so Apply leaves them, and nobody was told. Now both Apply steps count them
(`tools/still_said.rs`, `bookmarksSaying` and `propertiesSaying` in `API.md`), and the notice after Apply says
so and where to take them out: Remove hidden information. It goes when they were. Words are compared as Find
compares them, whole words; a word covered in part counts whole; one letter alone is not looked for.

**Measured:** of 1,215 redactions of a whole line in real and test files it spoke 24 times, each time rightly;
the same 728 redactions as below answer alike, in about a tenth more time. **Not run:** Windows, Mac, iPhone; the
iPhone's three lines in its summary after Apply are written and not built. **Not told of:** the names of attached
files and layers, web addresses, and a picture of words (a scan with no text read from it).

## Redact: what says the word a second time, and what two drawings share (2027-01-01, after L126)

After L126 the redaction code was read for other places where a word could stay in the file under the
black box, with a small page for each (`redaction/leak_tests.rs`). Thirteen of the sixteen places
did, and no longer do:

- **Said again beside the word** (`/ActualText`, `/Alt`, `/E`), where that stood in a list of the
  page's resources (written there, or an object of its own), or round a colour seen through a mask of
  words, a box painted with words, a picture in the content, or a word drawn as shapes.
- **Said in the structure** of a tagged file, where an element is written within the one above it, and
  of a link, comment or field that was taken out.
- **In the tags, besides** (found by the judge's 71 pages): an element's `/ID`, with the tree of all
  names and the cells that name it as their heading; a table's `/Summary`; `/UserProperties`.
- **What the page keeps and never shows:** forms, pictures and patterns in its list that nothing on it
  draws, its `/Metadata`, its script (`/AA`). Where pages share one list, another page's still names them.
- **An XFA form** holds its words and what was filled in a second time. Any redaction takes the XFA
  part out; the plain form beside it stays.
- **Not found under the mark:** a form that takes its stretch, its rise or its line spacing from the
  page that draws it; a form whose `/Subtype` or `/Matrix` is kept in another object; a mask
  that draws by the names of whatever sets it, looked at once for two of them.

**Clean as they were:** a form on two pages redacted on both, a form that draws by the page's names,
and what the structure says of a word, each element an object of its own.

**Limits.** PDFium does not give a form the page's stretch and rise, as the rules and our own engine do:
a mark drawn by hand over such words on a computer is over another place. None of 400 files has
such a form. A mask with no list of names, which the page and a form both set for different drawings,
leaves the form's drawing in the file, drawn nowhere. Bookmarks, the title and attachments are not
under a mark, and Redact leaves them: a bookmark with the same words still says them.

**Measured:** 728 redactions in real files and test files, before and after: the same picture and
the same words left on every page; 18 files came out smaller, by an XFA part or by what nothing drew. Of the judge's 52 pages with the word
under the mark none keeps it (6 before), and of 9 with it among the page's leftovers none (4 before). The computer, the web, several
files at once and the iPhone all redact here. Run on Linux only.

## Redact: pictures of a few large points, and one mask used twice (2027-01-01, L119 and L92 of `docs/bugs/BUGS.md`)

A picture of one point, stretched over a large piece of the page, is how some programs paint a
plain colour. Redact blanked the whole point wherever the mark touched it, so the colour beside the
black box turned black; through a mask set in the page it took everything painted there along.

**What it does now.** A point stays when it is really seen beside the marks: the walk
(`redaction/walk.rs`) passes on the box a picture can be seen in, and `redaction/samples.rs` looks
there. A point that is under the mark, or is seen only where the clip or a pattern's edge has cut it
off, goes as before. For a picture inside a soft mask it is not known what is later painted
through the mask, so it is taken to be seen wherever its surroundings are.

**Found on the way:** a mask that the page and a pattern both use was looked at once, with the
page's marks, and a word the pattern drew through it stayed in the file under the black box. Each
pattern now looks for itself.

**Tests.** `redact_pictures.rs`, `hostile.rs`, `redaction/pattern_tests.rs`, `redaction/tests.rs`. Run
on Linux only; not tried on Windows, a Mac or an iPhone.

## Find and redact: the word that was asked for, whole, and nothing else (2027-01-01, pull request 176)

Row L56 and what was found around it. All of it was measured on the Arabic files in `tests/corpus`,
with the engine built for the web, on Linux.

- **A page turned by 90 or 270 degrees.** Its words were measured along the page's own x instead of
  along their line, wherever a letter stands for an `/ActualText` (Chrome's Arabic) or is a drawing
  (Type 3). Search and Redact put their boxes up to 14 points beside the word, and some words were
  cut in two and not found. A page now answers the same whichever way it is turned
  (`warraq-core/tests/turned_pages.rs`).
- **The first letter stayed.** Chrome writes variable fonts such as Cairo as drawings, and the box
  round such a letter was as wide as its ink, so a redaction could leave a thin ا behind. The font's
  own widths are used now.
- **The dots stayed, on iPhone and iPad.** Their redaction is the engine's own (`redact.apply`).
  Programs that draw a letter and its dots apart draw the dots first as often as last; a dot now
  goes with its letter (`goes` in `redaction/walk.rs`) and the line above keeps its own.
- **Letters of other words went along, in the computer app.** There the page view did the redacting until
  L76, and it took every letter its box touches: in lines set close together (Google Docs, Word) the ي or
  ن of the line above, and the ل of «الفاتورة» with «فاتورة». A mark is now fitted to what the letters
  paint (`Inks::fit` in `tools/redact.rs`): it holds all of its word, vowel signs under the line and
  the climbing words of Nastaliq too, and keeps off the letters beside it. Of 256 words tried one by
  one, 36 took something else along before and 6 do now, where letters stand inside each other (Urdu,
  and two lines that overlap): there the word goes and its neighbour with it. None of a word stays.
  A mark drawn by hand, a slanted line and a scan's invisible text are as they were. (Slanted lines: mended 2027-01-02, L173.)
- **A name without its ال, in Amiri** (row L73, a judge's find). Amiri draws the ح of «الحداد» under
  the ل, so the mark for «حداد» was drawn in off it and the letter stayed. A letter is now known by
  its place in the line (`LetterInk` in `warraq-core/src/lib.rs`); where the two cannot be told apart
  by a box, the ل goes too.
- **Pictures under a mark, on iPhone and iPad and in the batch tool** (`redaction/samples.rs`,
  `pixels.rs`). A photo in printing inks turned the page black; fax, JBIG2 and JPEG 2000 scans and
  large plans left the page whole; pictures packed in two ways came back garbled; a small scan grew
  eightfold. All are painted out in place now, and nothing outside the mark moves, but for lossy
  scans, which are packed again at high quality when the exact copy would be over twice the size.
  A picture that cannot be read at all still goes whole. Tests: `redact_pictures.rs`; 21,000 damaged
  pictures were tried with no crash. Tried on Linux only, not in the iPhone app.
- **Also:** a ticked box whose two pictures are listed in an object of their own is drawn ticked
  (row L57, in the reader we carry, `vendor/hayro-syntax`).
- **A box whose pictures stand behind two references** (an object that only names another; no program
  we know writes one) showed its tick on the page and printed without it. Ours follows both for the
  pictures now, and one for everything else, as the page view does (row L58).

## Quick Combine says of each file what is true of it (2027-01-01, L27 and L45 of `docs/bugs/BUGS.md`)

Combine makes one file of all it is given, so one file that does not open stops them all. The quick
window then said the same of each: a plain file was called protected beside one that is, and a good
one "not a PDF" beside a damaged one.

- **When the engine refuses, each file is tried by itself** (`notCombined` in `quick/runQuick.ts`).
  The protected one says so, the others wait. With a damaged file among them no password is asked
  for, and the good ones say that another file could not be opened.
- **A password typed for one file combines all of them again** (`takenAgain`), in the window, and
  from the ring and the drop panel, which open that window. With the protected file alone the result
  would lack every other file, and say "done".
- **Two files with a password each** are combined once both were typed: the passwords given in the
  window are kept until it closes, in memory only.
- **No file is given a password it does not ask for (L50).** A PDF that only limits printing or
  copying opens for everybody, and refused the password typed for the file beside it: nothing was
  combined. Each file is tried without one first (`passwordsOf`), as the other quick tools do.
- **The engine's own line ("E_PASSWORD: …") is no longer shown on hover**, in the quick window, Batch
  and the Library. It is in the log.
- **Tried:** `e2e/quick-combine.spec.ts` in a browser on Linux, with the real engine and a stand-in
  for the desktop (`e2e/quickWindow.ts`, which opens the ring and the drop panel too now). Not tried:
  the installed app on Windows or a Mac, and a real drag onto the ring.

## Prepare form: Undo takes back everything, and no words in the browser's language (2026-12-31, pull request 160)

Found while fixing Undo of a field's name, each proven on a form someone else made
(`tests/fixtures/forms/own-fields.pdf`) and fixed with a test that fails before it.

- **A deleted field is gone.** Only its box used to go: its name, answer and calculation stayed in
  the saved file. PDFium cannot take a field out of a form, nor put one back as it was, so the page
  view only marks what was done on the box itself (`/ZoodField`, `vite/embedPatches.ts`) and the
  engine carries it out as the file leaves the view (`warraq-pdf/src/forms/settle.rs`). Undo takes
  the mark off: the saved file is then the opened one, byte for byte. (A save adds to
  the opened bytes, as always, so a reader of raw bytes still finds the old field in the first part;
  Remove hidden information is the tool for that.)
- **Linking two fields works for any two of a kind,** the file's own too, asks in the app's own
  window, and is undone by one Undo (`packages/ui/src/forms/fieldNames.ts`). Ticks that stand for
  different answers, buttons that stand for the same one, and a field inside a group of the file are
  refused in words.
- **One Undo for one change.** A change to a radio button made a second step for the buttons beside
  it, so Undo of moving one did nothing. The limit of letters and the first choice of a question
  could not be taken back at all.
- **Moving a drop-down keeps what its options stand for** ("S" for "Small"); where options are
  changed, `rebase.rs` puts back the ones whose words the file had.
- **A drawn field is printed** by readers that go by the Print flag, Acrobat among them.
- **The browser's own words are gone:** file buttons in Digital signature, the Library's dates, the
  small warnings over a required field or a number out of range. `core/browserWords.test.ts` keeps
  them out.
- **Three small ones the judge of the earlier batch added** (rows L28, L29, L30): a paper-only box
  whose flags the file writes elsewhere was printed nowhere, and a page with a flag written oddly
  lost its words: every reader of an annotation's flags now asks `annotation_flags` (`marked.rs`),
  which reads them as the renderer and PDFium do (`tests/drawn_states.rs`, `e2e/print.spec.ts`).
  Prepare form's five tools, and the small bar over the page in the Workbench look, showed nothing
  as on: every panel's tools are now drawn by `tools/ToolActions.tsx` (`e2e/one-tool-on.spec.ts`).
  A field renamed and then deleted comes back with Undo under its new name.
- **What the judges found after that** (rows L19, L37, L38, L39), fixed the same night: Undo of the
  first choice in a question worked only for its first button, and not at all in a drop-down. Two
  fields that shared a name in the file became one at Save after a rename that had been undone. A
  mark like ours that came with a file hid its field and lost it at the next save: each run of the
  page view now signs its marks, and the engine compares with the file as it was opened
  (`forms.fix_appearances` takes `view`). The box for the most characters spoke English in Arabic.
  All in `e2e/form-undo.spec.ts`, `e2e/browser-words.spec.ts`, `settle.rs` and `drawn_states.rs`.
  Undo pressed while an answer, a new name or a link was still being written took back the step
  before it (row L42, and the same for ticks and choices on a slow computer): `stepInView` in
  `AppContext.tsx` now waits for the view to have written, as Save does.
  In a file over 150 MB, which is saved without that comparison, a mark that came with it is
  still taken for ours.
- **A new name draws nothing again** (row L49): giving a field a name drew every box of it again, in
  PDFium's way, and Undo with it; a tick that shared the name lost the form's own cross for a check
  mark. Only boxes whose answer is another are drawn now (`write` in `forms/fieldNames.ts`), and a
  name taken back saves the very file that was opened.
- **A reference to a reference says nothing** (row L37, sent back once): the drawing engine read an
  object that is only `18 0 R` as the number 18, so a box whose flags stood behind two references
  was hidden by the number of an object. Mended where every object is read (`is_reference` in the
  vendored hayro-syntax), not in the flags alone. `marked.rs` followed both references for a box's
  picture, which the drawing does not, and the page lost its words: it now stops at one too.
- **A key that was lost** (GitHub's full run of 2027-01-01: the Print window stayed open after
  Escape, once in 917 tests). EmbedPDF's windows and menus were on the screen for up to 50 ms
  before they listened for Escape, and a key in between was lost. Two patches in `embedPatches.ts`;
  the test in `e2e/mark-keys.spec.ts` presses in that very moment and fails every time without
  them. It was not the whole of it: GitHub's run of 08:00 UTC that day stayed open once more, and
  slowed down here one press in five to ten did. The menu Print was chosen in was still closing and
  heard the key first; that drew the window again, which took its listener off and put it on anew
  between the two, and missed the key. Windows and menus listen once now, for as long as they are
  there. 250 presses in a row closed it; the second test in `mark-keys.spec.ts` fails every time
  without this. Chromium on Linux only.
- **For whoever runs the tests:** tools, form-fill and prepare-form saved under one file name, so
  side by side one read another's file (seen as "redacted words still there"). Each has its own now.
- **Not done:** while options are being changed the page view answers with an option's words rather
  than its stored value, so a calculation that reads it is right again only once the file is
  handed to the next tool. A field that belongs to a group in the file cannot be linked to one outside it.
- **Tried, and where:** the Linux web build only. Not in Acrobat, and not on Windows, a Mac or a phone.

## Ask ZOOD: stop means stop, and a tick means done (2026-12-31, draft pull request 168 onto 165)

The break-test of the day found that Ask ZOOD pasted a reply after Esc, ticked things it had not
done, took everyday requests for settings, and froze the AI model's download bar. All of it is
fixed, each with a test that fails on the commit before its fix.

- **Stop.** In the island only `act()` asks the host to do something, and never for a request that
  has gone. What the host has already begun (a paste, typing, a click, a tidy, a file tool) looks
  before each press (`ask/still.rs`, `ask/hands.rs`). `e2e/ask-stop.mjs` presses Esc at every
  step of each kind of request.
- **A tick comes only from what ZOOD did**: the host carried out an act for the step (`acted` in
  `Island.tsx`), or a lane proved its result (a file on the disk, pages found, a fact read back).
  Words end `answered`, with neither tick nor cross, and are always there to read. Two earlier
  rules guessed from the words: a list of verbs missed "fax this to the bank" and ticked it, and
  its successor hid right answers about the battle of Badr («وقعت» is "took place" and "I signed").
  Now the words (`ask/orders.ts`, `onlyAnswered` in `checks.ts`) decide only what is said beside
  the answer: "Only words. Nothing was sent, opened or changed.", and where the model claims an
  order was carried out, the truth first with its words behind "Show what it wrote" (they are not
  kept in History, which the model reads later). A letter says "I wrote it. Nothing was sent."; what
  it writes for "email this to Ahmed" or "turn off the Wi-Fi" is shown and not pasted. A library
  search that finds nothing is a cross. `e2e/ask-truth.mjs`.
- **Requests taken for settings** ("send this file to Ahmed"): `SOMETHING_ELSE` in
  `ask/coverage.cases.ts` lists what must never be one. "Open my last files at start" is one
  (`AT_START` in `ask/elsewhere.ts`). A request that names another program or the computer's own
  things ("open a new window in Excel", «حوّل الكيبورد للعربي») changes no setting (`asksOfAnother`).
- **A reminder is only a note.** Nothing in ZOOD speaks up at a time, so "remind me at 9" is kept
  as a note, gets no tick, and says so (`asksToBeReminded` in `ask/agent.ts`). Real reminders would
  be a new feature.
- **What resets, deletes or clears** says exactly what it will do and waits for a yes
  (`ask/losing.ts`). "Reset all settings", "clear recent files" and "delete chat history" only open
  Settings at the button, say what it does and that nothing is done yet, and get no tick; the
  button asks again (Clear recent files did not). Keeping fewer versions, recent files or undo
  steps, and Flatten form, were done at once: they are said and asked now. Home's own "Clear" link
  still clears at once, being pressed by hand.
- **A sentence with a word that no setting has** ("reset my phone") is not a setting
  (`ask/vocabulary.ts`). By itself that rule lost real settings: "use the gold theme", "turn off the
  glow, it distracts me". So what is asked for is first read apart from why (`ask/reason.ts`): the
  part that names a setting by itself, with a new sentence beside it. Measured on wordings written
  after the rule: 25 of 30 settings found and 29 of 34 requests about something else left alone;
  the misses were then mended. A new wording can still miss, and then goes to the model. What a
  setting is not ("not the empty home", «مو الرئيسية») and whatever else is so ("even when the PDF is
  English") are read apart too: each had changed the wrong setting.
- **An order said sideways** ("the rent is due today, take care of it") and answered as if it were
  done has "nothing was sent" beside it. Lists of such orders never held, so none is looked for
  (`saysHowItIs` in `ask/checks.ts`): all but questions, things to look up, and answers that are only
  advice or a kind word have the line. Some small talk has it too (5 of 31 tries); it is true there as well.
- **"Don't listen to my microphone"**, "don't check for updates", «لا تحفظ محادثاتي» were answered
  "Okay, I won't do that" and nothing changed. What ZOOD does by itself is now turned off (`HABITS`
  in `ask/negation.ts`), or shown with what is still on: no switch turns off only the microphone, so
  it says so and lights Ask ZOOD's own. Any other "don't" says that nothing was done and no setting changed.
- **"Let it see the screen" off means no window is looked at.** A tap (to type, or twice for a reply)
  took the picture without asking that switch, and a model that sees was shown it; the picture never
  left the computer. The host now asks it everywhere (`eyes` in `src/ask/mod.rs`). A double tap then
  says that the switch is off. The switch is shown for the models that only read words as well.
- **"Should I do it?" is answered with the keys too**: "yes" or «نعم», said or typed, goes on with
  what was asked; "no", Esc or another request lets go of it (`held` in `Island.tsx`). Only a plain
  yes counts (`isClearYes`): "why not?", "sure?", "open it", «افتحه» leave the question standing. It
  says that a step may send, delete, pay or sign only where it may.
- **What goes wrong is said in plain words** (`ask/problems.ts`), with a button to Settings when no
  model is there. The engine's own English was shown before. `e2e/ask-words.mjs`.
- **An example of its own instructions** ("The capital of France is Paris") given as the answer to
  something else is asked for again, and a second time is a cross (`EXAMPLES` in `ask/checks.ts`).
  Each sentence is looked at by itself: two examples one under the other had passed for an answer.
  Someone who says how they feel is then asked about that alone (`FEELING_PROMPT` in `ask/answer.ts`),
  also when they were told today's date for an answer.
- **What the lighter model gets wrong, caught after it** (found with the real Qwen3.5 2B, 2027-01-01;
  `e2e/ask-answers.mjs` plays its replies back). A quick tool picked for what no tool does («احذف
  الملفات القديمة» got Compress) is not offered (`notForATool` in `ask/orders.ts`), and one that is
  offered is told in the words of its button, never the model's. A text in another language than it
  was asked for in, and a translation handed back as it came, are asked for once more
  (`ask/tongue.ts`); the second try of a translation has only
  `translatorPrompt`, since with the whole instructions the model strayed again. Still wrong, a text
  waits unpasted and a translation says so. That it is in Arabic does not make it a good translation:
  "Please meet on Monday" came back for «تأجل الاجتماع إلى الاثنين», and nothing marks that. A drafted reply
  that passes over a number, an address or an account it was asked for is written once more with a
  blank for it, or says which question it leaves out (`detailLeftOut` in `ask/draft.ts`). Other
  questions it passes over are not marked: nothing in "Yes, see you then" says which it answers.
- **Words everyone says all day** ("say it again", "never", "none of them", «دايما») picked a
  setting's choice by themselves and changed it with a tick (`WEAK` in `ask/fuzzy.ts`).
- **A choice's own word, said of something else** ("my flight was long", "my car is red",
  "orange juice", «القوائم المالية جاهزة») changed the sidebar, the accent colour or the theme, with a
  tick. A setting known only by a word of one of its choices now has to be asked for ("make it
  green", «ابي الزجاج»), or be all that was said ("purple"): `choiceAskedFor` in `ask/fuzzy.ts`.
- **An order worded as a question** ("why not pay the bill now", "who forgot to water the plants",
  «متى ترجع سيارتي») and answered as if it were done has the truth beside it. Lists of such wordings
  held only for the sentences they were made from, so the answer is looked at too: one that only
  says the thing asked about is done, and tells nothing that was not in the question, is no answer
  (`onlySaysItIsDone` in `ask/checks.ts`; cases in `ask/questions.cases.ts`). On sentences it had not
  seen it still missed about one in three, where the rule before missed nearly all; a few ordinary
  questions carry the line without need.
- **Said in passing** ("good night", "heading home now", "take your time", «خذ راحتك»): nothing is asked
  for, so no setting is offered and no line stands beside the answer (`saidInPassing` in
  `ask/elsewhere.ts`). "Home", "night" and "time" name a setting only when asked for or when they are
  all that was said (`LOOSE` in `ask/fuzzy.ts`); files by when they were («الملفات المفتوحة من أمس») are
  files. A question of what is to come, answered as if it had come about in other words ("…is now on
  Monday", "…has been informed"), has the truth beside it (`saysItCameTrue` in `ask/checks.ts`).
- **From the real lighter model** (2027-01-01): a draft that was only "- " was pasted and called the
  draft; it is asked for again in a few plain lines (`letterPrompt`; with the long instructions the
  second letter wandered off), and said to have failed when it stays empty. A feeling said back, alone
  or with a sentence after it, is asked again (`FEELING_PROMPT`). Its Arabic stays clumsy. «صغر حجم الملف» offered the ring's size; a quick tool said of the file is
  never looked for among the settings, and a file wished smaller («ابي الملف اصغر», "the file is too
  big to email") is Compress too (`WANTED_SMALLER` in `ask/agent.ts`). Told only how someone feels, the
  lighter model is now asked with `FEELING_PROMPT` from the start (`onlyAFeeling`; none of the 174
  requests of the two exams is such a feeling), and a letter in the wrong language is asked for again
  with `letterPrompt`. An 8 GB computer counts as roomy, so what is for the lighter model asks for the
  model itself (`isLighter` in `ask/settings.ts`). `e2e/ask-answers.mjs` plays them all back.
- **A double tap that sends the email back to its sender** (the lighter model, in Arabic, four of five,
  2027-01-01): a draft that is mostly their own sentences, that is in another language than the email,
  or, in Arabic on the lighter model, that asks something back, is written once more with a few
  lines (`replyFault`, `replyTurn` in `ask/draft.ts`). One that stays so waits and is not pasted. A
  draft that takes the sender's part without any of these is not noticed, and its Arabic is clumsy.
- **The weather remarked on** ("it is cold today") is not looked up on the web, "no rush" goes to the
  model, and what the AI reads is changed only when it is named, never by "open documents from
  yesterday" or "library" (`byName` in `ask/settingsBook.ts`).
- **A reply with a phone or other long number, a web, email or street address, a date (Hijri too),
  or a flight, parcel, office or P.O. box number found in nothing it was given** waits for the person before it is pasted, as an amount did (`unprovenDetails`).
- **Downloads** of the models and the voices are held by one owner outside the screen that shows
  them (`ai/device/downloads.ts`), so leaving the tool changes nothing and Stop works on return.
- **"Turn a Word file into a PDF", said in Arabic**, opened the "default app" setting: «بي دي اف» was
  read as three words, which only that setting's name has (`onePdf` in `ask/settingsBook.ts` makes it
  one). Which way a file is turned is read by `turnedInto` in `ask/agent.ts`: the kind named last is
  what is wanted, or the first when the last stands after "from". Before, any «بي دي اف» was taken for
  "make a PDF", so "compress the PDF" and "a Word file from this PDF" were too.
- **Every tool, asked for as staff would** (2027-01-01): 279 requests in everyday Arabic, formal Arabic
  and English, 38 things to do. About 40 touched a setting: «دور الصفحات لليمين» changed the reading
  direction, «حط اسم الشركة فوق كل صفحة» opened the name ZOOD calls the person by. Two causes. One word in
  common was enough, so words of the document (page, name, number, bigger, order) now point to no
  setting by themselves when the request is about a page or a file, unless a setting's own name is
  said whole (`OF_THE_DOCUMENT`, `ask/fuzzy.ts`). And something done to what is on the page is never a
  setting (`asksOfThePage`, `ask/elsewhere.ts`): a command of ZOOD's may do it. Now none of the 279
  does. Of 112 written after the rule 6 still did, and were repaired too; of 91 real settings
  written for this none was lost.
- **The wrong tool.** «شيل الباسورد من الملف» put a password on, because «الباسورد» was not known with its
  article, and "without a password" was read as wanting one; «خل الملفات كلها في بي دي اف واحد» made a PDF
  of each instead of joining them. Both in `TOOL_NAMES`, `ask/agent.ts`. Not tried: the real model,
  which still chooses for the wordings that name no tool.
- **Asked of what nobody has done yet** ("why has nobody renewed the insurance", «مين بيبلغ المدرسة») and
  answered as if it were done: the line that nothing was done stands beside it (`saysItIsDoneYet`,
  `ask/checks.ts`). Of 15 written after the rule 14 held; a plain question about what is to come, told
  how it will go, no longer has the line (`saysHowItWillBe`). It is still a rule about words: a new
  wording can slip by.
- **Esc just after a guided click** still took one more look at the screen. It does not now.
- **Asked of one thing on the page, and ZOOD itself turned** (2027-01-01): «خل العنوان أسود» made the app
  dark, «خل العنوان بالإنجليزي» made it English, "make the amount bigger" zoomed. What is asked of a title,
  a word, a name, a date or the signature is now read as that (`ask/parts.ts`, two lists of things: a
  missing one is one word there), and no setting, zoom or Compress answers it. Every thing with every
  change is tried in `coverage.test.ts`. Of 57 requests written after the rule 4 still touched a setting
  and 3 of those were repaired; «خل الكلام بالإنجليزي» still shows the spoken answers' setting. ZOOD has
  no command that makes a title black by itself, so the model answers such a request.
- **A place between the thing and its look (K64, 2027-01-02).** "Make the text at the top blue" changed
  ZOOD's own colour: what stands between is read as a place on the page now (`THERE_EN`, `THERE_AR`).
- **Instead of what (2027-01-02).** "Use dark mode instead of light" turned it light, and «خل التطبيق عربي
  بدل الإنجليزي» turned it English: of two choices named, the longer name or the last one was taken. What
  follows "instead of", "rather than" and «بدل» is left out now (`INSTEAD_EN`, `INSTEAD_AR` in
  `ask/reason.ts`), only where a setting is left without it; «بدل» at the start is "change". 566 other
  requests go where they went. Left: "save next to the original instead of downloads" goes to the model.
  Only a choice is cut for (`chooses`): "put my name instead of Sara's" had shown the setting for one's
  name. And "the shortcuts instead of the tour" started the tour, old: a command named only as what is not
  wanted is not run and not offered first (`WANTED` in `ask/fuzzy.ts`).
- **The letters of the menus (2027-01-02).** "Make the text in the menus bigger" put the commands into
  sub-menus: "menus" is the setting's name and its choice's. It has no setting, and goes to the model.
- **The text on ZOOD's own buttons and screen (2027-01-02).** After K64 "make the text on the buttons
  bigger" was taken for the page's. Buttons, icons, screen, interface and window are ZOOD's own places
  (`THERE_EN`, `OWN_AR` in `ask/parts.ts`), a cover («الغلاف») is the page's, «الأزرار أكبر» is the size
  of the icons, and «الكلام» that is to be bigger is no longer ZOOD speaking its answers.
- **ZOOD as the program for PDFs**, asked for in any order of words, in both languages (`opensPdfs`,
  `ask/settingsBook.ts`). It was known by whole phrases, and 8 of 20 wordings got only words. Another
  thing said after it ("on page five") is not this.
- **A reply that is the sender's own question** was pasted when the picture of their window was read
  a little otherwise, as GitHub's machine did. The question is now held beside theirs word by word
  (`sendsItBack`, `ask/draft.ts`): one word in four may be misread, two of six, and two run together
  or one cut in two are the same. "Can we meet about the budget on Sunday?" is an answer. A
  question of four or five words from which the picture lost a whole one is still not noticed.
- **A double tap written from the wrong side** (the real lighter model, 2027-01-01): «أهلاً بك يا محمد» to
  someone who wrote to Mohammed, and «سأرسلها لك» to the one who promised to send it. The person's own
  name is taken out of the greeting (`notToThemselves`, `ask/draft.ts`), unless someone of that name signs
  the message; a promise of the same doing and the same thing is written again in a few lines
  (`takesTheirPromise`), unless the message asks the person for it. Of 27 pairs written after the rule one
  promise was missed and one reply that was right was written again. When the second try promises it too,
  the first is pasted and nothing says so.
- **A tool asked for politely in Arabic with a question mark** («ممكن تضغط الملف؟») got an answer in words:
  the mark made it a general question before the tools were looked at. Words that name one tool to run
  are never that (`asksAGeneralQuestion`, `ask/content.ts`), nor is «هل ممكن…» or «هل تقدر…» before them.
- **A file wanted in another language** («خل الملف بالعربي») turned the whole of ZOOD into Arabic. It is
  now a request about the file (`FILE_IN_A_LANGUAGE` in `ask/elsewhere.ts`).
- **Flatten form** is one of Ask ZOOD's commands and is in the Edit menu, on while a form is open.
  The model's instructions, grammar and model were not changed, so the long exams were not run.
- **Settings' search** finds a setting by its choices and by the other names people call it ("new
  windows"), from Ask ZOOD's settings book, when no setting's own name matches.
- **Save by asking** was answered "done" when the person cancelled the window or the write failed.
  The command now waits for the save and says how it ended (`shell/askBridge.ts`).
- **A page's own words** can no longer speak as the system in the AI chat (`from_the_page` in
  `ai.rs`, `ai/device/inert.ts`).
- **A spoken yes or no**: a short answer is heard in the language of the question
  (`answerLanguages`); the host reads `langs` (#170). After an English question an answer that is
  not in Arabic letters is heard a second time as Arabic (`readAgainAs`), and two readings that
  disagree are asked again (`settledAnswer`). Measured with the app's hearing model (1.7B) on the 137
  recordings of `artur-muratov/multilingual-speech-commands-15lang` that say yes or no: after an
  English question 49 of 57 Arabic answers right and 8 asked again (20 right before), 78 of 80
  English ones right and 2 asked again, none taken for the opposite. Not tried with a microphone.

Tried on Linux, with a stand-in for the desktop host and for the models' replies. The host's own
tests also ran on GitHub's Windows machine (at `48509059`). The real lighter model was tried behind
the panel on Linux, by the tester and for the faults it made; the larger ones were not. Not tried: a
real Windows PC or Mac, a microphone. Known and left: a chat answer with a wrong amount that names no
page is not marked; the lighter model still gets facts of history wrong, and nothing marks that.
- **How big a file is, is read from the file** (2027-01-01). "Is this pdf under 5 MB?" and «كم حجم الملف؟» were
  answered by a model that had never been told the size, and the lighter one said yes. `ask/fileSize.ts` knows the
  question; the host measures the files chosen (`ask_file_sizes`), and the editor the one open in ZOOD PDF, as Save
  would write it now (`ask_document`). No model is asked. A size named in other words ("does the contract
  exceed 5 MB?", «هل يتعدى الملف ٢٠ ميجا؟») is set beside the file's own, more or less, with no yes or no: the lighter
  model, told the size, still said that 7.4 is under 2. "Small enough to email?" gets the size and a plain word about
  what email takes. Whatever still goes to a model carries the comparison already made. A question about a size written
  in the file ("does it mention a 5 MB limit?") is left to the model. So is what is to be done with
  a size only named in it ("email this 5 MB file to Sara", "print it if it is under 10 MB"); wanted at a size, also as a
  question ("can this be 5 MB instead?", «هل تقدر تخلي الملف أقل من ٥ ميجا؟»), the file goes to Compress. With no file chosen it says so. Not tried in the real app on Windows or a Mac, nor with the real
  model; a file shown in another program and not chosen in File Explorer is not measured.
- **What a chosen file says is not made up** (2027-01-01). With a file chosen in the file window and not open, the
  lighter model is told its name alone. "When does this contract end?" got "January 1, 2027", and "does this invoice
  bill us for 500 MB?" got "$150 per month" (the break-test, 5 of 8). `ask/chosenFile.ts` knows what needs the words of
  the file: questions, summaries, translations, replies to it. ZOOD says "I have not read Contract.pdf" and how to ask it
  (a PDF in the AI tool, another file while it is on the screen), with a cross and no model. Lines the Library has of that
  very file still go to the model; lines of another file do not stand for it. A part of a paper counts too with no file
  named ("is there a termination clause?", «متى موعد الدفع؟»). No list of wordings is complete, so under every other answer a model writes
  beside a chosen file stands "I have not read Contract.pdf: this is not from what it says". "How do I write a contract?", a tool, a
  size and where the file is stay as they were. "What is this?" is left to the model. Not tried with the real model, nor
  on Windows or a Mac.
- **A paper open in front is read for a question about a part of it** (2027-01-01). "How much is the rent?" and «كم مبلغ العقد؟»
  were taken for questions about the world, and the model said "no" or a name with the window unread. They are read from the
  window now (`asksOfAPaper`), with "this is from what shows on your screen, not from every page" beside the answer. With nothing in
  front to read, ZOOD says that it sees no paper. Not tried with the real model.
- **A question taken for one about the world, with a paper open in front** (K62). "Are pets allowed?" got "yes" over a lease that says
  no. Most of the judge's second list of wordings is known now, and under any other such answer stands "I did not look at your screen
  for this. To ask about what is on it, add “on my screen”". Not beside "what is the capital of France?", a joke, or over a window
  with nothing to read (Finder, settings). Not tried with the real model.

## Talking with ZOOD in the chat, and a form filled in by its questions (2026-12-31)

The owner asked for it for version 1.0: speak instead of typing in the AI chat, hear the answer, and
have ZOOD ask a form's questions one by one and write the answers in. It is the desktop app's only
(`canTalk`), built from what was there: Ask ZOOD's microphone, hearing model and voices, and My
details. No cloud, no new download, no change to Ask ZOOD's instructions or models.

- **Where:** `packages/ui/src/ai/talk/` and `src-tauri/src/ask/talk.rs`. `formQuestions.ts` turns the
  form into questions, `answers.ts` reads what was said (rules, never a model), `formTalk.ts` is the
  conversation, `fillForm.ts` writes one answer and reads it back.
- **What it will not do:** write anything not said back and confirmed (only a choice said in its own
  words, and a "yes" to a tick box, go straight in); offer My details for somebody else's field;
  touch a field filled in by hand meanwhile, or another document; tick what agrees or declares; ask
  for a password, a card or a signature. A box whose words are not clear is left, and counted at the
  end.
- **A lone Arabic «نعم» or «لا» was misheard** by the hearing model, which guesses the language from
  the sound: 7 of 38 recordings of Arabic speakers were read as said, and 37 (34 with the smaller
  model) once held to the language of the question (`talk::spoken_in`). Telling the model which words
  to expect was tried and thrown out: it heard «لا» as «نعم». Holding it to Arabic and
  English at once was no help (12 of 38, and three «نعم» came out as "No."), so a yes or a no is held
  to the one language it was asked in.
- **An English "no" to a question asked in Arabic** was once written «نعم» (1 of 12 speakers, on each
  model). So a lone «نعم» is read again as English, and where that says "no" the person is asked again
  (`ask::words_in`). By the two sets of readings put together, 34 of the 38 then pass at once and 3
  are asked again; with the smaller model 28 and 6. The second reading takes about as long as the
  first. `ask_transcribe` takes the same `langs`, for Ask ZOOD to send while it waits for an answer.
- **Tried:** `e2e/talk-form.spec.ts` (10 tests, both languages, the saved file read back) with a
  played microphone, voice and hearing model; the real hearing model on Linux with recordings, digits
  by seven speakers among them (69 of 70 right). The two readings in a row were not run inside the app.
- **Not tried:** a real microphone or voice, Windows, a Mac, and how long an answer takes there. Dates
  and e-mails were only heard from a synthetic voice.

## Mistakes that kept coming back, made impossible (2026-12-31, the owner's `/pstack:correct`)

The owner ran pstack's "correct": find the mistakes that happened twice or more, and make each one
fail a check rather than add another rule. The table of every rule and what stops it is in
`CLAUDE.md`, "What stops each mistake". Built on top of the pull request below (#149).

- **Settings that could be lost.** The scan found six places the clean-up of 2026-12-21 had
  missed: the quick tools ring with the drop panel and "Keep the quick tools ready", Put away, the
  bubble, "ask before Quit", the Store copy's menu, and Ask ZOOD's list of what it made. Each
  overwrote its file in place, so the app stopped halfway left it empty and the setting back at
  its default. They now go through `save::keep`. The bubble's failed write was also hidden; it is
  now said. A dragged bubble's place is written once it has been still for 0.3 s.
- **New checks:** `src-tauri/tests/one_way.rs` (settings, positions), `apps/web/e2e/freshBuild.ts`
  (browser tests refuse an old build or the stand-in engine), `scripts/ci/release-base.sh` (a
  release lacking merged work is not built), `apps/web/src/workflows.test.ts` (artifact uploads,
  one Rust version). Each was run on the commits where its mistake was made, and failed there.
- **Not done, with the reason in the table:** browser tests that act too early, fixes made on the
  desktop and not on the iPhone, a tool's result kept without its document.
- **Not tried:** nothing here has run on Windows or a Mac. The lines for the Store copy's menu
  (Windows) and starting at sign-in (Mac) do not compile on Linux; the pull request's builds are
  their first proof. The bubble's delayed write was compiled, not watched on a screen. The
  release's new first job runs at the next release.

## Arabic quotation marks and brackets are read the way they were typed (2027-01-01)

Every « » of an Arabic page was read inside out, »مرحباً« for «مرحباً»: copied so, written so into
Word, and turned round on the page itself as soon as another word of its line was corrected. So
was a bracket whose other half stands on another line. Not released.

- **Why.** In right-to-left text an opening mark is drawn as a closing one. Programs do not agree
  on what they call it: Chrome and Google Docs write what was typed beside the glyph
  (`/ActualText`), InDesign gives the glyph itself the name of what it stands for, and Word names
  what is seen. The reader turned every one of them round, and put only brackets that stood in
  pairs on one line right again.
- **The rule now** (`warraq-text/src/extract.rs`): what a file says was typed is taken as it is
  (`PositionedGlyph::typed`). For the rest, a font has one way for a whole page (`name_signs`): the
  pairs that stand on one line tell which, and the signs whose other half is on the next line go by
  it. Quotation marks that were not turned are left: German writes them »so«.
- **A page that ZOOD read from a scan** has its words written one by one as they were recognised, and
  some amounts come with both of their brackets turned, `)1,100(`. Going by the font alone left those
  turned (the checker found it: a search for `(1,100)` found nothing). A pair that is inside out
  right about what it holds is now turned back by itself, whichever way its font goes
  (`turn_about_words`). The end of one pair and the start of another on one line, «نعم» قال «لا», have
  their words on the other side, and stay.
- **Two leftovers of that, which the checker found,** are repaired with the next section: a word close
  between two pairs that hold none, as in the blanks of a scanned form, "(....)سنة(....)", was taken for
  what they hold; and of two pairs about one word, `]]رابط[[`, only the inner one was turned. Pairs are
  now matched one inside another, from the left, and only what is left over is turned.
- **Measured** on the first pages of 316 files: 630 texts and lines of 67 files read otherwise, each in
  nothing but which way a mark faces. Of their pairs 500 are better and none worse. The two lines a
  count calls worse, in `C_lo_bug171737…`, are the end of one quotation and the start of the next, and
  right. Further in, pages 14 to 24 of the Arabic Wikibooks guide, were 16 doubled pairs turned half by
  the first repair; all of its 57 are right since the second.
  On eight scanned statements all 158 amounts in brackets are right (20 were turned by the first
  repair). Of 354 made-up scanned rows 214 were right before any of this, all are now.
- **Tests:** `mirrored_signs.rs` (pages of Chrome, Google Docs and InDesign, a scan that was read
  here, and a correction beside the marks), and six in `extract.rs`.
- **Not tried:** Windows, a Mac, the iPhone, which all read with this engine.

### On a scanned page (L144)

Scan & OCR read «الجنس: ( )ذكر ( )أنثى» from its other end, and "(...)" to fill in came out as ")...(". What was
recognised was right. A word of signs or figures alone was laid out in the unseen text as one that runs from the left, and
each bracket named as its other half.

- **Now** (`warraq-pdf/src/ocr.rs`) such a word runs as the words beside it do, or as most of the page where its line has no
  letters. One recognised with all its brackets turned is put right, unless its neighbours hold the other halves. Signs are
  named as they are seen, as Edit does it, because Chrome turns each sign of an Arabic line for the reader.
- **Measured:** 66 lines of the judge's in four ways each, 204 of 264 right before, 232 now, none worse. Through Chrome's
  reader 23 of 28 lines are right, 6 before. Firefox, Poppler (`pdftotext`, on Linux) and MuPDF now show these brackets
  turned: no name suits both kinds of reader. Word and InDesign name them as typed, the other way (L177).
- **Left:** German »so« in an Arabic line, `foo()` in an Arabic line, a row of amounts alone on a page of its own. A
  minus inside brackets, "(-350.00)", is read right by ZOOD and copied from Chrome as "(350.00-)": laid out from the left it is
  right in Chrome and wrong in ZOOD until ZOOD reads such a minus (L154).
- **Headers, watermarks, a filled form's value and the words beside a signature** name their signs as seen too (`as_seen` in
  `show.rs`). Chrome's reader gave a header "(نص) «قول»" as ")نص( »قول«"; it gives it as typed now.
- **Tests:** `scan_brackets.rs`, `other_readers.rs`.

## Lines that mix Arabic and English are read in the order they were typed (2027-01-01, L78, L96 and L97 of `docs/bugs/BUGS.md`)

"Reader ومتصفح Chrome." in an Arabic text was read from its other end, ".Chrome ومتصفح Reader", and
so was every English sentence that ends in an Arabic word: copied, searched, spoken, in Word and in
Edit. A word corrected in such a line wrote the others to the page in that order. Not released.

- **Why.** Such a line looks the same in a text that runs from the right and in one that runs from
  the left, and a page does not say which it is. The reader took the letter at the right end of it.
- **The rule now** (`warraq-text/src/ways.rs`): everything a line shows is weighed, which script most
  of its words are in, which language its small words are of ("of", «في»), on which side of a word
  its full stop stands, and what the lines over and under it say, whose edges tell which side a text
  is set from. Each weight can be a third larger or smaller and the test pages are read as well. A
  row of a table is no sentence: its cells are read one after another, each by itself. Columns that
  stand close, in a contract set out to both its edges, are told by the gap between them being at the
  same place in the line over or under. «16 GB» in the cell of an Arabic table is seen as "GB 16", and is
  known for a size there (`ends_in_its_first_number`), as a date and an hour are.
- **Two languages side by side.** A contract has its English beside its Arabic, and a form a label in
  each. The row is read from one end, but in Edit each half is a text that runs its own way
  (`run_their_own_way` in `paragraph.rs`): where its letters stand says which, or the lines of its text
  over and under it, or the edge at which the names in its column begin. An edge of another table says
  the less the further it is from theirs (`flush`): «الدمام» beside "Dammam", corrected to a longer name,
  grew into the English one.
- **Numbers and signs beside words of the other script** (`guests.rs`): what stands between an
  Arabic word and "25 GB", "12 March", "A4", "(VAT)" is read where it was typed.
- **Numbers that stand by themselves** (`numbers.rs`). "055 555 1234" in a cell of an Arabic table is
  seen as "1234 555 055", and the "1-" of an item that stands apart from its words as "-1": they run as
  their row does. A sheet sets its numbers from the left there as well, and most tell that: by the 0 or
  the + a telephone number begins with, by groups of three, by a range that goes up, by a minus.
  Edit takes words that were corrected by themselves: the number of their item then runs as they do
  (`lines_beside`). And "1)" typed in such an item is read so, not as "1(": a text that is written on a
  page names each sign as it is seen, as the papers ZOOD makes do (`parts` in `said.rs`).
  Chrome and Edge, which turn every sign of such a line round, read «(عمد)» right now too, not
  ")عمد("; Poppler, which turns none, has it the other way.
- **What an Arabic page has set from the left** (L141). A careful writer marks a telephone number so that
  it is seen as it is written, "050 555 0134", and the foot of a letter has its addresses at the left
  edge. The first version of this repair read both from their other end: the last group of that number
  begins with a 0 as well, and a text from the left begins at that edge. A telephone number is known now
  by how those of the countries around begin, each with its own length (`telephone_from` in
  `numbers.rs`). One that tells nothing ("1234 5678 9012 3456") is told by how it is drawn: a browser draws
  each group by itself where the text runs from the right, and the whole number in one text object where
  it was set from the left (`tell_those_drawn_in_one_go`; the renderer says which object a letter is in,
  `begin_text_object`). A date alone on its line, "06/13/2021", and a number with hyphens are drawn in one
  go in any text, which says nothing: they stand as the lines about them do, in Word too. And the left
  edge says little of a line that begins in Arabic at the right and ends there in an address or in a name
  with a number, unless the full stops of the lines at that edge say which way they run (`lean` in
  `ways.rs`). An address that goes on in Arabic, "…/wiki/رخصة", begins at the left.
- **An English page with Arabic lines on it** (L152): «نسخة إلى قسم IT» under an English letterhead was
  read «IT نسخة إلى قسم», as on an Arabic page, and with "label: number" lines beside it, «الهاتف:
  0114657788», five of its eighteen lines were. A sign between a word and its number stands on the same
  side in any text, in "Date: 14/05/2026" too, so that it no longer counts as the sign of an Arabic page
  (`counts_for_its_word`); and where the other signs say that the page is an English one, its left edge
  says more than before (`BEGINS_THERE`). An Arabic page whose lines ALL stand at the left edge, none of
  them with a sign that tells, is taken for an English one: of two readings that look the same this is the
  likelier.
- **Invisible direction marks (L244).** Arabic web pages put U+200F after a price or a Latin name so that it
  stands where it should, and a browser keeps it in the PDF. It was read as a mark of the letter it stands at, as
  a vowel is, and came inside the number: "4,500.00" was written back as "500.00,4" when another word was
  corrected. Such marks are no part of what is read now (`is_direction_mark`, `glyph_text` in `extract.rs`); the
  order is known from what is seen. Still so: a telephone number with blanks in an Arabic sentence is copied in
  the order it is seen from the right ("4567 123 50 966+"), with a mark or without one; and in an English line a
  number that stands after an Arabic word set apart (`<bdi>`) changes sides with it when the line is corrected.
- **Numbers of a sentence that is corrected (L129).** In an Arabic text no hyphen joins digits that
  follow an Arabic letter (UAX #9): "2026-05-14" is seen there as "14-05-2026", in a browser, in
  LibreOffice and in ZOOD. Many a writer has therefore typed it from its end, to have it seen the right
  way round. Nobody can tell from the page which it was, and ZOOD reads such a number as it is seen. But
  then Edit's box and the page set it by the same rule once another word was corrected, and a date, a
  telephone number or a range that nobody had touched had its parts turned round, with nothing said:
  after 730 of 841 corrections on the judge's pages in version 1.0 so far. What Edit takes for the text
  is now the one that is seen as the page has it (`seen_again.rs`): a number is tried in the orders it
  can have been typed in, by itself and with the signs beside it, and the first that is seen where it
  stands is taken. Copy, search and everything else read as before.
- **What stands before such a number may be what is changed.** The letter there says from which end its
  parts run, so it still turned round when the word before it was deleted, translated or put in: after
  239 of the fourth judge's 1,077 tries. The engine now says of each how it is typed after an Arabic
  letter, after another one and with none before it (`seen_numbers`, `text.numbers`), and the box types it
  so as soon as another kind stands there (`edit/numbers.ts`). Undo takes that back together with what was
  typed. A number that the person types is left as they typed it. The box hands over what it shows
  (`asTyped`); where a caller hands over no more than a text, what is the same in both is taken for what
  nobody touched (`untouched.rs`). A number keeps its bold digits and the line under it when it is typed
  from its other end (`carry.rs`). Groups that only blanks part ("055 555 1234") run as their sentence
  does: nothing holds them together in any program. The iPhone's own box does not ask for this yet.
- **A text typed or changed in ZOOD is not guessed about.** The file says which way it runs, and that
  goes with each of its letters (`PositionedGlyph::told`).
- **A text that is translated.** An English sentence typed in the place of an Arabic one starts at the
  right, where that did, and runs its own way (`way_of` in `said.rs`). The file says both: `/Dir` at which
  edge the lines start, `/Words` which way they run where that is another. Where the words before were
  of the other script too, and ran the way of their place all the same, those after them do: «32 GB» in
  the place of «16 GB».
- **While it is typed (L185, 2027-01-02)** the box showed ".It ends here" where the page had "It ends
  here.": it ran the way of the Arabic text. `wayOf` in `typeset.ts` is `way_of` again, and `TypingBox`
  takes the way its words run (`runs`) apart from the edge they start at (`direction`). Whether other
  words keep the way of their place the engine says in `text.room` (`runsAsSet`), because only it sees
  how the letters stood.
- **An English sentence came at three quarters of the size (L195, 2027-01-02)** in the place of an Arabic
  one: the size is matched by how wide the old words are in the new face, and a Latin face has an empty
  box for each Arabic letter. A face without half of their letters is not measured by them now
  (`size_matching_width`).
- **Writing.** The lines of a corrected text run the way the whole text does, whichever word one of
  them begins with (`Said::running`, `Levels` in `bidi.rs`), as in the box it is typed in. A `%` or
  `°` stays on the side of its number where the page has it (`Signs`): by the standard, and in every
  browser, that is the left after an Arabic word; where ZOOD writes new words it is the right, as
  before. And the comma in "Street: طريق الملك فهد, Riyadh" was written into the file as part of the
  word it is seen beside, so that other programs copied it there too (`follow_on` in `show.rs`).
- **The mark that closes «ZOOD PDF» (L96)** was read turned, «ZOOD PDF«: after a Latin word Chrome
  takes it from another glyph of Amiri and Noto Naskh, and marks only the first with what was typed.
  Signs that are marked now say how their font names the others (`name_signs`).
- **Signs that face the other way.** Chrome marks each bracket and quotation mark that it turns round,
  and how a pair of those stands tells which way a line runs. Not "»gut«", as German has it, the arrows
  of «التالي » السابق «», or two ":)": the first weigh little, the last are no pair. And an English page
  of an Arabic document has its full stops on the left (".The end"). With no Arabic letter on it, it
  was read as it is seen; a sign that is marked there tells now (`has_turned_signs` in `ways.rs`).
  Without a bracket on it, as when somebody types English in an Arabic template of Word, nothing is
  marked, and it read ".It ends with a full stop" (L184, 2027-01-02). Two full stops or commas at the
  left end of its lines, before a word, tell it too, where next to none stand at a right end and the
  lines do not begin one under another at the left (`stops_at_the_left`). In such a line
  only its ends are moved (`as_typed`): the sign it closes with, and the bullet, the number of an item or
  the words in brackets it begins with. Read as an Arabic line, "Keep under 50% will Jeddah" had changed
  its words about. Of 3,972 PDFs one other changed
  the way it is read, a Saudi law that is set from the right in a font without letters' names. Left:
  a page with one such sign only, and "[1] First" where nothing else tells.
- **Measured.** `tests/fixtures/mixed-lines/office-papers.pdf`, 12 pages made by Chrome of letters,
  forms, notes, lists and tables in both languages: of 227 lines and texts 122 were read wrong, none
  now; of the same in Edit 127, none now. Of 71 texts written again as they were read 32 moved on the
  page or read otherwise afterwards, none now. Of 194 lines typed on a page with ZOOD 96 were read
  otherwise, none now. In `two-languages.pdf`, two contracts, two forms and tables of sizes, dates and
  hours: of 92 halves of a row 42 were not one text in Edit that runs its own way, none now; of 54 rows
  and lines with a size 27 were read from its other end, none now. In `numbers.pdf`, numbers in cells, on
  lines and before items: of 192 texts 34 were read otherwise, none now. In `set-from-the-left.pdf`: of 87
  texts 23 were read otherwise by the first version of this repair, none now.
- **Tests:** `warraq-core/tests/mixed_lines.rs` (read, opened in Edit, written again, typed, translated),
  `kept_numbers.rs` (every number of a page where it was after each correction, and Edit's box shows what
  the page does), the unit tests in `ways.rs`, `guests.rs`, `bidi.rs`, `said.rs`, `show.rs`,
  `seen_again.rs` and `extract.rs`, and `e2e/mixed-lines.spec.ts`: copied from the page, corrected in
  Edit and saved.
- **Limits.** Some lines cannot be told apart by what is seen: in an English line «عام 2021» looks
  just as «2021 عام» does, and is read so; "12 March" alone in an Arabic text reads "March 12". A
  line of Latin words alone in an Arabic paragraph is read from the left, which only its full stop
  can show to be wrong. So is an English page of an Arabic document that has no such sign on it. A sign
  of money is read on the side it is seen. A number that a sheet sets from the left in an Arabic row and
  that tells nothing ("8000 123 456") is read from its right end where it is not drawn in one go, and "5-"
  in a cell is read "-5", as it is seen. A number that is set from the left after a word on its line, with
  spaces between its groups («الجوال 050 555 0134»), is read from its last group, as it always was.
- **Numbers in the digits of Arabic (2027-01-01):** joined by hyphens («٠١١-٢٢٢-٣٣٤٤») they were read
  from their last group, and Find and redact passed over them. A hyphen joins no such digits
  (`parts_its_numbers`, `guests.rs`), and the text under a scan is written to match
  (`shape_word`, `ocr.rs`). Some programs draw a telephone number from the left all the same: one
  of 9 to 14 digits that begins with ٠ there is read from there. So an account of that length whose
  last group alone begins with ٠ is read from that group. "011-222-3344" after an Arabic word, which
  Chrome turns round too, is read from its 0.
- **Seen on the way, older than this and not repaired here:** a contract in two columns with no lines
  drawn between its rows is taken for a table by Edit when the lines of the two stand level, and each
  line is a text of its own. A text of two lines that is set out to both its edges is written again
  without that: two lines do not tell. And while an English sentence is typed in the place of an Arabic
  one, its box shows the full stop on the left; on the page it stands on the right.
- **Not tried:** Windows, a Mac, the iPhone, which all read with this engine.

## Search finds a letter stored as two characters (2026-12-31, L5 of `docs/bugs/BUGS.md`)

A file can store ؤ, ئ, أ, إ and آ as the bare letter and a hamza or madda after it. Every search
dropped that hamza as if it were a vowel, so شؤون became شوون and was not found.

- **One rule, in two places that must agree:** `join_two_part_letters` in `warraq-text` (the find
  panel, Redact by word, the Library, form labels in the engine, Compare) and `joinTwoPartLetters`
  in `i18n/arabicLetters.ts` (My details labels, commands, the Settings, tools and Help searches,
  choosing a file by name, Compare). Call it before the marks are taken off. It also joins ى and
  the Persian ی with a hamza, which NFC does not.
- **What was missed in a PDF** was mostly ئ on those two yaas: the reader already joins the others.
  Text from Word and Markdown files, and a word typed or pasted in two parts, missed all of ؤ and ئ.
- **A Library built before this** is put right as it is opened (`rejoin_letters`): a file that did
  not change is never read again, so its words would have stayed lost.
- A word without a hamza is still another word: سوال does not find سؤال.
- Not done: the text the page gives when it is copied or converted keeps ى and its hamza as the
  file has them. The iPhone app has the same rule (`joinedLetters`), written here and not built.

## Whose detail is it: a word ZOOD does not know leaves the box empty (A33, 2026-12-31)

"Uncle mobile", «جوال العم» and "Applicant 2 mobile" were read as the person's own phone: the rule
left a box alone only when it knew the other person's word. It is turned round (`ai/profile/wallet.ts`,
`readLabel`): beside a phone, email, address or birth date, every word of the label must be one the
rule knows to be the person's own or to say nothing about whose it is; anything else leaves the box
empty. A name taught by hand still stands. What that costs: a box with an unusual word beside it stays
empty until the person fills it once. If one is reported, add its word to `CONTEXT`, not an exception.
The checker measured it: 14 of 165 ordinary labels had gone empty ("Daytime phone", "Subscriber
mobile", «جوال صاحب الحساب»). Those are learnt, with some 60 more ZOOD never knew («تلفون», "WhatsApp
number", "D.O.B."), beside 57 that must stay empty. What a form calls the person is one list (`SELF`),
so a word added there is also somebody else's with a number or a letter after it ("Patient 2", «المتقدم ٢»,
"Applicant B"). A second or office phone is `phone2`. "Account holder mobile" used to get the holder's name.

- A heading counts too, on ordinary forms as on scans (`forms/blankOffers.ts`, `aboutOthers`): a field
  under "Guarantor details", or after "Manager's name" on its line, is shown and never ticked.
- A title is no heading: "Doctor visit form" or «تسجيل مراجع» near the top of a page had left the whole
  form empty (`titleAbout`). It is told from a person by its main word, the last in English and the
  first in Arabic: "Clinic doctor" and «مدير المركز» are somebody else. A title about a relative, a
  guarantor or an emergency has its values asked, but for a label that names the person ("Employee name").
- The office's part ("Application received by", "For clinic use", «لاستخدام العيادة», `headsTheOffice`)
  gets nothing, unless the title or "Personal details" stands between it and the field.
- Only a heading ZOOD knows is ticked (A35, `headsAnUnknown`). A list of trades never ended: 24 of the
  checker's 74 headings still ticked the person's own name ("Notary", «أمين الصندوق»). So it is the
  ordinary words that are listed (`THINGS`), and under any other heading the values are shown and asked.
  If an ordinary heading asks, add its word there; never one that may be somebody ("reference",
  "approval", "family") or has a name or a telephone of its own ("hotel", "course").
- "Owner", "Buyer", "Tenant", «المستفيد», «المالك» (`PARTIES`) are the person when nobody else on the
  form could be. With a seller, an applicant or a company named on any page, they are asked
  (`rolesIn`). A label "Owner name" is still left empty.
- "Signatory", "Declarant", «النزيل», «المشتكي» are the same (A36), and «الرئيسي» is "main", no longer
  read as «رئيس», somebody's head. «المقر» stays asked: it is also a head office.
- A form with boxes that asks "Patient" and "Insured" for the same detail ticks neither (A37,
  `calledIn`, `calledOn`): they may be two people. "Your details" and "Applicant" stay ticked beside
  them, and so do the same person named twice and whoever signs at the end ("Employee declaration").
  The words beside a tick box are no heading there either.
- «مقدم الطلب المشارك», «مقدم الطلب 2» are somebody else beside the one who applies (A38), as
  "Co-applicant" was. «المشارك» alone, or «الموظف المشارك», is who takes part: the person.
- «المشترك» after another name is the second of two (A39): «مقدم الطلب المشترك», and «صاحب الحساب المشترك»
  where the account's first holder is on the form too (`maybeAnother`). By itself it is a subscriber,
  the person. So is "Event participant" or «المشارك في الدورة» (`TAKES_PART`); under "Event" alone
  "Name" is the event's, and is asked.
- «الدورة», «بيانات الدورة», "Hospital details" and the like head the thing itself (A40, `ITS_OWN`): the name
  under them is its own, and is asked. «طلب دورة» and "Hospital visit" are still the person's form.
  «المشترك في الخدمة» and "Insurance subscriber" are the person.
- Under "Employer" or «جهة العمل» the company's own details stay ticked and the rest is asked.
- On a scan a misread word is not an unknown person. One reading's good heading stands for another's
  nonsense at the same spot (the English reader makes "la] Lb" of «طلب إجازة»), a title may have a letter
  wrong («نوذج», `isMisreadForm`), and long lines, questions and the words of tick boxes are no headings.
  Without this, a 12-page set of made-up scans went from 19 ticked boxes to 10, and four tests of
  `scan-fill.spec.ts` failed. With it, 25 made-up scans tick what they did before.
- The signature line of a scan is found and not marked on purpose: Place signature is for it (D6).
- Talking through a form asks for such a box and does not offer the person's own detail, nor remember
  the answer as theirs (`ai/talk/formQuestions.ts`).
- Tests before fixes: `b386173e` then `25b30ad4`, `35ecf081` then `f141f1cb`, `00c6fbbf` then `860afe80`, `524a6226` then
  the commit after it.
- Run on Linux only (web build). Not on Windows or a Mac. The iPhone app fills forms with its own
  Swift code and was not checked for this.

## A scanned form is filled in from My details (N1, 2026-12-31, branch `claude/project-thread-si28d2`)

A scan has no fields, so Fill & sign had nothing to offer on it. The engine now finds its lines and
boxes (`forms.detect`), and Fill & sign (`forms/ScanBlanks.tsx`) marks them on the page, shows what
My details has for each, and writes nothing until the person presses Fill in. The fields and values
go in as one change, so one Undo takes both back. "Let me type in them" makes them empty fields.

- **How a label is read** (`forms/findBlanks.ts`, `forms/blankNames.ts`): up to three readings of the
  page, compared place by place, because no one of them reads every label. Measured on eight
  made-up scans, labels right of 125: 48 as the page is, 66 in black and white, 99 all three
  compared, 105 with the scan reading of PR 152 joined.
- **What is ticked** (`forms/blankOffers.ts`): only a label whose every word is known, asked once, and
  not under a heading, on a line or after a name that is somebody else's. A reading that names
  somebody else wins over the others. Anything less sure is shown and not ticked, or left empty.
  On 55 made-up scans with a full set of details, every ticked value was on the blank it belongs
  to but one: "student's name" on a slip a guardian signs, now asked and not ticked.
- **A scan a phone app stamped** ("Scanned with ...") is read too, and a page that lies on its side or
  upside down says so and asks to be turned first: what is written there would stand the wrong way.
  On a scan where nothing is found, one page is read to tell (some 15 seconds in the cloud, in the
  background).
- **Tried and dropped:** cutting out and enlarging the paper beside unread places. It read two labels
  more and gave some places their neighbour's.
- **Not covered:** the iPhone app (its own code). Not tried on Windows, a Mac or a phone, nor on a
  real form: the forms are made up (`tests/fixtures/forms-scanned`). Reading takes 20 to 30 seconds
  a page on the cloud machine; the time on a real PC was not measured.

## Undo and Redo: one history for the document (2026-12-31, E1 to E6 of `docs/bugs/BUGS.md`)

Undo was lost on leaving Edit or Organize pages, did nothing for pages changed in the reading view's
panel or for Flatten, and was emptied by looking at another open file; Ctrl+Y did not redo in Edit.
Each tool had a history of its own, dropped when the file changed hands. Now there is one, in
`state.edit.stack`, with copies of the file in `edit/fileCopies.ts` and the background tabs'
histories in `edit/tabHistories.ts`.

- **On purpose, no Undo:** past a redaction (marked, applied, or hidden information removed), and
  past leaving a file while layers are shown by choice.
- **In one step:** what was drawn or filled in before Edit, Organize, a page change or another tab.
  A short note says so when it is undone.
- **Tried, and where:** `apps/web/e2e/undo.spec.ts` and the specs around it, in the web build on
  Linux. Nothing was run on Windows or on a Mac.
- **Found on the way, and fixed:** Save pressed straight after two quick Undos or Redos could write
  the file without the last one, and call it saved. The page view is now given a file in one place
  only (`giveView` in `AppContext.tsx`): never call `truth.viewGiven` from an effect.
- **For whoever runs `lifecycle.spec.ts` in a cloud session:** set `LANG=C.UTF-8`. Its files have
  Arabic names, and without it the browser cannot open them.

## Phone typing, two windows, and "Allow this phone?" (2026-12-31)

- **Typing on the phone never reached the PC (open since 0.4.24).** Cause, measured: every message
  to the PC carries its number in a field named `s`, and the letters were in a field named `s` too,
  so the number was written over them. A message can no longer have such a field (it does not
  compile). Also fixed: an emoji took the letter before it when deleted; more than 50 letters could
  not be cleared; a paste stopped at 500 letters; letters typed while the link was down were lost
  without a word (they are now numbered, sent again, and typed once; after 60 s the phone says
  they were lost). A phone page left open across an update loads itself again.
- **Two document windows both obeyed the phone,** and one signature went into both files. One
  window is the phone's now (`remote/desk.rs`: the one presenting, else the one used last), and a
  signature names the file it was drawn on. The page also heard events meant for other windows
  (`core/host-tauri.ts` listened to all): a dropped file or a macOS menu command could act in every
  window. It listens as its own window now.
- **"Allow this phone?" was not shown in Present mode** and was gone after it. It stays, and no key
  that turns a page answers it (Esc does, with "Don't allow").
- **Smaller phone faults, the same day:** a phone whose Wi-Fi blinked before Allow was refused, and
  remembered with a key it never got (`server::Asking` keeps the question for it); pairing one
  phone again and again pushed the others out; a damaged list of phones was written over; the
  trackpad ignored slow fingers, clicked for a touch the phone took away and could leave the
  mouse button down (`phone/pad.ts`); messages over 240 a second were dropped, the laser's end with
  them; a sent file was gone from the list after another tab, "Sending" stayed for good, and a copy
  was called done without the computer's answer. A click lost with the link put the next words in
  the first box: a click keeps its place among the letters now (`phone/typing.ts`), and what
  follows a lost one is held back and said. Half an emoji no longer cuts the phone off.
  PC control or the remote switched off in the middle of a drag left the computer's mouse button
  down; it is let go now (`Shared::let_go`). A copy of more than 100,000 letters was cut without a
  word; up to 2,000,000 go whole, and a longer one is refused and said.
- **Tests:** `e2e/remote-desk.spec.ts` (7), `e2e/remote-typing.mjs` (23, by hand), `remote/desk.rs`.
  They failed before the fixes (`desk.rs` is new code). The two windows, the question and the signature were also tried in the real
  desktop app on Linux with a phone page in Chrome.
- **Not tried:** the app on Windows or macOS, a real phone. Typing into other programs (Word, a browser), Enter
  and the arrows there: nothing in ZOOD swallows them. Letters, Enter, arrows and delete did reach a
  real Windows text box on GitHub's machine (2026-12-31,
  `typing_enter_and_arrows_reach_a_windows_text_box`, run by CI); his own programs need his PC.

## Present showed a black screen on AI-made PDFs (2026-12-31)

He pressed Present on PDFs made with AI tools, on the PC and from the phone, and got a black
screen that turning the phone's black page off did not bring back.

- **Cause (measured):** those files are full of colour gradients, which take ZOOD's own renderer
  seconds a page. Present drew the page again for every size the window passed through on its way
  to full screen, threw each away, and showed nothing until the last was done; the phone's page
  pictures stood in the same line. A Chrome-made slide at 200% was black for 32 s, a plain report
  0.5 s. A page that could not be drawn stayed black for good, with no words.
- **Now:** one page at a time, the big screen first, nothing drawn that is no longer wanted
  (`remote/pageQueue.ts`); a soft picture at once, then sharp (`remote/usePresentedPage.ts`): the
  same slide shows after 1 s. The pages beside it are ready before they are turned to. Waiting and
  failing are said on the screen.
- **Also found:** a soft mask whose group names no colour space was dropped, so gradient headings
  were solid bars without words. Fixed in the engine (`vendor/hayro-interpret/ZOOD-PATCHES.md`, 5).
- **Tests:** `e2e/present.spec.ts` (button, phone, a page that fails), `remote/pageQueue.test.ts`,
  `warraq-core/tests/soft_masks.rs`; the new ones failed before the fix, except the queue's, whose
  code is new.
- **Not proven:** the desktop app itself on Windows or a Mac, a real phone, a real second screen
  (Present fills the screen the window is on; there is no separate second-screen mode). None of his
  own files was at hand: the cause is measured on files made the same way.

## Keys on marks, signatures and filled forms (2026-12-31, branch `claude/project-thread-v2rmua`)

Rows G1, G2, G4 and G5 of the bug list (`docs/bugs/BUGS.md`), for version 1.0. Each has a test
committed before its fix, failing there and passing after.

- **Delete and Backspace** remove the selected mark, text box or signature; **Escape** puts the
  drawing tool away (`embed/markKeys.ts`, `e2e/mark-keys.spec.ts`).
- **A drawn signature** is upright on a turned page (`vite/embedPatches.ts`), as a typed or
  picture one was already (`e2e/signature-saved.spec.ts`).
- **Filled forms in the saved file** (`e2e/form-written.spec.ts`): Arabic digits stand one in each
  box; ✓ and letters the form's own font lacks are drawn; Flatten takes in the signature, stamps
  and words typed on the page, and leaves comments; radio buttons drawn one after another are one
  question (a new one starts when the tool is put away and taken again); a file that gains a form
  through typed words has its list of fields.
- **"Remember these for next time?"** steps aside while a signature or mark is being put on the
  page (`e2e/learn-details.spec.ts`).
- **The seven faults of the section below** (rows J1 to J7), same branch: ticks and chosen options
  are in exported pictures and every page our own engine draws (`shown_appearance` in the patched
  hayro); an Arabic field name is saved as typed (`embedPatches.ts`, `rebase.rs`); a radio button
  given another's name joins it, unasked; a page asked for in a long file is reached though the
  view is resized on the way (`embed/journeys.ts`); Edit › Find has the cursor in the search; the
  shortcuts sheet shows the keys the person chose; a field's first button has a name in English.
- **Four more, found on the way**, each with its own test: letters lost when a field's properties
  are typed quickly; a page number being typed replaced by the page on screen; a mark lost for good
  when Undo was pressed while its deletion was being written; a field's name already in use asked
  about, or refused, in English in the Arabic app.
- **Tried, and where:** the web build in headless Chromium on Linux, and the engine's own tests.
  Nothing was run on Windows, a Mac or a phone. The iPhone app gets the digits fix with its
  next engine build; it does not pass the extra faces to `forms.fix_appearances`, so a ✓ in a
  field there is as before.
- **Rows L3, L4, L8, J24 and J25** (same day, same branch, on version 1.0 as joined in PR 165):
  - Marks nested 100,000 deep are read as fast as marks side by side; with text inside them
    Accessibility had run out of memory (`standards/scan.rs`, `hayro_backend.rs`,
    `tests/nested_marks.rs`).
  - A switched-off button can be read in every look, light and dark, and a main one is plain until
    there is something to do (`e2e/off-buttons.spec.ts`: 3.5 to 1 or better; it was 1.06 at worst).
  - Fill & sign, Comment and Redact show the tool in the hand as the one that is on; Fill form
    fields is on when nothing is, and pressing it puts the tool away (`e2e/one-tool-on.spec.ts`).
  - A box marked not to be shown on screen is not drawn, and is still printed when it is for paper
    (`pages.for_paper`, `tests/drawn_states.rs`, `e2e/print.spec.ts`).
  - Escape in a field's properties puts the tool away; a new name is a step of Undo; leaving a box
    unchanged is not (`e2e/field-properties.spec.ts`). Linking two fields that share a name is
    asked about first (one Undo takes it back since the section at the top).
  - Found on the way: since ticks are drawn (row J1), a tick with a mark in its picture cost the
    whole page its `/ActualText`; `marked.rs` now chooses a box's picture as the renderer does.
  - Seen, not fixed here: with the machine busy, a page typed right after a search is closed is
    sometimes not gone to (about 1 in 20). PR 158 has it cured (80 of 80 tries, its own report):
    keep its `embed/journeys.ts` and page box when the two are joined.
  - The help guides' pictures were not retaken: one that shows a switched-off main button shows it
    in its old colour.
- **For whoever runs the tests:** `save-integrity.spec.ts` must not be run with
  `--fully-parallel`: its tests write to the same file names and read each other's files.
- **For whoever runs the tests:** `save-integrity.spec.ts` can be run with several workers now.
  Its tests wrote to the same file names and read each other's files, which once looked like a
  signature lost on save; each worker has files of its own. All 11 kinds of mark, changed twice
  just before Save, are kept by a test there.

## Opening and saving: eleven faults (2026-12-31, A11 to A17 and B1 to B4 of `docs/bugs/BUGS.md`)

- **Work that could be lost, now kept:** work brought back after a crash keeps its safety copy
  until it is saved, and never takes the place of newer unsaved work in the same file (it opens
  beside it as "… (recovered)"); Discard drops only what was offered; restoring an earlier version
  asks first; Earlier versions keeps the file as it was, whichever tab was looked at; pages dragged
  onto a protected document leave its password on.
- **Files and tabs:** on the desktop, a document saved under a new name is that file from then on
  (its tab, its next Save, Recent); a file someone else changed is read again when it is opened
  again, or, with unsaved work in the tab, that is said; two different files of the same name and
  size both open; tabs on a drive that is not connected stay (`src-tauri/src/drives.rs`); up to 24
  tabs come back, not 12.
- **Tried, and where:** `apps/web/e2e/open-save.spec.ts` (16 tests) and the save, tab, cloud and
  recovery specs, in Chromium on Linux; the desktop ones against a stand-in host. The host's own
  part has unit tests, run on Linux. **Not tried:** the real app on Windows or a Mac, a real network
  share, or a mapped drive that comes back while ZOOD is open.

## Speed and memory for 1.0 (2026-12-31, draft pull request 158 onto 149)

- **Done:** tab switches take half the time; closing a large file gives its memory back; a file
  left unsaved is no longer rewritten every minute; search after scrolling through 2,000 pages
  takes 8 s, not 78; the Mac's engine no longer spends 11 s on the page sizes of such a file. The
  numbers, before and after, are at the top of `docs/testing/benchmarks.md`.
- **A fault found on the way:** the viewer's queue could run an edit after the save that was
  asked for after it. Fixed, with `packages/ui/src/embed/engineQueue.test.ts`.
- **A page asked for right after a file opens is gone to** (J16 on the bug list): the opening zoom,
  and a bar or panel changing the size of the view a moment later, put it back on page 1. It waits
  for the zoom (`home/pendingPage.ts`), and `embed/journeys.ts`, taken from pull request 160, sees
  it there. That file changed here: take this version of it when the two are joined.
  Most of these jumps had one root: every message that comes up above the pages makes the view less
  tall, and the viewer then set the same zoom again and scrolled back (`embed/steadyZoom.ts`). The
  page box holds still while a number is typed or selected in it, follows the wheel, and names the
  page asked for when several are whole on screen (G11).
- **Left alone:** the small desktop windows load the whole interface; at most 9 MB each to gain.
  Office conversion into the engine: after 1.0 (`docs/architecture-assessment.md`, R5).
- **Slower than before:** opening a file again after the last one was closed, by 0.2 s on the
  79 MB scan, because the engine starts anew.
- **Not tried:** any number on Windows, a Mac or a phone. Export to Word of 2,000 pages, which
  did not finish in 10 minutes on 2026-12-21, was not tried again.

## Files shared to ZOOD (2026-12-31)

- The owner's report: a file shared on the iPhone showed a check mark, then was found low in the
  list when he opened the app. Cause: the share extension and `takeInbox()` kept the file's own
  modification date, and My documents sorts newest first by that date. A shared file is now
  stamped with the time it arrived (`Shared/Arrivals.swift`).
- iPhone and iPad: one new file opens by itself when ZOOD is opened, unless the person is busy in
  another; several stand first on Home under "Just added", each marked New until opened. The check
  mark says to open ZOOD. Apple gives a share extension no supported way to open its app, so it
  offers an optional notification instead (asked once, off until allowed, also in Settings).
- Over a file that just came in, on iPhone, iPad and Android: Sign, Autofill, Summarize, Ask AI.
  Nothing is summarized until the person presses it. On the iPhone, Autofill works with no AI
  model too (`WordListEngine`, the desktop's word list); before, its button did nothing.
- Android: several PDFs shared at once each open in a tab; they used to go to Combine
  (`packages/ui/src/arrivals/`). There is no "Just added" list there: the tabs are that list.
- Proven in a phone-sized Chromium by `e2e/shared-files.spec.ts`, with a stand-in for the Android
  host. The iPhone side is checked by `ArrivalsTests` and `ArrivalsUITests` in the `iOS compile`
  workflow; see the pull request for its result. Not tried on a real iPhone, iPad or Android
  phone. The share sheet itself is not driven by a test.
- Joined with PR 149 and PR 155 for version 1.0. The iPhone's word list now follows PR 155's rule
  too: a box that names somebody else is never filled with the person's details, whichever model
  answers. Not brought to the iPhone: a value too long for its box, and a date written as the box
  asks (`fit.ts` on the desktop).
- Raise the iOS version before the next TestFlight build: 0.3.0 is on the App Store.

## Faults left over from earlier builds (2026-12-31)

Four entries of the bug list (H10, H12, H13, H14), each tried first on the branch as it was.

- **No longer happen, nothing changed:** typing into a drop-down, a list's Arabic rows after
  Save, and a session that fails to save without a word. Their tests in `form-fill.spec.ts` and
  `failures-are-told.spec.ts` pass on the branch before this work.
- **Two options of a list clicked quickly** are both kept (`vite/embedPatches.ts`): the second
  click used to start from the list as it was before the first had been written.
- **Fit width fits the width** in middle-sized windows, the desktop app's first one (1280 px)
  among them: an A4 page there opens at 123 % and not 82 %. Where fitting would pass 150 % the
  whole page is still shown, on purpose: at 1500 px, or with the thumbnails hidden.
- **Quit, close and Update now ask the page about unsaved work at that moment**
  (`src-tauri/src/quit.rs`, `updates/unsaved.ts`) in place of trusting the last count it sent.
  Words typed in Edit text or Add text and not yet applied count too. A window that does not
  answer in 3 seconds is said to be unchecked; it is never taken for "nothing to lose".
- **Tried, and where:** browser tests in Chromium on Linux; the quit ones against a stand-in
  host. The real desktop app, built on Linux: a letter typed and the window closed at once asked,
  Cancel kept the letter, and with nothing changed it closed in under a tenth of a second.
  **Not tried** on Windows or on a Mac. The Mac's Cmd+Q goes through the same question but was
  not pressed.

## The iPhone and iPad app in Arabic (2026-12-31, same branch)

- About 200 texts had no Arabic, so an Arabic reader saw English: half of the tour, Help and its
  guides, Quick tools, Sort with ZOOD, Ask ZOOD, the AI sheet, cloud drives. Xcode does not call
  that an error. All have it now, in the words the desktop uses.
- `scripts/ios/check-arabic.py` fails when any text in the Swift source has no Arabic, or when the
  Arabic takes other values than the English. It needs no Mac: the `web` job runs it on Linux, and
  `iOS compile` runs it again over the keys the compiler itself found (`--stringsdata`).
- What the engine refuses was shown as its own English with its code ("E_EDIT: …"). It is said in
  words now, in both languages (`CoreError.errorDescription`); the code stays for the tests.
- Signing's "Place" was the Arabic for "put it here"; it is its own text now ("Location", المكان).
- Ask ZOOD on the iPhone did not take "اكتب عرضًا تقديميًا عن …" for a presentation. It does.
- What a cloud drive itself answers (Microsoft's or Google's own sentence) is still shown as it came,
  in English.

## Every feature that had no test now has one (2026-12-31, branch `claude/project-thread-cd0d5e`)

The feature map listed features nothing had ever tested. Seven new browser specs do what a person
does, save, reopen and look at the file, in Arabic and English where words matter:
`comment-marks`, `stamp-and-signature-kinds`, `versions`, `form-field-kinds`, `large-file`
(420 pages, 20 MB), `help-sheets`, `kept-settings`. The rest of the list was already covered by
`settings-behaviour`, `signature-saved` and `tools`. 50 tests: when written, 40 passed and 10
failed, each on a proven fault. All seven faults were fixed the same day (the section above), and
the 50 pass there. What the 10 found:

- An Arabic field name is saved garbled (text field, check box, drop-down).
- Two radio buttons given one name both stay chosen (Arabic and English).
- Ticked boxes and radio buttons are missing from pages ZOOD's own engine draws (Export to pictures).
- In English, a chosen field's first button is named by a code, `annotation.widgetEdit`.
- The Keyboard shortcuts sheet goes on teaching the old keys after a command is given new ones.
- Edit › Find opens the search without the cursor in it; Ctrl+F and the toolbar do put it there.
- Opening a tool within about a second of a jump to a far page stops the jump halfway, while the
  toolbar still names the page asked for.

Seen, not judged a fault: the stamps are in English only in the Arabic app. Run on Linux, web build
only; not on Windows, macOS or a phone.

## Faults left over from earlier builds, the second round (2026-12-31)

G6, G7, H5, H9, H15, H16, H18 and one Windows row, the same day as the first round above:

- **End and Home always arrive** (`embed/readingKeys.ts`), pressed in the middle of Page Up's glide
  too, and so does the key pressed straight after them: for about a tenth of a second the browser
  drops it, so ZOOD moves the pages itself while it holds them. In "One page at a time" the side
  arrows count from the page just turned to.
- **Turning a page or changing tabs leaves the marking toolbar and the page panel as they were.**
- **AI summaries** come from the best model on the computer, and from the pages themselves while
  one request can hold them: `docs/local-ai.md`, "Summaries, measured". A computer with none of
  Ask ZOOD's models is now offered a larger download than before (2.0 or 3.4 GB, was 1.1).
- **Windows, the open command** is written with the program's path in quotes
  (`src-tauri/windows/hooks.nsh`), and **very many files** chosen in Explorer reach ZOOD in several
  command lines and one window (`shell-ext/src/menu.rs`, `src/quick.rs`).
- **The nine tests that failed on his Mac** were faults in the tests: they pressed one system's keys
  whatever system they ran on. They now say which (`runsOn` in `e2e/helpers.ts`), and
  `ZOOD_POSE=mac` runs a spec with the browser saying it is a Mac.
- **No longer happen, nothing changed:** the confusing lines in Settings (every page of Settings
  looked at), and Convert failing once on Windows in October. That one was never pinned to a file:
  43 files went to every format in the engine, and two files to seven formats in the real app on
  Linux, without a failure.
- **Tried, and where:** Linux only. The open command was checked in what the real installer
  compiler writes, not by installing; the many files with 40 launches of the real app on Linux.
  **Not tried** on Windows or on a Mac.

What the checker met while testing the second round (G12 to G14, and two tests):

- **"One page at a time" shows one page (G14).** A window wider than the page had the next page in
  it too, and at 1920 wide two whole ones: the page box said 2 on opening and Space went on by two.
  `embed/pageStrip.ts` sets the pages of EmbedPDF's strip half a window apart and the page in the
  middle, and keeps the page when the window, the layout or the turn of the pages changes (choosing
  this layout on page 40 used to show page 1). Zoomed out by hand, more pages come into view.
  A page gone to is looked at again when the view lies still and brought to the middle: keys in one
  breath, or a window resized during a turn, left it beside the middle. Moved sideways by hand the
  strip stays where it is left.
- **A key counts from the page gone to (G18)**, until the view rests there. On a slow computer a jump
  arriving late said the page before, and Page Up with the right arrow a quarter of a second later
  came out as one key (about 1 run of eight keys in 44 at a quarter of the speed; 0 of 132 after).
- **In Arabic this layout opened a file on its last page (G17)**, since the strip became longer:
  `holdReadingEdge` keeps the right edge of a wide page in view and took the strip for one. It now
  leaves the strip alone.
- **A page key turns the page every time (G13)**: PR 158's fix, taken over as it is.
- **The key after End or Home (G12)**: for 1.2 seconds after the pages lie still, ZOOD does it itself.
  On a slowed and busy computer 3 presses of 160 were lost before, none of 160 after.
- Tests: the end of a text box is reached without a key (`caretToEnd`), as no key does it on both
  systems, and Ctrl+W is pressed where the page says it is on Windows.
- Not tried on a real Mac or on Windows.

## Pictures of several pages, and files left out, on the iPhone (2026-12-31, row J15)

- A TIFF of many pages gave its first page only, and a file that could not
  be used was dropped without a word: in Combine, in Pages › pictures, in the scanner, in the
  share sheet and in the Shortcut. Every page of a TIFF is a page now, and what was left out is
  named (or counted, where a photo has no name). One damaged or protected PDF no longer stops the
  others from being combined. The reading is in one place, `WarraqCore/Sources/PicturePages.swift`.
- Found on the way: a HEIC photo put among the pages was refused, because the engine does not read
  that kind; it is turned into a JPEG first. Sort with ZOOD could put originals away although one of
  them was missing from the merged file, or a part from the split; it now does all or nothing
  (by reading; there is no test for that one).
- `iOS compile` can be given a commit from before a fix and the names of tests: it runs them there
  too, and fails when they pass, so a fix and its proof share one wait for a Mac.
- Proven on GitHub's iPhone (run 53011194673): the 8 tests of `PicturesTests` all fail on the code
  before the fix. With it 7 passed and one found a fault in the fix itself: a TIFF with a small copy
  of its first page lost a real page. The first correction was wrong too (run 53024763879: page 1, the
  copy, page 2, and page 3 lost): the iPhone leaves the copies out of its count but not out of its
  places. Each page of such a file is now read by itself; the test gives every page its own width.

## The owner's notes of 2026-12-31: four more problems, and what was built for each that day

He met four problems while filling in and signing a scanned form on Windows, and said more notes
are coming. They were checked against 0.4.45 and against the pull request below: **neither fixes
any of them.** They are written up, with what was tried and what a fix needs, in
`docs/backlog/owner-notes-2026-12-31.md`. He asked for the list first and said go the same day.
Built is not released: each part goes into version 1.0 once a checker has passed it.

- **N1.** On a scanned form nothing finds the places to fill: field detection reads only what a
  page draws, a scan draws one picture, and Fill & sign never runs detection anyway. *Built the
  same day: see "A scanned form is filled in from My details" above; how well the places are
  found is in `docs/testing/scanned-forms.md`.*
- **N2.** Text added to the page cannot be handled afterwards. Edit › Add text: no move, no
  delete, and a longer correction shrinks the letters. Fill & sign › Type on the page: it can
  be moved and binned once clicked, but nothing says so and the Delete key does nothing.
  *Built the same day, with N3: "Text on a page is moved, changed and deleted", below.*
- **N3.** Edit text does not feel like Acrobat (no details from him yet): a design job. *Built
  the same day, with N2.*
- **N4.** The ring's scissors (Extract pages) asks for typed page numbers beside twelve small
  pictures that cannot be clicked. He expects to pick the pages themselves. *Built the same day:
  "The scissors open the document", below.*

- **Tried, and where:** N1 to N3 in the web build of this branch, in headless Chromium on Linux,
  with made-up files. N4 was read in the code only: the ring exists only in the desktop app.
  Nothing was tried on Windows, on a Mac or on a phone. His PC runs at 200% scaling, which may be
  part of N2 and cannot be reproduced in a cloud session.
- **Also changed:** the three rows of `docs/testing/feature-map.md` these reports touch said
  "none found, low": they now name the gap, and its count of high-risk features is 27.
- **The method he asked for the fixes** (same day): the pstack rules for coding agents and five
  prompts that each end in a check. The method is taken. (Later that day he had the plugin
  installed on his Mac, and for this fix work he asked for many agents that check each other's
  work, in place of one at a time.) It is written out at the end of the notes file and, in short,
  under "Tests" in `CLAUDE.md`: steps first, reproduce before and after, every claim labelled
  measured, inferred or guessed, proof on Windows where the problems showed, a break-it review
  before "done", and his five checks.
- **Waits on the owner:** a try of each on his PC; what "like Acrobat" should cover beyond what
  is built; whether N4 can also mean cutting out part of a page.

## Text on a page is moved, changed and deleted (N2 and N3, 2026-12-31, branch `fix/text-screen`)

"After I write it I can't move it, I can't delete it, I can't change anything about it." Not
released.

- **What a person can do now, in Edit** (text they added and the document's own alike). A click
  chooses a text and shows its tools beside it: Move, Smaller and Larger with the size between
  them, Delete text. A drag moves it, and so do the arrow keys (Shift goes further) and Move
  followed by a click; Delete or Backspace takes it away. A second click opens it: the words are
  typed on the page itself, in the face, the size and the lines they will have, and a handle on
  the end edge says how wide the lines run. A longer correction runs on at its own size where it
  used to shrink. Every step is one Undo. The words of a scan's picture say why they cannot be
  moved; they can be deleted.
- **In Fill & sign › Type on the page and Comment › Text box, the same.** What is typed is there
  from the first letter, starts where the page was clicked, wraps at the edge of the page, and
  stays chosen with its tools. A form is filled by clicking and typing, place after place: the
  tools keep above the text, off the place that comes next, and what is typed right after a click
  on the next place is typed there.
- **A number alone** (an ID number, a date) has no letter that says which way it runs: it stands as
  the text nearest to it does, so in an Arabic form it ends at the click and not on the label.
  "Type on the page" stays on from one text to the next, and its button in the panel says so.
- **Whose key it is.** The chosen text hears Delete, Backspace, Enter and Escape with the keyboard
  nowhere in particular, but never while something is open over the pages: a window, a menu, a
  pop-over, the slides while presenting, or one of the viewer's own menus and windows
  (`isCovered` in `shell/typing.ts`, `isForPages` in `embed/textView.ts`). Until it asked, Delete
  took the text away behind the open Print window, and Backspace, which turns back a page while
  presenting, did the same.
- **How it is built.** In the file, a text that is added, changed or moved is a marked block of
  its own at the end of the page (`text.add`, `text.move`, `text.delete`, `text.scale`,
  `text.replace`, `text.room`: `packages/core/API.md`; `warraq-pdf/src/text_blocks`), so moving it
  again does not touch the rest of the page. On screen, `edit/` holds what both ways of typing
  share: `blockGeometry.ts` (the rules, no element in it), `ToolCard.tsx` (the tools' place),
  `useHand.ts` and `followPress.ts` (a drag, with the page pulled along at its edge), `lift.ts`
  and `pageInk.ts` (the text off its page while it is in the hand), `TypingBox.tsx`. The reading
  view's own layer is `embed/EmbedTextLayer.tsx`; two small changes to EmbedPDF's viewer are patched in
  while it is built (`vite/embedPatches.ts`), each with a test that fails when the viewer changes.
- **Run on Linux:** the engine's own tests, 736, the 48 of `text_blocks.rs` among them; 1,888 unit
  tests of the interface, types and lint clean. In a browser: `added-text.spec.ts`,
  `typed-on-page.spec.ts` and the four specs that share their code, 79 of 79; `save-integrity`,
  `lifecycle` and `saving`, 50 of 50; ninety deletes in a row; and the 22 specs of everything else
  that uses Edit or typing, 239 tests. Two of those failed while the machine ran other browsers and
  a build beside them, and passed 10 of 10 and 5 of 5 alone, as they do without this work: in
  `read-aloud.spec.ts` Pause was pressed after the short stand-in voice had finished, and in
  `reader-basics.spec.ts` ("viewing: continuous") End right after Page Up was not followed. The
  second is an older fault (measured: a slowed browser misses it without this work too), repaired
  in pull request 163.
- **Joined with version 1.0** (pull request 165) by hand where both had changed the same place.
  - Undo is the document's one history ("Undo and Redo", above): a text added, moved, changed, made
    larger or deleted is one step of it, taken back after Edit was left as well, and Ctrl+Y makes
    it again. In Edit an Undo takes its turn among the changes asked for around it
    (`stepHistory` in `AppContext.tsx`), so a move, Undo and another move in one breath are made in
    that order; Undo's buttons no longer go grey while a change is on its way.
  - Escape while words are typed on a page in the reading view keeps them and puts the tool away, as
    it does for every tool there ("Keys on marks" in this file); Cancel gives them up. In Edit,
    Escape gives up what was typed, as it always has.
  - A box that is still open, with words typed in it or the text carried off its place, counts as
    unsaved work when the program is closed (`data-unapplied`, read by `unsavedNow`).
  - What neither side could test alone is in `e2e/text-in-history.spec.ts` and in
    `e2e/quit-unsaved.spec.ts`.
  - Run on Linux on the joined tree, version 1.0 as it was just before the scanned form came in: the
    engine's tests, 810 passed, 7 left out by design; the interface's unit tests, 2,488 passed; in a
    browser the 37 specs of text, keys, Undo, saving, forms, signatures and comments, 355 tests. The
    faults those runs found were in tests: pages open larger in version 1.0, so a press low on a
    page needs the whole page shown first.
- **At the edge of the page** (row D5, fixed after the check): a text stops a hundredth of a point
  inside it. It used to stop on the edge itself, and the file rounded it to 0.0001 pt past: whole to
  look at, but programs that leave out what is off the page read "age" for "Page". Measured with the
  engine and poppler, every text of 25 pages (made-up and real, upright and turned) dragged three
  times to each edge: a letter was lost in 96 of 826 saved files before and in 6 of 605 after. Those
  six are two fully vowelled Arabic lines whose last mark the font draws from a point 1 pt off the
  page, its ink on the page: another cause, there before too, and left as it is. Pushing on against
  the edge no longer changes the file, so Undo has nothing invisible to take back. Larger is not
  offered where the letters would end past the edge by however little.
- **Taken up again at once** (row D7, fixed after the check): a text let go and grabbed again just as
  the page caught up with it did not move, and the page did not come along at the edge of the view.
  What was on screen a moment ago said that nobody held it, so it was let go of. Each is asked as it
  is now. Real mouse presses at 51 moments after a drag, on a zoomed page at 200%: 4 did nothing
  before (184 to 216 ms after), none after. The outline, too, stays round words that are in the hand
  while the page catches up: it stood as far off as the first drag had gone.
- **Limits.** (A link box and a line drawn with the words go along with them since the next day:
  see the next section.) Two spaces in a row become one
  in the document's own text. A block with a set width that
  is corrected on the iPhone, which sends no width, can still shrink.
- **Not tried:** Windows (his PC is at 200%: the tests run at that scaling in a browser, not in
  WebView2), a Mac, and the iPhone app, which has the engine's part and none of the screen's; its
  Swift was not compiled here.
- **Waits on the owner:** a try on his PC, and what else "like Acrobat" should cover.

## Edit: what stands beside a corrected word stays as it was (2026-12-31 to 2027-01-01, rows L31, L32, L33, L43, L60 and D8)

Found by the checkers once the work above was in version 1.0: one letter corrected in an address,
a list or a table changed the lines round it. Not released.

- **A line ends where its writer ended it (L31).** Edit took lines close under one another for one
  running text, so "Gate 4" and "Riyadh 11564" came out on one line, and the cells under a
  corrected one slid up out of their rows. `warraq-core/src/line_ends.rs` now tells of every line
  whether it ran out of room or was ended there: by the room the next word would have had, by
  numbers and bullets before the words (a letter, or a small shape as browsers draw them), by what
  stands beside the line, and by how the sentence goes on. An ended line is a `\n` in the text
  `paragraphs` gives, and each cell of a table is a text of its own (`tables/prose.rs`). Made to
  be broken by another checker: 152 of 152 texts whole on its pages, and of 554 corrections on 90
  fresh pages 16 touch another line, where 79 did.
- **Words stand on what is behind them (L32).** A word corrected in a dark heading row came out
  white on a white patch. What the words stand on is looked for where they are (`ground.rs`), and a
  longer word may run on over its band, and past it where it can still be read.
- **A line under words, or through them, goes with them.** Moved, sized, corrected or deleted:
  the line the page draws for them is found in the page's own content (`word_lines.rs`, in
  `warraq-pdf` and in `warraq-core`), and new words get it where the old ones had it. A table's
  rules, and the line of a form that an answer is written on, stay.
- **Bold, red, larger and raised words stay so (L33).** One letter corrected in "Date: 1 May" took
  the bold off "Date:", because a text was written again in what most of it is set in. Each word is
  now drawn as the one it stands for was: its font, colour, size, lean, outline, and how high it
  stands (`word_looks.rs` and `said.rs` in `warraq-pdf`; `carry.rs` in `warraq-core` compares the
  words). A file holds only the letters it uses: where nobody wrote a bold "i", the word comes in
  another font of the text made heavier, or in the font the host gives. In the sample files 47
  texts have such words, and every one of them lost some of it before.
- **Four leftovers of that, on pages saved from a website (L80 to L83, 2027-01-01).** A browser draws
  the letters of a web font in fonts of its own, many to one family, so a word of two of them had no
  one look and a new word took its neighbour's colour: they count as one font now. Bold that the
  browser made of a family without one is called plain in the file; it is told by the real font of the
  same name beside it. A typewriter word keeps its own font in a text that is not in one, and a
  paragraph in Cairo, Amiri or Inter is corrected in that very face, so a number no longer shrinks
  (`fontMatch.ts`). Links go along with their words when these are corrected, moved, made larger or
  taken off (`word_links.rs`); a link on two lines has a place on each, and a button or a card stays
  where it is drawn. Sample: `tests/fixtures/edit/web-page.pdf`; tests: `edit_web_page.rs`, and in a
  browser `edit-looks.spec.ts`. Limits: bold made by a browser is told only where the page has plain
  words of that family too; a typewriter web font, or a typewriter word with a letter its font lacks,
  comes in the given font. Not tried on Windows, a Mac or the iPhone.
- **Separate lines with no bullet stay lines (L143, 2027-01-01).** Sentences one under another, and verses, were
  taken for one paragraph where each was about as long as the next, and a corrected word moved words up a line.
  Three more things tell them apart where there is free paper beside them (`line_ends.rs`): the next word had
  room on the line; each line ends a sentence or begins with a large letter; or none of four or more ends one.
  On 1,120 made pages, half of them with paragraphs, lines joined wrongly went from 526 to 224 and paragraphs cut
  wrongly from 229 to 252 of some 2,300 each; of 2,008 real PDFs 8 are read otherwise. Limit: a narrow box of several short
  paragraphs without room between them is still a guess. Sample: `tests/fixtures/edit/separate-lines.pdf`; test:
  `edit_separate_lines.rs`. Not tried on Windows, a Mac or the iPhone.
- **Telephone numbers under each other stay on their lines (L219 and L245, 2027-01-02).** Lines that are as long as
  each other by what they say (numbers, rooms, codes, a label with a date) were taken for a text set out to both edges, so a
  corrected number moved the others between the lines; and a card of "Tel: ...", "Fax: ..." ran together in a cell as wide as
  its words. Two lines that are one long number each, with a short label or none, or the same but for their numbers, are
  each their own now, however narrow their column; and lines count as set out to both edges only where their spaces
  differ (`are_entries`, `were_filled` in `line_ends.rs`). A sentence that lists numbers runs on through them: its
  lines stop after a comma or a dash, or hold several numbers that look alike. On 492 PDFs (the first 12 pages of
  each) 54 pages are read otherwise: numbers and dates that ran together are on lines of their own, though a line of
  other words under them ("Due: 14/06/2026", "Order 118") can still run on. In a cell as narrow as its numbers a longer
  one still takes a second line. Sample: `tests/fixtures/edit/alike-lines.pdf`; test: `edit_alike_lines.rs`. Not tried
  on Windows, a Mac or the iPhone.
- **Two more of these (2027-01-01).** PDF to Word and Excel asked another question about bold and did not
  know of the browser's own: nearly every Arabic heading of a page printed from Chrome, ZOOD's own
  guides too, came plain (96 of 452 sample pages). Both ask `PageFonts::holds` now
  (`made_bold`). And a corrected number took its size from the width of the old one, so 3,400.00
  came at 10.9 in a column of 12, and 12 beside it at 12: a text of figures is now set as tall as
  its figures were (`size_matching_figures` in `warraq-core/src/text.rs`), within 3% in Arial's and
  Calibri's widths. It is never set larger than it was, so in a serif column, where Amiri has lower
  figures, it still stands a little lower. Sample: `tests/fixtures/edit/web-table.pdf`; tests:
  `edit_web_table.rs`, and in a browser `convert-quality.spec.ts`. The iPhone's Word and Excel ask the
  same engine; not tried there, nor on Windows or a Mac.
- **Two leftovers of those (L130 and L131, 2027-01-01).** LibreOffice prints a variable font (Cairo, Noto
  Naskh Arabic) as drawn letters too, calls bold "Regular" and gives it no sign at all: every bold word
  turned plain when its line was corrected. How thick the letters are is measured now
  (`warraq-pdf/src/thick.rs`), against the plain font of the same name on the page, or by itself where
  there is none. Of 376 corrections on such pages 240 lost their bold before, and none now. And a link
  followed the rule of the line under words: a word typed at its edge became part of it, and a wholly
  new text kept it. Links have a stricter rule now (`carried_on_words` in `carry.rs`). The colour and the
  line under the words still go on to a word typed at the end of a text that is all link. Sample:
  `tests/fixtures/edit/drawn-bold.pdf`; tests: `edit_drawn_bold.rs`, `edit_web_page.rs`. Limit: a
  weight between plain and bold could not be tried. Not tried on Windows, a Mac or the iPhone.
- **A chart's plain words are plain (L165).** matplotlib draws the letters of its fonts itself and gives each
  the name of its face, and that font was then taken for another one of its name, beside which a browser
  makes bold (L80): every plain word was called bold in Edit and in PDF to Word. A font drawn by the page is
  not looked for there any more, and one that names its own face is what the name says. 15 of 15 plain
  lines wrong before, none after; 36,364 lines of about 2,000 real PDFs read as before. Sample: `tests/fixtures/edit/
  drawn-named.pdf`; test: `edit_drawn_bold.rs`. The measure of letters (`thick.rs`) has eleven cases in `hostile.rs`.
- **Bold beside another weight of the same font is bold in Word export (L167).** LibreOffice draws each weight of a
  variable font in a font of its own, under one name, and all of that name had to be bold for any to be: one light word
  on the page made the bold ones plain. Each letter says now which font it is in (`Looks::objects`), and that one is
  measured. What is measured for a page has an end (`MAX_DRAWN`, `MAX_READ` in `thick.rs`): three thousand made-up fonts
  of long letters would have taken minutes. On the third judge's pages 144 bold words of 144 are bold that were plain.
- **Links on a page LibreOffice printed go with their words (L166).** It makes a link of each row, takes the place
  to press over the white at a row's end, and begins a later row's where the row above ends; Chrome makes one of each
  piece in another font. Such links stayed behind when their line was corrected, or went on to words beside them.
  `word_links.rs` knows those places now, makes one link of pieces side by side that go to one address (`join`), and
  keeps a place off the row beside it; a note's mark taken off its word ("report [7]") keeps its link (`find_parts` in
  `carry.rs`). On the third judge's nine pages every link that lay on wrong words is right; one is still taken off on
  purpose when the text round it is written almost wholly anew. And a row a little too full, in the page's own font and
  with a word of another colour at its end, had all of the squeeze on its last blank: two words ran together and read as
  one ("ourhandbook"). Every blank gives its share now (`coded` in `said.rs`). Sample:
  `tests/fixtures/edit/office-links.pdf`; tests: `edit_office_links.rs`. Not tried on Windows, a Mac or the iPhone.
- **Words that are shown as drawings are seen after a correction (L60).** Where a font has no bold
  face, Google Docs and older Chrome fill the letters' outlines, and write the words over them in
  no strength (`/ca 0`), to be found and copied; today's Chrome paints a title's running colours
  through a mask of its letters, and does the same. Edit wrote the new words as the unseen ones
  were: they were in the file, and nobody could see them. What is seen is tied to its words now
  (`word_shapes.rs` in `warraq-pdf`), by standing right before them, or by the letters in its mask.
  It goes with them when they are moved, made larger or deleted, and new words have its colours
  and are as heavy. Where nothing tells whose a drawing is, and over a scan, what was there is
  covered and the new words have the colour the page shows; they were black, on a dark band too.
- **A space that the program left out is read (L43).** Chrome, for a font with several weights in
  one file, and Google Docs leave out spaces; only the distance between the letters shows them.
  "011 555 0199" was read from its wrong end and written so into the page as soon as another word
  of its line was corrected. The reader now compares a gap with the spaces the page does draw
  (`spaces_left_out` in `warraq-text/src/extract.rs`). This reading is everyone's: search, export,
  read aloud and Ask ZOOD too.
- **The keyboard** stays with a text that is added right after another was deleted. A text grabbed
  again before the page has caught up with its last move sets out from where it is now (D8).
- **Samples**, each with what was typed beside it: `tests/fixtures/edit/line-ends.pdf`,
  `browser-lists.pdf`, `beside-a-text.pdf`, `variable-fonts.pdf`, `words-as-shapes.pdf`,
  `gradient-titles.pdf`, and the scripts that make them. Tests: `edit_lines.rs`, `edit_ground.rs`,
  `edit_looks.rs`, `edit_unseen.rs`, `undrawn_spaces.rs`, `text_blocks.rs`, and in a browser
  `edit-underline.spec.ts`, `edit-looks.spec.ts`, `edit-unseen.spec.ts` and `added-text.spec.ts`.
- **Limits.** Paragraphs with no space, indent or short last line between them are one text. A dot
  beside every line of a text, at the lines' own distance, is taken for a list, as the eye takes
  it. Steps numbered in a coloured circle, and notes with an icon and almost no space between them,
  can still be cut or joined wrongly (16 of the 554 above). Columns closer than 1.6 times the size
  of their letters are read as one. On a band that changes colour a longer word wraps. A heading
  set very wide and alone in its line is read letter by letter.
  Of the looks (L33): letters set wider apart or stretched are drawn as the font has them; where the
  only font given is a bold one, plain Arabic words beside bold ones come bold; two figures over
  each other (SO₄²⁻) come beside each other, each on its own side; and of a text with more than 64
  looks the rest are drawn as most of it. Of words shown as drawings (L60): where the drawing does
  not stand right before them, the new ones are not made heavy. Titles whose letters are a clip that
  colours are painted through (`7 Tr`) are not read at all, so they cannot be found or corrected.
  Words that are made heavier look more so on a screen of few dots (100%) than at 200% or in print:
  the viewer draws no outline thinner than one dot.
- **Not tried:** Windows, a Mac, the iPhone. The iPhone's own Swift reads the text of `paragraphs`
  in `DocxWriter.swift`, `DocxLayout.swift` and `EditModel.swift`, which can hold a `\n` now.

## Charts on slides, and how fonts and tables come across (2026-12-31, rows H8 and H7)

- **Charts were left out when PowerPoint became PDF**: the page had a gap where one was. They are
  read now (`create/chart.ts`) and drawn as lines and shapes with real text (`create/chartDraw.ts`,
  the engine's `drawing` block): columns, bars, lines, areas, pies, rings, points, bubbles, radar,
  stock, stacks, a second axis, trend lines, error bars, labels, Arabic from right to left.
  Compared by eye with LibreOffice's drawing of the same 27 charts, on Linux. PowerPoint's own
  drawing was not at hand. Not drawn, and counted as left out: surface charts, the kinds of 2016
  (waterfall, treemap, funnel…), charts whose numbers are only in their workbook, and every chart
  in Word and Excel. 3D charts are drawn flat.
- **PDF to Word and PowerPoint gave a paragraph one look**: a bold name, a red amount, a larger
  word or the raised 2 of m² inside it came out plain, and flowing Word and the text-only slides
  lost a table's shades, colours, bold and sides. The engine tells how each stretch of a line is
  set (`export.lines`, `runs`; `warraq-core/src/line_looks.rs`, from what `warraq-render` draws),
  and the exports write it (`export/looks.ts`). An Arabic word is never cut in two, and words are
  never left in a colour that cannot be read on what is behind them.
- **PowerPoint to PDF knew one table style.** The styles a file describes are read now
  (`create/tableStyle.ts`), and the usual one in all six accents: colours, bold, and the lines
  between cells, a cell's own over its style's. Shades were darker than PowerPoint's and are not
  any more. A table's rows are as tall as on the slide, and a cell's words stand at its top,
  middle or foot as they did; before, every table came out shorter than its place.
- **Underlined and crossed-out words keep their line** in Word and PowerPoint text. A PDF draws
  such a line beside the text, as it draws a table's rules and a form's lines, so it is known by
  its place: it starts where a letter starts, ends where one ends, and is no side of a box. Over
  the page's picture it is taken out of the picture (`export.picture`, `wordLines`), or it would
  stay behind when the word is edited. Of the 189 PDFs in `tests/`, the website and the
  break-tests, only words and links that are underlined on the page were called so.
- **Still so:** a dashed or double line is drawn plain, and a cell's own margins are not read; a
  table in one of PowerPoint's other built-in styles that the file does not describe (files made
  by other programs) stays plain with grey lines; the faces the app does not carry are stood in for; the
  iPhone's own converter (Swift) was not changed. Linux only, looked at in LibreOffice.

## The scissors open the document (N4, 2026-12-31, branch `fix/scissors`)

"When you click on the scissors to cut things out, it does not open the document for you to cut
it." Not released.

- **What it does now.** The window behind the ring's Extract pages is the document: every page,
  large enough to know. A click chooses a page and another leaves it out, Shift-click takes the
  stretch, pressing and sweeping takes what it passes, Ctrl+A takes them all; the arrows, Space
  and Shift do the same by keyboard, a tap and a swipe along the row by touch. The typed list
  stays, small, and is the same choice in words. The button says what will happen ("Extract 3
  pages") and Enter does it. In Split the scissors stand between the pages: click there to cut.
  Resize and Watermark take their pages the same way. In Arabic the pages run from the right.
- **How it is built.** One component, `quick/PagePicker.tsx`, for all four; what it works out is
  in plain functions beside it (`pageWork.ts`: the tool's options are the one truth, and the
  pages and the list are both read from them; `cuts.ts`, `picking.ts`, `pageGrid.ts`,
  `pageQueue.ts`). Only the rows near the view are in the window and drawn, nearest first, two at
  a time, in at most 64 MB. `QuickPreview.tsx` and its twelve pictures are gone.
- **With it:** the window opens at 920 by 720, or smaller where the screen is (`quick.rs`); a long
  file opens sooner on the desktop, since the sizes of its pages are asked for 64 at a time
  (`core/host-tauri.ts`; not timed on a PC); a file that has gone is said to be gone, in the batch
  too, where it used to say that the result could not be saved; Rotate, Resize and Watermark no
  longer say what is not so about "every page"; one more step in the Help guide, with a moving
  picture of the real window.
- **Run on Linux:** `e2e/scissors.spec.ts`, 31 of 31. It drives the real window over the real
  engine through a stand-in for the desktop host (`e2e/quickWindow.ts`, new: nothing had ever
  clicked in this window), runs the job and reads the pages of the file that comes out. Its first
  25 all failed on the old window. Frames while 300 and 500 pages are scrolled and swept, in
  headless Chromium with no graphics card on a busy machine: the middle one 16.7 ms; at 100% none
  of 975 over 50 ms, at 200% five of 900, the longest 133 ms.
- **Not tried:** the ring, the window's own frame and size, and pages drawn by PDFium. They exist
  only in the desktop app, which was not built. `quick.rs` compiled and its tests passed on Linux
  in a small crate of its own with the rest of the app stood in for.
- **Found while it was checked, and fixed after** (rows A31, G9 and G10 of `docs/bugs/BUGS.md`,
  branch `fix/scissors-leftovers`). Several files, and one of them shorter than the pages chosen:
  the window says which pages it did not have, and stays. "2 4" is two pages (it was page 2 alone,
  in the page marks too); every list of pages is now read in one place (`piecesOf` and `parseList`
  in `batch/pages.ts`). What Extract and Split make of a file that asks for a password opens
  without one, as it always has: the window and the batch now say so. The editor's own tools say it
  since the same day (L10, the next section).
- **Left for a release:** the PDF guides and the website's help pages (`make-guides.mjs`).
- **Found, belongs to the engine:** when a page object holds a whole number too long for 64 bits,
  the engine's page list loses that page while the renderer still counts and draws it, so a tool
  that takes pages by number works on the page after the one asked for. Run with a made-up file:
  Extract gave page 4 for page 3, Delete took page 4 away for page 3. `page_count` in
  `warraq-core/src/lib.rs` is the larger of the two counts, which hides that they differ.
- **Waits on the owner:** a try on his PC; and whether "cut out" can also mean a part of a page
  (crop), which the ring does not have.

## The colour of words in Word and PowerPoint, and every browser test the Mac app's way (2027-01-01, L170 of `docs/bugs/BUGS.md`)

PDF to Word, Excel and PowerPoint was run on 179 sample files twice: with the engine as a browser
has it, and as the Mac app has it (native code, PDFium painting). Only the Mac app paints with
PDFium; the Windows installer carries no PDFium library.

- **A dark paragraph with white words in it came out all white, and small black text grey.** The
  colour was worked out from the page's picture, as the middle of all strong dots, although the
  file says the colour itself. The file's colour is now taken wherever the picture shows some of
  it (`inkOf` in `export/runExport.ts`, `INK_OWN` and `INK_NEAR`); the picture still decides
  where something else lies over the words.
- **Outline letters stay outline letters** (row L198, 2027-01-02). White letters with a black line
  round them came out filled, in the grey the picture shows of so thin a line, and bold in
  PowerPoint. `export.lines` now says the line's own colour beside the fill (`outline`), Word gets
  its own "Outline" for hollow letters and a text outline for filled ones, PowerPoint a line round
  the letters. Judge's pages: 120 of 120 lines right, 90 before; 347 of 348 of the smaller ones,
  339 before. Left: words a browser prints with an edge and no fill at all come out filled in the
  edge's colour, as before. Looked at in LibreOffice only, not in Word or PowerPoint.
  Hollow letters are written without a fill: filled in the ground's own colour, LibreOffice drew
  the fill and not the line, and a navy slide was empty. It shows them full, in the line's colour.
- **One Excel cell lost its green** on a page whose green slowly changes down the table:
  `mostColour` (`export/tables.ts`) now counts the dots near the commonest colour, not only
  those exactly like it.
- After the repair the words, the tables and the layout are the same both ways. Left: page
  pictures one pixel different in size, colours a few levels apart, and what the file gives no
  drawing for (row L159, with another job).
- **New tool:** `apps/web/playwright.computer.config.ts` runs any browser test with the Mac
  app's engine behind the web app (the command is in `CLAUDE.md`). It is not the Mac app: the
  window, the dialogs and printing are not in it.
- Ran on Linux only. The iPhone app runs the same converter from `converter.js` once pull request
  171 is joined: build that file again after this change (`build:phone-converter`).

## Conversions and scans (2026-12-31, PR #152)

The break-test of that day found conversions with wrong values and scans that came out blank or
unread. Not released.

- **Scans.** Numbers in a table and numbers beside names are read (a second look at the page had
  lost them all), with English ticked or not. Arabic digits (٤٥٨) are read for the first time, by
  a small network of our own (`packages/ui/models/README.md`: how it was made, what it reads and
  what it does not). Words have spaces between them when copied. A page with small print along its
  foot is still a scan, and a page deleted while the scan is read stays deleted. Dirt on a page is
  not read as words or numbers, and a blank page with only dirt on it is named as not read.
  Tables of short names and small quantities are read (Tesseract dropped most of their lines,
  before this work too), 91.1 no longer comes back as 911, and a page with print too unclear to
  read is named in the result, in Scan & OCR and in a batch.
  Dates and numbers made of 1s (11/11/2026, 11,111) keep them all: a 1 that was not read is put
  back where its stroke stands in the picture, and the page is named. In the Inter typeface some
  dates such as 11/11/2011 are still misread, on pages that are named.
  Numbers inside the lines of a table and in brackets are checked against their print too (110 was
  saved as 10, 11,100.00 as 11,700.00, «(11)» as 11). On a Mac the dot of a letter was taken for a
  line of its own and saved as a «0» the page does not have; a dot inside a line is no line now.
  Lengths, areas and weights keep their number («120م» was saved as «0م», «12كم» as «2م», "12m" as 1200,
  in tables and in sentences, and not every page was named): the unit is found by its print, which is the
  same all down a column, and the number beside it is read by itself (`ocr/units.ts`, 2027-01-01). «120م²»
  and «2.5م» too. On a Mac every «كم» of a table came back as «م»: the stroke of its «ك» tells them apart.
  «سم», «لتر», «طن» and «كغ» are told from their number by how they hang under it and read alone; a cell's frame
  is no longer part of its print, and numbers in frames are read better for it. 250g was 2509 and 15L «15ا».
  Percent signs, minus signs and first points keep their place (`ocr/edges.ts`, 2027-01-01): 15% was saved
  as 1596 in a table and as 9015 in an Arabic sentence, -7 as 7, .5 as 5. In an Arabic line the sign stands
  on the left of the number in print and is written after it. A dash alone in a column of numbers is kept.
  Lengths and weights in Arabic digits («١٤٥م», «٤٧٬٣٨٥كغ») are read as well (`ocr/arabicUnits.ts`,
  2027-01-02): of 504 values on 15 pages 150 were right and 466 are, and amounts such as «٨٦٬٩٥٨» are no
  longer left out for a doubt. «٥٠» was saved as ٥ and nobody was told. Counts with a word («٨ علم») are no lengths.
  What still cannot be told names the page: two numbers in one cell, a ٧ that touches its «كغ», a unit that no cell of its column was read with («50كغ» in one black-and-white test),
  11% and 2.5% on some pages.
- **Conversions.** Excel numbers, times and "ر.س" amounts are printed as Excel shows them; totals
  Excel saved without a result are said, not silently blank; Word letterheads keep their pictures
  and get no borders; tables without lines keep every row when their cells wrap.
- **Sort** puts files away only when the one PDF made of them holds all of each.
- **Where it was proven.** Linux, web build. The invoice number his Mac doubled
  (INV-2026-0042), 22,144.29, 11/11/2026 and the Arabic numbers also on GitHub's Apple-silicon Mac. Nothing on Windows, and
  the iPhone app reads scans with Apple's reader: of this it only gets the spaces between words
  and the kept signs, which the engine writes, and that was not tried there.
- **How a scan is read differs a little from machine to machine** (Chrome and WebAssembly draw
  and add up slightly differently), so a scan test that passes on Linux can fail on a Mac. Moving
  the test page by a pixel or two shows the same misses on Linux: do that before calling a change
  to `ocr/lines.ts` done, and read pages nobody tuned it on: a repair of «V» and «IV» once made
  a whole column of sevens into them, and only a judge's fresh page showed it.
- **Known limits:** about 1 in 34 Arabic-digit numbers is not read or read wrong; handwriting is
  not read; on a very dirty page a speck can still, seldom, be read as a number. A single ٠ in a
  cell is not seen. A V, IV or II alone, or an S that is a 5, can be read as the other; the page is
  then named. A code or an unsure number alone in its cell is read three more times and the
  readings compared (`ocr/codes.ts`); an L alone in a cell is often not read, and the page is named.
  Lengths with an Arabic unit («4م», «40م») are read in part, and the page is named for the rest.
  `pdftotext` joins a number to the Arabic word after it («911غرام») in any PDF, one
  printed by Chrome too; Chrome's own reader and ZOOD give «911 غرام». A number read wrong
  with as many digits as the print has is not noticed: amounts off a poor scan need checking.
- **A damaged chart** (found by the checker) took the whole presentation with it. Now it is drawn
  without the limits that make no sense, or left out and counted.
- **Arabic that ZOOD writes, read by other programs** (H25, found by the checker). Chrome, Poppler
  and others read "الرشكة" for "الشركة" and "السالم" for "السلام" in PDFs made here, so search and
  copy were wrong everywhere but in ZOOD. They take a right-to-left word as it stands and turn it
  round letter by letter, and a glyph that says two letters, or is pulled under its neighbour,
  comes out in the wrong order. `/ActualText` does not help. Every such letter now has a glyph of
  its own in the embedded font (`warraq-pdf/src/letters.rs`), with the same drawing. It covers all
  that writes text: made PDFs, added text, Edit, form values, headers and watermarks, a scan's
  text layer, a signature's words. Every pair of letters in ten fonts, 13,680 words, is right in
  Poppler, PDFium, pypdf and pdfminer; `other_readers.rs` keeps it so, and
  `tests/readers/score.py` asks the programs themselves. Files made before keep the fault. The
  checker read 1,922 words of its own with six readers and passed it. Still so: a haraka on the
  last letter of a word ("جداً") comes out beside its word in MuPDF and in Firefox's reader, which
  hang a mark on whatever was drawn before it. The other order was tried and breaks every reader.
  Not tried in Adobe Acrobat or Apple's Preview.
- **H₂O** (H24) beside a raised 2 is one word with its 2 lowered. A line with a larger word stands
  in its place. Words after a blank on a form stay after it: two such lines were taken for a table.
- **A small line close under or over a large one** (H27) is read as its own line, in every tool that
  reads text: "Annual Report 2026" with a tight caption came out letter by letter mixed. 469 PDFs
  read before and after: 5 differ, 3 of them repaired, one gained a space, one is a manuscript's
  broken OCR, broken in both.
- **Table rows written twice in flowing Word** (H28), and in text, Markdown and HTML: a line that
  runs through several cells of a right-to-left row was written in its table and again under it.
  Words doubled on pages with tables: 364 before, 16 now, none lost.
  The checker sent back 22 rows of one guide whose words the page parts elsewhere than its cells
  do; that repair then lost the numbers beside a chart, which stand level with its table and say
  what one of its cells says. Now only the cells a line really runs through can take it, piece by
  piece, and a line outside every table is never dropped. 252 PDFs converted before and after, the
  checker's charts among them, and their letters counted against the page's: none lost.
- **A table with text beside it** (H30) had every row written twice in flowing Word. Same cure.
- **A table's last row written once more** (H33), when the text beside it stands a little lower, when
  the row is thinner than its words, or when a cell's words run out over its edge. What a cell's text
  is drawn over now counts as the cell, and lower words are cut from the line they were read into.
  261 PDFs converted before and after: five differ, each by the doubled words alone.
- The iPhone's converter is not joined yet, so none of this is on the iPhone.
- **A large first letter** (H31) landed in the middle of its paragraph; it is read with the first
  of the lines beside it. **SO₄²⁻** came out as "24-" raised in one piece: the 4 is lowered, and
  the 2- raised. 405 PDFs read before and after: only such lines changed.
- **The riyal's new sign, ⃁** (U+20C1, 2025; J27). PDF to Excel kept "⃁ 500" as text, so it could
  not be added up; now it is a number shown with its sign. It was also lost from every PDF made
  here, because no bundled face had it, and words put on a page, edited text and headers drew an
  empty box for it and for ✓ ☐ ★ → and other signs. `scripts/fonts/add-signs.py` gives Amiri,
  Cairo and Inter the signs they lack; `typed_signs.rs` keeps it so. The iPhone app bundles the
  same files. A sign or an emoji none of them has is still an empty box in added text, and the app
  now says so. The sign read from a scan was not tried.
- **A search hit opens at its page, however long the file takes** (L25). Two causes. A zoom set just
  after the file opened took the view back to page 1: cured by the page-jump work (J16), which the
  tree it was found on did not have (28 of 85 openings wrong there, 0 of 89 here). And a file that
  took over 20 seconds to appear always opened on page 1, with "Page 3" in the toolbar when another
  file was already open: a page asked for now waits until the file is loaded, five minutes at most,
  and stays with that file: another one opened meanwhile was sent to its page.
  A file that did not open at all (damaged, its password not given, a Word file no PDF could be made
  of) left its page to the next one too: the page is now part of opening (`OpenOptions.page`).
  Linux web build only; the slow file is a fast one held back, not a real long one.
- **A file being opened was lost when something else was done before it was ready** (L77, on
  2027-01-01; 0.4.45 has it too by reading): another tab clicked, a second file chosen, or the document
  on screen closed, and on a slow or busy computer the file never opened and nothing said so. The
  newest still comes in front; the one overtaken now gets its tab behind it (`openBehind` in
  `state/AppContext.tsx`), asks for its password when that tab is clicked, and is named if it cannot be
  read. It still comes in front when nothing else is on screen, when it was sent here to be signed,
  printed or asked about, and when it is work brought back after a crash. A tab's password typed once
  is kept with the tab, also for one brought back from the last run. Tests: `open-then-tab.spec.ts`,
  `open-from-outside.spec.ts`, `recovery.spec.ts`. Linux web build only, with the engine held back half
  a second; not tried on a slow Windows computer.
- **The same file chosen twice in a blink could get two tabs** (L112, 2027-01-01, new with L77's repair):
  both openings woke together and each asked whether the file had a tab before the other had made one.
  `openBehind` asks again when the tabs changed while it looked. Test in `open-then-tab.spec.ts`.
- **A font chosen that has none of the letters** (H32): Arabic with Inter chosen was drawn as boxes
  in added text, edited text, headers and watermarks, and so was Russian or Greek with Amiri or
  Cairo. Such words are now drawn in the bundled font that has most of their letters, and the app
  says which ("Inter does not have all the letters of this text, so it is written in Cairo").
  `edit/faceCoverage.ts` lists what each font has (`scripts/fonts/coverage.py` writes it; a test
  compares it with the files). The iPhone's half is not joined yet. Still so: one text is written in one font, so Arabic and Russian in the same line leave
  boxes for one of them, and the app says so.

## What is taken from a protected file says that it opens without a password (2026-12-31, L10)

A file that asks for a password was opened with it, pages were extracted in Organize, and the new
file opened for anybody. The only words were "The pages were saved as a new file." The same silence
was in Split, pages dragged to a new tab, pages inserted from a protected file, Combine, Export (to
Word and the rest, by itself and as a step of a batch), tables saved from the AI tool, a report on
two versions, and the archive (PDF/A) and print (PDF/X) copies. Not released.

- **The choice, the same as for the quick window (G10): it is said, the copy is not protected.** The
  file that was opened keeps its password. A copy with a password nobody asked for is one more file
  its receiver cannot open.
- **How it is said.** One line above the pages: "“Contract.pdf” asks for a password. What was taken
  from it opens without one." It stays until it is closed, whatever tab is open by then
  (`shell/OpenCopyNotice.tsx`, `state/openCopy.ts`). Undo takes it away with the pages that were
  inserted. Export and the archive and print copies say it where they say what else changed, and the
  batch beside the files' names.
- **Who asks for a password.** `asksForPassword` in `state/openCopy.ts`: a password was typed to open
  the file, or was given to it in Protect. A file that only limits printing or copying opens for
  everybody, before and after: nothing is said. Nor for an attachment saved out of a protected file:
  it is a file of its own, exactly as it was put in. Nor when Save was cancelled.
- **Flatten form** refuses a protected file, as before, and now says why.
- **Tests:** `e2e/protected-copies.spec.ts`, 13 (12 failed before), `batch/protectedCopies.test.ts`
  (every step of a batch on a protected file, with the real engine) and two in the engine
  (`pdfa.rs`, `pdfx.rs`).
- **Not tried:** Windows and a Mac. **Not done:** the iPhone and iPad app. Its Extract, Split, Merge
  and batch are written in Swift, and nothing in them says this (read in the code, not run).

## The second reliability wave, joined onto 0.4.45 (2026-12-26, branch `claude/project-thread-cjhshp`)

Where things stand: desktop **0.4.45** has been on the stable channel since 2026-12-21
(`DOWNLOADS` in `website/js/story.js`); the table under "What the owner has in hand" is of
2026-12-01. Nothing in this section is released: it is one pull request against `app`.

- **What it is.** Six branches of fixes written on 2026-12-21 never reached `app`: the session
  that wrote them ran out of its allowance, and 0.4.45 was shipped from another thread. They
  are joined here onto today's `app`, one at a time. Where 0.4.45 had already fixed the same
  thing, the shipped fix stays and only what the branch adds is brought.
  - Whole-job browser tests and measurements: `e2e/lifecycle.spec.ts`, `scripts/bench/`,
    `docs/testing/benchmarks.md`, `docs/architecture-assessment.md` (rebuild or repair).
  - Settings: every setting proven or fixed (`docs/testing/settings-proof.md`).
  - Opening a file from outside, Windows and Mac: one decision at start-up from the queue of
    waiting files. `scripts/ci/open-check.ps1` and `.sh` install the built app and open PDFs
    through the shell, in `desktop-release.yml`, `desktop-windows.yml` and, since
    2026-12-31, the Windows and Mac jobs of `ci.yml` on every pull request.
  - Failures are told: `core/failures.ts`, the guard `core/silentCatches.test.ts`, the host's
    `kept.rs`.
  - Reading: Arabic selection, one click follows a link, typed drop-downs, reading keys;
    Arabic list boxes drawn by the engine (`warraq-pdf/src/appearance.rs`).
  - Save safety: `state/docTruth.ts`, `readDocument`, `markSaved(generation)`,
    `embed/embedWrites.ts`. 0.4.45 passed 14 of the 29 tests in `e2e/save-integrity.spec.ts`:
    a page deleted and saved in the same breath was still in the file, "Edited" was lost
    between tools, a change was lost when another tab was chosen at once. All 29 pass now.
- **Found while joining, each fixed with a test that failed first:** pages from another file
  were refused after any page was deleted or added (`lifecycle.spec.ts` c3); a signature
  turned and deleted in the same breath stayed in the saved file; saved signatures were
  written over a store that could not be read; My details saved while unread replaced
  details that turned out to be readable.
- **Run on Linux (2026-12-26):** typecheck and lint clean for the whole workspace; the
  interface's unit suite 1,742 passed, 11 skipped; the 44 conversion checks passed. Every
  browser spec (70 files, 524 tests): 496 passed, 25 skipped by the specs' own rules (21 are
  the design pictures, which run only when asked for), 3 failed. All three were the tests,
  not the app, and pass after being put right: two hostile-link tests still pressed Go to
  Link first where one click now follows a link, and one clicked a layout tile in hand, which
  bobs and so is never "still" for Playwright (it passed by luck on the day it was written).
  Engine, as GitHub's `rust` job runs it: the whole workspace 676 passed, 7 ignored, none
  failed (29 test programs); fmt, clippy on all targets and the wasm32 check clean. Desktop
  host (not changed since it was run): 366 passed and 1 failed
  (`library::tests::an_unreadable_folder…`, which cannot pass as root, the container's
  user); `desktop_contract` 19 passed; fmt clean; clippy stops on two items in `ring.rs`
  (`DragKey::from_code`, `drag_key`) that only Windows and macOS use, and is clean beside
  them (GitHub lints the host on those two systems only). The rest of GitHub's `web` job:
  the web host's unit tests 20 passed, the extension built and Chrome packed it, and Ask
  ZOOD's six scripted checks (`e2e:ask`) passed.
- **A test that failed on GitHub, not here.** `signature-saved.spec.ts` "a typed signature
  turns by the buttons alone" failed 4 of the 7 builds of 2026-12-21, the last build of `app`
  (2dd90d54) among them, with no signature offered after a reload. The test reloaded in the
  same instant the signature was made, before it was written (measured: kept 10 to 30 ms
  after the press returns; in a browser slowed six to eight times the reload won 1 time in
  6). No person closes the app that fast, so the app is left as it is and the tests wait
  until the signature is kept (10 of 10 slowed eight times). A slow store was tried too: the
  picker opened before the store answered still shows the signature when it does. When the
  click-through fails on GitHub, each failed test's `error-context.md` is now kept as the
  `warraq-e2e-failures` artifact: this failure had left one line to read.
- **The two open checks held five mistakes before their first run.** `open-check.ps1` and
  `open-check.sh` were written on 2026-12-21 beside another version of the host and have
  never run on a real machine. Run here whole and unchanged against a stand-in app
  (2026-12-26), each failed a correct app: the Windows one read the program up to the first
  space of the command Tauri registers without quotes (`...\Local\ZOOD`), the Mac one
  looked for the rank "Alternate" (the released app declares "Default") and waited for
  "opened by the system" (this host says "finder opened"), and both waited for the saved
  file to be "opened in front", which the app says only of a file from outside. All five
  are corrected, and `desktop_contract.rs` now holds the checks to the words the app says
  (it fails with the scripts as they were). The run is kept: `scripts/ci/dry-run/open-checks.sh`
  runs both checks three times each (a correct app must pass; an app that does not bring
  the second file to the front, and one whose save fails, must fail at that step only), in
  about two minutes, as root and as an ordinary user here, and as the new `open-checks` job
  of `ci.yml` on every pull request. It proves the checks' own logic, not the installer,
  the registry, the shell, Launch Services or the app.
- **Not run anywhere:** Windows, macOS, iOS, Android. The first real run of the two open
  checks may still need fixes in what a stand-in cannot show, and they have no
  `continue-on-error`, so a failure stops that build. The host's macOS-only and Windows-only
  code compiles only on CI; it was read line by line for this branch, which proves nothing.
  Seen while reading: Tauri's installer registers the open command with the program's path
  unquoted (`C:\...\ZOOD PDF\warraq-desktop.exe "%1"`), so a program named `ZOOD.exe` beside
  the folder would be started instead. Fixed 2026-12-31: the hook that runs after Tauri's
  lines writes the command again with quotes, and `open-check.ps1` asks for them.
- **Fixed since (2026-12-31, below):** Quit pressed in the same breath as a change went unasked.
- **Waits on the owner:** the repository public for the pull request's checks and a test
  build (GitHub runs neither while it is private); a hand test of the installer on a real
  PC; his word before a release. He agreed to the switch on 2026-12-31. A cloud session
  cannot make it (changing the repository's settings is refused there), so he presses the
  button himself, and is told the moment the builds are down so it can go private again.
- **From his ask of 2026-12-21, elsewhere:** Quick View on Windows (Space on a file in
  Explorer shows it; more kinds of file on the phones) is draft pull request 150, from
  another thread (branch `claude/project-thread-e73lo4`). It changes the same host, settings
  and language files as this one: whichever is merged second takes the other in first. The
  plan he asked for (rebuild or fix, the Rust question) is a document in the project, drawn
  from `docs/architecture-assessment.md`.

## Quick View, and more kinds of file on the phones (2026-12-26, branch claude/project-thread-e73lo4)

The owner asked on 2026-12-21: what Quick Look does on a Mac, on every Windows PC that has ZOOD
PDF (most staff are on Windows), and more kinds of file than PDF on iPhone, iPad and Android.

**What was written**

- **Windows: Space on a file shows it.** In File Explorer or on the desktop, with a file picked,
  Space opens a preview beside it; Space or Esc closes it; the arrow keys and the mouse move to
  another file and the preview follows. PDFs show as pages; Word, Excel, PowerPoint, web pages,
  Markdown, CSV and TIFF go through Create PDF in memory and show as pages; pictures, text, sound
  and film as they are; a zip as its list of names (nothing is unpacked); anything else as a card
  with its name, size and date. "Open in ZOOD PDF" (or "Make a PDF") is the one button.
- **Old Office files and the rest** (added 2026-12-31, the owner: "view any type"). `.doc`,
  `.xls` and `.ppt` of 1997 to 2003 show their words and tables, not pictures or layout
  (`packages/ui/src/peek/legacy.ts`, written here from Microsoft's published formats; damaged
  files are fuzzed in its test). What ZOOD cannot draw (HEIC, Photoshop, drawings) shows the
  picture Windows itself has of it, where that PC knows the kind (`quick_view/thumbnail.rs`).
  Still a card: RAR and 7z, Office files older than 1997, protected Office files.
- **How it works** (`apps/desktop/src-tauri/src/quick_view/`, `packages/ui/src/peek/`): the
  ring's own watcher (`ring.rs`, a look every 15 ms, no hook, no key is ever swallowed) sees
  Space only when the file list has the keyboard (not a rename box, the search box or the
  address bar), no modifier is held, and nobody typed a letter in the last second (typing a name
  to jump to it). The preview window never takes the keyboard, so File Explorer keeps working
  under it. The selection is read in-process through the shell's COM interfaces (tabs of
  Windows 11 and the desktop included), with the older PowerShell route as the fallback. Only
  the one file shown is let into the window's file scope. A file kept only in the cloud
  (OneDrive) is not downloaded until the person asks. Over 200 MB a card is shown.
- **Settings › Quick tools › Quick View** (Windows only, on by default), known to Ask ZOOD's
  settings book; a Help article (no pictures yet); a third part, "Look with Space", with live
  practice in the tour's quick tools chapter, announced as new on Windows only
  (`sinceWindows` in `tour/chapters.ts`, `TOUR_VERSION` 19).
- **Android:** the app now offers itself for Word, Excel, PowerPoint, text, web pages, CSV and
  Markdown ("Open with" and Share); the web build already turns those into a PDF. The copied
  file gets its ending from its type when the name has none.
- **iPhone and iPad:** the app offers itself for Office files, text, sound and film; a file that
  is neither a PDF nor a picture opens in Apple's own previewer inside the app
  (`Library/OtherFiles.swift`), from a private copy that is deleted afterwards.

**What was run, and where** (a Linux cloud session)

- Passed: the interface's typecheck and lint; vitest for peek, i18n, tour, support, Ask ZOOD's
  coverage and settings book, the host bridge and the CSP test; `e2e/quick-view.spec.ts`
  (4 tests, the real engine, the host stood in) for PDF, Excel, picture, text, zip, cloud-only
  and damaged answers, in Arabic and English.
- Compiles, not run: the Windows code was type-checked and passed clippy for
  `x86_64-pc-windows-gnu` in a scratch crate with the same `windows`/`windows-sys` versions;
  the portable part of `quick_view` ran its 6 unit tests in a scratch crate. The desktop host
  itself does not build in a cloud session.
- **Not run at all:** Windows itself. Nobody has pressed Space in File Explorer with this. The
  Android and iPhone changes were not built here (no SDK, no Xcode): CI on the pull request is
  the first proof, a real phone the second.

**The check on real Windows** (`scripts/ci/peek-check.ps1`, 2026-12-31): the Windows build now
presses Space in File Explorer on a real desktop, goes through the kinds with the arrow keys,
and tries renaming, searching, the desktop and the editor button. Results and pictures are in
`peek-check/` on the `ci-logs` branch.

**Known limits:** it works only while ZOOD PDF is running. So on Windows "Keep the quick tools
ready" (Settings › Quick tools: the app starts quietly at sign-in) is now on unless the person
turned it off; a PC where that switch was ever saved keeps its saved choice, and a Mac is
unchanged. It takes effect from the first time the new version is opened; the preview is scrolled with the
mouse, not the keyboard; the Help guide has no pictures and the website's help was left alone
until this is proven on Windows; the iPhone share extension still takes PDFs only.

## Reliability round of 2026-12-21 (PR #147, carrying #146)

- The owner's eight reports (double-click open, form drop-downs, Settings layout, signature
  kept and turned, My details learning, drop panel pointer, conversion, AI summary) are fixed
  in #146. Pre-release desktop-v0.4.43 was built from #146's head on 2026-12-21; it is not on
  the stable channel. Copies are in the project files (installers-0.4.43).
- The second wave from `docs/testing/sweep-2026-12-21.md`, at the owner's request split
  across parallel agents: D1 Save after Organize waits for the page view; D2 unreadable My
  details are never saved over; D4 signature without initials; D5 wheel and Page Down in One
  page at a time; D6 Edit text undo/redo restore file copies; D7 Ctrl+A selects the page's
  text; D8 page box names the range; silent-failure rows 5 and 13 to 18 (settings that said
  done without saving); macOS Finder opens (RunEvent::Opened, PDF document type).
- Proven on Linux only: typecheck, lint, 1,540 interface unit tests, the desktop crate's
  tests (with a stubbed ONNX link). Not run on Windows or macOS; the macOS-only code was
  never compiled here; CI on #147 is the browser and Windows/Mac proof.
- My details learning, CI failure `learn-details.spec.ts:225` (2026-12-21, wave4-learn): the
  card never came because EmbedPDF's late focus effect put the cursor back into the field
  after it was left (fixed by 04e2a1da; without that patch it failed 4 of 4 here). Under CPU
  load a second fault showed: the view settling after Fill & sign opens scrolled the page and
  hid "Typed before" for good with the cursor still in the empty field. It now follows the
  field and hides only when the field leaves the view (`watchFocus`, `forms/embedForms.ts`).

## Edit text and form fields (2026-12-21, branch wave4-editfield)

- The owner's HR form: in Edit text, a click on a drop-down opened the paragraph editor on
  the whole row, labels and values ("Manager score 5 Category … 0.50"). Cause: the engine
  read the text drawn by annotations (a filled field's appearance) as page text; and since
  such a piece has no page text operator of its own, `edit_view` kept the whole page's lines
  uncut, so labels and values became one paragraph. Saving after Fill & sign never
  flattened the fields.
- Fix: Edit reads the page's own content only (`Reading::Page`; hayro-interpret patch 4
  splits out `interpret_annotations`). Search, Export, Compare and AI read as before. In
  Edit text each field's box takes the click and says to use Fill & sign.
- Proven on Linux: engine tests, the Arabic gate, browser specs edit-form-fields, editor,
  form-fill, prepare-form, edit-pdf, edit-font. Not run on Windows or macOS.

## What the owner has in hand (2026-12-01)

| Platform | Latest | Where this comes from |
|---|---|---|
| Windows and Mac (the website's downloads, the full edition) | **ZOOD PDF 0.4.42**. Windows 10 or 11, 64-bit; Mac with Apple silicon only. Installed apps update themselves from the stable channel | `DOWNLOADS` in `website/js/story.js` (merged 2026-11-16, pull request #139). The files and the update channel are in the public repository `MFvision/ZOOD-PDF-downloads` (`docs/updates.md`) |
| Mac App Store edition (the lighter one, for people who search the store) | Built on the owner's MacBook and sent to Apple with his written yes on 2026-11-18; a rebuilt copy with the cloud drives followed on 2026-11-21 | The project's notes. Not in this repository's workflows, and its state at Apple was not rechecked today |
| iPhone and iPad | **0.3.0** on the App Store (https://apps.apple.com/app/id6816571917), live since 2026-11-18 | The project's notes; `apps/ios/project.yml` says 0.3.0 |
| Android | On Google Play since 2026-11-06, package `sa.zood.pdf` | The project's notes; `apps/android/README.md` |
| Website | https://pdf.zoodrealty.com, published from `website/` on `app`. Last published 2026-11-25 from commit `8bf9edf` | The `hostinger` branch's last commit |
| Web app and Chrome extension | No hosted copy and no store listing. CI builds both on every pull request | `.github/workflows/ci.yml` |
| Microsoft Store | Not published. The package route is written (`docs/store.md`) and waits on the owner's Store account | The project's notes |

**The owner's rule on the two Mac editions (2026-11-18):** the website's Windows and Mac downloads
stay the full edition at the same links. They are never pointed at the App Store.

## What blocks work today

1. **GitHub Actions stopped from 2026-11-16 to 2026-11-25, and works again since 2026-12-01.** The
   repository went private on 2026-11-16, and a private repository pays for its build minutes; in
   those days every run ended within seconds. If that returns, pull requests show no checks: say
   so in the report, and run what a Linux session can run. `docs/updates.md` describes building a
   release with the repository made public for the build.
2. **Mac notarization.** Apple answers "Team is not yet configured for notarization" (refused again
   on 2026-11-16). Only Apple's Developer Program Support can switch it on; the owner has a case
   open. Until then the website's Mac download shows Apple's warning on first open.
3. **GitHub's default branch is still `claude/zood-pdf-foundation-nh5t9y`**, an older rebuild with
   no shared history. A cloud session clones it and must move to `app` (`CLAUDE.md`, "Start here").
   Waiting on the owner: GitHub › Settings › General › Default branch › `app`.

## The desktop releases so far

Read from the GitHub tags and the `release/*` branches on 2026-12-01.

- 47 versions were built (tags `desktop-v*`), 0.1.1 to 0.4.42. Each has a branch
  `release/desktop-v<version>` at the commit it was built from, and each one released to everyone
  has a branch `release/stable-v<version>` too.
- The last ones on the stable channel: 0.4.37 (2026-11-10), 0.4.39 and 0.4.41 (2026-11-15), 0.4.42
  (2026-11-16). 0.4.38 and 0.4.40 were testing builds only.
- Since 2026-11-16 the installers are published in `MFvision/ZOOD-PDF-downloads`, not here.

What each version changed is not written in this file: each release names the commit it was built
from, and `docs/STATUS.md` stops at 2026-10-31.

## The clean-up of 2026-12-01 (the owner's audit request)

The owner asked for an audit of what could be removed or simplified, then chose its first three
steps. Done in one pull request:
- **Removed, with no change in behaviour:** `release.yml` (a `v*` tag was never pushed),
  `prototypes/`, the website's Docker files and `pack.sh`, the unused engine libraries `pdf-writer`
  and `log` (four crates), the desktop command `ask_run_tool`, nine functions with no caller.
- **Builds:** one Rust version in every workflow (`docs/ci.md`, "Rust version"); `ci.yml` runs on
  `app` after each merge; Android builds from `app` and by hand only; the voice lab by hand only.
- **Guides:** the website's Ask ZOOD guide was October's while the app had November's. The site now
  has the app's copy, and `packages/ui/src/support/guideCopies.test.ts` fails when a guide, step
  picture or film differs between the app and the site.
- **Documents:** this file, `CLAUDE.md` and `docs/ci.md` brought to today.

**Checked** on Linux: typecheck, eslint, the interface's unit tests, the engine's clippy and its
wasm32 check; then the pull request's own checks on GitHub.

**Found and left alone, each a job of its own:**
- PDF to Word, Excel and PowerPoint is written twice: `packages/ui/src/export/` for web, desktop
  and Android, and `apps/ios/PDFEditor/Export/` for the iPhone. A conversion fix is not finished
  until it is in both.
- The cloud drives are written three times: `packages/ui/src/cloud/`, the desktop host's
  `cloud.rs`, and `apps/ios/PDFEditor/Cloud/`.
- The help guides, their pictures and the film are stored twice (the test above only catches a
  difference).
- 31 texts looked unused to a plain search, but three of them are built from a number
  (`tour.quickask.said2` to `said4`), so none was removed. `hostAskSettings` in `ask/settings.ts`
  has no caller, and the host's `ask_settings` command is only called from it.
- The two iPhone picture workflows share 71 lines. Not merged: it could not be run to prove it.
- 53 of the 68 `claude/**` branches are merged, and there are 86 `release/*` branches. Deleting
  them, and the old `windows-*` and `android-*` test builds, waits on the owner's yes.

## The settings proof of 2026-12-21 (the owner: "I changed settings and it broke down")

Every one of the 46 settings is now driven through the real Settings window by one browser spec,
`apps/web/e2e/settings-behaviour.spec.ts`: each value does what it says, is still there after a
restart and in a second window, and leaves the app usable. A setting added to `state/settings.ts`
without an entry there fails the spec's first test. The table of what is proven, and how, is
`docs/testing/settings-proof.md`.

- **What it found, now fixed with a test each:** a look and accent that flashed in after the window
  drew; tiles of every layout picture that could not be picked up by a click or tap; Custom menu
  buttons pushed out of the window; "Page order: right to left" that changed nothing; a tile thrown
  well outside its row when it was moved again before its glide had ended; "As last time for that file" that forgot the zoom at every restart; page
  layout and opening zoom ignored for any file that took over a quarter of a second to load; a
  recent list that stayed long after a shorter one was chosen; a name longer than 60 letters and a
  file-name pattern that emptied their fields; the To phone tile moved back up at every start; keys
  already used by Settings accepted for another command.
- **Stored settings:** a damaged entry is put right one value at a time, never all at once; a
  newer version's settings are kept for it (the language and look entry too); no tile is dropped
  from a layout.
- **Not tried, on any system:** the installed Windows and Mac apps. Nine desktop-only settings are
  proven only as far as a script standing in for the desktop app; three more (keep chats, answer
  language, undo steps) only as a value that is kept; the ring's tools and the drop panel's rows on
  their real pages, with the files in hand scripted. The table marks each. On a PC: change each,
  close the app, open it again, and see it in force.
- **Found and left alone:** five things, listed under "Known, not fixed" in
  `docs/testing/settings-proof.md`. The one that mattered, "Fit width" showing the whole page
  in a window about 1195 to 1440 px wide, is fixed since (2026-12-31, below).

## History (written 2026-10-18 to 2026-11-15; not checked again)

The first line of this file used to read: "Written at the end of a very long first conversation so
the next one can start fresh."

### What the owner had in hand on 2026-10-19

| Platform | Latest build | What is in it |
|---|---|---|
| Windows | Release `windows-20261019-1013` (PR #2, commit `58acfff`): https://github.com/MFvision/ZOOD-PDF/releases/download/windows-20261019-1013/ZOOD-PDF-Setup.exe | Everything below plus the Windows pilot, quick tools, tabs, tour, themes and the layout-keeping Word export; the core and desktop tests pass on Windows |
| macOS | Installed in /Applications from PR #2 (2026-10-19) | Same as Windows; the ring with Option/Command not yet tried by hand on the Mac |
| iPhone / iPad | TestFlight build `202610191832` | Editor with columns, kept colour and Automatic font; Word export keeps the layout (`DocxLayout.swift`, as `docxLayout.ts`), with "Word, text only" beside it; not the desktop's AI chat. Built before `pages.resize` reached the core (no iOS screen uses it) |
| Web | Builds from `main` | Same as desktop, minus installed fonts |

Since `d4b22e1`, `main` only gained documents (this file, `CLAUDE.md`, the backlog, the
PdfCraft study).

**Done and in those builds** (detail in `docs/STATUS.md`): the 20 tools on desktop/web; the
iOS app (viewer, annotate, organize, export, protect with AES-256, PAdES signatures, scanner
with Arabic OCR and the camera/skew fixes, editor, redact, forms, compare, batch, Library,
widgets, on-device AI and read aloud, welcome tour); ZOOD's real logo and the B5 icon; the
Liquid Glass and Zood themes (iOS only so far); editing a column on its own; a replaced
paragraph keeps its colour; Automatic font (A own font → B installed → C open library after a
one-time question → D closest bundled; B and C on desktop/web only); the AI assistant as a
chat with whole-document Analyze (desktop/web).

### Waiting on the owner (as it stood on 2026-10-21)
- **Mac signing (agreed for 2026-10-21)**: the desktop-v0.2.0 dmg is ad-hoc signed and its
  signature is incomplete ("code has no resources"), so other Macs will call it damaged. He
  creates a *Developer ID Application* certificate in Xcode (Settings → Apple Accounts → team
  AWV883QWPU → Manage Certificates); this Mac has only Apple Development and Apple
  Distribution. Then: sign with hardened runtime, notarize (`notarytool`), staple, rebuild the
  dmg, replace the release asset. On 2026-10-20 his Mac had the iPad TestFlight app ("محرر PDF
  2", app.warraq.ios) beside the desktop app — he mistook it for the Mac app; 0.2.0 is now
  installed as /Applications/ZOOD PDF.app.
1. In App Store Connect → TestFlight, assign build `202610052355` to himself, or create an
   internal group with automatic distribution so later builds arrive on their own.
2. Re-test on the latest Windows build: the AI chat and column editing (`docs/backlog/`
   items 1 and 5), and the fonts (item 6).
3. Before the App Store (not TestFlight): confirm the ITF Huwiya licence covers embedding in
   an app.
4. For Google Drive / OneDrive: his developer client IDs, when he wants that job.

### The Windows pilot (done 2026-10-18, PR #2, draft until the owner approves)
PDFs get a document icon (`ZoodPDF.Document`, set by `src-tauri/windows/hooks.nsh`; shown once
the app is Windows' default for PDFs), recent and starred files reopen by path
(`src-tauri/src/recent.rs`), and a second launch hands its PDF to the open window
(`tauri-plugin-single-instance`). The same PR fixed CI that was red on `app` before it: the
corpus runner's passwords, a clippy 1.99 lint, the RSA-PSS salt's DER encoding (OpenSSL
refused it), the Windows core_bridge test (hayro there by design), the Settings dialog's first
focus and the read-aloud highlight (EmbedPDF 2.x counts pages from zero).
Weekly usage: 23% before; the after figure could not be read from a cloud session (no
`get_usage` there) — read it in the Claude app.

### Added to PR #2 on 2026-10-19 (the owner asked for it all in one PR)
- **Quick tools without opening the app** (idea from Filee, no code taken): right-click files
  in Explorer (`src-tauri/src/shell_menu.rs`, HKCU keys, written at every start in the UI's
  language) or Finder (a Services entry, `Info.plist` + `shell_menu.rs`) → a small window
  (`packages/ui/src/quick/`) that compresses, converts to Word/pictures, OCRs, combines,
  rotates, extracts, protects or makes a PDF from pictures/Office files, saving beside the
  original. **Ctrl/Shift (Option/Command) + drag** files out of Explorer/Finder shows a ring of tools at the
  pointer (`src-tauri/src/ring.rs`, a low-level mouse hook on Windows, drag-pasteboard polling on
  macOS); an optional background mode starts at sign-in and waits in the tray.
- **Document tabs** (`state/tabs.ts`, `shell/TabBar.tsx`): parked tabs keep their file,
  page and unsaved changes; Organize's page drag (now pointer events, since the Windows
  webview keeps HTML drag-and-drop for Explorer files) drops pages onto a tab (copied to its
  end) or onto + (a new document).
- **Welcome tour** (`tour/Tour.tsx`): opens once on the desktop app's first run, again from
  Help → Welcome tour and Settings → Quick tools → Show me how.
- **AI**: the providers are renamed (Built into the app (recommended) / Ollama or LM Studio);
  the owner's Windows error was the Ollama choice with no Ollama installed. The error now says
  so and offers a button to switch to the built-in model.
- **Read aloud** on a page with no text offers OCR, then reads (web/desktop). On iPhone it
  reads the page's picture with Vision without changing the file — **written, not built or
  tested** (no Mac in that session).
- **Bold**: a bold paragraph redrawn in a face with no bold is drawn with an outline in its
  own colour (`ops::replace_paragraph`, `synthetic_bold`; test `warraq-core/tests/edit_bold.rs`).
- **Not tested on real Windows or a Mac**: the right-click menu, the ring, background mode and
  the tray. They compile for both and their logic has unit tests.

### The owner's test of that build (2026-10-19) and what changed
- **The ring did not open** for him (he tried Ctrl, Command and Shift). It now accepts Ctrl
  or Shift on Windows and Option or Command on a Mac, and the window is made a few seconds
  after start so the first drag finds it ready. On a Mac it no longer uses an NSEvent monitor
  (other apps' drags don't reach one); it polls the mouse button, the keys and the system's
  drag pasteboard every 30 ms, and opens for a drag of files from any app. Both platforms
  write `ring.log` (64 KB at most, no file names) in the app's data folder, saying what the
  watcher saw. The Windows workflow tries the ring for real (`scripts/ci/ring-check.ps1`:
  Ctrl+drag a file out of Explorer by synthetic input) and puts its log and a mid-drag
  screenshot on `ci-logs` (`ring-check/`); on `58acfff` the log said "ring shown" and the
  screenshot shows the ring over Explorer (the step itself still reported failure after
  that, cause not found; trust the log and screenshot). The Mac side compiles (checked standalone for
  x86_64-apple-darwin) but was **not run on a Mac**.
- **AI suggestion chips could not scroll**: they now wrap onto more lines (`ai/chat/chat.css`).
- **Themes**: Settings → Theme and View → Theme now choose Liquid Glass, Zood or Workbench on
  desktop and web (`styles/looks.css`, `html[data-look]`); the old light/dark choice is now
  labelled Appearance.
- **PDF → Word lost everything but the words**: Word export now keeps each page as it looks
  (`export/docxLayout.ts`): the page's pictures and drawing behind the text, each line as a
  text box in its own font, size, weight and colour, table cells as separate boxes (core op
  `export.lines`). "Text only, flowing" keeps the old export. Checked in LibreOffice, **not in
  Microsoft Word**.

### Quick tools, second round (2026-10-19 evening, the owner's rules)
The owner's rules (team memory `quick-tools-ux`): **no confirm pop-ups**. A tool that needs
nothing more runs the moment it is picked, and a window opens only for a password, pages, a paper
size or a mark's text, **with a live preview of the pages**.
- `quick/plan.ts`: each tool has `mode` (instant / ask / editor) and `ring`.
  - New tools: excel, powerpoint, text, split, resize, numbers, watermark, sign (opens the editor
    at Fill & sign: `open_in_editor_at`, `open_requests`), unlock.
  - New batch steps `resize` (core `pages.resize`) and `unlock` (`protect.remove`).
- `quick/runQuick.ts` is the shared runner for both the quick window and the ring.
- `quick/QuickPreview.tsx` draws thumbnails with the core's `render_page`. They show kept or
  cut pages, split's files, each page on the new paper, and the watermark text.
- **The ring runs instant tools itself**, with a progress circle, then a tick or cross
  (`ring_take`, `ring_done`).
  - Protected files go to their tool's window, which asks for the password (`ring_pick` with
    `only`).
- **Ctrl+Alt+Z (Command+Option+Z)** opens the ring at the pointer on the selection
  (`tauri-plugin-global-shortcut`):
  - Windows: Explorer's selection through Shell.Application (PowerShell);
  - Mac: Finder's selection through osascript, which macOS asks about once
    (NSAppleEventsUsageDescription).
- The Windows ring check now expects result files beside the sample, tries the shortcut, and
  does a plain drag onto the main window as a control (to tell a CI-only drag failure from a
  ring failure).
- Queued next, in order: iPhone/iPad home-screen widget (the ring's shortcut). Android: the
  owner chose "website for now". The website videos and the explainer video belong to the
  website thread.

### iPhone Duo (folding iPhone), 2026-10-21
Apple's folding iPhone (announced 2026-09-09, in shops 2026-10-23): a 5.4" outer screen that
behaves like any iPhone (compact) and a 7.6" inner screen (about 626 x 890 points) that reports a
regular size class both ways. The app adapts by size and width, not by device:
- `Document/DocumentScreen.swift`: everything the document screen has open (the tool, the sheet,
  read aloud, the AI conversation) lives outside the view, so a fold or unfold, which swaps the
  Library's phone stack for its split view, keeps it. The view holds it; the model points weakly.
- `LibraryShell`: below 900 points wide (Duo unfolded, iPad portrait) the split view is a book,
  the section on one half and the document on the other, split at the fold; an opened document
  takes the whole screen and the split button brings the Library back.
- `DocumentView`: a pane under 520 points gets the phone's bars instead of the inspectors. New
  layout **Two pages** (PDFKit two-up as a book, RTL-aware), offered only where it is wide enough.
- `.github/workflows/ios-compile.yml` compiles the app and its tests for the simulator on a
  GitHub Mac on each PR touching `apps/ios` (nothing signed or published).
- Not used yet: the iOS 27.1 SDK's own fold APIs (`reservedRegions`, `onHingeChange`,
  `ArrangementView`); they need Xcode 27.1, and the layouts above work without them.
- Not tried on a real Duo or its simulator.

### Welcome tour and app motion (2026-10-21)
The owner found the old tour boring and two-coloured and wanted it to train people. Desktop
and web: `tour/` is now a large sheet with chapters down the side (`chapters.ts`; scenes in
`scenes.tsx`): language, look and light/dark chosen in it, the website's film
(`public/film/`, WebM then MP4; the web's service worker never keeps the MP4s), an animated
"open and edit" window, a right-click demo and a ring **practice area** (Ctrl/Shift or
Option/Command + drag a sample file, same geometry as the real ring), the real phone-remote
QR (`RemotePanel`), the AI and read aloud, and a finish list. Desktop shows it once more to
people who saw the old one (`warraq.tour` version 2). `styles/motion.css` adds press, hover,
screen/panel/tab entrances, busy sheen and the sidebar mark's sheen; `components/ZoodMark.tsx`
is the brand mark with a loop. Everything stops under Reduce Motion (system or Settings).
iOS: six tour screens (a Make it yours screen and a phone-remote screen) with motion,
**written without an iOS compiler** — run `scripts/ios/build.sh` before TestFlight.

### After that (as it stood on 2026-10-21)
As he chooses, from the study's top ten (sizes there are PdfCraft's formula and run
high; our desktop jobs took 1–1.5 h of real time each): large-format printing (A0/A1 at true
scale, tiling), autosave and crash recovery, command search (Ctrl/⌘+K), and measuring. (The Workbench theme and the theme choice on
desktop and web are done.)

### Ask ZOOD taps (2026-10-21, stacked on PR #8; idea from Sentient OS, AGPL, no code taken)
- **Double tap** the tap key (right Ctrl; right Command on a Mac; Settings can pick right Alt/Option
  or right Shift) in any app: `src/ask/tap.rs` reads key states every 12 ms (a modifier alone can't
  be a global shortcut; a key held with anything else is never a tap). The focused window is
  captured (`eye::capture_front`), the island reads its words with the app's Tesseract when the
  model is text-only (`packages/ui/src/ask/read.ts`), drafts with `draft.ts` (writing style from
  Settings › AI › Ask ZOOD, Library lines from `memory.ts`), and pastes via clipboard + Ctrl/Cmd+V
  with the clipboard put back (`src/ask/hands.rs`). Never sent. Away from a conversation it shows
  up to three ideas. Write it again = app's Undo, then a new draft.
- **One tap** opens the island with the keyboard for a typed request; new action `write` puts text
  at the cursor (also for spoken requests).
- **Home › Coming up** (`ask/today.ts`, `TodayCard.tsx`): deadline lines in the Library with a date
  from 7 days back to 30 ahead (day-first, Arabic/English months, Hijri Umm al-Qura).
- Tests: `apps/web/e2e/ask-tap.mjs` (real OCR in Chromium). **Not tried on real Windows or a Mac**:
  the key watcher, window capture, paste and focus hand-back compile for both (checked standalone).

### Teaching the Ask ZOOD keys (2026-10-21)
The owner: the keys are important and no one knows them. Desktop on Windows/Mac only (where
Ask ZOOD is): a tour chapter **Ask ZOOD** (`tour/askScene.tsx`) shows the keyboard's bottom row
with the person's key lit, then three practice tabs that react to the real keys: double tap
fills a pretend reply box with a draft, one tap opens a typing box, hold shows the island
listening (nothing recorded). The page reads its own key events with the host's tap logic
ported line for line (`ask/keys.ts`, same tests as `tap.rs`); while the chapter is open the host
is paused (`ask_pause`: shortcut unregistered so the page gets it, taps ignored). Tour version 3:
people who saw version 2 get it once more, opened at this chapter. Help › Ask ZOOD keys and the
Keyboard shortcuts sheet point to it; Settings › AI › Ask ZOOD has plainer wording and a
practice button; `ask/ReadyHint.tsx` shows a one-time card the first time Ask ZOOD can answer.
iOS: nothing (Ask ZOOD is not on iPhone/iPad). **Not tried on real Windows or a Mac** (the pause
and the page's view of right Ctrl/Command).

### One tap to talk, with the screen glowing (2026-10-21, stacked on PR #18)
The owner: voice took too many steps (permissions, a download, holding three keys). Like
Claude's Mac app (Caps Lock once to start, again to stop), **one tap of the Ask key** (right
Ctrl / right ⌘) now listens until the next tap, or until the person goes quiet
(`ask/listen.ts`: 1.6 s quiet after speaking, 8 s if nothing is said; host stops at 60 s).
While it listens a click-through window over the screen glows round its edges in ZOOD bronze
and gold, swelling with the voice (`ask/Glow.tsx`, `glow.css`, host `show_glow`, label
`ask-glow`), and the island draws the voice as a moving line with **Done** and **Type instead**.
Settings › AI › Ask ZOOD › Tap once: Talk / Type a request / Nothing (talk falls back to typing
until the hearing model is in); a Glow switch. Holding Ctrl/⌘+Shift+Space still works. Double
tap is unchanged. **One-button setup** (`ask/AskSetup.tsx`, in Settings and the tour chapter):
downloads the hearing and deciding models together, then asks each missing permission in turn
(Mac: microphone via a short open of it, Input Monitoring via `IOHIDRequestAccess`,
Accessibility, Screen Recording; Windows: the microphone privacy switches, read from the
registry) and tells the host to listen. Input Monitoring matters on a Mac: without it ⌘C made
with the right ⌘ reads as a tap. Tour version 4 re-shows the Ask chapter, whose first tab is
now "Tap once: talk" with a pretend glowing screen. **Not tried on real Windows or a Mac.**

### Ask ZOOD talks back, shows, explains and does (2026-10-21)
The owner's go on the notch/Sentient OS doc (all four now). **Talk back**: answers are said in
the Read aloud engines (`speech/engines.ts`: Mac AVSpeech through the host incl. Premium
voices, Windows' own natural voices e.g. Kareem, Web Speech elsewhere), the voice and speed
chosen in Read aloud (`ask/voice.ts`). Settings › Ask ZOOD › Talk back: When I speak (default)
/ Always / Never; a tap of the key stops it. **Show me / Explain this / Do it for me**
(`ask/guide.ts`, island phase `guide`, host `ask/guide.rs`): new decision acts `show`,
`explain`, `do` (only with a model that sees). ZOOD's pointer (Point.tsx `GuidePointer`,
class `ask-pointer`) flies out of the island to each step and stays; Show me waits for the
person's click near the step (`ask_watch_clicks`, mouse button polled, 5 min max) or "I clicked
it", then `ask_look_again` retakes the picture and the model gives the next step (max 8).
Explain this asks for up to 6 parts in one look and walks them while speaking. Do it for me
clicks (`ask_click`, enigo) **only when ZOOD PDF was in front** (`focus::is_ours`); elsewhere it
points. It asks before a step or goal that sends/deletes/pays/signs (`risky`, EN+AR), and
stops with `E_MOVED` when the person moved the mouse (Go on resumes). The island moves to the
bottom (`ask_island_aside`) when a step is under it. Settings switch "Let Ask ZOOD click
inside ZOOD PDF". Tour v5: Ask chapter tab "Show me and do it" plays all three on a pretend
window; Help › "Ask ZOOD: Show Me, Explain and Do It" opens it. The quick-actions thread adds
an `organize` act and a quick decider at the top of `respond` (separate files). **Not tried on
real Windows or a Mac; coordinates depend on the vision model's accuracy.**

### Help & Support (2026-10-21)
The owner wants support with no staff, no accounts and no paid servers. F1, Help › Help &
Support, Settings › Support and a tour chapter (tour version 7) open `support/SupportCenter.tsx`.
**Ask** searches 24 bilingual guides (`support/articles.ts`) and FAQ. **Show me** and **Do it
for me** (`support/guide.ts`) find the real controls by their words and point at them or press
them. Each guide is also a PDF (`scripts/support/make-guides.mjs`, in the app and on the
website's help pages). **Report a problem** and **Ideas** go through the PHP + MySQL relay
`website/api/support/`, which runs on his Hostinger plan and files issues in a private
`MFvision/zood-support` repository. Until it is uploaded, reports go by e-mail. The weekly review
routine is in `docs/support/weekly-review.md`. **Waiting on him**: upload the relay, create the
private repository and its token (steps in `website/api/support/README.md`). After that, the
weekly routine can be switched on. Not tried on real Windows or Mac.
**Step pictures (2026-10-22)**: the owner found text-only guides unhelpful, so every guide step
that names a control now shows a picture of the real app with that control lit up, in Arabic and
English (63 pictures each), and three steps move (editing a paragraph, organizing pages, the
ring). They are taken by `scripts/support/make-shots.mjs`; how to retake them is in
`docs/support/README.md`. Retake the affected pictures whenever a screen in a guide changes.

### Known open problems (as they stood in October 2026)
- **iPhone UI tests**: 6 of 55 failing at the last full run, each a test reaching for a
  control below the fold or a duplicate identifier (theme picker ×2, Protect's Remove, form
  fields bar, AI autofill's Fill, batch save) — recordings showed the app working for three
  of them; the theme and batch ones were not confirmed.
- **iPad**: unit 205/208 (three tests assume English on an Arabic simulator); the UI suite
  was not completed — Redact's Find, drawn form-field placement and the lock tests still
  fail, cause not established.
- **Browser e2e on this Mac is flaky** ("Target page … has been closed", a different 1–2 tests
  per run, each passes alone).
- **On-device AI quality**: the 0.5B model (the only one in a browser) cannot summarize long
  documents; the 1.5B gets the gist but degrades on long Arabic summaries and rarely cites.
  Options offered to the owner: a larger on-device model, or his own Claude key.
- Convert failed for the owner once on Windows — not reproduced (ask which file and format).

### Housekeeping (as it stood in October 2026)
- The GitHub repository is **public** since 2026-10-11 (the owner's choice).
- Xcode's Apple account signs out from time to time; the owner signs back in.
- Old agent worktrees under `.claude/worktrees/` can be removed once merged; two named
  ones (`frosty-bartik-…`, `wonderful-thompson-…`) belong to the owner's other sessions.

### Quick asks and tidying (2026-10-21; idea from the Pragmatic Coder video on Jev, no code taken)
The owner: a quick action ("make these smaller", "organize my Downloads") should not need a 3 GB
model thinking. Ask ZOOD now has a **quick lane**: a small decision model, Jev-Style 0.8B
Decision v3 (Apache-2.0, a Qwen3.5-0.8B fine-tune, 529 MB Q4_K_M, pinned in `models.json` with
`"decides": true`), ranks 27 options with a probability each without writing a word
(`src-tauri/src/decide.rs`: the model's own prompt layout and " yes"/" no" readout, ported from
its Apache-2.0 Python runtime; its own thread beside the main engine, sharing one llama backend,
`ai::backend()`). `packages/ui/src/ask/quick.ts` reads the ranking: a tool, *find* or *organize*
at 0.8 or above is done at once with a one-line reply in the person's language; 0.6–0.8 shows
the usual confirm card; under 0.6 the island offers the two best guesses as buttons. Writing,
filling, summarizing, translating, showing and answering go to the larger model as before.
**Tidying** (`src-tauri/src/ask/tidy.rs`): Downloads, Desktop, Documents or the selected folder
or files, by kind, by month, renamed by date, or invoices gathered (by name, or a PDF's first
page). The host makes the plan and keeps it (the page can't name files), the island shows the
moves, **Tidy now** applies them; only top-level files move, one level down, never through a
link, nothing deleted or overwritten (" (2)" instead), each move journalled to
`tidy-undo.json` so **Undo** (button, or "undo") puts every file back and removes the folders it
made. Folders must be inside the home folder and not the home folder itself. The decider is in
Ask ZOOD's one-button setup and in Settings › AI › Ask ZOOD › Quick decider; without it asks go
to the larger model as before. Tour version 6: a **Quick asks** chapter (`tour/quickAskScene.tsx`)
and Help › Quick asks and tidying. Tests: `quick.test.ts`, `decide.rs` and `tidy.rs` unit tests
(apply and undo on a real folder), and an ignored real-model test (`real_model_picks_the_quick_actions`,
see `docs/local-ai.md`). **Not tried on real Windows or a Mac** (the cloud CPU only).

### Sort with ZOOD: files thrown on ZOOD (2026-10-24; the owner's idea)
The owner wanted a reason for ZOOD to keep running in the background: gather messy files and
let ZOOD organise them. While the app runs, a drag of files **with no key held** (from File
Explorer or the desktop on Windows, any file drag on a Mac) brings **ZOOD's drop zone** down from
the top middle of the screen, where Ask ZOOD's island lives: a black pill at first, opening into
"Drop here to sort" when the pointer comes near (`src-tauri/src/sort.rs`, watched by the ring's
own pollers in `ring.rs`, `Gesture::Dragging`). Files let go there, on the **ZOOD bubble**
(`presence.rs`), or on the ring's new **Sort** place (two files or more) open a **Sort window**
(`packages/ui/src/sort/`). The host reads each PDF's first 40 pages of words (`sort_look`); the
rules (`sort/plan.ts`) suggest **merging** a numbered series (PDFs combined, scans/pictures made
one PDF; camera photos never), **splitting** a PDF where a new invoice number or "page 1 of"
starts, **renaming** names that say nothing (IMG_…, scan0001, Document (3)) from the topic, a
short line of the first page and the date, and **folders** by topic (invoices, bank statements,
contracts, IDs, travel, medical, CVs, certificates) or else by kind. With the quick decider
downloaded, it names the topic of documents the rules could not (`sort/ai.ts`, on the device).
Each suggestion has Do it / Skip; Do all runs them merge → split → rename → folders. **Speak**
starts Ask ZOOD's one tap; the island hands the words to the Sort window (`sort_voice`), which
reads them with fixed words in Saudi Arabic and English (`sort/voice.ts`: "merge them but don't
rename", "كلها", "تراجع") and answers aloud. Safety as tidying: the window names files only by
their place in the session, moves stay inside the session's folder (one level down) and the home
folder, nothing is overwritten; merged/split originals go to an **Originals** folder; every move
and every made file is journalled (`sort-undo-<window>.json`), and **Undo** moves everything back
and removes only the files the sort made. Settings › Quick tools › "Drop files on ZOOD to sort
them" (`dropZone` in `quick-tools.json`, on by default, in the settings book). Tour version 13:
a **Sort with ZOOD** chapter with a drag-and-drop practice (`tour/sortScene.tsx`); Help › Throw
files on ZOOD to sort them (pictures `sort-*`). Tests: `sort.rs` (zone placement, apply and undo
on disk, names can't climb), `sort/plan.test.ts`, `sort/voice.test.ts`. **Not tried on real
Windows or a Mac**: on Windows the zone also comes down for a rubber-band selection dragged to the
top from Explorer (the watcher cannot tell it from a file drag); it goes away when the button is
let go.

## Ask ZOOD as one local agent (2026-11-15, PR #135)
The owner's test of 0.4.37: a message with two things did one of them, a question could end in
"I didn't catch what to do", a tick meant only that a lane had stopped, and nothing about Ask ZOOD
could be measured. The causes: a whole message went to the first word rule that matched, and an
answer was written inside a JSON decision that was thrown away when it was not well formed.
Everything stays on the device (no Claude, no keys).

**One planner for a whole request** (`ask/agent.ts`). The model reads the message once and marks
where each thing begins and what kind it is (`tool`, `answer`, `web`, `remember`, `file`, `do`),
held by a grammar to the person's own words, so nothing said is dropped. Every label is checked
against its words (`settle`): a quick tool runs only when the words name it; a label the words do
not bear out becomes a question to answer. The order is fixed (`arrange`): quick things, searches
with their files, then one answer to every question.

**A list that ticks itself** (`ask/run.ts`, `ask/checks.ts`, host `ask/made.rs`). One line per
thing asked. A tick only when its check passes: the answer written to its end in the person's
language, the made file on the disk, whole and of its kind, every row of a search tied to a page
really found, the fact reading back from memory. Otherwise a cross with the reason; the rest of
the list still runs; the card ends with a count ("3 of 3 done") and the files made, each with
Open. Files are saved in Documents › ZOOD PDF and written down by the host (`ask-made.json`): Open
opens only a file on that list. They show in the Library only when that folder is one of the
Library's folders.

**A limit, a clock and Stop on every step** (`LIMIT_MS` in `ask/run.ts`: an answer 3 minutes, a
search 6, a quick tool 10). A step stopped at its limit says so; one that will not stop within 20
seconds ends the request. **Restart guard** (`ai_health.rs`): a model that was working when the
app ended gets a strike; two within 14 days and Ask ZOOD uses the lighter model and says so once.
Settings › AI names the model that went out, and choosing the larger one by name brings it back at
once, in the island's own window too (`ask/settings.ts`: `forgiveModel`, `followStruck`).

**Answers in plain text** (`ask/answer.ts`), shown word by word; a second try when the first is
cut, empty or in the wrong language. **Memory and history** (`ask/journal.ts`, `AskMemory.tsx`,
`AskHistory.tsx`): facts ("remember that…"), every request with its steps, answer and files,
recalled by subject on later days; Settings › AI › Ask ZOOD › Request history is searched, deleted
from and cleared. **Research** ends with one best pick among the rows that are proven, and the
sheet asked for (`ask/research.ts`). **The look** chosen in Settings is on the island, the bubble,
the pointer and the glow, and follows a change (`settings/SettingsEffects.tsx`).

**Models** (`ai/device/models.json`): Qwen3.5 4B from 12 GB of memory, Qwen3.5 2B on 8 GB,
Qwen3.5 0.8B below that; the first two see the screen through their projectors. The older models
are no longer offered.

**Two exams on the real models**, both through the desktop host's own engine
(`examples/ai_stdio.rs`) and the island's own code, their replies kept in the repository and
marked again in every test run. How to run them, and what the numbers mean: `docs/local-ai.md`,
"Ask ZOOD's exams".
- How a request is read (`ask/exam.cases.ts`, 120 requests): first run 107 of 120 for the 4B and
  98 of 120 for the 2B; after the rules were put right both replay every recorded reply right.
- The work itself (`ask/exam.work.cases.ts`, 82 pieces: 42 answers, 28 double taps, 12 questions
  about a window shown as a picture). As it ships: **71 of 82 for the 4B and 63 of 82 for the 2B**.
  The first 49 pieces before anything was put right: 44 and 34. The unit tests fail when the kept
  replies fall under 80% and 70%, or when a reply is marked differently from what is recorded.

**Double tap** (`ask/draft.ts`; `draft()` and `place()` in `Island.tsx`). The model's instructions
are the ones the exam measured. What it writes goes through checks that need no model, and a
reply is pasted at once only when they pass; otherwise the card shows it with "Paste it":
an amount of money that is in nothing the model was given (`unprovenMoney`), a text that speaks
to the person as an assistant where their own message was wanted (`speaksAsAssistant`), a
terminal, a file from the Library. A signature as ZOOD, and a name under a closing that is not in
what the person wrote about themselves (`withoutBorrowedName`), are taken off. "Write it again"
sends the draft before with the request, so the next one is another one. The window reader for a
model that cannot see (`ask/read.ts`) reads a window with English lines a second time in English
alone and keeps, place by place, the reading that was surer.

**Scripted checks of the island** (`apps/web/e2e/ask-*.mjs`, the desktop host stood in for by
`askHost.mjs`): `pnpm --filter @warraq/web e2e:ask` builds the desktop interface into a folder of
its own and runs six scripts, 34 cases, in English and Arabic. GitHub's `web` job runs them on
every pull request. **Tour version 18** shows the Ask ZOOD chapter again with the list, the timer
and Stop, memory and Request history.

**Not tested**: a real WebKit and the real windows on a Mac or a PC (the scripts run in Chromium);
the real model inside the app's own window (the exams run the app's engine outside it); research
against the live internet; a computer with a graphics card; the window reader on real screenshots
(it is measured on drawn windows).

**Not finished: the list for the next update** (the owner asked for it on 2026-11-15, to look at
the week after). Prototypes for 3 to 6 and 8 were written and set aside unmeasured; they are kept
outside the repository, in the project's shared files (`ask-zood-next/`, with a README).
1. *Agreed next build.* Outlook and Planner summaries per employee through MCP after one Microsoft
   sign-in. Not started.
2. *Agreed next build.* A graphics-card tier on Windows: about a fifth of the staff PCs have an
   RTX 5090 and 32 to 64 GB; a model of about 30B chosen by itself, same installer (the Windows
   build is CPU only today). Not started; the owner helps with one test on such a PC.
3. Arabic read from a picture of the window. The 2B (8 GB Macs) answered rightly from the picture
   in 1 of 7 Arabic windows, the 4B in 3 of 7; from the window's words the same windows were
   answered well. The fix: give the window's words with the picture when the window is Arabic.
4. A day written in an Arabic window is answered as today's day by both models ("is the meeting
   today?" was answered yes). The fix: one line in the answer's instructions.
5. The window reader mixes a side list (mail folders, the list of chats) into the message's lines,
   and a reply went to a name from that list. It needs a reader that separates columns and still
   keeps a table's rows together (a first try broke tables and was taken out).
6. Double tap in chats: the model now and then speaks as an assistant, or gives the sender's own
   sentences back. The island holds the first; the second is pasted. The fix is a change to the
   instructions, written and not measured. On the words path a chat does not say who wrote which
   line.
7. The 2B's weak Arabic answers (a translation, a leap year, the date read out unasked).
8. Ten more Arabic "this file" requests for the planner exam: written, never run.
9. Later, asked for by the owner: made files in the Library by themselves, books and guides into
   the Library, hands-free conversation.

## CLAUDE.md rewritten as the full working guide (2026-11-13)
`CLAUDE.md` now covers what the product is and how it is built, a map of the folders, the
commands, the coding and design rules, the mistakes to avoid and a checklist before calling a
job done. Its commands were run in a Linux cloud session on `app` at desktop 0.4.37: lint,
1,317 unit tests, the typecheck, 642 engine tests, the wasm32 check, the engine built to
WebAssembly without the optimizer, and one browser spec (Compress, 3 tests). **Not run:** the
desktop host, the iPhone app and Android (they cannot be built on Linux), and the other 55
browser specs (nothing in the app changed). Found on the way:
- **GitHub's default branch is still `claude/zood-pdf-foundation-nh5t9y`**, an older rebuild
  with no shared history, so a new cloud session starts on the wrong tree and never sees
  `CLAUDE.md`. **Waiting on the owner:** GitHub › Settings › General › Default branch › `app`
  (`docs/updates.md` asks for the same, for the Run workflow buttons).
- **Rust 1.100's clippy fails one line of the engine** (`warraq-pdf/src/create.rs:749`,
  `needless_range_loop`), so the `rust` check is red on every pull request until that line
  iterates with `.iter().enumerate()`; with that change the engine's clippy passes. The
  desktop crate was not checked under 1.100.

## Forms that fill themselves in, and Arabic in fields (2026-12-01)
The owner filled HR's "Performance Discussion 2026" form: choosing a rating filled nothing,
and saved Arabic showed as separate letters in other readers. What changed:

- **A form's own scripts run** (`warraq-pdf/src/forms/interp.rs`): a bounded interpreter of a
  subset of JavaScript, read and walked in Rust (no `eval`, no JS engine; 400,000 steps a
  recalculation, depth and size limits). It runs calculation, validation and format scripts
  that only work with field values, with the document-level scripts (`forms.inspect` →
  `documentScripts`) as their library. Not run, and listed in Fill & sign as before: dates
  (`Date`, `util`, `AFDate_*` inside custom code), keystroke scripts of the form's own, and
  any script that uses a name nothing defines (`Program::knows_its_names`).
- **Arabic in fields**: a field filled in a browser (unjoined Arabic in a system font that is
  not in the file) is redrawn on the next save even when nothing else changed, unless the
  file is signed; a field its author drew in embedded fonts is left alone. Text too long for
  its box is made smaller (to 4 pt at most) until all of it shows; `/WarraqFit` marks a
  drawing made this way so older, cut-off ones are redrawn once.
- **Damaged files**: `incremental::xref_chain_is_sound` — a file whose `/Prev` chain leads
  into other bytes (a shorter file written over a longer one by another program) is saved
  whole instead of appended to. And `save_to_vec` no longer writes the `/Prev` of the file as
  opened into a full rewrite (it pointed readers at an offset that held something else).
- **Flatten form** (`forms.flatten`, a button at the top of Fill & sign): fields become part
  of the pages; undo goes back.
- Tests: `rating-own-scripts.pdf` (made by `tests/fixtures/forms/make_scripts.py`, no real
  data) through the core (`tool_forms.rs`, `hostile.rs`) and the interface
  (`prepare-form.spec.ts`). The real HR forms were used for checking only and are not in the
  repository: they hold employees' evaluations.
- **Still open**: redrawn fields use Amiri (a serif face), which looks different from a form
  set in a sans face; iPhone and Android do not run a form's own scripts (no recalculation
  there at all); Ask ZOOD has no command for Flatten form.

## Drop-downs and lists in forms (2026-12-21)
The owner, filling HR forms on Windows: tick boxes work, a drop-down "when you select it, it
does not work", and a choice or a tick should fill the fields that follow. Reproduced in the
web build with made-up forms (`tests/fixtures/forms/make_choices.py`); what was wrong:

- **The field did not show what was chosen.** EmbedPDF shows a drop-down as PDFium's picture
  of the field, drawn from the stored value: an Arabic option showed nothing (PDFium's field
  fonts have no Arabic), and "Finance" stored as `FIN` showed FIN — on the page and, after
  Save, in every other reader. Now the list itself is shown over the picture while the picture
  cannot be right (`vite/embedPatches.ts`), and Save draws the option's words into the file
  (`appearance.rs`: the string alone is swapped where PDFium's font can say it, else the words
  are drawn whole, Arabic joined, clear of the arrow).
- **A list's options were drawn twice**, one over the other (EmbedPDF's rows and PDFium's
  picture): the picture is left out.
- **Undo stopped at a calculated value**: a calculation's result is a history step of its own,
  and undoing it had it calculated again. `FormRuntime` now knows an undo of its own change
  and goes on to the choice that caused it.
- **A choice is committed as it is made** (it waited for the list to lose the focus), and a
  list's own keystroke script runs then (`event.changeEx`, `event.change`): forms use it to
  fill other fields in from the option chosen. A text field's own keystroke script is still
  not run.
- **Letters typed quickly were lost on a slow computer.** EmbedPDF writes a field's value at
  every key, each write several steps in its engine, begun before the last had ended; with the
  processor slowed eight times "123456" stayed "12" in two runs of three. Each write from a
  field now waits for the one before it (`vite/embedPatches.ts`, the last patch).
- **A refused value stayed** when it reached EmbedPDF's engine after the 400 ms wait (a busy
  machine): arriving late, it is checked again as the commit it is (`FormRuntime`, `late`).
- **A refused date stayed after Tab** (CI, 2026-12-21, `form-fill.spec.ts` "a date field
  refuses what is not a date", failing every run). With each key's write waiting for the last,
  the writes of the last keys were still arriving after Tab; the first of them was taken as the
  commit, the refused value was not taken back because the field "had moved on", and the last
  write then left "31/02/2026" in. A commit is now checked when the value committed arrives
  (`FormRuntime`, `arrived`). Same test, flaky: Tab sometimes pulled the cursor back to the
  field just left (EmbedPDF's focus effect ran after the next field was entered); each field
  now takes the cursor only while still selected (`vite/embedPatches.ts`, four patches).
- A refused choice is taken back (EmbedPDF chooses an option by its words; it was given the
  stored value and chose nothing). `forms.inspect` answers `optionLabels`.
- Tests: `apps/web/e2e/form-fill.spec.ts`, `appearance.rs`, `forms/run.rs`, `forms/fields.rs`,
  `formTypes.test.ts`.
- Checked, no change needed: Tab goes to the next field in the form's order; a field's set
  length and boxes (comb) hold; a date field refuses what is not a date; a read-only field
  cannot be changed; a required one is marked `required` (nothing stops a Save without it).
- **Still open**: the words of a redrawn Arabic option are in Amiri. (Typing into a drop-down,
  a list's Arabic rows after Save, and two options clicked quickly were listed here; all three
  are fixed since, the last on 2026-12-31.) Not tried on Windows
  itself: a drop-down opens the system's own list there (WebView2), which a Linux session
  cannot show.
