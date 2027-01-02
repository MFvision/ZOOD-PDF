## L55: a hit's page was gone to in the next file (c4b891bc, on PR 169)

Judged 2027-01-01 04:20 to 04:50 UTC at e3f1c92c, which has the same files. Linux web build only, with version 1.0's engine from 5b1549f5. Evidence: `l55-own/`.

**Ready line.** **L55 PASS at c4b891bc** (fault 11 here). Builder's 5 tests in `home.spec.ts`: 3 fail on 99e68a44 (damaged, password not given, no PDF can be made), 5 of 5 pass now. Own 9 tries: 8 right (damaged hit, password typed 23 s later, back and forth between tabs, the same hit again, picker closed without a file, a locked hit given up and another locked file opened, a broken Word file then a good text file, a wrong but healthy file); two of them (damaged, broken Word) fail without the repair. The ninth is new fault 15, the same before. Neighbours 97 of 98: home, library, open-save 38 of 38; create, tabs, ai-chat, recovery, lifecycle 59 of 60. The one is `create.spec.ts:152` (A3 scan), which fails on 99e68a44 as well here, with the older engine I used for both.
**Limits:** a hit that opens in a window of its own was not tried.

14. **(people will meet it)** Word, Excel and tables: two tables one above the other that have only lines under their rows are read as one table, and the second one's heading goes into its first cell ("Branches by city Name"). On 112 of 112 such pages of mine, 8 fonts, Arabic and English, at 0d0f6959 and at 0777c05a (L44) alike; on version 1.0 before both not tried. With every cell ruled it is right (112 of 112). Tables with no lines at all: the heading becomes a row of its own in one table. `l44-own/make-h.cjs`, `heads.mjs`, `h1.mjs`.

15. **(rare; web app only)** Library: when the file picked for a hit turns out damaged, the Library remembers it, and the next press on the same hit says "damaged" again without asking for the file, so the good one cannot be given from there. The same before and after L55. A wrong but healthy file is asked for again, as it should be. `l55-own/bt-l55.spec.ts` (K2).
