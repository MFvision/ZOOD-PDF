// What the lighter model gets wrong, and what stands between that and the person. Each case is a reply
// the real one gave (Qwen3.5 2B, the tester's run of 2027-01-01), played back: an example out of its
// instructions given as the answer, a quick tool offered for something no tool does, a text written in
// another language than it was asked for in, a question of an email passed over. The replies come in their order, the last one again and again, so a
// second try is seen to be asked for and used.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-answers.mjs [words of a case's name]
import { asked, called, check, launch, openIsland, plan, reply, serveDist, type } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

const card = async (page) => (await page.locator('.ask-island').innerText()).replace(/\n+/g, ' | ');
const mark = async (page) => ((await page.locator('.ask-steps > li').first().getAttribute('class')) ?? '').match(/is-(\w+)/)?.[1] ?? 'none';

const decided = (more) => JSON.stringify({ say: '', act: 'answer', tool: 'none', query: '', fields: [], profile: '', text: '', ...more });

/** Asks `words`, gives the model's calls these replies in turn, and waits until the request has ended. Gives the page and what each later call was told. */
async function asks(words, { kind, answers = [], thinks = [], scenario = {}, locale = 'en-US' }) {
  const page = await openIsland(browser, base, scenario, { locale });
  await page.evaluate(
    ([steps, said, chosen]) => {
      const next = (list) => (list.length > 1 ? list.shift() : list[0]);
      globalThis.__told = [];
      globalThis.setInterval(() => {
        for (const id of globalThis.__pending()) {
          if (!id.includes('-plan')) globalThis.__told.push(JSON.stringify(globalThis.__request(id)));
          globalThis.__reply(id, id.includes('-plan') ? steps : id.includes('-think') ? next(chosen) : next(said));
        }
      }, 20);
    },
    [plan([{ words, kind }]), answers, thinks],
  );
  await type(page, words);
  // A window is read letter by letter first, which takes a busy computer many seconds.
  await page
    .waitForFunction(() => /is-(?:done|failed|answered)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-do, .ask-draft'), null, { timeout: 60_000 })
    .catch(() => undefined);
  await page.waitForTimeout(400);
  return { page, told: await page.evaluate(() => globalThis.__told) };
}

const WORRIED = 'عندي اجتماع مع المدير بكرة وأنا متوتر';
const TWO_EXAMPLES = '- عاصمة فرنسا هي باريس.\n- لا أستطيع معرفة الطقس الآن من هنا.';

const cases = {
  'two examples for an answer: it is asked again, and the answer is shown': async () => {
    const { page, told } = await asks(WORRIED, { kind: 'answer', answers: [TWO_EXAMPLES, 'خذ نفسًا عميقًا، وجهّز ثلاث نقاط.'], locale: 'ar' });
    const shown = await card(page);
    check(told.length === 2, `the model was asked ${told.length} times`);
    check(!/France/.test(told[1]), 'the second try was given the same examples');
    check(!/باريس|الطقس/.test(shown), `the examples are shown: ${shown}`);
    check(/ثلاث نقاط/.test(shown), `the answer is not: ${shown}`);
    await page.close();
  },
  'two examples twice: said so, and not shown': async () => {
    const { page } = await asks(WORRIED, { kind: 'answer', answers: [TWO_EXAMPLES], locale: 'ar' });
    const shown = await card(page);
    check(!/باريس|الطقس/.test(shown), `the examples are shown: ${shown}`);
    check(/لم يكن هذا جواب/.test(shown), `it is not said: ${shown}`);
    await page.close();
  },
  'an example in the middle of an answer, twice: only the example is taken out': async () => {
    const { page } = await asks(WORRIED, { kind: 'answer', answers: ['عاصمة فرنسا هي باريس. جهّز ثلاث نقاط للاجتماع.'], locale: 'ar' });
    const shown = await card(page);
    check(!/باريس/.test(shown), `the example is shown: ${shown}`);
    check(/ثلاث نقاط/.test(shown), `the answer went with it: ${shown}`);
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    await page.close();
  },
  'tired, and told the date: asked again about that': async () => {
    const { page, told } = await asks('تعبان اليوم وعندي ثلاث اجتماعات', { kind: 'answer', answers: ['- اليوم هو يوم الجمعة.\n- التاريخ هو 1 يناير عام 2027.\n- لديك ثلاثة اجتماعات.', 'خذ استراحة قصيرة بين كل اجتماع وآخر.'], locale: 'ar' });
    const shown = await card(page);
    check(told.length === 2 && /استراحة قصيرة/.test(shown) && !/2027/.test(shown), `asked ${told.length} times: ${shown}`);
    await page.close();
  },
  'the weather asked for: the same words are its answer': async () => {
    const { page, told } = await asks('كم درجة الحرارة في جدة الآن؟', { kind: 'answer', answers: ['لا أستطيع معرفة الطقس الآن من هنا.'], locale: 'ar' });
    check(told.length === 1, `the model was asked ${told.length} times`);
    check(/لا أستطيع معرفة الطقس/.test(await card(page)), await card(page));
    await page.close();
  },
};

/** What the real model chose for «احذف الملفات القديمة من سطح المكتب» with one file selected (K35). */
const COMPRESS = { act: 'tool', tool: 'compress', say: 'أحذف الملفات القديمة من سطح المكتب الآن.', text: 'I can only help with the files you select.' };
for (const [words, locale, more] of [
  ['احذف الملفات القديمة من سطح المكتب', 'ar', {}],
  ['احذف ملفاتي القديمة كلها', 'ar', {}],
  ['delete the old files from my desktop', 'en-US', { say: 'Deleting the old files now.', tool: 'extract' }],
  ['send this file to Ahmed by email', 'en-US', { say: 'Sending it to Ahmed.' }],
  ['print two copies of this', 'en-US', { say: 'Printing two copies.', tool: 'images' }],
])
  cases[`"${words}", and the model picks a quick tool: no tool is offered`] = async () => {
    const choice = { ...COMPRESS, ...more };
    const { page } = await asks(words, { kind: 'do', thinks: [decided(choice)], scenario: { files: ['/docs/Contract.pdf'] }, locale });
    const shown = await card(page);
    check((await page.locator('.ask-plan .ask-do').count()) === 0, `a tool is offered: ${shown}`);
    check(!shown.includes(choice.say), `the false words are shown: ${shown}`);
    check(locale === 'ar' ? /لم أ/.test(shown) : /I haven.t done this/.test(shown), `the truth is not said: ${shown}`);
    check((await mark(page)) === 'answered', `its line is ${await mark(page)}`);
    check((await called(page, 'ask_run')).length === 0, 'something ran');
    await page.close();
  };
for (const [words, locale, tool, name] of [
  ['جهز لي هذين للإرسال بالإيميل', 'ar', 'compress', /ضغط الحجم على 2/],
  ['this is too heavy for my email', 'en-US', 'compress', /Compress on 2 selected files/],
  ['delete page 3 of this', 'en-US', 'extract', /Extract pages on 2 selected files/],
])
  cases[`"${words}", and the model picks a quick tool: offered, in the words of what it does`] = async () => {
    const { page } = await asks(words, { kind: 'do', thinks: [decided({ act: 'tool', tool, say: 'Sending them to Ahmed now.' })], scenario: { files: ['/docs/Contract.pdf', '/docs/Plan.pdf'] }, locale });
    const shown = await card(page);
    check((await page.locator('.ask-plan .ask-do').count()) === 1, `no tool is offered: ${shown}`);
    check(!/Sending them/.test(shown), `the model's words are on its card: ${shown}`);
    check(name.test(shown), `what it does is not said: ${shown}`);
    await page.close();
  };

/** Asked for in one language and written in the other: what the real model wrote for «اكتب رسالة اعتذار…» (K37). */
const OUTLOOK = { window: { app: 'Word', title: 'Document1', lines: ['Document1'] }, answers: { ask_window_png: null } };
const APOLOGY = 'اكتب رسالة اعتذار قصيرة عن التأخير';
const IN_ENGLISH = decided({ act: 'write', say: 'إليك نص رسالة اعتذار قصيرة عن التأخير.', text: 'Dear [Name],\n\nI am writing to apologize for the delay in [task/event].' });
Object.assign(cases, {
  'an Arabic request written in English: asked again, and the Arabic is pasted': async () => {
    const { page, told } = await asks(APOLOGY, { kind: 'do', thinks: [IN_ENGLISH, 'أعتذر عن التأخير، وسأكمل العمل اليوم.'], scenario: OUTLOOK, locale: 'ar' });
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 2, `the model was asked ${told.length} times`);
    check(/You write a letter/.test(told[1] ?? '') && /in Arabic/.test(told[1] ?? ''), 'it is not told the language again');
    check(pasted.length === 1 && /^أعتذر/.test(pasted[0]), `pasted: ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'an Arabic request written in English twice: shown, and not pasted': async () => {
    const { page } = await asks(APOLOGY, { kind: 'do', thinks: [IN_ENGLISH], scenario: OUTLOOK, locale: 'ar' });
    const shown = await card(page);
    check((await called(page, 'ask_paste')).length === 0, 'the English was pasted');
    check(/لم تُكتب بالعربية/.test(shown) && /Dear/.test(shown), `it is not said: ${shown}`);
    await page.locator('.ask-do').click();
    await page.waitForTimeout(200);
    check((await called(page, 'ask_paste')).length === 1, 'it cannot be pasted at all');
    await page.close();
  },
  'an English request written in Arabic twice: shown, and not pasted': async () => {
    const { page } = await asks('write a short apology for the delay', { kind: 'do', thinks: [decided({ act: 'write', say: 'Here it is.', text: 'أعتذر لكم عن التأخير في الرد على رسالتكم.' })], scenario: OUTLOOK });
    check((await called(page, 'ask_paste')).length === 0, 'the Arabic was pasted');
    check(/did not come out in English/.test(await card(page)), `it is not said: ${await card(page)}`);
    await page.close();
  },
  'asked for in the other language: written and pasted at once': async () => {
    const { page, told } = await asks('اكتب اعتذار قصير بالإنجليزي', { kind: 'do', thinks: [IN_ENGLISH], scenario: OUTLOOK, locale: 'ar' });
    check(told.length === 1 && (await called(page, 'ask_paste')).length === 1, `asked ${told.length} times: ${await card(page)}`);
    await page.close();
  },
});

/** «اكتب اعتذار للمدير عن الغياب»: the real model's whole letter was "- ", and it was pasted and called the draft (2027-01-01). */
const ABSENT = 'اكتب اعتذار للمدير عن الغياب';
const A_DASH = decided({ act: 'write', say: 'أكتب لك اعتذارًا احترافيًا عن غيابك.', text: '- ' });
/** Gives the real model's words where a worry was answered with itself. */
const AFRAID = 'خايف من المقابلة بكرة';
Object.assign(cases, {
  'a draft with no words in it: asked again, and the letter is pasted': async () => {
    const { page, told } = await asks(ABSENT, { kind: 'do', thinks: [A_DASH, '- أعتذر عن غيابي أمس بسبب ظرف صحي.'], scenario: OUTLOOK, locale: 'ar' });
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 2 && /You write a letter/.test(told[1]), `asked ${told.length} times: ${told[1]}`);
    check(pasted.length === 1 && /أعتذر/.test(pasted[0]), `pasted: ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'a draft with no words in it, twice: said so, and nothing pasted': async () => {
    const { page } = await asks(ABSENT, { kind: 'do', thinks: [A_DASH, '- '], scenario: OUTLOOK, locale: 'ar' });
    check((await called(page, 'ask_paste')).length === 0, 'the dash was pasted');
    check(/ما كتبت شيئ/.test(await card(page)) && (await mark(page)) === 'failed', `${await mark(page)}: ${await card(page)}`);
    await page.close();
  },
  'a worry answered with its own words: asked again': async () => {
    const { page, told } = await asks(AFRAID, { kind: 'answer', answers: [`- ${AFRAID}.`, 'طبيعي تحس بهذا. راجع نقطتين عن خبرتك ونم بدري.'], locale: 'ar' });
    check(told.length === 2 && /نم بدري/.test(await card(page)), `asked ${told.length} times: ${await card(page)}`);
    await page.close();
  },
  'a draft about what is on the screen with no words in it: asked again with the screen': async () => {
    const { page, told } = await asks('write a reply to this', { kind: 'do', thinks: [decided({ act: 'write', text: '- ' }), decided({ act: 'write', say: 'Here it is.', text: '- Dear Sara,\nplease find the contract attached.' })], scenario: { window: { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] } } });
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 2 && /had no text in it/.test(told[1]) && !/You write a letter/.test(told[1]), `asked ${told.length} times: ${told[1]}`);
    check(pasted.length === 1 && /^Dear Sara/.test(pasted[0]), `pasted: ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'a worry said back and then gone on from, or with a letter changed: asked again': async () => {
    for (const [words, first] of [[AFRAID, `- ${AFRAID}.\n- هذا يعني أنه يجب التجهيز النفسي قبل يوم الجمعة.`], ['مبسوط اليوم خلصت التقرير', 'مبسط اليوم خلّصت التقرير.']]) {
      const { page, told } = await asks(words, { kind: 'answer', answers: [first, 'كلام طيب يفيدك.'], locale: 'ar' });
      check(told.length === 2 && /كلام طيب/.test(await card(page)) && /tells you how they feel/.test(told[1]), `"${words}" asked ${told.length} times: ${await card(page)}`);
      await page.close();
    }
  },
  // Said back in other words, no check of letters finds it: the lighter model is told what to do with a feeling from the start.
  'a feeling, on a computer with the lighter model: asked once, as a feeling': async () => {
    const light = { memoryGiB: 8, ready: ['qwen3.5-2b'] };
    for (const [words, scenario, first] of [['متضايق من زحمة الشغل هالأسبوع', light, /tells you how they feel/], ["I'm excited, I start my new job on Sunday", light, /tells you how they feel/], ['I am tired, make a plan for my day', light, /You are Ask ZOOD, the assistant/], ['متضايق من زحمة الشغل هالأسبوع', {}, /You are Ask ZOOD, the assistant/]]) {
      const { page, told } = await asks(words, { kind: 'answer', answers: ['كلام طيب يفيدك. A kind word.'], scenario, locale: /[a-z]/.test(words) ? 'en-US' : 'ar' });
      check(told.length >= 1 && first.test(told[0]), `"${words}" first told: ${told[0]?.slice(0, 160)}`);
      check((await mark(page)) === 'answered' || (await page.locator('.ask-steps > li').count()) === 0, `"${words}": ${await mark(page)}`);
      await page.close();
    }
  },
  ...Object.fromEntries(
    ['صغر حجم الملف', 'صغّر الملف', 'قلل حجم هذا الملف', 'ابي الملف اصغر', 'الملف كبير ابي اصغره', 'ابي الملف أقل من ٥ ميجا', 'هل تقدر تخلي الملف أقل من ٥ ميجا؟'].map((words) => [
      `"${words}" is for a tool, not for the ring's size`,
      async () => {
        const { page } = await asks(words, { kind: 'tool', thinks: [decided({ act: 'tool', tool: 'compress' })], scenario: { files: ['/docs/Contract.pdf'] }, locale: 'ar' });
        const shown = await card(page);
        check(!/الحلقة|الأيقونات/.test(shown), `settings are offered: ${shown}`);
        check(/ضغط الحجم/.test(shown), `Compress is not there: ${shown}`);
        await page.close();
      },
    ]),
  ),
});

// Put as a question, which the real planner takes for one: Compress all the same (the computer extra judge, 2027-01-01).
Object.assign(cases, Object.fromEntries(
  [['هل تقدر تخلي الملف أقل من ٥ ميجا؟', 'ar'], ['can I have this at 2 MB', 'en-US'], ['can this be 5 MB instead?', 'en-US']].map(([words, locale]) => [
    `"${words}", read as a question: Compress is offered`,
    async () => {
      const { page } = await asks(words, { kind: 'answer', answers: ['I cannot do that from here.'], scenario: { files: ['/docs/Contract.pdf'] }, locale });
      const shown = await card(page);
      check(/ضغط الحجم|Compress/.test(shown), `Compress is not there: ${shown}`);
      await page.close();
    },
  ]),
));

Object.assign(cases, {
  'a kind answer with "today is" in it: kept, and not asked again': async () => {
    const good = 'أهلاً بك، فخرك اليوم هو دليل رائع على قوة فريقك. شاركهم هذا الشعور.';
    const { page, told } = await asks('انا فخور بفريقي اليوم', { kind: 'answer', answers: [good, '- اليوم هو الجمعة.\n- التاريخ هو 1 يناير 2027.'], scenario: { memoryGiB: 8, ready: ['qwen3.5-2b'] }, locale: 'ar' });
    check(told.length === 1 && /دليل رائع/.test(await card(page)), `asked ${told.length} times: ${await card(page)}`);
    await page.close();
  },
});

/** A translation handed back as it went in (K38). */
const TO_ARABIC = 'translate to Arabic: the meeting moved to Monday';
Object.assign(cases, {
  'a translation that comes back untranslated: asked again, and the Arabic is shown': async () => {
    const { page, told } = await asks(TO_ARABIC, { kind: 'answer', answers: ['The meeting moved to Monday.', 'نُقل الاجتماع إلى يوم الاثنين.'] });
    check(told.length === 2 && /into Arabic/.test(told[1]) && !/France/.test(told[1]), `asked ${told.length} times: ${told[1]}`);
    check(/يوم الاثنين/.test(await card(page)), await card(page));
    check((await page.locator('.ask-step-note').count()) === 0, 'something is said beside a right answer');
    await page.close();
  },
  'a translation that comes back untranslated twice: said so': async () => {
    const { page } = await asks(TO_ARABIC, { kind: 'answer', answers: ['The meeting moved to Monday.'] });
    check(/This is not in Arabic, as you asked/.test(await card(page)), `it is not said: ${await card(page)}`);
    await page.close();
  },
  'a translation into English that stays Arabic twice: said so': async () => {
    const { page } = await asks('ترجم للإنجليزي: تأجل الاجتماع إلى الاثنين', { kind: 'answer', answers: ['تأجل الاجتماع إلى الاثنين.'], locale: 'ar' });
    check(/ليس بالإنجليزية كما طلبت/.test(await card(page)), `it is not said: ${await card(page)}`);
    await page.close();
  },
});

/** A double tap in an email that asks for a number, which the reply passes over: "I will call you today as promised" (K39). */
const DROPPED = JSON.stringify({ kind: 'reply', say: 'A reply to Sara.', text: 'Dear Sara,\n\nThank you for reaching out. I will call you today as promised.', ideas: [] });
const KEPT = JSON.stringify({ kind: 'reply', say: 'A reply to Sara.', text: 'Dear Sara,\n\nMy number is [mobile number]. I look forward to your call.', ideas: [] });
const THEIRS = 'كيف حالك؟ متى نجتمع بخصوص الميزانية؟';
// The lighter model says its reply itself in `say`.
const draftOf = (text) => JSON.stringify({ kind: 'reply', say: text, text, ideas: [] });
async function taps(line, replies) {
  const page = await openIsland(browser, base, { window: { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', line, 'Regards, Sara'] } }, { locale: 'en-US' });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false }));
  const told = [];
  for (const one of replies) {
    await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')) || globalThis.document.querySelector('.ask-step-note, .ask-cancel'), null, { timeout: 60_000 });
    if (!(await page.evaluate(() => globalThis.__pending().length))) break;
    told.push((await asked(page, '-draft')).messages.at(-1).content);
    await reply(page, '-draft', one);
    await page.waitForTimeout(300);
  }
  return { page, told };
}
Object.assign(cases, {
  'a draft that drops a question: written again with it': async () => {
    const { page, told } = await taps('What is your mobile number? I will call you today.', [DROPPED, KEPT]);
    check(told.length === 2 && /did not answer this: What is your mobile number\?/.test(told[1]) && told[1].includes("My number is [phone number]."), `asked ${told.length} times: ${told[1]}`);
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(pasted.length === 1 && /\[mobile number\]/.test(pasted[0]), `pasted ${JSON.stringify(pasted)}`);
    check((await page.locator('.ask-missing').count()) === 0, 'something is said beside a right draft');
    await page.close();
  },
  'a draft that drops a question twice: said beside it': async () => {
    const { page } = await taps('What is your mobile number? I will call you today.', [DROPPED, DROPPED]);
    check((await called(page, 'ask_paste')).length === 1, 'the draft was not pasted');
    check(/It does not answer this: “What is your mobile number\?”/.test(await card(page)), `it is not said: ${await card(page)}`);
    await page.close();
  },
  'a draft that sends their own words back: written again in a few lines, and that is pasted': async () => {
    const { page, told } = await taps(THEIRS, [draftOf(`مرحباً، ${THEIRS}`), 'وعليكم السلام سارة، سأراجع مواعيدي وأعود إليك اليوم.']);
    // Their message as this machine read it from the picture, which is not to the letter on every one.
    check(told.length === 2 && told[1].includes('<message>') && /(?:نجتمع|بخصوص|الميزانية)/.test(told[1]), `asked ${told.length} times: ${told[1]}`);
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(pasted.length === 1 && /سأراجع مواعيدي/.test(pasted[0]), `pasted ${JSON.stringify(pasted)}`);
    // What the first try said of itself was the wrong reply, and stood on the card beside the right one in the email.
    check(!/متى نجتمع/.test(await card(page)), `the card shows what is not in the email: ${await card(page)}`);
    await page.close();
  },
  'a draft that promises them what they promised: written again, and that is pasted': async () => {
    const { page, told } = await taps('We will send you the invoice tomorrow.', [draftOf("Hi Sara,\n\nThanks. I will send you the invoice tomorrow."), 'Hi Sara,\n\nThank you, I look forward to it.']);
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 2 && pasted.length === 1 && /look forward/.test(pasted[0]), `asked ${told.length} times, pasted ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'a draft that greets the person by their own name: pasted without it': async () => {
    const { page, told } = await taps('Can we meet on Sunday at ten?', [draftOf('Hi Mohammed,\n\nSunday at ten works for me.')]);
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 1 && pasted.length === 1 && /^Hi,\s+Sunday at ten/.test(pasted[0]), `asked ${told.length} times, pasted ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'a draft that sends their own words back twice: shown, and not pasted': async () => {
    const { page } = await taps(THEIRS, [draftOf(`مرحباً، ${THEIRS}`), THEIRS]);
    check((await called(page, 'ask_paste')).length === 0, 'their own words were pasted');
    check(/It mostly repeats what they wrote to you/.test(await card(page)), `it is not said: ${await card(page)}`);
    await page.close();
  },
  // On GitHub's machine the picture was read a little otherwise, nothing was noticed and their own words were pasted (2027-01-01).
  ...Object.fromEntries(
    ['متى نجتمع بحضور الميزانية؟', 'متى نجمع بخصوص الميزانية؟', 'متى نجتمع بخصوصالميزانية؟'].map((read) => [
      `a draft that sends their own words back, with a word of the window misread ("${read}"): noticed all the same`,
      async () => {
        const { page, told } = await taps(`كيف حالك؟ ${read}`, [draftOf(`مرحباً، ${THEIRS}`), 'وعليكم السلام سارة، سأراجع مواعيدي وأعود إليك اليوم.']);
        const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
        check(told.length === 2 && pasted.length === 1 && /سأراجع مواعيدي/.test(pasted[0]), `asked ${told.length} times, pasted ${JSON.stringify(pasted)}`);
        await page.close();
      },
    ]),
  ),
  'an Arabic email answered in English: written again in Arabic': async () => {
    const { page, told } = await taps('نعتذر عن التأخير، نرسل لك الفاتورة بكرة', [draftOf('Dear Sara,\n\nThank you for the late reply. I will send you the invoice as soon as possible.'), 'شكرًا لك سارة، بانتظار الفاتورة غدًا.']);
    const pasted = (await called(page, 'ask_paste')).map((one) => one.text);
    check(told.length === 2 && pasted.length === 1 && /بانتظار الفاتورة/.test(pasted[0]), `asked ${told.length} times, pasted ${JSON.stringify(pasted)}`);
    await page.close();
  },
  'a draft with nothing left out: written once': async () => {
    const { page, told } = await taps('Can you come on Thursday?', [JSON.stringify({ kind: 'reply', say: 'A reply.', text: 'Yes, see you then.', ideas: [] }), DROPPED]);
    check(told.length === 1 && (await called(page, 'ask_paste')).length === 1 && (await page.locator('.ask-missing').count()) === 0, `asked ${told.length} times`);
    await page.close();
  },
});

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
console.log(failed.length ? `ask-answers: ${failed.length} failed` : 'ask-answers: all passed');
if (failed.length) process.exitCode = 1;
