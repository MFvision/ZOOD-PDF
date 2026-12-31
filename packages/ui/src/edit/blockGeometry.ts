import type { TextDirection } from '../core/types';
import type { ParagraphBox } from './geometry';

/**
 * What a hand does to a block of text, worked out apart from the screen: how
 * far it may be dragged, where the tools beside it go, what an arrow key or a
 * press of Larger means. No element and no event in here, so each rule can be
 * tested by itself.
 *
 * Unless a name says px, lengths are in whatever unit both sides are given in:
 * the callers keep blocks in points and turn the pointer's pixels into points
 * once, so the zoom and the screen's scaling never come into the sums.
 */

/** A move: so far right, so far down. */
export type Shift = readonly [dx: number, dy: number];

export const NO_SHIFT: Shift = [0, 0];

export interface Extent {
  width: number;
  height: number;
}

/** No negative zero: `-0` is a move of nothing that no test or comparison takes for one. */
const plain = (value: number) => (value === 0 ? 0 : value);

/**
 * How far one edge pair may travel. A block that is on the page stays on it.
 * One that already sticks out may stay as it is and come back in, and one
 * larger than the page may slide until either edge meets the page's.
 */
function travel(start: number, size: number, room: number): [low: number, high: number] {
  const toStart = -start;
  const toEnd = room - start - size;
  return [Math.min(0, toStart, toEnd), Math.max(0, toStart, toEnd)];
}

/** `by`, cut short where it would take `box` off a page of `page`'s size. */
export function keepOnPage([dx, dy]: Shift, box: ParagraphBox, page: Extent): Shift {
  const [left, right] = travel(box.x, box.width, page.width);
  const [up, down] = travel(box.y, box.height, page.height);
  return [plain(Math.min(right, Math.max(left, dx))), plain(Math.min(down, Math.max(up, dy)))];
}

/** With Shift held a drag keeps to one line: across, or up and down, whichever it has gone further. */
export function alongOneAxis([dx, dy]: Shift): Shift {
  return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}

/** `box` after a move. */
export function shifted(box: ParagraphBox, [dx, dy]: Shift): ParagraphBox {
  return { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height };
}

/**
 * How far a press travels before it is a drag, in px. A hand on a mouse shakes
 * by a pixel or two while it clicks, a fingertip by more; under this, a press
 * is still the click that opens the text.
 */
const DRAG_START_PX = { mouse: 4, pen: 4, touch: 8 } as const;

export function isDrag(dxPx: number, dyPx: number, pointer: string): boolean {
  const start = pointer === 'touch' ? DRAG_START_PX.touch : DRAG_START_PX.mouse;
  return Math.hypot(dxPx, dyPx) >= start;
}

/** How near the edge of the view a drag starts to pull the page along, in px. */
const EDGE_PX = 44;

/**
 * How hard the view is pulled along one axis while something is dragged at
 * `at`: nothing in the middle, -1 at its start edge or past it, 1 at its end.
 * In a small view the edges reach no further than a quarter of it each.
 */
export function edgePull(at: number, start: number, end: number): number {
  const reach = Math.min(EDGE_PX, (end - start) / 4);
  if (!(reach > 0)) return 0;
  if (at < start + reach) return -Math.min(1, (start + reach - at) / reach);
  if (at > end - reach) return Math.min(1, (at - end + reach) / reach);
  return 0;
}

/** What an arrow key moves a block by, in points; the way the arrow points, in every language. */
export function nudge(key: string, tenfold: boolean): Shift | null {
  const step = tenfold ? 10 : 1;
  switch (key) {
    case 'ArrowLeft':
      return [-step, 0];
    case 'ArrowRight':
      return [step, 0];
    case 'ArrowUp':
      return [0, -step];
    case 'ArrowDown':
      return [0, step];
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ size */

/** The sizes Smaller and Larger step through, in points: the ones a person knows from Word. */
const SIZES = [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96, 120, 144, 192, 288];

/** What the engine takes in one go (`text.scale`, API.md). */
const MOST = 5;
const LEAST = 0.2;

/**
 * The next size up or down from `size`, or `null` past the last one. A size a
 * hair off a step (a file that says 13.98) counts as that step, so a press
 * always changes something the eye can see.
 */
export function nextSize(size: number, way: 1 | -1): number | null {
  if (!(size > 0) || !Number.isFinite(size)) return null;
  const near = size * 0.02;
  const next = way === 1 ? SIZES.find((one) => one > size + near) : SIZES.filter((one) => one < size - near).at(-1);
  if (next === undefined) return null;
  return Math.min(size * MOST, Math.max(size * LEAST, next));
}

/**
 * Whether `box` made larger by `factor`, about its start edge and top, is still
 * on the page. Words are not laid out again when they grow, so a long line
 * would run off the edge.
 */
export function growsOnPage(box: ParagraphBox, direction: TextDirection, factor: number, page: Extent): boolean {
  const slack = 0.5;
  const wide = box.width * factor;
  const across = direction === 'rtl' ? box.x + box.width - wide >= -slack : box.x + wide <= page.width + slack;
  return across && box.y + box.height * factor <= page.height + slack;
}

/* ----------------------------------------------------------------- width */

/** The narrowest a block can be made, in letters' heights: a word still reads. */
const NARROWEST = 2;

/**
 * How wide the words may run when their end edge is taken to `edge`: from
 * where a line starts (the right, for Arabic), no narrower than a short word
 * and no further than the page.
 */
export function widthTo(edge: number, box: ParagraphBox, direction: TextDirection, size: number, page: Extent): number {
  const start = direction === 'rtl' ? box.x + box.width : box.x;
  const wanted = direction === 'rtl' ? start - edge : edge - start;
  const most = direction === 'rtl' ? start : page.width - start;
  const least = Math.min(size * NARROWEST, most);
  return Math.max(least, Math.min(most, wanted));
}

/* --------------------------------------------------------------- tools */

/** Where the tools of a block stand: beside it, never on it while there is anywhere else. */
export type ToolsSide = 'above' | 'below' | 'left' | 'right' | 'over';

export interface ToolsPlace {
  x: number;
  y: number;
  side: ToolsSide;
}

/**
 * Where the row of tools goes for `block`: above it, below it when there is no
 * room above, and beside it when it is as tall as the view (`column` is the
 * row stood on its end). Only a block that fills the whole view has them over
 * it, in the corner where its words start, for there is nowhere else.
 *
 * `view` is the part of the page on screen, in the same px as `block`: the
 * tools stay inside it however the page is scrolled or zoomed. A block that is
 * itself out of sight keeps its tools where they would be, out of sight too.
 */
export function placeTools(
  block: ParagraphBox,
  direction: TextDirection,
  row: Extent,
  column: Extent,
  view: ParagraphBox,
  gap: number,
): ToolsPlace {
  const [left, right] = [view.x, view.x + view.width];
  const [top, bottom] = [view.y, view.y + view.height];
  const inside = (at: number, size: number, low: number, high: number) => Math.max(low, Math.min(at, high - size));
  const startOf = (size: number) => (direction === 'rtl' ? block.x + block.width - size : block.x);

  const above = block.y - gap - row.height;
  const below = block.y + block.height + gap;
  const seen = block.x < right && block.x + block.width > left && block.y < bottom && block.y + block.height > top;
  if (!seen) return { x: startOf(row.width), y: above, side: 'above' };

  const x = inside(startOf(row.width), row.width, left, right);
  if (above >= top) return { x, y: above, side: 'above' };
  if (below + row.height <= bottom) return { x, y: below, side: 'below' };

  const y = inside(Math.max(block.y, top), column.height, top, bottom);
  const beforeIt = block.x - gap - column.width;
  const afterIt = block.x + block.width + gap;
  if (afterIt + column.width <= right) return { x: afterIt, y, side: 'right' };
  if (beforeIt >= left) return { x: beforeIt, y, side: 'left' };
  return { x, y: top, side: 'over' };
}

/** What is left of `view` when a sheet of the app covers it from `from` down: the phone's tools panel. */
export function viewAbove(view: ParagraphBox, from: number): ParagraphBox {
  return { ...view, height: Math.max(0, Math.min(view.height, from - view.y)) };
}

/* -------------------------------------------------------------- picture */

/** A piece of the page's canvas, and where that piece lies on the page in CSS px. */
export interface Piece {
  /** In canvas pixels. */
  from: { x: number; y: number; width: number; height: number };
  /** In CSS px from the page's corner. */
  at: ParagraphBox;
}

/**
 * The piece of a page's canvas that `block` is drawn on, `pad` px wider all
 * round so no letter's tail is cut. It is cut at whole canvas pixels: laid
 * back where it came from, it covers the page exactly, at any zoom and any
 * scaling of the screen. `null` when nothing of the block is on the canvas.
 */
export function pieceOf(block: ParagraphBox, canvas: Extent, sheet: Extent, pad: number): Piece | null {
  const [perX, perY] = [canvas.width / sheet.width, canvas.height / sheet.height];
  if (!(perX > 0) || !(perY > 0) || !Number.isFinite(perX) || !Number.isFinite(perY)) return null;
  const x0 = Math.max(0, Math.floor((block.x - pad) * perX));
  const y0 = Math.max(0, Math.floor((block.y - pad) * perY));
  const x1 = Math.min(canvas.width, Math.ceil((block.x + block.width + pad) * perX));
  const y1 = Math.min(canvas.height, Math.ceil((block.y + block.height + pad) * perY));
  if (x1 <= x0 || y1 <= y0) return null;
  const from = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  return { from, at: { x: x0 / perX, y: y0 / perY, width: from.width / perX, height: from.height / perY } };
}

export type Colour = readonly [red: number, green: number, blue: number];

const WHITE: Colour = [255, 255, 255];
/** Enough of an edge to know its colour by. */
const EDGE_SAMPLES = 1200;

/**
 * The colour of the paper around a block: the one most of its edge has.
 * Nearly always white; the grey of a table's heading or the cream of a scan
 * otherwise. `pixels` is RGBA, `width` by `height`.
 */
export function paperOf(pixels: Uint8ClampedArray, width: number, height: number): Colour {
  const edge = 2 * (width + height);
  if (!(width > 0) || !(height > 0) || pixels.length < width * height * 4) return WHITE;
  const step = Math.max(1, Math.floor(edge / EDGE_SAMPLES));
  // Shades near one another count together, so the grain of a scan does not split its paper's vote.
  const votes = new Map<number, [count: number, red: number, green: number, blue: number]>();
  for (let n = 0; n < edge; n += step) {
    const [x, y] =
      n < width ? [n, 0] : n < 2 * width ? [n - width, height - 1] : n < 2 * width + height ? [0, n - 2 * width] : [width - 1, n - 2 * width - height];
    const at = (y * width + x) * 4;
    const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
    const shade = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const vote = votes.get(shade) ?? [0, 0, 0, 0];
    votes.set(shade, [vote[0] + 1, vote[1] + r, vote[2] + g, vote[3] + b]);
  }
  let most: readonly [number, number, number, number] = [0, 0, 0, 0];
  for (const vote of votes.values()) if (vote[0] > most[0]) most = vote;
  const [count, r, g, b] = most;
  return count === 0 ? WHITE : [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

/**
 * Leaves only the ink of a piece of a page: what has the paper's colour
 * becomes clear, and the rest as solid as it stands out from it. Laid back on
 * that paper it is what was there, to the shade; laid anywhere else, what is
 * under it shows between the letters. `pixels` is RGBA, changed where it lies.
 */
export function inkAlone(pixels: Uint8ClampedArray, paper: Colour): void {
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    let solid = 0;
    for (let c = 0; c < 3; c += 1) {
      const [was, page] = [pixels[i + c]!, paper[c]!];
      const out = was > page ? (was - page) / (255 - page) : was < page ? (page - was) / page : 0;
      if (out > solid) solid = out;
    }
    if (solid > 0) {
      // The colour that, this solid over the paper, is the colour that was there.
      for (let c = 0; c < 3; c += 1) pixels[i + c] = (pixels[i + c]! - paper[c]!) / solid + paper[c]!;
    }
    pixels[i + 3] = pixels[i + 3]! * solid;
  }
}
