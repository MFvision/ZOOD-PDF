import { standardFontCssProperties } from '@embedpdf/models';
import type { CSSProperties } from 'react';
import { needsShaping } from './textBox';
import type { WidthOf } from './textBox';

/**
 * The letters of a text box as this browser has them: which face stands for
 * the file's, how wide its letters are, and where in a line they stand. The
 * sums made from these are in `textBox.ts`.
 */

/** The face CSS shows a text box in. */
export type FaceCss = Required<Pick<CSSProperties, 'fontFamily' | 'fontWeight' | 'fontStyle'>>;

/** The core draws Arabic in this one, whatever the text box asks for (`textBox.ts`). */
const AMIRI: FaceCss = { fontFamily: 'Amiri, serif', fontWeight: 'normal', fontStyle: 'normal' };

export function cssFor(text: string, font: number): FaceCss {
  return needsShaping(text) ? AMIRI : (standardFontCssProperties(font) as FaceCss);
}

/** Large, because a browser may round a letter's width to a whole px. */
const LARGE = 200;
/** The faces a file's text boxes ask for are few; a hostile one cannot fill the memory with more. */
const MOST_KEPT = 4000;

let pen: CanvasRenderingContext2D | null | undefined;

/** How wide words are in a face, for each px of its size. */
export function widthAtOne(css: FaceCss, text: string): number {
  pen ??= document.createElement('canvas').getContext('2d');
  if (!pen) return text.length * 0.6;
  pen.font = `${css.fontStyle} ${css.fontWeight} ${LARGE}px ${css.fontFamily}`;
  return pen.measureText(text).width / LARGE;
}

const letters = new Map<string, number>();

function letterWidth(css: FaceCss, letter: string): number {
  const key = `${css.fontFamily}|${css.fontWeight}|${css.fontStyle}|${letter}`;
  const known = letters.get(key);
  if (known !== undefined) return known;
  const width = widthAtOne(css, letter);
  if (letters.size < MOST_KEPT) letters.set(key, width);
  return width;
}

/** W, m and i in PDFium's own copies of the standard faces, in thousandths: enough to tell a face that has their widths from one that has not. */
const TELLING: readonly (readonly [number, number, number])[] = [
  ...Array<readonly [number, number, number]>(4).fill([600, 600, 600]),
  [944, 833, 222],
  [944, 889, 278],
  [944, 889, 278],
  [944, 833, 222],
  [944, 778, 278],
  [1000, 833, 278],
  [889, 778, 278],
  [833, 722, 278],
];

/**
 * Where a device has neither Helvetica nor a face made to its widths (a
 * phone shows Roboto), a word can be wider in the file than it is on screen,
 * and the last one of a box made to the screen's width went on to a line that
 * the box had no room for. So the box is given this much more.
 */
const UNSURE = 1.07;

/**
 * How wide words are in the file, in parts of their size. PDFium adds up its
 * letters one by one, without drawing any pair closer together, and so does
 * this: Safari cannot be told not to (`fontKerning` of a canvas).
 */
export function widthsOf(text: string, font: number): WidthOf {
  const css = cssFor(text, font);
  if (css === AMIRI) return (words) => widthAtOne(css, words);
  const telling = TELLING[font] ?? TELLING[4]!;
  const same = [...'Wmi'].every((letter, index) => Math.abs(letterWidth(css, letter) * 1000 - telling[index]!) < 12);
  const by = same ? 1 : UNSURE;
  return (words) => {
    let width = 0;
    for (const letter of words) width += letterWidth(css, letter);
    return width * by;
  };
}

const baselines = new Map<string, number>();

/**
 * How far under the top of a line its letters stand, in px. Asked of the
 * browser with a line nobody sees: each rounds it in its own way, and words
 * that were worked out to be in one place were a px or two apart.
 */
export function baselineIn(css: FaceCss, fontPx: number, linePx: number): number {
  const key = `${css.fontFamily}|${css.fontWeight}|${css.fontStyle}|${fontPx.toFixed(2)}|${linePx.toFixed(2)}`;
  const known = baselines.get(key);
  if (known !== undefined) return known;
  const line = document.createElement('div');
  Object.assign(line.style, {
    ...css,
    position: 'fixed',
    inset: '0 auto auto 0',
    visibility: 'hidden',
    whiteSpace: 'pre',
    fontSize: `${fontPx}px`,
    lineHeight: `${linePx}px`,
  });
  const foot = document.createElement('span');
  foot.style.display = 'inline-block';
  line.append(foot);
  document.body.append(line);
  const stands = foot.getBoundingClientRect().bottom - line.getBoundingClientRect().top;
  line.remove();
  // Not kept while the face is still on its way: that was measured in another.
  const here = document.fonts?.check(`${css.fontStyle} ${css.fontWeight} 12px ${css.fontFamily}`, 'x\u0627') ?? true;
  if (here && baselines.size < MOST_KEPT) baselines.set(key, stands);
  return stands;
}
