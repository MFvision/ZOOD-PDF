import { describe, expect, it } from 'vitest';
import { createSaveTurns } from './saveTurns';
import type { SaveTurn } from './saveTurns';

/** A Save that takes the file as it is now and ends when it is told to. */
function held() {
  let end: (saved: boolean) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const ended = new Promise<boolean>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { ended, end: (saved: boolean) => end(saved), fail: (error: Error) => fail(error) };
}

/** As the app saves: nothing is written again that the Save before has just dealt with. */
function app() {
  const turns = createSaveTurns();
  const panels: number[] = [];
  let file = 1;
  const press = (key: string, panel: Promise<boolean>) =>
    turns(key, async ({ before, took }: SaveTurn) => {
      took(file);
      if (before?.generation === file) return before.saved;
      panels.push(file);
      return panel;
    });
  return { press, panels, change: () => (file += 1) };
}

describe('Save pressed while a Save is under way', () => {
  it('asks once, and every press has the same answer', async () => {
    const { press, panels } = app();
    const first = held();
    const all = [press('1', first.ended), press('1', Promise.resolve(false)), press('1', Promise.resolve(false))];
    first.end(true);
    expect(await Promise.all(all)).toEqual([true, true, true]);
    expect(panels).toEqual([1]);
  });

  it('cancelled once is cancelled for both, and the next press asks again', async () => {
    const { press, panels } = app();
    const first = held();
    const both = [press('1', first.ended), press('1', Promise.resolve(true))];
    first.end(false);
    expect(await Promise.all(both)).toEqual([false, false]);
    expect(await press('1', Promise.resolve(true))).toBe(true);
    expect(panels).toEqual([1, 1]);
  });

  it('writes the change made between two presses, and a third press adds nothing', async () => {
    const { press, panels, change } = app();
    const first = held();
    const one = press('1', first.ended);
    change();
    const two = press('1', Promise.resolve(true));
    const three = press('1', Promise.resolve(false));
    first.end(true);
    expect(await Promise.all([one, two, three])).toEqual([true, true, true]);
    expect(panels).toEqual([1, 2]);
  });

  it('does not hold up another document', async () => {
    const { press, panels } = app();
    const first = held();
    const one = press('1', first.ended);
    expect(await press('2', Promise.resolve(true))).toBe(true);
    first.end(true);
    expect(await one).toBe(true);
    expect(panels).toEqual([1, 1]);
  });

  it('goes on after one that failed', async () => {
    const { press } = app();
    const first = held();
    const one = press('1', first.ended);
    const two = press('1', Promise.resolve(true));
    first.fail(new Error('E_IO'));
    await expect(one).rejects.toThrow('E_IO');
    // The same file: the first has said what went wrong.
    expect(await two).toBe(false);
    expect(await press('1', Promise.resolve(true))).toBe(true);
  });

  it('a press after it has ended is a Save of its own', async () => {
    const { press, panels } = app();
    await press('1', Promise.resolve(true));
    await press('1', Promise.resolve(true));
    expect(panels).toEqual([1, 1]);
  });
});
