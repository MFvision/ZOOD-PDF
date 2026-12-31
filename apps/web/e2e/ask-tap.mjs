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
  // An English window is read in English: Arabic with English alone took «Hi Mohammed,» for «1008106٠ Hi»
  // on GitHub's machine and for «Mohammed, أ» on another (`ask/read.ts`).
  // Its sentences in English and in order are the proof; a mark or two taken for an Arabic letter on another machine is not a failure.
  const stray = (read.match(/[ء-ي٠-٩]/g) ?? []).length;
  check(/Hi Mohammed/.test(read) && /confirm when invoice 20431/i.test(read) && stray <= 2, `the window was not read: ${user.content}`);
  if (read !== 'From: Sara Ahmed\nHi Mohammed,\nCould you confirm when invoice 20431 will be paid?\nThanks, Sara') console.log(`note: the English window was not read word for word: ${JSON.stringify(read)}`);
  check(system.content.includes('Operations Manager at ZOOD') && system.content.includes('Best regards'), 'the writing style was not given');
  check(think.screen === false && think.grammar.includes('suggest'), 'not asked as a draft');
  check(system.content.includes('Write "say" and "ideas" in English'), 'the model was not told the person’s language');
  check(think.maxMs > 0, 'the draft has no time limit');
  await reply(page, '-draft', answer);
  await expect(page.locator('.ask-title')).toHaveText(/Your draft is in Outlook/);
  await shoot(page, '2-placed');
  const [pasted] = await called(page, 'ask_paste');
  check(pasted?.text === draft, `pasted ${JSON.stringify(pasted)}`);
  // Write it again: the first draft is undone, then a new one is pasted. The first goes with the request,
  // to be written in other words: asked the same way, the model writes the same draft word for word.
  await page.locator('.ask-cancel', { hasText: 'Write it again' }).click();
  await thinks(page, '-draft');
  const another = (await asked(page, '-draft')).messages[1].content;
  check(another.includes('asked for another one') && another.includes('The invoice will be paid on [date]'), `"Write it again" did not carry the draft before: ${another}`);
  await reply(page, '-draft', answer);
  await page.waitForFunction(() => globalThis.__calls.filter((c) => c.cmd === 'ask_paste').length === 2);
  const order = await page.evaluate(() => globalThis.__calls.map((c) => c.cmd).filter((cmd) => cmd === 'ask_undo' || cmd === 'ask_paste'));
  check(JSON.stringify(order) === JSON.stringify(['ask_paste', 'ask_undo', 'ask_paste']), `order ${order}`);
  console.log('ok: double tap read the English window in English, drafted in the person’s way, pasted, and wrote it again');
  await page.close();
}

// 1b. Double tap in an Arabic email with an English line in it: the Arabic lines are read as Arabic, the English one in English.
{
  const page = await island({
    window: { app: 'Outlook', title: 'رد: الفاتورة 20431', rtl: true, lines: ['من: سارة أحمد', 'مرحبًا محمد،', 'متى سيتم دفع الفاتورة 20431؟', 'Sent from Outlook for Windows'] },
  });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'رد: الفاتورة 20431' }));
  await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')), null, { timeout: 60_000 });
  const think = await asked(page, '-draft');
  const read = windowOf(think.messages[1].content);
  check(/الفاتورة/.test(read) && /20431/.test(read) && /Sent from Outlook/.test(read), `the Arabic window was not read: ${think.messages[1].content}`);
  if (!/متى سيتم دفع الفاتورة 20431/.test(read)) console.log(`note: the Arabic window was not read word for word: ${JSON.stringify(read)}`);
  console.log('ok: an Arabic window is read as Arabic, and its English line in English');
  await page.close();
}

// 1c. A reply that names an amount the window does not hold, or that speaks to the person as an assistant, is
// shown first and pasted only when the person says so.
{
  const waits = (page) => page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')), null, { timeout: 60_000 });
  const quote = { app: 'Outlook', title: 'Quote request', lines: ['From: Omar Al-Zahrani', 'We would like to buy 20 licences.', 'What is the price per licence?'] };
  const page = await island({ window: quote });
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'Quote request' }));
  await waits(page);
  const priced = 'Dear Omar,\nOur price is $50 per licence for the 20 licences.\nBest regards,\nMohammed';
  await reply(page, '-draft', JSON.stringify({ kind: 'reply', say: 'Replied with the price.', text: priced, ideas: [] }));
  await expect(page.locator('.ask-title')).toHaveText(/Check it first/);
  await expect(page.locator('.ask-detail')).toContainText('$50');
  await expect(page.locator('.ask-held')).toHaveText(priced);
  await shoot(page, '2c-held-amount');
  check((await called(page, 'ask_paste')).length === 0, 'a reply with a made-up price was pasted');
  // Written again, as a note to the person this time: it waits too.
  await page.locator('.ask-cancel', { hasText: 'Write it again' }).click();
  await thinks(page, '-draft');
  check((await asked(page, '-draft')).messages[1].content.includes('$50 per licence'), 'the held draft did not go with "Write it again"');
  await reply(page, '-draft', JSON.stringify({ kind: 'reply', say: 'Ready.', text: 'I can draft a reply to Omar for you. Would you like me to include a price?', ideas: [] }));
  await expect(page.locator('.ask-detail')).toContainText('note to you');
  await shoot(page, '2c-held-note');
  check((await called(page, 'ask_paste')).length === 0, 'a note to the person was pasted');
  check((await called(page, 'ask_undo')).length === 0, 'a draft that was never pasted was undone');
  // The person may still paste it.
  await page.locator('.ask-do', { hasText: 'Paste it' }).click();
  await calls(page, 'ask_paste');
  await expect(page.locator('.ask-title')).toHaveText(/Your draft is in Outlook/);
  await page.close();
  // An amount the window itself holds is the sender's, not the model's: pasted straight away.
  const total = await island({ window: { app: 'Outlook', title: 'Invoice', lines: ['From: Omar Al-Zahrani', 'Please confirm the total of SAR 4,750 for invoice 20431.'] } });
  await total.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'Invoice' }));
  await waits(total);
  await reply(total, '-draft', JSON.stringify({ kind: 'reply', say: 'Confirmed the total.', text: 'Hi Omar,\nI confirm the total of 4,750 SAR for invoice 20431.', ideas: [] }));
  await expect(total.locator('.ask-title')).toHaveText(/Your draft is in Outlook/);
  check((await called(total, 'ask_paste')).length === 1, 'a reply with the window’s own amount was not pasted');
  // A phone number, an address or a calendar date that is in nothing it was given is the model's own too.
  const call = await island({ window: { app: 'Outlook', title: 'Contract', lines: ['From: Omar Al-Zahrani', 'When will you send the signed contract?'] } });
  await call.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'Contract' }));
  await waits(call);
  await reply(call, '-draft', JSON.stringify({ kind: 'reply', say: 'Replied.', text: 'Hi Omar,\nI will send it on 14 March. Call me on 0551234567.', ideas: [] }));
  await expect(call.locator('.ask-title')).toHaveText(/Check it first/);
  await expect(call.locator('.ask-detail')).toContainText('14 March · 0551234567');
  check((await called(call, 'ask_paste')).length === 0, 'a reply with a made-up phone number was pasted');
  await call.close();
  console.log('ok: a reply with a made-up amount, phone number or date, or one that speaks to the person, waits to be checked');
  await total.close();
}

// 2. Double tap on a document, in Arabic: ideas, and one asked with a press.
{
  const page = await island(
    { window: { app: 'Chrome', title: 'Lease agreement', lines: ['Lease agreement', 'The tenant pays the rent every month.'] } },
    { locale: 'ar' },
  );
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Chrome', title: 'Lease agreement' }));
  await page.waitForFunction(() => globalThis.__pending().some((id) => id.endsWith('-draft')), null, { timeout: 60_000 });
  const drafted = await asked(page, '-draft');
  const first = windowOf(drafted.messages[1].content);
  // The app is in Arabic and the window in English: the ideas the island shows are asked for in Arabic.
  check(drafted.messages[0].content.includes('Write "say" and "ideas" in Arabic'), 'an Arabic app did not ask for Arabic ideas');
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
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-answered/);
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
  await expect(page.locator('.ask-steps > li')).toHaveClass(/is-answered/);
  console.log('ok: one tap, typed, written where the cursor is');
  await page.close();
}

await browser.close();
close();
