import { reportFailure } from '../core/failures';

/**
 * A small key–value store on IndexedDB, one database per use (saved chats,
 * earlier versions of files, recovery copies). In the desktop app IndexedDB
 * is the webview's own store inside the app's data folder; nothing here
 * leaves the device. Where IndexedDB cannot be opened (a private window that
 * refuses it, a test), the store lives in memory for as long as the app is
 * open, and says so through `persistent`.
 *
 * A store that opened and then fails (the disk is full, the write was
 * aborted) rejects, for the caller to say so. It used to switch to memory
 * for good at the first failure of any kind and answer "kept": the safety
 * copies, the earlier versions, the chats and the signatures of that run
 * were then gone at the next start with no word, and one read that failed
 * made everything kept look empty (the sweep of 2026-12-21).
 */

export interface Entry<T> {
  key: string;
  value: T;
  /** When it was written, in milliseconds since the epoch. */
  at: number;
}

export interface KeyValueStore<T> {
  get(key: string): Promise<T | null>;
  put(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every entry whose key starts with `prefix`, newest first. */
  list(prefix?: string): Promise<Entry<T>[]>;
  clear(): Promise<void>;
  readonly persistent: boolean;
}

const STORE = 'entries';

/** `work` in one transaction; done when the transaction is, so a write that is aborted at the end (a full disk) is a failure. */
function transact<R>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const made = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(made.result);
    transaction.onabort = () => reject(transaction.error ?? made.error ?? new Error('E_STORAGE: IndexedDB aborted'));
    transaction.onerror = () => reject(transaction.error ?? made.error ?? new Error('E_STORAGE: IndexedDB'));
  });
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => {
      const store = opening.result.createObjectStore(STORE, { keyPath: 'key' });
      store.createIndex('at', 'at');
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error('IndexedDB'));
    opening.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

function isEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const { key, at } = entry as Partial<Entry<unknown>>;
  return typeof key === 'string' && typeof at === 'number' && Number.isFinite(at);
}

export function memoryStore<T>(): KeyValueStore<T> {
  const map = new Map<string, Entry<T>>();
  return {
    persistent: false,
    get: async (key) => map.get(key)?.value ?? null,
    put: async (key, value) => {
      map.set(key, { key, value, at: Date.now() });
    },
    delete: async (key) => {
      map.delete(key);
    },
    list: async (prefix = '') => [...map.values()].filter((entry) => entry.key.startsWith(prefix)).sort((a, b) => b.at - a.at),
    clear: async () => map.clear(),
  };
}

/** The store named `name`; in memory when IndexedDB is not there or cannot be opened at all (`persistent` is then false). */
export function keyValueStore<T>(name: string): KeyValueStore<T> {
  let database: Promise<IDBDatabase> | null = null;
  let fallback: KeyValueStore<T> | null = typeof indexedDB === 'undefined' ? memoryStore<T>() : null;
  const db = () => (database ??= openDatabase(name));
  const run = async <R, F = R>(work: (store: IDBObjectStore) => IDBRequest<R>, mode: IDBTransactionMode, orElse: (store: KeyValueStore<T>) => Promise<F>): Promise<R | F> => {
    if (fallback) return orElse(fallback);
    let opened: IDBDatabase;
    try {
      opened = await db();
    } catch (error) {
      // Not there for this window at all: kept in memory, as `persistent`
      // says, and said to the person once: nothing kept will last.
      if (!fallback) reportFailure('storage', error);
      fallback ??= memoryStore<T>();
      return orElse(fallback);
    }
    // Opened: what fails now is the caller's to report, never "kept" in memory.
    return transact(opened, mode, work);
  };
  return {
    get persistent() {
      return fallback === null;
    },
    get: async (key) => {
      const entry = await run<Entry<T> | undefined>((store) => store.get(key) as IDBRequest<Entry<T> | undefined>, 'readonly', async (mem) => {
        const value = await mem.get(key);
        return value === null ? undefined : { key, value, at: 0 };
      });
      return entry?.value ?? null;
    },
    put: async (key, value) => {
      await run((store) => store.put({ key, value, at: Date.now() } satisfies Entry<T>), 'readwrite', (mem) => mem.put(key, value));
    },
    delete: async (key) => {
      await run((store) => store.delete(key), 'readwrite', (mem) => mem.delete(key));
    },
    list: async (prefix = '') => {
      const all = await run<Entry<T>[]>((store) => store.getAll() as IDBRequest<Entry<T>[]>, 'readonly', (mem) => mem.list(prefix));
      // An entry this code did not write (another version's, a damaged one) is passed over, never thrown on.
      return all.filter((entry) => isEntry(entry) && entry.key.startsWith(prefix)).sort((a, b) => b.at - a.at);
    },
    clear: async () => {
      await run((store) => store.clear(), 'readwrite', (mem) => mem.clear());
    },
  };
}
