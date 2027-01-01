import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { corpus, enterEditText, openPdf, pageBox, showWholePage, test } from './helpers';
import { textOf } from './pdfBytes';

/**
 * Words that a page shows as drawings, with the words themselves unseen over them.
 *
 * Google Docs and older Chrome write bold words so where a font has no bold, and today's Chrome a title whose letters run
 * from one colour to another. Corrected, they were in the file and nobody could see them. So what is asked here is what
 * the page shows: in Edit, and in the saved file as the viewer's own engine draws it.
 */
const GUIDE = corpus('realworld/D_gdocs_wmf_rapid_funds_guide_ar_skia_m97.pdf');
const TITLES = fileURLToPath(new URL('../../../tests/fixtures/edit/gradient-titles.pdf', import.meta.url));

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

/** A part of a page, in shares of its width and height. */
type Part = { x: number; y: number; width: number; height: number };
/** The ink in the left and in the right third of a part: how much of it there is, and its colour. */
type Ink = { share: number; colour: [number, number, number] }[];

async function inkOf(page: Page, sheet: Part, part: Part): Promise<Ink> {
  const clip = {
    x: sheet.x + part.x * sheet.width,
    y: sheet.y + part.y * sheet.height,
    width: part.width * sheet.width,
    height: part.height * sheet.height,
  };
  const picture = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const third = Math.floor(bitmap.width / 3);
    return [0, bitmap.width - third].map((left) => {
      const { data } = pen.getImageData(left, 0, third, bitmap.height);
      // The darkest dots are the middle of the strokes.
      const dots: [number, number, number][] = [];
      for (let i = 0; i < data.length; i += 4) dots.push([data[i]!, data[i + 1]!, data[i + 2]!]);
      const light = (dot: number[]) => dot[0]! + dot[1]! + dot[2]!;
      const ink = dots.filter((dot) => light(dot) < 480).sort((a, b) => light(a) - light(b));
      const full = ink.slice(0, Math.max(1, Math.floor(ink.length / 3)));
      const middle = (c: 0 | 1 | 2) => Math.round(full.reduce((sum, dot) => sum + (dot[c] ?? 255), 0) / full.length);
      return { share: ink.length / dots.length, colour: [middle(0), middle(1), middle(2)] as [number, number, number] };
    });
  }, picture);
}

/** What the saved file shows in a part of its first page, in the viewer. */
async function inkInView(page: Page, file: string, part: Part): Promise<Ink> {
  await page.goto('/');
  await openPdf(page, file);
  await showWholePage(page);
  let seen: Ink = [];
  const sheet = await pageBox(page);
  // The page is drawn a moment after it is there.
  await expect(async () => {
    const before = seen;
    seen = await inkOf(page, sheet, part);
    expect(seen).toEqual(before);
    expect(seen[0]!.share + seen[1]!.share).toBeGreaterThan(0);
  }).toPass({ intervals: [300, 300, 500, 500, 1000], timeout: 15_000 });
  return seen;
}

/** Where a text is on its page. */
async function partOf(first: Locator, has: string): Promise<Part> {
  const sheet = (await first.locator('canvas.page-canvas').boundingBox())!;
  const box = (await first.locator(`.edit-box[aria-label*="${has}"]`).boundingBox())!;
  return {
    x: (box.x - sheet.x) / sheet.width,
    y: (box.y - sheet.y) / sheet.height,
    width: box.width / sheet.width,
    height: box.height / sheet.height,
  };
}

/** Writes `now` in place of `old` in the text that has it, and applies. */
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

test.describe('words that are shown as drawings are seen after a correction', () => {
  // The viewer draws no line thinner than one dot, so on a screen of few dots words that are made heavier look more so
  // than they are. This is the owner's: 200%.
  test.use({ deviceScaleFactor: 2 });

  for (const { file, has, old, now, reads } of [
    { file: GUIDE, has: 'الحد الأقصى 500', old: '500', now: '600', reads: 'الحد الأقصى 600 محرف' },
    { file: TITLES, has: 'Grow with', old: 'Grow', now: 'Grew', reads: 'Grew with confidence' },
  ]) {
    test(`"${reads}"`, async ({ page, stayLocal: _stayLocal }) => {
      await page.goto('/');
      await openPdf(page, file);
      const first = await enterEditText(page);
      const part = await partOf(first, has);
      await correct(first, has, old, now);
      const fixed = await partOf(first, now);
      const saved = await save(page);
      expect(await textOf(saved)).toContain(reads);

      const was = await inkInView(page, file, part);
      const is = await inkInView(page, saved, fixed);
      for (const [third, ink] of is.entries()) {
        const before = was[third]!;
        expect(ink.share, 'as much ink as before').toBeGreaterThan(0.6 * before.share);
        expect(ink.share).toBeLessThan(1.5 * before.share);
        const apart = ink.colour.map((c, k) => Math.abs(c - before.colour[k]!));
        expect(Math.max(...apart), `${ink.colour} where it was ${before.colour}`).toBeLessThan(60);
      }
    });
  }
});
