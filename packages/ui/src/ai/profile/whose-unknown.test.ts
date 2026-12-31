import { describe, expect, it } from 'vitest';
import { namesAnotherPerson, readLabel } from './wallet';

/**
 * A detail beside a person ZOOD does not know (A33 of the bug list): "Uncle
 * mobile" was read as the person's own number, because only the people of a
 * list were somebody else. No list holds everybody: a word it does not know
 * beside a detail leaves the box empty.
 */
const OTHERS = [
  'Uncle mobile', 'Colleague mobile', 'Second applicant mobile', 'Applicant 2 mobile', 'Receiver mobile', 'Neighbour phone', 'Secondary contact phone', 'Co-borrower mobile', 'Friend email',
  'Uncle ID number', 'Colleague date of birth', 'Friend address', 'Aunt phone', 'Grandmother date of birth', 'Kafeel mobile', 'Sponsor iqama number', 'Guardian email', 'Roommate phone', 'Nanny mobile', 'Driver mobile',
  'Mobile of the person collecting', 'Phone (applicant 3)', 'Third passenger nationality', 'Zorgle mobile', 'Zorgle IBAN', 'Mobile number 1 of witness', 'Nominee passport number', 'Housemaid iqama number', 'Coach e-mail', 'Tenant 2 national ID',
  'جوال صديق', 'جوال العم', 'جوال المتقدم الثاني', 'بريد الزميل', 'تاريخ ميلاد الصديق', 'عنوان الجار', 'جوال الخال', 'هاتف العمة', 'جوال الكفيل', 'هوية الكفيل', 'جوال ولي الأمر', 'رقم هوية ولي الأمر',
  'بريد ولي الأمر', 'جنسية الزوجة', 'تاريخ ميلاد الجدة', 'جوال السائق', 'رقم إقامة العاملة', 'جوال المتقدم 2', 'آيبان المورث', 'جوال شخص آخر', 'رقم جواز المرافق', 'جوال المستلم', 'هاتف الخالة', 'عنوان الجد', 'جوال ابن العم', 'جوال القرطاس',
];

/** Labels of real kinds of forms that ask the person for their own: these are still filled. */
const OWN: [string, string][] = [
  ['Mobile number (with country code)', 'phone'], ['Mobile / WhatsApp', 'phone'], ['Your mobile number', 'phone'], ['Employee mobile', 'phone'], ['Applicant mobile no.', 'phone'], ['Home phone', 'phone'], ['Primary phone number', 'phone'], ['Mobile (05xxxxxxxx)', 'phone'],
  ['Mobile number registered in Absher', 'phone'], ['Personal email', 'email'], ['Email address (please print)', 'email'], ['Preferred e-mail', 'email'], ['Applicant date of birth', 'birthDate'], ['Date of birth (DD/MM/YYYY)', 'birthDate'], ['Date of birth (Gregorian)', 'birthDate'],
  ['Home address', 'address.text'], ['Current address', 'address.text'], ['Permanent address in Saudi Arabia', 'address.text'], ['Mailing address', 'address.text'], ['Nationality of applicant', 'nationality'], ['Iqama number (10 digits)', 'nationalId'], ['National ID / Iqama', 'nationalId'],
  ['Passport number (as in passport)', 'passportNo'], ['IBAN (24 characters)', 'bank.iban'], ['City of residence', 'address.city'],
  ['رقم الجوال', 'phone'], ['رقم جوالك', 'phone'], ['جوال الموظف', 'phone'], ['رقم الجوال (واتساب)', 'phone'], ['رقم الجوال المسجل في أبشر', 'phone'], ['رقم الجوال مع مفتاح الدولة', 'phone'], ['رقم الجوال الشخصي', 'phone'], ['هاتف المنزل', 'phone'],
  ['البريد الإلكتروني للتواصل', 'email'], ['البريد الإلكتروني الشخصي', 'email'], ['تاريخ الميلاد (يوم / شهر / سنة)', 'birthDate'], ['تاريخ الميلاد الميلادي', 'birthDate'], ['تاريخ ميلاد الموظف', 'birthDate'], ['عنوان السكن', 'address.text'], ['العنوان الحالي', 'address.text'],
  ['عنوان المنزل بالتفصيل', 'address.text'], ['العنوان الدائم في المملكة', 'address.text'], ['رقم الهوية الوطنية / الإقامة', 'nationalId'], ['رقم هوية مقدم الطلب', 'nationalId'], ['جنسية الموظف', 'nationality'], ['رقم الآيبان (24 خانة)', 'bank.iban'], ['رقم الجوال 1', 'phone'], ['Mobile 1', 'phone'],
];

describe('a detail beside somebody ZOOD does not know', () => {
  for (const label of OTHERS) it(`"${label}" is left empty`, () => expect(['other', 'unsure', null]).toContain(readLabel(label, {})));
  for (const [label, target] of OWN) it(`"${label}" is the person's own`, () => expect(readLabel(label, {})).toBe(target));
  it('what the person taught stands, whatever the words', () => expect(readLabel('Uncle mobile', { 'uncle mobile': 'phone' })).toBe('phone'));
  it('a heading for one of several applicants, or for a relative, is about somebody else', () => {
    for (const heading of ['Second applicant', 'Applicant 2', 'Details of uncle', 'بيانات المتقدم الثاني', 'بيانات العم', 'معلومات الصديق', 'Co-applicant details']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, true]);
    for (const heading of ['Applicant details', 'First applicant', 'بيانات الموظف', 'بيانات المتقدم', 'Section 2', 'القسم 2']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, false]);
  });
});
