import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, openPdf, test } from './helpers';
import { callOn } from './pdfBytes';

/**
 * My details and dates, from the break-test of 2026-12-31 (docs/bugs/BUGS.md:
 * F1 is A9, F2 is A8, F3 is A10). Each failed before its fix. `break-hr.pdf`
 * is a made-up form: nobody's details are in it.
 */
const fixture = (n: string) => fileURLToPath(new URL(`../../../tests/fixtures/forms/${n}`, import.meta.url));
const embed = (p: Page) => p.locator('embedpdf-container');
const pane = (p: Page) => p.locator('.pane-end');
const press = (p: Page, name: string | RegExp) => pane(p).getByRole('button', { name, exact: typeof name === 'string' }).first().click();
const field = (p: Page, n: string) => embed(p).locator(`input[name="${n}"]`);
async function start(p: Page, file: string) { await p.goto('/'); await openPdf(p, fixture(file)); await chooseTool(p, 'Fill & sign'); }
async function save(p: Page, name: string, key = false) {
  const [d] = await Promise.all([p.waitForEvent('download'), key ? p.keyboard.press('Control+s') : p.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  const path = `test-results/break-${name}.pdf`; await d.saveAs(path); return path;
}
async function saved(path: string): Promise<Record<string, string>> {
  const { result } = await callOn<{ fields: { name: string; value: string }[] }>('forms.inspect', path, { password: null });
  return Object.fromEntries(result.fields.map((f) => [f.name, f.value]));
}
async function details(p: Page, values: Record<string, string>) {
  await p.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await p.getByRole('menuitem', { name: /^Settings…/ }).click();
  const s = p.getByRole('dialog', { name: 'Settings' });
  await s.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  for (const [k, v] of Object.entries(values)) await s.getByLabel(k, { exact: true }).first().fill(v);
  await s.getByRole('button', { name: 'Save my details' }).click();
  await expect(s).toContainText('Saved on this device.');
  await s.getByRole('button', { name: 'Close' }).click();
}
async function fillFromDetails(p: Page) { await press(p, 'Fill from my details'); await press(p, /^Fill \d+ field/); await expect(pane(p).locator('.wallet-fill')).toContainText('Filled'); }

for (const key of [false, true]) test(`F1 a wrong date still in its box is not in the saved file (${key ? 'Ctrl+S' : 'Save button'})`, async ({ page, stayLocal: _ }) => {
  await start(page, 'break-hr.pdf');
  await field(page, 'd1').click(); await page.keyboard.type('31/02/2026', { delay: 80 }); await page.waitForTimeout(600);
  expect((await saved(await save(page, 'date', key))).d1).toBe('');
});
test('F2 two fields on one line: each gets its own detail', async ({ page, stayLocal: _ }) => {
  await page.goto('/'); await details(page, { 'Date of birth': '1990-03-07', 'Mobile phone': '0501234567', 'E-mail': 's@example.sa' });
  await openPdf(page, fixture('en-form.pdf')); await chooseTool(page, 'Prepare form');
  await press(page, 'Detect fields'); await press(page, /^Create fields/); await expect(pane(page).locator('.proposal-list')).toHaveCount(0);
  await chooseTool(page, 'Fill & sign'); await fillFromDetails(page);
  const v = await saved(await save(page, 'line'));
  expect(v.Phone).toBe('0501234567'); expect(v.Email).toBe('s@example.sa');
});
test('F3 a phone number longer than its field is not cut without a word', async ({ page, stayLocal: _ }) => {
  await page.goto('/'); await details(page, { 'Mobile phone': '+966 50 123 4567' });
  await openPdf(page, fixture('break-hr.pdf')); await chooseTool(page, 'Fill & sign'); await fillFromDetails(page);
  expect((await saved(await save(page, 'phone'))).t3).not.toBe('+966 50 12');
});
test('A25 a birth date is written the way the date field asks', async ({ page, stayLocal: _ }) => {
  await page.goto('/'); await details(page, { 'Date of birth': '1990-03-07' });
  await openPdf(page, fixture('break-hr.pdf')); await chooseTool(page, 'Fill & sign'); await fillFromDetails(page);
  const v = await saved(await save(page, 'birth'));
  // t2 asks for dd/mm/yyyy, t11 for mm/dd/yyyy; t5 says nothing.
  expect([v.t2, v.t11, v.t5]).toEqual(['07/03/1990', '03/07/1990', '1990-03-07']);
});
test('A10 a number is written the short way when that fits, and said when nothing does', async ({ page, stayLocal: _ }) => {
  await page.goto('/'); await details(page, { 'Mobile phone': '+966 50 123 4567', 'E-mail': 's@example.sa' });
  await openPdf(page, fixture('break-hr.pdf')); await chooseTool(page, 'Fill & sign'); await fillFromDetails(page);
  expect((await saved(await save(page, 'short'))).t3).toBe('0501234567');
  // Another country's number has no shorter way of being written.
  await page.goto('/'); await details(page, { 'Mobile phone': '+971 50 123 4567', 'Name (Arabic)': 'سارة' });
  await openPdf(page, fixture('break-hr.pdf')); await chooseTool(page, 'Fill & sign');
  await press(page, 'Fill from my details');
  await expect(pane(page)).toContainText('Too long for this field, which takes 10 characters');
  await press(page, /^Fill \d+ field/);
  const v = await saved(await save(page, 'long'));
  expect([v.t1, v.t3]).toEqual(['سارة', '']);
});
test('A9 a right date is kept by Ctrl+S with the cursor still in its box; a refused one is named', async ({ page, stayLocal: _ }) => {
  await start(page, 'break-hr.pdf');
  await field(page, 'd1').click(); await page.keyboard.type('28/02/2026', { delay: 60 });
  expect((await saved(await save(page, 'right', true))).d1).toBe('28/02/2026');
  await expect(field(page, 'd1')).toBeFocused();
  await page.keyboard.press('Control+a'); await page.keyboard.type('31/02/2026', { delay: 60 });
  expect((await saved(await save(page, 'wrong', true))).d1).toBe('28/02/2026');
  await expect(page.locator('.toast')).toContainText('The value typed in “d1” is not one this form takes');
});
