import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { TextLineData } from '../core/types';
import { buildDocx } from './docx';
import { buildLayoutDocx } from './docxLayout';
import { numbersOf, signed } from './numbers';
import { paragraphsOf } from './paragraphs';
import { buildPptx } from './pptx';
import type { Slide } from './pptx';
import type { ExportTable } from './structure';
import { signSheets } from './tables';
import type { Sheet } from './tables';
import { buildHtml, buildMarkdown, buildText } from './text';

/** The signs, as one can read them: «> from the left, < from the right. */
const shown = (text: string) => text.replace(/\u200E/g, '>').replace(/\u200F/g, '<');
const at = (text: string, ...numbers: string[]) => numbers.map((n): [number, number] => [text.indexOf(n), text.indexOf(n) + n.length]);
const sign = (text: string, ...numbers: string[]) => shown(signed(text, at(text, ...numbers), { rtl: true }).text);

const DATE = 'يبدأ العقد في 14-05-2026 وينتهي بعد سنة';
const line = (text: string, y: number, ...numbers: string[]): TextLineData => ({
  text, x: 100, y, width: 400, height: 14, direction: 'rtl', size: 12, numbers: at(text, ...numbers),
  runs: [{ from: 0, to: text.length, size: 12 }],
});

const TABLE: ExportTable = {
  direction: 'rtl', ruled: true, left: 100, top: 200, widths: [200, 200], heights: [20],
  rows: [[{ text: 'جوال +966 50 123', rows: 1, columns: 1, numbers: at('جوال +966 50 123', '+966 50 123') }, { text: '5', rows: 1, columns: 1 }]],
};
const slide = (lines: string[], numbers: [number, number][][]): Slide => ({
  width: 595, height: 842, picture: null, hiddenText: false,
  texts: [{ x: 100, y: 100, width: 400, height: 30, lines, numbers, direction: 'rtl', alignment: 'start', size: 12, pitch: 16, color: '000000' }],
  tables: [{ ...TABLE, size: 12, margin: 2, looks: [[null, null]] }],
});
const part = (bytes: Uint8Array, name: string) => shown(strFromU8(unzipSync(bytes)[name]!));
/** Each run's words, and whether it runs from the right. */
const wordRuns = (xml: string) =>
  [...xml.matchAll(/<w:r>(?:<w:rPr>(.*?)<\/w:rPr>)?(?:<w:br\/>)?<w:t[^>]*>(.*?)<\/w:t><\/w:r>/g)].map((m) => [m[2]!.replace(/&gt;/g, '>'), (m[1] ?? '').includes('<w:rtl/>')]);

describe('numbers that stand from the left on an Arabic page', () => {
  it('get a sign before them after an Arabic letter', () => {
    expect(sign(DATE, '14-05-2026')).toBe('يبدأ العقد في >14-05-2026 وينتهي بعد سنة');
    expect(signed(DATE, undefined, { rtl: true }).text).toBe(DATE);
  });

  it('are parted from Latin words and digits after them', () => {
    expect(sign('هاتف 050-123 Office', '050-123')).toBe('هاتف >050-123< Office');
    expect(sign('هاتف 050 12 , 055 34', '050 12', '055 34')).toBe('هاتف >050 12< , >055 34');
    expect(signed('هاتف 050 12', at('هاتف 050 12', '050 12'), { rtl: true, after: '77' }).text.endsWith('\u200F')).toBe(true);
  });

  it('get none after a Latin letter, nor at the start where they hold together', () => {
    expect(sign('هاتف Office 050 123', '050 123')).toBe('هاتف Office 050 123');
    expect(sign('14-05-2026 تاريخ', '14-05-2026')).toBe('14-05-2026 تاريخ');
    // A sign for the left alone would make the paragraph run from there.
    expect(sign('+966 50 123 جوال', '+966 50 123')).toBe('<>+966 50 123 جوال');
  });

  it('move the links and the words of another look with them', () => {
    const number = at(DATE, '14-05-2026')[0]!;
    const own = { from: number[0], to: number[1] };
    const out = signed(DATE, [number], { rtl: true }, [{ ...own, uri: 'https://a.example' }], [{ from: number[1], to: DATE.length, look: { size: 9 } }]);
    expect(shown(out.text.slice(out.links![0]!.from, out.links![0]!.to))).toBe('>14-05-2026');
    expect(out.text.slice(out.runs![0]!.from)).toBe(' وينتهي بعد سنة');
  });

  it('are found in a cell by the lines that hold them', () => {
    const find = numbersOf([line('جوال +966  50 123', 10, '+966  50 123'), line('بلغ 15%', 30, '15%'), line('زاد 15% ثم 15%', 50)]);
    const cell = 'رقم +966 50 123';
    expect(find(cell)).toEqual(at(cell, '+966 50 123'));
    // Seen the other way more often than this.
    expect(find('15%')).toEqual([]);
    // A cell that is one line has what that line has, whatever the others say.
    const cells = numbersOf([line('بلغ 15-3', 10, '15-3'), line('زاد 15-3', 30), line('ثم 15-3', 50)]);
    expect([cells(' بلغ 15-3'), cells('زاد 15-3'), cells('قد 15-3')]).toEqual([[[5, 9]], [], []]);
    expect(numbersOf([line('يوم 4-05', 10, '4-05')])('يوم 14-05')).toEqual([]);
  });

  it('are runs of their own from the left in Word, kept text and kept layout', () => {
    const paragraphs = paragraphsOf([line(DATE, 100, '14-05-2026')], []);
    const text = wordRuns(part(buildDocx([{ number: 1, text: DATE, paragraphs, tables: [TABLE] }]), 'word/document.xml'));
    const layout = wordRuns(part(buildLayoutDocx([slide([DATE], [at(DATE, '14-05-2026')])]), 'word/document.xml'));
    for (const runs of [text, layout]) {
      expect(runs).toContainEqual(['>14-05-2026', false]);
      expect(runs).toContainEqual(['يبدأ العقد في ', true]);
      expect(runs).toContainEqual(['>+966 50 123', false]);
    }
  });

  it('of a line that begins with them are seen by the line before', () => {
    const lines = ['تاريخ العقد', '14-05-2026'];
    const xml = part(buildLayoutDocx([slide(lines, [[], [[0, 10]]])]), 'word/document.xml');
    expect(wordRuns(xml)).toContainEqual(['>14-05-2026', false]);
    expect(part(buildPptx([slide(lines, [[], [[0, 10]]])]), 'ppt/slides/slide1.xml')).toContain('>>14-05-2026<');
  });

  it('are signed in PowerPoint, web pages and Markdown, and left alone in plain text', () => {
    const page = { number: 1, text: DATE, paragraphs: paragraphsOf([line(DATE, 100, '14-05-2026')], []), tables: [TABLE] };
    const options = { title: 'عقد', pageLabel: () => 'صفحة' };
    const files = [part(buildPptx([slide([DATE], [at(DATE, '14-05-2026')])]), 'ppt/slides/slide1.xml'), shown(buildHtml([page], options)), shown(buildMarkdown([page], options)).replace(/\\/g, '')];
    for (const file of files) {
      expect(file).toContain('في >14-05-2026 وينتهي');
      expect(file).toContain('جوال >+966 50 123');
    }
    expect(buildText([page])).not.toMatch(/[\u200E\u200F]/);
  });

  it('are signed in an Excel cell that holds words, not in one of their own', () => {
    const cell = (text: string) => ({ value: { kind: 'text' as const, text } });
    const sheet: Sheet = { name: '1', rtl: true, widths: [], rows: [[cell('جوال 050 123'), cell('050 123'), null]] };
    signSheets([sheet], numbersOf([line('جوال 050 123', 10, '050 123')]));
    expect(sheet.rows[0]!.map((c) => c && shown(c.value.text))).toEqual(['جوال >050 123', '050 123', null]);
  });
});
