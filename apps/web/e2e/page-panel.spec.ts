import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, embedDocument, openPdf, test } from './helpers';

/**
 * The page panel (EmbedPDF's thumbnails) and the marking toolbar stay as the
 * person left them when the file is opened again behind the scenes, after a
 * page change, and when another open file comes on screen (bug list, G7).
 */

const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const INVOICE = corpus('generated/chrome-cairo-mixed-invoice.pdf');

const panelButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Pages panel' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
/** The marking toolbar over the pages: its Undo and its first drawing tool. */
const markingBar = (page: Page) => page.locator('embedpdf-container').getByRole('button', { name: 'Highlight', exact: true });

/** A right click on page `n` in the page panel, and `item` chosen; done once the file is on screen again. */
async function turnFromPanel(page: Page, n: number, item: string): Promise<void> {
  const before = (await embedDocument(page)).id;
  const choice = page.getByRole('menuitem', { name: item, exact: true });
  await expect(async () => {
    const at = await page.evaluate((wanted) => {
      const root = document.querySelector('embedpdf-container')!.shadowRoot!;
      const picture = [...root.querySelectorAll('img')].find((image) => image.parentElement?.parentElement?.querySelector(':scope > div > span')?.textContent?.trim() === String(wanted));
      const box = picture?.getBoundingClientRect();
      return box && box.width > 0 ? { x: box.x + box.width / 2, y: box.y + 30 } : null;
    }, n);
    expect(at).not.toBeNull();
    await page.mouse.click(at!.x, at!.y, { button: 'right' });
    await choice.click({ timeout: 2_000 });
  }).toPass();
  await expect.poll(async () => (await embedDocument(page)).id).not.toBe(before);
  await expect.poll(async () => (await embedDocument(page)).pages).toBeGreaterThan(0);
}

test('a page turned from the page panel while Comment is open leaves the marking toolbar and the panel there', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await chooseTool(page, 'Comment');
  await expect(markingBar(page)).toBeVisible();
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'true');
  await turnFromPanel(page, 2, 'Rotate Right');
  // Once the view is set again, and still a moment later.
  await page.waitForTimeout(1500);
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(markingBar(page)).toBeVisible({ timeout: 3_000 });
});

test('the page panel is as it was left when another open file comes back on screen', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('input[type="file"]').first().setInputFiles(INVOICE);
  await expect(tabs(page)).toHaveCount(2);
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'true');
  for (const round of [0, 1, 0, 1]) {
    const before = (await embedDocument(page)).id;
    await tabs(page).nth(round).click();
    await expect.poll(async () => (await embedDocument(page)).id).not.toBe(before);
    await page.waitForTimeout(1200);
    await expect(panelButton(page), `tab ${round + 1}`).toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 });
  }
  // Tab after tab, faster than a file takes to come on screen.
  for (const round of [0, 1, 0, 1]) await tabs(page).nth(round).click();
  await page.waitForTimeout(2000);
  await expect(panelButton(page), 'after quick changes').toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 });
  await tabs(page).nth(0).click();
  await page.waitForTimeout(1200);
  await expect(panelButton(page), 'after quick changes, the other tab').toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 });
  await tabs(page).nth(1).click();
  await page.waitForTimeout(1200);
  // Closed by the person, it stays closed in that file, and open in the other.
  await panelButton(page).click();
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'false');
  await tabs(page).nth(0).click();
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'true');
  await tabs(page).nth(1).click();
  await page.waitForTimeout(1200);
  await expect(panelButton(page)).toHaveAttribute('aria-pressed', 'false');
});
