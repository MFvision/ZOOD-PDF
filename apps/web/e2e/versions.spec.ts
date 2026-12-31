import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, activeMode, showWholePage, test } from './helpers';
import { ENGLISH, changed, drag, draw, marksOn, press, save, start, tool, words } from './markProof';
import type { Lang } from './markProof';

/**
 * File › Versions: the file as it was before each save, opened to look at,
 * put back, or deleted. It had no test of any kind (bug list, H20), and it is
 * where a person goes when a save was a mistake.
 */

const SQUARE = 5;

const sheet = (page: Page) => page.locator('dialog.versions-dialog');
/** The open documents' tabs: the comments' list beside the page has tabs of its own. */
const tabs = (page: Page) => page.getByRole('tablist', { name: /Open documents|المستندات المفتوحة/ }).getByRole('tab');
const items = (page: Page) => sheet(page).locator('.versions-item');
const squares = async (page: Page) => (await marksOn(page)).filter((mark) => mark.type === SQUARE).length;

async function openVersions(page: Page, lang: Lang): Promise<void> {
  await page.getByRole('menubar').getByRole('menuitem', { name: words(lang, 'menu.file'), exact: true }).click();
  await page.getByRole('menuitem', { name: words(lang, 'versions.menu') }).click();
  await expect(sheet(page)).toHaveJSProperty('open', true);
}

/** Draws one more rectangle on the page, lower each time, clear of the small menu under the one before. */
async function rectangle(page: Page, lang: Lang, n: number): Promise<void> {
  // The tool stays in hand after a drawing: pressed again it would be put down.
  if ((await activeMode(page)) === 'pointerMode') await press(page, lang, 'action.rectangle');
  await drag(page, [0.2, 0.5 + n * 0.2], [0.5, 0.57 + n * 0.2]);
  await expect.poll(() => squares(page)).toBe(n + 1);
}

for (const lang of ['en', 'ar'] as const) {
  const file = lang === 'ar' ? INVOICE : ENGLISH;

  test(`${lang === 'ar' ? 'Arabic' : 'English'}: after two saves, each earlier version opens as it was, and one put back is what the next save writes`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, file);
    await showWholePage(page);
    // Nothing saved yet: it says so.
    await openVersions(page, lang);
    await expect(sheet(page)).toContainText(words(lang, 'versions.none'));
    await sheet(page).getByRole('button', { name: words(lang, 'versions.done'), exact: true }).click();

    await tool(page, lang, 'tool.comment');
    await rectangle(page, lang, 0);
    const first = await save(page, `versions-${lang}-1`);
    await rectangle(page, lang, 1);
    await save(page, `versions-${lang}-2`);

    // Two saves, two versions: the newest first, the file as it was opened last.
    await openVersions(page, lang);
    await expect(items(page)).toHaveCount(2);

    // The older one opens in a tab of its own: the file with nothing drawn on it.
    await items(page).nth(1).getByRole('button', { name: words(lang, 'versions.open'), exact: true }).click();
    await expect(tabs(page)).toHaveCount(2);
    await expect.poll(() => squares(page)).toBe(0);
    await tabs(page).first().click();
    await expect.poll(() => squares(page)).toBe(2);

    // The newer one put back: one rectangle, and the document says it is not saved.
    await openVersions(page, lang);
    await items(page).nth(0).getByRole('button', { name: words(lang, 'versions.restore'), exact: true }).click();
    await expect(page.getByText(words(lang, 'versions.restored'))).toBeVisible();
    await expect.poll(() => squares(page)).toBe(1);
    await expect(page.getByRole('toolbar').locator('.toolbar-title')).toContainText(words(lang, 'shell.edited'));
    const back = await save(page, `versions-${lang}-back`);
    expect(changed(await draw(first), await draw(back)), 'the page is the one of the first save').toBeNull();
    // Putting one back loses nothing: what it took the place of is a version too.
    await openVersions(page, lang);
    await expect(items(page)).toHaveCount(3);

    // One deleted goes, and stays gone; the rest are there after the app is started again.
    await items(page).nth(0).getByRole('button').last().click();
    await expect(items(page)).toHaveCount(2);
    await start(page, lang, file);
    await openVersions(page, lang);
    await expect(items(page)).toHaveCount(2);
  });
}

test('the oldest version kept is the opened file, byte for byte', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.comment');
  await rectangle(page, 'en', 0);
  await save(page, 'versions-bytes-1');
  await openVersions(page, 'en');
  await expect(items(page)).toHaveCount(1);
  await items(page).first().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => squares(page)).toBe(0);
  const copy = await save(page, 'versions-bytes-copy');
  expect(readFileSync(copy).equals(readFileSync(ENGLISH))).toBe(true);
});

test('with versions off, the sheet says so and leads to the switch', async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('e2e.off')) {
      sessionStorage.setItem('e2e.off', '1');
      localStorage.setItem('zood.settings', JSON.stringify({ versions: 0, hiddenHomeSections: [] }));
    }
  });
  await start(page, 'en', ENGLISH);
  await openVersions(page, 'en');
  await expect(sheet(page)).toContainText(words('en', 'versions.off'));
  await sheet(page).getByRole('button', { name: words('en', 'versions.turnOn') }).click();
  await expect(page.locator('dialog.prefs-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('.prefs-page')).toContainText(words('en', 'prefs.versions'));
});
