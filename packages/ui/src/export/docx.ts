import { strToU8, zipSync } from 'fflate';
import type { PageSize, TextAlignment, TextLink } from '../core/types';
import { joinedRuns, mainLook, outlinedRuns, outlineOf, readable, readableRuns, styledPieces } from './looks';
import type { MainLook, Outline, OwnLook, OwnRun, StyledPiece } from './looks';
import { signed } from './numbers';
import type { Stretch } from './numbers';
import type { ExportFont } from './paragraphs';
import { pageBlocks } from './structure';
import type { ExportCell, ExportTable, LayoutTable } from './structure';
import { cleanText } from './text';
import type { ExportPage } from './text';
import { DOCX_FONT, fontTableXml, wordFamily } from './wordFonts';

export { DOCX_FONT };

/**
 * Word, text only (ADR-0007): the document as flowing paragraphs, never its
 * layout. Arabic cannot be laid out in Word the way a PDF placed it, so
 * nothing pretends to — each paragraph is one right-to-left (or left-to-right)
 * run of its text in reading order, and each PDF page starts a new Word page.
 * Tables are Word tables, in their own direction, and links stay links.
 *
 * Built by hand: five small XML parts in a zip, which is all a .docx needs.
 */

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** A4, when a page's size cannot be used. */
const FALLBACK_PAGE: PageSize = [595.28, 841.89];
/** Word's own limits on a page side, in points (1 to 22 inches). */
const SIDE = { min: 72, max: 1584 };

function xmlText(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

function xmlAttribute(text: string): string {
  return xmlText(text).replace(/"/g, '&quot;');
}

/** Tabs become Word tabs; everything else is kept exactly, spaces included. */
function runContent(text: string): string {
  return text
    .split('\t')
    .map((piece) => (piece.length > 0 ? `<w:t xml:space="preserve">${xmlText(piece)}</w:t>` : ''))
    .join('<w:tab/>');
}

/** Half-points, as Word counts type sizes; from 6 to 72 points. */
function halfPoints(points: number): number {
  return Math.round(Math.min(72, Math.max(6, points)) * 2);
}

interface DocxParagraph {
  text: string;
  rtl: boolean;
  alignment: TextAlignment;
  fontSize: number | null;
  pageBreakBefore: boolean;
  links?: readonly TextLink[];
  font?: ExportFont;
  /** `RRGGBB`; black when absent. */
  color?: string;
  /** A line round its letters. */
  outline?: Outline;
  /** What is behind it, when not white. */
  paper?: string;
  /** Words of another look. */
  runs?: readonly OwnRun[];
  /** Its numbers that stand from the left. */
  numbers?: readonly Stretch[];
  /** In a table's cell: no room above or below it, as the page's rows had none. */
  close?: boolean;
}

/**
 * The web and mail addresses a document links to, each once, as the
 * relationships Word reads them from (`w:hyperlink r:id`).
 */
export class DocxLinks {
  private readonly ids = new Map<string, string>();

  /** The relationship id of `uri`. */
  id(uri: string): string {
    let id = this.ids.get(uri);
    if (!id) {
      id = `rIdLink${this.ids.size + 1}`;
      this.ids.set(uri, id);
    }
    return id;
  }

  /** The `Relationship` elements, for `word/_rels/document.xml.rels`. */
  relationships(): string {
    return [...this.ids]
      .map(([uri, id]) => `<Relationship Id="${id}" Type="${REL}/hyperlink" Target="${xmlAttribute(uri)}" TargetMode="External"/>`)
      .join('');
  }
}

/**
 * Runs of `text` with `properties` (the inside of a `w:rPr`), its linked
 * stretches as Word links. `styled`: a link looks like one (Word's own
 * Hyperlink style, blue and underlined); otherwise it keeps the look it
 * had, as on a page whose picture already draws it. Without `links` to
 * hold them, the text alone. `runs`: the words of another look, for which
 * `properties` is asked with it. `numbers`: those that stand from the left,
 * asked for with `number`.
 */
export function linkedRuns(
  text: string,
  textLinks: readonly TextLink[] | undefined,
  properties: string | ((own?: OwnLook, number?: boolean) => string),
  links: DocxLinks | undefined,
  content: (text: string) => string,
  styled = true,
  runs?: readonly OwnRun[],
  numbers?: readonly Stretch[],
): string {
  const run = ({ text: piece, look, number }: StyledPiece, style = '') => {
    // The style comes first in a run's properties.
    const rPr = `${style}${typeof properties === 'string' ? properties : properties(look, number)}`;
    return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${content(piece)}</w:r>`;
  };
  return styledPieces(text, links ? textLinks : undefined, runs, numbers)
    .filter((piece) => piece.text.length > 0)
    .map((piece) =>
      piece.uri && links
        ? `<w:hyperlink r:id="${links.id(piece.uri)}">${run(piece, styled ? '<w:rStyle w:val="Hyperlink"/>' : '')}</w:hyperlink>`
        : run(piece),
    )
    .join('');
}

/** Word's Hyperlink character style, for `word/styles.xml`. */
export const HYPERLINK_STYLE =
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>' +
  '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>';

/**
 * One paragraph. Element order inside `w:pPr` and `w:rPr` is fixed by the
 * schema (pageBreakBefore before bidi before spacing before jc; sz before szCs before rtl).
 *
 * Alignment follows Word's reading of `w:jc`, which is logical: in a
 * right-to-left paragraph "right" is its end, the left edge. Start alignment
 * is the default and is left unsaid.
 */
function paragraphXml(p: DocxParagraph, links?: DocxLinks): string {
  const properties = [
    p.pageBreakBefore ? '<w:pageBreakBefore/>' : '',
    p.rtl ? '<w:bidi/>' : '',
    p.close ? '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>' : '',
    p.alignment === 'center' ? '<w:jc w:val="center"/>' : '',
    p.alignment === 'end' ? '<w:jc w:val="right"/>' : '',
    p.alignment === 'justify' ? '<w:jc w:val="both"/>' : '',
  ].join('');
  const runProperties = (own?: OwnLook, number?: boolean) => {
    const font = own?.font ?? p.font;
    const points = own?.size ?? p.fontSize;
    const outline = own?.outline === undefined ? p.outline : own.outline;
    const color = outline?.hollow ? outline.color : (own?.color ?? p.color);
    const face = font ? xmlAttribute(wordFamily(font.family)) : '';
    // The schema's order: rFonts, b, i, strike, outline, color, sz, u, vertAlign, rtl.
    return [
      face && face !== DOCX_FONT ? `<w:rFonts w:ascii="${face}" w:hAnsi="${face}" w:eastAsia="${face}" w:cs="${face}"/>` : '',
      (font?.weight ?? 400) >= 600 ? '<w:b/><w:bCs/>' : '',
      font?.italic ? '<w:i/><w:iCs/>' : '',
      own?.strike ? '<w:strike/>' : '',
      outline?.hollow ? '<w:outline/>' : '',
      // White words whose dark ground did not come along would be there and not be seen.
      color && !/^0{6}$/.test(color) && readable(color, p.paper) ? `<w:color w:val="${color}"/>` : '',
      points === null ? '' : `<w:sz w:val="${halfPoints(points)}"/><w:szCs w:val="${halfPoints(points)}"/>`,
      own?.underline ? '<w:u w:val="single"/>' : '',
      own?.raised ? `<w:vertAlign w:val="${own.raised > 0 ? 'superscript' : 'subscript'}"/>` : '',
      // In a run from the right Word takes a number's hyphens for signs of that
      // side too (ISO/IEC 29500-1, 17.3.2.30).
      p.rtl && !number ? '<w:rtl/>' : '',
    ].join('');
  };
  const shown = signed(p.text, p.numbers, p, p.links, p.runs);
  const runs = p.text.length > 0 ? linkedRuns(shown.text, shown.links, runProperties, links, runContent, true, shown.runs, shown.numbers) : '';
  return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${runs}</w:p>`;
}

/** Whether text reads right to left, by its first strong letter; null for none. */
export function readsRtl(text: string): boolean | null {
  const strong = /[\p{L}]/u.exec(text);
  return strong ? /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(strong[0]) : null;
}

/** A cell of a Word table as Word lays it: its own, or one a merge above it covers. */
type GridCell = { cell: ExportCell; span: number; rows: number } | { continues: true; span: number };

/**
 * The cells Word writes for each row, in reading order: a merged cell is
 * one `w:tc` as wide as its columns (`gridSpan`), and in each row below it
 * that it covers, a continuing `w:tc` of the same width (`vMerge`).
 */
export function wordGrid(table: ExportTable): GridCell[][] {
  const columns = Math.max(1, ...table.rows.map((row) => row.length));
  const covered = table.rows.map(() => Array<number>(columns).fill(0));
  const out: GridCell[][] = table.rows.map(() => []);
  table.rows.forEach((row, r) => {
    let c = 0;
    while (c < columns) {
      if (covered[r]![c]! > 0) {
        const span = covered[r]![c]!;
        out[r]!.push({ continues: true, span });
        c += span;
        continue;
      }
      const cell = row[c];
      if (!cell) {
        out[r]!.push({ cell: { text: '', rows: 1, columns: 1 }, span: 1, rows: 1 });
        c += 1;
        continue;
      }
      const span = Math.max(1, Math.min(columns - c, cell.columns));
      const rows = Math.max(1, Math.min(table.rows.length - r, cell.rows));
      for (let k = 1; k < rows; k += 1) covered[r + k]![c] = span;
      out[r]!.push({ cell, span, rows });
      c += span;
    }
  });
  return out;
}

/** Twips of each column in reading order, the table as wide as `width` points. */
export function gridColumns(table: ExportTable, width: number): number[] {
  const drawn = table.widths.length > 0 ? table.widths : [1];
  const ordered = table.direction === 'rtl' ? [...drawn].reverse() : drawn;
  const total = ordered.reduce((a, b) => a + Math.max(0, b), 0) || ordered.length;
  return ordered.map((w) => Math.max(200, Math.round(twips((Math.max(0, w) / total) * width))));
}

/**
 * A table as a Word table: its grid, merges, borders (when the page drew
 * them), right to left when it reads so (`bidiVisual` puts its first column
 * on the right). Each cell's text is a paragraph in its own direction.
 */
export function tableXml(table: ExportTable | LayoutTable, width: number, links?: DocxLinks, size: number | null = null): string {
  const columns = gridColumns(table, width);
  const rtl = table.direction === 'rtl';
  const border = table.ruled ? 'single' : 'nil';
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="${border}" w:sz="4" w:space="0" w:color="auto"/>`)
    .join('');
  const looks = 'looks' in table ? table : undefined;
  const rows = wordGrid(table).map((row, r) => {
    let column = 0;
    const cells = row.map((grid) => {
      const w = columns.slice(column, column + grid.span).reduce((a, b) => a + b, 0);
      column += grid.span;
      const span = grid.span > 1 ? `<w:gridSpan w:val="${grid.span}"/>` : '';
      if ('continues' in grid) return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}<w:vMerge/></w:tcPr><w:p/></w:tc>`;
      const merge = grid.rows > 1 ? '<w:vMerge w:val="restart"/>' : '';
      const text = cleanText(grid.cell.text).replace(/[\t\n\r]+/g, ' ').trim();
      const cellRtl = readsRtl(text) ?? rtl;
      const look = looks?.looks[r]?.[table.rows[r]!.indexOf(grid.cell)];
      const { fill } = grid.cell;
      const paragraph = paragraphXml(
        {
          text,
          rtl: cellRtl,
          alignment: look?.place.align ?? 'start',
          fontSize: look?.size ?? looks?.size ?? size,
          pageBreakBefore: false,
          links: grid.cell.links,
          font: look?.font ?? looks?.font,
          color: look?.color,
          outline: look?.outline,
          paper: fill,
          runs: text === grid.cell.text ? look?.runs : undefined,
          numbers: text === grid.cell.text ? grid.cell.numbers : undefined,
          close: true,
        },
        links,
      );
      const shade = fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '';
      const valign = grid.rows > 1 && look && look.place.valign !== 'top' ? `<w:vAlign w:val="${look.place.valign}"/>` : '';
      return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}${merge}${shade}${valign}</w:tcPr>${paragraph}</w:tc>`;
    });
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  return (
    '<w:tbl><w:tblPr>' +
    (rtl ? '<w:bidiVisual/>' : '') +
    `<w:tblW w:w="${columns.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid>${columns.map((c) => `<w:gridCol w:w="${c}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`
  );
}

function twips(points: number): number {
  return Math.round(points * 20);
}

/** The Word page takes the size and orientation of the PDF's first page. */
function sectionXml(size: PageSize | undefined): string {
  const { width, height, margin: points } = usablePage(size);
  const margin = twips(points);
  const orient = width > height ? ' w:orient="landscape"' : '';
  return (
    `<w:sectPr><w:pgSz w:w="${twips(width)}" w:h="${twips(height)}"${orient}/>` +
    `<w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`
  );
}

/** The page Word sets the text on: its size, and the margins round it, in points. */
function usablePage(size: PageSize | undefined): { width: number; height: number; margin: number } {
  const usable = size && size.every((side) => Number.isFinite(side) && side >= SIDE.min && side <= SIDE.max);
  const [width, height] = usable ? size : FALLBACK_PAGE;
  // Word's own inch on a letter or A4 page, less on a small one.
  return { width, height, margin: Math.min(1440, twips(Math.min(width, height) * 0.12)) / 20 };
}

/**
 * `word/document.xml`: every page's paragraphs and tables, a new Word page
 * for each PDF page. `links` collects the addresses linked to; without it
 * links are left out.
 */
export function documentXml(pages: readonly ExportPage[], pageSize?: PageSize, links?: DocxLinks): string {
  const body: string[] = [];
  const page = usablePage(pageSize);
  const width = page.width - 2 * page.margin;
  pages.forEach((exported, index) => {
    const items = pageBlocks(exported.paragraphs, exported.tables ?? []).flatMap((block): (DocxParagraph | ExportTable)[] => {
      if (block.kind === 'table') return [block.table];
      const p = block.paragraph;
      const text = cleanText(p.text).replace(/[\n\r]+/g, ' ').trim();
      // Links only where the text is as the paragraph had it, so their places hold.
      const kept = text === p.text ? p.links : undefined;
      const main: MainLook = mainLook(p.lines ?? []);
      const runs = text === p.text && p.lines ? joinedRuns(p.lines, { ...main, font: p.font, size: p.fontSize ?? undefined }) : undefined;
      const look = { font: p.font, color: main.color, outline: outlineOf(main.color, main.outline, 'FFFFFF'), runs: runs && readableRuns(outlinedRuns(runs, main, 'FFFFFF')) };
      return text.length > 0 ? [{ text, rtl: p.direction === 'rtl', alignment: p.alignment, fontSize: p.fontSize, pageBreakBefore: false, links: kept, numbers: text === p.text ? p.numbers : undefined, ...look }] : [];
    });
    // A page without text, or opening with a table, still gets its Word page: an empty paragraph carries the break.
    const first = items[0];
    if (!first || 'rows' in first) items.unshift({ text: '', rtl: false, alignment: 'start', fontSize: null, pageBreakBefore: false });
    (items[0] as DocxParagraph).pageBreakBefore = index > 0;
    items.forEach((item, k) => {
      if ('rows' in item) {
        body.push(tableXml(item, width, links));
        // Word needs a paragraph between two tables, or after the last thing on a page, to keep them apart.
        const next = items[k + 1];
        if (!next || 'rows' in next) body.push('<w:p/>');
      } else body.push(paragraphXml(item, links));
    });
  });
  return `${DECLARATION}<w:document xmlns:w="${W}" xmlns:r="${REL}"><w:body>${body.join('')}${sectionXml(pageSize)}</w:body></w:document>`;
}

/**
 * `word/styles.xml`: the defaults every paragraph inherits. `w:cs` is the face
 * Word uses for Arabic (a complex script), `w:szCs` its size, and `w:bidi` in
 * `w:lang` the language it proofs right-to-left text in — the same default a
 * new Word document carries.
 */
function stylesXml(): string {
  const font = xmlAttribute(DOCX_FONT);
  return (
    `${DECLARATION}<w:styles xmlns:w="${W}">` +
    '<w:docDefaults>' +
    `<w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/>` +
    '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    '</w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    HYPERLINK_STYLE +
    '</w:styles>'
  );
}

function contentTypesXml(): string {
  return (
    `${DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '</Types>'
  );
}

function packageRelsXml(): string {
  return (
    `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>` +
    '</Relationships>'
  );
}

function documentRelsXml(links: DocxLinks): string {
  return (
    `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">` +
    `<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="${REL}/fontTable" Target="fontTable.xml"/>` +
    links.relationships() +
    '</Relationships>'
  );
}

/** The .docx itself: UTF-8 XML parts, deflated in a zip. */
export function buildDocx(pages: readonly ExportPage[], pageSize?: PageSize): Uint8Array<ArrayBuffer> {
  const links = new DocxLinks();
  const document = documentXml(pages, pageSize, links);
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypesXml()),
    '_rels/.rels': strToU8(packageRelsXml()),
    'word/document.xml': strToU8(document),
    'word/styles.xml': strToU8(stylesXml()),
    'word/fontTable.xml': strToU8(fontTableXml(new Set([...document.matchAll(/ w:ascii="([^"]*)"/g)].map((m) => m[1]!)))),
    'word/_rels/document.xml.rels': strToU8(documentRelsXml(links)),
  });
}
