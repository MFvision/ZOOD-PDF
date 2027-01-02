# Feature map: what ZOOD PDF does, and what proves each thing works

Written 2026-12-21 from the code at `fbaac76a` (the `app` branch plus the unreleased forms and
voice-key fixes). It answers one question the owner asked: "How about things that I didn't
find? The application has a lot of features."

The list comes from the product itself, not from older documents: the tool registry
(`packages/ui/src/tools/tools.ts`), the menus (`shell/menuModel.ts`), every key in
`state/settings.ts`, Ask ZOOD's command book and settings book (`ask/book.ts`,
`ask/settingsBook.ts`), the quick tools (`quick/plan.ts`), the drop panel's tiles
(`DROP_ITEMS`), and the commands the desktop app registers (`generate_handler!` in
`apps/desktop/src-tauri/src/lib.rs`).

## How to read the "Proven by" column

- **click spec**: a browser test in `apps/web/e2e` clicks the feature as a person would, with
  the real engine, and checks the result (usually the saved file). This is the only proof that
  a feature works end to end, and only for the web build.
- **click spec, faked desktop host**: the interface is clicked for real, but the desktop app
  behind it is a script that answers the way the test expects. It proves the interface, not the
  desktop app.
- **unit tests only**: pieces are tested on their own. Nothing clicks the feature.
- **nothing**: no test of any kind was found.
- *(desktop only)*: the feature exists only in the installed Windows or Mac app, which no
  browser test can run.
- "Driven by hand today" means the sweep of 2026-12-21 clicked it in a real browser with
  made-up Arabic and English files; results are in `sweep-2026-12-21.md`.

## The numbers

| | Count |
|---|---|
| Features listed | 208 |
| Proven by a real click in a browser spec | 153 |
| Clicked, but against a faked desktop host | 12 |
| Unit tests only | 43 |
| Nothing | 0 |
| Desktop-only (cannot run in a browser test) | 50 |
| Desktop-only with no click proof of any kind | 38 |
| Rated high risk | 25 |

Recounted 2026-12-31: the rows that said **nothing** now have a click spec. A click spec is a
proof that the feature was tried, not that it passed: where one found a fault, the row says so,
and whether it is fixed (the bug list of PR 153, row H20).

The pattern is plain. What runs in a browser is well proven: the 20 tools, saving, Arabic text,
the Library. What exists only in the desktop app is proven by unit tests of its parts and almost
never by anything that starts the app and clicks it. Nearly everything the owner reported today
(double-click to open, the drop panel's pointer, the settings layout board, My details on the
keychain, the signature that is not remembered) sits in that second group, or in a browser
feature no spec clicks.

## Which workflows really run the app

| Workflow | When it runs | Does it start the built app? | What it checks |
|---|---|---|---|
| `ci.yml` | every pull request and push | No | Lint, unit tests, typecheck, the whole browser suite (`pnpm e2e`) and Ask ZOOD's scripted island (`e2e:ask`, fake host), engine tests, desktop crate tests on Mac and Windows, and that an installer file was built. The installer is never installed or started. |
| `desktop-release.yml` | a release build | Yes, barely | Starts the Windows `.exe` and the Mac app and checks each is still running after 45 seconds. Nothing is clicked. |
| `desktop-windows.yml` | only a push to the `windows-build` branch, or by hand | Yes | On a real Windows desktop: the ring (3 gestures), the right-click quick tools (Word, Compress, a broken file), Ask ZOOD's island (tap key, typing island shown), CPU and memory, and screenshots still working. Each of these steps is `continue-on-error`, so a failure does not turn the build red. It does not open a PDF by double-click, print, save, update, or touch the drop panel. |
| `desktop-store.yml` | Store package | A probe only | Builds the Store package and runs the shell-extension probe. |
| `android.yml` | pushes touching the app | Yes | Installs on an emulator, starts, opens one PDF by "Open with", keeps screenshots. |
| `ios-compile.yml` | pull requests touching iOS | Simulator unit tests | Compiles, runs Swift unit tests. No interface test. |
| `app-store-screenshots.yml`, `ios-library-pictures.yml` | by hand | Simulator | Take pictures; they are not checks. |
| `voice-lab.yml`, `website-hostinger.yml`, `desktop-promote.yml` | | No | A voice lab, the website, and moving a build to the stable channel. |

So on every pull request, nothing starts the Windows or Mac app. The only real-desktop clicks
are in `desktop-windows.yml`, which runs on demand and cannot fail the build. That is how a
desktop bug can be fixed and come back in a later update without any test noticing.

## The features

### Open

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Open a PDF (button, Ctrl+O, file picker) | toolbar, File menu, Home | **click spec**: view, editor, tools (every spec opens this way) | Only Latin file names in fixtures; Arabic names driven by hand today (work) | low |
| Open by double-click in Explorer/Finder, "Open with", second launch *(desktop only)* | host: startup_file, single-instance | **unit tests only**: AppContext start path has no test; host `startup_file` untested | Never run on a real PC in any workflow; owner-reported bug | high |
| Drop a PDF on the window (open / join Combine / Open instead) | window | **click spec**: combine.spec (6 drop tests) | none found | low |
| Password-protected file: ask, wrong password, cancel | open dialog | **click spec**: tools.spec Protect, combine.spec, compare.spec | none found | low |
| Damaged / half-downloaded / not-a-PDF file is named, app stays up | open | **click spec**: organize.spec (unreadable), stored-state.spec; driven by hand today | none found | low |
| Large file (17 MB, 400+ pages) opens with progress | open | **click spec**: large-file.spec | 420 pages, 20 MB. Found and fixed 2026-12-31: opening a tool within a second of a page jump stopped the jump halfway | medium |
| Non-PDF picked or dropped becomes a PDF (Word, Excel, PowerPoint, picture, text) | Create PDF | **click spec**: create.spec, home.spec | none found | low |

### Tabs

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Several files as tabs; drag pages onto a tab | tab bar | **click spec**: tabs.spec:8; before they have arrived: copy-to-tab.spec | none found | low |
| Tab groups: name, fold, move | tab bar | **click spec**: tabs.spec:45 | none found | low |
| Tab comes back on the page it was left on | tab bar | **click spec**: tabs.spec:111 | none found | low |
| Reopen last session's tabs at start (lazy tabs, missing file notice) *(desktop only)* | host: session_save/load | **click spec**: open-save.spec (B2, B3), against a stand-in host. A session that fails to save is said: failures-are-told.spec; session.rs and drives.rs unit tests | Desktop only; a real network drive is untested | high |
| Open in separate windows instead of tabs *(desktop only)* | Settings > Viewing (openIn), host doc_window | **unit tests only**: doc_window.rs 1 test | none found | medium |

### Home

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Greeting, hero cards (Open, Create, Edit, Convert, AI, More) | Home | **click spec**: home.spec, design-screenshots | Hero cards other than Open/AI not clicked | low |
| Recent files list, ⋯ menu, remove | Home | **click spec**: home.spec:217, recent.spec | On the web a recent entry can only re-ask for the file | low |
| Recent file opens directly from where it was *(desktop only)* | host: recent_remember/path | **unit tests only**: recent.rs 4 tests | Failure to remember is silent (host-tauri.ts:275) | medium |
| Recent-file first-page picture, forgotten on redaction/password | Home | **click spec**: recent.spec:44,75 | none found | low |
| Starred | Home | **click spec**: home.spec:217,249 | none found | low |
| Tags view | Home | **click spec**: home.spec:249 | none found | low |
| Folders view: New folder, files in folders | Home | **click spec**: home.spec:134 | none found | low |
| Search (Ctrl+K): recent names and Library text | Home | **click spec**: home.spec:64; a hit whose file was saved again by another program | none found | low |
| AI card: suggestion chips and typed question | Home | **click spec**: home.spec:163,206 | none found | low |
| Cloud drives section | Home | **click spec**: cloud.spec:524 | none found | low |

### View

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Page navigation: next/previous, page box, Go to page | toolbar, Edit menu | **click spec**: view.spec:29 | Arabic-Indic digits, out-of-range and empty input driven by hand today | low |
| Zoom in/out, Fit width, Fit page, Actual size, zoom list | toolbar, View menu | **click spec**: view.spec:29, native-menu.spec:92, reader-basics.spec (Fit width in middle-sized windows) | Actual size and the zoom list are not clicked | low |
| Page layout: continuous / one page / two pages / book | View menu, Settings | **click spec**: reader-basics.spec (wheel, Page Down/Up, Space, Home/End, arrows in each layout; Arabic interface) | Sweep D5 fixed 2026-12-21. End on a file whose last page is small says the page before it | low |
| Turn the view a quarter (the file is not changed) | the viewer's own page menu: View › Markup toolbar › Page Settings | **click spec**: reader-basics.spec "viewing: the view turned" (turn, double and triple click, the search's mark, turn back) | Not in the View menu, and no key: the viewer's own Ctrl+] and Ctrl+[ go to the next and the previous page instead. Ask ZOOD does not know it | medium |
| Pages panel (thumbnails), right-click page menu | left pane | **click spec**: reading-pages.spec, toolbar.spec, save-integrity.spec (Delete, Replace, Insert and Extract from this menu, looked at in the saved file) | Add Page, Rotate and Split PDF from this menu are clicked by no spec; they go the way Delete and Extract go. Until 21 December the specs looked only at the page count in the toolbar, and the menu's changes never reached the page view or the saved file | medium |
| Bookmarks pane | left pane | **click spec**: panes.spec:66,206 | none found | low |
| Attachments pane: list, save, add, remove | left pane | **click spec**: panes.spec:114,244 | none found | low |
| Layers pane: show, hide, keep with file | left pane | **click spec**: panes.spec:160 | none found | low |
| Find (Ctrl+F): Arabic with/without diacritics, next/previous, options | toolbar | **click spec**: view-text.spec:75,111; words typed at once, and in a form: find-typing.spec; what is filled in on a form's line: filled_blanks.rs | none found | low |
| Select and copy text in reading order (Arabic) | page | **click spec**: view-text.spec:200,216; reader-basics.spec (drag over lines, to a line's end, from the margin, across pages; double and triple click; Shift+click; right-click Copy; Ctrl+A); shadowed-titles.spec (words with a shadow, copied, found and redacted); « » and brackets in Arabic: engine test mirrored_signs.rs; lines of both scripts: mixed-lines.spec, engine test mixed_lines.rs | Sweep D7 and D12 fixed 2026-12-21. A drag that starts in the margin draws the rubber band, not a selection. Part of a line of mixed Arabic and Latin can select letters that are not next to each other as read. A click on empty space within half a second of a double click does not let go of the word (the viewer waits for a third click) | medium |
| Read aloud: play, pause, resume, stop, sentence highlight | toolbar | **click spec**: read-aloud.spec (3) | Uses a stub voice; real voices are desktop | low |
| Present (full screen, keys, black-out, AI-made slides, from the phone's messages) | toolbar, Tools menu | **click spec**: present.spec; pageQueue.test, soft_masks.rs | a real phone, a real second screen | low |
| Appearance: System / Light / Dark | View menu, Settings | **click spec**: view.spec:118,140 | none found | low |
| Looks (13 themes) | View menu, Settings | **click spec**: view.spec:140 (one look), unit styles/premiumThemes | Only one look is clicked | low |
| Night reading | Settings > Viewing | **click spec**: settings-behaviour.spec | none found | low |
| Reading direction (document / RTL / LTR) | Settings > Viewing | **click spec**: settings-behaviour.spec | none found | medium |
| Language switch Arabic/English, right-to-left | menu bar select | **click spec**: embed-arabic.spec, create.spec:138, support.spec:185 | none found | low |
| Markup toolbar on/off | toolbar, View menu | **click spec**: phone.spec:26 | none found | low |

### Save

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Save (incremental: original bytes kept, changes appended) | toolbar, Ctrl+S | **click spec**: saving.spec (3), editor.spec:87 | none found | low |
| Save on desktop: native Save panel, write beside original, atomic replace *(desktop only)* | host: save::save_file | **click spec, faked desktop host**: desktop-files.spec:177,205; save.rs 8 tests | Real disk conditions (file open in another program, read-only folder) never run on Windows | high |
| Save a copy to this device (cloud file) | File menu | **click spec**: cloud.spec | none found | low |
| Unsaved-changes prompt on close / tab close / quit | dialog; host quit.rs | **click spec**: quit-unsaved.spec (6, a stand-in host: a letter, a pen stroke, a deleted page, words not applied, nothing changed); quit.rs 4 tests, updates/unsaved.test | Web close prompt driven by hand; the desktop one by hand on Linux only (2026-12-31), never on Windows or a Mac | high |
| Autosave and recovery offer after a crash | history/ | **click spec**: recovery.spec (3), open-save.spec (A12 to A14), stored-state.spec:80 | history/ has no unit tests; a failed autosave is silent (HistoryEffects.tsx:80) | medium |
| Versions… (earlier saves, restore; gone once a redacted file is saved) | File menu | **click spec**: versions.spec, open-save.spec (A15, A16), redact-copies.spec | English and Arabic | high |
| Output place and name pattern for tool results *(desktop only)* | Settings > General; quick/output.ts | **unit tests only**: quick/output.test | none found | medium |

### Edit

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Edit text: replace a paragraph, Arabic reshaped | Edit tool | **click spec**: editor.spec:50,87; edit-font.spec (8); edit-looks.spec (bold, red and larger words stay so when another word is corrected); edit-unseen.spec (words of Google Docs and titles with running colours are seen in the saved file); edit-lists.spec (an item stays beside its number and goes on under its words, English and Arabic); edit-room.spec (an item written longer stays off the next one, and it is said when no size fits); mixed-lines.spec and engine test mixed_lines.rs (lines of both scripts, contracts and forms in two languages) | Letter spacing of a corrected text is lost | low |
| Add text where you click | Edit tool | **click spec**: editor.spec:66; added-text.spec (typed on the page, wraps at its edge, stays chosen) | Not tried in the installed app on Windows at 200% (owner's notes of 2026-12-31, N2) | medium |
| Text moved, made larger or smaller, given a width, deleted: added text and the document's own | Edit tool | **click spec**: added-text.spec (drag, keys, Move, Undo, the saved file read by both engines, Arabic, dots and marks kept at the foot of the page, 200%, touch); edit-underline.spec (the line under words goes with them); set down on another line: text_blocks.rs; what is filled in on a form's line of signs: edit-underline.spec, filled_blanks.rs | A link goes with its words: edit-looks.spec, engine `edit_web_page.rs`. Not tried in the installed app on Windows | medium |
| Font and size controls, Automatic font, open font library | Edit tool | **click spec**: edit-font.spec | Size control not clicked | low |
| Pictures: place, move, resize, rotate, crop, replace, delete | Edit tool | **click spec**: edit-pdf.spec:98,164,292 | none found | low |
| Links: add, move, re-point, remove; unsafe links refused | Edit tool | **click spec**: edit-pdf.spec:183,242,363,387 | none found | low |
| Undo / Redo (menu, keys, in editor, in text fields) | Edit menu | **click spec**: undo.spec (24: one history through every tool and tab); text-in-history.spec (text added, moved and deleted, in Edit and on the page); view.spec:67,85; native-menu.spec:132-180 | Not run on Windows or a Mac | medium |

### Organize

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Move, rotate, delete, insert blank, undo/redo, Done | Organize pages | **click spec**: organize.spec:64 | Spec uses 3 pages and waits for the viewer. On a 95-page file, Save pressed soon after Done wrote the old pages (sweep D1) | high |
| Extract pages as a new file | Organize pages | **click spec**: organize.spec:129 | none found | low |
| Insert pages from another file (incl. protected) | Organize pages | **click spec**: organize.spec:160,195,223 | none found | low |
| Split into files (every N pages / at selected) | Organize pages | **click spec**: organize.spec:246 | none found | low |
| Crop by margins, Trim white margins | Organize pages | **click spec**: organize.spec:314 | none found | low |
| Home > page tools menu (add, delete, rotate, replace, split, insert, extract) | Home | **click spec**: home.spec:291 | none found | low |

### Comment

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Highlight | Comment tool | **click spec**: comment-marks.spec | English and Arabic | medium |
| Underline | Comment tool | **click spec**: comment-marks.spec | English and Arabic | medium |
| Strike out | Comment tool | **click spec**: comment-marks.spec | English and Arabic | medium |
| Sticky note | Comment tool | **click spec**: comment-marks.spec | English and Arabic | medium |
| Text box (Arabic drawn into the saved file) | Comment tool | **click spec**: tools.spec:66 | none found | low |
| Draw (ink) | Comment tool | **click spec**: tools.spec:47 | none found | low |
| Rectangle | Comment tool | **click spec**: comment-marks.spec | none found | low |
| Arrow | Comment tool | **click spec**: comment-marks.spec | none found | low |
| Link (Insert Link dialog) | Comment tool | **click spec**: edit-pdf.spec:183 (Edit tool path) | Comment-tool entry point not clicked | low |

### Fill & sign

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Type on the page | Fill & sign | **click spec**: typed-on-page.spec (no letter lost, moved, changed, deleted, a form filled place after place, Arabic, a turned page, touch) | Not tried in the installed app on Windows at 200% (owner's notes of 2026-12-31, N2) | medium |
| Fill form fields: text (Arabic kept) | Fill & sign | **click spec**: tools.spec:132,153,167; one-tool-on.spec (which tool is shown as on) | none found | low |
| A scanned form: its places marked, filled from My details once approved, one Undo | Fill & sign | **click spec**: scan-fill.spec (11, a stamped scan and pages on their side among them), blankNames.test, blankOffers.test | Made-up scans only (`tests/fixtures/forms-scanned`), on Linux. Small labels are still misread: 105 of 125 right on 8 scans; those places stay empty. Not on the iPhone | medium |
| Fill form fields: drop-down, list box, check box, radio | Fill & sign | **click spec**: form-fill.spec (12: chosen words shown alone, Arabic lists saved, a drop-down typed into, its number checked when left, required fields named on Save, Tab pressed twice quickly for every kind of field, a wrong date typed quickly taken back, two rows of a list clicked quickly), prepare-form.spec:209 (ratings) | Owner-reported: drop-downs in real forms. A drop-down's arrow is PDFium's small one until an option with other stored words is chosen; the box of a typed drop-down has not been tried on WebView2 or WKWebView. A list, a tick box and a radio button have no name for a screen reader in the fill view (EmbedPDF's own) | medium |
| Create a signature (draw / type / upload) | Fill & sign | **click spec**: signature-saved.spec (drawn, typed), stamp-and-signature-kinds.spec (picture, typed in Arabic) | none found | high |
| Place signature | Fill & sign | **click spec**: signature-saved.spec (in a small window too), stamp-and-signature-kinds.spec | none found | high |
| Stamp | Fill & sign | **click spec**: stamp-and-signature-kinds.spec | The stamps are in English only, in the Arabic app too | medium |
| Fill a form from My details (review, then type) | AI / wallet | **click spec**: wallet.spec (6, another person's boxes and headings among them), ai-device.spec:64; ai-extras.spec:130; whose-unknown.test (whose detail a label asks for) | Uses a scripted model | medium |

### Protect

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Set a password; file reopens with it; edit keeps it | Protect | **click spec**: tools.spec:199 | Arabic password driven by hand today | low |
| Remove hidden information (metadata, scripts, attachments…) | Protect | **click spec**: hidden-info.spec (3) | none found | low |

### Redact

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Mark text and apply: text gone from the file wherever it hides, the rest of the page as it was, protected files, one mark of two, Save at once, the view stays where it was | Redact | **click spec**: redact-apply.spec (12, one of them: told of a bookmark or a title that still says the words), tools.spec:89; engine: `redaction/tests.rs`, `redaction/leak_tests.rs`, `still_said_tests.rs`, `redact_pictures.rs` | looks on real Windows and Mac screens | low |
| Find and redact: words, patterns, e-mail; rotated pages | Redact | **click spec**: redact-search.spec (15); engine: turned_pages.rs, redact_whole_words.rs, filled_blanks.rs | letters that stand inside each other go together | low |
| Redact an area | Redact | **click spec**: tools.spec, redact-apply.spec | none found | low |
| A photo, scan or plan under a mark: only the marked part is painted out  | Redact | engine: redact_pictures.rs, hostile.rs | the iPhone's own screen not tried | medium |
| Clear all marks | Redact | **click spec**: stamp-and-signature-kinds.spec | English and Arabic | low |

### Export

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Word (keep layout / text only) | Export | **click spec**: export.spec:113,177; convert-quality.spec (tables, words of another look, underlined and crossed-out words, bold that a browser made itself) | Not opened in Microsoft Word | medium |
| Excel (tables, right-to-left) | Export | **click spec**: export-office.spec:36 | none found | medium |
| PowerPoint | Export | **click spec**: export-office.spec:67; convert-quality.spec (fonts, tables, words of another look, underlined and crossed-out words) | Not opened in PowerPoint | medium |
| Text, Markdown, Web page, Page images | Export | **click spec**: export.spec:113,289 | none found | low |
| Progress, Stop, runs on after leaving the panel | Export | **click spec**: export.spec:205,227 | none found | low |
| Redacted / edited / protected content respected | Export | **click spec**: export.spec:252,304,321 | none found | low |

### Create

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| From Word, Excel, PowerPoint, HTML, Markdown, text, CSV | Create PDF | **click spec**: create.spec ("on an Arabic Excel sheet every cell stands on the side Excel gives it", and others); `create/numberFormat.test.ts` | none found | low |
| Charts on PowerPoint slides are drawn | Create PDF | **click spec**: create.spec ("charts on slides"); `create/chart.test.ts`, `export/roundtrip.quality.test.ts` | Charts in Word and Excel are left out, and counted | high |
| From pictures and multi-page TIFF | Create PDF | **click spec**: create.spec:82 | none found | low |
| From a scan, then OCR | Create PDF | **click spec**: create.spec:103 | none found | low |

### Combine

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Add, reorder, combine; protected and unreadable files | Combine | **click spec**: combine.spec:151,186,218 | none found | low |

### Compress

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Lossless / 150 dpi / 96 dpi | Compress | **click spec**: compress.spec (3) | 96 dpi choice not clicked; no unit tests in compress/ | low |

### Compare

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Against earlier revision / another PDF / ignoring diacritics / by look | Compare | **click spec**: compare.spec (5) | none found | low |

### OCR

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Arabic scan recognised, layer saved; deskew; clean-up options | Scan & OCR | **click spec**: ocr.spec (8: English pages, turned, stamped and faint scans too), library-ingest.spec | Persian/Urdu choices not clicked | low |

### Prepare form

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Add text field | Prepare form | **click spec**: tools.spec:116; field-properties.spec (Escape, a new name undone); form-undo.spec (42: a field deleted, linked, moved or set otherwise, on a form someone else made, each taken back by one Undo) | Found and fixed 2026-12-31: a deleted field stayed in the saved file, Undo gave back a damaged one, two of a file's own could not be linked, a drawn field was not printed by strict readers | low |
| Add check box | Prepare form | **click spec**: form-field-kinds.spec | Found and fixed 2026-12-31: an Arabic name was saved garbled; ticks were missing from pictures the ZOOD engine draws | medium |
| Add radio button | Prepare form | **click spec**: form-field-kinds.spec | Found and fixed 2026-12-31: two buttons with one name both stayed chosen; missing from pictures like the tick; Undo of the first choice (whichever button it was) and of moving a button did nothing (form-undo.spec) | medium |
| Add drop-down | Prepare form | **click spec**: form-field-kinds.spec | Found and fixed 2026-12-31: an Arabic name was saved garbled | medium |
| Add list box | Prepare form | **click spec**: form-field-kinds.spec | none found | medium |
| Detect fields on a flat page, calculations, ranges, flatten | Prepare form | **click spec**: prepare-form.spec:82,164,209 | Prepare form itself was not tried on a scanned page again; Fill & sign offers a scan's places (N1) | medium |
| Scripts listed and never run; XFA form converted | Prepare form | **click spec**: prepare-form.spec:43,63 | none found | low |

### Page marks

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Watermark (text, picture) | Page marks | **click spec**: marks.spec:89,254 | none found | low |
| Header & footer, page numbers, Bates numbers | Page marks | **click spec**: marks.spec:89,155,190 | none found | low |

### Digital signature

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Sign with a certificate file, verify, tamper check | Digital signature | **click spec**: signatures.spec (7) | none found | low |
| Sign with a smart card / token (PKCS#11), timestamp server *(desktop only)* | host: signing::pkcs11_*, net_exchange | **unit tests only**: signing.rs 9 tests | Needs a real token; never run | medium |

### Standards

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| PDF/A-2b, PDF/X-4, preflight | Standards | **click spec**: standards.spec (4) | none found | low |

### Accessibility

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Check, reading order, tagging | Accessibility | **click spec**: accessibility.spec (2) | none found | low |

### Batch

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Steps over many files, saved actions, zip result | Batch | **click spec**: batch.spec:57,106,151 | none found | low |
| Batch over a real folder, written beside the files *(desktop only)* | host: batch_list_folder, batch_write | **unit tests only**: batch.rs 4 tests | none found | medium |

### Library

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Index files, search Arabic, open at the hit, tags, rules, delete index | Library | **click spec**: library.spec (7), library-ingest.spec (2), browser-words.spec (its dates, in both languages), library-desktop.spec (4, a result on the desktop, with a stand-in host), library-locked.spec (3, a file given a password or met half written) | none found | low |
| Watch real folders, scan, keep the index on disk *(desktop only)* | host: library_* | **unit tests only**: library.rs 15, places.rs 4 tests | none found | medium |

### AI

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Chat about the document: stream, follow-up, Copy, Listen, New chat, Stop | AI tool | **click spec**: ai-chat.spec (6) | Scripted model, not a real one | medium |
| Summarize a long document (reads every page) | AI tool | **click spec**: ai-chat.spec:187,348; chat.test.ts, modelForThisComputer.test.ts | Scripted model in CI. Real models read by hand 2026-12-31 (`docs/local-ai.md`, Summaries, measured); not on Windows | high |
| Citations go to the page | AI tool | **click spec**: ai.spec:218,270 | none found | low |
| Translate page, suggestions wrap | AI tool | **click spec**: ai.spec:105,250 | none found | low |
| Talk in the chat: dictate, converse aloud, fill a form by its questions (desktop) | AI tool | **click spec**: talk-form.spec (10); answers.test, formTalk.test | The microphone, voice and hearing model are played; never run on Windows or a Mac | high |
| General chat with no document; commands typed in chat | AI tool, Home | **click spec**: ai-general.spec (4) | none found | low |
| On-device model: download, licence, delete (browser engine) | AI tool, Settings > AI | **click spec**: ai-device.spec:45,129 | Download is stubbed | medium |
| On-device model on the desktop (llama.cpp): download, run, cancel, health *(desktop only)* | host: ai::*, ai_health | **unit tests only**: ai.rs 18, ai_health.rs 6 tests | Real generation never run in CI | high |
| Other providers: Anthropic key, local server, LM Studio; wrong key; key kept or forgotten | AI tool | **click spec**: ai.spec:120,314,337,389,423,492 | none found | low |
| Redacted text never sent | AI tool | **click spec**: ai.spec:444 | none found | low |
| OCR correction, personal information finder, tables to Excel/CSV | AI extras | **click spec**: ai-extras.spec (4) | none found | low |
| My details (wallet): profiles, encrypted on device | Settings > My details | **click spec**: wallet.spec (6), ai-device.spec:64 | Desktop keychain path is unit only (profile.rs 6); a failed read looks like empty details (walletState.ts:25) | high |
| Memory ("remember that") | AI chat | **click spec**: wallet.spec:131 | Learning from past files does not exist as a feature | medium |
| Keep chats, answer language, AI scope, prompt chips order | Settings > AI | **click spec**: kept-settings.spec, settings-behaviour.spec | none found | low |

### Settings

Since this map was written, every setting has a click spec of its own: `settings-behaviour.spec.ts`
(what each row there proves, and which are proven only against a faked desktop host, is in
`docs/testing/settings-proof.md`). The "Proven by" cells below are as they stood before it.

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Settings window opens, pages, search settings | Ctrl+, | **click spec**: keyboard.spec:86, design-screenshots, support.spec:171 | Search box driven by hand today | low |
| startWith (Home / reopen last documents) | General | **click spec**: settings-behaviour.spec | none found | medium |
| checkUpdates *(desktop only)* | General | **unit tests only**: updates.test | none found | low |
| Reset all settings | General | **click spec**: settings-behaviour.spec | none found | medium |
| icons (colour/plain), iconSize, accent | Appearance | **unit tests only**: chosenLook.test, settingsBook.test | iconSize driven by hand today | low |
| reduceTransparency, reduceMotion | Appearance | **unit tests only**: chosenLook.test | none found | low |
| pageLayout default | Viewing | **click spec**: settings-behaviour.spec | none found | medium |
| openZoom (fit width / fit page / actual / as last time) | Viewing | **unit tests only**: state/zoom.test | Driven by hand today | medium |
| tabBar (always / with two or more) | Viewing | **click spec**: settings-behaviour.spec | none found | low |
| tabPosition (top / toolbar / side / auto) | Viewing | **click spec**: tabs.spec:45 (side); shell/tabPlace.test | toolbar and auto not clicked | low |
| pagePanel, toolsPanel shown when a file opens | Viewing | **click spec**: settings-behaviour.spec | none found | low |
| menuBar style (menus / all / custom) and menuBarItems | Appearance | **click spec**: menu-style.spec (2) | none found | low |
| readingDirection, nightReading | Viewing | **click spec**: settings-behaviour.spec | none found | low |
| greeting, userName | Home screen | **click spec**: settings-behaviour.spec | none found | low |
| homeSections order and hidden sections (drag board) | Home screen | **unit tests only**: settings/LayoutBoard.test | No click test of the drag board; owner-reported layout breakage (fixed on another branch) | high |
| recentLimit, keepRecent | Home screen, History | **click spec**: settings-behaviour.spec | none found | medium |
| sidebarTools (all / grouped) | Home screen | **unit tests only**: state/sidebarTools.test | none found | low |
| shellMenuTools (right-click menu tools) *(desktop only)* | Quick tools | **unit tests only**: shell_menu.rs 7, shell-ext/menu.rs 8, quick.rs 6 tests | Very many files at once: tried on Linux with the real app, not from Explorer | medium |
| ringTools, ringShortcut, ringSize *(desktop only)* | Quick tools | **unit tests only**: quick/plan.test, ring.rs 5 tests | none found | medium |
| Drop panel layout: dropBig, dropSmall, dropPills, dropAuto *(desktop only)* | Quick tools | **unit tests only**: state/dropRows.test | Drag board never clicked; owner-reported | high |
| output, outputFolder, outputPattern *(desktop only)* | General | **unit tests only**: quick/output.test | none found | medium |
| undoSteps | History | **click spec**: kept-settings.spec; undo.spec E5 goes back past ten steps; editStack.test (the limit) | none found | low |
| versions kept (0 / 5 / 20) | History | **click spec**: settings-behaviour.spec, versions.spec | none found | medium |
| autosave, autosaveMinutes | History | **click spec**: recovery.spec (autosave on) | Turning it off, and the 5-minute choice, untested | medium |
| Keyboard shortcuts editor | Keyboard shortcuts | **unit tests only**: shell/nativeMenu.test; view.spec uses defaults | Changing a shortcut is never clicked | medium |
| Fonts page | Fonts | **click spec**: edit-font.spec:228,303 (the question it controls) | none found | low |
| Cloud drives page | Cloud drives | **click spec**: cloud.spec | none found | low |
| Support page, About | Support, About | **click spec**: support.spec:171, native-menu.spec:80 | none found | low |
| Voices (system and natural voices download) *(desktop only)* | AI / Read aloud | **unit tests only**: speech/*.test (5) | Natural voice download and delete are desktop only; delete failure silent (NaturalVoices.tsx:56) | medium |
| Put-away rules *(desktop only)* | Quick tools | **unit tests only**: putaway.rs 4 tests | none found | medium |
| Default PDF app (open default-apps settings) *(desktop only)* | General | **unit tests only**: system.rs 2 tests | Never run on Windows | medium |
| Quit asks / keep running in the tray *(desktop only)* | General | quit-unsaved.spec for the question; the tray: **unit tests only**, quit.rs 4 tests | none found | medium |

### Help

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Help & Support (F1): ask, Show me, Do it for me | Help menu | **click spec**: support.spec:29,69 | none found | low |
| Report a problem (review, relay or e-mail) | Help menu | **click spec**: support.spec:90,125 | none found | low |
| Suggest an idea / vote | Help menu | **click spec**: support.spec:137 | none found | low |
| Welcome tour | Help menu | **click spec**: ai-general.spec:103; tour.test | Only one chapter clicked | low |
| What's new | Help menu | **click spec**: help-sheets.spec | English and Arabic | low |
| Keyboard shortcuts sheet | Help menu | **click spec**: help-sheets.spec | Found and fixed 2026-12-31: it went on teaching the old keys of a command the person gave new ones | low |
| About | app menu | **click spec**: native-menu.spec:80 | none found | low |

### Print

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Print in a browser (file framed for the PDF viewer; by pages at 300 dpi) | File > Print | **click spec**: print.spec (3) | none found | low |
| Print on the desktop (Windows: page layout + webview dialog; Mac: PDFKit) *(desktop only)* | host: print_* | **unit tests only**: print.rs 1 test; tests/print.rs 0 tests; printPages.test | The print dialog is never opened on Windows or Mac in any workflow | high |

### Cloud

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| OneDrive (browser): sign in, browse, search, open, save, conflict, sign out | Home, Folders | **click spec**: cloud.spec (13) | Microsoft is faked | medium |
| Google Drive (desktop): picker, open, save, conflict, token refresh, sign out *(desktop only)* | Home | **click spec, faked desktop host**: cloud-desktop.spec (6); cloud.rs 22 tests | Google and the host are faked; never against the real service in CI | medium |

### Updates

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Check for updates, banner, install and restart, unsaved work counted *(desktop only)* | host: update_check/install | **unit tests only**: updates.test, unsaved.test, updates.rs 1 test | Never run end to end; release workflow only checks the app stays open 45 s | high |

### Quick tools

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Right-click menu in Explorer/Finder: 20 quick tools (Word, Excel, PowerPoint, text, images, compress, OCR, combine, rotate, split, extract, resize, numbers, watermark, sign, protect, unlock, to PDF) *(desktop only)* | host: quick::*, shell_menu | **unit tests only**: quick/plan.test, quick.rs 6, shell_menu.rs 7 | desktop-windows.yml quick-check runs Word, Compress and a broken file only, on the windows-build branch only | high |
| Ring (shortcut, drop a file on a tool) *(desktop only)* | host: ring::* | **unit tests only**: ringGeometry.test, ring.rs 5 | desktop-windows.yml ring-check (3 gestures), windows-build branch only, continue-on-error | high |
| Quick window: pages chosen by pointing at them (extract, resize, watermark), cuts between them (split), password, progress, result, failed file kept on screen, open in editor *(desktop only)* | quick/QuickApp, quick/PagePicker | **click spec, faked desktop host**: scissors.spec (31: click, Shift-click, sweep, keyboard, touch, typed list, Arabic, 300 pages, a protected, a damaged and a missing file; the files that come out are read page by page); unit tests quick/picker.test, quick/pageWork.test; quick-check.ps1 (Windows CI) | Owner-reported (N4). The window's own frame and size and PDFium's drawing of the pages are not tried on a real PC; Open in editor and Stop are not clicked | medium |

### Drop panel

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Drop zone at the screen edge: tiles web, send, print *(desktop only)* | host: sort::zone_*, shelf | **unit tests only**: sort/*.test (4), sort.rs 7, shelf.rs 3 | Pointer position owner-reported twice (regressed); no test drags a real file over the real panel | high |
| Convert on drop: jpg, png, webp, pdf, docx, xlsx, pptx, txt, merge *(desktop only)* | drop zone | **unit tests only**: sort/plan.test | none found | high |
| Pills: Ask ZOOD, organize, phone, tools *(desktop only)* | drop zone | **unit tests only** | none found | medium |
| Shelf: hold, drag out, reveal, clear *(desktop only)* | host: shelf::* | **unit tests only**: sort/shelf.test, shelf.rs 3 | A shelf that fails to save says nothing (shelf.rs:82) | medium |
| Sort with ZOOD (look, plan, apply, undo, voice) *(desktop only)* | host: sort::sort_* | **unit tests only**: sort/plan.test, voice.test, sort.rs 7 | none found | medium |
| Put away (rules, now, undo, log) *(desktop only)* | host: putaway::* | **unit tests only**: sort/stow.test, putaway.rs 4 | Undo list write ignored (putaway.rs:414) | medium |
| Share by e-mail *(desktop only)* | host: share::* | **unit tests only**: share.rs 2 | none found | low |

### Ask ZOOD

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Island: open by key tap, listen, type instead, answer, stop *(desktop only)* | ask/Island | **click spec, faked desktop host**: e2e:ask scripts ask-island, ask-tap, ask-stop (Esc at every step), ask-truth (ticks, the size of a file, a chosen file nobody has read), ask-answers (the lighter model's slips), ask-words (errors) (CI step); ask/*.test (29 files) | Fake host: no real key tap, microphone or model | high |
| Command book: the app's commands, Flatten form and Save's own ending with them, in Arabic and English *(desktop only)* | ask/book.ts | **click spec, faked desktop host**: ask-list.mjs, ask-editor.spec; ask/book.test, coverage.test | none found | medium |
| Settings book: 73 settings changed by asking *(desktop only)* | ask/settingsBook.ts | **unit tests only**: ask/settingsBook.test, coverage.test | none found | medium |
| History of requests *(desktop only)* | ask | **click spec, faked desktop host**: ask-history.mjs | none found | low |
| Model choice and download *(desktop only)* | ask | **click spec, faked desktop host**: ask-model.mjs, model-download.spec; decide.rs 6 | none found | medium |
| Theme follows the app *(desktop only)* | ask | **click spec, faked desktop host**: ask-theme.mjs | none found | low |
| Look at the screen, point, guide, click for me (other apps) *(desktop only)* | host: ask::guide, eye, hands | **unit tests only**: guide.rs 3, eye.rs 5, hands.rs 3 | desktop-windows.yml ask-check, windows-build branch only | high |
| Voice in / voice out (transcribe, speak) *(desktop only)* | host: ask_transcribe, speech, neural | **unit tests only**: ear.rs 2, speech.rs 3, neural 20 | voice-lab.yml is a lab, not a gate | high |
| Web search and read *(desktop only)* | host: ask::web | **unit tests only**: web.rs 6 | none found | medium |
| Tidy files (plan, apply, undo), made files, deck *(desktop only)* | host: ask::tidy, made, deck | **unit tests only**: tidy.rs 7, made.rs 5, deck.rs 3 | none found | medium |
| Presence bubble *(desktop only)* | host: presence | **unit tests only**: presence.rs 1 | none found | low |

### Phone remote

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Pair a phone (QR), keep ready, forget *(desktop only)* | host: remote::* | remote-desk.spec.ts (the "Allow this phone?" question, also while presenting); remote/* 80 tests; remote-phone.mjs is not in CI | desktop-windows.yml runs the ignored remote tests on Windows, windows-build branch only | high |
| Present from the phone, trackpad, PC control *(desktop only)* | remote | present.spec.ts, remote-desk.spec.ts (one window answers the phone, sign, turn, laser, ink); remote/desk.rs, server.rs, input.rs, keys.rs; typing: remote-typing.mjs, 23 cases of the real page through a bad Wi-Fi to the real server (run by hand: `cargo test letters_typed_on_the_phone -- --ignored`) | typing into another program is not proven on a real Windows PC | medium |
| Send files phone to PC and back, clipboard *(desktop only)* | remote | **unit tests only**: transfer.rs 5, clip.rs 4, stream.rs 6 | none found | medium |
| Twin PC (find, pair, offer) *(desktop only)* | remote/twin | **unit tests only**: twin.test, twin.rs 5 | none found | medium |
| Arrival card when a file lands *(desktop only)* | remote/Arrival | **unit tests only**: arrival.rs 2; arrival.mjs not in CI | none found | low |

### Shell

| Feature | Where | Proven by | Gap | Risk |
|---|---|---|---|---|
| Menu bar: every item of ZOOD PDF, File, Edit, View, Tools, Help | menuModel.ts | **click spec**: menu-style.spec:12, look.spec:63, native-menu.spec | none found | low |
| Native menu bar on the desktop mirrors the model *(desktop only)* | host: menu::set_menu | **click spec, faked desktop host**: native-menu.spec (6); menu.rs 6; desktop_contract.rs 15 | none found | medium |
| Tool picker gallery, keyboard arrows, Escape | toolbar | **click spec**: keyboard.spec (3), look.spec | none found | low |
| Keyboard shortcuts (Ctrl+O/S/P/W/F/Z, F4…) | keys | **click spec**: view.spec:50,85; toolbar.spec | Ctrl+P, Ctrl+W, F4 driven by hand today | low |
| Phone and tablet layout, sheet grabber, 44-pt targets | responsive | **click spec**: phone.spec (3), pwa.spec:131 | none found | low |
| Installed web app: offline after one visit | PWA | **click spec**: pwa.spec (3) | none found | low |
| Damaged stored state, blocked storage, failed chunk load | start | **click spec**: stored-state.spec (5+) | none found | low |
| Chrome extension viewer | apps/extension | **click spec**: extension.spec | none found | low |
| Privacy: nothing leaves the device (every spec fails on an outside request) | all | **click spec**: helpers.ts stayLocal fixture; csp.test | none found | low |
| Background/tray start, start at sign-in, Windows Store package *(desktop only)* | host: packaged.rs, lib.rs | **unit tests only**: packaged.rs 1; desktop-store.yml probe | none found | medium |

## Appendix A: the desktop host's 218 commands (`generate_handler!` in apps/desktop/src-tauri/src/lib.rs)

Every one of these runs only inside the installed desktop app. "Rust tests" counts the `#[test]` functions in the module's own file. "Called from the interface" counts the commands the interface source names; "Named in a browser spec" means a spec's fake host answers that command, which proves the interface's side of the call and nothing about the Rust side.

| Module | Commands | Rust tests in the module | Called from the interface | Named in a browser spec or script |
|---|---|---|---|---|
| lib | 8: core_version, debug_selfcheck, open_url, read_file_bytes, startup_file, startup_tool, ui_log, quick_open_in_editor | 0 | 8 of 8 | 2 (cloud-desktop.spec.ts, desktop-files.spec.ts) |
| save | 1: save_file | 8 | 1 of 1 | 1 (desktop-files.spec.ts) |
| doc_window | 1: open_document_window | 1 | 1 of 1 | none |
| core_bridge | 15: core_engine, doc_open, doc_close, doc_page_count, doc_page_size, doc_render_page, doc_extract_text, doc_text_lines, doc_search, doc_metadata, doc_paragraphs, doc_replace_paragraph, doc_add_text, doc_save, core_call | 6 | 15 of 15 | 1 (scissors.spec.ts, through quickWindow.ts: 9 of them, over the real engine) |
| print | 4: print_available, print_mode, print_pdf, print_webview | 1 | 4 of 4 | none |
| signing | 3: net_exchange, pkcs11_certificates, pkcs11_sign | 9 | 3 of 3 | none |
| cloud | 7: cloud_auth_listen, cloud_auth_wait, cloud_auth_cancel, cloud_token, cloud_has_session, cloud_forget, cloud_http | 22 | 7 of 7 | 7 (cloud-desktop.spec.ts) |
| menu | 1: set_menu | 6 | 1 of 1 | 1 (native-menu.spec.ts) |
| batch | 2: batch_list_folder, batch_write | 4 | 2 of 2 | 1 (scissors.spec.ts, through quickWindow.ts: batch_write) |
| library | 11: library_scan_start, library_scan_stop, library_read_file, library_stat, library_index_path, library_index_save, library_index_load, library_index_list, library_index_delete, library_watch_start, library_watch_stop | 15 | 11 of 11 | none |
| ai | 9: ai_model_status, ai_model_download, ai_model_cancel_download, ai_model_delete, ai_runtime, ai_memory_bytes, ai_generate, ai_count_tokens, ai_cancel | 18 | 9 of 9 | 3 (askHost.mjs, ask-list.mjs) |
| decide | 2: ai_decide, ai_decide_warm | 6 | 2 of 2 | none |
| profile | 3: profile_get, profile_set, profile_delete | 6 | 3 of 3 | 1 (askHost.mjs) |
| fonts | 1: font_installed | 0 | 1 of 1 | none |
| recent | 3: recent_remember, recent_path, recent_forget | 4 | 3 of 3 | none |
| session | 2: session_save, session_load | 6 | 2 of 2 | none |
| places | 2: library_places_remember, library_places_forget | 4 | 2 of 2 | none |
| updates | 4: update_check, update_install, unsaved_report, unsaved_total | 1 | 4 of 4 | none |
| quit | 5: open_report, quit_ask_get, quit_ask_set, close_words, unsaved_answer | 4 | 5 of 5 | 1 (quit-unsaved.spec.ts) |
| quick | 5: quick_job, quick_close, quick_settled, quick_note, quick_outcome | 6 | 5 of 5 | 1 (scissors.spec.ts, through quickWindow.ts: quick_job, quick_close) |
| shell_menu | 2: shell_menu_set, shell_menu_state | 7 | 2 of 2 | none |
| ring | 6: ring_pick, ring_phone, ring_take, ring_done, ring_configure, ring_settings | 5 | 6 of 6 | none |
| sort | 16: sort_job, sort_look, sort_made, sort_apply, sort_undo, sort_close, sort_listen, sort_voice, zone_keep, zone_took, zone_act, zone_note, zone_made, zone_undo_made, zone_show_made, zone_print_made | 7 | 16 of 16 | none |
| shelf | 13: shelf_items, shelf_remove, shelf_clear, shelf_made, shelf_hold, shelf_collapse, shelf_drag, shelf_open, shelf_reveal, shelf_sort, shelf_quick, shelf_has_phone, shelf_phone | 3 | 13 of 13 | none |
| putaway | 7: putaway_get, putaway_set, putaway_places, putaway_now, putaway_undo, putaway_show, putaway_log | 4 | 7 of 7 | none |
| remote | 11: remote_start, remote_stop, remote_status, remote_pc_control, remote_forget, remote_clipboard, remote_keep_ready, remote_give, remote_send, remote_fullscreen, remote_pair_answer | 13 | 11 of 11 | none |
| ask | 26: ask_configure, ask_pause, ask_settings, ask_resize, ask_hide, ask_window_ready, ask_stop, ask_listen_again, ask_notch, ask_type_instead, ask_point, ask_point_last, ask_guide_end, ask_island_aside, ask_transcribe, ask_microphones, ask_think, ask_moment, ask_step_tool, ask_open, ask_type, ask_paste, ask_shortcut, ask_copy, ask_undo, ask_window_png | 4 | 26 of 26 | 13 (ask-model.mjs, askHost.mjs, ask-theme.mjs, ask-island.mjs) |
| ask::access | 2: ask_access, ask_allow | 0 | 2 of 2 | none |
| ask::guide | 3: ask_look_again, ask_watch_clicks, ask_click | 3 | 3 of 3 | none |
| ask::book | 5: ask_book, ask_command, ask_command_stop, ask_relay_reply, ask_open_editor | 1 | 5 of 5 | 1 (ask-history.mjs) |
| ask::controls | 1: ask_controls | 2 | 1 of 1 | none |
| presence | 3: presence_ask, presence_settings, presence_configure | 1 | 3 of 3 | none |
| ask::made | 2: ask_made_check, ask_made_open | 5 | 2 of 2 | 2 (ask-list.mjs, askHost.mjs, ask-history.mjs) |
| ai_health | 2: ai_struck, ai_forgive | 6 | 2 of 2 | 2 (ask-list.mjs, ask-model.mjs, askHost.mjs) |
| ask::tidy | 4: ask_tidy_plan, ask_tidy_apply, ask_tidy_last, ask_tidy_undo | 7 | 4 of 4 | none |
| ask::deck | 1: ask_save_deck | 3 | 1 of 1 | 1 (ask-list.mjs, ask-theme.mjs, askHost.mjs) |
| ask::web | 2: ask_web_search, ask_web_read | 6 | 2 of 2 | 2 (ask-list.mjs, askHost.mjs) |
| arrival | 1: arrival_last | 2 | 1 of 1 | 1 (arrival.mjs) |
| remote::twin | 6: twin_status, twin_find, twin_pair, twin_set, twin_forget, twin_offer | 5 | 6 of 6 | none |
| share | 2: share_prepare, share_email | 2 | 2 of 2 | none |
| speech | 7: speech_engine, speech_voices, speech_speak, speech_stop, speech_pause, speech_resume, speech_open_settings | 3 | 7 of 7 | none |
| neural | 5: speech_neural_voices, speech_neural_download, speech_neural_cancel_download, speech_neural_delete, speech_synthesize | 3 | 5 of 5 | none |
| system | 2: system_user_name, open_default_apps | 2 | 2 of 2 | none |

Commands registered but not named anywhere in the interface source (called another way, or unused; each worth a look): none.

## Appendix B: every setting in packages/ui/src/state/settings.ts (46 keys)

As it stood before `settings-behaviour.spec.ts`, which now names all 46 (`docs/testing/settings-proof.md`).

Found by searching the browser specs and the unit tests for the setting's name. A name can appear in a spec for another reason, so "named in" is the most generous reading; an empty cell is certain.

| Setting | Named in a browser spec | Named in unit tests |
|---|---|---|
| startWith |  |  |
| icons | pwa | ask/settingsBook.test.ts, settings/chosenLook.test.ts |
| iconSize |  | ask/settingsBook.test.ts |
| accent | ask-theme.mjs, view | settings/chosenLook.test.ts, styles/premiumThemes.test.ts |
| reduceTransparency |  |  |
| reduceMotion |  | ask/settingsBook.test.ts, settings/chosenLook.test.ts |
| pageLayout |  | ask/coverage.test.ts, ask/settingsBook.test.ts |
| openZoom |  |  |
| openIn |  | ask/settingsBook.test.ts |
| tabBar |  |  |
| tabPosition |  | ask/settingsBook.test.ts |
| pagePanel |  |  |
| menuBar | menu-style | ask/content.test.ts |
| menuBarItems |  |  |
| toolsPanel |  |  |
| readingDirection |  |  |
| nightReading |  |  |
| greeting | export | ai/send.test.ts |
| userName |  |  |
| homeSections |  |  |
| hiddenHomeSections | helpers.ts |  |
| recentLimit |  |  |
| sidebarTools |  | ask/settingsBook.test.ts, state/sidebarTools.test.ts |
| shellMenuTools |  |  |
| ringTools |  |  |
| dropBig |  | state/dropRows.test.ts |
| dropSmall |  | state/dropRows.test.ts |
| dropPills |  | state/dropRows.test.ts |
| dropAuto |  |  |
| ringShortcut |  | ask/settingsBook.test.ts |
| ringSize |  |  |
| output | cloud-desktop, desktop-files | ai/chat/realModel.test.ts, batch/batch.test.ts, ocr/lines.measure.test.ts (+2) |
| outputFolder |  | ask/coverage.test.ts, quick/output.test.ts |
| outputPattern |  |  |
| aiScope |  |  |
| keepChats |  |  |
| answerLanguage |  | ask/content.test.ts, ask/settingsBook.test.ts |
| aiPrompts |  |  |
| hiddenAiPrompts |  |  |
| keepRecent |  |  |
| undoSteps |  |  |
| versions | ai-general, hidden-info | ask/coverage.test.ts, ask/settingsBook.test.ts |
| autosave | recovery | ask/settingsBook.test.ts |
| autosaveMinutes |  |  |
| shortcuts | view | ask/apps.test.ts, ask/coverage.test.ts, ask/hostile.test.ts (+1) |
| checkUpdates |  | updates/updates.test.ts |

37 of 46 settings are named in no browser spec; 24 are named in no test at all.
