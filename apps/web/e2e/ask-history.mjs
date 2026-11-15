// Ask ZOOD's request history in Settings › AI, drawn by the real interface with the desktop host stood
// in for (`askHost.mjs`): the island's History button opens it and lights it, every request shows
// its ticks, its answer and its files, a file opens from here (or is said to be gone), the list is
// searched, one request is deleted, and all of them cleared after a question.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-history.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { called, check, launch, openEditor, serveDist } from './askHost.mjs';

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();
const shoot = async (page, name) => {
  if (!out) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`) });
};

const KEY = 'warraq.ask.journal.v1';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const now = Date.now();
const sheet = {
  path: '/Users/me/Documents/ZOOD PDF/The best three wireless mice.xlsx',
  name: 'The best three wireless mice.xlsx',
};
const smaller = { path: '/docs/Contract (smaller).pdf', name: 'Contract (smaller).pdf' };
const table = [
  'Best pick: Logitech MX Master 3S, the quietest clicks and the longest battery of the three.',
  '',
  '| Mouse | Price | Why | Page |',
  '|---|---|---|---|',
  '| Logitech MX Master 3S | 399 SAR | Quiet clicks, 70 days of battery | https://www.amazon.sa/dp/B09HM94VDS |',
  '| Razer Pro Click Mini | 289 SAR | Small, silent switches | https://www.jarir.com/razer-pro-click-mini.html |',
  '| Microsoft Bluetooth Ergonomic | 199 SAR | Cheapest, comfortable thumb rest | https://www.extra.com/en-sa/microsoft-ergonomic |',
  '',
  'Prices are as the pages showed them today.',
].join('\n');
/** Fifteen requests: three that matter here and twelve older ones behind "Show older". */
const journal = {
  turns: [
    ...Array.from({ length: 12 }, (_, n) => ({
      at: now - (20 - n) * DAY,
      words: `older question ${n + 1} about the budget`,
      say: '',
      text: `Older answer ${n + 1}.`,
      steps: [{ label: 'Answer', end: 'done', note: 'Written to its end, in English.' }],
    })),
    {
      at: now - 3 * DAY,
      words: 'what is the capital of Japan?',
      say: '',
      text: 'Tokyo.',
      steps: [{ label: 'Answer', end: 'done', note: 'Written to its end, in English.' }],
    },
    {
      at: now - DAY,
      words: 'find the best three wireless mice and keep them as excel',
      say: '2 of 2 done',
      text: table,
      steps: [
        {
          label: 'Search the web · find the best three wireless mice',
          end: 'done',
          note: 'Results found: 6. Pages read: 3. Rows with a real link: 3.',
        },
        {
          label: 'Keep as Excel',
          end: 'done',
          note: 'On the disk and opens: The best three wireless mice.xlsx (9 KB).',
        },
      ],
      files: [sheet],
    },
    {
      at: now - 5 * MINUTE,
      words: 'اضغط هذا الملف ولخّص لي العقد',
      say: 'تم 1 من 2',
      text: '',
      steps: [
        { label: 'ضغط · اضغط هذا الملف', end: 'done', note: 'الملفات الناتجة: 1.' },
        {
          label: 'جواب · لخّص لي العقد',
          end: 'failed',
          note: 'أُوقف عند حد 3 د قبل اكتمال الجواب.',
        },
      ],
      files: [smaller],
    },
  ],
  facts: [{ at: now - 9 * DAY, text: 'My manager is Khalid' }],
};
const kept = (page) => page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key)), KEY);
/** A case that fails says what the window showed: the dialogs open, and the history as it stood. */
const tell = async (page, error) => {
  const shown = await page
    .evaluate(() => ({
      open: [...globalThis.document.querySelectorAll('dialog[open]')].map(
        (dialog) => dialog.querySelector('h1,h2,h3')?.textContent ?? '',
      ),
      history: globalThis.document.querySelector('.ask-history')?.innerText.slice(0, 500) ?? null,
    }))
    .catch(() => null);
  console.error('the window showed:', JSON.stringify(shown));
  if (out) await page.screenshot({ path: join(out, 'failed.png') }).catch(() => undefined);
  throw error;
};
const turns = (page) => page.locator('.ask-history-turn');
/** The island's History button, as the host passes it to the editor's window. */
const openHistory = async (page, request, label) => {
  await page.evaluate(
    ([id, words]) =>
      globalThis.__emit('ask://command', {
        request: id,
        step: { id: 'setting', setting: 'askHistory', value: null, label: words },
        mode: 'do',
      }),
    [request, label],
  );
  await expect(page.locator('.ask-history')).toBeVisible();
};

// 1. In English: opened from the island, read, searched, a file opened, one deleted, all cleared.
{
  const page = await openEditor(browser, base, {
    storage: { [KEY]: journal },
    gone: [smaller.name],
  });
  try {
    await openHistory(page, 7, 'Request history');
    // Settings is at its AI page, the history's heading in view and lit while the island says so.
    await expect(page.locator('.ask-history .prefs-subhead')).toHaveText('Request history');
    await expect(page.locator('.ask-history .prefs-subhead')).toBeInViewport();
    // Once the page has come to rest, the light is on the heading with what it says, and the window
    // itself has not been scrolled.
    await expect(page.locator('.ask-spot')).toBeVisible();
    const lit = () =>
      page.evaluate(() => {
        const box = (selector) => globalThis.document.querySelector(selector).getBoundingClientRect();
        const part = box('.ask-history .prefs-part');
        const spot = box('.ask-spot');
        return Math.max(Math.abs(spot.top - (part.top - 6)), Math.abs(spot.left - (part.left - 6)), Math.abs(spot.bottom - (part.bottom + 6)));
      });
    await expect.poll(lit, { timeout: 2000, message: 'the light is off its heading' }).toBeLessThanOrEqual(1);
    check((await page.evaluate(() => globalThis.document.querySelector('dialog.prefs-dialog').scrollTop)) === 0, 'the Settings window itself was scrolled');
    await shoot(page, '1-opened');
    await page.waitForFunction(
      () => globalThis.__calls.some((c) => c.cmd === 'ask_relay_reply'),
      null,
      { timeout: 10_000 },
    );
    const [answer] = await called(page, 'ask_relay_reply');
    check(
      answer.request === 7 && answer.answer.ran === true,
      `the island was told ${JSON.stringify(answer)}`,
    );

    // The newest ten, the newest first, with how many there are.
    await expect(page.locator('.ask-history-count')).toHaveText('Requests: 15');
    await expect(turns(page)).toHaveCount(10);
    const first = turns(page).nth(0);
    await expect(first.locator('.ask-history-words')).toHaveText('اضغط هذا الملف ولخّص لي العقد');
    await expect(first.locator('.ask-history-when')).toHaveText(/^Today, /);
    await expect(turns(page).nth(1).locator('.ask-history-when')).toHaveText(/^Yesterday, /);
    // Its steps: a tick with its proof, a cross with its reason.
    await expect(first.locator('.ask-history-steps > li')).toHaveCount(2);
    await expect(first.locator('.ask-history-steps > li').nth(0)).toHaveClass(/is-done/);
    await expect(first.locator('.ask-history-steps > li').nth(1)).toHaveClass(/is-failed/);
    await expect(first.locator('.ask-history-steps > li').nth(1)).toContainText(
      'أُوقف عند حد 3 د قبل اكتمال الجواب.',
    );
    await expect(first.locator('.ask-history-mark').nth(1)).toHaveAttribute(
      'aria-label',
      'Not done',
    );
    // A file that has gone since is said so, beside it.
    await first.locator('.ask-history-files button', { hasText: 'Open' }).click();
    await expect(first.locator('.ask-history-gone')).toHaveText('That file is not there any more.');

    // The search's request: its table drawn, its pages as their sites' names, and its sheet opens.
    const mice = turns(page).nth(1);
    await expect(mice.locator('.ask-table tbody tr')).toHaveCount(3);
    await expect(mice.locator('.ask-link').first()).toHaveText('amazon.sa');
    await expect(mice.locator('.ask-history-answer')).toHaveClass(/is-folded/);
    await mice.locator('.prefs-link', { hasText: 'Show the whole answer' }).click();
    await expect(mice.locator('.ask-history-answer')).not.toHaveClass(/is-folded/);
    await expect(mice.locator('.ask-history-answer')).toContainText(
      'Prices are as the pages showed them today.',
    );
    await shoot(page, '2-whole-answer');
    await mice.locator('.ask-history-files button', { hasText: 'Open' }).click();
    await mice.locator('.ask-history-files button', { hasText: 'Show in folder' }).click();
    const opened = (await called(page, 'ask_made_open')).filter((one) => one.path === sheet.path);
    check(
      opened.length === 2 && opened[0].reveal === false && opened[1].reveal === true,
      `opened ${JSON.stringify(opened)}`,
    );
    await expect(mice.locator('.ask-history-gone')).toHaveCount(0);
    await mice.locator('.prefs-link', { hasText: 'Show less' }).click();
    await expect(mice.locator('.ask-history-answer')).toHaveClass(/is-folded/);

    // Searched by its words, by a file's name, in Arabic, and by nothing it holds.
    const search = page.locator('.ask-history-search input');
    await search.fill('wireless mice');
    await expect(turns(page)).toHaveCount(1);
    await expect(page.locator('.ask-history-count')).toHaveText('Requests: 1');
    await search.fill('smaller');
    await expect(turns(page)).toHaveCount(1);
    await expect(turns(page).first().locator('.ask-history-file')).toHaveText(smaller.name);
    await search.fill('العقد');
    await expect(turns(page)).toHaveCount(1);
    await search.fill('budget');
    await expect(turns(page)).toHaveCount(10);
    await expect(page.locator('.ask-history-count')).toHaveText('Requests: 12');
    await search.fill('zebra crossing');
    await expect(turns(page)).toHaveCount(0);
    await expect(page.locator('.ask-history-note')).toHaveText('Nothing matches.');
    await shoot(page, '3-nothing-matches');
    await search.fill('');

    // The older ones come with "Show older".
    await page.locator('.ask-history-more').click();
    await expect(turns(page)).toHaveCount(15);
    await expect(page.locator('.ask-history-more')).toHaveCount(0);

    // One request deleted: gone from the list and from what is kept; the kept fact stays.
    await turns(page).nth(0).locator('.ask-history-head button').click();
    await expect(turns(page)).toHaveCount(14);
    await expect(turns(page).nth(0).locator('.ask-history-words')).toHaveText(
      'find the best three wireless mice and keep them as excel',
    );
    let stored = await kept(page);
    check(
      stored.turns.length === 14 && stored.facts.length === 1,
      `kept ${stored.turns.length} requests and ${stored.facts.length} facts`,
    );

    // Clear the history asks first; Cancel leaves it, the button clears the requests and keeps the facts.
    await page.locator('.ask-history-bar .prefs-button.is-danger').click();
    const question = page.getByRole('dialog', { name: 'Clear the history' });
    await expect(question).toContainText('The files Ask ZOOD made stay where they are');
    await shoot(page, '4-clear-question');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(turns(page)).toHaveCount(14);
    await page.locator('.ask-history-bar .prefs-button.is-danger').click();
    await page
      .getByRole('dialog', { name: 'Clear the history' })
      .getByRole('button', { name: 'Clear the history' })
      .click();
    await expect(turns(page)).toHaveCount(0);
    await expect(page.locator('.ask-history-note')).toHaveText('No requests yet.');
    stored = await kept(page);
    check(
      stored.turns.length === 0 && stored.facts.length === 1,
      `after clearing: ${stored.turns.length} requests, ${stored.facts.length} facts`,
    );
    await expect(
      page.locator('.prefs-row-label', { hasText: 'My manager is Khalid' }),
    ).toBeVisible();
    await shoot(page, '5-cleared');
    console.log(
      'ok: History opens from the island, shows the ticks, the answer and the files, opens them, is searched, and is deleted from and cleared',
    );
  } catch (error) {
    await tell(page, error);
  }
  await page.close();
}

// 2. In Arabic, and a request the island keeps while Settings is open shows without closing it.
{
  const page = await openEditor(browser, base, { storage: { [KEY]: journal } }, { locale: 'ar' });
  try {
    await openHistory(page, 8, 'سجل الطلبات');
    await expect(page.locator('.ask-history .prefs-subhead')).toHaveText('سجل الطلبات');
    await expect(page.locator('.ask-history-count')).toHaveText('الطلبات: 15');
    check(
      (await page.locator('.ask-history').evaluate((el) => globalThis.getComputedStyle(el).direction)) ===
        'rtl',
      'the history is not right to left',
    );
    const first = turns(page).nth(0);
    await expect(first.locator('.ask-history-mark').nth(0)).toHaveAttribute('aria-label', 'تم');
    await expect(first.locator('.ask-history-files button').first()).toHaveText('افتح');
    // An English request inside the Arabic page reads left to right.
    check(
      (await turns(page)
        .nth(1)
        .locator('.ask-history-words')
        .evaluate((el) => globalThis.getComputedStyle(el).direction)) === 'ltr',
      'an English request is not left to right',
    );
    await shoot(page, '6-arabic');
    // Kept by the island, in its own window: the list has it at once.
    await page.evaluate(
      ([key, at]) => {
        const stored = JSON.parse(globalThis.localStorage.getItem(key));
        stored.turns.push({
          at,
          words: 'كم عدد أيام السنة؟',
          say: '',
          text: '365 يومًا.',
          steps: [{ label: 'جواب', end: 'done', note: 'كُتب إلى آخره، بالعربية.' }],
        });
        const value = JSON.stringify(stored);
        globalThis.localStorage.setItem(key, value);
        globalThis.dispatchEvent(
          new globalThis.StorageEvent('storage', { key, newValue: value, storageArea: globalThis.localStorage }),
        );
      },
      [KEY, Date.now()],
    );
    await expect(page.locator('.ask-history-count')).toHaveText('الطلبات: 16');
    await expect(turns(page).nth(0).locator('.ask-history-words')).toHaveText('كم عدد أيام السنة؟');
    console.log('ok: History in Arabic, right to left, and a request kept meanwhile shows at once');
  } catch (error) {
    await tell(page, error);
  }
  await page.close();
}

await browser.close();
close();
