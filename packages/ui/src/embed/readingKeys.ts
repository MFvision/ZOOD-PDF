import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability, commandActive, embedScroller } from './embedControl';

/**
 * The wheel and the reading keys in EmbedPDF's view, where its own layout
 * leaves them dead.
 *
 * "One page at a time" is EmbedPDF's sideways strip of pages
 * (`scroll:horizontal`), each fitted to the window. An up-and-down wheel, Page
 * Down, Space, Home and End had nowhere to go there and did nothing; only the
 * arrow keys and the Next button turned the page (sweep of 2026-12-21, D5).
 * Here they turn it — after the page itself has been read to its end, when it
 * is zoomed taller than the window.
 *
 * And in every layout, the same keys read on when the keyboard is nowhere
 * (the focus on the window itself, as after a click on the grey beside a
 * page): they act on the pages instead of doing nothing.
 */

interface Scroll {
  getCurrentPage(): number;
  getTotalPages(): number;
  scrollToPage(options: { pageNumber: number; behavior?: ScrollBehavior }): void;
}

/** EmbedPDF's command for the sideways strip; on while pages are shown one at a time. */
const STRIP = 'scroll:horizontal';

/** Whether the pages are laid out as a sideways strip, one to a window. */
export function onePageAtATime(registry: PluginRegistry): boolean {
  return commandActive(registry, STRIP);
}

export type Turn = 'next' | 'previous' | 'first' | 'last';

/** The page a turn leads to, or null when there is none that way. */
export function turnTarget(current: number, total: number, turn: Turn): number | null {
  const target = turn === 'next' ? current + 1 : turn === 'previous' ? current - 1 : turn === 'first' ? 1 : total;
  return target >= 1 && target <= total && target !== current ? target : null;
}

/** Turns the page; false when there is no page that way. The new page starts at its top (or, going back, its end). */
export function turnPage(registry: PluginRegistry, turn: Turn): boolean {
  const scroll = capability<Scroll>(registry, 'scroll');
  if (!scroll) return false;
  try {
    const target = turnTarget(scroll.getCurrentPage(), scroll.getTotalPages(), turn);
    if (target === null) return false;
    scroll.scrollToPage({ pageNumber: target, behavior: 'instant' });
  } catch {
    // No document in the view yet.
    return false;
  }
  // EmbedPDF moves the view a frame later, to the middle of a page taller than the window.
  const settle = () => {
    const scroller = embedScroller();
    if (scroller) scroller.scrollTop = turn === 'previous' ? scroller.scrollHeight : 0;
  };
  settle();
  globalThis.requestAnimationFrame?.(settle);
  setTimeout(settle, 80);
  return true;
}

/** How far the pages can still scroll down (positive) or up (negative), in pixels. */
function room(scroller: HTMLElement, down: boolean): number {
  return down ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : scroller.scrollTop;
}

/** A wheel's travel before it turns a page. */
const WHEEL_TRAVEL = 60;
/** Wheel events closer together than this are one movement of the hand. */
const WHEEL_SAME_MOVE_MS = 120;
/** How long one movement that goes on (a trackpad's glide) waits between page turns. */
const WHEEL_REST_MS = 600;

/**
 * The wheel over the strip: once the page shown has no more to scroll that
 * way, a notch turns the page. Each notch of a mouse wheel is a page; a
 * trackpad's long glide, which is one movement of many small events, turns
 * one page and then rests, not five at once.
 */
export function wheelTurner(registry: PluginRegistry): (event: WheelEvent) => void {
  let travelled = 0;
  let last = -Infinity;
  let turned = -Infinity;
  return (event) => {
    // Ctrl and the wheel is zoom; Shift and the wheel, or a sideways swipe, moves along the strip itself.
    if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const scroller = embedScroller();
    if (!scroller || !event.composedPath().includes(scroller) || !onePageAtATime(registry)) return;
    const now = event.timeStamp;
    const sameMove = now - last < WHEEL_SAME_MOVE_MS;
    last = now;
    const down = event.deltaY > 0;
    if (room(scroller, down) > 1) {
      travelled = 0;
      return;
    }
    if (!sameMove) travelled = 0;
    else if (now - turned < WHEEL_REST_MS) return;
    const delta = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaMode === 2 ? event.deltaY * 800 : event.deltaY;
    if (Math.sign(delta) !== Math.sign(travelled)) travelled = 0;
    travelled += delta;
    if (Math.abs(travelled) < WHEEL_TRAVEL) return;
    travelled = 0;
    turned = now;
    turnPage(registry, down ? 'next' : 'previous');
  };
}

/** What a reading key asks for. */
type Reading = 'screen-down' | 'screen-up' | 'line-down' | 'line-up' | 'start' | 'end';

/** The reading key pressed, or null: Page Down and Up, Space, Home, End and the up and down arrows, with no Ctrl or Alt. */
export function readingKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): Reading | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  switch (event.key) {
    case 'PageDown':
      return 'screen-down';
    case 'PageUp':
      return 'screen-up';
    case ' ':
      return event.shiftKey ? 'screen-up' : 'screen-down';
    case 'ArrowDown':
      return 'line-down';
    case 'ArrowUp':
      return 'line-up';
    case 'Home':
      return 'start';
    case 'End':
      return 'end';
    default:
      return null;
  }
}

/** One press of an arrow key, as a browser scrolls for it. */
const LINE = 40;

/**
 * Does what a reading key asks of the pages; true when it was done here (the
 * key is then taken). `onPages`: the keyboard is already on the pages'
 * scroller, where the browser itself scrolls an up-and-down layout.
 */
export function readOn(registry: PluginRegistry, reading: Reading, onPages: boolean): boolean {
  const scroller = embedScroller();
  if (!scroller) return false;
  const down = reading === 'screen-down' || reading === 'line-down' || reading === 'end';
  if (onePageAtATime(registry)) {
    if (reading === 'start' || reading === 'end') {
      // Already there: its top, or its end.
      if (!turnPage(registry, reading === 'start' ? 'first' : 'last')) scroller.scrollTop = down ? scroller.scrollHeight : 0;
      return true;
    }
    // A page zoomed taller than the window is read to its end first.
    if (room(scroller, down) > 1) {
      const step = reading.startsWith('line') ? LINE : Math.max(LINE, scroller.clientHeight * 0.9);
      scroller.scrollTop += down ? step : -step;
      return true;
    }
    turnPage(registry, down ? 'next' : 'previous');
    return true;
  }
  // Up and down: the browser scrolls for a key pressed on the pages.
  if (onPages) return false;
  if (reading === 'start' || reading === 'end') scroller.scrollTop = down ? scroller.scrollHeight : 0;
  else {
    const step = reading.startsWith('line') ? LINE : Math.max(LINE, scroller.clientHeight * 0.9);
    scroller.scrollTop += down ? step : -step;
  }
  return true;
}
