import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_SILENT_CATCHES } from './silentCatches.allow';
import { FAILURE_KINDS, failureKey } from './failures';
import en from '../i18n/en.json';
import ar from '../i18n/ar.json';

/**
 * The guard against silent failures growing back (the sweep of 2026-12-21:
 * 181 catches that did nothing, some of them on saving, opening and the
 * person's stored details). A catch that does nothing must be listed in
 * `silentCatches.allow.ts` with its reason; anything else is a failure of
 * this test, with the file to look at.
 */

const SRC = join(__dirname, '..');

/** `.catch(() => undefined)`, `=> null`, `=> void 0`, `=> {}`, and an empty `catch {}` block. */
const SILENT = /\.catch\(\s*\(\s*_?\w*\s*\)\s*=>\s*(?:undefined|null|void 0|\{\s*\})\s*\)|catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      // The built engine is generated code.
      if (name !== 'core-wasm' && name !== 'node_modules') sources(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(path);
    }
  }
  return out;
}

function count(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const path of sources(SRC)) {
    const hits = readFileSync(path, 'utf8').match(SILENT)?.length ?? 0;
    if (hits > 0) found[relative(SRC, path).split('\\').join('/')] = hits;
  }
  return found;
}

describe('no silent failures', () => {
  const found = count();

  it('the pattern sees what it is meant to see', () => {
    const sample = ['x.catch(() => undefined)', 'x.catch(() => null)', 'x.catch((_e) => {})', 'x.catch(() => void 0)', 'try { a() } catch {}', 'try { a() } catch (e) { }'];
    for (const text of sample) expect(text.match(SILENT), text).toHaveLength(1);
    const fine = ['x.catch(onlyLogged("closing"))', 'x.catch((error) => reportFailure("autosave", error))', 'try { a() } catch { return null; }'];
    for (const text of fine) expect(text.match(SILENT), text).toBeNull();
  });

  it('no file has a catch that does nothing unless it is listed, with a reason', () => {
    const unlisted = Object.keys(found).filter((file) => !(file in ALLOWED_SILENT_CATCHES));
    expect(
      unlisted,
      'A catch that does nothing was added. Tell the person (reportFailure / orReport), try again (quietly), or log it (onlyLogged): see core/failures.ts. Only a truly harmless one goes in core/silentCatches.allow.ts, with its reason.',
    ).toEqual([]);
  });

  it('no listed file has more of them than its reason covers', () => {
    const grown = Object.entries(found)
      .filter(([file, hits]) => hits > (ALLOWED_SILENT_CATCHES[file]?.count ?? 0))
      .map(([file, hits]) => `${file}: ${hits} found, ${ALLOWED_SILENT_CATCHES[file]?.count ?? 0} allowed`);
    expect(grown, 'A catch that does nothing was added to a listed file: see core/failures.ts before raising its count.').toEqual([]);
  });

  it('the list is kept true: no room is left over, and every entry says why', () => {
    const slack = Object.entries(ALLOWED_SILENT_CATCHES)
      .filter(([file, allowed]) => (found[file] ?? 0) < allowed.count)
      .map(([file, allowed]) => `${file}: ${found[file] ?? 0} found, ${allowed.count} allowed`);
    expect(slack, 'Lower the count (or remove the entry) in core/silentCatches.allow.ts.').toEqual([]);
    for (const [file, allowed] of Object.entries(ALLOWED_SILENT_CATCHES)) expect(allowed.why.trim().length, file).toBeGreaterThan(30);
  });

  it('the paths the sweep named stay off the list or stay explained', () => {
    // Where a swallowed error lost the person's own data or work: none may be listed at all.
    for (const file of ['updates/unsaved.ts', 'history/HistoryEffects.tsx', 'core/desktopFiles.ts', 'speech/NaturalVoices.tsx', 'ask/AnswerText.tsx', 'settings/about.ts', 'state/idb.ts', 'state/preferences.ts', 'ai/profile/store.ts', 'remote/host.ts']) {
      expect(found[file] ?? 0, file).toBe(0);
      expect(file in ALLOWED_SILENT_CATCHES, file).toBe(false);
    }
  });

  it('every failure has its words, in Arabic and in English', () => {
    for (const kind of FAILURE_KINDS) {
      const key = failureKey(kind);
      expect((en as Record<string, string>)[key], key).toBeTruthy();
      expect((ar as Record<string, string>)[key], key).toBeTruthy();
    }
  });
});
