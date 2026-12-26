import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, test } from './helpers';
import { bigPdfFile, readSaved } from './bigFile';

// A probe, never committed: a tool that needs the file handed to the engine
// is opened, and the tab is closed in the next turn. Does the next document
// still open its tools, and save?

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const pane = (page: Page) => page.locator('.pane-end');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const banner = async (page: Page) => (await page.locator('.banner-error').allTextContents()).join(' | ');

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

test('probe: a tool opened and the tab closed in the next turn', async ({ page, stayLocal: _ }) => {
  test.setTimeout(400_000);
  const began = Date.now();
  page.on('console', (message) => {
    if (message.text().startsWith('TRACE')) console.log(`PROBE [${Date.now() - began}] ${message.text().slice(0, 300)}`);
  });
  page.on('pageerror', (error) => console.log(`PROBE pageerror ${String(error).slice(0, 300)}`));
  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await page.waitForTimeout(1500);

  const card = pane(page).locator('.tool-card', { hasText: 'Organize pages' }).first();
  const close = page.getByRole('button', { name: /^Close long-96/ }).first();
  await expect(card).toBeVisible();
  await expect(close).toBeAttached();
  console.log('PROBE --- Organize pages and the close button pressed, one turn apart');
  const start = Date.now();
  await pressInTurn(page, [card, close]);
  await page.waitForTimeout(3000);
  console.log(`PROBE after ${Date.now() - start} ms: status "${(await documentStatus(page).textContent().catch(() => 'none')) ?? ''}" tabs ${await tabs(page).count()} banner "${await banner(page)}" switching "${(await page.locator('.switching').allTextContents()).join('|')}"`);

  // The document left on screen: does a tool that needs the engine open?
  console.log('PROBE --- Organize pages on the document left');
  await chooseTool(page, 'Organize pages');
  let opened = false;
  for (let tick = 0; tick < 40 && !opened; tick += 1) {
    opened = (await grid(page).getByRole('option').count()) > 0;
    if (!opened) await page.waitForTimeout(500);
  }
  console.log(`PROBE Organize on the document left: ${opened ? `opened with ${await grid(page).getByRole('option').count()} pages` : 'NOT opened in 20 s'}; status "${(await documentStatus(page).textContent().catch(() => 'none')) ?? ''}" switching "${(await page.locator('.switching').allTextContents()).join('|')}" banner "${await banner(page)}"`);
  if (opened) await control(page, 'Done').click();

  // And Save.
  console.log('PROBE --- Save on the document left');
  const got: string[] = [];
  page.on('download', (download) => {
    void (async () => {
      const path = `test-results/probe-close-${Date.now()}-${download.suggestedFilename()}`;
      await download.saveAs(path);
      const file = await readSaved(readFileSync(path));
      got.push(`${download.suggestedFilename()} with ${file.pages} pages`);
    })();
  });
  const pressed = Date.now();
  await saveButton(page).click({ timeout: 5000 }).catch((error: unknown) => console.log(`PROBE Save could not be pressed: ${String(error).slice(0, 200)}`));
  let outcome = 'nothing in 60 s';
  for (let tick = 0; tick < 120; tick += 1) {
    if (got.length > 0) {
      outcome = `download ${got.join(', ')}`;
      break;
    }
    const text = await banner(page);
    if (text !== '') {
      outcome = `banner "${text}"`;
      break;
    }
    await page.waitForTimeout(500);
  }
  console.log(`PROBE Save on the document left, ${Date.now() - pressed} ms on: ${outcome}`);
});
