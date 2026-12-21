import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, enterEditText, openPdf, test } from './helpers';
import { callOn } from './pdfBytes';

/**
 * In Edit text, a form's fields stay fields. The owner, 2026-12-21: on an HR
 * review form filled in another editor, a click on the drop-down to change 5
 * opened the paragraph editor on the whole row, "Manager score 5 Category …
 * 0.50", the fields' values read as page text and merged with the labels.
 * Made-up stand-ins, no real data: tests/fixtures/forms/make_filled_row.py and
 * make_scripts.py.
 */
const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}`, import.meta.url));

const form = (page: Page) => page.locator('embedpdf-container');
const select = (page: Page, name: string) => form(page).locator(`select[name="${name}"]`);

/** What every paragraph box of page 1 offers to edit. */
const paragraphTexts = (page: Page) =>
  page.locator('section[data-page="1"] .edit-box').evaluateAll((boxes) => boxes.map((box) => box.getAttribute('aria-label') ?? ''));

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/saved-fields-${download.suggestedFilename()}`;
  await download.saveAs(path);
  return path;
}

interface Inspected {
  fields: { name: string; type: string; value: string; widgets: unknown[] }[];
}

test.describe('form fields in Edit text', () => {
  test("a filled field's value is not page text, and a click on the field says where to fill it", async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('rating-filled-row.pdf'));
    const first = await enterEditText(page);

    // The labels are there to edit, each on its own; the values are not.
    await expect.poll(() => paragraphTexts(page)).toContainEqual(expect.stringContaining('Manager score'));
    const texts = (await paragraphTexts(page)).join(' | ');
    expect(texts).not.toContain('Exceptional');
    expect(texts).not.toContain('0.50');
    expect(texts).not.toMatch(/Manager score\s*5/);

    // Each field is a field: a click on the drop-down opens no paragraph editor.
    await expect(first.locator('.edit-field')).toHaveCount(3);
    await first.locator('.edit-field[data-field="rate_1"]').click();
    await expect(first.locator('.paragraph-editor-area')).toHaveCount(0);
    await expect(page.locator('.toast')).toContainText('This is a form field, not text on the page. Fill it in with Fill & sign.');
  });

  test('a form filled in Fill & sign and saved keeps its fields: Edit text leaves them alone, and the drop-down still works', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('rating-own-scripts.pdf'));
    await chooseTool(page, 'Fill & sign');
    await select(page, 'rate_1').selectOption('3');
    await select(page, 'rate_2').selectOption('5');
    await expect.poll(() => form(page).locator('input[name="total"]').inputValue()).toBe('3.80');
    const saved = await save(page);

    // Saved as fields with their values, not drawn into the page.
    const { result } = await callOn<Inspected>('forms.inspect', saved, { password: null });
    const byName = Object.fromEntries(result.fields.map((field) => [field.name, field]));
    expect(byName.rate_1).toMatchObject({ type: 'choice', value: '3' });
    expect(byName.score_1).toMatchObject({ value: '1.80' });
    expect(byName.total).toMatchObject({ value: '3.80' });

    // Opened again, Edit text offers the page's words and none of the values.
    await page.goto('/');
    await openPdf(page, saved);
    const first = await enterEditText(page);
    await expect.poll(() => paragraphTexts(page)).toContainEqual(expect.stringContaining('Review'));
    const texts = (await paragraphTexts(page)).join(' | ');
    for (const value of ['1.80', '3.80', 'جيد']) expect(texts).not.toContain(value);
    await expect(first.locator('.edit-field[data-field="rate_1"]')).toHaveCount(1);

    // And the drop-down is still a drop-down that calculates.
    await chooseTool(page, 'Fill & sign');
    await select(page, 'rate_1').selectOption('4');
    await expect.poll(() => form(page).locator('input[name="score_1"]').inputValue()).toBe('2.40');
  });
});
