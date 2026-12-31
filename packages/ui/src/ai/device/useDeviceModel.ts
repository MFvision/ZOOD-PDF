import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { onlyLogged } from '../../core/failures';
import { invokeHost, isTauriHost } from '../../core/host-tauri';
import { downloadModel, lookForModel, modelComes, modelNow, onModels, removeModel, stopDownload } from './downloads';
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

/** The model the AI tool answers with while none has been chosen. */
export async function modelForThisComputer(memoryGiB: number | null): Promise<DeviceModel> {
  return defaultModelFor(memoryGiB, !isTauriHost());
}

/** The model for this machine: the chosen one, else the one its memory and its host call for. */
export function useDefaultModel(chosen: DeviceModelId | null): DeviceModel {
  const [fallback, setFallback] = useState<DeviceModel>(() => defaultModelFor(null, !isTauriHost()));
  useEffect(() => {
    let cancelled = false;
    void machineMemoryGiB()
      .then(modelForThisComputer)
      .then((model) => {
        if (!cancelled) setFallback(model);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return chosen ? deviceModel(chosen) : fallback;
}

export function useDeviceModel(chosen: DeviceModelId | null): DeviceModelView {
  const model = useDefaultModel(chosen);
  // One state for every place that shows the model, which outlives each of them (`downloads.ts`).
  const now = useSyncExternalStore(onModels, () => modelNow(model.id));
  const [runtime, setRuntime] = useState<Runtime | null>(null);

  const refresh = useCallback(() => lookForModel(model), [model]);

  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    void lookForModel(model);
    void (async () => {
      const engine = await deviceEngine(model);
      if (gone) return;
      stop = engine.onDownload?.((received, total) => modelComes(model, received, total));
      const where = await engine.runtime();
      if (!gone) setRuntime(where);
    })().catch(onlyLogged('asking where the model runs'));
    return () => {
      gone = true;
      stop?.();
    };
  }, [model]);

  const download = useCallback(() => void downloadModel(model), [model]);
  const cancelDownload = useCallback(() => stopDownload(model), [model]);
  const remove = useCallback(() => removeModel(model), [model]);

  return { model, status: now.status, runtime, failure: now.failure, download, cancelDownload, remove, refresh };
}
