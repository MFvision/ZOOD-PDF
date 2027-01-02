/**
 * The copies of the file that Undo and Redo put back, by the number the
 * history names each one by (`editStack.ts`).
 *
 * A save appends to the bytes it was opened from, so the copies of one
 * document begin alike and differ at the end. Kept whole, a 20 MB scan got
 * six steps back before the copies reached their limit, whatever
 * Settings › History said; so a copy that begins as an earlier one does is
 * kept as that beginning and its own end.
 */
interface Copy {
  /** The copy whose first `shared` bytes this one begins with. */
  base: Uint8Array;
  shared: number;
  end: Uint8Array;
}

export interface FileCopies {
  /** Keeps `bytes`, which are not changed afterwards: the number to ask for them by, and what keeping them costs. */
  keep(bytes: Uint8Array): { snapshot: number; bytes: number };
  /** The file kept as `snapshot`, in a buffer of its own; null when it was let go. */
  get(snapshot: number): Uint8Array<ArrayBuffer> | null;
  /** Another file in the same place: what the step back from a step puts back. */
  swap(snapshot: number, bytes: Uint8Array): void;
  /** Lets go of every copy not named in `snapshots`. */
  retain(snapshots: ReadonlySet<number>): void;
}

/** How many bytes `a` and `b` begin alike. */
export function sharedStart(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  let at = 0;
  while (at < length && a[at] === b[at]) at += 1;
  return at;
}

export function createFileCopies(): FileCopies {
  const kept = new Map<number, Copy>();
  let next = 1;
  /** The last file kept whole: the next one most likely begins as it does. */
  let base: Uint8Array | null = null;

  const pack = (bytes: Uint8Array): Copy => {
    if (base) {
      const shared = sharedStart(base, bytes);
      // Less than half alike is another file: it is the base from here on.
      if (shared * 2 >= bytes.length) return { base, shared, end: bytes.slice(shared) };
    }
    base = bytes;
    return { base: bytes, shared: bytes.length, end: new Uint8Array(0) };
  };

  return {
    keep(bytes) {
      const copy = pack(bytes);
      const snapshot = next;
      next += 1;
      kept.set(snapshot, copy);
      return { snapshot, bytes: copy.base === bytes ? bytes.length : copy.end.length };
    },
    get(snapshot) {
      const copy = kept.get(snapshot);
      if (!copy) return null;
      const whole = new Uint8Array(copy.shared + copy.end.length);
      whole.set(copy.base.subarray(0, copy.shared));
      whole.set(copy.end, copy.shared);
      return whole;
    },
    swap(snapshot, bytes) {
      if (kept.has(snapshot)) kept.set(snapshot, pack(bytes));
    },
    retain(snapshots) {
      for (const snapshot of [...kept.keys()]) if (!snapshots.has(snapshot)) kept.delete(snapshot);
      if (kept.size === 0) base = null;
    },
  };
}
