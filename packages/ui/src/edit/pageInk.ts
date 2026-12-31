import type { Extent } from './blockGeometry';
import type { ParagraphBox } from './geometry';

/**
 * Words taken off a page that is drawn already: which pixels of its canvas
 * are theirs, on what paper they stand and in what ink. All of it is
 * arithmetic on pixels, apart from the canvas they come from
 * (`blockPicture.ts`), so each rule can be tested by itself.
 */

/** A piece of the page's canvas, and where that piece lies on the page in CSS px. */
export interface Piece {
  /** In canvas pixels. */
  from: { x: number; y: number; width: number; height: number };
  /** In CSS px from the page's corner. */
  at: ParagraphBox;
}

/** How much more than a box is taken with it on each side, in px. */
export interface Reach {
  up: number;
  down: number;
  across: number;
}

/**
 * The piece of a page's canvas that `box` is drawn on, and `reach` round it.
 * It is cut at whole canvas pixels: laid back where it came from, it covers
 * the page exactly, at any zoom and any scaling of the screen. `null` when
 * nothing of the box is on the canvas.
 */
export function pieceOf(box: ParagraphBox, canvas: Extent, sheet: Extent, reach: Reach): Piece | null {
  const [perX, perY] = [canvas.width / sheet.width, canvas.height / sheet.height];
  if (!(perX > 0) || !(perY > 0) || !Number.isFinite(perX) || !Number.isFinite(perY)) return null;
  const x0 = Math.max(0, Math.floor((box.x - reach.across) * perX));
  const y0 = Math.max(0, Math.floor((box.y - reach.up) * perY));
  const x1 = Math.min(canvas.width, Math.ceil((box.x + box.width + reach.across) * perX));
  const y1 = Math.min(canvas.height, Math.ceil((box.y + box.height + reach.down) * perY));
  if (x1 <= x0 || y1 <= y0) return null;
  const from = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  return { from, at: { x: x0 / perX, y: y0 / perY, width: from.width / perX, height: from.height / perY } };
}

/** The pixels of a piece, RGBA, row by row. */
export interface Pixels extends Extent {
  data: Uint8ClampedArray;
}

/** A part of a piece, in its pixels; `x1` and `y1` are just past its end. */
export interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Colour = readonly [red: number, green: number, blue: number];

const WHITE: Colour = [255, 255, 255];
/** Enough of an edge to know its colour by. */
const EDGE_SAMPLES = 1200;

/**
 * The colour of the paper round `box`: the one most of its edge has. Nearly
 * always white; the grey of a table's heading or the cream of a scan otherwise.
 */
export function paperOf({ data, width, height }: Pixels, box: PixelBox): Colour {
  const [x0, y0] = [Math.max(0, box.x0), Math.max(0, box.y0)];
  const [wide, high] = [Math.min(width, box.x1) - x0, Math.min(height, box.y1) - y0];
  if (!(wide > 0) || !(high > 0) || data.length < width * height * 4) return WHITE;
  const edge = 2 * (wide + high);
  const step = Math.max(1, Math.floor(edge / EDGE_SAMPLES));
  // Shades near one another count together, so the grain of a scan does not split its paper's vote.
  const votes = new Map<number, [count: number, red: number, green: number, blue: number]>();
  for (let n = 0; n < edge; n += step) {
    const [x, y] =
      n < wide ? [n, 0] : n < 2 * wide ? [n - wide, high - 1] : n < 2 * wide + high ? [0, n - 2 * wide] : [wide - 1, n - 2 * wide - high];
    const at = ((y0 + y) * width + x0 + x) * 4;
    const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
    const shade = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const vote = votes.get(shade) ?? [0, 0, 0, 0];
    votes.set(shade, [vote[0] + 1, vote[1] + r, vote[2] + g, vote[3] + b]);
  }
  return commonest(votes) ?? WHITE;
}

/** The colour with the most votes: the middle of all that voted for it. */
function commonest(votes: ReadonlyMap<number, readonly [count: number, red: number, green: number, blue: number]>): Colour | null {
  let most: readonly [number, number, number, number] = [0, 0, 0, 0];
  for (const vote of votes.values()) if (vote[0] > most[0]) most = vote;
  const [count, r, g, b] = most;
  return count === 0 ? null : [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

/** How far a colour stands out from the paper: 0 for the paper's own, 1 for as far as it goes. */
function standsOut(data: Uint8ClampedArray, at: number, paper: Colour): number {
  let most = 0;
  for (let c = 0; c < 3; c += 1) {
    const was = data[at + c]!;
    const page = paper[c]!;
    if (was === page) continue;
    const out = was > page ? (was - page) / (255 - page) : (page - was) / page;
    if (out > most) most = out;
  }
  return most;
}

/* ------------------------------------------------ whose ink is whose */

/** Nearer the paper than this is paper; the softest edge of a letter stands out further. */
const PAPER_SHADE = 0.04;
/** More strokes than this is no text on plain paper but a photograph or a noisy scan, where nothing can be told apart. */
const MAX_STROKES = 200_000;
/** In letters' sizes: a dot or a mark is no larger, and a rule is no thicker. */
const MARK = 0.7;
const RULE = 0.15;

/** Some words on a piece of a page. */
export interface WordsAt {
  /** The box of their lines. */
  box: PixelBox;
  /** Where the bodies of their letters are: from the top of the first line's to the line the last ones stand on. */
  letters: PixelBox;
}

/**
 * Which pixels of a piece are the ink of `words`: 1 for those, 0 for the
 * rest. The tail of an Arabic letter, and the dots under it, hang well below
 * the box of their line, and a form has rules and other words just as near.
 * So the ink is taken by what is joined together: a letter that begins in the
 * box is the words' to its end, and a mark that stands by itself belongs to
 * the letters it is nearest to, theirs or those of `others`. A rule that runs
 * on past them stays on the page, also where letters touch it.
 *
 * `letter` is the size of the letters, in the piece's pixels.
 */
export function ownInk(pixels: Pixels, paper: Colour, { box: words, letters }: WordsAt, others: readonly WordsAt[], letter: number): Uint8Array {
  const { data, width, height } = pixels;
  const own = new Uint8Array(width * height);
  const ink = new Uint8Array(width * height);
  const [acrossRow, downColumn] = [new Int32Array(height), new Int32Array(width)];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (standsOut(data, (y * width + x) * 4, paper) <= PAPER_SHADE) continue;
      ink[y * width + x] = 1;
      acrossRow[y]! += 1;
      downColumn[x]! += 1;
    }
  }
  const rows = rulesIn(acrossRow, width, letter);
  const columns = rulesIn(downColumn, height, letter);
  for (const [from, to] of rows) ink.fill(0, from * width, to * width);
  for (const [from, to] of columns) for (let y = 0; y < height; y += 1) ink.fill(0, y * width + from, y * width + to);

  const strokes = strokesOf(ink, width, height);
  if (!strokes) {
    for (let y = Math.max(0, words.y0); y < Math.min(height, words.y1); y += 1) {
      own.fill(1, y * width + Math.max(0, words.x0), y * width + Math.min(width, words.x1));
    }
    return own;
  }

  const whose = (shape: Shape): 'words' | 'in the box' | 'page' => {
    const [wide, high] = [shape.x1 - shape.x0, shape.y1 - shape.y0];
    const [x, y] = [(shape.x0 + shape.x1) / 2, (shape.y0 + shape.y1) / 2];
    /** From the middle of it to the letters of some words; 0 among them. */
    const to = (box: PixelBox) => Math.hypot(Math.max(box.x0 - x, 0, x - box.x1), Math.max(box.y0 - y, 0, y - box.y1));
    const nearest = Math.min(...others.map((one) => to(one.letters)));
    const runsOn = shape.x0 === 0 || shape.y0 === 0 || shape.x1 === width || shape.y1 === height;
    if (!shape.begins) return !runsOn && Math.max(wide, high) <= letter * MARK && to(letters) <= nearest ? 'words' : 'page';
    if (nearest === 0 && to(letters) > 0) return 'page';
    if (!runsOn) return 'words';
    return Math.min(wide, high) <= letter * RULE ? 'page' : 'in the box';
  };
  const { at, shapeOf } = strokes;
  const shapes = new Map<number, Shape>();
  for (let n = 0; n * 3 < at.length; n += 1) {
    const [y, from, to] = [at[n * 3]!, at[n * 3 + 1]!, at[n * 3 + 2]!];
    const begins = y >= words.y0 && y < words.y1 && from < words.x1 && to > words.x0;
    const shape = shapes.get(shapeOf(n));
    if (!shape) {
      shapes.set(shapeOf(n), { x0: from, y0: y, x1: to, y1: y + 1, begins });
      continue;
    }
    shape.x0 = Math.min(shape.x0, from);
    shape.x1 = Math.max(shape.x1, to);
    shape.y1 = y + 1;
    shape.begins ||= begins;
  }
  const owner = new Map([...shapes].map(([n, shape]) => [n, whose(shape)]));
  for (let n = 0; n * 3 < at.length; n += 1) {
    const [y, from, to] = [at[n * 3]!, at[n * 3 + 1]!, at[n * 3 + 2]!];
    const of = owner.get(shapeOf(n));
    if (of === 'words') own.fill(1, y * width + from, y * width + to);
    else if (of === 'in the box' && y >= words.y0 && y < words.y1) {
      const [start, end] = [Math.max(from, words.x0), Math.min(to, words.x1)];
      if (end > start) own.fill(1, y * width + start, y * width + end);
    }
  }

  // A tail that crosses a rule goes on under it: it is the words' there too.
  for (const [from, to] of rows) {
    if (from === 0 || to === height) continue;
    for (let x = 0; x < width; x += 1) {
      if (!own[(from - 1) * width + x] || !own[to * width + x]) continue;
      for (let y = from; y < to; y += 1) own[y * width + x] = 1;
    }
  }
  return own;
}

/** What is joined together in one piece. */
interface Shape extends PixelBox {
  /** Some of it is in the words' box. */
  begins: boolean;
}

/** The rules that run from one side of a piece to the other: where each starts and just past its end, from how much of every line is ink. */
function rulesIn(inked: Int32Array, full: number, letter: number): [from: number, to: number][] {
  const rules: [number, number][] = [];
  const thickest = Math.max(1, letter * RULE);
  for (let n = 0; n < inked.length; n += 1) {
    if (inked[n]! < full || full === 0) continue;
    const from = n;
    while (n < inked.length && inked[n] === full) n += 1;
    if (n - from <= thickest) rules.push([from, n]);
  }
  return rules;
}

/**
 * The ink of a piece as strokes along its rows, and which of them are joined
 * into one shape, corner to corner as well. `null` when there are too many.
 */
function strokesOf(ink: Uint8Array, width: number, height: number): { at: readonly number[]; shapeOf: (stroke: number) => number } | null {
  /** Of each stroke: its row, where it starts and just past its end. */
  const at: number[] = [];
  /** For each stroke another it is joined to; itself where it speaks for its shape. */
  const joined: number[] = [];
  const shapeOf = (stroke: number): number => {
    let n = stroke;
    while (joined[n] !== n) {
      joined[n] = joined[joined[n]!]!;
      n = joined[n]!;
    }
    return n;
  };
  let rowAbove = 0;
  for (let y = 0; y < height; y += 1) {
    const row = joined.length;
    let above = rowAbove;
    for (let x = 0; x < width; x += 1) {
      if (!ink[y * width + x]) continue;
      const from = x;
      while (x < width && ink[y * width + x]) x += 1;
      const n = joined.length;
      at.push(y, from, x);
      joined.push(n);
      while (above < row && at[above * 3 + 2]! < from) above += 1;
      for (let one = above; one < row && at[one * 3 + 1]! <= x; one += 1) joined[shapeOf(one)] = shapeOf(n);
    }
    if (joined.length > MAX_STROKES) return null;
    rowAbove = row;
  }
  return { at, shapeOf };
}

/* -------------------------------------------------- the ink by itself */

/** Nearer the paper than this, there are no words to take a colour from. */
const FAINTEST = 0.08;

/**
 * The colour of the ink that `own` marks: the one most of what stands out
 * from the paper has. The soft edges of letters are left out, or thin black
 * letters would come out grey. `null` where there is only paper.
 */
export function inkOf({ data }: Pixels, paper: Colour, own: Uint8Array): Colour | null {
  let most = 0;
  for (let n = 0; n < own.length; n += 1) if (own[n]) most = Math.max(most, standsOut(data, n * 4, paper));
  if (most < FAINTEST) return null;
  const votes = new Map<number, [count: number, red: number, green: number, blue: number]>();
  for (let n = 0; n < own.length; n += 1) {
    if (!own[n] || standsOut(data, n * 4, paper) < most * 0.85) continue;
    const [r, g, b] = [data[n * 4]!, data[n * 4 + 1]!, data[n * 4 + 2]!];
    const shade = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const vote = votes.get(shade) ?? [0, 0, 0, 0];
    votes.set(shade, [vote[0] + 1, vote[1] + r, vote[2] + g, vote[3] + b]);
  }
  return commonest(votes);
}

/**
 * Leaves only the ink that `own` marks: everything else becomes clear, and
 * the ink as solid as it stands out from the paper. Laid back on that paper it
 * is what was there, to the shade; laid anywhere else, what is under it shows
 * between the letters. The pixels are changed where they lie.
 */
export function inkAlone({ data }: Pixels, paper: Colour, own: Uint8Array): void {
  for (let n = 0; n < own.length; n += 1) {
    const at = n * 4;
    if (!own[n]) {
      data[at + 3] = 0;
      continue;
    }
    const solid = standsOut(data, at, paper);
    // The colour that, this solid over the paper, is the colour that was there.
    if (solid > 0) for (let c = 0; c < 3; c += 1) data[at + c] = (data[at + c]! - paper[c]!) / solid + paper[c]!;
    data[at + 3] = data[at + 3]! * solid;
  }
}

/**
 * Paper where `own` has ink, and nothing anywhere else: laid over the page,
 * the words are gone from it and all else is there. A pixel wider all round,
 * because a browser lays a canvas between the pixels of the screen, and a
 * hair of every letter showed at the edge.
 */
export function paperOver({ data, width, height }: Pixels, paper: Colour, own: Uint8Array): void {
  data.fill(0);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!own[y * width + x]) continue;
      for (let down = Math.max(0, y - 1); down <= Math.min(height - 1, y + 1); down += 1) {
        for (let across = Math.max(0, x - 1); across <= Math.min(width - 1, x + 1); across += 1) {
          const at = (down * width + across) * 4;
          data[at] = paper[0];
          data[at + 1] = paper[1];
          data[at + 2] = paper[2];
          data[at + 3] = 255;
        }
      }
    }
  }
}
