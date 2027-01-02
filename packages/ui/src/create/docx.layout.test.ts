import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { blockText } from './blocks';
import type { Block, ColumnsBlock, TableBlock, TextBlock } from './blocks';
import { MAX_BLOCKS, MAX_LETTERS, withinLimits } from './createPdf';
import { LTR_ISOLATE, POP_ISOLATE, isolateLtrRuns, readDocx } from './docx';

/**
 * How a Word page is laid out, as read: tabs and their stops, raised and
 * lowered characters, the text marker, frames and columns. A tab was read as
 * one blank (a contract's two signatures ran together), 10² as 102, and the
 * rest left out without a word (L236, L237, L239, L240). Where it all lands
 * on the page: `warraq-core/tests/word_layout.rs`.
 */
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const SIZE = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>';

interface Extra {
  section?: string;
  styles?: string;
  settings?: string;
}

function word(body: string, { section = '', styles, settings }: Extra = {}) {
  return readDocx(
    zipSync({
      'word/document.xml': strToU8(`<w:document ${NS}><w:body>${body}<w:sectPr>${SIZE}${section}</w:sectPr></w:body></w:document>`),
      ...(styles ? { 'word/styles.xml': strToU8(`<w:styles ${NS}>${styles}</w:styles>`) } : {}),
      ...(settings ? { 'word/settings.xml': strToU8(`<w:settings ${NS}>${settings}</w:settings>`) } : {}),
    }),
  );
}

/** A run; `\t` in its text is a tab. */
const r = (text: string, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${text
    .split('\t')
    .map((t) => (t ? `<w:t xml:space="preserve">${t}</w:t>` : ''))
    .join('<w:tab/>')}</w:r>`;
const p = (content: string, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
const tab = (pos: number, val = 'left', leader = '') => `<w:tab w:val="${val}" w:pos="${pos}"${leader ? ` w:leader="${leader}"` : ''}/>`;
const texts = (blocks: readonly Block[]) => blocks.filter((b): b is TextBlock => b.type === 'text');
const SUPER = '<w:vertAlign w:val="superscript"/>';
const SUB = '<w:vertAlign w:val="subscript"/>';

describe('tabs', () => {
  it('keeps each with the paragraph’s own stops and what fills the way to them', () => {
    const [contents, plain] = texts(word(p(r('Who we are\t3'), `<w:tabs>${tab(9000, 'right', 'dot')}${tab(720)}${tab(4000, 'bar')}</w:tabs>`) + p(r('No tab here'), `<w:tabs>${tab(720)}</w:tabs>`)).blocks);
    expect(contents).toMatchObject({
      text: 'Who we are\t3',
      typed: true,
      tabs: [
        { at: 36, align: 'start' },
        { at: 450, align: 'end', leader: '.' },
      ],
    });
    expect(plain!.typed).toBeUndefined();
    expect(plain!.tabs).toBeUndefined();
  });

  it('puts a paragraph’s stops over its style’s, and takes away those it clears', () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:pPr><w:tabs>${tab(4680, 'center')}${tab(9360, 'right')}</w:tabs></w:pPr></w:style>`;
    const body = p(r('A\tB\tC'), '<w:pStyle w:val="Header"/>') + p(r('A\tB'), `<w:pStyle w:val="Header"/><w:tabs>${tab(4680, 'clear')}${tab(2000, 'decimal', 'hyphen')}</w:tabs>`);
    const [first, second] = texts(word(body, { styles, settings: '<w:defaultTabStop w:val="567"/>' }).blocks);
    expect(first).toMatchObject({ tabEvery: 28.35, tabs: [{ at: 234, align: 'center' }, { at: 468, align: 'end' }] });
    expect(second!.tabs).toEqual([
      { at: 100, align: 'decimal', leader: '-' },
      { at: 468, align: 'end' },
    ]);
  });

  it('sends `w:ptab` to the middle and the end of the line', () => {
    const to = (alignment: string) => `<w:r><w:ptab w:relativeTo="margin" w:alignment="${alignment}" w:leader="none"/></w:r>`;
    const [line] = texts(word(p(`${r('A')}${to('center')}${r('B')}${to('right')}${r('C')}`, `<w:tabs>${tab(720)}</w:tabs>`)).blocks);
    expect(blockText(line!)).toBe('A\tB\tC');
    expect(line!.tabs).toEqual([
      { at: 0.5, part: true, align: 'center' },
      { at: 1, part: true, align: 'end' },
    ]);
  });

  it('keeps the spaces that push words apart, and the first line’s indent', () => {
    const [spaced, hanging, first] = texts(word(p(r('Manager        Accountant')) + p(r('1)\tText'), '<w:ind w:left="720" w:hanging="720"/>') + p(r('Text'), '<w:ind w:firstLine="400"/>')).blocks);
    expect(spaced).toMatchObject({ typed: true, text: 'Manager        Accountant' });
    expect(hanging).toMatchObject({ typed: true, indent: 36, firstIndent: -36 });
    expect(first).toMatchObject({ typed: true, firstIndent: 20 });
  });

  it('keeps them in a table’s cell, whose words still say what it holds', () => {
    const cell = (content: string) => `<w:tc>${content}</w:tc>`;
    const table = word(`<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(p(r('Paid\t7')))}${cell(p(r('10') + r('2', SUPER)))}</w:tr></w:tbl>`).blocks[0] as TableBlock;
    expect(table.rows[0]![0]!.blocks).toMatchObject([{ type: 'text', text: 'Paid\t7', typed: true }]);
    expect(table.rows[0]![1]).toMatchObject({ text: '102', blocks: [{ runs: [{ text: '10' }, { text: '2', script: 'super' }] }] });
  });
});

describe('characters', () => {
  it('keeps what is raised, lowered or under a text marker', () => {
    const styles = `<w:style w:type="character" w:styleId="Mark"><w:name w:val="mark"/><w:rPr>${SUPER}<w:highlight w:val="cyan"/></w:rPr></w:style>`;
    const body = p(
      r('10') + r('2', SUPER) + r(' H') + r('3', SUB) + r('a', '<w:highlight w:val="yellow"/>') + r('b', '<w:shd w:val="clear" w:fill="FFEEDD"/>') +
        r('c', '<w:rStyle w:val="Mark"/>') + r('d', '<w:rStyle w:val="Mark"/><w:vertAlign w:val="baseline"/><w:highlight w:val="none"/>'),
    );
    expect(texts(word(body, { styles }).blocks)[0]!.runs).toEqual([
      { text: '10' },
      { text: '2', script: 'super' },
      { text: ' H' },
      { text: '3', script: 'sub' },
      { text: 'a', highlight: '#ffff00' },
      { text: 'b', highlight: '#ffeedd' },
      { text: 'c', script: 'super', highlight: '#00ffff' },
      { text: 'd' },
    ]);
  });
});

describe('numbers in an Arabic line', () => {
  const shown = (...runs: [string, boolean][]) => {
    const list = runs.map(([text, rtl]) => ({ text, ...(rtl ? { rtl } : {}) }));
    isolateLtrRuns(list);
    return list.map((run) => run.text.replaceAll(LTR_ISOLATE, '[').replaceAll(POP_ISOLATE, ']'));
  };

  it('keeps a number or a word whole when only part of it is set left to right', () => {
    // Shown as 210 and 2OH before.
    expect(shown(['القيمة 10', true], ['2', false])).toEqual(['القيمة [10', '2]']);
    expect(shown(['الماء H', true], ['2', false], ['O', false], [' نقي', true])).toEqual(['الماء [H', '2', 'O]', ' نقي']);
    expect(shown([' و H', false], ['2', false], ['O', true])).toEqual([' و [H', '2', 'O]']);
    expect(shown(['5', false], ['0', true], ['7', false])).toEqual(['[5', '0', '7]']);
  });

  it('takes nothing with it that is a word apart, or Arabic', () => {
    expect(shown(['المساحة 120 م', true], ['2', false])).toEqual(['المساحة 120 م', '[2]']);
    expect(shown(['رقم 10 ', true], ['2', false])).toEqual(['رقم 10 ', '[2]']);
    expect(shown(['القيمة: (', true], ['12', false], ['). ثم', true])).toEqual(['القيمة: (', '[12]', '). ثم']);
    expect(shown(['(27/01/2026 - 27/01/2027)', false])).toEqual(['[(27/01/2026 - 27/01/2027)]']);
  });

  it('never goes over a tab or the end of a line', () => {
    expect(shown(['A', false], ['\t3', false], ['\nB', false])).toEqual(['[A]', '\t[3]', '\n[B]']);
  });
});

describe('frames', () => {
  const side = (name: string, more = '') => `<w:${name} w:val="single" w:sz="12" w:space="4" w:color="CC0000"${more}/>`;
  const box = (...sides: string[]) => `<w:pBdr>${sides.map((s) => side(s)).join('')}</w:pBdr>`;
  const line = { color: '#cc0000', width: 1.5, space: 4 };

  it('goes round a paragraph, on its own sides in Arabic', () => {
    const [one, arabic, none] = texts(
      word(p(r('a'), box('top', 'left')) + p(r('ب'), `${box('bottom', 'left')}<w:bidi/>`) + p(r('c'), '<w:pBdr><w:top w:val="nil"/></w:pBdr>')).blocks,
    );
    expect(one!.border).toEqual({ top: line, start: line });
    expect(arabic!.border).toEqual({ bottom: line, end: line });
    expect(none!.border).toBeUndefined();
  });

  it('is one round paragraphs that follow each other with the same', () => {
    const same = box('top', 'left', 'bottom', 'right');
    const body = p(r('a'), same) + p(r('b'), same) + p(r('c'), same) + p(r('other')) + p(r('d'), box('top', 'bottom', 'between')) + p(r('e'), box('top', 'bottom', 'between'));
    const read = texts(word(body).blocks).map((b) => b.border);
    expect(read).toEqual([
      { top: line, start: line, end: line },
      { start: line, end: line, joined: true },
      { start: line, end: line, bottom: line, joined: true },
      undefined,
      { top: line },
      { top: line, bottom: line, joined: true },
    ]);
  });

  it('goes round the page, from its edge or from its text', () => {
    const sides = `${side('top')}${side('left')}`;
    expect(word(p(r('a')), { section: `<w:pgBorders w:offsetFrom="page" w:display="firstPage">${sides}</w:pgBorders>` }).page!.border).toEqual({ top: line, left: line, on: 'first' });
    expect(word(p(r('a')), { section: `<w:pgBorders>${sides}</w:pgBorders>` }).page!.border).toEqual({ top: { ...line, space: 66.5 }, left: { ...line, space: 66.5 } });
  });

  it('starts a page of its own where only the frame changes', () => {
    const end = (frame: string) => `<w:p><w:pPr><w:sectPr>${SIZE}${frame}</w:sectPr></w:pPr></w:p>`;
    const read = word(p(r('a')) + end(`<w:pgBorders w:offsetFrom="page">${side('top')}</w:pgBorders>`) + p(r('b')));
    expect(read.page!.border).toEqual({ top: line });
    expect(read.blocks.find((b) => b.type === 'page')).not.toHaveProperty('border');
  });
});

describe('columns', () => {
  const end = (inside: string) => `<w:p><w:pPr><w:sectPr>${SIZE}${inside}</w:sectPr></w:pPr></w:p>`;
  const columns = (blocks: readonly Block[]) => blocks.filter((b): b is ColumnsBlock => b.type === 'columns');

  it('are kept with what is in them, and made even where more text comes under them', () => {
    const body =
      p(r('title')) + end('') + p(r('one')) + p(`<w:r><w:br w:type="column"/></w:r>${r('two')}`) + end('<w:type w:val="continuous"/><w:cols w:num="2" w:space="720" w:sep="1"/>') +
      p(r('last'));
    const read = word(body, { section: '<w:type w:val="continuous"/><w:cols w:num="3" w:equalWidth="0"><w:col w:w="2000" w:space="200"/><w:col w:w="4000"/></w:cols><w:bidi/>' });
    const [two, three] = columns(read.blocks);
    expect(two).toMatchObject({ columns: [{ width: 216, gap: 36 }, { width: 216 }], line: true, balance: true });
    expect(two!.rtl).toBeUndefined();
    expect(two!.blocks.map((b) => (b.type === 'text' ? blockText(b) : b.type))).toEqual(['one', 'columnBreak', 'two', '']);
    expect(three).toMatchObject({ columns: [{ width: 100, gap: 10 }, { width: 200 }], rtl: true });
    expect(three!.balance).toBeUndefined();
    expect(read.blocks.some((b) => b.type === 'pageBreak')).toBe(false);
  });

  it('are bounded, and a file cut to its limits keeps the first of what is in them', () => {
    expect(columns(word(p(r('a')), { section: '<w:cols w:num="1e9" w:space="0"/>' }).blocks)[0]!.columns).toHaveLength(45);
    expect(columns(word(p(r('a')), { section: '<w:cols w:num="2" w:space="99999"/>' }).blocks)).toHaveLength(0);
    const read = { pictures: [], picturesLeftOut: 0, truncated: false };
    const many = withinLimits({ ...read, blocks: [{ type: 'columns', columns: [{ width: 1 }, { width: 1 }], blocks: new Array<Block>(MAX_BLOCKS + 5).fill({ type: 'text', text: 'a' }) }] });
    expect(many.truncated).toBe(true);
    expect((many.blocks[0] as ColumnsBlock).blocks).toHaveLength(MAX_BLOCKS);
    const long: Block = { type: 'text', text: 'a'.repeat(MAX_LETTERS - 10) };
    const cut = withinLimits({ ...read, blocks: [long, { type: 'columns', columns: [{ width: 1 }, { width: 1 }], blocks: [long] }] });
    expect(cut.truncated).toBe(true);
    expect(cut.blocks).toEqual([long]);
  });
});

it('puts words that follow a page break in their paragraph after it', () => {
  const kinds = (body: string) => word(body).blocks.map((b) => (b.type === 'text' ? blockText(b) : b.type));
  const br = '<w:r><w:br w:type="page"/></w:r>';
  expect(kinds(p(r('a')) + p(br + r('b')))).toEqual(['a', 'pageBreak', 'b']);
  expect(kinds(p(r('a') + br) + p(r('b')))).toEqual(['a', 'pageBreak', 'b']);
  expect(kinds(p(r('a')) + p(br) + p(r('b')))).toEqual(['a', '', 'pageBreak', 'b']);
});
