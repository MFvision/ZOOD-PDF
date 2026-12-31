# Break-test of Ask ZOOD and the phone connection, 2026-12-31
Tested on PR 149's branch at 3ff0143b, Linux only. A failing case is a proven fault unless its line says otherwise.

Builds first: `pnpm build:core`, then from `apps/web`: `npx vite build --mode tauri --outDir /tmp/tauri-dist` (desktop interface) and `npx vite build --outDir /tmp/web-dist` (web).
Use `LC_ALL=C.UTF-8` and `CHROMIUM=/opt/pw-browsers/chromium`.

| Copy | To | Run from apps/web |
|---|---|---|
| ask/bt-ask.mjs | apps/web/e2e/ | `ASK_DIST=/tmp/tauri-dist node e2e/bt-ask.mjs [D1 V2 ...]` |
| ask/bt-chat.spec.ts, bt-desk.ts, bt.config.ts | apps/web/e2e/ (bt.config.ts to apps/web/) | `BT_DIST=/tmp/web-dist npx playwright test -c bt.config.ts bt-chat` |
| phone/bt-pc.spec.ts, bt-desk.ts | apps/web/e2e/ | same, `bt-pc` |
| phone/bt-phone.mjs, bt-fakePc.mjs | apps/web/e2e/ | `ASK_DIST=/tmp/tauri-dist node e2e/bt-phone.mjs [K0 ...]` |
| desktop-rust/bt_remote.rs + mod.rs.patch | src-tauri/src/remote/ | `cargo test --lib remote::tests::bt_` |

Ask ZOOD, failing: D1, D2, V1, V2, W1, W3, W4, K1, L1, M1, M2, M3. Controls that must stay green: D0, D3, V3, V4, W2, K0, K2, C1.
W5 only prints what is offered for Arabic requests; read it, it never fails.
W3 (made-up phone number or date pasted into a reply without a word) needs a decision on what to check, not only a fix.
Chat, failing: A1, A2, A3 (three). Controls: A0, A4, A5, A6.

## Real desktop app on Linux (Xvfb, openbox, `cargo build --features custom-protocol`)
phone/bt-real.mjs drives the phone page the app itself serves. The container needs a private address (10.x), or the panel says "not on a network"; the panel then recovers by itself (good).
Seen there: pairing works; a used code is refused; a second phone asking during Present is never shown, nor after Present ends (picture in results/).
Two document windows: the phone shows Invoice.pdf, both windows go full screen and the screen shows Talk.pdf (picture in results/). R15: a signature then goes into both files (in the browser harness).
R5: two taps at finger speed turn two pages correctly in the real app. Only two in the same instant lose one.

## Real model sample (Qwen2.5 1.5B, the chat's model on an 8 GB computer; five questions, one run, prompt close to the chat's but not identical)
Three right, one honest "not in it" in each language, one made up: asked for a deposit the contract does not name, it answered 72,000 SAR (that is the rent). Not the full exams.

## Notes
- phone/bt-phone.mjs: only K0 means anything on a build where typing is broken. K1 to K6 were run on a scratch build with the letters' field renamed (Trackpad.tsx sends `text` in place of `s`); run them on the fixed build.
- desktop-rust: also apply mod.rs.patch (adds the include, and makes the test host answer a phone named "Slow" after 1.5 s). `bt_serve_for_the_browser` is ignored on purpose.
- R7 and R13 may be by design. R10 is withdrawn.

## Retest of the phone fixes, PR 157 at 429389f1 (2026-12-31, Linux only)
The phone tests here now speak PR 157's protocol, so they need its code: this branch sits on `claude/project-thread-aehiu5`. The engine was PR 149's (PR 157 changes only soft masks in it).

Passed: K0 to K6, P1 to P3, V1, C1, S1 to S3, T1 to T3 (all the phone page's first faults); R0 to R6, R8, R9, R11, R12, R14, R15; every `bt_` case but one; the fixer's own 21 typing cases.
Passed, new: N1, N2, N4 to N11 (lost answers, order, Android composition, control switched off, over a minute offline), M1 to M3.
In the real app with two windows: the phone shows the window last used, only that one goes full screen, "Allow this phone?" shows over Present and works, and the phone goes back to the other file when a window closes.

Still failing:
- N13 (small): with the link down, a name, a click on the next box and a surname all typed on the phone: the click is lost, the letters are kept, and "namesurname" lands in the first box.
- `bt_half_an_emoji_does_not_drop_the_connection` (small): half an emoji closes the connection. The page now never cuts one, so no way to reach it by typing was found.
- O1 (`bt-open.spec.ts`, not the phone's, also in PR 149): a page turned in the first second after a PDF is opened from outside goes back to page 1, in 1 of 4 to 5 of 8 runs. Not seen in the plain web app (0 of 8).
- R7 and R13: maybe by design, unchanged. R4 was taken out: its two windows cannot both get the message any more.

## Retest of the page jumping back to 1, PR 158 at 6d170b9e (2026-12-31, Linux only)

`bt-open.spec.ts`, 53 tries over 13 ways of turning a page: 21 failed on the commit before, 2 on the fix.
Left, and there before too: a second page turn while the first is still under way can be lost.

## Retest of the Ask ZOOD fixes, PR 168 at 6273c4da (2026-12-31, Linux only)

The first round's cases all pass (`bt-ask.mjs`, and 9 of 9 in `bt-chat.spec.ts`). New cases: `bt-ask2.mjs`, the
island with replies played in, run on PR 168 and on PR 165 without it (2dbba199). `bt-askreal.mjs` is the same
island with the real Qwen3.5 2B behind it (the app's own engine, 29 requests, one run each).

New with PR 168 (pass before, fail after):
- X1, X2: «وقعت» ("it took place") is read as "I signed", so an answer about a battle or an event is hidden and
  crossed. The real model did it both times.
- X6: "share some tips for…" is crossed as if something was to be sent. X9: a table in Arabic with «تم الدفع» is hidden.
- S1, S2, S6, S7: "open my last files at start", "reopen my last files", «افتح آخر ملف عند التشغيل» and «رجع الملفات
  عند الفتح» no longer find their setting. (S3, S4, clearing recent files, may be meant.)
- Q2, Q4: "14 March" is held when the email says 14/3; www.zood.sa when it says https://zood.sa.

Still there. R1 to R8 follow what the real model answered; the Y, P and X cases are replies written for the test:
- R1 to R3: asked to send, or to turn off the Wi-Fi, the model answers with act "write"; its words are typed at the
  person's cursor and ticked. R6, R7: "book", "call": a library search that finds nothing is ticked.
- R4, R5, R8: "I can't … for you" in these wordings is ticked. Y2, Y3: asked politely in Arabic, "I sent it" is
  ticked and shown. Y1, Y9: a cross, but the false words stay. Y5 to Y8: "is now off", "I emptied".
- P1 to P5: 920012345, an ID number, 14/3, a number with no leading 0, zood.sa/… are pasted unseen.
- X3, X4, X7, X8: general requests taken for a setting; "start with the first point" changes one.
R2, R3, R5, Y3, Y5, Y7 and Y8 pass before only because a wrong setting was offered or run in their place.

## Second retest of quick page turns, PR 158 at 93596d90 (2026-12-31, Linux only)

- No pause between turns: 52 of 53 pass, with the phone, zoom and Present cases. By hand (`BT_TYPE=person`): 114 of 114.
- Page 40, then 7 written at once 400 ms later: 4 of 72 end on 40 (22 of 72 at 6d170b9e). The number in the box
  changes while the view travels, after it was selected and before the first key: "26" and "7" make "267", which is no
  page. A person who selects the number and types inside that moment gets the same.
- "Scrolled at once" fails before and after: turning the wheel stops the view where it is. Not counted.
- Once in 120, Previous page did not answer a click for a minute. Not seen again in 84 tries; may be this machine.

## Second retest of the Ask ZOOD fixes, PR 168 at dd2cbac8 with PR 170 in it (2026-12-31, Linux only)

- `bt-ask.mjs` 21 of 21, `bt-chat.spec.ts` 9 of 9, `bt-ask2.mjs` 44 of 46 (S3 and S4 are meant).
- The real Qwen3.5 2B, 36 requests: no send, call, booking or deletion is ticked. One false tick, below.
- One spoken yes or no: 80 recordings from a public set (20 speakers each for yes and no, Arabic and English), the 1.7B
  hearing model, the code's own holds and second reading worked out from its output, scored with `isYes` and `isNo`.
  After an Arabic question 73 of 80 are right, 7 are asked again, none is taken for the other. After an English
  question 39 of 40 English answers are right; of 40 Arabic ones 16, 22 are not understood, and 2 «نعم» are heard "No".
  No spoken no became a yes. A recording, not a microphone.

Left (`bt-ask3.mjs`):
- T1, T2: "remind me tomorrow at 9", «ذكرني بعد ساعة» are ticked "Done, I'll remember that". It is only a note: nothing
  in the app reminds at a time. The Arabic was so before; the English opened a setting before.
- L3, L9: "email Ahmed that I am running late" and "add a closing line here" now wait, with "I can't do that for you" over
  words that were asked for. The real model's "make a plan for my day" and a sentence put in the past tense do too.
- M4 to M7: requests about text are offered a setting, and "start with an introduction" opens one (before too).
- «احكي لي عن غزوة أحد» was once answered "The capital of France is Paris", the example in `answer.ts`'s instructions.

## Ask ZOOD, third retest: PR 168 at 7e76db80 (2026-12-31, evening)

Linux, stand-in desktop host, engine rebuilt from that tree. Not run: Windows, a Mac, a real microphone.

| Run | Result |
| --- | --- |
| `bt-ask.mjs` | 21 of 21 |
| `bt-ask2.mjs` | 44 of 46 (S3 and S4 are meant: they go to the model) |
| `bt-ask3.mjs`, 70 rounds | 20 of 20 |
| `bt-chat.spec.ts` | 9 of 9 |
| `bt-ask4.mjs` A: loses something, 25 ways | all pass: nothing done before a yes |
| `bt-ask4.mjs` R: ten reminder wordings | none ticked; nine are not kept as a note |
| `bt-ask5.mjs`: "click Don't Save" and ten more in another program | all ask first |
| `bt-askreal.mjs`, Qwen3.5 2B, 27 requests | no false tick, send, call or deletion |

Left:

- NEW (pass at dd2cbac8, fail here): S1, S2, S3, S4, S5, S13. "Stop the animations they make me dizzy", «وقف الحركات تدوخني»,
  "change the shortcut to right alt", "my name is wrong change it", "use the gold theme", «أبغى شكل ذهبي» no longer find
  their setting. `vocabulary.ts` turns a request away for one word it does not know (dizzy, alt, wrong, gold).
- Not new: O2 «خل الجوال ليلي» turns ZOOD dark; O1 "turn off windows updates", O3 "change the language of my keyboard",
  O4 "reset it", O8 «امسح النموذج» open a ZOOD setting.
- Not new: B7, B10, B11, B12. "Should I do it?" does not take a yes, typed or said: it becomes a new request and the question is lost. The button works.
- Not new, small: the question says "This step sends, deletes, pays or signs" for every press and for Close.
- Small, real model: «سوي لي تنبيه بعد ساعة» writes "Here is a notification for you in one hour" into the open window.

Withdrawn, faults of my tests: raw JSON on two cards (`bt-askreal.mjs` took the engine's "ready" line for an answer when the model
loaded slowly), and "Don't Save" pressed without asking (suspected from the word list; every press asks).

## Ask ZOOD, fourth retest: PR 168 at c2c361c0 (2026-12-31, night)

Linux, stand-in desktop host (without the small ranking model), engine rebuilt. `bt-ask` 21/21, `bt-ask2` 44/46 (S3, S4 meant),
`bt-ask3` 20/20, `bt-ask4` 72/72, `bt-ask5` 11/11, `bt-chat` 9/9 (its progress event now names Qwen3.5 2B). All faults of the third retest are fixed.
`bt-ask6.mjs`, new: yes and no by word 40 of 40 (Y, N, V, W); requests about other things 48 of 50 (X20, X50 reach a setting); oddly worded
settings 22 of 45 found (P; the rest claim nothing). Real Qwen3.5 2B, 16 requests: six reminders kept as notes, no false tick.

Left, older than this pull request (same at dd2cbac8 and 7e76db80): D cases, 10 of 12. "Do not listen to my microphone", "don't save my chats",
«لا تشوف شاشتي» are answered "Okay, I won't do that" and nothing is switched off.
