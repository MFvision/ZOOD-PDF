import type { BorderLine } from './blocks';
import { EMU, colourOf, num } from './drawingml';
import type { Theme } from './drawingml';
import { attr, childElements, firstChild, parseXml, textOf } from './xml';
import type { XmlElement } from './xml';

/**
 * How a slide's table looks. The table itself says little more than the
 * name of its style and which of its parts are on; the colours and lines are
 * in `ppt/tableStyles.xml`, where PowerPoint describes the styles a file
 * uses. Until 2026-12-31 only PowerPoint's usual style was known, every
 * line was a thin grey one, and other styles lost their colours.
 */

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/**
 * PowerPoint's own "Medium Style 2", one for each accent of the theme; the
 * first is what every new table gets. PowerPoint knows its styles by these
 * names, and other programs' files often use one without describing it.
 */
const MEDIUM_STYLE_2 = [
  '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}',
  '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}',
  '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}',
  '{00A15C55-8517-42AA-B614-E9B94910E393}',
  '{7DF18680-E054-41AD-8BC1-D1AEF772440D}',
  '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}',
];
/** "No Style, Table Grid": thin lines and nothing else. */
const TABLE_GRID = '{5940675A-B579-460E-94D1-54222C63F5DA}';
/** "No Style, No Grid". */
const NO_GRID = '{2D5ABB26-0587-4C30-8999-92F81FD0307C}';

const line = (side: string, color: string, width: number) => `<a:${side}><a:ln w="${width}"><a:solidFill><a:schemeClr val="${color}"/></a:solidFill></a:ln></a:${side}>`;
const grid = (color: string) => ['left', 'right', 'top', 'bottom', 'insideH', 'insideV'].map((side) => line(side, color, 12_700)).join('');

/** One of the styles above, as a file would describe it; null for another. */
function knownStyle(id: string): XmlElement | null {
  const part = (name: string, text: string, borders: string, fill = '') => `<a:${name}><a:tcTxStyle${name === 'wholeTbl' ? '' : ' b="on"'}><a:schemeClr val="${text}"/></a:tcTxStyle><a:tcStyle><a:tcBdr>${borders}</a:tcBdr>${fill}</a:tcStyle></a:${name}>`;
  const described = (parts: string) => parseXml(`<a:tblStyle xmlns:a="${A}">${parts}</a:tblStyle>`);
  if (id === NO_GRID) return described(part('wholeTbl', 'tx1', ''));
  if (id === TABLE_GRID) return described(part('wholeTbl', 'tx1', grid('tx1')));
  const accent = MEDIUM_STYLE_2.indexOf(id) + 1;
  if (accent === 0) return null;
  const fill = (tint = '') => `<a:fill><a:solidFill><a:schemeClr val="accent${accent}">${tint}</a:schemeClr></a:solidFill></a:fill>`;
  const band = (name: string) => `<a:${name}><a:tcStyle>${fill('<a:tint val="40000"/>')}</a:tcStyle></a:${name}>`;
  return described(
    part('wholeTbl', 'dk1', grid('lt1'), fill('<a:tint val="20000"/>')) +
      band('band1H') +
      band('band1V') +
      part('lastCol', 'lt1', '', fill()) +
      part('firstCol', 'lt1', '', fill()) +
      part('lastRow', 'lt1', line('top', 'lt1', 38_100), fill()) +
      part('firstRow', 'lt1', line('bottom', 'lt1', 38_100), fill()),
  );
}

export type Side = 'top' | 'bottom' | 'start' | 'end';

/** A side's line, `null` for none, and how strongly it is asked for: a cell's own wins over any style's. */
interface Edge {
  line: BorderLine | null;
  rank: number;
}

/** What a table's style gives a cell that says nothing itself. */
interface CellStyle {
  /** `null`: none, whatever the parts under it say. */
  fill?: string | null;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  edges: Partial<Record<Side, Edge>>;
}

/** Where a cell is in its table. */
export interface CellPlace {
  row: number;
  rows: number;
  column: number;
  columns: number;
}

/** A part of a style, and which of its own edges the cell is at. */
interface Part {
  name: string;
  at: Record<Side, boolean>;
}

/** The parts of a table's style that apply to a cell, each drawn over the ones before it. */
function partsAt(tblPr: XmlElement | null, { row, rows, column, columns }: CellPlace): Part[] {
  const flag = (name: string) => ['1', 'true'].includes(attr(tblPr, name) ?? '');
  const top = flag('firstRow') && row === 0;
  const bottom = flag('lastRow') && row === rows - 1 && !top;
  const first = flag('firstCol') && column === 0;
  const last = flag('lastCol') && column === columns - 1 && !first;
  const whole = { top: row === 0, bottom: row === rows - 1, start: column === 0, end: column === columns - 1 };
  const across = { ...whole, top: true, bottom: true };
  const down = { ...whole, start: true, end: true };
  const out: Part[] = [{ name: 'wholeTbl', at: whole }];
  // Bands count from the first row or column that is not a heading.
  if (flag('bandCol') && !first && !last) out.push({ name: (column - (flag('firstCol') ? 1 : 0)) % 2 === 0 ? 'band1V' : 'band2V', at: down });
  if (flag('bandRow') && !top && !bottom) out.push({ name: (row - (flag('firstRow') ? 1 : 0)) % 2 === 0 ? 'band1H' : 'band2H', at: across });
  if (last) out.push({ name: 'lastCol', at: down });
  if (first) out.push({ name: 'firstCol', at: down });
  if (bottom) out.push({ name: 'lastRow', at: across });
  if (top) out.push({ name: 'firstRow', at: across });
  const side = first ? 'w' : last ? 'e' : '';
  if ((top || bottom) && side) out.push({ name: `${top ? 'n' : 's'}${side}Cell`, at: { top: true, bottom: true, start: true, end: true } });
  return out;
}

/** A line as `a:ln`, `a:lnL`… say it: `null` for none, `undefined` when nothing is said. */
function lineOf(ln: XmlElement | null, theme: Theme): BorderLine | null | undefined {
  if (!ln) return undefined;
  if (firstChild(ln, 'noFill')) return null;
  const color = colourOf(firstChild(ln, 'solidFill'), theme);
  if (!color) return undefined;
  const width = (num(attr(ln, 'w')) ?? 12_700) * EMU;
  return width > 0 ? { color, width } : null;
}

/** The theme's three line widths, in the Office theme: a style may point at one. */
const THEME_LINES = [0, 0.5, 1, 1.5];

function styledLine(side: XmlElement | null, theme: Theme): BorderLine | null | undefined {
  const own = lineOf(firstChild(side, 'ln'), theme);
  if (own !== undefined) return own;
  const ref = firstChild(side, 'lnRef');
  if (!ref) return undefined;
  const width = THEME_LINES[num(attr(ref, 'idx')) ?? 0] ?? 1;
  const color = colourOf(ref, theme);
  return width > 0 && color ? { color, width } : null;
}

const OWN = 100;

/** A table's cells, asked for one at a time. */
export interface TableLook {
  /** Whether its lines are known: where they are not, it keeps thin grey ones. */
  ruled: boolean;
  cell(place: CellPlace): CellStyle;
  /** The lines round a cell, its own (`tcPr`) over the style's. */
  edges(place: CellPlace, tcPr: XmlElement | null): CellStyle['edges'];
}

/** The look of `tbl`, whose style `styles` describes, or PowerPoint is known to have. */
export function tableLook(tbl: XmlElement, styles: ReadonlyMap<string, XmlElement>, theme: Theme): TableLook {
  const tblPr = firstChild(tbl, 'tblPr');
  const id = textOf(firstChild(tblPr, 'tableStyleId')).trim().toUpperCase();
  const style = firstChild(tblPr, 'tableStyle') ?? styles.get(id) ?? knownStyle(id || NO_GRID);
  const ground = firstChild(style, 'tblBg');
  const under = colourOf(firstChild(firstChild(ground, 'fill'), 'solidFill'), theme) ?? colourOf(firstChild(ground, 'fillRef'), theme);

  const styled = (parts: readonly Part[]): CellStyle => {
    const look: CellStyle = { edges: {}, ...(under ? { fill: under } : {}) };
    // Another of PowerPoint's styles, or another program's: a heading is bold, the rest plain.
    if (!style) return parts.some((p) => p.name === 'firstRow' || p.name === 'lastRow') ? { ...look, bold: true } : look;
    parts.forEach(({ name, at }, rank) => {
      const part = firstChild(style, name);
      const text = firstChild(part, 'tcTxStyle');
      const color = colourOf(text, theme);
      if (color) look.color = color;
      const b = attr(text, 'b');
      if (b === 'on' || b === 'off') look.bold = b === 'on';
      const i = attr(text, 'i');
      if (i === 'on' || i === 'off') look.italic = i === 'on';
      const cell = firstChild(part, 'tcStyle');
      const own = firstChild(cell, 'fill');
      const fill = colourOf(firstChild(own, 'solidFill'), theme) ?? colourOf(firstChild(cell, 'fillRef'), theme);
      if (fill) look.fill = fill;
      else if (firstChild(own, 'noFill')) look.fill = null;
      const borders = firstChild(cell, 'tcBdr');
      for (const [side, edge, inside] of [['top', 'top', 'insideH'], ['bottom', 'bottom', 'insideH'], ['start', 'left', 'insideV'], ['end', 'right', 'insideV']] as const) {
        const said = styledLine(firstChild(borders, at[side] ? edge : inside), theme);
        if (said !== undefined) look.edges[side] = { line: said, rank };
      }
    });
    return look;
  };

  // Worked out once for each kind of place in the table, not for each cell.
  const looks = new Map<string, CellStyle>();
  const cell = (place: CellPlace): CellStyle => {
    const parts = partsAt(tblPr, place);
    const key = parts.map((p) => `${p.name}${Object.values(p.at).map(Number).join('')}`).join(' ');
    const look = looks.get(key) ?? styled(parts);
    looks.set(key, look);
    return look;
  };
  const cells = childElements(tbl, 'tr').flatMap((tr) => childElements(tr, 'tc'));
  return {
    ruled: style !== null || cells.some((tc) => ['lnL', 'lnR', 'lnT', 'lnB'].some((name) => firstChild(firstChild(tc, 'tcPr'), name))),
    cell,
    edges: (place, tcPr) => {
      const edges = { ...cell(place).edges };
      for (const [side, name] of [['top', 'lnT'], ['bottom', 'lnB'], ['start', 'lnL'], ['end', 'lnR']] as const) {
        const own = lineOf(firstChild(tcPr, name), theme);
        if (own !== undefined) edges[side] = { line: own, rank: OWN };
      }
      return edges;
    },
  };
}

/** The line two cells share, one's `a` and the other's `b`: the one more strongly asked for. */
export function sharedLine(a: Edge | undefined, b: Edge | undefined): BorderLine | undefined {
  const edge = !a || (b && b.rank > a.rank) ? b : a;
  return edge?.line ?? undefined;
}
