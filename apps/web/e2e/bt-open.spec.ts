// Break-test: a page turned in the first second after a PDF is opened from outside (a double click in Explorer). Real interface, desktop host stood in for.
import { expect, test } from '@playwright/test';
import { desk } from './bt-desk';

test.describe.configure({ retries: 0 });
for (const round of [1, 2, 3, 4])
  test(`O1 page 2 asked for straight after opening stays page 2 (${round})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 99 })));
    await desk(page, undefined, 'main', []);
    const box = page.getByRole('textbox', { name: 'Current page' });
    await box.fill('2');
    await box.press('Enter');
    await page.waitForTimeout(2500);
    await expect(box, 'the view went back to page 1 by itself').toHaveValue('2');
  });
