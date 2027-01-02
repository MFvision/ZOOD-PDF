import { BUILT_IN, shapeOf, showNumber } from '../create/xlsx';
import type { NumberShape } from '../create/numberFormat';

/**
 * Word, Excel and PowerPoint files of 1997 to 2003 (.doc, .xls, .ppt), for
 * Quick View: their words, tables and headings, read here by Microsoft's
 * published descriptions of the formats ([MS-CFB], [MS-DOC], [MS-XLS],
 * [MS-PPT]) and handed on as a simple web page for Create PDF to typeset.
 * Pictures, colours and the exact layout are not read, which is why this is
 * for looking only and is not offered as a way to make a PDF. The iPhone is
 * the one exception, for .xls alone: the system's viewer, which draws the
 * others there, gives only a workbook's first sheet (row P33), and the person
 * is told what is not in the file.
 *
 * Every number in these files is hostile: each read is checked against the
 * bytes there are, every chain and tree has a limit and remembers where it
 * has been, and what does not add up is an error the window shows as a card.
 */

/** Sectors a stream may have: as many as the largest file shown (200 MB) holds. */
const MAX_SECTORS = 420_000;
/** Files and folders inside the container. */
const MAX_ENTRIES = 20_000;
/** Letters taken from a document; a longer one is cut. */
const MAX_LETTERS = 1_500_000;
const MAX_PARAGRAPHS = 40_000;
const MAX_PIECES = 200_000;
const MAX_SHEETS = 64;
const MAX_ROWS = 2_000;
const MAX_COLUMNS = 60;
/** Cells of all the sheets together. */
const MAX_CELLS = 120_000;
const MAX_RECORDS = 2_000_000;
const MAX_STRINGS = 500_000;
const MAX_SLIDES = 500;
/** How deep a PowerPoint record is followed into the ones it holds. */
const MAX_DEPTH = 24;

export class LegacyError extends Error {
  constructor(readonly code: 'E_PASSWORD' | 'E_UNSUPPORTED') {
    super(code);
  }
}

const unsupported = () => new LegacyError('E_UNSUPPORTED');

/** Bytes read with their bounds checked: past the end is an error, not `undefined`. */
class Bytes {
  private readonly view: DataView;
  readonly length: number;
  constructor(readonly raw: Uint8Array) {
    this.view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.length = raw.length;
  }
  private at(offset: number, size: number): number {
    if (!Number.isInteger(offset) || offset < 0 || offset + size > this.length) throw unsupported();
    return offset;
  }
  u8(offset: number) {
    return this.view.getUint8(this.at(offset, 1));
  }
  u16(offset: number) {
    return this.view.getUint16(this.at(offset, 2), true);
  }
  u32(offset: number) {
    return this.view.getUint32(this.at(offset, 4), true);
  }
  i32(offset: number) {
    return this.view.getInt32(this.at(offset, 4), true);
  }
  f64(offset: number) {
    return this.view.getFloat64(this.at(offset, 8), true);
  }
  part(offset: number, size: number): Uint8Array {
    this.at(offset, size);
    return this.raw.subarray(offset, offset + size);
  }
}

const utf16 = (bytes: Uint8Array) => new TextDecoder('utf-16le').decode(bytes);
const latin = (bytes: Uint8Array) => new TextDecoder('windows-1252').decode(bytes);

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isContainer(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && MAGIC.every((b, k) => bytes[k] === b);
}

/** The streams at the top of the container, by name; one inside an embedded object is never taken for the document's own. */
export function containerStreams(raw: Uint8Array): Map<string, () => Uint8Array> {
  if (!isContainer(raw)) throw unsupported();
  const file = new Bytes(raw);
  const shift = file.u16(30);
  const miniShift = file.u16(32);
  if ((shift !== 9 && shift !== 12) || miniShift !== 6) throw unsupported();
  const size = 1 << shift;
  const perSector = size / 4;
  const sectors = Math.min(MAX_SECTORS, Math.ceil(raw.length / size));
  /** A sector's bytes; the last one of a file may be cut short. */
  const sector = (n: number): Uint8Array => {
    const from = (n + 1) * size;
    if (n >= sectors || from >= raw.length) throw unsupported();
    return raw.subarray(from, Math.min(raw.length, from + size));
  };

  // The sectors that hold the table of chains.
  const tables: number[] = [];
  for (let k = 0; k < 109; k += 1) {
    const n = file.u32(76 + k * 4);
    if (n < 0xfffffffa) tables.push(n);
  }
  let more = file.u32(68);
  const seen = new Set<number>();
  while (more < 0xfffffffa) {
    if (seen.has(more) || tables.length > sectors) throw unsupported();
    seen.add(more);
    const list = new Bytes(sector(more));
    for (let k = 0; k < perSector - 1; k += 1) {
      const n = list.u32(k * 4);
      if (n < 0xfffffffa) tables.push(n);
    }
    more = list.u32(size - 4);
  }
  const loaded = new Map<number, Bytes>();
  const next = (n: number): number => {
    const index = Math.floor(n / perSector);
    let table = loaded.get(index);
    if (!table) {
      const at = tables[index];
      if (at === undefined) throw unsupported();
      table = new Bytes(sector(at));
      loaded.set(index, table);
    }
    return table.u32((n % perSector) * 4);
  };
  const chain = (start: number, most: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let n = start;
    let length = 0;
    // A chain that loops can only be longer than the file has sectors.
    while (n < 0xfffffffa && length < most) {
      if (parts.length > sectors) throw unsupported();
      const part = sector(n);
      parts.push(part);
      length += part.length;
      n = next(n);
    }
    const all = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all.subarray(0, Math.min(length, most));
  };

  const directory = new Bytes(chain(file.u32(48), MAX_ENTRIES * 128));
  const entries = Math.floor(directory.length / 128);
  const entry = (n: number) => {
    const at = n * 128;
    const name = utf16(directory.part(at, Math.max(0, Math.min(64, directory.u16(at + 64)) - 2)));
    return { name, type: directory.u8(at + 66), left: directory.u32(at + 68), right: directory.u32(at + 72), child: directory.u32(at + 76), start: directory.u32(at + 116), size: directory.u32(at + 120) };
  };
  const root = entry(0);
  const cutoff = file.u32(56);
  let mini: { data: Uint8Array; table: Bytes } | null = null;
  const small = (start: number, length: number): Uint8Array => {
    mini ??= { data: chain(root.start, root.size), table: new Bytes(chain(file.u32(60), raw.length)) };
    const out = new Uint8Array(length);
    let n = start;
    for (let at = 0; at < length; at += 64) {
      const from = n * 64;
      if (n >= 0xfffffffa || from >= mini.data.length) throw unsupported();
      out.set(mini.data.subarray(from, Math.min(from + 64, from + length - at)), at);
      n = mini.table.u32(n * 4);
    }
    return out;
  };

  const streams = new Map<string, () => Uint8Array>();
  const waiting = [root.child];
  const visited = new Set<number>();
  while (waiting.length > 0) {
    const n = waiting.pop()!;
    if (n >= entries || visited.has(n)) continue;
    visited.add(n);
    const one = entry(n);
    waiting.push(one.left, one.right);
    if (one.type !== 2) continue;
    streams.set(one.name, () => {
      if (one.size > raw.length) throw unsupported();
      return one.size < cutoff ? small(one.start, one.size) : chain(one.start, one.size);
    });
  }
  return streams;
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const isRtl = (text: string) => {
  const strong = /\p{L}/u.exec(text);
  return strong !== null && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u.test(strong[0]);
};

// ---- Word ----------------------------------------------------------------

interface ParagraphLook {
  style: number;
  inTable: boolean;
  /** This paragraph is only the mark that ends a table's row. */
  rowEnd: boolean;
  rtl: boolean;
}

const PLAIN: ParagraphLook = { style: 0, inTable: false, rowEnd: false, rtl: false };

/** How the paragraphs look, by where in the file their text lies. */
function paragraphLooks(doc: Bytes, table: Bytes): { from: number; to: number; look: ParagraphLook }[] {
  const at = doc.u32(0x102);
  const length = doc.u32(0x106);
  if (length < 12) return [];
  const count = Math.floor((length - 4) / 8);
  const looks: { from: number; to: number; look: ParagraphLook }[] = [];
  for (let k = 0; k < count && looks.length < MAX_PARAGRAPHS * 4; k += 1) {
    const sheet = new Bytes(doc.part((table.u32(at + (count + 1) * 4 + k * 4) & 0x3fffff) * 512, 512));
    const runs = sheet.u8(511);
    if ((runs + 1) * 4 + runs * 13 > 511) continue;
    for (let n = 0; n < runs; n += 1) {
      let where = sheet.u8((runs + 1) * 4 + n * 13) * 2;
      const look = { ...PLAIN };
      if (where > 0) {
        let size = sheet.u8(where) * 2 - 1;
        where += 1;
        if (size < 0) {
          size = sheet.u8(where) * 2;
          where += 1;
        }
        const end = Math.min(511, where + size);
        if (where + 2 <= end) look.style = sheet.u16(where);
        let pos = where + 2;
        while (pos + 3 <= end) {
          const code = sheet.u16(pos);
          pos += 2;
          const first = sheet.u8(pos);
          if (code === 0x2416) look.inTable = first !== 0;
          if (code === 0x2417) look.rowEnd = first !== 0;
          if (code === 0x2441) look.rtl = first !== 0;
          const kind = code >> 13;
          if (code === 0xd608) pos += (pos + 2 <= end ? sheet.u16(pos) : 0) + 1;
          else if (kind === 6) pos += first + 1;
          else pos += kind === 0 || kind === 1 ? 1 : kind === 3 ? 4 : kind === 7 ? 3 : 2;
        }
      }
      looks.push({ from: sheet.u32(n * 4), to: sheet.u32(n * 4 + 4), look });
    }
  }
  return looks.sort((a, b) => a.from - b.from);
}

/** A paragraph's own letters: fields as their result only, pictures and marks left out. */
function wordLetters(text: string): string {
  let out = '';
  // Whether each field we are inside is still in its instruction ("HYPERLINK …"), which is not shown.
  const fields: boolean[] = [];
  let hiddenFields = 0;
  for (const letter of text) {
    const code = letter.charCodeAt(0);
    if (code === 0x13) {
      fields.push(true);
      hiddenFields += 1;
    } else if (code === 0x14) {
      if (fields[fields.length - 1]) {
        fields[fields.length - 1] = false;
        hiddenFields -= 1;
      }
    } else if (code === 0x15) {
      if (fields.pop()) hiddenFields -= 1;
    } else if (hiddenFields > 0) continue;
    else if (code === 0x0b) out += '\n';
    else if (code === 0x1e) out += '-';
    else if (code === 0x09) out += '\t';
    else if (code >= 0x20) out += letter;
  }
  return out;
}

function readWord(streams: Map<string, () => Uint8Array>): string {
  const doc = new Bytes(streams.get('WordDocument')!());
  if (doc.u16(0) !== 0xa5ec || doc.u16(2) < 0xc1) throw unsupported();
  const flags = doc.u16(0x0a);
  if (flags & 0x0100) throw new LegacyError('E_PASSWORD');
  const table = streams.get(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) throw unsupported();
  const side = new Bytes(table());
  // The pieces the text is in, in reading order.
  let at = doc.u32(0x1a2);
  const end = at + doc.u32(0x1a6);
  while (at < end && side.u8(at) === 1) at += 3 + side.u16(at + 1);
  if (at >= end || side.u8(at) !== 2) throw unsupported();
  const pieces = Math.floor((side.u32(at + 1) - 4) / 12);
  if (pieces < 1 || pieces > MAX_PIECES) throw unsupported();
  at += 5;
  // The body only: notes, headers and comments come after it.
  const letters = Math.min(doc.u32(0x4c), MAX_LETTERS);

  const looks = paragraphLooks(doc, side);
  const lookAt = (where: number): ParagraphLook => {
    let low = 0;
    let high = looks.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const one = looks[middle]!;
      if (where < one.from) high = middle - 1;
      else if (where >= one.to) low = middle + 1;
      else return one.look;
    }
    return PLAIN;
  };

  let body = '';
  let paragraphs = 0;
  let current = '';
  let cell: string[] = [];
  let row: string[] = [];
  let rows: string[][] = [];
  let rowsRtl = false;
  const closeTable = () => {
    if (cell.length > 0) row.push(cell.join('\n'));
    if (row.length > 0) rows.push(row);
    if (rows.length > 0) body += tableOf(rows, rowsRtl);
    cell = [];
    row = [];
    rows = [];
    rowsRtl = false;
  };
  const endParagraph = (mark: number, where: number) => {
    paragraphs += 1;
    const look = lookAt(where);
    const text = wordLetters(current);
    current = '';
    if (mark === 7 || look.inTable) {
      if (look.rowEnd) {
        rows.push(row);
        row = [];
        cell = [];
        return;
      }
      if (isRtl(text)) rowsRtl = true;
      cell.push(text);
      if (mark === 7) {
        row.push(cell.join('\n'));
        cell = [];
      }
      return;
    }
    closeTable();
    if (!text.trim()) return;
    const dir = isRtl(text) || (look.rtl && !/\p{L}/u.test(text)) ? ' dir="rtl"' : '';
    const tag = look.style >= 1 && look.style <= 6 ? `h${look.style}` : 'p';
    body += `<${tag}${dir}>${escape(text).replace(/\n/g, '<br>')}</${tag}>`;
  };

  for (let k = 0; k < pieces && paragraphs < MAX_PARAGRAPHS; k += 1) {
    const from = side.u32(at + k * 4);
    const to = Math.min(side.u32(at + k * 4 + 4), letters);
    if (from >= letters) break;
    if (to < from) throw unsupported();
    const place = side.u32(at + (pieces + 1) * 4 + k * 8 + 2);
    const narrow = (place & 0x40000000) !== 0;
    const start = narrow ? (place & 0x3fffffff) / 2 : place & 0x3fffffff;
    const width = narrow ? 1 : 2;
    const raw = doc.part(Math.floor(start), (to - from) * width);
    const text = narrow ? latin(raw) : utf16(raw);
    let since = 0;
    for (let n = 0; n < text.length && paragraphs < MAX_PARAGRAPHS; n += 1) {
      const code = text.charCodeAt(n);
      if (code !== 0x0d && code !== 0x07 && code !== 0x0c) continue;
      current += text.slice(since, n);
      since = n + 1;
      endParagraph(code, Math.floor(start) + n * width);
    }
    current += text.slice(since);
  }
  if (current) endParagraph(0x0d, -1);
  closeTable();
  return page(body);
}

function tableOf(rows: readonly string[][], rtl: boolean): string {
  const lines = rows.map((cells) => `<tr>${cells.map((text) => `<td>${escape(text).replace(/\n/g, '<br>')}</td>`).join('')}</tr>`);
  return `<table border="1"${rtl ? ' dir="rtl"' : ''}>${lines.join('')}</table>`;
}

// ---- Excel ---------------------------------------------------------------

/** A record and the ones that carry on from it, read as one run of bytes. */
class Joined {
  private part = 0;
  private at = 0;
  constructor(private readonly parts: readonly Bytes[]) {}
  private settle(): Bytes {
    let part = this.parts[this.part];
    while (part && this.at >= part.length) {
      this.part += 1;
      this.at = 0;
      part = this.parts[this.part];
    }
    if (!part) throw unsupported();
    return part;
  }
  u8(): number {
    const part = this.settle();
    this.at += 1;
    return part.u8(this.at - 1);
  }
  u16(): number {
    return this.u8() + this.u8() * 256;
  }
  u32(): number {
    return this.u16() + this.u16() * 65536;
  }
  skip(count: number): void {
    let left = count;
    while (left > 0) {
      const part = this.settle();
      const step = Math.min(left, part.length - this.at);
      this.at += step;
      left -= step;
    }
  }
  /** Letters, which may go on in the next record, whose first byte then says again how wide they are. */
  letters(count: number, wide: boolean): string {
    let left = count;
    let isWide = wide;
    let out = '';
    while (left > 0) {
      let part = this.parts[this.part];
      if (!part) throw unsupported();
      if (this.at >= part.length) {
        this.part += 1;
        this.at = 0;
        part = this.parts[this.part];
        if (!part || part.length === 0) throw unsupported();
        isWide = (part.u8(0) & 1) !== 0;
        this.at = 1;
      }
      const width = isWide ? 2 : 1;
      const step = Math.min(left, Math.floor((part.length - this.at) / width));
      if (step === 0) {
        if (this.at >= part.length) continue;
        throw unsupported();
      }
      const raw = part.part(this.at, step * width);
      out += isWide ? utf16(raw) : latin(raw);
      this.at += step * width;
      left -= step;
    }
    return out;
  }
}

/** A string that sits inside one record: how many letters, how wide, the letters. */
function shortText(data: Bytes, at: number, lengthBytes: 1 | 2): string {
  const count = lengthBytes === 1 ? data.u8(at) : data.u16(at);
  const wide = (data.u8(at + lengthBytes) & 1) !== 0;
  const raw = data.part(at + lengthBytes + 1, count * (wide ? 2 : 1));
  return wide ? utf16(raw) : latin(raw);
}

/** Excel's short form of a number: 30 bits, whole or not, maybe in hundredths. */
export function shortNumber(rk: number): number {
  let value: number;
  if (rk & 2) value = rk >> 2;
  else {
    const view = new DataView(new ArrayBuffer(8));
    view.setUint32(4, rk & 0xfffffffc, true);
    value = view.getFloat64(0, true);
  }
  return rk & 1 ? value / 100 : value;
}

const CELL_ERRORS: Record<number, string> = { 0: '#NULL!', 7: '#DIV/0!', 15: '#VALUE!', 23: '#REF!', 29: '#NAME?', 36: '#NUM!', 42: '#N/A' };

/** A workbook as a page, and what of it is not in the page. */
export interface LegacyWorkbook {
  page: string;
  /** Pictures and charts: none is read. */
  pictures: number;
  /** Rows, columns or sheets past the limits. */
  truncated: boolean;
}

function readExcel(streams: Map<string, () => Uint8Array>): LegacyWorkbook {
  const book = new Bytes(streams.get('Workbook')!());
  let records = 0;
  const each = (start: number, visit: (type: number, data: Bytes, at: number, size: number) => boolean | void) => {
    let at = start;
    // A chart is kept inside its sheet as a part of its own, with a start, an
    // end and copies of numbers: not cells, and its end is not the sheet's.
    let inside = 0;
    while (at + 4 <= book.length) {
      records += 1;
      if (records > MAX_RECORDS) return;
      const type = book.u16(at);
      const size = book.u16(at + 2);
      if (at + 4 + size > book.length) return;
      if (type === 0x809) inside += 1;
      if (inside < 2 && (visit(type, new Bytes(book.part(at + 4, size)), at, size) === false || type === 0x0a)) return;
      if (type === 0x0a) inside -= 1;
      at += 4 + size;
    }
  };

  const sheets: { name: string; at: number }[] = [];
  const strings: string[] = [];
  const formats = new Map<number, string>();
  const styles: number[] = [];
  let from1904 = false;
  let pictures = 0;
  let truncated = false;
  each(0, (type, data, at, size) => {
    if (type === 0x809 && data.u16(0) !== 0x600) throw unsupported();
    if (type === 0x2f) throw new LegacyError('E_PASSWORD');
    if (type === 0x22) from1904 = data.u16(0) === 1;
    if (type === 0x41e) formats.set(data.u16(0), shortText(data, 2, 2));
    if (type === 0xe0) styles.push(data.u16(2));
    // Sheets of cells that are not hidden; charts and macros are other types.
    if (type === 0x85 && (data.u8(4) & 3) === 0) {
      if (data.u8(5) === 2) pictures += 1;
      else if (data.u8(5) === 0 && sheets.length >= MAX_SHEETS) truncated = true;
      else if (data.u8(5) === 0) sheets.push({ name: shortText(data, 6, 1), at: data.u32(0) });
    }
    if (type === 0xfc) {
      const parts = [data];
      let next = at + 4 + size;
      while (next + 4 <= book.length && book.u16(next) === 0x3c) {
        const length = book.u16(next + 2);
        parts.push(new Bytes(book.part(next + 4, length)));
        next += 4 + length;
      }
      const all = new Joined(parts);
      all.skip(4);
      const count = Math.min(all.u32(), MAX_STRINGS);
      let letters = 0;
      for (let k = 0; k < count && letters < MAX_LETTERS * 2; k += 1) {
        const length = all.u16();
        const flags = all.u8();
        const runs = flags & 8 ? all.u16() : 0;
        const extra = flags & 4 ? all.u32() : 0;
        strings.push(all.letters(length, (flags & 1) !== 0));
        letters += length;
        all.skip(runs * 4 + extra);
      }
    }
  });

  const shapes = new Map<number, NumberShape>();
  const shown = (value: number, style: number) => {
    const id = styles[style] ?? 0;
    let shape = shapes.get(id);
    if (!shape) {
      shape = shapeOf(formats.get(id) ?? BUILT_IN[id]);
      shapes.set(id, shape);
    }
    return showNumber(value, shape, from1904);
  };

  let cells = 0;
  let body = '';
  for (const sheet of sheets) {
    const rows = new Map<number, string[]>();
    let rtl = false;
    let waiting: [number, number] | null = null;
    const put = (row: number, column: number, text: string) => {
      if (!text) return;
      if (row >= MAX_ROWS || column >= MAX_COLUMNS || cells >= MAX_CELLS) {
        truncated = true;
        return;
      }
      cells += 1;
      const line = rows.get(row) ?? [];
      line[column] = text;
      rows.set(row, line);
    };
    each(sheet.at, (type, data) => {
      switch (type) {
        case 0x5d:
          // A drawn thing: a chart is 5 and a picture 8; buttons and notes are others.
          if (data.length >= 6 && data.u16(0) === 0x15 && (data.u16(4) === 5 || data.u16(4) === 8)) pictures += 1;
          break;
        case 0x23e:
          rtl = (data.u16(0) & 0x40) !== 0;
          break;
        case 0xfd:
          put(data.u16(0), data.u16(2), strings[data.u32(6)] ?? '');
          break;
        case 0x204:
          put(data.u16(0), data.u16(2), shortText(data, 6, 2));
          break;
        case 0x203:
          put(data.u16(0), data.u16(2), shown(data.f64(6), data.u16(4)));
          break;
        case 0x27e:
          put(data.u16(0), data.u16(2), shown(shortNumber(data.i32(6)), data.u16(4)));
          break;
        case 0xbd:
          for (let k = 0; 4 + k * 6 + 8 <= data.length; k += 1) put(data.u16(0), data.u16(2) + k, shown(shortNumber(data.i32(6 + k * 6)), data.u16(4 + k * 6)));
          break;
        case 0x205:
          put(data.u16(0), data.u16(2), data.u8(7) ? (CELL_ERRORS[data.u8(6)] ?? '#') : data.u8(6) ? 'TRUE' : 'FALSE');
          break;
        case 0x06:
          // A formula, with its last answer; an answer in words comes in the next record.
          if (data.u16(12) !== 0xffff) put(data.u16(0), data.u16(2), shown(data.f64(6), data.u16(4)));
          else if (data.u8(6) === 0) waiting = [data.u16(0), data.u16(2)];
          else if (data.u8(6) === 1) put(data.u16(0), data.u16(2), data.u8(8) ? 'TRUE' : 'FALSE');
          else if (data.u8(6) === 2) put(data.u16(0), data.u16(2), CELL_ERRORS[data.u8(8)] ?? '#');
          break;
        case 0x207:
          if (waiting) put(waiting[0], waiting[1], shortText(data, 0, 2));
          waiting = null;
          break;
      }
    });
    if (rows.size === 0) continue;
    const order = [...rows.keys()].sort((a, b) => a - b);
    const used = [...rows.values()];
    const width = used.reduce((most, line) => Math.max(most, line.length), 0);
    let first = width;
    for (const line of used) first = Math.min(first, line.findIndex((text) => text !== undefined));
    const lines = order.map((row) => Array.from({ length: width - first }, (_, k) => rows.get(row)![first + k] ?? ''));
    body += `<h2${isRtl(sheet.name) || rtl ? ' dir="rtl"' : ''}>${escape(sheet.name)}</h2>${tableOf(lines, rtl)}`;
  }
  return { page: page(body), pictures, truncated };
}

// ---- PowerPoint ----------------------------------------------------------

function readPowerPoint(streams: Map<string, () => Uint8Array>): string {
  const file = new Bytes(streams.get('PowerPoint Document')!());
  const user = streams.get('Current User');
  if (!user) throw unsupported();
  const now = new Bytes(user());
  if (now.u32(12) === 0xf3d1c4df) throw new LegacyError('E_PASSWORD');
  // Where each part is now: every save adds a list, the newest first.
  const places = new Map<number, number>();
  let edit = now.u32(16);
  let documentId = 0;
  const edits = new Set<number>();
  while (edit > 0 && !edits.has(edit) && edits.size < 1000) {
    edits.add(edit);
    if (file.u16(edit + 2) !== 0xff5) throw unsupported();
    if (!documentId) documentId = file.u32(edit + 24);
    const list = file.u32(edit + 20);
    if (file.u16(list + 2) !== 0x1772) throw unsupported();
    const end = Math.min(file.length, list + 8 + file.u32(list + 4));
    let at = list + 8;
    while (at + 4 <= end) {
      const head = file.u32(at);
      const first = head & 0xfffff;
      const count = head >>> 20;
      at += 4;
      for (let k = 0; k < count && at + 4 <= end; k += 1, at += 4) if (!places.has(first + k)) places.set(first + k, file.u32(at));
    }
    edit = file.u32(edit + 16);
  }

  let records = 0;
  /** Every record inside the one at `at`, in order; `visit` answers false to stay out of one. */
  const walk = (at: number, visit: (type: number, instance: number, from: number, size: number) => boolean | void, depth = 0) => {
    const end = Math.min(file.length, at + 8 + file.u32(at + 4));
    let pos = at + 8;
    while (pos + 8 <= end) {
      records += 1;
      if (records > MAX_RECORDS) return;
      const head = file.u16(pos);
      const size = file.u32(pos + 4);
      if (pos + 8 + size > end) return;
      const inside = visit(file.u16(pos + 2), head >> 4, pos + 8, size);
      if ((head & 0xf) === 0xf && inside !== false && depth < MAX_DEPTH) walk(pos, visit, depth + 1);
      pos += 8 + size;
    }
  };
  const textOf = (type: number, from: number, size: number) => (type === 0xfa0 ? utf16(file.part(from, size - (size % 2))) : latin(file.part(from, size)));

  // The slides in their order, each with the text kept in the outline.
  const slides: { place: number | undefined; outline: { kind: number; text: string }[] }[] = [];
  const start = places.get(documentId);
  if (start === undefined) throw unsupported();
  walk(start, (type, instance, from) => {
    // Instance 0 lists the slides; 1 and 2 are the masters and the notes.
    if (type !== 0xff0 || instance !== 0) return false;
    let kind = 4;
    walk(from - 8, (inner, _instance, at, size) => {
      if (inner === 0x3f3 && slides.length < MAX_SLIDES) slides.push({ place: places.get(file.u32(at)), outline: [] });
      if (inner === 0xf9f) {
        kind = file.u32(at);
        slides[slides.length - 1]?.outline.push({ kind, text: '' });
      }
      if (inner === 0xfa0 || inner === 0xfa8) {
        const last = slides[slides.length - 1]?.outline;
        if (last && last.length > 0) last[last.length - 1] = { kind, text: textOf(inner, at, size) };
      }
    });
    return false;
  });

  let body = '';
  let letters = 0;
  slides.forEach((slide, index) => {
    const texts: { kind: number; text: string }[] = [];
    if (slide.place !== undefined && slide.place + 8 <= file.length && file.u16(slide.place + 2) === 0x3ee) {
      let kind = 4;
      walk(slide.place, (type, _instance, from, size) => {
        if (type === 0xf9f) kind = file.u32(from);
        // This box shows a text of the outline.
        if (type === 0xf9e) {
          const kept = slide.outline[file.u32(from)];
          if (kept) texts.push(kept);
        }
        if (type === 0xfa0 || type === 0xfa8) texts.push({ kind, text: textOf(type, from, size) });
      });
    }
    // A text of the outline that no box claimed is still the slide's.
    for (const kept of slide.outline) if (kept.text && !texts.includes(kept)) texts.push(kept);
    let title = '';
    let rest = '';
    for (const { kind, text } of texts) {
      if (letters > MAX_LETTERS) break;
      letters += text.length;
      const lines = text.split(/[\r\n]/).map((line) => line.replace(/\v/g, ' ').trim()).filter(Boolean);
      // 0 and 6: the title of a slide, and of an opening slide.
      if ((kind === 0 || kind === 6) && !title) title = lines.join(' ');
      else for (const line of lines) rest += `<p${isRtl(line) ? ' dir="rtl"' : ''}>${escape(line)}</p>`;
    }
    const heading = `${index + 1}. ${title}`.trim();
    body += `<h2${isRtl(title) ? ' dir="rtl"' : ''}>${escape(heading)}</h2>${rest}${index < slides.length - 1 ? '<hr>' : ''}`;
  });
  return page(body);
}

/** A 1997 to 2003 Office file as a simple web page; an error for one that is protected, older still, or something else. */
export function legacyOfficePage(bytes: Uint8Array): string {
  const streams = containerStreams(bytes);
  // A newer Office file with a password is kept in the same container.
  if (streams.has('EncryptedPackage')) throw new LegacyError('E_PASSWORD');
  if (streams.has('WordDocument')) return readWord(streams);
  if (streams.has('Workbook')) return readExcel(streams).page;
  if (streams.has('PowerPoint Document')) return readPowerPoint(streams);
  throw unsupported();
}

/** An Excel file of 1997 to 2003, every sheet of it; null when it is another kind of file. */
export function legacyWorkbook(bytes: Uint8Array): LegacyWorkbook | null {
  if (!isContainer(bytes)) return null;
  const streams = containerStreams(bytes);
  if (streams.has('EncryptedPackage')) throw new LegacyError('E_PASSWORD');
  return streams.has('Workbook') ? readExcel(streams) : null;
}
