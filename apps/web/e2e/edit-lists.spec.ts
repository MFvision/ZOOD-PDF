import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { lettersOf } from './pdfBytes';
import type { Letter } from './pdfBytes';

/**
 * A corrected item of a list stands as it did: its words as far from the number as they were, and where it goes on, under
 * its words. Page 1 of the sample is in English and page 2 in Arabic, and each has a short item and one of several rows.
 *
 * Edit set a text again with one space between two words and every row from the edge, so one letter corrected moved the
 * words against their number. Where the letters are is asked of PDFium, which had no part in writing them.
 */
const LISTS = fileURLToPath(new URL('../../../tests/fixtures/edit/indents.pdf', import.meta.url));

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

const middle = ({ top, bottom }: Letter) => (top + bottom) / 2;

/**
 * Where an item of a list stands, `words` to `end` its own and the number before them: where the number does, where the
 * words begin, and where each of their other rows does. The end is said once on the page.
 */
async function starts(path: string, page: number, words: string, end: string): Promise<number[]> {
  const letters = await lettersOf(path, page);
  const bare = (text: string) => text.normalize('NFKC').replace(/\s/g, '');
  const owner: number[] = [];
  let said = '';
  letters.forEach((letter, k) => {
    for (const c of bare(letter.char)) {
      said += c;
      owner.push(k);
    }
  });
  const to = said.indexOf(bare(end));
  expect(to, `"${end}" on page ${page + 1} of ${said}`).toBeGreaterThanOrEqual(0);
  const from = said.lastIndexOf(bare(words), to);
  expect(from, `"${words}" before it`).toBeGreaterThanOrEqual(0);
  const item = letters.slice(owner[from], owner[to + bare(end).length - 1]! + 1);

  const rtl = page === 1;
  const edge = (row: Letter[]) => (rtl ? Math.max(...row.map(({ right }) => right)) : Math.min(...row.map(({ left }) => left)));
  const rows: Letter[][] = [];
  for (const letter of item) {
    const row = rows.find(([first]) => Math.abs(middle(first!) - middle(letter)) < 6);
    if (row) row.push(letter);
    else rows.push([letter]);
  }
  const beside = letters.filter((letter) => Math.abs(middle(letter) - middle(item[0]!)) < 6);
  return [edge(beside), ...rows.map(edge)];
}

/** Opens the text that has `old`, writes `now` in its place, and applies. */
async function correct(sheet: Locator, old: string, now: string): Promise<void> {
  await sheet.locator(`.edit-box[aria-label*="${old}"]`).click();
  const area = sheet.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  const said = await area.inputValue();
  expect(said.split(old), `"${old}" once`).toHaveLength(2);
  await area.fill(said.replace(old, now));
  await area.press(APPLY);
  await expect(sheet.locator('.text-layer')).toContainText(now);
}

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

const LANGUAGES = [
  {
    language: 'an English',
    sheet: 1,
    items: [
      { from: 'Count', to: 'the chairs', now: 'the tables' },
      { from: 'Put a glass', to: 'sit down at it', now: 'sit down at us' },
    ],
  },
  {
    language: 'an Arabic',
    sheet: 2,
    items: [
      { from: 'عد', to: 'الكراسي', now: 'الطاولات' },
      { from: 'ضع كأسا', to: 'في ذلك اليوم', now: 'في ذلك الشهر' },
    ],
  },
];

test.describe('an item of a list that is corrected', () => {
  for (const { language, sheet, items } of LANGUAGES) {
    test(`stays beside its number and goes on under its words, in ${language} list`, async ({ page, stayLocal: _stayLocal }) => {
      const before = await Promise.all(items.map(({ from, to }) => starts(LISTS, sheet - 1, from, to)));
      // The words stand well away from the number, and the other rows of the longer one under them.
      for (const [number, words, ...others] of before) {
        expect(Math.abs(words! - number!)).toBeGreaterThan(12);
        for (const row of others) expect(Math.abs(row - words!)).toBeLessThan(1);
      }
      expect(before[1]!.length).toBeGreaterThan(3);

      await page.goto('/');
      await openPdf(page, LISTS);
      await enterEditText(page);
      const on = page.locator(`section[data-page="${sheet}"]`);
      await on.scrollIntoViewIfNeeded();
      for (const { to, now } of items) await correct(on, to, now);

      const saved = await save(page);
      for (const [k, { from, now }] of items.entries()) {
        const was = before[k]!;
        const is = await starts(saved, sheet - 1, from, now);
        const both = `${now}: ${is.join(' ')}, before ${was.join(' ')}`;
        expect(is, both).toHaveLength(was.length);
        is.forEach((at, n) => expect(Math.abs(at - was[n]!), both).toBeLessThan(0.75));
      }
    });
  }
});
