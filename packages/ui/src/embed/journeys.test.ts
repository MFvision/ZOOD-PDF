import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { installJourneys } from './journeys';

/** EmbedPDF's plugins, as far as a journey to a page uses them. */
function viewer() {
  const went: [object, string | undefined][] = [];
  const hear: Record<string, (event: object) => void> = {};
  const on = (name: string) => (listener: (event: object) => void) => {
    hear[name] = listener;
    return () => delete hear[name];
  };
  const scroll = { scrollToPage: (to: object, id?: string) => void went.push([to, id]) };
  const change = { isChanging: true };
  const plugins: Record<string, object> = {
    viewport: { onScrollChange: on('scroll') },
    zoom: { onZoomChange: on('zoom') },
    scroll: { onPageChange: on('page'), forDocument: () => ({ getPageChangeState: () => change }) },
    'document-manager': { getActiveDocumentId: () => 'doc' },
  };
  const registry = {
    getPlugin: (id: string) => Object.assign(id === 'scroll' ? scroll : {}, { provides: () => plugins[id] }),
  } as unknown as PluginRegistry;
  return { registry, scroll, went, change, tell: (name: string, event: object = {}) => hear[name]?.({ documentId: 'doc', ...event }) };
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

  it('goes on when the view is only measured before the jump has moved it', () => {
    const view = viewer();
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 3, behavior: 'instant' });
    view.change.isChanging = false;
    view.tell('page', { pageNumber: 1 });
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
  });
});
