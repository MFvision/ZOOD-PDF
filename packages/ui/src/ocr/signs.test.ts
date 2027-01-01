import { describe, expect, it } from 'vitest';
import type { GreyLine } from './lines';
import { rangesInOrder, withSigns } from './signs';

describe('the signs between the digits', () => {
  /** Digits drawn as bars 20 high standing on row 30, and dots at `dots` ([x, bottom, size, width]). */
  const cell = (bars: number, dots: [number, number, number, number?][]): GreyLine => {
    const page: GreyLine = { width: 40 + 16 * bars, height: 44, data: new Uint8Array((40 + 16 * bars) * 44).fill(255) };
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y += 1) page.data.fill(0, y * page.width + x0, y * page.width + x1);
    };
    for (let k = 0; k < bars; k += 1) ink(10 + 16 * k, 10, 16 + 16 * k, 30);
    for (const [x, bottom, size, width] of dots) ink(x, bottom - size, x + (width ?? size), bottom);
    return page;
  };
  const signed = (page: GreyLine, text: string) => withSigns(page, { text, box: [4, 0, page.width - 4, 44], confidence: 90, line: 0 });
  const read = (page: GreyLine, text: string) => signed(page, text).word.text;
  it('are put back where they stand in the print', () => {
    expect(read(cell(3, [[35, 30, 3]]), '911')).toBe('91.1');
    expect(read(cell(3, [[19, 30, 3]]), '711')).toBe('7.11');
    expect(read(cell(2, [[19, 30, 3]]), '3:1')).toBe('3.1');
    expect(read(cell(2, [[18, 22, 2, 6]]), '57')).toBe('5-7');
    expect(read(cell(4, [[35, 30, 3], [35, 20, 3]]), '1030')).toBe('10:30');
    expect(read(cell(4, [[19, 35, 5]]), '1200')).toBe('1,200');
    // A comma no amount has there.
    expect(read(cell(2, [[19, 30, 3]]), '7,5')).toBe('7.5');
    // Read as a digit of its own.
    expect(read(cell(3, [[35, 30, 3]]), '2155')).toBe('21.5');
    expect(read(cell(3, [[35, 30, 3]]), '9959')).toBe('99.9');
  });
  it('are a stroke where the shape between the digits leans', () => {
    /** Two digits with a stroke between them, `lean` pixels from its foot to its top. */
    const parted = (lean: number, text: string) => {
      const page = cell(3, []);
      for (let y = 10; y < 30; y += 1) {
        page.data.fill(255, y * page.width + 17, y * page.width + 41);
        const x = 25 + Math.round((lean * (29 - y)) / 19);
        page.data.fill(0, y * page.width + x, y * page.width + x + 3);
      }
      return read(page, text);
    };
    expect(parted(8, '12')).toBe('1/2');
    expect(parted(8, '1/2')).toBe('1/2');
    expect(parted(8, '1-2')).toBe('1/2');
    // Made a digit of, it is a stroke all the same; a 1 in italics leans less, and stays.
    expect(parted(8, '172')).toBe('1/2');
    expect(parted(8, '142')).toBe('142');
    expect(parted(4, '112')).toBe('112');
    // Upright, it is a digit nobody read, or a rule: the number stays as it was.
    expect(parted(0, '12')).toBe('12');
  });
  it('are not made of a speck elsewhere, or where the digits are not all told apart', () => {
    expect(read(cell(3, []), '911')).toBe('911');
    expect(read(cell(3, [[19, 35, 5], [35, 30, 3]]), '99.9')).toBe('99.9');
    expect(read(cell(4, [[19, 30, 3]]), '1,200')).toBe('1,200');
    expect(read(cell(2, [[19, 30, 3], [19, 18, 3]]), '3:1')).toBe('3:1');
    expect(read(cell(3, [[35, 18, 3]]), '911')).toBe('911');
    expect(read(cell(3, [[3, 30, 3]]), '911')).toBe('911');
    expect(read(cell(3, [[35, 30, 3]]), '91111')).toBe('91111');
    expect(read(cell(3, []), '9111')).toBe('9111');
    expect(read(cell(3, [[35, 30, 3]]), '9-11')).toBe('9-11');
  });
});


it('a digit left out of its box is seen in its cell', () => {
  const page: GreyLine = { width: 100, height: 44, data: new Uint8Array(4400).fill(255) };
  for (const x of [10, 26, 42]) for (let y = 10; y < 30; y += 1) page.data.fill(0, y * 100 + x, y * 100 + x + 6);
  const word = { text: '11', box: [24, 0, 52, 44] as [number, number, number, number], confidence: 95, line: 0 };
  expect(withSigns(page, word).unclear).toBe(false);
  expect(withSigns(page, word, [4, 0, 60, 44]).unclear).toBe(true);
});

it('a digit missing or made up is noticed by the shapes in the print', () => {
  const page: GreyLine = { width: 100, height: 44, data: new Uint8Array(4400).fill(255) };
  const bar = (x: number, wide: number) => {
    for (let y = 10; y < 30; y += 1) page.data.fill(0, y * 100 + x, y * 100 + x + wide);
  };
  for (const x of [10, 26, 42]) bar(x, 6);
  const off = (text: string) => withSigns(page, { text, box: [4, 0, 96, 44], confidence: 58, line: 0 }).unclear;
  expect(off('17')).toBe(true);
  expect(off('147')).toBe(false);
  expect(off('1147')).toBe(true);
  // Digits that touch are fewer shapes, and a word is not a number.
  bar(58, 20);
  expect(off('11,475')).toBe(false);
  expect(off('Ro')).toBe(false);
});

it('a range is written from its beginning where the line is read from the right', () => {
  const read = (...texts: string[]) => rangesInOrder(texts.map((text) => ({ text, box: [0, 0, 10, 10], confidence: 90, line: 0 }))).map((w) => w.text).join(' ');
  expect(read('من', '7-5', 'أيام')).toBe('من 5-7 أيام');
  expect(read('٧-٥')).toBe('٥-٧');
  // On its own in Latin digits it stands as printed, and so does a phone's number.
  expect(read('7-5')).toBe('7-5');
  expect(read('هاتف', '050-1234567')).toBe('هاتف 050-1234567');
  expect(read('من', '5-7', 'أيام')).toBe('من 5-7 أيام');
});

it('a telephone number is written from the group that begins with 0, where print set that on the right', () => {
  const read = (...texts: string[]) => rangesInOrder(texts.map((text) => ({ text, box: [0, 0, 10, 10], confidence: 90, line: 0 }))).map((w) => w.text).join(' ');
  expect(read('٣٣٤٤-٢٢٢-٠١١')).toBe('٠١١-٢٢٢-٣٣٤٤');
  expect(read('هاتف', '١٢٣٤٥٦٧-٠٥٠')).toBe('هاتف ٠٥٠-١٢٣٤٥٦٧');
  expect(read('هاتف', '3344-222-011')).toBe('هاتف 011-222-3344');
  // Already from its beginning, nothing to tell by, or in an English line.
  for (const text of ['٠١١-٢٢٢-٣٣٤٤', '٠٥٠-١٢٣٤٥٦٧', '٦٠٨-٠١٠١-٦٧٥١٩', '٠١١-٢٢٢-٠٣٣', '3344-222-011']) expect(read(text)).toBe(text);
  // A date in the digits of Arabic has its day first; one in the others may be written either way.
  expect(read('٢٠٢٧-٠٢-٠١')).toBe('٠١-٠٢-٢٠٢٧');
  expect(read('بتاريخ', '2027-02-01')).toBe('بتاريخ 2027-02-01');
});

it('a number after a Latin word stands as it is read, whatever Arabic the line has', () => {
  const read = (said: string) => rangesInOrder(said.split(' ').map((text) => ({ text, box: [0, 0, 10, 10], confidence: 90, line: 0 }))).map((w) => w.text).join(' ');
  for (const said of ['المرجع Ref 2026-045', 'أمر الشراء PO 4500-012', 'الفاتورة Invoice 2026-012 مدفوعة', 'عقد الصيانة ZOOD 2026-045', 'طابعة المكتب HP 1320-05', 'رقم العقد (CN 2026-014) ساري', 'المقاس Size 12-10', 'الطلب PO 2 : 4500-012']) expect(read(said)).toBe(said);
  // The last word with letters decides; digits of Arabic are set from the right beside any.
  expect(read('مكتب ZOOD هاتف 3344-222-011')).toBe('مكتب ZOOD هاتف 011-222-3344');
  expect(read('مكتب ZOOD مدة 7-5 أيام')).toBe('مكتب ZOOD مدة 5-7 أيام');
  expect(read('هاتف Tel ٣٣٤٤-٢٢٢-٠١١')).toBe('هاتف Tel ٠١١-٢٢٢-٣٣٤٤');
});

it('a long number is turned only right after an Arabic word, and not beside a Latin one on its left', () => {
  const read = (...words: [string, number][]) => rangesInOrder(words.map(([text, x]) => ({ text, box: [x, 0, x + 10, 10], confidence: 90, line: 0 }))).map((w) => w.text).join(' ');
  // The reader gives the words of «كتاب ISBN 978-603-04» in this order too.
  expect(read(['كتاب', 2191], ['978-603-04', 1878], ['ISBN', 1732])).toBe('كتاب 978-603-04 ISBN');
  // «PO», and «Invoice», were read as figures.
  expect(read(['8800-012', 2052], ['00', 1957], ['أمر', 1876], ['شراء', 1774])).toBe('8800-012 00 أمر شراء');
  expect(read(['الفاتورة', 900], ['111170106', 600], ['2026-012', 700], ['مدفوعة', 400])).toBe('الفاتورة 111170106 2026-012 مدفوعة');
  expect(read(['الفاتورة', 900], ['2026-012', 700], ['111170106', 600], ['مدفوعة', 400])).toBe('الفاتورة 2026-012 111170106 مدفوعة');
  // Two telephones side by side are each turned.
  expect(read(['هاتف', 900], ['3344-222-011', 700], ['7788-222-011', 400])).toBe('هاتف 011-222-3344 011-222-7788');
  // A sign of its own between them parts nothing.
  expect(read(['فاكس', 900], [':', 880], ['5566-444-011', 700])).toBe('فاكس : 011-444-5566');
});

it('a 1 that was read for two is put back where two stand', () => {
  /** Digits 20 high, each `wide` or thin (a 1), and the signs after them. */
  const drawn = (print: string, rule: boolean | 'corner' = false): GreyLine => {
    const page: GreyLine = { width: 30 + 20 * print.length, height: 44, data: new Uint8Array((30 + 20 * print.length) * 44).fill(255) };
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y += 1) page.data.fill(0, y * page.width + x0, y * page.width + x1);
    };
    let x = 12;
    for (const c of print) {
      if (c === '/') for (let y = 10; y < 30; y += 1) ink(x + Math.round((8 * (29 - y)) / 19), y, x + Math.round((8 * (29 - y)) / 19) + 2, y + 1);
      else if (c === ',') ink(x, 28, x + 3, 35);
      else if (c === '.') ink(x, 27, x + 3, 30);
      else if (c !== ' ') ink(x, 10, x + (c === '1' ? 6 : 13), 30);
      x += c === '/' ? 14 : c === '1' || c === ',' || c === '.' ? 10 : 17;
    }
    if (rule === true) ink(4, 4, 6, 40);
    if (rule === 'corner') {
      ink(0, 0, 2, 44);
      ink(0, 42, page.width, 44);
    }
    return page;
  };
  const read = (page: GreyLine, text: string) => {
    const { word, unclear } = withSigns(page, { text, box: [2, 0, page.width - 2, 44], confidence: 90, line: 0 }, [0, 0, page.width, 44]);
    return [word.text, unclear];
  };
  expect(read(drawn('11/11/2026'), '1/11/2026')).toEqual(['11/11/2026', true]);
  expect(read(drawn('11/12/2026'), '1/12/2026')).toEqual(['11/12/2026', true]);
  expect(read(drawn('1,111.11'), '11111')).toEqual(['1,111.11', true]);
  expect(read(drawn('1100'), '100')).toEqual(['1100', true]);
  // Strokes alone are read as letters. Real ones are wide, and stay.
  expect(read(drawn('11,111'), 'nm')).toEqual(['11,111', true]);
  expect(read(drawn('111'), 'm')).toEqual(['111', true]);
  expect(read(drawn('11,111'), '11آ11')).toEqual(['11,111', true]);
  expect(read(drawn('11/11/11'), '1]11')).toEqual(['11/11/11', true]);
  expect(read(drawn('101'), '1آ1')).toEqual(['1آ1', true]);
  expect(read(drawn('00'), 'mm')).toEqual(['mm', false]);
  // Its parts in turned order, or a stroke taken for another digit: where the thin ones stand tells.
  expect(read(drawn('110'), '10آ1')).toEqual(['110', true]);
  expect(read(drawn('11,100.00'), '11,700.00')).toEqual(['11,100.00', true]);
  expect(read(drawn('17'), '17')).toEqual(['17', false]);
  // The point was read as a 1, and the 1 beside it as a 2.
  expect(read(drawn('211.10'), '212110')).toEqual(['211.10', true]);
  expect(read(drawn('211.10'), '211110')).toEqual(['211.10', false]);
  // Two rules that meet are one piece of ink, as large as the cell: a 7 that came of 71 stood.
  expect(read(drawn('71', 'corner'), '7')).toEqual(['71', true]);
  expect(read(drawn('71', 'corner'), '71')).toEqual(['71', false]);
  // Two numbers in one cell were saved as one; a phone number in groups may be.
  expect(read(drawn('12 15'), '1215')).toEqual(['1215', true]);
  expect(read(drawn('050 123 4567'), '0501234567')).toEqual(['0501234567', false]);
  // Another digit is missing, or a rule of the table stands beside the number: it stays, and is told of.
  expect(read(drawn('911'), '11')).toEqual(['11', true]);
  expect(read(drawn('12', true), '12')[0]).toBe('12');
});

it('brackets are told by their bend, and a line of the table is no part of the number', () => {
  const page = (rule: boolean, digits: readonly (readonly [number, number])[] = [[24, 6], [34, 6], [44, 13], [61, 13]]): GreyLine => {
    const [width, height] = [150, 48];
    const out: GreyLine = { width, height, data: new Uint8Array(width * height).fill(255) };
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y += 1) out.data.fill(0, y * width + x0, y * width + x1);
    };
    const bracket = (x: number, turned: boolean) => {
      for (let y = 9; y < 37; y += 1) {
        const bend = Math.round(6 * (1 - ((y - 22.5) / 14) ** 2));
        ink(x + (turned ? bend : 6 - bend), y, x + (turned ? bend : 6 - bend) + 3, y + 1);
      }
    };
    if (rule) ink(3, 0, 5, height);
    else bracket(8, false);
    for (const [x, wide] of digits) ink(x, 12, x + wide, 32);
    if (!rule) bracket(80, true);
    return out;
  };
  const read = (rule: boolean, text: string, digits?: readonly (readonly [number, number])[]) => {
    const at = page(rule, digits);
    const { word, unclear } = withSigns(at, { text, box: [2, 0, at.width - 2, at.height], confidence: 90, line: 0 }, [0, 0, at.width, at.height]);
    return [word.text, unclear];
  };
  // Saved as «)1100(» and «(11».
  expect(read(false, ')1100(')).toEqual(['(1100)', false]);
  expect(read(false, '(1100')).toEqual(['(1100)', false]);
  expect(read(false, '(100)')).toEqual(['(1100)', true]);
  expect(read(false, '1100')).toEqual(['(1100)', true]);
  // «(01)» and «(0)» came of (11): told of.
  expect(read(false, '(01)', [[44, 6], [61, 6]])).toEqual(['(01)', true]);
  expect(read(false, '(0)', [[44, 6], [61, 6]])).toEqual(['(0)', true]);
  expect(read(false, '(11)', [[44, 6], [61, 6]])).toEqual(['(11)', false]);
  // 110 was saved as 10 out of a cell with lines round it, and nothing said so.
  expect(read(true, '100')).toEqual(['1100', true]);
  expect(read(true, '1100')).toEqual(['1100', false]);
});

it('an Arabic number short of a stroke is made whole, or told of', () => {
  const page: GreyLine = { width: 60, height: 44, data: new Uint8Array(60 * 44).fill(255) };
  for (const x of [20, 32]) for (let y = 12; y < 32; y += 1) page.data.fill(0, y * 60 + x, y * 60 + x + 5);
  const read = (text: string) => {
    const { word, unclear } = withSigns(page, { text, box: [2, 0, 58, 44], confidence: 95, line: 0 }, [0, 0, 60, 44]);
    return [word.text, unclear];
  };
  expect([read('١'), read('١١'), read('٦')]).toEqual([['١١', true], ['١١', false], ['٦', true]]);
});
