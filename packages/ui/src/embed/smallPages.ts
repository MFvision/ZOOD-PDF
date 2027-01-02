import type { PdfPageObject } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { onlyLogged } from '../core/failures';
import { capability } from './embedControl';
import { leftOut, withWords } from './smallPageWords';
import type { SmallMark } from './smallPageWords';

/**
 * The small pages at the side, kept as the pages are.
 *
 * EmbedPDF draws each once and keeps the picture: a comment made, an answer
 * typed or an Undo never reached it (L175, 2027-01-02). Each page that
 * changed is drawn again here, once the change has come to rest: a word
 * typed into a field is a change for every letter. And what PDFium leaves out
 * of a picture is drawn into it (`smallPageWords.ts`).
 */
const REST_MS = 300;

/** The global the patched viewer asks before it draws one (`SMALL_PAGE_GLOBAL` in `vite/embedPatches.ts`; a test holds them together). */
export const SMALL_PAGE_HOOK = '__warraqEmbedSmallPage';

/** What the viewer's engine answers with: as much of it as the small pages use. */
export interface Drawing {
  wait(done: (picture: Blob) => void, failed: (error: unknown) => void): void;
  abort(reason: unknown): void;
}

/** What `vite/embedPatches.ts` adds to EmbedPDF's small pages. */
interface SmallPages {
  refreshPages?: (documentId: string, pages: number[]) => void;
}
interface Annotation {
  forDocument(documentId: string): {
    getState(): { pages: Readonly<Record<number, readonly string[]>>; byUid: Readonly<Record<string, { object: SmallMark; commitState?: string }>> };
  };
  onAnnotationEvent(listener: (event: { type: string; documentId: string; annotation?: { id: string } }) => void): () => void;
}
interface Form {
  onFieldValueChange?(listener: (event: { annotationId: string }) => void): () => void;
}

export interface SmallPagesKeeper {
  changed(documentId: string, pages: readonly number[]): void;
  stop(): void;
}

export function keepSmallPages(registry: PluginRegistry): SmallPagesKeeper {
  const annotation = capability<Annotation>(registry, 'annotation');
  /** What was written here: PDFium made its picture, in the faces it has. */
  const written = new Set<string>();
  const marksOn = (documentId: string, page: number): SmallMark[] => {
    try {
      const state = annotation?.forDocument(documentId).getState();
      const marks = (state?.pages[page] ?? []).flatMap((uid) => {
        const kept = state?.byUid[uid];
        return kept && kept.commitState !== 'deleted' ? [kept.object] : [];
      });
      return leftOut(marks, (id) => written.has(id));
    } catch {
      // The file is on its way in or out: its marks come with an event of their own.
      return [];
    }
  };

  const waiting = new Map<string, Set<number>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drawAgain = () => {
    const small = capability<SmallPages>(registry, 'thumbnail');
    for (const [documentId, pages] of waiting) small?.refreshPages?.(documentId, [...pages]);
    waiting.clear();
  };
  const changed = (documentId: string, pages: readonly number[]) => {
    if (pages.length === 0) return;
    const known = waiting.get(documentId) ?? new Set<number>();
    for (const page of pages) known.add(page);
    waiting.set(documentId, known);
    clearTimeout(timer);
    timer = setTimeout(drawAgain, REST_MS);
  };

  const stops = [
    annotation?.onAnnotationEvent(({ type, documentId, annotation: mark }) => {
      if (mark && (type === 'create' || type === 'update')) written.add(mark.id);
      if (type !== 'loaded') return;
      // The small pages may have been drawn before the file's marks were read.
      const pages = Object.keys(annotation.forDocument(documentId).getState().pages).map(Number);
      changed(documentId, pages.filter((page) => marksOn(documentId, page).length > 0));
    }),
    capability<Form>(registry, 'form')?.onFieldValueChange?.(({ annotationId }) => void written.add(annotationId)),
  ];

  /** The small page with the words PDFium leaves out; nothing where it leaves out none. */
  const hook = (draw: (marks: boolean) => Drawing, documentId: string, page: PdfPageObject): Drawing | undefined => {
    if (marksOn(documentId, page.index).length === 0) return undefined;
    const [picture, bare] = [draw(true), draw(false)];
    const blob = (drawing: Drawing) => new Promise<Blob>((done, failed) => drawing.wait(done, failed));
    const plain = blob(bare).catch(onlyLogged('drawing a small page without its marks'));
    const made = blob(picture).then(async (whole) => {
      const under = await plain;
      const marks = marksOn(documentId, page.index);
      if (!under || marks.length === 0) return whole;
      return (await withWords(whole, under, marks, page).catch(onlyLogged('drawing the words into a small page'))) ?? whole;
    });
    return {
      wait: (done, failed) => void made.then(done, failed),
      abort: (reason) => {
        picture.abort(reason);
        bare.abort(reason);
      },
    };
  };
  const host = globalThis as Record<string, unknown>;
  host[SMALL_PAGE_HOOK] = hook;

  return {
    changed,
    stop() {
      clearTimeout(timer);
      waiting.clear();
      for (const stop of stops) stop?.();
      if (host[SMALL_PAGE_HOOK] === hook) delete host[SMALL_PAGE_HOOK];
    },
  };
}
