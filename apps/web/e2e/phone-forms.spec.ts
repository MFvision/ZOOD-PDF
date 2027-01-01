import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openPdf, test } from './helpers';
import { callOn } from './pdfBytes';

/**
 * A form that works itself out, on a phone: the Android app is this same
 * interface in a phone's window. The notes of December said Android ran no
 * calculation at all, and nothing had looked (docs/bugs/BUGS.md, H11).
 */

test.use({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true });

const RATING = fileURLToPath(new URL('../../../tests/fixtures/forms/rating-own-scripts.pdf', import.meta.url));

const field = (page: Page, name: string) => page.locator('embedpdf-container').locator(`[name="${name}"]`);

test('on a phone, choosing ratings fills in their labels, scores and the total, and Save keeps them', async ({
  page,
  stayLocal: _,
}) => {
  await page.goto('/');
  await openPdf(page, RATING);
  await page.getByRole('toolbar').getByRole('button', { name: /^Choose a tool/ }).tap();
  await page.getByRole('dialog', { name: 'All tools' }).getByRole('radio', { name: 'Fill & sign' }).tap();
  await expect(page.locator('.pane-end').getByRole('heading', { name: 'Fill & sign' })).toBeVisible();

  await field(page, 'rate_1').selectOption('4');
  await expect(field(page, 'label_1')).toHaveValue('جيد جداً');
  await expect(field(page, 'score_1')).toHaveValue('2.40');
  await field(page, 'rate_2').selectOption('5');
  await expect(field(page, 'total')).toHaveValue('4.40');
  await expect(field(page, 'percent')).toHaveValue('88%');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).tap(),
  ]);
  const path = `test-results/phone-${download.suggestedFilename()}`;
  await download.saveAs(path);
  const { result } = await callOn<{ fields: { name: string; value: string }[] }>('forms.inspect', path, { password: null });
  const saved = Object.fromEntries(result.fields.map((f) => [f.name, f.value]));
  expect(saved).toMatchObject({ rate_1: '4', label_1: 'جيد جداً', score_1: '2.40', total: '4.40', percent: '88%' });
});
