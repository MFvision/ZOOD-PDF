// The documents in the App Store's iPhone and iPad pictures, printed by the
// browser: ordinary papers with made-up people and companies. The test
// corpus was used until 2026-12-31, and its pages name the project's old
// code name, which the 0.2.0 pictures then showed in the store.
// The English pictures show English papers (store-*-en), all but the guide and
// the poem: those two are there to show Arabic.
//   node scripts/ios/store-samples.mjs      writes tests/fixtures/store/*.pdf
//   node scripts/ios/store-samples.mjs -en  only the papers whose name ends so
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(`${execSync('npm root -g').toString().trim()}/playwright`)); }

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'tests/fixtures/store');
const face = (name, file, weight = '400') => `@font-face{font-family:${name};font-weight:${weight};src:url(data:font/ttf;base64,${readFileSync(join(root, 'tests/fonts', file)).toString('base64')})}`;
const FACES = {
  Vazirmatn: face('Vazirmatn', 'Vazirmatn-Variable.ttf', '100 900'),
  Naskh: face('Naskh', 'NotoNaskhArabic-Variable.ttf', '400 700'),
  Cairo: face('Cairo', 'Cairo-Variable.ttf', '200 1000'),
  Amiri: face('Amiri', 'Amiri-Regular.ttf') + face('Amiri', 'Amiri-Bold.ttf', '700'),
};

const page = (font, title, css, body, lang = 'ar') => `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${title}</title><style>${FACES[font]}
  @page{size:A4;margin:0}*{margin:0;box-sizing:border-box}
  body{font-family:${font},sans-serif;color:#1c2733;font-size:13pt;line-height:1.95;-webkit-print-color-adjust:exact}
  section{width:210mm;height:297mm;padding:24mm 22mm;overflow:hidden;page-break-after:always;position:relative}
  section:last-child{page-break-after:auto}h1{font-size:25pt;line-height:1.5;color:#0b2b52}h2{font-size:17pt;margin:8mm 0 3mm;color:#0b2b52}
  p{margin-bottom:4.5mm}table{width:100%;border-collapse:collapse;margin:8mm 0}th,td{padding:3.6mm 4mm;text-align:start;border-bottom:1px solid #cfd6de}
  th{background:#0b2b52;color:#fff;font-weight:700}.n{text-align:end;direction:ltr;unicode-bidi:isolate}
  footer{position:absolute;bottom:12mm;inset-inline:22mm;color:#7b8794;font-size:10pt;border-top:1px solid #dfe4ea;padding-top:3mm}${css}</style></head><body>${body}</body></html>`;

const goods = (rows, heads = ['الوصف', 'الكمية', 'السعر', 'الإجمالي']) => `<table><tr>${heads.map((h, k) => `<th${k && heads[0] === 'Item' ? ' class="n"' : ''}>${h}</th>`).join('')}</tr>${rows
  .map((r) => `<tr><td>${r[0]}</td>${r.slice(1).map((v) => `<td class="n">${v}</td>`).join('')}</tr>`).join('')}</table>`;
const TOTAL = '.sum{margin-inline-start:auto;width:88mm}.sum p{display:flex;justify-content:space-between;margin-bottom:2mm}.sum .due{font-weight:800;color:#0b2b52;border-top:2px solid #ae8b66;padding-top:3mm;font-size:15pt}';

const HEADS = ['Item', 'Qty', 'Price', 'Total'];
const REPORT = `body{font-size:15.5pt}h1{font-size:31pt}h2{font-size:21pt}.cards{display:flex;gap:5mm;margin:9mm 0}.cards div{flex:1;background:#f5f1ed;border-radius:4mm;padding:5mm;color:#5a6672;font-size:11pt}.cards b{display:block;font-size:21pt;color:#0b2b52;line-height:1.5}
      .bars{display:flex;align-items:flex-end;gap:7mm;height:62mm;margin:8mm 0 3mm;border-bottom:1px solid #cfd6de}.bars i{flex:1;background:#0b2b52;border-radius:2mm 2mm 0 0}.bars i:nth-child(3n){background:#ae8b66}`;
const BARS = `<div class="bars">${[42, 50, 58, 55, 68, 76, 80, 88, 96].map((h) => `<i style="height:${h}%"></i>`).join('')}</div>`;
const INVOICE = `${TOTAL}.top{display:flex;justify-content:space-between;border-bottom:3px solid #ae8b66;padding-bottom:6mm;margin-bottom:7mm}.top p{margin:0;color:#5a6672}`;
const LEAVE = '.f{display:flex;gap:6mm;margin-bottom:6mm}.f div{flex:1;font-size:11pt;color:#5a6672}.f span{display:block;height:12mm;border:1.4px solid #9fabb8;border-radius:2.5mm;margin-top:1.5mm;background:#f8fafc}.k{display:flex;gap:10mm;margin:3mm 0 8mm}.k i{display:inline-block;width:5mm;height:5mm;border:1.4px solid #0b2b52;border-radius:1mm;vertical-align:-1mm;margin-inline-end:2mm}';

const DOCS = {
  'store-guide': page('Naskh', 'دليل الموظف الجديد', 'body{font-size:18pt}section{text-align:justify;padding:20mm}h1{font-size:33pt}h2{font-size:23pt}h1,h2{text-align:start}', `
    <section><h1>دليل الموظف الجديد</h1><h2>الفصل الأول: أهلًا بك بيننا</h2>
      <p>يسعدنا انضمامك إلى الفريق. أعددنا هذا الدليل ليجيب عن أكثر ما يسأل عنه الزملاء في أسابيعهم الأولى: مواعيد العمل، والإجازات، ومَن تسأل حين تحتاج إلى المساعدة.</p>
      <p>يبدأ الدوام في الثامنة صباحًا وينتهي في الرابعة عصرًا من الأحد إلى الخميس. ولك أن تتفق مع مديرك على ساعات مرنة إذا كانت طبيعة عملك تسمح بذلك.</p>
      <p>في يومك الأول يستقبلك زميل من قسمك، فيعرّفك بالمكان وبفريقك، ويساعدك في تجهيز مكتبك وحساباتك. لا تتردد في السؤال؛ فكلنا كنا جددًا يومًا ما.</p>
      <footer>دليل الموظف الجديد · ١</footer></section>
    <section><h2>الفصل الثاني: الإجازات</h2>
      <p>لك ثلاثون يومًا من الإجازة السنوية مدفوعة الأجر. قدّم طلبك قبل موعدها بأسبوعين على الأقل، ليتمكن فريقك من ترتيب العمل في غيابك.</p>
      <p>وإذا مرضت فأخبر مديرك في بداية اليوم، وأرسل التقرير الطبي خلال ثلاثة أيام. صحتك أولًا، والعمل ينتظر.</p>
      <h2>الفصل الثالث: التدريب</h2>
      <p>نخصص لكل موظف أربعين ساعة تدريب في السنة، يختار منها ما يناسب عمله وطموحه. تجد قائمة الدورات في بداية كل ربع من السنة.</p>
      <footer>دليل الموظف الجديد · ٢</footer></section>
    <section><h2>الفصل الرابع: السلامة</h2>
      <p>تعرّف على أقرب مخرج للطوارئ من مكتبك، وعلى مكان طفاية الحريق وحقيبة الإسعاف. نجري تجربة إخلاء مرتين في السنة، ونتوقع مشاركة الجميع.</p>
      <h2>الفصل الخامس: تواصل معنا</h2>
      <p>قسم الموارد البشرية في الدور الثاني، وبابه مفتوح طوال ساعات الدوام. ويمكنك أن ترسل سؤالك أو اقتراحك في أي وقت، وسنرد عليك خلال يوم عمل واحد.</p>
      <footer>دليل الموظف الجديد · ٣</footer></section>`),
  'store-report': page('Vazirmatn', 'تقرير الربع الثالث', REPORT, `
    <section><h1>تقرير الربع الثالث</h1><p>يوليو إلى سبتمبر ٢٠٢٦</p>
      <div class="cards"><div><b>١٨٪</b>نمو المبيعات</div><div><b>٩٤٪</b>رضا العملاء</div><div><b>٣</b>فروع جديدة</div></div>
      <h2>ملخص</h2><p>كان هذا الربع الأفضل منذ بداية العام. ارتفعت المبيعات في كل الفروع، وانخفض متوسط وقت التسليم من خمسة أيام إلى ثلاثة، ووصل رضا العملاء إلى أعلى مستوى له.</p>
      <p>وافتتحنا ثلاثة فروع في الدمام وأبها وتبوك، وانضم إلى الفريق أربعة وعشرون زميلًا وزميلة.</p><footer>تقرير الربع الثالث · ١</footer></section>
    <section><h2>المبيعات شهرًا بشهر</h2>${BARS}
      <p>استمر النمو للشهر السادس على التوالي، وجاء أكثر من نصفه من العملاء الحاليين الذين عادوا للشراء مرة أخرى.</p>
      <h2>ما الذي تحسّن</h2><p>وحّدنا المشتريات بين الفروع، فانخفضت التكلفة بنسبة سبعة في المئة، وأصبح تتبع الطلب متاحًا للعميل في كل مرحلة.</p><footer>تقرير الربع الثالث · ٢</footer></section>
    <section><h2>الربع القادم</h2><p>نركز على ثلاثة أهداف: تجهيز المستودع الجديد قبل موسم نهاية العام، وتدريب فرق الفروع الجديدة، وتقليل وقت الرد على العملاء إلى أقل من ساعة.</p>
      <p>نشكر كل من ساهم في هذه النتائج، ونتطلع إلى ربع أفضل.</p><footer>تقرير الربع الثالث · ٣</footer></section>`),
  'store-invoice': page('Vazirmatn', 'فاتورة أكتوبر', INVOICE, `
    <section><div class="top"><div><h1>فاتورة</h1><p>Invoice</p></div><div><p>رقم الفاتورة: <span class="n">2026-1042</span></p><p>التاريخ: ١٨ أكتوبر ٢٠٢٦</p></div></div>
      <p>إلى: مؤسسة الأفق للتجارة<br>من: استوديو النخلة للتصميم</p>
      ${goods([['تصميم هوية بصرية', '1', '4,500.00', '4,500.00'], ['طباعة كتيبات (Brochures)', '200', '12.50', '2,500.00'], ['تصوير المنتجات', '2', '800.00', '1,600.00']])}
      <div class="sum"><p><span>المجموع</span><span class="n">8,600.00</span></p><p><span>الضريبة (١٥٪)</span><span class="n">1,290.00</span></p><p class="due"><span>المستحق</span><span class="n">SAR 9,890.00</span></p></div>
      <footer>شكرًا لتعاملكم معنا · Thank you for your business</footer></section>`),
  'store-quote': page('Cairo', 'عرض سعر', TOTAL, `
    <section><h1>عرض سعر</h1><p>أثاث مكتبي لاثني عشر موظفًا، شامل التوصيل والتركيب.</p>
      ${goods([['مكتب خشبي', '12', '950.00', '11,400.00'], ['كرسي مريح للظهر', '12', '620.00', '7,440.00'], ['طاولة اجتماعات', '1', '3,200.00', '3,200.00'], ['خزانة ملفات', '4', '480.00', '1,920.00']])}
      <div class="sum"><p class="due"><span>الإجمالي</span><span class="n">SAR 23,960.00</span></p></div><p>العرض سارٍ لمدة ثلاثين يومًا، والتسليم خلال أسبوعين من الموافقة.</p></section>`),
  'store-leave': page('Vazirmatn', 'نموذج طلب إجازة', LEAVE, `
    <section><h1>نموذج طلب إجازة</h1><p>يُسلَّم إلى قسم الموارد البشرية قبل أسبوعين من موعد الإجازة.</p>
      <div class="f"><div>الاسم الكامل<span></span></div><div>الرقم الوظيفي<span></span></div></div><div class="f"><div>القسم<span></span></div><div>المدير المباشر<span></span></div></div>
      <h2>نوع الإجازة</h2><div class="k"><p><i></i>سنوية</p><p><i></i>مرضية</p><p><i></i>بدون أجر</p></div>
      <div class="f"><div>من تاريخ<span></span></div><div>إلى تاريخ<span></span></div></div><div class="f"><div>التوقيع<span style="height:26mm"></span></div><div>موافقة المدير<span style="height:26mm"></span></div></div></section>`),
  // Al-Mutanabbi (died 965).
  'store-poem': page('Amiri', 'على قدر أهل العزم', 'section{background:#fbf7ef;text-align:center;padding-top:40mm}h1{margin-bottom:14mm}p{font-size:20pt;line-height:2.1;margin-bottom:7mm}.by{font-size:14pt;color:#8a6d4a;margin-top:14mm}', `
    <section><h1>على قدر أهل العزم</h1><p>عَلى قَدرِ أَهلِ العَزمِ تَأتي العَزائِمُ<br>وَتَأتي عَلى قَدرِ الكِرامِ المَكارِمُ</p><p>وَتَعظُمُ في عَينِ الصَغيرِ صِغارُها<br>وَتَصغُرُ في عَينِ العَظيمِ العَظائِمُ</p><p class="by">أبو الطيب المتنبي</p></section>`),
  'store-report-en': page('Vazirmatn', 'Q3 report', REPORT, `
    <section><h1>Third quarter report</h1><p>July to September 2026</p>
      <div class="cards"><div><b>18%</b>Sales growth</div><div><b>94%</b>Happy customers</div><div><b>3</b>New branches</div></div>
      <h2>Summary</h2><p>This was the best quarter of the year so far. Sales grew in every branch, the average delivery time fell from five days to three, and customer satisfaction reached its highest level yet.</p>
      <p>We opened three branches, in Dammam, Abha and Tabuk, and twenty-four new colleagues joined the team.</p><footer>Third quarter report · 1</footer></section>
    <section><h2>Sales month by month</h2>${BARS}
      <p>Sales grew for the sixth month in a row. More than half of the growth came from customers who returned to buy again.</p>
      <h2>What got better</h2><p>The branches now buy together, which cut costs by seven percent, and customers can follow their order at every step.</p><footer>Third quarter report · 2</footer></section>
    <section><h2>Next quarter</h2><p>We have three goals: to have the new warehouse ready before the busy season, to train the teams of the new branches, and to answer every customer in less than an hour.</p>
      <p>Thank you to everyone who made these results possible.</p><footer>Third quarter report · 3</footer></section>`, 'en'),
  'store-invoice-en': page('Vazirmatn', 'October invoice', INVOICE, `
    <section><div class="top"><div><h1>Invoice</h1><p>فاتورة</p></div><div><p>Invoice number: 2026-1042</p><p>Date: 18 October 2026</p></div></div>
      <p>To: Horizon Trading<br>From: Palm Design Studio</p>
      ${goods([['Brand identity design', '1', '4,500.00', '4,500.00'], ['Printed brochures', '200', '12.50', '2,500.00'], ['Product photography', '2', '800.00', '1,600.00']], HEADS)}
      <div class="sum"><p><span>Subtotal</span><span class="n">8,600.00</span></p><p><span>VAT (15%)</span><span class="n">1,290.00</span></p><p class="due"><span>Amount due</span><span class="n">SAR 9,890.00</span></p></div>
      <footer>Thank you for your business · شكرًا لتعاملكم معنا</footer></section>`, 'en'),
  'store-quote-en': page('Cairo', 'Price quote', TOTAL, `
    <section><h1>Price quote</h1><p>Office furniture for twelve people, delivered and installed.</p>
      ${goods([['Wooden desk', '12', '950.00', '11,400.00'], ['Ergonomic chair', '12', '620.00', '7,440.00'], ['Meeting table', '1', '3,200.00', '3,200.00'], ['Filing cabinet', '4', '480.00', '1,920.00']], HEADS)}
      <div class="sum"><p class="due"><span>Total</span><span class="n">SAR 23,960.00</span></p></div><p>This quote is valid for thirty days. Delivery is within two weeks of approval.</p></section>`, 'en'),
  'store-leave-en': page('Vazirmatn', 'Leave request form', LEAVE, `
    <section><h1>Leave request form</h1><p>Please hand this to Human Resources two weeks before your leave.</p>
      <div class="f"><div>Full name<span></span></div><div>Employee number<span></span></div></div><div class="f"><div>Department<span></span></div><div>Line manager<span></span></div></div>
      <h2>Type of leave</h2><div class="k"><p><i></i>Annual</p><p><i></i>Sick</p><p><i></i>Unpaid</p></div>
      <div class="f"><div>From<span></span></div><div>To<span></span></div></div><div class="f"><div>Signature<span style="height:26mm"></span></div><div>Manager's approval<span style="height:26mm"></span></div></div></section>`, 'en'),
};

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const tab = await browser.newPage();
const only = process.argv[2] ?? '';
for (const [name, html] of Object.entries(DOCS).filter(([name]) => name.endsWith(only))) {
  await tab.setContent(html);
  await tab.evaluate(() => document.fonts.ready);
  const bytes = await tab.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
  writeFileSync(join(out, `${name}.pdf`), bytes);
  console.log(name, bytes.length);
}
await browser.close();
