import { describe, expect, it } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { DESKTOP_CANNOT, WARRAQ_OWNS, addRedactionMarks, disabledCategories, selectPageText, unionBox, watchToggles, watchZoom, whenLaidOut } from './embedControl';
import type { EmbedZoom } from './embedControl';
import type { ViewToggles } from './embedControl';

describe('search-and-redact marks in the EmbedPDF view', () => {
  it('one pending text mark per match, over exactly its glyph boxes', () => {
    const added: unknown[][] = [];
    let pendingCount = 1;
    const plugins: Record<string, unknown> = {
      'document-manager': { getActiveDocumentId: () => 'doc-1' },
      redaction: {
        forDocument: (id: string) => {
          expect(id).toBe('doc-1');
          return {
            getState: () => ({ pendingCount }),
            addPending: (items: unknown[]) => {
              added.push(items);
              pendingCount += items.length;
            },
          };
        },
      },
    };
    const registry = { getPlugin: (id: string) => ({ provides: () => plugins[id] }) } as unknown as PluginRegistry;
    let n = 0;
    const count = addRedactionMarks(
      registry,
      [
        { page: 0, text: 'Haddad', rects: [{ x: 280, y: 50, width: 40, height: 14 }] },
        // Split by bidi across a line: two boxes, one mark around both.
        { page: 2, text: 'نادية 2026', rects: [{ x: 100, y: 300, width: 30, height: 16 }, { x: 200, y: 300, width: 20, height: 16 }] },
        { page: 1, text: 'nothing drawn', rects: [] },
      ],
      () => `id-${(n += 1)}`,
    );
    expect(count).toBe(2);
    expect(added).toHaveLength(1);
    const [first, second] = added[0] as Record<string, unknown>[];
    expect(first).toMatchObject({
      id: 'id-1',
      page: 0,
      kind: 'text',
      text: 'Haddad',
      rect: { origin: { x: 280, y: 50 }, size: { width: 40, height: 14 } },
    });
    expect(second).toMatchObject({ page: 2, rect: { origin: { x: 100, y: 300 }, size: { width: 120, height: 16 } } });
    expect((second?.rects as unknown[]).length).toBe(2);
  });

  it('counts only what EmbedPDF took: none on a file that forbids changing its content', () => {
    // EmbedPDF's addPendingItems returns without a word when the document
    // lacks the ModifyContents permission.
    const plugins: Record<string, unknown> = {
      'document-manager': { getActiveDocumentId: () => 'doc-1' },
      redaction: { forDocument: () => ({ getState: () => ({ pendingCount: 0 }), addPending: () => {} }) },
    };
    const registry = { getPlugin: (id: string) => ({ provides: () => plugins[id] }) } as unknown as PluginRegistry;
    const marks = [{ page: 0, text: 'Haddad', rects: [{ x: 280, y: 50, width: 40, height: 14 }] }];
    expect(addRedactionMarks(registry, marks, () => 'id')).toBe(0);
  });

  it('the box around several', () => {
    expect(unionBox([{ x: 5, y: 10, width: 5, height: 5 }, { x: 0, y: 12, width: 2, height: 10 }])).toEqual({ x: 0, y: 10, width: 10, height: 12 });
  });
});

describe("EmbedPDF's commands Warraq switches off", () => {
  it('always: its Open, Close and Download, which went around Warraq', () => {
    expect(disabledCategories(false)).toEqual(WARRAQ_OWNS);
    expect(WARRAQ_OWNS).toEqual(['document-open', 'document-close', 'document-export']);
  });

  it('on desktop also: the browser print, which the webview does not have', () => {
    expect(disabledCategories(true)).toEqual([...WARRAQ_OWNS, ...DESKTOP_CANNOT]);
    expect(DESKTOP_CANNOT).toEqual(['document-print']);
  });
});

describe('the toggles the toolbar and the menus show', () => {
  it('follow EmbedPDF whenever one of their commands changes, and only then', () => {
    const active = new Set<string>(['zoom:fit-width']);
    let changed: ((event: { commandId: string }) => void) | null = null;
    const plugins: Record<string, unknown> = {
      commands: {
        resolve: (id: string) => ({ active: active.has(id) }),
        onCommandStateChanged: (listener: (event: { commandId: string }) => void) => {
          changed = listener;
          return () => (changed = null);
        },
      },
      'document-manager': { onActiveDocumentChanged: () => () => undefined },
    };
    const registry = { getPlugin: (id: string) => ({ provides: () => plugins[id] }) } as unknown as PluginRegistry;
    const seen: ViewToggles[] = [];
    const stop = watchToggles(registry, (toggles) => seen.push(toggles));
    expect(seen).toEqual([{ 'fit-width': true, 'fit-page': false, sidebar: false, find: false }]);

    active.add('panel:toggle-sidebar');
    changed!({ commandId: 'panel:toggle-sidebar' });
    expect(seen.at(-1)).toEqual({ 'fit-width': true, 'fit-page': false, sidebar: true, find: false });
    changed!({ commandId: 'annotation:add-ink' });
    expect(seen).toHaveLength(2);
    stop();
    expect(changed).toBeNull();
  });
});

describe('Ctrl+A in the page view', () => {
  const registryWith = (plugins: Record<string, unknown>) =>
    ({ getPlugin: (id: string) => (id in plugins ? { provides: () => plugins[id] } : null) }) as unknown as PluginRegistry;

  it('selects the whole page on screen (zero-based for EmbedPDF), for Ctrl+C to copy', () => {
    const ranges: unknown[] = [];
    const registry = registryWith({
      scroll: { getMetrics: () => ({ currentPage: 3, visiblePages: [2, 3] }), getCurrentPage: () => 3 },
      selection: {
        setSelection: (range: unknown) => {
          ranges.push(range);
          return { wait: () => undefined };
        },
      },
    });
    expect(selectPageText(registry)).toBe(true);
    expect(ranges).toEqual([{ start: { page: 2, index: 0 }, end: { page: 2, index: Number.MAX_SAFE_INTEGER } }]);
  });

  it('does nothing, and says so, without a selection plugin or a page', () => {
    expect(selectPageText(registryWith({ scroll: { getMetrics: () => ({ currentPage: 1, visiblePages: [1] }) } }))).toBe(false);
    expect(
      selectPageText(
        registryWith({
          scroll: { getMetrics: () => { throw new Error('no document'); }, getCurrentPage: () => 0 },
          selection: { setSelection: () => ({ wait: () => undefined }) },
        }),
      ),
    ).toBe(false);
  });
});

describe('a document EmbedPDF is still laying out', () => {
  /** EmbedPDF's viewport as far as Warraq asks: which documents its zoom plugin still holds back. */
  const viewport = (held: Set<string>, open: Set<string>) => {
    const listeners = new Set<() => void>();
    let last = false;
    return {
      plugin: {
        hasGate: (key: string, id: string) => {
          if (!open.has(id)) throw new Error(`Viewport state not found for document: ${id}`);
          return key === 'zoom' && held.has(id);
        },
        // A new listener is told the last change at once, as EmbedPDF's does.
        onGateChange: (listener: () => void) => {
          listeners.add(listener);
          if (last) listener();
          return () => listeners.delete(listener);
        },
      },
      change: () => {
        last = true;
        for (const listener of [...listeners]) listener();
      },
      listeners,
    };
  };
  const registryOf = (plugins: Record<string, unknown>) => ({ getPlugin: (id: string) => (plugins[id] ? { provides: () => plugins[id] } : null) }) as unknown as PluginRegistry;
  const settledIn = async (promise: Promise<boolean>) => Promise.race([promise, new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 5))]);

  it('is waited for until its first zoom is set, however long the load takes', async () => {
    const held = new Set(['doc-1', 'doc-2']);
    const view = viewport(held, new Set(['doc-1', 'doc-2']));
    const laidOut = whenLaidOut(registryOf({ viewport: view.plugin }), 'doc-1');
    expect(await settledIn(laidOut)).toBe('waiting');
    // Another document is let go: not this one.
    held.delete('doc-2');
    view.change();
    expect(await settledIn(laidOut)).toBe('waiting');
    held.delete('doc-1');
    view.change();
    expect(await laidOut).toBe(true);
    expect(view.listeners.size, 'it stops listening').toBe(0);
  });

  it('is not waited for once it is laid out, or when the viewer holds nothing back', async () => {
    const view = viewport(new Set(), new Set(['doc-1']));
    expect(await whenLaidOut(registryOf({ viewport: view.plugin }), 'doc-1')).toBe(true);
    expect(view.listeners.size).toBe(0);
    expect(await whenLaidOut(registryOf({}), 'doc-1')).toBe(true);
    // Nor a viewer whose viewport has no such hold to ask about.
    expect(await whenLaidOut(registryOf({ viewport: {} }), 'doc-1')).toBe(true);
  });

  it('says so when the document is closed before it was laid out', async () => {
    const open = new Set(['doc-1']);
    const view = viewport(new Set(['doc-1']), open);
    const laidOut = whenLaidOut(registryOf({ viewport: view.plugin }), 'doc-1');
    open.delete('doc-1');
    view.change();
    expect(await laidOut).toBe(false);
    expect(view.listeners.size).toBe(0);
    // Asked about a document already gone: the same, at once.
    expect(await whenLaidOut(registryOf({ viewport: view.plugin }), 'doc-9')).toBe(false);
    // And one let go by the change a new listener is told of at once.
    const again = viewport(new Set(['doc-2']), new Set(['doc-2']));
    again.change();
    expect(await settledIn(whenLaidOut(registryOf({ viewport: again.plugin }), 'doc-2'))).toBe('waiting');
    expect(again.listeners.size).toBe(1);
  });

  it('the zoom that is followed says which document it is the zoom of', () => {
    let onZoom: (event: { documentId?: string; newZoom: number; level: unknown }) => void = () => {};
    let onActive: () => void = () => {};
    let active: string | null = 'doc-1';
    const plugins: Record<string, unknown> = {
      zoom: {
        getState: () => ({ zoomLevel: 'fit-page', currentZoomLevel: 0.9 }),
        onZoomChange: (listener: typeof onZoom) => {
          onZoom = listener;
          return () => {};
        },
      },
      'document-manager': {
        getActiveDocumentId: () => active,
        onActiveDocumentChanged: (listener: () => void) => {
          onActive = listener;
          return () => {};
        },
      },
    };
    const seen: [EmbedZoom, string | null][] = [];
    watchZoom(registryOf(plugins), (zoom, id) => seen.push([zoom, id]));
    expect(seen).toEqual([[{ scale: 0.9, mode: 'fit-page' }, 'doc-1']]);
    onZoom({ documentId: 'doc-2', newZoom: 1.5, level: 1.5 });
    active = 'doc-2';
    onActive();
    expect(seen.slice(1)).toEqual([
      [{ scale: 1.5, mode: 'custom' }, 'doc-2'],
      [{ scale: 0.9, mode: 'fit-page' }, 'doc-2'],
    ]);
  });
});
