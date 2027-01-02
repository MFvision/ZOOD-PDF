import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The browser has words of its own, and says them in its own language: "No
 * file chosen" on a file control, "mm/dd/yyyy" in a date box, "Please enter a
 * URL." over a form. In the Arabic app they were English for anyone whose
 * browser or computer is (2026-12-31). What shows them is not used; every
 * file is looked at, the next one too.
 */
const SRC = join(__dirname, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'core-wasm' && name !== 'node_modules') sources(path, out);
    } else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(path);
  }
  return out;
}

/** Not `image/*`, which is no comment. */
const COMMENTS = /\/\*\*?\s[\s\S]*?\*\//g;

/** Each `<tag …>` of a file, whole: a `>` inside `{…}` does not end it. */
export function tags(source: string, tag: string): string[] {
  const found: string[] = [];
  for (let at = source.indexOf(`<${tag}`); at >= 0; at = source.indexOf(`<${tag}`, at + 1)) {
    if (!/[\s>/]/.test(source[at + tag.length + 1] ?? '')) continue;
    let depth = 0;
    let end = at;
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++;
      else if (source[end] === '}') depth--;
      else if (source[end] === '>' && depth === 0) break;
    }
    found.push(source.slice(at, end + 1));
  }
  return found;
}

const all = (tag: string) => sources(SRC).flatMap((path) => tags(readFileSync(path, 'utf8').replace(COMMENTS, ''), tag).map((text) => ({ file: relative(SRC, path), text })));
const files = (found: { file: string }[]) => found.map(({ file }) => file);

describe('words the browser would say in its own language', () => {
  it('reads tags whole', () => {
    expect(tags('<input onChange={(e) => go(e)} type="file" /><inputs>', 'input')).toEqual(['<input onChange={(e) => go(e)} type="file" />']);
    expect(all('input').length).toBeGreaterThan(50);
  });

  it('a file control is never shown: use FileButton, or a button that opens a hidden one', () => {
    const shown = all('input').filter(({ text }) => /type="file"/.test(text) && !/\bsr-only\b|\shidden\b/.test(text));
    expect(files(shown)).toEqual([]);
  });

  it('no date or time box of the browser’s: use DateField', () => {
    expect(files(all('input').filter(({ text }) => /type="(?:date|time|datetime-local|month|week)"/.test(text)))).toEqual([]);
  });

  it('no form asks the browser to check it: noValidate, and say what is wrong in the app’s words', () => {
    expect(files(all('form').filter(({ text }) => !/\snoValidate\b/.test(text)))).toEqual([]);
  });

  it('a control the browser finds wrong says nothing over itself: title=""', () => {
    const wrong = all('input').filter(({ text }) => /type="(?:url|email|number)"|\srequired\b|\spattern=/.test(text) && !/\stitle=/.test(text));
    expect(files(wrong)).toEqual([]);
  });
});
