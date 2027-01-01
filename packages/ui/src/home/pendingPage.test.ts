import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetWantedHere, headFor, headedPage, holdPages, letGoOnceSent, onceThere, pageGoneTo, pageRequests, pageSent, pagesHeld, releasePages, requestPage, wantedHere, wantedPage } from './pendingPage';

describe('a page asked for while its file is coming on screen', () => {
  afterEach(() => {
    requestPage(1, true);
    forgetWantedHere();
    releasePages();
    vi.useRealTimers();
  });

  it('waits while the file settles, and never longer than it was told to', () => {
    vi.useFakeTimers();
    expect(pagesHeld()).toBe(false);
    holdPages(4000);
    expect(pagesHeld()).toBe(true);
    vi.advanceTimersByTime(4001);
    expect(pagesHeld()).toBe(false);
    holdPages(4000);
    releasePages();
    expect(pagesHeld()).toBe(false);
  });

  it('goes with the file it was asked for in, when that file is left', () => {
    requestPage(40, true);
    expect(wantedHere()).toBe(40);
    expect(pageRequests(), 'the start of the file is not held against it').toBe(-1);
    forgetWantedHere();
    expect(wantedPage()).toBeNull();
    expect(wantedHere()).toBeNull();
  });

  it('is kept when it is for the file about to open: a search hit', () => {
    requestPage(12);
    expect(wantedHere(), 'not a page of the file on screen').toBeNull();
    forgetWantedHere();
    expect(wantedPage()).toBe(12);
  });

  it('is what Next page counts from, before the page the view is on its way to', () => {
    expect(headedPage()).toBeNull();
    headFor(40);
    expect(headedPage()).toBe(40);
    requestPage(7, true);
    expect(headedPage()).toBe(7);
    forgetWantedHere();
    headFor(null);
    expect(headedPage()).toBeNull();
  });

  it('counts as asked for when it is gone to at once, so that a file just opened is not kept at its start', () => {
    const before = pageRequests();
    pageGoneTo();
    expect(pageRequests()).toBe(before + 1);
  });

  it('keeps what is pressed meanwhile for when it is there, in order, and never for another page', () => {
    const done: string[] = [];
    expect(onceThere(() => done.push('no page is waited for'))).toBe(false);
    requestPage(40, true);
    expect(onceThere(() => done.push('for page 40'))).toBe(true);
    requestPage(7, true);
    expect(onceThere(() => done.push('Page Down'))).toBe(true);
    expect(onceThere(() => done.push('Page Up'))).toBe(true);
    letGoOnceSent();
    expect(done, 'the view has not been sent there yet').toEqual([]);
    pageSent();
    expect(onceThere(() => done.push('on its way')), 'the way itself counts it').toBe(false);
    letGoOnceSent();
    expect(done).toEqual(['Page Down', 'Page Up']);
    requestPage(9, true);
    onceThere(() => done.push('for a file that was left'));
    forgetWantedHere();
    requestPage(9, true);
    pageSent();
    letGoOnceSent();
    expect(done).toEqual(['Page Down', 'Page Up']);
  });
});
