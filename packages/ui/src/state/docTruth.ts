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
 *   "saved" is only said of the generation that was written. Handed over as
 *   it was (`handedOn`), the file is the same one under a new number: a Save
 *   that wrote it just before wrote what is on screen (`still`).
 * - the view is behind from the moment it is given new bytes until it has
 *   loaded them. Nothing can have been done to bytes it has not loaded, so
 *   until then those bytes themselves are the view's side of the truth and a
 *   reader takes them, rather than wait for the view or ask it too early.
 *   If something IS done in the view while it is behind, it was done to
 *   another document than the one in front (`viewStrayed`): a reader then
 *   waits until the view has the right one, and past the limit it refuses.
 *   A PDF double-clicked while ZOOD was starting left last time's document on
 *   the page under the new one's name, and Save wrote the new file without
 *   the mark just made and called it saved (2027-01-01).
 * - the view's document is named with the bytes it was loaded from
 *   (`viewShows`): a reader never takes what another one in the view holds.
 * - a hand-over from one holder to the other is open from `handOver()` until
 *   its answer is called. While one is open neither copy may pass for the
 *   current one: readers wait for it, and past their limit they refuse
 *   (`NotCurrentError`) instead of writing what may be the file from before.
 * - hand-overs are carried out one at a time (`handOverInTurn`), and each is
 *   for the document that was on screen when it was asked for. When that
 *   document is let go (`letGo`: its tab is closed) the hand-over is over,
 *   whatever it was still waiting for, and nothing of it may land in the
 *   document that takes its place.
 */
export class NotCurrentError extends Error {
  /**
   * `replaced`: the read is refused because another document is on screen
   * than the one it was asked for (`readForOne`), not because this one is
   * still being handed over. The person is told which of the two it was.
   */
  constructor(replaced = false) {
    super(
      replaced
        ? 'E_NOT_CURRENT: E_REPLACED: another document is on screen than the one that was read'
        : 'E_NOT_CURRENT: the document is still being handed from one engine to the other',
    );
    this.name = 'NotCurrentError';
  }
}

export function isNotCurrent(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes('E_NOT_CURRENT');
}

/** Whether a read was refused because another document had taken the place of the one it was for. */
export function wasReplaced(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes('E_REPLACED');
}

export interface DocTruth {
  /** The state of the document on screen: a number that changes with every change. */
  generation(): number;
  /** The document was changed (or another took its place). */
  changed(): number;
  /**
   * The other holder has the document now, exactly as it was read at
   * generation `of`: a new number, for those who hold on to the holder's own
   * copy, and the same file.
   */
  handedOn(of: number): number;
  /** The file of `generation` is the one on screen: nothing changed it since, whichever holder has it now. */
  still(generation: number): boolean;
  /** The view was handed these bytes to open (`null`: there is no document). */
  viewGiven(bytes: object | null): void;
  /** The view has loaded these bytes, as the document it calls `id`. */
  viewLoaded(bytes: object, id?: string): void;
  /** Whether the document the view calls `id` is the one it was given: read from no other. */
  viewShows(id: string | null): boolean;
  /** Something was changed in the view: if it is behind, in a document that is not the one in front. */
  viewChanged(): void;
  /** Something was changed in the view while it was behind, and it still is. */
  viewStrayed(): boolean;
  /** Resolves once the view has loaded what it was given; past `limitMs`, rejects with `NotCurrentError`. */
  whenViewCaughtUp(limitMs: number): Promise<void>;
  /**
   * The bytes the view was given and has not loaded yet, or `null` when it
   * has loaded what it was given: then the view itself is asked.
   */
  viewBehind<T extends object>(): T | null;
  /** The bytes the view was given and has loaded, or `null` while it is behind (or there is no document). */
  viewHas<T extends object>(): T | null;
  /** A hand-over between the holders starts; call the answer when it is over, however it ended. */
  handOver(): () => void;
  /** No hand-over is open. */
  settled(): boolean;
  /** Resolves once no hand-over is open; past `limitMs`, rejects with `NotCurrentError`. */
  whenSettled(limitMs: number): Promise<void>;
  /**
   * Carries out a hand-over: after those asked for before it, and open
   * (readers wait) from now until it has ended, however it ended. A failure
   * of `work` is the caller's to show, and does not hold up the next.
   *
   * `work` is for the document on screen now. `current()` says whether that
   * document is still there: `work` asks after every wait, and once the
   * answer is no it writes nothing. If the document is let go while `work`
   * waits, the hand-over is over at once and `work` is left behind: what it
   * waits for may never come. One asked for a document already let go when
   * its turn comes is not carried out.
   */
  handOverInTurn(work: (current: () => boolean) => Promise<void>): Promise<void>;
  /** The document on screen was let go (closed): the hand-overs asked for it are over. */
  letGo(): void;
}

interface Ending {
  promise: Promise<void>;
  end(): void;
}

function ending(): Ending {
  let end = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { promise, end };
}

export function createDocTruth(): DocTruth {
  let generation = 0;
  /** The first generation of the file that is on screen now. */
  let fileFrom = 0;
  let given: object | null = null;
  let loaded: object | null = null;
  /** What the view calls the document it loaded last. */
  let loadedId: string | null = null;
  let strayed = false;
  let catchingUp: (() => void)[] = [];
  const caughtUp = () => given === null || given === loaded;
  const wakeCaughtUp = () => {
    if (!caughtUp()) return;
    strayed = false;
    const wake = catchingUp;
    catchingUp = [];
    wake.forEach((each) => each());
  };
  const open = new Set<symbol>();
  let waiters: (() => void)[] = [];
  /** The documents let go so far: a hand-over is for the one it was asked under. */
  let letGoCount = 0;
  /** Ends when the document on screen now is let go. */
  let gone = ending();
  /** The hand-over before the one asked for next, ended. */
  let turn: Promise<void> = Promise.resolve();

  const handOver = (): (() => void) => {
    const token = Symbol('hand-over');
    open.add(token);
    return () => {
      if (!open.delete(token) || open.size > 0) return;
      const wake = waiters;
      waiters = [];
      wake.forEach((each) => each());
    };
  };

  return {
    generation: () => generation,
    changed() {
      generation += 1;
      fileFrom = generation;
      return generation;
    },
    handedOn(of) {
      const same = of >= fileFrom;
      generation += 1;
      // Changed while it was on its way: what arrived is not what was there.
      if (!same) fileFrom = generation;
      return generation;
    },
    still: (of) => of >= fileFrom,
    viewGiven(bytes) {
      given = bytes;
      strayed = false;
      if (bytes === null) {
        loaded = null;
        loadedId = null;
      }
      wakeCaughtUp();
    },
    viewLoaded(bytes, id) {
      loaded = bytes;
      loadedId = id ?? null;
      wakeCaughtUp();
    },
    viewShows: (id) => id === null || loadedId === null || id === loadedId,
    viewChanged() {
      if (!caughtUp()) strayed = true;
    },
    viewStrayed: () => strayed,
    whenViewCaughtUp(limitMs) {
      if (caughtUp()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          catchingUp = catchingUp.filter((each) => each !== done);
          reject(new NotCurrentError());
        }, Math.max(0, limitMs));
        catchingUp.push(done);
      });
    },
    viewBehind<T extends object>() {
      return given !== null && given !== loaded ? (given as T) : null;
    },
    viewHas<T extends object>() {
      return given !== null && given === loaded ? (given as T) : null;
    },
    handOver,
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
    // One at a time, because Edit opened the moment Organize's Done was
    // pressed took the file from the view before the engine had handed it
    // the new pages: the deleted page was back (2026-12-21). And over when
    // the document is let go, because the first version of this waited for
    // each hand-over to answer: a tool opened and its tab closed a moment
    // later left the view's answer never coming (the view goes with the
    // tab), so no tool opened again in any document and every Save was
    // refused until the app was started again (2026-12-21).
    handOverInTurn(work) {
      const asked = letGoCount;
      const current = () => letGoCount === asked;
      const over = gone.promise;
      const done = handOver();
      const carriedOut = turn.then(() => (current() ? Promise.race([work(current), over]) : undefined));
      turn = carriedOut.then(
        () => undefined,
        () => undefined,
      );
      return carriedOut.finally(done);
    },
    letGo() {
      letGoCount += 1;
      const was = gone;
      gone = ending();
      was.end();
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

/**
 * A read is for the document that was on screen when it was asked for.
 *
 * Reading takes a moment (the view finishes a stroke, the engine writes the
 * file out, a read that the document changed under is made again), and
 * another tab can be chosen meanwhile. What comes back then may be the other
 * document's bytes, or this one's on their way to where the other one is
 * saved: one file written under another's name. That was seen in the code,
 * not seen to happen (2026-12-21): the reads of one document come back in
 * the order they were asked for, which keeps a tab from changing under most
 * of them, but not under one that is made again. `read`'s answer is handed
 * on only while `onScreen()` still names the document it named when the read
 * was asked for; otherwise the read refuses (`NotCurrentError`). No document
 * at all (`null`) is handed on as it is.
 */
export async function readForOne<T>(onScreen: () => unknown, read: () => Promise<T | null>): Promise<T | null> {
  const asked = onScreen();
  const taken = await read();
  if (taken !== null && onScreen() !== asked) throw new NotCurrentError(true);
  return taken;
}
