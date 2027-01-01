/**
 * arabic-table.pdf: a page as Chrome prints it, holding an Arabic table with
 * lines only under its rows. Its codes start with 0, its losses are in
 * brackets and its last column wraps, which is what the iPhone's Excel got
 * wrong (bug list, J14). The names are made up.
 *
 *   node tests/fixtures/export/make_table.cjs      (needs Playwright)
 */
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require('playwright');

const font = readFileSync(join(__dirname, '../../fonts/Amiri-Regular.ttf')).toString('base64');
const titles = ['م', 'الاسم', 'رقم الموظف', 'الراتب', 'الحسم', 'البيان'];
const rows = [
  ['1', 'سارة العتيبي', '00123', '5,000.50', '(100)', 'أجهزة مكتبية للفرع الرئيسي في الرياض حسب العقد'],
  ['2', 'خالد الدوسري', '00124', '6,250.00', '-', 'صيانة'],
  ['3', 'ريم الشهري', '00125', '7,100.25', '(20)', 'توريد وتركيب أثاث للفرع الثاني في جدة حسب العقد'],
];
const row = (cells, tag) => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<html dir="rtl" lang="ar"><style>
    @font-face { font-family: A; src: url(data:font/ttf;base64,${font}) }
    body { font: 14px A } table { border-collapse: collapse; width: 520px }
    td, th { border-bottom: 1px solid #888; padding: 6px 8px; text-align: start; vertical-align: top }
    th { background: #1B2A41; color: #fff } td:last-child { width: 150px }
  </style><h3>كشف الحسم لشهر مارس</h3><table>${row(titles, 'th')}${rows.map((cells) => row(cells, 'td')).join('')}</table></html>`);
  await page.evaluate(() => document.fonts.ready);
  writeFileSync(join(__dirname, 'arabic-table.pdf'), await page.pdf({ width: '600px', height: '400px', printBackground: true }));
  await browser.close();
})();
