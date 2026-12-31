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
  it('keeps a note’s number as text: alone, in a column of notes, beside amounts with decimals', () => {
    expect(parseNumber('(3)')).toBeNull();
    expect(parseNumber('(٣)')).toBeNull();
    expect(parseNumber('(12)')).toBeNull();
    expect(column('Note', '(3)', '(a)', '(12)')).toEqual(['Note', '(3)', '(a)', '(12)']);
    expect(column('إيضاح', '5', '(3)')).toEqual(['إيضاح', 5, '(3)']);
    expect(column('Amount', '1,250.00', '(3)', '980.00')).toEqual(['Amount', 1250, '(3)', 980]);
    expect(column('Year', '2023', '2024', '(1)')).toEqual(['Year', 2023, 2024, '(1)']);
  });

  it('keeps the numbers a form gives its columns, in either direction', () => {
    expect(sheetValues([['Item', 'Cost', 'Sold'], ['(1)', '(2)', '(3)'], ['Land', '1,200', '900']])[1]).toEqual(['(1)', '(2)', '(3)']);
    expect(sheetValues([['Sold', 'Cost', 'Item'], ['(3)', '(2)', '(1)'], ['1,200', '900', 'Land']])[1]).toEqual(['(3)', '(2)', '(1)']);
  });

  it('reads a loss as one: with decimals, grouped, with a currency, of three digits, or small among whole amounts', () => {
    expect(column('Amount', '(1,250.00)', '(450)', '(5.00)', '($7)', '(3%)')).toEqual(['Amount', -1250, -450, -5, -7, -0.03]);
    expect(column('SAR 000', '1,250', '(12)', '(3)')).toEqual(['SAR 000', 1250, -12, -3]);
    expect(column('المبلغ', '١٬٢٥٠', '(٤٥٠)', '(٣)')).toEqual(['المبلغ', 1250, -450, -3]);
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
