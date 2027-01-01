import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { constants, inflateSync } from 'node:zlib';

/** Every Flate stream in a PDF's bytes, inflated: found by scanning, not through a parser. */
function inflated(bytes: Buffer): string[] {
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const keyword = bytes.indexOf('stream', at, 'latin1');
    if (keyword < 0) break;
    let start = keyword + 6;
    while (bytes[start] === 0x0d || bytes[start] === 0x0a) start += 1;
    const end = bytes.indexOf('endstream', start, 'latin1');
    if (end < 0) break;
    try {
      out.push(inflateSync(bytes.subarray(start, end), { finishFlush: constants.Z_SYNC_FLUSH }).toString('latin1'));
    } catch {
      // Not a Flate stream: its bytes are in the file as they stand.
    }
    at = end + 9;
  }
  return out;
}

/**
 * A PDF as anyone could read it: its bytes, and every stream in it inflated
 * — so earlier revisions and objects nothing refers to are read too.
 * Latin-1, one char per byte.
 */
export function readable(bytes: Buffer): string {
  return [bytes.toString('latin1'), ...inflated(bytes)].join('');
}

/**
 * How many times a file draws glyph 0, a font's empty box, where ZOOD wrote
 * the text: it shows glyphs by their own numbers, four digits each. A reader
 * asked for the text says nothing of it: the letters are all there, and the
 * page shows boxes.
 */
export function emptyBoxes(bytes: Buffer): number {
  return inflated(bytes)
    .filter((stream) => / Tf\b/.test(stream))
    .flatMap((stream) => [...stream.matchAll(/<((?:[0-9a-f]{4})+)>/gi)])
    .reduce((count, [, hex]) => count + (hex?.match(/.{4}/g) ?? []).filter((glyph) => glyph === '0000').length, 0);
}

/**
 * Every way `text` can sit in a PDF's bytes: as a literal or a hex string in
 * a single-byte encoding (PDFium writes the hex), and as a text string in
 * UTF-16BE, raw or hex, or UTF-8.
 */
export function spellings(text: string): string[] {
  const latin = Buffer.from(text, 'latin1');
  const utf16 = Buffer.from(text, 'utf16le').swap16();
  const forms = [utf16.toString('latin1'), utf16.toString('hex'), Buffer.from(text, 'utf8').toString('latin1')];
  // A single-byte spelling only for text that has one.
  if (latin.toString('latin1') === text) forms.push(text, latin.toString('hex'));
  return forms.flatMap((form) => (/^[0-9a-f]+$/.test(form) ? [form, form.toUpperCase()] : [form]));
}

interface CallReply {
  json: string;
  blobs: Uint8Array[];
}
interface CoreModule {
  default(options: { module_or_path: Buffer }): Promise<unknown>;
  call_static(op: string, args: string, blobs: Uint8Array[]): CallReply;
  Document: {
    open(bytes: Uint8Array, password?: string): {
      page_count(): number;
      extract_text(i: number): string;
      call(op: string, args: string, blobs: Uint8Array[]): CallReply;
      save(): Uint8Array;
      free(): void;
    };
  };
}

let loaded: Promise<CoreModule> | null = null;

/** Warraq's own core, the WASM build the app ships, run here in Node. */
export function core(): Promise<CoreModule> {
  loaded ??= (async () => {
    const root = new URL('../../../packages/ui/src/core-wasm/', import.meta.url);
    const module = (await import(new URL('warraq_core.js', root).href)) as CoreModule;
    await module.default({ module_or_path: readFileSync(new URL('warraq_core_bg.wasm', root)) });
    return module;
  })();
  return loaded;
}

/** Every page's text, as Warraq's reader reads the file. */
export async function textOf(path: string): Promise<string> {
  const { Document } = await core();
  const doc = Document.open(new Uint8Array(readFileSync(path)));
  try {
    return Array.from({ length: doc.page_count() }, (_, i) => doc.extract_text(i)).join('\n');
  } finally {
    doc.free();
  }
}

/** A word of a page, and what the page draws it like. */
export interface SeenWord {
  text: string;
  bold: boolean;
  leaning: boolean;
  size: number;
  /** As `RRGGBB`. */
  color: string;
  /** A line under it, and one through it. */
  under: boolean;
  through: boolean;
}

interface SeenRun {
  from: number;
  to: number;
  size: number;
  font?: { weight: number; italic: boolean };
  color?: string;
  underline?: boolean;
  strike?: boolean;
}

/** Every word of a file's first page, in the order of its lines, as an export would tell them. */
export async function wordsSeen(path: string): Promise<SeenWord[]> {
  const { Document } = await core();
  const doc = Document.open(new Uint8Array(readFileSync(path)));
  try {
    const { lines } = JSON.parse(doc.call('export.lines', JSON.stringify({ page: 0 }), []).json) as { lines: { text: string; runs?: SeenRun[] }[] };
    return lines.flatMap(({ text, runs = [] }) =>
      [...text.matchAll(/\S+/g)].map((word) => {
        const run = runs.find(({ from, to }) => from <= word.index && word.index < to);
        return {
          text: word[0],
          bold: (run?.font?.weight ?? 400) >= 600,
          leaning: run?.font?.italic ?? false,
          size: run?.size ?? 0,
          color: run?.color ?? '',
          under: run?.underline ?? false,
          through: run?.strike ?? false,
        };
      }),
    );
  } finally {
    doc.free();
  }
}

/** A static core operation on a file, answered as JSON (and bytes). */
export async function callOn<T>(op: string, path: string, args: object = {}): Promise<{ result: T; blobs: Uint8Array[] }> {
  const { call_static } = await core();
  const reply = call_static(op, JSON.stringify(args), [new Uint8Array(readFileSync(path))]);
  return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
}

/** The few calls of PDFium used here, by their own names (`fpdfview.h`, `fpdf_text.h`). */
interface Pdfium {
  FPDF_InitLibrary(): void;
  FPDF_LoadMemDocument(at: number, size: number, password: string): number;
  FPDF_CloseDocument(doc: number): void;
  FPDF_GetPageCount(doc: number): number;
  FPDF_LoadPage(doc: number, index: number): number;
  FPDF_ClosePage(page: number): void;
  FPDFPage_GetRotation(page: number): number;
  FPDFText_LoadPage(page: number): number;
  FPDFText_ClosePage(text: number): void;
  FPDFText_CountChars(text: number): number;
  FPDFText_GetText(text: number, start: number, count: number, into: number): number;
  FPDFText_GetUnicode(text: number, index: number): number;
  FPDFText_GetCharBox(text: number, index: number, left: number, right: number, bottom: number, top: number): boolean;
  FPDFText_GetLooseCharBox(text: number, index: number, into: number): boolean;
  FPDFText_GetCharOrigin(text: number, index: number, x: number, y: number): boolean;
  pdfium: { HEAPU8: Uint8Array; wasmExports: { malloc(size: number): number; free(at: number): void } };
}

let reader: Promise<Pdfium> | null = null;

/** PDFium, in Node: Chrome's reader, which is not the engine that wrote the file. */
function pdfium(): Promise<Pdfium> {
  reader ??= (async () => {
    const root = new URL('../../../packages/ui/node_modules/@embedpdf/pdfium/dist/', import.meta.url);
    const { init } = (await import(new URL('index.js', root).href)) as { init(options: { wasmBinary: Buffer }): Promise<Pdfium> };
    const library = await init({ wasmBinary: readFileSync(new URL('pdfium.wasm', root)) });
    library.FPDF_InitLibrary();
    return library;
  })();
  return reader;
}

/**
 * The pages of a saved file as another reader has them: how far each is
 * turned (0, 90, 180 or 270) and its text. Not `pdfinfo` and `pdftotext`:
 * GitHub's machines do not have them, and 16 tests failed there for that alone.
 */
export async function pagesOf(path: string, password = ''): Promise<{ turn: number; text: string }[]> {
  const lib = await pdfium();
  const { malloc, free } = lib.pdfium.wasmExports;
  const bytes = readFileSync(path);
  const at = malloc(bytes.length);
  lib.pdfium.HEAPU8.set(bytes, at);
  const doc = lib.FPDF_LoadMemDocument(at, bytes.length, password);
  try {
    if (!doc) throw new Error(`PDFium cannot open ${path}`);
    return Array.from({ length: lib.FPDF_GetPageCount(doc) }, (_, index) => {
      const page = lib.FPDF_LoadPage(doc, index);
      if (!page) throw new Error(`PDFium cannot read page ${index + 1} of ${path}`);
      const turn = lib.FPDFPage_GetRotation(page) * 90;
      const text = lib.FPDFText_LoadPage(page);
      const count = lib.FPDFText_CountChars(text);
      // UTF-16, and a zero at the end.
      const into = malloc((count + 1) * 2);
      const written = lib.FPDFText_GetText(text, 0, count, into);
      const words = Buffer.from(lib.pdfium.HEAPU8.slice(into, into + Math.max(0, written - 1) * 2)).toString('utf16le');
      free(into);
      lib.FPDFText_ClosePage(text);
      lib.FPDF_ClosePage(page);
      return { turn, text: words };
    });
  } finally {
    if (doc) lib.FPDF_CloseDocument(doc);
    free(at);
  }
}

/** A letter of a page where PDFium has it: from where it starts to where the next one would, in the page's points before it is turned. */
export interface Letter {
  char: string;
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/**
 * Every letter on a page of a saved file, the first unless it is said, spaces and line ends aside. Each in the box its
 * font gives all its letters or, `drawn`, in the one its own ink takes.
 */
export async function lettersOf(path: string, index = 0, drawn = false): Promise<Letter[]> {
  const lib = await pdfium();
  const { malloc, free } = lib.pdfium.wasmExports;
  const bytes = readFileSync(path);
  const at = malloc(bytes.length);
  lib.pdfium.HEAPU8.set(bytes, at);
  const doc = lib.FPDF_LoadMemDocument(at, bytes.length, '');
  // Four numbers: left, top, right, bottom. Or, of its ink, four doubles: left, right, bottom, top.
  const box = malloc(32);
  try {
    const page = doc && lib.FPDF_LoadPage(doc, index);
    if (!page) throw new Error(`PDFium cannot read page ${index + 1} of ${path}`);
    const text = lib.FPDFText_LoadPage(page);
    const letters: Letter[] = [];
    for (let n = 0; n < lib.FPDFText_CountChars(text); n += 1) {
      const char = String.fromCodePoint(lib.FPDFText_GetUnicode(text, n));
      if (!char.trim()) continue;
      if (drawn) {
        if (!lib.FPDFText_GetCharBox(text, n, box, box + 8, box + 16, box + 24)) continue;
        const side = new DataView(lib.pdfium.HEAPU8.slice(box, box + 32).buffer);
        const [left, right, bottom, top] = [0, 8, 16, 24].map((n) => side.getFloat64(n, true)) as [number, number, number, number];
        letters.push({ char, left, right, bottom, top });
        continue;
      }
      if (!lib.FPDFText_GetLooseCharBox(text, n, box)) continue;
      const side = new DataView(lib.pdfium.HEAPU8.slice(box, box + 16).buffer);
      const [left, top, right, bottom] = [0, 4, 8, 12].map((n) => side.getFloat32(n, true)) as [number, number, number, number];
      letters.push({ char, left, right, bottom, top });
    }
    lib.FPDFText_ClosePage(text);
    lib.FPDF_ClosePage(page);
    return letters;
  } finally {
    if (doc) lib.FPDF_CloseDocument(doc);
    free(box);
    free(at);
  }
}

/** Where each letter on the first page of a saved file is drawn from, from the page's bottom left corner. */
export async function startsOf(path: string): Promise<{ char: string; x: number; y: number }[]> {
  const lib = await pdfium();
  const { malloc, free } = lib.pdfium.wasmExports;
  const bytes = readFileSync(path);
  const at = malloc(bytes.length);
  lib.pdfium.HEAPU8.set(bytes, at);
  const doc = lib.FPDF_LoadMemDocument(at, bytes.length, '');
  const place = malloc(16);
  try {
    const page = doc && lib.FPDF_LoadPage(doc, 0);
    if (!page) throw new Error(`PDFium cannot read page 1 of ${path}`);
    const text = lib.FPDFText_LoadPage(page);
    const starts: { char: string; x: number; y: number }[] = [];
    for (let n = 0; n < lib.FPDFText_CountChars(text); n += 1) {
      const char = String.fromCodePoint(lib.FPDFText_GetUnicode(text, n));
      if (!char.trim() || !lib.FPDFText_GetCharOrigin(text, n, place, place + 8)) continue;
      const point = new DataView(lib.pdfium.HEAPU8.slice(place, place + 16).buffer);
      starts.push({ char, x: point.getFloat64(0, true), y: point.getFloat64(8, true) });
    }
    lib.FPDFText_ClosePage(text);
    lib.FPDF_ClosePage(page);
    return starts;
  } finally {
    if (doc) lib.FPDF_CloseDocument(doc);
    free(place);
    free(at);
  }
}

/** A copy of `path` with its first page stored turned by so many quarters (/Rotate), as scanners and phones store them. */
export async function turnedCopy(path: string, quarterTurns: number, to: string): Promise<string> {
  const { Document } = await core();
  const source = Document.open(new Uint8Array(readFileSync(path)));
  source.call('pages.rotate', JSON.stringify({ pages: [0], quarterTurns }), []);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, source.save());
  source.free();
  return to;
}
