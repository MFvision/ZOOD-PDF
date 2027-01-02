/*
 * web-page.pdf and web-page.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. What a page saved from a website holds: a red figure before a black word, words in a
 * typewriter face, links, and in Arabic bold words of a family that has no bold, which the browser makes bold itself. It
 * draws the letters of a variable font, and those bold ones, in fonts of its own (Type 3), many to one family, and calls
 * the bold ones by the name of the plain.
 * web-page.txt says what was typed: a line for each paragraph, and a line of dashes between two pages.
 *
 *     node make_web_page.cjs     (playwright; Liberation Mono on the computer)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const read = (...file) => fs.readFileSync(path.join(__dirname, '../../..', ...file)).toString('base64');
const face = (name, weight, font) => `@font-face { font-family: '${name}'; font-weight: ${weight}; src: url(data:font/ttf;base64,${font}) }`;

const PAGES = [
  [
    '<p>Amount due: <b class="red">12,750.00</b> riyals before Monday</p>',
    '<p><b class="red">Warning:</b> the hall is closed for the whole week</p>',
    '<p>Send a signed copy to the <a href="https://example.org/region">regional office</a> today</p>',
    '<p>The reference is <code>INV-2041</code> on every page of the bill</p>',
    '<p class="narrow">Everyone who wants to come along writes to the <a href="https://example.org/desk">front desk of the main hall</a> before the end of the week.</p>',
    '<p><a class="button" href="https://example.org/pay">Pay the bill now</a></p>',
    '<table><tr><td>Chairs</td><td>24</td></tr></table>',
  ],
  [
    '<h2>تحويل PDF إلى docx أو xlsx أو pptx</h2>',
    '<p>يرسل الطلب إلى <b>مدير المكتب</b> قبل نهاية الشهر</p>',
    '<p>تكتب النسخة الموقعة على <a href="https://example.org/ar">نموذج الطلب</a> ثم ترسل</p>',
  ],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    ${face('Inter', '100 900', read('packages/ui/public/fonts/Inter-Variable.ttf'))}
    ${face('Cairo', '100 900', read('packages/ui/public/fonts/Cairo-Variable.ttf'))}
    ${face('Amiri', '400', read('tests/fonts/Amiri-Regular.ttf'))}
    @page { size: 150mm 130mm; margin: 12mm }
    body { margin: 0; font: 12pt Inter } p { margin: 0 0 20pt } h2 { margin: 0 0 20pt; font-size: 16pt }
    section { break-after: page } section:last-child { break-after: auto; font-family: Latin, Amiri }
    ${face('Latin', '100 900', read('packages/ui/public/fonts/Inter-Variable.ttf')).replace(' }', '; unicode-range: U+41-7A }')}
    .red { color: #c00000 } .narrow { width: 70mm } code { font: 11pt 'Liberation Mono' } td { font-family: Cairo; padding: 0 20pt 0 0 }
    .button { background: #17325c; color: white; padding: 8pt 16pt; text-decoration: none }
  </style>${PAGES.map((says, k) => `<section dir="${k ? 'rtl' : 'ltr'}">${says.join('')}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'web-page.pdf'), preferCSSPageSize: true, printBackground: true });
  await browser.close();
  const typed = PAGES.map((says) => says.map((text) => text.replace(/<\/td><td>/g, '\n').replace(/<[^>]*>/g, '')).join('\n'));
  fs.writeFileSync(path.join(__dirname, 'web-page.txt'), `${typed.join('\n---\n')}\n`);
})();
