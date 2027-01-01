// Writes filled-blanks.pdf: a form whose fields are rows of underlined spaces,
// as Word and web forms make them, with what was filled in drawn on top.
// Run with Playwright's Chromium and the open fonts of a Linux machine:
//   NODE_PATH=$(npm root -g) node make_filled_blanks.cjs
const { chromium } = require('playwright');
const path = require('node:path');

const blanks = (n) => `<u>${'&nbsp;'.repeat(n)}</u>`;
const over = (words, x, side) => `<span style="position:absolute;${side}:${x}px;top:0">${words}</span>`;
const field = (label, n, words, x, side = 'left') =>
  `<p style="position:relative">${label} ${blanks(n)}${over(words, x, side)}</p>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const form = `
    ${field('Name:', 50, 'Sara Al Ali', 62)}
    ${field('Job:', 50, 'Site engineer', 90)}
    <div dir="rtl">
      ${field('الاسم:', 50, 'سارة محمد العلي', 64, 'right')}
      ${field('الجوال:', 50, '0551234567', 90, 'right')}
    </div>
    <p>Blanks &nbsp; &nbsp; with nothing on them</p>`;
  const set = (font) => `<div style="font:16px '${font}';break-after:page">${form}</div>`;
  await page.setContent(`<body style="margin:0">${set('Liberation Sans')}${set('DejaVu Sans')}`);
  await page.pdf({ path: path.join(__dirname, 'filled-blanks.pdf') });
  await browser.close();
})();
