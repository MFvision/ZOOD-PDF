import { useEffect, useState } from 'react';
import type { TextDirection } from '../core/types';
import type { ParagraphBox } from './geometry';

/**
 * How letters are set in the box a person types in, so that they lie where
 * the page has them, and where it will have them: the same size, the same
 * width, the same baseline. The box used to be near enough, and the words
 * jumped as it opened and again as it closed.
 */

/** What the browser says of a face, for each px of its size. */
export interface FaceMetrics {
  /** From the baseline up and down to the edges of its line. */
  ascent: number;
  descent: number;
  widthOf: (text: string) => number;
}

/** A line of the page: its words, and the width they take in points. */
export interface SetLine {
  text: string;
  width: number;
}

/** The lines of a page that are `block`'s: those with their middle in its box. */
export function linesIn(block: ParagraphBox, lines: readonly (SetLine & ParagraphBox)[]): SetLine[] {
  const inside = (at: number, start: number, length: number) => at >= start - 1 && at <= start + length + 1;
  return lines
    .filter((line) => inside(line.x + line.width / 2, block.x, block.width) && inside(line.y + line.height / 2, block.y, block.height))
    .map(({ text, width }) => ({ text, width }));
}

/** As the core does with a face that stands in for another (`size_matching_width`): never below this. */
const LEAST = 0.75;
/** The page's own face, previewed in a narrower one, is made this much wider at most. */
const MOST = 1.25;

/**
 * The part of its size a face is shown at so that `lines` take the width they
 * have on the page. One that stands in for the page's face is drawn at the
 * size the core will draw it at: all its lines together, never larger.
 *
 * `own`: the words stay in the page's own face, and the width of its letters
 * is the truth either way. A line can be longer there than its letters (a
 * space left at its end, the gaps of a line stretched to the edge) and never
 * shorter, so the one that is stretched least says it. Taken together, the
 * two spaces in three short lines made the letters of the box larger than
 * those of the page, and its words went on to the next line too soon.
 */
export function matchedTo(lines: readonly SetLine[], size: number, face: FaceMetrics, own: boolean): number {
  let longest = 0;
  for (const line of lines) longest = Math.max(longest, line.width);
  let [was, now, least] = [0, 0, Infinity];
  for (const line of lines) {
    const wide = face.widthOf(line.text) * size;
    if (!(line.width > 0) || !(wide > 0) || line.text.trim() === '') continue;
    was += line.width;
    now += wide;
    // A line of a word or two says too little of a face.
    if (line.width >= longest / 2) least = Math.min(least, line.width / wide);
  }
  if (!(was > 0) || !(now > 0)) return 1;
  const part = own && least < Infinity ? least : was / now;
  return Math.min(own ? MOST : 1, Math.max(LEAST, part));
}

/** Letters set in CSS px. */
export interface Typeset {
  fontSize: number;
  lineHeight: number;
  /** From the top of the text's box on the page down to its first baseline. */
  baseline: number;
  /** How far the face reaches out of its line at the most: a tall Naskh does, and is not to be cut there. */
  bleed: number;
}

/**
 * Sets letters of `size` points, `leading` points from line to line, at
 * `scale` px a point. On the page the first baseline is one letter's size
 * under the top of the box (`packages/core/warraq-core/src/text.rs`),
 * whatever size the face is matched to.
 */
export function typeset(size: number, leading: number, matched: number, face: FaceMetrics | null, scale: number): Typeset {
  const fontSize = size * matched * scale;
  const lineHeight = leading * scale;
  const over = face ? (face.ascent + face.descent) * fontSize - lineHeight : 0;
  return { fontSize, lineHeight, baseline: size * scale, bleed: Math.max(0, over / 2) };
}

/** Points from one line of a paragraph to the next, from its box: the last line is 1.2 of its size high, as the core has it. */
export function leadingOf(height: number, lineCount: number, size: number): number {
  const own = size * 1.2;
  if (lineCount < 2) return own;
  const each = (height - own) / (lineCount - 1);
  return each > size * 0.5 ? each : own;
}

/**
 * What was typed from its first words on, and how many empty lines stood
 * above them: the core leaves those out, and the words are to stay where they
 * were typed.
 */
export function fromFirstWords(text: string): { words: string; above: number } {
  const lines = text.split('\n');
  const above = Math.max(0, lines.findIndex((line) => line.trim() !== ''));
  return { words: lines.slice(above).join('\n'), above };
}

/** Past this many letters only the start is measured: a page has room for far fewer, and a file can hold any number. */
export const MAX_LETTERS = 20_000;

/** How wide the longest line of `text` is, and its longest word, in what `widthOf` answers. */
export function longestIn(text: string, widthOf: (text: string) => number): { line: number; word: number } {
  const some = text.slice(0, MAX_LETTERS);
  let [line, word] = [0, 0];
  for (const one of some.split('\n')) line = Math.max(line, widthOf(one));
  for (const one of some.split(/\s+/)) word = Math.max(word, widthOf(one));
  return { line, word };
}

/** Letters that run right to left, and letters that run left to right; digits and signs are neither. */
const RTL_LETTER = /[\u0590-\u05ff\u0600-\u065f\u066e-\u06ef\u06fa-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const LTR_LETTER = /\p{L}/u;

/** The way a line runs: its first letter's, as the core has it. `null` while it has none. */
export function directionOf(text: string): TextDirection | null {
  for (const letter of text) {
    if (RTL_LETTER.test(letter)) return 'rtl';
    if (LTR_LETTER.test(letter)) return 'ltr';
  }
  return null;
}

/**
 * The way the words of a text run whose lines start at the edge that such a
 * text starts at, as the core has it (`way_of`): that way, unless all its
 * letters are of the script that runs the other way.
 */
export function wayOf(text: string, set: TextDirection): TextDirection {
  const letters = text.match(/\p{Alphabetic}/gu) ?? [];
  const some = (arabic: boolean) => letters.some((letter) => RTL_LETTER.test(letter) === arabic);
  return some(true) === some(false) ? set : some(true) ? 'rtl' : 'ltr';
}

let context: CanvasRenderingContext2D | null | undefined;

/** A face's height is measured large, because browsers round it to a whole px. */
const TALL = 100;
/**
 * And its widths at the size its letters are drawn for: a face with an
 * optical size (Inter) has narrower letters the larger it is set, which the
 * core does not do, and nor does the typing box (`font-optical-sizing`).
 */
const WIDE = 14;

function measure(face: string, style: string): FaceMetrics | null {
  context ??= document.createElement('canvas').getContext('2d');
  if (!context) return null;
  const pen = context;
  pen.font = `${style} ${TALL}px ${face}`;
  const line = pen.measureText('x');
  if (!(line.fontBoundingBoxAscent > 0)) return null;
  return {
    ascent: line.fontBoundingBoxAscent / TALL,
    descent: line.fontBoundingBoxDescent / TALL,
    widthOf(text) {
      pen.font = `${style} ${WIDE}px ${face}`;
      return pen.measureText(text).width / WIDE;
    },
  };
}

/** A face as CSS names it, measured; measured again once its file has been read. */
export function useFace(stack: string, weight = 400, italic = false): FaceMetrics | null {
  const style = `${italic ? 'italic ' : ''}${weight}`;
  const [, setRead] = useState(0);
  useEffect(() => {
    let gone = false;
    const again = () => {
      if (!gone) setRead((times) => times + 1);
    };
    // A face that cannot be read is shown in the next of its stack, and that is what is measured.
    void document.fonts?.load(`${style} ${WIDE}px ${stack}`, 'x\u0627').then(again, again);
    return () => {
      gone = true;
    };
  }, [style, stack]);
  return measure(stack, style);
}
