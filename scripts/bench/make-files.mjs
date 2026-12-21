// Made-up files for the lifecycle specs and the benchmarks: nothing here is a
// real document. Every PDF is written by the app's own engine (the WebAssembly
// build in packages/ui/src/core-wasm), run in Node, so the files are the kind
// the app itself makes: Arabic shaped and embedded with a ToUnicode map.
//
//   node scripts/bench/make-files.mjs <out-dir>     writes the benchmark set
//
// The functions are also imported by apps/web/e2e/lifecycle.spec.ts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WASM_DIR = join(ROOT, 'packages/ui/src/core-wasm');

let loaded = null;
/** The engine, as the web app ships it, run in Node. */
export function core() {
  loaded ??= (async () => {
    const module = await import(pathToFileURL(join(WASM_DIR, 'warraq_core.js')).href);
    await module.default({ module_or_path: readFileSync(join(WASM_DIR, 'warraq_core_bg.wasm')) });
    return module;
  })();
  return loaded;
}

const font = (name) => new Uint8Array(readFileSync(join(ROOT, 'tests/fonts', name)));

/** The word the specs and benchmarks search for: on every tenth page only. */
export const RARE_WORD = 'الميزانية';
/** A word that is on every page. */
export const COMMON_WORD = 'المستودع';

const SENTENCES = [
  'يهدف هذا التقرير التجريبي إلى وصف سير العمل في قسم المشتريات خلال الربع الحالي.',
  'تمت مراجعة جميع الطلبات الواردة من الفروع ومطابقتها مع سجلات المستودع الرئيسي.',
  'يوصي فريق المراجعة بتحديث إجراءات الاستلام وتوثيق كل شحنة فور وصولها.',
  'بلغ عدد الطلبات المنجزة 248 طلبًا، وتأخر منها 12 طلبًا لأسباب تتعلق بالتوريد.',
  'The supplier reference for this section is ZD-2026 and it is fictional.',
  'تُحفظ نسخة من هذا المستند في الأرشيف الداخلي ويُراجع محتواه كل ثلاثة أشهر.',
];

/** The heading of page `n` (one-based): unique in the file, so order can be read back. */
export const pageHeading = (n) => `الفصل ${n}: تقرير تجريبي رقم ${n}`;
/** The first body paragraph of page `n`: the one the lifecycle spec selects, copies and edits. */
export const pageParagraph = (n) => `هذه فقرة الاختبار رقم ${n} في المستند التجريبي الطويل.`;

/**
 * A made-up Arabic report of `pages` pages: a heading, a known paragraph and
 * some filler on each, the rare word on every tenth page. Returns the PDF.
 */
export async function arabicReport(pages, { paragraphs = 6, title = 'تقرير تجريبي' } = {}) {
  const { call_static } = await core();
  const blocks = [];
  for (let n = 1; n <= pages; n += 1) {
    if (n > 1) blocks.push({ type: 'pageBreak' });
    blocks.push({ type: 'text', text: pageHeading(n), size: 18, bold: true, dir: 'rtl', spaceAfter: 10 });
    blocks.push({ type: 'text', text: pageParagraph(n), size: 12, dir: 'rtl', spaceAfter: 8 });
    if (n % 10 === 0) blocks.push({ type: 'text', text: `بند ${RARE_WORD} السنوية لهذا الفصل معتمد.`, size: 12, dir: 'rtl', spaceAfter: 8 });
    for (let k = 0; k < paragraphs; k += 1) {
      const a = SENTENCES[(n + k) % SENTENCES.length];
      const b = SENTENCES[(n + k + 2) % SENTENCES.length];
      blocks.push({ type: 'text', text: `${a} ${b}`, size: 12, dir: 'auto', spaceAfter: 8 });
    }
  }
  const args = {
    page: { width: 595, height: 842, margins: [56, 56, 56, 56] },
    blocks,
    fonts: [0, 1],
    title,
    lang: 'ar',
    created: '2026-01-01T00:00:00Z',
  };
  const reply = call_static('create.document', JSON.stringify(args), [font('Amiri-Regular.ttf'), font('Amiri-Bold.ttf')]);
  const result = JSON.parse(reply.json);
  if (result.pages !== pages) throw new Error(`asked for ${pages} pages, the engine made ${result.pages}`);
  return reply.blobs[0];
}

/** A small English file, for joining to the others. */
export async function englishMemo(pages, word = 'Memo') {
  const { call_static } = await core();
  const blocks = [];
  for (let n = 1; n <= pages; n += 1) {
    if (n > 1) blocks.push({ type: 'pageBreak' });
    blocks.push({ type: 'text', text: `${word} page ${n}`, size: 20, bold: true, dir: 'ltr', spaceAfter: 10 });
    blocks.push({ type: 'text', text: `This is made-up ${word.toLowerCase()} text number ${n}, written for a test.`, size: 12, dir: 'ltr' });
  }
  const args = { page: { width: 595, height: 842, margins: [56, 56, 56, 56] }, blocks, fonts: [0], lang: 'en', created: '2026-01-01T00:00:00Z' };
  const reply = call_static('create.document', JSON.stringify(args), [font('Amiri-Regular.ttf')]);
  return reply.blobs[0];
}

/**
 * A scanned file of `pages` pages: the corpus's made-up two-page 300 dpi
 * Arabic scan, joined to itself. Pictures only, no text layer.
 */
export async function scannedFile(pages) {
  const { call_static } = await core();
  const scan = new Uint8Array(readFileSync(join(ROOT, 'tests/corpus/arabic/generated/scan-notonaskh-300dpi-skewed-jpeg.pdf')));
  const copies = Math.ceil(pages / 2);
  const reply = call_static('pages.combine', JSON.stringify({}), Array.from({ length: copies }, () => scan));
  let out = reply.blobs[0];
  if (JSON.parse(reply.json).pageCount > pages) {
    const { Document } = await core();
    const doc = Document.open(out);
    const cut = doc.call('pages.extract', JSON.stringify({ pages: Array.from({ length: pages }, (_, i) => i) }), []);
    out = cut.blobs[0];
    doc.free();
  }
  return out;
}

/** The fields of `leaveForm`, with where each sits (points from the page's top-left corner, the middle of the field). */
export const FORM_FIELDS = {
  name: { kind: 'text', at: [300, 151] },
  employeeId: { kind: 'text', at: [300, 191] },
  department: { kind: 'choice', at: [300, 231], options: ['المالية', 'الموارد البشرية', 'المشتريات'] },
  paid: { kind: 'checkbox', at: [401, 271] },
  handover: { kind: 'checkbox', at: [401, 311] },
};

/**
 * A made-up one-page Arabic leave request with real form fields: two text
 * fields, a drop-down and two tick boxes, and an empty foot for a signature.
 */
export async function leaveForm() {
  const { call_static } = await core();
  const label = (text, top) => ({
    type: 'frame', x: 420, y: top, width: 119, height: 22, anchor: 'middle',
    blocks: [{ type: 'text', text, size: 12, dir: 'rtl' }],
  });
  const blocks = [
    { type: 'text', text: 'نموذج طلب إجازة (تجريبي)', size: 20, bold: true, dir: 'rtl', align: 'center' },
    label('اسم الموظف', 140),
    label('الرقم الوظيفي', 180),
    label('القسم', 220),
    label('إجازة مدفوعة', 260),
    label('تم تسليم المهام', 300),
    { type: 'frame', x: 56, y: 620, width: 483, height: 22, blocks: [{ type: 'text', text: 'التوقيع:', size: 12, dir: 'rtl' }] },
  ];
  const made = call_static(
    'create.document',
    JSON.stringify({ page: { width: 595, height: 842, margins: [56, 56, 56, 56] }, blocks, fonts: [0, 1], lang: 'ar', created: '2026-01-01T00:00:00Z' }),
    [font('Amiri-Regular.ttf'), font('Amiri-Bold.ttf')],
  );
  // Rectangles are [x0, top, x1, bottom] in points from the page's top-left corner.
  const row = (top, x0, x1) => [x0, top, x1, top + 22];
  const fields = [
    { page: 0, kind: 'text', name: 'name', tooltip: 'اسم الموظف', rect: row(140, 190, 410), rtl: true },
    { page: 0, kind: 'text', name: 'employeeId', tooltip: 'الرقم الوظيفي', rect: row(180, 190, 410), rtl: false },
    { page: 0, kind: 'choice', name: 'department', tooltip: 'القسم', rect: row(220, 190, 410), rtl: true, options: FORM_FIELDS.department.options },
    { page: 0, kind: 'checkbox', name: 'paid', tooltip: 'إجازة مدفوعة', rect: [392, 262, 410, 280], rtl: true },
    { page: 0, kind: 'checkbox', name: 'handover', tooltip: 'تم تسليم المهام', rect: [392, 302, 410, 320], rtl: true },
  ];
  const reply = call_static('forms.create', JSON.stringify({ fields }), [made.blobs[0]]);
  if (JSON.parse(reply.json).created.length !== fields.length) throw new Error('the form was not made with every field');
  return reply.blobs[0];
}

/** The page count and each page's text, as the engine reads `bytes`. */
export async function read(bytes, password) {
  const { Document } = await core();
  const doc = password === undefined ? Document.open(bytes) : Document.open(bytes, password);
  try {
    const count = doc.page_count();
    return { pages: count, text: Array.from({ length: count }, (_, i) => doc.extract_text(i)) };
  } finally {
    doc.free();
  }
}

/** The benchmark set: text files of 10, 100, 500 and 2000 pages, and a 100-page scan. */
export const BENCH_FILES = [
  { name: 'text-10.pdf', pages: 10, kind: 'text' },
  { name: 'text-100.pdf', pages: 100, kind: 'text' },
  { name: 'text-500.pdf', pages: 500, kind: 'text' },
  { name: 'text-2000.pdf', pages: 2000, kind: 'text' },
  { name: 'scan-100.pdf', pages: 100, kind: 'scan' },
];

export async function writeBenchFiles(dir) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const file of BENCH_FILES) {
    const bytes = file.kind === 'scan' ? await scannedFile(file.pages) : await arabicReport(file.pages);
    const path = join(dir, file.name);
    writeFileSync(path, bytes);
    written.push({ ...file, path, bytes: bytes.length });
  }
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/bench/make-files.mjs <out-dir>');
    process.exit(2);
  }
  // 1,048,576 bytes to the MB, as every table of docs/testing/benchmarks.md counts.
  for (const file of await writeBenchFiles(dir)) console.log(`${file.name}\t${file.pages} pages\t${(file.bytes / 1048576).toFixed(2)} MB`);
}
