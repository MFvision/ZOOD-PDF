import { useEffect, useSyncExternalStore } from 'react';
import { profileStore } from './store';
import { aboutMe } from './learn';
import { memoryText, readWallet } from './wallet';
import type { Wallet } from './wallet';

/**
 * The Wallet, loaded once and shared: Settings edits it, Fill & sign and the
 * AI read it, and each sees a change the moment it is saved. `null` until it
 * has been read (or when it could not be). The first profile's name, before
 * the person renames it, is the interface's word for "Me".
 */
let current: Wallet | null = null;
let loading: Promise<Wallet> | null = null;
/**
 * The saved details exist but could not be read (a locked keychain, a damaged
 * entry). Until they can be, nothing is saved over them: an empty card shown
 * as "no details" and saved on the next entry wiped three months of them
 * (sweep D2, 2026-12-21).
 */
let unreadable = false;
const listeners = new Set<() => void>();

function publish(next: Wallet | null) {
  current = next;
  for (const listener of listeners) listener();
}

/** Thrown by `saveWallet` while the saved details cannot be read. */
export const WALLET_UNREADABLE = 'E_WALLET_UNREADABLE';

export function loadWallet(firstName: string): Promise<Wallet> {
  // Details that could not be read are tried again each time they are asked for.
  if (current && !unreadable) return Promise.resolve(current);
  loading ??= profileStore()
    .load()
    .then(
      (raw) => {
        unreadable = false;
        return raw;
      },
      () => {
        unreadable = true;
        return null;
      },
    )
    .then((raw) => {
      const wallet = readWallet(raw, firstName);
      publish(wallet);
      return wallet;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Whether the saved details could not be read when last asked for (see `unreadable`). */
export function walletUnreadable(): boolean {
  return unreadable;
}

/** Shows `next` everywhere at once (a switch moves when pressed) and saves it encrypted; back as it was if it cannot be. */
export async function saveWallet(next: Wallet): Promise<void> {
  if (unreadable) {
    // Perhaps readable now (the keychain was unlocked): then what is stored
    // shows, and this change, made on an empty card, is not written over it.
    let raw: unknown;
    try {
      raw = await profileStore().load();
    } catch {
      throw new Error(`${WALLET_UNREADABLE}: the saved details could not be read`);
    }
    unreadable = false;
    if (raw !== null && raw !== undefined) {
      publish(readWallet(raw, next.profiles[0]?.name ?? ''));
      throw new Error(`${WALLET_UNREADABLE}: the saved details can be read again; nothing was replaced`);
    }
  }
  const before = current;
  publish(next);
  try {
    await profileStore().save(next);
  } catch (error) {
    publish(before);
    throw error;
  }
}

/** Takes everything out: every profile, the Memory and what it learnt of labels. */
export async function forgetWallet(firstName: string): Promise<void> {
  await profileStore().clear();
  unreadable = false;
  publish(readWallet(null, firstName));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => current;

export function useWallet(firstName: string): Wallet | null {
  const wallet = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    void loadWallet(firstName);
  }, [firstName]);
  return wallet;
}

/** At most this many characters of the Memory go with a question. */
const MEMORY_ROOM = 2000;

/** The Memory as the chat gives it to a model, or '' when it may not. */
export async function memoryFor(provider: 'device' | 'local' | 'claude'): Promise<string> {
  // Read without being kept: the chat has no name for a first profile to give.
  const wallet = current ?? readWallet(await profileStore().load().catch(() => null), '');
  if (!wallet || (provider === 'claude' && !wallet.memoryToCloud)) return '';
  const notes = memoryText(wallet);
  // The newest notes first, within room a small model can spare.
  const text = notes.length <= MEMORY_ROOM ? notes : notes.slice(notes.length - MEMORY_ROOM).replace(/^[^\n]*\n/, '');
  // A model on this device or the person's own machine also reads who they are from My details — their
  // name, work and how to reach them, never an ID, a passport or a bank account — so three months of
  // filled forms are not lost on it. A model on another company's servers gets the notes only.
  const me = provider !== 'claude' && wallet.memoryOn && wallet.profiles[0] ? aboutMe(wallet.profiles[0]) : '';
  return [me, text].filter((part) => part !== '').join('\n');
}
