import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Download, Locator, Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, embedDocument, enterEditText, openPdf, pageBox, showWholePage, test, useAction } from './helpers';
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
 * Run against the app as it was before the fix (a build of fbf68fd0),
 * twenty-three of these twenty-seven cases fail, each for the bug it is here
 * for. One of them, the recovery copy, failed there in two runs of three:
 * the copy is written on a timer, and whether the old app had the change by
 * then varied. Three were not broken (Edit text saved from inside Edit, a
 * Comment stroke, a placed signature) and are here so that the one way of
 * reading the file keeps them so. The last checks the check itself.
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
  /** The name the file was written under. */
  name: string;
  /** Where the test kept it. */
  path: string;
  bytes: Buffer;
  file: SavedFile;
}

let counter = 0;
async function taken(download: Download): Promise<Saved> {
  counter += 1;
  const name = download.suggestedFilename();
  // The worker's own: two side by side wrote over each other's file, and one opened the other's (2026-12-31).
  const path = `test-results/integrity-${process.pid}-${counter}-${name}`;
  await download.saveAs(path);
  const bytes = readFileSync(path);
  // `readSaved` refuses a file that is not a sound PDF before it says what is in it.
  return { name, path, bytes, file: await readSaved(bytes) };
}

/** Presses Save now — no waiting for anything first — and reads what was written. */
async function saveNow(page: Page): Promise<Saved> {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 100_000 }), saveButton(page).click()]);
  return taken(download);
}

/** Presses Save twice, one press straight after the other, and reads what was written. */
const saveTwice = (page: Page): Promise<Saved[]> => pressAndTake(page, [saveButton(page), saveButton(page)], 2);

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

/**
 * Presses, in turn, and reads every file the Saves among them wrote. A Save
 * pressed while the one before it is still under way, with nothing changed in
 * between, joins it (`save-once.spec.ts`): of `saves` presses at least one
 * writes, and never more than each its own.
 */
async function pressAndTake(page: Page, presses: readonly Press[], saves: number): Promise<Saved[]> {
  const downloads: Download[] = [];
  const collect = (download: Download) => downloads.push(download);
  page.on('download', collect);
  await pressInTurn(page, presses);
  await expect.poll(() => downloads.length, { timeout: 100_000 }).toBeGreaterThan(0);
  // The one after it, if it is a Save of its own, writes right away.
  if (saves > 1) await page.waitForTimeout(3_000);
  expect(downloads.length, 'files written').toBeLessThanOrEqual(saves);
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

/** Fill & sign: a signature drawn, kept, and placed in the middle of page 1. Returns at once: the view writes it a moment later. */
async function placeSignature(page: Page): Promise<void> {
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
}

/** The signatures the view holds on page 1, each by its angle, and whether the view still has any mark to write into its file. */
function viewSignatures(page: Page): Promise<{ angles: number[]; writing: boolean }> {
  return page.evaluate(async () => {
    type Mark = { object?: { rotation?: number; subject?: string } };
    type State = { hasPendingChanges?: boolean; pages?: Record<number, string[]>; byUid?: Record<string, Mark> };
    type Registry = { getPlugin(id: string): { provides?: () => { getActiveDocumentId(): string; forDocument(id: string): { getState(): State } } } | null };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    const state = registry.getPlugin('annotation')?.provides?.().forDocument(id).getState();
    return {
      // Page 1 has a form field too, which is a mark of the view's like any other.
      angles: (state?.pages?.[0] ?? [])
        .map((uid) => state?.byUid?.[uid]?.object)
        .filter((object) => object?.subject === 'Signature')
        .map((object) => object?.rotation ?? 0),
      writing: state?.hasPendingChanges === true,
    };
  });
}

/**
 * The kinds of mark the view can put on a page, by EmbedPDF's number for each,
 * with what each needs to be drawn. The picture stamp and the drawing are what
 * a signature is made of.
 */
const STROKE = { color: 'transparent', strokeColor: '#ff0000', strokeWidth: 2, strokeStyle: 1, opacity: 1 };
const over = (y: number) => ({ origin: { x: 100, y }, size: { width: 120, height: 24 } });
const MARKS: readonly ((y: number) => Record<string, unknown>)[] = [
  () => ({ type: 1, contents: 'before', strokeColor: '#ffff00', opacity: 1 }), // note
  () => ({ type: 3, contents: 'before', fontFamily: 4, fontSize: 12, fontColor: '#000000', textAlign: 0, verticalAlign: 0, opacity: 1 }), // words
  (y) => ({ type: 4, ...STROKE, linePoints: { start: { x: 105, y: y + 4 }, end: { x: 210, y: y + 20 } } }), // line
  () => ({ type: 5, ...STROKE }), // square
  () => ({ type: 6, ...STROKE }), // circle
  (y) => ({ type: 7, ...STROKE, vertices: [{ x: 105, y: y + 4 }, { x: 210, y: y + 6 }, { x: 150, y: y + 20 }] }), // polygon
  (y) => ({ type: 9, strokeColor: '#ffff00', opacity: 1, segmentRects: [over(y)] }), // highlight
  (y) => ({ type: 10, strokeColor: '#00ff00', opacity: 1, segmentRects: [over(y)] }), // underline
  (y) => ({ type: 12, strokeColor: '#00ff00', opacity: 1, segmentRects: [over(y)] }), // strikeout
  () => ({ type: 13 }), // picture stamp
  (y) => ({ type: 15, ...STROKE, inkList: [{ points: [{ x: 105, y: y + 4 }, { x: 160, y: y + 20 }, { x: 210, y: y + 6 }] }] }), // drawing
];

interface MarkScope {
  createAnnotation(page: number, mark: object, context?: object): void;
  updateAnnotation(page: number, id: string, patch: object): void;
  getState(): { hasPendingChanges?: boolean; pages?: Record<number, string[]>; byUid?: Record<string, { object: { type: number; contents?: string; rect: { origin: { x: number; y: number } } } }> };
}

/** Every mark on page 1 of the view but the form's field: its kind, its place to the nearest 5 points, its words. */
function viewMarks(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    type Registry = { getPlugin(id: string): { provides(): { getActiveDocumentId(): string; forDocument(id: string): MarkScope } } };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
    const { pages, byUid } = registry.getPlugin('annotation').provides().forDocument(id).getState();
    const near = (value: number) => Math.round(value / 5) * 5;
    return (pages?.[0] ?? [])
      .map((uid) => byUid![uid]!.object)
      .filter(({ type }) => type !== 20)
      .map(({ type, rect, contents }) => `${type} at ${near(rect.origin.x)},${near(rect.origin.y)} ${contents ?? ''}`.trim())
      .sort();
  });
}

/** The middle of page `n`'s picture in the reading view's page panel, which EmbedPDF draws in its shadow root. */
function thumbnail(page: Page, n: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate((wanted) => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    const label = [...(root?.querySelectorAll('span') ?? [])].find(
      (span) => span.textContent?.trim() === String(wanted) && span.parentElement?.previousElementSibling?.querySelector('img'),
    );
    const box = label?.parentElement?.previousElementSibling?.getBoundingClientRect();
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  }, n);
}

/** The page menu of page `n`, opened on its picture in the reading view's page panel. */
async function panelMenu(page: Page, n: number): Promise<Locator> {
  await expect.poll(() => thumbnail(page, n), { message: `page ${n} is in the page panel` }).not.toBeNull();
  const at = (await thumbnail(page, n))!;
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  return menu;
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

  test('Organize: Save pressed twice in a row writes the new pages every time', async ({ page, stayLocal: _ }) => {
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
    await showWholePage(page);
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
    await placeSignature(page);
    const { bytes, file } = await saveNow(page);
    expect(inks(bytes), 'the signature is in the saved file').toBeGreaterThan(0);
    expect(file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  // The view writes a changed mark into its file a moment after the change.
  // One changed again in that moment was called written with the first
  // change: the second was on screen and never in the file (2026-12-21).
  test('Fill & sign: a signature turned twice in the same breath is saved at the angle on screen', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await placeSignature(page);
    const angle = pane(page).getByRole('spinbutton', { name: 'Angle, in degrees' });
    await expect(angle).toHaveValue('0');
    // The placing itself is written: what follows is two turns of a mark the file has.
    await expect.poll(async () => (await viewSignatures(page)).writing).toBe(false);
    const right = pane(page).getByRole('button', { name: 'Turn right' });
    const [saved] = await pressAndTake(page, [right, right, saveButton(page)], 1);
    await expect(angle).toHaveValue('30');
    expect((await viewSignatures(page)).angles).toEqual([30]);
    expect(saved!.file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');

    // Opened again, the saved file has it at that angle.
    await page.reload();
    await openPdf(page, saved!.path);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await expect.poll(async () => (await viewSignatures(page)).angles, { message: 'the angle in the saved file' }).toEqual([30]);
  });

  test('Fill & sign: a signature turned and deleted in the same breath is not in the saved file', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await placeSignature(page);
    await expect(pane(page).getByRole('spinbutton', { name: 'Angle, in degrees' })).toHaveValue('0');
    await expect.poll(async () => (await viewSignatures(page)).writing).toBe(false);
    const right = pane(page).getByRole('button', { name: 'Turn right' });
    const remove = embed(page).getByRole('button', { name: 'Delete selected annotation' });
    const [saved] = await pressAndTake(page, [right, remove, saveButton(page)], 1);
    expect((await viewSignatures(page)).angles, 'the signature is gone from the page').toEqual([]);
    expect(inks(saved!.bytes), 'and from the saved file').toBe(0);
    expect(saved!.file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  // Signatures are one kind of mark of many: the rest are written the same way.
  test('Comment: every kind of mark, changed twice in the same breath, is saved as it is on screen', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await chooseTool(page, 'Comment');
    const save = await saveButton(page).elementHandle();
    const downloading = page.waitForEvent('download', { timeout: 100_000 });
    await page.evaluate(
      async ({ marks, press }) => {
        type Registry = { getPlugin(id: string): { provides(): { getActiveDocumentId(): string; forDocument(id: string): MarkScope } } };
        const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
        const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
        const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
        const scope = registry.getPlugin('annotation').provides().forDocument(id);
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [40, 8];
        canvas.getContext('2d')!.fillRect(0, 0, 40, 8);
        const data = await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)))).arrayBuffer();
        // A note is an icon of one size, 20 by 20, whatever it is given.
        const sizeOf = (mark: Record<string, unknown>) => (mark.type === 1 ? { width: 20, height: 20 } : { width: 120, height: 24 });
        const top = (index: number) => 100 + index * 40;
        marks.forEach((mark, index) => {
          const rect = { origin: { x: 100, y: top(index) }, size: sizeOf(mark) };
          scope.createAnnotation(0, { id: `mark-${index}`, pageIndex: 0, rect, created: new Date(), flags: ['print'], ...mark }, mark.type === 13 ? { data } : undefined);
        });
        // Placed and written: what follows is two changes of marks the file has.
        await turn();
        while (scope.getState().hasPendingChanges) await turn();
        for (const by of [10, 20]) {
          marks.forEach((mark, index) => {
            const words = 'contents' in mark ? { contents: `after ${by}` } : {};
            scope.updateAnnotation(0, `mark-${index}`, { rect: { origin: { x: 100 + by, y: top(index) }, size: sizeOf(mark) }, ...words });
          });
          await turn();
        }
        (press as HTMLElement).click();
      },
      { marks: MARKS.map((mark, index) => mark(100 + index * 40)), press: save },
    );
    const saved = await taken(await downloading);
    const onScreen = await viewMarks(page);
    expect(onScreen).toHaveLength(MARKS.length);
    for (const mark of onScreen) expect(mark).toContain(' at 120,');
    await expect(documentStatus(page)).not.toContainText('Edited');

    await page.reload();
    await openPdf(page, saved.path);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await expect.poll(() => viewMarks(page), { message: 'the marks in the saved file' }).toEqual(onScreen);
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

  test('Save, another tab at once, and Save there: each document is written under its own name', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await deleteSecondPageInOrganize(page);
    // Done, Save and away, each in the next turn: the tab is left while its
    // file is still being read for the Save.
    const [long] = await pressAndTake(page, [control(page, 'Done'), saveButton(page), tabs(page).first()], 1);
    expect(long!.name).toBe('long-96.pdf');
    expectSecondPageGone(long!.file);
    // The other document, saved in its turn, is itself.
    await expect(documentStatus(page)).toContainText('of 3');
    const other = await saveNow(page);
    expect(other.name).toBe(basename(THREE));
    expect(other.file.pages).toBe(3);
    expect(other.file.text[0]).not.toContain('Sheet 1');
    // Back on the long one: it is as it was left, and a Save of it leaves nothing unsaved.
    await tabs(page).nth(1).click();
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    const again = await saveNow(page);
    expect(again.name).toBe('long-96.pdf');
    expectSecondPageGone(again.file);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  // A tool that needs the file handed to the engine is chosen, and its tab is
  // closed in the next turn. The view goes with the tab, so the hand-over's
  // question to it is never answered. Hand-overs are carried out one at a
  // time, and the first version of that waited for this one for good: the
  // document that took its place stayed under "Handing the document over to
  // the editor…", no tool opened in it, and every Save was refused until the
  // app was started again (2026-12-21). That fault came with carrying the
  // hand-overs out in turn: the app as it was before fails here only at the
  // last step, where its Save wrote the page just deleted.
  test('a tool chosen and its tab closed at once: the document that takes its place opens its tools, and saves', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    const organize = pane(page).locator('.tool-card', { hasText: 'Organize pages' }).first();
    const close = page.getByRole('button', { name: /^Close long-96/ }).first();
    await pressInTurn(page, [organize, close]);
    await expect(tabs(page)).toHaveCount(1);
    await expect(documentStatus(page)).toContainText('of 3');
    // Nothing is still being handed over: the document is there to work on.
    await expect(page.locator('.switching')).toHaveCount(0);
    // Organize pages, a change, Done and Save, on the document that is left.
    await chooseTool(page, 'Organize pages');
    await expect(grid(page).getByRole('option')).toHaveCount(3);
    await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
    await control(page, 'Delete').click();
    await expect(grid(page).getByRole('option')).toHaveCount(2);
    const [saved] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    expect(saved!.name).toBe(basename(THREE));
    expect(saved!.file.pages).toBe(2);
    expect(saved!.file.text.join(' ')).not.toContain('Sheet ');
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  // Organize's undo is the file as it was before each change. It was kept
  // through a change of document: a page deleted in one tab, another tab
  // chosen with Organize pages still open, Undo, and the first document's 96
  // pages were in the second tab, under its name (2026-12-21).
  test('Organize pages: Undo is of the document it was made in, and another tab is never given its pages', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await deleteSecondPageInOrganize(page);
    await expect(control(page, 'Undo')).toBeEnabled();
    // The other tab, with Organize pages still open: its own pages, and nothing to undo.
    await tabs(page).first().click();
    await expect(documentStatus(page)).toContainText('of 3');
    await expect(grid(page).getByRole('option')).toHaveCount(3);
    await expect(control(page, 'Undo')).toBeDisabled();
    await expect(control(page, 'Redo')).toBeDisabled();

    // Back on the long one, another page goes, and its tab is closed without
    // saving: the tab that takes its place has nothing to undo either.
    await tabs(page).nth(1).click();
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 1);
    await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
    await control(page, 'Delete').click();
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 2);
    await expect(control(page, 'Undo')).toBeEnabled();
    await page.getByRole('button', { name: /^Close long-96/ }).first().click();
    await page.getByRole('dialog', { name: 'Save the changes?' }).getByRole('button', { name: 'Close without saving' }).click();
    await expect(tabs(page)).toHaveCount(1);
    await expect(documentStatus(page)).toContainText('of 3');
    await expect(grid(page).getByRole('option')).toHaveCount(3);
    await expect(control(page, 'Undo')).toBeDisabled();
    // Its file is its own.
    const [other] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    expect(other!.name).toBe(basename(THREE));
    expect(other!.file.pages).toBe(3);
    expect(other!.file.text.join(' ')).not.toContain('Sheet ');
  });

  // A change still on its way when its tool is closed. The hand-over to the
  // view asked, the moment the tool closed, whether anything had changed: a
  // change the engine was still writing had not shown yet, so the view was
  // given nothing. It showed the file from before, Save wrote that, and
  // "Edited" went (2026-12-21). The everyday way into it is Edit text: a
  // click outside the box commits what was typed, and the same click closes
  // Edit.
  test('Organize: Delete, Done and Save in the same breath: the page is gone from the saved file', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await chooseTool(page, 'Organize pages');
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
    await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
    const [saved] = await pressAndTake(page, [control(page, 'Delete'), control(page, 'Done'), saveButton(page)], 1);
    expectSecondPageGone(saved!.file);
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).not.toContainText('Edited');
    // The view was given the pages too: asked again once it shows them, it writes the same.
    await expect(page.locator('.switching')).toHaveCount(0);
    expectSecondPageGone((await saveNow(page)).file);
  });

  test('Edit text: words typed, and the tools button clicked with the box still open, are in the saved file', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    const first = await enterEditText(page);
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    await area.fill('Sheet one Zanzibar');
    // The button goes down (the box commits) and comes up (Edit closes).
    await page.getByRole('button', { name: 'Back to all tools' }).click();
    const { file } = await saveNow(page);
    expect(file.text[0]).toContain('Zanzibar');
    expect(file.pages).toBe(PAGES);
    await expect(documentStatus(page)).not.toContainText('Edited');
    // The view was given the words too: asked again once it shows them, it writes the same.
    await expect(page.locator('.switching')).toHaveCount(0);
    expect((await saveNow(page)).file.text[0]).toContain('Zanzibar');
  });

  // The same change on its way, and the tab closed: asked while the words
  // were being written, "is anything unsaved?" said no, and the tab went
  // with them unasked.
  test('Edit text: words typed, and the tab closed with the box still open: the app asks first, and Save keeps them', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    const first = await enterEditText(page);
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    await area.fill('Sheet one Zanzibar');
    await page.getByRole('button', { name: /^Close long-96/ }).first().click();
    const question = page.getByRole('dialog', { name: 'Save the changes?' });
    await expect(question).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 100_000 }),
      // "Save (download)" in a browser; "Save…" on the desktop.
      question.getByRole('button', { name: /^Save/ }).click(),
    ]);
    const saved = await taken(download);
    expect(saved.name).toBe('long-96.pdf');
    expect(saved.file.text[0]).toContain('Zanzibar');
    // Saved, the tab goes, as asked.
    await expect(tabs(page)).toHaveCount(1);
    await expect(documentStatus(page)).toContainText('of 3');
  });

  // A page deleted, and the tab left or closed before the engine had
  // answered. The tab was put away as it was before the page went, and came
  // back with the page and nothing to say a change had been lost; closed, it
  // went unasked.
  test('a page deleted and another tab chosen in the same breath: the tab keeps the change, and says it is not saved', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await chooseTool(page, 'Organize pages');
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
    await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
    await pressInTurn(page, [control(page, 'Delete'), tabs(page).first()]);
    await expect(documentStatus(page)).toContainText('of 3');
    // The tab left behind says it has work not saved.
    await expect(tabs(page).nth(1)).toContainText('•');
    await tabs(page).nth(1).click();
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).toContainText('Edited');
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES - 1);
    const [saved] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    expect(saved!.name).toBe('long-96.pdf');
    expectSecondPageGone(saved!.file);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('a page deleted and its tab closed in the same breath: the app asks before the work goes', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await chooseTool(page, 'Organize pages');
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES);
    await grid(page).getByRole('option', { name: 'Page 2', exact: true }).click();
    await pressInTurn(page, [control(page, 'Delete'), page.getByRole('button', { name: /^Close long-96/ }).first()]);
    const question = page.getByRole('dialog', { name: 'Save the changes?' });
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Close without saving' }).click();
    // The document that takes its place is itself: its pages, nothing to undo, nothing said to have failed.
    await expect(tabs(page)).toHaveCount(1);
    await expect(documentStatus(page)).toContainText('of 3');
    await expect(grid(page).getByRole('option')).toHaveCount(3);
    await expect(control(page, 'Undo')).toBeDisabled();
    await expect(page.locator('.banner-error')).toHaveCount(0);
  });

  // The view's pen keeps a stroke for most of a second after it is lifted,
  // and only then writes it. Until it had, nothing said the document was
  // changed: a tab closed in that second went unasked, and the stroke with it.
  test('Comment: a stroke, and the tab closed the moment the pen is lifted: the app asks first, and Save keeps it', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, THREE);
    await page.locator('input[type="file"]').first().setInputFiles(bigPdfFile('long-96.pdf', PAGES));
    await expect(tabs(page)).toHaveCount(2);
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await drawStroke(page);
    await page.getByRole('button', { name: /^Close long-96/ }).first().click();
    const question = page.getByRole('dialog', { name: 'Save the changes?' });
    await expect(question).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 100_000 }),
      question.getByRole('button', { name: /^Save/ }).click(),
    ]);
    const saved = await taken(download);
    expect(saved.name).toBe('long-96.pdf');
    expect(inks(saved.bytes), 'the stroke is in the saved file').toBeGreaterThan(0);
    expect(saved.file.pages).toBe(PAGES);
    await expect(tabs(page)).toHaveCount(1);
    await expect(documentStatus(page)).toContainText('of 3');
  });

  // The reading view's page panel has the page menu Organize has, and there
  // the view holds the file, not the engine. Its changes were made to the
  // engine's own copy, which is as old as the last hand-over, and the view
  // was never given them: the toolbar said "Page 1 of 95 — Edited" with all
  // 96 pages still on screen, and Save wrote the 96 and took "Edited" off.
  test('the page panel: Delete Page and Save in the same breath: the page is gone on screen and from the saved file, and a stroke drawn before it stays', async ({
    page,
    stayLocal: _,
  }) => {
    await openLong(page);
    await drawStroke(page);
    await expect(documentStatus(page)).toContainText('Edited');
    const menu = await panelMenu(page, 2);
    const [saved] = await pressAndTake(page, [menu.getByRole('menuitem', { name: 'Delete Page' }), saveButton(page)], 1);
    expectSecondPageGone(saved!.file);
    // Made to the file as it was on screen, not to the engine's older copy of it.
    expect(inks(saved!.bytes), 'the stroke is in the saved file').toBeGreaterThan(0);
    await expect(documentStatus(page)).toContainText(`of ${PAGES - 1}`);
    await expect(documentStatus(page)).not.toContainText('Edited');
    // What is on screen is what was saved.
    await expect.poll(async () => (await embedDocument(page)).pages).toBe(PAGES - 1);
  });

  test('the page panel: Replace Page and Insert from File put the other file\'s pages on screen and in the saved file', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    // Page 2 gives way to the three pages of another file.
    const [replace] = await Promise.all([
      page.waitForEvent('filechooser'),
      (await panelMenu(page, 2)).getByRole('menuitem', { name: 'Replace Page' }).click(),
    ]);
    await replace.setFiles(THREE);
    await expect(documentStatus(page)).toContainText(`of ${PAGES + 2}`);
    await expect.poll(async () => (await embedDocument(page)).pages).toBe(PAGES + 2);
    // And three more after page 1.
    const [insert] = await Promise.all([
      page.waitForEvent('filechooser'),
      (await panelMenu(page, 1)).getByRole('menuitem', { name: 'Insert from File' }).click(),
    ]);
    await insert.setFiles(THREE);
    await expect(documentStatus(page)).toContainText(`of ${PAGES + 5}`);
    await expect.poll(async () => (await embedDocument(page)).pages).toBe(PAGES + 5);
    await expect(documentStatus(page)).toContainText('Edited');
    const { file } = await saveNow(page);
    expect(file.pages).toBe(PAGES + 5);
    expect(file.text[0]).toContain('Sheet 1');
    // The inserted three, then the three that replaced "Sheet 2", then the rest.
    for (const at of [1, 2, 3, 4, 5, 6]) expect(file.text[at]).not.toContain('Sheet');
    expect(file.text[7]).toContain('Sheet 3');
    expect(file.text[PAGES + 4]).toContain(`Sheet ${PAGES}`);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  // The engine's copy is as old as the last hand-over: a page taken out of
  // it from the reading view came without the stroke just drawn on it.
  test('the page panel: Extract Pages takes the page as it is on screen, with what was drawn on it', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await drawStroke(page);
    await expect(documentStatus(page)).toContainText('Edited');
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 100_000 }),
      (await panelMenu(page, 1)).getByRole('menuitem', { name: 'Extract Pages' }).click(),
    ]);
    const extracted = await taken(download);
    expect(extracted.file.pages).toBe(1);
    expect(extracted.file.text[0]).toContain('Sheet 1');
    expect(inks(extracted.bytes), 'the stroke is on the extracted page').toBeGreaterThan(0);
    // The open file is untouched by it: still its pages, still not saved.
    await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
    await expect(documentStatus(page)).toContainText('Edited');
  });

  // The pages there were, counted from the file as it was opened: after a
  // page was deleted, pages inserted from another file did not add up, and
  // were refused as "That file could not be read as a PDF."
  test('Organize: pages inserted from a file after a page was deleted are there, and in the saved file', async ({ page, stayLocal: _ }) => {
    await openLong(page);
    await deleteSecondPageInOrganize(page);
    await grid(page).getByRole('option', { name: 'Page 1', exact: true }).click({ button: 'right' });
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menu').getByRole('menuitem', { name: 'Insert from File' }).click(),
    ]);
    await chooser.setFiles(THREE);
    await expect(grid(page).getByRole('option')).toHaveCount(PAGES + 2);
    const [saved] = await pressAndTake(page, [control(page, 'Done'), saveButton(page)], 1);
    expect(saved!.file.pages).toBe(PAGES + 2);
    expect(saved!.file.text[0]).toContain('Sheet 1');
    for (const at of [1, 2, 3]) expect(saved!.file.text[at]).not.toContain('Sheet');
    expect(saved!.file.text[4]).toContain('Sheet 3');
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
