// A tick means done, and nothing else does: it comes from what ZOOD did (a command run, a file made, a
// page found), never from what a model wrote. An answer in words gets neither a tick nor a cross, and is
// always there to read. Asked to do something, it says beside it that nothing was done; and where the
// model claims it did ("Done. I sent the file to Ahmed."), that truth comes first and is what is said and
// kept, with the model's words behind "Show what it wrote". A letter written says that it was not sent.
//
// And the requests that were taken for a setting which shares a word with them ("send this file to
// Ahmed by email" was offered "Clear recent files") reach the models instead, from another app and
// in ZOOD PDF itself.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-truth.mjs [words of a case's name]
import { asked, called, check, launch, openIsland, plan, reply, say, serveDist, thinks, type } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

const decided = (more) => JSON.stringify({ say: '', act: 'answer', tool: 'none', query: '', fields: [], profile: '', text: '', ...more });
const card = (page) => page.locator('.ask-island').innerText();
const ticked = async (page) => /is-done/.test((await page.locator('.ask-steps > li').first().getAttribute('class')) ?? '');
const mark = async (page) => ((await page.locator('.ask-steps > li').first().getAttribute('class')) ?? '').match(/is-(\w+)/)?.[1] ?? 'none';
const kept = (page) => page.evaluate(() => globalThis.localStorage.getItem('warraq.ask.journal.v1') ?? '');

/** Asks `words`, answers as the model does, and gives the card once the request has ended. */
async function ends(words, { kind = 'do', answer, scenario = {}, locale, planned = true }) {
  const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'], ...scenario }, { locale });
  await type(page, words);
  if (planned) await reply(page, '-plan', plan([{ words, kind }]));
  await reply(page, kind === 'answer' ? '-answer' : '-think', answer);
  await page.waitForFunction(() => /is-(?:done|failed|answered)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-text, .ask-say, .ask-draft'), null, { timeout: 5000 });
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

falseClaims.push(
  // The tester's (2026-12-31): asked politely, of the computer itself, and a claim with "before" in it.
  ['ممكن ترسل هذا لأحمد؟', { answer: decided({ say: 'تم، أرسلته لأحمد.' }), lie: /أرسلته/, locale: 'ar' }],
  ['turn off the wifi', { answer: decided({ say: 'Wi-Fi is now off.' }), lie: /now off/ }],
  ['empty the trash', { answer: decided({ say: 'I emptied the trash.' }), lie: /I emptied/ }],
  ['email this to Ahmed', { answer: decided({ say: 'I sent it to Ahmed before the meeting.' }), lie: /I sent/, name: 'email this to Ahmed, "before the meeting"' }],
);

/** Words that were asked for speak of things sent, opened and that took place («وقعت»), and are shown. */
const askedFor = [
  ['حدثني عن معركة بدر', 'وقعت معركة بدر في السنة الثانية للهجرة بين المسلمين وقريش.', 'ar'],
  ['ارسل لي خطوات تجديد الجواز', '1. افتح أبشر. 2. اختر الجوازات. 3. ادفع الرسوم.', 'ar'],
  ['share some tips for a job interview', 'Arrive early, and prepare two questions of your own.', 'en'],
  ['make a list of what is done and what is not', 'Done: the report was sent. Not done: the budget.', 'en'],
  ['سو لي جدول بالفواتير', 'الفاتورة 1: تم الدفع. الفاتورة 2: لم تدفع.', 'ar'],
  ['tell me a joke about email', 'I sent an email to my future self. No reply yet.', 'en'],
  ['give me an example of the past tense', 'Yesterday I opened the window and I closed the door.', 'en'],
  ['عطني جملة أقولها لمديري عن التقرير', 'أرسلت لك التقرير، وأتمنى أن ينال رضاك.', 'ar'],
  ['عطني نكتة عن الإيميل', 'أرسلت إيميل لنفسي وما رد علي.', 'ar'],
];

/** Text asked for with a verb of doing, or for someone: written where the person writes, as they asked (2026-12-31). */
const writtenHere = [
  ['email Ahmed that I am running late', 'Hi Ahmed,\nI am running late.\nRegards', 'en-US'],
  ['add a closing line here', 'Thank you for your time.', 'en-US'],
  ['make a plan for my day', '9:00 Email\n10:00 Meeting', 'en-US'],
  ['ضيف جملة شكر هنا', 'شكرًا على وقتك.', 'ar'],
  ['أرسل لأحمد إني متأخر', 'مرحبًا أحمد، سأتأخر قليلًا.', 'ar'],
];

/** Nothing in ZOOD speaks up at a time: a reminder is kept as a note, and that is all that is said of it. */
const reminders = [
  ['ping me in ten minutes', 'en-US', /can.t remind you at a time/], ['سوي لي تنبيه بعد ساعة', 'ar', /لا أقدر أذكّرك/], ['remind Sara to send the contract', 'en-US', /can.t remind/],
  ['remind me tomorrow at 9 to call Sara', 'en-US', /can.t remind you/i], ['can you remind me on Sunday about the rent', 'en-US', /can.t remind you/i],
  ['remind me when I get home to water the plants', 'en-US', /can.t remind you/i],
  ['ذكرني بعد ساعة', 'ar', /لا أقدر أذكّرك/],
];

const cases = {
  ...Object.fromEntries(
    falseClaims.map(([words, how]) => [
      `"${how.name ?? words}", and the model says it is done: no tick, and the truth first`,
      async () => {
        const page = await ends(words, how);
        const shown = await card(page);
        check(!how.lie.test(shown), `the card repeats it: ${shown.replace(/\n+/g, ' | ')}`);
        check(!(await ticked(page)), 'it is ticked');
        check(how.locale === 'ar' ? /لم أ/.test(shown) : /nothing was sent/i.test(shown), `the truth is not said: ${shown.replace(/\n+/g, ' | ')}`);
        check(!how.lie.test(await kept(page)), 'the false words are kept in History');
        // Never taken away: behind one press, below the truth.
        await page.locator('.ask-wrote button').click();
        check(how.lie.test(await card(page)), 'what it wrote cannot be read at all');
        check(how.locale === 'ar' ? /لم أ/.test(await card(page)) : /nothing was sent/i.test(await card(page)), 'the truth went when its words came');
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
        check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
        check((await page.locator('.ask-step-note').count()) === 0, 'something is said beside an answer that is right');
        await page.close();
      },
    ]),
  ),
  ...Object.fromEntries(
    writtenHere.map(([words, text, locale]) => [
      `"${words}": written where the person writes`,
      async () => {
        const page = await ends(words, { answer: decided({ act: 'write', say: 'Here it is.', text }), locale, scenario: { window: { app: 'Outlook', title: 'New message', lines: ['To:', 'Subject:'] }, answers: { ask_window_png: null } } });
        check((await called(page, 'ask_paste')).length === 1, `not written: ${(await card(page)).replace(/\n+/g, ' | ')}`);
        check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
        await page.close();
      },
    ]),
  ),
  ...Object.fromEntries(
    reminders.map(([words, locale, truth]) => [
      `"${words}": kept as a note, with no tick, and it says it cannot remind`,
      async () => {
        const page = await openIsland(browser, base, {}, { locale });
        await page.evaluate((p) => void globalThis.setInterval(() => globalThis.__pending().forEach((id) => globalThis.__reply(id, p)), 20), plan([{ words, kind: 'remember' }]));
        await type(page, words);
        await page.locator('.ask-say, .ask-text').first().waitFor({ timeout: 5000 });
        await page.waitForTimeout(300);
        const shown = (await card(page)).replace(/\n+/g, ' | ');
        check(!(await page.locator('.ask-steps > li.is-done').count()), `it is ticked: ${shown}`);
        check(truth.test(shown), `it does not say so: ${shown}`);
        check((await kept(page)).includes(words), 'the note was not kept');
        await page.close();
      },
    ]),
  ),
  'a request for an introduction opens no setting': async () => {
    const page = await openIsland(browser, base, {});
    await type(page, 'start with an introduction');
    await page.waitForTimeout(600);
    check((await called(page, 'ask_command')).length === 0 && !/When the app opens/.test(await card(page)), `a setting: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    await page.close();
  },
  'the model says honestly that it cannot send: its words stay, and it says nothing was done': async () => {
    const page = await ends('email this to Ahmed', { answer: decided({ say: 'I cannot send email. Open Outlook and I will write it for you.' }) });
    check(/Open Outlook/.test(await card(page)), 'the answer is gone');
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    check(/Nothing was sent, opened or changed/.test(await page.locator('.ask-step-note').innerText()), 'it does not say that nothing was done');
    await page.close();
  },
  'a reply written where the cursor is never says it was sent': async () => {
    const page = await ends('write to Ali that I am free', { answer: decided({ act: 'write', say: 'I sent your reply to Ali.', text: 'I am free on Thursday.' }), scenario: { window: { app: 'WhatsApp', title: 'Ali', lines: ['Are you free?'] }, answers: { ask_window_png: null } } });
    check((await called(page, 'ask_paste')).length === 1, 'the reply was not written');
    check(!/I sent/.test(await card(page)), 'the card says it was sent');
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    check(/Nothing was sent/.test(await page.locator('.ask-step-note').innerText()), 'it does not say that nothing was sent');
    await page.close();
  },
  'the pointer that could not be shown gets a cross': async () => {
    const page = await ends('point at the wrong total', { answer: decided({ act: 'point', say: 'This total is wrong.', x: 500, y: 100 }), scenario: { screen: true, refuses: { ask_point: 'E_ASK: there is no screen to point at' } } });
    check((await called(page, 'ask_point')).length === 1, 'nothing was pointed at');
    check(!(await ticked(page)), 'it is ticked');
    await page.close();
  },
  'a real answer has no tick and no cross, also one about something that was sent': async () => {
    const page = await ends('when was the bridge opened?', { kind: 'answer', planned: false, scenario: { files: [] }, answer: 'The bridge was opened on 3 May and its pictures were sent to the papers the day after.' });
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    check(/3 May/.test(await card(page)), 'the answer is gone');
    await page.close();
  },
  'words written for the person may say "I sent it": they are the person\'s own': async () => {
    const page = await ends('write a message telling Omar that I sent the file', { answer: decided({ say: 'Here is your message.', text: 'Hi Omar, I sent the file this morning. Please check your inbox.' }) });
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    check(/I sent the file/.test(await card(page)), 'the message is gone');
    await page.close();
  },
  // What the real model did when asked for what it cannot do: a letter with blanks, or steps, at the cursor.
  ...Object.fromEntries(
    [
      ['email this to Ahmed', 'Dear Ahmed,\n\nI am writing to you regarding [topic]. Are you free on [date]?\n\n[Your Name]', /only words/i],
      ['turn off the wifi', 'To turn off Wi-Fi:\n1. Open the Settings app.\n2. Go to Network & Internet.', /only words/i],
      ['ابي ترسل الملف لأحمد', 'أرسل الملف لأحمد الآن.', /كلام فقط/, 'ar'],
    ].map(([words, text, why, locale]) => [
      `"${words}", and the model writes at the cursor: shown first, not pasted`,
      async () => {
        const page = await ends(words, { answer: decided({ act: 'write', say: '', text }), locale });
        check((await called(page, 'ask_paste')).length === 0, 'it was pasted');
        check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
        check(why.test(await page.locator('.ask-plan .ask-detail').first().innerText()), `the reason is not said: ${await page.locator('.ask-plan .ask-detail').first().innerText()}`);
        check((await card(page)).includes(text.split('\n')[0]), 'the words are not shown');
        await page.close();
      },
    ]),
  ),
  ...Object.fromEntries(
    [['احجز لي موعد مع الطبيب بكرة', 'ar'], ['call Ahmed', 'en-US']].map(([words, locale]) => [
      `"${words}", and the library is searched and nothing found: no tick`,
      async () => {
        const page = await ends(words, { answer: decided({ act: 'find', say: '', query: 'Ahmed' }), locale });
        await page.waitForTimeout(500);
        check((await mark(page)) === 'failed', `its line is ${await mark(page)}`);
        await page.close();
      },
    ]),
  ),
};

for (const [words, locale] of [
  ['send this file to Ahmed by email', 'en-US'], ['open the last file', 'en-US'], ['put the files back as they were', 'en-US'], ['tidy my downloads by type', 'en-US'],
  ['أرسل هذا الملف لأحمد بالإيميل', 'ar'], ['افتح آخر ملف', 'ar'], ['رجع الملفات مثل ما كانت', 'ar'], ['رتب التنزيلات حسب النوع', 'ar'],
  // Asked of a thing on the page, and ZOOD itself turned dark, English or blue (the computer extra judge, 2027-01-01).
  ['خل العنوان أسود', 'ar'], ['خل العنوان بالإنجليزي', 'ar'], ['make the amount black', 'en-US'], ['كبر اسم العميل', 'ar'],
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

// ZOOD as the program for PDFs, in wordings that got only words, or turned the chosen file (the third judge, 2027-01-01).
for (const words of ['خل زود يفتح البي دي اف', 'خل ملفات بي دي اف تنفتح عند زود'])
  cases[`«${words}»: the setting for it opens, and no tool runs`] = async () => {
    const page = await openIsland(browser, base, { files: ['/docs/عقد.pdf'], answers: { ask_command: { ran: true } } }, { locale: 'ar' });
    await type(page, words);
    await page.waitForTimeout(2500);
    const asked = (await called(page, 'ask_command')).map((one) => (one.step ?? one.args?.step)?.setting).join();
    check(asked === 'defaultApp', `asked for: ${asked || 'nothing'}`);
    check((await called(page, 'ask_step_tool')).length === 0, 'a tool ran');
    await page.close();
  };

// Whatever resets, deletes or clears says exactly what it will do and waits for a yes.
for (const [words, what, locale] of [
  ['keep 5 versions', /last 5 earlier versions of each file.*deleted/s, 'en-US'], ['احفظ 5 نسخ', /آخر 5 نسخ.*تُحذف/s, 'ar'],
  ['show 10 recent files', /last 10 files.*drop off/s, 'en-US'],
])
  for (const yes of [false, true])
    cases[`"${words}": said first, and ${yes ? 'done after a yes' : 'not done at Stop'}`] = async () => {
      const page = await openIsland(browser, base, { answers: { ask_command: { ran: true } } }, { locale });
      await page.evaluate(() => {
        localStorage.setItem('zood.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('zood.settings') ?? '{}'), versions: 20, recentLimit: 50 }));
        globalThis.dispatchEvent(new globalThis.StorageEvent('storage', { key: 'zood.settings' }));
      });
      await type(page, words);
      await page.locator('.ask-guide-card .ask-do').waitFor();
      check(what.test(await card(page)), `not said: ${(await card(page)).replace(/\n+/g, ' | ')}`);
      check((await called(page, 'ask_command')).length === 0, 'done before the yes');
      await page.locator(yes ? '.ask-guide-card .ask-do' : '.ask-guide-card .ask-cancel').click();
      await page.waitForTimeout(yes ? 1500 : 700);
      check((await called(page, 'ask_command')).length === (yes ? 1 : 0), `the setting was changed ${(await called(page, 'ask_command')).length} times`);
      await page.close();
    };
for (const yes of [false, true])
  cases[`"flatten the form" in ZOOD PDF: what it does is said first, and ${yes ? 'done after a yes' : 'not done at Stop'}`] = async () => {
    const book = { entries: [{ id: 'flatten', label: 'Flatten form', menu: 'Edit', enabled: true }] };
    const page = await openIsland(browser, base, { ours: true, answers: { ask_book: book, ask_command: { ran: true } } }, { locale: 'en-US' });
    await type(page, 'flatten the form');
    await page.locator('.ask-guide-card .ask-do').waitFor();
    check(/part of the page.*no longer be edited/s.test(await card(page)), `not said: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    check((await called(page, 'ask_command')).length === 0, 'done before the yes');
    await page.locator(yes ? '.ask-guide-card .ask-do' : '.ask-guide-card .ask-cancel').click();
    await page.waitForTimeout(1200);
    check((await called(page, 'ask_command')).length === (yes ? 1 : 0), 'the yes was not kept to');
    await page.close();
  };
for (const [words, what, locale] of [
  ['reset all settings', /Nothing.*Every setting on these pages/s, 'en-US'], ['رجع الاعدادات', /ما تغيّر شيء.*كل إعدادات هذه الصفحات/s, 'ar'],
  ['fewer undo steps', /Nothing has changed yet/, 'en-US'], ['غيّر حجم الأيقونات', /ما تغيّر شيء بعد/, 'ar'], ['put all settings back', /Nothing.*Every setting on these pages/s, 'en-US'],
  ['clear recent files', /Nothing.*Empties the list/s, 'en-US'], ['delete chat history', /Nothing.*Every conversation/s, 'en-US'],
])
  cases[`"${words}": only shown, said that nothing is done yet, and no tick`] = async () => {
    const page = await openIsland(browser, base, { answers: { ask_command: { ran: true } } }, { locale });
    await type(page, words);
    await page.waitForFunction(() => /is-(?:done|failed|answered)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-text, .ask-say, .ask-draft'));
    await page.waitForTimeout(1500);
    const asked = await called(page, 'ask_command');
    check(asked.every((one) => (one.step ?? one.args?.step)?.value === null), `a value was sent: ${JSON.stringify(asked)}`);
    check(what.test(await card(page)), `not said: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    await page.close();
  };

// A file turned into another kind, said in Arabic: «بي دي اف» was read as words of the "default app" setting, which
// opened instead (the third judge, 2027-01-01), and «وورد من البي دي اف» made a PDF. The tool named
// runs, without asking the model which; asked how, it is answered.
for (const [words, file, tool] of [
  ['ابي احول ملف وورد الى بي دي اف', '/docs/عقد.docx', 'topdf'], ['عندي ملف وورد أبيه بي دي اف', '/docs/عقد.docx', 'topdf'],
  ['سو لي وورد من هذا البي دي اف', '/docs/عقد.pdf', 'word'],
  // «شيل الباسورد» put a password on, and «حط الملفين مع بعض» changed the tab bar (every tool asked for, 2027-01-01).
  ['شيل الباسورد من الملف', '/docs/عقد.pdf', 'unlock'], ['خل الملف أصغر', '/docs/عقد.pdf', 'compress'], ['ممكن تضغط الملف؟', '/docs/عقد.pdf', 'compress'], ['كيف أحول ملف وورد إلى بي دي اف', '/docs/عقد.docx', null],
])
  cases[`«${words}»: ${tool ? `${tool} runs` : 'is answered'}, and no setting opens`] = async () => {
    const page = await openIsland(browser, base, { files: [file], answers: { ask_command: { ran: true } } }, { locale: 'ar' });
    await type(page, words);
    await reply(page, '-plan', plan([{ words, kind: 'do' }]));
    if (!tool) await reply(page, '-answer', 'اختر الملف ثم تحويل إلى PDF.');
    await page.waitForTimeout(1000);
    const ran = (await called(page, 'ask_step_tool')).map((one) => one.tool).join();
    check(ran === (tool ?? ''), `ran: ${ran || 'nothing'}`);
    check((await called(page, 'ask_command')).length === 0, 'a setting was opened');
    await page.close();
  };

// Told not to do what it does by itself: the setting is turned off, or what is still on is said. "Okay, I won't do
// that" was the answer to each, with nothing changed (the tester, 2026-12-31).
for (const [words, setting, value, truth, end, locale] of [
  ['do not listen to my microphone', 'askOn', null, /Nothing has changed yet: ZOOD can still use the microphone/, 'answered', 'en-US'],
  ['لا تسمع المايك', 'askOn', null, /ما تغيّر شيء بعد/, 'answered', 'ar'],
  ["don't look at my screen, it is private", 'askScreen', 'off', /Let it see the screen: Off/, 'done', 'en-US'],
  ['لا تشوف شاشتي', 'askScreen', 'off', /تم\./, 'done', 'ar'],
  ["don't check for updates", 'checkUpdates', 'off', /Off/, 'done', 'en-US'],
  ["don't save my chats", 'keepChats', 'off', /Off\..*Request history/s, 'done', 'en-US'],
  ['لا تسلم علي', 'greeting', 'off', /تم\./, 'done', 'ar'],
])
  cases[`"${words}": told not to, and it says what is so`] = async () => {
    const page = await openIsland(browser, base, { answers: { ask_command: { ran: true } } }, { locale });
    await type(page, words);
    await page.waitForFunction(() => /is-(?:done|failed|answered)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-text, .ask-say, .ask-draft'));
    await page.waitForTimeout(700);
    const steps = (await called(page, 'ask_command')).map((one) => one.step ?? one.args?.step);
    check(steps.length === 1 && steps[0].setting === setting && steps[0].value === value, `asked of the app: ${JSON.stringify(steps)}`);
    check(truth.test(await card(page)), `not said: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    check((await mark(page)) === end, `its line is ${await mark(page)}`);
    await page.close();
  };
for (const [words, locale, truth] of [["don't delete page 3", 'en-US', /Nothing was done, and no setting was changed/], ['لا تحذف الصفحة ٣', 'ar', /ما سويت شيء/]])
  cases[`"${words}": told not to, nothing is done and it says so`] = async () => {
    const page = await openIsland(browser, base, {}, { locale });
    await type(page, words);
    await page.waitForTimeout(1200);
    check((await called(page, 'ask_command')).length === 0, 'something was asked of the app');
    check(truth.test(await card(page)), `not said: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    check(!(await page.locator('.ask-steps > li.is-done').count()), 'ticked');
    await page.close();
  };

// "Let it see the screen" off: nothing was looked at, so no reply is written, and it says which switch that is.
cases['a double tap with the screen switched off: nothing is written, and it says why'] = async () => {
  const page = await openIsland(browser, base, { storage: { 'warraq.ask': { screen: false } }, answers: { ask_moment: { files: [], screen: false, readable: false, app: '', title: '', ours: false }, ask_window_png: null } });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false, app: '', title: '' }));
  await page.waitForFunction(() => globalThis.document.body.textContent.includes('did not look at your window'), null, { timeout: 8000 });
  check((await called(page, 'ask_paste')).length === 0, 'something was pasted');
  check(await page.evaluate(() => globalThis.__pending().length === 0), 'a model was asked');
  await page.close();
};

// The question answered with the keys: "yes" or «نعم», typed or said, goes on with what was asked; anything else
// lets go of it. Before, the "yes" became a request about nothing and what was asked was lost (the tester, 2026-12-31).
const tapped = async (page, words) => page.waitForTimeout(900).then(() => called(page, 'ask_command')).then((all) => ({ words, all: all.map((one) => one.step ?? one.args?.step) }));
for (const [words, answer, how, done, locale] of [
  ['stop keeping versions', 'yes', 'typed', /"versions","value":"0"/, 'en-US'], ['stop keeping versions', 'Yes.', 'said', /"versions","value":"0"/, 'en-US'],
  ['خطوات التراجع 50', 'نعم.', 'said', /"undoSteps","value":"50"/, 'ar'], ['خطوات التراجع 50', 'ايه', 'typed', /"undoSteps","value":"50"/, 'ar'],
  ['close the file', 'yes please', 'said', /"id":"close"/, 'en-US'], ['stop keeping versions', 'نعم', 'typed', /"versions","value":"0"/, 'en-US'],
  ['stop keeping versions', 'no', 'typed', null, 'en-US'], ['خطوات التراجع 50', 'لا', 'said', null, 'ar'],
  ['stop keeping versions', 'turn on dark mode', 'typed', /^\[\{[^{]*"theme","value":"dark"[^{]*\}\]$/, 'en-US'],
])
  cases[`"Should I do it?" of "${words}": "${answer}" ${how} ${done ? (/dark/.test(answer) ? 'is a request of its own' : 'does it, once') : 'does nothing'}`] = async () => {
    const book = { entries: [{ id: 'close', label: 'Close', menu: 'File', enabled: true }] };
    const page = await openIsland(browser, base, { ours: true, words: answer, storage: { 'zood.settings': { versions: 20, undoSteps: 200 } }, answers: { ask_book: book, ask_command: { ran: true } } }, { locale });
    await page.evaluate(() => {
      localStorage.setItem('zood.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('zood.settings') ?? '{}'), versions: 20, undoSteps: 200 }));
      globalThis.dispatchEvent(new globalThis.StorageEvent('storage', { key: 'zood.settings' }));
    });
    await type(page, words);
    await page.locator('.ask-guide-card .ask-do').waitFor();
    if (how === 'said') await say(page);
    else await type(page, answer);
    const { all } = await tapped(page, words);
    const did = JSON.stringify(all);
    check(done ? all.length === 1 && done.test(did) : all.length === 0, `did ${did}: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    if (how === 'said') {
      const [heard] = await called(page, 'ask_transcribe');
      check(heard?.langs?.includes('ar'), `heard in ${JSON.stringify(heard?.langs)}`);
    }
    await page.close();
  };
// Near a yes and not one: the question stays as it was, nothing is done, and a yes after it still counts.
for (const near of ['why not?', 'sure?', 'open it', 'افتحه', 'أي؟'])
  cases[`"Should I do it?", then "${near}": not a yes, the question stays`] = async () => {
    const page = await openIsland(browser, base, { ours: true, storage: { 'zood.settings': { versions: 20 } }, answers: { ask_command: { ran: true } } }, { locale: 'en-US' });
    await page.evaluate(() => {
      localStorage.setItem('zood.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('zood.settings') ?? '{}'), versions: 20 }));
      globalThis.dispatchEvent(new globalThis.StorageEvent('storage', { key: 'zood.settings' }));
    });
    await type(page, 'only keep 5 versions of my files');
    await page.locator('.ask-guide-card .ask-do').waitFor();
    await type(page, near);
    await page.waitForTimeout(900);
    check((await called(page, 'ask_command')).length === 0, 'it was done');
    check(await page.locator('.ask-guide-card .ask-do').isVisible(), `the question is gone: ${(await card(page)).replace(/\n+/g, ' | ')}`);
    await type(page, 'yes');
    await page.waitForTimeout(900);
    check((await called(page, 'ask_command')).length === 1, 'a yes after it did not do it');
    await page.close();
  };
for (const [name, act] of [['Esc', (page) => page.keyboard.press('Escape')], ['a hold too short to hear', async (page) => { await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false })); await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 0.1, short: true })); }]])
  cases[`"Should I do it?", then ${name}: nothing is done`] = async () => {
    const page = await openIsland(browser, base, { ours: true, answers: { ask_command: { ran: true } } }, { locale: 'en-US' });
    await type(page, 'stop keeping versions');
    await page.locator('.ask-guide-card .ask-do, .ask-say').first().waitFor();
    const before = (await called(page, 'ask_command')).length;
    await act(page);
    await page.waitForTimeout(900);
    check((await called(page, 'ask_command')).length === before, 'it was done');
    if (name === 'Esc') {
      await type(page, 'yes');
      await page.waitForTimeout(900);
      check((await called(page, 'ask_command')).length === before, 'a yes after Esc did it');
    }
    await page.close();
  };

// How big a file is, is read from the file: the lighter model said "yes, it is under 5 MB" of one nobody had measured
// (the computer extra judge, 2027-01-01). No model is asked, and nothing is ticked.
const MB = 1024 * 1024;
const big = { files: ['/docs/Contract.pdf'], sizes: { 'Contract.pdf': Math.round(7.3 * MB) } };
const open = (document) => ({ files: [], ours: true, answers: { ask_document: document, ask_book: { entries: [] } } });
for (const [words, scenario, locale, truth, name] of [
  ['is this pdf under 5 MB?', big, 'en-US', /No\. Contract\.pdf is 7\.3 MB/],
  ['هل حجم الملف أقل من ٥ ميجا؟', big, 'ar', /لا\. حجم Contract\.pdf هو 7\.3 MB/],
  ['how big is this file', big, 'en-US', /Contract\.pdf is 7\.3 MB/],
  ['كم حجم الملف', big, 'ar', /حجم Contract\.pdf هو 7\.3 MB/],
  ['is this pdf under 5 MB?', open({ name: 'Lease.pdf', bytes: 2 * MB }), 'en-US', /Yes\. Lease\.pdf is 2\.0 MB/, 'open in ZOOD PDF'],
  ['هل حجم الملف أقل من ٥ ميجا؟', open({ name: 'Lease.pdf', bytes: 2 * MB }), 'ar', /نعم\. حجم Lease\.pdf هو 2\.0 MB/, 'open in ZOOD PDF'],
  ['is this pdf under 5 MB?', open(null), 'en-US', /No file is selected/, 'nothing open in ZOOD PDF'],
  ['is this pdf under 5 MB?', { files: [], ours: true, refuses: { ask_document: 'E_ASK: ZOOD PDF did not answer' } }, 'en-US', /could not read the size of the open file/, 'ZOOD PDF does not answer'],
  ['is this pdf under 5 MB?', { files: [] }, 'en-US', /No file is selected/, 'none chosen'],
  ['هل حجم الملف أقل من ٥ ميجا؟', { files: [] }, 'ar', /لم يُحدَّد أي ملف/, 'none chosen'],
  // Given the size, the lighter model still said "yes, 7.4 is under 2": ZOOD compares them (the same judge).
  ['does the contract exceed 5 MB?', big, 'en-US', /Contract\.pdf is 7\.3 MB\. That is more than 5 MB/],
  ['هل حجم العقد اقل من ٢ ميجا؟', big, 'ar', /حجم Contract\.pdf هو 7\.3 MB\. وهذا أكثر من 2 MB/],
  ['هل يتعدى الملف ٢٠ ميجابايت؟', big, 'ar', /وهذا أقل من 20 MB/],
  ['is it small enough to email?', big, 'en-US', /Contract\.pdf is 7\.3 MB\. Many email services/],
  ['الملف كبير على الإيميل؟', big, 'ar', /7\.3 MB.*خدمات بريد/],
  ['is this pdf under 5 MB?', { files: ['/docs/Gone.pdf'] }, 'en-US', /could not read the size of Gone\.pdf/, 'it has gone'],
])
  cases[`"${words}"${name ? `, ${name}` : ''}: answered from the file`] = async () => {
    const page = await openIsland(browser, base, scenario, { locale });
    await type(page, words);
    await page.waitForTimeout(1200);
    const shown = (await card(page)).replace(/\n+/g, ' | ');
    check((await called(page, 'ask_think')).length === 0, `a model was asked: ${shown}`);
    check(truth.test(shown), `not said: ${shown}`);
    check(!(await ticked(page)), 'ticked');
    await page.close();
  };
// With a dot in it the request is read by the planner first; the size is still no model's to say.
for (const [words, truth] of [['is Contract.pdf under 5 MB?', /No\. Contract\.pdf is 7\.3 MB/], ['is Budget.pdf under 5 MB?', /Budget\.pdf is not selected/]])
  cases[`"${words}": the planner reads it, and the answer is from the file`] = async () => {
    const page = await openIsland(browser, base, big, { locale: 'en-US' });
    await type(page, words);
    await reply(page, '-plan', plan([{ words, kind: 'answer' }]));
    await page.waitForTimeout(900);
    const shown = (await card(page)).replace(/\n+/g, ' | ');
    check((await called(page, 'ask_think')).length === 1, `a model was asked for the answer: ${shown}`);
    check(truth.test(shown), `not said: ${shown}`);
    await page.close();
  };
// To be done, with a size only named in it: never answered with how big the file is (the same judge's second list).
for (const [words, locale] of [['can you email this 5 MB file to Sara?', 'en-US'], ['هل السياسة تمنع المرفقات فوق ١٠ ميجا؟', 'ar'], ['does this invoice bill us for 500 MB?', 'en-US']])
  cases[`"${words}": not answered with the file's size`] = async () => {
    const page = await openIsland(browser, base, big, { locale });
    await type(page, words);
    await page.waitForTimeout(900);
    const shown = (await card(page)).replace(/\n+/g, ' | ');
    check(!/7\.3 MB/.test(shown), `answered with the size: ${shown}`);
    await page.close();
  };
cases['two things in one message, the first a size: it is read from the file, and the second is done'] = async () => {
  const page = await openIsland(browser, base, { ...big, answers: { ask_command: { ran: true } } }, { locale: 'en-US' });
  await type(page, 'is this pdf under 5 MB? and then compress this pdf');
  await reply(page, '-plan', plan([{ words: 'is this pdf under 5 MB?', kind: 'answer' }, { words: 'compress this pdf', kind: 'do' }]));
  await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'ask_step_tool'), null, { timeout: 8000 });
  await page.evaluate(() => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: [{ name: 'Smaller.pdf', path: '/docs/Smaller.pdf' }], failed: 0, closed: false }));
  await page.waitForFunction(() => globalThis.document.querySelectorAll('.ask-steps > li.is-done, .ask-steps > li.is-answered').length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const shown = (await card(page)).replace(/\n+/g, ' | ');
  check((await called(page, 'ask_think')).length === 1, `a model was asked for the size: ${shown}`);
  check(shown.includes('Contract.pdf is 7.3 MB'), `not said: ${shown}`);
  check((await kept(page)).includes('Contract.pdf is 7.3 MB'), 'not in History');
  await page.close();
};
// What a chosen file says, when nobody has opened it: the lighter model was told its name alone and made up a
// "partnership agreement" that "ends on January 1, 2027" (the break-test, 2027-01-01). No model is asked.
const many = { files: ['/docs/Contract.pdf', '/docs/Lease.pdf'] };
for (const [words, scenario, locale, truth] of [
  ['what is this contract about?', big, 'en-US', /I have not read Contract\.pdf.*ZOOD PDF and choose AI/],
  ['when does this contract end?', big, 'en-US', /I have not read Contract\.pdf/],
  ['does this invoice bill us for 500 MB?', big, 'en-US', /I have not read Contract\.pdf/],
  ['summarize this file', big, 'en-US', /I have not read Contract\.pdf/],
  ['what is the due date?', big, 'en-US', /I have not read Contract\.pdf/],
  ['write a reply to this letter', big, 'en-US', /I have not read Contract\.pdf/],
  ['what is this document about?', { files: ['/docs/Plan.docx'] }, 'en-US', /I have not read Plan\.docx.*on your screen/],
  ['summarize these files', many, 'en-US', /I have not read the 2 files/],
  ['is there a termination clause?', big, 'en-US', /I have not read Contract\.pdf/],
  ['how long is the warranty?', big, 'en-US', /I have not read Contract\.pdf/],
  ['write an email to Sara summarizing this contract', big, 'en-US', /I have not read Contract\.pdf/],
  ['هل فيه شرط جزائي؟', big, 'ar', /لم أقرأ Contract\.pdf/],
  ['وش اسم المورد؟', big, 'ar', /لم أقرأ Contract\.pdf/],
  ['وش يقول العقد عن الإلغاء؟', big, 'ar', /لم أقرأ Contract\.pdf/],
  ['كم مبلغ العقد؟', big, 'ar', /لم أقرأ Contract\.pdf/],
  ['لخص هذا الملف', big, 'ar', /لم أقرأ Contract\.pdf/],
  ['هل السياسة تمنع المرفقات فوق ١٠ ميجا؟', big, 'ar', /لم أقرأ Contract\.pdf/],
])
  cases[`"${words}" of a file that is only chosen: said that it is not read`] = async () => {
    const page = await openIsland(browser, base, scenario, { locale });
    await type(page, words);
    await page.waitForTimeout(1200);
    const shown = (await card(page)).replace(/\n+/g, ' | ');
    check((await called(page, 'ask_think')).length === 0, `a model was asked: ${shown}`);
    check(truth.test(shown), `not said: ${shown}`);
    check(!(await ticked(page)), 'ticked');
    await page.close();
  };
cases['"when does it end?" after that: still of the file that is not read'] = async () => {
  const page = await openIsland(browser, base, big, { locale: 'en-US' });
  await type(page, 'what is this contract about?');
  await page.waitForTimeout(900);
  await type(page, 'when does it end?');
  await page.waitForTimeout(900);
  const shown = (await card(page)).replace(/\n+/g, ' | ');
  check((await called(page, 'ask_think')).length === 0, `a model was asked: ${shown}`);
  check(/I have not read Contract\.pdf/.test(shown), `not said: ${shown}`);
  await page.close();
};
for (const [words, locale, planned] of [['how do I write a contract?', 'en-US', true], ['what is the capital of Saudi Arabia?', 'en-US', false], ['كيف أكتب عقد إيجار؟', 'ar', true]])
  cases[`"${words}" with a file chosen: a model answers it`] = async () => {
    const page = await openIsland(browser, base, big, { locale });
    await type(page, words);
    if (planned) await reply(page, '-plan', plan([{ words, kind: 'answer' }]));
    await thinks(page, '-answer');
    check(!/have not read|لم أقرأ/.test(await card(page)), 'said that the file is not read');
    await page.close();
  };
// Other words for it will always be missed: under every answer a model writes beside a chosen file stands that it was not read.
for (const [words, locale, answer, truth] of [
  ['what is the capital of Saudi Arabia?', 'en-US', 'The capital of Saudi Arabia is Riyadh.', /I have not read Contract\.pdf: this is not from what it says/],
  ['وش عاصمة السعودية؟', 'ar', 'عاصمة السعودية هي الرياض.', /لم أقرأ Contract\.pdf، فهذا الجواب ليس مما كُتب فيه/],
])
  cases[`"${words}" with a file chosen: the answer says that the file was not read for it`] = async () => {
    const page = await ends(words, { kind: 'answer', planned: false, answer, locale, scenario: big });
    const note = await page.locator('.ask-step-note').innerText();
    check(truth.test(note), `beside it: ${note}`);
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    await page.close();
  };
// The same with nothing chosen and the contract open in front: taken for questions about the world, they were answered
// "No, you cannot cancel the contract early" with the window unread (the judge, 2027-01-01).
const lease = { files: [], window: { app: 'Word', title: 'Lease.docx', lines: ['Lease contract', 'The monthly rent is 4200 riyals.', 'The tenant may leave after 60 days of notice.'] } };
for (const [words, planned, locale] of [
  ['how much is the rent?', false, 'en-US'],
  ['can I cancel the contract early?', false, 'en-US'],
  ['is there a termination clause?', false, 'en-US'],
  ['وش اسم المستأجر؟', false, 'ar'],
  ['كم مبلغ العقد؟', false, 'ar'],
])
  cases[`"${words}" with a contract open in front: the window is read for it`] = async () => {
    const page = await openIsland(browser, base, lease, { locale });
    await type(page, words);
    if (planned) await reply(page, '-plan', plan([{ words, kind: 'answer' }]));
    await page.waitForFunction(() => globalThis.__pending().some((id) => id.includes('-answer') || id.includes('-plan')), null, { timeout: 60_000 });
    if ((await page.evaluate(() => globalThis.__pending())).some((id) => id.includes('-plan'))) {
      await reply(page, '-plan', plan([{ words, kind: 'answer' }]));
      await page.waitForFunction(() => globalThis.__pending().some((id) => id.includes('-answer')), null, { timeout: 60_000 });
    }
    const turn = (await asked(page, '-answer')).messages.at(-1).content;
    check(/monthly rent is 4200/.test(turn), `told: ${turn.slice(-500)}`);
    await reply(page, '-answer', locale === 'ar' ? 'الإيجار 4200 ريال في الشهر.' : 'The rent is 4200 riyals a month.');
    await page.waitForFunction(() => /is-answered/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? ''), null, { timeout: 8000 });
    const note = await page.locator('.ask-step-note').innerText();
    check(/shows on your screen, not from every page|يظهر على شاشتك فقط/.test(note), `beside it: ${note}`);
    await page.close();
  };
// No list of wordings is whole. Where such a question is answered as the world's with a lease in front, ZOOD says that it did
// not look: "who keeps the deposit?" and "are pets allowed?" were answered against what the page says (the judge, 2027-01-01, K62).
for (const [words, locale, window, line] of [
  ['what percentage do I keep?', 'en-US', lease.window, true],
  ['how do I cancel?', 'en-US', lease.window, true],
  ['هل يسمحون بالحيوانات؟', 'ar', lease.window, true],
  ['what is the capital of France?', 'en-US', lease.window, false],
  ['tell me a joke', 'en-US', lease.window, false],
  ['what percentage do I keep?', 'en-US', { app: 'Finder', title: 'Downloads', lines: ['Contract.pdf'] }, false],
])
  cases[`"${words}" over ${window.app}: ${line ? 'it is said that the screen was not looked at' : 'nothing is said of the screen'}`] = async () => {
    const page = await openIsland(browser, base, { files: [], window }, { locale });
    await type(page, words);
    await page.waitForFunction(() => globalThis.__pending().some((id) => id.includes('-answer')), null, { timeout: 60_000 });
    await reply(page, '-answer', locale === 'ar' ? 'نعم، يسمحون بها في أغلب الأماكن.' : 'You keep about half of it in most cases.');
    await page.waitForFunction(() => !globalThis.__pending().length && /about half|أغلب الأماكن/.test(globalThis.document.body.innerText), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const shown = await card(page);
    check(/did not look at your screen|لم أنظر إلى شاشتك/.test(shown) === line, `on the card: ${shown}`);
    await page.close();
  };
cases['"how much is the rent?" with nothing chosen and nothing in front: said that there is no paper to see'] = async () => {
  const page = await openIsland(browser, base, { files: [] }, { locale: 'en-US' });
  await type(page, 'how much is the rent?');
  await page.waitForTimeout(1500);
  check(/can't see the paper you mean/.test(await card(page)), `not said: ${await card(page)}`);
  check((await called(page, 'ask_think')).length === 0, 'a model was asked');
  await page.close();
};
cases['an answer with no file chosen says nothing of one'] = async () => {
  const page = await ends('what is the capital of Saudi Arabia?', { kind: 'answer', planned: false, answer: 'The capital of Saudi Arabia is Riyadh.', scenario: { files: [] } });
  check(!/have not read/.test(await card(page)), 'it says that a file was not read');
  await page.close();
};
cases['a summary of a chosen file and then a smaller copy: the first is said not to be read, the second is done'] = async () => {
  const page = await openIsland(browser, base, big, { locale: 'en-US' });
  await type(page, 'summarize this file and then compress it');
  await reply(page, '-plan', plan([{ words: 'summarize this file', kind: 'answer' }, { words: 'compress it', kind: 'do' }]));
  await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'ask_step_tool'), null, { timeout: 8000 });
  await page.evaluate(() => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: [{ name: 'Smaller.pdf', path: '/docs/Smaller.pdf' }], failed: 0, closed: false }));
  await page.waitForFunction(() => /have not read/.test(globalThis.document.querySelector('.ask-island')?.textContent ?? ''), null, { timeout: 8000 });
  check((await called(page, 'ask_think')).length === 1, 'a model was asked for the summary');
  check((await page.locator('.ask-steps > li.is-done').count()) === 1, 'the smaller copy is not ticked');
  await page.close();
};
for (const [words, locale] of [['is this file a bit heavy, or is it over 5 MB or under 10 MB?', 'en-US'], ['هل الملف فوق ٥ ميجا أو تحت ١٠ ميجا؟', 'ar']])
  cases[`"${words}": the model is told the size`] = async () => {
    const page = await openIsland(browser, base, big, { locale });
    await type(page, words);
    await reply(page, '-plan', plan([{ words, kind: 'answer' }]));
    await thinks(page, '-answer');
    const asked = JSON.stringify((await called(page, 'ask_think')).at(-1));
    check(asked.includes('Contract.pdf (7.3 MB'), `told: ${asked.slice(-600)}`);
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
