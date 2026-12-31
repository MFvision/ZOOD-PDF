import { afterEach, describe, expect, it, vi } from 'vitest';
import { changesUnderWay } from './underWay';

describe('changes under way', () => {
  it('lets a save wait for an edit still finding its font', async () => {
    const changes = changesUnderWay();
    let file = 'before';
    let finish = () => {};
    void changes.track(new Promise<void>((resolve) => (finish = () => ((file = 'after'), resolve()))));
    const saved = changes.settled().then(() => file);
    finish();
    expect(await saved).toBe('after');
  });

  it('does not hold a save on a change that failed, or after the changes are done', async () => {
    const changes = changesUnderWay();
    await changes.track(Promise.reject(new Error('E_EDIT'))).catch(() => undefined);
    await changes.track(Promise.resolve(1));
    await expect(changes.settled()).resolves.toBeUndefined();
  });
});

describe('changes under way, waited for within a bound', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers yes once the changes have ended, and at once when there are none', async () => {
    const changes = changesUnderWay();
    await expect(changes.settledWithin(1000)).resolves.toBe(true);
    let finish = () => {};
    void changes.track(new Promise<void>((resolve) => (finish = resolve)));
    const settled = changes.settledWithin(60_000);
    finish();
    await expect(settled).resolves.toBe(true);
  });

  it('answers no when a change is still under way past the bound, and goes on answering', async () => {
    vi.useFakeTimers();
    const changes = changesUnderWay();
    // An edit fetching its font over a dead network: it never ends.
    void changes.track(new Promise<void>(() => {}));
    let answer: boolean | null = null;
    void changes.settledWithin(5000).then((settled) => (answer = settled));
    await vi.advanceTimersByTimeAsync(4999);
    expect(answer).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe(false);
    // Asked again, it waits again: nothing is remembered of the first answer.
    let again: boolean | null = null;
    void changes.settledWithin(100).then((settled) => (again = settled));
    await vi.advanceTimersByTimeAsync(100);
    expect(again).toBe(false);
  });

  it('counts a failed change as ended', async () => {
    const changes = changesUnderWay();
    void changes.track(Promise.reject(new Error('E_EDIT'))).catch(() => undefined);
    await expect(changes.settledWithin(1000)).resolves.toBe(true);
  });
});

describe('the changes of a document that has left the screen', () => {
  it('are not waited for any more, though they never end', async () => {
    const changes = changesUnderWay();
    void changes.track(new Promise<void>(() => {}));
    changes.forget();
    await expect(changes.settled()).resolves.toBeUndefined();
    await expect(changes.settledWithin(1000)).resolves.toBe(true);
  });

  it('leave the next document its own: a change made after is waited for as before', async () => {
    const changes = changesUnderWay();
    void changes.track(new Promise<void>(() => {}));
    changes.forget();
    let file = 'before';
    let finish = () => {};
    void changes.track(new Promise<void>((resolve) => (finish = () => ((file = 'after'), resolve()))));
    const saved = changes.settled().then(() => file);
    finish();
    expect(await saved).toBe('after');
  });

  it('ending late, after the next document has changes of its own, takes none of those away', async () => {
    const changes = changesUnderWay();
    let endOld = () => {};
    const old = changes.track(new Promise<void>((resolve) => (endOld = resolve)));
    changes.forget();
    let endNew = () => {};
    void changes.track(new Promise<void>((resolve) => (endNew = resolve)));
    endOld();
    await old;
    let settled = false;
    void changes.settled().then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    endNew();
    await changes.settled();
    await Promise.resolve();
    expect(settled).toBe(true);
  });
});

describe('changes made in turn', () => {
  /** A change that ends when told to, and notes when it started. */
  const slow = (name: string, started: string[]) => {
    let end = () => {};
    let fail = () => {};
    const change = () => {
      started.push(name);
      return new Promise<string>((resolve, reject) => {
        end = () => resolve(name);
        fail = () => reject(new Error(name));
      });
    };
    return { change, end: () => end(), fail: () => fail() };
  };
  const breath = async () => {
    for (let n = 0; n < 6; n += 1) await Promise.resolve();
  };

  it('start one after another, in the order they were asked for', async () => {
    const changes = changesUnderWay();
    const started: string[] = [];
    const [move, undo] = [slow('move', started), slow('undo', started)];
    const first = changes.inTurn(move.change);
    const second = changes.inTurn(undo.change);
    await breath();
    expect(started).toEqual(['move']);
    move.end();
    expect(await first).toBe('move');
    await breath();
    expect(started).toEqual(['move', 'undo']);
    undo.end();
    expect(await second).toBe('undo');
  });

  it('are waited for by a save from the moment they are asked for, those still waiting too', async () => {
    const changes = changesUnderWay();
    const [move, larger] = [slow('move', []), slow('larger', [])];
    void changes.inTurn(move.change);
    void changes.inTurn(larger.change);
    let saved = false;
    void changes.settled().then(() => (saved = true));
    await breath();
    move.end();
    await breath();
    expect(saved).toBe(false);
    larger.end();
    await breath();
    expect(saved).toBe(true);
  });

  it('one that fails says so to whoever asked, and the next has its turn', async () => {
    const changes = changesUnderWay();
    const started: string[] = [];
    const [bad, good] = [slow('bad', started), slow('good', started)];
    const failed = changes.inTurn(bad.change);
    const made = changes.inTurn(good.change);
    await breath();
    bad.fail();
    await expect(failed).rejects.toThrow('bad');
    await breath();
    good.end();
    await expect(made).resolves.toBe('good');
  });

  it('do not wait for those of a document that has left the screen', async () => {
    const changes = changesUnderWay();
    void changes.inTurn(() => new Promise<void>(() => {}));
    changes.forget();
    await expect(changes.inTurn(() => Promise.resolve('next'))).resolves.toBe('next');
  });
});
