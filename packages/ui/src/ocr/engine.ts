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
  numbersOnly,
  readingOrder,
  sampleLines,
  saysAnything,
  scaleBoxes,
  sheetChunks,
  sheetLine,
  standsOnEnd,
  sureness,
  toPage,
  toPgm,
  turnedBack,
  unreadLines,
  withoutInner,
} from './lines';
import type { Box, GreyLine, LineWord, Placement, Turn } from './lines';
import type { DetectAnswer, DetectJob, DigitJob } from './detect.worker';
import { CODE_LETTERS, NUMBER_SIGNS, closer, codeCells, numberCells, settleAnswers, settleCodes, settleLengths, settleNumbers, settleStrays, strayCells } from './codes';
import { edgedNumbers, loneDashes } from './edges';
import { piecesIn, rangesInOrder, withSigns } from './signs';
import { looseCells, measuredCells, measuredWords, numbersAlone, printedUnits, settleMeasured, withUnits } from './units';
import type { Measured } from './units';
import { arabicLengths, asPrinted, numbersToSee, unreadLengths, withArabicLengths, withArabicUnits } from './arabicUnits';
import type { SeenNumber } from './arabicUnits';
import { DIGIT_EDGE, DIGIT_HEIGHT, DIGIT_SURE, digitLine, settleAlone, settleLetters, settleRivals, surest, withNumbers, withoutEchoes } from './digits';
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

/** What the network is shown where nothing could be cut out. */
const NOTHING: GreyLine = { width: DIGIT_HEIGHT, height: DIGIT_HEIGHT, data: new Uint8Array(DIGIT_HEIGHT * DIGIT_HEIGHT).fill(255) };

/** Less sure than this of a number it first saw only a part of, and the person is told. */
const LEAST_SURE = 0.9;

/** How many lines are looked at for numbers in one job: a page's lines never add up to a job that times out. */
const NUMBER_LINES = 50;

/**
 * The page's words with its Arabic-Indic numbers read by the network made for
 * them (`digits.ts`): each line looked at as it is and with its contrast
 * stretched, and the surer of the two taken. When the network cannot run,
 * the words as they were.
 */
async function readNumbers(grey: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][], readUnits: (units: readonly Box[]) => Promise<LineWord[][][]>): Promise<{ byLine: LineWord[][]; unclear: number }> {
  let said = [...byLine];
  let unsure: LineWord[] = [];
  let rivals: LineWord[] = [];
  const seen: SeenNumber[] = [];
  const found: { run: DigitRun; line: { number: number; box: Box; scale: number } }[] = [];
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
      const all = surest(answer.runs[2 * k] ?? [], answer.runs[2 * k + 1] ?? []);
      const onPage = (x: number) => box[0] + (x - DIGIT_EDGE) / scale;
      seen.push(...all.map((run) => ({ line: number, x0: onPage(run.x0), x1: onPage(run.x1), text: run.text, joined: run.joined === true, sure: run.sure })));
      found.push(...all.map((run) => ({ run, line: { number, box, scale } })));
    });
  }
  /** What the network says of each number of `cells`, standing alone. */
  const readAlone = async (cells: readonly Measured[]): Promise<DigitRun[][]> => {
    const cleared = numbersAlone(grey, cells);
    const looks = cleared.boxes.flatMap((box) => [false, true].map((strong) => digitLine(cleared.page, box, strong)?.line ?? NOTHING));
    const runs: DigitRun[][] = [];
    for (let from = 0; from < looks.length; from += 2 * NUMBER_LINES) {
      const answer = await ask<Omit<DigitJob, 'id'>>(lines, { model: absolute('ocr/digits.onnx'), lines: looks.slice(from, from + 2 * NUMBER_LINES).map(({ width, data }) => ({ width, data })) }, []);
      if (!answer.ok || !('runs' in answer)) return [];
      runs.push(...answer.runs);
    }
    return cells.map((_, k) => surest(runs[2 * k] ?? [], runs[2 * k + 1] ?? []));
  };
  let missed = 0;
  const again = numbersToSee(grey, boxes, said, seen);
  const looked = again.length > 0 ? await readAlone(again.map(({ cell }) => cell)) : [];
  again.forEach(({ at, cell, short }, k) => {
    const [seen, more] = looked[k] ?? [];
    const { run, open } = (seen && !more && !seen.joined && asPrinted(seen, cell.signs ?? [])) || { run: null, open: false };
    const better = run !== null && (short ? run.sure >= DIGIT_SURE : run.sure > found[at]!.run.sure);
    if (better ? open || (short && run.sure < LEAST_SURE) : short) missed += 1;
    if (better) {
      const { box, scale } = found[at]!.line;
      const onLine = (x: number) => (x - box[0]) * scale + DIGIT_EDGE;
      found[at]!.run = { text: run.text, sure: run.sure, x0: onLine(cell.ink[0]), x1: onLine(cell.ink[2]) };
    }
  });
  byLine.forEach((_, number) => {
    const own = found.filter(({ line, run }) => line.number === number && !run.joined);
    if (own.length > 0) said[number] = withNumbers(said[number]!, own.map(({ run }) => run), own[0]!.line, unsure, rivals);
  });
  // «١٤٥م»: the unit and the number, each read alone (`arabicUnits.ts`).
  const lengths = arabicLengths(grey, boxes, said, seen);
  const named = lengths.length > 0 ? withArabicUnits(lengths, await readUnits(lengths.map(({ rest }) => rest))) : [];
  if (named.length > 0) {
    const settled = withArabicLengths(said, named, await readAlone(named));
    const left = (word: LineWord) => !settled.taken[word.line]!.some((box) => word.box[0] < box[2] && word.box[2] > box[0]);
    [said, unsure, rivals, missed] = [settled.byLine, unsure.filter(left), rivals.filter(left), missed + settled.unclear];
  }
  const alone = settleAlone(said, unsure);
  const letters = settleLetters(settleRivals(alone.byLine, rivals));
  const settled = { byLine: letters.byLine, unclear: alone.unclear + letters.unclear + missed + unreadLengths(letters.byLine) };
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
    let held = '';
    return {
      /** `letters`: the only characters it may read; all of them when left out. */
      async read(image: HTMLCanvasElement | Uint8Array, next: PSM, letters = ''): Promise<TessPage> {
        if (mode !== next || held !== letters) {
          await worker.setParameters({ tessedit_pageseg_mode: next, tessedit_char_whitelist: letters });
          mode = next;
          held = letters;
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
   * their `line` the index into the returned placements. `print`: the page is
   * known to have print on it.
   */
  const readSheets = async (reader: Awaited<ReturnType<typeof tesseract>>, grey: GreyLine, boxes: readonly Box[], strengthen: boolean, print: boolean) => {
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
        const clear = clearAgain(lost.map((_, k) => block.filter((word) => word.line === k)), words, print);
        lost.forEach(({ id }, k) => words.push(...clear[k]!.map((word) => ({ ...word, line: id }))));
      }
      placed.push(...placements);
    }
    return { words, placed };
  };
  /** The lines read, in English too where the first reading does not bear out Arabic; `null` when no line could be cut. */
  const readByLines = async (grey: GreyLine, boxes: readonly Box[], strengthen = false, print = false): Promise<LineWord[] | null> => {
    const first = await readSheets(primary, grey, boxes, strengthen, print);
    if (first.placed.length === 0) return null;
    if (others.length === 0) return first.words;
    const byLine: LineWord[][] = first.placed.map(() => []);
    for (const word of first.words) byLine[word.line]?.push(word);
    const asked = byLine.flatMap((line, k) => (asksEnglish(line) ? [k] : []));
    if (asked.length === 0) return first.words;
    const reader = await (english ??= tesseract(['eng']));
    const again = await readSheets(reader, grey, asked.map((k) => first.placed[k]!.box), strengthen, print || saysAnything(first.words));
    const read = again.words.flatMap((word) => (asked[word.line] === undefined ? [] : [{ ...word, line: asked[word.line]! }]));
    const merged = mergeEnglish(first.words, withEnglish ? read : numbersOnly(read));
    return merged;
  };
  /**
   * `cells` of the page read again as nothing but `letters`, three times: cut as they were, a little closer and a little wider. What one cut
   * makes something else of, another mostly reads.
   */
  const readHeld = async (grey: GreyLine, boxes: readonly Box[], cells: readonly number[], letters: string, by = english): Promise<LineWord[][][]> => {
    const reader = await (by ?? (others.length === 0 ? primary : (english ??= tesseract(['eng']))));
    const again: LineWord[][][] = [];
    for (const cut of [(box: Box) => box, closer, looser]) {
      const cuts = cells.map((k) => cut(boxes[k]!));
      const read: LineWord[][] = cells.map(() => []);
      for (const chunk of sheetChunks(cuts)) {
        const { sheet, placements } = buildSheet(grey, cuts.slice(chunk.start, chunk.start + chunk.count));
        // A closer cut may leave nothing: then no line of the sheet can be told, and none is taken.
        if (placements.length !== chunk.count) continue;
        for (const word of sheetWords(await reader.read(toPgm(sheet), PSM.SINGLE_BLOCK, letters), placements, placements.map((_, k) => chunk.start + k))) read[word.line]?.push(word);
      }
      again.push(read);
    }
    return again;
  };
  /** The codes and the unsure numbers in the page's cells, each read as nothing but that (`codes.ts`). */
  const readCells = async (grey: GreyLine, boxes: readonly Box[], byLine: readonly LineWord[][]): Promise<{ byLine: readonly LineWord[][]; unclear: number }> => {
    const answered = settleAnswers(byLine);
    const codes = codeCells(answered.byLine);
    const coded = codes.length > 0 ? settleCodes(grey, answered.byLine, codes, await readHeld(grey, boxes, codes, CODE_LETTERS)) : { byLine: answered.byLine, unclear: 0 };
    const strays = strayCells(coded.byLine);
    const spelled = strays.length > 0 ? settleStrays(coded.byLine, strays, await readHeld(grey, boxes, strays, '')) : { byLine: coded.byLine, unclear: 0 };
    const named = printedUnits(grey, boxes, spelled.byLine);
    const lengths = settleLengths(named.byLine);
    const columns = measuredCells(grey, boxes, lengths.byLine);
    const loose = languages.includes('ara') ? looseCells(grey, boxes, lengths.byLine, columns) : [];
    const whole = loose.length > 0 ? withUnits(loose, await readHeld(grey, loose.map(({ rest }) => rest), loose.map((_, k) => k), '', Promise.resolve(primary))) : [];
    const beside = [...columns, ...whole, ...measuredWords(grey, boxes, lengths.byLine), ...edgedNumbers(grey, boxes, lengths.byLine)];
    const powers = beside.flatMap(({ power }) => (power ? [power] : []));
    const small = powers.length > 0 ? (await readHeld(grey, powers, powers.map((_, k) => k), '23')).flatMap((reading) => reading.flatMap((words) => words.map(({ text }) => text))) : [];
    const cleared = beside.length > 0 ? numbersAlone(grey, beside) : null;
    const alone = cleared ? settleMeasured(grey, lengths.byLine, beside, await readHeld(cleared.page, cleared.boxes, beside.map((_, k) => k), NUMBER_SIGNS), small) : null;
    const measured = alone ? settleLengths(alone.byLine) : lengths;
    // Once more: a unit is looked at where the digits beside it are all there.
    const printed = printedUnits(grey, boxes, measured.byLine);
    const unclear = answered.unclear + coded.unclear + spelled.unclear + named.changed + printed.changed + printed.unclear + (loose.length - whole.length) + measured.unclear + (alone?.unclear ?? 0);
    const numbers = numberCells(printed.byLine, (word, k) => withSigns(grey, word, boxes[k]).unclear, (word) => piecesIn(grey, word));
    if (numbers.length === 0) return { byLine: printed.byLine, unclear };
    let settled = settleNumbers(printed.byLine, numbers, await readHeld(grey, boxes, numbers, NUMBER_SIGNS));
    // The English model makes «aM» of a 911 in some faces, and then has nothing to say: the other one is asked.
    if (settled.open.length > 0 && others.length > 0)
      settled = settleNumbers(settled.byLine, settled.open, await readHeld(grey, boxes, settled.open, NUMBER_SIGNS, Promise.resolve(primary)));
    return { byLine: settled.byLine, unclear: unclear + settled.open.length };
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
      const boxes = withoutInner(found).filter((box) => cutOf(grey, box) !== null);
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
      // Alone, or cut another way, a line is read that was not among the rest.
      const byLine: LineWord[][] = boxes.map(() => []);
      for (const word of words) byLine[word.line]?.push(word);
      const print = saysAnything(words);
      for (const cut of [(box: Box) => box, looser, closer]) {
        // Cut closer only where nothing was read at all: a «لا» alone in its cell, mostly.
        const unsure = byLine.flatMap((line, k) => ((cut === closer ? line.length === 0 : sureness(line) < UNSURE_LINE || maybeEleven(line)) ? [k] : []));
        if (unsure.length === 0) continue;
        const again = (await readByLines(grey, unsure.map((k) => cut(boxes[k]!)), true, print)) ?? [];
        let better = 0;
        for (const [n, k] of unsure.entries()) {
          const strong = again.filter((word) => word.line === n);
          if (!betterReading(strong, byLine[k]!)) continue;
          const [, top, , bottom] = cutOf(grey, boxes[k]!)!;
          byLine[k] = strong.map((word) => ({ ...word, line: k, box: [word.box[0], top, word.box[2], bottom] }));
          better += 1;
        }
        uiLog(`ocr: ${unsure.length} lines read again with stronger contrast${cut === looser ? ', cut wider' : cut === closer ? ', cut closer' : ''}; ${better} of them better`);
      }
      // The Arabic model does not know Arabic-Indic digits.
      const numbers = languages.includes('ara') ? await readNumbers(grey, boxes, byLine, (units) => readHeld(grey, units, units.map((_, k) => k), '', Promise.resolve(primary))) : { byLine, unclear: 0 };
      const codes = await readCells(grey, boxes, numbers.byLine);
      const checked = codes.byLine.map(withoutEchoes).flatMap((line, k) => rangesInOrder(line).map((word) => withSigns(grey, word, line.length === 1 ? boxes[k] : undefined)));
      words = checked.map(({ word }) => word);
      // Each before the words of its row: a reader joins a dash to what follows, and after them it was copied as -7 with the 7 of the next row.
      for (const { dash, line } of loneDashes(grey, boxes, codes.byLine)) words.splice(Math.max(0, words.findIndex((word) => word.line === line)), 0, dash);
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
      const unclear = Math.max(numbers.unclear, unreadLines(boxes, numbers.byLine)) + codes.unclear + checked.filter(({ unclear: off }) => off).length;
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
