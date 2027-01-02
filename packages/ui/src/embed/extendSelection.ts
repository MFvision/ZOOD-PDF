import type { PdfPageGeometry } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';
import { pageWords, readPageWords } from './embedText';
import { letterNear, lineAt, reachOnLine, wordAt } from './readingOrder';
import type { PagePoint } from './readingOrder';
import { endSelectAll } from './selectAll';

/**
 * Shift+click reaches the selection to the letter clicked, as in every
 * reader and every text field. EmbedPDF has no such gesture: a click with
 * Shift held was a plain click, which cleared the selection.
 *
 * Its pointer handler is patched (`vite/embedPatches.ts`) to ask the
 * selection plugin's own `EXTEND_HOOK` method first when Shift is held on a
 * letter; that method is put there from here.
 */

/** The method the patched viewer calls on its selection plugin (`EXTEND_METHOD` in `vite/embedPatches.ts`; a test holds the two together). */
export const EXTEND_HOOK = '__warraqExtend';

export interface TextPoint {
  page: number;
  index: number;
}
export interface TextRange {
  start: TextPoint;
  end: TextPoint;
}

const before = (a: TextPoint, b: TextPoint) => a.page < b.page || (a.page === b.page && a.index < b.index);

/**
 * The selection once it reaches to `to`: from where it starts to the letter
 * clicked, or — clicked before its start — from that letter to where it ends.
 * Null when there is nothing selected to reach from.
 */
export function extended(selection: TextRange | null | undefined, to: TextPoint): TextRange | null {
  if (!selection) return null;
  return before(to, selection.start) ? { start: to, end: selection.end } : { start: selection.start, end: to };
}

interface Selection {
  forDocument(documentId: string): {
    getState(): { selection: TextRange | null };
    setSelection(range: TextRange): { wait(done: () => void, failed: () => void): void };
  };
}

/** Puts the Shift+click method on the viewer's selection plugin; returns the undo. */
export function installExtendSelection(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('selection') as unknown as Record<string, unknown> | null;
  const selection = capability<Selection>(registry, 'selection');
  if (!plugin || !selection) return () => undefined;
  const extend = (documentId: unknown, page: unknown, index: unknown): boolean => {
    if (typeof documentId !== 'string' || !Number.isInteger(page) || !Number.isInteger(index)) return false;
    try {
      const scope = selection.forDocument(documentId);
      const held = scope.getState().selection;
      if (!held) return false;
      const to = { page: page as number, index: index as number };
      // The letter at the end of its line reaches the whole line, as a drag does.
      const geometry = (plugin as Dragging).getDocumentState?.(documentId).geometry?.[to.page];
      if (geometry) to.index = reachOnLine(geometry, to.index, !before(to, held.start));
      const range = extended(held, to);
      if (!range) return false;
      // "Everything" (Ctrl+A) is no longer what is selected.
      endSelectAll(registry);
      scope.setSelection(range).wait(
        () => undefined,
        () => undefined,
      );
      return true;
    } catch {
      return false;
    }
  };
  plugin[EXTEND_HOOK] = extend;
  return () => {
    if (plugin[EXTEND_HOOK] === extend) delete plugin[EXTEND_HOOK];
  };
}

/** The method the patched viewer asks which letter a press or a drag means (`NEAR_METHOD` in `vite/embedPatches.ts`; a test holds the two together). */
export const NEAR_HOOK = '__warraqNear';

/** EmbedPDF's selection plugin, as far as a drag goes. */
interface Dragging {
  beginSelection?: (documentId: string, page: number, index: number, modeId: string) => void;
  updateSelection?: (documentId: string, page: number, index: number, modeId: string) => void;
  /** Where the drag began, for each document. */
  anchor?: Map<string, TextPoint | undefined>;
  getDocumentState?: (documentId: string) => { geometry?: Record<number, PdfPageGeometry | undefined> };
}

/**
 * A drag that reaches the letter at the end of a line selects the line to
 * its end, and one that began on the letter at a line's start begins with
 * the line (`reachOnLine`): in an Arabic line that ends with a number, the
 * letter at the left end is the number's first digit, and the selection
 * stopped there in the count. EmbedPDF selects from the letter pressed to
 * the letter under the pointer; both are set right here as it goes. Returns
 * the undo.
 */
export function installLineEnds(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('selection') as unknown as Dragging | null;
  const begin = plugin?.beginSelection;
  const update = plugin?.updateSelection;
  if (!plugin || typeof begin !== 'function' || typeof update !== 'function') return () => undefined;
  if (!(plugin.anchor instanceof Map) || typeof plugin.getDocumentState !== 'function') return () => undefined;
  const anchor = plugin.anchor;
  /** The letter each document's drag began on, as pressed: the viewer's own anchor moves to the end of the line with the drag's direction. */
  const pressed = new Map<string, TextPoint>();

  const beginSelection: NonNullable<Dragging['beginSelection']> = (documentId, page, index, modeId) => {
    pressed.set(documentId, { page, index });
    begin.call(plugin, documentId, page, index, modeId);
  };
  const updateSelection: NonNullable<Dragging['updateSelection']> = (documentId, page, index, modeId) => {
    let to = index;
    try {
      const from = pressed.get(documentId);
      const pages = plugin.getDocumentState!(documentId).geometry;
      if (from && anchor.get(documentId) && pages) {
        const forward = !before({ page, index }, from);
        const here = pages[page];
        const there = pages[from.page];
        if (here) to = reachOnLine(here, index, forward);
        if (there) anchor.set(documentId, { page: from.page, index: reachOnLine(there, from.index, !forward) });
      }
    } catch {
      // The letter under the pointer, as the viewer has it.
      to = index;
    }
    update.call(plugin, documentId, page, to, modeId);
  };
  /**
   * Which letter the pointer means (`letterNear`): asked by the patched
   * viewer for a press on text and at every move of a drag. Beside a line,
   * a drag going forward takes nothing of a line it is before, and one going
   * back nothing of a line it is past.
   */
  const near = (documentId: unknown, page: unknown, point: unknown, hit: unknown, pulling: unknown): number => {
    const theirs = typeof hit === 'number' ? hit : -1;
    try {
      if (typeof documentId !== 'string' || typeof page !== 'number' || !isPoint(point)) return theirs;
      const geometry = plugin.getDocumentState!(documentId).geometry?.[page];
      // A press on the page: its words are read now, to be known by the second click of a double click (`installWordSelection`).
      if (geometry) void readPageWords(registry, geometry);
      const found = geometry ? letterNear(geometry, point, theirs, pulling === true) : null;
      if (!found) return theirs;
      const from = anchor.get(documentId) ? pressed.get(documentId) : undefined;
      if (found.beside && from) {
        const forward = !before({ page, index: found.index }, from);
        if (forward && found.beside === 'start' && found.before >= 0 && !before({ page, index: found.before }, from)) return found.before;
        if (!forward && found.beside === 'end' && found.after >= 0 && !before(from, { page, index: found.after })) return found.after;
      }
      return found.index;
    } catch {
      return theirs;
    }
  };
  plugin.beginSelection = beginSelection;
  plugin.updateSelection = updateSelection;
  (plugin as Record<string, unknown>)[NEAR_HOOK] = near;
  return () => {
    if (plugin.beginSelection === beginSelection) plugin.beginSelection = begin;
    if (plugin.updateSelection === updateSelection) plugin.updateSelection = update;
    if ((plugin as Record<string, unknown>)[NEAR_HOOK] === near) delete (plugin as Record<string, unknown>)[NEAR_HOOK];
  };
}

const isPoint = (value: unknown): value is PagePoint =>
  typeof value === 'object' && value !== null && Number.isFinite((value as PagePoint).x) && Number.isFinite((value as PagePoint).y);

/** EmbedPDF's selection plugin, as far as a triple click goes. */
interface LineSelecting {
  selectLine?: (documentId: string, page: number, index: number, modeId: string) => void;
  applyInstantSelection?: (documentId: string, page: number, from: number, to: number, modeId: string) => void;
  getDocumentState?: (documentId: string) => { geometry?: Record<number, PdfPageGeometry | undefined> };
}

/**
 * A triple click selects the whole line. EmbedPDF's own line is the runs
 * around the one clicked that share its height; where each letter is a run
 * with a box tight around its ink — a file a browser printed — that was a
 * few letters of the line ("رة: INV-2026-0042" of "رقم الفاتورة:
 * INV-2026-0042", 2026-12-21). The line is found here instead
 * (`readingOrder.ts`), and EmbedPDF's stands where this finds none.
 * Returns the undo.
 */
export function installLineSelection(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('selection') as unknown as LineSelecting | null;
  const own = plugin?.selectLine;
  if (!plugin || typeof own !== 'function' || typeof plugin.applyInstantSelection !== 'function' || typeof plugin.getDocumentState !== 'function') {
    return () => undefined;
  }
  const selectLine: NonNullable<LineSelecting['selectLine']> = (documentId, page, index, modeId) => {
    try {
      const geometry = plugin.getDocumentState!(documentId).geometry?.[page];
      const line = geometry ? lineAt(geometry, index) : null;
      if (line) {
        plugin.applyInstantSelection!(documentId, page, line.from, line.to, modeId);
        return;
      }
    } catch {
      // The viewer's own line, below.
    }
    own.call(plugin, documentId, page, index, modeId);
  };
  plugin.selectLine = selectLine;
  return () => {
    if (plugin.selectLine === selectLine) plugin.selectLine = own;
  };
}

/** EmbedPDF's selection plugin, as far as a double click goes. */
interface WordSelecting {
  selectWord?: (documentId: string, page: number, index: number, modeId: string) => void;
  applyInstantSelection?: (documentId: string, page: number, from: number, to: number, modeId: string) => void;
  getDocumentState?: (documentId: string) => { geometry?: Record<number, PdfPageGeometry | undefined>; selection?: TextRange | null };
}

const sameRange = (a: TextRange | null | undefined, b: TextRange | null | undefined) =>
  !!a && !!b && a.start.page === b.start.page && a.start.index === b.start.index && a.end.page === b.end.page && a.end.index === b.end.index;

/**
 * A double click selects the whole word. EmbedPDF's own word ends at the
 * nearest space, and in an Arabic line a browser printed some of those are
 * guesses inside a word (`wordAt` in `readingOrder.ts` tells how): the word
 * is found there instead, from the page's words as Warraq's core reads them,
 * and EmbedPDF's stands where that finds none.
 *
 * The words are asked for at the first press on a page (`installLineEnds`),
 * and are there by the second click of a hand's double click (measured: two
 * clicks 130 ms apart selected the whole word at once). Where they are not
 * known yet — the two clicks came faster than the answer — EmbedPDF's word
 * is selected, and set right when they come (a tenth of a second later
 * here), unless something else has been selected meanwhile. Returns the undo.
 */
export function installWordSelection(registry: PluginRegistry): () => void {
  const plugin = registry.getPlugin('selection') as unknown as WordSelecting | null;
  const own = plugin?.selectWord;
  if (!plugin || typeof own !== 'function' || typeof plugin.applyInstantSelection !== 'function' || typeof plugin.getDocumentState !== 'function') {
    return () => undefined;
  }
  let installed = true;
  const selectWord: NonNullable<WordSelecting['selectWord']> = (documentId, page, index, modeId) => {
    let geometry: PdfPageGeometry | undefined;
    /** Selects the word the page's words give; false where they give none. */
    const whole = (): boolean => {
      try {
        const words = geometry ? pageWords(geometry) : null;
        const word = geometry && words ? wordAt(geometry, index, words) : null;
        if (!word) return false;
        plugin.applyInstantSelection!(documentId, page, word.from, word.to, modeId);
        return true;
      } catch {
        return false;
      }
    };
    try {
      geometry = plugin.getDocumentState!(documentId).geometry?.[page];
    } catch {
      geometry = undefined;
    }
    if (whole()) return;
    own.call(plugin, documentId, page, index, modeId);
    if (!geometry || pageWords(geometry)) return;
    const held = geometry;
    let taken: TextRange | null | undefined;
    try {
      taken = plugin.getDocumentState!(documentId).selection;
    } catch {
      return;
    }
    void readPageWords(registry, held).then(() => {
      try {
        const now = plugin.getDocumentState!(documentId);
        if (installed && now.geometry?.[page] === held && sameRange(now.selection, taken)) whole();
      } catch {
        // The document is gone: nothing to set right.
      }
    });
  };
  plugin.selectWord = selectWord;
  return () => {
    installed = false;
    if (plugin.selectWord === selectWord) plugin.selectWord = own;
  };
}
