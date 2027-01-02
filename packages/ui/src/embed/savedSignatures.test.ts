import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures, currentFailures } from '../core/failures';
import { MAX_SIGNATURES, fromStored, keepSignatures, memoryRemovals, toStored, withFallback } from './savedSignatures';
import type { SignatureCapability, SignatureEntry, SignatureStore, StoredSignatures } from './savedSignatures';

const PREVIEW = 'data:image/png;base64,iVBORw0KGgo=';

const drawn = (id: string, withInitials = false): SignatureEntry => {
  const field = (width: number) => ({
    creationType: 'draw' as const,
    previewDataUrl: PREVIEW,
    inkData: { inkList: [{ points: [{ x: 1, y: 2 }, { x: 30, y: 12 }] }], strokeWidth: 2, strokeColor: '#000000', size: { width, height: 40 } },
  });
  return { id, createdAt: 1_700_000_000_000, signature: field(120), ...(withInitials ? { initials: field(40) } : {}) };
};

const pictured = (id: string): SignatureEntry => ({
  id,
  createdAt: 5,
  signature: {
    creationType: 'upload',
    previewDataUrl: PREVIEW,
    imageMimeType: 'image/png',
    imageSize: { width: 300, height: 100 },
    imageData: new Uint8Array([137, 80, 78, 71, 0, 255, 1, 2]).buffer,
  },
});

/** EmbedPDF's signature plugin, as far as this uses it. */
function plugin(): SignatureCapability & { ids(): string[] } {
  const entries = new Map<string, SignatureEntry>();
  const listeners = new Set<(entries: SignatureEntry[]) => void>();
  const emit = () => listeners.forEach((listener) => listener([...entries.values()]));
  return {
    ids: () => [...entries.keys()],
    getEntries: () => [...entries.values()],
    loadEntries: (list) => {
      for (const entry of list) entries.set(entry.id, entry);
      emit();
    },
    removeEntry: (id) => {
      if (entries.delete(id)) emit();
    },
    onEntriesChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** A store that outlives the window: what a restart finds again. */
function disk(initial: unknown = null): SignatureStore & { kept: unknown; saves: number; clear(): Promise<void> } {
  const self = {
    kept: initial,
    saves: 0,
    load: async () => self.kept,
    save: async (stored: StoredSignatures) => {
      // As JSON, as every real store keeps it.
      self.kept = JSON.parse(JSON.stringify(stored)) as unknown;
      self.saves += 1;
    },
    clear: async () => {
      self.kept = null;
    },
  };
  return self;
}

describe('saved signatures, as data', () => {
  it('a drawn signature with initials and a pictured one come back as they were', () => {
    const entries = [drawn('a', true), pictured('b')];
    const back = fromStored(JSON.parse(JSON.stringify(toStored(entries))));
    expect(back).toHaveLength(2);
    expect(back[0]).toEqual(entries[0]);
    const picture = back[1]?.signature;
    expect(picture?.creationType).toBe('upload');
    expect(picture && 'imageData' in picture && [...new Uint8Array(picture.imageData ?? new ArrayBuffer(0))]).toEqual([137, 80, 78, 71, 0, 255, 1, 2]);
  });

  it('whatever is not a signature is left out, never handed to the viewer', () => {
    for (const junk of [null, 42, 'x', [], { entries: 'no' }, { version: 9 }, { entries: [null, 1, 'x', {}, { id: 5 }] }]) {
      expect(fromStored(junk)).toEqual([]);
    }
    const good = toStored([drawn('ok', true)]).entries[0];
    const stored = {
      version: 1,
      entries: [
        { ...good, id: 'remote', signature: { ...good?.signature, previewDataUrl: 'https://example.com/pixel.png' } },
        { ...good, id: 'script', signature: { ...good?.signature, previewDataUrl: 'javascript:alert(1)' } },
        { ...good, id: 'nan', signature: { ...good?.signature, inkData: { inkList: [{ points: [{ x: 'a', y: 1 }] }], strokeWidth: 2, strokeColor: '#000', size: { width: 1, height: 1 } } } },
        { ...good, id: 'no-picture', signature: { creationType: 'upload', previewDataUrl: PREVIEW } },
        { ...good, id: 'bad-base64', signature: { creationType: 'type', previewDataUrl: PREVIEW, imageData: '***' } },
        { ...good, id: 'bad-initials', initials: { creationType: 'draw', previewDataUrl: PREVIEW } },
        good,
        good,
      ],
    };
    const back = fromStored(stored);
    // The one with damaged initials keeps its signature; a repeated id is kept once.
    expect(back.map((entry) => entry.id)).toEqual(['bad-initials', 'ok']);
    expect(back[0]?.initials).toBeUndefined();
    expect(back[1]?.initials).toBeDefined();
  });

  it('is bounded', () => {
    const many = Array.from({ length: MAX_SIGNATURES + 30 }, (_, index) => drawn(`s${index}`));
    expect(fromStored({ version: 1, entries: toStored(many).entries.concat(toStored(many.slice(MAX_SIGNATURES)).entries) })).toHaveLength(MAX_SIGNATURES);
    expect(toStored(many).entries).toHaveLength(MAX_SIGNATURES);
  });
});

describe('the viewer and the store are kept the same', () => {
  it('a signature made in one window is offered after a restart, and a removed one is not', async () => {
    const store = disk();
    const first = plugin();
    const kept = keepSignatures(first, store);
    await kept.refresh();
    first.loadEntries([drawn('mine', true)]);
    first.loadEntries([pictured('photo')]);
    await kept.refresh();
    kept.stop();

    // The app is closed and opened again: a new viewer, with nothing in it.
    const second = plugin();
    const again = keepSignatures(second, store);
    await again.refresh();
    expect(second.ids()).toEqual(['mine', 'photo']);
    expect(second.getEntries()[0]?.initials).toBeDefined();
    const saves = store.saves;
    second.removeEntry('mine');
    await again.refresh();
    expect(store.saves).toBe(saves + 1);
    again.stop();

    const third = plugin();
    await keepSignatures(third, store).refresh();
    expect(third.ids()).toEqual(['photo']);
  });

  it('reading what was kept does not write it back', async () => {
    const store = disk(toStored([drawn('a')]));
    const viewer = plugin();
    await keepSignatures(viewer, store).refresh();
    expect(viewer.ids()).toEqual(['a']);
    expect(store.saves).toBe(0);
  });

  it('a signature drawn before the store answered is not lost', async () => {
    const store = disk(toStored([drawn('old')]));
    const viewer = plugin();
    viewer.loadEntries([drawn('early')]);
    await keepSignatures(viewer, store).refresh();
    expect(viewer.ids().sort()).toEqual(['early', 'old']);
    expect(fromStored(store.kept).map((entry) => entry.id).sort()).toEqual(['early', 'old']);
  });

  it('another window: what it made appears here, what it removed goes', async () => {
    const store = disk();
    const here = plugin();
    const there = plugin();
    const keptHere = keepSignatures(here, store);
    const keptThere = keepSignatures(there, store);
    await keptHere.refresh();
    await keptThere.refresh();
    there.loadEntries([drawn('from-there')]);
    await keptThere.refresh();
    expect(here.ids()).toEqual([]);
    await keptHere.refresh(); // this window comes to the front
    expect(here.ids()).toEqual(['from-there']);
    here.removeEntry('from-there');
    await keptHere.refresh();
    await keptThere.refresh();
    expect(there.ids()).toEqual([]);
  });

  it('a damaged store opens as an empty one and takes new signatures', async () => {
    const store = disk({ entries: [{ id: 'x', signature: 'nonsense' }] });
    const viewer = plugin();
    const kept = keepSignatures(viewer, store);
    await kept.refresh();
    expect(viewer.ids()).toEqual([]);
    viewer.loadEntries([drawn('new')]);
    await kept.refresh();
    expect(fromStored(store.kept).map((entry) => entry.id)).toEqual(['new']);
  });
});

/** A store whose next read waits until `answer()`: the store is slow, the person is not. */
function slowDisk(initial: unknown = null) {
  const store = disk(initial) as ReturnType<typeof disk> & { hold: boolean; answer(): void };
  let release: (() => void) | null = null;
  const load = store.load;
  store.hold = false;
  store.load = async () => {
    if (store.hold) await new Promise<void>((resolve) => (release = resolve));
    return load();
  };
  store.answer = () => {
    store.hold = false;
    release?.();
  };
  return store;
}

const keptIds = (store: { kept: unknown }) => fromStored(store.kept).map((entry) => entry.id);

describe('a removed signature stays removed', () => {
  it('removed while the store was being read again, it is not put back', async () => {
    const store = slowDisk(toStored([drawn('a'), drawn('b')]));
    const viewer = plugin();
    const kept = keepSignatures(viewer, store, memoryRemovals());
    await kept.refresh();
    store.hold = true;
    const reading = kept.refresh(); // the window came to the front
    viewer.removeEntry('a');
    store.answer();
    await reading;
    expect(viewer.ids()).toEqual(['b']);
    await kept.refresh();
    expect(viewer.ids()).toEqual(['b']);
    expect(keptIds(store)).toEqual(['b']);
  });

  it('made while the store was being read again, it is not taken away', async () => {
    const store = slowDisk(toStored([drawn('a')]));
    const viewer = plugin();
    const kept = keepSignatures(viewer, store, memoryRemovals());
    await kept.refresh();
    store.hold = true;
    const reading = kept.refresh();
    viewer.loadEntries([drawn('new')]);
    store.answer();
    await reading;
    expect(viewer.ids()).toEqual(['a', 'new']);
    await kept.refresh();
    expect(viewer.ids()).toEqual(['a', 'new']);
    expect(keptIds(store)).toEqual(['a', 'new']);
  });

  it('a window that has not looked again does not bring back what another removed', async () => {
    const store = disk(toStored([drawn('a'), drawn('b')]));
    const removals = memoryRemovals();
    const here = plugin();
    const there = plugin();
    const keptHere = keepSignatures(here, store, removals);
    const keptThere = keepSignatures(there, store, removals);
    await keptHere.refresh();
    await keptThere.refresh();
    here.removeEntry('a');
    await keptHere.refresh();
    expect(keptIds(store)).toEqual(['b']);
    // The other window still shows 'a' and makes a new one before it is read again.
    there.loadEntries([drawn('c')]);
    await keptThere.refresh();
    expect(keptIds(store)).toEqual(['b', 'c']);
    expect(there.ids()).toEqual(['b', 'c']);
  });

  it('removed, and the store said it was written when it had not yet landed, it is still not offered again', async () => {
    const store = disk(toStored([drawn('a'), drawn('b')]));
    const removals = memoryRemovals();
    const viewer = plugin();
    const kept = keepSignatures(viewer, store, removals);
    await kept.refresh();
    // IndexedDB answers a write before its transaction commits; the page reloads in between.
    store.save = async () => undefined;
    viewer.removeEntry('a');
    await kept.refresh();
    kept.stop();

    const after = disk(store.kept);
    const again = plugin();
    const keptAgain = keepSignatures(again, after, removals);
    await keptAgain.refresh();
    expect(again.ids()).toEqual(['b']);
    expect(keptIds(after)).toEqual(['b']);
    // Read back without it: the note is no longer needed.
    await keptAgain.refresh();
    expect(removals.list()).toEqual([]);
  });

  it('removed in one window, it goes from another even before the store has written it', async () => {
    const store = disk(toStored([drawn('a'), drawn('b')]));
    const removals = memoryRemovals();
    const here = plugin();
    const there = plugin();
    const keptHere = keepSignatures(here, store, removals);
    const keptThere = keepSignatures(there, store, removals);
    await keptHere.refresh();
    await keptThere.refresh();
    here.removeEntry('a');
    keptHere.stop(); // its write never reaches the store
    await keptThere.refresh();
    expect(there.ids()).toEqual(['b']);
    expect(keptIds(store)).toEqual(['b']);
  });

  it('removed just before the page reloads, before the store had written it, it is not offered again', async () => {
    const store = disk(toStored([drawn('a'), drawn('b')]));
    const removals = memoryRemovals();
    const viewer = plugin();
    const kept = keepSignatures(viewer, store, removals);
    await kept.refresh();
    // The page goes away before the write lands: the store never hears of it.
    store.save = () => new Promise<void>(() => undefined);
    viewer.removeEntry('a');
    kept.stop();

    const after = disk(store.kept);
    const again = plugin();
    await keepSignatures(again, after, removals).refresh();
    expect(again.ids()).toEqual(['b']);
    expect(keptIds(after)).toEqual(['b']);
  });
});

describe('the desktop: the host first, the webview behind it', () => {
  it('a host that refuses (the credential store is locked) still remembers, in the webview', async () => {
    const host: SignatureStore = { load: () => Promise.reject(new Error('E_KEYCHAIN')), save: () => Promise.reject(new Error('E_KEYCHAIN')) };
    const webview = disk();
    const store = withFallback(host, webview);
    await store.save(toStored([drawn('a')]));
    expect(fromStored(await store.load()).map((entry) => entry.id)).toEqual(['a']);
  });

  it('what was only in the webview moves to the host at the next save', async () => {
    const host = disk();
    const webview = disk(toStored([drawn('old')]));
    const store = withFallback(host, webview);
    const viewer = plugin();
    const kept = keepSignatures(viewer, store);
    await kept.refresh();
    expect(viewer.ids()).toEqual(['old']);
    viewer.loadEntries([drawn('new')]);
    await kept.refresh();
    expect(fromStored(host.kept).map((entry) => entry.id)).toEqual(['old', 'new']);
    expect(webview.kept).toBeNull();
  });
});

/**
 * The sweep of 2026-12-21: a store that could not be read was taken for
 * "no signatures", and the next one drawn was saved as the whole list.
 */
describe('a store that cannot be read is not an empty one', () => {
  beforeEach(() => {
    clearFailures();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  /** A store holding `a` that refuses to be read while `locked`. */
  function lockable() {
    const inner = disk(toStored([drawn('a')]));
    const self = {
      locked: true,
      inner,
      load: () => (self.locked ? Promise.reject(new Error('E_KEYCHAIN: locked')) : inner.load()),
      save: (stored: StoredSignatures) => inner.save(stored),
    };
    return self;
  }

  it('it is said, nothing is written over it, and it is back when the store answers', async () => {
    vi.useFakeTimers();
    try {
      const store = lockable();
      const viewer = plugin();
      const kept = keepSignatures(viewer, store);
      const first = kept.refresh();
      await vi.runAllTimersAsync();
      await first;
      expect(viewer.ids()).toEqual([]);
      expect(currentFailures().map((one) => one.kind)).toEqual(['signaturesRead']);
      // A signature drawn now is not written as the whole list.
      viewer.loadEntries([drawn('new')]);
      const second = kept.refresh();
      await vi.runAllTimersAsync();
      await second;
      expect(store.inner.saves).toBe(0);
      expect(fromStored(store.inner.kept).map((entry) => entry.id)).toEqual(['a']);
      expect(currentFailures().map((one) => one.kind)).toContain('signaturesSave');
      // The store answers again ("Try again"): both are there, and kept.
      store.locked = false;
      currentFailures().find((one) => one.kind === 'signaturesRead')?.retry?.();
      await vi.runAllTimersAsync();
      await kept.refresh();
      expect(viewer.ids().sort()).toEqual(['a', 'new']);
      expect(fromStored(store.inner.kept).map((entry) => entry.id).sort()).toEqual(['a', 'new']);
      expect(currentFailures().map((one) => one.kind)).not.toContain('signaturesRead');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a save that fails is said, not dropped', async () => {
    const store: SignatureStore = { load: async () => null, save: () => Promise.reject(new Error('E_IO: disk full')) };
    const viewer = plugin();
    const kept = keepSignatures(viewer, store);
    await kept.refresh();
    viewer.loadEntries([drawn('a')]);
    await kept.refresh();
    expect(currentFailures().map((one) => one.kind)).toEqual(['signaturesSave']);
  });

  it('the desktop: a host that refuses and a webview with nothing is "could not read", not "none"', async () => {
    const host: SignatureStore = { load: () => Promise.reject(new Error('E_SIGNATURES_DAMAGED')), save: () => Promise.reject(new Error('E_KEYCHAIN')) };
    await expect(withFallback(host, disk()).load()).rejects.toThrow('E_SIGNATURES_DAMAGED');
    // With some in the webview, those answer.
    const behind = withFallback(host, disk(toStored([drawn('w')])));
    expect(fromStored(await behind.load()).map((entry) => entry.id)).toEqual(['w']);
  });
});
