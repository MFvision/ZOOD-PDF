// Writes shadowed-titles.pdf and shadowed-titles.txt: one page for each kind
// of CSS text-shadow, printed by Chrome, and what was typed on each page.
//
//   NODE_PATH=$(npm root -g) node make_shadowed_titles.cjs
//
// A soft shadow reaches the PDF as a blurred picture and a whole second copy
// of the words in no strength, moved by the shadow's distance; a hard one as
// a second copy one can see. The last pages have no shadow: letters that are
// there twice because they were typed twice, and words whose only copy is the
// one in no strength (colours running through a title).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const fonts = path.join(__dirname, '../../../packages/ui/public/fonts');
const face = (name, file) =>
  `@font-face{font-family:${name};src:url(data:font/ttf;base64,${fs
    .readFileSync(path.join(fonts, file))
    .toString('base64')})}`;

const title = ['Annual report 2026', 'التقرير السنوي ٢٠٢٦'];
const titles = (shadow, more = '') => ({
  style: `h1{text-shadow:${shadow};${more}}`,
  lines: [['h1', title[0]], ['p', 'The words below the title.'], ['h1', title[1]], ['p', 'السطر الذي تحت العنوان.']],
});
const pages = [
  titles('2px 2px 4px #888'),
  titles('2px 2px 0 #aaa'),
  titles('1px 1px 2px #888, 0 0 20px #00f'),
  titles('12px 12px 3px #999'),
  titles('0 0 8px #888'),
  titles('0 1px 1px rgb(0 0 0 / 50%)', 'font-family:C'),
  titles('3px 3px 0 #ccc, 6px 6px 0 #eee', 'font-family:C'),
  {
    style: 'p{text-shadow:1px 1px 2px #888;width:260px;font-size:14px}',
    lines: [
      ['p', 'Every line of this small text has a soft shadow of its own.', ['Every line of this small text has a soft shadow', 'of its own.']],
      ['h1', '7'],
    ],
  },
  {
    style: 'h1{font-size:30px}',
    lines: [
      ['h1', '11 222 3333 1001'],
      ['h1', 'Aaaaah.... ll ---- ____ haha'],
      ['h1', 'ممدد الله ججج ببب ٢٢ ٣٣٣'],
      ['p', 'bookkeeper bookkeeper bookkeeper'],
    ],
  },
  {
    style: 'h1{background:linear-gradient(90deg,#123,#c84);-webkit-background-clip:text;color:transparent;width:max-content}',
    lines: [['h1', title[0]], ['h1', title[1]]],
  },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const body = pages.map(
    (p, k) =>
      `<style>${p.style.replace(/(^|\})(\w)/g, `$1#p${k} $2`)}</style><section id="p${k}">${p.lines
        .map(([tag, text]) => `<${tag} dir="auto">${text}</${tag}>`)
        .join('')}</section>`,
  );
  await page.setContent(
    `<style>${face('A', 'Amiri-Regular.ttf')}${face('C', 'Cairo-Variable.ttf')}
     body{font:16px A;margin:0} h1{font-size:40px;font-weight:400;margin:12px} p{margin:12px}
     section{break-after:page} section:last-child{break-after:auto}</style>${body.join('')}`,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(__dirname, 'shadowed-titles.pdf'), width: '500px', height: '420px', printBackground: true });
  await browser.close();
  fs.writeFileSync(
    path.join(__dirname, 'shadowed-titles.txt'),
    `${pages.map((p) => p.lines.flatMap(([, text, lines]) => lines ?? [text]).join('\n')).join('\n---\n')}\n`,
  );
})();
