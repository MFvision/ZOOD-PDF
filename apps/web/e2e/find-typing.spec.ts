import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, openPdf, test } from './helpers';

/**
 * Ctrl+F, and the words typed after it.
 *
 * They belong to the search field, wherever the cursor was and however soon
 * they come. In a form the cursor went to the form's own first field, its
 * words chosen, and the search typed over them (row G21). And what was typed
 * before the field was drawn went to the page: the first letter was lost and
 * a space turned the page (row G20).
 */
const LONG = 'generated/perf-text-100-pages.pdf';
const search = (page: Page) => page.locator('embedpdf-container [data-sidebar-id="search-panel"]').getByPlaceholder('Search');
const pageBox = (page: Page) => page.getByRole('textbox', { name: 'Current page' });

const open = async (page: Page, name: string) => {
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(corpus(name));
  await expect(pageBox(page)).toBeVisible({ timeout: 30_000 });
};

test('in a form, the words searched for never go into one of its fields', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/acroform-pdflib-arabic-fields.pdf'));
  const name = page.locator('embedpdf-container').getByRole('textbox', { name: 'الاسم الكامل' });
  await name.fill('Sara');
  for (const from of ['a field of the form', 'the page']) {
    if (from === 'the page') await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+f');
    await expect(search(page), from).toBeFocused();
    await page.keyboard.type('zood');
    await expect(search(page), from).toHaveValue('zood');
    await expect(name, from).toHaveValue('Sara');
  }
});

for (const [when, wait] of [
  ['the moment a file shows', 0],
  ['a moment after a file shows', 300],
  ['in a file that is open', 4000],
] as const) {
  test(`words typed at once after Ctrl+F are searched for, ${when}`, async ({ page, stayLocal: _ }) => {
    await open(page, LONG);
    await page.waitForTimeout(wait);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('a b cx');
    await page.keyboard.press('Backspace');
    await expect(search(page)).toBeFocused({ timeout: 15_000 });
    await expect(search(page)).toHaveValue('a b c');
    await expect(pageBox(page)).toHaveValue('1');
    // And the keyboard is the field's from then on.
    await page.keyboard.type(' d');
    await expect(search(page)).toHaveValue('a b c d');
  });
}

test('words typed at once after Ctrl+F do not turn the page that was asked for', async ({ page, stayLocal: _ }) => {
  await open(page, LONG);
  await page.waitForTimeout(3000);
  await pageBox(page).fill('40');
  await pageBox(page).press('Enter');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('a b c ');
  await expect(search(page)).toHaveValue('a b c ');
  await page.waitForTimeout(1500);
  await expect(pageBox(page)).toHaveValue('40');
});

test('Enter typed with the words searches for them, and Escape takes the search away', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus(LONG));
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('OpenType\n');
  await expect(search(page)).toHaveValue('OpenType');
  await expect(page.locator('embedpdf-container [data-sidebar-id="search-panel"]')).toContainText(/Matches: [1-9]/, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(search(page)).toBeHidden();

  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await expect(search(page)).toBeHidden();
});

// The box was drawn empty, and the words of the search before were put in a moment later (row G22): new words typed at
// once were lost under them, and words typed a little later were added to them.
test('opened again after a search, the box has the old words chosen, and new ones typed at once take their place', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus(LONG));
  await page.keyboard.press('ControlOrMeta+f');
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('zood');
  await page.waitForTimeout(1000);
  const words = ['a b c ', 'open', 'ab', 'type one', 'x', 'last words'];
  let before = 'zood';
  for (const [round, next] of words.entries()) {
    await page.keyboard.press('Escape');
    await expect(search(page)).toBeHidden();
    await page.waitForTimeout(round % 2 ? 1000 : 200);
    await page.keyboard.press('ControlOrMeta+f');
    if (round > 3) {
      // At a person's speed: the old words are there first, all of them chosen.
      await expect(search(page)).toHaveValue(before);
      await expect.poll(() => search(page).evaluate((box) => [(box as HTMLInputElement).selectionStart, (box as HTMLInputElement).selectionEnd])).toEqual([0, before.length]);
    }
    await page.keyboard.type(next);
    await page.waitForTimeout(1000);
    await expect(search(page), `"${next}" after "${before}"`).toHaveValue(next);
    await expect(pageBox(page)).toHaveValue('1');
    before = next;
  }
  // And it is these words that are searched for.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('OpenType');
  await expect(page.locator('embedpdf-container [data-sidebar-id="search-panel"]')).toContainText(/Matches: [1-9]/, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('embedpdf-container [data-sidebar-id="search-panel"]')).toContainText(/Matches: [1-9]/, { timeout: 20_000 });
});

test('Arabic letters typed at once are searched for too, and a shortcut among them is left to its command', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus(LONG));
  // As an Arabic keyboard sends them, in one breath: Playwright puts letters no US keyboard has straight into a field.
  const taken = await page.evaluate(() => {
    const press = (key: string, init: KeyboardEventInit = {}) =>
      !document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true, ...init }));
    press('ب', { code: 'KeyF', ctrlKey: true });
    return {
      letters: ['م', 'ي', ' ', 'ز', 'x', 'Backspace'].map((key) => press(key)),
      altGr: press('€', { ctrlKey: true, altKey: true, modifierAltGraph: true }),
      other: press('F8'),
      composing: press('a', { isComposing: true }),
    };
  });
  expect(taken).toEqual({ letters: Array(6).fill(true), altGr: true, other: false, composing: false });
  await expect(search(page)).toHaveValue('مي ز€');
});

test('Find in the menu and the button: words typed at once are searched for', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/acroform-pdflib-arabic-fields.pdf'));
  await page.getByRole('toolbar').getByRole('button', { name: 'Find', exact: true }).click();
  await page.keyboard.type('a b');
  await expect(search(page)).toHaveValue('a b');
  await page.keyboard.press('Escape');
  await expect(search(page)).toBeHidden();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Find/ }).first().click();
  await page.keyboard.type('c d');
  await expect(search(page)).toHaveValue('c d');
});

test('with a window open over the pages, Ctrl+F leaves what is typed to the window', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus(LONG));
  await page.keyboard.press('ControlOrMeta+Shift+n');
  const number = page.locator('dialog[open] input').first();
  await expect(number).toBeFocused();
  await page.keyboard.press('ControlOrMeta+f');
  await number.press('ControlOrMeta+a');
  await page.keyboard.type('12');
  await expect(number).toHaveValue('12');
  await expect(search(page)).toBeHidden();
});
