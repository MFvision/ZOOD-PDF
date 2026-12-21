import { describe, expect, it } from 'vitest';
import { detailsInText, lessonsFromDocuments } from './extract';
import { emptyWallet, withValue } from './wallet';

// A made-up employee's letter, as its lines are read from a PDF.
const LETTER = [
  'شركة المثال للتجارة',
  'خطاب تعريف',
  'الاسم: سالم تجربة النجدي',
  'Name: Salem Test Alnajdi',
  'رقم الهوية: 1010101010',
  'الجنسية: سعودي',
  'المسمى الوظيفي: محاسب',
  'الرقم الوظيفي: 4471',
  'رقم الجوال: ٠٥٥١٢٣٤٥٦٧',
  'البريد الإلكتروني: salem.test@example.sa',
  'رقم الآيبان: SA44 2000 0001 2345 6789 1234',
  'جهة العمل',
  'شركة المثال للتجارة',
  'السجل التجاري: 1010000000',
  'الرقم الضريبي: 300000000000003',
  'Password: hunter2-secret',
  'Card number: 4111 1111 1111 1111',
  'التوقيع: سالم',
  'For questions call +966 55 765 4321 or write to hr@example.sa',
  'This agreement is made between the first party and the second party in the city of Riyadh and shall be governed by its laws.',
];

describe('finding details in a document', () => {
  const found = detailsInText(LETTER, 'letter.pdf');
  const profile = emptyWallet('Me').profiles[0]!;
  const lessons = lessonsFromDocuments(found, profile, (target) => target);
  const by = Object.fromEntries(lessons.map((lesson) => [lesson.target, lesson]));

  it('reads labelled values in Arabic and English', () => {
    expect(by.nameAr).toMatchObject({ value: 'سالم تجربة النجدي', confident: true, file: 'letter.pdf' });
    expect(by.nameEn).toMatchObject({ value: 'Salem Test Alnajdi', confident: true });
    expect(by.nationalId).toMatchObject({ value: '1010101010', confident: true });
    expect(by.nationality!.value).toBe('سعودي');
    expect(by.jobTitle!.value).toBe('محاسب');
    expect(by.employeeNo!.value).toBe('4471');
    expect(by.crNumber!.value).toBe('1010000000');
    expect(by.vatNumber!.value).toBe('300000000000003');
    // The label on one line, its value on the next.
    expect(by.employer!.value).toBe('شركة المثال للتجارة');
  });

  it('knows Saudi shapes, and prefers the labelled one over a number merely seen', () => {
    expect(by.phone).toMatchObject({ value: '٠٥٥١٢٣٤٥٦٧', confident: true });
    expect(by.email).toMatchObject({ value: 'salem.test@example.sa', confident: true });
    expect(by['bank.iban']).toMatchObject({ value: 'SA4420000001234567891234', confident: true });
    // The other mobile and e-mail were seen too, as shapes only.
    expect([...found.values()].filter((one) => one.target === 'phone').map((one) => [one.value, one.labelled])).toContainEqual(['+966557654321', false]);
  });

  it('never offers a password, a card or a signature, and never a paragraph as a detail', () => {
    const all = JSON.stringify([...found.values()]);
    expect(all).not.toContain('hunter2');
    expect(all).not.toContain('4111');
    expect(lessons.some((lesson) => lesson.value === 'سالم')).toBe(false);
    expect(by['address.city']).toBeUndefined();
  });

  it('offers a value seen only by its shape unticked, and leaves out what My details holds', () => {
    const loose = lessonsFromDocuments(detailsInText(['call 0557654321 today'], 'a.pdf'), profile, (target) => target);
    expect(loose).toEqual([expect.objectContaining({ target: 'phone', value: '0557654321', confident: false })]);
    const known = withValue(profile, 'phone', '055 765 4321');
    expect(lessonsFromDocuments(detailsInText(['call 0557654321 today'], 'a.pdf'), known, (target) => target)).toEqual([]);
  });

  it('is not broken by junk', () => {
    const junk = ['', ':::', ': :', 'IBAN:', 'IBAN: 12', 'رقم الجوال: غير متوفر', 'x'.repeat(5000), 'Email: @@@'];
    expect(lessonsFromDocuments(detailsInText(junk, 'j.pdf'), profile, (target) => target)).toEqual([]);
  });
});
