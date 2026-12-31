import { expect, it, vi } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { installSteadyZoom } from './steadyZoom';

function viewer(fits: number, gated = false) {
  const recalcAuto = vi.fn();
  const zoom = {
    recalcAuto,
    computeZoomForMode: () => fits,
    getDocumentState: () => ({ zoomLevel: 'fit-width', currentZoomLevel: 1.428 }),
  };
  const viewport = { provides: () => ({ forDocument: () => ({ getMetrics: () => ({}), isGated: () => gated }) }) };
  const registry = { getPlugin: (id: string) => (id === 'zoom' ? zoom : id === 'viewport' ? viewport : null) } as unknown as PluginRegistry;
  return { registry, zoom, recalcAuto };
}

it('a view whose zoom comes out the same is not zoomed, nor scrolled, again', () => {
  const view = viewer(1.42873);
  const stop = installSteadyZoom(view.registry);
  view.zoom.recalcAuto('doc', 1);
  expect(view.recalcAuto).not.toHaveBeenCalled();
  stop();
  view.zoom.recalcAuto('doc', 1);
  expect(view.recalcAuto).toHaveBeenCalledTimes(1);
});

it('a wider view, and a file not drawn yet, are fitted', () => {
  for (const view of [viewer(1.5), viewer(1.42873, true)]) {
    installSteadyZoom(view.registry);
    view.zoom.recalcAuto('doc', 1);
    expect(view.recalcAuto).toHaveBeenCalledWith('doc', 1);
  }
});
