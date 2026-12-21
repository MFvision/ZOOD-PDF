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
