import type { RemoteDocument } from '../core/client';
import type { RenderedPageData } from '../core/types';

/**
 * The pages Present mode and the phone need drawn, one at a time and the most
 * urgent first.
 *
 * The engine draws one page after another and cannot be stopped in the middle
 * of one. A slide with colour gradients (most of what AI tools and design
 * programs make) takes it seconds, not milliseconds, so asking for every size
 * the window passes through on its way to full screen, and for the phone's
 * strip of pages beside them, left the audience in front of a black screen
 * for half a minute (2026-12-31). Here a request that is no longer wanted is
 * dropped before it reaches the engine, and what the audience sees goes ahead
 * of what the phone shows.
 */

/** Lower is sooner. */
export const URGENCY = {
  /** The page on the big screen, quickly and softly. */
  draft: 0,
  /** The pages beside it, the same way, so turning to them is instant. */
  beside: 1,
  /** The page on the big screen, sharp. */
  sharp: 2,
  /** The phone's own pictures. */
  phone: 3,
} as const;

/** A drawn page, and how long the engine took over it. */
export type DrawnPage = RenderedPageData & { ms: number };

interface Wanted {
  index: number;
  scale: number;
  urgency: number;
  signal: AbortSignal | undefined;
  resolve: (picture: DrawnPage | null) => void;
  reject: (error: unknown) => void;
}

export class PageQueue {
  private readonly waiting: Wanted[] = [];
  private running = false;

  constructor(private readonly doc: Pick<RemoteDocument, 'render_page'>) {}

  /** The page drawn at `scale`; `null` when `signal` said, before its turn came, that nobody wants it. */
  draw(index: number, scale: number, urgency: number, signal?: AbortSignal): Promise<DrawnPage | null> {
    return new Promise((resolve, reject) => {
      this.waiting.push({ index, scale, urgency, signal, resolve, reject });
      // Everything asked for in the same breath is there before the first is picked.
      queueMicrotask(() => void this.run());
    });
  }

  private next(): Wanted | undefined {
    let best = -1;
    for (let i = 0; i < this.waiting.length; i += 1) {
      const one = this.waiting[i];
      const leader = this.waiting[best];
      if (one && (!leader || one.urgency < leader.urgency)) best = i;
    }
    return best < 0 ? undefined : this.waiting.splice(best, 1)[0];
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    for (let one = this.next(); one; one = this.next()) {
      if (one.signal?.aborted) {
        one.resolve(null);
        continue;
      }
      try {
        const began = performance.now();
        const picture = await this.doc.render_page(one.index, one.scale);
        one.resolve({ ...picture, ms: performance.now() - began });
      } catch (error) {
        one.reject(error);
      }
    }
    this.running = false;
  }
}

const queues = new WeakMap<object, PageQueue>();

/** The one queue of `doc`: Present mode and the phone share it. */
export function pageQueue(doc: RemoteDocument): PageQueue {
  let queue = queues.get(doc);
  if (!queue) {
    queue = new PageQueue(doc);
    queues.set(doc, queue);
  }
  return queue;
}
