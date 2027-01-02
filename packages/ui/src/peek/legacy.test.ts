import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { peekKind } from './kind';
import { LegacyError, containerStreams, legacyOfficePage, legacyWorkbook, shortNumber } from './legacy';

/**
 * Old Office files, made by LibreOffice from the fixtures of Create PDF
 * (`tests/fixtures/create`, `convert-quality`), then the same files broken
 * in many places: each must be read or refused, quickly, and never hang.
 */
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../../tests/fixtures/legacy/${name}`, import.meta.url)));
const NAMES = ['report-ar.doc', 'doc-tables.doc', 'budget-ar.xls', 'slides-ar.ppt'];

describe('Word, Excel and PowerPoint files of 1997 to 2003', () => {
  it('are taken for documents by their content and their name', () => {
    for (const name of NAMES) expect(peekKind(name, fixture(name)), name).toBe('document');
    // The same container under another name (an Outlook message, an installer) is not guessed at.
    expect(peekKind('letter.msg', fixture('report-ar.doc'))).toBe('other');
  });

  it('a Word file gives its headings, its Arabic and its tables', () => {
    const page = legacyOfficePage(fixture('report-ar.doc'));
    expect(page).toContain('<h1 dir="rtl">مقدمة</h1>');
    expect(page).toContain('<p>The annual report also has an English paragraph.</p>');
    expect(page).toContain('<table border="1" dir="rtl"><tr><td>الصنف</td><td>الكمية</td><td>السعر</td></tr><tr><td>ورق</td><td>١٢</td><td>3.50</td></tr>');
    // A link's address is an instruction to Word, not words of the letter.
    expect(page).not.toContain('HYPERLINK');
    expect(legacyOfficePage(fixture('doc-tables.doc'))).toContain('<tr><td>Region</td><td>Branch</td><td>Staff</td><td>Sales (SR)</td></tr><tr><td>Central</td><td>Riyadh</td><td>42</td><td>1,250,000.50</td></tr>');
  });

  it('an Excel file gives every sheet, with numbers and dates as Excel shows them', () => {
    const page = legacyOfficePage(fixture('budget-ar.xls'));
    expect(page).toContain('<h2 dir="rtl">الميزانية</h2><table border="1" dir="rtl">');
    // The date's own format in this file is m/d/yyyy (LibreOffice wrote it so), not the year first.
    expect(page).toContain('<tr><td>الرواتب</td><td>125,000.50</td><td>62.5%</td><td>9/19/2026</td></tr>');
    expect(page).toContain('<td>المجموع</td><td>200,000.50</td>');
    expect(page).toContain('<h2>Summary</h2>');
  });

  it('an Excel file says what is not in its page: its charts and pictures', () => {
    const plain = fixture('budget-ar.xls');
    expect(legacyWorkbook(plain)).toEqual({ page: legacyOfficePage(plain), pictures: 0, truncated: false });
    // The width of a column (12 bytes) made a chart, and another a picture.
    let kind = 5;
    for (let at = 0; at + 16 < plain.length && kind < 9; at += 1) {
      if (plain[at] !== 0x7d || plain[at + 1] !== 0 || plain[at + 2] !== 12 || plain[at + 3] !== 0) continue;
      plain.set([0x5d, 0, 12, 0, 0x15, 0, 0x12, 0, kind, 0], at);
      kind += 3;
    }
    expect(kind).toBe(11);
    expect(legacyWorkbook(plain)?.pictures).toBe(2);
    expect(legacyWorkbook(fixture('report-ar.doc'))).toBeNull();
    expect(legacyWorkbook(new Uint8Array(10))).toBeNull();
  });

  it('a chart inside a sheet is no part of its cells, and not the end of it', () => {
    const plain = fixture('budget-ar.xls');
    const page = legacyOfficePage(plain);
    // The sheet's drawing (80 bytes) made a chart of its own: its start, a copy of a number, something else, its end.
    const at = plain.findIndex((_, k) => plain[k] === 0xec && plain[k + 1] === 0 && plain[k + 2] === 80 && plain[k + 3] === 0);
    expect(at).toBeGreaterThan(0);
    const chart = new Uint8Array(84);
    chart.set([0x09, 0x08, 16, 0, 0, 6, 0x20, 0], 0);
    chart.set([0x03, 0x02, 14, 0], 20);
    chart.set([0x01, 0x10, 38, 0], 38);
    chart.set([0x0a, 0, 0, 0], 80);
    plain.set(chart, at);
    expect(legacyOfficePage(plain)).toBe(page);
  });

  it('a PowerPoint file gives each slide in order, title first', () => {
    const page = legacyOfficePage(fixture('slides-ar.ppt'));
    expect(page).toMatch(/1\. عرض مكتبة ورّاق<\/h2><p dir="rtl">تقرير الربع الثالث<\/p><hr><h2 dir="rtl">2\. أرقام الربع/);
  });

  it("reads Excel's short numbers", () => {
    expect(shortNumber((1234 << 2) | 2)).toBe(1234);
    expect(shortNumber((-1234 << 2) | 3)).toBe(-12.34);
    expect(shortNumber(0x3ff00000)).toBe(1);
    expect(shortNumber(0x3ff00001)).toBe(0.01);
  });

  it('says a protected file is protected', () => {
    const word = fixture('report-ar.doc');
    // The flag in the Word stream's head that says "encrypted".
    const at = findHead(word, [0xec, 0xa5]);
    word[at + 0x0b]! |= 0x01;
    expect(() => legacyOfficePage(word)).toThrow('E_PASSWORD');
  });

  it('cut short or damaged anywhere, a file is read or refused, and quickly', () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % below;
    };
    const start = performance.now();
    for (const name of ['report-ar.doc', 'budget-ar.xls', 'doc-tables.doc']) {
      const whole = fixture(name);
      const tries: Uint8Array[] = [];
      for (let k = 0; k < 40; k += 1) tries.push(whole.slice(0, random(whole.length)));
      for (let k = 0; k < 250; k += 1) {
        const broken = whole.slice();
        for (let n = 0; n < 12; n += 1) broken[random(broken.length)] = [0, 0xff, 0x7f, 0x80][random(4)]!;
        tries.push(broken);
      }
      for (const bytes of tries) {
        try {
          expect(typeof legacyOfficePage(bytes)).toBe('string');
        } catch (error) {
          expect(error, String((error as Error).stack)).toBeInstanceOf(LegacyError);
        }
      }
    }
    expect(performance.now() - start).toBeLessThan(20_000);
  });

  it('a chain of sectors that goes round in a circle is refused', () => {
    const word = fixture('report-ar.doc');
    const view = new DataView(word.buffer);
    const table = (view.getUint32(76, true) + 1) * 512;
    // Every sector followed by the first one.
    for (let k = 0; k < 128; k += 1) view.setUint32(table + k * 4, 0, true);
    expect(() => [...containerStreams(word).values()].map((read) => read())).toThrow(LegacyError);
  });
});

function findHead(bytes: Uint8Array, head: number[]): number {
  for (let at = 512; at < bytes.length; at += 512) if (head.every((b, k) => bytes[at + k] === b)) return at;
  throw new Error('not found');
}
