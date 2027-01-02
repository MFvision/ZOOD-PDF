/*
 * alike-lines.pdf and alike-lines.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Lines that are as long as each other because of what they say, each ended by its writer:
 * telephone numbers under one another, rooms, codes, dates, account numbers, in Arabic and in English, on free paper and in a
 * cell with no room for more. And what must not be taken for such: paragraphs set out to both edges, whose lines are as long
 * as each other because they were filled, one in letters that are all as wide as each other, and sentences that list numbers.
 * alike-lines.txt says what was typed: "lines" or "runs", a tab, and the texts of a page with a tab between them.
 *
 *     node make_alike_lines.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const font = (name) => fs.readFileSync(path.join(__dirname, '../../../packages/ui/public/fonts', name)).toString('base64');
const PHONES = ['011 465 7788', '012 555 0134', '013 555 0199', '055 512 3456', '050 555 0134'];
const WHOLE = ['0555550134', '0125550134', '0135550199', '0505550134'];
const ABROAD = ['+966 50 555 0134', '+966 55 512 3456', '+966 11 465 7788'];
const DATES = ['01/02/2026', '15/03/2026', '22/04/2026', '30/05/2026'];
const ROOMS = ['Room 101', 'Room 102', 'Room 103', 'Room 104', 'Room 105', 'Room 106', 'Room 107'];
const ROOMS_AR = ['غرفة 101', 'غرفة 102', 'غرفة 103', 'غرفة 104', 'غرفة 105', 'غرفة 106', 'غرفة 107'];
const CODES = ['SA-10045', 'SA-10046', 'SA-20051', 'SA-20058', 'SA-30072', 'SA-30099'];
const ACCOUNTS = ['SA03 8000 0000 6080 1016 7519', 'SA44 2000 0001 2345 6789 1234', 'SA12 1000 0002 3456 7891 2345'];
const RUN_EN = 'Visitors leave their bags in the grey lockers beside the lift and take them along when they go. The guard keeps the key of each locker and writes down the name of who asked for it and the hour.';
const RUN_AR = 'يترك الزوار حقائبهم في الخزائن الرمادية بجانب المصعد ويأخذونها عند الخروج حتى لو كانت الزيارة قصيرة جدا ويحتفظ الحارس بمفتاح كل خزانة ويكتب اسم من طلبه';
const CARD = ['Tel: 011 465 7788', 'Fax: 011 465 7789', 'Mobile: 050 123 4567'];
const LISTED = `This payment covers the following invoices: ${Array.from({ length: 24 }, (_, k) => 10231 + 7 * k).join(', ')} and no other.`;
const LISTED_AR = `تشمل هذه الدفعة الفواتير التالية: ${Array.from({ length: 24 }, (_, k) => 10231 + 7 * k).join('، ')} ولا تشمل غيرها.`;
const LEAD = 'Please call the branch before you visit it, and keep your contract number with you.';
const PAGES = [
  ['lines', 'ltr', '', PHONES], ['lines', 'ltr', '', [LEAD, ...PHONES]], ['lines', 'ltr', 'text-align: right', PHONES], ['lines', 'ltr', 'text-align: center', PHONES],
  ['lines', 'ltr', 'width: 92px; border: 1px solid; padding: 2px', PHONES], ['lines', 'ltr', 'width: 92px; border: 1px solid; padding: 2px', WHOLE],
  ['lines', 'ltr', '', WHOLE], ['lines', 'ltr', '', ABROAD], ['lines', 'ltr', '', DATES], ['lines', 'ltr', '', ROOMS], ['lines', 'rtl', '', ROOMS_AR],
  ['lines', 'ltr', '', CODES], ['lines', 'ltr', '', ACCOUNTS],
  ['runs', 'ltr', 'width: 200px; text-align: justify', [RUN_EN]], ['runs', 'rtl', 'width: 200px; text-align: justify', [RUN_AR]],
  ['runs', 'ltr', 'width: 200px; font-family: Mono', [RUN_EN]],
  ['lines', 'ltr', 'width: max-content; border: 1px solid; padding: 2px', CARD],
  ['runs', 'ltr', 'width: 200px', [LISTED]], ['runs', 'rtl', 'width: 200px', [LISTED_AR]],
];
const page = ([what, dir, style, texts]) => `<section dir=${dir}><div style="${what === 'lines' ? 'white-space: nowrap;' : ''}${style}">${texts
  .map((text) => (text === LEAD ? `<p style="margin-bottom: 20px">${text}</p>` : text))
  .join('<br>').replace('</p><br>', '</p>')}</div></section>`;

(async () => {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>@font-face { font-family: Amiri; src: url(data:font/ttf;base64,${font('Amiri-Regular.ttf')}) }
    @font-face { font-family: Inter; src: url(data:font/ttf;base64,${font('Inter-Variable.ttf')}) }
    @font-face { font-family: Mono; src: local('Liberation Mono') }
    @page { size: A4; margin: 15mm } body { margin: 0; font: 14px/1.5 Inter, Amiri } [dir=rtl] { font-family: Amiri } p { margin: 0 } section { break-after: page }</style>${PAGES.map(page).join('')}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'alike-lines.pdf'), preferCSSPageSize: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'alike-lines.txt'), PAGES.map(([what, , , texts]) => `${[what, ...texts].join('\t')}\n`).join(''));
})();
