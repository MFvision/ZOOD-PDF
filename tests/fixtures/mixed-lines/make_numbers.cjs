/*
 * numbers.pdf and numbers.txt (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. Numbers that stand by themselves: in the cells of a table, on a line between two others,
 * and before the words of an item, apart from them as Word sets them. Groups of digits are drawn from the right in an
 * Arabic text and from the left in an English one, so "055 555 1234" is seen as "1234 555 055" in the one. The third
 * sheet has its numbers set from the left in an Arabic table, as a program for sheets does: only such as tell that.
 *
 * numbers.txt says what was typed, a line for each: the page (from 0), what it is, which way it runs, and the text, with a
 * tab between them. "row": the cells of a row, a tab between them. "item": its number and its words. "line": it stands
 * alone.
 *
 *     node make_numbers.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;
const arabic = (text) => text.replace(/\d/g, (digit) => String.fromCharCode(0x660 + Number(digit))).replace(/%/g, '٪');

const LABELS = ['الهاتف', 'الجوال', 'الفرق', 'العدد', 'النسبة', 'الوقت', 'الرقم'];
const NUMBERS = [
  '055 555 1234', '+966 55 123 4567', '055-555-1234', '-5', '-1,250.75', '+3', '5-7', '2026-2027', '15/3/2027', '1,200.50', '50%',
  '9:30', '10 - 20', '9:30 - 14:00', '1 000 000', '(5)', '±2', '3 × 4', '12.', '#12', '$250', '00966 55 123 4567', '8000 123 456',
  '1010 2020 3030', '~40', '120 / 80',
];
// Those that tell themselves from which end they were set.
const FROM_LEFT = [
  '055 555 1234', '+966 55 123 4567', '011 465 0000', '00966 55 123 4567', '(011) 465-0000', '-5', '-1,250.75', '10 - 20',
  '9:30 - 14:00', '2026 - 2027', '1 000 000', '1 250 000.50', '100 050', '12.', '1,200.50', '15/3/2027',
];
const LINES = ['055 555 1234', '+966 55 123 4567', '10 - 20', '9:30 - 14:00', '1 000 000', '3 × 4', '8000 123 456'];
const of = (sign) => (n) => sign.replace('1', n).replace('١', arabic(String(n))).replace('أ', 'أبج'[n - 1]).replace('a', 'abc'[n - 1]);
const ARABIC_ITEMS = ['’١‘', '‘1’', '١-', '1-', '(١)', '1)', '١.', '1.', 'أ-', '١/', '٣-١', '3-1-', '٣.١', '“١”', '١ -'].map(of);
const ENGLISH_ITEMS = ['1.', '(1)', '1)', 'a)', '1-', '‘1’', '3.1', '“1”', '3-1-'].map(of);
const WORDS = {
  rtl: ['القتل العمد؛', 'التعذيب أو المعاملة السيئة', 'أخذ رهائن.'],
  ltr: ['Wilful killing;', 'Torture or inhuman treatment', 'Taking of hostages.'],
};

const truth = [];
let page = 0;
const say = (what, dir, ...texts) => {
  truth.push([page, what, dir, ...texts].join('\t'));
  return texts;
};
const table = (numbers, own) => `<table dir=rtl>${numbers.map((number, k) => {
  const [label, text] = say('row', 'rtl', LABELS[k % LABELS.length], number);
  return `<tr><td>${label}</td><td dir=${own}>${text}</td></tr>`;
}).join('')}</table>`;
const between = () => `<div dir=rtl>${LINES.map((number, k) => `<p>${['هذا سطر من النص', 'وهنا سطر آخر'][k % 2]}</p><p>${say('line', 'rtl', number)}</p>`).join('')}</div>`;
const items = (dir, signs, wide) => `<div dir=${dir} style="--wide: ${wide}px">${signs.map((sign) => WORDS[dir].map((words, k) => {
  const [text] = say('item', dir, `${sign(k + 1)} ${words}`);
  return `<p class=item><span>${text.slice(0, -words.length - 1)}</span> ${words}</p>`;
}).join('')).join('')}</div>`;

const sheets = [
  () => table(NUMBERS, 'rtl'),
  () => table(NUMBERS.map(arabic), 'rtl'),
  () => table(FROM_LEFT, 'ltr'),
  () => between(),
  () => items('rtl', ARABIC_ITEMS, 28),
  () => items('rtl', ARABIC_ITEMS, 60),
  () => `<p dir=rtl>قائمة بالإنجليزية</p>${items('ltr', ENGLISH_ITEMS, 60)}`,
];

(async () => {
  let body = '';
  for (const sheet of sheets) {
    body += `<section>${sheet()}</section>`;
    page += 1;
  }
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<style>${face('Plex', 'IBMPlexSansArabic-Regular.ttf')}
    @page { size: A4; margin: 14mm } body { margin: 0; font: 12px/1.5 Plex } section { break-after: page } p { margin: 0 }
    table { border-collapse: collapse; width: 60% } td { border: 1px solid #888; padding: 4px 8px; width: 50% }
    .item { padding-inline-start: var(--wide); text-indent: calc(-1 * var(--wide)) }
    .item span { display: inline-block; min-width: var(--wide); text-indent: 0 }</style>${body}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'numbers.pdf'), preferCSSPageSize: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'numbers.txt'), `${truth.join('\n')}\n`);
  console.log(page, 'pages', truth.length, 'texts');
})();
