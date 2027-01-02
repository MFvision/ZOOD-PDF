/*
 * close-tables.pdf (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Tables without lines set close under one another, with the columns of each where the
 * next one has none, or of other widths: taken together they line up in nothing.
 *
 *   1  two of two columns, then one of three
 *   2  one of two columns with no headings over one of three
 *   3  three with no headings, the rows of the second far apart
 *
 *     node make_close_tables.cjs     (playwright)
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const face = fs.readFileSync(path.join(__dirname, '../../../packages/ui/public/fonts/Cairo-Variable.ttf')).toString('base64');
const CITY = ['المدينة', 'الرياض', 'جدة', 'الدمام', 'أبها'];
const ROLE = ['الوظيفة', 'مدير المشروع', 'محاسب', 'مهندس موقع', 'مشرف السلامة'];
const DEPT = ['القسم', 'المالية', 'الصيانة', 'المبيعات', 'الموارد البشرية'];
const WORK = ['العمل', 'تسليم المفاتيح للمستأجر', 'مراجعة عقود الصيانة', 'تجديد رخصة البلدية', 'فحص المصاعد السنوي'];
const NAME = ['City', 'Riyadh', 'Jeddah', 'Dammam', 'Abha'];

const table = (columns, { from = 0, pad = 5 } = {}) =>
  `<table>${columns[0].slice(from).map((_, r) => `<tr>${columns.map((c) => `<td style="padding:${pad}px 26px">${c[r + from]}</td>`).join('')}</tr>`).join('')}</table>`;
const pages = [
  [table([CITY, ROLE]), table([WORK, DEPT]), table([ROLE, DEPT, CITY])],
  [table([WORK, DEPT], { from: 1 }), table([ROLE, DEPT, CITY], { pad: 7 })],
  [table([WORK, DEPT], { from: 1, pad: 3 }), table([NAME, CITY], { from: 1, pad: 9 }), table([DEPT, WORK], { from: 1, pad: 4 })],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<html dir="rtl"><style>
    @font-face { font-family: Cairo; src: url(data:font/ttf;base64,${face}); font-weight: 200 900 }
    @page { size: 150mm 250mm; margin: 12mm }
    body { margin: 0; font: 11pt Cairo } section { break-after: page }
    table { border-collapse: collapse; white-space: nowrap; margin: 0 0 22px }
  </style>${pages.map((p) => `<section>${p.join('')}</section>`).join('')}</html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'close-tables.pdf'), preferCSSPageSize: true });
  await browser.close();
})();
