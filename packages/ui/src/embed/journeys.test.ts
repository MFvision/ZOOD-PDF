import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { afterOthers, onceArrived } from '../home/pendingPage';
import { installJourneys, pageToName } from './journeys';

/** EmbedPDF's plugins, as far as a journey to a page uses them. */
function viewer(visible?: () => number[]) {
  const went: [object, string | undefined][] = [];
  const hear: Record<string, (event: object) => void> = {};
  const on = (name: string) => (listener: (event: object) => void) => {
    hear[name] = listener;
    return () => delete hear[name];
  };
  const scroll = {
    scrollToPage: (to: object, id?: string) => void went.push([to, id]),
    ...(visible && {
      computeMetrics: () => ({ currentPage: visible()[0], pageVisibilityMetrics: visible().map((pageNumber) => ({ pageNumber, visiblePercentage: 100 })) }),
      getMetrics: () => ({}),
    }),
  };
  const change = { isChanging: true };
  const plugins: Record<string, object> = {
    viewport: { onScrollChange: on('scroll'), forDocument: () => ({ getMetrics: () => ({}) }) },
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

  it('is finished at once by the wheel or a key, which counts from there, and is over when they come again', () => {
    for (const end of [
      () => window.dispatchEvent(new Event('wheel')),
      () => window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' })),
    ]) {
      let visible = [3];
      const view = viewer(() => visible);
      const stop = installJourneys(view.registry);
      view.scroll.scrollToPage({ pageNumber: 9 });
      view.tell('zoom', { documentId: 'other' });
      end();
      expect(view.went[1]).toEqual([{ pageNumber: 9, behavior: 'instant' }, 'doc']);
      visible = [9];
      end();
      view.tell('zoom');
      vi.advanceTimersByTime(10_000);
      expect(view.went).toHaveLength(2);
      stop();
    }
  });

  it('keeps what is pressed before its page is on screen, and does it there, in order, once', () => {
    let visible = [3];
    const view = viewer(() => visible);
    const stop = installJourneys(view.registry);
    const done: string[] = [];
    expect(onceArrived(() => done.push('no page is on its way'))).toBe(false);
    view.scroll.scrollToPage({ pageNumber: 9 });
    expect(onceArrived(() => done.push('Page Down'))).toBe(true);
    expect(onceArrived(() => done.push('End'))).toBe(true);
    view.tell('scroll');
    vi.advanceTimersByTime(1);
    expect(done, 'still on another page').toEqual([]);
    visible = [9];
    view.tell('scroll');
    view.tell('scroll');
    vi.advanceTimersByTime(1);
    expect(done).toEqual(['Page Down', 'End']);
    expect(onceArrived(() => done.push('on screen: the key moves the view itself'))).toBe(false);
    stop();
    expect(onceArrived(() => done.push('the viewer is gone'))).toBe(false);
  });

  it('keeps an arrow to the side behind the keys already kept, and lets it be when there are none', () => {
    const done: string[] = [];
    let visible = [3];
    const view = viewer(() => visible);
    const stop = installJourneys(view.registry);
    const arrow = () => afterOthers(() => done.push('Arrow Left'));
    view.scroll.scrollToPage({ pageNumber: 9 });
    expect(arrow()).toBe(false);
    onceArrived(() => done.push('Page Down'));
    expect(arrow()).toBe(true);
    visible = [9];
    view.tell('scroll');
    // Those are to be done in a moment: pressed before it comes, they are done first.
    expect(arrow()).toBe(false);
    expect(done).toEqual(['Page Down', 'Arrow Left']);
    stop();
    expect(arrow()).toBe(false);
  });

  it('does what was kept before what is pressed next, when a busy computer hears that first', () => {
    for (const next of ['a key of ours', 'Arrow Right', 'the wheel', 'a press']) {
      vi.stubGlobal('Element', class extends EventTarget {});
      let visible = [3];
      const view = viewer(() => visible);
      const stop = installJourneys(view.registry);
      const done: string[] = [];
      view.scroll.scrollToPage({ pageNumber: 9 });
      onceArrived(() => done.push('Page Down'));
      visible = [9];
      view.tell('scroll');
      // No moment has passed: what was kept is still to be done.
      if (next === 'a key of ours') expect(onceArrived(() => done.push('kept'))).toBe(false);
      else if (next === 'Arrow Right') window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowRight' }));
      else window.dispatchEvent(new Event(next === 'the wheel' ? 'wheel' : 'pointerdown'));
      done.push(next);
      vi.advanceTimersByTime(1);
      expect(done).toEqual(['Page Down', next]);
      stop();
    }
  });

  it('is finished by a press on the pages, and not taken up again while the scroll bar is dragged', () => {
    vi.stubGlobal('Element', class extends EventTarget { localName = 'embedpdf-container'; });
    const view = viewer(() => [3]);
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 9 });
    window.dispatchEvent(Object.defineProperty(new Event('pointerdown'), 'target', { value: new Element() }));
    view.tell('zoom');
    vi.advanceTimersByTime(10_000);
    expect(view.went.slice(1)).toEqual([[{ pageNumber: 9, behavior: 'instant' }, 'doc']]);
  });

  it('is over when another page is asked for another way', () => {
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

  it('is not gone to again by the wheel or a key once it is on screen, and Ctrl with the wheel only zooms', () => {
    const view = viewer(() => [40]);
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 40 });
    window.dispatchEvent(Object.assign(new Event('wheel'), { ctrlKey: true }));
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
    window.dispatchEvent(new Event('wheel'));
    view.tell('zoom');
    expect(view.went).toHaveLength(2);
  });

  it('goes there again when the view came to rest elsewhere, but not for ever, nor once the person moves it', () => {
    let visible = [6];
    const view = viewer(() => visible);
    installJourneys(view.registry);
    view.scroll.scrollToPage({ pageNumber: 40 });
    vi.advanceTimersByTime(1500);
    expect(view.went[1]).toEqual([{ pageNumber: 40, behavior: 'instant' }, 'doc']);
    visible = [40, 41];
    vi.advanceTimersByTime(5000);
    expect(view.went).toHaveLength(2);
    visible = [6];
    view.scroll.scrollToPage({ pageNumber: 40 });
    vi.advanceTimersByTime(10_000);
    expect(view.went).toHaveLength(6);
  });
});

describe('the page named', () => {
  const seen = (...shown: [number, number][]) => ({
    currentPage: 5,
    pageVisibilityMetrics: shown.map(([pageNumber, visiblePercentage]) => ({ pageNumber, visiblePercentage })),
  });

  it('is the one asked for while most of it is on screen', () => {
    expect(pageToName(seen([4, 30], [5, 100], [6, 99.99]), 6, 5)).toBe(6);
    expect(pageToName(seen([4, 97], [5, 100], [6, 80]), 4, 5)).toBe(4);
    expect(pageToName(seen([5, 20], [4, 10]), 5, 4)).toBe(5);
    expect(pageToName(seen([5, 100], [6, 40]), 6, 6)).toBe(5);
  });

  it('is the one named before while it is seen as well as any, else the one seen best', () => {
    expect(pageToName(seen([5, 100], [6, 99.99999]), undefined, 6)).toBe(6);
    expect(pageToName(seen([5, 100], [6, 97]), undefined, 6)).toBe(5);
    expect(pageToName(seen(), 6, 6)).toBe(5);
  });
});
