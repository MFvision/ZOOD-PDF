// Every scripted check of Ask ZOOD, one after another: the island's list, its ticks and limits, a
// request spoken, typed and tapped, the request history in Settings, the model chosen again after
// this computer could not carry it, and the look chosen in Settings on the island, the bubble, the
// pointer and the glow (`ask-*.mjs`, with the desktop host stood in for by `askHost.mjs` and the
// model's replies scripted).
//
// `pnpm --filter @warraq/web e2e:ask` builds the desktop interface into a folder of its own first
// (so the web build in `dist`, which the click-through suite and the published site use, is left as
// it is) and then runs this. GitHub runs it on every pull request. Pictures go to the folder named
// as the first argument, if one is.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
/** Where `e2e:ask` builds the desktop interface. */
const built = process.env.ASK_DIST ?? join(here, '..', 'node_modules', '.cache', 'ask-island');
if (!existsSync(join(built, 'index.html'))) {
  console.error(`no built interface in ${built}: run \`pnpm --filter @warraq/web e2e:ask\`, which builds it first`);
  process.exit(1);
}

const scripts = ['ask-list', 'ask-island', 'ask-tap', 'ask-stop', 'ask-truth', 'ask-answers', 'ask-words', 'ask-history', 'ask-model', 'ask-theme'];
const pictures = process.argv[2] ?? null;
const failed = [];
for (const script of scripts) {
  console.log(`\n== ${script}`);
  const done = spawnSync(process.execPath, [join(here, `${script}.mjs`), ...(pictures ? [join(pictures, script)] : [])], {
    stdio: 'inherit',
    env: { ...process.env, ASK_DIST: built },
    // A script that hangs is a failure, not a run that never ends.
    timeout: 6 * 60_000,
  });
  if (done.status !== 0) failed.push(`${script}${done.error ? ` (${done.error.message})` : ''}`);
}
if (failed.length) {
  console.error(`\nAsk ZOOD's scripted checks failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nAsk ZOOD's scripted checks: all ${scripts.length} scripts passed`);
