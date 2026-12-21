import type { PdfPageGeometry } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';
import { lineAt } from './readingOrder';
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
      const range = extended(scope.getState().selection, { page: page as number, index: index as number });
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
