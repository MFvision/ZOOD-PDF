import { describe, expect, it } from 'vitest';
import { arabicLengths, asPrinted, numbersToSee, unreadLengths, withArabicLengths, withArabicUnits } from './arabicUnits';
import type { SeenNumber } from './arabicUnits';
import { withNumbers } from './digits';
import type { DigitRun } from './digits';
import type { Box, GreyLine, LineWord } from './lines';
import type { Stack } from './units';

/** What stands on a line, from the left: a unit that hangs under it, a digit, a small one, a ٠, a «ك» of Cairo, a letter, a space. */
type Ink = 'unit' | 'digit' | 'small' | 'zero' | 'kaf' | 'letter' | 'space';

const HIGH = 60;
/** One line a row, and for each thing on it where it stands. */
function lines(rows: readonly (readonly Ink[])[]): { page: GreyLine; boxes: Box[]; at: [number, number][][] } {
  const page: GreyLine = { width: 300, height: HIGH * rows.length, data: new Uint8Array(300 * HIGH * rows.length).fill(255) };
  const at = rows.map((row, k) => {
    let x = 20;
    return row.map((what): [number, number] => {
      // The digits stand from 10 to 38 and the unit ends at 54.
      const [wide, from, to, gap] = ({ unit: [20, 28, 54, 4], digit: [16, 10, 38, 4], small: [14, 14, 36, 4], zero: [6, 20, 26, 4], kaf: [26, 10, 38, 4], letter: [14, 20, 42, 2], space: [6, 0, 0, 0] } as const)[what];
      const x0 = x;
      for (let y = from; y < to; y += 1) page.data.fill(0, (k * HIGH + y) * page.width + x0, (k * HIGH + y) * page.width + x0 + wide);
      x += wide + gap;
      return [x0, x0 + wide];
    });
  });
  return { page, boxes: rows.map((_, k) => [6, k * HIGH + 2, 290, (k + 1) * HIGH - 2]), at };
}
const word = (text: string, x0: number, x1: number, confidence = 95, line = 0): LineWord => ({ text, box: [x0, line * HIGH, x1, (line + 1) * HIGH], confidence, line });
const seen = (text: string, x0: number, x1: number, more: Partial<SeenNumber> = {}): SeenNumber => ({ line: 0, x0, x1, text, joined: false, sure: 0.9, ...more });
const run = (text: string, sure = 0.99, more: Partial<DigitRun> = {}): DigitRun => ({ text, x0: 0, x1: 10, sure, ...more });

describe('a length in Arabic digits', () => {
  it('is parted where its unit hangs under the line, whatever the network took the unit for', () => {
    // «٣٨م» was ٥٣٨: the «م» for a ٥. And «١٤٥م» a number joined to a letter.
    const { page, boxes, at } = lines([['unit', 'digit', 'digit']]);
    const [unit, , last] = at[0]!;
    for (const number of [seen('٥٣٨', unit![0], last![1]), seen('٣٨', at[0]![1]![0], last![1], { joined: true })]) {
      const [cell, more] = arabicLengths(page, boxes, [[]], [number]);
      expect(more).toBeUndefined();
      expect([cell!.digits, cell!.ink[0], cell!.ink[2], cell!.rest[2]]).toEqual([2, at[0]![1]![0], last![1], unit![1]]);
    }
  });
  it('is not seen where nothing hangs, nor in a word, nor in a word Tesseract was sure of', () => {
    const plain = lines([['digit', 'digit', 'digit']]);
    expect(arabicLengths(plain.page, plain.boxes, [[]], [seen('٥٣٨', 20, plain.at[0]![2]![1])])).toEqual([]);
    // «٧١٨ كرسي»: the letters go on to the left of what hangs.
    const chair = lines([['letter', 'letter', 'letter', 'letter', 'unit', 'space', 'digit', 'digit']]);
    expect(arabicLengths(chair.page, chair.boxes, [[]], [seen('١٨', chair.at[0]![6]![0], chair.at[0]![7]![1])])).toEqual([]);
    // «٨ علم» became ٨ملم.
    const flag = lines([['unit', 'space', 'digit']]);
    const number = [seen('٨', flag.at[0]![2]![0], flag.at[0]![2]![1])];
    const said = (text: string, sure = 92) => [[word(text, flag.at[0]![0]![0], flag.at[0]![0]![1], sure)]];
    expect(arabicLengths(flag.page, flag.boxes, said('علم'), number)).toEqual([]);
    for (const other of [said('ملم'), said('علم', 40), said('لاكغ')]) expect(arabicLengths(flag.page, flag.boxes, other, number).length).toBe(1);
  });
  it('keeps the digits beside it that were taken for letters or for another number', () => {
    // «٤٥كغ» came as a ٤ and a ٥, and ٤كغ was left of it with no word about it.
    const { page, boxes, at } = lines([['unit', 'digit', 'small']]);
    const two = [seen('٤', ...at[0]![1]!), seen('٥', ...at[0]![2]!)];
    expect(arabicLengths(page, boxes, [[]], two).map(({ digits }) => digits)).toEqual([2]);
    // Of «٥٠م» the ٥ alone was seen.
    const fifty = lines([['unit', 'digit', 'zero']]);
    expect(arabicLengths(fifty.page, fifty.boxes, [[]], [seen('٥', ...fifty.at[0]![1]!)]).map(({ digits }) => digits)).toEqual([2]);
  });
  it('is the number the network reads in it alone, as many signs as stand there, or the page is named', () => {
    const { page, boxes, at } = lines([['unit', 'digit', 'digit']]);
    const cells = withArabicUnits(arabicLengths(page, boxes, [[]], [seen('٥٣٨', 20, at[0]![2]![1])]).map((cell) => ({ ...cell, looks: 'م' })), [[[word('ام', 20, 40, 90)]]]);
    expect(cells.map(({ unit }) => unit)).toEqual(['م']);
    const was = [[word('“مم', 20, at[0]![2]![1], 30), word('الطول', 150, 220)]];
    const read = (runs: DigitRun[]) => {
      const { byLine, unclear } = withArabicLengths(was, cells, [runs]);
      return [byLine[0]!.map(({ text }) => text), unclear];
    };
    expect(read([run('٣٨')])).toEqual([['٣٨م', 'الطول'], 0]);
    expect(read([run('٣٨', 0.7)])).toEqual([['٣٨م', 'الطول'], 1]);
    for (const wrong of [[run('٣')], [run('٣٨٥')], [run('٣٨', 0.4)], [run('٣'), run('٨')], []]) expect(read(wrong)).toEqual([['“مم', 'الطول'], 1]);
  });
  it('that is still no number with a unit is counted', () => {
    const count = (...texts: string[]) => unreadLengths([texts.map((text) => word(text, 0, 50))]);
    expect(count('١8"اكغ', '/اكم', '0/سم')).toBe(3);
    expect(count('٣٨كم', '12كغ', '٤٧٬٣٨٥كغ', '2.5كم', 'كم', 'الطول', 'حكم', 'قسم')).toBe(0);
  });
});

describe('an amount in Arabic digits', () => {
  const digit = (x0: number, more: Partial<Stack> = {}): Stack => ({ x0, x1: x0 + 16, y0: 10, y1: 38, ...more });
  /** Six digits, and between the third and the fourth a mark that ends at `foot`. */
  const print = (foot: number): Stack[] => [digit(0), digit(20), digit(40, { x1: 46, y0: foot - 10, y1: foot }), digit(50), digit(70), digit(90)];
  it('has its «٬» where a mark stands high, whatever the network took it for', () => {
    // «٤٧٬٣٨٥» was ٤٧٢٣٨٥.
    expect(asPrinted(run('٤٧٢٣٨٥'), print(20))).toEqual({ run: run('٤٧٬٣٨٥'), open: false });
    const torn = run('٤٧٫٣٨٥', 0.5, { thousands: { text: '٤٧٬٣٨٥', sure: 0.45, digits: 0.99 } });
    expect(asPrinted(torn, print(20))).toMatchObject({ run: { text: '٤٧٬٣٨٥', sure: 0.99 }, open: false });
    // Low, as a «٫» does: the likelier of the two.
    expect(asPrinted(torn, print(42))).toMatchObject({ run: { text: '٤٧٫٣٨٥' }, open: false });
  });
  it('is none where other signs stand than were read', () => {
    expect(asPrinted(run('٤٧٣٨٥'), print(20))).toBeNull();
    expect(asPrinted(run('٧٣٨'), [digit(0), digit(20), digit(40, { y1: 52 })])).toBeNull();
  });
  it('is looked at again when it was not sure, or holds more than was read', () => {
    const { page, boxes, at } = lines([['digit', 'zero'], ['digit', 'digit']]);
    const five = seen('٥', ...at[0]![0]!, { sure: 0.997 });
    const both = (sure: number) => seen('٤٨', at[1]![0]![0], at[1]![1]![1], { line: 1, sure });
    // «٥٠» was ٥, and no one was told.
    expect(numbersToSee(page, boxes, [[], []], [five, both(0.99)]).map(({ at: k, short, cell }) => [k, short, cell.digits])).toEqual([[0, true, 2]]);
    // "400" of the other model, surely: one sign of it was seen here, and a page that was right was named.
    const four = seen('٤', ...at[0]![0]!, { sure: 0.7 });
    const other = (text: string, confidence: number) => numbersToSee(page, boxes, [[{ ...word(text, 20, 46), confidence }], []], [four]).map(({ short }) => short);
    expect([other('40', 96), other('40', 60), other('4', 96)]).toEqual([[], [true], [true]]);
    // As a ٥ and a ٠, each a word; not where a word stands beside it.
    expect(numbersToSee(page, boxes, [[word('٥', 20, 36), word('٠', 40, 46)], []], [five]).length).toBe(1);
    expect(numbersToSee(page, boxes, [[word('٥', 20, 36), word('باب', 150, 200)], []], [five])).toEqual([]);
    expect(numbersToSee(page, boxes, [[], []], [both(0.8)]).map(({ short }) => short)).toEqual([false]);
  });
  it('takes the place of letters that are drawn like digits and are no word', () => {
    const line = { number: 0, box: [0, 0, 1000, 40] as Box, scale: 1 };
    const put = (text: string) => withNumbers([word(text, 0, 100, 82)], [{ text: '٩٧٬٧٨٧', x0: 12, x1: 112, sure: 0.999 }], line).map((one) => one.text);
    // «٩٧٬٧٨٧» stayed AVVAV.
    expect(put('AVVAV')).toEqual(['٩٧٬٧٨٧']);
    expect(put('LEAVE')).toEqual(['LEAVE']);
  });
});
