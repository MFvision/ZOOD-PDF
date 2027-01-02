import { strToU8, zipSync } from 'fflate';
import type { Zippable } from 'fflate';
import type { TextAlignment, TextDirection, TextLink } from '../core/types';
import type { ExportFont } from './paragraphs';
import { wordGrid } from './docx';
import { styledPieces } from './looks';
import { aroundLine, signed } from './numbers';
import type { Signed, Stretch } from './numbers';
import type { Outline, OwnLook, OwnRun } from './looks';
import type { LayoutTable } from './structure';
import { cleanText } from './text';
import { wordFamily } from './wordFonts';

/**
 * PowerPoint: each page a slide. Behind it, the page drawn without its text
 * — pictures, shapes, rules and fills, as they are — and on it, each
 * paragraph as a text box you can edit, where it was, in its lines, size,
 * colour and direction. A scanned page keeps its picture as it is, and its
 * recognised text rides on it invisibly, as it does in the PDF.
 *
 * Written by hand, like the other Office exports: the parts PresentationML
 * needs — one master, one blank layout, a theme — in UTF-8, zipped.
 */

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = `xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="${P}"`;

/**
 * The theme's face, and the one for text whose file names none: installed
 * with PowerPoint on Windows and macOS, with Arabic and Latin letters alike.
 */
export const PPTX_FONT = 'Arial';

/**
 * The family a text box is set in: the one the PDF names (PowerPoint sets
 * it when the computer has it, and its own stand-in when not), spelt as
 * Office spells it; Arial where the file names none.
 */
export function slideFamily(font: ExportFont | undefined): string {
  const family = font ? wordFamily(font.family) : '';
  return family.length > 0 ? family : PPTX_FONT;
}

/** English Metric Units: 12,700 to a point. */
const EMU = 12_700;
/** PowerPoint's slide sides: from one inch to 56 inches, in points. */
const SLIDE = { min: 72, max: 4032 };

/** A paragraph of a page, as a text box: where, what, and how it looked. */
export interface SlideText {
  /** Points from the page's top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The lines as they were drawn, each on a line of its own in the box. */
  lines: string[];
  direction: TextDirection;
  alignment: TextAlignment;
  /** Points. */
  size: number;
  /** Points: its largest letters, when they are larger than that. One line only. */
  largest?: number;
  /** Top of one line to the top of the next, in points; null for one line. */
  pitch: number | null;
  /** `rrggbb`. */
  color: string;
  /** A line round its letters. */
  outline?: Outline;
  /**
   * Text set up the page (a margin's "Public Disclosure Authorized"): the
   * box is written the way the text reads and turned a quarter to stand
   * where it stood.
   */
  vertical?: boolean;
  /** The face the file names for it: its family, weight and slant. */
  font?: ExportFont;
  /** Already drawn in the page's picture: kept, but not drawn again. */
  hidden?: boolean;
  /** For each of `lines`, the stretches of it that link to a web or mail address. */
  links?: TextLink[][];
  /** For each of `lines`, the stretches of it of another look. */
  runs?: OwnRun[][];
  /** For each of `lines`, its numbers that stand from the left. */
  numbers?: Stretch[][];
}

export interface Slide {
  /** The page's size in points. */
  width: number;
  height: number;
  /** The page without its text (or, for a scan, as it is), as a PNG. */
  picture: Uint8Array | null;
  texts: SlideText[];
  /** The text was invisible on the page (a scan's text layer): it stays so. */
  hiddenText: boolean;
  /** Tables set as tables where they were; their text is not among `texts`. */
  tables?: LayoutTable[];
}

function xmlText(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

function xmlAttribute(text: string): string {
  return xmlText(text).replace(/"/g, '&quot;');
}

/** A size in EMU: never below zero. */
function emu(points: number): number {
  return Math.max(0, Math.round(points * EMU));
}

/** A position in EMU: a turned box's corner may lie off the slide. */
function coordinate(points: number): number {
  return Math.round(points * EMU);
}

/**
 * The presentation's slide size, from the first page, within PowerPoint's
 * limits; and for each page how it is scaled and placed on it.
 */
export function slideSize(slides: readonly Slide[]): { width: number; height: number } {
  const first = slides[0] ?? { width: 720, height: 540 };
  const w = Math.max(1, first.width);
  const h = Math.max(1, first.height);
  const down = Math.min(1, SLIDE.max / w, SLIDE.max / h);
  const up = Math.max(1, SLIDE.min / (w * down), SLIDE.min / (h * down));
  return {
    width: Math.min(SLIDE.max, w * down * up),
    height: Math.min(SLIDE.max, h * down * up),
  };
}

/** How a page sits on a slide of `size`: scaled to fit and centred. */
function placement(slide: Slide, size: { width: number; height: number }) {
  const scale = Math.min(size.width / Math.max(1, slide.width), size.height / Math.max(1, slide.height));
  return {
    scale,
    dx: (size.width - slide.width * scale) / 2,
    dy: (size.height - slide.height * scale) / 2,
  };
}

function algn(alignment: TextAlignment, direction: TextDirection): string {
  if (alignment === 'center') return 'ctr';
  // The lines keep their breaks, so justified text is drawn as its start.
  const start = direction === 'rtl' ? 'r' : 'l';
  const end = direction === 'rtl' ? 'l' : 'r';
  return alignment === 'end' ? end : start;
}

/** A slide's links: each address once, as the relationships its runs point to. */
class SlideLinks {
  readonly uris: string[] = [];

  id(uri: string): string {
    let k = this.uris.indexOf(uri);
    if (k < 0) k = this.uris.push(uri) - 1;
    return `rIdLink${k + 1}`;
  }
}

/** How a run looks: what its properties need. */
interface RunLook {
  font?: ExportFont;
  /** Points, on the page. */
  size: number;
  color: string;
  outline?: Outline;
  direction: TextDirection;
}

/** How thick the line round outline letters is, in PowerPoint's units: half a point. */
const OUTLINE = 6350;

/**
 * A run's properties (`a:rPr`, or a paragraph's `a:endParaRPr`): its size,
 * weight, slant and colour, and the file's own family for Latin and for
 * Arabic (complex script) letters alike, so the text is set in the face it
 * had. The link comes after the faces, as the schema orders them.
 */
function runLook(look: RunLook, scale: number, hidden: boolean, links: SlideLinks): (tag: 'rPr' | 'endParaRPr', uri?: string, own?: OwnLook) => string {
  const properties = lookProperties(look, scale, hidden, links);
  return (tag, uri, own) => (own ? lookProperties({ ...look, ...own }, scale, hidden, links) : properties)(tag, uri);
}

function lookProperties(look: Omit<RunLook, 'outline'> & Pick<OwnLook, 'outline' | 'raised' | 'underline' | 'strike'>, scale: number, hidden: boolean, links: SlideLinks): (tag: 'rPr' | 'endParaRPr', uri?: string) => string {
  // To a tenth of a point: a PDF's 43.99 is the 44 its writer set, and PowerPoint shows the number.
  const size = Math.round(Math.min(400, Math.max(1, look.size * scale)) * 10) * 10;
  const own = look.outline?.fill ?? look.color;
  const line = !hidden && look.outline ? `<a:ln w="${OUTLINE}"><a:solidFill><a:srgbClr val="${look.outline.color}"/></a:solidFill></a:ln>` : '';
  const fill = hidden
    ? '<a:solidFill><a:srgbClr val="000000"><a:alpha val="0"/></a:srgbClr></a:solidFill>'
    : look.outline?.hollow && !look.outline.fill
      ? `${line}<a:noFill/>`
      : `${line}<a:solidFill><a:srgbClr val="${/^[0-9a-f]{6}$/i.test(own) ? own.toUpperCase() : '000000'}"/></a:solidFill>`;
  const font = xmlAttribute(slideFamily(look.font));
  const weight = `${(look.font?.weight ?? 400) >= 600 ? ' b="1"' : ''}${look.font?.italic ? ' i="1"' : ''}`;
  const lines = `${look.underline ? ' u="sng"' : ''}${look.strike ? ' strike="sngStrike"' : ''}`;
  const raised = look.raised ? ` baseline="${look.raised > 0 ? 30_000 : -25_000}"` : '';
  return (tag, uri) =>
    `<a:${tag} lang="${look.direction === 'rtl' ? 'ar-SA' : 'en-US'}" sz="${size}"${weight}${lines}${raised} dirty="0">${fill}<a:latin typeface="${font}"/><a:cs typeface="${font}"/>` +
    `${uri ? `<a:hlinkClick r:id="${links.id(uri)}"/>` : ''}</a:${tag}>`;
}

/** The first strong letter of `text` is a right-to-left one; null when it has none. */
function readsRtl(text: string): boolean | null {
  const strong = /[\p{L}]/u.exec(text);
  return strong ? /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(strong[0]) : null;
}

const TABLE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/table';

/**
 * A table where the page had it, as a PowerPoint table: its columns as wide
 * and its rows as tall as the page drew them, cells merged across and down
 * as they were, each cell's text in its face, size, colour, side and
 * direction. Over the page's picture it has no rules or fills of its own
 * (the picture draws the page's); with the text alone it draws both.
 */
function tableFrame(table: LayoutTable, id: number, at: ReturnType<typeof placement>, hidden: boolean, links: SlideLinks, bare: boolean): string {
  const rtl = table.direction === 'rtl';
  const columns = (rtl ? [...table.widths].reverse() : table.widths).map((w) => Math.max(1, emu(w * at.scale)));
  const edge = (side: string) =>
    bare && table.ruled
      ? `<a:${side} w="6350"><a:solidFill><a:srgbClr val="7F7F7F"/></a:solidFill></a:${side}>`
      : `<a:${side} w="0"><a:noFill/></a:${side}>`;
  const lines = `${edge('lnL')}${edge('lnR')}${edge('lnT')}${edge('lnB')}`;
  // The page's picture has the shades; without it, the cells have their own.
  const ground = (fill: string | undefined) => (bare && fill ? `${lines}<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : `${lines}<a:noFill/>`);
  const margin = emu(Math.max(0, table.margin) * at.scale);
  const empty = (attributes: string) =>
    `<a:tc${attributes}><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr marL="${margin}" marR="${margin}" marT="0" marB="0">${ground(undefined)}</a:tcPr></a:tc>`;
  const rows = wordGrid(table).map((row, r) => {
    const cells = row.map((cell) => {
      const span = cell.span > 1 ? ` gridSpan="${cell.span}"` : '';
      // The columns a wide cell covers are cells of their own, marked as merged into it.
      const covered = Array.from({ length: cell.span - 1 }, () => empty(`${'continues' in cell ? ' vMerge="1"' : ''} hMerge="1"`)).join('');
      if ('continues' in cell) return `${empty(`${span} vMerge="1"`)}${covered}`;
      const look = table.looks[r]?.[table.rows[r]!.indexOf(cell.cell)] ?? null;
      const text = cleanText(cell.cell.text).replace(/[\t\n\r]+/g, ' ').trim();
      const cellRtl = readsRtl(text) ?? rtl;
      const properties = runLook(
        { font: look?.font ?? table.font, size: look?.size ?? table.size, color: look?.color ?? '000000', outline: look?.outline, direction: cellRtl ? 'rtl' : 'ltr' },
        at.scale,
        hidden || look?.hidden === true,
        links,
      );
      const kept = text === cell.cell.text;
      const shown: Partial<Signed> & { text: string } = kept ? signed(text, cell.cell.numbers, { rtl: cellRtl }, cell.cell.links, look?.runs) : { text };
      const pieces = styledPieces(shown.text, shown.links, shown.runs).filter((piece) => piece.text.length > 0);
      const runs = pieces.map((piece) => `<a:r>${properties('rPr', piece.uri, piece.look)}<a:t>${xmlText(piece.text)}</a:t></a:r>`).join('');
      const place = look?.place.align ?? 'start';
      const side = place === 'center' ? 'ctr' : (place === 'start') !== cellRtl ? 'l' : 'r';
      const anchor = look?.place.valign === 'top' ? 't' : look?.place.valign === 'bottom' ? 'b' : 'ctr';
      const down = cell.rows > 1 ? ` rowSpan="${cell.rows}"` : '';
      // Text set against the top keeps its distance from it, as far as its line leaves room.
      const size = look?.size ?? table.size;
      const room = Math.max(0, (table.heights[r] ?? 0) - size * 1.2);
      const above = anchor === 't' ? emu(Math.min(look?.place.top ?? 0, room) * at.scale) : 0;
      return (
        `<a:tc${down}${span}><a:txBody><a:bodyPr/><a:lstStyle/>` +
        `<a:p><a:pPr algn="${side}" rtl="${cellRtl ? 1 : 0}"/>${runs}${properties('endParaRPr')}</a:p></a:txBody>` +
        `<a:tcPr marL="${margin}" marR="${margin}" marT="${above}" marB="0" anchor="${anchor}">${ground(cell.cell.fill)}</a:tcPr></a:tc>${covered}`
      );
    });
    return `<a:tr h="${Math.max(1, emu((table.heights[r] ?? 0) * at.scale))}">${cells.join('')}</a:tr>`;
  });
  const width = columns.reduce((a, b) => a + b, 0);
  const height = emu(table.heights.reduce((a, b) => a + b, 0) * at.scale);
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${coordinate(at.dx + table.left * at.scale)}" y="${coordinate(at.dy + table.top * at.scale)}"/><a:ext cx="${width}" cy="${Math.max(1, height)}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="${TABLE_URI}"><a:tbl><a:tblPr${rtl ? ' rtl="1"' : ''}/>` +
    `<a:tblGrid>${columns.map((w) => `<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>${rows.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

function textBox(text: SlideText, id: number, at: ReturnType<typeof placement>, hidden: boolean, links: SlideLinks): string {
  const rtl = text.direction === 'rtl';
  const runProperties = runLook(text, at.scale, hidden, links);
  const runs = text.lines
    .map((raw, k) => {
      const line = cleanText(raw).replace(/[\t\n]+/g, ' ');
      // Links and looks only where cleaning left the line as it was, so their places hold.
      const kept = line === raw;
      const shown: Partial<Signed> & { text: string } = kept ? signed(line, text.numbers?.[k], aroundLine(text, k), text.links?.[k], text.runs?.[k]) : { text: line };
      const pieces = styledPieces(shown.text, shown.links, shown.runs).filter((piece) => piece.text.length > 0);
      if (pieces.length === 0) pieces.push({ text: '' });
      return pieces.map((piece) => `<a:r>${runProperties('rPr', piece.uri, piece.look)}<a:t>${xmlText(piece.text)}</a:t></a:r>`).join('');
    })
    .join(`<a:br>${runProperties('rPr')}</a:br>`);
  const spacing =
    text.pitch !== null && text.pitch > 0
      ? `<a:lnSpc><a:spcPts val="${Math.round(Math.min(1584, text.pitch * at.scale) * 100)}"/></a:lnSpc>`
      : '';
  let x = at.dx + text.x * at.scale;
  let y = at.dy + text.y * at.scale;
  let [w, h] = [text.width * at.scale, text.height * at.scale];
  let turn = '';
  if (text.vertical) {
    // Unturned, the box is as long as the text and as thick as a line, about
    // the same centre; turned three quarters, it reads bottom to top.
    const [cx, cy] = [x + w / 2, y + h / 2];
    [w, h] = [h, w];
    [x, y] = [cx - w / 2, cy - h / 2];
    turn = ' rot="16200000"';
  }
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id - 2}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm${turn}><a:off x="${coordinate(x)}" y="${coordinate(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' +
    // No wrapping: the lines break where the page broke them.
    `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="${rtl ? 1 : 0}" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>` +
    `<a:p><a:pPr algn="${algn(text.alignment, text.direction)}" rtl="${rtl ? 1 : 0}">${spacing}</a:pPr>${runs}${runProperties('endParaRPr')}</a:p>` +
    '</p:txBody></p:sp>'
  );
}

function slideXml(slide: Slide, size: { width: number; height: number }, links: SlideLinks): string {
  const at = placement(slide, size);
  const picture = slide.picture
    ? '<p:pic><p:nvPicPr><p:cNvPr id="2" name="Page"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>' +
      '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
      `<p:spPr><a:xfrm><a:off x="${emu(at.dx)}" y="${emu(at.dy)}"/><a:ext cx="${emu(slide.width * at.scale)}" cy="${emu(slide.height * at.scale)}"/></a:xfrm>` +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    : '';
  const texts = slide.texts.map((text, k) => textBox(text, k + 3, at, slide.hiddenText || text.hidden === true, links)).join('');
  const tables = (slide.tables ?? [])
    .filter((table) => table.widths.length > 0 && table.rows.length > 0)
    .map((table, k) => tableFrame(table, slide.texts.length + k + 3, at, slide.hiddenText, links, slide.picture === null))
    .join('');
  return (
    `${DECLARATION}<p:sld ${NS}><p:cSld><p:spTree>` +
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
    `${picture}${tables}${texts}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
  );
}

function slideRelsXml(k: number, picture: boolean, links: SlideLinks): string {
  return (
    `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">` +
    `<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    (picture ? `<Relationship Id="rId2" Type="${REL}/image" Target="../media/page${k}.png"/>` : '') +
    links.uris.map((uri, n) => `<Relationship Id="rIdLink${n + 1}" Type="${REL}/hyperlink" Target="${xmlAttribute(uri)}" TargetMode="External"/>`).join('') +
    '</Relationships>'
  );
}

const EMPTY_TREE =
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';

function masterXml(): string {
  return (
    `${DECLARATION}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${EMPTY_TREE}</p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'
  );
}

function layoutXml(): string {
  return `${DECLARATION}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${EMPTY_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function themeXml(): string {
  const font = xmlAttribute(PPTX_FONT);
  const colour = (name: string, rgb: string) => `<a:${name}><a:srgbClr val="${rgb}"/></a:${name}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w: number) => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`;
  return (
    `${DECLARATION}<a:theme xmlns:a="${A}" name="ZOOD PDF"><a:themeElements>` +
    '<a:clrScheme name="ZOOD PDF">' +
    '<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
    colour('dk2', '1F2937') +
    colour('lt2', 'F3F4F6') +
    colour('accent1', '007AFF') +
    colour('accent2', '34C759') +
    colour('accent3', 'FF9500') +
    colour('accent4', 'AF52DE') +
    colour('accent5', 'FF3B30') +
    colour('accent6', '5AC8FA') +
    colour('hlink', '007AFF') +
    colour('folHlink', '5856D6') +
    '</a:clrScheme>' +
    `<a:fontScheme name="ZOOD PDF"><a:majorFont><a:latin typeface="${font}"/><a:ea typeface=""/><a:cs typeface="${font}"/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="${font}"/><a:ea typeface=""/><a:cs typeface="${font}"/></a:minorFont></a:fontScheme>` +
    '<a:fmtScheme name="ZOOD PDF">' +
    `<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>` +
    `<a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
    '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
    `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>` +
    '</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'
  );
}

function presentationXml(count: number, size: { width: number; height: number }, rtl: boolean): string {
  const slides = Array.from({ length: count }, (_, k) => `<p:sldId id="${256 + k}" r:id="rId${k + 2}"/>`).join('');
  return (
    `${DECLARATION}<p:presentation ${NS}${rtl ? ' rtl="1"' : ''} saveSubsetFonts="1">` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    `<p:sldIdLst>${slides}</p:sldIdLst>` +
    `<p:sldSz cx="${emu(size.width)}" cy="${emu(size.height)}"/><p:notesSz cx="6858000" cy="9144000"/>` +
    '</p:presentation>'
  );
}

function presentationRelsXml(count: number): string {
  const slides = Array.from(
    { length: count },
    (_, k) => `<Relationship Id="rId${k + 2}" Type="${REL}/slide" Target="slides/slide${k + 1}.xml"/>`,
  ).join('');
  const next = count + 2;
  return (
    `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}">` +
    `<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides}` +
    `<Relationship Id="rId${next}" Type="${REL}/presProps" Target="presProps.xml"/>` +
    `<Relationship Id="rId${next + 1}" Type="${REL}/viewProps" Target="viewProps.xml"/>` +
    `<Relationship Id="rId${next + 2}" Type="${REL}/theme" Target="theme/theme1.xml"/>` +
    `<Relationship Id="rId${next + 3}" Type="${REL}/tableStyles" Target="tableStyles.xml"/>` +
    '</Relationships>'
  );
}

function contentTypesXml(count: number): string {
  const type = (kind: string) => `application/vnd.openxmlformats-officedocument.presentationml.${kind}+xml`;
  const slides = Array.from(
    { length: count },
    (_, k) => `<Override PartName="/ppt/slides/slide${k + 1}.xml" ContentType="${type('slide')}"/>`,
  ).join('');
  return (
    `${DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    `<Override PartName="/ppt/presentation.xml" ContentType="${type('presentation.main')}"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${type('slideMaster')}"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${type('slideLayout')}"/>` +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    `<Override PartName="/ppt/presProps.xml" ContentType="${type('presProps')}"/>` +
    `<Override PartName="/ppt/viewProps.xml" ContentType="${type('viewProps')}"/>` +
    `<Override PartName="/ppt/tableStyles.xml" ContentType="${type('tableStyles')}"/>` +
    `${slides}</Types>`
  );
}

/** The .pptx: a slide for each of `slides`. */
export function buildPptx(slides: readonly Slide[]): Uint8Array<ArrayBuffer> {
  const size = slideSize(slides);
  let rtl = 0;
  let ltr = 0;
  for (const text of slides.flatMap((slide) => slide.texts)) {
    const weight = text.lines.join('').length;
    if (text.direction === 'rtl') rtl += weight;
    else ltr += weight;
  }
  const files: Zippable = {
    '[Content_Types].xml': strToU8(contentTypesXml(slides.length)),
    '_rels/.rels': strToU8(
      `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    ),
    'ppt/presentation.xml': strToU8(presentationXml(slides.length, size, rtl > ltr)),
    'ppt/_rels/presentation.xml.rels': strToU8(presentationRelsXml(slides.length)),
    'ppt/slideMasters/slideMaster1.xml': strToU8(masterXml()),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': strToU8(
      `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
    ),
    'ppt/slideLayouts/slideLayout1.xml': strToU8(layoutXml()),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': strToU8(
      `${DECLARATION}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    ),
    'ppt/theme/theme1.xml': strToU8(themeXml()),
    'ppt/presProps.xml': strToU8(`${DECLARATION}<p:presentationPr ${NS}/>`),
    'ppt/viewProps.xml': strToU8(`${DECLARATION}<p:viewPr ${NS}><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`),
    'ppt/tableStyles.xml': strToU8(
      `${DECLARATION}<a:tblStyleLst xmlns:a="${A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
    ),
  };
  slides.forEach((slide, k) => {
    const links = new SlideLinks();
    files[`ppt/slides/slide${k + 1}.xml`] = strToU8(slideXml(slide, size, links));
    files[`ppt/slides/_rels/slide${k + 1}.xml.rels`] = strToU8(slideRelsXml(k + 1, slide.picture !== null, links));
    // Already compressed: stored as they are.
    if (slide.picture) files[`ppt/media/page${k + 1}.png`] = [slide.picture, { level: 0 }];
  });
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}
