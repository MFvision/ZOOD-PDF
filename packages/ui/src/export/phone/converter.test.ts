import { existsSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { strFromU8, unzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { PHONE_CONVERTER, phoneConverter } from '../../../vite/phoneConverter';
import { createRuntime, handleRequest } from '../../core/handlers';
import type { CoreRequest } from '../../core/protocol';
import type { CoreModule } from '../../core/types';
import { legacyOfficePage } from '../../peek/legacy';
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
  startCreate(name: string, bytes: ArrayBuffer): void;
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

type Serve = (step: Step) => Served | Promise<Served>;

async function run(phone: Converter, request: PhoneRequest, serve: Serve) {
  phone.start(JSON.stringify(request));
  return (await carry(phone, serve)).bytes;
}

/** Carries what the converter asks, as the app does; `serve` is the core. */
async function carry(phone: Converter, serve: Serve): Promise<Extract<Step, { kind: 'done' }>> {
  for (;;) {
    // The app's engine runs the promises on when its call returns.
    await new Promise((resolve) => setImmediate(resolve));
    const step = phone.next();
    if (!step) throw new Error('nothing is asked and nothing is done');
    if (step.kind === 'done') return step;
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
      ['../export/arabic-table', 'xlsx', false],
      ['../mixed-lines/set-from-the-left', 'docx', false],
      ['../mixed-lines/set-from-the-left', 'docx', true],
      ['../mixed-lines/set-from-the-left', 'pptx', false],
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
        if (file.endsWith('set-from-the-left')) {
          // Row L129: after an Arabic word Word and PowerPoint show "2026-05-14" from its other end, unless the sign for it is there.
          const made = Object.entries(one).flatMap(([path, bytes]) => (/document\.xml$|slides\/slide\d+\.xml$/.test(path) ? [strFromU8(bytes)] : [])).join('');
          expect(made).toContain('\u200E2026-05-14');
          return;
        }
        if (!file.endsWith('arabic-table')) return;
        // Row J14: the table stood back to front, a deduction was text and 00123 was 123.
        // The same page and cells are in the app's own ExportTests.
        const sheet = strFromU8(one['xl/worksheets/sheet1.xml']!);
        expect(sheet).toContain('rightToLeft="1"');
        const cells = [...sheet.matchAll(/<c r="([A-F]4)"[^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g)];
        expect(cells.map(([, at, number, text]) => [at, number ? Number(number) : text])).toEqual([
          ['A4', 1], ['B4', 'سارة العتيبي'], ['C4', '00123'], ['D4', 5000.5], ['E4', -100], ['F4', 'أجهزة مكتبية للفرع الرئيسي في الرياض حسب العقد'],
        ]);
      });
    }

    /** A PDF of a file, made as the app makes it, and what its pages read as. */
    async function created(name: string, bytes: Uint8Array) {
      const asked: string[] = [];
      const phone = converter();
      phone.startCreate(name, bytes.slice().buffer as ArrayBuffer);
      const done = await carry(phone, (step) => {
        asked.push(step.kind);
        switch (step.kind) {
          case 'static': {
            const reply = module.call_static(step.op, step.args, step.blobs.map((b) => new Uint8Array(b)));
            return { json: reply.json, blobs: reply.blobs.map((b) => (b as Uint8Array).slice().buffer as ArrayBuffer) };
          }
          case 'fonts': {
            const files = ['tests/fonts/Amiri-Regular.ttf', 'tests/fonts/Cairo-Variable.ttf', 'tests/fonts/Inter-Variable.ttf', 'packages/ui/public/fonts/NotoSansSymbols2-Subset.ttf'];
            return { json: '["Amiri","Cairo","Inter","NotoSansSymbols2"]', blobs: files.map((f) => new Uint8Array(readFileSync(root + f)).slice().buffer) };
          }
          case 'font':
          case 'picture':
            return { json: '{}' };
          default:
            throw new Error(`not asked: ${step.kind}`);
        }
      });
      const doc = openDoc(module, done.bytes!);
      const text: string[] = [];
      for (let k = 0; k < doc.pageCount; k += 1) text.push(await doc.extract_text(k));
      return { text: text.join('\n').replace(/\s+/g, ' '), left: done.left, asked };
    }

    it('makes a PDF of a text file whose Arabic reads back, saved as UTF-8 or by an older Windows', async () => {
      const words = 'مرحبا بكم في زود\r\nالسطر الثاني: 2026';
      // Windows-1256, letter by letter: what Notepad on an Arabic Windows wrote.
      const page = new TextDecoder('windows-1256').decode(Uint8Array.from({ length: 256 }, (_, k) => k));
      const windows = Uint8Array.from(words, (c) => page.indexOf(c));
      for (const bytes of [new TextEncoder().encode(words), windows]) {
        const { text } = await created('note.txt', bytes);
        expect(text).toContain('مرحبا بكم في زود');
        expect(text).toContain('السطر الثاني: 2026');
      }
    });

    for (const [path, says] of [
      ['tests/corpus/convert/letter-ar.docx', 'شركة الأفق للتطوير العقاري'],
      ['tests/corpus/convert/employees.xlsx', 'خالد عبدالرحمن الدوسري'],
      ['tests/corpus/convert/report-ar.pptx', '(27/01/2026 - 27/01/2027)'],
      ['tests/fixtures/create/legacy-1256.html', 'مرحبا بكم في'],
    ] as const) {
      it(`makes a PDF of ${path} that reads back`, { timeout: 120_000 }, async () => {
        const { text, left } = await created(path.split('/').at(-1)!, new Uint8Array(readFileSync(root + path)));
        expect(text).toContain(says);
        expect(left).toEqual({ pictures: 0, letters: 0, truncated: false });
      });
    }

    it('makes a PDF of every sheet of an .xls, in the words the sheets have', { timeout: 120_000 }, async () => {
      const { text, left } = await created('budget-ar.xls', new Uint8Array(readFileSync(root + 'tests/fixtures/legacy/budget-ar.xls')));
      const page = legacyOfficePage(new Uint8Array(readFileSync(root + 'tests/fixtures/legacy/budget-ar.xls')));
      const sheets = [...page.matchAll(/<h2[^>]*>([^<]+)</g)].map((found) => found[1]!);
      expect(sheets.length).toBeGreaterThan(1);
      for (const part of [...sheets, 'الرواتب']) expect(text).toContain(part);
      expect(left).toEqual({ pictures: 0, letters: 0, truncated: false });
    });

    it('says when a file is not one it can read', async () => {
      await expect(created('note.txt', Uint8Array.from([0, 1, 2, 3]))).rejects.toThrow('E_CREATE');
    });
  });
});
