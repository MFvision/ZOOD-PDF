import { PdfTaskHelper } from '@embedpdf/models';
import type { PdfPageGeometry } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { describe, expect, it } from 'vitest';
import { EXTEND_METHOD, NEAR_METHOD } from '../../vite/embedPatches';
import { installReadingOrder, installWarraqText } from './embedText';
import type { TextReading } from './embedText';
import { EXTEND_HOOK, NEAR_HOOK, extended, installExtendSelection, installLineEnds, installLineSelection, installWordSelection } from './extendSelection';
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

describe('a double click', () => {
  // "دون حساب" as a browser prints it in Noto Naskh, as PDFium counts it: from the left, a line break after each
  // piece, and for "ن" only its dot, with a gap of 4 pt between it and "دو". The real space after it was dropped.
  const glyph = (x: number, flags = 0) => ({ x, y: 100, width: flags === 2 ? 0 : 10, height: flags === 2 ? 0 : 12, flags });
  const empty = (charStart: number) => ({ rect: { x: 0, y: 0, width: 0, height: 0 }, charStart, glyphs: [glyph(0, 2), glyph(0, 2)] });
  const pdfium: PdfPageGeometry = {
    runs: [
      { rect: { x: 100, y: 100, width: 40, height: 12 }, charStart: 0, glyphs: [glyph(130), glyph(120), glyph(110), glyph(100)] },
      empty(4),
      { rect: { x: 150, y: 100, width: 10, height: 12 }, charStart: 6, glyphs: [glyph(150)] },
      empty(7),
      { rect: { x: 164, y: 100, width: 20, height: 12 }, charStart: 9, glyphs: [glyph(174), glyph(164)] },
      empty(11),
    ],
  };
  const text = 'حساب\r\nن\r\nدو\r\n';
  const doc = { id: 'doc', pageCount: 1, pages: [{ index: 0, size: { width: 600, height: 800 }, rotation: 0 }] } as never;

  /** A viewer whose page is counted in reading order, and Warraq's reading of it. */
  async function viewer(reading: () => Promise<TextReading | null>) {
    const engine = {
      searchAllPages: () => PdfTaskHelper.resolve({ results: [], total: 0 }),
      getTextSlices: () => PdfTaskHelper.resolve([text]),
      getPageGeometry: () => PdfTaskHelper.resolve(pdfium),
    };
    const state: { geometry: Record<number, PdfPageGeometry>; selection: TextRange | null } = { geometry: {}, selection: null };
    const applied: unknown[][] = [];
    const theirs: unknown[][] = [];
    const plugin: Record<string, unknown> = {
      // EmbedPDF's own word: the piece clicked.
      selectWord: (...args: unknown[]) => {
        theirs.push(args);
        state.selection = range([0, args[2] as number], [0, args[2] as number]);
      },
      applyInstantSelection: (...args: unknown[]) => {
        applied.push(args);
        state.selection = range([0, args[2] as number], [0, args[3] as number]);
      },
      getDocumentState: () => state,
    };
    const registry = { getPlugin: () => plugin, getEngine: () => engine } as unknown as PluginRegistry;
    const undoOrder = installReadingOrder(registry);
    const undoText = installWarraqText(registry, reading);
    // The page as the selection holds it: "دو", a guessed space, "ن", a guessed space, "حساب".
    state.geometry[0] = await (engine.getPageGeometry as (doc: unknown, page: unknown) => { toPromise(): Promise<PdfPageGeometry> })(doc, { index: 0 }).toPromise();
    const own = plugin.selectWord;
    const undo = installWordSelection(registry);
    const select = (index: number) => (plugin.selectWord as (documentId: string, page: number, index: number, modeId: string) => void)('doc', 0, index, 'pointer');
    return { plugin, state, applied, theirs, select, own, undo: () => (undo(), undoText(), undoOrder()) };
  }
  const core = (asked: unknown[] = []): TextReading => ({
    call: async <T,>(op: string, args?: unknown) => {
      asked.push([op, args]);
      return { result: { text: 'يعمل دون حساب،\nويحفظ' } as T };
    },
  });
  const settled = () => new Promise((done) => setTimeout(done, 0));

  it('takes the word as the core reads it: at once when the page\'s words are known, and a moment after the click when they are not yet', async () => {
    const asked: unknown[] = [];
    const { applied, theirs, select, state, undo } = await viewer(async () => core(asked));
    // The first double click on the page, on the dot of "ن": EmbedPDF's own word for now…
    select(3);
    expect(theirs).toEqual([['doc', 0, 3, 'pointer']]);
    expect(applied).toEqual([]);
    // …and the whole of "دون" once the core has read the page, all of it, once.
    await settled();
    expect(applied).toEqual([['doc', 0, 0, 3, 'pointer']]);
    expect(asked).toEqual([['view.text', { page: 0, boxes: [{ x: -1e6, y: -1e6, width: 2e6, height: 2e6 }] }]]);
    // From then on at once, from either piece, without asking again.
    select(0);
    expect(applied[1]).toEqual(['doc', 0, 0, 3, 'pointer']);
    expect(theirs).toHaveLength(1);
    // "حساب" is not a word of the page ("حساب،" is, with its comma): EmbedPDF's own.
    select(6);
    expect(theirs[1]).toEqual(['doc', 0, 6, 'pointer']);
    await settled();
    expect(applied).toHaveLength(2);
    expect(asked).toHaveLength(1);
    expect(state.selection).toEqual(range([0, 6], [0, 6]));
    undo();
  });

  it('leaves alone what was selected while the words were being read', async () => {
    const { applied, theirs, select, state, undo } = await viewer(async () => core());
    select(3);
    // A drag began before the answer came.
    state.selection = range([0, 1], [0, 8]);
    await settled();
    expect(theirs).toHaveLength(1);
    expect(applied).toEqual([]);
    expect(state.selection).toEqual(range([0, 1], [0, 8]));
    undo();
  });

  it('keeps EmbedPDF\'s own word without a reading or with a core that fails, asks again the next time, and is undone', async () => {
    let reading: TextReading | null = null;
    const { plugin, applied, theirs, select, own, undo } = await viewer(async () => reading);
    select(3);
    await settled();
    expect(theirs).toHaveLength(1);
    expect(applied).toEqual([]);
    reading = {
      call: async () => {
        throw new Error('E_PARSE');
      },
    };
    select(3);
    await settled();
    expect(theirs).toHaveLength(2);
    expect(applied).toEqual([]);
    // The reading is there now.
    reading = core();
    select(3);
    await settled();
    expect(theirs).toHaveLength(3);
    expect(applied).toEqual([['doc', 0, 0, 3, 'pointer']]);
    undo();
    expect(plugin.selectWord).toBe(own);
  });

  it('leaves a viewer without those parts alone', () => {
    const plugin: Record<string, unknown> = { selectWord: () => undefined };
    const own = plugin.selectWord;
    installWordSelection({ getPlugin: () => plugin } as unknown as PluginRegistry)();
    expect(plugin.selectWord).toBe(own);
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
