import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, chooseTool, openPdf, pageBox, showWholePage, test, useAction } from './helpers';
import { core, turnedCopy } from './pdfBytes';

/**
 * Fill & sign › Type on the page, and Comment › Text box: what a person types
 * on a page is all there, where they clicked, and theirs to move, change and
 * take away.
 *
 * The owner filled a scanned form on Windows (2026-12-31) and could do none of
 * that with the words he had put on it. Measured on this way of typing the
 * same day: the first one to three letters after the click were lost, the
 * words began 50 points left of the click, a long text was cut off at the
 * edge of its box, a click with nothing typed left the English words "Insert
 * text" on the page, and nothing on screen moved or deleted what was typed.
 *
 * The page is read three ways: what the viewer holds, what is seen (a picture
 * of the window), and the saved file as the app's own engine draws it, which
 * is not the one that wrote it.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

const NAME = 'Nora Saleh 2026';
/** An empty place left of the last lines of the page, with room round it. */
const EMPTY: Point = { x: 0.12, y: 0.79 };
/** Another, far from it. */
const ELSEWHERE: Point = { x: 0.7, y: 0.95 };

interface Typed extends Box {
  words: string;
  size: number;
  /** Degrees clockwise against the page as it is stored. */
  turned: number;
}

/** The texts typed on a page, as the viewer holds them: points of the page as it is stored. */
async function typedTexts(page: Page, pageIndex = 0): Promise<Typed[]> {
  return page.evaluate(async (index) => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
    const state = registry.getPlugin('annotation').provides().forDocument(id).getState();
    return ((state.pages[index] ?? []) as string[])
      .map((uid) => state.byUid[uid].object as Any)
      .filter((object) => object.type === 3)
      .map((object) => ({
        words: object.contents,
        size: object.fontSize,
        turned: object.rotation ?? 0,
        x: object.rect.origin.x,
        y: object.rect.origin.y,
        width: object.rect.size.width,
        height: object.rect.size.height,
      }));
  }, pageIndex);
}

const words = async (page: Page): Promise<string[]> => (await typedTexts(page)).map((text) => text.words);

/** The page on screen, and how many CSS px a point of it takes. */
interface Sheet extends Box {
  point: number;
}
async function sheetOf(page: Page, width = 595.28): Promise<Sheet> {
  const box = await pageBox(page);
  return { ...box, point: box.width / width };
}
const on = (sheet: Box, at: Point): Point => ({ x: sheet.x + sheet.width * at.x, y: sheet.y + sheet.height * at.y });

/** Where a typed text is in the window. */
const boxOf = (sheet: Sheet, text: Box): Box => ({
  x: sheet.x + text.x * sheet.point,
  y: sheet.y + text.y * sheet.point,
  width: text.width * sheet.point,
  height: text.height * sheet.point,
});
const centre = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** How far the only typed text is from where it was, in whole CSS px. */
async function movedBy(page: Page, sheet: Sheet, from: Box): Promise<[number, number]> {
  const [now] = await typedTexts(page);
  if (!now) throw new Error('no text is typed on the page');
  return [Math.round((now.x - from.x) * sheet.point), Math.round((now.y - from.y) * sheet.point)];
}

async function dragBy(page: Page, from: Point, by: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 3, from.y + by.y / 3, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 8 });
  await page.mouse.up();
}

/** A press as a hand makes it: down, a moment, and up, `at` a place on the button in fractions of it. */
async function handPress(page: Page, button: Locator, at: Point): Promise<void> {
  const box = (await button.boundingBox())!;
  await page.mouse.move(box.x + box.width * at.x, box.y + box.height * at.y);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
}

/** The tools beside the chosen text. */
const tools = (page: Page, name = 'Text block'): Locator => page.getByRole('toolbar', { name });
const tool = (page: Page, name: string): Locator => tools(page).getByRole('button', { name, exact: true });
/** The box the words are typed in. */
const typing = (page: Page): Locator => page.locator('.embed-text textarea');

const undo = (page: Page): Promise<void> => page.keyboard.press('ControlOrMeta+z');

/** Fill & sign, with the pen out. */
async function startTyping(page: Page, file = INVOICE): Promise<void> {
  await page.goto('/');
  await openPdf(page, file);
  // The empty places are low on the page, and a page opens larger than the window is high.
  await showWholePage(page);
  await chooseTool(page, 'Fill & sign');
  await useAction(page, 'Type on the page');
}

/** Types with a key going down for every letter: what a US keyboard lacks, Playwright puts in as if it were pasted. */
async function typeKeys(page: Page, text: string): Promise<void> {
  if (!/[^ -~]/.test(text)) return page.keyboard.type(text);
  const keyboard = await page.context().newCDPSession(page);
  for (const key of text) {
    const pressed = { key, code: 'KeyA', windowsVirtualKeyCode: 65 };
    await keyboard.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, unmodifiedText: key, ...pressed });
    await keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', ...pressed });
  }
  await keyboard.detach();
}

/** Clicks, and types in the same breath, as quick hands do. */
async function type(page: Page, at: Point, text: string): Promise<void> {
  await page.mouse.click(at.x, at.y);
  await typeKeys(page, text);
}

async function save(page: Page, press: () => Promise<void> = () => page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), press()]);
  const path = `test-results/typed-on-page-${Date.now()}-${download.suggestedFilename()}`;
  await download.saveAs(path);
  return path;
}

/* ------------------------------------------------------------- the ink */

interface Drawn {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** px for each point in the pictures `inkIn` compares. */
const FINE = 4;

async function draw(path: string): Promise<Drawn> {
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { render_page(index: number, scale: number): Drawn & { free(): void }; free(): void } };
  };
  const doc = Document.open(new Uint8Array(readFileSync(path)));
  try {
    const rendered = doc.render_page(0, FINE);
    const drawn = { width: rendered.width, height: rendered.height, rgba: rendered.rgba.slice() };
    rendered.free();
    return drawn;
  } finally {
    doc.free();
  }
}

/** The box round the ink the saved file has and the file it was made from has not, in points of the page as it is seen. */
async function inkIn(saved: string, source = INVOICE): Promise<Box | null> {
  const [before, after] = [await draw(source), await draw(saved)];
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < after.height; y += 1) {
    for (let x = 0; x < after.width; x += 1) {
      const at = (y * after.width + x) * 4;
      if (Math.abs(after.rgba[at]! - before.rgba[at]!) < 90) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
    }
  }
  return right < 0 ? null : { x: left / FINE, y: top / FINE, width: (right - left) / FINE, height: (bottom - top) / FINE };
}

/** The box round the dark ink seen in a part of the page, in points from the page's corner. `part` is in points as well. */
async function inkSeen(page: Page, sheet: Sheet, part: Box): Promise<Box | null> {
  // On whole px: a picture of a part of one is a px larger, and everything in it was measured a little off.
  const [x, y] = [Math.floor(sheet.x + part.x * sheet.point), Math.floor(sheet.y + part.y * sheet.point)];
  const clip = { x, y, width: Math.ceil(part.width * sheet.point) + 1, height: Math.ceil(part.height * sheet.point) + 1 };
  const picture = (await page.screenshot({ clip })).toString('base64');
  const found = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const pen = canvas.getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const { data, width, height } = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4;
        if (data[at]! > 140) continue;
        [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
      }
    }
    return right < 0 ? null : { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
  }, picture);
  if (!found) return null;
  return {
    x: (clip.x + found.left * clip.width - sheet.x) / sheet.point,
    y: (clip.y + found.top * clip.height - sheet.y) / sheet.point,
    width: ((found.right - found.left) * clip.width) / sheet.point,
    height: ((found.bottom - found.top) * clip.height) / sheet.point,
  };
}

/** Puts the pen away and lets the text go, so that a picture of the page has its ink and nothing of the app's. */
async function letGo(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(tools(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
}

/** Points from the click to the ink: across from where the words start, and down from the middle of their letters. */
const off = (ink: Box, at: Point, start: 'left' | 'right' = 'left'): Point => ({
  x: (start === 'left' ? ink.x : ink.x + ink.width) - at.x,
  y: ink.y + ink.height / 2 - at.y,
});

/* ----------------------------------------------------------------------- */

test.describe('words typed on a page are all there', () => {
  test('from the first letter, however soon after the click it comes, and they start where the page was clicked', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const at = on(sheet, EMPTY);
    await type(page, at, NAME);
    // Done typing: a click somewhere else on the page.
    const away = on(sheet, ELSEWHERE);
    await page.mouse.click(away.x, away.y);
    await expect.poll(() => words(page)).toEqual([NAME]);

    const ink = await inkIn(await save(page));
    if (!ink) throw new Error('the saved file has nothing new on its page');
    const from = off(ink, { x: EMPTY.x * 595.28, y: EMPTY.y * 841.89 });
    expect(Math.abs(from.x), `the words start ${from.x} points from the click`).toBeLessThan(2);
    expect(Math.abs(from.y), `their middle is ${from.y} points from the click`).toBeLessThan(2.5);
  });

  test('a click with nothing typed leaves nothing, and Cancel drops what was typed', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const [at, away] = [on(sheet, EMPTY), on(sheet, ELSEWHERE)];
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(400);
    // Thought better of: the empty box goes to where the next click is, and leaves nothing where it was.
    await page.mouse.click(away.x, away.y);
    await page.waitForTimeout(400);
    expect(await words(page)).toEqual([]);
    await expect(typing(page)).toHaveCount(1);
    const box = (await page.locator('.embed-text .typing-words').boundingBox())!;
    expect(Math.abs(centre(box).y - away.y)).toBeLessThan(4);
    await page.keyboard.press('Escape');
    await expect(typing(page)).toHaveCount(0);
    expect(await words(page)).toEqual([]);

    await useAction(page, 'Type on the page');
    await type(page, at, 'Not this');
    await expect(typing(page)).toBeFocused();
    await page.locator('.embed-text').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(typing(page)).toHaveCount(0);
    expect(await words(page)).toEqual([]);
    // Nothing was done to the file.
    await expect(page.getByRole('toolbar').getByRole('status', { name: 'Document status' })).not.toContainText('Edited');
  });

  // It is how a tool is put away (`mark-keys.spec.ts`), and what was typed is not to go with it.
  test('Escape keeps the words and puts the tool away, and an emptied text stays as it was', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const button = page.locator('.pane-end').getByRole('button', { name: 'Type on the page' });
    const sheet = await sheetOf(page);
    await type(page, on(sheet, EMPTY), NAME);
    await page.keyboard.press('Escape');
    await expect.poll(() => words(page)).toEqual([NAME]);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    // Chosen, with its tools beside it; and the next press on the page types nothing.
    await expect(tools(page)).toBeVisible();
    const away = on(sheet, ELSEWHERE);
    await page.mouse.click(away.x, away.y);
    await expect(tools(page)).toHaveCount(0);
    await expect(typing(page)).toHaveCount(0);

    const middle = centre(boxOf(sheet, (await typedTexts(page))[0]!));
    await page.mouse.click(middle.x, middle.y);
    await page.mouse.click(middle.x, middle.y);
    await expect(typing(page)).toHaveValue(NAME);
    await typing(page).fill('');
    await page.keyboard.press('Escape');
    await expect(typing(page)).toHaveCount(0);
    expect(await words(page)).toEqual([NAME]);
  });

  test('a long text goes on to a next line at the edge of the page, and no letter of it is cut off', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    // Under the last line of the page, where nothing is printed.
    const start = { x: 0.6, y: 0.89 };
    const long = 'Delivered in full to the main store and counted on the day it came, by hand';
    await type(page, on(sheet, start), long);
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Second line');
    const typed = (await page.locator('.embed-text .typing-words').boundingBox())!;
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([`${long}\nSecond line`]);
    const [text] = await typedTexts(page);
    expect(text!.x + text!.width).toBeLessThanOrEqual(595.28);

    await letGo(page);
    const part = { x: text!.x - 6, y: text!.y - 6, width: 595.28 - text!.x + 6, height: text!.height + 40 };
    const seen = (await inkSeen(page, sheet, part))!;
    const ink = (await inkIn(await save(page)))!;
    // Where they were clicked, where they were typed, where they are seen and where the file has them: one place, one size.
    expect(Math.abs(seen.x - start.x * 595.28)).toBeLessThan(2);
    expect(Math.abs(seen.x - (typed.x - sheet.x) / sheet.point)).toBeLessThan(2);
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(ink[side] - seen[side]), `${side}: ${ink[side]} in the file, ${seen[side]} on screen`).toBeLessThan(1.6);
    }
    // More than two lines of it, and none against the edge of its box, where it would be cut.
    expect(ink.height).toBeGreaterThan(12 * 1.169 * 2);
    expect(ink.x + ink.width).toBeLessThan(text!.x + text!.width);
    expect(ink.y + ink.height).toBeLessThan(text!.y + text!.height);
  });

  test('its button says that the tool is on, from one text to the next, until it is put down', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const button = page.locator('.pane-end').getByRole('button', { name: 'Type on the page' });
    const sheet = await sheetOf(page);
    const [first, away] = [on(sheet, EMPTY), on(sheet, ELSEWHERE)];
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await type(page, first, NAME);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([NAME]);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await page.mouse.click(away.x, away.y);
    await expect(typing(page)).toHaveCount(0);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(away.x, away.y);
    await expect(typing(page)).toBeVisible();
  });

  test('Save pressed while they are typed has them, by its button and by its key', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    await type(page, on(sheet, EMPTY), 'First');
    const first = await inkIn(await save(page));
    expect(first).not.toBeNull();
    await type(page, on(sheet, { x: 0.12, y: 0.86 }), 'Second');
    const both = await inkIn(await save(page, () => page.keyboard.press('ControlOrMeta+s')));
    expect(both!.height).toBeGreaterThan(first!.height + 40);
    expect(await words(page)).toEqual(['First', 'Second']);
  });

  test('a form is filled place after place, and what is typed first stays as it was', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    for (const [n, text] of ['One', 'Two', 'Three'].entries()) {
      await type(page, on(sheet, { x: 0.12, y: 0.79 + n * 0.05 }), text);
      await page.keyboard.press('Enter');
      await expect(tools(page)).toBeVisible();
    }
    expect(await words(page)).toEqual(['One', 'Two', 'Three']);
    expect(new Set((await typedTexts(page)).map((text) => Math.round(text.x))).size).toBe(1);
  });

  // Two places side by side, then the two under them, from where the words start: what is typed never has
  // its buttons over the place that comes next, whether Enter was pressed after it or not.
  for (const { name, columns, texts } of [
    { name: 'English', columns: [0.12, 0.5], texts: ['Nora', 'Riyadh', '1445', 'Sales', 'Yes', 'May'] },
    { name: 'Arabic', columns: [0.88, 0.5], texts: ['سارة', 'الرياض', 'جدة', 'مبيعات', 'نعم', 'مايو'] },
  ])
    for (const enter of [true, false])
      test(`a form in two columns is filled row by row in ${name}, ${enter ? 'with' : 'without'} Enter`, async ({ page, stayLocal: _stayLocal }) => {
        await startTyping(page);
        const sheet = await sheetOf(page);
        for (const [n, text] of texts.entries()) {
          await type(page, on(sheet, { x: columns[n % 2]!, y: 0.885 + Math.floor(n / 2) * 0.04 }), text);
          await expect(typing(page)).toHaveValue(text);
          if (!enter) continue;
          await page.keyboard.press('Enter');
          await expect(tools(page)).toBeVisible();
        }
        if (!enter) await page.keyboard.press('Enter');
        await expect.poll(() => words(page)).toEqual(texts);
      });

  test('a click elsewhere puts the words down; what is typed or pasted next is there, and nothing is until then', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const [first, next, last] = [on(sheet, EMPTY), on(sheet, { x: 0.4, y: 0.9 }), on(sheet, { x: 0.4, y: 0.94 })];
    const caret = page.locator('.typing-next');
    await type(page, first, 'Nora');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    await page.mouse.click(next.x, next.y);
    // The words have their tools beside them, and the caret is where the click was.
    await expect(tools(page)).toBeVisible();
    await expect(typing(page)).toHaveCount(0);
    const stands = (await caret.boundingBox())!;
    expect(Math.abs(stands.x - next.x)).toBeLessThan(2);
    expect(Math.abs(stands.y + stands.height / 2 - next.y)).toBeLessThan(3);
    // Letters that are commands of the viewer: here they are letters.
    await page.keyboard.type('hv 5');
    await expect(typing(page)).toHaveValue('hv 5');
    await expect(caret).toHaveCount(0);
    await page.mouse.click(last.x, last.y);
    await page.keyboard.press('ControlOrMeta+v');
    await expect(typing(page)).toHaveValue('Nora');
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual(['Nora', 'hv 5', 'Nora']);
    const [, second, third] = await typedTexts(page);
    expect(Math.abs(boxOf(sheet, second!).x - next.x)).toBeLessThan(4);
    expect(Math.abs(boxOf(sheet, third!).x - last.x)).toBeLessThan(4);

    // Gone on with something else, or let go of: a letter is not the start of another text.
    const [dot, away] = [on(sheet, { x: 0.12, y: 0.9 }), on(sheet, { x: 0.7, y: 0.97 })];
    for (const press of [() => tool(page, 'Larger').click(), () => page.keyboard.press('Escape')]) {
      await type(page, dot, '.');
      await page.mouse.click(away.x, away.y);
      await expect(caret).toBeVisible();
      await press();
      await expect(caret).toHaveCount(0);
      await page.keyboard.type('x');
      await expect(typing(page)).toHaveCount(0);
      if ((await tools(page).count()) === 0) {
        const middle = centre(boxOf(sheet, (await typedTexts(page))[3]!));
        await page.mouse.click(middle.x, middle.y);
      }
      await page.keyboard.press('Delete');
      await expect.poll(() => words(page)).toEqual(['Nora', 'hv 5', 'Nora']);
    }
  });
});

test.describe('text typed on a page can be moved, changed and taken away', () => {
  /** One text typed at `EMPTY` and left chosen. */
  async function typed(page: Page, text = NAME): Promise<{ sheet: Sheet; before: Typed }> {
    await startTyping(page);
    const sheet = await sheetOf(page);
    await type(page, on(sheet, EMPTY), text);
    const away = on(sheet, ELSEWHERE);
    await page.mouse.click(away.x, away.y);
    await expect.poll(() => words(page)).toEqual([text]);
    const [before] = await typedTexts(page);
    return { sheet, before: before! };
  }

  test('it stays chosen, with Move and Delete beside it and never on it; Delete and Backspace take it away', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    const { sheet, before } = await typed(page);
    await expect(tool(page, 'Move')).toBeVisible();
    await expect(tool(page, 'Delete text')).toBeVisible();
    const [beside, view] = [(await tools(page).boundingBox())!, page.viewportSize()!];
    expect(overlap(beside, boxOf(sheet, before))).toBe(false);
    expect(beside.x).toBeGreaterThanOrEqual(0);
    expect(beside.y).toBeGreaterThanOrEqual(0);
    expect(beside.x + beside.width).toBeLessThanOrEqual(view.width);
    expect(beside.y + beside.height).toBeLessThanOrEqual(view.height);
    // One row of tools for a text, not the viewer's own as well.
    await expect(page.locator('embedpdf-container').getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);

    for (const key of ['Delete', 'Backspace']) {
      await page.keyboard.press(key);
      await expect.poll(() => words(page)).toEqual([]);
      await expect(tools(page)).toHaveCount(0);
      await undo(page);
      await expect.poll(() => words(page)).toEqual([NAME]);
      const box = boxOf(sheet, before);
      await page.mouse.click(centre(box).x, centre(box).y);
      await expect(tools(page)).toBeVisible();
    }
    await tool(page, 'Delete text').click();
    await expect.poll(() => words(page)).toEqual([]);
    expect(await inkIn(await save(page))).toBeNull();
  });

  // GitHub's full run of 2027-01-01, once in 631: the text stayed gone. The
  // viewer took it off the page when its deletion had been written, though
  // Undo had put it back by then; on a busy computer that takes a while.
  for (const after of [0, 60, 200, 400]) {
    test(`on a slow computer, Undo ${after} ms after it was deleted brings it back, and it stays, each time`, async ({ page, stayLocal: _stayLocal }) => {
      const { sheet, before } = await typed(page);
      await page.waitForTimeout(1000);
      await page.evaluate(() => {
        const post = Worker.prototype.postMessage as (...all: unknown[]) => void;
        Worker.prototype.postMessage = function (this: Worker, ...all: unknown[]) {
          setTimeout(() => post.apply(this, all), 150);
        };
      });
      for (const key of ['Delete', 'Backspace', 'Delete']) {
        await page.keyboard.press(key);
        await expect.poll(() => words(page), { intervals: [5] }).toEqual([]);
        await page.waitForTimeout(after);
        await undo(page);
        await expect.poll(() => words(page), { intervals: [5], timeout: 5000 }).toEqual([NAME]);
        // Taken away again while it is still being put back.
        const middle = centre(boxOf(sheet, before));
        await page.mouse.click(middle.x, middle.y);
        await expect(tools(page)).toBeVisible();
      }
      await page.waitForTimeout(1500);
      expect(await words(page)).toEqual([NAME]);
      expect(await inkIn(await save(page))).not.toBeNull();
    });
  }

  test("with a menu or a window of the viewer open its keys are that one's: Delete takes no text away behind it, and Escape closes it", async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await typed(page);
    await expect(tools(page)).toBeVisible();
    const viewer = page.locator('embedpdf-container');
    await page.getByRole('toolbar').getByRole('button', { name: 'Markup toolbar', exact: true }).click();
    const print = viewer.getByRole('menuitem', { name: 'Print' }).or(viewer.getByRole('button', { name: 'Print', exact: true })).first();
    const window = viewer.getByRole('heading', { name: 'Print' });
    const menu = viewer.getByRole('button', { name: 'Document Menu', exact: true }).first();

    await menu.click();
    await expect(print).toBeVisible();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await expect(print).toBeHidden();
    expect(await words(page), 'behind the menu').toEqual([NAME]);

    await menu.click();
    await print.click();
    await expect(window).toBeVisible();
    for (const key of ['Delete', 'Backspace', 'Enter']) await page.keyboard.press(key);
    await expect(typing(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(window).toBeHidden();
    expect(await words(page), 'behind the window').toEqual([NAME]);

    // With both closed the text is the chosen one still, and the keys are about it again.
    await expect(tools(page)).toBeVisible();
    await page.keyboard.press('Delete');
    await expect.poll(() => words(page)).toEqual([]);
  });

  test('while presenting the keys are for the slides: Backspace turns back and takes no text away, and one Escape ends it', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await typed(page);
    await page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true }).click();
    const slides = page.getByRole('dialog', { name: 'Present mode' });
    await expect(slides).toBeVisible();
    // The slide is clicked, and the button that began it no longer has the keyboard: nothing has.
    const slide = (await slides.locator('canvas').boundingBox())!;
    await page.mouse.click(slide.x + slide.width / 2, slide.y + slide.height / 2);
    for (const key of ['Backspace', 'Delete', 'Enter', 'Escape']) await page.keyboard.press(key);
    await expect(slides).toBeHidden();
    expect(await words(page)).toEqual([NAME]);
    await expect(typing(page), 'no box was opened behind the slides').toHaveCount(0);
  });

  test('pressed and dragged it goes with the hand, lands where it is let go, and the saved file has it there', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    const { sheet, before } = await typed(page);
    const was = (await inkIn(await save(page)))!;
    await dragBy(page, centre(boxOf(sheet, before)), { x: 90, y: -60 });
    await expect.poll(() => movedBy(page, sheet, before)).toEqual([90, -60]);
    await expect(typing(page)).toHaveCount(0);
    await expect(tools(page)).toBeVisible();
    const now = (await inkIn(await save(page)))!;
    expect(Math.abs(now.x - was.x - 90 / sheet.point)).toBeLessThan(0.6);
    expect(Math.abs(now.y - was.y + 60 / sheet.point)).toBeLessThan(0.6);
    expect(Math.abs(now.width - was.width)).toBeLessThan(0.6);
    // One drag, one Undo.
    await undo(page);
    await expect.poll(() => movedBy(page, sheet, before)).toEqual([0, 0]);
    expect(await words(page)).toEqual([NAME]);
  });

  test('one that was there when the file was opened moves in one drag, chosen first or not', async ({ page, stayLocal: _stayLocal }) => {
    await typed(page);
    const saved = await save(page);
    await page.goto('/');
    await openPdf(page, saved);
    await showWholePage(page);
    await expect.poll(() => words(page)).toEqual([NAME]);
    const sheet = await sheetOf(page);
    const [before] = await typedTexts(page);
    await dragBy(page, centre(boxOf(sheet, before!)), { x: 50, y: 45 });
    await expect.poll(() => movedBy(page, sheet, before!)).toEqual([50, 45]);
    await expect(tools(page)).toBeVisible();
  });

  test('Move works by a drag, by the arrow keys and by two clicks, and Escape puts it back', async ({ page, stayLocal: _stayLocal }) => {
    const { sheet, before } = await typed(page);
    await dragBy(page, centre((await tool(page, 'Move').boundingBox())!), { x: 40, y: 30 });
    await expect.poll(() => movedBy(page, sheet, before)).toEqual([40, 30]);

    const [dragged] = await typedTexts(page);
    const inPoints = async () => {
      const [now] = await typedTexts(page);
      return [Math.round((now!.x - dragged!.x) * 10) / 10, Math.round((now!.y - dragged!.y) * 10) / 10];
    };
    await tool(page, 'Move').focus();
    for (const key of ['Shift+ArrowUp', 'Shift+ArrowUp', 'ArrowRight', 'ArrowDown']) await page.keyboard.press(key);
    await page.keyboard.press('Enter');
    await expect.poll(inPoints).toEqual([1, -19]);
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Escape');
    await expect.poll(inPoints).toEqual([1, -19]);
    // The keys kept are one step, whatever number of them.
    await undo(page);
    await expect.poll(inPoints).toEqual([0, 0]);

    const move = centre((await tool(page, 'Move').boundingBox())!);
    await page.mouse.click(move.x, move.y);
    await page.mouse.move(move.x + 30, move.y - 10, { steps: 5 });
    await page.mouse.click(move.x + 60, move.y - 45);
    await expect.poll(() => movedBy(page, sheet, dragged!)).toEqual([60, -45]);
    await expect(typing(page)).toHaveCount(0);
    expect(await words(page)).toEqual([NAME]);
  });

  test('clicked again it opens with its words, and the change is one step to undo', async ({ page, stayLocal: _stayLocal }) => {
    const { sheet, before } = await typed(page);
    const box = boxOf(sheet, before);
    await page.mouse.click(centre(box).x, centre(box).y);
    await expect(typing(page)).toHaveValue(NAME);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' and all of her words after it');
    await page.keyboard.press('Enter');
    const longer = `${NAME} and all of her words after it`;
    await expect.poll(() => words(page)).toEqual([longer]);
    const [after] = await typedTexts(page);
    expect(after!.size).toBe(before.size);
    expect(after!.x).toBeCloseTo(before.x, 3);
    expect(after!.y).toBeCloseTo(before.y, 3);
    expect(after!.width).toBeGreaterThan(before.width * 2);
    await expect(tools(page)).toBeVisible();
    await undo(page);
    await expect.poll(async () => (await typedTexts(page))[0]).toEqual(before);

    // Emptied, it is gone.
    await page.mouse.click(centre(box).x, centre(box).y);
    if ((await typing(page).count()) === 0) await page.mouse.click(centre(box).x, centre(box).y);
    await typing(page).fill('');
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([]);
  });

  // The tools moved from under the pointer when what was said under them went, and the press was lost (2026-12-31).
  test('its tools hold still under a press, and leave the text above it free', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const above = on(sheet, { x: EMPTY.x, y: EMPTY.y - 0.03 });
    await type(page, above, 'Received by');
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual(['Received by']);
    await page.keyboard.press('Escape');
    const at = on(sheet, EMPTY);
    await type(page, at, NAME);
    await page.keyboard.press('Enter');
    const text = async () => (await typedTexts(page)).find((one) => one.words === NAME);
    for (const [n, spot] of [{ x: 0.5, y: 0.08 }, { x: 0.5, y: 0.92 }, { x: 0.08, y: 0.5 }, { x: 0.92, y: 0.5 }].entries()) {
      // The keyboard is on Move, and under the tools is what its keys do.
      if (n > 0) await page.keyboard.press('Home');
      await expect(page.locator('.block-tools-note')).toBeVisible();
      await handPress(page, tool(page, 'Larger'), spot);
      await expect.poll(async () => (await text())?.size).toBe([14, 16, 18, 20][n]);
    }
    // The text above it is not under them: a click opens it.
    const first = (await typedTexts(page)).find((one) => one.words === 'Received by')!;
    const middle = centre(boxOf(sheet, first));
    await page.mouse.click(middle.x, middle.y);
    await page.mouse.click(middle.x, middle.y);
    await expect(typing(page)).toHaveValue('Received by');
  });

  test('its letters are made larger and smaller, and its font and colour are a press away', async ({ page, stayLocal: _stayLocal }) => {
    const { before } = await typed(page);
    await tool(page, 'Larger').click();
    await tool(page, 'Larger').click();
    await expect.poll(async () => (await typedTexts(page))[0]!.size).toBe(16);
    const [grown] = await typedTexts(page);
    expect(Math.abs(grown!.x - before.x)).toBeLessThan(0.1);
    expect(grown!.width).toBeGreaterThan(before.width * 1.25);
    // Nothing of it is cut off in the file, in either direction.
    const ink = (await inkIn(await save(page)))!;
    expect(ink.x + ink.width).toBeLessThan(grown!.x + grown!.width);
    expect(ink.width).toBeGreaterThan(before.width * 1.2);
    await undo(page);
    await expect.poll(async () => (await typedTexts(page))[0]!.size).toBe(14);
    await tool(page, 'Smaller').click();
    await expect.poll(async () => (await typedTexts(page))[0]!.size).toBe(12);

    await tool(page, 'Font and colour').click();
    await expect(page.locator('embedpdf-container').getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
  });

  test('Comment has the same: a text box is typed, moved and deleted the same way', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    await showWholePage(page);
    await chooseTool(page, 'Comment');
    await useAction(page, 'Text box');
    const sheet = await sheetOf(page);
    await type(page, on(sheet, EMPTY), 'Check this');
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual(['Check this']);
    const [before] = await typedTexts(page);
    await dragBy(page, centre(boxOf(sheet, before!)), { x: 30, y: 40 });
    await expect.poll(() => movedBy(page, sheet, before!)).toEqual([30, 40]);
    await page.keyboard.press('Delete');
    await expect.poll(() => words(page)).toEqual([]);
  });
});

test.describe("at 200% scaling, as on the owner's PC", () => {
  test.use({ deviceScaleFactor: 2 });

  test('a text is seen where it was typed, lands where it is let go, and the file has it there', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    await type(page, on(sheet, EMPTY), NAME);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([NAME]);
    const [before] = await typedTexts(page);
    // Down, to where nothing is printed round it: the picture of it has no other ink in it.
    await dragBy(page, centre(boxOf(sheet, before!)), { x: 47, y: 33 });
    await expect.poll(() => movedBy(page, sheet, before!)).toEqual([47, 33]);
    const [after] = await typedTexts(page);
    await letGo(page);
    const seen = (await inkSeen(page, sheet, { x: after!.x - 5, y: after!.y - 5, width: after!.width + 10, height: after!.height + 10 }))!;
    const ink = (await inkIn(await save(page)))!;
    // To a px: a browser stands its letters on whole ones.
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(ink[side] - seen[side]), `${side}: ${ink[side]} in the file, ${seen[side]} on screen`).toBeLessThan(1 / sheet.point);
    }
  });
});

test.describe('Arabic', () => {
  const ARABIC = 'نورة صالح العتيبي';

  test('runs left from the click, and is seen where the saved file has it, in the same letters', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const at = { x: 0.45, y: 0.79 };
    await type(page, on(sheet, at), ARABIC);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([ARABIC]);
    const [text] = await typedTexts(page);
    await letGo(page);
    const part = { x: text!.x - 8, y: text!.y - 6, width: text!.width + 16, height: text!.height + 12 };
    const seen = (await inkSeen(page, sheet, part))!;
    expect(Math.abs(off(seen, { x: at.x * 595.28, y: at.y * 841.89 }, 'right').x)).toBeLessThan(2);

    const saved = await save(page);
    expect(readFileSync(saved).toString('latin1')).toContain('/WarraqAr');
    const ink = (await inkIn(saved))!;
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(ink[side] - seen[side]), `${side}: ${ink[side]} in the file, ${seen[side]} on screen`).toBeLessThan(1);
    }
    // Opened again, it is still that text: it moves, and it opens with its words.
    await page.goto('/');
    await openPdf(page, saved);
    await showWholePage(page);
    await expect.poll(() => words(page)).toEqual([ARABIC]);
    const again = await sheetOf(page);
    const [before] = await typedTexts(page);
    await dragBy(page, centre(boxOf(again, before!)), { x: -35, y: 30 });
    await expect.poll(() => movedBy(page, again, before!)).toEqual([-35, 30]);
    const moved = (await inkIn(await save(page)))!;
    expect(Math.abs(moved.x - ink.x + 35 / again.point)).toBeLessThan(0.8);
    expect(Math.abs(moved.y - ink.y - 30 / again.point)).toBeLessThan(0.8);
  });

  test('in the Arabic interface the tools are in Arabic, and the arrows go the way they point', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    await type(page, on(sheet, { x: 0.45, y: 0.79 }), ARABIC);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([ARABIC]);
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    const row = tools(page, 'مربع النص');
    await expect(row).toBeVisible();
    const now = await sheetOf(page);
    const [before] = await typedTexts(page);
    expect(overlap((await row.boundingBox())!, boxOf(now, before!))).toBe(false);
    await row.getByRole('button', { name: 'تحريك' }).focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const [after] = await typedTexts(page);
        return [Math.round(after!.x - before!.x), Math.round(after!.y - before!.y)];
      })
      .toEqual([-10, 1]);
    await row.getByRole('button', { name: 'حذف النص' }).click();
    await expect.poll(() => words(page)).toEqual([]);
  });
});

/**
 * An ID number, a date or a telephone number has no letter that says which way
 * it runs. At the right end of a blank in an Arabic form it ran on over the
 * label, though the empty box had waited on the blank (2026-12-31).
 */
test.describe('a number alone', () => {
  const PHONE = '+966 50 123 4567';
  /** The places of a form in two columns: English from the left, Arabic from the right. */
  const place = (sheet: Box, side: 'left' | 'right', row: number): Point => on(sheet, { x: side === 'left' ? 0.12 : 0.9, y: 0.885 + row * 0.04 });
  /** How far from `at` a text begins at the left, or ends at the right. */
  const from = (box: Box, side: 'left' | 'right', at: Point): number => Math.abs((side === 'left' ? box.x : box.x + box.width) - at.x);

  test('stands as the words nearest to it, and its digits stay in their order', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const [english, arabic] = ['Sara Ahmed', 'سارة أحمد'];
    await type(page, place(sheet, 'left', 0), english);
    await type(page, place(sheet, 'right', 0), arabic);
    for (const side of ['right', 'left'] as const) {
      const at = place(sheet, side, 1);
      await type(page, at, PHONE);
      await expect(typing(page)).toHaveValue(PHONE);
      expect(from((await typing(page).boundingBox())!, side, at), `${side}, while it is typed`).toBeLessThan(8);
    }
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([english, arabic, PHONE, PHONE]);
    const [, , right, left] = (await typedTexts(page)).map((text) => boxOf(sheet, text));
    expect(from(right!, 'right', place(sheet, 'right', 1))).toBeLessThan(4);
    expect(from(left!, 'left', place(sheet, 'left', 1))).toBeLessThan(4);

    // The same number twice, seen the same: not one letter of it is in another place.
    await letGo(page);
    const text = await typedTexts(page);
    const [a, b] = await Promise.all([text[2]!, text[3]!].map((one) => inkSeen(page, sheet, { x: one.x - 4, y: one.y - 4, width: one.width + 8, height: one.height + 8 })));
    expect(Math.abs(a!.width - b!.width)).toBeLessThan(1);

    // Opened again it goes on from the same side.
    const middle = centre(right!);
    await page.mouse.click(middle.x, middle.y);
    await expect(tools(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(typing(page)).toHaveValue(PHONE);
    await page.keyboard.press('End');
    await page.keyboard.type(' 8');
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([english, arabic, `${PHONE} 8`, PHONE]);
    const longer = boxOf(sheet, (await typedTexts(page))[2]!);
    expect(from(longer, 'right', place(sheet, 'right', 1))).toBeLessThan(4);
    expect(longer.width).toBeGreaterThan(right!.width + 4);
  });

  test('stands where the empty box waited when nothing is typed on the page before it', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const sheet = await sheetOf(page);
    const at = place(sheet, 'right', 0);
    await page.mouse.click(at.x, at.y);
    const waits = (await typing(page).boundingBox())!;
    expect(from(waits, 'right', at)).toBeLessThan(8);
    await typeKeys(page, '1098765432');
    expect(from((await typing(page).boundingBox())!, 'right', at)).toBeLessThan(8);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual(['1098765432']);
    expect(from(boxOf(sheet, (await typedTexts(page))[0]!), 'right', at)).toBeLessThan(4);
  });
});

test.describe('on a page that is stored turned', () => {
  test('the words stand upright where the page was clicked, and are dragged the way the hand goes', async ({ page, stayLocal: _stayLocal }) => {
    // The invoice with its page turned a quarter (/Rotate 90): wider than it is tall.
    const file = await turnedCopy(INVOICE, 1, 'test-results/typed-on-page-turned-source.pdf');
    await startTyping(page, file);
    const sheet = await sheetOf(page, 841.89);
    // The empty strip along the start of the page as it is seen now.
    const at = { x: 0.06, y: 0.3 };
    await type(page, on(sheet, at), NAME);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([NAME]);
    const first = (await inkIn(await save(page), file))!;
    // Level, not standing on end: as wide as the name is, and one line high.
    expect(first.width).toBeGreaterThan(first.height * 5);
    const from = off(first, { x: at.x * 841.89, y: at.y * 595.28 });
    expect(Math.abs(from.x)).toBeLessThan(2);
    expect(Math.abs(from.y)).toBeLessThan(2.5);

    const middle = { x: sheet.x + (first.x + first.width / 2) * sheet.point, y: sheet.y + (first.y + first.height / 2) * sheet.point };
    await dragBy(page, middle, { x: 25, y: 70 });
    const moved = (await inkIn(await save(page), file))!;
    expect(Math.abs(moved.x - first.x - 25 / sheet.point)).toBeLessThan(0.8);
    expect(Math.abs(moved.y - first.y - 70 / sheet.point)).toBeLessThan(0.8);
  });
});

test.describe('under a finger', () => {
  test.use({ hasTouch: true });

  test('a tap starts the text, its tools are large enough, and it goes with the finger', async ({ page, stayLocal: _stayLocal }) => {
    await startTyping(page);
    const sheet = await sheetOf(page);
    const at = on(sheet, EMPTY);
    await page.touchscreen.tap(at.x, at.y);
    await page.keyboard.type(NAME);
    await page.keyboard.press('Enter');
    await expect.poll(() => words(page)).toEqual([NAME]);
    for (const button of await tools(page).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height), (await button.getAttribute('aria-label')) ?? '').toBeGreaterThanOrEqual(44);
    }
    const [before] = await typedTexts(page);
    const finger = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', to?: Point) =>
      finger.send('Input.dispatchTouchEvent', { type, touchPoints: to ? [to] : [] });
    const from = centre(boxOf(sheet, before!));
    await touch('touchStart', from);
    for (let n = 1; n <= 8; n += 1) await touch('touchMove', { x: from.x + 5 * n, y: from.y - 6 * n });
    await touch('touchEnd');
    await expect.poll(() => movedBy(page, sheet, before!)).toEqual([40, -48]);
  });
});
