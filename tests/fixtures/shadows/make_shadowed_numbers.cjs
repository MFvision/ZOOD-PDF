// Writes shadowed-numbers.pdf: the same Arabic lines with figures in groups,
// vowels and stretched words, once plain and then with each kind of shadow
// and outline, in three fonts, printed by Chrome.
//
//   NODE_PATH=$(npm root -g) node make_shadowed_numbers.cjs
//
// Chrome draws the words of such a line, each number and each space between
// two numbers one after the other, each with its own shadow, and a letter's
// dots and vowels from a font in one copy and as pictures in the other.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../../..');
const fonts = [
  'tests/fonts/static/Cairo-Regular-static.ttf',
  'tests/fonts/NotoNaskhArabic-Variable.ttf',
  'packages/ui/public/fonts/Cairo-Variable.ttf',
];
const looks = [
  'color:#000',
  'text-shadow:0 2px 4px #0008',
  'text-shadow:2px 2px 0 #999',
  'text-shadow:-3px -2px 0 #aaa',
  'text-shadow:1px 1px 0 #ccc,2px 2px 0 #ddd,3px 3px 0 #eee',
  'text-shadow:1px 1px 0 #ccc,3px 3px 6px #0008',
  'text-shadow:0 0 4px #fff,0 0 8px #08f',
  '-webkit-text-stroke:1px #333',
  'text-shadow:0 2px 4px #0008;-webkit-text-stroke:1px #333',
];
const lines = [
  'رقم الجوال 055 555 5555',
  'الهاتف ٠١١ ٢٢٢ ٣٣٤٤',
  'رقم 055-555-5555',
  'القسم 3 من 4 بتاريخ 01/02/2027',
  'هاتف 11 11 11 11',
  'محمّد الموظفة ننعم مُحَمَّد ونَعَم',
  'علـــى مــــدى السنة',
  'Call 055 555 5555 now',
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const faces = fonts.map((file, k) => {
    const font = fs.readFileSync(path.join(root, file)).toString('base64');
    return `@font-face{font-family:F${k};font-weight:100 900;src:url(data:font/ttf;base64,${font})}`;
  });
  const sections = fonts.flatMap((_, font) =>
    looks.map((look) => `<section style="font-family:F${font};${look}">${lines.map((line) => `<h1 dir="auto">${line}</h1>`).join('')}</section>`),
  );
  await page.setContent(
    `<style>${faces.join('')}body{margin:0} h1{font-size:24px;font-weight:400;margin:12px;line-height:44px}
     section{break-after:page} section:last-child{break-after:auto}</style>${sections.join('')}`,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'shadowed-numbers.pdf'), width: '500px', height: '480px', printBackground: true });
  await browser.close();
})();
