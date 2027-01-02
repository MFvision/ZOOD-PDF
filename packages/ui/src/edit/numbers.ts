import type { TextDirection } from '../core/types';

/**
 * The numbers of a text that nobody touches, while the words round them are
 * typed.
 *
 * In which order the parts of "2026-05-14" are seen hangs on the letter before
 * it: after an Arabic one they run from the right. So a date turned round in
 * the box, and on the page after, when the word before it was deleted or gave
 * way to an English one (L129, 2027-01-01). The engine says of each such number
 * how it is typed to be seen as it is after every kind of letter
 * (`text.numbers`), and the box types it so as soon as another kind stands
 * before it.
 */

/** A number that turns round when another kind of letter stands before it, and what to type for it. */
export interface TextNumber {
  from: number;
  to: number;
  /** After an Arabic letter, after another one, and with none before it in its line. All are equally long. */
  arabic: string;
  latin: string;
  first: string;
}

/** What `text.numbers` answers: in the order they stand, and a number of several groups before its groups. */
export interface TextNumbers {
  numbers: TextNumber[];
}

/** What to put in the place of a part of a text that is as long. */
export interface Swap {
  from: number;
  to: number;
  text: string;
}

/** How many of the texts that were in the box are known again when typing is undone. */
const KNOWN = 500;

const LETTER = /[\p{L}\u200e\u200f\u061c]/u;
const ARABIC = /[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Thaana}]/u;
const HEBREW = /[\p{scx=Hebrew}\p{scx=Nko}\u200f]/u;
const DIGIT = /\p{Nd}/u;

/** `text` with each of these put in its place. */
export function swapped(text: string, swaps: readonly Swap[]): string {
  return swaps.reduce((now, swap) => now.slice(0, swap.from) + swap.text + now.slice(swap.to), text);
}

/** What to type for a number where it stands in `text`, in a box that runs in this direction. */
function typedIn(text: string, number: TextNumber, direction: TextDirection): string {
  const line = text.slice(text.lastIndexOf('\n', number.from - 1) + 1, number.from);
  const letter = [...line].reverse().find((c) => LETTER.test(c));
  if (letter === undefined) {
    // A text in English letters alone is set from the left, whichever way the one before it ran.
    const english = LETTER.test(text) && !ARABIC.test(text) && !HEBREW.test(text);
    return direction === 'ltr' || english ? number.latin : number.first;
  }
  return ARABIC.test(letter) ? number.arabic : HEBREW.test(letter) ? number.first : number.latin;
}

/** Whether a number goes on beside it: with a digit, or with a sign and then a digit. */
function goesOn(text: string, { from, to }: TextNumber): boolean {
  const on = ([next, further]: string[]): boolean =>
    next !== undefined && (DIGIT.test(next) || (!/\s/.test(next) && !LETTER.test(next) && further !== undefined && DIGIT.test(further)));
  return on([...text.slice(to, to + 2)]) || on([...text.slice(Math.max(0, from - 2), from)].reverse());
}

/** The numbers of `was` where they stand in `now`, without those that were typed into. */
function moved(numbers: readonly TextNumber[], was: string, now: string): TextNumber[] {
  const shorter = Math.min(was.length, now.length);
  let start = 0;
  while (start < shorter && was[start] === now[start]) start += 1;
  let end = was.length;
  const by = now.length - was.length;
  while (end > start && end + by > start && was[end - 1] === now[end + by - 1]) end -= 1;
  return numbers.flatMap((number) => {
    if (number.to > start && number.from < end) return [];
    const on = number.to <= start ? 0 : by;
    const there = { ...number, from: number.from + on, to: number.to + on };
    return goesOn(now, there) && !goesOn(was, number) ? [] : [there];
  });
}

/** The numbers of the text in a box, from when it is opened until its words go to the page. */
export class KeptNumbers {
  /** The texts that were in the box, with their numbers: undo goes back to them. */
  private readonly known = new Map<string, TextNumber[]>();
  /** Those that were there for no longer than it took to put their numbers right. */
  private readonly halfway = new Set<string>();

  constructor(
    private numbers: TextNumber[],
    private text: string,
    private readonly direction: TextDirection,
  ) {
    this.known.set(text, numbers);
  }

  /**
   * The text reads `now`. Answers what to put in the place of what for every
   * number that nobody touched to be seen as it was.
   */
  changed(now: string): Swap[] {
    const swaps: Swap[] = [];
    const kept: TextNumber[] = [];
    let whole = { to: 0, turned: false };
    for (const number of moved(this.numbers, this.text, now)) {
      // A group of a number: its own once that is no longer whole, and until then only a part of it.
      if (number.from < whole.to) {
        if (!whole.turned) kept.push(number);
        continue;
      }
      const text = typedIn(now, number, this.direction);
      whole = { to: number.to, turned: now.slice(number.from, number.to) !== text };
      if (whole.turned) swaps.push({ from: number.from, to: number.to, text });
      kept.push(number);
    }
    // Undo goes back through each of them.
    swaps.forEach((_, done) => this.halfway.add(swapped(now, swaps.slice(0, done))));
    [this.numbers, this.text] = [kept, swapped(now, swaps)];
    this.known.delete(this.text);
    this.known.set(this.text, kept);
    for (const old of [this.known, this.halfway]) {
      const [oldest] = old.keys();
      if (old.size > KNOWN && oldest !== undefined) old.delete(oldest);
    }
    return swaps;
  }

  /**
   * Typing was undone or done again, and the text reads `now`. Whether the
   * step is whole: not where its numbers are still to be put right, or back.
   */
  wentBack(now: string): boolean {
    if (this.halfway.has(now)) return false;
    [this.numbers, this.text] = [this.known.get(now) ?? moved(this.numbers, this.text, now), now];
    return true;
  }
}
