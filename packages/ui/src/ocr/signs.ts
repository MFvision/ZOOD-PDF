import { cutLine, digits } from './lines';
import type { Box, GreyLine, LineWord } from './lines';

/**
 * The signs between the digits of a number, checked against its picture.
 *
 * Both of Tesseract's models lose them, or make digits of them, and are sure
 * of it: 91.1 came back as 911 at 91, 1/2 as 12 or 172, 5-7 as 57, 99.9 as
 * 9959 (2026-12-31), each another amount. How many digits stand there, and
 * what stands between them, can be told from the pieces of ink alone.
 */

/** A number as Tesseract may have read it. */
const NUMBER = /^\d(?:[\d.,:/-]*\d)?$/;
/** What is made of strokes side by side: «m» of 111, «nm» of 11,111, and sure of it (2027-01-01). */
const STROKES = /^(?=.*[mnhuMNH])[A-Za-z1|!\],.]{1,5}$/;
/** 1s with other marks among them: «11آ11» came of 11,111 and «1]11» of 11/11/11. */
const BROKEN_ONES = /^(?=.*1)[17آاأل\][|!,.:/-]{2,}$/;
/** A number with such marks between its digits: «1آ10» came of 1:10 (2027-01-01). */
const BROKEN = /^\d[\dآاأل\][|!,.:/-]*\d$/;
const BRACKETS = /^[()[\]]+|[()[\]]+$/g;
/** An amount, a range, a time, a part or a date. What comes of the signs seen has to be one: dirt between the digits makes «9,9.9». */
const WELL_FORMED = /^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\d+[-:]\d+|\d+(?:\.\d+){2}|\d{1,2}(?::\d{2}){2}|\d{1,4}(?:[/-]\d{1,4}){1,2})$/;
/** A number's picture is a few thousand pixels. One far larger is not looked at. */
const MOST_PIXELS = 400_000;

/** All of these are parts of the height of the tallest digit. A shape this tall is a digit. */
const DIGIT_TALL = 0.7;
/** No digit is wider: two that touch are. */
const DIGIT_WIDE = 0.85;
/** As tall as the tallest, all but this: a rule of the table stands out above or below the digits. */
const DIGIT_LEVEL = 0.88;
/** A 1 in a face with a plain one (Inter, Cairo, Noto Sans) is no wider, and no other digit is as thin in any of 75 faces. In the others nothing is put back. */
const ONE_WIDE = 0.48;
/** A digit that is no 1 is this much wider than a 1, or more, in a face with a plain one. */
const WIDER = 1.3;
/** Two digits less unlike than this in their width are as wide as each other. */
const ALIKE = 1.15;
/** From the middle of one digit to the middle of the next it is less than this, in parts of their height, unless a space or a sign stands between: 0.94 at most in 74 faces upright, 1.02 and more with a space in most. */
const SPACED = 0.97;
/** A phone number in groups has more digits: it is the same without its spaces. */
const MOST_SPACED = 6;
/** A bracket is bent outwards by this much or more, and stands this much taller than the digits, or more. */
const BENT = 0.06;
const BRACKET_TALL = 1.08;
/** A rule of a table is this thin beside its length, and runs through all of the line, or nearly. */
const RULE_THIN = 0.1;
const RULE_LONG = 0.8;
/** Two rules that meet reach through this much of the cell or more both ways, and this little of their box is ink; of a digit's a quarter is, or more. */
const CORNER_LONG = 0.6;
const CORNER_INK = 0.15;
/** How large a dot is, and how far from the digits' feet it stands; a comma hangs lower. */
const DOT_LEAST = 0.05;
const DOT_MOST = 0.3;
const DOT_OFF = 0.12;
const COMMA_MOST = 0.45;
/** A dash is this wide or more, this thin or less, and stands in the middle of the height. */
const DASH_WIDE = 0.18;
const DASH_THIN = 0.2;

type Sign = '.' | ',' | ':' | '/' | '-';

/** What stands in a number's picture: how many digits, and after how many of them which signs. */
interface Skeleton {
  digits: number;
  signs: Map<number, Sign>;
  /** Whether each digit stands apart from the next, so that their number is sure. */
  apart: boolean;
  /** How wide each digit is, in parts of the tallest's height. */
  wide: number[];
  /** For each digit whether it is as thin as a 1; empty where one of the shapes may be none (a rule beside the number). */
  thin: boolean[];
  /** Whether two of them stand as far apart as two numbers do. */
  spaced: boolean;
}

/** The skeleton of the number in `shapes`; its signs left out where something stands between the digits that is none. */
function skeletonOf(shapes: readonly Shape[], least = 2): Skeleton | null {
  const tallest = Math.max(0, ...shapes.filter((s) => !s.leans).map(height));
  const isTall = (s: Shape) => !s.leans && height(s) >= DIGIT_TALL * tallest;
  const tall = shapes.filter(isTall).sort((a, b) => middle(a) - middle(b));
  if (tall.length < least) return null;
  const among = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
  const foot = among(tall.map((s) => s.y1));
  const head = among(tall.map((s) => s.y0));
  const without: Skeleton = { digits: tall.length, signs: new Map(), apart: false, wide: [], thin: [], spaced: false };
  const found = new Map<number, (Sign | 'above')[]>();
  for (const shape of shapes) {
    const at = tall.filter((t) => middle(t) < middle(shape)).length;
    if (isTall(shape) || at === 0 || at === tall.length) continue;
    const [wide, high] = [(shape.x1 - shape.x0) / tallest, height(shape) / tallest];
    const size = Math.max(wide, high);
    const down = ((shape.y0 + shape.y1) / 2 - head) / tallest;
    const below = (shape.y1 - foot) / tallest;
    if (size < DOT_LEAST) continue;
    let sign: Sign | 'above' | null = null;
    if (shape.leans) sign = height(shape) >= DIGIT_TALL * tallest ? '/' : null;
    else if (wide >= DASH_WIDE && high <= DASH_THIN && wide >= 1.5 * high && down > 0.3 && down < 0.8) sign = '-';
    else if (size <= DOT_MOST && Math.abs(below) <= DOT_OFF) sign = '.';
    else if (size <= COMMA_MOST && below > DOT_OFF && down > 0.7) sign = ',';
    else if (size <= DOT_MOST && down > 0.1 && down < 0.7) sign = 'above';
    if (!sign) return without;
    found.set(at, [...(found.get(at) ?? []), sign]);
  }
  const signs = new Map<number, Sign>();
  for (const [at, here] of found) {
    if (here.length === 2 && here.includes('.') && here.includes('above')) signs.set(at, ':');
    else if (here.length === 1 && here[0] !== 'above') signs.set(at, here[0]!);
    else return without;
  }
  const digits = tall.every((s, k) => height(s) >= DIGIT_LEVEL * tallest && Math.abs(s.y1 - foot) <= (1 - DIGIT_LEVEL) * tallest && (k === 0 || s.x0 - tall[k - 1]!.x1 <= tallest));
  const spaced = tall.some((s, k) => k > 0 && !signs.has(k) && middle(s) - middle(tall[k - 1]!) >= SPACED * tallest);
  return { digits: tall.length, signs, spaced, apart: tall.every((s) => s.x1 - s.x0 <= DIGIT_WIDE * tallest), wide: tall.map((s) => (s.x1 - s.x0) / tallest), thin: digits ? tall.map((s) => s.x1 - s.x0 <= ONE_WIDE * tallest) : [] };
}

/**
 * The digits read, with the 1s that were left out put back: every thin digit
 * in the print is a 1 and every other none, or nothing is put back. «11» came
 * back as one 1 in 11/11/2026 and 1,111.11 (2027-01-01).
 */
function withOnes(figures: string, thin: readonly boolean[]): string | null {
  let out = '';
  let at = 0;
  for (const one of thin) {
    const next = figures[at];
    if (next !== undefined && (next === '1') === one) at += 1;
    else if (!one) return null;
    out += one ? '1' : next;
  }
  return at === figures.length ? out : null;
}

/**
 * The number with the signs that stand in its print, and whether print and
 * reading still do not agree: then a digit is missing or made up, nothing
 * says which, and the person is told to look. On 48 real pages and 20 drawn
 * ones that was said of the garbled numbers of three photos, of none read right.
 * `cell`: where the word is alone on its line, all of the line, so that a digit
 * left out of its box is seen (911 came back as 11).
 */
export function withSigns(page: GreyLine, word: LineWord, cell: Box = word.box): { word: LineWord; unclear: boolean } {
  const bare = word.text.replace(BRACKETS, '');
  const bracketed = bare !== word.text && NUMBER.test(bare);
  const lone = cell !== word.box;
  const arabic = lone && /^[٠-٩]+$/.test(word.text);
  // An m is one piece of ink and wide: only strokes that stand apart, more of them than letters, are 1s.
  const least = !lone || NUMBER.test(bare) ? 0 : STROKES.test(word.text) ? word.text.length + 1 : BROKEN_ONES.test(word.text) ? 2 : 0;
  // -11 with its minus in its print is no 11 (`edges.ts`).
  const less = lone && /^-\d[\d.,]*$/.test(word.text);
  const broken = lone && !NUMBER.test(bare) && BROKEN.test(word.text);
  if (!NUMBER.test(bare) && !least && !broken && !arabic) return { word, unclear: false };
  const cut = cutLine(page, [cell[0] - 2, cell[1], cell[2] + 2, cell[3]], false);
  if (!cut || cut.line.data.length > MOST_PIXELS) return { word, unclear: false };
  const { shapes, opens, closes } = withoutBrackets(shapesOf(cut.line).filter((shape) => !isRule(shape, cut.line)));
  const seen = skeletonOf(shapes, bracketed ? 1 : 2);
  if (less && seen?.digits === word.text.replace(/\D/g, '').length) return { word, unclear: false };
  if (arabic) {
    // Two strokes beside each other were read as one: «١١» came back as ١.
    if (!seen?.apart || seen.digits <= word.text.length) return { word, unclear: false };
    const ones = /^١+$/.test(word.text) && seen.signs.size === 0 && seen.thin.length > 0 && seen.thin.every(Boolean);
    return { word: ones ? { ...word, text: '١'.repeat(seen.digits) } : word, unclear: true };
  }
  if (!bracketed) {
    const plain = checked(word, seen, shapes, least, broken);
    // «(11)», a loss, came back as 11.
    return lone && opens && closes && NUMBER.test(plain.word.text) ? { word: { ...plain.word, text: `(${plain.word.text})` }, unclear: true } : plain;
  }
  // One digit in brackets: «(7)» came back as «(07)» and «(1)» as «(0)».
  if (seen?.digits === 1 && seen.signs.size === 0 && bare !== '1' && (seen.thin[0] || bare.length > 1)) return { word, unclear: true };
  const inner = checked({ ...word, text: bare }, seen, shapes, 0, false);
  // Arabic turns brackets round, and «(1,100)» came back as «)1100(»: both are seen, so the number stands in them.
  const [open, close] = /[[\]]/.test(word.text) ? '[]' : '()';
  const text = opens && closes ? open + inner.word.text + close! : inner.word.text === bare ? word.text : '';
  // «(01)» came of (11): a 0 is wider than a 1 in any face.
  const ones = seen?.wide.filter((_, k) => bare[k] === '1') ?? [];
  const alike = /^\d+$/.test(bare) && bare.length === seen?.digits && ones.length > 0 && seen.wide.some((wide, k) => bare[k] === '0' && wide < ALIKE * Math.max(...ones));
  return { word: text && text !== word.text ? { ...word, text } : word, unclear: inner.unclear || alike || !text };
}

/** `word`, a number or what came of one, checked against what its print shows (`withSigns`). */
function checked(word: LineWord, seen: Skeleton | null, shapes: readonly Shape[], least: number, broken: boolean): { word: LineWord; unclear: boolean } {
  const as = (text: string) => ({ word: text === word.text || !WELL_FORMED.test(text) ? word : { ...word, text }, unclear: false });
  if (!seen) return { word, unclear: broken };
  const written = (digits: string, signs: ReadonlyMap<number, string>) => [...digits].map((c, k) => c + (signs.get(k + 1) ?? '')).join('');
  if (least) {
    const text = seen.thin.length >= least && seen.thin.every(Boolean) ? written('1'.repeat(seen.digits), seen.signs) : '';
    if (WELL_FORMED.test(text)) return { word: { ...word, text }, unclear: true };
  }
  if (broken) {
    // Its parts may stand in turned order: «10آ1» came of 110. Where the 1s stand tells which.
    const parts = word.text.match(/\d+/g)!;
    const fits = (digits: string) => digits.length === seen.digits && seen.thin.length > 0 && seen.thin.every((thin, k) => thin === (digits[k] === '1'));
    const found = [parts.join(''), [...parts].reverse().join('')].find(fits);
    const text = found && seen.apart ? written(found, seen.signs) : '';
    return { word: WELL_FORMED.test(text) ? { ...word, text } : word, unclear: true };
  }
  if (least) return { word, unclear: false };
  const figures = word.text.replace(/\D/g, '');
  const said = new Map<number, string>();
  let count = 0;
  for (const c of word.text) {
    if (/\d/.test(c)) count += 1;
    else said.set(count, (said.get(count) ?? '') + c);
  }

  // «12 15» came back as 1215.
  if (figures.length === seen.digits && seen.spaced && said.size === 0 && seen.digits <= MOST_SPACED) return { word, unclear: true };
  if (figures.length === seen.digits) {
    // 11,100.00 came back as 11,700.00 from a ruled table: what is as thin as a 1 is no 7.
    // Only beside a wider one: in a narrow face every digit is thin.
    const wrong = seen.thin.flatMap((thin, k) => (thin && figures[k] !== '1' && Math.max(...seen.wide) >= WIDER * seen.wide[k]! ? [k] : []));
    if (wrong.length > 0) {
      const signs = new Map([...seen.signs, ...said]);
      const text = written([...figures].map((c, k) => (wrong.includes(k) ? '1' : c)).join(''), signs);
      const sure = seen.apart && [...said.keys()].every((at) => seen.signs.has(at)) && seen.thin.every((thin, k) => thin || figures[k] !== '1');
      return { word: sure && WELL_FORMED.test(text) ? { ...word, text } : word, unclear: true };
    }
    // A sign was read where none is seen: the picture does not tell this one better.
    if ([...said.keys()].some((at) => !seen.signs.has(at))) return as(word.text);
    const signs = new Map(said);
    for (const [at, sign] of seen.signs) {
      const before = said.get(at);
      // A point and a comma differ by a pixel or two on a coarse scan: what was read stands.
      // Unless no amount is written so: «7,5» with a point in its print is 7.5.
      if (before && '.,'.includes(before) && '.,'.includes(sign) && WELL_FORMED.test(word.text)) continue;
      signs.set(at, sign);
    }
    return as(written(figures, signs));
  }
  // A digit more for every sign, all apart: the signs were read as digits.
  if (said.size === 0 && seen.apart && seen.signs.size > 0 && figures.length === seen.digits + seen.signs.size) {
    const places = [...seen.signs.keys()].sort((a, b) => a - b).map((at, k) => at + k);
    const tall = Math.max(...shapes.filter((t) => !t.leans).map(height));
    // A 1 in italics leans a little and stands no taller than its neighbours: it is no stroke, and the number stays.
    const slashes = shapes.filter((s) => s.leans).every((s) => height(s) > 1.05 * tall || s.x1 - s.x0 >= 0.4 * height(s));
    const read = [...seen.signs].sort(([a], [b]) => a - b).every(([, sign], k) => sign !== '/' || '17'.includes(figures[places[k]!]!));
    const text = written([...figures].filter((_, k) => !places.includes(k)).join(''), seen.signs);
    // What is left is checked like any other: «212110» came of 211.10, and was 212.10 (2027-01-01).
    if (slashes && read && WELL_FORMED.test(text)) return checked({ ...word, text }, seen, shapes, 0, false);
  }
  const filled = figures.length < seen.digits && seen.apart && said.size <= seen.signs.size ? withOnes(figures, seen.thin) : null;
  if (filled) {
    const signs = [...said.values()];
    const same = signs.length === seen.signs.size;
    const text = written(filled, new Map([...seen.signs].sort(([a], [b]) => a - b).map(([at, sign], k) => [at, same ? signs[k]! : sign])));
    // Told of all the same: nothing read it so.
    if (WELL_FORMED.test(text)) return { word: { ...word, text }, unclear: true };
  }
  return { word, unclear: digits(word.text) < seen.digits || seen.apart };
}

/** Whether a piece of ink is a line of the table, and none of the number's. */
export function isRule(shape: Shape, { width, height: high }: GreyLine): boolean {
  const wide = shape.x1 - shape.x0;
  // Two lines that meet are one piece, as large as the cell: beside it the digits were too small to be any, and the 7 that came of 71 stood (2027-01-01).
  const atEdges = (shape.x0 === 0 || shape.x1 === width) && (shape.y0 === 0 || shape.y1 === high);
  // So are the four sides of a close cell, one piece around all that stands in it: «120كم» there was «0كم».
  if ((atEdges || !shape.leans) && wide >= CORNER_LONG * width && height(shape) >= CORNER_LONG * high && shape.ink <= CORNER_INK * wide * height(shape)) return true;
  return (height(shape) >= RULE_LONG * high && wide <= RULE_THIN * height(shape)) || (wide >= RULE_LONG * width && height(shape) <= RULE_THIN * wide && (shape.y0 === 0 || shape.y1 === high || (shape.x0 === 0 && shape.x1 === width)));
}

/** The pieces without a bracket at either end, and whether one stood there. */
export function withoutBrackets(shapes: readonly Shape[]): { shapes: readonly Shape[]; opens: boolean; closes: boolean } {
  const inOrder = shapes.filter((s) => s.x1 > s.x0).sort((a, b) => a.x0 - b.x0);
  const [first, last] = [inOrder[0], inOrder[inOrder.length - 1]];
  const among = inOrder.slice(1, -1).filter((s) => !s.leans);
  const tallest = Math.max(0, ...among.map(height));
  const stands = (s: Shape | undefined) => s !== undefined && !s.leans && tallest > 0 && height(s) >= BRACKET_TALL * tallest && s.x1 - s.x0 <= 0.5 * height(s);
  const opens = stands(first) && first!.bow >= BENT;
  const closes = stands(last) && last!.bow <= -BENT;
  return { shapes: shapes.filter((s) => !(opens && s === first) && !(closes && s === last)), opens, closes };
}

/** How many pieces of ink as tall as a letter stand in a word's print; 0 where its picture cannot be cut out. */
export function piecesIn(page: GreyLine, word: LineWord): number {
  const cut = cutLine(page, [word.box[0] - 2, word.box[1], word.box[2] + 2, word.box[3]], false);
  if (!cut || cut.line.data.length > MOST_PIXELS) return 0;
  const shapes = shapesOf(cut.line).filter((shape) => !isRule(shape, cut.line));
  const tallest = Math.max(0, ...shapes.map(height));
  return shapes.filter((s) => height(s) >= DIGIT_TALL * tallest).length;
}

const RANGE = /^(?:(\d{1,3})-(\d{1,3})|([٠-٩]{1,3})-([٠-٩]{1,3}))$/;
/** Groups of digits of one kind, the last of them beginning with a 0 and the first not. */
const PHONE_TURNED = /^(?:[1-9]\d*(?:-\d+)*-0\d+|[١-٩][٠-٩]*(?:-[٠-٩]+)*-٠[٠-٩]+)$/;
/** A date written from its year, 2027-02-01. */
const YEAR_FIRST = /^\d{4}-\d\d-\d\d$/;
const LETTERS = /[\u0621-\u064A]{2}/;

/**
 * The words of a line with its ranges written from their beginning. Print sets
 * «من 5-7 أيام» with the 5 on the right, where the Arabic reader starts, and a
 * word is read from its left end: «7-5». Beside Arabic words, or in Arabic
 * digits, a range that falls is one that was turned. So is a telephone number
 * («٠١١-٢٢٢-٣٣٤٤») that ends in the group beginning with its 0: a search for
 * it found nothing. Other long numbers stay as they stand. So does one in the
 * digits 0 to 9 after a Latin word, which print sets from the left in an Arabic
 * line too: «المرجع Ref 2026-045» was saved as 045-2026. The reader may name
 * that word after the number, or read it as figures, so a long one is turned
 * only right after an Arabic word, with no Latin one or bare figures on its left.
 */
export function rangesInOrder(line: readonly LineWord[]): LineWord[] {
  const arabic = line.some((word) => LETTERS.test(word.text));
  const isLatin = (text: string) => /\p{Script=Latin}\P{L}*$/u.test(text);
  let latin = false;
  let before = '';
  return line.map((word) => {
    const last = before;
    if (/[\p{L}\p{N}]/u.test(word.text)) before = word.text;
    if (/\p{L}/u.test(word.text)) latin = isLatin(word.text);
    const arabicDigits = /[٠-٩]/.test(word.text);
    if (!arabicDigits && (!arabic || latin)) return word;
    const onLeft = () => line.filter((other) => other.box[0] < word.box[0]).sort((a, b) => b.box[0] - a.box[0])[0]?.text ?? '';
    const afterArabic = () => /\p{Script=Arabic}\P{L}*$/u.test(last) && !/[٠-٩\d]/.test(last) && !isLatin(onLeft()) && !/^\d+$/.test(onLeft());
    const turned = PHONE_TURNED.test(word.text) && !YEAR_FIRST.test(word.text);
    if (turned && (arabicDigits || afterArabic())) {
      // The next one, beside it, is after the same word.
      before = last;
      return { ...word, text: word.text.split('-').reverse().join('-') };
    }
    const [, a, b, c, d] = RANGE.exec(word.text) ?? [];
    const [from, to] = [a ?? c, b ?? d];
    if (!from || !to) return word;
    const value = (figures: string) => Number(figures.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)));
    return value(from) > value(to) ? { ...word, text: `${to}-${from}` } : word;
  });
}

export interface Shape {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** A thin line from low on the left to high on the right: a stroke, not a 1 or a 7. */
  leans: boolean;
  /** How far its middle lies to the left of its ends, beside its height, where it is one thin line from top to foot; 0 elsewhere. */
  bow: number;
  /** How many pixels it has. */
  ink: number;
}

const height = (s: Shape) => s.y1 - s.y0;
const middle = (s: Shape) => (s.x0 + s.x1) / 2;

/** How far a stroke leans, how thin it is, and how straight, beside its height. */
const LEAN = 0.2;
const LEAN_THIN = 0.3;
const LEAN_STRAIGHT = 0.08;

/** The separate pieces of ink in a line's picture, and where each lies. */
export function shapesOf(line: GreyLine): Shape[] {
  const { width, height, data } = line;
  /** 1 for ink nothing has been made of yet, and from 2 on the piece it belongs to. */
  const ink = new Uint32Array(data.length);
  data.forEach((v, k) => (ink[k] = v < 128 ? 1 : 0));
  const out: Shape[] = [];
  const queue: number[] = [];
  for (let start = 0; start < ink.length; start += 1) {
    if (ink[start] !== 1) continue;
    const mark = out.length + 2;
    const shape: Shape = { x0: width, y0: height, x1: 0, y1: 0, leans: false, bow: 0, ink: 0 };
    ink[start] = mark;
    queue.push(start);
    while (queue.length > 0) {
      const at = queue.pop()!;
      const x = at % width;
      const y = (at - x) / width;
      shape.ink += 1;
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
    const line = rows.every(([from, to]) => to - from <= LEAN_THIN * tall);
    shape.bow = line ? ((top! + foot!) / 2 - (rows[2]![0] + rows[2]![1]) / 2) / tall : 0;
    shape.leans =
      tall >= height / 4 &&
      top! - foot! >= LEAN * tall &&
      rows.every(([from, to], k) => to - from <= LEAN_THIN * tall && Math.abs((from + to) / 2 - (top! + ((foot! - top!) * k) / 4)) <= LEAN_STRAIGHT * tall);
    out.push(shape);
  }
  return out;
}
