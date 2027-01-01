/*
 * cv.pdf and cv.txt (tests/fixtures/edit).
 *
 * Made up: nobody in it is real. What a browser prints of a CV with a side column, where the lines of both columns stand
 * beside each other at the same distance, as the rows of a table do, and where one column has nothing beside some lines
 * of the other: to the left and to the right of the work, in English and in Arabic, and under a text as wide as the page;
 * a page of news in two columns; and, as the other side of it, a table without rules whose cells say a sentence each.
 * cv.txt says what was typed: a line for each paragraph, each line ended with the Enter key and each cell, a line of
 * dashes between two pages.
 *
 *     node make_cv.cjs     (playwright)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FONTS = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face { font-family: '${name}'; font-weight: 100 900; src: url(data:font/ttf;base64,${fs.readFileSync(path.join(FONTS, file)).toString('base64')}) }`;

const ENGLISH = {
  name: 'NORA SALEH',
  about: 'A finance manager with ten years in trade and food, used to closing the books on time and to explaining numbers to people who do not like them, in Arabic and in English.',
  side: [
    ['Contact', 'Riyadh, Saudi Arabia', '+966 50 555 0134'],
    ['Skills', 'Budgeting', 'Excel', 'Negotiation', 'Arabic and English'],
    ['Member of the society of accountants since 2014, and a speaker at its yearly meeting in Jeddah.'],
    ['Languages', 'Arabic', 'English', 'French'],
  ],
  work: [
    ['Finance Manager', 'ZOOD Trading, 2021 to 2026'],
    ['Led a team of six and closed the books in four days each month. Cut the cost of supplies by a tenth in the first year without changing suppliers. Moved the accounts of three companies to one system and trained the people who use it.'],
    ['Accountant', 'Najd Foods, 2016 to 2021'],
    ['Kept the ledgers of three branches and prepared the yearly audit file. Trained five new colleagues.'],
    ['Assistant', 'Hail Mills, 2014 to 2016'],
    ['Checked invoices against orders, paid forty suppliers a month and answered their calls. Wrote the guide that new staff still use today.'],
  ],
  end: 'References from both companies are sent on request. I can start work one month after an offer is signed, and I am ready to move to any city in the Kingdom with my family.',
};
const ARABIC = {
  name: 'نورة صالح',
  about: 'مديرة مالية لها عشر سنوات في التجارة والأغذية، اعتادت إقفال الحسابات في وقتها وشرح الأرقام لمن لا يحبها، بالعربية وبالإنجليزية.',
  side: [
    ['التواصل', 'الرياض، السعودية', 'حي العليا'],
    ['المهارات', 'الميزانيات', 'التفاوض', 'العربية والإنجليزية'],
    ['عضو في جمعية المحاسبين منذ سنة 2014 ومتحدثة في لقائها السنوي في مدينة جدة.'],
    ['اللغات', 'العربية', 'الإنجليزية', 'الفرنسية'],
  ],
  work: [
    ['مديرة مالية', 'زود للتجارة من 2021 إلى 2026'],
    ['قادت فريقا من ستة أشخاص وأقفلت الحسابات في أربعة أيام كل شهر. وخفضت كلفة التوريد بمقدار العشر في السنة الأولى دون تغيير الموردين. ونقلت حسابات ثلاث شركات إلى نظام واحد ودربت من يعملون عليه.'],
    ['محاسبة', 'أغذية نجد من 2016 إلى 2021'],
    ['مسكت دفاتر ثلاثة فروع وأعدت ملف المراجعة السنوي. ودربت خمسة زملاء جدد.'],
    ['مساعدة', 'مطاحن حائل من 2014 إلى 2016'],
    ['طابقت الفواتير مع الطلبات ودفعت لأربعين موردا في الشهر وردت على اتصالاتهم. وكتبت الدليل الذي ما زال الموظفون الجدد يعملون به.'],
  ],
  end: 'ترسل شهادات الشركتين عند الطلب. ويمكنني البدء بعد شهر من توقيع العرض، وأنا مستعدة للانتقال مع أسرتي إلى أي مدينة في المملكة.',
};
const DUTIES = [
  ['Task', 'What is done'],
  ['Close', 'Books are closed on the fourth day of the month, and the report goes to the board'],
  ['Pay', 'Suppliers are paid on the tenth, after the invoice is checked against the order'],
  ['Audit', 'The yearly file is ready by the end of March'],
  ['Train', 'New staff spend a week with the guide and a colleague before they work alone'],
];

const text = (lines) => `<p>${lines.join('<br>')}</p>`;
const column = (texts) => `<div>${texts.map(text).join('')}</div>`;
const left = (cv) => `<h1>${cv.name}</h1><div class="cols left">${column(cv.side)}${column(cv.work)}</div>`;
const right = (cv) => `<h1>${cv.name}</h1><div class="cols right">${column(cv.work)}${column(cv.side)}</div>`;
const under = (cv) => `${text([cv.about])}<div class="cols left">${column(cv.side)}${column(cv.work)}</div>${text([cv.end])}`;
const news = (cv) => `<h1>${cv.name}</h1>${text([cv.about])}<div class="cols even">${column([cv.work[1], cv.work[3]])}${column([cv.work[5], [cv.end]])}</div>`;
const table = (rows) => `<table>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`;
const PAGES = [
  ['ltr', "11pt/1.25 'Liberation Sans'", left(ENGLISH)],
  ['ltr', "11pt/1.5 'Liberation Serif'", right(ENGLISH)],
  ['rtl', "11pt/1.25 'Naskh'", left(ARABIC)],
  ['rtl', "11pt/1.5 'Cairo'", right(ARABIC)],
  ['ltr', "11pt/1.25 'Liberation Serif'", under(ENGLISH)],
  ['ltr', "11pt/1.25 'Liberation Sans'", news(ENGLISH)],
  ['ltr', "11pt/1.25 'Liberation Sans'", table(DUTIES)],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<style>
    ${face('Cairo', 'Cairo-Variable.ttf')} ${face('Naskh', 'NotoNaskhArabic-Variable.ttf')}
    @page { size: A4; margin: 20mm }
    body { margin: 0 } section { break-after: page } section:last-child { break-after: auto }
    h1 { margin: 0 0 12pt; font-size: 22pt; font-weight: 400 } p { margin: 0 0 10pt }
    .cols { display: grid; gap: 9mm } .left { grid-template-columns: 45mm 1fr } .right { grid-template-columns: 1fr 45mm }
    .even { grid-template-columns: 1fr 1fr } td { padding: 0 24pt 0 0; vertical-align: top }
  </style>${PAGES.map(([dir, font, says]) => `<section dir="${dir}" style="font: ${font}">${says}</section>`).join('')}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'cv.pdf'), preferCSSPageSize: true });
  const typed = await page.evaluate(() =>
    [...document.querySelectorAll('section')].map((section) =>
      [...section.querySelectorAll('h1, p, td')].flatMap((own) => own.innerHTML.split('<br>')).join('\n')));
  await browser.close();
  fs.writeFileSync(path.join(__dirname, 'cv.txt'), `${typed.join('\n---\n')}\n`);
})();
