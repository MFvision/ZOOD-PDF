import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';

/**
 * A view that changes size without changing the zoom stays where it is.
 *
 * With the zoom fitted to the width (how a file opens), EmbedPDF fits it again
 * 150 ms after every change of the view's size, and then scrolls to where it
 * last knew the view to be. A message coming up above the pages makes the view
 * less tall and leaves the zoom as it was, so nothing needed doing: but the
 * scroll of that moment broke off a jump to a page, or took back a turn of the
 * wheel (break-test, 2026-12-31; three messages come up as a file is opened).
 */

interface ZoomPlugin {
  // Private in 2.15.1 (pinned): without them EmbedPDF is left as it is.
  recalcAuto?(documentId: string, focus: unknown): void;
  computeZoomForMode?(documentId: string, mode: unknown, metrics: object): number | false;
  getDocumentState?(documentId: string): { zoomLevel: unknown; currentZoomLevel: number } | undefined;
}

export function installSteadyZoom(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('zoom') as unknown as ZoomPlugin | null;
  const viewport = capability<{ forDocument(id: string): { getMetrics(): object; isGated(): boolean } }>(registry, 'viewport');
  const original = plugin?.recalcAuto;
  if (!plugin || !original || !plugin.computeZoomForMode || !viewport) return () => undefined;

  /** The zoom would come out as it is. */
  const unchanged = (documentId: string): boolean => {
    try {
      const state = plugin.getDocumentState?.(documentId);
      const view = viewport.forDocument(documentId);
      // Not drawn yet: its first zoom is what lets it be.
      if (!state || view.isGated()) return false;
      const zoom = plugin.computeZoomForMode?.(documentId, state.zoomLevel, view.getMetrics());
      // To a thousandth, as EmbedPDF sets it.
      return typeof zoom === 'number' && Math.floor(zoom * 1000) / 1000 === state.currentZoomLevel;
    } catch {
      return false;
    }
  };
  const steady = (documentId: string, focus: unknown) => {
    if (!unchanged(documentId)) original.call(plugin, documentId, focus);
  };
  plugin.recalcAuto = steady;
  return () => {
    if (plugin.recalcAuto === steady) plugin.recalcAuto = original;
  };
}
