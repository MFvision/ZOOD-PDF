// slanted.pdf: a name, a number and parts of words on lines that slant, as in
// a stamp, one page for each slant. Chrome writes Inter here as drawings of
// its own (Type 3). soft-shadow.pdf: a line with a soft shadow, which
// Chrome fills through a mask, and the same without its last word. node make_slanted.cjs, with Playwright's Chromium.
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const face = (name, file) =>
  `@font-face{font-family:${name};src:url(data:font/ttf;base64,${readFileSync(join(__dirname, '../../fonts', file)).toString('base64')})}`;
const turned = (degrees) => `<section><div style="transform:rotate(${degrees}deg)">
  <p>سطر فوق الأسماء</p><p>هَذَا كِتَابُهُمْ الجَدِيدُ</p><p>مدينة (الرياض) الكبرى</p><p>هوية رقم 1234567890/22 سارية</p>
  <p dir="ltr" class="l">Mr Ali (Haddad) signed</p><p dir="ltr" class="l">by McDonalds today</p><p dir="ltr" class="l">the Billing desk</p>
</div></section>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<html dir="rtl" lang="ar"><style>${face('A', 'Amiri-Regular.ttf')}${face('I', 'Inter-Variable.ttf')}
    @page{size:420pt 420pt;margin:0}body{margin:0;font:22px A}section{width:560px;height:559px;display:grid;place-items:center;break-after:page}
    section:last-child{break-after:auto}p{margin:0;white-space:nowrap;text-align:center;line-height:1.5}.l{font-family:I}</style>
    ${[7, -12, 20, 45, 70, 135].map(turned).join('')}</html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: join(__dirname, 'slanted.pdf'), preferCSSPageSize: true });
  const shadowed = (last) => `<section><div style="transform:rotate(42deg)">Riyadh <span style="${last}">Confidential</span></div></section>`;
  await page.setContent(`<style>${face('S', 'ScheherazadeNew-Regular.ttf')}@page{size:420pt 420pt;margin:0}
    body{margin:0;font:34px S;text-shadow:3px 3px 2px #888}section{width:560px;height:559px;display:grid;place-items:center;break-after:page}
    section:last-child{break-after:auto}</style>${shadowed('')}${shadowed('color:transparent;text-shadow:none')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: join(__dirname, 'soft-shadow.pdf'), preferCSSPageSize: true });
  await browser.close();
})();
