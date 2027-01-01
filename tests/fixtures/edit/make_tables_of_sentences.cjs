/*
 * tables-of-sentences.pdf and tables-of-sentences.txt (tests/fixtures/edit).
 *
 * Made up: no shop or rule in it is real. What a browser prints of tables in which nothing is drawn and whose cells say
 * a sentence each, all nearly as long as the longest of their column: one under another they read like the lines of one
 * text, in Arabic, which has no capitals, and in English where a cell begins with a small letter. With room between the
 * rows and with none, and with names that stand at the middle of cells of two lines.
 * tables-of-sentences.txt says what was typed: a line for each cell and each paragraph, a line of dashes between pages.
 *
 *     node make_tables_of_sentences.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const ARABIC = {
  before: 'هذه شروط المتجر لهذا العام، وهي معلقة عند الباب وفي المخزن. ومن سأل عن شيء ليس فيها فليكتب إلى الإدارة وسيصله الرد خلال يومين على الأكثر.',
  cells: [
    ['التوصيل', 'تصل البضاعة إلى باب المتجر قبل الظهر في أيام العمل الرسمية'],
    ['الإرجاع', 'تسترد البضاعة التي لم تفتح خلال أربعة عشر يوما من استلامها'],
    ['الضمان', 'الإصلاح مجاني لمدة سنتين عند إبراز الإيصال لدى موظف الاستقبال'],
    ['الفواتير', 'ترسل نسخة بالبريد في اليوم الأول من الشهر الذي يليه'],
    ['المواقف', 'تفتح البوابة الخلفية للسيارات الكبيرة من الفجر حتى العصر'],
  ],
  after: 'يراجع المدير هذه الشروط في أول كل سنة.',
};
const ENGLISH = {
  before: 'These are the rules of the store for this year, and they hang at the door and in the back room. Whoever asks for a thing that is not in them may write to the office and has an answer within two days.',
  cells: [
    ['delivery', 'goods are brought to the door of the store before noon'],
    ['returns', 'goods that were not opened are taken back for two weeks'],
    ['warranty', 'repairs are free for two years when the receipt is shown'],
    ['invoices', 'copies are sent by mail on the first day of the month'],
    ['parking', 'lorries use the gate at the back from dawn until three'],
  ],
  after: 'The manager reads these rules again at the start of every year.',
};
const LONGER = [
  ['delivery', 'goods are brought to the door of the store before noon'],
  ['returns', 'goods that were not opened are taken back for two weeks when the receipt is shown at the counter'],
  ['warranty', 'repairs are free for two years after the day of the sale'],
  ['invoices', 'copies are sent by mail on the first day of the month that follows, and again when asked for'],
];
const page = (says, cells = says.cells) =>
  `<p>${says.before}</p><table>${cells.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table><p>${says.after}</p>`;
const PAGES = [
  ['rtl', "12.5pt/1.2 'Cairo'", 'open', page(ARABIC)],
  ['rtl', "10pt/1.4 'Amiri'", 'dense', page(ARABIC)],
  ['ltr', "11pt/1.25 'Liberation Serif'", 'open', page(ENGLISH)],
  ['ltr', "11pt/1.25 'Liberation Sans'", 'dense', page(ENGLISH)],
  ['ltr', "11pt/1.25 'Liberation Serif'", 'middle', page(ENGLISH, LONGER)],
];

(async () => {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<!doctype html><style>
    ${face('Cairo', 'Cairo-Variable.ttf')} ${face('Amiri', 'Amiri-Regular.ttf')}
    @page { size: A4; margin: 20mm }
    body { margin: 0 } section { break-after: page } section:last-child { break-after: auto }
    p { margin: 0 0 10pt } table { border-collapse: collapse; margin: 0 0 10pt } td { padding: 4pt 24pt 4pt 0; vertical-align: top }
    [dir=rtl] td { padding: 4pt 0 4pt 24pt } .dense td { padding-block: 0 } .middle td { vertical-align: middle; max-width: 102mm }
  </style>${PAGES.map(([dir, font, rows, says]) => `<section dir="${dir}" class="${rows}" style="font: ${font}">${says}</section>`).join('')}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'tables-of-sentences.pdf'), preferCSSPageSize: true });
  const typed = await tab.evaluate(() =>
    [...document.querySelectorAll('section')].map((section) => [...section.querySelectorAll('p, td')].map((own) => own.textContent).join('\n')));
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'tables-of-sentences.txt'), `${typed.join('\n---\n')}\n`);
})();
