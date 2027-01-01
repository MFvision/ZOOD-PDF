import { describe, expect, it } from 'vitest';
import { EMPTY_EDIT_STACK } from './editStack';
import type { EditStack } from './editStack';
import { createTabHistories } from './tabHistories';

const stack = (...entries: [snapshot: number, bytes: number][]): EditStack => ({
  entries: entries.map(([snapshot, bytes]) => ({ page: 0, snapshot, bytes })),
  cursor: entries.length,
});

describe('the undo histories of background tabs', () => {
  it('gives each tab its own back, once', () => {
    const tabs = createTabHistories();
    const undone = { ...stack([1, 10], [2, 10]), cursor: 1 };
    tabs.leave(7, undone);
    tabs.leave(8, stack([3, 10]));
    expect([...tabs.snapshots()].sort()).toEqual([1, 2, 3]);
    expect(tabs.take(7)).toEqual(undone);
    expect(tabs.take(7)).toEqual(EMPTY_EDIT_STACK);
    expect([...tabs.snapshots()]).toEqual([3]);
  });

  it('lets go of a closed tab’s', () => {
    const tabs = createTabHistories();
    tabs.leave(1, stack([1, 10]));
    tabs.leave(2, stack([2, 10]));
    tabs.keepOnly(new Set([2]));
    expect([...tabs.snapshots()]).toEqual([2]);
  });

  it('past the budget, the tab left longest ago goes first and the one just left stays', () => {
    const tabs = createTabHistories(100);
    tabs.leave(1, stack([1, 40]));
    tabs.leave(2, stack([2, 40]));
    tabs.leave(1, stack([1, 40]));
    tabs.leave(3, stack([3, 40]));
    expect([...tabs.snapshots()].sort()).toEqual([1, 3]);
    tabs.leave(4, stack([4, 500]));
    expect([...tabs.snapshots()]).toEqual([4]);
  });
});
