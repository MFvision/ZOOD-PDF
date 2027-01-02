import type { PcControl } from '../protocol';

/** How long a touch may last and how far it may move and still be a tap. */
const TAP_MS = 220;
const TAP_SLOP = 8;
/** Held this long, and this still, a touch picks up for a drag. */
const HOLD_MS = 420;
const HOLD_SLOP = 4;
/** Pixels of finger per scroll step. */
const SCROLL_STEP = 14;

/** Pointer speed: slow moves stay precise, fast ones cross the screen. */
function accelerate(d: number): number {
  const speed = Math.abs(d);
  return d * (1.6 + Math.min(2.4, speed / 10));
}

interface Finger {
  x: number;
  y: number;
  startX: number;
  startY: number;
  at: number;
}

/**
 * What the fingers on the trackpad mean: one finger moves, a tap clicks, two
 * fingers scroll, a two-finger tap is a right-click, and a touch held still
 * drags. Whatever ends the touch, a drag always lets the PC's button go.
 */
export class Pad {
  readonly fingers = new Map<number, Finger>();
  /** Gone further than a tap may. */
  private moved = false;
  private two = false;
  private dragging = false;
  private hold: ReturnType<typeof setTimeout> | undefined;
  /** Parts of a pixel, and of a scroll step, not sent yet: slow fingers move less than one at a time. */
  private rest = { x: 0, y: 0 };
  private scroll = { x: 0, y: 0 };

  constructor(
    private readonly send: (message: PcControl) => void,
    /** A tap: `right` with two fingers. */
    private readonly tap: (button: 'left' | 'right') => void,
    /** A held touch picked up. */
    private readonly picked: () => void,
  ) {}

  down(id: number, x: number, y: number): void {
    this.fingers.set(id, { x, y, startX: x, startY: y, at: Date.now() });
    clearTimeout(this.hold);
    if (this.fingers.size === 1) {
      this.moved = false;
      this.two = false;
      this.rest = { x: 0, y: 0 };
      this.hold = setTimeout(() => {
        this.dragging = true;
        this.picked();
        this.send({ t: 'pc', k: 'press' });
      }, HOLD_MS);
    } else if (this.fingers.size === 2) {
      this.two = true;
      this.scroll = { x: 0, y: 0 };
    }
  }

  move(id: number, x: number, y: number): void {
    const finger = this.fingers.get(id);
    if (!finger) return;
    const dx = x - finger.x;
    const dy = y - finger.y;
    finger.x = x;
    finger.y = y;
    const far = Math.hypot(x - finger.startX, y - finger.startY);
    if (far > HOLD_SLOP) clearTimeout(this.hold);
    if (far > TAP_SLOP) this.moved = true;
    if (this.fingers.size === 1 && !this.two) {
      this.rest.x += accelerate(dx);
      this.rest.y += accelerate(dy);
      // Still a tap, perhaps: the shake of a tapping finger does not push
      // the pointer off what is about to be clicked.
      if (!this.moved && !this.dragging && Date.now() - finger.at < TAP_MS) return;
      const mx = Math.trunc(this.rest.x);
      const my = Math.trunc(this.rest.y);
      if (mx === 0 && my === 0) return;
      this.rest.x -= mx;
      this.rest.y -= my;
      this.send({ t: 'pc', k: 'move', dx: mx, dy: my });
    } else if (this.fingers.size === 2) {
      // Both fingers move it; half each.
      this.scroll.x += dx / 2;
      this.scroll.y += dy / 2;
      const stepsX = Math.trunc(this.scroll.x / SCROLL_STEP);
      const stepsY = Math.trunc(this.scroll.y / SCROLL_STEP);
      if (stepsX === 0 && stepsY === 0) return;
      this.scroll.x -= stepsX * SCROLL_STEP;
      this.scroll.y -= stepsY * SCROLL_STEP;
      // Natural scrolling: the page follows the fingers.
      this.send({ t: 'pc', k: 'scroll', dx: 0 - stepsX, dy: 0 - stepsY });
    }
  }

  up(id: number): void {
    const finger = this.fingers.get(id);
    if (!finger) return;
    this.fingers.delete(id);
    clearTimeout(this.hold);
    if (this.fingers.size > 0) return;
    const { two } = this;
    this.two = false;
    if (this.dragging) this.letGo();
    else if (!this.moved && Date.now() - finger.at < TAP_MS) this.tap(two ? 'right' : 'left');
  }

  /**
   * The touch was taken away, by the phone (a system swipe, a call) or by
   * leaving the trackpad: nothing was clicked, and nothing stays held.
   */
  stop(): void {
    clearTimeout(this.hold);
    this.fingers.clear();
    this.two = false;
    if (this.dragging) this.letGo();
  }

  private letGo(): void {
    this.dragging = false;
    this.send({ t: 'pc', k: 'release' });
  }
}
