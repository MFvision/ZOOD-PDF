// Writes shadowed-names.pdf: two names with their ال in Amiri, which draws the
// ح under the ل before it, printed by Chrome on two pages. The second page is
// the first with a hard shadow 8 px to the right and 4 px down.
//
//   NODE_PATH=$(npm root -g) node make_shadowed_names.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const font = fs
  .readFileSync(path.join(__dirname, '../../../packages/ui/public/fonts/Amiri-Regular.ttf'))
  .toString('base64');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const names = '<h1 dir="rtl">محمد الحداد</h1><h1 dir="rtl">سعد الحميد</h1>';
  await page.setContent(
    `<style>@font-face{font-family:A;src:url(data:font/ttf;base64,${font})}
     body{font:16px A;margin:0} h1{font-size:40px;font-weight:400;margin:20px}
     section{break-after:page} section:last-child{break-after:auto}
     #shadow h1{text-shadow:8px 4px 0 #aaa}</style>
     <section>${names}</section><section id="shadow">${names}</section>`,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'shadowed-names.pdf'), width: '400px', height: '260px', printBackground: true });
  await browser.close();
})();
