import { describe, expect, it } from 'vitest';
import { edgedNumbers, loneDashes } from './edges';
import type { Box, GreyLine, LineWord } from './lines';

/** What is printed, from the left: a digit, a percent sign, a minus, a point, a letter, or white. */
type Ink = 'digit' | 'percent' | 'dash' | 'point' | 'letter' | 'space';

describe('signs at the edge of a number', () => {
  const [WIDE, HIGH] = [300, 60];
  /** One line a row, and the boxes of the rows; where each piece of it begins and ends. */
  const print = (rows: readonly (readonly Ink[])[]) => {
    const page: GreyLine = { width: WIDE, height: HIGH * rows.length, data: new Uint8Array(WIDE * HIGH * rows.length).fill(255) };
    const at = rows.map((row, k) => {
      let x = 20;
      const fill = (x0: number, x1: number, y0: number, y1: number, grey = 0) => {
        for (let y = y0; y < y1; y += 1) page.data.fill(grey, (k * HIGH + y) * WIDE + x0, (k * HIGH + y) * WIDE + x1);
      };
      const ring = (x0: number, y0: number) => {
        fill(x0, x0 + 14, y0, y0 + 16);
        fill(x0 + 4, x0 + 10, y0 + 4, y0 + 12, 255);
      };
      return row.map((what): [number, number] => {
        const from = x;
        if (what === 'digit') fill(x, (x += 14), 10, 46);
        else if (what === 'letter') fill(x, (x += 14), 20, 46);
        else if (what === 'dash') fill(x, (x += 12), 27, 31);
        else if (what === 'point') fill(x, (x += 6), 40, 46);
        else if (what === 'space') x += 20;
        else {
          ring(x, 10);
          for (let y = 10; y < 46; y += 1) fill(x + 16 + Math.round((46 - y) / 3), x + 20 + Math.round((46 - y) / 3), y, y + 1);
          ring(x + 32, 30);
          x += 46;
        }
        if (what !== 'space') x += 5;
        return [from, x - 5];
      });
    });
    return { page, at, boxes: rows.map((_, k): Box => [8, k * HIGH + 2, WIDE - 8, (k + 1) * HIGH - 2]) };
  };
  const word = (text: string, line = 0, box: Box = [20, line * HIGH + 8, 200, line * HIGH + 48], confidence = 90): LineWord => ({ text, line, box, confidence });
  /** What is found in one cell that was read as `text`. */
  const cell = (row: readonly Ink[], text: string, confidence = 90) => {
    const { page, boxes } = print([row]);
    return edgedNumbers(page, boxes, [[word(text, 0, undefined, confidence)]]).map(({ before, unit, digits, signed, fits }) => ({ before, unit, digits, signed, ...(fits ? { fits } : {}) }));
  };

  it('a percent sign that was read as digits', () => {
    expect(cell(['digit', 'digit', 'percent'], '1596')).toEqual([{ before: '', unit: '%', digits: 2, signed: false }]);
    expect(cell(['digit', 'percent'], '17')).toEqual([{ before: '', unit: '%', digits: 1, signed: false }]);
    expect(cell(['digit', 'point', 'digit', 'percent'], '2.596')).toEqual([{ before: '', unit: '%', digits: 2, signed: true }]);
    // «15 %», with its space.
    expect(cell(['digit', 'digit', 'space', 'percent'], '15%')).toEqual([{ before: '', unit: '%', digits: 2, signed: false, fits: true }]);
  });
  it('a minus before or after, and a first point', () => {
    expect(cell(['dash', 'digit'], '7')).toEqual([{ before: '-', unit: '', digits: 1, signed: false }]);
    expect(cell(['digit', 'dash'], '7')).toEqual([{ before: '', unit: '-', digits: 1, signed: false }]);
    expect(cell(['point', 'digit'], '5')).toEqual([{ before: '.', unit: '', digits: 1, signed: false }]);
    expect(cell(['dash', 'point', 'digit'], '5')).toEqual([{ before: '-.', unit: '', digits: 1, signed: false }]);
  });
  it('nothing where the number was surely read so, or has none', () => {
    expect(cell(['digit', 'digit', 'percent'], '15%', 97)).toEqual([]);
    expect(cell(['dash', 'digit'], '-7', 97)).toEqual([]);
    expect(cell(['digit', 'digit'], '15')).toEqual([]);
    expect(cell(['digit', 'point', 'digit'], '1.5')).toEqual([]);
    // A range, a point at the end of a list's number, and a code with a letter.
    expect(cell(['digit', 'dash', 'digit'], '5-7')).toEqual([]);
    expect(cell(['digit', 'point'], '1.')).toEqual([]);
    expect(cell(['dash', 'digit'], '7م')).toEqual([]);
  });
  it('a cell nothing was read in counts only among numbers', () => {
    const rows: Ink[][] = [['digit'], ['digit', 'digit'], ['digit'], ['point', 'digit']];
    const { page, boxes } = print(rows);
    const numbers = [[word('7', 0)], [word('12', 1)], [word('4', 2)], []];
    expect(edgedNumbers(page, boxes, numbers).map(({ line, before }) => [line, before])).toEqual([[3, '.']]);
    expect(edgedNumbers(page, boxes, [[word('نعم', 0)], [word('لا', 1)], [word('لا', 2)], []])).toEqual([]);
  });
  it('a dash alone in a column of numbers is found where its row has a word', () => {
    const rows: Ink[][] = [['digit'], ['dash'], ['digit', 'digit'], ['digit'], ['space']];
    const { page } = print(rows);
    // The names of the rows, further on; the last row has nothing at all in this column.
    const name = (k: number): Box => [240, k * HIGH + 2, 290, (k + 1) * HIGH - 2];
    const number = (k: number): Box => [12, k * HIGH + 2, 60, (k + 1) * HIGH - 2];
    const boxes = [number(0), name(0), name(1), number(2), name(2), number(3), name(3), name(4)];
    const byLine = [[word('7', 0)], [word('قلم', 1)], [word('ورق', 2)], [word('12', 3)], [word('حبر', 4)], [word('4', 5)], [word('غراء', 6)], [word('يد', 7)]];
    expect(loneDashes(page, boxes, byLine).map(({ dash, line }) => [dash.text, line])).toEqual([['-', 2]]);
    // Not among words, and not with a row that has no other word.
    expect(loneDashes(page, boxes, byLine.map((line) => line.map((one) => ({ ...one, text: 'نعم' }))))).toEqual([]);
    expect(loneDashes(page, boxes.filter((_, k) => k !== 2), byLine.filter((_, k) => k !== 2))).toEqual([]);
  });
  it('a percent inside a line is written after its number, also where Arabic print sets it before', () => {
    const found = (row: readonly Ink[], own: readonly [number, number], texts: readonly [string, string, string]) => {
      const { page, at, boxes } = print([row]);
      const last = at[0]!.length - 1;
      const box = (from: number, to: number): Box => [at[0]![from]![0], 8, at[0]![to]![1], 48];
      const line = [word(texts[0], 0, box(0, 0)), word(texts[1], 0, box(...own)), word(texts[2], 0, box(last, last))];
      return edgedNumbers(page, boxes, [line]).map(({ word: k, before, unit, digits }) => [k, before, unit, digits]);
    };
    // «من 9015 ضريبة» came of «ضريبة %15 من».
    expect(found(['letter', 'space', 'percent', 'digit', 'digit', 'space', 'letter'], [2, 4], ['من', '9015', 'ضريبة'])).toEqual([[1, '', '%', 2]]);
    expect(found(['letter', 'space', 'digit', 'digit', 'percent', 'space', 'letter'], [2, 4], ['is', '1596', 'of'])).toEqual([[1, '', '%', 2]]);
    // A minus in a line may be a dash between words, and is left alone.
    expect(found(['letter', 'space', 'dash', 'digit', 'digit', 'space', 'letter'], [3, 4], ['is', '15', 'of'])).toEqual([]);
  });
});
