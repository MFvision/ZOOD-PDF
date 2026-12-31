import { execFileSync } from 'node:child_process';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { annotationTypes, chooseTool, corpus, documentStatus, embedDocument, enterEditText, fieldValues, openPdf, pageBox, pendingRedactions, test, useAction } from './helpers';

/**
 * One undo history for the document, whichever tool made the change
 * (docs/bugs/BUGS.md, E1 to E5, 2026-12-31). Edit text, Organize pages and
 * the page view each kept a history of their own and dropped it when the
 * file changed hands: a page deleted and Done pressed, and Ctrl+Z did nothing.
 * The saved file is read with poppler, not with the app's own engine.
 */
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const FORM = new URL('../../../tests/fixtures/forms/choices-plain.pdf', import.meta.url).pathname;
const REPLACED = 'Zoodundo';

const pane = (page: Page, name: string) => page.locator('.pane-end').getByRole('button', { name, exact: true });
const tiles = (page: Page) => page.getByRole('listbox', { name: 'Pages' }).getByRole('option');
const tile = (page: Page, n: number) => page.getByRole('listbox', { name: 'Pages' }).getByRole('option', { name: `Page ${n}`, exact: true });

let saves = 0;
async function saved(page: Page): Promise<{ pages: number; turns: number[]; text: string }> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/undo-${(saves += 1)}.pdf`;
  await download.saveAs(path);
  const info = execFileSync('pdfinfo', ['-f', '1', '-l', '200', path], { encoding: 'utf8' });
  return {
    pages: Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]),
    turns: [...info.matchAll(/^Page\s+\d+ rot:\s+(\d+)/gm)].map((found) => Number(found[1])),
    text: execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' }),
  };
}

/** Whether Edit › Undo (or Redo) can be chosen. */
async function offered(page: Page, name: 'Undo' | 'Redo'): Promise<boolean> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const item = page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).first();
  await expect(item).toBeVisible();
  const on = (await item.getAttribute('aria-disabled')) !== 'true' && !(await item.isDisabled());
  await page.keyboard.press('Escape');
  return on;
}

/** Runs `act` and waits until the view has opened the file it leads to. */
async function reopens(page: Page, act: () => Promise<unknown>): Promise<void> {
  const before = (await embedDocument(page)).id;
  await act();
  await expect.poll(async () => (await embedDocument(page)).id).not.toBe(before);
  await page.waitForTimeout(500);
}

/** A right-click on page `n` in the reading view's page panel, and `item` chosen. */
async function pageMenu(page: Page, n: number, item: string): Promise<void> {
  const at = await page.evaluate((index) => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const box = [...root.querySelectorAll('img')]
      .map((image) => image.getBoundingClientRect())
      .filter((one) => one.width > 40 && one.width < 220 && one.height > 60)
      .sort((a, b) => a.top - b.top)[index - 1]!;
    return { x: box.x + box.width / 2, y: box.y + 30 };
  }, n);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function replaceFirstParagraph(page: Page, words = REPLACED): Promise<void> {
  const first = await enterEditText(page);
  await first.locator('.edit-box').first().click();
  const area = first.locator('.paragraph-editor-area');
  await area.fill(words);
  await area.press('ControlOrMeta+Enter');
  await expect(first.locator('.text-layer')).toContainText(words);
}

async function drawStroke(page: Page): Promise<void> {
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.65, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => annotationTypes(page)).toContain(15);
}

const back = (page: Page) => page.getByRole('button', { name: 'Back to all tools' }).click();

test.describe('one undo history for the document', () => {
  test.beforeEach(async ({ page, stayLocal: _ }) => {
    await page.goto('/');
  });

  test('E1 a text edit is undone and redone after Edit is left, and Undo is still there on coming back', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await replaceFirstParagraph(page);
    await reopens(page, () => back(page));
    expect(await offered(page, 'Undo')).toBe(true);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect((await saved(page)).text).not.toContain(REPLACED);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Shift+Z'));
    expect((await saved(page)).text).toContain(REPLACED);
    const first = await enterEditText(page);
    await expect(pane(page, 'Undo')).toBeEnabled();
    await pane(page, 'Undo').click();
    await expect(first.locator('.text-layer')).not.toContainText(REPLACED);
  });

  test('E1 a page deleted in Organize is back with Ctrl+Z after Done, in the saved file', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await chooseTool(page, 'Organize pages');
    await tile(page, 2).click();
    await page.keyboard.press('Delete');
    await expect(tiles(page)).toHaveCount(2);
    await reopens(page, () => pane(page, 'Done').click());
    expect((await saved(page)).pages).toBe(2);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await expect(documentStatus(page)).toContainText('of 3');
    await expect(documentStatus(page)).toContainText('Edited');
    expect((await saved(page)).pages).toBe(3);
  });

  test('E1 text, pages, then marks: Undo goes back through all of them, last first, from any tool', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await replaceFirstParagraph(page);
    await chooseTool(page, 'Organize pages');
    await tile(page, 3).click();
    await page.keyboard.press('Delete');
    await expect(tiles(page)).toHaveCount(2);
    await reopens(page, () => pane(page, 'Done').click());
    await drawStroke(page);

    // In Edit text the drawing is the last change, then the page, then the words.
    const first = await enterEditText(page);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(page.locator('.toast')).toContainText('Redo brings them back');
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(page.locator('section[data-page="3"]')).toBeAttached();
    await expect(first.locator('.text-layer')).toContainText(REPLACED);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(first.locator('.text-layer')).not.toContainText(REPLACED);
    await expect(pane(page, 'Undo')).toBeDisabled();
    // And all of it again.
    for (let step = 0; step < 3; step += 1) {
      await expect(pane(page, 'Redo')).toBeEnabled();
      await pane(page, 'Redo').click();
    }
    await expect(pane(page, 'Redo')).toBeDisabled();
    await reopens(page, () => back(page));
    await expect.poll(() => annotationTypes(page)).toContain(15);
    const file = await saved(page);
    expect(file.pages).toBe(2);
    expect(file.text).toContain(REPLACED);
  });

  test('E1 Edit opened and left with nothing done keeps the view’s own steps, one Undo each', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await drawStroke(page);
    await enterEditText(page);
    await back(page);
    await expect.poll(() => annotationTypes(page)).toContain(15);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => annotationTypes(page)).not.toContain(15);
    expect(await offered(page, 'Undo'), 'nothing is left to undo').toBe(false);
  });

  for (const [item, changed] of [
    ['Rotate Right', { pages: 3, turns: [0, 90, 0] }],
    ['Add Page', { pages: 4, turns: [0, 0, 0, 0] }],
    ['Delete Page', { pages: 2, turns: [0, 0] }],
  ] as const) {
    test(`E2 page panel, ${item}: Ctrl+Z takes it back and Redo makes it again`, async ({ page, stayLocal: _ }) => {
      await openPdf(page, THREE);
      await page.waitForTimeout(800);
      await reopens(page, () => pageMenu(page, 2, item));
      expect(await saved(page)).toMatchObject(changed);
      await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
      expect(await saved(page)).toMatchObject({ pages: 3, turns: [0, 0, 0] });
      await reopens(page, () => page.keyboard.press('ControlOrMeta+Shift+Z'));
      expect(await saved(page)).toMatchObject(changed);
    });
  }

  test('E2 a drawing made after a page was turned is undone first, and a new one ends what could be redone', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    await drawStroke(page);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => annotationTypes(page)).not.toContain(15);
    expect((await saved(page)).turns).toEqual([0, 90, 0]);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect((await saved(page)).turns).toEqual([0, 0, 0]);
    await drawStroke(page);
    expect(await offered(page, 'Redo'), 'redoing the turn would drop the drawing').toBe(false);
    await page.keyboard.press('ControlOrMeta+Shift+Z');
    await page.waitForTimeout(800);
    expect(await annotationTypes(page)).toContain(15);
  });

  test('E3 Flatten form is taken back, and what was filled in is still there', async ({ page, stayLocal: _ }) => {
    await openPdf(page, FORM);
    await chooseTool(page, 'Fill & sign');
    const field = page.locator('embedpdf-container').locator('input[type="text"], textarea').first();
    await field.click();
    await page.keyboard.type('Sara');
    await page.keyboard.press('Tab');
    await expect.poll(() => fieldValues(page)).toContain('Sara');
    const filled = await fieldValues(page);
    await reopens(page, () => pane(page, 'Flatten form').click());
    await expect(page.locator('.toast')).toContainText('Use Undo to go back');
    expect(await fieldValues(page)).toEqual([]);
    expect(await offered(page, 'Undo')).toBe(true);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await expect.poll(() => fieldValues(page)).toEqual(filled);
  });

  test('E4 Ctrl+Y redoes in Edit, in Organize and in the reading view', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await replaceFirstParagraph(page);
    const words = page.locator('section[data-page="1"] .text-layer');
    await page.keyboard.press('Control+z');
    await expect(words).not.toContainText(REPLACED);
    await page.keyboard.press('Control+y');
    await expect(words).toContainText(REPLACED);
    await chooseTool(page, 'Organize pages');
    await tile(page, 2).click();
    await page.keyboard.press('Delete');
    await expect(tiles(page)).toHaveCount(2);
    await page.keyboard.press('Control+z');
    await expect(tiles(page)).toHaveCount(3);
    await page.keyboard.press('Control+y');
    await expect(tiles(page)).toHaveCount(2);
    await reopens(page, () => pane(page, 'Done').click());
    await reopens(page, () => page.keyboard.press('Control+z'));
    await reopens(page, () => page.keyboard.press('Control+y'));
    await expect(documentStatus(page)).toContainText('of 2');
  });

  test('E5 Organize goes back more than ten steps, every press counted', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await chooseTool(page, 'Organize pages');
    await tile(page, 2).click();
    await page.keyboard.press('Delete');
    await expect(tiles(page)).toHaveCount(2);
    await tile(page, 1).click();
    for (let turn = 0; turn < 13; turn += 1) {
      await pane(page, 'Rotate clockwise').click();
      await expect(pane(page, 'Rotate clockwise')).toBeEnabled();
    }
    // Faster than a step takes: none of the presses may be dropped.
    for (let step = 0; step < 14; step += 1) await page.keyboard.press('ControlOrMeta+Z');
    await expect(tiles(page)).toHaveCount(3);
    await expect(pane(page, 'Undo')).toBeDisabled();
  });

  test('a redaction ends the history: Undo never brings back what was to be removed', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    await chooseTool(page, 'Redact');
    await useAction(page, 'Mark an area');
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.08);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.3, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    // Edit opened with the mark waiting: nothing from before it is one Undo away.
    await enterEditText(page);
    await expect(pane(page, 'Undo')).toBeDisabled();
  });
});
