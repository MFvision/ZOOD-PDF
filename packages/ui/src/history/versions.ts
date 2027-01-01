import { onOtherWindows, runsOpen, tellOtherWindows, thisWindowIs } from '../core/windows';
import { keyValueStore } from '../state/idb';
import type { Entry } from '../state/idb';
import { getSettings } from '../state/settings';

/**
 * Two kinds of copies, both kept on this device only, in the app's own store
 * (never beside the person's file):
 *
 * - **Versions**: each time a file is saved, the bytes it had before, so an
 *   earlier save can be opened or put back (File › Versions). As many as
 *   Settings › History says (off, 5 or 20 a file); the oldest go first.
 * - **Recovery**: while a document has changes not yet saved, a copy of it as
 *   it stands, every minute or five (Settings › History › Autosave). Taken
 *   away when the file is saved or closed; still there after a crash, when
 *   the next start offers to bring the work back.
 */

export interface Version {
  /** The file's name when this version was kept. */
  name: string;
  bytes: ArrayBuffer;
  /**
   * Of a file known by its name alone (in a browser, or in a drive): the
   * digest of the file before the save, and of the one the save wrote. Two
   * files can have one name, and these tell whose version it is (`keptOf`).
   */
  was?: string;
  next?: string;
}

export interface VersionInfo {
  key: string;
  name: string;
  at: number;
  size: number;
}

export interface Recovery {
  name: string;
  bytes: ArrayBuffer;
  /** Where the file was on the computer, when the desktop app knows. */
  path?: string;
  /**
   * Something was taken out of it for good (Redact) and it was not saved yet:
   * once it is, the copies from before go, though the app was closed between.
   */
  takenOut?: boolean;
  /** Without a path: the digest of the file it is unsaved work on, as `Version.next`. */
  saved?: string;
}

/** The file of a tab, as far as the copies kept of it are concerned. */
export interface KeptFile {
  tab: number;
  name: string;
  /** Where it is on the computer, when that is known. */
  path?: string;
  /** What it was when it was opened or last saved. */
  saved: ArrayBuffer | null;
}

const versions = keyValueStore<Version>('zood-versions');
const recovery = keyValueStore<Recovery>('zood-recovery');

/** What a file is known by here: its path on the computer if there is one, else its name. */
export function fileKey(name: string, path?: string): string {
  return (path ?? name).toLowerCase();
}

// The store copies what it is given as it writes it: a copy made here as well
// was one more of the whole file, at the moment there are the most of them.

/**
 * Versions are written and deleted one after the other: a large file's, still
 * being kept when the next save deletes them all (`forgetKept`), would
 * otherwise be there after it.
 */
let inTurn: Promise<unknown> = Promise.resolve();
const goOn = () => undefined;
function afterTheOthers<T>(work: () => Promise<T>): Promise<T> {
  const done = inTurn.then(work);
  // One that failed is its caller's to say; the next goes on.
  inTurn = done.then(goOn, goOn);
  return done;
}

/**
 * Keeps the file as it was before this save, `file.saved`, as a version, if
 * versions are on. `now` is what the save wrote.
 */
export function keepVersion(file: KeptFile, now: ArrayBuffer): Promise<void> {
  // Work brought back after a crash goes on from the file it was work on.
  const of = workOn.get(file.tab);
  return afterTheOthers(async () => {
    const { name, path, saved: bytes } = file;
    const marks = path === undefined && bytes ? { was: of ?? (await exactly(bytes)), next: await exactly(now) } : {};
    if (marks.was) knownAs(file.tab, marks.was, marks.next);
    const limit = getSettings().versions;
    if (limit === 0 || !bytes || bytes.byteLength === 0) return;
    const key = fileKey(name, path);
    await versions.put(`${key}\u0000${Date.now()}`, { name, bytes, ...marks });
    const kept = await versions.list(`${key}\u0000`);
    for (const old of kept.slice(limit)) await versions.delete(old.key);
  });
}

/* ---- What is kept of one file, and what may be another's ------------------ */

/**
 * What the file of a tab has been, by its bytes, for one known by its name
 * alone. A name is no proof: in a browser two files called contract.pdf had
 * their versions in one list, and a redaction saved in the one would have
 * deleted the other's (2027-01-01).
 */
const been = new Map<number, Set<string>>();

export function knownAs(tab: number, ...digests: (string | undefined)[]): void {
  const all = been.get(tab) ?? new Set();
  for (const digest of digests) if (digest) all.add(digest);
  been.set(tab, all);
}

/** The digest of these bytes; none where this browser has no way to make one, as a guess would name other files too. */
const exactly = async (bytes: ArrayBuffer): Promise<string | undefined> => (globalThis.crypto?.subtle ? digestOf(bytes) : undefined);

export interface KeptOf {
  /** The versions of this file, and the copies an earlier run left of work on it that was never saved. */
  versions: string[];
  copies: string[];
  /** As many of each are kept under its name, and nothing tells whose they are. */
  otherVersions: number;
  otherCopies: number;
}

/** What is kept of this file besides the tab's own copy for after a crash. */
export async function keptOf(file: KeptFile): Promise<KeptOf> {
  const key = fileKey(file.name, file.path);
  const list = await versions.list(`${key}\u0000`);
  const left = (await leftBehind()).filter(({ value }) => fileKey(value.name, value.path) === key);
  if (file.path !== undefined) return { versions: list.map((one) => one.key), copies: left.map((one) => one.key), otherVersions: 0, otherCopies: 0 };

  // From the file as it is back through the saves: each version says which file the save after it wrote.
  const its = new Set(been.get(file.tab));
  const now = file.saved && (await exactly(file.saved));
  if (now) its.add(now);
  const own = new Set<string>();
  for (let more = true; more; ) {
    more = false;
    for (const { key: one, value } of list) {
      if (own.has(one) || typeof value?.next !== 'string' || !its.has(value.next)) continue;
      own.add(one);
      if (typeof value.was === 'string') its.add(value.was);
      more = true;
    }
  }
  const copies = left.filter(({ value }) => value.saved !== undefined && its.has(value.saved));
  return { versions: [...own], copies: copies.map((one) => one.key), otherVersions: list.length - own.size, otherCopies: left.length - copies.length };
}

/** Copies for after a crash whose window is gone. One that is open may have the file, and work in it that is nowhere else. */
async function leftBehind(): Promise<Entry<Recovery>[]> {
  const open = await runsOpen();
  return (await recovery.list()).filter(({ key, value, at }) => {
    const run = key.split(':')[0]!;
    // Where it cannot be told which are open: what was there before this window was.
    return isCopy(value) && run !== RUN && (open ? !open.has(run) : at < STARTED);
  });
}

/**
 * The file was saved with something taken out for good (Redact), and each
 * version and each copy of it from before still holds it: they go. By name as
 * well as by what is in them: a damaged one is deleted too. Another file's
 * stay, and so does one that may be another file's.
 */
export function forgetKept(file: KeptFile): Promise<void> {
  return afterTheOthers(async () => {
    const kept = await keptOf(file);
    for (const key of kept.versions) await versions.delete(key);
    for (const key of kept.copies) await recovery.delete(key);
    if (kept.copies.length === 0) return;
    for (const listener of goneListeners) listener(kept.copies);
    tellOtherWindows({ what: 'copiesGone', keys: kept.copies });
  });
}

/** Copies that were offered and are gone, in whichever window it was. */
const goneListeners = new Set<(keys: readonly string[]) => void>();
export function onCopiesGone(listener: (keys: readonly string[]) => void): () => void {
  goneListeners.add(listener);
  const off = onOtherWindows((news) => news.what === 'copiesGone' && listener(news.keys));
  return () => {
    off();
    goneListeners.delete(listener);
  };
}

/** A kept copy that can be opened: a damaged or foreign entry in the store is passed over. */
function isCopy(value: unknown): value is Version {
  if (!value || typeof value !== 'object') return false;
  const { name, bytes } = value as Partial<Version>;
  return typeof name === 'string' && bytes instanceof ArrayBuffer && bytes.byteLength > 0;
}

export async function listVersions(key: string): Promise<VersionInfo[]> {
  const kept: Entry<Version>[] = (await versions.list(`${key}\u0000`)).filter((entry) => isCopy(entry.value));
  return kept.map((entry) => ({ key: entry.key, name: entry.value.name, at: entry.at, size: entry.value.bytes.byteLength }));
}

export async function readVersion(versionKey: string): Promise<Version | null> {
  const kept = await versions.get(versionKey);
  return isCopy(kept) ? kept : null;
}

export function deleteVersion(versionKey: string): Promise<void> {
  return versions.delete(versionKey);
}

export function clearVersions(): Promise<void> {
  return versions.clear();
}

/** The copy of an unsaved document, under its tab's id, replaced each time. */
export function keepRecovery(tab: string, copy: Recovery): Promise<void> {
  return recovery.put(tab, copy);
}

/** How many times each tab was saved in this run. */
const saves = new Map<number, number>();
export const savesOf = (tab: number): number => saves.get(tab) ?? 0;

/**
 * Autosave's copy of tab `tab`, read after its save number `since`. One that
 * was saved meanwhile needs none, and had one: of the file from before.
 */
export async function keepUnsaved(tab: number, since: number, copy: Recovery, saved: ArrayBuffer | null): Promise<void> {
  // A tab brought back from a copy is work on the file that one was work on.
  const of = copy.path === undefined ? (workOn.get(tab) ?? (saved && (await exactly(saved)))) : undefined;
  if (savesOf(tab) !== since) return;
  await keepRecovery(recoveryKey(tab), { ...copy, ...(of && { saved: of }) });
  if (savesOf(tab) !== since) await dropRecovery(recoveryKey(tab));
}

/** Tabs brought back from a copy and not saved since: what file they are work on. */
const workOn = new Map<number, string>();

export function dropRecovery(tab: string): Promise<void> {
  return recovery.delete(tab);
}

/**
 * Work brought back is on screen in tab `tab`: its copy, `from`, becomes
 * that tab's own. Kept first and dropped after, so there is a copy at every
 * moment of it.
 */
export async function adoptRecovery(from: string, tab: number, copy: Recovery): Promise<void> {
  if (copy.saved) {
    workOn.set(tab, copy.saved);
    knownAs(tab, copy.saved);
  }
  await keepRecovery(recoveryKey(tab), copy);
  await dropRecovery(from);
}

/** What a run that did not end well left behind, newest first. */
export async function pendingRecoveries(): Promise<(Recovery & { tab: string; at: number })[]> {
  const kept = (await recovery.list()).filter((entry) => isCopy(entry.value));
  return kept.map(({ key, value, at }) => ({
    name: value.name,
    bytes: value.bytes,
    path: typeof value.path === 'string' ? value.path : undefined,
    ...(value.takenOut === true && { takenOut: true }),
    ...(typeof value.saved === 'string' && { saved: value.saved }),
    tab: key,
    at,
  }));
}

export function clearRecovery(): Promise<void> {
  return recovery.clear();
}

/* ---- What this run saved, to tell unsaved work from saved ---------------- */

/** This run, so a tab's recovery copy is never taken for another run's same-numbered tab. */
const STARTED = Date.now();
export const RUN = STARTED.toString(36);
thisWindowIs(RUN);

export function recoveryKey(tab: number): string {
  return `${RUN}:${tab}`;
}

const savedDigests = new Map<number, string>();

export async function digestOf(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!globalThis.crypto?.subtle) return `${view.byteLength}`;
  const hash = await crypto.subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The tab's file as it was just saved: no recovery copy is needed for it now. */
export async function noteSaved(tab: number, bytes: Uint8Array | ArrayBuffer): Promise<void> {
  saves.set(tab, savesOf(tab) + 1);
  workOn.delete(tab);
  savedDigests.set(tab, await digestOf(bytes));
  await dropRecovery(recoveryKey(tab));
}

/** Whether `bytes` are what the tab last saved. */
export async function isSaved(tab: number, bytes: Uint8Array | ArrayBuffer): Promise<boolean> {
  const saved = savedDigests.get(tab);
  return saved !== undefined && saved === (await digestOf(bytes));
}
