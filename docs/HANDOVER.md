# Hand-over — where things stand (2026-12-01)

Keep this file current at the end of every job. Read `CLAUDE.md` first; the workflows are described
in `docs/ci.md` and releasing the desktop app in `docs/updates.md`.

**How to read this file.** The sections above "History" were written on 2026-12-01 from the tree,
the GitHub releases and branches, and the project's notes; each line says which. Everything under
"History" was written at the end of the job it describes, between 2026-10-18 and 2026-11-15. It is
kept as written and was not checked again: the builds, pull requests and "waiting" items it names
are of those days.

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

## The iPad that stopped answering as a file opened (2026-12-31 and 2027-01-01, same branch)

- A fault of iOS 26 itself: SwiftUI works out on a background queue how to compare its values, and
  until that is ready a `NavigationSplitView` lays its window out without end, which starves that
  queue. Four starts in seven on GitHub's simulated iPad, up to minutes; an empty split view does it
  too (runs 53101532554, 53104648873). `Main` in `PDFEditorApp.swift` has the comparing done at once,
  on an iPad only: 41 layouts at each of 7 starts, against 37 to 10,582 without it. In a Debug
  build the start costs about 1.4 s more of processor time; in a Release build, which is what people
  get, it costs nothing: quiet after 4.2 s against 4.5 s, 3.9 s computed against 5.0 s, the middle of
  seven starts each on an iPad simulator with an empty Library (run 53118689873, asked for with
  `only=measure-start`). Not tried on a real iPad.
- **For the App Store:** the setting's name (`AG_ASYNC_LAYOUTS`) is not documented by Apple. We know of
  no refusal for it, and of no published app that says it ships it. If Apple objects, take `Main` out
  and replace the split view with a `UISplitViewController` of our own.
- Found on the way: held upright, a shared file opened beside the Library instead of taking the
  screen. `LibraryShell` now chooses the columns before it builds them (`columns(for:)`).
- Home and My documents made a bookmark for every row each time it was drawn; now only when it is used.
- The number pad covered Cancel on Go to page on an iPad: fields for a number use `.digits`.
- "رقم الفاتورة" (the invoice's number) opened Quick tools: رقم, حول, قسم and فصل are commands only when
  a page or a file follows (`CommandBook.alsoWords`).
- To look into such a stop again: `-warraqHoldups <file>` writes down each time the screen did not
  answer, how much was computed and how often the window was laid out meanwhile. Under 100 times is
  healthy on any Mac; thousands is a window that never settles.
- **The iPad that stopped for good after a signature.** As the pages are replaced after a change (a
  signature, a mark), the old pages' views give up the keyboard focus while SwiftUI is drawing, and
  SwiftUI, asking who has it now, goes round in its own update. Giving the focus up first does not
  stop it (run 53087270683). It took a third of a second most times, some two hundred rounds for
  each signature, and was first left as it is. That was wrong: in run 53116808964 it went round 26
  million times, the processor at 100%, on a calm Mac, and did not end. What was thought to be the
  test program reading the log too slowly (run 53110368201) was the same. The new document, and a
  new layout of the pages, are set once SwiftUI's update is over (`updateUIView` in `PDFKitView`).
  `SignatureHoldUITests` reads the app's log and wants no round at all. Syntax checked only.
- An iPad started on its side with a document open, turned upright and turned back, kept the document
  alone on the screen: the Library and its sidebar did not come back (same run). The columns are
  asked for when the turn is over now (`showColumnsAtRest`), and passed on the iPad (run 53116808964).
- The same file says each finger that reached the app and on what, for a press that did nothing.

## Pictures that lost pages on the iPhone, and new store pictures (2026-12-31, same branch)

- Row J15 of the bug list. A TIFF of many pages gave its first page only, and a file that could not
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
- Ask ZOOD on the iPhone took a tool's word anywhere for a command ("كم عدد سكان الرياض" opened the
  scanner) and opened a file that shared any letters with what was said. A command must now be built
  like one, and a file is opened only when every telling word of what was said is in its name
  (`PDFEditor/AI/CommandBook.swift`, `CommandTests`). Rows P21 and P22 of the iPhone break-test.
- With the largest letters, the words on small buttons broke in the middle and Arabic's joined
  letters came apart (P28). Those rows now stand one under the other (`RowOrStack`).
- On an iPad, 23 English texts called it an iPhone; they say "this device" now, and
  `check-arabic.py` fails one that does not (P30). Redact and Prepare form had the keys of Reader
  Mode and Pages; they are Command-Shift-R and Command-Shift-P now (P29).
- The App Store pictures of 0.2.0 showed the old code name in the sample pages. They have papers of
  their own now (`scripts/ios/store-samples.mjs`, `tests/fixtures/store/`), and the pictures of the
  phone remote, sharing and Settings from PR 125 are in. Taking them is a run of the
  `App Store screenshots` workflow; nothing goes to a store by itself.

## The owner's notes of 2026-12-31: four more problems, and what was built for each that day

He met four problems while filling in and signing a scanned form on Windows, and said more notes
are coming. They were checked against 0.4.45 and against the pull request below: **neither fixes
any of them.** They are written up, with what was tried and what a fix needs, in
`docs/backlog/owner-notes-2026-12-31.md`. He asked for the list first and said go the same day.
Built is not released: each part goes into version 1.0 once a checker has passed it.

- **N1.** On a scanned form nothing finds the places to fill: field detection reads only what a
  page draws, a scan draws one picture, and Fill & sign never runs detection anyway. *Built the
  same day, the engine's part only: `forms.detect` looks into the page's picture
  (`packages/core/API.md`, "Blanks on a scanned form"; its scores are in
  `docs/testing/scanned-forms.md`). The screen that offers what it finds is made on another
  branch: nothing of it shows in the app yet.*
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
- **Limits.** An underline or a link box drawn with the words stays where it was when they are
  moved. Two spaces in a row become one in the document's own text. A block with a set width that
  is corrected on the iPhone, which sends no width, can still shrink.
- **Not tried:** Windows (his PC is at 200%: the tests run at that scaling in a browser, not in
  WebView2), a Mac, and the iPhone app, which has the engine's part and none of the screen's; its
  Swift was not compiled here.
- **Waits on the owner:** a try on his PC, and what else "like Acrobat" should cover.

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
  without one, as it always has: the window and the batch now say so. Not said yet by the editor's
  own Extract and Split, nor by Combine.
- **Left for a release:** the PDF guides and the website's help pages (`make-guides.mjs`).
- **Found, belongs to the engine:** when a page object holds a whole number too long for 64 bits,
  the engine's page list loses that page while the renderer still counts and draws it, so a tool
  that takes pages by number works on the page after the one asked for. Run with a made-up file:
  Extract gave page 4 for page 3, Delete took page 4 away for page 3. `page_count` in
  `warraq-core/src/lib.rs` is the larger of the two counts, which hides that they differ.
- **Waits on the owner:** a try on his PC; and whether "cut out" can also mean a part of a page
  (crop), which the ring does not have.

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
  Seen while reading, left as it is: Tauri's installer registers the open command with the
  program's path unquoted (`C:\...\ZOOD PDF\warraq-desktop.exe "%1"`). Windows finds the
  program all the same, unless a program named `ZOOD.exe` sits beside the folder; quoting it
  would need our own copy of Tauri's installer template.
- **Open, not fixed:** Quit asks about unsaved work from a count an effect reports
  (`updates/UpdateBanner.tsx`, `src-tauri/src/quit.rs`): a change made and Quit pressed in the
  same breath may go unasked (seen in the code, not reproduced).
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
  `docs/testing/settings-proof.md`. The one that matters: "Fit width" shows the whole page in a
  window about 1195 to 1440 px wide, the desktop app's first window (1280) among them; the cure is
  one line but changes how every file first appears, so it waits on a full run of the browser
  tests and the owner's yes.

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
- **Still open**: a drop-down that also takes typed text (`/Ff` Edit) can only be chosen from,
  not typed into (EmbedPDF has no control for it); a list (not a drop-down) with Arabic
  options is right on screen but other readers show its rows empty after Save (PDFium draws
  the saved rows); two options of a several-choice list clicked within a fraction of a second
  can lose the first; the words of a redrawn Arabic option are in Amiri. Not tried on Windows
  itself: a drop-down opens the system's own list there (WebView2), which a Linux session
  cannot show.
