import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { callOn, lettersOf, wordsSeen } from './pdfBytes';

/**
 * A paragraph with bold, leaning, red, larger and typewriter words, and a
 * line of Arabic with a bold word and a red one
 * (`tests/fixtures/convert-quality/README.md`).
 */
const MIXED = fileURLToPath(new URL('../../../tests/fixtures/convert-quality/mixed-looks.pdf', import.meta.url));

/**
 * A page saved from a website: a red figure, a typewriter word, links, and a word
 * in a family the app carries (`tests/fixtures/edit/make_web_page.cjs`).
 */
const WEB_PAGE = fileURLToPath(new URL('../../../tests/fixtures/edit/web-page.pdf', import.meta.url));

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

/** Each word of a saved file's first page, and what it looks like: bold, leaning, in which colour. */
async function looksOf(path: string): Promise<string[]> {
  return (await wordsSeen(path)).map(({ text, bold, leaning, color }) =>
    [text, bold && 'bold', leaning && 'leaning', color !== '000000' && color].filter(Boolean).join(' '),
  );
}

/** The colours of what the page shows, near enough: how many dots are red, and how many are dark. */
async function shown(first: Locator): Promise<{ red: number; dark: number }> {
  return first.locator('canvas.page-canvas').evaluate((node) => {
    const canvas = node as HTMLCanvasElement;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let [red, dark] = [0, 0];
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
      if (r > 140 && g < 70 && b < 70) red += 1;
      else if (r < 90 && g < 90 && b < 90) dark += 1;
    }
    return { red, dark };
  });
}

/** Opens the text that says `has`, writes `new` in place of `old` in it, and applies. */
async function correct(first: Locator, has: string, old: string, now: string): Promise<void> {
  await first.locator(`.edit-box[aria-label*="${has}"]`).click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  const said = await area.inputValue();
  expect(said.split(old), `"${old}" once`).toHaveLength(2);
  await area.fill(said.replace(old, now));
  await area.press(APPLY);
  await expect(first.locator('.text-layer')).toContainText(now);
}

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

test.describe('correcting one word leaves the look of the others alone', () => {
  test('bold, leaning and coloured words of a paragraph stay so, and a corrected one keeps its own', async ({ page, stayLocal: _stayLocal }) => {
    const was = await looksOf(MIXED);
    for (const word of ['heavy bold', 'leaning leaning', 'crimson C00000']) expect(was).toContain(word);
    await page.goto('/');
    await openPdf(page, MIXED);
    const first = await enterEditText(page);
    const before = await shown(first);

    await correct(first, 'The plain words', 'first,', 'last,');
    const after = await shown(first);
    expect(Math.abs(after.red - before.red), 'the red word is red on the screen').toBeLessThan(0.1 * before.red);
    await correct(first, 'The plain words', 'heavy', 'heavier');
    await correct(first, 'The plain words', 'crimson', 'scarlet');

    const now = was.map((word) => word.replace('first,', 'last,').replace('heavy', 'heavier').replace('crimson', 'scarlet'));
    expect(await looksOf(await save(page))).toEqual(now);
    // All of it is in the document's own fonts still.
    await expect(page.locator('.banner-warning')).toHaveCount(0);
  });

  test('a bold word and a red one of an Arabic line stay so', async ({ page, stayLocal: _stayLocal }) => {
    const was = await looksOf(MIXED);
    for (const word of ['عريض bold', 'أحمر C00000']) expect(was).toContain(word);
    await page.goto('/');
    await openPdf(page, MIXED);
    const first = await enterEditText(page);

    await correct(first, 'يبدأ السطر', 'عادي', 'واضح');
    await correct(first, 'يبدأ السطر', 'عريض', 'عريضة');
    const now = was.map((word) => word.replace('عادي', 'واضح').replace('عريض', 'عريضة'));
    expect(await looksOf(await save(page))).toEqual(now);
  });

  test('on a page saved from a website a new word has its own colour, and a link goes along with its words', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, WEB_PAGE);
    const first = await enterEditText(page);
    await correct(first, 'Amount due', 'riyals', 'dollars');
    await correct(first, 'Warning:', 'Warning:', 'Note:');
    await correct(first, 'The reference', 'reference', 'number');
    await correct(first, 'Send a signed', 'signed', 'stamped and dated');
    await correct(first, '24', '24', '77');

    const path = await save(page);
    const seen = await wordsSeen(path);
    const look = (word: string) => {
      const { bold, color, size } = seen.find(({ text }) => text === word)!;
      return [bold, color, Math.round(size)];
    };
    expect(look('12,750.00')).toEqual([true, 'C00000', 12]);
    expect(look('dollars')).toEqual([false, '000000', 12]);
    expect(look('Note:')).toEqual([true, 'C00000', 12]);
    expect(look('77')).toEqual([false, '000000', 12]);

    const { result } = await callOn<{ links: { rect: [number, number, number, number]; to: { uri?: string } }[] }>('links.list', path, { page: 0 });
    const links = result.links.filter(({ to }) => to.uri === 'https://example.org/region');
    expect(links).toHaveLength(1);
    const [x, , width] = links[0]!.rect;
    // What the other reader finds over the link, from end to end.
    const letters = await lettersOf(path);
    const line = letters.map(({ char }) => char).join('');
    const from = line.indexOf('regionaloffice');
    const [start, end] = [letters[from]!, letters[from + 'regionaloffice'.length - 1]!];
    expect(Math.abs(x - start.left)).toBeLessThan(2);
    expect(Math.abs(x + width - end.right)).toBeLessThan(2);
  });
});
