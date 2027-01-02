import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, openPdf, pageBox, showWholePage, test } from './helpers';
import { core } from './pdfBytes';

/**
 * A form whose own font holds only the letters it came with. An answer in any
 * other letters was typed, kept as the field's value, and drawn by nothing:
 * the field was empty once it was left, and in the saved file (2027-01-02).
 */

const field = (page: Page, name: string) => page.locator('embedpdf-container').locator(`input[name="${name}"], select[name="${name}"]`);
const CHOICE = fileURLToPath(new URL('../../../tests/fixtures/forms/own-font-choice.pdf', import.meta.url));
const CAME = fileURLToPath(new URL('../../../tests/fixtures/forms/own-font-came.pdf', import.meta.url));
const ANSWERS = { الجنسية: 'Saudi', 'البريد الإلكتروني': 'sara@example.sa' } as const;

/** Dark dots of a picture, in a part of it. */
const dark = (rgba: ArrayLike<number>, width: number, [x0, y0, x1, y1]: readonly [number, number, number, number]) => {
  let dots = 0;
  for (let y = Math.round(y0); y < y1; y += 1) for (let x = Math.round(x0); x < x1; x += 1) if ((rgba[(y * width + x) * 4] ?? 255) < 120) dots += 1;
  return dots;
};

/** How much is drawn in a field, as the page is seen. */
async function seen(page: Page, name: string, part = 1): Promise<number> {
  const box = (await field(page, name).boundingBox())!;
  const clip = { x: box.x + 3, y: box.y + 3, width: (box.width - 26) * part, height: box.height - 6 };
  const shot = (await page.screenshot({ clip, caret: 'hide' })).toString('base64');
  return page.evaluate(async (data) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const pen = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
    pen.drawImage(picture, 0, 0);
    const dots = pen.getImageData(0, 0, picture.width, picture.height).data;
    let count = 0;
    for (let i = 0; i < dots.length; i += 4) if (dots[i]! < 120) count += 1;
    return count;
  }, shot);
}

/** Saves, and looks at each field in the saved file as the app's own engine draws it. */
async function savedIn(page: Page, names: readonly string[], path: string): Promise<number[]> {
  const sheet = await pageBox(page);
  const places = await Promise.all(names.map(async (name) => (await field(page, name).boundingBox())!));
  const save = page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  await download.saveAs(path);
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { render_page(index: number, scale: number): { width: number; rgba: Uint8Array } } };
  };
  const drawn = Document.open(new Uint8Array(readFileSync(path))).render_page(0, 2);
  const scale = drawn.width / sheet.width;
  return places.map(({ x, y, width, height }) => {
    const [left, top] = [(x - sheet.x) * scale, (y - sheet.y) * scale];
    // Not the arrow at a drop-down's end.
    return dark(drawn.rgba, drawn.width, [left + 6, top + 6, left + width * scale - 46, top + height * scale - 6]);
  });
}

test.beforeEach(async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
});

test("an answer in letters the form's own font lacks is on the page and in the saved file", async ({ page }, testInfo) => {
  await openPdf(page, corpus('generated/acroform-pdflib-arabic-fields.pdf'));
  await showWholePage(page);
  await chooseTool(page, 'Fill & sign');
  for (const [name, answer] of Object.entries(ANSWERS)) {
    await expect.poll(() => seen(page, name), `${name}, before`).toBe(0);
    await field(page, name).click();
    await page.keyboard.type(answer, { delay: 15 });
    await expect(field(page, name)).toHaveValue(answer);
  }
  await page.mouse.click(5, 500);
  for (const name of Object.keys(ANSWERS)) await expect.poll(() => seen(page, name), name).toBeGreaterThan(20);
  const saved = await savedIn(page, Object.keys(ANSWERS), testInfo.outputPath('saved.pdf'));
  for (const dots of saved) expect(dots).toBeGreaterThan(40);
});

test("an option in letters the form's own font lacks is on the page and in the saved file", async ({ page }, testInfo) => {
  await openPdf(page, CHOICE);
  await showWholePage(page);
  await chooseTool(page, 'Fill & sign');
  const name = 'الجنسية';
  await expect(field(page, name)).toBeVisible();
  await expect.poll(() => seen(page, name), 'before').toBe(0);
  await field(page, name).selectOption('Saudi');
  await page.mouse.click(5, 500);
  await expect.poll(() => seen(page, name)).toBeGreaterThan(20);
  const [dots] = await savedIn(page, [name], testInfo.outputPath('saved.pdf'));
  expect(dots).toBeGreaterThan(40);
});

// PDFium makes one up for it, in the form's own font: boxes for letters.
test('an option that came chosen, without a picture, is shown in letters', async ({ page }) => {
  await openPdf(page, CAME);
  await showWholePage(page);
  await chooseTool(page, 'Fill & sign');
  const box = field(page, 'الجنسية');
  await expect(box).toHaveValue('Saudi');
  // Its first picture stands for a moment only: how it stays is what counts.
  let came = -1;
  await expect
    .poll(async () => {
      const before = came;
      came = await seen(page, 'الجنسية');
      return came > 20 && came === before;
    }, { intervals: [500] })
    .toBe(true);
  // As it is when it is picked here.
  await box.selectOption('Jordanian');
  await expect.poll(() => seen(page, 'الجنسية')).not.toBe(came);
  await box.selectOption('Saudi');
  await page.mouse.click(5, 500);
  await expect.poll(() => seen(page, 'الجنسية')).toBe(came);
});

test('an answer shown by its own box keeps the frame of the field and the side it is set from', async ({ page }) => {
  await openPdf(page, CHOICE);
  await showWholePage(page);
  await chooseTool(page, 'Fill & sign');
  const name = 'البريد الإلكتروني';
  const box = field(page, name);
  const look = () => box.evaluate((node) => {
    const { borderTopWidth, borderTopColor, textAlign } = getComputedStyle(node);
    return { frame: parseFloat(borderTopWidth) > 0.5, colour: borderTopColor, textAlign };
  });
  await expect.poll(look).toEqual({ frame: true, colour: 'rgb(77, 77, 77)', textAlign: 'center' });
  await box.click();
  await page.keyboard.type('Team', { delay: 15 });
  await page.mouse.click(5, 500);
  await expect.poll(() => seen(page, name)).toBeGreaterThan(20);
  // In the middle: nothing in the first third of the field.
  await expect.poll(() => seen(page, name, 1 / 3)).toBe(0);
});
