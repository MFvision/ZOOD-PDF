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
import { isCode } from './codes';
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
 * A number is taken when its least sure sign is at least this sure; one digit
 * alone, which a stroke or a dot may look like, must be much surer. Measured
 * on typefaces the network never saw (`models/README.md`): of 360 lines
 * without such a number none reached it. It is no higher because what stays
 * otherwise is Tesseract's reading, which is always wrong and looks right
 * («١٥/٠٣/٢٠٢٦» stood in a file as «15/07/7077»).
 */
export const DIGIT_SURE = 0.6;
export const DIGIT_ALONE_SURE = 0.98;
/**
 * So sure of a mark between digits that the digits around it are not asked,
 * and so sure of a number that a Latin one Tesseract half read gives way to
 * it («40,330» on a page of Latin numbers looked like «٤٠،٣٣٠», at 0.63).
 */
const QUITE_SURE = 0.9;
const HALF_READ = 0.75;
/**
 * To the network a speck, a scratch and a ring are ٠, ١, ٥, ٦ and ٩, and dirt
 * beside a good table was written as «٠٠١» (2026-12-31). A number of those
 * digits alone has to be this sure: 86 of 90 printed ones are (١٥٠, ٥٠, ١٠٠ in
 * five faces), and 4 of those dirt made on 96 pages.
 */
const DIRT_SURE = 0.97;
/** Another digit, a mark with digits on both sides of it, or a percent sign: dirt was none of them, this sure. */
const NOT_DIRT = /[٢-٤٧٨۲-۴۷۸%٪]|[٠-٩۰-۹][٬٫،,/][٠-٩۰-۹]{2}/;
/** From here on, what is not taken is still likely a number, and the person is told to look (`settleAlone`). */
const SEEN = 0.5;
const SEEN_ALONE = 0.9;

const DIGIT = /[٠-٩۴-۶]/;
const DIGITS = /[٠-٩۴-۶]/g;
/** What parts thousands, what comes before a fraction, and both: signs that differ by a pixel or two on a scan. */
const THOUSANDS = '٬,';
const FRACTION = '٫.';
/** An amount with one mark and three digits after it. */
export const ONE_THOUSAND = /^[٠-٩۴-۶]{1,3}٬[٠-٩۴-۶]{3}$/;
const MARKS = `${THOUSANDS}${FRACTION}،`;

/** A number the network read: as it stands from left to right, where, and how sure its least sure sign is, or the space beside it (0 to 1). */
export interface DigitRun {
  text: string;
  /** From and to, in the line picture's pixels. */
  x0: number;
  x1: number;
  sure: number;
  /** A letter stands right at its left, as the unit of «١٤٥م» does: no number by itself (`arabicUnits.ts`). */
  joined?: true;
  /** «١٢٬٧٥٠» or «١٢٫٧٥٠», where it does not tell which: as it reads, and how sure, if the mark parts thousands; `digits` is how sure of all the others. */
  thousands?: { text: string; sure: number; digits: number };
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

/** One sign the network said. For a mark between digits also how sure it is that a mark is there at all, and which it would be of either kind. */
interface Said {
  sign: string;
  at: number;
  sure: number;
  mark?: { sure: number; thousands: string; fraction: string };
}

/**
 * The marks the network saw but could not tell apart, told by the digits
 * around them: in «٦٦٥٬٨٢٦٫٩٧» only the last can come before a fraction. The
 * digits of such amounts were read right and thrown away for the mark. Where
 * the digits leave it open («١٢٬٧٥٠» or «١٢٫٧٥٠», a thousand times apart) the
 * network has to be sure by itself.
 */
function settled(run: Said[]): Said[] {
  const marks = run.flatMap((s, i) => (s.mark ? [i] : []));
  if (marks.length === 0) return run;
  const first = run.findIndex((s) => DIGIT.test(s.sign));
  const end = run.length - [...run].reverse().findIndex((s) => DIGIT.test(s.sign));
  const inner = run.slice(first, end);
  // An amount, and nothing else: digits with marks between them.
  if (!inner.every((s) => s.mark || DIGIT.test(s.sign)) || marks.some((i) => i < first || i >= end)) return run;
  const groups = [first - 1, ...marks].map((i, k) => (marks[k] ?? end) - i - 1);
  const tail = groups[groups.length - 1]!;
  const grouped = groups[0]! >= 1 && groups[0]! <= 3 && groups.slice(1, -1).every((n) => n === 3);
  if (!grouped && groups.length > 2) return run;
  if (tail === 0 || (tail === 3 && groups.length === 2)) return run;
  return run.map((s, i) => {
    if (!s.mark) return s;
    const fraction = i === marks[marks.length - 1] && tail !== 3;
    // A mark it is sure of stands, unless the digits show it to be of the other kind («١٢,٥٠» is no thousand); the Arabic comma is how many typefaces draw «٬».
    if (s.sure >= QUITE_SURE && s.sign !== '،' && (!fraction || FRACTION.includes(s.sign))) return s;
    return { ...s, sign: fraction ? s.mark.fraction : s.mark.thousands, sure: s.mark.sure };
  });
}

/**
 * The numbers in the network's answer (`steps` rows of one score per class,
 * the blank first), each where its ink is on `line`.
 */
export function digitRuns(scores: Float32Array, steps: number, line: GreyLine): DigitRun[] {
  const classes = DIGIT_CLASSES.length + 1;
  const all: Said[] = [];
  const place = (sign: string) => DIGIT_CLASSES.indexOf(sign) + 1;
  let last = 0;
  for (let t = 0; t < steps; t += 1) {
    let best = 0;
    let sum = 0;
    const row = t * classes;
    for (let c = 1; c < classes; c += 1) if (scores[row + c]! > scores[row + best]!) best = c;
    const share = (c: number) => Math.exp(scores[row + c]! - scores[row + best]!);
    for (let c = 0; c < classes; c += 1) sum += share(c);
    const sign = best === 0 ? '' : DIGIT_CLASSES[best - 1]!;
    const now: Said = { sign, at: t, sure: 1 / sum };
    if (sign && MARKS.includes(sign)) {
      const likelier = (of: string) => [...of].sort((a, b) => share(place(b)) - share(place(a)))[0]!;
      now.mark = { sure: [...MARKS].reduce((all, c) => all + share(place(c)), 0) / sum, thousands: likelier(THOUSANDS), fraction: likelier(FRACTION) };
    }
    const held = all[all.length - 1];
    // Two marks with nothing between them are one mark the network wavers about.
    if (best !== 0 && held && (best === last || (now.mark && held.mark && last !== 0))) {
      if (now.sure > held.sure) Object.assign(held, now);
    } else if (best !== 0) {
      all.push(now);
    }
    last = best;
  }
  // At the white end of a short line it says a ١ where nothing stands, at 30 %: ٧٣ was ٧٣١, too unsure to take, and «vy» stayed (2027-01-01).
  const near = Math.round(line.height * 0.2);
  const said = all.filter((s) => s.sign === ' ' || inkBetween(line, s.at * DIGIT_STEP - near, (s.at + 1) * DIGIT_STEP + near));
  const runs: DigitRun[] = [];
  let from = 0;
  for (let k = 0; k <= said.length; k += 1) {
    if (k < said.length && said[k]!.sign !== ' ' && said[k]!.sign !== 'x') continue;
    const run = settled(said.slice(from, k));
    from = k + 1;
    if (!run.some((s) => DIGIT.test(s.sign))) continue;
    // A sign may not touch what is next to it, a letter or a Latin digit: half a word is no number.
    const [left, right] = [said[from - 2 - run.length], said[k]];
    if (right?.sign === 'x') continue;
    const [x0, x1] = inkAround(line, run[0]!.at * DIGIT_STEP, (run[run.length - 1]!.at + 1) * DIGIT_STEP, left ? left.at * DIGIT_STEP : 0, right ? (right.at + 1) * DIGIT_STEP : line.width);
    const sureOf = (signs: readonly Said[]) => Math.min(...[left, ...signs, right].map((s) => s?.sure ?? 1));
    const text = (signs: readonly Said[]) => signs.map((s) => s.sign).join('');
    const parted = run.map((s) => (s.mark ? { ...s, sign: THOUSANDS[0]!, sure: s.mark.sure } : s));
    const open = ONE_THOUSAND.test(text(parted)) ? { thousands: { text: text(parted), sure: sureOf(parted), digits: sureOf(run.filter((s) => !s.mark)) } } : {};
    runs.push({ text: text(run), x0, x1, sure: sureOf(run), ...(left?.sign === 'x' ? { joined: true as const } : {}), ...open });
  }
  return runs;
}

/** Whether any ink stands between two columns of `line`. */
function inkBetween(line: GreyLine, x0: number, x1: number): boolean {
  for (let x = Math.max(0, x0); x < Math.min(line.width, x1); x += 1) for (let y = 0; y < line.height; y += 1) if (line.data[y * line.width + x]! < 128) return true;
  return false;
}

/** `x0` to `x1` grown to the edges of the ink it is in, within `min` and `max`: up to the first stretch of paper. */
function inkAround(line: GreyLine, x0: number, x1: number, min: number, max: number): [number, number] {
  const inked = (x: number) => inkBetween(line, x, x + 1);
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
 * contrast stretched: of two readings of one place the surer.
 */
export function surest(plain: readonly DigitRun[], strong: readonly DigitRun[]): DigitRun[] {
  const meets = (a: DigitRun, b: DigitRun) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.3 * Math.min(a.x1 - a.x0, b.x1 - b.x0);
  const beats = (run: DigitRun, others: readonly DigitRun[], ties: boolean) =>
    others.every((other) => !meets(run, other) || (other.text === run.text ? run.sure > other.sure || (ties && run.sure === other.sure) : run.sure > other.sure));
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
 * A line's words in the order they are read, by where they stand: from the
 * right, English words among Arabic ones from the left; all from the left on
 * a line without Arabic. Figures it could not read put Tesseract's own order
 * out («رقم الطلب» after the date to its left), and leave it a dot of a letter
 * as a word of its own: a sign inside another word is dropped.
 */
function inLine(words: readonly LineWord[]): LineWord[] {
  const middle = (word: LineWord) => word.box[0] + word.box[2];
  const spoken = (word: LineWord) => /[\p{L}\p{N}]/u.test(word.text);
  const kept = words.filter((word) => spoken(word) || !words.some((other) => spoken(other) && shared(word.box, other.box) > 0.8 * spread(word.box)));
  const fromLeft = [...kept].sort((a, b) => middle(a) - middle(b));
  if (!kept.some((word) => /\p{Script=Arabic}{2}/u.test(word.text.replace(DIGITS, '')))) return fromLeft;
  const latin = (word: LineWord | undefined) => word !== undefined && /[A-Za-z]/.test(word.text) && !/\p{Script=Arabic}/u.test(word.text);
  const out: LineWord[] = [];
  for (let k = fromLeft.length - 1; k >= 0; k -= 1) {
    if (!latin(fromLeft[k])) {
      out.push(fromLeft[k]!);
      continue;
    }
    // Back to the first word of the English, a number between two words of it included.
    let start = k;
    for (let j = k - 1; j >= 0 && (latin(fromLeft[j]) || /^[\d.,:/-]+$/.test(fromLeft[j]!.text)); j -= 1) if (latin(fromLeft[j])) start = j;
    out.push(...fromLeft.slice(start, k + 1));
    k = start;
  }
  return out;
}

/**
 * A line without the words Tesseract gave twice: «كبير دفتر كبي» for «دفتر كبير», the «كبي» over the letters of the other (2027-01-01).
 * Only on a short line: a long one may be two of print cut as one, and a word of the second is no echo of one above it.
 */
export function withoutEchoes(words: readonly LineWord[]): LineWord[] {
  const bare = (word: LineWord) => word.text.replace(/[\u200E\u200F]/g, '');
  if (words.length > 4) return [...words];
  const kept = words.filter(
    (word) => !words.some((other) => bare(other).length > bare(word).length && bare(other).startsWith(bare(word)) && shared(word.box, other.box) > 0.8 * spread(word.box)),
  );
  return kept.length === words.length ? kept : inLine(kept);
}

const ENGLISH_WORD = /[A-Za-z]{2}/;
/** Of those, the ones that are no word or name in English either: «vo» is ٧٥ however sure Tesseract was of it. */
const NO_WORD = /^(?:[Vv][vo]|aq)$/;
/** The words Tesseract makes of ٧, ٧١ («ال١» too), ٧٥, ٨٧ and ٩٩ where nothing beside them says better. */
const LOOKS_LIKE = /^(?:\u0627?\u0644\u0627|\u0627\u0644[\u0660-\u0669]|[AVOaqgov0-9]{2,3})$/;
/** And what it makes of «٨٧٧٨٧»: two «V» or more, and nothing that is not like a digit. No word is so, however sure it was. */
const DRAWN = /^(?=.*V.*V)[AVE\d.,،'‚]{3,}$/;
/** As sure as the network has to be of a number read as letters, once the column it stands in says numbers too. */
const RIVAL_SURE = 0.98;

/**
 * Whether a word is this number, taken for letters of the same shape. In a
 * table's cell ٧ came back as «لا» at 80 and ٨٧ as «AV» at 92 (2026-12-31).
 * The network tells them apart: over «لا», «إلا» and «AV» in print it saw no
 * number at all. It is not so sure of «OV» and «TV», so letters of English
 * have to be less than sure, and it as sure as it gets. A number of two digits
 * or more that fills the place of an unsure word is taken over any («كل» at 66
 * and «0-لا» at 80, both in place of numbers it was sure of).
 */
function standsFor(word: LineWord, run: DigitRun, width: number): boolean {
  const said = word.text.replace(/[\u200E\u200F]/g, '');
  if (!/[٢-٩]/.test(run.text) || spread(word.box) > 1.5 * width) return false;
  if (run.sure >= 0.995 && word.confidence < 85 && !ENGLISH_WORD.test(said) && (run.text.match(DIGITS)?.length ?? 0) >= 2) return true;
  if (DRAWN.test(said) && run.sure >= DIGIT_ALONE_SURE) return true;
  if (!LOOKS_LIKE.test(said)) return false;
  return /[A-Za-z]/.test(said) && !NO_WORD.test(said) ? run.sure >= 0.995 && word.confidence < 95 : run.sure >= DIGIT_ALONE_SURE;
}

/**
 * A line's words with the numbers the network was sure of in place of what
 * was read there. A word Tesseract was sure of stays, and so does a Latin
 * number where the network saw only strokes that both kinds have (١ and 1,
 * ٠ and a stop); a number nobody read is added where it stands.
 */
export function withNumbers(
  words: readonly LineWord[],
  runs: readonly DigitRun[],
  line: { number: number; box: Box; scale: number },
  unsure: LineWord[] = [],
  rivals: LineWord[] = [],
): LineWord[] {
  const [left, top, right, bottom] = line.box;
  let out = [...words];
  let taken = false;
  for (const run of runs) {
    const digits = run.text.match(DIGITS)?.length ?? 0;
    const at = (x: number) => Math.max(left, Math.min(right, left + (x - DIGIT_EDGE) / line.scale));
    const box: Box = [at(run.x0), top, at(run.x1), bottom];
    const under = out.filter((word) => shared(word.box, box) > 0.5 * Math.min(spread(word.box), spread(box)));
    const plain = !/[٢-٩۴-۶]/.test(run.text);
    if (
      under.some(
        (word) =>
          !standsFor(word, run, spread(box)) &&
          // A word, or a longer stretch the number is only a part of.
          (sureArabic(word) ||
          (LETTERS.test(word.text) && (spread(word.box) > 1.5 * spread(box) || word.confidence >= 80)) ||
          // One number read as several is a number half read.
          (/[0-9]/.test(word.text) && (plain ? word.confidence >= 80 : run.sure < (under.length > 1 ? HALF_READ : QUITE_SURE) && word.confidence >= 60))),
      )
    ) {
      // «AV» at 95 may be an ٨٧ all the same, and «an» a ٩١١: what stands above and under it tells (`settleRivals`).
      const [word] = under;
      if (under.length === 1 && run.sure >= RIVAL_SURE && (digits >= 2 ? /^[^\p{L}\p{N}]?(?:[A-Za-z]{1,3}|\p{Script=Arabic}{2,6})$/u : /^[VvIo]$/).test(word!.text.replace(/[\u200E\u200F]/g, '')))
        rivals.push({ text: inReadingOrder(run.text), box, confidence: Math.round(run.sure * 100), line: line.number });
      continue;
    }
    const number: LineWord = { text: inReadingOrder(run.text), box, confidence: Math.round(run.sure * 100), line: line.number };
    const print = NOT_DIRT.test(run.text);
    // Tesseract saw digits there too, one by one: «0 2» for a ٠٫٥.
    const pieces = under.length > 1 && under.every((word) => /[0-9]/.test(word.text));
    // One digit nothing was read under may be a speck: a ٣ is not, a ١ may be.
    if (run.sure < (digits < 2 ? DIGIT_ALONE_SURE : print || pieces ? DIGIT_SURE : DIRT_SURE) || (under.length === 0 && digits < 2 && !print)) {
      // A Persian ۶ by itself is a comma or a stroke of another sign (at 90 and 92 on pages with none).
      if (run.sure >= (digits > 1 ? SEEN : /[۴-۶]/.test(run.text) ? DIGIT_ALONE_SURE : SEEN_ALONE)) unsure.push(number);
      continue;
    }
    out = [...out.filter((word) => !under.includes(word)), number];
    taken = true;
  }
  return taken ? inLine(out) : out;
}

/**
 * The numbers `withNumbers` was not sure of, once the whole page is read. A
 * digit alone that a speck looks like (a quantity of ١) is taken where it
 * stands in a column of Arabic numbers, as dirt seldom does; `unclear` is how
 * many are still left out. Every digit alone in its cell used to be left out,
 * and none was said to be (2026-12-31).
 */
export function settleAlone(byLine: readonly LineWord[][], unsure: readonly LineWord[]): { byLine: LineWord[][]; unclear: number } {
  const alone = (word: LineWord) => word.text.match(DIGITS)?.length === 1 && word.confidence >= 100 * DIGIT_ALONE_SURE;
  const column = [
    ...byLine.flatMap((words, line) => words.filter((word) => DIGIT.test(word.text) && !/[\p{L}0-9]/u.test(word.text)).map((word) => ({ ...word, line }))),
    ...unsure.filter(alone),
  ];
  const out = byLine.map((words) => [...words]);
  let unclear = 0;
  for (const word of unsure) {
    const mates = column.filter((other) => other.line !== word.line && shared(other.box, word.box) >= 0.5 * spread(word.box));
    if (alone(word) && mates.length > 0) out[word.line] = inLine([...out[word.line]!, word]);
    else unclear += 1;
  }
  return { byLine: out, unclear };
}

/**
 * The numbers the network was all but sure of where the English model
 * was sure of letters of the same shape: each taken where more Arabic numbers
 * than codes of letters stand above and under it. An ٨٧ in a column of
 * quantities was «AV» at 95 on a Mac, and right on Linux (2026-12-31).
 */
export function settleRivals(byLine: readonly LineWord[][], rivals: readonly LineWord[]): LineWord[][] {
  const out = byLine.map((words) => [...words]);
  for (const rival of rivals) {
    const line = out[rival.line];
    const over = (word: LineWord) => shared(word.box, rival.box) > 0.5 * Math.min(spread(word.box), spread(rival.box));
    if (!line || line.filter(over).length !== 1) continue;
    // By where a line stands on the page: a word's own `line` may be the one of the sheet it was last read on.
    // One that is in question itself says nothing here.
    const mates = byLine.flatMap((words, k) => (rivals.some((other) => other.line === k && shared(other.box, rival.box) > 0) ? [] : words.filter(over)));
    const figures = mates.filter((word) => DIGIT.test(word.text) && !/[\p{L}0-9]/u.test(word.text)).length;
    const letters = mates.filter((word) => isCode(word.text)).length;
    // «ينه» for ٦٧ and «لاءلا» for ٧٠٧: a word may stand among numbers, so nothing else than numbers may be above and under it.
    const word = /\p{L}{2}/u.test(line.find(over)!.text.replace(/[A-Za-z]/g, ''));
    if (word && (figures < 3 || figures < mates.filter((mate) => /[\p{L}\p{N}]/u.test(mate.text)).length)) continue;
    if (figures > letters) out[rival.line] = inLine([...line.filter((word) => !over(word)), rival]);
  }
  return out;
}

/** V, I and o have the shapes of ٧, ١ and ٥: nothing in the print tells «IV» from ١٧. */
const EITHER = /^[٧١٥]{1,3}$/;
const AS_LETTER: Record<string, string> = { '٧': 'V', '١': 'I', '٥': 'o' };

/**
 * Cells that could be a number or a letter, settled by what stands above and
 * under them: among codes of letters («A4», «XL») a ٧ is a V. Alone on its
 * line with neither a number nor a code to go by, it stays the number it
 * likely is, and is one more thing the person is told to look at (`unclear`).
 */
export function settleLetters(byLine: readonly LineWord[][]): { byLine: LineWord[][]; unclear: number } {
  const cells = byLine.flatMap((words) => (words.length === 1 ? words : []));
  const codes = cells.filter((word) => isCode(word.text) && word.confidence >= 80);
  // Numbers of any length count, and on any line: a page of Arabic digits has no V in its columns.
  const numbers = byLine.flat().filter((word) => /[٢-٤٦٨٩٠]/.test(word.text) && !/[\p{L}0-9]/u.test(word.text));
  /** Latin numbers, the one asked about among them. */
  const latin = byLine.flat().filter((word) => /[0-9]/.test(word.text));
  let unclear = 0;
  const out = byLine.map((words) => {
    const [word] = words;
    if (words.length !== 1 || !word || !(EITHER.test(word.text) || word.text === '1')) return [...words];
    const beside = (other: LineWord) => shared(other.box, word.box) >= 0.5 * Math.min(spread(word.box), spread(other.box));
    const [letters, figures] = [codes.filter(beside).length, numbers.filter(beside).length];
    // ١ and 1 are one stroke: among Arabic numbers it is the Arabic one.
    if (word.text === '1') return [figures >= 2 && latin.filter(beside).length <= 1 ? { ...word, text: '١' } : word];
    if (letters > figures) return [{ ...word, text: [...word.text].map((c) => AS_LETTER[c]).join('') }];
    if (figures === 0 && numbers.length === 0) unclear += 1;
    return [word];
  });
  return { byLine: out, unclear };
}
