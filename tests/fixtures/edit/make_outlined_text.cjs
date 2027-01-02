/*
 * outlined-text.pdf (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Words a website outlines in red (-webkit-text-stroke) beside plain and bold ones, in the
 * fonts of the computer. The browser writes the letters in the font, and their edges over them in a font of its own
 * (Type 3) that it calls by the same name, as it does with bold letters it makes itself.
 *
 *     node make_outlined_text.cjs     (playwright; Liberation Sans, Carlito and DejaVu Sans on the computer)
 */
const path = require('path');
const { chromium } = require('playwright');

const WORDS = ['fifteen offers', 'Annual report', 'كتاب العربية'];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const line = (font, w) =>
    `<p style="font-family: '${font}'">${w} <span class="edge">${w}</span> <b>${w}</b> <span class="edge under">${w}</span></p>`;
  await page.setContent(`<style>
    @page { size: 190mm 120mm; margin: 10mm }
    body { margin: 0; font-size: 18px } p { margin: 0 0 12px }
    .edge { -webkit-text-stroke: 0.6px #c00 } .under { paint-order: stroke }
  </style>${['Liberation Sans', 'Carlito', 'DejaVu Sans'].map((font) => WORDS.map((w) => line(font, w)).join('')).join('')}`);
  await page.pdf({ path: path.join(__dirname, 'outlined-text.pdf'), preferCSSPageSize: true });
  await browser.close();
})();
