import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultBrainFor, modelReady, readyBrain } from '../../ask/settings';
import { invokeHost, isTauriHost } from '../../core/host-tauri';
import { deviceEngine } from './engine';
import type { DeviceEngine, ModelState, Runtime } from './engine';
import { defaultModelFor, deviceModel, modelBytes } from './models';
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
  /** Why the last download failed, in the engine's words. */
  error: string | null;
  download(): void;
  cancelDownload(): void;
  remove(): Promise<void>;
  refresh(): Promise<void>;
}

const DEVICE_MODEL_CHANGED = 'warraq:device-model-changed';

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
    globalThis.addEventListener?.(DEVICE_MODEL_CHANGED, look);
    return () => {
      cancelled = true;
      globalThis.removeEventListener?.(DEVICE_MODEL_CHANGED, look);
    };
  }, []);
  return chosen ? deviceModel(chosen) : fallback;
}

function announceChange(): void {
  globalThis.dispatchEvent?.(new Event(DEVICE_MODEL_CHANGED));
}

export function useDeviceModel(chosen: DeviceModelId | null): DeviceModelView {
  const settled = useDefaultModel(chosen);
  const model = settled ?? defaultModelFor(null, !isTauriHost());
  const [status, setStatus] = useState<ModelState | null>(null);
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const engineRef = useRef<Promise<DeviceEngine> | null>(null);

  const engine = useCallback(() => {
    engineRef.current = deviceEngine(model);
    return engineRef.current;
  }, [model]);

  const refresh = useCallback(async () => {
    if (!settled) return;
    try {
      const current = await engine();
      const [next, where] = await Promise.all([current.status(), current.runtime()]);
      setStatus(next);
      setRuntime(where);
    } catch (failure) {
      setStatus({ kind: 'unavailable', reason: failure instanceof Error ? failure.message : String(failure) });
    }
  }, [engine, settled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The model is one thing on the device, but this hook is used in more than
  // one place at once (the AI panel and Settings): a download or a removal in
  // one is told to the others, or the panel goes on believing in a model
  // Settings has just deleted.
  useEffect(() => {
    const again = () => void refresh();
    globalThis.addEventListener?.(DEVICE_MODEL_CHANGED, again);
    return () => globalThis.removeEventListener?.(DEVICE_MODEL_CHANGED, again);
  }, [refresh]);

  const download = useCallback(() => {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setStatus({ kind: 'downloading', received: 0, total: modelBytes(model) });
    void (async () => {
      try {
        const current = await engine();
        await current.download((received, total) => setStatus({ kind: 'downloading', received, total }), controller.signal);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        abort.current = null;
        await refresh();
        announceChange();
      }
    })();
  }, [engine, model, refresh]);

  const cancelDownload = useCallback(() => abort.current?.abort(), []);

  const remove = useCallback(async () => {
    setError(null);
    try {
      await (await engine()).remove();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    await refresh();
    announceChange();
  }, [engine, refresh]);

  return { model, status, runtime, error, download, cancelDownload, remove, refresh };
}
