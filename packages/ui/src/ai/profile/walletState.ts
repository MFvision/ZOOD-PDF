import { useEffect, useSyncExternalStore } from 'react';
import { clearFailure, onlyLogged, orReport, quietly, reportFailure } from '../../core/failures';
import { currentWindowLabel, isTauriHost, onHostEvent } from '../../core/host-tauri';
import { reportTyping } from '../../updates/unsaved';
import { forgotten, mergeWallets, same } from './mergeWallet';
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
/** What the store had when it was last read or written here: `current` may be ahead of it, with a change on its way. */
let held: Wallet | null = null;
/** The interface's word for "Me": what the first profile is called before the person names it, and again once it is forgotten. */
let me = '';
const firstNameFor = (wallet: Wallet): string => me || (wallet.profiles[0]?.name ?? '');
const listeners = new Set<() => void>();

/** `back`: a change that could not be kept is taken back here; what is typed is not. */
function publish(next: Wallet | null, failed = false, back = false) {
  // The card being typed follows what is kept meanwhile: a fact told to the
  // chat, another window's change. Saved as it was, it would take them out.
  if (typed && !back && current && next && current !== next) typed = mergeWallets(current, next, typed);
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
  followOthers();
  me = firstName;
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
        held = wallet;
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

/** One write at a time, in the order they were asked for: two at once could end with the older one kept. */
let writes: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const done = writes.then(work);
  writes = done.catch(onlyLogged('keeping My details: said where it was asked for'));
  return done;
}

/**
 * Shows `next` everywhere at once (a switch moves when pressed) and saves it
 * encrypted; back as it was if it cannot be. Refused, with nothing written,
 * while the stored details have not been read: `next` was then not made
 * from them, and saving it would replace them.
 *
 * What another window has saved since is kept too (`mergeWallets`).
 *
 * `wanted` throws when the person has taken it back. It is asked once more
 * right before the write: what is stored is read first, and Esc pressed in
 * Ask ZOOD during that read was still followed by the save.
 */
export async function saveWallet(next: Wallet, wanted?: () => void): Promise<void> {
  if (current === null) {
    // Not read yet, or the read failed: read first. A failure rejects here
    // (and is said by `loadWallet`); the store is not touched.
    await loadWallet(firstNameFor(next));
    // Readable after all, and not empty: `next` was made without them (on
    // the empty card of a read that failed), so it is not written over
    // them. They show now, and the change can be made again on top of them
    // (as 0.4.45 shipped it).
    if (foundKept) throw new Error(`${UNREADABLE}: the stored details can be read again; nothing was replaced`);
  }
  const before = current;
  publish(next);
  await inTurn(async () => {
    try {
      const raw = before && (await profileStore().load());
      // Kept when last seen here, and nothing there now: Forget was pressed in
      // another window, whose word of it did not arrive. Only what is new is
      // kept; written whole, this window's copy brought back what was forgotten (L206).
      const there = raw ? readWallet(raw, firstNameFor(next)) : before && foundKept ? forgotten(before, next, firstNameFor(next)) : null;
      const kept = before && there ? mergeWallets(before, there, next) : next;
      wanted?.();
      await profileStore().save(kept);
      foundKept = true;
      held = kept;
      // Changed here again meanwhile: that change is on its way too, and stays.
      publish(current === next || current === null ? kept : mergeWallets(next, kept, current));
      if (!isTauriHost()) tellOthers();
    } catch (error) {
      if (current === next) publish(before, false, true);
      throw error;
    }
  });
}

/* ---- The other windows --------------------------------------------------- */

/** The host's word that a window has changed what is kept; its label comes with it (`profile.rs`). */
const KEPT_EVENT = 'warraq://details-kept';
let channel: BroadcastChannel | null = null;
let listening = false;

function tellOthers(): void {
  channel?.postMessage('kept');
}

/**
 * Another window has saved: read again. Each held the details as it first read
 * them, so details typed in Settings after Ask ZOOD had been used once were
 * not known to Ask ZOOD until the app was started again (2027-01-02).
 */
function followOthers(): void {
  if (listening) return;
  listening = true;
  const again = () => {
    void inTurn(async () => {
      if (current === null) return;
      const raw = await profileStore().load();
      const kept = readWallet(raw, firstNameFor(current));
      foundKept = raw !== null && raw !== undefined;
      if (!foundKept) changeTakenOut(() => []);
      // Measured from what was kept, not from what is shown: a change made here whose
      // own turn is still to come was taken off the screen by this (2027-01-02).
      const before = held;
      held = kept;
      if (current !== null) publish(before === null || current === before ? kept : mergeWallets(before, kept, current));
    }).catch(onlyLogged('reading My details again after another window saved them'));
  };
  if (isTauriHost()) onHostEvent<string>(KEPT_EVENT, (from) => from !== currentWindowLabel() && again());
  else if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel('zood-details');
    channel.onmessage = again;
  }
}

/* ---- What is being typed ------------------------------------------------- */

/**
 * The card as it is being typed (Settings › My details), until Save is
 * pressed or its page is left. It is kept as it is typed, a moment after the
 * last letter: before, details typed without pressing Save were lost without a
 * word, and the person's forms did not know them the next time (2027-01-01).
 */
let typed: Wallet | null = null;
/** What is typed that the store does not have yet. */
let unkept = false;
let soon: ReturnType<typeof setTimeout> | undefined;
/** The computer's own store takes some tens of milliseconds a time: not at every letter. A browser's is at once. */
const PAUSE_MS = { keychain: 300, browser: 0, memory: 0 } as const;

function setUnkept(now: boolean): void {
  if (unkept === now) return;
  unkept = now;
  // The host asks this window before it closes or ends ZOOD, also with no document open (`quit.rs`).
  reportTyping(now);
  if (isTauriHost()) return;
  if (now) window.addEventListener('beforeunload', hold);
  else window.removeEventListener('beforeunload', hold);
}

/** A browser asks before it goes away over details not kept yet: in the moment that takes they are. */
function hold(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/** The card as it is typed now; null when it is given up. */
export function typeWallet(next: Wallet | null): void {
  clearTimeout(soon);
  typed = next;
  setUnkept(next !== null);
  for (const listener of listeners) listener();
  if (next) soon = setTimeout(() => void keepTyped(), PAUSE_MS[profileStore().where()]);
}

/** Keeps what is typed; true once the store has it. One that fails is said, and stays on the card. */
async function keepTyped(): Promise<boolean> {
  clearTimeout(soon);
  const now = typed;
  if (!now || !unkept) {
    // Nothing typed since: what was is perhaps still being written.
    await writes;
    return !unkept;
  }
  const kept = await orReport('detailsSave', () => saveWallet(now).then(() => true));
  if (kept && same(typed, current)) setUnkept(false);
  // Typed on while it was being written: that is kept in its own turn.
  return kept === true && (!unkept || keepTyped());
}

/**
 * Keeps what is typed at once: as its page is left, and as a window closes or
 * the app quits (`unsavedNow` in AppContext). False when it could not be: it
 * is then still on the card when the person comes back to it.
 */
export function keepTypedWallet(): Promise<boolean> {
  return keepTyped();
}

/** The card's page is left: what is typed is kept, and the card then shows what is kept. */
export async function leaveTypedWallet(): Promise<void> {
  if (await keepTyped()) typeWallet(null);
}

/** Whether something typed is in no store: the host is then not told "nothing unsaved". */
export function typedUnkept(): boolean {
  return unkept;
}

export function useTypedWallet(): Wallet | null {
  return useSyncExternalStore(subscribe, readTyped, readTyped);
}

/* ---- What was taken out --------------------------------------------------- */

/** Something the person took out of My details, and how it goes back where it was. */
export interface TakenOut {
  where: 'profiles' | 'addresses' | 'banks' | 'custom';
  /** The profile it was, or was part of. */
  profile: string;
  name: string;
  back: (wallet: Wallet) => Wallet;
}

/** More than a person takes out at one sitting; each holds what was taken out. */
const MAX_TAKEN_OUT = 50;

/**
 * Everything taken out since ZOOD was opened, the newest last. Only the last
 * one could be put back, and only until the page was left: an address and then
 * a bank account taken out, and the address was gone for good (2027-01-02).
 * Kept here and never stored: what was taken out is in no file.
 */
let takenOut: readonly TakenOut[] = [];

export function changeTakenOut(change: (list: readonly TakenOut[]) => readonly TakenOut[]): void {
  takenOut = change(takenOut).slice(-MAX_TAKEN_OUT);
  for (const listener of listeners) listener();
}

export function useTakenOut(): readonly TakenOut[] {
  return useSyncExternalStore(subscribe, readTakenOut, readTakenOut);
}

/**
 * Takes everything out: every profile, the Memory and what it learnt of
 * labels. The person's own way out when the stored details can never be
 * read again: it works without reading them.
 */
export async function forgetWallet(firstName: string): Promise<void> {
  me = firstName;
  typeWallet(null);
  await inTurn(() => profileStore().clear());
  foundKept = false;
  // Forgotten is forgotten: nothing of it waits behind an Undo.
  changeTakenOut(() => []);
  held = readWallet(null, firstName);
  publish(held);
  if (!isTauriHost()) tellOthers();
  clearFailure('detailsRead');
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => current;
const readTrouble = () => unreadable;
const readTyped = () => typed;
const readTakenOut = () => takenOut;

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
  typeWallet(null);
  writes = Promise.resolve();
  takenOut = [];
  held = null;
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
