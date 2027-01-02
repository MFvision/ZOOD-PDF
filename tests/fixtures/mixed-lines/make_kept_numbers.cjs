/*
 * kept-numbers.pdf and bold-numbers.pdf (tests/fixtures/mixed-lines).
 *
 * Made up: nothing in it is real. Sentences that hold a date, a telephone number, a range, a contract's number. An Arabic
 * text has the parts of "2026-05-14" from the right, so that it is seen as "14-05-2026" (UAX #9), and many a writer has
 * typed such a number from its end, to have it seen the right way round: nobody can tell which it was. What is asked of
 * it is only that it is seen as it was when another word of its text is corrected.
 *
 * Page 0: as they were typed, in lines that run from the right; and a narrow column, where a line may begin with a number.
 * Page 1: the same numbers set from the left, as a program does that knows no directions.
 * Page 2: lines that run from the left, with Arabic words before the numbers.
 *
 * bold-numbers.pdf: a date that is bold, one with a bold day, a telephone number with a line under it. Each keeps that
 * when the words before it are deleted, and it is typed from its other end to stay as it is seen.
 *
 *     node make_kept_numbers.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../fonts');
const bytes = (file) => fs.readFileSync(path.join(FONTS, file)).toString('base64');
const face = (name, file) => `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${bytes(file)}) }`;

// A number is between two bars.
const ARABIC = [
  'تأجل الاجتماع إلى |2026-05-14| في القاعة الكبرى',
  'يعمل به من |14-05-2026| في كل الفروع',
  'للاستفسار اتصل على |011-456-7890| خلال الدوام',
  'ينتهي العقد رقم |2026-118| بعد سنة',
  'التسليم خلال |5-10| أيام عمل',
  'الدوام من |9-5| كل يوم',
  'رقم الطلب |4520-8871-03| لدى المخزن',
  'تاريخ الفاتورة |14/05/2026| والوقت |10:30| والمبلغ |1,250.50| ريال',
  'صدر القرار في |٢٠٢٦-٠٥-١٤| ويبدأ في |١٤٤٧/١١/٢٧| هنا',
  'الإصدار |3.2.1| من الدليل في |14.05.2026| أيضا',
  'الحرارة |-5| ليلا ثم |+3| نهارا',
  'الجوال |+966-55-123-4567| لخدمة العملاء',
  'الأعوام |2024–2026| في التقرير',
  'النسبة |5%-7%| من الإجمالي',
  'الهاتف |(011) 465-0000| في المقر',
  'الجوال |055 555 1234| للطوارئ',
  'القياس |3×4| متر و |10⁻³| لتر',
  'المدة |12 - 15| يوما',
  'البند |4-12| من العقد و(|7-3|) من الملحق',
  '|2026-118| رقم العقد الجديد',
  'من |14-05-2026 - 15-06-2026| في الرياض',
];
const COLUMN = 'يبدأ العمل بهذا البند من توقيع العقد وينتهي في 2026-12-31 ما لم يتفق الطرفان كتابة على غير ذلك قبل 30-11-2026 بمدة '
  + 'لا تقل عن 15-20 يوما من ذلك التاريخ المذكور في البند 4-12 أعلاه ويبلغ الطرف الثاني على الرقم 011-456-7890 بذلك.';
const ENGLISH = [
  'The office الرياض |011-456-7890| is open',
  'Ask for خالد |2026-05-14| at the desk',
  'It takes |5-10| days from |14-05-2026| on',
  'Gate البوابة |4-12| is closed (|7-3|) today',
];

const LOOKS = [
  'موعد التسليم <b>14-05-2026</b> في المقر',
  'يبدأ العمل يوم <b>21</b>-06-2027 في الموقع',
  'هاتف المكتب <u>011-456-7890</u> طوال اليوم',
];

const plain = (text) => text.replaceAll('|', '');
const from_left = (text) => text.replace(/\|([^|]+)\|/g, '<bdo dir=ltr>$1</bdo>');
const lines = (dir, texts) => `<div dir=${dir}>${texts.map((text) => `<p>${text}</p>`).join('')}</div>`;
const sheets = [
  lines('rtl', ARABIC.map(plain)) + `<div dir=rtl class=column><p>${COLUMN}</p></div>`,
  lines('rtl', ARABIC.map(from_left)),
  lines('ltr', ENGLISH.map(plain)),
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><meta charset=utf-8><style>
    ${face('Plex', 'IBMPlexSansArabic-Regular.ttf')}
    @page { size: A4; margin: 40px 50px }
    body { margin: 0; font: 13px/1.5 Plex } section { break-after: page }
    p { margin: 0 0 11px } .column { width: 250px; margin: 30px 120px 0 0 }
  </style>${sheets.map((sheet) => `<section>${sheet}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'kept-numbers.pdf'), preferCSSPageSize: true, tagged: false });
  await page.setContent(`<!doctype html><meta charset=utf-8><style>
    @font-face { font-family: Amiri; src: url(data:font/ttf;base64,${bytes('Amiri-Regular.ttf')}) }
    @font-face { font-family: Amiri; font-weight: bold; src: url(data:font/ttf;base64,${bytes('Amiri-Bold.ttf')}) }
    @page { size: 420px 220px; margin: 30px } body { margin: 0; font: 15px/1.6 Amiri } p { margin: 0 0 16px }
  </style>${lines('rtl', LOOKS)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'bold-numbers.pdf'), preferCSSPageSize: true, tagged: false });
  await browser.close();
})();
