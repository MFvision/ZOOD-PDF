import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { bigPdf, readSaved } from './bigFile';
import { test } from './helpers';
import { core } from './pdfBytes';
import { openQuick } from './quickWindow';
import type { QuickSetup } from './quickWindow';

/**
 * The scissors on the quick tools ring (the owner, 2026-12-31): "when you
 * click on the scissors to cut things out, it does not open the document for
 * you to cut it. It opens a pop-up, but it's not as just selecting."
 *
 * Its window asked for page numbers to be typed beside at most twelve small
 * pictures; a click on a picture did nothing, and with nothing typed the
 * button wrote the whole file again. Here the pages are the choice: every
 * one is shown and picked by pointing at it, the typed list says the same
 * thing in words, the button says what will happen, and the file that comes
 * out is opened and read page by page.
 *
 * Every made-up page is headed "Sheet N" (`bigFile.ts`), so a page's text
 * says which one it is. What is proven here is the window in a browser on
 * the app's own engine (`quickWindow.ts`); the ring and the window's frame
 * exist only in the desktop app.
 */

test.use({ viewport: { width: 920, height: 720 } });

const report = (pages: number) => [{ name: 'report.pdf', bytes: bigPdf(pages) }];

const pages = (page: Page): Locator => page.getByRole('listbox');
const one = (page: Page, number: number): Locator => page.getByRole('option', { name: `Page ${number}`, exact: true });
const typed = (page: Page): Locator => page.getByRole('textbox', { name: 'Page numbers' });
const extract = (page: Page): Locator => page.getByRole('button', { name: /^Extract/ });
/** What the window says while nothing is chosen, and its button waits. */
const HINT = 'Click the pages you want, or press and sweep across them.';

/** The chosen pages that are on screen, by number. */
const chosen = (page: Page): Promise<number[]> =>
  page.locator('[role="option"][aria-selected="true"]').evaluateAll((found) => found.map((option) => Number(option.getAttribute('aria-posinset'))).sort((a, b) => a - b));

/** The window open on `setup`, with its pages there to pick. */
async function open(page: Page, setup: QuickSetup) {
  const quick = await openQuick(page, setup);
  await expect(pages(page)).toBeVisible();
  // In the list itself: a paper size beside it is an option too.
  await expect(pages(page).getByRole('option').first()).toBeVisible();
  return quick;
}

const middle = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Which made-up pages a file holds, in its own order, by their headings. */
const sheets = async (bytes: Buffer) => (await readSaved(bytes)).text.map((text) => Number(/Sheet (\d+)/.exec(text)?.[1]));

test.describe('Extract pages, the scissors', () => {
  test('a click chooses a page, a click again leaves it out, and the button says how many', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(8) });
    await expect(pages(page)).toHaveAttribute('aria-multiselectable', 'true');
    await expect(one(page, 8)).toBeVisible();
    await expect(one(page, 1)).toHaveAttribute('aria-setsize', '8');

    // Nothing is chosen for the person: the button waits, and the window says what to do.
    expect(await chosen(page)).toEqual([]);
    await expect(extract(page)).toBeDisabled();
    await expect(extract(page)).toHaveAccessibleDescription(HINT);
    await expect(page.getByText(HINT)).toBeVisible();

    await one(page, 2).click();
    await expect(one(page, 2)).toHaveAttribute('aria-selected', 'true');
    await expect(extract(page)).toHaveText('Extract 1 page');
    await expect(extract(page)).toBeEnabled();
    await expect(page.getByText(HINT)).toHaveCount(0);
    await one(page, 5).click();
    await expect(extract(page)).toHaveText('Extract 2 pages');
    await expect(page.getByRole('status')).toHaveText('2 of 8 chosen');
    await one(page, 2).click();
    await expect(one(page, 2)).toHaveAttribute('aria-selected', 'false');
    await expect(extract(page)).toHaveText('Extract 1 page');
    expect(await chosen(page)).toEqual([5]);
  });

  test('the line that says what is chosen and the way to choose many stand above the pages, and nothing covers a page', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(40) });
    await one(page, 1).click();
    const [said, many, list, button] = await Promise.all(
      [page.getByRole('status'), page.getByRole('group', { name: 'Choose pages' }), pages(page), extract(page)].map(async (part) => (await part.boundingBox())!),
    );
    expect(said!.y + said!.height).toBeLessThanOrEqual(list!.y);
    expect(many!.y + many!.height).toBeLessThanOrEqual(list!.y);
    expect(button!.y).toBeGreaterThanOrEqual(list!.y + list!.height);
    // It did once: a style of the same name in one of the looks set the line afloat over the last row.
    const covered = await pages(page).evaluate((element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const places = [0.05, 0.25, 0.5, 0.75, 0.95].flatMap((x) => [0.03, 0.5, 0.9, 0.97].map((y) => [left + (right - left) * x, top + (bottom - top) * y] as const));
      return places.filter(([x, y]) => !element.contains(document.elementFromPoint(x, y))).length;
    });
    expect(covered, 'places in the list with something else over them').toBe(0);
  });

  test('a chosen page is marked by more than a colour: a tick and a frame of its own', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(8) });
    const look = (number: number) =>
      one(page, number).evaluate((option) => {
        const sheet = option.querySelector('.page-pick-sheet')!;
        const tick = option.querySelector('.page-pick-tick svg');
        return { shadow: getComputedStyle(sheet).boxShadow, tick: tick ? getComputedStyle(tick).opacity : null };
      });
    const before = await look(3);
    expect(before.tick === null || Number(before.tick) === 0, 'no tick before it is chosen').toBe(true);
    await one(page, 3).click();
    await page.mouse.move(2, 2);
    await expect.poll(async () => Number((await look(3)).tick)).toBe(1);
    expect((await look(3)).shadow).not.toBe(before.shadow);
  });

  test('Shift-click takes the stretch, and a second Shift-click moves its end', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(8) });
    await one(page, 2).click();
    await one(page, 6).click({ modifiers: ['Shift'] });
    expect(await chosen(page)).toEqual([2, 3, 4, 5, 6]);
    await expect(typed(page)).toHaveValue('2-6');
    await one(page, 4).click({ modifiers: ['Shift'] });
    expect(await chosen(page)).toEqual([2, 3, 4]);
    // Backwards from the same page too.
    await one(page, 1).click({ modifiers: ['Shift'] });
    expect(await chosen(page)).toEqual([1, 2]);
    await expect(extract(page)).toHaveText('Extract 2 pages');
  });

  test('pressing and sweeping across pages chooses them all; turning back gives them back; from a chosen page it leaves out', async ({
    page,
    stayLocal: _,
  }) => {
    await open(page, { tool: 'extract', files: report(8) });
    const [first, fourth] = [await middle(one(page, 1)), await middle(one(page, 4))];
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    // It answers on the press, not on the letting go.
    await expect(one(page, 1)).toHaveAttribute('aria-selected', 'true');
    await page.mouse.move(fourth.x, fourth.y, { steps: 12 });
    await expect.poll(() => chosen(page)).toEqual([1, 2, 3, 4]);
    const third = await middle(one(page, 3));
    await page.mouse.move(third.x, third.y, { steps: 6 });
    await expect.poll(() => chosen(page)).toEqual([1, 2, 3]);
    await page.mouse.up();
    expect(await chosen(page)).toEqual([1, 2, 3]);
    await expect(typed(page)).toHaveValue('1-3');

    // The pointer only passing over pages afterwards changes nothing.
    await page.mouse.move(first.x, first.y, { steps: 6 });
    expect(await chosen(page)).toEqual([1, 2, 3]);

    const second = await middle(one(page, 2));
    await page.mouse.move(third.x, third.y);
    await page.mouse.down();
    await page.mouse.move(second.x, second.y, { steps: 6 });
    await page.mouse.up();
    expect(await chosen(page)).toEqual([1]);
  });

  test('a sweep held at the bottom edge brings more pages up and takes them in', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(80) });
    const from = await middle(one(page, 2));
    const box = (await pages(page).boundingBox())!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, box.y + box.height - 6, { steps: 10 });
    await expect.poll(async () => Number(/\d+/.exec(await extract(page).innerText())?.[0]), { timeout: 15_000 }).toBeGreaterThan(40);
    await page.mouse.up();
    const count = Number(/\d+/.exec(await extract(page).innerText())?.[0]);
    await expect(typed(page)).toHaveValue(`2-${count + 1}`);
  });

  test('the wheel turned while the button is held goes on with the sweep, and a press let go out of the window is over', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(80) });
    const second = await middle(one(page, 2));
    await page.mouse.move(second.x, second.y);
    await page.mouse.down();
    await page.mouse.wheel(0, 900);
    await expect.poll(async () => Number(/\d+/.exec(await extract(page).innerText())?.[0])).toBeGreaterThan(10);
    await page.mouse.up();
    const swept = await typed(page).inputValue();
    expect(swept).toMatch(/^2-\d+$/);

    // Let go over another program's window, the button is up when the pointer comes back, and nothing more is taken.
    await typed(page).fill('');
    await pages(page).evaluate((list) => (list.scrollTop = 0));
    await expect(one(page, 1)).toBeVisible();
    const [first, fourth] = [await middle(one(page, 1)), await middle(one(page, 4))];
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    await expect(typed(page)).toHaveValue('1');
    await page.evaluate(({ x, y }) => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0, clientX: x, clientY: y })), fourth);
    await page.evaluate(({ x, y }) => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: x, clientY: y })), fourth);
    await expect(typed(page)).toHaveValue('1');
    // Let go outside the list, the press has no click of its own there: the next one a screen reader makes is not taken for it.
    await page.mouse.move(first.x, 4);
    await page.mouse.up();
    await one(page, 3).evaluate((option) => (option as HTMLElement).click());
    await expect(typed(page)).toHaveValue('1, 3');
  });

  test('the typed list and the pages are one: typing chooses, and choosing rewrites the shortest list', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(8) });
    await typed(page).fill('1-3, 7');
    await expect.poll(() => chosen(page)).toEqual([1, 2, 3, 7]);
    await expect(extract(page)).toHaveText('Extract 4 pages');
    await one(page, 4).click();
    await expect(typed(page)).toHaveValue('1-4, 7');
    await one(page, 2).click();
    await expect(typed(page)).toHaveValue('1, 3-4, 7');
    // As an Arabic keyboard types it, longer than it need be, and past the file's end.
    await typed(page).fill('٢، ٣، ٤، ٧-٩');
    await expect.poll(() => chosen(page)).toEqual([2, 3, 4, 7, 8]);
    await one(page, 8).click();
    await expect(typed(page)).toHaveValue('2-4, 7');
    // A list that does not read chooses nothing, says so, and the button waits.
    await typed(page).fill('1-x');
    await expect(page.getByRole('alert')).toHaveText('The page numbers cannot be read. Write them like 1-3, 5, 8-.');
    expect(await chosen(page)).toEqual([]);
    await expect(extract(page)).toBeDisabled();
    // Emptied, it is only a choice not made yet: a hint, not an error.
    await typed(page).fill('');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText(HINT)).toBeVisible();
  });

  test('numbers with only a space between them are each a page, and a hyphen may have spaces round it', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'extract', files: report(9) });
    // "2 4" was read as page 2, and page 4 was left out without a word.
    for (const [list, want] of [
      ['2 4', [2, 4]],
      ['٢ ٤', [2, 4]],
      ['2 4 - 6', [2, 4, 5, 6]],
      ['1 - 3  8 -', [1, 2, 3, 8, 9]],
    ] as const) {
      await typed(page).fill(list);
      await expect.poll(() => chosen(page), list).toEqual([...want]);
      await expect(extract(page)).toHaveText(`Extract ${want.length} pages`);
    }
    await typed(page).fill('2 4');
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([2, 4]);
  });

  test('what cannot be page numbers is said in words, and nothing can be pressed by mistake', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(9) });
    for (const list of ['0', '3-1', '1.5', '2 0', '9'.repeat(21), 'abc']) {
      await typed(page).fill('');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await typed(page).fill(list);
      await expect(page.getByRole('alert'), list).toHaveText('The page numbers cannot be read. Write them like 1-3, 5, 8-.');
      await expect(extract(page), list).toBeDisabled();
    }
  });

  test('Ctrl+A takes every page, and the odd, even and no pages are one press away', async ({ page, stayLocal: _ }) => {
    await open(page, { tool: 'extract', files: report(8) });
    // Straight away, with nothing clicked first.
    await page.keyboard.press('ControlOrMeta+a');
    await expect(extract(page)).toHaveText('Extract 8 pages');
    await expect(typed(page)).toHaveValue('1-8');
    await page.getByRole('button', { name: 'None', exact: true }).click();
    await expect(typed(page)).toHaveValue('');
    await page.getByRole('button', { name: 'Odd', exact: true }).click();
    expect(await chosen(page)).toEqual([1, 3, 5, 7]);
    await page.getByRole('button', { name: 'Even', exact: true }).click();
    await expect(typed(page)).toHaveValue('2, 4, 6, 8');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await expect(extract(page)).toHaveText('Extract 8 pages');
    // In the typed list the same keys pick its text, as everywhere.
    await typed(page).fill('3');
    await typed(page).press('ControlOrMeta+a');
    await expect(extract(page)).toHaveText('Extract 1 page');
  });

  test('by keyboard alone: arrows move, Space chooses, Shift with an arrow takes a stretch, and the page in hand is framed', async ({
    page,
    stayLocal: _,
  }) => {
    await open(page, { tool: 'extract', files: report(12) });
    await pages(page).focus();
    await page.keyboard.press('ArrowRight');
    const active = () => page.evaluate(() => {
      const list = document.querySelector('[role="listbox"]')!;
      const id = list.getAttribute('aria-activedescendant') ?? document.activeElement?.id ?? '';
      const option = document.getElementById(id);
      if (!option) return null;
      const sheet = option.querySelector('.page-pick-sheet')!;
      const outline = getComputedStyle(sheet);
      return { number: Number(option.getAttribute('aria-posinset')), outline: outline.outlineStyle !== 'none' && parseFloat(outline.outlineWidth) >= 2 };
    });
    expect(await active()).toEqual({ number: 2, outline: true });
    await page.keyboard.press('Space');
    expect(await chosen(page)).toEqual([2]);
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowLeft');
    expect(await chosen(page)).toEqual([2, 3, 4]);
    // Down is the page under it, a row further on.
    const columns = await page.evaluate(() => {
      const tops = [...document.querySelectorAll('[role="option"]')].map((option) => Math.round(option.getBoundingClientRect().top));
      return tops.filter((top) => top === tops[0]).length;
    });
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    expect((await active())!.number).toBe(1 + columns);
    await page.keyboard.press('End');
    expect((await active())!.number).toBe(12);
    await page.keyboard.press('Space');
    expect(await typed(page).inputValue()).toBe('2-4, 12');
    await page.keyboard.press('Space');
    await expect(extract(page)).toHaveText('Extract 3 pages');
  });

  test('Enter does what the button says, from the pages and from their list, and never undoes a click', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'extract', files: report(8) });
    await pages(page).focus();
    // With nothing chosen there is nothing to do yet.
    await page.keyboard.press('Enter');
    await expect(page.getByText(HINT)).toBeVisible();
    await typed(page).press('Enter');
    await expect(page.getByText(HINT)).toBeVisible();
    // The page clicked last is the one in hand: Enter is not one more press on it.
    for (const number of [2, 5]) await one(page, number).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([2, 5]);
  });

  test('a list typed and Enter pressed is all it takes', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'extract', files: report(8) });
    // A list that cannot be read runs nothing.
    await typed(page).fill('1-x');
    await typed(page).press('Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    await typed(page).fill('7-, 1');
    await typed(page).press('Enter');
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([1, 7, 8]);
  });

  test('exactly the chosen pages come out, in the order of the document, and the window says so and goes', async ({ page, stayLocal: _ }) => {
    const [file] = report(8);
    const quick = await open(page, { tool: 'extract', files: [file!] });
    // Picked out of order, and one of them left out again.
    for (const number of [7, 2, 4, 5, 4]) await one(page, number).click();
    await expect(extract(page)).toHaveText('Extract 3 pages');
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    const [made] = await quick.written();
    expect(made!.name).toBe('report (pages).pdf');
    expect(made!.beside).toMatch(/report\.pdf$/);
    expect(await sheets(made!.bytes)).toEqual([2, 5, 7]);
    await expect(page.getByRole('status').filter({ hasText: 'All done' })).toBeVisible();
    await expect.poll(() => quick.closed()).toBe(true);
  });

  test('a page that cannot be drawn says so, and can still be chosen', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'extract', files: report(8), undrawable: [2] });
    const third = page.getByRole('option', { name: /^Page 3\b/ });
    await expect(third).toContainText('This page cannot be shown');
    await third.click();
    await expect(third).toHaveAttribute('aria-selected', 'true');
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([3]);
  });

  test('pages of sizes no honest file has are there to choose, and do not keep the ones after them from being drawn', async ({ page, stayLocal: _ }) => {
    const nines = `${'9'.repeat(60)}.0`;
    // A line, a thread, a dot, nothing at all, and wider than numbers go.
    const boxes = ['0 0 100000 10', '0 0 10 100000', '0 0 1 1', '0 0 0 0', `0 0 ${nines} 842`, `0 0 ${nines} ${nines}`];
    const quick = await open(page, { tool: 'extract', files: [{ name: 'report.pdf', bytes: bigPdf(9, boxes) }] });
    // Each is drawn, or says that it cannot be.
    for (const number of [1, 2, 3, 4, 5, 6]) {
      const option = page.getByRole('option', { name: new RegExp(`^Page ${number}\\b`) });
      await expect(option.locator('canvas').or(option.getByText('This page cannot be shown'))).toHaveCount(1);
    }
    for (const number of [7, 8, 9]) {
      await one(page, number).scrollIntoViewIfNeeded();
      await expect(one(page, number).locator('canvas')).toHaveCount(1);
    }
    await page.keyboard.press('ControlOrMeta+a');
    await expect(extract(page)).toHaveText('Extract 9 pages');
    // The line and the thread are too thin to hit; their places are not.
    await page.getByRole('option', { name: /^Page 1\b/ }).click();
    await page.getByRole('option', { name: /^Page 2\b/ }).click();
    await expect(typed(page)).toHaveValue('3-9');
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });

  test('several files: it says the same pages are taken from each, shows any of them, and writes one for each', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, {
      tool: 'extract',
      files: [
        { name: 'first.pdf', bytes: bigPdf(6) },
        { name: 'second.pdf', bytes: bigPdf(9) },
      ],
    });
    await expect(page.getByRole('listbox', { name: 'Pages of first.pdf' })).toBeVisible();
    await expect(page.getByText('The same pages are taken from each file.')).toBeVisible();
    await one(page, 2).click();
    await one(page, 3).click();
    await expect(extract(page)).toHaveText('Extract 2 pages from each file');
    await page.getByRole('button', { name: /^second\.pdf/ }).click();
    await expect(page.getByRole('listbox', { name: 'Pages of second.pdf' })).toBeVisible();
    await expect(one(page, 9)).toBeVisible();
    expect(await chosen(page)).toEqual([2, 3]);
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(2);
    const made = await quick.written();
    expect(made.map((file) => file.name)).toEqual(['first (pages).pdf', 'second (pages).pdf']);
    expect(await sheets(made[1]!.bytes)).toEqual([2, 3]);
  });
});

test.describe('a long file', () => {
  test('300 pages: usable at once, the last page in reach, and only what is near the view is drawn and kept', async ({ page, stayLocal: _ }) => {
    const opened = Date.now();
    const quick = await openQuick(page, { tool: 'extract', files: report(300) });
    await expect(one(page, 1)).toBeVisible();
    // The engine's own start is most of it: 14 MB of it, built without its optimizer here.
    test.info().annotations.push({ type: 'usable after', description: `${Date.now() - opened} ms` });
    expect(Date.now() - opened).toBeLessThan(15_000);
    const started = Date.now();
    await one(page, 1).click();
    await expect(extract(page)).toHaveText('Extract 1 page');
    expect(Date.now() - started, 'a click is answered in a moment, whatever is still being drawn').toBeLessThan(1500);
    await expect(one(page, 1)).toHaveAttribute('aria-setsize', '300');

    // What is drawn is what is on screen and a little either side of it.
    await expect(one(page, 1).locator('canvas')).toBeVisible();
    await page.waitForTimeout(1500);
    const drawn = await quick.drawn();
    expect(drawn.length).toBeGreaterThan(3);
    expect(drawn.length).toBeLessThan(45);
    expect(Math.max(...drawn)).toBeLessThan(45);

    // To the end by the wheel, as a person throws it: the engine is not left with the pages passed.
    await pages(page).hover();
    for (let turn = 0; turn < 40; turn += 1) await page.mouse.wheel(0, 700);
    await expect(one(page, 300)).toBeVisible();
    await expect(one(page, 300).locator('canvas')).toBeVisible();
    await one(page, 300).click();
    await expect(typed(page)).toHaveValue('1, 300');
    expect((await quick.drawn()).length, 'most pages were never drawn').toBeLessThan(150);
    expect(await quick.mostWaiting(), 'pages waiting on the engine at one time').toBeLessThanOrEqual(2);
    expect(await page.getByRole('option').count(), 'pages kept in the window').toBeLessThan(60);
    expect(await page.locator('canvas').count(), 'pictures kept in the window').toBeLessThan(60);

    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([1, 300]);
  });

  test('pages that are slow to draw can be chosen before their pictures come', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, { tool: 'extract', files: report(60), drawingMs: 300 });
    await expect(one(page, 4)).toBeVisible();
    await one(page, 4).click();
    await expect(extract(page)).toHaveText('Extract 1 page');
    // Straight to the end: its pages are drawn next, not after all those passed.
    await pages(page).focus();
    await page.keyboard.press('End');
    await expect(one(page, 60).locator('canvas')).toBeVisible({ timeout: 6_000 });
    expect((await quick.drawn()).length).toBeLessThan(25);
  });
});

test.describe('in Arabic', () => {
  test('the pages run from the right, the arrows follow them, and the words are Arabic', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, { tool: 'extract', lang: 'ar', files: [{ name: 'تقرير.pdf', bytes: bigPdf(8) }] });
    const صفحة = (number: number) => page.getByRole('option', { name: `الصفحة ${number}`, exact: true });
    const زر = page.getByRole('button', { name: /^استخراج/ });
    await expect(page.getByRole('listbox', { name: 'صفحات تقرير.pdf' })).toBeVisible();
    await expect(صفحة(1)).toBeVisible();
    const [first, second] = [(await صفحة(1).boundingBox())!, (await صفحة(2).boundingBox())!];
    expect(first.x, 'page 2 is to the left of page 1').toBeGreaterThan(second.x);
    expect(Math.abs(first.y - second.y)).toBeLessThan(2);
    await expect(page.getByText('انقر على الصفحات التي تريدها، أو اضغط واسحب فوقها.')).toBeVisible();

    await pages(page).focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Space');
    await expect(صفحة(2)).toHaveAttribute('aria-selected', 'true');
    await expect(زر).toHaveText('استخراج صفحة واحدة');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(زر).toHaveText('استخراج صفحتين');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(زر).toHaveText('استخراج 3 صفحات');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(زر).toHaveText('استخراج صفحتين');
    // Sweeping leftwards goes forward.
    const from = await middle(صفحة(3));
    const to = await middle(صفحة(4));
    expect(to.x).toBeLessThan(from.x);

    await زر.click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    const [made] = await quick.written();
    expect(made!.name).toBe('تقرير (صفحات).pdf');
    expect(await sheets(made!.bytes)).toEqual([2, 3]);
  });
});

test.describe('a file that does not simply open', () => {
  test('a protected one asks for its password in plain words, then shows its pages', async ({ page, stayLocal: _ }) => {
    const { call_static } = await core();
    const locked = call_static('protect.set', JSON.stringify({ openPassword: 'سر-١٢٣' }), [new Uint8Array(bigPdf(6))]).blobs[0]!;
    const quick = await openQuick(page, { tool: 'extract', files: [{ name: 'locked.pdf', bytes: locked }] });
    await expect(page.getByText('“locked.pdf” is protected. Enter its password to open it.')).toBeVisible();
    await expect(pages(page)).toHaveCount(0);
    await expect(extract(page)).toBeDisabled();
    const password = page.getByLabel('Password', { exact: true });
    await password.fill('not it');
    await password.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('That password did not open the file. Try again.');
    await password.fill('سر-١٢٣');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(one(page, 6)).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
    await one(page, 3).click();
    await one(page, 6).click();
    await extract(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await sheets((await quick.written())[0]!.bytes)).toEqual([3, 6]);
  });

  for (const tool of ['extract', 'split'] as const) {
    test(`what ${tool} makes of a protected one opens without the password, and the window says so`, async ({ page, stayLocal: _ }) => {
      const { call_static } = await core();
      const locked = call_static('protect.set', JSON.stringify({ openPassword: 'pw-123' }), [new Uint8Array(bigPdf(4))]).blobs[0]!;
      const quick = await openQuick(page, { tool, files: [{ name: 'locked.pdf', bytes: locked }] });
      await page.getByLabel('Password', { exact: true }).fill('pw-123');
      await page.getByLabel('Password', { exact: true }).press('Enter');
      if (tool === 'extract') await one(page, 3).click();
      else await page.getByRole('option', { name: 'Cut after page 3', exact: true }).click();
      await page.getByRole('button', { name: tool === 'extract' ? /^Extract/ : /^Split/ }).click();
      await expect.poll(async () => (await quick.written()).length).toBe(tool === 'extract' ? 1 : 2);
      expect(await sheets((await quick.written())[0]!.bytes)).toEqual(tool === 'extract' ? [3] : [1, 2, 3]);
      await expect(page.getByRole('status').filter({ hasText: 'locked.pdf' })).toContainText('“locked.pdf” asks for a password. What was taken from it opens without one.');
      // It stays to be read: a window whose files simply went well is gone by then.
      await page.waitForTimeout(1600);
      expect(await quick.closed()).toBe(false);
    });
  }

  test('a damaged one is said in words, with nothing to press by mistake', async ({ page, stayLocal: _ }) => {
    await openQuick(page, { tool: 'extract', files: [{ name: 'broken.pdf', bytes: Buffer.from('this was never a PDF') }] });
    await expect(page.getByRole('alert')).toContainText('This is not a PDF ZOOD PDF can open.');
    await expect(pages(page)).toHaveCount(0);
    await expect(extract(page)).toBeDisabled();
  });

  test('a file that is no longer there is said in words', async ({ page, stayLocal: _ }) => {
    // The stand-in's file is gone, so its own fetch fails, as the desktop's read does.
    await openQuick(page, { tool: 'extract', files: [{ name: 'moved.pdf', bytes: null }] });
    await expect(page.getByRole('alert')).toContainText('The file could not be found. Was it moved or deleted?');
    await expect(extract(page)).toBeDisabled();
  });
});

test.describe('Split: the scissors between two pages', () => {
  const cut = (page: Page, after: number) => page.getByRole('option', { name: `Cut after page ${after}`, exact: true });
  const parts = (page: Page) => page.getByRole('textbox', { name: 'The parts' });
  const split = (page: Page) => page.getByRole('button', { name: /^Split/ });
  const cuts = (page: Page) => chosen(page);

  test('a click between two pages cuts there, a click again joins them, and the files come out so', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'split', files: report(8) });
    await expect(split(page)).toBeDisabled();
    await expect(page.getByText('Click between two pages to cut there.')).toBeVisible();

    // The scissors stand between the two pages they part.
    const [before, mark, after] = [
      (await page.locator('[data-page="3"]').boundingBox())!,
      await middle(cut(page, 3)),
      (await page.locator('[data-page="4"]').boundingBox())!,
    ];
    expect(mark.x).toBeGreaterThan(before.x + before.width - 1);
    expect(mark.x).toBeLessThan(after.x + 1);
    // There is nothing to cut after the last page.
    await expect(cut(page, 8)).toHaveCount(0);

    await cut(page, 3).click();
    await expect(cut(page, 3)).toHaveAttribute('aria-selected', 'true');
    await expect(split(page)).toHaveText('Split into 2 files');
    await expect(parts(page)).toHaveValue('1-3, 4-8');
    await cut(page, 6).click();
    await expect(parts(page)).toHaveValue('1-3, 4-6, 7-8');
    await cut(page, 3).click();
    await expect(parts(page)).toHaveValue('1-6, 7-8');
    await cut(page, 2).click();
    await expect(split(page)).toHaveText('Split into 3 files');

    await split(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(3);
    const made = await quick.written();
    expect(made.map((file) => file.name)).toEqual(['report (part) 1.pdf', 'report (part) 2.pdf', 'report (part) 3.pdf']);
    expect(await Promise.all(made.map((file) => sheets(file.bytes)))).toEqual([[1, 2], [3, 4, 5, 6], [7, 8]]);
  });

  test('typing the parts moves the cuts, a page in no part is shown as left out, and every so many pages is one press', async ({
    page,
    stayLocal: _,
  }) => {
    const quick = await open(page, { tool: 'split', files: report(8) });
    await parts(page).fill('1-2, 3-8');
    await expect.poll(() => cuts(page)).toEqual([2]);
    await parts(page).fill('1-3, 6-');
    await expect.poll(() => cuts(page)).toEqual([3, 5]);
    await expect(page.locator('[data-page="4"]')).toContainText('Left out');
    await expect(split(page)).toHaveText('Split into 2 files');
    // A cut made by hand keeps the rest as it was typed.
    await cut(page, 7).click();
    await expect(parts(page)).toHaveValue('1-3, 6-7, 8');

    await page.getByRole('spinbutton', { name: 'Pages in each file' }).fill('2');
    await expect.poll(() => cuts(page)).toEqual([2, 4, 6]);
    await expect(parts(page)).toHaveValue('1-2, 3-4, 5-6, 7-8');
    await expect(page.locator('[data-page="4"]')).not.toContainText('Left out');
    await split(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(4);
    expect(await sheets((await quick.written())[3]!.bytes)).toEqual([7, 8]);
  });

  test('parts with only a space between them are parts', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'split', files: report(6) });
    await parts(page).fill('1 - 2 3-6');
    await expect.poll(() => cuts(page)).toEqual([2]);
    await split(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(2);
    expect(await Promise.all((await quick.written()).map((file) => sheets(file.bytes)))).toEqual([[1, 2], [3, 4, 5, 6]]);
  });

  test('a file for every page is one press, and None joins them all again', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'split', files: report(5) });
    await page.getByRole('button', { name: 'Cut', exact: true }).click();
    expect(await cuts(page)).toEqual([1, 2, 3, 4]);
    await expect(split(page)).toHaveText('Split into 5 files');
    await page.getByRole('button', { name: 'None', exact: true }).click();
    expect(await cuts(page)).toEqual([]);
    await expect(parts(page)).toHaveValue('');
    await expect(split(page)).toBeDisabled();
    // By keyboard: from gap to gap, Space cuts.
    await pages(page).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    expect(await cuts(page)).toEqual([2]);
    await split(page).click();
    await expect.poll(async () => (await quick.written()).length).toBe(2);
    expect(await Promise.all((await quick.written()).map((file) => sheets(file.bytes)))).toEqual([[1, 2], [3, 4, 5]]);
  });
});

test.describe('several files at once', () => {
  for (const lang of ['en', 'ar'] as const) {
    test(`Extract says which of the pages chosen a shorter file does not have (${lang})`, async ({ page, stayLocal: _ }) => {
      const quick = await openQuick(page, {
        tool: 'extract',
        lang,
        files: [
          { name: 'long.pdf', bytes: bigPdf(8) },
          { name: 'short.pdf', bytes: bigPdf(3) },
        ],
      });
      const sheet = (number: number) => page.getByRole('option', { name: lang === 'en' ? `Page ${number}` : `الصفحة ${number}`, exact: true });
      await sheet(2).click();
      await sheet(7).click();
      await page.getByRole('button', { name: lang === 'en' ? /^Extract/ : /^استخراج/ }).click();
      await expect.poll(async () => (await quick.written()).length).toBe(2);
      expect(await Promise.all((await quick.written()).map((file) => sheets(file.bytes)))).toEqual([[2, 7], [2]]);
      // It got page 2 only, and the window closed as "All done".
      await expect(page.getByRole('status').filter({ hasText: 'short.pdf' })).toContainText(
        lang === 'en' ? /“short\.pdf” ends at page 3, so these pages were not taken from it: \u20667\u2069\./ : /ينتهي «short\.pdf» عند الصفحة 3، لذلك لم تُؤخذ منه هذه الصفحات: \u20667\u2069\./,
      );
      await expect(page.getByRole('status').filter({ hasText: 'short.pdf' })).not.toContainText('long.pdf');
      await page.waitForTimeout(1600);
      expect(await quick.closed()).toBe(false);
    });
  }

  test('Split cuts each file where it can, and says which one was too short for the parts', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, {
      tool: 'split',
      files: [
        { name: 'long.pdf', bytes: bigPdf(9) },
        { name: 'short.pdf', bytes: bigPdf(2) },
      ],
    });
    await expect(page.getByText('The same choice is used for each file.')).toBeVisible();
    await page.getByRole('textbox', { name: 'The parts' }).fill('4-6, 7-');
    await page.getByRole('button', { name: 'Split each file' }).click();
    const short = page.getByRole('listitem').filter({ hasText: 'short.pdf' });
    await expect(short).toContainText('the file has none of these pages.');
    await expect(page.getByRole('status').filter({ hasText: 'Done: 1. Failed: 1.' })).toBeVisible();
    const made = await quick.written();
    expect(made.map((file) => file.name)).toEqual(['long (part) 1.pdf', 'long (part) 2.pdf']);
    expect(await Promise.all(made.map((file) => sheets(file.bytes)))).toEqual([[4, 5, 6], [7, 8, 9]]);
    // A window with something to say about a file stays.
    expect(await quick.closed()).toBe(false);
  });
});

test.describe('the other jobs that ask which pages', () => {
  test('Resize takes every page until one is left out by a click, and its number list is the same one', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'resize', files: report(4) });
    const resize = page.getByRole('button', { name: /^Resize/ });
    await expect(resize).toHaveText('Resize 4 pages');
    expect(await chosen(page)).toEqual([1, 2, 3, 4]);
    // One way to say which pages, not two.
    await expect(page.getByRole('combobox', { name: 'Pages', exact: true })).toHaveCount(0);
    await one(page, 2).click();
    await expect(typed(page)).toHaveValue('1, 3-4');
    await page.getByRole('combobox', { name: 'Paper' }).selectOption({ label: 'A5' });
    await expect(resize).toHaveText('Resize 3 pages');
    await resize.click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    const saved = await readSaved((await quick.written())[0]!.bytes);
    expect(saved.sizes).toEqual([[420, 595], [595, 842], [420, 595], [420, 595]]);
  });

  test('a watermark goes on the pages picked', async ({ page, stayLocal: _ }) => {
    const quick = await open(page, { tool: 'watermark', files: report(4) });
    const add = page.getByRole('button', { name: /^Add to/ });
    await expect(add).toBeDisabled();
    await page.getByRole('textbox', { name: 'Text', exact: true }).fill('Draft');
    await one(page, 1).click();
    await expect(add).toHaveText('Add to 3 pages');
    await add.click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    const { call_static } = await core();
    const listed = JSON.parse(call_static('marks.list', '{}', [new Uint8Array((await quick.written())[0]!.bytes)]).json) as { marks: { pages: number[] }[] };
    expect(listed.marks.map((mark) => mark.pages)).toEqual([[1, 2, 3]]);
  });
});

test.describe('by touch, on a narrow screen', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('a tap chooses, a swipe along the row takes the pages it passes, a swipe up scrolls, and every target is big enough', async ({
    page,
    stayLocal: _,
  }) => {
    await open(page, { tool: 'extract', files: report(40) });
    await one(page, 1).tap();
    await expect(extract(page)).toHaveText('Extract 1 page');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'nothing scrolls sideways').toBeLessThanOrEqual(0);
    const small = await page.locator('button, input, select, [role="option"]').evaluateAll((all) =>
      all.flatMap((element) => {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return [];
        return box.width < 43.5 || box.height < 43.5 ? [`${element.getAttribute('aria-label') ?? element.textContent}: ${box.width}x${box.height}`] : [];
      }),
    );
    expect(small, 'targets under 44 px').toEqual([]);

    const cdp = await page.context().newCDPSession(page);
    const swipe = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let step = 1; step <= 12; step += 1) {
        const at = { x: from.x + ((to.x - from.x) * step) / 12, y: from.y + ((to.y - from.y) * step) / 12 };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] });
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const top = () => pages(page).evaluate((list) => list.scrollTop);
    const box = (await pages(page).boundingBox())!;
    // Up the page: it scrolls and chooses nothing.
    await swipe({ x: box.x + box.width * 0.3, y: box.y + box.height * 0.75 }, { x: box.x + box.width * 0.3 + 4, y: box.y + box.height * 0.25 });
    await expect.poll(top).toBeGreaterThan(60);
    await expect(extract(page)).toHaveText('Extract 1 page');
    // It has come to rest.
    let rest = -1;
    await expect
      .poll(async () => {
        const last = rest;
        rest = await top();
        return rest === last;
      })
      .toBe(true);
    // Along the row: the pages passed are taken.
    const row = await page.locator('[role="option"]').evaluateAll((all) => {
      const list = document.querySelector('[role="listbox"]')!.getBoundingClientRect();
      const inView = all.map((option) => ({ n: Number(option.getAttribute('aria-posinset')), box: option.getBoundingClientRect() })).filter(({ box }) => box.top > list.top + 4 && box.top + 60 < list.bottom);
      const first = inView[0]!;
      const last = inView.filter(({ box }) => Math.abs(box.top - first.box.top) < 2).pop()!;
      return { from: { x: first.box.x + 20, y: first.box.y + 50 }, to: { x: last.box.x + last.box.width - 20, y: last.box.y + 52 }, numbers: [first.n, last.n] };
    });
    await swipe(row.from, row.to);
    await expect(typed(page)).toHaveValue(`1, ${row.numbers[0]}-${row.numbers[1]}`);
  });
});

test.describe('with motion reduced', () => {
  for (const how of ['by the system', 'in Settings'] as const) {
    test(`${how}: pages are marked at once, with nothing gliding`, async ({ page, stayLocal: _ }) => {
      if (how === 'by the system') await page.emulateMedia({ reducedMotion: 'reduce' });
      else await page.addInitScript(() => localStorage.setItem('zood.settings', JSON.stringify({ reduceMotion: 'on' })));
      await open(page, { tool: 'extract', files: report(8) });
      await one(page, 2).click();
      const moving = await page.evaluate(
        () =>
          [...document.querySelectorAll('[role="listbox"], [role="listbox"] *, .quick-foot *')].filter((element) => {
            const style = getComputedStyle(element);
            const longest = (value: string) => Math.max(0, ...value.split(',').map((part) => parseFloat(part) * (part.includes('ms') ? 1 : 1000)));
            return longest(style.transitionDuration) > 1 || (style.animationName !== 'none' && longest(style.animationDuration) > 1);
          }).length,
      );
      expect(moving).toBe(0);
    });
  }
});
