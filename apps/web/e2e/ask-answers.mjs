// What the lighter model gets wrong, and what stands between that and the person. Each case is a reply
// the real one gave (Qwen3.5 2B, the tester's run of 2027-01-01), played back: an example out of its
// instructions given as the answer. The replies come in their order, the last one again and again, so a
// second try is seen to be asked for and used.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-answers.mjs [words of a case's name]
import { check, launch, openIsland, plan, serveDist, type } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

const card = async (page) => (await page.locator('.ask-island').innerText()).replace(/\n+/g, ' | ');
const mark = async (page) => ((await page.locator('.ask-steps > li').first().getAttribute('class')) ?? '').match(/is-(\w+)/)?.[1] ?? 'none';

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
