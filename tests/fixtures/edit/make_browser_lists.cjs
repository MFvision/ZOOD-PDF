/*
 * browser-lists.pdf and browser-lists.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Lists as a browser prints them, in English and in Arabic. It draws the round and the
 * square bullets, and the boxes to tick, as shapes: no letter of the page says where an item begins.
 * browser-lists.txt says what was typed: a line for each paragraph and each item, and a line of dashes between two pages.
 *
 *     node make_browser_lists.cjs     (playwright, and the Liberation fonts for the English page)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const AMIRI = fs.readFileSync(path.join(__dirname, '../../fonts/Amiri-Regular.ttf')).toString('base64');

// A text is a paragraph; a list is the kind of its bullets and its items, one of which can have a list under it.
const PAGES = [
  {
    lang: 'en',
    dir: 'ltr',
    font: 'Liberation Sans',
    says: [
      'Bring these on Sunday:',
      [
        'disc',
        'Your badge',
        'Two photos',
        'The plan of the yard with the new gate drawn in, and the list of all the keys that hang at the desk in the hall by the stairs',
        'Lunch',
        'The green folder, or the grey one if it is still there on that day, and a pen',
        'Boots for wet ground',
      ],
      'Leave these at home:',
      ['circle', 'Dogs', 'Ladders', 'Paint'],
      'Tick what is done:',
      ['tick', 'Read the plan', 'Signed the list', 'Asked for a key'],
      'Where things are:',
      ['square', 'Keys', ['disc', 'Gate', 'Shed'], 'Tools', ['disc', 'Saw', 'Rope and tape']],
      'What comes after it:',
      [
        'inside',
        'The gate is hung',
        'The wall beside it is painted on both sides, once in the spring and once more before the rain comes in the autumn',
        'The lamp is lit',
      ],
      'All of it is kept in the hall until the end of the month. Whoever needs something from there asks at the desk, and brings it back before the doors are shut in the evening.',
    ],
  },
  {
    lang: 'ar',
    dir: 'rtl',
    font: 'Amiri',
    says: [
      'أحضر معك يوم الأحد:',
      [
        'disc',
        'البطاقة',
        'صورتان',
        'مخطط الساحة وقد رسمت عليه البوابة الجديدة، وقائمة المفاتيح كلها المعلقة عند المكتب في الممر بجانب الدرج القديم وأسماء من عنده مفتاح منها',
        'الغداء',
        'الملف الأخضر أو الملف الرمادي إن كان لا يزال في مكانه ذلك اليوم ومعه قلم',
        'حذاء للأرض المبللة',
      ],
      'اترك هذه في البيت:',
      ['circle', 'الكلاب', 'السلالم', 'الدهان'],
      'ضع علامة على ما تم:',
      ['tick', 'قرأت المخطط', 'وقعت القائمة', 'طلبت مفتاحا'],
      'أماكن الأشياء:',
      ['square', 'المفاتيح', ['disc', 'البوابة', 'المخزن'], 'الأدوات', ['disc', 'المنشار', 'الحبل والشريط']],
      'ما يأتي بعد ذلك:',
      [
        'inside',
        'تركيب البوابة',
        'دهان الجدار الذي بجانبها من الجهتين مرة في الربيع ومرة أخرى قبل أن ينزل المطر في الخريف فلا يفسد الدهان ولا الخشب ولا يسقط منه شيء',
        'إضاءة المصباح',
      ],
      'يبقى كل ذلك في الممر إلى نهاية الشهر. ومن احتاج شيئا من هناك طلبه من المكتب وأعاده قبل أن تغلق الأبواب في المساء، ويكتب اسمه في الدفتر.',
    ],
  },
];

const html = (says) => (Array.isArray(says) ? `<ul class="${says[0]}">${says.slice(1).map((one) => (Array.isArray(one) ? html(one) : `<li>${one}</li>`)).join('')}</ul>` : `<p>${says}</p>`);
const typed = (says) => (Array.isArray(says) ? says.slice(1).flatMap(typed) : [says]);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    @font-face { font-family: Amiri; src: url(data:font/ttf;base64,${AMIRI}) }
    @page { size: A4; margin: 20mm }
    body { margin: 0; font-size: 12pt; line-height: 1.3 }
    /* Amiri's letters reach over the top of the page, and would be drawn at the foot of the one before. */
    section { break-after: page; padding-top: 12pt }
    section:last-child { break-after: auto }
    p { margin: 0 0 4pt }
    ul { margin: 0 0 12pt; padding-inline-start: 24pt }
    ul ul { margin: 0 }
    .disc { list-style: disc } .circle { list-style: circle } .square { list-style: square }
    .inside { list-style: disc inside; padding: 0 }
    .tick { list-style: none; padding-inline-start: 18pt }
    .tick li::before { content: ''; float: inline-start; width: 8pt; height: 8pt; margin: 3pt 0 0; margin-inline-start: -14pt; border: 0.75pt solid #444 }
  </style>${PAGES.map(({ lang, dir, font, says }) => `<section lang="${lang}" dir="${dir}" style="font-family:'${font}'">${says.map(html).join('')}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'browser-lists.pdf'), preferCSSPageSize: true, printBackground: true });
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'browser-lists.txt'), `${PAGES.map(({ says }) => says.flatMap(typed).join('\n')).join('\n---\n')}\n`);
})();
