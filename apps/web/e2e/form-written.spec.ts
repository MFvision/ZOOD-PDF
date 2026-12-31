import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, annotationTypes, chooseTool, corpus, openPdf, pageBox, showWholePage, test, useAction } from './helpers';
import { callOn, core } from './pdfBytes';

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
  await showWholePage(page);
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

/** Draws a signature and places it at a point of the page, in parts of its size. */
async function signAt(page: Page, x: number, y: number): Promise<void> {
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Create a signature', exact: true }).click();
  const pad = embed(page).locator('canvas[style*="touch-action"]').first();
  await expect(pad).toBeVisible();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 70);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 50, { steps: 6 });
  await page.mouse.move(box.x + 370, box.y + 70, { steps: 6 });
  await page.mouse.up();
  await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
  await pane.getByRole('button', { name: 'Place signature', exact: true }).click();
  await embed(page).getByAltText('Signature').first().click();
  await showWholePage(page);
  const sheet = await pageBox(page);
  await page.mouse.move(sheet.x + sheet.width * x, sheet.y + sheet.height * y, { steps: 4 });
  await page.mouse.click(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
  await expect(embed(page).locator('[data-epdf-rotation-handle]')).toBeVisible();
}

test('Flatten makes the signature and the words typed on the page part of it, and leaves a comment', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, HR);
  // A comment, which is not filling in: it stays one.
  await chooseTool(page, 'Comment');
  await useAction(page, 'Rectangle');
  await showWholePage(page);
  const sheet = await pageBox(page);
  await page.mouse.move(sheet.x + sheet.width * 0.7, sheet.y + sheet.height * 0.85);
  await page.mouse.down();
  await page.mouse.move(sheet.x + sheet.width * 0.8, sheet.y + sheet.height * 0.9, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => annotationTypes(page)).toContain(5);
  await chooseTool(page, 'Fill & sign');
  await type(page, 'plain1', 'Sara');
  await page.locator('.pane-end').getByRole('button', { name: 'Type on the page', exact: true }).click();
  await page.mouse.click(sheet.x + sheet.width * 0.15, sheet.y + sheet.height * 0.65);
  await expect(embed(page).locator('[contenteditable="true"]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.keyboard.type('Riyadh');
  await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.95);
  await signAt(page, 0.4, 0.8);

  // The words at the left, the signature lower down (points from the foot of the page).
  const places: [number, number, number, number][] = [[30, 260, 250, 310], [130, 140, 340, 200]];
  const before = await inkIn(await save(page, 'loose'), places);
  for (const dots of before) expect(dots).toBeGreaterThan(20);

  await page.locator('.pane-end').getByRole('button', { name: 'Flatten form', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('The form was flattened');
  // Only the rectangle can still be picked up.
  await expect.poll(() => annotationTypes(page), { timeout: 5000 }).toEqual([5]);
  const flat = await save(page, 'flat');
  const after = await inkIn(flat, places);
  for (const [i, dots] of after.entries()) expect(Math.abs(dots - before[i]!), `ink ${dots}, was ${before[i]}`).toBeLessThan(before[i]! * 0.1);
  await page.goto('/');
  await openPdf(page, flat);
  await expect.poll(() => annotationTypes(page)).toEqual([5]);
});

/** The groups of radio buttons in a file: how many buttons each has, and the values they stand for. */
async function radioGroups(path: string): Promise<{ buttons: number; states: number; value: string }[]> {
  type Field = { type: string; value: string; states: string[]; widgets: unknown[] };
  const { result } = await callOn<{ fields: Field[] }>('forms.inspect', path, { password: null });
  return result.fields.filter((f) => f.type === 'radio').map((f) => ({ buttons: f.widgets.length, states: new Set(f.states).size, value: f.value }));
}

test('radio buttons drawn one after another are one question, and only one of them can be on', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  await chooseTool(page, 'Prepare form');
  await showWholePage(page);
  const sheet = await pageBox(page);
  const put = async (x: number, y: number) => {
    const before = (await annotationTypes(page)).length;
    await page.mouse.click(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
    await expect.poll(async () => (await annotationTypes(page)).length).toBe(before + 1);
  };
  const radio = page.locator('.pane-end').getByRole('button', { name: 'Radio button', exact: true });
  await useAction(page, 'Radio button');
  for (const x of [0.3, 0.4, 0.5]) await put(x, 0.75);
  // The tool put away and taken again: another question.
  await radio.click();
  await useAction(page, 'Radio button');
  for (const x of [0.3, 0.4]) await put(x, 0.85);
  await radio.click();
  await page.waitForTimeout(500);
  const drawn = await save(page, 'radios');
  expect(await radioGroups(drawn)).toEqual([
    { buttons: 3, states: 3, value: '' },
    { buttons: 2, states: 2, value: '' },
  ]);

  // Filled: the second of the first question, then its third, and one of the other question.
  await page.goto('/');
  await openPdf(page, drawn);
  await chooseTool(page, 'Fill & sign');
  await showWholePage(page);
  const again = await pageBox(page);
  for (const [x, y] of [[0.4, 0.75], [0.5, 0.75], [0.3, 0.85]] as const) {
    await page.mouse.click(again.x + again.width * x, again.y + again.height * y);
    await page.waitForTimeout(400);
  }
  const chosen = await save(page, 'radios-chosen');
  const { result } = await callOn<{ fields: { value: string; states: string[] }[] }>('forms.inspect', chosen, { password: null });
  expect(result.fields.map((f) => f.states.indexOf(f.value))).toEqual([2, 0]);
});

/** What the last `/AcroForm` of a saved file says, as text; null when the file has none. */
function formEntry(path: string): string | null {
  const text = readFileSync(path).toString('latin1');
  const root = [...text.matchAll(/\/AcroForm\s*(?:(\d+) (\d+) R|(<<[\s\S]*?>>\s*(?=\/|>>)))/g)].at(-1);
  if (!root) return null;
  if (!root[1]) return root[3] ?? null;
  return [...text.matchAll(new RegExp(`(?:^|[\\r\\n])${root[1]} ${root[2]} obj([\\s\\S]*?)endobj`, 'g'))].at(-1)?.[1] ?? null;
}

test('words typed on the page of a file with no form leave no half-made form in it', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, INVOICE);
  await chooseTool(page, 'Fill & sign');
  await page.locator('.pane-end').getByRole('button', { name: 'Type on the page', exact: true }).click();
  await showWholePage(page);
  const sheet = await pageBox(page);
  await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.85);
  await expect(embed(page).locator('[contenteditable="true"]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.keyboard.type('Approved');
  await page.keyboard.press('Escape');
  const path = await save(page, 'typed-no-form');
  expect(readFileSync(path).toString('latin1')).toContain('(Approved)');
  // The font the words name is kept in the form's own list, so there is a form
  // now; every form has a list of its fields, though it is empty (ISO 32000-1, 12.7.2).
  expect(formEntry(path)).toMatch(/\/Fields\s*\[\s*\]/);
});
