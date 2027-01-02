/*
 * two-languages.pdf and two-languages.txt (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. Papers that have the two languages side by side: a contract with its English beside its
 * Arabic, a form with an English label on one side and an Arabic one on the other, and tables whose cells hold a size, a
 * date or an hour. Each half of a row runs its own way, and is a text of its own.
 *
 * two-languages.txt says what was typed, a line for each: the page (from 0), what it is, which way it runs ("any": what
 * is written in the middle of a cell, where it makes no difference), and the text, with a tab between them. "half": one
 * side of a row, a text of its own in Edit. "row": the cells of a row, a tab between them. "line": it stands alone.
 *
 *     node make_two_languages.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const CONTRACT = [
  ['1. Parties', '١. الأطراف'],
  ['This agreement is made between Al Nakheel Trading Company, called the First Party, and the employee named below, called the Second Party.',
    'أبرم هذا العقد بين شركة النخيل للتجارة ويشار إليها بالطرف الأول، والموظف المذكور أدناه ويشار إليه بالطرف الثاني.'],
  ['Duties', 'المهام'],
  ['The Second Party shall work as an IT Support Engineer, and shall keep the systems of the First Party running, such as SAP and Microsoft 365.',
    'يعمل الطرف الثاني بوظيفة مهندس دعم فني، ويحافظ على تشغيل أنظمة الطرف الأول مثل SAP وMicrosoft 365، ويرفع تقريراً كل أسبوع.'],
  ['3. Salary', '٣. الراتب'],
  ['The First Party shall pay a basic salary of SAR 9,500 each month, and a housing allowance of 25% of it',
    'يدفع الطرف الأول راتباً أساسياً قدره 9,500 ريال شهرياً، وبدل سكن بنسبة 25% منه'],
  ['Term', 'المدة'],
  ['The term of this agreement is one year from 1 March 2027. It is renewed by itself unless one of the parties says otherwise in writing 60 days before it ends.',
    'مدة هذا العقد سنة واحدة تبدأ من 1 مارس 2027، ويتجدد تلقائياً ما لم يخطر أحد الطرفين الآخر كتابةً قبل نهايته بستين يوماً.'],
];
const FORM = [
  ['Employee name', 'محمد سالم العتيبي', 'اسم الموظف'], ['ID number', '1020304050', 'رقم الهوية'], ['Nationality', 'سعودي', 'الجنسية'],
  ['Department', 'Information Technology', 'القسم'], ['Job title', 'IT Support Engineer', 'المسمى الوظيفي'], ['Date of joining', '12 March 2026', 'تاريخ المباشرة'],
  ['Mobile', '0500000000', 'الجوال'], ['E-mail', 'info@example.com', 'البريد الإلكتروني'], ['Salary', '9,500.00', 'الراتب'], ['Manager', 'Sara Al-Harbi', 'المدير المباشر'],
];
// What is measured, in a table of its own; then each row alone on a page, where nothing beside it tells which way it runs.
const ARABIC = [
  ['الذاكرة', '16 GB'], ['القرص', '512 GB SSD'], ['تاريخ التسليم', '12 March 2026'], ['وقت الحضور', '9:30 AM'], ['درجة الحرارة', '25°C'],
  ['المعالج', 'Intel Core i7'], ['الشاشة', '27 inch'], ['النظام', 'Windows 11 Pro'], ['الوزن', '1.4 kg'], ['السرعة', '100 Mbps'],
  ['آخر تحديث', '3 June 2027'], ['الضمان', '24 شهراً'], ['المعيار', 'ISO 27001'], ['الانصراف', '4:00 PM'], ['الطراز', 'Galaxy S24'],
];
const ENGLISH = [
  ['Memory', '16 GB'], ['Disk', '512 GB SSD'], ['Delivered', '12 March 2026'], ['Arrival', '9:30 AM'], ['Heat', '25°C'],
  ['System', 'Windows 11 Pro'], ['Weight', '1.4 kg'], ['Standard', 'ISO 27001'], ['Model', 'Galaxy S24'],
];

const truth = [];
let page = 0;
const say = (what, dir, ...texts) => {
  truth.push([page, what, dir, ...texts].join('\t'));
  return texts;
};
const side = (dir, text) => `<td dir=${dir}>${say('half', dir, text)}</td>`;
const contract = (first) => `<table class=halves dir=${first}>${CONTRACT.map(([en, ar]) =>
  `<tr>${first === 'ltr' ? side('ltr', en) + side('rtl', ar) : side('rtl', ar) + side('ltr', en)}</tr>`).join('')}</table>`;
const form = (first) => `<table dir=${first}>${FORM.map(([en, value, ar]) => {
  const middle = () => `<td class=mid>${say('half', 'any', value)}</td>`;
  return `<tr>${first === 'ltr' ? side('ltr', en) + middle() + side('rtl', ar) : side('rtl', ar) + middle() + side('ltr', en)}</tr>`;
}).join('')}</table>`;
const table = (dir, rows) => `<table dir=${dir}>${rows.map((cells) => `<tr>${say('row', dir, ...cells).map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`;

const sheets = [
  ['one', () => contract('ltr')],
  ['book justify', () => contract('rtl')],
  ['one', () => form('rtl')],
  ['two', () => form('ltr')],
  ['one', () => table('rtl', ARABIC)],
  ['one', () => table('ltr', ENGLISH)],
  ['one', () => `<div dir=rtl>${ARABIC.map(([, text]) => `<p>${say('line', 'rtl', text)}</p>`).join('')}</div>`],
  ...ARABIC.map((row) => ['one', () => table('rtl', [row])]),
];

(async () => {
  let body = '';
  for (const [look, sheet] of sheets) {
    body += `<section class="${look}">${sheet()}</section>`;
    page += 1;
  }
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>${face('Inter', 'Inter-Variable.ttf')}${face('Cairo', 'Cairo-Variable.ttf')}${face('Amiri', 'Amiri-Regular.ttf')}${face('Plex', 'IBMPlexSansArabic-Regular.ttf')}
    body { margin: 20px } section { break-after: page } .one { font: 12px/1.6 Plex } .two { font: 11.5px/1.65 Inter, Cairo } .book { font: 13.5px/1.6 Amiri }
    table { width: 100%; border-collapse: collapse; font: inherit } td { padding: 4px 10px; border: 1px solid #999; vertical-align: top }
    .halves { table-layout: fixed } .justify td { text-align: justify } .mid { text-align: center } p { margin: 14px 0 }</style>${body}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'two-languages.pdf'), width: '700px', height: '900px' });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'two-languages.txt'), `${truth.join('\n')}\n`);
  console.log(`${truth.length} texts on ${page} pages`);
})();
