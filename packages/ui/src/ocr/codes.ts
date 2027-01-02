import { CODE } from './lines';
import type { Box, GreyLine, LineWord } from './lines';
import { piecesIn } from './signs';

/**
 * Codes of capitals and digits («A4», «C3») alone in the cells of a table.
 *
 * Two or three characters are too few for the English model to tell a digit
 * by: A4 came back as «Ad» at 91, A5 as «AS» and C3 as «03» (2026-12-31).
 * Held to capitals and digits it reads them right, so the cells of a column
 * of codes are read twice more that way (`codeCells`), and the two readings
 * settled (`settleCodes`).
 */

/** All that a code is made of: the only characters these readings may give. */
export const CODE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** What a code may have been read as; the Arabic model makes «4م» of A4, «كم» of A5 and «6م/م» of M6, and either puts a mark before one. */
const LIKE_CODE = /^(?:["'“”‘’|]?[A-Za-z0-9]{1,5}|[\u0621-\u064A]{1,3}|(?=.*\d)(?=.*[\u0621-\u064A])[\d\u0621-\u064A/|."]{2,5})$/;
const ARABIC = /[\u0621-\u064A]/;
/** These fill cells of their own, among codes too. */
const ANSWER = /^(?:لا|نعم)$/;
/** V, I, A and o have the shapes of ٧, ١, ٨ and ٥: «AV» among Arabic numbers is ٨٧, and no sign of a column of codes. */
export const isCode = (text: string) => /^[A-Za-z][A-Za-z0-9]{0,4}$/.test(text) && /[^AVIOovil]/.test(text);
/** So many plain codes above and under a cell make its column one of codes. */
const LEAST_CODES = 2;

export const beside = (a: LineWord, b: LineWord) =>
  Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0]) >= 0.5 * Math.min(a.box[2] - a.box[0], b.box[2] - b.box[0]);

/** The lines that hold one word, itself like a code and in a column of them. */
export function codeCells(byLine: readonly LineWord[][]): number[] {
  const alone = byLine.flatMap((words) => (words.length === 1 && LIKE_CODE.test(words[0]!.text) ? words : []));
  const codes = alone.filter((word) => CODE.test(word.text) && word.confidence >= 80);
  return byLine.flatMap((words, k) => {
    const [word] = words;
    if (words.length !== 1 || !word || !LIKE_CODE.test(word.text)) return [];
    return codes.filter((other) => other !== word && beside(other, word)).length >= LEAST_CODES ? [k] : [];
  });
}

/** «4م» and A4: two readings that saw the same digit, each from its own end. On a Mac the second was sure of it at less than 40. */
const hasDigitOf = (word: LineWord, again: LineWord) => word.text.length === 2 && again.text.length === 2 && /\d/.test(again.text[1]!) && word.text[0] === again.text[1];

/** Whether `again`, held to capitals and digits, tells better than `word` what stands in the cell; `agreed`: another cut gave the same. */
function better(word: LineWord, again: LineWord, agreed: boolean): boolean {
  if (ANSWER.test(word.text) || !CODE.test(again.text)) return false;
  // An Arabic word this short, alone among codes, is seldom one: a fair reading of a code will do («كم» for A5, «الا»
  // for VI), and any, however poor, where it has the 4 of «4م» or two cuts gave it.
  if (ARABIC.test(word.text)) return hasDigitOf(word, again) || (agreed && word.confidence < 90) || again.confidence >= (word.confidence < 95 ? 60 : 90);
  // «Vi» is VI.
  if (/^[VIX][vix]+$/.test(word.text) && again.text === word.text.toUpperCase()) return true;
  // Digits alone may be a number after all: only a sure reading makes a letter of one, and of one read surely only
  // where it began with a 0, as a C does, or where two cuts gave the letter («85» for B5, «5» for S).
  // «8» of C8 in Noto Sans: two cuts saw the letter before it.
  if (/^\d$/.test(word.text) && agreed && again.confidence >= 65 && again.text === again.text[0] + word.text && /[A-Z]/.test(again.text)) return true;
  if (/^\d+$/.test(word.text)) return again.text.length === word.text.length && /[A-Z]/.test(again.text) && ((again.confidence >= 90 && (word.confidence < 90 || word.text.startsWith('0'))) || (agreed && again.confidence >= 70));
  if (!/\d/.test(again.text)) return false;
  // No code is written «Ad» or «Al»: the 4 and the 1 are what d and l were made of, however sure the other reading is.
  if (/^[A-Z][dl]$/.test(word.text) && again.text === word.text[0] + (word.text[1] === 'd' ? '4' : '1')) return true;
  return again.confidence >= 65 && again.text.length === word.text.replace(/[^A-Za-z0-9]/g, '').length;
}

/** A cell's box drawn in a little, by a part of its height. */
export function closer([x0, y0, x1, y1]: Box): Box {
  const by = 0.06 * (y1 - y0);
  return [x0 + by, y0 + by, x1 - by, y1 - by];
}

/**
 * Whether a code as it was kept may still be another: no code has small
 * letters, and an S that is a 5 («AS» for A5) was read at 90 and less, where
 * «GS» and «OK» came at 94 and more. An O and a 0 differ as little.
 */
const doubtful = (word: LineWord) =>
  // «04» is as likely a C4.
  /^0\d/.test(word.text) ||
  (!/^\d+$/.test(word.text) &&
  !ANSWER.test(word.text) &&
  (CODE.test(word.text) ? /[SOZ]/.test(word.text) && word.confidence < 93 : word.confidence < 95));

/**
 * The page's words with the code in each of `cells` as its readings tell
 * (`again`: every further one of all the cells), and how many do not say what
 * the print is (`unclear`): one that may be another (`doubtful`, or two
 * readings that differ), or has characters than the pieces of ink that stand there («I» for II).
 */
export function settleCodes(page: GreyLine, byLine: readonly LineWord[][], cells: readonly number[], again: readonly (readonly LineWord[][])[]): { byLine: LineWord[][]; unclear: number } {
  const out = byLine.map((words) => [...words]);
  let unclear = 0;
  cells.forEach((line, k) => {
    const word = byLine[line]![0]!;
    const others = again.flatMap((reading) => (reading[k]?.length === 1 ? reading[k]! : []));
    const same = (text: string) => others.filter((other) => other.text === text).length;
    const number = others.some((other) => /^\d+$/.test(other.text));
    const [best] = others.filter((other) => better(word, other, same(other.text) >= 2 && !number)).sort((a, b) => b.confidence - a.confidence);
    // «A5» once and «AS» once: either may be right.
    const split = new Set([...others, word].filter((other) => CODE.test(other.text) && other.confidence >= 65).map((other) => other.text)).size > 1;
    const kept = best ? { ...word, text: best.text, confidence: /^\d+$/.test(word.text) ? best.confidence : Math.max(word.confidence, best.confidence) } : { ...word };
    // «Il» is II: as many strokes as stand there.
    const strokes = /^[Il1]+$/.test(kept.text) && /[Il]/.test(kept.text) ? piecesIn(page, kept) : 0;
    if (strokes === 2 || strokes === 3) kept.text = 'I'.repeat(strokes);
    out[line] = [kept];
    if (split || doubtful(kept) || piecesIn(page, kept) > kept.text.length) unclear += 1;
  });
  return { byLine: out, unclear };
}

/**
 * A column of short Arabic words with a cell that came out in Latin letters.
 * Among yes and no «poi» and «pei» are what the English model makes of a «نعم»
 * in Cairo where the Arabic one read nothing. Any other such word («Lo» for
 * «ما» at 83) is told of (`unclear`), unless it was read surely.
 */
export function settleAnswers(byLine: readonly LineWord[][]): { byLine: LineWord[][]; unclear: number } {
  const bare = (word: LineWord) => word.text.replace(/[\u200E\u200F]/g, '');
  const alone = byLine.flatMap((words) => (words.length === 1 ? words : []));
  const short = alone.filter((word) => /^[\u0621-\u064A]{2,4}$/.test(bare(word)));
  let unclear = 0;
  const out = byLine.map((words) => {
    const [word] = words;
    if (words.length !== 1 || !word || !/^[A-Za-z]{1,4}$/.test(word.text)) return [...words];
    const mates = short.filter((other) => beside(other, word));
    if (mates.length < 3) return [word];
    if (/^p[oe][il]$/.test(word.text) && mates.filter((other) => ANSWER.test(bare(other))).length >= 3) return [{ ...word, text: 'نعم' }];
    if (word.confidence < 95 && !alone.some((other) => other !== word && isCode(other.text) && beside(other, word))) unclear += 1;
    return [word];
  });
  return { byLine: out, unclear };
}

const LENGTH = /^\d{1,4}[\u0621-\u064A]{1,3}$/;

/**
 * A column of amounts with an Arabic unit («4م», «2كم»). «12م» has the shape
 * of p12 to the English model, which was sure of it at 95; any other cell there
 * that is no amount with its unit («247» for «7كغ») is told of (`unclear`).
 */
export function settleLengths(byLine: readonly LineWord[][]): { byLine: LineWord[][]; unclear: number } {
  const plain = (word: LineWord) => word.text.replace(/[\u200E\u200F]/g, '');
  // «12م» came in two: the 2, which stands on the right, and «1م».
  const whole = byLine.map((words) => {
    const [last, first] = words;
    if (words.length !== 2 || !/^\d{1,2}$/.test(plain(last!)) || !/^\d{1,2}[\u0621-\u064A]{1,3}$/.test(plain(first!))) return [...words];
    const gap = last!.box[0] - first!.box[2];
    const high = first!.box[3] - first!.box[1];
    if (Math.abs(gap) > 0.3 * high) return [...words];
    const [, digits, unit] = /^(\d+)(.+)$/.exec(plain(first!))!;
    const box: Box = [first!.box[0], Math.min(first!.box[1], last!.box[1]), last!.box[2], Math.max(first!.box[3], last!.box[3])];
    return [{ ...first!, text: `${digits}${plain(last!)}${unit}`, box, confidence: Math.min(first!.confidence, last!.confidence) }];
  });
  const alone = whole.flatMap((words) => (words.length === 1 ? words : []));
  const lengths = alone.filter((word) => LENGTH.test(plain(word)));
  const like = alone.filter((word) => /^p\d{1,3}$/.test(word.text));
  let unclear = 0;
  const out = whole.map((words, k) => {
    const [word] = words;
    if (words.length === 1 && word && byLine[k]!.length === 2) return lengths.some((other) => other !== word && beside(other, word)) || like.some((other) => beside(other, word)) ? [word] : [...byLine[k]!];
    if (words.length !== 1 || !word || LENGTH.test(plain(word))) return [...words];
    const mates = lengths.filter((other) => beside(other, word)).length;
    if (mates === 0 || mates + like.filter((other) => other !== word && beside(other, word)).length < 2) return [word];
    if (like.includes(word)) return [{ ...word, text: `${word.text.slice(1)}م` }];
    // Codes among them are another matter (`settleCodes`), and so is a column with as many plain numbers or words.
    const others = alone.filter((other) => beside(other, word)).length;
    // «pS» was «9م»: a code is one among others.
    const code = isCode(plain(word)) && alone.some((other) => other !== word && !like.includes(other) && isCode(plain(other)) && beside(other, word));
    if (!code && !ANSWER.test(plain(word)) && mates + like.filter((other) => beside(other, word)).length >= others / 2) unclear += 1;
    return [word];
  });
  return { byLine: out, unclear };
}

/** The lines that hold one short Arabic word, not surely read, in a column of English ones: «ول» was made of «Jo» (2027-01-01). */
export function strayCells(byLine: readonly LineWord[][]): number[] {
  const alone = byLine.flatMap((words) => (words.length === 1 ? words : []));
  return byLine.flatMap(([word, more], k) => {
    if (!word || more) return [];
    const junk = word.confidence < 92 && !ANSWER.test(word.text) && /^[\u0621-\u064A]{1,6}$/.test(word.text.replace(/[\u200E\u200F]/g, ''));
    // «Ivy» was taken for ١٧ and written IV.
    if (!junk && !/^[AVI]{2,3}$/.test(word.text)) return [];
    const mates = alone.filter((other) => other !== word && beside(other, word));
    // Among Roman numbers IV is one.
    const english = mates.filter((other) => (junk ? /^[A-Za-z]{2,}$/ : /^[A-Z][a-z]+$/).test(other.text) && other.confidence >= 80).length;
    return english >= 3 && english > 0.5 * mates.length ? [k] : [];
  });
}

/** Each of `cells` as the English model reads it alone, where two of its readings agree or one is sure; the rest are told of. */
export function settleStrays(byLine: readonly LineWord[][], cells: readonly number[], again: readonly (readonly LineWord[][])[]): { byLine: LineWord[][]; unclear: number } {
  const out = byLine.map((words) => [...words]);
  let unclear = 0;
  cells.forEach((line, k) => {
    const word = byLine[line]![0]!;
    const others = again.flatMap((reading) => (reading[k]?.length === 1 && /^[A-Z][a-z]+$/.test(reading[k]![0]!.text) && reading[k]![0]!.text.toUpperCase() !== word.text ? reading[k]! : []));
    const best = [...others].sort((a, b) => b.confidence - a.confidence).find((other) => other.confidence >= 90 || (other.confidence >= 50 && others.filter((one) => one.text === other.text).length >= 2));
    if (best) out[line] = [{ ...word, text: best.text, confidence: best.confidence }];
    else if (!again.some((reading) => reading[k]?.length === 1 && reading[k]![0]!.text === word.text && reading[k]![0]!.confidence >= 90)) unclear += 1;
  });
  return { byLine: out, unclear };
}

/** All that a number is made of. */
export const NUMBER_SIGNS = '0123456789.,/:-';
/** A number in a cell that is read right is read this surely: 99.8 off a 99.9 came at 89, 211 off a 911 at 87 (2026-12-31). */
const SURE_NUMBER = 94;
/** Three digits and more with something else among them: «111آ]آ111» at 0 was what came of 1,111.11, and nothing said so. */
const GARBLED = /^(?=(?:\D*\d){3})(?=.*[^\d.,/:\u200E\u200F-]).*\d[\u200E\u200F]*$/;

/** What came of 1110 in a column of amounts: «mo» at 91, «10م» at 31 (2027-01-01). */
const NO_NUMBER = /^(?=.*[A-Za-z\d])(?=.*[A-Za-z\u0621-\u064A])[A-Za-z\d\u0621-\u064A]{1,5}$/;
const PLAIN_NUMBER = /^[()]?\d[\d.,/:-]*[()]?$/;
/** So many numbers above and under a cell make its column one of numbers. */
const LEAST_NUMBERS = 3;

/**
 * The lines that hold one number and no more, not read as surely as numbers
 * are, or `short` of a digit by its print: 100 was read at 95 where 1100 stands.
 */
export function numberCells(byLine: readonly LineWord[][], short: (word: LineWord, line: number) => boolean = () => false, pieces: (word: LineWord) => number = () => 0): number[] {
  const numbers = byLine.flatMap((words) => (words.length === 1 && PLAIN_NUMBER.test(words[0]!.text) ? words : []));
  /** No number, in a column of them, and more pieces of ink than it has letters. */
  const garbled = (word: LineWord) => NO_NUMBER.test(word.text) && numbers.filter((other) => beside(other, word)).length >= LEAST_NUMBERS && pieces(word) > word.text.length;
  return byLine.flatMap(([word, more], k) => (word && !more && (GARBLED.test(word.text) ? word.confidence < 40 : garbled(word) || /^["“”'`|]?\d[\d.,/:-]*$/.test(word.text) && (word.confidence < SURE_NUMBER || short(word, k))) ? [k] : []));
}

/** Whether `less` is `more` with one of two 1s side by side left out: 100 for 1100, 1/11/2026 for 11/11/2026. */
function lostOne(less: string, more: string): boolean {
  if (more.length !== less.length + 1) return false;
  for (let k = more.indexOf('11'); k >= 0; k = more.indexOf('11', k + 1)) if (more.slice(0, k) + more.slice(k + 1) === less) return true;
  return false;
}
/** So sure of a number with both its 1s is enough, or two readings of it at 60, however sure the one without is: 1100 came at 82 to 96 where 100 came at 81 to 94. */
const BOTH_ONES = 80;

/**
 * The number in each of `cells` as most of its readings tell, each counted by
 * how sure it is, and those of the cells no other reading bears out (`open`):
 * they may be wrong. The signs are not compared: the print shows those
 * (`withSigns`).
 */
export function settleNumbers(byLine: readonly LineWord[][], cells: readonly number[], again: readonly (readonly LineWord[][])[]): { byLine: LineWord[][]; open: number[] } {
  const out = byLine.map((words) => [...words]);
  const figures = (word: LineWord) => word.text.replace(/\D/g, '');
  const open: number[] = [];
  cells.forEach((line, k) => {
    const word = byLine[line]![0]!;
    const others = again.flatMap((reading) => (reading[k]?.length === 1 && /\d$/.test(reading[k]![0]!.text) && reading[k]![0]!.confidence >= 40 ? reading[k]! : []));
    const bears = (one: LineWord) => others.filter((other) => figures(other) === figures(one) || lostOne(other.text, one.text)).length;
    // Two strokes side by side are read as one; one read as two was not seen on some 400 pages. A Mac made 1/11/2026 of a date read right at first (2027-01-01).
    const both = others.filter((other) => lostOne(word.text, other.text) && other.confidence >= 60);
    const whole = both.filter((other) => other.confidence >= BOTH_ONES || both.length >= 2).sort((a, b) => b.confidence - a.confidence)[0];
    const best = whole ?? [...others]
      .sort((a, b) => b.confidence - a.confidence)
      .find((other) => figures(other) !== figures(word) && !lostOne(other.text, word.text) && ((other.confidence >= 90 && other.confidence > word.confidence && bears(other) >= bears(word)) || (other.confidence >= 85 && bears(other) >= 2 && bears(other) > bears(word))));
    // «10م» of 1110: two cuts that saw the same number tell more of it, though none saw all; the print says what is missing.
    const agreed = NO_NUMBER.test(word.text) ? others.find((other) => bears(other) >= 2) : undefined;
    const taken = best ?? agreed;
    if (taken) out[line] = [{ ...word, text: taken.text, confidence: taken.confidence }];
    else if (bears(word) === 0 || GARBLED.test(word.text)) open.push(line);
  });
  return { byLine: out, open };
}
