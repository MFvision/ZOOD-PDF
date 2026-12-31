import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures, currentFailures } from '../core/failures';
import { keyValueStore } from './idb';

/**
 * The store behind the safety copies, the earlier versions, the kept chats
 * and (in a browser) the signatures. At the first failure of any kind it
 * used to switch to memory for good and answer "kept": everything of that
 * run was then gone at the next start, with no word, and one failed read
 * made what was kept look empty (the sweep of 2026-12-21).
 */

/** IndexedDB, as far as the store uses it, with failures to order. */
function fakeIndexedDb() {
  const rows = new Map<string, { key: string; value: unknown; at: number }>();
  const control = { failOpen: false, failWrites: false, failReads: false, rows };
  const request = <R>(run: () => R, fail: () => boolean, transaction: { oncomplete?: () => void; onabort?: () => void; error?: unknown }) => {
    const made: { result?: R; error?: unknown } = {};
    queueMicrotask(() => {
      if (fail()) {
        made.error = new Error('QuotaExceededError');
        transaction.error = made.error;
        transaction.onabort?.();
      } else {
        made.result = run();
        transaction.oncomplete?.();
      }
    });
    return made;
  };
  const database = {
    transaction: (_store: string, mode: string) => {
      const transaction: { oncomplete?: () => void; onabort?: () => void; onerror?: () => void; error?: unknown; objectStore: () => unknown } = {
        objectStore: () => {
          const fail = () => (mode === 'readwrite' ? control.failWrites : control.failReads);
          return {
            get: (key: string) => request(() => rows.get(key), fail, transaction),
            getAll: () => request(() => [...rows.values()], fail, transaction),
            put: (entry: { key: string; value: unknown; at: number }) => request(() => void rows.set(entry.key, entry), fail, transaction),
            delete: (key: string) => request(() => void rows.delete(key), fail, transaction),
            clear: () => request(() => rows.clear(), fail, transaction),
          };
        },
      };
      return transaction;
    },
  };
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const opening: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
      queueMicrotask(() => {
        if (control.failOpen) {
          opening.error = new Error('blocked');
          opening.onerror?.();
        } else {
          opening.result = database;
          opening.onsuccess?.();
        }
      });
      return opening;
    },
  };
  return control;
}

beforeEach(() => {
  clearFailures();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  delete (globalThis as { indexedDB?: unknown }).indexedDB;
  vi.restoreAllMocks();
});

describe('the key-value store', () => {
  it('keeps and gives back', async () => {
    fakeIndexedDb();
    const store = keyValueStore<string>('zood-test');
    await store.put('a', 'one');
    expect(await store.get('a')).toBe('one');
    expect((await store.list()).map((entry) => entry.key)).toEqual(['a']);
    expect(store.persistent).toBe(true);
  });

  it('a write that fails rejects: it is not answered "kept" from memory', async () => {
    const db = fakeIndexedDb();
    const store = keyValueStore<string>('zood-test');
    await store.put('a', 'one');
    db.failWrites = true;
    await expect(store.put('b', 'two')).rejects.toThrow('QuotaExceededError');
    // Still the real store: what was kept is there, and the next write reaches the disk.
    expect(store.persistent).toBe(true);
    db.failWrites = false;
    expect(await store.get('a')).toBe('one');
    await store.put('b', 'two');
    expect(db.rows.has('b')).toBe(true);
  });

  it('a read that fails rejects: what is kept is not shown as empty', async () => {
    const db = fakeIndexedDb();
    const store = keyValueStore<string>('zood-test');
    await store.put('a', 'one');
    db.failReads = true;
    await expect(store.get('a')).rejects.toThrow();
    await expect(store.list()).rejects.toThrow();
    db.failReads = false;
    expect(await store.get('a')).toBe('one');
  });

  it('storage that cannot be opened at all works in memory for now, and that is said once', async () => {
    const db = fakeIndexedDb();
    db.failOpen = true;
    const store = keyValueStore<string>('zood-test');
    await store.put('a', 'one');
    await store.put('b', 'two');
    expect(await store.get('a')).toBe('one');
    expect(store.persistent).toBe(false);
    expect(currentFailures().map((one) => one.kind)).toEqual(['storage']);
    expect(db.rows.size).toBe(0);
  });

  it('where there is no IndexedDB (a test, a worker) it is in memory with no notice', async () => {
    const store = keyValueStore<string>('zood-test');
    await store.put('a', 'one');
    expect(await store.get('a')).toBe('one');
    expect(currentFailures()).toEqual([]);
  });
});
