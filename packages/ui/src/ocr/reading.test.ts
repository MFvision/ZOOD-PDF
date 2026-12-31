import { describe, expect, it } from 'vitest';
import type { OcrOutcome } from '../state/AppContext';
import { readingOf, startReading, stopReading } from './reading';

const outcome = (pages: number) => ({ pages, words: 1, skipped: 0, confidence: 90, stopped: false }) as unknown as OcrOutcome;

describe('a reading outlives the panel it was started in', () => {
  it('is still told of, on its way and ended, in a panel opened later', async () => {
    let end!: (value: OcrOutcome) => void;
    let signalled: AbortSignal | undefined;
    const done = startReading(1, (onProgress, signal) => {
      signalled = signal;
      onProgress({ page: 2, of: 6 });
      return new Promise((resolve) => (end = resolve));
    });
    expect(readingOf(1)?.progress).toEqual({ page: 2, of: 6 });
    // The panel came and went: nothing stopped it. Another document's panel says nothing of it.
    expect(signalled?.aborted).toBe(false);
    expect(readingOf(2)).toBeNull();
    stopReading();
    expect(signalled?.aborted).toBe(true);
    expect(readingOf(1)?.stopping).toBe(true);
    end(outcome(3));
    await done;
    expect(readingOf(1)).toMatchObject({ progress: null, stopping: false, outcome: { pages: 3 } });
  });

  it('says that the document went away, and leaves other failures to who asked', async () => {
    await startReading(1, () => Promise.reject(new Error('E_DOCUMENT_GONE: closed')));
    expect(readingOf(2)?.gone).toBe(true);
    await expect(startReading(1, () => Promise.reject(new Error('no engine')))).rejects.toThrow('no engine');
    expect(readingOf(1)).toMatchObject({ progress: null, outcome: null, gone: false });
  });

  it('is replaced by a newer one, whose word is the last', async () => {
    let end!: (value: OcrOutcome) => void;
    const first = startReading(1, () => new Promise((resolve) => (end = resolve)));
    await startReading(2, () => Promise.resolve(outcome(5)));
    end(outcome(1));
    await first;
    expect(readingOf(2)?.outcome?.pages).toBe(5);
    expect(readingOf(1)).toBeNull();
  });
});
