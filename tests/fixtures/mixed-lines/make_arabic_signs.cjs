/*
 * arabic-signs.pdf and arabic-signs.txt (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. The Arabic semicolon and question mark run from the right as Arabic letters do, which the
 * Arabic comma does not: of two Latin names with one of them between, the second stands on the left of the first.
 *
 * arabic-signs.txt says what was typed, a line for each: the page (from 0), "line", which way it runs, and the text, with a
 * tab between them.
 *
 *     node make_arabic_signs.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const plex = fs.readFileSync(path.join(__dirname, '../../fonts/IBMPlexSansArabic-Regular.ttf')).toString('base64');
const SHEETS = [
  ['rtl', [
    'البرامج المستخدمة: Word؛ Excel؛ PowerPoint.',
    'يعمل القسم على SAP؛ Oracle وغيرها من الأنظمة.',
    'هل تستخدم Windows؟ macOS مدعوم أيضاً.',
    'هل الملف بصيغة PDF؟ Word لا يكفي.',
    'الموردون: Dell؛ HP؛ Lenovo؛ Cisco',
    'المرفقات: Invoice 2026؛ Contract 12؛ Annex B',
    'الأجهزة: iPhone 15؛ iPad 10؛ 3 شاشات',
    'المقاسات: 16 GB؛ 32 GB؛ 64 GB',
    'الأسعار: SR 250؛ SR 300',
    'البرامج: Microsoft Word؛ Adobe Acrobat Reader؛ ZOOD',
    'الأنظمة (Windows؛ macOS؛ Linux) مدعومة',
    'الأنظمة (Windows 11)؛ Linux مدعومة',
    'المواقع: www.example.sa؛ info@example.sa',
    'هل وصل الملف؟ نعم؛ وصل أمس.',
    'الأرقام: 12؛ 15؛ 18',
    'الأرقام: ١٢؛ ١٥؛ ١٨',
    'التواريخ: 14/05/2026؛ 15/05/2026',
    'البرامج: Word, Excel, PowerPoint.',
    'البرامج: Word، Excel، PowerPoint.',
    'Word؛ Excel؛ PowerPoint كلها متاحة',
    'الإصدار Office 365؛ 2024 أو أحدث',
    'استخدم «Word»؛ «Excel» للتقارير',
  ]],
  ['ltr', [
    'The programs are Word; Excel; PowerPoint.',
    'The word كتاب؛ is a book.',
    'The words كتاب؛ قلم are two.',
    'He asked كيف؟ and left.',
    'He asked كيف الحال؟ أين أنت؟ and left.',
  ]],
];

(async () => {
  const truth = SHEETS.flatMap(([dir, lines], page) => lines.map((line) => [page, 'line', dir, line].join('\t')));
  const body = SHEETS.map(([dir, lines]) => `<section dir=${dir}>${lines.map((line) => `<p>${line}</p>`).join('')}</section>`).join('');
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>@font-face { font-family: Plex; src: url(data:font/ttf;base64,${plex}) }
    @page { size: A4; margin: 14mm } body { margin: 0; font: 13px/1.5 Plex } section { break-after: page } p { margin: 0 0 14px }</style>${body}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'arabic-signs.pdf'), preferCSSPageSize: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'arabic-signs.txt'), `${truth.join('\n')}\n`);
})();
