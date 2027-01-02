// The app of several versions beside each other, for the last look before a
// release: each round takes the versions in turn, so that a machine that grows
// slower or warmer does so for all of them, and nothing runs beside them.
//
//   LANG=C.UTF-8 node scripts/bench/versions.mjs <files-dir> <out-dir> <rounds> <name>=<dist> [<name>=<dist> …]
//   node scripts/bench/versions.mjs --table <out-dir> <name> [<name> …]
//
// The first version named is what the others are held against. A build of an
// older version is made in a worktree of its own (`pnpm build:core`, then the
// web app); its `apps/web/dist` is what is named here. The table gives the
// middle of the rounds, and marks what the last version does clearly slower
// (or heavier) than the first. About fifty minutes a round for three versions.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SCRIPTS = [['web', '--no-export'], ['change'], ['day', '--parts', 'start,one,tabs']];
/** Slower by this share, and by this much (ms or MB), before it is called slower: below it is the noise of the rounds. */
const [SHARE, MUCH] = [1.15, 40];
const LEFT_OUT = /^(run|pages|fileMb|load\w*|savedMb|found|searchHits|frames\.count)$|browserAll|performance|jsHeapTotal|renderers$/;

function* numbers(row, path = '') {
  for (const [key, value] of Object.entries(row)) {
    if (value && typeof value === 'object') yield* numbers(value, `${path}${key}.`);
    else if (typeof value === 'number') yield [path + key, value];
  }
}

const middle = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

function table(out, names) {
  const rows = new Map();
  for (const [script] of SCRIPTS) {
    for (const name of names) {
      const path = join(out, `${script}-${name}.jsonl`);
      if (!existsSync(path)) continue;
      for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
        const row = JSON.parse(line);
        for (const [key, value] of numbers(row)) {
          if (LEFT_OUT.test(key)) continue;
          const at = [script, row.part ?? '', row.file ?? '', key].join(' ');
          if (!rows.has(at)) rows.set(at, {});
          (rows.get(at)[name] ??= []).push(value);
        }
      }
    }
  }
  console.log(['', ...names].join('\t'));
  for (const [at, by] of rows) {
    const middles = names.map((name) => (by[name] ? middle(by[name]) : undefined));
    const [first, last] = [middles[0], middles.at(-1)];
    const slower = first !== undefined && last !== undefined && last > first * SHARE && last - first > MUCH;
    console.log([at, ...middles.map((value) => (value === undefined ? '-' : Math.round(value))), ...(slower ? [`<<< ${by[names[0]]} against ${by[names.at(-1)]}`] : [])].join('\t'));
  }
}

const args = process.argv.slice(2);
if (args[0] === '--table' && args.length > 2) {
  table(args[1], args.slice(2));
} else {
  const [files, out, rounds, ...versions] = args;
  if (!versions.length || !(Number(rounds) > 0)) throw new Error('say the files, the folder for the results, how many rounds, and <name>=<dist> for each version');
  mkdirSync(out, { recursive: true });
  const named = versions.map((one) => [one.slice(0, one.indexOf('=')), resolve(one.slice(one.indexOf('=') + 1))]);
  for (const [name, dist] of named) if (!name || !existsSync(join(dist, 'index.html'))) throw new Error(`no web build for "${name}" in ${dist}`);
  for (let round = 1; round <= Number(rounds); round += 1) {
    for (const [name, dist] of named) {
      for (const [script, ...more] of SCRIPTS) {
        const note = `${new Date().toISOString()} round ${round} ${name} ${script}, load before ${loadavg()[0].toFixed(1)}`;
        console.log(note);
        const ran = spawnSync(process.execPath, [join(HERE, `${script}.mjs`), files, ...more, '--runs', '1', '--out', join(out, `${script}-${name}.jsonl`)], {
          env: { ...process.env, WARRAQ_BENCH_DIST: dist },
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        appendFileSync(join(out, 'versions.log'), `${note}${ran.status === 0 ? '' : ' FAILED'}\n`);
      }
    }
  }
  table(out, named.map(([name]) => name));
}
