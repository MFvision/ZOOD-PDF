import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createRuntime, handleRequest } from '../core/handlers';
import type { CoreRequest } from '../core/protocol';
import type { CoreModule } from '../core/types';
import { blockText } from './blocks';
import type { Block, ImageBlock, SectionBlock, TableBlock } from './blocks';
import { DEFAULT_CREATE_OPTIONS, createPdf } from './createPdf';
import type { CreateEnvironment, CreateResult } from './createPdf';
import { readDocx } from './docx';
import { documentFaces } from './faces';

/**
 * Nothing a Word file says may be lost without a word: documents with a word
 * of its own in every place Word puts text — cells, lists in cells, content
 * controls, text boxes, notes, headers of each kind — and the PDF must say
 * each exactly once, and none that Word does not show. Made with the real
 * core (the WASM build, `pnpm build:core`; skipped without it), and checked
 * against LibreOffice's PDF of the same files when this was written.
 * `WARRAQ_DOCX_OUT` keeps the Word files and the PDFs.
 */

const root = new URL('../../../../', import.meta.url).pathname;
const wasmDir = new URL('../core-wasm/', import.meta.url);
const haveCore = existsSync(new URL('warraq_core_bg.wasm', wasmDir));

const NS = [
  ['w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'],
  ['r', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'],
  ['m', 'http://schemas.openxmlformats.org/officeDocument/2006/math'],
  ['mc', 'http://schemas.openxmlformats.org/markup-compatibility/2006'],
  ['v', 'urn:schemas-microsoft-com:vml'],
  ['o', 'urn:schemas-microsoft-com:office:office'],
  ['wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'],
  ['a', 'http://schemas.openxmlformats.org/drawingml/2006/main'],
  ['pic', 'http://schemas.openxmlformats.org/drawingml/2006/picture'],
  ['wps', 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'],
  ['wpg', 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'],
  ['c', 'http://schemas.openxmlformats.org/drawingml/2006/chart'],
]
  .map(([p, uri]) => `xmlns:${p}="${uri}"`)
  .join(' ');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A red picture, 60 by 24 pixels. */
const RED: Uint8Array = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAADwAAAAYCAIAAAApowkFAAAAMElEQVR42u3OQQkAAAgEsEty/aMYywi+hcECLNO+E2lpaWlpaWlpaWlpaWlpaenbAgqptsxDgW5vAAAAAElFTkSuQmCC'),
  (c) => c.charCodeAt(0),
);

const r = (text: string, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
const say = (text: string, props = '') => p(r(text), props);
const item = (text: string, list = 1) => say(text, `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${list}"/></w:numPr>`);
const tc = (content: string, props = '') => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${props}</w:tcPr>${content}</w:tc>`;
const tr = (cells: string, props = '') => `<w:tr>${props ? `<w:trPr>${props}</w:trPr>` : ''}${cells}</w:tr>`;
const EDGES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((e) => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('');
const tbl = (columns: number[], rows: string, props = '') =>
  `<w:tbl><w:tblPr>${props}<w:tblW w:w="${columns.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${EDGES}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${columns.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;
const sdt = (content: string) => `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

let drawings = 0;
const graphic = (id: string, cx: number, cy: number) =>
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${pic(id, cx, cy)}</a:graphicData></a:graphic>`;
const pic = (id: string, cx: number, cy: number) =>
  `<pic:pic><pic:nvPicPr><pic:cNvPr id="${(drawings += 1)}" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`;
const picture = (id: string, w = 90, h = 36) =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="${w * 12700}" cy="${h * 12700}"/><wp:docPr id="${(drawings += 1)}" name="p"/>${graphic(id, w * 12700, h * 12700)}</wp:inline></w:drawing></w:r>`;
const behind = (id: string, x: number, y: number, w: number, h: number) =>
  `<w:r><w:drawing><wp:anchor behindDoc="1" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="2" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${x * 12700}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${y * 12700}</wp:posOffset></wp:positionV><wp:extent cx="${w * 12700}" cy="${h * 12700}"/><wp:wrapNone/><wp:docPr id="${(drawings += 1)}" name="p"/>${graphic(id, w * 12700, h * 12700)}</wp:anchor></w:drawing></w:r>`;
const shape = (content: string, fill = '') =>
  `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="508000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : ''}</wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>`;
const vml = (content: string) => `<w:pict><v:shape id="s${(drawings += 1)}" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict>`;
/** A text box as Word writes it: DrawingML, and the same words again in VML for older readers. */
const textBox = (content: string, fill = '') =>
  `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="2540000" cy="508000"/><wp:docPr id="${(drawings += 1)}" name="t"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">${shape(content, fill)}</a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback>${vml(content)}</mc:Fallback></mc:AlternateContent></w:r>`;
const field = (instruction: string, result: string | null, data = '') =>
  `<w:r><w:fldChar w:fldCharType="begin">${data}</w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>${result === null ? '' : `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${r(result)}`}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

interface Extra {
  /** Header and footer parts by name: `header1` … `footer3`. */
  furniture?: Record<string, string>;
  footnotes?: Record<string, string>;
  endnotes?: Record<string, string>;
  settings?: string;
  section?: string;
  styles?: string;
  comments?: string;
  /** SmartArt's words (`word/diagrams/data1.xml`), related as `smart`. */
  smart?: string;
}

const SIZE = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

function wordFile(body: string, extra: Extra = {}): Uint8Array {
  const links = [
    `<Relationship Id="pic" Type="${REL}/image" Target="media/red.png"/>`,
    `<Relationship Id="emf" Type="${REL}/image" Target="media/old.emf"/>`,
    `<Relationship Id="web" Type="${REL}/hyperlink" Target="https://example.sa/x" TargetMode="External"/>`,
  ];
  if (extra.smart) links.push(`<Relationship Id="smart" Type="${REL}/diagramData" Target="diagrams/data1.xml"/>`);
  const own = [`<Relationship Id="num" Type="${REL}/numbering" Target="numbering.xml"/>`, `<Relationship Id="set" Type="${REL}/settings" Target="settings.xml"/>`];
  if (extra.styles) own.push(`<Relationship Id="sty" Type="${REL}/styles" Target="styles.xml"/>`);
  const types: string[] = extra.styles ? [`<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>`] : [];
  const files: Record<string, Uint8Array> = {};
  const rels = (list: string[]) => strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join('')}</Relationships>`);
  const part = (name: string, kind: string, xml: string) => {
    files[`word/${name}.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${xml}`);
    files[`word/_rels/${name}.xml.rels`] = rels(links);
    own.push(`<Relationship Id="${name}" Type="${REL}/${kind}" Target="${name}.xml"/>`);
    types.push(`<Override PartName="/word/${name}.xml" ContentType="${CT}.${kind}+xml"/>`);
  };
  for (const [name, content] of Object.entries(extra.furniture ?? {})) {
    const kind = name.startsWith('header') ? 'header' : 'footer';
    part(name, kind, `<w:${kind === 'header' ? 'hdr' : 'ftr'} ${NS}>${content}</w:${kind === 'header' ? 'hdr' : 'ftr'}>`);
  }
  for (const kind of ['footnote', 'endnote'] as const) {
    const notes = extra[`${kind}s`];
    if (!notes) continue;
    const all = Object.entries(notes).map(([id, content]) => `<w:${kind} w:id="${id}">${content}</w:${kind}>`);
    const marks = `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}><w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`;
    part(`${kind}s`, `${kind}s`, `<w:${kind}s ${NS}>${marks}${all.join('')}</w:${kind}s>`);
  }
  const level = (format: string, text: string) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="${CT}.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="${CT}.settings+xml"/>${types.join('')}</Types>`,
    ),
    '_rels/.rels': rels([`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`]),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS} mc:Ignorable=""><w:body>${body}<w:sectPr>${extra.section ?? ''}${SIZE}${extra.section?.includes('headerReference w:type="first"') ? '<w:titlePg/>' : ''}</w:sectPr></w:body></w:document>`,
    ),
    'word/_rels/document.xml.rels': rels([...links, ...own]),
    'word/numbering.xml': strToU8(
      `<w:numbering ${NS}><w:abstractNum w:abstractNumId="1">${level('decimal', '%1.')}</w:abstractNum><w:abstractNum w:abstractNumId="2">${level('bullet', '•')}</w:abstractNum><w:abstractNum w:abstractNumId="3">${level('upperRoman', '%1)')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num></w:numbering>`,
    ),
    'word/settings.xml': strToU8(`<w:settings ${NS}>${extra.settings ?? ''}</w:settings>`),
    'word/media/red.png': RED,
    'word/media/old.emf': new Uint8Array(64),
    ...files,
    ...(extra.styles ? { 'word/styles.xml': strToU8(`<w:styles ${NS}>${extra.styles}</w:styles>`) } : {}),
    ...(extra.comments ? { 'word/comments.xml': strToU8(`<w:comments ${NS}>${extra.comments}</w:comments>`) } : {}),
    ...(extra.smart ? { 'word/diagrams/data1.xml': strToU8(extra.smart) } : {}),
  });
}

interface Page {
  text: string;
  words: { text: string; x: number; y: number }[];
}
interface Made {
  result: CreateResult;
  pages: Page[];
  all: string;
  pictures: number[][][];
}

let core: Promise<CoreModule> | null = null;
function loadCore(): Promise<CoreModule> {
  core ??= (async () => {
    const module = await import(/* @vite-ignore */ new URL('warraq_core.js', wasmDir).href);
    await module.default({ module_or_path: readFileSync(new URL('warraq_core_bg.wasm', wasmDir)) });
    return module as CoreModule;
  })();
  return core;
}

/** The PDF of `docx`: its pages' text, where each line stands (y down), and where its pictures are. */
async function make(name: string, docx: Uint8Array): Promise<Made> {
  const module = await loadCore();
  const call = <T,>(op: string, args: unknown, blobs: ArrayBuffer[]) => {
    const reply = module.call_static(op, JSON.stringify(args), blobs.map((b) => new Uint8Array(b)));
    const out = { result: JSON.parse(reply.json) as T, blobs: reply.blobs.map((b) => (b as Uint8Array).slice().buffer as ArrayBuffer) };
    reply.free();
    return out;
  };
  const face = (file: string) => {
    const bytes = readFileSync(`${root}tests/fonts/${file}`);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  };
  const env: CreateEnvironment = {
    callStatic: async (op, args, blobs) => call(op, args, blobs),
    fonts: async () => [
      { name: 'Inter', bytes: face('Inter-Variable.ttf') },
      { name: 'Amiri', bytes: face('Amiri-Regular.ttf') },
    ],
  };
  const result = await createPdf([{ name: `${name}.docx`, bytes: docx.slice().buffer as ArrayBuffer }], DEFAULT_CREATE_OPTIONS, env);
  const out = process.env.WARRAQ_DOCX_OUT;
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/${name}.docx`, docx);
    writeFileSync(`${out}/${name}.zood.pdf`, new Uint8Array(result.bytes));
  }
  const runtime = createRuntime(module, { kind: 'wasm', version: module.version() });
  const ask = <T,>(request: Record<string, unknown>): T => handleRequest(runtime, { id: 0, ...request } as unknown as CoreRequest).result as T;
  const opened = ask<{ doc: number; pageCount: number }>({ kind: 'open', bytes: result.bytes.slice(0) });
  const pages: Page[] = [];
  const pictures: number[][][] = [];
  for (let k = 0; k < opened.pageCount; k += 1) {
    pages.push({ text: ask<string>({ kind: 'extract_text', doc: opened.doc, index: k }), words: [] });
    const { images } = call<{ images: { matrix: number[] }[] }>('images.list', { page: k }, [result.bytes.slice(0)]).result;
    pictures.push(images.map((i) => i.matrix));
  }
  ask({ kind: 'free', doc: opened.doc });
  return { result, pages, all: pages.map((page) => page.text).join('\n'), pictures };
}

const times = (text: string, word: string) => text.split(word).length - 1;

/** Every word of `shown` once, and none of `hidden`. */
function says(text: string, shown: string[], hidden: string[] = []) {
  expect(shown.filter((word) => times(text, word) !== 1).map((word) => `${word} x${times(text, word)}`), 'not there exactly once').toEqual([]);
  expect(hidden.filter((word) => text.includes(word)), 'there, and should not be').toEqual([]);
}

/** Every text of a document as read, headers and all. */
function everyWord(blocks: readonly Block[]): string {
  const out: string[] = [];
  const visit = (list: readonly Block[] | undefined) => {
    for (const b of list ?? []) {
      if (b.type === 'text') out.push(`${b.marker ?? ''} ${blockText(b)}`);
      else if (b.type === 'table') for (const cell of b.rows.flat()) visit(cell.blocks ?? [{ type: 'text', text: cell.text }]);
      else if (b.type === 'frame') visit(b.blocks);
    }
  };
  visit(blocks);
  return out.join('\n');
}

const deleted = (text: string) => `<w:del w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>${text}</w:delText></w:r></w:del>`;
const inserted = (content: string) => `<w:ins w:id="2" w:author="a" w:date="2026-01-01T00:00:00Z">${content}</w:ins>`;

/** A word in each place, and what a reader must find. */
const PLACES: { name: string; body: string; extra?: Extra; shown: string[]; hidden?: string[] }[] = [
  {
    name: 'cells',
    body:
      say('WBODY') +
      tbl(
        [3000, 3000, 3000],
        tr(tc(say('WCELLONE') + say('WCELLTWO') + say('WCELLTHREE')) + tc(item('WNUMA') + item('WNUMB')) + tc(item('WBULLET', 2) + say('WAFTERLIST'))) +
          sdt(tr(tc(say('WSDTROW')) + tc(say('WSDTROWB')) + tc(say('WSDTROWC')))) +
          tr(sdt(tc(say('WSDTCELL'))) + tc(sdt(say('WSDTPARA'))) + tc(p(sdt(r('WSDTRUN'))))) +
          tr(tc(p(`<w:hyperlink r:id="web">${r('WCELLLINK')}</w:hyperlink>`)) + tc(p(picture('pic')) + say('WUNDERPICTURE')) + tc(p(textBox(say('WCELLBOX'))))) +
          tr(tc(say('WROWGONE')) + tc(say('WROWGONEB')) + tc(say('WROWGONEC')), '<w:del w:id="9" w:author="a" w:date="2026-01-01T00:00:00Z"/>'),
      ) +
      p(''),
    shown: ['WBODY', 'WCELLONE', 'WCELLTWO', 'WCELLTHREE', 'WNUMA', 'WNUMB', '1.', '2.', 'WBULLET', '•', 'WAFTERLIST', 'WSDTROW\n', 'WSDTROWB', 'WSDTROWC', 'WSDTCELL', 'WSDTPARA', 'WSDTRUN', 'WCELLLINK', 'WUNDERPICTURE', 'WCELLBOX'],
    hidden: ['WROWGONE'],
  },
  {
    name: 'nested',
    body:
      // One table in a cell; two in one; one in a cell across two columns; words under one.
      tbl([4500, 4500], tr(tc(say('NLEFT')) + tc(say('NABOVE') + tbl([2000, 2000], tr(tc(say('NONEA')) + tc(say('NONEB')))) + p('')))) +
      p('') +
      tbl(
        [4500, 4500],
        tr(
          tc(tbl([2000, 2000], tr(tc(say('NTWOA')) + tc(say('NTWOB')))) + say('NBETWEEN') + tbl([4000], tr(tc(say('NTHREE')))) + p('')) +
            tc(tbl([2000, 2000], tr(tc(item('NFOURA', 3)) + tc(p(picture('pic', 40, 16)) + say('NFOURB')))) + say('NUNDER')),
        ) + tr(tc(tbl([2000, 2000], tr(tc(say('NFIVEA')) + tc(tbl([900, 900], tr(tc(say('NDEEPA')) + tc(say('NDEEPB')))) + p('')))) + p(''), '<w:gridSpan w:val="2"/>')),
      ) +
      p(''),
    shown: ['NLEFT', 'NABOVE', 'NONEA', 'NONEB', 'NTWOA', 'NTWOB', 'NBETWEEN', 'NTHREE', 'NFOURA', 'I)', 'NFOURB', 'NUNDER', 'NFIVEA', 'NDEEPA', 'NDEEPB'],
  },
  {
    name: 'text',
    body:
      p(r('TBEFORE ') + textBox(say('TBOX') + tbl([1500, 1500], tr(tc(say('TBOXCELLA')) + tc(say('TBOXCELLB')))) + p(''))) +
      p(`<w:r>${vml(say('TVMLBOX'))}</w:r>`) +
      p(r('TKEPT ') + deleted('TDELETED') + inserted(r('TINSERTED')) + `<w:moveFrom w:id="3" w:author="a" w:date="2026-01-01T00:00:00Z">${r('TMOVEDFROM')}</w:moveFrom><w:moveTo w:id="4" w:author="a" w:date="2026-01-01T00:00:00Z">${r(' TMOVEDTO')}</w:moveTo>`) +
      sdt(say('TCONTROL')) +
      `<w:customXml w:element="x">${say('TCUSTOM')}</w:customXml>` +
      p(`<w:hyperlink r:id="web">${r('TLINK')}</w:hyperlink> ${field('HYPERLINK "https://example.sa/y"', ' TFIELDLINK')}`) +
      p(field('REF bookmark \\h', 'TFIELD') + `<w:fldSimple w:instr=" DATE ">${r(' TSIMPLE')}</w:fldSimple>` + field('PAGE', ' TPAGE7')) +
      p(field('FORMDROPDOWN', null, '<w:ffData><w:name w:val="d"/><w:enabled/><w:ddList><w:result w:val="1"/><w:listEntry w:val="TCHOICEA"/><w:listEntry w:val="TCHOICEB"/></w:ddList></w:ffData>')) +
      p(field('MACROBUTTON NoMacro [TCLICK here]', null)) +
      p(r('THIDDEN', '<w:vanish/>') + r('tcapital', '<w:caps/>')) +
      p(`<m:oMath><m:sSup><m:e><m:r><m:t>TMATHX</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup><m:r><m:t>=</m:t></m:r><m:f><m:num><m:r><m:t>TTOP</m:t></m:r></m:num><m:den><m:r><m:t>TUNDER</m:t></m:r></m:den></m:f></m:oMath>`) +
      p(`<w:r><mc:AlternateContent><mc:Choice Requires="w16se"><w:sym w:font="Nothing" w:char="0001"/></mc:Choice><mc:Fallback><w:t>TFALLBACK</w:t></mc:Fallback></mc:AlternateContent></w:r>`) +
      p(
        `<w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="1016000"/><wp:docPr id="990" name="g"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1016000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1016000"/></a:xfrm></wpg:grpSpPr>${pic('pic', 508000, 203200)}${pic('pic', 508000, 203200)}${shape(say('TGROUPBOX'))}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
      ),
    shown: ['TBEFORE', 'TBOX\n', 'TBOXCELLA', 'TBOXCELLB', 'TVMLBOX', 'TKEPT', 'TINSERTED', 'TMOVEDTO', 'TCONTROL', 'TCUSTOM', 'TLINK', 'TFIELDLINK', 'TFIELD\u200b', 'TSIMPLE', 'TPAGE7', 'TCHOICEB', 'TCLICK', 'TCAPITAL', 'TMATHX^2', 'TTOP', 'TUNDER', 'TFALLBACK', 'TGROUPBOX'],
    hidden: ['TDELETED', 'TMOVEDFROM', 'THIDDEN', 'TCHOICEA', 'NoMacro', 'HYPERLINK'],
  },
  {
    name: 'notes',
    body: p(r('FBODY') + '<w:r><w:footnoteReference w:id="1"/></w:r>' + r(' FMORE') + '<w:r><w:endnoteReference w:id="1"/></w:r>') + tbl([4000], tr(tc(p(r('FCELL') + '<w:r><w:footnoteReference w:id="2"/></w:r>')))) + p(''),
    extra: {
      footnotes: { 1: p(`<w:r><w:footnoteRef/></w:r>${r(' FNOTEONE')}`), 2: p(`<w:r><w:footnoteRef/></w:r>${r(' FNOTETWO')}`), 3: say('FNOTREFERRED') },
      endnotes: { 1: p(`<w:r><w:endnoteRef/></w:r>${r(' FENDNOTE')}`) },
    },
    shown: ['FBODY[1]', 'FMORE[i]', 'FCELL[2]', 'FNOTEONE', 'FNOTETWO', 'FENDNOTE'],
    hidden: ['FNOTREFERRED'],
  },
];

for (const place of PLACES) place.shown = place.shown.map((word) => word.replace('\u200b', ' '));

describe('every word of a Word file is read once', () => {
  for (const { name, body, extra, shown, hidden } of PLACES) {
    it(name, () => {
      const doc = readDocx(wordFile(body, extra));
      says(everyWord(doc.blocks), shown.map((w) => w.trim()).filter((w) => !['WSDTROW', 'TBOX', 'TFIELD', '1.', '2.'].includes(w)), hidden);
      expect(doc.picturesLeftOut).toBe(0);
    });
  }
});

describe('rows keep to their columns', () => {
  const heads = tr(tc(say('HA')) + tc(say('HB')) + tc(say('HC')));
  const table = (rows: string, props = '') => {
    const [found] = readDocx(wordFile(tbl([2000, 3000, 4000], heads + rows, props))).blocks.filter((b): b is TableBlock => b.type === 'table');
    return found!;
  };

  it('leaves the room `gridBefore` and `gridAfter` say, with no box round it', () => {
    const { rows } = table(tr(tc(say('B')) + tc(say('C')), '<w:gridBefore w:val="1"/>') + tr(tc(say('A')), '<w:gridAfter w:val="2"/>'));
    expect(rows[1]!.map((c) => c.text)).toEqual(['', 'B', 'C']);
    expect(rows[1]!.map((c) => c.bare ?? false)).toEqual([true, false, false]);
    expect(rows[2]!.map((c) => [c.text, c.span ?? 1, c.bare ?? false])).toEqual([['A', 1, false], ['', 2, true]]);
  });

  it('counts them with cells merged across and down', () => {
    const { rows } = table(
      tr(tc(say('BC'), '<w:gridSpan w:val="2"/>'), '<w:gridBefore w:val="1"/>') +
        tr(tc(say('DOWN'), '<w:vMerge w:val="restart"/>') + tc(say('C2')), '<w:gridBefore w:val="1"/>') +
        tr(tc(say('A3')) + tc(p(''), '<w:vMerge/>') + tc(say('C3'))),
    );
    expect(rows[1]!.map((c) => [c.text, c.span ?? 1])).toEqual([['', 1], ['BC', 2]]);
    expect(rows[2]!.map((c) => c.text)).toEqual(['', 'DOWN', 'C2']);
    expect(rows[3]!.map((c) => [c.text, c.mergeUp ?? false])).toEqual([['A3', false], ['', true], ['C3', false]]);
  });

  it('keeps the words of a cell that says it carries on one that is not there', () => {
    const { rows } = table(tr(tc(say('LOST'), '<w:vMerge/>') + tc(say('B')) + tc(say('C'))));
    expect(rows[1]![0]).toMatchObject({ text: 'LOST' });
    expect(rows[1]![0]!.mergeUp).toBeUndefined();
  });

  it('bounds what a hostile row asks for', () => {
    const { rows } = table(tr(tc(say('X'), '<w:gridSpan w:val="4000000000"/>'), '<w:gridBefore w:val="4000000000"/><w:gridAfter w:val="-5"/>'));
    expect(rows[1]!.map((c) => c.span)).toEqual([1000, 1000]);
  });
});

describe('what is said when it cannot be drawn', () => {
  it('counts a picture of a kind nothing draws in a cell, and a chart', () => {
    const chart = `<w:r><w:drawing><wp:inline><wp:extent cx="99" cy="99"/><a:graphic><a:graphicData uri="x"><c:chart r:id="none"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const doc = readDocx(wordFile(tbl([4000], tr(tc(p(picture('emf')) + say('BESIDE')))) + p(chart)));
    expect(doc.picturesLeftOut).toBe(2);
  });

  it('reads tables inside tables past any that Word makes as their lines, and never runs out of stack', () => {
    let inner = say('DEEPEST');
    for (let k = 0; k < 60; k += 1) inner = say(`D${k}.`) + tbl([1000, 1000], tr(tc(inner) + tc(say(`E${k}.`))));
    const text = everyWord(readDocx(wordFile(inner)).blocks);
    says(text, ['DEEPEST', ...Array.from({ length: 60 }, (_, k) => [`D${k}.`, `E${k}.`]).flat()]);
  });
});

describe('each section’s headers and footers', () => {
  const ref = (kind: string, type: string, id: string) => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;

  it('names the first page’s and the even pages’ own, and what a later section changes', () => {
    const doc = readDocx(
      wordFile(p('<w:r><w:t>one</w:t></w:r>', `<w:sectPr>${ref('header', 'default', 'header1')}${ref('header', 'first', 'header2')}${SIZE}<w:titlePg/></w:sectPr>`) + say('two'), {
        section: ref('header', 'default', 'header3'),
        furniture: { header1: say('HDEFAULT'), header2: say('HFIRST'), header3: say('HSECOND') },
      }),
    );
    expect(everyWord(doc.header!)).toContain('HDEFAULT');
    const sections = doc.blocks.filter((b): b is SectionBlock => b.type === 'section');
    expect(sections).toHaveLength(2);
    expect(everyWord(sections[0]!.first!.header!)).toContain('HFIRST');
    expect(sections[0]!.first!.footer).toBeUndefined();
    expect(everyWord(sections[1]!.header!)).toContain('HSECOND');
    expect(sections[1]!.first).toBeUndefined();
  });
});

/** One line of a border as Word writes it. */
const line = (side: string, val = 'single', sz = 8, color = 'FF0000') => `<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${color}"/>`;
const grid = (rows: string, props = '') =>
  `<w:tbl><w:tblPr>${props}<w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${rows}</w:tbl>`;
const threeByThree = ['A', 'B', 'C'].map((row) => tr([1, 2, 3].map((k) => tc(say(`${row}${k}`))).join(''))).join('');
/** Table Grid, and a style with a ruled heading row and shaded bands, as Word's own have. */
const STYLES = `<w:style w:type="table" w:default="1" w:styleId="Normal0"><w:name w:val="Normal Table"/></w:style>
<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:basedOn w:val="Normal0"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((e) => line(e, 'single', 4, 'auto')).join('')}</w:tblBorders></w:tblPr></w:style>
<w:style w:type="table" w:styleId="Plain"><w:name w:val="Plain"/><w:basedOn w:val="Normal0"/><w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblBorders>${line('top')}${line('bottom')}</w:tblBorders></w:tblPr>
<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:tcBorders>${line('bottom', 'single', 16, '0000FF')}</w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="1F3864"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="DDEEFF"/></w:tcPr></w:tblStylePr></w:style>`;

describe('a table has the borders Word gives it', () => {
  const read = (rows: string, props = '') => {
    const [found] = readDocx(wordFile(grid(rows, props), { styles: STYLES })).blocks.filter((b): b is TableBlock => b.type === 'table');
    return found!;
  };
  /** Which sides each cell has a border on: `tbse`. */
  const sides = (t: TableBlock) => t.rows.map((row) => row.map((c) => Object.entries(c.borders ?? {}).filter(([, v]) => v).map(([k]) => k[0]).sort().join('')));

  it('has none where neither it nor its style gives any: a letterhead has no boxes', () => {
    const t = read(threeByThree);
    expect(t.ownBorders).toBe(true);
    expect(sides(t).flat().join('')).toBe('');
  });

  it('takes its style’s, black where they are automatic', () => {
    const t = read(threeByThree, '<w:tblStyle w:val="Grid"/>');
    expect(new Set(sides(t).flat())).toEqual(new Set(['best']));
    expect(t.rows[0]![0]!.borders!.top).toEqual({ color: '#000000', width: 0.5 });
  });

  it('takes a style’s heading row and bands, borders, shade and white words', () => {
    const t = read(threeByThree, '<w:tblStyle w:val="Plain"/><w:tblLook w:val="0420"/>');
    expect(sides(t)).toEqual([['bt', 'bt', 'bt'], ['', '', ''], ['b', 'b', 'b']]);
    expect(t.rows[0]![0]).toMatchObject({ bold: true, color: '#ffffff', fill: '#1f3864', borders: { bottom: { color: '#0000ff', width: 2 } } });
    expect(t.rows.map((row) => row[1]!.fill)).toEqual(['#1f3864', '#ddeeff', undefined]);
    // The table asks for neither: only the style's own two rules.
    expect(sides(read(threeByThree, '<w:tblStyle w:val="Plain"/><w:tblLook w:val="0600"/>'))).toEqual([['t', 't', 't'], ['', '', ''], ['b', 'b', 'b']]);
  });

  it('puts the table’s own over its style’s, and a cell’s over both', () => {
    const none = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((e) => line(e, 'nil')).join('');
    const bare = `<w:tblStyle w:val="Grid"/><w:tblBorders>${none}</w:tblBorders>`;
    expect(sides(read(threeByThree, bare)).flat().join('')).toBe('');
    const one = read(tr(tc(say('A'), `<w:tcBorders>${line('bottom', 'double', 400)}</w:tcBorders>`) + tc(say('B')) + tc(say('C'))), bare);
    expect(one.rows[0]![0]!.borders).toEqual({ bottom: { color: '#ff0000', width: 6 } });
    const cut = read(tr(tc(say('A'), `<w:tcBorders>${line('top', 'nil')}${line('left', 'nil')}</w:tcBorders>`) + tc(say('B')) + tc(say('C'))), '<w:tblStyle w:val="Grid"/>');
    expect(sides(cut)[0]).toEqual(['be', 'best', 'best']);
  });

  it('keeps the box round a cell whose table inside has none of its own', () => {
    const inner = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>${tr(tc(say('I1')) + tc(say('I2')))}${tr(tc(say('I3')) + tc(say('I4')))}</w:tbl>`;
    const t = read(tr(tc(say('L')) + tc(inner + p('')) + tc(say('R'))), '<w:tblStyle w:val="Grid"/>');
    expect(sides(t).map((row) => row.slice(1, 3))).toEqual([['st', 'et'], ['bs', 'be']]);
  });
});

describe('what Word does that is said or kept', () => {
  it('starts a picture with no alignment at the margin, on its paragraph’s side', () => {
    const images = readDocx(wordFile(p(picture('pic')) + p(picture('pic'), '<w:bidi/>') + p(picture('pic'), '<w:jc w:val="center"/>'))).blocks.filter((b): b is ImageBlock => b.type === 'image');
    expect(images.map((i) => [i.align, i.dir])).toEqual([['start', 'ltr'], ['start', 'rtl'], ['center', 'ltr']]);
  });

  it('says where a section’s page numbers start again and in what numerals', () => {
    const number = (props: string) => `<w:sectPr>${SIZE}<w:pgNumType ${props}/></w:sectPr>`;
    const doc = readDocx(wordFile(say('a', number('w:fmt="lowerRoman"')) + say('b', number('w:start="1"')) + say('c')));
    expect(doc.blocks.filter((b) => b.type === 'section')).toEqual([
      { type: 'section', numbers: 'lowerRoman' },
      { type: 'section', start: 1 },
    ]);
  });

  it('counts comments and files embedded whole, and keeps SmartArt’s words', () => {
    const smart = `<w:r><w:drawing><wp:inline><wp:extent cx="99" cy="99"/><a:graphic><a:graphicData uri="x"><dgm:relIds xmlns:dgm="urn:d" r:dm="smart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const doc = readDocx(
      wordFile(p(r('BEFORE') + smart) + '<w:altChunk r:id="chunk"/>', {
        comments: `<w:comment w:id="1">${say('COMMENTED')}</w:comment><w:comment w:id="2">${say('AGAIN')}</w:comment>`,
        smart: `<dgm:dataModel xmlns:dgm="urn:d" xmlns:a="urn:a"><dgm:ptLst><dgm:pt><dgm:t><a:bodyPr/><a:p><a:r><a:t>SMARTONE</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt type="pres"><dgm:t><a:p><a:endParaRPr/></a:p></dgm:t></dgm:pt><dgm:pt><dgm:t><a:p><a:r><a:t>SMARTTWO</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`,
      }),
    );
    says(everyWord(doc.blocks), ['BEFORE', 'SMARTONE', 'SMARTTWO'], ['COMMENTED']);
    expect(doc).toMatchObject({ commentsLeftOut: 2, embeddedLeftOut: 1, picturesLeftOut: 1 });
  });

  it('finds the faces of a table of 30,000 cells at once (it took minutes)', async () => {
    const cell = { text: `• ${'item '.repeat(40)}`, font: 'Cambria' };
    const table: TableBlock = { type: 'table', rows: Array.from({ length: 3000 }, () => Array.from({ length: 10 }, () => cell)) };
    const start = performance.now();
    await documentFaces({ fonts: async () => ['Amiri', 'Inter'].map((name) => ({ name, bytes: new ArrayBuffer(4) })) }, [table], [], []);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe.runIf(haveCore)('every word of a Word file is in its PDF once', () => {
  for (const { name, body, extra, shown, hidden } of PLACES) {
    it(name, { timeout: 60_000 }, async () => {
      const { result, all, pictures } = await make(name, wordFile(body, extra));
      says(`${all}\n`.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, ' \n').replace(/ \n/g, '\n'), shown.filter((w) => !['WSDTROW\n', 'TBOX\n', 'TFIELD '].includes(w)), hidden);
      expect(result.report).toMatchObject({ picturesLeftOut: 0, missingGlyphs: 0, truncated: false });
      expect(pictures.flat()).toHaveLength({ cells: 1, nested: 1, text: 2, notes: 0 }[name]!);
    });
  }

  it('draws a logo in its cell, at its size, beside the words of the next', { timeout: 60_000 }, async () => {
    const { result, all, pictures } = await make(
      'logo',
      wordFile(tbl([4500, 4500], tr(tc(p(picture('pic', 100, 40))) + tc(say('COMPANY')))) + tbl([4500, 4500], tr(tc(say('شركة')) + tc(p(picture('pic', 100, 40)))), '<w:bidiVisual/>')),
    );
    says(all, ['COMPANY']);
    expect(result.report.picturesLeftOut).toBe(0);
    const at = pictures[0]!.map(([w, , , h, x]) => [Math.round(w!), Math.abs(Math.round(h!)), Math.round(x!)]);
    // Both start at the left margin, an inch in, and the cell's own room: the second is in the last column of a right-to-left table.
    expect(at).toEqual([[100, 40, 76], [100, 40, 76]]);
  });

  it('puts the first page’s letterhead on the first page, the others on theirs, and starts the text under it', { timeout: 60_000 }, async () => {
    const ref = (kind: string, type: string, id: string) => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
    const page = '<w:r><w:br w:type="page"/></w:r>';
    const { pages, pictures } = await make(
      'headers',
      wordFile(say('PAGEONE') + p(page) + say('PAGETWO') + p(page) + say('PAGETHREE'), {
        section: ['header', 'footer'].flatMap((kind) => ['default', 'first', 'even'].map((type, n) => ref(kind, type, `${kind}${n + 1}`))).join(''),
        settings: '<w:evenAndOddHeaders/>',
        furniture: {
          header1: say('HODD'),
          header2: tbl([4500, 4500], tr(tc(p(picture('pic', 200, 80))) + tc(say('HFIRST') + say('ADDRESS')))) + p(behind('pic', 500, 20, 60, 24)),
          header3: say('HEVEN'),
          footer1: p(r('FODD ') + field('PAGE', '9')),
          footer2: say('FFIRST'),
          footer3: p(r('FEVEN ') + field('PAGE', '9')),
        },
      }),
    );
    expect(pages.map((x) => x.text.split(/\s+/).filter(Boolean).sort().join(' '))).toEqual([
      'ADDRESS FFIRST HFIRST PAGEONE',
      '2 FEVEN HEVEN PAGETWO',
      '3 FODD HODD PAGETHREE',
    ]);
    expect(pictures.map((list) => list.length)).toEqual([2, 0, 0]);
    // The logo keeps its size though the top margin is lower than it.
    expect(pictures[0]!.map(([w]) => Math.round(w!)).sort()).toEqual([200, 60]);
  });

  it('draws a letterhead with no boxes, its logo over the rows it is merged down', { timeout: 60_000 }, async () => {
    const down = '<w:vMerge/>';
    const { all, pictures, result } = await make(
      'letterhead',
      wordFile(
        grid(
          tr(tc(p(picture('pic', 100, 50)), '<w:vMerge w:val="restart"/>') + tc(say('LNAME')) + tc(say('LPHONE'))) +
            tr(tc(p(''), down) + tc(say('LSTREET')) + tc(say('LFAX'))) +
            tr(tc(p(''), down) + tc(say('LCITY')) + tc(say('LMAIL'))),
        ) + grid(threeByThree, '<w:tblStyle w:val="Plain"/><w:tblLook w:val="0420"/>') + p('') + p(picture('pic', 60, 24)) + p(picture('pic', 60, 24), '<w:bidi/>') + grid(threeByThree, '<w:tblStyle w:val="Grid"/>') + p(''),
        { styles: STYLES },
      ),
    );
    says(all, ['LNAME', 'LPHONE', 'LSTREET', 'LFAX', 'LCITY', 'LMAIL']);
    expect(result.report.pages).toBe(1);
    // The margins are an inch: a picture alone starts on its paragraph's side.
    expect(pictures[0]!.map(([, , , , x]) => Math.round(x!))).toEqual([76, 72, 463]);
  });
});
