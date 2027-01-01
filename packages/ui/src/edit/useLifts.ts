import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { prefersReducedMotion } from '../components/useReducedMotion';
import type { BlockPicture } from './blockPicture';
import { drawnAt, isOver } from './lift';
import type { Lift } from './lift';
import type { ShownBlocks } from './useParagraphs';

/** A block off its page, with the picture of its words that is carried. */
export interface Lifted {
  readonly id: number;
  readonly lift: Lift;
  /** `null` when the page has not been drawn: only its outline is carried. */
  readonly picture: BlockPicture | null;
  /** The person thought better of it: the words glide back to where they were. */
  readonly returning: boolean;
}

/** As long as the glide back takes on screen (`--duration-regular`). */
const RETURN_MS = 260;

/**
 * The blocks of text off a page: held, or let go and not yet drawn where they
 * are. What is worked out from the pointer's last event and not from what was
 * last on screen goes through `get`, which is never a moment behind.
 */
export function useLifts(shown: ShownBlocks | null, drawn: number) {
  const [all, setAll] = useState<readonly Lifted[]>([]);
  const latest = useRef(all);
  const lastId = useRef(0);

  const lifts = useMemo(() => {
    const set = (next: readonly Lifted[]) => {
      latest.current = next;
      setAll(next);
    };
    const change = (id: number, how: (lift: Lift) => Lift) =>
      set(latest.current.map((one) => (one.id === id ? { ...one, lift: how(one.lift), returning: false } : one)));
    return {
      get: (id: number): Lift | null => latest.current.find((one) => one.id === id)?.lift ?? null,
      add(lift: Lift, picture: BlockPicture | null): number {
        lastId.current += 1;
        set([...latest.current, { id: lastId.current, lift, picture, returning: false }]);
        return lastId.current;
      },
      change,
      /** The words go back: where this hold took them up, or where the engine left them. */
      goBack(id: number, how: (lift: Lift) => Lift) {
        const found = latest.current.find((one) => one.id === id);
        if (!found) return;
        const lift = how(found.lift);
        const travels = lift.held === null && (lift.by[0] !== found.lift.by[0] || lift.by[1] !== found.lift.by[1]);
        set(latest.current.map((one) => (one.id === id ? { ...one, lift, returning: travels } : one)));
        if (!travels) return;
        setTimeout(
          () => {
            if (latest.current.some((one) => one.id === id && one.returning)) {
              set(latest.current.map((one) => (one.id === id ? { ...one, returning: false } : one)));
            }
          },
          prefersReducedMotion() ? 0 : RETURN_MS,
        );
      },
      /** Lets go of those that are done, as each is by now: one the screen last showed as done may be in the hand again. */
      drop(isDone: (one: Lifted) => boolean) {
        const left = latest.current.filter((one) => !isDone(one));
        if (left.length < latest.current.length) set(left);
      },
    };
  }, []);

  // What the page itself shows by now needs no picture over it. The outline waits for the list as well.
  const at = shown?.at ?? -1;
  const isDone = useCallback(
    ({ lift, returning }: Lifted) => !returning && isOver(drawnAt(lift, drawn)) && (lift.asked.at(-1)?.revision ?? at) <= at,
    [drawn, at],
  );
  useEffect(() => lifts.drop(isDone), [all, isDone, lifts]);

  return [all, lifts] as const;
}
