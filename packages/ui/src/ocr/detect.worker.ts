import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { detectorInput, regionsOf } from './lines';
import type { Box } from './lines';
import { DIGIT_HEIGHT, digitInput, digitRuns } from './digits';
import type { DigitRun } from './digits';

/**
 * The line finder's own thread: PaddleOCR's text detector (PP-OCRv5 mobile,
 * Apache-2.0, `ocr/lines.onnx`) run by ONNX Runtime's WebAssembly build (MIT),
 * both served from the app's own origin — nothing is fetched from anywhere
 * else. A page drawn small (`lines.ts` `detectSize`) comes in; the boxes of
 * its lines, in those small pixels, go back. One thread, so it needs no
 * cross-origin isolation, and the interface never waits on it.
 *
 * It also runs the reader of Arabic-Indic numbers (`digits.ts`,
 * `ocr/digits.onnx`, our own): the lines of a page come in, the numbers on
 * each go back.
 */

export interface DetectJob {
  id: number;
  /** The model's address, resolved by the page that started the worker. */
  model: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** Lines to read numbers on, each `DIGIT_HEIGHT` high. */
export interface DigitJob {
  id: number;
  model: string;
  lines: { width: number; data: Uint8Array }[];
}

export type DetectAnswer = { id: number; ok: true; boxes: Box[] } | { id: number; ok: true; runs: DigitRun[][] } | { id: number; ok: false; message: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<DetectJob | DigitJob>) => void) | null;
  postMessage(message: DetectAnswer): void;
}

const scope = self as unknown as WorkerScope;
/** One session for each model asked for: the line finder's, and the number reader's. */
const sessions = new Map<string, Promise<ort.InferenceSession>>();

function open(model: string): Promise<ort.InferenceSession> {
  let session = sessions.get(model);
  if (!session) {
    ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.logLevel = 'error';
    session = (async () => {
      const response = await fetch(model);
      if (!response.ok) throw new Error(`E_OCR_MODEL: ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
    sessions.set(model, session);
    // A failed start is not kept: the next page tries again.
    session.catch(() => sessions.delete(model));
  }
  return session;
}

async function boxesOf({ model, width, height, rgba }: DetectJob): Promise<Box[]> {
  const net = await open(model);
  const input = new ort.Tensor('float32', detectorInput(rgba, width, height), [1, 3, height, width]);
  const output = await net.run({ [net.inputNames[0]!]: input });
  const map = output[net.outputNames[0]!]!;
  const boxes = regionsOf(map.data as Float32Array, width, height);
  input.dispose();
  map.dispose();
  return boxes;
}

async function numbersOn({ model, lines }: DigitJob): Promise<DigitRun[][]> {
  const net = await open(model);
  const runs: DigitRun[][] = [];
  for (const { width, data } of lines) {
    const line = { width, height: DIGIT_HEIGHT, data };
    const input = new ort.Tensor('float32', digitInput(line), [1, 1, DIGIT_HEIGHT, width]);
    const output = await net.run({ [net.inputNames[0]!]: input });
    const scores = output[net.outputNames[0]!]!;
    runs.push(digitRuns(scores.data as Float32Array, scores.dims[1]!, line));
    input.dispose();
    scores.dispose();
  }
  return runs;
}

scope.onmessage = async (event) => {
  const job = event.data;
  try {
    scope.postMessage('lines' in job ? { id: job.id, ok: true, runs: await numbersOn(job) } : { id: job.id, ok: true, boxes: await boxesOf(job) });
  } catch (error) {
    scope.postMessage({ id: job.id, ok: false, message: String((error as Error)?.message ?? error) });
  }
};
