// The engine on many different files, of two versions beside each other. The
// files of make-files.mjs are plain on purpose; a repair that makes one kind of
// page slow (a form, a table, a page of a design program) shows only here.
//
//   node scripts/bench/real.mjs <out.json> [<list.txt>]      measures
//   node scripts/bench/real.mjs --compare <before.json> <after.json>
//
// The list has a path a line; without it, every PDF of the tree's tests. To
// measure another version's engine with the same files, name the folder of its
// build in WARRAQ_BENCH_WASM. Each step of a file is done three times, each on
// a file opened anew, and the quickest counts, so that a busy machine shows
// less. The steps, for the first page unless it says otherwise:
//   open   draw   read (three pages)   texts (Edit)   correct (a text, as Edit
//   asks for it)   save   word (what PDF to Word asks of the page)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WASM_DIR = process.env.WARRAQ_BENCH_WASM ? `${process.env.WARRAQ_BENCH_WASM}/` : `${ROOT}packages/ui/src/core-wasm/`;
const TIMES = 3;
/** A file that takes longer than this is done once. */
const LONG_MS = 4000;
const args = process.argv.slice(2);

if (args[0] === '--compare') {
  const [before, after] = args.slice(1, 3).map((path) => JSON.parse(readFileSync(path, 'utf8')));
  const steps = [...new Set(Object.values(before).flatMap((one) => Object.keys(one)))].filter((step) => step !== 'error' && step !== 'refused');
  for (const step of steps) {
    const both = Object.keys(before).filter((file) => before[file][step] !== undefined && after[file]?.[step] !== undefined);
    const sum = (of) => Math.round(both.reduce((all, file) => all + of[file][step], 0));
    const ratios = both.filter((file) => before[file][step] >= 2).map((file) => after[file][step] / before[file][step]);
    const middle = ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)];
    const refused = (of) => Object.values(of).filter((one) => one.refused?.[step]).length;
    console.log(`${step} (refused for ${refused(before)} files before, ${refused(after)} after): ${both.length} files, ${sum(before)} ms before, ${sum(after)} ms after; the middle file takes ${middle?.toFixed(2)} times as long`);
    const slower = both.filter((file) => after[file][step] > 1.3 * before[file][step] && after[file][step] - before[file][step] > 15);
    slower.sort((a, b) => after[b][step] - before[b][step] - (after[a][step] - before[a][step]));
    for (const file of slower.slice(0, 12)) console.log(`   ${before[file][step]} to ${after[file][step]} ms  ${file}`);
    if (slower.length > 12) console.log(`   and ${slower.length - 12} more`);
  }
  const opens = (of) => Object.values(of).filter((one) => one.error === undefined).length;
  console.log(`files that open: ${opens(before)} before, ${opens(after)} after`);
} else {
  const files = args[1]
    ? readFileSync(args[1], 'utf8').split('\n').filter(Boolean)
    : execFileSync('git', ['ls-files', '-z', 'tests', 'packages', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 24 })
        .split('\0')
        .filter((path) => path.endsWith('.pdf'));
  const engine = await import(pathToFileURL(`${WASM_DIR}warraq_core.js`).href);
  engine.initSync({ module: readFileSync(`${WASM_DIR}warraq_core_bg.wasm`) });
  const font = new Uint8Array(readFileSync(`${ROOT}tests/fonts/Amiri-Regular.ttf`));

  const once = (bytes) => {
    const took = {};
    const step = (name, work) => {
      const from = performance.now();
      let value;
      try {
        value = work();
      } catch (error) {
        // A refusal is quick, and its time says nothing beside that of the work itself.
        (took.refused ??= {})[name] = String(error).slice(0, 60);
        return undefined;
      }
      took[name] = Math.round((performance.now() - from) * 10) / 10;
      return value;
    };
    let doc;
    const from = performance.now();
    try {
      doc = engine.Document.open(bytes, undefined);
    } catch (error) {
      return { error: String(error).slice(0, 60) };
    }
    took.open = Math.round((performance.now() - from) * 10) / 10;
    const ask = (op, args, blobs = []) => doc.call(op, JSON.stringify(args), blobs);
    step('draw', () => doc.render_page(0, 1.5).free());
    step('read', () => {
      for (let page = 0; page < Math.min(3, doc.page_count()); page += 1) doc.extract_text(page);
    });
    step('word', () => {
      ask('export.lines', { page: 0 });
      ask('export.tables', { page: 0 });
    });
    const texts = step('texts', () => doc.paragraphs(0).map((one) => one.text)) ?? [];
    // The longest text of the page: a word more in it.
    const para = texts.reduce((best, text, at) => (text.length > (texts[best]?.length ?? -1) ? at : best), 0);
    if (texts.length > 0) {
      const text = `${texts[para]} ok`;
      step('correct', () => doc.replace_paragraph(0, para, text, font.slice()));
      step('save', () => doc.save());
    }
    doc.free();
    return took;
  };

  const out = {};
  for (const file of files) {
    const bytes = new Uint8Array(readFileSync(file.startsWith('/') ? file : `${ROOT}${file}`));
    const began = performance.now();
    for (let time = 0; time < TIMES; time += 1) {
      const took = once(bytes);
      const best = (out[file] ??= took);
      for (const [name, ms] of Object.entries(took)) if (typeof ms === 'number') best[name] = Math.min(best[name] ?? ms, ms);
      if (performance.now() - began > LONG_MS) break;
    }
  }
  writeFileSync(args[0], JSON.stringify(out));
  console.log(`${files.length} files`);
}
