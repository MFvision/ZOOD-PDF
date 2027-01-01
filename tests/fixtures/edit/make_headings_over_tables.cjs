/*
 * headings-over-tables.pdf and headings-over-tables.txt, and two-line-heads.pdf (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Headings close over tables without rules, as a browser prints them in a variable font,
 * whose letters it draws itself (a Type 3 font): a larger heading, one in another colour, one that only is bold, and one
 * set just as the table's first row, which nothing but the room over it tells from that row.
 * headings-over-tables.txt says what was typed: a line for each heading and each cell, a line of dashes between two pages.
 * two-line-heads.pdf: tables whose first column has a title of two lines, in the middle of its row and at its foot,
 * without a heading over them and with one.
 *
 *     node make_headings_over_tables.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const ARABIC = [
  ['الفروع', [['الفرع', 'المدير', 'الهاتف'], ['الرياض', 'عمر ناصر', '0101'], ['جدة', 'لينا فهد', '0102'], ['الدمام', 'سعد ماجد', '0103']]],
  ['المخزون', [['الصنف', 'المتبقي', 'الرف'], ['أقلام', '40', 'أ1'], ['ورق', '12', 'ب3'], ['مصابيح', '7', 'ج2']]],
  ['بيانات التواصل لفروع المنطقة الشمالية', [['الاسم', 'التحويلة'], ['هدى علي', '2201'], ['ناصر عمر', '2202']]],
];
const ENGLISH = [
  ['Branches', [['Branch', 'Manager', 'Phone'], ['Riyadh', 'Omar Nasser', '0101'], ['Jeddah', 'Lina Fahad', '0102'], ['Dammam', 'Saad Majed', '0103']]],
  ['Stock', [['Item', 'Left', 'Shelf'], ['Pens', '40', 'A1'], ['Paper', '12', 'B3'], ['Lamps', '7', 'C2']]],
  ['Contacts of the branches in the north', [['Name', 'Extension'], ['Huda Ali', '2201'], ['Nasser Omar', '2202']]],
];
const LARGER = 'font-size: 14pt; font-weight: 700';
const PAGES = [
  { dir: 'rtl', font: 'Cairo', says: ARABIC, heading: LARGER, head: 700 },
  { dir: 'rtl', font: 'Naskh', says: ARABIC, heading: 'color: #1f3a5f; font-weight: 400', head: 400 },
  { dir: 'rtl', font: 'Cairo', says: ARABIC, heading: 'font-weight: 700', head: 400 },
  { dir: 'rtl', font: 'Cairo', says: ARABIC, heading: 'font-weight: 700', head: 700 },
  { dir: 'ltr', font: 'Cairo', says: ENGLISH, heading: LARGER, head: 700 },
  { dir: 'ltr', font: 'Cairo', says: ENGLISH, heading: 'font-weight: 700', head: 700 },
];
const TWO_LINES = [
  ['فروع الرياض', [['اسم<br>الفرع', 'المدير', 'الهاتف'], ['العليا', 'عمر ناصر', '0101'], ['النخيل<br>الشمالي', 'لينا فهد', '0102'], ['الملز', 'سعد ماجد', '0103']]],
  ['موظفو الفروع', [['رقم<br>الموظف', 'الاسم', 'القسم'], ['2201', 'هدى علي', 'المالية'], ['2202', 'ناصر عمر', 'الموارد<br>البشرية'], ['2203', 'ليلى سعد', 'المبيعات']]],
  ['مخزون الفروع', [['رمز<br>الصنف', 'المتبقي', 'الرف'], ['أ1', '40', '5'], ['ب3', '12', '6'], ['ج2', '7', '8']]],
];
const row = (cells, tag) => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const table = ([heading, [head, ...rows]]) => `<h3>${heading}</h3><table>${row(head, 'th')}${rows.map((cells) => row(cells, 'td')).join('')}</table>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    ${face('Cairo', 'Cairo-Variable.ttf')} ${face('Naskh', 'NotoNaskhArabic-Variable.ttf')}
    @page { size: 210mm 240mm; margin: 20mm }
    body { margin: 0; font-size: 12pt; line-height: 1.3 } section { break-after: page } section:last-child { break-after: auto }
    h3 { margin: 10pt 0 4pt; font-size: 12pt } table { border-collapse: collapse; width: 100%; margin-bottom: 12pt }
    td, th { padding: 4pt 6pt; text-align: start }
    ${PAGES.map(({ font, heading, head }, n) => `.p${n} { font-family: '${font}' } .p${n} h3 { ${heading} } .p${n} th { font-weight: ${head} }`).join('\n')}
  </style>${PAGES.map(({ dir, says }, n) => `<section class="p${n}" dir="${dir}">${says.map(table).join('')}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'headings-over-tables.pdf'), preferCSSPageSize: true });
  const sections = ['middle', 'bottom'].flatMap((align) => [false, true].map((titled) => `<section style="--align: ${align}">${TWO_LINES.map(([heading, rows]) => table([heading, rows]).slice(titled ? 0 : `<h3>${heading}</h3>`.length)).join('')}</section>`));
  await page.setContent(`<style>
    ${face('Cairo', 'Cairo-Variable.ttf')}
    @page { size: A4; margin: 20mm }
    body { margin: 0; font: 12pt/1.3 Cairo } section { break-after: page } section:last-child { break-after: auto }
    h3 { margin: 10pt 0 4pt; font-size: 14pt } table { border-collapse: collapse; width: 100%; margin-bottom: 24pt }
    td, th { padding: 4pt 6pt; text-align: start; vertical-align: var(--align) }
  </style><div dir="rtl">${sections.join('')}</div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'two-line-heads.pdf'), preferCSSPageSize: true });
  await browser.close();
  const typed = PAGES.map(({ says }) => says.flatMap(([heading, rows]) => [heading, ...rows.flat()]).join('\n'));
  fs.writeFileSync(path.join(__dirname, 'headings-over-tables.txt'), `${typed.join('\n---\n')}\n`);
})();
