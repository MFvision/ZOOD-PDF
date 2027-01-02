/*
 * Tables with a line under each row, drawn close under the words, for
 * `apps/web/e2e/edit-room.spec.ts` (L128): `cell-lines-en.pdf` and
 * `cell-lines-ar.pdf`. Every name and number is made up.
 *
 * Inter and Cairo (OFL, `tests/fonts`) have to be installed.
 *
 *   node tests/fixtures/edit/make_cell_lines.cjs
 */
const { join } = require('node:path');
const { chromium } = require('playwright');

const PAGES = {
  en: { font: 'Inter', rows: [['Address', 'Deliver the boxes to the gate'], ['Phone', '0112223344'], ['Manager', 'Ahmed Salem']] },
  ar: { font: 'Cairo', rows: [['العنوان', 'يرجى تسليم الصناديق عند البوابة'], ['الهاتف', '٠١١٢٢٢٣٣٤٤'], ['المدير', 'أحمد سالم']] },
};

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [language, { font, rows }] of Object.entries(PAGES)) {
    const cell = (words, width, more = '') => `<td style="border:1px solid;padding:3px;width:${width}px${more}">${words}</td>`;
    const table = rows.map(([label, value]) => `<tr>${cell(label, 100, ';height:44px')}${cell(value, 190)}</tr>`).join('');
    await page.setContent(
      `<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}"><style>@page{size:A4;margin:18mm}body{margin:0;font:15px '${font}'}</style>` +
        `<table style="border-collapse:collapse">${table}</table></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: join(__dirname, `cell-lines-${language}.pdf`), preferCSSPageSize: true, printBackground: true });
  }
  await browser.close();
})();
