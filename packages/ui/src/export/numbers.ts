import type { TextDirection, TextLineData, TextLink } from '../core/types';
import type { OwnRun } from './looks';

/**
 * Numbers that stand from the left on an Arabic page: "14-05-2026",
 * "+966 50 123 4567". The core reads them as they are seen and says which
 * they are (`export.lines`, `numbers`). Word, PowerPoint, Excel and browsers
 * lay text out anew, and after an Arabic word no hyphen and no blank holds
 * digits together (UAX #9): until 2027-01-01 that date was seen as
 * "2026-05-14" in the file made from the page (row L129). The text stays as it
 * was, so that it is found by what people see; the signs Unicode has for this,
 * which are not seen, go round the number.
 */

/** Letters `from` up to `to`. */
export type Stretch = readonly [from: number, to: number];

/** What follows is as after a Latin letter: its digits hold together. */
const FROM_LEFT = '\u200E';
/** What follows is no part of the number. */
const FROM_RIGHT = '\u200F';

const RTL = '\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF';
/** A letter; the signs themselves count as one of their side. */
const LETTER = /[\p{L}\u200E\u200F]/gu;
const ARABIC = new RegExp(`^[${RTL}\u200F]$`, 'u');
/** The first letter or digit of what comes after a number. */
const NEXT = /[\p{L}\p{Nd}]/u;
/** Digits with single signs between them: seen right where no letter is before them. */
const HOLDS = /^\d+(?:[-+/:.,]\d+)*[%$€£¥]?$/;

/** What is round a text in the same paragraph, and the side the paragraph runs from. */
export interface Around {
  rtl: boolean;
  before?: string;
  after?: string;
}

/** What is round line `k` of a box: its lines are one paragraph, broken where the page broke them. */
export function aroundLine(box: { lines: readonly string[]; direction: TextDirection }, k: number): Around {
  return { rtl: box.direction === 'rtl', before: box.lines.slice(0, k).join(' '), after: box.lines.slice(k + 1).join(' ') };
}

/** A text with the signs in it, and where its stretches are now. */
export interface Signed {
  text: string;
  links?: TextLink[];
  runs?: OwnRun[];
  /** The numbers, each with the sign before it. */
  numbers: Stretch[];
}

/** `text` with the signs its `numbers` need, its links and its words of another look moved with it. */
export function signed(
  text: string,
  numbers: readonly Stretch[] | undefined,
  around: Around,
  links?: readonly TextLink[],
  runs?: readonly OwnRun[],
): Signed {
  const put: { at: number; sign: string }[] = [];
  let out = around.before ?? '';
  let at = 0;
  for (const [from, to] of numbers ?? []) {
    out += text.slice(at, from);
    const last = [...out.matchAll(LETTER)].at(-1)?.[0];
    const number = text.slice(from, to);
    // The first letter says which side a paragraph runs from, where nothing
    // else does: no sign for the left before it.
    const sign = last ? (ARABIC.test(last) ? FROM_LEFT : '') : around.rtl && !HOLDS.test(number) ? FROM_RIGHT + FROM_LEFT : '';
    if (sign) put.push({ at: from, sign });
    out += sign + number;
    const next = NEXT.exec(text.slice(to) + (around.after ?? ''))?.[0];
    if (sign && around.rtl && next && !ARABIC.test(next)) {
      put.push({ at: to, sign: FROM_RIGHT });
      out += FROM_RIGHT;
    }
    at = to;
  }
  const moved = (place: number) => place + put.reduce((sum, { at, sign }) => sum + (at < place ? sign.length : 0), 0);
  const move = <T extends { from: number; to: number }>(stretch: T): T => ({ ...stretch, from: moved(stretch.from), to: moved(stretch.to) });
  let whole = '';
  at = 0;
  for (const { at: place, sign } of put) {
    whole += text.slice(at, place) + sign;
    at = place;
  }
  return {
    text: whole + text.slice(at),
    ...(links ? { links: links.map(move) } : {}),
    ...(runs ? { runs: runs.map(move) } : {}),
    // In a text from the left a number is as any other word.
    numbers: (around.rtl ? (numbers ?? []) : []).map(([from, to]) => [moved(from), moved(to)]),
  };
}

const LITERAL = /[\\^$.*+?()[\]{}|/-]/g;

/** Finds the numbers of lines in a text put together from them, such as a cell's. */
export type FindNumbers = (text: string) => Stretch[];

/**
 * The numbers of `lines` that stand from the left, to be found where the core
 * hands the same words over without their places (a table's cells). A text that
 * is one line has those of that line. In any other, a number that as many Arabic
 * lines hold seen the other way is not among them.
 */
export function numbersOf(lines: readonly Pick<TextLineData, 'text' | 'numbers'>[]): FindNumbers {
  const words = (text: string) => text.trim().replace(/\s+/g, ' ');
  const times = new Map<string, number>();
  for (const { text, numbers } of lines) {
    for (const [from, to] of numbers ?? []) {
      const number = words(text.slice(from, to));
      if (number) times.set(number, (times.get(number) ?? 0) + 1);
    }
  }
  if (times.size === 0) return () => [];
  const pattern = (number: string) => new RegExp(`(?<!\\d)${number.replace(LITERAL, '\\$&').replace(/ /g, '\\s+')}(?!\\d)`, 'g');
  const inArabic = lines.filter(({ text }) => new RegExp(`[${RTL}]`).test(text));
  const found = [...times]
    .filter(([number, seen]) => inArabic.reduce((sum, { text }) => sum + [...text.matchAll(pattern(number))].length, 0) < seen * 2)
    // The longest first: a part of it is no number of its own.
    .sort(([a], [b]) => b.length - a.length)
    .map(([number]) => pattern(number));
  // None where two lines say the same and have other numbers.
  const whole = new Map<string, readonly Stretch[] | null>();
  for (const { text, numbers = [] } of lines) {
    const start = text.length - text.trimStart().length;
    const own = numbers.map(([from, to]): Stretch => [from - start, to - start]);
    const said = whole.get(text.trim());
    whole.set(text.trim(), said === undefined || String(said) === String(own) ? own : null);
  }
  return (text) => {
    const line = whole.get(text.trim());
    const start = text.length - text.trimStart().length;
    if (line) return line.map(([from, to]) => [from + start, to + start]);
    const out: Stretch[] = [];
    for (const one of found) {
      for (const match of text.matchAll(one)) {
        const [from, to] = [match.index, match.index + match[0].length];
        if (!out.some(([a, b]) => a < to && from < b)) out.push([from, to]);
      }
    }
    return out.sort((a, b) => a[0] - b[0]);
  };
}
