import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { blockText } from './blocks';
import type { Block, FrameBlock, TableBlock, TextBlock } from './blocks';
import { readDocx } from './docx';
import { documentFaces } from './faces';
import { readPptx } from './pptx';

/**
 * Fonts and tables of the made-up files of `tests/fixtures/convert-quality`
 * (its `make_fixtures.py` says what each holds), as the readers hand them to
 * the core. Before these, a presentation's fonts were not read at all (every
 * slide came out in the book face), a Word table lost its header's white
 * text, its cells merged down the rows and the table inside a cell.
 */
const fixture = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../../tests/fixtures/convert-quality/${name}`, import.meta.url))));

const inside = (blocks: readonly Block[]): Block[] => blocks.flatMap((b) => (b.type === 'frame' ? (b as FrameBlock).blocks : [b]));
const texts = (blocks: readonly Block[]) => inside(blocks).filter((b): b is TextBlock => b.type === 'text');
const find = (blocks: readonly Block[], text: string) => texts(blocks).find((b) => blockText(b).includes(text));
const tables = (blocks: readonly Block[]) => inside(blocks).filter((b): b is TableBlock => b.type === 'table');

describe('a presentation’s fonts', () => {
  const deck = readPptx(fixture('deck-fonts.pptx'));

  it('sets a title in the theme’s heading face and the body in its body face', () => {
    expect(find(deck.blocks, 'Quarterly Review')!.font).toBe('Georgia');
    expect(find(deck.blocks, 'Revenue grew in every region')!.font).toBe('Verdana');
    expect(find(deck.blocks, 'Second level, bold and italic')!.font).toBe('Verdana');
  });

  it('sets Arabic in the theme’s complex-script faces, not its Latin ones', () => {
    expect(find(deck.blocks, 'مراجعة الربع الثالث')!.font).toBe('Traditional Arabic');
    expect(find(deck.blocks, 'ارتفعت الإيرادات في كل المناطق')!.font).toBe('Tahoma');
  });

  it('keeps the faces a run names: Latin by `latin`, Arabic by `cs`', () => {
    expect(find(deck.blocks, 'Times heading at thirty-two')).toMatchObject({ font: 'Times New Roman', size: 32 });
    expect(find(deck.blocks, 'Courier body at eighteen')).toMatchObject({ font: 'Courier New', size: 18 });
    // Its runs name Arial for Latin letters and Sakkal Majalla for Arabic ones: the letters are Arabic.
    expect(find(deck.blocks, 'عنوان بخط سكّال مجلّة')).toMatchObject({ font: 'Sakkal Majalla', size: 30, dir: 'rtl' });
    expect(find(deck.blocks, 'فقرة عربية بخط تاهوما')).toMatchObject({ font: 'Tahoma', size: 20, dir: 'rtl' });
  });

  it('keeps weight, slant and colour', () => {
    const heading = find(deck.blocks, 'Times heading at thirty-two')!;
    expect(heading.runs![0]).toMatchObject({ bold: true, color: '#c0392b' });
    const body = find(deck.blocks, 'Courier body at eighteen')!;
    expect(body.runs!.find((r) => r.text === 'with italic words')).toMatchObject({ italic: true, color: '#1f4e79' });
    expect(body.runs!.find((r) => r.text.includes('and bold ones'))?.bold).toBe(true);
    expect(find(deck.blocks, 'Second level, bold and italic')!.runs![0]).toMatchObject({ bold: true, italic: true });
  });

  it('reads a slide’s tables with their faces, header and direction', () => {
    const [english, arabic] = tables(deck.blocks);
    expect(english!.rows.map((row) => row.map((c) => c.text))).toEqual([
      ['Branch', 'Staff', 'Sales (SR)'],
      ['Riyadh', '42', '1,250,000.50'],
      ['Jeddah', '31', '980,400.00'],
      ['Dammam', '18', '455,120.75'],
    ]);
    expect(english).toMatchObject({ headerRows: 1, size: 14, font: 'Arial' });
    // 2.4, 1.2 and 2.4 inches.
    expect(english!.widths!.map((w) => Math.round(w))).toEqual([173, 86, 173]);
    // PowerPoint's own table style: a header in the theme's accent with white bold text, banded rows.
    expect(english!.rows[0]![0]).toMatchObject({ bold: true, color: '#ffffff', fill: '#4f81bd', font: 'Arial' });
    expect(english!.rows[1]![0]!.fill).not.toBe(english!.rows[2]![0]!.fill);
    expect(arabic).toMatchObject({ dir: 'rtl', headerRows: 1 });
    expect(arabic!.rows[1]![0]).toMatchObject({ text: 'الرياض', dir: 'rtl', font: 'Arial' });
  });

  it('stands in a face of the same kind for each family, by the letters to set', async () => {
    const named = (name: string) => ({ name, bytes: new ArrayBuffer(4) });
    const faces = await documentFaces({ fonts: async () => ['Amiri', 'Cairo', 'Inter'].map(named) }, deck.blocks, [], []);
    const face = (text: string) => faces.fonts[find(faces.blocks, text)!.face!]!.name;
    // A book face for a book face, in Latin and in Arabic.
    expect(face('Quarterly Review')).toBe('Amiri');
    expect(face('Times heading at thirty-two')).toBe('Amiri');
    expect(face('عنوان بخط سكّال مجلّة')).toBe('Amiri');
    expect(face('مراجعة الربع الثالث')).toBe('Amiri');
    // A sans for a sans: Inter for Latin letters, Cairo where there is Arabic.
    expect(face('Revenue grew in every region')).toBe('Inter');
    expect(face('فقرة عربية بخط تاهوما')).toBe('Cairo');
    expect(face('ارتفعت الإيرادات في كل المناطق')).toBe('Cairo');
    const [english, arabic] = tables(faces.blocks);
    expect(faces.fonts[english!.face!]!.name).toBe('Inter');
    // One face through an Arabic table: its numbers are not set in another.
    expect(new Set(arabic!.rows.flat().map((c) => faces.fonts[c.face!]!.name))).toEqual(new Set(['Cairo']));
  });
});

describe('a Word document’s tables', () => {
  const doc = readDocx(fixture('doc-tables.docx'));
  const [merged, rtl, nested, long] = tables(doc.blocks);

  it('keeps the header’s white text on its shading, and repeats it', () => {
    expect(merged!.headerRows).toBe(1);
    expect(merged!.rows[0]!.map((c) => c.text)).toEqual(['Region', 'Branch', 'Staff', 'Sales (SR)']);
    for (const cell of merged!.rows[0]!) expect(cell).toMatchObject({ bold: true, color: '#ffffff', fill: '#1f4e79' });
  });

  it('keeps a cell merged down two rows as one cell, and one merged across three columns', () => {
    expect(merged!.rows[1]![0]).toMatchObject({ text: 'Central' });
    expect(merged!.rows[2]![0]).toMatchObject({ text: '', mergeUp: true });
    expect(merged!.rows[3]![0]!.mergeUp).toBeUndefined();
    expect(merged!.rows[4]![0]).toMatchObject({ text: 'Total', span: 3, bold: true, fill: '#ddebf7' });
    expect(merged!.rows[4]![1]).toMatchObject({ text: '2,541,300.50' });
    expect(merged!.widths).toHaveLength(4);
  });

  it('keeps a right-to-left table right to left', () => {
    expect(rtl).toMatchObject({ dir: 'rtl' });
    expect(rtl!.rows[0]!.map((c) => c.text)).toEqual(['الفرع', 'الموظفون', 'المبيعات']);
    expect(rtl!.rows[1]![2]!.text).toBe('1,250,000.50');
  });

  it('lays a table inside a cell out as rows and columns, the cell beside it one cell down them', () => {
    expect(nested!.rows.map((row) => row.map((c) => c.text))).toEqual([
      ['Outer left cell', 'Inner A1', 'Inner B1'],
      ['', 'Inner A2', 'Inner B2'],
    ]);
    expect(nested!.rows[1]![0]!.mergeUp).toBe(true);
    expect(nested!.widths).toHaveLength(3);
    // The inner table's two columns share the width of the cell they were in.
    expect(nested!.widths![1]! + nested!.widths![2]!).toBeCloseTo(nested!.widths![0]!, 0);
  });

  it('keeps every row of a long table, with its header to repeat on each page', () => {
    expect(long!.rows).toHaveLength(61);
    expect(long!.headerRows).toBe(1);
    expect(long!.rows[60]!.map((c) => c.text)).toEqual(['60', 'Item number 60', '8,235.00']);
  });
});
