import { beside } from './codes';
import { DIGIT_SURE, ONE_THOUSAND } from './digits';
import type { DigitRun } from './digits';
import type { Box, GreyLine, LineWord } from './lines';
import { HANGS, PAD, SPACE, around, cellOf, familyOf, plain, unitRead, withUnits, wordCell } from './units';
import type { Cell, Measured, Stack } from './units';

/**
 * Lengths and weights in Arabic digits («١٤٥م»).
 *
 * The network that reads those digits says "a letter" for the unit, and a
 * number that touches a letter was none to it; or it took the «م» for a digit,
 * and «٣٨م» was read as ٥٣٨. Of 60 on a judge's pages none was right
 * (2027-01-01). Every Arabic unit hangs under the line the digits stand on:
 * by that the two are parted, and each is read alone.
 */

/** A number the network saw on a page's line, in the page's pixels. */
export interface SeenNumber {
  line: number;
  x0: number;
  x1: number;
  text: string;
  joined: boolean;
  sure: number;
}

/** White left over and under a number that is looked at alone, in parts of its height. */
const ROOM = 0.15;
/** What ends so far over the foot of the digits beside it, in parts of their height, is a «٬» and no digit. */
const HIGH = 0.2;
/** The digits that stand on the line, all but the small ٠. */
const TALL_DIGIT = /[١-٩۴-۶]/;
/** A number has no more signs than this. */
const MOST_SIGNS = 15;
/** A line holds no more columns of ink than this. */
const MOST_ON_LINE = 120;
/** A unit is no wider than this, in parts of the digits' height. */
const REACH = 2.5;

/** What came of a number in Arabic digits and its unit in the first reading. «١كم» and «٧كغ» were «اكم» and «لاكغ», which are no words. */
const GARBLED = /^(?=.*[^\u0621-\u064A]).*[\u0621-\u064A]$|^(?:[اأ]{1,2}|لا)ك[مغ]$/;

/** The white round a number that is looked at alone. With the whole line's over it «٩٣» was half as sure. */
const whiteOver = ({ y0, y1 }: Stack) => Math.max(3, Math.round(ROOM * (y1 - y0)));

/** As tall as most of `digits` are. */
const tallOf = (digits: readonly Stack[]) => digits.map((s) => s.y1 - s.y0).sort((a, b) => a - b)[digits.length >> 1]!;

/** What most of `digits` stand on. */
function footOf(digits: readonly Stack[]): number {
  const feet = digits.map((s) => s.y1).sort((a, b) => a - b);
  return feet[Math.floor(feet.length / 2)]!;
}

/**
 * `run` as the print has it, or null where other signs stand there than it
 * names: of every digit it missed, or made of a letter, something is left.
 * Naskh sets «٬» over the digit beside it, so high that no digit ends there,
 * and the network takes it for a ٢: «٤٧٬٣٨٥» was ٤٧٢٣٨٥. By that it is told from
 * a «٫» too, a thousand times apart and alike on a scan (2027-01-01). Where it
 * stands low, as in Cairo, the likelier is taken and told of (`open`).
 */
export function asPrinted(run: DigitRun, signs: readonly Stack[]): { run: DigitRun; open: boolean } | null {
  const pieces = signs.flatMap((s) => s.parts ?? [s]);
  const said = [...run.text];
  if (pieces.length !== said.length) return null;
  const digits = pieces.filter((_, i) => TALL_DIGIT.test(said[i]!));
  if (digits.length === 0) return { run, open: false };
  const foot = footOf(digits);
  const tall = tallOf(digits);
  const high = (s: Stack) => s.y1 <= foot - HIGH * tall;
  const odd = pieces.flatMap((s, i) => (TALL_DIGIT.test(said[i]!) && (high(s) || s.y1 >= foot + HANGS * tall) ? [i] : []));
  if (odd.length > 0) {
    const text = said.map((c, i) => (i === odd[0] ? '٬' : c)).join('');
    return odd.length === 1 && high(pieces[odd[0]!]!) && ONE_THOUSAND.test(text) ? { run: { ...run, text }, open: false } : null;
  }
  if (!run.thousands) return { run, open: false };
  const { text, sure, digits: others } = run.thousands;
  const mark = [...text].indexOf('٬');
  // A mark is there, whatever it was unsure of.
  if (high(pieces[mark]!)) return { run: { ...run, text, sure: others }, open: false };
  if (sure <= run.sure) return { run, open: false };
  return '٬,،'.includes(said[mark]!) ? { run: { ...run, text, sure }, open: true } : { run, open: false };
}

/** So far a «م» that was taken for a digit reaches under the others, in parts of their height. An «٨» does a little beside the small «٥» of Naskh, and «٨٥كغ» was none. */
const UNDER = 0.25;

/** Whether `s` reaches under the line digits of this height stand on, as a unit does. A «٫» does too: it is narrow, and all of it is low. */
const hangs = (s: Stack, foot: number, high: number, least = HANGS) => s.y1 >= foot + least * high && !(s.y0 >= foot - 0.5 * high && s.x1 - s.x0 < 0.5 * high);

/** So many cells above and under one that hold a length each, and it is looked at too, though the network saw no digit in it. */
const LEAST_MATES = 2;

/** A piece so tall, in parts of the tallest on its line, is a letter or a digit of its own; what is smaller belongs to one. */
const OWN_PIECE = 0.5;

/** The print of a cell with pieces apart that only lean over each other, as the «٧» of «٧كم» does over its «ك»: its dots stay with a letter. */
function apart(cell: Cell | null): Cell | null {
  if (!cell) return null;
  const high = Math.max(...cell.stacks.map((s) => s.y1 - s.y0));
  return {
    ...cell,
    stacks: cell.stacks.flatMap((stack) => {
      const large = (stack.parts ?? []).filter((s) => s.y1 - s.y0 >= OWN_PIECE * high);
      if (large.length < 2) return [stack];
      const over = (a: Stack, b: Stack) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const groups = large.map((s) => [s]);
      for (const small of stack.parts!) if (!large.includes(small)) groups.reduce((a, b) => (over(b[0]!, small) > over(a[0]!, small) ? b : a)).push(small);
      return groups.map((all) => (all.length > 1 ? { ...around(all), parts: all } : all[0]!)).sort((a, b) => a.x0 + a.x1 - b.x0 - b.x1);
    }),
  };
}

/** White between two digits of one number is no wider than this, in parts of their height: beside a ١ it is wide. */
const WITHIN = 0.5;

/**
 * The print of a number the network saw as `text`: `own`, and of «٩٤٬٢١٩», of
 * which it saw ٩٤٫٢ and then letters, the digits that its mark still asks for,
 * where as many follow that stand as its own do.
 */
function wholeNumber(all: readonly Stack[], own: readonly Stack[], text: string): Stack[] {
  const mark = /^[٠-٩۴-۶]+[٬٫.,،]([٠-٩۴-۶]{0,2})$/.exec(text);
  const digits = own.filter((_, k) => TALL_DIGIT.test([...text].reverse()[own.length - 1 - k] ?? ''));
  if (!mark || digits.length === 0) return [...own];
  const foot = footOf(digits);
  const tall = tallOf(digits);
  const last = all.indexOf(own[own.length - 1]!);
  const next = all.slice(last + 1, last + 4 - mark[1]!.length);
  const like = (s: Stack, k: number) =>
    s.x0 - all[last + k]!.x1 <= WITHIN * tall && Math.abs(s.y1 - foot) <= 0.15 * tall && Math.abs(s.y1 - s.y0 - tall) <= 0.15 * tall;
  return next.length === 3 - mark[1]!.length && next.every(like) ? [...own, ...next] : [...own];
}

/**
 * A number with the digits beside it that the network took for letters: of
 * «٢١٨كغ» it saw ١٨, of «٥٠كم» the ٠ alone. `last` is where its unit begins: the
 * first stack to its left that hangs under the line.
 */
function grown(all: readonly Stack[], own: readonly Stack[]): { others: Stack[]; last: number } {
  const others = [...own];
  const large = (stacks: readonly Stack[]) => stacks.filter((s) => s.y1 - s.y0 >= 0.5 * Math.max(...stacks.map((o) => o.y1 - o.y0)));
  let last = all.indexOf(own[0]!) - 1;
  // Nothing but a ٠: what stands beside it is as tall as digits are here.
  const beside = all[last];
  const lone = own.length === 1 && beside !== undefined && own[0]!.y1 - own[0]!.y0 < 0.4 * (beside.y1 - beside.y0);
  if (lone && own[0]!.x0 - beside.x1 <= 2 * WITHIN * (beside.y1 - beside.y0)) {
    others.unshift(beside);
    last -= 1;
  }
  const digits = large(others);
  const [foot, tall] = [footOf(digits), tallOf(digits)];
  const stands = (s: Stack) => Math.abs(s.y1 - foot) <= 0.12 * tall && Math.abs(s.y1 - s.y0 - tall) <= 0.15 * tall;
  const zero = (s: Stack) => Math.max(s.y1 - s.y0, s.x1 - s.x0) <= 0.35 * tall && s.y0 >= foot - 0.8 * tall && s.y1 <= foot - 0.2 * tall;
  while (last >= 0 && others.length < MOST_SIGNS && (stands(all[last]!) || zero(all[last]!)) && others[0]!.x0 - all[last]!.x1 <= WITHIN * tall) {
    others.unshift(all[last]!);
    last -= 1;
  }
  for (let next = all.indexOf(own[own.length - 1]!) + 1; next < all.length && zero(all[next]!) && all[next]!.x0 - all[next - 1]!.x1 <= 2 * WITHIN * tall; next += 1) others.push(all[next]!);
  return { others, last };
}

/** Two numbers no farther apart than this, in parts of their height, are one: a space is wider. */
const NEXT = 0.25;
/** White no wider than this, in parts of the digits' height, is within a letter joined to the next, seldom beside a digit. */
const HAIR = 0.05;
/** A «ك» is so wide at least, in parts of the digits' height, and no digit is. */
const WIDE = 0.85;
/** So sure of a word, it is that word. */
const SURE_WORD = 80;
/** A word of three letters or more, and no unit. */
const A_WORD = /^(?!(?:كجم|ملم|لتر)$)[\u0621-\u064A]{3,}$/;

/**
 * Whether a word stands beside the number, not a unit: «٨ علم» became ٨ملم, and
 * «٣ اسم» ١٣سم. An «ا» of it that was taken for a ١ stands nearer to the word.
 */
function isWord(words: readonly LineWord[], at: Box, unit: readonly Stack[], others: readonly Stack[]): boolean {
  const area = around(unit);
  const word = words.find(({ box, ...one }) => one.confidence >= SURE_WORD && A_WORD.test(plain({ box, ...one })) && !GARBLED.test(plain({ box, ...one })) && box[0] - at[0] <= area.x0 + 2 && box[2] - at[0] >= area.x1 - 2);
  if (!word) return false;
  const end = word.box[2] - at[0];
  const taken = others.filter((s) => (s.x0 + s.x1) / 2 < end).length;
  if (taken === 0) return true;
  if (taken === others.length) return false;
  const near = Math.max(1, others[0]!.x0 - area.x1);
  return others[taken]!.x0 - others[taken - 1]!.x1 >= 2 * near;
}

/** The numbers of `seen` with a unit right at their left: where each of the two stands. `byLine`: the page as read so far. */
export function arabicLengths(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][], seen: readonly SeenNumber[]): Measured[] {
  const found: Measured[] = [];
  const add = (line: number, { at, line: cut }: Cell, unit: readonly Stack[], others: readonly Stack[]) => {
    const high = Math.max(...others.map((s) => s.y1 - s.y0));
    const foot = footOf(others);
    const [area, number] = [around(unit), around(others)];
    if (!hangs(area, foot, high) || area.x1 - area.x0 < 0.3 * high || others.some((s) => hangs(s, foot, high))) return;
    const above = whiteOver(number);
    const room = Math.max(1, Math.min(PAD, Math.floor((number.x0 - area.x1) / 2)));
    const parts = { number: [...others].reverse(), unit: { line: cut, area }, power: null };
    found.push({
      line,
      unit: '',
      digits: others.length,
      signed: false,
      spaced: false,
      ink: [at[0] + number.x0, at[1] + number.y0, at[0] + number.x1, at[1] + number.y1],
      number: [at[0] + number.x0 - room, at[1] + number.y0 - above, at[0] + number.x1 + above, at[1] + number.y1 + above],
      rest: [at[0] + area.x0, at[1] + Math.min(area.y0, number.y0) - above, at[0] + area.x1, at[1] + Math.max(area.y1, number.y1) + above],
      power: null,
      print: parts.unit,
      looks: familyOf(parts),
      signs: others,
    });
  };
  for (const { line, x0, x1, text } of seen) {
    const box = boxes[line];
    if (!box || found.some((cell) => cell.line === line && cell.rest[0] < x1 && cell.number[2] > x0)) continue;
    const cell = apart(cellOf(page, box, MOST_ON_LINE));
    if (!cell) continue;
    const { stacks, at } = cell;
    const [from, to] = [x0 - at[0], x1 - at[0]];
    const inside = (s: Stack) => (s.x0 + s.x1) / 2 >= from - 1 && (s.x0 + s.x1) / 2 <= to + 1;
    const first = stacks.findIndex(inside);
    if (first < 0) continue;
    const own = wholeNumber(stacks, stacks.filter(inside), text);
    // «٤٥كغ» came as a ٤ and a ٥, each a number, and ٤كغ was left of it.
    for (const more of seen) {
      const next = stacks[stacks.indexOf(own[own.length - 1]!) + 1];
      if (more.line !== line || more.x0 < x1 || more.joined || !next || (next.x0 + next.x1) / 2 < more.x0 - at[0] - 1) continue;
      const wide = next.x0 - own[own.length - 1]!.x1;
      if (wide > NEXT * Math.max(...own.map((s) => s.y1 - s.y0))) break;
      own.push(...stacks.filter((s) => !own.includes(s) && (s.x0 + s.x1) / 2 >= more.x0 - at[0] - 1 && (s.x0 + s.x1) / 2 <= more.x1 - at[0] + 1));
    }
    // The unit: letters to the left of the number, or its first "digit", where that hangs under the others.
    const rest = own.slice(1);
    const tall = (all: readonly Stack[]) => Math.max(...all.map((s) => s.y1 - s.y0));
    const inNumber = rest.length > 0 && hangs(own[0]!, footOf(rest), tall(rest), UNDER);
    const { others, last } = grown(stacks, inNumber ? rest : own);
    const high = tall(others);
    if (last < 0 || others[0]!.x0 - stacks[last]!.x1 > SPACE * high) continue;
    const unit = [stacks[last]!];
    // The «ك» of a «كم» that is not quite joined to its «م», as in Cairo, stands like a digit: «٣كم» was lost in a frame.
    if (others.length > 1 && others[0]!.x0 - unit[0]!.x1 <= Math.max(1, HAIR * high) && others[0]!.x1 - others[0]!.x0 >= WIDE * high) unit.push(others.shift()!);
    if (isWord(byLine[line]!, at, unit, others)) continue;
    let k = last - 1;
    for (; k >= 0 && unit[0]!.x0 - stacks[k]!.x1 <= 0.5 * SPACE * high && stacks[last]!.x1 - stacks[k]!.x0 <= REACH * high; k -= 1) unit.unshift(stacks[k]!);
    // «٧١٨ كرسي»: a word goes on where a unit ends.
    if (k >= 0 && unit[0]!.x0 - stacks[k]!.x1 <= 0.5 * SPACE * high) continue;
    add(line, cell, unit, others);
  }
  // «٣٨٧كم» in a sentence was all letters to the network, and "87/*#كم" to Tesseract: signs that are no word, and then a unit's last letter.
  const parted = (cell: Cell, line: number) => {
    const high = Math.max(...cell.stacks.slice(1).map((s) => s.y1 - s.y0));
    const foot = footOf(cell.stacks.slice(1));
    let last = cell.stacks.findIndex((s) => hangs(s, foot, high));
    // A hair of white is left between «س» and «م» in Cairo.
    while (last >= 0 && last < cell.stacks.length - 1 && cell.stacks[last + 1]!.x0 <= cell.stacks[last]!.x1 + 1) last += 1;
    if (last >= 0 && last < cell.stacks.length - 1) add(line, cell, cell.stacks.slice(0, last + 1), cell.stacks.slice(last + 1));
  };
  byLine.forEach((words, k) => {
    for (const word of words) {
      if (!GARBLED.test(plain(word)) || found.some((cell) => cell.line === k && cell.rest[0] < word.box[2] && cell.number[2] > word.box[0])) continue;
      const cell = apart(wordCell(page, boxes[k]!, words, word, 'م'));
      if (cell) parted(cell, k);
    }
  });
  // «٧٦كغ» was all letters to the network: among others like it, its print tells.
  const whole = (k: number): LineWord => ({ text: '', box: boxes[k]!, confidence: 0, line: k });
  const mates = [...found];
  boxes.forEach((box, k) => {
    if (byLine[k]!.length > 2 || found.some((cell) => cell.line === k) || mates.filter((cell) => byLine[cell.line]!.length <= 2 && beside(whole(cell.line), whole(k))).length < LEAST_MATES) return;
    const cell = apart(cellOf(page, box));
    if (cell) parted(cell, k);
  });
  return found;
}

/** So sure of a unit its print looks like too, and it is that unit. */
const AGREED = 50;

/** `cells` with their units: what the print looks like, where a reading of it says so too; else as `withUnits` has it. */
export function withArabicUnits(cells: readonly Measured[], again: readonly (readonly LineWord[][])[]): Measured[] {
  const seen = cells.map((cell, k): Measured | null => {
    // «لم», «ام» and «مم» for a «م»: what the cut left of the digit beside it, or its own tail.
    const read = (word: LineWord) => unitRead(cell.looks === 'م' ? plain(word).replace(/^[األم]+(?=م$)/, '') : plain(word));
    const agreed = again.flatMap((reading) => (reading[k] ?? []).filter((word) => cell.looks && read(word) === cell.looks).map(({ confidence }) => confidence));
    return agreed.length > 0 ? { ...cell, unit: cell.looks!, guessed: agreed.length < 2 && Math.max(...agreed) < AGREED } : null;
  });
  const open = cells.flatMap((_, k) => (seen[k] ? [] : [k]));
  const others = withUnits(open.map((k) => cells[k]!), again.map((reading) => open.map((k) => reading[k]!)));
  return [...seen.filter((cell) => cell !== null), ...others];
}

/** «٥٠» came as a ٥ and a ٠, each a word. */
const NO_LETTERS = /^[^\p{L}]+$/u;

/** So sure of a number in the other model's digits is it that one (of 100). */
const READ = 90;

/** So sure of a number the network is asked no more, where it saw as many signs as stand there. */
const CLEAR = 0.98;

/**
 * Where the numbers of `seen` stand that the network was not sure of, each to
 * be looked at alone: with the line's rules, and the words above and under it,
 * in the picture its digits are small, and «٨٦٬٩٥٨» and ٧١٥ were thrown away
 * for a doubt that was gone once nothing else was there (2027-01-01). Sure or
 * not, a cell that holds more signs than it named is looked at: «٥٠» was ٥,
 * and no one was told (`short`).
 */
export function numbersToSee(page: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][], seen: readonly SeenNumber[]): { at: number; cell: Measured; short: boolean }[] {
  return seen.flatMap(({ line, x0, x1, joined, sure, text }, k) => {
    const box = boxes[line];
    // A cell of its own is looked at whole: a «٠» at its end was missed.
    const words = byLine[line]!;
    const alone = (words.length <= 1 || words.every((word) => NO_LETTERS.test(plain(word)))) && seen.filter((other) => other.line === line).length === 1;
    if (!box || joined || (sure >= CLEAR && !alone)) return [];
    const cell = apart(cellOf(page, box, MOST_ON_LINE));
    if (!cell) return [];
    const { stacks, at } = cell;
    const middle = (s: Stack) => at[0] + (s.x0 + s.x1) / 2;
    const inside = stacks.filter((s) => middle(s) >= x0 - 1 && middle(s) <= x1 + 1);
    if (inside.length === 0) return [];
    const own = alone && stacks.length <= MOST_SIGNS ? stacks : wholeNumber(stacks, inside, text);
    const short = alone && own.length <= MOST_SIGNS && own.flatMap((one) => one.parts ?? [one]).length > [...text].length;
    // The other model read all that stands there, surely: a "400" the network made one sign of (`list.pdf`).
    const [first, more] = words;
    if (short && sure < CLEAR && first && !more && first.confidence >= READ && /^\d[\d.,/]*$/.test(plain(first)) && plain(first).length >= own.length) return [];
    if (sure >= CLEAR && !short) return [];
    const ink = around(own);
    const on = (s: Stack, pad: number): Box => [at[0] + s.x0 - pad, at[1] + s.y0 - pad, at[0] + s.x1 + pad, at[1] + s.y1 + pad];
    return [{ at: k, short, cell: { line, unit: '', digits: own.length, signed: false, spaced: false, ink: on(ink, 0), number: on(ink, whiteOver(ink)), rest: on(ink, 0), power: null, signs: own } }];
  });
}

const spread = (box: Box) => box[2] - box[0];
const shared = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
/** Read less surely than this, a number is told of. */
const SURE = 0.9;

/**
 * Each of `cells` as read: the number the network saw in it alone, as many
 * signs as stand there, and its unit. `unclear`: how many may be wrong.
 */
export function withArabicLengths(byLine: readonly LineWord[][], cells: readonly Measured[], alone: readonly (readonly DigitRun[])[]): { byLine: LineWord[][]; taken: Box[][]; unclear: number } {
  const out = byLine.map((words) => [...words]);
  const taken: Box[][] = byLine.map(() => []);
  let unclear = 0;
  cells.forEach((cell, k) => {
    const [seen, more] = alone[k] ?? [];
    const { run, open } = (seen && !more && asPrinted(seen, cell.signs ?? [])) || { run: null, open: false };
    if (!run || run.sure < DIGIT_SURE || !/^[٠-٩](?:[٠-٩٬٫,.]*[٠-٩])?$/.test(run.text)) {
      unclear += 1;
      return;
    }
    if (run.sure < SURE || cell.guessed || open) unclear += 1;
    const box: Box = [Math.min(cell.rest[0], cell.ink[0]), cell.number[1], Math.max(cell.rest[2], cell.ink[2]), cell.number[3]];
    const line = out[cell.line]!;
    const under = (word: LineWord) => shared(word.box, box) > 0.5 * Math.min(spread(word.box), spread(box));
    const word: LineWord = { text: run.text + cell.unit, box, confidence: Math.round(run.sure * 100), line: cell.line };
    const at = line.findIndex(under);
    const middle = (one: LineWord) => one.box[0] + one.box[2];
    // Where nothing was read under it: before the first word to its left.
    const place = at >= 0 ? at : line.findIndex((other) => middle(other) < middle(word));
    const kept = line.filter((other, n) => n < (place < 0 ? line.length : place) && !under(other));
    const rest = place < 0 ? [] : line.slice(place).filter((other) => !under(other));
    out[cell.line] = [...kept, word, ...rest];
    taken[cell.line]!.push(box);
  });
  return { byLine: out, taken, unclear };
}

/** What is left of a number before its unit, and the unit: '١8"اكغ', "/اكغ". */
const LEFT_OVER = /^(?=.*[^\u0621-\u064A]).+(?:ك[مغ]|كجم|سم)$/;
const A_LENGTH = /^-?(?:\d+(?:[.,]\d+)*|[٠-٩]+(?:[٫٬.,][٠-٩]+)*)(?:ك[مغ]|كجم|سم)$/;

/** How many lengths and weights are still no number with a unit: the person is told to look at them. */
export const unreadLengths = (byLine: readonly LineWord[][]): number => byLine.flat().filter((word) => LEFT_OVER.test(plain(word)) && !A_LENGTH.test(plain(word))).length;
