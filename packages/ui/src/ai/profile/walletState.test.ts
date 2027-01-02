import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures, currentFailures } from '../../core/failures';
import { addFact, readWallet } from './wallet';
import type { Wallet } from './wallet';

/**
 * D2 of the sweep of 2026-12-21: a failed read of My details was taken for
 * "nothing saved" (`.load().catch(() => null)`), shown as empty details with
 * no message, and the next save replaced what was stored. Each test here
 * fails on that code.
 */

const host = vi.hoisted(() => ({
  /** What the credential store holds, as the host's JSON. */
  stored: null as string | null,
  /** Reads that fail before one works; Infinity: every read fails. */
  failReads: 0,
  sets: [] as string[],
  gets: 0,
  /** Writes are refused, as by a full disk or a locked keychain. */
  refuses: false,
  /** What the page told the host of details being typed. */
  typing: [] as boolean[],
  /** Another window saved: its label. */
  keptElsewhere: (_from: string) => undefined as void,
}));

vi.mock('../../core/host-tauri', () => ({
  isTauriHost: () => true,
  currentWindowLabel: () => 'main',
  onHostEvent: (event: string, handle: (payload: string) => void) => {
    if (event === 'warraq://details-kept') host.keptElsewhere = handle;
    return () => undefined;
  },
  invokeHost: vi.fn(async (command: string, args?: { json?: string; typing?: boolean }) => {
    if (command === 'typing_report') {
      host.typing.push(args?.typing === true);
      return null;
    }
    if (command === 'profile_get') {
      host.gets += 1;
      if (host.failReads > 0) {
        host.failReads -= 1;
        throw new Error('E_KEYCHAIN: the keychain is locked');
      }
      return host.stored;
    }
    if (command === 'profile_set') {
      if (host.refuses) throw new Error('E_KEYCHAIN: refused');
      host.sets.push(args?.json ?? '');
      host.stored = args?.json ?? null;
      return null;
    }
    if (command === 'profile_delete') {
      host.stored = null;
      return null;
    }
    throw new Error(`unexpected ${command}`);
  }),
}));

const { forgetWallet, keepTypedWallet, leaveTypedWallet, loadWallet, saveWallet, resetWalletForTests, typeWallet, typedUnkept, UNREADABLE } = await import('./walletState');

const EMPTY = readWallet(null, 'Me');
const KEPT = JSON.stringify({
  ...EMPTY,
  profiles: [{ ...EMPTY.profiles[0]!, details: { ...EMPTY.profiles[0]!.details, nameEn: 'Sample Person', phone: '0500000000' } }],
});

beforeEach(() => {
  vi.useFakeTimers();
  host.stored = KEPT;
  host.failReads = 0;
  host.sets = [];
  host.gets = 0;
  host.refuses = false;
  resetWalletForTests();
  host.typing = [];
  clearFailures();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Runs `work` to its end, letting the quiet retries' waits pass. */
async function settle<T>(work: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const outcome = work.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  return outcome;
}

describe('My details: unreadable is not empty', () => {
  it('reads what is stored', async () => {
    const { value } = await settle(loadWallet('Me'));
    expect(value?.profiles[0]?.details.nameEn).toBe('Sample Person');
    expect(currentFailures()).toEqual([]);
  });

  it('a read that fails once is tried again quietly, with no message', async () => {
    host.failReads = 1;
    const { value } = await settle(loadWallet('Me'));
    expect(value?.profiles[0]?.details.phone).toBe('0500000000');
    expect(host.gets).toBe(2);
    expect(currentFailures()).toEqual([]);
  });

  it('a read that keeps failing is said, and is not an empty Wallet', async () => {
    host.failReads = Infinity;
    const { value, error } = await settle(loadWallet('Me'));
    expect(value).toBeUndefined();
    expect(String(error)).toContain(UNREADABLE);
    expect(currentFailures().map((one) => one.key)).toEqual(['failure.detailsRead']);
  });

  it('nothing is saved over details that could not be read', async () => {
    host.failReads = Infinity;
    await settle(loadWallet('Me'));
    // What the old code did next: an empty Wallet with one new note, saved.
    const emptyPlusNote = addFact(readWallet(null, 'Me'), 'my office is on the third floor', 'chat');
    const { error } = await settle(saveWallet(emptyPlusNote));
    expect(String(error)).toContain(UNREADABLE);
    expect(host.sets).toEqual([]);
    expect(host.stored).toBe(KEPT);
  });

  it('a save made while unread does not replace details that turn out to be readable', async () => {
    host.failReads = Infinity;
    await settle(loadWallet('Me'));
    host.failReads = 0;
    // Made on the empty card of the failed read, saved the moment the store answers again.
    const emptyPlusNote = addFact(readWallet(null, 'Me'), 'my office is on the third floor', 'chat');
    const { error } = await settle(saveWallet(emptyPlusNote));
    expect(String(error)).toContain(UNREADABLE);
    expect(host.sets).toEqual([]);
    expect(host.stored).toBe(KEPT);
    // What is stored is what shows now.
    const { value } = await settle(loadWallet('Me'));
    expect(value?.profiles[0]?.details.nameEn).toBe('Sample Person');
  });

  it('once the store answers again, the stored details are back and saving works', async () => {
    host.failReads = Infinity;
    await settle(loadWallet('Me'));
    host.failReads = 0;
    // The notice's "Try again".
    currentFailures()[0]?.retry?.();
    await vi.runAllTimersAsync();
    const { value } = await settle(loadWallet('Me'));
    expect(value?.profiles[0]?.details.nameEn).toBe('Sample Person');
    expect(currentFailures()).toEqual([]);
    await settle(saveWallet(addFact(value!, 'a note', 'chat')));
    expect(host.sets).toHaveLength(1);
    expect(JSON.parse(host.sets[0]!).profiles[0].details.nameEn).toBe('Sample Person');
  });

  it('stored details that are not a Wallet at all are damaged, not empty', async () => {
    host.stored = '{"half":';
    const { error } = await settle(loadWallet('Me'));
    expect(String(error)).toContain(UNREADABLE);
    const { error: refused } = await settle(saveWallet(readWallet(null, 'Me')));
    expect(String(refused)).toContain(UNREADABLE);
    expect(host.stored).toBe('{"half":');
  });

  it('details kept by a newer version of the app are not read as an old, empty card', async () => {
    host.stored = JSON.stringify({ v: 3, people: [{ name: 'Sample Person' }] });
    const { error } = await settle(loadWallet('Me'));
    expect(String(error)).toContain(UNREADABLE);
    expect(host.sets).toEqual([]);
  });

  it('forgetting everything is the way out, and works without a read', async () => {
    host.failReads = Infinity;
    await settle(loadWallet('Me'));
    await settle(forgetWallet('Me'));
    expect(host.stored).toBeNull();
    expect(currentFailures()).toEqual([]);
    host.failReads = 0;
    await settle(saveWallet(addFact(readWallet(null, 'Me'), 'a note', 'chat')));
    expect(host.sets).toHaveLength(1);
  });

  it('nothing stored yet is an empty Wallet, and the first save is kept', async () => {
    host.stored = null;
    const { value } = await settle(loadWallet('Me'));
    expect(value?.profiles).toHaveLength(1);
    await settle(saveWallet(value!));
    expect(host.sets).toHaveLength(1);
  });
});

describe('My details are kept as they are typed (L162)', () => {
  const name = (wallet: Wallet, nameEn: string): Wallet => ({ ...wallet, profiles: wallet.profiles.map((one) => ({ ...one, details: { ...one.details, nameEn } })) });
  const kept = () => readWallet(JSON.parse(host.stored ?? 'null'), 'Me');

  it('a moment after the last letter, once for a word typed in one go', async () => {
    const wallet = await loadWallet('Me');
    for (const text of ['S', 'Sa', 'Sal']) typeWallet(name(wallet, text));
    expect(host.typing).toEqual([true]);
    await vi.runAllTimersAsync();
    expect(host.sets).toHaveLength(1);
    expect(kept().profiles[0]?.details.nameEn).toBe('Sal');
    expect(typedUnkept()).toBe(false);
    expect(host.typing).toEqual([true, false]);
  });

  it('at once when ZOOD quits, without waiting for that moment', async () => {
    typeWallet(name(await loadWallet('Me'), 'Salem'));
    expect(await keepTypedWallet()).toBe(true);
    expect(kept().profiles[0]?.details.nameEn).toBe('Salem');
  });

  it('refused by the store: said, never told as kept, and still on the card to be kept later', async () => {
    typeWallet(name(await loadWallet('Me'), 'Salem'));
    host.refuses = true;
    expect(await keepTypedWallet()).toBe(false);
    expect(typedUnkept()).toBe(true);
    expect(currentFailures().map((one) => one.kind)).toContain('detailsSave');
    await leaveTypedWallet();
    host.refuses = false;
    expect(await keepTypedWallet()).toBe(true);
    expect(kept().profiles[0]?.details.nameEn).toBe('Salem');
  });

  it('typed and then forgotten: nothing comes back', async () => {
    typeWallet(name(await loadWallet('Me'), 'Salem'));
    await forgetWallet('Me');
    await vi.runAllTimersAsync();
    expect(host.stored).toBeNull();
  });

  it('a fact saved by another window while a name is typed here: both are kept, and this window knows the fact', async () => {
    const wallet = await loadWallet('Me');
    typeWallet(name(wallet, 'Salem'));
    host.stored = JSON.stringify(addFact(wallet, 'Likes tea', 'chat'));
    host.keptElsewhere('ask');
    await vi.runAllTimersAsync();
    expect(kept().profiles[0]?.details.nameEn).toBe('Salem');
    expect(kept().memory.map((one) => one.text)).toEqual(['Likes tea']);
    expect((await loadWallet('Me')).memory).toHaveLength(1);
  });

  it('a change taken back while what is stored is being read is not written, and is not shown', async () => {
    host.stored = KEPT;
    const wallet = await loadWallet('Me');
    const reads = host.gets;
    const saving = saveWallet(name(wallet, 'Salem'), () => {
      if (host.gets > reads) throw new Error('taken back');
    });
    await expect(saving).rejects.toThrow('taken back');
    expect(host.sets).toEqual([]);
    expect((await loadWallet('Me')).profiles[0]!.details.nameEn).toBe('Sample Person');
  });

  it('forgotten in another window, unheard of here: the next thing kept brings nothing back (L206)', async () => {
    const wallet = await loadWallet('Me');
    await saveWallet(name(wallet, 'Salem'));
    host.stored = null;
    const known = await loadWallet('Me');
    await saveWallet({ ...known, memory: addFact(known, 'Likes tea', 'chat').memory });
    expect(kept().profiles).toHaveLength(1);
    expect(kept().profiles[0]?.details.nameEn).toBe('');
    expect(kept().memory.map((one) => one.text)).toEqual(['Likes tea']);
  });

  it('another window\'s change not heard of is kept all the same', async () => {
    const wallet = await loadWallet('Me');
    host.stored = JSON.stringify(addFact(wallet, 'Likes tea', 'chat'));
    await saveWallet(name(wallet, 'Salem'));
    expect(kept().memory).toHaveLength(1);
    expect(kept().profiles[0]?.details.nameEn).toBe('Salem');
  });

  it('forgotten in another window, heard of here or not: the first profile\'s own name is forgotten too (L242)', async () => {
    for (const heard of [true, false]) {
      const wallet = await loadWallet('Me');
      await saveWallet({ ...wallet, profiles: wallet.profiles.map((one) => ({ ...one, name: 'Salem' })) });
      host.stored = null;
      if (heard) host.keptElsewhere('ask');
      await vi.runAllTimersAsync();
      const known = await loadWallet('Me');
      await saveWallet({ ...known, memory: addFact(known, 'Likes tea', 'chat').memory });
      expect(kept().profiles.map((one) => one.name), `heard: ${heard}`).toEqual(['Me']);
      resetWalletForTests();
    }
  });

  it('another window\'s word that comes between two changes made here takes neither off the screen', async () => {
    const wallet = await loadWallet('Me');
    const first = saveWallet(addFact(wallet, 'Likes tea', 'typed'));
    host.keptElsewhere('ask');
    const second = saveWallet(name(await loadWallet('Me'), 'Salem'));
    await Promise.all([first, second]);
    await vi.runAllTimersAsync();
    const shown = await loadWallet('Me');
    for (const one of [shown, kept()]) {
      expect(one.profiles[0]?.details.nameEn).toBe('Salem');
      expect(one.memory.map((fact) => fact.text)).toEqual(['Likes tea']);
    }
  });
});
