import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { FrameBlock, TableBlock } from './blocks';
import { readPptx } from './pptx';

/**
 * A slide's table in one of PowerPoint's styles (row H7). The table itself
 * says only which style and which of its parts are on; the colours are in
 * `ppt/tableStyles.xml`, where PowerPoint keeps the styles a file uses.
 */
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const ORANGE = '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}';

const fill = (color: string) => `<a:fill><a:solidFill>${color}</a:solidFill></a:fill>`;
const scheme = (name: string, tint?: number) => `<a:schemeClr val="${name}">${tint ? `<a:tint val="${tint}"/>` : ''}</a:schemeClr>`;
const part = (name: string, text: string, ground: string) => `<a:${name}>${text}<a:tcStyle><a:tcBdr/>${ground}</a:tcStyle></a:${name}>`;
const words = (color: string, bold = false) => `<a:tcTxStyle${bold ? ' b="on"' : ''}><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef>${scheme(color)}</a:tcTxStyle>`;
const styles = (id: string, parts: string) => `<a:tblStyleLst xmlns:a="${A}" def="${id}"><a:tblStyle styleId="{OTHER}" styleName="Other">${part('wholeTbl', words('lt1'), fill(scheme('dk1')))}</a:tblStyle><a:tblStyle styleId="${id}" styleName="Used">${parts}</a:tblStyle></a:tblStyleLst>`;

function table(id: string, flags: string, list?: string, rows = 4, cell = '', cellProps = '', runs = '<a:r><a:rPr lang="en-US"/><a:t>x</a:t></a:r>'): TableBlock {
  const row = `<a:tr h="370840">${'<a:tc><a:txBody><a:bodyPr/><a:p>RUNS</a:p></a:txBody><a:tcPr PROPS>CELL</a:tcPr></a:tc>'.replace('RUNS', runs).replace('CELL', cell).replace('PROPS', cellProps).repeat(3)}</a:tr>`;
  const frame = `<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="1483360"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblPr ${flags}><a:tableStyleId>${id}</a:tableStyleId></a:tblPr><a:tblGrid>${'<a:gridCol w="2032000"/>'.repeat(3)}</a:tblGrid>${row.repeat(rows)}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  const rel = (n: number, type: string, target: string) => `<Relationship Id="rId${n}" Type="${R}/${type}" Target="${target}"/>`;
  const rels = (inside: string) => strToU8(`<Relationships xmlns="${RELS}">${inside}</Relationships>`);
  const colors = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5' };
  const deck = zipSync({
    'ppt/presentation.xml': strToU8(`<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`),
    'ppt/_rels/presentation.xml.rels': rels(rel(1, 'slide', 'slides/slide1.xml')),
    'ppt/slides/slide1.xml': strToU8(`<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${frame}</p:spTree></p:cSld></p:sld>`),
    'ppt/slides/_rels/slide1.xml.rels': rels(rel(1, 'slideLayout', '../slideLayouts/slideLayout1.xml')),
    'ppt/slideLayouts/slideLayout1.xml': strToU8(`<p:sldLayout xmlns:p="${P}"/>`),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels(rel(1, 'slideMaster', '../slideMasters/slideMaster1.xml')),
    'ppt/slideMasters/slideMaster1.xml': strToU8(`<p:sldMaster xmlns:p="${P}"/>`),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(rel(1, 'theme', '../theme/theme1.xml')),
    'ppt/theme/theme1.xml': strToU8(`<a:theme xmlns:a="${A}"><a:themeElements><a:clrScheme name="Office">${Object.entries(colors).map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`).join('')}</a:clrScheme></a:themeElements></a:theme>`),
    ...(list ? { 'ppt/tableStyles.xml': strToU8(list) } : {}),
  });
  const frames = readPptx(deck).blocks.filter((b): b is FrameBlock => b.type === 'frame');
  return frames[0]!.blocks[0] as TableBlock;
}
const fills = (t: TableBlock) => t.rows.map((row) => row.map((c) => c.fill));
const column = (t: TableBlock, c = 1) => t.rows.map((row) => row[c]!.fill);

describe('a table in one of PowerPoint’s styles', () => {
  it('has the shades PowerPoint gives its usual style: a tint is of light, not of the number', () => {
    // As PowerPoint draws "Medium Style 2 – Accent 1" in the Office theme.
    expect(column(table('{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', 'firstRow="1" bandRow="1"'))).toEqual(['#4472c4', '#cfd5ea', '#e9ebf5', '#cfd5ea']);
  });

  it('knows that style in the theme’s other accents, where the file does not say it', () => {
    const t = table(ORANGE, 'firstRow="1" bandRow="1"');
    expect(t.rows[0]![0]).toMatchObject({ fill: '#ed7d31', color: '#ffffff', bold: true });
    expect(t.rows[1]![0]!.fill).toBe('#f8d7cd');
  });

  it('reads a style the file carries: rows, columns, header, total and corners, each over the last', () => {
    const list = styles(
      '{MINE}',
      part('wholeTbl', words('dk1'), fill(scheme('lt2'))) +
        part('band1H', '', fill('<a:srgbClr val="DDEEFF"/>')) +
        part('lastCol', words('dk2', true), fill(scheme('accent3'))) +
        part('firstCol', words('lt1', true), fill(scheme('accent1'))) +
        part('lastRow', words('dk1', true), '<a:fill><a:noFill/></a:fill>') +
        part('firstRow', words('lt1', true), fill(scheme('accent2'))) +
        part('nwCell', '', fill('<a:srgbClr val="112233"/>')),
    );
    const t = table('{MINE}', 'firstRow="1" lastRow="1" firstCol="1" bandRow="1"', list, 5);
    expect(fills(t)).toEqual([
      ['#112233', '#ed7d31', '#ed7d31'],
      ['#4472c4', '#ddeeff', '#ddeeff'],
      ['#4472c4', '#e7e6e6', '#e7e6e6'],
      ['#4472c4', '#ddeeff', '#ddeeff'],
      [undefined, undefined, undefined],
    ]);
    expect(t.rows[1]![0]).toMatchObject({ bold: true, color: '#ffffff' });
    expect(t.rows[1]![1]!.bold).toBeUndefined();
    expect(t.rows[4]![1]).toMatchObject({ bold: true, color: '#000000' });
    // The parts the table has turned off are not drawn.
    expect(column(table('{MINE}', '', list), 0)).toEqual(['#e7e6e6', '#e7e6e6', '#e7e6e6', '#e7e6e6']);
  });

  it('slants the words a part of the style slants, the first column’s say', () => {
    const slanted = `<a:tcTxStyle b="on" i="on">${scheme('dk1')}</a:tcTxStyle>`;
    const list = styles('{MINE}', part('wholeTbl', words('dk1'), '') + part('firstCol', slanted, ''));
    const t = table('{MINE}', 'firstCol="1"', list, 1);
    expect(t.rows[0]![0]!.blocks).toMatchObject([{ type: 'text', text: 'x', runs: [{ text: 'x', bold: true, italic: true, color: '#000000' }] }]);
    expect(t.rows[0]![1]!.blocks).toBeUndefined();
    // A word that says it stands upright does.
    const upright = '<a:r><a:rPr i="0"/><a:t>x</a:t></a:r>';
    expect(table('{MINE}', 'firstCol="1"', list, 1, '', '', upright).rows[0]![0]!.blocks).toBeUndefined();
  });

  it('keeps each word’s own look in a cell: one bold, one slanted, one lined, one red', () => {
    const run = (props: string, text: string, inside = '') => `<a:r><a:rPr ${props}>${inside}</a:rPr><a:t>${text}</a:t></a:r>`;
    const runs = run('sz="1400"', 'Paid ') + run('sz="1400" b="1"', 'late', '<a:solidFill><a:srgbClr val="C00000"/></a:solidFill>') + run('sz="1400" u="sng"', ' twice');
    const t = table(ORANGE, '', undefined, 1, '', '', runs);
    expect(t.rows[0]![0]!.text).toBe('Paid late twice');
    expect(t.rows[0]![0]!.blocks).toMatchObject([{ text: 'Paid late twice', size: 14, spaceAfter: 0, runs: [{ text: 'Paid ' }, { text: 'late', bold: true, color: '#c00000' }, { text: ' twice', underline: true }] }]);
  });

  it('shades columns in turn when the table asks for that', () => {
    const list = styles('{MINE}', part('wholeTbl', '', '') + part('band1V', '', fill(scheme('accent1'))) + part('band2V', '', fill(scheme('accent2'))));
    expect(fills(table('{MINE}', 'bandCol="1"', list, 1))).toEqual([['#4472c4', '#ed7d31', '#4472c4']]);
    expect(fills(table('{MINE}', 'bandCol="1" firstCol="1"', list, 1))).toEqual([[undefined, '#4472c4', '#ed7d31']]);
  });

  it('darkens a colour as PowerPoint does: half of the first accent is the edge of its shapes', () => {
    const shade = '<a:schemeClr val="accent1"><a:shade val="50000"/></a:schemeClr>';
    expect(column(table('{MINE}', '', styles('{MINE}', part('wholeTbl', '', fill(shade))), 1))).toEqual(['#2f528f']);
  });

  it('has the lines its style has between cells, a cell’s own in place of them, and no others', () => {
    const line = (color: string, width: number) => `<a:ln w="${width}"><a:solidFill>${color}</a:solidFill></a:ln>`;
    const edges = (inside: string) => `<a:tcStyle><a:tcBdr>${inside}</a:tcBdr></a:tcStyle>`;
    const list = styles(
      '{MINE}',
      `<a:wholeTbl>${edges(`<a:top>${line(scheme('dk1'), 25400)}</a:top><a:insideH>${line(scheme('accent1'), 12700)}</a:insideH><a:insideV><a:ln><a:noFill/></a:ln></a:insideV>`)}</a:wholeTbl><a:firstRow>${edges(`<a:bottom>${line(scheme('accent2'), 38100)}</a:bottom>`)}</a:firstRow>`,
    );
    const t = table('{MINE}', 'firstRow="1"', list, 3);
    expect(t.ownBorders).toBe(true);
    const [dark, blue, orange] = [{ color: '#000000', width: 2 }, { color: '#4472c4', width: 1 }, { color: '#ed7d31', width: 3 }];
    expect(t.rows.map((row) => row[1]!.borders)).toEqual([{ top: dark, bottom: orange }, { bottom: blue }, undefined].map((b, k) => (k === 0 ? b : k === 1 ? { top: orange, ...b } : { top: blue })));
    const own = '<a:lnL w="6350"><a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></a:lnL><a:lnB><a:noFill/></a:lnB>';
    expect(table('{MINE}', '', list, 1, own).rows[0]![2]!.borders).toEqual({ top: dark, start: { color: '#abcdef', width: 0.5 } });
    // PowerPoint's usual style: white between the cells, a thicker white line under the header.
    const usual = table('{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', 'firstRow="1" bandRow="1"');
    expect(usual.rows[0]![0]!.borders).toMatchObject({ bottom: { color: '#ffffff', width: 3 }, end: { color: '#ffffff', width: 1 } });
    // "No Style, No Grid", and "No Style, Table Grid".
    expect(table('{2D5ABB26-0587-4C30-8999-92F81FD0307C}', '').rows[0]![0]!.borders).toBeUndefined();
    expect(table('{5940675A-B579-460E-94D1-54222C63F5DA}', '').rows[1]![1]!.borders).toEqual({ top: { color: '#000000', width: 1 }, bottom: { color: '#000000', width: 1 }, start: { color: '#000000', width: 1 }, end: { color: '#000000', width: 1 } });
  });

  it('keeps the slide’s row heights, and where a cell’s words stand in it', () => {
    const t = table(ORANGE, '', undefined, 2, '');
    // 370840 EMU: PowerPoint's own row, 29.2 points.
    expect(t.heights!.map((h) => Math.round(h * 10) / 10)).toEqual([29.2, 29.2]);
    expect(t.rows[0]![0]!.anchor).toBeUndefined();
    expect(table(ORANGE, '', undefined, 1, '', 'anchor="ctr"').rows[0]![0]!.anchor).toBe('middle');
    expect(table(ORANGE, '', undefined, 1, '', 'anchor="b"').rows[0]![0]!.anchor).toBe('bottom');
  });

  it('lets a cell’s own shade win, and is plain where the style is not known', () => {
    const own = '<a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill>';
    expect(column(table(ORANGE, 'firstRow="1"', undefined, 2, own))).toEqual(['#abcdef', '#abcdef']);
    const t = table('{UNKNOWN}', 'firstRow="1" bandRow="1"');
    expect(column(t)).toEqual([undefined, undefined, undefined, undefined]);
    expect(t.rows[0]![0]!.bold).toBe(true);
  });
});
