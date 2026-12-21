import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Download, Locator, Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, embedDocument, enterEditText, openPdf, pageBox, test, useAction } from './helpers';
import { bigPdf, bigPdfFile, readSaved, xrefChainIsSound } from './bigFile';
import type { SavedFile } from './bigFile';
import { core, readable } from './pdfBytes';

/**
 * A saved file is what the screen shows, on a long file, with Save pressed
 * the moment the change is made.
 *
 * The owner's first rule is that the original is never lost and that what is
 * saved is what he sees. On a 95-page file, Organize › delete a page › Done ›
 * Save wrote all 95 pages and took "Edited" off (sweep of 2026-12-21, D1):
 * the view was still reopening the new file and Save took its old copy. The
 * three-page files every other spec opens are handed over too fast to show
 * it, and those specs wait for the view before they save. Nothing here waits.
 *
 * Run against the app as it was before the fix, ten of these thirteen cases
 * fail, each for the bug it is here for. The other three were not broken
 * (Edit text saved from inside Edit, a Comment stroke, a placed signature)
 * and are here so that the one way of reading the file keeps them so.
 */

const PAGES = 96;
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const CONTRACT = fileURLToPath(new URL('../../../tests/fixtures/forms/ar-contract-inline.pdf', import.meta.url));
const pane = (page: Page) => page.locator('.pane-end');
const embed = (page: Page) => page.locator('embedpdf-container');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const grid = (page: Page) => page.getByRole('listbox', { name: 'Pages' });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const commit = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
const inks = (bytes: Buffer) => readable(bytes).split(/\/Subtype\s*\/Ink\b/).length - 1;

interface Saved {
  bytes: Buffer;
  file: SavedFile;
}

let counter = 0;
async function taken(download: Download): Promise<Saved> {
  counter += 1;
  const path = `test-results/integrity-${counter}-${download.suggestedFilename()}`;
  await download.saveAs(path);
  const bytes = readFileSync(path);
  // `readSaved` refuses a file that is not a sound PDF before it says what is in it.
  return { bytes, file: await readSaved(bytes) };
}

/** Presses Save now — no waiting for anything first — and reads what was written. */
async function saveNow(page: Page): Promise<Saved> {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  return taken(download);
}

/** Presses Save twice, one press straight after the other, and reads both files. */
async function saveTwice(page: Page): Promise<Saved[]> {
  const downloads: Download[] = [];
  const collect = (download: Download) => downloads.push(download);
  page.on('download', collect);
  await saveButton(page).click();
  await saveButton(page).click();
  await expect.poll(() => downloads.length, { timeout: 100_000 }).toBe(2);
  page.off('download', collect);
  return Promise.all(downloads.map(taken));
}

/** The form's values in a saved file, as the engine reads them. */
async function fieldsOf(bytes: Buffer): Promise<Record<string, string>> {
  const { call_static } = await core();
  const reply = call_static('forms.inspect', JSON.stringify({ password: null }), [new Uint8Array(bytes)]);
  const { fields } = JSON.parse(reply.json) as { fields: { name: string; value: string }[] };
  return Object.fromEntries(fields.map((field) => [field.name, field.value]));
}

async function openLong(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, bigPdfFile('long-96.pdf', PAGES));
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
}

/** Organize pages: page 2 deleted. Organize is still open. */
async function deleteSecondPageInOrganize(page: Page): Promise<void> {
  await chooseTool(page, 'Organize pages');
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
  await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
  await control(page, 'Delete').click();
  await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 1);
}

/** Organize pages: page 2 deleted, and Done pressed. Returns at once. */
async function deleteSecondPage(page: Page): Promise<void> {
  await deleteSecondPageInOrganize(page);
  await control(page, 'Done').click();
}

/** What to press: a control on screen now, or a tool's card, which is there once the tool before it is closed. */
type Press = Locator | { tool: string };

/**
 * Presses one thing after the other from inside the page, each in the turn
 * of the event loop after the last: the app has drawn what the press before
 * did, and nothing that takes time has finished.
 *
 * Pressed by Playwright, two clicks are some tens of milliseconds apart. On a
 * quiet machine that was time enough for these 96 pages to be handed back to
 * the view, and "delete, Done, Save" passed on the very app that wrote the
 * deleted page on a slower one (2026-12-21). A guard must not depend on how
 * fast the machine is: in the next turn, none is fast enough.
 */
async function pressInTurn(page: Page, presses: readonly Press[]): Promise<void> {
  const targets = await Promise.all(presses.map(async (press) => ('tool' in press ? press.tool : press.elementHandle())));
  await page.evaluate(async (list) => {
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const card = (tool: string) =>
      [...document.querySelectorAll<HTMLElement>('.pane-end .tool-card')].find((each) => (each.textContent ?? '').toLowerCase().includes(tool.toLowerCase()));
    for (const target of list) {
      let element = typeof target === 'string' ? card(target) : target;
      // A tool's card is drawn when the tool before it closes: pressed as soon as it is there.
      for (let waited = 0; !element && typeof target === 'string' && waited < 500; waited += 1) {
        await turn();
        element = card(target);
      }
      if (!(element instanceof HTMLElement)) throw new Error(`nothing to press: ${String(target)}`);
      element.click();
      await turn();
    }
  }, targets);
}

/** Presses, in turn, and reads the file each Save among them wrote. */
async function pressAndTake(page: Page, presses: readonly Press[], saves: number): Promise<Saved[]> {
  const downloads: Download[] = [];
  const collect = (download: Download) => downloads.push(download);
  page.on('download', collect);
  await pressInTurn(page, presses);
  await expect.poll(() => downloads.length, { timeout: 100_000 }).toBe(saves);
  page.off('download', collect);
  return Promise.all(downloads.map(taken));
}

function expectSecondPageGone(file: SavedFile): void {
  expect(file.pages, 'the deleted page is gone from the saved file').toBe(PAGES - 1);
  expect(file.text[0]).toContain('Sheet 1');
  expect(file.text[1]).toContain('Sheet 3');
  expect(file.text[PAGES - 2]).toContain(`Sheet ${PAGES}`);
}

/** A stroke on the page, with the Comment tool's pen. Returns at once: the view writes it a moment later. */
async function drawStroke(page: Page): Promise<void> {
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
  await page.mouse.up();
}

test.describe('Save straight after a change, on a long file', () => {
  test.setTimeout(300_000);

  test('Organize: a deleted page is not in the file saved the moment Done is pressed', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await deleteSecondPageInOrganize(page);
    const [saved] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    expectSecondPageGone(saved!.file);
    // What was written is what is on screen: nothing is left to save.
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Organize: Save pressed twice in a row writes the new pages both times', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await deleteSecondPageInOrganize(page);
    const saved = await pressAndTake(page, [control(page, 'Done'), saveButton(page), saveButton(page)], 2);
    for (const { file } of saved) expectSecondPageGone(file);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Organize: a page turned is turned in the file saved the moment Done is pressed', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await chooseTool(page, 'Organize pages');
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
    await grid(page).getByRole('option', { name: 'Page 1', exact: true }).click();
    await control(page, 'Rotate clockwise').click();
    await expect
      .poll(async () => {
        const box = await grid(page).getByRole('option', { name: 'Page 1', exact: true }).locator('canvas').boundingBox();
        return box ? box.width > box.height : false;
      })
      .toBe(true);
    const [saved] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    const file = saved!.file;
    expect(file.pages).toBe(PAGES);
    expect(file.sizes[0], 'page 1 lies on its side').toEqual([842, 595]);
    expect(file.sizes[1]).toEqual([595, 842]);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Organize, then straight into another tool and Save: the view is asked for nothing it does not have yet', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await deleteSecondPageInOrganize(page);
    // Edit takes the file from the view, which has not even been handed it yet.
    const [saved] = await pressAndTake(page, [control(page, 'Done'), { tool: 'Edit' }, saveButton(page)], 1);
    expectSecondPageGone(saved!.file);
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('work not saved stays marked "Edited" when the file goes from one tool to the next', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await deleteSecondPage(page);
    await expect(documentStatus(page)).toContainText('Edited');
    // Edit opens the file afresh in its own engine: the page deleted is still not saved.
    await enterEditText(page);
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).toContainText('Edited');
    await chooseTool(page, 'Comment');
    await expect(documentStatus(page)).toContainText('Edited');
    const { file } = await saveNow(page);
    expectSecondPageGone(file);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Edit text: the new words are in the file saved the moment they are written, and after Edit is closed', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    const first = await enterEditText(page);
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    await area.fill('Sheet one Zanzibar');
    await area.press(commit);
    const inEdit = await saveNow(page);
    expect(inEdit.file.text[0]).toContain('Zanzibar');
    expect(inEdit.file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');

    // A second edit, Edit closed, and Save at once: the file is on its way back to the view.
    await first.locator('.edit-box').first().click();
    await expect(area).toBeVisible();
    await area.fill('Sheet one Kilimanjaro');
    await area.press(commit);
    await chooseTool(page, 'Comment');
    const [closed] = await saveTwice(page);
    expect(closed!.file.text[0]).toContain('Kilimanjaro');
    expect(closed!.file.text[0]).not.toContain('Zanzibar');
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Comment: a stroke is in the file saved the moment the pen is lifted', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    expect(inks(readFileSync(bigPdfFile('long-96.pdf', PAGES)))).toBe(0);
    await drawStroke(page);
    const saved = await saveTwice(page);
    for (const { bytes, file } of saved) {
      expect(inks(bytes), 'the stroke is in the saved file').toBeGreaterThan(0);
      expect(file.pages).toBe(PAGES);
    }
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Fill & sign: what was typed into a field is in the file saved while the cursor is still in it', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await chooseTool(page, 'Fill & sign');
    const box = await pageBox(page);
    const scale = box.width / 595;
    // The "note" field at the foot of page 1: 72 to 372 across, 60 to 84 up from the bottom.
    await page.mouse.click(box.x + 200 * scale, box.y + (842 - 72) * scale);
    await page.keyboard.type('Counted on site');
    const { bytes, file } = await saveNow(page);
    expect((await fieldsOf(bytes)).note).toBe('Counted on site');
    expect(file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('Fill & sign: a signature is in the file saved the moment it is placed', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await chooseTool(page, 'Fill & sign');
    await control(page, 'Create a signature').click();
    const pad = embed(page).locator('canvas[style*="touch-action"]').first();
    await expect(pad).toBeVisible();
    const padBox = await pad.boundingBox();
    if (!padBox) throw new Error('no signature pad');
    await page.mouse.move(padBox.x + 30, padBox.y + 70);
    await page.mouse.down();
    for (const [x, y] of [[120, 62], [210, 74], [300, 64], [370, 70]] as const) await page.mouse.move(padBox.x + x, padBox.y + y, { steps: 6 });
    await page.mouse.up();
    await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
    await control(page, 'Place signature').click();
    const offered = embed(page).getByAltText('Signature').first();
    await expect(offered).toBeVisible();
    await offered.click();
    const sheet = await pageBox(page);
    await page.mouse.move(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.5, { steps: 4 });
    await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.5);
    const { bytes, file } = await saveNow(page);
    expect(inks(bytes), 'the signature is in the saved file').toBeGreaterThan(0);
    expect(file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('another tab and back, straight after a change: the change is still there, and in the saved file', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    // With a document open, File › Open's input is the first of several.
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await deleteSecondPageInOrganize(page);
    // Away at once, before the view has been handed the file, and back.
    await pressInTurn(page, [control(page, 'Done'), tabs(page).first()]);
    await expect(documentStatus(page)).toContainText('of 3');
    await tabs(page).nth(1).click();
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).toContainText('Edited');
    const { file } = await saveNow(page);
    expectSecondPageGone(file);

    // The same with a stroke: away the moment the pen is lifted.
    await drawStroke(page);
    await tabs(page).first().click();
    await expect(documentStatus(page)).toContainText('of 3');
    await tabs(page).nth(1).click();
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    const again = await saveNow(page);
    expect(inks(again.bytes)).toBeGreaterThan(0);
    expectSecondPageGone(again.file);
  });

  test('the recovery copy kept straight after a change holds the change', async ({ page, stayLocal: _ }) => {
    // Autosave runs every minute: the clock is moved on rather than waited for.
    await page.clock.install();
    await openLong(page);
    await deleteSecondPage(page);
    await page.clock.fastForward(61_000);
    const kept = () =>
      page.evaluate(async () =>
        !(await indexedDB.databases()).some((db) => db.name === 'zood-recovery')
          ? []
          : new Promise<number[][]>((resolve) => {
              const open = indexedDB.open('zood-recovery');
              open.onerror = () => resolve([]);
              open.onsuccess = () => {
                const db = open.result;
                if (!db.objectStoreNames.contains('entries')) return resolve([]);
                const all = db.transaction('entries').objectStore('entries').getAll();
                all.onerror = () => resolve([]);
                all.onsuccess = () =>
                  resolve(
                    (all.result as { value?: { bytes?: ArrayBuffer }; bytes?: ArrayBuffer }[])
                      .map((entry) => entry.value?.bytes ?? entry.bytes)
                      .filter((bytes): bytes is ArrayBuffer => bytes instanceof ArrayBuffer)
                      .map((bytes) => [...new Uint8Array(bytes)]),
                  );
              };
            }),
      );
    await expect.poll(async () => (await kept()).length, { timeout: 60_000 }).toBe(1);
    const copy = await readSaved(Buffer.from((await kept())[0]!));
    expectSecondPageGone(copy);
  });
});

/**
 * The view reopens the file whenever it is handed new bytes, and counts its
 * own unsaved changes from nothing for each file it opens. A stroke drawn
 * and not saved, then a layer shown in the Layers pane (the view is handed a
 * copy to draw): "Edited" went, and the tab would close without asking.
 */
test('a stroke not saved stays "Edited" when the view is handed the file again to show a layer', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, fileURLToPath(new URL('../../../tests/fixtures/layers/layers.pdf', import.meta.url)));
  await drawStroke(page);
  await expect(documentStatus(page)).toContainText('Edited');
  await page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Layers', exact: true }).click();
  const layers = page.getByRole('complementary', { name: 'Navigation' }).getByRole('list', { name: 'Layers' });
  const before = (await embedDocument(page)).id;
  await layers.getByRole('checkbox', { name: 'Watermark', exact: false }).check();
  await expect.poll(async () => (await embedDocument(page)).id).not.toBe(before);
  await expect(documentStatus(page)).toContainText('Edited');
  const { bytes } = await saveNow(page);
  expect(inks(bytes), 'the stroke is in the saved file').toBeGreaterThan(0);
  await expect(documentStatus(page)).not.toContainText('Edited');
});

/**
 * Edit text, Undo and Redo (sweep of 2026-12-21, D6). A replacement that
 * wraps is read back as more paragraphs than it was written as; undoing it
 * "by paragraph number" put the old text over only part of it, and Redo then
 * drew the new text a second time: the last line twice, on screen and in the
 * saved file. The title of this made-up form is the case that showed it.
 */
test('Edit text: replace with text that wraps, Undo, Redo: each step is the page as it was, in the saved file', async ({ page, stayLocal: _ }) => {
  test.setTimeout(240_000);
  const before = await readSaved(readFileSync(CONTRACT));
  const squeezed = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  await page.goto('/');
  await openPdf(page, CONTRACT);
  const first = await enterEditText(page);
  await first.locator('.edit-box[aria-label*="إقرار وتعهد"]').first().click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  await area.fill('فقرة جديدة للاختبار رقم 123 مع English');
  await area.press(commit);
  await expect(first.locator('.text-layer')).toContainText('English');
  const replaced = await saveNow(page);
  const count = (text: string | undefined) => (text ?? '').split('English').length - 1;
  expect(count(replaced.file.text[0])).toBe(1);

  await page.keyboard.press('ControlOrMeta+Z');
  await expect(first.locator('.text-layer')).not.toContainText('English');
  const undone = await saveNow(page);
  expect(squeezed(undone.file.text[0]), 'Undo gives the page as it was').toBe(squeezed(before.text[0]));

  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect(first.locator('.text-layer')).toContainText('English');
  const redone = await saveNow(page);
  expect(count(redone.file.text[0]), 'the last line is drawn once, not twice').toBe(1);
  expect(squeezed(redone.file.text[0]), 'Redo gives the page as it was after the edit').toBe(squeezed(replaced.file.text[0]));

  // And back and forth once more: nothing gathers on the page.
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(first.locator('.text-layer')).not.toContainText('English');
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect(first.locator('.text-layer')).toContainText('English');
  const twice = await saveNow(page);
  expect(squeezed(twice.file.text[0])).toBe(squeezed(replaced.file.text[0]));
});

/**
 * Every file saved above is refused by `readSaved` unless it is a sound PDF.
 * That is only worth something if a file that is not sound is refused: here
 * the chain of cross-reference sections is cut three ways, and each is.
 */
test('the check on a saved file refuses one whose cross-reference chain is cut', async () => {
  const whole = bigPdf(3);
  const text = whole.toString('latin1');
  const first = Number(/startxref\n(\d+)/.exec(text)?.[1]);
  // The file's own trailer again, as an update appended to it would carry it.
  const own = /trailer\n<< (.*) >>/.exec(text)?.[1] ?? '';
  const update = (prev: number) =>
    Buffer.from(`${text}xref\n0 1\n0000000000 65535 f \ntrailer\n<< ${own} /Prev ${prev} >>\nstartxref\n${text.length}\n%%EOF\n`, 'latin1');
  expect(xrefChainIsSound(whole)).toBe(true);
  expect(xrefChainIsSound(update(first)), 'an update that leads back to the first section').toBe(true);
  expect(xrefChainIsSound(update(7)), 'an update that leads into the middle of the file').toBe(false);
  expect(xrefChainIsSound(Buffer.from(text.replace(/startxref\n\d+/, 'startxref\n12'), 'latin1')), 'a last section that is not one').toBe(false);
  expect(xrefChainIsSound(whole.subarray(0, whole.length - 30)), 'the end of the file missing').toBe(false);
  await expect(readSaved(update(7))).rejects.toThrow('cross-reference chain is broken');
  expect((await readSaved(update(first))).pages).toBe(3);
});
