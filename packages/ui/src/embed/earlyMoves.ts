import { OWN_KEYS } from '../shell/useReadingKeys';
import { isCovered, isEditable } from '../shell/typing';
import { embedScroller } from './embedControl';
import { readingKey } from './readingKeys';
import { wheelPixels } from './singlePage';

/** Keeps a move for later; false when there is nothing to wait for. */
type Keep = (move: () => void) => boolean;

/**
 * The reading keys and the wheel, used while a page asked for is waited for.
 *
 * A file that opens takes a second or so to settle, and a page asked for
 * waits that long (`home/pendingPage.ts`). Page Down pressed meanwhile moved
 * page 1, or nothing where the viewer was not up yet, and was gone when the
 * view went to the page: 40 asked for, Page Down three times, and page 40 was
 * on screen (the fourth check, 2026-12-31). On the way there they count from
 * the page asked for (`journeys.ts`), so they do before it as well: they are
 * kept, and used again once the page is there.
 *
 * Listened for from the start, since EmbedPDF's own plugins come later than
 * the first key can.
 */
export function installEarlyMoves(onceThere: Keep, onceArrived: Keep, afterOthers: Keep): () => void {
  const pages = () => {
    const viewer = document.querySelector<HTMLElement>('.embed-viewer');
    return viewer && viewer.offsetParent !== null ? viewer : null;
  };

  const onKey = (event: KeyboardEvent) => {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    const aside = plain && (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
    if (event.defaultPrevented || (!aside && !readingKey(event))) return;
    const viewer = pages();
    if (!viewer || isCovered()) return;
    const path = event.composedPath();
    const target = path[0] as Element;
    // On the pages or on nothing; a field, a button or a list keeps its keys (useReadingKeys.ts).
    const idle = target === document.body || target === document.documentElement;
    if (!idle && (!path.includes(viewer) || target.closest(OWN_KEYS) !== null || isEditable(target))) return;
    const { key, shiftKey } = event;
    const again = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    // Waited for, or on its way and not on screen yet: End pressed then was lost in going to the page.
    // An arrow to the side is EmbedPDF's own, and waits only for the keys before it.
    if (aside ? !afterOthers(again) : !onceThere(again) && !onceArrived(again)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onWheel = (event: WheelEvent) => {
    // Ctrl or Cmd with the wheel zooms.
    if (event.ctrlKey || event.metaKey || !event.deltaY) return;
    const viewer = pages();
    if (viewer && event.composedPath().includes(viewer)) onceThere(() => turnAgain(event));
  };

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('wheel', onWheel, { capture: true });
  };
}

/** A turn of the wheel that was kept, made now. */
export function turnAgain({ deltaY, deltaMode }: WheelEvent): void {
  const scroller = embedScroller();
  if (!scroller) return;
  const event = new WheelEvent('wheel', { deltaY, deltaMode, bubbles: true, composed: true, cancelable: true });
  // Taken by "One page at a time" (singlePage.ts). Else scrolled here: a browser does it for a hand's turn only.
  if (scroller.dispatchEvent(event)) scroller.scrollTop += wheelPixels(event, scroller.clientHeight);
}
