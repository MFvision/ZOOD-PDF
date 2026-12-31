/**
 * Which page is drawn next. The desktop's engine is one thread that takes
 * what it is asked in the order it was asked: a person throwing a long file
 * from end to end would leave it hundreds of pages to draw before the one
 * they stopped at. So what is wanted is kept here, nearest first, and the
 * engine is given two at a time: the one it draws and the next, so it never
 * waits on us and never has more than one page nobody is looking at.
 */
export class PageQueue<T> {
  private wanted: number[] = [];
  private readonly under = new Set<number>();
  private stopped = false;

  constructor(
    private readonly draw: (page: number) => Promise<T>,
    private readonly drawn: (page: number, picture: T) => void,
    private readonly failed: (page: number, error: unknown) => void,
    private readonly atOnce = 2,
  ) {}

  /** What is wanted now, most wanted first. What was wanted before and is not here is dropped. */
  want(pages: readonly number[]): void {
    this.wanted = pages.filter((page) => !this.under.has(page));
    this.next();
  }

  /** Nothing more is drawn, and what is under way is not handed over. */
  stop(): void {
    this.stopped = true;
    this.wanted = [];
  }

  private next(): void {
    while (!this.stopped && this.under.size < this.atOnce && this.wanted.length > 0) {
      const page = this.wanted.shift()!;
      this.under.add(page);
      void this.draw(page)
        .then((picture) => {
          if (!this.stopped) this.drawn(page, picture);
        })
        // Refused by the engine, or drawn as something that cannot be put up (a page so thin that its picture is no
        // pixels high): this one has no picture, and the next still gets its turn.
        .catch((error: unknown) => {
          if (!this.stopped) this.failed(page, error);
        })
        .then(() => {
          this.under.delete(page);
          this.next();
        });
    }
  }
}

/** How much memory the pictures of pages may take: a few screens of them at 200 %. */
export const MAX_PICTURE_BYTES = 64 * 1024 * 1024;

/**
 * The pictures to let go of so the rest fit in `most` bytes: those farthest
 * from `middle` first, and never one of `wanted`.
 */
export function letGo(kept: ReadonlyMap<number, number>, wanted: ReadonlySet<number>, middle: number, most = MAX_PICTURE_BYTES): number[] {
  let total = 0;
  for (const bytes of kept.values()) total += bytes;
  const going: number[] = [];
  const farthest = [...kept.keys()].filter((page) => !wanted.has(page)).sort((a, b) => Math.abs(b - middle) - Math.abs(a - middle));
  for (const page of farthest) {
    if (total <= most) break;
    total -= kept.get(page)!;
    going.push(page);
  }
  return going;
}
