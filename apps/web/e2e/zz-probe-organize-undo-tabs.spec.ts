import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, test } from './helpers';
import { bigPdfFile } from './bigFile';

// A probe, never committed: a page deleted in Organize pages, another tab
// chosen with Organize still open. Is its Undo the other document's?

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const pane = (page: Page) => page.locator('.pane-end');
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');

test('probe: Organize undo after another tab is chosen', async ({ page, stayLocal: _ }) => {
  test.setTimeout(300_000);
  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
  await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
  await pane(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 1);
  const buttons = async () => {
    const all = await pane(page).getByRole('button').all();
    const out: string[] = [];
    for (const each of all) out.push(`${(await each.getAttribute('aria-label')) ?? (await each.textContent()) ?? ''}${(await each.isDisabled()) ? ' (off)' : ''}`);
    return out.filter((name) => /undo|redo/i.test(name));
  };
  console.log(`PROBE on the long one after delete: ${JSON.stringify(await buttons())}`);
  await tabs(page).first().click();
  await expect(documentStatus(page)).toContainText('of 3');
  await page.waitForTimeout(1500);
  const shown = await grid(page).getByRole('option').count().catch(() => -1);
  console.log(`PROBE on the other tab: status "${(await documentStatus(page).textContent()) ?? ''}" organize pages shown ${shown}; ${JSON.stringify(await buttons())}`);
  const undo = pane(page).getByRole('button', { name: /undo/i }).first();
  if ((await undo.count()) > 0 && !(await undo.isDisabled())) {
    await undo.click();
    await page.waitForTimeout(2500);
    console.log(`PROBE after Undo on the other tab: status "${(await documentStatus(page).textContent()) ?? ''}" organize pages shown ${await grid(page).getByRole('option').count().catch(() => -1)}; tabs ${JSON.stringify((await tabs(page).allTextContents()).map((each) => each.replace(/\s+/g, ' ').trim()))}`);
  } else {
    console.log('PROBE Undo is not offered on the other tab');
  }
});
