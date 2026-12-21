import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { describe, expect, it } from 'vitest';
import { EXTEND_METHOD, NEAR_METHOD } from '../../vite/embedPatches';
import { EXTEND_HOOK, NEAR_HOOK, extended, installExtendSelection, installLineEnds, installLineSelection } from './extendSelection';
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

describe('a drag to the end of a line', () => {
  // "تاريخ ٢٠٢٦" read from the right: five letters and a space at the right, then the year's digits from the left.
  const glyph = (x: number, flags = 0) => ({ x, y: 100, width: 10, height: 12, flags });
  const geometry = {
    runs: [
      { rect: { x: 150, y: 100, width: 60, height: 12 }, charStart: 0, glyphs: [glyph(200), glyph(190), glyph(180), glyph(170), glyph(160), glyph(150, 1)] },
      { rect: { x: 100, y: 100, width: 40, height: 12 }, charStart: 6, glyphs: [glyph(100), glyph(110), glyph(120), glyph(130)] },
    ],
  };
  const viewer = () => {
    const updates: unknown[][] = [];
    const anchor = new Map<string, { page: number; index: number } | undefined>();
    const plugin: Record<string, unknown> = {
      anchor,
      beginSelection: (documentId: string, page: number, index: number) => anchor.set(documentId, { page, index }),
      updateSelection: (...args: unknown[]) => updates.push([...args, { ...anchor.get(args[0] as string) }]),
      getDocumentState: () => ({ geometry: { 0: geometry } }),
    };
    return { plugin, updates, anchor };
  };
  type Drag = (documentId: string, page: number, index: number, modeId: string) => void;

  it('selects the year whole when the pointer reaches its first digit, at the left end of the line', () => {
    const { plugin, updates } = viewer();
    const undo = installLineEnds({ getPlugin: () => plugin } as unknown as PluginRegistry);
    (plugin.beginSelection as Drag)('doc', 0, 0, 'pointer');
    (plugin.updateSelection as Drag)('doc', 0, 6, 'pointer');
    expect(updates[0]).toEqual(['doc', 0, 9, 'pointer', { page: 0, index: 0 }]);
    // A digit inside the year: that digit.
    (plugin.updateSelection as Drag)('doc', 0, 7, 'pointer');
    expect(updates[1]).toEqual(['doc', 0, 7, 'pointer', { page: 0, index: 0 }]);
    undo();
  });

  it('and begins after the year when the drag goes back from that digit', () => {
    const { plugin, updates } = viewer();
    const own = plugin.updateSelection;
    const undo = installLineEnds({ getPlugin: () => plugin } as unknown as PluginRegistry);
    (plugin.beginSelection as Drag)('doc', 0, 6, 'pointer');
    (plugin.updateSelection as Drag)('doc', 0, 2, 'pointer');
    // Back to the third letter, from the end of the line: the year is inside.
    expect(updates[0]).toEqual(['doc', 0, 2, 'pointer', { page: 0, index: 9 }]);
    // Turned forward again in the same drag: from the digit pressed.
    (plugin.updateSelection as Drag)('doc', 0, 8, 'pointer');
    expect(updates[1]).toEqual(['doc', 0, 8, 'pointer', { page: 0, index: 6 }]);
    undo();
    expect(plugin.updateSelection).toBe(own);
  });

  it('leaves a viewer without those parts alone', () => {
    const plugin: Record<string, unknown> = { beginSelection: () => undefined, updateSelection: () => undefined };
    const own = plugin.updateSelection;
    installLineEnds({ getPlugin: () => plugin } as unknown as PluginRegistry)();
    expect(plugin.updateSelection).toBe(own);
    expect(plugin[NEAR_HOOK]).toBeUndefined();
  });

  it('answers the patched viewer which letter the pointer means, and its own answer when it cannot say', () => {
    expect(NEAR_HOOK).toBe(NEAR_METHOD);
    const { plugin } = viewer();
    const undo = installLineEnds({ getPlugin: () => plugin } as unknown as PluginRegistry);
    const near = plugin[NEAR_HOOK] as (documentId: unknown, page: unknown, point: unknown, hit: unknown, pulling: unknown) => number;
    // A press just above the third letter's box, which the viewer took for its neighbour: the letter the point is over.
    expect(near('doc', 0, { x: 185, y: 99.5 }, 3, false)).toBe(2);
    // A press far from any line: the viewer's own answer.
    expect(near('doc', 0, { x: 185, y: 400 }, -1, false)).toBe(-1);
    // A drag from the first letter into the margin left of the line: the line's last letter as read.
    (plugin.beginSelection as Drag)('doc', 0, 0, 'pointer');
    expect(near('doc', 0, { x: 40, y: 106 }, -1, true)).toBe(9);
    // What is not a page, a point or a document: the viewer's own answer.
    expect(near('doc', 7, { x: 40, y: 106 }, 4, true)).toBe(4);
    expect(near('doc', 0, null, 4, true)).toBe(4);
    expect(near(undefined, 0, { x: 40, y: 106 }, -1, true)).toBe(-1);
    undo();
    expect(plugin[NEAR_HOOK]).toBeUndefined();
  });
});
