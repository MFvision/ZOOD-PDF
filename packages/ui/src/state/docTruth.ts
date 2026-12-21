/**
 * Which copy of the open document is the true one, and how new it is.
 *
 * Two holders keep the document: Warraq's engine and EmbedPDF's view. Every
 * change is made in one of them, and the other is brought up to date
 * afterwards: the view reopens the engine's file, the engine opens the view's.
 * Whatever reads the file while that is still going on must not take the
 * copy that is behind. A 95-page file had a page deleted in Organize pages,
 * and a Save pressed a moment after Done wrote all 95 pages and took "Edited"
 * off, because the view was still reopening the new file and Save read its
 * old one (2026-12-21). Each reader had its own wait, with its own time
 * limit after which it read the old copy anyway. This is the one place that
 * knows, for all of them:
 *
 * - `generation` counts the document's changes, in either holder, and never
 *   goes back: a new file on screen is a change too, so one number names one
 *   state of one document. A reader notes it when it takes the bytes, and
 *   "saved" is only said of the generation that was written.
 * - the view is behind from the moment it is given new bytes until it has
 *   loaded them. Nothing can have been done to bytes it has not loaded, so
 *   until then those bytes themselves are the view's side of the truth and a
 *   reader takes them, rather than wait for the view or ask it too early.
 * - a hand-over from one holder to the other is open from `handOver()` until
 *   its answer is called. While one is open neither copy may pass for the
 *   current one: readers wait for it, and past their limit they refuse
 *   (`NotCurrentError`) instead of writing what may be the file from before.
 */
export class NotCurrentError extends Error {
  constructor() {
    super('E_NOT_CURRENT: the document is still being handed from one engine to the other');
    this.name = 'NotCurrentError';
  }
}

export function isNotCurrent(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes('E_NOT_CURRENT');
}

export interface DocTruth {
  /** The state of the document on screen: a number that changes with every change. */
  generation(): number;
  /** The document was changed (or another took its place). */
  changed(): number;
  /** The view was handed these bytes to open (`null`: there is no document). */
  viewGiven(bytes: object | null): void;
  /** The view has loaded these bytes. */
  viewLoaded(bytes: object): void;
  /**
   * The bytes the view was given and has not loaded yet, or `null` when it
   * has loaded what it was given: then the view itself is asked.
   */
  viewBehind<T extends object>(): T | null;
  /** A hand-over between the holders starts; call the answer when it is over, however it ended. */
  handOver(): () => void;
  /** No hand-over is open. */
  settled(): boolean;
  /** Resolves once no hand-over is open; past `limitMs`, rejects with `NotCurrentError`. */
  whenSettled(limitMs: number): Promise<void>;
}

export function createDocTruth(): DocTruth {
  let generation = 0;
  let given: object | null = null;
  let loaded: object | null = null;
  const open = new Set<symbol>();
  let waiters: (() => void)[] = [];

  return {
    generation: () => generation,
    changed() {
      generation += 1;
      return generation;
    },
    viewGiven(bytes) {
      given = bytes;
      if (bytes === null) loaded = null;
    },
    viewLoaded(bytes) {
      loaded = bytes;
    },
    viewBehind<T extends object>() {
      return given !== null && given !== loaded ? (given as T) : null;
    },
    handOver() {
      const token = Symbol('hand-over');
      open.add(token);
      return () => {
        if (!open.delete(token) || open.size > 0) return;
        const wake = waiters;
        waiters = [];
        wake.forEach((each) => each());
      };
    },
    settled: () => open.size === 0,
    whenSettled(limitMs) {
      if (open.size === 0) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiters = waiters.filter((each) => each !== done);
          reject(new NotCurrentError());
        }, Math.max(0, limitMs));
        waiters.push(done);
      });
    },
  };
}

/**
 * What a reader took: the file, and the generation it is the file of. Kept
 * together so that "saved" can only be said of what was written.
 */
export interface ReadAt<T> {
  bytes: T;
  generation: number;
}

/** Whether a write of `generation` leaves nothing unsaved: only if nothing changed since it was read. */
export function writtenIsCurrent(truth: Pick<DocTruth, 'generation'>, generation: number): boolean {
  return truth.generation() === generation;
}
