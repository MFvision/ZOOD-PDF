import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The browser tests drive `apps/web/dist`, which nothing here builds, with the
 * engine that was in `packages/ui/src/core-wasm` when it was built. Both are
 * git-ignored. So a run could pass or fail on yesterday's code, or on the
 * stand-in engine the interface quietly falls back to (`core/loadModule.ts`),
 * and say nothing: a test was once written to the stand-in's page count
 * (`6c479db7`), and the first Android build shipped its answers (`5684c242`).
 *
 * Playwright runs this before the first test (`globalSetup`), and stops there.
 */
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** What the interface and the engine are made from. */
const INTERFACE = ['packages/ui/src', 'packages/ui/vite', 'apps/web/src', 'apps/web/public', 'apps/web/index.html', 'apps/web/remote.html', 'apps/web/pwa.ts', 'apps/web/vite.config.ts', 'pnpm-lock.yaml'];
const ENGINE = ['packages/core'];

const ENGINE_FILE = 'packages/ui/src/core-wasm/warraq_core_bg.wasm';
const PAGE = 'apps/web/dist/index.html';

/** Folders that are not a source of the build, and files that never enter it. */
const SKIPPED = /^(?:core-wasm|node_modules|target|tests|benches|examples|fuzz)$/;
const NOT_BUILT = /\.(?:test\.tsx?|md)$/;

interface Changed {
  path: string;
  at: number;
}

function newest(root: string, paths: readonly string[]): Changed | null {
  let last: Changed | null = null;
  const look = (path: string) => {
    const found = statSync(path);
    if (found.isDirectory()) {
      for (const name of readdirSync(path)) if (!SKIPPED.test(name)) look(join(path, name));
    } else if (!NOT_BUILT.test(path) && (last === null || found.mtimeMs > last.at)) {
      last = { path: relative(root, path), at: found.mtimeMs };
    }
  };
  for (const path of paths) if (existsSync(join(root, path))) look(join(root, path));
  return last;
}

/** Why the built app is not this tree, with what to run; null when it is. */
export function staleBuild(root: string): string | null {
  const engineBuild = 'Build the engine, then the app: pnpm build:core && pnpm --filter @warraq/web build (without wasm-opt: CLAUDE.md, "In a Linux cloud session").';
  const appBuild = 'Build the app: pnpm --filter @warraq/web build.';
  const engine = join(root, ENGINE_FILE);
  if (!existsSync(engine)) return `The engine is not built, so these tests would run on the stand-in's made-up answers. ${engineBuild}`;
  const engineAt = statSync(engine).mtimeMs;
  const core = newest(root, ENGINE);
  if (core && core.at > engineAt) return `The engine is older than its source (${core.path}). ${engineBuild}`;
  const page = join(root, PAGE);
  if (!existsSync(page)) return `The web app is not built. ${appBuild}`;
  const pageAt = statSync(page).mtimeMs;
  if (engineAt > pageAt) return `The web app was built with an earlier engine. ${appBuild}`;
  const source = newest(root, INTERFACE);
  if (source && source.at > pageAt) return `The web app is older than its source (${source.path}). ${appBuild}`;
  // The engine as the build copied it: the same bytes, whatever its name there.
  const assets = join(root, 'apps/web/dist/assets');
  const bytes = readFileSync(engine);
  const copied = existsSync(assets) && readdirSync(assets).some((name) => name.endsWith('.wasm') && readFileSync(join(assets, name)).equals(bytes));
  if (!copied) return `The web app does not hold this engine. ${appBuild}`;
  return null;
}

export default function setup(): void {
  const why = staleBuild(ROOT);
  if (why) throw new Error(`These browser tests would not test this code. ${why}`);
}
