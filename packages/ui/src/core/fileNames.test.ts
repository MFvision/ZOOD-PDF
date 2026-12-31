import { readdirSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Windows and the Mac take `EmbedText` and `embedText` for one name, Linux for
 * two. With `embedText.ts` and `EmbedText.tsx` side by side,
 * `import … from './EmbedText'` found the wrong one there, and neither desktop
 * app could be built, while everything passed on Linux (2026-12-31).
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
/** What an import finds without its ending being written. */
const IMPORTED = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

describe('file names', () => {
  it('no two files that are imported by name differ only in capitals', () => {
    const seen = new Map<string, string>();
    const same: string[] = [];
    for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
      const ending = extname(entry.name);
      if (!entry.isFile() || !IMPORTED.has(ending)) continue;
      const path = relative(SRC, join(entry.parentPath, entry.name));
      const name = path.slice(0, -ending.length).toLowerCase();
      const other = seen.get(name);
      if (other !== undefined) same.push(`${other} and ${path}`);
      seen.set(name, path);
    }
    expect(same).toEqual([]);
  });
});
