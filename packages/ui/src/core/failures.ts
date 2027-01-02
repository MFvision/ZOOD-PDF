import type { TKey } from '../i18n/messages';

/**
 * No silent failures (the sweep of 2026-12-21, "it does nothing" and "it
 * forgot"). When something the person did, or something the app does for
 * them, could not be done, it is said in words: what happened and what to do.
 *
 * One place for it, so no site invents its own way or, worse, swallows the
 * error with a catch that does nothing:
 *
 * - `reportFailure(kind, error)` shows the notice for `kind` (the words are
 *   `failure.<kind>` in both languages) until the person dismisses it or
 *   `clearFailure(kind)` is called because the same thing then worked. The
 *   error itself goes to the log, never to the screen: the person reads
 *   words, not codes.
 * - `quietly(work)` is for what may fail for a moment (a file held by a
 *   virus scanner, a store that is busy): it tries again, and only when it
 *   keeps failing does the caller report.
 *
 * `silentCatches.test.ts` fails a new catch that does nothing anywhere in
 * the interface, unless it is listed with its reason in
 * `silentCatches.allow.ts`.
 */

/** What could not be done. Each has its words under `failure.<kind>`. */
export const FAILURE_KINDS = [
  'detailsRead',
  'detailsSave',
  'sessionSave',
  'sessionRead',
  'autosave',
  'recoveryRead',
  'versionKeep',
  'recentMoved',
  'recentUnread',
  'recentPlace',
  'fileChoose',
  'fileSave',
  'libraryKeep',
  'chatKeep',
  'chatRead',
  'storage',
  'voiceDelete',
  'linkOpen',
  'historyOpen',
  'settingKept',
  'signaturesRead',
  'signaturesSave',
  'quitGuard',
  'radioJoin',
  'phonePageOld',
  'redactApply',
  'takenOut',
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

export interface Failure {
  kind: FailureKind;
  /** The words to show. */
  key: TKey;
  /** Offered as "Try again" when there is something to try. */
  retry?: () => void;
  /** Distinguishes one report from the next of the same kind. */
  nonce: number;
}

/** At most this many notices at once: the newest stay. */
const MAX_SHOWN = 3;

let shown: readonly Failure[] = [];
let nonce = 0;
const listeners = new Set<() => void>();

function publish(next: readonly Failure[]) {
  shown = next;
  for (const listener of listeners) listener();
}

export function failureKey(kind: FailureKind): TKey {
  return `failure.${kind}` as TKey;
}

/** The error as one line for the log; never shown. */
function lineOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : String(error);
}

/**
 * Says that `kind` could not be done. A kind already on screen is not
 * stacked a second time: its notice is renewed (and gets the newer retry).
 */
export function reportFailure(kind: FailureKind, error?: unknown, options: { retry?: () => void } = {}): void {
  // For support, and for a developer's console: the reason the words leave out.
  console.warn(`[failure] ${kind}${error === undefined ? '' : `: ${lineOf(error)}`}`);
  nonce += 1;
  const failure: Failure = { kind, key: failureKey(kind), nonce, ...(options.retry ? { retry: options.retry } : {}) };
  publish([...shown.filter((one) => one.kind !== kind), failure].slice(-MAX_SHOWN));
}

/** Takes `kind`'s notice away: the person dismissed it, or the thing has now worked. */
export function clearFailure(kind: FailureKind): void {
  if (shown.some((one) => one.kind === kind)) publish(shown.filter((one) => one.kind !== kind));
}

/** Every notice gone (tests, and a fresh start). */
export function clearFailures(): void {
  if (shown.length > 0) publish([]);
}

export function currentFailures(): readonly Failure[] {
  return shown;
}

/** For the notices (`shell/FailureNotices.tsx`); no React here, so any module may report. */
export function onFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * For a failure that truly needs no words (nothing the person did or kept
 * is affected): it is still written to the log, with what it was. Use as
 * `.catch(onlyLogged('closing the handle'))`, never a bare empty catch.
 */
export function onlyLogged(what: string): (error: unknown) => undefined {
  return (error) => {
    console.warn(`[quiet] ${what}: ${lineOf(error)}`);
    return undefined;
  };
}

/** How long to wait before each further try. */
const WAITS_MS = [250, 1200];

/**
 * `work`, tried again after a short wait when it fails, up to three times
 * in all. Resolves with its result, or rejects with the last error: the
 * caller then reports it. For work that is safe to repeat.
 */
export async function quietly<T>(work: () => Promise<T>, waits: readonly number[] = WAITS_MS): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      last = error;
      const wait = waits[attempt];
      if (wait === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw last;
}

/**
 * For a promise nobody awaits: tries `work` (again, quietly, when `again`),
 * clears `kind`'s notice when it works and shows it when it does not.
 * Never rejects.
 */
export function orReport<T>(kind: FailureKind, work: () => Promise<T>, options: { again?: boolean; retry?: () => void } = {}): Promise<T | undefined> {
  return (options.again ? quietly(work) : work()).then(
    (value) => {
      clearFailure(kind);
      return value;
    },
    (error: unknown) => {
      reportFailure(kind, error, options.retry ? { retry: options.retry } : {});
      return undefined;
    },
  );
}
