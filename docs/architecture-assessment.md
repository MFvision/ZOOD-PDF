# Architecture assessment: rebuild, or repair?

Written 2026-12-21 against `fbf68fd0`, for the owner's two questions:

> "Is building it in Rust better and faster, and saving a lot of memory?"
> "Should we rebuild from scratch, or find the issues and fix them?"

Short answers first, then the evidence.

1. **It is already built in Rust where Rust helps.** The document engine is Rust (five crates,
   87,000 lines). The desktop app is Tauri: a Rust program around the system's own web view,
   not Electron. What is not Rust is the screen itself (React and TypeScript), the page viewer
   (a third-party component, EmbedPDF, which is the PDFium engine compiled for the browser),
   and the conversion to Word, Excel and PowerPoint (TypeScript, and written a second time in
   Swift for the iPhone).
2. **The engine is not where the time goes.** Measured today (`docs/testing/benchmarks.md`):
   the engine opens a 500-page file in 6 thousandths of a second; the app shows its first page
   after 2.1 seconds. Deleting a page takes the engine 0.02 seconds and the app 1 second. The
   difference is the viewer starting and the file being passed between two engines, not the
   language anything is written in.
3. **Memory is a real problem for large files, and it is not the language either.** A 79 MB
   scanned file takes the app's page to 1.2 GB when opened and 2.4 GB after one page is
   deleted and the file saved, because the file is held many times over. That is repaired in
   the code that exists (section 3).
4. **No measurement here calls for a rebuild.** The owner's bugs are not speed bugs. They sit
   in a handful of places where the design makes mistakes easy, and each can be repaired where
   it is, behind tests, in weeks, not months. A rebuild would throw away the parts that work
   (the Arabic engine above all, which is the reason the product exists), keep the hard parts
   hard, and bring today's bugs back as new bugs without tests.
5. **One thing is worth replacing, selectively:** moving the Office conversion out of
   TypeScript and Swift into the Rust engine. It is the slowest thing measured, and it is the
   one large feature written twice.

Everything below was read in the code or measured on 2026-12-21 in a Linux container. Nothing
was run on Windows, macOS, iOS or Android; where a statement is about the desktop app it is
from reading code and says so.

## 1. What the app is made of (checked in the tree)

| Part | Written in | Where | Size |
|---|---|---|---|
| Document engine: read, search, edit, save, pages, forms, protect, redact, sign, create | Rust | `packages/core` (`Cargo.toml:5`: `warraq-text`, `warraq-pdf`, `warraq-render`, `warraq-sign`, `warraq-core`) | about 87,000 lines |
| The same engine for the web, the extension and Android | Rust, compiled to WebAssembly | `packages/ui/src/core-wasm` (built), run in a worker (`core/client.ts:26`) | a 13.3 MB file, 4.9 MB as sent |
| The same engine for the desktop | Rust, linked into the app | `apps/desktop/src-tauri/Cargo.toml`, `src/core_bridge.rs` | native |
| The same engine for iPhone | Rust, as an XCFramework | `scripts/ios/build-core.sh` | native |
| Desktop shell | Rust (Tauri 2), 75 files | `apps/desktop/src-tauri/src` | 38,000 lines |
| The interface: every screen, panel, menu, setting | TypeScript, React 19 | `packages/ui/src` | about 100,000 lines without tests |
| Showing pages; drawing comments, form fields, signatures, redaction marks on them | EmbedPDF 2.15.1 (third party; PDFium as WebAssembly) | `packages/ui/package.json:18,21`, `embed/EmbedViewer.tsx` | 4.4 MB and a 0.7 MB worker |
| PDF to Word, Excel, PowerPoint | TypeScript | `packages/ui/src/export` | about 3,900 lines |
| The same conversion on iPhone | Swift | `apps/ios/PDFEditor/Export` | 1,663 lines |
| iPhone and iPad app | Swift | `apps/ios` | about 48,700 lines |

So on every platform a document that is open lives in **two engines at once**: the Rust engine
(for Arabic text, search, editing, pages, saving) and PDFium inside the viewer (for showing the
page and for marks made on it). This was a deliberate decision,
`docs/decisions/ADR-0007-embedpdf-foundation.md`: in September, "after three days, one of
thirteen tools worked"; taking EmbedPDF for the viewer and five tools is what made twenty tools
possible. That decision is also the source of most of what follows.

## 2. Where the time goes

Medians of three runs. The machine was shared (load average 6 to 12 on 4 cores), so an office
PC is faster than these in absolute terms; the proportions are what matter. Full tables and how
to take them again: `docs/testing/benchmarks.md`.

| Step, on the 500-page Arabic file | Engine alone, native Rust | Engine alone, WebAssembly | The web app |
|---|---|---|---|
| Open | 5.9 ms | 55 ms | 757 ms until the app knows its pages; **2,137 ms until a page is visible** |
| Draw one page | 12 ms | 169 ms | (inside the 2,137 ms: the viewer draws, not the engine) |
| Search for a word (the first search also reads every page's text) | 1,279 + 26 ms | 2,755 + 60 ms | **4,171 ms** |
| Delete one page | 8.2 ms | 24 ms | **1,006 ms** |
| Save after that | 0.7 ms | 2.7 ms | **1,120 ms** |
| Export to Word | (not an engine job today) | about 66 ms a page of engine calls | **87,090 ms** (174 ms a page) |

What this says:

- **The first page takes 1.4 to 2.3 seconds whatever the file**: 10 pages or 2,000, 40 kB or
  79 MB. That is the viewer starting, not the file being read.
- **Deleting a page and saving are 40 to 400 times slower in the app than in the engine it
  uses.** The engine's part is a few thousandths of a second. The rest is the hand-over: the
  file is copied to the second engine, the viewer opens it again, thumbnails are redrawn, and
  on Save the viewer writes the whole file again and the engine compares the two copies
  (`state/AppContext.tsx:1535-1551`, `file.rebase`). None of that is slow because of its
  language.
- **Every search is done twice** (`embed/embedText.ts:221-264`). Our engine reads the text of
  every page (on 100 pages and more: 2.6 to 3.1 ms a page natively, 4.7 to 7.9 in the
  browser's build) and answers;
  the viewer's engine then reads every page as well, and the panel shows the search as still
  going until that ends. On 2,000 pages the first results are listed after 9 seconds and the
  search is over after 24. This gets faster by doing less (reading the text once in the
  background as the file opens; not waiting for the second engine once ours has answered),
  not by changing language: the part that counts is Rust already.
- **Rust compiled for the browser is 1.5 to 3 times slower than the same Rust natively** on
  work that runs for a while, and 7 to 14 times slower on the first calls, while the browser
  is still compiling it. (The browser build measured here lacks its last optimisation step, as
  Android's does, so the released web build is somewhat better.) The desktop app already uses
  the native engine. The web app and Android cannot.
- **Export to Word is the slowest thing in the product:** a minute and a half for 500 pages,
  and 2,000 pages did not finish in ten minutes. About 66 ms of each page's 150 to 175 ms is
  the engine (measured, `scripts/bench/export-calls.mjs`). The rest is TypeScript working on
  page pictures pixel by pixel (`export/runExport.ts:265-366`: comparing two renders of each
  page, writing each picture as a PNG in script) and carrying those pictures between the
  engine's worker and the page.

## 3. Where the memory goes

| | No file | 0.2 MB, 100 pages | 4 MB, 2,000 pages | 79 MB scan, 100 pages |
|---|---|---|---|---|
| The app's page, whole process (MB) | about 280 | 405 after open, 513 after scrolling | 446, 504 | 1,156, 1,354; **2,355 after one page is deleted and the file saved** |
| Of which the interface's own script memory (MB) | 9 | 15 | 16 | 14 |
| Engine alone, native: once open, and at its peak (MB) | | 7, 19 | 28, 110 | 245, 336 |
| Engine alone, WebAssembly: its own memory once open, and at its peak (MB) | | 5, 14 | 26, 102 | 322, 560 |

- **The app with nothing open already takes about 280 MB**: the web view, the interface (4.2 MB
  of script), fonts, the viewer. A rebuild in native Rust widgets would cut some of this, and
  would also mean writing 100,000 lines of interface again, right-to-left, in a toolkit with
  far weaker Arabic text support than a browser. Tauri already avoids the larger cost
  (Electron ships a second browser; Tauri uses the one in Windows).
- **The interface's own memory is small** (9 to 29 MB at every point measured). It is not what
  fills memory.
- **A small file costs little** (100 to 165 MB over the resting size). **Memory grows with the
  size of the file, many times over**, because the file is held whole in many places. The full
  list, with the line of each, is the table "How many copies of a file one open tab holds" in
  `docs/testing/benchmarks.md`. In short, for one open tab:
  - our engine holds it three times: the original kept for saving, a copy for its page drawer,
    and the parsed objects (`warraq-core/src/lib.rs:177`, `:184`; `warraq-pdf/src/document.rs:7-8`).
    Measured: 245 MB for the 79 MB file natively;
  - the interface holds it once more (`state/AppContext.tsx:776`), and the viewer's engine at
    least once (`embed/EmbedViewer.tsx:240`);
  - a save made from the page view has the viewer write the whole file again, then copies both
    whole files to the engine, which opens both to keep only what changed
    (`AppContext.tsx:1543-1545`). **The same runs at every autosave, each minute while there
    is unsaved work** (`history/HistoryEffects.tsx:76`);
  - Organize keeps the whole file before each of the last ten page changes while it is open
    (`AppContext.tsx:1896`, `:1909`): ten changes to a 79 MB file is 790 MB of undo;
  - each background tab keeps its whole file (`AppContext.tsx:766`), up to 12 tabs.

  Measured on the scan: the interface itself held the file once after opening and three to
  five times after one page change and a save; the whole process had grown by 26 times the
  file's size. A browser's engine memory also cannot shrink while the app is open, so the
  highest point stays.
- **This is where memory can be saved, and it is saved inside the code that exists.** In order
  of gain for the work: do not rewrite and compare the whole file at an autosave when nothing
  changed since the last one; let the engine's original and its page drawer share one buffer
  (`lib.rs:177` is a plain `clone`); keep Organize's undo as the changes made, not as whole
  files; start the engine's worker afresh when the last large file closes. These are days of
  work each, and `scripts/bench` now gives each a number to prove it.

## 4. What a "rebuild in Rust" could and could not improve

| Idea | What it would gain | What it would cost or lose | Verdict |
|---|---|---|---|
| Rewrite the engine in Rust | Nothing: it is Rust | | Not applicable |
| Replace Tauri by another Rust shell | Nothing measurable: Tauri is Rust and uses the system web view | New bugs in install, update, file association, drag and drop: the area where the owner's bugs are today | No |
| Rewrite the interface in native Rust widgets (no web view) | Some of the 280 MB at rest; a faster start | 100,000 lines again; Arabic shaping, right-to-left layout, 13 looks, accessibility and text input all rebuilt on toolkits weaker than a browser at exactly these; the web app, the extension and Android (which are this same interface) would need a second interface or be dropped | No. The numbers do not demand it |
| Replace the third-party viewer by the Rust engine's own drawing and our own marks, forms and signature tools | One engine, one copy of the file; removes the whole class of "the two engines disagree" bugs, the second search, and 26 build-time patches | The largest single job available: annotation, form filling, form design, redaction marking, signatures, text selection, tiling and zoom all written by us. Months | Not now. Reconsider after the repairs below, tool by tool, starting where the patches are thickest (forms) |
| Move PDF to Word, Excel, PowerPoint into the Rust engine | Faster on every platform (the pixel work leaves script); one implementation instead of two (TypeScript and Swift); a fix made once | Three to five weeks; the existing conversion-quality tests carry over as the proof | **Yes, selectively** |
| Start the whole product again | A clean slate | Everything that works, 65 browser spec files' worth of proven behaviour, the Arabic corpus results, and four months of lessons (`docs/ZOOD-PDF-REBUILD-PROMPT.md` §6 lists seventeen traps in one paragraph, each a bug met once). ADR-0007 records that the first from-scratch attempt had one tool of thirteen working after three days | No |

## 5. The structural risks that are real, with what each has already caused

In priority order. Each is evidenced in the code and tied to bugs the owner or the sweep
(`docs/testing/sweep-2026-12-21.md`) met. Effort is for one engineer who knows the code.

### R1. Two document engines kept in step by hand

- **Evidence.** The interface decides at every moment which engine "owns" the document
  (`warraqOwnsDocument`, `state/appReducer.ts:260`) and carries bytes between them. 33 lines of
  `state/AppContext.tsx` name the hand-over machinery (`embedHolds` `:1379`, `embedBytesRef`
  `:1488`, `keepOwnBytes` `:1535`, `bytesFromEmbed` `:1556`). Save waits on timers for the
  viewer to finish writing (`INK_SETTLE_MS`, `COMMIT_SETTLE_MS`, `:486-488`) and for it to
  have reopened new bytes, for at most 20 seconds (`:1561`).
- **Defects it has caused.** Sweep D1: a page deleted in Organize is still in the file saved
  straight after (data loss; reproduced again today on 120 pages, 2 of 2, kept as the test
  `lifecycle.spec.ts` c2). The saved signature that was forgotten (D3: nothing about it was
  in the app's own storage). Arabic typed in a form field vanishing from the page, and a
  drop-down showing the wrong words (`vite/embedPatches.ts:263`, `:279`). Find doing nothing
  for a moment after OCR (seen today: the viewer is reopening the file).
- **What it costs, measured.** A second of hand-over on every page change and save; every
  search done twice; the file held by both engines (sections 2 and 3).
- **Recommendation: refactor behind tests.** One small module that owns "the current bytes"
  with a version number: every change, from either engine, makes a new version; Save,
  autosave, export and tab switching ask it for version N and wait for exactly that, instead
  of each caller checking refs. No timers as correctness. The whole-job specs added today
  (`apps/web/e2e/lifecycle.spec.ts`) and `saving.spec.ts` are the safety net.
- **Effort:** 2 to 3 weeks. **Risk:** medium (it is the save path); lowered by landing it
  behind the existing byte-level specs, one caller at a time.

### R2. One 2,881-line file holds all document state

- **Evidence.** `state/AppContext.tsx`: 2,881 lines, with 52 `useRef`, 22 `useState`, 90
  `useCallback` and 32 `useEffect` in one component. Opening, tabs, saving, undo, organize,
  edit, password, recovery, cloud saves and the viewer hand-over share its refs.
- **Defects it has caused.** Found today (c3 in the spec): after any change to the number of
  pages in Organize, "Insert pages from a file" answers "That file could not be read as a PDF"
  for a good file, because line `:1982` compares against the page count the file was opened
  with (`core/client.ts:151`, `:161`), not the count now. Sweep D6: Undo and Redo of a text
  edit replay "paragraph number N" (`edit/editStack.ts:21-27`) on a page whose paragraphs have
  since changed. Sweep §4 rows 4, 5 and 7 (errors swallowed in this file). All are the same
  kind: a value remembered in one place and stale in another.
- **Recommendation: refactor behind tests,** after R1 and by the same route: lift out, one at a
  time, the tab store, the save pipeline, the organize history and the edit history into
  modules with their own unit tests; `AppContext` keeps only the wiring.
- **Effort:** 3 to 4 weeks, spread; each extraction is a few days and ships alone.
  **Risk:** low to medium per step.

### R3. Desktop-only code that nothing runs automatically

- **Evidence.** `docs/testing/feature-map.md`: of 203 features, 50 exist only in the desktop
  app and 42 of those have no test that clicks them. No workflow on a pull request starts the
  Windows or Mac app. The one workflow that does (`desktop-windows.yml`) runs on request or on
  a push to `windows-build`, and marks 7 of its steps `continue-on-error`, so those cannot
  fail a build.
- **Defects it has caused.** Almost everything the owner reported on 2026-12-21: double-click
  not opening the file, the drop panel's pointer, the settings board, My details. And the bug
  that "returned with another update" (`docs/testing/regressions.md` §1) returned because
  nothing ran the path.
- **Recommendation: repair in place.** Make the Windows run a required check with a small
  script of real clicks: install, double-click a PDF with an Arabic name, drag onto the drop
  panel at 200%, fill and save, restart and find the signature and My details. This is test
  work, not product work, and it protects every other item on this list.
- **Effort:** 1 to 2 weeks. **Risk:** low. **Do this first.**

### R4. Build-time patches inside a third-party viewer

- **Evidence.** `packages/ui/vite/embedPatches.ts` rewrites EmbedPDF's minified bundle as it is
  built: 26 patches. Most swap English words for translations; eight change behaviour
  (`:175-200`, `:263-305`), matched against minified names
  (`find: 'onChange:h,onBlur:i,style:{...Gf,opacity:0},children:l.map('`, `:280`). The version
  is pinned exactly (2.15.1); the build fails if a patch no longer matches, which is the right
  guard, and also means the viewer cannot take an upstream fix without redoing them.
- **Defects it has caused.** Each behaviour patch is a bug that was met: the signature that
  needed initials (D4), a signature blank on a turned page, drop-downs, doubled list options,
  letters lost when typing fast on a slow PC, Arabic vanishing from a field.
- **Recommendation: repair in place now; selectively replace later.** Now: keep each patch
  with a browser spec. Next: offer the fixes upstream so they stop being patches. Later, if
  forms keep producing bugs, replace the viewer's form-filling layer by our own fields over
  the engine: the first slice of the "one engine" path, on the tool the company's staff use
  most.
- **Effort:** upstreaming, days; own form layer, 4 to 6 weeks. **Risk:** medium for the latter.

### R5. The same feature written once per platform

- **Evidence.** PDF to Word, Excel and PowerPoint: TypeScript in `packages/ui/src/export`
  (about 3,900 lines) and Swift in `apps/ios/PDFEditor/Export` (1,663 lines:
  `DocxWriter.swift`, `DocxLayout.swift`, `PptxWriter.swift`, `OfficeExport.swift`…). Cloud
  drives likewise (`packages/ui/src/cloud`, `apps/ios/PDFEditor/Cloud`). `CLAUDE.md` says it
  plainly: "a fix to one of those is made in both places". (Since 2026-12-31 the iPhone runs
  the TypeScript converter itself, `Export/OfficeConverter.swift`; the cloud drives remain.)
- **Defects it has caused.** The owner's report on conversion (tables, fonts, "PDF to
  PowerPoint is not configuring the font") was fixed in the TypeScript (merge `5a555e2f`,
  which touches no file under `apps/ios`); the Swift copy is a separate piece of work with
  separate tests. And export is the slowest measured step (section 2).
- **Recommendation: selectively replace.** Move the conversion into the engine as ops
  (`export.docx`, `export.xlsx`, `export.pptx`): the engine already supplies the lines, tables
  and pictures. `convert-quality.spec.ts`, `export-office.spec.ts` and
  `docs/testing/conversion-scores.md` carry over as the proof, and the iPhone gets the same
  output.
- **Effort:** 3 to 5 weeks. **Risk:** medium, well fenced by the existing scores.
- **Not in version 1.0 (recommendation of 2026-12-31).** Moving it is the right end, not the
  right moment. (a) What it gains is speed and one place for a fix; it corrects no wrong output
  by itself. (b) The engine is already 43 to 44 % of an export's time (measured: 65.8 of 152 ms
  a page of text, 154.6 of 349 ms a scanned page, `docs/testing/benchmarks.md`), so even if all
  the script's share vanished an export would be a little over twice as fast (inferred). (c) The
  converters are being corrected right now against the owner's own files; a rewrite would throw
  away proof that has only just been gained, and 1.0 is meant to stand for months. (d) Much of
  the script's share is likely one piece of work, writing each page picture as a PNG on the
  page's own thread (`export/png.ts`; inferred, not profiled): that can be moved on its own, in
  days, with the same bytes as its test. Take the move up after 1.0, one format at a time, Word
  first, each switched on only when it scores no lower than the script it replaces.

### R6. Positions and scales converted in many places

- **Evidence.** `docs/testing/regressions.md` §1: a pointer position crosses three kinds of
  pixels, and each window converted its own way; that entry names one function per side
  (`apps/desktop/src-tauri/src/geometry.rs`, `packages/ui/src/core/hostPoint.ts`) and a test
  that forbids new copies. The same pattern remains between page points and screen pixels: 14
  files of the interface and the desktop host touch the device's pixel ratio or scale factor,
  and edit, export, OCR, signatures and forms each scale by hand. The engine's own API
  measures some rectangles from the top of the page (`forms.create`) where PDF measures from
  the bottom; today's form fixture for the new spec was first written upside down for that
  reason.
- **Defects it has caused.** The drop panel bug, twice.
- **Recommendation: repair in place.** The same cure: one page-to-screen helper in the
  interface, callers moved to it as they are touched, and a lint-style test against new hand
  conversions.
- **Effort:** 1 week, opportunistic. **Risk:** low.

### R7. Failures that say nothing

- **Evidence.** 182 `.catch(() => undefined)` or `.catch(() => null)` in `packages/ui/src`
  (not counting tests); the sweep's §4 lists the 20 places that sit on something the person
  did.
- **Defects it has caused.** "After three months it does not know who I am" has at least one
  cause here (My details that cannot be read look like no details, D2).
- **Recommendation: repair in place:** one helper that either succeeds or tells the person,
  and a test that fails a new silent catch on a person's action.
- **Effort:** 1 week. **Risk:** low.

## 6. The order to do it in

1. **R3**, the Windows click test as a required check (1 to 2 weeks). Without it, every fix
   below can come back unnoticed, which is the owner's sharpest complaint.
2. **Today's two data defects** (c2 and c3 in `lifecycle.spec.ts`): days.
3. **R1**, one owner of "the current bytes" (2 to 3 weeks), then **R2** in slices.
4. **Memory and speed inside what exists** (1 to 2 weeks, each with a number in
   `scripts/bench/thresholds.json`): autosave that rewrites and compares the whole file each
   minute; the engine's extra copy on open; Organize's undo as whole files; reading the text
   once in the background, and not waiting for the second engine, so that search answers at
   once.
5. **R5**, Office conversion into the engine (3 to 5 weeks), after version 1.0.
6. **R4**, **R6**, **R7** alongside, as the code is touched.

About three months of one engineer's work in total, shipped in small pieces, each behind a
test that fails first. Against that, a rebuild is months before the first of twenty tools
works again, on the same design decisions, with none of today's tests applying.

## 7. What this assessment did not prove

- No number here is from Windows or a Mac, or from the installed desktop app. It uses the
  native engine (the faster column) with the same interface and viewer, so the proportions
  should hold; that is an inference, not a measurement. `scripts/bench` runs anywhere the web
  build runs; the native example runs on any PC with Rust.
- Every time was taken on a shared, busy machine. Memory was read as the renderer process's
  resident size on Linux; a web view on Windows counts differently.
- How the 2.4 GB divides between copies of the file and pages the viewer has drawn was not
  separated, and which buffers the interface's three to five copies are was not traced.
- The split of Export to Word between engine and script (66 ms of 150 to 175 ms a page) was
  measured for the engine calls alone in Node; the script's share is the remainder, not
  profiled. Why 2,000 pages did not finish was not looked into.
- Efforts are estimates from reading the code, not from doing the work.
