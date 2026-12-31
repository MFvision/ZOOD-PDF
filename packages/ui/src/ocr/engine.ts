import { createWorker, OEM, PSM } from 'tesseract.js';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import coreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import coreSimdUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import { uiLog } from '../core/host-tauri';
import {
  PAGE_MAX_LINES,
  UPRIGHT,
  asksEnglish,
  betterReading,
  betterTurned,
  buildSheet,
  clearAgain,
  cutOf,
  detectSize,
  looser,
  maybeEleven,
  mergeEnglish,
  missesDigit,
  numbersOnly,
  readingOrder,
  sampleLines,
  scaleBoxes,
  sheetChunks,
  sheetLine,
  standsOnEnd,
  sureness,
  toPage,
  toPgm,
  turnedBack,
  unreadLines,
  withPoint,
} from './lines';
import type { Box, GreyLine, LineWord, Placement, Turn } from './lines';
import type { DetectAnswer, DetectJob, DigitJob } from './detect.worker';
import { digitLine, settleAlone, surest, withNumbers } from './digits';
import type { DigitRun } from './digits';

/**
 * Tesseract (Apache-2.0) in a worker, with everything it needs served from
 * Warraq's own origin: the worker script and the WebAssembly core are bundled
 * assets, and the language models (Google's tessdata "best int", Apache-2.0)
 * are emitted as `ocr/<code>.traineddata.gz` by `vite/ocrModels.ts`. Out of
 * the box tesseract.js fetches all three from jsDelivr; here nothing leaves
 * the device.
 */

export type OcrLanguage = 'ara' | 'eng' | 'fas' | 'urd';

export const OCR_LANGUAGES: readonly OcrLanguage[] = ['ara', 'eng', 'fas', 'urd'];


/** A word as read: its text and its box in the image's pixels. */
export interface ReadWord {
  text: string;
  /** `[x0, y0, x1, y1]`, pixels from the image's top-left corner. */
  bbox: [number, number, number, number];
  confidence: number;
}

/** WebAssembly SIMD, which the faster core needs (Chrome, Safari 16.4 and later). */
export function hasWasmSimd(): boolean {
  try {
    // The smallest module using a SIMD instruction (as wasm-feature-detect checks).
    return WebAssembly.validate(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]),
    );
  } catch {
    return false;
  }
}

const absolute = (url: string) => new URL(url, globalThis.location?.href ?? '/').href;

export interface Recognizer {
  read(image: HTMLCanvasElement): Promise<ReadWord[]>;
  /**
   * `read` that also looks which way up the page lies. A page upside down or
   * on its side comes back with how far it is `turn`ed and no words: turn it
   * upright and read it again, `upright`. `unclear`: how many numbers
   * and lines were seen and not read, or not surely enough to be among the words.
   */
  readAnyWay?(image: HTMLCanvasElement, upright?: boolean): Promise<{ words: ReadWord[]; turn: Turn; unclear?: number }>;
  stop(): Promise<void>;
}

/** Tesseract's page as `read` hands it back: blocks of paragraphs of lines of words. */
interface TessPage {
  blocks?: { paragraphs: { lines: { words: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] | null;
}

/** The words of a Tesseract page, line by line, a space after every word but a line's last. */
function wordsOf(data: TessPage, place: (bbox: Box) => Box | null): ReadWord[] {
  const words: ReadWord[] = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        const read = line.words.filter((word) => word.text.trim().length > 0);
        read.forEach((word, k) => {
          const { x0, y0, x1, y1 } = word.bbox;
          const box = place([x0, y0, x1, y1]);
          if (!box) return;
          // Readers find word breaks by the spaces in the text, not the gaps on the page.
          const text = k < read.length - 1 ? `${word.text.trim()} ` : word.text.trim();
          words.push({ text, bbox: box, confidence: word.confidence });
        });
      }
    }
  }
  return words;
}

/**
 * The line finder (`detect.worker.ts`), started once and shared: a worker of
 * its own, the model loaded on first use. `null` where it cannot run (no
 * WebAssembly SIMD, no workers): Tesseract then finds the lines itself.
 */
let finder: { worker: Worker; next: number; waiting: Map<number, (answer: DetectAnswer) => void> } | null = null;
let finderBroken = false;

function lineFinder(): typeof finder {
  if (finder || finderBroken) return finder;
  if (typeof Worker === 'undefined' || !hasWasmSimd()) {
    finderBroken = true;
    return null;
  }
  try {
    const worker = new Worker(new URL('./detect.worker.ts', import.meta.url), { type: 'module', name: 'zood-ocr-lines' });
    const waiting = new Map<number, (answer: DetectAnswer) => void>();
    worker.onmessage = (event: MessageEvent<DetectAnswer>) => {
      waiting.get(event.data.id)?.(event.data);
      waiting.delete(event.data.id);
    };
    worker.onerror = () => {
      for (const done of waiting.values()) done({ id: -1, ok: false, message: 'E_OCR_LINES: the line finder stopped' });
      waiting.clear();
      finder = null;
    };
    finder = { worker, next: 1, waiting };
  } catch {
    finderBroken = true;
  }
  return finder;
}

/** How long a page's line finding may take before the page is read the old way. */
const FIND_TIMEOUT_MS = 60_000;

/** One job for the line finder's worker, and its answer: a failure when it takes too long. */
function ask<Job extends Omit<DetectJob, 'id'> | Omit<DigitJob, 'id'>>(lines: NonNullable<typeof finder>, job: Job, move: Transferable[]): Promise<DetectAnswer> {
  const id = lines.next++;
  return new Promise<DetectAnswer>((resolve) => {
    const timer = setTimeout(() => {
      lines.waiting.delete(id);
      // A finder that hung once would cost every later page the same wait: it is off until the app restarts.
      finderBroken = true;
      finder = null;
      lines.worker.terminate();
      for (const done of lines.waiting.values()) done({ id: -1, ok: false, message: 'E_OCR_LINES: the line finder stopped' });
      lines.waiting.clear();
      resolve({ id, ok: false, message: 'E_OCR_LINES: timed out' });
    }, FIND_TIMEOUT_MS);
    lines.waiting.set(id, (done) => {
      clearTimeout(timer);
      resolve(done);
    });
    lines.worker.postMessage({ ...job, id }, move);
  });
}

/** How many lines are looked at for numbers in one job: a page's lines never add up to a job that times out. */
const NUMBER_LINES = 50;

/**
 * The page's words with its Arabic-Indic numbers read by the network made for
 * them (`digits.ts`): each line looked at as it is and with its contrast
 * stretched, and the surer of the two taken. When the network cannot run,
 * the words as they were.
 */
async function readNumbers(grey: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Promise<{ byLine: LineWord[][]; unclear: number }> {
  const said = [...byLine];
  const unsure: LineWord[] = [];
  const lines = lineFinder();
  if (!lines) return { byLine: said, unclear: 0 };
  const started = Date.now();
  for (let from = 0; from < boxes.length; from += NUMBER_LINES) {
    const cuts = boxes.slice(from, from + NUMBER_LINES).flatMap((box, k) => {
      const [plain, strong] = [digitLine(grey, box, false), digitLine(grey, box, true)];
      return plain && strong ? [{ plain, strong, number: from + k }] : [];
    });
    if (cuts.length === 0) continue;
    const sent = cuts.flatMap(({ plain, strong }) => [plain, strong]).map(({ line }) => ({ width: line.width, data: line.data }));
    const answer = await ask<Omit<DigitJob, 'id'>>(lines, { model: absolute('ocr/digits.onnx'), lines: sent }, []);
    if (!answer.ok || !('runs' in answer)) {
      uiLog(`ocr: numbers not read (${answer.ok ? 'no answer' : answer.message}); the first reading stands`);
      return settleAlone(said, unsure);
    }
    cuts.forEach(({ plain: { box, scale }, number }, k) => {
      const runs = surest(answer.runs[2 * k] ?? [], answer.runs[2 * k + 1] ?? []);
      traceRuns(number, said[number]!, answer.runs[2 * k] ?? [], answer.runs[2 * k + 1] ?? []);
      said[number] = withNumbers(said[number]!, runs, { number, box, scale }, unsure);
    });
  }
  const settled = settleAlone(said, unsure);
  uiLog(`ocr: numbers looked for on ${boxes.length} lines in ${Date.now() - started} ms; ${settled.unclear} unclear`);
  return settled;
}

/** The boxes of the lines on `image`, in its pixels, in reading order; `null` when they could not be found. */
async function findLines(image: HTMLCanvasElement, rightToLeft: boolean): Promise<Box[] | null> {
  const lines = lineFinder();
  if (!lines) return null;
  const size = detectSize(image.width, image.height);
  const small = document.createElement('canvas');
  small.width = size.width;
  small.height = size.height;
  try {
    const context = small.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, size.width, size.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, size.width, size.height);
    const rgba = context.getImageData(0, 0, size.width, size.height).data;
    const answer = await ask<Omit<DetectJob, 'id'>>(lines, { model: absolute('ocr/lines.onnx'), width: size.width, height: size.height, rgba }, [rgba.buffer]);
    if (!answer.ok || !('boxes' in answer)) {
      uiLog(`ocr: lines not found (${answer.ok ? 'no boxes' : answer.message}); Tesseract finds them`);
      return null;
    }
    return readingOrder(scaleBoxes(answer.boxes, image.width / size.width, image.height / size.height), rightToLeft);
  } finally {
    small.width = 0;
    small.height = 0;
  }
}

/** The canvas as grey, 0 black to 255 white, transparent as white. */
function greyOfCanvas(image: HTMLCanvasElement): GreyLine | null {
  const context = image.getContext('2d');
  if (!context) return null;
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const grey = new Uint8Array(image.width * image.height);
  for (let p = 0; p < grey.length; p += 1) {
    const a = data[p * 4 + 3]! / 255;
    const y = 0.299 * data[p * 4]! + 0.587 * data[p * 4 + 1]! + 0.114 * data[p * 4 + 2]!;
    grey[p] = Math.round(y * a + 255 * (1 - a));
  }
  return { width: image.width, height: image.height, data: grey };
}

/** A Tesseract worker for `languages`, its models from the app's own origin. */
async function tesseract(languages: readonly OcrLanguage[]) {
  const simd = hasWasmSimd();
  const started = Date.now();
  // Said in the desktop host's WARRAQ_DEBUG log (a no-op elsewhere): the
  // one way to see recognition start inside the macOS webview.
  uiLog(`ocr: starting Tesseract (${simd ? 'SIMD' : 'plain'} core) for ${languages.join('+')}`);
  try {
    const worker = await createWorker([...languages], OEM.LSTM_ONLY, {
      workerPath: absolute(workerUrl),
      corePath: absolute(simd ? coreSimdUrl : coreUrl),
      langPath: absolute('ocr'),
      gzip: true,
      // A worker made from its own URL, not a blob: copy, and no cache in the
      // browser's storage: nothing is kept after the run.
      workerBlobURL: false,
      cacheMethod: 'none',
    });
    uiLog(`ocr: Tesseract ready in ${Date.now() - started} ms`);
    let mode: PSM | null = null;
    return {
      async read(image: HTMLCanvasElement | Uint8Array, next: PSM): Promise<TessPage> {
        if (mode !== next) {
          await worker.setParameters({ tessedit_pageseg_mode: next });
          mode = next;
        }
        const { data } = await worker.recognize(image as unknown as Blob, {}, { blocks: true });
        return data as TessPage;
      },
      stop: () => worker.terminate(),
    };
  } catch (error) {
    uiLog(`ocr: Tesseract did not start: ${String((error as Error)?.message ?? error)}`);
    throw error;
  }
}

/** The words of a sheet Tesseract read, each with its line, boxes on the page. */
function sheetWords(data: TessPage, placements: readonly Placement[], lines: readonly number[]): LineWord[] {
  const out: LineWord[] = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        for (const word of line.words) {
          const text = word.text.trim();
          if (!text) continue;
          const bbox: Box = [word.bbox.x0, word.bbox.y0, word.bbox.x1, word.bbox.y1];
          const box = toPage(bbox, placements);
          const k = sheetLine(bbox);
          if (!box || lines[k] === undefined) continue;
          out.push({ text, box, confidence: word.confidence, line: lines[k]! });
        }
      }
    }
  }
  return out;
}

/** Below this mean confidence, a page read line by line is read whole too. */
const DOUBTFUL_PAGE = 60;

/**
 * Read less surely than this, a line is read again with stronger contrast,
 * and once more cut wider.
 * Not done to every line: one read well gains nothing by it, and clean pages
 * lost words (`models/README.md`, 2026-12-31).
 */
const UNSURE_LINE = 75;

/**
 * TEMPORARY (2026-12-31), until a run on an Apple-silicon Mac confirms that
 * its doubled invoice number came of two readings laid on each other (seen
 * here for 267 of 2304 cuts of the line, a few pixels apart): where a
 * number stands in an English word, both readings of its line and what was
 * kept go to the debug log — as shapes ("L" a Latin letter, "ع" an Arabic
 * one, "9" a digit), never the document's words. With `warraq.ocr.trace` set
 * in the browser's storage the console says them too.
 */
function traceNumbers(arabic: readonly LineWord[], english: readonly LineWord[], kept: readonly LineWord[]): void {
  const shape = (words: readonly LineWord[], line: number) =>
    words
      .filter((word) => word.line === line)
      .map((word) => `${word.text.replace(/\p{Script=Arabic}/gu, (c) => (/\p{N}/u.test(c) ? '9' : 'ع')).replace(/[A-Za-z]/g, 'L').replace(/\p{N}/gu, '9')}·${Math.round(word.confidence)}@${Math.round(word.box[0])}-${Math.round(word.box[2])}`)
      .join(' ');
  for (const line of new Set([...kept, ...english].filter((word) => /[A-Za-z]/.test(word.text) && /\d{4}/.test(word.text)).map((word) => word.line))) {
    const said = `ocr: number in English, line ${line}: arabic [${shape(arabic, line)}] english [${shape(english, line)}] kept [${shape(kept, line)}]`;
    uiLog(said);
    try {
      if (globalThis.localStorage?.getItem('warraq.ocr.trace')) console.info(said);
    } catch {
      // No storage here: the debug log has it.
    }
  }
}

/** Temporary, with `traceNumbers`: the Arabic numbers the network read, how sure it was and what stood there, only where the trace is switched on. */
function traceRuns(line: number, words: readonly LineWord[], plain: readonly DigitRun[], strong: readonly DigitRun[]): void {
  try {
    if (plain.length + strong.length === 0 || !globalThis.localStorage?.getItem('warraq.ocr.trace')) return;
    const say = (runs: readonly DigitRun[]) => runs.map((run) => `${run.text}·${run.sure.toFixed(2)}`).join(' ');
    console.info(`ocr: Arabic numbers, line ${line}: plain [${say(plain)}] strong [${say(strong)}] words [${words.map((w) => `${w.text}·${Math.round(w.confidence)}`).join(' ')}]`);
  } catch {
    // No storage here: nothing to trace.
  }
}

/** What a reading is worth: its words, each counted by how sure Tesseract was of it. */
function weight(words: readonly { confidence: number }[]): number {
  return words.reduce((sum, word) => sum + Math.max(0, word.confidence), 0);
}

/** Words with their spaces: one after every word but a line's last. */
function spaced(words: readonly LineWord[]): ReadWord[] {
  return words.map((word, k) => ({
    text: k < words.length - 1 && words[k + 1]!.line === word.line ? `${word.text} ` : word.text,
    bbox: word.box,
    confidence: word.confidence,
  }));
}

/**
 * Starts Tesseract with the models for `languages`, and the line finder.
 *
 * A page is read in two steps: its lines are found by PaddleOCR's detector
 * (`findLines`), cut out, each one's light evened out, and stacked on one
 * sheet (`lines.ts`); Tesseract reads the sheet and each word is put back
 * where it was on the page. Measured on 30 pages (phone photos, office
 * copies, clean scans, old print; `models/README.md`): phone photos went
 * from 37 % of their words to 87 %, office copies from 80 % to 88 %.
 * Where the finder cannot run or finds nothing, Tesseract reads the page as
 * it always has.
 *
 * English with Arabic is not read by one model of both: that let English win
 * on Arabic words. The page is read with the other languages first, then
 * every line that is not plainly Arabic is read again in English
 * (`asksEnglish`), and each line goes to the reading it bears out
 * (`mergeEnglish`). With English not ticked only its numbers are taken
 * (`numbersOnly`).
 */
export async function startRecognizer(languages: readonly OcrLanguage[]): Promise<Recognizer> {
  const others = languages.filter((code) => code !== 'eng');
  const withEnglish = languages.includes('eng') && others.length > 0;
  const primary = await tesseract(others.length > 0 ? others : ['eng']);
  let english: ReturnType<typeof tesseract> | null = null;
  let mixed: ReturnType<typeof tesseract> | null = null;
  const rightToLeft = others.length > 0;
  const readWhole = async (image: HTMLCanvasElement) => {
    // Without the line finder: the page as Tesseract always read it, with every language at once.
    const whole = withEnglish ? await (mixed ??= tesseract(languages)) : primary;
    return wordsOf(await whole.read(image, PSM.AUTO), (box) => box);
  };
  /**
   * `boxes` read off sheets of at most `SHEET_MAX_PIXELS` each: the words,
   * their `line` the index into the returned placements.
   */
  const readSheets = async (reader: Awaited<ReturnType<typeof tesseract>>, grey: GreyLine, boxes: readonly Box[], strengthen: boolean) => {
    const placed: Placement[] = [];
    const words: LineWord[] = [];
    for (const chunk of sheetChunks(boxes)) {
      const { sheet, placements } = buildSheet(grey, boxes.slice(chunk.start, chunk.start + chunk.count), strengthen);
      if (placements.length === 0) continue;
      const ids = placements.map((_, k) => placed.length + k);
      // One column of lines, each its own: Tesseract's own page layout is not asked for.
      words.push(...sheetWords(await reader.read(toPgm(sheet), PSM.SINGLE_COLUMN), placements, ids));
      // It lays the sheet out all the same, and drops lines it takes for no
      // text: of a table of short names and quantities it read 0 of 24 lines,
      // each clear (2026-12-31). Those are read again as one block of text,
      // where it drops none; dirt comes out as words there, so only a clear
      // line is kept.
      const seen = new Set(words.map((word) => word.line));
      const lost = placements.flatMap((placement, k) => (seen.has(ids[k]!) ? [] : [{ box: placement.box, id: ids[k]! }]));
      if (lost.length > 0) {
        const again = buildSheet(grey, lost.map(({ box }) => box), strengthen);
        const block = sheetWords(await reader.read(toPgm(again.sheet), PSM.SINGLE_BLOCK), again.placements, again.placements.map((_, k) => k));
        const clear = clearAgain(lost.map((_, k) => block.filter((word) => word.line === k)), words);
        lost.forEach(({ id }, k) => words.push(...clear[k]!.map((word) => ({ ...word, line: id }))));
      }
      placed.push(...placements);
    }
    return { words, placed };
  };
  /** The lines read, in English too where the first reading does not bear out Arabic; `null` when no line could be cut. */
  const readByLines = async (grey: GreyLine, boxes: readonly Box[], strengthen = false): Promise<LineWord[] | null> => {
    const first = await readSheets(primary, grey, boxes, strengthen);
    if (first.placed.length === 0) return null;
    if (others.length === 0) return first.words;
    const byLine: LineWord[][] = first.placed.map(() => []);
    for (const word of first.words) byLine[word.line]?.push(word);
    const asked = byLine.flatMap((line, k) => (asksEnglish(line) ? [k] : []));
    if (asked.length === 0) return first.words;
    const reader = await (english ??= tesseract(['eng']));
    const again = await readSheets(reader, grey, asked.map((k) => first.placed[k]!.box), strengthen);
    const read = again.words.flatMap((word) => (asked[word.line] === undefined ? [] : [{ ...word, line: asked[word.line]! }]));
    const merged = mergeEnglish(first.words, withEnglish ? read : numbersOnly(read));
    traceNumbers(first.words, read, merged);
    return merged;
  };
  /** How surely a few lines of the page read, their contrast strengthened, once it is turned upright from `turn`. */
  const surenessFrom = async (grey: GreyLine, boxes: readonly Box[], turn: Turn): Promise<number> => {
    const turned = turnedBack(grey, boxes, turn);
    return sureness((await readByLines(turned.page, sampleLines(turned.boxes), true)) ?? []);
  };
  const readPage = async (image: HTMLCanvasElement, anyWay: boolean): Promise<{ words: ReadWord[]; turn: Turn; unclear?: number }> => {
    const upright = async (words: Promise<ReadWord[]> | ReadWord[]) => ({ words: await words, turn: 0 as Turn });
    const found = await findLines(image, rightToLeft).catch(() => null);
    if (!found || found.length === 0) return upright(readWhole(image));
    if (found.length > PAGE_MAX_LINES) {
      uiLog(`ocr: ${found.length} lines found, too many to be text; read whole`);
      return upright(readWhole(image));
    }
    try {
      const grey = greyOfCanvas(image);
      if (!grey) return upright(readWhole(image));
      // Every box kept is cut out, so a word's line is its place in `boxes`.
      const boxes = found.filter((box) => cutOf(grey, box) !== null);
      if (anyWay && standsOnEnd(boxes)) {
        const [left, right, here] = [await surenessFrom(grey, boxes, 90), await surenessFrom(grey, boxes, 270), await surenessFrom(grey, boxes, 0)];
        const [turn, best, other]: [Turn, number, number] = left >= right ? [90, left, right] : [270, right, left];
        uiLog(`ocr: lines on end; ${Math.round(left)} % sure turned 90, ${Math.round(right)} % turned 270, ${Math.round(here)} % as it is`);
        if (betterTurned(Math.max(other, here), best)) return { words: [], turn };
      }
      let words = await readByLines(grey, boxes);
      if (!words) return upright(readWhole(image));
      uiLog(`ocr: read line by line (${boxes.length} lines)`);
      const sure = sureness(words);
      if (anyWay && sure < UPRIGHT) {
        const over = await surenessFrom(grey, boxes, 180);
        uiLog(`ocr: ${Math.round(sure)} % sure as it is, ${Math.round(over)} % upside down`);
        if (betterTurned(sure, over)) return { words: [], turn: 180 };
      }
      // Print too faint for Tesseract, a photo's, or a line it lost its way
      // in (a cut a pixel too tight is enough): read again with its contrast
      // strengthened, then cut wider too, and the surest reading of each kept.
      const byLine: LineWord[][] = boxes.map(() => []);
      for (const word of words) byLine[word.line]?.push(word);
      for (const wide of [false, true]) {
        const unsure = byLine.flatMap((line, k) => (sureness(line) < UNSURE_LINE || maybeEleven(line) ? [k] : []));
        if (unsure.length === 0) break;
        const again = (await readByLines(grey, unsure.map((k) => (wide ? looser(boxes[k]!) : boxes[k]!)), true)) ?? [];
        let better = 0;
        for (const [n, k] of unsure.entries()) {
          const strong = again.filter((word) => word.line === n);
          if (!betterReading(strong, byLine[k]!)) continue;
          const [, top, , bottom] = cutOf(grey, boxes[k]!)!;
          byLine[k] = strong.map((word) => ({ ...word, line: k, box: [word.box[0], top, word.box[2], bottom] }));
          better += 1;
        }
        uiLog(`ocr: ${unsure.length} lines read again with stronger contrast${wide ? ', cut wider' : ''}; ${better} of them better`);
      }
      // The Arabic model does not know Arabic-Indic digits.
      const numbers = languages.includes('ara') ? await readNumbers(grey, boxes, byLine) : { byLine, unclear: 0 };
      words = numbers.byLine.flat().map((word) => withPoint(grey, word));
      // A page the lines did not suit (its lines turned, say, where the
      // straightening could not measure it) reads with little confidence:
      // it is read the old way too, and the better reading kept.
      const mean = words.length ? words.reduce((sum, word) => sum + word.confidence, 0) / words.length : 0;
      if (mean < DOUBTFUL_PAGE) {
        const whole = await readWhole(image);
        if (weight(whole) > weight(words)) {
          uiLog(`ocr: the page read better whole (${Math.round(mean)} % sure line by line)`);
          return upright(whole);
        }
      }
      const unclear = Math.max(numbers.unclear, unreadLines(boxes, numbers.byLine)) + words.filter((word) => missesDigit(grey, word)).length;
      return { ...(await upright(spaced(words))), unclear };
    } catch (error) {
      // Whatever went wrong line by line, the page is still read the old way.
      uiLog(`ocr: reading line by line failed (${error instanceof Error ? error.message : String(error)}); read whole`);
      return upright(readWhole(image));
    }
  };
  return {
    read: async (image) => (await readPage(image, false)).words,
    readAnyWay: (image, upright = false) => readPage(image, !upright),
    async stop() {
      await primary.stop();
      if (english) await (await english).stop();
      if (mixed) await (await mixed).stop();
    },
  };
}
