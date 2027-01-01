import { Buffer } from 'node:buffer';
import { expect, type Page } from '@playwright/test';
import { corpus, documentStatus, engineAnswersLate, openPdf, test } from './helpers';

/**
 * A file is being opened, and something else is done before it is ready:
 * another tab clicked, another file chosen, the document on screen closed.
 * The file was let go of then, and nothing said so (bug L77, 2027-01-01).
 * The engine answers late here, as it does on a slow or busy computer.
 */
const LATE = 500;
const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const ONE_PAGE = corpus('generated/chrome-cairo-mixed-invoice.pdf');
const CHOSEN = corpus('generated/raw-amiri-cid-identity-tounicode.pdf');
const CHOSEN_NAME = /raw-amiri-cid/;
const LONG = corpus('generated/perf-text-100-pages.pdf');
const PROTECTED = corpus('generated/variant-encrypted-aes256.pdf');
const PASSWORD = 'warraq';

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const choose = (page: Page, file: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) => page.locator('input[type="file"]').first().setInputFiles(file);

/** Two documents open, the second in front, and the engine slow from here on. */
async function twoOpen(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await choose(page, ONE_PAGE);
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText('of 1');
  await page.waitForTimeout(1000);
  await engineAnswersLate(page, LATE);
}

for (const wait of [0, 300] as const)
  test(`a file being opened has its tab when another tab is clicked ${wait} ms later`, async ({ page, stayLocal: _ }) => {
    await twoOpen(page);
    await choose(page, LONG);
    if (wait) await page.waitForTimeout(wait);
    await tabs(page).nth(0).click();
    await expect(tabs(page)).toHaveCount(3, { timeout: 20_000 });
    // The tab clicked last is the one in front.
    await expect(documentStatus(page)).toContainText('of 3', { timeout: 20_000 });
    await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    // And the file is there, whole, as soon as its tab is clicked; nothing in it is called changed.
    const chosen = tabs(page).filter({ hasText: /perf-text-100/ });
    await expect(chosen).not.toContainText('•');
    await chosen.click();
    await expect(documentStatus(page)).toContainText('of 100', { timeout: 20_000 });
    await expect(tabs(page)).toHaveCount(3);
  });

test('two files chosen one after the other both open, and one chosen twice has one tab', async ({ page, stayLocal: _ }) => {
  await twoOpen(page);
  await choose(page, CHOSEN);
  await page.waitForTimeout(100);
  await choose(page, LONG);
  await expect(tabs(page)).toHaveCount(4, { timeout: 20_000 });
  await expect(documentStatus(page)).toContainText('of 100');
  await tabs(page).filter({ hasText: CHOSEN_NAME }).click();
  await expect(documentStatus(page)).toContainText('of 1', { timeout: 20_000 });

  await page.getByRole('button', { name: /^Close raw-amiri-cid/ }).click();
  await expect(tabs(page)).toHaveCount(3);
  await page.waitForTimeout(4 * LATE);
  await choose(page, CHOSEN);
  await page.waitForTimeout(100);
  await choose(page, CHOSEN);
  await expect(tabs(page)).toHaveCount(4, { timeout: 20_000 });
  await page.waitForTimeout(6 * LATE);
  await expect(tabs(page)).toHaveCount(4);
});

// Both openings are overtaken and come to their tab at the same moment: each
// asked whether the file had one already before the other had made it (L112).
for (const then of ['another tab is clicked', 'another file is chosen'] as const)
  test(`a file chosen twice has one tab when ${then} before it is ready`, async ({ page, stayLocal: _ }) => {
    await twoOpen(page);
    await choose(page, LONG);
    await page.waitForTimeout(60);
    await choose(page, LONG);
    await page.waitForTimeout(60);
    const other = then === 'another file is chosen';
    if (other) await choose(page, CHOSEN);
    else await tabs(page).nth(0).click();
    const long = tabs(page).filter({ hasText: /perf-text-100/ });
    await expect(long.first()).toBeVisible({ timeout: 20_000 });
    // Long enough for a second one to have come.
    await page.waitForTimeout(6 * LATE);
    await expect(long).toHaveCount(1);
    await expect(tabs(page)).toHaveCount(other ? 4 : 3);
    await long.click();
    await expect(documentStatus(page)).toContainText('of 100', { timeout: 20_000 });
  });

test('a file being opened opens when the only document is closed before it is ready', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await page.waitForTimeout(1000);
  await engineAnswersLate(page, LATE);
  await choose(page, LONG);
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: /^Close chrome-notonaskh/ }).click();
  await expect(documentStatus(page)).toContainText('of 100', { timeout: 20_000 });
  await expect(tabs(page)).toHaveCount(1);
});

test('a protected file overtaken by a tab asks for its password when its tab is clicked, and only once', async ({ page, stayLocal: _ }) => {
  await twoOpen(page);
  await choose(page, PROTECTED);
  await page.waitForTimeout(100);
  await tabs(page).nth(0).click();
  await expect(tabs(page)).toHaveCount(3, { timeout: 20_000 });
  await expect(documentStatus(page)).toContainText('of 3', { timeout: 20_000 });
  const locked = tabs(page).filter({ hasText: /encrypted/ });
  await locked.click();
  const password = page.getByRole('dialog').locator('input[type="password"]');
  await password.fill(PASSWORD, { timeout: 20_000 });
  await password.press('Enter');
  await expect(locked).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
  await tabs(page).nth(0).click();
  await expect(documentStatus(page)).toContainText('of 3', { timeout: 20_000 });
  await locked.click();
  await expect(locked).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a file that cannot be read is named, also when another tab was clicked meanwhile', async ({ page, stayLocal: _ }) => {
  await twoOpen(page);
  await choose(page, { name: 'broken-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nnothing of a document is left here\n') });
  await page.waitForTimeout(100);
  await tabs(page).nth(0).click();
  await expect(page.getByRole('alert').filter({ hasText: 'broken-report' })).toBeVisible({ timeout: 20_000 });
  await expect(documentStatus(page)).toContainText('of 3', { timeout: 20_000 });
  await expect(tabs(page)).toHaveCount(2);
});
