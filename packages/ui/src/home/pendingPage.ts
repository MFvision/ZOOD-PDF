import { useEffect, useSyncExternalStore } from 'react';
import { installEarlyMoves } from '../embed/earlyMoves';
import type { PagePlace } from '../embed/placeOnPage';
import { useAppState, useServices } from '../state/AppContext';

/**
 * A page to bring up once the document a search hit came from is open.
 * EmbedPDF draws the file a moment after it opens, and a page asked for
 * before it has drawn is dropped: the page is asked for again until the
 * view really shows it, then let go of (the Library panel does the same).
 *
 * The request outlives the home screen, which is gone the moment the
 * document opens: it is kept here, and `PendingPage` — mounted in the shell
 * — carries it out.
 */
let pending: number | null = null;
/** Where on that page: a tab come back to is where it was left. Null is its start. */
let pendingPlace: PagePlace | null = null;
/**
 * It is gone to even when that page is on screen: a place on it is, and so is
 * its start when the view was just sent to a place on it. The page typed again
 * on a slow computer, just after coming back to a tab, was taken for reached
 * and the view stayed at the place the tab was left at (L153).
 */
let mustGo = false;
/** Asked for in the file on screen, not for one about to open: another file never goes to it. */
let pendingHere = false;
/** The view has been sent there, and is looked at once more before it is let go of. */
let sentTo = false;
let asked = 0;
/** Which request it is: the same page asked for again, for its start and not the place a tab was left at, is another. */
let request = 0;
/**
 * What the person did to move the view while the page asked for was waited for
 * (`onceThere`). It moved the page then on screen, and was gone when the view
 * went to the page: 40 asked for as a file opened, Page Down three times, and
 * page 40 was on screen (the fourth check, 2026-12-31).
 */
let early: (() => void)[] = [];
/** More than a hand does in the seconds a file takes to settle, a trackpad's many small turns included. */
const MOST_EARLY = 500;
/**
 * Until when a page asked for waits: EmbedPDF sets a file's opening zoom a
 * moment after it opens, and a page gone to before that is lost (the view
 * goes back to page 1 while the page box, told the page it was sent to,
 * still says the page asked for: a tab reopened at start, Ship's check of
 * 0.4.36). `EmbedViewer` holds the request while a file it has just put on
 * screen settles, and lets go once its zoom is set.
 */
let heldUntil = 0;
/** How long a page asked for waits, at the most, for a file coming on screen to have its opening zoom. */
export const HOLD_MS = 4250;
/**
 * And for the file to be loaded at all. A long file on a slow computer takes
 * more than the seconds above, and its search hit was then shown on page 1
 * (L25). Not for ever: a page never gone to must not wait for the next file.
 */
export const LOAD_MS = 5 * 60_000;
/** A look at the view, to see whether the page is on it. */
const LOOK_MS = 250;
const listeners = new Set<() => void>();

export function requestPage(page: number, here = false, place: PagePlace | null = null): void {
  mustGo = place !== null || wantedPlace() !== null;
  pending = page;
  pendingPlace = place;
  pendingHere = here;
  sentTo = false;
  // Another page now: what was pressed counted from the one before.
  early = [];
  asked += 1;
  request += 1;
  for (const listener of listeners) listener();
}

/** A file is coming on screen: a page asked for waits until it has settled, `ms` at most. */
export function holdPages(ms: number): void {
  heldUntil = Date.now() + ms;
}

/** The file on screen has settled: a page asked for can be gone to now. */
export function releasePages(): void {
  heldUntil = 0;
}

/** Whether a file is still coming on screen: a page gone to now would be lost, so it is asked for instead. */
export function pagesHeld(): boolean {
  return Date.now() < heldUntil;
}

/** The page asked for and not yet shown, if any. */
export function wantedPage(): number | null {
  return pending;
}

/** The page asked for in the file on screen and not yet shown, if any. */
export function wantedHere(): number | null {
  return pendingHere ? pending : null;
}

/** Where on the page asked for, or null for its start. */
export function wantedPlace(): PagePlace | null {
  return pending === null ? null : pendingPlace;
}

/**
 * The page the view is on its way to (`embed/journeys.ts`), null once it is
 * there. The page the toolbar says is measured on the way and can be any.
 */
let heading: number | null = null;
/** Where on that page it is going. */
let headingPlace: PagePlace | null = null;

export function headFor(page: number | null, place: PagePlace | null = null): void {
  headingPlace = place;
  if (heading === page) return;
  heading = page;
  for (const listener of listeners) listener();
}

/** The page asked for in the file on screen, waited for or on its way: what Next and Previous page count from. */
export function headedPage(): number | null {
  return wantedHere() ?? heading;
}

/** Where on that page (`headedPage`), or null for its start. */
export function headedPlace(): PagePlace | null {
  return wantedHere() === null ? headingPlace : pendingPlace;
}

export function useHeadedPage(): number | null {
  return useSyncExternalStore(subscribe, headedPage, headedPage);
}

/**
 * A page is waited for and the view not sent there yet: `move` is done once it
 * is there, and counts from it. False when none is, and it can be done now.
 */
export function onceThere(move: () => void): boolean {
  if (pending === null || sentTo) return false;
  if (early.length < MOST_EARLY) early.push(move);
  return true;
}

/** Set while EmbedPDF's view is up (`embed/journeys.ts`): `onceThere` for a page the view has been sent to. */
let onItsWay: ((move: () => void) => boolean) | null = null;
/** The same for a key that waits only for those pressed before it (`afterOthers`). */
let behind: ((move: () => void) => boolean) | null = null;

export function setOnItsWay(keep: ((move: () => void) => boolean) | null, keepBehind: ((move: () => void) => boolean) | null = null): void {
  onItsWay = keep;
  behind = keepBehind;
}

/** The view is on its way to a page not on screen yet: it goes there at once, and `move` is done then. */
export function onceArrived(move: () => void): boolean {
  return onItsWay?.(move) ?? false;
}

/** Keys pressed before this one still wait for their page: `move` is done after them. False when none does. */
export function afterOthers(move: () => void): boolean {
  return behind?.(move) ?? false;
}

/** The view is sent to the page asked for. */
export function pageSent(): void {
  sentTo = true;
}

/** The page asked for is let go of, and what was pressed meanwhile is done if the view is there. */
function letGo(there: boolean): void {
  pending = null;
  const moves = there ? early : [];
  early = [];
  for (const listener of listeners) listener();
  for (const move of moves) move();
}

/** The file on screen is being left: what was asked for in it goes with it. */
export function forgetWantedHere(): void {
  if (!pendingHere || pending === null) return;
  letGo(false);
}

/**
 * The file it was asked for is the one coming on screen: from here it goes
 * with that file. Another one opened while the first still loaded was sent to
 * the first one's page (L25).
 */
function keepForThisFile(): void {
  if (pendingHere) return;
  pendingHere = true;
  for (const listener of listeners) listener();
}

/** The person moves the view after it was sent to the page: it is not sent back there. */
export function letGoOnceSent(): void {
  if (pending === null || !sentTo) return;
  letGo(true);
}

/**
 * A page is gone to at once, without waiting: asked for all the same. The file
 * just opened is no longer kept at its start (`holdStart`), which a key or a
 * click ends by itself but a page turned from the phone did not: it was put
 * back on page 1 (break-test, 2026-12-31).
 */
export function pageGoneTo(): void {
  asked += 1;
}

/** How many pages have been asked for so far: a change says one was asked for since. */
export function pageRequests(): number {
  return pending === null ? asked : -1;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const read = () => pending;
const readRequest = () => request;

/** Mounted once in the shell: goes to the requested page when the document can show it. */
export function PendingPage(): null {
  const state = useAppState();
  const services = useServices();
  const wanted = useSyncExternalStore(subscribe, read, read);
  const which = useSyncExternalStore(subscribe, readRequest, readRequest);
  const goToPage = services.goToPage;
  const pageInView = services.pageInView;
  useEffect(() => installEarlyMoves(onceThere, onceArrived, afterOthers), []);
  // Only once the file's bytes are there to draw: before that a page asked
  // for moves nothing, and the count alone would say it had arrived.
  const pages = state.view === 'viewer' && services.documentBytes !== null ? (state.document?.pageCount ?? 0) : 0;
  useEffect(() => {
    if (wanted === null || pages < wanted) return undefined;
    // Up to 20 s: a slow machine can take that long to draw a big file the first time.
    let left = 80;
    // And before those, the time the file takes to load and settle.
    let waits = LOAD_MS / LOOK_MS;
    let sent = 0;
    let arrived = false;
    const timer = setInterval(() => {
      // Another page asked for since, and this look not stopped yet: that one is
      // not to be let go of because this one was reached.
      // The same page asked for again is another request too.
      if (pending !== wanted || request !== which) {
        clearInterval(timer);
        return;
      }
      const shown = pageInView();
      // The file is not on screen yet, or still settling: going there now would be undone.
      const coming = pagesHeld() || shown === null;
      if (coming && waits > 0) waits -= 1;
      else left -= 1;
      if (coming) keepForThisFile();
      if (coming && left > 0) return;
      // Arrived only when the view really shows it: EmbedPDF reports the page
      // it was sent to at once, even when the view did not move. A page near
      // the end may never come to the top (the view cannot scroll past the
      // last page): on screen after being sent there twice is arrived, so the
      // view is never held there against the person's own scrolling.
      const sentThere = sent > 0 || !mustGo;
      const there = shown !== null && sentThere && (shown.page === wanted || (sent >= 2 && shown.visible.includes(wanted)));
      // Let go of one look later: until then Next page counts from it, not from
      // the page the toolbar still says while the view settles.
      if (there && !arrived) {
        arrived = true;
        return;
      }
      if (arrived || left <= 0) {
        clearInterval(timer);
        letGo(arrived);
        return;
      }
      sent += 1;
      pageSent();
      goToPage(wanted, 'instant', wantedPlace());
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [goToPage, pageInView, pages, wanted, which]);
  return null;
}
