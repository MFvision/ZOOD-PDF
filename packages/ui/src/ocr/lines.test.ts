import { describe, expect, it } from 'vitest';
import {
  asksEnglish,
  betterReading,
  betterTurned,
  SHEET_GAP,
  SHEET_LINE,
  SHEET_MARGIN,
  SHEET_MAX_PIXELS,
  buildSheet,
  clearAgain,
  detectSize,
  detectorInput,
  doubtful,
  flattenLine,
  maybeEleven,
  mergeEnglish,
  missesDigit,
  numbersOnly,
  readingOrder,
  regionsOf,
  saysAnything,
  scaleBoxes,
  sheetChunks,
  sheetLine,
  standsOnEnd,
  strengthenLine,
  toPage,
  toPgm,
  turnedBack,
  unreadLines,
  withPoint,
} from './lines';
import type { Box, GreyLine, LineWord } from './lines';

describe('the detector input', () => {
  it('is the page scaled to at most 1600 on its longest side, in multiples of 32', () => {
    expect(detectSize(2480, 3508)).toEqual({ width: 1120, height: 1600 });
    expect(detectSize(100, 50)).toEqual({ width: 96, height: 64 });
  });

  it('is channels first and normalized as PaddleOCR trained it', () => {
    const input = detectorInput(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
    expect(input.length).toBe(6);
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229);
    expect(input[1]).toBeCloseTo((0 - 0.485) / 0.229);
    expect(input[3]).toBeCloseTo((1 - 0.456) / 0.224);
  });
});

describe('regions of the probability map', () => {
  it('finds each line once, grown back to its full height', () => {
    const width = 100;
    const height = 40;
    const prob = new Float32Array(width * height);
    // Two lines' shrunk cores: rows 5..8 and 25..28, columns 10..89.
    for (const top of [5, 25]) for (let y = top; y < top + 4; y += 1) for (let x = 10; x < 90; x += 1) prob[y * width + x] = 0.9;
    const boxes = regionsOf(prob, width, height);
    expect(boxes).toHaveLength(2);
    const [a] = readingOrder(boxes);
    // Grown by area × 1.6 / perimeter: 320 × 1.6 / 168 ≈ 3 px each way.
    expect(a![1]).toBeCloseTo(5 - 3.05, 1);
    expect(a![3]).toBeCloseTo(9 + 3.05, 1);
  });

  it('leaves out specks and faint regions', () => {
    const prob = new Float32Array(50 * 50);
    prob[0] = 0.9;
    for (let y = 10; y < 20; y += 1) for (let x = 10; x < 40; x += 1) prob[y * 50 + x] = 0.35;
    expect(regionsOf(prob, 50, 50)).toEqual([]);
  });

  it('scales boxes back to the page', () => {
    expect(scaleBoxes([[1, 2, 3, 4]], 2, 3)).toEqual([[2, 6, 6, 12]]);
  });
});

describe('reading order', () => {
  it('goes down the page, and right to left along a line for Arabic', () => {
    const right: Box = [60, 10, 90, 30];
    const left: Box = [10, 12, 40, 31];
    const below: Box = [10, 50, 90, 70];
    expect(readingOrder([below, left, right])).toEqual([right, left, below]);
    expect(readingOrder([below, left, right], false)).toEqual([left, right, below]);
  });
});

describe('evening out a line', () => {
  it('turns shaded paper white and keeps the ink dark', () => {
    const width = 60;
    const height = 10;
    const data = new Uint8Array(width * height);
    // Paper going from 120 (in shadow) to 150, a stroke of ink at half the paper's brightness.
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        const paper = 120 + 0.5 * x;
        data[y * width + x] = y >= 4 && y < 6 ? paper / 2 : paper;
      }
    const line: GreyLine = { width, height, data };
    flattenLine(line);
    for (let x = 0; x < width; x += 1) {
      expect(data[x]).toBeGreaterThan(225);
      expect(data[5 * width + x]).toBeLessThan(140);
    }
  });
});

describe('the sheet', () => {
  const page: GreyLine = { width: 200, height: 100, data: new Uint8Array(200 * 100).fill(200) };
  const boxes: Box[] = [
    [20, 10, 180, 30],
    [50, 60, 150, 90],
  ];

  it('stacks the lines at one height, right-aligned, with white between them', () => {
    const { sheet, placements } = buildSheet(page, boxes);
    expect(placements).toHaveLength(2);
    expect(sheet.height).toBe(2 * SHEET_MARGIN + 2 * (SHEET_LINE + SHEET_GAP));
    expect(placements[0]!.scale).toBeCloseTo(SHEET_LINE / 20);
    // Right-aligned: both lines end at the same place.
    expect(placements[0]!.x + placements[0]!.width).toBe(placements[1]!.x + placements[1]!.width);
    // The gap is white; the evened-out page is white too.
    expect(sheet.data[0]).toBe(255);
  });

  it('puts a word read off the sheet back where it was on the page', () => {
    const { placements } = buildSheet(page, boxes);
    const second = placements[1]!;
    const word: Box = [second.x + 10 * second.scale, second.y + 5, second.x + 40 * second.scale, second.y + 30];
    expect(sheetLine(word)).toBe(1);
    const back = toPage(word, placements)!;
    expect(back[0]).toBeCloseTo(60);
    expect(back[2]).toBeCloseTo(90);
    expect([back[1], back[3]]).toEqual([60, 90]);
  });

  it('is handed to Tesseract as a PGM', () => {
    const pgm = toPgm({ width: 2, height: 1, data: new Uint8Array([0, 255]) });
    expect(new TextDecoder().decode(pgm.subarray(0, 11))).toBe('P5\n2 1\n255\n');
    expect([...pgm.subarray(11)]).toEqual([0, 255]);
  });
});

describe('English where Arabic failed', () => {
  const w = (text: string, x0: number, x1: number, confidence: number, line = 0): LineWord => ({
    text,
    box: [x0, 0, x1, 10],
    confidence,
    line,
  });

  it('doubts the shape of English read as Arabic, not Arabic read well', () => {
    expect(doubtful(w('فاتورة', 0, 10, 92))).toBe(false);
    expect(doubtful(w('2026-0042-/ل/|', 0, 10, 12))).toBe(true);
    expect(doubtful(w('(500011', 0, 10, 15))).toBe(true);
    expect(doubtful(w('الماضذي', 0, 10, 40))).toBe(false);
  });

  it('puts confident English in place of the doubtful words it covers, and nowhere else', () => {
    const arabic = [w('رقم', 80, 100, 95), w('2026-0042-/ل/|', 10, 70, 12), w('شكرا', 80, 100, 92, 1)];
    const english = [w('INV-2026-0042', 12, 72, 92), w('gull', 80, 100, 95, 1), w('YoY', 0, 5, 21)];
    expect(mergeEnglish(arabic, english).map((x) => x.text)).toEqual(['رقم', 'INV-2026-0042', 'شكرا']);
  });

  const texts = (words: readonly LineWord[]) => words.map((x) => x.text);

  it('asks for English wherever a line is not plainly Arabic, however sure the Arabic model was', () => {
    expect(asksEnglish([w('فاتورة', 60, 100, 92), w('الكهرباء', 0, 50, 93)])).toBe(false);
    // A number is asked about however sure it was: «31,939.38» in a cell of its own came back as «38» at 88.
    expect(asksEnglish([w('38', 0, 50, 88)])).toBe(true);
    expect(asksEnglish([w('فاتورة', 60, 100, 92), w('15/03/2026', 0, 50, 93)])).toBe(true);
    // "Salary certificate" as the Arabic model read it, and a word it was 67 % sure of.
    expect(asksEnglish([w('1111636', 0, 40, 61), w('661111165', 50, 90, 67)])).toBe(true);
    expect(asksEnglish([w('مرحبا', 0, 40, 95), w('0017', 50, 90, 70)])).toBe(true);
    expect(asksEnglish([w('01-2026-0457', 0, 40, 93)])).toBe(true);
    expect(asksEnglish([])).toBe(true);
  });

  it('takes a line of English whole, in the order it is read', () => {
    // The clean scan of the 2026-12-31 test, both readings as they came.
    const arabic = [w('نطنق0ل', 170, 250, 0), w('003000280', 120, 168, 64), w('الا', 90, 118, 87), w('1081', 88, 118, 48), w('661111165', 42, 86, 67), w('كاط', 20, 40, 12), w('1', 0, 18, 27)];
    const english = [w('This', 0, 40, 96), w('certifies', 42, 86, 96), w('that', 88, 118, 96), w('Mohammed', 120, 168, 92), w('Alotaibi', 170, 250, 91)];
    expect(texts(mergeEnglish(arabic, english))).toEqual(['This', 'certifies', 'that', 'Mohammed', 'Alotaibi']);
  });

  it('keeps an Arabic label before an English name, though the English model is sure of a word in it', () => {
    // tests/fixtures/ocr/english.pdf cut a pixel aside; the same on an Apple-silicon Mac (2026-12-31).
    const arabic = [w('المورد', 260, 320, 91), w('1010081177', 180, 250, 50), w('1180118', 120, 170, 59), w('تزعلل18', 60, 110, 19), w('51661', 0, 50, 78)];
    const english = [w('Green', 0, 50, 96), w('Valley', 60, 110, 95), w('Trading', 120, 170, 95), w('Company', 180, 250, 95), w('a', 262, 270, 12), w('gall', 275, 320, 90)];
    expect(texts(mergeEnglish(arabic, english))).toEqual(['المورد', 'Green', 'Valley', 'Trading', 'Company']);
  });

  it('takes a number the English model read over the stray figures the Arabic one made of it', () => {
    // Cells of a scanned table, both readings as they came (2026-12-31, nums.pdf and names.pdf).
    const cell = (arabic: [string, number][], text: string, sure: number) =>
      texts(mergeEnglish(arabic.map(([said, at], k) => w(said, 80 - 20 * k, 98 - 20 * k, at)), [w(text, 0, 100, sure)]));
    expect(cell([['08980', 79]], '0523846710', 96)).toEqual(['0523846710']);
    expect(cell([['38', 88]], '31,939.38', 96)).toEqual(['31,939.38']);
    expect(cell([['6', 47], ['يي', 44], ['909', 48]], '30,088.66', 96)).toEqual(['30,088.66']);
    expect(cell([['4', 94], ['قي)0', 0]], '0521991844', 94)).toEqual(['0521991844']);
    expect(cell([], '63,767.19', 91)).toEqual(['63,767.19']);
    // Half sure, and more digits than the other has.
    expect(cell([['220,9', 72]], '22,144.29', 52)).toEqual(['22,144.29']);
    // A whole amount or date, though the model was not sure at all.
    expect(cell([['48', 71]], '45,937.18', 0)).toEqual(['45,937.18']);
    expect(cell([['1]1]]]]6', 0]], '11/11/2026', 20)).toEqual(['11/11/2026']);
    // Not over a word of Arabic it was sure of, nor half sure over letters.
    expect(cell([['ريم', 92]], '1559', 96)).toEqual(['ريم']);
    expect(cell([['(أ', 73], ['!', 86], ['آ', 29]], '(1711)', 50)).toEqual(['(أ', '!', 'آ']);
    expect(cell([['واب', 22]], '5,05)', 53)).toEqual(['واب']);
    // A letter among the figures of a whole amount is no letter; a word of letters is one.
    expect(cell([['9م221', 55]], '22,144.29', 61)).toEqual(['22,144.29']);
    expect(cell([['9م221', 55]], '22144', 61)).toEqual(['9م221']);
    expect(cell([['مبلغ221', 55]], '22,144.29', 61)).toEqual(['مبلغ221']);
  });

  it('does not give a whole amount up for one that has lost a digit', () => {
    const one = (text: string, sure: number) => [w(text, 0, 100, sure)];
    expect(betterReading(one('22,144.29', 63), one('2244.29', 73))).toBe(true);
    expect(betterReading(one('2244.29', 73), one('22,144.29', 63))).toBe(false);
    // Surer otherwise, as before; and a longer number is not cut down to an amount.
    expect(betterReading(one('22,144.29', 79), one('22,144.28', 60))).toBe(true);
    expect(betterReading(one('22,144.29', 63), one('0522144290', 80))).toBe(false);
    expect(betterReading(one('خالد', 60), one('22,144.29', 63))).toBe(false);
    // Two strokes taken for one, in a date.
    expect(maybeEleven(one('1/11/2026', 94))).toBe(true);
    expect(maybeEleven(one('11/12/2026', 94))).toBe(false);
    expect(betterReading(one('11/11/2026', 85), one('1/11/2026', 94))).toBe(true);
    expect(betterReading(one('1/11/2026', 94), one('11/11/2026', 85))).toBe(false);
    expect(betterReading(one('12/11/2026', 85), one('1/11/2026', 94))).toBe(false);
    // As many stray digits, less sure.
    expect(texts(mergeEnglish(one('2220013', 71), one('23,631.13', 75)))).toEqual(['23,631.13']);
  });

  it('takes the numbers alone from the English model where English was not asked for', () => {
    const arabic = [w('08980', 0, 60, 79), w('خالد', 80, 120, 93), w('1081', 130, 170, 48)];
    const english = [w('0523846710', 0, 60, 96), w('aJls', 80, 120, 30), w('that', 130, 170, 96)];
    expect(texts(mergeEnglish(arabic, numbersOnly(english)))).toEqual(['0523846710', 'خالد', '1081']);
  });

  it('has an amount that lost its point looked at again, however sure the model was', () => {
    const [broken] = mergeEnglish([w('98', 0, 100, 53)], [w('45,93718', 0, 100, 91)]);
    expect(broken!.text).toBe('45,93718');
    expect(broken!.confidence).toBeLessThan(75);
    const [whole] = mergeEnglish([w('98', 0, 100, 53)], [w('45,937.18', 0, 100, 91)]);
    expect(whole!.confidence).toBe(91);
  });

  it('keeps numbers in the direction of the Arabic line they stand on', () => {
    const arabic = [w('الإجمالي', 160, 220, 95), w('0', 90, 150, 40), w('3', 10, 70, 40)];
    expect(texts(mergeEnglish(arabic, [w('1,250', 10, 70, 95), w('2,500', 90, 150, 95)]))).toEqual(['الإجمالي', '2,500', '1,250']);
  });

  it('keeps an Arabic label before an English name, and the name in its own order', () => {
    const arabic = [w('المورد', 200, 250, 91), w('10111087177', 110, 190, 46), w('11801175', 60, 108, 61), w('نطازق1', 30, 58, 38), w('لظ', 0, 28, 81)];
    const english = [w('Al', 0, 28, 86), w('Rajhi', 30, 58, 86), w('Trading', 60, 108, 95), w('Company', 110, 190, 92), w('sygall', 200, 250, 0)];
    expect(texts(mergeEnglish(arabic, english))).toEqual(['المورد', 'Al', 'Rajhi', 'Trading', 'Company']);
  });

  it('never gives up an Arabic word it was sure of, nor takes a stroke of one for a letter', () => {
    const arabic = [w('على', 80, 100, 45), w('شكرا', 40, 78, 92), w('4', 20, 38, 60)];
    const english = [w('Jo', 80, 100, 88), w('gull', 40, 78, 97), w('Ly', 20, 38, 80)];
    expect(texts(mergeEnglish(arabic, english))).toEqual(['على', 'شكرا', '4']);
  });

  it('never leaves two readings of one number on top of each other', () => {
    // Cut a pixel or two higher or lower, the invoice's number came back from
    // the Arabic model as a number it was sure of and a scrap; the English word
    // took the scrap's place only, and a reader drew the two together into
    // INV-22002266--00004422 (an Apple-silicon Mac, 2026-12-31).
    const arabic = [w('رقم', 200, 230, 95), w('الفاتورة:', 140, 198, 91), w('2026-0042', 40, 130, 94), w('-/ال/|', 0, 38, 10)];
    const english = [w('INV-2026-0042', 0, 130, 91)];
    expect(texts(mergeEnglish(arabic, english))).toEqual(['رقم', 'الفاتورة:', 'INV-2026-0042']);
    // The same number with its letters taken for figures, surer or not.
    expect(texts(mergeEnglish([w('01-2026-0457', 0, 130, 95)], [w('CN-2026-0457', 0, 130, 89)]))).toEqual(['CN-2026-0457']);
    // Told apart from it, the number the Arabic model was surer of stands alone.
    const other = mergeEnglish(arabic, [w('INV-2028-0042', 0, 130, 91)]);
    for (const [k, a] of other.entries()) for (const b of other.slice(k + 1)) expect(Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0])).toBeLessThanOrEqual(0);
  });
});

describe('sheet size budget', () => {
  it('splits a dense page into sheets that each stay within the pixel budget', () => {
    // 4000 boxes (the most regionsOf returns), each a long thin line: unchunked this is gigabytes.
    const page = { width: 3000, height: 4000, data: new Uint8Array(3000 * 4000).fill(255) };
    const boxes: [number, number, number, number][] = [];
    for (let k = 0; k < 4000; k += 1) boxes.push([0, k, 3000, k + 2.5]);
    const chunks = sheetChunks(boxes);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.reduce((n, c) => n + c.count, 0)).toBe(4000);
    let next = 0;
    for (const chunk of chunks.slice(0, 3)) {
      expect(chunk.start).toBe(next);
      next += chunk.count;
      const { sheet } = buildSheet(page, boxes.slice(chunk.start, chunk.start + chunk.count));
      expect(sheet.width * sheet.height).toBeLessThanOrEqual(SHEET_MAX_PIXELS);
    }
  });

  it('keeps an ordinary page on one sheet', () => {
    const boxes: [number, number, number, number][] = [];
    for (let k = 0; k < 40; k += 1) boxes.push([100, 100 + k * 60, 2400, 140 + k * 60]);
    expect(sheetChunks(boxes)).toEqual([{ start: 0, count: 40 }]);
  });

  it('gives every line a sheet even when one alone is over a tiny budget', () => {
    const boxes: [number, number, number, number][] = [[0, 0, 500, 40], [0, 50, 500, 90]];
    expect(sheetChunks(boxes, 10)).toEqual([{ start: 0, count: 1 }, { start: 1, count: 1 }]);
  });
});

describe('which way up a page lies', () => {
  const page: GreyLine = { width: 3, height: 2, data: new Uint8Array([1, 2, 3, 4, 5, 6]) };

  it('turns the page and its lines clockwise by as much as it lies the other way', () => {
    expect(turnedBack(page, [[0, 0, 1, 2]], 90)).toEqual({ page: { width: 2, height: 3, data: new Uint8Array([4, 1, 5, 2, 6, 3]) }, boxes: [[0, 0, 2, 1]] });
    expect(turnedBack(page, [[0, 0, 1, 2]], 180)).toEqual({ page: { width: 3, height: 2, data: new Uint8Array([6, 5, 4, 3, 2, 1]) }, boxes: [[2, 0, 3, 2]] });
    expect(turnedBack(page, [[0, 0, 1, 2]], 270)).toEqual({ page: { width: 2, height: 3, data: new Uint8Array([3, 6, 2, 5, 1, 4]) }, boxes: [[0, 2, 2, 3]] });
  });

  it('takes lines for standing on end by their area, not by a few tall letters', () => {
    expect(standsOnEnd([[0, 0, 500, 40], [0, 50, 10, 80], [20, 50, 30, 80], [40, 50, 50, 80]])).toBe(false);
    expect(standsOnEnd([[0, 0, 40, 500], [50, 0, 90, 300], [100, 0, 130, 30]])).toBe(true);
    expect(standsOnEnd([])).toBe(false);
  });

  it('turns a page only for a reading that is good, and much better', () => {
    expect(betterTurned(28, 92)).toBe(true);
    // The 1977 decree: read poorly, and worse upside down.
    expect(betterTurned(53, 29)).toBe(false);
    expect(betterTurned(55, 65)).toBe(false);
    expect(betterTurned(0, 43)).toBe(false);
  });
});

describe('strengthenLine', () => {
  it('makes faint ink black on white paper, and leaves bare paper alone', () => {
    const faint = { width: 10, height: 1, data: new Uint8Array([206, 206, 250, 250, 250, 250, 250, 250, 250, 250]) };
    strengthenLine(faint);
    expect([...faint.data]).toEqual([0, 0, 255, 255, 255, 255, 255, 255, 255, 255]);
    const bare = { width: 4, height: 1, data: new Uint8Array([240, 250, 245, 251]) };
    strengthenLine(bare);
    expect([...bare.data]).toEqual([240, 250, 245, 251]);
  });
});

describe('a small quantity alone in a cell', () => {
  const w = (text: string, confidence: number): LineWord => ({ text, box: [0, 0, 60, 40], confidence, line: 0 });
  const read = (arabic: LineWord[], english: LineWord[]) => mergeEnglish(arabic, english).map((x) => x.text);
  it('keeps the sign the Arabic model dropped, and does not take one it made up', () => {
    expect(read([w('75', 87)], [w('7.5', 96)])).toEqual(['7.5']);
    expect(read([w('12', 73)], [w('1/2', 93)])).toEqual(['1/2']);
    expect(read([w('7/75', 89)], [w('75', 97)])).toEqual(['75']);
    expect(read([w('1/2', 86)], [w('12', 93)])).toEqual(['1/2']);
    expect(read([], [w('75', 97)])).toEqual(['75']);
    expect(read([], [w('7', 97)])).toEqual([]);
  });
  it('is not given up for one without its sign on a second look', () => {
    expect(betterReading([w('12', 95)], [w('1/2', 93)])).toBe(false);
    expect(betterReading([w('7.5', 93)], [w('75', 95)])).toBe(true);
  });
});

describe('the point between the digits', () => {
  /** Digits drawn as bars 20 high standing on row 30, and dots at `dots` ([x, bottom, size]). */
  const cell = (bars: number, dots: [number, number, number][]): GreyLine => {
    const page: GreyLine = { width: 40 + 16 * bars, height: 44, data: new Uint8Array((40 + 16 * bars) * 44).fill(255) };
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y += 1) page.data.fill(0, y * page.width + x0, y * page.width + x1);
    };
    for (let k = 0; k < bars; k += 1) ink(10 + 16 * k, 10, 16 + 16 * k, 30);
    for (const [x, bottom, size] of dots) ink(x, bottom - size, x + size, bottom);
    return page;
  };
  const read = (page: GreyLine, text: string) => withPoint(page, { text, box: [4, 0, page.width - 4, 44], confidence: 90, line: 0 }).text;
  it('is put back where it stands in the print', () => {
    expect(read(cell(3, [[35, 30, 3]]), '911')).toBe('91.1');
    expect(read(cell(3, [[19, 30, 3]]), '711')).toBe('7.11');
    expect(read(cell(2, [[19, 30, 3]]), '3:1')).toBe('3.1');
    // Read as a digit of its own.
    expect(read(cell(3, [[35, 30, 3]]), '2155')).toBe('21.5');
  });
  it('is a stroke where the shape between the digits leans', () => {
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
    // Upright, it is a digit nobody read, or a rule: the number stays as it was.
    expect(parted(0, '12')).toBe('12');
  });
  it('is not made of a comma, a colon, a speck elsewhere, or where the digits are not all told apart', () => {
    expect(read(cell(3, []), '911')).toBe('911');
    expect(read(cell(4, [[19, 35, 5]]), '1200')).toBe('1200');
    expect(read(cell(4, [[19, 30, 3]]), '1,200')).toBe('1,200');
    expect(read(cell(2, [[19, 30, 3], [19, 18, 3]]), '3:1')).toBe('3:1');
    expect(read(cell(3, [[35, 18, 3]]), '911')).toBe('911');
    expect(read(cell(3, [[3, 30, 3]]), '911')).toBe('911');
    expect(read(cell(3, [[35, 30, 3]]), '91111')).toBe('91111');
    expect(read(cell(3, []), '9111')).toBe('9111');
    expect(read(cell(3, [[35, 30, 3]]), '9-11')).toBe('9-11');
  });
});

describe('a digit nobody read', () => {
  const page: GreyLine = { width: 100, height: 44, data: new Uint8Array(4400).fill(255) };
  for (const x of [10, 26, 42, 58]) for (let y = 10; y < 30; y += 1) page.data.fill(0, y * 100 + x, y * 100 + x + 6);
  const misses = (text: string) => missesDigit(page, { text, box: [4, 0, 96, 44], confidence: 58, line: 0 });
  it('is noticed by the shapes in the print', () => {
    expect(misses('147')).toBe(true);
    expect(misses('1147')).toBe(false);
    // Digits that touch are fewer shapes, and a word is not a number.
    expect(misses('11,475')).toBe(false);
    expect(misses('Ro')).toBe(false);
  });
});

it('a line of print nothing came of is noticed, a speck, a rule or a heading is not', () => {
  const boxes: Box[] = [[0, 0, 300, 40], [0, 60, 300, 102], [0, 120, 90, 160], [0, 180, 12, 190], [0, 200, 900, 206], [0, 220, 500, 340], [0, 350, 20, 390]];
  const words: LineWord[] = [{ text: 'المبلغ', box: [0, 0, 300, 40], confidence: 93, line: 0 }];
  expect(unreadLines(boxes, [words, words, [], [], [], [], []])).toBe(1);
  expect(unreadLines(boxes, [words, words, words, [], [], [], []])).toBe(0);
  expect(unreadLines(boxes, boxes.map(() => []))).toBe(0);
});

describe('lines read again after Tesseract dropped them', () => {
  const line = (text: string, confidence: number): LineWord[] => [{ text, box: [0, 0, 60, 40], confidence, line: 0 }];
  const kept = (lines: LineWord[][], read: LineWord[] = []) => clearAgain(lines, read).map((l) => l.map((w) => w.text).join(' '));
  it('are kept where they are clear, the short ones only beside print', () => {
    expect(kept([line('غراء', 92), line('7', 96), line('لا', 84)])).toEqual(['غراء', '7', 'لا']);
    expect(kept([line('7', 96), line('لا', 84)], line('الكمية', 90))).toEqual(['7', 'لا']);
  });
  it('are left out where they are dirt', () => {
    expect(kept([line('با', 91), line('7', 96), line('.', 95), line('ىما', 66), line('10062', 62)])).toEqual(['', '', '', '', '']);
    expect(kept([line('ب', 87), line('1', 82)], line('الكمية', 90))).toEqual(['', '']);
  });
});

describe('a page with nothing on it but dirt', () => {
  const page = (...words: [string, number][]) => saysAnything(words.map(([text, confidence]) => ({ text, confidence })));

  it('says nothing, whatever its specks were read as', () => {
    expect(page()).toBe(false);
    expect(page(['.', 87], ['-', 92], ['٠', 94], ['LJ', 76], ['PS', 80], ['في', 78], ['[]', 77])).toBe(false);
    expect(page(['لما', 64])).toBe(false);
    expect(page(['الل', 57], ['249004', 52], ['#ا\'', 44])).toBe(false);
    expect(page(['٥٥١', 98], ['٦٥', 94], ['٥١', 99], ['٠٥٠', 87], ['٠١', 93])).toBe(false);
  });

  it('says nothing when two words among hundreds of specks were read by chance', () => {
    const specks = Array.from({ length: 200 }, (): [string, number] => ['-', 88]);
    expect(page(...specks, ['زوب', 65], ['Teo', 61])).toBe(false);
  });

  it('is not a page with one word or number on it', () => {
    expect(page(['.', 87], ['مرفق', 71])).toBe(true);
    expect(page(['12', 95])).toBe(true);
    expect(page(['٢٠٢٦', 88])).toBe(true);
    expect(page(['١٥٠', 100])).toBe(true);
  });
});
