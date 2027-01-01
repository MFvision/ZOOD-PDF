import { describe, expect, it } from 'vitest';
import type { RenderedPageData } from '../core/types';
import { PageQueue, URGENCY } from './pageQueue';

const picture = { width: 1, height: 1, rgba: new Uint8ClampedArray(4) } as RenderedPageData;

/** An engine that finishes a page only when told to. */
function slowEngine() {
  const asked: number[] = [];
  const finish: ((error?: Error) => void)[] = [];
  const queue = new PageQueue({
    render_page: (index: number) => {
      asked.push(index);
      return new Promise<RenderedPageData>((resolve, reject) => finish.push((error) => (error ? reject(error) : resolve(picture))));
    },
  });
  return { asked, finish, queue };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('PageQueue', () => {
  it('gives the engine one page at a time, the big screen before the phone', async () => {
    const { asked, finish, queue } = slowEngine();
    for (const strip of [10, 11, 12]) void queue.draw(strip, 1, URGENCY.phone);
    void queue.draw(5, 1, URGENCY.sharp);
    void queue.draw(5, 0.2, URGENCY.draft);
    await settle();
    expect(asked).toEqual([5]);
    finish[0]?.();
    await settle();
    expect(asked).toEqual([5, 5]);
    finish[1]?.();
    await settle();
    expect(asked).toEqual([5, 5, 10]);
  });

  it('never draws what is no longer wanted by the time its turn comes', async () => {
    const { asked, finish, queue } = slowEngine();
    const first = queue.draw(0, 1, URGENCY.sharp);
    await settle();
    const stops = [1, 2, 3].map(() => new AbortController());
    const dropped = stops.map((stop, i) => queue.draw(i + 1, 1, URGENCY.sharp, stop.signal));
    const last = queue.draw(9, 1, URGENCY.sharp);
    stops.forEach((stop) => stop.abort());
    finish[0]?.();
    expect(await first).toMatchObject(picture);
    expect(await Promise.all(dropped)).toEqual([null, null, null]);
    await settle();
    expect(asked).toEqual([0, 9]);
    finish[1]?.();
    expect(await last).toMatchObject(picture);
  });

  it('goes on after a page that could not be drawn', async () => {
    const { finish, queue } = slowEngine();
    const bad = queue.draw(0, 1, URGENCY.sharp);
    const good = queue.draw(1, 1, URGENCY.sharp);
    await settle();
    finish[0]?.(new Error('E_RENDER'));
    await expect(bad).rejects.toThrow('E_RENDER');
    await settle();
    finish[1]?.();
    expect(await good).toMatchObject(picture);
  });
});
