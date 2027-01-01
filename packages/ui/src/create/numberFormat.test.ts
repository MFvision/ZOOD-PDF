import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { TableBlock, TableCell } from './blocks';
import { writeText } from './numberFormat';
import { readXlsx, shapeOf, showNumber } from './xlsx';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A workbook of one sheet: `cells` as sheet XML, its styles the General one and then `codes`. */
function workbook(cells: string, codes: readonly string[] = [], properties = ''): Uint8Array {
  const formats = codes.map((code, k) => `<numFmt numFmtId="${164 + k}" formatCode="${escape(code)}"/>`).join('');
  const styles = codes.map((_, k) => `<xf numFmtId="${164 + k}"/>`).join('');
  return zipSync({
    'xl/workbook.xml': strToU8(`<workbook xmlns="${S}" xmlns:r="${R}">${properties}<sheets><sheet name="Sheet" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/styles.xml': strToU8(`<styleSheet xmlns="${S}"><numFmts>${formats}</numFmts><cellXfs><xf numFmtId="0"/>${styles}</cellXfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${S}"><sheetData>${cells}</sheetData></worksheet>`),
  });
}
const rowsOf = (file: Uint8Array) => readXlsx(file).blocks.filter((b): b is TableBlock => b.type === 'table').flatMap((t) => t.rows);

describe('numbers print as Excel shows them', () => {
  // The cases the break test of 2026-12-31 found printed wrong.
  it.each<[string, number, string]>([
    ['#,##0,"K"', 1250000, '1,250K'],
    ['0.0,,"M"', 1250000, '1.3M'],
    ['[h]:mm', 1 + 21.5 / 24, '45:30'],
    ['[mm]', 1.5 / 24, '90'],
    ['General" kg"', 2.5, '2.5 kg'],
    ['000000', 7, '000007'],
    ['0000000000', 501234567, '0501234567'],
    [';;;', 12345, ''],
    ['"Yes";"No";"-"', 5, 'Yes'],
    ['# ?/2', 2.5, '2 1/2'],
  ])('%s of %d', (code, value, shown) => {
    expect(showNumber(value, shapeOf(code))).toBe(shown);
  });
});

/** Values LibreOffice 24.2 shows the same (`soffice --convert-to csv`), spaces at the ends aside. */
describe('numbers print as LibreOffice shows them too', () => {
  it.each<[string, [number, string][]]>([
    ['#,##0.0,"K"', [[1234.5, '1.2K'], [1250000, '1,250.0K']]],
    ['0.0%', [[0.155, '15.5%'], [-0.05, '-5.0%']]],
    ['#', [[0, '']]],
    ['0.00', [[1.005, '1.01'], [2.675, '2.68'], [999.996, '1000.00'], [0.004, '0.00']]],
    ['000-00-0000', [[501234567, '501-23-4567']]],
    ['[<=9999999]###-####;(###) ###-####', [[5551234, '555-1234'], [5015551234, '(501) 555-1234']]],
    ['[>=1000000]0.0,,"M";[>=1000]0.0,"K";0', [[1250000, '1.3M'], [1234.5, '1.2K'], [999, '999']]],
    ['#,##0_);(#,##0)', [[-1234, '(1,234)'], [1234, '1,234'], [0, '0']]],
    ['_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)', [[1234.5, '1,234.50'], [-1234.5, '(1,234.50)'], [0, '-']]],
    ['_-* #,##0.00\\ "ر.س"_-;-* #,##0.00\\ "ر.س"_-', [[-1234.5, '-1,234.50 ر.س']]],
    ['[$SAR-401]#,##0', [[-1234, '-SAR1,234']]],
    ['0.00E+00', [[12345, '1.23E+04'], [0.00001234, '1.23E-05'], [9.999, '1.00E+01'], [0, '0.00E+00']]],
    ['##0.0E+0', [[12345, '12.3E+3'], [999960, '1.0E+6']]],
    ['# ?/?', [[3.3, '3 2/7'], [0.5, '1/2'], [3, '3'], [0, '0'], [-2.5, '-2 1/2']]],
    ['# ??/??', [[3.14159265358979, '3 14/99']]],
    ['# ??/16', [[2.5, '2  8/16']]],
    ['?/?', [[2.5, '5/2']]],
    ['0" units"', [[7, '7 units']]],
    ['General;(General);"nil"', [[2.5, '2.5'], [-2.5, '(2.5)'], [0, 'nil']]],
    ['[$-2000401]0', [[1250, '١٢٥٠']]],
    // 46085.395833… is 4 March 2026, 09:30.
    ['dd/mm/yyyy', [[46085.3958333333, '04/03/2026'], [46085.999999, '04/03/2026']]],
    ['dddd, d mmmm yyyy', [[46085, 'Wednesday, 4 March 2026']]],
    ['d-mmm-yy', [[46085, '4-Mar-26']]],
    ['[$-401]dddd d mmmm yyyy', [[46085, 'الأربعاء 4 مارس 2026']]],
    ['[$-2000401]dd/mm/yyyy', [[46085, '٠٤/٠٣/٢٠٢٦']]],
    ['dd/mm/yyyy h:mm AM/PM', [[46085.3958333333, '04/03/2026 9:30 AM'], [46085.5, '04/03/2026 12:00 PM']]],
    ['[$-401]h:mm AM/PM', [[0.75, '6:00 م']]],
    ['mm:ss', [[1.5 / 24, '30:00']]],
    ['h:mm:ss.000', [[0.123456789, '2:57:46.667']]],
    ['[h]:mm:ss', [[1.25, '30:00:00']]],
    ['[m]:ss', [[0.0625, '90:00']]],
    ['[ss].00', [[1.5 / 86400, '01.50']]],
  ])('%s', (code, cases) => {
    const one = (text: string) => text.replace(/ +/g, ' ');
    for (const [value, shown] of cases) expect(one(showNumber(value, shapeOf(code))), `${value}`).toBe(one(shown));
  });
});

describe('where Excel and LibreOffice differ, as Excel', () => {
  it.each<[string, number, string]>([
    ['0.#', 5, '5.'],
    ['0,.0', 1250, '1.3'],
    ['0.00', -0.001, '-0.00'],
    ['General', 123456789012, '1.23457E+11'],
    ['General', 0.00000015, '1.5E-07'],
    ['h:mm:ss', 86398.96 / 86400, '23:59:59'],
    // 1900 as Excel counts it: a day 0, and a 29 February that never was.
    ['dd/mm/yyyy', 0, '00/01/1900'],
    ['dd/mm/yyyy', 60, '29/02/1900'],
    ['dd/mm/yyyy', 61, '01/03/1900'],
    ['h:mm', -0.5, '########'],
    // A minus sign is never dropped by a condition that does not cover every negative number.
    ['[>=1000]#,##0,"K";0', -5, '-5'],
    ['[<=-1000]0,"K";0', -5000, '-5K'],
    ['[<0](0);0', -5, '(5)'],
  ])('%s of %d', (code, value, shown) => {
    expect(showNumber(value, shapeOf(code))).toBe(shown);
  });
});

describe('a workbook’s cells', () => {
  it('counts its days from 1904 when it says so, back from there too', () => {
    const cells = '<row r="1"><c r="A1" s="1"><v>44623</v></c><c r="B1" s="2"><v>-0.0625</v></c></row>';
    expect(rowsOf(workbook(cells, ['dd/mm/yyyy', 'h:mm'], '<workbookPr date1904="1"/>'))[0]!.map((c) => c.text)).toEqual(['04/03/2026', '-1:30']);
  });

  it('shows text by the text section, and hides what ;;; hides', () => {
    const text = (at: string, style: number) => `<c r="${at}" s="${style}" t="inlineStr"><is><t>5</t></is></c>`;
    const cells = `<row r="1">${text('A1', 1)}${text('B1', 2)}${text('C1', 3)}<c r="D1" s="2" t="b"><v>1</v></c><c r="E1" t="b"><v>1</v></c></row>`;
    expect(rowsOf(workbook(cells, ['0;-0;;@" kg"', ';;;', '0.00']))[0]!.map((c) => c.text)).toEqual(['5 kg', '', '5', '', 'TRUE']);
  });

  it('takes the colour of the section: a loss shown only by its red stays red', () => {
    const cells = '<row r="1"><c r="A1" s="1"><v>-50</v></c><c r="B1" s="1"><v>50</v></c><c r="C1" s="2"><v>1</v></c></row>';
    const row = rowsOf(workbook(cells, ['#,##0;[Red]#,##0', '[Color10]0']))[0]!;
    expect(row.map((c) => [c.text, c.color])).toEqual([['50', '#ff0000'], ['50', undefined], ['1', '#008000']]);
  });

  it('reads a date written out in the file by its format', () => {
    const cells = '<row r="1"><c r="A1" s="1" t="d"><v>2026-03-04T09:30:00</v></c><c r="B1" s="1" t="d"><v>soon</v></c></row>';
    expect(rowsOf(workbook(cells, ['dd/mm/yyyy hh:mm']))[0]!.map((c) => c.text)).toEqual(['04/03/2026 09:30', 'soon']);
  });
});

describe('a hostile number format', () => {
  it('comes back at once, whatever it is', () => {
    const start = performance.now();
    const codes = ['"', '[', '\\', '_', '*', ';', '[$', '/', '?/', '/?', 'E+', '.', ',', '%', '[h', 'yyyy'.repeat(200), '?'.repeat(400) + '/' + '?'.repeat(400), '0,'.repeat(450), '%'.repeat(900) + '0', '0'.repeat(1_000_000), 'E+'.repeat(400), '0.' + '0'.repeat(900), '[>=1e999]0;[<x]0', '[$-zz-ZZ]mmmm', '[$-FFFFFFFF]mmmm 0', '# ?/99999999999', 's.' + '0'.repeat(900)];
    for (const code of codes) {
      const shape = shapeOf(code);
      for (const value of [0, 1, -1, 0.1, 1e308, -1e308, 5e-324, 46085.5, 2958465.9999999, NaN, Infinity]) {
        expect(showNumber(value, shape).length, code.slice(0, 20)).toBeLessThan(4000);
      }
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('makes no more of a cell than Excel shows: a thousand @ once took gigabytes', () => {
    const long = 'x'.repeat(32_000);
    for (const code of ['@'.repeat(1000), '@'.repeat(255), `${'@" "'.repeat(60)}`]) {
      expect(writeText(long, shapeOf(code)).text.length, code.slice(0, 5)).toBeLessThanOrEqual(32_000);
      expect(writeText('x'.repeat(1000), shapeOf(code)).text.length).toBeLessThanOrEqual(1_024);
    }
    expect(writeText('ab', shapeOf('@" "@')).text).toBe('ab ab');
    expect(writeText(long, shapeOf(';;;')).text).toBe('');
    // 400 cells of 32,000 letters each.
    const cells = Array.from({ length: 20 }, (_, r) => `<row r="${r + 1}">${`<c s="1" t="inlineStr"><is><t>${long}</t></is></c>`.repeat(20)}</row>`).join('');
    const letters = rowsOf(workbook(cells, ['@'.repeat(200)])).flat().reduce((sum, c) => sum + c.text.length, 0);
    expect(letters).toBeLessThanOrEqual(400 * 32_000);
  });
});

describe('which side a cell stands on', () => {
  const amount = (style: string, value: string) => `<c r="A1" s="${style}"><v>${value}</v></c>`;
  const cells = `<row r="1">${amount('1', '1500')}</row><row r="2">${amount('1', '-1500').replace('A1', 'A2')}</row><row r="3">${amount('0', '-1500').replace('A1', 'A3')}</row>`;
  const sheet = (rtl: boolean) => {
    const file = unzipSync(workbook(cells, ['#,##0.00 "ر.س"']));
    const path = 'xl/worksheets/sheet1.xml';
    if (rtl) file[path] = strToU8(strFromU8(file[path]!).replace('<sheetData>', '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><sheetData>'));
    return rowsOf(zipSync(file)).map((row) => row[0]!);
  };

  it('is the side of the other numbers for an amount in ر.س, its minus on the left', () => {
    expect(sheet(false)).toMatchObject([{ text: '1,500.00 ر.س', align: 'end', dir: 'ltr' }, { text: '-1,500.00 ر.س', align: 'end', dir: 'ltr' }, { text: '-1500', align: 'end' }]);
    // On a right-to-left sheet a mark keeps the minus from going to the right of its number.
    // Its start is the right: numbers stand there on either sheet (row A32).
    expect(sheet(true).map((c) => [c.text, sideOf(c, true)])).toEqual([['1,500.00 ر.س', 'right'], ['\u200E-1,500.00 ر.س', 'right'], ['-1500', 'right']]);
    expect(sheet(true).map((c) => c.dir)).toEqual(['rtl', 'rtl', 'ltr']);
  });

  it('is the side of the page the file says, for Arabic words too', () => {
    const file = unzipSync(workbook('<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>يمين</t></is></c><c r="B1" s="2" t="inlineStr"><is><t>يسار</t></is></c><c r="C1" s="2"><v>5</v></c></row>', ['0', '0']));
    const styles = strFromU8(file['xl/styles.xml']!);
    let n = 0;
    file['xl/styles.xml'] = strToU8(styles.replace(/<xf numFmtId="1\d\d"[^>]*\/>/g, (xf) => xf.replace('/>', `><alignment horizontal="${n++ === 0 ? 'right' : 'left'}"/></xf>`)));
    expect(n).toBe(2);
    const [right, left, number] = rowsOf(zipSync(file))[0]!;
    expect([right!.dir, right!.align ?? 'start']).toEqual(['rtl', 'start']);
    expect([left!.dir, left!.align]).toEqual(['rtl', 'end']);
    expect(number!.align ?? 'start').toBe('start');
  });
});

/** The side of the page a cell's text stands on, as the core lays it out (`line_x` in create.rs). */
function sideOf(cell: TableCell, sheetRtl: boolean): 'left' | 'center' | 'right' {
  if (cell.align === 'center') return 'center';
  const first = /\p{L}/u.exec(cell.text)?.[0];
  const rtl = cell.dir === 'rtl' || (cell.dir !== 'ltr' && (first ? /[\u0590-\u08FF]/.test(first) : sheetRtl));
  return (cell.align === 'end') === rtl ? 'left' : 'right';
}

/**
 * The side Excel gives a cell that says none: ECMA-376 18.18.40, "Text data is
 * left-aligned. Numbers, dates, and times are right-aligned. Boolean types are
 * centered", with "even in Right-to-Left mode" for the cells that say a side,
 * and Microsoft's rule that text reads, and stands, by its first strong
 * letter. Measured beside LibreOffice, 2027-01-01 (row A32).
 */
describe.each([['a left-to-right', false], ['a right-to-left', true]] as const)('on %s sheet, with no side said', (_, rtl) => {
  const AMOUNT = '"SAR" #,##0.00';
  const codes = [AMOUNT, 'dd/mm/yyyy', 'd mmmm yyyy', '[$-2010000]d mmmm yyyy', 'hh:mm', '0%', '@'];
  const text = (words: string, style = 0) => `t="inlineStr" s="${style}"><is><t>${words}</t></is>`;
  const read = (cells: readonly string[], alignments: Record<number, string> = {}) => {
    const file = unzipSync(workbook(cells.map((cell, k) => `<row r="${k + 1}"><c r="A${k + 1}" ${cell}</c></row>`).join(''), codes));
    const path = 'xl/worksheets/sheet1.xml';
    if (rtl) file[path] = strToU8(strFromU8(file[path]!).replace('<sheetData>', '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><sheetData>'));
    let n = 0;
    file['xl/styles.xml'] = strToU8(strFromU8(file['xl/styles.xml']!).replace(/<xf numFmtId="\d+"[^>]*\/>/g, (xf) => (alignments[n++] ? xf.replace('/>', `>${alignments[n - 1]}</xf>`) : xf)));
    return rowsOf(zipSync(file)).map((row) => row[0]!);
  };
  const sides = (cells: readonly string[], alignments?: Record<number, string>) => read(cells, alignments).map((cell) => [cell.text, sideOf(cell, rtl)]);

  it('a number, an amount in SAR, a percentage, a date and a time stand at the right', () => {
    expect(sides(['><v>1500</v>', '><v>-1500</v>', 's="1"><v>1500</v>', 's="1"><v>-1500</v>', 's="2"><v>46085</v>', 's="3"><v>46085</v>', 's="5"><v>0.5</v>', 's="6"><v>0.25</v>', 's="2" t="d"><v>2026-03-04</v>'])).toEqual(
      ['1500', '-1500', 'SAR 1,500.00', '-SAR 1,500.00', '04/03/2026', '4 March 2026', '12:00', '25%', '04/03/2026'].map((shown) => [shown, 'right']),
    );
    expect(sides(['s="4"><v>46085</v>'])[0]![1]).toBe('right');
  });

  it('TRUE, FALSE and an error stand in the middle', () => {
    expect(sides(['t="b"><v>1</v>', 't="b"><v>0</v>', 't="e"><v>#N/A</v>'])).toEqual([['TRUE', 'center'], ['FALSE', 'center'], ['#N/A', 'center']]);
  });

  it('words stand and read by their first letter', () => {
    const cells = read([text('Invoice'), text('فاتورة'), text('INV 2231 فاتورة'), text('فاتورة INV 2231'), text('1- البند الأول'), text('(ملاحظة) note')]);
    expect(cells.map((cell) => sideOf(cell, rtl))).toEqual(['left', 'right', 'left', 'right', 'right', 'right']);
    expect(cells.map((cell) => cell.dir)).toEqual([undefined, 'rtl', 'ltr', 'rtl', 'rtl', 'rtl']);
  });

  it('a side or a way of reading the file says is the one it gets', () => {
    const to = (side: string) => `<alignment horizontal="${side}"/>`;
    expect(sides(['s="1"><v>1500</v>', 's="2"><v>46085</v>', text('فاتورة', 3), text('Invoice', 5)], { 1: to('left'), 2: to('left'), 3: to('left'), 5: to('right') }).map((c) => c[1])).toEqual(['left', 'left', 'left', 'right']);
    expect(sides(['s="1"><v>1500</v>', text('فاتورة', 1), text('Invoice', 2)], { 1: to('right'), 2: to('left') }).map((c) => c[1])).toEqual(['right', 'right', 'left']);
    const order = (n: number) => `<alignment readingOrder="${n}"/>`;
    expect(read([text('INV 2231 فاتورة', 1), text('فاتورة INV 2231', 2), text('Invoice', 1)], { 1: order(2), 2: order(1) }).map((cell) => cell.dir)).toEqual(['rtl', 'ltr', 'rtl']);
  });

  it('a first row of months is still column titles, and one of figures is not', () => {
    const row = (r: number, cells: string) => `<row r="${r}">${cells}</row>`;
    const table = (top: string) => {
      const file = unzipSync(workbook(row(1, top) + row(2, '<c r="A2"><v>1</v></c><c r="B2"><v>2</v></c>') + row(3, '<c r="A3"><v>3</v></c><c r="B3"><v>4</v></c>'), ['mmm yyyy', AMOUNT]));
      file['xl/styles.xml'] = strToU8(strFromU8(file['xl/styles.xml']!).replace('<cellXfs>', '<fonts><font/><font><b/></font></fonts><cellXfs>').replace(/<xf numFmtId="16/g, '<xf fontId="1" numFmtId="16'));
      if (rtl) file['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(file['xl/worksheets/sheet1.xml']!).replace('<sheetData>', '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><sheetData>'));
      return readXlsx(zipSync(file)).blocks.find((b): b is TableBlock => b.type === 'table')!.headerRows;
    };
    expect(table('<c r="A1" s="1"><v>46023</v></c><c r="B1" s="1"><v>46054</v></c>')).toBe(1);
    expect(table('<c r="A1" s="2"><v>46023</v></c><c r="B1" s="2"><v>46054</v></c>')).toBeUndefined();
  });
});

describe('a formula saved without its result', () => {
  it('is left blank and counted, and an empty text result is not', () => {
    const file = workbook(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>TOTAL</t></is></c><c r="B1"><f>SUM(B2:B3)</f><v></v></c><c r="C1"><f>B1*2</f></c>' +
        '<c r="D1" t="str"><f>IF(TRUE,"","x")</f><v></v></c><c r="E1"><f>1+1</f><v>2</v></c></row>',
    );
    expect(rowsOf(file)[0]!.map((c) => c.text)).toEqual(['TOTAL', '', '', '', '2']);
    expect(readXlsx(file).formulasLeftOut).toBe(2);
  });
});
