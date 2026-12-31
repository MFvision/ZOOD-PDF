# Settings proof: each setting does what it says, keeps its value, and never breaks the app

Written 2026-12-21. The owner changed settings and things "broke down"; the layout was fixed
the same morning (`e2e/settings-layout.spec.ts`). This is the proof of behaviour.

- **Browser proof:** `apps/web/e2e/settings-behaviour.spec.ts` (helpers in
  `e2e/settingsProof.ts`). One table, one entry per key of `state/settings.ts`; its first test
  fails when a setting is added without an entry.
- **Loader proof:** `packages/ui/src/state/settingsLoader.test.ts` (damaged, older and newer
  stored settings), with `state/dropRows.test.ts` and `settings/behaviour.test.ts`.

How to read "Effect proven":

- **app**: the real Settings window is clicked in the web build with the real engine, and the
  effect is looked for in the app itself (the page, the document view, the real ring or drop
  panel page).
- **stand-in**: a desktop-only setting. The control is clicked for real, but the desktop app
  behind it is a script. It proves the interface asks the right thing of the host, not that
  Windows or macOS does it.
- **kept only**: the control and its value are proven; what it does has unit tests only.

"Persists" is the same check for every row: the value is still there after a reload, and a
second window sharing the same storage shows it without being told.

| Setting | Values driven | Effect proven | Persists | Notes |
|---|---|---|---|---|
| startWith | home, reopen | stand-in: Home with no file read; or last run's tab back | yes | desktop only |
| icons | plain, color | app: icon tiles lose and regain their colour | yes | |
| iconSize | small, large, medium | app: sidebar icon, tool tile and its glyph each at 0.86 / 1.18 / 1 | yes | glyph was sized twice (fixed) |
| accent | 7 colours, look's own | app: `--accent` is that colour; Home's current place wears it | yes | |
| reduceTransparency | on, system | app: no blur behind the sidebar | yes | |
| reduceMotion | on, system | app: transitions take no time | yes | |
| menuBar | all, custom, menus | app: ribbon tabs / chosen buttons / drop-down menus, each opens | yes | |
| menuBarItems | none, a few, every command, default | app: each ticked command is a button, inside the window, and runs | yes | 41st would not tick; row ran off the window (fixed) |
| pageLayout | single, two, book, continuous | app: pages really stand that way in the view | yes | ignored for a file that took over a quarter of a second to load (fixed) |
| openZoom | fit-page, actual, remember, fit-width | app: next file opens at it; "remember" across a restart, another file, a tab switch and an edit | yes | "remember" forgot at every restart, and any choice was ignored for a slow file (fixed). Fit width past 150 % shows the whole page, on purpose (proven at 860 and 1500 px); see Known, not fixed |
| openIn | windows, tabs | stand-in: second file handed to a new window, or a second tab | yes | desktop only |
| tabBar | several, always | app: bar hidden with one file, shown with two / always | yes | |
| tabPosition | toolbar, side, auto, top | app: bar is above, under or beside by its place on screen; auto moves at 7 tabs | yes | |
| pagePanel | off, on | app: thumbnails absent or present at open, one press away | yes | |
| toolsPanel | off, on | app: panel closed with its button in reach, or open | yes | |
| readingDirection | rtl, ltr, document | app: in two-page view page 1 is on the right or left | yes | changed nothing before (fixed) |
| nightReading | on, dark, off | app: page pictures inverted always / only in dark / never | yes | |
| greeting | off, on | app: Home greets or shows the app's line | yes | |
| userName | a name, Arabic, 60+ letters, none | app: Home greets by that name | yes | 61st letter emptied the field (fixed) |
| homeSections | three orders | app: Home's sections in that order | yes | laid out on the picture |
| hiddenHomeSections | six sets | app: those sections gone from Home, the rest in order | yes | |
| recentLimit | 10, 50, 20 | app: list shown is that long at once, both ways; cut for good at next open | yes | showed the old list until a file was opened (fixed) |
| sidebarTools | grouped, all | app: 8 headings or 20 tools in the sidebar | yes | |
| shellMenuTools | three tools, one | stand-in: host told that list | yes | desktop only (Explorer / Finder menu) |
| ringTools | three, two, one | app: the real ring page shows them in order | yes | ring page is real; the files in hand are scripted |
| dropBig, dropSmall, dropPills | three layouts each | app: the real drop panel page shows each row as laid out | yes | To phone was moved up again at every read (fixed) |
| dropAuto | off, on | app: most-used format rises into the big row, or not | yes | |
| ringShortcut | new keys, back | stand-in: host given the keys | yes | desktop only |
| ringSize | small, large, medium | stand-in: host given 0.85 / 1.2 / 1 | yes | second window after reopening its page |
| output | folder, ask, beside | stand-in / kept only | yes | desktop only; naming has unit tests (`quick/output.test`) |
| outputFolder | two folders | stand-in: the folder picked is kept | yes | desktop only |
| outputPattern | own pattern, typed letter by letter | stand-in: kept as typed; without `{name}` it is refused, not wiped | yes | field once threw the typing away (fixed) |
| aiScope | open, library, document | app: the assistant's scope control follows | yes | |
| keepChats | on, off | app (`kept-settings.spec.ts`; the model is a scripted one) | yes | |
| answerLanguage | ar, en, question | app (`kept-settings.spec.ts`; the model is a scripted one) | yes | |
| aiPrompts | two orders | app: Home's assistant chips in that order | yes | |
| hiddenAiPrompts | three sets | app: those chips gone | yes | |
| keepRecent | off, on | app: an opened file is or is not added to Recents | yes | |
| undoSteps | 50, 200, 100 | app for 50 (`kept-settings.spec.ts`); 100 and 200 kept only | yes | |
| versions | 0, 20, 5 | app: copies really kept in the store: none / up to 20 / cut to 5 | yes | |
| autosave | off, on | app: a recovery copy is or is not written after the wait | yes | clock driven by the test |
| autosaveMinutes | 5, 1 | app: the copy is written after that long, not before | yes | |
| shortcuts | two new, all back | app: the new keys run the command, the old do not | yes | keys of another menu's command were accepted (fixed) |
| checkUpdates | off, on | stand-in: update check asked or not at start | yes | desktop only |
| language (preferences) | ar, en | app: `lang`, `dir` and the words turn; second window follows | yes | a newer version's values there were dropped at the first change (fixed) |
| appearance (preferences) | light, dark, system | app: `data-theme`, colours | yes | |
| look (preferences) | all 13 | app: each looks like no other; words readable in light and dark | yes | a frame of another look at start (fixed) |

## Changes the app makes by itself at start

Only two exist, both in `ONE_TIME_CHANGES` (`state/settings.ts`), and each now happens once
and leaves a mark so that it never repeats:

- `startWith` becomes "Last documents" once (mark `zood.settings.reopen`). Before, it
  depended on a mark that a full or blocked storage could lose, so Home could be taken away
  again at a later start.
- The "To phone" tile moves into the big row once (mark `zood.settings.phoneUp`). Before, it
  was moved up at every read, so dragging it back down never lasted.

No other code overrides a person's choice (`preferences.ts` has no migration).

## Damaged, older and newer stored settings

Unit and browser tests feed the loader: text that is not JSON, the wrong kind for every
setting, keys from a newer version, missing keys from an older one, numbers out of range,
unknown choices, a 5 MB string, rows with duplicates, unknown tiles and missing tiles, and
one set of keys given to two commands. In each case the app starts, every sound value stays,
only the broken ones go back to how they come, a newer version's keys are kept for it, and no
tile is lost from a layout (extra ones are passed to the next row).

## Layout pictures

Every arrangement in the table is laid out on its picture the way a person does it without
dragging (a click picks a tile up, a click on a row puts it there, the arrows move it along,
Delete takes it off). Picking up, changing places and sending to a row are proven on Home's
picture, and this morning's `settings-layout.spec.ts` proves dragging. A tile moved again before
its glide had ended was thrown well outside its row before coming back (measured: 155 px above
it); it now goes on from where it is drawn (fixed; proven with the glides slowed ten times, in
`settings-behaviour.spec.ts`). The same wrong measuring ran at every move of the pointer with a
tile in hand, which would make rows jump about under it: that case was read in the code, not
measured.

One run in nine of the drop panel's proof failed with Print gone from the row it had just been
put in; it did not happen again in six repeats with every press recorded. The only way the code
takes a tile off a row without a drag or Delete is a tap on it with another in hand (the two
change places), and the proof was tapping a row's free room at the row's corner, 4 px from the
first tile's place. A tile lands a few px beyond its place before it settles: measured in slow
motion on the fixed build, that corner is under the landing tile for three frames, and before
the glide fix the tile was thrown about on its way as well. So this was the proof's own tap
meeting a tile, as far as can be shown without seeing it happen again. The proof now taps the
free point farthest from every tile, waits for the glides to end, fails by name if a tap meets
a tile, and prints everything the picture heard if a row is ever not as asked.

## Combinations

Arabic with each tab place and each menu style at 720 x 520 (12 cases): nothing off-screen,
Settings and the tools panel always reachable. Large icons with side tabs in both languages
at three sizes: the document keeps its room. Dark with each of the 8 premium looks: window,
document view and Settings readable (contrast measured from the pixels) and usable.

## Reset

"Reset all settings" puts all 46 back exactly as they come, plus the look and appearance
(the language stays), asks first, reaches the second window, and leaves My details, saved
signatures, recent files, starred files, kept zooms, versions, recovery copies, chats and the
Library untouched. "Start the panel again" and "Reset all shortcuts" change their part only.

## Known, not fixed

- **Fit width shows the whole page in a middle-sized window.** With the page thumbnails
  shown, in a window about 1195 to 1440 px wide, an A4 file opens as "whole page" although
  fitting the width would be under 150 %. The desktop app's first window is 1280 px wide, so
  there "Fit width" (the choice it comes with) and "Whole page" open a file the same way. The
  150 % rule is judged 120 ms after the zoom is asked for, on the zoom worked out before the
  thumbnails took their 250 px; the viewer's own re-fit comes 30 ms too late
  (`embed/embedSettings.ts`, the timer at the end of `applyOpenSettings`). Measured at 1366 px:
  asked 1.79, room then 836 px (fit 1.37), shown whole page 0.91. The cure is one line (ask for
  fit width again inside that timer, before judging), but it changes how every file first
  appears, at the browser tests' own window too (1400 x 1000: 1.43 instead of 1.03). It is the
  owner's choice between two things: "Fit width" really fits the width there (recommended, with
  the whole suite run on it), or files go on opening as the whole page and the setting it comes
  with says so.
- **Layout pictures, keyboard only:** Delete hides a tile, but nothing shows it again without
  hiding another. Enter on a shown tile changes places with it, the arrows move only within a
  row, and a row takes no focus, so a tile cannot be added to a row that has room (tried on
  Home's picture; `settings/LayoutBoard.tsx`, `keys`). With a mouse or a finger it can, and
  the resets bring everything back.
- **The ring's size control** reads the desktop app once when its page opens, so a second
  window with that page already open shows the old size until the page is opened again
  (`settings/pages.tsx`, the ring size row).
- **The ring, quick tools and Sort windows** put the chosen look on after their first frame
  (`quick/Ring.tsx`, `quick/QuickApp.tsx`, `sort/SortApp.tsx`): read in the code, not seen.
  The main window had the same and is fixed.
- **Web only:** a second file picked within about half a second of the first takes its place
  instead of opening beside it (the file-input path in `state/AppContext.tsx`).

## Not proven here

- Anything the desktop app itself does with a setting (rows marked stand-in): needs a PC.
- Settings that live outside `zood.settings`: Quit asks first (Mac), the ring's on/off, drag
  key, background and drop-zone switches, Put away, AI provider and model, voices, Ask ZOOD's
  own settings, the My details editor, fonts, cloud drives, the phone remote.
- `undoSteps`: 50 is proven in Edit (`kept-settings.spec.ts`); 100 and 200 are the control and value only.

To check on a PC: change Start with, Open documents in, the ring's keys and size, the
Explorer menu's tools, Save results and its folder and pattern, and Check for updates; close
the app, open it again, and see each one both still chosen and really in force.
