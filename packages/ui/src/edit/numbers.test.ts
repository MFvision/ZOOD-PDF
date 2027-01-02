import { describe, expect, it } from 'vitest';
import type { TextDirection } from '../core/types';
import { KeptNumbers, swapped } from './numbers';
import type { TextNumber } from './numbers';

/**
 * A box that is typed in: each text is the one a person has made of the one
 * before, and the answers are what the box shows then.
 */
function typing(text: string, numbers: TextNumber[], direction: TextDirection = 'rtl') {
  const kept = new KeptNumbers(numbers, text, direction);
  let shown = text;
  return {
    kept,
    type: (now: string): string => (shown = swapped(now, kept.changed(now))),
    shown: () => shown,
  };
}

/** A number of `text` as the engine gives it: `typed` after an Arabic letter, `seen` after another one. */
const number = (text: string, typed: string, seen: string, more: Partial<TextNumber> = {}): TextNumber => {
  const from = text.indexOf(typed);
  return { from, to: from + typed.length, arabic: typed, latin: seen, first: seen, ...more };
};

const DATE = 'موعد التسليم 2026-05-14 في المقر';
const date = number(DATE, '2026-05-14', '14-05-2026');

describe('a number that nobody touches', () => {
  it('is typed from its other end once no Arabic word stands before it', () => {
    expect(typing(DATE, [date]).type('2026-05-14 في المقر')).toBe('14-05-2026 في المقر');
    expect(typing(DATE, [date]).type('Date 2026-05-14 في المقر')).toBe('Date 14-05-2026 في المقر');
    expect(typing(DATE, [date]).type('موعد التسليم Ref 2026-05-14 في المقر')).toBe('موعد التسليم Ref 14-05-2026 في المقر');
  });

  it('stays as it is typed after another Arabic word, and whatever comes after it', () => {
    for (const now of ['بتاريخ 2026-05-14 في المقر', 'موعد التسليم 2026-05-14', 'موعد التسليم 2026-05-14 at the office']) {
      expect(typing(DATE, [date]).type(now)).toBe(now);
    }
  });

  it('goes back and forth with each letter that is typed before it', () => {
    const box = typing(DATE, [date]);
    expect(box.type('2026-05-14 في المقر')).toBe('14-05-2026 في المقر');
    expect(box.type('D14-05-2026 في المقر')).toBe('D14-05-2026 في المقر');
    expect(box.type('14-05-2026 في المقر')).toBe('14-05-2026 في المقر');
    expect(box.type('ف14-05-2026 في المقر')).toBe('ف2026-05-14 في المقر');
    expect(box.type('في 2026-05-14 في المقر')).toBe('في 2026-05-14 في المقر');
  });

  it('asks only its own line what stands before it', () => {
    const text = `الموعد\n2026-05-14`;
    const first = { ...number(text, '2026-05-14', '14-05-2026'), first: '2026-05-14' };
    expect(typing(text, [first]).type('الموعد الجديد\n2026-05-14')).toBe('الموعد الجديد\n2026-05-14');
    expect(typing(text, [first]).type('الموعد 2026-05-14')).toBe('الموعد 2026-05-14');
    expect(typing(text, [first]).type('الموعد\nDate 2026-05-14')).toBe('الموعد\nDate 14-05-2026');
  });

  it('with no letter before it, runs as its text does: from the left where that is all in English', () => {
    // Set from the left, as a program that knows a telephone number sets it.
    const text = 'هاتف 050 555 0134';
    const phone = number(text, '050 555 0134', '0134 555 050', { first: '050 555 0134' });
    const box = typing(text, [phone]);
    expect(box.type('050 555 0134')).toBe('050 555 0134');
    expect(box.type('050 555 0134 R')).toBe('0134 555 050 R');
    expect(box.type('0134 555 050 في')).toBe('050 555 0134 في');
    expect(typing(text, [phone], 'ltr').type('050 555 0134')).toBe('0134 555 050');
  });

  it('is known behind a mark that says which way the words beside it run', () => {
    const text = 'الهاتف \u200e14-05-2026';
    expect(typing(text, [{ ...number(text, '14-05-2026', '14-05-2026'), arabic: '2026-05-14' }]).type('الهاتف 14-05-2026')).toBe('الهاتف 2026-05-14');
  });
});

describe('a number that was typed', () => {
  it('is left as it was typed, whatever comes before it later', () => {
    for (const typed of ['2026-05-15', '2026-5-14', '2026-05-141', '12026-05-14', '2026/05-14', '2026-05-14-3', '2026']) {
      const box = typing(DATE, [date]);
      const now = DATE.replace('2026-05-14', typed);
      expect(box.type(now)).toBe(now);
      expect(box.type(`${typed} في المقر`)).toBe(`${typed} في المقر`);
    }
  });

  it('is so in a text that was pasted over the one before', () => {
    expect(typing(DATE, [date]).type('Delivery: 2026-05-14, at noon')).toBe('Delivery: 2026-05-14, at noon');
  });

  it('is only the group that was: the others of it stay as they are seen', () => {
    const text = 'هاتف (011) 465-0000';
    const numbers = [
      number(text, '(011) 465-0000', '(011) 0000-465', { first: '0000-465 (011)' }),
      number(text, '465-0000', '0000-465'),
    ];
    expect(typing(text, numbers).type('Tel (011) 465-0000')).toBe('Tel (011) 0000-465');
    expect(typing(text, numbers).type('465-0000')).toBe('0000-465');
    // Once the whole of it was turned, where its groups stand is not known any more.
    const box = typing(text, numbers);
    expect(box.type('(011) 465-0000')).toBe('0000-465 (011)');
    expect(box.type('هاتف 0000-465 (011)')).toBe('هاتف (011) 465-0000');
  });
});

describe('undo', () => {
  it('goes back through the text whose numbers were still to be put right, to one that was seen', () => {
    const box = typing(DATE, [date]);
    const [without, shown] = ['2026-05-14 في المقر', '14-05-2026 في المقر'];
    expect(box.type(without)).toBe(shown);
    expect(box.kept.wentBack(without)).toBe(false);
    expect(box.kept.wentBack(DATE)).toBe(true);
    // Done again, and then something else is typed.
    expect(box.kept.wentBack(without)).toBe(false);
    expect(box.kept.wentBack(shown)).toBe(true);
    expect(box.type('ف14-05-2026 في المقر')).toBe('ف2026-05-14 في المقر');
  });

  it('brings back a number that was typed over', () => {
    const box = typing(DATE, [date]);
    box.type('موعد التسليم  في المقر');
    expect(box.kept.wentBack(DATE)).toBe(true);
    expect(box.type('2026-05-14 في المقر')).toBe('14-05-2026 في المقر');
  });

  it('knows the numbers of a text that it has not seen by what stayed', () => {
    const box = typing(DATE, [date]);
    expect(box.kept.wentBack('التسليم 2026-05-14 في المقر')).toBe(true);
    expect(box.type('2026-05-14 في المقر')).toBe('14-05-2026 في المقر');
  });

  it('remembers so many texts and no more', () => {
    const box = typing(DATE, [date]);
    for (let n = 0; n < 700; n += 1) box.type(`${DATE} ${'ا'.repeat(n % 50)} ${n}`);
    // Long gone: the date is known by what stayed.
    expect(box.kept.wentBack(DATE)).toBe(true);
    expect(box.type('2026-05-14 في المقر')).toBe('14-05-2026 في المقر');
  });
});
