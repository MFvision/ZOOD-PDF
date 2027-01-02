# The owner's notes from using the app (2026-12-31)

Four problems he met while filling in and signing a scanned form on Windows (0.4.45). This is
the list as it was written that morning, before any of them was worked on. What was built since
is at the end of each, under **Built the same day**.

Each was checked on 2026-12-31 against 0.4.45 and against the second reliability wave (pull
request 149). **None of the four is fixed by either.**

Where it says "tried", that was the web build of branch `claude/project-thread-cjhshp`, driven
in headless Chromium on Linux with made-up files. Nothing here was tried on Windows, on a Mac or
on a phone, and his PC runs at 200% scaling, which a cloud session cannot reproduce. The probe
scripts were scratch and are not in the repository; what they did is written under each item so
it can be done again.

## N1. On a scanned form, nothing finds the places to fill

**Built on 2026-12-31**, waiting for its check: see `docs/HANDOVER.md`, "A scanned form is filled in
from My details". What follows is the problem as it was found.

**What he said.** The form was all pictures, so autofill could not understand it. The iPhone
does: it takes the blank spaces and turns them into things to fill in.

**Tried.** A made-up form drawn as one picture and wrapped in a PDF (five "label: ____" rows,
two tick boxes, a notes box, a signature line; the page has no text and no drawn lines of its
own, which is what a scanner or a phone camera hands over).

- Fill & sign says "This file has no fields to fill in. Press “Type on the page”…" and offers
  nothing else.
- Prepare form › Detect fields says "No places to write were found. Add fields by hand below."
- After Scan & OCR ("Text layer added: 1 pages, 20 words"), Detect fields still finds nothing
  and Fill & sign says the same.

**Why.** Detection (`forms.detect`, `packages/core/warraq-pdf/src/forms/detect.rs`) reads what a
page *draws*: letters (underscores, dots) and vector lines and boxes. A scanned page draws one
picture, so there is nothing to read. OCR adds the words but not the lines. Detection is also
offered only inside Prepare form: Fill & sign and "Fill from my details" never run it, so even
on a flat form that *can* be detected, a person filling it in is not offered the blanks.

ZOOD's own iPhone app asks the same engine for the same detection (`Forms/FormModel.swift`), so
it has the same gap. What he saw on the iPhone is therefore very likely Apple's own form
filling. That is a guess: he did not say which app.

**What a fix needs.**

1. Find the lines, boxes and tick boxes in the page's *picture*, in the engine (pure Rust, every
   size and loop bounded, cases in the hostile suite). Scan & OCR already straightens the page
   and turns it black and white, which is the first half of the job.
2. Name each place after the words beside it, from OCR's text (Arabic labels sit on the other
   side of the blank).
3. Fill & sign offers this by itself when a file has no fields: the places appear on the page,
   the person accepts or removes them, and can then type in them or press "Fill from my
   details".
4. The same on the iPhone and Android apps.
5. Tests: made-up scanned forms in Arabic and English (straight, tilted, faint), and a browser
   test that opens one, accepts the places, fills, saves, reopens and reads the values back.

## N2. Text added to the page cannot be moved or deleted afterwards

**What he said.** He added his name above the signature. After writing it he saw a few font
choices, and then could not move the text, delete it, or change anything about it. Acrobat shows
a move handle beside added text.

Two different buttons add text, and both fall short. The font choices he describes match the
first one, so that is the more likely one (a reading of his words, not something he confirmed).

**(a) Edit › Add text.** Tried: add one line, Apply, then try to handle it.

- A click on the line opens it again and its words can be changed (3 of 3 tries).
- **It cannot be moved.** There is no handle, and a drag leaves the line exactly where it was.
- **There is no way to delete it that a person would find.** No bin, and the Delete and
  Backspace keys do nothing. With the line open the only buttons are Apply and Cancel. Emptying
  the words and applying does remove it, and so does Undo, but nothing says so.
- The panel says "Added text cannot be undone yet. Close without saving to discard it." That is
  no longer true: Undo takes the line back (the shared undo list has covered new text since the
  2026-12-21 sweep). The words are in `edit.addNoUndo`.
- Changing the name to a longer one **made the text smaller** (on screen the line went from
  111×24 to 106×19 px, with the notice "The new text was made smaller to fit the paragraph's
  box"). An added line's box is exactly as wide as its first words, so any longer correction
  shrinks the letters.

**(b) Fill & sign › Type on the page** (Comment › Text box is the same command). Tried: type a
name, click elsewhere, then try to handle it.

- One click selects it and shows a frame with handles; dragging moves it; the bin in its small
  menu removes it; a double click edits the words. So this one can be moved and deleted.
- **The Delete and Backspace keys do nothing** on a selected box.
- **Nothing tells the person to click the text first**, and after typing ends the frame is gone,
  so it looks as if nothing can be done with it.
- When the test typed at machine speed the instant after the click, the first letters were lost
  (the name arrived without its first one to three letters). Whether a person's typing is
  affected is not known.

**What a fix needs.**

- In both places: after the text is written it stays selected, with a frame and a visible move
  handle; drag to move, arrow keys to nudge; the Delete key and a bin remove it; font, size and
  colour can be changed on the selected text.
- Edit › Add text: an added line's box grows with its words; the false "cannot be undone" note
  goes; the engine gets a way to move and to remove a block of text (today `API.md` has only
  `paragraphs` and `replace_paragraph`).
- Tests that add, move, change, delete, undo, save and reopen, in Arabic and English. Today's
  tests only prove that each button exists and that a line can be added
  (`editor.spec.ts`, `tools.spec.ts`).
- A try on his own PC at 200% scaling: pointer positions have been wrong there before (the drop
  panel), and if that is part of this, no Linux run will show it.

**Built the same day**, both (a) and (b), with N3 (branch `fix/text-screen`; `docs/HANDOVER.md`,
"Text on a page is moved, changed and deleted"). *Measured:* the first seven checks of
`apps/web/e2e/added-text.spec.ts` all fail on the app as it was and pass on this. *Proven in a
browser on Linux only*, at 100% and 200%: his PC is still to be tried.

## N3. Edit text does not feel like Acrobat

**What he said.** "Even edit wasn't really similar to Acrobat. It's not perfect." No details
yet.

**What Edit does today.** It replaces the words of one paragraph, in a box with Apply and Cancel
(the panel's own words: "Replace a paragraph in place"). Pictures and links can be moved and
deleted. A block of text cannot be moved, resized or deleted, and typing happens in the box, not
on the page with the lines re-flowing as they do in Acrobat.

**What a fix needs.** His details first. The likely scope is the same engine work as N2 (move,
resize and remove a block of text) plus typing straight on the page. This is a design job, not
a repair: plan it with him before building.

**Built the same day** with N2, to that likely scope: any text of a page is moved, made larger or
smaller and deleted, and is typed in where it stands. *A guess, not something he said:* that this
is what "like Acrobat" meant. What he misses after trying it comes next.

## N4. The ring's scissors opens choices, not the pages to pick from

**What he said.** On the circle, the scissors does not open the document to cut from. It opens
a pop-up, and choosing there is not as simple as selecting.

**Read in the code** (the ring exists only in the desktop app, so this was not run). The
scissors is "Extract pages" (`packages/ui/src/quick/plan.ts`). Its window asks "Every page / Odd
pages / Even pages / These pages…" with a box for typed page numbers
(`batch/StepOptions.tsx`), beside small pictures of the first 12 pages only
(`quick/QuickPreview.tsx`, `SHOWN = 12`). The pictures show which pages will be kept; they
cannot be clicked, and pages after the twelfth are only "+N more pages".

His own rule for the ring (2026-10-19) allows a window here as long as he can "pick pages to cut
and see them". Today he can see them and cannot pick them.

**What a fix needs.** Picking by clicking the pages: every page shown, click, Shift-click and
drag to choose, the typed list kept as a second way, one button to make the new file. Or the
scissors opens the document in Organize pages with Extract ready. A test that picks pages by
clicking and counts the pages of the file that is made. Split, beside it on the ring, has the
same kind of window and should be looked at in the same job.

One reading to confirm with him: if "cut things out" meant cutting out *part of a page* rather
than whole pages, that is a different tool (crop), and the ring has none.

**Built the same day** (branch `fix/scissors`; `docs/HANDOVER.md`, "The scissors open the
document"). The window shows every page and they are chosen by pointing at them; Split cuts
between them. *Measured:* on the old window a click on a page picture did nothing and 25 of 25
checks failed; on the new one 31 of 31 pass (`apps/web/e2e/scissors.spec.ts`). *Proven in a
browser on Linux only*, with a stand-in for the desktop: the ring in front of the window, and
the window on his PC at 200%, are still to be tried.

## The method he asked for the fix work (same day)

After the four problems he sent the way he wants the fixes done: **pstack**, a set of working
rules for coding agents by Lauren Tan (`github.com/cursor/plugins`, folder `pstack`, MIT
licence), and five large prompts that each end in a plain check.

None of the plugin's text is copied here. By default it hands work to several agents and models
at once, where this project runs one agent at a time (`CLAUDE.md`, the cost rules). *Changed later
the same day:* he had the plugin installed on his Mac, and asked for many agents on this fix work,
some building and others checking them, with a judge who runs every check again. What is taken is the method, read on 2026-12-31 from the
plugin's README and its `poteto-mode` and `interrogate` skills (through a page reader that
summarises, so not word for word).

**What it adds to the rules in `CLAUDE.md`:**

1. **The steps are written first.** Each job gets the steps of its kind on the checklist before
   any work. A bug is reproduced, traced to where it first goes wrong, fixed there, and the same
   reproduction is run again. A speed job has a baseline, a change and a second measurement. A
   step that is skipped stays on the list with its reason.
2. **Every claim says how it is known:** measured, inferred or guessed. A check that could not
   decide is not a pass. A report shows the failing output, then the passing output.
3. **Proof on the real thing, where the problem showed.** The four problems above showed in the
   installed Windows app, N2 perhaps only at 200% scaling. Until a fix has run there, its report
   says "proven in the web build on Linux only".
4. **A break-it review before a fix is called done** (the plugin calls it "interrogate"). A
   fresh reviewer that did not write the change is told to break it. A finding counts only with
   the command that shows the failure, and the session runs that command again itself before
   believing it. Style and naming are not findings. One reviewer at a time.
5. **The owner is never handed a check the session could run.**

**His five prompts, and what each means here.** The check is always run by the session.

| His prompt | Where it applies | The check |
|---|---|---|
| 1. Make the slow thing far faster. Commit a benchmark and a baseline first; report the best number actually measured | Office conversion (87 s for 500 pages), search (4 s on 500 pages), the second each hand-over between the two engines costs, memory on large scans. The benchmark and the baseline of 2026-12-21 exist: `scripts/bench/`, `docs/testing/benchmarks.md` | The same benchmark run again, cold, on a production build, before and after. The installed desktop app has never been measured: until it is, a number is labelled "web build, Linux" |
| 2. Delete half the code without changing behaviour | The audit of 2026-12-01 found little dead code. The real doubles are features written more than once: Office conversion in TypeScript and again in Swift, the cloud drives three times | Before anything is deleted or merged, three of its lines are broken on purpose and the tests must go red. If they stay green, the tests are written first. Then the full suite, the typecheck and the build |
| 3. Turn every bug ever fixed into a test | `app` has 1,228 commits, roughly a hundred of them fixes going by their subjects; `docs/testing/regressions.md` lists the ones that came back | Each test must fail on the commit before its fix, as `e2e/save-integrity.spec.ts` does (0.4.45 fails 15 of its 29). Where the rule behind a bug is general (text written reads back as typed, a save keeps the opened bytes), the test tries many generated cases, not one |
| 4. Find every unwritten rule of a module; prove each or give a counterexample | First the hand-over of the open file between the two engines (`state/AppContext.tsx`, `state/docTruth.ts`), where the worst bugs were. Then each module a fix touches: added text, field detection, the quick window | Every counterexample is a failing test that can be run |
| 5. From 68 frames a second to 120 | Scrolling and zooming pages, the ring opening, dragging on the drop panel. Nothing measures frame times today | A frame-time profile before and after, on the same device. A Linux container has no real graphics card, so true numbers need a real PC |
| Bonus: a few tests the agent cannot see | Checks kept away from the session that writes the fix | His own tries on his PC, and checks written by a different thread into a place this one does not read. To be set up with him |

**Not taken from the plugin:** several agents or models at once (its "arena" and "swarm"), pull
requests that are not drafts, rewriting a branch's history, and acting outside the project
without asking. This project's rules on those stand.
