import { describe, expect, it } from 'vitest';
import { dateAs, dateFrom, fitted, tooLong } from './fit';
import { newDetails, newProfile, proposeFill } from './wallet';

describe('a detail as a box takes it', () => {
  it('writes the same number shorter, and never cuts it (A10)', () => {
    const phone = '+966 50 123 4567';
    expect(fitted(phone, {})).toBe(phone);
    expect(fitted(phone, { maxLength: 16 })).toBe(phone);
    expect(fitted(phone, { maxLength: 13 })).toBe('+966501234567');
    expect(fitted(phone, { maxLength: 10 })).toBe('0501234567');
    expect(fitted('00966 11 234 5678', { maxLength: 10 })).toBe('0112345678');
    // Too short even so: whole, and known to be too long.
    expect(fitted(phone, { maxLength: 9 })).toBe(phone);
    expect(tooLong(phone, { maxLength: 9 })).toBe(true);
    expect(fitted('SA03 8000 0000 6080 1016 7519', { maxLength: 24 })).toBe('SA0380000000608010167519');
    // Another country's code is not dropped; words and dates are not squeezed.
    expect(fitted('+971 50 123 4567', { maxLength: 10 })).toBe('+971 50 123 4567');
    expect(fitted('Mohammed Ahmed', { maxLength: 8 })).toBe('Mohammed Ahmed');
    expect(fitted('1990-03-07', { maxLength: 8 })).toBe('1990-03-07');
  });
  it('writes a kept date as the box asks, and reads it back (A25)', () => {
    expect(dateAs('1990-03-07', 'dd/mm/yyyy')).toBe('07/03/1990');
    expect(dateAs('1990-03-07', 'd-mmm-yy')).toBe('7-Mar-90');
    expect(dateAs('1990-03-07', 'mm/dd/yyyy HH:MM')).toBe('1990-03-07');
    expect(dateAs('March 1990', 'dd/mm/yyyy')).toBe('March 1990');
    expect(dateFrom('07/03/1990', 'dd/mm/yyyy')).toBe('1990-03-07');
    expect(dateFrom('3.7.1990', 'm.d.yyyy')).toBe('1990-03-07');
    expect(dateFrom('31/02/1990', 'dd/mm/yyyy')).toBe('31/02/1990');
  });
  it('a Hijri box is not given a Gregorian date, nor is a filled date taken for a new one', () => {
    const me = newProfile('Me');
    me.details.birthDate = '1990-03-07';
    const birth = { name: 'b', label: 'Date of birth', current: '' };
    expect(proposeFill([{ ...birth, hijri: true }], me, {})).toEqual([]);
    expect(proposeFill([{ ...birth, label: 'تاريخ الميلاد (هجري)' }], me, {})).toEqual([]);
    expect(proposeFill([{ ...birth, datePattern: 'dd/mm/yyyy' }], me, {})[0]?.value).toBe('07/03/1990');
    expect(newDetails([{ ...birth, datePattern: 'dd/mm/yyyy', current: '07/03/1990' }], me, {})).toEqual([]);
    expect(newDetails([{ ...birth, datePattern: 'dd/mm/yyyy', current: '08/03/1990' }], me, {})[0]?.value).toBe('1990-03-08');
  });
});
