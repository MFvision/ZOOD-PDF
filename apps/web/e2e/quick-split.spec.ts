import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { test } from './helpers';
import { closed, openQuick, pdfOf, runButton, say, summary } from './quickHost';
import type { Lang } from './quickHost';

/**
 * The quick window's Split (the right-click menu and the ring open it), with
 * the real engine behind a stand-in for the desktop host. Rows A2, A3 and G3
 * of docs/bugs/BUGS.md: a 620-page file was split into 500 files and the
 * window said "All done"; a part with no pages was never mentioned; and the
 * "Pages in each file" box made 13 of Backspace and 3.
 *
 * What was written is read back page by page: every page says its own number.
 */

test.use({ viewport: { width: 760, height: 640 }, deviceScaleFactor: 2 });

/** The quick window at Split, on files of so many pages. */
async function openSplit(page: Page, lang: Lang, files: Record<string, number>) {
  const quick = await openQuick(page, lang, 'split', Object.fromEntries(Object.entries(files).map(([name, count]) => [name, pdfOf(count)])));
  // The document is open: its pages are there to cut between.
  await expect(page.locator('.quick-list')).toBeVisible();
  return quick;
}

const upTo = (count: number) => Array.from({ length: count }, (_, k) => k + 1);

/** One file for each part written in the list. */
const writeParts = (page: Page, parts: string) => page.locator('.quick-list').fill(parts);

/** A cut every so many pages: as many as the box says, one until it is changed. */
const cutEvery = (page: Page, lang: Lang) => page.getByRole('button', { name: say(lang, 'quick.cut.do'), exact: true }).click();

for (const lang of ['ar', 'en'] as const) {
  test.describe(`quick Split in ${lang === 'ar' ? 'Arabic' : 'English'}`, () => {
    test('620 pages, one page each: every page is in a file before it says all done', async ({ page, stayLocal: _ }) => {
      const quick = await openSplit(page, lang, { 'long.pdf': 620 });
      await cutEvery(page, lang);
      await runButton(page).click();
      await expect(summary(page)).toHaveText(say(lang, 'quick.allDone'), { timeout: 90_000 });
      expect(quick.written.flat()).toEqual(upTo(620));
      expect(quick.written).toHaveLength(620);
      expect(new Set(quick.names).size, 'every file has a name of its own').toBe(620);
    });

    test('the "pages in each file" box holds what is typed, and that is what is made', async ({ page, stayLocal: _ }) => {
      const quick = await openSplit(page, lang, { 'five.pdf': 5 });
      const box = page.getByLabel(say(lang, 'quick.split.everyLabel'));
      await box.click();
      await box.press('End');
      await box.press('Backspace');
      await expect(box).toHaveValue('');
      await box.press('3');
      await expect(box).toHaveValue('3');
      await runButton(page).click();
      await expect(summary(page)).toHaveText(say(lang, 'quick.allDone'));
      expect(quick.written).toEqual([[1, 2, 3], [4, 5]]);
    });

    test('a part with no pages in the file is named, and it is not "all done"', async ({ page, stayLocal: _ }) => {
      const quick = await openSplit(page, lang, { 'five.pdf': 5 });
      await writeParts(page, '1-2, 9-12');
      await runButton(page).click();
      await expect(summary(page)).toBeVisible();
      expect(quick.written).toEqual([[1, 2]]);
      await expect(summary(page)).not.toHaveText(say(lang, 'quick.allDone'));
      await expect(summary(page)).toContainText('9-12');
      // The window closes by itself after 1.2 s when all went well: this one stays to be read.
      await page.waitForTimeout(2_000);
      expect(await closed(page)).toBe(0);
    });

    test('a long list of parts is taken whole', async ({ page, stayLocal: _ }) => {
      const quick = await openSplit(page, lang, { 'many.pdf': 150 });
      await writeParts(page, upTo(150).join(', '));
      await runButton(page).click();
      await expect(summary(page)).toHaveText(say(lang, 'quick.allDone'));
      expect(quick.written).toEqual(upTo(150).map((number) => [number]));
    });

    test('stopped half way through the second file, it does not say all done', async ({ page, stayLocal: _ }) => {
      const quick = await openSplit(page, lang, { 'one.pdf': 1, 'three.pdf': 3 });
      await page.route('**/__host/write?name=three*', async (route) => {
        quick.hold(true);
        await route.fallback();
      }, { times: 1 });
      await cutEvery(page, lang);
      await runButton(page).click();
      await expect(page.locator('.quick-file').nth(1)).toContainText(say(lang, 'quick.split.detail', { part: 1, of: 3 }));
      await page.getByRole('button', { name: say(lang, 'batch.stop') }).click();
      quick.hold(false);
      await expect(summary(page)).toBeVisible();
      expect(quick.written.flat(), 'the second file is not finished').not.toHaveLength(4);
      await expect(summary(page)).not.toHaveText(say(lang, 'quick.allDone'));
    });
  });
}
