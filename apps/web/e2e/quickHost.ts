import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { core } from './pdfBytes';

/**
 * The quick window (the right-click menu and the ring open it) in the
 * ordinary web build: the real engine, run here in Node, behind a stand-in
 * for the desktop host that keeps what is written.
 */

export type Lang = 'ar' | 'en';
type Words = Record<string, string>;
const WORDS = Object.fromEntries(
  (['ar', 'en'] as const).map((lang) => [lang, JSON.parse(readFileSync(new URL(`../../../packages/ui/src/i18n/${lang}.json`, import.meta.url), 'utf8')) as Words]),
) as Record<Lang, Words>;
export const say = (lang: Lang, key: string, params: Record<string, string | number> = {}) => {
  const text = WORDS[lang][key];
  if (text === undefined) throw new Error(`no text for ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
};

/** A PDF of `count` pages, each saying "Page <number>". */
export function pdfOf(count: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (let page = 1; page <= count; page += 1) {
    const content = `BT /F1 24 Tf 40 200 Td (Page ${page}) Tj ET`;
    kids.push(`${objects.length + 1} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${count} /Kids [${kids.join(' ')}] >>`;
  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, k) => {
    const at = out.length;
    out += `${k + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}

/** The two-page scan of the fixtures, its second page in a compression nothing reads: a damaged page. */
export function damagedScan(): Buffer {
  const file = readFileSync(new URL('../../../tests/fixtures/create/scan-2pages.tiff', import.meta.url));
  const first = file.readUInt32LE(4);
  const second = file.readUInt32LE(first + 2 + 12 * file.readUInt16LE(first));
  for (let k = 0; k < file.readUInt16LE(second); k += 1) {
    const tag = second + 2 + 12 * k;
    if (file.readUInt16LE(tag) === 259) file.writeUInt16LE(9_999, tag + 8);
  }
  return file;
}

interface Doc {
  page_count(): number;
  page_size(index: number): ArrayLike<number>;
  metadata(): unknown;
  extract_text(index: number): string;
  call(op: string, args: string, blobs: Uint8Array[]): { json: string; blobs: Uint8Array[] };
  render_page(index: number, scale: number): { width: number; height: number; rgba: Uint8Array };
  free(): void;
}

const u32 = (n: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(n);
  return bytes;
};

/** The engine's calls as the desktop host answers them (`src-tauri/src/core_bridge.rs`). */
async function engine() {
  const module = await core();
  const open = (bytes: Uint8Array) => module.Document.open(bytes) as unknown as Doc;
  const docs = new Map<number, Doc>();
  let next = 1;
  const answer = (cmd: string, headers: Record<string, string>, body: Buffer): Buffer | string => {
    if (cmd === 'doc_open') {
      docs.set(next, open(new Uint8Array(body)));
      return JSON.stringify(next++);
    }
    if (cmd === 'core_call') {
      const length = body.readUInt32LE(0);
      const json = body.subarray(4, 4 + length).toString();
      const blobs: Uint8Array[] = [];
      let at = 8 + length;
      for (let left = body.readUInt32LE(4 + length); left > 0; left -= 1) {
        const size = body.readUInt32LE(at);
        blobs.push(new Uint8Array(body.subarray(at + 4, at + 4 + size)));
        at += 4 + size;
      }
      const op = headers['x-warraq-op'] ?? '';
      const handle = headers['x-warraq-handle'];
      const reply = handle ? docs.get(Number(handle))!.call(op, json, blobs) : module.call_static(op, json, blobs);
      const text = Buffer.from(reply.json);
      return Buffer.concat([u32(text.length), text, u32(reply.blobs.length), ...reply.blobs.flatMap((blob) => [u32(blob.length), Buffer.from(blob)])]);
    }
    const args = JSON.parse(body.toString() || '{}') as { handle: number; index: number; scale: number };
    const doc = docs.get(args.handle);
    if (!doc) return 'null';
    if (cmd === 'doc_page_count') return JSON.stringify(doc.page_count());
    if (cmd === 'doc_page_size') return JSON.stringify([...Array.from(doc.page_size(args.index))]);
    if (cmd === 'doc_page_sizes') return JSON.stringify(Array.from({ length: doc.page_count() }, (_, index) => Array.from(doc.page_size(index))));
    if (cmd === 'doc_metadata') return JSON.stringify(doc.metadata());
    if (cmd === 'doc_render_page') {
      const page = doc.render_page(args.index, args.scale);
      return Buffer.concat([u32(page.width), u32(page.height), Buffer.from(page.rgba)]);
    }
    return 'null';
  };
  /** The page numbers a file holds, in order. */
  const pagesOf = (bytes: Buffer) => {
    const doc = open(new Uint8Array(bytes));
    try {
      return Array.from({ length: doc.page_count() }, (_, k) => Number(/Page\s*(\d+)/.exec(doc.extract_text(k))?.[1] ?? 0));
    } finally {
      doc.free();
    }
  };
  return { answer, pagesOf };
}

export interface Quick {
  /** The page numbers of each file written, in the order written. */
  written: number[][];
  names: string[];
  /** Holds back the writing of a file from here on, until called again with false. */
  hold(on: boolean): void;
}

/** The quick window on `files`, at `tool`. */
export async function openQuick(page: Page, lang: Lang, tool: string, files: Record<string, Buffer>): Promise<Quick> {
  const { answer, pagesOf } = await engine();
  const sources = new Map(Object.entries(files));
  const quick: Quick = {
    written: [],
    names: [],
    hold: (on) => {
      if (on) gate = new Promise((resolve) => (release = resolve));
      else release();
    },
  };
  let release = () => {};
  let gate: Promise<void> = Promise.resolve();
  await page.route('**/__host/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cmd = url.pathname.split('/').pop()!;
    const body = request.postDataBuffer() ?? Buffer.alloc(0);
    try {
      let reply: Buffer | string;
      if (cmd === 'read') reply = sources.get(url.searchParams.get('name')!)!;
      else if (cmd === 'write') {
        await gate;
        quick.written.push(pagesOf(body));
        quick.names.push(url.searchParams.get('name')!);
        reply = 'null';
      } else reply = answer(cmd, request.headers(), body);
      await route.fulfill({ contentType: typeof reply === 'string' ? 'application/json' : 'application/octet-stream', body: reply });
    } catch (error) {
      await route.fulfill({ contentType: 'text/plain', body: String((error as Error)?.message ?? error) });
    }
  });
  await page.addInitScript(
    ({ language, given, tool: named }) => {
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang: language, theme: 'light' }));
      const w = window as unknown as Record<string, unknown>;
      const closed: string[] = [];
      w.__closed = closed;
      const ask = async (cmd: string, body?: BodyInit, headers?: Record<string, string>) => {
        const reply = await fetch(`/__host/${cmd}`, { method: 'POST', body, headers });
        const kind = reply.headers.get('content-type') ?? '';
        if (kind.startsWith('text/plain')) throw await reply.text();
        return kind.startsWith('application/json') ? reply.json() : reply.arrayBuffer();
      };
      let next = 1;
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'quick' } },
        transformCallback: () => next++,
        unregisterCallback: () => undefined,
        async invoke(cmd: string, args: unknown, options?: { headers?: Record<string, string> }) {
          if (cmd === 'quick_job') return { tool: named, files: given };
          if (cmd === 'quick_close') closed.push(cmd);
          if (cmd === 'read_file_bytes') return ask(`read?name=${encodeURIComponent((args as { path: string }).path.split('/').pop()!)}`);
          if (cmd === 'batch_write') {
            const name = options!.headers!['x-warraq-name']!;
            await ask(`write?name=${name}`, args as BodyInit);
            return `/files/${decodeURIComponent(name)}`;
          }
          if (cmd.startsWith('doc_') || cmd === 'core_call') {
            const raw = args instanceof Uint8Array || args instanceof ArrayBuffer;
            return ask(cmd, raw ? (args as BodyInit) : JSON.stringify(args), options?.headers);
          }
          if (cmd === 'core_version') return '1';
          if (cmd === 'core_engine') return 'pdfium+hayro';
          return null;
        },
      };
    },
    { language: lang, tool, given: [...sources].map(([name, bytes]) => ({ name, path: `/files/${name}`, size: bytes.length })) },
  );
  await page.goto('/?quick=1');
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await expect(page.locator('.quick-do')).toBeVisible();
  return quick;
}

export const runButton = (page: Page) => page.locator('.quick-do');
export const summary = (page: Page) => page.locator('.quick-summary');
export const closed = (page: Page) => page.evaluate(() => (window as unknown as { __closed: string[] }).__closed.length);
