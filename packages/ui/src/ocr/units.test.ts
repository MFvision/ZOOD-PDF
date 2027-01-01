import { describe, expect, it } from 'vitest';
import type { Box, GreyLine, LineWord } from './lines';
import { looseCells, measuredCells, measuredWords, printedUnits, settleMeasured, withUnits } from './units';

/** What stands in a cell, from the left: a digit, a unit of one piece, a small raised digit, a point, or white. */
type Ink = 'digit' | 'unit' | 'wide' | 'raised' | 'point' | 'space';

describe('lengths with their unit', () => {
  const HIGH = 50;
  /** One cell a row, drawn as bars and boxes, and the boxes of the rows. */
  const column = (rows: readonly (readonly Ink[])[]): { page: GreyLine; boxes: Box[] } => {
    const page: GreyLine = { width: 260, height: HIGH * rows.length, data: new Uint8Array(260 * HIGH * rows.length).fill(255) };
    rows.forEach((row, k) => {
      let x = 20;
      const ink = (wide: number, from: number, to: number, hollow = false) => {
        for (let y = from; y < to; y += 1) page.data.fill(0, (k * HIGH + y) * page.width + x, (k * HIGH + y) * page.width + x + wide);
        if (hollow) for (let y = from + 4; y < to; y += 1) page.data.fill(255, (k * HIGH + y) * page.width + x + 4, (k * HIGH + y) * page.width + x + wide - 4);
        x += wide + 4;
      };
      for (const what of row) {
        if (what === 'digit') ink(14, 10, 38);
        else if (what === 'unit') ink(20, 20, 46, true);
        else if (what === 'wide') ink(38, 14, 46, true);
        else if (what === 'raised') ink(8, 8, 22);
        else if (what === 'point') ink(5, 33, 38);
        else x += 14;
      }
    });
    return { page, boxes: rows.map((_, k) => [6, k * HIGH + 2, 250, (k + 1) * HIGH - 2]) };
  };
  const word = (text: string, line: number, box: Box = [20, line * HIGH + 8, 150, line * HIGH + 46], confidence = 96): LineWord => ({ text, line, box, confidence });
  const told = (rows: readonly (readonly Ink[])[], texts: readonly string[], confidence = 96) => {
    const { page, boxes } = column(rows);
    return measuredCells(page, boxes, texts.map((text, k) => (text ? [word(text, k, undefined, confidence)] : [])));
  };

  it('are found in the cells that were read without theirs, or short of a digit', () => {
    // «120م» came back as «0م», and another cell as nothing.
    const cells = told([['unit', 'digit'], ['unit', 'digit', 'digit'], ['unit', 'digit', 'digit', 'digit'], ['unit', 'digit', 'digit']], ['4م', '85م', '0م', '']);
    expect(cells.map(({ line, unit, digits }) => [line, unit, digits])).toEqual([[2, 'م', 3], [3, 'م', 2]]);
    // The number alone: nothing of the unit, which ends at 40.
    expect(cells[0]!.number[0]).toBeGreaterThan(40);
    // In Latin letters the unit stands on the right: "12m" was 1200.
    expect(told([['digit', 'unit'], ['digit', 'unit'], ['digit', 'digit', 'unit']], ['4m', '6m', '1200']).map(({ line, digits }) => [line, digits])).toEqual([[2, 2]]);
  });
  it('are left alone where they were read as they stand, and where no two cells have the unit', () => {
    expect(told([['unit', 'digit'], ['unit', 'digit', 'digit']], ['4م', '85م'])).toEqual([]);
    expect(told([['unit', 'digit'], ['unit', 'digit', 'digit']], ['4م', '0'])).toEqual([]);
    // A plain number among them, and a code.
    expect(told([['unit', 'digit'], ['unit', 'digit'], ['digit', 'digit', 'digit']], ['4م', '6م', '110'])).toEqual([]);
    // Read so, but not surely: only another reading two cuts agree on is taken.
    expect(told([['unit', 'digit'], ['unit', 'digit', 'digit']], ['4م', '85م'], 80).map(({ fits }) => fits)).toEqual([true, true]);
  });
  it('keep the unit most of them share', () => {
    // «2م», «8م» and «1م» were read where «12كم», «18كم» and «11كم» stand.
    const cells = told(
      [['wide', 'digit'], ['wide', 'digit'], ['wide', 'digit'], ['wide', 'digit', 'digit'], ['wide', 'digit', 'digit'], ['wide', 'digit', 'digit']],
      ['4كم', '7كم', '3كم', '2م', '8م', '0'],
    );
    expect(cells.map(({ line, unit, digits }) => [line, unit, digits])).toEqual([[3, 'كم', 2], [4, 'كم', 2], [5, 'كم', 2]]);
  });
  it('are kilometres where the print is, whatever they were read as', () => {
    const named = (rows: readonly (readonly Ink[])[], texts: readonly string[]) => {
      const { page, boxes } = column(rows);
      const { byLine, changed, unclear } = printedUnits(page, boxes, texts.map((text, k) => [word(text, k)]));
      return [byLine.map(([one]) => one!.text), changed, unclear];
    };
    // On a Mac every «كم» of a table came back as «م», and nothing was said.
    expect(named([['wide', 'digit', 'digit'], ['wide', 'digit'], ['unit', 'digit', 'digit']], ['12م', '4م', '15م'])).toEqual([['12كم', '4كم', '15م'], 0, 0]);
    // A digit is missing beside it: another may touch the unit, so it is only told of.
    expect(named([['wide', 'digit']], ['24م'])).toEqual([['24م'], 0, 1]);
    // No unit ends in «ع» but one misread; letters that are none at all among lengths are told of, a flat's number is not.
    expect(named([['unit', 'digit'], ['unit', 'digit'], ['wide', 'digit'], ['wide', 'digit']], ['4م', '6م', '7ذع', '7ذطغ'])).toEqual([['4م', '6م', '7كغ', '7ذطغ'], 1, 1]);
    expect(named([['unit', 'digit'], ['unit', 'digit']], ['4أ', '6ب'])).toEqual([['4أ', '6ب'], 0, 0]);
  });
  it('are told from the number by how they hang, in a frame as well, and read alone', () => {
    // «12طن» was «2طن» and «5ملم» "plos": no two cells of the column were read with the unit.
    const { page, boxes } = column([['wide', 'digit', 'digit'], ['wide', 'digit', 'digit', 'digit'], ['wide', 'digit'], ['digit', 'digit']]);
    const [x0, y0, , y1] = boxes[1]!;
    boxes[1] = [x0, y0, 124, y1];
    for (let y = y0; y < y1; y += 1) for (let x = x0 + 2; x < 122; x += 1) if (y === y0 || y === y1 - 1 || x < x0 + 4 || x >= 120) page.data[y * page.width + x] = 0;
    const lines = [[word('2طن', 0)], [word('0م', 1)], [word('plos', 2)], [word('15', 3)]];
    const cells = looseCells(page, boxes, lines, []);
    expect(cells.map(({ line, digits, unit }) => [line, digits, unit])).toEqual([[0, 2, ''], [1, 3, ''], [2, 1, '']]);
    // Read as it stands, or taken already, it is left alone; words that hang are no lengths.
    expect(looseCells(page, boxes, [[word('12طن', 0)], [word('120طن', 1)], [word('5طن', 2)], [word('15', 3)]], [])).toEqual([]);
    expect(looseCells(page, boxes, lines, cells).length).toBe(0);
    expect(looseCells(page, boxes, [[word('باب', 0)], [word('سور', 1)], [word('دار', 2)], [word('دور', 3)]], [])).toEqual([]);
    const read = (...texts: [string, number][]) => texts.map(([text, sure]) => [[word(text, 0, undefined, sure)]]);
    expect(withUnits(cells.slice(0, 1), read(['طن', 94], ['قطن', 33], ['', 0])).map(({ unit }) => unit)).toEqual(['طن']);
    // Read as nothing known, it is named by what it looks like, and told of; where that is no unit, left out.
    expect(withUnits(cells.slice(0, 1), read(['8', 90], ['كُ', 0], ['x', 90])).map(({ unit, guessed }) => [unit, guessed])).toEqual([['كم', true]]);
    expect(withUnits(cells.slice(0, 1), read(['8', 90], ['لا', 41], ['x', 90]))).toEqual([]);
    expect(withUnits(cells.slice(0, 1).map((cell) => ({ ...cell, looks: 'م' })), read(['8', 90], ['كُ', 0], ['x', 90]))).toEqual([]);
  });
  it('are put right in Latin letters by what they look like', () => {
    const { page, boxes } = column([['digit', 'digit', 'digit', 'unit'], ['digit', 'digit', 'digit', 'digit'], ['digit', 'digit', 'unit', 'raised']]);
    const { byLine, changed } = printedUnits(page, boxes, [[word('2509', 0)], [word('2509', 1)], [word('10m?', 2)]]);
    expect(byLine.map(([one]) => one!.text)).toEqual(['250g', '2509', '10m²']);
    expect(changed).toBe(2);
  });
  it('see a power and a point', () => {
    const cells = told([['raised', 'unit', 'digit'], ['raised', 'unit', 'digit', 'digit'], ['raised', 'unit', 'digit', 'point', 'digit']], ['4م', '5م', '25م']);
    expect(cells.map(({ digits, signed, power }) => [digits, signed, power !== null])).toEqual([[1, false, true], [2, false, true], [2, true, true]]);
  });
  it('are found inside a line of words, where a digit was left out of the box', () => {
    const { page, boxes } = column([['digit', 'space', 'unit', 'digit', 'digit', 'space', 'digit', 'digit']]);
    const line = (text: string, confidence = 96) => [[word('شرقا', 0, [20, 8, 32, 46]), word(text, 0, [50, 8, 90, 46], confidence), word('المساحة', 0, [122, 8, 152, 46])]];
    expect(measuredWords(page, boxes, line('0م')).map(({ word: at, digits }) => [at, digits])).toEqual([[1, 2]]);
    // «5م» came back as «م».
    expect(measuredWords(page, boxes, line('م')).map(({ digits }) => digits)).toEqual([2]);
    expect(measuredWords(page, boxes, line('15م'))).toEqual([]);
    expect(measuredWords(page, boxes, line('15م', 80)).map(({ fits }) => fits)).toEqual([true]);
  });
  it('take the number two cuts agree on, with as many digits as stand there', () => {
    const { page, boxes } = column([['unit', 'digit'], ['unit', 'digit'], ['unit', 'digit', 'digit']]);
    const lines = [[word('4م', 0)], [word('6م', 1)], [word('0م', 2)]];
    const cells = measuredCells(page, boxes, lines);
    const settle = (...readings: [string, number][]) => {
      const { byLine, unclear } = settleMeasured(page, lines, cells, readings.map(([text, confidence]) => [[word(text, 0, undefined, confidence)]]), []);
      return [byLine[2]!.map(({ text }) => text).join(' '), unclear];
    };
    expect(settle(['20', 70], ['20', 60])).toEqual(['20م', 0]);
    expect(settle(['20', 95])).toEqual(['20م', 0]);
    // One reading, fairly sure: taken, and told of. Less sure, or of another length: left, and told of.
    expect(settle(['20', 85])).toEqual(['20م', 1]);
    expect(settle(['20', 60])).toEqual(['0م', 1]);
    expect(settle(['200', 99], ['200', 99])).toEqual(['0م', 1]);
    expect(settle(['20', 85], ['26', 85])).toEqual(['0م', 1]);
  });
  it('change a length that fits only where two others say the same, and say so', () => {
    const { page, boxes } = column([['space', 'unit', 'digit', 'digit', 'space']]);
    const line = [[word('شرقا', 0, [10, 8, 14, 46]), word('18م', 0, [34, 8, 90, 46], 80), word('المساحة', 0, [120, 8, 150, 46])]];
    const cells = measuredWords(page, boxes, line);
    const settle = (...readings: [string, number][]) => {
      const { byLine, unclear } = settleMeasured(page, line, cells, readings.map(([text, confidence]) => [[word(text, 0, undefined, confidence)]]), []);
      return [byLine[0]!.map(({ text }) => text).join(' '), unclear];
    };
    expect(settle(['15', 95], ['15', 95])).toEqual(['شرقا 15م المساحة', 1]);
    expect(settle(['15', 95])).toEqual(['شرقا 18م المساحة', 0]);
    expect(settle(['18', 95], ['18', 95])).toEqual(['شرقا 18م المساحة', 0]);
  });
});
