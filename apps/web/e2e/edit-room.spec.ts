import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { lettersOf } from './pdfBytes';
import type { Letter } from './pdfBytes';

/**
 * A text made longer than the room under it stays off the text that stands there, and where no size of its letters makes
 * room, the person is told.
 *
 * An item written longer in the middle of a list was made smaller and still landed on the next one, and where it could
 * not fit at all nothing said so. Where the letters are is asked of PDFium, which had no part in writing them.
 */
const LISTS = fileURLToPath(new URL('../../../tests/fixtures/edit/indents.pdf', import.meta.url));

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
const NO_ROOM = /There is not enough room here for all of the new text/;

/** The letters, as they are drawn, of `words` where they stand last on the page. */
async function lettersAt(path: string, page: number, words: string): Promise<Letter[]> {
  const letters = await lettersOf(path, page, true);
  const bare = (text: string) => text.normalize('NFKC').replace(/\s/g, '');
  const owner: number[] = [];
  let said = '';
  letters.forEach((letter, k) => {
    for (const c of bare(letter.char)) {
      said += c;
      owner.push(k);
    }
  });
  const from = said.lastIndexOf(bare(words));
  expect(from, `"${words}" on page ${page + 1} of ${said}`).toBeGreaterThanOrEqual(0);
  return letters.slice(owner[from], owner[from + bare(words).length - 1]! + 1);
}

/** Opens the text that has `words`, writes `more` after it, and applies. */
async function addTo(sheet: Locator, words: string, more: string): Promise<void> {
  await sheet.locator(`.edit-box[aria-label*="${words}"]`).click();
  const area = sheet.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  await area.fill(`${await area.inputValue()} ${more}`);
  await area.press(APPLY);
  await expect(area).toHaveCount(0);
}

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

const LANGUAGES = [
  { language: 'English', sheet: 1, item: 'Open the windows', more: 'with great care and no haste', end: 'no haste', under: 'chairs' },
  { language: 'Arabic', sheet: 2, item: 'افتح نوافذ', more: 'بعناية شديدة وبدقة كبيرة', end: 'وبدقة كبيرة', under: 'الكراسي' },
];

test.describe('an item of a list written longer than its room', () => {
  for (const { language, sheet, item, more, end, under } of LANGUAGES) {
    test(`stays off the one under it, and it is said when it cannot, in ${language}`, async ({ page, stayLocal: _stayLocal }) => {
      await page.goto('/');
      await openPdf(page, LISTS);
      await enterEditText(page);
      const on = page.locator(`section[data-page="${sheet}"]`);
      await on.scrollIntoViewIfNeeded();

      await addTo(on, item, Array(6).fill(more).join(' '));
      await expect(page.getByText('The new text was made smaller to fit')).toBeVisible();
      await expect(page.getByText(NO_ROOM)).toHaveCount(0);

      const saved = await save(page);
      const last = await lettersAt(saved, sheet - 1, end);
      const next = await lettersAt(saved, sheet - 1, under);
      const foot = Math.min(...last.map(({ bottom, top }) => Math.min(bottom, top)));
      const head = Math.max(...next.map(({ bottom, top }) => Math.max(bottom, top)));
      expect(foot, `its last row ends at ${foot}, the next begins at ${head}`).toBeGreaterThan(head);

      // Much too long for any size: the person is told, until it is taken back.
      await addTo(on, item, Array(40).fill(more).join(' '));
      await expect(page.getByText(NO_ROOM)).toBeVisible();
      await page.getByRole('toolbar').getByRole('button', { name: 'Undo' }).click();
      await expect(page.getByText(NO_ROOM)).toHaveCount(0);
    });
  }
});

// A table's line drawn close under the words was taken for the tails of their letters, and the cell was set over it
// (L128). The pages are made up, printed by Chrome with a line under each row.
const CELLS = [
  { language: 'English', file: 'cell-lines-en.pdf', words: 'Deliver the boxes', end: 'glass', line: 86.2, more: 'with great care and no haste because the glass' },
  { language: 'Arabic', file: 'cell-lines-ar.pdf', words: 'يرجى تسليم', end: 'الذي في', line: 84.7, more: 'بعناية شديدة وبدقة كبيرة لأن الزجاج الذي في' },
];
for (const { language, file, words, end, line, more } of CELLS) {
  test(`a table cell written longer ends above its line, in ${language}`, async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, fileURLToPath(new URL(`../../../tests/fixtures/edit/${file}`, import.meta.url)));
    await enterEditText(page);
    await addTo(page.locator('section[data-page="1"]'), words, more);
    await expect(page.getByText('The new text was made smaller to fit')).toBeVisible();
    await expect(page.getByText(NO_ROOM)).toHaveCount(0);

    const last = await lettersAt(await save(page), 0, end);
    const foot = Math.min(...last.map(({ bottom, top }) => Math.min(bottom, top)));
    expect(foot, 'its last letters are over the line').toBeGreaterThan(841.9 - line);
  });
}
