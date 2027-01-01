# L27 and L45 (pass) and the new L50, the computer extra judge (thread "Break-test Ask ZOOD and phone connection"); copied by the checker from `/mnt/project-files/judge-finds/computer-verdicts.md`

## L27 and L45, quick Combine, at 2279a4d8 (bundle `leftover-faults/l27/l27-combine.bundle`, before: 5b1549f5), 2027-01-01 03:30 UTC

Ready lines: **L27 PASS at 2279a4d8** and **L45 PASS at 2279a4d8.** Linux, the web build with the real engine and a stand-in for the desktop. Builder's spec: 7 of 9 fail at 5b1549f5, 9 of 9 after (the word checks compare with the new text; the judge's own rows show the false "protected" on the plain file at 5b1549f5). judge-l27 2 of 2 after. Neighbours 80 of 80: quick convert, split and view, batch, protected copies, combine, drop panel, library, create. Unit tests for quick, batch, library, sort, words and core: 347 pass.

Judge's own 12 tries, good: five files with three passwords typed in odd order, one of them in Arabic, with a wrong one between (one PDF, 15 pages in the right order); one password for two files; an empty password; a damaged file repaired and Try again; a missing file that comes back; Stop at 0, 40 and 150 ms (nothing written, every row says stopped); ring and drop panel with two protected of three files. No engine code anywhere in the window, hover texts included.

Limit: new fault 10 below, older than the repair. Not run: the installed app, a real drag, Windows, Mac. Evidence: `l27-own/`.

## The new fault (row L50)

10. **In ordinary files** (a bank statement or an official PDF often only limits printing or copying and opens for everyone). Proven 2027-01-01 at 2279a4d8 and at 5b1549f5, so older. Quick Combine of such a file with a protected one: once the other file's password is typed, the limited file says "This password does not open the file" and nothing is combined, whatever is typed. Nothing is lost. Combine gives every file the typed password and never tries none (`passwordsOf` and `combineAll` in `quick/runQuick.ts`); the other quick tools try without one first. Test that fails: `l27-own/bt-lim.spec.ts`.

The judge's files: `/mnt/project-files/judge-finds/l27-own/` (bt-l27.spec.ts, bt-lim.spec.ts, logs).
