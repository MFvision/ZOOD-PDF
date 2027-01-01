/*
 * web-table.pdf (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Tables of a page saved from a website in the fonts of the computer: columns of figures,
 * and Arabic headings in bold, in a page whose own font has no Arabic: the browser takes another and makes that one bold
 * itself. It draws those letters in fonts of its own (Type 3) and calls them by the name of the plain.
 *
 *     node make_web_table.cjs     (playwright; Liberation Sans, Carlito and DejaVu Sans on the computer)
 */
const path = require('path');
const { chromium } = require('playwright');

const FIGURES = ['3,400.00', '12', '1,200.00', '24'];
const table = (rows) => `<table>${rows.map((cells) => `<tr>${cells.join('')}</tr>`).join('')}</table>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    @page { size: 150mm 130mm; margin: 12mm }
    body { margin: 0; font: 12pt 'Liberation Sans' } table { margin: 0 0 20pt } td, th { padding: 4pt 30pt 4pt 0; text-align: start }
    .office { font-family: Carlito } [dir=rtl] td, [dir=rtl] th { padding: 4pt 0 4pt 30pt }
  </style>
  ${table([['<th>Price</th>', '<th class="office">Cost</th>'], ...FIGURES.map((n) => [`<td>${n}</td>`, `<td class="office">${n}</td>`])])}
  <div dir="rtl">${table([['<th>الصنف</th>', '<th>السعر</th>'], ['<td>كراسي مكتبية</td>', '<td>١٬٢٠٠</td>'], ['<td>طاولات</td>', '<td>٣٤</td>']])}</div>`);
  await page.pdf({ path: path.join(__dirname, 'web-table.pdf'), preferCSSPageSize: true, printBackground: true });
  await browser.close();
})();
