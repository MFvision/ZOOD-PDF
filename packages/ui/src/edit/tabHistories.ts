import { EMPTY_EDIT_STACK, MAX_SNAPSHOT_BYTES, snapshotsIn } from './editStack';
import type { EditStack } from './editStack';

/**
 * The undo histories of the documents in the background tabs. The one on
 * screen has its history in the state (`edit.stack`); leaving its tab puts it
 * here, and coming back takes it out again. It was dropped on leaving: a page
 * deleted, another file looked at, and Undo was off (2026-12-31, E6).
 *
 * All of them together keep no more than one document's history may, or
 * twelve tabs of large scans would hold twelve times that. Past it the tab
 * left longest ago loses its history.
 */
export interface TabHistories {
  /** The document in tab `key` leaves the screen with this history. */
  leave(key: number, stack: EditStack): void;
  /** Tab `key` comes on screen: its history, which is no longer kept here. */
  take(key: number): EditStack;
  /** Lets go of the histories of tabs that are closed. */
  keepOnly(open: ReadonlySet<number>): void;
  /** Every copy of a file these histories name. */
  snapshots(): Set<number>;
}

const cost = (stack: EditStack) => stack.entries.reduce((sum, entry) => sum + entry.bytes, 0);

export function createTabHistories(budget: number = MAX_SNAPSHOT_BYTES): TabHistories {
  /** In the order the tabs were left, the longest ago first. */
  const left = new Map<number, EditStack>();
  return {
    leave(key, stack) {
      left.delete(key);
      if (stack.entries.length === 0) return;
      left.set(key, stack);
      let total = [...left.values()].reduce((sum, one) => sum + cost(one), 0);
      for (const [oldest, one] of [...left]) {
        if (total <= budget || oldest === key) break;
        left.delete(oldest);
        total -= cost(one);
      }
    },
    take(key) {
      const stack = left.get(key) ?? EMPTY_EDIT_STACK;
      left.delete(key);
      return stack;
    },
    keepOnly(open) {
      for (const key of [...left.keys()]) if (!open.has(key)) left.delete(key);
    },
    snapshots() {
      return new Set([...left.values()].flatMap((stack) => [...snapshotsIn(stack)]));
    },
  };
}
