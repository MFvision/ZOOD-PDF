// The engine's own times and memory as the web app runs it (WebAssembly, here
// in Node), on the benchmark files. The same steps as the native example
// (packages/core/warraq-core/examples/bench.rs), so the two read side by side.
//
//   node scripts/bench/engine-wasm.mjs <file.pdf> [<file.pdf> ...]
//
// One JSON line per file. Each file is measured in a process of its own, so
// its peak memory is its own.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The engine that is measured: this tree's, or that of another tree (an older version), to compare with the same script. */
const WASM_DIR = process.env.WARRAQ_BENCH_WASM ? `${process.env.WARRAQ_BENCH_WASM}/` : fileURLToPath(new URL('../../packages/ui/src/core-wasm/', import.meta.url));
const round = (ms) => Math.round(ms * 10) / 10;

async function one(path) {
  const module = await import(pathToFileURL(`${WASM_DIR}warraq_core.js`).href);
  const instance = await module.default({ module_or_path: readFileSync(`${WASM_DIR}warraq_core_bg.wasm`) });
  const bytes = new Uint8Array(readFileSync(path));
  const timed = (work) => {
    const start = performance.now();
    const value = work();
    return [value, round(performance.now() - start)];
  };
  const [doc, openMs] = timed(() => module.Document.open(bytes));
  // The engine's linear memory only grows, so each reading is the most it has needed so far.
  const wasmMemoryAfterOpenKb = Math.round(instance.memory.buffer.byteLength / 1024);
  const pages = doc.page_count();
  const [, firstPageMs] = timed(() => doc.render_page(0, 1.5).free());
  const [chars, textAllMs] = timed(() => {
    let total = 0;
    for (let i = 0; i < pages; i += 1) total += doc.extract_text(i).length;
    return total;
  });
  const [hits, searchMs] = timed(() => doc.search('الميزانية').length);
  const [, deletePageMs] = timed(() => doc.call('pages.delete', JSON.stringify({ pages: [1] }), []));
  const [saved, saveMs] = timed(() => doc.save());
  return {
    file: basename(path),
    bytes: bytes.length,
    pages,
    openMs,
    firstPageMs,
    textAllMs,
    chars,
    searchMs,
    hits,
    deletePageMs,
    saveMs,
    savedBytes: saved.length,
    wasmMemoryAfterOpenKb,
    // After every step: the engine's peak.
    wasmMemoryKb: Math.round(instance.memory.buffer.byteLength / 1024),
    peakRssKb: process.resourceUsage().maxRSS,
  };
}

if (process.argv[2] === '--one') {
  console.log(JSON.stringify(await one(process.argv[3])));
} else {
  for (const path of process.argv.slice(2)) {
    process.stdout.write(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--one', path], { encoding: 'utf8', maxBuffer: 1 << 20 }));
  }
}
