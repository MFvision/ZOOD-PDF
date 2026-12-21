import { PdfErrorCode, PdfTaskHelper } from '@embedpdf/models';
import type { PageTextSlice, PdfDocumentObject, PdfTask } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';
import { TO_PAGE_END } from './embedText';

/**
 * Select all (Ctrl+A) in EmbedPDF's view, which has none of its own: the key
 * fell through to the browser, nothing on the pages was selected, and Ctrl+C
 * after it copied nothing (sweep of 2026-12-21, D7).
 *
 * EmbedPDF keeps the glyph boxes of at most fifty pages at a time, so a
 * selection it holds cannot span a long file. Here "all" is a state of its
 * own: the pages around the one on screen are selected in EmbedPDF, so the
 * person sees them marked wherever they scroll, and while that stands a copy
 * reads every page of the file — through the same engine call a dragged
 * selection is read by, so Arabic comes in reading order (embedText.ts).
 * It ends as any selection does: a click or a drag on the page.
 */

interface Place {
  page: number;
  index: number;
}
interface Range {
  start: Place;
  end: Place;
}

interface Selection {
  setSelection(range: Range | null, documentId?: string): PdfTask<unknown>;
  onSelectionChange(listener: (event: { documentId?: string; selection?: Range | null }) => void): () => void;
  onBeginSelection(listener: (event: unknown) => void): () => void;
}

/** The part of the selection plugin itself that a copy goes through. */
interface SelectionPlugin {
  provides?: () => Selection;
  getSelectedText?: (documentId: string) => PdfTask<string[]>;
}

interface Documents {
  getActiveDocument(): PdfDocumentObject | null;
  getActiveDocumentId(): string | null;
  onActiveDocumentChanged?(listener: () => void): () => void;
}

interface Scroll {
  getCurrentPage(): number;
  onPageChange(listener: (event: { pageNumber: number }) => void): () => void;
}

interface TextEngine {
  getTextSlices(doc: PdfDocumentObject, slices: PageTextSlice[]): PdfTask<string[]>;
}

/** Pages marked around the one on screen: inside what EmbedPDF keeps glyph boxes for (fifty). */
export const MARKED_PAGES = 30;
/** Pages read in one call when everything is copied. */
const COPY_BATCH = 20;

/** The pages to mark, zero-based and inclusive, around `current` (one-based) in a file of `total`. */
export function markedPages(current: number, total: number, most = MARKED_PAGES): [number, number] {
  if (total <= most) return [0, Math.max(0, total - 1)];
  const first = Math.min(Math.max(0, current - 1 - Math.floor(most / 2)), total - most);
  return [first, first + most - 1];
}

export interface SelectAll {
  /** Selects every page of the file on screen; false when it has no text to select. */
  selectAll(): Promise<boolean>;
  /** Whether the whole file is selected now. */
  active(): boolean;
  /** The selection is no longer everything (it was changed from elsewhere); what is marked stays. */
  end(): void;
  stop(): void;
}

export function installSelectAll(registry: PluginRegistry): SelectAll {
  const plugin = registry.getPlugin('selection') as SelectionPlugin | null;
  const selection = plugin?.provides?.();
  const documents = capability<Documents>(registry, 'document-manager');
  const scroll = capability<Scroll>(registry, 'scroll');
  const engine = registry.getEngine() as unknown as TextEngine;
  /** The document all of which is selected, and the pages marked for it. */
  let all: { documentId: string; marked: [number, number] } | null = null;
  /** Selections being set from here: their change events are not the person's. */
  let own = 0;

  const mark = async (documentId: string, total: number, current: number): Promise<[number, number] | null> => {
    if (!selection) return null;
    let [first, last] = markedPages(current, total);
    // A first or last page with no text (a cover, a blank) cannot end a
    // selection in EmbedPDF: the ends move inward until one can.
    for (let attempt = 0; attempt < 12 && first <= last; attempt += 1) {
      own += 1;
      try {
        await selection
          .setSelection({ start: { page: first, index: 0 }, end: { page: last, index: TO_PAGE_END } }, documentId)
          .toPromise();
        return [first, last];
      } catch {
        if (attempt % 2 === 0) last -= 1;
        else first += 1;
      } finally {
        own -= 1;
      }
    }
    return null;
  };

  /** Every page's text, in page order, read as a selection of the whole page is. */
  const everything = (doc: PdfDocumentObject): PdfTask<string[]> => {
    const task = PdfTaskHelper.create<string[]>();
    void (async () => {
      const texts: string[] = [];
      try {
        for (let from = 0; from < doc.pageCount; from += COPY_BATCH) {
          const slices: PageTextSlice[] = [];
          for (let page = from; page < Math.min(doc.pageCount, from + COPY_BATCH); page += 1) {
            slices.push({ pageIndex: page, charIndex: 0, charCount: TO_PAGE_END });
          }
          texts.push(...(await engine.getTextSlices(doc, slices).toPromise()));
        }
        task.resolve(texts.filter((text) => text.trim().length > 0));
      } catch (error) {
        task.reject({ code: PdfErrorCode.Unknown, message: String(error) });
      }
    })();
    return task;
  };

  // A copy while everything is selected reads the whole file, not only the pages marked.
  const read = plugin?.getSelectedText;
  if (plugin && typeof read === 'function') {
    plugin.getSelectedText = (documentId) => {
      const doc = documents?.getActiveDocumentId() === documentId ? (documents.getActiveDocument() ?? null) : null;
      const whole = all !== null && all.documentId === documentId && doc !== null;
      return whole ? everything(doc) : read.call(plugin, documentId);
    };
  }

  let again: ReturnType<typeof setTimeout> | undefined;
  const subscriptions = [
    // The person's own selection, or a click that clears it, ends "all".
    selection?.onBeginSelection(() => {
      all = null;
    }),
    selection?.onSelectionChange((event) => {
      if (own === 0 && !event?.selection) all = null;
    }),
    documents?.onActiveDocumentChanged?.(() => {
      all = null;
    }),
    // Scrolled out of the marked pages: the pages around the new place are marked.
    scroll?.onPageChange(({ pageNumber }) => {
      if (!all) return;
      const [first, last] = all.marked;
      const doc = documents?.getActiveDocument();
      if (!doc || documents?.getActiveDocumentId() !== all.documentId || doc.pageCount <= MARKED_PAGES) return;
      if (pageNumber - 1 > first + 3 && pageNumber - 1 < last - 3) return;
      clearTimeout(again);
      again = setTimeout(() => {
        const held = all;
        if (!held) return;
        void mark(held.documentId, doc.pageCount, pageNumber).then((marked) => {
          if (marked && all === held) held.marked = marked;
        });
      }, 150);
    }),
  ];

  return {
    selectAll: async () => {
      const doc = documents?.getActiveDocument();
      const id = documents?.getActiveDocumentId();
      if (!doc || !id || !selection) return false;
      let current = 1;
      try {
        current = scroll?.getCurrentPage() ?? 1;
      } catch {
        /* no page yet */
      }
      // "All" from this moment: Ctrl+C pressed straight after Ctrl+A, before
      // the pages are marked, already copies everything.
      const mine = { documentId: id, marked: markedPages(current, doc.pageCount) };
      all = mine;
      const marked = await mark(id, doc.pageCount, current);
      if (all !== mine) return marked !== null;
      if (!marked) {
        all = null;
        return false;
      }
      mine.marked = marked;
      return true;
    },
    active: () => all !== null,
    end: () => {
      all = null;
    },
    stop: () => {
      clearTimeout(again);
      subscriptions.forEach((unsubscribe) => unsubscribe?.());
      if (plugin && read) plugin.getSelectedText = read;
      all = null;
    },
  };
}

const installed = new WeakMap<PluginRegistry, SelectAll>();

/** Ends "everything is selected" for a viewer, where it was ever asked for: the selection itself is left as it is. */
export function endSelectAll(registry: PluginRegistry): void {
  installed.get(registry)?.end();
}

/** Select all for a viewer, set up the first time it is asked for. */
export function selectAllIn(registry: PluginRegistry): SelectAll {
  let own = installed.get(registry);
  if (!own) {
    own = installSelectAll(registry);
    installed.set(registry, own);
  }
  return own;
}
