import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { isEditable } from '../shell/typing';
import { embedScroller, runCommand } from './embedControl';
import { followOwnTurns } from './readingKeys';

/**
 * The wheel, Page Down, Page Up and Space in "One page at a time".
 *
 * That layout is EmbedPDF's sideways strip, one page fitted to the window
 * (`embedSettings.ts`), so the arrow keys and Next page turned the page but an
 * up-and-down wheel or Page Down had nowhere to scroll and did nothing
 * (feature sweep 2026-12-21, D5). Here they turn the page instead — but only
 * once the page itself has no more room that way: zoomed in, a page taller
 * than the window is read to its end first, as before.
 */

/** Points of wheel travel that make one turn: a mouse's notch is about 100, a trackpad's flick is many small ones. */
export const TURN_TRAVEL = 50;
/** After a turn, the wheel is still for this long, and every further event keeps it still a little longer. */
export const TURN_QUIET_MS = 300;
const QUIET_AFTER_EVENT_MS = 150;

/** How far a scroller can still go down and up, in pixels. */
export interface Room {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Less than this is the margin around a fitted page, not more of it: the
 * strip is a few pixels taller than the window, and the first wheel only
 * moved it by those (seen in Chrome, 2026-12-21).
 */
export const MARGIN_PX = 16;

/** Whether the page in view can still scroll that way (1 for down, -1 for up): then the wheel or key is its. */
export function canScroll(room: Room, direction: 1 | -1): boolean {
  if (direction > 0) return room.scrollHeight - room.clientHeight - room.scrollTop > MARGIN_PX;
  return room.scrollTop > MARGIN_PX;
}

/** A wheel event's travel in pixels, whatever unit it came in (lines on some mice on Windows and Linux). */
export function wheelPixels(event: { deltaY: number; deltaMode: number }, pageHeight: number): number {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * pageHeight;
  return event.deltaY;
}

/** The page turn a key asks for: 1 next, -1 previous, 0 none of these. */
export function keyTurn(event: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): 1 | -1 | 0 {
  if (event.ctrlKey || event.metaKey || event.altKey) return 0;
  if (event.key === 'PageDown') return 1;
  if (event.key === 'PageUp') return -1;
  if (event.key === ' ') return event.shiftKey ? -1 : 1;
  return 0;
}

/**
 * Wheel travel into page turns: one turn for a notch of a mouse wheel, and
 * one for a whole trackpad swipe — its momentum keeps coming for a second
 * after the finger leaves, and without a pause each swipe would leaf through
 * half the file. `now` is passed in so the timing can be tested.
 */
export function wheelTurner(): (pixels: number, now: number) => 1 | -1 | 0 {
  let travel = 0;
  let quietUntil = 0;
  return (pixels, now) => {
    if (now < quietUntil) {
      quietUntil = Math.max(quietUntil, now + QUIET_AFTER_EVENT_MS);
      return 0;
    }
    // A change of direction starts the count again.
    if (Math.sign(pixels) !== Math.sign(travel)) travel = 0;
    travel += pixels;
    if (Math.abs(travel) < TURN_TRAVEL) return 0;
    const turn = travel > 0 ? 1 : -1;
    travel = 0;
    quietUntil = now + TURN_QUIET_MS;
    return turn;
  };
}

/** Whether an event happened on the pages (EmbedPDF's scroller, which is in its shadow root). */
function onPages(event: Event, scroller: HTMLElement): boolean {
  return event.composedPath().includes(scroller) && scroller.offsetParent !== null;
}

/**
 * Listens for the wheel and the page keys while `active()` says the layout is
 * one page at a time. The turn goes through EmbedPDF's own Next and Previous
 * page commands, so it is off whenever EmbedPDF's keyboard is (Warraq's editor
 * up over it, `setKeyboard`). Returns the unsubscribe.
 */
export function installSinglePageTurns(registry: PluginRegistry, active: () => boolean): () => void {
  const turner = wheelTurner();
  const turn = (direction: 1 | -1) => runCommand(registry, direction > 0 ? 'scroll:next-page' : 'scroll:previous-page');

  const onWheel = (event: WheelEvent) => {
    // Ctrl or Cmd with the wheel zooms; a sideways wheel moves along the strip by itself.
    if (!active() || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const scroller = embedScroller();
    if (!scroller || !onPages(event, scroller)) return;
    const pixels = wheelPixels(event, scroller.clientHeight);
    const direction = pixels > 0 ? 1 : -1;
    if (canScroll(scroller, direction)) return;
    event.preventDefault();
    const step = turner(pixels, performance.now());
    if (step !== 0) turn(step);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!active() || event.defaultPrevented) return;
    const direction = keyTurn(event);
    const target = event.composedPath()[0] as Element | undefined;
    if (direction === 0 || isEditable(target)) return;
    const scroller = embedScroller();
    if (!scroller || scroller.offsetParent === null || canScroll(scroller, direction)) return;
    // On the pages, with the keyboard nowhere, or just after the View menu or
    // the toolbar (where the focus stays once a layout is picked) — but Space
    // on a button or menu item stays that control's, and a panel that scrolls
    // keeps its own Page Down.
    const nowhere = !target || target === document.body || target === document.documentElement;
    const chrome = event.key !== ' ' && !!target?.closest?.('[role="toolbar"], [role="menubar"]');
    if (!onPages(event, scroller) && !nowhere && !chrome) return;
    event.preventDefault();
    turn(direction);
  };

  // On the window: EmbedPDF's scroller is redrawn with each document.
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  window.addEventListener('keydown', onKeyDown);
  const unfollow = followOwnTurns(registry);
  return () => {
    unfollow();
    window.removeEventListener('wheel', onWheel, { capture: true });
    window.removeEventListener('keydown', onKeyDown);
  };
}
