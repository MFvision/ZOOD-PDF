import { listOf } from '../batch/pages';

/**
 * Split as the pages show it: the scissors stand between two pages, and a
 * cut there ends one new file and starts the next. The parts written in the
 * list ("1-3, 4-9") stay the truth, so a list that leaves pages out or
 * mixes their order still runs as written; what is here reads the cuts from
 * it, and writes it again once a cut is made or taken away by hand.
 */

export interface CutView {
  /** A cut after page `k` (zero-based): pages k and k+1 do not go in the same file. */
  cuts: ReadonlySet<number>;
  /** Which new file each page goes in, from 0; null for a page that goes in none. */
  fileOf: readonly (number | null)[];
}

/** What `groups` (`splitGroups`) do to a file of `count` pages; null groups cut nothing. */
export function cutView(groups: readonly (readonly number[])[] | null, count: number): CutView {
  const fileOf = new Array<number | null>(Math.max(0, count)).fill(groups ? null : 0);
  groups?.forEach((pages, file) => {
    // A page written in two parts shows the first.
    for (const page of pages) if (fileOf[page] === null) fileOf[page] = file;
  });
  const cuts = new Set<number>();
  for (let page = 0; page + 1 < fileOf.length; page += 1) if (fileOf[page] !== fileOf[page + 1]) cuts.add(page);
  return { cuts, fileOf };
}

/**
 * The parts to write for `cuts`, over what `view` showed before: a run of
 * pages between two cuts is a part, unless every page of it was left out.
 * Empty when nothing is cut, since one file is no split. `openAt` as in
 * `listOf`: the last part runs to the end of a longer file.
 */
export function partsFor(cuts: ReadonlySet<number>, view: CutView, openAt?: number): string {
  const count = view.fileOf.length;
  const parts: string[] = [];
  let run: number[] = [];
  let kept = false;
  let cut = false;
  for (let page = 0; page < count; page += 1) {
    run.push(page);
    kept ||= view.fileOf[page] !== null;
    const ends = cuts.has(page) && page + 1 < count;
    if (!ends && page + 1 < count) continue;
    cut ||= ends;
    if (kept) parts.push(listOf(run, openAt));
    run = [];
    kept = false;
  }
  return cut ? parts.join(', ') : '';
}
