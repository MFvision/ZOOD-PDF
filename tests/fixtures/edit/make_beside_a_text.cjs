/*
 * beside-a-text.pdf and beside-a-text.txt (tests/fixtures/edit).
 *
 * Made up: nothing in it is real. Shapes beside a text that are no bullets of it: an icon or a box to tick beside its
 * middle or its last line, the dots of a frame, a column of dots. And lists whose bullets are shapes of the same kind,
 * one that goes on from the page before, so that its first lines have no bullet, and one under a line that begins where
 * the items' words do. English and Arabic, as a browser prints them.
 * beside-a-text.txt says what was typed: a line for each paragraph and each item, and a line of dashes between two pages.
 *
 *     node make_beside_a_text.cjs     (playwright, and the Liberation fonts for the English page)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const AMIRI = fs.readFileSync(path.join(__dirname, '../../fonts/Amiri-Regular.ttf')).toString('base64');
const icon = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#0a7"/><path d="M3 5l2 2 3-4" stroke="#fff" fill="none"/></svg>`;
const dots = (apart) => `<i class="dots" style="gap:${apart}px">${'<b></b>'.repeat(5)}</i>`;

/** What is drawn round each text, and how the texts of one kind are put together. */
const KINDS = {
  middle: (text) => `<div class="row" style="align-items:center">${icon(14)}<p>${text}</p></div>`,
  last: (text) => `<div class="row" style="align-items:flex-end">${icon(14)}<p>${text}</p></div>`,
  box: (text) => `<label class="row" style="align-items:center"><input type="checkbox"><p>${text}</p></label>`,
  frame: (text) => `<p class="frame">${text}</p>`,
  close: (text) => `<div class="row">${dots(5)}<p>${text}</p></div>`,
  wide: (text) => `<div class="row">${dots(12)}<p>${text}</p></div>`,
  item: (text) => `<div class="item">${icon(14)}${text}</div>`,
  rest: (text) => `<div class="item">${text}</div>`,
  over: (text) => `<div class="out">${text}</div>`,
  out: (text) => `<div class="out"><s></s>${text}</div>`,
  gap: () => '<hr>',
};
const PAGES = [
  {
    lang: 'en',
    dir: 'ltr',
    font: 'Liberation Sans',
    says: [
      ['middle', 'The gate at the north end is shut at night, so whoever comes late has to ring the bell beside it and wait for the guard to open.'],
      ['last', 'Every key has a number on it, and the number is written in the book at the desk next to the name of the person who took it.'],
      ['box', 'The lamps in the yard are lit by hand for now, and have to be put out again before the last of us goes home.'],
      ['frame', 'Paint is kept in the shed behind the house, where it is dry, and the brushes hang over it on two nails so that they stay straight.'],
      ['close', 'The ladder is for the roof only, because its feet are too narrow for the grass, and it belongs back on its hooks after each use.'],
      ['wide', 'Water the young trees twice a week until the rain comes, and more often when the wind is from the south, which dries the ground out in one morning.'],
      ['gap'],
      ['item', 'Ask for the plan of the yard at the desk, and bring it back there when you are done with it'],
      ['item', 'Sign the list'],
      ['item', 'Put on boots when the ground is wet, and leave them at the door when you come in again'],
      ['gap'],
      ['rest', 'and close the window in the hall before you go'],
      ['item', 'Count the chairs that were put out in the garden and write down how many came back'],
      ['item', 'Fold the covers and lay them on the shelf over the chairs, the long ones at the back'],
      ['gap'],
      ['over', 'What the van brings on Monday:'],
      ['out', 'Two posts'],
      ['out', 'A roll of wire that is long enough for the whole north side of the yard, and its pins'],
      ['out', 'Nails'],
    ],
  },
  {
    lang: 'ar',
    dir: 'rtl',
    font: 'Amiri',
    says: [
      ['middle', 'تغلق البوابة الشمالية في الليل، فمن جاء متأخرا عليه أن يدق الجرس الذي بجانبها وينتظر حتى يفتح له الحارس من الداخل'],
      ['last', 'لكل مفتاح رقم مكتوب عليه، والرقم مسجل في الدفتر الموجود على المكتب بجانب اسم الشخص الذي أخذه واليوم الذي أخذه فيه'],
      ['box', 'تضاء مصابيح الساحة باليد في الوقت الحالي، ويجب أن تطفأ مرة أخرى قبل أن يعود آخر واحد منا إلى بيته في المساء'],
      ['frame', 'يحفظ الدهان في المخزن الذي خلف البيت لأنه مكان جاف، وتعلق الفرش فوقه على مسمارين حتى تبقى مستقيمة ولا تنثني'],
      ['close', 'السلم للسطح فقط لأن قدميه ضيقتان على العشب، ويعاد إلى مكانه على الحائط بعد كل استعمال حتى يجده من يحتاج إليه'],
      ['wide', 'تسقى الأشجار الصغيرة مرتين في الأسبوع إلى أن ينزل المطر، وأكثر من ذلك إذا هبت الريح من الجنوب فهي تجفف الأرض كلها في صباح واحد'],
      ['gap'],
      ['item', 'اطلب مخطط الساحة من المكتب وأعده إلى مكانه هناك حين تنتهي منه قبل نهاية اليوم نفسه'],
      ['item', 'وقع القائمة'],
      ['item', 'البس حذاء المطر إذا كانت الأرض مبللة واتركه عند الباب حين تدخل مرة أخرى إلى البيت'],
      ['gap'],
      ['rest', 'وأغلق نافذة الممر قبل أن تذهب'],
      ['item', 'عد الكراسي التي أخرجت إلى الحديقة واكتب كم كرسيا عاد منها إلى مكانه في المخزن'],
      ['item', 'اطو الأغطية وضعها على الرف الذي فوق الكراسي والطويلة منها في الخلف بعد القصيرة'],
      ['gap'],
      ['over', 'ما تحضره السيارة يوم الاثنين:'],
      ['out', 'عمودان'],
      ['out', 'لفة من السلك تكفي السور الشمالي من أوله إلى آخره وعلبة من المسامير الكبيرة'],
      ['out', 'مسامير'],
    ],
  },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    @font-face { font-family: Amiri; src: url(data:font/ttf;base64,${AMIRI}) }
    @page { size: A4; margin: 12mm }
    body { margin: 0; font-size: 11pt; line-height: 1.3 }
    section { break-after: page; padding-top: 12pt; width: 320px } section:last-child { break-after: auto; width: 250px }
    p { margin: 0; flex: 1 } .row, .frame { margin: 0 0 12pt } hr { border: 0; margin: 0 0 12pt }
    .row { display: flex; gap: 8px } .row > svg, .row > input { flex: none }
    .frame { border: 3px dotted #a50; padding: 8px 12px }
    .dots { flex: none; display: flex; flex-direction: column } .dots b { width: 5px; height: 5px; border-radius: 9px; background: #888 }
    .item, .out { position: relative } .item { padding-inline-start: 24px } .out { margin-inline-start: 24px }
    .item > svg, .out > s { position: absolute } .item > svg { inset-inline-start: 0; top: 3px } .out > s { inset-inline-start: -16px; top: 8px; width: 6px; height: 6px; background: #444 }
  </style>${PAGES.map(({ lang, dir, font, says }) => `<section lang="${lang}" dir="${dir}" style="font-family:'${font}'">${says.map(([kind, text]) => KINDS[kind](text)).join('')}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'beside-a-text.pdf'), preferCSSPageSize: true, printBackground: true });
  await browser.close();
  const typed = PAGES.map(({ says }) => says.map(([, text]) => text).filter(Boolean).join('\n'));
  fs.writeFileSync(path.join(__dirname, 'beside-a-text.txt'), `${typed.join('\n---\n')}\n`);
})();
