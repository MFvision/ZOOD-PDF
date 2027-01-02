import { describe, expect, it, vi } from 'vitest';
import type { CoreClient } from '../core/client';
import type { FileState } from '../batch/run';
import { dictionaries } from '../i18n/messages';
import type { TKey } from '../i18n/messages';
import { findQuickTool } from './plan';
import { runQuick } from './runQuick';

const written = vi.hoisted(() => [] as string[]);
vi.mock('../core/host-tauri', () => ({
  pickFolder: () => Promise.resolve(null),
  readBatchFile: () => Promise.resolve(new ArrayBuffer(4)),
  writeBatchResult: (_: Uint8Array, name: string) => {
    written.push(name);
    return Promise.resolve(`/docs/${name}`);
  },
}));

vi.mock('../create/environment', () => ({ appCreateEnvironment: () => ({}) }));
const making = vi.hoisted(() => ({ stop: () => undefined as void }));
vi.mock('../create/createPdf', () => ({
  DEFAULT_CREATE_OPTIONS: {},
  createPdf: () => {
    making.stop();
    return Promise.resolve({ bytes: new Uint8Array(4) });
  },
}));

/** Runs `id` on two files and stops it while the result is being made. */
async function stoppedWhileMaking(id: string, names: string[]): Promise<Map<number, FileState>> {
  written.length = 0;
  const controller = new AbortController();
  making.stop = () => controller.abort();
  const states = new Map<number, FileState>();
  await runQuick({
    tool: findQuickTool(id)!,
    files: names.map((name) => ({ name, path: `/docs/${name}`, size: 4 })),
    options: {},
    onePdf: false,
    client: {
      callStatic: () => {
        controller.abort();
        return Promise.resolve({ blobs: [new ArrayBuffer(4)] });
      },
    } as unknown as CoreClient,
    lang: 'en',
    t: (key: TKey) => dictionaries.en[key],
    signal: controller.signal,
    onState: (key, state) => states.set(key, state),
    onOutput: () => undefined,
  });
  return states;
}

// Ask ZOOD's Stop, Esc and Close reach the quick tool it started (`QuickApp.tsx`): a result made after
// that is not written beside the person's files.
describe('a quick tool stopped while it makes its result', () => {
  it.each([
    ['combine', ['a.pdf', 'b.pdf']],
    ['topdf', ['a.png', 'b.png']],
  ])('%s writes nothing after it', async (id, names) => {
    const states = await stoppedWhileMaking(id, names);
    expect(written).toEqual([]);
    expect([...states.values()].map((state) => state.state)).toEqual(['cancelled', 'cancelled']);
  });
});
