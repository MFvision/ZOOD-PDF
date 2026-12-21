import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { describe, expect, it } from 'vitest';
import { EXTEND_METHOD } from '../../vite/embedPatches';
import { EXTEND_HOOK, extended, installExtendSelection, installLineSelection } from './extendSelection';
import type { TextRange } from './extendSelection';

const range = (a: [number, number], b: [number, number]): TextRange => ({ start: { page: a[0], index: a[1] }, end: { page: b[0], index: b[1] } });

describe('Shift+click', () => {
  it('reaches from where the selection starts to the letter clicked', () => {
    expect(extended(range([0, 10], [0, 20]), { page: 0, index: 40 })).toEqual(range([0, 10], [0, 40]));
    expect(extended(range([0, 10], [0, 20]), { page: 2, index: 3 })).toEqual(range([0, 10], [2, 3]));
    // Inside the selection: it ends there.
    expect(extended(range([0, 10], [0, 20]), { page: 0, index: 15 })).toEqual(range([0, 10], [0, 15]));
  });

  it('reaches back from where it ends when the letter is before its start', () => {
    expect(extended(range([1, 10], [1, 20]), { page: 1, index: 2 })).toEqual(range([1, 2], [1, 20]));
    expect(extended(range([1, 10], [1, 20]), { page: 0, index: 90 })).toEqual(range([0, 90], [1, 20]));
  });

  it('is a plain click when nothing is selected', () => {
    expect(extended(null, { page: 0, index: 4 })).toBeNull();
  });

  it('is the method the patched viewer calls, and sets the selection through the plugin', () => {
    expect(EXTEND_HOOK).toBe(EXTEND_METHOD);
    let selection: TextRange | null = range([0, 5], [0, 9]);
    const set: TextRange[] = [];
    const scope = {
      getState: () => ({ selection }),
      setSelection: (to: TextRange) => {
        set.push(to);
        return { wait: () => undefined };
      },
    };
    const plugin: Record<string, unknown> = { provides: () => ({ forDocument: () => scope }) };
    const registry = { getPlugin: (id: string) => (id === 'selection' ? plugin : null) } as unknown as PluginRegistry;
    const undo = installExtendSelection(registry);
    const hook = plugin[EXTEND_HOOK] as (documentId: unknown, page: unknown, index: unknown) => boolean;
    expect(hook('doc', 0, 30)).toBe(true);
    expect(set).toEqual([range([0, 5], [0, 30])]);
    // Nothing selected, or an argument that is not what the viewer sends: the click is the viewer's own.
    selection = null;
    expect(hook('doc', 0, 30)).toBe(false);
    expect(hook(undefined, 0, 30)).toBe(false);
    expect(hook('doc', 0.5, 30)).toBe(false);
    undo();
    expect(plugin[EXTEND_HOOK]).toBeUndefined();
  });
});

describe('a triple click', () => {
  const glyph = (x: number) => ({ x, y: 100, width: 10, height: 12, flags: 0 });
  const geometry = {
    runs: [
      { rect: { x: 100, y: 100, width: 30, height: 12 }, charStart: 0, glyphs: [glyph(100), glyph(110), glyph(120)] },
      { rect: { x: 130, y: 100, width: 20, height: 12 }, charStart: 3, glyphs: [glyph(130), glyph(140)] },
      { rect: { x: 100, y: 130, width: 20, height: 12 }, charStart: 5, glyphs: [{ ...glyph(100), y: 130 }, { ...glyph(110), y: 130 }] },
    ],
  };

  it('selects the whole line through the plugin, and falls back to the viewer\'s own', () => {
    const applied: unknown[][] = [];
    const theirs: unknown[][] = [];
    const plugin: Record<string, unknown> = {
      selectLine: (...args: unknown[]) => theirs.push(args),
      applyInstantSelection: (...args: unknown[]) => applied.push(args),
      getDocumentState: () => ({ geometry: { 0: geometry } }),
    };
    const own = plugin.selectLine;
    const registry = { getPlugin: () => plugin } as unknown as PluginRegistry;
    const undo = installLineSelection(registry);
    const select = plugin.selectLine as (documentId: string, page: number, index: number, modeId: string) => void;
    select('doc', 0, 4, 'pointer');
    expect(applied).toEqual([['doc', 0, 0, 4, 'pointer']]);
    select('doc', 0, 6, 'pointer');
    expect(applied[1]).toEqual(['doc', 0, 5, 6, 'pointer']);
    // A page it has no geometry for: the viewer's own.
    select('doc', 3, 6, 'pointer');
    expect(theirs).toEqual([['doc', 3, 6, 'pointer']]);
    undo();
    expect(plugin.selectLine).toBe(own);
  });

  it('leaves a viewer without those parts alone', () => {
    const plugin: Record<string, unknown> = { selectLine: () => undefined };
    const own = plugin.selectLine;
    installLineSelection({ getPlugin: () => plugin } as unknown as PluginRegistry)();
    expect(plugin.selectLine).toBe(own);
  });
});
