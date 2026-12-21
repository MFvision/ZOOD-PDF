import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, openPdf, pageBox, test } from './helpers';
import { callOn, readable } from './pdfBytes';
import { readFileSync } from 'node:fs';

/**
 * Filling a form's drop-downs and lists, as HR forms hold them
 * (tests/fixtures/forms/make_choices.py; no real data). The owner, 2026-12-21:
 * tick boxes worked, but a drop-down, "when you select it, it does not work",
 * and choosing or ticking should fill the fields that follow from it.
 */
const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}`, import.meta.url));

const panel = (page: Page) => page.locator('.pane-end');
const form = (page: Page) => page.locator('embedpdf-container');
const select = (page: Page, name: string) => form(page).locator(`select[name="${name}"]`);
const undo = (page: Page) => form(page).getByRole('button', { name: 'Undo' });

/** The form's values as EmbedPDF holds them, by field name; empty ones left out. */
const values = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(async () => {
    interface Registry {
      getPlugin(id: string): { provides(): never };
    }
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const manager = registry.getPlugin('document-manager').provides() as { getActiveDocumentId(): string };
    const forms = registry.getPlugin('form').provides() as {
      forDocument(id: string): { getFormValues(): Record<string, string> };
    };
    const all = forms.forDocument(manager.getActiveDocumentId()).getFormValues();
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== '' && value !== 'Off'));
  });

/** What a drop-down shows the person: the words of its chosen option, when its own text is what is seen. */
const shown = (control: Locator) =>
  control.evaluate((node) => {
    const element = node as HTMLSelectElement;
    const style = getComputedStyle(element);
    return { seen: style.opacity === '1', words: element.selectedOptions[0]?.text ?? '', direction: style.direction };
  });

async function save(page: Page): Promise<{ path: string; bytes: Buffer }> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/saved-${download.suggestedFilename()}`;
  await download.saveAs(path);
  return { path, bytes: readFileSync(path) };
}

interface Inspected {
  fields: { name: string; value: string }[];
  notRun: unknown[];
}
/** The saved file's values, read by the core as any reader would read them. */
async function savedValues(path: string): Promise<Record<string, string>> {
  const { result } = await callOn<Inspected>('forms.inspect', path, { password: null });
  return Object.fromEntries(result.fields.filter((f) => f.value !== '' && f.value !== 'Off').map((f) => [f.name, f.value]));
}

/** Clicks a point of the page given in PDF points from its top-left corner (A4: 595 wide). */
async function clickAt(page: Page, x: number, fromTop: number): Promise<void> {
  const box = await pageBox(page);
  const scale = box.width / 595;
  await page.mouse.click(box.x + x * scale, box.y + fromTop * scale);
}

test.describe('drop-downs and lists', () => {
  test('a choice shows the words chosen, is kept by Save for every reader, and Undo takes it back', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');

    // With the keyboard, as a person opens a list and picks from it.
    await select(page, 'city').click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah' });
    // Words that are their own value: PDFium's picture of the field says them.
    expect(await shown(select(page, 'city'))).toMatchObject({ seen: false, words: 'Jeddah' });

    // "Finance" is stored as FIN: the field showed FIN. Now it shows the words chosen.
    await select(page, 'dept').selectOption('Finance');
    await expect.poll(() => values(page)).toMatchObject({ dept: 'FIN' });
    await expect.poll(() => shown(select(page, 'dept'))).toMatchObject({ seen: true, words: 'Finance', direction: 'ltr' });

    // Arabic options showed nothing at all once chosen.
    await select(page, 'nationality').selectOption('مصري');
    await expect.poll(() => shown(select(page, 'nationality'))).toMatchObject({ seen: true, words: 'مصري', direction: 'rtl' });
    await select(page, 'region').selectOption('الغربية');
    await expect.poll(() => shown(select(page, 'region'))).toMatchObject({ seen: true, words: 'الغربية', direction: 'rtl' });

    // Under a parent field, with the options on the parent, and in a font the file does not hold.
    await select(page, 'emp.grade').selectOption('G2');
    await select(page, 'emp2.band').selectOption('B3');
    await select(page, 'nofont').selectOption('Night');
    await expect.poll(() => values(page)).toMatchObject({ 'emp.grade': 'G2', 'emp2.band': 'B3', nofont: 'Night', region: 'W' });

    // Lists: one choice, and several. Each is drawn once (its options showed doubled).
    const level = form(page).getByText('Senior', { exact: true });
    await level.click();
    await expect.poll(() => values(page)).toMatchObject({ level: 'Senior' });
    await form(page).getByText('Excel', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ skills: 'Excel' });
    await form(page).getByText('Arabic', { exact: true }).click();
    await page.mouse.click(5, 500);
    await expect(level.locator('xpath=../..').locator('img')).toHaveCount(0);
    await expect(form(page).getByText('Senior', { exact: true })).toHaveCount(1);

    // A read-only drop-down cannot be opened; a required field is marked so.
    await expect(select(page, 'locked')).toBeDisabled();
    await expect(form(page).locator('input[name="needed"]')).toHaveAttribute('required', '');

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({
      city: 'Jeddah',
      dept: 'FIN',
      nationality: 'مصري',
      region: 'W',
      'emp.grade': 'G2',
      'emp2.band': 'B3',
      nofont: 'Night',
      level: 'Senior',
      skills: 'Excel, Arabic',
    });
    // What other readers draw: the option's words, not the value stored for
    // them; the Arabic ones joined, in a face the file carries.
    const text = readable(saved.bytes);
    expect(text).toContain('(Finance) Tj');
    expect(text).toContain('(Jeddah) Tj');
    expect(text).toContain('WarraqArabic');
    // Which options are chosen, by number, for readers that go by that.
    expect(text).toMatch(/\/I\s*\[\s*0\s+2\s*\]/);

    // Opened again, every choice is there and shows its words.
    await page.goto('/');
    await openPdf(page, saved.path);
    await chooseTool(page, 'Fill & sign');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah', dept: 'FIN', region: 'W', level: 'Senior' });
    expect(await shown(select(page, 'dept'))).toMatchObject({ seen: true, words: 'Finance' });
    expect(await shown(select(page, 'region'))).toMatchObject({ seen: true, words: 'الغربية' });
    expect(await shown(select(page, 'nationality'))).toMatchObject({ seen: true, words: 'مصري' });

    // A choice made now is taken back by Undo.
    await select(page, 'dept').selectOption('Human Resources');
    await expect.poll(() => values(page)).toMatchObject({ dept: 'HR' });
    await page.mouse.click(5, 500);
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ dept: 'FIN' });
  });

  // A list (not a drop-down) of Arabic options was right on screen and rows
  // of nothing in every other reader after Save: PDFium draws each row in
  // Helvetica, and only drop-downs were redrawn.
  test('a list of Arabic options keeps its rows, and the one chosen, in the saved file', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-list-ar.pdf'));
    await chooseTool(page, 'Fill & sign');
    await form(page).getByText('جدة', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ branch_ar: 'J' });
    await form(page).getByText('الفرنسية', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ langs_ar: 'الفرنسية' });
    await page.mouse.click(5, 500);

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({ branch_ar: 'J', langs_ar: 'الفرنسية' });
    // Both lists drawn by Warraq, in a face the file carries, each with its chosen row tinted.
    const text = readable(saved.bytes);
    expect(text).toContain('WarraqArabic');
    expect(text.split('/WarraqText').length - 1).toBeGreaterThanOrEqual(2);
    expect(text.split('.6 .757 .855 rg').length - 1 + (text.split('0.6 0.757 0.855 rg').length - 1)).toBeGreaterThanOrEqual(2);
  });

  // A required field was marked and nothing more: the form was saved, and
  // sent, with it empty. The save still happens; the word after it says so.
  test('Save says which required field is still empty, and saves all the same', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const toast = page.locator('.toast');
    // Nothing filled yet: reading a form is not filling it, and nothing is said.
    await save(page);
    await expect(toast).toHaveText(/Downloaded/);
    await select(page, 'city').selectOption('Jeddah');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah' });
    const first = await save(page);
    await expect(toast).toHaveText('Saved. One required field is still empty: «needed».');
    expect(await savedValues(first.path)).toMatchObject({ city: 'Jeddah' });
    // Filled: the plain word again.
    await form(page).locator('input[name="needed"]').click();
    await page.keyboard.type('Here');
    await page.mouse.click(5, 500);
    await expect.poll(() => values(page)).toMatchObject({ needed: 'Here' });
    await save(page);
    await expect(toast).toHaveText(/Downloaded/);
  });

  test('text fields keep to their length, and a date field refuses what is not a date', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const code = form(page).locator('input[name="code"]');
    await code.click();
    await page.keyboard.type('ABCDEFG');
    // Tab goes on to the next field of the form.
    await page.keyboard.press('Tab');
    await expect(form(page).locator('input[name="iban"]')).toBeFocused();
    await page.keyboard.type('123456789');
    await page.keyboard.press('Tab');
    await expect(form(page).locator('input[name="joined"]')).toBeFocused();
    await page.keyboard.type('31/02/2026');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('status').filter({ hasText: 'not a date' })).toBeVisible();
    await expect.poll(() => values(page)).toEqual({ code: 'ABCD', iban: '123456', fixed: 'Head office', locked: 'Jeddah' });
    await expect(form(page).locator('input[name="fixed"]')).toBeDisabled();
  });

  // EmbedPDF wrote a field's value at every key, each write begun before the
  // one before it had ended: on a slow computer an early write ended last and
  // "123456" stayed "12". Slowed eight times here, it lost letters in two
  // runs of three before each write was made to wait for the last.
  test('letters typed quickly on a slow computer are all kept', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const slow = await page.context().newCDPSession(page);
    await slow.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await form(page).locator('input[name="code"]').click();
    await page.keyboard.type('ABCD');
    await form(page).locator('input[name="iban"]').click();
    await page.keyboard.type('123456');
    await form(page).locator('input[name="needed"]').click();
    await page.keyboard.type('Quick brown fox');
    await page.mouse.click(5, 500);
    const typed = { code: 'ABCD', iban: '123456', needed: 'Quick brown fox' };
    await expect.poll(() => values(page), { timeout: 60_000 }).toMatchObject(typed);
    // And nothing written late takes a letter back.
    await page.waitForTimeout(3000);
    expect(await values(page)).toMatchObject(typed);
  });
});

test.describe('choices and ticks that fill other fields in', () => {
  test('a choice or a tick is calculated with at once, by the value the form stores for it; Undo takes back both', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-calc.pdf'));
    await chooseTool(page, 'Fill & sign');
    // Every script of it is run, the drop-down's own keystroke script too.
    await expect(panel(page).locator('details.form-scripts')).toHaveCount(0);

    // "Premium" stores 250: the product is worked out with the 250.
    await select(page, 'qty').selectOption('3');
    await select(page, 'price').selectOption('Premium');
    await expect.poll(() => values(page)).toMatchObject({ qty: '3', price: '250', total: '750' });
    // The form's own function, from the value stored for "Gold".
    await select(page, 'plan').selectOption('Gold');
    await expect.poll(() => values(page)).toMatchObject({ plan: 'G', plan_name: 'Gold cover' });
    // Checked and calculated with as it is chosen, with the list still in focus.
    await select(page, 'days').selectOption('15');
    await expect.poll(() => values(page)).toMatchObject({ days: '15', days_twice: '30' });
    // The drop-down's own keystroke script writes the option's value into another field.
    await select(page, 'branch').selectOption('Jeddah');
    await expect.poll(() => values(page)).toMatchObject({ branch: 'JED', branch_code: 'JED' });
    await select(page, 'branch').selectOption('Riyadh');
    await expect.poll(() => values(page)).toMatchObject({ branch: 'RUH', branch_code: 'RUH' });

    // A tick box and radio buttons: the fee follows each.
    await clickAt(page, 48, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ express: 'Yes', fee: '25' });
    await clickAt(page, 168, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Air', fee: '65' });
    await clickAt(page, 258, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Sea', fee: '35' });
    // Tick boxes that stand for numbers are added up.
    await clickAt(page, 48, 842 - 528);
    await clickAt(page, 168, 842 - 528);
    await expect.poll(() => values(page)).toMatchObject({ 'extra.a': '10', 'extra.b': '20', extras: '30' });

    // One Undo takes back the last tick and what was calculated from it
    // (it used to bring the calculated value straight back, and stop there).
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ 'extra.a': '10', extras: '10' });
    expect((await values(page))['extra.b']).toBeUndefined();
    await undo(page).click();
    await expect.poll(async () => (await values(page)).extras).toBe('0');
    // And a choice with what followed from it.
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Air', fee: '65' });

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({
      qty: '3',
      price: '250',
      total: '750',
      plan: 'G',
      plan_name: 'Gold cover',
      days: '15',
      days_twice: '30',
      branch: 'RUH',
      branch_code: 'RUH',
      express: 'Yes',
      ship: 'Air',
      fee: '65',
    });
    // The page says "Premium" and "Gold", as the person chose.
    const text = readable(saved.bytes);
    expect(text).toContain('(Premium) Tj');
    expect(text).toContain('(Gold) Tj');
    expect(text).toContain('(Riyadh) Tj');
  });
});
