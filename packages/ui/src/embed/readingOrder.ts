import type { PdfPageGeometry, PdfRun } from '@embedpdf/models';

/**
 * The letters of a right-to-left line, counted in the order they are read.
 *
 * EmbedPDF selects text by PDFium's count of the page's characters: a drag
 * selects from the character under the press to the one under the pointer.
 * In a file a browser printed (and many others), PDFium counts an Arabic
 * line's pieces from the left of the line to the right — each piece turned
 * to reading order inside, the pieces not. A person dragging over three
 * Arabic lines, from the right end of the first to the left end of the third,
 * got the last word of the first line, the second line, and a letter of the
 * third (found 2026-12-21); a double click took half a word, where one piece
 * ended.
 *
 * So the page's geometry is handed to EmbedPDF with the pieces of each
 * right-to-left line counted from the right. Left-to-right lines, and lines
 * PDFium already counts from the right, are left exactly as they are. What is
 * copied is read from the page by Warraq's core, by where the selected
 * letters are (`embedText.ts`), so only the count changes here — and
 * `original` says, for each character, where PDFium has it.
 */

/** Letters written right to left: Hebrew, Arabic and their presentation forms. */
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const LETTER = /\p{L}/u;

/** More characters than this on a page and it is left as PDFium has it: the work here is for pages of text, not for a hostile file. */
export const MAX_ORDERED = 200_000;

/**
 * Two pieces further apart than this share of the type's size have a space
 * between them; closer, they are one word cut in pieces by how the file was
 * written (a browser's file has a piece for every few letters, each letter's
 * box tight around its ink).
 */
const WORD_GAP = 0.16;

export interface ReadingOrder {
  /** The page's runs, with right-to-left lines counted from the right. */
  geometry: PdfPageGeometry;
  /** For each character of `geometry`, in its count, the character's place in PDFium's. */
  original: number[];
  /** Where in `geometry`'s count a space was put back by the size of a gap (`WORD_GAP`): a guess, which `wordAt` checks. */
  guessed: number[];
}

type Glyph = PdfRun['glyphs'][number];

const boxless = (glyph: Glyph) => glyph.flags === 2 || glyph.width <= 0 || glyph.height <= 0;
const emptyRun = (run: PdfRun) => run.glyphs.every(boxless);
const rightEdge = (run: PdfRun) => run.rect.x + run.rect.width;

interface Line {
  /** Places in `geometry.runs`, in PDFium's order, the empty runs between them included. */
  runs: number[];
  /** The band its pieces stand in, and the size of its type. */
  top: number;
  bottom: number;
  size: number;
}

/**
 * How far from the middle of a line, in type sizes, a piece's own middle may
 * be. A letter's box can be as small as its dots (a browser's files give
 * boxes drawn tight around the ink), so pieces of one line share no height
 * to speak of; the next line's middle is a whole type size away or more.
 */
const LINE_REACH = 0.5;
/** How many pieces after one that stands off its line are looked at for the line going on (a mark drawn alone above its letters). */
const LOOK_AHEAD = 3;
/** A size of type below this is not one (a font scaled by its matrix says 1): the page's tall letters say it instead. */
const MIN_TYPE = 4;

const middle = (run: PdfRun) => run.rect.y + run.rect.height / 2;

/** The size of a run's type: what it says, or the height of the page's taller letters where it does not say. */
function typeSizes(runs: readonly PdfRun[]): (run: PdfRun) => number {
  const heights = runs.filter((run) => !emptyRun(run)).map((run) => run.rect.height).sort((a, b) => a - b);
  const tall = heights[Math.floor(heights.length * 0.9)] ?? 0;
  return (run) => (run.fontSize !== undefined && run.fontSize >= MIN_TYPE ? run.fontSize : tall);
}

/** The lines of a page already found: a drag asks at every move of the pointer. */
const found = new WeakMap<readonly PdfRun[], Line[]>();

/**
 * The lines of a page as a pointer meets them: `findLines`, with a mark
 * that ends a line put back on it. In a file a browser printed with a font
 * that joins letters into one shape, the last letters of a line can have
 * the box of the mark under them and nothing else: "الْمَكْتَبَةِ" ended
 * with a box four points high, a line's depth below the others, which was
 * a line of its own — and the line selected to its end stopped at
 * "الْمَكْتَبَ" (2026-12-21).
 */
function linesOf(runs: readonly PdfRun[]): Line[] {
  const known = found.get(runs);
  if (known) return known;
  const lines: Line[] = [];
  const all = findLines(runs);
  const sizeOf = typeSizes(runs);
  all.forEach((line, at) => {
    const before = lines[lines.length - 1];
    // What follows the line before with nothing between: PDFium's own line break (an empty piece) ends a line for good.
    const firstEmpty = line.runs.findIndex((run) => emptyRun(runs[run]!));
    const head = firstEmpty < 0 ? line.runs : line.runs.slice(0, firstEmpty);
    const rest = firstEmpty < 0 ? [] : line.runs.slice(firstEmpty);
    const follows = before !== undefined && head.length > 0 && !emptyRun(runs[before.runs[before.runs.length - 1]!]!);
    if (!before || !follows || !markOf(runs, before, head, all[at + 1])) {
      lines.push({ ...line, runs: [...line.runs] });
      return;
    }
    before.runs.push(...head);
    const pieces = rest.map((run) => runs[run]!).filter((run) => !emptyRun(run));
    if (pieces.length === 0) before.runs.push(...rest);
    else {
      lines.push({
        runs: rest,
        top: Math.min(...pieces.map((run) => run.rect.y)),
        bottom: Math.max(...pieces.map((run) => run.rect.y + run.rect.height)),
        size: Math.max(...pieces.map(sizeOf)),
      });
    }
  });
  found.set(runs, lines);
  return lines;
}

/** How many pieces a mark that ends a line may be, and how small beside the line's type. */
const MARK_PIECES = 3;
const MARK_HEIGHT = 0.5;

/** Whether the runs `head` are a mark or two standing off the end of `before`: small, beside where it ends, and nearer to it than to the line after. */
function markOf(runs: readonly PdfRun[], before: Line, head: readonly number[], after: Line | undefined): boolean {
  const pieces = head.map((at) => runs[at]!);
  const others = before.runs.map((at) => runs[at]!).filter((run) => !emptyRun(run));
  if (pieces.length === 0 || pieces.length > MARK_PIECES || others.length === 0 || before.size <= 0) return false;
  if (pieces.some((run) => run.rect.height > MARK_HEIGHT * before.size)) return false;
  const here = (Math.min(...pieces.map((run) => run.rect.y)) + Math.max(...pieces.map((run) => run.rect.y + run.rect.height))) / 2;
  const there = (before.top + before.bottom) / 2;
  if (Math.abs(here - there) > before.size) return false;
  if (after && after.size > 0 && Math.abs(here - (after.top + after.bottom) / 2) <= Math.abs(here - there)) return false;
  const left = Math.min(...others.map((run) => run.rect.x)) - before.size;
  const right = Math.max(...others.map(rightEdge)) + before.size;
  return pieces.every((run) => run.rect.x >= left && rightEdge(run) <= right);
}

function findLines(runs: readonly PdfRun[]): Line[] {
  const sizeOf = typeSizes(runs);
  const onLine = (line: Line, run: PdfRun) =>
    Math.abs(middle(run) - (line.top + line.bottom) / 2) <= LINE_REACH * Math.max(line.size, sizeOf(run));

  const lines: Line[] = [];
  let line: Line | null = null;
  for (let at = 0; at < runs.length; at += 1) {
    const run = runs[at]!;
    if (emptyRun(run)) {
      // What PDFium adds between pieces (a line break, a space) stays with the line before it.
      if (line) line.runs.push(at);
      else lines.push({ runs: [at], top: 0, bottom: 0, size: 0 });
      continue;
    }
    if (line && onLine(line, run)) {
      line.runs.push(at);
      line.top = Math.min(line.top, run.rect.y);
      line.bottom = Math.max(line.bottom, run.rect.y + run.rect.height);
      line.size = Math.max(line.size, sizeOf(run));
      continue;
    }
    // A mark above or below its letters, drawn alone, is still of this line when the line goes on after it.
    let goesOn = false;
    for (let next = at + 1, seen = 0; line && next < runs.length && seen < LOOK_AHEAD; next += 1) {
      if (emptyRun(runs[next]!)) continue;
      seen += 1;
      if (onLine(line, runs[next]!)) {
        goesOn = true;
        break;
      }
    }
    if (line && goesOn) {
      line.runs.push(at);
      continue;
    }
    line = { runs: [at], top: run.rect.y, bottom: run.rect.y + run.rect.height, size: sizeOf(run) };
    lines.push(line);
  }
  return lines;
}

/**
 * The line of the page that character `index` is on, as the first and last
 * character of it — what a triple click selects. EmbedPDF's own takes the
 * runs around the one clicked that share half its height, which in a line of
 * letters whose boxes are tight around their ink is a part of the line.
 */
export function lineAt(geometry: PdfPageGeometry, index: number): { from: number; to: number } | null {
  const runs = geometry.runs;
  for (const line of linesOf(runs)) {
    const pieces = line.runs.map((at) => runs[at]!).filter((run) => !emptyRun(run));
    if (!pieces.some((run) => index >= run.charStart && index < run.charStart + run.glyphs.length)) continue;
    return {
      from: Math.min(...pieces.map((run) => run.charStart)),
      to: Math.max(...pieces.map((run) => run.charStart + run.glyphs.length - 1)),
    };
  }
  return null;
}

/**
 * Where a selection that reaches letter `index` ends on that letter's line:
 * the letter itself, or the line's last letter when nothing of the line lies
 * past it (its first, going back).
 *
 * A selection is a stretch of the reading order, and a number or a Latin
 * word in an Arabic line runs the other way: "التاريخ: ١٦ سبتمبر ٢٠٢٦" ends,
 * at the left, with the "٢" its year begins with. A drag over the line to
 * its left end stopped there in the count and left "٠٢٦" out — the line with
 * a hole before its last letter, and a date copied without its year
 * (2026-12-21). At the end of a line there is nothing more to choose, so the
 * whole line is meant.
 */
export function reachOnLine(geometry: PdfPageGeometry, index: number, forward: boolean): number {
  const runs = geometry.runs;
  for (const line of linesOf(runs)) {
    const pieces = line.runs.map((at) => runs[at]!).filter((run) => !emptyRun(run));
    if (!pieces.some((run) => index >= run.charStart && index < run.charStart + run.glyphs.length)) continue;
    let first: { at: number; glyph: Glyph } | null = null;
    let last: { at: number; glyph: Glyph } | null = null;
    let reached: Glyph | null = null;
    for (const run of pieces) {
      run.glyphs.forEach((glyph, offset) => {
        if (boxless(glyph)) return;
        const at = run.charStart + offset;
        if (!first || at < first.at) first = { at, glyph };
        if (!last || at > last.at) last = { at, glyph };
        if (at === index) reached = glyph;
      });
    }
    const [start, end, here] = [first as { at: number; glyph: Glyph } | null, last as { at: number; glyph: Glyph } | null, reached as Glyph | null];
    if (!start || !end || !here || start.at === end.at) return index;
    const centre = (glyph: Glyph) => glyph.x + glyph.width / 2;
    // The line is read from the right when its first letter stands right of its last.
    const fromRight = centre(start.glyph) > centre(end.glyph);
    // Towards the line's end when going forward, towards its start when going back.
    const leftwards = fromRight === forward;
    const further = pieces.some((run) =>
      run.glyphs.some((glyph) => !boxless(glyph) && (leftwards ? centre(glyph) < here.x : centre(glyph) > here.x + here.width)),
    );
    if (further) return index;
    return forward
      ? Math.max(index, ...pieces.map((run) => run.charStart + run.glyphs.length - 1))
      : Math.min(index, ...pieces.map((run) => run.charStart));
  }
  return index;
}

/** A place on a page, in the page's own points from its top left corner. */
export interface PagePoint {
  x: number;
  y: number;
}

export interface Near {
  /** The letter the point is on; the line's last letter as read when the point is past the line's end, its first when before its start. */
  index: number;
  /** Whether the point is beside the line rather than on it: past its end, or before its start. */
  beside: 'start' | 'end' | null;
  /** The last letter of the line before this one, and the first of the line after it; -1 where there is none. */
  before: number;
  after: number;
}

/** A line of the page as a pointer meets it: its letters with their boxes, and where it lies. */
export interface Row {
  /** Its first and last character as read. */
  from: number;
  to: number;
  /** The middle of its type and the type's size. */
  middle: number;
  size: number;
  /** The box round all its letters. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Whether it is read from the right. */
  fromRight: boolean;
  /** Its letters that have a box, in reading order. */
  letters: { at: number; glyph: Glyph }[];
}

const rowsFound = new WeakMap<readonly PdfRun[], Row[]>();

/** The lines of a page with their letters, top to bottom as the page has them. */
export const pageRows = (geometry: PdfPageGeometry): readonly Row[] => rowsOf(geometry.runs);

function rowsOf(runs: readonly PdfRun[]): Row[] {
  const known = rowsFound.get(runs);
  if (known) return known;
  const rows: Row[] = [];
  for (const line of linesOf(runs)) {
    const letters: Row['letters'] = [];
    let from = Infinity;
    let to = -Infinity;
    for (const at of line.runs) {
      const run = runs[at]!;
      if (emptyRun(run)) continue;
      from = Math.min(from, run.charStart);
      to = Math.max(to, run.charStart + run.glyphs.length - 1);
      run.glyphs.forEach((glyph, offset) => {
        if (!boxless(glyph)) letters.push({ at: run.charStart + offset, glyph });
      });
    }
    if (letters.length === 0) continue;
    letters.sort((a, b) => a.at - b.at);
    const centre = (glyph: Glyph) => glyph.x + glyph.width / 2;
    rows.push({
      from,
      to,
      middle: (line.top + line.bottom) / 2,
      size: Math.max(line.size, 1),
      left: Math.min(...letters.map((letter) => letter.glyph.x)),
      right: Math.max(...letters.map((letter) => letter.glyph.x + letter.glyph.width)),
      top: Math.min(...letters.map((letter) => letter.glyph.y)),
      bottom: Math.max(...letters.map((letter) => letter.glyph.y + letter.glyph.height)),
      fromRight: centre(letters[0]!.glyph) > centre(letters[letters.length - 1]!.glyph),
      letters,
    });
  }
  rowsFound.set(runs, rows);
  return rows;
}

/** How far above or below a line's type, in type sizes, a point still counts as on the line. */
const ROW_REACH = 0.6;
/** How far beside a letter of the line, in type sizes, a press still means that letter. */
const PRESS_REACH = 0.75;

/**
 * The letter a pointer at `point` means, found the way a text field finds
 * it: the line by how high the point is, the letter by how far along.
 *
 * EmbedPDF asks which letter's ink is under the pointer, and failing that
 * takes the nearest ink by a measure that favours small boxes. With boxes
 * drawn tight around the ink that is a narrow target: a press at the start
 * of "الْعِلْمُ" took the mark over the lam, not the alef beside the
 * pointer, a drag to a line's end missed its comma, and past the end of
 * the line — in the margin, where a drag usually stops — nothing was under
 * the pointer and the selection stayed wherever it had last touched ink
 * (2026-12-21).
 *
 * `hit` is EmbedPDF's own answer (-1 for none). Null means that answer
 * stands: the pointer is on that letter's ink, or — for a press, when
 * `pulling` is false — it is not in a line, beside a letter. While a
 * selection is pulled, any place on the page reaches the nearest line.
 */
export function letterNear(geometry: PdfPageGeometry, point: PagePoint, hit: number, pulling: boolean): Near | null {
  const runs = geometry.runs;
  if (hit >= 0) {
    for (const run of runs) {
      const glyph = run.glyphs[hit - run.charStart];
      if (hit < run.charStart || !glyph) continue;
      const [x, y, width, height] = [glyph.tightX ?? glyph.x, glyph.tightY ?? glyph.y, glyph.tightWidth ?? glyph.width, glyph.tightHeight ?? glyph.height];
      if (point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height) return null;
      break;
    }
  }
  const rows = rowsOf(runs);
  let best = -1;
  let nearest = Infinity;
  let offMiddle = Infinity;
  rows.forEach((row, at) => {
    const above = Math.max(0, Math.abs(point.y - row.middle) - ROW_REACH * row.size);
    const aside = Math.max(0, row.left - point.x, point.x - row.right);
    if (!pulling && (above > 0 || aside > PRESS_REACH * row.size)) return;
    const away = above + aside;
    const off = Math.abs(point.y - row.middle);
    if (away < nearest || (away === nearest && off < offMiddle)) {
      best = at;
      nearest = away;
      offMiddle = off;
    }
  });
  const row = rows[best];
  if (!row) return null;
  const before = rows[best - 1]?.to ?? -1;
  const after = rows[best + 1]?.from ?? -1;

  if (pulling) {
    // Well above the line is before it, well below is after it; beside it, the side says which.
    const leftOf = point.x < row.left;
    const rightOf = point.x > row.right;
    let beside: Near['beside'] = null;
    if (point.y < row.middle - (ROW_REACH + 1) * row.size) beside = 'start';
    else if (point.y > row.middle + (ROW_REACH + 1) * row.size) beside = 'end';
    else if (leftOf) beside = row.fromRight ? 'end' : 'start';
    else if (rightOf) beside = row.fromRight ? 'start' : 'end';
    if (beside) return { index: beside === 'end' ? row.to : row.from, beside, before, after };
  }

  // Along the line: the letter whose width the point is in, or the nearest one.
  let found: { at: number; glyph: Glyph } | null = null;
  let score = Infinity;
  let apart = Infinity;
  for (const letter of row.letters) {
    const { glyph } = letter;
    const aside = Math.max(0, glyph.x - point.x, point.x - (glyph.x + glyph.width));
    const top = glyph.tightY ?? glyph.y;
    const height = glyph.tightHeight ?? glyph.height;
    const offInk = point.y >= top && point.y <= top + height ? 0 : 1;
    // A letter whose width the point is within comes before any other; of those, the one whose ink is at the point's height, then the one whose middle is nearest (a comma three points wide beside the letter before it). Failing all, the nearest along the line.
    const mark = (aside > 0 ? 100_000 + aside * 1000 : 0) + offInk * 1000 + Math.abs(glyph.x + glyph.width / 2 - point.x);
    if (mark < score) {
      score = mark;
      found = letter;
      apart = aside;
    }
  }
  // A press in a wide gap of the line (between two columns of a table) is not on its text.
  if (!found || (!pulling && apart > PRESS_REACH * row.size)) return null;
  return { index: (found as { at: number }).at, beside: null, before, after };
}

/** How many right-to-left and left-to-right letters the characters `from..to` are. */
function letters(text: string, from: number, to: number): { rtl: number; ltr: number } {
  let rtl = 0;
  let ltr = 0;
  for (let at = from; at < to && at < text.length; at += 1) {
    const char = text[at]!;
    if (RTL.test(char)) rtl += 1;
    else if (LETTER.test(char)) ltr += 1;
  }
  return { rtl, ltr };
}

/**
 * Whether a run's Arabic letters go from left to right — drawn order, which
 * PDFium did not turn: then the run is read from its end.
 */
function drawnOrder(run: PdfRun, text: string): boolean {
  let rising = 0;
  let falling = 0;
  let before: Glyph | null = null;
  run.glyphs.forEach((glyph, offset) => {
    if (boxless(glyph) || !RTL.test(text[run.charStart + offset] ?? '')) return;
    if (before) {
      if (glyph.x > before.x) rising += 1;
      else if (glyph.x < before.x) falling += 1;
    }
    before = glyph;
  });
  return rising > falling;
}

/**
 * `geometry` with its right-to-left lines counted in reading order, or null
 * when nothing on the page needs it. `text` is the page's characters as
 * PDFium counts them (its own text of the whole page).
 */
export function inReadingOrder(geometry: PdfPageGeometry, text: string): ReadingOrder | null {
  const runs = geometry.runs;
  let total = 0;
  for (const run of runs) total = Math.max(total, run.charStart + run.glyphs.length);
  if (total === 0 || total > MAX_ORDERED) return null;
  const page = letters(text, 0, text.length);
  if (page.rtl === 0) return null;

  const sizeOf = typeSizes(runs);
  const out: PdfRun[] = [];
  const original: number[] = [];
  const guessed: number[] = [];
  let changed = false;
  /** Adds a run's glyphs, in the given order, under the next numbers of the count. */
  const add = (run: PdfRun, offsets: readonly number[]) => {
    out.push({ ...run, charStart: original.length, glyphs: offsets.map((offset) => run.glyphs[offset]!) });
    for (const offset of offsets) original.push(run.charStart + offset);
  };
  const asIs = (run: PdfRun) => run.glyphs.map((_, offset) => offset);

  for (const line of findLines(runs)) {
    const pieces = line.runs.filter((at) => !emptyRun(runs[at]!));
    let rtl = 0;
    let ltr = 0;
    for (const at of pieces) {
      const run = runs[at]!;
      const count = letters(text, run.charStart, run.charStart + run.glyphs.length);
      rtl += count.rtl;
      ltr += count.ltr;
    }
    // A line with Arabic in it is read from the right where Arabic leads the line or the page.
    const fromRight = rtl > 0 && (rtl >= ltr || page.rtl > page.ltr);
    const sorted = fromRight ? [...pieces].sort((a, b) => rightEdge(runs[b]!) - rightEdge(runs[a]!) || a - b) : pieces;
    const turned = fromRight ? pieces.filter((at) => drawnOrder(runs[at]!, text)) : [];
    if (!fromRight || (turned.length === 0 && sorted.every((at, place) => at === pieces[place]))) {
      for (const at of line.runs) add(runs[at]!, asIs(runs[at]!));
      continue;
    }
    changed = true;
    // What PDFium added between the pieces as it counted them is put back where there is a space to see.
    const spare: { run: PdfRun; offset: number }[] = [];
    for (const at of line.runs) {
      const run = runs[at]!;
      if (emptyRun(run)) run.glyphs.forEach((_, offset) => spare.push({ run, offset }));
    }
    sorted.forEach((at, place) => {
      const run = runs[at]!;
      const offsets = asIs(run);
      add(run, turned.includes(at) ? offsets.reverse() : offsets);
      const next = sorted[place + 1];
      if (next === undefined || spare.length === 0) return;
      const after = runs[next]!;
      const gap = run.rect.x - rightEdge(after);
      if (gap > WORD_GAP * Math.max(sizeOf(run), sizeOf(after))) {
        const between = spare.shift()!;
        guessed.push(original.length);
        add(between.run, [between.offset]);
      }
    });
    // The rest end the line, as a line break did.
    for (const left of spare) add(left.run, [left.offset]);
  }
  if (!changed || original.length !== total) return null;
  return { geometry: { ...geometry, runs: out }, original, guessed };
}

/**
 * The stretches of PDFium's own count that the characters `start..start+count`
 * of a reordered page are, in the order they are read.
 */
export function originalSlices(original: readonly number[], start: number, count: number): { charIndex: number; charCount: number }[] {
  const slices: { charIndex: number; charCount: number }[] = [];
  const end = Math.min(original.length, start + count);
  for (let at = Math.max(0, start); at < end; at += 1) {
    const index = original[at]!;
    const last = slices[slices.length - 1];
    if (last && last.charIndex + last.charCount === index) last.charCount += 1;
    else slices.push({ charIndex: index, charCount: 1 });
  }
  return slices;
}

/** What is known of a page beyond its boxes, for finding a word on it (`wordAt`). */
export interface PageWords {
  /** The page's characters, in the count of its geometry. */
  chars: string;
  /** Where in that count a space is a guess (`ReadingOrder.guessed`). */
  guessed: ReadonlySet<number>;
  /** The page's words as Warraq's core reads them, each as `wordKey` has it. */
  known: ReadonlySet<string>;
}

/** Marks, the line that stretches a word, spaces, and the characters that only say a direction: none of them is a letter of a word. */
const NOT_A_LETTER = /[\p{M}\s\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
/** A bracket in a right-to-left line is drawn turned, and one reader can have it as drawn where the other has it as typed. */
const TURNED: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{', '>': '<', '»': '«' };

/**
 * A word as its letters alone, in a fixed order: the same for a word as
 * PDFium has its pieces and as Warraq's core reads it. The marks go (PDFium
 * has a shadda before its letter, the core after it), a letter with a hamza
 * and a letter in a presentation form are the letter, and the order goes: a
 * Latin word or a number in a right-to-left line is counted here from its
 * right end.
 */
export function wordKey(word: string): string {
  return [...word.normalize('NFKD').replace(NOT_A_LETTER, '')]
    .map((letter) => TURNED[letter] ?? letter)
    .sort()
    .join('');
}

/** A word is looked for among this many pieces on either side of the one clicked, and no piece of it is longer than this: past either, the click is EmbedPDF's. */
const MAX_WORD_PIECES = 8;
const MAX_PIECE_LETTERS = 256;

const glyphsFound = new WeakMap<readonly PdfRun[], (Glyph | undefined)[]>();

/** A page's glyphs by their place in the count. */
function glyphsOf(runs: readonly PdfRun[]): (Glyph | undefined)[] {
  const known = glyphsFound.get(runs);
  if (known) return known;
  const glyphs: (Glyph | undefined)[] = [];
  for (const run of runs) {
    if (!Number.isInteger(run.charStart) || run.charStart < 0 || run.charStart > MAX_ORDERED) continue;
    run.glyphs.forEach((glyph, offset) => {
      glyphs[run.charStart + offset] = glyph;
    });
  }
  glyphsFound.set(runs, glyphs);
  return glyphs;
}

/**
 * The word character `index` is in, as its first and last character — what
 * a double click selects — or null to leave the word to EmbedPDF.
 *
 * EmbedPDF's word is the letters between two spaces, and in a line counted
 * here from the right some of those spaces are guesses, put where the boxes
 * show a gap (`WORD_GAP`). A browser writes a dotted letter of some fonts
 * (Noto Naskh Arabic, the Arabic of every Android phone) as two shapes, its
 * dots and its body, under the one letter they stand for; PDFium has the
 * dots' box for the letter and nothing for the body. Beside such a letter
 * there is a gap inside the word: a double click on "المستندات" took
 * "المستندا", one on "دون" took "ن" (2026-12-21). No size of gap tells
 * those from the gaps between words — on that page the ones inside words
 * run to a third of the type's size, and the ones between words start at a
 * fifth, where a real space after a dotted letter was dropped by PDFium.
 *
 * But Warraq's core reads the words themselves. Pieces that only a guessed
 * space parts are one word when together they are a word of the page, and
 * of those the longest is taken: "قار", "ئ", "آ" and "خر" are "قارئ" and
 * "آخر". A space that is in the file is never crossed.
 */
export function wordAt(geometry: PdfPageGeometry, index: number, page: PageWords): { from: number; to: number } | null {
  const glyphs = glyphsOf(geometry.runs);
  /** Where EmbedPDF's own word ends: a space, a character with no box, or nothing. */
  const stop = (at: number) => {
    const glyph = glyphs[at];
    return !glyph || glyph.flags === 1 || glyph.flags === 2;
  };
  if (!Number.isInteger(index) || stop(index)) return null;
  /** The letters around `at` up to a stop on either side; null when they are more than a word's. */
  const piece = (at: number): { from: number; to: number } | null => {
    let from = at;
    let to = at;
    while (!stop(from - 1) && at - from < MAX_PIECE_LETTERS) from -= 1;
    while (!stop(to + 1) && to - at < MAX_PIECE_LETTERS) to += 1;
    return stop(from - 1) && stop(to + 1) ? { from, to } : null;
  };
  const here = piece(index);
  if (!here) return null;
  // The pieces before it and after it that only guessed spaces part from it, nearest first.
  const before: { from: number; to: number }[] = [];
  for (let edge = here.from; before.length < MAX_WORD_PIECES && page.guessed.has(edge - 1) && !stop(edge - 2); ) {
    const found = piece(edge - 2);
    if (!found) break;
    before.push(found);
    edge = found.from;
  }
  const after: { from: number; to: number }[] = [];
  for (let edge = here.to; after.length < MAX_WORD_PIECES && page.guessed.has(edge + 1) && !stop(edge + 2); ) {
    const found = piece(edge + 2);
    if (!found) break;
    after.push(found);
    edge = found.to;
  }
  if (before.length === 0 && after.length === 0) return null;
  let best: { from: number; to: number } | null = null;
  for (let back = 0; back <= before.length; back += 1) {
    for (let on = 0; on <= after.length; on += 1) {
      const from = back === 0 ? here.from : before[back - 1]!.from;
      const to = on === 0 ? here.to : after[on - 1]!.to;
      if (best && to - from <= best.to - best.from) continue;
      // The guessed spaces inside are a line break or a space as PDFium has them: no letter of the key.
      if (page.known.has(wordKey(page.chars.slice(from, to + 1)))) best = { from, to };
    }
  }
  return best;
}
