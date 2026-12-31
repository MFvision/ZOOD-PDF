import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Downloads from './downloads';
import type { DeviceEngine, ModelState } from './engine';
import { DEVICE_MODELS } from './models';

/**
 * The state of a model's download, apart from any panel that shows it
 * (`downloads.ts`): `e2e/model-download.spec.ts` proves it in the interface.
 */

const model = DEVICE_MODELS[0]!;
let status: ModelState;
let stopped: number;
let ends: { ok: () => void; no: (error: unknown) => void };
let downloads: typeof Downloads;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  status = { kind: 'missing' };
  stopped = 0;
  const engine = {
    model,
    runtime: async () => 'test',
    memoryGiB: async () => 8,
    status: async () => status,
    stopDownload: async () => {
      stopped += 1;
      status = { kind: 'missing' };
    },
    download: (_: unknown, signal: AbortSignal) =>
      new Promise<void>((ok, no) => {
        ends = { ok, no };
        if (signal.aborted) no(new Error('E_CANCELLED'));
        signal.addEventListener('abort', () => no(new Error('E_CANCELLED')));
      }),
    remove: async () => Promise.reject(new Error('E_IO: in use')),
  } as unknown as DeviceEngine;
  vi.stubGlobal('__WARRAQ_DEVICE_ENGINE__', () => engine);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  downloads = await import('./downloads');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a model download', () => {
  it('that another window has already begun is followed, not called a failure', async () => {
    const asked = downloads.downloadModel(model);
    await vi.advanceTimersByTimeAsync(0);
    status = { kind: 'downloading', received: 5, total: 10 };
    ends.no('E_BUSY: this model is already being downloaded');
    await asked;
    expect(downloads.modelNow(model.id)).toEqual({ status, failure: null });
    status = { kind: 'ready', bytes: 10 };
    await vi.advanceTimersByTimeAsync(1000);
    expect(downloads.modelNow(model.id).status).toEqual({ kind: 'ready', bytes: 10 });
  });

  it('followed from elsewhere is stopped in the host', async () => {
    status = { kind: 'downloading', received: 5, total: 10 };
    await downloads.lookForModel(model);
    downloads.stopDownload(model);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped).toBe(1);
    expect(downloads.modelNow(model.id)).toEqual({ status: { kind: 'missing' }, failure: null });
  });

  it('is said once when the model has come, so the best one here is looked for again', async () => {
    let told = 0;
    downloads.onModelsHere(() => (told += 1));
    status = { kind: 'downloading', received: 1, total: 10 };
    await downloads.lookForModel(model);
    await vi.advanceTimersByTimeAsync(3000);
    expect(told).toBe(0);
    status = { kind: 'ready', bytes: 10 };
    await vi.advanceTimersByTimeAsync(1000);
    expect(told).toBe(1);
  });

  it('stopped in the same breath it was asked for does not go on', async () => {
    const asked = downloads.downloadModel(model);
    downloads.stopDownload(model);
    await asked;
    expect(downloads.modelNow(model.id)).toEqual({ status: { kind: 'missing' }, failure: null });
  });

  it('is asked for once, however often the button is pressed', async () => {
    const first = downloads.downloadModel(model);
    await vi.advanceTimersByTimeAsync(0);
    const kept = ends;
    await downloads.downloadModel(model);
    expect(ends).toBe(kept);
    status = { kind: 'ready', bytes: 10 };
    ends.ok();
    await first;
    expect(downloads.modelNow(model.id).status?.kind).toBe('ready');
  });

  it('a model that could not be deleted is said, in words about deleting', async () => {
    status = { kind: 'ready', bytes: 10 };
    await downloads.removeModel(model);
    expect(downloads.modelNow(model.id)).toEqual({ status, failure: { key: 'ai.device.get.notRemoved' } });
  });
});
