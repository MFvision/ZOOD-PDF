import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { staleBuild } from '../e2e/freshBuild';
import config from '../playwright.config';

/** The check that stops a browser run on yesterday's app or the stand-in engine. */
describe('a browser run on a build that is not this tree', () => {
  let root = '';
  const put = (path: string, minute: number, text = path) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    const at = new Date(Date.UTC(2026, 11, 31, 9, minute));
    utimesSync(file, at, at);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'zood-fresh-'));
    put('packages/core/warraq-pdf/src/lib.rs', 1);
    put('packages/ui/src/App.tsx', 2);
    put('packages/ui/src/core-wasm/warraq_core_bg.wasm', 3, 'engine');
    put('apps/web/dist/assets/warraq_core_bg-abc.wasm', 4, 'engine');
    put('apps/web/dist/index.html', 4);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('goes ahead when everything is built from what is here', () => {
    expect(staleBuild(root)).toBeNull();
  });

  it('stops without the engine: the interface would fall back to the stand-in', () => {
    rmSync(join(root, 'packages/ui/src/core-wasm'), { recursive: true });
    expect(staleBuild(root)).toMatch(/engine is not built.*pnpm build:core/);
  });

  it('stops when the engine, or the app, is older than its source, and names the file', () => {
    put('packages/core/warraq-pdf/src/lib.rs', 5);
    expect(staleBuild(root)).toMatch(/engine is older.*warraq-pdf.src.lib\.rs/);
    put('packages/core/warraq-pdf/src/lib.rs', 1);
    put('packages/ui/src/App.tsx', 5);
    expect(staleBuild(root)).toMatch(/web app is older.*App\.tsx/);
  });

  it('stops when the app was built before this engine, or holds another one', () => {
    put('packages/ui/src/core-wasm/warraq_core_bg.wasm', 5, 'engine');
    expect(staleBuild(root)).toMatch(/earlier engine/);
    put('packages/ui/src/core-wasm/warraq_core_bg.wasm', 3, 'another');
    expect(staleBuild(root)).toMatch(/does not hold this engine/);
  });

  it('a changed test or note asks for no build', () => {
    put('packages/ui/src/App.test.tsx', 9);
    put('packages/core/API.md', 9);
    put('packages/core/warraq-core/tests/hostile.rs', 9);
    expect(staleBuild(root)).toBeNull();
  });

  it('is what Playwright runs first', () => {
    expect(config.globalSetup).toBe('./e2e/freshBuild.ts');
  });
});
