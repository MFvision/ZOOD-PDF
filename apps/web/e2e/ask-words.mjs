// What goes wrong is said in plain words. The host and the AI engine report in their own English
// ("the request is 21044 tokens; the window holds 8192 with the reply", "cannot load the model: null
// result from llama cpp"), and the island put that under "That didn't work.", in Arabic too.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-words.mjs [words of a case's name]
import { called, check, launch, openIsland, reply, say, serveDist, type } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();
const RAW = /\bE_|engine|llama|null|token|window holds|os error|undefined|properties|clipboard could|https?:/i;

/** Asks, and every call to the model that follows fails as `error` says; then the card. */
async function fails(words, error, { scenario = {}, locale } = {}) {
  const page = await openIsland(browser, base, scenario, { locale });
  await type(page, words);
  const ended = () => page.evaluate(() => /is-failed|ask-again|ask-problem/.test(globalThis.document.querySelector('.ask-island')?.innerHTML ?? '') || /didn't work|لم ينجح|too much|أطول/.test(globalThis.document.querySelector('.ask-title')?.textContent ?? ''));
  for (let turn = 0; turn < 16 && !(await ended()); turn += 1) {
    await page.evaluate((said) => globalThis.__pending().forEach((id) => globalThis.__fail(id, said)), error);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(200);
  return { page, card: (await page.locator('.ask-island').innerText()).replace(/\n+/g, ' | ') };
}

const cases = {};
for (const [name, error, english, arabic] of [
  ['the engine stopped', 'E_AI: the engine has stopped', /stopped unexpectedly/i, /توقّف/],
  ['a damaged model', 'E_AI: cannot load the model: null result from llama cpp', /could not start/i, /لم يستطع/],
  ['too little memory', 'E_AI: NoKvCacheSlot', /memory/i, /ذاكرة/],
  ['too long', 'E_TOO_LONG: the request is 21044 tokens; the window holds 8192 with the reply', /too much text/i, /أطول/],
  ['something unknown', "Cannot read properties of null (reading 'ran')", /try again/i, /حاول/],
])
  for (const [words, locale, said] of [['what is the capital of Oman?', 'en-US', english], ['ما هي عاصمة عمان؟', 'ar', arabic]])
    cases[`${name}, ${locale === 'ar' ? 'in Arabic' : 'in English'}`] = async () => {
      const { page, card } = await fails(words, error, { locale });
      check(!RAW.test(card), `the card says: ${card}`);
      check(said.test(card), `it does not say what happened: ${card}`);
      if (locale === 'ar') check(!/[a-z]{4,}/i.test(card.replace(/ZOOD PDF/g, '')), `English in an Arabic card: ${card}`);
      await page.close();
    };

cases['a very long text pasted into the box is said to be too long'] = async () => {
  const { page, card } = await fails(`ما ملخص هذا النص؟ ${'هذا بند من بنود العقد بين الطرفين. '.repeat(1200)}`, 'E_TOO_LONG: the request is 21044 tokens; the window holds 8192 with the reply', { locale: 'ar' });
  check(!RAW.test(card) && /أطول/.test(card), `the card says: ${card.slice(0, 200)} … ${card.slice(-200)}`);
  await page.close();
};

cases['no model on this computer: a button opens Settings at the AI'] = async () => {
  const { page, card } = await fails('what is the capital of Oman?', 'E_MODEL_MISSING: the on-device model is not downloaded', { scenario: { ready: [] } });
  check(/Download/.test(card), `it does not say to download: ${card}`);
  await page.getByRole('button', { name: 'Open Settings' }).click({ timeout: 2000 });
  await page.waitForTimeout(300);
  const steps = (await called(page, 'ask_command')).map((call) => call.args?.step?.setting ?? call.step?.setting);
  check(steps.includes('page:ai'), `Settings was not opened at the AI: ${JSON.stringify(steps)}`);
  await page.close();
};

for (const [asked, wanted, question] of [
  ['what is the capital of Oman?', '["ar","en"]', 'Muscat is the capital of Oman. Would you like to know more about it?'],
  ['ما عاصمة عمان؟', '["ar"]', 'مسقط هي عاصمة عمان. تبيني أقول لك أكثر عنها؟'],
])
  cases[`a short spoken answer is heard as ${wanted}, and only once something was asked: ${asked}`] = async () => {
    const page = await openIsland(browser, base, { words: asked });
    await say(page);
    await reply(page, '-answer', question);
    await page.getByRole('button', { name: 'Reply' }).waitFor();
    await say(page);
    await page.waitForFunction(() => globalThis.__calls.filter((one) => one.cmd === 'ask_transcribe').length === 2);
    const langs = (await called(page, 'ask_transcribe')).map((args) => args.langs ?? null);
    check(JSON.stringify(langs) === `[null,${wanted}]`, `the languages sent: ${JSON.stringify(langs)}`);
    await page.close();
  };

// Of 20 people saying «لا» after an English question, 12 were heard as "La." or "Love." (2026-12-31), and that went to the model as a new request.
cases['«لا» after an English question, first heard as "La.": read again as Arabic, and it is a no'] = async () => {
  const page = await openIsland(browser, base, { words: 'what is the capital of Oman?', heard: { 'ar,en': 'La.', ar: 'لا.' } });
  await say(page);
  await reply(page, '-answer', 'Muscat is the capital of Oman. Would you like to know more about it?');
  await page.getByRole('button', { name: 'Reply' }).waitFor();
  await say(page);
  await page.waitForTimeout(900);
  const langs = (await called(page, 'ask_transcribe')).map((args) => args.langs ?? null);
  check(JSON.stringify(langs) === '[null,["ar","en"],["ar"]]', `the languages sent: ${JSON.stringify(langs)}`);
  const pending = await page.evaluate(() => globalThis.__pending());
  check(pending.length === 0, `"La." was asked as a request: ${JSON.stringify(pending)}`);
  await page.close();
};

cases['«نعم» after an English question, first heard as "No.": neither is taken, and it asks again'] = async () => {
  const page = await openIsland(browser, base, { words: 'what is the capital of Oman?', heard: { 'ar,en': 'No.', ar: '' } });
  await say(page);
  await reply(page, '-answer', 'Muscat is the capital of Oman. Would you like to know more about it?');
  await page.getByRole('button', { name: 'Reply' }).waitFor();
  await say(page);
  await page.waitForTimeout(900);
  const card = await page.locator('.ask-island').innerText();
  check(/hear|catch/i.test(card), `it does not ask again: ${card.replace(/\n+/g, ' | ')}`);
  await page.close();
};

const heard = (problem) => async () => {
  const page = await openIsland(browser, base, {});
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  await page.evaluate((said) => globalThis.__emit('ask://heard', { seconds: 0, short: false, problem: said }), problem);
  await page.waitForTimeout(300);
  const card = await page.locator('.ask-island').innerText();
  check(!/samples|E_|I16/.test(card) && /microphone is connected/i.test(card), `the card says: ${card}`);
  await page.close();
};
cases['a microphone that gives what cannot be used'] = heard('E_MIC: the microphone gives I16 samples');

const failed = [];
const queue = Object.entries(cases).filter(([name]) => only.length === 0 || only.some((word) => name.includes(word)));
await Promise.all(
  Array.from({ length: 5 }, async () => {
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
console.log(failed.length ? `ask-words: ${failed.length} failed` : 'ask-words: all passed');
if (failed.length) process.exitCode = 1;
