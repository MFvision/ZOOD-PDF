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
const UNITS = new Set(['م', 'كم', 'كلم', 'سم', 'مم', 'ملم', 'كغ', 'كجم', 'كغم', 'جم', 'غ', 'طن', 'لتر', 'مل', 'm', 'km', 'cm', 'mm', 'kg', 'g', 'L', 'ml', 't']);
/** So many cells that end in the same drawing, and so many of them read with a unit there, make it the column's. */
const LEAST_ALIKE = 2;
/** Of the ink of two drawings laid on each other, this part or more is in both: then they are the same letters. */
const SAME = 0.72;
/** A cell of a length holds no more columns of ink than this. */
const MOST_STACKS = 11;
/** A digit is this tall or more, in parts of the tallest beside it, and a raised one no taller than the next. */
export const TALL = 0.85;
const RAISED = 0.8;
/** White between a number and its unit, in parts of the digits' height, where there is a space. */
export const SPACE = 0.42;

export interface Stack {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** The pieces it is made of, where there are several. */
  parts?: Stack[];
}

export interface Cell {
  line: GreyLine;
  /** Where the picture lies on the page. */
  at: Box;
  /** The columns of ink, from the left. */
  stacks: Stack[];
}

/** The print of a cell, letter by letter: what stands over each other is one. */
export function cellOf(page: GreyLine, box: Box, most = MOST_STACKS): Cell | null {
  const cut = cutLine(page, [box[0] - 2, box[1], box[2] + 2, box[3]], false);
  if (!cut) return null;
  const { line } = cut;
  const stacks: Stack[] = [];
  for (const { x0, x1, y0, y1 } of shapesOf(line).filter((shape) => !isRule(shape, line)).sort((a, b) => a.x0 - b.x0)) {
    if (Math.max(x1 - x0, y1 - y0) < 3) continue;
    const last = stacks[stacks.length - 1];
    if (last && x0 < last.x1) stacks[stacks.length - 1] = { ...around([last, { x0, x1, y0, y1 }]), parts: [...(last.parts ?? [last]), { x0, x1, y0, y1 }] };
    else stacks.push({ x0, x1, y0, y1 });
  }
  return stacks.length >= 2 && stacks.length <= most ? { line, at: cut.box, stacks } : null;
}

export const around = (stacks: readonly Stack[]): Stack => ({
  x0: Math.min(...stacks.map((s) => s.x0)),
  x1: Math.max(...stacks.map((s) => s.x1)),
  y0: Math.min(...stacks.map((s) => s.y0)),
  y1: Math.max(...stacks.map((s) => s.y1)),
});

/** Part of a cell's print. */
export interface Drawing {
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
  /** A minus or a point before its first digit (`edges.ts`). */
  before?: string;
  unit: string;
  /** The number alone, and how many digits stand there. */
  number: Box;
  /** The edges of its ink. */
  ink: Box;
  digits: number;
  /** The unit alone. */
  rest: Box;
  /** Its print, where it has still to be read (`looseCells`), and what that looks like. */
  print?: Drawing;
  looks?: string | null;
  /** Named by its looks alone: told of. */
  guessed?: boolean;
  /** The small 2 or 3 over it, where one stands there. */
  power: Box | null;
  spaced: boolean;
  /** Whether a point or a comma stands among the digits. */
  signed: boolean;
  /** For each digit, from the left, whether it is so thin that it can only be a 1. */
  thin?: boolean[];
  /** Read with the unit, the digits and the signs that stand there, only not surely: there its reading stands unless two others agree on another. */
  fits?: boolean;
  /** The signs of a number in Arabic digits, from the left. */
  signs?: readonly Stack[];
}

const ARABIC = /[\u0621-\u064A]/;
export const plain = (word: LineWord) => word.text.replace(/[\u200E\u200F]/g, '');
/** What a cell was read as: a number, a unit and a power. */
const LENGTH = /^(\d[\d.,]*)([\u0621-\u064A]{1,3}|[a-zA-Z]{1,2})([²³]?)$/;
/** How many pieces a unit is written in: in Arabic letters are joined, but for what follows one of these. */
const piecesOf = (unit: string) => (ARABIC.test(unit) ? unit.slice(0, -1).replace(/[^اأإآدذرزوء]/g, '').length + 1 : unit.length);

/** The print of a cell parted: its number, its unit and the small digit over it. */
export interface Parts {
  number: Stack[];
  unit: Drawing;
  power: Stack | null;
}

/** `cell` as a number and a `unit` after it, which stands on the left in Arabic; `null` where its print is not so. */
function partsOf({ line, stacks: apart }: Cell, unit: string): Parts | null {
  const arabic = ARABIC.test(unit);
  const stacks: Stack[] = [];
  const tallest = Math.max(0, ...apart.slice(1).map((s) => s.y1 - s.y0));
  for (const stack of apart) {
    const last = stacks[stacks.length - 1];
    // A hair of white is left between «س» and «م» in Cairo. So near a 4 stands as well, which is tall: «40كم» stayed «0م».
    if (arabic && last && stack.x0 <= last.x1 + 1 && stack.y1 - stack.y0 < TALL * tallest) stacks[stacks.length - 1] = around([last, stack]);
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

/** In parts of the digits' height: «م» is narrower than the first, «كم» no wider than the second, and its stroke stands over this part of it or more from the left. */
const METRE = 0.95;
const KILOMETRE = 2;
const KAF = 0.7;
const KM = /^(\d[\d.,]*)(كم|[مغع])([²³]?)$/;

/** The units told from each other by a «ك», whose stroke is as tall as a digit, and by a dot over the last letter. */
const FAMILY = new Set(['م', 'كم', 'غ', 'كغ', 'ع', 'كع']);

/** Which of them stands beside `number`; `null` where the print is none of theirs, or a digit may touch it. */
export function familyOf({ number, unit: { line, area } }: Parts): string | null {
  const high = Math.max(...number.map((s) => s.y1 - s.y0));
  const digits = number.filter((s) => s.y1 - s.y0 >= TALL * high);
  const { x0, x1, y0, y1 } = area;
  const [wide, width] = [(x1 - x0) / high, x1 - x0];
  // A speck of the letters' own ink is none: the dot stands alone, over the half of them, on the left.
  const dotted = shapesOf(line).some((s) => s.x0 >= x0 && s.x1 <= x0 + 0.75 * width && s.y0 >= y0 && s.y1 <= y0 + 0.5 * (y1 - y0) && Math.max(s.x1 - s.x0, s.y1 - s.y0) <= 0.3 * high && Math.max(s.x1 - s.x0, s.y1 - s.y0) >= 3);
  if (wide < METRE) return dotted ? 'غ' : 'م';
  if (wide > KILOMETRE) return null;
  const top = Math.min(...digits.map((s) => s.y0)) + 0.2 * high;
  let reach = 0;
  for (let y = y0; y < top; y += 1) for (let x = x0; x < x1; x += 1) if (line.data[y * line.width + x]! < 128) reach = Math.max(reach, x + 1 - x0);
  return reach < KAF * width ? null : dotted ? 'كغ' : 'كم';
}

/** "250g", "15L" and "100m²" where they were read as 2509, «15ا» and "100m?" (2027-01-01); `null` for anything else. */
function latinUnit(page: GreyLine, box: Box, text: string): string | null {
  const [, figures, end] = /^(\d[\d.,]*)(9|ا|[mم]\?)$/.exec(text) ?? [];
  const cell = figures ? cellOf(page, box) : null;
  const last = cell?.stacks[cell.stacks.length - 1];
  if (!cell || !last || cell.stacks.length < 3) return null;
  const [first, second] = cell.stacks;
  const high = first!.y1 - first!.y0;
  const tall = last.y1 - last.y0;
  if (end!.endsWith('?')) return tall <= RAISED * high && last.y1 <= first!.y0 + 0.75 * high ? `${figures}${end![0]}²` : null;
  // An L is as wide as a digit: «ا» is one stroke, and stands on the left.
  if (end === 'ا') return last.x1 - last.x0 >= 0.4 * high && tall >= TALL * high ? `${figures}L` : null;
  // A g hangs under the digits and is lower than they are. All of them are as tall: in old faces a 9 hangs as well, and so do others.
  const level = Math.abs(second!.y0 - first!.y0) <= LEVEL * high && Math.abs(second!.y1 - first!.y1) <= LEVEL * high;
  return figures!.replace(/\D/g, '').length >= 2 && level && last.y1 >= first!.y1 + HANGS * high && last.y0 >= first!.y0 + HANGS * high ? `${figures}g` : null;
}

/**
 * The lengths with the unit their print has. On a Mac all twelve «كم» of a
 * table came back as «م», twelve kilometres as twelve metres (2027-01-01): the
 * stroke of a «ك» is as tall as a digit, and «م» is small in every face.
 * `changed`: how many were letters no unit has; `unclear`: how many have a print that is not their unit's.
 */
export function printedUnits(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): { byLine: LineWord[][]; changed: number; unclear: number } {
  let [changed, unclear] = [0, 0];
  const known = byLine.flatMap((line) => (line.length === 1 && UNITS.has(LENGTH.exec(plain(line[0]!))?.[2] ?? '') ? [line[0]!] : []));
  const out = byLine.map((line, k) => line.map((word) => {
    // No unit but «كغ» ends so: «7كغ» was «7ذع», and nobody was told.
    const [, weight] = /^(\d[\d.,]*)[كذدگ][غع]$/.exec(plain(word)) ?? [];
    if (weight && !plain(word).endsWith('كغ')) {
      changed += 1;
      return { ...word, text: `${weight}كغ` };
    }
    const latin = line.length === 1 ? latinUnit(page, boxes[k]!, plain(word)) : null;
    if (latin) {
      changed += 1;
      return { ...word, text: latin };
    }
    const [, figures, end, power] = KM.exec(plain(word)) ?? [];
    const letter = end === 'ع' ? 'غ' : end;
    if (!figures) {
      // «7ذطغ» among lengths is one that was not read. «12أ» is a flat.
      if (line.length === 1 && /^\d[\d.,]*[\u0621-\u064A]{2,5}$/.test(plain(word)) && !UNITS.has(plain(word).replace(/^[\d.,]+/, '')) && known.filter((other) => beside(other, word)).length >= LEAST_ALIKE) unclear += 1;
      return word;
    }
    const cell = line.length === 1 ? cellOf(page, boxes[k]!) : wordCell(page, boxes[k]!, line, word, 'م');
    const parts = cell && partsOf(cell, 'م');
    if (!parts) return word;
    const high = Math.max(...parts.number.map((s) => s.y1 - s.y0));
    const digits = parts.number.filter((s) => s.y1 - s.y0 >= TALL * high);
    const wide = (parts.unit.area.x1 - parts.unit.area.x0) / high;
    if (wide < METRE) return word;
    const family = familyOf(parts);
    if (letter === 'كم') {
      // «250كم» was made of «250كغ», not surely, and the dot of its «غ» is there.
      if (family !== 'كغ' || word.confidence >= TOLD) return word;
      changed += 1;
      return { ...word, text: `${figures}كغ${power}` };
    }
    // A digit that touches the unit makes it wide as well: then one is missing beside it.
    if (wide > KILOMETRE || digits.length !== figures.replace(/\D/g, '').length) {
      unclear += 1;
      return { ...word, text: `${figures}${letter!}${power}` };
    }
    if (family) return { ...word, text: `${figures}${letter === 'غ' ? 'كغ' : family}${power}` };
    unclear += 1;
    return word;
  }));
  return { byLine: out, changed, unclear };
}

/** The cells of `byLine` whose print ends in the unit of their column, and that were not read so, or with another count of digits. */
export function measuredCells(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Measured[] {
  const words = byLine.map((line, k): LineWord | null => (line.length > 2 || line.map(plain).join('').length > 12 ? null : { text: line.map(plain).join(''), box: boxes[k]!, confidence: Math.min(100, ...line.map((word) => word.confidence)), line: k }));
  /** The unit each was read with, if any. */
  const said = words.map((word) => word?.text.replace(/[^\u0621-\u064Aa-zA-Z]/g, '') ?? '');
  const names = [...new Set(said.filter((unit, k) => UNITS.has(unit) && /\d/.test(words[k]!.text)))];
  if (names.length === 0) return [];
  const cells = words.map((word, k) => (word ? cellOf(page, boxes[k]!) : null));
  const found = new Map<number, { votes: number; cell: Measured }>();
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
      // «كغ» came back as «كم» in most cells of a column: its dot tells.
      const prints = FAMILY.has(unit) ? all.map((k) => familyOf(parts[k]!)) : [];
      const name = [...FAMILY].find((one) => 2 * prints.filter((print) => print === one).length > prints.length) ?? unit;
      for (const k of all) {
        // «2km» ends in an m as well.
        if (said[k] !== unit && UNITS.has(said[k]!) && !ARABIC.test(unit) && said[k]!.endsWith(unit)) continue;
        const before = found.get(k);
        // The same drawing was read as «كم» and as «م»: most of its readings name it, and of as many the longer. «40كم» stayed «0م» where it was alike to one cell more.
        if (before && (before.votes > votes || (before.votes === votes && before.cell.unit.length >= name.length))) continue;
        const cell = measured(cells[k]!, parts[k]!, k, name);
        if (cell) found.set(k, { votes, cell });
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

/** A digit stands on the same foot as the next and is as tall, give or take this part of its height; an Arabic unit hangs under it by more. */
const LEVEL = 0.12;
export const HANGS = 0.15;

/**
 * The cells that hold a number and something after it that hangs under it on
 * the left, as every Arabic unit does, and were not read so: «12طن» was «2طن»
 * and «250غ» "£250". Their unit is not known yet (`withUnits`).
 */
export function looseCells(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][], taken: readonly Measured[]): Measured[] {
  const found = byLine.map((line, k): Measured | null => {
    const text = line.map(plain).join('');
    if (line.length === 0 || line.length > 2 || text.length > 10 || /[٠-٩]/.test(text) || taken.some((cell) => cell.line === k && cell.word === undefined)) return null;
    const cell = cellOf(page, boxes[k]!);
    const last = cell?.stacks[cell.stacks.length - 1];
    if (!cell || !last) return null;
    const high = last.y1 - last.y0;
    const digit = (s: Stack) => Math.abs(s.y1 - last.y1) <= LEVEL * high && Math.abs(s.y0 - last.y0) <= LEVEL * high && s.x1 - s.x0 <= 0.85 * high;
    const point = (s: Stack) => s.y1 - s.y0 <= 0.45 * high && s.y0 >= last.y0 + 0.5 * high;
    const order = [...cell.stacks].reverse();
    const count = order.findIndex((s) => !digit(s) && !point(s));
    if (count < 1) return null;
    const after = order.slice(count);
    // The small 2 of «م²» stands over its left end.
    const end = after[after.length - 1]!;
    const power = after.length > 1 && end.y1 - end.y0 <= RAISED * high && end.y1 - end.y0 >= 0.3 * high && end.y1 <= last.y0 + 0.75 * high ? end : null;
    const area = around(power ? after.slice(0, -1) : after);
    if (after.length > (power ? 3 : 2) || !digit(order[count - 1]!) || area.y1 < last.y1 + HANGS * high || area.x1 - area.x0 < 0.5 * high) return null;
    const parts: Parts = { number: order.slice(0, count), unit: { line: cell.line, area }, power };
    const loose = measured(cell, parts, k, 'م');
    const [, figures, unit, raised] = LENGTH.exec(text) ?? [];
    return !loose || (UNITS.has(unit ?? '') && figures!.replace(/\D/g, '').length === loose.digits && /[.,]/.test(figures!) === loose.signed && Boolean(raised) === (power !== null)) ? null : { ...loose, unit: '', print: parts.unit, looks: familyOf(parts) };
  });
  const cellWord = (k: number): LineWord => ({ ...byLine[k]![0]!, box: boxes[k]! });
  const says = (k: number) => /\d/.test(byLine[k]!.map(plain).join(''));
  // One that was read as letters alone, «plos» for «5ملم», counts among others that have a digit.
  return found.flatMap((cell, k) => (cell && (says(k) || found.filter((other, n) => other && n !== k && says(n) && beside(cellWord(n), cellWord(k))).length >= LEAST_ALIKE) ? [cell] : []));
}

/** What the model makes of a unit that stands alone: «علم» of «ملم», «تسم» of «سم», «ملثر» of «لتر», «كع» of «كغ». */
const MISREAD: readonly (readonly [RegExp, string])[] = [[/[عمل]لم$/, 'ملم'], [/س[من]$/, 'سم'], [/ط[نل]$/, 'طن'], [/^.?ل[تثنذآيب]ر$|^تر$|^حبر$/, 'لتر'], [/^[كذدگ][غع]$/, 'كغ'], [/^ع$/, 'غ']];

/** The unit a reading of one alone says, as it stands or as the model misreads it; '' for anything else. */
export function unitRead(text: string): string {
  const letters = text.replace(/[^\u0621-\u064A]/g, '');
  return UNITS.has(letters) ? letters : (MISREAD.find(([like]) => like.test(letters))?.[1] ?? '');
}

/** `cells` with the unit two readings of it alone agree on, or one is sure of; the others by what they look like, or are left out. */
export function withUnits(cells: readonly Measured[], again: readonly (readonly LineWord[][])[]): Measured[] {
  const named = cells.map((cell, k): Measured => {
    const words = again.flatMap((reading) => (reading[k]?.length === 1 ? reading[k]! : []));
    const read = words.flatMap((word) => {
      const unit = unitRead(plain(word));
      return UNITS.has(unit) ? [{ unit, sure: word.confidence }] : [];
    });
    // «م» is small in every face, and so is much else.
    const looks = cell.looks && cell.looks !== 'م' ? cell.looks : null;
    const best = read.find((one) => read.filter((other) => other.unit === one.unit).length >= 2) ?? read.find((one) => one.sure >= TOLD);
    if (best) return { ...cell, unit: looks && FAMILY.has(best.unit) ? looks : best.unit };
    // Less surely: three letters as they are written; or its looks, where a reading has the first letter: «لتر» is as tall as «كغ», and has dots.
    const whole = read.find((one) => one.unit.length >= 3)?.unit;
    const begins = looks !== null && words.some((word) => /^[كغع]/.test(plain(word)) && (plain(word)[0] === 'ك') === (looks[0] === 'ك'));
    return { ...cell, unit: whole ?? (begins ? looks : ''), guessed: true };
  });
  // «لتر» came back as «حبر» in one cell and as it stands in the next: the same drawing is the same unit.
  return named.flatMap((cell) => {
    const same = cell.unit ? cell : named.find((other) => other.unit && other.print && cell.print && alike(other.print, cell.print));
    return same ? [{ ...cell, unit: same.unit, guessed: same.guessed ?? false }] : [];
  });
}

/** The lengths inside lines of words whose print has more or fewer digits than were read: «5م» came of «2.5م» (2027-01-01). */
export function measuredWords(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Measured[] {
  return byLine.flatMap((line, k) => (line.length < 3 ? [] : line.flatMap((word, at): Measured[] => {
    // Or the unit alone: «5م» came back as «م».
    const unit = plain(word).replace(/^\d[\d.,]*|[²³]$/g, '');
    if (!UNITS.has(unit)) return [];
    const cell = wordCell(page, boxes[k]!, line, word, unit);
    const parts = cell && partsOf(cell, unit);
    if (!parts) return [];
    const found = measured(cell, { ...parts, number: together(parts.number) }, k, unit);
    return found ? unsure(word, found).map((one) => ({ ...one, word: at })) : [];
  })));
}

/** The print of `word`, a length inside `line`, as far as the words beside it: what was left out lies outside its own box. */
export function wordCell(page: GreyLine, box: Box, line: readonly LineWord[], word: LineWord, unit: string): Cell | null {
  const [x0, , x1] = word.box;
  const arabic = ARABIC.test(unit);
  const left = Math.max(box[0], ...line.filter((other) => other !== word && other.box[2] <= x0 + 2).map((other) => other.box[2]));
  const right = Math.min(box[2], ...line.filter((other) => other !== word && other.box[0] >= x1 - 2).map((other) => other.box[0]));
  // The unit alone: its number may stand a space away.
  if (!/\d/.test(word.text)) return cellOf(page, [arabic ? x0 : left, box[1], arabic ? right : x1, box[3]]);
  const cell = cellOf(page, [left, box[1], right, box[3]]);
  if (!cell) return null;
  // The box of «2.5م» began at its 2, and the 2 was taken for the unit: all that stands together is its print.
  const high = Math.max(...cell.stacks.map((s) => s.y1 - s.y0));
  // What the cut left of the words beside it: a hair of «من» was taken for the unit.
  const hair = (s: Stack) => s.x1 - s.x0 < 0.3 * high && (cell.at[0] + s.x0 <= left + 3 || cell.at[0] + s.x1 >= right - 3) && (s.x1 + cell.at[0] <= x0 || s.x0 + cell.at[0] >= x1);
  const groups = cell.stacks.filter((s) => !hair(s)).reduce<Stack[][]>((out, stack) => {
    const last = out[out.length - 1];
    if (last && stack.x0 - last[last.length - 1]!.x1 <= SPACE * high) last.push(stack);
    else out.push([stack]);
    return out;
  }, []);
  const middle = (x0 + x1) / 2 - cell.at[0];
  const own = groups.find((group) => group[0]!.x0 <= middle && group[group.length - 1]!.x1 >= middle);
  return own && own.length >= 2 ? { ...cell, stacks: own } : null;
}

/** The pieces of a number, from its unit on, up to the first white as wide as a space. */
function together(number: readonly Stack[]): Stack[] {
  const high = Math.max(...number.map((s) => s.y1 - s.y0));
  const gap = (a: Stack, b: Stack) => Math.max(a.x0 - b.x1, b.x0 - a.x1);
  const end = number.findIndex((stack, k) => k > 0 && gap(number[k - 1]!, stack) > SPACE * high);
  return number.slice(0, end < 0 ? undefined : end);
}

/** A 1 is narrower than this in parts of its height, and any other digit wider. */
const THIN = 0.45;
export const thinOf = (digits: readonly { x0: number; x1: number }[], high: number): boolean[] => [...digits].sort((a, b) => a.x0 - b.x0).map((s) => s.x1 - s.x0 < THIN * high);

/**
 * What was read of the number, with a 1 at each thin digit: "5" where 15
 * stands, its 1 close to the unit, and 17 where 11 does. `null` where that
 * does not tell the others.
 */
function withThinOnes(text: string, { digits, thin }: Measured): string | null {
  const figures = text.replace(/\D/g, '');
  if (!thin?.some(Boolean)) return figures.length === digits ? text : null;
  if (figures.length === digits) {
    let k = -1;
    return text.replace(/\d/g, (digit) => ((k += 1), thin[k] ? '1' : digit));
  }
  const wide = [...figures.replace(/1/g, '')];
  if (figures.length > digits || wide.length !== thin.filter((one) => !one).length) return null;
  return thin.map((one) => (one ? '1' : wide.shift()!)).join('');
}

/**
 * A page where each number of `cells` stands alone, white all around it, and
 * where it lies there. Cut out of the page itself «15كم» gave a 5: its 1 stands
 * a pixel from the «ك», and a cut wide enough for the one had some of the other.
 */
export function numbersAlone(page: GreyLine, cells: readonly Measured[]): { page: GreyLine; boxes: Box[] } {
  const alone: GreyLine = { ...page, data: page.data.slice() };
  const boxes = cells.map(({ ink, number }): Box => {
    const [x0, y0, x1, y1] = [Math.max(0, Math.floor(ink[0]) - PAD), Math.max(0, Math.floor(number[1]) - 2), Math.min(page.width, Math.ceil(ink[2]) + PAD), Math.min(page.height, Math.ceil(number[3]) + 2)];
    // As far as the widest cut of it goes.
    const [from, to] = [Math.max(0, x0 - 2 * PAD), Math.min(page.width, x1 + 2 * PAD)];
    const [left, top, right, bottom] = [Math.floor(ink[0]), Math.floor(ink[1]) - 1, Math.ceil(ink[2]), Math.ceil(ink[3]) + 1];
    const seen: number[] = [];
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) seen.push(page.data[y * page.width + x]!);
    const paper = seen.sort((a, b) => a - b)[Math.floor(0.8 * seen.length)] ?? 255;
    for (let y = y0; y < y1; y += 1) {
      if (y < top || y >= bottom) alone.data.fill(paper, y * page.width + from, y * page.width + to);
      else {
        alone.data.fill(paper, y * page.width + from, y * page.width + Math.max(from, left));
        alone.data.fill(paper, y * page.width + Math.min(to, right), y * page.width + to);
      }
    }
    return [x0, number[1], x1, number[3]];
  });
  return { page: alone, boxes };
}

/** White left at the outer end of a number that is cut out, in pixels. */
export const PAD = 6;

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
    thin: thinOf(digits, high),
    signed: digits.length < number.length,
    spaced: gap >= SPACE * high,
    ink: [at[0] + all.x0, at[1] + all.y0, at[0] + all.x1, at[1] + all.y1],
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
    // Each against its print, as any other number: its point, and the 1 that is missing where «11» came as one.
    const print = (word: LineWord) => withSigns(page, { text: word.text, box: number, confidence: word.confidence, line }, [...number]);
    // What nobody read as it is written is told of.
    const [made, asRead] = [new Set<string>(), new Set<string>()];
    const read = again.flatMap((reading) => {
      const [word, more] = reading[k] ?? [];
      if (!word || more || !/^\d[\d.,]*$/.test(word.text) || word.confidence < FAIR) return [];
      const seen = print(word).word;
      const whole = withThinOnes(seen.text, cell);
      if (whole === null) return [];
      if (figures({ ...seen, text: whole }) !== figures(seen)) made.add(whole.replace(/\D/g, ''));
      else asRead.add(figures(seen));
      return [{ ...seen, text: whole }];
    });
    const agree = (one: LineWord) => read.filter((other) => figures(other) === figures(one)).length;
    const best = [...read].sort((a, b) => agree(b) - agree(a) || b.confidence - a.confidence)[0];
    const others = best ? read.filter((other) => figures(other) !== figures(best)) : [];
    const clear = best !== undefined && agree(best) * 2 > read.length;
    // One that is sure stands against others that are not, and is told of: 2.5 at 91, 2.8 at 66 and 2.3 at 50.
    const most = clear || (best !== undefined && best.confidence >= SURE && others.every((other) => other.confidence < TOLD));
    const sure = clear && !(made.has(figures(best)) && !asRead.has(figures(best))) && (agree(best) >= 2 || best.confidence >= SURE) && others.every((other) => other.confidence < TOLD);
    const off = cell.power !== null && !power;
    if (cell.guessed) unclear += 1;
    if (cell.fits && !off) {
      const word = out[line]!.map(plain).join('');
      const at = cell.word === undefined ? word : plain(byLine[line]![cell.word]!);
      if (!most || agree(best) < 2 || best.confidence < SURE || at.replace(/\D/g, '') === figures(best)) return;
      unclear += 1;
    } else if (!sure || off) unclear += 1;
    if (!most || (!sure && best.confidence < TOLD)) return;
    const signed = print(best);
    if (signed.unclear) unclear += 1;
    const word = { confidence: best.confidence, line };
    const name = unit + (cell.power ? power : '');
    const told = (cell.before ?? '') + signed.word.text + name;
    const at = cell.word ?? 0;
    const said: LineWord[] = spaced ? [{ ...word, text: signed.word.text, box: number }, { ...word, text: name, box: rest }] : [{ ...word, text: told, box: [Math.min(number[0] + PAD, rest[0]), number[1], Math.max(number[2] - PAD, rest[2]), number[3]] }];
    // In a line of words only its own is put right, and it stays one: another of the line may come after.
    if (cell.word !== undefined) {
      // Its own box, where that is as wide but for a hair: up to the edge of its ink «الإنجاز 75%» lost its space.
      const [own, now] = [byLine[line]![cell.word]!.box, said[0]!.box];
      const hair = 0.3 * (cell.ink[3] - cell.ink[1]);
      const left = Math.min(now[0], rest[0]) < own[0] - hair ? Math.min(now[0], rest[0]) : own[0];
      const right = Math.max(now[2], rest[2]) > own[2] + hair ? Math.max(now[2], rest[2]) : own[2];
      out[line]!.splice(at, 1, { ...word, text: told, box: [left, own[1], right, own[3]] });
      return;
    }
    out[line]!.splice(at, out[line]!.length, ...said);
  });
  return { byLine: out, unclear };
}
