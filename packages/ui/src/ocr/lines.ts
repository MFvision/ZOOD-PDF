/**
 * Finding the lines of text on a page, for Tesseract to read one at a time.
 *
 * Tesseract finds the lines itself by splitting the page into ink and paper
 * with one threshold for the whole page. On a phone photo, a page with a
 * shadow or a stain, or an old print, that split fails and whole lines are
 * lost or merged (measured: 37 % of phone photos' words read, `models/README.md`). PaddleOCR's
 * text detector (PP-OCRv5 mobile, Apache-2.0) is a small network that marks
 * where text is regardless of the light; its map is turned into line boxes
 * here, and each line is evened out (`flattenLine`) before Tesseract reads it.
 *
 * Everything here is plain arithmetic on arrays, so it is tested without a
 * browser; `engine.ts` runs the network.
 */

/** A box in the page's pixels: `[x0, y0, x1, y1]`. */
export type Box = [number, number, number, number];

/** The detector's input: the page scaled so its longest side is at most this, in multiples of 32. */
export const DETECT_SIDE = 1600;

/** The size the page is given to the detector at, and the scale back. */
export function detectSize(width: number, height: number, side = DETECT_SIDE): { width: number; height: number } {
  const r = Math.min(1, side / Math.max(width, height, 1));
  return {
    width: Math.max(32, Math.round((width * r) / 32) * 32),
    height: Math.max(32, Math.round((height * r) / 32) * 32),
  };
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** RGBA pixels (already at `detectSize`) as the network's input: CHW, normalized. */
export function detectorInput(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const out = new Float32Array(3 * n);
  for (let p = 0; p < n; p += 1) {
    for (let c = 0; c < 3; c += 1) out[c * n + p] = (rgba[p * 4 + c]! / 255 - MEAN[c]!) / STD[c]!;
  }
  return out;
}

export interface LineOptions {
  /** A pixel is text above this probability. */
  threshold?: number;
  /** A region is kept when its mean probability is above this. */
  boxThreshold?: number;
  /** How far a region is grown back out: the detector marks a shrunk core of each line. */
  unclip?: number;
}

/**
 * The text regions of the detector's probability map (`width` by `height`),
 * as boxes in the map's own pixels: each connected region of likely text,
 * grown by the share the detector was trained to shrink it by (DB's unclip,
 * area × ratio / perimeter). Bounded: at most 4000 regions.
 */
export function regionsOf(prob: Float32Array, width: number, height: number, options: LineOptions = {}): Box[] {
  const threshold = options.threshold ?? 0.3;
  const boxThreshold = options.boxThreshold ?? 0.5;
  const unclip = options.unclip ?? 1.6;
  const label = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const boxes: Box[] = [];
  let next = 0;
  for (let start = 0; start < prob.length && boxes.length < 4000; start += 1) {
    if (label[start] !== 0 || prob[start]! <= threshold) continue;
    next += 1;
    let top = 0;
    stack[top++] = start;
    label[start] = next;
    let x0 = width, y0 = height, x1 = -1, y1 = -1, count = 0, sum = 0;
    while (top > 0) {
      const p = stack[--top]!;
      const x = p % width;
      const y = (p - x) / width;
      count += 1;
      sum += prob[p]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      // Four neighbours.
      if (x > 0 && label[p - 1] === 0 && prob[p - 1]! > threshold) { label[p - 1] = next; stack[top++] = p - 1; }
      if (x < width - 1 && label[p + 1] === 0 && prob[p + 1]! > threshold) { label[p + 1] = next; stack[top++] = p + 1; }
      if (y > 0 && label[p - width] === 0 && prob[p - width]! > threshold) { label[p - width] = next; stack[top++] = p - width; }
      if (y < height - 1 && label[p + width] === 0 && prob[p + width]! > threshold) { label[p + width] = next; stack[top++] = p + width; }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (count < 6 || Math.min(w, h) < 3 || sum / count < boxThreshold) continue;
    const grow = (count * unclip) / (2 * (w + h));
    boxes.push([
      Math.max(0, x0 - grow),
      Math.max(0, y0 - grow),
      Math.min(width, x1 + 1 + grow),
      Math.min(height, y1 + 1 + grow),
    ]);
  }
  return boxes;
}

/** `boxes` in the detector's pixels, in the page's. */
export function scaleBoxes(boxes: readonly Box[], sx: number, sy: number): Box[] {
  return boxes.map(([x0, y0, x1, y1]) => [x0 * sx, y0 * sy, x1 * sx, y1 * sy]);
}

/**
 * The boxes in reading order: lines from the top, boxes sharing a line (their
 * middles within half a line's height) from the right for Arabic, from the
 * left otherwise. A box taller than it is wide (a lone letter, a stroke of a
 * stamp) is left in: Tesseract says when it holds nothing.
 */
export function readingOrder(boxes: readonly Box[], rightToLeft = true): Box[] {
  const sorted = [...boxes].sort((a, b) => a[1] + a[3] - (b[1] + b[3]));
  const lines: { mid: number; boxes: Box[] }[] = [];
  for (const box of sorted) {
    const mid = (box[1] + box[3]) / 2;
    const line = lines[lines.length - 1];
    if (line && Math.abs(mid - line.mid) < 0.5 * (box[3] - box[1])) line.boxes.push(box);
    else lines.push({ mid, boxes: [box] });
  }
  return lines.flatMap((line) => line.boxes.sort((a, b) => (rightToLeft ? b[2] - a[2] : a[0] - b[0])));
}

/** A line, grey, row by row: 0 black, 255 white. */
export interface GreyLine {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * A line's light evened out: each pixel divided by the paper's brightness
 * around it — the brightest pixel within a line's height to either side,
 * taken across the line's whole height — so a shadow or a fold's darkening
 * becomes white paper and the ink stays dark. Changed in place.
 */
export function flattenLine(line: GreyLine): void {
  const { width, height, data } = line;
  if (width === 0 || height === 0) return;
  // The brightest pixel of each column.
  const column = new Uint8Array(width);
  for (let x = 0; x < width; x += 1) {
    let max = 0;
    for (let y = 0; y < height; y += 1) max = Math.max(max, data[y * width + x]!);
    column[x] = max;
  }
  // The brightest column within `reach` either side (van Herk / Gil-Werman, linear).
  const reach = Math.max(4, height);
  const size = 2 * reach + 1;
  const left = new Uint8Array(width);
  const right = new Uint8Array(width);
  for (let x = 0; x < width; x += 1) left[x] = x % size === 0 ? column[x]! : Math.max(left[x - 1]!, column[x]!);
  for (let x = width - 1; x >= 0; x -= 1)
    right[x] = x === width - 1 || (x + 1) % size === 0 ? column[x]! : Math.max(right[x + 1]!, column[x]!);
  const paper = new Uint8Array(width);
  for (let x = 0; x < width; x += 1) {
    const a = Math.max(0, x - reach);
    const b = Math.min(width - 1, x + reach);
    paper[x] = Math.max(right[a]!, left[b]!);
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const bright = Math.max(paper[x]!, 1);
      data[p] = Math.min(255, Math.round((data[p]! * 255) / bright));
    }
  }
}

/** Paper and ink closer than this are not told apart: a line of nothing but paper is not stretched into noise. */
const LEAST_INK = 24;

/**
 * A line's ink made black and its paper white, by the line's own levels: the
 * darkest 3 % of it is ink, the middle of it paper. Print so faint that
 * Tesseract saw nothing on the page (grey 190 on 235) is read word for word
 * after it; print already dark is hardly changed. Changed in place.
 */
export function strengthenLine(line: GreyLine): void {
  const { data } = line;
  const levels = new Uint32Array(256);
  for (const v of data) levels[v] = levels[v]! + 1;
  const level = (share: number) => {
    let below = 0;
    for (let v = 0; v < 256; v += 1) {
      below += levels[v]!;
      if (below >= data.length * share) return v;
    }
    return 255;
  };
  const ink = level(0.03);
  const paper = level(0.6);
  if (paper - ink < LEAST_INK) return;
  const k = 255 / (paper - ink);
  for (let p = 0; p < data.length; p += 1) data[p] = Math.max(0, Math.min(255, Math.round((data[p]! - ink) * k)));
}

/** Each line's height on the sheet Tesseract reads, the white between lines, and the margin. */
export const SHEET_LINE = 64;
export const SHEET_GAP = 30;
export const SHEET_MARGIN = 20;
/** No line is drawn wider than this on the sheet; a longer one is drawn smaller. */
const SHEET_MAX_WIDTH = 6000;

/**
 * The most pixels one sheet may have (about 48 MB of grey, copied once more
 * for Tesseract): a page with more lines is read in several sheets
 * (`sheetChunks`), so a dense or hostile page cannot ask for gigabytes.
 */
export const SHEET_MAX_PIXELS = 48_000_000;
/** A page with more "lines" than this is specks or noise, not text: it is read whole. */
export const PAGE_MAX_LINES = 1500;

/** The width a box takes on a sheet (`buildSheet`'s own arithmetic), margins aside. */
function sheetWidth(box: Box): number {
  const w = Math.ceil(box[2]) - Math.floor(box[0]);
  const h = Math.ceil(box[3]) - Math.floor(box[1]);
  if (w < 2 || h < 2) return 1;
  return Math.max(1, Math.round(w * Math.min(SHEET_LINE / h, SHEET_MAX_WIDTH / w)));
}

/**
 * The boxes split, in order, into runs whose sheet each stays within
 * `SHEET_MAX_PIXELS`: the start index and length of each run. One line is
 * never wider than `SHEET_MAX_WIDTH`, so every run holds at least one line
 * and fits.
 */
export function sheetChunks(boxes: readonly Box[], maxPixels = SHEET_MAX_PIXELS): { start: number; count: number }[] {
  const chunks: { start: number; count: number }[] = [];
  let start = 0;
  let widest = 1;
  for (let k = 0; k < boxes.length; k += 1) {
    const wide = Math.max(widest, sheetWidth(boxes[k]!));
    const count = k - start + 1;
    const pixels = (wide + 2 * SHEET_MARGIN) * (2 * SHEET_MARGIN + count * (SHEET_LINE + SHEET_GAP));
    if (count > 1 && pixels > maxPixels) {
      chunks.push({ start, count: k - start });
      start = k;
      widest = sheetWidth(boxes[k]!);
    } else {
      widest = wide;
    }
  }
  if (boxes.length > start) chunks.push({ start, count: boxes.length - start });
  return chunks;
}

/** Where a line of the page went on the sheet. */
export interface Placement {
  /** The line's box on the page. */
  box: Box;
  /** Its top-left on the sheet, and the scale from page pixels to sheet pixels. */
  x: number;
  y: number;
  scale: number;
  width: number;
}

/** A line's box with a fifth of its height more on every side, for a second look at it. */
export function looser([x0, y0, x1, y1]: Box): Box {
  const more = 0.2 * (y1 - y0);
  return [x0 - more, y0 - more, x1 + more, y1 + more];
}

/** `box` in whole pixels within `page`, or `null` when nothing of it is left to cut out. */
export function cutOf(page: GreyLine, box: Box): Box | null {
  const x0 = Math.max(0, Math.floor(box[0]));
  const y0 = Math.max(0, Math.floor(box[1]));
  const x1 = Math.min(page.width, Math.ceil(box[2]));
  const y1 = Math.min(page.height, Math.ceil(box[3]));
  return x1 - x0 < 2 || y1 - y0 < 2 ? null : [x0, y0, x1, y1];
}

/** The line at `box` cut out of `page`, its light evened out and, if asked, its ink made black. */
export function cutLine(page: GreyLine, box: Box, strengthen: boolean): { box: Box; line: GreyLine } | null {
  const cut = cutOf(page, box);
  if (!cut) return null;
  const [x0, y0, x1, y1] = cut;
  const w = x1 - x0;
  const h = y1 - y0;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) data.set(page.data.subarray((y0 + y) * page.width + x0, (y0 + y) * page.width + x1), y * w);
  const line = { width: w, height: h, data };
  flattenLine(line);
  if (strengthen) strengthenLine(line);
  return { box: cut, line };
}

/**
 * The lines of `page` (grey, in page pixels) cut out, each evened out
 * (`flattenLine`), scaled to one height and stacked right-aligned with white
 * between them: one picture Tesseract reads in one go, each line where its
 * own layout analysis cannot lose or merge it.
 */
export function buildSheet(page: GreyLine, boxes: readonly Box[], strengthen = false): { sheet: GreyLine; placements: Placement[] } {
  const cuts: { box: Box; line: GreyLine; scale: number; width: number }[] = [];
  for (const raw of boxes) {
    const cut = cutLine(page, raw, strengthen);
    if (!cut) continue;
    const { width: w, height: h } = cut.line;
    const scale = Math.min(SHEET_LINE / h, SHEET_MAX_WIDTH / w);
    cuts.push({ ...cut, scale, width: Math.max(1, Math.round(w * scale)) });
  }
  const width = Math.max(1, ...cuts.map((c) => c.width)) + 2 * SHEET_MARGIN;
  const height = SHEET_MARGIN * 2 + cuts.length * (SHEET_LINE + SHEET_GAP);
  const data = new Uint8Array(width * height).fill(255);
  const placements: Placement[] = [];
  cuts.forEach((cut, k) => {
    const lineHeight = Math.max(1, Math.round(cut.line.height * cut.scale));
    const x = width - SHEET_MARGIN - cut.width;
    const y = SHEET_MARGIN + k * (SHEET_LINE + SHEET_GAP) + Math.floor((SHEET_LINE - lineHeight) / 2);
    drawScaled(cut.line, data, width, x, y, cut.width, lineHeight);
    placements.push({ box: cut.box, x, y, scale: cut.scale, width: cut.width });
  });
  return { sheet: { width, height, data }, placements };
}

/** `line` drawn into `into` (row width `stride`) at `x, y`, `w` by `h`, bilinear. */
export function drawScaled(line: GreyLine, into: Uint8Array, stride: number, x: number, y: number, w: number, h: number): void {
  const sx = line.width / w;
  const sy = line.height / h;
  for (let j = 0; j < h; j += 1) {
    const fy = Math.max(0, (j + 0.5) * sy - 0.5);
    const y0 = Math.min(line.height - 1, Math.floor(fy));
    const y1 = Math.min(line.height - 1, y0 + 1);
    const ty = fy - y0;
    for (let i = 0; i < w; i += 1) {
      const fx = Math.max(0, (i + 0.5) * sx - 0.5);
      const x0 = Math.min(line.width - 1, Math.floor(fx));
      const x1 = Math.min(line.width - 1, x0 + 1);
      const tx = fx - x0;
      const at = (xx: number, yy: number) => line.data[yy * line.width + xx]!;
      into[(y + j) * stride + x + i] = Math.round(
        (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty,
      );
    }
  }
}

/**
 * A word read off the sheet, back on the page: the line it sits on is the
 * one whose band holds the word's middle; its box is turned back from the
 * sheet's scale to the page's pixels. `null` for a word between lines.
 */
export function toPage(bbox: Box, placements: readonly Placement[]): Box | null {
  const k = sheetLine(bbox);
  const place = placements[k];
  if (!place) return null;
  const [bx0, by0, bx1, by1] = place.box;
  const px = (v: number) => Math.min(bx1, Math.max(bx0, bx0 + (v - place.x) / place.scale));
  return [px(bbox[0]), by0, px(bbox[2]), by1];
}

/** The sheet line a box read off the sheet sits on, by its middle. */
export function sheetLine(bbox: Box): number {
  const mid = (bbox[1] + bbox[3]) / 2;
  return Math.floor((mid - SHEET_MARGIN + SHEET_GAP / 2) / (SHEET_LINE + SHEET_GAP));
}

/** A word as read, before the spaces are put in: its line on the page counts from 0. */
export interface LineWord {
  text: string;
  box: Box;
  confidence: number;
  line: number;
}

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN = /[A-Za-z]/;

/**
 * A word the Arabic model was unsure of — the shape of English it tried to
 * read as Arabic comes back with a confidence near nothing, while Arabic it
 * reads comes back at 85–96 (measured on the corpus's invoice and a report).
 */
export function doubtful(word: LineWord): boolean {
  return word.confidence < 50 && !(ARABIC.test(word.text) && word.confidence >= 30);
}

/** Marks over and under the letters, and the stretch between them. */
const MARKS = /[\u064B-\u065F\u0670\u0640]/g;
/** Two Arabic letters together: a word. One alone, or letters among digits, is what Latin print is taken for. */
const ARABIC_LETTERS = /[\u0621-\u063A\u0641-\u064A\u066E-\u06D3\u06FA-\u06FF\uFB50-\uFDFF\uFE70-\uFEFC]{2}/;
const ARABIC_LETTER = /[\u0621-\u063A\u0641-\u064A\u066E-\u06D3\u06FA-\u06FF\uFB50-\uFDFF\uFE70-\uFEFC]/;
const NUMBER = /^[^\p{L}\p{N}]*[0-9\u0660-\u0669\u06F0-\u06F9][0-9\u0660-\u0669\u06F0-\u06F9.,/:%\u066A-\u066C()+-]*$/u;
/** A word in letters and digits of English, and its signs. */
const ENGLISH = /^[\p{ASCII}\u2018\u2019\u201C\u201D\u2013\u2014\u2022\u2026\u00A9\u00AE\u20AC\u00A3]+$/u;

const hasArabicWord = (word: LineWord) => ARABIC_LETTERS.test(word.text.replace(MARKS, '')) && !/\d/.test(word.text);

/** An Arabic word the Arabic model was sure of. */
export function sureArabic(word: LineWord): boolean {
  return word.confidence >= 60 && hasArabicWord(word);
}

/**
 * Whether a line, as the Arabic model read it, is to be read in English too.
 *
 * Low confidence alone does not say so: that model turns clean Latin print
 * into digits it is quite sure of ("certificate" came back as "6111116316",
 * "the" as "106" at 66). What it cannot do is turn it into Arabic words. So
 * a line is asked about when anything on it is neither an Arabic word it was
 * sure of nor a sign, and when it read nothing at all. A number is always
 * asked about, however sure (`betterNumber`): it may be a code that has lost its
 * letters too («CN-2026-0457» came back as «01-2026-0457»).
 */
export function asksEnglish(line: readonly LineWord[]): boolean {
  return line.length === 0 || line.some((word) => doubtful(word) || !(sureArabic(word) || !/[\p{L}\p{N}]/u.test(word.text)));
}

/**
 * A small quantity, as a cell of a table holds. The English model was sure of
 * those it read («75» at 97) where the Arabic one made «7/75» or nothing.
 */
const SMALL = /^\d(?:[.,/]?\d){1,3}$/;

/**
 * Whether `bare` is `whole` with the sign between its digits dropped: «7.5»
 * came back as «75» and «1/2» as «12» (2026-12-31), each a different amount.
 */
function lostSign(bare: string, whole: string): boolean {
  return /^\d+$/.test(bare) && /^\d+(?:[.,/:]\d+)+$/.test(whole) && whole.replace(/\D/g, '') === bare;
}

const digits = (text: string) => (text.match(/[0-9\u0660-\u0669\u06F0-\u06F9]/g) ?? []).length;

/** An amount whose commas and point stand where they can: «45,93718» has lost its point. */
const AMOUNT = /^[^\d]*\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d+)?[^\d.,]*[.,]?$/;

/** An amount to the halala, or a date: ink that is not one does not come out so by chance. */
const WHOLE = /^(?:\d{1,3}(?:,\d{3})+\.\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/;

/**
 * How sure a word is, once its shape is looked at too. A broken amount is
 * worth a second look however sure the model was. A whole one is at least
 * likely: narrow figures («45,937.18») are read right at any sureness, 0 too.
 */
function sureOf(word: LineWord): number {
  if (WHOLE.test(word.text)) return Math.max(word.confidence, 60);
  return NUMBER.test(word.text) && /\d,\d/.test(word.text) && !AMOUNT.test(word.text) ? Math.min(word.confidence, 60) : word.confidence;
}

/**
 * Whether a number the English model read is to stand in place of `others`,
 * what the Arabic model made of the same ink. The English one knows the digits
 * 0 to 9 far better: of a phone number or an amount standing alone the other
 * makes a few stray figures («0523846710» came back as «08980» at 79,
 * «31,939.38» as «38» at 88), and a scanned column of numbers lost every one.
 * So it stands when it is sure, or half sure and with more digits to show
 * where the other saw no letter at all («(أ ! آ)» is half surely «(1711)»);
 * a letter in the figures of a whole amount is no letter («22,144.29» came
 * back as «9م221»), and as many stray digits are not worth more than one.
 */
function betterNumber(word: LineWord, others: readonly LineWord[]): boolean {
  if (word.confidence >= 85 && others.length === 1 && lostSign(others[0]!.text, word.text)) return true;
  const count = digits(word.text);
  if (word.confidence >= 90 && SMALL.test(word.text) && others.every((w) => SMALL.test(w.text) && w.confidence < word.confidence && !lostSign(word.text, w.text))) return true;
  if (count < 3 || !ENGLISH.test(word.text) || !NUMBER.test(word.text) || others.some(sureArabic)) return false;
  const letter = (w: LineWord) => ARABIC_LETTER.test(w.text) && !(WHOLE.test(word.text) && /\d/.test(w.text) && !ARABIC_LETTERS.test(w.text));
  return (word.confidence >= 85 && others.every((w) => w.confidence <= word.confidence)) || (word.confidence >= 50 && !others.some(letter) && others.reduce((sum, w) => sum + digits(w.text), 0) < count + (WHOLE.test(word.text) ? 1 : 0));
}

/**
 * Whether a line is a date alone with a day or month of 1: it may have been
 * 11, its two strokes taken for one («11/11/2026» came back as «1/11/2026» at
 * 94, in a narrow typeface). It is worth a second look however sure it is.
 */
export function maybeEleven(line: readonly LineWord[]): boolean {
  return line.length === 1 && WHOLE.test(line[0]!.text) && /(?:^|\/)1\//.test(line[0]!.text);
}

/**
 * Whether a line read `again`, its contrast strengthened, is the better
 * reading of it: the surer one. But a number standing alone that came out a
 * whole amount or date once is not given up for one with fewer digits, sure
 * or not: a thin 1 and its comma get lost («22,144.29» at 63, «2244.29» at
 * 73), and do not come from nothing. So does one 1 of two in a date.
 */
export function betterReading(again: readonly LineWord[], before: readonly LineWord[]): boolean {
  const [a, b] = [again, before].map((line) => (line.length === 1 && NUMBER.test(line[0]!.text) ? line[0]! : null));
  if (a && b && WHOLE.test(a.text) !== WHOLE.test(b.text)) {
    const [whole, other] = WHOLE.test(a.text) ? [a, b] : [b, a];
    if (digits(whole.text) > digits(other.text)) return whole === a;
  }
  if (a && b && b.confidence >= 85 && lostSign(a.text, b.text)) return false;
  if (a && b && a.confidence >= 85 && lostSign(b.text, a.text)) return true;
  const ones = (text: string) => text.replace(/11/g, '1');
  if (a && b && a.text !== b.text && WHOLE.test(a.text) && WHOLE.test(b.text) && ones(a.text) === ones(b.text)) return a.text.length > b.text.length;
  return sureness(again) > sureness(before);
}

/**
 * The numbers in what the English model read: all that is wanted of it where
 * English was not asked for. The Arabic model cannot read 0 to 9, whatever
 * language the page is in, and a scanned column of numbers lost every one.
 */
export function numbersOnly(english: readonly LineWord[]): LineWord[] {
  return english.filter((word) => ENGLISH.test(word.text) && NUMBER.test(word.text));
}

const wide = (words: readonly LineWord[]) => words.reduce((sum, word) => sum + word.box[2] - word.box[0], 0);

/**
 * Whether a line read both ways is a line of English: words of it the
 * English model is sure of take up most of the line, and Arabic words the
 * other is sure of nearly none of it. Arabic print never passes: the English
 * model makes a word or two of it at most, not a line.
 */
function englishLine(arabic: readonly LineWord[], english: readonly LineWord[]): boolean {
  const sure = wide(english.filter((word) => word.confidence >= 80 && ENGLISH.test(word.text) && /[A-Za-z]{2}/.test(word.text)));
  const said = english.filter((word) => !NUMBER.test(word.text));
  // A label in Arabic before an English name («المورد Al Rajhi Trading Company») keeps its place,
  // though the English model makes a word of it it is sure of («gall» at 82 to 90, the label at 91).
  const label = arabic.some((word) => sureArabic(word) && word.text.length >= 3 && !english.some((w) => w.confidence >= Math.max(80, word.confidence) && overlap(w.box, word.box) > 0));
  return !label && sure > 0 && sure >= 0.6 * wide(said) && sure >= 3 * wide(arabic.filter(sureArabic));
}

/**
 * The page from its two readings, line by line.
 *
 * A line of English (`englishLine`) is taken whole from the English model.
 * On any other line the Arabic model's reading stands, and an English word
 * read with confidence (70 or more, with a Latin letter in it) takes the
 * place of the words under it when each of them was doubtful, or had no
 * Arabic word in it and was less sure than the English one. So does a number
 * (`betterNumber`). An Arabic word the Arabic model was sure of is never given up: reading a page with both models at
 * once let English win there and filled Arabic pages with "gull" and "LIA".
 */
export function mergeEnglish(arabic: readonly LineWord[], english: readonly LineWord[]): LineWord[] {
  const byLine = new Map<number, { arabic: LineWord[]; english: LineWord[] }>();
  const at = (line: number) => {
    let both = byLine.get(line);
    if (!both) byLine.set(line, (both = { arabic: [], english: [] }));
    return both;
  };
  for (const word of arabic) at(word.line).arabic.push(word);
  for (const word of english) at(word.line).english.push({ ...word, confidence: sureOf(word) });
  return [...byLine.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, both]) => (englishLine(both.arabic, both.english) ? both.english : mergeLine(both.arabic, both.english)));
}

/** Whether the other word is the figures of this one, its Latin letters lost: «CN-2026-0457» read as «01-2026-0457» or «2026-0457». */
function sameNumber(english: LineWord, other: LineWord): boolean {
  const figures = english.text.replace(/^[A-Za-z]+[^A-Za-z0-9]*|[^A-Za-z0-9]*[A-Za-z]+$/g, '');
  return /\d{3}/.test(figures) && other.text.includes(figures);
}

function mergeLine(arabic: readonly LineWord[], english: readonly LineWord[]): LineWord[] {
  // Nothing at all came of the line in Arabic: numbers alone in a table's cell do that.
  if (arabic.length === 0) return english.filter((word) => betterNumber(word, []));
  /** The English words that take the place of others, by the first of those they cover. */
  const placed = new Map<LineWord, LineWord[]>();
  const gone = new Set<LineWord>();
  const under = english.map((word) => arabic.filter((w) => overlap(w.box, word.box) > 0.5 * Math.min(w.box[2] - w.box[0], word.box[2] - word.box[0])));
  const take = (k: number, may: (w: LineWord) => boolean) => {
    if (under[k]!.length === 0 || !under[k]!.every(may)) return;
    taken.add(k);
    for (const w of under[k]!) gone.add(w);
    placed.set(under[k]![0]!, [...(placed.get(under[k]![0]!) ?? []), english[k]!]);
  };
  const taken = new Set<number>();
  english.forEach((word, k) => {
    if (betterNumber(word, under[k]!)) take(k, () => true);
    // A letter or two is what a stroke of Arabic is taken for: the English model must be very sure of it.
    const long = /[A-Za-z].*[A-Za-z]/.test(word.text) && (word.text.match(/[A-Za-z0-9]/g) ?? []).length >= 3;
    if (word.confidence < (long ? 70 : 90) || !LATIN.test(word.text)) return;
    take(k, (w) => doubtful(w) || (!hasArabicWord(w) && (w.confidence < word.confidence || sameNumber(word, w))));
  });
  // English comes in runs («Al Rajhi Trading Company»): beside a word of it, less is asked of
  // the next, and two letters the Arabic model made of "Al" do not stand against it.
  const beside = (k: number, next: number) => {
    const word = english[k]!;
    if (!taken.has(next) || taken.has(k) || word.confidence < 80 || !LATIN.test(word.text)) return;
    take(k, (w) => (!sureArabic(w) || w.text.replace(MARKS, '').length <= 2) && w.confidence < word.confidence);
  };
  for (let k = 1; k < english.length; k += 1) beside(k, k - 1);
  for (let k = english.length - 2; k >= 0; k -= 1) beside(k, k + 1);
  if (gone.size === 0) return [...arabic];
  const out: LineWord[] = [];
  /**
   * Consecutive English words are read from the left, on an Arabic line too.
   * Numbers alone are not: beside Arabic words they follow its direction.
   */
  let run: LineWord[] = [];
  const close = () => {
    const left = gone.size === arabic.length || run.some((word) => LATIN.test(word.text));
    out.push(...run.sort((a, b) => (left ? a.box[0] - b.box[0] : b.box[0] - a.box[0])));
    run = [];
  };
  for (const word of arabic) {
    run.push(...(placed.get(word) ?? []));
    if (gone.has(word)) continue;
    close();
    out.push(word);
  }
  close();
  return out;
}

function overlap(a: Box, b: Box): number {
  return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
}

/** A grey picture as a binary PGM, which Tesseract's image library reads as it is. */
export function toPgm(grey: GreyLine): Uint8Array {
  const header = new TextEncoder().encode(`P5\n${grey.width} ${grey.height}\n255\n`);
  const out = new Uint8Array(header.length + grey.data.length);
  out.set(header, 0);
  out.set(grey.data, header.length);
  return out;
}

/**
 * Which way up a page lies: how far it is turned, in degrees counter-clockwise
 * as it is shown. 0 is upright; turning it clockwise by this makes it so.
 */
export type Turn = 0 | 90 | 180 | 270;

/**
 * Whether the lines stand on their ends: most of the area the line finder
 * marked is in boxes much taller than wide. A page turned a quarter looks so;
 * lone letters and figures on an upright one are tall too, but small.
 */
export function standsOnEnd(boxes: readonly Box[]): boolean {
  let all = 0;
  let tall = 0;
  for (const [x0, y0, x1, y1] of boxes) {
    const [w, h] = [x1 - x0, y1 - y0];
    all += w * h;
    if (h > 1.5 * w) tall += w * h;
  }
  return tall > all / 2;
}

/** `page` and the lines on it turned clockwise by `turn`: a page lying `turn` counter-clockwise stands upright. */
export function turnedBack(page: GreyLine, boxes: readonly Box[], turn: Turn): { page: GreyLine; boxes: Box[] } {
  const { width: w, height: h, data } = page;
  if (turn === 0) return { page, boxes: [...boxes] };
  if (turn === 180) {
    return { page: { width: w, height: h, data: data.slice().reverse() }, boxes: boxes.map(([x0, y0, x1, y1]) => [w - x1, h - y1, w - x0, h - y0]) };
  }
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [nx, ny] = turn === 90 ? [h - 1 - y, x] : [y, w - 1 - x];
      out[ny * h + nx] = data[y * w + x]!;
    }
  }
  return {
    page: { width: h, height: w, data: out },
    boxes: boxes.map(([x0, y0, x1, y1]) => (turn === 90 ? [h - y1, x0, h - y0, x1] : [y0, w - x1, y1, w - x0])),
  };
}

/** The lines a page's direction is judged by: the widest few. */
export function sampleLines(boxes: readonly Box[], count = 6): Box[] {
  return [...boxes].sort((a, b) => b[2] - b[0] - (a[2] - a[0])).slice(0, count);
}

/** How sure the second reading of a line must be, and of a single digit, which any stroke can pass for. */
const CLEAR_LINE = 80;
const CLEAR_DIGIT = 90;

/**
 * Of the lines Tesseract had dropped, read again, those that are print and
 * not dirt; the rest come back empty. On blank pages of specks and copier
 * lines a second reading made a word of nearly every speck, most under 80,
 * the rest one letter, or two («با» at 91); the short names of a table came
 * back at 80 and over (2026-12-31). So a line of one sign or two, a «7» or a
 * «لا» in a cell, is taken only on a page with print on it: where a longer
 * line is clear too, or was `read` the first time.
 */
export function clearAgain(lines: readonly LineWord[][], read: readonly LineWord[]): LineWord[][] {
  const signs = (line: readonly LineWord[]) => (line.map((word) => word.text).join('').match(/[\p{L}\p{N}]/gu) ?? []).length;
  const clear = lines.map((line) => {
    const digit = /^[0-9]$/.test(line.map((word) => word.text).join(' '));
    return sureness(line) >= (digit ? CLEAR_DIGIT : CLEAR_LINE) && (digit || signs(line) >= 2);
  });
  const print = saysAnything(read) || lines.some((line, k) => clear[k] && signs(line) >= 3);
  return lines.map((line, k) => (clear[k] && (print || signs(line) >= 3) ? [...line] : []));
}

/**
 * How many lines of print nothing at all came of: as tall as the lines that
 * were read, and no narrower than tall. A smudged amount is one, a speck, a
 * rule or a logo is not. None on 40 real pages, dirty ones among them.
 */
export function unreadLines(boxes: readonly Box[], byLine: readonly (readonly LineWord[])[]): number {
  const tall = (box: Box) => box[3] - box[1];
  const read = boxes.filter((_, k) => (byLine[k]?.length ?? 0) > 0).map(tall).sort((a, b) => a - b);
  const usual = read[read.length >> 1];
  if (usual === undefined) return 0;
  return boxes.filter((box, k) => !byLine[k]?.length && tall(box) >= 0.6 * usual && tall(box) <= 1.6 * usual && box[2] - box[0] >= tall(box)).length;
}

/** How sure a reading is, each word counted by its width: 0 when nothing was read. */
export function sureness(words: readonly LineWord[]): number {
  const width = wide(words);
  return width > 0 ? words.reduce((sum, word) => sum + word.confidence * (word.box[2] - word.box[0]), 0) / width : 0;
}

/**
 * Whether a page was read, or only its dirt: the back of a sheet with specks
 * on it came out as «.», «LJ» and «٠٥٠», a page read as far as the person was
 * told, and hidden nonsense in its text (2026-12-31). Counted are words of
 * three letters or digits read fairly surely, and shorter ones read surely; a
 * number of the digits dirt looks like has to be as sure as print is. One is
 * enough on a page of little; among hundreds of specks two were read by
 * chance, so they have to be a tenth of all that was read. A single word has
 * to be a little surer: on a Mac a blank page's specks came out as «لما» at
 * 64, on the other machines as nothing. Measured: a third
 * or more on 45 real pages the right way up, 2 of 509 and none on 84 blank
 * ones with dirt.
 */
export function saysAnything(words: readonly Pick<LineWord, 'text' | 'confidence'>[]): boolean {
  const read = words.filter(({ text, confidence }) => {
    const signs = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    if (!/[\p{L}0-9٢-٤٧٨۲-۴۷۸]/u.test(text)) return signs >= 3 && confidence >= 99;
    return (signs >= 3 && confidence >= 60) || (signs >= 2 && confidence >= 90);
  });
  return (read.length > 1 || (read[0]?.confidence ?? 0) >= 70) && read.length >= words.length / 10;
}

/**
 * A reading this sure was read the right way up. Measured on 45 pages in both
 * directions: 53 to 95 the right way up, 20 to 43 upside down.
 */
export const UPRIGHT = 60;

/** Whether the other way up is the right one: read well there, and much better than here. */
export function betterTurned(here: number, there: number): boolean {
  return there >= UPRIGHT && there >= here + 20;
}

/** Digits alone, thousands apart or not, or parted by a colon or a stroke: a number that may have lost its point or a stroke, or had its point doubled. */
const POINTLESS = /^\d[\d,]*(?::\d+|(?:\/\d+)*)$/;
/** Beside its digits' height, how large a point is, at least and at most, and how far from their feet it stands. */
const POINT_LEAST = 0.05;
const POINT_MOST = 0.3;
const POINT_OFF = 0.12;
/** A number's picture is a few thousand pixels. One far larger is not looked at. */
const POINT_PIXELS = 400_000;

/**
 * The number with the point that stands in the print between its digits.
 * Both models lose it beside a thin 1: of 144 amounts in a table's cells,
 * 91.1 came back as 911 and 7.11 as 711, 12 of them in all, sure of it at 80
 * to 91 (2026-12-31). The picture is asked instead: as many tall shapes as
 * digits, and among them one small one at their feet. A comma hangs below the
 * feet, a colon has a second dot above; both are left as read. The stroke of
 * «1/2» goes the same way («12»), and is a tall shape that leans.
 */
export function withPoint(page: GreyLine, word: LineWord): LineWord {
  if (!POINTLESS.test(word.text) || digits(word.text) < 2) return word;
  const all = wordShapes(page, word);
  const strokes = all.filter((s) => s.leans).sort((a, b) => a.x0 + a.x1 - b.x0 - b.x1);
  const shapes = all.filter((s) => !s.leans);
  const tallest = Math.max(0, ...shapes.map((s) => s.y1 - s.y0));
  const tall = shapes.filter((s) => s.y1 - s.y0 >= 0.7 * tallest).sort((a, b) => a.x0 - b.x0);
  const figures = asSeen(word.text, tall, strokes);
  // One digit more than the print has shapes for, all apart: the point itself was read as a digit («2155» for 21.5).
  const extra = strokes.length === 0 && /^\d{3,}$/.test(word.text) && figures.length === tall.length + 1 && tall.every((s) => s.x1 - s.x0 <= 0.85 * tallest);
  if (tall.length !== figures.length && !extra) return word;
  if (strokes.length > 0) return { ...word, text: withStrokes(word.text, figures, tall, strokes) };
  const foot = tall.map((s) => s.y1).sort((a, b) => a - b)[tall.length >> 1]!;
  const small = shapes.filter((s) => {
    const size = Math.max(s.x1 - s.x0, s.y1 - s.y0) / tallest;
    return size >= POINT_LEAST && size <= POINT_MOST && s.x0 >= tall[0]!.x1 - 1 && s.x1 <= tall[tall.length - 1]!.x0 + 1;
  });
  const points = small.filter((s) => Math.abs(s.y1 - foot) <= POINT_OFF * tallest);
  // The one point; a second small shape is a colon's, or dirt, and then nothing is changed.
  if (points.length !== 1 || small.length !== 1) return word;
  const before = tall.filter((s) => s.x1 <= points[0]!.x0 + 1).length;
  if (extra) return { ...word, text: `${figures.slice(0, before)}.${figures.slice(before + 1)}` };
  let seen = 0;
  let text = '';
  const said = [...word.text.replace(':', '')];
  for (const [k, c] of said.entries()) {
    text += c;
    if (c === ',' || (seen += 1) !== before) continue;
    // The small shape was read already, as a comma: on a coarse scan the two look the same.
    if (said[k + 1] === ',') return word;
    text += '.';
  }
  return { ...word, text };
}

/** The pieces of ink a word is made of; none where the picture is too large to be a word's. */
function wordShapes(page: GreyLine, word: LineWord): Shape[] {
  const cut = cutLine(page, [word.box[0] - 2, word.box[1], word.box[2] + 2, word.box[3]], false);
  return cut && cut.line.data.length <= POINT_PIXELS ? shapesOf(cut.line) : [];
}

/**
 * Whether more tall shapes stand in the print than the number has digits:
 * «147» read off a 1147. Nothing says which digit is gone, so the person is
 * told to look. On 48 real pages and 20 drawn ones it said so of the garbled
 * numbers of one photo, and of none read right.
 */
export function missesDigit(page: GreyLine, word: LineWord): boolean {
  if (!/^\d[\d.,/:-]*$/.test(word.text) || digits(word.text) < 2) return false;
  const shapes = wordShapes(page, word).filter((s) => !s.leans);
  const tallest = Math.max(0, ...shapes.map((s) => s.y1 - s.y0));
  return shapes.filter((s) => s.y1 - s.y0 >= 0.7 * tallest).length > digits(word.text);
}

interface Shape {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** A thin line from low on the left to high on the right: a stroke, not a 1 or a 7. */
  leans: boolean;
}

const middle = (s: Shape) => (s.x0 + s.x1) / 2;

/** The digits of `text`, without a 1 or a 7 that was made of a stroke: «17/4» came back as «1714». */
function asSeen(text: string, tall: readonly Shape[], strokes: readonly Shape[]): string {
  const figures = text.replace(/\D/g, '');
  if (strokes.length === 0 || figures.length !== tall.length + strokes.length) return figures;
  // A 1 in italics leans too, but stands no taller than its neighbours.
  const height = (s: Shape) => s.y1 - s.y0;
  if (!strokes.every((s) => tall.every((t) => height(s) > 1.08 * height(t)))) return figures;
  const at = new Set(strokes.map((s, k) => k + tall.filter((t) => middle(t) < middle(s)).length));
  return [...at].every((k) => figures[k] === '1' || figures[k] === '7') ? [...figures].filter((_, k) => !at.has(k)).join('') : figures;
}

/** `figures` with each stroke seen between two of them written there; `text` as it was where the strokes make no number. */
function withStrokes(text: string, figures: string, tall: readonly Shape[], strokes: readonly Shape[]): string {
  const after = strokes.map((s) => tall.filter((t) => middle(t) < middle(s)).length);
  if (text.includes(':') || strokes.length > 2 || new Set(after).size < after.length || after.some((n) => n === 0 || n === tall.length)) return text;
  return [...figures].map((c, k) => (after.includes(k + 1) ? `${c}/` : c)).join('');
}

/** How far a stroke leans, how thin it is, and how straight, beside its height. */
const LEAN = 0.2;
const LEAN_THIN = 0.3;
const LEAN_STRAIGHT = 0.08;

/** The separate pieces of ink in a line's picture, and where each lies. */
function shapesOf(line: GreyLine): Shape[] {
  const { width, height, data } = line;
  /** 1 for ink nothing has been made of yet, and from 2 on the piece it belongs to. */
  const ink = new Uint32Array(data.length);
  data.forEach((v, k) => (ink[k] = v < 128 ? 1 : 0));
  const out: Shape[] = [];
  const queue: number[] = [];
  for (let start = 0; start < ink.length; start += 1) {
    if (ink[start] !== 1) continue;
    const mark = out.length + 2;
    const shape: Shape = { x0: width, y0: height, x1: 0, y1: 0, leans: false };
    ink[start] = mark;
    queue.push(start);
    while (queue.length > 0) {
      const at = queue.pop()!;
      const x = at % width;
      const y = (at - x) / width;
      shape.x0 = Math.min(shape.x0, x);
      shape.x1 = Math.max(shape.x1, x + 1);
      shape.y0 = Math.min(shape.y0, y);
      shape.y1 = Math.max(shape.y1, y + 1);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const next = ny * width + nx;
          if (ink[next] !== 1) continue;
          ink[next] = mark;
          queue.push(next);
        }
      }
    }
    const tall = shape.y1 - shape.y0;
    /** From where to where the piece has ink, `part` of its way down. */
    const row = (part: number): [number, number] => {
      const y = shape.y0 + Math.round(part * (tall - 1));
      let [from, to] = [shape.x1, shape.x0];
      for (let x = shape.x0; x < shape.x1; x += 1) if (ink[y * width + x] === mark) [from, to] = [Math.min(from, x), Math.max(to, x + 1)];
      return [from, to];
    };
    const rows = [0.05, 0.275, 0.5, 0.725, 0.95].map(row);
    const [top, , , , foot] = rows.map(([from, to]) => (from + to) / 2);
    shape.leans =
      tall >= height / 4 &&
      top! - foot! >= LEAN * tall &&
      rows.every(([from, to], k) => to - from <= LEAN_THIN * tall && Math.abs((from + to) / 2 - (top! + ((foot! - top!) * k) / 4)) <= LEAN_STRAIGHT * tall);
    out.push(shape);
  }
  return out;
}
