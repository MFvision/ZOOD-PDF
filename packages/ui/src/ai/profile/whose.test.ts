import { describe, expect, it } from 'vitest';
import { fieldTarget, targetFor } from './wallet';

/** Whose detail a label asks for (A6, 2026-12-31): the person's own, or somebody else's. */
const read = (labels: readonly string[]) => labels.map((label) => [label, targetFor(label, {})]);
const as = (labels: readonly string[], target: string | null) => labels.map((label) => [label, target]);

describe('still the person’s own', () => {
  it.each<[string, string[]]>([
    ['nameEn', ['Name', 'Full name:', '1. Name', 'Employee name', 'Applicant’s full name', 'Name (as shown in passport)', 'Name as per ID', 'NAME *', 'Please print your name', 'Customer name', 'Name & Signature']],
    ['nameAr', ['الاسم', 'اسم الموظف', 'اسم مقدم الطلب', 'الاسم الرباعي', 'الاسم كما في الهوية', 'الاسم حسب جواز السفر', 'اسم العميل', 'اسم المشترك', 'اسم الموظف / Employee Name', 'اسمك الكامل']],
    ['nationalId', ['ID Number', 'National ID / Iqama No.', 'Employee national ID', 'رقم الهوية / الإقامة', 'رقم هوية مقدم الطلب', 'رقم الهوية الوطنية للموظف', 'Your ID number (10 digits)']],
    ['phone', ['Mobile number (WhatsApp)', 'رقم الجوال المسجل في أبشر', 'رقم جوال الموظف', 'Phone no.', 'رقم الجوال ام الهاتف']],
    ['email', ['Email address (official)', 'Employee e-mail', 'البريد الإلكتروني للموظف']],
    ['passportNo', ['Passport No.', 'رقم جواز السفر']],
    ['passportExpiry', ['Passport expiry date', 'Expiry date of passport', 'تاريخ انتهاء جواز السفر', 'تاريخ انتهاء الجواز']],
    ['birthDate', ['Date of birth', 'تاريخ الميلاد', 'تاريخ الميلاد (هجري)', 'Birth date (dd/mm/yyyy)']],
    ['employer', ['Company name', 'Current employer', 'Name of employer', 'جهة العمل', 'اسم الشركة']],
    ['crNumber', ['Company CR number', 'رقم السجل التجاري للشركة']],
    ['vatNumber', ['Company VAT number', 'الرقم الضريبي للشركة']],
    ['bank.iban', ['Bank account number', 'رقم الحساب البنكي (الآيبان)', 'IBAN No.']],
    ['bank.holder', ['Account holder name', 'اسم صاحب الحساب']],
    ['bank.bank', ['Name of bank', 'اسم البنك']],
    ['address.city', ['City', 'اسم المدينة']],
    ['address.text', ['Home address', 'عنوان السكن العنوان', 'Permanent address']],
    ['jobTitle', ['Job title', 'Position', 'المسمى الوظيفي']],
  ])('%s', (target, labels) => expect(read(labels)).toEqual(as(labels, target)));
});

describe('somebody else’s, or something else', () => {
  it('people', () => {
    const labels = [
      "Manager's email", 'Direct manager phone', 'Next of kin phone', 'Name of person to contact', 'Contact person mobile', 'Sponsor ID number', 'Children names', 'Guarantor national ID',
      'Dependents’ names', 'Previous employer', 'Approved by (name)', 'اسم الأم', 'رقم جوال الأب', 'اسم والدتك', 'رقم جوال الزوجة', 'رقم هوية الضامن', 'هاتف المشرف', 'البريد الإلكتروني للمدير', 'اسم ولي الأمر',
      'اسم صاحب العمل', 'رقم هوية المرافق', 'جوال أقرب شخص', 'جنسية الزوج', 'تاريخ ميلاد الابن تاريخ الميلاد', 'الطرف الثاني رقم الهوية', 'اسم وتوقيع المدير',
    ];
    expect(read(labels)).toEqual(as(labels, null));
  });
  it('bodies and things', () => {
    const labels = ['School name', 'Supplier phone', 'Bank address', 'File name', 'User name', 'Transaction ID number', 'Order ID no', 'اسم المنتج', 'اسم الجهة', 'City of birth', 'مدينة الميلاد', 'بلد الميلاد', 'Place of issue (passport)', 'جهة إصدار الهوية', 'Company phone number', 'Company website', 'نشاط الشركة', 'Bank SWIFT code', 'Position applied for', 'هاتف المنشأة'];
    expect(read(labels)).toEqual(as(labels, null));
  });
  it('a part of the name is not the whole of it', () => {
    const labels = ['First name', 'Last name', 'Family name', 'الاسم الأول', 'اسم العائلة'];
    expect(read(labels)).toEqual(as(labels, null));
  });
  it('whichever of the box’s words says so', () => {
    expect(fieldTarget({ name: 'emergency_phone', label: 'Phone' }, {})).toBeNull();
    expect(fieldTarget({ name: 'Text1', label: 'Name', tooltip: 'Manager name' }, {})).toBeNull();
    // Words that ask for something else are not overruled by the box's name.
    expect(fieldTarget({ name: 'name', label: 'Project name' }, {})).toBeNull();
    expect(fieldTarget({ name: 'managerName', label: '' }, {})).toBeNull();
    // An odd name does not take a clear label's detail away.
    expect(fieldTarget({ name: 'topmostSubform[0].Page1[0].f1_name_x[0]', label: 'Full name' }, {})).toBe('nameEn');
    // What the person taught it stands.
    expect(fieldTarget({ name: 'Text1', label: 'Emergency phone' }, { 'emergency phone': 'phone2' })).toBe('phone2');
  });
});
