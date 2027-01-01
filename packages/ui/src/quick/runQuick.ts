import type { CoreClient } from '../core/client';
import { pickFolder, readBatchFile, writeBatchResult } from '../core/host-tauri';
import { getSettings } from '../state/settings';
import { outputFor } from './output';
import type { Output } from './output';
import { DEFAULT_CREATE_OPTIONS, createPdf } from '../create/createPdf';
import type { CreateReport } from '../create/createPdf';
import { appCreateEnvironment } from '../create/environment';
import type { Lang, TKey, TParams } from '../i18n/messages';
import { dictionaries } from '../i18n/messages';
import { startRecognizer } from '../ocr/engine';
import type { Recognizer } from '../ocr/engine';
import { startPdfium } from '../batch/pdfium';
import type { PdfiumTools } from '../batch/pdfium';
import { friendlyError } from '../batch/friendlyError';
import type { FailedPhase } from '../batch/friendlyError';
import { runBatch, withoutPassword } from '../batch/run';
import type { FileState, LeftOut } from '../batch/run';
import type { SequenceStep } from '../batch/steps';
import { emptyParts, splitGroups } from './plan';
import type { QuickTool, SplitOptions } from './plan';

/**
 * Runs a quick tool on files, for the quick window and for the ring alike:
 * the batch's step on each file, or Combine, Split and Convert to PDF, which
 * make files of their own. Results go where Settings › Quick tools says
 * (beside the originals by default), named by its pattern, never over a
 * file (`output.ts`).
 */

export interface QuickFile {
  name: string;
  path: string;
  size: number;
}

export interface QuickRun {
  tool: QuickTool;
  files: readonly QuickFile[];
  options: unknown;
  password?: string;
  /** Passwords given before this one: Combine takes its files all at once, and two of them can have one each. */
  earlier?: readonly string[];
  /** Convert to PDF: one PDF of all the files. */
  onePdf?: boolean;
  client: CoreClient;
  lang: Lang;
  t: (key: TKey, params?: TParams) => string;
  signal: AbortSignal;
  onState: (key: number, state: FileState) => void;
  /** Where a file's (first) result was written. */
  onOutput: (key: number, path: string) => void;
}

/** What the tool adds to a result's name ("-compressed"); a conversion keeps the name. */
export function quickSuffix(tool: QuickTool, t: (key: TKey) => string): string {
  const key = `quick.suffix.${tool.id}` as TKey;
  return key in dictionaries.en ? t(key) : '';
}

const failed = (key: TKey): FileState => ({ state: 'failed', step: null, key });
const failure = (error: unknown, phase?: FailedPhase): FileState => failed(friendlyError(error, phase));

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Whether a file did not open because it asks for a password, or for another one. */
const asksPassword = (error: unknown) => /^E_PASSWORD/.test(String((error as Error)?.message ?? error));

export async function runQuick(run: QuickRun): Promise<void> {
  const { tool, files, client, lang, t, signal, onState, onOutput } = run;
  const suffix = quickSuffix(tool, t);
  const out = await outputFor(getSettings(), () => pickFolder(false));
  if (!out) {
    files.forEach((_, key) => onState(key, { state: 'cancelled' }));
    return;
  }
  if (tool.step) {
    const step: SequenceStep = { key: 1, id: tool.step, options: run.options };
    let pdfium: PdfiumTools | null = null;
    const recognizers = new Map<string, Recognizer>();
    try {
      await runBatch({
        inputs: files.map((file, key) => ({ key, name: file.name, path: file.path, size: file.size, read: () => readBatchFile(file.path) })),
        steps: [step],
        password: run.password || undefined,
        signal,
        context: {
          client,
          lang,
          t,
          pdfium: async () => (pdfium ??= startPdfium()),
          recognizer: async (languages) => {
            const id = [...languages].sort().join('+');
            let recognizer = recognizers.get(id);
            if (!recognizer) {
              recognizer = await startRecognizer(languages);
              recognizers.set(id, recognizer);
            }
            return recognizer;
          },
        },
        onState,
        deliver: async (input, doc) => {
          const written = await writeBatchResult(new Uint8Array(doc.bytes), out.name(input.name, suffix, doc.extension), out.target(input.path ?? ''));
          onOutput(input.key, written);
          return baseName(written);
        },
      });
    } finally {
      for (const recognizer of recognizers.values()) await recognizer.stop().catch(() => undefined);
      const engine = pdfium as PdfiumTools | null;
      if (engine) await engine.stop();
    }
    return;
  }
  if (tool.id === 'combine') return combineAll(run, suffix, out);
  if (tool.id === 'split') return splitAll(run, suffix, out);
  if (tool.id === 'topdf') return convertAll(run, out);
}

/** Whether the file asks for a password: tried without one. */
async function asksOnItsOwn(client: CoreClient, path: string): Promise<boolean> {
  try {
    void (await client.open(await readBatchFile(path))).free();
    return false;
  } catch (error) {
    return asksPassword(error);
  }
}

/** What keeps a file from being read, by itself and with the password given; null when nothing does. */
async function whyClosed(client: CoreClient, path: string, password?: string | null): Promise<FileState | null> {
  let phase: FailedPhase = 'read';
  try {
    const bytes = await readBatchFile(path);
    phase = 'step';
    void (await client.open(bytes, password || undefined)).free();
    return null;
  } catch (error) {
    return asksPassword(error) ? failed(password ? 'batch.error.wrongPassword' : 'batch.error.needsPassword') : failure(error, phase);
  }
}

/**
 * How each file stands when they were not made into one. The engine says that
 * one of them did not open, not which, and a plain file was called protected
 * beside one that is (row L27 of the bug list). So each is tried by itself:
 * the others wait for a password with it, and where no password will do they
 * are told that it was another of them.
 */
async function notCombined({ files, client, signal }: QuickRun, passwords: readonly (string | null)[], error: unknown): Promise<FileState[]> {
  const why: (FileState | null)[] = [];
  for (const [key, file] of files.entries()) {
    if (signal.aborted) return files.map(() => ({ state: 'cancelled' }));
    why.push(await whyClosed(client, file.path, passwords[key]));
  }
  const closed = why.filter((state) => state !== null);
  if (closed.length === 0) return files.map(() => failure(error));
  const waits = closed.every(wantsPassword);
  return why.map((state) => {
    if (waits) return state ?? { state: 'waiting' };
    return state && !wantsPassword(state) ? state : failed('quick.combine.another');
  });
}

/** Which of the passwords given opens each file: the last one, or one given before for another file. */
async function passwordsOf({ files, client, password, earlier = [], signal }: QuickRun): Promise<(string | null)[]> {
  const last = password || null;
  const found = files.map(() => last);
  if (!last || earlier.length === 0) return found;
  for (const [key, file] of files.entries()) {
    for (const tried of [last, ...earlier]) {
      if (signal.aborted) return found;
      if (await whyClosed(client, file.path, tried)) continue;
      found[key] = tried;
      break;
    }
  }
  return found;
}

/** Every file into one, in the order given, beside the first. */
async function combineAll(run: QuickRun, suffix: string, out: Output) {
  const { files, client, password, signal, onState, onOutput } = run;
  files.forEach((_, key) => onState(key, { state: 'working', step: 0 }));
  const passwords = await passwordsOf(run);
  let made = false;
  try {
    const blobs = await Promise.all(files.map((file) => readBatchFile(file.path)));
    const { blobs: combined } = await client.callStatic<{ pageCount: number }>('pages.combine', { passwords }, blobs);
    const bytes = combined[0];
    if (!bytes) throw new Error('E_COMBINE: nothing came back');
    made = true;
    if (signal.aborted) return files.forEach((_, key) => onState(key, { state: 'cancelled' }));
    const first = files[0]!;
    const written = await writeBatchResult(new Uint8Array(bytes), out.name(first.name, suffix, 'pdf'), out.target(first.path));
    onOutput(0, written);
    for (const [key, file] of files.entries()) {
      // One password was typed for them all: which of them ask for it is found out, and said of those alone.
      const asks = password !== undefined && password !== '' && (await asksOnItsOwn(client, file.path));
      onState(key, { state: 'done', output: baseName(written), ...(asks && { leftOut: [{ key: 'openCopy.combined' as const, params: { name: file.name } }] }) });
    }
  } catch (error) {
    const states = made ? files.map(() => failure(error)) : await notCombined(run, passwords, error);
    states.forEach((state, key) => onState(key, signal.aborted ? { state: 'cancelled' } : state));
  }
}

/** Each file into several, as the split's options say, beside it. */
async function splitAll({ files, options, client, password, signal, onState, onOutput }: QuickRun, suffix: string, out: Output) {
  for (const [key, file] of files.entries()) {
    if (signal.aborted) {
      onState(key, { state: 'cancelled' });
      continue;
    }
    onState(key, { state: 'working', step: 0 });
    let phase: FailedPhase = 'read';
    try {
      // The password is given only to a file that asks for one: what is said of it below is then true of it.
      let asked = false;
      const open = await client.open(await readBatchFile(file.path)).catch(async (error: unknown) => {
        if (!password || !asksPassword(error)) throw error;
        asked = true;
        return client.open(await readBatchFile(file.path), password);
      });
      phase = 'step';
      try {
        const groups = splitGroups(options as SplitOptions, open.pageCount);
        // One of several files, and too short for any of the parts.
        if (!groups) {
          onState(key, failed('batch.error.noPages'));
          continue;
        }
        let first = '';
        for (const [index, pages] of groups.entries()) {
          if (signal.aborted) break;
          onState(key, { state: 'working', step: 0, detail: { key: 'quick.split.detail', params: { part: index + 1, of: groups.length } } });
          const { blobs } = await open.call('pages.extract', { pages });
          if (!blobs[0]) throw new Error('E_SPLIT: a part came back empty');
          if (signal.aborted) break;
          const written = await writeBatchResult(new Uint8Array(blobs[0]), out.name(file.name, suffix, 'pdf', index + 1), out.target(file.path));
          if (index === 0) {
            first = written;
            onOutput(key, written);
          }
        }
        const empty = emptyParts(options as SplitOptions, open.pageCount);
        // Each part keeps its own direction, so "9-" reads the same in an Arabic sentence.
        const parts = empty.map((part) => `\u2066${part}\u2069`).join(', ');
        const leftOut: LeftOut[] = [];
        if (empty.length > 0) leftOut.push({ key: 'quick.split.leftOut', params: { name: file.name, parts, count: open.pageCount }, pages: true });
        if (asked) leftOut.push(withoutPassword(file.name));
        onState(key, signal.aborted ? { state: 'cancelled' } : { state: 'done', output: baseName(first), ...(leftOut.length > 0 ? { leftOut } : {}) });
      } finally {
        void open.free();
      }
    } catch (error) {
      if (asksPassword(error)) onState(key, failed(password ? 'batch.error.wrongPassword' : 'batch.error.needsPassword'));
      else onState(key, failure(error, phase));
    }
  }
}

/** A PDF of each picture or document beside it, or one of them all beside the first. */
async function convertAll({ files, client, onePdf, signal, t, onState, onOutput }: QuickRun, out: Output) {
  const environment = appCreateEnvironment(client);
  const groups = onePdf ? [files.map((_, key) => key)] : files.map((_, key) => [key]);
  for (const group of groups) {
    if (signal.aborted) {
      group.forEach((key) => onState(key, { state: 'cancelled' }));
      continue;
    }
    group.forEach((key) => onState(key, { state: 'working', step: 0 }));
    try {
      // The report names files, and two from different folders can share a name.
      const names = group.map((key, at) => (group.slice(0, at).some((other) => files[other]!.name === files[key]!.name) ? `${at + 1}/${files[key]!.name}` : files[key]!.name));
      const sources = await Promise.all(group.map(async (key, at) => ({ name: names[at]!, bytes: await readBatchFile(files[key]!.path) })));
      const result = await createPdf(sources, DEFAULT_CREATE_OPTIONS, environment);
      if (signal.aborted) {
        group.forEach((key) => onState(key, { state: 'cancelled' }));
        continue;
      }
      const first = files[group[0]!]!;
      const fileName = out.name(first.name, group.length > 1 ? t('quick.suffix.together') : '', 'pdf');
      const written = await writeBatchResult(new Uint8Array(result.bytes), fileName, out.target(first.path));
      onOutput(group[0]!, written);
      const leftOut = lostIn(result.report).map((what) => (group.length < files.length ? { ...what, of: first.name } : what));
      group.forEach((key, at) => {
        if (result.report.tooLarge.includes(names[at]!)) onState(key, failed('batch.error.tooBig'));
        else if (result.report.unreadable.includes(names[at]!)) onState(key, { state: 'failed', step: null, key: 'create.unreadable', params: { names: files[key]!.name } });
        else {
          // What the PDF as a whole lacks is said once, on its first file.
          const lost = leftOut.splice(0);
          if (result.report.cutShort.includes(names[at]!)) lost.push({ key: 'create.cutShort', params: { names: files[key]!.name }, pages: true });
          onState(key, { state: 'done', output: baseName(written), ...(lost.length > 0 ? { leftOut: lost } : {}) });
        }
      });
    } catch (error) {
      group.forEach((key) => onState(key, failure(error)));
    }
  }
}

/** What a report counts as not in the PDF. Another count added to it does not compile until it is said here too. */
type Counted = Exclude<{ [K in keyof CreateReport]: CreateReport[K] extends number ? K : never }[keyof CreateReport], 'pages'>;
const SAID: Record<Counted, TKey> = {
  formulasLeftOut: 'create.formulasLeftOut',
  picturesLeftOut: 'create.picturesLeftOut',
  embeddedLeftOut: 'create.embeddedLeftOut',
  commentsLeftOut: 'create.commentsLeftOut',
  missingGlyphs: 'create.missingGlyphs',
};

/** What a new PDF does not have of its files, as the Create panel says it. */
function lostIn(report: CreateReport): LeftOut[] {
  const lost: LeftOut[] = [];
  if (report.truncated) lost.push({ key: 'create.truncated', pages: true });
  for (const what of Object.keys(SAID) as Counted[]) {
    if (report[what] > 0) lost.push({ key: SAID[what], params: { count: report[what] } });
  }
  return lost;
}

/** Whether a file ended with pages or rows missing from its result: never to be shown as simply done. */
export function cutShort(state: FileState): boolean {
  return state.state === 'done' && (state.leftOut ?? []).some((what) => what.pages);
}

/** Whether a failed file only wants its password: the quick window can ask for it. */
export function wantsPassword(state: FileState | undefined): boolean {
  return state?.state === 'failed' && (state.key === 'batch.error.needsPassword' || state.key === 'batch.error.wrongPassword');
}

/**
 * What a tool takes again when `some` of its files did not work: those alone,
 * or `all` of them where one file is made of all. Combine with the protected
 * file by itself would make a PDF without the others.
 */
export function takenAgain<T>(tool: QuickTool, some: readonly T[], all: readonly T[]): T[] {
  return tool.id === 'combine' && some.length > 0 ? [...all] : [...some];
}
