// Frames the raw App Store screenshots (from the "App Store screenshots"
// workflow) with ZOOD's ground, logo and a caption, at the exact sizes App
// Store Connect takes: iPhone 6.9" 1320x2868, iPad 13" 2064x2752.
//   node scripts/ios/store-frames/frame.mjs <shots-dir> <out-dir>
//   node scripts/ios/store-frames/frame.mjs --log <job.log> <out-dir>   the pictures out of the job's log
// <shots-dir>/<device>/<lang>/<name>.png  ->  <out-dir>/<device>/<lang>/<place>-<name>.png
// The place is the picture's place in the store (order.json). What the store
// does not show is not framed; a picture that is missing stops the script.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright')); }
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../../../website/assets');
const args = process.argv.slice(2);
const fromLog = args[0] === '--log' ? args[1] : undefined;
const outDir = fromLog ? args[2] : args[1];
const shotsDir = fromLog ? picturesOf(fromLog) : args[0];
const captions = JSON.parse(fs.readFileSync(path.join(here, 'captions.json'), 'utf8'));
const order = JSON.parse(fs.readFileSync(path.join(here, 'order.json'), 'utf8'));

/** The pictures the workflow wrote into its log, unpacked into a folder of their own. */
function picturesOf(log) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'store-shots-'));
  let open;
  // GitHub puts the time before every line.
  for (const line of fs.readFileSync(log, 'utf8').split('\n').map((l) => l.replace(/^\S+Z /, '').trimEnd())) {
    const begin = /^STORE-PICTURES-BEGIN (\S+) ([0-9a-f]{64})$/.exec(line);
    if (begin) open = { name: begin[1], sum: begin[2], lines: [] };
    else if (open && line === `STORE-PICTURES-END ${open.name}`) {
      const bytes = Buffer.from(open.lines.join(''), 'base64');
      if (createHash('sha256').update(bytes).digest('hex') !== open.sum) throw new Error(`${open.name}: the log lost a part of it`);
      execFileSync('tar', ['xf', '-', '-C', folder], { input: bytes });
      open = undefined;
    } else open?.lines.push(line);
  }
  if (open) throw new Error(`${open.name}: the log ends in the middle of it`);
  return folder;
}
const b64 = (p) => fs.readFileSync(p).toString('base64');
const font = b64(path.join(site, 'fonts/vazirmatn.woff2'));
const svg = (f) => fs.readFileSync(path.join(site, 'brand', f), 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!--[\s\S]*?-->/g, '');
const logo = { ar: svg('logo-ar.svg'), en: svg('logo-en.svg') };

function html({ w, h, pad, shot, lang, lines, dark }) {
  const rtl = lang === 'ar';
  const shotW = pad ? Math.round(w * 0.84) : Math.round(w * 0.80);
  return `<!doctype html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
  @font-face{font-family:V;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:100 900}
  *{margin:0;box-sizing:border-box}
  body{width:${w}px;height:${h}px;overflow:hidden;font-family:V,sans-serif;
    background:${dark ? 'radial-gradient(120% 80% at 50% 0%,#11294b 0%,#041e42 45%,#021631 100%)' : 'radial-gradient(120% 80% at 50% 0%,#ffffff 0%,#f5f1ed 55%,#e9e2d8 100%)'};
    color:${dark ? '#f5f1ed' : '#041e42'};position:relative}
  .logo{position:absolute;top:${pad ? 100 : 140}px;left:0;right:0;display:flex;justify-content:center;height:${pad ? 110 : 130}px}
  .logo svg{height:100%;width:auto}
  .logo svg *{fill:${dark ? '#f5f1ed' : '#041e42'}}
  h1{position:absolute;top:${pad ? 250 : 320}px;left:80px;right:80px;text-align:center;font-weight:800;
    font-size:${pad ? 112 : 118}px;line-height:1.18;letter-spacing:${rtl ? 0 : -2}px}
  h1 span{display:block}
  h1 span+span{color:#ae8b66}
  .dev{position:absolute;left:50%;transform:translateX(-50%);top:${pad ? 580 : 690}px;width:${shotW}px;
    border-radius:${pad ? 54 : 96}px;padding:${pad ? 22 : 26}px;background:#0b0f17;
    box-shadow:0 60px 120px rgba(4,30,66,.35),0 0 0 3px ${dark ? 'rgba(174,139,102,.55)' : 'rgba(4,30,66,.12)'}}
  .dev img{display:block;width:100%;border-radius:${pad ? 34 : 72}px}
  </style></head><body>
  <div class="logo">${logo[lang]}</div>
  <h1>${lines.map((l) => `<span>${l}</span>`).join('')}</h1>
  <div class="dev"><img src="data:image/png;base64,${b64(shot)}"></div>
  </body></html>`;
}

const browser = await chromium.launch();
const jobs = fs.readdirSync(shotsDir).map((device) => ({ device, from: device }));
if (jobs.length === 0) throw new Error('no pictures in there');
// The iPhone Duo's inner screen shows the iPad layout (regular width), so its
// pictures are the iPad's, framed at the Duo's size.
const ipad = jobs.find(({ device }) => /ipad/i.test(device));
if (ipad && !jobs.some(({ device }) => /duo/i.test(device))) jobs.push({ device: 'iPhone-Duo', from: ipad.device });
const missing = [];
for (const { device, from } of jobs) {
  const duo = /duo/i.test(device);
  const pad = duo || /ipad/i.test(device);
  const [w, h] = duo ? [2007, 2853] : pad ? [2064, 2752] : [1320, 2868];
  for (const lang of ['ar', 'en']) {
    for (const [index, name] of order[pad ? 'iPad' : 'iPhone'].entries()) {
      const shot = path.join(shotsDir, from, lang, `${name}.png`);
      if (!fs.existsSync(shot)) { missing.push(`${from}/${lang}/${name}`); continue; }
      const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      await page.setContent(html({ w, h, pad, shot, lang, lines: captions[name][lang], dark: name.includes('dark') }));
      await page.evaluate(() => document.fonts.ready);
      // A caption that is too long ran under the device in November.
      const [caption, top] = await page.evaluate(() => [document.querySelector('h1').getBoundingClientRect().bottom, document.querySelector('.dev').getBoundingClientRect().top]);
      if (caption > top) throw new Error(`${device}/${lang}/${name}: the caption runs under the picture`);
      const out = path.join(outDir, device, lang);
      fs.mkdirSync(out, { recursive: true });
      await page.screenshot({ path: path.join(out, `${String(index + 1).padStart(2, '0')}-${name.slice(3)}.png`) });
      await page.close();
      console.log('framed', device, lang, name);
    }
  }
}
await browser.close();
if (missing.length > 0) throw new Error(`not photographed: ${missing.join(', ')}`);
