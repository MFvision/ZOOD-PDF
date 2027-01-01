import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { lettersOf, wordsSeen } from './pdfBytes';
import type { Letter } from './pdfBytes';

/**
 * Lines under words and through them go with their words.
 *
 * The page has an underlined heading, a paragraph with two parts underlined and a word struck out, an Arabic line with
 * both, a name on a line to write on, and a table (`tests/fixtures/convert-quality/README.md`). A page draws such a line
 * beside its text, as it draws a table's rules: it stayed where it was when its words were moved, corrected or deleted.
 */
const LINED = fileURLToPath(new URL('../../../tests/fixtures/convert-quality/lined-words.pdf', import.meta.url));

/** A form whose lines are underscores, filled in on top of them (`make_filled_blanks.cjs` beside it). */
const FILLED = fileURLToPath(new URL('../../../tests/fixtures/search/filled-lines.pdf', import.meta.url));

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

type Box = { x: number; y: number; width: number; height: number };

const block = (first: Locator, text: string): Locator => first.locator(`.edit-box[aria-label*=": ${text}"]`);

async function boxOf(text: Locator): Promise<Box> {
  await expect(text).toHaveCount(1);
  const box = await text.boundingBox();
  if (!box) throw new Error('the text is not on screen');
  return box;
}

/** Each word of a saved file: one with a line under it as `_word_`, and one struck out as `-word-`. */
async function wordsOf(path: string): Promise<string[]> {
  return (await wordsSeen(path)).map(({ text, under, through }) => (under ? `_${text}_` : through ? `-${text}-` : text));
}

/** The longest dark line seen in a part of the screen, level and unbroken, as a share of how wide the part is. */
async function lineSeen(page: Page, part: Box): Promise<number> {
  const picture = (await page.screenshot({ clip: part })).toString('base64');
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const { data, width, height } = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    let longest = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0, run = 0; x < width; x += 1) {
        run = data[(y * width + x) * 4]! < 150 ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
    }
    return longest / width;
  }, picture);
}

/** The app's own frames and tools are taken off the page, and only what the page shows is left. */
const pageAlone = (page: Page) =>
  page.addStyleTag({ content: '.edit-box, .block-tools { opacity: 0 !important } .edit-words { outline: none !important; box-shadow: none !important }' });

/** Opens the text that has `old`, writes `now` in its place, and applies. */
async function correct(first: Locator, old: string, now: string): Promise<void> {
  await first.locator(`.edit-box[aria-label*="${old}"]`).click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  const said = await area.inputValue();
  expect(said.split(old), `"${old}" once`).toHaveLength(2);
  await area.fill(said.replace(old, now));
  await area.press(APPLY);
  await expect(first.locator('.text-layer')).toContainText(now);
}

/** Chooses a text with the keyboard, and deletes it. */
async function takeAway(first: Locator, text: string): Promise<void> {
  await block(first, text).focus();
  await expect(first.getByRole('toolbar', { name: 'Text block' })).toBeVisible();
  await block(first, text).press('Delete');
  await expect(block(first, text)).toHaveCount(0);
}

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

test.describe('a line under words, or through them, goes with them', () => {
  test('a heading that is moved has its line under the hand, where it lands, and after Undo where it was', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, LINED);
    const first = await enterEditText(page);
    await pageAlone(page);
    const heading = block(first, 'Terms of the visit');
    const from = await boxOf(heading);
    expect(await lineSeen(page, from)).toBeGreaterThan(0.9);

    const by = { x: 90, y: 330 };
    const hand = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    await page.mouse.move(hand.x, hand.y);
    await page.mouse.down();
    await page.mouse.move(hand.x + by.x, hand.y + by.y, { steps: 10 });
    await expect(first.locator('.edit-words canvas')).toBeVisible();
    const there = { ...from, x: from.x + by.x, y: from.y + by.y };
    expect(await lineSeen(page, there), 'in the hand').toBeGreaterThan(0.9);
    expect(await lineSeen(page, from), 'where it was taken from').toBe(0);
    await page.mouse.up();

    await expect(first.locator('.edit-words')).toHaveCount(0);
    expect(await lineSeen(page, there), 'where it landed').toBeGreaterThan(0.9);
    expect(await lineSeen(page, from), 'left behind').toBe(0);
    const words = await wordsOf(await save(page));
    for (const word of ['_Terms_', '_of_', '_visit_']) expect(words).toContain(word);

    await page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => lineSeen(page, there)).toBe(0);
    expect(await lineSeen(page, from), 'back where it was').toBeGreaterThan(0.9);
  });

  test('corrected words keep their lines, each under its own words and as long as they are', async ({ page, stayLocal: _stayLocal }) => {
    const was = await wordsOf(LINED);
    for (const word of ['_visit_', '_Thursday_', '-Friday,-', '_signed_', '_landlord_', 'before']) expect(was).toContain(word);
    await page.goto('/');
    await openPdf(page, LINED);
    const first = await enterEditText(page);
    await correct(first, 'visit', 'long visit');
    await correct(first, 'noon', 'morning');
    await correct(first, 'papers', 'keys');
    await correct(first, 'كتب', 'قيل');

    const now = was.flatMap((word) => {
      if (word === '_visit_') return ['_long_', '_visit_'];
      return [word.replace('noon', 'morning').replace('papers', 'keys').replace('كتب', 'قيل')];
    });
    expect(await wordsOf(await save(page))).toEqual(now);
    await pageAlone(page);
    await page.keyboard.press('Escape');
    expect(await lineSeen(page, await boxOf(block(first, 'Terms of the long visit')))).toBeGreaterThan(0.9);
  });

  test('a heading that is deleted leaves no line, and a line to write on stays', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, LINED);
    const first = await enterEditText(page);
    await pageAlone(page);
    const from = await boxOf(block(first, 'Terms of the visit'));
    const name = await boxOf(block(first, 'Name: Ahmed'));
    // The line to write on is a little under the name.
    const below = { ...name, height: name.height + 6 };
    expect(await lineSeen(page, below)).toBe(1);

    await takeAway(first, 'Terms of the visit');
    await expect(first.locator('.text-layer')).not.toContainText('Terms');
    await expect.poll(() => lineSeen(page, from)).toBe(0);

    await takeAway(first, 'Name: Ahmed');
    await expect(first.locator('.text-layer')).not.toContainText('Ahmed');
    expect(await lineSeen(page, below), 'the line to write on').toBe(1);
  });
});

// A name corrected on a form's line of underscores took the line with it: the
// label, the line and the field below were set again in the font of the
// correction, with no line under the name (L93, 2027-01-01).
test.describe('what is filled in on a form’s line of underscores', () => {
  for (const [name, was, now] of [
    ['English', 'Sara Al Ali', 'Mona Al Harbi'],
    ['Arabic', 'سارة محمد العلي', 'نورة محمد الحربي'],
    ['a number', '0551234567', '0559876543'],
  ] as const) {
    test(`is corrected alone, and the line stays whole: ${name}`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, FILLED);
      const first = await enterEditText(page);
      // Pressed where it is seen, with the box of the form's line under it.
      const box = await boxOf(block(first, was));
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const area = first.locator('.paragraph-editor-area');
      await expect(area).toHaveValue(was);
      await area.fill(now);
      await area.press(APPLY);
      await expect(block(first, now)).toHaveCount(1);
      await expect(block(first, 'Name: ____')).toHaveCount(1);

      // Every letter and sign but the name's stands where it stood, and no
      // more came than were typed.
      const [before, after] = [await lettersOf(FILLED), await lettersOf(await save(page))];
      const without = (these: Letter[], those: Letter[]) =>
        these.filter((one) => !those.some((other) => other.char === one.char && Math.abs(other.left - one.left) < 0.1 && Math.abs(other.top - one.top) < 0.1));
      const gone = without(before, after);
      expect(before.filter(({ char }) => char === '_').length).toBe(165);
      expect(gone.filter(({ char }) => char === '_' || char === ':')).toEqual([]);
      expect(gone.length).toBeLessThanOrEqual(was.replaceAll(' ', '').length);
      expect(without(after, before).length).toBeLessThanOrEqual(now.replaceAll(' ', '').length);
      expect(after.filter(({ char }) => char === '_')).toHaveLength(165);
    });
  }
});
