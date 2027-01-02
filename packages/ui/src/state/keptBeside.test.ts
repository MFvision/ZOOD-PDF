import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The page's storage, and the host as `kept_page.rs` answers: what it was given, by key. */
function memory(start: Record<string, string> = {}) {
  const map = new Map(Object.entries(start));
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    },
  };
}

interface Entry {
  key: string;
  at: number;
  value: string | null;
}

/** ZOOD started: a fresh page over this storage, with what the host kept (none: a browser). */
async function started(storage: unknown, kept: Entry[] | undefined, host = true) {
  vi.resetModules();
  const given: Entry[] = [];
  let calls = 0;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { __zoodKept: kept });
  vi.stubGlobal('__TAURI_INTERNALS__', {
    // Without `invoke` it is no host: a browser.
    invoke: host
      ? (command: string, args: { entries: Entry[] }) => {
          if (command !== 'page_keep') return Promise.reject(new Error(`unknown ${command}`));
          calls += 1;
          given.push(...args.entries);
          return Promise.resolve(null);
        }
      : undefined,
  });
  const preferences = await import('./preferences');
  return { ...preferences, given, calls: () => calls };
}

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what the page stores is with the host at once (L178)', () => {
  it('a setting changed just before ZOOD was ended by force is there at the next start', async () => {
    const before = memory({ 'warraq.preferences': '{"theme":"light"}' });
    // The storage as the disk has it: the change is not in it.
    const disk = memory(Object.fromEntries(before.map));
    const first = await started(before.storage, []);
    first.writePreferences({ theme: 'dark' });
    vi.advanceTimersByTime(100);
    expect(first.given).toHaveLength(1);

    const next = await started(disk.storage, first.given);
    expect(next.readPreferences().theme).toBe('dark');
  });

  it('nothing older comes over what the storage has', async () => {
    const before = memory();
    const first = await started(before.storage, []);
    first.writeJson('warraq.settings', { icons: 'plain' });
    vi.advanceTimersByTime(100);
    const old = [...first.given];
    // The next one reached the disk with the storage, and the host was ended before it had it.
    first.writeJson('warraq.settings', { icons: 'color' });
    const next = await started(before.storage, old);
    expect(next.readJson('warraq.settings', {})).toEqual({ icons: 'color' });
  });

  it('the number grows when the clock is set back, so the later choice is the one put back', async () => {
    const before = memory();
    const disk = memory();
    const first = await started(before.storage, []);
    first.writeJson('warraq.settings', { icons: 'plain' });
    vi.setSystemTime(5_000);
    first.writeJson('warraq.settings', { icons: 'color' });
    vi.advanceTimersByTime(100);
    expect(first.given.map((one) => one.at)).toEqual([1_000_001]);
    const next = await started(disk.storage, first.given);
    expect(next.readJson('warraq.settings', {})).toEqual({ icons: 'color' });
    // And what is stored from then on is newer than what was put back.
    next.writeJson('warraq.settings', { icons: 'plain' });
    vi.advanceTimersByTime(100);
    expect(next.given[0]?.at).toBe(1_000_002);
  });

  it('a file opened (three things stored) is one call, and pictures are left to the storage', async () => {
    const first = await started(memory().storage, []);
    first.writeJson('warraq.recent', ['a.pdf']);
    first.writeJson('warraq.recentDates', { 'a.pdf': 1 });
    first.writeJson('warraq.recentThumbs', { 'a.pdf': 'x'.repeat(70_000) });
    vi.advanceTimersByTime(100);
    expect(first.calls()).toBe(1);
    expect(first.given.map((one) => [one.key, one.value === null])).toEqual([
      ['warraq.recent', false],
      ['warraq.recentDates', false],
      ['warraq.recentThumbs', true],
    ]);
  });

  it('a damaged or foreign copy puts nothing in the storage', async () => {
    const here = memory({ 'warraq.recent': '["a.pdf"]' });
    await started(here.storage, [null, 7, { key: 'other', at: 9, value: 'x' }, { key: 'warraq.recent', at: 'now', value: '[]' }, { key: 'warraq.recent', at: -1, value: '[]' }] as unknown as Entry[]);
    expect(Object.fromEntries(here.map)).toEqual({ 'warraq.recent': '["a.pdf"]' });
  });

  it('a browser keeps to its own storage, and a sign-in is never handed over', async () => {
    const browser = await started(memory().storage, undefined, false);
    browser.writeJson('warraq.settings', {});
    const first = await started(memory().storage, []);
    first.writeJson('warraq.cloud.session.google', { refreshToken: 'secret' });
    vi.advanceTimersByTime(100);
    expect([browser.calls(), first.calls()]).toEqual([0, 0]);
  });
});
