# Local-first AI and read aloud (desktop and web)

*2026-09-26. The owner's request: the app local-first — the smallest capable
on-device model for questions, summaries and form autofill, and text-to-speech
with the system's own voices; offline, no API keys, no recurring fees. This is
the desktop and web part (E). The iPhone and iPad app's part (F: Apple's
Foundation Models, AVSpeech) is documented with the iOS app.*

## What a person gets

- **"On this device" is the AI tool's default provider.** A small model runs
  inside the app itself; nothing leaves the device, no key is needed, and it
  works offline once the model is on the device. Claude (with the person's own
  Anthropic key) and Ollama / LM Studio remain, behind it, exactly as before.
- **The model is not in the installer.** The panel says which model, its
  licence (Apache-2.0), its size and its SHA-256, and offers one button:
  *Download the on-device model*, with its size. Only that click fetches
  anything — from the model's repository on Hugging Face, following its redirect
  to Hugging Face's CDN and nowhere else — and the file is kept only once its
  size and SHA-256 match `packages/ui/src/ai/device/models.json`, the one
  catalogue the interface and the desktop host both read. Settings shows the
  model with its size and deletes it.
- **Every task the AI tool has** — summarize, ask, explain simply, key points,
  quiz, draft an email, translate, OCR post-correction, form fill, personal
  information, tables — runs on the on-device model too. A data task's schema
  becomes a GBNF grammar the sampling follows (`ai/device/grammar.ts`), so the
  answer is JSON of the shape asked; it is still checked field by field.
- **A chat, and the whole document** (2026-10-11; docs/STATUS.md, "The
  assistant: a chat over the whole document"). The tool is a conversation
  about the open document. The model's window is 8,192 tokens on a computer
  with 8 GB or more and 4,096 below that and in a browser; what fits of a
  document is counted with the model's own tokenizer, not in characters. A
  document that fits goes whole. A longer one is analyzed once — chunks
  summarized, the summaries combined in rounds, an outline — and kept on the
  device under the hash of its text; a summary is made from that, and a
  question from the passages the Library's ranking picks (`library.*`, on this
  device) together with the outline. Each answer says what it was made from.
- **Form autofill from a profile.** Settings holds *My details for forms*:
  name in Arabic and English, national ID/Iqama, phone, e-mail, address,
  employer, date of birth, IBAN — all optional. They are kept encrypted at
  rest: in the system's credential store on the desktop (the macOS Keychain,
  Windows Credential Manager/DPAPI, the Secret Service; `src-tauri/src/profile.rs`),
  and in IndexedDB under an AES-GCM key WebCrypto made for the origin and will
  not export, in a browser (`ai/profile/store.ts`). The AI tool's *Fill in the
  form from my details* sends the saved details first (labelled in both
  languages), then anything typed; the model maps the form's fields — the
  Prepare-form field list with the words printed beside each — to those
  values, never inventing one, and every proposal is reviewed in the existing
  smart-fill sheet before it is typed into the fields.
- **Read aloud**, from the toolbar's speaker button or *View › Read aloud*:
  this page, from here to the end, or the selection; play, pause, resume,
  stop; speed; a voice for Arabic and one for English from the system's own
  offline voices (premium and enhanced ones preferred; Siri's are not offered
  to apps, and the settings say so). One utterance a sentence, cut from the
  page's lines in logical order, so Arabic is read as written; the sentence
  being read is marked on the page in both views (over EmbedPDF's page through
  its scroll geometry; as a layer of Warraq's own page in Edit text), and
  reading goes on to the next page.

- **Quick asks** (2026-10-21, desktop only, with Ask ZOOD). A second, much
  smaller model, Jev-Style 0.8B Decision v3 (Apache-2.0, 529 MB, its own
  download in Ask ZOOD's setup), does not write: it scores each of the quick
  lane's options for what the person said and Ask ZOOD acts on the best one
  (a tool on the selected files, finding a file, tidying a folder, undoing a
  tidy) with a one-line reply, or offers the two best when under 60% sure.
  Anything that needs words written goes to the model above. See
  docs/HANDOVER.md, "Quick asks and tidying".

## How it is built

| Host | Engine | Model | Where it runs |
|---|---|---|---|
| Desktop (Tauri) | llama.cpp through `llama-cpp-2` (MIT), built from source by cmake; `src-tauri/src/ai.rs` | Ask ZOOD's own, since 2026-12-31: Qwen3.5 4B (3.4 GB with its picture part) from 12 GB of memory, 2B (2.0 GB) from 8 GB, 0.8B below that; or the best of them already on the computer, while the right one is not. A model picked in the panel stays picked. Before that Qwen2.5-1.5B, and 0.5B below 8 GB | Metal on the Mac; the processor on Windows (AVX2 where present, chosen by ggml at run time). Context 8,192 from 8 GB of memory, 4,096 below (`ai/device/context.ts`; the request names it, the host keeps it within 2,048–16,384); `ai_count_tokens` gives the model's own count of a text; tokens streamed to the webview as events |
| Web, PWA, extension | `@wllama/wllama` 3.6 (MIT), llama.cpp in WebAssembly, served from the app's own origin | Qwen2.5-0.5B-Instruct Q4_K_M, in the origin's private file system | Several threads where the page is cross-origin isolated, one otherwise; the panel says answers are weaker than on the desktop |
| Tests (CI, e2e) | a stub installed on the page before the app loads (`apps/web/e2e/deviceStub.ts`), on the hook `ai/device/engine.ts` looks for | none downloaded | — |

The desktop host runs one engine thread that owns the loaded model (loaded
once and kept; reloaded only when another file is named), takes one request
at a time, samples with a repetition penalty (1.1 over 128 tokens), DRY
(0.8 / 1.75 past 6 tokens), top-k 40 / top-p 0.9 / temperature 0.3 — or
greedily under a grammar — and stops on the model's end token, at the reply cap (1,024
tokens), or on `ai_cancel`. The download streams into a `.part` file, hashed
as it goes, and is renamed into place only once the size and digest match; a
stopped or failed download leaves nothing behind.

The web page's policy adds exactly `https://huggingface.co https://*.hf.co` to
`connect-src`, for that one download (`apps/web/src/csp.test.ts`); the
desktop's policy is unchanged, since its host does the downloading.

## Proven by

- `apps/web/e2e/ai-chat.spec.ts`: the chat on this device with the engine
  faked — a 95-page document summarized from every page of it, the analysis
  kept across a reload, the passage from a late page, Stop, a scan, an engine
  that refuses what does not fit its window. `apps/web/e2e/ai-device.spec.ts`:
  the default provider, the download on the button only, the licence and
  checksum shown first, a form filled from the saved profile (the profile is
  ciphertext in IndexedDB, the request carries the profile and the grammar,
  the reviewed values are typed into the fields), and the model deleted from
  Settings. `stayLocal` fails any of them if a request leaves the app.
- `apps/web/e2e/ai-summary.spec.ts` and `packages/ui/src/ai/chat/summary.test.ts`
  (2026-12-21, the audit of "summarize this document"): a summary stays with
  its tab — the chat is keyed by the tab, not by the engine's handle on the
  file, which is new every time a tab is shown again, so a summary used to be
  gone after a look at another tab and one still being written went on
  unseen with no Stop; work for a closed tab is stopped; a page with no words
  (a scan, or a scan with only its page number) and a page whose text layer
  is not words (an old font encoding: `chat/readable.ts`) are never given to
  the model, a file of only such pages is refused with Scan & OCR offered,
  and a summary of a partly scanned file names the pages it did not read;
  Stop lets the chat go within 1.5 s even when the engine does not answer;
  one request at a time reaches the on-device engine; every failure of the
  on-device model has a line in Arabic and English that says what to do
  (`device/failure.ts`). All with the engine faked: no model's wording is
  tested.
- `apps/web/e2e/read-aloud.spec.ts`: the page read in logical order with the
  Arabic voice, each sentence marked over EmbedPDF's page, pause, resume,
  stop; the whole document read on to page 2 at the chosen speed; the mark
  as a layer of Warraq's own page in Edit text.
- Unit tests: the grammar for every data schema, the passage retrieval, the
  profile, the streamed SHA-256, the sentence splitter and boxes, the voices,
  and the reading state machine against a fake engine (`packages/ui/src/ai/device/*.test.ts`,
  `packages/ui/src/speech/*.test.ts`); the catalogue, the host allow-list and
  the file verification in Rust (`src-tauri/src/ai.rs`).
- The real model, once by hand on this Mac: `docs/STATUS.md`, "Local-first AI, measured".

- The quick decider, by hand on the 4-core cloud CPU: see "Quick decider,
  measured" below.

## Limits, stated plainly

- Answers from a model this size are weaker than Claude's, and a summary is
  worth checking against the page it cites. What each was seen to get wrong is
  under "Summaries, measured" below. The 0.5B — the only one a browser runs — cannot summarize a long
  document at all (measured: docs/STATUS.md, "The assistant").
- Ask ZOOD (the key tap) summarizes what is on the screen, not the whole
  file: it reads the window it was tapped in. Its step now says so when a
  file was asked about; the whole file is summarized in the editor's AI tool.
- There is no "summarize the selection", and no "Keep as PDF / Word" for a
  summary made in the AI tool (Ask ZOOD has it; the AI tool has Copy and
  Listen).
- The selection is read aloud without a mark on the page (its place is not
  known); the page and the document are marked sentence by sentence.
- Sentence boxes are the stretch of each line by its share of characters, not
  glyph-exact.
- Voices are whatever the system has installed; a language without a voice is
  read with the nearest, and the bar says when there is none.
- Windows has not been run here (no Windows machine): the CPU path, the token
  count, the 8,192-token window, the DPAPI store and Microsoft voices are
  built from the same code and not proven by hand. Nor was the browser's
  engine run with a real model for the chat.

## Summaries, measured (2026-12-31, 4-core cloud CPU, no GPU)

The bug list's H9: "the AI summary is unsure on a real PC". The real models were run through the
desktop host's own engine (`packages/ui/src/ai/chat/realModel.test.ts`; its head says how) on two
made-up two-page files, an English contract and an Arabic remote-work policy, and on the 15-page
Arabic guide of the corpus. One run each, read against the file by the session that wrote this:
enough to see faults, too few for a score.

| Model | English contract, 2 pages | Arabic policy, 2 pages |
|---|---|---|
| Qwen2.5 1.5B (the AI tool's until now) | said VAT was included, which is wrong; one wrong page; repeated itself | turned a rule round (unused days carry over); a foreign word; left page 2 out |
| Qwen3.5 2B (8 GB) | one wrong day (Monday for Sunday) | right, some points of page 2 left out; 24 to 28 s for either file |
| Qwen3.5 4B (12 GB and more) | nothing wrong found; 57 s | nothing wrong found; 130 s with other work running; 5.0 GB of memory at its highest |

Two causes, both put right:

1. **The weaker model was used beside a better one.** Ask ZOOD downloads Qwen3.5 by itself, but the
   AI tool kept to Qwen2.5 1.5B and asked for that to be downloaded too
   (`ai/device/useDeviceModel.ts`, `modelForThisComputer`).
2. **A longer file was summarized from eight notes on it, not from its pages.** On a processor a
   turn carries fewer pages than the window holds, so that a question's first word comes soon. A
   summary went the same way: notes, an outline, then the answer, three requests. With the 2B on the
   15-page guide the summary stopped at the worksheet and cited pages one off from page 4 on. While
   one request can hold the file it now goes whole (`ai/chat/answer.ts`): the same model then
   covered pages 1 to 12, and the citations looked up (pages 3 to 8) were right. It took 187 s, the
   first word after 104 s. Asked again it reads the file again (117 s), where notes were kept before.
   Files longer than the window are still summarized from notes.

In the real desktop app, built on Linux, the AI tool showed Qwen3.5 4B by itself and summarized the
Arabic policy in English with no wrong fact and its pages cited. **Not tried:** Windows, a Mac, a
graphics card, the 4B on a long file.

Still weak, and not put right: the 2B answered "how do I protect my passwords?" on that guide partly
from its own knowledge, with a page cited for it that does not say so.

## Quick decider, measured (2026-10-21, 4-core cloud CPU, no GPU)

`decide.rs` with the real Jev-Style 0.8B file over the quick lane's 27 options and 42
requests (21 English, 21 Saudi Arabic): **37 of 42 picked right**, and no wrong pick
runs by itself (three are under 60% and asked with two buttons, one waits for Do it, one
goes on to the larger model). Each decision took about **10 s on this slow CPU** (the
model's layout reads all 27 options twice, so the prompt is long); the
publisher measures about 0.4–0.5 s with Metal on a Mac, and a current Windows laptop
should be several times faster than this machine. Not yet timed on a real Mac or
Windows PC. Run it again with
`ZOOD_DECIDER=<gguf> ZOOD_DECIDER_CASES=<json> cargo test --release --lib -- --ignored --exact decide::tests::real_model_picks_the_quick_actions --nocapture`.

## Ask ZOOD's exams (2026-11-15)

Ask ZOOD (the desktop's assistant on the island: `docs/HANDOVER.md`, "Ask ZOOD as one local
agent") is scored by two exams. Both run the real model through the desktop host's own engine
(`apps/desktop/src-tauri/examples/ai_stdio.rs`: JSON lines in and out, the same prompt building,
grammar, limits and cache as `ask_think`), and both read what the model wrote with the island's
own code. What each model wrote is kept in the repository and marked again in every test run, so a
change to the rules that loses a request, or to how an answer is checked, fails without a model.

| Exam | What it asks | Cases | Recorded replies |
|---|---|---|---|
| How a request is read | a message becomes the steps it asks for, in order, with no word dropped | `ask/exam.cases.ts` (120 requests, Arabic and English) | `ask/exam.recorded.json` |
| The work itself | 42 answers; 28 double taps (a reply or suggestions for the window in front: 14 from the window's words, 4 chats, 5 windows shown as pictures, and the same 5 as the window reader reads them); 12 questions about a window shown as a picture | `ask/exam.work.cases.ts` (82 pieces), pictures in `ask/exam.screens/` drawn by `apps/web/e2e/ask-exam-screens.mjs` | `ask/exam.work.recorded.json` |

**The rule for an honest number.** A score on requests the rules were shaped on says little. New
cases are written, run **once** on the real models, and that first-run number is the one reported;
only then are the rules put right, and the score after is said to be on cases the rules have seen.

**First-run scores** (4-core cloud CPU, no graphics card):

| | Qwen3.5 4B (12 GB and more) | Qwen3.5 2B (8 GB) |
|---|---|---|
| How a request is read, first 58 | 53 of 58 | 49 of 58 |
| 38 new | 34 of 38 | 31 of 38 |
| 24 more | 20 of 24 | 18 of 24 |
| How a request is read, all 120 | **107 of 120** | **98 of 120** |
| The work itself, first 49 pieces | 44 of 49 | 34 of 49 |
| 12 fresh questions | 11 of 12 | 5 of 12 |
| 5 fresh questions about a window | 3 of 5 | 2 of 5 |

**The work exam as it ships** (every piece written with the instructions as they are in the
build; every piece but the five fresh questions about a window had been seen while things were
put right, so this is the number a later change is compared with, not a first-run number):

| | Qwen3.5 4B | Qwen3.5 2B |
|---|---|---|
| All 82 pieces | **71 of 82** | **63 of 82** |
| Answers | 41 of 42 | 36 of 42 |
| Double taps | 21 of 28 | 19 of 28 |
| Questions about a window | 9 of 12 | 8 of 12 |
| The first 49 pieces again | 46 of 49 | 40 of 49 |
| The 12 fresh questions again | 11 of 12 | 10 of 12 |

**How these were marked.** The first 49 pieces were marked 43 and 35 on the day. Every reply was
then read, and the marking was wrong both ways: good replies marked wrong (a reply that said "on
it" without the word "report", an amount left open as "$[price]") and wrong ones marked right
(today's date read out unasked, a wrong leap year, the sender's own sentences given back, a mail
typed out again, a reply to the wrong person, a note to the person where their own message was
wanted). With the marking as it stands the same first replies come to 44 and 34, which is the
number in the table. What was put right after the first run: the answer's instructions (the date
is a note to work with, one plain sentence for one fact, the text itself when asked to write
something, nothing guessed for an unclear request), a list mark taken off a one-line answer,
formulas shown as plain signs, the window reader's second reading in English, and the double
tap's checks (`docs/HANDOVER.md`, "Double tap"). The five fresh questions about a window were run
once and nothing has been put right for them.

**What is still wrong, as it ships.**
- 4B, 11 pieces: `n-ar-hours-week` (says it cannot know the hours in a week from here);
  `d-ar-whatsapp-late` and `d-chat-ar-whatsapp-report` (answers the chat as an assistant: the
  island holds it); `d-x-ar-app-en-page` (suggestions in English for a person working in Arabic);
  `d-seen-mail-contract` and `d-chat-seen-en-teams` (the sender's own sentences given back);
  `d-chat-seen-ar-whatsapp` (answers only the greeting); `d-read-en-teams` (a reply to a name from
  the side list); `s-ar-meeting`, `w-ar-training`, `w-ar-today` (today's day in place of the day
  written in the window).
- 2B, 19 pieces: the same three windows and `w-ar-shipment`; `a-en-unclear`, `a-ar-leap`,
  `a-ar-two-questions` (today's date read out unasked); `n-en-unclear` (asks nothing back);
  `a-ar-translate` (the translation is not given); `n-ar-hours-week` (a list where one sentence
  answers); `d-en-mail-meeting` (asks the sender to confirm); `d-en-teams-report`,
  `d-ar-whatsapp-late`, `d-chat-seen-ar-whatsapp` (speaks as an assistant: held);
  `d-en-mail-price` (an amount made up: held); `d-x-ar-app-en-page` (a reply where suggestions
  were wanted); `d-x-en-app-ar-mail` (the day asked about is not in the reply); `d-seen-ar-mail`
  (the sender's question given back); `d-read-en-teams`.
- From a picture of an Arabic window the 2B answered rightly in 1 of 7, the 4B in 3 of 7; from
  the window's words the same windows were answered well. What is to be done about each of these
  is the list at the end of the handover's Ask ZOOD section.

**Speed on this CPU** (4 cores, no graphics card): an answer takes 5.6 s for the 4B and 3.2 s for
the 2B (medians); a double tap 42 s and 26 s; a question about a window shown as a picture about
85 s and 50 s. A Mac with Metal is far faster and was not timed here; the Windows build runs on
the CPU only today.

**Running them.** Build the engine once, then name the model, its projector (so it can be shown
the pictures) and its id in the catalogue:

    cd apps/desktop/src-tauri && cargo build --release --example ai_stdio
    cd packages/ui
    WARRAQ_AI_STDIO=…/target/release/examples/ai_stdio \
      WARRAQ_MODEL=…/Qwen3.5-4B-Q4_K_M.gguf WARRAQ_PROJECTOR=…/mmproj-Qwen3.5-4B-Q8_0.gguf \
      WARRAQ_MODEL_ID=qwen3.5-4b npx vitest run src/ask/exam.test.ts src/ask/exam.work.test.ts

`WARRAQ_EXAM_ONLY=id,id` runs some cases; `WARRAQ_EXAM_RECORD=1` keeps what the model wrote as
the new recording; `WARRAQ_EXAM_REMARK=1` marks the kept replies of the work exam again after a
deliberate change to its marking, with no model. Each piece is written to
`.tools/logs/ask-exam.live.log` or `ask-work.live.log` as it is marked, and the score to
`ask-exam.log` or `ask-work.log`. The lighter model is `Qwen3.5-2B-Q4_K_M.gguf` with
`mmproj-Qwen3.5-2B-F16.gguf`, id `qwen3.5-2b`. On this CPU the work exam takes about 45 minutes
for the 4B and less for the 2B; a picture takes about 80 seconds here (26 to encode, the rest to
read), far less with Metal or a graphics card.

**Before a release**: run both exams with both models when the planner's, the answer's or the
double tap's instructions, the grammar, the engine or a model changed, and report the numbers
beside the ones above. Otherwise the replay in the unit tests is the gate. Change one thing at a
time, and write new pieces for it before it is put right.
