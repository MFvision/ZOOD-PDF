import { describe, expect, it } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { deleteSelectedMarks, embedLayerOpen, formToolInHand, putToolAway, toolInHand, watchHandOnPage } from './markKeys';

/** EmbedPDF's plugins, as far as the keys use them. */
function viewer({ selected = [] as string[], locked = [] as string[], pending = false, documentOpen = true, tool = null as string | null, mode = 'pointerMode', menus = 0, modal = false } = {}) {
  const ran: string[] = [];
  const closed = () => {
    throw new Error('No active document');
  };
  const plugins: Record<string, unknown> = {
    'document-manager': { getActiveDocumentId: () => (documentOpen ? 'doc-1' : null) },
    commands: { execute: (id: string) => ran.push(id), resolve: () => ({}) },
    redaction: { forDocument: () => ({ getSelectedPending: () => (pending ? { page: 0, id: 'r1' } : null) }) },
    annotation: {
      forDocument: () => ({
        getSelectedAnnotations: () => (documentOpen ? selected.map((id) => ({ object: { id, pageIndex: 0 } })) : closed()),
        isAnnotationLocked: ({ id }: { id: string }) => locked.includes(id),
        getActiveTool: () => (tool ? { id: tool } : null),
        setActiveTool: (id: string | null) => ran.push(`tool:${id}`),
      }),
    },
    'interaction-manager': {
      getDefaultMode: () => 'pointerMode',
      forDocument: () => ({ getActiveMode: () => mode, activateDefaultMode: () => ran.push('mode:default') }),
    },
    ui: { forDocument: () => ({ getOpenMenus: () => Array.from({ length: menus }), isModalOpen: () => modal }) },
  };
  const registry = { getPlugin: (id: string) => (plugins[id] ? { provides: () => plugins[id] } : null) } as unknown as PluginRegistry;
  return { registry, ran };
}

describe('Delete and Backspace on the page', () => {
  it('do what the bin button beside the mark does', () => {
    const { registry, ran } = viewer({ selected: ['a', 'b'] });
    expect(deleteSelectedMarks(registry)).toBe(true);
    expect(ran).toEqual(['annotation:delete-all-selected']);
  });

  it('leave the key alone with nothing selected, or no file open', () => {
    for (const view of [viewer(), viewer({ documentOpen: false, selected: ['a'] })]) {
      expect(deleteSelectedMarks(view.registry)).toBe(false);
      expect(view.ran).toEqual([]);
    }
  });

  it('leave a mark its file has locked', () => {
    const { registry, ran } = viewer({ selected: ['a', 'b'], locked: ['b'] });
    expect(deleteSelectedMarks(registry)).toBe(false);
    expect(ran).toEqual([]);
  });

  it('take a redaction mark out through the plugin that counts them', () => {
    const { registry, ran } = viewer({ selected: ['a'], pending: true });
    expect(deleteSelectedMarks(registry)).toBe(true);
    expect(ran).toEqual(['redaction:delete-selected']);
  });
});

describe('Escape on the page', () => {
  it('puts the drawing tool away', () => {
    const { registry, ran } = viewer({ tool: 'square', mode: 'square' });
    expect(putToolAway(registry)).toBe(true);
    expect(ran).toEqual(['tool:null']);
  });

  it('ends a mode that waits for a click and is not a drawing tool, as marking for redaction', () => {
    const { registry, ran } = viewer({ mode: 'redactArea' });
    expect(putToolAway(registry)).toBe(true);
    expect(ran).toEqual(['mode:default']);
  });

  it('leaves the pointer and the hand, which draw nothing', () => {
    for (const view of [viewer(), viewer({ mode: 'panMode' }), viewer({ documentOpen: false, tool: 'square' })]) {
      expect(putToolAway(view.registry)).toBe(false);
      expect(view.ran).toEqual([]);
    }
  });

  it('knows when a menu or dialog of the viewer is open', () => {
    expect(embedLayerOpen(viewer().registry)).toBe(false);
    expect(embedLayerOpen(viewer({ menus: 1 }).registry)).toBe(true);
    expect(embedLayerOpen(viewer({ modal: true }).registry)).toBe(true);
  });
});

describe('the tool in the hand', () => {
  it('is named as EmbedPDF names it, and neither the pointer nor the hand that moves the page is one', () => {
    expect(toolInHand(viewer({ tool: 'freeText', mode: 'freeText' }).registry)).toBe('freeText');
    expect(toolInHand(viewer({ mode: 'marqueeRedact' }).registry)).toBe('marqueeRedact');
    for (const none of [viewer(), viewer({ mode: 'panMode' }), viewer({ documentOpen: false, tool: 'ink' })]) {
      expect(toolInHand(none.registry)).toBeNull();
    }
  });

  it('makes form fields, or does not', () => {
    expect(formToolInHand(viewer({ tool: 'formTextField', mode: 'formTextField' }).registry)).toBe(true);
    for (const other of [viewer({ tool: 'freeText' }), viewer()]) expect(formToolInHand(other.registry)).toBe(false);
  });
});

describe('the hand on the page', () => {
  it('is told when a tool is taken or a mark chosen, and when neither is left', () => {
    let tool: string | null = null;
    let selected: string[] = [];
    let changed = () => {};
    const annotation = {
      forDocument: () => ({ getActiveTool: () => (tool ? { id: tool } : null), getSelectedAnnotations: () => selected }),
      onStateChange: (listener: () => void) => ((changed = listener), () => (changed = () => {})),
    };
    const plugins: Record<string, unknown> = { annotation, 'document-manager': { getActiveDocumentId: () => 'doc-1' } };
    const registry = { getPlugin: (id: string) => (plugins[id] ? { provides: () => plugins[id] } : null) } as unknown as PluginRegistry;
    const told: boolean[] = [];
    const stop = watchHandOnPage(registry, (busy) => told.push(busy));
    tool = 'signatureStamp';
    changed();
    [tool, selected] = [null, ['a']];
    changed();
    selected = [];
    changed();
    stop();
    tool = 'square';
    changed();
    expect(told).toEqual([false, true, false]);
  });
});
