/**
 * Choosing by pointing, as plain functions over what is chosen (pages, or
 * the places to cut between them; zero-based). A click turns one over. A
 * stretch (a Shift-click, Shift with an arrow, a sweep) runs from where it
 * began to where it is now over what was chosen before it began, so
 * bringing its end back gives back what it had taken.
 */

export interface Stretch {
  from: number;
  /** What was chosen before it began. */
  before: ReadonlySet<number>;
  /** Whether it takes what it passes over, or leaves it out. */
  takes: boolean;
}

/** `index` chosen if it was not, and left out if it was. */
export function turnOver(chosen: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set(chosen);
  if (!next.delete(index)) next.add(index);
  return next;
}

/** What is chosen with the stretch's end at `to`. */
export function stretchTo({ from, before, takes }: Stretch, to: number): Set<number> {
  const next = new Set(before);
  for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
    if (takes) next.add(index);
    else next.delete(index);
  }
  return next;
}
