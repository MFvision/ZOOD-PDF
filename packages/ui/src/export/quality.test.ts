import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { ParagraphData, TextLineData } from '../core/types';
import { PRESENTATION, validate } from './ooxml.testing';
import { ownType, paragraphsOf } from './paragraphs';
import { buildPptx, slideFamily } from './pptx';
import type { Slide, SlideText } from './pptx';
import type { LayoutTable } from './structure';

/**
 * Fonts and tables from a PDF into PowerPoint and Word. Before these, every
 * slide's text was Arial regular whatever the PDF named, a paragraph took
 * its face and size from the editor's block (a title's 44 points on the
 * bullets under it), and a table was loose text boxes.
 */
const line = (text: string, y: number, more: Partial<TextLineData> = {}): TextLineData => ({ text, x: 50, y, width: 300, height: 14, direction: 'ltr', ...more });

describe('what a paragraph is set in', () => {
  const times = { family: 'Times New Roman', weight: 700, italic: false };
  const arial = { family: 'Arial', weight: 400, italic: false };

  it('is asked of its own lines: the face and size most of its letters have', () => {
    expect(ownType([line('A long line of body text here', 0, { font: arial, size: 11 }), line('bold', 14, { font: times, size: 12 })])).toEqual({ font: arial, size: 11 });
    expect(ownType([line('no font known', 0)])).toEqual({});
  });

  it('does not take the size and face of the heading the editor joined it to', () => {
    // The editor's one block: a 44-point title over 32-point bullets.
    const block: ParagraphData = {
      index: 0, text: 'Quarterly Review Revenue grew in every region', x: 40, y: 0, width: 400, height: 140, direction: 'ltr', alignment: 'start',
      fontSize: 44, lineCount: 2, fontFamily: 'Liberation Serif', fontWeight: 700, fontItalic: false,
    };
    const paragraphs = paragraphsOf(
      [
        line('Quarterly Review', 0, { height: 52, font: { family: 'Liberation Serif', weight: 700, italic: false }, size: 44 }),
        line('Revenue grew in every region', 90, { height: 38, font: { family: 'Liberation Sans', weight: 400, italic: true }, size: 32 }),
      ],
      [block],
    );
    expect(paragraphs.map((p) => [p.fontSize, p.font])).toEqual([
      [44, { family: 'Liberation Serif', weight: 700, italic: false }],
      [32, { family: 'Liberation Sans', weight: 400, italic: true }],
    ]);
  });

  it('falls back on the editor’s paragraph where the lines say nothing', () => {
    const block: ParagraphData = {
      index: 0, text: 'Plain', x: 40, y: 0, width: 400, height: 20, direction: 'ltr', alignment: 'start', fontSize: 12, lineCount: 1, fontFamily: 'Cairo', fontWeight: 600, fontItalic: false,
    };
    expect(paragraphsOf([line('Plain', 2)], [block])[0]).toMatchObject({ fontSize: 12, font: { family: 'Cairo', weight: 600, italic: false } });
  });
});

describe('a slide’s fonts', () => {
  const text = (lines: string[], more: Partial<SlideText>): SlideText => ({
    x: 50, y: 50, width: 400, height: 30, lines, direction: 'ltr', alignment: 'start', size: 18, pitch: null, color: '000000', ...more,
  });
  const slide: Slide = {
    width: 720,
    height: 540,
    picture: null,
    hiddenText: false,
    texts: [
      text(['Times heading'], { font: { family: 'Times New Roman', weight: 700, italic: false }, size: 32, color: 'c0392b' }),
      text(['Slanted body'], { font: { family: 'Courier New', weight: 400, italic: true }, y: 100 }),
      text(['عنوان عربي'], { font: { family: 'Sakkal Majalla', weight: 700, italic: false }, direction: 'rtl', y: 150, size: 30 }),
      text(['No font named'], { y: 200 }),
    ],
  };
  const xml = strFromU8(unzipSync(buildPptx([slide]))['ppt/slides/slide1.xml']!);
  const run = (words: string) => new RegExp(`<a:rPr ([^>]*)>(?:(?!</a:rPr>).)*</a:rPr><a:t>${words}</a:t>`).exec(xml)!;

  it('names the PDF’s own family for Latin and for Arabic letters, so PowerPoint sets it when installed', () => {
    expect(run('Times heading')[0]).toContain('<a:latin typeface="Times New Roman"/><a:cs typeface="Times New Roman"/>');
    expect(run('Slanted body')[0]).toContain('<a:latin typeface="Courier New"/>');
    expect(run('عنوان عربي')[0]).toContain('<a:cs typeface="Sakkal Majalla"/>');
    // Arial only where the file names nothing.
    expect(run('No font named')[0]).toContain('<a:latin typeface="Arial"/><a:cs typeface="Arial"/>');
    expect(slideFamily({ family: 'Deja Vu Sans', weight: 400, italic: false })).toBe('DejaVu Sans');
  });

  it('keeps size, weight, slant, colour and direction on each run', () => {
    expect(run('Times heading')[1]).toMatch(/sz="3200" b="1"/);
    expect(run('Times heading')[0]).toContain('<a:srgbClr val="C0392B"/>');
    expect(run('Slanted body')[1]).toMatch(/sz="1800" i="1"/);
    expect(run('Slanted body')[1]).not.toContain('b="1"');
    expect(run('عنوان عربي')[1]).toMatch(/lang="ar-SA" sz="3000" b="1"/);
    expect(run('No font named')[1]).not.toMatch(/ [bi]="1"/);
    expect(xml).toMatch(/<a:pPr algn="r" rtl="1">/);
  });

  it('is still in the order PresentationML sets', () => {
    expect(validate(xml, PRESENTATION)).toEqual([]);
  });
});

describe('a slide’s tables', () => {
  const place = { align: 'start', valign: 'center', inset: 2 } as const;
  const cell = (text: string, rows = 1, columns = 1) => ({ text, rows, columns });
  const look = (more: object = {}) => ({ color: '000000', place, ...more });
  const bold = { family: 'Arial', weight: 700, italic: false };
  const table: LayoutTable = {
    direction: 'ltr',
    ruled: true,
    left: 60,
    top: 100,
    widths: [100, 80, 120],
    heights: [20, 18, 18, 18],
    rows: [
      [cell('Region'), cell('Staff'), cell('Sales')],
      [cell('Central', 2), cell('42'), cell('1,250,000.50')],
      [null, cell('12'), cell('310,900.00')],
      [cell('Total', 1, 2), null, cell('1,560,900.50')],
    ],
    size: 11,
    font: { family: 'Arial', weight: 400, italic: false },
    looks: [
      [look({ color: 'ffffff', font: bold }), look({ color: 'ffffff', font: bold }), look({ color: 'ffffff', font: bold })],
      [look(), look(), look({ place: { ...place, align: 'end' } })],
      [null, look(), look()],
      [look({ font: bold }), null, look()],
    ],
    margin: 2,
  };
  const build = (slide: Partial<Slide>) =>
    strFromU8(unzipSync(buildPptx([{ width: 720, height: 540, picture: null, hiddenText: false, texts: [], tables: [table], ...slide }]))['ppt/slides/slide1.xml']!);
  const xml = build({});

  it('are real tables: rows, columns and their widths, where they were', () => {
    expect(xml.match(/<a:tbl>/g)).toHaveLength(1);
    expect(xml.match(/<a:tr /g)).toHaveLength(4);
    // 100, 80 and 120 points.
    expect(xml).toContain('<a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1016000"/><a:gridCol w="1524000"/></a:tblGrid>');
    expect(xml).toContain('<p:xfrm><a:off x="762000" y="1270000"/><a:ext cx="3810000" cy="939800"/></p:xfrm>');
    expect(xml).toContain('<a:tr h="254000">');
    // Every row has a cell for each column, merged or not.
    for (const row of xml.match(/<a:tr .*?<\/a:tr>/g)!) expect(row.match(/<a:tc[ >]/g)).toHaveLength(3);
  });

  it('keep cells merged down the rows and across the columns', () => {
    expect(xml).toMatch(/<a:tc rowSpan="2"><a:txBody>(?:(?!<\/a:tc>).)*<a:t>Central<\/a:t>/);
    expect(xml).toMatch(/<a:tc vMerge="1"><a:txBody><a:bodyPr\/><a:lstStyle\/><a:p\/>/);
    expect(xml).toMatch(/<a:tc gridSpan="2"><a:txBody>(?:(?!<\/a:tc>).)*<a:t>Total<\/a:t>(?:(?!<\/a:tc>).)*<\/a:tc><a:tc hMerge="1">/);
  });

  it('keep each cell’s face, weight, colour and side', () => {
    expect(xml).toMatch(/<a:rPr lang="en-US" sz="1100" b="1" dirty="0"><a:solidFill><a:srgbClr val="FFFFFF"\/><\/a:solidFill><a:latin typeface="Arial"\/><a:cs typeface="Arial"\/><\/a:rPr><a:t>Region<\/a:t>/);
    expect(xml).toMatch(/<a:rPr lang="en-US" sz="1100" dirty="0">(?:(?!<\/a:rPr>).)*<\/a:rPr><a:t>42<\/a:t>/);
    expect(xml).toMatch(/<a:pPr algn="r" rtl="0"\/><a:r>(?:(?!<\/a:r>).)*<a:t>1,250,000.50<\/a:t>/);
  });

  it('draw their own rules with the text alone, and none over the page’s picture, which has them', () => {
    expect(xml).toContain('<a:lnL w="6350"><a:solidFill>');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const over = build({ picture: png });
    expect(over).toContain('<a:lnL w="0"><a:noFill/></a:lnL>');
    expect(over).not.toContain('<a:lnL w="6350">');
  });

  it('put a right-to-left table’s first column on the right', () => {
    const rtl = strFromU8(
      unzipSync(
        buildPptx([
          {
            width: 720, height: 540, picture: null, hiddenText: false, texts: [],
            tables: [{ ...table, direction: 'rtl', widths: [120, 80], heights: [20], rows: [[cell('الفرع'), cell('42')]], looks: [[look(), look()]] }],
          },
        ]),
      )['ppt/slides/slide1.xml']!,
    );
    expect(rtl).toContain('<a:tblPr rtl="1"/>');
    // Drawn left to right the columns are 120 then 80 points; in reading order the first is the right one.
    expect(rtl).toContain('<a:tblGrid><a:gridCol w="1016000"/><a:gridCol w="1524000"/></a:tblGrid>');
    expect(rtl).toMatch(/<a:pPr algn="r" rtl="1"\/>(?:(?!<\/a:tc>).)*<a:t>الفرع<\/a:t>/);
  });

  it('are in the order PresentationML sets', () => {
    expect(validate(xml, PRESENTATION)).toEqual([]);
  });
});
