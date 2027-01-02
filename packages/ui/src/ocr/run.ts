import type { CoreClient, RemoteDocument } from '../core/client';
import type { RenderedPageData } from '../core/types';
import { encodePng } from '../export/png';
import { readJson, writeJson } from '../state/preferences';
import { drawRgba } from '../viewer/useRenderedCanvas';
import { NO_CLEANUP, anyCleanup, cleanUp, sanitizeCleanup } from './cleanup';
import type { CleanupOptions } from './cleanup';
import { skewAngle, straighten } from './deskew';
import { startRecognizer } from './engine';
import type { OcrLanguage, ReadWord, Recognizer } from './engine';
import { saysAnything } from './lines';
import type { Box } from './lines';
import { writeTextLayer } from './layer';

/** Which pages to read: those with no text of their own, or every page. */
export type OcrScope = 'blank' | 'all';

export interface OcrProgress {
  /** One-based, of `of`. */
  page: number;
  of: number;
}

/** How a page is prepared before it is read, and what is kept of it. */
export interface ReadOptions {
  cleanup: CleanupOptions;
  /** Put the cleaned-up (and straightened) page in place of the scan's own picture. */
  replaceImage: boolean;
  /**
   * "Stop after this page" keeps the pages read before it (Scan & OCR on the
   * open file). Without it a stop leaves the file as it was (the batch).
   */
  keepOnStop?: boolean;
}

export const PLAIN_READING: ReadOptions = { cleanup: NO_CLEANUP, replaceImage: false };

const OPTIONS_KEY = 'warraq.ocr.options';

/** The cleanup a person chose last time, checked; none the first time. */
export function readOcrOptions(): ReadOptions {
  const stored = readJson<unknown>(OPTIONS_KEY, {});
  const given = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  return { cleanup: sanitizeCleanup(given.cleanup), replaceImage: given.replaceImage === true };
}

export function writeOcrOptions(options: ReadOptions): void {
  writeJson(OPTIONS_KEY, options);
}

/** A page's words, boxes in points from the page's top-left as shown — straightened, when it was crooked. */
export interface OcrPageWords {
  index: number;
  words: { text: string; bbox: [number, number, number, number] }[];
  confidence: number;
  /**
   * Degrees counter-clockwise the scan was turned, -180 to 180: it was read
   * straightened by this — a slant of a few degrees, a page scanned on its
   * side or upside down, or both.
   */
  angle: number;
  /** The page has a little text of its own (a scanning app's stamp): what was read there again was left out. */
  ownText?: boolean;
  /** Arabic numbers were seen on it that were not read surely enough to be among its words. */
  unclear?: boolean;
  /** The cleaned-up page, straightened, as PNG or JPEG, when it is to replace the scan. */
  image?: Uint8Array;
}

/** Tesseract reads best at about 300 dpi; a page is drawn at that, within reason. */
const DPI = 300;
const LONGEST_SIDE_PX = 4200;

/** Pixels per point for a page of `size`: 300 dpi, or less for a very large page. */
export function renderScale(size: readonly [number, number]): number {
  const scale = DPI / 72;
  const longest = Math.max(size[0], size[1]) * scale;
  return longest > LONGEST_SIDE_PX ? (scale * LONGEST_SIDE_PX) / longest : scale;
}

/**
 * Words read in pixels, as boxes in points; read off a straightened page,
 * less where the page begins in the larger image it was turned into.
 */
export function toPoints(
  words: readonly ReadWord[],
  scale: number,
  offset: readonly [number, number] = [0, 0],
): OcrPageWords['words'] {
  const [dx, dy] = offset;
  return words.map((word) => {
    const [x0, y0, x1, y1] = word.bbox;
    return {
      text: word.text,
      bbox: [(x0 - dx) / scale, (y0 - dy) / scale, (x1 - dx) / scale, (y1 - dy) / scale],
    };
  });
}

/**
 * Black and white again: a straightened page's letters have grey edges from
 * the turn, and a picture that is only black and white is kept at one bit a
 * pixel by the core. `rgba` is changed in place.
 */
export function rethreshold(rgba: Uint8ClampedArray | Uint8Array): void {
  for (let p = 0; p < rgba.length; p += 4) {
    const v = rgba[p]! < 128 ? 0 : 255;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
}

/** A canvas made along the way, its memory given back. */
function discard(made: { canvas: HTMLCanvasElement } | null): void {
  if (made) made.canvas.width = made.canvas.height = 0;
}

/**
 * The page as it was drawn and cleaned up, its slant of `degrees` taken out,
 * for the core to put in place of the scan: black and white as PNG (one bit a
 * pixel in the file), grey as JPEG. A page upside down or on its side stays
 * so: turning it is the person's to ask for.
 */
async function levelImage(page: HTMLCanvasElement, degrees: number, bilevel: boolean): Promise<Uint8Array> {
  const { width, height } = page;
  const straight = degrees === 0 ? null : straighten(page, degrees);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('E_CANVAS: no 2D context');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    const [dx, dy] = straight?.offset ?? [0, 0];
    context.drawImage(straight?.canvas ?? page, -dx, -dy);
    if (bilevel) {
      const pixels = context.getImageData(0, 0, width, height);
      rethreshold(pixels.data);
      return encodePng(width, height, pixels.data);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('E_CANVAS: the page could not be encoded');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    discard(straight);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * A page cleaned up (`cleanup.ts`) and the slant of its lines measured
 * (`deskew.ts`) — the two passes over its pixels, and the whole of the work
 * reading a page does outside the core and Tesseract. `page` is changed in
 * place and handed back, so a worker can take it and give it again.
 *
 * Scan & OCR does this work where it runs; the Library's reader hands it to
 * its own worker (`library/ingest.ts`), so indexing a folder never stops the
 * interface.
 */
export type PreparePixels = (
  page: RenderedPageData,
  cleanup: CleanupOptions,
  dpi: number,
) => Promise<{ page: RenderedPageData; angle: number }>;

/**
 * Page `index` as it is read. Not `render_page`: in the computer app that one
 * is painted by PDFium, so a scan was read there from another picture than in
 * a browser, and words were found in one and not the other (2027-01-01).
 */
async function lookAt(doc: Pick<RemoteDocument, 'call'>, index: number, scale: number): Promise<RenderedPageData> {
  const { result, blobs } = await doc.call<{ width: number; height: number }>('ocr.look', { page: index, scale });
  if (!blobs[0]) throw new Error('E_RENDER: no picture of the page');
  return { ...result, rgba: new Uint8ClampedArray(blobs[0]) };
}

/** What `scanOf` asks of an open file. */
type PageReader = Pick<RemoteDocument, 'extract_text' | 'text_lines' | 'pageSizes' | 'call'>;

/** More letters than this and a page's own text is its text, whatever picture lies under it. */
const LITTLE_TEXT = 200;
/** Up to this many letters are no page of text either, when they all stand along its top and foot. */
const EDGE_TEXT = 1_500;
/** How much of the page's height, at its top and at its foot, is its edge. */
const EDGE = 0.125;
/** A page this much covered by pictures is a picture of a page. */
const MOSTLY_PICTURE = 0.5;

/**
 * Whether page `index` is a scan to be read, and the boxes of the little text
 * it has of its own; `null` for a page whose text is its own.
 *
 * A page with no text at all is a scan. So is a page mostly covered by
 * pictures with next to no text: scanning apps stamp a line («Scanned with
 * CamScanner») or a page number on every page, which used to make the whole
 * scan pass for a page that has its text. A company's name, address and terms
 * printed small along the foot of a scan are more letters, and still not its
 * text: that page was left unread without a word (2026-12-31).
 */
export async function scanOf(doc: PageReader, index: number): Promise<{ own: Box[] } | null> {
  const letters = (await doc.extract_text(index)).replace(/\s+/g, '').length;
  if (letters === 0) return { own: [] };
  if (letters > EDGE_TEXT) return null;
  const [width, height] = doc.pageSizes[index] ?? [612, 792];
  try {
    const { result } = await doc.call<{ images: { matrix: number[]; clip?: number[] }[] }>('images.list', { page: index });
    // A scanner may write a page as many strips: their areas are added up.
    let covered = 0;
    for (const { matrix } of result.images) {
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = matrix;
      const across = Math.min(width, e + Math.max(0, a) + Math.max(0, c)) - Math.max(0, e + Math.min(0, a) + Math.min(0, c));
      const down = Math.min(height, f + Math.max(0, b) + Math.max(0, d)) - Math.max(0, f + Math.min(0, b) + Math.min(0, d));
      covered += Math.max(0, across) * Math.max(0, down);
    }
    if (covered < MOSTLY_PICTURE * width * height) return null;
    const lines = (await doc.text_lines(index)).filter((line) => line.text.trim());
    const inside = (line: { y: number; height: number }) => line.y + line.height > EDGE * height && line.y < (1 - EDGE) * height;
    if (letters > LITTLE_TEXT && lines.some(inside)) return null;
    return { own: lines.map((line) => [line.x, line.y, line.x + line.width, line.y + line.height]) };
  } catch {
    // What lies on the page could not be told: its own text stands.
    return null;
  }
}

/**
 * `words`, read on the page of `size` straightened by `angle`, without those
 * that lie on `own`, text the page already has: it is not written twice.
 */
export function besideOwn(words: OcrPageWords['words'], own: readonly Box[], angle: number, size: readonly [number, number]): OcrPageWords['words'] {
  if (own.length === 0) return [...words];
  const t = (angle * Math.PI) / 180;
  const [s, c] = [Math.sin(t), Math.cos(t)];
  const [cx, cy] = [size[0] / 2, size[1] / 2];
  return words.filter(({ bbox: [x0, y0, x1, y1] }) => {
    const [dx, dy] = [(x0 + x1) / 2 - cx, (y0 + y1) / 2 - cy];
    // Back from the straightened page to the page as it is shown.
    const [x, y] = [cx + dx * c + dy * s, cy - dx * s + dy * c];
    return !own.some((box) => {
      const pad = Math.min(box[2] - box[0], box[3] - box[1]) / 2;
      return x >= box[0] - pad && x <= box[2] + pad && y >= box[1] - pad && y <= box[3] + pad;
    });
  });
}

/** An angle as the least turn that does the same: -180 (left out) to 180. */
function leastTurn(degrees: number): number {
  const within = ((degrees % 360) + 360) % 360;
  return Math.round((within > 180 ? within - 360 : within) * 10) / 10;
}

/** The preparation done in the thread that asks for it. */
export const prepareHere: PreparePixels = async (page, cleanup, dpi) => {
  // Cleaned before the slant is measured: a shadow is not a line of text.
  if (anyCleanup(cleanup)) cleanUp(page, cleanup, dpi);
  return { page, angle: skewAngle(page) };
};

/** What `readPagesWith` needs; everything but the document has a sensible default. */
export interface ReadPagesOptions {
  languages: readonly OcrLanguage[];
  scope: OcrScope;
  onProgress?: (progress: OcrProgress) => void;
  signal?: AbortSignal;
  options?: ReadOptions;
  /** A recognizer already started (a batch reads many files with one): used and left running. */
  recognizer?: Recognizer;
  /** Where the pixel work is done; in this thread by default. */
  prepare?: PreparePixels;
  /**
   * The scans to read, zero-based, when the caller already knows them — the
   * Library does, having just read every page (`scanOf`) — so they are not
   * looked at twice. `scope` chooses them otherwise.
   */
  pages?: readonly { index: number; own: Box[] }[];
}

/**
 * Reads the chosen pages of `doc`: each is drawn at about 300 dpi by
 * Warraq's core, cleaned up as chosen (`cleanup.ts`), straightened when it
 * is crooked, upside down or on its side, and read by Tesseract. Pages that
 * already carry their text (`scanOf`) are skipped unless `scope` is `all`. `signal` stops it between pages. A
 * `recognizer` already started (the batch reads many files with one) is
 * used and left running; otherwise one is started and stopped here.
 */
export async function readPagesWith(doc: RemoteDocument, how: ReadPagesOptions): Promise<OcrPageWords[]> {
  const { languages, scope, signal, recognizer: shared } = how;
  const options = how.options ?? PLAIN_READING;
  const onProgress = how.onProgress ?? (() => undefined);
  const prepare = how.prepare ?? prepareHere;
  const targets: { index: number; own: Box[] }[] = [];
  if (how.pages) targets.push(...how.pages.filter(({ index }) => index >= 0 && index < doc.pageCount));
  else
    for (let index = 0; index < doc.pageCount; index += 1) {
      const scan = await scanOf(doc, index);
      if (scan || scope === 'all') targets.push({ index, own: scan?.own ?? [] });
    }
  if (targets.length === 0) return [];
  const recognizer = shared ?? (await startRecognizer(languages));
  const canvas = document.createElement('canvas');
  const pages: OcrPageWords[] = [];
  const cleaning = anyCleanup(options.cleanup);
  try {
    for (const [k, { index, own }] of targets.entries()) {
      if (signal?.aborted) break;
      onProgress({ page: k + 1, of: targets.length });
      const size = doc.pageSizes[index] ?? [612, 792];
      const scale = renderScale(size);
      const drawn = await lookAt(doc, index, scale);
      const { page: render, angle: slant } = await prepare(drawn, options.cleanup, scale * 72);
      if (signal?.aborted) break;
      drawRgba(canvas, render);
      // A crooked scan is read straightened; its words come back in the
      // straightened page, and the text layer is turned back over it.
      let angle = slant;
      let level = slant;
      let straight = angle === 0 ? null : straighten(canvas, angle);
      let words: ReadWord[];
      const first = recognizer.readAnyWay
        ? await recognizer.readAnyWay(straight?.canvas ?? canvas)
        : { words: await recognizer.read(straight?.canvas ?? canvas), turn: 0, unclear: 0 };
      words = first.words;
      let unclear = first.unclear ?? 0;
      if (first.turn !== 0) {
        // Upside down or on its side: turned upright, its slant measured
        // again (lines on end have none to measure), and read. The page in
        // the file stays as it is; only the layer is turned to lie over it.
        discard(straight);
        const upright = straighten(canvas, first.turn);
        try {
          const context = upright.canvas.getContext('2d');
          if (!context) throw new Error('E_CANVAS: no 2D context');
          const { width, height } = upright.canvas;
          level = (await prepare({ width, height, rgba: context.getImageData(0, 0, width, height).data }, NO_CLEANUP, scale * 72)).angle;
        } finally {
          discard(upright);
        }
        angle = leastTurn(first.turn + level);
        straight = straighten(canvas, angle);
        const again = await recognizer.readAnyWay?.(straight.canvas, true);
        words = again?.words ?? (await recognizer.read(straight.canvas));
        unclear = again?.unclear ?? 0;
      }
      const offset = straight?.offset;
      discard(straight);
      if (!saysAnything(words)) words = [];
      const found = toPoints(words, scale, offset);
      const kept = besideOwn(found, own, angle, size);
      // Only a page that was changed is worth putting in the scan's place;
      // it keeps the way it lies.
      const image =
        options.replaceImage && (cleaning || level !== 0) && kept.length > 0
          ? await levelImage(canvas, level, options.cleanup.binarize)
          : undefined;
      const confidence = words.length
        ? words.reduce((s, w) => s + w.confidence, 0) / words.length
        : 0;
      pages.push({ index, words: kept, confidence, angle, ...(own.length > 0 ? { ownText: true } : {}), ...(unclear > 0 && kept.length > 0 ? { unclear: true } : {}), ...(image ? { image } : {}) });
    }
  } finally {
    if (!shared) await recognizer.stop();
    canvas.width = 0;
    canvas.height = 0;
  }
  return pages;
}

/** `readPagesWith` as Scan & OCR and the batch have always called it. */
export function readPages(
  doc: RemoteDocument,
  languages: readonly OcrLanguage[],
  scope: OcrScope,
  onProgress: (progress: OcrProgress) => void,
  signal?: AbortSignal,
  options: ReadOptions = PLAIN_READING,
  shared?: Recognizer,
): Promise<OcrPageWords[]> {
  return readPagesWith(doc, { languages, scope, onProgress, signal, options, recognizer: shared });
}

/** What reading a file's scanned pages did. */
export interface RecognizedFile {
  /** The file with its text layer, or as it was when nothing was read. */
  bytes: ArrayBuffer;
  /** Pages given a text layer, words in it, pages that already had Warraq's, and Tesseract's mean confidence (0–100). */
  pages: number;
  words: number;
  skipped: number;
  confidence: number;
  /** Pages whose scan was replaced by the cleaned-up one, and pages that kept theirs. */
  images: number;
  imagesKept: number;
  /**
   * Pages it read, words found or not: 0 when no page needed it. A page with
   * a little text of its own and nothing more to read counts as needing none.
   */
  tried: number;
  /** The pages, zero-based, on which nothing could be read. */
  unread: number[];
  /** The pages, zero-based, that were read but for some of their numbers. */
  unclear: number[];
  /** It was stopped before the last page. */
  stopped: boolean;
  /** Pages, zero-based, that were changed while they were being read, so what was read of them was left out. */
  changed?: number[];
}

/** Pages read, before their words are in any file. */
export interface PagesRead {
  pages: OcrPageWords[];
  stopped: boolean;
}

/** The scanned pages of `bytes` read, and nothing written yet (`writeRead`). */
export async function readScans(
  client: Pick<CoreClient, 'open'>,
  bytes: ArrayBuffer,
  password: string | undefined,
  languages: readonly OcrLanguage[],
  scope: OcrScope,
  onProgress: (progress: OcrProgress) => void,
  signal?: AbortSignal,
  options: ReadOptions = PLAIN_READING,
  recognizer?: Recognizer,
): Promise<PagesRead> {
  const reading = await client.open(bytes.slice(0), password);
  try {
    const pages = await readPages(reading, languages, scope, onProgress, signal, options, recognizer);
    return { pages, stopped: signal?.aborted === true };
  } finally {
    void reading.free();
  }
}

/** What was read written into `bytes`, the file it was read from or, its pages moved (`movedTo`), that file as it is now. */
export async function writeRead(
  client: Pick<CoreClient, 'callStatic'>,
  bytes: ArrayBuffer,
  password: string | undefined,
  { pages, stopped }: PagesRead,
  keepOnStop = false,
): Promise<RecognizedFile> {
  const read = pages.filter((page) => page.words.length > 0);
  const confidence = read.length ? read.reduce((sum, page) => sum + page.confidence, 0) / read.length : 0;
  const unread = pages.filter((page) => page.words.length === 0 && !page.ownText).map((page) => page.index);
  const unclear = read.filter((page) => page.unclear).map((page) => page.index);
  const tried = read.length + unread.length;
  const nothing = { bytes, pages: 0, words: 0, skipped: 0, images: 0, imagesKept: 0, confidence, tried, unread, unclear: [] as number[], stopped };
  // A stop used to throw away the pages already read and then say no page
  // needed reading (First Five, Rami): "Stop after this page" keeps them.
  if (read.length === 0 || (stopped && !keepOnStop)) return nothing;
  // `writeTextLayer` hands the core a copy: the file as it was is the answer when nothing was written.
  const written = await writeTextLayer(client, bytes, password, read);
  return { ...written.report, bytes: written.bytes ?? bytes, confidence, tried, unread, unclear, stopped };
}

/**
 * The pages read from `before`, where they are in `now`, the same document
 * after what the person did while it was read. A page deleted meanwhile is
 * left out; one that shows something else by now (turned, edited, blacked
 * out) is too, and is in `changed`: its old words do not lie on it any more.
 */
export async function movedTo(
  client: Pick<CoreClient, 'callStatic'>,
  before: ArrayBuffer,
  now: ArrayBuffer,
  password: string | undefined,
  read: PagesRead,
): Promise<{ read: PagesRead; changed: number[] }> {
  const { result } = await client.callStatic<{ found: [number, number][]; changed: number[] }>(
    'ocr.find_pages',
    { password: password ?? null, pages: read.pages.map((page) => page.index) },
    [before.slice(0), now.slice(0)],
  );
  const place = new Map(result.found);
  const pages = read.pages.flatMap((page) => {
    const index = place.get(page.index);
    return index === undefined ? [] : [{ ...page, index }];
  });
  return { read: { ...read, pages }, changed: result.changed };
}

/**
 * Scan & OCR on a file's bytes: its pages read with Tesseract — cleaned up
 * first as `options` say — and what was read written in by the core as an
 * invisible text layer (`ocr.add_text_layer`). The open document's
 * `recognizeText`, Create PDF's pictures and the batch's OCR step all come
 * here; a batch hands its running `recognizer` over.
 */
export async function recognizeFile(
  client: Pick<CoreClient, 'open' | 'callStatic'>,
  bytes: ArrayBuffer,
  password: string | undefined,
  languages: readonly OcrLanguage[],
  scope: OcrScope,
  onProgress: (progress: OcrProgress) => void,
  signal?: AbortSignal,
  options: ReadOptions = PLAIN_READING,
  recognizer?: Recognizer,
): Promise<RecognizedFile> {
  const read = await readScans(client, bytes, password, languages, scope, onProgress, signal, options, recognizer);
  return writeRead(client, bytes, password, read, options.keepOnStop);
}
