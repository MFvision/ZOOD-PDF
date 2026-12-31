import { describe, expect, it } from 'vitest';
import { besideOwn, renderScale, scanOf, toPoints } from './run';
import { turnedFrame } from './deskew';

describe('reading scanned pages', () => {
  it('draws a page at 300 dpi, and a very large one smaller', () => {
    expect(renderScale([595, 842])).toBeCloseTo(300 / 72);
    const poster = renderScale([2384, 3370]); // A0
    expect(Math.max(2384, 3370) * poster).toBeCloseTo(4200);
  });

  it('turns word boxes from pixels into points', () => {
    const words = toPoints([{ text: 'مرحبا', bbox: [300, 150, 600, 225], confidence: 91 }], 3);
    expect(words).toEqual([{ text: 'مرحبا', bbox: [100, 50, 200, 75] }]);
  });

  it('places words read off a straightened page where that page begins in its larger image', () => {
    const words = toPoints(
      [{ text: 'مرحبا', bbox: [330, 180, 630, 255], confidence: 91 }],
      3,
      [30, 30],
    );
    expect(words).toEqual([{ text: 'مرحبا', bbox: [100, 50, 200, 75] }]);
  });
});

describe('a page of one picture with a stamp of text on it', () => {
  const doc = (text: string, matrices: number[][], y = 820) => ({
    extract_text: () => Promise.resolve(text),
    text_lines: () => Promise.resolve([{ text, x: 20, y, width: 100, height: 10, direction: 'ltr' as const }]),
    pageSizes: [[595, 842]] as [number, number][],
    call: <T>() => Promise.resolve({ result: { images: matrices.map((matrix) => ({ matrix })) } as T, blobs: [] }),
  });
  const whole = [595, 0, 0, -842, 0, 842];

  it('is a scan, its stamp known; a page of text on a picture, and one with a logo, are not', async () => {
    expect(await scanOf(doc('', []), 0)).toEqual({ own: [] });
    expect(await scanOf(doc('Scanned with CamScanner', [whole]), 0)).toEqual({ own: [[20, 820, 120, 830]] });
    // The same page written as ten strips.
    const strips = Array.from({ length: 10 }, (_, k) => [595, 0, 0, -84.2, 0, 84.2 * (k + 1)]);
    expect(await scanOf(doc('Scanned with CamScanner', strips), 0)).not.toBeNull();
    expect(await scanOf(doc('word '.repeat(100), [whole], 300), 0)).toBeNull();
    // Small print along its foot is more letters, and still not the page's text; a book of it is.
    expect(await scanOf(doc('word '.repeat(100), [whole]), 0)).toEqual({ own: [[20, 820, 120, 830]] });
    expect(await scanOf(doc('word '.repeat(500), [whole]), 0)).toBeNull();
    expect(await scanOf(doc('A short letter', [[100, 0, 0, -50, 20, 60]]), 0)).toBeNull();
  });

  it('leaves out what is read over the stamp, whichever way the page lies', () => {
    const size = [595, 842] as const;
    const own = [[20, 820, 120, 830] as [number, number, number, number]];
    const stamp = { text: 'CamScanner', bbox: [60, 818, 110, 832] as [number, number, number, number] };
    const title = { text: 'Title', bbox: [60, 100, 110, 120] as [number, number, number, number] };
    expect(besideOwn([title, stamp], own, 0, size)).toEqual([title]);
    // Upside down, the stamp at the bottom is read at the top.
    const top = { text: 'CamScanner', bbox: [485, 10, 535, 24] as [number, number, number, number] };
    expect(besideOwn([top, title], own, 180, size)).toEqual([title]);
    expect(besideOwn([top], own, 0, size)).toEqual([top]);
  });

  it('turns a page a quarter or a half without losing a pixel to rounding', () => {
    expect(turnedFrame(2480, 3508, 90)).toEqual({ width: 3508, height: 2480, offset: [514, -514] });
    expect(turnedFrame(2480, 3508, 180)).toEqual({ width: 2480, height: 3508, offset: [0, 0] });
  });
});
