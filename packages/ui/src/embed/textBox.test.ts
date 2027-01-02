import { describe, expect, it } from 'vitest';
import type { ParagraphBox } from '../edit/geometry';
import {
  around,
  boxFor,
  keptIn,
  linesOf,
  movedOnto,
  needsShaping,
  resizedFrom,
  roomIn,
  seenPlace,
  seenSize,
  settingOf,
  shiftToSeen,
  shiftToStored,
  storedPlace,
  topFor,
  toSeen,
  toStored,
  wordsIn,
} from './textBox';

/** Every letter half as wide as it is high. */
const half = (text: string) => [...text].length * 0.5;
const HELVETICA = 4;
const latin = settingOf('Sample', HELVETICA);
const arabic = settingOf('نص', HELVETICA);
const box = (x: number, y: number, width: number, height: number): ParagraphBox => ({ x, y, width, height });
const near = (seen: ParagraphBox) => ({ x: expect.closeTo(seen.x, 5), y: expect.closeTo(seen.y, 5), width: expect.closeTo(seen.width, 5), height: expect.closeTo(seen.height, 5) });

describe('the face a text box is drawn in', () => {
  it('is Amiri for all of it as soon as one letter is Arabic, as the core has it', () => {
    for (const text of ['محمد', 'Invoice فاتورة', '١٢٣', 'گچ', '\ufefb']) expect(needsShaping(text), text).toBe(true);
    for (const text of ['Sample 123', 'é — €', '', 'שלום']) expect(needsShaping(text), text).toBe(false);
    expect(settingOf('Invoice فاتورة', HELVETICA)).toBe(arabic);
  });

  it('is Helvetica when the file names one that is not a standard face', () => {
    expect(settingOf('Sample', -1)).toBe(latin);
    expect(settingOf('Sample', 13)).toBe(latin);
    expect(settingOf('Sample', 8)).not.toBe(latin);
  });
});

describe('the lines of a text box', () => {
  const lines = (text: string, most: number | null, splits = true) => linesOf(text, half, most, splits).map((line) => line.text);

  it('are those that were typed while there is room', () => {
    expect(lines('one two\n\nthree', null)).toEqual(['one two', '', 'three']);
    expect(lines('one two\n\nthree', 10)).toEqual(['one two', '', 'three']);
  });

  it('break at spaces where the room ends, and nowhere else', () => {
    expect(linesOf('one two-three four', half, 4.5, true)).toEqual([
      { text: 'one', goesOn: true },
      { text: 'two-three', goesOn: true },
      { text: 'four', goesOn: false },
    ]);
    expect(lines('one two three', 3.5)).toEqual(['one two', 'three']);
  });

  it('break a word longer than a line where PDFium does, and leave it whole where the core makes the box wider', () => {
    expect(lines('aaaaaaaaaa b', 2)).toEqual(['aaaa', 'aaaa', 'aa b']);
    expect(lines('aaaaaaaaaa b', 2, false)).toEqual(['aaaaaaaaaa', 'b']);
  });

  it('end, however long the text and however narrow the room', () => {
    expect(lines('x'.repeat(100_000), 0.1).length).toBeLessThanOrEqual(20_000);
    expect(lines('a '.repeat(50_000), 0.1).length).toBeLessThanOrEqual(20_001);
    expect(lines('text', 0)).toEqual(['text']);
    expect(lines('text', Number.NaN)).toEqual(['text']);
  });
});

describe('the box words need', () => {
  it('is as wide as the longest line and as high as all of them', () => {
    const one = boxFor('0123456789', 12, latin, half, null);
    expect(one.width).toBeCloseTo((5 + 0.278) * 12 + 1);
    expect(one.height).toBeCloseTo(1.169 * 12 + 0.5);
    const three = boxFor('01\n0123456789\n01', 12, latin, half, null);
    expect(three.width).toBeCloseTo(one.width);
    expect(three.height).toBeCloseTo(3 * 1.169 * 12 + 0.5);
  });

  it('has the room round Arabic that the core leaves', () => {
    const one = boxFor('محمد', 10, arabic, half, null);
    expect(one.width).toBeCloseTo(20 + 4 + 1);
    expect(one.height).toBeCloseTo(17.58 + 4 + 0.5);
  });

  /** As PDFium breaks lines: a word and the space after it have to fit. */
  const pdfium = (text: string, width: number, trail: number) => {
    const lines: string[] = [];
    let line = '';
    text.split(' ').forEach((word, index, words) => {
      const longer = index === 0 ? word : `${line} ${word}`;
      if (index > 0 && half(longer) + (index < words.length - 1 ? trail : 0) > width) {
        lines.push(line);
        line = word;
      } else line = longer;
    });
    return [...lines, line];
  };

  it('breaks in the file where it was seen to break, to the last word', () => {
    const text = 'one two three four five six seven eight nine ten eleven twelve';
    for (let most = 40; most < 400; most += 1.7) {
      const seen = linesOf(text, half, most / 12, true).map((line) => line.text);
      const { width, height } = boxFor(text, 12, latin, half, most);
      expect(pdfium(text, width / 12, latin.trail), `${most} points wide`).toEqual(seen);
      expect(height).toBeCloseTo(seen.length * 1.169 * 12 + 0.5);
    }
  });

  it('gives back the room it was made from', () => {
    for (const setting of [latin, arabic]) {
      const { width } = boxFor('aaaa bbbb cccc dddd', 12, setting, half, 60);
      expect(Math.abs(roomIn(width, 12, setting) - 60)).toBeLessThan(6);
    }
  });
});

describe('whether a width keeps its lines', () => {
  const mark = (text: string, width: number, atStart = true) => ({ text, size: 12, box: box(0, 0, width, 40), atStart });

  it('no: a box as wide as its words, or wider, lets them run on', () => {
    expect(keptIn(mark('Sample', boxFor('Sample', 12, latin, half, null).width), latin, half)).toBeNull();
    expect(keptIn(mark('Sample', 300), latin, half)).toBeNull();
    expect(keptIn(mark('One\nand two', 300), latin, half)).toBeNull();
  });

  it('yes: where they wrap in it, or do not stand at its start', () => {
    expect(keptIn(mark('one two three four', 60), latin, half)).toBeCloseTo(60 - 0.278 * 12);
    expect(keptIn(mark('Sample', 300, false), latin, half)).toBeCloseTo(300 - 0.278 * 12);
  });

  it('and one made from a room is kept to it, however often it is opened', () => {
    const text = 'one two three four five six';
    let width = boxFor(text, 12, latin, half, 70).width;
    for (let times = 0; times < 5; times += 1) {
      const kept = keptIn(mark(text, width), latin, half);
      expect(kept).not.toBeNull();
      const lines = linesOf(text, half, kept! / 12, true);
      expect(lines).toEqual(linesOf(text, half, 70 / 12, true));
      width = boxFor(text, 12, latin, half, kept).width;
    }
  });
});

describe('where it stands', () => {
  it('has the middle of its first line at the click, and stays on the page', () => {
    expect(topFor(100, 12, latin, 14, 800)).toBeCloseTo(100 + (0.35 - 0.945) * 12);
    expect(topFor(100, 12, arabic, 25, 800)).toBeCloseTo(100 + (0.35 - 1.124) * 12 - 2);
    expect(topFor(1, 12, latin, 14, 800)).toBe(0);
    expect(topFor(799, 12, latin, 14, 800)).toBe(786);
    expect(topFor(799, 12, latin, 900, 800)).toBe(0);
  });

  it('is shown by a line round the words, not round the room beside them', () => {
    expect(wordsIn(box(10, 20, 100, 30), 10, latin, true, false)).toEqual(near(box(10, 20, 97.22, 30)));
    expect(wordsIn(box(10, 20, 100, 30), 10, latin, false, false)).toEqual(near(box(10, 20, 100, 30)));
    expect(wordsIn(box(10, 20, 100, 30), 10, arabic, true, true)).toEqual(near(box(12, 22, 96, 26)));
  });
});

describe('a turned text', () => {
  it('has an upright box round it', () => {
    expect(around(box(10, 10, 40, 20), 0)).toEqual(box(10, 10, 40, 20));
    expect(around(box(10, 10, 40, 20), 90)).toEqual(near(box(20, 0, 20, 40)));
    expect(around(box(10, 10, 40, 20), 180)).toEqual(near(box(10, 10, 40, 20)));
    const side = (40 + 20) / Math.SQRT2;
    expect(around(box(10, 10, 40, 20), 45)).toEqual(near(box(30 - side / 2, 20 - side / 2, side, side)));
  });

  it('grows from the corner its lines start at', () => {
    expect(resizedFrom(box(10, 10, 40, 20), 0, { width: 80, height: 40 }, 0)).toEqual(near(box(10, 10, 80, 40)));
    expect(resizedFrom(box(10, 10, 40, 20), 0, { width: 80, height: 40 }, 1)).toEqual(near(box(-30, 10, 80, 40)));
    expect(resizedFrom(box(10, 10, 40, 20), 0, { width: 80, height: 40 }, 0.5)).toEqual(near(box(-10, 10, 80, 40)));
    // On its side, reading down: its first letter is at the top right of the box round it.
    const was = around(box(10, 10, 40, 20), 90);
    const now = around(resizedFrom(box(10, 10, 40, 20), 90, { width: 80, height: 40 }, 0), 90);
    expect([now.x + now.width, now.y]).toEqual([expect.closeTo(was.x + was.width, 5), expect.closeTo(was.y, 5)]);
  });

  it('is brought back onto the page by the box round it', () => {
    const page = { width: 100, height: 200 };
    expect(movedOnto(box(-10, 195, 40, 20), 0, page)).toEqual(near(box(0, 180, 40, 20)));
    expect(movedOnto(box(10, 10, 40, 20), 0, page)).toEqual(box(10, 10, 40, 20));
    expect(around(movedOnto(box(-15, 0, 40, 20), 90, page), 90)).toEqual(near(box(0, 0, 20, 40)));
  });
});

describe('a page that is stored turned', () => {
  const stored = { width: 200, height: 300 };

  it('has each of its corners where the person sees it', () => {
    expect(seenSize(stored, 1)).toEqual({ width: 300, height: 200 });
    expect(seenSize(stored, 2)).toEqual(stored);
    // Its top left corner as stored, a quarter turn clockwise each time.
    expect([0, 1, 2, 3].map((turns) => toSeen({ x: 0, y: 0 }, turns, stored))).toEqual([
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 200, y: 300 },
      { x: 0, y: 200 },
    ]);
  });

  it('is read and written as one place', () => {
    for (const turns of [0, 1, 2, 3]) {
      const there = toSeen({ x: 20, y: 70 }, turns, stored);
      expect(toStored(there, turns, stored)).toEqual({ x: 20, y: 70 });
      const [a, b] = [toStored(there, turns, stored), toStored({ x: there.x + 5, y: there.y - 3 }, turns, stored)];
      expect(shiftToStored([5, -3], turns)).toEqual([b.x - a.x, b.y - a.y]);
      expect(shiftToSeen(shiftToStored([5, -3], turns), turns)).toEqual([5, -3]);
    }
  });

  it('keeps a text that stands upright as one that is turned back', () => {
    for (const turns of [0, 1, 2, 3]) {
      for (const angle of [0, 90, 200, 315]) {
        const seen = { box: box(60, 40, 80, 14), angle };
        const place = storedPlace(seen, turns, stored);
        expect(place.rotation ?? 0).toBe((angle - 90 * turns + 720) % 360);
        const back = seenPlace(place, turns, stored);
        expect(back.angle).toBe(angle);
        expect(back.box).toEqual(near(seen.box));
      }
    }
    const { rect, unrotatedRect } = storedPlace({ box: box(60, 40, 80, 14), angle: 0 }, 1, stored);
    expect(rect.size).toEqual({ width: expect.closeTo(14, 5), height: expect.closeTo(80, 5) });
    expect(unrotatedRect?.size).toEqual({ width: 80, height: 14 });
  });

  it('shows a text that lies along the stored page on its side', () => {
    const lying = seenPlace({ rect: { origin: { x: 20, y: 30 }, size: { width: 80, height: 14 } } }, 1, stored);
    expect(lying.angle).toBe(90);
    expect(around(lying.box, 90)).toEqual(near(box(300 - 44, 20, 14, 80)));
  });
});
