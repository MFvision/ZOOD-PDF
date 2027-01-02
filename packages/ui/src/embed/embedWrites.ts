import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';

/**
 * The view's work on its own copy of the file that has not finished yet.
 *
 * EmbedPDF applies what the person does in steps, each a call to its engine
 * that is answered a moment later: a letter typed into a field is read,
 * written, read again and only then put on its history. The file it hands
 * over meanwhile is the file before those steps. Typed into a field and
 * saved at once, "Counted on site" was written as "Cou" (2026-12-21), and
 * nothing on its history says a step is still on its way.
 *
 * So the engine's calls that take part in a change are counted here, from
 * the call to its answer, and a reader waits until none is left.
 */
const COUNTED = [
  'setMetadata',
  'setBookmarks',
  'deleteBookmarks',
  'getPageAnnotations',
  'getPageAnnoWidgets',
  'regenerateWidgetAppearances',
  'createPageAnnotation',
  'updatePageAnnotation',
  'removePageAnnotation',
  'addAttachment',
  'removeAttachment',
  'setFormFieldValue',
  'setFormFieldState',
  'renameWidgetField',
  'shareWidgetField',
  'flattenPage',
  'deletePage',
  'importPages',
  'redactTextInRects',
  'applyRedaction',
  'applyAllRedactions',
  'flattenAnnotation',
] as const;

/**
 * The engine's calls that only read a document (or open and close one). Any
 * other call may have changed it, one a later EmbedPDF adds included: what is
 * not known to leave the file alone counts as a change (`touched`).
 */
const READS: ReadonlySet<string> = new Set([
  'isSupport',
  'destroy',
  'openDocumentUrl',
  'openDocumentBuffer',
  'getMetadata',
  'getDocPermissions',
  'getDocUserPermissions',
  'getSignatures',
  'getBookmarks',
  'renderPage',
  'renderPageRect',
  'renderPageRaw',
  'renderPageRectRaw',
  'renderThumbnail',
  'renderPageAnnotation',
  'renderPageAnnotations',
  'renderPageAnnotationsRaw',
  'getPageAnnotations',
  'getAllAnnotations',
  'getDocumentJavaScriptActions',
  'getPageAnnoWidgets',
  'getPageWidgetJavaScriptActions',
  'getPageTextRects',
  'searchAllPages',
  'getAttachments',
  'readAttachmentContent',
  'extractPages',
  'extractText',
  'exportAnnotationAppearanceAsPdf',
  'exportAnnotationsAppearanceAsPdf',
  'getTextSlices',
  'getPageGlyphs',
  'getPageGeometry',
  'getPageTextRuns',
  'preparePrintDocument',
  'saveAsCopy',
  'closeDocument',
  'closeAllDocuments',
  'isEncrypted',
  'isOwnerUnlocked',
  // The engine's own helpers, for the calls above.
  'chunkArray',
  'renderWithEncoding',
  'encodeImage',
  'encodeAppearanceMap',
]);

/** Every call an engine answers, its class's included. */
function callsOf(engine: object): string[] {
  const names = new Set<string>();
  for (let at: object | null = engine; at && at !== Object.prototype; at = Object.getPrototypeOf(at) as object | null) {
    for (const name of Object.getOwnPropertyNames(at)) if (name !== 'constructor') names.add(name);
  }
  return [...names].filter((name) => typeof (engine as Record<string, unknown>)[name] === 'function');
}

interface Answered {
  wait(done: () => void, failed: () => void): void;
}
type Call = (...args: unknown[]) => unknown;

export interface ViewWrites {
  /** Calls made and not answered yet. */
  pending(): number;
  /**
   * Resolves `true` once nothing is on its way; `false` if something still
   * is after `limitMs`. A step answered starts the next one at once, so
   * "nothing" has to hold across a turn of the event loop, twice over.
   */
  quiet(limitMs: number): Promise<boolean>;
  /**
   * Whether the view's engine was asked for anything that could have changed
   * this document since it was opened. While it was not, the view's file is
   * the bytes it was given, and need not be written out to be known.
   */
  touched(documentId: string): boolean;
  /** The engine's own calls back. */
  uninstall(): void;
}

/** The pages a call is about: the engine is handed each as the page itself. */
const pagesOf = (args: readonly unknown[]): number[] =>
  args.slice(1).flatMap((arg) => {
    const page = arg as { index?: unknown; size?: unknown } | null | undefined;
    return typeof page?.index === 'number' && page.size ? [page.index] : [];
  });

/** `onChanged` is told of each page that may look different, once the engine has changed it. */
export function watchViewWrites(registry: PluginRegistry, onChanged?: (documentId: string, pages: number[]) => void): ViewWrites {
  const engine = registry.getEngine() as unknown as Record<string, Call | undefined>;
  let pending = 0;
  const own = new Map<string, Call>();
  const changed = new Set<string>();
  /** A call that changes something without saying which document: all of them, then. */
  let anyChanged = false;
  const countedCalls = new Set<string>(COUNTED);
  for (const name of callsOf(engine)) {
    const counts = countedCalls.has(name);
    const changes = !READS.has(name);
    const original = engine[name];
    if (typeof original !== 'function' || (!counts && !changes)) continue;
    own.set(name, original);
    engine[name] = (...args: unknown[]) => {
      const id = (args[0] as { id?: unknown } | null | undefined)?.id;
      // Noted as it is asked for, before it is carried out.
      if (changes) {
        if (typeof id === 'string') changed.add(id);
        else anyChanged = true;
      }
      const task = original.apply(engine, args);
      const answered = task as Partial<Answered> | null;
      if (!answered || typeof answered.wait !== 'function') return task;
      const pages = changes && onChanged && typeof id === 'string' ? pagesOf(args) : [];
      if (pages.length > 0) answered.wait(() => onChanged?.(id as string, pages), () => undefined);
      if (counts) {
        pending += 1;
        let counted = true;
        const settle = () => {
          if (counted) pending -= 1;
          counted = false;
        };
        answered.wait(settle, settle);
      }
      return task;
    };
  }
  const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    pending: () => pending,
    touched: (documentId) => anyChanged || changed.has(documentId),
    async quiet(limitMs) {
      const until = Date.now() + limitMs;
      let still = 0;
      for (;;) {
        still = pending === 0 ? still + 1 : 0;
        if (still >= 3) return true;
        if (Date.now() >= until) return false;
        await (pending === 0 ? turn() : new Promise<void>((resolve) => setTimeout(resolve, 20)));
      }
    },
    uninstall() {
      for (const [name, original] of own) engine[name] = original;
    },
  };
}
