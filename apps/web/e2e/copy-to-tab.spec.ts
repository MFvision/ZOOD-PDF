import { expect, type Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, test } from './helpers';

/**
 * Pages dragged from Organize onto another tab, and the next thing done before
 * they have arrived (row L53): the copy was given up, "The pages could not be
 * copied to that document.", or lost with the tab it was for.
 */
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const ONE = corpus('generated/chrome-cairo-mixed-invoice.pdf');
const OTHER = corpus('generated/raw-amiri-cid-identity-tounicode.pdf');

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const tiles = (page: Page) => page.locator('.organize-tile');
const failed = (page: Page) => page.getByText('The pages could not be copied to that document.');

/** THREE on screen in Organize, ONE in the tab after it, and the engine as slow as on a long file. */
async function start(page: Page, delay = 250): Promise<void> {
  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(ONE);
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(documentStatus(page)).toContainText('of 1');
  await tabs(page).nth(0).click();
  await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
  await chooseTool(page, 'Organize pages');
  await expect(tiles(page)).toHaveCount(3);
  await page.evaluate((ms) => {
    const post = Worker.prototype.postMessage as (...all: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...all: unknown[]) {
      setTimeout(() => post.apply(this, all), ms);
    };
  }, delay);
}

async function drag(page: Page, tile: number, onto: string): Promise<void> {
  const from = (await tiles(page).nth(tile).boundingBox())!;
  const to = (await page.locator(onto).first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 3 });
  await page.mouse.up();
}
const INVOICE_TAB = '[data-tab-drop]:has-text("invoice")';

test('the tab clicked at once shows the pages copied to it, and one Undo takes them out', async ({ page, stayLocal: _ }) => {
  await start(page);
  await drag(page, 0, INVOICE_TAB);
  await tabs(page).nth(1).click();
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tiles(page)).toHaveCount(2);
  await expect(failed(page)).toHaveCount(0);
  await expect(documentStatus(page)).toContainText('Edited');
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(tiles(page)).toHaveCount(1);
});

test('pages dragged one after the other are all copied', async ({ page, stayLocal: _ }) => {
  // Slower than the second drag takes.
  await start(page, 1000);
  await drag(page, 0, INVOICE_TAB);
  await drag(page, 1, INVOICE_TAB);
  await tabs(page).nth(1).click();
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tiles(page)).toHaveCount(3);
  await expect(failed(page)).toHaveCount(0);
});

test('the tab closed at once asks about the pages copied to it', async ({ page, stayLocal: _ }) => {
  await start(page);
  await drag(page, 0, INVOICE_TAB);
  await page.locator('.tab').filter({ hasText: 'invoice' }).getByRole('button', { name: /^Close/ }).click();
  const question = page.getByRole('dialog').filter({ hasText: 'invoice' });
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(tiles(page)).toHaveCount(2);
});

test('the tab they came from closed at once: they are copied', async ({ page, stayLocal: _ }) => {
  await start(page);
  await drag(page, 0, INVOICE_TAB);
  await page.locator('.tab').filter({ hasText: '3pages' }).getByRole('button', { name: /^Close/ }).click();
  await expect(tabs(page)).toHaveCount(1);
  await expect(tiles(page)).toHaveCount(2);
  await expect(failed(page)).toHaveCount(0);
});

test('another file opened at once: they are copied', async ({ page, stayLocal: _ }) => {
  await start(page);
  await drag(page, 0, INVOICE_TAB);
  // The app's own box: Organize has one of its own.
  await page.locator('input[type="file"].sr-only').last().setInputFiles(OTHER);
  await expect(tabs(page)).toHaveCount(3);
  await expect(failed(page)).toHaveCount(0);
  await tabs(page).filter({ hasText: 'invoice' }).click();
  await expect(tiles(page)).toHaveCount(2);
});

test('dragged to a tab of their own, and another tab clicked at once: the new tab is there', async ({ page, stayLocal: _ }) => {
  await start(page);
  await drag(page, 0, '[data-tab-drop="new"]');
  await tabs(page).filter({ hasText: 'invoice' }).click();
  await expect(tabs(page)).toHaveCount(3);
  await expect(tabs(page).filter({ hasText: 'invoice' })).toHaveAttribute('aria-selected', 'true');
  await expect(tiles(page)).toHaveCount(1);
});
