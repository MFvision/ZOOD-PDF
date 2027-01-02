import { describe, expect, it } from 'vitest';
import { dateOf, daysIn, partsOf } from './dateParts';

describe('a date in three parts', () => {
  it('is a date once all three are chosen, and gives the same parts back', () => {
    expect(dateOf({ day: '07', month: '03', year: '2026' })).toBe('2026-03-07');
    expect(partsOf('2026-03-07')).toEqual({ day: '07', month: '03', year: '2026' });
    for (const missing of ['day', 'month', 'year']) expect(dateOf({ day: '07', month: '03', year: '2026', [missing]: '' })).toBe('');
    expect(partsOf('March')).toEqual({ day: '', month: '', year: '' });
  });
  it('knows how long a month is, leap years too', () => {
    expect([daysIn('02', '2024'), daysIn('02', '2026'), daysIn('02', ''), daysIn('04', '2026'), daysIn('', '')]).toEqual([29, 28, 29, 30, 31]);
    expect(dateOf({ day: '31', month: '02', year: '2026' })).toBe('2026-02-28');
  });
});
