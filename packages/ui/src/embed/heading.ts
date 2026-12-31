import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';

/** The page the view is on its way to: set by `journeys.ts`, read by `watch` in `embedControl.ts`. */
interface Heading {
  page: number | null;
  over: Set<() => void>;
}
const headings = new WeakMap<PluginRegistry, Heading>();
export const headingOf = (registry: PluginRegistry): Heading => {
  const known = headings.get(registry) ?? { page: null, over: new Set() };
  headings.set(registry, known);
  return known;
};

/** The page the view is on its way to; null when it is at rest. */
export function headingFor(registry: PluginRegistry): number | null {
  return headingOf(registry).page;
}

/** Calls `listener` each time a journey ends, arrived or not. Returns the unsubscribe. */
export function onJourneyOver(registry: PluginRegistry, listener: () => void): () => void {
  const { over } = headingOf(registry);
  over.add(listener);
  return () => over.delete(listener);
}
