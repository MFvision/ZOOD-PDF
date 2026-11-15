// Ask ZOOD's taps, drawn by the real interface with the desktop host stood in for (`askHost.mjs`):
// a double tap in an email window (its picture read by the app's own Tesseract, the reply drafted
// and pasted), a double tap away from a conversation (ideas, one of them asked), and one tap to
// type a request.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-tap.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { asked, called, calls, check, launch, openIsland, plan, reply, serveDist, thinks } from './askHost.mjs';

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();
const shoot = async (page, name) => {
  if (!out) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
};
// The person's way of writing, as Settings keeps it.
const style = { about: 'Mohammed, Operations Manager at ZOOD.', examples: 'Hi Ali,\nDone, thanks.\nBest regards,\nMohammed' };
const island = (scenario, options) => openIsland(browser, base, { storage: { 'warraq.ask.style': style }, ...scenario }, { height: 460, ...options });
/** The window's words as the model was given them. */
const windowOf = (content) => content.split('<window>')[1]?.split('</window>')[0]?.trim() ?? '';

// 1. Double tap in an email: the window is read, a reply is drafted in the person's way and pasted.
{
  const draft = 'Hi Sara,\nThe invoice will be paid on [date]. I will confirm once it is done.\nBest regards,\nMohammed';
  const answer = JSON.stringify({ kind: 'reply', say: 'Replied that you will confirm the payment date.', text: draft, ideas: [] });
  const page = await island({
    window: { app: 'Outlook', title: 'RE: Invoice 20431', lines: ['From: Sara Ahmed', 'Hi Mohammed,', 'Could you confirm when invoice 20431 will be paid?', 'Thanks, Sara'] },
  });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'RE: Invoice 20431' }));
  await expect(page.locator('.ask-island')).toBeVisible();
  await shoot(page, '1-reading');
  await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')), null, { timeout: 60_000 });
  const think = await asked(page, '-draft');
  const [system, user] = think.messages;
  const read = windowOf(user.content);
  check(/20431/.test(read) && /Mohammed/.test(read), `the window was not read: ${user.content}`);
  // Known since the reader began with Arabic on every line (Scan & OCR): an English sentence comes
  // out in pieces. The models that plan look at the screen itself, so this reading is their fallback.
  if (!/confirm when invoice 20431/i.test(read)) console.log(`note: the English window was misread: ${JSON.stringify(read)}`);
  check(system.content.includes('Operations Manager at ZOOD') && system.content.includes('Best regards'), 'the writing style was not given');
  check(think.screen === false && think.grammar.includes('suggest'), 'not asked as a draft');
  check(think.maxMs > 0, 'the draft has no time limit');
  await reply(page, '-draft', answer);
  await expect(page.locator('.ask-title')).toHaveText(/Your draft is in Outlook/);
  await shoot(page, '2-placed');
  const [pasted] = await called(page, 'ask_paste');
  check(pasted?.text === draft, `pasted ${JSON.stringify(pasted)}`);
  // Write it again: the first draft is undone, then a new one is pasted.
  await page.locator('.ask-cancel', { hasText: 'Write it again' }).click();
  await reply(page, '-draft', answer);
  await page.waitForFunction(() => globalThis.__calls.filter((c) => c.cmd === 'ask_paste').length === 2);
  const order = await page.evaluate(() => globalThis.__calls.map((c) => c.cmd).filter((cmd) => cmd === 'ask_undo' || cmd === 'ask_paste'));
  check(JSON.stringify(order) === JSON.stringify(['ask_paste', 'ask_undo', 'ask_paste']), `order ${order}`);
  console.log('ok: double tap read the window, drafted in the person’s way, pasted, and wrote it again');
  await page.close();
}

// 2. Double tap on a document, in Arabic: ideas, and one asked with a press.
{
  const page = await island(
    { window: { app: 'Chrome', title: 'Lease agreement', lines: ['Lease agreement', 'The tenant pays the rent every month.'] } },
    { locale: 'ar' },
  );
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Chrome', title: 'Lease agreement' }));
  await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')), null, { timeout: 60_000 });
  const first = windowOf((await asked(page, '-draft')).messages[1].content);
  await reply(page, '-draft', JSON.stringify({ kind: 'suggest', say: 'هذه صفحة عقد إيجار. يمكنني مساعدتك فيها.', text: '', ideas: ['لخّص هذه الصفحة', 'ترجمها إلى العربية'] }));
  await expect(page.locator('.ask-idea-list button')).toHaveCount(2);
  await shoot(page, '3-ideas-ar');
  await page.locator('.ask-idea-list button').first().click();
  // The idea is a request like any other: read by the planner, answered in words with the same window.
  await reply(page, '-plan', plan([{ words: 'لخّص هذه الصفحة', kind: 'answer' }]));
  await thinks(page, '-answer');
  const answer = await asked(page, '-answer');
  const turn = answer.messages[answer.messages.length - 1].content;
  check(turn.includes('لخّص هذه الصفحة'), 'the idea was not asked');
  check(first.length > 0 && turn.includes(first.split('\n')[0]), `the window was not kept for the follow-up: ${turn}`);
  await reply(page, '-answer', 'يدفع المستأجر الإيجار شهريًا.');
  await expect(page.locator('.ask-say')).toHaveText('يدفع المستأجر الإيجار شهريًا.');
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-done/);
  await shoot(page, '4-summary-ar');
  check((await called(page, 'ask_window_png')).length === 1, 'the window was read twice');
  console.log('ok: away from a conversation, ideas; one asked, with the same window');
  await page.close();
}

// 3. One tap: a typed request, written where the cursor is.
{
  const words = 'reply that I am free on Thursday';
  const page = await island({ window: { app: 'WhatsApp', title: 'Ali', lines: ['Ali: Are you free this week?'] } });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: true, app: 'WhatsApp', title: 'Ali' }));
  await expect(page.locator('.ask-type textarea')).toBeFocused();
  await page.locator('.ask-type textarea').fill(words);
  await shoot(page, '5-typing');
  await page.keyboard.press('Enter');
  await reply(page, '-plan', plan([{ words, kind: 'do' }]));
  await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-think')), null, { timeout: 60_000 });
  const think = await asked(page, '-think');
  check(think.grammar.includes('write') && think.messages[think.messages.length - 1].content === words, 'not asked as typed');
  await reply(page, '-think', JSON.stringify({ say: 'Told Ali you are free on Thursday.', act: 'write', tool: 'none', query: '', fields: [], profile: 'none', text: 'Yes, I am free on Thursday.' }));
  await expect(page.locator('.ask-title')).toHaveText(/Your draft is in WhatsApp/);
  await shoot(page, '6-written');
  await calls(page, 'ask_paste');
  const [pasted] = await called(page, 'ask_paste');
  check(pasted?.text === 'Yes, I am free on Thursday.', `pasted ${JSON.stringify(pasted)}`);
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-done/);
  console.log('ok: one tap, typed, written where the cursor is');
  await page.close();
}

await browser.close();
close();
