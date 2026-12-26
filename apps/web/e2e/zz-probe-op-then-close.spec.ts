import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, test } from './helpers';
import { bigPdfFile } from './bigFile';

// A probe, never committed: a page deleted in Organize pages and the tab
// closed (or left) in the next turn, while the engine is still deleting.

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const pane = (page: Page) => page.locator('.pane-end');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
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

async function openBoth(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, THREE);
  await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
  await expect(tabs(page)).toHaveCount(2);
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
  await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
}

const say = async (page: Page, label: string) =>
  console.log(
    `PROBE ${label}: status "${(await documentStatus(page).textContent().catch(() => 'none')) ?? ''}" organize shows ${await grid(page).getByRole('option').count().catch(() => -1)} pages; undo ${(await control(page, 'Undo').isDisabled().catch(() => true)) ? 'off' : 'ON'}; tabs ${JSON.stringify((await tabs(page).allTextContents()).map((each) => each.replace(/\s+/g, ' ').trim()))}; banner "${await banner(page)}"`,
  );

test('probe: Delete and the tab closed in the next turn', async ({ page, stayLocal: _ }) => {
  test.setTimeout(200_000);
  await openBoth(page);
  await pressInTurn(page, [control(page, 'Delete'), page.getByRole('button', { name: /^Close long-96/ }).first()]);
  await page.waitForTimeout(3000);
  await say(page, 'after Delete + close');
});

test('probe: Delete and the other tab chosen in the next turn', async ({ page, stayLocal: _ }) => {
  test.setTimeout(200_000);
  await openBoth(page);
  await pressInTurn(page, [control(page, 'Delete'), tabs(page).first()]);
  await page.waitForTimeout(3000);
  await say(page, 'after Delete + other tab');
  await tabs(page).nth(1).click();
  await page.waitForTimeout(3000);
  await say(page, 'back on the long one');
});
