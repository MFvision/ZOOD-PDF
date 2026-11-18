// The Mac App Store pictures: the app's window, run in a browser as on a
// Mac, at 1440x900 points and 2x, then framed at 2880x1800 (a size App Store
// Connect takes for the Mac) with ZOOD's ground, logo and a caption.
// Arabic first, then English. Nothing here reaches a device or Apple.
//   pnpm build:core && pnpm --filter @warraq/web exec vite build
//   node scripts/macos/store-shots.mjs <out-dir> [name…]
// <out-dir>/raw/<lang>/<name>.png  the window alone
// <out-dir>/<lang>/<name>.png      framed, ready for App Store Connect
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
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
/** The sample PDFs, under the names a person would give them. */
const DOCS = {
  'chrome-cairo-mixed-invoice.pdf': { ar: 'فاتورة مارس.pdf', en: 'Invoice March.pdf' },
  'acroform-pdflib-arabic-fields.pdf': { ar: 'طلب خدمة.pdf', en: 'Service request.pdf' },
  'chrome-notonaskh-justified-3pages.pdf': { ar: 'التقرير السنوي.pdf', en: 'Annual report.pdf' },
  'scan-notonaskh-300dpi-skewed-jpeg.pdf': { ar: 'عقد ممسوح.pdf', en: 'Scanned contract.pdf' },
};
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
      await s.open('chrome-cairo-mixed-invoice.pdf');
      await s.tool('edit');
    },
  },
  '02-sign': {
    caption: { ar: ['عبّئ النماذج', 'ووقّع في ثوانٍ'], en: ['Fill in forms', 'and sign in seconds'] },
    async run(s) {
      await s.open('acroform-pdflib-arabic-fields.pdf');
      await s.tool('fillSign');
    },
  },
  '03-pages': {
    caption: { ar: ['رتّب الصفحات', 'وادمج الملفات'], en: ['Reorder pages,', 'combine files'] },
    async run(s) {
      await s.open('chrome-notonaskh-justified-3pages.pdf');
      await s.tool('organize');
      // Two more files put in, so the picture shows combining, and one page picked.
      await s.insert('chrome-cairo-mixed-invoice.pdf', 4);
      await s.insert('acroform-pdflib-arabic-fields.pdf', 5);
      await s.insert('scan-notonaskh-300dpi-skewed-jpeg.pdf', 7);
      await s.page.locator('.organize-tile').nth(3).click();
      // The "pages inserted" note goes before the picture is taken.
      await s.page.locator('.toast').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      await s.page.waitForTimeout(800);
    },
  },
  '04-scan': {
    caption: { ar: ['حوّل الممسوح ضوئياً', 'إلى نص عربي'], en: ['Turn scans', 'into Arabic text'] },
    async run(s) {
      await s.open('scan-notonaskh-300dpi-skewed-jpeg.pdf');
      await s.tool('ocr');
    },
  },
  '05-tools': {
    caption: { ar: ['كل الأدوات', 'في نافذة واحدة'], en: ['Every tool', 'in one window'] },
    async run(s) {
      await s.open('chrome-cairo-mixed-invoice.pdf');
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
      const name = DOCS[file]?.[lang] ?? file;
      await page.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: readFileSync(corpus(file)) });
      await page.locator('.toolbar-title-name').waitFor();
      await page.waitForFunction(() => {
        const host = document.querySelector('embedpdf-container')?.shadowRoot;
        return host ? [...host.querySelectorAll('img')].some((img) => img.complete && img.naturalWidth > 0) : false;
      }, null, { timeout: 30_000 });
      await page.waitForTimeout(800);
    },
    /** Organize pages: put a sample PDF's pages in, and wait until the grid shows them. */
    async insert(file, pagesAfter) {
      const name = DOCS[file]?.[lang] ?? file;
      await page.locator('.pane-end input[type="file"][accept*="pdf"]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: readFileSync(corpus(file)) });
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

const site = join(root, 'website/assets');
const b64 = (p) => readFileSync(p).toString('base64');
const svg = (f) => readFileSync(join(site, 'brand', f), 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!--[\s\S]*?-->/g, '');

/** The frame: ZOOD's navy ground, the logo, the caption, and the window with a Mac title bar's three lights. */
function framed({ shot, lang, lines }) {
  const rtl = lang === 'ar';
  const { width: w, height: h } = FRAME;
  const winW = 2240;
  const winH = Math.round((winW * VIEW.height) / VIEW.width);
  return `<!doctype html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
  @font-face{font-family:V;src:url(data:font/woff2;base64,${b64(join(site, 'fonts/vazirmatn.woff2'))}) format('woff2');font-weight:100 900}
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
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const server = await serve(join(root, 'apps/web/dist'));
let failed = 0;
for (const lang of ['ar', 'en']) {
  for (const name of names) {
    try {
      const raw = await take(browser, server.base, name, SHOTS[name], lang);
      const page = await browser.newPage({ viewport: FRAME, deviceScaleFactor: 1 });
      await page.setContent(framed({ shot: raw, lang, lines: SHOTS[name].caption[lang] }));
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(200);
      const out = join(outDir, lang, `${name}.png`);
      mkdirSync(dirname(out), { recursive: true });
      await page.screenshot({ path: out });
      await page.close();
      console.log(`${lang}/${name}`);
    } catch (error) {
      failed += 1;
      console.error(`${lang}/${name}: ${String(error.message).split('\n')[0]}`);
    }
  }
}
await browser.close();
server.close();
if (failed) {
  console.error(`${failed} pictures failed`);
  process.exit(1);
}
