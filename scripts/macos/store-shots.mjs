// The Mac App Store pictures: the app's window, run in a browser as on a
// Mac, at 1440x900 points and 2x, then framed at 2880x1800 (a size App Store
// Connect takes for the Mac) with ZOOD's ground, logo and a caption.
// Arabic first, then English. Nothing here reaches a device or Apple.
//   pnpm build:core && pnpm --filter @warraq/web exec vite build
//   node scripts/macos/store-shots.mjs <out-dir> [name…]
// CHROMIUM=<browser path> to use another Chrome; SAMPLES_OUT=<dir> keeps the sample PDFs.
// <out-dir>/raw/<lang>/<name>.png  the window alone
// <out-dir>/<lang>/<name>.png      framed, ready for App Store Connect
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const playwright = await import(pathToFileURL(createRequire(join(root, 'apps/web/package.json')).resolve('@playwright/test')).href);
const { chromium } = playwright.chromium ? playwright : playwright.default;

const [outArg, ...wanted] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/macos/store-shots.mjs <out-dir> [name…]');
  process.exit(2);
}
const outDir = resolve(outArg);
const VIEW = { width: 1440, height: 900 };
const SCALE = 2;
const FRAME = { width: 2880, height: 1800 };

const MESSAGES = {
  en: JSON.parse(readFileSync(join(root, 'packages/ui/src/i18n/en.json'), 'utf8')),
  ar: JSON.parse(readFileSync(join(root, 'packages/ui/src/i18n/ar.json'), 'utf8')),
};
const corpus = (name) => join(root, 'tests/corpus/arabic/generated', name);
const site = join(root, 'website/assets');
const b64 = (p) => readFileSync(p).toString('base64');
const FONT = `@font-face{font-family:V;src:url(data:font/woff2;base64,${b64(join(site, 'fonts/vazirmatn.woff2'))}) format('woff2');font-weight:100 900}`;

/**
 * The sample PDFs, made here in the browser, so that nothing in a picture names
 * the project's old code name (the test corpus does). Each is shown under the
 * name a person would give it. `form` is the test corpus's own form with fields.
 */
const DOCS = {
  invoice: { ar: 'فاتورة مارس.pdf', en: 'Invoice March.pdf' },
  form: { ar: 'طلب خدمة.pdf', en: 'Service request.pdf', file: 'acroform-pdflib-arabic-fields.pdf' },
  report: { ar: 'التقرير السنوي.pdf', en: 'Annual report.pdf' },
  scan: { ar: 'عقد ممسوح.pdf', en: 'Scanned contract.pdf' },
};
const PAGE = `${FONT}@page{size:A4;margin:0}*{margin:0;box-sizing:border-box}body{font-family:V,sans-serif;color:#1d232b}
  .p{width:210mm;height:297mm;padding:24mm 22mm;page-break-after:always;overflow:hidden}
  h1{font-size:22pt;font-weight:800;margin-bottom:8mm}h2{font-size:15pt;font-weight:700;margin:7mm 0 3mm}
  p{font-size:11.5pt;line-height:1.85;text-align:justify;margin-bottom:3.5mm}`;
const INVOICE = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>${PAGE}
  .meta p{margin:0 0 2.5mm;text-align:start}table{width:100%;border-collapse:collapse;margin:9mm 0 7mm;font-size:11pt}
  th,td{border:1px solid #2b3440;padding:3mm 3.5mm;text-align:start}th{background:#eef0f3;font-weight:700}
  td.n{text-align:end;direction:ltr;unicode-bidi:isolate}.sum p{margin:0 0 2.5mm;text-align:start;font-size:11.5pt}
  .sum .t{font-weight:800;font-size:13pt}.thanks{margin-top:12mm;text-align:start}</style></head><body><div class="p">
  <h1>فاتورة ضريبية مبسطة</h1>
  <div class="meta"><p>رقم الفاتورة: INV-2026-0318</p><p>التاريخ: ١٥ مارس ٢٠٢٦</p><p>العميل: مؤسسة الأفق للتجارة</p></div>
  <table><tr><th>الوصف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr>
  <tr><td>تصميم هوية بصرية</td><td class="n">1</td><td class="n">4,500.00</td><td class="n">4,500.00</td></tr>
  <tr><td>طباعة كتيبات تعريفية (Brochures)</td><td class="n">200</td><td class="n">12.50</td><td class="n">2,500.00</td></tr>
  <tr><td>استضافة موقع إلكتروني لمدة سنة</td><td class="n">1</td><td class="n">900.00</td><td class="n">900.00</td></tr></table>
  <div class="sum"><p>الإجمالي قبل الضريبة: 7,900.00 ر.س</p><p>ضريبة القيمة المضافة (15%): 1,185.00 ر.س</p><p class="t">الإجمالي المستحق: 9,085.00 ر.س</p></div>
  <p class="thanks">شكراً لتعاملكم معنا — Thank you for your business</p></div></body></html>`;
const REPORT = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>${PAGE}</style></head><body>
  <div class="p"><h1>التقرير السنوي ٢٠٢٦</h1><h2>كلمة المدير العام</h2>
  <p>يسرّنا أن نضع بين أيديكم التقرير السنوي لعام ٢٠٢٦، وهو عام حافل بالعمل والإنجاز. فقد توسّعت أعمالنا في ثلاث مدن جديدة، وانضم إلى فريقنا أكثر من أربعين موظفاً وموظفة، وارتفع رضا العملاء إلى مستوى لم نبلغه من قبل.</p>
  <p>ونحن نؤمن بأن النمو الحقيقي يبدأ من الداخل: من فريق متمكّن، وأنظمة واضحة، وخدمة يشعر بها العميل في كل تعامل. ولذلك استثمرنا هذا العام في تدريب الفريق وتطوير أدوات العمل اليومية وتبسيط الإجراءات.</p>
  <p>وفي الصفحات التالية نعرض أبرز النتائج المالية والتشغيلية، ثم خطتنا للعام القادم وما نطمح إليه.</p></div>
  <div class="p"><h2>أبرز النتائج</h2>
  <p>بلغت الإيرادات ١٢٫٤ مليون ريال بزيادة قدرها ١٨٪ عن العام السابق، وتحسّن هامش الربح التشغيلي بفضل ضبط التكاليف وتوحيد المشتريات. كما انخفض متوسط وقت إنجاز الطلب من خمسة أيام إلى ثلاثة.</p>
  <p>وأطلقنا خدمة العملاء عبر القنوات الرقمية على مدار الساعة، فأصبح أغلب الطلبات يُنجز دون زيارة الفرع. وحصلنا على شهادة الجودة في إدارة المشاريع بعد تدقيق استمر ستة أشهر.</p>
  <p>أما على صعيد الفريق، فقد أكمل كل موظف ثلاثين ساعة تدريب في المتوسط، وارتفعت نسبة البقاء في العمل إلى ٩٢٪.</p></div>
  <div class="p"><h2>خطة العام القادم</h2>
  <p>نركّز في العام القادم على ثلاثة محاور: التوسّع في المنطقة الشرقية، وتحويل الأعمال الورقية المتبقية إلى أعمال رقمية بالكامل، ورفع جودة الخدمة بقياس رضا العملاء بعد كل طلب.</p>
  <p>ونعمل كذلك على شراكات جديدة مع موردين محليين، بما يدعم المحتوى المحلي ويقصّر مدة التوريد. وسنراجع هذه الخطة كل ثلاثة أشهر ونشارك نتائجها مع الجميع.</p>
  <p>نشكر فريقنا وعملاءنا وشركاءنا على ثقتهم، ونتطلّع إلى عام آخر من العمل المشترك.</p></div></body></html>`;
const CONTRACT = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>${PAGE}
  body{background:#f4f1ea}.p{padding:26mm 24mm}p{font-size:12.5pt}</style></head><body><div class="p">
  <h1>عقد إيجار مكتب تجاري</h1>
  <p>إنه في يوم الأحد الموافق ١٢ يناير ٢٠٢٦ تم الاتفاق بين كل من: الطرف الأول (المؤجر) شركة البناء الحديث للعقار، والطرف الثاني (المستأجر) مؤسسة الأفق للتجارة، على ما يلي:</p>
  <p>البند الأول: يؤجر الطرف الأول للطرف الثاني مكتباً تجارياً في الدور الثالث من مبنى رقم ١٤ بطريق الملك فهد، بمساحة ١٢٠ متراً مربعاً، لاستخدامه مقراً إدارياً.</p>
  <p>البند الثاني: مدة هذا العقد سنة واحدة تبدأ من تاريخ توقيعه، وتتجدّد تلقائياً ما لم يُخطر أحد الطرفين الآخر كتابياً قبل انتهائها بشهرين.</p>
  <p>البند الثالث: الأجرة السنوية ستون ألف ريال، تُدفع على دفعتين متساويتين في بداية كل ستة أشهر.</p>
  <p>البند الرابع: يلتزم المستأجر بالمحافظة على المكتب وإعادته عند انتهاء العقد بالحالة التي استلمه بها.</p>
  <p>وقد حُرّر هذا العقد من نسختين، بيد كل طرف نسخة للعمل بموجبها.</p></div></body></html>`;

/** The sample PDFs, made once: text PDFs printed by the browser, and a scan made of a picture of a page. */
async function makeSamples(browser) {
  const made = { form: readFileSync(corpus(DOCS.form.file)) };
  const page = await browser.newPage();
  for (const [key, html] of [['invoice', INVOICE], ['report', REPORT]]) {
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    made[key] = await page.pdf({ format: 'A4', printBackground: true });
  }
  // The scan: the contract as a picture (150 dpi: an A4 page of 794 by 1123 CSS
  // pixels, taken at 1.5625x), a little crooked and grey, in a PDF with no text.
  const camera = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1.5625 });
  await camera.setContent(CONTRACT);
  await camera.evaluate(() => document.fonts.ready);
  const picture = await camera.screenshot({ type: 'jpeg', quality: 62 });
  await camera.close();
  await page.setContent(`<!doctype html><html><head><style>@page{size:A4;margin:0}*{margin:0}body{width:210mm;height:297mm;background:#d9d6cf;overflow:hidden}
    img{width:100%;height:100%;transform:rotate(-1.1deg) scale(.985);filter:grayscale(.7) contrast(1.08) brightness(.96)}</style></head>
    <body><img src="data:image/jpeg;base64,${picture.toString('base64')}"></body></html>`);
  await page.waitForFunction(() => document.querySelector('img')?.complete);
  made.scan = await page.pdf({ format: 'A4', printBackground: true });
  await page.close();
  return made;
}

/** As in the Mac app: the menus are in the Mac's menu bar, and the tabs leave room for the window's three lights. */
const MAC_WINDOW = `
  .menubar { display: none !important; }
  .shell > .tab-bar:not(.tab-bar-side) { padding-inline-start: var(--traffic-lights); }
  [dir="rtl"] .shell > .tab-bar:not(.tab-bar-side) { padding-inline: var(--space-3) var(--traffic-lights); }
`;

/**
 * The desktop window draws its pages through the native host, which a browser
 * does not have, so the pictures are taken from the same window built for the
 * web (its PDF engine runs in the page) and told it is on a Mac: the keys shown
 * are the Mac ones. The web build's own menu bar is the Mac's menu bar in the
 * app, outside the window, so it is left out of the picture.
 */
const onMac = `Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });`;

/** Each picture: how to reach it, and its caption (two lines, the second in bronze). */
const SHOTS = {
  '01-edit': {
    caption: { ar: ['حرّر نص PDF', 'بالعربية مباشرة'], en: ['Edit PDF text', 'right in Arabic'] },
    async run(s) {
      await s.open('invoice');
      await s.tool('edit');
    },
  },
  '02-sign': {
    caption: { ar: ['عبّئ النماذج', 'ووقّع في ثوانٍ'], en: ['Fill in forms', 'and sign in seconds'] },
    async run(s) {
      await s.open('form');
      await s.tool('fillSign');
    },
  },
  '03-pages': {
    caption: { ar: ['رتّب الصفحات', 'وادمج الملفات'], en: ['Reorder pages,', 'combine files'] },
    async run(s) {
      await s.open('report');
      await s.tool('organize');
      // Two more files put in, so the picture shows combining, and one page picked.
      await s.insert('invoice', 4);
      await s.insert('form', 5);
      await s.insert('scan', 6);
      await s.page.locator('.organize-tile').nth(3).click();
      // The "pages inserted" note goes before the picture is taken.
      await s.page.locator('.toast').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      await s.page.waitForTimeout(800);
    },
  },
  '04-scan': {
    caption: { ar: ['حوّل الممسوح ضوئياً', 'إلى نص عربي'], en: ['Turn scans', 'into Arabic text'] },
    async run(s) {
      await s.open('scan');
      await s.tool('ocr');
    },
  },
  '05-tools': {
    caption: { ar: ['كل الأدوات', 'في نافذة واحدة'], en: ['Every tool', 'in one window'] },
    async run(s) {
      await s.open('invoice');
    },
  },
};

async function serve(dist) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path === '/' ? 'index.html' : path;
    try {
      const body = await readFile(join(dist, file));
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function kit(page, lang) {
  const t = (key) => {
    const value = MESSAGES[lang][key];
    if (value === undefined) throw new Error(`no words for ${key}`);
    return value;
  };
  return {
    page,
    t,
    async open(file) {
      await page.locator('input[type="file"]').first().setInputFiles({ name: DOCS[file][lang], mimeType: 'application/pdf', buffer: samples[file] });
      await page.locator('.toolbar-title-name').waitFor();
      await page.waitForFunction(() => {
        const host = document.querySelector('embedpdf-container')?.shadowRoot;
        return host ? [...host.querySelectorAll('img')].some((img) => img.complete && img.naturalWidth > 0) : false;
      }, null, { timeout: 30_000 });
      await page.waitForTimeout(800);
    },
    /** Organize pages: put a sample PDF's pages in, and wait until the grid shows them. */
    async insert(file, pagesAfter) {
      await page.locator('.pane-end input[type="file"][accept*="pdf"]').first().setInputFiles({ name: DOCS[file][lang], mimeType: 'application/pdf', buffer: samples[file] });
      await page.waitForFunction((n) => document.querySelectorAll('.organize-tile').length === n, pagesAfter, { timeout: 30_000 });
      await page.waitForTimeout(500);
    },
    async tool(tool) {
      const back = page.getByRole('button', { name: t('tool.back') });
      if (await back.isVisible().catch(() => false)) await back.click();
      await page.locator('.pane-end .tool-card', { hasText: t(`tool.${tool}`) }).first().click();
      await page.locator('.toolbar-tool-picker', { hasText: t(`tool.${tool}`) }).waitFor();
      await page.waitForTimeout(900);
    },
  };
}

async function take(browser, base, name, recipe, lang) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, reducedMotion: 'reduce', locale: lang === 'ar' ? 'ar-SA' : 'en-US' });
  await context.addInitScript((l) => {
    if (!localStorage.getItem('warraq.preferences')) localStorage.setItem('warraq.preferences', JSON.stringify({ lang: l }));
    localStorage.setItem('warraq.fontsAsked', '1');
    localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 99 }));
  }, lang);
  await context.addInitScript({ content: onMac });
  const page = await context.newPage();
  try {
    await page.goto(`${base}/`);
    await page.locator('.home').first().waitFor();
    await page.addStyleTag({ content: MAC_WINDOW });
    await page.evaluate(() => document.fonts.ready);
    await recipe.run(kit(page, lang));
    await page.waitForTimeout(600);
    const raw = join(outDir, 'raw', lang, `${name}.png`);
    mkdirSync(dirname(raw), { recursive: true });
    await page.screenshot({ path: raw });
    return raw;
  } finally {
    await context.close();
  }
}

const svg = (f) => readFileSync(join(site, 'brand', f), 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!--[\s\S]*?-->/g, '');

/** The frame: ZOOD's navy ground, the logo, the caption, and the window with a Mac title bar's three lights. */
function framed({ shot, lang, lines }) {
  const rtl = lang === 'ar';
  const { width: w, height: h } = FRAME;
  const winW = 2240;
  const winH = Math.round((winW * VIEW.height) / VIEW.width);
  return `<!doctype html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
  ${FONT}
  *{margin:0;box-sizing:border-box}
  body{width:${w}px;height:${h}px;overflow:hidden;font-family:V,sans-serif;color:#f5f1ed;position:relative;
    background:radial-gradient(120% 90% at 50% 0%,#11294b 0%,#041e42 50%,#021631 100%)}
  .logo{position:absolute;top:70px;inset-inline-start:110px;height:96px;display:flex}
  .logo svg{height:100%;width:auto}
  .logo svg *{fill:#f5f1ed}
  h1{position:absolute;top:58px;inset-inline-end:110px;text-align:end;font-weight:800;font-size:92px;line-height:1.12;letter-spacing:${rtl ? 0 : -1.5}px}
  h1 span{display:block}
  h1 span+span{color:#c8a47e}
  .win{position:absolute;left:50%;transform:translateX(-50%);bottom:-60px;width:${winW}px;height:${winH + 60}px;
    border-radius:28px 28px 0 0;overflow:hidden;background:#0b0f17;
    box-shadow:0 50px 140px rgba(0,0,0,.55),0 0 0 2px rgba(200,164,126,.45)}
  .win img{display:block;width:${winW}px;height:${winH}px}
  .lights{position:absolute;top:22px;left:24px;display:flex;gap:16px;direction:ltr}
  .lights i{width:24px;height:24px;border-radius:50%;display:block}
  </style></head><body>
  <div class="logo">${svg(rtl ? 'logo-ar.svg' : 'logo-en.svg')}</div>
  <h1>${lines.map((l) => `<span>${l}</span>`).join('')}</h1>
  <div class="win"><img src="data:image/png;base64,${b64(shot)}">
  <div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div></div>
  </body></html>`;
}

const names = Object.keys(SHOTS).filter((name) => wanted.length === 0 || wanted.includes(name));
const launch = () => chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const server = await serve(join(root, 'apps/web/dist'));
let samples;
{
  const browser = await launch();
  try {
    samples = await makeSamples(browser);
  } finally {
    await browser.close();
  }
}
if (process.env.SAMPLES_OUT) {
  mkdirSync(process.env.SAMPLES_OUT, { recursive: true });
  for (const [key, bytes] of Object.entries(samples)) writeFileSync(join(process.env.SAMPLES_OUT, `${key}.pdf`), bytes);
}
let failed = 0;
for (const lang of ['ar', 'en']) {
  for (const name of names) {
    // A browser of its own for each picture: on an 8 GB Mac one browser for
    // all ten closed itself after about six.
    const browser = await launch();
    try {
      const raw = await take(browser, server.base, name, SHOTS[name], lang);
      const page = await browser.newPage({ viewport: FRAME, deviceScaleFactor: 1 });
      await page.setContent(framed({ shot: raw, lang, lines: SHOTS[name].caption[lang] }));
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(200);
      const out = join(outDir, lang, `${name}.png`);
      mkdirSync(dirname(out), { recursive: true });
      await page.screenshot({ path: out });
      console.log(`${lang}/${name}`);
    } catch (error) {
      failed += 1;
      console.error(`${lang}/${name}: ${String(error.message).split('\n')[0]}`);
    } finally {
      await browser.close();
    }
  }
}
server.close();
if (failed) {
  console.error(`${failed} pictures failed`);
  process.exit(1);
}
