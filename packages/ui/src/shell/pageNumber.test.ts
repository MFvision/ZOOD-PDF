import { describe, expect, it } from 'vitest';
import { readPageNumber } from './pageNumber';

describe('the page box', () => {
  it('reads a page in range, in ASCII, Arabic-Indic or Persian digits', () => {
    expect(readPageNumber('50', 95)).toBe(50);
    expect(readPageNumber(' ٥٠ ', 95)).toBe(50);
    expect(readPageNumber('۹۵', 95)).toBe(95);
    expect(readPageNumber('1', 1)).toBe(1);
  });

  it('says out of range for 0, a page past the end, letters and fractions', () => {
    for (const typed of ['0', '96', '999', 'abc', '2.5', '-3', 'ص']) {
      expect(readPageNumber(typed, 95)).toBe('out-of-range');
    }
  });

  it('leaves an emptied box to be put back without a word', () => {
    expect(readPageNumber('', 95)).toBe('empty');
    expect(readPageNumber('   ', 95)).toBe('empty');
  });
});
