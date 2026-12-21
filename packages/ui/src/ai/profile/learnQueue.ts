import { useSyncExternalStore } from 'react';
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

let found: Found | null = null;
const listeners = new Set<() => void>();

export function offerLessons(next: Found | null): void {
  found = next && next.lessons.length > 0 ? next : null;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => found;

export function useFound(): Found | null {
  return useSyncExternalStore(subscribe, read, read);
}
