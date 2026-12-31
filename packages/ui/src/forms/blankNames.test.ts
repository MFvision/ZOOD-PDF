import { describe, expect, it } from 'vitest';
import { nearestLabel } from '../ai/profile/wallet';
import { chosenNames, understood } from './blankNames';

type Place = Parameters<typeof understood>[0][number];
/** A place as one reading named it; '' where no words were made out. */
const place = (label: string, at = 0): Place => ({ kind: 'text', name: label || `حقل ${at + 1}`, tooltip: label, named: label !== '', rect: [10, 20 * at, 100, 20 * at + 15], rtl: true, source: 'line', pattern: null });
/** What one place is called after these readings of it, with a "?" where it is a guess. */
const called = (...labels: string[]) => {
  const [one] = chosenNames([place('')], labels.map((label) => [place(label)]), []);
  return `${one!.name}${one!.guessed ? '?' : ''}`;
};

describe('one name for a place from several readings of a scan', () => {
  it('the reading whose words are known', () => {
    expect(called('رقم الهوية', 'رقم الحوية', '')).toBe('رقم الهوية');
    expect(called('تت', 'اد', 'Mobile')).toBe('Mobile');
    expect(called('', 'الاسم الكامل')).toBe('الاسم الكامل');
  });
  it('one reading that names somebody else is believed', () => {
    expect(called('رقم الجوال', 'جوال المدير')).toBe('جوال المدير');
    expect(called('Name', 'Name', 'Manager name')).toBe('Manager name');
  });
  it('two readings that ask for different details are a guess; an Arabic name and an English one are not', () => {
    expect(called('رقم الجوال', 'رقم الهوية')).toBe('رقم الجوال?');
    expect(called('الاسم', 'Name')).toBe('الاسم');
  });
  it('a word lost or read as digits does not make it the person’s own', () => {
    expect(called('001301 name', 'Contact name')).toBe('Contact name?');
    expect(called('name', 'Contact name')).toBe('name?');
    expect(called('001301 name')).toBe('001301 name?');
  });
  it('a letter wrong is put right, as a guess', () => {
    expect(called('المديية', 'المدية')).toBe('المدينة?');
    expect(called('رقم الحوية')).toBe('رقم الهوية?');
    expect(called('الرم البريدي')).toBe('الرمز البريدي?');
  });
  it('unknown words stay as most readings have them, or the cleanest', () => {
    expect(called('أسباب الطلب', 'ا5باب Tلب', 'أسباب الطلب')).toBe('أسباب الطلب');
    expect(called('1ihave 1680', 'Reason for leave')).toBe('Reason for leave');
  });
  it('no two places get one name, nor one that is taken', () => {
    const two = [place('', 0), place('', 1)];
    expect(chosenNames(two, [[place('الاسم', 0), place('الاسم', 1)]], ['الاسم']).map((one) => one.name)).toEqual(['الاسم 2', 'الاسم 3']);
    expect(chosenNames(two, [], []).map((one) => one.name)).toEqual(['حقل 1', 'حقل 2']);
  });
  it('places are matched by where they stand: a row is listed from the right or from the left, by the words read', () => {
    expect(chosenNames([place('', 0), place('', 1)], [[place('رقم الجوال', 1), place('تاريخ الميلاد', 0)]], []).map((one) => one.name)).toEqual(['تاريخ الميلاد', 'رقم الجوال']);
  });
  it('a reading that places something elsewhere is not used for it', () => {
    expect(chosenNames([place('', 0)], [[place('الاسم', 3)]], [])[0]!.name).toBe('حقل 1');
  });
  it('is content when every label is known, ticks and signatures aside', () => {
    expect(understood([place('الاسم'), { ...place('xx'), kind: 'checkbox' }])).toBe(true);
    expect(understood([place('الاسم'), place('')])).toBe(false);
  });
});

describe('a label with a letter wrong', () => {
  it('is not guessed when it may name somebody else, or is too far from any', () => {
    for (const label of ['جوال المديو', "Fathcr's mobile", 'المدير', 'ملاحظات', 'رقم الجوالات الاخرى', 'xx']) expect(nearestLabel(label), label).toBeNull();
  });
  it('is left alone when it is right', () => {
    expect(nearestLabel('رقم الهوية')).toBeNull();
  });
});
