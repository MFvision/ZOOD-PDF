import { HAIR, lineOnPage } from '../edit/blockGeometry';
import type { Extent, WordsTake } from '../edit/blockGeometry';
import type { ParagraphBox } from '../edit/geometry';
import { longestIn } from '../edit/typeset';
import { boxFor, keptIn, linesIn, movedOnto, resizedFrom, topFor } from './textBox';
import type { FileSetting, Side, WidthOf } from './textBox';

/**
 * Words being typed on a page of the reading view: where they stand while
 * they are typed, and the box the file gets for them, worked out together so
 * that the two are one. No element in here; lengths are points of the page
 * as it is seen.
 */

/** What is typed so far, and how the file will set it. */
export interface Words {
  text: string;
  size: number;
  setting: FileSetting;
  widthOf: WidthOf;
  rtl: boolean;
  /** How wide the person has said its lines run; `null` while nothing is said. */
  width: number | null;
}

export interface Standing {
  /** Where its lines start (the right edge of Arabic), and the top of the first. */
  start: number;
  top: number;
  /** How far a line may run before it goes on to the next. */
  most: number;
  /** Its lines are kept to that width, and the box is as wide as that however short they are. */
  kept: boolean;
  /** The box the file gets. */
  box: ParagraphBox;
}

function takenBy({ text, widthOf, size }: Words): WordsTake {
  const { line, word } = longestIn(text, widthOf);
  return { line: line * size, word: word * size, size };
}
/** Of a line whose start is settled, by the text it was or by what was dragged. */
const SETTLED: WordsTake = { line: 0, word: 0, size: 0 };

/** The room for the space after a last word is the page's too. */
const roomFor = ({ setting, size }: Words, page: Extent): Extent => ({ width: page.width - setting.trail * size, height: page.height });

/** Where a new text was asked for: a click, or the sides of what was dragged. */
export interface Asked {
  left: number;
  right: number;
  /** The middle of its first line. */
  y: number;
}

interface Point {
  x: number;
  y: number;
}

/** In sizes of the letters: a drag shorter than this was a click by an unsteady hand, and one less high was along a line. */
const DRAGGED = 2;
const ALONG_A_LINE = 1.5;
/** The middle of the first letters under the top of a box that was dragged. */
const UNDER_TOP = 0.6;

/**
 * What a press from `from` to `to` asks for, in letters of `size`: a click
 * says where the words start, and a drag how far they run as well: along a
 * blank line of a form, or over the box they are to fill.
 */
export function askedFor(from: Point, to: Point, size: number): { at: Asked; width: number | null } {
  const width = Math.abs(from.x - to.x);
  if (width < DRAGGED * size) return { at: { left: from.x, right: from.x, y: from.y }, width: null };
  const [top, height] = [Math.min(from.y, to.y), Math.abs(from.y - to.y)];
  return {
    at: { left: Math.min(from.x, to.x), right: Math.max(from.x, to.x), y: top + (height < ALONG_A_LINE * size ? height / 2 : UNDER_TOP * size) },
    width,
  };
}

/**
 * New words where the page was clicked: they start there, the middle of
 * their letters on the click, and go on to a next line at the edge of the
 * page, or where the drag that asked for them ended. A number has no way of
 * its own: `side` says at which end of it the click is.
 */
export function newWords(words: Words, { left, right, y }: Asked, page: Extent, side: 0 | 1 = words.rtl ? 1 : 0): Standing {
  const { text, size, setting, widthOf, rtl } = words;
  const takes = takenBy(words);
  const line = lineOnPage(side === 1 ? right : left, words.width === null ? takes : SETTLED, side === 1 ? 'rtl' : 'ltr', roomFor(words, page));
  const most = words.width === null ? line.most : Math.min(words.width, line.most);
  const { width, height } = boxFor(text, size, setting, widthOf, takes.line > most + HAIR ? most : null);
  const top = topFor(y, size, setting, height, page.height);
  const shown = words.width === null ? Math.min(takes.line, most) : most;
  return {
    start: line.x + ((rtl ? 1 : 0) - side) * shown,
    top: top + setting.pad,
    most,
    kept: words.width !== null,
    box: { x: side === 1 ? line.x + setting.pad - width : line.x - setting.pad, y: top, width, height },
  };
}

/** A text box whose words are typed again, as it was. */
export interface Before extends Omit<Words, 'width'> {
  box: ParagraphBox;
  angle: number;
  side: Side;
}

/**
 * The words of `was` typed again, from the side of its box they stood at.
 * Lines that were kept to a width are still, and the box keeps its size when
 * they fit; what nothing kept runs on as far as the page goes.
 */
export function wordsAgain(words: Words, was: Before, page: Extent): Standing {
  const { text, size, setting, widthOf, rtl } = words;
  const { box, side } = was;
  const asItWas = keptIn({ text: was.text, size: was.size, box, atStart: side === (was.rtl ? 1 : 0) }, was.setting, was.widthOf);
  const kept = words.width ?? asItWas;
  const lines = linesIn(box, size, setting, side);
  const stands = lines.x + side * lines.width;
  const most = kept ?? lineOnPage(stands, SETTLED, side === 1 ? 'rtl' : 'ltr', roomFor(words, page)).most;
  const longest = takenBy(words).line;
  // By its side and not by the way it is read: Arabic typed into a box that stands at the left grows to the right.
  const shown = kept ?? Math.min(longest, most);

  const needs = boxFor(text, size, setting, widthOf, longest > most + HAIR ? most : null);
  // Made as large as its words, it follows them; one that was larger (another app's, or with paper of its own) stays so.
  const own = boxFor(was.text, was.size, was.setting, was.widthOf, asItWas);
  const fitted = box.height < own.height + (was.setting.leading * was.size) / 2;
  const extent = {
    width: words.width === null && asItWas !== null ? box.width : needs.width,
    height: fitted ? needs.height : Math.max(needs.height, box.height),
  };
  return {
    start: stands - side * shown + (rtl ? shown : 0),
    top: box.y + setting.pad,
    most,
    kept: kept !== null,
    box: movedOnto(resizedFrom(box, was.angle, extent, side), was.angle, page),
  };
}
