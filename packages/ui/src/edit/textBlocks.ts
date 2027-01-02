import type { TKey } from '../i18n/messages';
import type { ParagraphData } from '../core/types';
import type { Extent, Shift } from './blockGeometry';
import type { ParagraphBox } from './geometry';

/**
 * Blocks of text, as the engine changes them (`packages/core/API.md`,
 * `text.*`). Each change answers with the number the block has afterwards: the
 * list is in reading order, so a block that moved up the page is listed
 * earlier than it was.
 */

/** What `text.move`, `text.add` and `text.scale` answer. */
export interface TextPlaced {
  para: number;
}

/** What `text.replace` answers. */
export interface TextReplaced extends TextPlaced {
  linesDrawn: number;
  fontSubstituted: boolean;
  shrunk: boolean;
  overflowed: boolean;
  fontSize: number;
}

/** What `text.room` answers: how far a line may run from its start, and the block down, before it meets something. */
export interface TextRoom {
  width: number;
  height: number;
  /** Words in any script run as its box does here: "GB 16" in the cell of an Arabic table. */
  runsAsSet: boolean;
}

/** New text, in points from the page's top-left corner. */
export interface NewText {
  /** Where its lines start: their left edge, or their right one when it is Arabic. */
  x: number;
  /** The top of the first. */
  y: number;
  size: number;
  /** A line for each of its own. */
  text: string;
  /** How far a line runs before it goes on to the next; without it only the text itself ends one. */
  width?: number;
}

/** What is asked together with new words for a block, all of it one step to undo. */
export interface WithWords {
  /** Moved by so many points. */
  by?: Shift;
  /** Its lines run this wide, in points, from where they start. */
  width?: number;
  /** The person has gone on to something else: the block is not left chosen. */
  leave?: boolean;
  /**
   * The words are as they were seen in the box, their numbers too (`KeptNumbers`).
   * Without it the engine sets those that nobody touched as they were seen.
   */
  asTyped?: boolean;
}

/** Whether a block's words can be moved: not the unseen words over a scan's picture. */
export function canMove(block: ParagraphData): boolean {
  return block.movable !== false;
}

/**
 * How far the lines of a block run from where they start before they go on to
 * the next, in points: the width it was set to, or that of the page's own
 * lines where they are several. `null` where they run on into the free room
 * beside them (`text.room`).
 */
export function keptTo(block: ParagraphData): number | null {
  if (block.run !== undefined) return block.run;
  return block.lineCount > 1 ? block.width : null;
}

/** What two boxes may share before one is over the other, in points: letters' boxes touch where lines are close. */
const TOUCH = 1;

const over = (a: ParagraphBox, b: ParagraphBox): boolean =>
  a.x + a.width - b.x > TOUCH && b.x + b.width - a.x > TOUCH && a.y + a.height - b.y > TOUCH && b.y + b.height - a.y > TOUCH;

/**
 * The width to say again with new words for a block that is kept to one, so
 * that they are drawn in the size they were typed in: not told, the engine
 * fits them into the room under the block, and there the page's margin counts
 * as something printed (a narrow text at the foot of a page came back in
 * letters half as large, on empty paper). Nothing is said where the words, in
 * `typed`, would run over others or off the page: there fitting is right.
 */
export function widthAgain(block: ParagraphData, typed: ParagraphBox | null, others: readonly ParagraphData[], sheet: Extent): number | undefined {
  if (block.added !== true || typeof block.run !== 'number' || !typed) return undefined;
  if (typed.y + typed.height > sheet.height + TOUCH) return undefined;
  return others.some((one) => one.index !== block.index && over(typed, one)) ? undefined : block.run;
}

/** A block as the person means it: these words, about here. */
export interface Meant {
  text: string;
  box: ParagraphBox;
}

/**
 * Where a block the person means is in the page's list as it is now: the one
 * with the same words, and of several the nearest. A change made a moment ago
 * may have given it another number, and acting on the old one would act on
 * its neighbour. `null` when it is not there any more.
 */
export function whereIs(meant: Meant, list: readonly ParagraphData[]): number | null {
  let best: { index: number; far: number } | null = null;
  for (const block of list) {
    if (block.text !== meant.text) continue;
    const far = Math.hypot(block.x + block.width / 2 - meant.box.x - meant.box.width / 2, block.y - meant.box.y);
    if (best === null || far < best.far) best = { index: block.index, far };
  }
  return best?.index ?? null;
}

/**
 * What is said when a block could not be changed; the engine's own word for
 * it decides, and what was asked (`op`). The words of a scan's picture stay
 * where they are, whatever is asked; taken away they are painted over, which
 * cannot be done where there is no one colour behind them.
 */
export function textFailure(error: unknown, op?: string): TKey {
  const code = (error as { code?: unknown } | null)?.code;
  const line = error instanceof Error ? error.message : '';
  if (code !== 'E_PICTURE' && !line.includes('E_PICTURE')) return 'edit.failed';
  return op === 'text.delete' ? 'edit.notErasable' : 'edit.notMovable';
}
