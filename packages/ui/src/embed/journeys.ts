import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';
import { headingOf } from './heading';

/**
 * A page asked for is reached, though the view changes size on the way.
 *
 * EmbedPDF scrolls to a page, which takes a second or more in a long file. A
 * tool opened meanwhile, or the search closed, makes the view narrower or
 * wider; the zoom is fitted again around wherever the view is at that moment,
 * and the journey ended there: page 233 on screen, 420 in the toolbar, and
 * the next mark on another page than it said (2026-12-31). EmbedPDF's own
 * word for being on the way is no guide: it is over at the first tenth of a
 * second without a scroll event, which a long file has at the start.
 *
 * So the page is gone to again, at once, after each change of zoom until the
 * view has come to rest, or the person moves it.
 *
 * Until then the page is the one being gone to. EmbedPDF says it at once, and
 * then, when anything moves the view a little (a zoom fitted again), the page
 * it is still passing: the page box went 2, 1, 2, and what a phone had drawn
 * for page 2 was cleared (`remote-desk.spec.ts`, 2026-12-31). `heading.ts`
 * holds it, for `watch` (embedControl.ts) to follow the page by.
 */

/** The view is at rest when nothing has scrolled for this long. */
const REST_MS = 400;
/** The first movement may take longer: the pages on the way are being drawn. */
const START_MS = 1500;
/** The keys that move the view: pressed, the person is going somewhere else. */
const MOVING_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);

interface Destination {
  pageNumber: number;
  behavior?: ScrollBehavior;
}
interface ScrollPlugin {
  /** Next and previous do not go through `scrollToPage`. */
  scrollToNextPage?(behavior?: ScrollBehavior, documentId?: string): void;
  scrollToPreviousPage?(behavior?: ScrollBehavior, documentId?: string): void;
  /** Every way to a page goes through it: links, bookmarks, search results, Go to page. */
  scrollToPage(to: Destination, documentId?: string): void;
}
type On<T> = (listener: (event: T) => void) => () => void;

export function installJourneys(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('scroll') as unknown as ScrollPlugin | null;
  const viewport = capability<{ onScrollChange?: On<{ documentId: string }> }>(registry, 'viewport');
  const zoom = capability<{ onZoomChange?: On<{ documentId: string }> }>(registry, 'zoom');
  const scroll = capability<{ getCurrentPage?(): number; onPageChange?: On<{ documentId: string; pageNumber: number }> }>(registry, 'scroll');
  const documents = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager');
  if (typeof plugin?.scrollToPage !== 'function') return () => undefined;

  let going: { to: Destination; documentId: string; from: number } | null = null;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const heading = headingOf(registry);
  const stop = () => {
    clearTimeout(rest);
    if (!going) return;
    going = null;
    heading.page = null;
    for (const listener of heading.over) listener();
  };
  const currentPage = (): number => {
    try {
      return scroll?.getCurrentPage?.() ?? 1;
    } catch {
      return 1;
    }
  };
  const restIn = (wait: number) => {
    clearTimeout(rest);
    rest = setTimeout(stop, wait);
  };

  const original = plugin.scrollToPage;
  const travelling = (to: Destination, documentId?: string) => {
    const id = documentId ?? documents?.getActiveDocumentId();
    // Set out again on the way: it is still coming from where it was.
    going = id ? { to, documentId: id, from: going?.from ?? currentPage() } : null;
    heading.page = going ? to.pageNumber : null;
    restIn(START_MS);
    original.call(plugin, to, documentId);
  };
  plugin.scrollToPage = travelling;
  const { scrollToNextPage, scrollToPreviousPage } = plugin;
  const turning = (turn: typeof scrollToNextPage) =>
    turn &&
    ((behavior?: ScrollBehavior, documentId?: string) => {
      stop();
      turn.call(plugin, behavior, documentId);
    });
  const next = turning(scrollToNextPage);
  const previous = turning(scrollToPreviousPage);
  if (next) plugin.scrollToNextPage = next;
  if (previous) plugin.scrollToPreviousPage = previous;

  const subscriptions = [
    viewport?.onScrollChange?.((event) => {
      if (going?.documentId === event.documentId) restIn(REST_MS);
    }),
    zoom?.onZoomChange?.((event) => {
      if (going?.documentId !== event.documentId) return;
      restIn(REST_MS);
      original.call(plugin, { ...going.to, behavior: 'instant' }, going.documentId);
    }),
    // Another page than the ones on the way: somebody went there.
    scroll?.onPageChange?.((event) => {
      if (going?.documentId !== event.documentId) return;
      const { from, to } = going;
      if (event.pageNumber < Math.min(from, to.pageNumber) || event.pageNumber > Math.max(from, to.pageNumber)) stop();
    }),
  ];

  const onKey = (event: KeyboardEvent) => {
    if (MOVING_KEYS.has(event.key)) stop();
  };
  // A press on the pages or their scroll bar; one on the toolbar leaves the journey be.
  const onPress = (event: Event) => {
    if (event.target instanceof Element && event.target.localName === 'embedpdf-container') stop();
  };
  const listen = { capture: true, passive: true };
  window.addEventListener('wheel', stop, listen);
  window.addEventListener('touchmove', stop, listen);
  window.addEventListener('pointerdown', onPress, listen);
  window.addEventListener('keydown', onKey, listen);
  return () => {
    stop();
    if (plugin.scrollToPage === travelling) plugin.scrollToPage = original;
    if (next && plugin.scrollToNextPage === next) plugin.scrollToNextPage = scrollToNextPage;
    if (previous && plugin.scrollToPreviousPage === previous) plugin.scrollToPreviousPage = scrollToPreviousPage;
    subscriptions.forEach((unsubscribe) => unsubscribe?.());
    window.removeEventListener('wheel', stop, listen);
    window.removeEventListener('touchmove', stop, listen);
    window.removeEventListener('pointerdown', onPress, listen);
    window.removeEventListener('keydown', onKey, listen);
  };
}
