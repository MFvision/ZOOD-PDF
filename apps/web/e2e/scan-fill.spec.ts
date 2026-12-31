import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, openPdf, test } from './helpers';
import { callOn } from './pdfBytes';

/**
 * A scanned form in Fill & sign (the owner's note N1, 2026-12-31): a page
 * that is one picture has no fields, so Fill & sign had nothing to fill and
 * My details had nothing to go by. The places to write in are found in the
 * picture, marked on the page and offered; nothing is in the file until the
 * person says so, and Undo takes it all back. The forms are made up
 * (`tests/fixtures/forms-scanned/make.py`): nobody's details are in them.
 */
const scan = (name: string) => fileURLToPath(new URL(`../../../tests/fixtures/forms-scanned/${name}.pdf`, import.meta.url));
const pane = (page: Page) => page.locator('.pane-end');
const offer = (page: Page) => pane(page).getByRole('group', { name: 'Places to fill in' });
const places = (page: Page) => page.locator('.proposal-layer .proposal');
/** The value offered for the place with this label. */
const value = (page: Page, label: string | RegExp) => offer(page).getByRole('listitem').filter({ hasText: label }).getByRole('textbox');

const ME = {
  'Name (Arabic)': 'سارة العتيبي',
  'Name (English)': 'Sara Alotaibi',
  'National ID / Iqama number': '1023456789',
  'Mobile phone': '0501234567',
  'E-mail': 'sara@example.sa',
  'Date of birth': '1990-03-07',
  Nationality: 'سعودية',
};

async function details(page: Page, values: Record<string, string>): Promise<void> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  for (const [label, text] of Object.entries(values)) await sheet.getByLabel(label, { exact: true }).first().fill(text);
  await sheet.getByRole('button', { name: 'Save my details' }).click();
  await expect(sheet).toContainText('Saved on this device.');
  await sheet.getByRole('button', { name: 'Close' }).click();
}

/** Opens a scan in Fill & sign and waits until its places are found and their words read. */
async function look(page: Page, name: string, mine: Record<string, string> | null = ME, from = scan(name)): Promise<void> {
  await page.goto('/');
  if (mine) await details(page, mine);
  await openPdf(page, from);
  await chooseTool(page, 'Fill & sign');
  await expect(offer(page)).toHaveAttribute('data-state', 'found', { timeout: 120_000 });
}

async function save(page: Page, name: string): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  const path = `test-results/scan-fill-${name}.pdf`;
  await download.saveAs(path);
  return path;
}

/** The fields of a saved file, by the words beside them. */
async function fields(path: string): Promise<Record<string, string>> {
  const { result } = await callOn<{ fields: { name: string; value: string }[] }>('forms.inspect', path, { password: null });
  return Object.fromEntries(result.fields.map((field) => [field.name, field.value]));
}

test.describe('a scanned form is filled in', () => {
  test.setTimeout(240_000);

  test('an Arabic scan: its places are marked, filled from My details once approved, undone, redone, saved and opened again', async ({ page, stayLocal: _ }) => {
    await look(page, 'ar-lines-a');
    // Every place to write in is marked on the page, and none of it is in the file yet.
    expect(await places(page).count()).toBeGreaterThanOrEqual(12);
    await expect(value(page, 'الاسم الكامل')).toHaveValue('سارة العتيبي');
    await expect(value(page, 'رقم الجوال')).toHaveValue('0501234567');
    await expect(value(page, 'البريد')).toHaveValue('sara@example.sa');
    await expect(value(page, 'تاريخ الميلاد')).toHaveValue('07/03/1990');
    await expect(value(page, 'رقم الهوية')).toHaveValue('1023456789');
    await expect(value(page, 'الجنسية')).toHaveValue('سعودية');
    expect(await fields(await save(page, 'before'))).toEqual({});

    await offer(page).getByRole('button', { name: /^Fill in 6/ }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'done');
    await expect(places(page)).toHaveCount(0);
    const filled = await fields(await save(page, 'filled'));
    const said = Object.values(filled).filter(Boolean).sort();
    expect(said).toEqual(['سارة العتيبي', '0501234567', 'sara@example.sa', '07/03/1990', '1023456789', 'سعودية'].sort());
    // What is not in My details is a place to type in, and empty.
    expect(Object.keys(filled).length).toBeGreaterThanOrEqual(11);

    // One Undo takes back the values and the places together; Redo brings both.
    await offer(page).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'found', { timeout: 30_000 });
    expect(await fields(await save(page, 'undone'))).toEqual({});
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(offer(page)).toHaveCount(0);
    const path = await save(page, 'redone');
    expect(await fields(path)).toEqual(filled);

    await page.goto('/');
    await openPdf(page, path);
    await expect(page.locator('embedpdf-container input[name*="الاسم"]').first()).toHaveValue('سارة العتيبي');
  });

  test('a place ZOOD is not sure of is left empty, and is typed in on the page', async ({ page, stayLocal: _ }) => {
    await look(page, 'ar-lines-a', { 'Name (Arabic)': 'سارة العتيبي' });
    await expect(offer(page).getByRole('listitem')).toHaveCount(1);
    await offer(page).getByRole('button', { name: /^Fill in 1/ }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'done');
    const course = page.locator('embedpdf-container :is(input, textarea)[name*="الدورة"]').first();
    await expect(course).toHaveValue('');
    await course.click();
    await page.keyboard.type('السباحة', { delay: 60 });
    await page.keyboard.press('Tab');
    const filled = await fields(await save(page, 'typed'));
    expect(Object.values(filled).filter(Boolean).sort()).toEqual(['السباحة', 'سارة العتيبي'].sort());
  });

  test("an emergency contact's name and telephone are not filled with the person's own", async ({ page, stayLocal: _ }) => {
    // «In an emergency we call»: Name, Relationship, Telephone.
    await look(page, 'health-a');
    await expect(offer(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
    await offer(page).getByRole('button', { name: /^Let me type in them/ }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'done');
    expect(Object.values(await fields(await save(page, 'health'))).filter((text) => text && text !== 'Off')).toEqual([]);
  });

  test('a form with a member and an emergency contact: only the member is the person', async ({ page, stayLocal: _ }) => {
    await look(page, 'bi-form-a');
    await offer(page).getByRole('button', { name: /^Fill in/ }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'done');
    const filled = await fields(await save(page, 'member'));
    const at = (word: RegExp) => Object.entries(filled).filter(([name]) => word.test(name)).map(([, text]) => text);
    expect(at(/contact/i).filter(Boolean)).toEqual([]);
    expect(Object.values(filled)).toContain('0501234567');
    expect(Object.values(filled)).toContain('sara@example.sa');
  });

  test('places taken away on the page or left out of the list are not filled', async ({ page, stayLocal: _ }) => {
    await look(page, 'ar-lines-a');
    const before = await places(page).count();
    await page.locator('.proposal[data-proposal*="الجنسية"]').press('Delete');
    await expect(places(page)).toHaveCount(before - 1);
    await offer(page).getByRole('listitem').filter({ hasText: 'رقم الهوية' }).getByRole('checkbox').uncheck();
    await offer(page).getByRole('button', { name: /^Fill in 4/ }).click();
    await expect(offer(page)).toHaveAttribute('data-state', 'done');
    const filled = await fields(await save(page, 'left-out'));
    expect(Object.values(filled)).not.toContain('سعودية');
    expect(Object.values(filled)).not.toContain('1023456789');
    expect(Object.keys(filled).some((name) => name.includes('الهوية'))).toBe(true);
    expect(Object.keys(filled).some((name) => name.includes('الجنسية'))).toBe(false);
  });

  test('“Not now” puts the marks away, and they can be asked for again', async ({ page, stayLocal: _ }) => {
    await look(page, 'en-boxes-a');
    await offer(page).getByRole('button', { name: 'Not now' }).click();
    await expect(places(page)).toHaveCount(0);
    expect(await fields(await save(page, 'not-now'))).toEqual({});
    await offer(page).getByRole('button', { name: 'Show the places to fill in' }).click();
    await expect(places(page).first()).toBeVisible();
  });

  // The same made-up form as a phone's scanning app or a careless hand leaves it (`ar-lines.pdf`, turned or stamped).
  for (const [name, what] of [
    ['scan-stamped', "with a scanning app's stamp as its only text"],
    ['scan-turned-upright', 'lying on its side in the file and shown upright'],
  ] as const) {
    test(`a scan ${what} is offered its places`, async ({ page, stayLocal: _ }) => {
      await look(page, name, ME, fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}.pdf`, import.meta.url)));
      await expect(value(page, 'الاسم الكامل')).toHaveValue('سارة العتيبي');
      await expect(value(page, 'رقم الجوال')).toHaveValue('0501234567');
      await offer(page).getByRole('button', { name: /^Fill in/ }).click();
      await expect(offer(page)).toHaveAttribute('data-state', 'done');
      expect(Object.values(await fields(await save(page, name)))).toContain('سارة العتيبي');
    });
  }

  // What is written on such a page would stand the other way to the form.
  for (const name of ['scan-upside-down', 'scan-sideways']) {
    test(`${name}: the person is told to turn the page first, and nothing is offered`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}.pdf`, import.meta.url)));
      await chooseTool(page, 'Fill & sign');
      await expect(pane(page)).toContainText('Page 1 was scanned on its side or upside down', { timeout: 60_000 });
      await expect(places(page)).toHaveCount(0);
    });
  }

  test('a printed page with nothing to fill in offers nothing', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, scan('printed'));
    await chooseTool(page, 'Fill & sign');
    await expect(pane(page)).toContainText('This file has no fields to fill in', { timeout: 60_000 });
    await expect(offer(page)).toHaveCount(0);
    await expect(places(page)).toHaveCount(0);
  });
});
