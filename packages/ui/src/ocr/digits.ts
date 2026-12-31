/**
 * Arabic-Indic numbers (٠١٢٣٤٥٦٧٨٩, and the Persian ۴۵۶) on a scanned line.
 *
 * Tesseract's Arabic model does not know these digits: of 240 amounts and
 * dates in five faces it read none right (`models/README.md`). A small
 * network of our own reads them instead (`ocr/digits.onnx`): it looks along a
 * whole line and says, for every two pixels, which digit or sign is there, a
 * space, or "a word or Latin number, not for me". Its numbers take the place
 * of what Tesseract made of them, where it is sure; where it is not, the
 * reading stays as it was.
 *
 * Plain arithmetic on arrays, like `lines.ts`; `detect.worker.ts` runs the
 * network and `engine.ts` asks for it.
 */
import { cutLine, drawScaled, sureArabic } from './lines';
import type { Box, GreyLine, LineWord } from './lines';

/** The network's answers, from 1; 0 is "nothing new here" (CTC's blank). The training script has the same list. */
export const DIGIT_CLASSES = [...'٠١٢٣٤٥٦٧٨٩۴۵۶.,/-:%()+٫٬، x'];
/** The height the network reads a line at, and how many of its pixels one answer covers. */
export const DIGIT_HEIGHT = 40;
export const DIGIT_STEP = 2;
/** White put at both ends of a line: a ٠ at the very edge of the cut was lost without it. */
export const DIGIT_EDGE = 12;
/** A longer line than this (some 80 times its height) is no line of text; the network is not asked. */
export const DIGIT_MAX_WIDTH = 3200;

/**
 * A number is taken only when its least sure sign is at least this sure; one
 * digit alone, which a stroke or a dot may look like, must be surer. Measured
 * on typefaces the network never saw (`models/README.md`).
 */
export const DIGIT_SURE = 0.9;
export const DIGIT_ALONE_SURE = 0.98;

const DIGIT = /[٠-٩۴-۶]/;
const DIGITS = /[٠-٩۴-۶]/g;

/** A number the network read: as it stands from left to right, where, and how sure its least sure sign is, or the space beside it (0 to 1). */
export interface DigitRun {
  text: string;
  /** From and to, in the line picture's pixels. */
  x0: number;
  x1: number;
  sure: number;
}

/**
 * The line at `box` as the network reads it: evened out as for Tesseract,
 * `DIGIT_HEIGHT` high, white at both ends; and `scale`, its pixels to one of the page's.
 */
export function digitLine(page: GreyLine, box: Box, strengthen: boolean): { line: GreyLine; box: Box; scale: number } | null {
  const cut = cutLine(page, box, strengthen);
  if (!cut) return null;
  const inner = Math.max(16, Math.round((cut.line.width * DIGIT_HEIGHT) / cut.line.height));
  if (inner > DIGIT_MAX_WIDTH) return null;
  const width = inner + 2 * DIGIT_EDGE;
  const data = new Uint8Array(width * DIGIT_HEIGHT).fill(255);
  drawScaled(cut.line, data, width, DIGIT_EDGE, 0, inner, DIGIT_HEIGHT);
  return { line: { width, height: DIGIT_HEIGHT, data }, box: cut.box, scale: inner / cut.line.width };
}

/** The line as the network's input: ink 1, paper 0. */
export function digitInput(line: GreyLine): Float32Array {
  return Float32Array.from(line.data, (v) => (255 - v) / 255);
}

/**
 * The numbers in the network's answer (`steps` rows of one score per class,
 * the blank first), each where its ink is on `line`.
 */
export function digitRuns(scores: Float32Array, steps: number, line: GreyLine): DigitRun[] {
  const classes = DIGIT_CLASSES.length + 1;
  const said: { sign: string; at: number; sure: number }[] = [];
  let last = 0;
  for (let t = 0; t < steps; t += 1) {
    let best = 0;
    let sum = 0;
    const row = t * classes;
    for (let c = 1; c < classes; c += 1) if (scores[row + c]! > scores[row + best]!) best = c;
    for (let c = 0; c < classes; c += 1) sum += Math.exp(scores[row + c]! - scores[row + best]!);
    const sure = 1 / sum;
    const held = said[said.length - 1];
    if (best !== 0 && best === last && held) {
      if (sure > held.sure) Object.assign(held, { sure, at: t });
    } else if (best !== 0) {
      said.push({ sign: DIGIT_CLASSES[best - 1]!, at: t, sure });
    }
    last = best;
  }
  const runs: DigitRun[] = [];
  let from = 0;
  for (let k = 0; k <= said.length; k += 1) {
    if (k < said.length && said[k]!.sign !== ' ' && said[k]!.sign !== 'x') continue;
    const run = said.slice(from, k);
    from = k + 1;
    if (!run.some((s) => DIGIT.test(s.sign))) continue;
    // A sign may not touch what is next to it, a letter or a Latin digit: half a word is no number.
    const [left, right] = [said[from - 2 - run.length], said[k]];
    if (left?.sign === 'x' || right?.sign === 'x') continue;
    const [x0, x1] = inkAround(line, run[0]!.at * DIGIT_STEP, (run[run.length - 1]!.at + 1) * DIGIT_STEP, left ? left.at * DIGIT_STEP : 0, right ? (right.at + 1) * DIGIT_STEP : line.width);
    runs.push({ text: run.map((s) => s.sign).join(''), x0, x1, sure: Math.min(...[left, ...run, right].map((s) => s?.sure ?? 1)) });
  }
  return runs;
}

/** `x0` to `x1` grown to the edges of the ink it is in, within `min` and `max`: up to the first stretch of paper. */
function inkAround(line: GreyLine, x0: number, x1: number, min: number, max: number): [number, number] {
  const inked = (x: number) => {
    for (let y = 0; y < line.height; y += 1) if (line.data[y * line.width + x]! < 128) return true;
    return false;
  };
  const gap = Math.round(line.height * 0.12);
  const grow = (start: number, step: 1 | -1, end: number) => {
    let edge = start;
    for (let x = start, clear = 0; step * (end - x) > 0 && clear <= gap; x += step) {
      if (inked(Math.max(0, Math.min(line.width - 1, x)))) {
        edge = x + step;
        clear = 0;
      } else clear += 1;
    }
    return Math.max(0, Math.min(line.width, edge));
  };
  return [grow(x0, -1, min), grow(x1, 1, max)];
}

/**
 * One list from the network's two looks at a line, as it is and with its
 * contrast stretched: of two readings of one place the surer, and neither
 * when both are sure of something else.
 */
export function surest(plain: readonly DigitRun[], strong: readonly DigitRun[]): DigitRun[] {
  const meets = (a: DigitRun, b: DigitRun) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.3 * Math.min(a.x1 - a.x0, b.x1 - b.x0);
  const beats = (run: DigitRun, others: readonly DigitRun[], ties: boolean) =>
    others.every((other) => !meets(run, other) || (other.text === run.text ? run.sure > other.sure || (ties && run.sure === other.sure) : run.sure > other.sure && other.sure < DIGIT_SURE));
  return [...plain.filter((run) => beats(run, strong, true)), ...strong.filter((run) => beats(run, plain, false))];
}

const MIRROR: Record<string, string> = { '(': ')', ')': '(' };

/**
 * A number as it stands on the line, from the left, in the order it is
 * written and searched for. The digits and what is between them are read from
 * the left; a sign outside them belongs to the right-to-left line around it,
 * so what stands to the left comes after («٪٢٥» on the page is «٢٥٪»).
 */
export function inReadingOrder(seen: string): string {
  const signs = [...seen];
  const first = signs.findIndex((c) => DIGIT.test(c));
  if (first < 0) return seen;
  let last = signs.length - 1;
  while (!DIGIT.test(signs[last]!)) last -= 1;
  const turned = (part: string[]) => part.reverse().map((c) => MIRROR[c] ?? c);
  const before = turned(signs.slice(last + 1));
  const after = turned(signs.slice(0, first));
  // A plus belongs before its number («+٩٦٦»), whichever side it was set on.
  const plus = after.lastIndexOf('+');
  if (plus >= 0 && plus === 0) before.push(...after.splice(plus, 1));
  let text = [...before, ...signs.slice(first, last + 1), ...after].join('');
  if (/[۴-۶]/.test(text)) text = text.replace(/[٠-٩]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x660 + 0x6f0));
  return text.replace(/%/g, '٪');
}

const spread = (box: Box) => box[2] - box[0];
const shared = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
const LETTERS = /[\p{L}]{2}/u;

/**
 * A line's words with the numbers the network was sure of in place of what
 * was read there. A word Tesseract was sure of stays, and so does a Latin
 * number where the network saw only strokes that both kinds have (١ and 1,
 * ٠ and a stop); a number nobody read is added where it stands.
 */
export function withNumbers(words: readonly LineWord[], runs: readonly DigitRun[], line: { number: number; box: Box; scale: number }): LineWord[] {
  const [left, top, right, bottom] = line.box;
  let out = [...words];
  for (const run of runs) {
    const digits = run.text.match(DIGITS)?.length ?? 0;
    if (run.sure < (digits > 1 ? DIGIT_SURE : DIGIT_ALONE_SURE)) continue;
    const at = (x: number) => Math.max(left, Math.min(right, left + (x - DIGIT_EDGE) / line.scale));
    const box: Box = [at(run.x0), top, at(run.x1), bottom];
    const under = out.filter((word) => shared(word.box, box) > 0.5 * Math.min(spread(word.box), spread(box)));
    const plain = !/[٢-٩۴-۶]/.test(run.text);
    if (
      under.some(
        (word) =>
          // A word, or a longer stretch the number is only a part of.
          sureArabic(word) ||
          (LETTERS.test(word.text) && (spread(word.box) > 1.5 * spread(box) || word.confidence >= 80)) ||
          (plain && /[0-9]/.test(word.text) && word.confidence >= 80),
      )
    )
      continue;
    // One digit nothing was read under may be a speck.
    if (under.length === 0 && digits < 2) continue;
    const number: LineWord = { text: inReadingOrder(run.text), box, confidence: Math.round(run.sure * 100), line: line.number };
    const middle = (box[0] + box[2]) / 2;
    const rest = out.filter((word) => !under.includes(word));
    // Among the words of its line where it stands: from the right, unless the line is English.
    const english = rest.length > 0 && rest.every((word) => !/\p{Script=Arabic}/u.test(word.text));
    const next = rest.findIndex((word) => (english ? word.box[0] + word.box[2] > 2 * middle : word.box[0] + word.box[2] < 2 * middle));
    if (next < 0) out = [...rest, number];
    else out = [...rest.slice(0, next), number, ...rest.slice(next)];
  }
  return out;
}
