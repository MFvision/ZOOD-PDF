# The bug list

One list of every known fault in ZOOD PDF, kept by the checking thread ("Track and prove every
ZOOD bug"). The checker proves and checks; it never fixes. Builders fix; they never mark their
own work checked.

## Rules

1. **States, in order:** `reported` → `proven` → `fixing` → `fix pushed` → `checked` →
   `proven in the real app`.
2. **Proven** means the checker ran the test or command named in the row itself and saw it
   fail, on the commit named. A tester's own run is a report, not a proof.
3. **No proof, no fix.** A bug cannot go to `fixing` before it is `proven`. Where a builder
   started before this list existed, the row says so and the proof is made on the commit before
   the fix.
4. **Checked** means the same test failed on the commit before the fix and passes on the fix,
   both run by the checker, output kept in `docs/bugs/evidence/`. "Could not decide" and "ran
   somewhere else" are not a pass.
5. **Proven in the real app** means seen working in the installed app on the system where the
   problem showed (Windows for the owner's own problems, at 200% scaling where it matters).
   Everything below that line is "web build on Linux only".
6. **One root cause, one row group.** Faults that share a cause are fixed once, together.
7. **Order:** lost work and wrong data first, then things that cannot be undone, then the rest.
8. **Nobody races an owner.** A row has one fixer. If a fix already exists, the checker checks
   it; nobody writes a second one over it.
9. A check that finds the fix incomplete sends the row back to `fixing` with the failing
   command.
10. **A pass needs the neighbours.** The fault's own test failing before and passing after is
    not enough: the tests around the changed code are run on the fix too, and anything that
    was right before must still be right (12-31: two passes missed a side effect this way).
11. **The checker is the judge** (12-31) for every fix outside the main fixing thread, which
    keeps its own judge for its rows. A verdict is PASS or SENT BACK, with the commit and the
    run. Nothing goes into the 1.0 installer without a PASS on its row.

Taken from pstack's bug-fix playbook, its `interrogate` skill and its "benny" bug pack (read
2026-12-31): reproduce on the matching surface, no confirmed reproduction means no fix, the
failing test lands before the fix, a finding counts only when a run proves it, an existing fix
is verified, not rewritten. Its author does not use the word "factory" for this (she prefers a
kitchen where one person answers for every plate), and nothing of hers that could be read
describes a bug list as such; the list's shape is this project's own.

## Where things are

- Base for every proof: pull request 149, branch `claude/project-thread-cjhshp`, commit
  `3ff0143b`.
- Tests of the three break-tests (not yet in the repository): project files
  `break-test-editing/`, `break-test-forms/`, `break-test-1231/opening-saving-converting/`.
  Named below as E, F and S with the test's own name.
- The owner's four problems: `docs/backlog/owner-notes-2026-12-31.md` (N1 to N4).
- Fixers: **R** = thread "Make ZOOD reliable without a rebuild" (his four problems, opening and
  saving, the combined installer). **C** = thread "Fix wrong conversions and blank scans"
  (pull request 152). **P** = thread "Open shared files ready to use" (phone apps).
  **M** = thread "Fix My details filling wrong information". **U** = thread "Make Undo work
  everywhere". **K** = thread "Fix black screen when presenting". **O** = thread "Fix opening and saving faults". **S** = thread "Fix Split leaving out
  pages". **none** = no builder yet.

## A. Work lost or wrong data written

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| A1 | Scan & OCR, added text or an edited line turns pages blank or loses the text on save, in PDFs that list fonts and pictures at document level or share one font list | S `M1`; engine test `page_resources.rs` on PR 152 | web, Linux | A page's inherited resource list was replaced, not extended (`warraq-pdf/src/ops.rs`) | C | **checked, PASS** 12-31 at `d9556068`, in the engine and by clicking through. Engine: the tester's reproduction loses the page or the new text in 6 of 12 cases before, 0 of 12 after. Click-through `M1`: the saved scan is blank before (0 ink, poppler: XObject unknown), and has the original's ink after (`evidence/A1-*`). The builder's first test did not guard the blank scan (it passed before the fix for every inherited layout); sent back, corrected in `85630908`, and rerun: it now fails before the fix for all five such layouts and passes after (`evidence/A1-newtest-*`) |
| A24 | A footer or page number added to a page that lists nothing of its own loses the page's picture and font | engine test `page_resources.rs` `a_footer_leaves_the_page_what_it_had` (found by the builder while correcting A1's test) | engine, Linux | the same replaced-not-extended list, in `warraq-pdf/src/document.rs` | C | **checked, PASS** 12-31 at `85630908`: fails with `document.rs` of `34cfa49a`, passes after (`evidence/A24-*`). Engine only |
| A2 | Quick Split of 620 pages, one page each: 500 files written, pages 501 to 620 in none, says "All done" | E `Q2` | desktop interface on a stand-in host, Linux | `MAX_SPLIT_PARTS` cuts silently, `quick/plan.ts:226` (reported, not confirmed) | S | **checked, PASS** 12-31 at `d1903a4c` (PR 162): the builder's 10 click-through tests and one unit test fail on the test commit `096a6b15` and pass on the fix; the tester's `Q1` to `Q6` pass 12 of 12 at 200%, with all 620 pages in files; 30 neighbouring browser tests (batch, organize, drop panel, failures told) and 48 unit tests pass (`evidence/PR162-quick-split.txt`). Stand-in host on Linux; the real quick window on Windows is in section Z |
| A3 | Quick Split by ranges past the end ("1-2, 9-12" on 5 pages): one file, "All done", the empty part never mentioned | E `Q4` (prints, does not assert: needs a real assertion) | same | with A2: the quick window reports success without comparing pages out with pages asked | S | **checked, PASS** 12-31 at `d1903a4c` (PR 162): the new test "a part with no pages in the file is named, and it is not all done" fails on `096a6b15` and passes on the fix, both languages (`evidence/PR162-quick-split.txt`) |
| A4 | Edit › Add text: words typed but not applied are dropped when Save, a paragraph, another tool or Add text is pressed | E `A1` | web, Linux | not known | R (part of N2) | proven 12-31 on `3ff0143b`: `A1` fails for Save, a paragraph, Organize and Add text, both languages (`evidence/added-text-and-keys-before.txt`) |
| A5 | Type on the page: click the words again and a second box "Insert text" lands on top and is saved into the file | E `S1`, `M4` | web, Linux | the tool stays on after typing | R (part of N2) | proven 12-31 on `3ff0143b`: `S1` and `M4` fail for both tools, both languages (`evidence/added-text-and-keys-before.txt`) |
| A6 | My details fills the person's own name, phone or ID into manager, father, spouse, guarantor, witness and emergency fields, ticked; ID expiry gets the ID number | F `break-forms.test.ts` "another person's field…", "a field that asks for something else…" | unit test, Linux | field labels matched by a word, not by whose detail it is | M | **checked, PASS** 12-31 at `e3ad7a00` (PR 155): 31 cases fail on `8f680014`, all pass after; the builder's own `whose.test.ts` fails 7 of 21 before, passes after; the tester's test was not weakened (`evidence/A6-A7-fix-*`). Unit tests, Linux |
| A7 | Names typed into such fields are learned and offered, ticked, as the person's own | F `break-forms.test.ts` "a manager's name…" | unit test | with A6 | M | **checked, PASS** 12-31 at `e3ad7a00`, same run |
| A8 | Two fields on one line share a label: Phone and E-mail both got the birth date | F `F2` | web, Linux | label taken per line, not per field | M | **checked, PASS** 12-31 at `b4735a1c` (PR 155; repaired in `4333e4d5` after the first fix broke `wallet.spec.ts`): `F2` fails on `e3ad7a00`, passes after, and 80 form, wallet, learn, prepare-form, save-integrity and lifecycle tests and 125 unit tests pass on `b4735a1c` (`evidence/PR155-after-b4735a1c.txt`). Web build, Linux |
| A9 | A wrong date still in its box (31/02/2026) is saved into the file | F `F1` (Save button and Ctrl+S) | web, Linux | not known | M | **checked, PASS** 12-31 at `947c14b7`, and again with the neighbours at `b4735a1c` (PR 155): `F1` fails twice on `4e12c6c1`, passes after. Web build, Linux |
| A10 | A phone number longer than its field is cut silently | F `F3` | web, Linux | not known | M | **checked, PASS** 12-31 at `b4735a1c`: `F3` and the new `A10` test fail on `7c4d5f8a`, pass after (`evidence/A10-A25-before.txt`); 80 form, wallet, learn, prepare-form, save-integrity and lifecycle tests and 125 unit tests pass on `b4735a1c` (`evidence/PR155-after-b4735a1c.txt`). Web build, Linux |
| A23 | A field labelled "Constructor" stops the whole My details fill with an error | F `break-forms.test.ts` "a label Constructor…" | unit test, Linux | the label is looked up in a plain object, so it finds the object's own `constructor` (read from the error `target.split is not a function`, inferred) | M | **checked, PASS** 12-31: PR 155, 2 "Constructor" tests fail on `81f97c33`, pass on `8f680014` (`evidence/A23-*`). Linux unit test only |
| A25 | My details writes a birth date as "1990-03-07" into a date field whose own pattern is dd/mm/yyyy | seen by builder M in the saved file while checking `F2`; no test yet | web, Linux | not known | M | **checked, PASS** 12-31 at `b4735a1c`: its test fails on `7c4d5f8a`, passes after; same run as A10 |
| A27 | The page viewer's queue could run an edit after the Save that was asked for after it (about 1 call in 40, worked out, not counted) | builder of PR 158; unit test `embed/engineQueue.test.ts` | unit test, Linux | equal calls ordered by a number read from a random id | thread "Make ZOOD fast and light" | **checked, PASS** 12-31 at `a053e10e` (PR 158): `engineQueue.test.ts` run on the queue as the viewer ships it gives save before edit (2 of 3 fail), and edit before save with the patch (3 of 3); 388 unit tests and 96 save-integrity, lifecycle, recovery, reader, search and saving browser tests pass on it (`evidence/A27-queue.txt`, `PR158-neighbours.txt`). Linux |
| A11 | Pages dragged onto a password-protected document: saving removes the password, no warning | S `T12` | web, Linux | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A12 | "Discard" on the recovery banner also deletes the safety copy of today's unsaved background tab | S `T9` | web, Linux | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A13 | Work restored after a crash is lost if the app crashes again within about a minute | S `T4` | web, Linux | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A14 | Desktop "Restore" replaces newer unsaved edits in the same file without asking | S `T5` | stand-in desktop host | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A15 | Versions › Restore replaces unsaved work without asking, and Undo is off | S `T3` | web, Linux | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A16 | After visiting another tab, "Earlier versions" keeps the edited file, not the original | S `T2` (control `T2b`) | web, Linux | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A17 | Desktop: after Save as, the next Save suggests the original name; accepting overwrites the original | S `T10` | stand-in desktop host | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| A18 | Excel to PDF: thousands 1,000 times too big, hours over 24 lose days, leading zeros vanish, hidden values printed, some totals blank | S `bt.topdf.test.ts` with `files/formats.xlsx`; tests on PR 152 | converters run directly | number formats not applied as Excel shows them | C | checked 12-31 by the second judge at `85630908`: **PASS** for the number formats and hidden values. `formats.xlsx` wrong on 15 of 21 lines before, right after; 63 more formats: 20 as LibreOffice before, 52 after, and 5 of the other 11 are what Excel itself shows. Neighbours pass (`evidence/PR152-judge2-conversions.txt`). Left open as their own rows: blank totals (A30), riyal amounts (A28). Converters on Linux |
| A19 | PDF to Excel and Word, Arabic table: salary lands under the deduction column | S `bt.tables.test.ts` with `files/ar.pdf` | converters run directly | columns guessed from text positions, not from the table's rules | C | checked 12-31 by the second judge at `85630908`: **PASS** for the Arabic salary table (`ar.pdf`): salary under the deduction and the row number glued to the name before, every column right after, to Excel and to Word; the centred table unchanged. Neighbours pass (`evidence/PR152-judge2-conversions.txt`). Wrapped tables without upright lines are A26, still wrong. Converters on Linux |
| A20 | PDF to Excel: a note number (3) becomes -3 | S `bt.tables.test.ts` | converters run directly | brackets always read as a negative | C | checked 12-31 by the second judge at `85630908` (`336a6305`, `ea1ade96`): **PASS**. Five sheets of notes and losses: notes (3) became -3 before; after, notes stay (3) as text and losses (450) are -450 as numbers, also under Arabic headings. The builder's own test fails 9 of 14 on the commit before. Neighbours pass (`evidence/PR152-judge2-conversions.txt`). One side effect is written in A26 |
| A21 | Word to PDF: pictures in table cells disappear, some cells under the wrong heading, first page's letterhead replaced | S `bt.topdf.test.ts` with `files/letter.docx` | converters run directly | cell content and first-page headers not read | C | checked 12-31 by the second judge at `85630908`: **PASS**. `letter.docx` and a second letterhead file: before, no pictures, the later pages' header on page 1, cells under the wrong heading, list numbers and the text box lost; after, pictures, first-page header and footer, section header, cells, numbers and text box all there as in LibreOffice. The builder's own test fails 16 of 17 on the commit before. Neighbours pass (`evidence/PR152-judge2-conversions.txt`). The unwanted borders are A29 |
| A26 | PDF to Excel and Word, tables without upright lines whose text wraps: every wrapped line becomes its own row, in Arabic the amount sits under البيان and the deduction under المبلغ, and with "one sheet per table" five of eight rows are left out with nothing said | `round2/wrap-ar-h.pdf`, `wrap-ar-norule.pdf`, `wrap-en-h.pdf`, `wrap-en-norule.pdf` through `bt.topdf.test.ts` | converters | not known | C | **proven** 12-31 by the second judge at `85630908`, and the same on `3ff0143b`, so not made by the fix (`evidence/PR152-judge2-conversions.txt`). The same tables with upright lines are right. **Side effect of the bracket fix (A20):** in these tables a deduction (20) was the number -20 before and is the text "(20)" now, so a total misses it. Sent to the fixer |
| A28 | Excel to PDF, a sheet that reads left to right: an amount with "ر.س" (and a number with "شهر") is printed at the left of its cell with the unit before the number; every other number is at the right | `round2/fmt2.xlsx` rows n14 to n16 | converters run directly | not known | C | **proven** 12-31 by the second judge at `85630908`, the same on `3ff0143b`: the amount ends at x=193 where the other numbers end at x=555; LibreOffice puts the number first, at the right (`evidence/PR152-judge2-conversions.txt`). Sent to the fixer |
| A29 | Word to PDF: a letterhead table that has no borders in Word is printed with borders | `head.docx` made by `round2/atk.py`, the page drawn | converters run directly | not known | C (the builder lists it as open) | **proven** 12-31 by the second judge at `85630908` by looking at the page beside LibreOffice's; `3ff0143b` not looked at |
| A30 | Excel to PDF: a total whose formula was saved without its result is printed blank (the "some totals blank" part of A18) | `files/formats.xlsx` (TOTAL), `hidden.xlsx` | converters run directly | the app does not work formulas out | C | **proven still blank** 12-31 at `85630908`. New with the fix: the count of such cells is reported, and the code has a message that says to open the file in Excel and save it; the message was read in code, not clicked (`evidence/PR152-judge2-conversions.txt`). Not a pass: the paper still shows an empty total |
| A22 | Add text: a long line runs off the page and is cut in print, nothing said | E `T1 long` | web, Linux | an added line never wraps | R (part of N2) | proven 12-31 on `3ff0143b` in English (`T1 long`); the Arabic run passed, so Arabic is not shown (`evidence/added-text-and-keys-before.txt`) |

## B. Wrong file shown, or tabs missing

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| B1 | Desktop: a file changed by a colleague and opened again still shows the old copy, no word | S `T7` | stand-in desktop host | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| B2 | Desktop: tabs of a network drive that is offline at start are closed and forgotten | S `T6` | stand-in | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| B3 | Desktop: 14 documents open last time, 12 come back, no word | S `T11` | stand-in | not known | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| B4 | Web: a second file with the same name and size as an open one does not open | S `T1` | web, Linux | files told apart by name and size only | O | proven 12-31 on `3ff0143b` (`evidence/open-save-before.txt`) |
| B5 | Windows: a plain double-click on a PDF opening in the installed app is **not proven** (GitHub's machine gives PDFs to Edge; "Open with" passes) | `scripts/ci/open-check.ps1` step 7 | GitHub Windows machine | the check cannot take the file type from Edge | R, then the owner's PC | reported (owner's fault of 21 December) |
| B6 | **Serious.** PDFs made with AI tools (Claude and others) show a black screen in Present, on the computer and from the phone; turning the phone's black-page option off does not bring the page back | the owner, 12-31; K is reproducing it; no test yet | the first picture of a heavy slide took 32.6 s (builder's measure) and the screen stayed black meanwhile | not known | K | **checked, PASS** 12-31 at `423f059f` (PR 157): `present.spec.ts` on the builder's sample of AI-made slides, at 200%: 3 of 4 fail on `3ff0143b` (nothing drawn), 4 of 4 pass after, from the phone path too; 48 phone, reading, print, compare and reader tests and the engine's reference pictures pass on it (`evidence/present-*`). Web build on Linux, a made-up sample: **his own files, the installed app, a real phone and a second screen are in section Z** |
| B7 | Gradient headings and fades on slides made in Chrome are drawn as solid bars with no words, wherever the engine draws a page | found by builder K; engine test `soft_masks` | engine, Linux | soft masks not drawn | K | **checked, PASS** 12-31 at `423f059f`: engine test `soft_masks` fails 2 of 2 with the old drawing code, passes 2 of 2 after; reference pictures unchanged. Engine, Linux |

## C. Scans read wrong

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| C1 | A clean English scan reads 22 of 47 words with the default languages | S `O1 reads …`, `O5` | web, Linux | Arabic and English read together | C | checked 12-31 at `85630908` (PR 152): English page 21 of 47 words before, 47 of 47 after (`evidence/scan-reading-*`). Web build, Linux. **PASS WITHDRAWN 12-31 13:05**: the tester reports the same commits (`674a9a5b`, `7d2093d8`) now misread numbers on a clean page (row C8). Not to be merged until C8 is settled |
| C2 | Upside-down and sideways pages give nonsense, reported as success | S `O1` (`files/turned.pdf`) | web, Linux | no turn detection | C | checked 12-31 at `85630908`: turned pages 0 of 57 and 1 of 47 before, 57 of 57 and 47 of 47 after. **PASS WITHDRAWN 12-31 13:05**: the tester reports the same commits (`674a9a5b`, `7d2093d8`) now misread numbers on a clean page (row C8). Not to be merged until C8 is settled |
| C3 | Arabic digits (١٢٣) in amounts are misread | S `O1`, `score.py` | web, Linux | not known | C | proven; **SENT BACK, not fixed** at `85630908`: Arabic-digit page 10 of 17 before and 10 of 17 after. The builder agrees it is open |
| C4 | A scan with a small app stamp ("Scanned with CamScanner") is skipped as already having text | S `O1` (`files/stamped.pdf`) | web, Linux | any text on a page counts as "has text" | C | checked 12-31 at `85630908`: "every page already has text" and 0 of 57 before; read 57 of 57 and 47 of 47 after. **PASS WITHDRAWN 12-31 13:05**: the tester reports the same commits (`674a9a5b`, `7d2093d8`) now misread numbers on a clean page (row C8). Not to be merged until C8 is settled |
| C5 | Pages where nothing could be read are not mentioned | S `O1` (`files/poor.pdf`) | web, Linux | success counted per run, not per page | C | proven on `3ff0143b` (said "2 pages" of 4, the other two not mentioned). **Not judged**: with the fix all four faint pages are read, so nothing shows what is said when a page cannot be read; needs a page that stays unreadable |
| C6 | A page deleted while it reads: the deletion is kept, all the reading is thrown away, unclear message | S `O2` | web, Linux | not known | C (not seen in its commits) | reported |
| C8 | **Serious, made by a fix.** After the scan-reading fix, a clean scanned page of amounts, phone numbers and dates reads 0 of 54 right (51 of 54 before), and the app says it worked | the tester's retest of PR 152, 12-31; files with the fixer | web, Linux | the second look at unsure lines (`7d2093d8`), suspected | C | **PROVEN** 12-31 by the second judge. Default languages, `round2/nums.pdf`, same tree with only the reading code swapped: old reader 51 of 54, first fix `674a9a5b` 51 of 54, `85630908` **0 of 54** ("31,939.38 0523846710 24/07/2026" became "9 98 00 227-06"); amounts alone 17 of 18, 17, 0. The app says "Text layer added", 67% sure. So it comes in with `7d2093d8`, the second look. With Arabic unticked: 53 of 54 (`evidence/PR152-judge2-scan-numbers.txt`). **SENT BACK** to the fixer. C1, C2, C4 stay withdrawn |
| C9 | **Made by a fix.** A scanned page with an amount, a mobile number and an English name on each line reads 0 of 36 numbers right (34 of 36 before) | `round2/names.pdf` page 2 | web, Linux | comes in with `674a9a5b` (every line that is not plainly Arabic is read in English too), the cause in it not found | C | **PROVEN** 12-31 by the second judge: old reader 34 of 36, `674a9a5b` 0 of 36, `85630908` 0 of 36 ("#8 0-0 Mohammed") (`evidence/PR152-judge2-scan-numbers.txt`). **SENT BACK** |
| C10 | A scanned page with an amount, a mobile number and an Arabic name on each line reads 0 of 36 numbers right, with the default languages, and says it worked | `round2/names.pdf` page 1 | web, Linux | not known; not made by the fix | C | **proven** 12-31 by the second judge: 0 of 36 with the old reader, with `674a9a5b` and with `85630908`; 36 of 36 with Arabic unticked, where the names are lost instead (`evidence/PR152-judge2-scan-numbers.txt`). Sent to the fixer |
| C7 | A scanned number is read wrong on an Apple-silicon Mac (3 click-through tests fail there, pass on Linux) | the pstack run on his Mac, 31 December | his MacBook | not known ("doubled number") | C | fixing; the builder showed it failing on GitHub's Apple-silicon machine at `3ff0143b`; the run with the fix is queued. Cannot be rerun here (no Mac) |

## D. The owner's four problems (31 December, Windows 0.4.45)

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| D1 (N1) | On a scanned form nothing finds the places to fill | probe described in the owner notes; no test in the repository yet | his PC; web, Linux; his Mac (pstack run: still fails) | detection reads drawn lines and letters, a scan is one picture; Fill & sign never runs detection | R | fixing before a committed failing test exists: **needs its test first** |
| D2 (N2) | Text added to the page cannot be moved or deleted afterwards; a longer correction shrinks the letters; a false "cannot be undone" note | owner notes; with A4, A5, A22, G1 | his PC; web, Linux; his Mac | no engine call to move or remove a block of text; the box is as wide as its first words | R | fixing; same: needs its test first |
| D3 (N3) | Edit does not feel like Acrobat | his words; no details yet | his PC | a design job, not a repair | R, after his details | reported |
| D4 (N4) | The ring's scissors opens typed choices, not pages to click | read in code (`quick/plan.ts`, `QuickPreview.tsx`) | his PC | the preview shows 12 pages and cannot be clicked | R | fixing; needs a test that picks pages by clicking |

## E. Cannot be undone

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| E1 | Leaving Edit or Organize drops the undo history | E `D2`, `D3` | web, Linux | history kept per tool, not per document (reported) | U | **checked, PASS** 12-31 at `f8d9eb0a` (PR 156): the builder's `undo.spec.ts` fails 10 of 12 on `3ff0143b` and passes 12 of 12 after; the tester's own tests (`D2`, `D3`, `N1`, `O4`, `A2`, `F4`) pass after; 68 save-integrity, lifecycle, recovery, organize, editor and marks tests pass on it (`evidence/undo-*`). Web build, Linux |
| E2 | Page panel menu in the reading view: Rotate, Add page (and Delete, read in code), then Ctrl+Z does nothing | E `N1` | web, Linux | these commands skip the undo list | U | **checked, PASS** at `f8d9eb0a`, same run as E1 |
| E3 | Flatten cannot be undone though its notice says it can | F `F4` | web, Linux | not known | U | **checked, PASS** at `f8d9eb0a`, same run as E1 |
| E4 | Ctrl+Y does not redo; only Ctrl+Shift+Z does | E `A2`, `M6` | web, Linux | key not bound | U | **checked, PASS** at `f8d9eb0a`, same run as E1 |
| E5 | Organize keeps 10 undo steps whatever Settings › History says | E `O4` | web, Linux | a fixed number in Organize | U | **checked, PASS** at `f8d9eb0a`, same run as E1 |
| E6 | Switching to another tab and back empties that tab's undo history | builder's `undo.spec.ts`, four tests named E6 | web, Linux | not known | U | **checked, PASS** 12-31 at `f5862a42` (PR 156): the four E6 tests and "presses faster than the file can follow" fail on `f8d9eb0a`; on the fix 79 of 80 undo, save-integrity, lifecycle, recovery and redact tests pass in one loaded run, and the one that failed (a redaction waiting, a wait for something to show) passes 4 of 4 by itself. **Owed by the builder:** that test rests on fixed 800 ms waits; it should wait for the state instead, so it cannot fail on a busy machine (`evidence/E6-*`). Web build, Linux |

## F. Keys and smaller faults

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| G1 | Delete and Backspace do nothing on a selected text box, rectangle, drawing, highlight, sticky note or signature | E `M5`, `M3`; F `F5` | web, Linux | one missing key handler for selected marks (reported) | thread "Fix signature and mark shortcut faults" (PR 160) | **checked, PASS** 12-31: Delete and Backspace remove a selected rectangle, drawing, highlight, note, text box, signature and redaction mark, both languages, Undo brings it back, the saved file is without it. Judged as one piece at `ad422db9` (PR 160): the head's tests run on the web build of `3ff0143b` fail 39 of 50 (the 11 that pass are controls and older tests); on the head 50 of 50 pass, with 147 neighbouring browser tests (forms, Prepare form, hidden information, marks, keys, signatures, redaction, wallet, batch, save-integrity, lifecycle, edit font, create, reader basics), 634 unit tests and the engine's 314 `warraq-pdf` tests (`evidence/PR160-marks-signatures.txt`). Not run at each test commit one by one. Linux web build only |
| G2 | Escape does not put a drawing tool away | E `S2` | web, Linux | not known | thread "Fix signature and mark shortcut faults" (PR 160) | **checked, PASS** 12-31: Escape puts away the rectangle, drawing, highlight, redaction, typing and signature tools, both languages. Judged as one piece at `ad422db9` (PR 160): the head's tests run on the web build of `3ff0143b` fail 39 of 50 (the 11 that pass are controls and older tests); on the head 50 of 50 pass, with 147 neighbouring browser tests (forms, Prepare form, hidden information, marks, keys, signatures, redaction, wallet, batch, save-integrity, lifecycle, edit font, create, reader basics), 634 unit tests and the engine's 314 `warraq-pdf` tests (`evidence/PR160-marks-signatures.txt`). Not run at each test commit one by one. Linux web build only |
| G3 | Quick Split "Pages in each file": Backspace then 3 gives 13 | E `Q3` | desktop interface, stand-in | the box snaps back to 1 when emptied | S | **checked, PASS** 12-31 at `d1903a4c` (PR 162): "the box holds what is typed, and that is what is made" fails on `096a6b15`, passes on the fix; tester's `Q3` passes (`evidence/PR162-quick-split.txt`). The same box fault in batch options and Put away settings is in J10 |
| G4 | A drawn signature lands sideways on a turned page (a typed one is upright) | F `F6` | web, Linux | page rotation not applied to drawn signatures | thread "Fix signature and mark shortcut faults" (PR 160) | **checked, PASS** 12-31: a drawn signature is upright and saved so on pages turned 90, 180 and 270 degrees. Judged as one piece at `ad422db9` (PR 160): the head's tests run on the web build of `3ff0143b` fail 39 of 50 (the 11 that pass are controls and older tests); on the head 50 of 50 pass, with 147 neighbouring browser tests (forms, Prepare form, hidden information, marks, keys, signatures, redaction, wallet, batch, save-integrity, lifecycle, edit font, create, reader basics), 634 unit tests and the engine's 314 `warraq-pdf` tests (`evidence/PR160-marks-signatures.txt`). Not run at each test commit one by one. Linux web build only |
| G5 | Seen, no test yet: Arabic digits not spread in one-box-per-digit fields; ✓ lost; signature stays loose after Flatten; hand-made radio buttons not grouped; the "Remember these" card covers the signing corner; an AcroForm without `/Fields` after Type on the page | break-test notes | web, Linux | not known | thread "Fix signature and mark shortcut faults" (PR 160) | **checked, PASS** 12-31 for all six, each with a test now: Arabic digits one in each box, ✓ kept in the saved file (in a field and on the page), Flatten takes in the signature and typed words, hand-drawn radio buttons are one question, the "Remember these" card steps aside while signing, no half-made form after Type on the page. Judged as one piece at `ad422db9` (PR 160): the head's tests run on the web build of `3ff0143b` fail 39 of 50 (the 11 that pass are controls and older tests); on the head 50 of 50 pass, with 147 neighbouring browser tests (forms, Prepare form, hidden information, marks, keys, signatures, redaction, wallet, batch, save-integrity, lifecycle, edit font, create, reader basics), 634 unit tests and the engine's 314 `warraq-pdf` tests (`evidence/PR160-marks-signatures.txt`). Not run at each test commit one by one. Linux web build only |
| G6 | Reading view, continuous layout: End pressed straight after Page Up stayed at the top, once, on an overloaded machine (`reader-basics.spec.ts:318`), then passed 6 of 6 | builder of PR 158 | web, Linux | not known; not known whether PR 158 is involved | none | reported; not reproduced |
| G7 | Turning a page from the page panel closes the marking toolbar while Comment is open; switching to another open file closes the page panel | seen by builder U on `3ff0143b`; no test yet | web, Linux | not known | none | reported |
| G8 | "One page at a time": a page key pressed within a frame of the last turn counts from the old page, so quick presses skip or repeat a page (Space then Shift+Space went from page 3 to page 1). Older than PR 155; may be what G6 saw | `reader-basics.spec.ts` "keys pressed faster than the view moves each turn one page" (builder M, found when PR 155's checks failed on GitHub) | web, Linux; GitHub | `embed/readingKeys.ts` read the page before the view had moved | M | **checked, PASS** 12-31 at `ccd2eede` (PR 155): the test fails 3 of 3 on `03b0d7f9` (5 expected, 4 received), passes 5 of 5 after; 44 reader, reading-pages, keyboard and present tests pass on it (`evidence/G8-page-keys.txt`). Web build, Linux |

## H. From earlier builds: reported or promised before, not confirmed fixed

Version 1.0 does not go out with any of these open unless the owner has seen it and agreed.
"Not confirmed" means a fix was shipped or written but nobody has shown it working where he met
the problem. None of these has been rerun by the checker yet, so all are `reported`.

| Id | Fault or gap | Source | What is known | Fixer | State |
|---|---|---|---|---|---|
| H1 | Typing on the phone does not reach the PC | owner, October; project notes | never fixed; a diagnostic log has shipped since 0.4.24 | none | reported; needs his phone and PC to see |
| H2 | Mac: a file sent with Finder's "Open With" is ignored | project notes, November | PR 149's Mac check opened every test PDF in front on GitHub's Mac (builder's report) | R | reported; not confirmed on his Mac |
| H3 | Autofill and Ask ZOOD "do not know who I am"; should learn from his files | owner, 12-21 | My details learning shipped in 0.4.45; A6 and A7 show it learns and fills wrongly | M | reported; not confirmed by him |
| H4 | His signature is not remembered; no way to tilt it | owner, 12-21 | saved signatures and tilt shipped in 0.4.45; the feature map still lists "create" and "place signature" as having no test | none | reported; not confirmed |
| H5 | Shortcut and drag settings show confusing up and down lines | owner, 12-21 | settings layout redone in 0.4.45; the drag boards are never clicked by a test | none | reported; not confirmed |
| H6 | Drop panel: the tile that lights is not the one under the pointer, at 200% scaling (came back once) | owner, twice; `docs/testing/regressions.md` no. 1 | fixed from reading the code; never reproduced or proven on a Windows PC | R | reported; real-PC check |
| H7 | PDF to PowerPoint and Word: fonts and table look | owner, 12-21; feature map | tables are in A19; fonts not measured since | C | reported |
| H8 | PowerPoint to PDF leaves charts out (it says so) | break-test, passed list | a stated gap, not a silent one; counts as a missing part for 1.0 | none | reported; owner to say if 1.0 needs it |
| H9 | AI summary: unsure on a real PC | owner, 12-21; feature map | tests use a scripted model, not the real one | none | reported |
| H10 | Form drop-down that also takes typed text can only be chosen from; an Arabic list's rows show empty in other readers after Save; two options clicked fast can lose the first; redrawn fields use a different-looking face | `docs/HANDOVER.md`, "Still open" (December) | never fixed | none | reported |
| H11 | iPhone does not run a form's own calculations beyond simple sums; Ask ZOOD has no command for Flatten form. (Android was wrongly listed: the builder of PR 159 says `phone-forms.spec.ts` passes there with no change; not rerun by the checker) | `docs/HANDOVER.md`, "Still open"; `filled_by_name` tests in `tool_forms.rs` | never built | thread "Fix iPhone autofill using wrong details" (PR 159) for the calculations; none for the Ask ZOOD command | fix pushed for the calculations, not judged yet (engine half can be rerun on Linux; the iPhone half needs a Mac); the Ask ZOOD command is still reported |
| H12 | Quit pressed in the same breath as a change may not ask about unsaved work | `docs/HANDOVER.md`, "Open, not fixed" | read in code, never reproduced | R | reported |
| H13 | "Fit width" shows the whole page in windows about 1195 to 1440 px wide, the desktop app's first window among them | `docs/testing/settings-proof.md`, "Known, not fixed" (five items there) | the cure is one line; waits on a full test run and his yes | none | reported |
| H14 | A session that fails to save its tabs says nothing | feature map, line "Reopen last session's tabs" | with B2 and B3 | R | reported |
| H15 | Windows: the installer registers the open command with an unquoted path | `docs/HANDOVER.md` | harmless unless a `ZOOD.exe` sits beside the folder | none | reported |
| H16 | 12 click-through tests fail on his Mac: 3 are C7, 9 "look like tests written for Linux" | the pstack run on his Mac, 12-31 | the 9 are not explained one by one | none | reported; each needs a verdict: test fault or app fault |
| H17 | iPhone and iPad store pictures show the old code name in the sample documents | project notes | not redone | none | reported |
| H18 | Convert failed once on Windows (October), never reproduced; his own fonts and the font library never tried by him | `docs/backlog/owner-windows-notes-2026-10-14.md` | unknown file and format | none | reported |
| H19 | Promised, not released: Quick View on Windows (PR 150, draft, checks passing); more kinds of file on the phone apps (thread P) | owner, 12-21 | built, not checked by the checker, not in a release | their threads | **Shared files (PR 154, `090f008a`), the web part only:** its 7 click-through tests pass and 21 wallet, learn, home and library tests and 49 unit tests pass on it (`evidence/PR154-web-part.txt`). Sent back once for joining (it collided with PR 155 in `ai/profile/WalletFill.tsx`). **Web part PASS 12-31 at `1a608e55`, now on PR 149 with PR 155's `ccd2eede` inside and no engine change:** 47 browser tests (shared-files, wallet, break-forms, learn-details, form-fill, home, library) and 119 unit tests pass (`evidence/PR154-rejoined.txt`). **iPhone part NOT ready:** its builder reports the app closing by itself in screen tests from `090f008a`, with `1a608e55` as the likely fix, not proven until GitHub's Mac run ends. Android ran only on GitHub's emulator, before the joining. **Quick View (PR 150, `b2fbbd67`), the window's own part only:** 5 click-through tests of the preview window (against a script standing in for Windows), 8 Office tests and 133 unit tests pass (`evidence/PR150-web-part.txt`); it joins PR 149 and the fix branches with no code conflict (only `docs/HANDOVER.md`, and one iPhone file against PR 154). **Not judged and not judgeable here:** Space on a file in File Explorer itself, the installer adding it, and `scripts/ci/peek-check.ps1`, which are Windows only: GitHub's Windows run and his PC (section Z) |
| H20 | Features with no test at all: 33 in the feature map (highlight, underline, strike out, sticky note, rectangle, arrow, create and place a signature, stamp, redact an area, Versions, large file, form check box, radio, drop-down and list box, and settings); 50 more with unit tests only | `docs/testing/feature-map.md` | not faults, but for 1.0 each "nothing" needs one click-through test or it is unknown, not working | thread "Test every untested ZOOD feature" (PR 161, tests only) | **tests written, rerun by the checker** 12-31: PR 161's 50 tests at `289ad0e6` on the web build of `3ff0143b`: 40 pass, 10 fail on seven faults, rows J1 to J7 (`evidence/PR161-before.txt`). PR 161 joins PR 149 only with or after those fixes |
| H21 | Speed and memory | owner, 12-31 | thread "Make ZOOD fast and light"; the rule is the committed benchmark run before and after | that thread | **remeasured by the judge** 12-31, `scripts/bench/day.mjs`, 3 runs each, middle value, `10e6b0c7` against `a053e10e`, web build on one Linux machine: memory after closing a 79 MB scan 1,039 to 483 MB; five tabs open 2,060 to 1,613 MB, after closing them 1,510 to 449 MB; slowest tab switch 2.5 to 1.0 s, middle switch 0.94 to 0.53 s; first page of the scan 1.5 to 1.3 s (`evidence/day-*.jsonl`). **Not rerun by the judge:** search in 2,000 pages (78 to 9 s) and the Mac engine's numbers, which are the builder's. Nothing measured on Windows or a Mac |

## J. Found by the tests for untested features (PR 161), and on the iPhone (PR 159)

| Id | Fault | Shown by | Seen | Root cause | Fixer | State |
|---|---|---|---|---|---|---|
| J1 | **Wrong data.** Ticks and chosen radio buttons are missing from pages our own engine draws: a filled form exported to pictures shows empty boxes. Present, Compare and print may be affected too (not tested). Windows and Mac installs draw with another engine (not tested) | `form-field-kinds.spec.ts` "a ticked box and a chosen radio button are in the picture of the page that Export makes" | web, Linux | read by the tester: `vendor/hayro-interpret`, `interpret_annotations` reads a field's look only as one stream and ignores its on and off states | thread "Fix signature and mark shortcut faults" | proven 12-31 on `3ff0143b` |
| J2 | **Wrong data.** A form field named in Arabic is saved with a garbled name (text field, check box, drop-down) | same spec, three tests "named in Arabic keeps its name in the saved file" | web, Linux | the name is written as raw bytes by the page viewer (reported) | same | proven 12-31 on `3ff0143b`, all three kinds |
| J3 | Two radio buttons given one name both stay chosen (the "I" of the forms break-test; G5's radio part) | same spec, "two given one name are one question" | web, Linux | not grouped into one question | same | proven 12-31 on `3ff0143b`, both languages |
| J4 | In English, a chosen field's first button reads "annotation.widgetEdit" | same spec, "every button of a chosen field is named in words" | web, Linux | a missing English word in `embed/embedLanguage.ts` (reported) | same | proven 12-31 on `3ff0143b` |
| J5 | The Keyboard shortcuts sheet still lists the old keys after the person gives a command new ones | `help-sheets.spec.ts` "a command the person gave other keys is listed with those keys" | web, Linux | the sheet is fixed text (reported) | same | proven 12-31 on `3ff0143b` |
| J6 | Edit, then Find opens the search without the cursor in it (Ctrl+F and the toolbar button are fine) | `help-sheets.spec.ts` "Find opened from Edit › Find is ready to be typed in" | web, Linux | not known | same | proven 12-31 on `3ff0143b` |
| J7 | Opening Comment half a second after jumping to the last page of a 420-page file stops the jump far short, while the toolbar says page 420 | `large-file.spec.ts` "a tool opened while the page view is still on its way" | web, Linux | not known | same | proven 12-31 on `3ff0143b` |
| J8 | **Wrong data, iPhone.** Saving a highlight, note, shape, text box or drawing damages the page's printed Arabic so it cannot be searched or copied | `AnnotateTests.testAMarkLeavesThePrintedArabicAsItWas` (builder of PR 159: red on `5f851c43`, GitHub run 52978031809) | iPhone tests on GitHub's Mac | every mark sent Apple's rewrite of the whole file into the document (reported) | thread "Fix iPhone autofill using wrong details" (PR 159) | proven by its builder's run, not rerun by the checker (no Mac here); fix `93766d8c` pushed, not yet run on a Mac |
| J9 | iPhone: a ✓ typed in a form field is stored but drawn as an empty box | builder's test `e9bb30dc` | engine half on Linux; iPhone half not run | the app gave the engine no typeface that has the sign | same | fix `75102945` pushed; not judged yet |
| J10 | Reported from reading the code only, each needs a test (thread S is writing them and will say which are not real): more than 500 files picked for a quick tool, the first 500 taken silently; quick "Convert to PDF" marks done although a file was left out or cut short; a picture set or TIFF past 5,000 pages cut with no message; Accessibility plans only the first 2,000 pages; a saved batch action's page list cut at 200 characters; the G3 number-box fault also in batch options and Put away settings | thread "Fix Split leaving out pages", by reading | not run | limits applied without a word | S (PR 162) | reported |

## I. iPhone and iPad: the My details faults in the phone's own code

The iPhone app fills forms with its own Swift code (`apps/ios/PDFEditor/AI/FormAutofill.swift`),
so none of the passes on A6 to A25 cover it. A cloud session cannot run Swift: everything here
is **read in the code, not run**. Proof is a Swift test in `PDFEditorTests/FormAutofillTests.swift`
run on GitHub's Mac or on his MacBook.

| Id | Fault on the phone | What the code shows | Fixer | State |
|---|---|---|---|---|
| I1 (A6) | The person's own details offered, ticked, for a manager's, father's or witness's field | the on-device model picks a detail for each field and `check` accepts any pick whose detail has a value; nothing asks whose field it is | none | reported; likely, depends on the model's pick; needs a test with such labels |
| I2 (A8) | Two fields on one line share a label | `labelFor` takes the nearest line in the same band and its comment says "the desktop's rule", the rule that failed on the desktop | none | reported; likely; a plain unit test of `labelFor` can prove it |
| I3 (A10) | A number longer than its field is cut or overflows, nothing said | `write` sets the value with no look at the field's length | none | reported; possible |
| I4 (A25) | A birth date written as stored, not as the date field asks | `write` sets the stored value as it is | none | reported; likely |
| I5 (A9) | A wrong date still in its box is saved | typing goes through Apple's own form fields, different code | none | reported; not known either way |
| I6 (A7) | Other people's names learned as the person's own | no learning from filled forms was found in the phone app | none | ruled out by reading (inferred) |
| I7 (A23) | A field labelled "Constructor" stops the fill | Swift's dictionaries have no such inherited name | none | ruled out by reading (inferred) |

## Z. Only his own PC, Mac or phone can settle these (left for the end, his word of 12-31)

| What | Why a machine here cannot |
|---|---|
| A plain double-click on a PDF opens it in ZOOD on Windows (B5), and the PDF icon | GitHub's Windows machine keeps PDFs for Edge |
| Everything at 200% scaling: the drop panel pointer (H6), added text (D2), the tabs side bar | no cloud machine has his screen |
| Phone to PC: typing (H1), Present from the phone (B6), remote, logins | needs his phone and his network |
| His real company files: HR forms, scans, the bank document | private, never in the repository |
| Mac download without the warning; Windows without the unknown-publisher warning | waits on Apple and on his Microsoft Store account, not on code |
| Quick View: Space on a file in File Explorer shows it, after a normal install (PR 150) | Windows-only code; only the preview window's inside was run here |
| Files shared into the iPhone and Android apps (PR 154) | phone code; only the web part was run here |
| Each fix above marked `checked`, tried once in the installed app | the last state, `proven in the real app` |

## Phone apps

Files shared into the iPhone and Android apps are being worked on by **P**. Its faults have not
been written down as tests yet; rows are added when it names them.

## Groups for builders

| Group | Rows | Why one group | Builder |
|---|---|---|---|
| Page resources | A1 | one function | C, pushed |
| Conversion | A18 to A21, A26, A28 to A30 | the converters | C; A18 to A21 checked, the rest open |
| Scan reading | C1 to C10 | the reading pipeline | C; C8 and C9 sent back |
| Added text | D2, A4, A5, A22, G1 (text box) | one tool, one engine gap | R |
| Scanned form | D1 | | R |
| Scissors and quick split | D4, A2, A3, G3 | the quick window's page picking and its "All done" | R has D4; A2, A3, G3 collide with it and should go to the same builder |
| Recovery and versions | A12 to A16 | the safety copies | R |
| Opening and saving on desktop | A11, A17, B1 to B5 | the desktop host's file handling | R |
| My details | A6 to A10, A23 | how a field is matched to a detail | M (started 12-31) |
| Undo | E1 to E5 | one shared undo list | U (started 12-31) |
| Present | B6 | | K (started 12-31) |
| Keys on marks | G1 (the rest), G2 | key handling on selected marks | **none**; touches the same files as "Added text", so after it |
| Signatures | G4, G5 | | **none** |

## Log

- 2026-12-31 15:38 UTC: PASS for keys on marks, Escape, drawn signatures and the six form faults (G1, G2, G4, G5) at `ad422db9`, PR 160. By the coordinator, the second judge now takes PR 164 (opening and saving) and the owner's four fixes; this judge keeps PR 163, J10 on PR 162, the newest commits of PR 156 and PR 158, and the iPhone work.

- 2026-12-31 15:03 UTC: PASS for quick Split (A2, A3, G3) at `d1903a4c`, PR 162: 10 of 10 new tests fail before, pass after; tester's tests and neighbours pass. PR 163 (H10, H12, H13, H14) joined the judge's queue behind PR 160.

- 2026-12-31 14:56 UTC: PR 154's web part passes joined with PR 155 (`1a608e55`); its iPhone part is held. PR 161's 50 tests rerun on `3ff0143b`: seven new faults proven (J1 to J7). J8 to J10 added from the iPhone and quick-split builders. H11 corrected (Android was not at fault). In the judge's queue: PR 162 (A2, A3, G3), PR 160 (G1, G2, G4, G5), newer commits of PR 158 and PR 156.

- 2026-12-31 14:32 UTC: fixers changed by the coordinator: opening and saving (A11 to A17, B1 to B4) to thread O, quick split (A2, A3, G3) to thread S. The main fixing thread keeps D1, D2, D4 and Edit.

- 2026-12-31 14:31 UTC: Quick View's window passes its tests (PR 150); its Windows side and PR 154's phone side go to section Z.

- 2026-12-31 14:29 UTC: G8 (quick page keys) PASS at `ccd2eede`. PR 154's web part passes its own tests but collides with PR 155 in one file: sent back for joining.

- 2026-12-31 14:16 UTC: E6 PASS at `f5862a42` (PR 156), with one load-sensitive test sent back for its waits. Quick View (PR 150) and shared files (PR 154) are next; both are based on `app`, not on PR 149, and are mostly Windows and phone code a Linux session cannot run.

- 2026-12-31 13:56 UTC: PR 158 judged: A27 PASS, speed and memory remeasured (H21). New row G7. E6's fix is pushed and waits for its check.

- 2026-12-31 13:50 UTC: second judge on PR 152 at `85630908`. PASS: A18 (number formats), A19 (Arabic table), A20, A21, each wrong before and right after with the neighbouring tests (396 unit, the engine's, 30 click-through). PROVEN and SENT BACK: C8 (scanned numbers 51 of 54 to 0 of 54, made by `7d2093d8`) and new C9 (numbers beside English names 34 of 36 to 0, made by `674a9a5b`). Proven, older than the fix: C10 (numbers beside Arabic names), A26 (wrapped tables without upright lines), A28 (riyal amounts), A29 (letterhead borders), A30 (blank totals). C1, C2, C4 stay withdrawn. All on Linux.
- 2026-12-31 13:37 UTC: section I added: the My details faults in the iPhone's own autofill code, read in code only; I1 to I4 need Swift tests and a builder.
- 2026-12-31 13:37 UTC: PR 155 complete: A8, A10, A25 PASS at `b4735a1c` with the neighbouring tests; all eight My details rows are checked on the desktop and web code. The iPhone's own autofill code is not covered by any of this. New rows A27, G6 from PR 158.
- 2026-12-31 13:25 UTC: Present B6 and B7 PASS at `423f059f` (PR 157), with the neighbouring tests.
- 2026-12-31 13:14 UTC: Undo E1 to E5 PASS (PR 156). Withdrawn: the passes on C1, C2, C4, after the tester found the scan fix misreads numbers (new row C8). Reopened: A8, whose fix broke another test. New rows A26 (tables), B7 (gradients on slides). Rule 10 added. A second judge asked for, for PR 152.
- 2026-12-31 12:59 UTC: verdicts. PR 155: A6, A7, A8, A9 PASS, A10 still open. PR 152 scan reading: C1, C2, C4 PASS, C3 sent back (unchanged), C5 not judged. New rows A25 and E6 from builders. Queue: Undo (PR 156), Excel, Word, tables, brackets (PR 152), Quick View (PR 150), shared files (PR 154).
- 2026-12-31 12:52 UTC: PR 152 `85630908`: A1's corrected test now guards the blank scan; A24 (footer) PASS. Verdicts so far: A1, A23, A24 pass.
- 2026-12-31 12:48 UTC: A1 PASS by click-through as well (blank before, whole after).
- 2026-12-31 12:45 UTC: first verdict on a new builder: A23 PASS at `8f680014` (PR 155). Added text and keys on marks rerun: A4, A5, A22 (English), G1, G2 proven, 37 tests fail. The checker is now the judge for PR 150, 152, 154, 155, Present, Undo and speed.
- 2026-12-31 12:42 UTC: opening, saving and recovery rerun: A11 to A17 and B1 to B4 all proven (11 tests fail, the 2 controls pass). 27 rows proven so far, 1 fix checked in the engine.
- 2026-12-31 12:37 UTC: the owner made this list the gate for version 1.0 (every known fault, big and small, no new features). Added B6 (black screen in Present), section H (earlier builds and promises not confirmed fixed, from the project notes, the handover, the backlog and the feature map) and section Z (his own devices, last). Builders started for My details (M), Undo (U) and Present (K).
- 2026-12-31 12:33 UTC: checker's first runs, all on Linux (web build, engine, and the desktop interface on a stand-in host). Proven: A2, A6 to A10, A23, E1 to E5 (E4 in Edit only), G1 (signature), G3, G4. Checked in the engine: A1. Not reproduced: Ctrl+Y on marks. The break-test files are still outside the repository; each builder commits the failing test of its group before its fix.
- 2026-12-31 12:25 UTC: list opened from the three break-tests, the owner's notes and the
  pstack run on his Mac. Nothing rerun by the checker yet, so no row is above `reported` except
  where a builder had already pushed.
