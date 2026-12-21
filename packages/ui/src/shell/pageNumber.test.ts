import { describe, expect, it } from 'vitest';
import { parsePageNumber } from './pageNumber';

describe('a page number as typed', () => {
  it('reads ASCII, Arabic-Indic and Persian digits', () => {
    expect(parsePageNumber('12', 95)).toBe(12);
    expect(parsePageNumber(' ٥٠ ', 95)).toBe(50);
    expect(parsePageNumber('۹۵', 95)).toBe(95);
  });

  it('refuses what the file has no page for, and what is not a number', () => {
    for (const text of ['0', '96', '999', '-3', '2.5', 'abc', '', '1e1', '٣a']) expect(parsePageNumber(text, 95), text).toBeNull();
  });
});
