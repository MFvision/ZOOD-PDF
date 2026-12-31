/**
 * Where each page of a file stands in the picker, worked out rather than
 * measured: every page has a box of the same size, so which rows are near
 * the view, and which page is under the pointer, are sums. A file of
 * thousands of pages then costs no more than the dozen on screen.
 *
 * Distances run from the side the language reads from (`x` grows leftwards
 * in Arabic) and from the top of the first row.
 */

export interface PageGrid {
  columns: number;
  rows: number;
  /** The box a page is fitted in. */
  width: number;
  height: number;
  /** Between two boxes side by side. */
  gap: number;
  /** From the top of a row to the top of the next. */
  pitch: number;
}

/** An A4 page's height over its width: the shape the sizes below are for. */
const A4 = Math.SQRT2;
/** The narrowest a page's box gets while there is room for more than two, and the widest. */
const NARROWEST = 148;
const WIDEST = 232;
/** Two pages side by side on a phone or in the smallest window. */
const NARROWEST_OF_TWO = 104;
/** Under a page: its number, and the space before the next row. */
export const UNDER_PAGE = 44;
/** A page longer than this for its width (a till roll) is drawn smaller, not given a taller box. */
const TALLEST = 1.5;
/** And a banner is not given a box too low to press. */
const LOWEST = 0.5;

/** The shape of the boxes: tall enough for the tallest usual page of the file. */
export function boxShape(sizes: readonly (readonly [number, number])[]): number {
  let shape = 0;
  for (const [width, height] of sizes) if (width > 0 && height > 0) shape = Math.max(shape, height / width);
  return shape > 0 ? Math.min(TALLEST, Math.max(LOWEST, shape)) : A4;
}

/**
 * The grid for `count` pages in a view of `width` by `height`. Wide pages
 * get wider boxes, so a slide is as easy to know as a letter. A page is
 * never taller than the view while it is still large enough to know, and a
 * file short enough to be seen whole gets larger pages rather than empty
 * space. `between` leaves the gap after the last box of a row too, for the
 * scissors that stand there.
 */
export function pageGrid(view: { width: number; height: number }, count: number, shape: number, gap: number, between: boolean): PageGrid {
  const even = Math.sqrt(A4 / shape);
  const across = view.width + (between ? 0 : gap);
  const whole = Math.max(NARROWEST_OF_TWO * even, (view.height - UNDER_PAGE) / shape);
  const boxAt = (columns: number) => Math.max(1, Math.floor(Math.min(WIDEST * even, whole, across / columns - gap)));
  const pitchAt = (columns: number) => Math.round(boxAt(columns) * shape) + UNDER_PAGE;
  let columns = Math.max(1, Math.floor(across / (NARROWEST * even + gap)));
  if (columns === 1 && across >= 2 * (NARROWEST_OF_TWO * even + gap)) columns = 2;
  while (columns > 1 && Math.ceil(count / (columns - 1)) * pitchAt(columns - 1) <= view.height) columns -= 1;
  return {
    columns,
    rows: Math.ceil(count / columns),
    width: boxAt(columns),
    height: Math.round(boxAt(columns) * shape),
    gap,
    pitch: pitchAt(columns),
  };
}

/** The rows that touch the stretch from `top` to `bottom`: the first, and the one after the last. */
export function rowsBetween(grid: PageGrid, top: number, bottom: number): [number, number] {
  const first = Math.min(Math.max(0, Math.floor(top / grid.pitch)), grid.rows);
  return [first, Math.min(grid.rows, Math.max(first, Math.ceil(bottom / grid.pitch)))];
}

const within = (value: number, last: number) => Math.min(Math.max(0, value), Math.max(0, last));

/** The page whose box is at this place; null between boxes. */
export function pageAt(grid: PageGrid, count: number, x: number, y: number): number | null {
  const column = Math.floor(x / (grid.width + grid.gap));
  const row = Math.floor(y / grid.pitch);
  if (x < 0 || y < 0 || column >= grid.columns || x - column * (grid.width + grid.gap) > grid.width) return null;
  const page = row * grid.columns + column;
  return page < count ? page : null;
}

/** The page nearest this place, for a sweep that leaves the boxes or the view. */
export function nearestPage(grid: PageGrid, count: number, x: number, y: number): number {
  const column = within(Math.round((x - grid.width / 2) / (grid.width + grid.gap)), grid.columns - 1);
  const row = within(Math.floor(y / grid.pitch), grid.rows - 1);
  return within(row * grid.columns + column, count - 1);
}

/** The place to cut (after which page) nearest this place in its row; null in a row that has none. */
export function cutAt(grid: PageGrid, count: number, x: number, y: number): number | null {
  const row = Math.floor(y / grid.pitch);
  if (y < 0 || row * grid.columns > count - 2) return null;
  return nearestCut(grid, count, x, y);
}

/** The place to cut nearest this place, for a sweep. */
export function nearestCut(grid: PageGrid, count: number, x: number, y: number): number {
  const column = within(Math.round((x - grid.width - grid.gap / 2) / (grid.width + grid.gap)), grid.columns - 1);
  const row = within(Math.floor(y / grid.pitch), grid.rows - 1);
  return within(row * grid.columns + column, count - 2);
}

/**
 * Where a key moves to from `from`, among `items` things laid out in this
 * grid; null for a key that does not move. The arrows follow the eye: in
 * Arabic the left one goes forward.
 */
export function moveBy(key: string, from: number, items: number, grid: PageGrid, rtl: boolean, viewHeight: number): number | null {
  const last = items - 1;
  const screen = Math.max(1, Math.floor(viewHeight / grid.pitch)) * grid.columns;
  // Up and down keep to the column while there is a row to go to.
  const down = (by: number) => (from + by <= last ? from + by : Math.floor(from / grid.columns) < Math.floor(last / grid.columns) ? last : from);
  const up = (by: number) => (from - by >= 0 ? from - by : by > grid.columns ? from % grid.columns : from);
  switch (key) {
    case 'ArrowRight':
      return within(from + (rtl ? -1 : 1), last);
    case 'ArrowLeft':
      return within(from + (rtl ? 1 : -1), last);
    case 'ArrowDown':
      return down(grid.columns);
    case 'ArrowUp':
      return up(grid.columns);
    case 'PageDown':
      return down(screen);
    case 'PageUp':
      return up(screen);
    case 'Home':
      return 0;
    case 'End':
      return Math.max(0, last);
    default:
      return null;
  }
}

/**
 * The pages to draw, in the order to draw them: `first` (the page in hand)
 * if it is on screen, then what is on screen from its top, then the rows
 * just below it and just above it, the nearer the sooner.
 */
export function drawingOrder(grid: PageGrid, count: number, seen: [number, number], near: [number, number], first: number | null): number[] {
  const order = new Set<number>();
  const take = (row: number) => {
    for (let page = row * grid.columns; page < Math.min(count, (row + 1) * grid.columns); page += 1) order.add(page);
  };
  if (first !== null && Math.floor(first / grid.columns) >= seen[0] && Math.floor(first / grid.columns) < seen[1] && first < count) order.add(first);
  for (let row = seen[0]; row < seen[1]; row += 1) take(row);
  for (let step = 0; seen[1] + step < near[1] || seen[0] - 1 - step >= near[0]; step += 1) {
    if (seen[1] + step < near[1]) take(seen[1] + step);
    if (seen[0] - 1 - step >= near[0]) take(seen[0] - 1 - step);
  }
  return [...order];
}
