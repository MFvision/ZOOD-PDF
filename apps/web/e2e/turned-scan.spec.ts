/**
 * Scans packed as JPEG 2000, as the Internet Archive and many scanners write
 * them. Turning one page a quarter ended the engine: no later page change was
 * taken, Done said "Could not open the file." and the turn was lost (bug L98,
 * 2027-01-01). A scan that arrived turned showed an empty tile.
 */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readSaved } from './bigFile';
import { chooseTool, corpus, ink, openPdf, test } from './helpers';

const SCAN = corpus('realworld/E_ia_bv056_arabic_manuscript_1924_ocr_text_layer.pdf');
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const tile = (page: Page, n: number) => grid(page).getByRole('option', { name: `Page ${n}`, exact: true });

/** Whether the picture of page `n` lies on its side, once it is drawn. */
const onItsSide = (page: Page, n: number) =>
  tile(page, n).locator('canvas').first().evaluate((c: HTMLCanvasElement) => c.width > c.height);

async function organize(page: Page): Promise<void> {
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(36, { timeout: 60_000 });
  await expect.poll(() => ink(tile(page, 2).locator('canvas').first())).toBeGreaterThan(50);
}

async function turnRight(page: Page, n: number): Promise<void> {
  await tile(page, n).click({ button: 'right' });
  await page.getByRole('menu', { name: `Page ${n}` }).getByRole('menuitem', { name: 'Rotate Right' }).click();
  await expect.poll(() => onItsSide(page, n)).toBe(true);
  await expect.poll(() => ink(tile(page, n).locator('canvas').first())).toBeGreaterThan(50);
}

test('pages of a JPEG 2000 scan are turned one after another, kept and shown on reopening', async ({ page, stayLocal: _ }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await openPdf(page, SCAN);
  await organize(page);
  await turnRight(page, 1);
  await turnRight(page, 2);
  await page.locator('.pane-end').getByRole('button', { name: 'Done', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = test.info().outputPath('turned.pdf');
  await download.saveAs(path);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const bytes = readFileSync(path);
  expect((await readSaved(bytes)).pages).toBe(36);
  // What was opened is still there, and two pages are turned after it.
  const original = readFileSync(SCAN);
  expect(bytes.subarray(0, original.length).equals(original)).toBe(true);
  expect(bytes.subarray(original.length).toString('latin1').match(/\/Rotate 90\b/g)).toHaveLength(2);

  // The same file arriving turned.
  await page.reload();
  await openPdf(page, path);
  await organize(page);
  expect(await onItsSide(page, 1)).toBe(true);
  await expect.poll(() => ink(tile(page, 1).locator('canvas').first())).toBeGreaterThan(50);
  await turnRight(page, 3);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
