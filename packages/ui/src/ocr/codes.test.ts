import { expect, it } from 'vitest';
import { codeCells, numberCells, settleAnswers, settleCodes, settleLengths, settleNumbers, settleStrays, strayCells } from './codes';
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

it('a code that reads as none, or may be another, is told of', () => {
  const byLine = [[cell('Vo', 0, 80)], [cell('I', 1, 91)], [cell('XL', 2)], [cell('AS', 3, 88)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 2, 2, 2), byLine, [0, 1, 2, 3], [[[cell('VO', 0, 66)], [cell('I', 1, 71)], [], [cell('AS', 3, 81)]]]);
  expect(out.map(([word]) => word!.text)).toEqual(['Vo', 'II', 'XL', 'AS']);
  expect(unclear).toBe(2);
});

it('an Arabic word made of a code is the code, and an answer among codes stays', () => {
  const byLine = [[cell('4م', 0, 92)], [cell('كم', 1, 82)], [cell('لا', 2, 80)], [cell('كم', 3, 95)], [cell('Vi', 4, 90)], [cell('6م/م', 5, 30)]];
  const again = [[cell('A4', 0, 0)], [cell('A5', 1, 72)], [cell('U4', 2, 80)], [cell('A5', 3, 60)], [cell('VI', 4, 8)], [cell('M6', 5, 87)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 2, 2, 2, 2, 2), byLine, [0, 1, 2, 3, 4, 5], [again]);
  expect(out.map(([word]) => word!.text)).toEqual(['A4', 'A5', 'لا', 'كم', 'VI', 'M6']);
  expect(unclear).toBe(0);
});

it('what two cuts agree on stands against digits, and a 1 against an l', () => {
  const byLine = [[cell('85', 0, 94)], [cell('5', 1, 96)], [cell('Al', 2, 96)], [cell('تم', 3, 82)], [cell('“72', 4, 63)], [cell('75', 5, 96)], [cell('8', 6, 80)]];
  const once = [[cell('BS', 0, 89)], [cell('S', 1, 88)], [cell('A1', 2, 0)], [cell('A1', 3, 0)], [cell('V2', 4, 89)], [cell('75', 5, 96)], [cell('C8', 6, 72)]];
  const twice = [[cell('B5', 0, 83)], [cell('S', 1, 60)], [cell('A1', 2, 0)], [cell('A1', 3, 0)], [cell('V2', 4, 87)], [cell('75', 5, 96)], [cell('C8', 6, 67)]];
  const { byLine: out, unclear } = settleCodes(pageOf(2, 1, 2, 2, 2, 2, 2), byLine, [0, 1, 2, 3, 4, 5, 6], [once, twice, [[cell('B5', 0, 88)]]]);
  expect(out.map(([word]) => word!.text)).toEqual(['B5', 'S', 'A1', 'A1', 'V2', '75', 'C8']);
  // The 5 of B5 was an S once, and S may be a 5.
  expect(unclear).toBe(2);
});

it('a number alone in its cell is what most of its readings say, and told of where none bears it out', () => {
  const byLine = [[cell('99.8', 0, 89)], [cell('211', 1, 87)], [cell('24/7', 2, 82)], [cell('57', 3, 96)], [cell('12', 4, 80), cell('قلم', 4, 90, 300)]];
  // Of a garbled one too, where it was hardly read at all.
  expect(numberCells([[cell('\u200F111آ]آ111\u200E', 0, 0)], [cell('B2210', 1, 93)]])).toEqual([0]);
  // The 4 of 47 was a quotation mark.
  expect(numberCells([[cell('"7', 0, 61)]])).toEqual([0]);
  const cells = numberCells(byLine);
  // 57 was read surely, but more digits stand in its print.
  expect(numberCells(byLine, (word) => word.text === '57')).toEqual([0, 1, 2, 3]);
  expect(cells).toEqual([0, 1, 2]);
  const { byLine: out, open } = settleNumbers(byLine, cells, [[[cell('99.8', 0, 89)], [], [cell('24/7', 2, 70)]], [[cell('59.9', 0, 57)], [], []], [[cell('99.9', 0, 93)], [], []]]);
  expect(out.map(([word]) => word!.text)).toEqual(['99.9', '211', '24/7', '57', '12']);
  expect(open).toEqual([1]);
  // The Arabic model, asked for that one: two of its three readings agree.
  const last = settleNumbers(out, open, [[[cell('911', 1, 85)]], [[cell('211', 1, 60)]], [[cell('911', 1, 81)]]]);
  expect([last.byLine[1]![0]!.text, last.open]).toEqual(['911', []]);
});

it('of two readings that differ by one of two 1s side by side, the one with both is the number', () => {
  const read = (...of: [string, number][]) => {
    const [first, ...others] = of.map(([text, confidence]) => cell(text, 0, confidence));
    return settleNumbers([[first!]], [0], others.map((other) => [[other]])).byLine[0]![0]!.text;
  };
  expect(read(['11/11/2026', 89], ['11/11/2026', 89], ['1/11/2026', 87], ['1/11/2026', 92])).toBe('11/11/2026');
  expect(read(['100', 82], ['100', 83], ['100', 81], ['1100', 94])).toBe('1100');
  expect(read(['100', 95], ['100', 95], ['1100', 79], ['1100', 74])).toBe('1100');
  expect(read(['100', 85], ['1100', 70])).toBe('100');
  expect(read(['211', 88], ['911', 90], ['911', 93])).toBe('911');
  // The same digits again do not make a garbled number a good one.
  expect(settleNumbers([[cell('111آ]آ111', 0, 0)]], [0], [[[cell('111111', 0, 54)]]]).open).toEqual([0]);
});

it('what came of a number in a column of them, with fewer letters than pieces of ink, is read again as one', () => {
  // 1110 came back as «mo» at 91 in a ruled table, and nothing said so (2027-01-01).
  const column = ['110', '(1,100)', 'mo', '45', '10م'].map((text, k) => [cell(text, k)]);
  const pieces = (n: number) => () => n;
  expect(numberCells(column, () => false, pieces(4))).toEqual([2, 4]);
  // As many letters as pieces: it is the word it says. And no column of numbers, no number.
  expect(numberCells(column, () => false, pieces(2))).toEqual([]);
  expect(numberCells([[cell('mo', 0)], [cell('45', 1)]], () => false, pieces(4))).toEqual([]);
  const settled = settleNumbers(column, [2, 4], [[[cell('1110', 2, 18)], [cell('10', 4, 60)]], [[cell('110', 2, 28)], [cell('10', 4, 50)]]]);
  expect([settled.byLine[4]![0]!.text, settled.open]).toEqual(['10', [2]]);
});

it('Latin letters in a column of short Arabic words are a «نعم», or told of', () => {
  const column = (...texts: string[]) => {
    const { byLine, unclear } = settleAnswers(texts.map((text, k) => [cell(text, k, 85)]));
    return [byLine.map(([word]) => word!.text).join(' '), unclear];
  };
  expect(column('نعم', 'لا', 'poi', 'لا')).toEqual(['نعم لا نعم لا', 0]);
  expect(column('نعم', 'لا', 'il', 'لا')).toEqual(['نعم لا il لا', 1]);
  expect(column('له', 'من', 'Lo', 'في')).toEqual(['له من Lo في', 1]);
  expect(column('له', 'من', 'Lo', 'في', 'XL')).toEqual(['له من Lo في XL', 0]);
  expect(column('نعم', 'poi', 'pcs')).toEqual(['نعم poi pcs', 0]);
});

it('a length with its Arabic unit is one, and a cell among them that is none is told of', () => {
  // Nine of twelve were wrong, and after the rule for codes the page was no longer named.
  const column = (...texts: string[]) => {
    const { byLine, unclear } = settleLengths(texts.map((text, k) => [cell(text, k, 93)]));
    return [byLine.map(([word]) => word!.text).join(' '), unclear];
  };
  expect(column('6م', 'p12', '3م', '0م', 'p15', '247', 'جام')).toEqual(['6م 12م 3م 0م 15م 247 جام', 2]);
  expect(column('p3', 'p12', 'p15')).toEqual(['p3 p12 p15', 0]);
  expect(column('4م', 'A3', 'B4', 'M6')).toEqual(['4م A3 B4 M6', 0]);
  expect(column('4م', '12', '15', '17', '3م', '9', '8')).toEqual(['4م 12 15 17 3م 9 8', 0]);
  expect(column('6م', 'p12', '3م', 'pS', '9م')).toEqual(['6م 12م 3م pS 9م', 1]);
  // «12م» in two words, the 2 on the right of «1م», is one; two that stand apart are not, nor any without a length beside them.
  const two = (gap: number, mate = '6م') => settleLengths([[cell(mate, 0)], [{ ...cell('2', 1, 96), box: [134 + gap, 120, 150 + gap, 160] }, { ...cell('1م', 1, 91), box: [100, 120, 132, 160] }]]).byLine[1]!.map((word) => word.text).join(' ');
  expect([two(0), two(40), two(0, 'قلم')]).toEqual(['12م', '2 1م', '2 1م']);
});

it('an Arabic word made of an English name is read again, or told of', () => {
  const byLine = [[cell('Ivan', 0)], [cell('ول', 1, 75)], [cell('Max', 2)], [cell('لإلا', 3, 74)], [cell('Sam', 4)], [cell('Mo', 5)], [cell('Bo', 6)], [cell('Ed', 7)]];
  const cells = strayCells(byLine);
  expect(cells).toEqual([1, 3]);
  const { byLine: out, unclear } = settleStrays(byLine, cells, [[[cell('Jo', 1, 96)], [cell('vy', 3, 40)]], [[cell('Jo', 1, 96)], []]]);
  expect([out[1]![0]!.text, out[3]![0]!.text, unclear]).toEqual(['Jo', 'لإلا', 1]);
  // «Ivy» was taken for ١٧ and written IV. A real one, read so again, stays.
  const among = (again: string) => {
    const names = [[cell('Ivan', 0)], [cell('IV', 1)], [cell('Max', 2)], [cell('Sam', 3)], [cell('Ed', 4)]];
    const settled = settleStrays(names, strayCells(names), [[[cell(again, 1, 95)]]]);
    return [settled.byLine[1]![0]!.text, settled.unclear];
  };
  expect([among('Ivy'), among('IV'), among('lvy')]).toEqual([['Ivy', 0], ['IV', 0], ['IV', 1]]);
  expect(among('Iv')).toEqual(['IV', 1]);
  expect(strayCells(['VI', 'IV', 'VII', 'XI', 'V', 'IX'].map((text, k) => [cell(text, k)]))).toEqual([]);
  // Names in both languages in one column are left alone.
  expect(strayCells([[cell('Reem', 0)], [cell('خالد', 1, 95)], [cell('Khalid', 2)], [cell('نورة', 3, 80)], [cell('محمد', 4, 90)], [cell('سعد', 5, 90)], [cell('Saad', 6)]])).toEqual([]);
});
