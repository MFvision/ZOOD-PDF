import { describe, expect, it } from 'vitest';
import { headsAnUnknown, namesAnotherPerson, readLabel } from './wallet';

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

/** The same person told by a number in Arabic digits, or by a letter (found on the iPhone's copy of the rule, 2026-12-31). */
const NUMBERED = [
  'جوال المتقدم ٢', 'رقم هوية المتقدم ٢', 'الاسم (المتقدم ٢)', 'المسافر ٣ رقم الجواز', 'جوال المتقدم ۲', 'اسم الطرف ب', 'هوية الطرف ب', 'جوال المتقدم (ج)', 'جوال المتقدم رقم ٢',
  'Applicant B mobile', 'Name of applicant B', 'Party B ID number', 'Applicant (C) e-mail', 'Applicant E mobile', 'Applicant 02 mobile', 'Passenger 20 passport number', 'Applicant II mobile', 'Contact 2 mobile', 'Applicant no. 2 name',
];
/** Digits and letters that number nobody. */
const NOT_NUMBERED: [string, string][] = [
  ['رقم الجوال (٠٥xxxxxxxx)', 'phone'], ['رقم الجوال ١', 'phone'], ['رقم الهوية (١٠ أرقام)', 'nationalId'], ['رقم هوية الموظف (١٠ أرقام)', 'nationalId'], ['رقم الآيبان (٢٤ خانة)', 'bank.iban'], ['جوال المتقدم ١', 'phone'], ['جوال المتقدم (أ)', 'phone'],
  ['Applicant e-mail', 'email'], ["Applicant's e-mail", 'email'], ['Employee E-mail address', 'email'], ['Applicant A mobile', 'phone'], ['Applicant 1 mobile', 'phone'], ['ID number of applicant (10 digits)', 'nationalId'],
];

/**
 * Ordinary labels for the person's own details that stayed empty: the 14 of
 * 165 the checker measured as the cost of the rule, those ZOOD never knew,
 * and more of the same kinds (2026-12-31).
 */
const ORDINARY: [string, string][] = [
  ['Daytime phone', 'phone'], ['Evening phone', 'phone'], ['STC mobile number', 'phone'], ['Policy holder mobile', 'phone'], ['Policyholder date of birth', 'birthDate'], ['Insured mobile', 'phone'], ['Subscriber mobile', 'phone'], ['Cardholder mobile', 'phone'],
  ['User mobile', 'phone'], ['Registrant email', 'email'], ['Attendee mobile', 'phone'], ['Volunteer mobile', 'phone'], ['Citizen mobile', 'phone'], ['Resident phone', 'phone'], ['Complainant mobile', 'phone'], ['Borrower mobile', 'phone'], ['Best contact number', 'phone'],
  ['WhatsApp', 'phone'], ['WhatsApp number', 'phone'], ['Mob. no.', 'phone'], ['Mobile (if any)', 'phone'], ['Office phone', 'phone2'], ['Phone (work)', 'phone2'], ['Business phone', 'phone2'], ['Alternate phone', 'phone2'], ['Alternative mobile', 'phone2'], ['Mobile 2', 'phone2'],
  ['Work email', 'email'], ['Business e-mail', 'email'], ['Email to receive invoices', 'email'], ['D.O.B.', 'birthDate'], ['Applicant D.O.B.', 'birthDate'], ['Address line 1', 'address.text'], ['Home address (Riyadh)', 'address.text'], ['Billing address', 'address.text'], ['Address inside the Kingdom', 'address.text'],
  ['Account holder mobile', 'phone'], ['Account holder ID number', 'nationalId'], ['Account holder address', 'address.text'], ['Account holder IBAN', 'bank.iban'], ['Account holder name', 'bank.holder'], ['Account holder', 'bank.holder'], ['Salary IBAN', 'bank.iban'], ['IBAN for salary transfer', 'bank.iban'], ['Saudi ID number', 'nationalId'],
  ['جوال صاحب الحساب', 'phone'], ['هوية صاحب الحساب', 'nationalId'], ['اسم صاحب الحساب', 'bank.holder'], ['اسم صاحب الحساب البنكي', 'bank.holder'], ['Bank account holder', 'bank.holder'], ['رقم الجوال داخل المملكة', 'phone'], ['العنوان داخل المملكة', 'address.text'], ['رقم الواتساب', 'phone'], ['واتساب', 'phone'], ['رقم الموبايل', 'phone'], ['تلفون', 'phone'], ['رقم التلفون', 'phone'], ['رقم التليفون', 'phone'], ['تلفون المنزل', 'phone'], ['جوال البيت', 'phone'],
  ['جوال المؤمن له', 'phone'], ['جوال المواطن', 'phone'], ['جوال المقيم', 'phone'], ['جوال المستخدم', 'phone'], ['جوال المتطوع', 'phone'], ['جوال صاحب الوثيقة', 'phone'], ['رقم الجوال (إن وجد)', 'phone'], ['هاتف المكتب', 'phone2'], ['جوال بديل', 'phone2'], ['رقم جوال آخر', 'phone2'],
  ['بريد الموظف', 'email'], ['بريدك الإلكتروني', 'email'], ['البريد الإلكتروني للعمل', 'email'], ['بريد العمل', 'email'], ['البريد الإلكتروني (إن وجد)', 'email'], ['مقر السكن', 'address.text'], ['عنوان السكن في الرياض', 'address.text'], ['تاريخ الولادة', 'birthDate'], ['آيبان الراتب', 'bank.iban'], ['رقم الآيبان لتحويل الراتب', 'bank.iban'], ['رقم بطاقة الأحوال', 'nationalId'],
];
/** The words learnt for those must not let anybody else through, nor a detail My details does not hold. */
const STILL_EMPTY = [
  // The checker's second list (2026-12-31).
  'Billing contact email', 'Billing contact phone', 'Invoice contact phone', 'Payroll contact email', 'هاتف شخص الاتصال', 'جوال شخص الاتصال', 'رقم جوال شخص الاتصال', 'بريد شخص الاتصال', 'جوال شخص للتواصل', 'هاتف الشخص للاتصال', 'هاتف جهة الاتصال',
  'Patient 2 mobile', 'Candidate 2 email', 'Subscriber 2 mobile', 'Insured 2 date of birth', 'User 2 mobile', 'Attendee B email', 'Policy holder 2 mobile', 'Joint account holder mobile', 'Second account holder mobile', 'Account holder 2 ID number', 'Other subscriber mobile', "Account holder's wife mobile", "Insured's father mobile",
  'Beneficiary mobile', 'Beneficiary IBAN', 'Beneficiary ID number', 'Alternate contact mobile', 'Alternate contact number', 'Work phone of supervisor', 'Office manager phone', 'Riyad mobile', 'Zain mobile', 'WhatsApp of guardian', 'Billing contact phone of Zorgle', 'Address line 2', 'Work address', 'Office address', 'Mailing address (if different)',
  'Landline number', 'Alternative email', 'Company email', 'Previous address', 'Address outside the Kingdom', 'User name', 'Policy holder name', 'P.O. Box', 'Date of birth (Hijri)', 'National address (short)',
  'جوال المريض ٢', 'جوال المشترك الثاني', 'جوال المستخدم ٢', 'جوال صاحب الحساب الثاني', 'جوال زوجة صاحب الحساب', 'جوال رياض', 'جوال مؤمن', 'جوال زين', 'عنوان جده', 'جوال الأهل', 'بريد المدير', 'بريد القرطاس', 'تلفون الكفيل', 'واتساب ولي الأمر', 'هاتف مكتب المحامي', 'مقر سكن الكفيل', 'آيبان المستفيد',
  'العنوان خارج المملكة', 'عنوان العمل', 'صندوق البريد', 'رقم الهاتف الثابت', 'تاريخ الميلاد بالهجري', 'رقم جوال شخص آخر',
];

describe('a detail beside somebody ZOOD does not know', () => {
  for (const [label, target] of ORDINARY) it(`"${label}" is filled`, () => expect(readLabel(label, {})).toBe(target));
  for (const label of STILL_EMPTY) it(`"${label}" stays empty`, () => expect(['other', 'unsure', null]).toContain(readLabel(label, {})));
  for (const label of NUMBERED) it(`"${label}" is left empty`, () => expect(['other', 'unsure', null]).toContain(readLabel(label, {})));
  for (const [label, target] of NOT_NUMBERED) it(`"${label}" is the person's own`, () => expect(readLabel(label, {})).toBe(target));
  it('a label taught in Arabic digits is still found', () => expect(readLabel('جوال المتقدم ٢', { 'جوال المتقدم ٢': 'phone' })).toBe('phone'));
  it('a heading numbers people in either digits, or by a letter', () => {
    for (const heading of ['بيانات المتقدم ٢', 'المتقدم ٢', 'الطرف ب', 'Applicant B', 'Applicant B details', 'Party B', 'Applicant II', 'Applicant two']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, true]);
    for (const heading of ['بيانات المتقدم ١', 'المتقدم أ', 'Applicant A', 'Applicant e-mail', 'Applicant D.O.B.', 'القسم ٢', 'القسم ب', 'Section B', 'الموظف والعمل']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, false]);
    expect(headsAnUnknown('بيانات الجوال ٢')).toBe(false);
  });
  for (const label of OTHERS) it(`"${label}" is left empty`, () => expect(['other', 'unsure', null]).toContain(readLabel(label, {})));
  for (const [label, target] of OWN) it(`"${label}" is the person's own`, () => expect(readLabel(label, {})).toBe(target));
  it('what the person taught stands, whatever the words', () => expect(readLabel('Uncle mobile', { 'uncle mobile': 'phone' })).toBe('phone'));
  it('a heading for one of several applicants, or for a relative, is about somebody else', () => {
    for (const heading of ['Second applicant', 'Applicant 2', 'Details of uncle', 'بيانات المتقدم الثاني', 'بيانات العم', 'معلومات الصديق', 'Co-applicant details']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, true]);
    for (const heading of ['Applicant details', 'First applicant', 'بيانات الموظف', 'بيانات المتقدم', 'Section 2', 'القسم 2']) expect([heading, namesAnotherPerson(heading)]).toEqual([heading, false]);
  });
});
