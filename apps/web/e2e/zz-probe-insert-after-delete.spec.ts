import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, chooseTool, corpus, documentStatus, openPdf, test } from './helpers';

// Temporary probe, never committed: Insert from File after a page was deleted in the same Organize session.
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const tile = (page: Page, n: number) => grid(page).getByRole('option', { name: `Page ${n}`, exact: true });
async function menuOn(page: Page, n: number): Promise<Locator> {
  await tile(page, n).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: `Page ${n}` });
  await expect(menu).toBeVisible();
  return menu;
}

test('probe: Organize, delete a page, then Insert from File', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, THREE);
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(3);
  await (await menuOn(page, 2)).getByRole('menuitem', { name: 'Delete Page' }).click();
  await expect(grid(page).getByRole('option')).toHaveCount(2);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    (await menuOn(page, 1)).getByRole('menuitem', { name: 'Insert from File' }).click(),
  ]);
  await chooser.setFiles(INVOICE);
  await page.waitForTimeout(4000);
  console.log('PROBE D tiles after insert:', await grid(page).getByRole('option').count(), '| status:', await documentStatus(page).textContent());
  console.log('PROBE D messages:', JSON.stringify(await page.getByRole('status').allTextContents()), JSON.stringify(await page.getByRole('alert').allTextContents()));
});
