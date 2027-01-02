import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, chooseTool, embedDocument, enterEditText, openPdf, pageBox, test, useAction } from './helpers';
import { pagesOf } from './pdfBytes';

/**
 * Text that is added, moved and deleted, in the document's one Undo history.
 *
 * The two were made apart, on 31 December 2026: a text of its own that is
 * dragged and deleted (`added-text.spec.ts`, `typed-on-page.spec.ts`), and one
 * history for the document whichever tool made the change (`undo.spec.ts`).
 * Each step here is made with the first and taken back with the second, after
 * the tool that made it was left, which neither could be asked on its own.
 * The places are PDFium's, which is not the engine that wrote them.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Point = { x: number; y: number };

const NAME = 'Zoodname';
/** The empty foot of the page, left of centre. */
const FOOT: Point = { x: 0.15, y: 0.95 };

const undo = (page: Page) => page.keyboard.press('ControlOrMeta+z');
/** As Windows has it: Edit did not know this key. */
const redo = (page: Page) => page.keyboard.press('Control+y');
const back = (page: Page) => page.getByRole('button', { name: 'Back to all tools' }).click();
const centre = (box: Point & { width: number; height: number }): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** The text of the page whose words are `text`. */
const block = (first: Locator, text = NAME): Locator => first.locator(`.edit-box[aria-label$=": ${text}"]`);

async function addLine(page: Page, first: Locator, text = NAME, at = FOOT): Promise<void> {
  await page.getByRole('button', { name: 'Add text' }).click();
  const target = first.locator('.edit-place-target');
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  await target.click({ position: { x: box.width * at.x, y: box.height * at.y } });
  await page.getByRole('textbox', { name: 'New text' }).fill(text);
  await page.getByRole('textbox', { name: 'New text' }).press('Enter');
  await expect(block(first, text)).toHaveCount(1);
}

async function dragBy(page: Page, from: Point, by: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 3, from.y + by.y / 3, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 8 });
  await page.mouse.up();
}

/** Drags the text in Edit, and waits until it is where it was let go. */
async function moveIt(page: Page, first: Locator, by: Point): Promise<void> {
  await block(first).scrollIntoViewIfNeeded();
  const from = (await block(first).boundingBox())!;
  await dragBy(page, centre(from), by);
  await expect
    .poll(async () => {
      const now = await block(first).boundingBox();
      return now && [Math.round(now.x - from.x), Math.round(now.y - from.y)];
    })
    .toEqual([by.x, by.y]);
}

/** Runs `act` and waits until the view has opened the file it leads to. */
async function reopens(page: Page, act: () => Promise<unknown>): Promise<void> {
  const before = (await embedDocument(page)).id;
  await act();
  await expect.poll(async () => (await embedDocument(page)).id).not.toBe(before);
  await expect.poll(async () => (await embedDocument(page)).pages).toBeGreaterThan(0);
}

/** Where PDFium finds the words in the file on screen, in thousandths of the page. */
async function places(page: Page, words = NAME): Promise<[number, number][]> {
  return page.evaluate(async (query) => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    const engine = registry.getEngine();
    const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
    const found = await Object.getPrototypeOf(engine).searchAllPages.call(engine, doc, query, { flags: [] }).toPromise();
    return (found.results as Any[]).map((hit) => {
      const size = doc.pages[hit.pageIndex].size;
      const { x, y } = hit.rects[0].origin;
      return [Math.round((x / size.width) * 1000), Math.round((y / size.height) * 1000)] as [number, number];
    });
  }, words);
}

let saves = 0;
/** How many times the saved file has the words, as another reader has them, and how each page is turned. */
async function saved(page: Page): Promise<{ times: number; turns: number[] }> {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = test.info().outputPath(`history-${(saves += 1)}.pdf`);
  await download.saveAs(path);
  const read = await pagesOf(path);
  return { times: read.map((one) => one.text).join('\n').split(NAME).length - 1, turns: read.map((one) => one.turn) };
}

test.describe('text of its own in the one Undo history', () => {
  test.beforeEach(async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
  });

  test('added, moved and deleted in Edit: after Done each is one Undo, last first, and Ctrl+Y makes it again', async ({ page, stayLocal: _ }) => {
    const first = await enterEditText(page);
    await addLine(page, first);
    await moveIt(page, first, { x: 60, y: -40 });
    await block(first).focus();
    await page.keyboard.press('Delete');
    await expect(block(first)).toHaveCount(0);
    await reopens(page, () => back(page));
    expect(await places(page)).toEqual([]);

    await reopens(page, () => undo(page));
    const [moved] = await places(page);
    await reopens(page, () => undo(page));
    const [typed] = await places(page);
    expect(moved![0]).toBeGreaterThan(typed![0] + 20);
    expect(moved![1]).toBeLessThan(typed![1] - 20);
    expect((await saved(page)).times).toBe(1);
    await reopens(page, () => undo(page));
    expect(await places(page)).toEqual([]);
    expect((await saved(page)).times).toBe(0);

    await reopens(page, () => redo(page));
    expect(await places(page)).toEqual([typed]);
    await reopens(page, () => redo(page));
    expect(await places(page)).toEqual([moved]);
    // Back in Edit it is a text like any other, where it was put.
    const again = await enterEditText(page);
    await expect(block(again)).toHaveCount(1);
    await redo(page);
    await expect(block(again)).toHaveCount(0);
    await undo(page);
    await expect(block(again)).toHaveCount(1);
    expect((await saved(page)).times).toBe(1);
  });

  test('moved in Edit with an Undo and another move in the same breath: every press has its own step', async ({ page, stayLocal: _ }) => {
    const first = await enterEditText(page);
    await addLine(page, first);
    await block(first).scrollIntoViewIfNeeded();
    const from = (await block(first).boundingBox())!;
    const away = async () => {
      const now = await block(first).boundingBox();
      return now && [Math.round(now.x - from.x), Math.round(now.y - from.y)];
    };
    await dragBy(page, centre(from), { x: 60, y: -40 });
    await undo(page);
    await undo(page);
    await redo(page);
    // The text came back where it was typed, once: the move is still there to be made again.
    await expect.poll(away).toEqual([0, 0]);
    await redo(page);
    await expect.poll(away).toEqual([60, -40]);
    await dragBy(page, { x: centre(from).x + 60, y: centre(from).y - 40 }, { x: 40, y: 0 });
    await expect.poll(away).toEqual([100, -40]);
    // A new step ends what could be made again.
    await redo(page);
    await page.waitForTimeout(500);
    expect(await away()).toEqual([100, -40]);
    expect((await saved(page)).times).toBe(1);
  });

  test('typed on the page and moved there: one Undo each, and what was done before a change in Edit is one Undo after it', async ({ page, stayLocal: _ }) => {
    await chooseTool(page, 'Fill & sign');
    await useAction(page, 'Type on the page');
    const sheet = await pageBox(page);
    const at = { x: sheet.x + sheet.width * 0.12, y: sheet.y + Math.min(sheet.height * 0.79, page.viewportSize()!.height - sheet.y - 120) };
    await page.mouse.click(at.x, at.y);
    await page.keyboard.type('Nora');
    await page.keyboard.press('Enter');
    const texts = () =>
      page.evaluate(async () => {
        const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
        const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
        const state = registry.getPlugin('annotation').provides().forDocument(id).getState();
        return ((state.pages[0] ?? []) as string[])
          .map((uid) => state.byUid[uid].object as Any)
          .filter((object) => object.type === 3)
          .map((object) => [object.contents as string, Math.round(object.rect.origin.x), Math.round(object.rect.origin.y)]);
      });
    await expect.poll(texts).toHaveLength(1);
    const [typed] = await texts();
    const point = sheet.width / 595.28;
    await dragBy(page, { x: at.x + 8 * point, y: at.y }, { x: 90, y: -30 });
    await expect.poll(async () => (await texts())[0]![1]).toBeGreaterThan(Number(typed![1]) + 20);
    const [dragged] = await texts();

    await undo(page);
    await expect.poll(texts).toEqual([typed]);
    await redo(page);
    await expect.poll(texts).toEqual([dragged]);

    // Then a text of the page's own, in Edit.
    const first = await enterEditText(page);
    await addLine(page, first);
    await reopens(page, () => back(page));
    expect(await places(page)).toHaveLength(1);
    // The view reads what is typed on a page a moment after it has opened the file.
    await expect.poll(texts).toEqual([dragged]);

    await reopens(page, () => undo(page));
    expect(await places(page)).toEqual([]);
    await expect.poll(texts).toEqual([dragged]);
    // On purpose (`docs/HANDOVER.md`, Undo and Redo): what the view did before Edit goes in one step, and a note says so.
    await reopens(page, () => undo(page));
    await expect.poll(texts).toEqual([]);
    await reopens(page, () => redo(page));
    await expect.poll(texts).toEqual([dragged]);
    await reopens(page, () => redo(page));
    expect(await places(page)).toHaveLength(1);
    await expect.poll(texts).toEqual([dragged]);
    expect((await saved(page)).times).toBe(1);
  });
});
