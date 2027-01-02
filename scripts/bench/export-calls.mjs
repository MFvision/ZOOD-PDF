// What "Export to Word" (layout kept) asks of the engine for each page, timed
// on the engine alone (WebAssembly, in Node). The web app's own time per page
// (scripts/bench/web.mjs, exportWordMs) less this is what the page's script
// spends: comparing the two page pictures, writing the PNG, building the file,
// and carrying the pictures between the engine's worker and the page.
//
//   node scripts/bench/export-calls.mjs <file.pdf> [pages, default 20]
//
// One JSON line: milliseconds a page for each call, as
// packages/ui/src/export/runExport.ts makes them (`layoutPages`: the page's
// lines, paragraphs and tables, its picture without text, and a second
// picture with the text when the page has paragraphs), at the scale it uses.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { core } from './make-files.mjs';

/** runExport.ts's SLIDE_SCALE: two pixels a point. */
const SCALE = 2;

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/bench/export-calls.mjs <file.pdf> [pages]');
  process.exit(2);
}
const { Document } = await core();
const doc = Document.open(new Uint8Array(readFileSync(path)));
const pages = Math.min(doc.page_count(), Number(process.argv[3] ?? 20));
const spent = {};
const time = (name, work) => {
  const start = performance.now();
  const value = work();
  spent[name] = (spent[name] ?? 0) + performance.now() - start;
  return value;
};
let pixels = 0;
for (let page = 0; page < pages; page += 1) {
  time('export.lines', () => doc.call('export.lines', JSON.stringify({ page }), []));
  time('paragraphs', () => doc.paragraphs(page));
  time('export.picture', () => doc.call('export.picture', JSON.stringify({ page, scale: SCALE, wordLines: false }), []));
  time('export.tables', () => doc.call('export.tables', JSON.stringify({ page }), []));
  const drawn = time('render_page', () => doc.render_page(page, SCALE));
  pixels += drawn.width * drawn.height;
  drawn.free();
}
const perPage = Object.fromEntries(Object.entries(spent).map(([name, ms]) => [name, Math.round((ms / pages) * 10) / 10]));
console.log(
  JSON.stringify({
    file: basename(path),
    pages,
    msPerPage: perPage,
    allMsPerPage: Math.round((Object.values(spent).reduce((a, b) => a + b, 0) / pages) * 10) / 10,
    // Each picture crosses from the worker to the page as four bytes a pixel, twice a page.
    megapixelsPerPicture: Math.round((pixels / pages / 1e6) * 100) / 100,
  }),
);
