import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The help guides, their step pictures and the film are kept twice: once
 * for the app (`packages/ui/public`) and once for the website (`website/`),
 * which is published from its own folder. `scripts/support/make-guides.mjs`
 * writes both, but a copy changed by hand on one side only went unnoticed
 * once (the Ask ZOOD guide, 2026-11-15): people read one guide in the app
 * and another on the site. This fails the day the two differ.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));

function files(folder: string, suffixes: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of readdirSync(join(root, folder))) {
    if (!suffixes.some((suffix) => name.endsWith(suffix))) continue;
    found.set(name, createHash('sha256').update(readFileSync(join(root, folder, name))).digest('hex'));
  }
  return found;
}

/** The names that are missing on the website, or are not the app's file there. */
function strays(app: string, site: string, suffixes: readonly string[]): string[] {
  const theirs = files(site, suffixes);
  return [...files(app, suffixes)].filter(([name, hash]) => theirs.get(name) !== hash).map(([name]) => name);
}

describe('what the app and the website both show', () => {
  // The website folder is not there in a build of the app alone.
  const both = existsSync(join(root, 'website/help/guides'));

  it.skipIf(!both)('has the same guides in both places', () => {
    expect(strays('packages/ui/public/guides', 'website/help/guides', ['.pdf'])).toEqual([]);
    expect(strays('website/help/guides', 'packages/ui/public/guides', ['.pdf'])).toEqual([]);
  });

  it.skipIf(!both)('has the same step pictures in both places', () => {
    expect(strays('website/help/shots', 'packages/ui/public/guides/shots', ['.jpg', '.webp'])).toEqual([]);
  });

  it.skipIf(!both)('has the same film in both places', () => {
    expect(strays('packages/ui/public/film', 'website/assets/film', ['.mp4', '.webm', '.webp'])).toEqual([]);
  });
});
