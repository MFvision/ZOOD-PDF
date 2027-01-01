import { beside } from './codes';
import { cutLine } from './lines';
import type { Box, GreyLine, LineWord } from './lines';
import { isRule, shapesOf, withSigns } from './signs';

/**
 * Lengths and weights («4م», "12m") in a column of them.
 *
 * Tesseract takes the unit for a digit, or the digit for a letter: "12m" came
 * back as 1200 and «40م» as «0م» (2026-12-31). The unit is the same drawing all
 * down the column. Where two cells were read with it, it is looked for in the
 * others, and the number beside it is read by itself.
 */

/** The units looked for, as they are written. */
const UNITS = new Set(['م', 'كم', 'سم', 'مم', 'كغ', 'كجم', 'كغم', 'جم', 'غ', 'طن', 'لتر', 'مل', 'm', 'km', 'cm', 'mm', 'kg', 'g', 'L', 'ml', 't']);
/** So many cells that end in the same drawing, and so many of them read with a unit there, make it the column's. */
const LEAST_ALIKE = 2;
/** Of the ink of two drawings laid on each other, this part or more is in both: then they are the same letters. */
const SAME = 0.72;
/** A cell of a length holds no more columns of ink than this. */
const MOST_STACKS = 11;
/** A digit is this tall or more, in parts of the tallest beside it, and a raised one no taller than the next. */
const TALL = 0.85;
const RAISED = 0.8;
/** White between a number and its unit, in parts of the digits' height, where there is a space. */
const SPACE = 0.42;

interface Stack {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface Cell {
  line: GreyLine;
  /** Where the picture lies on the page. */
  at: Box;
  /** The columns of ink, from the left. */
  stacks: Stack[];
}

/** The print of a cell, letter by letter: what stands over each other is one. */
function cellOf(page: GreyLine, box: Box): Cell | null {
  const cut = cutLine(page, [box[0] - 2, box[1], box[2] + 2, box[3]], false);
  if (!cut) return null;
  const { line } = cut;
  const stacks: Stack[] = [];
  for (const { x0, x1, y0, y1 } of shapesOf(line).filter((shape) => !isRule(shape, line)).sort((a, b) => a.x0 - b.x0)) {
    if (Math.max(x1 - x0, y1 - y0) < 3) continue;
    const last = stacks[stacks.length - 1];
    if (last && x0 < last.x1) stacks[stacks.length - 1] = around([last, { x0, x1, y0, y1 }]);
    else stacks.push({ x0, x1, y0, y1 });
  }
  return stacks.length >= 2 && stacks.length <= MOST_STACKS ? { line, at: cut.box, stacks } : null;
}

const around = (stacks: readonly Stack[]): Stack => ({
  x0: Math.min(...stacks.map((s) => s.x0)),
  x1: Math.max(...stacks.map((s) => s.x1)),
  y0: Math.min(...stacks.map((s) => s.y0)),
  y1: Math.max(...stacks.map((s) => s.y1)),
});

/** Part of a cell's print. */
interface Drawing {
  line: GreyLine;
  area: Stack;
}

/** Whether two drawings are the same letters: as large, and their ink in the same places, give or take a pixel. */
function alike(a: Drawing, b: Drawing): boolean {
  const [w, h] = [a.area.x1 - a.area.x0, a.area.y1 - a.area.y0];
  const [v, g] = [b.area.x1 - b.area.x0, b.area.y1 - b.area.y0];
  if (Math.abs(w - v) > Math.max(2, 0.12 * w) || Math.abs(h - g) > Math.max(2, 0.12 * h)) return false;
  const inked = ({ line, area }: Drawing, x: number, y: number) =>
    x >= 0 && y >= 0 && x < area.x1 - area.x0 && y < area.y1 - area.y0 && line.data[(area.y0 + y) * line.width + area.x0 + x]! < 128;
  let best = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      let [both, either] = [0, 0];
      for (let y = -1; y <= Math.max(h, g); y += 1) {
        for (let x = -1; x <= Math.max(w, v); x += 1) {
          const [one, other] = [inked(a, x, y), inked(b, x + dx, y + dy)];
          if (one && other) both += 1;
          if (one || other) either += 1;
        }
      }
      best = Math.max(best, either > 0 ? both / either : 0);
    }
  }
  return best >= SAME;
}

/** A number beside the unit of its column. */
export interface Measured {
  line: number;
  /** Which word of the line it is, where others stand beside it. */
  word?: number;
  unit: string;
  /** The number alone, and how many digits stand there. */
  number: Box;
  digits: number;
  /** The unit alone. */
  rest: Box;
  /** The small 2 or 3 over it, where one stands there. */
  power: Box | null;
  spaced: boolean;
  /** Whether a point or a comma stands among the digits. */
  signed: boolean;
  /** Read with the unit, the digits and the signs that stand there, only not surely: there its reading stands unless two others agree on another. */
  fits?: boolean;
}

const ARABIC = /[\u0621-\u064A]/;
const plain = (word: LineWord) => word.text.replace(/[\u200E\u200F]/g, '');
/** What a cell was read as: a number, a unit and a power. */
const LENGTH = /^(\d[\d.,]*)([\u0621-\u064A]{1,3}|[a-zA-Z]{1,2})([²³]?)$/;
/** How many pieces a unit is written in: in Arabic letters are joined, but for what follows one of these. */
const piecesOf = (unit: string) => (ARABIC.test(unit) ? unit.slice(0, -1).replace(/[^اأإآدذرزوء]/g, '').length + 1 : unit.length);

/** The print of a cell parted: its number, its unit and the small digit over it. */
interface Parts {
  number: Stack[];
  unit: Drawing;
  power: Stack | null;
}

/** `cell` as a number and a `unit` after it, which stands on the left in Arabic; `null` where its print is not so. */
function partsOf({ line, stacks: apart }: Cell, unit: string): Parts | null {
  const arabic = ARABIC.test(unit);
  const stacks: Stack[] = [];
  for (const stack of apart) {
    const last = stacks[stacks.length - 1];
    // A hair of white is left between «س» and «م» in Cairo.
    if (arabic && last && stack.x0 <= last.x1 + 1) stacks[stacks.length - 1] = around([last, stack]);
    else stacks.push(stack);
  }
  if (stacks.length < 2) return null;
  // From the unit's end on.
  const order = arabic ? stacks : [...stacks].reverse();
  const first = order[order.length - 1]!;
  const high = first.y1 - first.y0;
  const small = (s: Stack) => s.y1 - s.y0 <= RAISED * high && s.y1 - s.y0 >= 0.3 * high && s.y1 <= first.y0 + 0.75 * high;
  const power = order.length > 2 && small(order[0]!) ? order[0]! : null;
  const rest = power ? order.slice(1) : order;
  const count = piecesOf(unit);
  if (rest.length <= count) return null;
  return { number: rest.slice(count), unit: { line, area: around(rest.slice(0, count)) }, power };
}

/** The cells of `byLine` whose print ends in the unit of their column, and that were not read so, or with another count of digits. */
export function measuredCells(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Measured[] {
  const words = byLine.map((line, k): LineWord | null => (line.length > 2 || line.map(plain).join('').length > 12 ? null : { text: line.map(plain).join(''), box: boxes[k]!, confidence: Math.min(100, ...line.map((word) => word.confidence)), line: k }));
  /** The unit each was read with, if any. */
  const said = words.map((word) => word?.text.replace(/[^\u0621-\u064Aa-zA-Z]/g, '') ?? '');
  const names = [...new Set(said.filter((unit, k) => UNITS.has(unit) && /\d/.test(words[k]!.text)))];
  if (names.length === 0) return [];
  const cells = words.map((word, k) => (word ? cellOf(page, boxes[k]!) : null));
  const found = new Map<number, { of: number; votes: number; cell: Measured }>();
  for (const unit of names) {
    const parts = cells.map((cell) => cell && partsOf(cell, unit));
    const near = (a: number, b: number) => beside(words[a]!, words[b]!) && alike(parts[a]!.unit, parts[b]!.unit) && (parts[a]!.power === null) === (parts[b]!.power === null);
    const sure = parts.flatMap((part, k) => (part && said[k] === unit ? [k] : []));
    // The drawing most of them share: «2م» was read where «12كم» stands, and there the unit is another.
    const shared = sure.map((k) => ({ k, all: parts.flatMap((part, other) => (part && words[other] && near(k, other) ? [other] : [])) }));
    for (const { all } of shared.sort((a, b) => b.all.length - a.all.length)) {
      const votes = all.filter((k) => said[k] === unit).length;
      if (votes < LEAST_ALIKE) continue;
      // «١٢م»: the numbers are read by another model, which is not asked here.
      if (2 * all.filter((k) => /[٠-٩]/.test(words[k]?.text ?? '')).length > votes) continue;
      for (const k of all) {
        // «2km» ends in an m as well.
        if (said[k] !== unit && UNITS.has(said[k]!) && !ARABIC.test(unit) && said[k]!.endsWith(unit)) continue;
        const before = found.get(k);
        // The same drawing was read as «كم» and as «م»: most of its readings name it, and of as many the longer.
        if (before && (before.of > all.length || (before.of === all.length && (before.votes > votes || (before.votes === votes && before.cell.unit.length >= unit.length))))) continue;
        const cell = measured(cells[k]!, parts[k]!, k, unit);
        if (cell) found.set(k, { of: all.length, votes, cell });
      }
    }
  }
  return [...found.values()].flatMap(({ cell }) => unsure(words[cell.line]!, cell));
}

/** `cell` if it is to be read again: read as it is not, or not surely. */
const unsure = (word: LineWord, cell: Measured): Measured[] => (!readSo(plain(word), cell) ? [cell] : word.confidence < SURE_LENGTH ? [{ ...cell, fits: true }] : []);

/** Whether `text` has the unit of `cell`, and as many digits and signs as stand there. */
function readSo(text: string, cell: Measured): boolean {
  const [, figures, unit, power] = LENGTH.exec(text) ?? [];
  return unit === cell.unit && figures!.replace(/\D/g, '').length === cell.digits && /[.,]/.test(figures!) === cell.signed && Boolean(power) === (cell.power !== null);
}

/** «15م» was read as «18م» at less than this. */
const SURE_LENGTH = 94;

/** The lengths inside lines of words whose print has more or fewer digits than were read: «5م» came of «2.5م» (2027-01-01). */
export function measuredWords(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Measured[] {
  return byLine.flatMap((line, k) => (line.length < 3 ? [] : line.flatMap((word, at): Measured[] => {
    // Or the unit alone: «5م» came back as «م».
    const unit = plain(word).replace(/^\d[\d.,]*|[²³]$/g, '');
    if (!UNITS.has(unit)) return [];
    const [x0, , x1] = word.box;
    // As far as the words beside it: what was left out lies outside its own box.
    const left = Math.max(boxes[k]![0], ...line.filter((other) => other !== word && other.box[2] <= x0 + 2).map((other) => other.box[2]));
    const right = Math.min(boxes[k]![2], ...line.filter((other) => other !== word && other.box[0] >= x1 - 2).map((other) => other.box[0]));
    const cell = cellOf(page, [ARABIC.test(unit) ? x0 : left, boxes[k]![1], ARABIC.test(unit) ? right : x1, boxes[k]![3]]);
    const parts = cell && partsOf(cell, unit);
    if (!parts) return [];
    const found = measured(cell, { ...parts, number: together(parts.number) }, k, unit);
    return found ? unsure(word, found).map((one) => ({ ...one, word: at })) : [];
  })));
}

/** The pieces of a number, from its unit on, up to the first white as wide as a space. */
function together(number: readonly Stack[]): Stack[] {
  const high = Math.max(...number.map((s) => s.y1 - s.y0));
  const gap = (a: Stack, b: Stack) => Math.max(a.x0 - b.x1, b.x0 - a.x1);
  const end = number.findIndex((stack, k) => k > 0 && gap(number[k - 1]!, stack) > SPACE * high);
  return number.slice(0, end < 0 ? undefined : end);
}

/** White left at the outer end of a number that is cut out, in pixels. */
const PAD = 6;

/** Where the parts of a cell lie on the page; `null` where no number stands there. */
function measured({ at }: Cell, { number: pieces, unit, power }: Parts, line: number, name: string): Measured | null {
  const high = Math.max(...pieces.map((s) => s.y1 - s.y0));
  const digits = pieces.filter((s) => s.y1 - s.y0 >= TALL * high);
  // What lies outside them is a dot of the word beside it.
  const [from, to] = [Math.min(...digits.map((s) => s.x0)), Math.max(...digits.map((s) => s.x1))];
  const number = pieces.filter((s) => s.x0 >= from && s.x1 <= to);
  // Between the digits only a point or a comma.
  if (number.some((s) => !digits.includes(s) && (s.y1 - s.y0 > 0.45 * high || s.y0 < digits[0]!.y0 + 0.5 * high))) return null;
  const arabic = ARABIC.test(name);
  const [all, rest] = [around(number), unit.area];
  const gap = arabic ? all.x0 - rest.x1 : rest.x0 - all.x1;
  const room = Math.max(1, Math.min(PAD, Math.floor(gap / 2)));
  const onPage = (s: Stack, left: number, right: number): Box => [at[0] + s.x0 - left, at[1], at[0] + s.x1 + right, at[3]];
  return {
    line,
    unit: name,
    digits: digits.length,
    signed: digits.length < number.length,
    spaced: gap >= SPACE * high,
    number: onPage(all, arabic ? room : PAD, arabic ? PAD : room),
    rest: onPage(power ? around([rest, power]) : rest, 0, 0),
    power: power && [at[0] + power.x0 - 3, at[1] + power.y0 - 3, at[0] + power.x1 + 3, at[1] + power.y1 + 3],
  };
}

/** Read this surely, one reading of a number alone is enough; less surely, two that agree. */
const SURE = 90;
const FAIR = 50;
/** One reading this sure is taken, and told of. */
const TOLD = 80;

/**
 * Each of `cells` with its number as read alone, where that has the digits that
 * stand there; the others as they were. `small`: the readings of the powers,
 * one for each cell that has one. `unclear`: how many of them may be wrong.
 */
export function settleMeasured(page: GreyLine, byLine: readonly LineWord[][], cells: readonly Measured[], again: readonly (readonly LineWord[][])[], small: readonly string[]): { byLine: LineWord[][]; unclear: number } {
  const out = byLine.map((words) => [...words]);
  let unclear = 0;
  // All down a column it is the same power.
  const [twos, threes] = ['2', '3'].map((digit) => small.filter((text) => text === digit).length);
  const power = twos! > 2 * threes! ? '²' : threes! > 2 * twos! ? '³' : '';
  cells.forEach((cell, k) => {
    const { line, unit, number, rest, spaced } = cell;
    const figures = (word: LineWord) => word.text.replace(/\D/g, '');
    const read = again.flatMap((reading) => (reading[k]?.length === 1 && /^\d[\d.,]*$/.test(reading[k]![0]!.text) && figures(reading[k]![0]!).length === cell.digits && reading[k]![0]!.confidence >= FAIR ? reading[k]! : []));
    const agree = (one: LineWord) => read.filter((other) => figures(other) === figures(one)).length;
    const best = [...read].sort((a, b) => agree(b) - agree(a) || b.confidence - a.confidence)[0];
    const most = best !== undefined && agree(best) * 2 > read.length;
    const sure = most && (agree(best) >= 2 || best.confidence >= SURE);
    const off = cell.power !== null && !power;
    if (cell.fits && !off) {
      const word = out[line]!.map(plain).join('');
      const at = cell.word === undefined ? word : plain(byLine[line]![cell.word]!);
      if (!most || agree(best) < 2 || best.confidence < SURE || at.replace(/\D/g, '') === figures(best)) return;
      unclear += 1;
    } else if (!sure || off) unclear += 1;
    if (!most || (!sure && best.confidence < TOLD)) return;
    // Its point is checked against its print, as any other number's.
    const signed = withSigns(page, { text: best.text, box: number, confidence: best.confidence, line }, [...number]);
    if (signed.unclear) unclear += 1;
    const word = { confidence: best.confidence, line };
    const name = unit + (cell.power ? power : '');
    const at = cell.word ?? 0;
    const length = cell.word === undefined ? out[line]!.length : 1;
    const said: LineWord[] = spaced ? [{ ...word, text: signed.word.text, box: number }, { ...word, text: name, box: rest }] : [{ ...word, text: signed.word.text + name, box: [Math.min(number[0] + PAD, rest[0]), number[1], Math.max(number[2] - PAD, rest[2]), number[3]] }];
    // In a line of words only its own is put right, and it stays one: another of the line may come after.
    out[line]!.splice(at, length, ...(cell.word === undefined ? said : [{ ...said[0]!, text: signed.word.text + name }]));
  });
  return { byLine: out, unclear };
}
