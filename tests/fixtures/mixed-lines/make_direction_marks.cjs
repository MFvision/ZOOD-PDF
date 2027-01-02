/*
 * direction-marks.pdf (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. Lines of Arabic web pages, invoices and mails, which put an invisible direction mark
 * (U+200F, U+200E, or the isolates and embeddings) beside a price, a code or a Latin name so that it stands where it
 * should. A browser keeps the mark in the PDF it prints: it draws nothing, has no width, and stands at the edge of the
 * letter that is drawn there.
 *
 * Pages 0 to 2: Arabic in one typeface, then the same in another.
 * The last page: lines that run from the left.
 *
 *     node make_direction_marks.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const bytes = (file) => fs.readFileSync(path.join(FONTS, file)).toString('base64');
const face = (name, file) => `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${bytes(file)}) }`;

const [R, L, RLE, LRE, PDF, RLI, LRI, FSI, PDI] = ['\u200f', '\u200e', '\u202b', '\u202a', '\u202c', '\u2067', '\u2066', '\u2068', '\u2069'];

const ARABIC = [
  `السعر 4,500.00${R} ريال شامل الضريبة`,
  `رقم الفاتورة INV-2041${R} بتاريخ اليوم`,
  `رقم الفاتورة ${R}INV-2042 بتاريخ اليوم`,
  `رقم الجوال ${L}+966 50 123 4567${L} للتواصل`,
  `الهاتف ${LRI}+966 11 465 0000${PDI} في المقر`,
  `الفاكس ${LRE}+966 11 465 0001${PDF} في المقر`,
  `النسبة 15%${R} من المبلغ`,
  `شركة ZOOD${R} في الرياض`,
  `الموقع (zood.sa)${R} للتفاصيل`,
  `البند ${R}1- التسليم خلال أسبوع`,
  `من ${L}2026-05-14${L} إلى ${L}2026-06-15${L} في الرياض`,
  `الخصم ${L}-250.00${L} ريال على الطلب`,
  `نظام ${FSI}Windows 11 Pro${PDI} على الجهاز`,
  `المبلغ ${R}1,250.50${R} ريال فقط`,
  `كتاب${R} ${R}جديد${R} عن Excel${R}، للمبتدئين${R}.`,
  `٤٬٥٠٠٫٠٠${R} ريال قيمة الطلب`,
  `${R}ZOOD${R} شركة سعودية`,
  `المقاس 30 x 40${R} سم تقريبا`,
  `النسخة ${L}C++${L} من الكتاب`,
];
const ENGLISH = [
  `The price is 4,500.00${L} in total`,
  `The office ${RLI}الرياض${PDI}${L} (main) is open`,
  `Ask for ${R}خالد${R} at the desk`,
  `Our brand ${RLE}زود${PDF}${L}, since 2019, is local`,
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (lines, dir, font) => `<section dir="${dir}" style="font-family: ${font}">${lines.map((l) => `<p>${esc(l)}</p>`).join('')}</section>`;

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage();
  await p.setContent(`<!doctype html><meta charset="utf-8"><style>
    ${face('Plex', 'IBMPlexSansArabic-Regular.ttf')} ${face('Naskh', 'Amiri-Regular.ttf')}
    @page { size: 420pt 760pt; margin: 30pt }
    body { margin: 0 } section { break-after: page; font-size: 13pt } p { margin: 0 0 16pt }
  </style>${page(ARABIC, 'rtl', 'Plex')}${page(ARABIC, 'rtl', 'Naskh')}${page(ENGLISH, 'ltr', 'Plex')}`);
  await p.evaluate(() => document.fonts.ready);
  await p.pdf({ path: path.join(__dirname, 'direction-marks.pdf'), preferCSSPageSize: true, tagged: false });
  await browser.close();
})();
