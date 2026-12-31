// Ask ZOOD's list, drawn by the real interface with the desktop host stood in for (`askHost.mjs`):
// every request as a list with a tick or a cross and the reason, the clock and the limit on each
// step, Skip and Stop, the files made with Open, a search tied to the pages it found, and a step
// that will not stop.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-list.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { asked, called, calls, check, launch, openIsland, plan, reply, serveDist, thinks, type } from './askHost.mjs';

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();
let shots = 0;
const shoot = async (page, name) => {
  if (!out) return;
  shots += 1;
  // Each new part of the card fades in: the picture is taken once it has.
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${String(shots).padStart(2, '0')}-${name}.png`), fullPage: true });
};
const island = (scenario, options) => openIsland(browser, base, scenario, options);
const steps = (page) => page.locator('.ask-steps > li');
const journal = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('warraq.ask.journal.v1') ?? 'null'));

// 1. One thing asked is a list of one line: what it is, its clock and limit, Stop, then its answer: words, so no tick.
{
  const page = await island({});
  await type(page, 'what is the capital of Japan?');
  await expect(steps(page)).toHaveCount(1);
  await thinks(page, '-answer');
  await expect(steps(page).first()).toHaveClass(/is-now/);
  await expect(steps(page).first().locator('.ask-step-kind')).toHaveText('Answer');
  await expect(steps(page).first().locator('.ask-step-clock')).toContainText('limit 3:00');
  await expect(page.locator('.ask-actions .ask-cancel', { hasText: 'Stop' })).toBeVisible();
  const call = await asked(page, '-answer');
  check(call.model === 'qwen3.5-4b', `answered by ${call.model}`);
  check(call.maxMs > 0 && call.maxMs <= 170_000, `the answer's own limit is ${call.maxMs}`);
  await page.evaluate(() => globalThis.__tokens('-answer', 'The capital of Japan is'));
  await expect(page.locator('.ask-plan')).toContainText('The capital of Japan is');
  await shoot(page, 'solo-answering');
  await reply(page, '-answer', 'The capital of Japan is Tokyo.');
  await expect(steps(page).first()).toHaveClass(/is-answered/);
  await expect(page.locator('.ask-say')).toHaveText('The capital of Japan is Tokyo.');
  await expect(page.locator('.ask-tally')).toHaveCount(0);
  await expect(page.locator('.ask-actions .ask-cancel', { hasText: 'Stop' })).toHaveCount(0);
  await shoot(page, 'solo-answered');
  const kept = await journal(page);
  check(JSON.stringify(kept).includes('Tokyo'), 'the answer was not kept in History');
  console.log('ok: one thing asked is a list of one line, with its clock and Stop, and an answer has no tick');
  await page.close();
}

// 2. Three things in one message: each done in turn, what was done ticked with its proof, the answer not, "2 done, 1 answered", the file with Open.
{
  const page = await island({ files: ['/docs/Contract.pdf'] });
  const words = 'compress this file, then tell me the capital of Japan, and remember that my manager is Khalid';
  await type(page, words);
  await reply(
    page,
    '-plan',
    plan([
      { words: 'compress this file,', kind: 'tool', tool: 'compress' },
      { words: 'tell me the capital of Japan,', kind: 'answer' },
      { words: 'remember that my manager is Khalid', kind: 'remember' },
    ]),
  );
  await expect(steps(page)).toHaveCount(3);
  await calls(page, 'ask_step_tool');
  const started = (await called(page, 'ask_step_tool'))[0];
  check(started.tool === 'compress' && started.files === undefined, `the tool was started as ${JSON.stringify(started)}`);
  await expect(page.locator('.ask-title')).toContainText('Compress');
  await expect(steps(page).nth(0)).toHaveClass(/is-now/);
  await expect(steps(page).nth(0).locator('.ask-step-clock')).toContainText('limit 10:00');
  await expect(page.locator('.ask-actions .ask-cancel', { hasText: 'Skip this step' })).toBeVisible();
  await shoot(page, 'list-tool-working');
  const made = { name: 'Contract (smaller).pdf', path: '/docs/Contract (smaller).pdf', size: 48_213 };
  await page.evaluate((file) => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: [file], failed: 0, closed: false }), made);
  await expect(steps(page).nth(0)).toHaveClass(/is-done/);
  await expect(steps(page).nth(0).locator('.ask-step-note')).toHaveText('Files made: 1.');
  check((await called(page, 'ask_made_check')).some((one) => one.path === made.path), 'the made file was not looked at again');
  // The fact is kept and read back, then the answer, each by itself.
  await expect(steps(page).nth(1)).toHaveClass(/is-done/, { timeout: 10_000 });
  await expect(steps(page).nth(1).locator('.ask-step-note')).toHaveText('Kept, and it reads back from memory.');
  await reply(page, '-answer', 'Tokyo is the capital of Japan.');
  await expect(steps(page).nth(2)).toHaveClass(/is-answered/);
  await expect(page.locator('.ask-tally')).toHaveText('2 done, 1 answered');
  // Every word that was said is in the list, each part beside its step, and not quoted again under it.
  await expect(steps(page).nth(2).locator('.ask-step-detail')).toHaveText('tell me the capital of Japan');
  await expect(page.locator('.ask-words')).toHaveCount(0);
  await expect(page.locator('.ask-made')).toContainText('Contract (smaller).pdf');
  await expect(page.locator('.ask-actions .ask-cancel', { hasText: 'Skip this step' })).toHaveCount(0);
  await expect(page.locator('.ask-say')).toHaveText('Tokyo is the capital of Japan.');
  await shoot(page, 'list-done');
  await page.locator('.ask-made button', { hasText: 'Open' }).click();
  await calls(page, 'ask_made_open');
  const opened = (await called(page, 'ask_made_open'))[0];
  check(opened.path === made.path && opened.reveal === false, `opened ${JSON.stringify(opened)}`);
  const kept = await journal(page);
  const turn = kept?.turns?.[kept.turns.length - 1];
  check(turn?.steps?.map((step) => step.end).join() === 'done,done,answered', `History kept ${JSON.stringify(turn?.steps)}`);
  check(turn.files?.[0]?.path === made.path, `History kept the files ${JSON.stringify(turn?.files)}`);
  check(JSON.stringify(kept.facts ?? kept).includes('Khalid'), 'the fact was not kept');
  // The card stays: there is a file to open.
  await page.waitForTimeout(1500);
  await expect(page.locator('.ask-tally')).toBeVisible();
  console.log('ok: three things, ticked where something was done, 2 done and 1 answered, the file opens, History has it');
  await page.close();
}

// 3. A tool with nothing selected is a cross with the reason, and the list goes on.
{
  const page = await island({ files: [] });
  await type(page, 'compress this file and then tell me the capital of Japan');
  await reply(page, '-plan', plan([{ words: 'compress this file', kind: 'tool', tool: 'compress' }, { words: 'tell me the capital of Japan', kind: 'answer' }]));
  await expect(steps(page)).toHaveCount(2);
  await expect(steps(page).nth(0)).toHaveClass(/is-failed/);
  await expect(steps(page).nth(0).locator('.ask-step-note')).not.toBeEmpty();
  await reply(page, '-answer', 'Tokyo.');
  await expect(steps(page).nth(1)).toHaveClass(/is-answered/);
  await expect(page.locator('.ask-tally')).toHaveText('1 answered, of 2');
  await shoot(page, 'list-cross');
  console.log(`ok: a cross with its reason ("${await steps(page).nth(0).locator('.ask-step-note').textContent()}"), and the list went on`);
  await page.close();
}

// 4. Skip: the step is marked as stopped by the person, nothing of it is waited for, the next one starts.
{
  const page = await island({ files: ['/docs/Contract.pdf'] });
  await type(page, 'compress this file and then tell me the capital of Japan');
  await reply(page, '-plan', plan([{ words: 'compress this file', kind: 'tool', tool: 'compress' }, { words: 'tell me the capital of Japan', kind: 'answer' }]));
  await calls(page, 'ask_step_tool');
  await page.locator('.ask-actions .ask-cancel', { hasText: 'Skip this step' }).click();
  await expect(steps(page).nth(0)).toHaveClass(/is-failed/);
  await expect(steps(page).nth(0).locator('.ask-step-note')).toHaveText('You stopped it.');
  await reply(page, '-answer', 'Tokyo.');
  await expect(page.locator('.ask-tally')).toHaveText('1 answered, of 2');
  // A report that comes after the step was skipped changes nothing.
  await page.evaluate(() => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: [], failed: 1, closed: false }));
  await page.waitForTimeout(300);
  await expect(steps(page).nth(0).locator('.ask-step-note')).toHaveText('You stopped it.');
  await shoot(page, 'list-skipped');
  console.log('ok: Skip marks the step as stopped by you and the list goes on');
  await page.close();
}

// 5. The time limit: a model that does not answer is stopped at its limit, marked with a cross that says so.
{
  const page = await island({}, { clock: true });
  await type(page, 'what is the capital of Japan?');
  await thinks(page, '-answer');
  await page.clock.fastForward(60_000);
  await expect(steps(page).first().locator('.ask-step-clock')).toContainText(/1:0\d/);
  await shoot(page, 'limit-running');
  await page.clock.fastForward(125_000);
  await expect(steps(page).first()).toHaveClass(/is-failed/);
  await expect(steps(page).first().locator('.ask-step-note')).toContainText('3-minute limit');
  await expect(page.locator('.ask-title')).toHaveText('This took longer than its time limit and was stopped.');
  await expect(page.locator('.ask-words')).toContainText('what is the capital of Japan?');
  check((await called(page, 'ai_cancel')).length >= 1, 'the model was not cancelled at the limit');
  check((await page.evaluate(() => globalThis.__pending())).length === 0, 'a model call was left running');
  await shoot(page, 'limit-crossed');
  console.log(`ok: stopped at its limit: "${await steps(page).first().locator('.ask-step-note').textContent()}"`);
  await page.close();
}

// 6. The limit with words already written: they are shown, as an answer that was not finished.
{
  const page = await island({}, { clock: true });
  await type(page, 'what is the capital of Japan?');
  await thinks(page, '-answer');
  await page.evaluate(() => globalThis.__tokens('-answer', 'The capital of Japan is Tokyo, a city of'));
  await page.clock.fastForward(185_000);
  await expect(steps(page).first()).toHaveClass(/is-failed/);
  await expect(steps(page).first().locator('.ask-step-note')).toContainText('before the answer was finished');
  await expect(page.locator('.ask-island')).toContainText('The capital of Japan is Tokyo');
  await shoot(page, 'limit-partial');
  console.log('ok: at the limit, what was written is still shown, with a cross that says it was not finished');
  await page.close();
}

// 7. A search: every row tied to a page that was found, an invented one left out, one best pick, then the sheet.
{
  const hits = [
    { title: 'Best wireless mice 2026', url: 'https://reviews.example.org/best-wireless-mice', snippet: 'Logitech MX Master 3S and Razer Pro Click Mini tested.' },
    { title: 'Razer Pro Click Mini review', url: 'https://shop.example.com/razer-pro-click-mini', snippet: 'Razer Pro Click Mini, 279 SAR.' },
    { title: 'Mouse buying guide', url: 'https://guide.example.net/mice', snippet: 'How to choose a mouse.' },
  ];
  const pages = {
    [hits[0].url]: { url: hits[0].url, title: hits[0].title, text: 'Logitech MX Master 3S costs 399 SAR and is the most comfortable. Razer Pro Click Mini costs 279 SAR.' },
    [hits[1].url]: { url: hits[1].url, title: hits[1].title, text: 'Razer Pro Click Mini is small and quiet. 279 SAR.' },
    [hits[2].url]: { url: hits[2].url, title: hits[2].title, text: 'Pick a mouse that fits your hand.' },
  };
  const page = await island({ hits, pages });
  await type(page, 'search the web for the best three wireless mice and make an excel sheet of them');
  await reply(
    page,
    '-plan',
    plan([
      { words: 'search the web for the best three wireless mice', kind: 'web' },
      { words: 'make an excel sheet of them', kind: 'file', type: 'excel' },
    ]),
  );
  await expect(steps(page)).toHaveCount(2);
  await expect(steps(page).nth(0).locator('.ask-step-clock')).toContainText('limit 6:00');
  const table = [
    '| Mouse | Price | Link |',
    '| --- | --- | --- |',
    '| Logitech MX Master 3S | 399 SAR | https://reviews.example.org/best-wireless-mice |',
    '| Razer Pro Click Mini | 279 SAR | https://shop.example.com/razer-pro-click-mini |',
    '| Zephyr Phantom X9 | 149 SAR | https://invented.example.xyz/phantom |',
  ].join('\n');
  await reply(page, '-web', table);
  // No line said which one to choose: it is asked for alone, among the rows that were kept.
  await thinks(page, '-pick');
  const pick = await asked(page, '-pick');
  check(pick.grammar.includes('Logitech MX Master 3S') && !pick.grammar.includes('Zephyr'), 'the best pick was not asked among the proven rows only');
  await reply(page, '-pick', 'Logitech MX Master 3S, because it is the most comfortable for long days.');
  await expect(steps(page).nth(0)).toHaveClass(/is-done/);
  await expect(steps(page).nth(0).locator('.ask-step-note')).toContainText('Results found: 3. Pages read: 3. Rows with a real link: 2.');
  await expect(steps(page).nth(0).locator('.ask-step-note')).toContainText('left out');
  // The sheet is made by itself from what was found.
  await calls(page, 'ask_save_deck');
  await expect(steps(page).nth(1)).toHaveClass(/is-done/);
  await expect(steps(page).nth(1).locator('.ask-step-note')).toContainText('On the disk and opens');
  await expect(page.locator('.ask-tally')).toHaveText('2 of 2 done');
  await expect(page.locator('.ask-made')).toContainText('The best three wireless mice.xlsx');
  await expect(page.locator('.ask-shown')).toContainText('Best pick: Logitech MX Master 3S');
  await expect(page.locator('.ask-shown')).not.toContainText('Zephyr');
  await shoot(page, 'search-sheet');
  // The search's result can be put away and brought back.
  await steps(page).nth(0).locator('.ask-step-show').click();
  await expect(page.locator('.ask-shown')).toHaveCount(0);
  await steps(page).nth(0).locator('.ask-step-show').click();
  await expect(page.locator('.ask-shown')).toContainText('Logitech MX Master 3S');
  const saved = await page.evaluate(() => globalThis.__saved);
  check(saved.length === 1 && saved[0].kind === 'xlsx' && saved[0].open === '0', `saved ${JSON.stringify(saved.map((file) => [file.name, file.kind, file.open]))}`);
  if (out) await writeFile(join(out, 'search.xlsx'), Buffer.from(saved[0].base64, 'base64'));
  const sheet = Buffer.from(saved[0].base64, 'base64').toString('latin1');
  check(sheet.startsWith('PK'), 'the sheet is not a zip');
  // Kept as a Word file afterwards, from the result: added to the same request, on the card and in History.
  await page.locator('.ask-shown .ask-keep button', { hasText: 'Word' }).click();
  await expect(page.locator('.ask-made li')).toHaveCount(2);
  await expect(page.locator('.ask-made')).toContainText('.docx');
  const kept = await journal(page);
  const turn = kept?.turns?.[kept.turns.length - 1];
  check(turn?.files?.length === 2, `History kept the files ${JSON.stringify(turn?.files)}`);
  await shoot(page, 'search-kept-word');
  console.log('ok: a search with every row tied to a real page, an invented row left out, one best pick, and the sheet made and proven');
  await page.close();
}

// 8. A search whose table nothing backs is not shown as an answer: a cross, and the pages that were found.
{
  const hits = [{ title: 'Mouse buying guide', url: 'https://guide.example.net/mice', snippet: 'How to choose a mouse.' }];
  const page = await island({ hits, pages: {} });
  await type(page, 'search the web for the best three wireless mice');
  await reply(page, '-web', ['| Mouse | Price |', '| --- | --- |', '| Zephyr Phantom X9 | 149 SAR |', '| Orbix Glide 7 | 99 SAR |'].join('\n'));
  await expect(steps(page).first()).toHaveClass(/is-failed/);
  await expect(steps(page).first().locator('.ask-step-note')).toHaveText('No row could be tied to a page that was really found.');
  await expect(page.locator('.ask-island')).not.toContainText('Zephyr');
  await expect(page.locator('.ask-island')).toContainText('guide.example.net');
  await shoot(page, 'search-unproven');
  console.log('ok: a table nothing backs is not shown; the pages found are');
  await page.close();
}

// 9. A step that will not stop: after its limit and a grace time the request ends, and says what was not started.
{
  const page = await island({ hits: [], holds: ['ask_web_search'] }, { clock: true });
  await type(page, 'search the web for the best three wireless mice and make an excel sheet of them');
  await reply(
    page,
    '-plan',
    plan([
      { words: 'search the web for the best three wireless mice', kind: 'web' },
      { words: 'make an excel sheet of them', kind: 'file', type: 'excel' },
    ]),
  );
  await calls(page, 'ask_web_search');
  await page.clock.fastForward(6 * 60_000 + 2000);
  await expect(page.locator('.ask-actions .ask-cancel', { hasText: 'Stopping' })).toBeVisible();
  await page.clock.fastForward(21_000);
  await expect(steps(page).nth(0)).toHaveClass(/is-failed/);
  await expect(steps(page).nth(0).locator('.ask-step-note')).toContainText('6-minute limit');
  await expect(steps(page).nth(1).locator('.ask-step-note')).toContainText('Not started');
  await expect(page.locator('.ask-tally')).toHaveText('0 of 2 done');
  await shoot(page, 'stuck-ended');
  // The search answers at last: nothing of it reaches the card.
  await page.evaluate(() => globalThis.__release('ask_web_search', [{ title: 'Late', url: 'https://late.example.org/', snippet: 'late' }]));
  await page.waitForTimeout(500);
  await expect(page.locator('.ask-tally')).toHaveText('0 of 2 done');
  check((await page.evaluate(() => globalThis.__pending())).length === 0, 'the stuck step went on to the model after the request ended');
  console.log('ok: a step that would not stop ended the request, and what came from it later was dropped');
  await page.close();
}

// 10. The larger model made the computer restart twice: the lighter one answers, and it is said once.
{
  const page = await island({ struck: ['qwen3.5-4b'] });
  await page.waitForFunction(() => globalThis.__calls.some((c) => c.cmd === 'ai_struck'));
  await page.waitForTimeout(200);
  await type(page, 'what is the capital of Japan?');
  await thinks(page, '-answer');
  await expect(page.locator('.ask-notice')).toContainText('lighter');
  const call = await asked(page, '-answer');
  check(call.model === 'qwen3.5-2b', `after two restarts the answer came from ${call.model}`);
  await shoot(page, 'struck-notice');
  await reply(page, '-answer', 'Tokyo.');
  await expect(steps(page).first()).toHaveClass(/is-answered/);
  await type(page, 'what is the capital of France?');
  await thinks(page, '-answer');
  await expect(page.locator('.ask-notice')).toHaveCount(0);
  console.log('ok: after two restarts the lighter model answers, and that is said once');
  await page.close();
}

// 11. The same list in Arabic, right to left.
{
  const page = await island({ files: ['/docs/عقد.pdf'] }, { locale: 'ar' });
  await type(page, 'اضغط هذا الملف وبعدين قل لي ما هي عاصمة اليابان');
  await reply(page, '-plan', plan([{ words: 'اضغط هذا الملف', kind: 'tool', tool: 'compress' }, { words: 'قل لي ما هي عاصمة اليابان', kind: 'answer' }]));
  await expect(steps(page)).toHaveCount(2);
  await expect(page.locator('.ask-steps')).toHaveAttribute('dir', 'rtl');
  await calls(page, 'ask_step_tool');
  await shoot(page, 'arabic-working');
  await page.evaluate(() => globalThis.__emit('ask://tool-done', { ticket: globalThis.__ticket(), tool: 'compress', made: [{ name: 'عقد (أصغر).pdf', path: '/docs/عقد (أصغر).pdf', size: 9000 }], failed: 0, closed: false }));
  await reply(page, '-answer', 'عاصمة اليابان هي طوكيو.');
  await expect(steps(page).nth(0)).toHaveClass(/is-done/);
  await expect(steps(page).nth(1)).toHaveClass(/is-answered/);
  await expect(page.locator('.ask-tally')).toHaveText('تم 1، وأُجيب عن 1');
  await shoot(page, 'arabic-done');
  console.log(`ok: the list in Arabic: "${await page.locator('.ask-tally').textContent()}"`);
  await page.close();
}

await browser.close();
close();
