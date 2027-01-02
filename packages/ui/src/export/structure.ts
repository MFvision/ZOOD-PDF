import type { TextDirection, TextLineData, TextLink } from '../core/types';
import type { Outline, OwnRun } from './looks';
import type { ExportFont, ExportParagraph } from './paragraphs';
import { numbersOf } from './numbers';
import type { Stretch } from './numbers';
import { trimLine } from './paragraphs';
import { compactTable } from './tables';
import type { FoundCell, PageItem, TableItem } from './tables';
import { cleanText } from './text';

/**
 * What the exports that rebuild a document — Word, Markdown, HTML, text,
 * PowerPoint — need beyond paragraphs: the page's tables as tables, with
 * the links in their cells, and where each falls among the paragraphs.
 */

/** A table found on the page, placed, its cells in reading order. */
export interface ExportTable {
  direction: TextDirection;
  ruled: boolean;
  /** Points from the page's top-left corner. */
  left: number;
  top: number;
  /** Left to right as drawn, in points. */
  widths: number[];
  /** Top to bottom, in points. */
  heights: number[];
  /**
   * Rows of cells in reading order — for a right-to-left table, its first
   * cell is its rightmost — `null` where a merged cell covers.
   */
  rows: (ExportCell | null)[][];
}

export interface ExportCell extends FoundCell {
  links?: TextLink[];
  /** Its numbers that stand from the left (`numbers.ts`). */
  numbers?: Stretch[];
}

/** One thing on a page, in reading order: a paragraph, or a table. */
export type ExportBlock = { kind: 'paragraph'; paragraph: ExportParagraph } | { kind: 'table'; table: ExportTable };

/**
 * A table's rows in reading order. Left to right as drawn, a cell covering
 * columns c…c+span-1 of a right-to-left table starts at the mirror of its
 * right edge.
 */
export function readingRows<T extends FoundCell>(table: { widths: number[]; rows: (T | null)[][]; direction: TextDirection }): (T | null)[][] {
  const columns = table.widths.length || Math.max(0, ...table.rows.map((r) => r.length));
  if (table.direction !== 'rtl') return table.rows.map((row) => Array.from({ length: columns }, (_, c) => row[c] ?? null));
  return table.rows.map((row) => {
    const out: (T | null)[] = Array.from({ length: columns }, () => null);
    row.forEach((cell, c) => {
      if (!cell) return;
      const at = columns - c - Math.max(1, cell.columns);
      if (at >= 0 && at < columns) out[at] = cell;
    });
    return out;
  });
}

/** Where a table is: its box in points. */
export function tableBox(table: ExportTable): Box {
  return {
    x: table.left,
    y: table.top,
    width: table.widths.reduce((a, b) => a + b, 0),
    height: table.heights.reduce((a, b) => a + b, 0),
  };
}

/** Whether a line's middle is inside `box`, give or take a point. */
function inside(line: Pick<TextLineData, 'x' | 'y' | 'width' | 'height'>, box: Box): boolean {
  const cx = line.x + line.width / 2;
  const cy = line.y + line.height / 2;
  return cx >= box.x - 1 && cx <= box.x + box.width + 1 && cy >= box.y - 1 && cy <= box.y + box.height + 1;
}

/** The linked words of the lines in a table's box, given to the cells that hold them. */
function linkCells(rows: (ExportCell | null)[][], lines: readonly TextLineData[]): void {
  const linked = lines.flatMap((line) => {
    const own = trimLine(line);
    return own.links.map((link) => ({ text: own.text.slice(link.from, link.to), uri: link.uri }));
  });
  if (linked.length === 0) return;
  for (const cell of rows.flat()) {
    if (!cell) continue;
    for (const { text, uri } of linked) {
      const from = text.length > 0 ? cell.text.indexOf(text) : -1;
      if (from < 0) continue;
      const links = (cell.links ??= []);
      if (!links.some((l) => l.from < from + text.length && from < l.to)) links.push({ from, to: from + text.length, uri });
    }
    cell.links?.sort((a, b) => a.from - b.from);
  }
}

/**
 * The tables of a page (`export.tables`) that the core placed, in reading
 * order, with the links of `lines` in their cells, and their numbers.
 */
export function pageTables(items: readonly PageItem[], lines: readonly TextLineData[]): ExportTable[] {
  const find = numbersOf(lines);
  return items.flatMap((item): ExportTable[] => {
    if (item.kind !== 'table' || item.left === undefined || item.top === undefined || !item.heights) return [];
    const placed = compactTable(item) as TableItem & { left: number; top: number; heights: number[] };
    // One column of text is a box round paragraphs, not a table: its lines stay paragraphs.
    if (placed.widths.length < 2 || placed.rows.length === 0) return [];
    const rows = readingRows<ExportCell>({
      widths: placed.widths,
      direction: placed.direction,
      rows: placed.rows.map((row) => row.map((cell) => (cell ? { ...cell, text: cleanText(cell.text).replace(/\s+/g, ' ').trim() } : null))),
    });
    const table: ExportTable = {
      direction: placed.direction,
      ruled: placed.ruled,
      left: placed.left,
      top: placed.top,
      widths: placed.widths,
      heights: placed.heights,
      rows,
    };
    linkCells(rows, lines.filter((line) => inside(line, tableBox(table))));
    for (const cell of rows.flat()) {
      const numbers = cell ? find(cell.text) : [];
      if (numbers.length > 0) cell!.numbers = numbers;
    }
    return [table];
  });
}

/**
 * The lines outside every table: the ones inside are its cells, and go with
 * it. A line inside a table's box that none of its cells holds (text the
 * grid missed, such as a second line beside a merged cell) stays a line of
 * its own, so nothing on the page is lost. `cut`: the page's lines cut at
 * the tables' columns; of a line that is only partly in the cells, they give
 * the part that is not.
 */
export function outsideTables<L extends Pick<TextLineData, 'x' | 'y' | 'width' | 'height'> & { text?: string }>(
  lines: readonly L[],
  tables: readonly ExportTable[],
  cut: readonly L[] = [],
): L[] {
  if (tables.length === 0) return [...lines];
  const squeeze = (text: string) => cleanText(text).replace(/\s+/g, '');
  const wordsOf = (text: string) => cleanText(text).split(/\s+/).filter(Boolean);
  const grids = tables.map((table) => ({
    box: tableBox(table),
    // Row by row, so a line read across several cells of a row is found too.
    held: table.rows.map((row) => row.map((cell) => (cell ? squeeze(cell.text) : '')).join('')).join('\u0000'),
    // Each cell's words, taken as the page's lines say them.
    cells: cellBoxes(table).flatMap((row, r) =>
      row.flatMap((box, c) => {
        const cell = table.rows[r]![c];
        if (!box || !cell) return [];
        // Its words may run out over its edges, or hang below its foot.
        const [x, y, width, height] = cell.box ?? [0, 0, -1, -1];
        return [{ row: r, box, drawn: { x, y, width, height }, words: wordsOf(cell.text) }];
      }),
    ),
  }));
  type Grid = (typeof grids)[number];
  type Cells = readonly Grid['cells'][number][];
  /** The cells a line runs through. */
  const through = (line: L, grid: Grid): Cells => {
    const middle = line.y + line.height / 2;
    const level = (box: Box) => box.x < line.x + line.width && box.x + box.width > line.x && middle >= box.y - 1 && middle <= box.y + box.height + 1;
    return grid.cells.filter(
      ({ box, drawn }) =>
        level(box) ||
        level(drawn) ||
        // A row between two lines drawn close together is thinner than its own text.
        (box.x < line.x + line.width && box.x + box.width > line.x && box.height < line.height / 2 && box.y >= line.y && box.y + box.height <= line.y + line.height),
    );
  };
  /**
   * Whether a line's words are all in `held`, the cells it runs through,
   * taking them. A line through several cells of a right-to-left row is read in its
   * own order, not the row's, and was written again under its table (row
   * H28). Only those cells: a chart's label beside its bars says what a bar
   * level with it says, and is no cell of theirs.
   */
  const take = (line: L, held: Cells): boolean => {
    const cells = held.map((cell) => ({ cell, words: [...cell.words] }));
    const words = wordsOf(line.text ?? '');
    for (const word of words) {
      const from = cells.find((c) => c.words.includes(word));
      // Two rows, where it stands on the line between them: one of them is its own (row H33).
      if (!from) return takeLetters(line, held) || [...new Set(held.map(({ row }) => row))].some((row) => takeLetters(line, held.filter((cell) => cell.row === row)));
      from.words.splice(from.words.indexOf(word), 1);
    }
    for (const { cell, words: left } of cells) cell.words = left;
    return words.length > 0;
  };
  /**
   * The same by letters, for a line of both directions whose words the page
   * parts elsewhere than its cells do (`noeditsection'` beside `''`): held
   * when the cells still say its very letters, no more and no fewer.
   */
  const takeLetters = (line: L, cells: Cells): boolean => {
    const letters = (texts: readonly string[]) => [...texts.join('')].sort().join('');
    if (cells.length === 0 || letters([squeeze(line.text ?? '')]) !== letters(cells.flatMap((cell) => cell.words))) return false;
    for (const cell of cells) cell.words = [];
    return true;
  };
  const isHeld = (line: L, grid: Grid): boolean => {
    if (line.text === undefined) return true;
    const own = squeeze(line.text);
    const whole = own.length === 0 || grid.held.includes(own);
    return take(line, through(line, grid)) || whole;
  };
  /** Whether a piece of a line is a cell's: inside its table, or words of a cell that run out over the edge. */
  const isCells = (piece: L, grid: Grid): boolean =>
    inside(piece, grid.box) ? isHeld(piece, grid) : take(piece, grid.cells.filter(({ drawn }) => drawn.width > 0 && inside(piece, drawn)));
  /**
   * A line as the page's own pieces of it, or none when they do not say all
   * of it. Words that stand lower than the rest are read into it too, and
   * their middle can be past its edge (row H33): looked for second, since the
   * lines above and below are near it as well.
   */
  const piecesOf = (line: L): L[] => {
    const own = squeeze(line.text ?? '');
    const along = cut.filter((piece) => {
      const across = piece.x + piece.width / 2;
      return across >= line.x && across <= line.x + line.width;
    });
    const middle = line.y + line.height / 2;
    const level = along.filter((piece) => Math.abs(piece.y + piece.height / 2 - middle) <= line.height / 2);
    const touching = along.filter((piece) => piece.y < line.y + line.height && piece.y + piece.height > line.y);
    return (
      [level, touching].find((pieces) => {
        const said = pieces.map((piece) => squeeze(piece.text ?? ''));
        return pieces.length > 1 && said.every((text) => own.includes(text)) && said.join('').length === own.length;
      }) ?? []
    );
  };
  return lines.flatMap((line) => {
    // The tables it runs into: it may be in one, or beside it and read on into its row.
    const met = grids.filter((grid) => through(line, grid).length > 0);
    const round = grids.filter(({ box }) => inside(line, box));
    if (met.length === 0 && round.length === 0) return [line];
    // Words the core gave to a cell from beside or below its table.
    if (round.length === 0 && met.some((grid) => isCells(line, grid))) return [];
    const out = met.some(({ box }) => line.x < box.x - line.height || line.x + line.width > box.x + box.width + line.height);
    if (!out && round.some((grid) => isHeld(line, grid))) return [];
    // The words of a thin last row hang out of the table's foot.
    if (!out && round.length === 0) return met.some((grid) => take(line, through(line, grid))) ? [] : [line];
    const pieces = piecesOf(line);
    if (pieces.length === 0) return out && round.some((grid) => isHeld(line, grid)) ? [] : [line];
    return pieces.filter((piece) => !grids.some((grid) => isCells(piece, grid)));
  });
}

/**
 * The page in reading order: its paragraphs (made of the lines outside
 * every table), and each table where it starts — before the first
 * paragraph below its top.
 */
export function pageBlocks(paragraphs: readonly ExportParagraph[], tables: readonly ExportTable[]): ExportBlock[] {
  const blocks: ExportBlock[] = paragraphs.map((paragraph) => ({ kind: 'paragraph', paragraph }));
  const top = (block: ExportBlock) => (block.kind === 'paragraph' ? Math.min(...(block.paragraph.lines ?? []).map((l) => l.y)) : block.table.top);
  for (const table of [...tables].sort((a, b) => a.top - b.top)) {
    const at = blocks.findIndex((block) => block.kind === 'paragraph' && top(block) > table.top);
    blocks.splice(at < 0 ? blocks.length : at, 0, { kind: 'table', table });
  }
  return blocks;
}

/** A stretch of text, linked or not. */
export interface TextPiece {
  text: string;
  uri?: string;
}

/** `text` cut where its links start and end. */
export function linkedPieces(text: string, links: readonly TextLink[] | undefined): TextPiece[] {
  if (!links || links.length === 0) return [{ text }];
  const pieces: TextPiece[] = [];
  let at = 0;
  for (const link of [...links].sort((a, b) => a.from - b.from)) {
    const from = Math.max(at, Math.min(text.length, link.from));
    const to = Math.max(from, Math.min(text.length, link.to));
    if (from > at) pieces.push({ text: text.slice(at, from) });
    if (to > from) pieces.push({ text: text.slice(from, to), uri: link.uri });
    at = to;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}

/** A rectangle on the page, in points. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where each cell of a table's reading-order rows is on the page, merges
 * and all; `null` where a merge covers.
 */
export function cellBoxes(table: ExportTable): (Box | null)[][] {
  const columns = table.widths.length;
  const xs = [table.left];
  for (const w of table.widths) xs.push(xs[xs.length - 1]! + w);
  const ys = [table.top];
  for (const h of table.heights) ys.push(ys[ys.length - 1]! + h);
  return table.rows.map((row, r) =>
    row.map((cell, c) => {
      if (!cell) return null;
      const span = Math.max(1, Math.min(columns, cell.columns));
      const first = table.direction === 'rtl' ? columns - c - span : c;
      const x0 = xs[Math.max(0, first)] ?? table.left;
      const x1 = xs[Math.min(columns, first + span)] ?? x0;
      const y0 = ys[r] ?? table.top;
      const y1 = ys[Math.min(ys.length - 1, r + Math.max(1, cell.rows))] ?? y0;
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }),
  );
}

/** How a cell's text sits in it: across, and up and down. */
export interface CellPlace {
  align: 'start' | 'center' | 'end';
  valign: 'top' | 'center' | 'bottom';
  /** Points between the text and the side of the cell it is set against; 0 when centred. */
  inset: number;
  /** Points from the cell's top to its text, for text set against the top. */
  top?: number;
}

/**
 * Where a cell's lines sit in its box: centred when the room either side is
 * about even, else against the side that has least.
 */
export function cellPlace(box: Box, lines: readonly Pick<TextLineData, 'x' | 'y' | 'width' | 'height' | 'direction'>[]): CellPlace {
  if (lines.length === 0) return { align: 'start', valign: 'center', inset: 0 };
  const x0 = Math.min(...lines.map((l) => l.x));
  const x1 = Math.max(...lines.map((l) => l.x + l.width));
  const y0 = Math.min(...lines.map((l) => l.y));
  const y1 = Math.max(...lines.map((l) => l.y + l.height));
  const side = (before: number, after: number, room: number) =>
    Math.abs(before - after) <= Math.max(2, room * 0.15) ? 'center' : before < after ? 'before' : 'after';
  const across = side(x0 - box.x, box.x + box.width - x1, box.width - (x1 - x0));
  const down = side(y0 - box.y, box.y + box.height - y1, box.height - (y1 - y0));
  const rtl = lines[0]!.direction === 'rtl';
  return {
    align: across === 'center' ? 'center' : (across === 'before') !== rtl ? 'start' : 'end',
    valign: down === 'center' ? 'center' : down === 'before' ? 'top' : 'bottom',
    inset: across === 'center' ? 0 : Math.max(0, across === 'before' ? x0 - box.x : box.x + box.width - x1),
    ...(down === 'before' ? { top: Math.max(0, y0 - box.y) } : {}),
  };
}

/** The lines whose middles are inside `box`. */
export function linesIn<L extends Pick<TextLineData, 'x' | 'y' | 'width' | 'height'>>(lines: readonly L[], box: Box): L[] {
  return lines.filter((line) => inside(line, box));
}

/** A table and how its cells look: set where it was on its page, or in Word's flowing text. */
export interface LayoutTable extends ExportTable {
  /** Points: the type size of its cells. */
  size: number;
  font?: ExportFont;
  /** For each cell of `rows`: its text's colour (`rrggbb`) and place, and its own face and size where they differ from the table's. */
  looks: ({ color: string; outline?: Outline; place: CellPlace; hidden?: boolean; font?: ExportFont; size?: number; runs?: OwnRun[] } | null)[][];
  /** Points between a cell's side and its text, the same each side: the usual inset of its cells. */
  margin: number;
}
