import type { PdfPageGeometry, PdfRun } from '@embedpdf/models';
import { describe, expect, it } from 'vitest';
import { inReadingOrder, letterNear, lineAt, originalSlices, reachOnLine, wordAt, wordKey } from './readingOrder';

/**
 * A page as PDFium hands it over, written piece by piece: each piece is its
 * letters and where its first letter's left edge is; letters are 10 pt wide.
 * `rtl` pieces have their first letter at the right (reading order inside),
 * as PDFium leaves an Arabic piece. An empty piece is what PDFium adds
 * between two (a line break here).
 */
function page(pieces: readonly { text: string; x?: number; y?: number; rtl?: boolean; height?: number }[]): { geometry: PdfPageGeometry; text: string } {
  const runs: PdfRun[] = [];
  let text = '';
  for (const piece of pieces) {
    const charStart = text.length;
    const letters = [...piece.text];
    if (piece.x === undefined) {
      runs.push({ rect: { x: 0, y: 0, width: 0, height: 0 }, charStart, glyphs: letters.map(() => ({ x: 0, y: 0, width: 0, height: 0, flags: 2 })) });
    } else {
      const y = piece.y ?? 100;
      const height = piece.height ?? 12;
      const width = letters.length * 10;
      const glyphs = letters.map((letter, at) => ({
        x: piece.rtl ? piece.x! + width - 10 * (at + 1) : piece.x! + 10 * at,
        y,
        width: 10,
        height,
        flags: letter === ' ' ? 1 : 0,
      }));
      runs.push({ rect: { x: piece.x, y, width, height }, charStart, glyphs });
    }
    text += piece.text;
  }
  return { geometry: { runs }, text };
}

/** The page's characters in the order of a geometry's count. */
const read = (text: string, original: readonly number[]) => original.map((index) => text[index]).join('');

describe('a right-to-left line is counted from the right', () => {
  it('when PDFium counts its pieces from the left, as in a file a browser printed', () => {
    // "وراق محرر عربي" drawn right to left: PDFium has the left piece first, a line break after each.
    const { geometry, text } = page([
      { text: 'عربي', x: 100, rtl: true },
      { text: '\r\n' },
      // One word in two pieces, touching: "محرر" is "مح" (right) and "رر " (left, with its space).
      { text: 'رر ', x: 140, rtl: true },
      { text: '\r\n' },
      { text: 'مح', x: 170, rtl: true },
      { text: '\r\n' },
      { text: 'وراق', x: 200, rtl: true },
      { text: '\r\n' },
    ]);
    const order = inReadingOrder(geometry, text)!;
    // Read from the right; nothing between the two halves of a word; a break where there is a gap to see (10 pt before "وراق"'s neighbour).
    expect(read(text, order.original)).toBe('وراق\rمحرر عربي\n\r\n\r\n\r\n');
    // Every character once, numbered in a row.
    expect([...order.original].sort((a, b) => a - b)).toEqual(text.split('').map((_, at) => at));
    let next = 0;
    for (const run of order.geometry.runs) {
      expect(run.charStart).toBe(next);
      next += run.glyphs.length;
    }
    // The first character is now the line's rightmost letter.
    expect(order.geometry.runs[0]!.glyphs[0]!.x).toBe(230);
  });

  it('with a Latin word and a number in it, each read its own way inside', () => {
    const { geometry, text } = page([
      { text: 'INV-42', x: 100 },
      { text: '\r\n' },
      { text: 'رقم: ', x: 160, rtl: true },
      { text: '\r\n' },
    ]);
    const order = inReadingOrder(geometry, text)!;
    expect(read(text, order.original)).toBe('رقم: INV-42\r\n\r\n');
  });

  it('where Arabic leads the page, a line with more Latin than Arabic is still read from the right', () => {
    const { geometry, text } = page([
      { text: 'هذه صفحة عربية كلها', x: 100, y: 50, rtl: true },
      { text: '\r\n' },
      { text: '(Premium Support)', x: 60, y: 100 },
      { text: '\r\n' },
      { text: 'دعم ', x: 240, y: 100, rtl: true },
      { text: '\r\n' },
    ]);
    const order = inReadingOrder(geometry, text)!;
    expect(read(text, order.original)).toBe('هذه صفحة عربية كلها\r\nدعم \r(Premium Support)\n\r\n');
  });

  it('and a piece PDFium left in drawn order is read from its end', () => {
    // "عربي" with its letters counted left to right: ي ب ر ع.
    const { geometry, text } = page([{ text: 'يبرع', x: 100 }, { text: '\r\n' }]);
    const order = inReadingOrder(geometry, text)!;
    expect(read(text, order.original)).toBe('عربي\r\n');
  });

  it('a mark drawn alone above its letters stays in its line', () => {
    const { geometry, text } = page([
      { text: 'عربي', x: 100, rtl: true },
      { text: 'ّ', x: 150, y: 90, height: 4, rtl: true },
      { text: 'وراق', x: 200, rtl: true },
      { text: '\r\n' },
    ]);
    const order = inReadingOrder(geometry, text)!;
    expect(read(text, order.original)).toBe('وراق\rّ\nعربي');
  });
});

describe('a page is left exactly as PDFium has it', () => {
  it('when it has no right-to-left letter', () => {
    const { geometry, text } = page([{ text: 'Hello ', x: 100 }, { text: 'world', x: 160 }, { text: '\r\n' }, { text: 'again', x: 100, y: 130 }]);
    expect(inReadingOrder(geometry, text)).toBeNull();
  });

  it('when its Arabic lines are already counted from the right', () => {
    const { geometry, text } = page([
      { text: 'وراق ', x: 200, rtl: true },
      { text: 'محرر ', x: 150, rtl: true },
      { text: 'عربي', x: 100, rtl: true },
      { text: '\r\n' },
      { text: 'English line', x: 100, y: 130 },
    ]);
    expect(inReadingOrder(geometry, text)).toBeNull();
  });

  it('when it is empty', () => {
    expect(inReadingOrder({ runs: [] }, '')).toBeNull();
  });

  it('and an English line on an Arabic page keeps its count', () => {
    const { geometry, text } = page([
      { text: 'عربي', x: 100, y: 50, rtl: true },
      { text: '\r\n' },
      { text: 'وراق', x: 200, y: 50, rtl: true },
      { text: '\r\n' },
      { text: 'Thank ', x: 100, y: 100 },
      { text: 'you', x: 160, y: 100 },
    ]);
    const order = inReadingOrder(geometry, text)!;
    expect(read(text, order.original)).toBe('وراق\rعربي\n\r\nThank you');
  });
});

describe("PDFium's own count of a selection on a reordered page", () => {
  it('is the stretches that follow each other there, in reading order', () => {
    // Counted here as 6 7 8 9 | 3 4 5 | 0 1 2.
    const original = [6, 7, 8, 9, 3, 4, 5, 0, 1, 2];
    expect(originalSlices(original, 0, 10)).toEqual([
      { charIndex: 6, charCount: 4 },
      { charIndex: 3, charCount: 3 },
      { charIndex: 0, charCount: 3 },
    ]);
    expect(originalSlices(original, 2, 4)).toEqual([
      { charIndex: 8, charCount: 2 },
      { charIndex: 3, charCount: 2 },
    ]);
    expect(originalSlices(original, 8, 100)).toEqual([{ charIndex: 1, charCount: 2 }]);
    expect(originalSlices(original, 20, 5)).toEqual([]);
  });
});

describe('the line a character is on', () => {
  it('is all of its pieces, however small the box of each letter', () => {
    // Boxes tight around the ink: a dot two points high, a letter five, a tall one, as a browser's file gives them.
    const { geometry } = page([
      { text: 'ت', x: 200, y: 123, height: 2, rtl: true },
      { text: 'خ', x: 190, y: 125, height: 5, rtl: true },
      { text: 'م ', x: 170, y: 110, height: 28, rtl: true },
      { text: 'INV-42', x: 100, y: 118, height: 12 },
      { text: '\r\n' },
      { text: 'سطر', x: 170, y: 137, height: 28, rtl: true },
    ]);
    expect(lineAt(geometry, 0)).toEqual({ from: 0, to: 9 });
    expect(lineAt(geometry, 7)).toEqual({ from: 0, to: 9 });
    expect(lineAt(geometry, 13)).toEqual({ from: 12, to: 14 });
    // Between lines (what PDFium adds), or past the end: no line.
    expect(lineAt(geometry, 10)).toBeNull();
    expect(lineAt(geometry, 99)).toBeNull();
  });
});

describe('a mark that ends a line', () => {
  it('is of that line, though its box is small and under the others', () => {
    // "مكتبةِ": the last two characters have only the box of the mark under them, as a browser's file with joined letters has it.
    const { geometry } = page([
      { text: 'مكتب', x: 150, y: 100, height: 28, rtl: true },
      { text: 'ةِ', x: 130, y: 133, height: 4, rtl: true },
      { text: '\r\n' },
      { text: 'سطر', x: 160, y: 170, height: 28, rtl: true },
    ]);
    expect(lineAt(geometry, 0)).toEqual({ from: 0, to: 5 });
    expect(lineAt(geometry, 5)).toEqual({ from: 0, to: 5 });
    expect(lineAt(geometry, 9)).toEqual({ from: 8, to: 10 });
    // A drag past the line's left end reaches those two characters as well.
    expect(letterNear(geometry, { x: 60, y: 114 }, -1, true)).toMatchObject({ index: 5, beside: 'end' });
  });

  it('but a mark over the start of the next line is not', () => {
    // Lines set close: the small box is nearer the line under it than the one above.
    const { geometry } = page([
      { text: 'مكتب', x: 150, y: 100, height: 28, rtl: true },
      { text: '\r\n' },
      { text: 'َ', x: 185, y: 131, height: 4, rtl: true },
      { text: 'سطر', x: 160, y: 135, height: 28, rtl: true },
    ]);
    expect(lineAt(geometry, 0)).toEqual({ from: 0, to: 3 });
  });
});

describe('a selection that reaches the end of a line', () => {
  // "التاريخ: ٢٠٢٦" read from the right: the words at the right, then the year, whose digits run left to right.
  const { geometry } = page([
    { text: 'التاريخ: ', x: 200, rtl: true },
    { text: '٢٠٢٦', x: 160 },
    { text: '\r\n' },
    { text: 'سطر ثان', x: 220, y: 130, rtl: true },
  ]);

  it('takes the whole line when the letter reached is the last one to see, though not the last one read', () => {
    // The "٢" the year begins with is the letter at the line's left end (character 9 of 0..12).
    expect(reachOnLine(geometry, 9, true)).toBe(12);
    // A digit inside the year, or a letter of the words: that letter.
    expect(reachOnLine(geometry, 10, true)).toBe(10);
    expect(reachOnLine(geometry, 3, true)).toBe(3);
    // The line's last letter as read stays itself.
    expect(reachOnLine(geometry, 12, true)).toBe(12);
  });

  it('and begins with the line when going back from its first letter to see', () => {
    // "٢٠٢٦ هو" read from the right: the year is at the right end, and its "٦" is the rightmost letter.
    const { geometry: year } = page([
      { text: '٢٠٢٦', x: 200 },
      { text: ' هو', x: 170, rtl: true },
    ]);
    expect(reachOnLine(year, 3, false)).toBe(0);
    expect(reachOnLine(year, 1, false)).toBe(1);
    // Going forward, that letter ends the selection where it is.
    expect(reachOnLine(year, 3, true)).toBe(3);
  });

  it('leaves a line read from the left, a lone letter, and what is not a letter as they are', () => {
    const { geometry: latin } = page([{ text: 'Invoice 42', x: 100 }]);
    expect(reachOnLine(latin, 9, true)).toBe(9);
    expect(reachOnLine(latin, 0, false)).toBe(0);
    expect(reachOnLine(latin, 4, true)).toBe(4);
    // Between the lines, and past the page.
    expect(reachOnLine(geometry, 13, true)).toBe(13);
    expect(reachOnLine(geometry, 99, true)).toBe(99);
    expect(reachOnLine(page([{ text: 'ا', x: 100, rtl: true }]).geometry, 0, true)).toBe(0);
  });
});

describe('the letter a pointer means', () => {
  // Two lines read from the right, 30 pt apart: "التاريخ: " then the year "٢٠٢٦" at the left; under them "سطر ثان".
  const { geometry } = page([
    { text: 'التاريخ: ', x: 200, rtl: true },
    { text: '٢٠٢٦', x: 160 },
    { text: '\r\n' },
    { text: 'سطر ثان', x: 220, y: 130, rtl: true },
  ]);
  // Ink tight around a mark: a box 2 pt high over the third letter, as a browser's file has it.
  const marked = (): PdfPageGeometry => {
    const { geometry: one } = page([{ text: 'كتاب', x: 100, rtl: true }]);
    const mark = { x: 124, y: 96, width: 3, height: 2, flags: 0 };
    return { runs: [...one.runs, { rect: { x: 124, y: 96, width: 3, height: 2 }, charStart: 4, glyphs: [mark] }] };
  };

  it('is the one whose ink is under it, as the viewer says', () => {
    expect(letterNear(geometry, { x: 285, y: 106 }, 0, false)).toBeNull();
    expect(letterNear(geometry, { x: 285, y: 106 }, 0, true)).toBeNull();
  });

  it('is the letter the point is over, not the mark nearest to it', () => {
    const page = marked();
    // Over the second letter ("ت", 120..130), at the height of the mark beside it: the viewer said the mark (4).
    expect(letterNear(page, { x: 122, y: 99 }, 4, false)?.index).toBe(1);
    // On the mark's own ink it is the mark.
    expect(letterNear(page, { x: 125, y: 97 }, 4, false)).toBeNull();
  });

  it('is none for a press that is not beside a line', () => {
    expect(letterNear(geometry, { x: 250, y: 300 }, -1, false)).toBeNull();
    expect(letterNear(geometry, { x: 20, y: 106 }, -1, false)).toBeNull();
    // Within three quarters of the type's size of the line's end: its nearest letter.
    expect(letterNear(geometry, { x: 155, y: 106 }, -1, false)?.index).toBe(9);
    // In a wide gap of a line, as between two columns of a table: no letter — though a drag across it finds the nearest.
    const { geometry: table } = page([
      { text: 'السعر', x: 300, rtl: true },
      { text: '120', x: 100 },
    ]);
    expect(letterNear(table, { x: 200, y: 106 }, -1, false)).toBeNull();
    expect(letterNear(table, { x: 200, y: 106 }, -1, true)).toMatchObject({ beside: null });
    expect(letterNear(table, { x: 294, y: 106 }, -1, false)?.index).toBe(4);
  });

  it('is the end of the line, as read, when a drag goes past the line', () => {
    // In the left margin beside the first line: past its end, though the letter nearest is the year's first digit.
    expect(letterNear(geometry, { x: 40, y: 106 }, -1, true)).toEqual({ index: 12, beside: 'end', before: -1, after: 15 });
    // In the right margin beside the second line: before its start; the line above ends at 12.
    expect(letterNear(geometry, { x: 400, y: 136 }, -1, true)).toEqual({ index: 15, beside: 'start', before: 12, after: -1 });
    // Far below the last line: after it. Far above the first: before it.
    expect(letterNear(geometry, { x: 250, y: 500 }, -1, true)).toMatchObject({ index: 21, beside: 'end' });
    expect(letterNear(geometry, { x: 250, y: 5 }, -1, true)).toMatchObject({ index: 0, beside: 'start' });
  });

  it('is the letter along the line when a drag is between two lines or over a gap', () => {
    // Between the lines, nearer the first, over its second letter (270..280).
    expect(letterNear(geometry, { x: 275, y: 116 }, -1, true)).toMatchObject({ index: 1, beside: null });
    // Nearer the second line, over its first letter (280..290).
    expect(letterNear(geometry, { x: 285, y: 128 }, -1, true)).toMatchObject({ index: 15, beside: null });
  });

  it('reads a line of Latin from the left', () => {
    const { geometry: latin } = page([{ text: 'Invoice 42', x: 100 }]);
    expect(letterNear(latin, { x: 400, y: 106 }, -1, true)).toMatchObject({ index: 9, beside: 'end' });
    expect(letterNear(latin, { x: 20, y: 106 }, -1, true)).toMatchObject({ index: 0, beside: 'start' });
  });
});

describe('a double click on a word a browser wrote in pieces', () => {
  // "قارئ آخر مثل", drawn right to left as a browser prints Noto Naskh: "ئ" and "آ" are letters PDFium has only the
  // dots of, with a gap of 4 pt either side — the same gap inside "قارئ" and "آخر" as between the two, where the
  // real space after "ئ" was dropped. A real space is left before "مثل".
  const { geometry, text } = page([
    { text: 'مثل', x: 100, rtl: true },
    { text: '\r\n' },
    { text: 'خر ', x: 140, rtl: true },
    { text: '\r\n' },
    { text: 'آ', x: 174, rtl: true },
    { text: '\r\n' },
    { text: 'ئ', x: 188, rtl: true },
    { text: '\r\n' },
    { text: 'قار', x: 202, rtl: true },
    { text: '\r\n' },
  ]);
  const order = inReadingOrder(geometry, text)!;
  const chars = read(text, order.original);
  const words = (...known: string[]) => ({ chars, guessed: new Set(order.guessed), known: new Set(known.map(wordKey)) });

  it('says which spaces of a line counted from the right are guesses', () => {
    expect(chars.slice(0, 15)).toBe('قار\rئ\nآ\rخر \nمثل');
    // One at each gap; the real space at 10 is not one, nor are the breaks left over at the line's end.
    expect(order.guessed).toEqual([3, 5, 7, 11]);
  });

  it('takes the pieces that together are a word of the page, whichever piece is clicked', () => {
    const page = words('قارئ', 'آخر', 'مثل');
    expect(wordAt(order.geometry, 0, page)).toEqual({ from: 0, to: 4 });
    expect(wordAt(order.geometry, 4, page)).toEqual({ from: 0, to: 4 });
    expect(wordAt(order.geometry, 6, page)).toEqual({ from: 6, to: 9 });
    expect(wordAt(order.geometry, 9, page)).toEqual({ from: 6, to: 9 });
  });

  it('takes the longest word the pieces make, and never crosses a space that is in the file', () => {
    // "آ" alone is a word of the page too, and so would "آخرمثل" be: the space before "مثل" is real.
    const page = words('قارئ', 'آ', 'آخر', 'آخرمثل', 'مثل');
    expect(wordAt(order.geometry, 6, page)).toEqual({ from: 6, to: 9 });
    expect(wordAt(order.geometry, 8, page)).toEqual({ from: 6, to: 9 });
    // "مثل" has no guessed space beside it that parts it from a letter: EmbedPDF's own word is the word.
    expect(wordAt(order.geometry, 12, page)).toBeNull();
  });

  it('leaves the word to EmbedPDF where the core knows no such word, on a space, and off the page', () => {
    expect(wordAt(order.geometry, 0, words('آخر'))).toBeNull();
    expect(wordAt(order.geometry, 4, words())).toBeNull();
    const page = words('قارئ', 'آخر');
    expect(wordAt(order.geometry, 3, page)).toBeNull();
    expect(wordAt(order.geometry, 10, page)).toBeNull();
    expect(wordAt(order.geometry, -1, page)).toBeNull();
    expect(wordAt(order.geometry, 4000, page)).toBeNull();
    expect(wordAt(order.geometry, 1.5, page)).toBeNull();
  });

  it('knows a word by its letters, however each reader has its marks, its order and its brackets', () => {
    // PDFium has a shadda before its letter; the core after it.
    expect(wordKey('محر\u0651ر')).toBe(wordKey('مح\u0651رر'));
    expect(wordKey('محرّر')).toBe(wordKey('محرر'));
    // A Latin word in a right-to-left line is counted from its right end, and a bracket as it is drawn.
    expect(wordKey('epyTnepO،')).toBe(wordKey('OpenType،'));
    expect(wordKey(')أ')).toBe(wordKey('(أ'));
    // A presentation form is its letters, a stretched word the word, and what PDFium put between the pieces is nothing.
    expect(wordKey('\uFEFB')).toBe(wordKey('لا'));
    expect(wordKey('قار\rئ')).toBe(wordKey('قارئ'));
    expect(wordKey('الـعـربـيـة')).toBe(wordKey('العربية'));
    expect(wordKey('دون')).not.toBe(wordKey('دو'));
    expect(wordKey(' \r\n')).toBe('');
  });
});
