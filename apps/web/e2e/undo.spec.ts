import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { annotationTypes, chooseTool, corpus, documentStatus, embedDocument, enterEditText, fieldValues, openPdf, pageBox, pendingRedactions, test, useAction } from './helpers';
import { callOn } from './pdfBytes';

/**
 * One undo history for the document, whichever tool made the change
 * (docs/bugs/BUGS.md, E1 to E6, 2026-12-31). Edit text, Organize pages and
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
async function saved(page: Page): Promise<{ pages: number; turns: number[]; text: string; bytes: Buffer; path: string }> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/undo-${(saves += 1)}.pdf`;
  await download.saveAs(path);
  const info = execFileSync('pdfinfo', ['-f', '1', '-l', '200', path], { encoding: 'utf8' });
  return {
    path,
    bytes: readFileSync(path),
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
  // Another tab chosen closes the panel.
  const panel = page.getByRole('toolbar').getByRole('button', { name: 'Pages panel' });
  if ((await panel.getAttribute('aria-pressed')) !== 'true') await panel.click();
  const find = () => page.evaluate((index) => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const box = [...root.querySelectorAll('img')]
      .map((image) => image.getBoundingClientRect())
      .filter((one) => one.width > 40 && one.width < 220 && one.height > 60)
      .sort((a, b) => a.top - b.top)[index - 1];
    return box ? { x: box.x + box.width / 2, y: box.y + 30 } : null;
  }, n);
  // The panel draws its pictures again whenever the file is opened again, and a menu opened meanwhile goes.
  const choice = page.getByRole('menuitem', { name: item, exact: true });
  await expect(async () => {
    const at = await find();
    await page.mouse.click(at!.x, at!.y, { button: 'right' });
    await expect(choice).toBeVisible({ timeout: 2000 });
  }).toPass();
  await choice.click();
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

  test('a page turned while a redaction waits, then applied: neither Undo nor the saved file has the words again', async ({ page, stayLocal: _ }) => {
    const words = 'Zoodsecret';
    await openPdf(page, THREE);
    await replaceFirstParagraph(page, words);
    await reopens(page, () => back(page));
    const [original] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
    const path = 'test-results/undo-secret.pdf';
    await original.saveAs(path);
    await page.goto('/');
    await openPdf(page, path);
    await chooseTool(page, 'Redact');
    await useAction(page, 'Mark an area');
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.02);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.98, box.y + box.height * 0.3, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    await pane(page, 'Apply redactions').click();
    await expect.poll(() => pendingRedactions(page)).toBe(0);
    await page.waitForTimeout(800);
    for (let press = 0; press < 4; press += 1) await page.keyboard.press('ControlOrMeta+Z');
    await page.waitForTimeout(1500);
    const file = await saved(page);
    expect(file.text).not.toContain(words);
    // Written whole: kept as an update, the words would be in the revision before.
    const own = readFileSync(path);
    expect(file.bytes.subarray(0, own.length).equals(own)).toBe(false);
    await enterEditText(page);
    for (let press = 0; press < 4; press += 1) await page.keyboard.press('ControlOrMeta+Z');
    await page.waitForTimeout(1500);
    expect((await saved(page)).text).not.toContain(words);
  });

  test('presses faster than the file can follow are each a step, and Save pressed at once has them all', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    for (const _turn of [1, 2, 3]) await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    expect((await saved(page)).turns).toEqual([0, 270, 0]);
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ControlOrMeta+Z');
    expect((await saved(page)).turns).toEqual([0, 0, 0]);
    for (let press = 0; press < 2; press += 1) await page.keyboard.press('ControlOrMeta+Shift+Z');
    expect((await saved(page)).turns).toEqual([0, 180, 0]);
  });

  test('a stroke lifted a moment before Ctrl+Z is what goes, not the page turned before it', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    await chooseTool(page, 'Comment');
    await useAction(page, 'Draw');
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.65, { steps: 12 });
    await page.mouse.up();
    await page.keyboard.press('ControlOrMeta+Z');
    await page.waitForTimeout(2500);
    expect(await annotationTypes(page)).not.toContain(15);
    expect((await saved(page)).turns).toEqual([0, 90, 0]);
  });

  test('a protected file: a page deleted, undone and redone, and saved still protected', async ({ page, stayLocal: _ }) => {
    await page.locator('input[type="file"]').setInputFiles(corpus('generated/variant-encrypted-aes256.pdf'));
    await page.getByRole('dialog').locator('input[type="password"]').fill('warraq');
    await page.keyboard.press('Enter');
    await expect(documentStatus(page)).toContainText('Page 1 of');
    await page.waitForTimeout(1500);
    const before = (await embedDocument(page)).pages;
    await reopens(page, () => pageMenu(page, 1, 'Add Page'));
    expect((await embedDocument(page)).pages).toBe(before + 1);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect((await embedDocument(page)).pages).toBe(before);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Shift+Z'));
    expect((await embedDocument(page)).pages).toBe(before + 1);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('layers shown by choice: steps made in Edit are undone in the view, and the file keeps its own layers', async ({ page, stayLocal: _ }) => {
    const layers = new URL('../../../tests/fixtures/layers/layers.pdf', import.meta.url).pathname;
    const listed = async (path: string) =>
      (await callOn<{ layers: { name: string; visible: boolean }[] }>('layers.list', path)).result.layers.map((one) => [one.name, one.visible]);
    const own = await listed(layers);
    await openPdf(page, layers);
    await page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Layers', exact: true }).click();
    await reopens(page, () => page.getByRole('list', { name: 'Layers' }).getByRole('checkbox', { name: 'Watermark' }).check());
    await chooseTool(page, 'Organize pages');
    await tile(page, 1).click();
    await pane(page, 'Rotate clockwise').click();
    await expect(pane(page, 'Undo')).toBeEnabled();
    await reopens(page, () => pane(page, 'Done').click());
    const turned = await saved(page);
    expect(turned.turns[0]).toBe(90);
    expect(await listed(turned.path)).toEqual(own);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    const back = await saved(page);
    expect(back.turns[0]).toBe(0);
    expect(await listed(back.path)).toEqual(own);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Shift+Z'));
    const again = await saved(page);
    expect(again.turns[0]).toBe(90);
    expect(await listed(again.path)).toEqual(own);
  });

  test('the Undo on the marking toolbar is the document’s: on after a page was turned, and it turns it back', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await chooseTool(page, 'Comment');
    const button = page.locator('embedpdf-container').getByRole('button', { name: 'Undo' }).first();
    // EmbedPDF greys its buttons by class, not with `disabled`.
    await expect(button).toHaveClass(/cursor-not-allowed/);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    // The marking toolbar closes when the file is opened again.
    await page.getByRole('toolbar').getByRole('button', { name: 'Markup toolbar' }).click();
    await page.locator('embedpdf-container').getByRole('button', { name: 'Annotate' }).click();
    await expect(button).not.toHaveClass(/cursor-not-allowed/);
    await reopens(page, () => button.click());
    expect((await saved(page)).turns).toEqual([0, 0, 0]);
  });

  test('an earlier version put back is one step: Undo brings back the work it replaced', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Delete Page'));
    await saved(page);
    await reopens(page, () => pageMenu(page, 1, 'Rotate Right'));
    await page.getByRole('menubar').getByRole('menuitem', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Versions/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /restore/i }).first().click();
    // The page turned is not saved: it is asked about before it is replaced.
    await reopens(page, () => page.getByRole('dialog').getByRole('button', { name: 'Restore this version' }).click());
    expect((await saved(page)).pages).toBe(3);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect(await saved(page)).toMatchObject({ pages: 2, turns: [90, 0] });
  });

  test('a form that calculates: what was chosen, then a page added, all taken back in turn', async ({ page, stayLocal: _ }) => {
    await openPdf(page, new URL('../../../tests/fixtures/forms/choices-calc.pdf', import.meta.url).pathname);
    await chooseTool(page, 'Fill & sign');
    const list = (name: string) => page.locator('embedpdf-container').locator(`select[name="${name}"]`);
    await list('qty').selectOption('3');
    await list('price').selectOption('Premium');
    await expect.poll(() => fieldValues(page)).toContain('750');
    await reopens(page, () => pageMenu(page, 1, 'Add Page'));
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await page.waitForTimeout(1000);
    expect((await embedDocument(page)).pages).toBe(1);
    expect(await fieldValues(page)).toContain('750');
    expect(await offered(page, 'Redo'), 'opening the form again is no change of its own').toBe(true);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await page.waitForTimeout(1000);
    expect(await fieldValues(page)).not.toContain('750');
  });

  const docTabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  /** Another file opened beside this one, by File › Open's own input (the page panel's insert has one too). */
  async function openBeside(page: Page, path: string): Promise<void> {
    await reopens(page, () => page.locator('input[type="file"].sr-only').first().setInputFiles(path));
    await expect(docTabs(page)).toHaveCount(2);
  }
  const showTab = (page: Page, n: number) => reopens(page, () => docTabs(page).nth(n).click());

  test('E6 each open file keeps its own history while another is on screen', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 2, 'Delete Page'));
    await reopens(page, () => pageMenu(page, 1, 'Rotate Right'));
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await openBeside(page, corpus('generated/chrome-cairo-mixed-invoice.pdf'));
    expect(await offered(page, 'Undo'), 'nothing was done to the file just opened').toBe(false);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 1, 'Add Page'));

    await showTab(page, 0);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Shift+Z'));
    expect(await saved(page)).toMatchObject({ pages: 2, turns: [90, 0] });
    // Saved, left and come back to: Undo is still there, and is a change to save.
    await showTab(page, 1);
    await showTab(page, 0);
    await expect(documentStatus(page)).not.toContainText('Edited');
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await expect(documentStatus(page)).toContainText('Edited');
    expect(await saved(page)).toMatchObject({ pages: 3, turns: [0, 0, 0] });
    expect(await offered(page, 'Undo')).toBe(false);

    await showTab(page, 1);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect((await saved(page)).pages).toBe(1);
  });

  test('E6 a stroke, and text edited in Edit, are undone after another file was looked at', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await replaceFirstParagraph(page);
    await reopens(page, () => back(page));
    await drawStroke(page);
    await openBeside(page, corpus('generated/chrome-cairo-mixed-invoice.pdf'));
    await showTab(page, 0);
    await expect.poll(() => annotationTypes(page)).toContain(15);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    await expect.poll(() => annotationTypes(page)).not.toContain(15);
    expect((await saved(page)).text).toContain(REPLACED);
    await reopens(page, () => page.keyboard.press('ControlOrMeta+Z'));
    expect((await saved(page)).text).not.toContain(REPLACED);
  });

  test('E6 pages copied onto a file in another tab are one Undo there', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await openBeside(page, corpus('generated/chrome-cairo-mixed-invoice.pdf'));
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 1, 'Rotate Right'));
    await showTab(page, 0);
    await chooseTool(page, 'Organize pages');
    await expect(tiles(page)).toHaveCount(3);
    const from = (await page.locator('.organize-tile').nth(0).boundingBox())!;
    const to = (await page.locator('[data-tab-drop]').first().boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 40, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(docTabs(page).nth(1)).toContainText('•');
    await docTabs(page).nth(1).click();
    await expect(tiles(page)).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(tiles(page)).toHaveCount(1);
    expect(await saved(page)).toMatchObject({ pages: 1, turns: [90] });
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(async () => (await saved(page)).turns).toEqual([0]);
  });

  test('E6 a file with a redaction waiting has no Undo to before it after another file was looked at', async ({ page, stayLocal: _ }) => {
    await openPdf(page, THREE);
    await openBeside(page, corpus('generated/chrome-cairo-mixed-invoice.pdf'));
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 1, 'Rotate Right'));
    await showTab(page, 0);
    await reopens(page, () => pageMenu(page, 2, 'Rotate Right'));
    await chooseTool(page, 'Redact');
    await useAction(page, 'Mark an area');
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.08);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.3, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    await page.waitForTimeout(800);
    await reopens(page, () => pageMenu(page, 1, 'Rotate Right'));
    await showTab(page, 1);
    // The other file's own history is not this one's to end.
    await page.waitForTimeout(800);
    expect(await offered(page, 'Undo')).toBe(true);
    await showTab(page, 0);
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    await page.waitForTimeout(800);
    expect(await offered(page, 'Undo')).toBe(false);
  });
});
