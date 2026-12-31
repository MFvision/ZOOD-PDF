import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, fieldValues, test } from './helpers';

/**
 * A file shared to ZOOD PDF on Android (`arrivals/`): it opens with the quick
 * options over it (sign, autofill, summarize, ask), and several shared at once
 * each open in a tab of their own; they used to go to Combine. The Android
 * host is played by what `apps/android`'s shim leaves on the page: its mark,
 * and the call that hands the files over.
 */
const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const MIXED = corpus('generated/chrome-cairo-mixed-invoice.pdf');
const FORM = corpus('generated/acroform-pdflib-arabic-fields.pdf');
const LOCKED = corpus('generated/variant-encrypted-aes256.pdf');

test.use({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true });

async function androidApp(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__ZOOD_ANDROID__ = { version: 'test', editor: true };
  });
  await page.goto('/');
  await expect(page.locator('.shell')).toBeVisible();
}

async function share(page: Page, files: { name: string; path: string }[]) {
  await page.waitForFunction(() => typeof (window as unknown as Record<string, unknown>).__zoodOpenFiles === 'function');
  await page.evaluate(
    (list) => {
      const made = list.map(({ name, data }) => new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: 'application/pdf' }));
      (window as unknown as { __zoodOpenFiles: (files: File[]) => void }).__zoodOpenFiles(made);
    },
    files.map(({ name, path }) => ({ name, data: readFileSync(path).toString('base64') })),
  );
}

const bar = (page: Page) => page.getByRole('group', { name: 'Quick options' });
const option = (page: Page, name: string) => bar(page).getByRole('button', { name, exact: true });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');

test('one shared file opens with quick options a finger can press, until they are put away', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await share(page, [{ name: 'report.pdf', path: THREE_PAGES }]);
  await expect(bar(page)).toBeVisible({ timeout: 30_000 });
  for (const name of ['Sign', 'Summarize', 'Ask AI', 'Hide quick options']) {
    const box = await option(page, name).boundingBox();
    expect(box?.height, name).toBeGreaterThanOrEqual(44);
  }
  // All on one line, the cross too.
  const tops = await bar(page).getByRole('button').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)));
  expect(Math.max(...tops) - Math.min(...tops), String(tops)).toBeLessThan(10);
  // No field to type in: Autofill is not offered.
  await expect(option(page, 'Autofill')).toHaveCount(0);
  // Nothing scrolls the page sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: 'test-results/shared-one.png' });

  await option(page, 'Hide quick options').click();
  await expect(bar(page)).toHaveCount(0);
});

test('Sign starts a signature', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await share(page, [{ name: 'report.pdf', path: THREE_PAGES }]);
  await option(page, 'Sign').click();
  // The pad to draw it on, the first time; there is nothing kept to choose from.
  await expect(page.locator('embedpdf-container').locator('canvas[style*="touch-action"]').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/shared-sign.png' });
});

test('Summarize puts the request in the chat, and Ask opens it', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await share(page, [{ name: 'report.pdf', path: THREE_PAGES }]);
  await option(page, 'Summarize').click();
  await expect(page.locator('.pane-end')).toContainText('Summarize this document: one or two sentences');
  await page.screenshot({ path: 'test-results/shared-summary.png' });
  await page.locator('.pane-end').getByRole('button', { name: 'Close pane' }).click();
  await option(page, 'Ask AI').click();
  await expect(page.locator('.pane-end').getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
});

test('Autofill proposes the saved details at once, and fills the form', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  await sheet.getByLabel('Nationality').fill('سعودي');
  await sheet.getByRole('button', { name: 'Save my details' }).click();
  await expect(sheet).toContainText('Saved on this device.');
  await sheet.getByRole('button', { name: 'Close' }).click();

  await share(page, [{ name: 'form.pdf', path: FORM }]);
  await option(page, 'Autofill').click();
  const details = page.locator('.pane-end').getByRole('group', { name: 'My details' });
  await expect(details.getByRole('list', { name: 'Proposed values' }).locator('li')).toHaveCount(1);
  await expect(details.getByRole('list', { name: 'Proposed values' })).toBeInViewport();
  await page.screenshot({ path: 'test-results/shared-autofill.png' });
  await details.getByRole('button', { name: 'Fill 1 fields', exact: true }).click();
  await expect.poll(() => fieldValues(page)).toContain('سعودي');
});

test('several shared files each open in a tab, each with its options', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await share(page, [
    { name: 'report.pdf', path: THREE_PAGES },
    { name: 'invoice.pdf', path: MIXED },
  ]);
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.locator('.shell-body')).not.toHaveAttribute('data-tool', 'combine');
  await expect(bar(page)).toBeVisible();
  await option(page, 'Hide quick options').click();
  await expect(bar(page)).toHaveCount(0);
  await tabs(page).filter({ hasText: 'report' }).click();
  await expect(bar(page)).toBeVisible();

  // Shared while a document is open: the new ones join it.
  await share(page, [{ name: 'form.pdf', path: FORM }]);
  await expect(tabs(page)).toHaveCount(3);
  await expect(option(page, 'Autofill')).toBeVisible();
});

test('a protected file has its options once its password is given', async ({ page, stayLocal: _ }) => {
  await androidApp(page);
  await share(page, [{ name: 'locked.pdf', path: LOCKED }]);
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await page.locator('input[type="password"]').fill('warraq');
  await page.keyboard.press('Enter');
  await expect(bar(page)).toBeVisible();
});

test('a damaged file among those shared is said, and the others still open', async ({ page, stayLocal: _ }) => {
  const broken = join(tmpdir(), 'shared-broken.pdf');
  writeFileSync(broken, 'this is not a PDF at all');
  await androidApp(page);
  await share(page, [
    { name: 'broken.pdf', path: broken },
    { name: 'report.pdf', path: THREE_PAGES },
  ]);
  await expect(tabs(page).filter({ hasText: 'report' })).toHaveCount(1);
  await expect(bar(page)).toBeVisible();
  await expect(page.locator('.banner-error')).toContainText('“broken” could not be opened');
});

test('nothing of this shows in a browser', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await page.setInputFiles('input[type="file"]', THREE_PAGES);
  await expect(page.locator('embedpdf-container')).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});
