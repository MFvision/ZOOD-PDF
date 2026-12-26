import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, pageBox, test, useAction } from './helpers';
import { bigPdfFile, readSaved } from './bigFile';
import { readable } from './pdfBytes';

// A probe, never committed: Save pressed, and another tab chosen at once.
// What is written, under which name, and what do the two tabs say afterwards?

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const pane = (page: Page) => page.locator('.pane-end');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const inks = (bytes: Buffer) => readable(bytes).split(/\/Subtype\s*\/Ink\b/).length - 1;

async function drawStroke(page: Page): Promise<void> {
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
  await page.mouse.up();
}

async function pressInTurn(page: Page, presses: readonly Locator[]): Promise<void> {
  const targets = await Promise.all(presses.map((press) => press.elementHandle()));
  await page.evaluate(async (list) => {
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (const element of list) {
      if (!(element instanceof HTMLElement)) throw new Error('nothing to press');
      element.click();
      await turn();
    }
  }, targets);
}

interface Got {
  at: number;
  name: string;
  pages: number;
  inks: number;
  first: string;
}

function watch(page: Page): { got: Got[]; start: number } {
  const got: Got[] = [];
  let counter = 0;
  const start = Date.now();
  page.on('download', (download) => {
    void (async () => {
      counter += 1;
      const path = `test-results/probe-tab-${start}-${counter}-${download.suggestedFilename()}`;
      await download.saveAs(path);
      const bytes = readFileSync(path);
      const file = await readSaved(bytes);
      got.push({ at: Date.now() - start, name: download.suggestedFilename(), pages: file.pages, inks: inks(bytes), first: (file.text[1] ?? '').slice(0, 24) });
    })();
  });
  return { got, start };
}

const banner = async (page: Page) => (await page.locator('.banner-error').allTextContents()).join(' | ');
const tabNames = async (page: Page) => (await tabs(page).allTextContents()).map((each) => each.replace(/\s+/g, ' ').trim());

async function openBoth(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
}

test('probe: a stroke, Save, and the other tab at once', async ({ page, stayLocal: _ }) => {
  test.setTimeout(300_000);
  await openBoth(page);
  await drawStroke(page);
  await expect(documentStatus(page)).toContainText('Edited');
  const { got, start } = watch(page);
  await pressInTurn(page, [saveButton(page), tabs(page).first()]);
  for (let second = 0; second < 60 && got.length === 0 && (await banner(page)) === ''; second += 1) await page.waitForTimeout(500);
  await page.waitForTimeout(3000);
  console.log(`PROBE-A after ${Date.now() - start} ms: downloads ${JSON.stringify(got)} banner "${await banner(page)}" status "${(await documentStatus(page).textContent()) ?? ''}" tabs ${JSON.stringify(await tabNames(page))}`);
  // The other document saved in its turn.
  const before = got.length;
  await expect(documentStatus(page)).toContainText('of 3');
  await saveButton(page).click();
  await expect.poll(() => got.length, { timeout: 60_000 }).toBeGreaterThan(before);
  console.log(`PROBE-A second Save: downloads ${JSON.stringify(got.slice(before))} banner "${await banner(page)}"`);
  // Back to the long one.
  await tabs(page).nth(1).click();
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await page.waitForTimeout(1500);
  console.log(`PROBE-A back on the long one: status "${(await documentStatus(page).textContent()) ?? ''}" tabs ${JSON.stringify(await tabNames(page))}`);
  const again = got.length;
  await saveButton(page).click();
  await expect.poll(() => got.length, { timeout: 60_000 }).toBeGreaterThan(again);
  console.log(`PROBE-A third Save: downloads ${JSON.stringify(got.slice(again))} status "${(await documentStatus(page).textContent()) ?? ''}"`);
});

test('probe: Organize delete, Done, Save, and the other tab, each in the next turn', async ({ page, stayLocal: _ }) => {
  test.setTimeout(300_000);
  await openBoth(page);
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
  await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
  await control(page, 'Delete').click();
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 1);
  const { got, start } = watch(page);
  await pressInTurn(page, [control(page, 'Done'), saveButton(page), tabs(page).first()]);
  for (let second = 0; second < 120 && got.length === 0 && (await banner(page)) === ''; second += 1) await page.waitForTimeout(500);
  await page.waitForTimeout(3000);
  console.log(`PROBE-B after ${Date.now() - start} ms: downloads ${JSON.stringify(got)} banner "${await banner(page)}" status "${(await documentStatus(page).textContent()) ?? ''}" tabs ${JSON.stringify(await tabNames(page))}`);
  const before = got.length;
  await expect(documentStatus(page)).toContainText('of 3');
  await saveButton(page).click();
  await expect.poll(() => got.length, { timeout: 60_000 }).toBeGreaterThan(before);
  console.log(`PROBE-B second Save: downloads ${JSON.stringify(got.slice(before))} banner "${await banner(page)}"`);
  await tabs(page).nth(1).click();
  await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
  await page.waitForTimeout(1500);
  console.log(`PROBE-B back on the long one: status "${(await documentStatus(page).textContent()) ?? ''}" tabs ${JSON.stringify(await tabNames(page))}`);
  const again = got.length;
  await saveButton(page).click();
  await expect.poll(() => got.length, { timeout: 60_000 }).toBeGreaterThan(again);
  console.log(`PROBE-B third Save: downloads ${JSON.stringify(got.slice(again))} status "${(await documentStatus(page).textContent()) ?? ''}"`);
});
