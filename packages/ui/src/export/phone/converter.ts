import type { ParagraphData } from '../../core/types';
import { exportDocument } from '../runExport';
import type { ExportableDocument, ExportRequest } from '../runExport';

/**
 * PDF to Word, Excel and PowerPoint on the iPhone and iPad: this very export,
 * run by the system's own JavaScript engine (`apps/ios/PDFEditor/Export/
 * OfficeConverter.swift`). Until 2026-12-31 the app had a second converter in
 * Swift, and what was fixed here stayed wrong there: black Arial slides,
 * paragraphs of one look, no tables.
 *
 * The app holds the document and the core, and both answer later. So this
 * asks, and the app carries: `next()` is the next thing it wants (a page read
 * by the core, or the file, done), `answer()` and `refuse()` are what came of
 * it. Between two calls the promises move on by themselves.
 *
 * Built into one file by `pnpm --filter @warraq/ui build:phone-converter`;
 * `converter.test.ts` fails when that file is older than this source.
 */

/** What the app asks for: `ExportRequest` as JSON can hold it, and the pages. */
export interface PhoneRequest {
  format: 'docx' | 'xlsx' | 'pptx';
  /** Word: flowing text alone, not the layout. */
  textOnly?: boolean;
  name: string;
  /** Points, a page each. */
  pageSizes: readonly (readonly [number, number])[];
  /** "Page 1", "الصفحة 1"…, a page each: the names of Excel's sheets. */
  pageLabels: string[];
}

export type Step =
  /** `Core.call(op, args)`; `args` is JSON. */
  | { kind: 'call'; id: number; op: string; args: string }
  | { kind: 'paragraphs'; id: number; page: number }
  | { kind: 'text'; id: number; page: number }
  | { kind: 'render'; id: number; page: number; scale: number }
  /** The file; `bytes` is null when the document has no text at all. */
  | { kind: 'done'; bytes: Uint8Array | null }
  | { kind: 'failed'; message: string };

interface Answer {
  json: string;
  blobs: ArrayBuffer[];
}

type Ask = { kind: 'call'; op: string; args: string } | { kind: 'paragraphs' | 'text'; page: number } | { kind: 'render'; page: number; scale: number };

let steps: Step[] = [];
let waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (reason: Error) => void }>();
let asked = 0;

function ask(what: Ask): Promise<Answer> {
  asked += 1;
  const id = asked;
  steps.push({ ...what, id });
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

function documentOf(request: PhoneRequest): ExportableDocument {
  return {
    pageCount: request.pageSizes.length,
    pageSizes: request.pageSizes,
    call: async <T>(op: string, args: unknown) => {
      const { json, blobs } = await ask({ kind: 'call', op, args: JSON.stringify(args) });
      return { result: JSON.parse(json) as T, blobs };
    },
    paragraphs: async (page) => JSON.parse((await ask({ kind: 'paragraphs', page })).json) as ParagraphData[],
    extract_text: async (page) => JSON.parse((await ask({ kind: 'text', page })).json) as string,
    render_page: async (page, scale) => {
      const { json, blobs } = await ask({ kind: 'render', page, scale });
      const { width, height } = JSON.parse(json) as { width: number; height: number };
      return { width, height, rgba: new Uint8ClampedArray(blobs[0] ?? new ArrayBuffer(0)) };
    },
    text_lines: () => Promise.reject(new Error('E_PHONE: the lines are asked of export.lines')),
  };
}

/** Starts an export; whatever was under way is forgotten. */
export function start(json: string): void {
  steps = [];
  waiting = new Map();
  const mine = steps;
  const { format, textOnly, name, pageSizes, pageLabels }: PhoneRequest = JSON.parse(json);
  const request: ExportRequest = {
    format,
    dpi: 150,
    name,
    words: textOnly ? 'text' : 'layout',
    pageLabel: (page) => pageLabels[page - 1] ?? String(page),
    pagesWord: '',
  };
  void exportDocument(documentOf({ format, name, pageSizes, pageLabels }), request).then(
    (made) => mine.push({ kind: 'done', bytes: made && made.bytes.slice() }),
    (error: unknown) => mine.push({ kind: 'failed', message: error instanceof Error ? error.message : String(error) }),
  );
}

/** The next thing wanted; null when there is none, which is never while an export is under way. */
export function next(): Step | null {
  return steps.shift() ?? null;
}

export function answer(id: number, json: string, blobs: ArrayBuffer[]): void {
  waiting.get(id)?.resolve({ json, blobs });
  waiting.delete(id);
}

export function refuse(id: number, message: string): void {
  waiting.get(id)?.reject(new Error(message));
  waiting.delete(id);
}
