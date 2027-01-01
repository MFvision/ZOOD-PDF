# H32 (Arabic with the font Inter chosen) at 20d56d7f, by the computer extra judge

Copied by the first judge from `/mnt/project-files/judge-finds/computer-verdicts.md` on 2027-01-01; its files are in `h32-own/` beside that file.

## H32, Arabic with the font Inter chosen came out as boxes (PR 169, fix cb15a1fb, judged at 20d56d7f), 2027-01-01

Ready line: **H32 PASS at 20d56d7f** (fix cb15a1fb, tests dbfd778f). Builder's tests: 2 of 14 fail on dbfd778f (edit-font 175, marks 191), 14 of 14 pass after. Judge's own 11 tries on both builds: 9 fail before, 11 pass after (boxes counted in the saved file). Neighbours after: added-text, edit-pdf, batch, form-written all pass; vitest edit, marks, batch, i18n 240 pass, 1 skipped. Linux web build only.

- Own tries, all without a box after: new Arabic text with Inter; Arabic, English and ⃁ in one line; Russian with Cairo; full harakat and ﷺ with Cairo (goes to Amiri); Urdu; an existing Arabic line changed twice with Inter chosen; header with an Arabic file name and a Hijri date; Arabic page numbers; an Arabic Bates prefix; a watermark changed from English to Arabic later (Inter stays chosen in its settings). English with Inter: unchanged, nothing said.
- The notice names both fonts, in English and in Arabic. Signs (☐ ★ ✓ ☎ → ⃁) in all four font choices: no box and no false notice.
- The letter table equals the real font files exactly (Amiri 1737, Cairo 738, Inter 2865 characters).
- Left, and said on screen: one text that mixes Arabic with Russian or Greek, and emoji, still has boxes, because one text is drawn in one font. Before the fix nothing was said.
- Not run: Windows, Mac, the iPhone half (657e32f3). Batch's own path was covered by its existing tests only, not by a try of mine.
- This passes H32 only, not the other commits in PR 169 up to 20d56d7f.

Evidence: `h32-own/`.

