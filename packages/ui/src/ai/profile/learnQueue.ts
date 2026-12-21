import type { Lesson } from './learn';

/**
 * Details found outside a form — said in the chat, or read from documents the
 * person picked — waiting for the one card that asks "Remember these?".
 * Nothing here is kept: it is only what the card will show.
 */
export interface Found {
  from: 'chat' | 'documents';
  /** The file the details were read from, when it is one file. */
  file?: string;
  lessons: Lesson[];
}

const listeners = new Set<(found: Found) => void>();

/** Hands details to the card (it is always there, in the window); with no lessons, nothing is asked. */
export function offerLessons(next: Found): void {
  if (next.lessons.length === 0) return;
  for (const listener of listeners) listener(next);
}

/** Calls `listener` with each batch of details offered. Returns the unsubscribe. */
export function watchFound(listener: (found: Found) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
