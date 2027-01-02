# Speed, memory and size: the baseline of 2026-12-21

What the app costs today, measured, so that a later change can be told from a guess: how long
the common steps take, how much memory an open file takes, and how heavy the download is. The
conclusions drawn from these numbers are in `docs/architecture-assessment.md`; this file is the
numbers, how they were taken, and how to take them again.

Every number here was measured on 2026-12-21 against `fbf68fd0`, in one Linux container.
**Nothing was measured on Windows, macOS, iOS or Android**, and nothing in the installed
desktop app: these are the web build in Chrome, and the engine by itself.

## Version 1.0 against 0.4.45 (2027-01-01 and 02)

The web build in Chrome in one Linux container, nothing else running; three rounds, the versions
taken in turn (`scripts/bench/versions.mjs`), the middle one of three. "0.4.45" is `30038cee`;
"1.0" is the joined tree at `022db412` with the repair of the double reading on it
(`7f59652b`). **Nothing was timed on Windows, macOS, iOS or Android.**

| What | 0.4.45 | 1.0 |
|---|---|---|
| Start, nothing kept / kept from last time | 533 / 499 ms | 521 / 396 ms |
| First page on screen: 10 / 2,000 pages / 79 MB scan | 735 / 952 / 1,621 ms | 673 / 901 / 1,338 ms |
| Search through 2,000 pages | 20.7 s | 8.3 s |
| Find a word to redact, 2,000 pages | 12.7 s | 10.7 s |
| Save: 79 MB scan / after a redaction on 2,000 pages | 1,626 / 4,475 ms | 718 / 202 ms |
| Scan: memory after closing it / five tabs closed | 1,039 / 1,497 MB | 494 / 496 MB |
| Five tabs: usual switch / slowest | 785 / 2,135 ms | 527 / 1,017 ms |
| Scrolling: pictures that came late (over 50 ms) | none | none |
| Apply redactions: 500 / 2,000 pages | 2.1 / 12.7 s | 1.5 / 4.6 s |

Clearly slower than 0.4.45, each looked into:

| What | 0.4.45 | 1.0 | Why, and what a person sees of it |
|---|---|---|---|
| Edit text opens, 10 to 500 pages | 365 to 534 ms | 469 to 641 ms | The first look at a page's texts also finds what each is set in and whether it lies in a picture. Once a page, 0.1 s: hard to notice. |
| A text's box opens, 10 to 500 pages | 61 to 86 ms | 114 to 137 ms | The first time on a page the page is drawn once, to know how far the box may grow. 0.05 s. |
| Apply redactions, 10 and 100 pages | 124, 269 ms | 494, 637 ms | The engine redacts now, and the file is opened again: that is the repair of words left behind. Part of it is the clock: in 1.0 it stops at the newly drawn page, in 0.4.45 it stopped at the old picture (read in the two traces, not measured apart). |
| Done pressed in the same instant as Delete, 100 to 2,000 pages | 320 to 365 ms | 532 to 601 ms | The page pictures are being drawn again at that moment. Pressed 0.3 s after the delete, as a hand does (two tries each): 200 and 231 ms against 271 and 275; yesterday's build 265 and 287. |

**A very full page.** Finding a page's texts, first time, in the browser's engine run in Node (one
run each): an ordinary page 4 ms in 0.4.45 and 27 ms in 1.0 (1 and 11 for the pages after it); an
A4 page with the text of sixteen pages on it 25 and 149 ms; an A4 price list of 1,320 figures 20
and 115 ms; an A3 sheet of 4,160 figures 57 and 338 ms. The first box opened on such a page adds
0.14 to 0.38 s, once. So on all but the fullest sheets nobody can notice it, and there it is a
third of a second when Edit opens and again at the first click.

**The engine alone, native on Linux** (the same two versions, middle of three rounds). With our own
drawing, as the Windows app has it, and with PDFium, as only the Mac app has it:

| What | 0.4.45, our own | 1.0, our own | 0.4.45, PDFium | 1.0, PDFium |
|---|---|---|---|---|
| 2,000 pages: open and know every page's size | 15 ms | 19 ms | 7.6 s | 20 ms |
| 2,000 pages: delete a page | 30 ms | 25 ms | 7.7 s | 25 ms |
| 2,000 pages: read all the text | 3.7 s | 3.9 s | 3.7 s | 4.0 s |
| 2,000 pages: most memory | 119 MB | 99 MB | 131 MB | 102 MB |
| First page / fifty small pictures, 100 pages | 7 / 116 ms | 7 / 118 ms | 7 / 97 ms | 7 / 97 ms |
| 79 MB scan: open / most memory | 100 ms / 340 MB | 73 ms / 340 MB | 136 ms / 583 MB | 71 ms / 346 MB |

Reading all the text takes 6 to 14% longer than in 0.4.45 (under a quarter of a millisecond a page); nothing else is slower by more than 4 ms.

Taking it again on another build takes one command: see `scripts/bench/versions.mjs`.

## After the speed and memory work (2026-12-31)

Every number below the next heading is the first baseline, of 2026-12-21. This section is the
work of 2026-12-31 (pull request 158), measured before (`3ff0143b`) and after (`405e2b9b`) in one
Linux container with little else running (load average 0.2 to 3.7), so these are not to be
compared with the busier baseline. **Nothing was measured on Windows, macOS, iOS or Android.**
Middle value of three runs, unless the row says otherwise.

| What | Before | After |
|---|---|---|
| Start, nothing kept / kept from last time | 608 / 482 ms | 544 / 473 ms (no real difference) |
| Memory with no file open | 252 MB | 251 MB |
| 79 MB scan: first picture on screen | 1,635 ms | 1,400 ms |
| 79 MB scan: memory open / after scrolling | 1,145 / 1,343 MB | 1,066 / 1,260 MB |
| 79 MB scan: memory after closing it | 1,040 MB | 480 MB |
| 79 MB scan: opened again after that | 969 ms | 1,185 ms (slower: the engine starts anew) |
| Scrolling the scan: frames over 50 ms | none | none |
| Five tabs: usual switch / slowest | 923 / 2,233 ms | 487 / 974 ms |
| Five tabs: memory open / after closing all | 2,052 / 1,506 MB | 1,633 / 460 MB |
| An unsaved scan left alone, second minute: processor time / most memory (1 run each) | 1,900 ms / 2,661 MB | under 10 ms / 1,426 MB |
| 2,000 pages, scrolled through, then searched: search over (before: 1 run) | 77.7 s | 8.1 s |
| 500 pages, the same (1 run each) | 9.4 s | 3.1 s |
| 79 MB scan: save after one page deleted (1 run each) | 1.7 s | 0.9 s |
| 100 pages: first picture on screen | 751 ms | 707 ms |
| 100 pages: export to Word (1 run each) | 9.9 s | 10.6 s (not worked on) |
| 500 pages: export to Word (3 runs each, 2027-01-01) | 82.4, 82.6, 83.0 s | 49.5, 50.5, 50.9 s |
| 2,000 pages: export to Word (1 run each, 2027-01-01) | 738 s | 188 s |

**Export to Word no longer costs more a page in a longer file** (row J28). Reading a page's web
links went through the engine's door for changes, which forgets everything prepared for the
whole file, so the copy of the file without its text was made again for every page: 11 ms of
drawing waited for 337 ms of preparing on 2,000 pages. It is made once now. Drawing a page
without its text, a page, over 40 pages (one-time preparing included): 34.6, 87.0 and 307.1 ms
on 100, 500 and 2,000 pages before; 13.5, 15.0 and 21.3 ms after. The Word file made from the
2,000 pages has the same size to the byte. The lines of the pages read are kept as well, which
costs the engine 8 MB on 500 pages (56 to 64 MB). All on the web build on Linux.

The native engine with PDFium, which only the Mac app uses (`--features pdfium`; here with
PDFium's Linux library, one run each):

| What | Before | After |
|---|---|---|
| 2,000 pages: sizes of every page / delete a page | 11.3 s / 11.4 s | nothing left to read / 0.05 s |
| 500 pages: the same | 0.96 s / 0.97 s | nothing left to read / 0.01 s |
| 79 MB scan: open / most memory | 167 ms / 583 MB | 84 ms / 344 MB |

- **Save pressed in the same instant as Done** takes about 0.1 s longer than before on a small
  file (113 to 249 ms against 82 to 112): the pages are now being drawn at that moment, where
  there used to be a pause. Pressed 1.5 s later it is no slower (37 to 51 ms against 47 to 61).
- **Export to Word was not changed.** Its slowest part looks to be writing each page picture as
  a PNG in script. Compressing one page took 179 ms (text) and 466 ms (scan) in script, against
  51 and 100 ms with the browser's own `CompressionStream` (one page each, in Node, on a busy
  machine).
- Taking them again: `scripts/bench/day.mjs` for the first ten rows, `web.mjs` for the rest, and
  for the Mac's engine the native example built with `--features pdfium` and `PDFIUM_LIB_DIR` set
  to the folder of PDFium's library. `day.mjs` reads `/proc`, so it runs on Linux only, and it has
  no limits in `thresholds.json` yet.

## In short: the baseline of 2026-12-21

- **A first page is on screen 1.4 to 2.3 seconds after a file is chosen, whatever the file:**
  10 pages or 2,000, 40 kB or 79 MB. The engine itself has the same files open in 0.4 to 164
  thousandths of a second natively, and 14 to 456 as the browser runs it. The wait is the page
  viewer starting, not the file being read.
- **A step that passes the file between the two engines costs about a second on a text file**
  (delete a page, Done, Save), though the engine's own part is a few thousandths of a second.
  On a 79 MB scan the same steps take 3 to 6 seconds each.
- **Search grows with the file:** 0.8 s on 10 pages, 4 s on 500, 23 s on 2,000. On 2,000 pages
  the first results are listed after 9 s; the search goes on for 15 s more, because the
  viewer's own engine searches every page as well.
- **Export to Word is the slowest thing measured:** 150 to 190 ms a page (87 s for 500 pages),
  and 2,000 pages did not finish in 10 minutes. (Since row J28: 50 s and 188 s, above.)
- **Memory:** the page takes about 280 MB with no file open and 390 to 450 MB with a text file
  open. A 79 MB scan takes it to 1.2 GB when opened and **2.4 GB after one page is deleted and
  the file saved**. The interface's own script memory is small throughout (9 to 29 MB).
- **The download** is 104 MB, of which 38 MB is Help's pictures and guides. The engine is 13.3 MB
  (4.9 MB as sent), the viewer's engine 4.4 MB, the app's own script 4.2 MB (1.1 MB as sent).

## How it was measured

| | |
|---|---|
| Machine | A Linux container: 4 cores (Xeon, 2.1 GHz), 16 GB. **Shared with several other jobs the whole time**: load average 6 to 12 during the browser runs, 8 to 10 during the engine runs. An office PC with nothing else running is faster than these numbers; compare the proportions, and compare a later run on the same machine. |
| Browser | Google Chrome for Testing 158.0.8127.88, headless, a new browser for every run (nothing warm). |
| Web build | `apps/web/dist` built from the tree. The engine's WebAssembly was built **without its last optimisation step** (`--no-opt`: the optimiser cannot be downloaded in this container, as `CLAUDE.md` says). The released web build has that step; how much faster it is was not measured. |
| Native engine | `packages/core/warraq-core/examples/bench.rs`, release profile, Rust 1.100.1: the engine as the desktop app links it. |
| Runs | Three of everything; each number is the median. Where a step did not finish, the table says so. |
| MB | 1,048,576 bytes, everywhere in this file. |

The files are made up by `scripts/bench/make-files.mjs`, the same every time:

| File | Pages | MB | What it is |
|---|---|---|---|
| `text-10.pdf`, `text-100.pdf`, `text-500.pdf`, `text-2000.pdf` | 10, 100, 500, 2,000 | 0.04, 0.22, 1.04, 4.1 | An Arabic report: a heading and seven short paragraphs on each A4 page (an English sentence among them here and there), with one word (`الميزانية`) on every tenth page for the search to find. |
| `scan-100.pdf` | 100 | 79.43 | A scanned file with no text: the corpus's two-page 300 dpi scan (`tests/corpus/arabic/generated/scan-notonaskh-300dpi-skewed-jpeg.pdf`), fifty times. |

What each column means:

- **Engine alone.** The same six calls on the native engine and on the WebAssembly one (in
  Node, one process per file): open; draw page 1 at 1.5 times; read the text of every page;
  search the word; delete page 2; save (which appends the change to the opened bytes).
  "Search" comes after the text was read, so it is the matching alone: a first search in the
  app pays the "text of every page" column first.
- **The web app.** The real build in Chrome, driven through its own buttons
  (`scripts/bench/web.mjs`): choose the file; wait for the first page picture and for the
  toolbar to say "Page 1 of N"; scroll through the file; Find the word; Organize, delete page
  2, Done; Save; Export to Word with the settings as they come.
- **Memory of the web app**, three numbers at each moment, after asking Chrome to collect
  garbage: the page's JS heap (Chrome's own `JSHeapUsedSize`); the heap plus the buffers the
  page itself holds (`performance.memory`; checked here: holding a 200 MB buffer on the page
  raises it by 200 MB, holding one in a worker does not); and the whole renderer process as
  Linux counts it (`VmRSS` in `/proc/<pid>/status`), which holds the page, both engines' workers
  and every picture drawn (Chrome's other processes, 550 to 640 MB more at every point, are
  not counted). Chrome's remote protocol has no per-process memory call here
  (`Memory.getProcessInfo` is not found), so the process ids come from
  `SystemInfo.getProcessInfo` and the sizes from Linux; on another system that last number
  reads 0 and the first two still work.

## The numbers

### Engine alone, native (as the desktop app links it)

| File | Pages | MB | Open ms | First page drawn ms | Text of every page ms | Search ms | Delete a page ms | Save ms | Process memory once open MB | Process memory at its peak MB |
|---|---|---|---|---|---|---|---|---|---|---|
| text-10.pdf | 10 | 0.04 | 0.4 | 12.2 | 24.4 | 0.5 | 0.2 | 0 | 5.8 | 17.8 |
| text-100.pdf | 100 | 0.22 | 1.7 | 12.2 | 264.1 | 4.6 | 1.2 | 0.2 | 6.9 | 18.7 |
| text-500.pdf | 500 | 1.04 | 5.9 | 11.9 | 1279.1 | 25.8 | 8.2 | 0.7 | 11.2 | 37.7 |
| text-2000.pdf | 2000 | 4.1 | 26.3 | 12.2 | 6281.8 | 96.9 | 37.6 | 3.8 | 27.7 | 110.4 |
| scan-100.pdf | 100 | 79.43 | 163.7 | 44.6 | 2.3 | 0.1 | 64.8 | 50.4 | 245 | 336.1 |

### Engine alone, WebAssembly (as the web app and Android run it), in Node

| File | Pages | MB | Open ms | First page drawn ms | Text of every page ms | Search ms | Delete a page ms | Save ms | Engine memory once open MB | Engine memory at its peak MB | Whole process at its peak MB |
|---|---|---|---|---|---|---|---|---|---|---|---|
| text-10.pdf | 10 | 0.04 | 13.8 | 131.3 | 232.7 | 6.2 | 4.6 | 3.1 | 3.5 | 13.3 | 116.9 |
| text-100.pdf | 100 | 0.22 | 23.2 | 109.2 | 788.8 | 19.8 | 7.6 | 1.6 | 4.5 | 14.1 | 121.9 |
| text-500.pdf | 500 | 1.04 | 54.6 | 169.4 | 2754.5 | 59.6 | 24 | 2.7 | 9.1 | 28.1 | 128.5 |
| text-2000.pdf | 2000 | 4.1 | 188.5 | 127.5 | 9314.4 | 147.7 | 61.4 | 13.2 | 26 | 101.5 | 208.5 |
| scan-100.pdf | 100 | 79.43 | 455.8 | 185.1 | 16.8 | 1.3 | 83.1 | 143.4 | 322.1 | 560.4 | 727.1 |

Both engine tables were taken back to back, load average 8 to 10. "Engine memory" is the
engine's own WebAssembly memory, which can grow and never shrinks, so each reading is the most
it had needed until then.

Reading the two together: on work that runs for a while (reading text, searching, deleting,
saving) the browser's engine is **1.5 to 3 times slower** than the native one. On the first
calls (open, the first page drawn) it is **7 to 14 times slower** on the text files, because
the browser is still compiling the engine's code as it first runs.

### The web app in Chrome, driven as a person drives it

| File | Pages | MB | First page visible ms | Engine has it open ms | Search ms | Organize grid ms | Delete a page ms | Done (view has the new file) ms | Save ms | Export to Word ms | Load average at each run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| text-10.pdf | 10 | 0.04 | 1364 | 364 | 800 | 587 | 350 | 966 | 272 | 1898 | 9.31, 9.6, 10.47 |
| text-100.pdf | 100 | 0.22 | 1688 | 537 | 1601 | 606 | 1021 | 766 | 355 | 15162 | 11.02, 11.38, 9.97 |
| text-500.pdf | 500 | 1.04 | 2137 | 757 | 4171 | 755 | 1006 | 1947 | 1120 | 87090 | 10.65, 12.01, 7.42 |
| text-2000.pdf | 2000 | 4.1 | 1773 | 634 | 22574 | 1196 | 335 | 791 | 730 | did not finish (1 try) | 8.2, 10.68, 7.49 |
| scan-100.pdf | 100 | 79.43 | 2343 | 1166 | 732 | 3231 | 2734 | 6367 | 3202 | 34931 | 6.46, 6.11, 6.41 |

- "Search ms" counts from the last key to the search being over, and includes the 300 ms the
  panel waits after a key before it searches.
- Export to Word on 2,000 pages was tried once and **had not finished after 600 seconds**; the
  other two runs of that file left the export out. At the 150 to 190 ms a page of the shorter
  files it would have taken 5 to 6 minutes, so it also grew faster than the page count. Why,
  and the fix (188 s now), is under "After the speed and memory work" above.
- The Word file made from the 79 MB scan is 111.6 MB: larger than the PDF it came from.
- The times move with the load, the proportions less. A first try of the 100-page file while
  the machine was far busier (load average 24 to 28) showed its first page after 4.5 s,
  against 1.7 s here. One run of the 10-page file when it was quieter (load average 3) showed
  the first page after 0.9 s, saved in 0.1 s and exported in 1.3 s, against 1.4, 0.3 and 1.9.

### Search in the web app, closer

Taken separately (`web.mjs --stop-after-search`), because the first table only says when the
search is over:

| File | Pages | Results found | First results listed ms | Search over ms | Load average at each run |
|---|---|---|---|---|---|
| text-500.pdf | 500 | 50 | 2743 | 3004 | 4.31, 6.52, 7.75 |
| text-2000.pdf | 2000 | 200 | 9335 | 24154 | 6.56, 5.96, 6.27 |

Both engines search (`packages/ui/src/embed/embedText.ts:221-264`). Ours answers first, after
reading the text of every page: the 9.3 s here is about what "Text of every page" takes the
WebAssembly engine alone. The viewer's own engine reads every page as well, so that a word
only it can find is not missed (a running head, a watermark), and the panel shows the search
as still going until that ends.

### Memory of the web app

MB: the page's JS heap / the heap plus the buffers the page itself holds / the whole renderer
process.

| File | MB | No file open | After open | After scrolling the whole file | After organize and save | After export to Word |
|---|---|---|---|---|---|---|
| text-10.pdf | 0.04 | 9 / 14 / 292 | 15 / 28 / 392 | 17 / 38 / 467 | 17 / 27 / 494 | 17 / 31 / 527 |
| text-100.pdf | 0.22 | 9 / 14 / 273 | 15 / 29 / 405 | 17 / 37 / 513 | 18 / 29 / 539 | 18 / 33 / 482 |
| text-500.pdf | 1.04 | 9 / 14 / 267 | 15 / 30 / 431 | 20 / 57 / 784 | 19 / 38 / 806 | 19 / 36 / 736 |
| text-2000.pdf | 4.1 | 9 / 13 / 295 | 16 / 33 / 446 | 29 / 48 / 504 | 21 / 56 / 681 | not measured |
| scan-100.pdf | 79.43 | 9 / 14 / 280 | 14 / 107 / 1156 | 16 / 108 / 1354 | 17 / 428 / 2355 | 17 / 269 / 1778 |

- The scroll goes through the file in at most 250 stops, 80 ms apart. On 500 pages nearly
  every page is drawn on the way (and the process grows by 353 MB); on 2,000 pages most are
  passed too fast to be drawn, so that row says less than it seems to. Whether the viewer's
  store of drawn pages has a ceiling on a long file was not measured.
- The middle number tells how many whole copies of the file the page itself holds, which shows
  on the scan: one after opening (107 MB, against 28 for a tiny file), **five after one page
  was deleted and the file saved** (428 MB; four in one of the three runs), three after the
  export that followed. The copies the two engines hold in their workers are not in that
  number; they are in the last one.

### What the web build weighs (`apps/web/dist`)

| Part | Files | MB | MB gzipped |
|---|---|---|---|
| WebAssembly | 4 | 39.38 | 12.65 |
| Scripts | 17 | 13.29 | 4.32 |
| Styles | 1 | 0.39 | 0.07 |
| Fonts | 5 | 2.36 | 2.36 |
| Reading models (OCR) | 5 | 10.33 | 10.33 |
| Pictures and PDFs (Help's guides and the rest) | 222 | 38.03 | 38.03 |
| Everything | 277 | 104.05 | |

| The largest WebAssembly files and scripts | MB | MB gzipped | What it is |
|---|---|---|---|
| `ort-wasm-simd-threaded-*.wasm` | 13.58 | 3.52 | onnxruntime-web: finds the lines of text for OCR (`ocr/detect.worker.ts`) |
| `warraq_core_bg-*.wasm` | 13.3 | 4.9 | Our engine (here without its last optimisation step) |
| `wllama-*.wasm` | 8.07 | 2.19 | The on-device model's runtime |
| `pdfium-*.wasm` | 4.43 | 2.05 | The viewer's engine (EmbedPDF) |
| `main-*.js` | 4.18 | 1.11 | The app's own script, the viewer's included |
| `tesseract-core-simd-lstm.wasm-*.js`, `tesseract-core-lstm.wasm-*.js` | 3.77 each | 1.4 each | OCR, in two builds |
| `worker-engine-*.js` | 0.66 | 0.11 | The viewer's worker |

Which of these a first visit actually downloads before the first page shows was not measured.

### What Export to Word asks of the engine

`scripts/bench/export-calls.mjs` times, on the engine alone (WebAssembly, in Node), the calls
the export makes for each page (`packages/ui/src/export/runExport.ts:265-279`), at the same
two pixels a point. Three runs each, load average 3 to 6:

| File | The page's lines | Paragraphs | Tables | Page picture without its text | Second picture, with the text | All, ms a page | The web app, ms a page |
|---|---|---|---|---|---|---|---|
| text-100.pdf (20 pages) | 5.6 | 4.7 | 1.4 | 28.6 | 25.7 | 65.8 | 152 |
| scan-100.pdf (10 pages) | 1.4 | 0.1 | 0.4 | 152.7 | not drawn for a page with no text | 154.6 | 349 |

So the engine is under half of the export's time. The rest is the page's script: comparing the
two pictures to find each paragraph's colour, writing every page picture as a PNG in script
(`export/png.ts`), building the file, and carrying each picture (2 million pixels, 8 MB, twice
a page) from the engine's worker to the page. That share was not profiled further.

## How many copies of a file one open tab holds

Read from the code (the measured totals are above). For the web build; on the desktop the
engine's copies (rows 3 to 5) are in the host program instead of a worker, which was not
measured.

| # | Copy | Where | When |
|---|---|---|---|
| 1 | The file as read | `packages/ui/src/state/AppContext.tsx:773` | On open; handed over to the engine's worker, so the page does not keep it |
| 2 | The interface's own copy | `AppContext.tsx:776` (`bytes.slice(0)`); one buffer under three names: `documentBytes` (`:495`), `savedBytesRef` (`:821`), `embedBytesRef` (`:1488-1491`) | Always |
| 3 | The engine's working copy: copied into the engine's memory on open, then held by its page drawer | `packages/ui/src/core/handlers.ts:56`; `packages/core/warraq-core/src/lib.rs:184`. A protected file is opened twice and written out unprotected first (`lib.rs:178-180`) | Always |
| 4 | The engine's original, kept so that a save appends to it | `packages/core/warraq-pdf/src/document.rs:8`, made by `bytes.clone()` at `lib.rs:177` | Always |
| 5 | The engine's parsed objects, which hold every picture's bytes again | `document.rs:7` | Always |
| 6 | The copy handed to the viewer | `packages/ui/src/embed/EmbedViewer.tsx:240` (`current.slice(0)`) | While the page view shows |
| 7 | The viewer's engine's own copy, and its parsed document | inside EmbedPDF's worker | While the page view shows |
| 8 | Organize's undo: the whole file before each of the last ten page changes | `AppContext.tsx:1896` (`before = await doc.save()`), `:1909`; the limit of ten at `:1875` | While Organize is open; emptied when the page view takes the file back (`:1646`) |
| 9 | At a save made from the page view: the viewer writes the whole file again, both whole files are copied and sent to the engine, and the engine opens both to keep only what changed | `AppContext.tsx:1543-1545` (`own.slice(0)`, `rewritten.slice(0)`); up to 150 MB (`:483`) | At every Save, and **at every autosave while there is unsaved work**: each minute as the app comes (`packages/ui/src/history/HistoryEffects.tsx:76`, `packages/ui/src/state/settings.ts:181`) |
| 10 | The file as last saved, kept to become an earlier version at the next save | `AppContext.tsx:2586` (`bytes.slice()`); written to the browser's storage at `packages/ui/src/history/versions.ts:50` | After each save |
| 11 | The recovery copy | `HistoryEffects.tsx:79`, `versions.ts:82` | In the browser's storage, each autosave while unsaved |
| 12 | Each background tab's whole file | `AppContext.tsx:766`, `packages/ui/src/state/tabs.ts:18`; up to 12 tabs (`tabs.ts:37`) | For each tab that is not the one showing |

What was measured agrees with it:

- **The engine alone** holds the 79 MB scan in 245 MB once open natively, about three times the
  file (rows 3, 4 and 5), and its memory has grown to 322 MB in the browser's build, four
  times. After one page change and a save its peak is 336 MB natively and 560 MB in the
  browser's build, seven times the file.
- **The page itself** holds one copy once the file is open (row 2), and three to five after a
  page change and a save. Which rows those are was not traced.
- **The whole renderer process** grows by 876 MB when the scan is opened (eleven times the
  file) and stands 2,075 MB above its resting size after one page was deleted and the file
  saved (twenty-six times). That is more than the copies alone: it also holds the pages the
  viewer has drawn (one page of this scan is 2,479 by 3,508 pixels, about 35 MB once decoded),
  and what part is which was not separated.
- WebAssembly memory cannot be given back while its worker lives, and one worker serves every
  tab for as long as the app is open (`packages/ui/src/core/client.ts:26`, `:274`), so the
  engine's share stays at its highest point until the app is closed.

## Taking the numbers again

From the root of the tree, after `pnpm install --frozen-lockfile`. Build what is measured
first: the engine for the browser and the web app (`CLAUDE.md`, "Commands"), then:

```bash
OUT=/tmp/zood-bench && mkdir -p $OUT/files $OUT/out

# 1. The files (a quarter of a minute; 85 MB on disk; byte for byte the same every time)
node scripts/bench/make-files.mjs $OUT/files

# 2. The engine alone, natively (builds the example first: minutes; give it its own target folder)
CARGO_TARGET_DIR=$PWD/.tools/bench-target cargo build --release \
  --manifest-path packages/core/Cargo.toml -p warraq-core --example bench
for run in 1 2 3; do for f in text-10 text-100 text-500 text-2000 scan-100; do
  .tools/bench-target/release/examples/bench $OUT/files/$f.pdf >> $OUT/out/native.jsonl
done; done

# 3. The engine alone, as WebAssembly (the build in packages/ui/src/core-wasm)
for run in 1 2 3; do for f in text-10 text-100 text-500 text-2000 scan-100; do
  node scripts/bench/engine-wasm.mjs $OUT/files/$f.pdf >> $OUT/out/wasm.jsonl
done; done

# 4. The web app in Chrome (about forty minutes; it serves apps/web/dist itself, on port 4417)
LANG=C.UTF-8 node scripts/bench/web.mjs $OUT/files --runs 3 \
  --only text-10.pdf,text-100.pdf,text-500.pdf,text-2000.pdf,scan-100.pdf --out $OUT/out/web.jsonl
LANG=C.UTF-8 node scripts/bench/web.mjs $OUT/files --runs 3 \
  --only text-500.pdf,text-2000.pdf --stop-after-search --out $OUT/out/web-search.jsonl

# 5. The download's weight, and what the export asks of the engine
node scripts/bench/sizes.mjs > $OUT/out/sizes.json
node scripts/bench/export-calls.mjs $OUT/files/text-100.pdf 20

# 6. The tables of this file, and the verdict against the limits
node scripts/bench/summarize.mjs $OUT/out --check
```

`LANG=C.UTF-8` matters: without a UTF-8 locale Chrome drops files with Arabic names. Every
run is one line of JSON appended to its file, so a run that is stopped loses nothing; delete
the files in `$OUT/out` before a fresh set. The native example reads memory from Linux; on
Windows or macOS it prints 0 for memory and the times are right.

## Limits a build can enforce

`scripts/bench/thresholds.json` holds a limit for each of the numbers above, and
`summarize.mjs --check` ends with an error when a median is over its limit, when a step that
has a limit did not finish, or when there was nothing to compare. It was checked today both
ways: today's results pass (153 values), and a slowed open, an unfinished save, an empty
folder and a doubled engine each fail it.

- **Times and memory: twice today's median.** Generous on purpose: this machine was busy, and a
  limit that trips on noise gets switched off. A time is never limited below 50 ms for the
  engine alone or 1 second in the browser, where it is mostly noise.
- **Sizes: a quarter more than today.** A download weighs the same on every run, so twice
  would let it double unnoticed.
- **Export to Word on 500 and 2,000 pages** had their limits set by hand on 2027-01-01, after
  row J28: twice the median of three runs (500) and twice the one run (2,000).
- **Refreshing the limits** is `node scripts/bench/summarize.mjs $OUT/out --write-limits`, only
  for a change that was meant, committed with that change and saying so: the same rule as the
  other baselines in `CLAUDE.md`.

For a job on GitHub: the steps above on a Linux runner, on request or nightly rather than on
every pull request (half an hour, and build minutes cost money). The limits for time were
taken on this container; a runner is a different machine, so its first run should write its
own (`--write-limits`) and later runs be held to those. The limits for memory and size carry
over as they are.

## What was not measured

- Anything on Windows, macOS, iOS or Android, and anything in the installed desktop app. There
  the engine is the native one (the faster table) and the page runs in the system's web view,
  not Chrome; the proportions should be similar, and that is an inference.
- The released web build's engine, which has one more optimisation step than the one here.
- Which buffers the page's three to five copies are, and how the renderer's memory divides
  between copies of the file and drawn pages.
- Whether the viewer's memory keeps growing while a very long file is read from end to end.
- A quiet machine. Every time here was taken under load, and says so beside it.
