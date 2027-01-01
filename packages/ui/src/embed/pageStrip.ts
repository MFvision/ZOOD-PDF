import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability, embedScroller } from './embedControl';

/**
 * "One page at a time" shows one page, in the middle of the window.
 *
 * That layout is EmbedPDF's sideways strip, each page fitted to the window
 * and the next one 10 points further. In a window wider than the page the
 * next page stood beside it: on a wide screen two whole pages, the page box
 * said 2 as the file opened, and Space went on by two (G14, 2026-12-31). So
 * the pages of the strip stand half a window apart and more: at the zoom that
 * fits a page, no other is in the window with it.
 *
 * The distances are EmbedPDF's own, in points of the page, so zooming in and
 * out works as before; they are measured again when the window, the pages or
 * their turn change, and the view then stays on its page.
 *
 * And a page gone to is looked at again once the view lies still. Several
 * things move the view in the same tenth of a second (a turn's glide, the jump
 * before it arriving late, a window made smaller), and the last to arrive won:
 * Home and the right arrow at once left page 2 up to 65 pixels beside the
 * middle, with the next page in the window, in half the tries (2026-12-31).
 */

/** The view lies still when nothing has moved it for this long. */
const REST_MS = 150;
/** Found in its place, the page is looked at once more after this long: on a slow computer the last jump comes late. */
const SURE_MS = 500;
/** How many times a page is brought back before it is left where it is. */
const MOST_TIMES = 6;

interface Size {
  width: number;
  height: number;
}

interface PageLayout {
  pageNumber: number;
  x: number;
  rotatedWidth: number;
}

export interface StripItem {
  x: number;
  offset: number;
  width: number;
  height: number;
  pageNumbers: number[];
  pageLayouts: PageLayout[];
}

interface Place {
  x: number;
  y: number;
}

interface JumpOptions {
  pageNumber: number;
  behavior?: ScrollBehavior;
  pageCoordinates?: Place;
  alignX?: number;
  alignY?: number;
}

interface ScrollState {
  strategy: string;
  virtualItems: StripItem[];
  currentPage: number;
}

interface View {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
}

interface Strategy {
  pageGap: number;
  viewportGap: number;
  getScrollPositionForPage(page: number, items: StripItem[], scale: number, rotation: unknown, at?: Place): Place | null;
}

interface ScrollPlugin {
  // Private in 2.15.1 (pinned): without them EmbedPDF is left as it is.
  computeLayout?(documentId: string, pages: { rotatedSize: Size }[][]): { virtualItems: StripItem[]; totalContentSize: Size; pageGap?: number };
  refreshDocumentLayout?(documentId: string): void;
  startPageChange?(documentId: string, page: number, behavior: ScrollBehavior): void;
  commitMetrics?(documentId: string, metrics: { currentPage: number }): void;
  scrollToPage?(options: JumpOptions, documentId?: string): void;
  getStrategy?(documentId: string): Strategy;
  getDocumentState?(documentId?: string): ScrollState | null;
  getCoreDocument?(documentId?: string): { scale: number } | null;
}

interface ZoomPlugin {
  computeZoomForMode?(documentId: string, mode: string, view: View): number | false;
}

interface ViewportPlugin {
  setViewportScrollMetrics?(documentId: string, metrics: { scrollLeft: number; scrollTop: number }): void;
}

interface Viewport {
  forDocument(documentId: string): { getMetrics(): View; scrollTo(to: Place & { behavior: ScrollBehavior }): void };
  getMetrics(): View;
  onViewportResize(listener: (event: { documentId: string }) => void): () => void;
  onScrollChange(listener: (event: { documentId: string }) => void): () => void;
}

const HORIZONTAL = 'horizontal';

/** The strip's distances, in points of the page: before the first page, between two, and after the last. */
export interface Spacing {
  lead: number;
  gap: number;
  trail: number;
}

/**
 * Distances that leave each page alone in a window `window` points wide:
 * between two pages at least half of what the narrowest leaves free, and at
 * the ends what puts the first and the last page in the middle. `margin` is
 * the strip's own edge, `plain` EmbedPDF's own distance, never made smaller.
 */
export function stripSpacing(widths: readonly number[], window: number, margin: number, plain: number): Spacing {
  const free = (width: number) => (window - width) / 2;
  const narrowest = widths.reduce((least, width) => Math.min(least, width), Infinity);
  return {
    lead: Math.max(0, free(widths[0] ?? window) - margin),
    gap: Math.max(plain, free(Math.min(narrowest, window)) + plain),
    trail: Math.max(0, free(widths[widths.length - 1] ?? window) - margin),
  };
}

/** The middle of a page along the strip, in points, or null when it is not in it. */
function middleOf(items: readonly StripItem[], page: number): number | null {
  const item = items.find((one) => one.pageNumbers.includes(page));
  const layout = item?.pageLayouts.find((one) => one.pageNumber === page);
  return item && layout ? item.x + layout.x + layout.rotatedWidth / 2 : null;
}

/** Whether a page is no wider than the window, at this zoom. */
function fits(items: readonly StripItem[], page: number, scale: number, view: View): boolean {
  const layout = items.find((one) => one.pageNumbers.includes(page))?.pageLayouts.find((one) => one.pageNumber === page);
  return !!layout && layout.rotatedWidth * scale <= view.clientWidth;
}

export function installPageStrip(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('scroll') as unknown as ScrollPlugin | null;
  const zoom = registry.getPlugin('zoom') as unknown as ZoomPlugin | null;
  const viewport = capability<Viewport>(registry, 'viewport');
  const views = registry.getPlugin('viewport') as unknown as ViewportPlugin | null;
  const layOut = plugin?.computeLayout;
  const refresh = plugin?.refreshDocumentLayout;
  const jump = plugin?.scrollToPage;
  const start = plugin?.startPageChange;
  const report = plugin?.commitMetrics;
  if (!plugin || !layOut || !refresh || !jump || !start || !report || !plugin.getStrategy || !plugin.getDocumentState || !plugin.getCoreDocument) return () => undefined;
  if (!zoom?.computeZoomForMode || !viewport || !views) return () => undefined;

  /** The window onto a document, or null while it has no size (not drawn yet, or a tab behind). */
  const viewOf = (documentId: string): View | null => {
    try {
      const view = viewport.forDocument(documentId).getMetrics();
      return view.clientWidth > 0 && view.clientHeight > 0 ? view : null;
    } catch {
      // Not in the viewer (yet, or any more).
      return null;
    }
  };
  const isStrip = (documentId?: string) => plugin.getDocumentState?.(documentId)?.strategy === HORIZONTAL;

  /** EmbedPDF's own distance between pages, before ours took its place. */
  const plainGap = new WeakMap<Strategy, number>();
  /** Where the view goes for a page: a page narrower than the window stands in its middle, a wider one starts at its edge as before. */
  const centred = new WeakSet<Strategy>();
  const centre = (strategy: Strategy, documentId: string) => {
    if (centred.has(strategy)) return;
    centred.add(strategy);
    const place = strategy.getScrollPositionForPage;
    strategy.getScrollPositionForPage = function (page, items, scale, rotation, at) {
      const to = place.call(this, page, items, scale, rotation, at);
      const view = viewOf(documentId);
      const middle = middleOf(items, page);
      if (!to || !view || middle === null || !fits(items, page, scale, view)) return to;
      const x = Math.max(0, middle * scale + this.viewportGap - view.clientWidth / 2);
      // Whole in height too: from the strip's top, not a few pixels down in its margin.
      const tallest = Math.max(...items.map((item) => item.height));
      return { x, y: tallest * scale <= view.clientHeight ? 0 : to.y };
    };
  };

  const strip: typeof layOut = function (documentId, pages) {
    const strategy = plugin.getStrategy?.(documentId);
    if (!strategy || !isStrip(documentId)) return layOut.call(plugin, documentId, pages);
    centre(strategy, documentId);
    const view = viewOf(documentId);
    const plain = plainGap.get(strategy) ?? strategy.pageGap;
    plainGap.set(strategy, plain);
    const scale = view ? zoom.computeZoomForMode?.(documentId, 'fit-page', view) : false;
    if (!view || !scale) {
      strategy.pageGap = plain;
      return { ...layOut.call(plugin, documentId, pages), pageGap: plain };
    }
    const widths = pages.map((row) => row.reduce((sum, page, at) => sum + page.rotatedSize.width + (at ? plain : 0), 0));
    const { lead, gap, trail } = stripSpacing(widths, view.clientWidth / scale, strategy.viewportGap / scale, plain);
    strategy.pageGap = gap;
    const layout = layOut.call(plugin, documentId, pages);
    return {
      virtualItems: layout.virtualItems.map((item) => ({ ...item, x: item.x + lead, offset: item.offset + lead })),
      totalContentSize: { ...layout.totalContentSize, width: layout.totalContentSize.width + lead + trail },
      // The state's own, which the drawing reads.
      pageGap: gap,
    };
  };

  /** The page last gone to, until it has come to rest in its place or the person moves the strip by hand. */
  let asked: { documentId: string; page: number; times: number; seen: boolean } | null = null;
  let look: ReturnType<typeof setTimeout> | undefined;
  const lookIn = (ms: number) => {
    clearTimeout(look);
    look = setTimeout(settle, ms);
  };
  const settle = () => {
    if (!asked) return;
    const { documentId, page } = asked;
    const state = plugin.getDocumentState?.(documentId);
    const scroller = embedScroller();
    const view = viewOf(documentId);
    const scale = plugin.getCoreDocument?.(documentId)?.scale;
    if (state?.strategy !== HORIZONTAL || !scroller || !view || !scale || asked.times >= MOST_TIMES) {
      asked = null;
      return;
    }
    if (!fits(state.virtualItems, page, scale, view)) {
      // Zoomed in, where it is read from its edge; or the zoom is still to follow the window.
      asked.times += 1;
      lookIn(SURE_MS);
      return;
    }
    const to = plugin.getStrategy?.(documentId).getScrollPositionForPage(page, state.virtualItems, scale, 0);
    const x = Math.min(to?.x ?? scroller.scrollLeft, scroller.scrollWidth - scroller.clientWidth);
    if (Math.abs(scroller.scrollLeft - x) > 1.5 || state.currentPage !== page) {
      asked.times += 1;
      asked.seen = false;
      start.call(plugin, documentId, page, 'instant');
      viewport.forDocument(documentId).scrollTo({ x, y: scroller.scrollTop, behavior: 'instant' });
      lookIn(REST_MS);
    } else if (asked.seen) asked = null;
    else {
      asked.seen = true;
      lookIn(SURE_MS);
    }
  };
  // Every way to a page begins here: the keys, the buttons, the page box, a link, a search result.
  const begin: typeof start = function (documentId, page, behavior) {
    asked = isStrip(documentId) ? { documentId, page, times: 0, seen: false } : null;
    if (asked) lookIn(REST_MS);
    start.call(plugin, documentId, page, behavior);
  };
  /**
   * Until the view rests on the page gone to, that page is the one the person is on, whatever the view passes.
   * A jump arriving late said the page before, and the next key counted from there: on a slow computer Page Up
   * and, a quarter of a second later, the right arrow came out as one key (G18, 2027-01-01).
   */
  const tell: typeof report = function (documentId, metrics) {
    const page = asked?.documentId === documentId ? asked.page : metrics.currentPage;
    report.call(plugin, documentId, page === metrics.currentPage ? metrics : { ...metrics, currentPage: page });
  };
  /** The strip moved by hand stays where it is left. */
  const byHand = (event: Event) => {
    if (!asked) return;
    // Up and down, the wheel turns the page (singlePage.ts).
    if (event instanceof WheelEvent && !event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const scroller = embedScroller();
    if (scroller && event.composedPath().includes(scroller)) asked = null;
  };
  const HANDS = ['wheel', 'pointerdown', 'touchstart'] as const;

  /** The width of the window each document was last laid out for. */
  const laidFor = new Map<string, number>();
  const relay: typeof refresh = function (documentId) {
    const before = plugin.getDocumentState?.(documentId);
    const wasStrip = before?.strategy === HORIZONTAL && laidFor.has(documentId);
    // Not the page the view reports while a turn is under way: that can still be the one before.
    const page = (asked?.documentId === documentId ? asked.page : before?.currentPage) ?? 1;
    const from = before && wasStrip ? middleOf(before.virtualItems, page) : null;
    const width = laidFor.get(documentId);
    refresh.call(plugin, documentId);
    if (!isStrip(documentId)) {
      laidFor.delete(documentId);
      return;
    }
    const after = plugin.getDocumentState?.(documentId);
    const view = viewOf(documentId);
    const scale = plugin.getCoreDocument?.(documentId)?.scale;
    const to = after ? middleOf(after.virtualItems, page) : null;
    if (!view || !scale || to === null) return;
    laidFor.set(documentId, view.clientWidth);
    // The page the person was on is somewhere else along the strip now: the view goes with it.
    const x = from === null || width === undefined || fits(after?.virtualItems ?? [], page, scale, view)
      ? to * scale + (plugin.getStrategy?.(documentId).viewportGap ?? 0) - view.clientWidth / 2
      : view.scrollLeft + (to - from) * scale - (view.clientWidth - width) / 2;
    // Measured from the old place, the page there is taken for the one in view, and kept if a turn was under way.
    if (wasStrip || after?.currentPage !== page) begin(documentId, page, 'instant');
    const left = Math.max(0, x);
    if (Math.abs(left - view.scrollLeft) < 1) return;
    // The view itself moves a frame later. Told at once, as EmbedPDF's own zoom does it: what is worked out
    // in between (a second change of size, the zoom that follows a new layout) else starts from the old place,
    // which is another page of the new strip.
    views.setViewportScrollMetrics?.(documentId, { scrollLeft: left, scrollTop: view.scrollTop });
    viewport.forDocument(documentId).scrollTo({ x: left, y: view.scrollTop, behavior: 'instant' });
  };

  // A place on the page (a search result, a mark in the list) is asked for in the middle of the window: the whole page is there already.
  const goTo: typeof jump = function (options, documentId) {
    const state = plugin.getDocumentState?.(documentId);
    const scale = plugin.getCoreDocument?.(documentId)?.scale;
    const view = documentId ? viewOf(documentId) : activeView();
    const whole = state?.strategy === HORIZONTAL && scale && view && fits(state.virtualItems, options.pageNumber, scale, view);
    if (!whole) {
      jump.call(plugin, options, documentId);
      return;
    }
    const { alignX: _, ...rest } = options;
    jump.call(plugin, rest, documentId);
  };
  const activeView = (): View | null => {
    try {
      return viewport.getMetrics();
    } catch {
      return null;
    }
  };

  plugin.computeLayout = strip;
  plugin.refreshDocumentLayout = relay;
  plugin.scrollToPage = goTo;
  plugin.startPageChange = begin;
  plugin.commitMetrics = tell;
  for (const hand of HANDS) window.addEventListener(hand, byHand, { capture: true, passive: true });
  const still = viewport.onScrollChange(({ documentId }) => {
    if (asked?.documentId !== documentId) return;
    asked.seen = false;
    lookIn(REST_MS);
  });
  const off = viewport.onViewportResize(({ documentId }) => {
    if (isStrip(documentId)) relay(documentId);
  });
  return () => {
    off();
    still();
    clearTimeout(look);
    asked = null;
    for (const hand of HANDS) window.removeEventListener(hand, byHand, true);
    if (plugin.commitMetrics === tell) plugin.commitMetrics = report;
    if (plugin.startPageChange === begin) plugin.startPageChange = start;
    if (plugin.computeLayout === strip) plugin.computeLayout = layOut;
    if (plugin.refreshDocumentLayout === relay) plugin.refreshDocumentLayout = refresh;
    if (plugin.scrollToPage === goTo) plugin.scrollToPage = jump;
  };
}
