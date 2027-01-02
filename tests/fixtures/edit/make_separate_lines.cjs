/*
 * separate-lines.pdf and separate-lines.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Lines that their writer ended, each about as long as the others or far from it: sentences
 * one under another and verses, in Arabic and in English, close together, further apart, and in one paragraph with line ends.
 * And what must not be taken for such: a paragraph in a narrow column with nothing beside it, and one without a full stop.
 * separate-lines.txt says what was typed: "lines" or "runs", a tab, and the texts of a page with a tab between them.
 *
 *     node make_separate_lines.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const font = (name) => fs.readFileSync(path.join(__dirname, '../../../packages/ui/public/fonts', name)).toString('base64');
const AR = ['تعمل الآلة في كل فروع الشركة بدون استثناء', 'وصل الطرد أمس', 'يلتقي الفريق كل يوم أحد في القاعة الكبيرة بالمبنى', 'آخر موعد يوم الخميس القادم بإذن الله', 'شكرا لكم', 'يرجى قراءة العقد وإعادته موقعا قبل نهاية الأسبوع', 'رقم الطلب في السجل', 'وافقت الإدارة العامة على الطلب المقدم من القسم', 'مع التحية'];
const EN = ['The machine runs in every branch of the company', 'The parcel came', 'The team meets every Sunday in the large hall upstairs', 'The last day is next Thursday at noon', 'Thank you', 'Please read the contract and return it signed by Friday', 'Order number', 'The request was approved by the general management', 'Regards'];
const STOPS = ['The gate opens at seven.', 'Visitors sign the book at the desk.', 'Nobody parks in front of the store.', 'The lift stops at the third floor.'];
const VERSE_AR = ['يا دار أهلي والنخيل يظلها', 'والريح تحمل عطرها وتمر', 'عودي إلينا كي نعود إلى الصبا', 'فالعمر يمضي والليالي تسر'];
const VERSE_EN = ['The river keeps a quiet song', 'And carries it below the hill', 'The evening light is never long', 'But someone stands and listens still'];
const RUN_AR = 'يترك الزوار حقائبهم في الخزائن الرمادية بجانب المصعد ويأخذونها عند الخروج حتى لو كانت الزيارة قصيرة جدا';
const RUN_EN = 'Visitors leave their bags in the grey lockers beside the lift and take them along when they go. The guard keeps the key of each locker and writes down the name.';
const PAGES = [
  ['lines', 'rtl', 3, AR], ['lines', 'rtl', 12, AR], ['lines', 'rtl', 'br', AR], ['lines', 'ltr', 3, EN], ['lines', 'ltr', 12, EN], ['lines', 'ltr', 'br', EN],
  ['lines', 'ltr', 3, STOPS], ['lines', 'rtl', 0, VERSE_AR], ['lines', 'ltr', 0, VERSE_EN],
  ['runs', 'rtl', 0, [RUN_AR]], ['runs', 'ltr', 0, [RUN_EN]],
];
const page = ([what, dir, gap, texts]) => {
  const all = gap === 'br' ? `<p>${texts.join('<br>')}</p>` : texts.map((text) => `<p style="margin: ${gap}px 0">${text}</p>`).join('');
  return `<section dir=${dir} style="${what === 'lines' ? 'white-space: nowrap' : 'width: 200px'}">${all}</section>`;
};

(async () => {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>@font-face { font-family: Amiri; src: url(data:font/ttf;base64,${font('Amiri-Regular.ttf')}) }
    @font-face { font-family: Inter; src: url(data:font/ttf;base64,${font('Inter-Variable.ttf')}) }
    @page { size: A4; margin: 15mm } body { margin: 0; font: 14px/1.5 Inter, Amiri } [dir=rtl] { font-family: Amiri } p { margin: 0 } section { break-after: page }</style>${PAGES.map(page).join('')}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'separate-lines.pdf'), preferCSSPageSize: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'separate-lines.txt'), PAGES.map(([what, , , texts]) => `${[what, ...texts].join('\t')}\n`).join(''));
})();
