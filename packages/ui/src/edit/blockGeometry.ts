import type { TextDirection } from '../core/types';
import type { ParagraphBox } from './geometry';
import { directionOf } from './typeset';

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

/**
 * What two ways of adding up the same letters can differ by, in points. The
 * most the engine was off by was a tenth of it, on the largest page there is.
 */
export const HAIR = 0.01;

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
 *
 * It stops a hair inside the edge, not on it. A file keeps a place in shorter
 * numbers than the screen does, and on the very edge of a page that is stored
 * turned a line came out 0.0001 pt past it: whole to look at, but a reader
 * that leaves out what is off the page (poppler) read "age" for "Page". With
 * no more than that hair left, on either side of where it stopped, there is
 * nowhere to go: else each push against the edge is a change to the file that
 * nobody can see, and an Undo that seems to do nothing (row D5, 2026-12-31).
 */
function travel(start: number, size: number, room: number): [low: number, high: number] {
  const toStart = HAIR - start;
  const toEnd = room - HAIR - start - size;
  const worthGoing = (far: number) => (Math.abs(far) < 2 * HAIR ? 0 : far);
  return [worthGoing(Math.min(0, toStart, toEnd)), worthGoing(Math.max(0, toStart, toEnd))];
}

/** How far past each edge of its box a text reaches: left, top, right, bottom. */
export type Reach = readonly number[];

/**
 * `box`, and the points its letters and marks are drawn from. A vowel mark or
 * the dots of a letter can start beside or under the letters, with their ink
 * over them, and a reader that leaves out what starts off the page (poppler)
 * dropped them from a text set down at the very edge: the dots of most Arabic
 * letters at the foot of a page made in Chrome (row D9, 2027-01-01).
 */
function withReach(box: ParagraphBox, [left = 0, top = 0, right = 0, bottom = 0]: Reach): ParagraphBox {
  return { x: box.x - left, y: box.y - top, width: left + box.width + right, height: top + box.height + bottom };
}

/** `by`, cut short where it would take `box`, or what it reaches past it, off a page of `page`'s size. */
export function keepOnPage([dx, dy]: Shift, box: ParagraphBox, page: Extent, reach: Reach = []): Shift {
  const all = withReach(box, reach);
  const [left, right] = travel(all.x, all.width, page.width);
  const [up, down] = travel(all.y, all.height, page.height);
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
export function growsOnPage(box: ParagraphBox, direction: TextDirection, factor: number, page: Extent, reach: Reach = []): boolean {
  const wide = box.width * factor;
  const x = direction === 'rtl' ? box.x + box.width - wide : box.x;
  const grown = withReach(
    { x, y: box.y, width: wide, height: box.height * factor },
    reach.map((by) => by * factor),
  );
  const now = withReach(box, reach);
  const [startsAt, endsAt] = [grown.x, grown.x + grown.width];
  const [onLeft, onRight] = [startsAt >= HAIR, endsAt <= page.width - HAIR];
  // Its start edge and its top stay where they are. What reaches past them
  // grows, and is asked about only if it is on the page now.
  const across = direction === 'rtl' ? onLeft && (onRight || now.x + now.width > page.width - HAIR) : onRight && (onLeft || now.x < HAIR);
  return across && (grown.y >= HAIR || now.y < HAIR) && grown.y + grown.height <= page.height - HAIR;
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

/** Between the words and the edge of the page, in points, when it is the edge that stops them. */
const EDGE = 4;

/** A line is not made shorter than this for the edge being near, in sizes of its letters: a name or a date stands on one. */
const SHORT_LINE = 12;

/** What the words of a new line take by now: the longest line of them, the longest word, and the size of the letters. */
export interface WordsTake {
  line: number;
  word: number;
  size: number;
}

export interface LinePlace {
  /** Where it starts. */
  x: number;
  /** How far it may run from there. */
  most: number;
  /** It is longer than that, and goes on to a next line. */
  wraps: boolean;
}

/**
 * Where a new line starts, and how far it may run, so that all of it stays on
 * the page: at `x`, where the person clicked, and at the edge of the page it
 * goes on to a next line. So near the edge that there is no room for a short
 * line, or for its longest word, it starts further in, by as little as that
 * takes. (It used to move in for any line, and a long one that was typed on
 * the blank line of a form slid back over what is printed before it.)
 */
export function lineOnPage(x: number, words: WordsTake, direction: TextDirection, page: Extent): LinePlace {
  if (direction === 'rtl') {
    const mirrored = lineOnPage(page.width - x, words, 'ltr', page);
    return { ...mirrored, x: page.width - mirrored.x };
  }
  const needs = Math.min(words.line, Math.max(words.word, SHORT_LINE * words.size));
  const start = Math.max(Math.min(x, EDGE), Math.min(x, page.width - EDGE - needs));
  const most = Math.max(EDGE, page.width - EDGE - start);
  // Just given the room it needs, a line does not go on to another, whatever the last decimal says.
  return { x: start, most, wraps: words.line > most + HAIR };
}

/**
 * The way the text nearest to `at` runs, of those that have a letter to say
 * it; `null` when none has. A number typed by itself (a date, a telephone
 * number) stands on that text's side: run to the right of the click at the end
 * of an Arabic blank, it lay over the label.
 */
export function wayBeside(at: { x: number; y: number }, texts: readonly (ParagraphBox & { text: string })[]): TextDirection | null {
  let way: TextDirection | null = null;
  let near = Infinity;
  for (const { x, y, width, height, text } of texts) {
    const away = Math.hypot(Math.max(x - at.x, 0, at.x - x - width), Math.max(y - at.y, 0, at.y - y - height));
    const its = away < near ? directionOf(text) : null;
    if (its) [way, near] = [its, away];
  }
  return way;
}

/** Where a line's top is when the middle of its letters is at `y`, kept on the page: a click means the middle of what will stand there. */
export function topAround(y: number, size: number, page: Extent): number {
  return Math.max(0, Math.min(y - size * 0.65, page.height - size * 1.2));
}

/* --------------------------------------------------------------- tools */

/** Where the tools of a block stand: beside it, never on it while there is anywhere else. */
export type ToolsSide = 'above' | 'below' | 'after' | 'before' | 'left' | 'right' | 'over';

export interface ToolsPlace {
  x: number;
  y: number;
  side: ToolsSide;
}

/** What there is on screen round a block, for where its tools go: all in the same px. */
export interface Around {
  /** The part of the page on screen. */
  view: ParagraphBox;
  /** Between the block and its tools. */
  gap: number;
  /** The other text on the page. */
  others?: readonly ParagraphBox[];
  /** The side the tools are on: kept while it does as well as any, so that they do not jump about beside the same text. */
  was?: ToolsSide | null;
  /** How much of the height of the row is the line that is said with it: the buttons are what is put level with a block. */
  said?: number;
  /** More is typed after this text, place after place: below it and beside it is where the hand goes next. */
  goesOn?: boolean;
}

/** What the tools and a text may share before they cover it, in px: a letter's box has some air round it. */
const GRAZE = 2;

/** How far along from the end of a text its tools may stand and still be seen to be its own, in px. */
const REACH = 100;

const covers = (one: ParagraphBox, other: ParagraphBox) =>
  one.x + one.width - other.x > GRAZE &&
  other.x + other.width - one.x > GRAZE &&
  one.y + one.height - other.y > GRAZE &&
  other.y + other.height - one.y > GRAZE;

/**
 * Where the row of tools goes for `block`: above it, below it, or in its own
 * row past its end, the first of these where it covers none of the `others`.
 * (Above a short line they lay on the line before it, which could not be
 * clicked until the tools were gone.) In the middle of print there is no such
 * place: then above it, below it when there is no room above, and beside it
 * when it is as tall as the view (`column` is the row stood on its end). Only
 * a block that fills the whole view has them over it, in the corner where its
 * words start, for there is nowhere else.
 *
 * While a form is filled in, place after place (`goesOn`), they keep above:
 * the next place is below or beside, and one that lay under the tools could
 * not be clicked. There they go along past what was typed just above.
 *
 * The tools stay inside `view` however the page is scrolled or zoomed. A
 * block that is itself out of sight keeps its tools where they would be, out
 * of sight too.
 */
export function placeTools(block: ParagraphBox, direction: TextDirection, row: Extent, column: Extent, around: Around): ToolsPlace {
  const { view, gap, others = [], was = null, said = 0, goesOn = false } = around;
  const [left, right] = [view.x, view.x + view.width];
  const [top, bottom] = [view.y, view.y + view.height];
  const inside = (at: number, size: number, low: number, high: number) => Math.max(low, Math.min(at, high - size));
  const startOf = (size: number) => (direction === 'rtl' ? block.x + block.width - size : block.x);

  const above = block.y - gap - row.height;
  const below = block.y + block.height + gap;
  const seen = block.x < right && block.x + block.width > left && block.y < bottom && block.y + block.height > top;
  if (!seen) return { x: startOf(row.width), y: above, side: 'above' };

  const x = inside(startOf(row.width), row.width, left, right);
  const aboveIt: ToolsPlace = { x, y: above, side: 'above' };
  const belowIt: ToolsPlace = { x, y: below, side: 'below' };
  const [roomAbove, roomBelow] = [above >= top, below + row.height <= bottom];
  const stay = (places: readonly ToolsPlace[]) => places.find((one) => one.side === was) ?? places[0];

  if (!roomAbove && !roomBelow) {
    // As tall as the view: the row stands on its end beside it.
    const y = inside(Math.max(block.y, top), column.height, top, bottom);
    const [onRight, onLeft] = [block.x + block.width + gap, block.x - gap - column.width];
    const beside: ToolsPlace[] = [];
    if (onRight + column.width <= right) beside.push({ x: onRight, y, side: 'right' });
    if (onLeft >= left) beside.push({ x: onLeft, y, side: 'left' });
    return stay(beside) ?? { x, y: top, side: 'over' };
  }

  if (goesOn && roomAbove) {
    const buttons = { x, y: above + said, width: row.width, height: row.height - said };
    return { ...aboveIt, x: pastThem(buttons, others, direction, gap, block, view) ?? x };
  }

  const level = inside(block.y + (block.height - (row.height - said)) / 2, row.height, top, bottom);
  const [onRight, onLeft] = [block.x + block.width + gap, block.x - gap - row.width];
  const [after, before] = direction === 'rtl' ? [onLeft, onRight] : [onRight, onLeft];
  const besideIt: ToolsPlace[] = [
    { x: after, y: level, side: 'after' },
    { x: before, y: level, side: 'before' },
  ];
  const free = (goesOn ? [...besideIt, belowIt] : [aboveIt, belowIt, ...besideIt]).filter(
    (at) =>
      at.x >= left &&
      at.x + row.width <= right &&
      at.y >= top &&
      at.y + row.height <= bottom &&
      !others.some((one) => covers({ ...at, ...row }, one)),
  );
  return stay(free) ?? stay([...(roomAbove ? [aboveIt] : []), ...(roomBelow ? [belowIt] : [])]) ?? aboveIt;
}

/**
 * Where a row of buttons above `block` has to start to cover none of the
 * `others` there: past them, the way the words run. `null` when that is out of
 * the view, or so far along that they would be taken for another text's.
 */
function pastThem(
  buttons: ParagraphBox,
  others: readonly ParagraphBox[],
  direction: TextDirection,
  gap: number,
  block: ParagraphBox,
  view: ParagraphBox,
): number | null {
  const rtl = direction === 'rtl';
  const inTheWay = others
    .filter((one) => covers({ ...one, x: buttons.x, width: buttons.width }, buttons))
    .sort((one, other) => (rtl ? other.x + other.width - one.x - one.width : one.x - other.x));
  let x = buttons.x;
  for (const one of inTheWay) if (covers({ ...buttons, x }, one)) x = rtl ? one.x - gap - buttons.width : one.x + one.width + gap;
  const along = rtl ? block.x - (x + buttons.width) : x - (block.x + block.width);
  return along <= REACH && x >= view.x && x + buttons.width <= view.x + view.width ? x : null;
}

/** Which corner of its card the row of tools is in: the one next to the text. What is said with it grows away from there. */
export function cornerOf(side: ToolsSide, direction: TextDirection): { atRight: boolean; atFoot: boolean } {
  const startsRight = direction === 'rtl';
  const atRight = side === 'left' || (side === 'before' ? !startsRight : side !== 'right' && startsRight);
  return { atRight, atFoot: side === 'above' };
}

/** A box in points as it is on screen, in px. */
export function inPx(box: ParagraphBox, scale: number): ParagraphBox {
  return { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale };
}

/** Every text of a page but `own`, in px: what its tools should not cover. */
export function othersOn(list: readonly ParagraphBox[], own: ParagraphBox | null, scale: number): ParagraphBox[] {
  return list.filter((one) => one !== own).map((one) => inPx(one, scale));
}

/** What is left of `view` when a sheet of the app covers it from `from` down: the phone's tools panel. */
export function viewAbove(view: ParagraphBox, from: number): ParagraphBox {
  return { ...view, height: Math.max(0, Math.min(view.height, from - view.y)) };
}
