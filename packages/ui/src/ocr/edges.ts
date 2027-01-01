import { beside } from './codes';
import { cutLine } from './lines';
import type { Box, GreyLine, LineWord } from './lines';
import { isRule, shapesOf, withoutBrackets } from './signs';
import type { Shape } from './signs';
import { PAD, TALL, plain, thinOf } from './units';
import type { Measured } from './units';

/**
 * What stands at the edge of a number: a percent sign, a minus, a point.
 *
 * Tesseract makes digits of a percent sign, "15%" came back as 1596 and "1%"
 * as 17, and leaves out a minus and a first point: -7 was saved as 7 and .5 as
 * 5 (2027-01-01). Each has a print nothing else has beside a number, so they
 * are looked for there and the digits between them are read by themselves.
 */

/** These are parts of the digits' height. Between a number and its sign is less white than this. */
const NEAR = 0.4;
/** «15 %» has a space in it. */
const SPACED = 0.9;
const DASH_WIDE = [0.18, 0.8] as const;
const DASH_THIN = 0.2;
const DOT = [0.08, 0.3] as const;
const RING = [0.3, 0.68] as const;
/** Numbers above and under a lone dash, so that it is one, and no dirt. */
const LEAST_NUMBERS = 3;
/** So sure a number is that is read again only for what stands at its edge. */
const SURE = 94;

const tall = (s: Shape) => s.y1 - s.y0;
const wide = (s: Shape) => s.x1 - s.x0;

interface Edges {
  before: string;
  after: string;
  /** The pieces between them. */
  number: Shape[];
  /** From where to where all of it stands. */
  all: readonly [number, number];
}

/** The signs at the edges of the number in `shapes`, from the left; `null` where there is none, or something else stands there. */
function edgesOf(all: readonly Shape[]): Edges | null {
  // «(15%)» and «(-7)» stand in brackets, both of them or none.
  const inner = withoutBrackets(all);
  const bracketed = inner.opens && inner.closes;
  const shapes = bracketed ? inner.shapes : all;
  const high = Math.max(0, ...shapes.map(tall));
  const near = (a: Shape | undefined, b: Shape | undefined, most = NEAR) => a !== undefined && b !== undefined && b.x0 - a.x1 <= most * high;
  const ring = (s: Shape | undefined, top: boolean, stroke: Shape) =>
    s !== undefined && tall(s) >= RING[0] * high && tall(s) <= RING[1] * high && wide(s) <= 0.8 * high && (top ? Math.abs(s.y0 - stroke.y0) : Math.abs(s.y1 - stroke.y1)) <= 0.15 * high;
  /** Whether a percent sign begins at `k`: a ring above, a stroke, a ring below. */
  const percent = (k: number) => {
    const stroke = shapes[k + 1];
    return stroke !== undefined && stroke.leans && tall(stroke) >= TALL * high && ring(shapes[k], true, stroke) && ring(shapes[k + 2], false, stroke);
  };
  let [from, to] = [0, shapes.length];
  let [before, after] = ['', ''];
  if (to >= 4 && percent(to - 3) && near(shapes[to - 4], shapes[to - 3], SPACED)) [to, after] = [to - 3, '%'];
  else if (to >= 4 && percent(0) && near(shapes[2], shapes[3], SPACED)) [from, before] = [3, '%'];
  const digit = shapes.slice(from, to).find((s) => tall(s) >= TALL * high && !s.leans);
  if (!digit) return null;
  const dash = (s: Shape | undefined) => s !== undefined && wide(s) >= DASH_WIDE[0] * high && wide(s) <= DASH_WIDE[1] * high && tall(s) <= DASH_THIN * high && wide(s) >= 1.5 * tall(s) && s.y0 > digit.y0 + 0.3 * high && s.y1 < digit.y1 - 0.2 * high;
  const dot = (s: Shape | undefined) => s !== undefined && Math.max(wide(s), tall(s)) <= DOT[1] * high && Math.max(wide(s), tall(s)) >= DOT[0] * high && Math.abs(s.y1 - digit.y1) <= 0.12 * high;
  if (dash(shapes[from]) && near(shapes[from], shapes[from + 1]) && from + 1 < to) [from, before] = [from + 1, `${before}-`];
  else if (!after && dash(shapes[to - 1]) && near(shapes[to - 2], shapes[to - 1]) && to - 1 > from) [to, after] = [to - 1, '-'];
  if (dot(shapes[from]) && near(shapes[from], shapes[from + 1]) && from + 1 < to) [from, before] = [from + 1, `${before}.`];
  if (!before && !after) return null;
  return { before: bracketed ? `(${before}` : before, after: bracketed ? `${after})` : after, number: shapes.slice(from, to), all: [Math.min(...all.map((s) => s.x0)), Math.max(...all.map((s) => s.x1))] };
}

const ARABIC = /[\u0621-\u064A]{2}/;
/** A number in a column of them, as it may have been read. */
const NUMBER = /^[-(%.]*\d[\d.,]*[)%-]*$/;
/** What a number with such signs was read as. */
const EDGED = /^(\(?%?-?\.?)(\d[\d.,]*)([%-]?\)?)$/;

/** The number between its signs, where nothing but digits, points and commas stands there. */
function edged(at: Box, { before, after, number, all }: Edges, line: number): Measured | null {
  const high = Math.max(...number.map(tall));
  const digits = number.filter((s) => tall(s) >= TALL * high && !s.leans);
  if (digits.length === 0 || number.some((s) => !digits.includes(s) && (s.leans || tall(s) > 0.45 * high || s.y0 < digits[0]!.y0 + 0.5 * high))) return null;
  const [x0, x1] = [Math.min(...number.map((s) => s.x0)), Math.max(...number.map((s) => s.x1))];
  // No more than a hair of a sign beside it.
  const box: Box = [at[0] + x0 - (before ? 1 : PAD), at[1], at[0] + x1 + (after ? 1 : PAD), at[3]];
  return { line, before, unit: after, digits: digits.length, signed: digits.length < number.length, number: box, ink: [at[0] + x0, at[1] + Math.min(...number.map((s) => s.y0)), at[0] + x1, at[1] + Math.max(...number.map((s) => s.y1))], thin: thinOf(digits, high), rest: [at[0] + all[0], at[1], at[0] + all[1], at[3]], power: null, spaced: false };
}

/** The pieces of print in `box`, from the left. */
function printOf(page: GreyLine, box: Box): { at: Box; shapes: Shape[] } | null {
  const cut = cutLine(page, box, false);
  if (!cut) return null;
  const shapes = shapesOf(cut.line).filter((s) => !isRule(s, cut.line) && Math.max(wide(s), tall(s)) >= 2).sort((a, b) => a.x0 - b.x0);
  return shapes.length > 0 && shapes.length <= 40 ? { at: cut.box, shapes } : null;
}

/** `cell`, unless `word` was read surely with all that stands there. */
function unlessRead(word: LineWord, cell: Measured): Measured[] {
  const [, before, figures, after] = EDGED.exec(plain(word)) ?? [];
  const fits = figures !== undefined && before === cell.before && after === cell.unit && figures.replace(/\D/g, '').length === cell.digits && /[.,]/.test(figures) === cell.signed;
  return !fits ? [cell] : word.confidence < SURE ? [{ ...cell, fits }] : [];
}

/** The numbers with a percent sign, a minus or a first point, alone in a cell, and the percents inside a line, that were not surely read with them. */
export function edgedNumbers(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Measured[] {
  const numbers = byLine.flatMap((line) => (line.length === 1 && NUMBER.test(plain(line[0]!)) ? [line[0]!] : []));
  return byLine.flatMap((line, k): Measured[] => {
    const box = boxes[k]!;
    const text = line.map(plain).join('');
    if (line.length <= 2 && text.length <= 14) {
      // Letters beside the digits are another matter, and so are the digits of the other model. A bracket is none: «)3» came of -3.
      if (/[\u0621-\u064A\u0660-\u0669\u06F0-\u06F9]/.test(text)) return [];
      const cellWord: LineWord = { text, box, confidence: line.length > 0 ? Math.min(...line.map((word) => word.confidence)) : 0, line: k };
      // «.5» came back as nothing at all: among numbers it is looked at too.
      if (!/\d/.test(text) && numbers.filter((other) => beside(other, cellWord)).length < LEAST_NUMBERS) return [];
      const print = printOf(page, [box[0] - 2, box[1], box[2] + 2, box[3]]);
      const edges = print && edgesOf(print.shapes);
      const cell = edges && edged(print.at, edges, k);
      return cell ? unlessRead(cellWord, cell) : [];
    }
    return line.flatMap((word, at) => {
      if (!/^[(%]?\d[\d.,]*[%7]?\)?$/.test(plain(word))) return [];
      const [x0, , x1] = word.box;
      const left = Math.max(box[0], ...line.filter((other) => other !== word && other.box[2] <= x0 + 2).map((other) => other.box[2]));
      const right = Math.min(box[2], ...line.filter((other) => other !== word && other.box[0] >= x1 - 2).map((other) => other.box[0]));
      const print = printOf(page, [left, box[1], right, box[3]]);
      if (!print) return [];
      // The pieces the word stands on, and those as near to them as the signs of one number are.
      const high = Math.max(...print.shapes.map(tall));
      const middle = (x0 + x1) / 2 - print.at[0];
      const groups = print.shapes.reduce<Shape[][]>((out, s) => {
        const last = out[out.length - 1];
        if (last && s.x0 - Math.max(...last.map((one) => one.x1)) <= NEAR * high) last.push(s);
        else out.push([s]);
        return out;
      }, []);
      const own = groups.find((group) => group[0]!.x0 <= middle && Math.max(...group.map((s) => s.x1)) >= middle);
      const edges = own && edgesOf(own);
      if (!edges || !(edges.before + edges.after).includes('%') || /[-.]/.test(edges.before)) return [];
      const cell = edged(print.at, edges, k);
      // Among Arabic words the sign of «15%» is printed on the left, and is still written after it.
      const turned = cell && ARABIC.test(line.map(plain).join('')) ? { ...cell, before: edges.before.replace('%', ''), unit: edges.after.includes('%') ? edges.after : `%${edges.after}` } : cell;
      return turned ? unlessRead(word, turned).map((one) => ({ ...one, word: at })) : [];
    });
  });
}

/**
 * The dashes that stand alone in a column of numbers, for nothing or none. So
 * small a mark is no line to the line finder, and the cell was left out: a row
 * is looked at where another column has a word and this one has nothing. Each
 * comes with the line it stands beside.
 */
export function loneDashes(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): { dash: LineWord; line: number }[] {
  const cells = byLine.flatMap((line, k) => (line.length > 0 ? [{ box: boxes[k]!, line, k }] : []));
  const numbers = cells.filter(({ line }) => line.length === 1 && NUMBER.test(plain(line[0]!))).map(({ box, line, k }): LineWord => ({ ...line[0]!, box, line: k }));
  const found: { dash: LineWord; line: number }[] = [];
  const seen = new Set<LineWord>();
  for (const first of numbers) {
    if (seen.has(first)) continue;
    const column = numbers.filter((other) => other === first || beside(other, first));
    for (const one of column) seen.add(one);
    if (column.length < LEAST_NUMBERS) continue;
    const [x0, x1] = [Math.min(...column.map(({ box }) => box[0])), Math.max(...column.map(({ box }) => box[2]))];
    const tops = column.map(({ box }) => box[1]).sort((a, b) => a - b);
    const row = Math.max(...tops.slice(1).map((top, k) => top - tops[k]!));
    const own = printOf(page, first.box);
    const high = Math.max(0, ...(own?.shapes ?? []).map(tall));
    const free = (box: Box) => cells.every(({ box: other }) => other[2] <= x0 || other[0] >= x1 || other[3] <= box[1] || other[1] >= box[3]);
    for (const { box, k } of cells) {
      if ((box[0] < x1 && box[2] > x0) || box[1] < tops[0]! - 1.5 * row || box[1] > tops[tops.length - 1]! + 1.5 * row) continue;
      const cell: Box = [x0 - 2, box[1], x1 + 2, box[3]];
      if (!free(cell)) continue;
      const print = printOf(page, cell);
      const [dash, more] = (print?.shapes ?? []).filter((s) => wide(s) < 0.9 * (x1 - x0));
      if (!print || !dash || more || wide(dash) < DASH_WIDE[0] * high || wide(dash) > DASH_WIDE[1] * high || tall(dash) > DASH_THIN * high || wide(dash) < 1.5 * tall(dash)) continue;
      const at: Box = [print.at[0] + dash.x0, print.at[1] + dash.y0 - Math.round(high / 2), print.at[0] + dash.x1, print.at[1] + dash.y1 + Math.round(high / 2)];
      if (found.some(({ dash: { box: other } }) => other[0] < at[2] && other[2] > at[0] && other[1] < at[3] && other[3] > at[1])) continue;
      found.push({ dash: { text: '-', box: at, confidence: SURE, line: boxes.length + found.length }, line: k });
    }
  }
  return found;
}
