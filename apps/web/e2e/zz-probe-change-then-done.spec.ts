import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { chooseTool, documentStatus, enterEditText, openPdf, test } from './helpers';
import { bigPdfFile, readSaved } from './bigFile';

// A probe, never committed: a change still on its way in the engine when its
// tool is closed, and Save pressed in the turn after.

const PAGES = 96;
const pane = (page: Page) => page.locator('.pane-end');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });

async function openLong(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, bigPdfFile('long-96.pdf', PAGES));
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
}

let counter = 0;
async function read(download: Download) {
  counter += 1;
  const path = `test-results/probe-ctd-${counter}.pdf`;
  await download.saveAs(path);
  return readSaved(readFileSync(path));
}

test('probe: Organize Delete, Done and Save, each in the turn after the last', async ({ page, stayLocal: _ }) => {
  test.setTimeout(200_000);
  await openLong(page);
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
  await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
  const targets = await Promise.all([control(page, 'Delete'), control(page, 'Done'), saveButton(page)].map((each) => each.elementHandle()));
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 100_000 }),
    page.evaluate(async (list) => {
      const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
      for (const element of list) {
        if (!(element instanceof HTMLElement)) throw new Error('nothing to press');
        element.click();
        await turn();
      }
    }, targets),
  ]);
  const file = await read(download);
  await page.waitForTimeout(3000);
  console.log(`PROBE organize: saved ${file.pages} pages (page 2 reads "${(file.text[1] ?? '').slice(0, 20)}"); status "${await documentStatus(page).textContent()}"`);
  // And once more, a while later: what does Save write now?
  const [later] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  const second = await read(later);
  console.log(`PROBE organize, saved again later: ${second.pages} pages; status "${await documentStatus(page).textContent()}"`);
});

test('probe: Edit text committed, Edit closed and Save, each in the turn after the last', async ({ page, stayLocal: _ }) => {
  test.setTimeout(200_000);
  await openLong(page);
  const first = await enterEditText(page);
  await first.locator('.edit-box').first().click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  await area.fill('Sheet one Zanzibar');
  const back = page.getByRole('button', { name: 'Back to all tools' });
  await expect(back).toBeVisible();
  const targets = await Promise.all([area, back, saveButton(page)].map((each) => each.elementHandle()));
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 100_000 }),
    page.evaluate(async ([field, close, save]) => {
      const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!(field instanceof HTMLElement) || !(close instanceof HTMLElement) || !(save instanceof HTMLElement)) throw new Error('nothing to press');
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, metaKey: false, bubbles: true, cancelable: true }));
      await turn();
      close.click();
      await turn();
      save.click();
    }, targets),
  ]);
  const file = await read(download);
  await page.waitForTimeout(3000);
  console.log(`PROBE edit: saved page 1 reads "${(file.text[0] ?? '').slice(0, 40)}"; status "${await documentStatus(page).textContent()}"`);
  const [later] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  const second = await read(later);
  console.log(`PROBE edit, saved again later: page 1 reads "${(second.text[0] ?? '').slice(0, 40)}"; status "${await documentStatus(page).textContent()}"`);
});

test('probe: Edit text typed, then the tools button clicked with the editor still open (a click outside commits)', async ({ page, stayLocal: _ }) => {
  test.setTimeout(200_000);
  await openLong(page);
  const first = await enterEditText(page);
  await first.locator('.edit-box').first().click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  await area.fill('Sheet one Zanzibar');
  const back = page.getByRole('button', { name: 'Back to all tools' });
  await expect(back).toBeVisible();
  // A real click: the button goes down (the editor commits), and comes up (Edit closes).
  await back.click();
  await page.waitForTimeout(4000);
  console.log(`PROBE click-away: status "${await documentStatus(page).textContent()}"`);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  const file = await read(download);
  console.log(`PROBE click-away: saved page 1 reads "${(file.text[0] ?? '').slice(0, 40)}"; status "${await documentStatus(page).textContent()}"`);
});
