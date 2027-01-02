import { getSettings } from '../state/settings';
/**
 * Undo/redo for the document: every change made to the file, whichever tool
 * made it — Edit's text, pictures and links, Organize's pages, the page
 * panel, Flatten, attachments, Scan & OCR.
 *
 * Every entry names a copy of the file (`snapshot`, kept beside the stack,
 * `fileCopies.ts`): undoing it puts the file back as it was, byte for byte,
 * and keeps the file as it is in the same place for the redo. All kinds share
 * one stack, so Undo always takes back the last change, whatever kind it was.
 *
 * Edit and Organize each had a history of their own, dropped when the file
 * went back to the page view, and what changed the file there had none: a
 * page deleted and Done pressed could not be undone (2026-12-31, E1 to E5).
 * Marks and form fields are EmbedPDF's own steps while its view shows them;
 * when the file leaves the view they become one entry here (`fromView`).
 *
 * Paragraph edits used to be remembered as "paragraph N, old text, new text"
 * and undone or redone by replacing paragraph N again. That broke as soon as
 * the new text wrapped onto more lines: the page no longer split into the same
 * paragraphs, so the replay replaced a different piece and left the old last
 * line drawn twice (sweep 2026-12-21, D6). A copy of the file cannot drift
 * like that, so text edits now go back the same way pictures always have.
 *
 * `cursor` is the number of applied entries, so `entries.slice(0, cursor)` is
 * the history that is currently on the page and everything after it is redoable.
 */

/** A block of text by where it is: its page (0-based), and its number in that page's list. */
export interface BlockRef {
  page: number;
  paragraphIndex: number;
}

/**
 * The block a change was made to, on either side of it: its number can change
 * with it (a block moved up the page is listed earlier), and one that was
 * added or deleted is there on one side only. Undo and redo choose it again,
 * so the person sees what came back, with its tools beside it.
 */
export interface ChosenAround {
  before: BlockRef | null;
  after: BlockRef | null;
}

/** What the paragraph editor asks for. It is applied once and never replayed. */
export interface EditEntry {
  /** 0-based page index, as the core numbers pages. */
  page: number;
  paragraphIndex: number;
  before: string;
  after: string;
}

/** One change on the stack: the file on the other side of it is `snapshot`. */
export interface FileEntry {
  page: number;
  snapshot: number;
  /** What keeping the snapshot costs, so the stack can stay within `MAX_SNAPSHOT_BYTES`. */
  bytes: number;
  /** All that was drawn or filled in while the page view had the file, taken back in one step. */
  fromView?: true;
  /** The block of text it was made to; absent for anything else. */
  chosen?: ChosenAround;
}

export type StackEntry = FileEntry;

export interface EditStack {
  entries: readonly StackEntry[];
  cursor: number;
}

/** The file to put back — and, in its place, the file as it is now. */
export interface FileChange {
  page: number;
  snapshot: number;
  fromView?: true;
  /** The block of text to choose once it is done, where the change was to one. */
  chosen?: BlockRef | null;
}

export interface StackStep {
  stack: EditStack;
  change: FileChange;
}

/**
 * How much the kept copies may add up to. A small form gets every step that
 * Settings › History allows; a large scan gets fewer, so undo never holds
 * hundreds of copies of a big file in memory. The newest change is always kept.
 */
export const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;

export const EMPTY_EDIT_STACK: EditStack = { entries: [], cursor: 0 };

export function canUndo(stack: EditStack): boolean {
  return stack.cursor > 0;
}

export function canRedo(stack: EditStack): boolean {
  return stack.cursor < stack.entries.length;
}

/**
 * Records a committed change. Anything that had been undone is dropped: editing
 * after an undo starts a new branch, exactly as every other editor behaves.
 * Past the step limit or the byte budget, the oldest history goes first.
 */
export function applyEdit(
  stack: EditStack,
  entry: StackEntry,
  limit: number = getSettings().undoSteps,
  budget: number = MAX_SNAPSHOT_BYTES,
): EditStack {
  let entries = [...stack.entries.slice(0, stack.cursor), entry];
  // Settings › History: so many steps back (50, 100 or 200), the oldest go first.
  if (entries.length > limit) entries = entries.slice(entries.length - limit);
  let total = entries.reduce((sum, one) => sum + one.bytes, 0);
  while (entries.length > 1 && total > budget) {
    total -= entries[0]!.bytes;
    entries = entries.slice(1);
  }
  return { entries, cursor: entries.length };
}

/**
 * The stack with nothing left to redo: a mark drawn in the page view after an
 * undo starts a new branch as any change does, and redoing past it would put
 * back a file without the mark.
 */
export function endRedo(stack: EditStack): EditStack {
  return canRedo(stack) ? { entries: stack.entries.slice(0, stack.cursor), cursor: stack.cursor } : stack;
}

/** The stack without its last applied entry, when that is `snapshot`: a step that turned out not to be one. */
export function withoutLast(stack: EditStack, snapshot: number): EditStack {
  if (stack.entries[stack.cursor - 1]?.snapshot !== snapshot) return stack;
  return { entries: stack.entries.filter((entry) => entry.snapshot !== snapshot), cursor: stack.cursor - 1 };
}

/** The snapshots the stack still names: every other one can be let go. */
export function snapshotsIn(stack: EditStack): Set<number> {
  return new Set(stack.entries.map((entry) => entry.snapshot));
}

/** The entry to reverse, or `null` when there is nothing to undo. */
export function undo(stack: EditStack): StackStep | null {
  if (!canUndo(stack)) return null;
  const entry = stack.entries[stack.cursor - 1];
  if (!entry) return null;
  return {
    stack: { entries: stack.entries, cursor: stack.cursor - 1 },
    change: { page: entry.page, snapshot: entry.snapshot, fromView: entry.fromView, chosen: entry.chosen?.before },
  };
}

/** The entry to replay, or `null` when there is nothing to redo. */
export function redo(stack: EditStack): StackStep | null {
  if (!canRedo(stack)) return null;
  const entry = stack.entries[stack.cursor];
  if (!entry) return null;
  return {
    stack: { entries: stack.entries, cursor: stack.cursor + 1 },
    change: { page: entry.page, snapshot: entry.snapshot, fromView: entry.fromView, chosen: entry.chosen?.after },
  };
}
