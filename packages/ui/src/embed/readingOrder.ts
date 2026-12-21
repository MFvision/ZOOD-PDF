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

/** The runs that follow each other on one line of the page, as PDFium has them. */
function linesOf(runs: readonly PdfRun[]): Line[] {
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
  let changed = false;
  /** Adds a run's glyphs, in the given order, under the next numbers of the count. */
  const add = (run: PdfRun, offsets: readonly number[]) => {
    out.push({ ...run, charStart: original.length, glyphs: offsets.map((offset) => run.glyphs[offset]!) });
    for (const offset of offsets) original.push(run.charStart + offset);
  };
  const asIs = (run: PdfRun) => run.glyphs.map((_, offset) => offset);

  for (const line of linesOf(runs)) {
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
        add(between.run, [between.offset]);
      }
    });
    // The rest end the line, as a line break did.
    for (const left of spare) add(left.run, [left.offset]);
  }
  if (!changed || original.length !== total) return null;
  return { geometry: { ...geometry, runs: out }, original };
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
