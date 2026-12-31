import { SHEET_QUERY } from '../shell/sheetDrag';
import { edgePull, isDrag, viewAbove } from './blockGeometry';
import type { Shift } from './blockGeometry';
import type { ParagraphBox } from './geometry';

/**
 * Following a pointer over a page, from the press to the end: a click that
 * was never a drag, or a drag with the page pulled along as it nears the edge
 * of the view. The blocks of text, the Move buttons and the width handle all
 * go through here, so a drag feels the same wherever it was started.
 */

/** The box the pages scroll in, for something on a page: of Edit, or of the reading view, where it is put into a slot among them. */
export function scrollerOf(layer: Element): HTMLElement | null {
  return layer.closest<HTMLElement>('.viewer') ?? scrollerRound(layer.closest('[slot]')?.assignedSlot);
}

/** The nearest box round `from` that scrolls, in its own tree. */
export function scrollerRound(from: Element | null | undefined): HTMLElement | null {
  for (let at = from?.parentElement; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if (/auto|scroll/.test(overflowX + overflowY)) return at;
  }
  return null;
}

/** What of the window can be seen, in client px: less a phone's keyboard, and less what two fingers have pushed off it. */
function seenWindow(): ParagraphBox {
  const seen = window.visualViewport;
  return seen
    ? { x: seen.offsetLeft, y: seen.offsetTop, width: seen.width, height: seen.height }
    : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
}

/** The part of the window the pages show in, in client px: the view, less a phone's tools sheet over its foot. */
function windowOf(view: HTMLElement | null): ParagraphBox {
  const whole = seenWindow();
  if (!view) return whole;
  const box = view.getBoundingClientRect();
  const [left, top] = [box.left + view.clientLeft, box.top + view.clientTop];
  const [x, y] = [Math.max(whole.x, left), Math.max(whole.y, top)];
  const seen = {
    x,
    y,
    width: Math.max(0, Math.min(whole.x + whole.width, left + view.clientWidth) - x),
    height: Math.max(0, Math.min(whole.y + whole.height, top + view.clientHeight) - y),
  };
  if (!window.matchMedia(SHEET_QUERY).matches) return seen;
  const sheet = document.querySelector<HTMLElement>('.shell-body[data-tool] .pane-end');
  return sheet ? viewAbove(seen, sheet.getBoundingClientRect().top) : seen;
}

/** The part of the page's layer on screen, in px from the layer's own corner. */
export function seenOn(layer: HTMLElement): ParagraphBox {
  const seen = windowOf(scrollerOf(layer));
  const corner = layer.getBoundingClientRect();
  return { ...seen, x: seen.x - corner.left, y: seen.y - corner.top };
}

/**
 * Whether a press ends the typing in `box`: anywhere outside it, except on
 * the face and the size beside the page, which are chosen for these words.
 */
export function isOutside(press: Event, box: HTMLElement | null): boolean {
  const at = press.target;
  if (!box || !(at instanceof Node) || box.contains(at)) return false;
  return !(at instanceof Element && at.closest('.edit-size'));
}

export interface Carrying {
  /**
   * How far the pointer has gone over the page, in px, the page's own
   * scrolling included. Answers how far what it carries really went: less, at
   * the edge of the page. Where it can go no further, the view is not pulled.
   */
  onMove: (byPx: Shift, shiftKey: boolean) => Shift;
  /** Let go. */
  onEnd: () => void;
  /** Escape, a second finger, or the system took the pointer: as if it had not begun. */
  onCancel: () => void;
}

/** The fastest the view is pulled along, in px a second. */
const PULL_PX_S = 1100;
/** Toward an edge by less than this, a drag that began beside it is not asking to scroll. */
const TOWARD_PX = 12;

export type Place = Pick<MouseEvent, 'clientX' | 'clientY' | 'shiftKey'>;

/**
 * What a pointer carries over `layer`, from where it was at `from`, when the
 * layer's corner was at `corner`.
 */
function carrier(from: Place, corner: DOMRect, layer: HTMLElement, onMove: Carrying['onMove']) {
  const view = scrollerOf(layer);
  // Where it began on the page. The page can scroll under the pointer: what is measured is the way over the page.
  const origin = { x: from.clientX - corner.left, y: from.clientY - corner.top };
  const last = { x: from.clientX, y: from.clientY, shift: from.shiftKey };
  const owed = { x: 0, y: 0 };
  let went: Shift = [0, 0];
  let asked: Shift = [0, 0];
  let frame = 0;
  let before = 0;

  const tell = () => {
    const now = layer.getBoundingClientRect();
    asked = [last.x - now.left - origin.x, last.y - now.top - origin.y];
    went = onMove(asked, last.shift);
  };

  /** Near an edge it is being taken towards, the view comes along, faster the nearer it is. */
  const pull = (time: number) => {
    frame = 0;
    if (!view) return;
    const seen = windowOf(view);
    const strength = (at: number, was: number, low: number, size: number, axis: 0 | 1) => {
      const way = edgePull(at, low, low + size);
      const toward = Math.sign(way) === Math.sign(at - was) && Math.abs(at - was) > TOWARD_PX;
      const stopped = Math.sign(way) === Math.sign(asked[axis] - went[axis]) && Math.abs(asked[axis] - went[axis]) > 1;
      return toward && !stopped ? way * Math.abs(way) : 0;
    };
    const across = strength(last.x, from.clientX, seen.x, seen.width, 0);
    const down = strength(last.y, from.clientY, seen.y, seen.height, 1);
    if (across === 0 && down === 0) {
      before = 0;
      return;
    }
    const seconds = before === 0 ? 1 / 60 : Math.min(0.05, (time - before) / 1000);
    before = time;
    // Whole px, and what is left over kept for the next frame: a slow pull would otherwise round to none.
    const step = (axis: 'x' | 'y', by: number) => {
      const whole = Math.trunc(owed[axis] + by);
      owed[axis] += by - whole;
      return whole;
    };
    const [left, top] = [view.scrollLeft, view.scrollTop];
    view.scrollLeft = left + step('x', across * PULL_PX_S * seconds);
    view.scrollTop = top + step('y', down * PULL_PX_S * seconds);
    if (view.scrollLeft !== left || view.scrollTop !== top) tell();
    frame = requestAnimationFrame(pull);
  };

  // The wheel turns while something is carried: it stays under the pointer.
  view?.addEventListener('scroll', tell);
  return {
    to(event: Place) {
      [last.x, last.y, last.shift] = [event.clientX, event.clientY, event.shiftKey];
      tell();
      if (frame === 0) frame = requestAnimationFrame(pull);
    },
    stop() {
      cancelAnimationFrame(frame);
      view?.removeEventListener('scroll', tell);
    },
  };
}

/** Listeners on the window that see everything first, and one call that takes them all off. */
function windowListeners() {
  const on: [string, (event: Event) => void][] = [];
  return {
    add<K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void) {
      window.addEventListener(type, listener as (event: Event) => void, true);
      on.push([type, listener as (event: Event) => void]);
    },
    clear() {
      for (const [type, listener] of on.splice(0)) window.removeEventListener(type, listener, true);
    },
  };
}

/**
 * Swallows the click that ends a drag: a block let go over another does not
 * open it. `down`: the pointer is still pressed, and the click comes when it
 * is let go.
 */
function swallowClick(down: boolean): void {
  const listeners = windowListeners();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    clearTimeout(timer);
    listeners.clear();
  };
  // A drag that ends without a click (let go outside the window) must not eat the next one.
  const soon = () => {
    timer = setTimeout(done, 80);
  };
  if (!down) soon();
  listeners.add('pointerup', soon);
  listeners.add('pointercancel', soon);
  listeners.add('pointerdown', done);
  listeners.add('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    done();
  });
}

/** Keys while something is in the hand: Escape puts it back, and no other key acts on a page that is mid-change. */
function heldKeys(event: KeyboardEvent, cancel: () => void): void {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') cancel();
}

export interface PressOptions extends Carrying {
  /** The press has become a drag. */
  onStart: () => void;
  /** A finger holds still for a moment first, so that a swipe that starts on text scrolls the page. */
  holdFirst?: boolean;
  /** It came up without having been a drag, here. */
  onClick?: (at: Place) => void;
}

/** How long a finger holds still before what is under it comes up, in ms. */
const HOLD_MS = 320;

/**
 * Follows `press` over `layer`, the page's layer it was made on. Answers with
 * a way to stop following, which tells no one: for when what started it goes
 * away, or something else takes over.
 */
export function followPress(press: PointerEvent, layer: HTMLElement, options: PressOptions): () => void {
  const { onStart, onMove, onEnd, onCancel, onClick } = options;
  const target = press.target instanceof HTMLElement ? press.target : layer;
  const finger = press.pointerType === 'touch';
  const waits = finger && options.holdFirst === true;
  const corner = layer.getBoundingClientRect();
  const listeners = windowListeners();
  let carrying: ReturnType<typeof carrier> | null = null;

  const start = () => {
    // The pointer stays this drag's when it leaves the window.
    if (target.isConnected) target.setPointerCapture(press.pointerId);
    onStart();
    carrying = carrier(press, corner, layer, onMove);
  };
  /** Ends it, with the pointer still `down` or not; answers whether it had become a drag. */
  const finish = (down: boolean): boolean => {
    clearTimeout(holding);
    listeners.clear();
    target.removeEventListener('touchmove', onTouchMove);
    carrying?.stop();
    const was = carrying !== null;
    carrying = null;
    if (was) swallowClick(down);
    return was;
  };
  const cancel = () => {
    if (finish(true)) onCancel();
  };
  const letGo = (at: Place) => {
    if (finish(false)) onEnd();
    else onClick?.(at);
  };
  // Once it is held, the finger's moves are the drag's and not a scroll.
  const onTouchMove = (event: TouchEvent) => {
    if (carrying && event.cancelable) event.preventDefault();
  };
  const holding = waits ? setTimeout(start, HOLD_MS) : undefined;

  listeners.add('pointermove', (event) => {
    if (event.pointerId !== press.pointerId) return;
    // The button came up where nobody heard it: outside the window, before this was a drag.
    if (!finger && event.buttons === 0) return letGo(event);
    if (!carrying) {
      if (!isDrag(event.clientX - press.clientX, event.clientY - press.clientY, press.pointerType)) return;
      // A finger that moves before it has held is scrolling the page.
      if (waits) return void finish(true);
      start();
    }
    carrying?.to(event);
  });
  listeners.add('pointerup', (event) => {
    if (event.pointerId === press.pointerId) letGo(event);
  });
  listeners.add('pointercancel', (event) => {
    if (event.pointerId === press.pointerId) cancel();
  });
  // A second finger is a pinch or a scroll, not this drag.
  listeners.add('pointerdown', (event) => {
    if (event.pointerId !== press.pointerId) cancel();
  });
  listeners.add('keydown', (event) => {
    if (carrying) heldKeys(event, cancel);
  });
  // A long press opens no menu over what it has just picked up.
  listeners.add('contextmenu', (event) => {
    if (finger) event.preventDefault();
  });
  target.addEventListener('touchmove', onTouchMove, { passive: false });
  return () => void finish(true);
}

export interface PointerOptions extends Carrying {
  /** A finger has no place until it comes down: where it did, in px on the layer. */
  onTap: (at: { x: number; y: number }) => void;
}

/**
 * Follows the pointer with nothing held down, from `click` until the next
 * press: moving something without a drag, for a hand that cannot hold a
 * button and move at once. Answers with a way to stop following, as above.
 */
export function followPointer(click: Place, layer: HTMLElement, options: PointerOptions): () => void {
  const { onMove, onTap, onEnd, onCancel } = options;
  const listeners = windowListeners();
  const carrying = carrier(click, layer.getBoundingClientRect(), layer, onMove);
  const finish = () => {
    listeners.clear();
    carrying.stop();
  };
  listeners.add('pointermove', (event) => {
    if (event.pointerType !== 'touch') carrying.to(event);
  });
  listeners.add('pointerdown', (event) => {
    const page = layer.getBoundingClientRect();
    const [x, y] = [event.clientX - page.left, event.clientY - page.top];
    const onIt = x >= 0 && y >= 0 && x <= page.width && y <= page.height;
    // Anywhere on the page is the place; a press on something else keeps it here, and is that thing's own press.
    if (onIt) {
      event.preventDefault();
      event.stopPropagation();
      swallowClick(true);
      if (event.pointerType === 'touch') onTap({ x, y });
    }
    finish();
    onEnd();
  });
  listeners.add('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish();
    onCancel();
  });
  return finish;
}
