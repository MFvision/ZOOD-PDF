/*
 * variable-fonts.pdf and variable-fonts.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Lines as a browser prints them in a variable font, the kind most web pages are set
 * in. It draws such letters itself (a Type 3 font) and leaves out a space that stands alone: between two numbers of an
 * Arabic line, and between two words of which the one is bold. Only the distance says that there is one.
 * variable-fonts.txt says what was typed: a line for each paragraph, and a line of dashes between two pages.
 *
 *     node make_variable_fonts.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const ARABIC = [
  'هاتف 011 555 0199 تحويلة',
  'الفاكس 011 555 0198، والجوال 055 010 2030 مساء',
  'الغرف 5 6 7 ثم 40 5 60 من الدور الثاني',
  'المبلغ 1 250 000 ريال',
  'المدير <b>سالم</b> <b>أحمد</b> <i>العتيبي</i>',
  'رمز الدخول <span class="wide">123456</span> لهذا اليوم',
];
const ENGLISH = [
  'Call 011 555 0199 now',
  'Ask <b>Huda</b> <i>Ali</i> <b>Salem</b> at the desk',
  '<b>Total</b> <b>500</b> <b>SAR</b>',
  '<span class="wide">NAME:</span> John Smith of the office in the hall',
  '<span class="wider">INVOICE</span> <span class="wider">NUMBER</span> 12',
  '<span class="close">Words set close, <b>in</b> <b>bold</b> too</span>',
  'H<sub>2</sub>O and CO<sub>2</sub> to the m<sup>2</sup>',
];
const PAGES = [
  { dir: 'rtl', font: 'Cairo', says: ARABIC },
  { dir: 'rtl', font: 'Naskh', says: ARABIC },
  { dir: 'ltr', font: 'Inter', says: ENGLISH },
  { dir: 'ltr', font: 'Cairo', says: ENGLISH },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    ${face('Cairo', 'Cairo-Variable.ttf')} ${face('Naskh', 'NotoNaskhArabic-Variable.ttf')} ${face('Inter', 'Inter-Variable.ttf')}
    @page { size: 150mm 130mm; margin: 12mm }
    body { margin: 0; font-size: 12pt } section { break-after: page } section:last-child { break-after: auto } p { margin: 0 0 20pt }
    .wide { letter-spacing: .2em } .wider { letter-spacing: .3em } .close { word-spacing: -.05em }
  </style>${PAGES.map(({ dir, font, says }) => `<section dir="${dir}" style="font-family: '${font}'">${says.map((text) => `<p>${text}</p>`).join('')}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'variable-fonts.pdf'), preferCSSPageSize: true });
  await browser.close();
  const typed = PAGES.map(({ says }) => says.map((text) => text.replace(/<[^>]*>/g, '')).join('\n'));
  fs.writeFileSync(path.join(__dirname, 'variable-fonts.txt'), `${typed.join('\n---\n')}\n`);
})();
