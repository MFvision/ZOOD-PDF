import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, caretToEnd, corpus, enterEditText, openPdf, test } from './helpers';
import { lettersOf, startsOf, turnedCopy } from './pdfBytes';
import { scannedPage } from './scannedPage';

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
 * The foot of the page on screen, so that there is room for the tools under the text. On a slow machine (GitHub's,
 * 2026-12-31) the click that placed the text was tried again, which leaves the page half way: there is none there, and
 * they go above it, over the line before.
 */
async function toolsBelow(page: Page, first: Locator, words: string): Promise<void> {
  await page.locator('.viewer').evaluate((view) => view.scrollTo(0, view.scrollHeight));
  const text = await boxOf(block(first, words));
  await expect.poll(async () => (await tools(first).boundingBox())!.y).toBeGreaterThan(text.y + text.height);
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
  // `+ 0`: a hair to the left rounds to -0, which is no 0 to `toEqual`.
  return [Math.round(now.x - from.x) + 0, Math.round(now.y - from.y) + 0];
}

/** Press on a point, drag by so many pixels the way a hand does, let go. */
async function dragBy(page: Page, from: { x: number; y: number }, by: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 3, from.y + by.y / 3, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 8 });
  await page.mouse.up();
}

/**
 * A press as a hand makes it: down, a moment, and up, `at` a place on the
 * button in fractions of it. The test tool's own click is down and up in one
 * breath and always in the middle, and never lost what a hand did.
 */
async function handPress(page: Page, button: Locator, at = { x: 0.5, y: 0.5 }): Promise<void> {
  const box = await boxOf(button);
  await page.mouse.move(box.x + box.width * at.x, box.y + box.height * at.y);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
}

const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** The tools beside the chosen text. */
const tools = (first: Locator): Locator => first.getByRole('toolbar', { name: 'Text block' });

/** Undo and Redo, as the Edit panel has them. */
const step = (page: Page, name: 'Undo' | 'Redo'): Promise<void> =>
  page.locator('.pane-end').getByRole('button', { name, exact: true }).click();

/** Clicks a text, and waits until it can be typed in. */
async function openText(first: Locator, text: string): Promise<Locator> {
  await block(first, text).click();
  const area = first.locator('.paragraph-editor-area');
  await expect(area).toBeVisible();
  return area;
}

/** CSS px for each point of the page. */
const pointPx = async (first: Locator, pageWidth = 595.28): Promise<number> => (await boxOf(first.locator('canvas.page-canvas'))).width / pageWidth;

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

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

  test('while presenting the Delete key takes nothing from the page behind the slides', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, NAME, { x: 0.15, y: 0.95 });
    await expect(tools(first)).toBeVisible();

    await page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true }).click();
    const slides = page.getByRole('dialog', { name: 'Present mode' });
    // The slide is clicked, and the button that began it no longer has the keyboard: nothing has.
    const slide = await boxOf(slides.locator('canvas'));
    await page.mouse.click(centre(slide).x, centre(slide).y);
    for (const key of ['Backspace', 'Delete', 'Escape']) await page.keyboard.press(key);
    await expect(slides).toBeHidden();
    await expect(tools(first), 'the text is the chosen one still').toBeVisible();
    expect(await timesOnPage(first, NAME)).toBe(1);

    // And with the slides gone the key is about the text again.
    await page.keyboard.press('Delete');
    await expect.poll(() => timesOnPage(first, NAME)).toBe(0);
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

test.describe('the tools of a chosen text', () => {
  /** An empty place left of the last lines of the page, with room under it. */
  const EMPTY = { x: 0.1, y: 0.79 };

  test('Smaller and Larger change its letters one size at a time, and each press is one Undo', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', EMPTY);
    const point = await pointPx(first);
    const height = async () => Math.round(((await onPage(first, block(first, 'Sample line'))).height / point / 1.2) * 2) / 2;
    const start = await onPage(first, block(first, 'Sample line'));
    expect(await height()).toBe(14);

    // Two presses, the second before the first is on the page: both count.
    const larger = tools(first).getByRole('button', { name: 'Larger' });
    await larger.click();
    await larger.click();
    await expect.poll(height).toBe(18);
    // It grows from where its line starts, and stays chosen.
    const grown = await onPage(first, block(first, 'Sample line'));
    expect(Math.abs(grown.x - start.x)).toBeLessThan(1.5);
    expect(Math.abs(grown.y - start.y)).toBeLessThan(1.5);
    await expect(tools(first)).toBeVisible();
    await tools(first).getByRole('button', { name: 'Smaller' }).click();
    await expect.poll(height).toBe(16);

    await step(page, 'Undo');
    await expect.poll(height).toBe(18);
    await step(page, 'Undo');
    await expect.poll(height).toBe(16);
    await step(page, 'Undo');
    await expect.poll(height).toBe(14);
    await step(page, 'Redo');
    await expect.poll(height).toBe(16);
    // The next one back is the adding of the line itself.
    await step(page, 'Undo');
    await step(page, 'Undo');
    await expect(block(first, 'Sample line')).toHaveCount(0);
  });

  test('stand beside the text wherever it is, never on it and never outside the window', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const viewer = await boxOf(page.locator('.viewer'));
    // Four edges of the page, each where nothing is printed.
    for (const at of [{ x: 0.5, y: 0.012 }, { x: 0.97, y: 0.9 }, { x: 0.01, y: 0.75 }, { x: 0.6, y: 0.985 }]) {
      const text = `Edge ${Math.round(at.x * 100)}`;
      await addLine(page, first, text, at);
      await expect(tools(first)).toBeVisible();
      const [beside, words] = [(await tools(first).boundingBox())!, (await block(first, text).boundingBox())!];
      expect(overlap(beside, words), text).toBe(false);
      expect(beside.x).toBeGreaterThanOrEqual(viewer.x);
      expect(beside.y).toBeGreaterThanOrEqual(viewer.y);
      expect(beside.x + beside.width).toBeLessThanOrEqual(viewer.x + viewer.width);
      expect(beside.y + beside.height).toBeLessThanOrEqual(viewer.y + viewer.height);
    }
  });

  test('Move clicked, and not dragged, takes the text along to the next click', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', EMPTY);
    const before = await onPage(first, block(first, 'Sample line'));
    const move = centre((await tools(first).getByRole('button', { name: 'Move' }).boundingBox())!);
    await page.mouse.click(move.x, move.y);
    await page.mouse.move(move.x + 40, move.y + 20, { steps: 5 });
    await page.mouse.move(move.x + 70, move.y + 55, { steps: 5 });
    await page.mouse.click(move.x + 70, move.y + 55);
    await expect.poll(() => movedBy(first, block(first, 'Sample line'), before)).toEqual([70, 55]);
    // The click that put it down opened nothing, and one Undo takes it back.
    await expect(first.locator('.paragraph-editor-area')).toHaveCount(0);
    await step(page, 'Undo');
    await expect.poll(() => movedBy(first, block(first, 'Sample line'), before)).toEqual([0, 0]);
  });

  test('Escape in the middle of a drag puts the text back, and there is nothing to undo', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    // One of the page's own lines, so that nothing at all has been changed.
    const own = first.locator('.edit-box[aria-label*="means library"]');
    const [box, before] = [await boxOf(own), await onPage(first, own)];
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 60, { steps: 6 });
    await expect(first.locator('.edit-words')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(first.locator('.edit-words')).toHaveCount(0);
    expect(await movedBy(first, own, before)).toEqual([0, 0]);
    await expect(page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  });

  test('Undo pressed in the same breath as a drop takes the move back', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', EMPTY);
    const before = await onPage(first, block(first, 'Sample line'));
    await dragBy(page, centre(await boxOf(block(first, 'Sample line'))), { x: 80, y: 30 });
    await page.keyboard.press('ControlOrMeta+z');
    // Waited out: the move is made, and then it is taken back.
    await expect(page.locator('.pane-end').getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
    await expect.poll(() => movedBy(first, block(first, 'Sample line'), before)).toEqual([0, 0]);
    await step(page, 'Redo');
    await expect.poll(() => movedBy(first, block(first, 'Sample line'), before)).toEqual([80, 30]);
  });

  test("one of the page's own lines moves too, and the lines beside it stay", async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const own = first.locator('.edit-box[aria-label*="means library"]');
    const under = first.locator('.edit-box[aria-label*="example.sa"]');
    const [before, still] = [await onPage(first, own), await onPage(first, under)];
    await dragBy(page, { x: (await boxOf(own)).x + 60, y: centre(await boxOf(own)).y }, { x: -70, y: 215 });
    await expect.poll(() => movedBy(first, own, before)).toEqual([-70, 215]);
    expect(await movedBy(first, under, still)).toEqual([0, 0]);
    expect(await timesOnPage(first, 'means library')).toBe(1);
    const saved = await save(page);
    await page.goto('/');
    await openPdf(page, saved);
    expect(await pdfiumFinds(page, 'means library')).toHaveLength(1);
    expect(await pdfiumFinds(page, 'example.sa')).toHaveLength(1);
  });

  // Row D5: the stop at the edge of the page was exact, and the file keeps a place in shorter numbers than the
  // screen does. A line put there, or pushed on once more, came out a ten-thousandth of a point past the edge:
  // whole to look at, but a reader that leaves out what is off the page read "age" for "Page" (the second judge,
  // with poppler, 2026-12-31). Stored turned, a line stands on end: its first and last letters meet the edges.
  test('a line dragged to the edge of the page, and dragged there again, keeps every letter for every reader', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, await turnedCopy(INVOICE, 3, 'test-results/added-text-turned-source.pdf'));
    const first = await enterEditText(page);
    /** What a reader leaves out that takes only the letters on the page, which is 595.28 points long the way the lines run. */
    const leftOut = async () => (await lettersOf(await save(page))).filter(({ left, right }) => left < 0 || right > Math.fround(595.28));
    for (const [words, way] of [['الإجمالي قبل الضريبة', -1], ['شركة زود للتقنية', 1]] as const) {
      const line = first.locator(`.edit-box[aria-label*="${words}"]`);
      for (const time of ['once', 'twice']) {
        const box = await boxOf(line);
        await dragBy(page, centre(box), { x: 0, y: way * box.height * 3 });
        expect(await leftOut(), `${words}, dragged past the edge ${time}`).toEqual([]);
      }
      const [there, sheet] = [await onPage(first, line), await boxOf(first.locator('canvas.page-canvas'))];
      expect(way < 0 ? there.y : sheet.height - there.y - there.height).toBeLessThan(1);
    }
  });

  // Row D9: in a file made by Chrome the dots of a letter are drawn from a point under its line, with their ink over
  // it. At the foot of the page that point was off the page, and a reader that leaves out what starts there (poppler)
  // read the words without most of their dotted letters. The same for a shadda in a file made on a Mac.
  for (const [file, words] of [
    ['chrome-notonaskh-justified-3pages.pdf', 'المزامنة السحابية'],
    ['coretext-geezapro-paragraphs.pdf', 'الفصل الثاني'],
  ] as const) {
    test(`an Arabic text taken to the foot of the page keeps the dots and marks of its letters for every reader: ${file}`, async ({ page, stayLocal: _stayLocal }) => {
      await page.goto('/');
      await openPdf(page, corpus(`generated/${file}`));
      const first = await enterEditText(page);
      const line = first.locator(`.edit-box[aria-label*="${words}"]`);
      await line.focus();
      await tools(first).getByRole('button', { name: 'Move' }).focus();
      for (let press = 0; press < 80; press += 1) await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Enter');
      const [there, sheet] = [await onPage(first, line), await boxOf(first.locator('canvas.page-canvas'))];
      // It went as far as it can: what is left is less than its letters are large.
      expect(sheet.height - there.y - there.height).toBeLessThan(16);
      const starts = await startsOf(await save(page));
      expect(starts.length).toBeGreaterThan(100);
      expect(starts.filter(({ y }) => y < 0)).toEqual([]);
    });
  }

  // The same rounding: at the edge there was often a hundred-thousandth of a point left to go, so that each push
  // against it was a change to the file that nobody can see, and one more Undo that seemed to do nothing.
  test('a line pushed on against the edge of the page is not changed again: one Undo brings it back', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, await turnedCopy(INVOICE, 3, 'test-results/added-text-turned-source.pdf'));
    const first = await enterEditText(page);
    const line = first.locator('.edit-box[aria-label*="شركة زود للتقنية"]');
    const before = await onPage(first, line);
    for (let push = 0; push < 2; push += 1) await dragBy(page, centre(await boxOf(line)), { x: 0, y: -before.height });
    await tools(first).getByRole('button', { name: 'Move' }).focus();
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    expect((await onPage(first, line)).y).toBeLessThan(1);
    await step(page, 'Undo');
    await expect.poll(() => movedBy(first, line, before)).toEqual([0, 0]);
    await expect(page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  });

  // A press moves the keyboard to the button pressed, and what was said about the keys of Move goes: the tools,
  // smaller by that line, moved from under the pointer before the button came up. The press was lost, and the
  // click that came of it, on the page, let go of the text (2026-12-31).
  test('hold still under a press, wherever on a button it is, and beside words of either language', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const [size, said] = [first.locator('.block-tools-size'), first.locator('.block-tools-note')];
    for (const { words, at } of [
      { words: 'Sample line', at: EMPTY },
      { words: 'سطر للتجربة', at: { x: 0.35, y: 0.9 } },
    ]) {
      await addLine(page, first, words, at);
      await expect(size).toHaveText('14');
      const point = await pointPx(first);
      const drawn = async () => Math.round((await onPage(first, block(first, words))).height / point / 1.2);
      for (const [n, spot] of [{ x: 0.5, y: 0.08 }, { x: 0.5, y: 0.92 }, { x: 0.08, y: 0.5 }, { x: 0.92, y: 0.5 }].entries()) {
        // The keyboard is on Move, and under the tools is what its keys do.
        if (n > 0) await page.keyboard.press('Home');
        await expect(said).toBeVisible();
        await handPress(page, tools(first).getByRole('button', { name: 'Larger' }), spot);
        await expect(size).toHaveText(String(16 + n * 2));
        // On the page as well, before the next one is aimed: below a text, its tools go down with it as it grows.
        await expect.poll(drawn).toBe(16 + n * 2);
      }
      await page.keyboard.press('Home');
      await expect(said).toBeVisible();
      await handPress(page, tools(first).getByRole('button', { name: 'Delete text' }), { x: 0.9, y: 0.1 });
      await expect(block(first, words)).toHaveCount(0);
    }
  });

  // Seen once in a full run, on a busy computer (2027-01-01): a text was added right after another was deleted, and
  // when the file was without the deleted one the new one lost the keyboard, so the arrows did not move it.
  test('have the keyboard once a text is added, also while the one deleted before it is still being taken out', async ({ page, stayLocal: _stayLocal }) => {
    // All that is asked of the engine reaches it late, in its order.
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage as (this: Worker, ...sent: unknown[]) => void;
      Worker.prototype.postMessage = function (this: Worker, ...sent: unknown[]) {
        const lag = (window as unknown as { lag?: number }).lag ?? 0;
        if (lag > 0) setTimeout(() => post.apply(this, sent), lag);
        else post.apply(this, sent);
      } as typeof Worker.prototype.postMessage;
    });
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const said = first.locator('.block-tools-note');
    await addLine(page, first, 'Sample line', EMPTY);
    await expect(said).toBeVisible();
    for (const lag of [150, 400, 800]) {
      await page.evaluate((ms) => ((window as unknown as { lag: number }).lag = ms), lag);
      await page.keyboard.press('Delete');
      await addLine(page, first, `Line ${lag}`, { x: 0.35, y: 0.9 });
      await expect(said, `${lag} ms late`).toBeVisible();
    }
  });

  test('stay under the pointer for the next press while the text grows, and come beside it again once the pointer goes', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    // A line close above it: the tools are below, where the text grows to.
    await addLine(page, first, 'Received by', { x: 0.1, y: 0.76 });
    await addLine(page, first, 'Sample line', EMPTY);
    await toolsBelow(page, first, 'Sample line');
    const spot = centre(await boxOf(tools(first).getByRole('button', { name: 'Larger' })));
    await page.mouse.move(spot.x, spot.y);
    for (let press = 0; press < 7; press += 1) {
      await page.mouse.down();
      await page.waitForTimeout(60);
      await page.mouse.up();
      await page.waitForTimeout(60);
    }
    await expect(first.locator('.block-tools-size')).toHaveText('28');
    await expect(first.locator('.paragraph-editor-area')).toHaveCount(0);
    await page.mouse.move(spot.x + 300, spot.y + 40, { steps: 3 });
    await expect.poll(async () => overlap((await tools(first).boundingBox())!, await boxOf(block(first, 'Sample line')))).toBe(false);
  });

  test('leave the line above free, to be clicked next', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Received by', { x: 0.1, y: 0.76 });
    await addLine(page, first, 'Sample line', EMPTY);
    await toolsBelow(page, first, 'Sample line');
    const above = centre(await boxOf(block(first, 'Received by')));
    await page.mouse.click(above.x, above.y);
    await expect(first.locator('.paragraph-editor-area')).toHaveValue('Received by');
  });

  test('a press that slides off them does nothing, and lets go of nothing', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', EMPTY);
    const spot = centre(await boxOf(tools(first).getByRole('button', { name: 'Larger' })));
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.move(spot.x + 90, spot.y + 130, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    await expect(first.locator('.block-tools-size')).toHaveText('14');
    await expect(tools(first)).toBeVisible();
  });
});

test.describe('typing on the page', () => {
  test('Shift+Enter starts a line, a click anywhere else puts the text on the page, and it stays chosen', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    // Something close under them: new words are as large as they were asked to be, whatever is there.
    await addLine(page, first, 'Received by', { x: 0.1, y: 0.82 });
    await page.getByRole('button', { name: 'Add text' }).click();
    const target = first.locator('.edit-place-target');
    const sheet = await boxOf(target);
    await target.click({ position: { x: sheet.width * 0.1, y: sheet.height * 0.79 } });
    await page.keyboard.type('Delivered to');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('the main store');
    const typed = (await first.locator('.typing-words').boundingBox())!;
    await page.mouse.click(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.9);

    const added = block(first, 'Delivered to the main store');
    await expect(added).toHaveCount(1);
    await expect(tools(first)).toBeVisible();
    // Drawn where it was typed, in letters of the same size.
    const drawn = (await added.boundingBox())!;
    expect(Math.abs(drawn.x - typed.x)).toBeLessThan(2);
    expect(Math.abs(drawn.height - typed.height)).toBeLessThan(2);
    expect(Math.abs(drawn.width - typed.width)).toBeLessThan(4);
    // Two lines, one block, one Undo.
    await step(page, 'Undo');
    await expect(added).toHaveCount(0);
    await expect(first.locator('.text-layer')).not.toContainText('Delivered to');
  });

  test('the handle on the end edge makes the lines shorter, and they wrap on the page as they did in the box', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const words = 'one two three four five six';
    await addLine(page, first, words, { x: 0.1, y: 0.79 });
    const before = await onPage(first, block(first, words));
    const point = await pointPx(first);
    await openText(first, words);
    const handle = first.getByRole('slider', { name: 'Width of the lines' });
    const grip = centre((await handle.boundingBox())!);
    await dragBy(page, grip, { x: -before.width * 0.55, y: 3 });
    const typed = (await first.locator('.typing-words').boundingBox())!;
    const lines = Math.round(typed.height / (14 * 1.2 * point));
    expect(lines).toBeGreaterThan(1);
    // Nothing is changed on the page until it is applied.
    await expect(page.locator('.pane-end').getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
    await first.locator('.paragraph-editor').getByRole('button', { name: 'Apply' }).click();

    const after = async () => {
      const box = await onPage(first, block(first, words));
      return [Math.round(box.height / (14 * 1.2 * point)), box.width < before.width * 0.6];
    };
    await expect.poll(after).toEqual([lines, true]);
    await expect(page.getByText('made smaller')).toHaveCount(0);
    // Opened again, it is as narrow as it was left.
    await openText(first, words);
    expect(Math.abs((await first.locator('.typing-words').boundingBox())!.height - typed.height)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await step(page, 'Undo');
    await expect.poll(after).toEqual([1, false]);
  });

  test('at every width the words break in the box where they will on the page', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const words = 'one two three four five six';
    await addLine(page, first, words, { x: 0.1, y: 0.79 });
    const height = (await onPage(first, block(first, words))).height;
    await openText(first, words);
    const handle = first.getByRole('slider', { name: 'Width of the lines' });
    await handle.focus();
    // A point at a time through every width at which a word goes to the next line. The area that is typed in
    // was two px wider than the words that are measured, and showed a word on the line it was about to leave.
    const lines = () =>
      first.locator('.typing-box').evaluate((box) => {
        const [mirror, area] = [box.querySelector<HTMLElement>('.typing-words')!, box.querySelector<HTMLTextAreaElement>('.typing-area')!];
        const each = parseFloat(getComputedStyle(box).lineHeight);
        const pads = parseFloat(getComputedStyle(area).paddingTop) + parseFloat(getComputedStyle(area).paddingBottom);
        area.style.blockSize = '0';
        const typed = area.scrollHeight - pads;
        area.style.blockSize = '';
        return [Math.round(mirror.offsetHeight / each), Math.round(typed / each)];
      });
    const wide = async () => Number(await handle.getAttribute('aria-valuenow'));
    const [seen, before] = [new Set<number>(), await wide()];
    for (let press = 0; press < 110; press += 1) {
      const [measured, typed] = await lines();
      expect(typed, `after ${press} presses`).toBe(measured);
      seen.add(measured!);
      await page.keyboard.press('ArrowLeft');
    }
    expect([...seen]).toEqual([1, 2, 3, 4]);
    // Each press is a point; the first is from the words themselves, which are a part of one narrower or wider.
    expect(Math.abs(before - (await wide()) - 110)).toBeLessThanOrEqual(1);
    // And so they are once they are on the page.
    await first.locator('.paragraph-editor').getByRole('button', { name: 'Apply' }).click();
    const again = async () => Number(((await onPage(first, block(first, words))).height / height).toFixed(1));
    await expect.poll(again).toBe(4);
    await openText(first, words);
    expect(await lines()).toEqual([4, 4]);
  });

  test('a longer correction runs on beside the line at its own size, and Mod+S while it is typed saves it', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.1, y: 0.79 });
    const before = await onPage(first, block(first, 'Sample line'));
    const area = await openText(first, 'Sample line');
    await caretToEnd(area);
    await page.keyboard.type(' with rather more in it');
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('ControlOrMeta+s')]);
    const longer = block(first, 'Sample line with rather more in it');
    await expect(longer).toHaveCount(1);
    const after = await onPage(first, longer);
    expect(Math.abs(after.height - before.height)).toBeLessThan(1.5);
    expect(after.width).toBeGreaterThan(before.width * 2);
    await expect(page.getByText('made smaller')).toHaveCount(0);
    const saved = `test-results/added-text-${Date.now()}-${download.suggestedFilename()}`;
    await download.saveAs(saved);
    await page.goto('/');
    await openPdf(page, saved);
    expect(await pdfiumFinds(page, 'with rather more in it')).toHaveLength(1);
  });

  test('a long new line starts where the page was clicked, and wraps at the edge of the page', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await page.getByRole('button', { name: 'Add text' }).click();
    const target = first.locator('.edit-place-target');
    const sheet = await boxOf(target);
    // Past the middle: the whole of it has no room to the right of the click.
    await target.click({ position: { x: sheet.width * 0.55, y: sheet.height * 0.79 } });
    const words = 'the goods were counted twice at the gate and both counts agree with this list';
    await page.keyboard.type(words);
    const typed = (await first.locator('.typing-words').boundingBox())!;
    expect(Math.abs(typed.x - sheet.x - sheet.width * 0.55)).toBeLessThan(1.5);
    await page.keyboard.press('Enter');

    const added = block(first, words);
    await expect(added).toHaveCount(1);
    const drawn = await onPage(first, added);
    const point = await pointPx(first);
    expect(Math.abs(drawn.x - sheet.width * 0.55)).toBeLessThan(1.5);
    expect(drawn.x + drawn.width).toBeLessThanOrEqual(sheet.width - 3 * point);
    // More than one line of them, each as high as a line of 14 points.
    const lines = drawn.height / (14 * 1.2 * point);
    expect(lines).toBeGreaterThan(1.9);
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.1);
  });

  test('a number alone stands as the text nearest to it: beside Arabic it ends at the click, beside Latin it starts there', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const sheet = (await first.locator('canvas.page-canvas').boundingBox())!;
    const [phone, date] = ['+966 50 123 4567', '2026-12-31'];
    const input = page.getByRole('textbox', { name: 'New text' });

    // The page's last lines are Arabic.
    await page.getByRole('button', { name: 'Add text' }).click();
    await first.locator('.edit-place-target').click({ position: { x: sheet.width * 0.6, y: sheet.height * 0.8 } });
    await input.fill(phone);
    const typed = (await input.boundingBox())!;
    expect(Math.abs(typed.x + typed.width - sheet.x - sheet.width * 0.6), 'while it is typed').toBeLessThan(8);
    await input.press('Enter');
    const stands = await onPage(first, block(first, phone));
    expect(Math.abs(stands.x + stands.width - sheet.width * 0.6), 'on the page').toBeLessThan(4);

    await addLine(page, first, 'Sample line', { x: 0.2, y: 0.9 });
    await addLine(page, first, date, { x: 0.2, y: 0.94 });
    const latin = await onPage(first, block(first, date));
    expect(Math.abs(latin.x - sheet.width * 0.2), 'beside Latin words').toBeLessThan(4);
  });

  test('a narrow text at the foot of the page takes a longer correction in letters of the same size', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const words = 'one two three four five six';
    // Its last lines will stand in the page's bottom margin, with nothing printed there.
    await addLine(page, first, words, { x: 0.1, y: 0.86 });
    const line = await onPage(first, block(first, words));
    await openText(first, words);
    await dragBy(page, centre((await first.getByRole('slider', { name: 'Width of the lines' }).boundingBox())!), { x: -line.width * 0.55, y: 0 });
    const apply = first.locator('.paragraph-editor').getByRole('button', { name: 'Apply' });
    await apply.click();
    /** How high a text is, in lines of the size it was typed in: not a whole number of them when its letters are smaller. */
    const linesOf = async (text: string) => Number(((await onPage(first, block(first, text))).height / line.height).toFixed(1));
    await expect.poll(() => linesOf(words)).toBe(3);

    const area = await openText(first, words);
    await caretToEnd(area);
    await page.keyboard.type(' seven eight nine ten');
    const typed = (await first.locator('.typing-words').boundingBox())!;
    await apply.click();
    const longer = `${words} seven eight nine ten`;
    await expect.poll(() => linesOf(longer)).toBe(Number((typed.height / line.height).toFixed(1)));
    expect(await linesOf(longer)).toBeGreaterThan(3);
    await expect(page.getByText('made smaller')).toHaveCount(0);
  });

  test('Add text pressed while a text is open makes that change first, and then asks where', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.1, y: 0.79 });
    const area = await openText(first, 'Sample line');
    await area.fill('Sample line two');
    await addLine(page, first, 'Another', { x: 0.1, y: 0.84 });
    await expect(block(first, 'Sample line two')).toHaveCount(1);
    await expect(block(first, 'Another')).toHaveCount(1);
  });
});

test.describe('a text that is taken up again', () => {
  /**
   * The next time `text` is shown in a new place it is pressed at once, and dragged on by (40, -24): in the same breath,
   * or `after` a few turns of the browser's own queue, in each of which the app may be half way.
   */
  const pressedAtOnce = (text: Locator, after: number): Promise<void> =>
    text.evaluate((box: HTMLElement, after) => {
      const place = () => `${box.style.insetInlineStart} ${box.style.insetBlockStart}`;
      const was = place();
      const press = () => {
        const at = box.getBoundingClientRect();
        const [x, y] = [at.left + at.width / 2, at.top + at.height / 2];
        const mouse = (type: string, dx: number, dy: number, buttons: number) =>
          box.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x + dx, clientY: y + dy }),
          );
        mouse('pointerdown', 0, 0, 1);
        mouse('pointermove', 20, -12, 1);
        setTimeout(() => {
          mouse('pointermove', 40, -24, 1);
          mouse('pointerup', 40, -24, 0);
        }, 200);
      };
      const turns = (left: number) => {
        if (left === 0) return press();
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => turns(left - 1);
        port2.postMessage(null);
      };
      new MutationObserver((_, watching) => {
        if (place() === was) return;
        watching.disconnect();
        turns(after);
      }).observe(box, { attributes: true, attributeFilter: ['style'] });
    }, after);

  test('at the very moment the page has caught up with it, it goes with the hand', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.2, y: 0.79 });
    const text = block(first, 'Sample line');
    const before = await onPage(first, text);
    // A hand is that quick by chance only (a judge saw a drag do nothing now and then, 2026-12-31). Here it always is.
    let moves = 0;
    for (const after of [0, 1, 2, 3, 4, 6]) {
      await pressedAtOnce(text, after);
      await dragBy(page, centre(await boxOf(text)), { x: 30, y: -20 });
      moves += 1;
      await expect.poll(() => movedBy(first, text, before), `pressed ${after} turns later`).toEqual([70 * moves, -44 * moves]);
      await expect(first.locator('.edit-words')).toHaveCount(0);
    }
    // Each time two moves for the hand, and two for Undo.
    await step(page, 'Undo');
    await expect.poll(() => movedBy(first, text, before)).toEqual([70 * moves - 40, -44 * moves + 24]);
    await step(page, 'Undo');
    await expect.poll(() => movedBy(first, text, before)).toEqual([70 * (moves - 1), -44 * (moves - 1)]);
  });

  test('held while the page catches up with where it was put before, its outline stays round it', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.2, y: 0.79 });
    const text = block(first, 'Sample line');
    const listed = () => text.evaluate((box: HTMLElement) => box.style.insetInlineStart);
    const was = await listed();
    await dragBy(page, centre(await boxOf(text)), { x: 60, y: -40 });
    // Taken up again at once, and held where it is until the page has it where the first move put it.
    const from = centre((await text.boundingBox())!);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 50, from.y - 60, { steps: 5 });
    await expect.poll(listed).not.toBe(was);
    const held = centre((await text.boundingBox())!);
    expect(Math.abs(held.x - from.x - 50)).toBeLessThan(2);
    expect(Math.abs(held.y - from.y + 60)).toBeLessThan(2);
    await page.mouse.up();
    await expect(first.locator('.edit-words')).toHaveCount(0);
    const landed = centre((await text.boundingBox())!);
    expect(Math.abs(landed.x - from.x - 50)).toBeLessThan(2);
    expect(Math.abs(landed.y - from.y + 60)).toBeLessThan(2);
  });

  /**
   * Dragged by `by`, and pressed again at once where it was let go; the hand stays still until the page has caught up,
   * and only then goes on by `on`. Answers how far its outline is from the hand before it is let go.
   *
   * It is brought to the middle of the view first. Near the edge of the view the page comes along under the hand, as it
   * should, and the text lands that much further on it: on a busy machine the click that placed it is tried again,
   * which leaves the page half way down and the text close to the top (4 of 42 runs of a judge's, 2027-01-01).
   */
  const pressedTooSoon = (text: Locator, by: [number, number], on: [number, number]): Promise<[number, number]> =>
    text.evaluate(
      async (box: HTMLElement, { by, on }) => {
        const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        box.scrollIntoView({ block: 'center' });
        await drawn();
        const middle = () => {
          const at = box.getBoundingClientRect();
          return [at.left + at.width / 2, at.top + at.height / 2] as const;
        };
        const [x, y] = middle();
        const mouse = (type: string, dx: number, dy: number, buttons: number) =>
          box.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x + dx, clientY: y + dy }),
          );
        const drag = async (from: [number, number], by: [number, number]) => {
          for (const part of [0.3, 0.6, 1]) {
            mouse('pointermove', from[0] + by[0] * part, from[1] + by[1] * part, 1);
            await drawn();
          }
        };
        mouse('pointerdown', 0, 0, 1);
        await drag([0, 0], by);
        mouse('pointerup', ...by, 0);
        await new Promise((done) => setTimeout(done));
        if (!document.querySelector('.edit-words')) throw new Error('the page has caught up already');
        mouse('pointerdown', ...by, 1);
        while (document.querySelector('.edit-words')) await drawn();
        await drag(by, on);
        const held = middle();
        mouse('pointerup', by[0] + on[0], by[1] + on[1], 0);
        return [held[0] - x - by[0] - on[0], held[1] - y - by[1] - on[1]] as [number, number];
      },
      { by, on },
    );

  test('pressed before the page has caught up and dragged after it has, it sets out from where it is and stops at the edge', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.2, y: 0.3 });
    const text = block(first, 'Sample line');
    const before = await onPage(first, text);

    const off = await pressedTooSoon(text, [60, -40], [50, 30]);
    expect(Math.hypot(...off), 'its outline is in the hand').toBeLessThan(2);
    await expect.poll(() => movedBy(first, text, before)).toEqual([110, -10]);
    await expect(first.locator('.edit-words')).toHaveCount(0);

    // Further up than the page goes: it could go past the edge by as much as the first drag had moved it (row D8).
    await pressedTooSoon(text, [0, -50], [0, -2000]);
    const top = Math.round(before.y);
    await expect.poll(() => movedBy(first, text, before)).toEqual([110, -top]);
    await expect(first.locator('.edit-words')).toHaveCount(0);
    for (const place of [[110, -60], [110, -10], [60, -40], [0, 0]]) {
      await step(page, 'Undo');
      await expect.poll(() => movedBy(first, text, before)).toEqual(place);
    }
  });
});

test.describe('on a zoomed and scrolled page at 200% scaling', () => {
  test.use({ deviceScaleFactor: 2 });

  test('a text lands where it is let go, and the page comes along when it is taken to the edge of the view', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    const zoomIn = page.getByRole('toolbar').getByRole('button', { name: 'Zoom in' });
    for (let press = 0; press < 3; press += 1) await zoomIn.click();
    await addLine(page, first, 'Sample line', { x: 0.12, y: 0.8 });
    const before = await onPage(first, block(first, 'Sample line'));
    expect((await boxOf(first.locator('canvas.page-canvas'))).width).toBeGreaterThan(1000);
    await dragBy(page, centre(await boxOf(block(first, 'Sample line'))), { x: 63, y: -37 });
    await expect.poll(() => movedBy(first, block(first, 'Sample line'), before)).toEqual([63, -37]);

    // To the top edge of the view and held there: the page is pulled down under it.
    const [from, view] = [centre(await boxOf(block(first, 'Sample line'))), await boxOf(page.locator('.viewer'))];
    const scrolled = () => page.locator('.viewer').evaluate((node) => node.scrollTop);
    const start = await scrolled();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, view.y + 12, { steps: 12 });
    await expect.poll(scrolled).toBeLessThan(start - 250);
    await page.mouse.move(from.x + 10, view.y + 200, { steps: 6 });
    await page.mouse.up();
    // It is under the pointer that let it go, wherever the page has gone.
    await expect(first.locator('.edit-words')).toHaveCount(0);
    const landed = centre((await block(first, 'Sample line').boundingBox())!);
    expect(Math.abs(landed.x - from.x - 10)).toBeLessThan(2);
    expect(Math.abs(landed.y - view.y - 200)).toBeLessThan(2);
  });
});

test.describe('in the Arabic interface', () => {
  test('the tools are in Arabic, the arrows go the way they point, and a drag goes where the hand does', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    await page.getByRole('button', { name: 'إضافة نص' }).click();
    const target = first.locator('.edit-place-target');
    const sheet = await boxOf(target);
    await target.click({ position: { x: sheet.width * 0.4, y: sheet.height * 0.8 } });
    await page.getByRole('textbox', { name: 'نص جديد' }).fill('نص للتجربة');
    await page.keyboard.press('Enter');
    const line = first.locator('.edit-box[aria-label$=": نص للتجربة"]');
    await expect(line).toHaveCount(1);
    const row = first.getByRole('toolbar', { name: 'مربع النص' });
    await expect(row).toBeVisible();
    const before = await onPage(first, line);
    const point = await pointPx(first);

    await row.getByRole('button', { name: 'تحريك' }).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const points = async () => {
      const now = await onPage(first, line);
      return [Math.round((now.x - before.x) / point), Math.round((now.y - before.y) / point)];
    };
    await expect.poll(points).toEqual([11, 1]);

    const put = await onPage(first, line);
    await dragBy(page, centre(await boxOf(line)), { x: -40, y: 25 });
    await expect.poll(() => movedBy(first, line, put)).toEqual([-40, 25]);

    // Opened, its lines end on the left: the handle is there, and pulled to the left the words run further.
    await line.click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    const [grip, words] = [centre((await first.getByRole('slider', { name: 'عرض السطور' }).boundingBox())!), (await first.locator('.typing-words').boundingBox())!];
    expect(Math.abs(grip.x - words.x)).toBeLessThan(12);
    await page.keyboard.press('Escape');
    await expect(area).toHaveCount(0);
    await row.getByRole('button', { name: 'حذف النص' }).click();
    await expect(line).toHaveCount(0);
  });

  test('the tools hold still under a press beside Latin words as well', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    await page.getByRole('button', { name: 'إضافة نص' }).click();
    const target = first.locator('.edit-place-target');
    const sheet = await boxOf(target);
    await target.click({ position: { x: sheet.width * 0.1, y: sheet.height * 0.79 } });
    await page.getByRole('textbox', { name: 'نص جديد' }).fill('Sample line');
    await page.keyboard.press('Enter');
    const row = first.getByRole('toolbar', { name: 'مربع النص' });
    await expect(first.locator('.block-tools-note')).toBeVisible();
    await handPress(page, row.getByRole('button', { name: 'تكبير النص' }), { x: 0.1, y: 0.1 });
    await expect(first.locator('.block-tools-size')).toHaveText('16');
    await page.keyboard.press('Home');
    await expect(first.locator('.block-tools-note')).toBeVisible();
    await handPress(page, row.getByRole('button', { name: 'حذف النص' }), { x: 0.9, y: 0.9 });
    await expect(block(first, 'Sample line')).toHaveCount(0);
  });
});

test.describe("the words of a scan's picture", () => {
  const WORDS = 'Order form';

  /** How dark the picture is where its words are: 0 for bare paper. */
  const darkAt = (first: Locator): Promise<number> =>
    first.locator('canvas.page-canvas').evaluate((node) => {
      const canvas = node as HTMLCanvasElement;
      const [w, h] = [canvas.width, canvas.height];
      const { data } = canvas.getContext('2d')!.getImageData((w * 25) / 150, (h * 40) / 200, (w * 33) / 150, (h * 4) / 200);
      let dark = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at]! < 128) dark += 1;
      return Math.round((dark / (data.length / 4)) * 100);
    });

  test('are not said to move, and say why; they can be deleted, and Undo brings them back', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await page.locator('input[type="file"]').setInputFiles({ name: 'order-form.pdf', mimeType: 'application/pdf', buffer: scannedPage(WORDS) });
    await expect(page.getByRole('toolbar').getByRole('button', { name: 'Save' })).toBeEnabled();
    const first = await enterEditText(page);
    const words = block(first, WORDS);
    const before = await onPage(first, words);
    expect(await darkAt(first)).toBeGreaterThan(80);

    // Dragged all the same, nothing is carried, opened or changed: their tools come, and say why.
    await dragBy(page, centre(await boxOf(words)), { x: 70, y: 40 });
    const why = first.getByText('part of a scanned picture');
    await expect(why).toBeVisible();
    await expect(first.locator('.edit-words')).toHaveCount(0);
    await expect(first.locator('.paragraph-editor-area')).toHaveCount(0);
    expect(await movedBy(first, words, before)).toEqual([0, 0]);
    await expect(page.locator('.pane-end').getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

    // The same for someone who reaches them with the keyboard.
    await page.keyboard.press('Escape');
    await expect(tools(first)).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(words).toBeFocused();
    const move = tools(first).getByRole('button', { name: 'Move' });
    await expect(move).toHaveAttribute('aria-disabled', 'true');
    await expect(tools(first).getByRole('button', { name: 'Larger' })).toHaveAttribute('aria-disabled', 'true');
    await expect(why).toBeVisible();
    await move.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await movedBy(first, words, before)).toEqual([0, 0]);

    await tools(first).getByRole('button', { name: 'Delete text' }).click();
    await expect(words).toHaveCount(0);
    // Gone for the eye as well: the bars in the picture are covered.
    await expect.poll(() => darkAt(first)).toBe(0);
    await step(page, 'Undo');
    await expect(words).toHaveCount(1);
    await expect.poll(() => darkAt(first)).toBeGreaterThan(80);
  });
});

test.describe('under a finger', () => {
  test.use({ hasTouch: true });

  test('the chosen text goes with it at once, any other once it is held, and a swipe scrolls the page', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, INVOICE);
    const first = await enterEditText(page);
    await addLine(page, first, 'Sample line', { x: 0.15, y: 0.8 });
    const finger = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) =>
      finger.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
    const swipe = async (from: { x: number; y: number }, by: { x: number; y: number }, holdMs = 0) => {
      await touch('touchStart', from);
      if (holdMs > 0) await page.waitForTimeout(holdMs);
      for (let n = 1; n <= 8; n += 1) await touch('touchMove', { x: from.x + (by.x * n) / 8, y: from.y + (by.y * n) / 8 });
      await touch('touchEnd');
    };

    const added = block(first, 'Sample line');
    const before = await onPage(first, added);
    await swipe(centre(await boxOf(added)), { x: 40, y: -48 });
    await expect.poll(() => movedBy(first, added, before)).toEqual([40, -48]);

    // A text that is not chosen: a swipe over it is a swipe over the page. Its far end, where the other's tools are not.
    const own = first.locator('.edit-box[aria-label*="means library"]');
    const place = await onPage(first, own);
    const scrolled = () => page.locator('.viewer').evaluate((node) => node.scrollTop);
    const farEnd = (box: Box) => ({ x: box.x + box.width - 60, y: box.y + box.height / 2 });
    const start = await scrolled();
    await swipe(farEnd(await boxOf(own)), { x: 0, y: 140 });
    await expect.poll(scrolled).toBeLessThan(start - 60);
    // The page goes on by itself for a moment after a swipe. The text's place on it is two readings, page and
    // text, so it is taken once the page stands still: in between, the page's own glide looked like a move.
    let was = -1;
    while (was !== (was = await scrolled())) await page.waitForTimeout(150);
    expect(await movedBy(first, own, place)).toEqual([0, 0]);
    // Held first, it is taken up.
    await swipe(farEnd(await boxOf(own)), { x: -50, y: -90 }, 700);
    await expect.poll(() => movedBy(first, own, place)).toEqual([-50, -90]);
  });
});
