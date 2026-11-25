// Draws the social preview pictures (assets/og/og-ar.png, og-en.png) from the
// site's own fonts (ZOOD's brand face Huwiya, Cairo behind it), ZOOD's logo and
// pattern.  node website/tools/make-og.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CHAPTERS } from '../js/story.js';

const { chromium } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const hero = CHAPTERS[0];
// Masks need same-origin images, which file: pages do not get, so the SVGs go in as data URLs.
const svg = (name) =>
  `data:image/svg+xml;base64,${readFileSync(`${ROOT}assets/brand/${name}.svg`).toString('base64')}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
});
for (const lang of ['ar', 'en']) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const title = hero.title[lang].replace(/\[\[(.*?)\]\]/, '<span class="hl">$1</span>');
  const html = `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><style>
    @font-face{font-family:H;font-weight:600;src:url(file://${ROOT}assets/fonts/licensed/huwiya-600.woff2)}
    @font-face{font-family:H;font-weight:700;src:url(file://${ROOT}assets/fonts/licensed/huwiya-700.woff2)}
    @font-face{font-family:H;font-weight:400;src:url(file://${ROOT}assets/fonts/licensed/huwiya-400.woff2)}
    @font-face{font-family:C;font-weight:200 1000;src:url(file://${ROOT}assets/fonts/cairo-arabic.woff2)}
    @font-face{font-family:C;font-weight:200 1000;src:url(file://${ROOT}assets/fonts/cairo-latin.woff2);unicode-range:U+0000-00FF,U+2000-206F}
    body{margin:0;width:1200px;height:630px;background:linear-gradient(170deg,#11294b,#041e42 60%,#021631);color:#f5f1ed;font-family:H,C,sans-serif;position:relative;overflow:hidden}
    .p{position:absolute;inset:0 auto 0 0;width:46%;background:#a7c6ed;opacity:.13;-webkit-mask:url(${svg('pattern')}) 0 0/150px auto repeat}
    [dir=ltr] .p{inset:0 0 0 auto}
    .in{position:absolute;inset:90px 80px;display:flex;flex-direction:column;justify-content:space-between;width:640px}
    [dir=rtl] .in{right:80px;left:auto}
    .b{display:flex;align-items:center;gap:16px;font-size:34px;font-weight:600}
    .m{height:64px;aspect-ratio:417.68/130;background:currentColor;-webkit-mask:url(${svg(`logo-${lang}`)}) center/contain no-repeat}
    .b span+span{padding-inline-start:16px;border-inline-start:2px solid;font-weight:700;letter-spacing:.04em}
    h1{font-size:${lang === 'ar' ? 76 : 80}px;line-height:1.3;margin:0;font-weight:600}
    .hl{background:linear-gradient(transparent 58%,rgb(151 119 86/.6) 58%,rgb(151 119 86/.6) 94%,transparent 94%)}
    p{font-size:28px;color:#b5aea8;margin:18px 0 0}
  </style></head><body><div class="p"></div><div class="in"><div class="b"><span class="m"></span><span>PDF</span></div><div><h1>${title}</h1><p>${hero.lead[lang]}</p></div></div></body></html>`;
  // Loaded from a file so the fonts and masks (file: URLs) are allowed.
  mkdirSync(`${ROOT}tools/samples/out`, { recursive: true });
  writeFileSync(`${ROOT}tools/samples/out/og-${lang}.html`, html);
  await page.goto(`file://${ROOT}tools/samples/out/og-${lang}.html`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${ROOT}assets/og/og-${lang}.png` });
  await page.close();
}
await browser.close();
