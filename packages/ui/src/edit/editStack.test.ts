import { describe, expect, it } from 'vitest';
import { applyEdit, canRedo, canUndo, EMPTY_EDIT_STACK, endRedo, MAX_SNAPSHOT_BYTES, redo, snapshotsIn, undo, withoutLast } from './editStack';
import type { EditStack, FileEntry } from './editStack';

const first: FileEntry = { page: 0, snapshot: 1, bytes: 1000 };
const second: FileEntry = { page: 2, snapshot: 2, bytes: 1000 };

function stackOf(...entries: FileEntry[]): EditStack {
  return entries.reduce((stack, entry) => applyEdit(stack, entry, 50), EMPTY_EDIT_STACK);
}

describe('edit undo stack', () => {
  it('starts empty, with nothing to undo or redo', () => {
    expect(canUndo(EMPTY_EDIT_STACK)).toBe(false);
    expect(canRedo(EMPTY_EDIT_STACK)).toBe(false);
    expect(undo(EMPTY_EDIT_STACK)).toBeNull();
    expect(redo(EMPTY_EDIT_STACK)).toBeNull();
  });

  it('records applied edits without mutating the previous stack', () => {
    const one = applyEdit(EMPTY_EDIT_STACK, first, 50);
    const two = applyEdit(one, second, 50);
    expect(one.entries).toHaveLength(1);
    expect(one.cursor).toBe(1);
    expect(two.entries).toHaveLength(2);
    expect(two.cursor).toBe(2);
    expect(EMPTY_EDIT_STACK.entries).toHaveLength(0);
  });

  it('undo asks for the last change’s copy of the file, redo for the same one', () => {
    const back = undo(stackOf(first, second))!;
    expect(back.change).toMatchObject({ page: 2, snapshot: 2 });
    expect(back.stack.cursor).toBe(1);
    expect(back.stack.entries).toHaveLength(2);
    // The app swaps the file as it is into the same snapshot on undo, so redo
    // names it again: no paragraph is ever replayed (sweep 2026-12-21, D6).
    const forward = redo(back.stack)!;
    expect(forward.change).toMatchObject({ page: 2, snapshot: 2 });
    expect(forward.stack.cursor).toBe(2);
    expect(canRedo(forward.stack)).toBe(false);
  });

  it('walks the whole history in both directions, newest first going back', () => {
    let stack = stackOf(first, second);
    const back: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const step = undo(stack)!;
      back.push(step.change.snapshot);
      stack = step.stack;
    }
    expect(back).toEqual([2, 1]);
    expect(canUndo(stack)).toBe(false);
    expect(undo(stack)).toBeNull();

    const forward: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const step = redo(stack)!;
      forward.push(step.change.snapshot);
      stack = step.stack;
    }
    expect(forward).toEqual([1, 2]);
  });

  it('truncates the redo branch when a new edit follows an undo, and lets its snapshot go', () => {
    const undone = undo(stackOf(first, second))!.stack;
    expect(canRedo(undone)).toBe(true);
    const branched: FileEntry = { page: 1, snapshot: 3, bytes: 1000 };
    const next = applyEdit(undone, branched, 50);
    expect(next.entries).toEqual([first, branched]);
    expect(next.cursor).toBe(2);
    expect(canRedo(next)).toBe(false);
    expect(snapshotsIn(next)).toEqual(new Set([1, 3]));
  });

  it('keeps no more steps than Settings › History allows, the oldest going first', () => {
    let stack = EMPTY_EDIT_STACK;
    for (let n = 0; n < 60; n += 1) stack = applyEdit(stack, { page: 0, snapshot: n, bytes: 10 }, 50);
    expect(stack.entries.length).toBe(50);
    expect(stack.entries[0]?.snapshot).toBe(10);
    expect(stack.cursor).toBe(50);
  });

  it('keeps the copies within the byte budget, dropping the oldest history', () => {
    let stack = EMPTY_EDIT_STACK;
    // A large file: four copies fit in a budget of 100, the fifth pushes one out.
    for (let n = 0; n < 5; n += 1) stack = applyEdit(stack, { page: 0, snapshot: n, bytes: 25 }, 50, 100);
    expect(snapshotsIn(stack)).toEqual(new Set([1, 2, 3, 4]));
    expect(stack.cursor).toBe(4);
  });

  it('always keeps the newest change, even when one copy is larger than the budget', () => {
    let stack = stackOf(first);
    stack = applyEdit(stack, { page: 0, snapshot: 9, bytes: MAX_SNAPSHOT_BYTES + 1 }, 50);
    expect(stack.entries).toEqual([{ page: 0, snapshot: 9, bytes: MAX_SNAPSHOT_BYTES + 1 }]);
    expect(canUndo(stack)).toBe(true);
  });

  it('gives a small form every step History allows within the default budget', () => {
    let stack = EMPTY_EDIT_STACK;
    for (let n = 0; n < 200; n += 1) stack = applyEdit(stack, { page: 0, snapshot: n, bytes: 500 * 1024 }, 200);
    expect(stack.entries).toHaveLength(200);
  });
});

describe('one history over tools and the page view', () => {
  const entry = (snapshot: number) => ({ page: 0, snapshot, bytes: 1 });
  const three = [1, 2, 3].reduce((stack, n) => applyEdit(stack, entry(n), 50), EMPTY_EDIT_STACK);

  it('a mark made in the view after an undo leaves nothing to redo, and what can be undone alone', () => {
    const back = undo(three)!.stack;
    expect(canRedo(back)).toBe(true);
    const ended = endRedo(back);
    expect(canRedo(ended)).toBe(false);
    expect(ended.entries.map((one) => one.snapshot)).toEqual([1, 2]);
    // Nothing to end: the same history, so nothing is told or drawn again.
    expect(endRedo(ended)).toBe(ended);
  });

  it('takes the view’s own entry off again, and no other', () => {
    expect(withoutLast(three, 3)).toEqual({ entries: [entry(1), entry(2)], cursor: 2 });
    expect(withoutLast(three, 2)).toBe(three);
    expect(withoutLast(EMPTY_EDIT_STACK, 1)).toBe(EMPTY_EDIT_STACK);
  });

  it('says of a step that it takes back everything made in the view', () => {
    const marks = applyEdit(EMPTY_EDIT_STACK, { ...entry(1), fromView: true }, 50);
    expect(undo(marks)!.change.fromView).toBe(true);
  });
});
