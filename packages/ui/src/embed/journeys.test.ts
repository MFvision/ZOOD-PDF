import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { watch } from './embedControl';
import { installJourneys } from './journeys';

/** EmbedPDF's plugins, as far as a journey to a page uses them. */
function viewer() {
  const shown = { page: 1 };
  const went: [object, string | undefined][] = [];
  const hear: Record<string, Set<(event: object) => void>> = {};
  const on = (name: string) => (listener: (event: object) => void) => {
    (hear[name] ??= new Set()).add(listener);
    return () => hear[name]?.delete(listener);
  };
  const scroll = { scrollToPage: (to: object, id?: string) => void went.push([to, id]), scrollToNextPage: () => undefined, scrollToPreviousPage: () => undefined };
  const plugins: Record<string, object> = {
    viewport: { onScrollChange: on('scroll') },
    zoom: { onZoomChange: on('zoom') },
    scroll: { onPageChange: on('page'), getCurrentPage: () => shown.page },
    'document-manager': { getActiveDocumentId: () => 'doc', onActiveDocumentChanged: on('document') },
  };
  const registry = {
    getPlugin: (id: string) => Object.assign(id === 'scroll' ? scroll : {}, { provides: () => plugins[id] }),
  } as unknown as PluginRegistry;
  return { registry, scroll, went, shown, tell: (name: string, event: object = {}) => hear[name]?.forEach((listener) => listener({ documentId: 'doc', ...event })) };
}

describe('a journey to a page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is finished at once after the view changes size, to the same spot, until the view is at rest', () => {
    const view = viewer();
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 420, alignY: 25 });
    vi.advanceTimersByTime(1000);
    view.tell('scroll');
    vi.advanceTimersByTime(300);
    view.tell('zoom');
    expect(view.went).toEqual([
      [{ pageNumber: 420, alignY: 25 }, undefined],
      [{ pageNumber: 420, alignY: 25, behavior: 'instant' }, 'doc'],
    ]);
    vi.advanceTimersByTime(500);
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
  });

  it('is over when the person moves the view, another page is asked for, or it is another document', () => {
    for (const end of [
      () => window.dispatchEvent(new Event('wheel')),
      () => window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' })),
    ]) {
      const view = viewer();
      const stop = installJourneys(view.registry);
      view.scroll.scrollToPage({ pageNumber: 9 });
      view.tell('zoom', { documentId: 'other' });
      end();
      view.tell('zoom');
      expect(view.went).toHaveLength(1);
      stop();
    }
    const view = viewer();
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 9 });
    view.tell('page', { pageNumber: 9 });
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
    view.tell('page', { pageNumber: 10 });
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
  });

  // EmbedPDF says the page asked for at once, and then, when something else moved the view a little,
  // the page it is still on: the box said 2, 1, 2, and whatever was drawn for page 2 meanwhile was cleared.
  it('says the page it is going to, not the pages on the way, and the page it is on once at rest', () => {
    const view = viewer();
    installJourneys(view.registry);
    const said: number[] = [];
    watch(view.registry, { onPage: (page) => said.push(page), onHistory: () => undefined });
    view.scroll.scrollToPage({ pageNumber: 9 });
    view.tell('page', { pageNumber: 9 });
    view.tell('page', { pageNumber: 1 });
    view.tell('page', { pageNumber: 5 });
    expect(said).toEqual([9]);
    // Still on its way: a change of size does not end it.
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
    view.shown.page = 9;
    view.tell('page', { pageNumber: 9 });
    vi.advanceTimersByTime(2000);
    expect(said.at(-1)).toBe(9);
    // At rest, the view is followed again; and a journey that did not arrive says where it ended.
    view.tell('page', { pageNumber: 8 });
    expect(said.at(-1)).toBe(8);
    view.scroll.scrollToPage({ pageNumber: 20 });
    view.tell('page', { pageNumber: 20 });
    view.tell('page', { pageNumber: 12 });
    expect(said.at(-1)).toBe(20);
    view.shown.page = 12;
    vi.advanceTimersByTime(2000);
    expect(said.at(-1)).toBe(12);
  });

  it('is over when the next or the previous page is asked for, and that page is said', () => {
    for (const [turn, to] of [['scrollToNextPage', 10], ['scrollToPreviousPage', 8]] as const) {
      const view = viewer();
      installJourneys(view.registry);
      const said: number[] = [];
      watch(view.registry, { onPage: (page) => said.push(page), onHistory: () => undefined });
      view.scroll.scrollToPage({ pageNumber: 9 });
      view.tell('page', { pageNumber: 9 });
      view.shown.page = 9;
      view.scroll[turn]();
      view.tell('page', { pageNumber: to });
      expect(said.at(-1), turn).toBe(to);
      view.tell('zoom');
      expect(view.went, turn).toHaveLength(1);
    }
  });
});
