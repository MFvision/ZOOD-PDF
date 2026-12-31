import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, RefObject } from 'react';
import { alongOneAxis, nudge } from './blockGeometry';
import type { Shift } from './blockGeometry';
import { followPointer, followPress } from './followPress';
import type { Place } from './followPress';
import type { ParagraphBox } from './geometry';
import type { Hold } from './lift';

/**
 * Something on a page that a hand can carry: a block of text, or the box one
 * is being typed in. Lengths are points of the page.
 */
export interface Carriable {
  /** What holds it now. */
  held: () => Hold | null;
  /** Taken up; or, held already, passed from one hold to another. */
  take: (hold: Hold) => void;
  /** Carried so far from where this hold took it up; answers how far it really went. */
  carry: (by: Shift) => Shift;
  /** How far this hold has carried it. */
  sofar: () => Shift;
  /** Where it was when this hold took it up. */
  from: () => ParagraphBox;
  /** Let go where it is. */
  keep: () => void;
  /** Back to where this hold took it up. */
  back: () => void;
  /** Carried by the arrow keys: for the ear, which cannot see where it is. */
  onStep?: () => void;
}

/** As much of a press as is needed to follow it: one that React gave, or one the window did. */
export type Press = Pick<PointerEvent, 'button' | 'nativeEvent'>;

/**
 * The three ways a hand carries something over a page, each the same wherever
 * it starts: pressed and dragged, following the pointer from one click to the
 * next, and the arrow keys on its Move.
 *
 * `scale` is CSS px per point.
 */
export function useHand(layer: RefObject<HTMLElement | null>, scale: number) {
  // As it is when something is carried: the press that chooses a text also
  // begins to carry it, over a page that had no layer until then.
  const now = useRef(scale);
  useLayoutEffect(() => {
    now.current = scale;
  }, [scale]);
  /** Stops following the pointer; for the page going away, and for the keyboard taking over. */
  const following = useRef<(() => void) | null>(null);
  useEffect(() => () => following.current?.(), []);
  /** Where the pointer last came up, to a part of a px: a click says it in whole ones, and a drag from there would land as far off. */
  const clicked = useRef<Place | null>(null);

  return useMemo(() => {
    const stop = () => {
      following.current?.();
      following.current = null;
    };
    const over = (what: Carriable) => ({
      onMove(byPx: Shift, shiftKey: boolean): Shift {
        const scale = now.current;
        const by: Shift = [byPx[0] / scale, byPx[1] / scale];
        const [dx, dy] = what.carry(shiftKey ? alongOneAxis(by) : by);
        return [dx * scale, dy * scale];
      },
      onEnd: what.keep,
      onCancel: what.back,
    });

    return {
      stop,

      /** A press on it, or on its Move, followed until it is let go. Under 4 px it is a click, and nothing here. */
      press(event: Press, what: Carriable, { holdFirst = false, onStart }: { holdFirst?: boolean; onStart?: () => void } = {}) {
        const page = layer.current;
        if (!page || event.button !== 0) return;
        following.current = followPress(event.nativeEvent, page, {
          holdFirst,
          onClick(at) {
            clicked.current = at;
          },
          onStart() {
            what.take('hand');
            onStart?.();
          },
          ...over(what),
        });
      },

      /** Its Move clicked and not dragged: it follows the pointer until the next click. */
      follow(event: MouseEvent, what: Carriable) {
        const page = layer.current;
        // Enter on the button is a click with no place: that is the arrow keys' way.
        if (!page || event.detail === 0) return;
        what.take('pointer');
        following.current = followPointer(clicked.current ?? event.nativeEvent, page, {
          ...over(what),
          // Under a finger it has nothing to follow: its middle goes where the finger came down.
          onTap({ x, y }) {
            const was = what.from();
            const scale = now.current;
            what.carry([x / scale - was.x - was.width / 2, y / scale - was.y - was.height / 2]);
          },
        });
      },

      /** A key on its Move: the arrows carry it, Enter keeps it, Escape puts it back. */
      key(event: KeyboardEvent, what: Carriable) {
        const mod = event.ctrlKey || event.metaKey || event.altKey;
        const by = mod ? null : nudge(event.key, event.shiftKey);
        if (by) {
          event.preventDefault();
          // The pointer had it: from here on the arrows do, and Escape still puts it back where it was.
          if (what.held() === 'pointer') stop();
          if (what.held() !== 'keys') what.take('keys');
          const [x, y] = what.sofar();
          what.carry([x + by[0], y + by[1]]);
          what.onStep?.();
          return;
        }
        if (what.held() === null) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          stop();
          what.keep();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          stop();
          what.back();
        } else if (mod && !['Control', 'Meta', 'Alt'].includes(event.key)) {
          // Save, Undo and the rest are about the page with it where it is now.
          stop();
          what.keep();
        }
      },
    };
  }, [layer]);
}

/** State that can also be asked for between two drawings of the screen: a pointer's events come faster than those. */
export function useNow<T>(first: T) {
  const [shown, setShown] = useState(first);
  const now = useRef(first);
  const get = useCallback(() => now.current, []);
  const set = useCallback((next: T) => {
    now.current = next;
    setShown(next);
  }, []);
  return [shown, get, set] as const;
}
