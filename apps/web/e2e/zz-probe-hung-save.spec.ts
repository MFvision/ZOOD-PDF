import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, pageBox, test, useAction } from './helpers';
import { bigPdfFile, readSaved } from './bigFile';
import { readable } from './pdfBytes';

// A probe, never committed: Save pressed with the pen in hand, then the tab
// closed without saving. What comes of that Save, and does the next one work?

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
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

test('probe: a Save overtaken by its tab being closed without saving', async ({ page, stayLocal: _ }) => {
  test.setTimeout(400_000);
  const seen: string[] = [];
  const began = Date.now();
  page.on('console', (message) => {
    if (message.text().startsWith('TRACE')) console.log(`PROBE [${Date.now() - began}] ${message.text().slice(0, 300)}`);
    else if (message.type() === 'error' && !message.text().includes('frame-ancestors')) seen.push(`[console ${message.type()}] ${message.text().slice(0, 300)}`);
  });
  page.on('pageerror', (error) => seen.push(`[pageerror] ${String(error).slice(0, 300)}`));

  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await drawStroke(page);
  await expect(documentStatus(page)).toContainText('Edited');

  const got: { at: number; name: string; pages: number; inks: number }[] = [];
  let counter = 0;
  const start = Date.now();
  page.on('download', (download) => {
    void (async () => {
      counter += 1;
      const path = `test-results/probe-${counter}-${download.suggestedFilename()}`;
      await download.saveAs(path);
      const bytes = readFileSync(path);
      const file = await readSaved(bytes);
      got.push({ at: Date.now() - start, name: download.suggestedFilename(), pages: file.pages, inks: inks(bytes) });
    })();
  });
  const banner = async () => (await page.locator('.banner-error').allTextContents()).join(' | ');

  console.log('PROBE --- Save pressed now');
  await saveButton(page).click();
  const pressed = Date.now() - start;
  await page.getByRole('menubar').getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Close document' }).click();
  await page.getByRole('dialog', { name: 'Save the changes?' }).getByRole('button', { name: 'Close without saving' }).click();
  const closed = Date.now() - start;
  console.log(`PROBE save pressed at ${pressed} ms, closed without saving at ${closed} ms`);
  await expect(documentStatus(page)).toContainText('of 3');
  console.log(`PROBE the other document is on screen at ${Date.now() - start} ms; tabs ${await tabs(page).count()}`);

  // Up to 70 s: past every limit a read has (1 s, 10 s, 10 s, 45 s).
  let last = '';
  for (let second = 0; second < 25; second += 1) {
    const now = `downloads ${JSON.stringify(got)} banner "${await banner()}" status "${(await documentStatus(page).textContent()) ?? ''}"`;
    if (now !== last) console.log(`PROBE at ${Date.now() - start} ms: ${now}`);
    last = now;
    if (got.length > 0 || (await banner()) !== '') break;
    await page.waitForTimeout(1000);
  }
  console.log(`PROBE outcome of the overtaken Save after ${Date.now() - start} ms: downloads ${JSON.stringify(got)} banner "${await banner()}"`);

  // The next Save, on the document left on screen, with a change of its own.
  const before = got.length;
  const bannerBefore = await banner();
  await drawStroke(page);
  await expect(documentStatus(page)).toContainText('Edited');
  const second = Date.now();
  await saveButton(page).click();
  let outcome = 'nothing in 80 s';
  for (let tick = 0; tick < 160; tick += 1) {
    if (got.length > before) {
      outcome = `download ${JSON.stringify(got.slice(before))}`;
      break;
    }
    const text = await banner();
    if (text !== bannerBefore) {
      outcome = `banner "${text}"`;
      break;
    }
    await page.waitForTimeout(500);
  }
  console.log(`PROBE the next Save, ${Date.now() - second} ms after it was pressed: ${outcome}; status "${(await documentStatus(page).textContent()) ?? ''}"`);
  console.log(`PROBE console: ${JSON.stringify(seen.slice(0, 12))}`);
});
