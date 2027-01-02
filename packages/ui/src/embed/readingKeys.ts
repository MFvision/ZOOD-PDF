import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability, commandActive, embedScroller } from './embedControl';
import { MARGIN_PX } from './singlePage';

/**
 * The reading keys in EmbedPDF's view, where its own layout leaves them
 * dead. (The wheel in "One page at a time" is `singlePage.ts`, as 0.4.45
 * shipped it; both listening turned two pages for one notch.)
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

interface Turning {
  registry: PluginRegistry;
  page: number;
}

/**
 * The turn the view has not caught up with yet. EmbedPDF names the new page at
 * once but moves the view a frame later, and what the view reports in between
 * (often the end of the turn before) puts its page number back to the old page
 * for that frame. A key pressed then counted from the wrong page: Space, then
 * Shift+Space, went from page 3 to page 1 (the click-through on GitHub,
 * 2026-12-31). So until the view is there, the next turn counts from here.
 */
let turning: Turning | null = null;
/** The last turn asked for, which is the only one that still says where its page starts. */
let lastTurn: Turning | null = null;

/** Turns the page; false when there is no page that way. The new page starts at its top (or, going back, its end). */
export function turnPage(registry: PluginRegistry, turn: Turn): boolean {
  const scroll = capability<Scroll>(registry, 'scroll');
  if (!scroll) return false;
  const current = turning?.registry === registry ? turning.page : null;
  let mine: Turning;
  try {
    const target = turnTarget(current ?? scroll.getCurrentPage(), scroll.getTotalPages(), turn);
    if (target === null) return false;
    scroll.scrollToPage({ pageNumber: target, behavior: 'instant' });
    mine = { registry, page: target };
  } catch {
    // No document in the view yet.
    return false;
  }
  turning = mine;
  lastTurn = mine;
  // EmbedPDF moves the view a frame later, to the middle of a page taller than the window.
  const settle = () => {
    // A later turn has its own page, and its own end to start at.
    if (lastTurn !== mine) return;
    const scroller = embedScroller();
    if (!scroller) return;
    // Going back, a page taller than the window starts at its end; a few pixels are the strip's margin.
    const more = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTop = turn === 'previous' && more > MARGIN_PX ? more : 0;
  };
  settle();
  // The view moves in the next frame and says so at the start of the one after.
  requestAnimationFrame(() => {
    settle();
    requestAnimationFrame(() => {
      if (turning === mine) turning = null;
    });
  });
  setTimeout(settle, 80);
  return true;
}

/** EmbedPDF's own turns: the arrows to the side, Ctrl and a bracket, the wheel in "One page at a time". */
const OWN_TURNS: Record<string, Turn> = { 'scroll:next-page': 'next', 'scroll:previous-page': 'previous' };

interface Commands {
  onCommandExecuted(listener: (event: { commandId: string }) => void): () => void;
}

/**
 * EmbedPDF's own turns count from the page its view reports, which for a frame
 * or two after one of ours is still the page before: Up to page 1 and Right at
 * once showed page 3. So one that comes in that moment is sent to the page the
 * person counts on. Returns the unsubscribe.
 */
export function followOwnTurns(registry: PluginRegistry): () => void {
  const unsubscribe = capability<Commands>(registry, 'commands')?.onCommandExecuted(({ commandId }) => {
    const turn = OWN_TURNS[commandId];
    if (!turn || turning?.registry !== registry) return;
    const from = turning.page;
    turning = null;
    // Where that page starts is no longer ours to say.
    lastTurn = null;
    try {
      const scroll = capability<Scroll>(registry, 'scroll');
      if (!scroll) return;
      const page = turnTarget(from, scroll.getTotalPages(), turn) ?? from;
      if (scroll.getCurrentPage() !== page) scroll.scrollToPage({ pageNumber: page });
    } catch {
      // The document closed in the same moment: there is no page to go to.
    }
  });
  return () => unsubscribe?.();
}

/** How far the pages can still scroll down (positive) or up (negative), in pixels. */
function room(scroller: HTMLElement, down: boolean): number {
  return down ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : scroller.scrollTop;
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

/** When the person last moved the pages: the wheel, a finger or a reading key. */
let movedAt = -Infinity;

/** Notes when the person moves the pages (`movedSince`). Returns the unsubscribe. */
export function watchMoves(): () => void {
  const moved = (event: Event) => {
    if (event instanceof KeyboardEvent && readingKey(event) === null) return;
    movedAt = performance.now();
  };
  const moves = ['wheel', 'touchmove', 'keydown'] as const;
  for (const move of moves) window.addEventListener(move, moved, { capture: true, passive: true });
  return () => {
    for (const move of moves) window.removeEventListener(move, moved, true);
  };
}

/** Whether the person has moved the pages since then (`performance.now()`). */
export function movedSince(time: number): boolean {
  return movedAt >= time;
}

/** One press of an arrow key, as a browser scrolls for it. */
const LINE = 40;

/** How long the pages lie still before a jump to their edge is taken as done, in milliseconds. */
const STILL_MS = 300;
/** What the person does next, which ends the hold below at once (a reading key goes on from it: `readOn`). */
const NEXT_MOVES = ['keydown', 'wheel', 'pointerdown', 'touchstart'] as const;

/**
 * How long after a hold the next reading key is still done here, in milliseconds.
 * The browser gave up a key at 450 ms too on a computer that was slow and busy
 * (3 times in 160 at a tenth of the speed, G12), after the hold had ended; and
 * Shift, pressed for Shift+Space, ends the hold before Space comes.
 */
const RESTED_MS = 1200;

/** Where the pages were last held, and until when a key goes on from there. */
let rested: { scroller: HTMLElement; until: number } | null = null;

/** The place the pages are held at, while they are. */
let held: { scroller: HTMLElement; top: () => number; done: () => void } | null = null;

/**
 * The pages at one place, their start or their end, and there it stays. A browser glides
 * for Page Up, and on a slow computer an End pressed during that glide was
 * lost: the pages stayed at the top (about one try in four at a sixth of the
 * speed, 2026-12-31). Jumping there was not enough either, as what was left
 * of the glide then carried the pages a screen back. So the place is held
 * until the pages lie still, or the person moves on.
 *
 * And a Page Up in the tenth of a second after that was lost in its turn: the
 * browser starts its glide, then drops it when our last jump reaches it (5
 * times in 180 at a sixth of the speed). So while a place is held, the next
 * reading key is not left to the browser: `readOn` moves the held place.
 */
function holdAt(scroller: HTMLElement, place: number): void {
  held?.done();
  const top = () => Math.min(place, scroller.scrollHeight - scroller.clientHeight);
  const edge = () => {
    if (Math.abs(scroller.scrollTop - top()) >= 1) scroller.scrollTop = top();
  };
  let still: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    clearTimeout(still);
    if (held?.done === done) {
      held = null;
      rested = { scroller, until: performance.now() + RESTED_MS };
    }
    scroller.removeEventListener('scroll', hold);
    for (const move of NEXT_MOVES) window.removeEventListener(move, done, true);
  };
  const hold = () => {
    edge();
    clearTimeout(still);
    still = setTimeout(done, STILL_MS);
  };
  scroller.addEventListener('scroll', hold, { passive: true });
  for (const move of NEXT_MOVES) window.addEventListener(move, done, { capture: true, passive: true });
  held = { scroller, top, done };
  hold();
}

/** The longest a browser glides for one press of a key, in milliseconds, and how long it lies still when it is done. */
const GLIDE_MS = 500;
const GLIDED_MS = 80;

/** The last key left to the browser, which glides the pages for it. */
let glide: { scroller: HTMLElement; since: number } | null = null;

/**
 * Resolves once the pages are where the last key takes them: at once, unless
 * the browser is gliding there. Another tab clicked within that moment took
 * down the page the glide started from, and the file came back a page behind
 * (row G23, 2027-01-01).
 */
export async function glided(): Promise<void> {
  const mine = glide;
  if (!mine) return;
  const until = mine.since + GLIDE_MS;
  let top = mine.scroller.scrollTop;
  let moved = performance.now();
  while (performance.now() < until && performance.now() - moved < GLIDED_MS) {
    await new Promise((resolve) => setTimeout(resolve, 16));
    if (mine.scroller.scrollTop === top) continue;
    top = mine.scroller.scrollTop;
    moved = performance.now();
  }
}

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
    // A page zoomed taller than the window is read to its end first; a few pixels are the strip's margin.
    if (room(scroller, down) > MARGIN_PX) {
      const step = reading.startsWith('line') ? LINE : Math.max(LINE, scroller.clientHeight * 0.9);
      scroller.scrollTop += down ? step : -step;
      return true;
    }
    turnPage(registry, down ? 'next' : 'previous');
    return true;
  }
  // Up and down: Home and End are done here wherever the keyboard is, the
  // rest by the browser for a key pressed on the pages.
  if (reading === 'start' || reading === 'end') {
    holdAt(scroller, down ? Number.MAX_SAFE_INTEGER : 0);
    return true;
  }
  const step = reading.startsWith('line') ? LINE : Math.max(LINE, scroller.clientHeight * 0.9);
  if (held?.scroller === scroller) {
    holdAt(scroller, Math.max(0, held.top() + (down ? step : -step)));
    return true;
  }
  if (rested?.scroller === scroller && performance.now() < rested.until) {
    holdAt(scroller, Math.max(0, scroller.scrollTop + (down ? step : -step)));
    return true;
  }
  if (onPages) {
    glide = { scroller, since: performance.now() };
    return false;
  }
  scroller.scrollTop += down ? step : -step;
  return true;
}
