import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, pageBox, test } from './helpers';
import { start, tool, words } from './markProof';
import type { Lang } from './markProof';
import { fileURLToPath } from 'node:url';

/**
 * Controls that spoke the browser's language in place of the app's: the test
 * browser is English, so in Arabic every one of these said something English
 * (2026-12-31).
 */
const P12 = fileURLToPath(new URL('../../../tests/fixtures/signatures/signer-rsa-aes.p12', import.meta.url));
const OWN = fileURLToPath(new URL('../../../tests/fixtures/forms/own-fields.pdf', import.meta.url));

const pane = (page: Page) => page.locator('.pane-end');
/** What is on screen says nothing in Latin letters. */
const LATIN = /[A-Za-z]/;

for (const lang of ['ar', 'en'] as Lang[]) {
  test(`${lang}: the file buttons of Digital signature are the app's own, and say which file was chosen`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, OWN);
    await tool(page, lang, 'tool.certificates');
    for (const input of await pane(page).locator('input[type="file"]').all()) await expect(input, 'the browser’s own is not on screen').toHaveClass(/sr-only/);
    await pane(page).getByRole('tab', { name: words(lang, 'signatures.tab.sign'), exact: true }).click();
    const choose = pane(page).getByRole('button', { name: words(lang, 'file.choose') });
    await expect(choose.first()).toBeVisible();
    expect(await pane(page).locator('input[type="file"]').count()).toBeGreaterThan(0);
    for (const input of await pane(page).locator('input[type="file"]').all()) await expect(input).toHaveClass(/sr-only/);
    if (lang === 'ar') expect(await choose.first().innerText()).not.toMatch(LATIN);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.first().click()]);
    await chooser.setFiles(P12);
    await expect(pane(page).getByRole('button', { name: 'signer-rsa-aes.p12' })).toBeVisible();
  });

  test(`${lang}: the Library's dates are picked in the app's language, and narrow the search`, async ({ page, stayLocal: _ }) => {
    test.setTimeout(120_000);
    await start(page, lang, OWN);
    await tool(page, lang, 'tool.library');
    const library = pane(page);
    await library.locator('input[type="file"][accept]').setInputFiles(corpus('generated/chrome-cairo-mixed-invoice.pdf'));
    await expect(library.locator('.library-panel')).toContainText('1', { timeout: 60_000 });
    await library.getByRole('searchbox').fill('فاتورة');
    const hits = library.locator('.library-hit-name');
    await expect(hits.first()).toBeVisible({ timeout: 60_000 });
    await library.getByRole('button', { name: words(lang, 'library.filters'), exact: true }).click();
    await expect(library.locator('input[type="date"]')).toHaveCount(0);
    const from = library.getByRole('group', { name: words(lang, 'library.filter.from'), exact: true });
    const part = (key: string) => from.getByRole('combobox', { name: words(lang, key), exact: true });
    if (lang === 'ar') {
      expect((await part('date.month').locator('option').allInnerTexts()).join('')).not.toMatch(LATIN);
      await part('date.month').selectOption({ label: 'فبراير' });
    } else await part('date.month').selectOption({ label: 'February' });
    const year = String(new Date().getFullYear());
    await part('date.year').selectOption(year);
    await expect(part('date.day').locator('option'), 'as many days as the month has').toHaveCount(1 + new Date(Number(year), 2, 0).getDate());
    await expect(hits.first(), 'half a date narrows nothing').toBeVisible();
    await part('date.month').selectOption('12');
    await part('date.day').selectOption('31');
    await expect(hits, 'nothing is newer than that').toHaveCount(0);
    await library.getByRole('button', { name: words(lang, 'library.filter.clear') }).click();
    await expect(hits.first()).toBeVisible();
    await expect(part('date.month')).toHaveValue('');
  });
}

test('ar: the properties of a form field say nothing in English, and the browser adds no words to their boxes', async ({ page, stayLocal: _ }) => {
  await start(page, 'ar', OWN);
  await tool(page, 'ar', 'tool.prepareForm');
  const gear = page.locator('embedpdf-container').getByRole('button', { name: 'خصائص الحقل' });
  await expect(async () => {
    const box = await pageBox(page);
    await page.mouse.click(box.x + (box.width * 230) / 595, box.y + (box.height * (842 - 710)) / 842);
    await expect(gear).toBeVisible({ timeout: 1000 });
  }).toPass();
  const most = page.locator('embedpdf-container').locator('label', { hasText: 'الحد الأقصى للأحرف' }).locator('xpath=..').locator('input');
  if (!(await most.isVisible())) await gear.click();
  await expect(most).toBeVisible();
  // −3 made the browser say "Value must be greater than or equal to 0" over it.
  await expect(most).toHaveAttribute('title', '');
  // Every box beside it: what it says while it is empty.
  const hints = await most.locator('xpath=../..').locator('input, textarea, select').evaluateAll((boxes) => boxes.map((box) => box.getAttribute('placeholder') ?? ''));
  expect(hints.length).toBeGreaterThan(1);
  expect(hints.join('')).not.toMatch(LATIN);
});
