import { expect } from '@playwright/test';
import { test } from './helpers';
import { closed, damagedScan, openQuick, runButton, say, summary } from './quickHost';

/**
 * The quick window's "Convert to PDF" with all the files in one PDF: a file
 * that could not be read was left out, and still ticked and counted in "All
 * done", so nobody knew a page was missing.
 */

test.use({ viewport: { width: 760, height: 640 }, deviceScaleFactor: 2 });

const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

for (const lang of ['ar', 'en'] as const) {
  test(`one PDF of three pictures, one of them damaged, in ${lang === 'ar' ? 'Arabic' : 'English'}: the damaged one is said not to be in it`, async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, lang, 'topdf', { 'one.png': PICTURE, 'damaged.png': Buffer.from('not a picture'), 'three.png': PICTURE });
    await page.getByRole('checkbox', { name: say(lang, 'quick.onePdf') }).check();
    await runButton(page, lang, 3).click();
    await expect(summary(page)).toBeVisible();
    expect(quick.written.map((pages) => pages.length), 'one PDF of the two good pictures').toEqual([2]);
    await expect(summary(page)).toHaveText(say(lang, 'quick.summary', { done: 2, failed: 1 }));
    await expect(page.locator('.quick-file-failed')).toHaveCount(1);
    await expect(page.locator('.quick-file-failed')).toContainText('damaged.png');
    await page.waitForTimeout(2_000);
    expect(await closed(page), 'the window stays to be read').toBe(0);
  });

  test(`a scan with a damaged page, in ${lang === 'ar' ? 'Arabic' : 'English'}: the PDF is made, and the scan is named, not "All done"`, async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, lang, 'topdf', { 'one.png': PICTURE, 'scan.tiff': damagedScan() });
    await page.getByRole('checkbox', { name: say(lang, 'quick.onePdf') }).check();
    await runButton(page, lang, 2).click();
    await expect(summary(page)).toBeVisible();
    expect(quick.written.map((pages) => pages.length), 'the picture and the page that reads').toEqual([2]);
    await expect(summary(page)).toContainText(say(lang, 'create.cutShort', { names: 'scan.tiff' }));
    await expect(summary(page)).not.toContainText(say(lang, 'quick.allDone'));
    await page.waitForTimeout(2_000);
    expect(await closed(page), 'the window stays to be read').toBe(0);
  });
}
