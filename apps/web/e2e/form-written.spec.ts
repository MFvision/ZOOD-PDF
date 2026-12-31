import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, openPdf, pageBox, test } from './helpers';
import { core } from './pdfBytes';

/**
 * What a form shows in another reader after it was filled here: the last
 * faults of the break-test of 2026-12-31 (bug list G5), each looked for in
 * the saved file by drawing it with the app's own engine, which is not the
 * one that wrote it.
 */

const HR = fileURLToPath(new URL('../../../tests/fixtures/forms/break-hr.pdf', import.meta.url));
const embed = (page: Page) => page.locator('embedpdf-container');
const field = (page: Page, name: string) => embed(page).locator(`input[name="${name}"]`);

async function save(page: Page, name: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/form-written-${name}.pdf`;
  await download.saveAs(path);
  return path;
}

async function type(page: Page, name: string, words: string): Promise<void> {
  await field(page, name).click();
  await page.keyboard.type(words, { delay: 20 });
  await page.keyboard.press('Tab');
}

/** How many dark dots the first page has in each box, given in PDF points; the page is 842 points high. */
async function inkIn(path: string, boxes: [number, number, number, number][]): Promise<number[]> {
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { render_page(index: number, scale: number): { width: number; rgba: Uint8Array; free(): void }; free(): void } };
  };
  const doc = Document.open(new Uint8Array(readFileSync(path)));
  const scale = 2;
  const drawn = doc.render_page(0, scale);
  const { width, rgba } = drawn;
  const counts = boxes.map(([x0, y0, x1, y1]) => {
    let dark = 0;
    for (let y = Math.round((842 - y1) * scale); y < Math.round((842 - y0) * scale); y += 1)
      for (let x = Math.round(x0 * scale); x < Math.round(x1 * scale); x += 1) if ((rgba[(y * width + x) * 4] ?? 255) < 140) dark += 1;
    return dark;
  });
  drawn.free();
  doc.free();
  return counts;
}

test('Arabic digits stand one in each box of a one-box-per-digit field', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, HR);
  await chooseTool(page, 'Fill & sign');
  await type(page, 't4', '١٠٩٨٧٦٥٤');
  const path = await save(page, 'comb');
  // Ten boxes of fifteen points; the last two are empty.
  const ink = await inkIn(path, Array.from({ length: 10 }, (_v, i) => [40 + 15 * i, 681, 55 + 15 * i, 701]));
  expect(ink.map((dots) => dots > 0), `ink in each box: ${ink.join(', ')}`).toEqual([...Array<boolean>(8).fill(true), false, false]);
});

test('a ✓ typed in a field is in the saved file', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, HR);
  await chooseTool(page, 'Fill & sign');
  await type(page, 'plain2', '✓');
  const inField = await inkIn(await save(page, 'tick'), [[221, 381, 279, 401]]);
  expect(inField[0], 'ink in the field').toBeGreaterThan(20);
});

test('a ✓ typed on the page is in the saved file', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, HR);
  await chooseTool(page, 'Fill & sign');
  await page.locator('.pane-end').getByRole('button', { name: 'Type on the page', exact: true }).click();
  const sheet = await pageBox(page);
  await page.mouse.click(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.75);
  await expect(embed(page).locator('[contenteditable="true"]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.keyboard.type('✓');
  await page.mouse.click(sheet.x + sheet.width * 0.8, sheet.y + sheet.height * 0.9);
  await expect(embed(page).getByText('✓')).toBeVisible();
  // The lower part of the form is empty but for what was typed.
  const ink = await inkIn(await save(page, 'tick-on-page'), [[60, 100, 500, 300]]);
  expect(ink[0], 'ink on the page').toBeGreaterThan(20);
});
