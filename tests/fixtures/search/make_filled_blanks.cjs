// Writes filled-blanks.pdf: a form whose fields are rows of underlined spaces,
// as Word and web forms make them, with what was filled in drawn on top; and
// filled-lines.pdf: the same with underscores, dots and dashes to write on;
// and filled-dots.pdf: dots in Amiri, which are large; and filled-past.pdf:
// names longer than their line, and lines made of the one sign "…".
// Run with Playwright's Chromium and the open fonts of a Linux machine:
//   NODE_PATH=$(npm root -g) node make_filled_blanks.cjs
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const blanks = (n) => `<u>${'&nbsp;'.repeat(n)}</u>`;
const over = (words, x, side) => `<span style="position:absolute;${side}:${x}px;top:0">${words}</span>`;
const field = (label, row, words, x, side = 'left') =>
  `<p style="position:relative;white-space:nowrap">${label} ${row}${over(words, x, side)}</p>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const form = (row, end) => `
    ${field('Name:', row, 'Sara Al Ali', 62)}
    ${field('Job:', row, 'Site engineer', 90)}
    <div dir="rtl">
      ${field('الاسم:', row, 'سارة محمد العلي', 64, 'right')}
      ${field('الجوال:', row, '0551234567', 90, 'right')}
    </div>
    <p>${end}</p>`;
  const write = async (name, forms) => {
    const fonts = ['Liberation Sans', 'DejaVu Sans'];
    const pages = forms.map((form, i) => `<div style="font:16px '${fonts[i % 2]}';break-after:page">${form}</div>`);
    await page.setContent(`<body style="margin:0">${pages.join('')}`);
    await page.pdf({ path: path.join(__dirname, name) });
  };
  const spaces = form(blanks(50), 'Blanks &nbsp; &nbsp; with nothing on them');
  await write('filled-blanks.pdf', [spaces, spaces]);
  const ruled = ['_'.repeat(40), '.'.repeat(70), '_ '.repeat(25), '-'.repeat(50)];
  await write('filled-lines.pdf', ruled.map((row) => form(row, 'Wait... a_b_c, 1.2.3 -- and ___ or ... alone')));
  const amiri = fs.readFileSync(path.join(__dirname, '../../fonts/Amiri-Regular.ttf')).toString('base64');
  const dots = form('.'.repeat(70), 'Thank you.');
  await page.setContent(`<style>@font-face{font-family:Amiri;src:url(data:font/ttf;base64,${amiri})}</style><body style="margin:0;font:16px Amiri">${dots}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'filled-dots.pdf') });
  const cairo = fs.readFileSync(path.join(__dirname, '../../fonts/Cairo-Variable.ttf')).toString('base64');
  const late = (words, x, side) => over(`<span style="font-family:Cairo">${words}</span>`, x, side);
  const long = (label, row, rest, words, x, side) =>
    `<p style="position:relative;white-space:nowrap">${label} ${row}${rest}${late(words, x, side)}</p>`;
  await page.setContent(`<style>@font-face{font-family:Cairo;src:url(data:font/ttf;base64,${cairo})}</style>
    <body style="margin:0;font:14px 'Liberation Serif'">
    ${long('Name:', '_'.repeat(22), '', 'Mohammed Abdulrahman Alotaibi', 40, 'left')}
    ${long('Manager:', '_'.repeat(22), ' (in full)', 'Mohammed Abdulrahma', 56, 'left')}
    ${long('Job:', '…'.repeat(20), '', 'first', 50, 'left')}
    <div dir="rtl">${long('الاسم:', '…'.repeat(20), '', 'سارة محمد العلي', 60, 'right')}
    ${long('المدير:', '_'.repeat(22), '', 'عبدالرحمن محمد عبدالعزيز العتيبي', 50, 'right')}</div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'filled-past.pdf') });
  await browser.close();
})();
