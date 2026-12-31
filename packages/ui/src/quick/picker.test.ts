import { describe, expect, it, vi } from 'vitest';
import { choosePages, listOf, pastEnd } from '../batch/pages';
import { cutView, partsFor, partsPast } from './cuts';
import { boxShape, cutAt, drawingOrder, moveBy, nearestCut, nearestPage, pageAt, pageGrid, rowsBetween } from './pageGrid';
import { MAX_PICTURE_BYTES, PageQueue, letGo } from './pageQueue';
import { stretchTo, turnOver } from './picking';
import { splitGroups } from './plan';

/** The pages picker of the quick window: everything about it that is not drawing. */

/** The same "random" numbers every run. */
function dice(seed: number) {
  let state = seed;
  return (sides: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * sides);
  };
}

const pagesOf = (list: string, count: number) => choosePages({ which: 'list', list }, count);
const parts = (ranges: string, count: number) => splitGroups({ how: 'ranges', every: 1, ranges }, count);

describe('a choice of pages, written as the shortest list', () => {
  it('joins a run, keeps the order of the document and says each page once', () => {
    expect(listOf([0, 1, 2, 6])).toBe('1-3, 7');
    expect(listOf([6, 1, 0, 2, 1])).toBe('1-3, 7');
    expect(listOf([3])).toBe('4');
    expect(listOf([0, 1])).toBe('1-2');
    expect(listOf([0, 2, 4])).toBe('1, 3, 5');
    expect(listOf([])).toBe('');
  });

  it('reads back as the same pages, whatever was chosen', () => {
    const roll = dice(7);
    for (let round = 0; round < 300; round += 1) {
      const count = 1 + roll(60);
      const chosen = Array.from({ length: count }, (_, page) => page).filter(() => roll(3) > 0);
      const list = listOf(chosen);
      expect(pagesOf(list, count) ?? [], list).toEqual(chosen);
      // And there is no shorter way: no two runs touch.
      expect(listOf(pagesOf(list, count) ?? [])).toBe(list);
      const ends = [...list.matchAll(/(\d+)(?:-(\d+))?/g)].map((run) => [Number(run[1]), Number(run[2] ?? run[1])] as const);
      ends.slice(1).forEach(([from], k) => expect(from).toBeGreaterThan(ends[k]![1] + 1));
    }
  });

  it('a list typed long comes back short', () => {
    expect(listOf(pagesOf('٢، ٣، ٤، ٧-٩', 8)!)).toBe('2-4, 7-8');
    expect(listOf(pagesOf('5, 1-3, 2-4', 8)!)).toBe('1-5');
    expect(listOf(pagesOf('8-, 1', 8)!)).toBe('1, 8');
  });

  it('keeps what a list says about pages this file does not have, for the longer files of the job', () => {
    // Every page, of files of any length, less the second.
    expect(listOf([0, 2, 3, 4, 5], pastEnd({ which: 'all', list: '' }, 6))).toBe('1, 3-');
    // Chosen on a file of nine pages, then changed on one of six.
    const past = pastEnd({ which: 'list', list: '2, 8-9' }, 6);
    expect(past).toEqual([[8, 9]]);
    expect(listOf([1, 2], past)).toBe('2-3, 8-9');
    // A run that goes on past the end is cut in two there, and joined again.
    expect(listOf([3, 4, 5], pastEnd({ which: 'list', list: '4-9' }, 6))).toBe('4-9');
    expect(listOf([3, 4], pastEnd({ which: 'list', list: '4-9' }, 6))).toBe('4-5, 7-9');
    expect(listOf([], pastEnd({ which: 'list', list: '5-' }, 6))).toBe('7-');
    // Nothing is said about them by a list that stops before, or does not read, or by odd and even.
    expect(pastEnd({ which: 'list', list: '1-6' }, 6)).toEqual([]);
    expect(pastEnd({ which: 'list', list: 'x' }, 6)).toEqual([]);
    expect(pastEnd({ which: 'odd', list: '' }, 6)).toEqual([]);
  });

  it('is quick for a very long file', () => {
    const started = performance.now();
    expect(listOf(Array.from({ length: 200_000 }, (_, page) => page * 2)).length).toBeGreaterThan(1_000_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('where a split cuts', () => {
  it('reads the cuts from the parts, and writes the parts from the cuts', () => {
    const view = cutView(parts('1-3, 4-8', 8), 8);
    expect([...view.cuts]).toEqual([2]);
    expect(view.fileOf).toEqual([0, 0, 0, 1, 1, 1, 1, 1]);
    expect(partsFor(view.cuts, view)).toBe('1-3, 4-8');
    expect(partsFor(turnOver(view.cuts, 5), view)).toBe('1-3, 4-6, 7-8');
    expect(partsFor(turnOver(view.cuts, 2), view)).toBe('');
  });

  it('starts whole: nothing cut is one file, and no parts to write', () => {
    const view = cutView(null, 5);
    expect([...view.cuts]).toEqual([]);
    expect(view.fileOf).toEqual([0, 0, 0, 0, 0]);
    expect(partsFor(new Set(), view)).toBe('');
    expect(partsFor(new Set([0, 1, 2, 3]), view)).toBe('1, 2, 3, 4, 5');
    // A cut after the last page is no cut.
    expect(partsFor(new Set([4]), view)).toBe('');
  });

  it('shows a page in no part as left out, and keeps it out when another cut is made', () => {
    const view = cutView(parts('1-3, 6-', 8), 8);
    expect([...view.cuts]).toEqual([2, 4]);
    expect(view.fileOf).toEqual([0, 0, 0, null, null, 1, 1, 1]);
    expect(partsFor(turnOver(view.cuts, 6), view)).toBe('1-3, 6-7, 8');
    // Joined to its neighbour, it goes where the neighbour goes.
    expect(partsFor(turnOver(view.cuts, 2), view)).toBe('1-5, 6-8');
  });

  it('shows parts written out of order as they are written, and a page in two parts in the first', () => {
    expect(cutView(parts('4-6, 1-3', 6), 6).fileOf).toEqual([1, 1, 1, 0, 0, 0]);
    expect(cutView(parts('1-3, 2-5', 5), 5).fileOf).toEqual([0, 0, 0, 1, 1]);
  });

  it('every so many pages, and any cuts at all, make the files the picture shows', () => {
    expect([...cutView(splitGroups({ how: 'every', every: 2, ranges: '' }, 5), 5).cuts]).toEqual([1, 3]);
    const roll = dice(11);
    for (let round = 0; round < 200; round += 1) {
      const count = 2 + roll(40);
      const cuts = new Set(Array.from({ length: count - 1 }, (_, page) => page).filter(() => roll(4) === 0));
      const written = partsFor(cuts, cutView(null, count));
      if (cuts.size === 0) {
        expect(written).toBe('');
        continue;
      }
      const made = parts(written, count)!;
      expect(made.flat()).toEqual(Array.from({ length: count }, (_, page) => page));
      expect(made).toHaveLength(cuts.size + 1);
      expect([...cutView(made, count).cuts]).toEqual([...cuts].sort((a, b) => a - b));
    }
  });

  it('for several files, what the parts say about pages this file does not have is kept', () => {
    const on = (list: string | null, cut: number, count: number) => {
      const view = cutView(list === null ? null : parts(list, count), count);
      return partsFor(turnOver(view.cuts, cut), view, partsPast(list, count));
    };
    // Nothing cut yet: the last part runs to the end of every file.
    expect(on(null, 2, 8)).toBe('1-3, 4-');
    expect(parts('1-3, 4-', 12)!.map((pages) => pages.length)).toEqual([3, 9]);
    // Cut on the file of ten pages, then again on the one of six.
    expect(on('1-3, 4-8, 9-', 0, 6)).toBe('1, 2-3, 4-8, 9-');
    expect(on('1-3, 4-8, 9-', 2, 6)).toBe('1-8, 9-');
    // A part that was written to stop at this file's last page still stops there.
    expect(on('1-3, 4-6', 4, 6)).toBe('1-3, 4-5, 6');
    // And a file on its own has nothing past its end.
    const alone = cutView(parts('1-3, 4-', 8), 8);
    expect(partsFor(turnOver(alone.cuts, 5), alone)).toBe('1-3, 4-6, 7-8');
  });
});

describe('choosing by pointing', () => {
  it('a click turns one page over', () => {
    expect([...turnOver(new Set([1, 4]), 2)].sort()).toEqual([1, 2, 4]);
    expect([...turnOver(new Set([1, 4]), 4)]).toEqual([1]);
  });

  it('a stretch takes what lies between, either way, and gives back what it had taken', () => {
    const before = new Set([1, 9]);
    const stretch = { from: 3, before, takes: true };
    expect([...stretchTo(stretch, 6)].sort((a, b) => a - b)).toEqual([1, 3, 4, 5, 6, 9]);
    expect([...stretchTo(stretch, 4)].sort((a, b) => a - b)).toEqual([1, 3, 4, 9]);
    expect([...stretchTo(stretch, 2)].sort((a, b) => a - b)).toEqual([1, 2, 3, 9]);
    expect([...before]).toEqual([1, 9]);
    // Started on a chosen page, it leaves out.
    expect([...stretchTo({ from: 1, before: new Set([1, 2, 3, 4]), takes: false }, 3)]).toEqual([4]);
  });
});

describe('where the pages stand', () => {
  const A4 = boxShape([[595, 842]]);
  const wide = { width: 864, height: 480 };

  it('gives a page a size it can be known by, and never less than two in a row on a phone', () => {
    const long = pageGrid(wide, 300, A4, 16, false);
    expect(long.columns).toBe(5);
    expect(long.width).toBeGreaterThanOrEqual(148);
    expect(long.columns * long.width + (long.columns - 1) * long.gap).toBeLessThanOrEqual(wide.width);
    expect(long.height).toBe(Math.round(long.width * A4));
    expect(long.rows).toBe(60);
    for (const width of [335, 320, 280]) expect(pageGrid({ width, height: 400 }, 40, A4, 16, false).columns, `${width}`).toBe(2);
    expect(pageGrid({ width: 120, height: 400 }, 40, A4, 16, false).columns).toBe(1);
    // With room for the scissors after each page, still inside the view.
    const cuts = pageGrid(wide, 300, A4, 44, true);
    expect(cuts.columns * (cuts.width + cuts.gap)).toBeLessThanOrEqual(wide.width);
  });

  it('shows a short file larger, and whole', () => {
    const short = pageGrid(wide, 3, A4, 16, false);
    expect(short.width).toBeGreaterThan(225);
    expect(short.columns).toBe(3);
    expect(short.rows * short.pitch).toBeLessThanOrEqual(wide.height);
    expect(pageGrid(wide, 1, A4, 16, false)).toMatchObject({ columns: 1, rows: 1 });
  });

  it('shows a page whole in a low window, but never too small to know', () => {
    const low = pageGrid({ width: 344, height: 220 }, 40, A4, 20, false);
    expect(low.pitch).toBeLessThanOrEqual(220);
    expect(low.width).toBeGreaterThan(110);
    expect(low.columns).toBe(2);
    expect(pageGrid({ width: 344, height: 90 }, 40, A4, 20, false).width).toBeGreaterThan(100);
  });

  it('gives slides wider boxes, and no box a shape that hides the others', () => {
    const slides = pageGrid(wide, 40, boxShape([[960, 540]]), 16, false);
    expect(slides.width).toBeGreaterThan(200);
    expect(boxShape([[595, 842], [842, 595]])).toBeCloseTo(842 / 595);
    expect(boxShape([[200, 20_000]])).toBe(1.5);
    expect(boxShape([[20_000, 200]])).toBe(0.5);
    for (const sizes of [[], [[0, 0]], [[NaN, 5]], [[-3, 4]]] as [number, number][][]) expect(boxShape(sizes)).toBeCloseTo(Math.SQRT2);
  });

  it('finds the page under the pointer, none between pages, and the nearest one for a sweep', () => {
    const grid = pageGrid(wide, 12, A4, 16, false);
    expect(pageAt(grid, 12, 5, 5)).toBe(0);
    expect(pageAt(grid, 12, grid.width + 4, 5)).toBeNull();
    expect(pageAt(grid, 12, grid.width + 17, 5)).toBe(1);
    expect(pageAt(grid, 12, 5, grid.pitch + 5)).toBe(grid.columns);
    expect(pageAt(grid, 12, 5, grid.pitch * 40)).toBeNull();
    expect(pageAt(grid, 12, -1, 5)).toBeNull();
    expect(nearestPage(grid, 12, -400, -90)).toBe(0);
    expect(nearestPage(grid, 12, 9_999, 5)).toBe(grid.columns - 1);
    expect(nearestPage(grid, 12, 9_999, 99_999)).toBe(11);
  });

  it('finds the place to cut nearest the pointer, and none after the last page', () => {
    const grid = pageGrid(wide, 9, A4, 44, true);
    const { columns, width, gap, pitch } = grid;
    expect(columns).toBe(4);
    expect(cutAt(grid, 9, width + gap / 2, 5)).toBe(0);
    expect(cutAt(grid, 9, width * 0.4, 5)).toBe(0);
    expect(cutAt(grid, 9, width + gap + width * 0.9, 5)).toBe(1);
    expect(cutAt(grid, 9, 4 * (width + gap) - 5, 5)).toBe(3);
    // The ninth page stands alone in the last row: there is nothing to cut there.
    expect(cutAt(grid, 9, 5, pitch * 2 + 5)).toBeNull();
    expect(nearestCut(grid, 9, 5, pitch * 2 + 5)).toBe(7);
  });

  it('knows which rows are near the view', () => {
    const grid = pageGrid(wide, 300, A4, 16, false);
    expect(rowsBetween(grid, 0, 10)).toEqual([0, 1]);
    expect(rowsBetween(grid, grid.pitch * 3 + 1, grid.pitch * 5)).toEqual([3, 5]);
    expect(rowsBetween(grid, -500, grid.pitch * 500)).toEqual([0, 60]);
    expect(rowsBetween(grid, grid.pitch * 900, grid.pitch * 901)).toEqual([60, 60]);
  });

  it('moves with the arrows as the eye does, mirrored in Arabic', () => {
    const grid = pageGrid(wide, 12, A4, 16, false);
    const go = (key: string, from: number, rtl = false) => moveBy(key, from, 12, grid, rtl, wide.height);
    expect(grid.columns).toBe(5);
    expect(go('ArrowRight', 0)).toBe(1);
    expect(go('ArrowLeft', 0)).toBe(0);
    expect(go('ArrowLeft', 0, true)).toBe(1);
    expect(go('ArrowRight', 1, true)).toBe(0);
    expect(go('ArrowDown', 1)).toBe(6);
    // No page under it, but there is a row: its last page.
    expect(go('ArrowDown', 9)).toBe(11);
    expect(go('ArrowDown', 11)).toBe(11);
    expect(go('ArrowUp', 3)).toBe(3);
    expect(go('ArrowUp', 8)).toBe(3);
    expect(go('End', 2)).toBe(11);
    expect(go('Home', 9)).toBe(0);
    expect(go('PageDown', 0)).toBe(5);
    expect(go('a', 0)).toBeNull();
  });

  it('draws what is on screen first, then what is just below and above it', () => {
    const grid = pageGrid(wide, 300, A4, 16, false);
    const order = drawingOrder(grid, 300, [10, 12], [8, 14], 57);
    expect(order[0]).toBe(57);
    expect(order.slice(1, 10)).toEqual([50, 51, 52, 53, 54, 55, 56, 58, 59]);
    expect(order.slice(10, 20)).toEqual([60, 61, 62, 63, 64, 45, 46, 47, 48, 49]);
    expect(order).toHaveLength(30);
    // A page in hand that is off screen waits like any other.
    expect(drawingOrder(grid, 300, [10, 12], [8, 14], 3)[0]).toBe(50);
    expect(drawingOrder(grid, 3, [0, 1], [0, 1], null)).toEqual([0, 1, 2]);
  });
});

describe('what the engine is asked to draw', () => {
  /** An engine that draws when it is told to. */
  function engine() {
    const asked: number[] = [];
    const finish = new Map<number, (how: 'ok' | 'fail') => void>();
    const draw = (page: number) =>
      new Promise<string>((resolve, reject) => {
        asked.push(page);
        finish.set(page, (how) => (how === 'ok' ? resolve(`picture ${page}`) : reject(new Error('E_RENDER: no'))));
      });
    return { asked, draw, finish: async (page: number, how: 'ok' | 'fail' = 'ok') => { finish.get(page)!(how); await Promise.resolve(); await Promise.resolve(); } };
  }

  it('gives it two pages at a time, and forgets those scrolled past', async () => {
    const { asked, draw, finish } = engine();
    const drawn = vi.fn();
    const queue = new PageQueue(draw, drawn, () => undefined);
    queue.want([0, 1, 2, 3, 4, 5]);
    expect(asked).toEqual([0, 1]);
    // Thrown to the end before either is done.
    queue.want([298, 299]);
    expect(asked).toEqual([0, 1]);
    await finish(0);
    await finish(1);
    expect(asked).toEqual([0, 1, 298, 299]);
    expect(drawn.mock.calls).toEqual([[0, 'picture 0'], [1, 'picture 1']]);
  });

  it('does not ask twice for a page it is drawing, and goes on after one that fails', async () => {
    const { asked, draw, finish } = engine();
    const failed = vi.fn();
    const queue = new PageQueue(draw, () => undefined, failed);
    queue.want([0, 1, 2]);
    queue.want([0, 1, 2]);
    await finish(0, 'fail');
    expect(failed).toHaveBeenCalledOnce();
    expect(failed.mock.calls[0]![0]).toBe(0);
    expect(asked).toEqual([0, 1, 2]);
  });

  it('takes a picture that cannot be put up for one that failed, and goes on with the pages after it', async () => {
    const { asked, draw, finish } = engine();
    const failed = vi.fn();
    const queue = new PageQueue(
      draw,
      (page) => {
        // As a browser answers for a page so long and thin that its picture is no pixels high.
        if (page === 0) throw new RangeError('The source height is zero or not a number.');
      },
      failed,
    );
    queue.want([0, 1, 2, 3]);
    await finish(0);
    expect(failed.mock.calls.map(([page]) => page)).toEqual([0]);
    await finish(1);
    expect(asked).toEqual([0, 1, 2, 3]);
  });

  it('stopped, hands over nothing more', async () => {
    const { asked, draw, finish } = engine();
    const drawn = vi.fn();
    const queue = new PageQueue(draw, drawn, () => undefined);
    queue.want([0, 1, 2]);
    queue.stop();
    await finish(0);
    expect(asked).toEqual([0, 1]);
    expect(drawn).not.toHaveBeenCalled();
  });

  it('keeps the pictures within their room, letting go of the farthest first and never of one on screen', () => {
    const kept = new Map(Array.from({ length: 10 }, (_, page) => [page, 100] as const));
    expect(letGo(kept, new Set([4, 5]), 4.5, 1_000)).toEqual([]);
    expect(letGo(kept, new Set([4, 5]), 9, 700)).toEqual([0, 1, 2]);
    expect(letGo(kept, new Set([0, 1]), 9, 0)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(MAX_PICTURE_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
  });
});
