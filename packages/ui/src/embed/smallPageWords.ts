import type { PdfPageObject } from '@embedpdf/models';
import { fieldTextSize } from './fieldText';
import type { FieldWidget } from './fieldText';
import { linesOf, seenPlace, settingOf } from './textBox';
import type { EmbedRect, WidthOf } from './textBox';
import { cssFor, widthsOf } from './textFace';
import type { FaceCss } from './textFace';

/**
 * The words PDFium leaves out of a small page at the side.
 *
 * On the page itself Warraq shows them over PDFium's picture: an Arabic answer
 * or comment written here (PDFium's faces have no Arabic), and an answer in a
 * form's own font that lacks its letters. A small page is a picture only, so
 * they are drawn into it; and so is an answer the file holds no picture of,
 * which PDFium makes one for only as its page comes on the screen (L175).
 */

const WIDGET = 20;
const FREE_TEXT = 3;
/** PDF annotation flags: hidden, and not for the screen (ISO 32000-2, table 167). */
const UNSEEN = ['hidden', 'noView'];
const COMBO = 4;
const TEXT = 6;
const CHECK = 2;
const MULTILINE = 1 << 12;
const PASSWORD = 1 << 13;
const COMB = 1 << 24;
/** A small page shows no more of one answer, nor of all of them together. */
const MOST_LETTERS = 4000;
const MOST_MARKS = 400;

/** An annotation as the viewer keeps it: what is asked about it here. */
export interface SmallMark extends Partial<Omit<FieldWidget, 'field'>> {
  id: string;
  type: number;
  rect: EmbedRect;
  rotation?: number;
  unrotatedRect?: EmbedRect;
  flags?: string[];
  /** The pictures it holds, a bit for each; none when it holds none. */
  appearanceModes?: number;
  contents?: string;
  fontColor?: string;
  color?: string;
  backgroundColor?: string;
  strokeColor?: string;
  /** 0 left, 1 middle, 2 right. */
  textAlign?: number;
  opacity?: number;
  field?: FieldWidget['field'] & { type?: number; value?: string; options?: { label: string; isSelected?: boolean }[] };
}

const isSeen = (mark: SmallMark) => !(mark.flags ?? []).some((flag) => UNSEEN.includes(flag));

/** What the mark says; empty for one that says nothing in words. */
export function wordsOf({ type, field, contents }: SmallMark): string {
  let words = '';
  if (type === FREE_TEXT) words = contents ?? '';
  else if (field?.type === COMBO) words = field.options?.find((option) => option.isSelected)?.label ?? field.value ?? '';
  else if (field?.type === TEXT) words = (field.flag ?? 0) & PASSWORD ? '*'.repeat([...(field.value ?? '')].length) : (field.value ?? '');
  return words.slice(0, MOST_LETTERS);
}

/** One of several radio buttons is not told from the others without its picture. */
const isTicked = ({ field, appearanceModes }: SmallMark) =>
  !appearanceModes && field?.type === CHECK && !!field.value && field.value !== 'Off';

/**
 * Of a page's marks, those PDFium's picture is without: written here in
 * letters it has no face for (`written` knows what was), or holding no picture.
 */
export function leftOut(marks: readonly SmallMark[], written: (id: string) => boolean): SmallMark[] {
  return marks
    .filter((mark) => {
      if (!isSeen(mark) || (mark.type !== WIDGET && mark.type !== FREE_TEXT)) return false;
      if (mark.type === WIDGET && isTicked(mark)) return true;
      const words = wordsOf(mark);
      if (!words) return false;
      // Latin-1 is what PDFium's own faces have, and the font of a field may be one of them (not -1, unknown).
      const beyond = /[^\s\u0020-\u00ff]/.test(words);
      const field = mark.type === WIDGET;
      // The page shows a field's Arabic itself too, whatever picture came with it.
      if (beyond && (field || written(mark.id) || !mark.appearanceModes)) return true;
      return field && (!mark.appearanceModes || (written(mark.id) && mark.fontFamily === -1));
    })
    .slice(0, MOST_MARKS);
}

/** What is drawn for one mark, in points from the top left of its own box. */
export interface SetLine {
  text: string;
  x: number;
  /** The baseline. */
  y: number;
}
export interface SetWords {
  size: number;
  rtl: boolean;
  css: FaceCss;
  lines: SetLine[];
}

/** Where the words of `mark` stand in its box. `widths` and `css` are the browser's own, but in tests. */
export function setWords(mark: SmallMark, widths: (text: string, font: number) => WidthOf = widthsOf): SetWords {
  const words = wordsOf(mark);
  const font = mark.fontFamily ?? 4;
  const { width, height } = (mark.rotation ? (mark.unrotatedRect ?? mark.rect) : mark.rect).size;
  const widthOf = widths(words, font);
  const rtl = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufefc]/u.test(words);
  const css = cssFor(words, font);
  const flag = mark.field?.flag ?? 0;
  const field = mark.type === WIDGET;
  const size = field ? fieldTextSize(mark as FieldWidget, words) : (mark.fontSize ?? 12);
  const setting = settingOf(words, font);
  const pad = field ? 2 : setting.pad;
  const boxes = field && flag & COMB ? (mark.field?.maxLen ?? 0) : 0;
  const middle = (height - size * setting.leading) / 2 + setting.rise * size;
  if (boxes > 0 && words.length <= boxes) {
    const wide = width / boxes;
    const lines = [...words].map((text, i) => ({ text, x: wide * ((rtl ? boxes - 1 - i : i) + 0.5) - (widthOf(text) * size) / 2, y: middle }));
    return { size, rtl, css, lines };
  }
  const many = !field || (flag & MULTILINE) !== 0;
  const texts = many ? linesOf(words, widthOf, Math.max(1, width - 2 * pad) / size, false).map((line) => line.text) : [words.replace(/[\r\n]+/g, ' ')];
  const lines = texts.map((text, i) => {
    const room = width - 2 * pad - widthOf(text) * size;
    const side = mark.textAlign === 1 ? 0.5 : mark.textAlign === 2 || rtl ? 1 : 0;
    return { text, x: pad + room * side, y: many ? pad + (setting.rise + i * setting.leading) * size : middle };
  });
  return { size, rtl, css, lines: lines.filter(({ y }) => y - size < height) };
}

const isColour = (colour: string | undefined): colour is string => !!colour && colour !== 'transparent';

/** Draws one mark, the pen being in points from the top left of the page as it is stored. */
function draw(pen: CanvasRenderingContext2D, mark: SmallMark, clear: () => void): void {
  const { box, angle } = seenPlace(mark, 0, { width: 0, height: 0 });
  pen.save();
  pen.translate(box.x + box.width / 2, box.y + box.height / 2);
  pen.rotate((angle * Math.PI) / 180);
  pen.translate(-box.width / 2, -box.height / 2);
  pen.beginPath();
  pen.rect(0, 0, box.width, box.height);
  pen.clip();
  // What PDFium made of it, a part of the words or boxes for them, goes first.
  clear();
  pen.globalAlpha = Math.min(1, Math.max(0, mark.opacity ?? 1));
  const paper = mark.type === WIDGET ? mark.color : (mark.color ?? mark.backgroundColor);
  if (isColour(paper)) {
    pen.fillStyle = paper;
    pen.fillRect(0, 0, box.width, box.height);
  }
  const edge = mark.strokeWidth ?? 0;
  if (isColour(mark.strokeColor) && edge > 0) {
    pen.strokeStyle = mark.strokeColor;
    pen.lineWidth = edge;
    pen.strokeRect(edge / 2, edge / 2, box.width - edge, box.height - edge);
  }
  pen.fillStyle = pen.strokeStyle = isColour(mark.fontColor) ? mark.fontColor : '#000000';
  if (isTicked(mark)) {
    const s = Math.min(box.width, box.height);
    pen.lineWidth = Math.max(0.8, s * 0.12);
    pen.beginPath();
    pen.moveTo(box.width / 2 - s * 0.28, box.height / 2);
    pen.lineTo(box.width / 2 - s * 0.06, box.height / 2 + s * 0.24);
    pen.lineTo(box.width / 2 + s * 0.3, box.height / 2 - s * 0.26);
    pen.stroke();
  } else {
    const { size, rtl, css, lines } = setWords(mark);
    pen.direction = rtl ? 'rtl' : 'ltr';
    pen.textAlign = 'left';
    pen.font = `${css.fontStyle} ${css.fontWeight} ${size}px ${css.fontFamily}`;
    for (const { text, x, y } of lines) pen.fillText(text, x, y);
  }
  pen.restore();
}

/**
 * `picture`, a page drawn by PDFium with its marks, with `marks` drawn into
 * it; `bare` is the same page without any.
 */
export async function withWords(picture: Blob, bare: Blob, marks: readonly SmallMark[], page: Pick<PdfPageObject, 'size' | 'rotation'>): Promise<Blob> {
  const [whole, under] = await Promise.all([createImageBitmap(picture), createImageBitmap(bare)]);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = whole.width;
    canvas.height = whole.height;
    const pen = canvas.getContext('2d');
    if (!pen) return picture;
    pen.drawImage(whole, 0, 0);
    const turns = (page.rotation ?? 0) % 4;
    const scale = (turns % 2 === 0 ? whole.width : whole.height) / page.size.width;
    pen.translate(turns === 1 || turns === 2 ? whole.width : 0, turns === 2 || turns === 3 ? whole.height : 0);
    pen.rotate((turns * Math.PI) / 2);
    pen.scale(scale, scale);
    for (const mark of marks) {
      draw(pen, mark, () => {
        const at = pen.getTransform();
        pen.setTransform(1, 0, 0, 1, 0, 0);
        pen.drawImage(under, 0, 0);
        pen.setTransform(at);
      });
    }
    return await new Promise<Blob>((done, failed) => {
      canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error('the small page was not made'))));
    });
  } finally {
    whole.close();
    under.close();
  }
}
