import type { RemoteDocument } from '../core/client';
import type { ParagraphData, TextLineData } from '../core/types';
import { asksForPassword } from '../state/openCopy';
import { documentStem, exportFileName, pageImageName, pagesArchiveName } from '../state/saveFile';
import type { FileKind } from '../state/saveFile';
import { buildDocx, readsRtl } from './docx';
import { buildLayoutDocx } from './docxLayout';
import { FILE_KINDS } from './formats';
import type { ExportFormat, ImageFormat } from './formats';
import { cellRuns, mainLook, outlinedRuns, outlineOf, ownRuns, readableRuns, shownColor } from './looks';
import type { Outline } from './looks';
import { numbersOf } from './numbers';
import { ownType, paragraphsOf, trimLine } from './paragraphs';
import { encodePng, zipImages } from './png';
import { buildPptx } from './pptx';
import type { Slide, SlideText } from './pptx';
import { compactTable, fillCells, joinWrapped, linkSheets, pageSheets, sheetHasText, signSheets, tableSheets } from './tables';
import type { PageItem, Sheet, SheetMode } from './tables';
import { cellBoxes, cellPlace, linesIn, outsideTables, pageTables, tableBox } from './structure';
import type { ExportTable, LayoutTable } from './structure';
import { buildHtml, buildMarkdown, buildText, cleanText } from './text';
import type { ExportPage } from './text';
import { buildXlsx } from './xlsx';

/**
 * The most pixels one page image may have. A3 at 300 dpi (17 million) fits; a
 * poster at 300 dpi would need gigabytes in the core's memory, so it is drawn
 * at the resolution that does fit, and the panel says so.
 */
export const MAX_PAGE_PIXELS = 25_000_000;

export interface ExportRequest {
  format: ExportFormat;
  /** Page images only: dots per inch. */
  dpi: number;
  /** Excel only: a sheet for each page, or for each table found. */
  sheets?: SheetMode;
  /** PowerPoint only: each page's picture behind its text, or its text alone. */
  slides?: SlideMode;
  /** Word only: the layout kept (the default), or flowing text alone. */
  words?: WordMode;
  /** The open file's name; the export is named after it. */
  name: string;
  /** The page headings of Markdown and HTML, and Excel's sheets: "Page 3", "الصفحة 3". */
  pageLabel: (page: number) => string;
  /** Excel's sheets of tables: "Table 2", "الجدول 2". */
  tableLabel?: (table: number) => string;
  /** The word in the name of the page images' zip: "report (pages).zip". */
  pagesWord: string;
  /** After each page: how many are done, of how many. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Stops the export between pages: the panel was left, the document closed,
   * or Stop pressed. A 1,300-page Word export ran on for many minutes after its
   * document was closed, and leaving and coming back to Export let a second,
   * third and fourth start beside it (break-zood, files-ui).
   */
  signal?: AbortSignal;
}

export interface ExportResult {
  bytes: Uint8Array<ArrayBuffer>;
  fileName: string;
  kind: FileKind;
  /** Some page images were too large for the chosen resolution and were drawn at a lower one. */
  reduced: boolean;
  /** Made from a file that asks for a password, by `exportCurrentFile`: this one opens without. */
  open?: true;
}

/** The reading side of a document, as `RemoteDocument` offers it. */
export type ExportableDocument = Pick<
  RemoteDocument,
  'pageCount' | 'pageSizes' | 'extract_text' | 'text_lines' | 'paragraphs' | 'render_page' | 'call'
>;

/** What export needs from the app: the file as it stands, and a core to read it with. */
export interface ExportSource {
  client: { open(bytes: ArrayBuffer, password?: string): Promise<ExportableDocument & Pick<RemoteDocument, 'info'> & { free(): Promise<void> }> };
  currentFileBytes: () => Promise<ArrayBuffer | null>;
  documentPassword: string | undefined;
}

/**
 * Exports the file as it is now, never the copy Warraq opened.
 *
 * Comments, filled fields and above all redactions are made in EmbedPDF after
 * the file was opened, and Warraq's own copy (`services.document`) does not
 * see them while EmbedPDF is on screen: exporting from it would hand back the
 * very text the person redacted. So the current bytes are opened as a
 * temporary document, read, and freed again whatever happens.
 *
 * Null when a text format finds no text at all — a scan, most likely.
 */
export async function exportCurrentFile(
  source: ExportSource,
  request: ExportRequest,
  password: string | undefined = source.documentPassword,
): Promise<ExportResult | null> {
  const { signal } = request;
  signal?.throwIfAborted();
  const bytes = await source.currentFileBytes();
  if (!bytes) throw new Error('E_NO_FILE: there is no file to export');
  signal?.throwIfAborted();
  const doc = await source.client.open(bytes, password);
  try {
    // Every format reports each page done: that is where a stop is heard.
    const onProgress = (done: number, total: number) => {
      signal?.throwIfAborted();
      request.onProgress?.(done, total);
    };
    const result = await exportDocument(doc, { ...request, onProgress });
    signal?.throwIfAborted();
    return result && asksForPassword(doc, password) ? { ...result, open: true } : result;
  } finally {
    await doc.free().catch(() => undefined);
  }
}

/** One export of an open document; `exportCurrentFile` is the one to call. */
export async function exportDocument(doc: ExportableDocument, request: ExportRequest): Promise<ExportResult | null> {
  if (doc.pageCount < 1) return null;
  switch (request.format) {
    case 'png':
    case 'jpg':
    case 'webp':
      return exportImages(doc, request);
    case 'xlsx':
      return exportSheets(doc, request);
    case 'pptx':
      return exportSlides(doc, request);
    case 'docx':
      return request.words === 'text' ? exportText(doc, 'docx', request) : exportWordLayout(doc, request);
    default:
      return exportText(doc, request.format, request);
  }
}

/** PowerPoint: each page's picture behind its text boxes, or only the text boxes. */
export type SlideMode = 'picture' | 'text';

/** Word: each page as it looks, or the text as flowing paragraphs. */
export type WordMode = 'layout' | 'text';

/**
 * Excel: what the core finds on each page (`export.tables`) — tables drawn
 * with rules or lined up in columns, and the lines around them — as a
 * sheet for each page, or a sheet for each table. A document with no
 * tables at all still gets its pages.
 */
async function exportSheets(doc: ExportableDocument, request: ExportRequest): Promise<ExportResult | null> {
  const pages: PageItem[][] = [];
  const linked: { text: string; uri: string }[] = [];
  const numbered: Pick<TextLineData, 'text' | 'numbers'>[] = [];
  for (let index = 0; index < doc.pageCount; index += 1) {
    const [{ result }, { result: read }] = await Promise.all([
      doc.call<{ items: PageItem[] }>('export.tables', { page: index }),
      doc.call<{ lines: TextLineData[] }>('export.lines', { page: index, reading: true }),
    ]);
    // Tables without their empty columns and rows, their cells' wrapped lines
    // joined; one with nothing in it is no table.
    const items = result.items.flatMap((item): PageItem[] =>
      item.kind !== 'table' ? [item] : [joinWrapped(compactTable(item))].filter((table) => table.rows.length > 0),
    );
    if (items.some((item) => item.kind === 'table')) await fillTables(doc, index, items);
    pages.push(items);
    for (const line of read.lines) {
      numbered.push({ text: line.text, numbers: line.numbers });
      const own = trimLine(line);
      for (const link of own.links) linked.push({ text: own.text.slice(link.from, link.to), uri: link.uri });
    }
    request.onProgress?.(index + 1, doc.pageCount);
  }
  let sheets: Sheet[] = request.sheets === 'table' ? tableSheets(pages, (k) => request.tableLabel?.(k) ?? `Table ${k}`) : [];
  if (sheets.length === 0) sheets = pageSheets(pages, request.pageLabel);
  if (!sheets.some(sheetHasText)) return null;
  linkSheets(sheets, linked);
  signSheets(sheets, numbersOf(numbered));
  return { bytes: buildXlsx(sheets), fileName: exportFileName(request.name, 'xlsx'), kind: FILE_KINDS.xlsx, reduced: false };
}

/** Gives the tables of a page the colours behind their cells, from the page drawn without its text. */
async function fillTables(doc: ExportableDocument, index: number, items: readonly PageItem[]): Promise<void> {
  const [width, height] = doc.pageSizes[index] ?? [612, 792];
  const scale = Math.min(1, Math.sqrt(MAX_PAGE_PIXELS / Math.max(1, width * height)));
  const { result: picture, blobs } = await doc.call<{ width: number; height: number }>('export.picture', { page: index, scale });
  const rgba = new Uint8Array(blobs[0] ?? new ArrayBuffer(0));
  if (rgba.length < picture.width * picture.height * 4) return;
  for (const item of items) if (item.kind === 'table') fillCells(item, rgba, picture.width, picture.height, picture.width / width);
}

/** PowerPoint's page pictures: sharp enough to read at 144 dpi, within the pixel budget. */
const SLIDE_SCALE = 2;

/**
 * The colour a paragraph's text is drawn in: the page drawn with its text
 * and without it differ exactly where the letters are, and those pixels of
 * the first are the ink. Black when nothing tells.
 */
export function inkColour(
  full: Uint8Array | Uint8ClampedArray,
  bare: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  box: { x: number; y: number; width: number; height: number },
): string {
  return inkOf(full, bare, width, height, box) ?? '000000';
}

/**
 * A pixel is of the middle of a stroke when it differs at least `INK_CORE`
 * of what the pixel `INK_STRONGEST` of the way up the differing ones does.
 */
const INK_CORE = 0.9;
const INK_STRONGEST = 0.85;
/**
 * So much of what differs, or more, is in the colour the file gives most of
 * the letters: then that is their colour. The strongest alone are not always
 * theirs. Of dark words with some white ones on green the white are, and the
 * whole paragraph came out white (2027-01-01). And few dots of small or thin
 * type are as black as it is: of Courier at 8 points one in fifty, and it came
 * out grey, another grey on a Mac. See-through letters have none. Nor have
 * hollow ones, filled in the colour of the page: nobody sees that colour, and
 * the pale rim of their outline is no more of it than the page is.
 */
const INK_OWN = 0.005;
/** How far a colour may be from the file's and still be it, in each of red, green and blue: a screen's colours are not quite a printer's. */
const INK_NEAR = 40;

/**
 * The ink of `inkColour`, or null where the two drawings do not differ: the
 * text is part of the picture itself (letters a picture is painted through).
 * `main` is the colour the file gives most of the letters, where it is known.
 */
export function inkOf(
  full: Uint8Array | Uint8ClampedArray,
  bare: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  box: { x: number; y: number; width: number; height: number },
  main?: string,
): string | null {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(width, Math.ceil(box.x + box.width));
  const y1 = Math.min(height, Math.ceil(box.y + box.height));
  // Each differing pixel with how far it differs. A letter's edge is the
  // ink thinned into the paper behind it, so the colour is asked of the
  // pixels that differ most — the middle of the strokes. The mean of every
  // differing pixel made white letters on navy a pale grey-blue, and black
  // letters grey, the smaller the type the more. "Most" is what the
  // strongest sixth reaches, not the single strongest pixel, so one black
  // word does not colour a red paragraph.
  const differing: [number, number, number, number][] = [];
  const [red, green, blue] = [0, 2, 4].map((k) => parseInt((main ?? '').slice(k, k + 2), 16)) as [number, number, number];
  const isMain = (dots: Uint8Array | Uint8ClampedArray, p: number) =>
    Math.abs(dots[p]! - red) <= INK_NEAR && Math.abs(dots[p + 1]! - green) <= INK_NEAR && Math.abs(dots[p + 2]! - blue) <= INK_NEAR;
  let own = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = (y * width + x) * 4;
      const difference = Math.abs(full[p]! - bare[p]!) + Math.abs(full[p + 1]! - bare[p + 1]!) + Math.abs(full[p + 2]! - bare[p + 2]!);
      if (difference <= 60) continue;
      differing.push([full[p]!, full[p + 1]!, full[p + 2]!, difference]);
      if (main && isMain(full, p) && !isMain(bare, p)) own += 1;
    }
  }
  if (differing.length === 0) return null;
  if (main && own >= differing.length * INK_OWN) return main;
  const ranked = differing.map((px) => px[3]).sort((a, b) => a - b);
  const most = ranked[Math.min(ranked.length - 1, Math.floor(ranked.length * INK_STRONGEST))]!;
  const ink = differing.filter((px) => px[3] >= most * INK_CORE);
  const mean = [0, 1, 2].map((c) => Math.round(ink.reduce((sum, px) => sum + px[c]!, 0) / ink.length));
  return mean.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** A piece of a page, in points from its top left corner. */
type TextBox = { x: number; y: number; width: number; height: number };

/** What most of `box` is without its text; white where there is no picture to ask. */
function groundOf(bare: Uint8Array, width: number, height: number, box: TextBox): string {
  const [x0, x1] = [Math.max(0, Math.floor(box.x)), Math.min(width, Math.ceil(box.x + box.width))];
  const [y0, y1] = [Math.max(0, Math.floor(box.y)), Math.min(height, Math.ceil(box.y + box.height))];
  const counts = new Map<number, number>();
  if (bare.length >= width * height * 4)
    for (let y = y0; y < y1; y += 1)
      for (let x = x0; x < x1; x += 1) {
        const p = (y * width + x) * 4;
        const colour = (bare[p]! << 16) | (bare[p + 1]! << 8) | bare[p + 2]!;
        counts.set(colour, (counts.get(colour) ?? 0) + 1);
      }
  let most = 0xffffff;
  for (const [colour, count] of counts) if (count > (counts.get(most) ?? 0)) most = colour;
  return most.toString(16).padStart(6, '0').toUpperCase();
}

/** The colour of letters with a line round them: hollow ones have the line's. */
const colorWith = (outline: Outline, main: string | undefined): string => (outline.hollow ? outline.color : (main ?? outline.color));

/**
 * Each page laid out as it is: its picture drawn without text (or, for a
 * scan, as it is) and its paragraphs as boxes where they were, in their
 * lines, size, colour and face. PowerPoint's slides and Word's layout pages.
 * `withPicture` false: the boxes alone, in black.
 */
async function layoutPages(
  doc: ExportableDocument,
  request: ExportRequest,
  withPicture: boolean,
  withTables = false,
): Promise<{ pages: Slide[]; reduced: boolean }> {
  const pages: Slide[] = [];
  let reduced = false;
  for (let index = 0; index < doc.pageCount; index += 1) {
    const [width, height] = doc.pageSizes[index] ?? [612, 792];
    const fits = Math.sqrt(MAX_PAGE_PIXELS / Math.max(1, width * SLIDE_SCALE * height * SLIDE_SCALE));
    const scale = fits < 1 ? SLIDE_SCALE * fits : SLIDE_SCALE;
    if (fits < 1 && withPicture) reduced = true;
    // The editor's lines: one crossing a table's columns is cut into a piece per column.
    const [{ result: { lines } }, blocks, picture, items] = await Promise.all([
      doc.call<{ lines: TextLineData[] }>('export.lines', { page: index }),
      doc.paragraphs(index),
      withPicture
        ? // The lines under and through words are the words' own: they would stay behind when one is edited.
          doc.call<{ width: number; height: number; textHidden: boolean }>('export.picture', { page: index, scale, wordLines: false })
        : Promise.resolve({ result: { width: 0, height: 0, textHidden: false }, blobs: [] as ArrayBuffer[] }),
      withTables ? doc.call<{ items: PageItem[] }>('export.tables', { page: index }).then((reply) => reply.result.items) : Promise.resolve([] as PageItem[]),
    ]);
    const bare = new Uint8Array(picture.blobs[0] ?? new ArrayBuffer(0));
    const { width: w, height: h, textHidden } = picture.result;
    // With no picture behind them the tables draw their own shades.
    if (!withPicture && items.some((item) => item.kind === 'table')) await fillTables(doc, index, items);
    const found = pageTables(items, lines);
    const paragraphs = paragraphsOf(outsideTables(lines, found), blocks).filter((p) => (p.lines?.length ?? 0) > 0);
    // Only for the text's colour; a scan's text is invisible anyway, and
    // text alone is black.
    const full = withPicture && !textHidden && (paragraphs.length > 0 || found.length > 0) ? await doc.render_page(index, scale) : null;
    const inkAt: InkAt = (box, main) =>
      full && full.width === w && full.height === h
        ? inkOf(full.rgba, bare, w, h, { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale }, main)
        : undefined;
    const groundAt = (box: TextBox) => groundOf(bare, w, h, { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale });
    const texts: SlideText[] = paragraphs.map((p) => {
      const own = p.lines!;
      const x = Math.min(...own.map((l) => l.x));
      const y = Math.min(...own.map((l) => l.y));
      const box = {
        x,
        y,
        width: Math.max(...own.map((l) => l.x + l.width)) - x,
        height: Math.max(...own.map((l) => l.y + l.height)) - y,
      };
      // Text set up the page has boxes far taller than wide: its size is its thickness.
      const vertical = own.every((l) => l.height > l.width * 2.5) && own.some((l) => l.text.trim().length > 2);
      const size = vertical
        ? Math.max(4, Math.min(96, Math.min(...own.map((l) => l.width)) / 1.2))
        : (p.fontSize ?? Math.max(4, Math.min(96, own[0]!.height / 1.2)));
      const steps = own.slice(1).map((l, k) => l.y - own[k]!.y);
      const pitch = steps.length > 0 ? steps.reduce((a, b) => a + b, 0) / steps.length : null;
      const trimmed = own.map(trimLine);
      const main = mainLook(own);
      const ink = inkAt(box, main.color);
      const ground = groundAt(box);
      const outline = textHidden ? undefined : outlineOf(main.color, main.outline, ground);
      // What the box is set in, so that what differs from it is told as different.
      const runs = textHidden ? [] : own.map((l) => outlinedRuns(ownRuns(l, { ...main, font: p.font, size }), main, ground));
      return {
        ...(own.length === 1 && !vertical ? standing(own[0]!, box, size) : box),
        lines: trimmed.map((l) => l.text),
        direction: p.direction,
        alignment: p.alignment,
        size,
        pitch,
        color: outline ? colorWith(outline, main.color) : shownColor(ink, textHidden ? undefined : main.color),
        ...(outline ? { outline } : {}),
        vertical,
        ...(p.font ? { font: p.font } : {}),
        // Drawn into the picture already: there to find and copy, not to see twice.
        ...(ink === null ? { hidden: true } : {}),
        ...(trimmed.some((l) => l.links.length > 0) ? { links: trimmed.map((l) => l.links) } : {}),
        ...(trimmed.some((l) => l.numbers) ? { numbers: trimmed.map((l) => l.numbers ?? []) } : {}),
        ...(runs.some((r) => r.length > 0) ? { runs: withPicture ? runs : runs.map((r) => readableRuns(r)) } : {}),
      };
    });
    const tables = found.map((table) => dressed(table, lines, blocks, inkAt, groundAt, { color: !textHidden, bare: !withPicture }));
    const hasPicture = w > 0 && h > 0 && bare.length >= w * h * 4 && (textHidden || !blank(bare));
    pages.push({
      width,
      height,
      picture: hasPicture ? encodePng(w, h, bare, scale * 72) : null,
      texts,
      hiddenText: textHidden,
      ...(tables.length > 0 ? { tables } : {}),
    });
    request.onProgress?.(index + 1, doc.pageCount);
  }
  return { pages, reduced };
}

/**
 * The box of one line of several looks, by where its letters stand and not by
 * its own box, which is its topmost letter's: with a raised 2 and a larger
 * word the line stood on the one under it. Its first line is as far under a
 * box's top as its largest letters are high.
 */
function standing<T extends { y: number; height: number }>(line: TextLineData, box: T, size: number): T & { largest?: number } {
  const runs = line.runs ?? [];
  if (line.baseline === undefined || runs.length < 2) return box;
  const largest = Math.max(size, ...runs.map((run) => run.size));
  return { ...box, y: line.baseline - largest, height: largest * 1.2, ...(largest > size ? { largest } : {}) };
}

/** Whether a line lies over most of a cell's letters (`[x, y, width, height]`). */
function covers(line: { x: number; y: number; width: number; height: number }, [x, y, width, height]: readonly [number, number, number, number]): boolean {
  const across = Math.min(line.x + line.width, x + width) - Math.max(line.x, x);
  const down = Math.min(line.y + line.height, y + height) - Math.max(line.y, y);
  return across > 0.5 * width && down > 0.5 * height;
}

/** What the page's two drawings say a box's letters are painted in: null for letters of the picture's own, undefined where nothing was drawn to ask. */
type InkAt = (box: TextBox, main?: string) => string | null | undefined;

/**
 * How a table's cells look: each one's face, size, colour and side, and its
 * words of another look. `color` false: the page's text is not seen (a
 * scan's), and its own colours say nothing. `bare`: no picture is behind it,
 * so words too light for the ground they are left on are black.
 */
function dressed(table: ExportTable, lines: readonly TextLineData[], blocks: readonly ParagraphData[], inkAt: InkAt, groundAt: (box: TextBox) => string, how: { color: boolean; bare: boolean }): LayoutTable {
  const inside = linesIn(lines, tableBox(table));
  // The table's type: the size and face most of its cells are set in.
  const sized = paragraphsOf(inside, blocks);
  const sizes = inside.map((l) => l.height / 1.2).sort((a, b) => a - b);
  // What most of its letters are set in, by the lines' own runs.
  const type = ownType(inside);
  const size =
    type.size ?? sized.find((p) => p.fontSize !== null)?.fontSize ?? Math.max(4, Math.min(96, sizes[Math.floor(sizes.length / 2)] ?? 10));
  const font = type.font ?? sized.find((p) => p.font)?.font;
  const sameFont = (a: typeof font, b: typeof font) => a?.family === b?.family && a?.weight === b?.weight && a?.italic === b?.italic;
  const boxes = cellBoxes(table);
  const looks = table.rows.map((row, r) =>
    row.map((cell, c) => {
      const box = boxes[r]?.[c];
      if (!cell || !box) return null;
      // Where the core found its letters; failing that, the lines in it.
      // Its side is start or end in the direction the cell is written
      // out in: a number has no direction of its own and takes the
      // table's, so in a right-to-left table one against the right side
      // is at its start (read as left-to-right it was "end", and came
      // out against the left).
      const direction = (readsRtl(cell.text) ?? table.direction === 'rtl') ? 'rtl' : 'ltr';
      const own: Pick<TextLineData, 'x' | 'y' | 'width' | 'height' | 'direction'>[] = cell.box
        ? [{ x: cell.box[0], y: cell.box[1], width: cell.box[2], height: cell.box[3], direction }]
        : linesIn(inside, box).map((l) => ({ x: l.x, y: l.y, width: l.width, height: l.height, direction }));
      // A header's bold, a note's smaller type: the cell's own, where it is not the table's.
      const held = linesIn(inside, box);
      // A line over several columns lies in none of them: its colour is theirs all the same.
      const mine = mainLook(held);
      const color = mine.color ?? mainLook(lines.filter((l) => cell.box && covers(l, cell.box))).color;
      const all = own.length > 0 ? own.reduce((a, l) => union(a, l), { x: own[0]!.x, y: own[0]!.y, width: 0, height: 0 }) : undefined;
      const ink = all ? inkAt(all, color) : undefined;
      const paper = how.bare ? cell.fill : undefined;
      const ground = how.bare || !all ? (paper ?? 'FFFFFF') : groundAt(all);
      const outline = how.color ? outlineOf(color, mine.outline, ground) : undefined;
      const runs = how.color ? outlinedRuns(cellRuns(cell.text, held, mine), mine, ground) : [];
      return {
        color: outline ? colorWith(outline, color) : shownColor(ink, how.color ? color : undefined, paper),
        ...(outline ? { outline } : {}),
        place: cellPlace(box, own),
        ...(ink === null ? { hidden: true } : {}),
        ...(mine.font && !sameFont(mine.font, font) ? { font: mine.font } : {}),
        ...(mine.size !== undefined && Math.abs(mine.size - size) > 0.25 ? { size: mine.size } : {}),
        ...(runs.length > 0 ? { runs: how.bare ? readableRuns(runs, paper) : runs } : {}),
      };
    }),
  );
  const insets = looks.flat().flatMap((look) => (look && look.place.align !== 'center' ? [look.place.inset] : [])).sort((a, b) => a - b);
  // Half the usual inset: a cell's text a little nearer its side, rather
  // than wrapped when Word's face is a little wider than the page's.
  const margin = Math.min(6, (insets[Math.floor(insets.length / 2)] ?? 2) / 2);
  return { ...table, size, looks, margin, ...(font ? { font } : {}) };
}

/** The smallest box round two. */
function union(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** A picture that is white paper and nothing else: no use behind the text. */
export function blank(rgba: Uint8Array | Uint8ClampedArray): boolean {
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p]! < 248 || rgba[p + 1]! < 248 || rgba[p + 2]! < 248) return false;
  }
  return true;
}

/** PowerPoint: each page a slide, its picture without text behind its paragraphs as text boxes. */
async function exportSlides(doc: ExportableDocument, request: ExportRequest): Promise<ExportResult> {
  const { pages, reduced } = await layoutPages(doc, request, request.slides !== 'text', true);
  return { bytes: buildPptx(pages), fileName: exportFileName(request.name, 'pptx'), kind: FILE_KINDS.pptx, reduced };
}

/** Word, the layout kept: each page a Word page, its picture behind its paragraphs as text boxes. */
async function exportWordLayout(doc: ExportableDocument, request: ExportRequest): Promise<ExportResult | null> {
  const { pages, reduced } = await layoutPages(doc, request, true, true);
  if (pages.every((page) => page.picture === null && page.texts.length === 0 && !page.tables)) return null;
  return { bytes: buildLayoutDocx(pages), fileName: exportFileName(request.name, 'docx'), kind: FILE_KINDS.docx, reduced };
}

/**
 * Every page as Warraq's core reads it: the text in reading order, its
 * tables, and the rest as paragraphs, links and all. `looks`: how each
 * table's cells look too, for the format that can say it.
 */
async function readPages(doc: ExportableDocument, onProgress: ExportRequest['onProgress'], looks: boolean): Promise<ExportPage[]> {
  const pages: ExportPage[] = [];
  for (let index = 0; index < doc.pageCount; index += 1) {
    const text = await doc.extract_text(index);
    const [
      {
        result: { lines },
      },
      {
        result: { items },
      },
      blocks,
    ] = await Promise.all([
      doc.call<{ lines: TextLineData[] }>('export.lines', { page: index, reading: true }),
      doc.call<{ items: PageItem[] }>('export.tables', { page: index }),
      doc.paragraphs(index),
    ]);
    const isTable = (item: PageItem) => item.kind === 'table';
    if (looks && items.some(isTable)) await fillTables(doc, index, items);
    let tables = pageTables(items, lines);
    // Lines cut at the tables' columns: each cell is asked how its own are set.
    const cut = tables.length > 0 ? (await doc.call<{ lines: TextLineData[] }>('export.lines', { page: index })).result.lines : [];
    if (looks) tables = tables.map((table) => dressed(table, cut, blocks, () => undefined, () => 'FFFFFF', { color: true, bare: true }));
    pages.push({ number: index + 1, text, paragraphs: paragraphsOf(outsideTables(lines, tables, cut), blocks, true), tables });
    onProgress?.(index + 1, doc.pageCount);
  }
  return pages;
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
}

async function exportText(
  doc: ExportableDocument,
  format: Exclude<ExportFormat, ImageFormat | 'xlsx' | 'pptx'>,
  request: ExportRequest,
): Promise<ExportResult | null> {
  const pages = await readPages(doc, request.onProgress, format === 'docx');
  if (pages.every((page) => cleanText(page.text).trim().length === 0)) return null;
  const options = { title: documentStem(request.name), pageLabel: request.pageLabel };
  const bytes =
    format === 'docx'
      ? buildDocx(pages, doc.pageSizes[0])
      : format === 'md'
        ? utf8(buildMarkdown(pages, options))
        : format === 'html'
          ? utf8(buildHtml(pages, options))
          : // A byte-order mark, so Word and older Windows editors read the text as UTF-8, not as a code page.
            utf8(`\uFEFF${buildText(pages)}`);
  return { bytes, fileName: exportFileName(request.name, format), kind: FILE_KINDS[format], reduced: false };
}

/** JPG's quality: pages of text stay crisp, at about a third of a PNG's size. */
export const JPEG_QUALITY = 88;

/**
 * Every page drawn by the core and written as a picture; one page is one
 * image, more are a zip. PNG is written here; JPG and WebP by the core
 * (`export.image`), as a webview's canvas cannot write WebP everywhere.
 */
async function exportImages(doc: ExportableDocument, request: ExportRequest): Promise<ExportResult> {
  const format: ImageFormat = request.format === 'jpg' || request.format === 'webp' ? request.format : 'png';
  const total = doc.pageCount;
  const wanted = request.dpi / 72;
  const images: Uint8Array<ArrayBuffer>[] = [];
  let reduced = false;
  for (let index = 0; index < total; index += 1) {
    const [width, height] = doc.pageSizes[index] ?? [0, 0];
    const fits = Math.sqrt(MAX_PAGE_PIXELS / Math.max(1, width * wanted * height * wanted));
    const scale = fits < 1 ? wanted * fits : wanted;
    if (fits < 1) reduced = true;
    if (format === 'png') {
      const page = await doc.render_page(index, scale);
      images.push(encodePng(page.width, page.height, page.rgba, scale * 72));
    } else {
      const { blobs } = await doc.call('export.image', { page: index, scale, format: format === 'jpg' ? 'jpeg' : 'webp', quality: JPEG_QUALITY });
      if (!blobs[0]) throw new Error('E_IMAGE: the core wrote no picture');
      images.push(new Uint8Array(blobs[0]));
    }
    request.onProgress?.(index + 1, total);
  }
  if (images.length === 1) {
    return { bytes: images[0]!, fileName: exportFileName(request.name, format), kind: FILE_KINDS[format], reduced };
  }
  const bytes = zipImages(images.map((image, index) => ({ name: pageImageName(request.name, index + 1, total, format), bytes: image })));
  return { bytes, fileName: pagesArchiveName(request.name, request.pagesWord), kind: FILE_KINDS.zip, reduced };
}
