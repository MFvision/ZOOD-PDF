// gradient-titles.pdf: titles with a colour that runs through their letters, as
// pages made by AI tools have them (`background-clip: text` with see-through
// letters). Chrome draws the colours through a mask of the letters, and lays the
// words over that in no strength (`/ca 0`). One is on a dark band that changes
// its colour too, and one has a shadow, which is drawn and said the same way.
//
//     node make_gradient_titles.cjs     (Playwright's Chromium)
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const face = (name, file, weights) => {
  const bytes = fs.readFileSync(path.join(__dirname, '../../fonts', file));
  return `@font-face{font-family:${name};font-weight:${weights};src:url(data:font/ttf;base64,${bytes.toString('base64')})}`;
};

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><title>Gradient titles</title><style>
${face('Inter', 'Inter-Variable.ttf', '100 900')}
${face('Cairo', 'Cairo-Variable.ttf', '200 1000')}
body{font:14px Inter,Cairo;margin:20px;color:#222}
h1{font-size:26px;font-weight:800;margin:8px 0;background-clip:text;-webkit-background-clip:text;color:transparent}
.warm{background-image:linear-gradient(90deg,#1a2a6c,#b21f1f)}
.cold{background-image:linear-gradient(90deg,#7dd3fc,#c4b5fd)}
.ar{direction:rtl;font-family:Cairo}
.band{background:linear-gradient(120deg,#0b1020,#3b5b9b);color:#fff;padding:6px 16px;margin:16px 0}
.shadow{text-shadow:0 2px 6px rgb(0 0 0 / 40%);font-size:22px;font-weight:700;margin:8px 0}
</style>
<h1 class="warm">Grow with confidence</h1>
<p>The plain line under the title.</p>
<h1 class="warm ar">تقرير الأداء السنوي</h1>
<p class="ar">السطر العادي تحت العنوان.</p>
<div class="band"><h1 class="cold">Annual review</h1><p>White words on the band.</p></div>
<p class="shadow">A title with a soft shadow</p>
<p>The last line of the page.</p>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(PAGE);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: path.join(__dirname, 'gradient-titles.pdf'),
    width: '380px',
    height: '420px',
    printBackground: true,
  });
  await browser.close();
})();
