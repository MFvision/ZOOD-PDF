// The model Ask ZOOD thinks with, when this computer could not carry the larger one (`ai_health.rs`:
// twice the app ended while it was working), drawn by the real interface with the desktop host stood
// in for (`askHost.mjs`): the lighter one answers and the island says so once, Settings › AI shows
// the model really used and says which one went out, and choosing a model by its name gives it
// another chance, in the island's own window too, without the app being started again.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-model.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { asked, called, check, launch, oneHost, openEditor, openIsland, reply, serveDist, thinks, type } from './askHost.mjs';

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();
const shoot = async (page, name) => {
  if (!out) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`) });
};

const NOTE = 'so Ask ZOOD uses a lighter model here';
const USUAL = 'The larger one also sees your screen';
/** Settings at the model that decides, as a spoken "the model that decides" opens it. */
const openModel = async (page, label = 'The model that decides') => {
  await page.evaluate(
    (words) =>
      globalThis.__emit('ask://command', {
        request: 5,
        step: { id: 'setting', setting: 'brain', value: null, label: words },
        mode: 'do',
      }),
    label,
  );
  await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  return page.getByLabel(label, { exact: true });
};
/** The row of that list: its label, its words beneath and the list itself. */
const row = (page) => page.locator('.prefs-row', { has: page.locator('select option[value="qwen3.5-0.8b"]') });
const hint = (page) => row(page).locator('.prefs-row-hint');
/** What the list offers, by model, and the words of each line. */
const offered = (list) => list.locator('option').evaluateAll((all) => all.map((one) => ({ value: one.value, words: one.textContent })));
const forgiven = async (page) => (await called(page, 'ai_forgive')).map((args) => args.model);
/** A case that fails says what Settings showed. */
const tell = async (page, error) => {
  const shown = await row(page).innerText().catch(() => '(no list of models)');
  console.error('the list of models showed:', shown.replace(/\n+/g, ' | '));
  if (out) await page.screenshot({ path: join(out, 'failed.png') }).catch(() => undefined);
  throw error;
};

// 1. The larger model went out. The island answers with the lighter one and says so once; Settings
//    shows the lighter one as the model in use and says which went out; choosing the larger one by
//    its name brings it back, and the island's own window answers with it from the next request.
{
  const { context, out: hostOut } = await oneHost(browser, ['qwen3.5-4b']);
  const island = await openIsland(browser, base, {}, { context });
  const page = await openEditor(browser, base, {}, { context });
  try {
    await island.waitForFunction(() => globalThis.__calls.some((c) => c.cmd === 'ai_struck'));
    await island.waitForTimeout(200);
    await type(island, 'what is the capital of Japan?');
    await thinks(island, '-answer');
    check((await asked(island, '-answer')).model === 'qwen3.5-2b', 'while the 4B is out the answer did not come from the 2B');
    await expect(island.locator('.ask-notice')).toContainText('You can choose the larger one again in Settings');
    await reply(island, '-answer', 'Tokyo.');

    const list = await openModel(page);
    await expect(hint(page)).toContainText(NOTE);
    await expect(hint(page)).toContainText('Qwen3.5 4B');
    await expect(hint(page)).toContainText('choose it by name in this list');
    await expect(list).toHaveValue('');
    const lines = await offered(list);
    check(
      JSON.stringify(lines.map((one) => one.value)) === JSON.stringify(['', 'qwen3.5-4b', 'qwen3.5-2b', 'qwen3.5-0.8b']),
      `the list offers ${lines.map((one) => one.value).join(', ')}`,
    );
    check(lines[0].words === 'For this computer: Qwen3.5 2B', `the first line reads "${lines[0].words}"`);
    check(!lines.some((one) => /Qwen2\.5|Qwen3-VL|ASR|Jev/.test(one.words)), 'an older model, an ear or the small decider is offered');
    // The model in use, with its own download beneath: the lighter one, as the island uses.
    await expect(page.locator('.prefs-subhead', { hasText: 'Deciding:' })).toHaveText('Deciding: Qwen3.5 2B');
    await shoot(page, '1-went-out');

    const told = (await called(page, 'ask_configure')).length;
    await list.selectOption('qwen3.5-4b');
    await expect(list).toHaveValue('qwen3.5-4b');
    await expect(hint(page)).toContainText(USUAL);
    await expect(hint(page)).not.toContainText(NOTE);
    await expect(page.locator('.prefs-subhead', { hasText: 'Deciding:' })).toHaveText('Deciding: Qwen3.5 4B');
    await expect.poll(() => forgiven(page)).toEqual(['qwen3.5-4b']);
    check(hostOut.length === 0, `the host still has ${hostOut.join(', ')} out`);
    check((await offered(list))[0].words === 'For this computer: Qwen3.5 4B', 'the first line still names the lighter model');
    // The host is told again what to listen for, now that the model in use changed.
    await expect.poll(async () => (await called(page, 'ask_configure')).length).toBeGreaterThan(told);
    await shoot(page, '2-chosen-again');

    // The screen's switch is sent on its own: off, the host looks at no window, whatever the model.
    const looks = async () => (await called(page, 'ask_configure')).at(-1)?.looks;
    check((await looks()) === true, `the host is told looks: ${await looks()}`);
    const sight = page.getByLabel('Let it see the screen');
    await sight.click();
    await expect.poll(looks).toBe(false);
    await sight.click();
    await expect.poll(looks).toBe(true);

    // The island's own window, not started again: it reads the host's list once more and answers with the 4B.
    await island.waitForFunction(() => globalThis.__calls.filter((c) => c.cmd === 'ai_struck').length >= 2);
    await type(island, 'what is the capital of France?');
    await thinks(island, '-answer');
    check((await asked(island, '-answer')).model === 'qwen3.5-4b', `chosen again in Settings, the island still answered with ${(await asked(island, '-answer')).model}`);
    await expect(island.locator('.ask-notice')).toHaveCount(0);
    await reply(island, '-answer', 'Paris.');
    console.log('ok: the model that went out is named in Settings, and choosing it by name brings it back in Settings, in the host and in the island');
  } catch (error) {
    await tell(page, error);
  }
  await context.close();
}

// 2. The two larger ones are out. Choosing the middle one lets go of it alone and the larger one is
//    still named; choosing the larger one lets go of what holds it back.
{
  const page = await openEditor(browser, base, { struck: ['qwen3.5-4b', 'qwen3.5-2b'] });
  try {
    const list = await openModel(page);
    await expect(hint(page)).toContainText('Qwen3.5 4B');
    check((await offered(list))[0].words === 'For this computer: Qwen3.5 0.8B', 'with both out, the computer\'s own model is not the 0.8B');
    await list.selectOption('qwen3.5-2b');
    await expect(list).toHaveValue('qwen3.5-2b');
    await expect.poll(() => forgiven(page)).toEqual(['qwen3.5-2b']);
    // The 4B is still out, and larger than the one now used: still said, still to be chosen by name.
    await expect(hint(page)).toContainText(NOTE);
    await expect(hint(page)).toContainText('Qwen3.5 4B');
    await list.selectOption('qwen3.5-4b');
    await expect(list).toHaveValue('qwen3.5-4b');
    await expect(hint(page)).toContainText(USUAL);
    await expect.poll(() => forgiven(page)).toEqual(['qwen3.5-2b', 'qwen3.5-4b']);
    console.log('ok: with two models out, each choice lets go of what holds that model back and of nothing heavier');
  } catch (error) {
    await tell(page, error);
  }
  await page.close();
}

// 3. The lighter one alone is out: the larger is held back with it, and choosing the larger lets go of it.
{
  const page = await openEditor(browser, base, { struck: ['qwen3.5-2b'] });
  try {
    const list = await openModel(page);
    await expect(hint(page)).toContainText('Qwen3.5 2B');
    await list.selectOption('qwen3.5-4b');
    await expect(list).toHaveValue('qwen3.5-4b');
    await expect.poll(() => forgiven(page)).toEqual(['qwen3.5-2b']);
    await expect(hint(page)).toContainText(USUAL);
    console.log('ok: a larger model held back by a lighter one that is out is chosen all the same');
  } catch (error) {
    await tell(page, error);
  }
  await page.close();
}

// 4. Nothing is out. An 8 GB computer is offered what it can hold and nothing is asked of the host;
//    a small one whose only model went out is told nothing, since nothing lighter took its place;
//    a model chosen before it left the list reads as the computer's own.
{
  const page = await openEditor(browser, base, { memoryGiB: 8 });
  try {
    const list = await openModel(page);
    await expect(hint(page)).toContainText(USUAL);
    const lines = await offered(list);
    check(
      JSON.stringify(lines.map((one) => one.value)) === JSON.stringify(['', 'qwen3.5-2b', 'qwen3.5-0.8b']),
      `an 8 GB computer is offered ${lines.map((one) => one.value).join(', ')}`,
    );
    await list.selectOption('qwen3.5-0.8b');
    await expect(list).toHaveValue('qwen3.5-0.8b');
    await expect(page.locator('.prefs-subhead', { hasText: 'Deciding:' })).toHaveText('Deciding: Qwen3.5 0.8B');
    check((await forgiven(page)).length === 0, 'the host was asked to let go of a model when none was out');
  } catch (error) {
    await tell(page, error);
  }
  await page.close();

  const small = await openEditor(browser, base, { memoryGiB: 4, struck: ['qwen3.5-0.8b'], ready: ['qwen3.5-0.8b'] });
  try {
    const list = await openModel(small);
    await expect(small.locator('.prefs-subhead', { hasText: 'Deciding:' })).toHaveText('Deciding: Qwen3.5 0.8B');
    await expect(hint(small)).toContainText(USUAL);
    check((await offered(list)).length === 2, 'a 4 GB computer is offered more than its one model');
  } catch (error) {
    await tell(small, error);
  }
  await small.close();

  const older = await openEditor(browser, base, { storage: { 'warraq.ask': { brain: 'qwen3-vl-4b' } } });
  try {
    const list = await openModel(older);
    await expect(list).toHaveValue('');
    await expect(older.locator('.prefs-subhead', { hasText: 'Deciding:' })).toHaveText('Deciding: Qwen3.5 4B');
    console.log('ok: with nothing out the list offers what the computer can hold, and an older choice reads as the computer\'s own');
  } catch (error) {
    await tell(older, error);
  }
  await older.close();
}

// 5. In Arabic: the note right to left, the model's name whole inside it.
{
  const page = await openEditor(browser, base, { struck: ['qwen3.5-4b'] }, { locale: 'ar' });
  try {
    const list = await openModel(page, 'النموذج الذي يقرّر');
    await expect(hint(page)).toContainText('فصار اسأل زود يستخدم نموذجًا أخف هنا');
    await expect(hint(page)).toContainText('Qwen3.5 4B');
    check((await hint(page).evaluate((el) => globalThis.getComputedStyle(el).direction)) === 'rtl', 'the note is not right to left');
    await shoot(page, '3-arabic');
    await list.selectOption('qwen3.5-4b');
    await expect(hint(page)).toContainText('الأكبر يرى شاشتك أيضًا');
    console.log('ok: the note in Arabic, right to left, and gone once the model is chosen again');
  } catch (error) {
    await tell(page, error);
  }
  await page.close();
}

await browser.close();
close();
