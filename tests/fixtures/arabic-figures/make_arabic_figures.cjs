// Writes arabic-figures.pdf (three fonts), alone.pdf (each line on a page of
// its own) and arabic-figures.json: lines with Arabic figures, as Chrome sets
// them in texts of each direction.
//
//   NODE_PATH=$(npm root -g) node make_arabic_figures.cjs
//
// from-word.pdf is a table made in Word's format and printed by LibreOffice.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const fonts = path.join(__dirname, '../../../packages/ui/public/fonts/');
const face = (name, file) => `@font-face{font-family:${name};src:url(data:font/ttf;base64,${fs.readFileSync(fonts + file).toString('base64')})}`;
const lines = [
  ['rtl', 'الهاتف ٠١١-٢٢٢-٣٣٤٤'], ['rtl', 'الهاتف ٠١١-٢٢٢-٣٣٤٤ أو الجوال'], ['rtl', '٠٥٥ ٥٥٥ ١٢٣٤'], ['ltr', '٠٥٥ ٥٥٥ ١٢٣٤'], ['auto', '٠٥٥ ٥٥٥ ١٢٣٤'],
  ['rtl', 'جوال ٠٥٥ ٥٥٥ ١٢٣٤'], ['rtl', '٠٥٥ ٥٥٥ ١٢٣٤ جوال'], ['ltr', 'Mobile ٠٥٥ ٥٥٥ ١٢٣٤'], ['ltr', 'Call ٠١١-٢٢٢-٣٣٤٤ today'], ['rtl', '٠١١-٢٢٢-٣٣٤٤'], ['ltr', '٠١١-٢٢٢-٣٣٤٤'],
  ['rtl', 'من ٨-١٠ صباحاً'], ['rtl', 'التاريخ ١٢/٣/٢٠٢٧'], ['rtl', '١٢/٣/٢٠٢٧'], ['ltr', '١٢/٣/٢٠٢٧'], ['rtl', 'الساعة ٩:٣٠ مساءً'], ['rtl', 'من ٠٩:٠٠ - ١٧:٠٠'], ['rtl', '٠٩:٠٠ - ١٧:٠٠'],
  ['rtl', 'المبلغ ١٬٢٣٤٫٥٠ ريال'], ['rtl', 'المبلغ ١,٢٣٤.٥٠ ريال'], ['rtl', 'بنسبة ٥٠٪ فقط'], ['rtl', 'العام ٢٠٢٦-٢٠٢٧'], ['rtl', 'العام ٢٠٢٦/٢٠٢٧'], ['rtl', 'المادة (٥) والمادة (١٢)'],
  ['rtl', 'الرمز البريدي ١١٥٦٤-٣٣٢٢'], ['rtl', 'العمر ٢٥ - ٣٥ سنة'], ['rtl', '٣ + ٤ = ٧'], ['rtl', 'حساب رقم ٦٠٨-٠١٠١-٦٧٥١٩'], ['ltr', 'From ٨-١٠ am'], ['rtl', '١- البند الأول'], ['rtl', '٥٠٪'], ['ltr', '٥٠٪'],
  ['rtl', 'الهاتف 011-222-3344'], ['rtl', 'العام 2026-2027'], ['rtl', 'من 8-10 صباحاً'], ['rtl', 'السعر ٢٠$'], ['rtl', '٠٥٥٥٥٥١٢٣٤'], ['rtl', 'جوال: ٠٥٥٥٥٥١٢٣٤، هاتف: ٠١١٢٢٢٣٣٤٤'],
];
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const fams = ['Cairo', 'Amiri', 'Naskh'];
  const style = `${face('Cairo', 'Cairo-Variable.ttf')}${face('Amiri', 'Amiri-Regular.ttf')}${face('Naskh', 'NotoNaskhArabic-Variable.ttf')}@page{size:A4;margin:10mm}body{margin:0;font-size:11px}section{break-after:page}p{margin:3px 0}`;
  await p.setContent(`<style>${style}</style>${fams.map((f) => `<section style="font-family:${f}">${lines.map(([d, t]) => `<p dir="${d}">${t}</p>`).join('')}</section>`).join('')}`);
  await p.evaluate(() => document.fonts.ready);
  await p.pdf({ path: path.join(__dirname, 'arabic-figures.pdf'), preferCSSPageSize: true });
  // Each line alone on its page too: with nothing round it that says anything.
  await p.setContent(`<style>${style}</style>${lines.map(([d, t]) => `<section style="font-family:Cairo"><p dir="${d}">${t}</p></section>`).join('')}`);
  await p.evaluate(() => document.fonts.ready);
  await p.pdf({ path: path.join(__dirname, 'alone.pdf'), preferCSSPageSize: true });
  fs.writeFileSync(path.join(__dirname, 'arabic-figures.json'), JSON.stringify(lines));
  await b.close();
})();
