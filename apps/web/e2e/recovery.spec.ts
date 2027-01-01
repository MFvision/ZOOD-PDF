import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { INVOICE, chooseTool, corpus, documentStatus, engineAnswersLate, openPdf, test } from './helpers';

/**
 * Autosave's recovery copy, brought back after the app went away with work
 * unsaved. The work it brings back is still unsaved: the tab says so, and
 * closing it asks first. It once opened as if it had been saved, its copy was
 * dropped at once, and closing the tab threw the work away without a word.
 */
test('work restored from autosave stays unsaved until it is saved', async ({
  page,
  stayLocal: _,
}) => {
  // Autosave runs every minute: the clock is moved on rather than waited for.
  await page.clock.install();
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  await chooseTool(page, 'Organize');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Select all', exact: true }).click();
  await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(documentStatus(page)).toContainText('Edited');

  // A minute on, the copy is kept; then the window goes away unsaved.
  await page.clock.fastForward(65_000);
  const kept = () =>
    page.evaluate(async () =>
      // Only once the app has made it: an empty one made here would lack its store.
      !(await indexedDB.databases()).some((db) => db.name === 'zood-recovery')
        ? 0
        : new Promise<number>((resolve) => {
            const open = indexedDB.open('zood-recovery');
            open.onerror = () => resolve(0);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains('entries')) return resolve(0);
              const count = db.transaction('entries').objectStore('entries').count();
              count.onsuccess = () => resolve(count.result);
              count.onerror = () => resolve(0);
            };
          }),
    );
  await expect.poll(kept).toBe(1);
  await page.reload();
  const banner = page.locator('.banner-recovery');
  await banner.getByRole('button', { name: 'Restore' }).click();

  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toContainText('•');

  // Closing asks, rather than losing the work brought back.
  await page
    .getByRole('button', { name: /^Close / })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'Save the changes?' })).toBeVisible();
});

/**
 * After a crash the session brings the file back as it is on disk, in the tab
 * on screen; "Restore" then asked for a file that tab already showed, was
 * answered "already open", and the recovered copy was thrown away unread
 * (launch review, 2026-11-15). The recovered work now takes that tab.
 */
test('restoring over the same file, already on screen, shows the recovered work', async ({
  page,
  stayLocal: _,
}) => {
  const original = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
  await page.clock.install();
  await page.goto('/');
  await openPdf(page, original);
  await chooseTool(page, 'Organize');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Select all', exact: true }).click();
  await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(documentStatus(page)).toContainText('Edited');
  await page.clock.fastForward(65_000);

  // The size of the copy kept, once it is.
  const keptSize = () =>
    page.evaluate(async () =>
      !(await indexedDB.databases()).some((db) => db.name === 'zood-recovery')
        ? 0
        : new Promise<number>((resolve) => {
            const open = indexedDB.open('zood-recovery');
            open.onerror = () => resolve(0);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains('entries')) return resolve(0);
              const all = db.transaction('entries').objectStore('entries').getAll();
              all.onsuccess = () =>
                resolve(
                  (all.result as { value: { bytes: ArrayBuffer } }[])[0]?.value.bytes.byteLength ??
                    0,
                );
              all.onerror = () => resolve(0);
            };
          }),
    );
  await expect.poll(keptSize).toBeGreaterThan(0);
  const size = await keptSize();
  await page.reload();
  const banner = page.locator('.banner-recovery');
  await expect(banner).toBeVisible();

  // The file as it is on disk, on screen first (here the same name and the
  // same size as the copy, which is how a browser tells two files are one;
  // on the desktop it is the same path).
  const disk = readFileSync(original);
  expect(size).toBeGreaterThanOrEqual(disk.length);
  const padded = Buffer.concat([disk, Buffer.alloc(size - disk.length, 0x0a)]);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: basename(original), mimeType: 'application/pdf', buffer: padded });
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).not.toContainText('•');

  await banner.getByRole('button', { name: 'Restore' }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toContainText('•');
  // The copy stays, as this tab's own, until the work is saved: gone once it
  // was on screen, a second crash took it for good (break-test, 2026-12-31).
  await expect.poll(keptSize).toBe(size);
  const download = page.waitForEvent('download');
  await page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true }).click();
  await download;
  await expect.poll(keptSize).toBe(0);
});

/** On a slow computer, a tab clicked just after Restore dropped the work, and nothing said so (bug L77, 2027-01-01). */
test('work restored comes on screen also when another tab is clicked before it is ready', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  await chooseTool(page, 'Organize');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Select all', exact: true }).click();
  await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(documentStatus(page)).toContainText('Edited');
  await page.clock.fastForward(65_000);
  const kept = () =>
    page.evaluate(async () =>
      // Only once the app has made it: an empty one made here would lack its store.
      !(await indexedDB.databases()).some((db) => db.name === 'zood-recovery')
        ? 0
        : new Promise<number>((resolve) => {
            const open = indexedDB.open('zood-recovery');
            open.onerror = () => resolve(0);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains('entries')) return resolve(0);
              const count = db.transaction('entries').objectStore('entries').count();
              count.onsuccess = () => resolve(count.result);
              count.onerror = () => resolve(0);
            };
          }),
    );
  await expect.poll(kept).toBe(1);
  await page.reload();
  const banner = page.locator('.banner-recovery');
  await expect(banner).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await page.locator('input[type="file"]').first().setInputFiles(INVOICE);
  await expect(tabs).toHaveCount(1);
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/chrome-cairo-mixed-invoice.pdf'));
  await expect(tabs).toHaveCount(2);
  await page.waitForTimeout(1000);
  await engineAnswersLate(page);
  await banner.getByRole('button', { name: 'Restore' }).click();
  await page.waitForTimeout(200);
  await tabs.nth(0).click();
  await expect(tabs).toHaveCount(3, { timeout: 20_000 });
  await expect(tabs.filter({ hasText: 'notonaskh' })).toContainText('•');
  await expect(documentStatus(page)).toContainText('of 3', { timeout: 20_000 });
});
