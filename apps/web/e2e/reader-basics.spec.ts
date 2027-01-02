import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { desktop } from './desk';
import { chooseTool, corpus, documentStatus, embedPage, embedZoom, openPdf, pageBox, pageOnScreen, runsOn, showWholePage, test } from './helpers';
import { core, textOf } from './pdfBytes';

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
const INVOICE = corpus('generated/chrome-cairo-mixed-invoice.pdf');
const HUNDRED_PAGES = corpus('generated/perf-text-100-pages.pdf');
/** Less than half as wide as a sheet of paper: fitted to the width it would be shown at three times its size. */
const SMALL_PAGE = corpus('realworld/E_commons_tafsir_surat_alnur_pd_scan_p1-3.pdf');
/** Opens only with its password, "warraq". */
const LOCKED = corpus('generated/variant-encrypted-aes256.pdf');
/** Marked letters a browser printed joined: many characters have only the small box of the mark on them. */
const MARKED = corpus('generated/chrome-amiri-tashkeel-ligatures.pdf');
/** Its third line, "التاريخ: ١٦ سبتمبر ٢٠٢٦", ends at the left with the year's first digit. */
const DATED = corpus('generated/raw-amiri-cid-identity-tounicode.pdf');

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

/** The drawn pages with any part of them in the view: how far each one's middle is from the view's, in pixels. */
async function pagesSeen(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    let view = new DOMRect();
    for (const element of root.querySelectorAll<HTMLElement>('div')) {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && box.width * box.height > view.width * view.height) view = box;
    }
    const drawn = [...root.querySelectorAll('img')].map((image) => image.getBoundingClientRect()).filter((box) => box.width > 0 && box.right > view.left + 1 && box.left < view.right - 1);
    // A page is one picture, with sharper pieces of it laid over: the pieces are inside the page.
    const pages = drawn.filter((box, at) => !drawn.some((other, index) => index !== at && other.left <= box.left + 1 && other.right >= box.right - 1 && other.width > box.width + 1));
    return [...new Set(pages.map((box) => Math.round(box.x + box.width / 2 - (view.x + view.width / 2))))];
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

interface Run {
  x: number;
  y: number;
  w: number;
  h: number;
  /** How many letters, and the first one's place in the page's text as the view counts it. */
  n: number;
  start: number;
  /** The middle of the ink of its middle letter: where a click is surely on that letter. */
  ink: { x: number; y: number };
}

/** The runs of letters the view has on a page (spaces alone left out), in points from the page's top left corner. */
async function runsOf(page: Page, pageIndex = 0): Promise<Run[]> {
  return page.evaluate(async (index) => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
    const geometry = await registry.getEngine().getPageGeometry(doc, doc.pages[index]).toPromise();
    return geometry.runs
      .filter((run: Any) => run.rect.width > 0 && run.rect.height > 0 && run.glyphs.some((glyph: Any) => glyph.flags === 0))
      .map((run: Any) => {
        const glyph = run.glyphs[Math.floor(run.glyphs.length / 2)];
        const ink = {
          x: (glyph.tightX ?? glyph.x) + (glyph.tightWidth ?? glyph.width) / 2,
          y: (glyph.tightY ?? glyph.y) + (glyph.tightHeight ?? glyph.height) / 2,
        };
        return { x: run.rect.x, y: run.rect.y, w: run.rect.width, h: run.rect.height, n: run.glyphs.length, start: run.charStart, ink };
      });
  }, pageIndex);
}

/** The pages on screen, top to bottom: each one's whole picture, without the tiles drawn over it or the thumbnails. */
async function pageBoxes(page: Page): Promise<{ x: number; y: number; width: number; height: number }[]> {
  return page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const boxes = [...root.querySelectorAll('img')]
      .map((image) => image.getBoundingClientRect())
      .filter((box) => box.width > 300 && box.bottom > 0 && box.top < innerHeight);
    const inside = (a: DOMRect, b: DOMRect) => a !== b && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    const whole = boxes.filter((box, at) => !boxes.some((other, otherAt) => inside(box, other) && (other.width * other.height > box.width * box.height || otherAt < at)));
    return whole.sort((a, b) => a.top - b.top || a.left - b.left).map((box) => ({ x: box.x, y: box.y, width: box.width, height: box.height }));
  });
}

/** What is selected on the pages, as EmbedPDF holds it. */
const selectionOf = (page: Page) =>
  page.evaluate(async () => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    return registry.getPlugin('selection').provides().getState().selection as { start: { page: number; index: number }; end: { page: number; index: number } } | null;
  });

/** Copies with the keyboard and gives what reached the clipboard. */
async function copied(page: Page): Promise<string> {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => clipboard(page)).not.toBe('');
  return clipboard(page);
}

/** Opens a file and waits until its opening layout has settled. */
async function openSettled(page: Page, file: string): Promise<void> {
  await openPdf(page, file);
  await expect(documentStatus(page)).toContainText('1');
  await page.waitForTimeout(1700);
}

/** Where Warraq's core reads a word on a page: the box round it, in points from the page's top left corner. */
async function wordBox(file: string, word: string, pageIndex = 0): Promise<{ x: number; y: number; width: number; height: number }> {
  const { Document } = (await core()) as Any;
  const doc = Document.open(new Uint8Array(readFileSync(file)));
  try {
    const found = JSON.parse(doc.call('view.search', JSON.stringify({ query: word, wholeWord: true }), []).json);
    const match = found.matches.find((candidate: Any) => candidate.page === pageIndex && candidate.text === word);
    if (!match?.rects[0]) throw new Error(`"${word}" is not a word of page ${pageIndex + 1}`);
    return match.rects[0];
  } finally {
    doc.free();
  }
}

const viewMenu = (page: Page) => page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true });

/** The search in the page view, as EmbedPDF holds it: how many places, which one it is on, and each place's page and first box. */
const searchOf = (page: Page) =>
  page.evaluate(async () => {
    const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
    const state = registry.getPlugin('search').provides().getState();
    const results = (state.results ?? []) as Any[];
    return {
      total: state.total as number,
      at: state.activeResultIndex as number,
      places: results.map((result) => ({
        page: result.pageIndex as number,
        x: result.rects[0].origin.x as number,
        y: result.rects[0].origin.y as number,
        w: result.rects[0].size.width as number,
        h: result.rects[0].size.height as number,
      })),
    };
  });

/** Ctrl+F, the words, Enter. */
async function find(page: Page, text: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+f');
  await expect.poll(() => inSearchField(page)).toBe(true);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** Whether the keyboard is in the page view's search field. */
const inSearchField = (page: Page) =>
  page.evaluate(() => {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active instanceof HTMLInputElement && active.placeholder !== '' && active.closest('dialog') === null && active.getRootNode() instanceof ShadowRoot;
  });

/** The middles of the page thumbnails in the Pages panel, top to bottom. */
const thumbnails = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    return [...root.querySelectorAll('img')]
      .map((image) => image.getBoundingClientRect())
      .filter((box) => box.width > 40 && box.width < 220 && box.height > 40)
      .sort((a, b) => a.top - b.top)
      .map((box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }));
  });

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
  /**
   * The strip of pages is a few pixels taller than the window, a margin and not
   * more of the page: a page key was spent on those, and only every second one
   * turned the page (2026-12-31). The wheel has allowed for it all along (`MARGIN_PX`).
   */
  test('every press of a page key turns a page that is whole on screen', async ({ page, stayLocal: _ }) => {
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    await expect.poll(() => embedPage(page)).toBe(1);
    await page.waitForTimeout(1500);
    for (const [key, then] of [['PageDown', 2], ['PageDown', 3], ['Space', 4], ['ArrowDown', 5], ['PageUp', 4], ['Shift+Space', 3], ['ArrowUp', 2]] as const) {
      await page.keyboard.press(key);
      await page.waitForTimeout(500);
      expect(await embedPage(page), `after ${key}`).toBe(then);
    }
  });

  /**
   * On a wide screen two whole pages stood side by side, the page box said 2
   * as the file opened, and Space went on by two (G14, 2026-12-31).
   */
  for (const [width, height] of [[1920, 1080], [1280, 720]] as const) {
    test(`one page is in the window and no other, in its middle, ${width} wide`, async ({ page, stayLocal: _ }) => {
      await page.setViewportSize({ width, height });
      await withSettings(page, { pageLayout: 'single' });
      await page.goto('/');
      await openSettled(page, HUNDRED_PAGES);
      const alone = async (what: string) => {
        await expect.poll(async () => (await pagesSeen(page)).length, `${what}: one page`).toBe(1);
        await expect.poll(async () => Math.abs((await pagesSeen(page))[0] ?? 999), `${what}: in the middle`).toBeLessThanOrEqual(8);
      };
      expect(await embedPage(page), 'opened at its first page').toBe(1);
      await alone('opened');
      for (const [key, then] of [['Space', 2], ['PageDown', 3], ['ArrowRight', 4], ['End', 100], ['PageUp', 99], ['Home', 1], ['ArrowRight', 2]] as const) {
        await page.keyboard.press(key);
        await expect.poll(() => embedPage(page), `after ${key}`).toBe(then);
        await alone(`after ${key}`);
      }
      // The window made smaller, in the breath of that turn, and larger again: still that page, still alone.
      await page.setViewportSize({ width: width - 200, height: height - 60 });
      await page.waitForTimeout(700);
      expect(await embedPage(page), 'in a smaller window').toBe(2);
      await alone('in a smaller window');
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(700);
      expect(await embedPage(page), 'in the first window').toBe(2);
      await alone('in the first window');
      // Nearer and back: the page stays in the middle.
      await page.keyboard.press('ControlOrMeta+Equal');
      await page.waitForTimeout(500);
      expect(await embedPage(page), 'nearer').toBe(2);
      await alone('nearer');
    });
  }

  /**
   * Keys in one breath, and a window made smaller in the breath of a turn: the
   * last of several movements to arrive won, and left the page beside the
   * middle with the next one in the window (half the tries, 2026-12-31).
   */
  test('the page comes to rest in the middle, whatever moved it in the same breath', async ({ page, stayLocal: _ }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    const atRest = async (what: string) => {
      await page.waitForTimeout(2000);
      const seen = await pagesSeen(page);
      expect({ what, page: await embedPage(page), pages: seen.length, middle: Math.abs(seen[0] ?? 999) <= 8 }).toEqual({ what, page: 2, pages: 1, middle: true });
    };
    for (let round = 1; round <= 6; round += 1) {
      await page.keyboard.press('End');
      await page.waitForTimeout(1000);
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowRight');
      await atRest(`Home and the right arrow at once, round ${round}`);
    }
    for (let round = 1; round <= 4; round += 1) {
      await page.keyboard.press('Home');
      await page.waitForTimeout(1000);
      await page.keyboard.press('ArrowRight');
      await page.setViewportSize({ width: 1080, height: 660 });
      await atRest(`a smaller window, round ${round}`);
      await page.setViewportSize({ width: 1280, height: 720 });
      await atRest(`the first window, round ${round}`);
    }
  });

  /**
   * On a slow computer a jump of the turn before can arrive a quarter of a
   * second late. The view then said "still on page 4" after Page Up to 3, and
   * the next key counted from 4: the two came out as one (G18, 2027-01-01).
   * The late jump is made here by hand, so that it comes every time.
   */
  for (const [key, to] of [['PageDown', 4], ['ArrowRight', 4], ['PageUp', 2], ['ArrowLeft', 2]] as const) {
    test(`a jump arriving late does not change the page a key counts from: ${key}`, async ({ page, stayLocal: _ }) => {
      await withSettings(page, { pageLayout: 'single' });
      await page.goto('/');
      await openSettled(page, HUNDRED_PAGES);
      for (let turn = 1; turn <= 3; turn += 1) {
        await page.keyboard.press('PageDown');
        await page.waitForTimeout(1000);
      }
      const place = (left?: number) =>
        page.evaluate(async (to) => {
          const scroller = [...document.querySelector('embedpdf-container')!.shadowRoot!.querySelectorAll<HTMLElement>('div')].reduce((widest, one) =>
            one.scrollWidth - one.clientWidth > widest.scrollWidth - widest.clientWidth ? one : widest,
          );
          if (to !== undefined) {
            scroller.scrollLeft = to;
            for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
          }
          return scroller.scrollLeft;
        }, left);
      const onPage4 = await place();
      await page.keyboard.press('PageUp');
      await page.waitForTimeout(60);
      await place(onPage4);
      await page.keyboard.press(key);
      await page.waitForTimeout(1500);
      expect(await embedPage(page)).toBe(to);
      expect((await pagesSeen(page)).map((off) => Math.abs(off) <= 8)).toEqual([true]);
    });
  }

  /** Moved sideways by hand, the strip stays where it is left: bringing a page back is for turns alone. */
  test('the strip moved by hand is not pulled back', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    await page.keyboard.press('PageDown');
    await page.mouse.move(640, 400);
    await page.mouse.wheel(150, 0);
    await page.waitForTimeout(1500);
    const off = Math.abs((await pagesSeen(page))[0] ?? 0);
    expect(off).toBeGreaterThan(100);
  });

  /** The right edge that Arabic pages keep in view was taken of the whole strip, which ends in the last page (G17). */
  test('in Arabic a file opens on its first page, and so does the next one', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await withSettings(page, { pageLayout: 'single' }, 'ar');
    await page.goto('/');
    for (const file of [HUNDRED_PAGES, READER]) {
      await page.locator('input[type="file"]').first().setInputFiles(file);
      await page.waitForTimeout(3500);
      expect(await embedPage(page), file).toBe(1);
      const seen = await pagesSeen(page);
      expect(seen.length, file).toBe(1);
      expect(Math.abs(seen[0] ?? 999), file).toBeLessThanOrEqual(8);
    }
  });

  test('pages of different sizes, and a view turned a quarter, are one to a window too', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, READER);
    for (let at = 1; at <= 6; at += 1) {
      expect(await embedPage(page)).toBe(at);
      await expect.poll(async () => (await pagesSeen(page)).length, `page ${at}: alone`).toBe(1);
      await expect.poll(async () => Math.abs((await pagesSeen(page))[0] ?? 999), `page ${at}: in the middle`).toBeLessThanOrEqual(8);
      await page.keyboard.press('PageDown');
      await page.waitForTimeout(400);
    }
    await page.keyboard.press('PageUp');
    await page.waitForTimeout(400);
    expect(await embedPage(page)).toBe(5);
    await page.evaluate(async () => {
      const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
      registry.getPlugin('rotate').provides().rotateForward();
    });
    await page.waitForTimeout(700);
    expect(await embedPage(page), 'turned: the same page').toBe(5);
    await expect.poll(async () => (await pagesSeen(page)).length, 'turned: alone').toBe(1);
  });

  test('a place searched for on another page shows that page alone too', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    // As EmbedPDF's search and its list of comments ask for a place: at the middle of the window.
    await page.evaluate(async () => {
      const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
      registry.getPlugin('scroll').provides().scrollToPage({ pageNumber: 30, pageCoordinates: { x: 60, y: 300 }, alignX: 50, alignY: 25, behavior: 'smooth' });
    });
    // The view glides there for a second and a half, longer on a busy computer, and other pages stand alone in
    // the middle on the way: it is looked at once it has lain still for a second.
    let [at, still] = [-1, 0];
    await expect
      .poll(async () => {
        const { left } = await scrolled(page);
        still = left === at ? still + 1 : 0;
        at = left;
        return still;
      }, { intervals: [250] })
      .toBeGreaterThanOrEqual(4);
    expect((await pagesSeen(page)).map((off) => Math.abs(off) <= 8)).toEqual([true]);
    expect(await embedPage(page)).toBe(30);
  });

  test('a layout chosen while reading keeps the page', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    await page.evaluate(async () => {
      const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
      registry.getPlugin('scroll').provides().scrollToPage({ pageNumber: 40, behavior: 'instant' });
    });
    await expect.poll(() => embedPage(page)).toBe(40);
    await page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Page layout: One page at a time' }).click();
    await page.waitForTimeout(900);
    expect(await embedPage(page)).toBe(40);
    await expect.poll(async () => (await pagesSeen(page)).length).toBe(1);
  });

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

  test('keys pressed faster than the view moves each turn one page', async ({ page, stayLocal: _ }) => {
    // The view reports the page it was on a frame after a turn, and a key
    // pressed in that frame counted from there: Space, then Shift+Space, went
    // from page 3 to page 1 (the click-through on GitHub, 2026-12-31).
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, READER);
    /** One press in each frame the screen draws, which is as fast as a page can be seen to turn. */
    const press = (keys: { key: string; shiftKey?: boolean }[]) =>
      page.evaluate(async (list) => {
        for (const init of list) {
          await new Promise(requestAnimationFrame);
          document.body.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, composed: true }));
        }
      }, keys);
    await press([{ key: ' ' }, { key: ' ' }, { key: ' ' }, { key: ' ' }]);
    await page.waitForTimeout(400);
    expect(await embedPage(page), 'four pages on').toBe(5);
    await press([{ key: ' ', shiftKey: true }, { key: ' ', shiftKey: true }, { key: ' ' }, { key: ' ', shiftKey: true }]);
    await page.waitForTimeout(400);
    expect(await embedPage(page), 'two back, one on, one back').toBe(3);
    // The arrows to the side are EmbedPDF's own turns, and counted from the old page too: Up to page 1, then Right,
    // showed page 3 (once in the whole click-through of version 1.0, 2026-12-31).
    await press([{ key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'ArrowRight' }]);
    await page.waitForTimeout(700);
    expect(await embedPage(page), 'down, up, right').toBe(4);
    await press([{ key: 'ArrowUp' }, { key: 'ArrowUp' }, { key: 'ArrowRight' }]);
    await page.waitForTimeout(700);
    expect(await embedPage(page), 'up twice, right').toBe(3);
    await press([{ key: 'ArrowDown' }, { key: 'ArrowDown' }, { key: 'ArrowLeft' }]);
    await page.waitForTimeout(700);
    expect(await embedPage(page), 'down twice, left').toBe(4);
  });

  test('an arrow to the side waits for the keys pressed before it', async ({ page, stayLocal: _ }) => {
    // Pressed while two keys before it waited for their page, it turned from
    // the page under way and the two were lost: page 1, where it is 3 (row
    // L127, one of 57 runs with random keys, 2027-01-01).
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, READER);
    for (const [keys, expected] of [
      [['ArrowDown', 'PageDown', 'PageDown', 'ArrowLeft'], 3],
      [['Home', 'PageDown', 'ArrowRight', 'PageUp', 'ArrowRight'], 3],
    ] as [string[], number][]) {
      await page.evaluate((list) => {
        for (const key of list) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }));
      }, keys);
      await page.waitForTimeout(1500);
      expect(await embedPage(page), keys.join(', ')).toBe(expected);
    }
  });

  test('keys pressed on a busy computer are done in the order they were pressed', async ({ page, stayLocal: _ }) => {
    // A key pressed while its page is on its way is done a moment later, and on
    // a busy computer the next key was heard before that: Home went to page 1,
    // the Page Down before it turned to page 2, and Arrow Down showed page 3
    // (row L127, 2027-01-01). Here every such moment is a quarter of a second.
    await page.addInitScript(() => {
      const wait = window.setTimeout.bind(window);
      window.setTimeout = ((act: TimerHandler, ms?: number, ...rest: unknown[]) => wait(act, ms || 250, ...rest)) as typeof window.setTimeout;
    });
    await withSettings(page, { pageLayout: 'single' });
    await page.goto('/');
    await openSettled(page, READER);
    /** The second key before the view has moved for the first, the third once it is there. */
    const press = (keys: [string, string, string]) =>
      page.evaluate(async (list) => {
        const down = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }));
        down(list[0]!);
        down(list[1]!);
        for (let frame = 0; frame < 4; frame += 1) await new Promise(requestAnimationFrame);
        down(list[2]!);
      }, keys);
    for (const [keys, expected] of [
      [['End', 'PageDown', 'Home'], 1],
      [['ArrowDown', 'ArrowDown', 'ArrowUp'], 2],
      [['Home', 'PageUp', 'ArrowDown'], 2],
      [['Home', 'PageUp', 'ArrowRight'], 2],
    ] as [[string, string, string], number][]) {
      await press(keys);
      await page.waitForTimeout(1200);
      expect(await embedPage(page), keys.join(', ')).toBe(expected);
    }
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

test('End and Home pressed while Page Up or Page Down still glides are not lost, on a slow computer', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openSettled(page, HUNDRED_PAGES);
  const slow = await page.context().newCDPSession(page);
  await slow.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  // About one press in three was lost at these moments of the glide: eight tries of each.
  for (let round = 0; round < 8; round += 1) {
    const moment = round % 2 === 0 ? 150 : 250;
    await page.keyboard.press('Home');
    await expect.poll(async () => (await settled(page)).top, `Home, round ${round}`).toBe(0);
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await settled(page)).top).toBeGreaterThan(100);
    await page.keyboard.press('PageUp');
    await page.waitForTimeout(moment);
    await page.keyboard.press('End');
    await expect.poll(async () => { const at = await settled(page); return at.maxTop - at.top; }, { message: `End ${moment} ms after Page Up, round ${round}`, timeout: 5_000 }).toBeLessThanOrEqual(1);
    await page.keyboard.press('PageUp');
    await expect.poll(async () => { const at = await settled(page); return at.maxTop - at.top; }).toBeGreaterThan(100);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(moment);
    await page.keyboard.press('Home');
    await expect.poll(async () => (await settled(page)).top, { message: `Home ${moment} ms after Page Down, round ${round}`, timeout: 5_000 }).toBe(0);
  }
  // The key straight after End or Home, at every moment of the tenth of a second in which the browser gave it up.
  for (const wait of [0, 20, 40, 60, 90, 130]) {
    await page.keyboard.press('PageUp');
    await page.waitForTimeout(150);
    await page.keyboard.press('End');
    await page.waitForTimeout(wait);
    await page.keyboard.press('PageUp');
    await expect.poll(async () => { const at = await settled(page); return at.maxTop - at.top; }, { message: `Page Up ${wait} ms after End`, timeout: 5_000 }).toBeGreaterThan(100);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(150);
    await page.keyboard.press('Home');
    await page.waitForTimeout(wait);
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await settled(page)).top, { message: `Page Down ${wait} ms after Home`, timeout: 5_000 }).toBeGreaterThan(100);
  }
  await slow.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  // The person's next move is theirs: a key straight after End goes on from there.
  await page.keyboard.press('End');
  await page.keyboard.press('PageUp');
  await expect.poll(async () => { const at = await settled(page); return at.maxTop - at.top; }).toBeGreaterThan(100);
});

/**
 * Up to half a second after End or Home a slow and busy computer gave up the
 * next key as well: Shift+Space after End did nothing about one time in ten
 * (G12, 2026-12-31). It cannot be made to happen each time, so this asks what
 * cures it: in that time ZOOD moves the pages itself, and later the browser.
 */
test('the key after End or Home is done by ZOOD until the pages have long been still, Shift+Space too', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openSettled(page, HUNDRED_PAGES);
  await page.evaluate(() => {
    // After ZOOD's own listener, which was there first.
    window.addEventListener('keydown', (event) => { (window as Any).taken = event.defaultPrevented; }, true);
  });
  const taken = () => page.evaluate(() => (window as Any).taken as boolean);
  for (const wait of [0, 150, 450, 800]) {
    for (const key of ['Shift+Space', 'PageUp'] as const) {
      await page.keyboard.press('End');
      await page.waitForTimeout(wait);
      await page.keyboard.press(key);
      expect(await taken(), `${key} ${wait} ms after End`).toBe(true);
      const at = await settled(page);
      expect(at.maxTop - at.top, `${key} ${wait} ms after End`).toBeGreaterThan(100);
      expect(at.maxTop - at.top, `${key} ${wait} ms after End: one screen`).toBeLessThan(1000);
    }
    await page.keyboard.press('Home');
    await page.waitForTimeout(wait);
    await page.keyboard.press('Space');
    expect(await taken(), `Space ${wait} ms after Home`).toBe(true);
    const at = await settled(page);
    expect(at.top, `Space ${wait} ms after Home`).toBeGreaterThan(100);
    expect(at.top, `Space ${wait} ms after Home: one screen`).toBeLessThan(1000);
  }
  // Long after, the key is the browser's again, which glides.
  await page.waitForTimeout(2500);
  await page.keyboard.press('Space');
  expect(await taken()).toBe(false);
  expect((await settled(page)).top).toBeGreaterThan(1000);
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
      // Pressed while Page Up is still gliding, End is taken over by that glide in Chrome: at rest first, as above.
      await settled(page);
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
    // The words 0.4.45 shipped for the box (`nav.pageRange`).
    const hint = page.getByRole('toolbar').getByText('Type a page from 1 to 6', { exact: true });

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
    // On a Mac ⌘G is the next match, and Go to page is ⇧⌘N.
    await runsOn(page, 'Win32');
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

test.describe('thumbnails', () => {
  test('a click on a page\'s thumbnail goes to that page', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    await expect.poll(async () => (await thumbnails(page)).length).toBeGreaterThanOrEqual(3);
    const third = (await thumbnails(page))[2]!;
    await page.mouse.click(third.x, third.y);
    await expect.poll(() => embedPage(page)).toBe(3);
    await expect(documentStatus(page)).toContainText('Page 3 of 6');
    const first = (await thumbnails(page))[0]!;
    await page.mouse.click(first.x, first.y);
    await expect.poll(() => embedPage(page)).toBe(1);
  });
});

test.describe('links and bookmarks', () => {
  /** A place on page 1 of the made-up file, given in points from the page's top left corner. */
  const onFirstPage = async (page: Page, x: number, y: number) => {
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    return { x: box.x + x * zoom, y: box.y + y * zoom };
  };
  const goToLink = (page: Page) => page.locator('embedpdf-container').getByRole('button', { name: 'Go to Link' });

  test('one click follows a link to its page, and Alt+Left and Alt+Right go back and forward', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    const link = await onFirstPage(page, 90, 37);
    // It used to select the link, with Delete and "Go to Link" in a bar beside it: two clicks to follow a table of contents.
    await page.mouse.click(link.x, link.y);
    await expect.poll(() => embedPage(page)).toBe(5);
    await expect(goToLink(page)).toHaveCount(0);
    await settled(page);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => embedPage(page)).toBe(1);
    await expect.poll(async () => (await scrolled(page)).top).toBeLessThanOrEqual(16);
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => embedPage(page)).toBe(5);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => embedPage(page)).toBe(1);
    // Nowhere further back: the key does nothing, and does not leave the app.
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForTimeout(300);
    expect(await embedPage(page)).toBe(1);
    await expect(documentStatus(page)).toContainText('Page 1 of 6');
  });

  test('a link to an address asks before it opens, and Alt+click selects a link to change it', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    const link = await onFirstPage(page, 210, 37);
    await page.mouse.click(link.x, link.y);
    const question = page.getByRole('dialog', { name: 'Open this link?' });
    await expect(question.locator('.link-address')).toHaveText('https://example.org/reader');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    expect(await embedPage(page)).toBe(1);

    await page.keyboard.down('Alt');
    await page.mouse.click(link.x, link.y);
    await page.keyboard.up('Alt');
    await expect(goToLink(page)).toBeVisible();
    await expect(question).toBeHidden();
  });

  test('a bookmark goes to its page, Go to page and the page box too, and Alt+Left returns from each', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    await page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Bookmarks' }).click();
    const pane = page.locator('.pane-start');
    await pane.getByText('الفاتورة').click();
    await expect.poll(() => embedPage(page)).toBe(4);
    await pane.getByText('الصفحة الأخيرة').click();
    await expect.poll(() => embedPage(page)).toBe(6);
    await pane.getByText('الصفحة المدوّرة').click();
    await expect.poll(() => embedPage(page)).toBe(2);
    await settled(page);

    const box = page.getByRole('toolbar').getByLabel('Current page');
    await box.fill('6');
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(6);
    await settled(page);
    // The keyboard back on the pages, as after a click on them.
    const at = await overPages(page);
    await page.mouse.click(at.x, at.y);
    // Back along the way come: 2, then 6, then 4, then where the file opened.
    for (const expected of [2, 6, 4, 1]) {
      await page.keyboard.press('Alt+ArrowLeft');
      await expect.poll(() => embedPage(page), `back to ${expected}`).toBe(expected);
    }
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => embedPage(page)).toBe(4);
  });

  test('back at a short last page, the toolbar names it and not the page before, which is whole on screen too', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    const box = page.getByRole('toolbar').getByLabel('Current page');
    for (const n of ['6', '2']) {
      await box.fill(n);
      await box.press('Enter');
      await expect.poll(() => embedPage(page)).toBe(Number(n));
      await settled(page);
    }
    const at = await overPages(page);
    await page.mouse.click(at.x, at.y);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(box).toHaveValue('6');
    await page.waitForTimeout(1500);
    await expect(box).toHaveValue('6');
    // Moved by hand, it says the page seen best again.
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -5000);
    await expect(box).toHaveValue('1');
  });

  for (const how of ['the wheel', 'Page Down'] as const) {
    test(`turned by ${how} after a page asked for in the box, the box follows though EmbedPDF takes itself to be on its way`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openSettled(page, corpus('generated/perf-text-100-pages.pdf'));
      await page.waitForTimeout(3000);
      const box = page.getByRole('toolbar').getByLabel('Current page');
      await box.fill('40');
      await box.press('Enter');
      await expect.poll(() => pageOnScreen(page, 100)).toBe(40);
      await page.waitForTimeout(1500);
      // EmbedPDF misses the end of its way there now and then, on a busy computer: put in that state here.
      await page.evaluate(async () => {
        const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getPlugin(id: string): Any }> }).registry;
        registry.getPlugin('scroll').startPageChange(registry.getPlugin('document-manager').provides().getActiveDocumentId(), 40);
      });
      const at = await overPages(page);
      if (how === 'the wheel') {
        await page.mouse.move(at.x, at.y);
        await page.mouse.wheel(0, 6000);
      } else {
        await page.mouse.click(at.x, at.y);
        for (let press = 0; press < 8; press += 1) {
          await page.keyboard.press('PageDown');
          await page.waitForTimeout(250);
        }
      }
      await page.waitForTimeout(1500);
      const there = await pageOnScreen(page, 100);
      expect(there).toBeGreaterThan(41);
      const said = Number(await box.inputValue());
      expect(Math.abs(said - there), `on screen ${there}, the box says ${said}`).toBeLessThanOrEqual(1);
    });
  }

  test('a view made less tall, as by a message above the pages, does not take back a scroll', async ({ page, stayLocal: _ }) => {
    // Opened at the width of the page, as a file is, unless that blows it up past 150 %.
    await withSettings(page, { openZoom: 'fit-width' });
    await page.setViewportSize({ width: 1150, height: 760 });
    await page.goto('/');
    await openSettled(page, corpus('generated/perf-text-100-pages.pdf'));
    await page.waitForTimeout(3000);
    // 150 ms after the change EmbedPDF put the view where it last knew it to be. A scroll of that moment was lost.
    await page.evaluate(() => {
      const was = Element.prototype.scrollTo as (this: Element, ...to: unknown[]) => void;
      Element.prototype.scrollTo = function (this: Element, ...to: unknown[]) {
        const seen = globalThis as unknown as { __back?: number };
        if ((to[0] as ScrollToOptions | undefined)?.behavior === 'instant') seen.__back = (seen.__back ?? 0) + 1;
        was.apply(this, to);
      };
    });
    const zoom = await embedZoom(page);
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: size.height - 41 });
    await page.waitForTimeout(800);
    expect(await embedZoom(page)).toBe(zoom);
    expect(await page.evaluate(() => (globalThis as unknown as { __back?: number }).__back ?? 0), 'times the view was put back').toBe(0);
    // Another width, and the pages are fitted to it as before (the tools' side gives way here, so the view is wider).
    await page.setViewportSize({ width: size.width - 200, height: size.height - 41 });
    await expect.poll(() => embedZoom(page)).not.toBe(zoom);
  });

  test('with several pages on screen at once, the page box and Previous page name the page asked for', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, corpus('generated/perf-text-100-pages.pdf'));
    const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true }).first();
    for (let n = 0; n < 8 && (await embedZoom(page)) > 0.3; n += 1) {
      await zoomOut.click();
      await page.waitForTimeout(200);
    }
    const box = page.getByRole('toolbar').getByLabel('Current page');
    await box.fill('100');
    await box.press('Enter');
    await page.waitForTimeout(3000);
    await expect(box).toHaveValue('100');
    for (const expected of ['99', '98']) {
      await page.getByRole('button', { name: 'Previous page', exact: true }).click();
      await page.waitForTimeout(1500);
      await expect(box).toHaveValue(expected);
    }
    for (const expected of ['99', '100']) {
      await page.getByRole('button', { name: 'Next page', exact: true }).click();
      await page.waitForTimeout(1500);
      await expect(box).toHaveValue(expected);
    }
  });
});

test.describe('text: selecting with the mouse', () => {
  test('a double click takes the word, a triple click the line, Shift+click reaches further, and each copies as it reads', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, INVOICE);
    await showWholePage(page);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    const runs = await runsOf(page);
    const at = (run: Run) => ({ x: box.x + (run.x + run.w / 2) * zoom, y: box.y + (run.y + run.h / 2) * zoom });
    // The invoice's number, a Latin word and digits in an Arabic line.
    const number = runs.find((run) => run.n > 6 && run.w > 60)!;
    const word = at(number);

    await page.mouse.dblclick(word.x, word.y);
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    // PDFium has these letters as "-2026-0042INV": copied so until the order became the core's.
    expect(await copied(page)).toBe('INV-2026-0042');

    // The third click: the whole line, not the part of it whose letters are as tall as the one clicked.
    await page.mouse.click(word.x, word.y, { clickCount: 3 });
    await expect.poll(async () => ((await selectionOf(page))?.end.index ?? 0) - ((await selectionOf(page))?.start.index ?? 0)).toBeGreaterThan(20);
    expect(await copied(page)).toBe('رقم الفاتورة: INV-2026-0042');

    // A click beside the text lets go of it.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40);
    await expect.poll(() => selectionOf(page)).toBeNull();

    // The word again, then Shift+click three lines down: everything between, digits the right way round.
    await page.waitForTimeout(600);
    await page.mouse.dblclick(word.x, word.y);
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    const start = (await selectionOf(page))!.start.index;
    const further = runs.find((run) => run.y > number.y + 100 && run.start > number.start + 100)!;
    const there = { x: box.x + further.ink.x * zoom, y: box.y + further.ink.y * zoom };
    // Straight after the double click, as the hand does it: it was taken for a triple click, and selected the line clicked.
    await page.keyboard.down('Shift');
    await page.mouse.click(there.x, there.y);
    await page.keyboard.up('Shift');
    // To the letter clicked, from where the word starts.
    await expect.poll(async () => (await selectionOf(page))?.end.index).toBe(further.start + Math.floor(further.n / 2));
    expect((await selectionOf(page))!.start.index).toBe(start);
    const reached = await copied(page);
    expect(reached.split('\n').slice(0, 3)).toEqual(['INV-2026-0042', 'التاريخ: ١٦ سبتمبر ٢٠٢٦', 'العميل: شركة زود للتقنية']);

    // Shift+click before its start reaches back instead.
    await page.keyboard.down('Shift');
    await page.mouse.click(box.x + runs[0]!.ink.x * zoom, box.y + runs[0]!.ink.y * zoom);
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await selectionOf(page))?.start.index).toBe(runs[0]!.start + Math.floor(runs[0]!.n / 2));
    expect((await copied(page)).split('\n').slice(0, 2)).toEqual(['فاتورة ضريبية مبسطة', 'رقم الفاتورة: INV-2026-0042']);
  });

  test('a double click takes the whole word where a browser wrote its dotted letters as dots and a body', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    // Page 1 is a page Chrome printed in Noto Naskh Arabic: PDFium has the dots of ت, ن, ش, ق and ئ
    // for the letter, a box two points wide with a gap either side. "المستندات" was taken as
    // "المستندا" from its first letter and as "ت" from its last; "قارئ آخر" as four pieces.
    await openSettled(page, READER);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    const runs = await runsOf(page);
    let first = true;
    for (const word of ['المستندات', 'دون', 'وأشكال', 'قارئ', 'آخر']) {
      const place = await wordBox(READER, word);
      // The word's letters as the view has them, from the right.
      const letters = runs
        .filter((run) => {
          const [x, y] = [run.x + run.w / 2, run.y + run.h / 2];
          return x > place.x && x < place.x + place.width && y > place.y - 8 && y < place.y + place.height + 8;
        })
        .sort((a, b) => b.x - a.x);
      expect(letters.length, word).toBeGreaterThan(1);
      // Its first letter, then its last.
      for (const letter of [letters[0]!, letters[letters.length - 1]!]) {
        // A click in the margin above the heading lets go of the word before — half a second after it, or it is the third click of a triple click.
        await page.waitForTimeout(600);
        await page.mouse.click(box.x + box.width / 2, box.y + 12 * zoom);
        await expect.poll(() => selectionOf(page)).toBeNull();
        await page.mouse.dblclick(box.x + letter.ink.x * zoom, box.y + letter.ink.y * zoom);
        await expect.poll(() => selectionOf(page)).not.toBeNull();
        // The page's words are read at the first press on it: the first word is whole a moment later, every other at once.
        if (first) await expect.poll(() => copied(page), { message: word, timeout: 8000 }).toBe(word);
        else expect(await copied(page), word).toBe(word);
        first = false;
      }
    }
  });

  test('a right click on the pages offers Copy and Select all', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, INVOICE);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    const number = (await runsOf(page)).find((run) => run.n > 6 && run.w > 60)!;
    const word = { x: box.x + (number.x + number.w / 2) * zoom, y: box.y + (number.y + number.h / 2) * zoom };
    const menu = page.getByRole('menu', { name: 'Text on the page' });

    // Nothing selected: Copy is there, greyed.
    await page.mouse.click(word.x, word.y, { button: 'right' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy', 'Select all']);
    await expect(menu.getByRole('menuitem', { name: 'Copy' })).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    // A word selected: the right click keeps it selected, and Copy copies it.
    await page.mouse.dblclick(word.x, word.y);
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    await page.mouse.click(word.x, word.y, { button: 'right' });
    expect(await selectionOf(page)).not.toBeNull();
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await menu.getByRole('menuitem', { name: 'Copy' }).click();
    await expect.poll(() => clipboard(page)).toBe('INV-2026-0042');
    await expect(menu).toBeHidden();

    // Select all from the menu, then the menu's Copy: the page as the corpus reads it.
    await page.mouse.click(word.x, word.y, { button: 'right' });
    await menu.getByRole('menuitem', { name: 'Select all' }).click();
    await page.mouse.click(word.x, word.y, { button: 'right' });
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await menu.getByRole('menuitem', { name: 'Copy' }).click();
    await expect.poll(() => clipboard(page)).not.toBe('');
    const all = await clipboard(page);
    const lines = truth('chrome-cairo-mixed-invoice').trim().split('\n');
    expect(all.split('\n').slice(0, 4)).toEqual(lines.slice(0, 4));
    for (const amount of ['1,200.00', '1,800.00', '3,000.00', '450.00', '3,450.00', 'Thank you for your business']) expect(all).toContain(amount);
  });

  /** The lines of a page as PDFium's runs lie: each one's left and right ends and its middle height, top to bottom, in points. */
  const linesOf = (runs: readonly Run[]) => {
    const lines: { left: number; right: number; y: number; letters: number }[] = [];
    for (const run of runs) {
      const y = run.y + run.h / 2;
      const line = lines.find((candidate) => Math.abs(candidate.y - y) < 7);
      if (line) {
        line.left = Math.min(line.left, run.x);
        line.right = Math.max(line.right, run.x + run.w);
        line.letters += run.n;
      } else lines.push({ left: run.x, right: run.x + run.w, y, letters: run.n });
    }
    return lines.sort((a, b) => a.y - b.y);
  };

  test('a drag over Arabic lines, from the right end of the first to the left end of the last, selects those lines', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    // The three lines of the first paragraph, under the heading.
    const lines = linesOf(await runsOf(page)).filter((line) => line.letters > 30);
    const [first, , third] = lines;
    // PDFium counts each of these lines from its left: the drag used to take
    // the last word of the first line, the second line, and a letter of the third.
    await page.mouse.move(box.x + (first!.right - 3) * zoom, box.y + first!.y * zoom);
    await page.mouse.down();
    await page.mouse.move(box.x + (third!.left + 3) * zoom, box.y + third!.y * zoom, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    const text = await copied(page);
    const { Document } = await core();
    const doc = Document.open(new Uint8Array(readFileSync(THREE_PAGES)));
    try {
      const body = doc.extract_text(0).trim().split('\n');
      // Line 0 is the heading; the next three are the paragraph's.
      expect(text.split('\n').map(words)).toEqual(body.slice(1, 4).map(words));
    } finally {
      doc.free();
    }

    // A double click takes the whole word where the file cuts it in two pieces, and a triple click the whole line.
    const heading = linesOf(await runsOf(page))[0]!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40);
    await page.waitForTimeout(600);
    await page.mouse.dblclick(box.x + (heading.right - 12) * zoom, box.y + heading.y * zoom);
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    expect(await copied(page)).toBe('الفصل');
    await page.mouse.click(box.x + (heading.right - 12) * zoom, box.y + heading.y * zoom, { clickCount: 3 });
    await expect.poll(async () => ((await selectionOf(page))?.end.index ?? 0) - ((await selectionOf(page))?.start.index ?? 0)).toBeGreaterThan(12);
    expect(words(await copied(page))).toBe('الفصل الأول: لماذا وراق؟');
  });

  test('a drag to the left end of an Arabic line that ends with a number takes the number whole, forwards and backwards', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, DATED);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    const [first, , third] = linesOf(await runsOf(page));
    const right = { x: box.x + (first!.right - 3) * zoom, y: box.y + first!.y * zoom };
    const left = { x: box.x + (third!.left + 3) * zoom, y: box.y + third!.y * zoom };
    const want = ['فاتورة ضريبية مبسطة', 'رقم الفاتورة: INV-2026-0042', 'التاريخ: ١٦ سبتمبر ٢٠٢٦'];
    // The third line's left end is the "٢" its year begins with, and the year
    // is read from there to the right: the selection stopped at that digit in
    // the count, and "٠٢٦" stayed out of it and out of the copy.
    await page.mouse.move(right.x, right.y);
    await page.mouse.down();
    await page.mouse.move(left.x, left.y, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    expect((await copied(page)).split('\n').map(words)).toEqual(want);

    // The same lines, dragged from the end back to the start.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40);
    await page.waitForTimeout(600);
    await page.mouse.move(left.x, left.y);
    await page.mouse.down();
    await page.mouse.move(right.x, right.y, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    expect((await copied(page)).split('\n').map(words)).toEqual(want);
  });

  test('a drag that ends past the end of a line, in the margin, selects to the end of that line', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    const [first, , third] = linesOf(await runsOf(page)).filter((line) => line.letters > 30);
    // Two moves of the pointer, as a quick hand makes: off the first letters,
    // then straight into the left margin beside the third line. Nothing is
    // under the pointer there, and the selection stayed at the first letters.
    await page.mouse.move(box.x + (first!.right - 3) * zoom, box.y + first!.y * zoom);
    await page.mouse.down();
    await page.mouse.move(box.x + (first!.right - 14) * zoom, box.y + (first!.y + 3) * zoom, { steps: 2 });
    await page.mouse.move(box.x + (third!.left - 25) * zoom, box.y + third!.y * zoom, { steps: 2 });
    await page.mouse.up();
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    const { Document } = await core();
    const doc = Document.open(new Uint8Array(readFileSync(THREE_PAGES)));
    try {
      expect((await copied(page)).split('\n').map(words)).toEqual(doc.extract_text(0).trim().split('\n').slice(1, 4).map(words));
    } finally {
      doc.free();
    }
  });

  test('and a line of marked letters is selected to its last mark', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    // The last two characters of the second line have only the box of the mark
    // under them, below the line: they were a line of their own, and the line
    // selected to its end stopped before them.
    await openSettled(page, MARKED);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    // The lines by their whole letters (the boxes as tall as the type), not by the marks.
    const [one, two] = linesOf((await runsOf(page)).filter((run) => run.h > 30));
    await page.mouse.move(box.x + (one!.right - 2) * zoom, box.y + one!.y * zoom);
    await page.mouse.down();
    await page.mouse.move(box.x + (one!.right - 14) * zoom, box.y + (one!.y + 3) * zoom, { steps: 2 });
    await page.mouse.move(box.x + (two!.left - 40) * zoom, box.y + two!.y * zoom, { steps: 2 });
    await page.mouse.up();
    await expect.poll(() => selectionOf(page)).not.toBeNull();
    const { Document } = await core();
    const doc = Document.open(new Uint8Array(readFileSync(MARKED)));
    try {
      const lines = doc.extract_text(0).trim().split('\n').slice(0, 2).map(words);
      expect(lines[1]).toBe('قَرَأَ عَبْدُ اللهِ الْكِتَابَ الْجَدِيدَ فِي الْمَكْتَبَةِ');
      expect((await copied(page)).split('\n').map(words)).toEqual(lines);
    } finally {
      doc.free();
    }
  });

  test('a drag from one page into the next copies the end of the one and the start of the other', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    // Down until the gap between pages 1 and 2 is on screen.
    const over = await overPages(page);
    await page.mouse.move(over.x, over.y);
    await page.mouse.wheel(0, 520);
    await settled(page);
    const boxes = await pageBoxes(page);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    const zoom = await embedZoom(page);
    // (Its first letter is 3 points wide: 3 points in was the edge between two letters.)
    // From the right end of page 1's last line to the left end of page 2's first, as Arabic is read.
    const from = linesOf(await runsOf(page, 0)).at(-1)!;
    const to = linesOf(await runsOf(page, 1))[0]!;
    const start = { x: boxes[0]!.x + (from.right - 1.5) * zoom, y: boxes[0]!.y + from.y * zoom };
    const end = { x: boxes[1]!.x + (to.left + 3) * zoom, y: boxes[1]!.y + to.y * zoom };
    expect(start.y).toBeGreaterThan(120);
    expect(end.y).toBeLessThan(page.viewportSize()!.height - 20);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 25 });
    await page.mouse.up();
    await expect.poll(async () => (await selectionOf(page))?.end.page).toBe(1);
    expect((await selectionOf(page))!.start.page).toBe(0);

    const text = await copied(page);
    const { Document } = await core();
    const doc = Document.open(new Uint8Array(readFileSync(THREE_PAGES)));
    try {
      const pageOne = doc.extract_text(0).trim().split('\n');
      const pageTwo = doc.extract_text(1).trim().split('\n');
      // The last line of page 1 as the core reads it, then the first line of page 2.
      expect(text.split('\n').map(words)).toEqual([words(pageOne.at(-1)!), words(pageTwo[0]!)]);
    } finally {
      doc.free();
    }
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

test.describe('viewing: zoom', () => {
  // "Fit width", the choice the app comes with, opened an A4 file as the whole
  // page in a middle-sized window, the desktop app's first one among them
  // (1280 by 820): whether the width would blow the page up was judged on the
  // width there was before the thumbnails took theirs.
  // The thumbnails come later still on a slow computer.
  for (const [width, height, slower] of [
    [1280, 820, 1],
    [1366, 768, 1],
    [1400, 1000, 1],
    [1280, 820, 6],
  ] as const) {
    test(`an A4 file opens as wide as its room in a window of ${width} by ${height}${slower > 1 ? ', on a slow computer too' : ''}`, async ({ page, stayLocal: _ }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      if (slower > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slower });
      await openSettled(page, THREE_PAGES);
      const opened = await embedZoom(page);
      const { top, maxLeft } = await scrolled(page);
      expect(top).toBeLessThanOrEqual(16);
      expect(maxLeft).toBe(0);
      // The Fit width command, pressed now, has nothing left to widen.
      await viewMenu(page).click();
      await page.getByRole('menu').getByText('Fit width', { exact: true }).click();
      await page.waitForTimeout(600);
      expect(opened).toBeCloseTo(await embedZoom(page), 2);
    });
  }

  test('a small page is still shown whole, not blown up to the width of the window', async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto('/');
    await openSettled(page, SMALL_PAGE);
    const box = await pageBox(page);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(820);
  });

  test('Ctrl and the wheel zoom a step a notch and the same back, and a pinch a little at a time', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    const at = await overPages(page);
    await page.mouse.move(at.x, at.y);
    const start = await embedZoom(page);
    const wheel = async (delta: number, times = 1) => {
      await page.keyboard.down('Control');
      for (let move = 0; move < times; move += 1) await page.mouse.wheel(0, delta);
      await page.keyboard.up('Control');
      // The viewer settles on the new size a moment after the wheel stops.
      await page.waitForTimeout(500);
      return embedZoom(page);
    };
    // A notch of a mouse wheel is 100. It used to double the zoom…
    const larger = await wheel(-100);
    expect(larger / start).toBeGreaterThan(1.1);
    expect(larger / start).toBeLessThan(1.35);
    expect(Math.abs((await wheel(100)) - start)).toBeLessThan(0.02);
    // …and one notch the other way dropped the page to its smallest size, 20%.
    const smaller = await wheel(100);
    expect(smaller / start).toBeGreaterThan(0.75);
    expect(smaller / start).toBeLessThan(0.92);
    // A pinch on a touchpad is a run of small moves: a little each.
    const pinched = await wheel(-4, 5);
    expect(pinched / smaller).toBeGreaterThan(1.1);
    expect(pinched / smaller).toBeLessThan(1.4);
  });

  test('the View menu and the keys fit the width, fit the page, and show the actual size', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    const choose = async (name: string) => {
      await viewMenu(page).click();
      // By its words: an item's name also holds its keys.
      await page.getByRole('menu').getByText(name, { exact: true }).click();
      await page.waitForTimeout(600);
      return embedZoom(page);
    };
    const key = async (keys: string) => {
      await page.keyboard.press(keys);
      await page.waitForTimeout(600);
      return embedZoom(page);
    };
    expect(await choose('Actual size')).toBe(1);
    const width = await choose('Fit width');
    const whole = await choose('Fit page');
    expect(width).toBeGreaterThan(whole);
    // Fit page: all of the page is on screen.
    const box = await pageBox(page);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    // The keys the list of shortcuts gives for the same.
    expect(await key('ControlOrMeta+1')).toBe(width);
    expect(await key('ControlOrMeta+0')).toBe(whole);
    const more = await key('ControlOrMeta+=');
    expect(more).toBeGreaterThan(whole);
    expect(await key('ControlOrMeta+-')).toBeLessThan(more);
  });
});

test.describe('viewing: the view turned', () => {
  /** How many quarter turns clockwise the view is turned. */
  const turns = (page: Page) =>
    page.evaluate(async () => {
      const registry: Any = await (document.querySelector('embedpdf-container') as Any).registry;
      const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
      return registry.getPlugin('rotate').provides().forDocument(doc.id).getRotation() as number;
    });

  test('the page menu turns the view a quarter, and a double click, a triple click and the search are where the words now are', async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openSettled(page, READER);
    const upright = await pageBox(page);
    expect(upright.height).toBeGreaterThan(upright.width);
    // The page's height in points: what its width on screen is once it is turned.
    const tall = upright.height / (await embedZoom(page));
    const embed = page.locator('embedpdf-container');
    const turn = async (way: 'Rotate Clockwise' | 'Rotate Counter-Clockwise') => {
      await embed.getByRole('button', { name: 'Page Settings' }).click();
      await embed.getByRole('menuitem', { name: way, exact: true }).click();
    };

    // The viewer's own bar has the page menu: View › Markup toolbar shows it.
    await viewMenu(page).click();
    await page.getByRole('menuitemcheckbox', { name: 'Markup toolbar' }).click();
    await turn('Rotate Clockwise');
    await expect.poll(() => turns(page)).toBe(1);
    await expect.poll(async () => (await pageBox(page)).width).toBeGreaterThan(upright.height * 0.9);
    await page.waitForTimeout(1200);
    const box = await pageBox(page);
    const zoom = await embedZoom(page);
    expect(box.width).toBeGreaterThan(box.height);
    // A place of the page as stored, on the page as it now lies: its top is at the right.
    const onScreen = (x: number, y: number) => ({ x: box.x + (tall - y) * zoom, y: box.y + x * zoom });

    // "المستندات", a word with letters PDFium has only the dots of: whole from its first letter and from its last.
    const place = await wordBox(READER, 'المستندات');
    const letters = (await runsOf(page))
      .filter((run) => {
        const [x, y] = [run.x + run.w / 2, run.y + run.h / 2];
        return x > place.x && x < place.x + place.width && y > place.y - 8 && y < place.y + place.height + 8;
      })
      .sort((a, b) => b.x - a.x);
    expect(letters.length).toBeGreaterThan(1);
    for (const letter of [letters[0]!, letters[letters.length - 1]!]) {
      const at = onScreen(letter.ink.x, letter.ink.y);
      await page.mouse.dblclick(at.x, at.y);
      await expect.poll(() => selectionOf(page)).not.toBeNull();
      await expect.poll(() => copied(page), { timeout: 8000 }).toBe('المستندات');
      await page.waitForTimeout(600);
    }
    // The third click takes the line, which runs down the screen.
    const last = onScreen(letters[letters.length - 1]!.ink.x, letters[letters.length - 1]!.ink.y);
    await page.mouse.click(last.x, last.y, { clickCount: 3 });
    await expect.poll(async () => words(await copied(page)), { timeout: 8000 }).toBe('وراق محرّر ملفات PDF مفتوح المصدر يعمل دون حساب، ويحفظ المستندات على جهاز المستخدم');

    // The search marks the word where it lies now: the word's box, turned with the page.
    await find(page, 'المستندات');
    await expect.poll(async () => (await searchOf(page)).total).toBeGreaterThan(0);
    await page.waitForTimeout(1200);
    const now = await pageBox(page);
    const scale = await embedZoom(page);
    const expected = { x: now.x + (tall - place.y - place.height) * scale, y: now.y + place.x * scale, width: place.height * scale, height: place.width * scale };
    const marks = await page.evaluate(() => {
      const root = document.querySelector('embedpdf-container')!.shadowRoot!;
      return [...root.querySelectorAll('div')]
        .filter((element) => getComputedStyle(element).mixBlendMode === 'multiply')
        .map((element) => element.getBoundingClientRect())
        .map((mark) => ({ x: mark.x, y: mark.y, width: mark.width, height: mark.height }));
    });
    const over = marks.filter(
      (mark) => Math.abs(mark.x - expected.x) < 4 && Math.abs(mark.y - expected.y) < 4 && Math.abs(mark.width - expected.width) < 4 && Math.abs(mark.height - expected.height) < 4,
    );
    expect(over, `a mark at ${JSON.stringify(expected)} among ${JSON.stringify(marks.slice(0, 4))}`).toHaveLength(1);
    await page.keyboard.press('Escape');

    // And back: the page stands as it did.
    await turn('Rotate Counter-Clockwise');
    await expect.poll(() => turns(page)).toBe(0);
    await expect.poll(async () => (await pageBox(page)).height).toBeGreaterThan((await pageBox(page)).width);
  });
});

test.describe('search', () => {
  test('finds Arabic however it is written, steps with F3 and Shift+F3, and Esc closes it', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    // With a doubled letter's mark, a stretch between letters, full marks, either hamza, either case: the same places.
    for (const [text, total] of [
      ['وراق', 7],
      ['ورّاق', 7],
      ['وراـق', 7],
      ['محرر', 3],
      ['مُحَرِّر', 3],
      ['الاول', 1],
      ['الأول', 1],
      ['pdf', 6],
      ['PDF', 6],
    ] as const) {
      await find(page, text);
      await expect.poll(async () => (await searchOf(page)).total, text).toBe(total);
    }
    await find(page, 'وراق');
    await expect.poll(async () => (await searchOf(page)).total).toBe(7);
    const from = (await searchOf(page)).at;
    await page.keyboard.press('F3');
    await expect.poll(async () => (await searchOf(page)).at).toBe(from + 1);
    await page.keyboard.press('F3');
    await expect.poll(async () => (await searchOf(page)).at).toBe(from + 2);
    await page.keyboard.press('Shift+F3');
    await expect.poll(async () => (await searchOf(page)).at).toBe(from + 1);

    // Esc in the field: the search closes and the pages have the keyboard. It did nothing.
    expect(await inSearchField(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => inSearchField(page)).toBe(false);
    await expect(page.locator('embedpdf-container').getByPlaceholder('Search')).toHaveCount(0);
    const before = await scrolled(page);
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await scrolled(page)).top).toBeGreaterThan(before.top);
  });

  test('on pages turned three ways, each match is marked where its word is', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, READER);
    await find(page, 'الفصل');
    await expect.poll(async () => (await searchOf(page)).total).toBe(4);
    const { places } = await searchOf(page);
    // Page 1 upright; pages 2, 3 and 5 turned a quarter, a half and three quarters.
    expect(places.map((place) => place.page)).toEqual([0, 1, 2, 4]);
    for (const place of places) {
      // The box of the match lies over letters of that page, as the view measures them.
      const runs = await runsOf(page, place.page);
      const under = runs.filter((run) => run.x < place.x + place.w && run.x + run.w > place.x && run.y < place.y + place.h && run.y + run.h > place.y);
      expect(under.length, `page ${place.page + 1}`).toBeGreaterThan(0);
    }
    // Next goes through them in order.
    for (const expected of [2, 3, 5]) {
      await page.keyboard.press('F3');
      await expect.poll(() => embedPage(page), `to page ${expected}`).toBe(expected);
    }
  });

  test('in a hundred pages the matches are counted while the pages still scroll', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    await find(page, 'وراق');
    // The pages answer the wheel while the search runs or once it is in.
    const at = await overPages(page);
    await page.mouse.move(at.x, at.y);
    // When the matches come in, the view goes to the first one. Once on GitHub that fell in the same moment as
    // the turn of the wheel and took its place: then the wheel is turned once more, as a person would.
    const wheelMoves = async () => {
      const before = await scrolled(page);
      await page.mouse.wheel(0, 600);
      return expect.poll(async () => (await scrolled(page)).top).toBeGreaterThan(before.top);
    };
    await wheelMoves().catch(async () => {
      expect((await searchOf(page)).total, 'the matches came in while the wheel was turned').toBeGreaterThan(0);
      await wheelMoves();
    });
    // Every page has the word more than once.
    await expect.poll(async () => (await searchOf(page)).total, { timeout: 30_000 }).toBeGreaterThanOrEqual(100);
    const from = (await searchOf(page)).at;
    await page.keyboard.press('F3');
    await expect.poll(async () => (await searchOf(page)).at).not.toBe(from);
  });
});

test.describe('the keys in the list of shortcuts', () => {
  test('each does in the page view what the list says', async ({ page, stayLocal: _ }) => {
    await runsOn(page, 'Win32');
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    const at = await overPages(page);

    // The list names the keys this spec proves, the newer ones with them.
    await page.getByRole('menubar').getByRole('menuitem', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const [keys, action] of [
      ['Ctrl+A', 'Select all the text, on every page'],
      ['Alt+Left', 'Back to where a link or a jump to a page was made from'],
      ['Alt+Right', 'Forward again after going back'],
      ['Delete', 'Remove the selected mark, text box or signature'],
      ['Esc', 'Close bar or dialog, or put the drawing tool away'],
    ] as const) {
      await expect(list.getByRole('row', { name: `${keys} ${action}`, exact: true })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();

    // Ctrl+O: the file picker.
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('ControlOrMeta+o');
    await chooser;

    // Ctrl+G and Ctrl+Shift+N: Go to page, and Esc closes it.
    const goTo = page.getByRole('dialog', { name: 'Go to page' });
    for (const keys of ['Control+g', 'ControlOrMeta+Shift+N']) {
      await page.keyboard.press(keys);
      await expect(goTo, keys).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(goTo).toBeHidden();
    }

    // F10: the keyboard to the menu bar.
    await page.keyboard.press('F10');
    await expect(page.getByRole('menubar').getByRole('menuitem').first()).toBeFocused();
    await page.mouse.click(at.x, at.y);

    // F4: the Pages panel away and back.
    await expect.poll(async () => (await thumbnails(page)).length).toBeGreaterThanOrEqual(3);
    const pagesPanel = async () => {
      await viewMenu(page).click();
      const checked = await page.getByRole('menuitemcheckbox', { name: 'Pages panel' }).getAttribute('aria-checked');
      await page.keyboard.press('Escape');
      await page.mouse.click(at.x, at.y);
      return checked;
    };
    expect(await pagesPanel()).toBe('true');
    await page.keyboard.press('F4');
    await expect.poll(pagesPanel).toBe('false');
    await page.keyboard.press('F4');
    await expect.poll(pagesPanel).toBe('true');

    // Shift+F4: the Tools panel away and back.
    const tools = page.locator('aside.inspector');
    await expect(tools).toBeVisible();
    await page.keyboard.press('Shift+F4');
    await expect(tools).toBeHidden();
    await page.keyboard.press('Shift+F4');
    await expect(tools).toBeVisible();

    // Ctrl+F: the cursor in the search field.
    await page.keyboard.press('ControlOrMeta+f');
    await expect.poll(() => inSearchField(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => inSearchField(page)).toBe(false);

    // Ctrl+S: a copy of the file.
    const download = page.waitForEvent('download');
    await page.keyboard.press('ControlOrMeta+s');
    expect((await download).suggestedFilename()).toBe('chrome-notonaskh-justified-3pages.pdf');

    // Ctrl+W: the document closes, the program stays.
    await page.keyboard.press('Control+w');
    await expect(page.locator('embedpdf-container')).toHaveCount(0);
    await expect(page.getByText('Open PDF', { exact: true })).toBeVisible();
  });

  test("on a Mac the list has the Mac's own keys, and each does what it says", async ({ page, stayLocal: _ }) => {
    await runsOn(page, 'MacIntel');
    await page.goto('/');
    await openSettled(page, THREE_PAGES);
    await page.getByRole('menubar').getByRole('menuitem', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const [keys, action] of [
      ['⌘O', 'Open a file'],
      ['⌘S', 'Save a copy'],
      ['⌘A', 'Select all the text, on every page'],
      ['⇧⌘N', 'Go to page'],
      ['⌘G', 'Next match'],
      ['⇧⌘G', 'Previous match'],
    ] as const) {
      await expect(list.getByRole('row', { name: new RegExp(`^${keys} ${action}`) }), keys).toBeVisible();
    }
    // ⌘W is the system's Close Window there, and Ctrl+G is nothing.
    await expect(list.getByRole('row', { name: /Ctrl|⌘W/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();

    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Meta+o');
    await chooser;

    const goTo = page.getByRole('dialog', { name: 'Go to page' });
    await page.keyboard.press('Meta+Shift+N');
    await expect(goTo).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(goTo).toBeHidden();

    // ⌘G and ⇧⌘G: the next match and the one before.
    await find(page, 'وراق');
    await expect.poll(async () => (await searchOf(page)).total).toBe(7);
    const from = (await searchOf(page)).at;
    await page.keyboard.press('Meta+g');
    await expect.poll(async () => (await searchOf(page)).at).toBe(from + 1);
    await page.keyboard.press('Meta+Shift+g');
    await expect.poll(async () => (await searchOf(page)).at).toBe(from);
    await expect(goTo).toBeHidden();

    const download = page.waitForEvent('download');
    await page.keyboard.press('Meta+s');
    expect((await download).suggestedFilename()).toBe('chrome-notonaskh-justified-3pages.pdf');
  });
});

test.describe('opening a file', () => {
  test('a file dropped on the window opens, under its Arabic name', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await expect(page.getByText('Open PDF', { exact: true })).toBeVisible();
    await page.evaluate(async (base64) => {
      const raw = atob(base64);
      const bytes = new Uint8Array(raw.length);
      for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
      const carried = new DataTransfer();
      carried.items.add(new File([bytes], 'مستند عربي.pdf', { type: 'application/pdf' }));
      const under = document.elementFromPoint(innerWidth / 2, innerHeight / 2) ?? document.body;
      for (const type of ['dragenter', 'dragover', 'drop']) under.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: carried }));
    }, readFileSync(THREE_PAGES).toString('base64'));
    await expect(documentStatus(page)).toContainText('Page 1 of 3');
    await expect(page.getByRole('tab', { name: 'مستند عربي' })).toBeVisible();
  });

  test('a file with an Arabic name opens from the picker, and Home lists it afterwards', async ({ page, stayLocal: _ }) => {
    const named = join(mkdtempSync(join(tmpdir(), 'reader-basics-')), 'عقد إيجار ٢٠٢٦.pdf');
    copyFileSync(THREE_PAGES, named);
    // Ctrl+W closes the file; on a Mac ⌘W is the menu bar's Close Window.
    await runsOn(page, 'Win32');
    await page.goto('/');
    await openSettled(page, named);
    await expect(page.getByRole('tab', { name: 'عقد إيجار ٢٠٢٦' })).toBeVisible();
    await expect(documentStatus(page)).toContainText('Page 1 of 3');
    await page.keyboard.press('Control+w');
    await expect(page.locator('embedpdf-container')).toHaveCount(0);
    await expect(page.getByText('عقد إيجار ٢٠٢٦')).toBeVisible();
  });

  test('a protected file asks for its password: a wrong one says so, Cancel opens nothing, the right one opens it', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(LOCKED);
    const ask = page.getByRole('dialog', { name: 'Password required' });
    await expect(ask).toContainText('“variant-encrypted-aes256.pdf” is protected. Enter its password to open it.');
    const field = ask.getByRole('textbox', { name: 'Password' });
    await field.fill('not-the-password');
    await ask.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(ask.getByRole('alert')).toHaveText('That password did not open the file. Try again.');
    // Still asking, with the field emptied for the next try.
    await expect(field).toHaveValue('');

    await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(ask).toBeHidden();
    await expect(page.locator('embedpdf-container')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(0);

    await page.locator('input[type="file"]').first().setInputFiles(LOCKED);
    await field.fill('warraq');
    await page.keyboard.press('Enter');
    await expect(ask).toBeHidden();
    await expect(documentStatus(page)).toContainText('Page 1 of');
  });

  test('and asks in Arabic when the interface is Arabic', async ({ page, stayLocal: _ }) => {
    await withSettings(page, {}, 'ar');
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(LOCKED);
    const ask = page.getByRole('dialog', { name: 'كلمة المرور مطلوبة' });
    await expect(ask).toContainText('الملف «variant-encrypted-aes256.pdf» محميّ بكلمة مرور. أدخلها لفتحه.');
    await ask.getByRole('textbox').fill('خطأ');
    await page.keyboard.press('Enter');
    await expect(ask.getByRole('alert')).toHaveText('لم تفتح كلمة المرور هذه الملف. حاول مرة أخرى.');
    await ask.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(ask).toBeHidden();
    await expect(page.locator('embedpdf-container')).toHaveCount(0);
  });
});

test.describe('in Arabic', () => {
  test('one page at a time turns with the same keys and the wheel, and the right click offers Copy and Select all in Arabic', async ({ page, stayLocal: _ }) => {
    await withSettings(page, { pageLayout: 'single' }, 'ar');
    await page.goto('/');
    await openPdf(page, READER);
    await expect.poll(() => embedPage(page)).toBe(1);
    // Until the opening layout has settled, as `openSettled` waits in English.
    await page.waitForTimeout(1700);
    for (const [key, expected] of [
      ['PageDown', 2],
      ['ArrowRight', 3],
      ['ArrowLeft', 2],
      ['End', 6],
      ['Home', 1],
    ] as const) {
      await page.keyboard.press(key);
      await expect.poll(() => embedPage(page), `after ${key}`).toBe(expected);
    }
    const at = await overPages(page);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => embedPage(page)).toBe(2);

    await page.mouse.click(at.x, at.y, { button: 'right' });
    const menu = page.getByRole('menu', { name: 'نص الصفحة' });
    await expect(menu.getByRole('menuitem')).toHaveText(['نسخ', 'تحديد الكل']);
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

  test('one of a setting’s choices is found, and the other names people call a setting by', async ({ page, stayLocal: _ }) => {
    // "Open documents in" has the choice "New windows", in the desktop app.
    await desktop(page, { files: {} });
    await expect(page.getByRole('menubar')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Comma');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    const sections = settings.getByRole('navigation').getByRole('button');
    for (const [words, section] of [['new windows', 'Viewing'], ['نوافذ جديدة', 'Viewing'], ['walnut', 'Appearance'], ['confirm quit', 'General']] as const) {
      await search.fill(words);
      await expect(sections, words).toHaveText([section]);
    }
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

/** The pages lie still: a key pressed while they glide counts from wherever they are. */
async function atRest(page: Page): Promise<void> {
  let before = -1;
  await expect
    .poll(
      async () => {
        const now = (await scrolled(page)).top;
        const still = now === before;
        before = now;
        return still;
      },
      { intervals: [600] },
    )
    .toBe(true);
}

// Page Down and, within a third of a second, a click on another tab (row G23).
// The turn was gone on coming back: the page was noted while the browser still
// glided to it. And the other file's page box said the first one's page.
test.describe('another tab, clicked right after Page Down', () => {
  const both = async (page: Page, settings: Record<string, unknown>, other = INVOICE, pages = 1) => {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await withSettings(page, settings);
    await page.goto('/');
    await openSettled(page, HUNDRED_PAGES);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
    await chooser.setFiles(other);
    await expect(documentStatus(page)).toContainText(new RegExp(`of ${pages}$`));
    return page.getByRole('tablist').first().getByRole('tab');
  };
  const goTo = async (page: Page, to: number) => {
    const box = page.locator('.toolbar input').first();
    await box.fill(String(to));
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(to);
    await page.waitForTimeout(1200);
  };
  /** What the page box says while the other file, of one page, is on screen. */
  const saidThere = async (page: Page) => {
    const said = new Set<string>();
    for (let look = 0; look < 8; look += 1) {
      said.add(await page.locator('.toolbar input').first().inputValue());
      await page.waitForTimeout(200);
    }
    return [...said];
  };

  for (const pageLayout of ['single', 'continuous'] as const)
    test(`${pageLayout}: the turn is kept`, async ({ page, stayLocal: _ }) => {
      test.setTimeout(120_000);
      const tabs = await both(page, pageLayout === 'single' ? { pageLayout } : {});
      const seen: Record<string, unknown>[] = [];
      const waits = [0, 50, 100, 250];
      for (const wait of waits) {
        await tabs.nth(0).click();
        await expect(documentStatus(page)).toContainText('of 100');
        await page.waitForTimeout(1500);
        await goTo(page, 10);
        await atRest(page);
        await page.mouse.click(700, 500);
        // The mouse waits on the other tab: the way there took longer than the pages glide.
        const other = (await tabs.nth(1).boundingBox())!;
        await page.mouse.move(other.x + 30, other.y + other.height / 2);
        await page.keyboard.press('PageDown');
        await page.waitForTimeout(wait);
        await page.mouse.down();
        await page.mouse.up();
        await expect(documentStatus(page)).toContainText(/of 1$/);
        const there = await saidThere(page);
        await tabs.nth(0).click();
        await expect(documentStatus(page)).toContainText('of 100');
        await page.waitForTimeout(2500);
        seen.push({ wait, there, back: await embedPage(page) });
      }
      expect(seen).toEqual(waits.map((wait) => ({ wait, there: ['1'], back: 11 })));
    });

  // In a file of three pages the other one's number also became its own page.
  for (const [other, pages] of [[INVOICE, 1], [THREE_PAGES, 3]] as const)
    test(`pressed while the pages still glide: a file of ${pages} keeps its own page`, async ({ page, stayLocal: _ }) => {
      test.setTimeout(120_000);
      const tabs = await both(page, { pageLayout: 'single' }, other, pages);
      const said: string[][] = [];
      for (let time = 0; time < 5; time += 1) {
        await tabs.nth(0).click();
        await expect(documentStatus(page)).toContainText('of 100');
        await page.waitForTimeout(1200);
        if (time > 0) await goTo(page, 1);
        await goTo(page, 10);
        await page.mouse.click(700, 500);
        await page.keyboard.press('PageDown');
        await page.waitForTimeout(time * 5);
        await tabs.nth(1).click();
        await expect(documentStatus(page)).toContainText(new RegExp(`of ${pages}$`));
        said.push(await saidThere(page));
      }
      expect(said).toEqual(Array.from({ length: 5 }, () => ['1']));
    });
});

// Left at its top, a file stood a quarter of a page down each time its tab was
// come back to: its zoom was set again around the middle of the view, and only
// a file opened for the first time was then put at its start (2027-01-01).
test('a file left at its top is at its top when its tab is come back to', async ({ page, stayLocal: _ }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await withSettings(page, {});
  await page.goto('/');
  await openSettled(page, HUNDRED_PAGES);
  const first = (await scrolled(page)).top;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
  await chooser.setFiles(INVOICE);
  const tabs = page.getByRole('tablist').first().getByRole('tab');
  const tops: number[] = [];
  for (let time = 0; time < 2; time += 1) {
    await expect(documentStatus(page)).toContainText(/of 1$/);
    await page.waitForTimeout(1500);
    await tabs.nth(0).click();
    await expect(documentStatus(page)).toContainText('of 100');
    await page.waitForTimeout(2500);
    tops.push((await scrolled(page)).top);
    await tabs.nth(1).click();
  }
  expect(tops).toEqual([first, first]);
});

test('the wheel, turned just after a tab is come back to, is not taken back', async ({ page, stayLocal: _ }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await withSettings(page, {});
  await page.goto('/');
  await openSettled(page, HUNDRED_PAGES);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
  await chooser.setFiles(INVOICE);
  const tabs = page.getByRole('tablist').first().getByRole('tab');
  const moved: Record<string, unknown>[] = [];
  // From the file's first drawing to after its zoom is set, which took the turn back at some of these.
  const waits = [0, 100, 150, 200, 250, 300, 400];
  for (const wait of waits) {
    await expect(documentStatus(page)).toContainText(/of 1$/);
    await page.waitForTimeout(1500);
    await tabs.nth(0).click();
    await expect(documentStatus(page)).toContainText('of 100');
    await page.waitForTimeout(wait);
    await page.mouse.move(700, 500);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(2000);
    // At least most of the turn: the zoom set meanwhile may take a little of it.
    const { top } = await scrolled(page);
    moved.push({ wait, down: top > 300 ? true : top });
    await page.keyboard.press('Home');
    await atRest(page);
    await tabs.nth(1).click();
  }
  expect(moved).toEqual(waits.map((wait) => ({ wait, down: true })));
});

// The tab kept the keyboard: Page Down, Space and the arrows did nothing for
// the pages until they were clicked (2027-01-01).
test('a tab chosen with the mouse hands the keyboard to the pages, one chosen by key keeps it', async ({ page, stayLocal: _ }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await withSettings(page, {});
  await page.goto('/');
  await openSettled(page, HUNDRED_PAGES);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
  await chooser.setFiles(INVOICE);
  await expect(documentStatus(page)).toContainText(/of 1$/);
  await page.waitForTimeout(1500);
  const tabs = page.getByRole('tablist').first().getByRole('tab');
  await tabs.nth(0).click();
  await expect(documentStatus(page)).toContainText('of 100');
  await page.waitForTimeout(1500);
  const before = (await scrolled(page)).top;
  await page.keyboard.press('PageDown');
  await expect.poll(async () => (await scrolled(page)).top).toBeGreaterThan(before + 400);
  await tabs.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(documentStatus(page)).toContainText(/of 1$/);
  await page.waitForTimeout(1500);
  await expect(tabs.nth(1)).toBeFocused();
});

// Halfway down page 3 when another file was looked at, and back at the top of
// page 3: the line being read was gone (L153, 2027-01-01).
test.describe('a tab come back to is at the place on the page where it was left', () => {
  const both = async (page: Page, settings: Record<string, unknown>, file = HUNDRED_PAGES, lang: 'ar' | 'en' = 'en') => {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await withSettings(page, settings, lang);
    await page.goto('/');
    await openPdf(page, INVOICE);
    await page.waitForTimeout(1500);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
    await chooser.setFiles(file);
    const tabs = page.getByRole('tablist').first().getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await page.waitForTimeout(2500);
    return tabs;
  };
  const goTo = async (page: Page, to: number) => {
    const box = page.locator('.toolbar input').first();
    await box.fill(String(to));
    await box.press('Enter');
    await expect.poll(() => embedPage(page)).toBe(to);
    await page.waitForTimeout(1200);
  };
  const wheel = async (page: Page, across: number, down: number) => {
    await page.mouse.move(700, 500);
    await page.mouse.wheel(across, down);
    await atRest(page);
  };
  /** To the other tab and back again: where the pages are then. */
  const awayAndBack = async (page: Page, tabs: Locator, stay = 1500, settle = 2500) => {
    await tabs.nth(0).click();
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(stay);
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(settle);
    return { ...(await scrolled(page)), page: await embedPage(page) };
  };
  const near = (was: { top: number; left: number; page: number }) => ({ page: was.page, top: expect.closeTo(was.top, -0.7), left: expect.closeTo(was.left, -0.7) });
  const at = async (page: Page) => ({ ...(await scrolled(page)), page: await embedPage(page) });

  for (const lang of ['en', 'ar'] as const)
    test(`${lang}: inside page 3, inside page 1, and near the end of the file`, async ({ page, stayLocal: _ }) => {
      test.setTimeout(120_000);
      const tabs = await both(page, {}, HUNDRED_PAGES, lang);
      for (const [to, down] of [[3, 420], [1, 330], [99, 2600]] as const) {
        await goTo(page, to);
        await wheel(page, 0, down);
        const was = await at(page);
        expect(await awayAndBack(page, tabs), `page ${to}`).toMatchObject(near(was));
        // And again, without the pages moved in between.
        expect(await awayAndBack(page, tabs), `page ${to}, a second time`).toMatchObject(near(was));
      }
    });

  test('zoomed in, along the line as well as down the page', async ({ page, stayLocal: _ }) => {
    test.setTimeout(90_000);
    const tabs = await both(page, {});
    await page.mouse.click(700, 500);
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('ControlOrMeta+Equal');
    await page.waitForTimeout(1000);
    await goTo(page, 4);
    await wheel(page, 0, 700);
    await wheel(page, 260, 0);
    const was = await at(page);
    expect(was.left).toBeGreaterThan(200);
    expect(was.maxLeft - was.left).toBeGreaterThan(50);
    const back = await awayAndBack(page, tabs);
    // The zoom comes back in hundredths (1.628 as 1.63), which moves page 4 a few pixels on the way down.
    expect(back.page).toBe(4);
    expect(Math.abs(back.top - was.top)).toBeLessThan(was.top * 0.003);
    expect(Math.abs(back.left - was.left)).toBeLessThan(5);
  });

  test('on pages turned three ways', async ({ page, stayLocal: _ }) => {
    test.setTimeout(150_000);
    const tabs = await both(page, {}, READER);
    const pages = Number(/of (\d+)/.exec((await documentStatus(page).textContent()) ?? '')?.[1]);
    for (let to = 2; to < pages; to += 1) {
      await goTo(page, to);
      await wheel(page, 0, 150);
      const was = await at(page);
      expect(await awayAndBack(page, tabs, 1000, 2000), `page ${to}`).toMatchObject(near(was));
    }
  });

  test('gone back and forth faster than the file settles', async ({ page, stayLocal: _ }) => {
    test.setTimeout(120_000);
    const tabs = await both(page, {});
    await goTo(page, 5);
    await wheel(page, 0, 400);
    const was = await at(page);
    for (const settle of [0, 150, 300, 450, 600, 900]) await awayAndBack(page, tabs, 300, settle);
    await page.waitForTimeout(2500);
    expect(await at(page)).toMatchObject(near(was));
  });

  test('a page asked for while the place is on its way is gone to instead, and Page Down counts from the place', async ({ page, stayLocal: _ }) => {
    test.setTimeout(120_000);
    const tabs = await both(page, {});
    await goTo(page, 5);
    const start = (await at(page)).top;
    await wheel(page, 0, 400);
    const was = await at(page);
    await awayAndBack(page, tabs, 1000, 50);
    const box = page.locator('.toolbar input').first();
    await box.fill('5');
    await box.press('Enter');
    await page.waitForTimeout(3000);
    expect((await at(page)).top, 'page 5 asked for is its top').toBeCloseTo(start, -0.7);
    await wheel(page, 0, 400);
    await awayAndBack(page, tabs, 1000, 50);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(3000);
    const { top } = await at(page);
    expect(top).toBeGreaterThan(was.top + 500);
    expect(top).toBeLessThan(was.top + 1100);
  });

  // Typed once the view had been sent to the place, and not seen to be there yet,
  // it was taken for reached: on a slow computer one time in two.
  for (const wait of [100, 450, 700])
    test(`on a slow computer, the same page asked for ${wait} ms after coming back is its top`, async ({ page, stayLocal: _ }) => {
      test.setTimeout(120_000);
      const tabs = await both(page, {});
      await goTo(page, 5);
      const start = (await at(page)).top;
      await wheel(page, 0, 400);
      const slow = await page.context().newCDPSession(page);
      await slow.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await awayAndBack(page, tabs, 1000, wait);
      const box = page.locator('.toolbar input').first();
      await box.fill('5');
      await box.press('Enter');
      await page.waitForTimeout(5000);
      expect((await at(page)).top).toBeCloseTo(start, -0.7);
    });

  test('one page at a time, zoomed taller than the window', async ({ page, stayLocal: _ }) => {
    test.setTimeout(90_000);
    const tabs = await both(page, { pageLayout: 'single' });
    await goTo(page, 7);
    // The keyboard from the page box to the pages.
    await page.mouse.click(700, 500);
    for (let step = 0; step < 4; step += 1) await page.keyboard.press('ControlOrMeta+Equal');
    await page.waitForTimeout(1200);
    await page.keyboard.press('PageDown');
    await atRest(page);
    const was = await at(page);
    expect(was.top).toBeGreaterThan(100);
    const back = await awayAndBack(page, tabs);
    // The zoom comes back in hundredths here as well.
    expect(back).toMatchObject({ page: was.page, top: expect.closeTo(was.top, -0.7) });
    expect(Math.abs(back.left - was.left)).toBeLessThan(was.left * 0.003);
  });
});

// A tab come back to, and a file after a change to it, were one long strip
// again, whatever Settings › Page layout said (2027-01-01).
test.describe('the page layout stays', () => {
  /** How the hundred pages lie, told by how far they reach: in a row, side by side in twos, or in one strip. */
  const layoutOf = async (page: Page) => {
    const { maxLeft, maxTop } = await scrolled(page);
    if (maxLeft > 50_000 && maxTop < 1_000) return 'single';
    return maxTop > 60_000 ? 'continuous' : maxTop > 15_000 && maxTop < 45_000 ? 'in twos' : `${maxLeft} by ${maxTop}`;
  };
  const organize = async (page: Page) => {
    await chooseTool(page, 'Organize');
    const pane = page.locator('.pane-end');
    await page.getByRole('option').nth(2).click();
    await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
    await pane.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(documentStatus(page)).toContainText('Edited');
  };

  for (const layout of ['continuous', 'single', 'two', 'book'] as const)
    test(`${layout}: after another tab, and after a change to the file`, async ({ page, stayLocal: _ }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1400, height: 1000 });
      await withSettings(page, { pageLayout: layout });
      await page.goto('/');
      await openPdf(page, HUNDRED_PAGES);
      await page.waitForTimeout(2500);
      const box = page.locator('.toolbar input').first();
      await box.fill('41');
      await box.press('Enter');
      await page.waitForTimeout(1500);
      const lies = layout === 'two' || layout === 'book' ? 'in twos' : layout;
      expect(await layoutOf(page), 'opened').toBe(lies);
      const number = await embedPage(page);
      expect([40, 41]).toContain(number);

      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('ControlOrMeta+o')]);
      await chooser.setFiles(INVOICE);
      await page.waitForTimeout(2000);
      await page.getByRole('tablist').first().getByRole('tab').nth(0).click();
      await expect(documentStatus(page)).toContainText('of 100');
      await page.waitForTimeout(3000);
      expect(await layoutOf(page), 'come back to').toBe(lies);
      expect(await embedPage(page), 'come back to').toBe(number);

      await organize(page);
      await page.waitForTimeout(3500);
      expect(await layoutOf(page), 'changed').toBe(lies);
      expect(await embedPage(page), 'changed').toBe(number);
      await expect(box).toHaveValue(String(number));
    });

  // Edit text chosen on page 41 opened page 1, in 0.4.45 too.
  test('Edit text opens the page that was open, and leaves it there', async ({ page, stayLocal: _ }) => {
    test.setTimeout(90_000);
    await page.goto('/');
    await openPdf(page, HUNDRED_PAGES);
    await page.waitForTimeout(2000);
    const box = page.locator('.toolbar input').first();
    await box.fill('41');
    await box.press('Enter');
    await page.waitForTimeout(1500);
    await chooseTool(page, 'Edit');
    const sheet = page.locator('section[data-page="41"]');
    await expect(sheet).toBeInViewport();
    await page.waitForTimeout(1500);
    await expect(box).toHaveValue('41');
    await expect(sheet).toBeInViewport();
    await sheet.locator('.edit-box').first().click();
    const area = sheet.locator('.paragraph-editor-area');
    await area.press('End');
    await area.pressSequentially(' ok');
    await area.press('ControlOrMeta+Enter');
    await page.getByRole('button', { name: 'Back to all tools' }).click();
    await expect(documentStatus(page)).toContainText('Edited');
    await expect.poll(() => embedPage(page)).toBe(41);
    await page.waitForTimeout(2000);
    expect(await embedPage(page)).toBe(41);
    await expect(box).toHaveValue('41');
  });
});
