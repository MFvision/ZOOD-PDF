import { linePieces } from '../ai/extras/formFill';
import type { SpannedLine } from '../ai/extras/formFill';
import { lent } from '../core/client';
import type { CoreClient, RemoteDocument } from '../core/client';
import { loadEditFont } from '../edit/editFont';
import { startRecognizer } from '../ocr/engine';
import type { OcrLanguage, Recognizer } from '../ocr/engine';
import { PLAIN_READING, readPagesWith, scanOf } from '../ocr/run';
import type { OcrPageWords, ReadOptions } from '../ocr/run';
import type { Box } from '../ocr/lines';
import { chosenNames, understood } from './blankNames';
import { turnedBack } from './blankOffers';
import type { PageWord } from './blankOffers';
import { toCreate } from './formTypes';
import type { DetectedPage, Proposal } from './formTypes';

/**
 * The places to write in on a file with no fields, for Fill & sign: found by
 * the engine in what each page draws, or in the picture a scanned page is
 * (`forms.detect`), and named after the words beside them — read with OCR,
 * on this device, where the page has none of its own.
 */

/** Pages looked at in one go; a longer file is a book, not a form. */
const MAX_PAGES = 50;
/** Scanned pages whose words are read: each takes some seconds. */
const MAX_READ = 20;

/** Even paper, then ink or none: what a scan's small words are read best in. */
const BLACK_AND_WHITE: ReadOptions = { cleanup: { background: true, contrast: true, binarize: true, despeckle: true, borders: false }, replaceImage: false };

/**
 * How a scanned page is read, one way after another until every label is
 * understood (`blankNames.ts`). A label is a word or two beside a line, and
 * no one way reads them all: on the made-up scans the page in black and white
 * read 66 of 125 labels and the page as it is 48, each with some the other
 * had wrong; and English beside Arabic is lost to the Arabic model unless it
 * is read by the English one alone.
 */
const WAYS: readonly { languages: readonly OcrLanguage[]; options: ReadOptions }[] = [
  { languages: ['ara', 'eng'], options: BLACK_AND_WHITE },
  { languages: ['ara', 'eng'], options: PLAIN_READING },
  { languages: ['eng'], options: BLACK_AND_WHITE },
];

/** More than a slant: the page was read on its side or upside down. */
const liesTurned = (angle: number) => Math.abs(angle) > 45;

export interface FoundBlanks {
  places: Proposal[];
  /** Each page's words, turned as the page is, once for each time it was read: what says whose a place is. */
  words: ReadonlyMap<number, readonly (readonly PageWord[])[]>;
  /** How many pages were looked at, when not all of them. */
  only: number | null;
  /** Scanned pages that lie on their side or upside down: what is written there would stand the other way to the form, so they are turned first. */
  turned: number[];
}

export type BlanksProgress = { kind: 'looking' } | { kind: 'reading'; page: number; of: number; places: Proposal[] };

/**
 * Looks through the file. A stop (`signal`) throws `E_STOPPED`: what was
 * found by then is of no use without its words.
 */
export async function findBlanks(
  client: CoreClient,
  bytes: ArrayBuffer,
  password: string | undefined,
  { onProgress, signal }: { onProgress: (progress: BlanksProgress) => void; signal: AbortSignal },
): Promise<FoundBlanks> {
  const doc = await client.open(lent(client, bytes), password);
  const recognizers = new Map<string, Recognizer>();
  try {
    const going = () => {
      if (signal.aborted) throw new Error('E_STOPPED: another file, or another tool');
    };
    const count = Math.min(doc.pageCount, MAX_PAGES);
    const pages: DetectedPage[] = [];
    const taken = (but: number) => pages.filter((page) => page.index !== but).flatMap((page) => page.fields.map((field) => field.name));
    const detect = async (index: number, words?: Omit<OcrPageWords, 'confidence' | 'image'>) => {
      const { result } = await doc.call<{ pages: DetectedPage[] }>('forms.detect', { pages: [index], taken: taken(index), ...(words ? { words: [words] } : {}) });
      going();
      return result.pages[0];
    };
    for (let index = 0; index < count; index += 1) {
      const page = await detect(index);
      if (page) pages.push(page);
    }

    const words = new Map<number, PageWord[][]>();
    const turned: number[] = [];
    const read = async (index: number, own: Box[], { languages, options }: (typeof WAYS)[number]) => {
      const key = languages.join('+');
      const recognizer = recognizers.get(key) ?? (await startRecognizer(languages));
      recognizers.set(key, recognizer);
      going();
      const [page] = await readPagesWith(doc, { languages, scope: 'all', pages: [{ index, own }], signal, recognizer, options });
      going();
      return page;
    };
    // A scanning app's stamp is all the text some scans have: those are read too (`scanOf`).
    const scans: { page: DetectedPage; own: Box[] }[] = [];
    for (const page of pages) {
      if (page.fields.length === 0 || !page.picture || scans.length >= MAX_READ) continue;
      const scan = page.picture.words === 'none' ? { own: [] } : await scanOf(doc, page.index);
      going();
      if (scan) scans.push({ page, own: scan.own });
    }
    for (const [k, { page, own }] of scans.entries()) {
      onProgress({ kind: 'reading', page: k + 1, of: scans.length, places: placesOf(pages) });
      const readings: DetectedPage[] = [];
      const seen: PageWord[][] = [];
      for (const way of WAYS) {
        const answer = await read(page.index, own, way);
        if (!answer || answer.words.length === 0) continue;
        if (liesTurned(answer.angle)) {
          turned.push(page.index);
          break;
        }
        const named = await detect(page.index, { index: answer.index, angle: answer.angle, words: answer.words });
        if (named) readings.push(named);
        seen.push(turnedBack(answer.words, answer.angle, page));
        if (named && understood(named.fields)) break;
      }
      if (turned.includes(page.index)) {
        pages[pages.indexOf(page)] = { ...page, fields: [] };
        continue;
      }
      if (seen.length === 0) continue;
      pages[pages.indexOf(page)] = { ...page, fields: chosenNames(page.fields, readings.map((reading) => reading.fields), taken(page.index)) };
      words.set(page.index, seen);
    }
    for (const page of pages) {
      if (page.fields.length > 0 && !words.has(page.index)) words.set(page.index, [await wordsDrawn(doc, page)]);
      going();
    }
    // Nothing found on a scan: it may be that it lies on its side, where a line to write on stands upright.
    const first = pages.find((page) => page.picture?.words === 'none');
    if (first && turned.length === 0 && pages.every((page) => page.fields.length === 0)) {
      const answer = await read(first.index, [], WAYS[1]!);
      if (answer && liesTurned(answer.angle)) turned.push(first.index);
    }
    return { places: placesOf(pages), words, only: count < doc.pageCount ? count : null, turned };
  } finally {
    for (const recognizer of recognizers.values()) await recognizer.stop();
    void doc.free();
  }
}

/** The words a page has as text, cut at the places standing in its lines. */
async function wordsDrawn(doc: RemoteDocument, page: DetectedPage): Promise<PageWord[]> {
  const { result } = await doc.call<{ lines: SpannedLine[] }>('view.lines', { page: page.index });
  return linePieces(
    result.lines,
    page.fields.map((field) => field.rect),
  ).map((line) => ({ text: line.text, bbox: [line.x, line.y, line.x + line.width, line.y + line.height] }));
}

/** The places as the panel and the page show them. Where one signs is left to the signature itself. */
function placesOf(pages: readonly DetectedPage[]): Proposal[] {
  return pages.flatMap((page) => page.fields.filter((field) => field.kind !== 'signature').map((field, at) => ({ ...field, id: `b${page.index}-${at}`, page: page.index })));
}

/**
 * The file with a real field at each place, `values` (by the place's id)
 * written in them. One file is made of both, so that one Undo takes both
 * back. `bytes` are left as they are.
 */
export async function withFields(
  client: CoreClient,
  bytes: ArrayBuffer,
  password: string | undefined,
  places: readonly Proposal[],
  values: ReadonlyMap<string, string>,
): Promise<ArrayBuffer> {
  const { result, blobs } = await client.callStatic<{ created: string[] }>('forms.create', { password: password ?? null, fields: toCreate(places) }, [lent(client, bytes)]);
  const made = blobs[0];
  if (!made || result.created.length !== places.length) throw new Error('E_EDIT: the fields were not made');
  const filled = places.flatMap((place, at) => (values.get(place.id) ? [{ name: result.created[at]!, value: values.get(place.id)! }] : []));
  if (filled.length === 0) return made;
  const font = await loadEditFont('amiri');
  const { blobs: out } = await client.callStatic('forms.fill', { password: password ?? null, values: filled }, [made, font.slice().buffer]);
  if (!out[0]) throw new Error('E_EDIT: the values were not written');
  return out[0];
}

/** What a file is known by here: the same bytes put back by Undo are the same file, already looked through. */
export async function fingerprint(bytes: ArrayBuffer): Promise<string> {
  // Not there on a page served without HTTPS: such a file is simply looked through again.
  if (!globalThis.crypto?.subtle) return `once-${Math.random()}`;
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
