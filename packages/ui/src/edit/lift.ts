import type { ParagraphData } from '../core/types';
import { NO_SHIFT, shifted } from './blockGeometry';
import type { Shift } from './blockGeometry';
import type { ParagraphBox } from './geometry';
import { whereIs } from './textBlocks';

/**
 * A block of text taken off its page: in the hand, or under the arrow keys,
 * and after that until the page has been drawn again with the words in their
 * new place.
 *
 * The page is always a moment behind the hand: the engine moves the words,
 * then the page is drawn again. Meanwhile a picture of the words stands where
 * they were let go and the place they came from is covered, so nothing jumps
 * back and nothing shows twice. The person may well take the same words up
 * again before that has happened, so a lift remembers each move it has asked
 * for and where the page still shows the words. All of it is worked out here,
 * apart from the screen.
 */

/** What holds a block: a pressed pointer, the arrow keys, or a pointer it follows until the next click. */
export type Hold = 'hand' | 'keys' | 'pointer';

export interface Lift {
  /** The block as it was listed when it was taken up. */
  readonly block: ParagraphData;
  /** The page's revision that list was read at. */
  readonly listedAt: number;
  /** Where the words are now, from where they were taken up. */
  readonly by: Shift;
  /** Where this hold began: where they go back to if the person thinks better of it. */
  readonly from: Shift;
  /** Where the page on screen still shows them: the place to keep covered. */
  readonly drawn: Shift;
  readonly held: Hold | null;
  /** Moves asked for that the page does not show yet, oldest first, each with the revision that has it once it is made. */
  readonly asked: readonly { readonly by: Shift; readonly revision: number | null }[];
  /** The words were deleted: they fade where they are, and what is drawn next is without them. */
  readonly gone: boolean;
}

export function takeUp(block: ParagraphData, listedAt: number, held: Hold): Lift {
  return { block, listedAt, by: NO_SHIFT, from: NO_SHIFT, drawn: NO_SHIFT, held, asked: [], gone: false };
}

/** The same words taken up again, before the page has caught up with where they were last put. */
export function takeAgain(lift: Lift, held: Hold): Lift {
  return { ...lift, held, from: lift.by };
}

/** Carried `by` so far since this hold began. */
export function carry(lift: Lift, by: Shift): Lift {
  return { ...lift, by: [lift.from[0] + by[0], lift.from[1] + by[1]] };
}

/** How far this hold has carried the words. */
export function carried(lift: Lift): Shift {
  return [lift.by[0] - lift.from[0], lift.by[1] - lift.from[1]];
}

/** Let go where they are: a move to ask the engine for. */
export function setDown(lift: Lift): Lift {
  return { ...lift, held: null, from: lift.by, asked: [...lift.asked, { by: lift.by, revision: null }] };
}

/** Deleted where they are. */
export function takeAway(lift: Lift): Lift {
  return { ...setDown(lift), gone: true };
}

/** Back to where this hold took them up. */
export function putBack(lift: Lift): Lift {
  return { ...lift, held: null, by: lift.from };
}

/** The oldest move still waiting was made: the page has it from `revision` on. */
export function made(lift: Lift, revision: number): Lift {
  let first = true;
  const asked = lift.asked.map((one) => {
    if (one.revision !== null || !first) return one;
    first = false;
    return { by: one.by, revision };
  });
  return { ...lift, asked };
}

/**
 * The engine would not make the oldest move still waiting. The words are
 * where the last one that was made left them, unless they are in the hand
 * again; moves asked for after it started from a place they never reached,
 * and are dropped with it.
 */
export function refused(lift: Lift): Lift {
  const asked = lift.asked.filter((one) => one.revision !== null);
  const at = asked.at(-1)?.by ?? lift.drawn;
  return lift.held ? { ...lift, asked, gone: false, from: at } : { ...lift, asked, gone: false, by: at, from: at };
}

/** The page has been drawn as it is at `revision`. */
export function drawnAt(lift: Lift, revision: number): Lift {
  const seen = lift.asked.filter((one) => one.revision !== null && one.revision <= revision);
  if (seen.length === 0) return lift;
  return { ...lift, drawn: seen.at(-1)!.by, asked: lift.asked.slice(seen.length) };
}

/** Nothing more to show of it: the page has the words where they are, and no one holds them. */
export function isOver(lift: Lift): boolean {
  return lift.held === null && lift.asked.length === 0;
}

/** Where the words are now, on the page. */
export function placeNow(lift: Lift): ParagraphBox {
  return shifted(lift.block, lift.by);
}

/**
 * The number the words have in the page's list read at `at`. In the list
 * they were taken up from it is the one they had; in a later one they are
 * looked for by what they say, near where that list should have them.
 */
export function numberIn(lift: Lift, list: readonly ParagraphData[], at: number): number | null {
  if (at === lift.listedAt) return lift.block.index;
  const made = lift.asked.filter((one) => one.revision !== null && one.revision <= at).at(-1)?.by ?? lift.drawn;
  return whereIs({ text: lift.block.text, box: shifted(lift.block, made) }, list);
}
