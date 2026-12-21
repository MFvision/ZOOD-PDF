import { describe, expect, it } from 'vitest';
import { applyEdit, canRedo, canUndo, EMPTY_EDIT_STACK, MAX_FILE_ENTRIES, MAX_SNAPSHOT_BYTES, redo, snapshotsIn, undo } from './editStack';
import type { EditEntry, EditStack, FileEntry, StackEntry } from './editStack';

const first: EditEntry = { page: 0, paragraphIndex: 1, before: 'الأصل', after: 'الجديد', snapshot: 101 };
const second: EditEntry = { page: 2, paragraphIndex: 0, before: 'قديم', after: 'حديث', snapshot: 102 };

function stackOf(...entries: StackEntry[]): EditStack {
  return entries.reduce((stack, entry) => applyEdit(stack, entry), EMPTY_EDIT_STACK);
}

describe('edit undo stack', () => {
  it('starts empty, with nothing to undo or redo', () => {
    expect(canUndo(EMPTY_EDIT_STACK)).toBe(false);
    expect(canRedo(EMPTY_EDIT_STACK)).toBe(false);
    expect(undo(EMPTY_EDIT_STACK)).toBeNull();
    expect(redo(EMPTY_EDIT_STACK)).toBeNull();
  });

  it('records applied edits without mutating the previous stack', () => {
    const one = applyEdit(EMPTY_EDIT_STACK, first);
    const two = applyEdit(one, second);
    expect(one.entries).toHaveLength(1);
    expect(one.cursor).toBe(1);
    expect(two.entries).toHaveLength(2);
    expect(two.cursor).toBe(2);
    expect(EMPTY_EDIT_STACK.entries).toHaveLength(0);
  });

  // Not "paragraph 0 reads «قديم» again": a paragraph's place on the page
  // shifts when its lines wrap anew, and the old text then landed on other
  // lines (the last line drawn twice after Undo and Redo, 2026-12-21).
  it('undo asks for the file from before the edit, never for a paragraph by its place', () => {
    const step = undo(stackOf(first, second));
    expect(step?.change).toEqual({ page: 2, snapshot: 102 });
    expect(step?.change).not.toHaveProperty('paragraphIndex');
    expect(step?.change).not.toHaveProperty('text');
    expect(step?.stack.cursor).toBe(1);
    expect(step?.stack.entries).toHaveLength(2);
  });

  it('redo asks for the file kept in the same place when the edit was undone', () => {
    const undone = undo(stackOf(first, second));
    const step = redo(undone!.stack);
    expect(step?.change).toEqual({ page: 2, snapshot: 102 });
    expect(step?.change).not.toHaveProperty('text');
    expect(step?.stack.cursor).toBe(2);
    expect(canRedo(step!.stack)).toBe(false);
  });

  it('walks the whole history in both directions', () => {
    let stack = stackOf(first, second);
    const back: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const step = undo(stack)!;
      back.push(step.change.snapshot);
      stack = step.stack;
    }
    expect(back).toEqual([102, 101]);
    expect(canUndo(stack)).toBe(false);
    expect(undo(stack)).toBeNull();

    const forward: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const step = redo(stack)!;
      forward.push(step.change.snapshot);
      stack = step.stack;
    }
    expect(forward).toEqual([101, 102]);
  });

  it('truncates the redo branch when a new edit follows an undo', () => {
    const undone = undo(stackOf(first, second))!.stack;
    expect(canRedo(undone)).toBe(true);
    const branched: EditEntry = { page: 1, paragraphIndex: 3, before: 'أ', after: 'ب', snapshot: 103 };
    const next = applyEdit(undone, branched);
    expect(next.entries).toEqual([first, branched]);
    expect(next.cursor).toBe(2);
    expect(canRedo(next)).toBe(false);
  });

  it('undoes a picture or link change in its turn among text edits, by its snapshot', () => {
    const picture: FileEntry = { page: 3, snapshot: 7 };
    const stack = stackOf(first, picture, second);
    // The last change first: the second paragraph, then the picture — never
    // the first paragraph in the picture's place.
    const one = undo(stack)!;
    expect(one.change).toEqual({ page: 2, snapshot: 102 });
    const two = undo(one.stack)!;
    expect(two.change).toEqual({ page: 3, snapshot: 7 });
    const three = undo(two.stack)!;
    expect(three.change).toEqual({ page: 0, snapshot: 101 });
    // And forward again through the same snapshot.
    const back = redo(three.stack)!;
    expect(redo(back.stack)!.change).toEqual({ page: 3, snapshot: 7 });
  });

  it('keeps no more than so many file snapshots, dropping the oldest history', () => {
    let stack = stackOf(first);
    for (let k = 0; k < MAX_FILE_ENTRIES + 2; k += 1) stack = applyEdit(stack, { page: 0, snapshot: k });
    expect(snapshotsIn(stack)).toEqual(new Set(Array.from({ length: MAX_FILE_ENTRIES }, (_, k) => k + 2)));
    expect(snapshotsIn(stackOf(first, second))).toEqual(new Set([101, 102]));
    expect(stack.entries).toHaveLength(MAX_FILE_ENTRIES);
    expect(stack.cursor).toBe(MAX_FILE_ENTRIES);
    // An undone snapshot is dropped with its branch.
    const undone = undo(stack)!.stack;
    const next = applyEdit(undone, second);
    expect(snapshotsIn(next).has(MAX_FILE_ENTRIES + 1)).toBe(false);
  });

  it('keeps the page of each entry, for the view to draw again', () => {
    const step = undo(stackOf(first))!;
    expect(step.change.page).toBe(first.page);
  });

  it('keeps no more copies of the file than the bound in bytes, the newest always', () => {
    const big = Math.ceil(MAX_SNAPSHOT_BYTES / 3);
    let stack = EMPTY_EDIT_STACK;
    for (let n = 0; n < 5; n += 1) stack = applyEdit(stack, { ...first, snapshot: n, size: big }, 50);
    expect([...snapshotsIn(stack)]).toEqual([3, 4]);
    expect(stack.cursor).toBe(2);
    // One copy larger than the whole bound is still kept: the last change can be undone.
    const huge = applyEdit(stack, { ...first, snapshot: 9, size: MAX_SNAPSHOT_BYTES * 2 }, 50);
    expect([...snapshotsIn(huge)]).toEqual([9]);
  });

  it('keeps no more steps than Settings › History allows, the oldest going first', () => {
    let stack = EMPTY_EDIT_STACK;
    for (let n = 0; n < 60; n += 1) stack = applyEdit(stack, { page: 0, paragraphIndex: n, before: 'a', after: 'b', snapshot: n }, 50);
    expect(stack.entries.length).toBe(50);
    expect((stack.entries[0] as { paragraphIndex: number }).paragraphIndex).toBe(10);
  });
});
