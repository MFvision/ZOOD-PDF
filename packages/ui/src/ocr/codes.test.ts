import { expect, it } from 'vitest';
import { codeCells, settleCodes } from './codes';
import type { GreyLine, LineWord } from './lines';

const cell = (text: string, line: number, confidence = 95, x = 100): LineWord => ({ text, box: [x, line * 100 + 20, x + 60, line * 100 + 60], confidence, line });
/** A page with `bars` upright strokes of ink where the cell of each line stands. */
const pageOf = (...bars: number[]): GreyLine => {
  const page = { width: 400, height: bars.length * 100, data: new Uint8Array(400 * bars.length * 100).fill(255) };
  bars.forEach((n, line) => {
    for (let k = 0; k < n; k += 1) for (let y = line * 100 + 25; y < line * 100 + 55; y += 1) for (let x = 0; x < 5; x += 1) page.data[y * 400 + 105 + 14 * k + x] = 0;
  });
  return page;
};

it('a cell is one of codes where codes stand above or under it', () => {
  expect(codeCells([[cell('XL', 0)], [cell('Ad', 1, 91)], [cell('4م', 2)], [cell('B12', 3)], [cell('M6', 4), cell('قلم', 4, 90, 300)], [cell('Ad', 5, 91, 300)]])).toEqual([1, 2]);
  expect(codeCells([[cell('Reem', 0)], [cell('Khalid', 1)], [cell('03', 2)], [cell('04', 3)]])).toEqual([]);
});

it('a digit read as a letter, or a letter as a digit, is what the reading held to codes says', () => {
  const byLine = [[cell('Ad', 0, 91)], [cell('AS', 1, 90)], [cell('03', 2, 92)], [cell('38', 3, 96)], [cell('No', 4, 96)], [cell('XL', 5)], [cell('4م', 6, 84)]];
  const again = [[cell('A4', 0, 16)], [cell('A5', 1, 70)], [cell('C3', 2, 94)], [cell('B8', 3, 92)], [cell('N0', 4, 0)], [cell('XL', 5)], [cell('A4', 6, 84)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 2, 2, 2, 2, 2, 2), byLine, [0, 1, 2, 3, 4, 5, 6], [again, [[], [cell('A5', 1, 75)]]]);
  expect(out.map(([word]) => word!.text)).toEqual(['A4', 'A5', 'C3', '38', 'No', 'XL', 'A4']);
  // «AS» at 90 and A5 at 75: either may be right.
  expect(unclear).toBe(1);
});

it('a code that reads as none, or as fewer characters than stand there, is told of', () => {
  const byLine = [[cell('Vo', 0, 80)], [cell('I', 1, 91)], [cell('XL', 2)], [cell('AS', 3, 88)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 2, 2, 2), byLine, [0, 1, 2, 3], [[[cell('VO', 0, 66)], [cell('I', 1, 71)], [], [cell('AS', 3, 81)]]]);
  expect(out.map(([word]) => word!.text)).toEqual(['Vo', 'I', 'XL', 'AS']);
  expect(unclear).toBe(3);
});

it('an Arabic word made of a code is the code, and an answer among codes stays', () => {
  const byLine = [[cell('4م', 0, 92)], [cell('كم', 1, 82)], [cell('لا', 2, 80)], [cell('كم', 3, 95)], [cell('Vi', 4, 90)], [cell('6م/م', 5, 30)]];
  const again = [[cell('A4', 0, 0)], [cell('A5', 1, 72)], [cell('U4', 2, 80)], [cell('A5', 3, 60)], [cell('VI', 4, 8)], [cell('M6', 5, 87)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 2, 2, 2, 2, 2), byLine, [0, 1, 2, 3, 4, 5], [again]);
  expect(out.map(([word]) => word!.text)).toEqual(['A4', 'A5', 'لا', 'كم', 'VI', 'M6']);
  expect(unclear).toBe(0);
});
