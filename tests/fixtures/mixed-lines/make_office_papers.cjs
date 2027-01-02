/*
 * office-papers.pdf and office-papers.txt (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. What people write with Arabic and Latin words in one line, in a page that runs from
 * right to left and in one that runs from left to right: names of programs, sizes, dates, percent signs, brackets, titles
 * in two languages, rows of a table, paragraphs. Such a line looks the same whichever way it runs, so what was typed has
 * to be told from what stands in it and beside it.
 *
 * office-papers.txt says what was typed, a line for each: the page (from 0), what it is, which way it runs, and the text,
 * with a tab between them. "line": it stands on one line. "text": a paragraph that goes over several. "row": the cells of
 * a row, a tab between them.
 *
 *     node make_office_papers.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

// Lines of their own, of which the same are set as a list and in a table's cells.
const ARABIC = [
  'استخدام Microsoft Teams', 'Microsoft Teams هو برنامج الاجتماعات المعتمد', 'SAP نظام إدارة الموارد', 'دليل استخدام ZOOD PDF على Windows 11',
  'ZOOD PDF محرر ملفات عربي أولاً', 'إعداد البريد في Outlook.', 'تحميل Google Chrome، ثم فتح الملف.', 'البريد: info@example.com', 'الموقع www.example.com للتسجيل',
  'QR: رمز الدخول السريع', 'ABC للتجارة والمقاولات', 'المرجع: INV-2026-0042', 'INV-2026-0042 رقم الفاتورة', 'الطابق 3، مبنى B', 'هل يدعم النظام PDF؟', 'Wi-Fi متاح في كل الأدوار',
  'تاريخ الإصدار: 12 March 2026', 'اسم المستخدم (User name)', '(User name) اسم المستخدم', 'حفظ باسم PDF/A أو DOCX', 'اختر File ثم Save As من القائمة', 'خادم SQL Server 2022',
  'المؤهل: بكالوريوس Computer Science من جامعة المدينة', 'المهارات: Docker و Kubernetes و Terraform', 'Kubernetes، Docker، Terraform', 'AWS Certified Solutions Architect عام 2021', 'Python وJavaScript وGo',
  'اللغات: العربية (اللغة الأم)، English (IELTS 7.5)', 'الجوال: +966 50 000 0000', 'نسبة إنجاز المشروع 72.5% في نهاية Q3.', 'الأسعار لا تشمل ضريبة القيمة المضافة (VAT) 15%.',
  'الاسم / Name', 'رقم الموظف Employee ID', 'المسمى الوظيفي (Job title)', 'درجة الحرارة في الخادم 25°C', 'يدعم الجهاز USB-C وBluetooth 5.3', 'USB-C وBluetooth 5.3 متوفران', 'استخدم Ctrl+C للنسخ وCtrl+V للصق.',
  'صفحة 3 من 12 | ZOOD PDF', 'README.md يشرح طريقة التثبيت', 'معيار ISO 27001:2022 لأمن المعلومات', 'لماذا Linux؟',
  'الصفحات 12-15 من الدليل', 'الأعوام 2019-2024', 'سعة القرص 256 GB والذاكرة 16 GB RAM', 'السرعة 100 Mbps للتحميل', 'خصم 50% على Google Workspace', 'في عام 2026، Microsoft أعلنت عن نسخة جديدة', 'الدرس 3 – Excel للمبتدئين', 'الفصل 2: Introduction to Python',
  'المادة (5) من العقد', 'رقم الآيبان: SA03 8000 0000 6080 1016 7519', 'تم الدفع (مدى / Visa / Mastercard)', 'القسط 1/12', 'الساعة 9:30 AM بتوقيت الرياض', 'شركة Example (Riyadh) المحدودة',
  'مدير المشروع | Project Manager', 'نظام ERP (Enterprise Resource Planning) موحد', 'نظام Enterprise Resource Planning (ERP) موحد', 'الشهادة: CCNA 200-301', 'Samsung Galaxy S24 (256 GB) متوفر', 'فاتورة رقم INV-889 بتاريخ 5 May 2027',
];
const ENGLISH = [
  'The word كتاب means book', 'كتاب means book', 'The word for book is كتاب', 'The word for book is كتاب.', 'City: الرياض', 'محرر زود is an Arabic-first editor', 'Street: طريق الملك فهد, Riyadh', 'Press حفظ to keep the file',
  'Press إلغاء, then حفظ.', 'The stamp says مدفوع (paid).', 'Form نموذج ١٢ is out of date', 'From الرياض to جدة', 'Customer: شركة النخيل (Al Nakheel Co.)', 'Translate «مرحبا» into English', 'الرياض, Saudi Arabia',
  'Prices do not include VAT (ضريبة القيمة المضافة).', 'Deliver to: مبنى الإدارة', 'The sign on the door says مستودع ٤.', 'He wrote «سنبدأ العمل غداً صباحاً» on the whiteboard and left.', 'Enclosed: نسخة من السجل التجاري',
  'Name / الاسم', 'Employee ID رقم الموظف', 'Nationality / الجنسية', 'Page 3 of 12 | محرر زود', 'Saudi riyal (ر.س) is the currency.', 'Send it to خالد, then to نورة.', 'Typed as شكراً!', 'محمد and أحمد are on leave',
  'The price is 250 ريال per night.', 'Translate: شكراً = thank you', 'The letters ا، ب، ت come first.', 'See صفحة ١٢ for details.', 'Riyadh (الرياض) and Jeddah (جدة)', 'Invoice for شركة زود (Zood Co.), Riyadh', 'Ask for قهوة عربية (سعودية) at the desk', 'Written by د. سارة الحربي, 2027',
];
const ARABIC_TEXTS = [
  'يعتمد الفريق على Microsoft Teams في الاجتماعات اليومية، وعلى SharePoint Online في حفظ الملفات، ثم ترسل النسخة النهائية عبر Outlook إلى مدير الإدارة قبل نهاية يوم الخميس من كل أسبوع.',
  'Microsoft Teams, SharePoint Online, Power BI و Google Chrome برامج يحتاجها كل موظف جديد، ويطلبها مدير الإدارة من فريق الدعم الفني عبر نموذج IT-204 قبل أول يوم عمل له في الشركة.',
  'أطلقت الشركة نسختها الجديدة من ZOOD PDF في 14 March 2027، وتدعم Windows 11 وAndroid، وبلغت نسبة رضا العملاء 96% في أول شهر. ويبلغ حجم التطبيق 85 MB فقط، ويعمل دون اتصال بالإنترنت على أجهزة بذاكرة 4 GB أو أكثر.',
  'Mark Lee عرض نتائج اختبار النظام الجديد، وذكر أن Oracle سترسل نسخة محدثة قبل نهاية الشهر، وأن الفريق ينتظر موافقة الإدارة المالية.',
];
const ENGLISH_TEXTS = [
  'Write the word شكرا at the top of the letter, then the name of the company, شركة النخيل للتجارة, and its city, الرياض, before the date. The stamp مدفوع goes at the foot of the last page, beside the name of the manager, محمد العتيبي.',
  'The new edition was launched in الرياض on 14 March 2027 under the slogan أسرع وأبسط, and 96% of customers in المنطقة الشرقية said they would recommend it to a friend. The app is called محرر زود.',
];
const TABLES = [
  ['rtl', [['الصنف', 'الوصف', 'الكمية', 'السعر'], ['HP LaserJet Pro', 'طابعة ليزر', '4', '1,150.00'], ['كابل HDMI', 'طول 3 متر', '20', '45.00'], ['حبر أصلي', 'HP 59A أسود', '8', '310.00'], ['ضمان', '3 سنوات لدى Dell', '12', '150.00']]],
  ['ltr', [['Item', 'Arabic name', 'Qty', 'Price'], ['Office chair', 'كرسي مكتب', '14', '350.00'], ['Meeting table', 'طاولة اجتماعات', '2', '1,900.00'], ['Whiteboard', 'سبورة بيضاء', '5', '210.00'], ['Water dispenser', 'برادة ماء', '3', '640.00']]],
  ['ltr', [['No.', 'City', 'In Arabic', 'Region'], ['1', 'Riyadh', 'الرياض', 'Central'], ['2', 'Jeddah', 'جدة', 'West'], ['3', 'Dammam', 'الدمام', 'East'], ['4', 'Abha', 'أبها', 'South']]],
];

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const truth = [];
let page = 0;
const say = (what, dir, ...texts) => {
  truth.push([page, what, dir, ...texts].join('\t'));
  return texts.map(escape);
};
const halves = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, n) => list.slice(n * size, (n + 1) * size));

const sheets = [];
for (const [list, dir] of [[ARABIC, 'rtl'], [ENGLISH, 'ltr']]) {
  for (const some of halves(list, 32)) {
    // Each with room over and under it; then one right under another.
    sheets.push(() => some.map((text) => `<h3 dir=${dir}>${say('line', dir, text)}</h3>`).join(''));
    sheets.push(() => `<ul dir=${dir}>${some.map((text) => `<li>${say('line', dir, text)}</li>`).join('')}</ul>`);
  }
}
sheets.push(() => TABLES.map(([dir, rows]) => `<table dir=${dir}>${rows.map((cells) => `<tr>${say('row', dir, ...cells).map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`).join('<br>'));
for (const [texts, dir] of [[ARABIC_TEXTS, 'rtl'], [ENGLISH_TEXTS, 'ltr']])
  sheets.push(() => texts.flatMap((text) => [[330, 'start'], [450, 'justify']].map(([wide, edges]) => `<p dir=${dir} style="width:${wide}px;text-align:${edges}">${say('text', dir, text)}</p>`)).join(''));
// A text in the one language after one in the other.
sheets.push(() => [0, 1].map((n) => `<p dir=ltr style="width:420px">${say('text', 'ltr', ENGLISH_TEXTS[n])}</p><p dir=rtl style="width:420px">${say('text', 'rtl', ARABIC_TEXTS[n + 1])}</p>`).join(''));

(async () => {
  let body = '';
  for (const sheet of sheets) {
    body += `<section>${sheet()}</section>`;
    page += 1;
  }
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>${face('Plex', 'IBMPlexSansArabic-Regular.ttf')}
    body { margin: 20px; font: 13px/1.6 Plex } section { break-after: page } h3 { font: 14px/1.3 Plex; margin: 14px 0 }
    p { margin: 0 0 14px } td { padding: 3px 16px; border-bottom: 1px solid #ccc }</style>${body}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'office-papers.pdf'), width: '620px', height: '1120px' });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'office-papers.txt'), `${truth.join('\n')}\n`);
  console.log(`${truth.length} texts on ${page} pages`);
})();
