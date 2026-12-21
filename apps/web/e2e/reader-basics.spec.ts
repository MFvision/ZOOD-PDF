import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, documentStatus, embedPage, openPdf, test } from './helpers';
import { textOf } from './pdfBytes';

/**
 * What every PDF reader does, proven by doing it: turning pages with the
 * wheel and the keyboard in every page layout, zoom, going to a page,
 * bookmarks and links, selecting and copying text, search, the shortcuts the
 * app lists, and the ways a file is opened. The owner's first priority
 * (2026-12-21): the basics work every time, and a fixed one stays fixed.
 *
 * The files are made up: `tests/fixtures/reader/reader.pdf` (make.py) has
 * Arabic prose, a mixed Arabic and English invoice, pages turned three ways,
 * a wide page and a small one, bookmarks and two links; the long file is the
 * corpus's hundred pages of Arabic.
 */

const READER = fileURLToPath(new URL('../../../tests/fixtures/reader/reader.pdf', import.meta.url));
const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const HUNDRED_PAGES = corpus('generated/perf-text-100-pages.pdf');

const truth = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../tests/corpus/arabic/truth/${name}.txt`, import.meta.url)), 'utf8');
/** The words of a text in order, however its lines break. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

type Layout = 'continuous' | 'single' | 'two' | 'book';

/** Settings as a person left them, before the app starts. */
async function withSettings(page: Page, settings: Record<string, unknown>, lang?: 'ar' | 'en'): Promise<void> {
  await page.addInitScript(
    ({ settings, lang }) => {
      localStorage.setItem('zood.settings', JSON.stringify({ hiddenHomeSections: [], ...settings }));
      if (lang) localStorage.setItem('warraq.preferences', JSON.stringify({ lang }));
    },
    { settings, lang },
  );
}

/** Where EmbedPDF's pages are scrolled to, and how far they can go. */
async function scrolled(page: Page): Promise<{ top: number; left: number; maxTop: number; maxLeft: number }> {
  return page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    let best: HTMLElement | null = null;
    for (const element of root?.querySelectorAll<HTMLElement>('div') ?? []) {
      const style = getComputedStyle(element);
      if (!/(auto|scroll)/.test(style.overflowY + style.overflowX)) continue;
      if (!best || element.clientWidth * element.clientHeight > best.clientWidth * best.clientHeight) best = element;
    }
    if (!best) return { top: -1, left: -1, maxTop: -1, maxLeft: -1 };
    return {
      top: Math.round(best.scrollTop),
      left: Math.round(best.scrollLeft),
      maxTop: best.scrollHeight - best.clientHeight,
      maxLeft: best.scrollWidth - best.clientWidth,
    };
  });
}

/** Where the pages are once they have stopped moving (a key scrolls smoothly). */
async function settled(page: Page): Promise<{ top: number; left: number; maxTop: number; maxLeft: number }> {
  let before = await scrolled(page);
  for (let look = 0; look < 40; look += 1) {
    await page.waitForTimeout(120);
    const now = await scrolled(page);
    if (now.top === before.top && now.left === before.left) return now;
    before = now;
  }
  return before;
}

/** The middle of the part of the window the pages scroll in. */
async function overPages(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    let best: HTMLElement | null = null;
    for (const element of root.querySelectorAll<HTMLElement>('div')) {
      const style = getComputedStyle(element);
      if (!/(auto|scroll)/.test(style.overflowY + style.overflowX)) continue;
      if (!best || element.clientWidth * element.clientHeight > best.clientWidth * best.clientHeight) best = element;
    }
    const box = best!.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
}

/** Opens a file and waits until its opening layout has settled. */
async function openSettled(page: Page, file: string): Promise<void> {
  await openPdf(page, file);
  await expect(documentStatus(page)).toContainText('1');
  await page.waitForTimeout(1700);
}

test.describe('viewing: the file opens at its start', () => {
  test('the top of page 1 is on screen once the thumbnails and the zoom have settled', async ({ page, stayLocal: _ }) => {
    // About one open in two left the first lines of page 1 above the window:
    // the thumbnails opening refitted the zoom after the view was put at its start.
    for (let round = 0; round < 3; round += 1) {
      await page.goto('/');
      await openSettled(page, READER);
      expect((await scrolled(page)).top, `open ${round + 1}`).toBeLessThanOrEqual(16);
      expect(await embedPage(page)).toBe(1);
    }
  });
});

test.describe('viewing: one page at a time', () => {
  test('the wheel, Page Down and Up, Space, Home and End turn the page', async ({ page, stayLocal: _ }) => {
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, READER);
    await expect(documentStatus(page)).toContainText('Page 1 of 6');

    // The keyboard is on the pages from the start: no click needed first.
    for (const [key, expected] of [
      ['PageDown', 2],
      ['PageDown', 3],
      ['PageUp', 2],
      ['Space', 3],
      ['Shift+Space', 2],
      ['End', 6],
      ['PageDown', 6],
      ['Home', 1],
      ['PageUp', 1],
      ['ArrowDown', 2],
      ['ArrowUp', 1],
      ['ArrowRight', 2],
      ['ArrowLeft', 1],
    ] as const) {
      await page.keyboard.press(key);
      await expect.poll(() => embedPage(page), `after ${key}`).toBe(expected);
    }
    await expect(documentStatus(page)).toContainText('Page 1 of 6');

    // The wheel: a notch down is the next page, a notch up the one before.
    const at = await overPages(page);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => embedPage(page)).toBe(2);
    await page.waitForTimeout(450);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => embedPage(page)).toBe(3);
    await page.waitForTimeout(450);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => embedPage(page)).toBe(2);
    // A long glide of a trackpad is one page, not five.
    await page.waitForTimeout(450);
    for (let step = 0; step < 12; step += 1) await page.mouse.wheel(0, 30);
    await page.waitForTimeout(300);
    expect(await embedPage(page)).toBeLessThanOrEqual(4);

    // After a click on the page the keys still turn it.
    await page.mouse.click(at.x, at.y);
    await page.keyboard.press('Home');
    await expect.poll(() => embedPage(page)).toBe(1);
    await page.keyboard.press('PageDown');
    await expect.poll(() => embedPage(page)).toBe(2);
  });

  test('a page zoomed taller than the window is read to its end before the page turns', async ({ page, stayLocal: _ }) => {
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    await page.keyboard.press('ControlOrMeta+Equal');
    await page.keyboard.press('ControlOrMeta+Equal');
    await page.keyboard.press('ControlOrMeta+Equal');
    await expect.poll(async () => (await scrolled(page)).maxTop).toBeGreaterThan(100);
    const before = await embedPage(page);
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await scrolled(page)).top).toBeGreaterThan(0);
    expect(await embedPage(page)).toBe(before);
    // To the end of this page, then on to the next, which starts at its top.
    for (let press = 0; press < 12 && (await embedPage(page)) === before; press += 1) await page.keyboard.press('PageDown');
    expect(await embedPage(page)).toBe(before + 1);
    expect((await settled(page)).top).toBeLessThanOrEqual(1);
  });
});

for (const layout of ['continuous', 'two', 'book'] as const satisfies readonly Layout[]) {
  test.describe(`viewing: ${layout}`, () => {
    test('the wheel and the reading keys move through the file, and back', async ({ page, stayLocal: _ }) => {
      await withSettings(page, { pageLayout: layout });
      await page.goto('/');
      await openSettled(page, HUNDRED_PAGES);
      const start = await scrolled(page);
      expect(start.top).toBeLessThanOrEqual(16);

      for (const key of ['PageDown', 'Space', 'ArrowDown'] as const) {
        const before = (await settled(page)).top;
        await page.keyboard.press(key);
        await expect.poll(async () => (await scrolled(page)).top, `after ${key}`).toBeGreaterThan(before);
      }
      for (const key of ['ArrowUp', 'Shift+Space', 'PageUp'] as const) {
        const before = (await settled(page)).top;
        await page.keyboard.press(key);
        await expect.poll(async () => (await scrolled(page)).top, `after ${key}`).toBeLessThan(before);
      }
      await page.keyboard.press('End');
      await expect.poll(async () => (await scrolled(page)).top).toBe((await scrolled(page)).maxTop);
      await expect.poll(() => embedPage(page)).toBeGreaterThanOrEqual(99);
      await page.keyboard.press('Home');
      await expect.poll(async () => (await scrolled(page)).top).toBe(0);
      await expect.poll(() => embedPage(page)).toBeLessThanOrEqual(2);

      const at = await overPages(page);
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, 600);
      await expect.poll(async () => (await scrolled(page)).top).toBeGreaterThan(300);
      await page.mouse.wheel(0, -600);
      await expect.poll(async () => (await scrolled(page)).top).toBeLessThanOrEqual(16);

      // A click beside the pages (on the grey) leaves the keyboard nowhere: the keys still read on.
      const edge = await page.evaluate(() => {
        const box = document.querySelector('.embed-viewer')!.getBoundingClientRect();
        return { x: box.right - 24, y: box.bottom - 24 };
      });
      await page.mouse.click(edge.x, edge.y);
      await page.keyboard.press('PageDown');
      await expect.poll(async () => (await scrolled(page)).top, 'Page Down after a click beside the pages').toBeGreaterThan(300);
      await settled(page);
      await page.keyboard.press('Home');
      await expect.poll(async () => (await scrolled(page)).top).toBe(0);
    });
  });
}

test.describe('going to a page', () => {
  test('the page box takes any digits, and says which pages there are when the number has none', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    const box = page.getByRole('toolbar').getByLabel('Current page');
    const hint = page.getByRole('toolbar').getByText('Type a page number from 1 to 6.');

    await box.fill('4');
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(4);
    await expect(hint).toBeHidden();

    // It used to snap back to the page it was on without a word.
    for (const wrong of ['999', '0', 'abc', '2.5']) {
      await box.fill(wrong);
      await box.press('Enter');
      await expect(hint, `after ${wrong}`).toBeVisible();
      await expect(box).toHaveValue('4');
      await expect(box).toHaveAttribute('aria-invalid', 'true');
      expect(await embedPage(page)).toBe(4);
      // Typing again takes the hint away.
      await box.fill('4');
      await expect(hint).toBeHidden();
    }

    // Arabic-Indic and Persian digits are the same pages.
    await box.fill('٦');
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(6);
    await expect(box).toHaveValue('6');
    await box.fill('۲');
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(2);
    // Emptied and left: nothing was asked, nothing is said.
    await box.fill('');
    await box.press('Enter');
    await expect(box).toHaveValue('2');
    await expect(hint).toBeHidden();
  });

  test('Go to page (Ctrl+G) refuses a page the file does not have, in words, and takes Arabic digits', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    await page.keyboard.press('Control+g');
    const dialog = page.getByRole('dialog', { name: 'Go to page' });
    await expect(dialog).toBeVisible();
    const field = dialog.getByLabel('Page number (1–6)');
    await field.fill('7');
    await dialog.getByRole('button', { name: 'Go', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Type a page number from 1 to 6.');
    await expect(dialog).toBeVisible();
    expect(await embedPage(page)).toBe(1);
    await field.fill('٥');
    await expect(dialog.getByRole('alert')).toBeHidden();
    await field.press('Enter');
    await expect(dialog).toBeHidden();
    await expect.poll(() => embedPage(page)).toBe(5);
    await expect(documentStatus(page)).toContainText('Page 5 of 6');
  });
});

test.describe('text: select all and copy', () => {
  test('Ctrl+A then Ctrl+C copies every page, in reading order', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('ControlOrMeta+a');
    // The pages are marked as selected, as after a drag over them.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
          return Object.keys(registry.getPlugin('selection').provides().getState().rects ?? {}).length;
        }),
      )
      .toBe(3);
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => clipboard(page)).not.toBe('');
    // Copied nothing before; now all three pages, as the core reads them
    // (what Export › Text writes), and not a letter of the corpus's truth
    // is missing: read glyph by glyph, the letter at the end of a line was.
    const copied = await clipboard(page);
    expect(words(copied)).toBe(words(await textOf(THREE_PAGES)));
    const sorted = (text: string) => words(text.replace(/[^\p{L}\p{M}\p{N}\s]/gu, '')).split(' ').sort().join(' ');
    expect(sorted(copied)).toBe(sorted(truth('chrome-notonaskh-justified-3pages')));
  });

  test('in a hundred-page file it copies all hundred, and a click on the page ends it', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    // One straight after the other, as the hands do it.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => clipboard(page), { timeout: 90_000 }).not.toBe('');
    const copied = await clipboard(page);
    expect(words(copied)).toBe(words(await textOf(HUNDRED_PAGES)));

    // A click on the page is the end of "everything": the next copy is not the whole file again.
    const at = await overPages(page);
    await page.mouse.click(at.x, at.y);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('ControlOrMeta+c');
    await page.waitForTimeout(1500);
    expect((await clipboard(page)).length).toBeLessThan(copied.length / 10);
  });

  test('in the search field Ctrl+A is the field\'s own', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    await page.keyboard.press('ControlOrMeta+f');
    const field = page.locator('embedpdf-container [data-sidebar-id="search-panel"]').getByPlaceholder('Search');
    await field.fill('وراق محرر');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('x');
    await expect(field).toHaveValue('x');
  });
});

test.describe('settings', () => {
  test('a setting is found by its name in either language, whichever the interface is in', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await expect(page.getByRole('menubar')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Comma');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    const sections = settings.getByRole('navigation').getByRole('button');
    // "Night reading", thought of in Arabic by a person working in English.
    await search.fill('ليلية');
    await expect(sections).toHaveText(['Viewing']);
    await expect(settings.getByText('No setting matches.')).toBeHidden();
    // Without its hamza and taa marbuta, as people type.
    await search.fill('القراءه الليليه');
    await expect(sections).toHaveText(['Viewing']);
    await search.fill('night');
    await expect(sections).toHaveText(['Viewing']);
    await search.fill('zzzz');
    await expect(settings.getByText('No setting matches.')).toBeVisible();
  });

  test('and the other way round, in Arabic', async ({ page, stayLocal: _ }) => {
    await withSettings(page, {}, 'ar');
    await page.goto('/');
    await expect(page.getByRole('menubar')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Comma');
    const settings = page.getByRole('dialog', { name: 'الإعدادات' });
    const search = settings.getByRole('searchbox', { name: 'ابحث في الإعدادات' });
    const sections = settings.getByRole('navigation').getByRole('button');
    await search.fill('night');
    await expect(sections).toHaveText(['العرض']);
    await search.fill('ليلية');
    await expect(sections).toHaveText(['العرض']);
  });
});
