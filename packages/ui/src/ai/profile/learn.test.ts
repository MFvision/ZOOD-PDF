import { describe, expect, it } from 'vitest';
import { aboutMe, answerFor, askedDetail, customLabel, fitsTarget, isPrivate, isSaudiIban, isSaudiId, isSaudiMobile, lessonsFromForm, looksLikeCard, saidDetail, shown, suggestionsFor, withHistory, withLessons, withNever } from './learn';
import type { TypedField } from './learn';
import { emptyWallet, fieldTarget, proposeFill, readWallet, valueOf, withValue } from './wallet';

// Every person and number here is made up.
const typed = (label: string, value: string, name = 'Text1', tooltip?: string): TypedField => ({ name, label, value, tooltip });
const fresh = () => emptyWallet('Me');
const me = (wallet = fresh()) => wallet.profiles[0]!;

describe('reading a field: its label, its hint, its name', () => {
  it('reads Arabic and English labels as the same details', () => {
    const cases: [string, string][] = [
      ['رقم الجوال:', 'phone'],
      ['Mobile No.', 'phone'],
      ['رقم التواصل', 'phone'],
      ['البريد الإلكتروني', 'email'],
      ['الإيميل', 'email'],
      ['رقم الهوية الوطنية', 'nationalId'],
      ['رقم الإقامة', 'nationalId'],
      ['Iqama Number', 'nationalId'],
      ['رقم الآيبان', 'bank.iban'],
      ['IBAN No', 'bank.iban'],
      ['المسمى الوظيفي', 'jobTitle'],
      ['Job Title', 'jobTitle'],
      ['الرقم الوظيفي', 'employeeNo'],
      ['Employee ID', 'employeeNo'],
      ['جهة العمل', 'employer'],
      ['رقم السجل التجاري', 'crNumber'],
      ['CR Number', 'crNumber'],
      ['الرقم الضريبي', 'vatNumber'],
      ['VAT No', 'vatNumber'],
      ['العنوان الوطني', 'address.text'],
      ['المدينة', 'address.city'],
      ['الاسم الكامل', 'nameAr'],
      ['Full name', 'nameEn'],
    ];
    for (const [label, target] of cases) expect([label, fieldTarget({ name: 'Text1', label }, {})]).toEqual([label, target]);
  });

  it('falls back to the hint, then to the name of the field', () => {
    expect(fieldTarget({ name: 'Text7', label: '', tooltip: 'رقم الجوال' }, {})).toBe('phone');
    expect(fieldTarget({ name: 'mobile_no', label: '' }, {})).toBe('phone');
    expect(fieldTarget({ name: 'emailAddress', label: '' }, {})).toBe('email');
    expect(fieldTarget({ name: 'applicant.iban', label: '' }, {})).toBe('bank.iban');
    expect(fieldTarget({ name: 'Text2', label: '' }, {})).toBeNull();
  });

  it('does not take a look-alike for a detail', () => {
    expect(fieldTarget({ name: 'x', label: 'Order ID' }, {})).toBeNull();
    expect(fieldTarget({ name: 'x', label: 'مكان الإقامة' }, {})).toBeNull();
    expect(fieldTarget({ name: 'x', label: 'Email ID' }, {})).toBe('email');
  });
});

describe('Saudi shapes', () => {
  it('knows a mobile number however it is written', () => {
    for (const ok of ['0551234567', '551234567', '+966551234567', '00966 55 123 4567', '٠٥٥١٢٣٤٥٦٧', '055-123-4567']) expect([ok, isSaudiMobile(ok)]).toEqual([ok, true]);
    for (const no of ['0112345678', '055123456', '05512345678', 'abc']) expect([no, isSaudiMobile(no)]).toEqual([no, false]);
  });
  it('knows an IBAN: SA and 22 more', () => {
    expect(isSaudiIban('SA4420000001234567891234')).toBe(true);
    expect(isSaudiIban('sa44 2000 0001 2345 6789 1234')).toBe(true);
    expect(isSaudiIban('SA442000000123456789123')).toBe(false);
    expect(isSaudiIban('GB4420000001234567891234')).toBe(false);
  });
  it('knows an ID or Iqama number: ten digits starting 1 or 2', () => {
    expect(isSaudiId('1010101010')).toBe(true);
    expect(isSaudiId('٢٤٥٦٧٨٩٠١٢')).toBe(true);
    expect(isSaudiId('3010101010')).toBe(false);
    expect(isSaudiId('101010101')).toBe(false);
  });
  it('checks a value against the detail it is offered as', () => {
    expect(fitsTarget('email', 'salem.test@example.sa')).toBe(true);
    expect(fitsTarget('email', 'salem at example')).toBe(false);
    expect(fitsTarget('phone', '0551234567')).toBe(true);
    expect(fitsTarget('phone', 'ask reception')).toBe(false);
    expect(fitsTarget('vatNumber', '300000000000003')).toBe(true);
    expect(fitsTarget('crNumber', '1010000000')).toBe(true);
    expect(fitsTarget('nameAr', 'سالم تجربة')).toBe(true);
    expect(fitsTarget('nameEn', '12345')).toBe(false);
  });
});

describe('what is never remembered', () => {
  it('a password, a code, a card or a signature, in either language', () => {
    for (const label of ['Password', 'Confirm password:', 'PIN', 'OTP', 'Verification code', 'Card number', 'Credit card', 'CVV', 'CVC2', 'Card expiry', 'Signature', 'Sign here', 'كلمة المرور', 'الرقم السري', 'رمز التحقق', 'رقم البطاقة', 'رقم بطاقة الائتمان', 'رمز الحماية', 'التوقيع', 'توقيع الموظف', 'الختم'])
      expect([label, isPrivate([label])]).toEqual([label, true]);
    for (const label of ['Full name', 'رقم الجوال', 'Passport expiry date', 'رقم بطاقة الأحوال', 'Design team']) expect([label, isPrivate([label])]).toEqual([label, false]);
  });
  it('a card number by its shape, whatever the label says', () => {
    expect(looksLikeCard('4111 1111 1111 1111')).toBe(true);
    expect(looksLikeCard('5500-0000-0000-0004')).toBe(true);
    expect(looksLikeCard('٤١١١١١١١١١١١١١١١')).toBe(true);
    expect(looksLikeCard('4111 1111 1111 1112')).toBe(false);
    expect(looksLikeCard('0551234567')).toBe(false);
    expect(looksLikeCard('SA4420000001234567891234')).toBe(false);
  });
  it('none of them becomes a line of the card', () => {
    const lessons = lessonsFromForm(
      [
        typed('Password', 'hunter2-secret', 'pw'),
        typed('كلمة المرور', 'سرّي', 'a'),
        typed('Loyalty code', '4111 1111 1111 1111', 'b'),
        typed('Signature', 'Salem T.', 'sig'),
        typed('', 'x', 'signature'),
        typed('CVV', '123', 'c'),
        typed('Mobile number', '0551234567', 'm'),
      ],
      me(),
      fresh(),
    );
    expect(lessons.map((lesson) => [lesson.target, lesson.value])).toEqual([['phone', '0551234567']]);
  });
});

describe('learning from a form', () => {
  it('offers each typed value as its detail, ticked when it is sure', () => {
    const lessons = lessonsFromForm(
      [
        typed('الاسم الكامل', 'سالم تجربة النجدي', 'a'),
        typed('رقم الهوية', '1010101010', 'b'),
        typed('رقم الجوال', '٠٥٥١٢٣٤٥٦٧', 'c'),
        typed('Email address:', 'not an email', 'd'),
        typed('Membership number:', 'ZD-7788', 'e'),
        typed('ملاحظات', 'لا يوجد', 'f'),
        typed('Date', '2026-01-01', 'g'),
        typed('', 'whatever', 'Text9'),
      ],
      me(),
      fresh(),
    );
    expect(lessons.map((lesson) => [lesson.target, lesson.value, lesson.confident])).toEqual([
      ['nameAr', 'سالم تجربة النجدي', true],
      ['nationalId', '1010101010', true],
      ['phone', '٠٥٥١٢٣٤٥٦٧', true],
      // Not the shape of an e-mail: offered, never ticked.
      ['email', 'not an email', false],
      // No known detail: one of its own, under the form's label, for the person to tick.
      ['custom.Membership number', 'ZD-7788', false],
    ]);
  });

  it('puts a name written in the other script with the other name', () => {
    expect(lessonsFromForm([typed('الاسم', 'Salem Test', 'a')], me(), fresh())[0]!.target).toBe('nameEn');
    expect(lessonsFromForm([typed('Name', 'سالم تجربة', 'a')], me(), fresh())[0]!.target).toBe('nameAr');
  });

  it('leaves out what My details holds already, and never ticks a replacement', () => {
    let wallet = fresh();
    wallet = { ...wallet, profiles: [withValue(withValue(me(wallet), 'phone', '0551234567'), 'email', 'old@example.sa')] };
    const lessons = lessonsFromForm([typed('Mobile', '055 123 4567', 'a'), typed('Email', 'new@example.sa', 'b')], me(wallet), wallet);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ target: 'email', value: 'new@example.sa', confident: false, replaces: 'old@example.sa' });
  });

  it('never asks again for a field the person said never for', () => {
    const lesson = lessonsFromForm([typed('رقم الهوية', '1010101010', 'a')], me(), fresh())[0]!;
    const wallet = withNever(fresh(), lesson.key);
    expect(lessonsFromForm([typed('National ID', '1010101010', 'z')], me(wallet), wallet)).toEqual([]);
    expect(lessonsFromForm([typed('Mobile', '0551234567', 'z')], me(wallet), wallet)).toHaveLength(1);
  });

  it('saves the chosen lines in their sections, and what was typed in the history', () => {
    const lessons = lessonsFromForm(
      [typed('IBAN', 'SA4420000001234567891234', 'a'), typed('City', 'Riyadh', 'b'), typed('Job title', 'Accountant', 'c'), typed('Membership number', 'ZD-7788', 'd')],
      me(),
      fresh(),
    );
    const wallet = withLessons(fresh(), me().id, lessons);
    const profile = me(wallet);
    expect(profile.banks[0]!.iban).toBe('SA4420000001234567891234');
    expect(profile.addresses[0]!.city).toBe('Riyadh');
    expect(profile.details.jobTitle).toBe('Accountant');
    expect(profile.custom).toEqual([{ label: 'Membership number', value: 'ZD-7788' }]);
    expect(wallet.history['@address.city']).toEqual(['Riyadh']);
    // It all reads back from storage, and a damaged copy reads as empty lists.
    const back = readWallet(JSON.parse(JSON.stringify(wallet)), 'Me');
    expect(back.history).toEqual(wallet.history);
    expect(readWallet({ v: 2, history: 'x', never: { a: 1 } }, 'Me')).toMatchObject({ history: {}, never: [] });
    // Learning is on until the person turns it off, and the choice survives a reload.
    expect(readWallet({ v: 2 }, 'Me').learnOn).toBe(true);
    expect(readWallet({ v: 2, learnOn: 'no' }, 'Me').learnOn).toBe(true);
    expect(readWallet(JSON.parse(JSON.stringify({ ...fresh(), learnOn: false })), 'Me').learnOn).toBe(false);
    // And the custom detail fills a field with the same label next time.
    expect(proposeFill([{ name: 'q', label: 'Membership Number:', current: '' }], profile, {})).toEqual([{ field: 'q', target: 'custom.Membership number', value: 'ZD-7788' }]);
  });

  it('keeps the last three values typed for a field, newest first, and offers them under it', () => {
    let wallet = fresh();
    for (const city of ['Riyadh', 'Jeddah', 'Dammam', 'Abha', 'Jeddah']) wallet = withHistory(wallet, '@address.city', city);
    expect(wallet.history['@address.city']).toEqual(['Jeddah', 'Abha', 'Dammam']);
    wallet = { ...wallet, profiles: [withValue(me(wallet), 'address.city', 'Abha')] };
    expect(suggestionsFor({ name: 'x', label: 'المدينة' }, me(wallet), wallet)).toEqual(['Abha', 'Jeddah', 'Dammam']);
    expect(suggestionsFor({ name: 'x', label: 'Password' }, me(wallet), wallet)).toEqual([]);
    expect(suggestionsFor({ name: 'x', label: 'Favourite colour' }, me(wallet), wallet)).toEqual([]);
  });

  it('shows an ID or an IBAN by its last four characters', () => {
    expect(shown('bank.iban', 'SA4420000001234567891234')).toBe('••••••1234');
    expect(shown('nationalId', '1010101010')).toBe('••••••1010');
    expect(shown('phone', '0551234567')).toBe('0551234567');
    expect(customLabel(' * Membership number : ')).toBe('Membership number');
  });
});

describe('learning from talk', () => {
  it('reads a detail stated in English', () => {
    expect(saidDetail('My name is Salem Test Alnajdi')).toEqual({ target: 'nameEn', value: 'Salem Test Alnajdi', asked: false });
    expect(saidDetail('my mobile number is 0551234567.')).toEqual({ target: 'phone', value: '0551234567', asked: false });
    expect(saidDetail('Remember that my IBAN is SA4420000001234567891234')).toEqual({ target: 'bank.iban', value: 'SA4420000001234567891234', asked: true });
    expect(saidDetail('my email: salem.test@example.sa')).toMatchObject({ target: 'email' });
    expect(saidDetail('I work at Example Trading Co')).toMatchObject({ target: 'employer', value: 'Example Trading Co' });
  });
  it('reads a detail stated in Arabic', () => {
    expect(saidDetail('اسمي سالم تجربة النجدي')).toEqual({ target: 'nameAr', value: 'سالم تجربة النجدي', asked: false });
    expect(saidDetail('رقم جوالي 0551234567')).toEqual({ target: 'phone', value: '0551234567', asked: false });
    expect(saidDetail('رقم جوالي هو ٠٥٥١٢٣٤٥٦٧')).toMatchObject({ target: 'phone', value: '٠٥٥١٢٣٤٥٦٧' });
    expect(saidDetail('تذكّر أن إيميلي salem.test@example.sa')).toEqual({ target: 'email', value: 'salem.test@example.sa', asked: true });
    expect(saidDetail('احفظ رقم هويتي 1010101010')).toEqual({ target: 'nationalId', value: '1010101010', asked: true });
    expect(saidDetail('أعمل لدى شركة المثال للتجارة')).toMatchObject({ target: 'employer', value: 'شركة المثال للتجارة' });
  });
  it('is not fooled by a question, a wrong shape or a secret', () => {
    expect(saidDetail('what is my IBAN?')).toBeNull();
    expect(saidDetail('my mobile is broken again')).toBeNull();
    expect(saidDetail('my password is hunter2')).toBeNull();
    expect(saidDetail('my card number is 4111 1111 1111 1111')).toBeNull();
    expect(saidDetail('رقم جوالي ضاع أمس')).toBeNull();
    expect(saidDetail('Summarize this document for me')).toBeNull();
    // A department is not an employer: this stays a note in the Memory, whole.
    expect(saidDetail('Remember that I work in procurement at ZOOD')).toBeNull();
    expect(saidDetail('أعمل في المشتريات')).toBeNull();
    expect(saidDetail('اسمي مكتوب خطأ في الصفحة الثانية من هذا العقد وأريد تصحيحه')).toBeNull();
  });
  it('knows a question about a saved detail, and answers from My details', () => {
    expect(askedDetail('What is my IBAN?')).toBe('bank.iban');
    expect(askedDetail("what's my mobile number")).toBe('phone');
    expect(askedDetail('do you know my name?')).toBe('name');
    expect(askedDetail('كم رقم جوالي؟')).toBe('phone');
    expect(askedDetail('ما هو ايباني')).toBe('bank.iban');
    expect(askedDetail('وش اسمي؟')).toBe('name');
    expect(askedDetail('ما هو إيميلي؟')).toBe('email');
    expect(askedDetail('what is my password?')).toBeNull();
    expect(askedDetail('What is this form for?')).toBeNull();
    expect(askedDetail('ما هو موضوع هذا المستند؟')).toBeNull();
    const profile = withValue(withValue(me(), 'nameAr', 'سالم تجربة'), 'bank.iban', 'SA4420000001234567891234');
    expect(answerFor('name', profile, false)).toBe('سالم تجربة');
    expect(answerFor('bank.iban', profile, true)).toBe('SA4420000001234567891234');
    expect(answerFor('phone', profile, true)).toBe('');
  });
});

describe('who the person is, for a model on the device', () => {
  it('gives the plain details and never an ID, a passport or a bank account', () => {
    let profile = me();
    for (const [target, value] of [
      ['nameEn', 'Salem Test Alnajdi'],
      ['jobTitle', 'Accountant'],
      ['employer', 'Example Trading Co'],
      ['nationalId', '1010101010'],
      ['passportNo', 'A1234567'],
      ['bank.iban', 'SA4420000001234567891234'],
    ] as const)
      profile = withValue(profile, target, value);
    const text = aboutMe(profile);
    expect(text).toContain('- Name (English): Salem Test Alnajdi');
    expect(text).toContain('- Job title: Accountant');
    expect(text).not.toMatch(/1010101010|A1234567|SA44/);
    expect(aboutMe(me())).toBe('');
    expect(valueOf(profile, 'nationalId')).toBe('1010101010');
  });
});
