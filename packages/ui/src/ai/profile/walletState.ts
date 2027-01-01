import { useEffect, useSyncExternalStore } from 'react';
import { clearFailure, orReport, quietly, reportFailure } from '../../core/failures';
import { profileStore } from './store';
import { aboutMe } from './learn';
import { memoryText, readWallet } from './wallet';
import type { Wallet } from './wallet';

/**
 * The Wallet, loaded once and shared: Settings edits it, Fill & sign and the
 * AI read it, and each sees a change the moment it is saved. `null` until it
 * has been read, and while it cannot be (`unreadable`). The first profile's
 * name, before the person renames it, is the interface's word for "Me".
 *
 * "Could not be read" is never "nothing saved" (the sweep of 2026-12-21,
 * D2): a credential store that refused once (a locked keychain, a damaged
 * entry) used to give empty details with no message, and the next thing
 * typed or learnt was saved over three months of them. Now a failed read
 * leaves the Wallet unread, is said (`failure.detailsRead`), is tried
 * again, and `saveWallet` refuses to write until a read has succeeded.
 */
let current: Wallet | null = null;
let loading: Promise<Wallet> | null = null;
/** The last read failed: the stored details are there (or may be) and are not known here. */
let unreadable = false;
/** Whether the last read found details kept in the store, rather than nothing saved yet. */
let foundKept = false;
const listeners = new Set<() => void>();

function publish(next: Wallet | null, failed = false) {
  current = next;
  unreadable = failed;
  for (const listener of listeners) listener();
}

/** Thrown by `loadWallet` and `saveWallet` while the stored details cannot be read. */
export const UNREADABLE = 'E_PROFILE_UNREADABLE';

/**
 * The Wallet, read once. Rejects when the store cannot be read, after
 * trying again quietly; nothing is published as the Wallet then, and the
 * next call reads again.
 */
export function loadWallet(firstName: string): Promise<Wallet> {
  if (current) return Promise.resolve(current);
  loading ??= quietly(() => profileStore().load())
    .then((raw) => {
      // Kept by a newer version of the app: read as the earliest card it
      // would come out empty, and the next save would replace it.
      const v = raw !== null && typeof raw === 'object' ? (raw as { v?: unknown }).v : undefined;
      if (typeof v === 'number' && v > 2) throw new Error('E_PROFILE_DAMAGED: kept by a newer version');
      return raw;
    })
    .then(
      (raw) => {
        const wallet = readWallet(raw, firstName);
        foundKept = raw !== null && raw !== undefined;
        publish(wallet);
        clearFailure('detailsRead');
        return wallet;
      },
      (error: unknown) => {
        publish(null, true);
        reportFailure('detailsRead', error, { retry: () => void loadWallet(firstName).catch(() => undefined) });
        throw new Error(`${UNREADABLE}: ${error instanceof Error ? error.message : String(error)}`);
      },
    )
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * Shows `next` everywhere at once (a switch moves when pressed) and saves it
 * encrypted; back as it was if it cannot be. Refused, with nothing written,
 * while the stored details have not been read: `next` was then not made
 * from them, and saving it would replace them.
 */
export async function saveWallet(next: Wallet): Promise<void> {
  if (current === null) {
    // Not read yet, or the read failed: read first. A failure rejects here
    // (and is said by `loadWallet`); the store is not touched.
    await loadWallet(next.profiles[0]?.name ?? '');
    // Readable after all, and not empty: `next` was made without them (on
    // the empty card of a read that failed), so it is not written over
    // them. They show now, and the change can be made again on top of them
    // (as 0.4.45 shipped it).
    if (foundKept) throw new Error(`${UNREADABLE}: the stored details can be read again; nothing was replaced`);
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

/** What is typed in the card and not saved yet. */
let typed: Wallet | null = null;

export function typingWallet(draft: Wallet | null): void {
  typed = draft;
}

/**
 * Keeps what is typed and not saved yet: as its page is left, and as the app
 * quits (`unsavedNow` in AppContext). It was lost without a word, and the
 * person's forms did not know them the next time (2027-01-01). A save that
 * fails is said.
 */
export async function keepTypedWallet(): Promise<void> {
  const left = typed;
  typed = null;
  if (left) await orReport('detailsSave', () => saveWallet(left));
}

/**
 * Takes everything out: every profile, the Memory and what it learnt of
 * labels. The person's own way out when the stored details can never be
 * read again: it works without reading them.
 */
export async function forgetWallet(firstName: string): Promise<void> {
  await profileStore().clear();
  publish(readWallet(null, firstName));
  clearFailure('detailsRead');
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => current;
const readTrouble = () => unreadable;

export function useWallet(firstName: string): Wallet | null {
  const wallet = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    // A failed read is said by `loadWallet`; the Wallet stays `null`.
    void loadWallet(firstName).catch(() => undefined);
  }, [firstName]);
  return wallet;
}

/** Whether the stored details could not be read (they are not shown as empty). */
export function useWalletUnreadable(): boolean {
  return useSyncExternalStore(subscribe, readTrouble, readTrouble);
}

/** For tests: as at a fresh start. */
export function resetWalletForTests(): void {
  loading = null;
  publish(null);
}

/** At most this many characters of the Memory go with a question. */
const MEMORY_ROOM = 2000;

/** The Memory as the chat gives it to a model, or '' when it may not. */
export async function memoryFor(provider: 'device' | 'local' | 'claude'): Promise<string> {
  // Read without being kept: the chat has no name for a first profile to give.
  // A read that fails gives the model no Memory for this question; nothing is
  // written from here, and the failure is said where the details are used.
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
