import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, openPdf, pageBox, test, useAction } from './helpers';
import { bigPdfFile } from './bigFile';

// A probe, never committed: a stroke drawn and the tab closed at once.

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');

for (const wait of [0, 300, 1500]) {
  test(`probe: a stroke, then the tab's close button ${wait} ms later`, async ({ page, stayLocal: _ }) => {
    test.setTimeout(200_000);
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await chooseTool(page, 'Comment');
    await useAction(page, 'Draw');
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
    await page.mouse.up();
    if (wait > 0) await page.waitForTimeout(wait);
    const started = Date.now();
    await page.getByRole('button', { name: /^Close long-96/ }).first().click();
    const question = page.getByRole('dialog', { name: 'Save the changes?' });
    const asked = await question.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
    console.log(`PROBE stroke then close after ${wait} ms: asked=${asked} after ${Date.now() - started} ms; tabs ${await tabs(page).count()}; status "${await documentStatus(page).textContent().catch(() => 'none')}"`);
  });
}
