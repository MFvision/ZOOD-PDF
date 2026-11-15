import { invokeHost } from '../core/host-tauri';
import { startRecognizer } from '../ocr/engine';
import type { Recognizer, ReadWord } from '../ocr/engine';

/**
 * The words of the window the person tapped in, for a model that reads
 * text only: the host's picture of it (`ask_window_png`), read by the same
 * Tesseract the Scan & OCR tool uses, in the island.
 *
 * The first reading is Scan & OCR's own: Arabic, with English only where
 * that reading doubted itself. On English it is sure of itself where it
 * should not be («Hi Mohammed,» came out as «1008106٠ Hi», the words of a
 * line from right to left), so a window with lines that hold little Arabic
 * is read a second time in English alone, and what that reading is surer of
 * takes the place of what the first made of it (`mergeReadings`). Arabic
 * words stay as the first reading had them.
 * The recognisers are kept between taps: starting one is the slow part.
 */

let recognizer: Promise<Recognizer> | null = null;
let english: Promise<Recognizer> | null = null;

function ready(): Promise<Recognizer> {
  recognizer ??= startRecognizer(['ara', 'eng']).catch((error: unknown) => {
    recognizer = null;
    throw error;
  });
  return recognizer;
}

/** The reader of English alone, started with the first window that needs it. */
function readyEnglish(): Promise<Recognizer> {
  english ??= startRecognizer(['eng']).catch((error: unknown) => {
    english = null;
    throw error;
  });
  return english;
}

/** Starts the recogniser ahead of the first tap's picture. */
export function warmUp(): void {
  void ready().catch(() => undefined);
}

/** One line of a window as it was read: its words in the order read, and where it lies. */
export interface ReadRow {
  top: number;
  bottom: number;
  words: ReadWord[];
}

/** A reading as rows: a new row where a word lies above or below the row so far by most of a line's height. */
export function rowsOf(words: readonly ReadWord[]): ReadRow[] {
  const rows: ReadRow[] = [];
  for (const word of words) {
    // A mark Tesseract was not sure of is not a word.
    if (word.confidence < 30 && word.text.trim().length < 3) continue;
    const row = rows.at(-1);
    const height = row ? Math.max(1, row.bottom - row.top) : 0;
    if (row && Math.abs(word.bbox[1] - row.top) <= height * 0.6) {
      row.words.push(word);
      row.bottom = Math.max(row.bottom, word.bbox[3]);
    } else {
      rows.push({ top: word.bbox[1], bottom: word.bbox[3], words: [word] });
    }
  }
  return rows;
}

// Arabic letters that make a word: two or more together. English taken for Arabic leaves one letter
// alone («أ») or letters among digits («0م»), which are not words.
const ARABIC = /[ء-ي]{2}/;
const marksOff = (text: string) => text.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
const hasArabic = (word: ReadWord) => ARABIC.test(marksOff(word.text));
/**
 * How sure Tesseract must be of a word. Measured on the work exam's window
 * pictures, both readings of each: Arabic read as Arabic is mostly above 85
 * and English taken for Arabic mostly under 80 (now and then to 92); English
 * read as English is 83 to 96 (two words of a toolbar 60 and 76), and Arabic
 * taken for English under 72.
 */
const SURE_ARABIC = 60;
const SURE_ENGLISH = 80;
const MAYBE_ENGLISH = 60;

/** Whether a row holds too little Arabic to be an Arabic line: under a third of what it says are Arabic words it is sure of. */
export function littleArabic(row: ReadRow): boolean {
  const all = row.words.filter((word) => /[\p{L}\p{N}]/u.test(word.text));
  return all.filter((word) => word.confidence >= SURE_ARABIC && hasArabic(word) && !/\d/.test(word.text)).length * 3 < all.length;
}

/** Whether two words lie on the same place of the window: each way, they share half of the smaller one. */
function samePlace(a: ReadWord, b: ReadWord): boolean {
  const shared = (from: number, to: number, otherFrom: number, otherTo: number) =>
    Math.min(to, otherTo) - Math.max(from, otherFrom) >= Math.min(to - from, otherTo - otherFrom) / 2;
  return shared(a.bbox[0], a.bbox[2], b.bbox[0], b.bbox[2]) && shared(a.bbox[1], a.bbox[3], b.bbox[1], b.bbox[3]);
}

/** Words as the rows they stand in, from the top, wherever each reading found them. */
function rowsByPlace(words: readonly ReadWord[]): ReadRow[] {
  return rowsOf([...words].sort((a, b) => a.bbox[1] - b.bbox[1]));
}

const says = (word: ReadWord) => /[\p{L}\p{N}]/u.test(word.text);

/** How a row leans: 1 when most of what it says is Arabic words, -1 when it holds none, 0 between the two. */
function leaning(row: ReadRow): -1 | 0 | 1 {
  const arabic = row.words.filter(hasArabic).length;
  if (arabic === 0) return -1;
  return arabic * 2 > row.words.filter(says).length ? 1 : 0;
}

/**
 * `words` in the order given, with each run of the other language's words
 * (and the marks between them) turned round where `turns` says so.
 */
function withRuns(words: readonly ReadWord[], other: (word: ReadWord) => boolean, turns: (run: readonly ReadWord[]) => boolean): ReadWord[] {
  const out: ReadWord[] = [];
  let run: ReadWord[] = [];
  // Marks after a run belong to it only when the run goes on after them.
  let marks: ReadWord[] = [];
  const close = () => {
    out.push(...(turns(run) ? run.reverse() : run), ...marks);
    run = [];
    marks = [];
  };
  for (const word of words) {
    if (other(word)) {
      run.push(...marks, word);
      marks = [];
    } else if (run.length > 0 && !says(word)) {
      marks.push(word);
    } else {
      close();
      out.push(word);
    }
  }
  close();
  return out;
}

/**
 * A row's words in the order they are read. An Arabic row goes from the
 * right, with the English words that follow one another in it from the left
 * («تم إرسال Sales Report 2026 إلى العميل»; numbers alone stay in the row's
 * order). An English row goes from the left, with the Arabic words that
 * follow one another in it from the right.
 * A row that is not mostly Arabic is still an Arabic one in a window of
 * Arabic lines, when half of it is Arabic or it starts at the right with an
 * Arabic word («من: Sara Ahmed» in a mail's heading, «الوارد - Outlook»).
 */
function inOrder(row: ReadRow, arabicWindow: boolean): ReadRow {
  const fromLeft = [...row.words].sort((a, b) => a.bbox[0] - b.bbox[0]);
  const said = fromLeft.filter(says);
  const rightmost = said.at(-1);
  const arabicWords = said.filter(hasArabic).length;
  const arabic =
    leaning(row) === 1 || (arabicWindow && arabicWords > 0 && (arabicWords * 2 === said.length || (rightmost !== undefined && hasArabic(rightmost))));
  const words = arabic
    ? withRuns(
        fromLeft.reverse(),
        (word) => !hasArabic(word) && /[A-Za-z0-9٠-٩]/.test(word.text),
        (run) => run.some((word) => /[A-Za-z]/.test(word.text)),
      )
    : withRuns(
        fromLeft,
        (word) => /[ء-ي]/.test(word.text),
        () => true,
      );
  return { ...row, words };
}

/**
 * The window from its two readings. What the English reading made of a
 * place takes what the first reading made of it when the English reading
 * was the surer of the two, and very sure where the first reading has an
 * Arabic word: Arabic taken for English is never that sure, so Arabic stays.
 * Words and numbers the first reading passed over are added. The rows are
 * then put together by where the words stand.
 */
export function mergeReadings(first: readonly ReadWord[], second: readonly ReadWord[]): ReadRow[] {
  const kept: (ReadWord | null)[] = [...first];
  const added: ReadWord[] = [];
  for (const other of second) {
    // Only what English can be: letters and digits of its own, and sure enough to be a word at all.
    if (other.confidence < MAYBE_ENGLISH || !/[A-Za-z0-9]/.test(other.text) || /[^\p{ASCII}’‘“”–—•…]/u.test(other.text)) continue;
    const under = kept.flatMap((mine, at) => (mine && samePlace(mine, other) ? [at] : []));
    if (under.length === 0) {
      // An icon reads as a letter or two: a word of three, or a number, is added.
      if (other.confidence >= SURE_ENGLISH && (/[A-Za-z0-9]{3}/.test(other.text) || /^\d/.test(other.text.trim()))) added.push(other);
      continue;
    }
    // Both readings have the word: whatever else the first one put in its place is a mark it took for a letter.
    const same = under.find((at) => kept[at]!.text.trim() === other.text.trim());
    const surest = Math.max(...under.map((at) => kept[at]!.confidence));
    if (same === undefined && (other.confidence < surest || (other.confidence < SURE_ENGLISH && under.some((at) => hasArabic(kept[at]!))))) continue;
    if (same !== undefined && other.confidence < SURE_ENGLISH) continue;
    const place = same ?? under[0]!;
    if (same === undefined) kept[place] = other;
    for (const at of under) if (at !== place) kept[at] = null;
  }
  const rows = rowsByPlace([...kept.filter((word): word is ReadWord => word !== null), ...added]);
  // A window of Arabic lines: more of its rows are Arabic than hold no Arabic at all.
  const arabicWindow = rows.filter((row) => leaning(row) === 1).length > rows.filter((row) => leaning(row) === -1).length;
  return rows.map((row) => inOrder(row, arabicWindow));
}

/** Rows as text: one line each, a space between its words. */
export function rowsToText(rows: readonly ReadRow[]): string {
  return rows
    .map((row) =>
      row.words
        .map((word) => word.text.trim())
        .filter(Boolean)
        .join(' '),
    )
    .filter(Boolean)
    .join('\n');
}

/** Words as lines: a new line where a word starts below the one before. */
export function wordsToText(words: readonly ReadWord[]): string {
  let text = '';
  let last: ReadWord | null = null;
  for (const word of words) {
    if (word.confidence < 30 && word.text.trim().length < 3) continue;
    if (last) {
      const lineHeight = Math.max(1, last.bbox[3] - last.bbox[1]);
      const below = word.bbox[1] > last.bbox[1] + lineHeight * 0.6;
      if (below) text = `${text.trimEnd()}\n`;
      else if (!/\s$/.test(text)) text += ' ';
    }
    text += word.text;
    last = word;
  }
  return text.trim();
}

async function canvasOf(png: ArrayBuffer): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

/** The tapped window's words, or '' when there was no picture to read. */
export async function readWindow(): Promise<string> {
  const body = await invokeHost('ask_window_png').catch(() => null);
  if (!(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) return '';
  const bytes =
    body instanceof ArrayBuffer
      ? body
      : (body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer);
  const [reader, canvas] = await Promise.all([ready(), canvasOf(bytes)]);
  const first = await reader.read(canvas);
  // A window of Arabic lines alone is read once, as it always was.
  if (!rowsOf(first).some(littleArabic)) return wordsToText(first);
  // Whatever goes wrong with the second reading, the first one stands.
  const second = await readyEnglish()
    .then((one) => one.read(canvas))
    .catch(() => null);
  return second ? rowsToText(mergeReadings(first, second)) : wordsToText(first);
}
