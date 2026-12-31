import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

/**
 * The quick tools window (`?quick=1`, packages/ui/src/quick/QuickApp.tsx) in a
 * browser, against a stand-in for the desktop host. Only the desktop app
 * opens that window (from its ring and from the file manager's menu), so no
 * browser spec had ever clicked in it, and a window full of pictures that
 * could not be picked passed every test there was.
 *
 * The stand-in answers the commands as `src-tauri/src/core_bridge.rs`,
 * `batch.rs` and `quick.rs` do, so the window goes through the desktop's own
 * bridge (`core/host-tauri.ts`). The engine behind it is the real one, in the
 * app's own worker as built: one thread taking one request at a time, as the
 * desktop's is. The files live in the test, and what the window writes is
 * kept for the test to open and read.
 *
 * What it cannot show: the ring, the window's own frame and size, and
 * PDFium's drawing. Those exist only in the desktop app.
 */

export interface QuickFile {
  name: string;
  /** Null for a file that is gone by the time it is read. */
  bytes: Uint8Array | null;
}

export interface QuickSetup {
  /** The tool the ring or the menu named; null opens the window's own list of tools. */
  tool: string | null;
  files: readonly QuickFile[];
  lang?: 'ar' | 'en';
  theme?: 'light' | 'dark';
  look?: string;
  /** Pages the engine refuses to draw, zero-based. */
  undrawable?: readonly number[];
  /** How long each page takes to draw, on top of the engine's own time: a heavy scan. */
  drawingMs?: number;
}

export interface WrittenFile {
  name: string;
  /** The original it was written beside. */
  beside: string;
  bytes: Buffer;
}

export interface QuickWindow {
  /** The pages the engine was asked to draw, zero-based, in the order asked. */
  drawn(): Promise<number[]>;
  /** The most pages that were waiting on the engine at one time. */
  mostWaiting(): Promise<number>;
  /** What was written, in order. */
  written(): Promise<WrittenFile[]>;
  /** Whether the window has asked to be closed. */
  closed(): Promise<boolean>;
}

/** Where the made-up files are "on disk". */
const FOLDER = 'C:\\papers\\';

/** What the page's stand-in keeps for the test. */
interface Kept {
  drawn: number[];
  waiting: number;
  mostWaiting: number;
  written: { name: string; beside: string; data: string }[];
  closed: boolean;
}

/** The app's engine worker, by the name this build gave it. */
function engineWorker(): string {
  const assets = fileURLToPath(new URL('../dist/assets/', import.meta.url));
  const found = readdirSync(assets).filter((name) => /^worker-[\w-]+\.js$/.test(name) && readFileSync(`${assets}${name}`, 'utf8').includes('warraq_core'));
  if (found.length !== 1) throw new Error(`expected one engine worker in ${assets}, found ${found.length}: build the web app first`);
  return `/assets/${found[0]!}`;
}

/** Opens the quick window on `files`, at `tool`, as the ring does when a file is let go on it. */
export async function openQuick(page: Page, setup: QuickSetup): Promise<QuickWindow> {
  const { files } = setup;
  await page.route('**/__quick-files/*', async (route) => {
    const file = files[Number(new URL(route.request().url()).pathname.split('/').pop())];
    if (!file?.bytes) await route.abort();
    else await route.fulfill({ contentType: 'application/pdf', body: Buffer.from(file.bytes) });
  });
  await page.addInitScript(
    (given) => {
      const kept = { drawn: [] as number[], waiting: 0, mostWaiting: 0, written: [] as unknown[], closed: false };
      const w = window as unknown as Record<string, unknown>;
      w.__quick = kept;
      if (localStorage.getItem('warraq.preferences') === null) localStorage.setItem('warraq.preferences', JSON.stringify(given.preferences));

      /* The engine: the app's own worker, asked in its own words. */
      interface Reply {
        id: number;
        ok: boolean;
        result?: unknown;
        error?: { code: string; message: string };
      }
      let worker: Worker | null = null;
      let nextId = 1;
      const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
      const ask = <T>(kind: string, payload: Record<string, unknown> = {}): Promise<T> => {
        if (!worker) {
          worker = new Worker(given.engine, { type: 'module' });
          worker.onmessage = (event: MessageEvent<Reply>) => {
            const { id, ok, result, error } = event.data;
            const entry = waiting.get(id);
            waiting.delete(id);
            if (ok) entry?.resolve(result);
            // The desktop's commands fail with their words alone, the code first.
            else entry?.reject(error!.message.startsWith(error!.code) ? error!.message : `${error!.code}: ${error!.message}`);
          };
        }
        const id = nextId++;
        return new Promise((resolve, reject) => {
          waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
          worker!.postMessage({ id, kind, ...payload });
        });
      };

      interface Opened {
        doc: number;
        pageCount: number;
        pageSizes: [number, number][];
        metadata: unknown;
      }
      const open = new Map<number, Opened>();
      const bytesOf = (body: unknown): ArrayBuffer => {
        if (body instanceof ArrayBuffer) return body.slice(0);
        const view = body as Uint8Array;
        return view.slice().buffer as ArrayBuffer;
      };
      // The desktop's engine is one thread: what is asked of it waits its turn, in order.
      let line: Promise<unknown> = Promise.resolve();
      const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
        const done = line.then(work);
        line = done.catch(() => undefined);
        return done;
      };
      const fromHex = (hex: string) => new TextDecoder().decode(Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16)));
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      type Args = Record<string, never> & { path: string; handle: number; index: number; scale: number };
      const answers: Record<string, (args: Args, headers: Record<string, string>) => unknown> = {
        quick_job: () => ({ tool: given.tool, files: given.files }),
        quick_close: () => {
          kept.closed = true;
          return null;
        },
        core_version: () => ask<{ version: string }>('init').then((status) => status.version),
        core_engine: () => 'pdfium+hayro',
        read_file_bytes: async ({ path }) => {
          const index = given.files.findIndex((file) => file.path === path);
          const reply = await fetch(`/__quick-files/${index}`).catch(() => null);
          if (!reply?.ok) throw `E_IO: ${path}: The system cannot find the file specified. (os error 2)`;
          return reply.arrayBuffer();
        },
        doc_open: async (body, headers) => {
          const hex = headers['x-warraq-password-hex'];
          const bytes = bytesOf(body);
          const opened = await inTurn(() => ask<Opened>('open', { bytes, password: hex === undefined ? undefined : fromHex(hex) }));
          open.set(opened.doc, opened);
          return opened.doc;
        },
        doc_page_count: ({ handle }) => open.get(handle)!.pageCount,
        doc_page_size: ({ handle, index }) => open.get(handle)!.pageSizes[index],
        doc_page_sizes: ({ handle }) => open.get(handle)!.pageSizes,
        doc_metadata: ({ handle }) => JSON.stringify(open.get(handle)!.metadata),
        doc_render_page: async ({ handle, index, scale }) => {
          kept.drawn.push(index);
          kept.waiting += 1;
          kept.mostWaiting = Math.max(kept.mostWaiting, kept.waiting);
          try {
            const page = await inTurn(async () => {
              if (given.drawingMs > 0) await pause(given.drawingMs);
              if (given.undrawable.includes(index)) throw 'E_RENDER: this page cannot be drawn';
              return ask<{ width: number; height: number; rgba: Uint8ClampedArray }>('render_page', { doc: handle, index, scale });
            });
            const out = new Uint8Array(8 + page.rgba.length);
            const view = new DataView(out.buffer);
            view.setUint32(0, page.width, true);
            view.setUint32(4, page.height, true);
            out.set(page.rgba, 8);
            return out.buffer;
          } finally {
            kept.waiting -= 1;
          }
        },
        core_call: async (body, headers) => {
          // The frame of core/frame.ts: the JSON, then each blob, a length before each.
          const buffer = bytesOf(body);
          const view = new DataView(buffer);
          let at = 0;
          const take = () => {
            const length = view.getUint32(at, true);
            const slice = buffer.slice(at + 4, at + 4 + length);
            at += 4 + length;
            return slice;
          };
          const json = new TextDecoder().decode(take());
          const count = view.getUint32(at, true);
          at += 4;
          const blobs = Array.from({ length: count }, take);
          const handle = headers['x-warraq-handle'];
          const reply = await inTurn(() =>
            ask<{ json: string; blobs: ArrayBuffer[] }>('call', { doc: handle === undefined ? null : Number(handle), op: headers['x-warraq-op'], args: json, blobs }),
          );
          const text = new TextEncoder().encode(reply.json);
          const parts = [text, ...reply.blobs.map((blob) => new Uint8Array(blob))];
          const out = new Uint8Array(4 + parts.reduce((sum, part) => sum + 4 + part.length, 0));
          const frame = new DataView(out.buffer);
          let to = 0;
          parts.forEach((part, index) => {
            frame.setUint32(to, part.length, true);
            out.set(part, to + 4);
            to += 4 + part.length;
            if (index === 0) {
              frame.setUint32(to, reply.blobs.length, true);
              to += 4;
            }
          });
          return out.buffer;
        },
        doc_save: async ({ handle }) => (await inTurn(() => ask<Uint8Array>('save', { doc: handle }))).slice().buffer,
        doc_close: async ({ handle }) => {
          open.delete(handle);
          return inTurn(() => ask('free', { doc: handle }));
        },
        batch_write: (body, headers) => {
          const bytes = new Uint8Array(bytesOf(body));
          let data = '';
          for (let from = 0; from < bytes.length; from += 0x8000) data += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
          const name = decodeURIComponent(headers['x-warraq-name']!);
          kept.written.push({ name, beside: decodeURIComponent(headers['x-warraq-beside'] ?? ''), data: btoa(data) });
          return `${given.folder}${name}`;
        },
        'plugin:event|listen': () => 1,
      };

      let nextCallback = 1;
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'quick-0' }, currentWebview: { label: 'quick-0', windowLabel: 'quick-0' } },
        transformCallback: () => nextCallback++,
        unregisterCallback: () => undefined,
        async invoke(cmd: string, args: Args, options?: { headers?: Record<string, string> }) {
          return (await answers[cmd]?.(args, options?.headers ?? {})) ?? null;
        },
      };
    },
    {
      engine: engineWorker(),
      folder: FOLDER,
      tool: setup.tool,
      files: files.map((file) => ({ name: file.name, path: `${FOLDER}${file.name}`, size: file.bytes?.length ?? 0 })),
      preferences: { lang: setup.lang ?? 'en', theme: setup.theme ?? 'light', ...(setup.look ? { look: setup.look } : {}) },
      undrawable: [...(setup.undrawable ?? [])],
      drawingMs: setup.drawingMs ?? 0,
    },
  );
  await page.goto('/?quick=1');

  const kept = <K extends keyof Kept>(key: K): Promise<Kept[K]> =>
    page.evaluate((name) => (window as unknown as { __quick: Record<string, never> }).__quick[name] as never, key) as Promise<Kept[K]>;
  return {
    drawn: () => kept('drawn'),
    mostWaiting: () => kept('mostWaiting'),
    written: async () => (await kept('written')).map(({ name, beside, data }) => ({ name, beside, bytes: Buffer.from(data, 'base64') })),
    closed: () => kept('closed'),
  };
}
