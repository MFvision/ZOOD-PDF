import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { headFor, letGoOnceSent, setOnItsWay } from '../home/pendingPage';
import { turnAgain } from './earlyMoves';
import { capability } from './embedControl';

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
 * view has come to rest, or the person moves it: that finishes the way at once,
 * and the wheel, the key or the press counts from the page asked for.
 *
 * Which page the toolbar names is settled here too. While EmbedPDF takes
 * itself to be on the way it names the page asked for, and it can miss the
 * end of the way: turned by the wheel to page 48, the box said 40 for as long
 * as anyone looked. And of several pages whole on screen it names the first:
 * back at a short last page, the box said the one before (both 2026-12-31).
 * So the way ends when the view is at rest or the person moves it, and the page
 * asked for is named until then (`pageToName`).
 */

/** The view is at rest when nothing has scrolled for this long. */
const REST_MS = 400;
/** The first movement may take longer: the pages on the way are being drawn. */
const START_MS = 1500;
/** The keys and turns kept for the page asked for: more than a hand makes in the moment it takes to be there. */
const MOST_KEPT = 200;
/** How many times a page not on screen when the view is at rest is gone to again. */
const MOST_AGAIN = 3;
/** The keys that move the view: pressed, the person is going somewhere else. */
const MOVING_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);

interface Destination {
  pageNumber: number;
  behavior?: ScrollBehavior;
  pageCoordinates?: { x: number; y: number };
  alignX?: number;
  alignY?: number;
}
interface Metrics {
  currentPage: number;
  pageVisibilityMetrics?: { pageNumber: number; visiblePercentage: number }[];
}
interface ScrollPlugin {
  /** Every way to a page goes through it: links, bookmarks, search results, Go to page. */
  scrollToPage(to: Destination, documentId?: string): void;
  // Private in 2.15.1 (pinned), and used only where they are there.
  /** Where the view is, with the page to be named. */
  computeMetrics?(documentId: string, viewport: object, items?: unknown): Metrics;
  /** The same for who asks what is really on screen (`pageInView`): left as EmbedPDF counts it. */
  getMetrics?(viewport?: object, documentId?: string): Metrics;
  commitMetrics?(documentId: string, metrics: Metrics): void;
  completePageChange?(documentId: string): void;
  getDocumentState?(documentId: string): { currentPage: number } | undefined;
}
/** Pages this close in how much of them is on screen, in percent, are seen equally well: the sums are not exact. */
const AS_WELL = 0.5;

/** How much of the page asked for has to be on screen for it to be named, in percent. */
const MOSTLY = 50;

/**
 * The page to name: the one `asked` for while most of it is on screen, else
 * the one named `before` if it is seen as well as any, else the one counted.
 * A page gone to has its top edge just above the view, so of three on screen
 * it was seen a little less than the next: Previous page went to 98, the box
 * said 99, and Previous page went to 98 again.
 */
export function pageToName(metrics: Metrics, asked: number | undefined, before: number | undefined): number {
  const pages = metrics.pageVisibilityMetrics ?? [];
  const most = Math.max(...pages.map((page) => page.visiblePercentage));
  const seen = (page: number | undefined) => pages.find((one) => one.pageNumber === page)?.visiblePercentage ?? 0;
  if (asked !== undefined && pages.length > 0 && seen(asked) >= Math.min(MOSTLY, most - AS_WELL)) return asked;
  if (before !== undefined && pages.length > 0 && seen(before) >= most - AS_WELL) return before;
  return metrics.currentPage;
}
type On<T> = (listener: (event: T) => void) => () => void;

export function installJourneys(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('scroll') as unknown as ScrollPlugin | null;
  const viewport = capability<{
    onScrollChange?: On<{ documentId: string }>;
    forDocument?(id: string): { getMetrics(): object };
  }>(registry, 'viewport');
  const zoom = capability<{ onZoomChange?: On<{ documentId: string }> }>(registry, 'zoom');
  const scroll = capability<{
    onPageChange?: On<{ documentId: string; pageNumber: number }>;
    forDocument?(id: string): { getPageChangeState?(): { isChanging: boolean } };
  }>(registry, 'scroll');
  const documents = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager');
  if (typeof plugin?.scrollToPage !== 'function') return () => undefined;

  let going: { to: Destination; documentId: string } | null = null;
  /** The page last asked for, until the person moves the view: the one to name while it is seen as well as any. */
  let asked: { page: number; documentId: string } | null = null;
  let again = 0;
  /** The keys pressed and the wheel turned before the page asked for was on screen: done once it is. */
  let kept: (() => void)[] = [];
  /**
   * Those whose page is on screen now, done in a moment. A busy computer hears
   * the next key before that moment comes: Page Down, kept at the last page, was
   * done after Home had gone to the first, and Arrow Down then showed page 3
   * (row L127, 2027-01-01). So what the person does next does these first.
   */
  let due: (() => void)[] = [];
  const doDue = () => {
    const moves = due;
    due = [];
    for (const move of moves) move();
  };
  let rest: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    going = null;
    kept = [];
    window.removeEventListener('wheel', onWheelUnderWay, underWay);
    headFor(null);
    clearTimeout(rest);
  };
  const metricsOf = (documentId: string) => {
    const seen = viewport?.forDocument?.(documentId).getMetrics();
    return seen && plugin.computeMetrics?.(documentId, seen);
  };
  const offScreen = (metrics: Metrics | undefined, page: number) =>
    metrics?.pageVisibilityMetrics !== undefined && !metrics.pageVisibilityMetrics.some((one) => one.pageNumber === page);
  /** At rest: on the page asked for, or gone to again; and the page on screen is named. */
  const arrive = () => {
    if (!going) return;
    const { to, documentId } = going;
    try {
      const metrics = metricsOf(documentId);
      // A zoom scrolls the view by itself a moment after it says it has
      // changed: Zoom in pressed on the way to page 40 left page 6 on screen.
      if (offScreen(metrics, to.pageNumber) && again < MOST_AGAIN) {
        again += 1;
        restIn(REST_MS);
        original.call(plugin, { ...to, behavior: 'instant' }, documentId);
        return;
      }
      stop();
      plugin.completePageChange?.(documentId);
      if (metrics) plugin.commitMetrics?.(documentId, metrics);
    } catch {
      // Closed meanwhile: there is no page to name.
      stop();
    }
  };
  /** The person moves the view: from here the page is the one they bring up. */
  const moved = () => {
    const documentId = asked?.documentId;
    stop();
    asked = null;
    letGoOnceSent();
    try {
      if (documentId !== undefined) plugin.completePageChange?.(documentId);
    } catch {
      // Closed meanwhile.
    }
  };
  /**
   * The wheel, a key or a press on the way: there at once, and moved on from there.
   * It broke the way off wherever the view was: 40 asked for, the wheel turned
   * at once, and page 4 or 11 was on screen (break-test, 2026-12-31). True
   * when the view was not there yet.
   */
  const movedOn = (): boolean => {
    const last = going;
    try {
      const short = last !== null && offScreen(metricsOf(last.documentId), last.to.pageNumber);
      if (short && last) {
        // Still on its way until it rests there: a zoom just set can undo this jump too.
        restIn(REST_MS);
        original.call(plugin, { ...last.to, behavior: 'instant' }, last.documentId);
        return true;
      }
    } catch {
      // Closed meanwhile.
    }
    moved();
    return false;
  };
  const keep = (move: () => void) => {
    if (kept.length < MOST_KEPT) kept.push(move);
  };
  const onItsWay = (move: () => void) => {
    doDue();
    if (!movedOn()) return false;
    keep(move);
    return true;
  };
  /** An arrow to the side, which EmbedPDF turns the page with: at once, and those kept before it were lost (L127). */
  const afterKept = (move: () => void) => {
    doDue();
    if (kept.length === 0) return false;
    keep(move);
    return true;
  };
  setOnItsWay(onItsWay, afterKept);
  // On the way only, since a listener that may refuse the wheel makes scrolling
  // wait for it: the turn that ends the way is taken in, or the browser goes on
  // scrolling from where the view was.
  const onWheelUnderWay = (event: WheelEvent) => {
    // Ctrl or Cmd with the wheel zooms.
    if (event.ctrlKey || event.metaKey) return;
    doDue();
    const wasGoing = going !== null;
    const short = movedOn();
    if (!event.cancelable) return;
    if (short) {
      event.preventDefault();
      keep(() => turnAgain(event));
    } else if (wasGoing && event.deltaY) {
      // The browser's glide to the page may still have some way to go. The turn
      // moved the view on from it, and the rest of the glide took that back
      // (row G16, 2026-12-31): the turn is made here, which ends the glide.
      event.preventDefault();
      turnAgain(event);
    }
  };
  const underWay = { capture: true, passive: false };
  const restIn = (wait: number) => {
    clearTimeout(rest);
    rest = setTimeout(arrive, wait);
  };

  const original = plugin.scrollToPage;
  const travelling = (to: Destination, documentId?: string) => {
    const id = documentId ?? documents?.getActiveDocumentId();
    going = id ? { to, documentId: id } : null;
    asked = id ? { page: to.pageNumber, documentId: id } : null;
    again = 0;
    window.addEventListener('wheel', onWheelUnderWay, underWay);
    // A place asked for in the middle of the view (a search hit) is not the one at its top.
    headFor(going?.to.pageNumber ?? null, to.alignX === undefined && to.alignY === undefined ? to.pageCoordinates : null);
    restIn(START_MS);
    original.call(plugin, to, documentId);
  };
  plugin.scrollToPage = travelling;

  const { computeMetrics, getMetrics } = plugin;
  let counting = false;
  if (computeMetrics && getMetrics) {
    plugin.computeMetrics = (documentId, seen, items) => {
      const metrics = computeMetrics.call(plugin, documentId, seen, items);
      if (counting) return metrics;
      const wanted = asked?.documentId === documentId ? asked.page : undefined;
      return { ...metrics, currentPage: pageToName(metrics, wanted, plugin.getDocumentState?.(documentId)?.currentPage) };
    };
    plugin.getMetrics = (seen, documentId) => {
      counting = true;
      try {
        return getMetrics.call(plugin, seen, documentId);
      } finally {
        counting = false;
      }
    };
  }

  const subscriptions = [
    viewport?.onScrollChange?.((event) => {
      if (going?.documentId !== event.documentId) return;
      restIn(REST_MS);
      if (kept.length === 0 || offScreen(metricsOf(event.documentId), going.to.pageNumber)) return;
      due.push(...kept);
      kept = [];
      // Once EmbedPDF has told everyone of this scroll; a file closed by then has no pages to move.
      setTimeout(doDue);
    }),
    zoom?.onZoomChange?.((event) => {
      if (going?.documentId !== event.documentId) return;
      restIn(REST_MS);
      original.call(plugin, { ...going.to, behavior: 'instant' }, going.documentId);
    }),
    // The next or previous page, which EmbedPDF goes to another way. It says a
    // page too when it only measures the view, before a jump has moved it: page
    // 1, a moment after page 3 was asked for in a file just opened, and the zoom
    // of that moment then left page 1 on screen (break-test, 2026-12-31).
    scroll?.onPageChange?.((event) => {
      if (event.pageNumber === asked?.page && event.documentId === asked.documentId) return;
      if (scroll.forDocument?.(event.documentId).getPageChangeState?.().isChanging === false) return;
      asked = { page: event.pageNumber, documentId: event.documentId };
      if (going?.documentId === event.documentId) stop();
    }),
  ];

  const onKey = (event: KeyboardEvent) => {
    // EmbedPDF's own keys too: the arrows to the side turn the page.
    doDue();
    if (MOVING_KEYS.has(event.key)) movedOn();
  };
  // A press on the pages or their scroll bar; one on the toolbar leaves the journey be.
  const onPress = (event: Event) => {
    doDue();
    if (event.target instanceof Element && event.target.localName === 'embedpdf-container') {
      // There at once, and no more after that: a drag of the scroll bar is not taken back.
      movedOn();
      moved();
    }
  };
  const onWheel = () => {
    doDue();
    if (!going) moved();
  };
  const listen = { capture: true, passive: true };
  window.addEventListener('wheel', onWheel, listen);
  window.addEventListener('touchmove', moved, listen);
  window.addEventListener('pointerdown', onPress, listen);
  window.addEventListener('keydown', onKey, listen);
  return () => {
    stop();
    setOnItsWay(null);
    if (plugin.scrollToPage === travelling) plugin.scrollToPage = original;
    if (computeMetrics && getMetrics) Object.assign(plugin, { computeMetrics, getMetrics });
    subscriptions.forEach((unsubscribe) => unsubscribe?.());
    window.removeEventListener('wheel', onWheel, listen);
    window.removeEventListener('touchmove', moved, listen);
    window.removeEventListener('pointerdown', onPress, listen);
    window.removeEventListener('keydown', onKey, listen);
  };
}
