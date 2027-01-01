import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';

/**
 * The view is about to be given the same file again with the same pages in
 * it, something on them changed: it comes back scrolled to where it was. By
 * page alone it came back to the top of the page, and a person redacting one
 * name after another had to find the line again each time (2027-01-01).
 */
interface Place {
  scrollLeft: number;
  scrollTop: number;
  scrollHeight: number;
}

/** How long a file may take to load and be laid out; a long one on a slow computer needs many seconds. */
const WAIT_MS = 30_000;
/** Once back in place, how long it is held there: the file's own zoom is set a moment after it is laid out. */
const HOLD_MS = 400;
/** How long it is sent there while it does not arrive: the last page may end sooner now. */
const TRY_MS = 3_000;
/** Less than this apart is the same place. */
const NEAR_PX = 2;
/** Two zooms that are one but for the rounding. */
const near = (a: number, b: number) => Math.abs(a - b) < 0.01 * Math.max(a, b);
/** What a person moves the view with. */
const MOVES = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;

export function keepPlace(registry: PluginRegistry): () => void {
  const documents = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager');
  const viewport = capability<{ forDocument(id: string): { getMetrics(): Place; scrollTo(to: { x: number; y: number; behavior: ScrollBehavior }): void } }>(registry, 'viewport');
  const zoom = capability<{ forDocument?(id: string): { getState(): { currentZoomLevel?: number } } }>(registry, 'zoom');
  const scaleOf = (id: string) => zoom?.forDocument?.(id).getState().currentZoomLevel ?? 0;
  const before = documents?.getActiveDocumentId();
  if (!documents || !viewport || !before) return () => undefined;
  let was: Place;
  let scale: number;
  try {
    was = { ...viewport.forDocument(before).getMetrics() };
    scale = scaleOf(before);
  } catch {
    // Closed already: there is no place to keep.
    return () => undefined;
  }
  const until = Date.now() + WAIT_MS;
  let tried = 0;
  let held = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(next);
    for (const move of MOVES) window.removeEventListener(move, moves, true);
  };
  /** The person moves on: nothing is held, but a file not there yet still comes up where they were, not on page 1. */
  let moved = false;
  const moves = () => {
    moved = true;
    if (tried) stop();
  };
  const look = () => {
    const at = Date.now();
    if (at > until || (held > 0 && at - held > HOLD_MS) || (tried > 0 && at - tried > TRY_MS)) return stop();
    next = setTimeout(look, 16);
    try {
      const id = documents.getActiveDocumentId();
      if (!id) return;
      if (id === before) {
        // Still the old one on screen, which may be scrolled on.
        const now = viewport.forDocument(before).getMetrics();
        if (now.scrollHeight) was = { ...now };
        scale = scaleOf(before) || scale;
        return;
      }
      const view = viewport.forDocument(id);
      const is = view.getMetrics();
      // Not laid out yet, or not yet at the zoom it was at. The zoom is kept
      // in hundredths (1.628 comes back as 1.63), and the place follows it.
      // Not told by the height: EmbedPDF's own note of it may be an old one.
      const now = scaleOf(id);
      if (!is.scrollHeight || !near(now, scale)) return;
      tried = tried || at;
      const [x, y] = [(was.scrollLeft * now) / scale, (was.scrollTop * now) / scale];
      if (Math.abs(is.scrollTop - y) > NEAR_PX || Math.abs(is.scrollLeft - x) > NEAR_PX) view.scrollTo({ x, y, behavior: 'instant' });
      else held = held || at;
      if (moved) stop();
    } catch {
      // EmbedPDF does not have the new one yet.
    }
  };
  for (const move of MOVES) window.addEventListener(move, moves, { capture: true, passive: true });
  next = setTimeout(look, 0);
  return stop;
}
