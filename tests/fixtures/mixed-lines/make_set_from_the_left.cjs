/*
 * set-from-the-left.pdf and set-from-the-left.txt (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. What an Arabic page has that is set from the left: telephone numbers and dates that a
 * careful writer or a program sets so, and contact lines at the left edge, as in the foot of a letter.
 *
 * Page 0: telephone numbers that stand alone, set from the left ("050 555 0134"), and others that do not tell at which end
 * they begin. Page 1: the same numbers as they are typed in an Arabic text, seen with their groups from the right. Page 2:
 * dates after a word, set from the left. Page 3: an Arabic letter whose contact lines are at the left edge, and under them
 * two links that go on in Arabic and run from the left. Page 4: an Arabic page with every line at the left edge, as a
 * program draws it that only knows where a line begins. Page 5: lines in both languages on an English page. Page 6: an
 * Arabic text that runs from the left, for nobody set its direction. Page 7: the head of an English letter with Arabic
 * lines in it, some of which end in an English word.
 *
 * set-from-the-left.txt says what was typed, a line for each: the page (from 0), what it is, which way it runs, and the
 * text, with a tab between them.
 *
 *     node make_set_from_the_left.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const TELEPHONES = [
  '050 555 0134', '055 512 3456', '011 465 7788', '+966 50 555 0134', '9200 12345', '0555 123 456', '800 244 0134', '00966 50 555 0134',
  '011 465 0555', '079 555 0134', '9200 01234', '(011) 465-0134', '920 012 345', '0100 555 0134', '020 7946 0134',
];
const OTHERS = ['1234 5678 9012 3456', '2026 05 14', '10 20 30', '04 333 0909'];
const DATES = ['2027-01-01', '2026-05-04', '2026-12-01', '2026-05-14'];
const LETTER = ['السادة شركة المورد المحترمين', 'نرفق لكم عرض الأسعار المطلوب ونأمل الرد خلال أسبوع من تاريخه.'];
const CONTACTS = [
  'البريد nora@example.sa والموقع www.example.sa', 'البريد الإلكتروني info@example.sa الموقع www.example.sa',
  'هاتف 011-465-7788 فاكس 011-465-7799 الموقع www.example.sa', 'للاستفسار info@example.sa أو support@example.sa',
  'شركة زود ZOOD والشريك شركة نجد NAJD', 'من Ahmed Ali إلى Sara Saleh', 'المورد Apple والموزع Jarir',
];
const LINKS = ['http://www.example.sa/wiki/ دليل الموظف الجديد', 'https://example.sa/ar/الصفحة الرئيسية'];
const PAGE = [
  'شركة زود العقارية', 'بيانات المورد لعام 2026', 'هاتف الشركة Tel 011-222-3344', 'يرجى الاتصال على الرقم قبل الظهر.',
  'العميل: Ahmed Ali جوال 055-765-4321', 'أمر الشراء PO 4500-012', 'البريد nora@example.sa والموقع www.example.sa',
  'السعر 12,500 ريال من 5 أيام', 'طابعة المكتب HP 1320', 'العرض ساري حتى نهاية الشهر.', 'وقّعه المدير في التاريخ أعلاه.',
];
const ENGLISH = [
  'ZOOD Real Estate Company', 'Supplier details for the year 2026', 'هاتف الشركة Tel 011-222-3344', 'Please call the office before noon.',
  'Customer: محمد العتيبي, mobile 055-765-4321', 'أمر الشراء PO 4500-012', 'The office is open from 8-4 on weekdays.',
  'البريد nora@example.sa والموقع www.example.sa', 'طابعة المكتب HP 1320-05', 'This offer is valid until 31-12-2026.',
  'Signed by the manager on the date above.',
];

const UNSET = [
  'يعمل مع متصفح Chrome وبرنامج Reader جيداً.', 'افتح الملف في Word ثم احفظه بصيغة PDF', 'ملف PDF يفتح في كل متصفح.',
  'برنامج ZOOD PDF يدعم العربية', 'اضغط زر Save لحفظ الملف', 'يرجى مراجعة العقد قبل التوقيع.', 'نسخة Windows 11 مدعومة بالكامل',
  'استخدم VPN داخل الشبكة فقط', 'البريد info@example.sa للاستفسار', 'العميل Ahmed Ali من الرياض', 'info@example.sa للاستفسار والدعم',
  'Windows 11 مدعوم بالكامل', 'طابعة المكتب HP 1320', 'www.example.sa موقع الشركة',
];

const HEAD = [
  'المرجع: HR-2026-015', 'التاريخ: 14/05/2026', 'صفحة 3 من 12', 'مدير الموارد البشرية', 'نسخة إلى قسم IT', 'البريد: hr@example.sa',
  'مدير تقنية المعلومات', 'عرض خاص بموظفي شركة ZOOD', 'إعداد: فريق ZOOD PDF', 'Riyadh, 14 May 2026', 'Contact: خالد الحربي', 'Ref. 45/A',
  'الهاتف: 0114657788', 'الفاكس: 0114657799', 'إدارة HR', 'الرقم الضريبي: 300012345600003', 'رقم الطلب PO-2026-0457', 'تحويلة 204',
];

const truth = [];
let page = 0;
const say = (what, dir, text) => {
  truth.push([page, what, dir, text].join('\t'));
  return text;
};
const from_left = (text) => `<bdi dir=ltr>${text}</bdi>`;
const lines = (texts) => texts.map((text) => `<p>${text}</p>`).join('');
const sheets = [
  () => `<div dir=rtl>${lines(LETTER)}${lines([...TELEPHONES, ...OTHERS].map((number) => from_left(say('line', 'rtl', number))))}</div>`,
  () => `<div dir=rtl>${lines(LETTER)}${lines([...TELEPHONES, ...OTHERS].map((number) => say('line', 'rtl', number)))}</div>`,
  () => `<div dir=rtl>${lines(DATES.map((date) => say('line', 'rtl', `تاريخ العقد ${date}`).replace(date, from_left(date))))}</div>`,
  () => `<div dir=rtl>${lines(LETTER)}<div class=left>${lines(CONTACTS.map((text) => say('line', 'rtl', text)))}</div>
    <div dir=ltr>${lines(LINKS.map((text) => say('line', 'ltr', text)))}</div></div>`,
  () => `<div dir=rtl class=left>${lines(PAGE.map((text) => say('line', 'rtl', text)))}</div>`,
  () => `<div dir=ltr>${lines(ENGLISH.map((text) => say('line', 'ltr', text)))}</div>`,
  () => `<div>${lines(UNSET.map((text) => say('line', 'ltr', text)))}</div>`,
  () => `<div dir=ltr>${lines(HEAD.map((text) => say('line', 'ltr', text)))}</div>`,
];

(async () => {
  let body = '';
  for (const sheet of sheets) {
    body += `<section>${sheet()}</section>`;
    page += 1;
  }
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>${face('Plex', 'IBMPlexSansArabic-Regular.ttf')}
    @page { size: A4; margin: 14mm } body { margin: 0; font: 15px/1.6 Plex } section { break-after: page } p { margin: 7px 0 }
    .left { text-align: left }</style>${body}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'set-from-the-left.pdf'), preferCSSPageSize: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'set-from-the-left.txt'), `${truth.join('\n')}\n`);
  console.log(page, 'pages', truth.length, 'texts');
})();
