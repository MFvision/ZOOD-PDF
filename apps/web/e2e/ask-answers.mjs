// What the lighter model gets wrong, and what stands between that and the person. Each case is a reply
// the real one gave (Qwen3.5 2B, the tester's run of 2027-01-01), played back: an example out of its
// instructions given as the answer, and a quick tool offered for something no tool does. The replies come in their order, the last one again and again, so a
// second try is seen to be asked for and used.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-answers.mjs [words of a case's name]
import { called, check, launch, openIsland, plan, serveDist, type } from './askHost.mjs';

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
  await page
    .waitForFunction(() => /is-(?:done|failed|answered)/.test(globalThis.document.querySelector('.ask-steps > li')?.className ?? '') || globalThis.document.querySelector('.ask-do, .ask-draft'), null, { timeout: 8000 })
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
