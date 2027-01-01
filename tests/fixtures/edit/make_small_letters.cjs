/*
 * small-letters.pdf and small-letters.txt (tests/fixtures/edit).
 *
 * Made up: no person or shop in it is real. What a browser prints of forms and of questions with their answers, in
 * tables of two columns in which nothing is drawn. Every cell begins with a small letter, so each reads as if it went
 * on from the one over it; in the narrow ones the longest label leaves hardly any room before the next column, on the
 * third row and on the first. The last page is two columns of running text, which are to stay whole.
 * small-letters.txt says what was typed: a line for each cell and each paragraph, a line of dashes between pages.
 *
 *     node make_small_letters.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const FORM = [
  ['full name', 'huda salem al harbi'],
  ['home town', 'old market street, third house'],
  ['name of the manager', 'nasser from the design office'],
  ['why', 'a wedding in the family'],
];
const QUESTIONS = [
  ['when does it open', 'at seven in summer, and at eight in the months of winter'],
  ['who keeps the key', 'the guard at the gate or the one who takes his place'],
  ['where do i park', 'behind the store beside the second gate'],
  ['may i bring a guest', 'yes, when his name was written in the book the day before'],
];
const NEWS = [
  ['the well in the yard was dug again in spring, and since then the trees along the wall have had water all summer. the two oldest of them bear fruit once more.', 'whoever wants some of it asks the guard.'],
  ['many of the women who work in the mill asked for a room of their own to rest in at noon. it was built from the wood of the old roof and is cool on most days.', 'there is tea in it from ten.'],
];
const table = (rows, kind) => `<table class="${kind}">${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`;
const PAGES = [
  ["11pt/1.4 'Inter'", table(FORM, 'narrow')],
  ["10.5pt/1.3 'Liberation Serif'", table([FORM[2], FORM[0], FORM[1], FORM[3]], 'narrow')],
  ["11pt/1.4 'Liberation Serif'", table(QUESTIONS, 'wide')],
  ["11pt/1.25 'Inter'", table(QUESTIONS, 'wide dense')],
  ["11pt/1.3 'Liberation Serif'", `<div>${NEWS.map((column) => `<div>${column.map((text) => `<p>${text}</p>`).join('')}</div>`).join('')}</div>`],
];

(async () => {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.setContent(`<!doctype html><style>
    ${face('Inter', 'Inter-Variable.ttf')}
    @page { size: A4; margin: 20mm }
    body { margin: 0 } section { break-after: page } section:last-child { break-after: auto }
    table { border-collapse: collapse } td { padding: 4pt 6pt; vertical-align: top } .dense td { padding-block: 0 }
    .narrow td:first-child { white-space: nowrap } .wide { width: 100% }
    section > div { display: grid; grid-template-columns: 1fr 1fr; gap: 0 8mm } p { margin: 0 0 8pt }
  </style>${PAGES.map(([font, says]) => `<section style="font: ${font}">${says}</section>`).join('')}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: path.join(__dirname, 'small-letters.pdf'), preferCSSPageSize: true });
  const typed = await tab.evaluate(() =>
    [...document.querySelectorAll('section')].map((section) => [...section.querySelectorAll('p, td')].map((own) => own.textContent).join('\n')));
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'small-letters.txt'), `${typed.join('\n---\n')}\n`);
})();
