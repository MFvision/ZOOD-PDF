import { describe, expect, it } from 'vitest';
import { directionOf, fromFirstWords, leadingOf, linesIn, matchedTo, typeset, wayOf } from './typeset';
import type { FaceMetrics } from './typeset';

/** A face half a letter wide for every character. */
const face: FaceMetrics = { ascent: 1, descent: 0.4, widthOf: (text) => text.length * 0.5 };

describe('letters in the typing box', () => {
  it('take the width the words have on the page', () => {
    // Ten letters at 20 points are 100 points wide in this face; on the page they are 90.
    expect(matchedTo([{ text: 'abcdefghij', width: 90 }], 20, face, true)).toBeCloseTo(0.9);
    // Several lines are taken together, by their width.
    expect(
      matchedTo([{ text: 'abcdefghij', width: 90 }, { text: 'abcde', width: 45 }], 20, face, false),
    ).toBeCloseTo(0.9);
  });

  it("are not made larger by what makes a line of the page longer than its letters", () => {
    // A space left at the end of a line, and a line stretched to the edge: 100 points of letters, and 20 more.
    const lines = [{ text: 'abcdefghij', width: 100 }, { text: 'abcdefgh', width: 85 }, { text: 'abcdefghij', width: 120 }];
    expect(matchedTo(lines, 20, face, true)).toBeCloseTo(1);
    // A short line says too little of a face to go by.
    expect(matchedTo([...lines, { text: 'abc', width: 24 }], 20, face, true)).toBeCloseTo(1);
    // For a face that stands in for the page's, the sum is the engine's own (`size_matching_width`).
    expect(matchedTo([{ text: 'abcdefghij', width: 80 }, { text: 'abcdefghij', width: 100 }], 20, face, false)).toBeCloseTo(0.9);
  });

  it('a face that stands in for another is never drawn larger, nor under three quarters', () => {
    expect(matchedTo([{ text: 'abcdefghij', width: 110 }], 20, face, false)).toBe(1);
    expect(matchedTo([{ text: 'abcdefghij', width: 110 }], 20, face, true)).toBeCloseTo(1.1);
    expect(matchedTo([{ text: 'abcdefghij', width: 40 }], 20, face, true)).toBe(0.75);
    expect(matchedTo([{ text: 'abcdefghij', width: 900 }], 20, face, true)).toBe(1.25);
  });

  it('nothing to go by leaves the size as it is', () => {
    expect(matchedTo([], 20, face, true)).toBe(1);
    expect(matchedTo([{ text: '  ', width: 30 }, { text: 'abc', width: 0 }], 20, face, true)).toBe(1);
  });

  it('stand on the baseline the page has', () => {
    // On the page: 20 points under the top, 40 px at two px a point.
    expect(typeset(20, 24, 1, face, 2)).toMatchObject({ fontSize: 40, lineHeight: 48, baseline: 40 });
    // Set smaller, the letters still stand on it.
    expect(typeset(20, 24, 0.8, face, 2)).toMatchObject({ fontSize: 32, lineHeight: 48, baseline: 40 });
    expect(typeset(20, 24, 1, null, 2)).toMatchObject({ baseline: 40, bleed: 0 });
  });

  it('a face taller than its line is given the room it reaches into', () => {
    // The 56 px of the face in the 48 of its line.
    expect(typeset(20, 24, 1, face, 2).bleed).toBeCloseTo(4);
    expect(typeset(20, 24, 1, { ...face, ascent: 0.9, descent: 0.2 }, 2).bleed).toBe(0);
  });

  it('are measured by their own lines, not by those beside them', () => {
    const line = (text: string, x: number, y: number, width = 100) => ({ text, x, y, width, height: 12 });
    const lines = [line('above', 50, 80), line('one', 50, 100), line('two', 50, 115, 60), line('beside', 300, 100), line('below', 50, 140)];
    expect(linesIn({ x: 50, y: 100, width: 100, height: 27 }, lines)).toEqual([{ text: 'one', width: 100 }, { text: 'two', width: 60 }]);
  });

  it('run the way their first letter does, whatever stands before it', () => {
    expect(directionOf('Total')).toBe('ltr');
    expect(directionOf('الاسم')).toBe('rtl');
    expect(directionOf('12 – ريال')).toBe('rtl');
    expect(directionOf('(a) الاسم')).toBe('ltr');
    expect(directionOf('٢٠٢٦ ,')).toBeNull();
    expect(directionOf('')).toBeNull();
  });

  it('run their own way in the place of a text in the other script, and its way otherwise', () => {
    for (const set of ['ltr', 'rtl'] as const) {
      expect(wayOf('It ends here.', set)).toBe('ltr');
      expect(wayOf('Hello\u060c', set)).toBe('ltr');
      expect(wayOf('ينتهي هنا. 2', set)).toBe('rtl');
      for (const text of ['ZOOD PDF محرر', 'محرر ZOOD', '12.5%', '٢٠٢٦ .', '']) expect(wayOf(text, set)).toBe(set);
    }
  });

  it('are put where they were typed, under the empty lines above them', () => {
    expect(fromFirstWords('Name')).toEqual({ words: 'Name', above: 0 });
    expect(fromFirstWords('\n  \nName\n\nDate')).toEqual({ words: 'Name\n\nDate', above: 2 });
    expect(fromFirstWords(' \n ')).toEqual({ words: ' \n ', above: 0 });
  });

  it('lines are as far apart as on the page', () => {
    expect(leadingOf(24, 1, 20)).toBe(24);
    // Three lines 30 points apart, the last of them 24 high.
    expect(leadingOf(84, 3, 20)).toBe(30);
    // A box that says nothing sensible is not believed.
    expect(leadingOf(10, 5, 20)).toBe(24);
  });
});
