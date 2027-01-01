import { describe, expect, it } from 'vitest';
import { DIGIT_CLASSES, DIGIT_EDGE, DIGIT_HEIGHT, digitLine, digitRuns, inReadingOrder, settleAlone, settleLetters, settleRivals, surest, withNumbers, withoutEchoes } from './digits';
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

/** A line with ink from one end to the other. */
const inked = (width: number): GreyLine => ({ ...white(width), data: new Uint8Array(white(width).data.length) });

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
    const runs = digitRuns(answer, 11, inked(22));
    expect(runs.map((r) => r.text)).toEqual(['٥٥٠']);
    expect(runs[0]!.sure).toBeGreaterThan(0.99);
  });
  it('takes no sign where nothing stands', () => {
    // ٧٣ off a scan, and a ١ the network said at the white end of the line: «vy» stayed in its place.
    const line = inked(40);
    for (let y = 0; y < line.height; y += 1) line.data.fill(255, y * 40 + 16, (y + 1) * 40);
    expect(digitRuns(scores([null, '٧', null, '٣', ...Array<null>(15).fill(null), '١']), 20, line).map((r) => r.text)).toEqual(['٧٣']);
  });
  it('finds no number in signs alone, or in digits run into a word', () => {
    expect(digitRuns(scores(['.', null, ' ', '٣', 'x']), 5, inked(10))).toEqual([]);
  });
  describe('a mark it sees but cannot tell from another', () => {
    const classes = DIGIT_CLASSES.length + 1;
    /** `text` with every mark in it as likely each of the marks in `like`. */
    const wavering = (text: string, like = '٬,٫.') => {
      const signs = [...text].flatMap((c) => [c, null]);
      const answer = scores(signs);
      signs.forEach((c, t) => {
        if (c && '٬,٫.،'.includes(c)) [...like].forEach((m, k) => (answer[t * classes + DIGIT_CLASSES.indexOf(m) + 1] = 12 - k / 100));
      });
      return digitRuns(answer, signs.length, inked(2 * signs.length))[0]!;
    };
    it('is told by the digits around it', () => {
      for (const [seen, like, written] of [
        ['٦٦٥,٨٢٦,٩٧', undefined, '٦٦٥٬٨٢٦٫٩٧'],
        ['١٬٢٣٤٬٥٦٧', '٫٬', '١٬٢٣٤٬٥٦٧'],
        ['٤٥٠٬٧٥', '٬٫', '٤٥٠٫٧٥'],
        ['١٢٬٥٠', '٬٫', '١٢٫٥٠'],
        ['٤٨١٬٣٤١٬٥٩', '،٬٫', '٤٨١٬٣٤١٫٥٩'],
      ] as const) {
        const got = wavering(seen, like);
        expect(got.text).toBe(written);
        expect(got.sure).toBeGreaterThan(0.99);
      }
    });
    it('is a fraction before two digits, sure of a comma or not', () => {
      const seen = [...'١٢,٥٠'].flatMap((c) => [c, null]);
      expect(digitRuns(scores(seen), seen.length, inked(2 * seen.length))[0]!.text).toMatch(/^١٢[٫.]٥٠$/);
    });
    it('is left unsure where a thousand and a fraction look the same, or the digits are no amount', () => {
      for (const seen of ['١٢٬٧٥٠', '١٢٣٤٬٥٦٬٧٨', '١٢٬٣٤٬٥٦', '١٢/٣٬٤']) expect(wavering(seen).sure).toBeLessThan(0.5);
    });
    it('is what the others beside it make it, sure or not', () => {
      expect(wavering('٥٩٥٬٢٤٣,٩٨', '،').text).toMatch(/^٥٩٥[٬,]٢٤٣[٫.]٩٨$/);
      for (const as of ['١٢٬٧٥٠', '١٢٫٧٥٠', '١٩٢.١٦٨.١.١']) expect(digitRuns(scores([...as].flatMap((c) => [c, null])), 2 * as.length, inked(4 * as.length))[0]!.text).toBe(as);
      const seen = [...'٥٩٥٬٢٤٣,٩٨'].flatMap((c) => [c, null]);
      expect(digitRuns(scores(seen), seen.length, inked(2 * seen.length))[0]!.text).toMatch(/^٥٩٥٬٢٤٣[٫.]٩٨$/);
    });
    it('is one mark, not two, when it is said to be one and then the other', () => {
      expect(digitRuns(scores(['٥', '٬', ',', '٢', null, '٣', '٤']), 7, inked(14))[0]!.text).toMatch(/^٥[٬,]٢٣٤$/);
    });
  });
  it('says how sure the least sure sign was', () => {
    const answer = scores(['١', null, '٢']);
    answer[2 * (DIGIT_CLASSES.length + 1) + 4] = 12;
    expect(digitRuns(answer, 3, inked(6))[0]!.sure).toBeLessThan(0.6);
  });
});

it('of two looks at a line the surer is taken', () => {
  expect(surest([run('١٢', 0, 40, 0.7)], [run('١٣', 2, 41, 0.95)]).map((r) => r.text)).toEqual(['١٣']);
  expect(surest([run('١٢', 0, 40, 0.95)], [run('١٣', 2, 41, 0.97)]).map((r) => r.text)).toEqual(['١٣']);
  expect(surest([run('١٢', 0, 40, 0.95)], [run('١٢', 2, 41, 0.95), run('٧', 90, 99)]).map((r) => r.text)).toEqual(['١٢', '٧']);
});

describe('numbers in the place of what was read there', () => {
  it('takes the place of the words under it, in order, and keeps the rest', () => {
    const words = [word('المبلغ', 800, 950, 93), word('1165.', 600, 760, 81), word('ريال', 450, 580, 92)];
    expect(said(withNumbers(words, [run('١٢٬٧٥٠', 605, 758)], line))).toBe('المبلغ ١٢٬٧٥٠ ريال');
    // Two numbers read as one word.
    expect(said(withNumbers([word('التاريخ', 800, 950, 93), word('1111', 300, 760)], [run('٢٠٢٦', 300, 500), run('١٥', 600, 760)], line))).toBe('التاريخ ١٥ ٢٠٢٦');
  });
  it('puts a line right that its figures had thrown out of order, a letter\'s dots read as a sign gone', () => {
    // The first line of tests/fixtures/ocr/numbers.pdf as Tesseract read it in the app (2026-12-31).
    const words = [word('١/٠', 10, 97), word(':', 295, 303, 78), word('رقم', 715, 791, 96), word('الطلب', 567, 695, 92), word('4018', 442, 548, 64), word('بتاريخ', 282, 421, 91), word('/.7/7١77', 58, 261, 15)];
    expect(said(withNumbers(words, [run('٤٥١٨', 440, 548), run('١٥/٠٣/٢٠٢٦', 8, 261)], line))).toBe('رقم الطلب ٤٥١٨ بتاريخ ١٥/٠٣/٢٠٢٦');
    const mixed = [word('المورد', 800, 900, 95), word('Room', 500, 580, 95), word('12', 600, 640, 95), word('B', 660, 690, 95), word('1111', 300, 400)];
    expect(said(withNumbers(mixed, [run('٢٣٤٥', 300, 400)], line))).toBe('المورد Room 12 B ٢٣٤٥');
  });
  it('is not taken when the network was not sure', () => {
    const words = [word('1165', 600, 760)];
    expect(withNumbers(words, [run('١٢٧', 605, 758, 0.55)], line)).toEqual(words);
    expect(withNumbers(words, [run('٧', 605, 758, 0.95)], line)).toEqual(words);
  });
  it('never takes the place of a word, or of a Latin number that looks the same', () => {
    for (const words of [[word('المبلغ', 600, 760, 93)], [word('11', 600, 760, 95)], [word('المبلغ:12', 300, 760, 60)]])
      expect(withNumbers(words, [run('١١', 605, 758)], line)).toEqual(words);
  });
  it('takes the place of a half read Latin number only when it is quite sure', () => {
    expect(said(withNumbers([word('40,330.12', 600, 760, 72)], [run('٤٠،٣٣٠', 605, 758, 0.63)], line))).toBe('40,330.12');
    expect(said(withNumbers([word('4018', 600, 760, 71)], [run('٤٥١٨', 605, 758, 0.95)], line))).toBe('٤٥١٨');
    expect(said(withNumbers([word('15/07/7077', 600, 760, 5)], [run('١٥/٠٣/٢٠٢٦', 605, 758, 0.7)], line))).toBe('١٥/٠٣/٢٠٢٦');
  });
  it('is not taken from dirt: of the digits a speck looks like, it has to be as sure as print is', () => {
    for (const [text, sure] of [['٠٠١', 0.91], ['١١٥٠', 0.69], ['٥١٥', 0.95]] as const) expect(withNumbers([], [run(text, 300, 400, sure)], line)).toEqual([]);
    expect(said(withNumbers([], [run('١٥٠', 300, 400, 0.98)], line))).toBe('١٥٠');
    expect(said(withNumbers([], [run('٢٥٠', 300, 400, 0.7)], line))).toBe('٢٥٠');
    expect(said(withNumbers([], [run('٦٦٥٬٥٥٩٫٦٠', 300, 600, 0.9)], line))).toBe('٦٦٥٬٥٥٩٫٦٠');
  });

  it('is added where nothing was read, but not one digit alone', () => {
    const words = [word('الهاتف', 800, 950, 93), word('شكرا', 100, 200, 93)];
    expect(said(withNumbers(words, [run('٠٥٠١٢٣٤٥٦٧', 300, 700)], line))).toBe('الهاتف ٠٥٠١٢٣٤٥٦٧ شكرا');
    expect(withNumbers(words, [run('١', 300, 310)], line)).toEqual(words);
  });
});

describe('letters of the same shape', () => {
  it('give way to the number alone in a cell that was read as them', () => {
    for (const [read, confidence, number] of [['\u200Fلا\u200E', 82, '٧'], ['الا', 87, '٧١'], ['AV', 92, '٨٧'], ['Vo', 85, '٧٥'], ['aq', 91, '٩٩'], ['vo', 97, '٧٥'], ['ال١', 88, '٧١']] as const)
      expect(said(withNumbers([word(read, 300, 340, confidence)], [run(number, 300, 338, 1)], line))).toBe(number);
  });
  it('give way when they are an unsure word in the place of a longer number, or the number in pieces', () => {
    expect(said(withNumbers([word('كل', 300, 340, 66)], [run('٣٫١٤', 300, 338, 1)], line))).toBe('٣٫١٤');
    expect(said(withNumbers([word('0-لا', 300, 340, 80)], [run('٧-٥', 300, 338, 1)], line))).toBe('٧-٥');
    expect(said(withNumbers([word('0', 300, 312, 91), word('2', 320, 340, 86)], [run('٠٫٥', 300, 340, 0.82)], line))).toBe('٠٫٥');
    expect(said(withNumbers([word('كل', 300, 340, 90)], [run('٣٫١٤', 300, 338, 1)], line))).toBe('كل');
    expect(said(withNumbers([word('كل', 300, 340, 66)], [run('٣٫١٤', 300, 338, 0.98)], line))).toBe('كل');
  });
  it('stay where the network is not as sure, or the word is longer than the number', () => {
    for (const [read, confidence, number, sure] of [['OV', 84, '٥٧', 0.97], ['TV', 95, '٤٧', 1], ['Vo', 96, '٧٥', 0.91], ['AV', 96, '٨٧', 1], ['لا', 93, '٧', 0.9], ['لا', 93, '١', 1], ['هو', 90, '٧', 1]] as const) {
      const words = [word(read, 300, 340, confidence)];
      expect(withNumbers(words, [run(number, 300, 338, sure)], line)).toEqual(words);
    }
    const words = [word('لا', 300, 400, 90)];
    expect(withNumbers(words, [run('٧', 300, 330, 1)], line)).toEqual(words);
  });
});

describe('numbers seen and not taken', () => {
  const at = (number: number, x0 = 300) => ({ number, box: [x0, 60 * number, x0 + 30, 60 * number + 40] as [number, number, number, number], scale: 1 });
  /** Cells of a page, each a run the network read in it with nothing under. */
  const page = (cells: [string, number, number?][]) => {
    const unsure: LineWord[] = [];
    const byLine = cells.map(([text, sure, x0], k) => withNumbers([], [run(text, 0, 30, sure)], at(k, x0), unsure));
    return settleAlone(byLine, unsure);
  };
  it('are taken where a column of numbers stands above or under them', () => {
    const { byLine, unclear } = page([['٣', 1], ['١', 1], ['٥', 1], ['٦', 0.99]]);
    expect(byLine.map(said)).toEqual(['٣', '١', '٥', '٦']);
    expect(unclear).toBe(0);
  });
  it('are counted, not guessed, where they stand alone or the print is unclear', () => {
    expect(page([['٣', 1], ['١', 1, 700]])).toMatchObject({ byLine: [[{ text: '٣' }], []], unclear: 1 });
    expect(page([['٣', 1], ['١', 0.95], ['١٥٠', 0.8]])).toMatchObject({ byLine: [[{ text: '٣' }], [], []], unclear: 2 });
    // Hardly seen at all: dirt, and nobody is troubled with it.
    expect(page([['٣', 1], ['١', 0.6], ['٠٠', 0.4]]).unclear).toBe(0);
  });
});

describe('a cell that could be a number or a letter', () => {
  const column = (...cells: [string, number?][]) => {
    const lines = cells.map(([text, x = 300], k): LineWord[] => [{ text, box: [x, 60 * k, x + 40, 60 * k + 40], confidence: 95, line: k }]);
    const { byLine, unclear } = settleLetters(lines);
    return [byLine.map(said).join(' '), unclear];
  };
  it('is what the others above and under it are', () => {
    expect(column(['٧'], ['١٧'], ['A4'], ['XL'], ['١٢', 700], ['OK'])).toEqual(['V IV A4 XL ١٢ OK', 0]);
    expect(column(['٧'], ['١٧'], ['٨'], ['٣٤'], ['A4'])).toEqual(['٧ ١٧ ٨ ٣٤ A4', 0]);
    expect(column(['٣'], ['1'], ['٨'])).toEqual(['٣ ١ ٨', 0]);
    expect(column(['٣'], ['1'], ['٨'], ['25'])).toEqual(['٣ 1 ٨ 25', 0]);
  });
  it('is a number where the letters beside it are made of numbers too', () => {
    // Twelve sevens in a column were all made V, IV and Vo for one «AV» among them.
    expect(column(['٧'], ['١٧'], ['AV'], ['VI'], ['٧٥'])).toEqual(['٧ ١٧ AV VI ٧٥', 3]);
    expect(column(['٧'], ['AV'], ['٢'])).toEqual(['٧ AV ٢', 0]);
  });
  it('is told of where nothing says which', () => {
    expect(column(['٧'], ['قلم', 700])).toEqual(['٧ قلم', 1]);
    expect(column(['٧'], ['٢٠٢٦', 700])).toEqual(['٧ ٢٠٢٦', 0]);
  });
});

it('letters the English model was sure of are a number among numbers, and letters among letters', () => {
  const cell = (text: string, at: number, confidence = 97): LineWord => ({ text, box: [0, at * 100, 60, at * 100 + 40], confidence, line: at });
  const settle = (...texts: string[]) => {
    // `line` is the one of the sheet a word was last read on, not the page's.
    const byLine = texts.map((text, k) => [{ ...cell(text, k), line: 0 }]);
    const rivals: LineWord[] = [];
    texts.forEach((text, k) => {
      if (/^(?:AV|ينه)$/.test(text)) byLine[k] = withNumbers(byLine[k]!, [run('٨٧', 0, 60, 0.985)], { number: k, box: [0, k * 100, 60, k * 100 + 40], scale: 1 }, [], rivals);
    });
    return settleRivals(byLine, rivals).map(said).join(' ');
  };
  expect(settle('٣', 'AV', '٩٩')).toBe('٣ ٨٧ ٩٩');
  expect(settle('XL', 'AV', 'M6')).toBe('XL AV M6');
  expect(settle('قلم', 'AV')).toBe('قلم AV');
  // A word is one of letters unless nothing but numbers stands above and under it.
  expect(settle('٣', 'ينه', '٩٩', '١٢')).toBe('٣ ٨٧ ٩٩ ١٢');
  expect(settle('٣', 'ينه', '٩٩', 'ينه', '١٢')).toBe('٣ ٨٧ ٩٩ ٨٧ ١٢');
  expect(settle('٣', 'ينه', '٩٩', '١٢', 'قلم')).toBe('٣ ينه ٩٩ ١٢ قلم');
});

it('a line far too long to be text is not looked at', () => {
  expect(digitLine(white(5000, 20), [0, 0, 5000, 20], false)).toBeNull();
  expect(digitLine(white(400, 20), [0, 0, 400, 20], true)!.line.width).toBe(800 + 2 * DIGIT_EDGE);
});

it('a word given twice, whole and in part over the same letters, is one', () => {
  expect(said(withoutEchoes([word('كبير', 0, 100), word('دفتر', 110, 210), word('كبي', 36, 70)]))).toBe('دفتر كبير');
  // The same letters elsewhere on the line are a word of their own.
  expect(said(withoutEchoes([word('من', 300, 340), word('منتج', 100, 200)]))).toBe('من منتج');
  // Two lines of print cut as one.
  const two = ['شركة', 'زود', 'للتطوير', 'الطرف', 'الأول', 'شر'];
  expect(withoutEchoes(two.map((text, k) => word(text, 500 - 100 * (k % 5), 590 - 100 * (k % 5))))).toHaveLength(6);
});
