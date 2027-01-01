import { describe, expect, it } from 'vitest';
import {
  alongOneAxis,
  cornerOf,
  edgePull,
  growsOnPage,
  isDrag,
  keepOnPage,
  lineOnPage,
  nextSize,
  nudge,
  placeTools,
  shifted,
  topAround,
  viewAbove,
  widthTo,
  wayBeside,
} from './blockGeometry';
import type { Shift, ToolsSide } from './blockGeometry';
import { pageScale } from './geometry';
import type { ParagraphBox } from './geometry';

const A4 = { width: 595.28, height: 841.89 };
/** A name above a signature line, near the foot of the page. */
const name: ParagraphBox = { x: 89, y: 792, width: 72, height: 17 };

describe('a dragged block stays on its page', () => {
  it('goes exactly where the hand takes it while it is on the page', () => {
    expect(keepOnPage([45, -30], name, A4)).toEqual([45, -30]);
    expect(keepOnPage([0, 0], name, A4)).toEqual([0, 0]);
  });

  /** Far past each edge, and how much room is left there once it has stopped. */
  const ways: [Shift, (box: ParagraphBox, page: typeof A4) => number][] = [
    [[-90_000, 0], (box) => box.x],
    [[0, -90_000], (box) => box.y],
    [[90_000, 0], (box, page) => page.width - box.x - box.width],
    [[0, 90_000], (box, page) => page.height - box.y - box.height],
  ];
  /** A4, A0, and the largest a PDF page may be: the larger the page, the coarser the file keeps a place on it. */
  const pages = [A4, { width: 2383.94, height: 3370.39 }, { width: 14_400, height: 14_400 }];

  it('stops with its edge at the edge of the page, on every side, and a hair inside it', () => {
    for (const page of pages) {
      for (const [by, left] of ways) {
        const landed = shifted(name, keepOnPage(by, name, page));
        expect(left(landed, page)).toBeGreaterThan(0);
        expect(left(landed, page)).toBeLessThan(0.05);
        // The way it was not taken, it has not gone.
        expect(by[0] === 0 ? landed.x : landed.y).toBe(by[0] === 0 ? name.x : name.y);
      }
    }
  });

  // The most the engine was off by, on 24 pages of three sizes turned four ways (row D5): 0.001 pt.
  it('is still on the page once the file has rounded its place, and pushed on it has nowhere to go', () => {
    for (const page of pages) {
      for (const [by, left] of ways) {
        for (const off of [-0.001, 0, 0.001]) {
          const landed = shifted(name, keepOnPage(by, name, page));
          const read = { ...landed, x: landed.x + off, y: landed.y + off };
          expect(left(read, page)).toBeGreaterThan(0);
          expect(keepOnPage(by, read, page)).toEqual([0, 0]);
        }
      }
    }
  });

  it('keeps the points its marks and dots are drawn from on the page too, on every side', () => {
    // Row D9: a vowel mark under the line, drawn from outside the box, was left out by another reader.
    const reach = [1.5, 9.4, 2, 3.7];
    for (const page of pages) {
      for (const [n, [by, left]] of ways.entries()) {
        const landed = shifted(name, keepOnPage(by, name, page, reach));
        const outside = reach[n] ?? 0;
        expect(left(landed, page)).toBeGreaterThan(outside);
        expect(left(landed, page)).toBeLessThan(outside + 0.05);
        // Pushed again from there it has nowhere to go: no change nobody can see.
        expect(keepOnPage(by, landed, page, reach)).toEqual([0, 0]);
      }
    }
  });

  it('a text whose marks are off the page already stays where it is, and comes back in', () => {
    const low = { ...name, y: 822 };
    expect(keepOnPage([0, 10], low, A4, [0, 0, 0, 6])).toEqual([0, 0]);
    expect(keepOnPage([0, -40], low, A4, [0, 0, 0, 6])).toEqual([0, -40]);
  });

  it('one direction stopped does not stop the other', () => {
    const [dx, dy] = keepOnPage([-900, 12], name, A4);
    expect(dx).toBeCloseTo(-name.x, 1);
    expect(dy).toBe(12);
  });

  it('a block that already sticks out may stay, or come back in, and never goes further out', () => {
    const out: ParagraphBox = { x: 560, y: -10, width: 80, height: 20 };
    expect(keepOnPage([0, 0], out, A4)).toEqual([0, 0]);
    expect(keepOnPage([30, -30], out, A4)).toEqual([0, 0]);
    const back = shifted(out, keepOnPage([-100, 40], out, A4));
    expect(back).toMatchObject({ x: 460, y: 30 });
  });

  it('a block wider than the page slides until its edge meets the edge of the page', () => {
    const wide: ParagraphBox = { x: -20, y: 100, width: A4.width + 50, height: 20 };
    expect(keepOnPage([500, 0], wide, A4)[0]).toBeCloseTo(20, 1);
    expect(keepOnPage([-500, 0], wide, A4)[0]).toBeCloseTo(-30, 1);
  });

  it('what the hand sees and what is asked for are the same move at every zoom', () => {
    for (const zoom of [0.25, 0.5, 0.93, 1, 1.5, 2, 4]) {
      const scale = pageScale(zoom);
      const byPx: Shift = [60, -40];
      const by = keepOnPage([byPx[0] / scale, byPx[1] / scale], { x: 300, y: 400, width: 10, height: 10 }, A4);
      expect(by[0] * scale).toBeCloseTo(60, 9);
      expect(by[1] * scale).toBeCloseTo(-40, 9);
    }
  });

  it('never answers with a negative nothing', () => {
    const [dx, dy] = keepOnPage([-5, -5], { x: 0, y: 0, width: 10, height: 10 }, A4);
    expect(Object.is(dx, 0)).toBe(true);
    expect(Object.is(dy, 0)).toBe(true);
  });
});

describe('a press becomes a drag', () => {
  it('after about four pixels with a mouse or a pen, eight with a finger', () => {
    expect(isDrag(2, 2, 'mouse')).toBe(false);
    expect(isDrag(3, 3, 'mouse')).toBe(true);
    expect(isDrag(0, -4, 'pen')).toBe(true);
    expect(isDrag(5, 5, 'touch')).toBe(false);
    expect(isDrag(0, 8, 'touch')).toBe(true);
  });

  it('with Shift keeps to the way it has gone furthest', () => {
    expect(alongOneAxis([30, -12])).toEqual([30, 0]);
    expect(alongOneAxis([5, -12])).toEqual([0, -12]);
  });

  it('pulls the page along near the edges of the view and nowhere else', () => {
    expect(edgePull(400, 0, 800)).toBe(0);
    expect(edgePull(0, 0, 800)).toBe(-1);
    expect(edgePull(-60, 0, 800)).toBe(-1);
    expect(edgePull(800, 0, 800)).toBe(1);
    expect(edgePull(778, 0, 800)).toBeCloseTo(0.5, 6);
    // A view 100 px high still has a middle where nothing moves.
    expect(edgePull(50, 0, 100)).toBe(0);
    expect(edgePull(50, 100, 100)).toBe(0);
  });
});

describe('arrow keys', () => {
  it('move a point, or ten with Shift, the way they point', () => {
    expect(nudge('ArrowLeft', false)).toEqual([-1, 0]);
    expect(nudge('ArrowRight', true)).toEqual([10, 0]);
    expect(nudge('ArrowUp', true)).toEqual([0, -10]);
    expect(nudge('ArrowDown', false)).toEqual([0, 1]);
    expect(nudge('Enter', false)).toBeNull();
  });
});

describe('Smaller and Larger', () => {
  it('step through sizes people know, up and down the same steps', () => {
    expect(nextSize(14, 1)).toBe(16);
    expect(nextSize(16, -1)).toBe(14);
    expect(nextSize(12, -1)).toBe(11);
    expect(nextSize(72, 1)).toBe(80);
  });

  it('a size a hair off a step is that step, and one between two goes to the nearest one that way', () => {
    expect(nextSize(13.98, 1)).toBe(16);
    expect(nextSize(14.02, -1)).toBe(12);
    expect(nextSize(13, 1)).toBe(14);
    expect(nextSize(13, -1)).toBe(12);
  });

  it('stops at both ends, and asks the engine for no more than it takes at once', () => {
    expect(nextSize(4, -1)).toBeNull();
    expect(nextSize(288, 1)).toBeNull();
    expect(nextSize(0.5, 1)).toBe(2.5);
    expect(nextSize(2000, -1)).toBe(400);
    for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) expect(nextSize(bad, 1)).toBeNull();
  });

  it('knows when the words would run off the page', () => {
    const line: ParagraphBox = { x: 100, y: 100, width: 400, height: 20 };
    expect(growsOnPage(line, 'ltr', 1.2, A4)).toBe(true);
    expect(growsOnPage(line, 'ltr', 1.3, A4)).toBe(false);
    // Arabic grows to the left, from its right edge.
    expect(growsOnPage(line, 'rtl', 1.2, A4)).toBe(true);
    expect(growsOnPage(line, 'rtl', 1.3, A4)).toBe(false);
    expect(growsOnPage({ ...line, x: 180 }, 'rtl', 1.3, A4)).toBe(true);
    // And down, from its top.
    expect(growsOnPage({ ...line, y: 825 }, 'ltr', 1, A4)).toBe(false);
    // By however little: a digit at the edge that grew half a point past it has half a point cut off.
    const digit: ParagraphBox = { x: 590, y: 100, width: 5, height: 12 };
    expect(growsOnPage(digit, 'ltr', 1.1, A4)).toBe(false);
    expect(growsOnPage({ ...digit, x: 0.2 }, 'rtl', 1.1, A4)).toBe(false);
    expect(growsOnPage({ ...digit, x: 100, y: 829 }, 'ltr', 1.1, A4)).toBe(false);
  });

  it('knows when what the words reach past their box would run off the page', () => {
    const line: ParagraphBox = { x: 100, y: 800, width: 100, height: 20 };
    expect(growsOnPage(line, 'rtl', 1.5, A4)).toBe(true);
    expect(growsOnPage(line, 'rtl', 1.5, A4, [0, 0, 0, 9])).toBe(false);
    expect(growsOnPage(line, 'rtl', 1.5, A4, [0, 0, 0, 7])).toBe(true);
    // Its top stays where it is, and the marks over it go up as they grow.
    const high = { ...line, y: 10 };
    expect(growsOnPage(high, 'ltr', 1.5, A4, [0, 9, 0, 0])).toBe(false);
    expect(growsOnPage(high, 'ltr', 1.5, A4, [0, 6, 0, 0])).toBe(true);
    // Off the page before it grows: it is not what stops it.
    expect(growsOnPage(high, 'ltr', 1.5, A4, [0, 11, 0, 0])).toBe(true);
    expect(growsOnPage({ ...line, x: 5 }, 'ltr', 2, { ...A4, height: 900 }, [3, 0, 0, 0])).toBe(false);
    expect(growsOnPage({ ...line, x: 490 }, 'rtl', 2, { ...A4, height: 900 }, [0, 0, 4, 0])).toBe(false);
  });
});

describe('the width handle', () => {
  const box: ParagraphBox = { x: 100, y: 100, width: 200, height: 20 };
  it('runs from where the line starts to the handle', () => {
    expect(widthTo(350, box, 'ltr', 12, A4)).toBe(250);
    // Arabic starts at the right edge (300), so the handle is on the left.
    expect(widthTo(60, box, 'rtl', 12, A4)).toBe(240);
  });

  it('keeps room for a short word, and stays on the page', () => {
    expect(widthTo(90, box, 'ltr', 12, A4)).toBe(24);
    expect(widthTo(5000, box, 'ltr', 12, A4)).toBeCloseTo(A4.width - 100, 6);
    expect(widthTo(-5000, box, 'rtl', 12, A4)).toBe(300);
    // At the very edge of the page there is less than that, and it is still on the page.
    expect(widthTo(600, { ...box, x: 590, width: 4 }, 'ltr', 12, A4)).toBeCloseTo(5.28, 6);
  });
});

describe('the tools beside a block', () => {
  const row = { width: 160, height: 40 };
  const column = { width: 40, height: 160 };
  const view: ParagraphBox = { x: 0, y: 0, width: 800, height: 600 };
  const place = (block: ParagraphBox, direction: 'ltr' | 'rtl' = 'ltr', seen = view) => placeTools(block, direction, row, column, { view: seen, gap: 8 });
  /** Whether the tools and the block share any of the page. */
  const covers = (block: ParagraphBox, direction: 'ltr' | 'rtl' = 'ltr', seen = view) => {
    const at = place(block, direction, seen);
    const size = at.side === 'left' || at.side === 'right' ? column : row;
    return at.x < block.x + block.width && at.x + size.width > block.x && at.y < block.y + block.height && at.y + size.height > block.y;
  };

  it('stand above it, at the edge its words start from', () => {
    const block = { x: 200, y: 300, width: 300, height: 30 };
    expect(place(block)).toEqual({ x: 200, y: 252, side: 'above' });
    expect(place(block, 'rtl')).toEqual({ x: 340, y: 252, side: 'above' });
  });

  it('go below it at the top of the view, and slide along to stay in the window', () => {
    expect(place({ x: 200, y: 20, width: 300, height: 30 })).toEqual({ x: 200, y: 58, side: 'below' });
    expect(place({ x: 760, y: 300, width: 30, height: 20 }).x).toBe(640);
    // A short Arabic word at the left edge of the page.
    expect(place({ x: 10, y: 300, width: 30, height: 20 }, 'rtl').x).toBe(0);
  });

  it('go beside a block as tall as the view, and over it only when it fills the view', () => {
    expect(place({ x: 100, y: -50, width: 300, height: 700 })).toMatchObject({ x: 408, side: 'right' });
    expect(place({ x: 300, y: -50, width: 480, height: 700 })).toMatchObject({ x: 252, side: 'left' });
    expect(place({ x: -20, y: -50, width: 900, height: 700 })).toMatchObject({ x: 0, y: 0, side: 'over' });
  });

  /** A short line, with other text of the page round it. */
  const lower = { x: 100, y: 200, width: 40, height: 16 };
  const line = (y: number, width = 400): ParagraphBox => ({ x: 100, y, width, height: 16 });
  const among = (others: ParagraphBox[], more: { direction?: 'ltr' | 'rtl'; block?: ParagraphBox; was?: ToolsSide; said?: number; goesOn?: boolean } = {}) => {
    const { direction = 'ltr', block = lower, said = 0, was, goesOn } = more;
    return placeTools(block, direction, { ...row, height: row.height + said }, column, { view, gap: 8, others, was, said, goesOn });
  };

  it('stand where they cover no other text, so that the line above can be clicked next', () => {
    // Two short lines, one under the other: the tools of the second lay on the first, and it could not be clicked.
    expect(among([line(170)])).toEqual({ x: 100, y: 224, side: 'below' });
    // Text on both sides: at the end of a short line, in the same row; where that is taken, before it.
    expect(among([line(170), line(230)])).toEqual({ x: 148, y: 188, side: 'after' });
    const last = { ...lower, x: 700 };
    expect(among([line(170, 700), line(230, 700)], { direction: 'rtl', block: last })).toEqual({ x: 532, y: 188, side: 'after' });
    expect(among([line(170, 700), line(230, 700)], { block: last })).toEqual({ x: 532, y: 188, side: 'before' });
    // Nowhere is free: where they always are.
    expect(among([line(170), line(230), { ...line(200), x: 160 }])).toEqual({ x: 100, y: 152, side: 'above' });
    // Text that only touches where they would be is not covered by them.
    expect(among([{ x: 100, y: 136, width: 400, height: 17 }])).toMatchObject({ side: 'above' });
  });

  it('stay on the side they are on while it does as well as any', () => {
    expect(among([], { was: 'below' }).side).toBe('below');
    expect(among([], { was: 'after' }).side).toBe('after');
    expect(among([line(170), line(230), { ...line(200), x: 160 }], { was: 'below' }).side).toBe('below');
    // Not where they would cover text that they need not, or would not be seen.
    expect(among([line(230)], { was: 'below' }).side).toBe('above');
    expect(among([], { was: 'above', block: { ...lower, y: 20 } }).side).toBe('below');
    const tall = { x: 300, y: -50, width: 200, height: 700 };
    expect(among([], { was: 'left', block: tall }).side).toBe('left');
    expect(among([], { was: 'above', block: tall }).side).toBe('right');
  });

  it('keep above while a form is filled place after place: the next place is below or beside', () => {
    const filling = (others: ParagraphBox[], more: Parameters<typeof among>[1] = {}) => among(others, { ...more, goesOn: true });
    // Past what was typed on the line above, which can still be clicked.
    expect(filling([line(170, 60)])).toEqual({ x: 168, y: 152, side: 'above' });
    expect(filling([{ ...line(170, 40), x: 160 }, line(170, 45)])).toEqual({ x: 208, y: 152, side: 'above' });
    const last = { ...lower, x: 700 };
    expect(filling([{ ...line(170, 50), x: 690 }], { direction: 'rtl', block: last })).toEqual({ x: 522, y: 152, side: 'above' });
    // So long a line that they would be nowhere near their own text: over it, and still not over the next place.
    expect(filling([line(170)])).toEqual({ x: 100, y: 152, side: 'above' });
    expect(filling([line(170, 60)], { was: 'below' }).side).toBe('above');
    // It is the buttons that keep off it; what is said over them goes away by itself.
    expect(filling([line(130, 60)], { said: 30 })).toEqual({ x: 100, y: 122, side: 'above' });
    expect(filling([line(170, 60)], { said: 30 })).toEqual({ x: 168, y: 122, side: 'above' });
    // No room above: at the end of the text, and under it only when there is no room there either.
    const first = { ...lower, y: 20 };
    expect(filling([], { block: first })).toEqual({ x: 148, y: 8, side: 'after' });
    expect(filling([], { block: { ...first, width: 660 } }).side).toBe('below');
  });

  it('are level with the text by their buttons, whatever is said under those', () => {
    // Short lines above and below it, that end where it ends.
    const between = [line(170, 45), line(230, 45)];
    expect(among(between)).toEqual({ x: 148, y: 188, side: 'after' });
    expect(among(between, { said: 30 })).toEqual({ x: 148, y: 188, side: 'after' });
  });

  it('grow away from the text when there is something to say: the buttons are in the corner next to it', () => {
    expect(cornerOf('above', 'ltr')).toEqual({ atRight: false, atFoot: true });
    expect(cornerOf('above', 'rtl')).toEqual({ atRight: true, atFoot: true });
    expect(cornerOf('below', 'rtl')).toEqual({ atRight: true, atFoot: false });
    expect(cornerOf('after', 'ltr')).toEqual({ atRight: false, atFoot: false });
    expect(cornerOf('after', 'rtl')).toEqual({ atRight: true, atFoot: false });
    expect(cornerOf('before', 'ltr')).toEqual({ atRight: true, atFoot: false });
    expect(cornerOf('before', 'rtl')).toEqual({ atRight: false, atFoot: false });
    expect(cornerOf('left', 'ltr')).toEqual({ atRight: true, atFoot: false });
    expect(cornerOf('right', 'rtl')).toEqual({ atRight: false, atFoot: false });
  });

  it('never cover the block while there is anywhere else, wherever it is and however the page is scrolled', () => {
    for (const direction of ['ltr', 'rtl'] as const)
      for (let x = -40; x <= 780; x += 45)
        for (let y = -30; y <= 590; y += 31)
          for (const width of [12, 90, 420]) {
            const block = { x, y, width, height: 24 };
            const at = place(block, direction);
            expect(at.side).not.toBe('over');
            expect(covers(block, direction)).toBe(false);
            const seen = x < 800 && x + width > 0 && y < 600 && y + 24 > 0;
            if (!seen) continue;
            expect(at.x).toBeGreaterThanOrEqual(0);
            expect(at.y).toBeGreaterThanOrEqual(0);
            expect(at.x + row.width).toBeLessThanOrEqual(800);
            expect(at.y + row.height).toBeLessThanOrEqual(600);
          }
  });

  it('go out of sight with a block that is scrolled away, not pinned to the edge of the view', () => {
    expect(place({ x: 200, y: -200, width: 100, height: 20 }).y).toBe(-248);
  });

  it('keep clear of a sheet over the foot of the view, the tools panel on a phone', () => {
    const above = viewAbove(view, 300);
    expect(above.height).toBe(300);
    const at = place({ x: 20, y: 10, width: 200, height: 250 }, 'ltr', above);
    expect(at.side).toBe('right');
    expect(viewAbove(view, 900).height).toBe(600);
    expect(viewAbove(view, -10).height).toBe(0);
  });
});

describe('a number typed by itself', () => {
  const said = (text: string, x: number, y: number) => ({ text, x, y, width: 80, height: 12 });

  it('stands as the nearest text that has a letter', () => {
    const texts = [said('Name', 40, 100), said('الاسم', 460, 100), said('2026-12-31', 40, 130), said('٠٥٠١٢٣٤٥٦٧', 460, 130)];
    expect(wayBeside({ x: 60, y: 150 }, texts)).toBe('ltr');
    expect(wayBeside({ x: 480, y: 150 }, texts)).toBe('rtl');
    // Between the two, the nearer end of each counts, and not its middle.
    expect(wayBeside({ x: 280, y: 106 }, [said('Name', 40, 100), said('الاسم', 460, 100)])).toBe('ltr');
    expect(wayBeside({ x: 300, y: 106 }, [said('Name', 40, 100), said('الاسم', 460, 100)])).toBe('rtl');
  });

  it('has nothing to go by on a page without words', () => {
    expect(wayBeside({ x: 60, y: 150 }, [])).toBeNull();
    expect(wayBeside({ x: 60, y: 150 }, [said('2026', 40, 100)])).toBeNull();
  });
});

describe('a new line is kept on the page', () => {
  /** Words of ten points: how long a line of them is, and the longest of them. */
  const takes = (line: number, word = Math.min(line, 40)) => ({ line, word, size: 10 });

  it('starts where it was clicked while its words fit', () => {
    expect(lineOnPage(100, takes(60), 'ltr', A4)).toEqual({ x: 100, most: A4.width - 4 - 100, wraps: false });
    // Arabic runs to the left of the click.
    const arabic = lineOnPage(100, takes(60), 'rtl', A4);
    expect(arabic.x).toBeCloseTo(100);
    expect(arabic.most).toBeCloseTo(96);
    // A click hard by the edge is still where it was.
    expect(lineOnPage(2, takes(60), 'ltr', A4).x).toBe(2);
  });

  it('goes on to a next line at the edge of the page, and still starts where it was clicked', () => {
    const long = lineOnPage(300, takes(500), 'ltr', A4);
    expect(long).toEqual({ x: 300, most: A4.width - 304, wraps: true });
    const arabic = lineOnPage(300, takes(500), 'rtl', A4);
    expect(arabic.x).toBeCloseTo(300);
    expect(arabic.most).toBeCloseTo(296);
    expect(arabic.wraps).toBe(true);
  });

  it('starts further in where there is no room for a short line, or for a long word', () => {
    expect(lineOnPage(560, takes(100), 'ltr', A4).x).toBeCloseTo(A4.width - 104);
    expect(lineOnPage(30, takes(100), 'rtl', A4).x).toBeCloseTo(104);
    // Twelve letters' heights of it stand on a line, and the rest goes on to the next.
    const long = lineOnPage(560, takes(700), 'ltr', A4);
    expect(long.x).toBeCloseTo(A4.width - 4 - 12 * 10);
    expect(long.wraps).toBe(true);
    // An address without a space in it is not broken.
    expect(lineOnPage(400, takes(350, 300), 'ltr', A4).x).toBeCloseTo(A4.width - 304);
  });

  it('has room for all of them on one line then, to the last decimal', () => {
    // Asked to wrap at exactly their own width, the engine measured a hair more and put the last word on a second line.
    for (let width = 1; width < A4.width - 8; width += 0.37) {
      expect(lineOnPage(577.4, takes(width, width), 'ltr', A4).wraps, `${width}`).toBe(false);
      expect(lineOnPage(12.3, takes(width, width), 'rtl', A4).wraps, `${width}`).toBe(false);
    }
  });

  it('goes from edge to edge for a word longer than the page is wide', () => {
    const long = lineOnPage(300, takes(2000, 2000), 'ltr', A4);
    expect(long.x).toBe(4);
    expect(long.most).toBeCloseTo(A4.width - 8);
    expect(long.wraps).toBe(true);
    const arabic = lineOnPage(300, takes(2000, 2000), 'rtl', A4);
    expect(arabic.x).toBeCloseTo(A4.width - 4);
    expect(arabic.most).toBeCloseTo(A4.width - 8);
    expect(arabic.wraps).toBe(true);
  });

  it('has the middle of its letters at the click, and all of it on the page', () => {
    expect(topAround(400, 20, A4)).toBe(387);
    expect(topAround(3, 20, A4)).toBe(0);
    expect(topAround(A4.height, 20, A4)).toBeCloseTo(A4.height - 24);
  });
});
