import { useSyncExternalStore } from 'react';

/** Whether this window has the macOS app's own toolbar now (useNativeToolbar.ts sets it). */
let on = false;
const listeners = new Set<() => void>();

export function setNativeToolbarOn(next: boolean): void {
  if (next === on) return;
  on = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNativeToolbarOn(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => on,
    () => false,
  );
}
