import { getSettings } from '../state/settings';
/**
 * Undo/redo for Edit: paragraph edits, and picture and link changes.
 *
 * Every entry names a copy of the file as it was before the change
 * (`snapshot`, kept by the app beside the stack): undoing puts the file back
 * as it was, byte for byte, and keeps the file as it is in the same place
 * for the redo. Both kinds share one stack, so Undo always takes back the
 * last change, whatever kind it was.
 *
 * A paragraph edit used to be undone by its text instead: "paragraph N of
 * the page reads like this again". But N is only the paragraph's place among
 * those the reader finds on the page, and a replacement that wraps is read
 * back as more paragraphs, or fewer: its last line on its own, the next
 * paragraph taken in. Undo then put the old text over the wrong lines, and
 * Redo drew the new text beside what Undo had left: the last line twice, on
 * screen and in the saved file, or a line gone (2026-12-21). Nothing in a
 * page gives a paragraph a name that lasts through its own rewriting; the
 * file as it was does not need one.
 *
 * `cursor` is the number of applied entries, so `entries.slice(0, cursor)` is
 * the history that is currently on the page and everything after it is redoable.
 */

/** What the editor asks for: this paragraph of the page now reads `after`. */
export interface ParagraphEdit {
  /** 0-based page index, as the core numbers pages. */
  page: number;
  /** The paragraph's place on the page as it is read now: good for this one change, not kept to replay. */
  paragraphIndex: number;
  before: string;
  after: string;
}

/** A paragraph edit as it is remembered: the file on the other side of it is `snapshot`. */
export interface EditEntry extends ParagraphEdit {
  snapshot: number;
  /** The snapshot's size in bytes, for the bound on what is kept. */
  size?: number;
}

/** A picture or link change: the file on the other side of it is `snapshot`. */
export interface FileEntry {
  page: number;
  snapshot: number;
  size?: number;
}

export type StackEntry = EditEntry | FileEntry;

export interface EditStack {
  entries: readonly StackEntry[];
  cursor: number;
}

/** The file to put back, and, in its place, the file as it is now. */
export interface FileChange {
  page: number;
  snapshot: number;
}

export interface StackStep {
  stack: EditStack;
  change: FileChange;
}

/** Picture and link changes kept for undo, each a copy of the whole file. */
export const MAX_FILE_ENTRIES = 10;

export const EMPTY_EDIT_STACK: EditStack = { entries: [], cursor: 0 };

/**
 * Every snapshot is a copy of the whole file. Past this many bytes of them
 * the oldest history goes, whatever Settings › History allows: fifty steps
 * back in a 40 MB file would otherwise be 2 GB held for Undo.
 */
export const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;

/** A picture or link change, as against a paragraph edit. */
export function isFileEntry(entry: StackEntry): entry is FileEntry {
  return !('after' in entry);
}

export function canUndo(stack: EditStack): boolean {
  return stack.cursor > 0;
}

export function canRedo(stack: EditStack): boolean {
  return stack.cursor < stack.entries.length;
}

/**
 * Records a committed change. Anything that had been undone is dropped: editing
 * after an undo starts a new branch, exactly as every other editor behaves.
 * Past `MAX_FILE_ENTRIES` picture and link changes, the oldest history goes,
 * up to and with the oldest of them.
 */
export function applyEdit(stack: EditStack, entry: StackEntry, limit: number = getSettings().undoSteps): EditStack {
  let entries = [...stack.entries.slice(0, stack.cursor), entry];
  // Settings › History: so many steps back (50, 100 or 200), the oldest go first.
  if (entries.length > limit) entries = entries.slice(entries.length - limit);
  while (entries.filter(isFileEntry).length > MAX_FILE_ENTRIES) {
    entries = entries.slice(entries.findIndex(isFileEntry) + 1);
  }
  // The newest is always kept: the change just made can be taken back.
  const held = () => entries.reduce((sum, each) => sum + (each.size ?? 0), 0);
  while (entries.length > 1 && held() > MAX_SNAPSHOT_BYTES) entries = entries.slice(1);
  return { entries, cursor: entries.length };
}

/** The snapshots the stack still names: every other one can be let go. */
export function snapshotsIn(stack: EditStack): Set<number> {
  return new Set(stack.entries.map((entry) => entry.snapshot));
}

/** The step back: the file to restore, or `null` when there is nothing to undo. */
export function undo(stack: EditStack): StackStep | null {
  if (!canUndo(stack)) return null;
  const entry = stack.entries[stack.cursor - 1];
  if (!entry) return null;
  return {
    stack: { entries: stack.entries, cursor: stack.cursor - 1 },
    change: { page: entry.page, snapshot: entry.snapshot },
  };
}

/** The step forward: the file to restore, or `null` when there is nothing to redo. */
export function redo(stack: EditStack): StackStep | null {
  if (!canRedo(stack)) return null;
  const entry = stack.entries[stack.cursor];
  if (!entry) return null;
  return {
    stack: { entries: stack.entries, cursor: stack.cursor + 1 },
    change: { page: entry.page, snapshot: entry.snapshot },
  };
}
