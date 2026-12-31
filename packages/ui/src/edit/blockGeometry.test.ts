import { describe, expect, it } from 'vitest';
import {
  alongOneAxis,
  edgePull,
  growsOnPage,
  inkAlone,
  isDrag,
  keepOnPage,
  nextSize,
  nudge,
  paperOf,
  pieceOf,
  placeTools,
  shifted,
  viewAbove,
  widthTo,
} from './blockGeometry';
import type { Colour, Shift } from './blockGeometry';
import { pageScale } from './geometry';
import type { ParagraphBox } from './geometry';

const A4 = { width: 595.28, height: 841.89 };
/** A name above a signature line, near the foot of the page. */
const name: ParagraphBox = { x: 89, y: 792, width: 72, height: 17 };

/** Whether `box` is on the page, a rounding error aside. */
const onPage = (box: ParagraphBox, page = A4) =>
  box.x >= -1e-9 && box.y >= -1e-9 && box.x + box.width <= page.width + 1e-9 && box.y + box.height <= page.height + 1e-9;

describe('a dragged block stays on its page', () => {
  it('goes exactly where the hand takes it while it is on the page', () => {
    expect(keepOnPage([45, -30], name, A4)).toEqual([45, -30]);
    expect(keepOnPage([0, 0], name, A4)).toEqual([0, 0]);
  });

  it('stops with its edge on the edge of the page, on every side', () => {
    const far: [Shift, Partial<ParagraphBox>][] = [
      [[-900, 0], { x: 0 }],
      [[0, -900], { y: 0 }],
      [[900, 0], { x: A4.width - name.width }],
      [[0, 900], { y: A4.height - name.height }],
    ];
    for (const [by, edge] of far) {
      const landed = shifted(name, keepOnPage(by, name, A4));
      expect(onPage(landed)).toBe(true);
      for (const [side, at] of Object.entries(edge)) expect(landed[side as 'x' | 'y']).toBeCloseTo(at, 6);
    }
  });

  it('one direction stopped does not stop the other', () => {
    expect(keepOnPage([-900, 12], name, A4)).toEqual([-name.x, 12]);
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
    expect(keepOnPage([500, 0], wide, A4)[0]).toBeCloseTo(20, 6);
    expect(keepOnPage([-500, 0], wide, A4)[0]).toBeCloseTo(-30, 6);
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
  const place = (block: ParagraphBox, direction: 'ltr' | 'rtl' = 'ltr', seen = view) => placeTools(block, direction, row, column, seen, 8);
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

describe('the picture of a lifted block', () => {
  const sheet = { width: 793.7, height: 1122.5 };
  it('is cut at whole canvas pixels, so that it covers the page exactly where it came from', () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      const canvas = { width: Math.round(sheet.width * dpr), height: Math.round(sheet.height * dpr) };
      const block = { x: 118.4, y: 1056.3, width: 96.2, height: 22.7 };
      const piece = pieceOf(block, canvas, sheet, 2)!;
      const [perX, perY] = [canvas.width / sheet.width, canvas.height / sheet.height];
      for (const value of Object.values(piece.from)) expect(Number.isInteger(value)).toBe(true);
      expect(piece.at.x * perX).toBeCloseTo(piece.from.x, 6);
      expect(piece.at.y * perY).toBeCloseTo(piece.from.y, 6);
      expect(piece.at.width * perX).toBeCloseTo(piece.from.width, 6);
      // All of the block is in it.
      expect(piece.at.x).toBeLessThanOrEqual(block.x);
      expect(piece.at.x + piece.at.width).toBeGreaterThanOrEqual(block.x + block.width);
      expect(piece.at.y).toBeLessThanOrEqual(block.y);
      expect(piece.at.y + piece.at.height).toBeGreaterThanOrEqual(block.y + block.height);
    }
  });

  it('is what there is of a block at the edge of the page, and nothing of one that is off it', () => {
    const canvas = { width: 794, height: 1123 };
    const piece = pieceOf({ x: -10, y: -5, width: 40, height: 20 }, canvas, sheet, 2)!;
    expect(piece.from).toMatchObject({ x: 0, y: 0 });
    expect(pieceOf({ x: 900, y: 10, width: 40, height: 20 }, canvas, sheet, 2)).toBeNull();
    // A page let go of to save memory has an empty canvas.
    expect(pieceOf({ x: 10, y: 10, width: 40, height: 20 }, { width: 0, height: 0 }, sheet, 2)).toBeNull();
  });

  it('is the ink alone: laid back on its paper it is what was there, whatever the paper', () => {
    const shades = [[255, 255, 255], [0, 0, 0], [120, 120, 120], [200, 30, 30], [250, 252, 255], [20, 40, 160]];
    for (const paper of [[255, 255, 255], [240, 232, 210], [18, 42, 90], [0, 0, 0]] as Colour[]) {
      const pixels = Uint8ClampedArray.from([...shades, [...paper]].flatMap(([r, g, b]) => [r!, g!, b!, 255]));
      inkAlone(pixels, paper);
      // The paper itself is clear.
      expect(pixels.at(-1)).toBe(0);
      shades.forEach((was, n) => {
        const solid = pixels[n * 4 + 3]! / 255;
        was.forEach((channel, c) => {
          expect(Math.abs(pixels[n * 4 + c]! * solid + paper[c]! * (1 - solid) - channel)).toBeLessThanOrEqual(2);
        });
      });
    }
  });

  it('a canvas that was never drawn stays clear', () => {
    const pixels = new Uint8ClampedArray(16);
    inkAlone(pixels, paperOf(pixels, 2, 2));
    expect([...pixels].every((value) => value === 0)).toBe(true);
  });

  it('knows its paper by the edge, not by the letters', () => {
    const [width, height] = [40, 12];
    const page = (paper: readonly number[], ink: readonly number[], grain = 0) => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i += 1) {
        const [x, y] = [i % width, Math.floor(i / width)];
        const letter = y > 2 && y < 9 && x % 3 !== 0;
        const colour = letter || (y === 0 && x < 5) ? ink : paper.map((c) => c - ((x * 7 + y * 3) % (grain + 1)));
        pixels.set([...colour, 255], i * 4);
      }
      return paperOf(pixels, width, height);
    };
    expect(page([255, 255, 255], [0, 0, 0])).toEqual([255, 255, 255]);
    // White words on a dark band.
    expect(page([20, 40, 90], [255, 255, 255])).toEqual([20, 40, 90]);
    // A scan's paper, with its grain.
    const cream = page([238, 230, 210], [40, 40, 40], 5);
    [238, 230, 210].forEach((c, n) => expect(Math.abs(cream[n]! - c)).toBeLessThanOrEqual(5));
    expect(paperOf(new Uint8ClampedArray(0), 0, 0)).toEqual([255, 255, 255]);
  });
});
