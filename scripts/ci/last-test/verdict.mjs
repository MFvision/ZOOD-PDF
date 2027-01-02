// The last test's one answer. It reads what GitHub itself says of every job of
// this run, and of the builds' own checks for the commit that is tested, and
// writes one list with one verdict. A part that did not run is never "right".
//   node verdict.mjs    (in the workflow; GH_TOKEN, COMMIT, PARTS, VERSION)
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_STEP_SUMMARY: summary, COMMIT, PARTS, VERSION, SUMS = 'sums' } = process.env;
const api = (path) => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`], { encoding: 'utf8', maxBuffer: 1e8 }));
const lines = [];
let right = true;
const say = (ok, words) => { lines.push(`${ok ? 'ok    ' : 'FAILED'}  ${words}`); if (!ok) right = false; };

/* ---- the files that were tested: one Windows installer and one disk image, the same in every job */
const sums = {};
for (const name of readdirSync(SUMS, { recursive: true }).filter((one) => String(one).endsWith('.sum'))) {
  const [kind, file, sum] = readFileSync(join(SUMS, String(name)), 'utf8').trim().split('|');
  (sums[kind] ??= new Map()).set(sum, file);
}
for (const kind of ['windows', 'mac']) {
  const seen = [...(sums[kind] ?? [])];
  say(seen.length === 1, `${kind}: ${seen.length === 1 ? `${seen[0][1]}, sha256 ${seen[0][0]}` : `${seen.length} different files were tested`}`);
}

/* ---- this run's own jobs */
for (const job of api(`actions/runs/${run}/jobs?per_page=100`).jobs) {
  if (job.status !== 'completed') continue; // this one
  // A build of a repair is never part of the full test, and only a pre-release has an update file.
  if (job.conclusion === 'skipped' && (job.name === 'build' || (job.name.startsWith('the update file') && !VERSION))) continue;
  if (job.conclusion === 'skipped' && PARTS !== 'all') lines.push(`not run ${job.name}`);
  else say(job.conclusion === 'success', `${job.name}${job.conclusion === 'success' ? '' : ` (${job.conclusion})`}`);
}

/* ---- the builds' own checks, for exactly this commit: the whole run's result, and the newest of each */
for (const [file, name] of [['ci.yml', 'CI, whole'], ['ios-compile.yml', 'iPhone and iPad'], ['desktop-store.yml', 'Store package']]) {
  const newest = api(`actions/workflows/${file}/runs?head_sha=${COMMIT}&per_page=20`).workflow_runs.sort((a, b) => b.run_number - a.run_number)[0];
  say(newest?.conclusion === 'success', `${name} at ${COMMIT.slice(0, 8)}: ${newest ? `${newest.conclusion ?? newest.status} (run ${newest.id})` : 'never run'}`);
}

/* ---- twice in a row */
const mark = `${[...(sums.windows?.keys() ?? [])].join()} ${[...(sums.mac?.keys() ?? [])].join()}`;
const passed = right && PARTS === 'all';
let twice = false;
if (passed) {
  const before = api('actions/workflows/reopen-check.yml/runs?per_page=50').workflow_runs.filter((one) => String(one.id) !== run && one.display_title.endsWith('(all)') && one.status === 'completed' && one.run_number < Number(process.env.GITHUB_RUN_NUMBER))[0];
  if (before?.conclusion === 'success') {
    try {
      execFileSync('gh', ['run', 'download', String(before.id), '--repo', repo, '--name', 'verdict', '--dir', 'before']);
      twice = JSON.parse(readFileSync('before/verdict.json', 'utf8')).mark === mark;
    } catch (error) { console.log(`the full pass before this one could not be read: ${error.message}`); }
  }
}
const verdict = !right ? 'NOT PASSED' : PARTS !== 'all' ? `the parts that ran are right (${PARTS}); this was not the full test` : twice ? 'PASSED, for the second time in a row on the same files' : 'PASSED once; the same files have to pass once more';
writeFileSync('verdict.json', JSON.stringify({ commit: COMMIT, version: VERSION, parts: PARTS, mark, passed, twice, lines }, null, 2));
const text = [`VERDICT: ${verdict}`, `commit ${COMMIT}${VERSION ? `, version ${VERSION}` : ''}`, '', ...lines].join('\n');
console.log(text);
writeFileSync(summary, `\n\`\`\`\n${text}\n\`\`\`\n`, { flag: 'a' });
process.exit(right ? 0 : 1);
