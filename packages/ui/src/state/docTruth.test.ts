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
  if (writtenIsCurrent(truth, taken.generation)) edited.on = false;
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
