import { strToU8, zipSync } from 'fflate';
import type { NumberFormat, Sheet, SheetCell } from './tables';

/**
 * Excel: a workbook of sheets (`tables.ts` makes them from what the core
 * found on the pages). Numbers are numbers, shown as they were written —
 * grouping, decimals, percent — and everything else is text as Warraq's
 * reader has it, in reading order. Merged cells stay merged; a sheet of a
 * right-to-left page or table is a right-to-left sheet, column A on the right.
 *
 * Written by hand, as the Word export is: the parts SpreadsheetML needs, in
 * UTF-8, zipped, each element in the order ECMA-376 Part 1 §18 sets for it.
 * Strings are inline, so there is no shared-string table to keep in step.
 */

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Installed with Excel on Windows and macOS, with Arabic and Latin letters alike. */
export const XLSX_FONT = 'Arial';

/** Excel's own limits: 1,048,576 rows, 16,384 columns, 32,767 characters a cell. */
export const LIMITS = { rows: 1_048_576, columns: 16_384, cell: 32_767 };

function xmlText(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

function xmlAttribute(text: string): string {
  return xmlText(text).replace(/"/g, '&quot;');
}

/** A, B, …, Z, AA, AB, …: the letters of column `index` (zero-based). */
export function columnName(index: number): string {
  let name = '';
  let n = index + 1;
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * Sheet names: at most 31 characters, none of `[]:*?/\`, not starting or
 * ending with an apostrophe, and each different from the others (Excel
 * compares them without regard to case).
 */
export function sheetNames(wanted: readonly string[]): string[] {
  const taken = new Set<string>();
  return wanted.map((raw, index) => {
    const base = raw.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${index + 1}`;
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      const suffix = ` (${n})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

/** A number format's code: `#,##0.00`, `0%`… */
export function formatCode(format: NumberFormat): string {
  if (format.date) return format.date;
  const whole = format.grouped ? '#,##0' : '0';
  const decimals = format.decimals > 0 ? `.${'0'.repeat(format.decimals)}` : '';
  if (format.plus) {
    const code = formatCode({ ...format, plus: false });
    return `+${code};-${code}`;
  }
  const number = `${whole}${decimals}${format.percent ? '%' : ''}`;
  const counted = format.unit ? `${number} "${format.unit.replace(/"/g, '')}"` : number;
  const currency = format.currency;
  if (!currency) return counted;
  // In quotes, so a sign of letters reads as itself and not as a code.
  const symbol = `"${currency.symbol.replace(/"/g, '')}"`;
  return currency.before ? `${symbol}${number}` : `${number} ${symbol}`;
}

/** The formats Excel has built in, by code; the rest are the workbook's own from 164. */
const BUILT_IN_FORMATS: Record<string, number> = { General: 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10 };

/** The cell styles a workbook uses: each a number format, font, fill and border, with the plain one first. */
class Styles {
  private codes = new Map<string, number>();
  /** Fonts after the two every workbook has (plain, link): a colour each. */
  private colors = new Map<string, number>();
  /** Fills after the two Excel reserves: a colour each. */
  private fills = new Map<string, number>();
  /**
   * Each cell format, as "number format id:font id:fill id:border id:middle", in the order written; the first is the
   * default. `middle`: a cell merged down its rows has its text in the middle of them, as a table draws it (Excel's
   * own default sets it at the foot, beside the last row).
   */
  private xfs = new Map<string, number>([['0:0:0:0:0', 0]]);

  index(cell: SheetCell): number {
    // A linked cell is blue and underlined (font 1), as Excel shows a link.
    let font = cell.link && cell.value.kind === 'text' ? 1 : 0;
    if (font === 0 && cell.color) font = 2 + this.id(this.colors, cell.color);
    const fill = cell.fill ? 2 + this.id(this.fills, cell.fill) : 0;
    const key = `${this.format(cell)}:${font}:${fill}:${cell.border ? 1 : 0}:${(cell.rows ?? 1) > 1 ? 1 : 0}`;
    let xf = this.xfs.get(key);
    if (xf === undefined) {
      xf = this.xfs.size;
      this.xfs.set(key, xf);
    }
    return xf;
  }

  private id(map: Map<string, number>, color: string): number {
    let id = map.get(color);
    if (id === undefined) {
      id = map.size;
      map.set(color, id);
    }
    return id;
  }

  /** The number format of a cell: 0, General, for text and plain whole numbers. */
  private format(cell: SheetCell): number {
    if (cell.value.kind !== 'number') return 0;
    const code = formatCode(cell.value.format);
    // A plain whole number is what General shows anyway.
    if (code === '0') return 0;
    let id = BUILT_IN_FORMATS[code] ?? this.codes.get(code);
    if (id === undefined) {
      id = 164 + this.codes.size;
      this.codes.set(code, id);
    }
    return id;
  }

  xml(): string {
    const numFmts =
      this.codes.size > 0
        ? `<numFmts count="${this.codes.size}">${[...this.codes].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xmlAttribute(code)}"/>`).join('')}</numFmts>`
        : '';
    const xfs = [...this.xfs.keys()]
      .map((key) => {
        const [id, font, fill, border, middle] = key.split(':').map(Number) as [number, number, number, number, number];
        const start =
          `<xf numFmtId="${id}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"` +
          `${id > 0 ? ' applyNumberFormat="1"' : ''}${font > 0 ? ' applyFont="1"' : ''}${fill > 0 ? ' applyFill="1"' : ''}${border > 0 ? ' applyBorder="1"' : ''}`;
        return middle > 0 ? `${start} applyAlignment="1"><alignment vertical="center"/></xf>` : `${start}/>`;
      })
      .join('');
    const name = xmlAttribute(XLSX_FONT);
    return (
      `${DECLARATION}<styleSheet xmlns="${MAIN}">${numFmts}` +
      `<fonts count="${2 + this.colors.size}"><font><sz val="11"/><name val="${name}"/><family val="2"/></font>` +
      `<font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="${name}"/><family val="2"/></font>` +
      [...this.colors.keys()].map((rgb) => `<font><sz val="11"/><color rgb="FF${rgb}"/><name val="${name}"/><family val="2"/></font>`).join('') +
      '</fonts>' +
      `<fills count="${2 + this.fills.size}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
      [...this.fills.keys()].map((rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`).join('') +
      '</fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.size}">${xfs}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

function worksheetXml(sheet: Sheet, styles: Styles, first: boolean, links: string[] = []): string {
  const rows: string[] = [];
  const merges: string[] = [];
  const hyperlinks: string[] = [];
  let lastColumn = 0;
  sheet.rows.slice(0, LIMITS.rows).forEach((row, r) => {
    const cells: string[] = [];
    row.slice(0, LIMITS.columns).forEach((cell, c) => {
      if (!cell) return;
      const ref = `${columnName(c)}${r + 1}`;
      lastColumn = Math.max(lastColumn, c + (cell.columns ?? 1) - 1);
      if ((cell.columns ?? 1) > 1 || (cell.rows ?? 1) > 1) {
        const end = `${columnName(Math.min(LIMITS.columns - 1, c + (cell.columns ?? 1) - 1))}${Math.min(LIMITS.rows, r + (cell.rows ?? 1))}`;
        merges.push(`<mergeCell ref="${ref}:${end}"/>`);
      }
      const s = styles.index(cell);
      const style = s > 0 ? ` s="${s}"` : '';
      if (cell.value.kind === 'number') {
        cells.push(`<c r="${ref}"${style}><v>${cell.value.value}</v></c>`);
      } else if (cell.value.text.length === 0) {
        if (s > 0) cells.push(`<c r="${ref}"${style}/>`);
      } else {
        const text = cell.value.text.slice(0, LIMITS.cell);
        cells.push(`<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`);
        if (cell.link) {
          let k = links.indexOf(cell.link);
          if (k < 0) k = links.push(cell.link) - 1;
          hyperlinks.push(`<hyperlink ref="${ref}" r:id="rIdLink${k + 1}"/>`);
        }
      }
    });
    if (cells.length > 0) rows.push(`<row r="${r + 1}">${cells.join('')}</row>`);
  });
  const dimension = `<dimension ref="A1:${columnName(lastColumn)}${Math.max(1, sheet.rows.length)}"/>`;
  const view = `<sheetViews><sheetView${first ? ' tabSelected="1"' : ''}${sheet.rtl ? ' rightToLeft="1"' : ''} workbookViewId="0"/></sheetViews>`;
  const widths = sheet.widths
    .map((w, k) => (w > 0 ? `<col min="${k + 1}" max="${k + 1}" width="${Math.min(255, Math.max(1, w))}" customWidth="1"/>` : ''))
    .join('');
  const cols = widths ? `<cols>${widths}</cols>` : '';
  const mergeCells = merges.length > 0 ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : '';
  const hyperlinkList = hyperlinks.length > 0 ? `<hyperlinks>${hyperlinks.join('')}</hyperlinks>` : '';
  // CT_Worksheet's order: dimension, sheetViews, sheetFormatPr, cols, sheetData, …, mergeCells, …, hyperlinks, …, pageMargins.
  return (
    `${DECLARATION}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">${dimension}${view}<sheetFormatPr defaultRowHeight="15"/>${cols}` +
    `<sheetData>${rows.join('')}</sheetData>${mergeCells}${hyperlinkList}` +
    '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>'
  );
}

function workbookXml(names: readonly string[]): string {
  const sheets = names.map((name, k) => `<sheet name="${xmlAttribute(name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('');
  return `${DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${sheets}</sheets></workbook>`;
}

function workbookRelsXml(count: number): string {
  const sheets = Array.from(
    { length: count },
    (_, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`,
  ).join('');
  return `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">${sheets}<Relationship Id="rId${count + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`;
}

function contentTypesXml(count: number): string {
  const sheets = Array.from(
    { length: count },
    (_, k) =>
      `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('');
  return (
    `${DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    `${sheets}</Types>`
  );
}

function packageRelsXml(): string {
  return `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
}

/** The parts of a workbook of `sheets`, before they are zipped: path to XML. */
export function xlsxParts(sheets: readonly Sheet[]): Record<string, string> {
  const names = sheetNames(sheets.map((s) => s.name));
  const styles = new Styles();
  const parts: Record<string, string> = {};
  sheets.forEach((sheet, k) => {
    const links: string[] = [];
    parts[`xl/worksheets/sheet${k + 1}.xml`] = worksheetXml(sheet, styles, k === 0, links);
    if (links.length > 0) {
      parts[`xl/worksheets/_rels/sheet${k + 1}.xml.rels`] =
        `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">` +
        links.map((uri, n) => `<Relationship Id="rIdLink${n + 1}" Type="${REL}/hyperlink" Target="${xmlAttribute(uri)}" TargetMode="External"/>`).join('') +
        '</Relationships>';
    }
  });
  parts['[Content_Types].xml'] = contentTypesXml(sheets.length);
  parts['_rels/.rels'] = packageRelsXml();
  parts['xl/workbook.xml'] = workbookXml(names);
  parts['xl/_rels/workbook.xml.rels'] = workbookRelsXml(sheets.length);
  parts['xl/styles.xml'] = styles.xml();
  return parts;
}

/** The .xlsx: one sheet for each of `sheets`. */
export function buildXlsx(sheets: readonly Sheet[]): Uint8Array<ArrayBuffer> {
  const parts = xlsxParts(sheets);
  const files: Record<string, Uint8Array> = {};
  for (const [path, xml] of Object.entries(parts)) files[path] = strToU8(xml);
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}
