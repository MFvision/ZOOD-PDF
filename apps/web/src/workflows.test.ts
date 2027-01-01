import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * What every workflow must do, held for each file in the folder, the next one
 * too: these were put right one workflow at a time, and the one left out
 * failed next (CLAUDE.md, "What stops each mistake").
 *
 * `ZOOD_WORKFLOWS` points the same tests at another tree's workflows: how they
 * are shown to fail on the files as they stood.
 */
const FOLDER = process.env.ZOOD_WORKFLOWS ?? fileURLToPath(new URL('../../../.github/workflows', import.meta.url));
const workflows = readdirSync(FOLDER)
  .filter((name) => name.endsWith('.yml'))
  .map((name) => ({ name, text: readFileSync(join(FOLDER, name), 'utf8') }));

/** The steps of a workflow, each as its own lines (a step starts with "- " under `steps:`). */
function steps(text: string): string[] {
  const out: string[] = [];
  let margin: number | null = null;
  let under = false;
  for (const line of text.split('\n')) {
    if (/^\s*steps:\s*$/.test(line)) {
      under = true;
      margin = null;
      continue;
    }
    const at = line.search(/\S/);
    if (at < 0 || !under) continue;
    if (margin === null) margin = at;
    if (at < margin) under = false;
    else if (at === margin && line.trimStart().startsWith('- ')) out.push(line);
    else if (out.length > 0) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

/**
 * The uploads that may stop a build, each with why. Anywhere else the build
 * goes on: the store is one quota for the whole account, and full it turned
 * passing builds red in November and December 2026.
 */
const MUST_ARRIVE: Record<string, string> = {
  'desktop-release.yml desktop-${{ matrix.platform }}': 'the release job publishes these very files: without them there is no release',
  'app-store-screenshots.yml store-screenshots': 'run by hand for these pictures and nothing else',
  'ios-library-pictures.yml library-pictures': 'run by hand for these pictures and nothing else',
  'voice-lab.yml lab-${{ matrix.engine }}-${{ runner.os }}': 'run by hand for these recordings and nothing else',
};

describe('every workflow', () => {
  it('is read, step by step', () => {
    expect(workflows.length).toBeGreaterThan(5);
    for (const { name, text } of workflows) expect(steps(text).length, name).toBe(text.match(/^\s+- (?:uses|name|run|id|if):/gm)?.length ?? 0);
  });

  it('goes on when the artifact store is full, unless the files are what it is for', () => {
    const stops = workflows.flatMap(({ name, text }) =>
      steps(text)
        .filter((step) => /uses: actions\/upload-artifact@/.test(step) && !/^\s+continue-on-error: true\s*$/m.test(step))
        .map((step) => `${name} ${/^\s+name: (.+)$/m.exec(step.slice(step.indexOf('with:')))?.[1] ?? '(no name)'}`),
    );
    expect(
      stops.filter((one) => !(one in MUST_ARRIVE)),
      'A full artifact store would turn this build red. Add "continue-on-error: true" to the upload; only an upload the run exists for goes in MUST_ARRIVE, with its reason.',
    ).toEqual([]);
    expect(Object.keys(MUST_ARRIVE).filter((one) => !stops.includes(one)), 'No longer needed in MUST_ARRIVE: remove it.').toEqual([]);
  });

  it('builds with one and the same Rust', () => {
    const versions = new Map<string, string[]>();
    for (const { name, text } of workflows) {
      const says = [...text.matchAll(/^\s*(?:RUSTUP_TOOLCHAIN|toolchain): *'?([^'\s]+)'?/gm)].map((m) => m[1] ?? '');
      if (/\bcargo\b|wasm-pack|tauri build|build-core\.sh/.test(text) && !/^\s*RUSTUP_TOOLCHAIN:/m.test(text)) says.push('whatever is newest that day');
      if (/dtolnay\/rust-toolchain@(?!master)/.test(text)) says.push('the action’s own');
      for (const version of says) versions.set(version, [...(versions.get(version) ?? []), name]);
    }
    expect(
      Object.keys(Object.fromEntries(versions)),
      `Set RUSTUP_TOOLCHAIN and "toolchain:" to one version in every workflow (docs/ci.md, "Rust version"): ${JSON.stringify([...versions])}`,
    ).toHaveLength(1);
  });

  it('that makes a release first checks that nothing already merged is missing from it', () => {
    const release = workflows.find(({ name }) => name === 'desktop-release.yml')?.text ?? '';
    expect(release).toMatch(/^ {10}scripts\/ci\/release-base\.sh HEAD origin\/app$/m);
    expect(release).toMatch(/^ {2}build:\n {4}name: .+\n {4}needs: base$/m);
  });

  it('that makes a release first asks for every model and voice the app downloads later', () => {
    const release = workflows.find(({ name }) => name === 'desktop-release.yml')?.text ?? '';
    expect(release.split(/^ {2}build:$/m)[0]).toMatch(/^ {8}run: node scripts\/ci\/model-addresses\.mjs$/m);
  });

  it('that runs every iPhone and iPad test leaves out no screen test', () => {
    // Two suites were written and never put in its list: they ran nowhere (2026-12-31).
    const pictures = ['PartBScreenshotTests', 'StoreScreenshotTests', 'WidgetGalleryUITests'];
    const compile = workflows.find(({ name }) => name === 'ios-compile.yml')?.text ?? '';
    const asked = new Set([...compile.matchAll(/SUITES="([^"]+)"/g)].flatMap((m) => (m[1] ?? '').split(' ')));
    const folder = fileURLToPath(new URL('../../ios/PDFEditorUITests', import.meta.url));
    const suites = readdirSync(folder)
      .filter((name) => name.endsWith('.swift'))
      .flatMap((name) => [...readFileSync(join(folder, name), 'utf8').matchAll(/^(final )?class (\w+): (\w*TestCase)\b/gm)])
      // A class that is not final and that others are made from holds no tests of its own.
      .filter((m, _, all) => m[1] || !all.some((other) => other[3] === m[2]))
      .map((m) => m[2] ?? '');
    expect(suites.length).toBeGreaterThan(20);
    expect(
      suites.filter((suite) => !asked.has(suite) && !pictures.includes(suite)),
      'Add the suite to a SUITES list in ios-compile.yml: until then it runs nowhere.',
    ).toEqual([]);
  });

  it('that runs the test of a second iPad window runs it last', () => {
    // iPadOS brings the window back with the app, in front: 33 tests after it
    // looked at its document instead of their own (2027-01-01).
    const compile = workflows.find(({ name }) => name === 'ios-compile.yml')?.text ?? '';
    const lists = [...compile.matchAll(/SUITES="([^"]+)"/g)].map((m) => (m[1] ?? '').split(' '));
    expect(lists.filter((list) => list.includes('WindowUITests')).map((list) => list.at(-1))).toEqual(['WindowUITests']);
    const folder = fileURLToPath(new URL('../../ios/PDFEditorUITests', import.meta.url));
    const opens = readdirSync(folder)
      .filter((name) => name.endsWith('.swift'))
      .flatMap((name) => readFileSync(join(folder, name), 'utf8').split(/^(?=(?:final )?class )/m))
      .filter((part) => part.includes('"Open in New Window"'))
      .map((part) => /class (\w+)/.exec(part)?.[1]);
    expect(opens, 'A test that opens a second window belongs in WindowUITests.').toEqual(['WindowUITests']);
  });
});
