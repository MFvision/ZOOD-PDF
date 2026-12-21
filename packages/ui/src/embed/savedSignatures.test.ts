import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures, currentFailures } from '../core/failures';
import { MAX_SIGNATURES, fromStored, keepSignatures, toStored, withFallback } from './savedSignatures';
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
