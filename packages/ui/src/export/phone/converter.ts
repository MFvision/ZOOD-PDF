import { DEFAULT_CREATE_OPTIONS, createPdf } from '../../create/createPdf';
import type { CreateEnvironment } from '../../create/createPdf';
import type { ParagraphData } from '../../core/types';
import { legacyWorkbook } from '../../peek/legacy';
import { exportDocument } from '../runExport';
import type { ExportableDocument, ExportRequest } from '../runExport';
import { fillIn } from './decode';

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
 * The other way too: `startCreate()` makes a PDF of a Word, Excel, PowerPoint,
 * web or text file with Create's own readers. The system's viewer drew them
 * well, but the Arabic in what it wrote could not be searched or copied, and a
 * text file saved by Windows was refused. An .xls comes here too, for its
 * other sheets; the viewer still draws the .doc, .ppt and .rtf.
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
  /** `Core.callStatic(op, args, blobs)`. */
  | { kind: 'static'; id: number; op: string; args: string; blobs: ArrayBuffer[] }
  /** The app's own faces: their names as JSON, and the files. */
  | { kind: 'fonts'; id: number }
  /** An installed face of `family` with `text`'s letters: the file, or none. */
  | { kind: 'font'; id: number; family: string; text: string }
  /** A picture the core cannot read, drawn by the system: a PNG or JPEG, or none. */
  | { kind: 'picture'; id: number; blobs: ArrayBuffer[] }
  /** The file; `bytes` is null when the document has no text at all. */
  | { kind: 'done'; bytes: Uint8Array | null; left?: LeftOut }
  | { kind: 'failed'; message: string };

/** What of a file is not in its PDF, to be told to the person. */
export interface LeftOut {
  pictures: number;
  letters: number;
  truncated: boolean;
}

interface Answer {
  json: string;
  blobs: ArrayBuffer[];
}

type Ask =
  | { kind: 'call'; op: string; args: string }
  | { kind: 'paragraphs' | 'text'; page: number } | { kind: 'render'; page: number; scale: number }
  | { kind: 'static'; op: string; args: string; blobs: ArrayBuffer[] }
  | { kind: 'fonts' }
  | { kind: 'font'; family: string; text: string }
  | { kind: 'picture'; blobs: ArrayBuffer[] };

fillIn(globalThis);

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

const environment: CreateEnvironment = {
  callStatic: async <T>(op: string, args: unknown, blobs: ArrayBuffer[]) => {
    const reply = await ask({ kind: 'static', op, args: JSON.stringify(args), blobs });
    return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
  },
  fonts: async () => {
    const { json, blobs } = await ask({ kind: 'fonts' });
    return (JSON.parse(json) as string[]).flatMap((name, k) => (blobs[k] ? [{ name, bytes: blobs[k] }] : []));
  },
  installedFont: async (family, text) => (await ask({ kind: 'font', family, text })).blobs[0] ?? null,
  decodePicture: async (bytes) => {
    const [drawn] = (await ask({ kind: 'picture', blobs: [bytes.slice().buffer as ArrayBuffer] })).blobs;
    return drawn ? new Uint8Array(drawn) : null;
  },
};

/** Whatever was under way is forgotten; answers the new one's steps. */
function begin(): Step[] {
  steps = [];
  waiting = new Map();
  return steps;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The source for Create, and what is already known to be missing from it. */
async function sourceOf(name: string, bytes: ArrayBuffer) {
  const book = legacyWorkbook(new Uint8Array(bytes));
  if (!book) return { file: { name, bytes }, pictures: 0, truncated: false };
  // UTF-16: this engine has no TextEncoder, and Create reads either.
  const page = Uint16Array.from({ length: book.page.length + 1 }, (_, k) => (k === 0 ? 0xfeff : book.page.charCodeAt(k - 1)));
  return { file: { name: `${name}.html`, bytes: page.buffer }, pictures: book.pictures, truncated: book.truncated };
}

async function created(name: string, bytes: ArrayBuffer) {
  const source = await sourceOf(name, bytes);
  const { bytes: made, report } = await createPdf([source.file], DEFAULT_CREATE_OPTIONS, environment);
  return {
    bytes: made,
    report: { ...report, picturesLeftOut: report.picturesLeftOut + source.pictures, truncated: report.truncated || source.truncated },
  };
}

/** Starts a PDF of the file `bytes`; its name tells text from Markdown and a web page. */
export function startCreate(name: string, bytes: ArrayBuffer): void {
  const mine = begin();
  void created(name, bytes).then(
    ({ bytes: made, report }) =>
      mine.push({
        kind: 'done',
        bytes: new Uint8Array(made),
        left: { pictures: report.picturesLeftOut, letters: report.missingGlyphs, truncated: report.truncated },
      }),
    (error: unknown) => mine.push({ kind: 'failed', message: reason(error) }),
  );
}

/** Starts an export; whatever was under way is forgotten. */
export function start(json: string): void {
  const mine = begin();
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
    (error: unknown) => mine.push({ kind: 'failed', message: reason(error) }),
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
