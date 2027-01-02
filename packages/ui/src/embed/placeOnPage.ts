import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';

/**
 * Where on a page the view stands, so a tab come back to is where it was left.
 *
 * A tab kept only its page, and coming back went to the top of it: halfway
 * down page 3 when another file was looked at, and the line being read was
 * gone (L153, 2027-01-01). The place is the point of the page in the view's
 * top left corner, in points of the page as it is stored: that is what
 * EmbedPDF's own way to a page takes, so it holds at any zoom and in any turn
 * of the page.
 */
export interface PagePlace {
  x: number;
  y: number;
}

interface Point {
  x: number;
  y: number;
}

/** From here to the page's own start, in pixels, the view stands at its start. */
const START_PX = 2;
/** The first page's start: what is above it is only the margin. */
const FIRST_START_PX = 12;

/**
 * The point of a page shown at `view`, by the way that leads there: `wayTo`
 * says where the view goes for a point, and is the same for every point but
 * for how far along and down it lies.
 */
export function placeAt(view: Point, wayTo: (at: Point) => Point | null): PagePlace | null {
  const origin = wayTo({ x: 0, y: 0 });
  const along = wayTo({ x: 1, y: 0 });
  const down = wayTo({ x: 0, y: 1 });
  if (!origin || !along || !down) return null;
  const from = { x: view.x - origin.x, y: view.y - origin.y };
  const part = (to: Point) => {
    const step = { x: to.x - origin.x, y: to.y - origin.y };
    const length = step.x ** 2 + step.y ** 2;
    // A page whole on screen in "One page at a time" has one place for every point.
    return length > 0 ? (from.x * step.x + from.y * step.y) / length : 0;
  };
  const place = { x: part(along), y: part(down) };
  return Number.isFinite(place.x) && Number.isFinite(place.y) ? place : null;
}

interface Strategy {
  getScrollPositionForPage(page: number, items: unknown, scale: number, rotation: number, at?: Point): Point | null;
}

interface ScrollPlugin {
  // Private in 2.15.1 (pinned): without them only the page is kept, as before.
  getStrategy?(documentId: string): Strategy;
  getDocumentState?(documentId: string): { virtualItems: unknown } | null;
  getCoreDocument?(documentId: string): { scale: number; rotation: number; document?: { pages: { rotation?: number }[] } | null } | null;
}

interface Viewport {
  forDocument(documentId: string): { getMetrics(): { scrollLeft: number; scrollTop: number; clientHeight: number } };
}

/** Where on `page` the view of the file on screen stands, or null when that is the page's start, or cannot be told. */
export function placeOnPage(registry: PluginRegistry, page: number): PagePlace | null {
  try {
    const plugin = registry.getPlugin('scroll') as unknown as ScrollPlugin | null;
    const id = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager')?.getActiveDocumentId();
    const viewport = capability<Viewport>(registry, 'viewport');
    if (!plugin || !id || !viewport) return null;
    const strategy = plugin.getStrategy?.(id);
    const items = plugin.getDocumentState?.(id)?.virtualItems;
    const core = plugin.getCoreDocument?.(id);
    const view = viewport.forDocument(id).getMetrics();
    if (!strategy || !items || !core || !(view.clientHeight > 0)) return null;
    // As EmbedPDF counts it on its way to a page: the page's own turn and the view's.
    const rotation = ((core.document?.pages[page - 1]?.rotation ?? 0) + core.rotation) % 4;
    const wayTo = (at?: Point) => strategy.getScrollPositionForPage(page, items, core.scale, rotation, at);
    const start = wayTo();
    if (!start) return null;
    const below = view.scrollTop - start.y;
    if (Math.abs(below) <= START_PX || (page === 1 && below < 0 && below >= -FIRST_START_PX)) return null;
    return placeAt({ x: view.scrollLeft, y: view.scrollTop }, wayTo);
  } catch {
    // No file in the view yet, or closed meanwhile.
    return null;
  }
}
