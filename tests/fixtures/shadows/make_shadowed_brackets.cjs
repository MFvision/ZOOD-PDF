// Writes shadowed-brackets.pdf: a name in brackets at the end of a line, in three
// fonts, printed by Chrome. Each font has a page with no shadow, then one for each
// kind of hard shadow, as large beside the small letters as a title's often is.
//
//   NODE_PATH=$(npm root -g) node make_shadowed_brackets.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const FONTS = { A: 'Amiri-Bold.ttf', C: 'Cairo-Variable.ttf', N: 'NotoNastaliqUrdu-Variable.ttf' };
const SHADOWS = [
  'none',
  '2px 2px 0 #999',
  '5px 4px 0 #666',
  '-3px -2px 0 #888',
  '1px 1px 0 #ccc, 3px 3px 0 #999',
];
const face = ([name, file]) => {
  const bytes = fs.readFileSync(path.join(__dirname, '../../fonts', file)).toString('base64');
  return `@font-face{font-family:${name};font-weight:100 900;src:url(data:font/ttf;base64,${bytes})}`;
};

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const sheets = Object.keys(FONTS).flatMap((font) =>
    SHADOWS.map((shadow) => `<p style="font-family:${font};text-shadow:${shadow}">مدير الفرع (الرياض) محمد الحداد</p>`),
  );
  await page.setContent(
    `<html dir="rtl"><style>${Object.entries(FONTS).map(face).join('')}
     @page{size:330px 90px;margin:0} body{margin:0}
     p{margin:0;padding:20px;font-size:17px;white-space:nowrap;break-after:page}
     p:last-child{break-after:auto}</style>${sheets.join('')}`,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'shadowed-brackets.pdf'), preferCSSPageSize: true, printBackground: true });
  await browser.close();
})();
