import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { ParagraphData, PageSize, RenderedPageData, TextLineData } from '../core/types';
import { MAX_PAGE_PIXELS, exportCurrentFile } from './runExport';
import type { ExportRequest, ExportSource, ExportableDocument } from './runExport';
import type { RemoteDocument } from '../core/client';
import type { PageItem } from './tables';

/**
 * The export path with the core faked at its boundary. The file's bytes stand
 * for what they would hold: the fake core "opens" them by name.
 */

interface FakePage {
  text: string;
  size?: PageSize;
}

const FILES: Record<string, FakePage[]> = {
  // The invoice after "Apply redactions": the title is gone from the file.
  redacted: [{ text: 'رقم الفاتورة: INV-2026-0042\nالعميل: شركة زود للتقنية' }, { text: 'الإجمالي المستحق: 3,450.00 ر.س' }],
  // The same invoice as Warraq opened it, before the redaction.
  original: [{ text: 'فاتورة ضريبية مبسطة\nرقم الفاتورة: INV-2026-0042\nالعميل: شركة زود للتقنية' }, { text: 'الإجمالي المستحق: 3,450.00 ر.س' }],
  scan: [{ text: '' }, { text: ' \n ' }],
  poster: [{ text: 'ملصق', size: [5000, 5000] }],
  // An invoice whose second page is a ruled table (what `export.tables` finds).
  table: [{ text: 'فاتورة ضريبية' }, { text: 'الصنف الكمية' }],
};

/** What the core finds on each page of the fake files. */
const ITEMS: Record<string, PageItem[][]> = {
  table: [
    [{ kind: 'line', text: 'فاتورة ضريبية', direction: 'rtl', cells: [] }],
    [
      {
        kind: 'table',
        ruled: true,
        direction: 'rtl',
        widths: [80, 160],
        rows: [
          [{ text: 'الكمية', rows: 1, columns: 1 }, { text: 'الصنف', rows: 1, columns: 1 }],
          [{ text: '١٢', rows: 1, columns: 1 }, { text: 'ورق', rows: 1, columns: 1 }],
          [{ text: '1,234.50', rows: 1, columns: 1 }, { text: 'المجموع', rows: 1, columns: 1 }],
        ],
      },
    ],
  ],
};

const bytesOf = (name: string): ArrayBuffer => new TextEncoder().encode(name).buffer as ArrayBuffer;

function linesOf(text: string): TextLineData[] {
  return text
    .split('\n')
    .map((line, i) => ({ text: line, x: 300, y: 100 + i * 40, width: 200, height: 16, direction: 'rtl' as const }));
}

type Opened = ExportableDocument & Pick<RemoteDocument, 'info'> & { free(): Promise<void> };

function fakeDocument(name: string, log: string[], failOn?: 'extract_text', encrypted = false): Opened {
  const pages = FILES[name] ?? [];
  return {
    info: { pages: pages.length, encrypted },
    pageCount: pages.length,
    pageSizes: pages.map((page) => page.size ?? [595, 842]),
    extract_text: async (index) => {
      if (failOn === 'extract_text') throw new Error('E_PARSE: broken page');
      return pages[index]!.text;
    },
    text_lines: async (index) => linesOf(pages[index]!.text),
    paragraphs: async (): Promise<ParagraphData[]> => [],
    render_page: async (index, scale): Promise<RenderedPageData> => {
      log.push(`render ${index} at ${scale.toFixed(4)}`);
      const rgba = new Uint8ClampedArray(new ArrayBuffer(2 * 2 * 4)).fill(255);
      rgba[0] = rgba[1] = rgba[2] = 0;
      return { width: 2, height: 2, rgba };
    },
    call: async <T,>(op: string, args: unknown = {}): Promise<{ result: T; blobs: ArrayBuffer[] }> => {
      const page = (args as { page: number }).page;
      log.push(`${op} ${page}`);
      if (op === 'export.tables') {
        const items = ITEMS[name]?.[page] ?? linesOf(pages[page]!.text).map((l): PageItem => ({ kind: 'line', text: l.text, direction: 'rtl', cells: [] }));
        return { result: { items } as T, blobs: [] };
      }
      if (op === 'export.lines') return { result: { lines: linesOf(pages[page]!.text) } as T, blobs: [] };
      if (op === 'export.image') {
        // The core's JPEG or WebP: its first bytes are enough to tell them apart.
        const { format, scale } = args as { format: string; scale: number };
        log[log.length - 1] = `export.image ${page} ${format} at ${scale.toFixed(4)}`;
        const head = format === 'jpeg' ? [0xff, 0xd8, 0xff] : [...new TextEncoder().encode('RIFF....WEBP')];
        return { result: { width: 2, height: 2 } as T, blobs: [new Uint8Array(head).buffer] };
      }
      // `export.picture`: the page without its text, 2 by 2 and white.
      return { result: { width: 2, height: 2, textHidden: name === 'scan' } as T, blobs: [new Uint8Array(16).fill(255).buffer] };
    },
    free: async () => {
      log.push(`free ${name}`);
    },
  };
}

function source(current: string | null, options: { password?: string; failOn?: 'extract_text'; encrypted?: boolean } = {}) {
  const log: string[] = [];
  const src: ExportSource & { document: ExportableDocument } = {
    client: {
      open: async (bytes, password) => {
        const name = new TextDecoder().decode(bytes);
        log.push(`open ${name} with ${password ?? 'no password'}`);
        if (FILES[name] === undefined) throw Object.assign(new Error('E_PASSWORD: needs a password'), { code: 'E_PASSWORD' });
        return fakeDocument(name, log, options.failOn, options.encrypted);
      },
    },
    currentFileBytes: async () => (current === null ? null : bytesOf(current)),
    documentPassword: options.password,
    // What Warraq opened: stale once EmbedPDF has changed the file.
    document: fakeDocument('original', log),
  };
  return { src, log };
}

const request = (format: ExportRequest['format'], extra: Partial<ExportRequest> = {}): ExportRequest => ({
  format,
  dpi: 150,
  name: 'فاتورة.pdf',
  pageLabel: (page) => `Page ${page}`,
  pagesWord: 'pages',
  ...extra,
});

describe('exporting the file as it is now', () => {
  it('reads the current bytes, never the copy Warraq opened, so redacted text stays out', async () => {
    const { src, log } = source('redacted', { password: 'كلمة' });
    for (const format of ['txt', 'md', 'html', 'docx'] as const) {
      const result = await exportCurrentFile(src, request(format));
      const text = format === 'docx' ? strFromU8(unzipSync(result!.bytes)['word/document.xml']!) : strFromU8(result!.bytes);
      expect(text, format).toContain('العميل');
      expect(text, format).not.toContain('فاتورة ضريبية مبسطة');
    }
    // Opened from the current bytes with the file's password, and freed each time.
    expect(log.filter((entry) => entry.startsWith('open'))).toEqual(Array(4).fill('open redacted with كلمة'));
    expect(log.filter((entry) => entry.startsWith('free'))).toEqual(Array(4).fill('free redacted'));
  });

  it('frees the temporary document when reading it fails', async () => {
    const { src, log } = source('redacted', { failOn: 'extract_text' });
    await expect(exportCurrentFile(src, request('txt'))).rejects.toThrow(/E_PARSE/);
    expect(log).toContain('free redacted');
  });

  it('says so when there is no file, and opens nothing', async () => {
    const { src, log } = source(null);
    await expect(exportCurrentFile(src, request('txt'))).rejects.toThrow(/E_NO_FILE/);
    expect(log).toEqual([]);
  });

  it('passes a password it is given instead of the one the file was opened with', async () => {
    const { src, log } = source('redacted', { password: 'old' });
    await exportCurrentFile(src, request('txt'), 'new');
    expect(log[0]).toBe('open redacted with new');
  });

  it('says that what it made opens without a password, when the file as it is now asks for one', async () => {
    const made = async (options: Parameters<typeof source>[1], given?: string) => (await exportCurrentFile(source('redacted', options).src, request('txt'), given))!.open;
    expect(await made({ password: 'pw', encrypted: true })).toBe(true);
    // Given in the panel: a password set in Protect a moment ago.
    expect(await made({ encrypted: true }, 'new')).toBe(true);
    // An owner's password alone: it opened for everybody, and so does this.
    expect(await made({ encrypted: true })).toBeUndefined();
    // Its password was taken off since it was opened with it.
    expect(await made({ password: 'pw' })).toBeUndefined();
  });

  it('lets a wrong password surface as E_PASSWORD, for the panel to ask', async () => {
    const { src } = source('locked-in-protect');
    await expect(exportCurrentFile(src, request('txt'))).rejects.toMatchObject({ code: 'E_PASSWORD' });
  });

  // A 1,300-page export ran on for minutes after its document was closed, with
  // no way to stop it (break-zood, files-ui).
  it('stops between pages when told to, hands nothing back, and frees the copy', async () => {
    for (const format of ['txt', 'docx', 'xlsx', 'pptx', 'png'] as const) {
      const { src, log } = source('redacted');
      const stop = new AbortController();
      const pages: number[] = [];
      const run = exportCurrentFile(
        src,
        request(format, {
          signal: stop.signal,
          onProgress: (done) => {
            pages.push(done);
            stop.abort();
          },
        }),
      );
      await expect(run, format).rejects.toThrow();
      expect(pages, format).toEqual([1]);
      expect(log, format).toContain('free redacted');
    }
  });

  it('opens nothing when stopped before it starts', async () => {
    const { src, log } = source('redacted');
    const stop = new AbortController();
    stop.abort();
    await expect(exportCurrentFile(src, request('txt', { signal: stop.signal }))).rejects.toThrow();
    expect(log).toEqual([]);
  });
});

describe('what each format hands over', () => {
  it('names the file after the document, Arabic name and all', async () => {
    const { src } = source('redacted');
    const expected = {
      txt: ['فاتورة.txt', 'text/plain;charset=utf-8'],
      md: ['فاتورة.md', 'text/markdown;charset=utf-8'],
      html: ['فاتورة.html', 'text/html;charset=utf-8'],
      docx: ['فاتورة.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    } as const;
    for (const [format, [name, mime]] of Object.entries(expected)) {
      const result = await exportCurrentFile(src, request(format as ExportRequest['format']));
      expect(result?.fileName, format).toBe(name);
      expect(result?.kind.mime, format).toBe(mime);
      expect(result?.kind.filter.extensions, format).toEqual([format]);
    }
  });

  it('starts plain text with a byte-order mark and marks every page', async () => {
    const { src } = source('redacted');
    const result = await exportCurrentFile(src, request('txt'));
    expect([...result!.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(strFromU8(result!.bytes.subarray(3))).toBe(
      '— 1 —\n\nرقم الفاتورة: INV-2026-0042\nالعميل: شركة زود للتقنية\n\n— 2 —\n\nالإجمالي المستحق: 3,450.00 ر.س\n',
    );
  });

  it('reports each page as it goes', async () => {
    const { src } = source('redacted');
    const progress: string[] = [];
    await exportCurrentFile(src, request('md', { onProgress: (done, total) => progress.push(`${done}/${total}`) }));
    expect(progress).toEqual(['1/2', '2/2']);
  });

  it('writes no text file for a document without text', async () => {
    const { src, log } = source('scan');
    for (const format of ['txt', 'md', 'html', 'docx'] as const) {
      expect(await exportCurrentFile(src, request(format, { words: 'text' })), format).toBeNull();
    }
    expect(log.filter((entry) => entry.startsWith('free'))).toHaveLength(4);
    // Word with the layout kept still has the scan's picture to give.
    const kept = await exportCurrentFile(src, request('docx'));
    expect(Object.keys(unzipSync(kept!.bytes))).toContain('word/media/page1.png');
  });
});

describe('page images', () => {
  it('draws every page at the chosen resolution, in one zip named for the pages', async () => {
    const { src, log } = source('redacted');
    const progress: number[] = [];
    const result = await exportCurrentFile(src, request('png', { dpi: 300, onProgress: (done) => progress.push(done) }));
    expect(result?.fileName).toBe('فاتورة (pages).zip');
    expect(result?.kind.mime).toBe('application/zip');
    expect(log.filter((entry) => entry.startsWith('render'))).toEqual(['render 0 at 4.1667', 'render 1 at 4.1667']);
    expect(progress).toEqual([1, 2]);
    const files = unzipSync(result!.bytes);
    expect(Object.keys(files)).toEqual(['فاتورة-1.png', 'فاتورة-2.png']);
    for (const png of Object.values(files)) expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(result?.reduced).toBe(false);
  });

  it('gives a one-page document a single PNG', async () => {
    const { src } = source('poster');
    const result = await exportCurrentFile(src, request('png', { dpi: 72 }));
    expect(result?.fileName).toBe('فاتورة.png');
    expect(result?.kind.mime).toBe('image/png');
    expect([...result!.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('draws a page too large for the resolution at one that fits, and says so', async () => {
    const { src, log } = source('poster');
    const result = await exportCurrentFile(src, request('png', { dpi: 300 }));
    const scale = Number(/at ([\d.]+)/.exec(log.find((entry) => entry.startsWith('render'))!)![1]);
    expect((5000 * scale) ** 2).toBeLessThanOrEqual(MAX_PAGE_PIXELS * 1.001);
    expect(scale).toBeLessThan(300 / 72);
    expect(result?.reduced).toBe(true);
  });

  it('writes JPG and WebP pages with the core, named and zipped the same way', async () => {
    const { src, log } = source('redacted');
    const result = await exportCurrentFile(src, request('jpg', { dpi: 300 }));
    expect(log.filter((entry) => entry.startsWith('export.image'))).toEqual(['export.image 0 jpeg at 4.1667', 'export.image 1 jpeg at 4.1667']);
    const files = unzipSync(result!.bytes);
    expect(Object.keys(files)).toEqual(['فاتورة-1.jpg', 'فاتورة-2.jpg']);
    expect([...files['فاتورة-1.jpg']!.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

    const { src: poster } = source('poster');
    const webp = await exportCurrentFile(poster, request('webp', { dpi: 72 }));
    expect(webp?.fileName).toBe('فاتورة.webp');
    expect(webp?.kind.mime).toBe('image/webp');
    expect(strFromU8(webp!.bytes.subarray(8, 12))).toBe('WEBP');
  });
});
