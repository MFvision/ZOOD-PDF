import { onlyLogged } from './failures';

/**
 * More than one window of ZOOD (the desktop's document windows, a browser's
 * tabs) keep their things in the same place on this device. What one of them
 * takes away for good the others are told of, or one of them writes it back:
 * a Library open in a second window had the words of a file redacted in the
 * first, and wrote them into the index again with the next file it read
 * (2027-01-01).
 */
export type WindowsNews =
  /** The file at this path was saved with something taken out of it for good. */
  | { what: 'takenOut'; path: string }
  /** These copies for after a crash are gone. */
  | { what: 'copiesGone'; keys: string[] };

const CHANNEL = 'zood-windows';
const listeners = new Set<(news: WindowsNews) => void>();
let channel: BroadcastChannel | null = null;

function isNews(value: unknown): value is WindowsNews {
  const news = value as Partial<{ what: string; path: unknown; keys: unknown }> | null;
  if (news?.what === 'takenOut') return typeof news.path === 'string';
  return news?.what === 'copiesGone' && Array.isArray(news.keys) && news.keys.every((key) => typeof key === 'string');
}

/** The one channel, where there is one: without it each window is on its own, as it was. */
function windows(): BroadcastChannel | null {
  if (channel || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (isNews(data)) for (const listener of listeners) listener(data);
  };
  return channel;
}

/** Tells the other windows; this one's own listeners are not called. */
export function tellOtherWindows(news: WindowsNews): void {
  windows()?.postMessage(news);
}

/** What another window tells; the answer stops listening. */
export function onOtherWindows(listener: (news: WindowsNews) => void): () => void {
  windows();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `work` while no other window does the same: reading something kept whole, changing it, and writing it back. */
export function oneWindowAtATime<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  return locks ? (locks.request(`zood-${name}`, work) as Promise<T>) : work();
}

/* ---- Which windows are open now ------------------------------------------ */

const RUN_LOCK = 'zood-run:';

/** Says that the window of `run` is open, for as long as it is. */
export function thisWindowIs(run: string): void {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  void locks?.request(RUN_LOCK + run, () => new Promise(() => undefined)).catch(onlyLogged('saying that this window is open'));
}

/** The runs of the windows open now, or null where that cannot be told. */
export async function runsOpen(): Promise<Set<string> | null> {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  if (!locks) return null;
  const { held = [] } = await locks.query();
  return new Set(held.flatMap(({ name }) => (name?.startsWith(RUN_LOCK) ? [name.slice(RUN_LOCK.length)] : [])));
}
