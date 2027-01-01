// Ask ZOOD's island and pointer, drawn by the real interface with the desktop host stood in for
// (`askHost.mjs`): the keys held, the words heard, the model's decision, Do it with its tick, saved
// details typed, a tap that is not a question, and a point on the screen.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-island.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { asked, called, calls, check, host, launch, openIsland, plan, reply, say, serveDist } from './askHost.mjs';

// Ask ZOOD shows only once the catalogue names a model that hears (its checksums pinned).
const catalogue = JSON.parse(await readFile(new URL('../../../packages/ui/src/ai/device/models.json', import.meta.url), 'utf8'));
if (!catalogue.models.some((model) => model.hears)) {
  console.log('skipped: models.json names no model that hears yet, so the island never shows');
  process.exit(0);
}

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();
const shoot = async (page, name) => {
  if (!out) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
};
const island = (scenario, options) => openIsland(browser, base, scenario, { height: 420, ...options });

// 1. Spoken in Arabic, with two files selected: the model decides on a quick tool, Do it runs it, and
// the island stays to tick it with the files it made.
{
  const words = 'جهز لي هذين للإرسال بالإيميل';
  const page = await island({ words, files: ['/docs/Contract.pdf', '/docs/Invoice.pdf'] }, { locale: 'ar' });
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  await page.evaluate(() => globalThis.__emit('ask://level', 0.8));
  await expect(page.locator('.ask-island')).toBeVisible();
  await expect(page.locator('.ask-title')).toHaveText(/أستمع/);
  await shoot(page, '1-listening');
  await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 1.8, short: false }));
  // The planner reads it as one thing to do; the decision then names the tool.
  await reply(page, '-plan', plan([{ words, kind: 'do' }]));
  const think = await (async () => {
    await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-think')));
    return asked(page, '-think');
  })();
  check(think.grammar.includes('compress') && think.screen === false && think.messages[0].content.includes('Contract.pdf'), 'the model was not asked as it should be');
  await reply(page, '-think', JSON.stringify({ say: 'سأضغط الملفين المحددين.', act: 'tool', tool: 'compress', query: '', fields: [], profile: 'Me' }));
  await expect(page.locator('.ask-do')).toBeVisible();
  // What the button does is said by ZOOD, never by the model: it once said "I am deleting the old files" over Compress.
  await expect(page.locator('.ask-plan')).toContainText('ضغط الحجم على 2');
  await expect(page.locator('.ask-say')).toHaveCount(0);
  await shoot(page, '2-confirm-tool');
  await page.locator('.ask-do').click();
  await calls(page, 'ask_step_tool');
  check((await called(page, 'ask_step_tool'))[0].tool === 'compress', 'Do it did not start the tool');
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-now/);
  const made = [
    { name: 'Contract (smaller).pdf', path: '/docs/Contract (smaller).pdf', size: 9000 },
    { name: 'Invoice (smaller).pdf', path: '/docs/Invoice (smaller).pdf', size: 7000 },
  ];
  await page.evaluate((files) => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: files, failed: 0, closed: false }), made);
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-done/);
  await expect(page.locator('.ask-made li')).toHaveCount(2);
  await shoot(page, '3-tool-done');
  console.log('ok: spoken, decided, confirmed, run, and ticked with the files it made');
  await page.close();
}

// 2. Type saved details, in English.
{
  const words = 'put my ID and phone in here';
  const page = await island({ words, files: [], details: { nameEn: 'Mohammed', nationalId: '1012345678', phone: '0500000000' } });
  await say(page);
  await reply(page, '-plan', plan([{ words, kind: 'do' }]));
  await reply(page, '-think', JSON.stringify({ say: 'Typing your ID and phone.', act: 'fill', tool: 'none', query: '', fields: ['nationalId', 'phone', 'email'], profile: 'Me' }));
  await expect(page.locator('.ask-fields li')).toHaveCount(2);
  await expect(page.locator('.ask-fields')).toContainText('1012345678');
  await shoot(page, '4-confirm-fill');
  await page.locator('.ask-do').click();
  await calls(page, 'ask_type');
  const typed = (await called(page, 'ask_type'))[0].parts;
  check(JSON.stringify(typed) === JSON.stringify(['1012345678', '0500000000']), `typed ${JSON.stringify(typed)}`);
  // Typed where the cursor is: the island gets out of the way.
  await expect(page.locator('.ask-island')).toBeHidden();
  console.log('ok: fill, only saved details, in order, and the island left');
  await page.close();
}

// 3. A tap, not a question.
{
  const page = await island({ words: '', files: [] });
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 0.1, short: true }));
  await expect(page.locator('.ask-title')).toHaveText(/Hold the keys/);
  await shoot(page, '5-tap');
  console.log('ok: a tap says to hold');
  await page.close();
}

// 4. The pointer over the screen.
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(host, { point: { x: 0.72, y: 0.3, label: 'Click Save to keep your changes' } });
  await page.goto(`${base}/index.html?askpoint=1`);
  await expect(page.locator('.ask-point-label')).toHaveText('Click Save to keep your changes');
  const box = await page.locator('.ask-point').boundingBox();
  if (Math.abs(box.x - 0.72 * 1280) > 2 || Math.abs(box.y - 0.3 * 800) > 2) throw new Error(`point at ${box.x},${box.y}`);
  await shoot(page, '6-point');
  console.log('ok: the point is where the model said');
  await page.close();
}

await browser.close();
close();
