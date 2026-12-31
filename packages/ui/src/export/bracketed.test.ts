import { describe, expect, it } from 'vitest';
import { pageSheet, parseDate, parseNumber } from './tables';
import type { PageItem } from './tables';
import { formatCode } from './xlsx';

/** The table's cells as the sheet has them: a number, or its text. */
function sheetValues(rows: string[][]): (number | string | null)[][] {
  const table: PageItem = {
    kind: 'table',
    ruled: true,
    direction: 'ltr',
    widths: rows[0]!.map(() => 80),
    rows: rows.map((row) => row.map((text) => (text === '' ? null : { text, rows: 1, columns: 1 }))),
  };
  return pageSheet([table], 's').rows.map((row) => row.map((c) => (c === null ? null : c.value.kind === 'number' ? c.value.value : c.value.text)));
}
const column = (...texts: string[]) => sheetValues(texts.map((text) => ['x', text])).map((row) => row[1]);

describe('a number in brackets: a loss, or a note', () => {
  it('keeps a note’s number as text: alone, or in a column of notes', () => {
    expect(parseNumber('(3)')).toBeNull();
    expect(parseNumber('(٣)')).toBeNull();
    expect(parseNumber('(12)')).toBeNull();
    expect(column('Note', '(3)', '(a)', '(12)')).toEqual(['Note', '(3)', '(a)', '(12)']);
    expect(column('إيضاح', '5', '(3)')).toEqual(['إيضاح', 5, '(3)']);
    expect(column('Year', '2023', '2024', '(1)')).toEqual(['Year', 2023, 2024, '(1)']);
  });

  it('keeps the numbers a form gives its columns, in either direction', () => {
    expect(sheetValues([['Item', 'Cost', 'Sold'], ['(1)', '(2)', '(3)'], ['Land', '1,200', '900']])[1]).toEqual(['(1)', '(2)', '(3)']);
    expect(sheetValues([['Sold', 'Cost', 'Item'], ['(3)', '(2)', '(1)'], ['1,200', '900', 'Land']])[1]).toEqual(['(3)', '(2)', '(1)']);
  });

  it('reads a loss as one: with decimals, grouped, with a currency, of three digits, or small among whole amounts', () => {
    expect(column('Amount', '(1,250.00)', '(450)', '(5.00)', '($7)', '(3%)')).toEqual(['Amount', -1250, -450, -5, -7, -0.03]);
    expect(column('SAR 000', '1,250', '(12)', '(3)')).toEqual(['SAR 000', 1250, -12, -3]);
    expect(column('\u20C1 000', '1,250', '(12)', '(3)')).toEqual(['\u20C1 000', 1250, -12, -3]);
    expect(column('المبلغ', '١٬٢٥٠', '(٤٥٠)', '(٣)')).toEqual(['المبلغ', 1250, -450, -3]);
  });

  // A loss left as text makes its column's total wrong: the check of 2026-12-31 found these.
  it('reads small losses in a small statement, and the two years of one side by side', () => {
    const rows = [['SAR million', 'FY 2025', 'FY 2024'], ['Revenue', '85', '70'], ['Cost of sales', '(52)', '(48)'], ['Admin', '(12)', '(11)'], ['Zakat', '(5)', '(3)']];
    expect(sheetValues(rows).slice(2)).toEqual([['Cost of sales', -52, -48], ['Admin', -12, -11], ['Zakat', -5, -3]]);
    const thousands = [['SAR thousand', '2025', '2024'], ['Revenue', '4,850', '4,170'], ['Cost', '(2,952)', '(2,448)'], ['Admin', '(451)', '(450)'], ['Zakat', '(12)', '(11)']];
    expect(sheetValues(thousands).slice(3)).toEqual([['Admin', -451, -450], ['Zakat', -12, -11]]);
    expect(sheetValues([['Item', 'Q1', 'Q2'], ['Loss', '(5)', '(6)'], ['Revenue', '900', '800']])[1]).toEqual(['Loss', -5, -6]);
    // Only losses, under a year or a word for an amount.
    expect(column('2025', '(5)', '(3)')).toEqual([2025, -5, -3]);
    expect(column('الخسارة', '(5)', '(3)')).toEqual(['الخسارة', -5, -3]);
  });

  it('reads losses beside any other amount: decimals, one small number, a dash', () => {
    expect(column('الفرق', '(20)', '15', '(8)')).toEqual(['الفرق', -20, 15, -8]);
    expect(column('x', '12.5', '(5)')).toEqual(['x', 12.5, -5]);
    expect(column('Amount', '(1350)', '1200.50')).toEqual(['Amount', -1350, 1200.5]);
    expect(column('x', '-', '(50)')).toEqual(['x', '-', -50]);
  });

  it('is not put off by one lettered note, or the word Ref. lower down', () => {
    expect(column('x', '(450)', '(a)', '(i)', '(12)')).toEqual(['x', -450, '(a)', '(i)', -12]);
    expect(column('Amount', '1,500', '(450)', 'Ref.', '(30)')).toEqual(['Amount', 1500, -450, 'Ref.', -30]);
  });

  it('reads a loss however its sign and currency stand', () => {
    expect(['(-450)', '-(450)', 'SAR (5)', '(5) SAR', '(SAR 5)', '(5)%', '(٥) ر.س'].map((text) => parseNumber(text)?.value)).toEqual([-450, -450, -5, -5, -5, -0.05, -5]);
    expect(parseNumber('(3) months')).toBeNull();
  });

  it('reads lines with the same columns together, where no table was found', () => {
    const line = (...texts: string[]): PageItem => ({ kind: 'line', text: texts.join(' '), direction: 'ltr', cells: texts.map((text, k) => ({ text, x0: k * 100, x1: k * 100 + 50, direction: 'ltr' as const })) });
    const rows = pageSheet([line('Revenue', '(3)', '85'), line('Cost', '(4)', '(52)'), line('Zakat', '(5)', '(5)')], 's').rows;
    expect(rows.map((row) => row.slice(1).map((c) => (c?.value.kind === 'number' ? c.value.value : c?.value.text)))).toEqual([['(3)', 85], ['(4)', -52], ['(5)', -5]]);
  });

  it('does not make a year in brackets a loss', () => {
    expect(parseNumber('(2025)')).toBeNull();
    expect(parseNumber('(١٤٤٦)')).toBeNull();
    expect(column('(2024)', '1,250', '(1,980)')).toEqual(['(2024)', 1250, -1980]);
    expect(column('Amount', '3100', '(2024)')).toEqual(['Amount', 3100, -2024]);
  });

  it('leaves a page number in brackets as it is', () => {
    const line = (text: string): PageItem => ({ kind: 'line', text, direction: 'ltr', cells: [] });
    expect(pageSheet([line('(123)'), line('(1,250.00)')], 's').rows.map((r) => r[0]!.value.kind)).toEqual(['text', 'number']);
  });
});

describe('what a sheet must not lose', () => {
  it('keeps codes, long numbers, phone numbers and IBANs as they were written', () => {
    for (const text of [
      '007', '٠٥٠١٢٣٤٥٦٧', '0,123', '(007)', '-007', '00.5', '1234567890123456', '1,234,567,890,123,456', '١٠٢٣٤٥٦٧٨٩', '0501234567', '966501234567', '+966501234567',
      '+966 50 123 4567', '920001234', '011-4567890', 'SA0380000000608010167519', 'SA03 8000 0000 6080 1016 7519', '0380000000608010167519', 'SR-100', 'USD-12', '1.2.3', '10:30', '1/2', '1e5',
    ]) {
      expect(parseNumber(text), text).toBeNull();
    }
  });

  it('still reads an amount below zero after its currency', () => {
    expect(['SR -100', 'SAR-1,250.00', '$-5'].map((text) => parseNumber(text)?.value)).toEqual([-100, -1250, -5]);
  });

  it('keeps a plus sign', () => {
    expect(parseNumber('+966')?.value).toBe(966);
    expect(formatCode(parseNumber('+966')!.format)).toBe('+0;-0');
    expect(formatCode(parseNumber('+5.2%')!.format)).toBe('+0.0%;-0.0%');
    expect(formatCode(parseNumber('-5.2%')!.format)).toBe('0.0%');
  });

  it('reads the first days of 1900 as Excel counts them', () => {
    // Excel's day 60 is a 29 February 1900 that never was: 1 March is 61.
    expect([parseDate('01/01/1900')?.value, parseDate('28/02/1900')?.value, parseDate('01/03/1900')?.value]).toEqual([1, 59, 61]);
  });
});
