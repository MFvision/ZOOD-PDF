# Verdicts on computer rows, by the extra judge (thread "Break-test Ask ZOOD and phone connection")

One line per row, ready to enter. All of it: Linux web build only; not run on Windows or a Mac.

## PR 173 at 9388d404 (before: a544f098), written 2027-01-01 00:15 UTC

Shared evidence: the builder's tests, the first judge's rerun (`pr173/before-after-9388d404-judge1.txt`: 34 of 50 fail before, 51 of 51 pass after). Neighbours run by me on 9388d404: 176 of 176 (break-forms, browser-words, edit-form-fields, form-field-kinds, form-fill, form-undo, form-written, lifecycle, prepare-form, save-integrity, scan-fill, talk-form, undo and others; `pr173-own/neighbours-9388d404-176.log`). My own tries: `pr173-own/bt-judge173.spec.ts` on a form of my own (`judge.pdf`, made by `make.py`), saved files read back by pypdf.

- **L19 SENT BACK** at 9388d404. Undo of the first choice works only when the first button of the question was chosen. Builder's own form, "blue" (second button of Colour), one Undo: still chosen on the page and in the saved file (/V /blue). On my form of three buttons the first works, the second and third do not; "choose, tick a box, Undo twice" leaves the choice too. Cases K builder blue, K mine n, K mine m, R2, R4 fail; K builder red, K mine y, R1 (ar, en) pass. All of them fail before. The builder's test tries the first button only.
- **L20 PASS** at 9388d404. A radio button moved goes back with one Undo and comes again with one Redo: 3 of 3 tries on the builder's form and 2 of 2 inside a group on mine; before, the 3 fail with the button not put back. Limit: the row's other half, a setting of a radio button needing two Undos, was not seen by me before the fix ("Required" took one Undo on both versions); the builder's "every setting" test fails before and passes after.
- **L21 PASS** at 9388d404. The most characters, emptied by hand, is gone from the file; one Undo brings 40 back, one Redo takes it off; a limit given to a field that had none goes with one Undo. 2 of 2 on the builder's form, both fail before (the limit stays in the file); 2 of 2 in groups on mine.
- **L22 PASS** at 9388d404. Moved, or filled and then moved, or made Required: stored values, options and answer are as they were. Tried: Arabic labels, a stored value that is another option's word, two options with one label, a list with two answers, plain options. 11 of 11 pass after. Before, 10 of 11 fail: nine with stored values or the answer changed (F became أنثى, usa became Riyadh, a list of two answers lost one), the one with plain options only by an added /I; the eleventh (plain options, filled and moved) is a control.
- **L23 PASS** at 9388d404. Moved or made Required, fields in groups keep their names: boss.name beside staff.name, العميل.الاسم (its kind set on the group), a.b.c three deep; the two "name" fields moved one after the other too. 8 of 8 after. Before, 8 of 8 fail by the very name: boss.boss.name, staff.staff.name, العميل.العميل.الاسم, a.b.a.b.c. This closes the weakness of the builder's test, which stops at the question box before.
- **L24 PASS** at 9388d404. My own walk through all 20 tools and their tabs in Arabic with an English browser (`bt-judge173w.spec.ts`): no file, date or time control of the browser's, no form or number box that can speak its language. Before: 18 found. Limit: see new fault 1.

Cases for L22: M0 to M4, C0 to C3 (C3 the control), G2.3, G2.4. For L23: M5 to M8, G1, G2.0 to G2.2.

## Hand joins of scan reading in PR 165 (3bceea7c, 5af4d341), tried on 9388d404, which holds them

- **No fault found.** ocr, quick-convert and quick-split: 31 of 31. save-integrity, lifecycle and undo: in the 176 above. Sort has no browser test of its own; its and the quick tools' unit tests pass. The three merges read line by line against both parents: nothing of either side is missing.
- My own tries (`pr173-own/bt-joins.spec.ts`), 4 of 4: after a reading one Undo takes the words out of all three pages and one Redo brings them again; a page deleted in Organize pages and given back there while it reads, then back, all pages have their words; the same with Edit text open; another file opened while it reads gets none of the words.

## New faults (no number yet)

1. Small, proven 2027-01-01 on a544f098 and 9388d404: Prepare form, a field's properties, in Arabic with an English browser: −3 in the box for the most characters is refused by the browser in its own words ("Value must be greater than or equal to 0."), as the box has no title. Case U24. Read from the box itself; the small warning was not photographed.
