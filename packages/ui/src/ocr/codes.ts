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

/** What a code may have been read as; the Arabic model makes «4م» of A4, «كم» of A5 and «6م/م» of M6. */
const LIKE_CODE = /^(?:[A-Za-z0-9]{1,5}|[\u0621-\u064A]{1,3}|(?=.*\d)(?=.*[\u0621-\u064A])[\d\u0621-\u064A/|."]{2,5})$/;
const ARABIC = /[\u0621-\u064A]/;
/** These fill cells of their own, among codes too. */
const ANSWER = /^(?:لا|نعم)$/;
/** So many plain codes above and under a cell make its column one of codes. */
const LEAST_CODES = 2;

const beside = (a: LineWord, b: LineWord) =>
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

/** Whether `again`, held to capitals and digits, tells better than `word` what stands in the cell. */
function better(word: LineWord, again: LineWord): boolean {
  if (ANSWER.test(word.text)) return false;
  // An Arabic word this short, alone among codes, is seldom one: a fair reading of a code will do («كم» for A5, «الا»
  // for VI), and any, however poor, where it has the 4 of «4م».
  if (ARABIC.test(word.text) && CODE.test(again.text)) return hasDigitOf(word, again) || again.confidence >= (word.confidence < 95 ? 60 : 90);
  // «Vi» is VI.
  if (/^[VIX][vix]+$/.test(word.text) && again.text === word.text.toUpperCase()) return true;
  if (!CODE.test(again.text) || !/\d/.test(again.text) || again.text.length !== word.text.length) return false;
  // Digits alone may be a number after all: only a sure reading makes a letter of one, and of one read surely only
  // where it began with a 0, as a C does.
  if (/^\d+$/.test(word.text)) return again.confidence >= 90 && (word.confidence < 90 || word.text.startsWith('0'));
  // No code is written «Ad»; its 4 is what a d was made of, however sure the other reading is.
  return again.confidence >= 65 || (/^[A-Z]d$/.test(word.text) && again.text === `${word.text[0]}4`);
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
  !/^\d+$/.test(word.text) &&
  !ANSWER.test(word.text) &&
  (CODE.test(word.text) ? /[SOZ]/.test(word.text) && word.confidence < 93 : word.confidence < 95);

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
    const [best] = others.filter((other) => better(word, other)).sort((a, b) => b.confidence - a.confidence);
    // «A5» once and «AS» once: either may be right.
    const split = new Set([...others, word].filter((other) => CODE.test(other.text) && other.confidence >= 65).map((other) => other.text)).size > 1;
    const kept = best ? { ...word, text: best.text, confidence: Math.max(word.confidence, best.confidence) } : word;
    out[line] = [kept];
    if (split || doubtful(kept) || piecesIn(page, kept) > kept.text.length) unclear += 1;
  });
  return { byLine: out, unclear };
}
