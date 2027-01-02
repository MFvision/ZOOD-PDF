import { basename } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, openPdf, test } from './helpers';
import { closeSettings, openSettings } from './settingsProof';

/**
 * Settings › History and privacy › Clear everything. It emptied the lists it
 * shows, and the name of every file whose zoom was changed stayed on the
 * device in a list nobody sees; so did the cloud files opened lately, with
 * their pictures, and what the model wrote of a document (L222, 2027-01-02).
 */

const STEM = basename(INVOICE).replace(/\.pdf$/, '');
const CLOUD = 'Salaries of the cloud';

/** The places in this browser's storage that name `words`. */
const naming = (page: Page, words: string) =>
  page.evaluate(async (wanted) => {
    const found = Object.entries(localStorage).filter(([key, value]) => `${key} ${value}`.includes(wanted)).map(([key]) => key);
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((done, failed) => {
        const opening = indexedDB.open(name);
        opening.onsuccess = () => done(opening.result);
        opening.onerror = () => failed(opening.error);
      });
      for (const store of db.objectStoreNames) {
        const all = db.transaction(store).objectStore(store);
        const held = await Promise.all([all.getAllKeys(), all.getAll()].map((asked) => new Promise((done) => (asked.onsuccess = () => done(asked.result)))));
        if (JSON.stringify(held).includes(wanted)) found.push(`${name}/${store}`);
      }
      db.close();
    }
    return found;
  }, words);

async function readAndZoom(page: Page) {
  await openPdf(page, INVOICE);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).first().click();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).first().click();
}

test.beforeEach(async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('warraq.preferences')) localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true }));
  });
  await page.goto('/');
});

test('leaves no name of a file on the device, the cloud ones too', async ({ page }) => {
  await page.evaluate((name) => {
    localStorage.setItem('warraq.cloud.recent', JSON.stringify([{ provider: 'gdrive', key: 'k1', name: `${name}.pdf`, openedAt: 1 }]));
    localStorage.setItem('warraq.cloud.recentThumbs', JSON.stringify({ 'gdrive:k1': 'data:image/jpeg;base64,AAAA' }));
  }, CLOUD);
  await page.reload();
  await readAndZoom(page);
  await expect.poll(() => naming(page, STEM)).toEqual(expect.arrayContaining(['warraq.recent', 'zood.zooms']));
  await openSettings(page, 'history');
  await page.getByRole('button', { name: 'Clear everything' }).click();
  await page.getByRole('button', { name: 'Clear everything' }).last().click();
  await expect(page.getByText('Everything is cleared.')).toBeVisible();
  expect(await naming(page, STEM)).toEqual([]);
  expect(await naming(page, CLOUD)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('warraq.cloud.recentThumbs'))).toBe('{}');
  await closeSettings(page);
});

test('with the list of recent files off, opening and zooming a file leaves no name of it', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('zood.settings', JSON.stringify({ keepRecent: false })));
  await page.reload();
  await readAndZoom(page);
  await page.waitForTimeout(700);
  expect(await naming(page, STEM)).toEqual([]);
});
