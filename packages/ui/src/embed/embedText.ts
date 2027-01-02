import { MatchFlag, PdfErrorCode, PdfTaskHelper, TaskStage } from '@embedpdf/models';
import type {
  PageTextSlice,
  PdfDocumentObject,
  PdfErrorReason,
  PdfPageGeometry,
  PdfPageObject,
  PdfPageSearchProgress,
  PdfTask,
  SearchAllPagesResult,
  SearchResult,
} from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';
import type { PageBox } from './embedControl';
import { inReadingOrder, MAX_ORDERED, originalSlices, pageRows, wordKey } from './readingOrder';
import type { PageWords } from './readingOrder';

/**
 * Search and copy in EmbedPDF's view, answered by Warraq's reader (ADR-0007).
 *
 * PDFium reads most Arabic files out of logical order — reversed, as
 * presentation forms, or as the raw codes of unmapped glyphs — so its search
 * misses words a person can see, and what it copies pastes garbled. EmbedPDF
 * keeps its own search panel, highlights, next and previous, and selection;
 * the two engine calls behind them are answered by Warraq's core instead:
 *
 * - `searchAllPages`: Warraq's Arabic-aware search (`view.search`) —
 *   diacritics ignored, alef, taa marbuta, yaa and digit forms unified — with
 *   the boxes of each hit's glyphs, which EmbedPDF highlights. What PDFium
 *   also finds where Warraq finds nothing (a running head, a watermark:
 *   Warraq's reader leaves page artifacts out) is kept beside it.
 * - `getTextSlices`, which Copy reads: the glyphs PDFium selected are
 *   measured on the page, and Warraq's core reads the text inside them in
 *   logical order (`view.text`) — wherever the selection has Arabic script.
 * - `getPageGeometry`, which the selection is made on: the pieces of a
 *   right-to-left line are counted from the right, so a drag over Arabic
 *   lines selects them as they are read (`readingOrder.ts`).
 *
 * Every plugin holds the one engine object the registry made, so the calls
 * are replaced on it; when Warraq has no reading of the file, or its core
 * fails, PDFium's own answer stands.
 */

/** The engine calls replaced here, as EmbedPDF's plugins make them. */
interface TextEngine {
  searchAllPages(
    doc: PdfDocumentObject,
    keyword: string,
    options?: { flags?: MatchFlag[] },
  ): PdfTask<SearchAllPagesResult, PdfPageSearchProgress>;
  getTextSlices(doc: PdfDocumentObject, slices: PageTextSlice[]): PdfTask<string[]>;
  getPageGeometry(doc: PdfDocumentObject, page: PdfPageObject): PdfTask<PdfPageGeometry>;
}

/** EmbedPDF's selection plugin, as far as the geometry it holds for each page. */
interface SelectionGeometry {
  forDocument(documentId: string): { getState(): { geometry?: Record<number, PdfPageGeometry | undefined> } };
}

/** What `view.search` and `view.text` need of the core: an open document. */
export interface TextReading {
  call<T>(op: string, args?: unknown): Promise<{ result: T }>;
}

/** Warraq's reading of the file as the view shows it; null to leave PDFium's answers. */
export type Reading = () => Promise<TextReading | null>;

/** One hit of `view.search`. */
export interface WarraqHit {
  page: number;
  text: string;
  before: string;
  after: string;
  truncatedLeft: boolean;
  truncatedRight: boolean;
  rects: PageBox[];
}

const rect = (box: PageBox) => ({ origin: { x: box.x, y: box.y }, size: { width: box.width, height: box.height } });

/**
 * Warraq's hits as EmbedPDF's search results. `charIndex` and `charCount`
 * name PDFium's characters, which these are not: nothing in the view reads
 * them for a hit (its highlight, list and scrolling use the boxes), so they
 * number the hits of each page instead.
 */
export function toSearchResults(hits: readonly WarraqHit[]): SearchResult[] {
  const onPage = new Map<number, number>();
  return hits
    .filter((hit) => hit.rects.length > 0)
    .map((hit) => {
      const index = onPage.get(hit.page) ?? 0;
      onPage.set(hit.page, index + 1);
      return {
        pageIndex: hit.page,
        charIndex: index,
        charCount: [...hit.text].length,
        rects: hit.rects.map(rect),
        context: {
          before: hit.before,
          match: hit.text,
          after: hit.after,
          truncatedLeft: hit.truncatedLeft,
          truncatedRight: hit.truncatedRight,
        },
      };
    });
}

const overlaps = (a: SearchResult['rects'][number], b: SearchResult['rects'][number]) =>
  a.origin.x < b.origin.x + b.size.width &&
  b.origin.x < a.origin.x + a.size.width &&
  a.origin.y < b.origin.y + b.size.height &&
  b.origin.y < a.origin.y + a.size.height;

/**
 * Warraq's results, with PDFium's that lie where Warraq found nothing — text
 * Warraq's reader leaves out, such as a page's running head — in page order,
 * top to bottom; Warraq's own keep their reading order.
 */
export function mergeResults(warraq: readonly SearchResult[], pdfium: readonly SearchResult[]): SearchResult[] {
  const extra = pdfium.filter(
    (hit) =>
      !warraq.some(
        (own) => own.pageIndex === hit.pageIndex && own.rects.some((a) => hit.rects.some((b) => overlaps(a, b))),
      ),
  );
  if (extra.length === 0) return [...warraq];
  const top = (hit: SearchResult) => Math.min(...hit.rects.map((r) => r.origin.y));
  return [...warraq, ...extra].sort((a, b) => a.pageIndex - b.pageIndex || top(a) - top(b));
}

/**
 * The boxes of the selected characters `start..start+count` on a page, as
 * stretches of a line: selected glyphs next to each other on a line are one
 * box — so the spaces between selected words are inside it — and a glyph
 * that is not selected, between them, parts them. Points from the page's
 * top-left, as EmbedPDF measures them.
 *
 * A box is as tall as its line (`pageRows`), not as its own letters: in a
 * file a browser printed a letter's box is tight around its ink, and can be
 * only the mark under it. The last two characters of "الْمَكْتَبَةِ" had a
 * box four points high below the line, where the core has no letter's
 * middle, and a line copied whole came without them (2026-12-21).
 */
export function selectedBoxes(geometry: PdfPageGeometry, start: number, count: number): PageBox[] {
  const end = start + count;
  const boxes: PageBox[] = [];
  for (const row of pageRows(geometry)) {
    if (row.to < start || row.from >= end) continue;
    let open: PageBox | null = null;
    for (const { at, glyph } of [...row.letters].sort((a, b) => a.glyph.x - b.glyph.x)) {
      const selected = at >= start && at < end;
      if (!selected) {
        // A space between two selected words is theirs; anything else parts them.
        if (glyph.flags !== 1) open = null;
        continue;
      }
      if (open) {
        const x1 = Math.max(open.x + open.width, glyph.x + glyph.width);
        open.x = Math.min(open.x, glyph.x);
        open.width = x1 - open.x;
      } else {
        open = { x: glyph.x, y: row.top, width: glyph.width, height: row.bottom - row.top };
        boxes.push(open);
      }
    }
  }
  return boxes;
}

/** More characters than a page holds: a slice from 0 of this many is the whole page, with no need to count. */
export const TO_PAGE_END = 100_000;

/** A box no page reaches the edge of: "all of the page" to `view.text`. */
const EVERYWHERE: PageBox = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 };

/** Whether the selected characters `start..start+count` are every character of the page. */
export function wholePage(geometry: PdfPageGeometry, start: number, count: number): boolean {
  if (start > 0) return false;
  let last = 0;
  for (const run of geometry.runs) last = Math.max(last, run.charStart + run.glyphs.length);
  return last > 0 && count >= last;
}

/** Arabic script: letters, presentation forms and all. */
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** A reading's characters without their order or their spaces. */
const letters = (text: string) => [...text.replace(/\s+/g, '')].sort().join('');

/**
 * Whether Warraq's reading of a selection replaces PDFium's: wherever it has
 * Arabic script — the text PDFium gets wrong — and Warraq read something.
 * Latin text PDFium reads as well, and it also has what Warraq's reader
 * leaves out (a page's running head), so there it stays PDFium's.
 *
 * And wherever the two read the same characters in another order: a number
 * or a Latin word inside a right-to-left line has no Arabic letter in it,
 * and PDFium hands it over as "-2026-0042INV" for "INV-2026-0042" (a word
 * double-clicked in an Arabic invoice, 2026-12-21). The order is Warraq's.
 *
 * And where a letter is drawn a second time as its own shadow (`twice`):
 * PDFium copies "AAnnnnuuaall" for a shadowed "Annual", Warraq has it once.
 */
export function prefersWarraq(pdfium: string, warraq: string, twice = false): boolean {
  if (warraq.trim().length === 0) return false;
  if (twice) return true;
  if (ARABIC.test(warraq) || ARABIC.test(pdfium)) return true;
  return warraq.trim() !== pdfium.trim() && letters(warraq) === letters(pdfium);
}

/** A line of Warraq's with fewer of its letters than this in PDFium's text of the selection was not selected. */
const SELECTED_PART = 0.6;

/**
 * Warraq's reading of a selection with shadows in it, without the lines that
 * were not selected. A far shadow makes the box of a title's line so tall
 * that the line below it has its middle in the box too ("Annual report 2026"
 * copied with the sentence under it, 2027-01-01). PDFium's text has the
 * selected letters and no others, each as often as it is drawn.
 */
export function selectedLines(pdfium: string, warraq: string): string {
  const left = new Map<string, number>();
  for (const char of letters(pdfium.normalize('NFKC'))) left.set(char, (left.get(char) ?? 0) + 1);
  const kept = warraq.split('\n').filter((line) => {
    const own = letters(line.normalize('NFKC'));
    const taken: string[] = [];
    for (const char of own) {
      const count = left.get(char) ?? 0;
      if (count === 0) continue;
      left.set(char, count - 1);
      taken.push(char);
    }
    if (taken.length >= SELECTED_PART * [...own].length) return true;
    for (const char of taken) left.set(char, (left.get(char) ?? 0) + 1);
    return false;
  });
  return kept.length > 0 ? kept.join('\n') : warraq;
}

const pending = (task: { state: { stage: TaskStage } }) => task.state.stage === TaskStage.Pending;

const failure = (error: unknown): PdfErrorReason => ({ code: PdfErrorCode.Unknown, message: String(error) });

// The geometries handed out with a line counted in reading order, and where PDFium has each character.
const ordered = new WeakMap<PdfPageGeometry, number[]>();
/** PDFium's own calls of an engine whose calls are replaced here, whichever was replaced first. */
const ownGeometry = new WeakMap<object, TextEngine['getPageGeometry']>();
const ownSlices = new WeakMap<object, TextEngine['getTextSlices']>();
/** Warraq's reading of the file an engine shows, while the view's search and copy are answered from it. */
const readings = new WeakMap<object, Reading>();

/** A page handed out in reading order with a space that is a guess on it: what `wordAt` needs of it, its words once the core has read them. */
interface CountedPage {
  page: number;
  chars: string;
  guessed: ReadonlySet<number>;
  known: ReadonlySet<string> | null;
  asked: Promise<void> | null;
}
const counted = new WeakMap<PdfPageGeometry, CountedPage>();
/** More words than this on a page and the rest are not learnt: the page is a hostile one, not a page of text. */
const MAX_PAGE_WORDS = 50_000;

/**
 * What `wordAt` needs to know of a page: null where no space on it is a
 * guess, and until the core has read its words (`readPageWords`).
 */
export function pageWords(geometry: PdfPageGeometry): PageWords | null {
  const page = counted.get(geometry);
  return page?.known ? { chars: page.chars, guessed: page.guessed, known: page.known } : null;
}

/**
 * Has Warraq's core read the words of a page that needs them, once; the
 * promise is kept when they are known, or cannot be for now (no reading yet,
 * a core that fails: the next call asks again).
 */
export function readPageWords(registry: PluginRegistry, geometry: PdfPageGeometry): Promise<void> {
  const page = counted.get(geometry);
  if (!page || page.known) return Promise.resolve();
  if (page.asked) return page.asked;
  const asked = (async () => {
    try {
      const reading = readings.get(registry.getEngine() as unknown as object);
      const text = reading ? await reading() : null;
      if (!text) return;
      const { result } = await text.call<{ text: string }>('view.text', { page: page.page, boxes: [EVERYWHERE] });
      const known = new Set<string>();
      for (const word of result.text.split(/\s+/u)) {
        if (known.size >= MAX_PAGE_WORDS) break;
        const key = wordKey(word);
        if (key) known.add(key);
      }
      page.known = known;
    } catch {
      // The words stay unknown: a double click takes EmbedPDF's own word.
    }
  })();
  page.asked = asked;
  void asked.then(() => {
    if (page.asked === asked) page.asked = null;
  });
  return asked;
}

/**
 * The geometry a slice's numbers count in: the one EmbedPDF's selection
 * holds for the page, when it is one counted in reading order here.
 */
function held(registry: PluginRegistry, doc: PdfDocumentObject, pageIndex: number): { geometry: PdfPageGeometry; original: number[] } | null {
  try {
    const geometry = capability<SelectionGeometry>(registry, 'selection')?.forDocument(doc.id).getState().geometry?.[pageIndex];
    const original = geometry ? ordered.get(geometry) : undefined;
    return geometry && original ? { geometry, original } : null;
  } catch {
    return null;
  }
}

/**
 * Hands EmbedPDF each page's geometry with its right-to-left lines counted
 * in reading order (`readingOrder.ts`), so a drag over Arabic selects what
 * was dragged over. Installed as the viewer starts, before a page is
 * measured: a page measured earlier would keep PDFium's count. Returns the
 * undo.
 */
export function installReadingOrder(registry: PluginRegistry): () => void {
  const engine = registry.getEngine() as unknown as TextEngine;
  if (ownGeometry.has(engine)) return () => undefined;
  const geometryOf = engine.getPageGeometry;
  ownGeometry.set(engine, geometryOf);
  const pdfiumText = (doc: PdfDocumentObject, slices: PageTextSlice[]) => (ownSlices.get(engine) ?? engine.getTextSlices).call(engine, doc, slices);
  if (!ownSlices.has(engine)) ownSlices.set(engine, engine.getTextSlices);

  const ours: TextEngine['getPageGeometry'] = (doc, page) => {
    const task = PdfTaskHelper.create<PdfPageGeometry>();
    geometryOf.call(engine, doc, page).wait(
      (geometry) => {
        const asItIs = () => {
          if (pending(task)) task.resolve(geometry);
        };
        let total = 0;
        for (const run of geometry.runs) total = Math.max(total, run.charStart + run.glyphs.length);
        if (total === 0 || total > MAX_ORDERED) return asItIs();
        // The page's characters as PDFium counts them say which lines are Arabic.
        pdfiumText(doc, [{ pageIndex: page.index, charIndex: 0, charCount: total }]).wait((texts) => {
          try {
            const text = texts[0] ?? '';
            const order = inReadingOrder(geometry, text);
            if (!order) return asItIs();
            ordered.set(order.geometry, order.original);
            if (order.guessed.length > 0) {
              const chars = order.original.map((at) => text[at] ?? ' ').join('');
              counted.set(order.geometry, { page: page.index, chars, guessed: new Set(order.guessed), known: null, asked: null });
            }
            if (pending(task)) task.resolve(order.geometry);
          } catch {
            asItIs();
          }
        }, asItIs);
      },
      (error) => task.fail(error),
    );
    return task;
  };
  engine.getPageGeometry = ours;
  return () => {
    if (engine.getPageGeometry === ours) engine.getPageGeometry = geometryOf;
    ownGeometry.delete(engine);
  };
}

/**
 * Answers the view's search and copy with Warraq's reader. Returns the undo:
 * the engine's own calls back.
 */
export function installWarraqText(registry: PluginRegistry, reading: Reading): () => void {
  const engine = registry.getEngine() as unknown as TextEngine;
  const own = {
    searchAllPages: engine.searchAllPages,
    getTextSlices: engine.getTextSlices,
    getPageGeometry: engine.getPageGeometry,
  };
  if (!ownSlices.has(engine)) ownSlices.set(engine, own.getTextSlices);
  readings.set(engine, reading);
  const pdfium = {
    search: (doc: PdfDocumentObject, keyword: string, options?: { flags?: MatchFlag[] }) =>
      own.searchAllPages.call(engine, doc, keyword, options),
    slices: (doc: PdfDocumentObject, slices: PageTextSlice[]) => own.getTextSlices.call(engine, doc, slices),
    // PDFium's own count of the page, not the one handed to the selection in reading order.
    geometry: (doc: PdfDocumentObject, page: PdfPageObject) => (ownGeometry.get(engine) ?? own.getPageGeometry).call(engine, doc, page),
  };

  engine.searchAllPages = (doc, keyword, options) => {
    const task = PdfTaskHelper.create<SearchAllPagesResult, PdfPageSearchProgress>();
    const flags = options?.flags ?? [];
    const theirs = pdfium.search(doc, keyword, options);
    // A new search aborts this one: PDFium's goes with it.
    task.wait(
      () => undefined,
      () => {
        try {
          theirs.abort({ code: PdfErrorCode.Cancelled, message: 'search stopped' });
        } catch {
          /* already settled */
        }
      },
    );
    void (async () => {
      const found = theirs.toPromise().catch(() => ({ results: [], total: 0 }) as SearchAllPagesResult);
      try {
        const text = await reading();
        if (!text) {
          const result = await found;
          if (pending(task)) task.resolve(result);
          return;
        }
        const { result } = await text.call<{ matches: WarraqHit[]; total: number }>('view.search', {
          query: keyword,
          matchCase: flags.includes(MatchFlag.MatchCase),
          wholeWord: flags.includes(MatchFlag.MatchWholeWord),
        });
        // Warraq's hits are shown at once; PDFium, reading every page again,
        // can take seconds on a long file before what it alone finds joins them.
        const own = toSearchResults(result.matches);
        if (pending(task) && own.length > 0) task.progress({ page: Math.max(0, doc.pageCount - 1), results: own });
        const results = mergeResults(own, (await found).results);
        if (pending(task)) task.resolve({ results, total: results.length + Math.max(0, result.total - result.matches.length) });
      } catch (error) {
        const result = await found;
        if (!pending(task)) return;
        if (result.results.length > 0) task.resolve(result);
        else task.reject(failure(error));
      }
    })();
    return task;
  };

  engine.getTextSlices = (doc, slices) => {
    const task = PdfTaskHelper.create<string[]>();
    // On a page counted in reading order, PDFium is asked for the same characters by its own count.
    const orders = slices.map((slice) => (slice.charIndex > 0 || slice.charCount < TO_PAGE_END ? held(registry, doc, slice.pageIndex) : null));
    const asked: PageTextSlice[] = [];
    const parts = slices.map((slice, i) => {
      const order = orders[i];
      const theirs = order ? originalSlices(order.original, slice.charIndex, slice.charCount).map((part) => ({ pageIndex: slice.pageIndex, ...part })) : [slice];
      asked.push(...theirs);
      return theirs.length;
    });
    pdfium.slices(doc, asked).wait(
      (answered) => {
        let at = 0;
        const texts = parts.map((count) => {
          const text = answered.slice(at, at + count).join('');
          at += count;
          return text;
        });
        void (async () => {
          try {
            const text = await reading();
            if (!text) return task.resolve(texts);
            const read = await Promise.all(
              slices.map(async (slice, i) => {
                const theirs = texts[i] ?? '';
                const page = doc.pages.find((candidate) => candidate.index === slice.pageIndex);
                if (!page) return theirs;
                // A whole page is asked for as the page, not glyph by glyph:
                // a letter at the end of a line whose box PDFium draws a
                // little narrower than Warraq was left out of a select-all.
                let boxes = [EVERYWHERE];
                if (slice.charIndex > 0 || slice.charCount < TO_PAGE_END) {
                  const geometry = orders[i]?.geometry ?? (await pdfium.geometry(doc, page).toPromise());
                  if (!wholePage(geometry, slice.charIndex, slice.charCount)) boxes = selectedBoxes(geometry, slice.charIndex, slice.charCount);
                }
                const { result } = await text.call<{ text: string; twice?: boolean }>('view.text', { page: slice.pageIndex, boxes });
                if (!prefersWarraq(theirs, result.text, result.twice)) return theirs;
                return result.twice && boxes[0] !== EVERYWHERE ? selectedLines(theirs, result.text) : result.text;
              }),
            );
            if (pending(task)) task.resolve(read);
          } catch {
            if (pending(task)) task.resolve(texts);
          }
        })();
      },
      (error) => task.fail(error),
    );
    return task;
  };

  return () => {
    engine.searchAllPages = own.searchAllPages;
    engine.getTextSlices = own.getTextSlices;
    ownSlices.delete(engine);
    if (readings.get(engine) === reading) readings.delete(engine);
  };
}

/** A reading that can be let go of: Warraq's core holds the file until it is freed. */
export interface OwnedReading extends TextReading {
  free(): Promise<void>;
}

export interface ViewTextSources {
  /** Warraq's own open document, when it holds the file the view shows. */
  own: () => TextReading | null;
  /** The file exactly as the view holds it (EmbedPDF's export). */
  fromView: () => Promise<ArrayBuffer | null>;
  /** Warraq's core, opening bytes. */
  open: (bytes: ArrayBuffer) => Promise<OwnedReading>;
}

type Hook<T> = (listener: (event: T) => void) => () => void;

/**
 * Warraq's reading of the file as EmbedPDF shows it, and the view's search
 * and copy answered from it. Returns the undo.
 *
 * That is Warraq's own open document: what EmbedPDF changes — comments,
 * form values, drawings — leaves the page's text as it was. A redaction
 * applied in the view does not: its text is gone from the page, and a
 * search must not find it there. After one the file is read again from the
 * view, once, until the next change or the next file.
 */
export function installViewText(registry: PluginRegistry, sources: ViewTextSources): () => void {
  let redacted = false;
  let copy: Promise<OwnedReading | null> | null = null;
  const forget = () => {
    const old = copy;
    copy = null;
    void old?.then((reading) => reading?.free()).catch(() => undefined);
  };
  const reading: Reading = async () => {
    if (!redacted) return sources.own();
    copy ??= sources
      .fromView()
      .then((bytes) => (bytes ? sources.open(bytes) : null))
      .catch(() => null);
    return copy;
  };
  const subscriptions = [
    capability<{ onRedactionEvent?: Hook<{ type: string; success?: boolean }> }>(registry, 'redaction')?.onRedactionEvent?.((event) => {
      if (event.type !== 'commit' || !event.success) return;
      redacted = true;
      forget();
    }),
    // Another file, or new bytes of this one: Warraq's own document is it again.
    capability<{ onActiveDocumentChanged?: Hook<unknown> }>(registry, 'document-manager')?.onActiveDocumentChanged?.(() => {
      redacted = false;
      forget();
    }),
  ];
  const undo = installWarraqText(registry, reading);
  return () => {
    undo();
    subscriptions.forEach((unsubscribe) => unsubscribe?.());
    forget();
  };
}
