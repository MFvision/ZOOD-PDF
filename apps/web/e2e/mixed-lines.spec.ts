import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { textOf } from './pdfBytes';

/**
 * Lines that hold Arabic words and Latin ones.
 *
 * Such a line looks the same in a text that runs from the right and in one that runs from the left, and was read from
 * whichever end had the Latin word: "ZOOD PDF محرر ملفات" came back with its name at the end, when it was copied and in
 * Edit, and was written to the page so when a word of it was corrected.
 */
const fixture = (name: string): string => fileURLToPath(new URL(`../../../tests/fixtures/mixed-lines/${name}`, import.meta.url));
const PAPERS = fixture('office-papers.pdf');

/** What was typed on the first page, line by line. */
const TYPED = readFileSync(fixture('office-papers.txt'), 'utf8')
  .split('\n')
  .map((line) => line.split('\t'))
  .filter(([page, what]) => page === '0' && what === 'line')
  .map((line) => line[3]!);

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

/** The lines of a text, without the marks that only say which way it runs. */
const linesOf = (text: string): string[] =>
  text.split('\n').map((line) => line.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim());

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

test.describe('lines that mix Arabic and English', () => {
  test('are copied as they were typed', async ({ page, context, stayLocal: _stayLocal }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openPdf(page, PAPERS);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('ControlOrMeta+a');
    // The selection is set once the page's letters are known: copy until it is there.
    await expect(async () => {
      await page.keyboard.press('ControlOrMeta+c');
      expect(await page.evaluate(() => navigator.clipboard.readText())).not.toBe('');
    }).toPass({ timeout: 5000 });
    const copied = linesOf(await page.evaluate(() => navigator.clipboard.readText()));
    expect(TYPED.length).toBeGreaterThan(20);
    expect(TYPED.filter((line) => !copied.includes(line))).toEqual([]);
  });

  test('are corrected as they were typed, and stay so in the saved file', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, PAPERS);
    const first = await enterEditText(page);
    const corrections = [
      { line: 'ZOOD PDF محرر ملفات عربي أولاً', old: 'ملفات', now: 'مستندات' },
      { line: 'نسبة إنجاز المشروع 72.5% في نهاية Q3.', old: 'نهاية', now: 'بداية' },
      { line: 'اسم المستخدم (User name)', old: 'المستخدم', now: 'الموظف' },
    ];
    for (const { line, old, now } of corrections) {
      await first.locator(`.edit-box[aria-label$="${line}"]`).click();
      const area = first.locator('.paragraph-editor-area');
      await expect(area).toHaveValue(line);
      await area.fill(line.replace(old, now));
      await area.press(APPLY);
      await expect(first.locator('.text-layer')).toContainText(line.replace(old, now));
    }
    const saved = linesOf(await textOf(await save(page)));
    const fixed = TYPED.map((line) => {
      const one = corrections.find((correction) => correction.line === line);
      return one ? line.replace(one.old, one.now) : line;
    });
    expect(fixed.filter((line) => !saved.includes(line))).toEqual([]);
  });
});
