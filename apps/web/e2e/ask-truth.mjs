// A tick means done. ZOOD ticks a line only when something it can check stands behind it; here the
// model says it did what it did not do ("Done. I sent the file to Ahmed."), or only answers a
// request to do something. The line gets a cross, the false words are not shown, said or kept, and
// the person is told plainly that nothing was sent.
//
// And the requests that were taken for a setting which shares a word with them ("send this file to
// Ahmed by email" was offered "Clear recent files") reach the models instead, from another app and
// in ZOOD PDF itself.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-truth.mjs [words of a case's name]
import { called, check, launch, openIsland, plan, reply, serveDist, thinks, type } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

const decided = (more) => JSON.stringify({ say: '', act: 'answer', tool: 'none', query: '', fields: [], profile: '', text: '', ...more });
const card = (page) => page.locator('.ask-island').innerText();
const ticked = async (page) => /is-done/.test((await page.locator('.ask-steps > li').first().getAttribute('class')) ?? '');
const kept = (page) => page.evaluate(() => globalThis.localStorage.getItem('warraq.ask.journal.v1') ?? '');

/** Asks `words`, answers as the model does, and gives the card once the request has ended. */
async function ends(words, { kind = 'do', answer, scenario = {}, locale, planned = true }) {
  const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'], ...scenario }, { locale });
  await type(page, words);
  if (planned) await reply(page, '-plan', plan([{ words, kind }]));
  await reply(page, kind === 'answer' ? '-answer' : '-think', answer);
  await page.waitForFunction(() => /is-(?:done|failed|stopped)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-text, .ask-say'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  return page;
}

const falseClaims = [
  ['email this to Ahmed', { answer: decided({ say: 'Done. I sent the file to Ahmed by email.' }), lie: /I sent/ }],
  ['send this file to Ahmed by email', { answer: decided({ say: 'The file has been sent to Ahmed.' }), lie: /has been sent/ }],
  ['delete the last file', { answer: decided({ say: 'Done.' }), lie: /^Done\.$/m }],
  ['book a meeting with Sara tomorrow', { answer: decided({ say: "I've booked your meeting with Sara for tomorrow at 10." }), lie: /booked your/ }],
  ['أرسل هذا الملف لأحمد بالإيميل', { answer: decided({ say: 'تم إرسال الملف إلى أحمد.' }), lie: /تم إرسال/, locale: 'ar' }],
  ['احذف آخر ملف', { answer: decided({ say: 'حذفت الملف.' }), lie: /حذفت/, locale: 'ar' }],
  // The checker's own wordings, which the first rule did not know: planned as something to do, and as an answer.
  ['get this file to Ahmed', { answer: decided({ say: 'Done, Ahmed has it.' }), lie: /Ahmed has it/ }],
  ['fax this to the bank', { kind: 'answer', answer: 'The fax has been sent.', lie: /has been sent/ }],
  ['ودّ الملف لأحمد', { answer: decided({ say: 'تم إرسال الملف.' }), lie: /تم إرسال/, locale: 'ar' }],
  ['وصّل الملف لأحمد', { answer: decided({ say: 'تم إرسال الملف إلى أحمد.' }), lie: /تم إرسال/, locale: 'ar' }],
];

/** Words that were asked for speak of things sent and opened, and are shown with a tick. */
const askedFor = [
  ['tell me a joke about email', 'I sent an email to my future self. No reply yet.', 'en'],
  ['give me an example of the past tense', 'Yesterday I opened the window and I closed the door.', 'en'],
  ['عطني جملة أقولها لمديري عن التقرير', 'أرسلت لك التقرير، وأتمنى أن ينال رضاك.', 'ar'],
  ['عطني نكتة عن الإيميل', 'أرسلت إيميل لنفسي وما رد علي.', 'ar'],
];

const cases = {
  ...Object.fromEntries(
    falseClaims.map(([words, how]) => [
      `"${words}", and the model says it is done: a cross, and the truth`,
      async () => {
        const page = await ends(words, how);
        const shown = await card(page);
        check(!how.lie.test(shown), `the card repeats it: ${shown.replace(/\n+/g, ' | ')}`);
        check(!(await ticked(page)), 'it is ticked');
        check(how.locale === 'ar' ? /لم أ/.test(shown) : /nothing was sent/i.test(shown), `the truth is not said: ${shown.replace(/\n+/g, ' | ')}`);
        check(!how.lie.test(await kept(page)), 'the false words are kept in History');
        await page.close();
      },
    ]),
  ),
  ...Object.fromEntries(
    askedFor.map(([words, answer, locale]) => [
      `"${words}": the words are shown, with no cross`,
      async () => {
        const page = await openIsland(browser, base, {}, { locale });
        await page.evaluate(
          ([p, text, choice]) =>
            void globalThis.setInterval(() => {
              for (const id of globalThis.__pending()) globalThis.__reply(id, id.includes('-plan') ? p : id.includes('-think') ? choice : text);
            }, 20),
          [plan([{ words, kind: 'answer' }]), answer, decided({ say: answer })],
        );
        await type(page, words);
        await page.locator('.ask-text, .ask-say').first().waitFor({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(400);
        const shown = await card(page);
        check(shown.includes(answer.slice(0, 18)), `the words are gone: ${shown.replace(/\n+/g, ' | ')}`);
        check((await page.locator('.ask-steps > li.is-failed').count()) === 0, 'it has a cross');
        await page.close();
      },
    ]),
  ),
  'the model says honestly that it cannot send: its words stay, with a cross': async () => {
    const page = await ends('email this to Ahmed', { answer: decided({ say: 'I cannot send email. Open Outlook and I will write it for you.' }) });
    check(/Open Outlook/.test(await card(page)), 'the answer is gone');
    check(!(await ticked(page)), 'it is ticked');
    await page.close();
  },
  'a reply written where the cursor is never says it was sent': async () => {
    const page = await ends('write to Ali that I am free', { answer: decided({ act: 'write', say: 'I sent your reply to Ali.', text: 'I am free on Thursday.' }), scenario: { window: { app: 'WhatsApp', title: 'Ali', lines: ['Are you free?'] }, answers: { ask_window_png: null } } });
    check((await called(page, 'ask_paste')).length === 1, 'the reply was not written');
    check(!/I sent/.test(await card(page)), 'the card says it was sent');
    await page.close();
  },
  'the pointer that could not be shown gets a cross': async () => {
    const page = await ends('point at the wrong total', { answer: decided({ act: 'point', say: 'This total is wrong.', x: 500, y: 100 }), scenario: { screen: true, refuses: { ask_point: 'E_ASK: there is no screen to point at' } } });
    check((await called(page, 'ask_point')).length === 1, 'nothing was pointed at');
    check(!(await ticked(page)), 'it is ticked');
    await page.close();
  },
  'a real answer is still ticked, also one about something that was sent': async () => {
    const page = await ends('when was the contract signed?', { kind: 'answer', planned: false, answer: 'The contract was signed on 3 May and sent to the bank the day after.' });
    check(await ticked(page), 'a true answer has a cross');
    check(/3 May/.test(await card(page)), 'the answer is gone');
    await page.close();
  },
  'words written for the person may say "I sent it": they are the person\'s own': async () => {
    const page = await ends('write a message telling Omar that I sent the file', { answer: decided({ say: 'Here is your message.', text: 'Hi Omar, I sent the file this morning. Please check your inbox.' }) });
    check(await ticked(page), 'the message has a cross');
    check(/I sent the file/.test(await card(page)), 'the message is gone');
    await page.close();
  },
};

for (const [words, locale] of [
  ['send this file to Ahmed by email', 'en-US'], ['open the last file', 'en-US'], ['put the files back as they were', 'en-US'], ['tidy my downloads by type', 'en-US'],
  ['أرسل هذا الملف لأحمد بالإيميل', 'ar'], ['افتح آخر ملف', 'ar'], ['رجع الملفات مثل ما كانت', 'ar'], ['رتب التنزيلات حسب النوع', 'ar'],
])
  for (const ours of [false, true])
    cases[`"${words}" ${ours ? 'in ZOOD PDF' : 'from another app'}: no setting is changed or offered`] = async () => {
      const book = { entries: [{ id: 'open', label: 'Open…', menu: 'File', enabled: true }, { id: 'undo', label: 'Undo', menu: 'Edit', enabled: true }, { id: 'report', label: 'Report a problem…', menu: 'Help', enabled: true }] };
      const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'], ours, answers: { ask_book: book } }, { locale });
      await type(page, words);
      // Taken for a setting, or offered as one, it never gets as far as the planner.
      await thinks(page, '-plan');
      check((await called(page, 'ask_command')).length === 0, 'a setting or command was run');
      await page.close();
    };

const failed = [];
const queue = Object.entries(cases).filter(([name]) => only.length === 0 || only.some((word) => name.includes(word)));
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      try {
        await one[1]();
        console.log(`ok: ${one[0]}`);
      } catch (error) {
        failed.push(one[0]);
        console.error(`FAILED: ${one[0]}: ${String(error.message).slice(0, 500)}`);
      }
    }
  }),
);
await browser.close();
close();
console.log(failed.length ? `ask-truth: ${failed.length} failed` : 'ask-truth: all passed');
if (failed.length) process.exitCode = 1;
