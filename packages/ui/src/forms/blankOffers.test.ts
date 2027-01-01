import { describe, expect, it } from 'vitest';
import { newProfile, withValue } from '../ai/profile/wallet';
import type { Target } from '../ai/profile/wallet';
import { boxOf, offersFor, turnedBack } from './blankOffers';
import type { PageWord } from './blankOffers';
import type { PageRect, Proposal } from './formTypes';

const MINE: [Target, string][] = [
  ['nameAr', 'سارة العتيبي'],
  ['nameEn', 'Sara Alotaibi'],
  ['phone', '0501234567'],
  ['email', 'sara@example.sa'],
  ['nationalId', '1023456789'],
  ['birthDate', '1990-03-07'],
];
const me = MINE.reduce((profile, [target, value]) => withValue(profile, target, value), newProfile('Me'));

/** A page as rows of words and places: a string is words, a string in an array is the label of a place after it. */
type Cell = string | [label: string, more?: Partial<Proposal>];
function page(rows: Cell[][]): { places: Proposal[]; words: PageWord[] } {
  const places: Proposal[] = [];
  const words: PageWord[] = [];
  rows.forEach((cells, row) => {
    const top = 40 + row * 30;
    cells.forEach((cell, column) => {
      const rtl = /[؀-ۿ]/.test(typeof cell === 'string' ? cell : cell[0]);
      // Read from the right in Arabic: the first cell is the rightmost.
      const left = rtl ? 400 - column * 180 : 40 + column * 180;
      const text = typeof cell === 'string' ? cell : cell[0];
      let x = rtl ? left + 170 : left;
      for (const word of text.split(' ')) {
        const wide = word.length * 5;
        const bbox: PageRect = rtl ? [x - wide, top, x, top + 12] : [x, top, x + wide, top + 12];
        words.push({ text: word, bbox });
        x += rtl ? -(wide + 4) : wide + 4;
      }
      if (typeof cell === 'string') return;
      const rect: PageRect = rtl ? [left, top, x - 4, top + 15] : [x + 4, top, left + 170, top + 15];
      places.push({ id: `p${places.length + 1}`, page: 0, kind: 'text', name: text, tooltip: text, rect, rtl, source: 'line', pattern: null, named: true, ...cell[1] });
    });
  });
  return { places, words };
}

/** What is offered, by label: the value, with a "?" where the person is asked. */
function offered(rows: Cell[][]): Record<string, string> {
  const { places, words } = page(rows);
  const offers = offersFor(places, () => [words], me, {});
  return Object.fromEntries(places.flatMap((place) => (offers.has(place.id) ? [[place.tooltip, `${offers.get(place.id)!.value}${offers.get(place.id)!.sure ? '' : '?'}`]] : [])));
}

describe('what My details offers for the places of a scanned form', () => {
  it("the person's own, in Arabic and English", () => {
    expect(offered([['استمارة تسجيل'], [['الاسم الكامل:']], [['رقم الجوال:'], ['تاريخ الميلاد:', { kind: 'date', pattern: 'dd/mm/yyyy' }]], [['ملاحظات:']]])).toEqual({
      'الاسم الكامل:': 'سارة العتيبي',
      'رقم الجوال:': '0501234567',
      'تاريخ الميلاد:': '07/03/1990',
    });
    expect(offered([['Course registration'], [['Full name:'], ['Mobile:']]])).toEqual({ 'Full name:': 'Sara Alotaibi', 'Mobile:': '0501234567' });
  });
  it('nothing under a heading that names somebody else, and again after the next heading', () => {
    expect(offered([[['Email:']], ['In an emergency we call'], [['Name'], ['Relationship'], ['Telephone']], ['About you'], [['ID number:']]])).toEqual({
      'Email:': 'sara@example.sa',
      'ID number:': '1023456789',
    });
    expect(offered([[['الاسم:']], ['بيانات ولي الأمر'], [['الاسم الكامل:']], [['رقم الجوال:']]])).toEqual({ 'الاسم:': 'سارة العتيبي' });
  });
  it("on one line after a manager's name, the phone is the manager's; on the lines below it is asked", () => {
    expect(offered([[['اسم المدير المباشر:'], ['رقم الجوال:']], [['البريد الإلكتروني:']]])).toEqual({ 'البريد الإلكتروني:': 'sara@example.sa?' });
  });
  it('a label with a word it does not know is left empty', () => {
    expect(offered([[["Fathcr's mobile:"]]])).toEqual({});
  });
  it('a label that stands there twice is asked each time; a second place for the same detail is asked', () => {
    const { places, words } = page([[['Name:']], [['Name:']]]);
    expect([...offersFor(places, () => [words], me, {}).values()].map((offer) => offer.sure)).toEqual([false, false]);
    expect(offered([[['Full name:']], [['Name:']]])).toEqual({ 'Full name:': 'Sara Alotaibi', 'Name:': 'Sara Alotaibi?' });
  });
  it("a student's name is asked where a guardian signs, and is the student's own elsewhere", () => {
    expect(offered([[['اسم الطالب']], ['سبب الخروج'], [['ولي الأمر']]])).toEqual({ 'اسم الطالب': 'سارة العتيبي?' });
    expect(offered([[['Student name']], ['Signed by a parent or guardian']])).toEqual({ 'Student name': 'Sara Alotaibi?' });
    expect(offered([[['اسم الطالب']], [['رقم الجوال']]])).toEqual({ 'اسم الطالب': 'سارة العتيبي', 'رقم الجوال': '0501234567' });
  });
  it('under a heading about somebody ZOOD does not know, the values are asked, not ticked', () => {
    expect(offered([['بيانات القرطاس'], [['رقم الجوال']]])).toEqual({ 'رقم الجوال': '0501234567?' });
    expect(offered([['Zorgle details'], [['Mobile']]])).toEqual({ Mobile: '0501234567?' });
    expect(offered([['Second applicant'], [['Mobile']]])).toEqual({});
    expect(offered([['Contact details'], [['Mobile']]])).toEqual({ Mobile: '0501234567' });
    expect(offered([['البيانات الشخصية'], [['رقم الجوال']]])).toEqual({ 'رقم الجوال': '0501234567' });
  });
  // The second checker's clinic sheet, «تسجيل مراجع», was offered nothing: its title was taken for a heading about a reviewer (2026-12-31).
  it('the title of the page says what the form is, not whose details it asks for', () => {
    const ar: Cell[][] = [[['اسم المريض:']], [['رقم الجوال:']]];
    const mine = { 'اسم المريض:': 'سارة العتيبي', 'رقم الجوال:': '0501234567' };
    for (const title of ['تسجيل مراجع', 'نموذج زيارة الطبيب', 'مجمع الطبيب الحديث', 'سجل مراجعة العيادة', 'طلب إجازة - المدير المباشر', 'نموذج معلومات القرطاس']) expect([title, offered([[title], ...ar])]).toEqual([title, mine]);
    // A number and a date above the title, and a letterhead over it.
    expect(offered([[['الرقم:'], ['التاريخ:']], ['تسجيل مراجع'], ...ar])).toEqual(mine);
    expect(offered([['مجمع الطبيب الحديث'], ['فرع الرياض'], ['تسجيل مراجع'], ...ar])).toEqual(mine);
    for (const title of ['Doctor visit form', 'Manager training registration', 'Supplier information form']) expect([title, offered([[title], [['Full name:']], [['Mobile:']]])]).toEqual([title, { 'Full name:': 'Sara Alotaibi', 'Mobile:': '0501234567' }]);
  });
  // The first checker's third list: the first version of the title rule let these through (2026-12-31).
  const under = (top: string) => Object.values(offered(/[؀-ۿ]/.test(top) ? [[top], [['الاسم:']], [['رقم الجوال:']]] : [[top], [['Name:']], [['Mobile:']]]));
  it.each([
    'Centre manager', 'Hospital director', 'Clinic doctor', 'Clinic nurse', 'Visit supervisor', 'Registration officer', 'Registration witness', 'Application guarantor', 'Manager approval request', 'Request for a companion', 'Manager - clinic', 'Clinic - doctor', 'Director of the hospital', 'Registration employee',
    'Form received by', 'Application received by', 'Request approved by manager', 'Permit issued by', 'Checked by', 'To be completed by the office', 'For clinic use', 'For office use only', 'Hospital use only', 'For staff use only', 'Application auditor',
    'مدير المركز', 'مشرف المركز', 'طبيب العيادة', 'ممرض العيادة', 'معلم المركز', 'مستلم الطلب', 'معتمد الطلب', 'مراجع الطلب', 'مدقق النموذج', 'موظف التسجيل', 'كفيل مقدم الطلب', 'مرافق الزيارة', 'المدير المعتمد للطلب', 'المدير - المركز', 'نموذج موافقة المدير',
    'الموظف المختص', 'موظف الاستقبال', 'Reception staff', 'For use by the office', 'طلب توصية المدير',
    'لاستخدام العيادة', 'للاستخدام الرسمي', 'خاص بالمستشفى', 'خاص بالإدارة', 'يعبأ من قبل الإدارة', 'لاستخدام الموظف المختص',
  ])('under "%s" nothing is ticked', (top) => expect(under(top).filter((value) => !value.endsWith('?'))).toEqual([]));
  it.each([
    'Employee registration form', 'Clinic registration form', 'Visit request', 'Patient registration', 'Training application', 'Doctor visit form', 'Doctor visit', 'Doctor Saleh Clinic', 'Application for manager training', 'Leave request - direct manager', 'Form 12: doctor visit', 'Doctor visit form 2',
    'Application details', 'Visit details', 'To be completed by the applicant', 'Application submitted by', 'Applications received by 5 March are considered', 'Form to be completed by hand', 'Please return this form to your manager',
    'طلب إجازة', 'نموذج تسجيل مريض', 'تسجيل مراجع', 'نموذج زيارة الطبيب', 'مجمع الطبيب الحديث', 'بيانات الطلب', 'تفاصيل الزيارة', 'خاص بالمتقدم', 'خاص بمقدم الطلب', 'For use in Saudi Arabia', 'Payment received by cheque', 'يعبأ من قبل المتقدم', 'بيانات الموظف', 'Visit form نموذج زيارة الطبيب',
  ])('under "%s" the person\'s own are ticked', (top) => expect([under(top).length, under(top).filter((value) => value.endsWith('?'))]).toEqual([2, []]));
  // A35: a heading counted only when it named somebody on the list (2026-12-31).
  it.each([
    'School principal', 'Hospital pharmacist', 'Visit host', 'Application assessor', 'Interviewer', 'Site engineer', 'Course instructor', 'Head teacher', 'Contractor', 'Bank teller', 'Technician', 'The translator', 'Employer', 'Company', 'Company information', 'Organisation details', 'Your employer',
    'مستقبل الطلب', 'مقيم الطلب', 'محرر النموذج', 'جهة العمل', 'بيانات جهة العمل', 'الشركة', 'بيانات المنشأة', 'صيدلي المستشفى', 'مضيف الزيارة', 'ناظر المدرسة', 'عميد الكلية', 'المهندس', 'المترجم', 'المستشار',
  ])('under the heading "%s" nothing is ticked, at the top or further down', (heading) => {
    expect(under(heading).filter((value) => !value.endsWith('?'))).toEqual([]);
    const arabic = /[؀-ۿ]/.test(heading);
    expect(offered(arabic ? [[['البريد الإلكتروني:']], [heading], [['رقم الجوال:']]] : [[['Email:']], [heading], [['Mobile:']]])).not.toHaveProperty(arabic ? 'رقم الجوال:' : 'Mobile:', '0501234567');
  });
  it.each([
    'Section B', 'Preferences', 'Gender', 'Cover letter', 'Purchase order', 'Career', 'Disclaimer', 'Waiver', 'Other', 'Register', 'Money transfer', 'Horizon Trading Company', 'Employment', 'Customer', 'New member', 'Membership number', 'Please use capital letters', 'Medical history', 'Engineer registration form', 'Trainer application', 'Company visit request', 'October',
    'موعد الزيارة', 'موضوع الطلب', 'سبب الزيارة', 'مدة التصريح', 'مرفقات الطلب', 'ملخص الطلب', 'مريض العيادة', 'شركة الأفق للتجارة', 'القسم الأول', 'الحالة الاجتماعية', 'معلومات العمل', 'مقدمة', 'ملاحظات', 'نموذج تسجيل مهندس', 'المتقدم',
  ])('under "%s" the person\'s own stay ticked', (heading) => expect([under(heading).length, under(heading).filter((value) => value.endsWith('?'))]).toEqual([2, []]));
  // The first checker's fourth list: a longer list of trades never ends, so only a heading ZOOD knows is ticked (2026-12-31).
  it.each([
    'Notary', 'Approving authority', 'Midwife', 'Paramedic', 'Chef', 'Judge', 'Sheikh', 'Committee members', 'Interview panel', 'References', 'Family', 'Ahmed Saleh', 'Name and signature of the approving authority', 'Insurance company', 'Other contact', 'Property holder', 'Approval', 'Notary public details', 'Bank staff', 'Employee of the bank', 'Pay to', 'Work contact', 'The bank', 'Social worker', 'Previous owner', 'Buyer 2',
    'كاتب العدل', 'المراقب', 'أمين الصندوق', 'رائد الصف', 'الباحث الاجتماعي', 'المرشد الطلابي', 'القاضي', 'العمدة', 'لجنة المقابلة', 'أعضاء اللجنة', 'صاحب الصلاحية', 'أمين السر', 'شيخ القبيلة', 'المعرف', 'المزكي', 'صاحب المنزل', 'مقدم الخدمة', 'شركة التأمين', 'أحمد صالح', 'جهة الاعتماد', 'موظف البنك', 'موظف الاستلام', 'المراجع الداخلي', 'القسم المالي', 'المالك أو الوكيل',
  ])('under "%s", which ZOOD does not know, nothing is ticked', (heading) => {
    expect(under(heading).filter((value) => !value.endsWith('?'))).toEqual([]);
    // The name of the person's own part above it does not make it theirs, and a title over it neither.
    const arabic = /[؀-ۿ]/.test(heading);
    expect(offered(arabic ? [['نموذج طلب'], [heading], [['رقم الجوال:']]] : [['Application form'], [heading], [['Mobile:']]])).not.toHaveProperty(arabic ? 'رقم الجوال:' : 'Mobile:', '0501234567');
  });
  it.each([
    'Owner', 'Owner details', 'Buyer', 'Purchaser', 'Tenant', 'Tenant information', 'Lessee', 'Donor', 'Jobseeker', 'Job seeker', 'Taxpayer', 'Tourist', 'Consumer', 'Depositor', 'Exhibitor', 'Competitor', 'Contributor', 'Petitioner', 'Worker', 'Pensioner', 'Shareholder', 'Farmer', 'Fisher', 'Pilgrim', 'Investor', 'Account holder', 'Card holder',
    'المستفيد', 'المراجع', 'المالك', 'بيانات المالك', 'المشتري', 'المستأجر', 'المتبرع', 'المكلف', 'المودع', 'المتقاعد', 'المزارع', 'الحاج', 'المعتمر', 'المساهم', 'المتسابق', 'المستثمر', 'العامل', 'الباحث عن عمل', 'صاحب الطلب', 'صاحب الحساب', 'Tenant المستأجر',
  ])('under "%s", the one part of the form with a person in it, the person\'s own are ticked', (heading) => expect([under(heading).length, under(heading).filter((value) => value.endsWith('?'))]).toEqual([2, []]));
  it.each([
    'Contact details', 'Personal data', 'Section 2: contact information', 'Part two', 'Step 1', 'Terms and conditions', 'Declaration', 'Marital status', 'Work experience', 'Education', 'Skills', 'Languages', 'Payment method', 'Annual leave', 'Leave type', 'Loan amount', 'Rental agreement', 'Employment contract', 'Salary certificate', 'Reason for leave', 'Travel details', 'Order details', 'Subscription type', 'Date and time', 'Notes', 'Additional information', 'Home address', 'Bank details', 'Required documents', 'Please complete all fields', 'Fields marked with * are required', 'January 2027', 'Ref no 1204', 'Kingdom of Saudi Arabia', 'Riyadh University', 'Ministry of Health', 'We are happy to help you', 'Customer satisfaction survey', 'Main contact', 'Leave dates', 'End of service', 'Confidential', 'HR-FM-01', 'www.example.sa',
    'بيانات التواصل', 'البيانات الأساسية', 'القسم الثاني', 'الجزء الثالث: بيانات الاتصال', 'الشروط والأحكام', 'إقرار وتعهد', 'المؤهلات العلمية', 'الخبرات العملية', 'اللغات', 'طريقة الدفع', 'نوع الإجازة', 'إجازة سنوية', 'مبلغ القرض', 'عقد إيجار', 'عقد عمل', 'شهادة راتب', 'المستندات المطلوبة', 'معلومات إضافية', 'عنوان السكن', 'البيانات البنكية', 'يرجى تعبئة جميع الحقول', 'المملكة العربية السعودية', 'وزارة الصحة', 'جامعة الملك سعود', 'بسم الله الرحمن الرحيم', 'يناير 2027', 'أولاً: البيانات الشخصية', 'الحساب البنكي', 'إخلاء طرف', 'سري للغاية',
  ])('under the ordinary heading "%s" the person\'s own stay ticked', (heading) => expect([under(heading).length, under(heading).filter((value) => value.endsWith('?'))]).toEqual([2, []]));
  // A36: more of what a form calls the person who fills it in. «رئيسي» is "main", not a head («رئيس»).
  it.each(['Signatory details', 'Signatory', 'Declarant', 'مقدم الطلب الرئيسي', 'العنوان الرئيسي', 'المتقدم الرئيسي', 'النزيل', 'بيانات النزيل', 'المشتكي', 'بيانات المشتكي', 'الحاضر'])(
    'under "%s", with nobody else on the form, the person\'s own are ticked',
    (heading) => expect([under(heading).length, under(heading).filter((value) => value.endsWith('?'))]).toEqual([2, []]),
  );
  it.each([
    ['Employee', 'Signatory'], ['Company', 'Signatory'], ['Owner', 'Signatory'], ['Declarant', 'Importer'], ['Applicant', 'Declarant'],
    ['الزائر', 'النزيل'], ['الشركة', 'المشتكي'], ['الموظف', 'المشتكي'],
  ] as const)('with "%s" and "%s" on one form, the second is asked', (first, second) => {
    const arabic = /[؀-ۿ]/.test(second);
    const got = offered(arabic ? [[first], [['الاسم:']], [second], [['رقم الجوال:']]] : [[first], [['Name:']], [second], [['Mobile:']]]);
    expect(got[arabic ? 'رقم الجوال:' : 'Mobile:']).not.toBe('0501234567');
  });
  // A40: the list of somebody's courses was taken for ordinary until 2027-01-01; «الاسم» under it is a course's, as under "Training courses".
  it.each(['الدورات التدريبية', 'بيانات الدورة', 'بيانات المستشفى', 'Training courses', 'Course details'])('under "%s" the person\'s own are shown and asked', (heading) =>
    expect(under(heading).map((value) => value.endsWith('?'))).toEqual([true, true]),
  );
  it.each(['Authorised signatory', 'Bank signatory', 'Bank owner', 'مالك البنك', 'المشتكى عليه', 'رئيس القسم', 'الرئيس المباشر', 'رئيسه', 'المقر الرئيسي', 'المحاضر'])('under "%s" nothing is ticked', (heading) =>
    expect(under(heading).filter((value) => !value.endsWith('?'))).toEqual([]),
  );
  it('«الرئيسي» beside a label is the main one, and «رئيس» somebody else', () => {
    expect(offered([[['رقم الجوال الرئيسي:']]])).toEqual({ 'رقم الجوال الرئيسي:': '0501234567?' });
    expect(offered([[['جوال الرئيس:']], [['جوال رئيس القسم:']], [['جوال رئيسي المباشر:']]])).toEqual({});
  });
  it('a heading one reading of a scan made out is not unknown for what another made of it', () => {
    const readAs = (...tops: string[]) => {
      const pages = tops.map((top) => page([[top], [['رقم الجوال:']]]));
      const box: PageRect = [480, 40, 570, 52];
      const readings = pages.map(({ words }, at) => [{ text: tops[at]!, bbox: box }, ...words.filter((word) => word.bbox[1] > 60)]);
      return [...offersFor(pages[0]!.places, () => readings, me, {}).values()].map((offer) => offer.sure);
    };
    expect(readAs('طلب إجازة', 'la] Lb')).toEqual([true]);
    expect(readAs('la] Lb', 'بيانات التواصل')).toEqual([true]);
    expect(readAs('كاتب العدل', 'wild JS')).toEqual([false]);
    expect(readAs('كاتب العدل', 'by no')).toEqual([false]);
    expect(readAs('الكفيل', 'la] Lb')).toEqual([]);
  });
  // The club's name and address over the title, read in the wrong language, had every place of the page asked.
  it('a letterhead over the title says nothing, whatever a reading makes of it', () => {
    const tops = (...lines: string[]) => page([...lines.map((line) => [line]), [['رقم الجوال:']]]);
    const right = tops('نادي المرفأ للإبحار', 'الرصيف الشمالي', 'استمارة تسجيل في دورة');
    const line = (text: string, at: number): PageWord => ({ text, bbox: [430, 40 + at * 30, 570, 52 + at * 30] });
    const wrong = [line('gg EA a] gol', 0), line('Asi MI Al ll', 1), line('5095 6 Jud 5) La!', 2)];
    const sure = (...readings: PageWord[][]) => [...offersFor(right.places, () => readings, me, {}).values()].map((offer) => offer.sure);
    expect([sure(right.words), sure(right.words, wrong), sure(wrong)]).toEqual([[true], [true], [false]]);
    for (const title of ['نوذج تصرخ', 'أطلب اشتراك', 'اسقارة تسجيل في دورة']) expect([title, sure(tops(title).words)]).toEqual([title, [true]]);
    expect(sure(tops('مسجل المرفأ').words)).toEqual([false]);
    // But not over somebody's part further down the page.
    expect(offered([[['Full name:']], [['Email:']], [['ID number:']], ['Notary'], ['Supplier registration'], [['Mobile:']]])).toMatchObject({ 'Mobile:': '0501234567?' });
  });
  it('a line to read, a question and the words of a tick box are no heading; a scrap only one reading has is nothing', () => {
    for (const line of ['One letter in each box, capital letters only', 'Which berth?', 'About the course', 'ما الدورة التي ترغب بها؟', 'عن الدورة']) expect([line, under(line).filter((value) => value.endsWith('?'))]).toEqual([line, []]);
    const { places, words } = page([['Interview'], [['Mobile:']]]);
    const box: Proposal = { ...places[0]!, id: 'box', kind: 'checkbox', name: 'Repair', tooltip: 'Repair', rect: [10, 40, 22, 52] };
    expect(offersFor([box, ...places], () => [words], me, {}).get('p1')?.sure).toBe(true);
    const scrap: PageWord = { text: 'LJ', bbox: [40, 40, 52, 52] };
    const rest = words.filter((word) => word.bbox[1] > 60);
    expect(offersFor(places, () => [[scrap, ...rest], rest], me, {}).get('p1')?.sure).toBe(true);
    // Read the same twice, it is there: "CEO".
    expect(offersFor(places, () => [[{ ...scrap, text: 'CEO' }, ...rest], [{ ...scrap, text: 'CEO' }, ...rest]], me, {}).get('p1')?.sure).toBe(false);
  });
  it('where two people make an agreement, ZOOD cannot tell which one the person is', () => {
    const two = (first: string, second: string) => offered([[first], [['Name:']], [second], [['Mobile:']]]);
    for (const [first, second] of [['Owner', 'Tenant'], ['Buyer', 'Seller'], ['Tenant', 'Landlord'], ['Applicant', 'Owner'], ['Worker', 'Sponsor'], ['Donor', 'Patient'], ['Shareholder', 'Company']] as const) {
      const got = two(first, second);
      expect([first, second, first === 'Applicant' ? got['Mobile:'] : got['Name:']]).toEqual([first, second, first === 'Applicant' ? '0501234567?' : 'Sara Alotaibi?']);
      expect(two(second, first)['Mobile:'] ?? '?').toMatch(first === 'Applicant' ? /./ : /\?$/);
    }
    expect(offered([['المالك'], [['الاسم:']], ['المستأجر'], [['رقم الجوال:']]])).toEqual({ 'الاسم:': 'سارة العتيبي?', 'رقم الجوال:': '0501234567?' });
    // Said by a label, and on another page.
    expect(offered([['Buyer'], [['Mobile:']], [['Seller name:']]])).toEqual({ 'Mobile:': '0501234567?' });
    const [one, other] = [page([['Owner'], [['Name:']]]), page([['Tenant'], [['Mobile:']]])];
    const places = [...one.places, ...other.places.map((place) => ({ ...place, id: 'q', page: 1 }))];
    expect([...offersFor(places, (at) => [at === 0 ? one.words : other.words], me, {}).values()].map((offer) => offer.sure)).toEqual([false, false]);
    // A witness, a manager or whom to call signs beside them, and is nobody's other half.
    expect(two('Tenant', 'Emergency contact')).toEqual({ 'Name:': 'Sara Alotaibi' });
    expect(two('Owner', 'Witness')).toEqual({ 'Name:': 'Sara Alotaibi' });
    // «المستفيد» of a transfer is whoever is paid.
    expect(offered([['المستفيد'], [['الاسم:']], [['رقم الآيبان:']]])).toEqual({ 'الاسم:': 'سارة العتيبي?' });
  });
  it('under the heading of the company its own numbers and the job stay the ones My details holds', () => {
    const work = withValue(withValue(withValue(me, 'employer', 'Horizon Trading'), 'crNumber', '1010101010'), 'jobTitle', 'Engineer');
    const { places, words } = page([['Company information'], [['Company name:']], [['CR number:']], [['Job title:']], [['Employee name:']], [['Email:']]]);
    const offers = offersFor(places, () => [words], work, {});
    expect(places.map((place) => offers.get(place.id)?.sure)).toEqual([true, true, true, true, false]);
  });
  it('a box for the office beside the title does not empty the form', () => {
    expect(offered([['For office use only'], ['Doctor visit form'], [['Name:']], [['Mobile:']]])).toEqual({ 'Name:': 'Sara Alotaibi', 'Mobile:': '0501234567' });
    expect(offered([['For office use only'], ['Personal details'], [['Mobile:']]])).toEqual({ 'Mobile:': '0501234567' });
    expect(offered([['Application form'], [['Name:']], ['For office use only'], [['Mobile:']]])).toEqual({ 'Name:': 'Sara Alotaibi' });
  });
  it('under a title about a relative, a guarantor or an emergency the values are asked, but for what is said to be the person', () => {
    for (const title of ['Emergency contact form', 'Guarantor form']) expect([title, offered([[title], [['Employee name:']], [['Mobile:']]])]).toEqual([title, { 'Employee name:': 'Sara Alotaibi', 'Mobile:': '0501234567?' }]);
    expect(offered([['نموذج الكفيل'], [['الاسم:']], [['رقم الجوال:']]])).toEqual({ 'الاسم:': 'سارة العتيبي?', 'رقم الجوال:': '0501234567?' });
    expect(offered([['Emergency contact form'], ['Employee details'], [['Name:']], ['Emergency contact'], [['Telephone:']]])).toEqual({ 'Name:': 'Sara Alotaibi' });
  });
  it('a heading that is no title still counts, at the top of a page too', () => {
    for (const heading of ['Guarantor', 'Doctor', 'Witness details', 'Second applicant']) expect([heading, offered([[heading], [['Name:']], [['Mobile:']]])]).toEqual([heading, {}]);
    for (const heading of ['الكفيل', 'موافقة المدير', 'مندوب مقدم الطلب', 'المدير المباشر']) expect([heading, offered([[heading], [['الاسم:']], [['رقم الجوال:']]])]).toEqual([heading, {}]);
    // Further down, a form's word makes no title of it.
    expect(offered([[['Full name:']], [['Email:']], [['ID number:']], ['Doctor report'], [['Name:']], [['Mobile:']]])).toEqual({ 'Full name:': 'Sara Alotaibi', 'Email:': 'sara@example.sa', 'ID number:': '1023456789' });
    expect(offered([['Guarantor'], ['Personal information'], [['Mobile:']]])).toEqual({});
  });
  it("after a doctor's name, the patient's own name is the person's, and so is what follows it", () => {
    expect(offered([['العيادة'], [['اسم الطبيب:']], [['اسم المريض:']], [['رقم الجوال:']]])).toEqual({ 'اسم المريض:': 'سارة العتيبي', 'رقم الجوال:': '0501234567' });
  });
  it('a place with no words beside it, a tick box, a signature and a plain date are left empty', () => {
    expect(offered([[['Name', { named: false }]], [['Email', { kind: 'checkbox' }]], [['Name of signatory', { kind: 'signature' }]], [['Date', { kind: 'date' }]]])).toEqual({});
  });
  it('a Hijri date is not given a Gregorian one', () => {
    expect(offered([[['تاريخ الميلاد:', { kind: 'hijri', pattern: 'dd/mm/yyyy هـ' }]]])).toEqual({});
  });
  it('letter boxes: a date is its digits, and a number too long for them is not ticked', () => {
    expect(boxOf({ kind: 'date', pattern: 'dd/mm/yyyy', comb: 8 })).toEqual({ maxLength: 8, datePattern: 'ddmmyyyy' });
    expect(offered([[['Date of birth', { kind: 'date', comb: 8 }]], [['Mobile', { comb: 6 }]]])).toEqual({ 'Date of birth': '07031990', Mobile: '0501234567?' });
  });
  it('words read off a crooked scan are put back where they stand on it', () => {
    const size = { width: 600, height: 800 };
    const [word] = turnedBack([{ text: 'x', bbox: [595, 395, 605, 405] }], 2, size);
    // The page leans counter-clockwise: what is level at the right edge stands higher on the scan.
    expect((word!.bbox[1] + word!.bbox[3]) / 2).toBeCloseTo(400 - 300 * Math.sin(Math.PI / 90), 1);
  });
});
