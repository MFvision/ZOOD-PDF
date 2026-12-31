import type { RemoteDocument } from '../core/client';
import type { RenderedPageData } from '../core/types';
import { drawRgba } from '../viewer/useRenderedCanvas';
import { PageQueue, letGo } from './pageQueue';

/** A page's picture, or that it has none: the engine could not draw it. */
export type Picture = HTMLCanvasElement | 'none';

/** A picture is drawn again once its page is shown this much larger than it was drawn. */
const SOFT = 1.25;

/**
 * The pictures of a document's pages, drawn as they are wanted and kept while
 * there is room (`letGo`). Each is a canvas made once and put in its page's
 * place when that page is on screen, so coming back to a page draws nothing.
 */
export class PagePictures {
  private readonly kept = new Map<number, Picture>();
  private readonly bytes = new Map<number, number>();
  private readonly watchers = new Map<number, Set<() => void>>();
  private queue: PageQueue<RenderedPageData> | null = null;
  private wanted: ReadonlySet<number> = new Set();
  private scaleOf: (page: number) => number = () => 1;

  constructor(private readonly doc: RemoteDocument) {}

  /** The pages in view or near it, the most wanted first, and how large each is shown (1 is a point to a pixel). */
  want(pages: readonly number[], scaleOf: (page: number) => number): void {
    this.wanted = new Set(pages);
    this.scaleOf = scaleOf;
    this.queue ??= new PageQueue(
      (page) => this.doc.render_page(page, this.scaleOf(page)),
      (page, drawn) => this.keep(page, drawn),
      (page) => this.set(page, 'none'),
    );
    this.queue.want(pages.filter((page) => this.lacks(page)));
  }

  /** Nothing more is drawn; what there is stays. */
  stop(): void {
    this.queue?.stop();
    this.queue = null;
  }

  /** Nothing more is drawn, and the memory goes back at once rather than when the browser gets to it. */
  clear(): void {
    this.stop();
    for (const page of [...this.kept.keys()]) this.drop(page);
  }

  picture(page: number): Picture | null {
    return this.kept.get(page) ?? null;
  }

  /** Calls `changed` whenever the picture of `page` comes or goes. */
  watch(page: number, changed: () => void): () => void {
    const watching = this.watchers.get(page) ?? new Set();
    this.watchers.set(page, watching.add(changed));
    return () => {
      watching.delete(changed);
      if (watching.size === 0) this.watchers.delete(page);
    };
  }

  private lacks(page: number): boolean {
    const picture = this.kept.get(page);
    if (picture === 'none') return false;
    return !picture || picture.width * SOFT < (this.doc.pageSizes[page]?.[0] ?? 0) * this.scaleOf(page);
  }

  private keep(page: number, drawn: RenderedPageData): void {
    const canvas = document.createElement('canvas');
    // One that takes the place of a smaller picture is not new to the eye.
    canvas.className = this.kept.has(page) ? 'page-pick-picture' : 'page-pick-picture is-new';
    drawRgba(canvas, drawn);
    this.set(page, canvas);
    this.bytes.set(page, drawn.width * drawn.height * 4);
    const near = [...this.wanted];
    for (const far of letGo(this.bytes, this.wanted, (Math.min(...near) + Math.max(...near)) / 2)) this.drop(far);
  }

  private drop(page: number): void {
    const picture = this.kept.get(page);
    this.kept.delete(page);
    this.bytes.delete(page);
    if (picture instanceof HTMLCanvasElement) picture.width = picture.height = 0;
    this.tell(page);
  }

  private set(page: number, picture: Picture): void {
    this.kept.set(page, picture);
    this.tell(page);
  }

  private tell(page: number): void {
    this.watchers.get(page)?.forEach((changed) => changed());
  }
}
