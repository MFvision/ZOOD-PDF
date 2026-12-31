import { describe, expect, it } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { deleteSelectedMarks } from './markKeys';

/** EmbedPDF's plugins, as far as the keys use them. */
function viewer({ selected = [] as string[], locked = [] as string[], pending = false, documentOpen = true } = {}) {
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
      }),
    },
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
