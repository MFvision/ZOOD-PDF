import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, enterEditText, openPdf, test } from './helpers';

/**
 * Text a person adds to a page is theirs to move, change and take away.
 *
 * The owner signed a scanned form on Windows (2026-12-31): he wrote his name
 * above the signature line with Add text, and then could not move it up, move
 * it at all, or delete it. A drag did nothing, the Delete key did nothing,
 * and a longer correction came back in smaller letters. Each test here does
 * one of those things the way he did, then saves, and reads the saved file
 * with the other engine (PDFium), which shares no code with the one that made
 * the change.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Box = { x: number; y: number; width: number; height: number };

const NAME = 'Mohammed';

/** Adds one line with Edit › Add text, at a spot given in fractions of the page. */
async function addLine(page: Page, first: Locator, text: string, at: { x: number; y: number }): Promise<void> {
  await page.getByRole('button', { name: 'Add text' }).click();
  const target = first.locator('.edit-place-target');
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  if (!box) throw new Error('no placement target');
  await target.click({ position: { x: box.width * at.x, y: box.height * at.y } });
  const input = page.getByRole('textbox', { name: 'New text' });
  await expect(input).toBeVisible();
  await input.fill(text);
  await input.press('Enter');
  await expect(first.locator('.text-layer')).toContainText(text);
}

/** The block of the page whose words are `text`: what a person points at. */
const block = (first: Locator, text: string): Locator => first.locator(`.edit-box[aria-label$=": ${text}"]`);

async function boxOf(locator: Locator): Promise<Box> {
  await expect(locator).toHaveCount(1);
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('the block is not on screen');
  return box;
}

/**
 * A block's box measured from the corner of its page, in CSS px. From the
 * page, not the window: a notice opening above the page moves everything on
 * screen down by its height, which is no move of the text.
 */
async function onPage(first: Locator, locator: Locator): Promise<Box> {
  // The block first: it is brought into view, which scrolls the page, and the
  // page's corner measured before that was where the page no longer is.
  const box = await boxOf(locator);
  const sheet = await first.locator('canvas.page-canvas').boundingBox();
  if (!sheet) throw new Error('the page is not on screen');
  return { x: box.x - sheet.x, y: box.y - sheet.y, width: box.width, height: box.height };
}

/** Where a block sits on its page, in fractions of the page: the same before and after a reopen. */
async function placeOf(first: Locator, locator: Locator): Promise<{ x: number; y: number }> {
  const [sheet, box] = [await boxOf(first.locator('canvas.page-canvas')), await onPage(first, locator)];
  return { x: box.x / sheet.width, y: box.y / sheet.height };
}

/** How far a block is from where it was, in whole CSS px on its page. */
async function movedBy(first: Locator, locator: Locator, from: Box): Promise<[number, number]> {
  const now = await onPage(first, locator);
  return [Math.round(now.x - from.x), Math.round(now.y - from.y)];
}

/** Press on a point, drag by so many pixels the way a hand does, let go. */
async function dragBy(page: Page, from: { x: number; y: number }, by: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 3, from.y + by.y / 3, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 8 });
  await page.mouse.up();
}

const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** How many times the page's text has `text`. */
const timesOnPage = async (first: Locator, text: string): Promise<number> =>
  ((await first.locator('.text-layer').textContent()) ?? '').split(text).length - 1;

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/added-text-${Date.now()}-${download.suggestedFilename()}`;
  await download.saveAs(path);
  return path;
}

/**
 * What PDFium finds for `words` in the file that is open, and where: each
 * hit's top-left corner in fractions of its page. Asked of the engine's own
 * class, as `view-text.spec.ts` does, so it is PDFium's reading of the saved
 * bytes and nothing of ours.
 */
async function pdfiumFinds(page: Page, words: string): Promise<{ x: number; y: number }[]> {
  return page.evaluate(async (query) => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    const engine = registry.getEngine();
    const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
    const found = await Object.getPrototypeOf(engine).searchAllPages.call(engine, doc, query, { flags: [] }).toPromise();
    return (found.results as Any[]).map((hit) => {
      const size = doc.pages[hit.pageIndex].size;
      const rect = hit.rects[0];
      return { x: rect.origin.x / size.width, y: rect.origin.y / size.height };
    });
  }, words);
}

test.describe('text added to a page can be moved, changed and deleted', () => {
  test('a line that was added is dragged somewhere else, and the saved file has it there', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    // The empty foot of the page, left of centre: nothing else is near.
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    const before = await onPage(first, block(first, NAME));
    const placeBefore = await placeOf(first, block(first, NAME));

    await dragBy(page, centre(await boxOf(block(first, NAME))), { x: 60, y: -40 });

    // The block is where it was let go, and nothing opened to edit it.
    await expect.poll(() => movedBy(first, block(first, NAME), before)).toEqual([60, -40]);
    await expect(first.locator('.paragraph-editor-area')).toHaveCount(0);
    // Moved, not copied: the words are on the page once.
    expect(await timesOnPage(first, NAME)).toBe(1);
    // The letters are the size they were.
    const after = await onPage(first, block(first, NAME));
    expect(Math.abs(after.height - before.height)).toBeLessThan(1.5);
    expect(Math.abs(after.width - before.width)).toBeLessThan(1.5);

    const placeAfter = await placeOf(first, block(first, NAME));
    const saved = await save(page);
    await page.goto('/');
    await openPdf(page, saved);
    // PDFium's reading of the saved file: one "Mohammed", moved by what the block moved by.
    const hits = await pdfiumFinds(page, NAME);
    expect(hits).toHaveLength(1);
    const reopened = await enterEditText(page);
    const placeSaved = await placeOf(reopened, block(reopened, NAME));
    expect(Math.abs(placeSaved.x - placeAfter.x)).toBeLessThan(0.004);
    expect(Math.abs(placeSaved.y - placeAfter.y)).toBeLessThan(0.004);
    // …and not where it was first put.
    expect(Math.abs(placeSaved.y - placeBefore.y)).toBeGreaterThan(0.02);
  });

  test('PDFium finds the moved line where it was dropped, not where it was typed', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    const typedAt = await save(page);
    const before = await onPage(first, block(first, NAME));
    const sheet = await boxOf(first.locator('canvas.page-canvas'));
    await dragBy(page, centre(await boxOf(block(first, NAME))), { x: 90, y: -50 });
    await expect.poll(() => movedBy(first, block(first, NAME), before)).toEqual([90, -50]);
    const droppedAt = await save(page);

    await page.goto('/');
    await openPdf(page, typedAt);
    const [typed] = await pdfiumFinds(page, NAME);
    await page.goto('/');
    await openPdf(page, droppedAt);
    const [dropped] = await pdfiumFinds(page, NAME);
    if (!typed || !dropped) throw new Error('PDFium does not find the line');
    // The same shift PDFium sees as the hand made, in fractions of the page.
    expect(Math.abs(dropped.x - typed.x - 90 / sheet.width)).toBeLessThan(0.004);
    expect(Math.abs(dropped.y - typed.y + 50 / sheet.height)).toBeLessThan(0.004);
  });

  test('the Delete key takes an added line away, Undo brings it back, and the saved file is without it', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    // While the line is typed, nothing says it cannot be undone: it can.
    await page.getByRole('button', { name: 'Add text' }).click();
    const target = first.locator('.edit-place-target');
    const sheet = await target.boundingBox();
    if (!sheet) throw new Error('no placement target');
    await target.click({ position: { x: sheet.width * 0.15, y: sheet.height * 0.95 } });
    await expect(page.getByRole('textbox', { name: 'New text' })).toBeVisible();
    await expect(page.getByText('cannot be undone')).toHaveCount(0);
    await page.getByRole('textbox', { name: 'New text' }).fill(NAME);
    await page.getByRole('textbox', { name: 'New text' }).press('Enter');
    await expect(first.locator('.text-layer')).toContainText(NAME);

    await block(first, NAME).focus();
    await page.keyboard.press('Delete');
    await expect(block(first, NAME)).toHaveCount(0);
    await expect(first.locator('.text-layer')).not.toContainText(NAME);

    await page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(block(first, NAME)).toHaveCount(1);
    await page.locator('.pane-end').getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(block(first, NAME)).toHaveCount(0);

    const saved = await save(page);
    await page.goto('/');
    await openPdf(page, saved);
    expect(await pdfiumFinds(page, NAME)).toHaveLength(0);
  });

  test('a line just added shows its own Move and Delete, and both work without a mouse', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    // Chosen, with its two controls beside it: what he looked for and did not find.
    const tools = first.getByRole('toolbar', { name: 'Text block' });
    await expect(tools).toBeVisible();
    const before = await onPage(first, block(first, NAME));
    const sheet = await boxOf(first.locator('canvas.page-canvas'));
    const point = sheet.width / 595.28; // CSS px per point: the invoice is A4

    // Arrow keys on Move: ten points a press with Shift, kept on Enter.
    await tools.getByRole('button', { name: 'Move' }).focus();
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const now = await onPage(first, block(first, NAME));
        return [Math.round((now.x - before.x) / point), Math.round((now.y - before.y) / point)];
      })
      .toEqual([1, -30]);

    // Still chosen where it landed, so Delete is one press away.
    await expect(tools).toBeVisible();
    await tools.getByRole('button', { name: 'Delete text' }).click();
    await expect(block(first, NAME)).toHaveCount(0);
    await expect(tools).toHaveCount(0);
  });

  test('an opened line has Move and Delete beside Apply: dragging Move takes the typed change with it, as one step', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    const before = await onPage(first, block(first, NAME));
    // A click opens it for typing, as it always has.
    await block(first, NAME).click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    await area.fill('Mohammed A');
    const handle = first.locator('.paragraph-editor').getByRole('button', { name: 'Move' });
    await expect(first.locator('.paragraph-editor').getByRole('button', { name: 'Delete text' })).toBeVisible();
    await dragBy(page, centre(await boxOf(handle)), { x: 0, y: -60 });

    const moved = block(first, 'Mohammed A');
    await expect.poll(async () => (await movedBy(first, moved, before))[1]).toBe(-60);
    await expect(area).toHaveCount(0);
    // A longer name is the same size on its line, not made smaller to fit the old box.
    await expect(page.getByText('made smaller')).toHaveCount(0);
    expect(Math.abs((await onPage(first, moved)).height - before.height)).toBeLessThan(1.5);
    expect((await onPage(first, moved)).width).toBeGreaterThan(before.width);

    // One Undo takes back the move and the change together.
    await page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => movedBy(first, block(first, NAME), before)).toEqual([0, 0]);
    await expect(moved).toHaveCount(0);
  });

  test('an Arabic line moves whole, joined as it was typed', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const name = 'محمد العتيبي';
    // Arabic grows leftwards from the click: start it mid-page so it stays in the empty foot.
    await addLine(page, first, name, { x: 0.4, y: 0.95 });
    const before = await onPage(first, block(first, name));
    await dragBy(page, centre(await boxOf(block(first, name))), { x: -30, y: -45 });
    await expect.poll(() => movedBy(first, block(first, name), before)).toEqual([-30, -45]);
    expect(await timesOnPage(first, name)).toBe(1);
    const saved = await save(page);
    await page.goto('/');
    await openPdf(page, saved);
    const reopened = await enterEditText(page);
    await expect(block(reopened, name)).toHaveCount(1);
  });
});

test.describe('at 200% scaling, as on the owner\'s PC', () => {
  test.use({ deviceScaleFactor: 2 });

  test('a dragged line lands where it was let go', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    const before = await onPage(first, block(first, NAME));
    await dragBy(page, centre(await boxOf(block(first, NAME))), { x: 48, y: -36 });
    await expect.poll(() => movedBy(first, block(first, NAME), before)).toEqual([48, -36]);
  });
});
