import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { TextLineData } from '../core/types';
import { buildDocx } from './docx';
import { buildLayoutDocx, wordFamily } from './docxLayout';
import { PRESENTATION, SPREADSHEET, WORDPROCESSING, validate } from './ooxml.testing';
import type { ExportParagraph } from './paragraphs';
import { trimLine } from './paragraphs';
import { buildPptx } from './pptx';
import type { Slide, SlideText } from './pptx';
import { cellBoxes, cellPlace, linkedPieces, outsideTables, pageBlocks, pageTables } from './structure';
import type { ExportTable, LayoutTable } from './structure';
import { compactTable, linkSheets, tableSheets } from './tables';
import type { TableItem } from './tables';
import { buildHtml, buildMarkdown, buildText, cleanText } from './text';
import type { ExportPage } from './text';
import { buildXlsx } from './xlsx';

const line = (text: string, y: number, extra: Partial<TextLineData> = {}): TextLineData =>
  ({ text, x: 100, y, width: 200, height: 12, direction: 'rtl', ...extra }) as TextLineData;

const para = (text: string, y: number, extra: Partial<ExportParagraph> = {}): ExportParagraph => ({
  text,
  direction: 'rtl',
  alignment: 'start',
  fontSize: 12,
  lines: [line(text, y)],
  ...extra,
});

const cell = (text: string, rows = 1, columns = 1) => ({ text, rows, columns });

/** A right-to-left timetable as the core places it: two columns, three rows, the first drawn right. */
const TIMETABLE: ExportTable = {
  direction: 'rtl',
  ruled: true,
  left: 100,
  top: 200,
  widths: [120, 80],
  heights: [20, 20, 20],
  rows: [
    [cell('اليوم'), cell('المادة')],
    [cell('الأحد'), { ...cell('رياضيات'), links: [{ from: 0, to: 7, uri: 'https://example.org/math' }] }],
    [cell('الاثنين'), cell('علوم')],
  ],
};

const LINKED = 'زوروا موقعنا للمزيد';
const PAGE: ExportPage = {
  number: 1,
  text: '',
  paragraphs: [
    para('جدول الحصص', 150),
    para(LINKED, 300, { links: [{ from: 6, to: 12, uri: 'https://zood.sa/' }] }),
  ],
  tables: [TIMETABLE],
};
const options = { title: 'الجدول', pageLabel: (page: number) => `Page ${page}` };

describe('links and tables in text, Markdown and HTML', () => {
  it('puts each table between the paragraphs it was drawn between', () => {
    expect(pageBlocks(PAGE.paragraphs, PAGE.tables!).map((b) => b.kind)).toEqual(['paragraph', 'table', 'paragraph']);
  });

  it('writes a table as rows of tab-parted cells in plain text', () => {
    const text = buildText([PAGE]);
    expect(text).toContain('اليوم\tالمادة\nالأحد\tرياضيات\nالاثنين\tعلوم');
    expect(text.indexOf('جدول الحصص')).toBeLessThan(text.indexOf('اليوم'));
    expect(text.indexOf('علوم')).toBeLessThan(text.indexOf(LINKED));
  });

  it('writes Markdown pipe tables and links', () => {
    const md = buildMarkdown([PAGE], options);
    expect(md).toContain('| اليوم | المادة |\n| --- | --- |\n| الأحد | [رياضيات](https://example.org/math) |');
    expect(md).toContain('زوروا [موقعنا](https://zood.sa/) للمزيد');
  });

  it('writes an HTML table in its direction and links as links', () => {
    const html = buildHtml([PAGE], options);
    expect(html).toContain('<table dir="rtl">');
    expect(html).toContain('<tr><th>اليوم</th><th>المادة</th></tr>');
    expect(html).toContain('<td><a href="https://example.org/math">رياضيات</a></td>');
    expect(html).toContain('زوروا <a href="https://zood.sa/">موقعنا</a> للمزيد');
  });

  it('merges cells in HTML', () => {
    const merged: ExportTable = { ...TIMETABLE, rows: [[cell('عنوان', 1, 2), null], ...TIMETABLE.rows.slice(1)] };
    expect(buildHtml([{ ...PAGE, tables: [merged] }], options)).toContain('<th colspan="2">عنوان</th>');
  });
});

describe('Word, text kept', () => {
  const parts = unzipSync(buildDocx([PAGE]));
  const xml = strFromU8(parts['word/document.xml']!);

  it('writes a real right-to-left table, and every part as Word wants it', () => {
    for (const [name, data] of Object.entries(parts)) {
      if (/\.(xml|rels)$/.test(name)) expect(validate(strFromU8(data), WORDPROCESSING), name).toEqual([]);
    }
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(xml).toContain('<w:bidiVisual/>');
    expect(xml.match(/<w:tr>/g)).toHaveLength(3);
  });

  it('links text in paragraphs and cells to their addresses', () => {
    const rels = strFromU8(parts['word/_rels/document.xml.rels']!);
    expect(rels).toContain('Target="https://zood.sa/" TargetMode="External"');
    expect(rels).toContain('Target="https://example.org/math" TargetMode="External"');
    expect(xml.match(/<w:hyperlink r:id="/g)).toHaveLength(2);
    expect(strFromU8(parts['word/styles.xml']!)).toContain('w:styleId="Hyperlink"');
  });

  it('merges cells across and down', () => {
    const merged: ExportTable = { ...TIMETABLE, rows: [[cell('عنوان', 1, 2), null], [cell('يومان', 2, 1), cell('أ')], [null, cell('ب')]] };
    const out = strFromU8(unzipSync(buildDocx([{ ...PAGE, tables: [merged] }]))['word/document.xml']!);
    expect(out).toContain('<w:gridSpan w:val="2"/>');
    expect(out).toContain('<w:vMerge w:val="restart"/>');
    expect(out).toContain('<w:vMerge/>');
  });
});

const slideText = (extra: Partial<SlideText> = {}): SlideText => ({
  x: 100,
  y: 300,
  width: 200,
  height: 14,
  lines: [LINKED],
  direction: 'rtl',
  alignment: 'start',
  size: 12,
  pitch: null,
  color: '000000',
  links: [[{ from: 6, to: 12, uri: 'https://zood.sa/' }]],
  ...extra,
});

describe('Word with the layout kept: tables and links', () => {
  const table: LayoutTable = {
    ...TIMETABLE,
    size: 11,
    margin: 4,
    looks: TIMETABLE.rows.map((row) => row.map(() => ({ color: '1a4f8b', place: { align: 'start', valign: 'center', inset: 4 } }))),
  };
  const slides: Slide[] = [{ width: 595, height: 842, picture: null, texts: [slideText()], hiddenText: false, tables: [table] }];
  const parts = unzipSync(buildLayoutDocx(slides));
  const xml = strFromU8(parts['word/document.xml']!);

  it('sets the table where it was, as an editable table, its colours kept', () => {
    for (const [name, data] of Object.entries(parts)) {
      if (/\.(xml|rels)$/.test(name)) expect(validate(strFromU8(data), WORDPROCESSING), name).toEqual([]);
    }
    expect(xml).toContain('<w:tblpPr');
    expect(xml).toContain('<w:bidiVisual/>');
    expect(xml).toContain('رياضيات');
    expect(xml).toContain('<w:color w:val="1A4F8B"/>');
  });

  it('links the linked words of text boxes and cells', () => {
    const rels = strFromU8(parts['word/_rels/document.xml.rels']!);
    expect(rels).toContain('Target="https://zood.sa/"');
    expect(rels).toContain('Target="https://example.org/math"');
  });
});

describe('PowerPoint links', () => {
  const parts = unzipSync(buildPptx([{ width: 595, height: 842, picture: null, texts: [slideText()], hiddenText: false }]));

  it('makes linked words clickable, each slide with its own relationships', () => {
    for (const [name, data] of Object.entries(parts)) {
      if (/\.(xml|rels)$/.test(name)) expect(validate(strFromU8(data), PRESENTATION), name).toEqual([]);
    }
    const slide = strFromU8(parts['ppt/slides/slide1.xml']!);
    expect(slide).toMatch(/<a:hlinkClick r:id="rId\w+"\/>/);
    expect(slide).toContain('>موقعنا<');
    expect(strFromU8(parts['ppt/slides/_rels/slide1.xml.rels']!)).toContain('Target="https://zood.sa/" TargetMode="External"');
  });
});

describe('Excel links', () => {
  const item: TableItem = { kind: 'table', ruled: true, direction: 'ltr', widths: [80, 80], rows: [[cell('Site'), cell('Visit zood.sa today')]] };
  const sheets = tableSheets([[item]], (k) => `Table ${k}`);
  linkSheets(sheets, [{ text: 'zood.sa', uri: 'https://zood.sa/' }]);
  const parts = unzipSync(buildXlsx(sheets));

  it('links the cell that holds a link, in its own blue', () => {
    for (const [name, data] of Object.entries(parts)) {
      if (/\.(xml|rels)$/.test(name)) expect(validate(strFromU8(data), SPREADSHEET), name).toEqual([]);
    }
    const sheet = strFromU8(parts['xl/worksheets/sheet1.xml']!);
    expect(sheet).toMatch(/<hyperlink ref="B1" r:id="rId\w+"\/>/);
    expect(strFromU8(parts['xl/worksheets/_rels/sheet1.xml.rels']!)).toContain('Target="https://zood.sa/" TargetMode="External"');
    expect(strFromU8(parts['xl/styles.xml']!)).toContain('<u/>');
  });
});

describe('tables from the core', () => {
  it('drops the columns and rows nothing starts in, the table keeping its size', () => {
    const compact = compactTable({
      kind: 'table',
      ruled: true,
      direction: 'ltr',
      widths: [5, 100, 100],
      heights: [20, 3, 20],
      rows: [
        [null, cell('a'), cell('b')],
        [null, null, null],
        [null, cell('c', 1, 2), null],
      ],
    });
    expect(compact.widths).toEqual([105, 100]);
    expect(compact.heights).toEqual([23, 20]);
    expect(compact.rows).toEqual([[cell('a'), cell('b')], [cell('c', 1, 2), null]]);
  });

  it('keeps one-column boxes as paragraphs, and gives tables the links of their lines', () => {
    const lines = [line('اذهب إلى الرابط', 205, { x: 110, width: 60, links: [{ from: 9, to: 15, uri: 'https://zood.sa/' }] })];
    const items = [
      { kind: 'table' as const, ruled: true, direction: 'rtl' as const, left: 100, top: 200, widths: [100, 100], heights: [20], rows: [[cell('أ'), cell('اذهب إلى الرابط')]] },
      { kind: 'table' as const, ruled: true, direction: 'rtl' as const, left: 100, top: 400, widths: [300], heights: [40], rows: [[cell('نص في إطار')]] },
    ];
    const tables = pageTables(items, lines);
    expect(tables).toHaveLength(1);
    // Read right to left, the right cell first.
    expect(tables[0]!.rows[0]!.map((c) => c?.text)).toEqual(['اذهب إلى الرابط', 'أ']);
    expect(tables[0]!.rows[0]![0]!.links).toEqual([{ from: 9, to: 15, uri: 'https://zood.sa/' }]);
    expect(outsideTables([...lines, line('بعد', 500)], tables).map((l) => l.text)).toEqual(['بعد']);
  });

  it('keeps a line inside a table that none of its cells holds, so nothing is lost', () => {
    const table: ExportTable = { direction: 'ltr', ruled: true, left: 0, top: 0, widths: [100, 100], heights: [20, 20], rows: [[{ text: 'Seller', rows: 1, columns: 1 }, { text: 'Buyer', rows: 1, columns: 1 }], [{ text: 'Riyadh', rows: 1, columns: 1 }, null]] };
    const inBox = (text: string, y: number) => line(text, y, { x: 10, width: 40, height: 10 });
    const kept = outsideTables([inBox('Seller Buyer', 5), inBox('Riyadh', 25), inBox('King Fahd Road 1234', 30)], [table]);
    expect(kept.map((l) => l.text)).toEqual(['King Fahd Road 1234']);
  });

  describe('a line that runs through several cells (row H28)', () => {
    const row = (...texts: string[]) => texts.map((text) => cell(text));
    const table: ExportTable = {
      direction: 'rtl', ruled: true, left: 0, top: 0, widths: [100, 100, 100], heights: [40, 20, 20],
      rows: [row('الروابط الخارجية', '[http://a.sa] [اسم]http://a.sa', '[1] اسم'), row('أس', 'a^2', 'a2'), row('#FF0000', '#FFFF33', '')],
    };
    const at = (text: string, y: number, x = 10, width = 280) => line(text, y, { x, width, height: 10 });

    it('is in the table in whatever order the row was read', () => {
      expect(outsideTables([at('[1] [http://a.sa]', 5), at('اسم الخارجية الروابط [اسم]http://a.sa', 20), at('أس a^2 a2', 45)], [table])).toEqual([]);
    });

    it('is written when the row says its words only once and the page twice', () => {
      expect(outsideTables([at('أس a^2 a2', 42), at('a2 أس a^2', 50)], [table]).map((l) => l.text)).toEqual(['a2 أس a^2']);
    });

    it('is not held by the words of another row', () => {
      expect(outsideTables([at('a2 أس', 65)], [table]).map((l) => l.text)).toEqual(['a2 أس']);
    });

    it('is in the table when the page parts its words elsewhere, its letters being the row’s', () => {
      const code: ExportTable = { ...table, heights: [20], rows: [row("noeditsection''", ",'__x' ,'0' )", '=> array')] };
      expect(outsideTables([at(",'__x' ,'0' )noeditsection' => array'", 5)], [code])).toEqual([]);
      // One letter more than the row has, and it is written.
      const more = at(",'__x' ,'0' )noeditsection' => arrays'", 5);
      expect(outsideTables([more], [code])).toEqual([more]);
      // Said once by the row and twice by the page: the second is written.
      const twice = at(",'__x' ,'0' )noeditsection' => array'", 8);
      expect(outsideTables([at(",'__x' ,'0' )noeditsection' => array'", 5), twice], [code])).toEqual([twice]);
    });

    it('is in the table when its row is thinner than its text', () => {
      const thin: ExportTable = { ...table, heights: [22, 0.6], rows: [row('وظائف', 'lim', 'sup'), row('التحليل', 'log', 'ln')] };
      expect(outsideTables([line('ln التحليل log', 13, { x: 10, width: 280, height: 13 })], [thin])).toEqual([]);
      // Its words hang out of the table's foot, and what is not the row's is still written.
      const under = { x: 10, width: 280, height: 13 };
      expect(outsideTables([line('ln التحليل log', 18, under)], [thin])).toEqual([]);
      expect(outsideTables([line('ln التحليل', 24, under), line('ln exp', 18, under)], [thin]).map((l) => l.text)).toEqual(['ln التحليل', 'ln exp']);
    });

    it('is not a label beside the table that says what a cell level with it says (a chart’s axis)', () => {
      const bars: ExportTable = { ...table, left: 60, heights: [20, 20, 0.6], rows: [row('12', '-60', ''), row('', '', '7'), row('-60', '', '80')] };
      const label = (text: string, y: number) => line(text, y, { x: 30, width: 15, height: 10 });
      const axis = [label('-60', 5), label('7', 25), label('80', 36)];
      expect(outsideTables(axis, [bars])).toEqual(axis);
    });

    it('leaves the text beside a table its own words, and the table its row (row H30)', () => {
      const side: ExportTable = { ...table, left: 200, widths: [60, 60], heights: [20, 20], rows: [row('Total', '500'), row('Paid', '200')] };
      const part = (text: string, x: number, width: number, y = 5) => line(text, y, { x, width, height: 10 });
      const cut = [part('Total 500', 20, 60), part('Total', 205, 30), part('500', 265, 20), part('and then what had come', 20, 170, 25), part('Paid', 205, 30, 25), part('200', 265, 20, 25)];
      expect(outsideTables([part('Total 500 Total 500', 20, 265), part('and then what had come Paid 200', 20, 265, 25)], [side], cut)).toEqual([cut[0], cut[3]]);
      // What cannot be cut stays as it is.
      const whole = part('Total 500 Total 500', 20, 265);
      expect(outsideTables([whole], [side], cut.slice(1))).toEqual([whole]);
    });

    it('leaves the table its row when the text beside it stands lower (row H33)', () => {
      const side: ExportTable = { ...table, left: 285, widths: [80, 80], heights: [22.5], rows: [row('Owed', '300')], direction: 'ltr' };
      const part = (text: string, x: number, y: number, width: number, height: number) => line(text, y, { x, width, height });
      // Read as one line, in the box of the taller words: the lower ones' middle is past its edge.
      const whole = part('and the rest is due in March. Owed 300', 45, 5, 350, 14.4);
      for (const lower of [9, 10.5]) {
        const cut = [part('and the rest is due in March.', 45, 5 + lower, 129, 10.8), part('Owed', 292, 5, 34, 14.4), part('300', 372, 5, 23, 14.4), part('the next line', 45, 30, 60, 10.8)];
        expect(outsideTables([whole], [side], cut)).toEqual([cut[0]]);
      }
    });

    it('is the row’s when the row above it ends where it stands, and says more (row H33)', () => {
      const thin: ExportTable = { ...table, heights: [22, 0.6], rows: [row('الجبر', '\\sin', ''), row('ل', 'التحل', '\\log')] };
      // The box of the line is as thin as its row; its words are parted elsewhere than the cells'.
      expect(outsideTables([line('التحلل \\log', 22, { x: 10, width: 280, height: 0.6 })], [thin])).toEqual([]);
    });

    it('is in the table where a cell’s words run out over its edge (row H33)', () => {
      const wide = { ...cell('a \\quad b'), box: [90, 5, 43, 10] as [number, number, number, number] };
      const low = { ...cell('last ),'), box: [5, 24, 50, 30] as [number, number, number, number] };
      const over: ExportTable = { ...table, direction: 'ltr', widths: [80, 20], heights: [20, 20], rows: [[cell('cadratin'), wide], [low, cell('')]] };
      const whole = line('cadratin a \\quad b', 5, { x: 5, width: 128, height: 10 });
      const cut = [line('cadratin', 5, { x: 5, width: 40, height: 10 }), line('a \\quad b', 5, { x: 90, width: 43, height: 10 })];
      const foot = line('),', 44, { x: 5, width: 15, height: 10 });
      expect(outsideTables([whole, foot], [over], [...cut, foot])).toEqual([]);
      // Nor is a word the core gave to a cell from beside the table, once.
      const beside: ExportTable = { ...over, left: 102, rows: [[{ ...cell('),'), box: [56, 5, 18, 10] }, cell('exif')], [cell(''), cell('')]] };
      const mark = line('),', 5, { x: 56, width: 18, height: 10 });
      expect(outsideTables([mark], [beside], [mark])).toEqual([]);
      expect(outsideTables([mark, mark], [beside], [mark])).toEqual([mark]);
      // What stands there and is not the cell's is still written.
      const other = line('a \\quad c', 5, { x: 90, width: 43, height: 10 });
      expect(outsideTables([other], [over], [other])).toEqual([other]);
    });

    it('gives only what no cell holds, where it can be cut', () => {
      const whole = at('#FF0000 #FFFF33 #FFFFFF', 65);
      const cut = [at('#FF0000', 65, 10, 60), at('#FFFF33', 65, 110, 60), at('#FFFFFF', 65, 210, 60), at('#FFFFFF', 300, 210, 60)];
      expect(outsideTables([whole], [table], cut)).toEqual([cut[2]]);
      // Pieces that do not say all of it are no use: the line stays whole.
      expect(outsideTables([whole], [table], cut.slice(0, 2))).toEqual([whole]);
      expect(outsideTables([whole], [table])).toEqual([whole]);
    });
  });

  it("knows each cell's box, merges and right to left included, and how its text sits", () => {
    const boxes = cellBoxes({ ...TIMETABLE, rows: [[cell('x', 1, 2), null], ...TIMETABLE.rows.slice(1)] });
    expect(boxes[0]![0]).toEqual({ x: 100, y: 200, width: 200, height: 20 });
    // The first cell of a right-to-left row is the rightmost.
    expect(boxes[1]![0]).toEqual({ x: 220, y: 220, width: 80, height: 20 });
    const box = { x: 0, y: 0, width: 100, height: 20 };
    expect(cellPlace(box, [{ x: 70, y: 4, width: 26, height: 12, direction: 'rtl' }]).align).toBe('start');
    expect(cellPlace(box, [{ x: 30, y: 4, width: 40, height: 12, direction: 'rtl' }]).align).toBe('center');
    expect(cellPlace(box, [{ x: 4, y: 4, width: 26, height: 12, direction: 'ltr' }])).toEqual({ align: 'start', valign: 'center', inset: 4 });
  });
});

describe('what the text holds', () => {
  it('keeps links in place when a line is trimmed, and cuts text where they start and end', () => {
    const own = trimLine({ text: '  see zood.sa ', links: [{ from: 6, to: 13, uri: 'https://zood.sa/' }] });
    expect(own).toEqual({ text: 'see zood.sa', links: [{ from: 4, to: 11, uri: 'https://zood.sa/' }] });
    expect(linkedPieces(own.text, own.links)).toEqual([{ text: 'see ' }, { text: 'zood.sa', uri: 'https://zood.sa/' }]);
  });

  it('turns symbol-font bullets into bullets', () => {
    expect(cleanText(' أولاً\n ثانياً')).toBe('• أولاً\n▪ ثانياً');
  });

  it('names fonts as installed, not as a file name spells them apart', () => {
    expect(wordFamily('Deja Vu Sans')).toBe('DejaVu Sans');
    expect(wordFamily('Open Symbol')).toBe('OpenSymbol');
    expect(wordFamily('Noto Naskh Arabic')).toBe('Noto Naskh Arabic');
  });
});
