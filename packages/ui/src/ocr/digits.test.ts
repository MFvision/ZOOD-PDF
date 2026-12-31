import { describe, expect, it } from 'vitest';
import { DIGIT_CLASSES, DIGIT_EDGE, DIGIT_HEIGHT, digitLine, digitRuns, inReadingOrder, surest, withNumbers } from './digits';
import type { DigitRun } from './digits';
import type { GreyLine, LineWord } from './lines';

const white = (width: number, height = DIGIT_HEIGHT): GreyLine => ({ width, height, data: new Uint8Array(width * height).fill(255) });

/** The network's answer as it would come for `signs`: `null` where it says nothing new. */
function scores(signs: (string | null)[], strength = 12): Float32Array {
  const classes = DIGIT_CLASSES.length + 1;
  const out = new Float32Array(signs.length * classes);
  signs.forEach((sign, t) => (out[t * classes + (sign === null ? 0 : DIGIT_CLASSES.indexOf(sign) + 1)] = strength));
  return out;
}

const word = (text: string, x0: number, x1: number, confidence = 40): LineWord => ({ text, box: [x0, 0, x1, 40], confidence, line: 0 });
const run = (text: string, x0: number, x1: number, sure = 0.99): DigitRun => ({ text, x0: x0 + DIGIT_EDGE, x1: x1 + DIGIT_EDGE, sure });
const line = { number: 0, box: [0, 0, 1000, 40] as [number, number, number, number], scale: 1 };
const said = (words: LineWord[]) => words.map((w) => w.text).join(' ');

describe('a number as written, from how it stands on the page', () => {
  it('keeps the digits from the left and puts outer signs where a right-to-left line has them', () => {
    for (const [seen, written] of [
      ['١٥/٠٣/٢٠٢٦', '١٥/٠٣/٢٠٢٦'],
      ['٠٥٠-١٢٣٤٥٦٧', '٠٥٠-١٢٣٤٥٦٧'],
      ['١٢٬٧٥٠٫٥٠', '١٢٬٧٥٠٫٥٠'],
      ['%٢٥', '٢٥٪'],
      ['(٣)', '(٣)'],
      ['.٣', '٣.'],
      ['٥٠٠-', '-٥٠٠'],
      ['+٩٦٦٥٠', '+٩٦٦٥٠'],
      ['٩٦٦٥٠+', '+٩٦٦٥٠'],
      ['١٢۴', '۱۲۴'],
    ])
      expect(inReadingOrder(seen!)).toBe(written);
  });
});

describe('the numbers in what the network says', () => {
  it('takes a repeated digit once, two with a pause between them twice, and leaves words out', () => {
    const answer = scores(['x', null, ' ', '٥', '٥', null, '٥', '٠', null, ' ', 'x']);
    const runs = digitRuns(answer, 11, white(22));
    expect(runs.map((r) => r.text)).toEqual(['٥٥٠']);
    expect(runs[0]!.sure).toBeGreaterThan(0.99);
  });
  it('finds no number in signs alone, or in digits run into a word', () => {
    expect(digitRuns(scores(['.', null, ' ', '٣', 'x']), 5, white(10))).toEqual([]);
  });
  it('says how sure the least sure sign was', () => {
    const answer = scores(['١', null, '٢']);
    answer[2 * (DIGIT_CLASSES.length + 1) + 4] = 12;
    expect(digitRuns(answer, 3, white(6))[0]!.sure).toBeLessThan(0.6);
  });
});

it('of two looks at a line the surer is taken, and neither when they are sure of different things', () => {
  expect(surest([run('١٢', 0, 40, 0.7)], [run('١٣', 2, 41, 0.95)]).map((r) => r.text)).toEqual(['١٣']);
  expect(surest([run('١٢', 0, 40, 0.95)], [run('١٣', 2, 41, 0.97)])).toEqual([]);
  expect(surest([run('١٢', 0, 40, 0.95)], [run('١٢', 2, 41, 0.95), run('٧', 90, 99)]).map((r) => r.text)).toEqual(['١٢', '٧']);
});

describe('numbers in the place of what was read there', () => {
  it('takes the place of the words under it, in order, and keeps the rest', () => {
    const words = [word('المبلغ', 800, 950, 93), word('1165.', 600, 760, 81), word('ريال', 450, 580, 92)];
    expect(said(withNumbers(words, [run('١٢٬٧٥٠', 605, 758)], line))).toBe('المبلغ ١٢٬٧٥٠ ريال');
    // Two numbers read as one word.
    expect(said(withNumbers([word('التاريخ', 800, 950, 93), word('1111', 300, 760)], [run('٢٠٢٦', 300, 500), run('١٥', 600, 760)], line))).toBe('التاريخ ١٥ ٢٠٢٦');
  });
  it('is not taken when the network was not sure', () => {
    const words = [word('1165', 600, 760)];
    expect(withNumbers(words, [run('١٢٧', 605, 758, 0.6)], line)).toEqual(words);
    expect(withNumbers(words, [run('٧', 605, 758, 0.95)], line)).toEqual(words);
  });
  it('never takes the place of a word, or of a Latin number that looks the same', () => {
    for (const words of [[word('المبلغ', 600, 760, 93)], [word('11', 600, 760, 95)], [word('المبلغ:12', 300, 760, 60)]])
      expect(withNumbers(words, [run('١١', 605, 758)], line)).toEqual(words);
  });
  it('is added where nothing was read, but not one digit alone', () => {
    const words = [word('الهاتف', 800, 950, 93), word('شكرا', 100, 200, 93)];
    expect(said(withNumbers(words, [run('٠٥٠١٢٣٤٥٦٧', 300, 700)], line))).toBe('الهاتف ٠٥٠١٢٣٤٥٦٧ شكرا');
    expect(withNumbers(words, [run('١', 300, 310)], line)).toEqual(words);
  });
});

it('a line far too long to be text is not looked at', () => {
  expect(digitLine(white(5000, 20), [0, 0, 5000, 20], false)).toBeNull();
  expect(digitLine(white(400, 20), [0, 0, 400, 20], true)!.line.width).toBe(800 + 2 * DIGIT_EDGE);
});
