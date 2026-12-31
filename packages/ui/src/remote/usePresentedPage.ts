import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { RemoteDocument } from '../core/client';
import { onlyLogged } from '../core/failures';
import { drawRgba, withinPixelBudget } from '../viewer/useRenderedCanvas';
import { URGENCY, pageQueue } from './pageQueue';
import type { DrawnPage } from './pageQueue';

/** The longer side, in pixels, of the quick picture shown until the sharp one is ready. */
const DRAFT_SIDE = 800;
/** The window has stopped changing size once it has kept one this long: full screen arrives in steps. */
const SETTLED_MS = 200;
/** A turned page that is sharp within this is shown once, sharp, not soft first. */
const SOFT_AFTER_MS = 120;

/** A page the engine needs longer than this for at full size is shown at half of it on the way. */
const SLOW_MS = 1000;

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * Draws page `page` of `reading` into `canvas` at `scale` pixels a point:
 * a soft picture at once, then a sharp one when the window has settled.
 *
 * `shown` is whether the canvas holds this document at all, `failed` that
 * this page could not be drawn: the stage behind is black, so both are said
 * in words there and never left to look like a black page.
 */
export function usePresentedPage(
  canvas: RefObject<HTMLCanvasElement | null>,
  reading: RemoteDocument | null,
  page: number,
  scale: number,
): { shown: boolean; failed: boolean } {
  const [shown, setShown] = useState<{ reading: RemoteDocument; page: number } | null>(null);
  const [failed, setFailed] = useState<{ reading: RemoteDocument; page: number } | null>(null);
  const onCanvas = useRef<{ reading: RemoteDocument; page: number } | null>(null);
  /** Soft pictures of this page and the ones beside it. */
  const drafts = useRef<{ reading: RemoteDocument | null; pages: Map<number, DrawnPage> }>({ reading: null, pages: new Map() });
  const scaleSet = useRef({ scale: 0, at: 0 });

  useEffect(() => {
    if (!reading || scale <= 0) return;
    const size = reading.pageSizes[page - 1];
    if (!size) return;
    const stop = new AbortController();
    const queue = pageQueue(reading);
    if (drafts.current.reading !== reading) drafts.current = { reading, pages: new Map() };
    const soft = drafts.current.pages;
    for (const kept of [...soft.keys()]) if (Math.abs(kept - page) > 1) soft.delete(kept);
    if (scaleSet.current.scale !== scale) scaleSet.current = { scale, at: performance.now() };

    const drawDraft = async (which: number, urgency: number): Promise<DrawnPage | null> => {
      const have = soft.get(which);
      if (have) return have;
      const its = reading.pageSizes[which - 1];
      if (!its) return null;
      const picture = await queue.draw(which - 1, Math.min(scale, DRAFT_SIDE / Math.max(1, its[0], its[1])), urgency, stop.signal);
      if (picture) soft.set(which, picture);
      return picture;
    };
    const show = (picture: DrawnPage) => {
      const target = canvas.current;
      if (stop.signal.aborted || !target) return;
      drawRgba(target, picture);
      onCanvas.current = { reading, page };
      setShown(onCanvas.current);
      setFailed(null);
    };

    void (async () => {
      const before = onCanvas.current;
      const resized = before?.reading === reading && before.page === page;
      const turnedAt = performance.now();
      let sharp = false;
      let visible = resized;
      if (!resized) {
        const draft = await drawDraft(page, URGENCY.draft).catch(onlyLogged('drawing a soft page for Present'));
        if (stop.signal.aborted) return;
        if (draft) {
          visible = true;
          const wait = before ? Math.max(0, SOFT_AFTER_MS - (performance.now() - turnedAt)) : 0;
          if (wait === 0) show(draft);
          else window.setTimeout(() => !sharp && show(draft), wait);
        }
        for (const beside of [page + 1, page - 1]) void drawDraft(beside, URGENCY.beside).catch(onlyLogged('drawing the page beside for Present'));
      }
      // Not a sharp picture of every size on the way to full screen.
      const rest = SETTLED_MS - (performance.now() - scaleSet.current.at);
      if (rest > 0) await pause(rest);
      if (stop.signal.aborted) return;
      const full = withinPixelBudget(scale, size);
      // What the soft picture took says what the full one will: its time goes with its pixels.
      const draft = soft.get(page);
      const estimate = draft ? (draft.ms * (size[0] * full * size[1] * full)) / Math.max(1, draft.width * draft.height) : 0;
      const slow = estimate > SLOW_MS;
      // A slow page comes in half size first; a page too much for the machine at full size is tried at half.
      for (const at of slow ? [full / 2, full] : [full, full / 2]) {
        try {
          const picture = await queue.draw(page - 1, at, URGENCY.sharp, stop.signal);
          if (!picture || stop.signal.aborted) return;
          sharp = true;
          show(picture);
          if (at === full) return;
        } catch (error) {
          onlyLogged('drawing a page for Present')(error);
          if (stop.signal.aborted) return;
        }
      }
      if (!visible) setFailed({ reading, page });
    })();
    return () => stop.abort();
  }, [canvas, reading, page, scale]);

  return {
    shown: shown !== null,
    failed: reading !== null && (!reading.pageSizes[page - 1] || (failed?.reading === reading && failed.page === page)),
  };
}
