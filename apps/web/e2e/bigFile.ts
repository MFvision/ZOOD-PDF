import { mkdirSync, writeFileSync } from 'node:fs';
import { core } from './pdfBytes';

/**
 * A long made-up file, written here byte by byte: `pages` A4 sheets, each
 * headed "Sheet N" over a body of plain lines, with one text field ("note")
 * at the foot of the first. Long on purpose: the specs before this one opened
 * three pages at most, and what goes wrong between a change and a Save
 * pressed straight after it only shows when the file takes a moment to hand
 * from one engine to the other (a 95-page file saved its deleted page,
 * 2026-12-21). `boxes` gives the first pages other sheets than A4.
 */
export function bigPdf(pages = 96, boxes: readonly string[] = []): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const tree = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const field = add('');
  const kids: number[] = [];
  for (let n = 1; n <= pages; n += 1) {
    const lines = [`BT /F1 20 Tf 72 800 Td (Sheet ${n}) Tj ET`];
    // Room under the heading for a replacement that wraps onto a few lines.
    // Two paragraphs with a gap between, so Edit text finds each on its own.
    for (let row = 0; row < 36; row += 1) {
      const y = 690 - row * 15 - (row >= 18 ? 24 : 0);
      lines.push(`BT /F1 11 Tf 72 ${y} Td (Line ${row + 1} of sheet ${n}: the quarterly store count for branch ${n * 7 + row} was checked twice.) Tj ET`);
    }
    const stream = lines.join('\n');
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [${boxes[n - 1] ?? '0 0 595 842'}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R` +
          (n === 1 ? ` /Annots [${field} 0 R]` : '') +
          ' >>',
      ),
    );
  }
  objects[catalog - 1] =
    `<< /Type /Catalog /Pages ${tree} 0 R /AcroForm << /Fields [${field} 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv ${font} 0 R >> >> >> >>`;
  objects[tree - 1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] >>`;
  objects[field - 1] =
    `<< /Type /Annot /Subtype /Widget /FT /Tx /T (note) /Rect [72 60 372 84] /F 4 /P ${kids[0]} 0 R /DA (/Helv 12 Tf 0 g) /MK << /BC [0 0 0] >> >>`;

  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * The long file on disk, for `setInputFiles`. In a folder of the worker's own:
 * side by side, one wrote it again while another was opening it, and the app
 * was given half a file ("it is damaged", 2026-12-31).
 */
export function bigPdfFile(name = 'long-96.pdf', pages = 96): string {
  const folder = `test-results/fixtures/${process.pid}`;
  mkdirSync(folder, { recursive: true });
  const path = `${folder}/${name}`;
  writeFileSync(path, bigPdf(pages));
  return path;
}

/**
 * Whether a file's cross-reference sections lead back to the first one, as
 * the engine's own `incremental::xref_chain_is_sound` decides it (the engine
 * does not offer that check as an operation, so it is walked the same way
 * here): the last `startxref` and every `/Prev` must land on a table or on a
 * cross-reference stream's object.
 */
export function xrefChainIsSound(bytes: Buffer): boolean {
  const text = bytes.toString('latin1');
  const last = text.lastIndexOf('startxref');
  if (last < 0) return false;
  let at = Number(/^\s*(\d+)/.exec(text.slice(last + 9))?.[1] ?? NaN);
  const seen = new Set<number>();
  for (let hops = 0; hops < 4096; hops += 1) {
    if (!Number.isFinite(at) || at >= text.length || seen.has(at)) return false;
    seen.add(at);
    const rest = text.slice(at).replace(/^\s+/, '');
    let dictionary: string;
    if (rest.startsWith('xref')) {
      const trailer = rest.indexOf('trailer');
      if (trailer < 0) return false;
      const stop = rest.indexOf('startxref', trailer);
      dictionary = rest.slice(trailer, stop < 0 ? trailer + 65536 : stop);
    } else {
      if (!/^\d+\s+\d+\s+obj/.test(rest)) return false;
      const stop = rest.indexOf('stream');
      dictionary = rest.slice(0, stop < 0 ? 65536 : stop);
    }
    const prev = /\/Prev\s+(\d+)/.exec(dictionary);
    if (!prev) return true;
    at = Number(prev[1]);
  }
  return false;
}

export interface SavedFile {
  pages: number;
  /** Each page's text, as the engine's reader reads it. */
  text: string[];
  /** Each page's size in points, as shown (a quarter turn swaps them). */
  sizes: [number, number][];
}

/**
 * A saved file, opened by the engine as any reader would: it must be a sound
 * PDF (it opens, every page reads, its cross-reference chain is whole) before
 * anything is said about what is in it.
 */
export async function readSaved(bytes: Buffer): Promise<SavedFile> {
  if (!xrefChainIsSound(bytes)) throw new Error('the saved file\'s cross-reference chain is broken');
  const { Document } = await core();
  const doc = Document.open(new Uint8Array(bytes)) as unknown as {
    page_count(): number;
    extract_text(index: number): string;
    page_size(index: number): Float32Array;
    free(): void;
  };
  try {
    const pages = doc.page_count();
    return {
      pages,
      text: Array.from({ length: pages }, (_, index) => doc.extract_text(index)),
      sizes: Array.from({ length: pages }, (_, index) => {
        const [w, h] = doc.page_size(index);
        return [Math.round(w ?? 0), Math.round(h ?? 0)];
      }),
    };
  } finally {
    doc.free();
  }
}
