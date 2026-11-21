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

/**
 * Where a full-height glass side panel ends on the window's left, in points from the left edge
 * (styles/nativeGlass.ts sets it), or null with none: the toolbar starts clear of it.
 */
let panelEdge: number | null = null;

export function setTallPanelEdge(next: number | null): void {
  if (next === panelEdge) return;
  panelEdge = next;
  listeners.forEach((listener) => listener());
}

export function useTallPanelEdge(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => panelEdge,
    () => null,
  );
}

/**
 * Whether an open window still stands the other way from the look just chosen (the system's
 * toolbar comes and goes with the windows made after the choice): Settings says so.
 */
let lookPending = false;

export function setGlassLookPending(next: boolean): void {
  if (next === lookPending) return;
  lookPending = next;
  listeners.forEach((listener) => listener());
}

export function useGlassLookPending(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => lookPending,
    () => false,
  );
}
