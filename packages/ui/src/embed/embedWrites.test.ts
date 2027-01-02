import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchViewWrites } from './embedWrites';

/** A task as EmbedPDF's engine answers one: settled later, by hand here. */
function task() {
  const waiting: (() => void)[] = [];
  return { wait: (done: () => void) => void waiting.push(done), answer: () => waiting.splice(0).forEach((each) => each()) };
}

function stage() {
  const tasks: ReturnType<typeof task>[] = [];
  const engine = {
    setFormFieldState: vi.fn(() => {
      const next = task();
      tasks.push(next);
      return next;
    }),
    getPageAnnoWidgets: vi.fn(() => {
      const next = task();
      tasks.push(next);
      return next;
    }),
    renderPage: vi.fn(() => task()),
  };
  const registry = { getEngine: () => engine } as unknown as PluginRegistry;
  return { engine, tasks, registry };
}

describe('the view\'s unfinished writes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('counts a write from its call to its answer, and leaves drawing the page alone', () => {
    const { engine, tasks, registry } = stage();
    const writes = watchViewWrites(registry);
    engine.renderPage();
    expect(writes.pending()).toBe(0);
    engine.setFormFieldState();
    engine.setFormFieldState();
    expect(writes.pending()).toBe(2);
    tasks[0]!.answer();
    expect(writes.pending()).toBe(1);
    tasks[1]!.answer();
    expect(writes.pending()).toBe(0);
  });

  // A letter typed into a field: read, write, read — each started by the
  // answer to the one before. A reader let through between two of them saved
  // "Cou" for "Counted on site".
  it('is not quiet between the steps of one change', async () => {
    const { engine, tasks, registry } = stage();
    const writes = watchViewWrites(registry);
    engine.getPageAnnoWidgets();
    let quiet: boolean | null = null;
    void writes.quiet(10_000).then((answer) => (quiet = answer));
    await vi.advanceTimersByTimeAsync(100);
    expect(quiet).toBeNull();
    // The read is answered, and the write starts in the same breath.
    tasks[0]!.answer();
    engine.setFormFieldState();
    await vi.advanceTimersByTimeAsync(100);
    expect(quiet).toBeNull();
    tasks[1]!.answer();
    await vi.advanceTimersByTimeAsync(100);
    expect(quiet).toBe(true);
  });

  it('says so when a write is still on its way at the limit, rather than let the reader through', async () => {
    const { engine, registry } = stage();
    const writes = watchViewWrites(registry);
    engine.setFormFieldState();
    const quiet = writes.quiet(10_000);
    await vi.advanceTimersByTimeAsync(10_100);
    await expect(quiet).resolves.toBe(false);
  });

  it('is quiet at once when nothing was asked, and hands the engine its own calls back', async () => {
    const { engine, registry } = stage();
    const before = engine.setFormFieldState;
    const writes = watchViewWrites(registry);
    const quiet = writes.quiet(1000);
    await vi.advanceTimersByTimeAsync(10);
    await expect(quiet).resolves.toBe(true);
    expect(engine.setFormFieldState).not.toBe(before);
    writes.uninstall();
    expect(engine.setFormFieldState).toBe(before);
  });

  // What the view's file is read by: untouched, it is the bytes it was given.
  it('knows a document nothing was asked of but to be read, from one that may have changed', () => {
    class Engine {
      renderPage(_doc: unknown) {
        return task();
      }
      getPageAnnotations(_doc: unknown) {
        return task();
      }
      setFormFieldValue(_doc: unknown) {
        return task();
      }
      /** A call this code has never heard of, as a later EmbedPDF may add. */
      straightenPage(_doc: unknown) {
        return task();
      }
      tidyEverything() {
        return task();
      }
    }
    const engine = new Engine();
    const writes = watchViewWrites({ getEngine: () => engine } as unknown as PluginRegistry);
    engine.renderPage({ id: 'a' });
    engine.getPageAnnotations({ id: 'a' });
    expect(writes.touched('a')).toBe(false);
    engine.setFormFieldValue({ id: 'a' });
    expect(writes.touched('a')).toBe(true);
    expect(writes.touched('b')).toBe(false);
    engine.straightenPage({ id: 'b' });
    expect(writes.touched('b')).toBe(true);
    expect(writes.touched('c')).toBe(false);
    engine.tidyEverything();
    expect(writes.touched('c')).toBe(true);
  });
});
