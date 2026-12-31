import { beforeEach, describe, expect, it, vi } from 'vitest';

const said: string[] = [];
const disk = new Map<string, Uint8Array>();
let writeFails: Error | null = null;

vi.mock('../core/host-tauri', () => ({
  uiLog: (message: string) => {
    said.push(message);
  },
  writeCheckFile: async (path: string, bytes: Uint8Array) => {
    if (writeFails) throw writeFails;
    disk.set(path, bytes.slice());
  },
  readOpenRequest: async (request: { path: string; name: string }) => {
    const held = disk.get(request.path);
    if (!held) throw new Error(`E_IO: ${request.path}: No such file or directory (os error 2)`);
    return { name: request.name, bytes: held.slice().buffer, path: request.path };
  },
}));

import { runOpenSaveCheck } from './openSaveCheck';
import type { OpenSaveServices } from './openSaveCheck';

/**
 * A stand-in engine: a "file" is two bytes, its page count and whether page 1
 * lies on its side. Turning a quarter flips the second.
 */
function engine(options: { turnIsLost?: boolean } = {}) {
  return {
    open: async (bytes: ArrayBuffer) => {
      const state = new Uint8Array(bytes.slice(0));
      return {
        page_count: async () => state[0] ?? 0,
        page_size: async () => (state[1] ? ([842, 595] as const) : ([595, 842] as const)),
        call: async (op: string, args: { pages: number[]; quarterTurns: number }) => {
          expect(op).toBe('pages.rotate');
          expect(args).toEqual({ pages: [0], quarterTurns: 1 });
          if (!options.turnIsLost) state[1] = state[1] ? 0 : 1;
          return { result: {}, blobs: [] };
        },
        save: async () => state.slice(),
        free: async () => undefined,
      };
    },
  } as unknown as OpenSaveServices['client'];
}

function app(overrides: Partial<OpenSaveServices> = {}) {
  let live: ArrayBuffer = new Uint8Array([3, 0]).buffer;
  const opened: string[] = [];
  const services: OpenSaveServices = {
    client: engine(),
    documentPassword: undefined,
    currentFileBytes: async () => live,
    replaceCurrentFile: async (bytes) => {
      live = bytes;
    },
    bytesForSave: async () => new Uint8Array(live.slice(0)),
    openSaved: async (path) => {
      opened.push(path);
      return true;
    },
    ...overrides,
  };
  return { services, opened };
}

const TARGET = 'C:\\Users\\me\\Documents\\saved by the check.pdf';

beforeEach(() => {
  said.length = 0;
  disk.clear();
  writeFails = null;
});

describe('the desktop’s own check of open, change, save and open again', () => {
  it('turns page 1, saves through the host, reads the file back turned and opens it in front', async () => {
    const { services, opened } = app();
    await runOpenSaveCheck(TARGET, services);
    expect(said.at(-1)).toBe('selfcheck open-save: passed');
    expect(said[0]).toBe('selfcheck open-save: start, saving to saved by the check.pdf');
    expect(said).toContain('selfcheck open-save: opened 3 pages, page 1 is 595x842; turned');
    expect(said).toContain('selfcheck open-save: read back 3 pages, page 1 is 842x595');
    // What is on the disk is the document with the change in it.
    expect([...disk.get(TARGET)!]).toEqual([3, 1]);
    expect(opened).toEqual([TARGET]);
  });

  it('fails when the saved file does not hold the change', async () => {
    // Save hands over the file as it was opened, not as it was changed.
    const { services } = app({ bytesForSave: async () => new Uint8Array([3, 0]) });
    await runOpenSaveCheck(TARGET, services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed page 1 was saved turned (842x595), the file holds 595x842');
  });

  it('fails when the file on the disk is not what was written', async () => {
    const { services } = app();
    const real = disk.set.bind(disk);
    disk.set = (path, bytes) => real(path, bytes.slice(0, 1));
    await runOpenSaveCheck(TARGET, services);
    disk.set = real;
    expect(said.at(-1)).toBe('selfcheck open-save: failed wrote 2 bytes, the file holds 1');
  });

  it('fails when pages went missing on the way', async () => {
    const { services } = app({ bytesForSave: async () => new Uint8Array([2, 1]) });
    await runOpenSaveCheck(TARGET, services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed 3 pages were saved, the file holds 2');
  });

  it('says why when the host refuses the write, the save has nothing, or the file does not open', async () => {
    writeFails = new Error('E_SCOPE: C:\\x.pdf was not chosen in the save panel');
    await runOpenSaveCheck(TARGET, app().services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed E_SCOPE: C:\\x.pdf was not chosen in the save panel');
    writeFails = null;
    await runOpenSaveCheck(TARGET, app({ bytesForSave: async () => null }).services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed nothing to save');
    await runOpenSaveCheck(TARGET, app({ currentFileBytes: async () => null }).services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed no open file');
    await runOpenSaveCheck(TARGET, app({ openSaved: async () => false }).services);
    expect(said.at(-1)).toBe('selfcheck open-save: failed the saved file did not open');
  });

  it('never says passed after a failure', async () => {
    await runOpenSaveCheck(TARGET, app({ openSaved: async () => false }).services);
    expect(said.filter((line) => line.endsWith('passed'))).toEqual([]);
  });
});
