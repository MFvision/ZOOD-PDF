import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, embedDocument, openPdf, pageBox, test, useAction } from './helpers';
import { readSaved } from './bigFile';
import { readable } from './pdfBytes';

// Temporary probe, never committed: a page change made from the reading
// view's page panel (the view holds the file then, not the engine).

const FIVE_PAGES = corpus('realworld/B_wmf_welcome_to_wikipedia_arabic_indesign_cs5_p1-5.pdf');
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
const inks = (bytes: Buffer) => readable(bytes).split(/\/Subtype\s*\/Ink\b/).length - 1;

async function thumbnail(page: Page, n: number): Promise<{ x: number; y: number }> {
  const box = await page.evaluate((wanted) => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    const label = [...(root?.querySelectorAll('span') ?? [])].find(
      (span) => span.textContent?.trim() === String(wanted) && span.parentElement?.previousElementSibling?.querySelector('img'),
    );
    const rect = label?.parentElement?.previousElementSibling?.getBoundingClientRect();
    return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
  }, n);
  expect(box, `page ${n}'s thumbnail`).not.toBeNull();
  return box!;
}

async function save(page: Page, name: string) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  const path = `test-results/probe-${name}.pdf`;
  await download.saveAs(path);
  const bytes = readFileSync(path);
  return { bytes, file: await readSaved(bytes) };
}

async function deleteFromPanel(page: Page, n: number): Promise<void> {
  await expect.poll(() => thumbnail(page, n).then(() => true).catch(() => false)).toBe(true);
  const at = await thumbnail(page, n);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete Page' }).click();
}

test('probe: Delete Page from the reading view, then Save', async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
  await openPdf(page, FIVE_PAGES);
  await expect(documentStatus(page)).toContainText('Page 1 of 5');
  await deleteFromPanel(page, 2);
  await expect(documentStatus(page)).toContainText('of 4');
  console.log('PROBE A status after delete:', await documentStatus(page).textContent());
  await page.waitForTimeout(3000);
  console.log('PROBE A view pages 3 s later:', (await embedDocument(page)).pages, '| status:', await documentStatus(page).textContent());
  const saved = await save(page, 'reading-delete');
  console.log('PROBE A saved pages:', saved.file.pages, '| status after save:', await documentStatus(page).textContent());
});

test('probe: a stroke, then Delete Page from the reading view, then Save', async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
  await openPdf(page, FIVE_PAGES);
  await expect(documentStatus(page)).toContainText('Page 1 of 5');
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
  await page.mouse.up();
  await expect(documentStatus(page)).toContainText('Edited');
  await page.waitForTimeout(1500);
  await deleteFromPanel(page, 2);
  await expect(documentStatus(page)).toContainText('of 4');
  await page.waitForTimeout(3000);
  console.log('PROBE B view pages 3 s later:', (await embedDocument(page)).pages, '| status:', await documentStatus(page).textContent());
  const saved = await save(page, 'reading-stroke-delete');
  console.log('PROBE B saved pages:', saved.file.pages, '| ink marks in saved file:', inks(saved.bytes), '| status after save:', await documentStatus(page).textContent());
});

test('probe: a stroke, then Extract Pages from the reading view', async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
  await openPdf(page, FIVE_PAGES);
  await expect(documentStatus(page)).toContainText('Page 1 of 5');
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
  await page.mouse.up();
  await expect(documentStatus(page)).toContainText('Edited');
  await page.waitForTimeout(1500);
  await expect.poll(() => thumbnail(page, 1).then(() => true).catch(() => false)).toBe(true);
  const at = await thumbnail(page, 1);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('menu').getByRole('menuitem', { name: 'Extract Pages' }).click(),
  ]);
  const path = 'test-results/probe-reading-extract.pdf';
  await download.saveAs(path);
  const bytes = readFileSync(path);
  const file = await readSaved(bytes);
  console.log('PROBE C extracted file:', download.suggestedFilename(), '| pages:', file.pages, '| ink marks:', inks(bytes));
});
