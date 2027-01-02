import { existsSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { strFromU8, unzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { PHONE_CONVERTER, phoneConverter } from '../../../vite/phoneConverter';
import { createRuntime, handleRequest } from '../../core/handlers';
import type { CoreRequest } from '../../core/protocol';
import type { CoreModule } from '../../core/types';
import { encodePng } from '../png';
import { exportDocument } from '../runExport';
import type { ExportableDocument } from '../runExport';
import type { PhoneRequest, Step } from './converter';

/**
 * The iPhone's converter as the app runs it: the committed file in an engine
 * that has nothing but the language, asked a step at a time the way
 * `OfficeConverter.swift` asks, over the real core. What comes out has to be,
 * part by part, the file the computer makes.
 */
const root = new URL('../../../../../', import.meta.url).pathname;
const wasmDir = new URL('../../core-wasm/', import.meta.url);
const haveCore = existsSync(new URL('warraq_core_bg.wasm', wasmDir));

interface Converter {
  start(json: string): void;
  next(): Step | null;
  answer(id: number, json: string, blobs: ArrayBuffer[]): void;
  refuse(id: number, message: string): void;
}

interface Served {
  json: string;
  blobs?: ArrayBuffer[];
}

function converter(): Converter {
  const context = createContext({ hostPng: (w: number, h: number, rgba: Uint8Array, dpi: number) => encodePng(w, h, rgba, dpi).buffer });
  return runInContext(`${readFileSync(PHONE_CONVERTER, 'utf8')}\nZoodConverter`, context) as Converter;
}

/** Carries what the converter asks, as the app does; `serve` is the core. */
async function run(phone: Converter, request: PhoneRequest, serve: (step: Step) => Served | Promise<Served>) {
  phone.start(JSON.stringify(request));
  for (;;) {
    // The app's engine runs the promises on when its call returns.
    await new Promise((resolve) => setImmediate(resolve));
    const step = phone.next();
    if (!step) throw new Error('nothing is asked and nothing is done');
    if (step.kind === 'done') return step.bytes;
    if (step.kind === 'failed') throw new Error(step.message);
    try {
      const { json, blobs = [] } = await serve(step);
      phone.answer(step.id, json, blobs);
    } catch (error) {
      phone.refuse(step.id, String((error as Error).message));
    }
  }
}

function openDoc(module: CoreModule, bytes: Uint8Array): ExportableDocument {
  const runtime = createRuntime(module, { kind: 'wasm', version: module.version() });
  const ask = <T>(request: Record<string, unknown>): T => handleRequest(runtime, { id: 0, ...request } as unknown as CoreRequest).result as T;
  const { doc, pageCount, pageSizes } = ask<{ doc: number; pageCount: number; pageSizes: [number, number][] }>({ kind: 'open', bytes: bytes.slice().buffer });
  return {
    pageCount,
    pageSizes,
    extract_text: async (index: number) => ask({ kind: 'extract_text', doc, index }),
    text_lines: async (index: number) => ask({ kind: 'text_lines', doc, index }),
    paragraphs: async (index: number) => ask({ kind: 'paragraphs', doc, index }),
    render_page: async (index: number, scale: number) => ask({ kind: 'render_page', doc, index, scale }),
    call: async <T>(op: string, args: unknown = {}) => {
      const reply = ask<{ json: string; blobs: ArrayBuffer[] }>({ kind: 'call', doc, op, args: JSON.stringify(args), blobs: [] });
      return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
    },
  } as unknown as ExportableDocument;
}

describe('the iPhone’s converter', () => {
  it('is the export as it is now (pnpm --filter @warraq/ui build:phone-converter)', { timeout: 60_000 }, async () => {
    expect(readFileSync(PHONE_CONVERTER, 'utf8') === (await phoneConverter())).toBe(true);
  });

  it('says what the core refused, and starts again after it', async () => {
    const phone = converter();
    const request: PhoneRequest = { format: 'docx', textOnly: true, name: 'a.pdf', pageSizes: [[595, 842]], pageLabels: ['Page 1'] };
    const refused = () => {
      throw new Error('E_PAGE: no such page');
    };
    await expect(run(phone, request, refused)).rejects.toThrow('E_PAGE: no such page');
    const empty = (step: Step) => ({ json: step.kind === 'call' ? '{"lines":[],"items":[]}' : step.kind === 'text' ? '""' : '[]' });
    // No text at all: no file, and the app says so.
    expect(await run(phone, request, empty)).toBeNull();
  });

  it('keeps a code’s zeros, and reads amounts as the computer does: brackets, currency, %, Persian digits, direction marks', async () => {
    const codes = ['00123', '0551234', '007'];
    const amounts: [string, number][] = [['(1,234.50)', -1234.5], ['$12,000', 12000], ['3.50 ر.س', 3.5], ['%15', 0.15], ['− 42', -42], ['۱۲۳', 123], ['\u200F1,250\u200F', 1250]];
    const items = [...codes, ...amounts.map(([text]) => text)].map((text) => ({ kind: 'line', text, direction: 'ltr', cells: [{ text, x0: 50, x1: 90, direction: 'ltr' }] }));
    const request: PhoneRequest = { format: 'xlsx', textOnly: false, name: 'a.pdf', pageSizes: [[595, 842]], pageLabels: ['Page 1'] };
    const file = await run(converter(), request, () => ({ json: JSON.stringify({ items, lines: [] }) }));
    const sheet = strFromU8(unzipSync(new Uint8Array(file!))['xl/worksheets/sheet1.xml']!);
    for (const code of codes) expect(sheet).toContain(`>${code}</t>`);
    expect([...sheet.matchAll(/<v>([^<]+)<\/v>/g)].map((m) => Number(m[1]))).toEqual(amounts.map(([, value]) => value));
  });

  describe.runIf(haveCore)('on the real core', () => {
    let module: CoreModule;
    beforeAll(async () => {
      const core = await import(/* @vite-ignore */ new URL('warraq_core.js', wasmDir).href);
      await core.default({ module_or_path: readFileSync(new URL('warraq_core_bg.wasm', wasmDir)) });
      module = core as CoreModule;
    });

    for (const [file, format, textOnly] of [
      ['mixed-looks', 'docx', false],
      ['mixed-looks', 'docx', true],
      ['mixed-looks', 'pptx', false],
      ['lined-words', 'docx', false],
      ['lined-words', 'pptx', false],
      ['doc-tables', 'xlsx', false],
    ] as const) {
      it(`makes the computer’s own file: ${file}.pdf to ${format}${textOnly ? ', text only' : ''}`, { timeout: 60_000 }, async () => {
        const doc = openDoc(module, new Uint8Array(readFileSync(`${root}tests/fixtures/convert-quality/${file}.pdf`)));
        const { pageSizes } = doc;
        const pageLabels = pageSizes.map((_, k) => `Page ${k + 1}`);
        const phone = await run(converter(), { format, textOnly, name: `${file}.pdf`, pageSizes, pageLabels }, async (step) => {
          switch (step.kind) {
            case 'call': {
              const { result, blobs } = await doc.call(step.op, JSON.parse(step.args));
              return { json: JSON.stringify(result), blobs };
            }
            case 'paragraphs':
              return { json: JSON.stringify(await doc.paragraphs(step.page)) };
            case 'text':
              return { json: JSON.stringify(await doc.extract_text(step.page)) };
            case 'render': {
              const { width, height, rgba } = await doc.render_page(step.page, step.scale);
              return { json: JSON.stringify({ width, height }), blobs: [rgba.buffer as ArrayBuffer] };
            }
            default:
              throw new Error(`not asked: ${step.kind}`);
          }
        });
        const computer = await exportDocument(doc, { format, dpi: 150, name: `${file}.pdf`, words: textOnly ? 'text' : 'layout', pageLabel: (n) => pageLabels[n - 1]!, pagesWord: '' });

        const [one, other] = [unzipSync(new Uint8Array(phone!)), unzipSync(computer!.bytes)];
        expect(Object.keys(one)).toEqual(Object.keys(other));
        for (const [path, bytes] of Object.entries(other)) expect(strFromU8(one[path]!, true) === strFromU8(bytes, true), path).toBe(true);
      });
    }
  });
});
