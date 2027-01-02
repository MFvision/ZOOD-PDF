// Writes glowing-titles.pdf: titles that glow, as Chrome prints them, each
// followed by the same page printed without its word «السنوي» or "report":
// what a redacted page should look like. The fifth and sixth have a button
// with a soft shadow round it in place of a glow.
//
//   NODE_PATH=$(npm root -g) node make_glowing_titles.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const font = (name) =>
  fs.readFileSync(path.join(__dirname, '../../../packages/ui/public/fonts', name)).toString('base64');
const gone = (word, hidden) => (hidden ? `<span style="visibility:hidden">${word}</span>` : `<span>${word}</span>`);
const arabic = (hidden) =>
  `<section dir="rtl"><p>التقرير ${gone('السنوي', hidden)} للمبيعات</p><p>محمد الحداد مدير الفرع</p></section>`;
const english = (hidden) =>
  `<section class="two"><p>Annual ${gone('report', hidden)} page</p><p>Signed by Haddad</p></section>`;
const button = (hidden) => `<section class="button"><p>Annual ${gone('report', hidden)}</p></section>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(
    `<style>@font-face{font-family:A;src:url(data:font/ttf;base64,${font('Amiri-Regular.ttf')})}
     @font-face{font-family:C;src:url(data:font/ttf;base64,${font('Cairo-Variable.ttf')})}
     body{margin:0} section{break-after:page;padding:24px} section:last-child{break-after:auto}
     p{font:38px/1.12 A;margin:0;color:#111;white-space:nowrap;text-shadow:0 0 6px #c60}
     .two p{font-family:C;text-shadow:0 0 4px #f80,0 0 10px #f00}
     .button p{font-family:C;text-shadow:none;width:max-content;padding:0 14px;box-shadow:0 0 12px #c60}</style>
     ${[arabic, english, button].map((of) => of(false) + of(true)).join('')}`,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'glowing-titles.pdf'), width: '440px', height: '150px', printBackground: true });
  await browser.close();
})();
