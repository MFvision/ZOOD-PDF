import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotCurrentError, createDocTruth, isNotCurrent, readForOne, wasReplaced, writtenIsCurrent } from './docTruth';
import type { DocTruth, ReadAt } from './docTruth';

/**
 * The two holders of a document, played by two plain values: `engine` and
 * `view`. A reader written the way `AppContext.readDocument` is written must
 * never hand back the holder that is behind.
 */
function stage() {
  const truth = createDocTruth();
  const holders = { engine: 'v1', view: 'v1' };
  const given: Record<string, { text: string }> = {};
  /** The view is handed the engine's file to open; it has it only once `load` is called. */
  const handToView = (): { text: string } => {
    const bytes = { text: holders.engine };
    given[bytes.text] = bytes;
    truth.viewGiven(bytes);
    return bytes;
  };
  const load = (bytes: { text: string }) => {
    holders.view = bytes.text;
    truth.viewLoaded(bytes);
  };
  /** As `readView`: the bytes the view has not loaded yet are the file, else the view is asked. */
  const readView = (): ReadAt<string> => {
    const behind = truth.viewBehind<{ text: string }>();
    return { bytes: behind ? behind.text : holders.view, generation: truth.generation() };
  };
  return { truth, holders, handToView, load, readView };
}

describe('which copy of the document is the true one', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('counts every change, and never goes back', () => {
    const truth = createDocTruth();
    expect(truth.generation()).toBe(0);
    expect(truth.changed()).toBe(1);
    expect(truth.changed()).toBe(2);
    expect(truth.generation()).toBe(2);
  });

  // 2027-01-01: a PDF double-clicked while ZOOD was starting had its name in
  // front and last time's document on the page. A mark made there was "saved"
  // into a file without it.
  it('something done in the view while it is behind was done to another document: a reader waits, then refuses', async () => {
    const truth = createDocTruth();
    const [older, newer] = [{ text: 'old' }, { text: 'new' }];
    truth.viewGiven(older);
    truth.viewGiven(newer);
    truth.viewLoaded(older, 'doc-1');
    expect(truth.viewBehind()).toBe(newer);
    expect(truth.viewStrayed(), 'nothing was done there yet: the bytes it was given are the file').toBe(false);
    truth.viewChanged();
    expect(truth.viewStrayed()).toBe(true);
    const refused = vi.fn();
    const waiting = truth.whenViewCaughtUp(1000).catch(refused);
    await vi.advanceTimersByTimeAsync(1001);
    await waiting;
    expect(isNotCurrent(refused.mock.calls[0]?.[0])).toBe(true);

    const caughtUp = truth.whenViewCaughtUp(1000);
    truth.viewLoaded(newer, 'doc-2');
    await caughtUp;
    expect(truth.viewStrayed()).toBe(false);
    truth.viewChanged();
    expect(truth.viewStrayed(), 'a change to the document in front is no straying').toBe(false);
  });

  it('knows its document in the view by name, and no other', () => {
    const truth = createDocTruth();
    const file = { text: 'new' };
    truth.viewGiven(file);
    truth.viewLoaded(file, 'doc-2');
    expect(truth.viewShows('doc-2')).toBe(true);
    expect(truth.viewShows('doc-1')).toBe(false);
    expect(truth.viewShows(null), 'no document at all is not another one').toBe(true);
    truth.viewGiven(null);
    expect(truth.viewShows('doc-3')).toBe(true);
  });

  // D1 (2026-12-21): a page deleted in Organize, Done, Save at once. The view
  // still held the 95 pages, and Save wrote them.
  it('reads the bytes the view was given while it has not loaded them, not its old copy', () => {
    const { truth, holders, handToView, load, readView } = stage();
    const first = handToView();
    load(first);
    expect(truth.viewBehind()).toBeNull();

    holders.engine = 'v2: a page deleted';
    truth.changed();
    const handed = handToView();
    // The view still shows v1. A reader must not get it.
    expect(holders.view).toBe('v1');
    expect(readView().bytes).toBe('v2: a page deleted');

    load(handed);
    expect(truth.viewBehind()).toBeNull();
    expect(readView().bytes).toBe('v2: a page deleted');
  });

  it('is not fooled by the view finishing an older file after a newer one was handed to it', () => {
    const { truth, holders, handToView, load, readView } = stage();
    holders.engine = 'v2';
    const second = handToView();
    holders.engine = 'v3';
    const third = handToView();
    load(second);
    expect(holders.view).toBe('v2');
    expect(readView().bytes).toBe('v3');
    load(third);
    expect(truth.viewBehind()).toBeNull();
  });

  it('has nothing for the view to be behind on once the document is closed', () => {
    const { truth, handToView } = stage();
    handToView();
    truth.viewGiven(null);
    expect(truth.viewBehind()).toBeNull();
  });

  it('makes readers wait for a hand-over, and lets them go when it is over, however it ended', async () => {
    const truth = createDocTruth();
    expect(truth.settled()).toBe(true);
    await expect(truth.whenSettled(10)).resolves.toBeUndefined();

    const over = truth.handOver();
    expect(truth.settled()).toBe(false);
    let read = false;
    const reader = truth.whenSettled(45_000).then(() => (read = true));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toBe(false);
    over();
    await reader;
    expect(read).toBe(true);
    // Answering twice is harmless.
    over();
    expect(truth.settled()).toBe(true);
  });

  it('waits for every hand-over that is open, not just the first to finish', async () => {
    const truth = createDocTruth();
    const one = truth.handOver();
    const two = truth.handOver();
    let read = false;
    const reader = truth.whenSettled(45_000).then(() => (read = true));
    one();
    await vi.advanceTimersByTimeAsync(100);
    expect(read).toBe(false);
    two();
    await reader;
    expect(read).toBe(true);
  });

  it('refuses rather than read the old copy when a hand-over outlasts the limit', async () => {
    const truth = createDocTruth();
    truth.handOver();
    const reader = truth.whenSettled(45_000);
    const outcome = reader.then(
      () => 'read',
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(45_001);
    const error = await outcome;
    expect(error).toBeInstanceOf(NotCurrentError);
    expect(isNotCurrent(error)).toBe(true);
    expect(isNotCurrent(new Error('E_EDIT: something else'))).toBe(false);
  });
});

/** Save, as `AppContext.save` runs it: read, write (which takes time), then say "saved" of what was written. */
async function save(truth: DocTruth, read: () => ReadAt<string>, write: (bytes: string) => Promise<void>, edited: { on: boolean }) {
  const taken = read();
  await write(taken.bytes);
  if (truth.still(taken.generation)) edited.on = false;
  return taken.bytes;
}

describe('"Edited" is only taken off for what was written', () => {
  it('goes when nothing changed while the file was written', async () => {
    const truth = createDocTruth();
    truth.changed();
    const edited = { on: true };
    await save(truth, () => ({ bytes: 'v1', generation: truth.generation() }), async () => undefined, edited);
    expect(edited.on).toBe(false);
  });

  it('stays when a change was made while the file was being written', async () => {
    const truth = createDocTruth();
    let file = 'v1';
    truth.changed();
    const edited = { on: true };
    const written = await save(
      truth,
      () => ({ bytes: file, generation: truth.generation() }),
      async () => {
        // The drive is slow; the person goes on working.
        file = 'v2';
        truth.changed();
      },
      edited,
    );
    expect(written).toBe('v1');
    expect(edited.on).toBe(true);
  });

  it('stays when another document took the place of the one being written', async () => {
    const truth = createDocTruth();
    const edited = { on: true };
    await save(
      truth,
      () => ({ bytes: 'first file', generation: truth.generation() }),
      // Another tab comes on screen: a new document is a new generation.
      async () => void truth.changed(),
      edited,
    );
    expect(edited.on).toBe(true);
  });

  it('goes when the other engine took the file over as it was while it was being written', async () => {
    const truth = createDocTruth();
    const at = truth.changed();
    const edited = { on: true };
    await save(truth, () => ({ bytes: 'v1', generation: at }), async () => void truth.handedOn(at), edited);
    expect(edited.on).toBe(false);
    // The engine's own copy is a new one all the same: who held on to the old one is told.
    expect(writtenIsCurrent(truth, at)).toBe(false);
    truth.changed();
    expect(truth.still(at)).toBe(false);
  });

  it('stays when something was changed before or while the other engine took the file over', () => {
    const truth = createDocTruth();
    const at = truth.changed();
    const later = truth.changed();
    // Read at the later one, handed over, handed over again: the file of `at` was never that.
    truth.handedOn(truth.handedOn(later));
    expect(truth.still(at)).toBe(false);
    expect(truth.still(later)).toBe(true);
    // Read, then changed, and only then handed over: what arrived is neither.
    const read = truth.generation();
    const changed = truth.changed();
    const arrived = truth.handedOn(read);
    expect([read, changed, arrived].map((one) => truth.still(one))).toEqual([false, false, true]);
  });

  it('two saves pressed one after the other each answer for what they wrote', async () => {
    const truth = createDocTruth();
    truth.changed();
    const edited = { on: true };
    const read = () => ({ bytes: `g${truth.generation()}`, generation: truth.generation() });
    const [one, two] = await Promise.all([
      save(truth, read, async () => undefined, edited),
      save(truth, read, async () => undefined, edited),
    ]);
    expect([one, two]).toEqual(['g1', 'g1']);
    expect(edited.on).toBe(false);
  });
});

describe('a read is for the document that was on screen when it was asked for', () => {
  /** Two tabs, and a read that takes as long as the test lets it. */
  function tabs() {
    const screen = { tab: 1 as number | null };
    let finish: (bytes: string | null) => void = () => undefined;
    const reading = readForOne<string>(
      () => screen.tab,
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    return { screen, reading, finish: (bytes: string | null) => finish(bytes) };
  }

  it('hands on what was read while the same document is on screen', async () => {
    const { reading, finish } = tabs();
    finish('first file');
    await expect(reading).resolves.toBe('first file');
  });

  it('refuses what comes back once another tab was chosen: it may be the other file, or go where the other is saved', async () => {
    const { screen, reading, finish } = tabs();
    // Save pressed in the first tab, and the second chosen while the file is still being read.
    screen.tab = 2;
    finish('second file');
    const refused = await reading.then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(NotCurrentError);
    expect(isNotCurrent(refused)).toBe(true);
    // Told apart from a hand-over that outlasted its limit: the words for the person differ.
    expect(wasReplaced(refused)).toBe(true);
    expect(wasReplaced(new NotCurrentError())).toBe(false);
    expect(isNotCurrent(new NotCurrentError())).toBe(true);
  });

  it('refuses when the tab was closed and another is on screen, even with the same number of tabs open', async () => {
    const { screen, reading, finish } = tabs();
    screen.tab = null;
    screen.tab = 3;
    finish('third file');
    await expect(reading).rejects.toBeInstanceOf(NotCurrentError);
  });

  it('hands on "no document" as it is: nothing is there to pass for another', async () => {
    const { screen, reading, finish } = tabs();
    screen.tab = null;
    finish(null);
    await expect(reading).resolves.toBeNull();
  });
});

describe('hand-overs are carried out one at a time, each for the document it was asked for', () => {
  /** What a hand-over waits for (the view's answer, the engine's): given by the test, or never. */
  function awaited<T = void>() {
    let give: (value: T) => void = () => undefined;
    let fail: (error: unknown) => void = () => undefined;
    const promise = new Promise<T>((resolve, reject) => {
      give = resolve;
      fail = reject;
    });
    return { promise, give, fail };
  }
  /** Long enough for everything that can go on without an answer to have gone on. */
  const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };

  // Edit opened the moment Organize's Done was pressed (2026-12-21): the two
  // ran at once, and the editor took the view's old pages.
  it('carries them out in the order they were asked for, the next only when the one before has ended', async () => {
    const truth = createDocTruth();
    const done = awaited();
    const opened = awaited();
    const order: string[] = [];
    void truth.handOverInTurn(async () => {
      order.push('Done: the pages go to the view');
      await done.promise;
      order.push('the view has them');
    });
    // Open from the moment it is asked for: a reader waits already.
    expect(truth.settled()).toBe(false);
    void truth.handOverInTurn(async () => {
      order.push('Edit: the file goes to the engine');
      await opened.promise;
      order.push('the engine has it');
    });
    await settle();
    expect(order).toEqual(['Done: the pages go to the view']);
    done.give();
    await settle();
    expect(order).toEqual(['Done: the pages go to the view', 'the view has them', 'Edit: the file goes to the engine']);
    expect(truth.settled()).toBe(false);
    opened.give();
    await settle();
    expect(order).toHaveLength(4);
    expect(truth.settled()).toBe(true);
  });

  // 2026-12-21: Organize pages chosen and the tab closed a moment later. The
  // view goes with the tab and never answers; the hand-over waited for it
  // for good, every later one waited behind it, and every Save was refused.
  it('is over when its document is let go, though what it waits for never comes: readers and the next hand-over go on', async () => {
    const truth = createDocTruth();
    const never = new Promise<void>(() => undefined);
    const wrote: string[] = [];
    let stillOpen: () => boolean = () => true;
    const stuck = truth.handOverInTurn(async (current) => {
      stillOpen = current;
      await never;
      wrote.push('the closed document');
    });
    await settle();
    expect(truth.settled()).toBe(false);
    expect(stillOpen()).toBe(true);

    truth.letGo();
    await expect(stuck).resolves.toBeUndefined();
    expect(truth.settled()).toBe(true);
    expect(stillOpen()).toBe(false);

    // The document that takes its place hands over as any other.
    const ran: string[] = [];
    await truth.handOverInTurn(async (current) => {
      ran.push(current() ? 'for the document on screen' : 'for one that is gone');
    });
    expect(ran).toEqual(['for the document on screen']);
    expect(wrote).toEqual([]);
    expect(truth.settled()).toBe(true);
  });

  it('lets a reader that waited for it go on the moment its document is let go', async () => {
    vi.useFakeTimers();
    try {
      const truth = createDocTruth();
      void truth.handOverInTurn(() => new Promise<void>(() => undefined));
      let read = false;
      const reader = truth.whenSettled(45_000).then(() => (read = true));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toBe(false);
      truth.letGo();
      await reader;
      expect(read).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not carry out one asked for a document that was let go before its turn came', async () => {
    const truth = createDocTruth();
    const never = new Promise<void>(() => undefined);
    const ran: string[] = [];
    const first = truth.handOverInTurn(async () => {
      ran.push('first');
      await never;
    });
    const second = truth.handOverInTurn(async () => {
      ran.push('second');
    });
    await settle();
    truth.letGo();
    await Promise.all([first, second]);
    expect(ran).toEqual(['first']);
    expect(truth.settled()).toBe(true);
  });

  // The view answered after all, a moment after the tab was closed: its
  // pages are the closed document's, and the tab that took its place must
  // not get them.
  it('tells work that comes back after its document was let go, so that it writes nothing', async () => {
    const truth = createDocTruth();
    const view = awaited<string>();
    const written: string[] = [];
    const handOver = truth.handOverInTurn(async (current) => {
      const pages = await view.promise;
      if (!current()) return;
      written.push(pages);
    });
    await settle();
    truth.letGo();
    await handOver;
    view.give('the pages of the tab that was closed');
    await settle();
    expect(written).toEqual([]);
  });

  it('leaves a failure to the caller to show, and does not hold up the next', async () => {
    const truth = createDocTruth();
    const failed = truth.handOverInTurn(async () => {
      throw new Error('E_OPEN: the engine could not read the file');
    });
    const ran: string[] = [];
    const next = truth.handOverInTurn(async () => {
      ran.push('next');
    });
    await expect(failed).rejects.toThrow('E_OPEN');
    await next;
    expect(ran).toEqual(['next']);
    expect(truth.settled()).toBe(true);
  });

  it('shows nothing for a failure that comes after its document was let go', async () => {
    const truth = createDocTruth();
    const engine = awaited();
    const handOver = truth.handOverInTurn(async () => {
      await engine.promise;
    });
    await settle();
    truth.letGo();
    await expect(handOver).resolves.toBeUndefined();
    // The engine was asked to write a document that has been let go of since.
    engine.fail(new Error('E_FREED: no such document'));
    await settle();
    expect(truth.settled()).toBe(true);
  });

  it('letting go with nothing under way changes nothing for the document that comes next', async () => {
    const truth = createDocTruth();
    truth.letGo();
    truth.letGo();
    expect(truth.settled()).toBe(true);
    const ran: boolean[] = [];
    await truth.handOverInTurn(async (current) => {
      ran.push(current());
    });
    expect(ran).toEqual([true]);
  });
});
