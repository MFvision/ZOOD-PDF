import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { defaultBrainFor, modelReady, readyBrain } from '../../ask/settings';
import { onlyLogged } from '../../core/failures';
import { invokeHost, isTauriHost } from '../../core/host-tauri';
import { downloadModel, lookForModel, modelComes, modelNow, onModels, onModelsHere, removeModel, stopDownload } from './downloads';
import { deviceEngine } from './engine';
import type { ModelState, Runtime } from './engine';
import type { FailureNote } from './failure';
import { defaultModelFor, deviceModel } from './models';
import type { DeviceModel, DeviceModelId } from './models';

/**
 * The on-device model as the panel and the settings see it: which one this
 * machine gets, whether it is here, and the download — started only by the
 * button that calls `download`. One hook, two places, the same state.
 */
export interface DeviceModelView {
  model: DeviceModel;
  status: ModelState | null;
  runtime: Runtime | null;
  /** Why the last download or removal failed, in words for the person. */
  failure: FailureNote | null;
  download(): void;
  cancelDownload(): void;
  remove(): Promise<void>;
  refresh(): Promise<void>;
}

/** This machine's memory in GiB, where it says: the host on the desktop, `navigator.deviceMemory` in a browser. */
export async function machineMemoryGiB(): Promise<number | null> {
  if (isTauriHost()) {
    try {
      const bytes = await invokeHost('ai_memory_bytes');
      return typeof bytes === 'number' && bytes > 0 ? bytes / 1024 ** 3 : null;
    } catch {
      return null;
    }
  }
  const memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory;
  return typeof memory === 'number' ? memory : null;
}

/**
 * The model the AI tool answers with while none has been chosen. On the
 * desktop it is Ask ZOOD's (`ask/settings.ts`): the one this computer has the
 * memory for, or the best one already downloaded until that one is here. The
 * AI tool used to keep to Qwen2.5 1.5B, and asked for it to be downloaded
 * beside a better model; its summaries turned facts round (docs/local-ai.md,
 * "Summaries, measured").
 */
export async function modelForThisComputer(memoryGiB: number | null): Promise<DeviceModel> {
  if (!isTauriHost()) return defaultModelFor(memoryGiB, true);
  const best = defaultBrainFor(memoryGiB);
  const here = await readyBrain(best, memoryGiB);
  if (here !== best || (await modelReady(best))) return here;
  // `readyBrain` looks no further where the memory is not known.
  const older = defaultModelFor(memoryGiB, false);
  return (await modelReady(older)) ? older : best;
}

/**
 * The model for this machine: the chosen one, else the one its memory and
 * its host call for. Null until that is known, so the panel never asks for a
 * download of a model it is about to change its mind about.
 */
function useDefaultModel(chosen: DeviceModelId | null): DeviceModel | null {
  const [fallback, setFallback] = useState<DeviceModel | null>(null);
  useEffect(() => {
    let cancelled = false;
    const look = () =>
      void machineMemoryGiB()
        .then(modelForThisComputer)
        .then((model) => {
          if (!cancelled) setFallback(model);
        });
    look();
    // Downloaded or deleted in another place: the best one here may be another now.
    const stop = onModelsHere(look);
    return () => {
      cancelled = true;
      stop();
    };
  }, []);
  return chosen ? deviceModel(chosen) : fallback;
}

export function useDeviceModel(chosen: DeviceModelId | null): DeviceModelView {
  const settled = useDefaultModel(chosen);
  const model = settled ?? defaultModelFor(null, !isTauriHost());
  // One state for every place that shows the model, which outlives each of them (`downloads.ts`).
  const now = useSyncExternalStore(onModels, () => modelNow(model.id));
  const [runtime, setRuntime] = useState<Runtime | null>(null);

  const refresh = useCallback(async () => {
    if (settled) await lookForModel(settled);
  }, [settled]);

  useEffect(() => {
    if (!settled) return;
    let gone = false;
    let stop: (() => void) | undefined;
    void lookForModel(settled);
    void (async () => {
      const engine = await deviceEngine(settled);
      if (gone) return;
      stop = engine.onDownload?.((received, total) => modelComes(settled, received, total));
      const where = await engine.runtime();
      if (!gone) setRuntime(where);
    })().catch(onlyLogged('asking where the model runs'));
    return () => {
      gone = true;
      stop?.();
    };
  }, [settled]);

  const download = useCallback(() => void downloadModel(model), [model]);
  const cancelDownload = useCallback(() => stopDownload(model), [model]);
  const remove = useCallback(() => removeModel(model), [model]);

  // Before the model is settled its state is not known, whatever another one's is.
  return { model, status: settled ? now.status : null, runtime, failure: now.failure, download, cancelDownload, remove, refresh };
}
