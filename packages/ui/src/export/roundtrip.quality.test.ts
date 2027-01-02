import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuntime, handleRequest } from '../core/handlers';
import type { CoreRequest } from '../core/protocol';
import type { CoreModule, TextLineData } from '../core/types';
import { DEFAULT_CREATE_OPTIONS, createPdf } from '../create/createPdf';
import type { CreateEnvironment } from '../create/createPdf';
import { PRESENTATION, SPREADSHEET, WORDPROCESSING, validate } from './ooxml.testing';
import { exportDocument } from './runExport';
import type { ExportRequest, ExportableDocument } from './runExport';
import type { PageItem } from './tables';

/**
 * Fonts and tables through every conversion, on the real core (the WASM
 * build, `pnpm build:core`; skipped without it) and the faces the app
 * carries — what the web and Android builds have; the desktop also finds
 * the computer's own fonts. The files are the made-up ones of
 * `tests/fixtures/convert-quality` (its `make_fixtures.py` says what each
 * holds); `docs/testing/conversion-scores.md` has the scores these keep.
 *
 * `WARRAQ_QUALITY_OUT=<folder>` keeps every file made, to open in Word,
 * Excel and PowerPoint or to draw as pictures; `WARRAQ_QUALITY_EXTRA`, a
 * comma-separated list of `file` (to PDF) or `file.pdf:docx|xlsx|pptx`,
 * converts more files into that folder.
 */
const root = new URL('../../../../', import.meta.url).pathname;
const FIXTURES = `${root}tests/fixtures/convert-quality`;
const wasmDir = new URL('../core-wasm/', import.meta.url);
const haveCore = existsSync(new URL('warraq_core_bg.wasm', wasmDir));
const OUT = process.env.WARRAQ_QUALITY_OUT;

async function loadCore(): Promise<CoreModule> {
  const core = await import(/* @vite-ignore */ new URL('warraq_core.js', wasmDir).href);
  await core.default({ module_or_path: readFileSync(new URL('warraq_core_bg.wasm', wasmDir)) });
  return core as CoreModule;
}

const font = (path: string) => {
  const bytes = readFileSync(path);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

/** The faces the app ships, and no installed ones: as in a browser. */
function environment(module: CoreModule): CreateEnvironment {
  return {
    async callStatic<T>(op: string, args: unknown, blobs: ArrayBuffer[]) {
      const reply = module.call_static(op, JSON.stringify(args), blobs.map((b) => new Uint8Array(b)));
      const result = { result: JSON.parse(reply.json) as T, blobs: reply.blobs.map((b) => (b as Uint8Array).slice().buffer as ArrayBuffer) };
      reply.free();
      return result;
    },
    fonts: async () => [
      { name: 'Amiri', bytes: font(`${root}packages/ui/public/fonts/Amiri-Regular.ttf`) },
      { name: 'Cairo', bytes: font(`${root}packages/ui/public/fonts/Cairo-Variable.ttf`) },
      { name: 'Inter', bytes: font(`${root}packages/ui/public/fonts/Inter-Variable.ttf`) },
      { name: 'NotoSansSymbols2', bytes: font(`${root}packages/ui/public/fonts/NotoSansSymbols2-Subset.ttf`) },
    ],
  };
}

type Open = ExportableDocument & { free(): void };

function openDoc(module: CoreModule, bytes: Uint8Array): Open {
  const runtime = createRuntime(module, { kind: 'wasm', version: module.version() });
  const ask = <T>(request: Record<string, unknown>): T => handleRequest(runtime, { id: 0, ...request } as unknown as CoreRequest).result as T;
  const opened = ask<{ doc: number; pageCount: number; pageSizes: [number, number][] }>({ kind: 'open', bytes: bytes.slice().buffer });
  const doc = opened.doc;
  return {
    pageCount: opened.pageCount,
    pageSizes: opened.pageSizes,
    extract_text: async (index: number) => ask({ kind: 'extract_text', doc, index }),
    text_lines: async (index: number) => ask({ kind: 'text_lines', doc, index }),
    paragraphs: async (index: number) => ask({ kind: 'paragraphs', doc, index }),
    render_page: async (index: number, scale: number) => ask({ kind: 'render_page', doc, index, scale }),
    call: async <T>(op: string, args: unknown = {}) => {
      const reply = ask<{ json: string; blobs: ArrayBuffer[] }>({ kind: 'call', doc, op, args: JSON.stringify(args), blobs: [] });
      return { result: JSON.parse(reply.json) as T, blobs: reply.blobs };
    },
    free: () => void ask({ kind: 'free', doc }),
  } as unknown as Open;
}

const keep = (name: string, bytes: Uint8Array) => {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}`, bytes);
};

let module: CoreModule;

async function toPdf(path: string): Promise<{ bytes: Uint8Array; missingGlyphs: number; pages: number; leftOut: number }> {
  return bytesToPdf(readFileSync(path), path.split('/').pop()!);
}

async function bytesToPdf(source: Uint8Array, name: string): Promise<{ bytes: Uint8Array; missingGlyphs: number; pages: number; leftOut: number }> {
  const result = await createPdf(
    [{ name, bytes: source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer }],
    DEFAULT_CREATE_OPTIONS,
    environment(module),
  );
  const bytes = new Uint8Array(result.bytes);
  keep(`${name}.pdf`, bytes);
  return { bytes, missingGlyphs: result.report.missingGlyphs, pages: result.report.pages, leftOut: result.report.picturesLeftOut };
}

async function fromPdf(bytes: Uint8Array, name: string, format: 'docx' | 'xlsx' | 'pptx', how: Partial<ExportRequest> = {}): Promise<Record<string, string>> {
  const doc = openDoc(module, bytes);
  try {
    const request: ExportRequest = { format, dpi: 72, name, pageLabel: (p) => `Page ${p}`, tableLabel: (t) => `Table ${t}`, pagesWord: 'pages', ...how };
    const result = await exportDocument(doc, request);
    expect(result, `${name} as ${format}`).not.toBeNull();
    keep(`${name}${how.words || how.slides ? '.text' : ''}.${format}`, result!.bytes);
    const parts: Record<string, string> = {};
    for (const [path, data] of Object.entries(unzipSync(result!.bytes))) if (/\.(xml|rels)$/.test(path)) parts[path] = strFromU8(data);
    return parts;
  } finally {
    doc.free();
  }
}

/** The lines of a PDF's pages with what each is set in, and the tables found on them. */
async function readPdf(bytes: Uint8Array): Promise<{ lines: (TextLineData & { page: number })[]; tables: (PageItem & { kind: 'table'; page: number })[]; pages: number }> {
  const doc = openDoc(module, bytes);
  try {
    const lines: (TextLineData & { page: number })[] = [];
    const tables: (PageItem & { kind: 'table'; page: number })[] = [];
    for (let page = 0; page < doc.pageCount; page += 1) {
      const read = await doc.call<{ lines: TextLineData[] }>('export.lines', { page });
      lines.push(...read.result.lines.map((l) => ({ ...l, page })));
      const found = await doc.call<{ items: PageItem[] }>('export.tables', { page });
      for (const item of found.result.items) if (item.kind === 'table') tables.push({ ...item, page });
    }
    return { lines, tables, pages: doc.pageCount };
  } finally {
    doc.free();
  }
}

const fixture = (name: string) => new Uint8Array(readFileSync(`${FIXTURES}/${name}`));
/** The properties of the run that holds `words` in a slide. */
const slideRun = (xml: string, words: string) => new RegExp(`<a:rPr ([^>]*)>((?:(?!</a:rPr>).)*)</a:rPr><a:t>[^<]*${words}`).exec(xml);
/** The properties of the run that holds `words` in a Word document. */
const wordRun = (xml: string, words: string) => new RegExp(`<w:r><w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>(?:(?!</w:r>).)*${words}`).exec(xml)?.[1];

describe.runIf(haveCore)('fonts and tables through a conversion, on the real core', () => {
  beforeAll(async () => {
    module = await loadCore();
  });

  it('keeps more files when asked (WARRAQ_QUALITY_EXTRA)', { timeout: 600_000 }, async () => {
    for (const spec of (process.env.WARRAQ_QUALITY_EXTRA ?? '').split(',').filter(Boolean)) {
      const [path, format] = spec.split(':') as [string, 'docx' | 'xlsx' | 'pptx' | undefined];
      if (format) await fromPdf(new Uint8Array(readFileSync(path)), path.split('/').pop()!, format);
      else await toPdf(path);
    }
  });

  it('writes a table row once in flowing Word, in its table (row H28)', { timeout: 120_000 }, async () => {
    const pdf = new Uint8Array(readFileSync(new URL('../../../../tests/corpus/arabic/realworld/A_arwikibooks_mediawiki_guide_word2007.pdf', import.meta.url)));
    const xml = (await fromPdf(pdf, 'guide.pdf', 'docx', { words: 'text' }))['word/document.xml']!;
    const said = xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]*>/g, '');
    // The page says each once; the table has all but the last, which no cell holds.
    for (const colour of ['#FFFF00', '#FFFF33', '#FFFFCC', '#FFFFFF', 'a_{i,j}']) expect(said.split(colour).length - 1, colour).toBe(1);
  });

  describe('PowerPoint to PDF', () => {
    let pdf: Awaited<ReturnType<typeof readPdf>>;
    let made: Awaited<ReturnType<typeof toPdf>>;
    beforeAll(async () => {
      made = await toPdf(`${FIXTURES}/deck-fonts.pptx`);
      pdf = await readPdf(made.bytes);
    }, 120_000);
    const line = (words: string) => pdf.lines.find((l) => l.text.includes(words))!;

    it('makes a page of each slide with every letter drawn', () => {
      expect(made.pages).toBe(4);
      expect(made.missingGlyphs).toBe(0);
    });

    it('sets each text in a face of the kind its font is: book for book, sans for sans, by script', () => {
      // The theme's heading face is Georgia, its body face Verdana; Arabic: Traditional Arabic and Tahoma.
      expect(line('Quarterly Review').font?.family).toBe('Amiri');
      expect(line('Revenue grew in every region').font?.family).toBe('Inter');
      expect(line('مراجعة الربع الثالث').font?.family).toBe('Amiri');
      expect(line('ارتفعت الإيرادات').font?.family).toBe('Cairo');
      // Named on the runs: Times New Roman, Sakkal Majalla (cs), Tahoma (cs), and Arial in the table.
      expect(line('Times heading at thirty-two').font?.family).toBe('Amiri');
      expect(line('عنوان بخط').font?.family).toBe('Amiri');
      expect(line('فقرة عربية بخط').font?.family).toBe('Cairo');
      expect(line('Riyadh').font?.family).toBe('Inter');
      // There is no monospaced face in the app: Courier New is set in the Latin sans.
      expect(line('Courier body at eighteen').font?.family).toBe('Inter');
    });

    it('keeps the sizes', () => {
      expect(line('Quarterly Review').size).toBeCloseTo(44, 0);
      expect(line('Revenue grew in every region').size).toBeCloseTo(32, 0);
      expect(line('Second level, bold and italic').size).toBeCloseTo(28, 0);
      expect(line('Times heading at thirty-two').size).toBeCloseTo(32, 0);
      expect(line('Courier body at eighteen').size).toBeCloseTo(18, 0);
      expect(line('عنوان بخط').size).toBeCloseTo(30, 0);
      expect(line('Riyadh').size).toBeCloseTo(14, 0);
    });

    it('draws the slide’s tables as tables: rows, columns, right to left', () => {
      const [english, arabic] = pdf.tables.filter((t) => t.page === 3);
      expect(english!.rows).toHaveLength(4);
      expect(english!.rows[1]!.map((c) => c?.text)).toEqual(['Riyadh', '42', '1,250,000.50']);
      // 2.4, 1.2 and 2.4 inches of six: the middle column half the others.
      expect(english!.widths[1]! / english!.widths[0]!).toBeCloseTo(0.5, 1);
      expect(arabic).toMatchObject({ direction: 'rtl' });
      expect(arabic!.rows).toHaveLength(3);
      // Left to right as drawn: the first column, الفرع, is the right one.
      expect(arabic!.rows[0]!.map((c) => c?.text)).toEqual(['المبيعات', 'الموظفون', 'الفرع']);
    });
  });

  describe('charts on slides to PDF', () => {
    let made: Awaited<ReturnType<typeof toPdf>>;
    let pdf: Awaited<ReturnType<typeof readPdf>>;
    let doc: Open;
    beforeAll(async () => {
      made = await toPdf(`${root}tests/fixtures/create/charts.pptx`);
      pdf = await readPdf(made.bytes);
      doc = openDoc(module, made.bytes);
    }, 120_000);
    afterAll(() => doc?.free());
    const words = (slide: number) => pdf.lines.filter((l) => l.page === slide - 1).map((l) => l.text);
    const all = (slide: number) => words(slide).join(' | ');
    /** How many dots of the slide are of each colour: what a bar or a slice covers. */
    const dots = async (slide: number, ...colors: string[]): Promise<number[]> => {
      const image = await doc.render_page(slide - 1, 1);
      const data = image.rgba;
      return colors.map((color) => {
        const [r, g, b] = [0, 2, 4].map((k) => parseInt(color.slice(k, k + 2), 16)) as [number, number, number];
        let count = 0;
        for (let k = 0; k < data.length; k += 4) if (Math.abs(data[k]! - r) + Math.abs(data[k + 1]! - g) + Math.abs(data[k + 2]! - b) < 12) count += 1;
        return count;
      });
    };
    /** The first four accents of the slides' theme. */
    const [BLUE, RED, GREEN, PURPLE] = ['4f81bd', 'c0504d', '9bbb59', '8064a2'] as const;

    it('leaves none out, and draws every letter', () => {
      expect(made).toMatchObject({ pages: 8, leftOut: 0, missingGlyphs: 0 });
    });

    it('still makes the PDF when an axis has limits that leave no room: one such chart lost the whole presentation', async () => {
      const parts = unzipSync(readFileSync(`${root}tests/fixtures/create/charts.pptx`));
      for (const name of Object.keys(parts).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n))) {
        parts[name] = strToU8(strFromU8(parts[name]!).replace(/(<c:valAx>.*?<c:scaling>).*?(<\/c:scaling>)/s, '$1<c:max val="5"/><c:min val="5"/>$2'));
      }
      expect(await bytesToPdf(zipSync(parts), 'damaged.pptx')).toMatchObject({ pages: 8, leftOut: 0 });
    }, 120_000);

    it('writes a chart’s own words: its title, its axes and their names, its series and its numbers', () => {
      for (const said of ['Sales by quarter', 'Thousand riyals', 'Quarter of 2026', 'Riyadh', 'Jeddah', 'Q1', 'Q4', '1,850', '2,400', '1,300', '3,000']) expect(all(1)).toContain(said);
      for (const said of ['Retail', 'Leasing', 'Projects', 'Income', 'Costs', '-40', '60']) expect(all(2)).toContain(said);
      for (const said of ['Jan', 'Jun', 'Visitors', 'Orders', '7.0']) expect(all(3)).toContain(said);
      for (const said of ['Residential', 'Land', '45%', '25%', '20%', '10%']) expect(all(4)).toContain(said);
      for (const said of ['Done', 'Left', 'Owned', 'Rented', '2023', '2026', '40']) expect(all(5)).toContain(said);
      for (const said of ['Villas', 'Flats', '350']) expect(all(6)).toContain(said);
      for (const said of ['Yes', 'No', 'North', 'South', '100%', 'Units', 'Margin', '35%', '160']) expect(all(8)).toContain(said);
    });

    it('draws bars and slices as large as their numbers', async () => {
      const [riyadh, jeddah] = await dots(1, BLUE, RED);
      expect(riyadh! / jeddah!).toBeCloseTo(6350 / 4150, 1);
      const [income, costs] = await dots(2, '0b7a75', 'c1440e');
      expect(income! / costs!).toBeCloseTo(135 / 85, 1);
      const slices = await dots(4, BLUE, RED, GREEN, PURPLE);
      const whole = slices.reduce((sum, n) => sum + n, 0);
      expect(whole).toBeGreaterThan(20_000);
      [0.45, 0.25, 0.2, 0.1].forEach((share, k) => expect(slices[k]! / whole).toBeCloseTo(share, 1));
    });

    it('keeps an Arabic chart right to left: the first month at the right', () => {
      const at = (word: string) => pdf.lines.find((l) => l.page === 6 && l.text.includes(word))!.x;
      expect(all(7)).toContain('المبيعات بآلاف الريالات');
      for (const said of ['الرياض', 'جدة', '400']) expect(all(7)).toContain(said);
      expect(at('يناير')).toBeGreaterThan(at('فبراير'));
      expect(at('فبراير')).toBeGreaterThan(at('مارس'));
      // The axis of the numbers starts where the months do.
      expect(at('400')).toBeGreaterThan(at('يناير'));
    });
  });

  describe('PDF to PowerPoint', () => {
    let parts: Record<string, string>;
    beforeAll(async () => {
      parts = await fromPdf(fixture('deck-fonts.pdf'), 'deck-fonts.pdf', 'pptx');
    }, 120_000);
    const slide = (n: number) => parts[`ppt/slides/slide${n}.xml`]!;

    it('writes parts PowerPoint accepts', () => {
      for (const [path, xml] of Object.entries(parts)) expect(validate(xml, PRESENTATION), path).toEqual([]);
    });

    it('names each text’s own family, for Latin and for Arabic letters', () => {
      expect(slideRun(slide(1), 'Quarterly Review')![2]).toContain('<a:latin typeface="Liberation Serif"/>');
      expect(slideRun(slide(1), 'Revenue grew in every region')![2]).toContain('<a:latin typeface="Liberation Sans"/>');
      expect(slideRun(slide(2), 'Times heading at thirty-two')![2]).toContain('<a:latin typeface="Liberation Serif"/>');
      expect(slideRun(slide(2), 'Courier body at eighteen')![2]).toContain('<a:latin typeface="Liberation Mono"/>');
      expect(slideRun(slide(2), 'عنوان بخط')![2]).toContain('<a:cs typeface="Amiri"/>');
      expect(slideRun(slide(2), 'فقرة عربية بخط')![2]).toContain('<a:cs typeface="Noto Sans Arabic"/>');
    });

    it('keeps each paragraph’s own size, weight, slant, colour and direction', () => {
      expect(slideRun(slide(1), 'Quarterly Review')![1]).toContain('sz="4400"');
      // Not the 44 points of the title the editor joins them to.
      expect(slideRun(slide(1), 'Revenue grew in every region')![1]).toContain('sz="3200"');
      expect(slideRun(slide(1), 'Revenue grew in every region')![1]).not.toMatch(/ [bi]="1"/);
      expect(slideRun(slide(1), 'Second level, bold and italic')![1]).toMatch(/sz="2800" b="1" i="1"/);
      const heading = slideRun(slide(2), 'Times heading at thirty-two')!;
      expect(heading[1]).toMatch(/sz="3200" b="1"/);
      expect(heading[2]).toMatch(/<a:srgbClr val="C[0-9A-F]3[0-9A-F]2[0-9A-F]"\/>/);
      expect(slideRun(slide(2), 'عنوان بخط')![1]).toMatch(/lang="ar-SA" sz="3000" b="1"/);
      expect(slide(2)).toMatch(/<a:pPr algn="r" rtl="1">(?:(?!<\/a:p>).)*عنوان بخط/);
    });

    it('keeps the lines of a paragraph in one text box', () => {
      // The Courier paragraph wraps onto a second line: one box, not two.
      expect(slide(2)).toMatch(/Courier body at eighteen(?:(?!<\/p:sp>).)*<a:br>(?:(?!<\/p:sp>).)*ones\./);
    });

    it('makes the slide’s tables tables again', () => {
      const tables = slide(4).match(/<a:tbl>.*?<\/a:tbl>/g)!;
      expect(tables).toHaveLength(2);
      const [english, arabic] = tables;
      expect(english!.match(/<a:tr /g)).toHaveLength(4);
      expect(english!.match(/<a:gridCol /g)).toHaveLength(3);
      expect(english).toMatch(/<a:t>Riyadh<\/a:t>(?:(?!<\/a:tr>).)*<a:t>42<\/a:t>(?:(?!<\/a:tr>).)*<a:t>1,250,000\.50<\/a:t>/);
      expect(arabic).toContain('<a:tblPr rtl="1"/>');
      expect(arabic!.match(/<a:tr /g)).toHaveLength(3);
      // Where the page drew them. LibreOffice, which printed this PDF, does
      // not mirror a slide's right-to-left table: المبيعات is the right
      // column on the page, so it is the first of the right-to-left table.
      expect(arabic).toMatch(/<a:t>المبيعات<\/a:t>(?:(?!<\/a:tr>).)*<a:t>الموظفون<\/a:t>(?:(?!<\/a:tr>).)*<a:t>الفرع<\/a:t>/);
      // Their text is not also in loose boxes.
      expect(slide(4).replace(/<a:tbl>.*?<\/a:tbl>/g, '')).not.toContain('Riyadh');
    });
  });

  describe('Word tables to PDF', () => {
    let pdf: Awaited<ReturnType<typeof readPdf>>;
    let made: Awaited<ReturnType<typeof toPdf>>;
    beforeAll(async () => {
      made = await toPdf(`${FIXTURES}/doc-tables.docx`);
      pdf = await readPdf(made.bytes);
    }, 120_000);
    const table = (words: string) => pdf.tables.find((t) => t.rows.some((row) => row.some((c) => c?.text.includes(words))))!;

    it('keeps a cell merged down two rows as one cell, and one merged across three columns', () => {
      const merged = table('Qassim');
      expect(merged.rows).toHaveLength(5);
      expect(merged.rows[0]!.map((c) => c?.text)).toEqual(['Region', 'Branch', 'Staff', 'Sales (SR)']);
      expect(merged.rows[1]![0]).toMatchObject({ text: 'Central', rows: 2 });
      expect(merged.rows[2]![0]).toBeNull();
      expect(merged.rows[4]![0]).toMatchObject({ text: 'Total', columns: 3 });
      expect(merged.rows[4]![3]).toMatchObject({ text: '2,541,300.50' });
    });

    it('keeps a right-to-left table right to left', () => {
      const rtl = table('الدمام');
      expect(rtl.direction).toBe('rtl');
      expect(rtl.rows).toHaveLength(4);
      expect(rtl.rows[0]!.map((c) => c?.text)).toEqual(['المبيعات', 'الموظفون', 'الفرع']);
    });

    it('draws the table inside a cell as rows and columns', () => {
      const nested = table('Inner A1');
      expect(nested.rows).toHaveLength(2);
      expect(nested.rows[0]!.map((c) => c?.text)).toEqual(['Outer left cell', 'Inner A1', 'Inner B1']);
      expect(nested.rows[0]![0]!.rows).toBe(2);
      expect(nested.rows[1]!.slice(1).map((c) => c?.text)).toEqual(['Inner A2', 'Inner B2']);
    });

    it('runs the long table over the pages with every row, its header on each', () => {
      const headers = pdf.lines.filter((l) => l.text.trim() === 'Amount');
      expect(headers.length).toBeGreaterThanOrEqual(2);
      expect(new Set(headers.map((l) => l.page)).size).toBe(headers.length);
      expect(pdf.lines.some((l) => l.text.includes('Item number 60'))).toBe(true);
      // Three pages in Word; here the rows are a little taller. Never more than four.
      expect(pdf.pages).toBeLessThanOrEqual(4);
    });

    it('sets Arial in the Latin sans for English and the Arabic sans for Arabic', () => {
      expect(pdf.lines.find((l) => l.text.includes('Riyadh'))!.font?.family).toBe('Inter');
      expect(pdf.lines.find((l) => l.text.includes('الدمام'))!.font?.family).toBe('Cairo');
      expect(made.missingGlyphs).toBe(0);
    });

    it('comes back from the PDF as Word tables, the header’s text still white', async () => {
      const parts = await fromPdf(made.bytes, 'doc-tables.docx.pdf', 'docx');
      for (const [path, xml] of Object.entries(parts)) expect(validate(xml, WORDPROCESSING), path).toEqual([]);
      const xml = parts['word/document.xml']!;
      const merged = xml.match(/<w:tbl>.*?<\/w:tbl>/g)!.find((t) => t.includes('Qassim'))!;
      expect(merged).toContain('<w:vMerge w:val="restart"/>');
      expect(merged).toContain('<w:gridSpan w:val="3"/>');
      expect(wordRun(merged, 'Region')).toMatch(/<w:color w:val="F[0-9A-F]F[0-9A-F]F[0-9A-F]"\/>/);
    }, 120_000);
  });

  describe('underlined and crossed-out words', () => {
    const made: Record<string, string> = {};
    let doc: Open;
    beforeAll(async () => {
      const bytes = fixture('lined-words.pdf');
      doc = openDoc(module, bytes);
      made.word = (await fromPdf(bytes, 'lined-words.pdf', 'docx'))['word/document.xml']!;
      made.flowing = (await fromPdf(bytes, 'lined-words.pdf', 'docx', { words: 'text' }))['word/document.xml']!;
      made.slide = (await fromPdf(bytes, 'lined-words.pdf', 'pptx'))['ppt/slides/slide1.xml']!;
      made.bare = (await fromPdf(bytes, 'lined-words.pdf', 'pptx', { slides: 'text' }))['ppt/slides/slide1.xml']!;
    }, 120_000);
    afterAll(() => doc?.free());

    for (const name of ['word', 'flowing', 'slide', 'bare'] as const) {
      const word = name === 'word' || name === 'flowing';
      /** The lines through and under the run of exactly these words. */
      const lines = (words: string) => {
        const found = new RegExp(word ? `<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?(?:<w:br/>)?<w:t[^>]*>\\s?${words}\\s?</w:t>` : `<a:rPr ([^>]*)>(?:(?!</a:rPr>).)*</a:rPr><a:t>\\s?${words}\\s?</a:t>`).exec(made[name]!);
        expect(found, words).not.toBeNull();
        const has = found![1] ?? '';
        return `${/<w:u w:val="single"\/>| u="sng"/.test(has) ? 'under' : ''}${/<w:strike\/>| strike="sngStrike"/.test(has) ? 'through' : ''}`;
      };

      it(`${name}: keep their lines, in English and in Arabic, and the words beside them have none`, () => {
        expect(lines('Terms of the visit')).toBe('under');
        expect(lines('Thursday noon')).toBe('under');
        expect(lines('and not on')).toBe('');
        expect(lines('Friday')).toBe('through');
        expect(lines('signed and stamped by the landlord')).toBe('under');
        expect(lines('before the end.')).toBe('');
        expect(lines('الخميس ظهرا')).toBe('under');
        expect(lines('وليس')).toBe('');
        expect(lines('الجمعة')).toBe('through');
      });

      it(`${name}: a table’s rules and a line to write on are no underline`, () => {
        expect(lines('Name: Ahmed')).toBe('');
        for (const plain of ['Riyals', 'Old fee', 'New fee']) expect(lines(plain)).toBe('');
        expect([lines('Fee'), lines('900'), lines('750')]).toEqual(['under', 'through', 'under']);
      });
    }

    it('takes the lines out of the page’s picture behind text that has them, and no other line', async () => {
      const dark = async (wordLines: boolean) => {
        const { result, blobs } = await doc.call<{ width: number; height: number }>('export.picture', { page: 0, scale: 2, wordLines });
        const rgba = new Uint8Array(blobs[0]!);
        // A dot at x, y points from the top-left corner, or just over or under it.
        return (x: number, y: number) => [-1, 0, 1].some((d) => rgba[((Math.round(y * 2) + d) * result.width + Math.round(x * 2)) * 4]! < 128);
      };
      const line = async (words: string) => (await doc.call<{ lines: TextLineData[] }>('export.lines', { page: 0 })).result.lines.find((l) => l.text.includes(words))!;
      const [kept, taken] = [await dark(true), await dark(false)];
      const title = await line('Terms');
      const under: [number, number] = [title.x + 30, title.y + title.height / 1.2 + 1.3];
      expect([kept(...under), taken(...under)]).toEqual([true, false]);
      const name = await line('Ahmed');
      const rule = Array.from({ length: 10 }, (_, k): [number, number] => [name.x + 300, name.y + name.height / 1.2 + k]);
      expect(rule.some((at) => kept(...at))).toBe(true);
      expect(rule.map((at) => taken(...at))).toEqual(rule.map((at) => kept(...at)));
    });
  });

  describe('lines that are not all words’ own', () => {
    const made: Record<string, string> = {};
    let doc: Open;
    beforeAll(async () => {
      const bytes = fixture('lined-form.pdf');
      doc = openDoc(module, bytes);
      made.word = (await fromPdf(bytes, 'lined-form.pdf', 'docx'))['word/document.xml']!;
      made.flowing = (await fromPdf(bytes, 'lined-form.pdf', 'docx', { words: 'text' }))['word/document.xml']!;
      made.slide = (await fromPdf(bytes, 'lined-form.pdf', 'pptx'))['ppt/slides/slide1.xml']!;
      made.bare = (await fromPdf(bytes, 'lined-form.pdf', 'pptx', { slides: 'text' }))['ppt/slides/slide1.xml']!;
    }, 120_000);
    afterAll(() => doc?.free());

    for (const name of ['word', 'flowing', 'slide', 'bare'] as const) {
      it(`${name}: the words of a table’s last column keep their look, in a wide table and in a tight one`, () => {
        const word = name === 'word' || name === 'flowing';
        const looks = (words: string) =>
          [...made[name]!.matchAll(new RegExp(word ? `<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?<w:t[^>]*>${words}</w:t>` : `<a:rPr ((?:(?!</a:rPr>).)*)</a:rPr><a:t>${words}</a:t>`, 'g'))].map((m) => m[1] ?? '');
        const under = word ? /<w:u w:val="single"\/>/ : /u="sng"/;
        const through = word ? /<w:strike\/>/ : /strike="sngStrike"/;
        for (const [words, ...wanted] of [['new', under], ['120', through], ['urgent', word ? /<w:b\/>/ : /b="1"/, /C00000/]] as const) {
          expect(looks(words), words).toHaveLength(2);
          for (const look of looks(words)) for (const one of wanted) expect(look, words).toMatch(one);
        }
        for (const plain of ['Desk', '450', 'Chair']) for (const look of looks(plain)) expect(look, plain).not.toMatch(under);
      });
    }

    it('leaves in the page’s picture what no text says: a line to sign on, and half an Arabic word’s', async () => {
      const { result, blobs } = await doc.call<{ width: number; height: number }>('export.picture', { page: 0, scale: 2, wordLines: false });
      const rgba = new Uint8Array(blobs[0]!);
      const { lines } = (await doc.call<{ lines: TextLineData[] }>('export.lines', { page: 0 })).result;
      /** How many points along the foot of the line of these words the picture is dark, to `more` points past them. */
      const inked = (words: string, more = 0) => {
        const line = lines.find((l) => l.text.includes(words))!;
        let count = 0;
        for (let x = Math.round(line.x * 2); x < (line.x + line.width + more) * 2; x += 1) {
          const rows = Array.from({ length: 16 }, (_, k) => Math.round((line.y + line.height / 1.2 - 1) * 2) + k);
          if (rows.some((y) => rgba[(y * result.width + x) * 4]! < 128)) count += 0.5;
        }
        return count;
      };
      // Four tabs, from the end of "Signature: " on. What stands after them
      // is a text of its own: in one with it, it closed up over the blank.
      const after = lines.find((l) => l.text === '(sign above)')!;
      expect(after.x).toBeGreaterThan(lines.find((l) => l.text === 'Signature:')!.x + 140);
      expect(inked('Signature', 140)).toBeGreaterThan(80);
      expect(inked('يوم')).toBeGreaterThan(5);
    });
  });

  describe('a lowered 2 beside a raised one, a large word, and blanks on two lines of a form', () => {
    const made: Record<string, string> = {};
    let lines: TextLineData[] = [];
    beforeAll(async () => {
      const bytes = fixture('lowered.pdf');
      const doc = openDoc(module, bytes);
      lines = (await doc.call<{ lines: TextLineData[] }>('export.lines', { page: 0 })).result.lines;
      doc.free();
      made.word = (await fromPdf(bytes, 'lowered.pdf', 'docx'))['word/document.xml']!;
      made.flowing = (await fromPdf(bytes, 'lowered.pdf', 'docx', { words: 'text' }))['word/document.xml']!;
      made.slide = (await fromPdf(bytes, 'lowered.pdf', 'pptx'))['ppt/slides/slide1.xml']!;
      made.bare = (await fromPdf(bytes, 'lowered.pdf', 'pptx', { slides: 'text' }))['ppt/slides/slide1.xml']!;
    }, 120_000);

    for (const name of ['word', 'flowing', 'slide', 'bare'] as const) {
      it(`${name}: H₂O is one word with its 2 lowered, and the form’s lines are no table`, () => {
        const xml = made[name]!;
        const paragraph = xml.match(/<(w|a):p>.*?<\/\1:p>/g)!.find((p) => p.includes('water'))!;
        expect(paragraph.replace(/<[^>]*>/g, '')).toContain('350 m2 and water is H2O. A LARGE word.');
        expect(paragraph).toMatch(/water is H<.*?(?:<w:vertAlign w:val="subscript"\/>|baseline="-\d+")(?:(?!<[wa]:t[ >]).)*<[wa]:t[^>]*>2<.*?>O\. A/);
        expect(xml).not.toMatch(/<(w|a):tbl>/);
      });
    }

    it('stands a line with a larger word on the slide where it stands on the page', () => {
      const { baseline } = lines.find((l) => l.text.includes('water'))!;
      const top = (words: string) => {
        const box = made.slide!.match(/<p:sp>.*?<\/p:sp>/g)!.find((b) => b.includes(words))!;
        return Number(/<a:off x="\d+" y="(\d+)"/.exec(box)![1]) / 12_700;
      };
      // The first line of a box stands as far under its top as its largest letters are high.
      expect(top('LARGE') + 20).toBeCloseTo(baseline!, 0);
      const plain = lines.find((l) => l.text.startsWith('A plain'))!;
      expect(top('A plain') + 11).toBeCloseTo(plain.baseline!, 0);
      // So on Word's page; and the line is high enough, or Word cuts the large word's top off.
      const frame = made.word!.split('<wp:anchor').find((part) => part.includes('LARGE'))!;
      const down = Number(/<wp:positionV[^>]*><wp:posOffset>(\d+)</.exec(frame)![1]) / 12_700;
      expect(down + 20).toBeCloseTo(baseline!, 0);
      expect(Number(/<w:spacing [^>]*w:line="(\d+)" w:lineRule="exact"/.exec(frame)![1])).toBe(20 * 1.2 * 20);
    });

    it('leaves each word of a form where it stands, a blank before it', () => {
      const at = (words: string) => lines.find((l) => l.text === words)!.x;
      expect(at('ID:') - at('Employee name:')).toBeGreaterThan(100);
      expect(at('Place:') - at('Date:')).toBeGreaterThan(50);
    });
  });

  describe('words of another look inside a paragraph, and a coloured table', () => {
    const made: Record<string, string> = {};
    beforeAll(async () => {
      const bytes = fixture('mixed-looks.pdf');
      made.word = (await fromPdf(bytes, 'mixed-looks.pdf', 'docx'))['word/document.xml']!;
      made.flowing = (await fromPdf(bytes, 'mixed-looks.pdf', 'docx', { words: 'text' }))['word/document.xml']!;
      made.slide = (await fromPdf(bytes, 'mixed-looks.pdf', 'pptx'))['ppt/slides/slide1.xml']!;
      made.bare = (await fromPdf(bytes, 'mixed-looks.pdf', 'pptx', { slides: 'text' }))['ppt/slides/slide1.xml']!;
    }, 120_000);

    /** What the run holding exactly `words` (or `words` and a space) is set in. */
    const wordLook = (xml: string, words: string) => {
      const look = new RegExp(`<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?(?:<w:br/>)?<w:t[^>]*>\\s?${words}\\s?</w:t>`).exec(xml);
      expect(look, words).not.toBeNull();
      const has = look![1] ?? '';
      return { bold: has.includes('<w:b/>'), italic: has.includes('<w:i/>'), color: /<w:color w:val="(\w+)"/.exec(has)?.[1], size: Number(/<w:sz w:val="(\d+)"/.exec(has)?.[1] ?? 0) / 2, family: /w:ascii="([^"]+)"/.exec(has)?.[1] };
    };
    const slideLook = (xml: string, words: string) => {
      const look = new RegExp(`<a:rPr ([^>]*)>((?:(?!</a:rPr>).)*)</a:rPr><a:t>\\s?${words}\\s?</a:t>`).exec(xml);
      expect(look, words).not.toBeNull();
      return { bold: look![1]!.includes('b="1"'), italic: look![1]!.includes('i="1"'), color: /srgbClr val="(\w+)"/.exec(look![2]!)?.[1], size: Number(/sz="(\d+)"/.exec(look![1]!)?.[1]) / 100, family: /latin typeface="([^"]+)"/.exec(look![2]!)?.[1] };
    };

    for (const [name, look] of [['word', wordLook], ['flowing', wordLook], ['slide', slideLook], ['bare', slideLook]] as const) {
      it(`${name}: a bold, a leaning, a red, a larger and a typewriter word stay so, and the rest stays plain`, () => {
        const xml = made[name]!;
        expect(look(xml, 'heavy words')).toMatchObject({ bold: true, italic: false, size: 12, family: 'Liberation Sans' });
        expect(look(xml, 'leaning words')).toMatchObject({ bold: false, italic: true });
        // Broken over two lines on the page: joined where the text flows.
        expect(look(xml, name === 'flowing' ? 'crimson words' : 'crimson').color).toBe('C00000');
        expect(look(xml, 'larger words')).toMatchObject({ size: 16, bold: false });
        expect(look(xml, 'typewriter words').family).toBe('Liberation Mono');
        expect(look(xml, 'The plain words come first, then')).toMatchObject({ bold: false, italic: false, size: 12, family: 'Liberation Sans' });
        expect(look(xml, 'كلام عريض')).toMatchObject({ bold: true });
        expect(look(xml, 'كلام أحمر').color).toBe('C00000');
        expect(look(xml, 'كلام أحمر').bold).toBe(false);
        // The raised 2 of m²: up, and the line it is in no smaller for it.
        expect(look(xml, 'The hall is 120 m').size).toBe(12);
        expect(xml).toMatch(/<w:vertAlign w:val="superscript"\/><\/w:rPr><w:t[^>]*>2<|<a:rPr [^>]*sz="1200" baseline="30000"(?:(?!<a:t>).)*<a:t>2</);
      });

      it(`${name}: a table keeps its header’s weight, its red loss, its bold total and the side of its numbers`, () => {
        const xml = made[name]!;
        const table = /<(w|a):tbl>.*?<\/\1:tbl>/.exec(xml)![0];
        expect(look(table, 'Amount').bold).toBe(true);
        expect(look(table, 'paid').bold).toBe(false);
        expect(look(table, 'Total').bold).toBe(true);
        expect(look(table, '\\(3,400.00\\)').color).toBe('C00000');
        const paragraph = new RegExp(`<(w|a):p>(?:(?!</\\1:p>).)*12,000.00`).exec(table)![0];
        expect(paragraph).toMatch(/<w:jc w:val="right"\/>|algn="r"/);
        for (const path of ['word', 'flowing']) expect(validate(made[path]!, WORDPROCESSING), path).toEqual([]);
        for (const path of ['slide', 'bare']) expect(validate(made[path]!, PRESENTATION), path).toEqual([]);
      });
    }

    it('text alone, with no picture behind it: the table draws its own shades, and white words only on a dark one', () => {
      for (const [xml, cell] of [[made.flowing!, /<w:tc>.*?<\/w:tc>/g], [made.bare!, /<a:tc>.*?<\/a:tc>/g]] as const) {
        const cells = xml.match(cell)!;
        const holding = (words: string) => cells.find((c) => c.includes(`>${words}<`))!;
        expect(holding('Item')).toMatch(/w:fill="1F4E79"|<\/a:lnB><a:solidFill><a:srgbClr val="1F4E79"\/>/);
        expect(holding('Item')).toMatch(/<w:color w:val="FFFFFF"\/>|<a:rPr[^>]*><a:solidFill><a:srgbClr val="FFFFFF"\/>/);
        expect(holding('late')).toMatch(/w:fill="DDEBF7"|<\/a:lnB><a:solidFill><a:srgbClr val="DDEBF7"\/>/);
        expect(holding('paid')).not.toMatch(/w:fill="|<\/a:lnB><a:solidFill>/);
      }
    });
  });

  describe('the colour of words, as the file gives it', () => {
    it('a dark paragraph with white words in it is dark, and only those words are white', { timeout: 120_000 }, async () => {
      const bytes = new Uint8Array(readFileSync(`${root}tests/corpus/arabic/realworld/B_wmf_welcome_to_wikipedia_arabic_indesign_cs5_p1-5.pdf`));
      for (const [format, part, text] of [['pptx', 'ppt/slides/slide2.xml', /<a:r>.*?<\/a:r>/g], ['docx', 'word/document.xml', /<w:r>.*?<\/w:r>/g]] as const) {
        const runs = (await fromPdf(bytes, 'welcome.pdf', format))[part]!.match(text)!;
        const colour = (words: string) => /srgbClr val="(\w+)"|w:color w:val="(\w+)"/.exec(runs.find((run) => run.includes(words))!)!.slice(1).find(Boolean);
        expect([format, colour('موسوعة في العال'), colour('مساهم')]).toEqual([format, '231F20', 'FFFFFF']);
      }
    });

    /** A page with this content, in PowerPoint or Word. */
    const made = async (content: string, format: 'pptx' | 'docx'): Promise<string> => {
      const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Courier >> >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
      const source = `%PDF-1.4\n${objects.map((body, k) => `${k + 1} 0 obj\n${body}\nendobj\n`).join('')}trailer << /Root 1 0 R /Size 5 >>\n%%EOF`;
      return (await fromPdf(new TextEncoder().encode(source), 'words.pdf', format))[format === 'pptx' ? 'ppt/slides/slide1.xml' : 'word/document.xml']!;
    };
    /** The colours of the words on a slide made of it. */
    const coloursOf = async (content: string) => [...(await made(content, 'pptx')).matchAll(/srgbClr val="(\w+)"/g)].map((one) => one[1]);

    it('small type, whose strokes are nowhere black all through, is black', async () => {
      // Each line a tenth of a point further on, as a page's lines fall between its dots.
      const colours = await coloursOf(Array.from({ length: 30 }, (_, k) => `BT /F1 ${(7.5 + k * 0.1).toFixed(2)} Tf 1 0 0 1 40 ${(760 - k * 22.13).toFixed(2)} Tm (light words ${k}) Tj ET`).join('\n'));
      expect(colours.length).toBeGreaterThan(20);
      expect(new Set(colours)).toEqual(new Set(['000000']));
    });

    it('hollow letters on a coloured ground let it through', async () => {
      // Filled in the ground's navy, LibreOffice showed the fill and no line, so the slide was empty (L198).
      const words = Array.from({ length: 8 }, (_, k) => `BT 1 1 1 RG 0.043 0.106 0.29 rg 2 Tr 0.6 w /F1 ${18 + k * 3} Tf 1 0 0 1 40 ${740 - k * 60} Tm (hollow words) Tj ET`).join('\n');
      const slide = await made(`0.043 0.106 0.29 rg 0 0 612 792 re f\n${words}`, 'pptx');
      const own = slide.match(/<a:rPr.*?<\/a:rPr>/g)!;
      expect(own.length).toBeGreaterThan(5);
      for (const word of own) expect(word).toContain('<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln><a:noFill/>');
    });

    it('hollow letters, filled in the colour of the page, are in the colour of their outline', async () => {
      // As LibreOffice writes "Outline": black lines round white letters. They came out white on white.
      const page = Array.from({ length: 10 }, (_, k) => `BT 0 0 0 RG 1 1 1 rg 2 Tr 0 w /F1 ${14 + k * 3} Tf 1 0 0 1 40 ${760 - k * 60} Tm (hollow words) Tj ET`).join('\n');
      const slide = await made(page, 'pptx');
      const words = slide.match(/<a:rPr.*?<\/a:rPr>/g)!;
      expect(words.length).toBeGreaterThan(5);
      // And hollow there too, and not bold. No dot of so thin a line is black all through: they were a mid-grey (L198).
      for (const word of words) {
        expect(word).toContain('<a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln><a:noFill/>');
        expect(word).not.toContain('b="1"');
      }
      const runs = (await made(page, 'docx')).match(/<w:rPr>.*?<\/w:rPr>/g)!.filter((run) => run.includes('<w:rFonts '));
      expect(runs.length).toBeGreaterThan(5);
      for (const run of runs) expect(run).toMatch(/<w:outline\/><w:color w:val="000000"\/>/);
    });
  });

  describe('a PDF’s tables to Word and Excel', () => {
    let word: string;
    let sheets: Record<string, string>;
    beforeAll(async () => {
      const bytes = fixture('doc-tables.pdf');
      word = (await fromPdf(bytes, 'doc-tables.pdf', 'docx'))['word/document.xml']!;
      sheets = await fromPdf(bytes, 'doc-tables.pdf', 'xlsx');
    }, 180_000);
    const tables = () => word.match(/<w:tbl>.*?<\/w:tbl>/g)!;
    const table = (words: string) => tables().find((t) => t.includes(words))!;

    it('Word: the merged cells, the header’s weight and no one else’s', () => {
      const merged = table('Qassim');
      expect(merged.match(/<w:tr>|<w:tr /g)).toHaveLength(5);
      expect(merged).toContain('<w:vMerge w:val="restart"/>');
      expect(merged).toContain('<w:gridSpan w:val="3"/>');
      expect(wordRun(merged, 'Region')).toContain('<w:b/>');
      expect(wordRun(merged, 'Riyadh')).not.toContain('<w:b/>');
      expect(wordRun(merged, 'Riyadh')).toContain('w:ascii="Liberation Sans"');
    });

    it('Word: a paragraph under a heading is not set as the heading', () => {
      const body = wordRun(word, 'A table with a header row')!;
      expect(body).not.toContain('<w:b/>');
      expect(body).toContain('<w:sz w:val="22"/>');
    });

    it('Word: a right-to-left table, its numbers on the side they were', () => {
      const rtl = table('الدمام');
      expect(rtl).toContain('<w:bidiVisual/>');
      // Against the right of its cell: the start of a right-to-left paragraph, so no `jc` to its end.
      const number = /<w:p>((?:(?!<\/w:p>).)*)1,250,000\.50/.exec(rtl)![1]!;
      expect(number).toContain('<w:bidi/>');
      expect(number).not.toContain('<w:jc w:val="right"/>');
    });

    it('Excel: numbers as numbers, merged cells merged, the long table on one sheet', () => {
      for (const [path, xml] of Object.entries(sheets)) expect(validate(xml, SPREADSHEET), path).toEqual([]);
      const first = sheets['xl/worksheets/sheet1.xml']!;
      expect(first).toMatch(/<mergeCell ref="A(\d+):A\d+"\/>/);
      expect(first).toMatch(/<mergeCell ref="A\d+:C\d+"\/>/);
      expect(first).toContain('<v>1250000.5</v>');
      expect(first).toContain('<v>2541300.5</v>');
      // A cell merged down its rows has its text in the middle of them.
      expect(sheets['xl/styles.xml']).toContain('<alignment vertical="center"/>');
      const second = sheets['xl/worksheets/sheet2.xml']!;
      expect(second.match(/>Amount</g)).toHaveLength(1);
      expect(second).toContain('Item number 60');
      expect(second).toContain('<v>8235</v>');
      expect(sheets['xl/worksheets/sheet3.xml']).toBeUndefined();
    });
  });

  // The riyal's own sign (U+20C1, of 2025) was lost on the way to the PDF, and kept its amount from being a number on the way back (2026-12-31).
  it.each(['ltr', 'rtl'])('an amount with the new riyal sign keeps it in the PDF, and is a number in Excel (%s)', async (dir) => {
    const rows = [['Item', 'Amount'], ['Pen', '\u20C1 500'], ['Desk', '\u20C1 1,250.50'], ['Chair', '75 \u20C1']];
    const html = `<html dir="${dir}"><body><table border="1">${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
    const made = await createPdf([{ name: 'riyal.html', bytes: strToU8(html).slice().buffer as ArrayBuffer }], DEFAULT_CREATE_OPTIONS, environment(module));
    expect(made.report.missingGlyphs).toBe(0);
    if (OUT) writeFileSync(`${OUT}/riyal-${dir}.pdf`, new Uint8Array(made.bytes));
    const sheet = (await fromPdf(new Uint8Array(made.bytes), 'riyal.pdf', 'xlsx'))['xl/worksheets/sheet1.xml']!;
    for (const value of ['500', '1250.5', '75']) expect(sheet).toContain(`<v>${value}</v>`);
  });

  describe('Excel to PDF', () => {
    it('keeps an Arabic sheet right to left, its numbers as formatted', { timeout: 120_000 }, async () => {
      const made = await toPdf(`${root}tests/fixtures/create/budget-ar.xlsx`);
      const pdf = await readPdf(made.bytes);
      expect(made.missingGlyphs).toBe(0);
      const table = pdf.tables.find((t) => t.rows.some((row) => row.some((c) => c?.text === 'الرواتب')))!;
      expect(table.direction).toBe('rtl');
      const row = table.rows.find((r) => r.some((c) => c?.text === 'الرواتب'))!;
      expect(row.map((c) => c?.text)).toContain('125,000.50');
      expect(row.map((c) => c?.text)).toContain('62.5%');
      // The first column is the right one.
      expect(row[row.length - 1]?.text).toBe('الرواتب');
      expect(pdf.lines.find((l) => l.text.includes('الرواتب'))!.font?.family).toBe('Cairo');
    });
  });
});
