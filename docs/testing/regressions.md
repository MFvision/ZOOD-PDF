# Regressions we promised never to ship again

A bug the owner reported, that was fixed, and that came back in a later update, is written
down here with the test that now stands guard. The rule for this file:

- An entry is added the day a fixed bug returns (or is found to be able to).
- Every entry names the tests that fail if it returns. Those tests are never skipped,
  loosened or deleted to make a build green; a change that needs them changed says so in
  its commit and updates the entry.
- Every entry says what a machine cannot prove (a real Windows PC, a real Mac) and gives the
  short check a person does by hand before a release.

## 1. Drop panel: the tile that lights is not the one under the pointer (2026-12-21)

**What the owner saw.** Dragging a file from Explorer to the drop panel at the top of the
screen (and before it, to the ring), the highlight was drawn away from the real pointer, and
the file could land on the wrong tile. His PC runs at 200% display scaling. He reported it,
it was fixed, and "with another update the issue returned".

**What happened in the code.** A position crosses three kinds of pixels on its way from the
system to the page: real pixels (what Windows gives), points (what macOS gives) and the
page's CSS pixels. The conversion was written separately at each place that needed it:

| When | Commit | What |
| --- | --- | --- |
| 2026-09-19 | `1e6a4336` | First fix, main window: macOS drag positions were divided by the scale and halved on Retina. `logical()` in `lib.rs`. |
| 2026-10-19 | `ff9216d4` | Second fix, the ring: the window is sized for the scale of the screen under the pointer, and the page reads the point in its own pixels (`toRing`). |
| 2026-10-24 to 26 | `65aa72f2`, `0b4ecc1e`, `9d8b794c` | The drop panel is built, with its own copy of the screen arithmetic and none of the ring's protection on the page's side: it hands the host's number straight to `elementFromPoint`. |
| 2026-10-25, 27 | `32d64974`, `5d9d1aee` | Windows: the drop windows no longer hide; they wait far off the screens and are moved onto a screen for every drag. A window waiting there belongs to the screen nearest that corner; moved onto a screen of another scale, Windows resizes it after the host has sized it, and the host and the page can disagree about the scale. |

So the bug did not come back through one bad line: the two fixes each protected one window,
the next window was written without them, and the change in how windows wait made the
unprotected path matter. No test caught it because the only tests were of each formula with
hand-picked numbers at one scale (`arrival.rs` at 200%, `sort.rs` at 100% and 150%); nothing
tested the path from "the host says the pointer is here" to "this tile lights", nothing ran
at a `devicePixelRatio` other than 1, and nothing stopped a new window from converting its
own way.

**What is proven and what is not.** The cause above comes from reading the code and its
history; the fault was not reproduced on a Windows PC, because none was at hand. On one screen
at 200% the host's arithmetic reads as right, so the scale disagreement is certain only where
a second screen of another scale is attached; on a single screen the likelier part is the
tile that lit while the panel was still growing under a pointer that then stayed still. The
page's side of the fix does not depend on which it was: it puts a position right from its own
`devicePixelRatio` whatever scale the host took, and looks again once the panel has settled.
The check by hand below is what confirms it on the owner's PC.

**The fix.** One function per side, and every caller goes through it:

- Host: `apps/desktop/src-tauri/src/geometry.rs`. Drag positions (`page_point`,
  `drag_point`), screens in the mouse watcher's units (`screen`, `screen_at`), window sizes
  for a screen (`sized`) and placing a window (`place`, which on Windows sizes the window
  again after moving it). Every position sent to a page carries the scale it was made with.
- Page: `packages/ui/src/core/hostPoint.ts` (`pagePoint`). The page holds the host's scale
  against its own `devicePixelRatio` and, when they differ, makes the position again with
  its own. The drop panel also looks again at what is under a still pointer once the panel
  has finished growing.

**The tests that guard it.**

| Test | What fails it |
| --- | --- |
| `apps/desktop/src-tauri/src/geometry.rs` (unit tests; `cargo test --lib geometry`) | A conversion wrong at 100%, 125%, 150%, 200% or 300%, with Windows real pixels or macOS points; screens left of or above the main one; screens of mixed scales; a window sized before the move only. |
| `apps/desktop/src-tauri/tests/desktop_contract.rs`, `the_drop_windows_convert_positions_in_one_place_only` | A drop window that converts, sizes or places by itself instead of calling `geometry.rs`, or a position sent without its scale. |
| `apps/desktop/src-tauri/tests/one_way.rs`, `positions_are_converted_in_geometry_only` | The same in any file of the host, also one written tomorrow (the test above names the windows of today). |
| `packages/ui/src/core/hostPoint.test.ts` | The page's conversion at ratios 1 and 2; the tile under the pointer left to right and right to left; the ring's tool; a listener of a host position that does not go through `pagePoint`. |
| `apps/web/e2e/drop-panel-pointer.spec.ts` | The real panel in a real browser at 200%, Arabic and English: the pointer over each target lights that target and no other, and files let go on a target go to it, as Windows says it, as a Mac says it, and when the host took the wrong scale. |

**What a machine cannot prove, and the two-minute check on the PC.** None of these runs the
real app on Windows at 200%: the tests stand in for the host. Before a release, on the
owner's PC (display at 200%):

1. Open File Explorer beside any window. Drag a PDF upward, slowly, to the middle of the top
   edge of the screen. The black panel drops down under the pointer, centred on the screen,
   whole and not cut off.
2. Without letting go, move the file over each big tile in turn, then each small format, then
   each pill in the bottom row. Each time, the one that lights is the one the tip of the
   arrow is on, at its edges as well as its middle.
3. Hold the file still on a tile for two seconds: the light stays on that tile.
4. Let go on **All tools**: the tools chooser opens for that file (not a conversion, not the
   shelf). Drag again and let go on the file's own picture at the top of the panel (it says it
   keeps the file): the file waits on the shelf.
5. Switch the app's language (Arabic to English or back) and repeat steps 1 and 2.
6. If a second screen is attached, set it to a different scale (Settings › Display › Scale)
   and repeat steps 1 and 2 on each screen, twice, going from one screen to the other
   between tries.
7. Hold Ctrl (the ring's key) while dragging a PDF: the ring opens under the pointer and the
   tool that lights is the one under the arrow.

## 2. A double-clicked PDF does not open (Windows) (2026-12-21)

**What the owner saw.** He double-clicked a PDF on his PC and it did not open. He pressed
"restore the previously opened files" and then had to look for his file among the tabs.

**What happened in the code.** Several faults on one path, found by reading (none was
reproduced on a PC, because none was at hand): the app kept one waiting file, so of several
only one survived; a second launch built the editor window inside the message Windows was
waiting on, which can hang when the app runs in the tray with no window; the page was told
about the file before it listened; twelve restored tabs turned the file away; a file that
could not be read said nothing. A launch with `--background` and a file dropped the file. With
"Open documents in: New windows" on, the tool a file was to open at (a quick "Sign" or
"Print") was applied to the main window's document, not to the file's own window.

It was able to reach him because nothing ever installed the app on a Windows machine and
opened a file the way Explorer does. Every check started the built program by its path.

**The fix.** `apps/desktop/src-tauri/src/open_queue.rs` (every file waits its turn; when the
editor shows), `lib.rs` (`second_launch`, `open_requests`, setup), `quick.rs` (`raise`),
`doc_window.rs` (a document window claims its file and its tool), and in the interface
`state/AppContext.tsx` (`openFromOutside`).

**The tests that guard it.**

| Test | What fails it |
| --- | --- |
| `open_queue.rs` unit tests (`cargo test --lib open_queue`) | One file kept of several; a file lost from a launch's arguments; Arabic names or long paths cut; `--background` with a file showing no editor; a second background launch raising the window. |
| `doc_window.rs` unit tests (`cargo test --lib doc_window`) | A window other than the main one taking the queue; a document window not getting its own file and tool, or getting them twice. |
| `apps/web/e2e/open-from-outside.spec.ts` | The file not in front of twelve restored tabs; a file arriving while the app runs; three together; an unreadable file saying nothing; with "New windows" on, the file or its tool staying in the main window. |
| `scripts/ci/open-check.ps1`, run by `ci.yml` on every pull request, `desktop-release.yml` and `desktop-windows.yml` (no continue-on-error) | On a real Windows machine, with the installer installed: the file class or its `"%1"` command not registered; a PDF opened through the shell not in front when the app is closed, running, in the tray, or started with `--background` and a file; three at once; an Arabic name; a long path; open, change, save, read back and open again (`WARRAQ_SELFCHECK=open-save`). |
| `tests/desktop_contract.rs`, `files_opened_from_outside_are_heard_and_checked_on_real_machines` | The check unwired from a workflow or given continue-on-error; the words the check waits for no longer said by the app (the interface's, the host's own lines, the viewer's); the program read up to the first space of a command registered without quotes. |

**What a machine cannot prove, and the check on the PC.** `open-check.ps1` ran for the first
time on a real Windows machine on 2026-12-31 (GitHub's, with the installer that pull request
149 built) and passed every step. It opened the files as "Open with > ZOOD PDF" does, because
that machine's account comes with Edge chosen for `.pdf`: so that run did not prove the
double-click itself. Step 7 was added the same day. It takes the machine's ready-made choice
back (`-TakeBackChoice`, never on a person's computer), so that Windows gives `.pdf` to ZOOD
by what the installer registered, and then double-clicks a PDF with the mouse in an Explorer
window, with the app closed and again while it runs. What the machine cannot do is reported
as "NOT PROVEN here", with the reason, on the run's page; read that line before saying that
the double-click works. Before its first real run its own logic had been tried here: on
2026-12-26 the script ran whole and unchanged under PowerShell 7.4 on Linux, with only the
Windows calls stood in for (the shell, the registry, the list of programs running) and the
app played by a script that writes the app's log lines. That run found two mistakes, each of
which would have failed a correct app on the first real run: the program's path was read up
to the first space (Tauri's installer registers it without quotes, in the folder `ZOOD PDF`),
and the last step waited for the saved file to be "opened in front", which the app says only
of a file from outside. Corrected, the script passes with a correct stand-in and fails with
one that does not bring a file to the front or cannot save. That run is kept as one command,
`scripts/ci/dry-run/open-checks.sh` (both checks, three to five stand-in apps each, about
three minutes), and GitHub runs it on Linux for every pull request: run it after any change to
a check, or to the words the app writes to its log. Before a release, on the owner's PC with
ZOOD PDF the default app for PDFs:

1. ZOOD closed: double-click a PDF with an Arabic name. It opens as the tab in front.
2. ZOOD open behind another program: double-click another PDF. The window comes to the front
   with that tab.
3. Select three PDFs and press Enter: three tabs.
4. With "Keep the quick tools ready" on, sign out and in (tray icon only), then double-click a
   PDF: the window appears with it.
5. Settings > Viewing > Open documents in: New windows. Double-click two PDFs one after the
   other: the second opens in a window of its own.

**The other window (2027-01-01, L176).** Several PDFs chosen together with ZOOD closed opened two main windows: one with
every file, the other empty. Seen in the installed app on GitHub's Windows in 16 of 16 tries, with one process always, and
in 0.4.45 too. Windows lets a message in while a window is being made, so the second start found no window yet and made
another. Step 3 of the check had opened three at once only with ZOOD running, and never counted windows; it does both now.
What comes during start waits, and the window is made by one caller at a time (`src-tauri/src/starting.rs`).

## 3. A PDF opened from Finder never reaches the app (macOS) (2026-12-21)

**What was wrong.** Not a bug that came back: one that was always there, found while fixing
entry 2. macOS does not name a double-clicked file in the program's arguments; it sends the
running app an "open these" event. Nothing listened for it, and the bundle did not say it
opens PDFs at all, so Finder never offered ZOOD PDF under "Open With". Proven by reading; not
reproduced on a Mac.

**The fix.** `tauri.macos.conf.json` declares the PDF document type (an editor, ranked
"Default" as released in 0.4.45; the app the person chose for PDFs stays their choice).
`lib.rs` handles `RunEvent::Opened` (`opened_from_finder`) and puts the files in the same open
queue. At a cold start macOS sends the event before the app has set itself up: those files
only wait in the queue, and setup lets them be read and shows the editor for them, also in a
run started in the background.

**The tests that guard it.**

| Test | What fails it |
| --- | --- |
| `open_queue.rs` unit tests | A `file:` address with Arabic letters or spaces read wrongly; a web address taken for a file; a background launch with a file showing no window. |
| `tests/desktop_contract.rs`, `the_mac_bundle_offers_itself_for_pdf_files` | The document type removed, written in a way the bundler does not read, or ranked to take PDFs from the person's own choice. |
| `tests/desktop_contract.rs`, `files_opened_from_outside_are_heard_and_checked_on_real_machines` | The `Opened` handler or the wait for setup removed. |
| `scripts/ci/open-check.sh`, run by `ci.yml` on every pull request and by `desktop-release.yml`, on the Mac (no continue-on-error) | On a real Mac, with the built app: `open -a` with a PDF not in front when the app is closed, running or in the background; three at once; an Arabic name; open, change, save, read back and open again. |

**What a machine cannot prove, and the check on the Mac.** `open-check.sh` ran for the first
time on a real Mac on 2026-12-31 (GitHub's, pull request 149). The app opened every file in
front; the check itself failed one step, the Arabic name, because macOS hands a file's name
over with its marks apart ("إ" as "ا" and a hamza of its own) and the check looked for it as
it is typed. It now composes both before comparing, and the stand-in app of the dry run
writes names the way macOS does, which failed the old script the same way. Before that, its
own logic had been tried here: on 2026-12-26 the script ran whole and unchanged on Linux,
with `open`, `plutil`, `pgrep` and Launch Services stood in for and the app played by a
script that writes the app's log lines. That run found three mistakes, each of which would
have failed a correct app: it looked for the rank "Alternate" where the released app
declares "Default", it waited for "opened by the system" where this host says "finder
opened", and its last step waited for the saved file to be "opened in front". Corrected, it
passes with a correct stand-in and fails with a faulty one (the same command as for Windows,
`scripts/ci/dry-run/open-checks.sh`).
It uses `open -a`, which is the same event Finder sends, but not Finder itself. Before a
release, on a Mac: right-click a PDF in Finder > Open With > ZOOD PDF, once with the app
closed and once with it open; then drag a PDF onto the Dock icon. Each time the file is the
tab in front.
