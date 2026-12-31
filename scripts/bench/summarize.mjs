// Medians of the benchmark runs, as the tables of docs/testing/benchmarks.md,
// and (with --check) against the limits in thresholds.json.
//
//   node scripts/bench/summarize.mjs <out-dir> [--check] [--write-limits]
//
// <out-dir> holds native.jsonl (the Rust example's lines), wasm.jsonl
// (engine-wasm.mjs's lines), web.jsonl (web.mjs --out) and sizes.json
// (sizes.mjs). Any of them may be missing. With --check the exit code is 1 when
// a median is over its limit, or a step with a limit did not finish.
// --write-limits writes thresholds.json afresh from these medians: do that only
// for a change that was meant, and commit it with the change.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir || dir.startsWith('--')) {
  console.error('usage: node scripts/bench/summarize.mjs <out-dir> [--check] [--write-limits]');
  process.exit(2);
}
const check = process.argv.includes('--check');
const writeLimits = process.argv.includes('--write-limits');
const LIMITS = fileURLToPath(new URL('./thresholds.json', import.meta.url));

/** A limit is this many times today's median (the owner's brief: generous). */
const TIMES = 2;
/** Under these, a time is mostly the machine's noise, so the limit is not set lower. */
const FLOOR_ENGINE_MS = 50;
const FLOOR_WEB_MS = 1000;
/** A download weighs the same on every run, so its limit is closer: a quarter more. */
const SIZE_TIMES = 1.25;

const median = (values) => {
  const sorted = values.filter((value) => typeof value === 'number' && !Number.isNaN(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return Math.round(middle * 10) / 10;
};
const lines = (name) =>
  existsSync(join(dir, name))
    ? readFileSync(join(dir, name), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line))
    : [];
const byFile = (rows) => {
  const groups = new Map();
  for (const row of rows) groups.set(row.file, [...(groups.get(row.file) ?? []), row]);
  return groups;
};
const megabytes = (bytes) => Math.round((bytes / 1048576) * 100) / 100;
const cell = (value) => (value === null || value === undefined ? 'n/a' : String(value));
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');

const medians = { native: {}, wasm: {}, web: {} };
/** Steps that were tried and did not finish, as "kind file key": --check fails on one that has a limit. */
const unfinished = new Set();

for (const [kind, file] of [['native', 'native.jsonl'], ['wasm', 'wasm.jsonl']]) {
  const groups = byFile(lines(file));
  if (groups.size === 0) continue;
  const keys = ['openMs', 'firstPageMs', 'textAllMs', 'searchMs', 'deletePageMs', 'saveMs'];
  const memory = kind === 'wasm' ? ['wasmMemoryAfterOpenMb', 'wasmMemoryMb', 'peakRssMb'] : ['rssAfterOpenMb', 'peakRssMb'];
  const rows = [];
  for (const [name, runs] of groups) {
    const row = Object.fromEntries(keys.map((key) => [key, median(runs.map((run) => run[key]))]));
    // Memory is written down in kilobytes by both benches.
    for (const key of memory) row[key] = median(runs.map((run) => (typeof run[key.replace(/Mb$/, 'Kb')] === 'number' ? run[key.replace(/Mb$/, 'Kb')] / 1024 : null)));
    row.fileMb = megabytes(runs[0].bytes);
    row.runs = runs.length;
    medians[kind][name] = row;
    rows.push([name, runs[0].pages, row.fileMb, runs.length, ...keys.map((key) => row[key]), ...memory.map((key) => row[key])]);
  }
  console.log(`\n### Engine alone, ${kind === 'native' ? 'native (as the desktop app links it)' : 'WebAssembly (as the web app and Android run it), in Node'}\n`);
  console.log(
    table(
      [
        'File',
        'Pages',
        'MB',
        'Runs',
        'Open ms',
        'First page drawn ms',
        'Text of every page ms',
        'Search ms',
        'Delete a page ms',
        'Save ms',
        ...(kind === 'wasm' ? ['Engine memory once open MB', 'Engine memory at its peak MB', 'Whole process at its peak MB'] : ['Process memory once open MB', 'Process memory at its peak MB']),
      ],
      rows,
    ),
  );
}

const webRuns = byFile(lines('web.jsonl'));
if (webRuns.size > 0) {
  const times = ['firstPageMs', 'engineOpenMs', 'searchMs', 'organizeOpenMs', 'deletePageMs', 'doneMs', 'saveMs', 'exportWordMs'];
  const moments = ['memoryIdle', 'memoryAfterOpen', 'memoryAfterScroll', 'memoryAfterSave', 'memoryAfterExport'];
  const shown = {};
  for (const [name, runs] of webRuns) {
    const summary = { pages: runs[0].pages, fileMb: runs[0].fileMb, runs: runs.length, load: runs.map((run) => run.loadBefore) };
    shown[name] = {};
    for (const key of times) {
      // A run may leave a step out (--no-export), or try it and not finish: both are said, not hidden in the median.
      const tried = runs.filter((run) => key in run);
      const finished = tried.filter((run) => typeof run[key] === 'number');
      summary[key] = median(finished.map((run) => run[key]));
      if (finished.length < tried.length) unfinished.add(`web ${name} ${key}`);
      const tries = `${tried.length} ${tried.length === 1 ? 'try' : 'tries'}`;
      if (tried.length === 0) shown[name][key] = 'not run';
      else if (finished.length === 0) shown[name][key] = `did not finish (${tries})`;
      else if (finished.length < tried.length) shown[name][key] = `${summary[key]} (${tried.length - finished.length} of ${tries} did not finish)`;
      else if (tried.length < runs.length) shown[name][key] = `${summary[key]} (${tried.length} of ${runs.length} runs)`;
      else shown[name][key] = summary[key];
    }
    for (const moment of moments) {
      // Memory "after export" means after an export that finished.
      const from = moment === 'memoryAfterExport' ? runs.filter((run) => typeof run.exportWordMs === 'number') : runs;
      if (!from.some((run) => run[moment])) continue;
      summary[moment] = {
        jsHeapUsedMb: median(from.map((run) => run[moment]?.jsHeapUsedMb)),
        pageHoldsMb: median(from.map((run) => run[moment]?.performanceMemoryUsedMb)),
        rendererRssMb: median(from.map((run) => run[moment]?.rendererRssMb)),
      };
    }
    medians.web[name] = summary;
  }
  const all = [...webRuns.keys()];
  console.log('\n### The web app in Chrome, driven as a person drives it\n');
  console.log(
    table(
      ['File', 'Pages', 'MB', 'Runs', 'First page visible ms', 'Engine has it open ms', 'Search ms', 'Organize grid ms', 'Delete a page ms', 'Done (view has the new file) ms', 'Save ms', 'Export to Word ms', 'Load average at each run'],
      all.map((name) => {
        const summary = medians.web[name];
        return [name, summary.pages, summary.fileMb, summary.runs, ...times.map((key) => shown[name][key]), summary.load.join(', ')];
      }),
    ),
  );
  console.log("\n### Memory of the web app, MB: the page's JS heap / the heap plus the buffers the page itself holds / the whole renderer process\n");
  const round = (value) => (typeof value === 'number' ? Math.round(value) : 'n/a');
  console.log(
    table(
      ['File', 'MB', 'No file open', 'After open', 'After scrolling the whole file', 'After organize and save', 'After export to Word'],
      all.map((name) => {
        const summary = medians.web[name];
        return [
          name,
          summary.fileMb,
          ...moments.map((moment) => (summary[moment] ? `${round(summary[moment].jsHeapUsedMb)} / ${round(summary[moment].pageHoldsMb)} / ${round(summary[moment].rendererRssMb)}` : null)),
        ];
      }),
    ),
  );
}

// The search, closer: when its first results are listed, and when it is over
// (web.mjs --stop-after-search --out web-search.jsonl; newer full runs carry both too).
const searchRuns = byFile(lines('web-search.jsonl').length > 0 ? lines('web-search.jsonl') : lines('web.jsonl').filter((run) => 'searchFirstHitsMs' in run));
if (searchRuns.size > 0) {
  console.log('\n### Search in the web app, closer\n');
  console.log(
    table(
      ['File', 'Pages', 'Runs', 'Results found', 'First results listed ms', 'Search over ms', 'Load average at each run'],
      [...searchRuns].map(([name, runs]) => [
        name,
        runs[0].pages,
        runs.length,
        median(runs.map((run) => run.searchHits)),
        median(runs.map((run) => run.searchFirstHitsMs)),
        median(runs.map((run) => run.searchMs)),
        runs.map((run) => run.loadBefore).join(', '),
      ]),
    ),
  );
}

const sizes = existsSync(join(dir, 'sizes.json')) ? JSON.parse(readFileSync(join(dir, 'sizes.json'), 'utf8')) : null;
const SIZE_GROUPS = [
  ['wasm', 'WebAssembly'],
  ['js', 'Scripts'],
  ['css', 'Styles'],
  ['fonts', 'Fonts'],
  ['ocrModels', 'Reading models (OCR)'],
  ['helpMedia', "Pictures and PDFs (Help's guides and the rest)"],
];
if (sizes) {
  console.log('\n### What the web build weighs (apps/web/dist)\n');
  console.log(
    table(
      ['Part', 'Files', 'MB', 'MB gzipped'],
      [
        ...SIZE_GROUPS.filter(([key]) => sizes[key]).map(([key, label]) => [label, sizes[key].count, megabytes(sizes[key].bytes), megabytes(sizes[key].gzip)]),
        ['Everything', sizes.total.count, megabytes(sizes.total.bytes), null],
      ],
    ),
  );
  console.log('\nThe largest WebAssembly files and scripts:\n');
  console.log(table(['File', 'MB', 'MB gzipped'], [...(sizes.wasm?.largest ?? []), ...(sizes.js?.largest ?? []).slice(0, 6)].map((file) => [file.path, megabytes(file.bytes), megabytes(file.gzip)])));
}

/** The value a limit's key names: "saveMs", or "memoryAfterOpen.rendererRssMb". */
const valueAt = (measured, key) => key.split('.').reduce((at, part) => at?.[part], measured);

if (writeLimits) {
  const limit = (value, floor) => (typeof value === 'number' ? Math.ceil(Math.max(value * TIMES, floor)) : undefined);
  const limits = {
    about: `Limits for "node scripts/bench/summarize.mjs <out-dir> --check": ${TIMES} times the medians of docs/testing/benchmarks.md (a time is never limited under ${FLOOR_ENGINE_MS} ms for the engine alone or ${FLOOR_WEB_MS} ms in the browser, where it is mostly noise), and ${SIZE_TIMES} times each size of the web build. Written by "summarize.mjs --write-limits": refresh it only for a change that was meant.`,
    native: {},
    wasm: {},
    web: {},
    sizes: {},
  };
  for (const kind of ['native', 'wasm']) {
    for (const [file, row] of Object.entries(medians[kind])) {
      limits[kind][file] = {};
      for (const [key, value] of Object.entries(row)) {
        if (key === 'fileMb' || key === 'runs') continue;
        const set = limit(value, key.endsWith('Ms') ? FLOOR_ENGINE_MS : 0);
        if (set !== undefined) limits[kind][file][key] = set;
      }
    }
  }
  for (const [file, summary] of Object.entries(medians.web)) {
    limits.web[file] = {};
    for (const [key, value] of Object.entries(summary)) {
      if (key.endsWith('Ms')) {
        const set = limit(value, FLOOR_WEB_MS);
        if (set !== undefined) limits.web[file][key] = set;
      } else if (key.startsWith('memory') && value) {
        const set = limit(value.rendererRssMb, 0);
        if (set !== undefined) limits.web[file][`${key}.rendererRssMb`] = set;
      }
    }
  }
  if (sizes) {
    for (const [key] of SIZE_GROUPS.slice(0, 2)) {
      limits.sizes[`${key}.bytes`] = Math.ceil(sizes[key].bytes * SIZE_TIMES);
      limits.sizes[`${key}.gzip`] = Math.ceil(sizes[key].gzip * SIZE_TIMES);
    }
    limits.sizes['total.bytes'] = Math.ceil(sizes.total.bytes * SIZE_TIMES);
  }
  writeFileSync(LIMITS, `${JSON.stringify(limits, null, 2)}\n`);
  console.error(`\nWrote ${LIMITS}`);
}

if (check) {
  const limits = JSON.parse(readFileSync(LIMITS, 'utf8'));
  const over = [];
  let compared = 0;
  for (const kind of ['native', 'wasm', 'web']) {
    for (const [file, keys] of Object.entries(limits[kind] ?? {})) {
      const measured = medians[kind][file];
      if (!measured) continue;
      for (const [key, limit] of Object.entries(keys)) {
        const value = valueAt(measured, key);
        if (unfinished.has(`${kind} ${file} ${key}`)) over.push(`${kind} ${file} ${key}: did not finish in a run (the limit is ${limit})`);
        else if (typeof value === 'number') {
          compared += 1;
          if (value > limit) over.push(`${kind} ${file} ${key}: ${value} is over the limit of ${limit}`);
        }
      }
    }
  }
  if (sizes) {
    for (const [key, limit] of Object.entries(limits.sizes ?? {})) {
      const value = valueAt(sizes, key);
      if (typeof value !== 'number') continue;
      compared += 1;
      if (value > limit) over.push(`sizes ${key}: ${value} bytes is over the limit of ${limit}`);
    }
  }
  if (over.length > 0) {
    console.error(`\nOver the limits of thresholds.json:\n${over.join('\n')}`);
    process.exit(1);
  }
  // A check that compared nothing has proved nothing: say so, and fail, rather than pass on an empty folder.
  if (compared === 0) {
    console.error(`\nNothing to check: ${dir} holds no result that thresholds.json has a limit for.`);
    process.exit(1);
  }
  console.error(`\nAll ${compared} measured values are within the limits of thresholds.json.`);
}
