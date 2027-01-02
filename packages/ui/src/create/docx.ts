import { PAGE_COUNT, PAGE_NUMBER, blockText, mapInside, withRuns } from './blocks';
import type {
  Block,
  BlockAlign,
  BorderLine,
  CellBorders,
  ColumnsBlock,
  EdgeLine,
  FrameBlock,
  Furniture,
  ImageBlock,
  PageBorder,
  ParagraphBorder,
  ReadDocument,
  SectionBlock,
  SourcePage,
  SourcePicture,
  TabStop,
  TableBlock,
  TableCell,
  TextBlock,
  TextRun,
} from './blocks';
import { attr, childElements, descendants, firstChild, parseXml, textOf } from './xml';
import type { XmlElement } from './xml';
import { hasPart, partText, pictureMime, readParts, relsPath, resolvePart } from './zip';

/**
 * A Word document (.docx) read into blocks for the core to typeset: its
 * paragraphs with their direction, alignment, size, spacing, indent and
 * shading, the spaces as they were typed, tabs at their stops with what
 * fills the way to them, and the frame round them; within them bold, italic,
 * underline, strike-through, colour, text marker, raised and lowered
 * characters and links; headings kept with what follows them; numbered and bulleted lists
 * with their markers counted as Word counts them; tables with their column
 * widths, merged cells, shading, repeated header rows and the borders they
 * have, their own or their style's (none, where neither gives any); pictures (PNG,
 * JPEG, GIF, BMP, WebP, TIFF) at their size, in the text or in a cell; page
 * breaks and sections of another page size, in columns where they are, with
 * the frame round their pages; and each section's headers and footers — the
 * first page's own, the even pages' — with page numbers.
 *
 * What stands apart from the text on Word's page is kept in it: a text
 * box's words after the paragraph it hangs from, footnotes and endnotes at
 * the end of the document under their numbers, an equation as a line.
 *
 * The font each paragraph is set in is named on its block (the one most of
 * its letters use, theme fonts resolved), for the faces to be found by; a
 * stretch of a right-to-left paragraph Word lays out left to right (a run
 * not marked right to left: a date range, an invoice number) is isolated,
 * so it reads as Word shows it; Wingdings and Symbol characters become the
 * Unicode signs they draw (☐, ☑, ✓, •).
 *
 * Not read: comments and files embedded whole (`w:altChunk`),
 * which are counted. Charts and SmartArt are counted with the pictures left
 * out; SmartArt's words are kept, after its paragraph.
 * Tracked insertions are kept and deletions left out, as the document reads
 * now.
 */

/** Twentieths of a point, Word's unit of length, in points. */
const twips = (v: number) => v / 20;
const EMU = 1 / 12_700;

/** Paragraph and run properties, as far as the blocks carry them. */
interface Props {
  align?: BlockAlign;
  bidi?: boolean;
  before?: number;
  after?: number;
  spacing?: number;
  indent?: number;
  outline?: number;
  keepNext?: boolean;
  pageBreakBefore?: boolean;
  numId?: string;
  ilvl?: number;
  shade?: string;
  size?: number;
  sizeCs?: number;
  bold?: boolean;
  boldCs?: boolean;
  italic?: boolean;
  italicCs?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  hidden?: boolean;
  caps?: boolean;
  /** `w:rFonts`: the Latin face, and the face for Arabic (complex script). */
  font?: string;
  fontCs?: string;
  fontTheme?: string;
  fontCsTheme?: string;
  /** `w:rtl`: the run is right to left. */
  rtl?: boolean;
  /** Its first line's indent over the others'. */
  first?: number;
  /** Its tab stops, a style's with its own; one taken away is `clear`. */
  tabs?: Stop[];
  border?: ParagraphEdges;
  /** `w:vertAlign`: 'super', 'sub', or '' for on the line. */
  script?: 'super' | 'sub' | '';
  /** The text marker, or '' for none; and the shade behind the letters (`w:shd`), likewise. */
  highlight?: string;
  runShade?: string;
}

type Stop = Omit<TabStop, 'align'> & { align: NonNullable<TabStop['align']> | 'clear' };

/** A paragraph's frame as it says it: `null` where it says there is none. */
type ParagraphEdges = Partial<Record<'top' | 'bottom' | 'left' | 'right' | 'between', EdgeLine | null>>;

/** The theme's fonts (`a:minorFont`, `a:majorFont`). */
interface ThemeFonts {
  minorLatin?: string;
  minorCs?: string;
  majorLatin?: string;
  majorCs?: string;
}

interface Style {
  name: string;
  basedOn?: string;
  props: Props;
  /** A table style's borders and cells, and what it says of some of them (`firstRow`, `band1Horz`…). */
  table?: { borders: Edges; cell: CellLook; rowBand?: number; columnBand?: number; where: Map<string, CellLook> };
}

/** Borders as a table gives them; `null` where it says there is none. */
type Edges = Partial<Record<'top' | 'bottom' | 'start' | 'end' | 'insideH' | 'insideV', BorderLine | null>>;

/** What a table style gives cells: their borders, shade, and how their text is set. */
interface CellLook {
  borders: Edges;
  fill?: string;
  props: Props;
}

interface Level {
  format: string;
  text: string;
  start: number;
  indent?: number;
}

type Rels = Map<string, { target: string; external: boolean }>;

interface Context {
  styles: Map<string, Style>;
  defaults: Props;
  defaultParagraph?: string;
  defaultTable?: string;
  tableStyles: Map<string, TableLook>;
  numbering: Map<string, { levels: Map<number, Level>; starts: Map<number, number> }>;
  counters: Map<string, number[]>;
  /** The part being read (the body, a header), and its relationships. */
  part: string;
  rels: Rels;
  parts: Record<string, Uint8Array>;
  pictures: SourcePicture[];
  pictureIndex: Map<string, number>;
  leftOut: number;
  /** The body had more than is read. */
  truncated?: boolean;
  /** Reading a header or footer: the page it is on. Only there is a page's number Warraq's own. */
  furniture?: { page: SourcePage; kind: 'header' | 'footer' };
  /** Points between the tab stops a paragraph does not set itself. */
  tabEvery: number;
  /** A paragraph with a frame was read. */
  framed?: boolean;
  /** The footnotes and endnotes the text refers to, in the order it does. */
  notes: { part: string; id: string; mark: string }[];
  theme: ThemeFonts;
}

const on = (element: XmlElement | null, name = 'val'): boolean | undefined => {
  if (!element) return undefined;
  const value = attr(element, name);
  return value === undefined || !['0', 'f', 'false', 'off', 'none'].includes(value);
};

const number = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/** A colour Word wrote as `rrggbb`; `auto` and nonsense are none. */
const hexColour = (value: string | undefined): string | undefined =>
  value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;

function jc(value: string | undefined): BlockAlign | undefined {
  switch (value) {
    // Word reads `w:jc` logically: in a right-to-left paragraph "left" is its start.
    case 'left':
    case 'start':
      return 'start';
    case 'right':
    case 'end':
      return 'end';
    case 'center':
      return 'center';
    case 'both':
    case 'distribute':
    case 'thaiDistribute':
    case 'lowKashida':
    case 'mediumKashida':
    case 'highKashida':
      return 'justify';
    default:
      return undefined;
  }
}

/** The most tab stops a paragraph sets: Word's own limit is 64. */
const MAX_TABS = 64;

const TAB_ALIGN: Record<string, Stop['align']> = {
  left: 'start',
  start: 'start',
  num: 'start',
  center: 'center',
  right: 'end',
  end: 'end',
  decimal: 'decimal',
  clear: 'clear',
};
const LEADERS: Record<string, TabStop['leader']> = { dot: '.', hyphen: '-', underscore: '_', heavy: '_', middleDot: '·' };

/** `w:tab` of a paragraph's tab stops; a bar drawn down the page is none. */
function tabStop(tab: XmlElement): Stop[] {
  const at = number(attr(tab, 'pos'));
  const align = TAB_ALIGN[attr(tab, 'val') ?? 'left'];
  if (at === undefined || !align || at < 0) return [];
  const leader = LEADERS[attr(tab, 'leader') ?? ''];
  return [{ at: twips(at), align, ...(leader ? { leader } : {}) }];
}

/** A line round a paragraph or a page, `space` points from it; null for none. */
function edgeLine(node: XmlElement): EdgeLine | null {
  if (['nil', 'none'].includes(attr(node, 'val') ?? 'none')) return null;
  return {
    color: hexColour(attr(node, 'color')) ?? '#000000',
    // Eighths of a point.
    width: Math.max(0.25, Math.min(MAX_BORDER, (number(attr(node, 'sz')) ?? 4) / 8)),
    // Word allows no more than 31 points.
    space: Math.max(0, Math.min(31, number(attr(node, 'space')) ?? 0)),
  };
}

/** The colours of Word's text marker. */
const MARKERS: Record<string, string> = {
  black: '#000000',
  blue: '#0000ff',
  cyan: '#00ffff',
  green: '#00ff00',
  magenta: '#ff00ff',
  red: '#ff0000',
  yellow: '#ffff00',
  white: '#ffffff',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
};

function paragraphProps(pPr: XmlElement | null): Props {
  const props: Props = {};
  if (!pPr) return props;
  props.align = jc(attr(firstChild(pPr, 'jc'), 'val'));
  props.bidi = on(firstChild(pPr, 'bidi'));
  const spacing = firstChild(pPr, 'spacing');
  if (spacing) {
    const before = number(attr(spacing, 'before'));
    const after = number(attr(spacing, 'after'));
    if (before !== undefined) props.before = twips(before);
    if (after !== undefined) props.after = twips(after);
    const line = number(attr(spacing, 'line'));
    const rule = attr(spacing, 'lineRule') ?? 'auto';
    if (line !== undefined && rule === 'auto') props.spacing = line / 240;
  }
  const ind = firstChild(pPr, 'ind');
  if (ind) {
    // `left` is the start of the paragraph in either direction (ECMA-376 §17.3.1.12).
    const start = number(attr(ind, 'start') ?? attr(ind, 'left'));
    if (start !== undefined) props.indent = twips(start);
    // `hanging` wins where both are given (§17.3.1.12).
    const hanging = number(attr(ind, 'hanging'));
    const first = number(attr(ind, 'firstLine'));
    if (hanging !== undefined) props.first = -twips(hanging);
    else if (first !== undefined) props.first = twips(first);
  }
  const tabs = firstChild(pPr, 'tabs');
  if (tabs) props.tabs = childElements(tabs, 'tab').slice(0, MAX_TABS).flatMap(tabStop);
  const frame = firstChild(pPr, 'pBdr');
  if (frame) {
    props.border = {};
    for (const side of ['top', 'bottom', 'left', 'right', 'between'] as const) {
      const node = firstChild(frame, side) ?? (side === 'left' ? firstChild(frame, 'start') : side === 'right' ? firstChild(frame, 'end') : null);
      if (node) props.border[side] = edgeLine(node);
    }
  }
  const outline = number(attr(firstChild(pPr, 'outlineLvl'), 'val'));
  if (outline !== undefined && outline < 9) props.outline = outline;
  props.keepNext = on(firstChild(pPr, 'keepNext'));
  props.pageBreakBefore = on(firstChild(pPr, 'pageBreakBefore'));
  props.shade = hexColour(attr(firstChild(pPr, 'shd'), 'fill'));
  const numPr = firstChild(pPr, 'numPr');
  if (numPr) {
    props.numId = attr(firstChild(numPr, 'numId'), 'val');
    props.ilvl = number(attr(firstChild(numPr, 'ilvl'), 'val')) ?? 0;
  }
  return props;
}

function runProps(rPr: XmlElement | null): Props {
  const props: Props = {};
  if (!rPr) return props;
  const sz = number(attr(firstChild(rPr, 'sz'), 'val'));
  const szCs = number(attr(firstChild(rPr, 'szCs'), 'val'));
  if (sz !== undefined) props.size = sz / 2;
  if (szCs !== undefined) props.sizeCs = szCs / 2;
  props.bold = on(firstChild(rPr, 'b'));
  props.boldCs = on(firstChild(rPr, 'bCs'));
  props.italic = on(firstChild(rPr, 'i'));
  props.italicCs = on(firstChild(rPr, 'iCs'));
  const u = firstChild(rPr, 'u');
  if (u) props.underline = attr(u, 'val') !== 'none';
  const strike = on(firstChild(rPr, 'strike')) ?? on(firstChild(rPr, 'dstrike'));
  if (strike !== undefined) props.strike = strike;
  props.color = hexColour(attr(firstChild(rPr, 'color'), 'val'));
  props.hidden = on(firstChild(rPr, 'vanish'));
  props.caps = on(firstChild(rPr, 'caps'));
  const fonts = firstChild(rPr, 'rFonts');
  if (fonts) {
    props.font = attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi');
    props.fontCs = attr(fonts, 'cs');
    props.fontTheme = attr(fonts, 'asciiTheme') ?? attr(fonts, 'hAnsiTheme');
    props.fontCsTheme = attr(fonts, 'cstheme');
    // A face named here replaces a theme font a style named: '' says so.
    if (props.font && !props.fontTheme) props.fontTheme = '';
    if (props.fontCs && !props.fontCsTheme) props.fontCsTheme = '';
  }
  props.rtl = on(firstChild(rPr, 'rtl'));
  const script = attr(firstChild(rPr, 'vertAlign'), 'val');
  if (script !== undefined) props.script = script === 'superscript' ? 'super' : script === 'subscript' ? 'sub' : '';
  const marker = attr(firstChild(rPr, 'highlight'), 'val');
  if (marker !== undefined) props.highlight = MARKERS[marker] ?? '';
  const shade = firstChild(rPr, 'shd');
  if (shade) props.runShade = hexColour(attr(shade, 'fill')) ?? '';
  return props;
}

/** The theme's fonts, from `word/theme/theme1.xml`. */
export function readThemeFonts(xml: string | null): ThemeFonts {
  const root = xml ? parseXml(xml) : null;
  const scheme = descendants(root, 'fontScheme')[0] ?? null;
  const face = (group: string, script: string) => {
    const value = attr(firstChild(firstChild(scheme, group), script), 'typeface');
    return value && value.trim() ? value.trim() : undefined;
  };
  return {
    minorLatin: face('minorFont', 'latin'),
    minorCs: face('minorFont', 'cs'),
    majorLatin: face('majorFont', 'latin'),
    majorCs: face('majorFont', 'cs'),
  };
}

/** The family a run is set in: its own name, or the theme's (a theme reference wins, as in Word). */
function familyOf(props: Props, complex: boolean, theme: ThemeFonts): string | undefined {
  const reference = complex ? props.fontCsTheme : props.fontTheme;
  if (reference) {
    const major = reference.startsWith('major');
    const cs = /bidi$/i.test(reference) || complex;
    const fromTheme = major ? (cs ? theme.majorCs : theme.majorLatin) : cs ? theme.minorCs : theme.minorLatin;
    if (fromTheme) return fromTheme;
  }
  const named = complex ? props.fontCs : props.font;
  return named && named.trim() ? named.trim() : undefined;
}

/**
 * Wingdings, Wingdings 2 and Symbol draw signs at letters' places: the sign
 * each common one draws, as Unicode. One not known here is left out rather
 * than drawn as a box.
 */
const SYMBOL_FONTS: Record<string, Record<number, string>> = {
  wingdings: {
    0x6f: '☐', 0xa8: '☐', 0x71: '❑', 0x6e: '■', 0xfe: '☑', 0xfd: '☒', 0xfc: '✓', 0xfb: '✗', 0x9f: '•', 0xa7: '▪', 0x9e: '·',
    0xd8: '➢', 0xe0: '➔', 0xe8: '➔', 0x76: '❖', 0x75: '◆', 0x6c: '●', 0xa1: '○', 0x2a: '✉', 0x28: '☎', 0x29: '✆', 0x3a: '💻',
  },
  'wingdings 2': { 0x52: '☑', 0x54: '☒', 0xa3: '☐', 0x50: '✓', 0x4f: '✗', 0x51: '☒', 0x2a: '☐' },
  symbol: { 0xb7: '•', 0xa7: '♣', 0xa8: '♦', 0xa9: '♥', 0xaa: '♠', 0xae: '→', 0xac: '←', 0xb0: '°', 0xb1: '±', 0xd7: '×' },
};

/** A character of a symbol font (`w:sym`, or a run in that font) as the sign it draws, or '' for none known. */
export function symbolChar(font: string | undefined, code: number): string | null {
  const table = font ? SYMBOL_FONTS[font.trim().toLowerCase()] : undefined;
  if (!table) return null;
  // Word stores them in the private area, F000 + the font's code.
  return table[code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code] ?? '';
}

/** `b` over `a`: what `b` says, and what it leaves unsaid from `a`. */
function merge(a: Props, b: Props): Props {
  const out: Props = { ...a };
  for (const [key, value] of Object.entries(b) as [keyof Props, Props[keyof Props]][]) {
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  // Stops and sides are said one by one: what `b` does not name stays.
  if (a.tabs && b.tabs) {
    const said = new Set(b.tabs.map((stop) => Math.round(stop.at * 20)));
    out.tabs = [...a.tabs.filter((stop) => !said.has(Math.round(stop.at * 20))), ...b.tabs];
  }
  if (a.border && b.border) out.border = { ...a.border, ...b.border };
  return out;
}

/** The widest border Word draws, in points. */
const MAX_BORDER = 6;

/** `w:tblBorders` or `w:tcBorders`: a side it does not name is not in the answer. */
function readEdges(element: XmlElement | null): Edges {
  const out: Edges = {};
  for (const node of childElements(element)) {
    // `left` is the side the table starts on, in either direction.
    const side = { left: 'start', right: 'end' }[node.local] ?? node.local;
    if (!['top', 'bottom', 'start', 'end', 'insideH', 'insideV'].includes(side)) continue;
    const kind = attr(node, 'val') ?? 'none';
    out[side as keyof Edges] = ['nil', 'none'].includes(kind)
      ? null
      : {
          color: hexColour(attr(node, 'color')) ?? '#000000',
          // Eighths of a point.
          width: Math.max(0.25, Math.min(MAX_BORDER, (number(attr(node, 'sz')) ?? 4) / 8)),
        };
  }
  return out;
}

/** The shade a cell is given: undefined for none said, `null` for "no shade". */
function shadeOf(tcPr: XmlElement | null): string | null | undefined {
  const shd = firstChild(tcPr, 'shd');
  if (!shd) return undefined;
  const fill = hexColour(attr(shd, 'fill'));
  return fill && fill !== '#ffffff' ? fill : null;
}

/** What a table style, or one of its conditions, gives cells. */
const cellLook = (element: XmlElement): CellLook => {
  const tcPr = firstChild(element, 'tcPr');
  return {
    borders: { ...readEdges(firstChild(firstChild(element, 'tblPr'), 'tblBorders')), ...readEdges(firstChild(tcPr, 'tcBorders')) },
    fill: shadeOf(tcPr) ?? undefined,
    props: merge(paragraphProps(firstChild(element, 'pPr')), runProps(firstChild(element, 'rPr'))),
  };
};

function readStyles(xml: string | null): Pick<Context, 'styles' | 'defaults' | 'defaultParagraph' | 'defaultTable' | 'tableStyles'> {
  const styles = new Map<string, Style>();
  const root = xml ? parseXml(xml) : null;
  let defaults: Props = {};
  const docDefaults = firstChild(root, 'docDefaults');
  if (docDefaults) {
    defaults = merge(
      runProps(firstChild(firstChild(docDefaults, 'rPrDefault'), 'rPr')),
      paragraphProps(firstChild(firstChild(docDefaults, 'pPrDefault'), 'pPr')),
    );
  }
  let defaultParagraph: string | undefined;
  let defaultTable: string | undefined;
  for (const style of childElements(root, 'style')) {
    const id = attr(style, 'styleId');
    if (!id) continue;
    const type = attr(style, 'type') ?? 'paragraph';
    const usual = ['1', 'true', 'on'].includes(attr(style, 'default') ?? '');
    if (type === 'paragraph' && usual) defaultParagraph = id;
    if (type === 'table' && usual) defaultTable = id;
    const tblPr = firstChild(style, 'tblPr');
    styles.set(id, {
      name: (attr(firstChild(style, 'name'), 'val') ?? id).toLowerCase(),
      basedOn: attr(firstChild(style, 'basedOn'), 'val'),
      props: merge(paragraphProps(firstChild(style, 'pPr')), runProps(firstChild(style, 'rPr'))),
      ...(type === 'table'
        ? {
            table: {
              borders: readEdges(firstChild(tblPr, 'tblBorders')),
              cell: { ...cellLook(style), borders: readEdges(firstChild(firstChild(style, 'tcPr'), 'tcBorders')) },
              rowBand: number(attr(firstChild(tblPr, 'tblStyleRowBandSize'), 'val')),
              columnBand: number(attr(firstChild(tblPr, 'tblStyleColBandSize'), 'val')),
              where: new Map(childElements(style, 'tblStylePr').map((c) => [attr(c, 'type') ?? '', cellLook(c)])),
            },
          }
        : {}),
    });
  }
  return { styles, defaults, defaultParagraph, defaultTable, tableStyles: new Map() };
}

/** A style's properties with everything it is based on, oldest first. */
function styleProps(context: Context, id: string | undefined, paragraph = true): { props: Props; name: string } {
  const chain: Style[] = [];
  let next = id ?? (paragraph ? context.defaultParagraph : undefined);
  const seen = new Set<string>();
  while (next && !seen.has(next) && chain.length < 32) {
    seen.add(next);
    const style = context.styles.get(next);
    if (!style) break;
    chain.unshift(style);
    next = style.basedOn;
  }
  return {
    props: chain.reduce((acc, style) => merge(acc, style.props), {} as Props),
    name: chain[chain.length - 1]?.name ?? '',
  };
}

/** A table style with everything it is based on. */
interface TableLook {
  borders: Edges;
  cell: CellLook;
  rowBand: number;
  columnBand: number;
  where: Map<string, CellLook>;
}

const over = (a: CellLook | undefined, b: CellLook): CellLook =>
  a ? { borders: { ...a.borders, ...b.borders }, fill: b.fill ?? a.fill, props: merge(a.props, b.props) } : b;

function tableLook(context: Context, id: string | undefined): TableLook {
  const name = id ?? context.defaultTable ?? '';
  const known = context.tableStyles.get(name);
  if (known) return known;
  const chain: Style[] = [];
  const seen = new Set<string>();
  for (let next: string | undefined = name; next && !seen.has(next) && chain.length < 32; ) {
    seen.add(next);
    const style = context.styles.get(next);
    if (!style) break;
    chain.unshift(style);
    next = style.basedOn;
  }
  const look: TableLook = { borders: {}, cell: { borders: {}, props: {} }, rowBand: 1, columnBand: 1, where: new Map() };
  for (const { table: own, props } of chain) {
    if (!own) continue;
    look.borders = { ...look.borders, ...own.borders };
    look.cell = over(look.cell, { ...own.cell, props });
    look.rowBand = Math.max(1, own.rowBand ?? look.rowBand);
    look.columnBand = Math.max(1, own.columnBand ?? look.columnBand);
    for (const [where, cell] of own.where) look.where.set(where, over(look.where.get(where), cell));
  }
  context.tableStyles.set(name, look);
  return look;
}

/** Where a cell is in its table: rows and columns counted from 0. */
interface Place {
  row: number;
  rows: number;
  column: number;
  /** The column after its last. */
  end: number;
  first: boolean;
  last: boolean;
}

/** The borders and look of each cell of a table: its own over its row's, the table's and the style's. */
function tableCells(tbl: XmlElement, context: Context) {
  const tblPr = firstChild(tbl, 'tblPr');
  const look = tableLook(context, attr(firstChild(tblPr, 'tblStyle'), 'val'));
  const own = readEdges(firstChild(tblPr, 'tblBorders'));
  // Which of the style's conditions the table asks for: by name, or as bits (`w:val`).
  const wanted = firstChild(tblPr, 'tblLook');
  const bits = parseInt(attr(wanted, 'val') ?? '', 16) || 0;
  const asks = (name: string, bit: number) => (attr(wanted, name) === undefined ? (bits & bit) !== 0 : on(wanted, name) === true);
  const asked = {
    firstRow: asks('firstRow', 0x20),
    lastRow: asks('lastRow', 0x40),
    firstCol: asks('firstColumn', 0x80),
    lastCol: asks('lastColumn', 0x100),
    rowBands: !asks('noHBand', 0x200),
    columnBands: !asks('noVBand', 0x400),
  };
  /** A region's borders as they fall on a cell at its edges, or inside it. */
  const falling = (edges: Edges, top: boolean, bottom: boolean, start: boolean, end: boolean): Edges => {
    const out: Edges = {};
    const set = (side: 'top' | 'bottom' | 'start' | 'end', line: BorderLine | null | undefined) => {
      if (line !== undefined) out[side] = line;
    };
    set('top', top ? edges.top : edges.insideH);
    set('bottom', bottom ? edges.bottom : edges.insideH);
    set('start', start ? edges.start : edges.insideV);
    set('end', end ? edges.end : edges.insideV);
    return out;
  };
  return (place: Place, tr: XmlElement, tcPr: XmlElement | null): { borders?: CellBorders; fill?: string; props: Props } => {
    const { row, rows, column, end, first, last } = place;
    const outer = (edges: Edges) => falling(edges, row === 0, row === rows - 1, first, last);
    let cell: CellLook = { ...look.cell, borders: { ...outer(look.borders), ...outer(look.cell.borders) } };
    const apply = (where: string, top: boolean, bottom: boolean, start: boolean, ending: boolean) => {
      const found = look.where.get(where);
      if (found) cell = over(cell, { ...found, borders: falling(found.borders, top, bottom, start, ending) });
    };
    const [isFirstRow, isLastRow] = [asked.firstRow && row === 0, asked.lastRow && row === rows - 1];
    const [isFirstColumn, isLastColumn] = [asked.firstCol && first, asked.lastCol && last];
    apply('wholeTable', row === 0, row === rows - 1, first, last);
    if (asked.columnBands && !isFirstColumn && !isLastColumn) {
      const k = column - (asked.firstCol ? 1 : 0);
      const at = k % look.columnBand;
      apply(Math.floor(k / look.columnBand) % 2 === 0 ? 'band1Vert' : 'band2Vert', row === 0, row === rows - 1, at === 0, at + end - column >= look.columnBand || last);
    }
    if (asked.rowBands && !isFirstRow && !isLastRow) {
      const k = row - (asked.firstRow ? 1 : 0);
      const at = k % look.rowBand;
      apply(Math.floor(k / look.rowBand) % 2 === 0 ? 'band1Horz' : 'band2Horz', at === 0, at === look.rowBand - 1 || row === rows - 1, first, last);
    }
    if (isFirstColumn) apply('firstCol', row === 0, row === rows - 1, true, true);
    if (isLastColumn) apply('lastCol', row === 0, row === rows - 1, true, true);
    if (isFirstRow) apply('firstRow', true, true, first, last);
    if (isLastRow) apply('lastRow', true, true, first, last);
    if (isFirstRow && isFirstColumn) apply('nwCell', true, true, true, true);
    if (isFirstRow && isLastColumn) apply('neCell', true, true, true, true);
    if (isLastRow && isFirstColumn) apply('swCell', true, true, true, true);
    if (isLastRow && isLastColumn) apply('seCell', true, true, true, true);
    const edges: Edges = {
      ...cell.borders,
      ...outer(own),
      ...outer(readEdges(firstChild(firstChild(tr, 'tblPrEx'), 'tblBorders'))),
      ...readEdges(firstChild(tcPr, 'tcBorders')),
    };
    const borders: CellBorders = {};
    for (const side of ['top', 'bottom', 'start', 'end'] as const) {
      const line = edges[side];
      if (line) borders[side] = line;
    }
    const shade = shadeOf(tcPr);
    return {
      ...(Object.keys(borders).length > 0 ? { borders } : {}),
      fill: shade === undefined ? cell.fill : (shade ?? undefined),
      props: cell.props,
    };
  };
}

function readNumbering(xml: string | null): Context['numbering'] {
  const out: Context['numbering'] = new Map();
  const root = xml ? parseXml(xml) : null;
  const abstract = new Map<string, Map<number, Level>>();
  // A list style (`w:styleLink`) holds the levels of the lists that name it (`w:numStyleLink`).
  const styled = new Map<string, Map<number, Level>>();
  const naming: [string, string][] = [];
  const readLevel = (lvl: XmlElement): Level => ({
    format: attr(firstChild(lvl, 'numFmt'), 'val') ?? 'decimal',
    text: attr(firstChild(lvl, 'lvlText'), 'val') ?? '',
    start: number(attr(firstChild(lvl, 'start'), 'val')) ?? 1,
    indent: paragraphProps(firstChild(lvl, 'pPr')).indent,
  });
  for (const a of childElements(root, 'abstractNum')) {
    const levels = new Map<number, Level>();
    for (const lvl of childElements(a, 'lvl')) levels.set(number(attr(lvl, 'ilvl')) ?? 0, readLevel(lvl));
    const id = attr(a, 'abstractNumId');
    if (id === undefined) continue;
    abstract.set(id, levels);
    const style = attr(firstChild(a, 'styleLink'), 'val');
    if (style !== undefined && levels.size > 0) styled.set(style, levels);
    const named = attr(firstChild(a, 'numStyleLink'), 'val');
    if (named !== undefined && levels.size === 0) naming.push([id, named]);
  }
  for (const [id, style] of naming) {
    const levels = styled.get(style);
    if (levels) abstract.set(id, levels);
  }
  for (const num of childElements(root, 'num')) {
    const id = attr(num, 'numId');
    let levels = abstract.get(attr(firstChild(num, 'abstractNumId'), 'val') ?? '');
    if (id === undefined || !levels) continue;
    const starts = new Map<number, number>();
    for (const override of childElements(num, 'lvlOverride')) {
      const start = number(attr(firstChild(override, 'startOverride'), 'val'));
      const ilvl = number(attr(override, 'ilvl')) ?? 0;
      if (start !== undefined) starts.set(ilvl, start);
      const own = firstChild(override, 'lvl');
      if (own) levels = new Map(levels).set(ilvl, readLevel(own));
    }
    out.set(id, { levels, starts });
  }
  return out;
}

const ARABIC_ALPHA = 'أبتثجحخدذرزسشصضطظعغفقكلمنهوي';
const ARABIC_ABJAD = 'أبجدهوزحطيكلمنسعفصقرشتثخذضظغ';

function roman(n: number): string {
  const table: [number, string][] = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let out = '';
  let rest = Math.max(1, Math.min(3999, n));
  for (const [value, letters] of table) {
    while (rest >= value) {
      out += letters;
      rest -= value;
    }
  }
  return out;
}

const MAX_LETTER_REPEAT = 8;
const FOOTNOTES = 'word/footnotes.xml';
const ENDNOTES = 'word/endnotes.xml';
/** The most footnotes and endnotes read. */
const MAX_NOTES = 5_000;
/** The most paragraphs and tables a body is read into: some two thousand pages. */
const MAX_BLOCKS = 60_000;

function letters(n: number, alphabet: string): string {
  const chars = [...alphabet];
  const k = Math.max(1, n) - 1;
  // Word repeats the letter past the end: a…z, aa…zz. A list a file starts
  // at two billion does not make each marker a string of millions of letters.
  return chars[k % chars.length]!.repeat(Math.min(MAX_LETTER_REPEAT, Math.floor(k / chars.length) + 1));
}

/** Counter `n` written in a list format of Word's. */
export function formatNumber(n: number, format: string): string {
  switch (format) {
    case 'bullet':
      return '•';
    case 'none':
      return '';
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n);
    case 'lowerLetter':
      return letters(n, 'abcdefghijklmnopqrstuvwxyz');
    case 'upperLetter':
      return letters(n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    case 'lowerRoman':
      return roman(n);
    case 'upperRoman':
      return roman(n).toUpperCase();
    case 'arabicAlpha':
      return letters(n, ARABIC_ALPHA);
    case 'arabicAbjad':
      return letters(n, ARABIC_ABJAD);
    case 'hindiNumbers':
    case 'arabicIndic':
      return String(n).replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    default:
      return String(n);
  }
}

/** The marker of the next item of list `numId` at level `ilvl`, counted as Word counts. */
function marker(context: Context, numId: string, ilvl: number): { text: string; indent?: number } | null {
  const list = context.numbering.get(numId);
  const level = list?.levels.get(ilvl);
  if (!list || !level) return null;
  const counters = context.counters.get(numId) ?? [];
  const startOf = (k: number) => list.starts.get(k) ?? list.levels.get(k)?.start ?? 1;
  counters[ilvl] = counters[ilvl] === undefined ? startOf(ilvl) : counters[ilvl]! + 1;
  // Deeper levels start again.
  counters.length = ilvl + 1;
  context.counters.set(numId, counters);
  if (level.format === 'bullet') return { text: ['•', '◦', '▪'][ilvl % 3]!, indent: level.indent };
  const text = level.text.replace(/%(\d)/g, (_, d: string) => {
    const k = Number(d) - 1;
    const format = list.levels.get(k)?.format ?? 'decimal';
    return formatNumber(counters[k] ?? startOf(k), format);
  });
  return text.trim() ? { text: text.trim(), indent: level.indent } : null;
}

const ARABIC_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** A run as read, with the size it was set at, its family and direction. */
interface Run extends TextRun {
  size?: number;
  font?: string;
  rtl?: boolean;
}

/** UAX #9 isolates: a stretch set left to right inside a right-to-left line. */
export const LTR_ISOLATE = '\u2066';
export const POP_ISOLATE = '\u2069';

/** What cuts a line of text into stretches laid out on their own. */
const CUTS = /[\n\t]/;
const LATIN_OR_DIGIT = /[0-9A-Za-z\u00C0-\u024F\u0660-\u0669\u06F0-\u06F9]/;

/**
 * In a right-to-left paragraph, runs Word does not mark right to left and
 * that hold no Arabic letter are laid out left to right as a whole, numbers,
 * slashes, dashes and brackets included: "(27/01/2026 - 27/01/2027)" reads
 * as written, not with its dates swapped. Such a stretch of runs (with a
 * digit or a Latin letter in it) is isolated, as Word shows it, and with it
 * the rest of a word or a number that only part of is in those runs: "10" and
 * a "2" set as a power were shown as 210, and "H", "2", "O" as 2OH (L237).
 */
export function isolateLtrRuns(runs: Run[]): void {
  const text = runs.map((r) => r.text).join('');
  // Whether each letter is in a run laid out left to right.
  const ltr: boolean[] = [];
  for (const r of runs) {
    const own = !r.rtl && !ARABIC_LETTER.test(r.text);
    for (let k = 0; k < r.text.length; k += 1) ltr.push(own && !CUTS.test(r.text[k]!));
  }
  const joins = (k: number) => k >= 0 && k < text.length && !/\s/.test(text[k]!) && !ARABIC_LETTER.test(text[k]!);
  const opens = new Set<number>();
  const closes = new Set<number>();
  let k = 0;
  while (k < text.length) {
    if (!ltr[k]) {
      k += 1;
      continue;
    }
    let end = k;
    while (end < text.length && ltr[end]) end += 1;
    // The isolate holds what the reader sees, not the spaces around it.
    let from = k;
    let to = end;
    while (from < to && /\s/.test(text[from]!)) from += 1;
    while (to > from && /\s/.test(text[to - 1]!)) to -= 1;
    k = end;
    if (!/[0-9A-Za-z]/.test(text.slice(from, to))) continue;
    // What it touches with no space between, as far as its last letter or figure.
    let before = from;
    for (let n = from - 1; joins(n); n -= 1) if (LATIN_OR_DIGIT.test(text[n]!)) before = n;
    let after = to;
    for (let n = to; joins(n); n += 1) if (LATIN_OR_DIGIT.test(text[n]!)) after = n + 1;
    // It may reach the stretch before it: the two are one.
    if (closes.has(before)) closes.delete(before);
    else opens.add(before);
    closes.add(after);
    k = Math.max(k, after);
  }
  if (opens.size === 0) return;
  let at = 0;
  for (const r of runs) {
    let out = '';
    for (let n = 0; n < r.text.length; n += 1) {
      if (opens.has(at + n)) out += LTR_ISOLATE;
      out += r.text[n]!;
      if (closes.has(at + n + 1)) out += POP_ISOLATE;
    }
    at += r.text.length;
    r.text = out;
  }
}

interface Drawn {
  width?: number;
  height?: number;
  /** `wp:anchor`: it is placed on the page, not in the line. */
  anchor?: XmlElement;
  /** The colour of the shape a text box is in. */
  fill?: string;
}

/** A paragraph's runs, in order; its pictures and text boxes; and whether a page break comes after it. */
interface ReadParagraph {
  runs: Run[];
  pictures: (Drawn & { index: number })[];
  boxes: (Drawn & { content: XmlElement })[];
  /** A page or column break, and whether its words come after it. */
  break?: { type: 'pageBreak' | 'columnBreak'; before: boolean };
  /** Tabs that go to the line's start, middle or end whatever its stops are (`w:ptab`). */
  absolute: TabStop[];
}

/** What is kept of one of `mc:AlternateContent`'s versions: words, a text box, a picture. */
const CARRIES = new Set(['t', 'txbxContent', 'blip', 'imagedata', 'oMath']);

function carries(element: XmlElement): boolean {
  const todo = [element];
  while (todo.length > 0) {
    const next = todo.pop()!;
    if (CARRIES.has(next.local)) return true;
    for (const child of next.children) if (typeof child !== 'string') todo.push(child);
  }
  return false;
}

/** The one version of `mc:AlternateContent` that is read: the first that holds something read here. */
function alternate(element: XmlElement): XmlElement | null {
  const versions = [...childElements(element, 'Choice'), ...childElements(element, 'Fallback')];
  return versions.find(carries) ?? versions[0] ?? null;
}

/** `from` added to the end of `to`, however many they are (a spread of a hundred thousand fills the stack). */
function addAll<T>(to: T[], from: Iterable<T>): void {
  for (const item of from) to.push(item);
}

/** What only wraps the content of a document, a table, a row or a paragraph. */
const WRAPPERS = new Set(['sdtContent', 'customXml', 'smartTag', 'ins', 'moveTo']);

/** What `node` stands for when it only wraps other content; null when it does not. */
function unwrap(node: XmlElement): XmlElement[] | null {
  if (node.local === 'sdt') return childElements(firstChild(node, 'sdtContent'));
  if (node.local === 'AlternateContent') return childElements(alternate(node));
  return WRAPPERS.has(node.local) ? childElements(node) : null;
}

/** The children of `element` called one of `names`, those inside content controls and tracked insertions with them. */
function contents(element: XmlElement | null, ...names: string[]): XmlElement[] {
  const out: XmlElement[] = [];
  const todo = childElements(element).reverse();
  while (todo.length > 0) {
    const node = todo.pop()!;
    if (names.includes(node.local)) out.push(node);
    else addAll(todo, unwrap(node)?.reverse() ?? []);
  }
  return out;
}

const UNITS: Record<string, number> = { pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, px: 0.75, pc: 12 };

/** A length of a VML shape's `style`: `width:120.5pt`. */
function vmlLength(style: string, name: string): number | undefined {
  const found = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([0-9.]{1,12})(pt|in|cm|mm|px|pc)`, 'i').exec(style.slice(0, 2000));
  const value = found ? number(found[1]) : undefined;
  return value === undefined ? undefined : value * UNITS[found![2]!.toLowerCase()]!;
}

const extentOf = (element: XmlElement | null): [number, number] | null => {
  const cx = number(attr(element, 'cx'));
  const cy = number(attr(element, 'cy'));
  return cx !== undefined && cy !== undefined ? [cx, cy] : null;
};

/**
 * The pictures and text boxes of a drawing (DrawingML's, or VML's), each at
 * its size, those of a group scaled as the group is. A chart or SmartArt,
 * which nothing here draws, is counted with the pictures left out.
 */
function drawing(root: XmlElement, context: Context, out: ReadParagraph): void {
  const todo: { node: XmlElement; at: Drawn; scale?: [number, number] }[] = [{ node: root, at: {} }];
  while (todo.length > 0) {
    const next = todo.pop()!;
    const { node } = next;
    let { at, scale } = next;
    switch (node.local) {
      case 'AlternateContent': {
        const version = alternate(node);
        if (version) todo.push({ node: version, at, scale });
        continue;
      }
      case 'txbxContent':
        out.boxes.push({ ...at, content: node });
        continue;
      case 'chart':
        context.leftOut += 1;
        continue;
      case 'relIds': {
        // SmartArt: its drawing is left out, and its words are read as a text box's.
        context.leftOut += 1;
        const rel = context.rels.get(relId(node, 'dm') ?? '');
        const data = rel && !rel.external ? parseXml(partText(context.parts, resolvePart(context.part, rel.target)) ?? '') : null;
        const said = descendants(data, 'p').filter((p) => textOf(p).trim());
        if (said.length > 0) out.boxes.push({ content: { ns: '', local: 'txbxContent', attrs: {}, children: said } });
        continue;
      }
      case 'blip':
      case 'imagedata': {
        const id = node.local === 'blip' ? (relId(node, 'embed') ?? relId(node, 'link')) : relId(node, 'id');
        const index = pictureOf(context, id);
        if (index !== null) out.pictures.push({ ...at, index });
        continue;
      }
      case 'inline':
      case 'anchor': {
        const extent = extentOf(firstChild(node, 'extent'));
        at = { ...(extent ? { width: extent[0] * EMU, height: extent[1] * EMU } : {}), ...(node.local === 'anchor' ? { anchor: node } : {}) };
        break;
      }
      case 'wgp':
      case 'grpSp': {
        const xfrm = firstChild(firstChild(node, 'grpSpPr'), 'xfrm');
        const size = extentOf(firstChild(xfrm, 'ext'));
        const inner = extentOf(firstChild(xfrm, 'chExt'));
        const [x, y] = scale ?? [1, 1];
        scale = size && inner && inner[0] > 0 && inner[1] > 0 ? [(x * size[0]) / inner[0], (y * size[1]) / inner[1]] : [x, y];
        break;
      }
      case 'pic':
      case 'wsp': {
        const shape = firstChild(node, 'spPr');
        const size = scale ? extentOf(firstChild(firstChild(shape, 'xfrm'), 'ext')) : null;
        if (size) at = { ...at, width: size[0] * scale![0] * EMU, height: size[1] * scale![1] * EMU };
        const fill = hexColour(attr(firstChild(firstChild(shape, 'solidFill'), 'srgbClr'), 'val'));
        if (fill) at = { ...at, fill };
        break;
      }
      case 'shape':
      case 'rect':
      case 'roundrect': {
        const style = attr(node, 'style') ?? '';
        const [width, height] = [vmlLength(style, 'width'), vmlLength(style, 'height')];
        const fill = on(node, 'filled') === false ? undefined : hexColour(attr(node, 'fillcolor')?.trim().slice(0, 7).replace('#', ''));
        at = { ...at, ...(width && height ? { width, height } : {}), ...(fill ? { fill } : {}) };
        break;
      }
      default:
        break;
    }
    for (const child of childElements(node).reverse()) todo.push({ node: child, at, scale });
  }
}

function pictureOf(context: Context, id: string | undefined): number | null {
  if (!id) return null;
  const rel = context.rels.get(id);
  if (!rel || rel.external) {
    context.leftOut += 1;
    return null;
  }
  const path = resolvePart(context.part, rel.target);
  const known = context.pictureIndex.get(path);
  if (known !== undefined) return known;
  const bytes = context.parts[path];
  const mime = pictureMime(path);
  if (!bytes || mime === 'image/emf' || mime === 'image/wmf' || mime === 'image/svg+xml' || mime === 'application/octet-stream') {
    context.leftOut += 1;
    return null;
  }
  context.pictures.push({ bytes, mime });
  context.pictureIndex.set(path, context.pictures.length - 1);
  return context.pictures.length - 1;
}

const R_NS = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];

function relId(element: XmlElement | null, local: string): string | undefined {
  for (const ns of R_NS) {
    const value = attr(element, local, ns);
    if (value !== undefined) return value;
  }
  return attr(element, local);
}

/** What a field shows in place of its instruction, when Warraq can say. */
function fieldText(instruction: string): string | null {
  const word = instruction.trim().split(/\s+/)[0]?.toUpperCase();
  if (word === 'PAGE') return PAGE_NUMBER;
  if (word === 'NUMPAGES' || word === 'SECTIONPAGES') return PAGE_COUNT;
  return null;
}

/** A field being read: its instruction so far, and whether its result is being shown. */
interface Field {
  instruction: string;
  result: boolean;
  /** Its result is Warraq's own (a page number), not the one saved in the file. */
  replaced: boolean;
  /** Something of its result was shown. */
  shown: boolean;
  /** Where its result links to (`HYPERLINK`). */
  link?: string;
  /** What a form's check box or list shows; the file saves no result for them. */
  form?: string;
}

/** What an old form's field shows (`w:ffData`): its box, or the choice made in its list. */
function formText(begin: XmlElement): string | undefined {
  const data = firstChild(begin, 'ffData');
  const box = firstChild(data, 'checkBox');
  if (box) return (on(firstChild(box, 'checked')) ?? on(firstChild(box, 'default')) ?? false) ? '☒' : '☐';
  const list = firstChild(data, 'ddList');
  if (!list) return undefined;
  const chosen = number(attr(firstChild(list, 'result'), 'val') ?? attr(firstChild(list, 'default'), 'val')) ?? 0;
  return attr(childElements(list, 'listEntry')[chosen] ?? null, 'val');
}

/** An equation (OMML) as a line: `(a+b)/2`, `x^2`, `√(y)`. */
function mathText(element: XmlElement): string {
  const part = (name: string) => childElements(element, name).map(mathText).join('; ');
  const grouped = (text: string) => ([...text].length > 1 ? `(${text})` : text);
  const sign = (properties: string, name: string, usual: string) => attr(firstChild(firstChild(element, properties), name), 'val') ?? usual;
  switch (element.local) {
    case 't':
      return textOf(element);
    case 'del':
    case 'moveFrom':
      return '';
    case 'f':
      return `${grouped(part('num'))}/${grouped(part('den'))}`;
    case 'sSup':
      return `${part('e')}^${grouped(part('sup'))}`;
    case 'sSub':
      return `${part('e')}_${grouped(part('sub'))}`;
    case 'sSubSup':
      return `${part('e')}_${grouped(part('sub'))}^${grouped(part('sup'))}`;
    case 'rad':
      return `${part('deg')}√(${part('e')})`;
    case 'd':
      return `${sign('dPr', 'begChr', '(')}${part('e')}${sign('dPr', 'endChr', ')')}`;
    case 'nary': {
      const [below, above] = [part('sub'), part('sup')];
      return `${sign('naryPr', 'chr', '∫')}${below ? `_${grouped(below)}` : ''}${above ? `^${grouped(above)}` : ''} ${part('e')}`;
    }
    default:
      return childElements(element).map(mathText).join('');
  }
}

/** The mark of a footnote or endnote where the text refers to it; the note itself is read at the end. */
function noteMark(context: Context, reference: XmlElement): string {
  const endnote = reference.local === 'endnoteReference';
  const part = endnote ? ENDNOTES : FOOTNOTES;
  const id = attr(reference, 'id') ?? '';
  if (!context.parts[part]) return '';
  const known = context.notes.find((n) => n.part === part && n.id === id);
  if (known) return known.mark;
  if (context.notes.length >= MAX_NOTES) {
    context.truncated = true;
    return '';
  }
  const count = context.notes.filter((n) => n.part === part).length + 1;
  const mark = `[${endnote ? roman(count) : count}]`;
  context.notes.push({ part, id, mark });
  return mark;
}

function readRuns(p: XmlElement, base: Props, context: Context): ReadParagraph {
  const out: ReadParagraph = { runs: [], pictures: [], boxes: [], absolute: [] };
  const fields: Field[] = [];
  const showing = () => fields.every((f) => f.result && !f.replaced);
  const push = (text: string, props: Props, link: string | undefined) => {
    for (const field of fields) field.shown = true;
    link ??= fields.find((f) => f.link)?.link;
    if (props.caps) text = text.toUpperCase();
    const complex = ARABIC_LETTER.test(text) || props.rtl === true;
    const family = familyOf(props, complex, context.theme);
    // Signs typed in a symbol font, as the signs they draw.
    if (family && SYMBOL_FONTS[family.toLowerCase()]) {
      text = [...text]
        .map((c) => {
          const code = c.codePointAt(0)!;
          return code <= 0xff || (code >= 0xf000 && code <= 0xf0ff) ? (symbolChar(family, code) ?? c) : c;
        })
        .join('');
      if (!text) return;
    }
    const run: Run = { text, size: complex ? (props.sizeCs ?? props.size) : props.size };
    if (family && !SYMBOL_FONTS[family.toLowerCase()]) run.font = family;
    if (props.rtl) run.rtl = true;
    if (complex ? (props.boldCs ?? props.bold) : props.bold) run.bold = true;
    if (complex ? (props.italicCs ?? props.italic) : props.italic) run.italic = true;
    if (props.underline) run.underline = true;
    if (props.strike) run.strike = true;
    if (props.color) run.color = props.color;
    if (link) run.link = link;
    if (props.script) run.script = props.script;
    const marker = props.highlight || props.runShade;
    if (marker && marker !== '#ffffff') run.highlight = marker;
    out.runs.push(run);
  };
  const run = (node: XmlElement, link: string | undefined) => {
    const character = styleProps(context, attr(firstChild(firstChild(node, 'rPr'), 'rStyle'), 'val'), false);
    const props = merge(merge(base, character.props), runProps(firstChild(node, 'rPr')));
    let text = '';
    const flush = () => {
      if (text.length > 0 && !props.hidden && showing()) push(text, props, link);
      text = '';
    };
    const todo = childElements(node).reverse();
    while (todo.length > 0) {
      const child = todo.pop()!;
      switch (child.local) {
        case 'fldChar': {
          flush();
          const kind = attr(child, 'fldCharType');
          if (kind === 'begin') fields.push({ instruction: '', result: false, replaced: false, shown: false, form: formText(child) });
          else if (kind === 'separate' || kind === 'end') {
            const field = fields[fields.length - 1];
            if (field && !field.result) {
              field.result = true;
              field.link = /^\s*HYPERLINK\s+"([^"]+)"/i.exec(field.instruction)?.[1];
              const own = context.furniture ? fieldText(field.instruction) : null;
              if (own !== null) {
                field.replaced = true;
                if (fields.slice(0, -1).every((f) => f.result && !f.replaced)) push(own, props, link);
              }
            }
            if (kind === 'end' && field) {
              fields.pop();
              // `MACROBUTTON name words` shows its words, and saves no result either.
              const said = field.form ?? /^\s*MACROBUTTON\s+\S+\s+([^{}]+)$/i.exec(field.instruction)?.[1]?.trim();
              if (said && !field.shown && !props.hidden && showing()) push(said, props, link);
            }
          }
          break;
        }
        case 'instrText': {
          const field = fields[fields.length - 1];
          if (field && !field.result) field.instruction += textOf(child);
          break;
        }
        case 't':
          text += textOf(child);
          break;
        case 'tab':
          text += '\t';
          break;
        case 'ptab': {
          text += '\t';
          const align = TAB_ALIGN[attr(child, 'alignment') ?? 'left'];
          const leader = LEADERS[attr(child, 'leader') ?? ''];
          const at = align === 'center' ? 0.5 : align === 'end' ? 1 : 0;
          if (at > 0 && out.absolute.length < MAX_TABS) out.absolute.push({ at, part: true, align: at === 1 ? 'end' : 'center', ...(leader ? { leader } : {}) });
          break;
        }
        case 'br': {
          const kind = attr(child, 'type');
          if (kind === 'page' || kind === 'column') {
            const nothing = !text.trim() && out.runs.every((r) => !r.text.trim()) && out.pictures.length === 0;
            out.break = { type: kind === 'page' ? 'pageBreak' : 'columnBreak', before: nothing };
          } else text += '\n';
          break;
        }
        case 'cr':
          text += '\n';
          break;
        case 'noBreakHyphen':
          text += '‑';
          break;
        case 'pgNum':
          if (context.furniture) text += PAGE_NUMBER;
          break;
        case 'sym': {
          const code = parseInt(attr(child, 'char') ?? '', 16);
          const sign = Number.isFinite(code) ? symbolChar(attr(child, 'font'), code) : null;
          if (sign) text += sign;
          break;
        }
        case 'footnoteReference':
        case 'endnoteReference':
          if (!props.hidden && showing()) {
            const mark = noteMark(context, child);
            // The author's own mark is the text that follows it.
            if (on(child, 'customMarkFollows') !== true || attr(child, 'customMarkFollows') === undefined) text += mark;
          }
          break;
        case 'ruby':
          for (const r of contents(firstChild(child, 'rubyBase'), 'r').reverse()) addAll(todo, childElements(r).reverse());
          break;
        case 'drawing':
        case 'pict':
        case 'object':
          if (!props.hidden && showing()) drawing(child, context, out);
          break;
        case 'AlternateContent':
          addAll(todo, childElements(alternate(child)).reverse());
          break;
        default:
          break;
      }
    }
    flush();
  };
  // Depth-first through the inline containers, in order, without recursion;
  // each with the link it is inside.
  const todo: [XmlElement, string | undefined][] = childElements(p)
    .reverse()
    .map((node) => [node, undefined]);
  const enter = (nodes: XmlElement[], link: string | undefined) => {
    for (const child of nodes.reverse()) todo.push([child, link]);
  };
  while (todo.length > 0) {
    const [node, link] = todo.pop()!;
    switch (node.local) {
      case 'r':
        run(node, link);
        break;
      case 'fldSimple': {
        const own = context.furniture ? fieldText(attr(node, 'instr') ?? '') : null;
        if (own !== null) {
          const character = firstChild(firstChild(node, 'r'), 'rPr');
          if (showing()) push(own, merge(base, runProps(character)), link);
        } else enter(childElements(node), link);
        break;
      }
      case 'hyperlink': {
        const rel = context.rels.get(relId(node, 'id') ?? '');
        enter(childElements(node), rel?.external ? rel.target : link);
        break;
      }
      case 'oMath':
      case 'oMathPara': {
        const said = mathText(node).trim();
        if (said && showing()) push(said, base, link);
        break;
      }
      case 'bdo':
      case 'dir':
        enter(childElements(node), link);
        break;
      default:
        enter(unwrap(node) ?? [], link);
        break;
    }
  }
  if (base.bidi) isolateLtrRuns(out.runs);
  return out;
}

/** The family most of the runs' letters are set in. */
function mainFamily(runs: readonly Run[]): string | undefined {
  const weights = new Map<string, number>();
  for (const r of runs) {
    if (!r.font) continue;
    weights.set(r.font, (weights.get(r.font) ?? 0) + r.text.replace(/\s/g, '').length);
  }
  return [...weights.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

const HEADING_SIZES = [20, 16, 14, 13, 12, 11, 11, 11, 11];

/** One paragraph, read: its blocks, and what a table's cell of one text takes from it. */
interface Paragraph {
  blocks: Block[];
  runs: Run[];
  props: Props;
  /** Its words alone say it: no picture, no marker, no link, no text box. */
  plain: boolean;
}

/** Whether a colour is dark enough for "automatic" text on it to be white, as in Word. */
const isDark = (hex: string) => {
  const channel = (k: number) => parseInt(hex.slice(k, k + 2), 16);
  return channel(1) * 0.299 + channel(3) * 0.587 + channel(5) * 0.114 < 110;
};

/** A text box's blocks, on the colour of its shape. */
function boxBlocks(box: ReadParagraph['boxes'][number], context: Context, depth: number): Block[] {
  const { fill } = box;
  return flow(box.content, context, depth + 1).map((block): Block => {
    if (block.type !== 'text' || block.shade) return block;
    // White words whose shape's colour is not known here would not be seen.
    const colour = (c: string | undefined) => (fill ? (c ?? (isDark(fill) ? '#ffffff' : undefined)) : c === '#ffffff' ? undefined : c);
    const { type: _type, text, runs, ...shape } = block;
    return withRuns(
      { ...shape, type: 'text', ...(fill && fill !== '#ffffff' ? { shade: fill } : {}) },
      (runs ?? [{ text }]).map((run) => ({ ...run, color: colour(run.color) })),
    );
  });
}

/** Where a picture anchored in a header or footer stands on its page, when the text does not go round it. */
function placed(picture: Drawn, context: Context): Omit<FrameBlock, 'blocks'> | null {
  const { anchor, width, height } = picture;
  if (!anchor || !context.furniture || !width || !height) return null;
  if (!['1', 'true'].includes(attr(anchor, 'behindDoc') ?? '') && !firstChild(anchor, 'wrapNone')) return null;
  const { page, kind } = context.furniture;
  const [top, right, bottom, left] = page.margins;
  const at = (axis: 'positionH' | 'positionV', size: number, spans: Record<string, [number, number]>, usual: [number, number]) => {
    const position = firstChild(anchor, axis);
    const [from, to] = spans[attr(position, 'relativeFrom') ?? ''] ?? usual;
    const align = textOf(firstChild(position, 'align')).trim();
    if (align === 'center') return (from + to - size) / 2;
    if (['right', 'bottom', 'outside'].includes(align)) return to - size;
    return from + (align ? 0 : (number(textOf(firstChild(position, 'posOffset')).trim()) ?? 0) * EMU);
  };
  const line = kind === 'header' ? (page.header ?? top) : page.height - bottom;
  return {
    type: 'frame',
    x: at(
      'positionH',
      width,
      { page: [0, page.width], leftMargin: [0, left], rightMargin: [page.width - right, page.width] },
      [left, page.width - right],
    ),
    y: at(
      'positionV',
      height,
      { page: [0, page.height], margin: [top, page.height - bottom], topMargin: [0, top], bottomMargin: [page.height - bottom, page.height] },
      [line, line],
    ),
    width,
    height,
  };
}

/**
 * One paragraph: a text block, its pictures and text boxes after it, and a
 * page break if it has one. `depth`: how many cells and boxes it is inside.
 */
function paragraph(p: XmlElement, context: Context, depth = 0): Paragraph {
  const pPr = firstChild(p, 'pPr');
  const style = styleProps(context, attr(firstChild(pPr, 'pStyle'), 'val'));
  const props = merge(merge(context.defaults, style.props), paragraphProps(pPr));
  const heading = /^heading (\d)$/.exec(style.name);
  const level = heading ? Number(heading[1]) - 1 : style.name === 'title' ? 0 : props.outline;
  // A heading whose style gives no weight is bold, as Word's own headings are.
  const base = level !== undefined && props.bold === undefined ? { ...props, bold: true, boldCs: true } : props;
  const read = readRuns(p, base, context);
  const blocks: Block[] = [];
  if (props.pageBreakBefore) blocks.push({ type: 'pageBreak' });
  const text = read.runs.map((r) => r.text).join('');
  const drawn = read.pictures.length + read.boxes.length;
  // A break its words come after stands before them; one with no words at
  // all leaves its own empty line behind, on the page it ends.
  const leads = read.break?.before === true && (text.trim().length > 0 || drawn > 0);
  if (read.break && leads) blocks.push({ type: read.break.type });
  // A paragraph deleted with tracking, mark and all, is not there: no empty line, no number.
  const mark = firstChild(pPr, 'rPr');
  if (text.length === 0 && drawn === 0 && !read.break && (firstChild(mark, 'del') || firstChild(mark, 'moveFrom'))) {
    return { blocks, runs: [], props, plain: true };
  }
  // The paragraph takes the size most of its letters have.
  const weight = (r: Run) => r.text.replace(/\s/g, '').length;
  const sizes = new Map<number, number>();
  for (const r of read.runs) if (r.size !== undefined) sizes.set(r.size, (sizes.get(r.size) ?? 0) + weight(r));
  const size = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (level !== undefined ? HEADING_SIZES[level] : undefined);
  let listMarker: { text: string; indent?: number } | null = null;
  if (props.numId && props.numId !== '0') listMarker = marker(context, props.numId, props.ilvl ?? 0);
  const shape: Omit<TextBlock, 'text' | 'runs'> = {
    type: 'text',
    align: props.align ?? 'start',
    size: size ?? 11,
    spaceBefore: props.before ?? (level !== undefined ? 12 : 0),
    spaceAfter: props.after ?? (level !== undefined ? 6 : 0),
    keepWithNext: Boolean(props.keepNext) || level !== undefined,
  };
  if (props.bidi) shape.dir = 'rtl';
  if (props.spacing !== undefined && props.spacing > 0) shape.spacing = props.spacing;
  if (props.shade && props.shade !== '#ffffff') shape.shade = props.shade;
  const indent = props.indent ?? listMarker?.indent;
  if (indent !== undefined && indent > 0) shape.indent = indent;
  if (listMarker) {
    shape.marker = listMarker.text;
    shape.indent = Math.max(shape.indent ?? 0, (shape.size ?? 11) * 1.8);
  }
  const first = listMarker ? 0 : (props.first ?? 0);
  const typed = first !== 0 || TYPED.test(text);
  if (typed) {
    shape.typed = true;
    if (first !== 0) shape.firstIndent = first;
    if (text.includes('\t')) {
      const stops = read.absolute.length > 0 ? read.absolute : (props.tabs ?? []).filter((stop): stop is TabStop & { align: 'start' } => stop.align !== 'clear');
      if (stops.length > 0) shape.tabs = [...stops].sort((a, b) => a.at - b.at).slice(0, MAX_TABS);
      if (context.tabEvery !== 36) shape.tabEvery = context.tabEvery;
    }
  }
  const border = frameOf(props);
  if (border) {
    shape.border = border;
    context.framed = true;
  }
  if (text.length > 0 || drawn === 0 || listMarker) {
    const family = mainFamily(read.runs);
    if (family) shape.font = family;
    blocks.push(withRuns(shape, read.runs.map(({ size: _size, font: _font, rtl: _rtl, ...run }) => run)));
  }
  for (const picture of read.pictures) {
    const image: ImageBlock = {
      type: 'image',
      index: picture.index,
      align: props.align === undefined || props.align === 'justify' ? 'start' : props.align,
    };
    if (picture.width) image.width = picture.width;
    if (picture.height) image.height = picture.height;
    image.dir = props.bidi ? 'rtl' : 'ltr';
    const place = depth === 0 ? placed(picture, context) : null;
    blocks.push(place ? { ...place, blocks: [{ ...image, spaceBefore: 0, spaceAfter: 0 }] } : image);
  }
  for (const box of read.boxes) addAll(blocks, boxBlocks(box, context, depth));
  if (read.break && !leads) blocks.push({ type: read.break.type });
  const plain = drawn === 0 && !listMarker && !border && !typed && read.runs.every((r) => !r.link && !r.script && !r.highlight);
  return { blocks, runs: read.runs, props, plain };
}

/** White space that says something: a tab, blanks that push words apart or that have a line under them. */
const TYPED = /\t|\S {2,}| {2,}\S/;

/** A paragraph's frame, if it has one. */
function frameOf(props: Props): (ParagraphBorder & { between?: EdgeLine }) | undefined {
  const { border } = props;
  if (!border) return undefined;
  const [start, end] = props.bidi ? [border.right, border.left] : [border.left, border.right];
  const out: ParagraphBorder & { between?: EdgeLine } = {
    ...(border.top ? { top: border.top } : {}),
    ...(border.bottom ? { bottom: border.bottom } : {}),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(border.between ? { between: border.between } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Paragraphs one after the other with the same frame are in one, as Word
 * draws them: no line between them but the one they say (`w:between`).
 */
function framesJoined(blocks: Block[]): Block[] {
  const inside = mapInside(blocks, framesJoined);
  const key = (block: Block | undefined) =>
    block?.type === 'text' && block.border ? JSON.stringify([block.border, block.indent ?? 0, Math.min(0, block.firstIndent ?? 0), block.dir]) : undefined;
  const keys = inside.map(key);
  return inside.map((block, k): Block => {
    if (block.type !== 'text' || !block.border) return block;
    const { between, ...border }: ParagraphBorder & { between?: EdgeLine } = block.border;
    if (keys[k + 1] === keys[k]) delete border.bottom;
    if (keys[k - 1] === keys[k]) {
      delete border.top;
      if (between) border.top = between;
      border.joined = true;
    }
    return { ...block, border };
  });
}

/** The most tables and text boxes inside one another: past it, a table is read as its paragraphs. */
const MAX_NESTED = 6;

/** The paragraphs and tables of a cell or a text box, in order. */
function parts(element: XmlElement, context: Context, depth: number): (Paragraph | TableBlock)[] {
  const out: (Paragraph | TableBlock)[] = [];
  const todo = contents(element, 'p', 'tbl').reverse();
  while (todo.length > 0) {
    const node = todo.pop()!;
    if (node.local === 'p') {
      if (depth <= MAX_NESTED) out.push(paragraph(node, context, depth));
      // Text boxes in text boxes past any that Word makes.
      else context.truncated = true;
    } else if (depth < MAX_NESTED) out.push(table(node, context, depth));
    else for (const tr of contents(node, 'tr').reverse()) for (const tc of contents(tr, 'tc').reverse()) addAll(todo, contents(tc, 'p', 'tbl').reverse());
  }
  return out;
}

const isTable = (part: Paragraph | TableBlock): part is TableBlock => 'rows' in part;

/** What a cell or a text box can hold: no page starts inside it. */
const holds = (block: Block) => ['text', 'table', 'image', 'rule'].includes(block.type);

function flow(element: XmlElement, context: Context, depth: number): Block[] {
  return parts(element, context, depth).flatMap((part) => (isTable(part) ? [part] : part.blocks.filter(holds)));
}

/** The words of blocks, a line each. */
function words(blocks: readonly Block[]): string {
  return blocks
    .map((block) => {
      if (block.type === 'text') return [block.marker, blockText(block)].filter(Boolean).join(' ');
      if (block.type === 'table') return block.rows.map((row) => row.map((c) => c.text).filter(Boolean).join('  ')).join('\n');
      return '';
    })
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

/**
 * A cell of what was read in it: its text and look, and — when one text
 * cannot say it: a list, a picture, a link, a table — its blocks.
 */
function cellOf(look: Pick<TableCell, 'borders' | 'fill'>, read: readonly (Paragraph | TableBlock)[]): { cell: TableCell; size?: number } {
  let bold = 0;
  let letterCount = 0;
  let align: BlockAlign | undefined;
  let rtl: boolean | undefined;
  let size: number | undefined;
  const all: Run[] = [];
  const pieces: string[] = [];
  for (const part of read) {
    if (isTable(part)) continue;
    pieces.push(part.runs.map((r) => r.text).join(''));
    all.push(...part.runs);
    for (const r of part.runs) {
      const n = r.text.replace(/\s/g, '').length;
      letterCount += n;
      if (r.bold) bold += n;
      size ??= r.size;
    }
    align ??= part.props.align;
    rtl ??= part.props.bidi;
  }
  const cell: TableCell = { text: pieces.join('\n').replace(/\n+$/, '') };
  if (letterCount > 0 && bold * 2 > letterCount) cell.bold = true;
  if (align) cell.align = align;
  if (rtl) cell.dir = 'rtl';
  const family = mainFamily(all);
  if (family) cell.font = family;
  // The colour most of its letters are set in: a header's white on navy stays white.
  const colours = new Map<string, number>();
  for (const r of all) {
    const n = r.text.replace(/\s/g, '').length;
    colours.set(r.color ?? '', (colours.get(r.color ?? '') ?? 0) + n);
  }
  const colour = [...colours].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (colour) cell.color = colour;
  if (look.fill) cell.fill = look.fill;
  if (look.borders) cell.borders = look.borders;
  if (read.some((part) => isTable(part) || !part.plain)) {
    const blocks = read.flatMap((part) => (isTable(part) ? [part] : part.blocks.filter(holds)));
    // Word ends a cell that ends in a table with an empty paragraph.
    const last = blocks[blocks.length - 1];
    if (blocks.length > 1 && last?.type === 'text' && !last.marker && !blockText(last).trim()) blocks.pop();
    cell.blocks = blocks;
    cell.text = words(blocks);
  }
  return { cell, size };
}

/** The one table of a cell that may be laid out as columns of the table around it. */
interface Nested {
  /** Its cell, among the row's, and the column that starts at. */
  at: number;
  column: number;
  table: TableBlock;
  /** What its cell holds above it. */
  above: Paragraph[];
}

/** The most columns a row may leave out, or a cell span: Word's own limit is 63. */
const MAX_SPAN = 1000;
const spanOf = (element: XmlElement | null, usual: number) => Math.max(0, Math.min(MAX_SPAN, Math.floor(number(attr(element, 'val')) ?? usual)));

/**
 * The cells of a row, each over its columns of the grid, with the room it
 * leaves before and after them (`w:gridBefore`, `w:gridAfter`). `merging`:
 * the columns where a cell merged down starts or carries on, in the row
 * above; made this row's.
 */
function tableRow(
  tr: XmlElement,
  context: Context,
  depth: number,
  merging: Set<number>,
  lookOf: ReturnType<typeof tableCells>,
  place: Pick<Place, 'row' | 'rows'>,
): { cells: TableCell[]; sizes: number[]; nested: Nested | null } {
  const cells: TableCell[] = [];
  const sizes: number[] = [];
  const inner: Nested[] = [];
  const trPr = firstChild(tr, 'trPr');
  const above = new Set(merging);
  merging.clear();
  let column = 0;
  const room = (span: number) => {
    if (span > 0) cells.push({ text: '', bare: true, ...(span > 1 ? { span } : {}) });
    column += span;
  };
  room(spanOf(firstChild(trPr, 'gridBefore'), 0));
  const all = contents(tr, 'tc');
  for (const [k, tc] of all.entries()) {
    const tcPr = firstChild(tc, 'tcPr');
    const span = Math.max(1, spanOf(firstChild(tcPr, 'gridSpan'), 1));
    const merged = firstChild(tcPr, 'vMerge');
    // A cell that continues one above it keeps its place, empty, with no rule
    // between them; one with nothing above to continue is a cell of its own.
    const continues = merged !== null && attr(merged, 'val') !== 'restart' && above.has(column);
    if (merged) merging.add(column);
    let cell: TableCell;
    const look = lookOf({ ...place, column, end: column + span, first: k === 0, last: k === all.length - 1 }, tr, tcPr);
    if (continues) {
      cell = { text: '', mergeUp: true, ...(look.fill ? { fill: look.fill } : {}), ...(look.borders ? { borders: look.borders } : {}) };
    } else {
      // The table style sets its cells' text, under each paragraph's own style.
      const usual = context.defaults;
      context.defaults = merge(usual, look.props);
      const read = parts(tc, context, depth + 1);
      context.defaults = usual;
      const made = cellOf(look, read);
      cell = made.cell;
      if (made.size !== undefined) sizes.push(made.size);
      for (const [k, part] of read.entries()) {
        if (!isTable(part)) continue;
        const rest = read.filter((other): other is Paragraph => !isTable(other));
        const last = read.slice(k + 1).every((other) => !isTable(other) && other.plain && other.runs.every((r) => !r.text.trim()));
        // Two of them, or words under it: drawn inside the cell.
        inner.push({ at: last && rest.length === read.length - 1 ? cells.length : -1, column, table: part, above: rest });
      }
    }
    if (span > 1) cell.span = span;
    cells.push(cell);
    column += span;
  }
  room(spanOf(firstChild(trPr, 'gridAfter'), 0));
  return { cells, sizes, nested: inner.length === 1 && inner[0]!.at >= 0 ? inner[0]! : null };
}

/** The most columns a table inside a cell may add: past it, the inner table is drawn in the cell. */
const MAX_NESTED_COLUMNS = 12;

function table(tbl: XmlElement, context: Context, depth = 0): TableBlock {
  let widths = childElements(firstChild(tbl, 'tblGrid'), 'gridCol').map((col) => number(attr(col, 'w')) ?? 0);
  const rows: TableCell[][] = [];
  const sizes: number[] = [];
  const merging = new Set<number>();
  let headerRows = 0;
  let stillHeader = true;
  // For each column the file's grid has, how many more it was cut into for a table inside one of its cells.
  const extra: number[] = widths.map(() => 0);
  const columnsOver = (from: number, span: number) => extra.slice(from, from + span).reduce((a, b) => a + b, 0);
  /** A row's cells with their spans counted in the columns as they are now. */
  const widened = (cells: TableCell[]): TableCell[] => {
    let column = 0;
    return cells.map((cell) => {
      const span = cell.span ?? 1;
      const more = columnsOver(column, span);
      column += span;
      return more > 0 ? { ...cell, span: span + more } : cell;
    });
  };
  // Not the rows deleted with tracking.
  const trs = contents(tbl, 'tr').filter((tr) => !firstChild(firstChild(tr, 'trPr'), 'del'));
  const lookOf = tableCells(tbl, context);
  for (const [row, tr] of trs.entries()) {
    const trPr = firstChild(tr, 'trPr');
    if (stillHeader && on(firstChild(trPr, 'tblHeader')) === true) headerRows += 1;
    else stillHeader = false;
    const { cells, sizes: own, nested } = tableRow(tr, context, depth, merging, lookOf, { row, rows: trs.length });
    addAll(sizes, own);
    const inner = nested?.table;
    const innerColumns = inner ? Math.max(1, ...inner.rows.map((row) => row.reduce((n, c) => n + (c.span ?? 1), 0))) : 0;
    // A table inside a cell of one column: that column becomes the inner
    // table's columns for the whole table, and this row its rows, the cells
    // beside it one cell down all of them. A cell across several columns, a
    // very wide inner table, or a second inner table with other columns in
    // the same column is drawn inside its cell instead.
    const cut = nested ? (extra[nested.column] ?? 0) : 0;
    const fits =
      nested !== null &&
      (cells[nested.at]!.span ?? 1) === 1 &&
      innerColumns >= 2 &&
      innerColumns <= MAX_NESTED_COLUMNS &&
      nested.column < extra.length &&
      (cut === 0 || cut === innerColumns - 1);
    if (!nested || !inner || !fits) {
      rows.push(widened(cells));
      continue;
    }
    const host = cellOf(cells[nested.at]!, nested.above).cell;
    if (cut === 0) {
      // The rows read so far: their cell over that column is that much wider.
      const at = nested.column + columnsOver(0, nested.column);
      for (const row of rows) {
        let column = 0;
        for (const cell of row) {
          const span = cell.span ?? 1;
          if (column <= at && at < column + span) {
            cell.span = span + innerColumns - 1;
            break;
          }
          column += span;
        }
      }
      const total = widths[at] || 1;
      const given = inner.widths && inner.widths.length === innerColumns ? inner.widths : new Array<number>(innerColumns).fill(1);
      const sum = given.reduce((a, b) => a + b, 0) || 1;
      widths = [...widths.slice(0, at), ...given.map((w) => (w / sum) * total), ...widths.slice(at + 1)];
      extra[nested.column] = innerColumns - 1;
    }
    const all = widened(cells);
    const beside = (first: boolean) => {
      const copy = (cell: TableCell): TableCell =>
        first
          ? cell
          : {
              text: '',
              mergeUp: true,
              ...(cell.span ? { span: cell.span } : {}),
              ...(cell.fill ? { fill: cell.fill } : {}),
              ...(cell.bare ? { bare: true } : {}),
              ...(cell.borders ? { borders: cell.borders } : {}),
            };
      return { before: all.slice(0, nested.at).map(copy), after: all.slice(nested.at + 1).map(copy) };
    };
    let first = true;
    const add = (middle: TableCell[]) => {
      const { before, after } = beside(first);
      rows.push([...before, ...middle, ...after]);
      first = false;
    };
    // The cell's own lines, above its table; its borders go round both.
    const lines = host.blocks || host.text.trim().length > 0;
    const round: CellBorders = host.borders ?? {};
    if (lines) add([{ ...host, span: innerColumns, borders: { ...round, bottom: undefined } }]);
    for (const [k, innerRow] of inner.rows.entries()) {
      const have = innerRow.reduce((n, c) => n + (c.span ?? 1), 0);
      const middle = have < innerColumns ? [...innerRow, { text: '', span: innerColumns - have }] : innerRow;
      add(
        middle.map((cell, n): TableCell => {
          const borders: CellBorders = { ...cell.borders };
          if (k === 0 && !lines) borders.top ??= round.top;
          if (k === inner.rows.length - 1) borders.bottom ??= round.bottom;
          if (n === 0) borders.start ??= round.start;
          if (n === middle.length - 1) borders.end ??= round.end;
          return { ...cell, borders };
        }),
      );
    }
  }
  const block: TableBlock = { type: 'table', rows, ownBorders: true };
  if (widths.some((w) => w > 0)) block.widths = widths;
  if (headerRows > 0) block.headerRows = headerRows;
  if (on(firstChild(firstChild(tbl, 'tblPr'), 'bidiVisual'))) block.dir = 'rtl';
  const size = sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
  if (size !== undefined) block.size = size;
  return block;
}

/** A body's blocks, in sections: each ends with the `sectPr` that describes it. */
function body(element: XmlElement | null, context: Context): { blocks: Block[]; section: XmlElement | null }[] {
  const sections: { blocks: Block[]; section: XmlElement | null }[] = [{ blocks: [], section: null }];
  const all = contents(element, 'p', 'tbl', 'sectPr');
  // A body of hundreds of thousands of paragraphs: the first pages, and the reader told.
  if (all.length > MAX_BLOCKS) context.truncated = true;
  for (const node of all.slice(0, MAX_BLOCKS)) {
    const current = sections[sections.length - 1]!;
    if (node.local === 'p') {
      addAll(current.blocks, paragraph(node, context).blocks);
      const section = firstChild(firstChild(node, 'pPr'), 'sectPr');
      if (section) {
        current.section = section;
        sections.push({ blocks: [], section: null });
      }
    } else if (node.local === 'tbl') current.blocks.push(table(node, context));
    else current.section = node;
  }
  return sections;
}

function sectionPage(section: XmlElement | null): SourcePage | undefined {
  const size = firstChild(section, 'pgSz');
  const w = number(attr(size, 'w'));
  const h = number(attr(size, 'h'));
  if (!w || !h) return undefined;
  const margin = firstChild(section, 'pgMar');
  const side = (name: string, fallback: number) => twips(Math.abs(number(attr(margin, name)) ?? fallback));
  return {
    width: twips(w),
    height: twips(h),
    margins: [side('top', 1440), side('right', 1440), side('bottom', 1440), side('left', 1440)],
    header: side('header', 720),
    footer: side('footer', 720),
    ...pageFrame(section, twips(w), twips(h), [side('top', 1440), side('right', 1440), side('bottom', 1440), side('left', 1440)]),
  };
}

/** The frame round a section's pages (`w:pgBorders`), measured from the page's edges or from its text. */
function pageFrame(section: XmlElement | null, width: number, height: number, margins: readonly number[]): { border?: PageBorder } {
  const frame = firstChild(section, 'pgBorders');
  if (!frame) return {};
  const border: PageBorder = {};
  const fromText = attr(frame, 'offsetFrom') !== 'page';
  for (const [k, side] of (['top', 'right', 'bottom', 'left'] as const).entries()) {
    const node = firstChild(frame, side);
    const line = node && edgeLine(node);
    if (!line) continue;
    const space = fromText ? margins[k]! - (line.space ?? 0) - line.width : (line.space ?? 0);
    border[side] = { ...line, space: Math.max(0, Math.min(space, Math.min(width, height) / 3)) };
  }
  if (Object.keys(border).length === 0) return {};
  const on = attr(frame, 'display');
  if (on === 'firstPage') border.on = 'first';
  if (on === 'notFirstPage') border.on = 'notFirst';
  return { border };
}

/** The most columns a page is given: Word's own limit. */
const MAX_COLUMNS = 45;

/** A section's columns (`w:cols`), when it has more than one. */
function sectionColumns(section: XmlElement | null, page: SourcePage | undefined): Omit<ColumnsBlock, 'type' | 'blocks' | 'balance'> | null {
  const cols = firstChild(section, 'cols');
  const given = childElements(cols, 'col').slice(0, MAX_COLUMNS);
  const many = Math.min(MAX_COLUMNS, Math.floor(number(attr(cols, 'num')) ?? 1));
  const own = on(cols, 'equalWidth') === false && given.length > 0;
  const room = page ? page.width - page.margins[1] - page.margins[3] : 468;
  const gap = twips(Math.max(0, number(attr(cols, 'space')) ?? 720));
  const equal = (room - gap * (many - 1)) / many;
  const columns = own
    ? given.map((col) => ({ width: twips(Math.max(0, number(attr(col, 'w')) ?? 0)), gap: twips(Math.max(0, number(attr(col, 'space')) ?? 0)) }))
    : Array.from({ length: Math.max(0, many) }, () => ({ width: equal, gap }));
  if (columns.length < 2 || columns.some((c) => !(c.width > 0))) return null;
  return {
    columns,
    ...(on(firstChild(section, 'bidi')) ? { rtl: true } : {}),
    ...(attr(cols, 'sep') !== undefined && on(cols, 'sep') ? { line: true } : {}),
  };
}

const samePage = (a: SourcePage | undefined, b: SourcePage | undefined) =>
  !a || !b || (Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1 && a.margins.every((m, k) => Math.abs(m - b.margins[k]!) < 1) && JSON.stringify(a.border) === JSON.stringify(b.border));

function readRels(parts: Record<string, Uint8Array>, part: string): Rels {
  const rels: Rels = new Map();
  for (const rel of childElements(parseXml(partText(parts, relsPath(part)) ?? ''), 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (id && target) rels.set(id, { target, external: attr(rel, 'TargetMode') === 'External' });
  }
  return rels;
}

/** `read` with the context of another part of the package; what it left out is counted. */
function inPart<T>(part: string, context: Context, furniture: Context['furniture'], read: (own: Context) => T): T {
  const own: Context = { ...context, part, rels: readRels(context.parts, part), furniture };
  const out = read(own);
  context.leftOut = own.leftOut;
  context.truncated = own.truncated;
  context.framed ||= own.framed;
  return out;
}

/** The parts a section's headers and footers are in: `header`, `header first`, `header even`… */
type FurnitureParts = Partial<Record<string, string>>;

/** Each section's header and footer parts: a kind it does not name is the section's before it. */
function furnitureParts(sections: readonly { section: XmlElement | null }[], context: Context): FurnitureParts[] {
  const evens = on(firstChild(parseXml(partText(context.parts, 'word/settings.xml') ?? ''), 'evenAndOddHeaders')) === true;
  let known: FurnitureParts = {};
  return sections.map(({ section }) => {
    known = { ...known };
    for (const kind of ['header', 'footer']) {
      for (const reference of childElements(section, `${kind}Reference`)) {
        const rel = context.rels.get(relId(reference, 'id') ?? '');
        if (rel && !rel.external) known[`${kind} ${attr(reference, 'type') ?? 'default'}`] = resolvePart(context.part, rel.target);
      }
    }
    const used: FurnitureParts = {};
    const take = (type: string) => {
      used[type] = 'yes';
      for (const kind of ['header', 'footer']) used[`${kind} ${type}`] = known[`${kind} ${type}`];
    };
    take('default');
    if (on(firstChild(section, 'titlePg')) === true) take('first');
    if (evens) take('even');
    return used;
  });
}

/** The most letters of headers and footers handed over, all sections together. */
const MAX_FURNITURE = 8_000_000;

/**
 * Reads the headers and footers of a section as blocks; each part once for
 * a page of the same size. Null past what is handed over: the pages then
 * keep the section's before it.
 */
function furnitureReader(context: Context, usual: SourcePage | undefined): (used: FurnitureParts, page: SourcePage | undefined) => SectionBlock | null {
  const read = new Map<string, { blocks: Block[] | undefined; weight: number }>();
  const seen = new Set<string>();
  let total = 0;
  const blocksOf = (kind: 'header' | 'footer', part: string | undefined, page: SourcePage) => {
    if (part === undefined) return { blocks: undefined, weight: 0 };
    const key = [kind, part, page.width, page.height, ...page.margins].join('|');
    const known = read.get(key);
    if (known) return known;
    const root = parseXml(partText(context.parts, part) ?? '');
    const before = context.leftOut;
    // Headers are furniture: no page breaks.
    const all = root ? inPart(part, context, { page, kind }, (own) => body(root, own).flatMap((s) => s.blocks)) : [];
    if (seen.has(part)) context.leftOut = before;
    seen.add(part);
    const blocks = all.filter((b) => holds(b) || b.type === 'frame');
    // The same for every page size unless something is placed on the page.
    const other = blocks.some((b) => b.type === 'frame') ? undefined : read.get(`${kind}|${part}`);
    const made = other ?? { blocks: blocks.length > 0 ? blocks : undefined, weight: JSON.stringify(blocks).length };
    read.set(key, made);
    read.set(`${kind}|${part}`, made);
    return made;
  };
  return (used, own) => {
    const page = own ?? usual ?? { width: 595.28, height: 841.89, margins: [72, 72, 72, 72], header: 36, footer: 36 };
    let weight = 0;
    const pair = (type: string): Furniture => {
      const header = blocksOf('header', used[`header ${type}`], page);
      const footer = blocksOf('footer', used[`footer ${type}`], page);
      weight += header.weight + footer.weight;
      return { ...(header.blocks ? { header: header.blocks } : {}), ...(footer.blocks ? { footer: footer.blocks } : {}) };
    };
    const block: SectionBlock = { type: 'section', ...pair('default') };
    if (used.first) block.first = pair('first');
    if (used.even) block.even = pair('even');
    total += weight;
    if (total > MAX_FURNITURE) {
      context.truncated = true;
      return null;
    }
    return block;
  };
}

/** The footnotes and endnotes the text refers to, under a line at its end, each after its mark. */
function noteBlocks(context: Context): Block[] {
  const footnotes: Block[] = [];
  const endnotes: Block[] = [];
  const read = new Map<string, Map<string, XmlElement>>();
  // A note may refer to another: the list grows while it is read.
  for (let k = 0; k < context.notes.length; k += 1) {
    const { part, id, mark } = context.notes[k]!;
    let notes = read.get(part);
    if (!notes) {
      const root = parseXml(partText(context.parts, part) ?? '');
      notes = new Map(childElements(root).map((n) => [attr(n, 'id') ?? '', n]));
      read.set(part, notes);
    }
    const out = part === FOOTNOTES ? footnotes : endnotes;
    const note = notes.get(id);
    if (!note) continue;
    const blocks = inPart(part, context, undefined, (own) => flow(note, own, 0));
    const first = blocks[0];
    if (first?.type === 'text') {
      if (first.marker) out.push({ type: 'text', text: mark, size: first.size });
      else {
        first.marker = mark;
        first.indent = Math.max(first.indent ?? 0, (first.size ?? 10) * 2);
      }
    } else out.push({ type: 'text', text: mark });
    addAll(out, blocks);
  }
  addAll(footnotes, endnotes);
  return footnotes.length > 0 ? [{ type: 'rule' }, ...footnotes] : [];
}

const NUMERALS: Record<string, SectionBlock['numbers']> = {
  lowerRoman: 'lowerRoman',
  upperRoman: 'upperRoman',
  lowerLetter: 'lowerLetter',
  upperLetter: 'upperLetter',
  hindiNumbers: 'arabicIndic',
  arabicIndic: 'arabicIndic',
};

/** Where a section's page numbers start again, and the numerals they are in (`w:pgNumType`). */
function pageNumbers(section: XmlElement | null): Pick<SectionBlock, 'start' | 'numbers'> {
  const type = firstChild(section, 'pgNumType');
  const start = number(attr(type, 'start'));
  const numbers = NUMERALS[attr(type, 'fmt') ?? ''];
  return {
    ...(start !== undefined && start >= 0 && start < 1e6 ? { start: Math.floor(start) } : {}),
    ...(numbers ? { numbers } : {}),
  };
}

/** Points between a document's usual tab stops. */
function tabEvery(settings: string | null): number {
  const own = number(attr(firstChild(parseXml(settings ?? ''), 'defaultTabStop'), 'val'));
  // Half an inch, unless it says so; one of nothing would never move on.
  return own !== undefined && own >= 20 ? twips(own) : 36;
}

/** Whether `bytes` is a Word document: a zip with `word/document.xml`. */
export function isDocx(bytes: Uint8Array): boolean {
  return hasPart(bytes, 'word/document.xml');
}

export function readDocx(bytes: Uint8Array): ReadDocument {
  const parts = readParts(
    bytes,
    (name) =>
      name === 'word/document.xml' ||
      name === 'word/styles.xml' ||
      name === 'word/numbering.xml' ||
      name === 'word/settings.xml' ||
      name === FOOTNOTES ||
      name === ENDNOTES ||
      /^word\/(header|footer)\d*\.xml$/.test(name) ||
      /^word\/_rels\/[^/]+\.rels$/.test(name) ||
      name === 'docProps/core.xml' ||
      name === 'word/theme/theme1.xml' ||
      name === 'word/comments.xml' ||
      /^word\/diagrams\/data\d*\.xml$/.test(name) ||
      name.startsWith('word/media/'),
    (name) => name.startsWith('word/media/'),
  );
  const documentXml = partText(parts, 'word/document.xml');
  const root = documentXml ? parseXml(documentXml) : null;
  if (!root || root.local !== 'document') throw new Error('E_CREATE: not a Word document');
  const context: Context = {
    ...readStyles(partText(parts, 'word/styles.xml')),
    numbering: readNumbering(partText(parts, 'word/numbering.xml')),
    counters: new Map(),
    part: 'word/document.xml',
    rels: readRels(parts, 'word/document.xml'),
    parts,
    notes: [],
    pictures: [],
    pictureIndex: new Map(),
    leftOut: 0,
    theme: readThemeFonts(partText(parts, 'word/theme/theme1.xml')),
    tabEvery: tabEvery(partText(parts, 'word/settings.xml')),
  };
  const read = body(firstChild(root, 'body'), context);
  const parted = furnitureParts(read, context);
  const sections = read
    .map((s, k) => ({ ...s, page: sectionPage(s.section), parts: parted[k]! }))
    .filter((s, k, all) => s.blocks.length > 0 || k === all.length - 1);
  const first = sections.find((s) => s.page !== undefined)?.page;
  const furniture = furnitureReader(context, first);
  const blocks: Block[] = [];
  let current: SectionBlock = { type: 'section' };
  let opening: SectionBlock | null = null as SectionBlock | null;
  sections.forEach((s, k) => {
    if (k > 0) {
      const { page } = s;
      if (page && !samePage(page, sections[k - 1]!.page ?? first)) {
        blocks.push({
          type: 'page',
          width: page.width,
          height: page.height,
          margins: page.margins,
          header: page.header,
          footer: page.footer,
          ...(page.border ? { border: page.border } : {}),
        });
      } else if (attr(firstChild(s.section, 'type'), 'val') !== 'continuous') blocks.push({ type: 'pageBreak' });
    }
    const carried = furniture(s.parts, s.page ?? first);
    if (carried) Object.assign(carried, pageNumbers(s.section));
    // The first section's go with the document; one whose first or even pages
    // have their own, or that changes them, says so where it starts.
    const same = (kind: 'header' | 'footer') => carried?.[kind] === current[kind] && carried?.even?.[kind] === current.even?.[kind];
    const counts = carried?.start !== undefined || carried?.numbers !== current.numbers;
    if (carried && s.blocks.length > 0 && (carried.first || counts || (k === 0 ? carried.even : current.first || !same('header') || !same('footer')))) {
      blocks.push(carried);
    }
    if (carried) current = carried;
    if (k === 0) opening = carried;
    const columns = sectionColumns(s.section, s.page ?? first);
    if (!columns) {
      addAll(blocks, s.blocks);
      return;
    }
    // What goes on under them on the same page has them equally long.
    const next = sections[k + 1];
    const balance = next !== undefined && attr(firstChild(next.section, 'type'), 'val') === 'continuous';
    blocks.push({ type: 'columns', ...columns, ...(balance ? { balance } : {}), blocks: s.blocks });
  });
  while (['pageBreak', 'columnBreak'].includes(blocks[blocks.length - 1]?.type ?? '')) blocks.pop();
  addAll(blocks, noteBlocks(context));
  const joined = (list: Block[]) => (context.framed ? framesJoined(list) : list);
  const header = joined(opening?.header ?? []);
  const footer = joined(opening?.footer ?? []);
  const core = parseXml(partText(parts, 'docProps/core.xml') ?? '');
  const title = textOf(firstChild(core, 'title')).trim();
  return {
    blocks: joined(blocks),
    header: header.length > 0 ? header : undefined,
    footer: footer.length > 0 ? footer : undefined,
    pictures: context.pictures,
    title: title || undefined,
    page: first,
    picturesLeftOut: context.leftOut,
    commentsLeftOut: childElements(parseXml(partText(parts, 'word/comments.xml') ?? ''), 'comment').length,
    embeddedLeftOut: descendants(root, 'altChunk').length,
    truncated: root.truncated === true || context.truncated === true,
  };
}
