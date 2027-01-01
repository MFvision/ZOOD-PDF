import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The papers in the App Store's pictures. The pictures of 0.2.0 were taken of
 * the test corpus, and showed the project's old code name to everyone in the
 * store (bug list, H17). A picture may show only papers made for it.
 */
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

const tests = read('apps/ios/PDFEditorUITests/StoreScreenshotTests.swift');
const samples = read('scripts/ios/store-samples.mjs');
const project = read('apps/ios/project.yml');
const papers = [...samples.matchAll(/^ {2}'(store-[a-z-]+)': page\(/gm)].map((found) => found[1] ?? '');

describe('the store pictures', () => {
  it('are taken of papers made for them, and nothing else', () => {
    const used = [...tests.matchAll(/"([a-z]+(?:-[a-z0-9]+)+)"/g)]
      .map((found) => found[1] ?? '')
      .filter((name) => existsSync(fileURLToPath(new URL(`tests/fixtures/store/${name}.pdf`, root))) || project.includes(`/${name}.pdf`));
    expect(used).toContain('store-report');
    for (const name of used) expect(papers, name).toContain(name);
  });

  it('have every paper, in the app that is photographed too', () => {
    expect(papers.length).toBe(10);
    for (const name of papers) {
      expect(existsSync(fileURLToPath(new URL(`tests/fixtures/store/${name}.pdf`, root))), name).toBe(true);
      expect(project, name).toContain(`/fixtures/store/${name}.pdf`);
    }
  });

  it('never say the old name, in the papers or over the pictures', () => {
    const words = samples.slice(samples.indexOf('const DOCS')) + read('scripts/ios/store-frames/captions.json');
    expect(words).toContain('دليل الموظف');
    expect(words).not.toMatch(/warraq|ور[ّ]?اق/i);
  });

  it('have a caption in both languages for each place in the store', () => {
    const captions = JSON.parse(read('scripts/ios/store-frames/captions.json')) as Record<string, Record<string, string[]>>;
    const order = JSON.parse(read('scripts/ios/store-frames/order.json')) as Record<string, string[]>;
    for (const name of [...(order.iPhone ?? []), ...(order.iPad ?? [])]) {
      expect(captions[name]?.ar?.length, name).toBe(2);
      expect(captions[name]?.en?.length, name).toBe(2);
      expect(tests, name).toContain(`shot("${name}"`);
    }
  });
});
