import { deviceEngine } from './engine';
import type { DeviceEngine, ModelState } from './engine';
import { downloadFailureNote, removalFailureNote } from './failure';
import type { FailureNote } from './failure';
import { modelBytes } from './models';
import type { DeviceModel } from './models';

/**
 * What is known of each on-device model: whether it is here, and the download
 * bringing it. It is kept here and not in the panel that shows it: a download
 * takes minutes, people open another tool meanwhile, and the panel that comes
 * back once had no hold on the download the closed one had started (a frozen
 * bar, and a Stop that stopped nothing, 2026-12-31). Every place that shows
 * the model reads this one state.
 *
 * A download can also be running without this page having begun it: another
 * window did, or Ask ZOOD when the app started. It is followed the same way,
 * and its Stop goes to the host.
 */
export interface ModelNow {
  /** Null until it has been looked for. */
  status: ModelState | null;
  /** Why the last download or removal failed, in words for the person. */
  failure: FailureNote | null;
}

/** How often a download that something else began is asked after: its end is not announced. */
const FOLLOW_EVERY_MS = 1000;

const NOTHING_YET: ModelNow = { status: null, failure: null };
const states = new Map<string, ModelNow>();
/** What stops the download of a model, while there is one. */
const stops = new Map<string, () => void>();
const listeners = new Set<() => void>();
const hereListeners = new Set<() => void>();

const isHere = (id: string) => modelNow(id).status?.kind === 'ready';

function set(id: string, change: Partial<ModelNow>): void {
  const before = isHere(id);
  states.set(id, { ...modelNow(id), ...change });
  for (const listener of listeners) listener();
  if (isHere(id) !== before) for (const listener of hereListeners) listener();
}

export function modelNow(id: string): ModelNow {
  return states.get(id) ?? NOTHING_YET;
}

export function onModels(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Told when a model has come or gone, and not at every step of its download. */
export function onModelsHere(listener: () => void): () => void {
  hereListeners.add(listener);
  return () => hereListeners.delete(listener);
}

async function look(engine: Promise<DeviceEngine>): Promise<ModelState> {
  try {
    return await (await engine).status();
  } catch (error) {
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Looks whether the model is here; a download found running is followed to its end. */
export async function lookForModel(model: DeviceModel): Promise<void> {
  if (stops.has(model.id)) return;
  const engine = deviceEngine(model);
  const status = await look(engine);
  // One was started while this was asked: it knows better.
  if (stops.has(model.id)) return;
  if (status.kind === 'downloading') follow(model, engine, status);
  else set(model.id, { status });
}

function follow(model: DeviceModel, engine: Promise<DeviceEngine>, found: ModelState): void {
  stops.set(model.id, () => void engine.then((it) => it.stopDownload?.()).catch((error: unknown) => console.warn('[model] stopping the download', error)));
  set(model.id, { status: found, failure: null });
  const again = async () => {
    const status = await look(engine);
    if (status.kind !== 'downloading') stops.delete(model.id);
    else setTimeout(() => void again(), FOLLOW_EVERY_MS);
    set(model.id, { status });
  };
  setTimeout(() => void again(), FOLLOW_EVERY_MS);
}

/** The host said how much of the model has come, whoever asked for it. */
export function modelComes(model: DeviceModel, received: number, total: number): void {
  const come = () => {
    if (stops.has(model.id)) set(model.id, { status: { kind: 'downloading', received, total } });
  };
  if (stops.has(model.id)) come();
  else void lookForModel(model).then(come);
}

/** Fetches the model: only ever from the button that says so. */
export async function downloadModel(model: DeviceModel): Promise<void> {
  if (stops.has(model.id)) return;
  const controller = new AbortController();
  stops.set(model.id, () => controller.abort());
  set(model.id, { status: { kind: 'downloading', received: 0, total: modelBytes(model) }, failure: null });
  const engine = deviceEngine(model);
  let failure: FailureNote | null = null;
  try {
    await (await engine).download((received, total) => set(model.id, { status: { kind: 'downloading', received, total } }), controller.signal);
  } catch (error) {
    // "Busy" is no failure: another window is fetching it, and is followed below.
    const message = error instanceof Error ? error.message : String(error);
    if (!controller.signal.aborted && !/E_BUSY/.test(message)) {
      console.warn('[model] the download failed:', message);
      failure = downloadFailureNote(message);
    }
  }
  const status = await look(engine);
  stops.delete(model.id);
  if (status.kind === 'downloading' && failure === null) return follow(model, engine, status);
  set(model.id, { status, failure });
}

export function stopDownload(model: DeviceModel): void {
  stops.get(model.id)?.();
}

export async function removeModel(model: DeviceModel): Promise<void> {
  const engine = deviceEngine(model);
  let failure: FailureNote | null = null;
  try {
    await (await engine).remove();
  } catch (error) {
    console.warn('[model] the removal failed:', error);
    failure = removalFailureNote();
  }
  set(model.id, { failure });
  await lookForModel(model);
}
